import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettingsMap, PostStatus } from '../shared/types.ts';
import { getDb } from './db.ts';
import {
  LinkedInApiError,
  fetchExternalImageBuffer,
  publishToLinkedInPostsApi,
  refreshLinkedInToken,
} from './linkedin.ts';
import { buildLinkedInCommentary, validateApprovalForPublish } from './rules.ts';
import { decryptSecret, encryptSecret, recordAuditLog } from './security.ts';

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');

export const DEFAULT_PUBLISH_LEASE_MS = 120_000;
export const PUBLISH_HEARTBEAT_INTERVAL_MS = 30_000;

export function getUploadsDir(): string {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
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

function loadLocalUploadBuffer(mediaUrl: string): { buffer: Buffer; mimeType: string } | null {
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
  const ext = path.extname(filename).toLowerCase();
  const mimeType =
    ext === '.png' ? 'image/png' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
  return { buffer, mimeType };
}

export interface PublishResult {
  ok: boolean;
  postId: string;
  platformPostId?: string;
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
    retry_count: number;
  }>('SELECT * FROM posts WHERE id = ?', [postId]);

  if (!post) {
    return { ok: false, postId, error: 'Post not found.' };
  }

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

  // Resolve connected LinkedIn account
  const account = post.account_id
    ? await db.get<{
        id: string;
        platform_account_id: string;
        display_name: string;
        encrypted_access_token: string;
        encrypted_refresh_token: string;
        token_expires_at: string | null;
        status: string;
      }>('SELECT * FROM social_accounts WHERE id = ?', [post.account_id])
    : await db.get<{
        id: string;
        platform_account_id: string;
        display_name: string;
        encrypted_access_token: string;
        encrypted_refresh_token: string;
        token_expires_at: string | null;
        status: string;
      }>(
        `SELECT * FROM social_accounts WHERE platform = 'linkedin' AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
      );

  if (!account || account.status === 'disconnected') {
    return {
      ok: false,
      postId,
      error:
        'No connected LinkedIn account. Connect your LinkedIn profile in Accounts before publishing.',
    };
  }
  if (account.status === 'expired') {
    return {
      ok: false,
      postId,
      error: 'LinkedIn access token has expired. Reconnect your LinkedIn account to resume publishing.',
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
        post,
        account,
        actor,
        lockToken,
        'Stored OAuth token could not be decrypted.',
      );
      return { ok: false, postId, error: 'Stored OAuth token could not be decrypted.' };
    }

    // Refresh token proactively if near expiration and refresh_token is available
    if (
      account.token_expires_at &&
      new Date(account.token_expires_at).getTime() <= Date.now() + 5 * 60 * 1000
    ) {
      if (account.encrypted_refresh_token) {
        try {
          const refreshPlain = decryptSecret(account.encrypted_refresh_token);
          const refreshed = await refreshLinkedInToken(refreshPlain);
          accessToken = refreshed.access_token;
          const newExpires = new Date(Date.now() + refreshed.expires_in * 1000).toISOString();
          await db.run(
            `UPDATE social_accounts
             SET encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?, status = 'connected', updated_at = ?
             WHERE id = ?`,
            [
              encryptSecret(refreshed.access_token),
              refreshed.refresh_token
                ? encryptSecret(refreshed.refresh_token)
                : account.encrypted_refresh_token,
              newExpires,
              new Date().toISOString(),
              account.id,
            ],
          );
        } catch {
          await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
            new Date().toISOString(),
            account.id,
          ]);
          const msg = 'LinkedIn access token expired and refresh failed. Please reconnect LinkedIn.';
          await markPublishFailure(db, post, account, actor, lockToken, msg);
          return { ok: false, postId, error: msg };
        }
      } else {
        await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          account.id,
        ]);
        const msg = 'LinkedIn access token expired. Please reconnect your LinkedIn account.';
        await markPublishFailure(db, post, account, actor, lockToken, msg);
        return { ok: false, postId, error: msg };
      }
    }

    const hashtags = JSON.parse(post.hashtags_json || '[]') as string[];
    const mediaUrls = JSON.parse(post.media_urls_json || '[]') as string[];
    const commentary = buildLinkedInCommentary(post.content, hashtags, post.article_url);

    const images: Array<{ buffer: Buffer; mimeType: string; altText?: string }> = [];
    for (const url of mediaUrls.slice(0, 20)) {
      const local = loadLocalUploadBuffer(url);
      if (local) {
        images.push({ ...local, altText: post.title || 'LinkedIn image attachment' });
        continue;
      }
      if (url.startsWith('http://') || url.startsWith('https://')) {
        const fetched = await fetchExternalImageBuffer(url);
        if (fetched) {
          images.push({ ...fetched, altText: post.title || 'LinkedIn image attachment' });
        }
      }
    }

    let articlePayload:
      | {
          source: string;
          title: string;
          description: string;
          thumbnailImage?: { buffer: Buffer; mimeType: string };
        }
      | undefined;

    if (images.length === 0 && post.article_url) {
      let thumb: { buffer: Buffer; mimeType: string } | undefined;
      if (post.article_image_url) {
        const fetchedThumb = await fetchExternalImageBuffer(post.article_image_url);
        if (fetchedThumb) thumb = fetchedThumb;
      }
      articlePayload = {
        source: post.article_url,
        title: post.article_title || post.title || 'News+ Story',
        description: post.article_summary || '',
        thumbnailImage: thumb,
      };
    }

    // Fenced pre-send lease verification before mutating external LinkedIn state
    const lockActive = await renewLease();
    if (!lockActive) {
      return {
        ok: false,
        postId,
        error: 'Publishing lease expired or was reclaimed before LinkedIn request was sent.',
      };
    }

    const result = await publishToLinkedInPostsApi({
      accessToken,
      personId: account.platform_account_id,
      commentary,
      images: images.length > 0 ? images : undefined,
      article: articlePayload,
    });

    const finalizeOutcome = await finalizePublishedPost(db, {
      postId: post.id,
      accountId: account.id,
      accountDisplayName: account.display_name,
      commentary,
      articleUrl: post.article_url || '',
      articleTitle: post.article_title || '',
      approvedBy: post.approved_by || actor.email,
      platformPostId: result.platformPostId,
      lockToken,
    }).catch(async (txErr: unknown) => {
      const txMsg = txErr instanceof Error ? txErr.message : 'Database transaction rolled back';
      const rollbackMsg = `External LinkedIn post succeeded (${result.platformPostId}), but atomic database finalization rolled back (${txMsg}). Automatic retry is disabled; reconcile status before any manual action.`;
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
          details: `${finalizeOutcome.error} (LinkedIn returned ${result.platformPostId})`,
        });
      }
      return { ok: false, postId: post.id, error: finalizeOutcome.error };
    }

    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'post.published',
      resourceType: 'post',
      resourceId: post.id,
      details: `Published to LinkedIn (${account.display_name}) -> ${result.platformPostId}`,
    });

    return { ok: true, postId: post.id, platformPostId: result.platformPostId };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'Unknown LinkedIn publishing error';
    const isUncertainOutcome =
      !(err instanceof LinkedInApiError) || err.isUncertain;
    const message = isUncertainOutcome
      ? `Uncertain LinkedIn API outcome (${rawMessage}). Automatic retry is disabled; verify on LinkedIn before retrying manually.`
      : rawMessage;
    await markPublishFailure(db, post, account, actor, lockToken, message, {
      markAccountExpired: err instanceof LinkedInApiError && err.isTokenExpired,
    });
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export interface FinalizePublishedPostInput {
  postId: string;
  accountId: string;
  accountDisplayName: string;
  commentary: string;
  articleUrl: string;
  articleTitle: string;
  approvedBy: string;
  platformPostId: string;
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
  return db.transaction(async (tx) => {
    const finalizeRes = await tx.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           error_message = '', publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [input.accountId, now, input.platformPostId, now, input.postId, input.lockToken],
    );

    if (finalizeRes.changes !== 1) {
      return {
        ok: false as const,
        reason: 'lock_lost' as const,
        error:
          'Publishing lock was lost before finalization; verify on LinkedIn whether the post was published before retrying.',
      };
    }

    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, error_details,
         approved_by, published_at, created_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, 'published', ?, '', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        input.postId,
        input.accountId,
        input.accountDisplayName,
        input.commentary,
        input.articleUrl,
        input.articleTitle,
        input.platformPostId,
        input.approvedBy,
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
         article_url, article_title, status, platform_post_id, error_details,
         approved_by, published_at, created_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, 'failed', '', ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        post.id,
        account.id,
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

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'post.publish_failed',
    resourceType: 'post',
    resourceId: post.id,
    details: errorMessage,
  });
}
