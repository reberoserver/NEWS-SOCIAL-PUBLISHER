import crypto from 'node:crypto';
import type {
  ApprovedRssFeed,
  AutoApprovalMode,
  AutoPublishConfig,
  AutoPublishSlot,
  AutoPublishStatusResponse,
  AutoSlotStatus,
  EditorialCategory,
  EditorialWeights,
  PlatformPostConfig,
  PostMediaItem,
  PostStatus,
  PublishingHistoryItem,
  SocialAccountSummary,
  SocialAccountType,
  SocialPlatform,
  WorkerHealthSummary,
} from '../shared/types.ts';
import { isValidSocialPlatform } from '../shared/platforms.ts';
import {
  DEFAULT_AUTO_SCHEDULE_TIMES,
  KIGALI_TIMEZONE,
  addDaysToDateStr,
  generateIntervalScheduleTimes,
  getZonedDateAndTimeParts,
  isValidTimeZone,
  zonedLocalToUtcIso,
} from '../src/utils/timezone.ts';
import { generateMultiPlatformArticleDrafts } from './ai.ts';
import { CACHE_KEYS, appCache } from './cache.ts';
import { getDb, type DbClient } from './db.ts';
import {
  DEFAULT_EDITORIAL_WEIGHTS,
  classifyEditorialCategory,
  classifyRwandaRelevance,
  computeEditorialCoverageMetrics,
  evaluateEditorialFactuality,
  isArticleDuplicateInCooldown,
  normalizeEditorialWeights,
  normalizeUrlForDedup,
  scoreEditorialCandidate,
  type EditorialCandidateArticle,
  type RecentDedupPostRef,
} from './editorial.ts';
import { buildNewsroomFallbackCopy, syncNewsPlusArticles } from './newsplus.ts';
import { normalizeHashtags, validatePostForPlatform } from './rules.ts';
import {
  isTikTokAppAudited,
  isYouTubeAppAudited,
} from './runtimeConfig.ts';
import { recordAuditLog, validateExternalHttpUrl } from './security.ts';

const VALID_TONES = new Set(['editorial', 'executive', 'breaking', 'analytical']);

export function normalizeScheduleTimes(rawTimes: unknown): string[] {
  if (!Array.isArray(rawTimes)) {
    throw new Error('scheduleTimes must be an array of HH:MM times.');
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of rawTimes) {
    const str = String(item || '').trim();
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(str);
    if (!match) {
      throw new Error(`Invalid schedule time "${str}". Expected 24-hour HH:MM format (e.g. 08:00, 14:40).`);
    }
    const norm = `${match[1]}:${match[2]}`;
    if (!seen.has(norm)) {
      seen.add(norm);
      cleaned.push(norm);
    }
  }
  if (cleaned.length === 0) {
    throw new Error('At least one schedule time slot (HH:MM) is required.');
  }
  if (cleaned.length > 144) {
    throw new Error('At most 144 schedule time slots per day are allowed.');
  }
  return cleaned.sort((a, b) => a.localeCompare(b));
}

export function resolveEffectiveSlotTimes(
  scheduleTimes: string[],
  dailyTarget: number,
  intervalMinutes = 20,
): string[] {
  const target = Math.min(Math.max(Math.floor(dailyTarget || 72), 1), 144);
  const step = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const base = scheduleTimes.length > 0 ? [...scheduleTimes] : [...DEFAULT_AUTO_SCHEDULE_TIMES];
  if (base.length >= target) {
    return base.slice(0, target);
  }
  const existing = new Set(base);
  const [lastH, lastM] = base[base.length - 1].split(':').map(Number);
  let totalMins = lastH * 60 + lastM;
  let guard = 0;
  while (base.length < target && guard < 1500) {
    guard += 1;
    totalMins = (totalMins + (guard > 150 ? 10 : step)) % (24 * 60);
    const hh = String(Math.floor(totalMins / 60)).padStart(2, '0');
    const mm = String(totalMins % 60).padStart(2, '0');
    const cand = `${hh}:${mm}`;
    if (!existing.has(cand)) {
      existing.add(cand);
      base.push(cand);
    }
  }
  return base.sort((a, b) => a.localeCompare(b));
}

function parseApprovedRssFeeds(raw: unknown): ApprovedRssFeed[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const out: ApprovedRssFeed[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const url = String(obj['url'] || '').trim();
    const name = String(obj['name'] || '').trim() || 'RSS Source';
    if (!url) continue;
    try {
      validateExternalHttpUrl(url);
    } catch {
      continue;
    }
    const id = String(obj['id'] || '').trim() || crypto.randomUUID();
    const defaultCategory = String(obj['defaultCategory'] || '').trim() as EditorialCategory | '';
    out.push({
      id,
      name,
      url,
      defaultCategory: defaultCategory || undefined,
      defaultRegion: obj['defaultRegion'] ? String(obj['defaultRegion']).trim() : undefined,
      enabled: obj['enabled'] !== false,
    });
  }
  return out;
}

function mapAutoConfigRow(row: Record<string, unknown> | undefined): AutoPublishConfig {
  let scheduleTimes: string[] = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  try {
    const parsed = JSON.parse(String(row?.['schedule_times_json'] || '[]')) as unknown[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      scheduleTimes = parsed.map((v) => String(v)).filter((v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
    }
  } catch {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }
  if (scheduleTimes.length === 0) {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }

  let selectedAccountIds: string[] = [];
  try {
    const parsed = JSON.parse(String(row?.['selected_account_ids_json'] || '[]')) as unknown[];
    if (Array.isArray(parsed)) {
      selectedAccountIds = Array.from(new Set(parsed.map((v) => String(v || '').trim()).filter(Boolean)));
    }
  } catch {
    selectedAccountIds = [];
  }

  let editorialWeights: EditorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  try {
    const parsedWeights = JSON.parse(String(row?.['editorial_weights_json'] || '{}')) as Partial<EditorialWeights>;
    editorialWeights = normalizeEditorialWeights(parsedWeights);
  } catch {
    editorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  }

  const rawTone = String(row?.['tone'] || 'editorial');
  const tone = (VALID_TONES.has(rawTone) ? rawTone : 'editorial') as AutoPublishConfig['tone'];
  const rawMode = String(row?.['approval_mode'] || 'automatic');
  const approvalMode: AutoApprovalMode = rawMode === 'approval_required' ? 'approval_required' : 'automatic';
  const tz = String(row?.['timezone'] || KIGALI_TIMEZONE);

  return {
    enabled: Boolean(row?.['enabled']),
    paused: Boolean(row?.['paused']),
    dailyTarget: Math.min(Math.max(Number(row?.['daily_target'] ?? 72), 1), 144),
    publishIntervalMinutes: Math.min(Math.max(Number(row?.['publish_interval_minutes'] ?? 20), 1), 1440),
    timezone: isValidTimeZone(tz) ? tz : KIGALI_TIMEZONE,
    scheduleTimes,
    selectedAccountIds,
    approvalMode,
    useAi: Boolean(row?.['use_ai']),
    tone,
    rwandaMinimumShare: Math.min(Math.max(Number(row?.['rwanda_minimum_share'] ?? 30), 0), 100),
    editorialWeights,
    maxCatchupPerRun: Math.min(Math.max(Number(row?.['max_catchup_per_run'] ?? 1), 1), 10),
    catchupMaxAgeMinutes: Math.min(Math.max(Number(row?.['catchup_max_age_minutes'] ?? 120), 0), 1440),
    duplicateCooldownHours: Math.min(Math.max(Number(row?.['duplicate_cooldown_hours'] ?? 72), 1), 720),
    approvedRssFeeds: parseApprovedRssFeeds(row?.['approved_rss_feeds_json']),
    lastPlannedDate: String(row?.['last_planned_date'] || ''),
    lastRunAt: row?.['last_run_at'] ? String(row['last_run_at']) : null,
    lastPublishedAt: row?.['last_published_at'] ? String(row['last_published_at']) : null,
    lastWorkerTickAt: row?.['last_worker_tick_at'] ? String(row['last_worker_tick_at']) : null,
    lastWorkerStatus: String(row?.['last_worker_status'] || 'idle'),
    lastError: String(row?.['last_error'] || ''),
    updatedBy: String(row?.['updated_by'] || 'system'),
    updatedAt: String(row?.['updated_at'] || ''),
  };
}

export async function ensureDefaultAutoConfig(db: DbClient): Promise<void> {
  const existing = await db.get<{ id: string }>(`SELECT id FROM auto_publish_config WHERE id = 'default'`);
  if (!existing) {
    await db.run(
      `INSERT INTO auto_publish_config (
         id, enabled, paused, daily_target, publish_interval_minutes, timezone, schedule_times_json,
         selected_account_ids_json, approval_mode, use_ai, tone,
         rwanda_minimum_share, editorial_weights_json, max_catchup_per_run, catchup_max_age_minutes,
         duplicate_cooldown_hours, approved_rss_feeds_json,
         last_planned_date, last_error, updated_by, updated_at
       ) VALUES ('default', ?, ?, 72, 20, 'Africa/Kigali', ?, '[]', 'automatic', ?, 'editorial', 30, ?, 1, 120, 72, '[]', '', '', 'system', ?)`,
      [
        false,
        false,
        JSON.stringify(DEFAULT_AUTO_SCHEDULE_TIMES),
        false,
        JSON.stringify(DEFAULT_EDITORIAL_WEIGHTS),
        new Date().toISOString(),
      ],
    );
  }
}

export async function getAutoPublishConfig(): Promise<AutoPublishConfig> {
  const db = await getDb();
  await ensureDefaultAutoConfig(db);
  const row = await db.get<Record<string, unknown>>(`SELECT * FROM auto_publish_config WHERE id = 'default'`);
  return mapAutoConfigRow(row);
}

export async function acquireWorkerLock(
  db: DbClient,
  lockName: string,
  ownerToken: string,
  leaseMs = 90_000,
): Promise<boolean> {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + leaseMs).toISOString();

  return db.transaction(async (tx) => {
    await tx.run(`DELETE FROM worker_locks WHERE lock_name = ? AND expires_at <= ?`, [lockName, nowIso]);
    const res = await tx.run(
      `INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (lock_name) DO NOTHING`,
      [lockName, ownerToken, nowIso, expiresIso],
    );
    return res.changes > 0;
  });
}

export async function releaseWorkerLock(
  db: DbClient,
  lockName: string,
  ownerToken: string,
): Promise<void> {
  await db.run(`DELETE FROM worker_locks WHERE lock_name = ? AND owner_token = ?`, [
    lockName,
    ownerToken,
  ]);
}

export function evaluateAutoPublishEligibility(
  article: {
    title: string;
    summary: string;
    article_url: string;
    image_url: string;
    category?: string;
    region?: string;
    publisher_name?: string;
    published_at?: string | null;
  },
  platform: SocialPlatform,
  compliance?: { youtubeAppAudited?: boolean; tiktokAppAudited?: boolean },
):
  | { eligible: true; mediaItems: PostMediaItem[]; platformConfig: PlatformPostConfig }
  | { eligible: false; reason: string } {
  const title = (article.title || '').trim();
  const articleUrl = (article.article_url || '').trim();
  const imageUrl = (article.image_url || '').trim();
  if (!title || !articleUrl) {
    return { eligible: false, reason: 'Article is missing title or News+ canonical URL.' };
  }

  const copy = buildNewsroomFallbackCopy(
    {
      title,
      summary: article.summary || '',
      article_url: articleUrl,
      category: article.category || 'News',
      region: article.region || 'Africa',
      publisher_name: article.publisher_name || 'News+',
      published_at: article.published_at ?? null,
    },
    platform,
  );

  if (platform === 'youtube') {
    return {
      eligible: false,
      reason: 'YouTube Data API v3 requires a video upload (MP4/MOV/WebM); text/image News+ articles are skipped.',
    };
  }

  if (platform === 'instagram') {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: 'Instagram Graph API requires a public HTTPS JPEG image; article featured image is missing or non-HTTPS.',
      };
    }
    const cleanImg = imageUrl.split('?')[0].toLowerCase();
    if (/\.(png|gif|webp|bmp|svg)$/i.test(cleanImg)) {
      return {
        eligible: false,
        reason: 'Instagram Graph API image containers only accept JPEG (.jpg/.jpeg) files.',
      };
    }
    const mediaItems: PostMediaItem[] = [{ url: imageUrl, kind: 'image', mimeType: 'image/jpeg' }];
    const check = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig: { instagramMediaType: 'IMAGE' },
      },
      compliance,
    );
    if (!check.ok) {
      return { eligible: false, reason: check.reason };
    }
    return {
      eligible: true,
      mediaItems,
      platformConfig: { instagramMediaType: 'IMAGE' },
    };
  }

  if (platform === 'tiktok') {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: 'TikTok Content Posting API v2 requires a video or verified HTTPS image asset; no compatible media on article.',
      };
    }
    const mediaItems: PostMediaItem[] = [{ url: imageUrl, kind: 'image' }];
    const ttAudited = compliance?.tiktokAppAudited ?? isTikTokAppAudited();
    const platformConfig: PlatformPostConfig = {
      tiktokPrivacyLevel: ttAudited ? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY',
      tiktokPostMode: 'DIRECT_POST',
    };
    const check = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig,
      },
      { tiktokAppAudited: ttAudited },
    );
    if (!check.ok) {
      return { eligible: false, reason: check.reason };
    }
    return { eligible: true, mediaItems, platformConfig };
  }

  // LinkedIn and Facebook Pages
  const platformConfig: PlatformPostConfig =
    platform === 'facebook' ? { facebookPostType: 'auto' } : {};
  const check = validatePostForPlatform(
    {
      platform,
      title: copy.title,
      content: copy.content,
      hashtags: copy.hashtags,
      mediaItems: [],
      articleUrl,
      platformConfig,
    },
    compliance,
  );
  if (!check.ok) {
    return { eligible: false, reason: check.reason };
  }
  return { eligible: true, mediaItems: [], platformConfig };
}

export async function updateAutoPublishConfig(
  updates: {
    enabled?: boolean;
    paused?: boolean;
    dailyTarget?: number;
    publishIntervalMinutes?: number;
    timezone?: string;
    scheduleTimes?: string[];
    regenerateScheduleTimes?: boolean;
    selectedAccountIds?: string[];
    approvalMode?: AutoApprovalMode;
    useAi?: boolean;
    tone?: AutoPublishConfig['tone'];
    rwandaMinimumShare?: number;
    editorialWeights?: Partial<EditorialWeights>;
    maxCatchupPerRun?: number;
    catchupMaxAgeMinutes?: number;
    duplicateCooldownHours?: number;
    approvedRssFeeds?: ApprovedRssFeed[];
  },
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<AutoPublishConfig> {
  const db = await getDb();
  const current = await getAutoPublishConfig();

  const nextEnabled = typeof updates.enabled === 'boolean' ? updates.enabled : current.enabled;
  const nextPaused = typeof updates.paused === 'boolean' ? updates.paused : current.paused;
  const nextInterval =
    updates.publishIntervalMinutes !== undefined
      ? Math.floor(Number(updates.publishIntervalMinutes))
      : current.publishIntervalMinutes;
  if (!Number.isFinite(nextInterval) || nextInterval < 1 || nextInterval > 1440) {
    throw new Error('publishIntervalMinutes must be an integer between 1 and 1440.');
  }

  const nextDailyTarget =
    updates.dailyTarget !== undefined
      ? Math.floor(Number(updates.dailyTarget))
      : updates.regenerateScheduleTimes
        ? Math.min(144, Math.max(1, Math.floor(1440 / Math.max(nextInterval, 10))))
        : current.dailyTarget;

  if (!Number.isFinite(nextDailyTarget) || nextDailyTarget < 1 || nextDailyTarget > 144) {
    throw new Error('dailyTarget must be an integer between 1 and 144.');
  }

  const nextTimezone =
    typeof updates.timezone === 'string' && updates.timezone.trim()
      ? updates.timezone.trim()
      : current.timezone;
  if (!isValidTimeZone(nextTimezone)) {
    throw new Error(`Invalid IANA timezone: ${nextTimezone}`);
  }

  const nextScheduleTimes =
    updates.scheduleTimes !== undefined
      ? normalizeScheduleTimes(updates.scheduleTimes)
      : updates.regenerateScheduleTimes
        ? generateIntervalScheduleTimes(Math.max(nextInterval, 10))
        : current.scheduleTimes;

  let nextSelectedAccountIds = current.selectedAccountIds;
  if (updates.selectedAccountIds !== undefined) {
    if (!Array.isArray(updates.selectedAccountIds)) {
      throw new Error('selectedAccountIds must be an array.');
    }
    const deduped = Array.from(
      new Set(updates.selectedAccountIds.map((v) => String(v || '').trim()).filter(Boolean)),
    );
    if (deduped.length > 0) {
      const placeholders = deduped.map(() => '?').join(',');
      const validAccs = await db.query<{ id: string }>(
        `SELECT id FROM social_accounts WHERE id IN (${placeholders})`,
        deduped,
      );
      const validSet = new Set(validAccs.map((a) => a.id));
      nextSelectedAccountIds = deduped.filter((id) => validSet.has(id));
    } else {
      nextSelectedAccountIds = [];
    }
  }

  let nextApprovalMode: AutoApprovalMode = current.approvalMode;
  if (updates.approvalMode !== undefined) {
    if (updates.approvalMode !== 'approval_required' && updates.approvalMode !== 'automatic') {
      throw new Error("approvalMode must be 'approval_required' or 'automatic'.");
    }
    nextApprovalMode = updates.approvalMode;
  }

  const nextUseAi = typeof updates.useAi === 'boolean' ? updates.useAi : current.useAi;
  const nextTone =
    typeof updates.tone === 'string' && VALID_TONES.has(updates.tone)
      ? updates.tone
      : current.tone;

  const nextRwandaShare =
    updates.rwandaMinimumShare !== undefined
      ? Math.min(Math.max(Math.floor(Number(updates.rwandaMinimumShare)), 0), 100)
      : current.rwandaMinimumShare;

  const nextWeights =
    updates.editorialWeights !== undefined
      ? normalizeEditorialWeights(updates.editorialWeights)
      : current.editorialWeights;

  const nextMaxCatchup =
    updates.maxCatchupPerRun !== undefined
      ? Math.min(Math.max(Math.floor(Number(updates.maxCatchupPerRun)), 1), 10)
      : current.maxCatchupPerRun;

  const nextCatchupMaxAge =
    updates.catchupMaxAgeMinutes !== undefined
      ? Math.min(Math.max(Math.floor(Number(updates.catchupMaxAgeMinutes)), 0), 1440)
      : current.catchupMaxAgeMinutes;

  const nextCooldownHours =
    updates.duplicateCooldownHours !== undefined
      ? Math.min(Math.max(Math.floor(Number(updates.duplicateCooldownHours)), 1), 720)
      : current.duplicateCooldownHours;

  const nextRssFeeds =
    updates.approvedRssFeeds !== undefined
      ? parseApprovedRssFeeds(updates.approvedRssFeeds)
      : current.approvedRssFeeds;

  const now = new Date().toISOString();
  const autoApprovedIds: string[] = [];

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE auto_publish_config
       SET enabled = ?, paused = ?, daily_target = ?, publish_interval_minutes = ?,
           timezone = ?, schedule_times_json = ?, selected_account_ids_json = ?,
           approval_mode = ?, use_ai = ?, tone = ?,
           rwanda_minimum_share = ?, editorial_weights_json = ?,
           max_catchup_per_run = ?, catchup_max_age_minutes = ?, duplicate_cooldown_hours = ?,
           approved_rss_feeds_json = ?,
           last_error = '', updated_by = ?, updated_at = ?
       WHERE id = 'default'`,
      [
        nextEnabled,
        nextPaused,
        nextDailyTarget,
        nextInterval,
        nextTimezone,
        JSON.stringify(nextScheduleTimes),
        JSON.stringify(nextSelectedAccountIds),
        nextApprovalMode,
        nextUseAi,
        nextTone,
        nextRwandaShare,
        JSON.stringify(nextWeights),
        nextMaxCatchup,
        nextCatchupMaxAge,
        nextCooldownHours,
        JSON.stringify(nextRssFeeds),
        actor.email,
        now,
      ],
    );

    // Switching from 'automatic' back to 'approval_required': demote un-published auto-policy scheduled posts
    if (current.approvalMode === 'automatic' && nextApprovalMode === 'approval_required') {
      await tx.run(
        `UPDATE posts
         SET status = 'pending_approval',
             approval_required = ?,
             approved_by = NULL,
             approved_at = NULL,
             approval_policy = 'manual-approval-required',
             approval_reason = 'Switched to manual approval fallback mode.',
             updated_at = ?
         WHERE auto_scheduled = ?
           AND status = 'scheduled'
           AND approved_by LIKE 'auto-policy:%'`,
        [true, now, true],
      );
      await tx.run(
        `UPDATE auto_publish_slots
         SET status = 'pending_approval', updated_at = ?
         WHERE post_id IN (
           SELECT id FROM posts WHERE auto_scheduled = ? AND status = 'pending_approval'
         ) AND status = 'scheduled'`,
        [now, true],
      );
    }

    // Switching from 'approval_required' to 'automatic': promote queued auto-scheduled pending posts that pass factuality
    if (current.approvalMode === 'approval_required' && nextApprovalMode === 'automatic') {
      const pendingAutoPosts = await tx.query<{
        id: string;
        title: string;
        article_title: string;
        article_summary: string;
        article_url: string;
        editorial_category: string;
      }>(
        `SELECT id, title, article_title, article_summary, article_url, editorial_category
         FROM posts
         WHERE auto_scheduled = ? AND status = 'pending_approval'`,
        [true],
      );
      for (const p of pendingAutoPosts) {
        const cat = (p.editorial_category || 'other') as EditorialCategory;
        const factuality = evaluateEditorialFactuality(
          {
            title: p.article_title || p.title,
            summary: p.article_summary,
            article_url: p.article_url,
          },
          cat,
        );
        if (factuality.requiresManualReview) continue;
        const policy = 'auto-24x7-editorial';
        const reason = 'Auto-approved upon enabling automatic approval policy.';
        await tx.run(
          `UPDATE posts
           SET status = 'scheduled',
               approval_required = ?,
               approved_by = ?,
               approved_at = ?,
               approval_policy = ?,
               approval_reason = ?,
               updated_at = ?
           WHERE id = ? AND status = 'pending_approval'`,
          [false, `auto-policy:${actor.email}`, now, policy, reason, now, p.id],
        );
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = 'scheduled', reason = ?, updated_at = ?
           WHERE post_id = ? AND status = 'pending_approval'`,
          [reason, now, p.id],
        );
        autoApprovedIds.push(p.id);
      }
    }

    // Sync paused slot statuses if paused toggled directly via config update
    if (current.paused !== nextPaused) {
      if (nextPaused) {
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = 'paused', updated_at = ?
           WHERE status IN ('pending_approval', 'scheduled')`,
          [now],
        );
      } else {
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = COALESCE(
             (SELECT CASE WHEN posts.is_paused = ? THEN 'paused' ELSE posts.status END FROM posts WHERE posts.id = auto_publish_slots.post_id),
             'pending_approval'
           ),
           updated_at = ?
           WHERE status = 'paused'`,
          [true, now],
        );
      }
    }
  });

  for (const approvedPostId of autoApprovedIds) {
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'post.auto_approved',
      resourceType: 'post',
      resourceId: approvedPostId,
      details: 'Policy=auto-24x7-editorial; Reason=Auto-approved upon enabling automatic approval policy.',
      ipAddress,
    });
  }

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'auto_publish.config_updated',
    resourceType: 'auto_publish_config',
    resourceId: 'default',
    details: `enabled=${nextEnabled}, paused=${nextPaused}, interval=${nextInterval}m, target=${nextDailyTarget}, rwandaMin=${nextRwandaShare}%, tz=${nextTimezone}, mode=${nextApprovalMode}, accounts=${nextSelectedAccountIds.length}`,
    ipAddress,
  });

  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);

  return getAutoPublishConfig();
}

export async function pauseAutoScheduler(
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<AutoPublishConfig> {
  return updateAutoPublishConfig({ paused: true }, actor, ipAddress);
}

export async function resumeAutoScheduler(
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<AutoPublishConfig> {
  return updateAutoPublishConfig({ paused: false }, actor, ipAddress);
}

export async function syncAutoPublishSlotForPost(postId: string): Promise<void> {
  const db = await getDb();
  const post = await db.get<{
    id: string;
    status: PostStatus;
    is_paused: number | boolean;
    error_message: string;
    retry_count: number;
    scheduled_at: string | null;
    updated_at: string;
  }>(
    `SELECT id, status, is_paused, error_message, retry_count, scheduled_at, updated_at
     FROM posts WHERE id = ?`,
    [postId],
  );

  const now = new Date().toISOString();
  if (!post) {
    await db.run(
      `UPDATE auto_publish_slots
       SET status = 'cancelled', reason = 'Post removed', updated_at = ?
       WHERE post_id = ?`,
      [now, postId],
    );
    return;
  }

  let nextSlotStatus: AutoSlotStatus = 'planned';
  if (post.status === 'published') nextSlotStatus = 'published';
  else if (post.status === 'failed') nextSlotStatus = 'failed';
  else if (post.status === 'cancelled') nextSlotStatus = 'cancelled';
  else if (post.is_paused) nextSlotStatus = 'paused';
  else if (post.status === 'scheduled' || post.status === 'approved' || post.status === 'publishing') {
    nextSlotStatus = 'scheduled';
  } else if (post.status === 'pending_approval' || post.status === 'draft') {
    nextSlotStatus = 'pending_approval';
  }

  await db.run(
    `UPDATE auto_publish_slots
     SET status = ?,
         scheduled_at = COALESCE(?, scheduled_at),
         reason = CASE WHEN ? <> '' THEN ? ELSE reason END,
         updated_at = ?
     WHERE post_id = ?`,
    [
      nextSlotStatus,
      post.scheduled_at,
      post.error_message || '',
      post.error_message || '',
      now,
      postId,
    ],
  );
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}

export interface PlanDailyOptions {
  referenceDate?: Date;
  scheduleDate?: string;
  forceSyncNews?: boolean;
  allowWhenDisabled?: boolean;
  includePastSlots?: boolean;
  actor?: { id: string; email: string };
}

export interface PlanDailyResult {
  scheduleDate: string;
  plannedSlots: number;
  createdPosts: number;
  skippedSlots: number;
  skippedDestinations: number;
  reason?: string;
}

async function planForSingleDate(params: {
  db: DbClient;
  config: AutoPublishConfig;
  targetDate: string;
  slotTimes: string[];
  accounts: Array<{ id: string; platform: string; display_name: string; status: string }>;
  referenceDate: Date;
  includePastSlots: boolean;
  actorId: string;
  actorEmail: string;
  articles: EditorialCandidateArticle[];
  recentCooldownPosts: RecentDedupPostRef[];
  postedArticleAccounts: Set<string>;
  usedNormalizedUrlsInRun: Set<string>;
  usedTitlesInRun: Array<{ title: string; summary?: string }>;
  baselineWindowTotal: number;
  baselineWindowRwanda: number;
  baselineCategoryCounts: Record<EditorialCategory, number>;
}): Promise<PlanDailyResult> {
  const {
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots,
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun,
  } = params;

  const existingSlots = await db.query<{
    slot_index: number;
    article_id: string | null;
    status: string;
  }>(
    `SELECT slot_index, article_id, status
     FROM auto_publish_slots
     WHERE schedule_date = ?`,
    [targetDate],
  );

  const occupiedSlotIndexes = new Set<number>(
    existingSlots.filter((s) => s.status !== 'cancelled').map((s) => Number(s.slot_index)),
  );
  const usedArticlesForDate = new Set<string>(
    existingSlots
      .filter((s) => s.article_id && s.status !== 'cancelled')
      .map((s) => String(s.article_id)),
  );

  const compliance = {
    youtubeAppAudited: isYouTubeAppAudited(),
    tiktokAppAudited: isTikTokAppAudited(),
  };

  const approvalByPolicy = `auto-policy:${config.updatedBy || actorEmail}`;
  let windowTotal = params.baselineWindowTotal;
  let windowRwanda = params.baselineWindowRwanda;
  const categoryCounts = { ...params.baselineCategoryCounts };

  let plannedSlots = 0;
  let createdPosts = 0;
  let skippedSlots = 0;
  let skippedDestinations = 0;

  for (let slotIndex = 0; slotIndex < slotTimes.length; slotIndex++) {
    if (occupiedSlotIndexes.has(slotIndex)) {
      continue;
    }

    const slotTime = slotTimes[slotIndex];
    const scheduledAt = zonedLocalToUtcIso(targetDate, slotTime, config.timezone);
    const nowIso = new Date().toISOString();

    if (
      !includePastSlots &&
      new Date(scheduledAt).getTime() < referenceDate.getTime() - 5 * 60 * 1000
    ) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : 'linkedin',
          'Slot time already passed before daily queue planner executed.',
          nowIso,
          nowIso,
        ],
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }

    // Determine whether Rwanda quota boost is needed for this slot
    const currentRwandaShare = windowTotal > 0 ? (windowRwanda / windowTotal) * 100 : 0;
    const needsRwandaBoost =
      config.rwandaMinimumShare > 0 && currentRwandaShare < config.rwandaMinimumShare;

    const totalCats = Math.max(
      1,
      categoryCounts.sports +
        categoryCounts.entertainment +
        categoryCounts.politics +
        categoryCounts.business_tech +
        categoryCounts.other,
    );
    const categoryShares: Record<EditorialCategory, number> = {
      sports: categoryCounts.sports / totalCats,
      entertainment: categoryCounts.entertainment / totalCats,
      politics: categoryCounts.politics / totalCats,
      business_tech: categoryCounts.business_tech / totalCats,
      other: categoryCounts.other / totalCats,
    };

    let chosenArticle: EditorialCandidateArticle | null = null;
    let chosenCategory: EditorialCategory = 'other';
    let chosenIsRwanda = false;
    let chosenScore = -Infinity;
    let eligibleTargets: Array<{
      account: (typeof accounts)[number];
      platform: SocialPlatform;
      mediaItems: PostMediaItem[];
      platformConfig: PlatformPostConfig;
    }> = [];
    let skippedTargets: Array<{
      account: (typeof accounts)[number];
      platform: SocialPlatform;
      reason: string;
    }> = [];

    for (const candidate of articles) {
      if (usedArticlesForDate.has(candidate.id)) continue;
      if (
        isArticleDuplicateInCooldown(
          candidate,
          recentCooldownPosts,
          usedNormalizedUrlsInRun,
          usedTitlesInRun,
        )
      ) {
        continue;
      }

      const candEligible: typeof eligibleTargets = [];
      const candSkipped: typeof skippedTargets = [];

      for (const acc of accounts) {
        const platform: SocialPlatform = isValidSocialPlatform(acc.platform)
          ? acc.platform
          : 'linkedin';
        if (postedArticleAccounts.has(`${candidate.id}:${acc.id}`)) {
          candSkipped.push({
            account: acc,
            platform,
            reason: `Article already exists for ${acc.display_name} (${platform}).`,
          });
          continue;
        }
        const evalRes = evaluateAutoPublishEligibility(candidate, platform, compliance);
        if (!evalRes.eligible) {
          candSkipped.push({
            account: acc,
            platform,
            reason: evalRes.reason,
          });
          continue;
        }
        candEligible.push({
          account: acc,
          platform,
          mediaItems: evalRes.mediaItems,
          platformConfig: evalRes.platformConfig,
        });
      }

      if (candEligible.length === 0) continue;

      const editorialCategory =
        (candidate.editorial_category as EditorialCategory) || classifyEditorialCategory(candidate);
      const rwandaRel =
        candidate.is_rwanda !== undefined
          ? {
              isRwanda: Boolean(candidate.is_rwanda),
              confidence: Number(candidate.rwanda_confidence ?? (candidate.is_rwanda ? 70 : 0)),
            }
          : classifyRwandaRelevance(candidate);

      const score = scoreEditorialCandidate({
        article: candidate,
        editorialCategory,
        isRwanda: rwandaRel.isRwanda,
        rwandaConfidence: rwandaRel.confidence,
        needsRwandaBoost,
        categoryShares,
        weights: config.editorialWeights,
        referenceDate,
      });

      if (score > chosenScore) {
        chosenScore = score;
        chosenArticle = candidate;
        chosenCategory = editorialCategory;
        chosenIsRwanda = rwandaRel.isRwanda;
        eligibleTargets = candEligible;
        skippedTargets = candSkipped;
      }
    }

    if (!chosenArticle) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : 'linkedin',
          'No remaining eligible non-duplicate News+ articles available for this slot.',
          nowIso,
          nowIso,
        ],
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }

    usedArticlesForDate.add(chosenArticle.id);
    const normUrl = normalizeUrlForDedup(chosenArticle.original_url || chosenArticle.article_url);
    if (normUrl) usedNormalizedUrlsInRun.add(normUrl);
    const normAltUrl = normalizeUrlForDedup(chosenArticle.article_url);
    if (normAltUrl) usedNormalizedUrlsInRun.add(normAltUrl);
    usedTitlesInRun.push({ title: chosenArticle.title, summary: chosenArticle.summary });

    occupiedSlotIndexes.add(slotIndex);
    plannedSlots += 1;
    windowTotal += 1;
    if (chosenIsRwanda) windowRwanda += 1;
    categoryCounts[chosenCategory] += 1;

    // Deterministic newsroom copy across eligible platforms for this slot
    const distinctPlatforms = Array.from(new Set(eligibleTargets.map((t) => t.platform)));
    const deterministicCopies: Partial<
      Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>
    > =
      config.tone && config.tone !== 'editorial'
        ? await generateMultiPlatformArticleDrafts({
            platforms: distinctPlatforms,
            title: chosenArticle.title,
            summary: chosenArticle.summary,
            articleUrl: chosenArticle.article_url,
            category: chosenArticle.category,
            region: chosenArticle.region,
            publisherName: chosenArticle.publisher_name,
            publishedAt: chosenArticle.published_at,
            tone: config.tone,
          })
        : {};

    const distributionGroupId = crypto.randomUUID();
    const factuality = evaluateEditorialFactuality(chosenArticle, chosenCategory);
    const isAutoApproved = config.approvalMode === 'automatic' && !factuality.requiresManualReview;
    const postStatus: PostStatus = isAutoApproved ? 'scheduled' : 'pending_approval';
    const slotStatus: AutoSlotStatus = isAutoApproved ? 'scheduled' : 'pending_approval';
    const approvalPolicy =
      config.approvalMode === 'automatic'
        ? factuality.requiresManualReview
          ? 'factuality-hold'
          : 'auto-24x7-editorial'
        : 'manual-approval-required';
    const approvalReason =
      config.approvalMode === 'automatic'
        ? factuality.requiresManualReview
          ? factuality.reason
          : 'Auto-approved under active 24/7 newsroom publishing policy after attribution and factuality checks.'
        : 'Manual approval fallback mode is active.';

    for (const target of eligibleTargets) {
      const copy =
        deterministicCopies[target.platform] ??
        buildNewsroomFallbackCopy(
          {
            ...chosenArticle,
            editorial_category: chosenCategory,
            is_rwanda: chosenIsRwanda,
          },
          target.platform,
        );
      const hashtags = normalizeHashtags(copy.hashtags);
      let content = copy.content.trim();
      if (
        (target.platform === 'linkedin' || target.platform === 'facebook') &&
        !content.includes(chosenArticle.article_url)
      ) {
        content = `${content}\n\nRead full coverage on News+: ${chosenArticle.article_url}`;
      }

      const postId = crypto.randomUUID();
      const mediaUrls = target.mediaItems.map((m) => m.url);
      const idempotencyKey = `auto-${targetDate}-${slotIndex}-${chosenArticle.external_id}-${target.account.id}-${crypto.randomBytes(4).toString('hex')}`;

      const insertedPost = await db.transaction(async (tx) => {
        const slotInsert = await tx.run(
          `INSERT INTO auto_publish_slots (
             id, schedule_date, slot_index, slot_time, scheduled_at,
             article_id, article_title, post_id, account_id, platform,
             status, reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto.randomUUID(),
            targetDate,
            slotIndex,
            slotTime,
            scheduledAt,
            chosenArticle!.id,
            chosenArticle!.title,
            target.account.id,
            target.platform,
            slotStatus,
            approvalReason,
            nowIso,
            nowIso,
          ],
        );

        if (slotInsert.changes === 0) {
          return false;
        }

        await tx.run(
          `INSERT INTO posts (
             id, title, content, hashtags_json, media_urls_json, media_items_json,
             platform_config_json, distribution_group_id, article_id,
             article_url, article_title, article_summary, article_image_url,
             account_id, platform, status, ai_generated, approval_required,
             approved_by, approved_at, scheduled_at,
             auto_scheduled, auto_schedule_date, auto_slot_time, is_paused,
             editorial_category, is_rwanda, approval_policy, approval_reason,
             idempotency_key, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            postId,
            copy.title || chosenArticle!.title,
            content,
            JSON.stringify(hashtags),
            JSON.stringify(mediaUrls),
            JSON.stringify(target.mediaItems),
            JSON.stringify(target.platformConfig),
            distributionGroupId,
            chosenArticle!.id,
            chosenArticle!.article_url,
            chosenArticle!.title,
            chosenArticle!.summary,
            chosenArticle!.image_url,
            target.account.id,
            target.platform,
            postStatus,
            false,
            !isAutoApproved,
            isAutoApproved ? approvalByPolicy : null,
            isAutoApproved ? nowIso : null,
            scheduledAt,
            true,
            targetDate,
            slotTime,
            false,
            chosenCategory,
            chosenIsRwanda,
            approvalPolicy,
            approvalReason,
            idempotencyKey,
            actorEmail,
            nowIso,
            nowIso,
          ],
        );

        await tx.run(
          `UPDATE auto_publish_slots SET post_id = ?, updated_at = ?
           WHERE schedule_date = ? AND slot_index = ? AND account_id = ? AND status <> 'cancelled'`,
          [postId, nowIso, targetDate, slotIndex, target.account.id],
        );

        await tx.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ? AND status = 'new'`, [
          chosenArticle!.id,
        ]);

        return true;
      });

      if (insertedPost) {
        postedArticleAccounts.add(`${chosenArticle.id}:${target.account.id}`);
        createdPosts += 1;

        if (isAutoApproved) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: 'post.auto_approved',
            resourceType: 'post',
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Category=${chosenCategory}; Rwanda=${chosenIsRwanda}; Reason=${approvalReason}`,
          });
        } else if (config.approvalMode === 'automatic' && factuality.requiresManualReview) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: 'post.auto_approval_held',
            resourceType: 'post',
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Reason=${approvalReason}`,
          });
        }
      }
    }

    for (const skipped of skippedTargets) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'skipped', ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        [
          crypto.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          chosenArticle.id,
          chosenArticle.title,
          skipped.account.id,
          skipped.platform,
          skipped.reason,
          nowIso,
          nowIso,
        ],
      );
      skippedDestinations += 1;
    }
  }

  return {
    scheduleDate: targetDate,
    plannedSlots,
    createdPosts,
    skippedSlots,
    skippedDestinations,
  };
}

export async function planDailyAutoPublish(options: PlanDailyOptions = {}): Promise<PlanDailyResult> {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const referenceDate = options.referenceDate ?? new Date();
  const zonedNow = getZonedDateAndTimeParts(referenceDate, config.timezone);
  const todayInZone = zonedNow.date;

  if (!config.enabled && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: 'Auto-publishing is disabled.',
    };
  }
  if (config.paused && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: 'Auto-publishing is currently paused.',
    };
  }

  const slotTimes = resolveEffectiveSlotTimes(
    config.scheduleTimes,
    config.dailyTarget,
    config.publishIntervalMinutes,
  );

  // Determine target date(s): support 24/7 operation across midnight seamlessly
  let targetDate = options.scheduleDate || todayInZone;
  let lookaheadTomorrowDate: string | null = null;

  if (!options.scheduleDate && !options.includePastSlots) {
    const lastTime = slotTimes[slotTimes.length - 1];
    const lastIso = zonedLocalToUtcIso(todayInZone, lastTime, config.timezone);
    if (new Date(lastIso).getTime() < referenceDate.getTime() - 5 * 60 * 1000) {
      targetDate = addDaysToDateStr(todayInZone, 1);
    } else {
      const remainingFutureSlots = slotTimes.filter((t) => {
        const iso = zonedLocalToUtcIso(todayInZone, t, config.timezone);
        return new Date(iso).getTime() >= referenceDate.getTime() - 5 * 60 * 1000;
      });
      if (remainingFutureSlots.length <= 4 || zonedNow.time >= '22:00') {
        lookaheadTomorrowDate = addDaysToDateStr(todayInZone, 1);
      }
    }
  }

  if (config.selectedAccountIds.length === 0) {
    const errMsg = 'Select at least one connected social account before running automatic publishing.';
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, new Date().toISOString(), new Date().toISOString()],
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg,
    };
  }

  const placeholders = config.selectedAccountIds.map(() => '?').join(',');
  const accounts = await db.query<{
    id: string;
    platform: string;
    display_name: string;
    status: string;
  }>(
    `SELECT id, platform, display_name, status
     FROM social_accounts
     WHERE id IN (${placeholders}) AND status = 'connected'`,
    config.selectedAccountIds,
  );

  if (accounts.length === 0) {
    const errMsg =
      'None of the selected participating accounts are currently connected. Reconnect an account in Accounts & Setup.';
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, new Date().toISOString(), new Date().toISOString()],
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg,
    };
  }

  // Sync News+ feed if requested or when few eligible articles are currently stored
  const countArticlesRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM news_articles WHERE status <> 'ignored' AND archived_at IS NULL`,
  );
  if (options.forceSyncNews || Number(countArticlesRow?.cnt ?? 0) < Math.min(30, slotTimes.length)) {
    try {
      await syncNewsPlusArticles(50, config.approvedRssFeeds);
    } catch {
      // Non-fatal: continue with existing stored News+ articles if network sync fails
    }
  }

  const articles = await db.query<EditorialCandidateArticle>(
    `SELECT id, external_id, title, article_url, original_url, summary, image_url,
            category, region, publisher_name, published_at, fetched_at,
            editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     FROM news_articles
     WHERE status <> 'ignored' AND archived_at IS NULL
     ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
     LIMIT 300`,
  );

  const cooldownCutoffIso = new Date(
    referenceDate.getTime() - config.duplicateCooldownHours * 3_600_000,
  ).toISOString();

  const existingPostsRows = await db.query<{
    article_id: string | null;
    account_id: string | null;
    platform: string;
    article_url: string;
    article_title: string;
    title: string;
    article_summary: string;
    editorial_category: string | null;
    is_rwanda: number | boolean | null;
    created_at: string;
    published_at: string | null;
  }>(
    `SELECT article_id, account_id, platform, article_url, article_title, title, article_summary,
            editorial_category, is_rwanda, created_at, published_at
     FROM posts
     WHERE status <> 'cancelled'
       AND archived_at IS NULL
       AND (
         created_at >= ?
         OR published_at >= ?
         OR status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'publishing')
       )
     ORDER BY COALESCE(published_at, created_at) DESC
     LIMIT 1000`,
    [cooldownCutoffIso, cooldownCutoffIso],
  );

  const postedArticleAccounts = new Set<string>();
  const candidateIds = articles.map((a) => a.id).filter(Boolean);
  if (candidateIds.length > 0) {
    const idPlaceholders = candidateIds.map(() => '?').join(',');
    const existingPairs = await db.query<{ article_id: string | null; account_id: string | null }>(
      `SELECT DISTINCT article_id, account_id
       FROM posts
       WHERE status <> 'cancelled'
         AND article_id IN (${idPlaceholders})
         AND account_id IS NOT NULL`,
      candidateIds,
    );
    for (const pair of existingPairs) {
      if (pair.article_id && pair.account_id) {
        postedArticleAccounts.add(`${pair.article_id}:${pair.account_id}`);
      }
    }
  }

  const recentCooldownPosts: RecentDedupPostRef[] = [];

  for (const r of existingPostsRows) {
    if (r.article_id && r.account_id) {
      postedArticleAccounts.add(`${r.article_id}:${r.account_id}`);
    }
    const activityTs = r.published_at || r.created_at;
    if (!activityTs || activityTs >= cooldownCutoffIso) {
      recentCooldownPosts.push({
        article_id: r.article_id,
        account_id: r.account_id,
        article_url: r.article_url || '',
        article_title: r.article_title || '',
        title: r.title || '',
        article_summary: r.article_summary || '',
        editorial_category: r.editorial_category,
        is_rwanda: r.is_rwanda,
      });
    }
  }

  const coverage = await computeEditorialCoverageMetrics(db, referenceDate, config);
  const categoryCounts: Record<EditorialCategory, number> = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0,
  };
  for (const item of coverage.topicDistribution) {
    categoryCounts[item.category] = item.publishedCount;
  }

  const actorId = options.actor?.id || 'system-worker';
  const actorEmail = options.actor?.email || 'scheduler@newsplus.ink';
  const usedNormalizedUrlsInRun = new Set<string>();
  const usedTitlesInRun: Array<{ title: string; summary?: string }> = [];

  const primaryResult = await planForSingleDate({
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots: Boolean(options.includePastSlots),
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun,
    baselineWindowTotal: coverage.rwandaCoverage.totalPublished + coverage.rwandaCoverage.plannedTotalToday,
    baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
    baselineCategoryCounts: categoryCounts,
  });

  if (lookaheadTomorrowDate) {
    await planForSingleDate({
      db,
      config,
      targetDate: lookaheadTomorrowDate,
      slotTimes,
      accounts,
      referenceDate,
      includePastSlots: false,
      actorId,
      actorEmail,
      articles,
      recentCooldownPosts,
      postedArticleAccounts,
      usedNormalizedUrlsInRun,
      usedTitlesInRun,
      baselineWindowTotal:
        coverage.rwandaCoverage.totalPublished +
        coverage.rwandaCoverage.plannedTotalToday +
        primaryResult.plannedSlots,
      baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
      baselineCategoryCounts: categoryCounts,
    });
  }

  const doneNow = new Date().toISOString();
  await db.run(
    `UPDATE auto_publish_config
     SET last_planned_date = ?, last_run_at = ?, last_error = '', updated_at = ?
     WHERE id = 'default'`,
    [targetDate, doneNow, doneNow],
  );

  if (primaryResult.plannedSlots > 0 || primaryResult.createdPosts > 0) {
    await recordAuditLog({
      actorId,
      actorEmail,
      action: 'auto_publish.daily_planned',
      resourceType: 'auto_publish_config',
      resourceId: targetDate,
      details: `Planned ${primaryResult.plannedSlots} slots (${primaryResult.createdPosts} posts, ${primaryResult.skippedSlots} skipped slots, ${primaryResult.skippedDestinations} skipped destinations) for ${targetDate} (${config.timezone})`,
    });
  }

  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);

  return primaryResult;
}

export async function getAutoPublishDashboardStatus(
  scheduleDateOverride?: string,
  referenceDate?: Date,
): Promise<AutoPublishStatusResponse> {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const now = referenceDate ?? new Date();
  const todayInZone = getZonedDateAndTimeParts(now, config.timezone).date;

  const scheduleDate = scheduleDateOverride || todayInZone;

  let participatingAccounts: SocialAccountSummary[] = [];
  if (config.selectedAccountIds.length > 0) {
    const placeholders = config.selectedAccountIds.map(() => '?').join(',');
    const accRows = await db.query<Record<string, unknown>>(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts
       WHERE id IN (${placeholders})
       ORDER BY platform ASC, display_name ASC`,
      config.selectedAccountIds,
    );
    participatingAccounts = accRows.map((row) => {
      const platform: SocialPlatform = isValidSocialPlatform(row['platform'])
        ? row['platform']
        : 'linkedin';
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(String(row['metadata_json'] || '{}')) as Record<string, unknown>;
      } catch {
        metadata = {};
      }
      return {
        id: String(row['id']),
        platform,
        accountType: String(row['account_type'] || 'personal') as SocialAccountType,
        platformAccountId: String(row['platform_account_id'] || ''),
        profileUrl: String(row['profile_url'] || ''),
        displayName: String(row['display_name'] || ''),
        email: String(row['email'] || ''),
        avatarUrl: String(row['avatar_url'] || ''),
        scopes: String(row['scopes'] || ''),
        status: String(row['status'] || 'disconnected') as SocialAccountSummary['status'],
        tokenExpiresAt: row['token_expires_at'] ? String(row['token_expires_at']) : null,
        hasRefreshToken: Boolean(row['encrypted_refresh_token']),
        metadata,
        parentAccountId: row['parent_account_id'] ? String(row['parent_account_id']) : null,
        createdAt: String(row['created_at'] || ''),
        updatedAt: String(row['updated_at'] || ''),
      };
    });
  }

  const slotRows = await db.query<Record<string, unknown>>(
    `SELECT s.*,
            sa.display_name as account_name,
            p.status as post_status,
            p.is_paused as post_is_paused,
            p.retry_count as post_retry_count,
            p.error_message as post_error_message,
            p.platform_url as post_platform_url,
            p.editorial_category as post_editorial_category,
            p.is_rwanda as post_is_rwanda,
            p.approval_policy as post_approval_policy,
            p.approval_reason as post_approval_reason
     FROM auto_publish_slots s
     LEFT JOIN social_accounts sa ON sa.id = s.account_id
     LEFT JOIN posts p ON p.id = s.post_id
     WHERE s.schedule_date = ?
     ORDER BY s.slot_index ASC, s.created_at ASC`,
    [scheduleDate],
  );

  const todaySlots: AutoPublishSlot[] = slotRows.map((r) => {
    const platform: SocialPlatform = isValidSocialPlatform(r['platform']) ? r['platform'] : 'linkedin';
    const postStatus = r['post_status'] ? (String(r['post_status']) as PostStatus) : undefined;
    const isPaused = Boolean(r['post_is_paused']) || config.paused;
    let derivedStatus = String(r['status']) as AutoSlotStatus;

    if (postStatus === 'published') derivedStatus = 'published';
    else if (postStatus === 'failed') derivedStatus = 'failed';
    else if (postStatus === 'cancelled') derivedStatus = 'cancelled';
    else if (postStatus && isPaused && derivedStatus !== 'skipped') derivedStatus = 'paused';
    else if (postStatus === 'scheduled' || postStatus === 'approved' || postStatus === 'publishing') {
      derivedStatus = 'scheduled';
    } else if (postStatus === 'pending_approval' || postStatus === 'draft') {
      derivedStatus = 'pending_approval';
    }

    return {
      id: String(r['id']),
      scheduleDate: String(r['schedule_date']),
      slotIndex: Number(r['slot_index'] ?? 0),
      slotTime: String(r['slot_time'] || ''),
      scheduledAt: String(r['scheduled_at'] || ''),
      articleId: r['article_id'] ? String(r['article_id']) : null,
      articleTitle: String(r['article_title'] || ''),
      postId: r['post_id'] ? String(r['post_id']) : null,
      accountId: r['account_id'] ? String(r['account_id']) : null,
      accountName: String(r['account_name'] || ''),
      platform,
      status: derivedStatus,
      postStatus,
      isPaused: Boolean(r['post_is_paused']),
      retryCount: Number(r['post_retry_count'] ?? 0),
      errorMessage: String(r['post_error_message'] || r['reason'] || ''),
      platformUrl: String(r['post_platform_url'] || ''),
      editorialCategory: (r['post_editorial_category']
        ? String(r['post_editorial_category'])
        : undefined) as EditorialCategory | undefined,
      isRwanda: r['post_is_rwanda'] !== null && r['post_is_rwanda'] !== undefined
        ? Boolean(r['post_is_rwanda'])
        : undefined,
      approvalPolicy: r['post_approval_policy'] ? String(r['post_approval_policy']) : undefined,
      approvalReason: r['post_approval_reason'] ? String(r['post_approval_reason']) : undefined,
      reason: String(r['reason'] || ''),
      createdAt: String(r['created_at'] || ''),
      updatedAt: String(r['updated_at'] || ''),
    };
  });

  const activeJobs = todaySlots.filter((s) => s.postId && s.status !== 'cancelled');
  const plannedArticleSet = new Set(
    todaySlots.filter((s) => s.articleId && s.status !== 'skipped' && s.status !== 'cancelled').map((s) => s.articleId!),
  );

  // Next scheduled slot across today (or tomorrow if near midnight)
  const upcomingRow = await db.get<{ scheduled_at: string; auto_slot_time: string }>(
    `SELECT scheduled_at, auto_slot_time
     FROM posts
     WHERE auto_scheduled = ?
       AND status IN ('scheduled', 'pending_approval')
       AND archived_at IS NULL
       AND is_paused = ?
       AND scheduled_at IS NOT NULL
     ORDER BY scheduled_at ASC
     LIMIT 1`,
    [true, false],
  );

  const nextScheduledSlot = todaySlots
    .filter((s) => (s.status === 'scheduled' || s.status === 'pending_approval') && s.scheduledAt)
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];

  const remainingQueueRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) as cnt
     FROM posts
     WHERE auto_scheduled = ?
       AND archived_at IS NULL
       AND status IN ('scheduled', 'pending_approval')`,
    [true],
  );

  const lastPublishedRow = await db.get<{ published_at: string }>(
    `SELECT published_at
     FROM publishing_history
     WHERE status = 'published'
     ORDER BY published_at DESC
     LIMIT 1`,
  );

  const todayStartIso = zonedLocalToUtcIso(todayInZone, '00:00', config.timezone);
  const fetchedTodayRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) as cnt
     FROM news_articles
     WHERE fetched_at >= ?`,
    [todayStartIso],
  );

  const activeLocksRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM worker_locks WHERE expires_at > ?`,
    [now.toISOString()],
  );

  const coverage = await computeEditorialCoverageMetrics(db, now, config);

  const historyRows = await db.query<Record<string, unknown>>(
    `SELECT ph.*
     FROM publishing_history ph
     JOIN posts p ON p.id = ph.post_id
     WHERE p.auto_scheduled = ?
     ORDER BY ph.published_at DESC
     LIMIT 12`,
    [true],
  );

  const recentHistory: PublishingHistoryItem[] = historyRows.map((r) => ({
    id: String(r['id']),
    postId: String(r['post_id']),
    accountId: r['account_id'] ? String(r['account_id']) : null,
    platform: String(r['platform']),
    accountName: String(r['account_name'] || ''),
    postContent: String(r['post_content'] || ''),
    articleUrl: String(r['article_url'] || ''),
    articleTitle: String(r['article_title'] || ''),
    status: String(r['status']) as 'published' | 'failed',
    platformPostId: String(r['platform_post_id'] || ''),
    platformUrl: String(r['platform_url'] || ''),
    errorDetails: String(r['error_details'] || ''),
    approvedBy: String(r['approved_by'] || ''),
    publishedAt: String(r['published_at'] || ''),
    createdAt: String(r['created_at'] || ''),
  }));

  let workerHealthStatus: WorkerHealthSummary['status'] = 'idle';
  let workerHealthMsg = 'Worker ready.';
  if (!config.enabled) {
    workerHealthStatus = 'disabled';
    workerHealthMsg = 'Automatic publishing is turned off.';
  } else if (config.paused) {
    workerHealthStatus = 'paused';
    workerHealthMsg = 'Automatic publishing is paused globally; queued posts are preserved.';
  } else if (config.lastError) {
    workerHealthStatus = 'attention';
    workerHealthMsg = config.lastError;
  } else if (config.lastWorkerTickAt) {
    const tickAgeMin = (now.getTime() - new Date(config.lastWorkerTickAt).getTime()) / 60_000;
    if (tickAgeMin <= 10) {
      workerHealthStatus = 'healthy';
      workerHealthMsg = `Healthy · ${config.publishIntervalMinutes}-min schedule active`;
    } else {
      workerHealthStatus = 'attention';
      workerHealthMsg = `Last worker heartbeat was ${Math.round(tickAgeMin)} min ago.`;
    }
  } else {
    workerHealthStatus = 'healthy';
    workerHealthMsg = 'Configured for 24/7 autonomous execution.';
  }

  return {
    config,
    scheduleDate,
    nextPublicationAt: upcomingRow?.scheduled_at ?? nextScheduledSlot?.scheduledAt ?? null,
    nextSlotTime: upcomingRow?.auto_slot_time || nextScheduledSlot?.slotTime || null,
    lastSuccessfulPublicationAt: lastPublishedRow?.published_at ?? config.lastPublishedAt ?? null,
    articlesFetchedToday: Number(fetchedTodayRow?.cnt ?? 0),
    summary: {
      dailyTarget: config.dailyTarget,
      plannedArticlesToday: plannedArticleSet.size,
      totalJobsToday: activeJobs.length,
      publishedToday: activeJobs.filter((s) => s.status === 'published').length,
      scheduledToday: activeJobs.filter((s) => s.status === 'scheduled').length,
      pendingApprovalToday: activeJobs.filter((s) => s.status === 'pending_approval').length,
      pausedToday: activeJobs.filter((s) => s.status === 'paused').length,
      failedToday: activeJobs.filter((s) => s.status === 'failed').length,
      retryingToday: activeJobs.filter((s) => s.status === 'scheduled' && (s.retryCount ?? 0) > 0).length,
      skippedToday: todaySlots.filter((s) => s.status === 'skipped').length,
      remainingQueue: Number(remainingQueueRow?.cnt ?? 0),
    },
    rwandaCoverage: coverage.rwandaCoverage,
    topicDistribution: coverage.topicDistribution,
    workerHealth: {
      status: workerHealthStatus,
      lastTickAt: config.lastWorkerTickAt,
      lastRunAt: config.lastRunAt,
      lastPublishedAt: lastPublishedRow?.published_at ?? config.lastPublishedAt ?? null,
      lastError: config.lastError,
      activeLocks: Number(activeLocksRow?.cnt ?? 0),
      message: workerHealthMsg,
    },
    participatingAccounts,
    todaySlots,
    recentHistory,
  };
}
