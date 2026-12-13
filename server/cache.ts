import type { CacheStatsSnapshot } from '../shared/types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  bytes: number;
}

export const CACHE_KEYS = {
  AUTO_PUBLISH_STATUS: 'auto-publish:status',
  SETTINGS_PUBLIC: 'settings:public',
  DASHBOARD_SUMMARY: 'dashboard:summary',
  SYSTEM_HEALTH: 'system:health',
} as const;

function estimateBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return 256;
  }
}

export class AppCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private hits = 0;
  private misses = 0;
  private expiredRemoved = 0;
  private evictions = 0;
  private lastCleanupAt: string | null = null;

  constructor(options: { maxEntries?: number; defaultTtlMs?: number } = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 200);
    this.defaultTtlMs = Math.max(500, options.defaultTtlMs ?? 20_000);
  }

  get<T>(key: string, nowMs = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      this.expiredRemoved += 1;
      this.misses += 1;
      return undefined;
    }
    // Refresh LRU position by re-inserting at the end of Map iteration order
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = this.defaultTtlMs, nowMs = Date.now()): void {
    const effectiveTtl = Math.max(100, ttlMs);
    const bytes = estimateBytes(value);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.store.set(key, {
      value,
      expiresAt: nowMs + effectiveTtl,
      bytes,
    });
  }

  del(key: string): boolean {
    return this.store.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  pruneExpired(nowMs = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.store.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.expiredRemoved += removed;
    }
    this.lastCleanupAt = new Date(nowMs).toISOString();
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  resetStats(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
    this.expiredRemoved = 0;
    this.evictions = 0;
    this.lastCleanupAt = null;
  }

  getStats(nowMs = Date.now()): CacheStatsSnapshot {
    this.pruneExpired(nowMs);
    let estimatedBytes = 0;
    for (const entry of this.store.values()) {
      estimatedBytes += entry.bytes;
    }
    const totalRequests = this.hits + this.misses;
    const hitRate = totalRequests > 0 ? Math.round((this.hits / totalRequests) * 1000) / 10 : 0;
    return {
      entries: this.store.size,
      maxEntries: this.maxEntries,
      defaultTtlMs: this.defaultTtlMs,
      hits: this.hits,
      misses: this.misses,
      hitRate,
      expiredRemoved: this.expiredRemoved,
      evictions: this.evictions,
      estimatedBytes,
      lastCleanupAt: this.lastCleanupAt,
    };
  }
}

export const appCache = new AppCache({
  maxEntries: 200,
  defaultTtlMs: 20_000,
});
