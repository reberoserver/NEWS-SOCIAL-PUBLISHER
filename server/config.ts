import path from 'node:path';
import type { EnvCheckItem, EnvironmentStatusReport } from '../shared/types.ts';
import { validateLinkedInApiVersion } from './linkedin.ts';
import {
  getActiveSqlitePath,
  getConfiguredSqlitePath,
  getEffectiveAdminEmail,
  getEffectiveAdminPasscodeStatus,
  getEffectiveAppUrl,
  getEffectiveGeminiApiKey,
  getEffectiveGoogleCredentials,
  getEffectiveLinkedInCredentials,
  getEffectiveMetaCredentials,
  getEffectiveNewsPlusBaseUrl,
  getEffectiveTikTokCredentials,
  isStrongEncryptionKeyFormat,
  isTikTokAppAudited,
  isYouTubeAppAudited,
  resolveSettingValue,
} from './runtimeConfig.ts';

function isValidHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function getEnvironmentStatus(): EnvironmentStatusReport {
  const isProd = process.env['NODE_ENV'] === 'production';
  const warnings: string[] = [];

  const geminiResolved = resolveSettingValue('GEMINI_API_KEY', ['MY_GEMINI_API_KEY']);
  const geminiKey = getEffectiveGeminiApiKey();
  const geminiConfigured = Boolean(geminiKey);

  const appUrlResolved = resolveSettingValue('APP_URL', ['MY_APP_URL']);
  const appUrlConfigured = Boolean(appUrlResolved.value);
  const appUrlValid = !appUrlConfigured || isValidHttpUrl(appUrlResolved.value);
  const effectiveAppUrl = getEffectiveAppUrl();
  if (isProd && (!appUrlConfigured || !appUrlValid || !effectiveAppUrl.startsWith('https://'))) {
    warnings.push(
      'APP_URL should be set to your final https:// domain (e.g. https://publisher.newsplus.ink).',
    );
  }

  const { clientId: liClientId, clientSecret: liClientSecret } = getEffectiveLinkedInCredentials();
  const liIdResolved = resolveSettingValue('LINKEDIN_CLIENT_ID');
  const liSecretResolved = resolveSettingValue('LINKEDIN_CLIENT_SECRET');
  const linkedinConfigured = Boolean(liClientId && liClientSecret);
  if (!linkedinConfigured) {
    warnings.push(
      'LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are required to connect LinkedIn OAuth.',
    );
  }

  const liVerResolved = resolveSettingValue('LINKEDIN_API_VERSION', [], '202611');
  const liVersionCheck = validateLinkedInApiVersion(liVerResolved.value);
  const liVersion = liVersionCheck.version;
  const liVersionValid = liVersionCheck.valid;
  if (!liVersionValid) {
    warnings.push(`LINKEDIN_API_VERSION issue: ${liVersionCheck.note}`);
  } else if (!liVersionCheck.documented) {
    warnings.push(
      `LINKEDIN_API_VERSION ${liVersion} is not in the verified documented list (202512–202611); verify in LinkedIn Developer docs.`,
    );
  }

  const { appId: fbAppId, appSecret: fbAppSecret, graphVersion: metaGraphApiVersion } =
    getEffectiveMetaCredentials();
  const fbAppIdResolved = resolveSettingValue('FACEBOOK_APP_ID');
  const fbAppSecretResolved = resolveSettingValue('FACEBOOK_APP_SECRET');
  const metaVersionResolved = resolveSettingValue('META_GRAPH_API_VERSION', [], 'v22.0');
  const facebookConfigured = Boolean(fbAppId && fbAppSecret);
  const instagramConfigured = facebookConfigured;

  const { clientId: googleClientId, clientSecret: googleClientSecret } =
    getEffectiveGoogleCredentials();
  const googleIdResolved = resolveSettingValue('GOOGLE_CLIENT_ID');
  const googleSecretResolved = resolveSettingValue('GOOGLE_CLIENT_SECRET');
  const youtubeConfigured = Boolean(googleClientId && googleClientSecret);

  const { clientKey: tiktokClientKey, clientSecret: tiktokClientSecret } =
    getEffectiveTikTokCredentials();
  const tiktokKeyResolved = resolveSettingValue('TIKTOK_CLIENT_KEY');
  const tiktokSecretResolved = resolveSettingValue('TIKTOK_CLIENT_SECRET');
  const tiktokConfigured = Boolean(tiktokClientKey && tiktokClientSecret);
  const youtubeAppAudited = isYouTubeAppAudited();
  const tiktokAppAudited = isTikTokAppAudited();
  const ytAuditResolved = resolveSettingValue('YOUTUBE_APP_AUDITED', [], 'false');
  const ttAuditResolved = resolveSettingValue('TIKTOK_APP_AUDITED', [], 'false');

  if (youtubeConfigured && !youtubeAppAudited) {
    warnings.push(
      'YouTube app is unaudited (YOUTUBE_APP_AUDITED=false): uploads are enforced as private until Google API Services Compliance Audit passes.',
    );
  }
  if (tiktokConfigured && !tiktokAppAudited) {
    warnings.push(
      'TikTok app is unaudited (TIKTOK_APP_AUDITED=false): posts are enforced as SELF_ONLY until TikTok Content Posting API audit passes.',
    );
  }

  const dbUrl = process.env['DATABASE_URL']?.trim();
  const sqliteMeta = getConfiguredSqlitePath();
  const configuredSqlitePath = path.resolve(process.cwd(), sqliteMeta.value);
  const activeSqlitePath = getActiveSqlitePath() || configuredSqlitePath;
  const databaseDialect: 'postgres' | 'sqlite' = dbUrl ? 'postgres' : 'sqlite';
  const dbUrlValid = dbUrl ? /^postgres(ql)?:\/\/.+/i.test(dbUrl) : true;
  const sqliteRestartRequired =
    databaseDialect === 'sqlite' &&
    Boolean(getActiveSqlitePath()) &&
    path.resolve(activeSqlitePath) !== path.resolve(configuredSqlitePath);

  if (dbUrl && !dbUrlValid) {
    warnings.push('DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.');
  }
  if (sqliteRestartRequired) {
    warnings.push(
      `SQLITE_PATH staged (${sqliteMeta.value}). Application restart is required before opening the new database file.`,
    );
  }

  const sessionResolved = resolveSettingValue('SESSION_SECRET');
  const sessionSecret = sessionResolved.value;
  const sessionSecretValid = Boolean(sessionSecret && sessionSecret.length >= 32);
  if (isProd && !sessionSecretValid) {
    warnings.push(
      'SESSION_SECRET should be a 32+ character random secret in production so sessions survive restarts.',
    );
  }

  const encKeyResolved = resolveSettingValue('TOKEN_ENCRYPTION_KEY');
  const encKey = encKeyResolved.value;
  const encKeyValid = Boolean(encKey && isStrongEncryptionKeyFormat(encKey));
  if (isProd && !encKeyValid) {
    warnings.push(
      'TOKEN_ENCRYPTION_KEY should be a fixed 32-byte hex (64 chars) or base64 key in production so OAuth tokens remain decryptable across restarts and cron jobs.',
    );
  }

  const newsplusResolved = resolveSettingValue('NEWSPLUS_API_BASE', [], 'https://newsplus.ink');
  const newsplusBase = getEffectiveNewsPlusBaseUrl();
  const newsplusValid = isValidHttpUrl(newsplusBase);
  if (!newsplusValid) {
    warnings.push('NEWSPLUS_API_BASE must be a valid HTTP/HTTPS URL.');
  }

  const adminEmailResolved = resolveSettingValue('ADMIN_EMAIL', [], 'reberoedu@gmail.com');
  const adminEmail = getEffectiveAdminEmail();
  const passcodeStatus = getEffectiveAdminPasscodeStatus();

  const checks: EnvCheckItem[] = [
    {
      key: 'APP_URL',
      requiredFor: 'OAuth callbacks, signed media URLs & origin checks',
      configured: appUrlConfigured,
      valid: appUrlValid,
      source: appUrlResolved.source,
      note: appUrlConfigured
        ? appUrlValid
          ? `${effectiveAppUrl} (${appUrlResolved.source})`
          : 'Invalid URL format'
        : `Runtime fallback (${effectiveAppUrl})`,
    },
    {
      key: 'LINKEDIN_CLIENT_ID',
      requiredFor: 'LinkedIn OAuth 2.0 client',
      configured: Boolean(liClientId),
      valid: Boolean(liClientId),
      source: liIdResolved.source,
      note: liClientId ? `Configured (${liIdResolved.source})` : 'Pending LinkedIn Developer App ID',
    },
    {
      key: 'LINKEDIN_CLIENT_SECRET',
      requiredFor: 'LinkedIn OAuth token exchange',
      configured: Boolean(liClientSecret),
      valid: Boolean(liClientSecret),
      source: liSecretResolved.source,
      note: liClientSecret
        ? `Configured & encrypted (${liSecretResolved.source})`
        : 'Pending LinkedIn Developer App Secret',
    },
    {
      key: 'LINKEDIN_API_VERSION',
      requiredFor: 'Versioned /rest/posts & /rest/videos header',
      configured: true,
      valid: liVersionValid,
      source: liVerResolved.source,
      note: liVersionCheck.note,
    },
    {
      key: 'FACEBOOK_APP_ID',
      requiredFor: 'Facebook Pages & Instagram Graph OAuth App ID',
      configured: Boolean(fbAppId),
      valid: Boolean(fbAppId),
      source: fbAppIdResolved.source,
      note: fbAppId ? `Configured (${fbAppIdResolved.source})` : 'Pending Meta Developer App ID',
    },
    {
      key: 'FACEBOOK_APP_SECRET',
      requiredFor: 'Meta Graph OAuth token exchange',
      configured: Boolean(fbAppSecret),
      valid: Boolean(fbAppSecret),
      source: fbAppSecretResolved.source,
      note: fbAppSecret
        ? `Configured & encrypted (${fbAppSecretResolved.source})`
        : 'Pending Meta Developer App Secret',
    },
    {
      key: 'META_GRAPH_API_VERSION',
      requiredFor: 'Meta Graph API version (Facebook & Instagram)',
      configured: true,
      valid: /^v\d+\.\d+$/.test(metaGraphApiVersion),
      source: metaVersionResolved.source,
      note: `Graph ${metaGraphApiVersion} (${metaVersionResolved.source})`,
    },
    {
      key: 'GOOGLE_CLIENT_ID',
      requiredFor: 'YouTube Data API v3 OAuth client',
      configured: Boolean(googleClientId),
      valid: Boolean(googleClientId),
      source: googleIdResolved.source,
      note: googleClientId
        ? `Configured (${googleIdResolved.source})`
        : 'Pending Google Cloud OAuth Client ID',
    },
    {
      key: 'GOOGLE_CLIENT_SECRET',
      requiredFor: 'YouTube Data API v3 OAuth token exchange',
      configured: Boolean(googleClientSecret),
      valid: Boolean(googleClientSecret),
      source: googleSecretResolved.source,
      note: googleClientSecret
        ? `Configured & encrypted (${googleSecretResolved.source})`
        : 'Pending Google Cloud OAuth Secret',
    },
    {
      key: 'YOUTUBE_APP_AUDITED',
      requiredFor: 'Google API Services Compliance Audit status (unlocks public/unlisted uploads)',
      configured: true,
      valid: true,
      source: ytAuditResolved.source,
      note: youtubeAppAudited
        ? `Audited & verified (${ytAuditResolved.source}) — public/unlisted/private permitted`
        : 'Unaudited (false) — uploads strictly locked to private visibility',
    },
    {
      key: 'TIKTOK_CLIENT_KEY',
      requiredFor: 'TikTok Login Kit & Content Posting API v2',
      configured: Boolean(tiktokClientKey),
      valid: Boolean(tiktokClientKey),
      source: tiktokKeyResolved.source,
      note: tiktokClientKey
        ? `Configured (${tiktokKeyResolved.source})`
        : 'Pending TikTok Developer Client Key',
    },
    {
      key: 'TIKTOK_CLIENT_SECRET',
      requiredFor: 'TikTok OAuth 2.0 PKCE token exchange',
      configured: Boolean(tiktokClientSecret),
      valid: Boolean(tiktokClientSecret),
      source: tiktokSecretResolved.source,
      note: tiktokClientSecret
        ? `Configured & encrypted (${tiktokSecretResolved.source})`
        : 'Pending TikTok Developer Client Secret',
    },
    {
      key: 'TIKTOK_APP_AUDITED',
      requiredFor: 'TikTok Content Posting API Audit status (unlocks public visibility)',
      configured: true,
      valid: true,
      source: ttAuditResolved.source,
      note: tiktokAppAudited
        ? `Audited & verified (${ttAuditResolved.source}) — creator_info visibility options active`
        : 'Unaudited (false) — posts strictly locked to SELF_ONLY (private)',
    },
    {
      key: databaseDialect === 'postgres' ? 'DATABASE_URL' : 'SQLITE_PATH',
      requiredFor: 'Primary persistent datastore',
      configured: true,
      valid: dbUrlValid,
      source: databaseDialect === 'postgres' ? 'env' : sqliteMeta.source,
      pendingRestart: sqliteRestartRequired,
      note:
        databaseDialect === 'postgres'
          ? 'PostgreSQL configured'
          : sqliteRestartRequired
            ? `Restart required: staged ${sqliteMeta.value} (active: ${activeSqlitePath})`
            : `SQLite (${sqliteMeta.value})`,
    },
    {
      key: 'SESSION_SECRET',
      requiredFor: 'Cookie & signed media URL HMAC signing',
      configured: Boolean(sessionSecret),
      valid: !isProd || sessionSecretValid,
      source: sessionResolved.source,
      note: sessionSecret
        ? sessionSecretValid
          ? `Configured 32+ chars (${sessionResolved.source})`
          : `Configured (short — recommend 32+ chars, ${sessionResolved.source})`
        : isProd
          ? 'Missing in production (ephemeral fallback)'
          : 'Dev ephemeral fallback active',
    },
    {
      key: 'TOKEN_ENCRYPTION_KEY',
      requiredFor: 'AES-256-GCM OAuth token encryption',
      configured: Boolean(encKey),
      valid: !isProd || encKeyValid,
      source: encKeyResolved.source,
      note: encKey
        ? encKeyValid
          ? `Configured 32-byte DEK (${encKeyResolved.source}, KEK-wrapped)`
          : `Configured (derived key — recommend 64-char hex, ${encKeyResolved.source})`
        : isProd
          ? 'Missing in production'
          : 'Dev ephemeral fallback active',
    },
    {
      key: 'GEMINI_API_KEY',
      requiredFor: 'AI Content Studio & multi-platform drafting',
      configured: geminiConfigured,
      valid: true,
      source: geminiResolved.source,
      note: geminiConfigured
        ? `Configured (${geminiResolved.source})`
        : 'Unconfigured (manual studio remains available)',
    },
    {
      key: 'NEWSPLUS_API_BASE',
      requiredFor: 'News+ article feed sync',
      configured: true,
      valid: newsplusValid,
      source: newsplusResolved.source,
      note: `${newsplusBase} (${newsplusResolved.source})`,
    },
    {
      key: 'ADMIN_EMAIL / ADMIN_PASSCODE',
      requiredFor: 'Administrator identity & passcode',
      configured: Boolean(adminEmail),
      valid: true,
      source: passcodeStatus.source !== 'unset' ? passcodeStatus.source : adminEmailResolved.source,
      note:
        passcodeStatus.source !== 'unset'
          ? `${adminEmail} (${passcodeStatus.source} hashed passcode)`
          : `${adminEmail} (DB claim password)`,
    },
  ];

  const readyForProduction =
    linkedinConfigured &&
    dbUrlValid &&
    liVersionValid &&
    newsplusValid &&
    !sqliteRestartRequired &&
    (!isProd || (sessionSecretValid && encKeyValid && appUrlConfigured && appUrlValid));

  return {
    readyForProduction,
    nodeVersion: process.version,
    databaseDialect,
    activeSqlitePath,
    configuredSqlitePath,
    sqliteRestartRequired,
    linkedinConfigured,
    facebookConfigured,
    instagramConfigured,
    youtubeConfigured,
    tiktokConfigured,
    youtubeAppAudited,
    tiktokAppAudited,
    geminiConfigured,
    appUrl: effectiveAppUrl,
    linkedinApiVersion: liVersion,
    metaGraphApiVersion,
    newsplusApiBase: newsplusBase,
    warnings,
    checks,
  };
}

export function logStartupConfigWarnings(): EnvironmentStatusReport {
  const report = getEnvironmentStatus();
  if (report.warnings.length > 0) {
    console.warn('[News+ Social Publisher] Configuration advisories:');
    for (const w of report.warnings) {
      console.warn(`  - ${w}`);
    }
  }
  return report;
}
