import crypto from 'node:crypto';
import type { Request } from 'express';
import { getDb } from './db.ts';
import {
  decryptWithKey,
  encryptWithKey,
  getEffectiveAppUrl,
  getEffectiveEncryptionKeyBuffer,
  getEffectiveSessionSecret,
} from './runtimeConfig.ts';

import type { RateLimiterStatsSnapshot } from '../shared/types.ts';

export const MAX_RATE_BUCKETS = 2000;

const globalSec = globalThis as typeof globalThis & {
  __rateBuckets?: Map<string, { count: number; resetAt: number }>;
  __rateStats?: { expiredPruned: number; evictions: number };
};

export function getSessionSecret(): string {
  return getEffectiveSessionSecret();
}

export function encryptSecret(plaintext: string): string {
  return encryptWithKey(plaintext, getEffectiveEncryptionKeyBuffer(), 'v1');
}

export function decryptSecret(ciphertext: string): string {
  return decryptWithKey(ciphertext, getEffectiveEncryptionKeyBuffer(), 'v1');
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
  return getEffectiveAppUrl();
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
  // Allow same-host requests behind reverse proxies and localhost in dev
  try {
    const parsed = new URL(originHeader);
    const reqHost =
      (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ||
      req.headers.host;
    if (reqHost && parsed.host === reqHost) {
      return true;
    }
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

export function pruneRateLimitBuckets(now = Date.now()): void {
  const buckets = (globalSec.__rateBuckets ??= new Map());
  const stats = (globalSec.__rateStats ??= { expiredPruned: 0, evictions: 0 });
  for (const [k, v] of buckets.entries()) {
    if (v.resetAt <= now) {
      buckets.delete(k);
      stats.expiredPruned += 1;
    }
  }
  while (buckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
    stats.evictions += 1;
  }
}

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; retryAfterSec: number } {
  const buckets = (globalSec.__rateBuckets ??= new Map());
  const now = Date.now();
  const current = buckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    if (current) {
      buckets.delete(bucketKey);
    }
    if (buckets.size >= MAX_RATE_BUCKETS) {
      pruneRateLimitBuckets(now);
    }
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
  buckets.delete(bucketKey);
  buckets.set(bucketKey, current);
  return { allowed: true, retryAfterSec: 0 };
}

export function getRateLimiterStats(): RateLimiterStatsSnapshot {
  const buckets = (globalSec.__rateBuckets ??= new Map());
  const stats = (globalSec.__rateStats ??= { expiredPruned: 0, evictions: 0 });
  const now = Date.now();
  for (const [k, v] of buckets.entries()) {
    if (v.resetAt <= now) {
      buckets.delete(k);
      stats.expiredPruned += 1;
    }
  }
  return {
    activeBuckets: buckets.size,
    maxBuckets: MAX_RATE_BUCKETS,
    expiredPruned: stats.expiredPruned,
    evictions: stats.evictions,
  };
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
