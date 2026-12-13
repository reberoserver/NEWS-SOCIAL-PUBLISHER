import 'dotenv/config';
import crypto from 'node:crypto';
import os from 'node:os';
import type { WorkerTelemetrySnapshot } from '../shared/types.ts';
import { CACHE_KEYS, appCache } from './cache.ts';
import { closeDb, getDb } from './db.ts';
import { runDailyHousekeepingIfDue } from './housekeeping.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { cleanupUnusedUploads, executePublishPost, loadAppSettings } from './publisher.ts';
import { isRuntimeCacheHydrated } from './runtimeConfig.ts';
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
  __workerMetrics?: {
    totalTicks: number;
    lastTickAt: string | null;
    lastTickDurationMs: number | null;
    lastTickStatus: string;
  };
};

export function getWorkerTelemetrySnapshot(): WorkerTelemetrySnapshot {
  const mem = process.memoryUsage();
  const metrics = globalWorker.__workerMetrics ?? {
    totalTicks: 0,
    lastTickAt: null,
    lastTickDurationMs: null,
    lastTickStatus: 'idle',
  };
  return {
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    externalBytes: mem.external,
    totalTicks: metrics.totalTicks,
    lastTickAt: metrics.lastTickAt,
    lastTickDurationMs: metrics.lastTickDurationMs,
    lastTickStatus: metrics.lastTickStatus,
  };
}

export async function runWorkerTick(options: { now?: Date; skipNewsSync?: boolean } = {}): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  recoveredLocks: number;
  expiredCatchup: number;
}> {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
  }
  globalWorker.__workerRunning = true;
  const tickStartMs = Date.now();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let recoveredLocks = 0;
  let expiredCatchup = 0;
  const ownerToken = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;
  let acquiredDbLock = false;
  let tickFinalStatus = 'idle';

  try {
    const db = await getDb();
    if (!isRuntimeCacheHydrated()) {
      await hydrateRuntimeConfigCache();
    }

    acquiredDbLock = await acquireWorkerLock(db, 'worker_tick', ownerToken, 90_000);
    if (!acquiredDbLock) {
      return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
    }

    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    // Purge expired user sessions and expired OAuth states
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', [nowIso]);
    await db.run('DELETE FROM oauth_states WHERE expires_at <= ?', [nowIso]);

    // Record active heartbeat
    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = 'running'
       WHERE id = 'default'`,
      [nowIso],
    );

    // Recover only posts whose active lease has expired (or legacy rows without a lease > 5 min old).
    const legacyCutoff = new Date(nowMs - 5 * 60 * 1000).toISOString();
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

    // Run automatic 24/7 newsroom planner before dispatching due scheduled posts
    let autoConfig = await getAutoPublishConfig();
    let plannerError = '';
    if (autoConfig.enabled && !autoConfig.paused) {
      try {
        await planDailyAutoPublish({ referenceDate: now });
        autoConfig = await getAutoPublishConfig();
      } catch (err) {
        plannerError = err instanceof Error ? err.message : String(err);
        console.warn('Auto-publish planner skipped:', plannerError);
        await db.run(
          `UPDATE auto_publish_config
           SET last_error = ?, last_worker_status = 'error', updated_at = ?
           WHERE id = 'default'`,
          [plannerError, nowIso],
        );
      }
    }

    // 1) Always execute due manual scheduled posts regardless of auto-publish global pause
    const dueManualPosts = await db.query<{ id: string }>(
      `SELECT id FROM posts
       WHERE status = 'scheduled'
         AND scheduled_at IS NOT NULL
         AND scheduled_at <= ?
         AND publish_lock_token = ''
         AND is_paused = ?
         AND auto_scheduled = ?
       ORDER BY scheduled_at ASC
       LIMIT 10`,
      [nowIso, false, false],
    );

    for (const row of dueManualPosts) {
      processed += 1;
      const result = await executePublishPost(row.id, {
        id: 'system-worker',
        email: 'scheduler@newsplus.ink',
      });
      if (result.ok) succeeded += 1;
      else failed += 1;
    }

    // 2) Execute due autonomous scheduled posts with strict catch-up age limits & interval pacing
    let autoPublishedThisTick = 0;
    if (!autoConfig.paused) {
      const dueAutoPosts = await db.query<{ id: string; scheduled_at: string }>(
        `SELECT id, scheduled_at FROM posts
         WHERE status = 'scheduled'
           AND scheduled_at IS NOT NULL
           AND scheduled_at <= ?
           AND publish_lock_token = ''
           AND is_paused = ?
           AND auto_scheduled = ?
         ORDER BY scheduled_at ASC
         LIMIT 100`,
        [nowIso, false, true],
      );

      const catchupMaxAgeMs =
        autoConfig.catchupMaxAgeMinutes > 0 ? autoConfig.catchupMaxAgeMinutes * 60_000 : 0;
      const freshDueAutoPosts: Array<{ id: string; scheduled_at: string }> = [];

      for (const row of dueAutoPosts) {
        const scheduledMs = new Date(row.scheduled_at).getTime();
        if (catchupMaxAgeMs > 0 && Number.isFinite(scheduledMs) && nowMs - scheduledMs > catchupMaxAgeMs) {
          const expireMsg = `Missed scheduled slot exceeded ${autoConfig.catchupMaxAgeMinutes}-minute catch-up window.`;
          const cancelRes = await db.run(
            `UPDATE posts
             SET status = 'cancelled',
                 error_message = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'scheduled' AND publish_lock_token = ''`,
            [expireMsg, nowIso, row.id],
          );
          if (cancelRes.changes > 0) {
            expiredCatchup += 1;
            await syncAutoPublishSlotForPost(row.id);
            await db.run(
              `UPDATE auto_publish_slots
               SET status = 'skipped', reason = ?, updated_at = ?
               WHERE post_id = ?`,
              [expireMsg, nowIso, row.id],
            );
          }
          continue;
        }
        freshDueAutoPosts.push(row);
      }

      if (freshDueAutoPosts.length > 0) {
        const lastAutoRow = await db.get<{ last_pub: string | null }>(
          `SELECT MAX(published_at) as last_pub
           FROM posts
           WHERE auto_scheduled = ? AND status = 'published' AND published_at IS NOT NULL`,
          [true],
        );
        const candidatesMs = [
          autoConfig.lastPublishedAt ? new Date(autoConfig.lastPublishedAt).getTime() : NaN,
          lastAutoRow?.last_pub ? new Date(lastAutoRow.last_pub).getTime() : NaN,
        ].filter((v) => Number.isFinite(v));
        const lastAutoPubMs = candidatesMs.length > 0 ? Math.max(...candidatesMs) : null;

        // Allow a 2-minute alignment buffer so 5-minute cPanel crons hit 20-minute slots cleanly
        const minSpacingMs = Math.max(1, autoConfig.publishIntervalMinutes - 2) * 60_000;
        const maxPerRun = Math.max(1, autoConfig.maxCatchupPerRun);
        let spacingOk = lastAutoPubMs === null || nowMs - lastAutoPubMs >= minSpacingMs;

        for (const row of freshDueAutoPosts) {
          if (autoPublishedThisTick >= maxPerRun) break;
          if (!spacingOk) break;

          processed += 1;
          autoPublishedThisTick += 1;
          const result = await executePublishPost(row.id, {
            id: 'system-worker',
            email: 'scheduler@newsplus.ink',
          });
          if (result.ok) {
            succeeded += 1;
            // After publishing one catch-up/scheduled slot, enforce spacing if another would follow
            spacingOk = maxPerRun > 1;
          } else {
            failed += 1;
            break;
          }
        }
      }
    }

    // Periodic News+ & optional RSS feed sync (every 15 min when auto-publishing active, else 30 min)
    if (!options.skipNewsSync) {
      const lastSync = globalWorker.__lastNewsSyncAt ?? 0;
      const syncIntervalMs =
        autoConfig.enabled && !autoConfig.paused ? 15 * 60 * 1000 : 30 * 60 * 1000;
      if (lastSync === 0 || nowMs - lastSync >= syncIntervalMs) {
        globalWorker.__lastNewsSyncAt = nowMs;
        const settings = await loadAppSettings();
        if (settings.auto_fetch_newsplus || (autoConfig.enabled && !autoConfig.paused)) {
          try {
            await syncNewsPlusArticles(50, autoConfig.approvedRssFeeds);
            if (settings.auto_draft_top_articles && !autoConfig.enabled) {
              const fresh = await db.query<{ id: string }>(
                `SELECT id FROM news_articles WHERE status = 'new' ORDER BY published_at DESC LIMIT 2`,
              );
              for (const art of fresh) {
                await createDraftFromNewsArticle({
                  articleId: art.id,
                  actorId: 'system-worker',
                  actorEmail: 'automation@newsplus.ink',
                  useAi: false,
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
    }

    const finalStatus = plannerError
      ? 'error'
      : autoConfig.paused
        ? 'paused'
        : !autoConfig.enabled
          ? 'disabled'
          : succeeded > 0
            ? 'published'
            : 'idle';
    tickFinalStatus = finalStatus;

    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = ?
       WHERE id = 'default'`,
      [nowIso, finalStatus],
    );

    // Run daily housekeeping if scheduled Kigali window is reached and not yet executed today
    try {
      await runDailyHousekeepingIfDue({ now });
    } catch (hkErr) {
      console.warn('Daily housekeeping check skipped:', hkErr instanceof Error ? hkErr.message : hkErr);
    }

    if (recoveredLocks > 0 || expiredCatchup > 0 || processed > 0) {
      appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
      appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
      appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
    }

    appCache.pruneExpired(nowMs);
  } catch (err) {
    tickFinalStatus = 'error';
    throw err;
  } finally {
    const prev = globalWorker.__workerMetrics ?? {
      totalTicks: 0,
      lastTickAt: null,
      lastTickDurationMs: null,
      lastTickStatus: 'idle',
    };
    globalWorker.__workerMetrics = {
      totalTicks: prev.totalTicks + 1,
      lastTickAt: new Date().toISOString(),
      lastTickDurationMs: Math.max(1, Date.now() - tickStartMs),
      lastTickStatus: tickFinalStatus,
    };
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

  return { processed, succeeded, failed, recoveredLocks, expiredCatchup };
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
