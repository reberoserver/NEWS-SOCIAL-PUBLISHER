import crypto from 'node:crypto';
import type { Request } from 'express';
import { getDb } from './db.ts';

const globalSec = globalThis as typeof globalThis & {
  __ephemeralSessionSecret?: string;
  __ephemeralEncKey?: Buffer;
  __rateBuckets?: Map<string, { count: number; resetAt: number }>;
};

export function getSessionSecret(): string {
  const configured = process.env['SESSION_SECRET']?.trim();
  if (configured && configured.length >= 16) return configured;
  if (!globalSec.__ephemeralSessionSecret) {
    globalSec.__ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalSec.__ephemeralSessionSecret;
}

function getEncryptionKey(): Buffer {
  const raw = process.env['TOKEN_ENCRYPTION_KEY']?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === 32) return b64;
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  if (!globalSec.__ephemeralEncKey) {
    globalSec.__ephemeralEncKey = crypto.scryptSync(
      getSessionSecret(),
      'newsplus-social-publisher-token-salt',
      32,
    );
  }
  return globalSec.__ephemeralEncKey;
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted token format');
  }
  const key = getEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  const expected = Buffer.from(hexHash, 'hex');
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

export function hashToken(token: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(token, 'utf8').digest('hex');
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL']?.trim();
  if (raw && raw !== 'MY_APP_URL') {
    return raw.replace(/\/+$/, '');
  }
  return `http://localhost:${process.env['PORT'] || '3000'}`;
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    // Allow non-browser server-to-server or same-origin calls only when Sec-Fetch-Site is same-origin
    const secFetchSite = req.headers['sec-fetch-site'];
    return secFetchSite === 'same-origin';
  }
  if (originHeader === getExpectedOrigin()) return true;
  // Allow localhost in local/dev verification when APP_URL is unset or localhost
  try {
    const parsed = new URL(originHeader);
    if (
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      process.env['NODE_ENV'] !== 'production'
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; retryAfterSec: number } {
  const buckets = (globalSec.__rateBuckets ??= new Map());
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }
  const current = buckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (current.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function isPrivateOrLoopbackIp(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (/^10\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function validateExternalHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are allowed');
  }
  if (isPrivateOrLoopbackIp(parsed.hostname)) {
    throw new Error('Private or loopback addresses are blocked');
  }
  return parsed;
}

export function sanitizeSafeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL must be a valid http:// or https:// address.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are permitted.');
  }
  return parsed.toString();
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export async function recordAuditLog(entry: {
  actorId?: string;
  actorEmail?: string;
  action: string;
  resourceType?: string;
  resourceId?: string;
  details?: string;
  ipAddress?: string;
}): Promise<void> {
  try {
    const db = await getDb();
    await db.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        entry.actorId ?? '',
        entry.actorEmail ?? '',
        entry.action,
        entry.resourceType ?? '',
        entry.resourceId ?? '',
        entry.details ?? '',
        entry.ipAddress ?? '',
      ],
    );
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}
