import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import type {
  AppSettingsMap,
  ArticleLinkedPostRef,
  DashboardSummary,
  NewsArticleItem,
  PlatformBreakdownItem,
  PlatformPostConfig,
  PostMediaItem,
  PostRecord,
  PostStatus,
  SocialAccountSummary,
  SocialAccountType,
  SocialPlatform,
  UserRole,
  WorkspaceUser,
} from './shared/types.ts';
import {
  ALL_SOCIAL_PLATFORMS,
  PLATFORM_SPECS,
  isValidSocialPlatform,
} from './shared/platforms.ts';
import {
  generateMultiPlatformArticleDrafts,
  generatePlatformTopicPost,
  transformPostContent,
} from './server/ai.ts';
import { CACHE_KEYS, appCache } from './server/cache.ts';
import { getEnvironmentStatus, logStartupConfigWarnings } from './server/config.ts';
import { getDb } from './server/db.ts';
import {
  RestoreConflictError,
  getSystemHealthReport,
  listArchivedPosts,
  pauseHousekeeping,
  restoreArchivedPost,
  resumeHousekeeping,
  runHousekeepingNow,
  updateHousekeepingConfig,
} from './server/housekeeping.ts';
import {
  LINKEDIN_OAUTH_SCOPES,
  buildLinkedInAuthorizeUrl,
  exchangeLinkedInCode,
  fetchLinkedInMemberProfile,
  getLinkedInApiVersion,
  isLinkedInConfigured,
} from './server/linkedin.ts';
import {
  createDraftFromNewsArticle,
  distributeNewsArticleToPlatforms,
  syncNewsPlusArticles,
} from './server/newsplus.ts';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  consumeOAuthState,
  consumePlatformOAuthState,
  createOAuthState,
  generatePkcePair,
  getLinkedInRedirectUri,
  getPlatformRedirectUri,
  renderOAuthCallbackHtml,
  verifySignedMediaToken,
} from './server/oauthHelpers.ts';
import { getPlatformAdapter } from './server/platforms/registry.ts';
import type { OAuthAccountUpsertItem } from './server/platforms/types.ts';
import {
  executePublishPost,
  getUploadsDir,
  loadAppSettings,
  validateMediaMagicBytes,
} from './server/publisher.ts';
import {
  canUserPerform,
  inferMediaKind,
  normalizeHashtags,
  normalizeMediaItems,
  resolvePostStatusAfterEdit,
  validateApprovalForPublish,
  validatePostForPlatform,
  type WorkspaceAction,
} from './server/rules.ts';
import {
  checkRateLimit,
  encryptSecret,
  hashPassword,
  hashToken,
  isAllowedRequestOrigin,
  recordAuditLog,
  sanitizeSafeHttpUrl,
  timingSafeEqualStrings,
  verifyPassword,
} from './server/security.ts';
import {
  getEffectiveAdminEmail,
  getEffectiveAdminPasscodeStatus,
  isTikTokAppAudited,
  isYouTubeAppAudited,
} from './server/runtimeConfig.ts';
import {
  bulkUpdateSafeAdminSettings,
  getAdminSettingsPayload,
  hydrateRuntimeConfigCache,
  inspectSqliteTargetPath,
  isValidAdminSettingKey,
  resetAdminSetting,
  testLinkedInConnection,
  testNewsPlusConnection,
  testPlatformConnection,
  updateAdminSetting,
} from './server/settingsStore.ts';
import {
  getAutoPublishDashboardStatus,
  pauseAutoScheduler,
  planDailyAutoPublish,
  resumeAutoScheduler,
  syncAutoPublishSlotForPost,
  updateAutoPublishConfig,
} from './server/scheduler.ts';
import { startBackgroundWorker } from './server/worker.ts';

interface AuthenticatedRequest extends Request {
  authUser?: WorkspaceUser;
}

const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.ip || '';
}

function parsePaginationParams(
  query: Request['query'],
  defaultLimit = 100,
  maxLimit = 200,
): { limit: number; offset: number } {
  const rawLimit = Number(query['limit']);
  const rawOffset = Number(query['offset']);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(Math.round(rawLimit), maxLimit)
      : defaultLimit;
  const offset =
    Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(Math.round(rawOffset), 50_000) : 0;
  return { limit, offset };
}

function invalidateWorkspaceCaches(): void {
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}

async function resolveSessionUser(req: Request): Promise<WorkspaceUser | null> {
  const rawToken =
    (req.cookies?.[SESSION_COOKIE_NAME] as string | undefined) ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : undefined);

  if (!rawToken) return null;
  const db = await getDb();
  const tokenHash = hashToken(rawToken);
  const row = await db.get<{
    user_id: string;
    expires_at: string;
    email: string;
    name: string;
    role: UserRole;
    active: number | boolean;
    created_at: string;
  }>(
    `SELECT s.user_id, s.expires_at, u.email, u.name, u.role, u.active, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash],
  );

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now() || !row.active) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return null;
  }

  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    role: row.role,
    active: Boolean(row.active),
    createdAt: row.created_at,
  };
}

function requireOriginForCookieMutation(req: Request, res: Response, next: NextFunction): void {
  const usesBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
  if (!usesBearer && !isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden request origin' });
    return;
  }
  next();
}

function requireAuth(action?: WorkspaceAction) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = await resolveSessionUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (action && !canUserPerform(user.role, action)) {
      res.status(403).json({ error: `Role '${user.role}' is not permitted to perform '${action}'` });
      return;
    }
    req.authUser = user;
    next();
  };
}

async function createSessionForUser(userId: string): Promise<string> {
  const db = await getDb();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [crypto.randomUUID(), userId, hashToken(rawToken), expiresAt],
  );
  return rawToken;
}

function mapPostRow(row: Record<string, unknown>): PostRecord {
  let hashtags: string[] = [];
  let mediaUrls: string[] = [];
  let parsedMediaItems: PostMediaItem[] = [];
  let platformConfig: PlatformPostConfig = {};
  try {
    hashtags = JSON.parse(String(row['hashtags_json'] || '[]')) as string[];
  } catch {
    hashtags = [];
  }
  try {
    mediaUrls = JSON.parse(String(row['media_urls_json'] || '[]')) as string[];
  } catch {
    mediaUrls = [];
  }
  try {
    parsedMediaItems = JSON.parse(String(row['media_items_json'] || '[]')) as PostMediaItem[];
  } catch {
    parsedMediaItems = [];
  }
  try {
    platformConfig = JSON.parse(String(row['platform_config_json'] || '{}')) as PlatformPostConfig;
  } catch {
    platformConfig = {};
  }
  const platform: SocialPlatform = isValidSocialPlatform(row['platform'])
    ? row['platform']
    : 'linkedin';
  const mediaItems = normalizeMediaItems(mediaUrls, parsedMediaItems);

  return {
    id: String(row['id']),
    title: String(row['title'] || ''),
    content: String(row['content'] || ''),
    hashtags,
    mediaUrls,
    mediaItems,
    platformConfig,
    distributionGroupId: String(row['distribution_group_id'] || ''),
    articleId: row['article_id'] ? String(row['article_id']) : null,
    articleUrl: String(row['article_url'] || ''),
    articleTitle: String(row['article_title'] || ''),
    articleSummary: String(row['article_summary'] || ''),
    articleImageUrl: String(row['article_image_url'] || ''),
    accountId: row['account_id'] ? String(row['account_id']) : null,
    accountName: row['account_name'] ? String(row['account_name']) : undefined,
    platform,
    status: String(row['status']) as PostStatus,
    aiGenerated: Boolean(row['ai_generated']),
    approvalRequired: Boolean(row['approval_required']),
    approvedBy: row['approved_by'] ? String(row['approved_by']) : null,
    approvedAt: row['approved_at'] ? String(row['approved_at']) : null,
    scheduledAt: row['scheduled_at'] ? String(row['scheduled_at']) : null,
    publishedAt: row['published_at'] ? String(row['published_at']) : null,
    platformPostId: String(row['platform_post_id'] || ''),
    platformUrl: String(row['platform_url'] || ''),
    errorMessage: String(row['error_message'] || ''),
    retryCount: Number(row['retry_count'] ?? 0),
    idempotencyKey: String(row['idempotency_key'] || ''),
    autoScheduled: Boolean(row['auto_scheduled']),
    autoScheduleDate: String(row['auto_schedule_date'] || ''),
    autoSlotTime: String(row['auto_slot_time'] || ''),
    isPaused: Boolean(row['is_paused']),
    editorialCategory: row['editorial_category']
      ? (String(row['editorial_category']) as PostRecord['editorialCategory'])
      : undefined,
    isRwanda:
      row['is_rwanda'] !== null && row['is_rwanda'] !== undefined
        ? Boolean(row['is_rwanda'])
        : undefined,
    approvalPolicy: row['approval_policy'] ? String(row['approval_policy']) : undefined,
    approvalReason: row['approval_reason'] ? String(row['approval_reason']) : undefined,
    createdBy: String(row['created_by'] || ''),
    createdAt: String(row['created_at'] || ''),
    updatedAt: String(row['updated_at'] || ''),
  };
}

function mapAccountRow(row: Record<string, unknown>): SocialAccountSummary {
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
}

async function upsertPlatformAccounts(
  userId: string,
  items: OAuthAccountUpsertItem[],
  ipAddress: string,
): Promise<string[]> {
  const db = await getDb();
  const now = new Date().toISOString();
  const savedIds: string[] = [];

  await db.transaction(async (tx) => {
    for (const item of items) {
      const expiresAt = item.expiresInSec
        ? new Date(Date.now() + item.expiresInSec * 1000).toISOString()
        : null;
      const encAccess = encryptSecret(item.accessToken);
      const encRefresh = item.refreshToken ? encryptSecret(item.refreshToken) : '';
      const metadataJson = JSON.stringify(item.metadata || {});

      const existing = await tx.get<{ id: string }>(
        `SELECT id FROM social_accounts WHERE platform = ? AND platform_account_id = ?`,
        [item.platform, item.platformAccountId],
      );

      let accountId = existing?.id;
      if (accountId) {
        await tx.run(
          `UPDATE social_accounts
           SET account_type = ?, profile_url = ?, display_name = ?, email = ?, avatar_url = ?,
               encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?,
               scopes = ?, metadata_json = ?, status = 'connected', connected_by = ?, updated_at = ?
           WHERE id = ?`,
          [
            item.accountType,
            item.profileUrl,
            item.displayName,
            item.email,
            item.avatarUrl,
            encAccess,
            encRefresh || '',
            expiresAt,
            item.scopes,
            metadataJson,
            userId,
            now,
            accountId,
          ],
        );
      } else {
        accountId = crypto.randomUUID();
        await tx.run(
          `INSERT INTO social_accounts (
             id, platform, account_type, platform_account_id, profile_url,
             display_name, email, avatar_url, encrypted_access_token,
             encrypted_refresh_token, token_expires_at, scopes, metadata_json, status,
             connected_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?)`,
          [
            accountId,
            item.platform,
            item.accountType,
            item.platformAccountId,
            item.profileUrl,
            item.displayName,
            item.email,
            item.avatarUrl,
            encAccess,
            encRefresh,
            expiresAt,
            item.scopes,
            metadataJson,
            userId,
            now,
            now,
          ],
        );
      }
      savedIds.push(accountId);
    }
  });

  for (const item of items) {
    await recordAuditLog({
      actorId: userId,
      actorEmail: item.email || '',
      action: `${item.platform}.account_connected`,
      resourceType: 'social_account',
      resourceId: item.platformAccountId,
      details: `Connected ${item.platform} account ${item.displayName} (${item.platformAccountId})`,
      ipAddress,
    });
  }

  return savedIds;
}

export async function createApp(): Promise<express.Express> {
  await getDb();
  await hydrateRuntimeConfigCache();
  if (process.env['NEWSPLUS_NO_AUTOSTART'] !== '1') {
    logStartupConfigWarnings();
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '15mb' }));
  app.use(cookieParser());

  // Enforce Origin validation on all cookie-authenticated API mutations
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    requireOriginForCookieMutation(req, res, next);
  });

  // Health endpoint
  app.get('/api/health', async (_req, res) => {
    const db = await getDb();
    res.json({ ok: true, dialect: db.dialect, timestamp: new Date().toISOString() });
  });

  // Safe configuration & environment validation status (Admin only, zero secret values returned)
  app.get('/api/system/env-status', requireAuth('manage_settings'), (_req, res) => {
    res.json(getEnvironmentStatus());
  });

  // --------------------------------------------------------------------------
  // Authentication & First-Run Admin Claim
  // --------------------------------------------------------------------------
  app.get('/api/auth/session', async (req, res) => {
    const db = await getDb();
    const userCountRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
    const userCount = Number(userCountRow?.cnt ?? 0);
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const passcodeConfigured = passcodeStatus.source !== 'unset';
    const user = await resolveSessionUser(req);

    res.json({
      needsSetup: userCount === 0 && !passcodeConfigured,
      envPasscodeConfigured: passcodeConfigured,
      authenticated: Boolean(user),
      user,
      defaultAdminEmail: getEffectiveAdminEmail(),
    });
  });

  app.post('/api/auth/setup', async (req, res) => {
    const limit = checkRateLimit(`setup:${getClientIp(req)}`, 10, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: 'Too many setup attempts. Try again shortly.' });
      return;
    }
    if (getEffectiveAdminPasscodeStatus().source !== 'unset') {
      res.status(403).json({ error: 'Setup is locked because ADMIN_PASSCODE is configured.' });
      return;
    }

    const db = await getDb();
    const existing = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
    if (Number(existing?.cnt ?? 0) > 0) {
      res.status(403).json({ error: 'Workspace admin has already been claimed.' });
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const name = String(req.body?.name || '').trim();
    const password = String(req.body?.password || '');

    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid admin email address.' });
      return;
    }
    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Please enter your full name.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Admin password must be at least 8 characters.' });
      return;
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, 'admin', ?, ?)`,
      [userId, email, name, passwordHash, true],
    );

    const sessionToken = await createSessionForUser(userId);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS,
    });

    await recordAuditLog({
      actorId: userId,
      actorEmail: email,
      action: 'auth.admin_claimed',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({
      user: {
        id: userId,
        email,
        name,
        role: 'admin',
        active: true,
        createdAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/auth/login', async (req, res) => {
    const limit = checkRateLimit(`login:${getClientIp(req)}`, 15, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit exceeded. Retry in ${limit.retryAfterSec}s.` });
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const db = await getDb();
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const effectiveAdminEmail = getEffectiveAdminEmail();

    let user = await db.get<{
      id: string;
      email: string;
      name: string;
      role: UserRole;
      password_hash: string;
      active: number | boolean;
      created_at: string;
    }>('SELECT * FROM users WHERE LOWER(email) = ?', [email]);

    let passcodeMatched = false;
    if (email === effectiveAdminEmail) {
      if (passcodeStatus.source === 'admin' && passcodeStatus.hash) {
        passcodeMatched = await verifyPassword(password, passcodeStatus.hash);
      } else if (passcodeStatus.source === 'env' && passcodeStatus.envPlain) {
        passcodeMatched = timingSafeEqualStrings(password, passcodeStatus.envPlain);
      }
    }

    if (passcodeMatched) {
      if (!user) {
        const adminId = crypto.randomUUID();
        const pwHash = await hashPassword(password);
        await db.run(
          `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Julius Musoni', 'admin', ?, ?)`,
          [adminId, email, pwHash, true],
        );
        user = await db.get('SELECT * FROM users WHERE id = ?', [adminId]);
      } else if (!user.active) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
    } else {
      if (!user || !user.active) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
      const valid = await verifyPassword(password, user.password_hash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
    }

    if (!user) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    const sessionToken = await createSessionForUser(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS,
    });

    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: getClientIp(req),
    });

    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        active: Boolean(user.active),
        createdAt: user.created_at,
      },
    });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (rawToken) {
      const db = await getDb();
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(rawToken)]);
    }
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Team & RBAC Management
  // --------------------------------------------------------------------------
  app.get('/api/users', requireAuth('manage_users'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      'SELECT id, email, name, role, active, created_at FROM users ORDER BY created_at ASC',
    );
    res.json({
      users: rows.map((r) => ({
        id: String(r['id']),
        email: String(r['email']),
        name: String(r['name']),
        role: String(r['role']) as UserRole,
        active: Boolean(r['active']),
        createdAt: String(r['created_at']),
      })),
    });
  });

  app.post('/api/users', requireAuth('manage_users'), async (req: AuthenticatedRequest, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const name = String(req.body?.name || '').trim();
    const role = String(req.body?.role || 'editor') as UserRole;
    const password = String(req.body?.password || '');
    if (!email || !email.includes('@') || !name || password.length < 8) {
      res.status(400).json({ error: 'Valid email, name, and 8+ character password are required.' });
      return;
    }
    if (!['admin', 'editor', 'viewer'].includes(role)) {
      res.status(400).json({ error: 'Invalid role.' });
      return;
    }
    const db = await getDb();
    const existing = await db.get<{ id: string }>('SELECT id FROM users WHERE LOWER(email) = ?', [email]);
    if (existing) {
      res.status(409).json({ error: 'A user with that email already exists.' });
      return;
    }
    const id = crypto.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      'INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, ?, ?, ?)',
      [id, email, name, role, passwordHash, true],
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'user.created',
      resourceType: 'user',
      resourceId: id,
      details: `${email} (${role})`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({
      user: { id, email, name, role, active: true, createdAt: new Date().toISOString() },
    });
  });

  app.patch('/api/users/:id', requireAuth('manage_users'), async (req: AuthenticatedRequest, res) => {
    const targetId = String(req.params['id'] || '');
    const role = req.body?.role as UserRole | undefined;
    const active = req.body?.active as boolean | undefined;
    if (targetId === req.authUser?.id && active === false) {
      res.status(400).json({ error: 'You cannot deactivate your own active admin session.' });
      return;
    }
    const db = await getDb();
    const target = await db.get<{ id: string; role: UserRole; active: number | boolean }>(
      'SELECT id, role, active FROM users WHERE id = ?',
      [targetId],
    );
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const nextRole = role && ['admin', 'editor', 'viewer'].includes(role) ? role : target.role;
    const nextActive = typeof active === 'boolean' ? active : Boolean(target.active);
    await db.run('UPDATE users SET role = ?, active = ?, updated_at = ? WHERE id = ?', [
      nextRole,
      Boolean(nextActive),
      new Date().toISOString(),
      targetId,
    ]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'user.updated',
      resourceType: 'user',
      resourceId: targetId,
      details: `role=${nextRole}, active=${nextActive}`,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Multi-Platform Specs, OAuth & Connected Accounts
  // --------------------------------------------------------------------------
  app.get('/api/platforms', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const accountRows = await db.query<{ platform: string; status: string }>(
      `SELECT platform, status FROM social_accounts`,
    );
    const ytAudited = isYouTubeAppAudited();
    const ttAudited = isTikTokAppAudited();
    const platforms = ALL_SOCIAL_PLATFORMS.map((p) => {
      const adapter = getPlatformAdapter(p);
      const spec = PLATFORM_SPECS[p];
      const matching = accountRows.filter((a) => a.platform === p);
      let publicPublishingAllowed = true;
      let auditStatusNote = spec.appReviewNotes;
      if (p === 'youtube') {
        publicPublishingAllowed = ytAudited;
        auditStatusNote = ytAudited
          ? 'YouTube Data API compliance audit enabled (YOUTUBE_APP_AUDITED=true): Public, Unlisted, and Private uploads permitted.'
          : 'Unaudited YouTube API project (YOUTUBE_APP_AUDITED=false): Restricted to Private video uploads only until YouTube API Services compliance audit approval.';
      } else if (p === 'tiktok') {
        publicPublishingAllowed = ttAudited;
        auditStatusNote = ttAudited
          ? 'TikTok Content Posting API audit enabled (TIKTOK_APP_AUDITED=true): Public, Friends, and Self-Only direct posting permitted.'
          : 'Unaudited TikTok app (TIKTOK_APP_AUDITED=false): Direct posting restricted to SELF_ONLY (Private) until TikTok Content Posting API audit approval.';
      }
      return {
        spec,
        configured: adapter.isConfigured(),
        redirectUri: getPlatformRedirectUri(p),
        accountsCount: matching.length,
        connectedCount: matching.filter((a) => a.status === 'connected').length,
        publicPublishingAllowed,
        auditStatusNote,
      };
    });
    res.json({ platforms });
  });

  app.get('/api/linkedin/config', requireAuth('view_workspace'), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({
      configured: isLinkedInConfigured(),
      redirectUri: getLinkedInRedirectUri(),
      apiVersion: getLinkedInApiVersion(),
      scopes: LINKEDIN_OAUTH_SCOPES,
      targetProfileUrl: settings.target_linkedin_profile_url,
    });
  });

  app.get('/api/linkedin/auth-url', requireAuth('manage_accounts'), async (req: AuthenticatedRequest, res) => {
    if (!isLinkedInConfigured()) {
      res.status(400).json({
        error:
          'LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are not configured on the server yet. See Settings > LinkedIn Setup.',
      });
      return;
    }
    const { state, nonce } = await createOAuthState(req.authUser!.id, {
      platform: 'linkedin',
      redirectUri: getLinkedInRedirectUri(),
    });
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1000,
    });
    const url = buildLinkedInAuthorizeUrl(state);
    res.json({ url });
  });

  app.get('/api/oauth/:platform/auth-url', requireAuth('manage_accounts'), async (req: AuthenticatedRequest, res) => {
    const rawPlatform = String(req.params['platform'] || '');
    if (!isValidSocialPlatform(rawPlatform)) {
      res.status(400).json({ error: `Unsupported social platform: ${rawPlatform}` });
      return;
    }
    const adapter = getPlatformAdapter(rawPlatform);
    const spec = PLATFORM_SPECS[rawPlatform];
    if (!adapter.isConfigured()) {
      res.status(400).json({
        error: `${spec.label} OAuth credentials are not configured yet. Configure them in Accounts & Setup -> Admin Settings.`,
      });
      return;
    }

    const redirectUri = getPlatformRedirectUri(rawPlatform);
    const pkce = rawPlatform === 'tiktok' ? generatePkcePair() : undefined;
    const { state, nonce } = await createOAuthState(req.authUser!.id, {
      platform: rawPlatform,
      codeVerifier: pkce?.codeVerifier,
      redirectUri,
    });
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1000,
    });
    const url = adapter.buildAuthorizeUrl({
      state,
      codeChallenge: pkce?.codeChallenge,
    });
    res.json({ url, redirectUri });
  });

  // Register both /auth/callback and /auth/callback/ per LinkedIn OAuth specification
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const errorParam = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const errorDesc =
      typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

    const stateCheck = await consumeOAuthState(state, stateNonce);
    if (errorParam || !code || !stateCheck.valid || !stateCheck.userId) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, errorDesc || errorParam || 'Invalid or expired OAuth state', 'LinkedIn', 'linkedin'));
      return;
    }

    try {
      const tokenData = await exchangeLinkedInCode(code);
      const profile = await fetchLinkedInMemberProfile(tokenData.access_token);
      const settings = await loadAppSettings();
      await upsertPlatformAccounts(
        stateCheck.userId,
        [
          {
            platform: 'linkedin',
            accountType: 'personal',
            platformAccountId: profile.sub,
            profileUrl: settings.target_linkedin_profile_url,
            displayName: profile.name,
            email: profile.email,
            avatarUrl: profile.picture,
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token || '',
            expiresInSec: tokenData.expires_in,
            scopes: tokenData.scope || LINKEDIN_OAUTH_SCOPES.join(' '),
            metadata: {},
          },
        ],
        getClientIp(req),
      );
      res.type('html').send(renderOAuthCallbackHtml(true, undefined, 'LinkedIn', 'linkedin'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'LinkedIn token exchange failed';
      console.error('LinkedIn OAuth callback error:', err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg, 'LinkedIn', 'linkedin'));
    }
  });

  app.get(['/auth/callback/:platform', '/auth/callback/:platform/'], async (req, res) => {
    const rawPlatform = String(req.params['platform'] || '');
    if (!isValidSocialPlatform(rawPlatform)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, `Unsupported platform: ${rawPlatform}`));
      return;
    }
    const spec = PLATFORM_SPECS[rawPlatform];
    const errorParam = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const errorDesc =
      typeof req.query['error_description'] === 'string'
        ? req.query['error_description']
        : typeof req.query['error_message'] === 'string'
          ? req.query['error_message']
          : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

    const stateCheck = await consumePlatformOAuthState(state, stateNonce, rawPlatform);
    if (errorParam || !code || !stateCheck.valid || !stateCheck.userId) {
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            errorDesc || errorParam || 'Invalid or expired OAuth state',
            spec.label,
            rawPlatform,
          ),
        );
      return;
    }

    try {
      const adapter = getPlatformAdapter(rawPlatform);
      const accountsToUpsert = await adapter.exchangeAuthorizationCode({
        code,
        codeVerifier: stateCheck.codeVerifier,
        redirectUri: stateCheck.redirectUri || getPlatformRedirectUri(rawPlatform),
      });
      await upsertPlatformAccounts(stateCheck.userId, accountsToUpsert, getClientIp(req));
      res.type('html').send(renderOAuthCallbackHtml(true, undefined, spec.label, rawPlatform));
    } catch (err) {
      const msg = err instanceof Error ? err.message : `${spec.label} token exchange failed`;
      console.error(`${spec.label} OAuth callback error:`, err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg, spec.label, rawPlatform));
    }
  });

  app.get('/api/accounts', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts
       ORDER BY updated_at DESC`,
    );
    res.json({ accounts: rows.map(mapAccountRow) });
  });

  app.post(
    '/api/accounts/:id/disconnect',
    requireAuth('manage_accounts'),
    async (req: AuthenticatedRequest, res) => {
      const accountId = String(req.params['id'] || '');
      const db = await getDb();
      const account = await db.get<{ id: string; platform: string; display_name: string }>(
        'SELECT id, platform, display_name FROM social_accounts WHERE id = ?',
        [accountId],
      );
      if (!account) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      await db.run(
        `UPDATE social_accounts
         SET status = 'disconnected', encrypted_access_token = '', encrypted_refresh_token = '', updated_at = ?
         WHERE id = ?`,
        [new Date().toISOString(), accountId],
      );
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: `${account.platform || 'social'}.account_disconnected`,
        resourceType: 'social_account',
        resourceId: accountId,
        details: `Disconnected ${account.display_name}`,
        ipAddress: getClientIp(req),
      });
      invalidateWorkspaceCaches();
      res.json({ ok: true });
    },
  );

  // --------------------------------------------------------------------------
  // Dashboard Summary
  // --------------------------------------------------------------------------
  app.get('/api/dashboard', requireAuth('view_workspace'), async (_req, res) => {
    const cached = appCache.get<DashboardSummary>(CACHE_KEYS.DASHBOARD_SUMMARY);
    if (cached) {
      res.json(cached);
      return;
    }
    const db = await getDb();
    const postCountsRows = await db.query<{ status: string; cnt: number }>(
      'SELECT status, COUNT(*) as cnt FROM posts WHERE archived_at IS NULL GROUP BY status',
    );
    const countMap = new Map<string, number>();
    for (const r of postCountsRows) {
      countMap.set(r.status, Number(r.cnt));
    }

    const platformStatusRows = await db.query<{ platform: string; status: string; cnt: number }>(
      'SELECT platform, status, COUNT(*) as cnt FROM posts WHERE archived_at IS NULL GROUP BY platform, status',
    );

    const accountsRows = await db.query<Record<string, unknown>>(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts ORDER BY updated_at DESC`,
    );
    const mappedAccounts = accountsRows.map(mapAccountRow);

    const platformBreakdown: PlatformBreakdownItem[] = ALL_SOCIAL_PLATFORMS.map((p) => {
      const pAccounts = mappedAccounts.filter((a) => a.platform === p);
      const countFor = (st: PostStatus) =>
        platformStatusRows
          .filter((r) => r.platform === p && r.status === st)
          .reduce((acc, r) => acc + Number(r.cnt), 0);
      return {
        platform: p,
        connectedAccounts: pAccounts.filter((a) => a.status === 'connected').length,
        totalAccounts: pAccounts.length,
        published: countFor('published'),
        scheduled: countFor('scheduled'),
        drafts: countFor('draft') + countFor('pending_approval') + countFor('approved'),
        failed: countFor('failed'),
      };
    });

    const historyRows = await db.query<Record<string, unknown>>(
      'SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 8',
    );

    const upcomingRows = await db.query<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       WHERE p.status = 'scheduled' AND p.archived_at IS NULL
       ORDER BY p.scheduled_at ASC LIMIT 8`,
    );

    const historyTotals = await db.query<{ status: string; cnt: number }>(
      'SELECT status, COUNT(*) as cnt FROM publishing_history GROUP BY status',
    );
    let histPub = 0;
    let histFail = 0;
    for (const r of historyTotals) {
      if (r.status === 'published') histPub = Number(r.cnt);
      if (r.status === 'failed') histFail = Number(r.cnt);
    }
    const totalAttempts = histPub + histFail;
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const recentPubRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM publishing_history WHERE status = 'published' AND published_at >= ?`,
      [sevenDaysAgo],
    );
    const articlesCountRow = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM news_articles WHERE archived_at IS NULL',
    );

    const summary: DashboardSummary = {
      counts: {
        total:
          (countMap.get('published') ?? 0) +
          (countMap.get('scheduled') ?? 0) +
          (countMap.get('draft') ?? 0) +
          (countMap.get('pending_approval') ?? 0) +
          (countMap.get('approved') ?? 0) +
          (countMap.get('publishing') ?? 0) +
          (countMap.get('failed') ?? 0),
        published: countMap.get('published') ?? 0,
        scheduled: countMap.get('scheduled') ?? 0,
        drafts: countMap.get('draft') ?? 0,
        pendingApproval: countMap.get('pending_approval') ?? 0,
        failed: countMap.get('failed') ?? 0,
      },
      platformBreakdown,
      connectedAccounts: mappedAccounts,
      recentActivity: historyRows.map((r) => ({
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
      })),
      upcomingScheduled: upcomingRows.map(mapPostRow),
      performance: {
        successRate: totalAttempts > 0 ? Math.round((histPub / totalAttempts) * 100) : 100,
        totalAttempts,
        publishedLast7Days: Number(recentPubRow?.cnt ?? 0),
        articlesSynced: Number(articlesCountRow?.cnt ?? 0),
        note: 'Tracks real publishing attempts across LinkedIn, Facebook Pages, Instagram Business, YouTube Data v3, and TikTok Content Posting APIs using official platform identifiers and URLs.',
      },
    };

    appCache.set(CACHE_KEYS.DASHBOARD_SUMMARY, summary, 15_000);
    res.json(summary);
  });

  // --------------------------------------------------------------------------
  // Automatic Daily Publishing Scheduler
  // --------------------------------------------------------------------------
  app.get('/api/auto-publish', requireAuth('view_workspace'), async (req, res) => {
    const rawDate = typeof req.query['date'] === 'string' ? req.query['date'].trim() : undefined;
    if (rawDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      res.status(400).json({ error: 'Invalid date filter. Expected YYYY-MM-DD.' });
      return;
    }
    const cacheKey = `${CACHE_KEYS.AUTO_PUBLISH_STATUS}:${rawDate || 'today'}`;
    const cached = appCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
    const status = await getAutoPublishDashboardStatus(rawDate || undefined);
    appCache.set(cacheKey, status, 10_000);
    res.json(status);
  });

  app.put('/api/auto-publish/config', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body ?? {};
      const config = await updateAutoPublishConfig(
        {
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          paused: typeof body.paused === 'boolean' ? body.paused : undefined,
          dailyTarget: body.dailyTarget !== undefined ? Number(body.dailyTarget) : undefined,
          publishIntervalMinutes:
            body.publishIntervalMinutes !== undefined
              ? Number(body.publishIntervalMinutes)
              : undefined,
          timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
          scheduleTimes: Array.isArray(body.scheduleTimes) ? (body.scheduleTimes as string[]) : undefined,
          regenerateScheduleTimes:
            typeof body.regenerateScheduleTimes === 'boolean'
              ? body.regenerateScheduleTimes
              : undefined,
          selectedAccountIds: Array.isArray(body.selectedAccountIds)
            ? (body.selectedAccountIds as string[])
            : undefined,
          approvalMode:
            body.approvalMode === 'automatic' || body.approvalMode === 'approval_required'
              ? body.approvalMode
              : undefined,
          useAi: typeof body.useAi === 'boolean' ? body.useAi : undefined,
          tone:
            typeof body.tone === 'string'
              ? (body.tone as 'editorial' | 'executive' | 'breaking' | 'analytical')
              : undefined,
          rwandaMinimumShare:
            body.rwandaMinimumShare !== undefined ? Number(body.rwandaMinimumShare) : undefined,
          editorialWeights:
            body.editorialWeights && typeof body.editorialWeights === 'object'
              ? body.editorialWeights
              : undefined,
          maxCatchupPerRun:
            body.maxCatchupPerRun !== undefined ? Number(body.maxCatchupPerRun) : undefined,
          catchupMaxAgeMinutes:
            body.catchupMaxAgeMinutes !== undefined
              ? Number(body.catchupMaxAgeMinutes)
              : undefined,
          duplicateCooldownHours:
            body.duplicateCooldownHours !== undefined
              ? Number(body.duplicateCooldownHours)
              : undefined,
          approvedRssFeeds: Array.isArray(body.approvedRssFeeds)
            ? body.approvedRssFeeds
            : undefined,
        },
        { id: req.authUser!.id, email: req.authUser!.email },
        getClientIp(req),
      );
      invalidateWorkspaceCaches();
      const status = await getAutoPublishDashboardStatus();
      res.json({ config, status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update auto-publish configuration.',
      });
    }
  });

  app.post('/api/auto-publish/enable', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const config = await updateAutoPublishConfig(
      { enabled: true },
      { id: req.authUser!.id, email: req.authUser!.email },
      getClientIp(req),
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });

  app.post('/api/auto-publish/disable', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const config = await updateAutoPublishConfig(
      { enabled: false },
      { id: req.authUser!.id, email: req.authUser!.email },
      getClientIp(req),
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });

  app.post('/api/auto-publish/run-now', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`auto-run:${req.authUser!.id}`, 10, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Please wait ${limit.retryAfterSec}s before running planner again.` });
      return;
    }
    try {
      const scheduleDate =
        typeof req.body?.scheduleDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.scheduleDate)
          ? req.body.scheduleDate
          : undefined;
      const result = await planDailyAutoPublish({
        scheduleDate,
        forceSyncNews: req.body?.forceSyncNews !== false,
        allowWhenDisabled: Boolean(req.body?.allowWhenDisabled),
        includePastSlots: Boolean(req.body?.includePastSlots),
        actor: { id: req.authUser!.id, email: req.authUser!.email },
      });
      invalidateWorkspaceCaches();
      const status = await getAutoPublishDashboardStatus(result.scheduleDate);
      res.json({ result, status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Auto-publish planning failed.',
      });
    }
  });

  app.post('/api/auto-publish/pause', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const config = await pauseAutoScheduler(
      { id: req.authUser!.id, email: req.authUser!.email },
      getClientIp(req),
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });

  app.post('/api/auto-publish/resume', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const config = await resumeAutoScheduler(
      { id: req.authUser!.id, email: req.authUser!.email },
      getClientIp(req),
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });

  // --------------------------------------------------------------------------
  // News+ Article Automation & Multi-Platform Distribution
  // --------------------------------------------------------------------------
  app.get('/api/articles', requireAuth('view_workspace'), async (req, res) => {
    const db = await getDb();
    const { limit, offset } = parsePaginationParams(req.query, 60, 200);
    const totalRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM news_articles WHERE archived_at IS NULL`,
    );
    const total = Number(totalRow?.cnt ?? 0);
    const articleRows = await db.query<Record<string, unknown>>(
      `SELECT * FROM news_articles
       WHERE archived_at IS NULL
       ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
    );

    const articleIds = articleRows.map((r) => String(r['id'])).filter(Boolean);
    const postLinks =
      articleIds.length > 0
        ? await db.query<{
            id: string;
            article_id: string;
            account_id: string | null;
            account_name: string | null;
            platform: string;
            status: string;
            platform_url: string;
          }>(
            `SELECT p.id, p.article_id, p.account_id, sa.display_name as account_name, p.platform, p.status, p.platform_url
             FROM posts p
             LEFT JOIN social_accounts sa ON sa.id = p.account_id
             WHERE p.article_id IN (${articleIds.map(() => '?').join(',')})
               AND p.status <> 'cancelled'
               AND p.archived_at IS NULL`,
            articleIds,
          )
        : [];

    const linksByArticle = new Map<string, ArticleLinkedPostRef[]>();
    for (const row of postLinks) {
      const list = linksByArticle.get(row.article_id) || [];
      const platform: SocialPlatform = isValidSocialPlatform(row.platform)
        ? row.platform
        : 'linkedin';
      list.push({
        postId: row.id,
        accountId: row.account_id || null,
        accountName: row.account_name || undefined,
        platform,
        status: row.status as PostStatus,
        platformUrl: row.platform_url || undefined,
      });
      linksByArticle.set(row.article_id, list);
    }

    res.json({
      articles: articleRows.map((r) => {
        const id = String(r['id']);
        const linkedPosts = linksByArticle.get(id) || [];
        return {
          id,
          externalId: String(r['external_id']),
          title: String(r['title']),
          articleUrl: String(r['article_url']),
          originalUrl: String(r['original_url'] || ''),
          summary: String(r['summary'] || ''),
          imageUrl: String(r['image_url'] || ''),
          category: String(r['category'] || ''),
          region: String(r['region'] || ''),
          publisherName: String(r['publisher_name'] || 'News+'),
          editorialCategory: r['editorial_category']
            ? (String(r['editorial_category']) as NewsArticleItem['editorialCategory'])
            : undefined,
          isRwanda:
            r['is_rwanda'] !== null && r['is_rwanda'] !== undefined
              ? Boolean(r['is_rwanda'])
              : undefined,
          rwandaConfidence:
            r['rwanda_confidence'] !== null && r['rwanda_confidence'] !== undefined
              ? Number(r['rwanda_confidence'])
              : undefined,
          publishedAt: r['published_at'] ? String(r['published_at']) : null,
          fetchedAt: String(r['fetched_at'] || ''),
          status: String(r['status'] || 'new') as 'new' | 'drafted' | 'ignored',
          linkedPostId: linkedPosts[0]?.postId ?? null,
          linkedPosts,
        };
      }),
      total,
      limit,
      offset,
      hasMore: offset + articleRows.length < total,
    });
  });

  app.post('/api/articles/sync', requireAuth('sync_articles'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`sync:${req.authUser!.id}`, 10, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Please wait ${limit.retryAfterSec}s before syncing again.` });
      return;
    }
    try {
      const count = Math.min(Math.max(Number(req.body?.limit ?? 25), 5), 50);
      const result = await syncNewsPlusArticles(count);
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: 'articles.synced',
        resourceType: 'news_articles',
        details: `Fetched ${result.fetched}, inserted ${result.inserted}, updated ${result.updated}`,
        ipAddress: getClientIp(req),
      });
      invalidateWorkspaceCaches();
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync News+ articles';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/articles/:id/draft', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    try {
      const articleId = String(req.params['id'] || '');
      const platform: SocialPlatform = isValidSocialPlatform(req.body?.platform)
        ? req.body.platform
        : 'linkedin';
      const result = await createDraftFromNewsArticle({
        articleId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        useAi: false,
        platform,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
        accountId: typeof req.body?.accountId === 'string' ? req.body.accountId : null,
      });
      invalidateWorkspaceCaches();
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create draft from article';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/articles/:id/distribute', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    try {
      const articleId = String(req.params['id'] || '');
      const rawPlatforms = Array.isArray(req.body?.platforms)
        ? (req.body.platforms as unknown[]).filter(isValidSocialPlatform)
        : [];
      const rawAccountIds = Array.isArray(req.body?.accountIds)
        ? (req.body.accountIds as unknown[]).map((v) => String(v || '').trim()).filter(Boolean)
        : [];
      if (rawPlatforms.length === 0 && rawAccountIds.length === 0) {
        res.status(400).json({ error: 'Select at least one valid target platform or account.' });
        return;
      }
      const accountIdsByPlatform =
        req.body?.accountIdsByPlatform && typeof req.body.accountIdsByPlatform === 'object'
          ? (req.body.accountIdsByPlatform as Partial<Record<SocialPlatform, string>>)
          : undefined;

      const out = await distributeNewsArticleToPlatforms({
        articleId,
        platforms: rawPlatforms,
        accountIds: rawAccountIds,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        useAi: false,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
        accountIdsByPlatform,
      });
      invalidateWorkspaceCaches();
      res.status(201).json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to distribute article across platforms';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/articles/:id/ignore', requireAuth('sync_articles'), async (req: AuthenticatedRequest, res) => {
    const articleId = String(req.params['id'] || '');
    const db = await getDb();
    await db.run(`UPDATE news_articles SET status = 'ignored' WHERE id = ?`, [articleId]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'article.ignored',
      resourceType: 'news_article',
      resourceId: articleId,
      ipAddress: getClientIp(req),
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Deterministic Editorial Copy Studio
  // --------------------------------------------------------------------------
  app.post('/api/ai/generate', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser!.id}`, 30, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'Please provide a topic or editorial brief.' });
      return;
    }
    const platform: SocialPlatform = isValidSocialPlatform(req.body?.platform)
      ? req.body.platform
      : 'linkedin';
    try {
      const result = await generatePlatformTopicPost({
        topic,
        platform,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
        audience: typeof req.body?.audience === 'string' ? req.body.audience : undefined,
        includeUrl: typeof req.body?.includeUrl === 'string' ? req.body.includeUrl : undefined,
      });
      res.json({
        title: result.title,
        content: result.content,
        hashtags: normalizeHashtags(result.hashtags),
        platform,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Editorial draft generation failed';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/ai/generate-multi', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser!.id}`, 20, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || '').trim();
    const platforms = Array.isArray(req.body?.platforms)
      ? (req.body.platforms as unknown[]).filter(isValidSocialPlatform)
      : [];
    if (!topic) {
      res.status(400).json({ error: 'Provide a topic or brief for multi-platform draft generation.' });
      return;
    }
    if (platforms.length === 0) {
      res.status(400).json({ error: 'Select at least one target platform.' });
      return;
    }
    try {
      const rawDrafts = await generateMultiPlatformArticleDrafts({
        platforms,
        title: topic.slice(0, 120),
        summary: topic,
        articleUrl: typeof req.body?.includeUrl === 'string' ? req.body.includeUrl : '',
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
      });
      const drafts: Record<string, { title: string; content: string; hashtags: string[] }> = {};
      for (const p of platforms) {
        drafts[p] = {
          title: rawDrafts[p].title,
          content: rawDrafts[p].content,
          hashtags: normalizeHashtags(rawDrafts[p].hashtags),
        };
      }
      res.json({ drafts });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Multi-platform template generation failed';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/ai/transform', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser!.id}`, 40, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const content = String(req.body?.content || '').trim();
    const mode = String(req.body?.mode || 'improve') as 'rewrite' | 'shorten' | 'improve' | 'hashtags';
    const platform: SocialPlatform = isValidSocialPlatform(req.body?.platform)
      ? req.body.platform
      : 'linkedin';
    if (!content) {
      res.status(400).json({ error: 'Post content is required before formatting.' });
      return;
    }
    if (!['rewrite', 'shorten', 'improve', 'hashtags'].includes(mode)) {
      res.status(400).json({ error: 'Unsupported formatting mode.' });
      return;
    }
    try {
      const result = await transformPostContent({
        content,
        mode,
        platform,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Editorial formatting failed';
      res.status(500).json({ error: msg });
    }
  });

  // --------------------------------------------------------------------------
  // Image & Video Media Uploads (Local Confinement + Signed Public Fetch URLs)
  // --------------------------------------------------------------------------
  app.post('/api/uploads', requireAuth('create_post'), async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || '');
    const match = /^data:(image\/(?:jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Invalid image payload. Supported image formats: JPEG, PNG, and GIF.' });
      return;
    }
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Image must be between 1 byte and 5 MB.' });
      return;
    }
    const ext = mime.includes('png')
      ? '.png'
      : mime.includes('gif')
        ? '.gif'
        : '.jpg';
    if (!validateMediaMagicBytes(buffer, ext)) {
      res.status(400).json({ error: 'Uploaded image content does not match its declared format.' });
      return;
    }
    const filename = `${crypto.randomUUID()}${ext}`;
    const uploadsDir = getUploadsDir();
    const targetPath = path.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path.sep)) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }
    fs.writeFileSync(targetPath, buffer);
    res.status(201).json({
      url: `/api/uploads/${filename}`,
      kind: 'image',
      mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime,
      fileName: filename,
      sizeBytes: buffer.byteLength,
    });
  });

  app.post(
    '/api/uploads/media',
    requireAuth('create_post'),
    express.raw({
      type: [
        'video/mp4',
        'video/quicktime',
        'video/webm',
        'image/jpeg',
        'image/png',
        'image/gif',
        'image/webp',
        'application/octet-stream',
      ],
      limit: '250mb',
    }),
    (req, res) => {
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buffer.byteLength === 0 || buffer.byteLength > 250 * 1024 * 1024) {
        res.status(400).json({ error: 'Media file must be between 1 byte and 250 MB.' });
        return;
      }

      const rawHeaderMime = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const rawFileNameHeader = String(req.headers['x-file-name'] || '');
      let originalFileName = 'media';
      try {
        originalFileName = decodeURIComponent(rawFileNameHeader) || 'media';
      } catch {
        originalFileName = rawFileNameHeader || 'media';
      }
      const extFromName = path.extname(originalFileName).toLowerCase();

      const mimeToExt: Record<string, string> = {
        'video/mp4': '.mp4',
        'video/quicktime': '.mov',
        'video/webm': '.webm',
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/gif': '.gif',
        'image/webp': '.webp',
      };
      const allowedExts = new Set(['.mp4', '.mov', '.webm', '.jpg', '.jpeg', '.png', '.gif', '.webp']);

      let ext = (mimeToExt[rawHeaderMime] || '') as
        | '.mp4'
        | '.mov'
        | '.webm'
        | '.jpg'
        | '.png'
        | '.gif'
        | '.webp'
        | '';
      if (!ext && allowedExts.has(extFromName)) {
        ext = (extFromName === '.jpeg' ? '.jpg' : extFromName) as
          | '.mp4'
          | '.mov'
          | '.webm'
          | '.jpg'
          | '.png'
          | '.gif'
          | '.webp';
      }
      if (!ext) {
        res.status(400).json({
          error:
            'Unsupported media format. Upload MP4, MOV, WebM video or JPEG, PNG, GIF, WebP image.',
        });
        return;
      }

      if (!validateMediaMagicBytes(buffer, ext)) {
        res.status(400).json({
          error:
            'Media file binary header does not match the declared file type or appears corrupted.',
        });
        return;
      }

      const filename = `${crypto.randomUUID()}${ext}`;
      const uploadsDir = getUploadsDir();
      const targetPath = path.resolve(uploadsDir, filename);
      if (!targetPath.startsWith(uploadsDir + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }

      fs.writeFileSync(targetPath, buffer);
      const resolvedMime =
        rawHeaderMime !== 'application/octet-stream' && mimeToExt[rawHeaderMime]
          ? rawHeaderMime
          : ext === '.mp4'
            ? 'video/mp4'
            : ext === '.mov'
              ? 'video/quicktime'
              : ext === '.webm'
                ? 'video/webm'
                : ext === '.png'
                  ? 'image/png'
                  : ext === '.gif'
                    ? 'image/gif'
                    : ext === '.webp'
                      ? 'image/webp'
                      : 'image/jpeg';

      res.status(201).json({
        url: `/api/uploads/${filename}`,
        kind: inferMediaKind(filename, resolvedMime),
        mimeType: resolvedMime,
        fileName: originalFileName.slice(0, 120),
        sizeBytes: buffer.byteLength,
      });
    },
  );

  app.get('/api/uploads/:filename', requireAuth('view_workspace'), (req, res) => {
    const filename = String(req.params['filename'] || '');
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(resolved);
  });

  app.get('/api/media/public/:filename', (req, res) => {
    const filename = String(req.params['filename'] || '');
    const exp = typeof req.query['exp'] === 'string' ? req.query['exp'] : undefined;
    const sig = typeof req.query['sig'] === 'string' ? req.query['sig'] : undefined;
    if (!/^[a-zA-Z0-9._-]+$/.test(filename) || !verifySignedMediaToken(filename, exp, sig)) {
      res.status(403).json({ error: 'Invalid or expired signed media URL' });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(resolved);
  });

  // --------------------------------------------------------------------------
  // Posts CRUD, Approval, Scheduling, Publishing
  // --------------------------------------------------------------------------
  app.get('/api/posts', requireAuth('view_workspace'), async (req, res) => {
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    const platformFilter =
      typeof req.query['platform'] === 'string' && isValidSocialPlatform(req.query['platform'])
        ? req.query['platform']
        : undefined;
    const includeArchived = req.query['includeArchived'] === '1' || req.query['includeArchived'] === 'true';
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();

    const conditions: string[] = [];
    const params: unknown[] = [];
    if (!includeArchived) {
      conditions.push('p.archived_at IS NULL');
    }
    if (statusFilter) {
      conditions.push('p.status = ?');
      params.push(statusFilter);
    }
    if (platformFilter) {
      conditions.push('p.platform = ?');
      params.push(platformFilter);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const totalRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM posts p ${whereClause}`,
      params,
    );
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       ${whereClause}
       ORDER BY p.updated_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    res.json({
      posts: rows.map(mapPostRow),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    });
  });

  app.post('/api/posts', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: 'Post content cannot be empty.' });
      return;
    }
    const platform: SocialPlatform = isValidSocialPlatform(req.body?.platform)
      ? req.body.platform
      : 'linkedin';
    const title = String(req.body?.title || '').trim();
    const hashtags = normalizeHashtags(Array.isArray(req.body?.hashtags) ? req.body.hashtags : []);
    const rawMediaUrls = Array.isArray(req.body?.mediaUrls)
      ? (req.body.mediaUrls as unknown[]).map(String).filter(Boolean).slice(0, 35)
      : [];
    const rawMediaItems = Array.isArray(req.body?.mediaItems)
      ? (req.body.mediaItems as PostMediaItem[]).slice(0, 35)
      : [];

    let mediaUrls: string[];
    let sanitizedMediaItems: PostMediaItem[];
    let articleUrl: string;
    let articleImageUrl: string;
    try {
      mediaUrls = rawMediaUrls.map((u) => (u.startsWith('/api/uploads/') ? u : sanitizeSafeHttpUrl(u)));
      sanitizedMediaItems = rawMediaItems
        .filter((item) => item && typeof item.url === 'string' && item.url.trim())
        .map((item) => ({
          ...item,
          url: item.url.startsWith('/api/uploads/') ? item.url : sanitizeSafeHttpUrl(item.url),
        }));
      articleUrl = sanitizeSafeHttpUrl(String(req.body?.articleUrl || ''));
      articleImageUrl = sanitizeSafeHttpUrl(String(req.body?.articleImageUrl || ''));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }

    const mediaItems = normalizeMediaItems(mediaUrls, sanitizedMediaItems);
    const mergedMediaUrls = mediaItems.map((m) => m.url);
    const platformConfig =
      req.body?.platformConfig && typeof req.body.platformConfig === 'object'
        ? (req.body.platformConfig as PlatformPostConfig)
        : {};
    const distributionGroupId =
      typeof req.body?.distributionGroupId === 'string' && req.body.distributionGroupId
        ? req.body.distributionGroupId
        : '';

    const articleId = typeof req.body?.articleId === 'string' && req.body.articleId ? req.body.articleId : null;
    const articleTitle = String(req.body?.articleTitle || '').trim();
    const articleSummary = String(req.body?.articleSummary || '').trim();
    const accountId = typeof req.body?.accountId === 'string' && req.body.accountId ? req.body.accountId : null;
    const aiGenerated = Boolean(req.body?.aiGenerated);
    const submitForApproval = Boolean(req.body?.submitForApproval);

    if (submitForApproval) {
      const check = validatePostForPlatform(
        {
          platform,
          title,
          content,
          hashtags,
          mediaItems,
          articleUrl,
          platformConfig,
        },
        {
          youtubeAppAudited: isYouTubeAppAudited(),
          tiktokAppAudited: isTikTokAppAudited(),
        },
      );
      if (!check.ok) {
        res.status(400).json({ error: check.reason });
        return;
      }
    }

    const db = await getDb();
    if (articleId) {
      const existing = accountId
        ? await db.get<{ id: string }>(
            `SELECT id FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' LIMIT 1`,
            [articleId, accountId],
          )
        : await db.get<{ id: string }>(
            `SELECT id FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' LIMIT 1`,
            [articleId, platform],
          );
      if (existing) {
        res.status(409).json({
          error: accountId
            ? `A ${PLATFORM_SPECS[platform].label} post already exists for this article and target account.`
            : `An unassigned ${PLATFORM_SPECS[platform].label} post already exists for this News+ article.`,
          existingPostId: existing.id,
        });
        return;
      }
    }

    const settings = await loadAppSettings();
    const approvalRequired =
      settings.require_approval_for_all || (aiGenerated && settings.require_approval_for_ai);
    const postId = crypto.randomUUID();
    const now = new Date().toISOString();
    const status: PostStatus = submitForApproval ? 'pending_approval' : 'draft';

    await db.run(
      `INSERT INTO posts (
         id, title, content, hashtags_json, media_urls_json, media_items_json,
         platform_config_json, distribution_group_id, article_id,
         article_url, article_title, article_summary, article_image_url,
         account_id, platform, status, ai_generated, approval_required,
         idempotency_key, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        postId,
        title,
        content,
        JSON.stringify(hashtags),
        JSON.stringify(mergedMediaUrls),
        JSON.stringify(mediaItems),
        JSON.stringify(platformConfig),
        distributionGroupId,
        articleId,
        articleUrl,
        articleTitle,
        articleSummary,
        articleImageUrl,
        accountId,
        platform,
        status,
        Boolean(aiGenerated),
        Boolean(approvalRequired),
        `post-${crypto.randomUUID()}`,
        req.authUser!.email,
        now,
        now,
      ],
    );

    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.created',
      resourceType: 'post',
      resourceId: postId,
      details: `platform=${platform}, status=${status}`,
      ipAddress: getClientIp(req),
    });

    invalidateWorkspaceCaches();
    const created = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    res.status(201).json({ post: mapPostRow(created!) });
  });

  app.patch('/api/posts/:id', requireAuth('edit_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const existing = await db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', [postId]);
    if (!existing) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const currentStatus = String(existing['status']) as PostStatus;
    if (currentStatus === 'published' || currentStatus === 'publishing') {
      res.status(400).json({ error: 'Published posts cannot be edited.' });
      return;
    }

    const existingPlatform: SocialPlatform = isValidSocialPlatform(existing['platform'])
      ? existing['platform']
      : 'linkedin';
    const nextPlatform: SocialPlatform = isValidSocialPlatform(req.body?.platform)
      ? req.body.platform
      : existingPlatform;

    const nextContent =
      typeof req.body?.content === 'string' ? req.body.content.trim() : String(existing['content']);
    if (!nextContent) {
      res.status(400).json({ error: 'Post content cannot be empty.' });
      return;
    }
    const nextTitle =
      typeof req.body?.title === 'string' ? req.body.title.trim() : String(existing['title'] || '');
    const nextHashtags = Array.isArray(req.body?.hashtags)
      ? normalizeHashtags(req.body.hashtags)
      : (JSON.parse(String(existing['hashtags_json'] || '[]')) as string[]);
    const rawNextMedia = Array.isArray(req.body?.mediaUrls)
      ? (req.body.mediaUrls as unknown[]).map(String).filter(Boolean).slice(0, 35)
      : (JSON.parse(String(existing['media_urls_json'] || '[]')) as string[]);
    const rawNextMediaItems = Array.isArray(req.body?.mediaItems)
      ? (req.body.mediaItems as PostMediaItem[]).slice(0, 35)
      : (JSON.parse(String(existing['media_items_json'] || '[]')) as PostMediaItem[]);

    let nextMedia: string[];
    let nextMediaItems: PostMediaItem[];
    let nextArticleUrl: string;
    try {
      nextMedia = rawNextMedia.map((u) => (u.startsWith('/api/uploads/') ? u : sanitizeSafeHttpUrl(u)));
      const cleanItems = rawNextMediaItems
        .filter((item) => item && typeof item.url === 'string' && item.url.trim())
        .map((item) => ({
          ...item,
          url: item.url.startsWith('/api/uploads/') ? item.url : sanitizeSafeHttpUrl(item.url),
        }));
      nextMediaItems = normalizeMediaItems(nextMedia, cleanItems);
      nextMedia = nextMediaItems.map((m) => m.url);
      nextArticleUrl =
        typeof req.body?.articleUrl === 'string'
          ? sanitizeSafeHttpUrl(req.body.articleUrl)
          : String(existing['article_url'] || '');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }

    const nextPlatformConfig =
      req.body?.platformConfig && typeof req.body.platformConfig === 'object'
        ? (req.body.platformConfig as PlatformPostConfig)
        : (JSON.parse(String(existing['platform_config_json'] || '{}')) as PlatformPostConfig);

    const nextAccountId =
      req.body?.accountId !== undefined
        ? req.body.accountId
          ? String(req.body.accountId)
          : null
        : existing['account_id']
          ? String(existing['account_id'])
          : null;
    const nextAi =
      typeof req.body?.aiGenerated === 'boolean'
        ? req.body.aiGenerated
        : Boolean(existing['ai_generated']);

    const contentChanged =
      nextPlatform !== existingPlatform ||
      nextContent !== String(existing['content']) ||
      JSON.stringify(nextHashtags) !== String(existing['hashtags_json']) ||
      JSON.stringify(nextMedia) !== String(existing['media_urls_json']) ||
      JSON.stringify(nextPlatformConfig) !== String(existing['platform_config_json'] || '{}') ||
      nextArticleUrl !== String(existing['article_url'] || '');

    const existingArticleId = existing['article_id'] ? String(existing['article_id']) : null;
    if (existingArticleId) {
      const conflict = nextAccountId
        ? await db.get<{ id: string }>(
            `SELECT id FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' AND id <> ? LIMIT 1`,
            [existingArticleId, nextAccountId, postId],
          )
        : await db.get<{ id: string }>(
            `SELECT id FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' AND id <> ? LIMIT 1`,
            [existingArticleId, nextPlatform, postId],
          );
      if (conflict) {
        res.status(409).json({
          error: nextAccountId
            ? `Another ${PLATFORM_SPECS[nextPlatform].label} draft already exists for this article and account.`
            : `Another unassigned ${PLATFORM_SPECS[nextPlatform].label} draft already exists for this article.`,
          existingPostId: conflict.id,
        });
        return;
      }
    }

    const transition = resolvePostStatusAfterEdit(currentStatus, contentChanged);
    const now = new Date().toISOString();

    await db.run(
      `UPDATE posts
       SET platform = ?, title = ?, content = ?, hashtags_json = ?, media_urls_json = ?,
           media_items_json = ?, platform_config_json = ?, article_url = ?,
           account_id = ?, ai_generated = ?, status = ?,
           approved_by = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextPlatform,
        nextTitle,
        nextContent,
        JSON.stringify(nextHashtags),
        JSON.stringify(nextMedia),
        JSON.stringify(nextMediaItems),
        JSON.stringify(nextPlatformConfig),
        nextArticleUrl,
        nextAccountId,
        Boolean(nextAi),
        transition.status,
        transition.clearApproval ? null : (existing['approved_by'] ?? null),
        transition.clearApproval ? null : (existing['approved_at'] ?? null),
        now,
        postId,
      ],
    );

    await syncAutoPublishSlotForPost(postId).catch(() => {});

    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.updated',
      resourceType: 'post',
      resourceId: postId,
      details: transition.clearApproval ? 'Approval cleared after edit' : `Updated ${nextPlatform} draft`,
      ipAddress: getClientIp(req),
    });

    invalidateWorkspaceCaches();
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/submit', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const row = await db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', [postId]);
    if (!row) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const post = mapPostRow(row);
    const platformCheck = validatePostForPlatform(
      {
        platform: post.platform,
        title: post.title,
        content: post.content,
        hashtags: post.hashtags,
        mediaItems: post.mediaItems || [],
        articleUrl: post.articleUrl,
        platformConfig: post.platformConfig,
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited(),
      },
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }

    await db.run(
      `UPDATE posts SET status = 'pending_approval', updated_at = ? WHERE id = ? AND status IN ('draft', 'failed')`,
      [new Date().toISOString(), postId],
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.submitted_for_approval',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/approve', requireAuth('approve_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const row = await db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', [postId]);
    if (!row) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const mapped = mapPostRow(row);
    if (mapped.status === 'published' || mapped.status === 'publishing') {
      res.status(400).json({ error: 'Post is already published.' });
      return;
    }
    const platformCheck = validatePostForPlatform(
      {
        platform: mapped.platform,
        title: mapped.title,
        content: mapped.content,
        hashtags: mapped.hashtags,
        mediaItems: mapped.mediaItems || [],
        articleUrl: mapped.articleUrl,
        platformConfig: mapped.platformConfig,
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited(),
      },
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }

    const now = new Date().toISOString();
    const nextStatus: PostStatus = mapped.scheduledAt ? 'scheduled' : 'approved';
    await db.run(
      `UPDATE posts SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, req.authUser!.email, now, now, postId],
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.approved',
      resourceType: 'post',
      resourceId: postId,
      details: `Approved ${mapped.platform} post by ${req.authUser!.email}`,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/reject', requireAuth('approve_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    await db.run(
      `UPDATE posts
       SET status = 'draft', approved_by = NULL, approved_at = NULL, scheduled_at = NULL, updated_at = ?
       WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [new Date().toISOString(), postId],
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.rejected',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/schedule', requireAuth('schedule_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const scheduledAtRaw = String(req.body?.scheduledAt || '').trim();
    const parsedDate = new Date(scheduledAtRaw);
    if (!scheduledAtRaw || Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ error: 'Valid ISO schedule date/time is required.' });
      return;
    }

    const db = await getDb();
    const row = await db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', [postId]);
    if (!row) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const mapped = mapPostRow(row);
    const settings = await loadAppSettings();
    const check = validateApprovalForPublish(
      {
        aiGenerated: mapped.aiGenerated,
        approvalRequired: mapped.approvalRequired,
        approvedBy: mapped.approvedBy,
        approvedAt: mapped.approvedAt,
        status: mapped.status,
      },
      settings,
    );
    if (!check.ok) {
      res.status(400).json({ error: check.reason });
      return;
    }
    const platformCheck = validatePostForPlatform(
      {
        platform: mapped.platform,
        title: mapped.title,
        content: mapped.content,
        hashtags: mapped.hashtags,
        mediaItems: mapped.mediaItems || [],
        articleUrl: mapped.articleUrl,
        platformConfig: mapped.platformConfig,
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited(),
      },
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }

    const now = new Date().toISOString();
    await db.run(
      `UPDATE posts SET status = 'scheduled', scheduled_at = ?, error_message = '', updated_at = ? WHERE id = ?`,
      [parsedDate.toISOString(), now, postId],
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.scheduled',
      resourceType: 'post',
      resourceId: postId,
      details: `Scheduled ${mapped.platform} for ${parsedDate.toISOString()}`,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/pause', requireAuth('schedule_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const row = await db.get<Record<string, unknown>>('SELECT id, status FROM posts WHERE id = ?', [postId]);
    if (!row) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const status = String(row['status']);
    if (status === 'published' || status === 'publishing' || status === 'cancelled') {
      res.status(400).json({ error: `Cannot pause a ${status} post.` });
      return;
    }
    await db.run(`UPDATE posts SET is_paused = ?, updated_at = ? WHERE id = ?`, [
      true,
      new Date().toISOString(),
      postId,
    ]);
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.paused',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/resume', requireAuth('schedule_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const row = await db.get<Record<string, unknown>>('SELECT id, status FROM posts WHERE id = ?', [postId]);
    if (!row) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const status = String(row['status']);
    if (status === 'published' || status === 'publishing' || status === 'cancelled') {
      res.status(400).json({ error: `Cannot resume a ${status} post.` });
      return;
    }
    await db.run(`UPDATE posts SET is_paused = ?, updated_at = ? WHERE id = ?`, [
      false,
      new Date().toISOString(),
      postId,
    ]);
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.resumed',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/cancel', requireAuth('schedule_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    await db.run(
      `UPDATE posts SET status = 'cancelled', is_paused = ?, scheduled_at = NULL, updated_at = ? WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [false, new Date().toISOString(), postId],
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.cancelled',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/publish', requireAuth('publish_post'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`publish:${req.authUser!.id}`, 20, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `Publish rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const postId = String(req.params['id'] || '');
    const result = await executePublishPost(postId, {
      id: req.authUser!.id,
      email: req.authUser!.email,
    });
    invalidateWorkspaceCaches();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.delete('/api/posts/:id', requireAuth('delete_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    await syncAutoPublishSlotForPost(postId).catch(() => {});
    const resDel = await db.run(
      `DELETE FROM posts WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [postId],
    );
    if (resDel.changes === 0) {
      res.status(400).json({ error: 'Cannot delete published posts or post not found.' });
      return;
    }
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.deleted',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Publishing History, Audit Logs, Settings
  // --------------------------------------------------------------------------
  app.get('/api/history', requireAuth('view_workspace'), async (req, res) => {
    const platformFilter =
      typeof req.query['platform'] === 'string' && isValidSocialPlatform(req.query['platform'])
        ? req.query['platform']
        : undefined;
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();
    const whereClause = platformFilter ? 'WHERE platform = ?' : '';
    const whereParams = platformFilter ? [platformFilter] : [];
    const totalRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM publishing_history ${whereClause}`,
      whereParams,
    );
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query<Record<string, unknown>>(
      `SELECT * FROM publishing_history ${whereClause} ORDER BY published_at DESC LIMIT ? OFFSET ?`,
      [...whereParams, limit, offset],
    );
    res.json({
      history: rows.map((r) => ({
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
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    });
  });

  app.get('/api/audit-logs', requireAuth('view_audit_logs'), async (req, res) => {
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();
    const totalRow = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM audit_logs');
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query<Record<string, unknown>>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [limit, offset],
    );
    res.json({
      logs: rows.map((r) => ({
        id: String(r['id']),
        actorId: String(r['actor_id'] || ''),
        actorEmail: String(r['actor_email'] || ''),
        action: String(r['action']),
        resourceType: String(r['resource_type'] || ''),
        resourceId: String(r['resource_id'] || ''),
        details: String(r['details'] || ''),
        ipAddress: String(r['ip_address'] || ''),
        createdAt: String(r['created_at'] || ''),
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    });
  });

  app.get('/api/settings', requireAuth('view_workspace'), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({ settings });
  });

  app.put('/api/settings', requireAuth('manage_settings'), async (req: AuthenticatedRequest, res) => {
    const body = req.body as Partial<AppSettingsMap>;
    const db = await getDb();
    const pairs: Array<[string, string]> = [];
    if (typeof body.require_approval_for_all === 'boolean') {
      pairs.push(['require_approval_for_all', String(body.require_approval_for_all)]);
    }
    if (typeof body.require_approval_for_ai === 'boolean') {
      pairs.push(['require_approval_for_ai', String(body.require_approval_for_ai)]);
    }
    if (typeof body.auto_fetch_newsplus === 'boolean') {
      pairs.push(['auto_fetch_newsplus', String(body.auto_fetch_newsplus)]);
    }
    if (typeof body.auto_draft_top_articles === 'boolean') {
      pairs.push(['auto_draft_top_articles', String(body.auto_draft_top_articles)]);
    }
    if (typeof body.target_linkedin_profile_url === 'string' && body.target_linkedin_profile_url.trim()) {
      try {
        pairs.push(['target_linkedin_profile_url', sanitizeSafeHttpUrl(body.target_linkedin_profile_url)]);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid profile URL' });
        return;
      }
    }

    const now = new Date().toISOString();
    for (const [key, value] of pairs) {
      const existing = await db.get<{ key: string }>('SELECT key FROM app_settings WHERE key = ?', [key]);
      if (existing) {
        await db.run('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?', [value, now, key]);
      } else {
        await db.run('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)', [key, value, now]);
      }
    }

    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'settings.updated',
      resourceType: 'app_settings',
      details: pairs.map(([k, v]) => `${k}=${v}`).join(', '),
      ipAddress: getClientIp(req),
    });

    invalidateWorkspaceCaches();
    const settings = await loadAppSettings();
    res.json({ settings });
  });

  // --------------------------------------------------------------------------
  // Admin Settings & Service Diagnostics (Administrator Only)
  // --------------------------------------------------------------------------
  app.get('/api/admin/settings', requireAuth('manage_settings'), async (_req, res) => {
    try {
      const payload = await getAdminSettingsPayload();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load admin settings' });
    }
  });

  app.post(
    '/api/admin/settings/sqlite/inspect',
    requireAuth('manage_settings'),
    (req, res) => {
      const targetPath = String(req.body?.path || '');
      const inspection = inspectSqliteTargetPath(targetPath);
      res.json({ inspection });
    },
  );

  app.post(
    '/api/admin/settings/bulk',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const updates =
        req.body?.updates && typeof req.body.updates === 'object'
          ? (req.body.updates as Record<string, string>)
          : {};
      try {
        const result = await bulkUpdateSafeAdminSettings(
          updates,
          { id: req.authUser!.id, email: req.authUser!.email },
          getClientIp(req),
        );
        const payload = await getAdminSettingsPayload();
        res.json({ ...result, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk update failed' });
      }
    },
  );

  app.put(
    '/api/admin/settings/:key',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const key = String(req.params['key'] || '');
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await updateAdminSetting(
          key,
          {
            value: typeof req.body?.value === 'string' ? req.body.value : undefined,
            generate: Boolean(req.body?.generate),
            confirmSwitch: Boolean(req.body?.confirmSwitch),
          },
          { id: req.authUser!.id, email: req.authUser!.email },
          getClientIp(req),
        );

        if (result.sessionRotated) {
          const freshToken = await createSessionForUser(req.authUser!.id);
          res.cookie(SESSION_COOKIE_NAME, freshToken, {
            ...BASE_COOKIE_OPTIONS,
            maxAge: SESSION_DURATION_MS,
          });
        }

        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          sessionRotated: Boolean(result.sessionRotated),
          pendingRestart: Boolean(result.pendingRestart),
          ...payload,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update setting' });
      }
    },
  );

  app.post(
    '/api/admin/settings/:key/reset',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const key = String(req.params['key'] || '');
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await resetAdminSetting(
          key,
          { id: req.authUser!.id, email: req.authUser!.email },
          getClientIp(req),
        );
        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          ...payload,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reset setting' });
      }
    },
  );

  app.post(
    '/api/admin/test/linkedin',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const limit = checkRateLimit(`test-li:${req.authUser!.id}`, 20, 60_000);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const diagnostic = await testLinkedInConnection(
        { id: req.authUser!.id, email: req.authUser!.email },
        getClientIp(req),
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    },
  );

  app.post(
    '/api/admin/test/newsplus',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const limit = checkRateLimit(`test-np:${req.authUser!.id}`, 20, 60_000);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const overrideBaseUrl =
        typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()
          ? req.body.baseUrl.trim()
          : undefined;
      const diagnostic = await testNewsPlusConnection(
        { id: req.authUser!.id, email: req.authUser!.email },
        overrideBaseUrl,
        getClientIp(req),
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    },
  );

  app.post(
    '/api/admin/test/:platform',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const rawPlatform = String(req.params['platform'] || '');
      if (!isValidSocialPlatform(rawPlatform)) {
        res.status(404).json({ error: `Unsupported diagnostic target: ${rawPlatform}` });
        return;
      }
      const limit = checkRateLimit(`test-${rawPlatform}:${req.authUser!.id}`, 20, 60_000);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const diagnostic = await testPlatformConnection(
        rawPlatform,
        { id: req.authUser!.id, email: req.authUser!.email },
        getClientIp(req),
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    },
  );

  // --------------------------------------------------------------------------
  // Admin System Health & Automated Housekeeping
  // --------------------------------------------------------------------------
  app.get('/api/admin/system-health', requireAuth('manage_settings'), async (_req, res) => {
    try {
      const report = await getSystemHealthReport();
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load system health report.',
      });
    }
  });

  app.put(
    '/api/admin/housekeeping/config',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body ?? {};
        const config = await updateHousekeepingConfig(
          {
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            paused: typeof body.paused === 'boolean' ? body.paused : undefined,
            runHourKigali: body.runHourKigali !== undefined ? Number(body.runHourKigali) : undefined,
            runMinuteKigali:
              body.runMinuteKigali !== undefined ? Number(body.runMinuteKigali) : undefined,
            draftRetentionDays:
              body.draftRetentionDays !== undefined ? Number(body.draftRetentionDays) : undefined,
            failedRetentionDays:
              body.failedRetentionDays !== undefined ? Number(body.failedRetentionDays) : undefined,
            articleRetentionDays:
              body.articleRetentionDays !== undefined
                ? Number(body.articleRetentionDays)
                : undefined,
            targetActiveDrafts:
              body.targetActiveDrafts !== undefined ? Number(body.targetActiveDrafts) : undefined,
            cleanUnusedUploads:
              typeof body.cleanUnusedUploads === 'boolean' ? body.cleanUnusedUploads : undefined,
            vacuumEnabled:
              typeof body.vacuumEnabled === 'boolean' ? body.vacuumEnabled : undefined,
          },
          { id: req.authUser!.id, email: req.authUser!.email },
          getClientIp(req),
        );
        const health = await getSystemHealthReport();
        res.json({ config, health });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to update housekeeping configuration.',
        });
      }
    },
  );

  app.post(
    '/api/admin/housekeeping/pause',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const config = await pauseHousekeeping(
        { id: req.authUser!.id, email: req.authUser!.email },
        getClientIp(req),
      );
      const health = await getSystemHealthReport();
      res.json({ config, health });
    },
  );

  app.post(
    '/api/admin/housekeeping/resume',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const config = await resumeHousekeeping(
        { id: req.authUser!.id, email: req.authUser!.email },
        getClientIp(req),
      );
      const health = await getSystemHealthReport();
      res.json({ config, health });
    },
  );

  app.post(
    '/api/admin/housekeeping/run',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      if (req.body?.confirm !== true) {
        res.status(400).json({
          error: 'Explicit administrator confirmation (confirm: true) is required to run housekeeping.',
        });
        return;
      }
      const limit = checkRateLimit(`hk-run:${req.authUser!.id}`, 6, 60_000);
      if (!limit.allowed) {
        res.status(429).json({
          error: `Please wait ${limit.retryAfterSec}s before triggering housekeeping again.`,
        });
        return;
      }
      try {
        const outcome = await runHousekeepingNow({
          triggerType: 'manual',
          actor: { id: req.authUser!.id, email: req.authUser!.email },
          ipAddress: getClientIp(req),
        });
        const health = await getSystemHealthReport();
        res.json({ outcome, health });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Manual housekeeping run failed.',
        });
      }
    },
  );

  app.get(
    '/api/admin/housekeeping/archived',
    requireAuth('manage_settings'),
    async (req, res) => {
      const { limit, offset } = parsePaginationParams(req.query, 25, 100);
      const search = typeof req.query['search'] === 'string' ? req.query['search'] : '';
      const result = await listArchivedPosts({ limit, offset, search });
      res.json(result);
    },
  );

  app.post(
    '/api/admin/housekeeping/archived/:id/restore',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const postId = String(req.params['id'] || '');
      try {
        const result = await restoreArchivedPost(
          postId,
          { id: req.authUser!.id, email: req.authUser!.email },
          getClientIp(req),
        );
        const health = await getSystemHealthReport();
        res.json({ ...result, health });
      } catch (err) {
        if (err instanceof RestoreConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        const msg = err instanceof Error ? err.message : 'Failed to restore archived post.';
        res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
      }
    },
  );

  return app;
}

async function startServer() {
  const app = await createApp();

  // Start reliable background scheduled publishing worker
  startBackgroundWorker();

  // Mount Vite middleware in development or static dist/ in production
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`News+ Social Publisher listening on http://0.0.0.0:${port}`);
  });
}

const isTestRunner =
  process.env['NEWSPLUS_NO_AUTOSTART'] === '1' ||
  Boolean(process.env['NODE_TEST_CONTEXT']) ||
  process.argv.some((arg) => arg === '--test' || arg.endsWith('.test.ts'));

if (!isTestRunner) {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
