import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AdminSettingKey, SettingSource } from '../shared/types.ts';

export interface BootstrapConfigData {
  sqlitePath?: string;
  sqlitePathUpdatedAt?: string;
  sqlitePathUpdatedBy?: string;
  wrappedTokenEncryptionKey?: string;
  tokenKeyId?: string;
  tokenKeyMask?: string;
  tokenKeyUpdatedAt?: string;
  tokenKeyUpdatedBy?: string;
}

export interface RuntimeOverrideEntry {
  value: string;
  source: SettingSource;
  updatedAt: string | null;
  updatedBy: string;
}

interface RuntimeConfigState {
  overrides: Partial<Record<AdminSettingKey, RuntimeOverrideEntry>>;
  activeSqlitePath?: string;
  ephemeralSessionSecret?: string;
  ephemeralEncKey?: Buffer;
  ephemeralKek?: Buffer;
  hydrated: boolean;
}

const globalCfg = globalThis as typeof globalThis & {
  __newsplusRuntimeConfig?: RuntimeConfigState;
};

function getState(): RuntimeConfigState {
  if (!globalCfg.__newsplusRuntimeConfig) {
    globalCfg.__newsplusRuntimeConfig = {
      overrides: {},
      hydrated: false,
    };
  }
  return globalCfg.__newsplusRuntimeConfig;
}

export function getBootstrapConfigPath(): string {
  const custom = process.env['BOOTSTRAP_CONFIG_PATH']?.trim();
  if (custom) return path.resolve(process.cwd(), custom);
  return path.resolve(process.cwd(), 'data', '.bootstrap-config.json');
}

export function getKekFilePath(): string {
  return path.join(path.dirname(getBootstrapConfigPath()), '.kek');
}

function ensurePrivateDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

export function getKeyEncryptionKey(): Buffer {
  const envKek = process.env['MASTER_ENCRYPTION_KEY']?.trim();
  if (envKek) {
    return derive32ByteKey(envKek);
  }
  const kekPath = getKekFilePath();
  if (fs.existsSync(kekPath)) {
    const raw = fs.readFileSync(kekPath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    if (raw.length >= 16) {
      return derive32ByteKey(raw);
    }
  }
  const dir = path.dirname(kekPath);
  ensurePrivateDir(dir);
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(kekPath, `${generated.toString('hex')}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(kekPath, 0o600);
  } catch {
    // Ignore chmod error on platforms without POSIX permissions
  }
  return generated;
}

export function derive32ByteKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function isStrongEncryptionKeyFormat(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return true;
  if (Buffer.from(trimmed, 'base64').length === 32 && trimmed.length >= 43) return true;
  return trimmed.length >= 32;
}

export function encryptWithKey(plaintext: string, key: Buffer, prefix = 'v1'): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${prefix}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptWithKey(ciphertext: string, key: Buffer, expectedPrefix = 'v1'): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== expectedPrefix) {
    throw new Error('Invalid encrypted secret format');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

export function readBootstrapConfig(): BootstrapConfigData {
  const cfgPath = getBootstrapConfigPath();
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as BootstrapConfigData;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeBootstrapConfig(data: BootstrapConfigData): void {
  const cfgPath = getBootstrapConfigPath();
  const dir = path.dirname(cfgPath);
  ensurePrivateDir(dir);
  const tmpPath = `${cfgPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, cfgPath);
  try {
    fs.chmodSync(cfgPath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX permissions
  }
}

export function maskSecretValue(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

export function computeKeyFingerprint(keyBuf: Buffer): string {
  return crypto.createHash('sha256').update(keyBuf).digest('hex').slice(0, 12);
}

export function isEnvPlaceholder(val: string | undefined, placeholders: string[] = []): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || placeholders.includes(trimmed);
}

export function setRuntimeOverride(
  key: AdminSettingKey,
  entry: RuntimeOverrideEntry | undefined,
): void {
  const state = getState();
  if (!entry) {
    delete state.overrides[key];
  } else {
    state.overrides[key] = entry;
  }
}

export function getRuntimeOverride(key: AdminSettingKey): RuntimeOverrideEntry | undefined {
  return getState().overrides[key];
}

export function clearAllRuntimeOverrides(): void {
  const state = getState();
  state.overrides = {};
  state.hydrated = false;
  state.activeSqlitePath = undefined;
  state.ephemeralEncKey = undefined;
  state.ephemeralSessionSecret = undefined;
}

export function markRuntimeCacheHydrated(value: boolean): void {
  getState().hydrated = value;
}

export function isRuntimeCacheHydrated(): boolean {
  return getState().hydrated;
}

export function setActiveSqlitePath(resolvedPath: string | undefined): void {
  getState().activeSqlitePath = resolvedPath;
}

export function getActiveSqlitePath(): string | undefined {
  return getState().activeSqlitePath;
}

export function getConfiguredSqlitePath(): {
  value: string;
  source: SettingSource;
  updatedAt: string | null;
  updatedBy: string;
} {
  const bootstrap = readBootstrapConfig();
  if (bootstrap.sqlitePath && bootstrap.sqlitePath.trim()) {
    return {
      value: bootstrap.sqlitePath.trim(),
      source: 'admin',
      updatedAt: bootstrap.sqlitePathUpdatedAt ?? null,
      updatedBy: bootstrap.sqlitePathUpdatedBy ?? '',
    };
  }
  const envVal = process.env['SQLITE_PATH']?.trim();
  if (envVal) {
    return { value: envVal, source: 'env', updatedAt: null, updatedBy: '' };
  }
  return {
    value: './data/newsplus_publisher.db',
    source: 'default',
    updatedAt: null,
    updatedBy: '',
  };
}

export function resolveSettingValue(
  key: AdminSettingKey,
  placeholders: string[] = [],
  defaultValue = '',
): { value: string; source: SettingSource; updatedAt: string | null; updatedBy: string } {
  if (key === 'SQLITE_PATH') {
    return getConfiguredSqlitePath();
  }
  if (key === 'TOKEN_ENCRYPTION_KEY') {
    const bootstrap = readBootstrapConfig();
    if (bootstrap.wrappedTokenEncryptionKey) {
      const kek = getKeyEncryptionKey();
      const plain = decryptWithKey(bootstrap.wrappedTokenEncryptionKey, kek, 'kek1');
      return {
        value: plain,
        source: 'admin',
        updatedAt: bootstrap.tokenKeyUpdatedAt ?? null,
        updatedBy: bootstrap.tokenKeyUpdatedBy ?? '',
      };
    }
    const envRaw = process.env['TOKEN_ENCRYPTION_KEY']?.trim();
    if (envRaw) {
      return { value: envRaw, source: 'env', updatedAt: null, updatedBy: '' };
    }
    return { value: '', source: 'default', updatedAt: null, updatedBy: '' };
  }

  const override = getRuntimeOverride(key);
  if (override && override.value) {
    return override;
  }

  const envRaw = process.env[key]?.trim();
  if (!isEnvPlaceholder(envRaw, placeholders)) {
    return { value: envRaw!, source: 'env', updatedAt: null, updatedBy: '' };
  }
  return {
    value: defaultValue,
    source: defaultValue ? 'default' : 'unset',
    updatedAt: null,
    updatedBy: '',
  };
}

export function getEffectiveAppUrl(): string {
  const res = resolveSettingValue('APP_URL', ['MY_APP_URL']);
  if (res.value) {
    return res.value.replace(/\/+$/, '');
  }
  return `http://localhost:${process.env['PORT'] || '3000'}`;
}

export function getEffectiveLinkedInCredentials(): { clientId: string; clientSecret: string } {
  return {
    clientId: resolveSettingValue('LINKEDIN_CLIENT_ID').value,
    clientSecret: resolveSettingValue('LINKEDIN_CLIENT_SECRET').value,
  };
}

export function getEffectiveLinkedInApiVersionRaw(): string {
  return resolveSettingValue('LINKEDIN_API_VERSION', [], '202611').value;
}

export function getEffectiveMetaCredentials(): {
  appId: string;
  appSecret: string;
  graphVersion: string;
} {
  const rawVer = resolveSettingValue('META_GRAPH_API_VERSION', [], 'v22.0').value || 'v22.0';
  const normalizedVer = rawVer.startsWith('v') ? rawVer : `v${rawVer}`;
  return {
    appId: resolveSettingValue('FACEBOOK_APP_ID').value,
    appSecret: resolveSettingValue('FACEBOOK_APP_SECRET').value,
    graphVersion: normalizedVer,
  };
}

export function getEffectiveGoogleCredentials(): {
  clientId: string;
  clientSecret: string;
} {
  return {
    clientId: resolveSettingValue('GOOGLE_CLIENT_ID').value,
    clientSecret: resolveSettingValue('GOOGLE_CLIENT_SECRET').value,
  };
}

export function getEffectiveTikTokCredentials(): {
  clientKey: string;
  clientSecret: string;
} {
  return {
    clientKey: resolveSettingValue('TIKTOK_CLIENT_KEY').value,
    clientSecret: resolveSettingValue('TIKTOK_CLIENT_SECRET').value,
  };
}

export function isYouTubeAppAudited(): boolean {
  const val = resolveSettingValue('YOUTUBE_APP_AUDITED', [], 'false').value.toLowerCase();
  return val === 'true' || val === '1' || val === 'yes';
}

export function isTikTokAppAudited(): boolean {
  const val = resolveSettingValue('TIKTOK_APP_AUDITED', [], 'false').value.toLowerCase();
  return val === 'true' || val === '1' || val === 'yes';
}

export function getEffectiveSessionSecret(): string {
  const res = resolveSettingValue('SESSION_SECRET');
  if (res.value && res.value.length >= 16) return res.value;
  const state = getState();
  if (!state.ephemeralSessionSecret) {
    state.ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return state.ephemeralSessionSecret;
}

export function getEffectiveEncryptionKeyBuffer(): Buffer {
  const res = resolveSettingValue('TOKEN_ENCRYPTION_KEY');
  if (res.value) {
    return derive32ByteKey(res.value);
  }
  const state = getState();
  if (!state.ephemeralEncKey) {
    state.ephemeralEncKey = crypto.scryptSync(
      getEffectiveSessionSecret(),
      'newsplus-social-publisher-token-salt',
      32,
    );
  }
  return state.ephemeralEncKey;
}

export function getEffectiveGeminiApiKey(): string {
  return resolveSettingValue('GEMINI_API_KEY', ['MY_GEMINI_API_KEY']).value;
}

export function getEffectiveNewsPlusBaseUrl(): string {
  const val = resolveSettingValue('NEWSPLUS_API_BASE', [], 'https://newsplus.ink').value;
  return (val || 'https://newsplus.ink').replace(/\/+$/, '');
}

export function getEffectiveAdminEmail(): string {
  return resolveSettingValue('ADMIN_EMAIL', [], 'reberoedu@gmail.com').value.toLowerCase();
}

export function getEffectiveAdminPasscodeStatus(): {
  source: SettingSource;
  hash?: string;
  envPlain?: string;
  updatedAt: string | null;
  updatedBy: string;
} {
  const override = getRuntimeOverride('ADMIN_PASSCODE');
  if (override && override.value) {
    return {
      source: 'admin',
      hash: override.value,
      updatedAt: override.updatedAt,
      updatedBy: override.updatedBy,
    };
  }
  const envPlain = process.env['ADMIN_PASSCODE']?.trim();
  if (envPlain) {
    return { source: 'env', envPlain, updatedAt: null, updatedBy: '' };
  }
  return { source: 'unset', updatedAt: null, updatedBy: '' };
}

export function wrapTokenEncryptionKeyWithKek(
  plainKeyRaw: string,
  actorEmail: string,
): BootstrapConfigData {
  const kek = getKeyEncryptionKey();
  const keyBuf = derive32ByteKey(plainKeyRaw);
  const existing = readBootstrapConfig();
  const updated: BootstrapConfigData = {
    ...existing,
    wrappedTokenEncryptionKey: encryptWithKey(plainKeyRaw, kek, 'kek1'),
    tokenKeyId: computeKeyFingerprint(keyBuf),
    tokenKeyMask: maskSecretValue(plainKeyRaw),
    tokenKeyUpdatedAt: new Date().toISOString(),
    tokenKeyUpdatedBy: actorEmail,
  };
  writeBootstrapConfig(updated);
  return updated;
}

export function stageSqlitePathInBootstrap(
  targetPath: string,
  actorEmail: string,
): BootstrapConfigData {
  const existing = readBootstrapConfig();
  const updated: BootstrapConfigData = {
    ...existing,
    sqlitePath: targetPath,
    sqlitePathUpdatedAt: new Date().toISOString(),
    sqlitePathUpdatedBy: actorEmail,
  };
  writeBootstrapConfig(updated);
  return updated;
}

export function clearStagedSqlitePathInBootstrap(): BootstrapConfigData {
  const existing = readBootstrapConfig();
  const updated: BootstrapConfigData = { ...existing };
  delete updated.sqlitePath;
  delete updated.sqlitePathUpdatedAt;
  delete updated.sqlitePathUpdatedBy;
  writeBootstrapConfig(updated);
  return updated;
}
