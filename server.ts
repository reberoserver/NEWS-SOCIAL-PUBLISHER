import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import type {
  AppSettingsMap,
  DashboardSummary,
  PostRecord,
  PostStatus,
  SocialAccountSummary,
  UserRole,
  WorkspaceUser,
} from './shared/types.ts';
import { generateTopicLinkedInPost, transformPostContent } from './server/ai.ts';
import { getEnvironmentStatus, logStartupConfigWarnings } from './server/config.ts';
import { getDb } from './server/db.ts';
import {
  LINKEDIN_OAUTH_SCOPES,
  buildLinkedInAuthorizeUrl,
  exchangeLinkedInCode,
  fetchLinkedInMemberProfile,
  getLinkedInApiVersion,
  isLinkedInConfigured,
} from './server/linkedin.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './server/newsplus.ts';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  getLinkedInRedirectUri,
  renderOAuthCallbackHtml,
} from './server/oauthHelpers.ts';
import { executePublishPost, getUploadsDir, loadAppSettings } from './server/publisher.ts';
import {
  canUserPerform,
  normalizeHashtags,
  resolvePostStatusAfterEdit,
  validateApprovalForPublish,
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
} from './server/runtimeConfig.ts';
import {
  bulkUpdateSafeAdminSettings,
  getAdminSettingsPayload,
  hydrateRuntimeConfigCache,
  inspectSqliteTargetPath,
  isValidAdminSettingKey,
  resetAdminSetting,
  testGeminiConnection,
  testLinkedInConnection,
  testNewsPlusConnection,
  updateAdminSetting,
} from './server/settingsStore.ts';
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
  return {
    id: String(row['id']),
    title: String(row['title'] || ''),
    content: String(row['content'] || ''),
    hashtags,
    mediaUrls,
    articleId: row['article_id'] ? String(row['article_id']) : null,
    articleUrl: String(row['article_url'] || ''),
    articleTitle: String(row['article_title'] || ''),
    articleSummary: String(row['article_summary'] || ''),
    articleImageUrl: String(row['article_image_url'] || ''),
    accountId: row['account_id'] ? String(row['account_id']) : null,
    accountName: row['account_name'] ? String(row['account_name']) : undefined,
    platform: 'linkedin',
    status: String(row['status']) as PostStatus,
    aiGenerated: Boolean(row['ai_generated']),
    approvalRequired: Boolean(row['approval_required']),
    approvedBy: row['approved_by'] ? String(row['approved_by']) : null,
    approvedAt: row['approved_at'] ? String(row['approved_at']) : null,
    scheduledAt: row['scheduled_at'] ? String(row['scheduled_at']) : null,
    publishedAt: row['published_at'] ? String(row['published_at']) : null,
    platformPostId: String(row['platform_post_id'] || ''),
    errorMessage: String(row['error_message'] || ''),
    retryCount: Number(row['retry_count'] ?? 0),
    idempotencyKey: String(row['idempotency_key'] || ''),
    createdBy: String(row['created_by'] || ''),
    createdAt: String(row['created_at'] || ''),
    updatedAt: String(row['updated_at'] || ''),
  };
}

function mapAccountRow(row: Record<string, unknown>): SocialAccountSummary {
  return {
    id: String(row['id']),
    platform: 'linkedin',
    accountType: (String(row['account_type'] || 'personal') as 'personal' | 'organization'),
    platformAccountId: String(row['platform_account_id'] || ''),
    profileUrl: String(row['profile_url'] || ''),
    displayName: String(row['display_name'] || ''),
    email: String(row['email'] || ''),
    avatarUrl: String(row['avatar_url'] || ''),
    scopes: String(row['scopes'] || ''),
    status: String(row['status'] || 'disconnected') as SocialAccountSummary['status'],
    tokenExpiresAt: row['token_expires_at'] ? String(row['token_expires_at']) : null,
    hasRefreshToken: Boolean(row['encrypted_refresh_token']),
    createdAt: String(row['created_at'] || ''),
    updatedAt: String(row['updated_at'] || ''),
  };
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
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, 'admin', ?, 1)`,
      [userId, email, name, passwordHash],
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
          `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Julius Musoni', 'admin', ?, 1)`,
          [adminId, email, pwHash],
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
      'INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, ?, ?, 1)',
      [id, email, name, role, passwordHash],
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
      nextActive ? 1 : 0,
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
  // LinkedIn OAuth & Connected Accounts
  // --------------------------------------------------------------------------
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
    const { state, nonce } = await createOAuthState(req.authUser!.id);
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1000,
    });
    const url = buildLinkedInAuthorizeUrl(state);
    res.json({ url });
  });

  // Register both /auth/callback and /auth/callback/ per OAuth specification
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
        .send(renderOAuthCallbackHtml(false, errorDesc || errorParam || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokenData = await exchangeLinkedInCode(code);
      const profile = await fetchLinkedInMemberProfile(tokenData.access_token);
      const db = await getDb();
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + tokenData.expires_in * 1000).toISOString();
      const encAccess = encryptSecret(tokenData.access_token);
      const encRefresh = tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : '';
      const scopes = tokenData.scope || LINKEDIN_OAUTH_SCOPES.join(' ');
      const settings = await loadAppSettings();

      const existing = await db.get<{ id: string }>(
        `SELECT id FROM social_accounts WHERE platform = 'linkedin' AND platform_account_id = ?`,
        [profile.sub],
      );

      let accountId = existing?.id;
      if (accountId) {
        await db.run(
          `UPDATE social_accounts
           SET display_name = ?, email = ?, avatar_url = ?, encrypted_access_token = ?,
               encrypted_refresh_token = ?, token_expires_at = ?, scopes = ?,
               status = 'connected', connected_by = ?, updated_at = ?
           WHERE id = ?`,
          [
            profile.name,
            profile.email,
            profile.picture,
            encAccess,
            encRefresh,
            expiresAt,
            scopes,
            stateCheck.userId,
            now,
            accountId,
          ],
        );
      } else {
        accountId = crypto.randomUUID();
        await db.run(
          `INSERT INTO social_accounts (
             id, platform, account_type, platform_account_id, profile_url,
             display_name, email, avatar_url, encrypted_access_token,
             encrypted_refresh_token, token_expires_at, scopes, status,
             connected_by, created_at, updated_at
           ) VALUES (?, 'linkedin', 'personal', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?)`,
          [
            accountId,
            profile.sub,
            settings.target_linkedin_profile_url,
            profile.name,
            profile.email,
            profile.picture,
            encAccess,
            encRefresh,
            expiresAt,
            scopes,
            stateCheck.userId,
            now,
            now,
          ],
        );
      }

      await recordAuditLog({
        actorId: stateCheck.userId,
        actorEmail: profile.email,
        action: 'linkedin.account_connected',
        resourceType: 'social_account',
        resourceId: accountId,
        details: `Connected LinkedIn member ${profile.name} (${profile.sub})`,
        ipAddress: getClientIp(req),
      });

      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'LinkedIn token exchange failed';
      console.error('LinkedIn OAuth callback error:', err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg));
    }
  });

  app.get('/api/accounts', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              status, created_at, updated_at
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
      const account = await db.get<{ id: string; display_name: string }>(
        'SELECT id, display_name FROM social_accounts WHERE id = ?',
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
        action: 'linkedin.account_disconnected',
        resourceType: 'social_account',
        resourceId: accountId,
        details: `Disconnected ${account.display_name}`,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    },
  );

  // --------------------------------------------------------------------------
  // Dashboard Summary
  // --------------------------------------------------------------------------
  app.get('/api/dashboard', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const postCountsRows = await db.query<{ status: string; cnt: number }>(
      'SELECT status, COUNT(*) as cnt FROM posts GROUP BY status',
    );
    const countMap = new Map<string, number>();
    for (const r of postCountsRows) {
      countMap.set(r.status, Number(r.cnt));
    }

    const accountsRows = await db.query<Record<string, unknown>>(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              status, created_at, updated_at
       FROM social_accounts ORDER BY updated_at DESC`,
    );

    const historyRows = await db.query<Record<string, unknown>>(
      'SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 8',
    );

    const upcomingRows = await db.query<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       WHERE p.status = 'scheduled'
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
    const articlesCountRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM news_articles');

    const summary: DashboardSummary = {
      counts: {
        total:
          (countMap.get('published') ?? 0) +
          (countMap.get('scheduled') ?? 0) +
          (countMap.get('draft') ?? 0) +
          (countMap.get('pending_approval') ?? 0) +
          (countMap.get('publishing') ?? 0) +
          (countMap.get('failed') ?? 0),
        published: countMap.get('published') ?? 0,
        scheduled: countMap.get('scheduled') ?? 0,
        drafts: countMap.get('draft') ?? 0,
        pendingApproval: countMap.get('pending_approval') ?? 0,
        failed: countMap.get('failed') ?? 0,
      },
      connectedAccounts: accountsRows.map(mapAccountRow),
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
        note: 'LinkedIn personal profile OAuth (w_member_social) provides post IDs and delivery status; impression analytics require LinkedIn Marketing Developer Platform organization permissions.',
      },
    };

    res.json(summary);
  });

  // --------------------------------------------------------------------------
  // News+ Article Automation
  // --------------------------------------------------------------------------
  app.get('/api/articles', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      `SELECT a.*, p.id as linked_post_id
       FROM news_articles a
       LEFT JOIN posts p ON p.article_id = a.id AND p.status <> 'cancelled'
       ORDER BY a.published_at DESC, a.fetched_at DESC
       LIMIT 60`,
    );
    res.json({
      articles: rows.map((r) => ({
        id: String(r['id']),
        externalId: String(r['external_id']),
        title: String(r['title']),
        articleUrl: String(r['article_url']),
        originalUrl: String(r['original_url'] || ''),
        summary: String(r['summary'] || ''),
        imageUrl: String(r['image_url'] || ''),
        category: String(r['category'] || ''),
        region: String(r['region'] || ''),
        publisherName: String(r['publisher_name'] || 'News+'),
        publishedAt: r['published_at'] ? String(r['published_at']) : null,
        fetchedAt: String(r['fetched_at'] || ''),
        status: String(r['status'] || 'new') as 'new' | 'drafted' | 'ignored',
        linkedPostId: r['linked_post_id'] ? String(r['linked_post_id']) : null,
      })),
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
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync News+ articles';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/articles/:id/draft', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    try {
      const articleId = String(req.params['id'] || '');
      const useAi = Boolean(req.body?.useAi);
      if (useAi && !canUserPerform(req.authUser!.role, 'use_ai')) {
        res.status(403).json({ error: 'Not permitted to use AI generation.' });
        return;
      }
      const result = await createDraftFromNewsArticle({
        articleId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        useAi,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
        accountId: typeof req.body?.accountId === 'string' ? req.body.accountId : null,
      });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create draft from article';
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
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // AI Content Studio
  // --------------------------------------------------------------------------
  app.post('/api/ai/generate', requireAuth('use_ai'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`ai:${req.authUser!.id}`, 20, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `AI rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'Please provide a topic or brief for AI generation.' });
      return;
    }
    try {
      const result = await generateTopicLinkedInPost({
        topic,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
        audience: typeof req.body?.audience === 'string' ? req.body.audience : undefined,
        includeUrl: typeof req.body?.includeUrl === 'string' ? req.body.includeUrl : undefined,
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini AI generation failed';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/ai/transform', requireAuth('use_ai'), async (req: AuthenticatedRequest, res) => {
    const limit = checkRateLimit(`ai:${req.authUser!.id}`, 25, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ error: `AI rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const content = String(req.body?.content || '').trim();
    const mode = String(req.body?.mode || 'improve') as 'rewrite' | 'shorten' | 'improve' | 'hashtags';
    if (!content) {
      res.status(400).json({ error: 'Post content is required before transforming.' });
      return;
    }
    if (!['rewrite', 'shorten', 'improve', 'hashtags'].includes(mode)) {
      res.status(400).json({ error: 'Unsupported AI transform mode.' });
      return;
    }
    try {
      const result = await transformPostContent({
        content,
        mode,
        tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini AI transformation failed';
      res.status(500).json({ error: msg });
    }
  });

  // --------------------------------------------------------------------------
  // Image Uploads (Local Confinement)
  // --------------------------------------------------------------------------
  app.post('/api/uploads', requireAuth('create_post'), async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || '');
    const match = /^data:(image\/(?:jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Invalid image payload. LinkedIn Images API supports JPEG, PNG, and GIF.' });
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
    const filename = `${crypto.randomUUID()}${ext}`;
    const uploadsDir = getUploadsDir();
    const targetPath = path.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path.sep)) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }
    fs.writeFileSync(targetPath, buffer);
    res.status(201).json({ url: `/api/uploads/${filename}` });
  });

  app.get('/api/uploads/:filename', requireAuth('view_workspace'), (req, res) => {
    const filename = String(req.params['filename'] || '');
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(resolved);
  });

  // --------------------------------------------------------------------------
  // Posts CRUD, Approval, Scheduling, Publishing
  // --------------------------------------------------------------------------
  app.get('/api/posts', requireAuth('view_workspace'), async (req, res) => {
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    const db = await getDb();
    const rows = statusFilter
      ? await db.query<Record<string, unknown>>(
          `SELECT p.*, sa.display_name as account_name
           FROM posts p
           LEFT JOIN social_accounts sa ON sa.id = p.account_id
           WHERE p.status = ?
           ORDER BY p.updated_at DESC`,
          [statusFilter],
        )
      : await db.query<Record<string, unknown>>(
          `SELECT p.*, sa.display_name as account_name
           FROM posts p
           LEFT JOIN social_accounts sa ON sa.id = p.account_id
           ORDER BY p.updated_at DESC`,
        );
    res.json({ posts: rows.map(mapPostRow) });
  });

  app.post('/api/posts', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: 'Post content cannot be empty.' });
      return;
    }
    const title = String(req.body?.title || '').trim();
    const hashtags = normalizeHashtags(Array.isArray(req.body?.hashtags) ? req.body.hashtags : []);
    const rawMediaUrls = Array.isArray(req.body?.mediaUrls)
      ? (req.body.mediaUrls as unknown[]).map(String).filter(Boolean).slice(0, 20)
      : [];
    let mediaUrls: string[];
    let articleUrl: string;
    let articleImageUrl: string;
    try {
      mediaUrls = rawMediaUrls.map((u) => (u.startsWith('/api/uploads/') ? u : sanitizeSafeHttpUrl(u)));
      articleUrl = sanitizeSafeHttpUrl(String(req.body?.articleUrl || ''));
      articleImageUrl = sanitizeSafeHttpUrl(String(req.body?.articleImageUrl || ''));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }
    const articleId = typeof req.body?.articleId === 'string' && req.body.articleId ? req.body.articleId : null;
    const articleTitle = String(req.body?.articleTitle || '').trim();
    const articleSummary = String(req.body?.articleSummary || '').trim();
    const accountId = typeof req.body?.accountId === 'string' && req.body.accountId ? req.body.accountId : null;
    const aiGenerated = Boolean(req.body?.aiGenerated);
    const submitForApproval = Boolean(req.body?.submitForApproval);

    const db = await getDb();
    if (articleId) {
      const existing = await db.get<{ id: string }>(
        `SELECT id FROM posts WHERE article_id = ? AND status <> 'cancelled' LIMIT 1`,
        [articleId],
      );
      if (existing) {
        res.status(409).json({ error: 'A post already exists for this News+ article.', existingPostId: existing.id });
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
         id, title, content, hashtags_json, media_urls_json, article_id,
         article_url, article_title, article_summary, article_image_url,
         account_id, platform, status, ai_generated, approval_required,
         idempotency_key, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'linkedin', ?, ?, ?, ?, ?, ?, ?)`,
      [
        postId,
        title,
        content,
        JSON.stringify(hashtags),
        JSON.stringify(mediaUrls),
        articleId,
        articleUrl,
        articleTitle,
        articleSummary,
        articleImageUrl,
        accountId,
        status,
        aiGenerated ? 1 : 0,
        approvalRequired ? 1 : 0,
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
      details: `status=${status}`,
      ipAddress: getClientIp(req),
    });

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
      ? (req.body.mediaUrls as unknown[]).map(String).filter(Boolean).slice(0, 20)
      : (JSON.parse(String(existing['media_urls_json'] || '[]')) as string[]);
    let nextMedia: string[];
    let nextArticleUrl: string;
    try {
      nextMedia = rawNextMedia.map((u) => (u.startsWith('/api/uploads/') ? u : sanitizeSafeHttpUrl(u)));
      nextArticleUrl =
        typeof req.body?.articleUrl === 'string'
          ? sanitizeSafeHttpUrl(req.body.articleUrl)
          : String(existing['article_url'] || '');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }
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
      nextContent !== String(existing['content']) ||
      JSON.stringify(nextHashtags) !== String(existing['hashtags_json']) ||
      JSON.stringify(nextMedia) !== String(existing['media_urls_json']) ||
      nextArticleUrl !== String(existing['article_url'] || '');

    const transition = resolvePostStatusAfterEdit(currentStatus, contentChanged);
    const now = new Date().toISOString();

    await db.run(
      `UPDATE posts
       SET title = ?, content = ?, hashtags_json = ?, media_urls_json = ?, article_url = ?,
           account_id = ?, ai_generated = ?, status = ?,
           approved_by = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextContent,
        JSON.stringify(nextHashtags),
        JSON.stringify(nextMedia),
        nextArticleUrl,
        nextAccountId,
        nextAi ? 1 : 0,
        transition.status,
        transition.clearApproval ? null : (existing['approved_by'] ?? null),
        transition.clearApproval ? null : (existing['approved_at'] ?? null),
        now,
        postId,
      ],
    );

    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.updated',
      resourceType: 'post',
      resourceId: postId,
      details: transition.clearApproval ? 'Approval cleared after edit' : 'Updated draft',
      ipAddress: getClientIp(req),
    });

    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/submit', requireAuth('create_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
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
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/approve', requireAuth('approve_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    const post = await db.get<{ status: PostStatus; scheduled_at: string | null }>(
      'SELECT status, scheduled_at FROM posts WHERE id = ?',
      [postId],
    );
    if (!post) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    if (post.status === 'published' || post.status === 'publishing') {
      res.status(400).json({ error: 'Post is already published.' });
      return;
    }
    const now = new Date().toISOString();
    const nextStatus: PostStatus = post.scheduled_at ? 'scheduled' : 'approved';
    await db.run(
      `UPDATE posts SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, req.authUser!.email, now, now, postId],
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.approved',
      resourceType: 'post',
      resourceId: postId,
      details: `Approved by ${req.authUser!.email}`,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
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
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.rejected',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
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
    const post = await db.get<{
      ai_generated: number | boolean;
      approval_required: number | boolean;
      approved_by: string | null;
      approved_at: string | null;
      status: PostStatus;
    }>('SELECT ai_generated, approval_required, approved_by, approved_at, status FROM posts WHERE id = ?', [
      postId,
    ]);
    if (!post) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const settings = await loadAppSettings();
    const check = validateApprovalForPublish(
      {
        aiGenerated: Boolean(post.ai_generated),
        approvalRequired: Boolean(post.approval_required),
        approvedBy: post.approved_by,
        approvedAt: post.approved_at,
        status: post.status,
      },
      settings,
    );
    if (!check.ok) {
      res.status(400).json({ error: check.reason });
      return;
    }

    const now = new Date().toISOString();
    await db.run(
      `UPDATE posts SET status = 'scheduled', scheduled_at = ?, error_message = '', updated_at = ? WHERE id = ?`,
      [parsedDate.toISOString(), now, postId],
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.scheduled',
      resourceType: 'post',
      resourceId: postId,
      details: `Scheduled for ${parsedDate.toISOString()}`,
      ipAddress: getClientIp(req),
    });
    const updated = await db.get<Record<string, unknown>>(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId],
    );
    res.json({ post: mapPostRow(updated!) });
  });

  app.post('/api/posts/:id/cancel', requireAuth('schedule_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
    await db.run(
      `UPDATE posts SET status = 'cancelled', scheduled_at = NULL, updated_at = ? WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [new Date().toISOString(), postId],
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: 'post.cancelled',
      resourceType: 'post',
      resourceId: postId,
      ipAddress: getClientIp(req),
    });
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
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.delete('/api/posts/:id', requireAuth('delete_post'), async (req: AuthenticatedRequest, res) => {
    const postId = String(req.params['id'] || '');
    const db = await getDb();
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
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Publishing History, Audit Logs, Settings
  // --------------------------------------------------------------------------
  app.get('/api/history', requireAuth('view_workspace'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      'SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 200',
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
        errorDetails: String(r['error_details'] || ''),
        approvedBy: String(r['approved_by'] || ''),
        publishedAt: String(r['published_at'] || ''),
        createdAt: String(r['created_at'] || ''),
      })),
    });
  });

  app.get('/api/audit-logs', requireAuth('view_audit_logs'), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query<Record<string, unknown>>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200',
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
    '/api/admin/test/gemini',
    requireAuth('manage_settings'),
    async (req: AuthenticatedRequest, res) => {
      const limit = checkRateLimit(`test-gem:${req.authUser!.id}`, 15, 60_000);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const overrideApiKey =
        typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()
          ? req.body.apiKey.trim()
          : undefined;
      const diagnostic = await testGeminiConnection(
        { id: req.authUser!.id, email: req.authUser!.email },
        overrideApiKey,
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
