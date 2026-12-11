import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AdminSettingGroup,
  AdminSettingKey,
  AdminSettingSummary,
  AdminSettingsResponse,
  ServiceConnectionDiagnostic,
  SettingHealthStatus,
  SettingSource,
  SocialPlatform,
  SqliteInspectionResult,
} from '../shared/types.ts';
import { getPlatformSpec } from '../shared/platforms.ts';
import { GEMINI_MODEL_NAME, pingGeminiConnection } from './ai.ts';
import { getEnvironmentStatus } from './config.ts';
import { getDb } from './db.ts';
import {
  DEFAULT_LINKEDIN_API_VERSION,
  validateLinkedInApiVersion,
} from './linkedin.ts';
import { getPlatformAdapter } from './platforms/registry.ts';
import {
  clearAllRuntimeOverrides,
  clearStagedSqlitePathInBootstrap,
  computeKeyFingerprint,
  decryptWithKey,
  derive32ByteKey,
  encryptWithKey,
  getActiveSqlitePath,
  getConfiguredSqlitePath,
  getEffectiveAdminEmail,
  getEffectiveAdminPasscodeStatus,
  getEffectiveAppUrl,
  getEffectiveEncryptionKeyBuffer,
  getEffectiveGeminiApiKey,
  getEffectiveGoogleCredentials,
  getEffectiveLinkedInCredentials,
  getEffectiveMetaCredentials,
  getEffectiveNewsPlusBaseUrl,
  getEffectiveTikTokCredentials,
  isStrongEncryptionKeyFormat,
  isTikTokAppAudited,
  isYouTubeAppAudited,
  markRuntimeCacheHydrated,
  maskSecretValue,
  readBootstrapConfig,
  resolveSettingValue,
  setActiveSqlitePath,
  setRuntimeOverride,
  stageSqlitePathInBootstrap,
  wrapTokenEncryptionKeyWithKek,
} from './runtimeConfig.ts';
import {
  encryptSecret,
  hashPassword,
  recordAuditLog,
  sanitizeSafeHttpUrl,
  validateExternalHttpUrl,
} from './security.ts';

interface SettingCatalogMeta {
  key: AdminSettingKey;
  label: string;
  description: string;
  group: AdminSettingGroup;
  isSecret: boolean;
  canGenerate: boolean;
  canReset: boolean;
  requiresRestartOnChange: boolean;
  requiresConfirmation: boolean;
  placeholders?: string[];
  defaultValue?: string;
}

const ENCRYPTED_DB_SECRET_KEYS = new Set<AdminSettingKey>([
  'LINKEDIN_CLIENT_SECRET',
  'FACEBOOK_APP_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'TIKTOK_CLIENT_SECRET',
  'GEMINI_API_KEY',
  'SESSION_SECRET',
]);

export const ADMIN_SETTINGS_CATALOG: SettingCatalogMeta[] = [
  {
    key: 'APP_URL',
    label: 'Application URL (APP_URL)',
    description:
      'Canonical origin used for LinkedIn OAuth redirect callbacks (<APP_URL>/auth/callback) and CSRF origin checks.',
    group: 'runtime',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    placeholders: ['MY_APP_URL'],
  },
  {
    key: 'SQLITE_PATH',
    label: 'SQLite Database Path (SQLITE_PATH)',
    description:
      'Filesystem location for the local SQLite database file (when DATABASE_URL is not set). Changes require an application restart.',
    group: 'runtime',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: true,
    requiresConfirmation: true,
    defaultValue: './data/newsplus_publisher.db',
  },
  {
    key: 'LINKEDIN_CLIENT_ID',
    label: 'LinkedIn App Client ID (LINKEDIN_CLIENT_ID)',
    description: 'OAuth 2.0 Client ID from your Rebero / News+ app in the LinkedIn Developer Portal.',
    group: 'linkedin',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'LINKEDIN_CLIENT_SECRET',
    label: 'LinkedIn App Client Secret (LINKEDIN_CLIENT_SECRET)',
    description:
      'OAuth 2.0 Client Secret encrypted at rest using AES-256-GCM. Never exposed back to the browser.',
    group: 'linkedin',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'LINKEDIN_API_VERSION',
    label: 'LinkedIn API Version (LINKEDIN_API_VERSION)',
    description:
      'Monthly YYYYMM version header sent to /rest/posts and /rest/images (validated against LinkedIn 12-month lifecycle).',
    group: 'linkedin',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: DEFAULT_LINKEDIN_API_VERSION,
  },
  {
    key: 'FACEBOOK_APP_ID',
    label: 'Meta App ID (FACEBOOK_APP_ID)',
    description:
      'Meta for Developers App ID powering both Facebook Pages OAuth and Instagram Graph API publishing.',
    group: 'meta',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'FACEBOOK_APP_SECRET',
    label: 'Meta App Secret (FACEBOOK_APP_SECRET)',
    description:
      'Meta App Secret encrypted with AES-256-GCM at rest. Used for short-to-long-lived Graph token exchange.',
    group: 'meta',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'META_GRAPH_API_VERSION',
    label: 'Meta Graph API Version (META_GRAPH_API_VERSION)',
    description:
      'Version prefix for graph.facebook.com endpoints (e.g. v22.0) used by Facebook Pages & Instagram Graph.',
    group: 'meta',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: 'v22.0',
  },
  {
    key: 'GOOGLE_CLIENT_ID',
    label: 'Google OAuth Client ID (GOOGLE_CLIENT_ID)',
    description:
      'Google Cloud OAuth 2.0 Web Client ID with YouTube Data API v3 enabled.',
    group: 'youtube',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'GOOGLE_CLIENT_SECRET',
    label: 'Google OAuth Client Secret (GOOGLE_CLIENT_SECRET)',
    description:
      'Google Cloud OAuth Client Secret encrypted at rest for YouTube uploads and offline refresh tokens.',
    group: 'youtube',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'YOUTUBE_APP_AUDITED',
    label: 'YouTube Compliance Audit Approved (YOUTUBE_APP_AUDITED)',
    description:
      'Set to "true" ONLY after Google Cloud OAuth verification & YouTube API Services Compliance Audit approves public/unlisted uploads. Defaults to "false" (private only).',
    group: 'youtube',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: 'false',
  },
  {
    key: 'TIKTOK_CLIENT_KEY',
    label: 'TikTok Client Key (TIKTOK_CLIENT_KEY)',
    description:
      'TikTok Developer Portal Client Key with Login Kit and Content Posting API enabled.',
    group: 'tiktok',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'TIKTOK_CLIENT_SECRET',
    label: 'TikTok Client Secret (TIKTOK_CLIENT_SECRET)',
    description:
      'TikTok Developer Client Secret encrypted at rest for PKCE token exchange and refresh.',
    group: 'tiktok',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
  {
    key: 'TIKTOK_APP_AUDITED',
    label: 'TikTok Content Posting Audit Approved (TIKTOK_APP_AUDITED)',
    description:
      'Set to "true" ONLY after TikTok Login Kit & Content Posting API Audit approves public posting. Defaults to "false" (strictly locked to SELF_ONLY).',
    group: 'tiktok',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: 'false',
  },
  {
    key: 'SESSION_SECRET',
    label: 'Session Signing Secret (SESSION_SECRET)',
    description:
      'HMAC signing key (32+ characters) for session cookies. Rotating immediately invalidates previous active sessions.',
    group: 'security',
    isSecret: true,
    canGenerate: true,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
  },
  {
    key: 'TOKEN_ENCRYPTION_KEY',
    label: 'Token Encryption Key — DEK (TOKEN_ENCRYPTION_KEY)',
    description:
      '32-byte AES-256-GCM key protecting LinkedIn OAuth tokens and stored secrets. Wrapped independently by a persistent KEK and atomically re-encrypted during rotation.',
    group: 'security',
    isSecret: true,
    canGenerate: true,
    canReset: false,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
  },
  {
    key: 'GEMINI_API_KEY',
    label: 'Gemini API Key (GEMINI_API_KEY)',
    description:
      'Server-side Google Gemini API key powering AI Content Studio drafting, rewriting, and hashtag generation.',
    group: 'services',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    placeholders: ['MY_GEMINI_API_KEY'],
  },
  {
    key: 'NEWSPLUS_API_BASE',
    label: 'News+ API Endpoint (NEWSPLUS_API_BASE)',
    description:
      'Base URL for syncing News+ articles (/api/articles) and generating canonical article links.',
    group: 'services',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: 'https://newsplus.ink',
  },
  {
    key: 'ADMIN_EMAIL',
    label: 'Primary Administrator Email (ADMIN_EMAIL)',
    description:
      'Primary administrator email identity used for workspace login and governance approvals.',
    group: 'admin_access',
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: 'reberoedu@gmail.com',
  },
  {
    key: 'ADMIN_PASSCODE',
    label: 'Administrator Passcode (ADMIN_PASSCODE)',
    description:
      'Primary administrator login passcode stored exclusively as a salted scrypt hash. Never stored or displayed in plaintext.',
    group: 'admin_access',
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
  },
];

const CATALOG_BY_KEY = new Map<AdminSettingKey, SettingCatalogMeta>(
  ADMIN_SETTINGS_CATALOG.map((m) => [m.key, m]),
);

export function isValidAdminSettingKey(key: string): key is AdminSettingKey {
  return CATALOG_BY_KEY.has(key as AdminSettingKey);
}

export async function hydrateRuntimeConfigCache(): Promise<void> {
  const db = await getDb();
  const rows = await db.query<{
    key: string;
    value: string;
    is_secret: number | boolean;
    source: string;
    updated_by: string;
    updated_at: string;
  }>('SELECT key, value, is_secret, source, updated_by, updated_at FROM system_settings');

  const prevActiveSqlitePath = getActiveSqlitePath();
  // Clear stale in-memory overrides before repopulating from active DB
  clearAllRuntimeOverrides();
  if (prevActiveSqlitePath) {
    // Restore active sqlite path marker for currently open DB connection
    setActiveSqlitePath(prevActiveSqlitePath);
  }

  const encKey = getEffectiveEncryptionKeyBuffer();

  for (const row of rows) {
    if (!isValidAdminSettingKey(row.key)) continue;
    if (row.key === 'TOKEN_ENCRYPTION_KEY' || row.key === 'SQLITE_PATH') {
      continue;
    }
    if (row.key === 'ADMIN_PASSCODE') {
      if (row.value && row.value.startsWith('scrypt:')) {
        setRuntimeOverride('ADMIN_PASSCODE', {
          value: row.value,
          source: 'admin',
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || '',
        });
      }
      continue;
    }

    if (ENCRYPTED_DB_SECRET_KEYS.has(row.key)) {
      if (!row.value) continue;
      try {
        const plain = decryptWithKey(row.value, encKey, 'v1');
        setRuntimeOverride(row.key, {
          value: plain,
          source: 'admin',
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || '',
        });
      } catch {
        console.warn(
          `[News+ Social Publisher] Could not decrypt stored admin setting ${row.key} with active DEK.`,
        );
      }
      continue;
    }

    setRuntimeOverride(row.key, {
      value: row.value,
      source: 'admin',
      updatedAt: row.updated_at || null,
      updatedBy: row.updated_by || '',
    });
  }

  markRuntimeCacheHydrated(true);
}

export function resetRuntimeConfigForTesting(): void {
  clearAllRuntimeOverrides();
}

export function inspectSqliteTargetPath(candidatePath: string): SqliteInspectionResult {
  const inputPath = candidatePath.trim();
  const activePath =
    getActiveSqlitePath() || path.resolve(process.cwd(), getConfiguredSqlitePath().value);

  if (!inputPath || inputPath.includes('\0')) {
    return {
      inputPath,
      resolvedPath: '',
      activePath,
      sameAsActive: false,
      valid: false,
      error: 'SQLite path cannot be empty or contain null bytes.',
      fileExists: false,
      isDirectory: false,
      sizeBytes: 0,
      parentDir: '',
      parentDirExists: false,
      writable: false,
      warning: 'Provide a valid file path ending in .db or .sqlite.',
    };
  }

  const resolvedPath = path.resolve(process.cwd(), inputPath);
  const parentDir = path.dirname(resolvedPath);
  const sameAsActive = path.resolve(activePath) === resolvedPath;
  const fileExists = fs.existsSync(resolvedPath);
  let isDirectory = false;
  let sizeBytes = 0;

  if (fileExists) {
    const stat = fs.statSync(resolvedPath);
    isDirectory = stat.isDirectory();
    sizeBytes = isDirectory ? 0 : stat.size;
  }

  if (isDirectory) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: 'Target SQLITE_PATH points to a directory rather than a database file.',
      fileExists: true,
      isDirectory: true,
      sizeBytes: 0,
      parentDir,
      parentDirExists: fs.existsSync(parentDir),
      writable: false,
      warning: 'Choose a file path such as ./data/newsplus_publisher.db.',
    };
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  if (!['.db', '.sqlite', '.sqlite3'].includes(ext)) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: 'SQLite database filenames should end with .db, .sqlite, or .sqlite3.',
      fileExists,
      isDirectory: false,
      sizeBytes,
      parentDir,
      parentDirExists: fs.existsSync(parentDir),
      writable: false,
      warning: 'Use a standard SQLite extension (.db, .sqlite, or .sqlite3).',
    };
  }

  const parentDirExists = fs.existsSync(parentDir);
  let checkTarget = fileExists ? resolvedPath : parentDir;
  while (!fs.existsSync(checkTarget)) {
    const next = path.dirname(checkTarget);
    if (next === checkTarget) break;
    checkTarget = next;
  }

  let writable = false;
  try {
    fs.accessSync(checkTarget, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }

  let warning = '';
  if (!writable) {
    warning = `Target path or parent directory (${checkTarget}) is not writable by this process.`;
  } else if (sameAsActive) {
    warning = 'Matches the currently active SQLite database file.';
  } else if (fileExists) {
    warning = `Existing database file found (${sizeBytes.toLocaleString()} bytes). Switching requires an application restart and will load that file instead of the current database.`;
  } else {
    warning =
      'No database file exists at this path yet. Saving will NOT switch immediately; after restarting, a brand-new empty database will be initialized unless you copy your current .db file there first.';
  }

  return {
    inputPath,
    resolvedPath,
    activePath,
    sameAsActive,
    valid: writable,
    error: writable ? undefined : warning,
    fileExists,
    isDirectory,
    sizeBytes,
    parentDir,
    parentDirExists,
    writable,
    warning,
  };
}

function statusToLabel(status: SettingHealthStatus): string {
  switch (status) {
    case 'ready':
      return 'Ready';
    case 'missing':
      return 'Missing configuration';
    case 'invalid':
      return 'Invalid configuration';
    case 'connected':
      return 'Connected';
    case 'connection_failed':
      return 'Connection failed';
    case 'restart_required':
      return 'Restart required';
  }
}

export async function getAdminSettingsSummaries(): Promise<AdminSettingSummary[]> {
  const db = await getDb();
  const dbRows = await db.query<{ key: string; updated_at: string; updated_by: string }>(
    'SELECT key, updated_at, updated_by FROM system_settings',
  );
  const dbMetaMap = new Map(dbRows.map((r) => [r.key, r]));
  const bootstrap = readBootstrapConfig();
  const envReport = getEnvironmentStatus();

  return ADMIN_SETTINGS_CATALOG.map((meta): AdminSettingSummary => {
    const dbMeta = dbMetaMap.get(meta.key);

    if (meta.key === 'ADMIN_PASSCODE') {
      const pStatus = getEffectiveAdminPasscodeStatus();
      const configured = pStatus.source !== 'unset';
      const status: SettingHealthStatus = configured ? 'ready' : 'missing';
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: false,
        canReset: pStatus.source === 'admin',
        requiresRestartOnChange: false,
        requiresConfirmation: false,
        pendingRestart: false,
        source: pStatus.source,
        configured,
        valid: true,
        status,
        statusLabel: configured ? 'Ready' : 'DB claim password active',
        value: '',
        maskedValue: configured ? '•••••••• (scrypt/protected)' : 'Not configured',
        validationMessage:
          pStatus.source === 'admin'
            ? 'Salted scrypt passcode hash stored in Admin Settings.'
            : pStatus.source === 'env'
              ? 'Environment ADMIN_PASSCODE active.'
              : 'Uses workspace user account password.',
        updatedAt: pStatus.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: pStatus.updatedBy || dbMeta?.updated_by || '',
      };
    }

    if (meta.key === 'TOKEN_ENCRYPTION_KEY') {
      const resolved = resolveSettingValue('TOKEN_ENCRYPTION_KEY');
      const configured = Boolean(resolved.value);
      const valid = configured ? isStrongEncryptionKeyFormat(resolved.value) : false;
      let status: SettingHealthStatus = 'missing';
      let validationMessage = 'Using ephemeral dev fallback. Generate or set a persistent 32-byte key.';
      if (configured && valid) {
        status = 'ready';
        const keyId =
          bootstrap.tokenKeyId || computeKeyFingerprint(derive32ByteKey(resolved.value));
        validationMessage = `Active 32-byte AES-256-GCM DEK (Key ID: ${keyId}${
          resolved.source === 'admin' ? ', wrapped by persistent KEK' : ''
        }).`;
      } else if (configured && !valid) {
        status = 'invalid';
        validationMessage = 'Key is short — recommend 64 hex chars or 32-byte base64.';
      }
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: true,
        canReset: false,
        requiresRestartOnChange: false,
        requiresConfirmation: true,
        pendingRestart: false,
        source: resolved.source,
        configured,
        valid: valid || !configured,
        status,
        statusLabel: statusToLabel(status),
        value: '',
        maskedValue: configured ? bootstrap.tokenKeyMask || maskSecretValue(resolved.value) : 'Not configured',
        validationMessage,
        updatedAt: resolved.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: resolved.updatedBy || dbMeta?.updated_by || '',
      };
    }

    const resolved = resolveSettingValue(meta.key, meta.placeholders || [], meta.defaultValue || '');
    let configured = Boolean(resolved.value);
    let valid = true;
    let status: SettingHealthStatus = configured ? 'ready' : 'missing';
    let validationMessage = '';
    let pendingRestart = false;

    if (meta.key === 'APP_URL') {
      const effective = getEffectiveAppUrl();
      if (resolved.value) {
        try {
          const parsed = new URL(resolved.value);
          valid = parsed.protocol === 'https:' || parsed.protocol === 'http:';
          validationMessage = valid
            ? `OAuth callback: ${effective}/auth/callback`
            : 'Invalid URL format.';
        } catch {
          valid = false;
          validationMessage = 'Must be a valid http:// or https:// URL.';
        }
      } else {
        configured = false;
        valid = true;
        validationMessage = `Using runtime fallback (${effective}). Set explicit https:// URL for production.`;
      }
      status = !configured ? 'missing' : valid ? 'ready' : 'invalid';
    } else if (meta.key === 'SQLITE_PATH') {
      const inspection = inspectSqliteTargetPath(resolved.value);
      valid = inspection.valid;
      pendingRestart = envReport.sqliteRestartRequired;
      status = pendingRestart ? 'restart_required' : valid ? 'ready' : 'invalid';
      validationMessage = pendingRestart
        ? `Staged ${resolved.value} — application restart required (active: ${inspection.activePath}).`
        : inspection.warning;
    } else if (meta.key === 'LINKEDIN_API_VERSION') {
      const check = validateLinkedInApiVersion(resolved.value);
      valid = check.valid;
      status = valid ? 'ready' : 'invalid';
      validationMessage = check.note;
    } else if (meta.key === 'META_GRAPH_API_VERSION') {
      valid = /^v\d+\.\d+$/.test(resolved.value);
      status = valid ? 'ready' : 'invalid';
      validationMessage = valid
        ? `Using graph.facebook.com/${resolved.value}`
        : 'Must match format v22.0';
    } else if (meta.key === 'SESSION_SECRET') {
      valid = configured ? resolved.value.length >= 32 : true;
      status = !configured ? 'missing' : valid ? 'ready' : 'invalid';
      validationMessage = !configured
        ? 'Using ephemeral session secret; generate a 32+ character secret for persistence.'
        : valid
          ? '32+ character HMAC session secret active.'
          : 'Secret is shorter than 32 characters.';
    } else if (meta.key === 'NEWSPLUS_API_BASE') {
      try {
        validateExternalHttpUrl(resolved.value);
        valid = true;
        validationMessage = `Endpoint: ${resolved.value}/api/articles`;
      } catch (err) {
        valid = false;
        validationMessage = err instanceof Error ? err.message : 'Invalid News+ URL';
      }
      status = valid ? 'ready' : 'invalid';
    } else if (meta.key === 'ADMIN_EMAIL') {
      valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolved.value);
      status = valid ? 'ready' : 'invalid';
      validationMessage = valid ? `Primary admin: ${resolved.value}` : 'Invalid email address.';
    } else if (meta.key === 'YOUTUBE_APP_AUDITED' || meta.key === 'TIKTOK_APP_AUDITED') {
      const normalized = resolved.value.toLowerCase();
      valid = normalized === 'true' || normalized === 'false';
      status = valid ? 'ready' : 'invalid';
      validationMessage = !valid
        ? 'Value must be "true" or "false".'
        : normalized === 'true'
          ? 'Compliance audit marked approved — public publishing permitted subject to provider scopes.'
          : 'Unaudited (false) — public publishing disabled; enforced private/SELF_ONLY.';
    } else if (meta.key === 'GEMINI_API_KEY') {
      status = configured ? 'ready' : 'missing';
      validationMessage = configured
        ? `Server key configured (${resolved.source}). Run Test Connection to verify Gemini API reachability.`
        : 'Not configured — manual post editing remains active.';
    } else {
      status = configured ? 'ready' : 'missing';
      validationMessage = configured
        ? `Configured (${resolved.source}).`
        : 'Pending configuration.';
    }

    return {
      key: meta.key,
      label: meta.label,
      description: meta.description,
      group: meta.group,
      isSecret: meta.isSecret,
      canGenerate: meta.canGenerate,
      canReset: meta.canReset && resolved.source === 'admin',
      requiresRestartOnChange: meta.requiresRestartOnChange,
      requiresConfirmation: meta.requiresConfirmation,
      pendingRestart,
      source: resolved.source as SettingSource,
      configured,
      valid,
      status,
      statusLabel: statusToLabel(status),
      value: meta.isSecret ? '' : resolved.value,
      maskedValue: meta.isSecret
        ? configured
          ? maskSecretValue(resolved.value)
          : 'Not configured'
        : '',
      validationMessage,
      updatedAt: resolved.updatedAt ?? dbMeta?.updated_at ?? null,
      updatedBy: resolved.updatedBy || dbMeta?.updated_by || '',
    };
  });
}

async function upsertDbSetting(
  key: AdminSettingKey,
  value: string,
  isSecret: boolean,
  actorEmail: string,
): Promise<string> {
  const db = await getDb();
  const now = new Date().toISOString();
  const existing = await db.get<{ key: string }>('SELECT key FROM system_settings WHERE key = ?', [key]);
  if (existing) {
    await db.run(
      `UPDATE system_settings SET value = ?, is_secret = ?, source = 'admin', updated_by = ?, updated_at = ? WHERE key = ?`,
      [value, Boolean(isSecret), actorEmail, now, key],
    );
  } else {
    await db.run(
      `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at)
       VALUES (?, ?, ?, 'admin', ?, ?)`,
      [key, value, Boolean(isSecret), actorEmail, now],
    );
  }
  return now;
}

export async function rotateTokenEncryptionKey(
  candidateKeyRaw: string | undefined,
  generate: boolean,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<{ keyId: string; maskedValue: string; reEncryptedAccounts: number; reEncryptedSettings: number }> {
  const nextRaw = generate ? crypto.randomBytes(32).toString('hex') : (candidateKeyRaw || '').trim();
  if (!nextRaw || !isStrongEncryptionKeyFormat(nextRaw)) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be a 64-character hex string, 32-byte base64 key, or 32+ character secret.',
    );
  }

  const oldKeyBuf = getEffectiveEncryptionKeyBuffer();
  const newKeyBuf = derive32ByteKey(nextRaw);
  const db = await getDb();

  // Step 1: Decrypt every stored OAuth token and encrypted setting BEFORE touching anything
  const accounts = await db.query<{
    id: string;
    display_name: string;
    encrypted_access_token: string;
    encrypted_refresh_token: string;
  }>('SELECT id, display_name, encrypted_access_token, encrypted_refresh_token FROM social_accounts');

  const reEncryptedAccountRows: Array<{ id: string; access: string; refresh: string }> = [];
  for (const acc of accounts) {
    let nextAccess = '';
    let nextRefresh = '';
    if (acc.encrypted_access_token) {
      try {
        const plainAccess = decryptWithKey(acc.encrypted_access_token, oldKeyBuf, 'v1');
        nextAccess = encryptWithKey(plainAccess, newKeyBuf, 'v1');
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt access token for account "${acc.display_name || acc.id}".`,
        );
      }
    }
    if (acc.encrypted_refresh_token) {
      try {
        const plainRefresh = decryptWithKey(acc.encrypted_refresh_token, oldKeyBuf, 'v1');
        nextRefresh = encryptWithKey(plainRefresh, newKeyBuf, 'v1');
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt refresh token for account "${acc.display_name || acc.id}".`,
        );
      }
    }
    reEncryptedAccountRows.push({ id: acc.id, access: nextAccess, refresh: nextRefresh });
  }

  const secretRows = await db.query<{ key: string; value: string }>(
    `SELECT key, value FROM system_settings WHERE is_secret = ? AND key IN ('LINKEDIN_CLIENT_SECRET', 'FACEBOOK_APP_SECRET', 'GOOGLE_CLIENT_SECRET', 'TIKTOK_CLIENT_SECRET', 'GEMINI_API_KEY', 'SESSION_SECRET')`,
    [true],
  );

  const reEncryptedSettingRows: Array<{ key: string; value: string }> = [];
  for (const row of secretRows) {
    if (!row.value) continue;
    try {
      const plain = decryptWithKey(row.value, oldKeyBuf, 'v1');
      reEncryptedSettingRows.push({
        key: row.key,
        value: encryptWithKey(plain, newKeyBuf, 'v1'),
      });
    } catch {
      throw new Error(
        `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt existing stored secret "${row.key}".`,
      );
    }
  }

  // Step 2: Transactionally commit re-encrypted DB rows first
  const now = new Date().toISOString();
  const keyId = computeKeyFingerprint(newKeyBuf);
  const maskedValue = maskSecretValue(nextRaw);

  await db.transaction(async (tx) => {
    for (const acc of reEncryptedAccountRows) {
      await tx.run(
        `UPDATE social_accounts SET encrypted_access_token = ?, encrypted_refresh_token = ?, updated_at = ? WHERE id = ?`,
        [acc.access, acc.refresh, now, acc.id],
      );
    }
    for (const s of reEncryptedSettingRows) {
      await tx.run(`UPDATE system_settings SET value = ?, updated_at = ? WHERE key = ?`, [
        s.value,
        now,
        s.key,
      ]);
    }
    const existingMeta = await tx.get<{ key: string }>(
      `SELECT key FROM system_settings WHERE key = 'TOKEN_ENCRYPTION_KEY'`,
    );
    const metaPayload = `kek-wrapped:${keyId}`;
    if (existingMeta) {
      await tx.run(
        `UPDATE system_settings SET value = ?, is_secret = ?, source = 'admin', updated_by = ?, updated_at = ? WHERE key = 'TOKEN_ENCRYPTION_KEY'`,
        [metaPayload, true, actor.email, now],
      );
    } else {
      await tx.run(
        `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at) VALUES ('TOKEN_ENCRYPTION_KEY', ?, ?, 'admin', ?, ?)`,
        [metaPayload, true, actor.email, now],
      );
    }
  });

  // Step 3: Atomically wrap the new DEK with our independent KEK in .bootstrap-config.json
  wrapTokenEncryptionKeyWithKek(nextRaw, actor.email);

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'admin_setting.encryption_key_rotated',
    resourceType: 'system_settings',
    resourceId: 'TOKEN_ENCRYPTION_KEY',
    details: `Rotated DEK (Key ID ${keyId}); re-encrypted ${reEncryptedAccountRows.length} account(s) and ${reEncryptedSettingRows.length} secret(s).`,
    ipAddress,
  });

  return {
    keyId,
    maskedValue,
    reEncryptedAccounts: reEncryptedAccountRows.length,
    reEncryptedSettings: reEncryptedSettingRows.length,
  };
}

export async function updateAdminSetting(
  key: AdminSettingKey,
  input: {
    value?: string;
    generate?: boolean;
    confirmSwitch?: boolean;
  },
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<{
  setting: AdminSettingSummary;
  message: string;
  sessionRotated?: boolean;
  pendingRestart?: boolean;
}> {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }

  const rawValue = typeof input.value === 'string' ? input.value.trim() : '';
  const db = await getDb();

  if (key === 'TOKEN_ENCRYPTION_KEY') {
    const res = await rotateTokenEncryptionKey(rawValue, Boolean(input.generate), actor, ipAddress);
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'TOKEN_ENCRYPTION_KEY')!,
      message: `TOKEN_ENCRYPTION_KEY rotated safely (${res.reEncryptedAccounts} LinkedIn account(s) and ${res.reEncryptedSettings} secret(s) re-encrypted under Key ID ${res.keyId}).`,
    };
  }

  if (key === 'SQLITE_PATH') {
    const inspection = inspectSqliteTargetPath(rawValue);
    if (!inspection.valid) {
      throw new Error(inspection.error || 'Invalid SQLITE_PATH target.');
    }
    if (!inspection.sameAsActive && input.confirmSwitch !== true) {
      throw new Error(
        'Switching SQLITE_PATH requires explicit confirmation (confirmSwitch=true) because the application will point to a different database file on next restart.',
      );
    }
    stageSqlitePathInBootstrap(rawValue, actor.email);
    await upsertDbSetting('SQLITE_PATH', rawValue, false, actor.email);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: 'SQLITE_PATH',
      details: `Staged SQLITE_PATH=${rawValue} (restart required=${!inspection.sameAsActive})`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'SQLITE_PATH')!,
      pendingRestart: !inspection.sameAsActive,
      message: inspection.sameAsActive
        ? 'SQLITE_PATH saved (matches active database).'
        : 'SQLITE_PATH staged safely. Restart the application for the new database path to take effect.',
    };
  }

  if (key === 'SESSION_SECRET') {
    const nextSecret = input.generate ? crypto.randomBytes(32).toString('hex') : rawValue;
    if (nextSecret.length < 32) {
      throw new Error('SESSION_SECRET must be at least 32 characters long.');
    }
    const encrypted = encryptSecret(nextSecret);
    const updatedAt = await upsertDbSetting('SESSION_SECRET', encrypted, true, actor.email);
    setRuntimeOverride('SESSION_SECRET', {
      value: nextSecret,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    // Invalidate all existing session tokens across all users/browsers
    await db.run('DELETE FROM sessions');

    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.session_secret_rotated',
      resourceType: 'system_settings',
      resourceId: 'SESSION_SECRET',
      details: 'SESSION_SECRET updated; all previous sessions invalidated.',
      ipAddress,
    });

    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'SESSION_SECRET')!,
      sessionRotated: true,
      message: 'SESSION_SECRET rotated. All prior active sessions have been invalidated.',
    };
  }

  if (key === 'ADMIN_PASSCODE') {
    if (rawValue.length < 8) {
      throw new Error('ADMIN_PASSCODE must be at least 8 characters long.');
    }
    const hashed = await hashPassword(rawValue);
    const updatedAt = await upsertDbSetting('ADMIN_PASSCODE', hashed, true, actor.email);
    setRuntimeOverride('ADMIN_PASSCODE', {
      value: hashed,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });

    // Keep primary admin DB user row password synchronized as well
    const adminEmail = getEffectiveAdminEmail();
    await db.run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE LOWER(email) = ?`, [
      hashed,
      new Date().toISOString(),
      adminEmail,
    ]);

    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.passcode_updated',
      resourceType: 'system_settings',
      resourceId: 'ADMIN_PASSCODE',
      details: `Updated scrypt passcode hash for ${adminEmail}`,
      ipAddress,
    });

    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'ADMIN_PASSCODE')!,
      message: 'Administrator passcode securely hashed with scrypt and saved.',
    };
  }

  if (key === 'ADMIN_EMAIL') {
    const normalized = rawValue.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new Error('Please enter a valid administrator email address.');
    }
    const prevEmail = getEffectiveAdminEmail();
    if (normalized !== prevEmail) {
      const conflict = await db.get<{ id: string }>(
        'SELECT id FROM users WHERE LOWER(email) = ? AND LOWER(email) <> ?',
        [normalized, prevEmail],
      );
      if (conflict) {
        throw new Error(`Another workspace user already uses ${normalized}.`);
      }
      await db.run(`UPDATE users SET email = ?, updated_at = ? WHERE LOWER(email) = ?`, [
        normalized,
        new Date().toISOString(),
        prevEmail,
      ]);
    }
    const updatedAt = await upsertDbSetting('ADMIN_EMAIL', normalized, false, actor.email);
    setRuntimeOverride('ADMIN_EMAIL', {
      value: normalized,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: 'ADMIN_EMAIL',
      details: `Updated primary ADMIN_EMAIL to ${normalized}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'ADMIN_EMAIL')!,
      message: `Administrator email updated to ${normalized}.`,
    };
  }

  if (key === 'APP_URL') {
    if (!rawValue) {
      throw new Error('APP_URL cannot be empty. Use Reset to revert to runtime fallback.');
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, '');
    const updatedAt = await upsertDbSetting('APP_URL', normalized, false, actor.email);
    setRuntimeOverride('APP_URL', {
      value: normalized,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: 'APP_URL',
      details: `Updated APP_URL=${normalized}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'APP_URL')!,
      message: `APP_URL saved (${normalized}). Remember to add ${normalized}/auth/callback in LinkedIn Developer Portal.`,
    };
  }

  if (key === 'LINKEDIN_API_VERSION') {
    const check = validateLinkedInApiVersion(rawValue);
    if (!check.valid) {
      throw new Error(check.note);
    }
    const updatedAt = await upsertDbSetting('LINKEDIN_API_VERSION', check.version, false, actor.email);
    setRuntimeOverride('LINKEDIN_API_VERSION', {
      value: check.version,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: 'LINKEDIN_API_VERSION',
      details: `Updated LINKEDIN_API_VERSION=${check.version}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'LINKEDIN_API_VERSION')!,
      message: check.documented
        ? `LinkedIn API version set to ${check.version}.`
        : `LinkedIn API version set to ${check.version} (${check.note}).`,
    };
  }

  if (key === 'NEWSPLUS_API_BASE') {
    if (!rawValue) {
      throw new Error('NEWSPLUS_API_BASE cannot be empty.');
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, '');
    validateExternalHttpUrl(normalized);
    const updatedAt = await upsertDbSetting('NEWSPLUS_API_BASE', normalized, false, actor.email);
    setRuntimeOverride('NEWSPLUS_API_BASE', {
      value: normalized,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: 'NEWSPLUS_API_BASE',
      details: `Updated NEWSPLUS_API_BASE=${normalized}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === 'NEWSPLUS_API_BASE')!,
      message: `News+ API endpoint saved (${normalized}).`,
    };
  }

  if (
    key === 'LINKEDIN_CLIENT_ID' ||
    key === 'FACEBOOK_APP_ID' ||
    key === 'GOOGLE_CLIENT_ID' ||
    key === 'TIKTOK_CLIENT_KEY'
  ) {
    if (rawValue.length < 4) {
      throw new Error(`${key} appears invalid (too short).`);
    }
    const updatedAt = await upsertDbSetting(key, rawValue, false, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: key,
      details: `Updated ${key}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key)!,
      message: `${meta.label} saved.`,
    };
  }

  if (key === 'META_GRAPH_API_VERSION') {
    if (!/^v\d+\.\d+$/.test(rawValue)) {
      throw new Error('META_GRAPH_API_VERSION must follow format v22.0 (e.g. v21.0 or v22.0).');
    }
    const updatedAt = await upsertDbSetting(key, rawValue, false, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: key,
      details: `Updated META_GRAPH_API_VERSION=${rawValue}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key)!,
      message: `Meta Graph API version set to ${rawValue}.`,
    };
  }

  if (key === 'YOUTUBE_APP_AUDITED' || key === 'TIKTOK_APP_AUDITED') {
    const normalized = rawValue.toLowerCase();
    if (normalized !== 'true' && normalized !== 'false') {
      throw new Error(`${key} must be either "true" or "false".`);
    }
    if (normalized === 'true' && input.confirmSwitch !== true) {
      throw new Error(
        `Enabling ${key} requires explicit confirmation (confirmSwitch=true) that your developer app passed official compliance review.`,
      );
    }
    const updatedAt = await upsertDbSetting(key, normalized, false, actor.email);
    setRuntimeOverride(key, {
      value: normalized,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.updated',
      resourceType: 'system_settings',
      resourceId: key,
      details: `Updated ${key}=${normalized}`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key)!,
      message: `${key} set to ${normalized}.`,
    };
  }

  // Remaining encrypted secrets
  if (ENCRYPTED_DB_SECRET_KEYS.has(key)) {
    if (rawValue.length < 6) {
      throw new Error(`${key} must be at least 6 characters.`);
    }
    const encrypted = encryptSecret(rawValue);
    const updatedAt = await upsertDbSetting(key, encrypted, true, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: 'admin',
      updatedAt,
      updatedBy: actor.email,
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin_setting.secret_updated',
      resourceType: 'system_settings',
      resourceId: key,
      details: `Encrypted & updated ${key} (${maskSecretValue(rawValue)})`,
      ipAddress,
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key)!,
      message: `${key} encrypted and saved securely.`,
    };
  }

  throw new Error(`Unhandled setting key: ${key}`);
}

export async function resetAdminSetting(
  key: AdminSettingKey,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<{ setting: AdminSettingSummary; message: string }> {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  if (!meta.canReset) {
    throw new Error(
      `${key} cannot be deleted directly because stored OAuth tokens depend on it. Use Rotate Key instead.`,
    );
  }
  const db = await getDb();
  await db.run('DELETE FROM system_settings WHERE key = ?', [key]);
  setRuntimeOverride(key, undefined);
  if (key === 'SQLITE_PATH') {
    clearStagedSqlitePathInBootstrap();
  }

  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: 'admin_setting.reset',
    resourceType: 'system_settings',
    resourceId: key,
    details: `Cleared Admin Dashboard override for ${key}; reverted to env/default.`,
    ipAddress,
  });

  const summaries = await getAdminSettingsSummaries();
  return {
    setting: summaries.find((s) => s.key === key)!,
    message: `${key} reverted to environment / default configuration.`,
  };
}

export async function bulkUpdateSafeAdminSettings(
  updates: Partial<Record<AdminSettingKey, string>>,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<{ updatedKeys: AdminSettingKey[]; message: string }> {
  const blockedKeys: AdminSettingKey[] = [
    'SQLITE_PATH',
    'TOKEN_ENCRYPTION_KEY',
    'SESSION_SECRET',
    'ADMIN_PASSCODE',
    'YOUTUBE_APP_AUDITED',
    'TIKTOK_APP_AUDITED',
  ];
  const entries = Object.entries(updates).filter(
    ([, val]) => typeof val === 'string' && val.trim().length > 0,
  ) as Array<[AdminSettingKey, string]>;

  if (entries.length === 0) {
    throw new Error('No changed settings were provided.');
  }
  for (const [key] of entries) {
    if (!isValidAdminSettingKey(key)) {
      throw new Error(`Invalid setting key: ${key}`);
    }
    if (blockedKeys.includes(key)) {
      throw new Error(
        `${key} requires explicit confirmation/action and cannot be saved inside batch updates.`,
      );
    }
  }

  const updatedKeys: AdminSettingKey[] = [];
  for (const [key, val] of entries) {
    await updateAdminSetting(key, { value: val }, actor, ipAddress);
    updatedKeys.push(key);
  }

  return {
    updatedKeys,
    message: `Saved ${updatedKeys.length} setting(s): ${updatedKeys.join(', ')}.`,
  };
}

async function saveServiceDiagnostic(diag: ServiceConnectionDiagnostic): Promise<void> {
  const db = await getDb();
  const existing = await db.get<{ service: string }>(
    'SELECT service FROM service_diagnostics WHERE service = ?',
    [diag.service],
  );
  const detailsJson = JSON.stringify(diag.details || {});
  if (existing) {
    await db.run(
      `UPDATE service_diagnostics
       SET status = ?, config_saved = ?, config_valid = ?, service_reachable = ?, account_connected = ?,
           message = ?, latency_ms = ?, details_json = ?, checked_at = ?, checked_by = ?
       WHERE service = ?`,
      [
        diag.status,
        Boolean(diag.configSaved),
        Boolean(diag.configValid),
        diag.serviceReachable === null ? null : Boolean(diag.serviceReachable),
        diag.accountConnected === null ? null : Boolean(diag.accountConnected),
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy,
        diag.service,
      ],
    );
  } else {
    await db.run(
      `INSERT INTO service_diagnostics (
         service, status, config_saved, config_valid, service_reachable, account_connected,
         message, latency_ms, details_json, checked_at, checked_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        diag.service,
        diag.status,
        Boolean(diag.configSaved),
        Boolean(diag.configValid),
        diag.serviceReachable === null ? null : Boolean(diag.serviceReachable),
        diag.accountConnected === null ? null : Boolean(diag.accountConnected),
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy,
      ],
    );
  }
}

export async function testPlatformConnection(
  platform: SocialPlatform,
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<ServiceConnectionDiagnostic> {
  const spec = getPlatformSpec(platform);
  const adapter = getPlatformAdapter(platform);
  const now = new Date().toISOString();
  const label = `${spec.label} API & OAuth`;
  const configSaved = adapter.isConfigured();

  let configValid = configSaved;
  const baseDetails: Record<string, string | number | boolean | null> = {
    apiName: spec.officialApiName,
  };
  let invalidNote = '';

  if (platform === 'linkedin') {
    const verCheck = validateLinkedInApiVersion(
      resolveSettingValue('LINKEDIN_API_VERSION', [], DEFAULT_LINKEDIN_API_VERSION).value,
    );
    configValid = configSaved && verCheck.valid;
    baseDetails.apiVersion = verCheck.version;
    if (!verCheck.valid) invalidNote = verCheck.note;
  } else if (platform === 'facebook' || platform === 'instagram') {
    const { graphVersion } = getEffectiveMetaCredentials();
    const verValid = /^v\d+\.\d+$/.test(graphVersion);
    configValid = configSaved && verValid;
    baseDetails.graphVersion = graphVersion;
    if (!verValid) invalidNote = 'META_GRAPH_API_VERSION must match format v22.0.';
  }

  const db = await getDb();
  const account = await db.get<{
    id: string;
    display_name: string;
    platform_account_id: string;
    encrypted_access_token: string;
    metadata_json: string | null;
    status: string;
  }>(
    `SELECT id, display_name, platform_account_id, encrypted_access_token, metadata_json, status
     FROM social_accounts WHERE platform = ? ORDER BY updated_at DESC LIMIT 1`,
    [platform],
  );

  if (!configSaved) {
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: 'missing',
      statusLabel: statusToLabel('missing'),
      configSaved: false,
      configValid: false,
      serviceReachable: null,
      accountConnected: false,
      message: `Configure ${spec.label} OAuth credentials in Admin Settings before connecting.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails,
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }

  if (!configValid) {
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: 'invalid',
      statusLabel: statusToLabel('invalid'),
      configSaved: true,
      configValid: false,
      serviceReachable: null,
      accountConnected: account?.status === 'connected',
      message: invalidNote || `${spec.label} configuration is invalid.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails,
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }

  if (!account || account.status === 'disconnected' || !account.encrypted_access_token) {
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: 'ready',
      statusLabel: statusToLabel('ready'),
      configSaved: true,
      configValid: true,
      serviceReachable: null,
      accountConnected: false,
      message: `${spec.label} credentials valid. Click Connect ${spec.label} in Accounts & Setup to authorize.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails,
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }

  let accessToken = '';
  try {
    accessToken = decryptWithKey(
      account.encrypted_access_token,
      getEffectiveEncryptionKeyBuffer(),
      'v1',
    );
  } catch {
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: 'connection_failed',
      statusLabel: statusToLabel('connection_failed'),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: `Stored ${spec.label} OAuth token could not be decrypted with active TOKEN_ENCRYPTION_KEY. Reconnect ${spec.label}.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { ...baseDetails, accountName: account.display_name },
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }

  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(account.metadata_json || '{}') as Record<string, unknown>;
  } catch {
    metadata = {};
  }

  const start = Date.now();
  try {
    const testResult = await adapter.testConnection({
      accessToken,
      platformAccountId: account.platform_account_id,
      metadata,
    });
    const latencyMs = Date.now() - start;
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: testResult.reachable ? 'connected' : 'connection_failed',
      statusLabel: statusToLabel(testResult.reachable ? 'connected' : 'connection_failed'),
      configSaved: true,
      configValid: true,
      serviceReachable: testResult.reachable,
      accountConnected: testResult.reachable,
      message: testResult.message,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        ...baseDetails,
        ...(testResult.details || {}),
        accountName: testResult.displayName || account.display_name,
      },
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: testResult.reachable ? `admin.test_${platform}` : `admin.test_${platform}_failed`,
      resourceType: 'service',
      resourceId: platform,
      details: `${testResult.message} (${latencyMs}ms)`,
      ipAddress,
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const errMsg = err instanceof Error ? err.message : `${spec.label} verification failed`;
    if (errMsg.includes('(401)')) {
      await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id,
      ]);
    }
    const diag: ServiceConnectionDiagnostic = {
      service: platform,
      label,
      status: 'connection_failed',
      statusLabel: statusToLabel('connection_failed'),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: `${spec.label} API probe failed: ${errMsg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { ...baseDetails, accountName: account.display_name },
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: `admin.test_${platform}_failed`,
      resourceType: 'service',
      resourceId: platform,
      details: errMsg,
      ipAddress,
    });
    return diag;
  }
}

export async function testLinkedInConnection(
  actor: { id: string; email: string },
  ipAddress = '',
): Promise<ServiceConnectionDiagnostic> {
  return testPlatformConnection('linkedin', actor, ipAddress);
}

export async function testGeminiConnection(
  actor: { id: string; email: string },
  overrideApiKey?: string,
  ipAddress = '',
): Promise<ServiceConnectionDiagnostic> {
  const effectiveKey = overrideApiKey !== undefined ? overrideApiKey.trim() : getEffectiveGeminiApiKey();
  const isTestingUnsaved = overrideApiKey !== undefined && overrideApiKey.trim().length > 0;
  const now = new Date().toISOString();

  if (!effectiveKey || effectiveKey === 'MY_GEMINI_API_KEY') {
    const diag: ServiceConnectionDiagnostic = {
      service: 'gemini',
      label: 'Google Gemini AI Studio',
      status: 'missing',
      statusLabel: statusToLabel('missing'),
      configSaved: false,
      configValid: false,
      serviceReachable: null,
      accountConnected: null,
      message: 'GEMINI_API_KEY is not configured yet.',
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: GEMINI_MODEL_NAME },
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    return diag;
  }

  try {
    const result = await pingGeminiConnection(effectiveKey);
    const diag: ServiceConnectionDiagnostic = {
      service: 'gemini',
      label: 'Google Gemini AI Studio',
      status: 'connected',
      statusLabel: statusToLabel('connected'),
      configSaved: !isTestingUnsaved || Boolean(getEffectiveGeminiApiKey()),
      configValid: true,
      serviceReachable: true,
      accountConnected: null,
      message: `Gemini reachable (${result.model}) in ${result.latencyMs}ms.`,
      latencyMs: result.latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: result.model },
    };
    if (!isTestingUnsaved) {
      await saveServiceDiagnostic(diag);
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin.test_gemini',
      resourceType: 'service',
      resourceId: 'gemini',
      details: `Reachable (${result.model}, ${result.latencyMs}ms)`,
      ipAddress,
    });
    return diag;
  } catch (err) {
    const rawErrMsg = err instanceof Error ? err.message : 'Gemini API test failed';
    const errMsg = effectiveKey ? rawErrMsg.split(effectiveKey).join('[REDACTED]') : rawErrMsg;
    const diag: ServiceConnectionDiagnostic = {
      service: 'gemini',
      label: 'Google Gemini AI Studio',
      status: 'connection_failed',
      statusLabel: statusToLabel('connection_failed'),
      configSaved: !isTestingUnsaved || Boolean(getEffectiveGeminiApiKey()),
      configValid: false,
      serviceReachable: false,
      accountConnected: null,
      message: `Gemini API check failed: ${errMsg}`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { model: GEMINI_MODEL_NAME },
    };
    if (!isTestingUnsaved) {
      await saveServiceDiagnostic(diag);
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin.test_gemini_failed',
      resourceType: 'service',
      resourceId: 'gemini',
      details: errMsg.slice(0, 200),
      ipAddress,
    });
    return diag;
  }
}

export async function testNewsPlusConnection(
  actor: { id: string; email: string },
  overrideBaseUrl?: string,
  ipAddress = '',
): Promise<ServiceConnectionDiagnostic> {
  const isTestingUnsaved = overrideBaseUrl !== undefined && overrideBaseUrl.trim().length > 0;
  const rawBase = isTestingUnsaved ? overrideBaseUrl.trim() : getEffectiveNewsPlusBaseUrl();
  const now = new Date().toISOString();

  let normalizedBase = '';
  try {
    normalizedBase = sanitizeSafeHttpUrl(rawBase).replace(/\/+$/, '');
    validateExternalHttpUrl(normalizedBase);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid NEWSPLUS_API_BASE URL';
    const diag: ServiceConnectionDiagnostic = {
      service: 'newsplus',
      label: 'News+ Editorial API',
      status: 'invalid',
      statusLabel: statusToLabel('invalid'),
      configSaved: Boolean(getEffectiveNewsPlusBaseUrl()),
      configValid: false,
      serviceReachable: false,
      accountConnected: null,
      message: msg,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: rawBase },
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    return diag;
  }

  const endpoint = `${normalizedBase}/api/articles?limit=1`;
  const start = Date.now();
  try {
    const resp = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const latencyMs = Date.now() - start;
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from ${endpoint}`);
    }
    const payload = (await resp.json()) as { articles?: Array<{ title?: string }> };
    if (!Array.isArray(payload.articles)) {
      throw new Error('Endpoint responded without an articles array.');
    }
    const sampleTitle = payload.articles[0]?.title ? String(payload.articles[0].title).slice(0, 120) : '';
    const diag: ServiceConnectionDiagnostic = {
      service: 'newsplus',
      label: 'News+ Editorial API',
      status: 'connected',
      statusLabel: statusToLabel('connected'),
      configSaved: true,
      configValid: true,
      serviceReachable: true,
      accountConnected: null,
      message: `News+ feed reachable (${payload.articles.length} sample article returned in ${latencyMs}ms).`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        baseUrl: normalizedBase,
        sampleCount: payload.articles.length,
        sampleTitle,
      },
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin.test_newsplus',
      resourceType: 'service',
      resourceId: 'newsplus',
      details: `Reachable (${normalizedBase}, ${latencyMs}ms)`,
      ipAddress,
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : 'News+ connectivity check failed';
    const diag: ServiceConnectionDiagnostic = {
      service: 'newsplus',
      label: 'News+ Editorial API',
      status: 'connection_failed',
      statusLabel: statusToLabel('connection_failed'),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: null,
      message: `News+ API unreachable: ${msg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: normalizedBase },
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'admin.test_newsplus_failed',
      resourceType: 'service',
      resourceId: 'newsplus',
      details: msg.slice(0, 200),
      ipAddress,
    });
    return diag;
  }
}

export async function getAdminSettingsPayload(): Promise<AdminSettingsResponse> {
  const db = await getDb();
  const settings = await getAdminSettingsSummaries();
  const environment = getEnvironmentStatus();
  const sqliteInspection = inspectSqliteTargetPath(getConfiguredSqlitePath().value);

  const storedDiags = await db.query<{
    service: string;
    status: string;
    config_saved: number | boolean;
    config_valid: number | boolean;
    service_reachable: number | boolean | null;
    account_connected: number | boolean | null;
    message: string;
    latency_ms: number | null;
    details_json: string;
    checked_at: string | null;
    checked_by: string;
  }>('SELECT * FROM service_diagnostics');
  const diagMap = new Map(storedDiags.map((r) => [r.service, r]));

  const latestAccounts = await db.query<{
    platform: string;
    status: string;
    display_name: string;
  }>(
    `SELECT platform, status, display_name FROM social_accounts ORDER BY updated_at DESC`,
  );

  const accountCountsByPlatform = new Map<string, { connectedCount: number; latestName: string; latestStatus: string }>();
  for (const acc of latestAccounts) {
    const entry = accountCountsByPlatform.get(acc.platform) || {
      connectedCount: 0,
      latestName: acc.display_name,
      latestStatus: acc.status,
    };
    if (acc.status === 'connected') {
      entry.connectedCount += 1;
      if (entry.latestStatus !== 'connected') {
        entry.latestName = acc.display_name;
        entry.latestStatus = 'connected';
      }
    }
    accountCountsByPlatform.set(acc.platform, entry);
  }

  const buildSocialDiag = (
    platform: SocialPlatform,
    label: string,
    configSaved: boolean,
    configValid: boolean,
    invalidMsg: string,
    extraDetails: Record<string, string | number | boolean | null> = {},
  ): ServiceConnectionDiagnostic => {
    const stored = diagMap.get(platform);
    const accInfo = accountCountsByPlatform.get(platform);
    const connected = (accInfo?.connectedCount ?? 0) > 0;
    let status: SettingHealthStatus = 'missing';
    let message = `Configure ${getPlatformSpec(platform).label} OAuth credentials to enable connection.`;
    if (!configSaved) {
      status = 'missing';
    } else if (!configValid) {
      status = 'invalid';
      message = invalidMsg;
    } else if (connected) {
      if (stored?.service_reachable === 0 || stored?.service_reachable === false) {
        status = 'connection_failed';
        message = stored.message;
      } else {
        status = 'connected';
        message = `Connected: ${accInfo?.latestName}${accInfo && accInfo.connectedCount > 1 ? ` (+${accInfo.connectedCount - 1} more)` : ''}.`;
      }
    } else if (accInfo?.latestStatus === 'expired') {
      status = 'connection_failed';
      message = `${getPlatformSpec(platform).label} token expired. Reconnect OAuth.`;
    } else {
      status = 'ready';
      message = `App credentials valid. Click Connect ${getPlatformSpec(platform).label} in Accounts & Setup.`;
    }
    return {
      service: platform,
      label,
      status,
      statusLabel: statusToLabel(status),
      configSaved,
      configValid,
      serviceReachable:
        stored?.service_reachable === null || stored?.service_reachable === undefined
          ? null
          : Boolean(stored.service_reachable),
      accountConnected: connected,
      message,
      latencyMs: stored?.latency_ms ?? null,
      checkedAt: stored?.checked_at ?? null,
      checkedBy: stored?.checked_by ?? '',
      details: extraDetails,
    };
  };

  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  const liVer = validateLinkedInApiVersion(
    resolveSettingValue('LINKEDIN_API_VERSION', [], DEFAULT_LINKEDIN_API_VERSION).value,
  );
  const { appId: metaAppId, appSecret: metaAppSecret, graphVersion } = getEffectiveMetaCredentials();
  const { clientId: googleId, clientSecret: googleSecret } = getEffectiveGoogleCredentials();
  const { clientKey: ttKey, clientSecret: ttSecret } = getEffectiveTikTokCredentials();

  const linkedinDiag = buildSocialDiag(
    'linkedin',
    'LinkedIn API & Personal OAuth',
    Boolean(clientId && clientSecret),
    Boolean(clientId && clientSecret && liVer.valid),
    liVer.note,
    { apiVersion: liVer.version },
  );
  const facebookDiag = buildSocialDiag(
    'facebook',
    'Facebook Pages (Meta Graph API)',
    Boolean(metaAppId && metaAppSecret),
    Boolean(metaAppId && metaAppSecret && /^v\d+\.\d+$/.test(graphVersion)),
    'Invalid META_GRAPH_API_VERSION.',
    { graphVersion },
  );
  const instagramDiag = buildSocialDiag(
    'instagram',
    'Instagram Graph API (Business/Creator)',
    Boolean(metaAppId && metaAppSecret),
    Boolean(metaAppId && metaAppSecret && /^v\d+\.\d+$/.test(graphVersion)),
    'Invalid META_GRAPH_API_VERSION.',
    { graphVersion },
  );
  const youtubeDiag = buildSocialDiag(
    'youtube',
    'YouTube Data API v3 (Google OAuth)',
    Boolean(googleId && googleSecret),
    Boolean(googleId && googleSecret),
    'Missing Google OAuth credentials.',
    { appAudited: isYouTubeAppAudited() },
  );
  const tiktokDiag = buildSocialDiag(
    'tiktok',
    'TikTok Content Posting API v2',
    Boolean(ttKey && ttSecret),
    Boolean(ttKey && ttSecret),
    'Missing TikTok Developer credentials.',
    { appAudited: isTikTokAppAudited() },
  );

  const geminiKey = getEffectiveGeminiApiKey();
  const storedGemini = diagMap.get('gemini');
  let geminiStatus: SettingHealthStatus = 'missing';
  let geminiMessage = 'Add GEMINI_API_KEY to enable AI Content Studio.';
  if (geminiKey) {
    if (storedGemini?.service_reachable === 1 || storedGemini?.service_reachable === true) {
      geminiStatus = 'connected';
      geminiMessage = storedGemini.message;
    } else if (storedGemini?.service_reachable === 0 || storedGemini?.service_reachable === false) {
      geminiStatus = 'connection_failed';
      geminiMessage = storedGemini.message;
    } else {
      geminiStatus = 'ready';
      geminiMessage = 'API key saved. Run Test Connection to verify reachability.';
    }
  }

  const newsBase = getEffectiveNewsPlusBaseUrl();
  let newsValid = false;
  let newsErr = '';
  try {
    validateExternalHttpUrl(newsBase);
    newsValid = true;
  } catch (e) {
    newsErr = e instanceof Error ? e.message : 'Invalid News+ URL';
  }
  const storedNews = diagMap.get('newsplus');
  let newsStatus: SettingHealthStatus = newsValid ? 'ready' : 'invalid';
  let newsMessage = newsValid ? `Configured: ${newsBase}/api/articles` : newsErr;
  if (newsValid && storedNews) {
    if (storedNews.service_reachable === 1 || storedNews.service_reachable === true) {
      newsStatus = 'connected';
      newsMessage = storedNews.message;
    } else if (storedNews.service_reachable === 0 || storedNews.service_reachable === false) {
      newsStatus = 'connection_failed';
      newsMessage = storedNews.message;
    }
  }

  const dbStatus: SettingHealthStatus = environment.sqliteRestartRequired
    ? 'restart_required'
    : 'connected';
  const dbMessage = environment.sqliteRestartRequired
    ? `Restart required to switch SQLite database from ${environment.activeSqlitePath} to ${environment.configuredSqlitePath}.`
    : environment.databaseDialect === 'postgres'
      ? 'PostgreSQL connection active and migrations verified.'
      : `SQLite active at ${environment.activeSqlitePath}`;

  const services: ServiceConnectionDiagnostic[] = [
    linkedinDiag,
    facebookDiag,
    instagramDiag,
    youtubeDiag,
    tiktokDiag,
    {
      service: 'gemini',
      label: 'Google Gemini AI Studio',
      status: geminiStatus,
      statusLabel: statusToLabel(geminiStatus),
      configSaved: Boolean(geminiKey),
      configValid: Boolean(geminiKey),
      serviceReachable:
        storedGemini?.service_reachable === null || storedGemini?.service_reachable === undefined
          ? null
          : Boolean(storedGemini.service_reachable),
      accountConnected: null,
      message: geminiMessage,
      latencyMs: storedGemini?.latency_ms ?? null,
      checkedAt: storedGemini?.checked_at ?? null,
      checkedBy: storedGemini?.checked_by ?? '',
      details: { model: GEMINI_MODEL_NAME },
    },
    {
      service: 'newsplus',
      label: 'News+ Editorial API',
      status: newsStatus,
      statusLabel: statusToLabel(newsStatus),
      configSaved: Boolean(newsBase),
      configValid: newsValid,
      serviceReachable:
        storedNews?.service_reachable === null || storedNews?.service_reachable === undefined
          ? null
          : Boolean(storedNews.service_reachable),
      accountConnected: null,
      message: newsMessage,
      latencyMs: storedNews?.latency_ms ?? null,
      checkedAt: storedNews?.checked_at ?? null,
      checkedBy: storedNews?.checked_by ?? '',
      details: { baseUrl: newsBase },
    },
    {
      service: 'database',
      label: environment.databaseDialect === 'postgres' ? 'PostgreSQL Database' : 'SQLite Database',
      status: dbStatus,
      statusLabel: statusToLabel(dbStatus),
      configSaved: true,
      configValid: sqliteInspection.valid || environment.databaseDialect === 'postgres',
      serviceReachable: true,
      accountConnected: null,
      message: dbMessage,
      latencyMs: null,
      checkedAt: null,
      checkedBy: 'system',
      details: {
        dialect: environment.databaseDialect,
        activePath: environment.activeSqlitePath,
        configuredPath: environment.configuredSqlitePath,
      },
    },
  ];

  const restartRequiredKeys = settings
    .filter((s) => s.pendingRestart)
    .map((s) => s.key);

  return {
    settings,
    services,
    environment,
    sqliteInspection,
    restartRequiredKeys,
  };
}
