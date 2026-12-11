import 'dotenv/config';
import crypto from 'node:crypto';
import os from 'node:os';
import { closeDb, getDb } from './db.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { cleanupUnusedUploads, executePublishPost, loadAppSettings } from './publisher.ts';
import { getEffectiveGeminiApiKey, isRuntimeCacheHydrated } from './runtimeConfig.ts';
import {
  acquireWorkerLock,
  getAutoPublishConfig,
  planDailyAutoPublish,
  releaseWorkerLock,
  syncAutoPublishSlotForPost,
} from './scheduler.ts';
import { recordAuditLog } from './security.ts';
import { hydrateRuntimeConfigCache } from './settingsStore.ts';

const globalWorker = globalThis as typeof globalThis & {
  __workerTimer?: ReturnType<typeof setInterval>;
  __workerRunning?: boolean;
  __lastNewsSyncAt?: number;
};

export async function runWorkerTick(): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  recoveredLocks: number;
}> {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0 };
  }
  globalWorker.__workerRunning = true;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let recoveredLocks = 0;
  const ownerToken = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;
  let acquiredDbLock = false;

  try {
    const db = await getDb();
    if (!isRuntimeCacheHydrated()) {
      await hydrateRuntimeConfigCache();
    }

    acquiredDbLock = await acquireWorkerLock(db, 'worker_tick', ownerToken, 90_000);
    if (!acquiredDbLock) {
      return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0 };
    }

    const nowIso = new Date().toISOString();

    // Purge expired user sessions and expired OAuth states
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', [nowIso]);
    await db.run('DELETE FROM oauth_states WHERE expires_at <= ?', [nowIso]);

    // Recover only posts whose active lease has expired (or legacy rows without a lease > 5 min old).
    const legacyCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const stalePosts = await db.query<{
      id: string;
      publish_lock_token: string;
      publish_lock_owner: string;
    }>(
      `SELECT id, publish_lock_token, publish_lock_owner
       FROM posts
       WHERE status = 'publishing'
         AND (
           (publish_lock_expires_at IS NOT NULL AND publish_lock_expires_at <= ?)
           OR (publish_lock_expires_at IS NULL AND updated_at <= ?)
         )`,
      [nowIso, legacyCutoff],
    );

    for (const stale of stalePosts) {
      const recoveryMsg =
        'Publication lease expired after worker interruption. Verify on target platform before retrying to avoid duplicate posts.';
      const res = await db.run(
        `UPDATE posts
         SET status = 'failed',
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [recoveryMsg, nowIso, stale.id, stale.publish_lock_token],
      );
      if (res.changes > 0) {
        recoveredLocks += 1;
        await syncAutoPublishSlotForPost(stale.id);
        await recordAuditLog({
          actorId: 'system-worker',
          actorEmail: 'scheduler@newsplus.ink',
          action: 'post.lock_recovered',
          resourceType: 'post',
          resourceId: stale.id,
          details: `${recoveryMsg} (previous owner: ${stale.publish_lock_owner || 'unknown'})`,
        });
      }
    }

    // Run automatic daily publishing planner before dispatching due scheduled posts
    const autoConfig = await getAutoPublishConfig();
    if (autoConfig.enabled && !autoConfig.paused) {
      try {
        await planDailyAutoPublish();
      } catch (err) {
        console.warn('Auto-publish planner skipped:', err instanceof Error ? err.message : err);
      }
    }

    const duePosts = await db.query<{ id: string }>(
      autoConfig.paused
        ? `SELECT id FROM posts
           WHERE status = 'scheduled'
             AND scheduled_at IS NOT NULL
             AND scheduled_at <= ?
             AND publish_lock_token = ''
             AND is_paused = ?
             AND auto_scheduled = ?
           ORDER BY scheduled_at ASC
           LIMIT 10`
        : `SELECT id FROM posts
           WHERE status = 'scheduled'
             AND scheduled_at IS NOT NULL
             AND scheduled_at <= ?
             AND publish_lock_token = ''
             AND is_paused = ?
           ORDER BY scheduled_at ASC
           LIMIT 10`,
      autoConfig.paused ? [nowIso, false, false] : [nowIso, false],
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
                useAi: Boolean(getEffectiveGeminiApiKey()),
              });
            }
          }
        } catch (err) {
          console.warn('Background News+ sync skipped:', err instanceof Error ? err.message : err);
        }
      }
      try {
        await cleanupUnusedUploads();
      } catch (err) {
        console.warn('Upload cleanup skipped:', err instanceof Error ? err.message : err);
      }
    }
  } finally {
    if (acquiredDbLock) {
      try {
        const db = await getDb();
        await releaseWorkerLock(db, 'worker_tick', ownerToken);
      } catch {
        // Ignore lock release failure if DB already closed
      }
    }
    globalWorker.__workerRunning = false;
  }

  return { processed, succeeded, failed, recoveredLocks };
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

// Standalone cron execution support (`node server/worker.ts --once` or `node dist-server/server/worker.js --once`)
if (process.argv.includes('--once')) {
  runWorkerTick()
    .then(async (stats) => {
      console.log('Worker tick complete:', JSON.stringify(stats));
      await closeDb();
      process.exit(0);
    })
    .catch((err) => {
      console.error('Worker tick error:', err);
      process.exit(1);
    });
}
