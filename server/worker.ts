import 'dotenv/config';
import { getDb } from './db.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { executePublishPost, loadAppSettings } from './publisher.ts';

const globalWorker = globalThis as typeof globalThis & {
  __workerTimer?: ReturnType<typeof setInterval>;
  __workerRunning?: boolean;
  __lastNewsSyncAt?: number;
};

export async function runWorkerTick(): Promise<{ processed: number; succeeded: number; failed: number }> {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0 };
  }
  globalWorker.__workerRunning = true;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;

  try {
    const db = await getDb();
    const nowIso = new Date().toISOString();

    const duePosts = await db.query<{ id: string }>(
      `SELECT id FROM posts
       WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?
       ORDER BY scheduled_at ASC
       LIMIT 10`,
      [nowIso],
    );

    for (const row of duePosts) {
      processed += 1;
      const result = await executePublishPost(row.id, {
        id: 'system-worker',
        email: 'scheduler@newsplus.ink',
      });
      if (result.ok) succeeded += 1;
      else failed += 1;
    }

    // Periodic News+ feed sync every 30 minutes
    const nowMs = Date.now();
    const lastSync = globalWorker.__lastNewsSyncAt ?? 0;
    if (nowMs - lastSync >= 30 * 60 * 1000) {
      globalWorker.__lastNewsSyncAt = nowMs;
      const settings = await loadAppSettings();
      if (settings.auto_fetch_newsplus) {
        try {
          await syncNewsPlusArticles(20);
          if (settings.auto_draft_top_articles) {
            const fresh = await db.query<{ id: string }>(
              `SELECT id FROM news_articles WHERE status = 'new' ORDER BY published_at DESC LIMIT 2`,
            );
            for (const art of fresh) {
              await createDraftFromNewsArticle({
                articleId: art.id,
                actorId: 'system-worker',
                actorEmail: 'automation@newsplus.ink',
                useAi: Boolean(process.env['GEMINI_API_KEY'] && process.env['GEMINI_API_KEY'] !== 'MY_GEMINI_API_KEY'),
              });
            }
          }
        } catch (err) {
          console.warn('Background News+ sync skipped:', err instanceof Error ? err.message : err);
        }
      }
    }
  } finally {
    globalWorker.__workerRunning = false;
  }

  return { processed, succeeded, failed };
}

export function startBackgroundWorker(): void {
  if (globalWorker.__workerTimer) return;
  // Run initial tick shortly after boot, then every 30 seconds
  setTimeout(() => {
    void runWorkerTick();
  }, 5000);
  globalWorker.__workerTimer = setInterval(() => {
    void runWorkerTick();
  }, 30_000);
}

// Standalone cron execution support (`npx tsx server/worker.ts --once`)
if (process.argv.includes('--once')) {
  runWorkerTick()
    .then(async (stats) => {
      console.log('Worker tick complete:', JSON.stringify(stats));
      const db = await getDb();
      await db.close();
      process.exit(0);
    })
    .catch((err) => {
      console.error('Worker tick error:', err);
      process.exit(1);
    });
}
