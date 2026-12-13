import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPlatformSpec, isValidSocialPlatform } from '../shared/platforms.ts';
import type {
  AppSettingsMap,
  PlatformPostConfig,
  PostMediaItem,
  PostStatus,
  SocialPlatform,
} from '../shared/types.ts';
import { getDb } from './db.ts';
import { CACHE_KEYS, appCache } from './cache.ts';
import { buildSignedMediaUrl } from './oauthHelpers.ts';
import { getPlatformAdapter } from './platforms/registry.ts';
import { PlatformApiError, type MediaAssetPayload } from './platforms/types.ts';
import {
  formatPlatformContent,
  inferMediaKind,
  normalizeMediaItems,
  validateApprovalForPublish,
  validatePostForPlatform,
} from './rules.ts';
import { isTikTokAppAudited, isYouTubeAppAudited } from './runtimeConfig.ts';
import { syncAutoPublishSlotForPost } from './scheduler.ts';
import { decryptSecret, encryptSecret, recordAuditLog, validateExternalHttpUrl } from './security.ts';

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');

export const DEFAULT_PUBLISH_LEASE_MS = 120_000;
export const PUBLISH_HEARTBEAT_INTERVAL_MS = 30_000;

const refreshMutexes = new Map<string, Promise<unknown>>();

async function withAccountRefreshLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const prev = refreshMutexes.get(accountId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  refreshMutexes.set(accountId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (refreshMutexes.get(accountId) === chained) {
      refreshMutexes.delete(accountId);
    }
  }
}

export function getUploadsDir(): string {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
}

export function validateMediaMagicBytes(
  buffer: Buffer,
  expectedExt: '.jpg' | '.png' | '.gif' | '.webp' | '.mp4' | '.mov' | '.webm',
): boolean {
  if (!buffer || buffer.byteLength < 4) return false;
  switch (expectedExt) {
    case '.jpg':
      return buffer.byteLength >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case '.png':
      return (
        buffer.byteLength >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case '.gif': {
      if (buffer.byteLength < 6) return false;
      const sig = buffer.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    case '.webp':
      return (
        buffer.byteLength >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case '.mp4':
      return buffer.byteLength >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    case '.mov': {
      if (buffer.byteLength < 8) return false;
      const box = buffer.subarray(4, 8).toString('ascii');
      return box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'mdat' || box === 'free';
    }
    case '.webm':
      return (
        buffer.byteLength >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    default:
      return false;
  }
}

export function detectImageMimeFromMagicBytes(
  buffer: Buffer,
): 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | null {
  if (!buffer || buffer.byteLength < 4) return null;
  if (validateMediaMagicBytes(buffer, '.jpg')) return 'image/jpeg';
  if (validateMediaMagicBytes(buffer, '.png')) return 'image/png';
  if (validateMediaMagicBytes(buffer, '.gif')) return 'image/gif';
  if (validateMediaMagicBytes(buffer, '.webp')) return 'image/webp';
  return null;
}

export async function cleanupUnusedUploads(options: { minAgeMs?: number } = {}): Promise<{
  scanned: number;
  deleted: string[];
  reclaimedBytes: number;
}> {
  const minAgeMs = Math.max(options.minAgeMs ?? 24 * 60 * 60 * 1000, 0);
  const uploadsDir = getUploadsDir();
  const entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  if (files.length === 0) return { scanned: 0, deleted: [], reclaimedBytes: 0 };

  const db = await getDb();
  const rows = await db.query<{
    media_urls_json: string;
    media_items_json: string | null;
    article_image_url: string | null;
  }>(
    `SELECT media_urls_json, media_items_json, article_image_url
     FROM posts
     WHERE status <> 'cancelled' OR archived_at IS NOT NULL`,
  );

  const articleRows = await db.query<{ image_url: string | null }>(
    `SELECT image_url FROM news_articles WHERE image_url LIKE '/api/uploads/%'`,
  );

  const referenced = new Set<string>();
  const recordUrl = (u: string) => {
    if (typeof u === 'string' && u.startsWith('/api/uploads/')) {
      const base = u.slice('/api/uploads/'.length).split('?')[0];
      if (/^[a-zA-Z0-9._-]+$/.test(base)) referenced.add(base);
    }
  };
  for (const row of rows) {
    try {
      const urls = JSON.parse(row.media_urls_json || '[]') as string[];
      if (Array.isArray(urls)) urls.forEach(recordUrl);
    } catch {
      // Ignore malformed JSON row
    }
    try {
      const items = JSON.parse(row.media_items_json || '[]') as Array<{ url?: string }>;
      if (Array.isArray(items)) items.forEach((it) => it?.url && recordUrl(it.url));
    } catch {
      // Ignore malformed JSON row
    }
    if (row.article_image_url) {
      recordUrl(row.article_image_url);
    }
  }
  for (const art of articleRows) {
    if (art.image_url) recordUrl(art.image_url);
  }

  const cutoffMs = Date.now() - minAgeMs;
  const deleted: string[] = [];
  let reclaimedBytes = 0;
  for (const file of files) {
    if (referenced.has(file)) continue;
    const resolved = path.resolve(uploadsDir, file);
    if (!resolved.startsWith(uploadsDir + path.sep)) continue;
    try {
      const stat = fs.statSync(resolved);
      if (stat.mtimeMs <= cutoffMs) {
        fs.unlinkSync(resolved);
        deleted.push(file);
        reclaimedBytes += stat.size;
      }
    } catch {
      // Ignore concurrent deletion
    }
  }
  return { scanned: files.length, deleted, reclaimedBytes };
}

export async function loadAppSettings(): Promise<AppSettingsMap> {
  const db = await getDb();
  const rows = await db.query<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return {
    require_approval_for_all: map['require_approval_for_all'] !== 'false',
    require_approval_for_ai: map['require_approval_for_ai'] !== 'false',
    auto_fetch_newsplus: map['auto_fetch_newsplus'] !== 'false',
    auto_draft_top_articles: map['auto_draft_top_articles'] === 'true',
    default_timezone: map['default_timezone'] || 'Africa/Kigali',
    target_linkedin_profile_url:
      map['target_linkedin_profile_url'] || 'https://www.linkedin.com/in/musonijulius/',
  };
}

function extensionToMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.mp4':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.webm':
      return 'video/webm';
    case '.m4v':
      return 'video/mp4';
    default:
      return 'image/jpeg';
  }
}

export function loadLocalUploadBuffer(
  mediaUrl: string,
): { buffer: Buffer; mimeType: string; fileName: string; kind: 'image' | 'video' } | null {
  const prefix = '/api/uploads/';
  if (!mediaUrl.startsWith(prefix)) return null;
  const filename = mediaUrl.slice(prefix.length);
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const baseDir = getUploadsDir();
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  const buffer = fs.readFileSync(resolved);
  const mimeType = extensionToMimeType(path.extname(filename));
  const kind = inferMediaKind(filename, mimeType);
  return { buffer, mimeType, fileName: filename, kind };
}

export async function fetchExternalMediaBuffer(
  url: string,
  maxBytes = 100 * 1024 * 1024,
  options: { imageOnly?: boolean; linkedInCompatibleImageOnly?: boolean } = {},
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  try {
    validateExternalHttpUrl(url);
    const acceptHeader = options.imageOnly || options.linkedInCompatibleImageOnly
      ? 'image/jpeg,image/png,image/gif,*/*;q=0.5'
      : 'image/jpeg,image/png,image/gif,video/mp4,video/quicktime,*/*;q=0.5';
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(30_000),
      headers: {
        Accept: acceptHeader,
        'User-Agent': 'NewsPlusSocialPublisher/2.0 (+https://publisher.newsplus.ink)',
      },
    });
    if (!resp.ok) return null;
    const contentLength = Number(resp.headers.get('content-length') || '0');
    if (contentLength > maxBytes) return null;
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxBytes) return null;
    const buffer = Buffer.from(arrayBuf);
    const rawContentType = (resp.headers.get('content-type') || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase();

    const detectedImageMime = detectImageMimeFromMagicBytes(buffer);
    if (options.linkedInCompatibleImageOnly) {
      if (
        detectedImageMime === 'image/jpeg' ||
        detectedImageMime === 'image/png' ||
        detectedImageMime === 'image/gif'
      ) {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }

    if (options.imageOnly) {
      if (detectedImageMime) {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }

    if (detectedImageMime) {
      return { buffer, mimeType: detectedImageMime };
    }

    if (
      rawContentType.startsWith('text/') ||
      rawContentType === 'application/json' ||
      rawContentType === 'application/xml' ||
      rawContentType === 'application/xhtml+xml'
    ) {
      return null;
    }

    const mimeType = rawContentType === 'image/jpg' ? 'image/jpeg' : rawContentType;
    return { buffer, mimeType };
  } catch {
    return null;
  }
}

export interface PublishResult {
  ok: boolean;
  postId: string;
  platformPostId?: string;
  platformUrl?: string;
  error?: string;
}

export interface PublishExecutionOptions {
  leaseMs?: number;
  heartbeatIntervalMs?: number;
}

export async function executePublishPost(
  postId: string,
  actor: { id: string; email: string },
  options: PublishExecutionOptions = {},
): Promise<PublishResult> {
  const db = await getDb();
  const settings = await loadAppSettings();
  const leaseMs = Math.max(options.leaseMs ?? DEFAULT_PUBLISH_LEASE_MS, 500);
  const heartbeatIntervalMs = Math.max(
    options.heartbeatIntervalMs ?? PUBLISH_HEARTBEAT_INTERVAL_MS,
    100,
  );

  const post = await db.get<{
    id: string;
    title: string;
    content: string;
    hashtags_json: string;
    media_urls_json: string;
    media_items_json: string | null;
    platform_config_json: string | null;
    article_id: string | null;
    article_url: string;
    article_title: string;
    article_summary: string;
    article_image_url: string;
    account_id: string | null;
    platform: string;
    status: PostStatus;
    ai_generated: number | boolean;
    approval_required: number | boolean;
    approved_by: string | null;
    approved_at: string | null;
    auto_scheduled: number | boolean;
    retry_count: number;
  }>('SELECT * FROM posts WHERE id = ?', [postId]);

  if (!post) {
    return { ok: false, postId, error: 'Post not found.' };
  }

  const platform: SocialPlatform = isValidSocialPlatform(post.platform) ? post.platform : 'linkedin';
  const spec = getPlatformSpec(platform);
  const adapter = getPlatformAdapter(platform);

  const approvalCheck = validateApprovalForPublish(
    {
      aiGenerated: Boolean(post.ai_generated),
      approvalRequired: Boolean(post.approval_required),
      approvedBy: post.approved_by,
      approvedAt: post.approved_at,
      status: post.status,
    },
    settings,
  );
  if (!approvalCheck.ok) {
    return { ok: false, postId, error: approvalCheck.reason };
  }

  // Resolve target connected social account for this platform.
  // If unassigned on an article post, skip accounts that already have an active post for the same article
  // so finalizing account_id does not trigger a unique index violation after calling the external API.
  const account = post.account_id
    ? await db.get<{
        id: string;
        platform: string;
        platform_account_id: string;
        display_name: string;
        encrypted_access_token: string;
        encrypted_refresh_token: string;
        token_expires_at: string | null;
        metadata_json: string | null;
        status: string;
      }>('SELECT * FROM social_accounts WHERE id = ?', [post.account_id])
    : post.article_id
      ? await db.get<{
          id: string;
          platform: string;
          platform_account_id: string;
          display_name: string;
          encrypted_access_token: string;
          encrypted_refresh_token: string;
          token_expires_at: string | null;
          metadata_json: string | null;
          status: string;
        }>(
          `SELECT sa.*
           FROM social_accounts sa
           WHERE sa.platform = ?
             AND sa.status = 'connected'
             AND NOT EXISTS (
               SELECT 1 FROM posts p2
               WHERE p2.article_id = ?
                 AND p2.account_id = sa.id
                 AND p2.status <> 'cancelled'
                 AND p2.id <> ?
             )
           ORDER BY sa.updated_at DESC
           LIMIT 1`,
          [platform, post.article_id, post.id],
        )
      : await db.get<{
          id: string;
          platform: string;
          platform_account_id: string;
          display_name: string;
          encrypted_access_token: string;
          encrypted_refresh_token: string;
          token_expires_at: string | null;
          metadata_json: string | null;
          status: string;
        }>(
          `SELECT * FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
          [platform],
        );

  if (!account || account.status === 'disconnected') {
    return {
      ok: false,
      postId,
      error: `No connected ${spec.label} account. Connect ${spec.label} in Accounts & Setup before publishing.`,
    };
  }
  if (account.platform !== platform) {
    return {
      ok: false,
      postId,
      error: `Selected account belongs to ${account.platform}, but this post targets ${spec.label}.`,
    };
  }
  if (account.status === 'expired') {
    return {
      ok: false,
      postId,
      error: `${spec.label} access token has expired. Reconnect your ${spec.label} account to resume publishing.`,
    };
  }

  // Atomic lease lock acquisition to prevent concurrent or duplicate publishing
  const lockToken = crypto.randomUUID();
  const lockOwner = `${os.hostname()}:${process.pid}`;
  const acquiredAt = new Date();
  const lockRes = await db.run(
    `UPDATE posts
     SET status = 'publishing',
         publish_lock_token = ?,
         publish_lock_owner = ?,
         publish_lock_heartbeat_at = ?,
         publish_lock_expires_at = ?,
         updated_at = ?
     WHERE id = ?
       AND status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'failed')
       AND publish_lock_token = ''`,
    [
      lockToken,
      lockOwner,
      acquiredAt.toISOString(),
      new Date(acquiredAt.getTime() + leaseMs).toISOString(),
      acquiredAt.toISOString(),
      postId,
    ],
  );
  if (lockRes.changes === 0) {
    return {
      ok: false,
      postId,
      error: 'Post is already publishing or has already been published.',
    };
  }

  const renewLease = async (): Promise<boolean> => {
    const beatAt = new Date();
    const res = await db.run(
      `UPDATE posts
       SET publish_lock_heartbeat_at = ?,
           publish_lock_expires_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        beatAt.toISOString(),
        new Date(beatAt.getTime() + leaseMs).toISOString(),
        beatAt.toISOString(),
        postId,
        lockToken,
      ],
    );
    return res.changes > 0;
  };

  const heartbeatTimer = setInterval(() => {
    void renewLease().catch(() => {});
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  try {
    let accessToken = '';
    try {
      accessToken = decryptSecret(account.encrypted_access_token);
    } catch {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        'Stored OAuth token could not be decrypted.',
      );
      return { ok: false, postId, error: 'Stored OAuth token could not be decrypted.' };
    }

    // Refresh token proactively under a per-account mutex so concurrent publishes never race
    // single-use rotating refresh tokens (e.g. TikTok). Re-read DB row inside lock first.
    if (
      account.token_expires_at &&
      new Date(account.token_expires_at).getTime() <= Date.now() + 5 * 60 * 1000
    ) {
      const refreshOutcome = await withAccountRefreshLock(account.id, async () => {
        const latest = await db.get<{
          encrypted_access_token: string;
          encrypted_refresh_token: string;
          token_expires_at: string | null;
          status: string;
        }>(
          `SELECT encrypted_access_token, encrypted_refresh_token, token_expires_at, status
           FROM social_accounts WHERE id = ?`,
          [account.id],
        );

        if (!latest || latest.status === 'disconnected') {
          return {
            ok: false as const,
            error: `No connected ${spec.label} account. Reconnect ${spec.label} in Accounts & Setup.`,
          };
        }

        if (
          latest.status === 'connected' &&
          latest.token_expires_at &&
          new Date(latest.token_expires_at).getTime() > Date.now() + 5 * 60 * 1000
        ) {
          return {
            ok: true as const,
            accessToken: decryptSecret(latest.encrypted_access_token),
          };
        }

        const refreshEnc = latest.encrypted_refresh_token || account.encrypted_refresh_token;
        if (refreshEnc && adapter.refreshAccessToken) {
          try {
            const refreshPlain = decryptSecret(refreshEnc);
            const refreshed = await adapter.refreshAccessToken(refreshPlain);
            const newExpires = refreshed.expiresInSec
              ? new Date(Date.now() + refreshed.expiresInSec * 1000).toISOString()
              : null;
            await db.run(
              `UPDATE social_accounts
               SET encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?, status = 'connected', updated_at = ?
               WHERE id = ?`,
              [
                encryptSecret(refreshed.accessToken),
                refreshed.refreshToken ? encryptSecret(refreshed.refreshToken) : refreshEnc,
                newExpires,
                new Date().toISOString(),
                account.id,
              ],
            );
            return { ok: true as const, accessToken: refreshed.accessToken };
          } catch {
            await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
              new Date().toISOString(),
              account.id,
            ]);
            return {
              ok: false as const,
              error: `${spec.label} access token expired and refresh failed. Please reconnect ${spec.label}.`,
            };
          }
        }

        await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          account.id,
        ]);
        return {
          ok: false as const,
          error: `${spec.label} access token expired. Please reconnect your ${spec.label} account.`,
        };
      });

      if (!refreshOutcome.ok) {
        await markPublishFailure(
          db,
          { ...post, platform },
          account,
          actor,
          lockToken,
          refreshOutcome.error,
        );
        return { ok: false, postId, error: refreshOutcome.error };
      }
      accessToken = refreshOutcome.accessToken;
    }

    let hashtags: string[] = [];
    let mediaUrls: string[] = [];
    let rawMediaItems: PostMediaItem[] = [];
    let platformConfig: PlatformPostConfig = {};
    let accountMetadata: Record<string, unknown> = {};

    try {
      hashtags = JSON.parse(post.hashtags_json || '[]') as string[];
    } catch {
      hashtags = [];
    }
    try {
      mediaUrls = JSON.parse(post.media_urls_json || '[]') as string[];
    } catch {
      mediaUrls = [];
    }
    try {
      rawMediaItems = JSON.parse(post.media_items_json || '[]') as PostMediaItem[];
    } catch {
      rawMediaItems = [];
    }
    try {
      platformConfig = JSON.parse(post.platform_config_json || '{}') as PlatformPostConfig;
    } catch {
      platformConfig = {};
    }
    try {
      accountMetadata = JSON.parse(account.metadata_json || '{}') as Record<string, unknown>;
    } catch {
      accountMetadata = {};
    }

    const mediaItems = normalizeMediaItems(mediaUrls, rawMediaItems);
    const platformCheck = validatePostForPlatform(
      {
        platform,
        title: post.title,
        content: post.content,
        hashtags,
        mediaItems,
        articleUrl: post.article_url,
        platformConfig,
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited(),
      },
    );
    if (!platformCheck.ok) {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        platformCheck.reason,
      );
      return { ok: false, postId, error: platformCheck.reason };
    }

    const formatted = formatPlatformContent(platform, {
      content: post.content,
      hashtags,
      articleUrl: post.article_url,
      title: platformConfig.youtubeTitle || post.title,
    });

    const mediaPayloads: MediaAssetPayload[] = [];
    for (const item of mediaItems.slice(0, 35)) {
      const local = loadLocalUploadBuffer(item.url);
      if (local) {
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || local.kind,
          mimeType: item.mimeType || local.mimeType,
          buffer: local.buffer,
          fileName: item.fileName || local.fileName,
          publicFetchUrl: buildSignedMediaUrl(local.fileName, 1800),
          altText: post.title || `${spec.label} attachment`,
        });
        continue;
      }

      if (item.url.startsWith('http://') || item.url.startsWith('https://')) {
        const fetched = await fetchExternalMediaBuffer(
          item.url,
          Math.max(spec.mediaLimits.maxVideoSizeMb, spec.mediaLimits.maxImageSizeMb) * 1024 * 1024,
        );
        const resolvedMime =
          item.mimeType || fetched?.mimeType || (item.kind === 'video' ? 'video/mp4' : 'image/jpeg');
        const resolvedKind = inferMediaKind(item.url, resolvedMime);
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || resolvedKind,
          mimeType: resolvedMime,
          buffer: fetched?.buffer,
          fileName: item.fileName,
          publicFetchUrl: item.url,
          altText: post.title || `${spec.label} attachment`,
        });
      }
    }

    let articleThumbnail: { buffer: Buffer; mimeType: string } | undefined;
    if (mediaPayloads.length === 0 && post.article_url) {
      let resolvedArticleImageUrl = post.article_image_url || '';
      if (!resolvedArticleImageUrl && post.article_id) {
        const linkedArticle = await db.get<{ image_url: string }>(
          `SELECT image_url FROM news_articles WHERE id = ?`,
          [post.article_id],
        );
        if (linkedArticle?.image_url) {
          resolvedArticleImageUrl = linkedArticle.image_url;
        }
      }
      if (resolvedArticleImageUrl) {
        if (resolvedArticleImageUrl.startsWith('/api/uploads/')) {
          const localThumb = loadLocalUploadBuffer(resolvedArticleImageUrl);
          if (localThumb && localThumb.kind === 'image') {
            articleThumbnail = { buffer: localThumb.buffer, mimeType: localThumb.mimeType };
          }
        } else {
          const fetchedThumb = await fetchExternalMediaBuffer(resolvedArticleImageUrl, 8 * 1024 * 1024, {
            imageOnly: true,
            linkedInCompatibleImageOnly: platform === 'linkedin',
          });
          if (fetchedThumb && fetchedThumb.mimeType.startsWith('image/')) {
            articleThumbnail = fetchedThumb;
          }
        }
      }
    }

    // Fenced pre-send lease verification before mutating external platform state
    const lockActive = await renewLease();
    if (!lockActive) {
      return {
        ok: false,
        postId,
        error: `Publishing lease expired or was reclaimed before ${spec.label} request was sent.`,
      };
    }

    const result = await adapter.publish({
      accessToken,
      account: {
        id: account.id,
        platformAccountId: account.platform_account_id,
        displayName: account.display_name,
        metadata: accountMetadata,
      },
      title: formatted.title || post.title || post.article_title || 'News+ Update',
      formattedText: formatted.text,
      hashtags: formatted.hashtags,
      articleUrl: post.article_url || '',
      articleTitle: post.article_title || post.title || 'News+ Story',
      articleSummary: post.article_summary || '',
      articleThumbnail,
      media: mediaPayloads,
      platformConfig,
    });

    const finalizeOutcome = await finalizePublishedPost(db, {
      postId: post.id,
      platform,
      accountId: account.id,
      accountDisplayName: account.display_name,
      commentary: formatted.text,
      articleUrl: post.article_url || '',
      articleTitle: post.article_title || '',
      approvedBy: post.approved_by || actor.email,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl || '',
      metadata: result.metadata,
      lockToken,
    }).catch(async (txErr: unknown) => {
      const txMsg = txErr instanceof Error ? txErr.message : 'Database transaction rolled back';
      const rollbackMsg = `External ${spec.label} post succeeded (${result.platformPostId}), but atomic database finalization rolled back (${txMsg}). Automatic retry is disabled; reconcile status before any manual action.`;
      await recordAuditLog({
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'post.finalization_rolled_back',
        resourceType: 'post',
        resourceId: post.id,
        details: rollbackMsg,
      });
      return { ok: false as const, reason: 'rolled_back' as const, error: rollbackMsg };
    });

    if (!finalizeOutcome.ok) {
      if (finalizeOutcome.reason === 'lock_lost') {
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'post.publish_lock_lost',
          resourceType: 'post',
          resourceId: post.id,
          details: `${finalizeOutcome.error} (${spec.label} returned ${result.platformPostId})`,
        });
      }
      return { ok: false, postId: post.id, error: finalizeOutcome.error };
    }

    await syncAutoPublishSlotForPost(post.id).catch(() => {});
    if (post.auto_scheduled) {
      const pubNow = new Date().toISOString();
      await db
        .run(
          `UPDATE auto_publish_config
           SET last_published_at = ?, last_worker_status = 'published', last_error = ''
           WHERE id = 'default'`,
          [pubNow],
        )
        .catch(() => {});
    }

    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'post.published',
      resourceType: 'post',
      resourceId: post.id,
      details: `Published to ${spec.label} (${account.display_name}) -> ${result.platformPostId}`,
    });

    appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
    appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);

    return {
      ok: true,
      postId: post.id,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl,
    };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : `Unknown ${spec.label} publishing error`;
    const isPlatformErr = err instanceof PlatformApiError;
    const isUncertainOutcome = !isPlatformErr || err.isUncertain;
    const canAutoRetry =
      isPlatformErr && !err.isPermanent && !err.isUncertain && Number(post.retry_count || 0) < 3;

    if (canAutoRetry) {
      const nextAttempt = Number(post.retry_count || 0) + 1;
      const delaySec = Math.min(
        900,
        Math.max(30, err.retryAfterSec ?? 60 * Math.pow(2, nextAttempt - 1)),
      );
      const retryAt = new Date(Date.now() + delaySec * 1000).toISOString();
      const scheduledRes = await db.run(
        `UPDATE posts
         SET status = 'scheduled',
             scheduled_at = ?,
             retry_count = ?,
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [
          retryAt,
          nextAttempt,
          `Rate limited/transient ${spec.label} response (${rawMessage}). Retry #${nextAttempt} scheduled for ${retryAt}.`,
          new Date().toISOString(),
          post.id,
          lockToken,
        ],
      );
      if (scheduledRes.changes === 1) {
        await syncAutoPublishSlotForPost(post.id).catch(() => {});
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'post.retry_scheduled',
          resourceType: 'post',
          resourceId: post.id,
          details: `Scheduled retry #${nextAttempt} at ${retryAt} after transient error: ${rawMessage}`,
        });
        return {
          ok: false,
          postId: post.id,
          error: `Transient ${spec.label} error; retry #${nextAttempt} scheduled in ${delaySec}s.`,
        };
      }
    }

    const message = isUncertainOutcome
      ? `Uncertain ${spec.label} API outcome (${rawMessage}). Automatic retry is disabled; verify on ${spec.label} before retrying manually.`
      : rawMessage;
    await markPublishFailure(db, { ...post, platform }, account, actor, lockToken, message, {
      markAccountExpired: isPlatformErr && err.isTokenExpired,
    });
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export interface FinalizePublishedPostInput {
  postId: string;
  platform?: SocialPlatform;
  accountId: string;
  accountDisplayName: string;
  commentary: string;
  articleUrl: string;
  articleTitle: string;
  approvedBy: string;
  platformPostId: string;
  platformUrl?: string;
  metadata?: Record<string, unknown>;
  lockToken: string;
}

export async function finalizePublishedPost(
  db: Awaited<ReturnType<typeof getDb>>,
  input: FinalizePublishedPostInput,
): Promise<
  | { ok: true }
  | { ok: false; reason: 'lock_lost'; error: string }
> {
  const now = new Date().toISOString();
  const platform = input.platform || 'linkedin';
  const platformUrl = input.platformUrl || '';
  const metadataJson = JSON.stringify(input.metadata || {});

  return db.transaction(async (tx) => {
    const finalizeRes = await tx.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           platform_url = ?, error_message = '', is_paused = ?, publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        input.accountId,
        now,
        input.platformPostId,
        platformUrl,
        false,
        now,
        input.postId,
        input.lockToken,
      ],
    );

    if (finalizeRes.changes !== 1) {
      return {
        ok: false as const,
        reason: 'lock_lost' as const,
        error:
          'Publishing lock was lost before finalization; verify on the target platform whether the post was published before retrying.',
      };
    }

    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, '', ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        input.postId,
        input.accountId,
        platform,
        input.accountDisplayName,
        input.commentary,
        input.articleUrl,
        input.articleTitle,
        input.platformPostId,
        platformUrl,
        input.approvedBy,
        metadataJson,
        now,
        now,
      ],
    );

    return { ok: true as const };
  });
}

async function markPublishFailure(
  db: Awaited<ReturnType<typeof getDb>>,
  post: {
    id: string;
    platform: SocialPlatform;
    content: string;
    article_url: string;
    article_title: string;
    approved_by: string | null;
    retry_count: number;
  },
  account: { id: string; display_name: string },
  actor: { id: string; email: string },
  lockToken: string,
  errorMessage: string,
  options: { markAccountExpired?: boolean } = {},
): Promise<void> {
  const now = new Date().toISOString();
  const recorded = await db.transaction(async (tx) => {
    if (options.markAccountExpired) {
      await tx.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id,
      ]);
    }

    const failRes = await tx.run(
      `UPDATE posts
       SET status = 'failed', error_message = ?, retry_count = ?,
           publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [errorMessage, Number(post.retry_count || 0) + 1, now, post.id, lockToken],
    );

    if (failRes.changes !== 1) {
      return false;
    }

    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', '', '', ?, ?, '{}', ?, ?)`,
      [
        crypto.randomUUID(),
        post.id,
        account.id,
        post.platform || 'linkedin',
        account.display_name,
        post.content,
        post.article_url || '',
        post.article_title || '',
        errorMessage,
        post.approved_by || '',
        now,
        now,
      ],
    );

    return true;
  });

  if (!recorded) {
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'post.publish_lock_lost',
      resourceType: 'post',
      resourceId: post.id,
      details: `Publishing lock lost before recording failure: ${errorMessage}`,
    });
    return;
  }

  await syncAutoPublishSlotForPost(post.id).catch(() => {});

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'post.publish_failed',
    resourceType: 'post',
    resourceId: post.id,
    details: errorMessage,
  });
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}
