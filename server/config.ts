import { validateLinkedInApiVersion } from './linkedin.ts';

export interface EnvCheckItem {
  key: string;
  requiredFor: string;
  configured: boolean;
  valid: boolean;
  note: string;
}

export interface EnvironmentStatusReport {
  readyForProduction: boolean;
  nodeVersion: string;
  databaseDialect: 'postgres' | 'sqlite';
  linkedinConfigured: boolean;
  geminiConfigured: boolean;
  appUrl: string;
  linkedinApiVersion: string;
  newsplusApiBase: string;
  warnings: string[];
  checks: EnvCheckItem[];
}

function isPlaceholder(val: string | undefined, placeholders: string[]): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || placeholders.includes(trimmed);
}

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

  const geminiKey = process.env['GEMINI_API_KEY'];
  const geminiConfigured = !isPlaceholder(geminiKey, ['MY_GEMINI_API_KEY']);

  const appUrlRaw = process.env['APP_URL']?.trim();
  const appUrlConfigured = !isPlaceholder(appUrlRaw, ['MY_APP_URL']);
  const appUrlValid = appUrlConfigured && isValidHttpUrl(appUrlRaw);
  if (isProd && (!appUrlValid || !appUrlRaw?.startsWith('https://'))) {
    warnings.push('APP_URL should be set to your final https:// domain (e.g. https://publisher.newsplus.ink).');
  }

  const liClientId = process.env['LINKEDIN_CLIENT_ID']?.trim();
  const liClientSecret = process.env['LINKEDIN_CLIENT_SECRET']?.trim();
  const linkedinConfigured = Boolean(liClientId && liClientSecret);
  if (!linkedinConfigured) {
    warnings.push('LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are required to connect LinkedIn OAuth.');
  }

  const liVersionCheck = validateLinkedInApiVersion(process.env['LINKEDIN_API_VERSION']);
  const liVersion = liVersionCheck.version;
  const liVersionValid = liVersionCheck.valid;
  if (!liVersionValid) {
    warnings.push(`LINKEDIN_API_VERSION issue: ${liVersionCheck.note}`);
  } else if (!liVersionCheck.documented) {
    warnings.push(`LINKEDIN_API_VERSION ${liVersion} is not in the verified documented list (202512–202611); verify in LinkedIn Developer docs.`);
  }

  const dbUrl = process.env['DATABASE_URL']?.trim();
  const sqlitePath = process.env['SQLITE_PATH']?.trim() || './data/newsplus_publisher.db';
  const databaseDialect: 'postgres' | 'sqlite' = dbUrl ? 'postgres' : 'sqlite';
  const dbUrlValid = dbUrl ? /^postgres(ql)?:\/\/.+/i.test(dbUrl) : true;
  if (dbUrl && !dbUrlValid) {
    warnings.push('DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.');
  }

  const sessionSecret = process.env['SESSION_SECRET']?.trim();
  const sessionSecretValid = Boolean(sessionSecret && sessionSecret.length >= 32);
  if (isProd && !sessionSecretValid) {
    warnings.push('SESSION_SECRET should be a 32+ character random secret in production so sessions survive restarts.');
  }

  const encKey = process.env['TOKEN_ENCRYPTION_KEY']?.trim();
  const encKeyValid = Boolean(
    encKey && (/^[0-9a-fA-F]{64}$/.test(encKey) || Buffer.from(encKey, 'base64').length === 32),
  );
  if (isProd && !encKeyValid) {
    warnings.push('TOKEN_ENCRYPTION_KEY should be a fixed 32-byte hex (64 chars) or base64 key in production so OAuth tokens remain decryptable across restarts and cron jobs.');
  }

  const newsplusBase = (process.env['NEWSPLUS_API_BASE']?.trim() || 'https://newsplus.ink').replace(/\/+$/, '');
  const newsplusValid = isValidHttpUrl(newsplusBase);
  if (!newsplusValid) {
    warnings.push('NEWSPLUS_API_BASE must be a valid HTTP/HTTPS URL.');
  }

  const adminEmail = process.env['ADMIN_EMAIL']?.trim() || 'reberoedu@gmail.com';
  const adminPasscode = process.env['ADMIN_PASSCODE']?.trim();

  const checks: EnvCheckItem[] = [
    {
      key: 'APP_URL',
      requiredFor: 'OAuth callbacks & origin verification',
      configured: appUrlConfigured,
      valid: !appUrlConfigured || appUrlValid,
      note: appUrlConfigured ? (appUrlValid ? 'Configured' : 'Invalid URL format') : 'Using local runtime fallback',
    },
    {
      key: 'LINKEDIN_CLIENT_ID',
      requiredFor: 'LinkedIn OAuth 2.0 client',
      configured: Boolean(liClientId),
      valid: Boolean(liClientId),
      note: liClientId ? 'Configured' : 'Pending LinkedIn Developer App ID',
    },
    {
      key: 'LINKEDIN_CLIENT_SECRET',
      requiredFor: 'LinkedIn OAuth token exchange',
      configured: Boolean(liClientSecret),
      valid: Boolean(liClientSecret),
      note: liClientSecret ? 'Configured (hidden)' : 'Pending LinkedIn Developer App Secret',
    },
    {
      key: 'LINKEDIN_API_VERSION',
      requiredFor: 'Versioned /rest/posts header',
      configured: true,
      valid: liVersionValid,
      note: liVersionCheck.note,
    },
    {
      key: databaseDialect === 'postgres' ? 'DATABASE_URL' : 'SQLITE_PATH',
      requiredFor: 'Primary persistent datastore',
      configured: true,
      valid: dbUrlValid,
      note: databaseDialect === 'postgres' ? 'PostgreSQL configured' : `SQLite (${sqlitePath})`,
    },
    {
      key: 'SESSION_SECRET',
      requiredFor: 'Cookie & token HMAC signing',
      configured: Boolean(sessionSecret),
      valid: !isProd || sessionSecretValid,
      note: sessionSecret
        ? sessionSecretValid
          ? 'Configured (32+ chars)'
          : 'Configured (short — recommend 32+ chars)'
        : isProd
          ? 'Missing in production (ephemeral fallback)'
          : 'Dev ephemeral fallback active',
    },
    {
      key: 'TOKEN_ENCRYPTION_KEY',
      requiredFor: 'AES-256-GCM OAuth token encryption',
      configured: Boolean(encKey),
      valid: !isProd || encKeyValid,
      note: encKey
        ? encKeyValid
          ? 'Configured (32-byte key)'
          : 'Configured (derived key — recommend 64-char hex)'
        : isProd
          ? 'Missing in production'
          : 'Dev fallback active',
    },
    {
      key: 'GEMINI_API_KEY',
      requiredFor: 'AI Content Studio & article drafting',
      configured: geminiConfigured,
      valid: true,
      note: geminiConfigured ? 'Configured' : 'Unconfigured (manual studio remains available)',
    },
    {
      key: 'NEWSPLUS_API_BASE',
      requiredFor: 'News+ article feed sync',
      configured: true,
      valid: newsplusValid,
      note: newsplusBase,
    },
    {
      key: 'ADMIN_EMAIL / ADMIN_PASSCODE',
      requiredFor: 'Administrator identity & optional boot passcode',
      configured: Boolean(adminEmail),
      valid: true,
      note: adminPasscode ? `${adminEmail} (env passcode active)` : `${adminEmail} (DB claim auth)`,
    },
  ];

  const readyForProduction =
    linkedinConfigured &&
    dbUrlValid &&
    liVersionValid &&
    newsplusValid &&
    (!isProd || (sessionSecretValid && encKeyValid && appUrlValid));

  return {
    readyForProduction,
    nodeVersion: process.version,
    databaseDialect,
    linkedinConfigured,
    geminiConfigured,
    appUrl: appUrlConfigured ? appUrlRaw! : `http://localhost:${process.env['PORT'] || '3000'}`,
    linkedinApiVersion: liVersion,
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
