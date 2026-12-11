import crypto from 'node:crypto';
import type {
  AutoApprovalMode,
  AutoPublishConfig,
  AutoPublishSlot,
  AutoPublishStatusResponse,
  AutoSlotStatus,
  PlatformPostConfig,
  PostMediaItem,
  PostStatus,
  PublishingHistoryItem,
  SocialAccountSummary,
  SocialAccountType,
  SocialPlatform,
} from '../shared/types.ts';
import { getPlatformSpec, isValidSocialPlatform } from '../shared/platforms.ts';
import {
  DEFAULT_AUTO_SCHEDULE_TIMES,
  KIGALI_TIMEZONE,
  addDaysToDateStr,
  getZonedDateAndTimeParts,
  isValidTimeZone,
  zonedLocalToUtcIso,
} from '../src/utils/timezone.ts';
import { generateMultiPlatformArticleDrafts } from './ai.ts';
import { getDb, type DbClient } from './db.ts';
import { syncNewsPlusArticles } from './newsplus.ts';
import { normalizeHashtags, validatePostForPlatform } from './rules.ts';
import {
  getEffectiveGeminiApiKey,
  isTikTokAppAudited,
  isYouTubeAppAudited,
} from './runtimeConfig.ts';
import { recordAuditLog } from './security.ts';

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
  if (cleaned.length > 24) {
    throw new Error('At most 24 schedule time slots per day are allowed.');
  }
  return cleaned.sort((a, b) => a.localeCompare(b));
}

export function resolveEffectiveSlotTimes(scheduleTimes: string[], dailyTarget: number): string[] {
  const target = Math.min(Math.max(Math.floor(dailyTarget || 10), 1), 24);
  const base = scheduleTimes.length > 0 ? [...scheduleTimes] : [...DEFAULT_AUTO_SCHEDULE_TIMES];
  if (base.length >= target) {
    return base.slice(0, target);
  }
  const existing = new Set(base);
  const [lastH, lastM] = base[base.length - 1].split(':').map(Number);
  let totalMins = lastH * 60 + lastM;
  while (base.length < target) {
    totalMins = (totalMins + 30) % (24 * 60);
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

  const rawTone = String(row?.['tone'] || 'editorial');
  const tone = (VALID_TONES.has(rawTone) ? rawTone : 'editorial') as AutoPublishConfig['tone'];
  const rawMode = String(row?.['approval_mode'] || 'approval_required');
  const approvalMode: AutoApprovalMode = rawMode === 'automatic' ? 'automatic' : 'approval_required';
  const tz = String(row?.['timezone'] || KIGALI_TIMEZONE);

  return {
    enabled: Boolean(row?.['enabled']),
    paused: Boolean(row?.['paused']),
    dailyTarget: Math.min(Math.max(Number(row?.['daily_target'] ?? 10), 1), 24),
    timezone: isValidTimeZone(tz) ? tz : KIGALI_TIMEZONE,
    scheduleTimes,
    selectedAccountIds,
    approvalMode,
    useAi: Boolean(row?.['use_ai']),
    tone,
    lastPlannedDate: String(row?.['last_planned_date'] || ''),
    lastRunAt: row?.['last_run_at'] ? String(row['last_run_at']) : null,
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
         id, enabled, paused, daily_target, timezone, schedule_times_json,
         selected_account_ids_json, approval_mode, use_ai, tone,
         last_planned_date, last_error, updated_by, updated_at
       ) VALUES ('default', ?, ?, 10, 'Africa/Kigali', ?, '[]', 'approval_required', ?, 'editorial', '', '', 'system', ?)`,
      [false, false, JSON.stringify(DEFAULT_AUTO_SCHEDULE_TIMES), false, new Date().toISOString()],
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
    const existing = await tx.get<{ owner_token: string }>(
      `SELECT owner_token FROM worker_locks WHERE lock_name = ?`,
      [lockName],
    );
    if (existing) {
      return false;
    }
    try {
      await tx.run(
        `INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at) VALUES (?, ?, ?, ?)`,
        [lockName, ownerToken, nowIso, expiresIso],
      );
      return true;
    } catch {
      return false;
    }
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

function buildFallbackSlotCopy(
  article: {
    title: string;
    summary: string;
    article_url: string;
    category: string;
    region: string;
  },
  platform: SocialPlatform,
): { title: string; content: string; hashtags: string[] } {
  const spec = getPlatformSpec(platform);
  const cleanSummary = article.summary ? `${article.summary.replace(/\s+/g, ' ').trim()}\n\n` : '';
  const baseTags = normalizeHashtags([
    'NewsPlus',
    article.category || 'WorldNews',
    article.region || 'Africa',
  ]);

  if (platform === 'instagram') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary}Read the full report on News+ (newsplus.ink).`,
      hashtags: normalizeHashtags([...baseTags, 'BreakingNews', 'Journalism']),
    };
  }
  if (platform === 'tiktok') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary}Follow for more updates from News+.`,
      hashtags: normalizeHashtags([...baseTags, 'NewsTok', 'Update']),
    };
  }
  return {
    title: article.title.slice(0, spec.maxTitleLength),
    content: `${article.title}\n\n${cleanSummary}Read the full report on News+: ${article.article_url}`,
    hashtags: baseTags,
  };
}

export function evaluateAutoPublishEligibility(
  article: {
    title: string;
    summary: string;
    article_url: string;
    image_url: string;
    category?: string;
    region?: string;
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

  const copy = buildFallbackSlotCopy(
    {
      title,
      summary: article.summary || '',
      article_url: articleUrl,
      category: article.category || 'News',
      region: article.region || 'Africa',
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
    timezone?: string;
    scheduleTimes?: string[];
    selectedAccountIds?: string[];
    approvalMode?: AutoApprovalMode;
    useAi?: boolean;
    tone?: AutoPublishConfig['tone'];
  },
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<AutoPublishConfig> {
  const db = await getDb();
  const current = await getAutoPublishConfig();

  const nextEnabled = typeof updates.enabled === 'boolean' ? updates.enabled : current.enabled;
  const nextPaused = typeof updates.paused === 'boolean' ? updates.paused : current.paused;
  const nextDailyTarget =
    updates.dailyTarget !== undefined
      ? Math.min(Math.max(Math.floor(Number(updates.dailyTarget)), 1), 24)
      : current.dailyTarget;

  if (!Number.isFinite(nextDailyTarget) || nextDailyTarget < 1 || nextDailyTarget > 24) {
    throw new Error('dailyTarget must be an integer between 1 and 24.');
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

  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE auto_publish_config
       SET enabled = ?, paused = ?, daily_target = ?, timezone = ?, schedule_times_json = ?,
           selected_account_ids_json = ?, approval_mode = ?, use_ai = ?, tone = ?,
           last_error = '', updated_by = ?, updated_at = ?
       WHERE id = 'default'`,
      [
        nextEnabled,
        nextPaused,
        nextDailyTarget,
        nextTimezone,
        JSON.stringify(nextScheduleTimes),
        JSON.stringify(nextSelectedAccountIds),
        nextApprovalMode,
        nextUseAi,
        nextTone,
        actor.email,
        now,
      ],
    );

    // If switching from 'automatic' back to 'approval_required', demote un-published auto-policy scheduled posts
    if (current.approvalMode === 'automatic' && nextApprovalMode === 'approval_required') {
      await tx.run(
        `UPDATE posts
         SET status = 'pending_approval',
             approval_required = ?,
             approved_by = NULL,
             approved_at = NULL,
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

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'auto_publish.config_updated',
    resourceType: 'auto_publish_config',
    resourceId: 'default',
    details: `enabled=${nextEnabled}, paused=${nextPaused}, target=${nextDailyTarget}, tz=${nextTimezone}, mode=${nextApprovalMode}, accounts=${nextSelectedAccountIds.length}`,
    ipAddress,
  });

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

export async function planDailyAutoPublish(options: PlanDailyOptions = {}): Promise<PlanDailyResult> {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const referenceDate = options.referenceDate ?? new Date();
  const todayInZone = getZonedDateAndTimeParts(referenceDate, config.timezone).date;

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

  const slotTimes = resolveEffectiveSlotTimes(config.scheduleTimes, config.dailyTarget);

  // Determine target date: if caller didn't force a date and ALL slots for today are already >5min in the past,
  // automatically plan for tomorrow in the configured timezone so nothing bursts stale posts.
  let targetDate = options.scheduleDate || todayInZone;
  if (!options.scheduleDate && !options.includePastSlots) {
    const lastTime = slotTimes[slotTimes.length - 1];
    const lastIso = zonedLocalToUtcIso(todayInZone, lastTime, config.timezone);
    if (new Date(lastIso).getTime() < referenceDate.getTime() - 5 * 60 * 1000) {
      targetDate = addDaysToDateStr(todayInZone, 1);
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
    `SELECT COUNT(*) as cnt FROM news_articles WHERE status <> 'ignored'`,
  );
  if (options.forceSyncNews || Number(countArticlesRow?.cnt ?? 0) < slotTimes.length) {
    try {
      await syncNewsPlusArticles(30);
    } catch {
      // Non-fatal: continue with existing stored News+ articles if network sync fails
    }
  }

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

  const articles = await db.query<{
    id: string;
    external_id: string;
    title: string;
    article_url: string;
    summary: string;
    image_url: string;
    category: string;
    region: string;
    publisher_name: string;
  }>(
    `SELECT id, external_id, title, article_url, summary, image_url, category, region, publisher_name
     FROM news_articles
     WHERE status <> 'ignored'
     ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
     LIMIT 150`,
  );

  const existingPostsRows = await db.query<{
    article_id: string;
    account_id: string | null;
    platform: string;
  }>(
    `SELECT article_id, account_id, platform
     FROM posts
     WHERE article_id IS NOT NULL AND status <> 'cancelled'`,
  );
  const postedArticleAccounts = new Set<string>();
  for (const r of existingPostsRows) {
    if (r.article_id && r.account_id) {
      postedArticleAccounts.add(`${r.article_id}:${r.account_id}`);
    }
  }

  const compliance = {
    youtubeAppAudited: isYouTubeAppAudited(),
    tiktokAppAudited: isTikTokAppAudited(),
  };

  const actorId = options.actor?.id || 'system-worker';
  const actorEmail = options.actor?.email || 'scheduler@newsplus.ink';
  const approvalByPolicy = `auto-policy:${config.updatedBy || actorEmail}`;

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
      !options.includePastSlots &&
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

    // Find the first unused News+ article that has at least 1 eligible, non-duplicate destination
    let chosenArticle: (typeof articles)[number] | null = null;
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

      if (candEligible.length > 0) {
        chosenArticle = candidate;
        eligibleTargets = candEligible;
        skippedTargets = candSkipped;
        break;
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
          'No remaining eligible un-published News+ articles available for this slot.',
          nowIso,
          nowIso,
        ],
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }

    usedArticlesForDate.add(chosenArticle.id);
    occupiedSlotIndexes.add(slotIndex);
    plannedSlots += 1;

    // Optional AI generation across eligible platforms for this slot
    const distinctPlatforms = Array.from(new Set(eligibleTargets.map((t) => t.platform)));
    let aiCopies: Partial<Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>> = {};
    if (config.useAi && getEffectiveGeminiApiKey()) {
      try {
        aiCopies = await generateMultiPlatformArticleDrafts({
          platforms: distinctPlatforms,
          title: chosenArticle.title,
          summary: chosenArticle.summary,
          articleUrl: chosenArticle.article_url,
          category: chosenArticle.category,
          region: chosenArticle.region,
          publisherName: chosenArticle.publisher_name,
          tone: config.tone,
        });
      } catch {
        aiCopies = {};
      }
    }

    const distributionGroupId = crypto.randomUUID();
    const isAutoApproved = config.approvalMode === 'automatic';
    const postStatus: PostStatus = isAutoApproved ? 'scheduled' : 'pending_approval';
    const slotStatus: AutoSlotStatus = isAutoApproved ? 'scheduled' : 'pending_approval';

    for (const target of eligibleTargets) {
      const copy =
        aiCopies[target.platform] ?? buildFallbackSlotCopy(chosenArticle, target.platform);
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

      await db.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO posts (
             id, title, content, hashtags_json, media_urls_json, media_items_json,
             platform_config_json, distribution_group_id, article_id,
             article_url, article_title, article_summary, article_image_url,
             account_id, platform, status, ai_generated, approval_required,
             approved_by, approved_at, scheduled_at,
             auto_scheduled, auto_schedule_date, auto_slot_time, is_paused,
             idempotency_key, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            Boolean(aiCopies[target.platform]),
            !isAutoApproved,
            isAutoApproved ? approvalByPolicy : null,
            isAutoApproved ? nowIso : null,
            scheduledAt,
            true,
            targetDate,
            slotTime,
            false,
            idempotencyKey,
            actorEmail,
            nowIso,
            nowIso,
          ],
        );

        await tx.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ? AND status = 'new'`, [
          chosenArticle!.id,
        ]);

        await tx.run(
          `INSERT INTO auto_publish_slots (
             id, schedule_date, slot_index, slot_time, scheduled_at,
             article_id, article_title, post_id, account_id, platform,
             status, reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            targetDate,
            slotIndex,
            slotTime,
            scheduledAt,
            chosenArticle!.id,
            chosenArticle!.title,
            postId,
            target.account.id,
            target.platform,
            slotStatus,
            isAutoApproved
              ? 'Queued for automatic scheduled publishing.'
              : 'Prepared by auto-scheduler; awaiting Admin approval.',
            nowIso,
            nowIso,
          ],
        );
      });

      postedArticleAccounts.add(`${chosenArticle.id}:${target.account.id}`);
      createdPosts += 1;
    }

    for (const skipped of skippedTargets) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'skipped', ?, ?, ?)`,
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

  const doneNow = new Date().toISOString();
  await db.run(
    `UPDATE auto_publish_config
     SET last_planned_date = ?, last_run_at = ?, last_error = '', updated_at = ?
     WHERE id = 'default'`,
    [targetDate, doneNow, doneNow],
  );

  if (plannedSlots > 0 || createdPosts > 0) {
    await recordAuditLog({
      actorId,
      actorEmail,
      action: 'auto_publish.daily_planned',
      resourceType: 'auto_publish_config',
      resourceId: targetDate,
      details: `Planned ${plannedSlots} slots (${createdPosts} posts, ${skippedSlots} skipped slots, ${skippedDestinations} skipped destinations) for ${targetDate} (${config.timezone})`,
    });
  }

  return {
    scheduleDate: targetDate,
    plannedSlots,
    createdPosts,
    skippedSlots,
    skippedDestinations,
  };
}

export async function getAutoPublishDashboardStatus(scheduleDateOverride?: string): Promise<AutoPublishStatusResponse> {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const todayInZone = getZonedDateAndTimeParts(new Date(), config.timezone).date;

  // Show today's date, or if today has no slots and tomorrow was planned, still query today by default (or override)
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
            p.platform_url as post_platform_url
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
      reason: String(r['reason'] || ''),
      createdAt: String(r['created_at'] || ''),
      updatedAt: String(r['updated_at'] || ''),
    };
  });

  const activeJobs = todaySlots.filter((s) => s.postId && s.status !== 'cancelled');
  const plannedArticleSet = new Set(
    todaySlots.filter((s) => s.articleId && s.status !== 'skipped' && s.status !== 'cancelled').map((s) => s.articleId!),
  );

  const nextScheduledSlot = todaySlots
    .filter((s) => (s.status === 'scheduled' || s.status === 'pending_approval') && s.scheduledAt)
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];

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

  return {
    config,
    scheduleDate,
    nextPublicationAt: nextScheduledSlot?.scheduledAt ?? null,
    nextSlotTime: nextScheduledSlot?.slotTime ?? null,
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
    },
    participatingAccounts,
    todaySlots,
    recentHistory,
  };
}
