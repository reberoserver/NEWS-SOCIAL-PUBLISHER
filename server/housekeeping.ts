import crypto from 'node:crypto';
import os from 'node:os';
import type {
  ArchivedPostItem,
  EditorialCategory,
  HousekeepingConfig,
  HousekeepingRunRecord,
  SocialPlatform,
  SystemHealthResponse,
} from '../shared/types.ts';
import { isValidSocialPlatform } from '../shared/platforms.ts';
import { getZonedDateAndTimeParts } from '../src/utils/timezone.ts';
import { CACHE_KEYS, appCache } from './cache.ts';
import { getDatabaseStorageStats, getDb, runSafeDbMaintenance } from './db.ts';
import { cleanupUnusedUploads } from './publisher.ts';
import { acquireWorkerLock, releaseWorkerLock, syncAutoPublishSlotForPost } from './scheduler.ts';
import { getRateLimiterStats, recordAuditLog } from './security.ts';
import { getWorkerTelemetrySnapshot } from './worker.ts';

const HOUSEKEEPING_TIMEZONE = 'Africa/Kigali';

const CATEGORY_RETENTION_PRIORITY: Record<EditorialCategory, number> = {
  sports: 400,
  entertainment: 300,
  politics: 200,
  business_tech: 100,
  other: 0,
};

function mapConfigRow(row: Record<string, unknown> | undefined): HousekeepingConfig {
  if (!row) {
    return {
      enabled: true,
      paused: false,
      runHourKigali: 3,
      runMinuteKigali: 0,
      draftRetentionDays: 14,
      failedRetentionDays: 30,
      articleRetentionDays: 21,
      targetActiveDrafts: 100,
      cleanUnusedUploads: true,
      vacuumEnabled: true,
      lastRunDate: '',
      lastRunAt: null,
      lastStatus: 'idle',
      lastSummary: {},
      updatedBy: '',
      updatedAt: new Date().toISOString(),
    };
  }
  let parsedSummary: Record<string, unknown> = {};
  try {
    parsedSummary = JSON.parse(String(row['last_summary_json'] || '{}')) as Record<string, unknown>;
  } catch {
    parsedSummary = {};
  }
  return {
    enabled: Boolean(row['enabled']),
    paused: Boolean(row['paused']),
    runHourKigali: Number(row['run_hour_kigali'] ?? 3),
    runMinuteKigali: Number(row['run_minute_kigali'] ?? 0),
    draftRetentionDays: Number(row['draft_retention_days'] ?? 14),
    failedRetentionDays: Number(row['failed_retention_days'] ?? 30),
    articleRetentionDays: Number(row['article_retention_days'] ?? 21),
    targetActiveDrafts: Number(row['target_active_drafts'] ?? 100),
    cleanUnusedUploads: Boolean(row['clean_unused_uploads']),
    vacuumEnabled: Boolean(row['vacuum_enabled']),
    lastRunDate: String(row['last_run_date'] || ''),
    lastRunAt: row['last_run_at'] ? String(row['last_run_at']) : null,
    lastStatus: String(row['last_status'] || 'idle'),
    lastSummary: parsedSummary,
    updatedBy: String(row['updated_by'] || ''),
    updatedAt: String(row['updated_at'] || ''),
  };
}

function mapRunRow(row: Record<string, unknown>): HousekeepingRunRecord {
  return {
    id: String(row['id']),
    triggerType: String(row['trigger_type'] || 'scheduled'),
    status: String(row['status'] || 'completed'),
    startedAt: String(row['started_at']),
    finishedAt: row['finished_at'] ? String(row['finished_at']) : null,
    durationMs: Number(row['duration_ms'] ?? 0),
    expiredSessionsDeleted: Number(row['expired_sessions_deleted'] ?? 0),
    expiredOauthStatesDeleted: Number(row['expired_oauth_states_deleted'] ?? 0),
    staleLocksDeleted: Number(row['stale_locks_deleted'] ?? 0),
    draftsArchived: Number(row['drafts_archived'] ?? 0),
    duplicateDraftsArchived: Number(row['duplicate_drafts_archived'] ?? 0),
    failedDraftsArchived: Number(row['failed_drafts_archived'] ?? 0),
    articlesArchived: Number(row['articles_archived'] ?? 0),
    uploadsScanned: Number(row['uploads_scanned'] ?? 0),
    uploadsDeleted: Number(row['uploads_deleted'] ?? 0),
    bytesReclaimed: Number(row['bytes_reclaimed'] ?? 0),
    dbMaintenanceDetail: String(row['db_maintenance_detail'] || ''),
    notes: String(row['notes'] || ''),
    createdAt: String(row['created_at'] || ''),
  };
}

export async function getHousekeepingConfig(): Promise<HousekeepingConfig> {
  const db = await getDb();
  const row = await db.get<Record<string, unknown>>(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`,
  );
  if (row) return mapConfigRow(row);
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO housekeeping_config (id, updated_by, updated_at) VALUES ('default', 'system', ?)
     ON CONFLICT (id) DO NOTHING`,
    [now],
  );
  const seeded = await db.get<Record<string, unknown>>(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`,
  );
  return mapConfigRow(seeded);
}

export interface UpdateHousekeepingConfigInput {
  enabled?: boolean;
  paused?: boolean;
  runHourKigali?: number;
  runMinuteKigali?: number;
  draftRetentionDays?: number;
  failedRetentionDays?: number;
  articleRetentionDays?: number;
  targetActiveDrafts?: number;
  cleanUnusedUploads?: boolean;
  vacuumEnabled?: boolean;
}

export async function updateHousekeepingConfig(
  input: UpdateHousekeepingConfigInput,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<HousekeepingConfig> {
  const db = await getDb();
  const current = await getHousekeepingConfig();

  const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : current.enabled;
  const nextPaused = typeof input.paused === 'boolean' ? input.paused : current.paused;
  const nextHour =
    input.runHourKigali !== undefined
      ? Math.min(23, Math.max(0, Math.round(input.runHourKigali)))
      : current.runHourKigali;
  const nextMinute =
    input.runMinuteKigali !== undefined
      ? Math.min(59, Math.max(0, Math.round(input.runMinuteKigali)))
      : current.runMinuteKigali;
  const nextDraftDays =
    input.draftRetentionDays !== undefined
      ? Math.min(365, Math.max(1, Math.round(input.draftRetentionDays)))
      : current.draftRetentionDays;
  const nextFailedDays =
    input.failedRetentionDays !== undefined
      ? Math.min(365, Math.max(1, Math.round(input.failedRetentionDays)))
      : current.failedRetentionDays;
  const nextArticleDays =
    input.articleRetentionDays !== undefined
      ? Math.min(365, Math.max(1, Math.round(input.articleRetentionDays)))
      : current.articleRetentionDays;
  const nextTargetDrafts =
    input.targetActiveDrafts !== undefined
      ? Math.min(2000, Math.max(10, Math.round(input.targetActiveDrafts)))
      : current.targetActiveDrafts;
  const nextCleanUploads =
    typeof input.cleanUnusedUploads === 'boolean'
      ? input.cleanUnusedUploads
      : current.cleanUnusedUploads;
  const nextVacuum =
    typeof input.vacuumEnabled === 'boolean' ? input.vacuumEnabled : current.vacuumEnabled;

  const now = new Date().toISOString();
  await db.run(
    `UPDATE housekeeping_config
     SET enabled = ?,
         paused = ?,
         run_hour_kigali = ?,
         run_minute_kigali = ?,
         draft_retention_days = ?,
         failed_retention_days = ?,
         article_retention_days = ?,
         target_active_drafts = ?,
         clean_unused_uploads = ?,
         vacuum_enabled = ?,
         updated_by = ?,
         updated_at = ?
     WHERE id = 'default'`,
    [
      nextEnabled,
      nextPaused,
      nextHour,
      nextMinute,
      nextDraftDays,
      nextFailedDays,
      nextArticleDays,
      nextTargetDrafts,
      nextCleanUploads,
      nextVacuum,
      actor.email,
      now,
    ],
  );

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'housekeeping.config_updated',
    resourceType: 'housekeeping_config',
    resourceId: 'default',
    details: `enabled=${nextEnabled}, paused=${nextPaused}, schedule=${String(nextHour).padStart(2, '0')}:${String(nextMinute).padStart(2, '0')} Kigali, draftDays=${nextDraftDays}, failedDays=${nextFailedDays}, articleDays=${nextArticleDays}, targetDrafts=${nextTargetDrafts}`,
    ipAddress,
  });

  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  return getHousekeepingConfig();
}

export async function pauseHousekeeping(
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<HousekeepingConfig> {
  return updateHousekeepingConfig({ paused: true }, actor, ipAddress);
}

export async function resumeHousekeeping(
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<HousekeepingConfig> {
  return updateHousekeepingConfig({ paused: false }, actor, ipAddress);
}

export function computeNextHousekeepingRunKigali(
  config: Pick<HousekeepingConfig, 'enabled' | 'paused' | 'runHourKigali' | 'runMinuteKigali' | 'lastRunDate'>,
  now = new Date(),
): string {
  if (!config.enabled) return 'Disabled';
  if (config.paused) return 'Paused';
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  const hh = String(config.runHourKigali).padStart(2, '0');
  const mm = String(config.runMinuteKigali).padStart(2, '0');
  const targetTime = `${hh}:${mm}`;
  if (config.lastRunDate !== zoned.date && zoned.time < targetTime) {
    return `${zoned.date} ${targetTime} EAT`;
  }
  const [y, m, d] = zoned.date.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1));
  const nextDate = tomorrow.toISOString().slice(0, 10);
  return `${nextDate} ${targetTime} EAT`;
}

export interface RunHousekeepingOptions {
  now?: Date;
  triggerType?: 'scheduled' | 'manual';
  actor?: { id: string; email: string };
  ipAddress?: string;
  vacuumOverride?: boolean;
}

export interface RunHousekeepingOutcome {
  executed: boolean;
  skippedReason?: string;
  run?: HousekeepingRunRecord;
}

export async function runHousekeepingNow(
  options: RunHousekeepingOptions = {},
): Promise<RunHousekeepingOutcome> {
  const db = await getDb();
  const config = await getHousekeepingConfig();
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  const actor = options.actor ?? { id: 'system-housekeeping', email: 'housekeeping@newsplus.ink' };
  const triggerType = options.triggerType ?? 'manual';

  const ownerToken = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;
  const acquired = await acquireWorkerLock(db, 'daily_housekeeping', ownerToken, 180_000);
  if (!acquired) {
    return {
      executed: false,
      skippedReason: 'Daily housekeeping lock is currently held by another process.',
    };
  }

  const runId = crypto.randomUUID();
  const startMs = Date.now();

  let expiredSessionsDeleted = 0;
  let expiredOauthStatesDeleted = 0;
  let staleLocksDeleted = 0;
  let draftsArchived = 0;
  let duplicateDraftsArchived = 0;
  let failedDraftsArchived = 0;
  let articlesArchived = 0;
  let uploadsScanned = 0;
  let uploadsDeleted = 0;
  let bytesReclaimed = 0;
  let dbMaintenanceDetail = '';
  const notes: string[] = [];

  try {
    // 1) Purge transient authentication & stale lock rows
    const sessRes = await db.run('DELETE FROM sessions WHERE expires_at <= ?', [nowIso]);
    expiredSessionsDeleted = sessRes.changes;

    const oauthRes = await db.run('DELETE FROM oauth_states WHERE expires_at <= ?', [nowIso]);
    expiredOauthStatesDeleted = oauthRes.changes;

    const lockRes = await db.run(
      `DELETE FROM worker_locks WHERE expires_at <= ? AND lock_name <> 'daily_housekeeping'`,
      [nowIso],
    );
    staleLocksDeleted = lockRes.changes;

    const activeSlotPosts = await db.query<{ post_id: string }>(
      `SELECT DISTINCT post_id FROM auto_publish_slots
       WHERE post_id IS NOT NULL
         AND status IN ('planned', 'scheduled', 'pending_approval', 'paused', 'published')`,
    );
    const protectedPostIds = new Set(activeSlotPosts.map((r) => String(r.post_id)));

    const archivePost = async (
      postId: string,
      preStatus: string,
      reason: string,
    ): Promise<boolean> => {
      if (protectedPostIds.has(postId)) return false;
      const res = await db.run(
        `UPDATE posts
         SET pre_archive_status = ?,
             archived_at = ?,
             archive_reason = ?,
             archived_by = ?,
             status = 'cancelled',
             is_paused = ?,
             scheduled_at = NULL,
             updated_at = ?
         WHERE id = ?
           AND archived_at IS NULL
           AND status IN ('draft', 'pending_approval', 'failed')
           AND publish_lock_token = ''`,
        [preStatus, nowIso, reason, actor.email, false, nowIso, postId],
      );
      if (res.changes > 0) {
        await syncAutoPublishSlotForPost(postId).catch(() => {});
        return true;
      }
      return false;
    };

    // 2) Archive stale unapproved drafts (> draftRetentionDays)
    const draftCutoffIso = new Date(
      now.getTime() - config.draftRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const staleDrafts = await db.query<{ id: string; status: string }>(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [draftCutoffIso],
    );
    for (const row of staleDrafts) {
      if (await archivePost(row.id, row.status, 'retention:stale-draft')) {
        draftsArchived += 1;
      }
    }

    // 3) Archive aged failed drafts (> failedRetentionDays)
    const failedCutoffIso = new Date(
      now.getTime() - config.failedRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const staleFailed = await db.query<{ id: string; status: string }>(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status = 'failed'
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [failedCutoffIso],
    );
    for (const row of staleFailed) {
      if (await archivePost(row.id, row.status, 'retention:stale-failed')) {
        failedDraftsArchived += 1;
      }
    }

    // 4) Archive redundant unapproved drafts when an article already has a stronger post
    //    or multiple unapproved drafts for the same target
    const activeArticlePosts = await db.query<{
      id: string;
      article_id: string | null;
      account_id: string | null;
      platform: string;
      status: string;
      updated_at: string;
      created_at: string;
    }>(
      `SELECT id, article_id, account_id, platform, status, updated_at, created_at
       FROM posts
       WHERE archived_at IS NULL
         AND article_id IS NOT NULL
         AND status <> 'cancelled'
       ORDER BY updated_at DESC, created_at DESC`,
    );

    const strongTargets = new Set<string>();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (['published', 'scheduled', 'approved', 'publishing'].includes(p.status)) {
        strongTargets.add(`${p.article_id}:${p.account_id || p.platform}`);
      }
    }
    const seenDraftTargets = new Set<string>();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (p.status !== 'draft' && p.status !== 'pending_approval') continue;
      const targetKey = `${p.article_id}:${p.account_id || p.platform}`;
      if (strongTargets.has(targetKey) || seenDraftTargets.has(targetKey)) {
        if (await archivePost(p.id, p.status, 'dedup:superseded-draft')) {
          duplicateDraftsArchived += 1;
        }
      } else {
        seenDraftTargets.add(targetKey);
      }
    }

    // 5) Enforce targetActiveDrafts (~100) by archiving lowest-priority oldest excess drafts
    const remainingDrafts = await db.query<{
      id: string;
      status: string;
      editorial_category: string | null;
      is_rwanda: number | boolean | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, status, editorial_category, is_rwanda, created_at, updated_at
       FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''`,
    );

    const eligibleForCap = remainingDrafts.filter((d) => !protectedPostIds.has(d.id));
    if (remainingDrafts.length > config.targetActiveDrafts && eligibleForCap.length > 0) {
      const excessCount = remainingDrafts.length - config.targetActiveDrafts;
      const sortedLowestFirst = [...eligibleForCap].sort((a, b) => {
        const score = (row: typeof a) => {
          const rwandaScore = Boolean(row.is_rwanda) ? 1000 : 0;
          const cat = String(row.editorial_category || 'other') as EditorialCategory;
          const catScore = CATEGORY_RETENTION_PRIORITY[cat] ?? 0;
          return rwandaScore + catScore;
        };
        const diff = score(a) - score(b);
        if (diff !== 0) return diff;
        const aTime = new Date(a.updated_at || a.created_at).getTime();
        const bTime = new Date(b.updated_at || b.created_at).getTime();
        return aTime - bTime; // Oldest lowest-priority first
      });

      for (const candidate of sortedLowestFirst.slice(0, excessCount)) {
        if (await archivePost(candidate.id, candidate.status, 'cap:target-active-drafts')) {
          draftsArchived += 1;
        }
      }
    }

    // 6) Archive aged unreferenced News+ articles (> articleRetentionDays)
    const articleCutoffIso = new Date(
      now.getTime() - config.articleRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const staleArticles = await db.query<{ id: string }>(
      `SELECT na.id
       FROM news_articles na
       WHERE na.archived_at IS NULL
         AND COALESCE(na.published_at, na.fetched_at) < ?
         AND NOT EXISTS (
           SELECT 1 FROM posts p
           WHERE p.article_id = na.id
             AND p.archived_at IS NULL
             AND p.status <> 'cancelled'
         )
       LIMIT 1000`,
      [articleCutoffIso],
    );
    for (const art of staleArticles) {
      const res = await db.run(
        `UPDATE news_articles
         SET archived_at = ?, archive_reason = 'retention:stale-article'
         WHERE id = ? AND archived_at IS NULL`,
        [nowIso, art.id],
      );
      articlesArchived += res.changes;
    }

    // 7) Clean orphaned local uploads (respecting archived posts & news_articles refs)
    if (config.cleanUnusedUploads) {
      try {
        const uploadCleanup = await cleanupUnusedUploads();
        uploadsScanned = uploadCleanup.scanned;
        uploadsDeleted = uploadCleanup.deleted.length;
        bytesReclaimed = uploadCleanup.reclaimedBytes;
      } catch (err) {
        notes.push(`Upload cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 8) Safe non-blocking database maintenance (VACUUM ANALYZE / ANALYZE)
    const runVacuum =
      options.vacuumOverride !== undefined ? options.vacuumOverride : config.vacuumEnabled;
    if (runVacuum) {
      const maint = await runSafeDbMaintenance(db);
      dbMaintenanceDetail = maint.detail;
    } else {
      dbMaintenanceDetail = 'Skipped by configuration.';
    }

    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    const notesStr = notes.join(' | ');

    await db.run(
      `INSERT INTO housekeeping_runs (
         id, trigger_type, status, started_at, finished_at, duration_ms,
         expired_sessions_deleted, expired_oauth_states_deleted, stale_locks_deleted,
         drafts_archived, duplicate_drafts_archived, failed_drafts_archived,
         articles_archived, uploads_scanned, uploads_deleted, bytes_reclaimed,
         db_maintenance_detail, notes, created_at
       ) VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runId,
        triggerType,
        nowIso,
        finishedAt,
        durationMs,
        expiredSessionsDeleted,
        expiredOauthStatesDeleted,
        staleLocksDeleted,
        draftsArchived,
        duplicateDraftsArchived,
        failedDraftsArchived,
        articlesArchived,
        uploadsScanned,
        uploadsDeleted,
        bytesReclaimed,
        dbMaintenanceDetail,
        notesStr,
        finishedAt,
      ],
    );

    const summaryPayload = {
      runId,
      triggerType,
      durationMs,
      expiredSessionsDeleted,
      expiredOauthStatesDeleted,
      staleLocksDeleted,
      draftsArchived,
      duplicateDraftsArchived,
      failedDraftsArchived,
      articlesArchived,
      uploadsScanned,
      uploadsDeleted,
      bytesReclaimed,
      dbMaintenanceDetail,
    };

    await db.run(
      `UPDATE housekeeping_config
       SET last_run_date = ?,
           last_run_at = ?,
           last_status = 'completed',
           last_summary_json = ?,
           updated_at = ?
       WHERE id = 'default'`,
      [zoned.date, finishedAt, JSON.stringify(summaryPayload), finishedAt],
    );

    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'housekeeping.completed',
      resourceType: 'housekeeping_run',
      resourceId: runId,
      details: `trigger=${triggerType}, draftsArchived=${draftsArchived}, dupDrafts=${duplicateDraftsArchived}, failedArchived=${failedDraftsArchived}, articlesArchived=${articlesArchived}, sessions=${expiredSessionsDeleted}, oauthStates=${expiredOauthStatesDeleted}, uploadsDeleted=${uploadsDeleted}, bytesReclaimed=${bytesReclaimed}`,
      ipAddress: options.ipAddress ?? '',
    });

    appCache.clear();

    const saved = await db.get<Record<string, unknown>>(
      `SELECT * FROM housekeeping_runs WHERE id = ?`,
      [runId],
    );
    return {
      executed: true,
      run: saved ? mapRunRow(saved) : undefined,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedAt = new Date().toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);

    await db
      .run(
        `INSERT INTO housekeeping_runs (
           id, trigger_type, status, started_at, finished_at, duration_ms,
           notes, created_at
         ) VALUES (?, ?, 'failed', ?, ?, ?, ?, ?)`,
        [runId, triggerType, nowIso, failedAt, durationMs, errMsg, failedAt],
      )
      .catch(() => {});

    await db
      .run(
        `UPDATE housekeeping_config
         SET last_run_at = ?, last_status = 'failed', last_summary_json = ?, updated_at = ?
         WHERE id = 'default'`,
        [failedAt, JSON.stringify({ error: errMsg, runId }), failedAt],
      )
      .catch(() => {});

    throw err;
  } finally {
    await releaseWorkerLock(db, 'daily_housekeeping', ownerToken).catch(() => {});
  }
}

export async function runDailyHousekeepingIfDue(options: { now?: Date } = {}): Promise<RunHousekeepingOutcome> {
  const config = await getHousekeepingConfig();
  if (!config.enabled) {
    return { executed: false, skippedReason: 'Housekeeping is disabled.' };
  }
  if (config.paused) {
    return { executed: false, skippedReason: 'Housekeeping is paused.' };
  }
  const now = options.now ?? new Date();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  if (config.lastRunDate === zoned.date) {
    return { executed: false, skippedReason: `Already executed today (${zoned.date}).` };
  }

  const [hhStr, mmStr] = zoned.time.split(':');
  const currentMinuteOfDay = Number(hhStr || 0) * 60 + Number(mmStr || 0);
  const targetMinuteOfDay = config.runHourKigali * 60 + config.runMinuteKigali;

  if (currentMinuteOfDay < targetMinuteOfDay) {
    return {
      executed: false,
      skippedReason: `Scheduled Kigali window (${String(config.runHourKigali).padStart(2, '0')}:${String(config.runMinuteKigali).padStart(2, '0')} EAT) not reached yet.`,
    };
  }

  return runHousekeepingNow({
    now,
    triggerType: 'scheduled',
  });
}

export async function listHousekeepingRuns(limit = 20): Promise<HousekeepingRunRecord[]> {
  const db = await getDb();
  const safeLimit = Math.min(Math.max(1, Math.round(limit)), 100);
  const rows = await db.query<Record<string, unknown>>(
    `SELECT * FROM housekeeping_runs ORDER BY started_at DESC LIMIT ?`,
    [safeLimit],
  );
  return rows.map(mapRunRow);
}

export async function listArchivedPosts(options: {
  limit?: number;
  offset?: number;
  search?: string;
} = {}): Promise<{ posts: ArchivedPostItem[]; total: number; limit: number; offset: number }> {
  const db = await getDb();
  const limit = Math.min(Math.max(1, Math.round(options.limit ?? 25)), 100);
  const offset = Math.max(0, Math.round(options.offset ?? 0));
  const search = (options.search || '').trim();

  const whereParts = ['archived_at IS NOT NULL'];
  const params: unknown[] = [];
  if (search) {
    const pattern = `%${search}%`;
    whereParts.push('(title LIKE ? OR article_title LIKE ? OR archive_reason LIKE ?)');
    params.push(pattern, pattern, pattern);
  }
  const whereClause = `WHERE ${whereParts.join(' AND ')}`;

  const totalRow = await db.get<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM posts ${whereClause}`,
    params,
  );
  const rows = await db.query<Record<string, unknown>>(
    `SELECT id, title, platform, pre_archive_status, editorial_category, is_rwanda,
            article_title, article_url, archived_at, archive_reason, archived_by, created_at
     FROM posts
     ${whereClause}
     ORDER BY archived_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return {
    posts: rows.map((r) => {
      const rawPlatform = String(r['platform'] || 'linkedin');
      const platform: SocialPlatform = isValidSocialPlatform(rawPlatform)
        ? rawPlatform
        : 'linkedin';
      const rawCat = String(r['editorial_category'] || 'other') as EditorialCategory;
      return {
        id: String(r['id']),
        title: String(r['title'] || ''),
        platform,
        preArchiveStatus: String(r['pre_archive_status'] || 'draft'),
        editorialCategory: rawCat,
        isRwanda: Boolean(r['is_rwanda']),
        articleTitle: String(r['article_title'] || ''),
        articleUrl: String(r['article_url'] || ''),
        archivedAt: String(r['archived_at'] || ''),
        archiveReason: String(r['archive_reason'] || ''),
        archivedBy: String(r['archived_by'] || ''),
        createdAt: String(r['created_at'] || ''),
      };
    }),
    total: Number(totalRow?.cnt ?? 0),
    limit,
    offset,
  };
}

export class RestoreConflictError extends Error {
  public readonly statusCode = 409;
  constructor(message: string) {
    super(message);
  }
}

export async function restoreArchivedPost(
  postId: string,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<{ id: string; restoredStatus: string }> {
  const db = await getDb();
  const nowIso = new Date().toISOString();

  const restoredStatus = await db.transaction(async (tx) => {
    const existing = await tx.get<{
      id: string;
      article_id: string | null;
      account_id: string | null;
      platform: string;
      archived_at: string | null;
      pre_archive_status: string;
    }>(
      `SELECT id, article_id, account_id, platform, archived_at, pre_archive_status
       FROM posts WHERE id = ?`,
      [postId],
    );

    if (!existing) {
      throw new Error('Archived post not found.');
    }
    if (!existing.archived_at) {
      throw new RestoreConflictError('Post is not currently archived.');
    }

    if (existing.article_id) {
      const conflict = existing.account_id
        ? await tx.get<{ id: string }>(
            `SELECT id FROM posts
             WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' AND id <> ?
             LIMIT 1`,
            [existing.article_id, existing.account_id, postId],
          )
        : await tx.get<{ id: string }>(
            `SELECT id FROM posts
             WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' AND id <> ?
             LIMIT 1`,
            [existing.article_id, existing.platform, postId],
          );
      if (conflict) {
        throw new RestoreConflictError(
          'An active post for this article and target account/platform already exists. Cancel or archive the duplicate first.',
        );
      }
    }

    const allowedPreStatuses = new Set(['draft', 'pending_approval', 'failed']);
    const targetStatus = allowedPreStatuses.has(existing.pre_archive_status)
      ? existing.pre_archive_status
      : 'draft';

    await tx.run(
      `UPDATE posts
       SET status = ?,
           archived_at = NULL,
           archive_reason = '',
           archived_by = '',
           pre_archive_status = '',
           updated_at = ?
       WHERE id = ?`,
      [targetStatus, nowIso, postId],
    );
    return targetStatus;
  });

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'post.restored_from_archive',
    resourceType: 'post',
    resourceId: postId,
    details: `Restored archived post with status=${restoredStatus}`,
    ipAddress,
  });

  appCache.clear();
  return { id: postId, restoredStatus };
}

export async function getSystemHealthReport(): Promise<SystemHealthResponse> {
  const db = await getDb();
  const [database, config, recentRuns] = await Promise.all([
    getDatabaseStorageStats(db),
    getHousekeepingConfig(),
    listHousekeepingRuns(15),
  ]);
  const worker = getWorkerTelemetrySnapshot();
  const cache = appCache.getStats();
  const rateLimiter = getRateLimiterStats();
  const nextScheduledRunKigali = computeNextHousekeepingRunKigali(config);

  return {
    timestamp: new Date().toISOString(),
    timezone: HOUSEKEEPING_TIMEZONE,
    database,
    worker,
    cache,
    rateLimiter,
    housekeeping: {
      config,
      recentRuns,
      nextScheduledRunKigali,
    },
  };
}
