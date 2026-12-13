import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server.ts';
import {
  generateMultiPlatformArticleDrafts,
  generatePlatformDraftFromArticle,
  transformPostContent,
} from './ai.ts';
import { AppCache, CACHE_KEYS, appCache } from './cache.ts';
import { closeDb, getDb } from './db.ts';
import {
  areStoriesSubstantiallySimilar,
  isArticleDuplicateInCooldown,
  isDevelopingStoryUpdate,
} from './editorial.ts';
import {
  RestoreConflictError,
  getHousekeepingConfig,
  getSystemHealthReport,
  listArchivedPosts,
  pauseHousekeeping,
  restoreArchivedPost,
  resumeHousekeeping,
  runDailyHousekeepingIfDue,
  runHousekeepingNow,
  updateHousekeepingConfig,
} from './housekeeping.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { cleanupUnusedUploads, getUploadsDir } from './publisher.ts';
import { acquireWorkerLock, releaseWorkerLock } from './scheduler.ts';
import {
  MAX_RATE_BUCKETS,
  checkRateLimit,
  decryptSecret,
  encryptSecret,
  getRateLimiterStats,
  hashPassword,
} from './security.ts';
import { hydrateRuntimeConfigCache, resetRuntimeConfigForTesting } from './settingsStore.ts';

let tempDir = '';
let tempDbPath = '';
let tempBootstrapPath = '';
let originalSqlitePath: string | undefined;
let originalDbUrl: string | undefined;
let originalTokenKey: string | undefined;
let originalSessionSecret: string | undefined;
let originalBootstrapPath: string | undefined;
let originalNoAutostart: string | undefined;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalDbUrl = process.env['DATABASE_URL'];
  originalTokenKey = process.env['TOKEN_ENCRYPTION_KEY'];
  originalSessionSecret = process.env['SESSION_SECRET'];
  originalBootstrapPath = process.env['BOOTSTRAP_CONFIG_PATH'];
  originalNoAutostart = process.env['NEWSPLUS_NO_AUTOSTART'];
  originalFetch = globalThis.fetch;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-phase2-test-'));
  tempDbPath = path.join(tempDir, 'phase2.db');
  tempBootstrapPath = path.join(tempDir, '.bootstrap-config.json');

  delete process.env['DATABASE_URL'];
  process.env['NEWSPLUS_NO_AUTOSTART'] = '1';
  process.env['BOOTSTRAP_CONFIG_PATH'] = tempBootstrapPath;
  process.env['SQLITE_PATH'] = tempDbPath;
  process.env['SESSION_SECRET'] = 'phase2-test-session-secret-with-32-chars-minimum';
  process.env['TOKEN_ENCRYPTION_KEY'] =
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

  await closeDb();
  resetRuntimeConfigForTesting();
  const db = await getDb();
  await hydrateRuntimeConfigCache();
  await db.run(`UPDATE app_settings SET value = 'false' WHERE key = 'auto_fetch_newsplus'`);
  appCache.resetStats();
});

after(async () => {
  globalThis.fetch = originalFetch;
  await closeDb();
  resetRuntimeConfigForTesting();
  if (originalSqlitePath !== undefined) process.env['SQLITE_PATH'] = originalSqlitePath;
  else delete process.env['SQLITE_PATH'];
  if (originalDbUrl !== undefined) process.env['DATABASE_URL'] = originalDbUrl;
  else delete process.env['DATABASE_URL'];
  if (originalTokenKey !== undefined) process.env['TOKEN_ENCRYPTION_KEY'] = originalTokenKey;
  else delete process.env['TOKEN_ENCRYPTION_KEY'];
  if (originalSessionSecret !== undefined) process.env['SESSION_SECRET'] = originalSessionSecret;
  else delete process.env['SESSION_SECRET'];
  if (originalBootstrapPath !== undefined) process.env['BOOTSTRAP_CONFIG_PATH'] = originalBootstrapPath;
  else delete process.env['BOOTSTRAP_CONFIG_PATH'];
  if (originalNoAutostart !== undefined) process.env['NEWSPLUS_NO_AUTOSTART'] = originalNoAutostart;
  else delete process.env['NEWSPLUS_NO_AUTOSTART'];
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore temp dir cleanup errors
  }
});

test('Gemini AI is completely removed from package.json, env, runtime code, and drafting works deterministically offline', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const removedPkg = ['@google', 'genai'].join('/');
  assert.equal(Boolean(pkg.dependencies?.[removedPkg]), false);
  assert.equal(Boolean(pkg.devDependencies?.[removedPkg]), false);

  const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
  const removedEnvKey = ['GEMINI', 'API', 'KEY'].join('_');
  assert.equal(envExample.includes(removedEnvKey), false);

  // Verify no active runtime files import the removed SDK or use GoogleGenAI
  const runtimeFiles = [
    'server.ts',
    'server/ai.ts',
    'server/config.ts',
    'server/runtimeConfig.ts',
    'server/settingsStore.ts',
    'server/newsplus.ts',
    'server/worker.ts',
    'server/housekeeping.ts',
  ];
  for (const rel of runtimeFiles) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.equal(src.includes(removedPkg), false, `${rel} must not import removed AI SDK`);
    assert.equal(src.includes('GoogleGenAI'), false, `${rel} must not reference GoogleGenAI`);
    assert.equal(src.includes(removedEnvKey), false, `${rel} must not reference removed env key`);
  }

  // Ensure deterministic drafting & rewriting never call globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('External HTTP call must never be made during deterministic editorial drafting');
  }) as typeof fetch;

  try {
    const drafts = await generateMultiPlatformArticleDrafts({
      platforms: ['linkedin', 'facebook'],
      title: 'Kigali Innovation Hub Announces Fintech Expansion Across East Africa',
      summary:
        'Rwanda tech founders in Kigali secured regional investment to expand mobile payments and SME lending infrastructure.',
      articleUrl: 'https://newsplus.ink/articles/kigali-fintech',
      category: 'Business',
      region: 'Rwanda',
      publisherName: 'NewsPlus Rwanda',
      tone: 'executive',
    });

    assert.ok(drafts.linkedin.content.includes('Kigali Innovation Hub'));
    assert.ok(drafts.linkedin.hashtags.length >= 2);
    assert.ok(drafts.facebook.content.includes('Kigali Innovation Hub'));

    const rewritten = await transformPostContent({
      content: 'Kigali Innovation Hub secured new funding for cross-border payments across East Africa.',
      mode: 'rewrite',
      platform: 'linkedin',
      tone: 'executive',
    });
    assert.ok(rewritten.content.length > 20);
    assert.ok(rewritten.hashtags.length >= 1);

    const db = await getDb();
    const articleId = crypto.randomUUID();
    const userRow = await db.get<{ id: string }>(`SELECT id FROM users LIMIT 1`);
    const actorId = userRow?.id || crypto.randomUUID();
    await db.run(
      `INSERT INTO news_articles (
         id, external_id, title, article_url, original_url, summary, category, region, publisher_name,
         editorial_category, is_rwanda, published_at, fetched_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'Business', 'Rwanda', 'NewsPlus', 'business_tech', ?, ?, ?)`,
      [
        articleId,
        `ext-${articleId}`,
        'Bank of Kigali Reports Strong Digital Lending Growth',
        'https://newsplus.ink/articles/bk-digital-growth',
        'https://newtimes.co.rw/bk-digital-growth',
        'Rwanda financial institutions continue expanding digital banking access for SMEs across Kigali.',
        1,
        new Date().toISOString(),
        new Date().toISOString(),
      ],
    );

    const created = await createDraftFromNewsArticle({
      articleId,
      actorId,
      actorEmail: 'editor@newsplus.ink',
      useAi: true,
      tone: 'executive',
      platform: 'linkedin',
    });
    const postRow = await db.get<{ ai_generated: number; content: string }>(
      `SELECT ai_generated, content FROM posts WHERE id = ?`,
      [created.postId],
    );
    assert.equal(postRow?.ai_generated, 0);
    assert.ok((postRow?.content || '').length > 30);
    await db.run('DELETE FROM posts WHERE id = ?', [created.postId]);
    await db.run('DELETE FROM news_articles WHERE id = ?', [articleId]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content similarity deduplication detects overlapping summaries while allowing developing story updates', () => {
  const existing = {
    title: 'APR FC Signs New Forward Ahead of Regional Cup',
    summary:
      'Rwanda league champions APR FC completed the transfer of a striker in Kigali to bolster their CAF Champions League campaign.',
  };

  // Reworded headline (>40% token overlap) + nearly identical summary -> treated as duplicate
  const paraphrased = {
    title: 'APR FC Complete Striker Signing Ahead of Regional Cup',
    summary:
      'Rwanda league champions APR FC completed the transfer of a striker in Kigali ahead of their CAF Champions League campaign.',
  };
  assert.equal(areStoriesSubstantiallySimilar(paraphrased, existing), true);

  // Developing story update -> substantial new details -> allowed
  const developingUpdate = {
    title: 'Update: APR FC Signs New Forward Ahead of Regional Cup',
    summary:
      'Club medical tests concluded Friday afternoon at Amahoro Stadium alongside jersey unveiling, contract duration details, and coach press conference remarks.',
  };
  assert.equal(
    isDevelopingStoryUpdate(
      developingUpdate.title,
      developingUpdate.summary,
      existing.title,
      existing.summary,
    ),
    true,
  );
  assert.equal(areStoriesSubstantiallySimilar(developingUpdate, existing), false);

  assert.equal(
    isArticleDuplicateInCooldown(
      {
        id: 'cand-1',
        external_id: 'ext-cand-1',
        title: paraphrased.title,
        summary: paraphrased.summary,
        article_url: 'https://newsplus.ink/story-b',
        image_url: '',
        category: 'Sports',
        region: 'Rwanda',
        publisher_name: 'NewsPlus',
      },
      [
        {
          article_id: null,
          account_id: null,
          article_url: 'https://newsplus.ink/story-a',
          article_title: existing.title,
          title: existing.title,
          article_summary: existing.summary,
        },
      ],
      new Set(),
      [],
    ),
    true,
  );
});

test('AppCache enforces maxEntries LRU eviction, TTL expiration, prefix invalidation, and telemetry', () => {
  const cache = new AppCache({ maxEntries: 10, defaultTtlMs: 5_000 });
  const t0 = 1_700_000_000_000;

  for (let i = 0; i < 12; i += 1) {
    cache.set(`key:${i}`, { idx: i }, 5_000, t0);
  }
  let stats = cache.getStats(t0);
  assert.equal(stats.entries, 10);
  assert.equal(stats.evictions, 2);
  assert.ok(stats.estimatedBytes > 0);

  // Oldest keys 0 and 1 were evicted
  assert.equal(cache.get('key:0', t0), undefined);
  assert.equal(cache.get('key:1', t0), undefined);
  assert.deepEqual(cache.get('key:11', t0), { idx: 11 });

  stats = cache.getStats(t0);
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 2);

  // Prefix invalidation
  const removed = cache.invalidatePrefix('key:1');
  assert.equal(removed, 2); // key:10 and key:11

  // TTL expiry
  assert.equal(cache.get('key:2', t0 + 6_000), undefined);
  stats = cache.getStats(t0 + 6_000);
  assert.equal(stats.entries, 0);
  assert.ok(stats.expiredRemoved >= 7);
});

test('rate limiter bounds bucket map to MAX_RATE_BUCKETS without unbounded memory growth', () => {
  const prefix = `phase2-bound-${Date.now()}-`;
  for (let i = 0; i < MAX_RATE_BUCKETS + 150; i += 1) {
    const res = checkRateLimit(`${prefix}${i}`, 10, 60_000);
    assert.equal(res.allowed, true);
  }
  const stats = getRateLimiterStats();
  assert.equal(stats.maxBuckets, MAX_RATE_BUCKETS);
  assert.ok(stats.activeBuckets <= MAX_RATE_BUCKETS);
  assert.ok(stats.evictions >= 150);
});

test('daily housekeeping respects Africa/Kigali schedule, concurrency lock, pause state, retention rules, and never touches protected records', async () => {
  const db = await getDb();
  let user = await db.get<{ id: string; email: string }>(`SELECT id, email FROM users LIMIT 1`);
  if (!user) {
    const uid = crypto.randomUUID();
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active, created_at)
       VALUES (?, 'hk-admin@newsplus.ink', 'HK Admin', 'admin', ?, 1, ?)`,
      [uid, await hashPassword('HkAdmin#2026'), new Date().toISOString()],
    );
    user = { id: uid, email: 'hk-admin@newsplus.ink' };
  }
  assert.ok(user);

  // Reset housekeeping config cleanly to 03:00 Africa/Kigali
  await updateHousekeepingConfig(
    {
      enabled: true,
      paused: false,
      runHourKigali: 3,
      runMinuteKigali: 0,
      draftRetentionDays: 14,
      failedRetentionDays: 30,
      articleRetentionDays: 21,
      targetActiveDrafts: 10,
      cleanUnusedUploads: true,
      vacuumEnabled: false,
    },
    { id: user.id, email: user.email },
  );
  await db.run(`UPDATE housekeeping_config SET last_run_date = '' WHERE id = 'default'`);

  // 00:59 UTC == 02:59 Africa/Kigali -> before 03:00 window, must skip
  const beforeWindow = await runDailyHousekeepingIfDue({
    now: new Date('2026-06-15T00:59:00.000Z'),
  });
  assert.equal(beforeWindow.executed, false);
  assert.match(beforeWindow.skippedReason || '', /not reached/i);

  // Seed protected records + archivable records
  const accId = crypto.randomUUID();
  const encAccess = encryptSecret('protected-linkedin-token-xyz');
  await db.run(
    `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, status, connected_by)
     VALUES (?, 'linkedin', 'personal', ?, 'Protected LI Account', ?, 'connected', ?)`,
    [accId, `hk-sub-${accId}`, encAccess, user.id],
  );

  const staleArticleId = crypto.randomUUID();
  const keptArticleId = crypto.randomUUID();
  const oldIso = '2026-04-01T10:00:00.000Z';
  const freshIso = '2026-06-14T10:00:00.000Z';

  await db.run(
    `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, published_at, fetched_at)
     VALUES (?, ?, 'Very Old Unreferenced Article', 'https://newsplus.ink/old-art', 'https://newsplus.ink/old-art', 'Old summary', ?, ?)`,
    [staleArticleId, `ext-${staleArticleId}`, oldIso, oldIso],
  );
  await db.run(
    `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, published_at, fetched_at)
     VALUES (?, ?, 'Active Linked Article', 'https://newsplus.ink/kept-art', 'https://newsplus.ink/kept-art', 'Active summary', ?, ?)`,
    [keptArticleId, `ext-${keptArticleId}`, oldIso, oldIso],
  );

  // Protected posts (published, scheduled, approved) + linked history + expired session
  const publishedPostId = crypto.randomUUID();
  const scheduledPostId = crypto.randomUUID();
  const approvedPostId = crypto.randomUUID();
  const staleDraftId = crypto.randomUUID();
  const staleFailedId = crypto.randomUUID();
  const dupDraftId = crypto.randomUUID();
  const lowCapDraftId = crypto.randomUUID();
  const rwandaKeepDraftId1 = crypto.randomUUID();
  const rwandaKeepDraftId2 = crypto.randomUUID();
  const sportsKeepDraftId3 = crypto.randomUUID();

  const insertPost = async (opts: {
    id: string;
    title: string;
    status: string;
    articleId?: string | null;
    editorialCategory?: string;
    isRwanda?: number;
    updatedAt: string;
    scheduledAt?: string | null;
    publishedAt?: string | null;
  }) => {
    await db.run(
      `INSERT INTO posts (
         id, title, content, platform, account_id, status, scheduled_at, published_at,
         article_id, article_title, article_url, editorial_category, is_rwanda,
         idempotency_key, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, 'linkedin', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        opts.id,
        opts.title,
        `${opts.title} content`,
        accId,
        opts.status,
        opts.scheduledAt ?? null,
        opts.publishedAt ?? null,
        opts.articleId ?? null,
        opts.title,
        opts.articleId ? `https://newsplus.ink/${opts.articleId}` : '',
        opts.editorialCategory ?? 'other',
        opts.isRwanda ?? 0,
        `idem-${opts.id}`,
        user.id,
        opts.updatedAt,
        opts.updatedAt,
      ],
    );
  };

  const conflictArticleId = crypto.randomUUID();
  await db.run(
    `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, published_at, fetched_at)
     VALUES (?, ?, 'Conflict Restore Article', 'https://newsplus.ink/conflict-art', 'https://newsplus.ink/conflict-art', 'Conflict summary', ?, ?)`,
    [conflictArticleId, `ext-${conflictArticleId}`, oldIso, oldIso],
  );

  await insertPost({
    id: publishedPostId,
    title: 'Published Protected Story',
    status: 'published',
    articleId: keptArticleId,
    updatedAt: oldIso,
    publishedAt: oldIso,
  });
  await insertPost({
    id: scheduledPostId,
    title: 'Scheduled Protected Story',
    status: 'scheduled',
    updatedAt: freshIso,
    scheduledAt: '2026-06-15T12:00:00.000Z',
  });
  await insertPost({
    id: approvedPostId,
    title: 'Approved Protected Story',
    status: 'approved',
    updatedAt: oldIso,
  });
  // Aged draft linked to conflictArticleId; after archival we insert an active post for conflictArticleId to verify 409 conflict protection
  await insertPost({
    id: dupDraftId,
    title: 'Conflict Restore Draft',
    status: 'draft',
    articleId: conflictArticleId,
    updatedAt: oldIso,
  });
  await insertPost({
    id: staleDraftId,
    title: 'Aged Unapproved Draft',
    status: 'pending_approval',
    updatedAt: oldIso,
  });
  await insertPost({
    id: staleFailedId,
    title: 'Aged Failed Draft',
    status: 'failed',
    updatedAt: oldIso,
  });
  // 4 fresh unapproved drafts against targetActiveDrafts=3 -> lowest priority ('other') archived
  await insertPost({
    id: lowCapDraftId,
    title: 'Low Priority Global Other Draft',
    status: 'draft',
    editorialCategory: 'other',
    isRwanda: 0,
    updatedAt: '2026-06-14T08:00:00.000Z',
  });
  await insertPost({
    id: rwandaKeepDraftId1,
    title: 'Kigali Priority Draft 1',
    status: 'draft',
    editorialCategory: 'sports',
    isRwanda: 1,
    updatedAt: freshIso,
  });
  await insertPost({
    id: rwandaKeepDraftId2,
    title: 'Kigali Priority Draft 2',
    status: 'draft',
    editorialCategory: 'politics',
    isRwanda: 1,
    updatedAt: freshIso,
  });
  await insertPost({
    id: sportsKeepDraftId3,
    title: 'Sports Priority Draft 3',
    status: 'draft',
    editorialCategory: 'sports',
    isRwanda: 0,
    updatedAt: freshIso,
  });
  for (let i = 0; i < 8; i += 1) {
    await insertPost({
      id: crypto.randomUUID(),
      title: `Fresh Priority Filler Draft ${i}`,
      status: 'draft',
      editorialCategory: 'business_tech',
      isRwanda: 0,
      updatedAt: freshIso,
    });
  }

  const histId = crypto.randomUUID();
  await db.run(
    `INSERT INTO publishing_history (id, post_id, account_id, platform, account_name, post_content, status, published_at, created_at)
     VALUES (?, ?, ?, 'linkedin', 'Protected LI Account', 'Published Protected Story content', 'published', ?, ?)`,
    [histId, publishedPostId, accId, oldIso, oldIso],
  );

  const expiredSessId = crypto.randomUUID();
  const expiredStateId = crypto.randomUUID();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    [expiredSessId, user.id, `hash-${expiredSessId}`, oldIso, oldIso],
  );
  await db.run(
    `INSERT INTO oauth_states (state_hash, nonce_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [`st-${expiredStateId}`, `nonce-${expiredStateId}`, user.id, oldIso, oldIso],
  );

  // Upload cleanup preservation check: archived post upload & news_articles.image_url MUST be kept; orphan MUST be deleted
  const uploadsDir = getUploadsDir();
  const orphanFile = `hk-orphan-${Date.now()}.jpg`;
  const archivedRefFile = `hk-archived-${Date.now()}.jpg`;
  const articleRefFile = `hk-article-${Date.now()}.jpg`;
  fs.writeFileSync(path.join(uploadsDir, orphanFile), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  fs.writeFileSync(path.join(uploadsDir, archivedRefFile), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  fs.writeFileSync(path.join(uploadsDir, articleRefFile), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  const pastMtime = new Date(Date.now() - 48 * 60 * 60 * 1000);
  fs.utimesSync(path.join(uploadsDir, orphanFile), pastMtime, pastMtime);
  fs.utimesSync(path.join(uploadsDir, archivedRefFile), pastMtime, pastMtime);
  fs.utimesSync(path.join(uploadsDir, articleRefFile), pastMtime, pastMtime);

  await db.run(`UPDATE posts SET article_image_url = ? WHERE id = ?`, [
    `/api/uploads/${archivedRefFile}`,
    staleDraftId,
  ]);
  await db.run(`UPDATE news_articles SET image_url = ? WHERE id = ?`, [
    `/api/uploads/${articleRefFile}`,
    keptArticleId,
  ]);

  // Verify lock contention skips cleanly
  assert.equal(await acquireWorkerLock(db, 'daily_housekeeping', 'other-worker', 60_000), true);
  const lockedAttempt = await runHousekeepingNow({
    now: new Date('2026-06-15T01:05:00.000Z'),
    triggerType: 'scheduled',
  });
  assert.equal(lockedAttempt.executed, false);
  assert.match(lockedAttempt.skippedReason || '', /lock/i);
  await releaseWorkerLock(db, 'daily_housekeeping', 'other-worker');

  // 01:05 UTC == 03:05 Africa/Kigali -> runs scheduled housekeeping
  const runRes = await runDailyHousekeepingIfDue({
    now: new Date('2026-06-15T01:05:00.000Z'),
  });
  assert.equal(runRes.executed, true);
  assert.ok(runRes.run);
  assert.ok(runRes.run.expiredSessionsDeleted >= 1);
  assert.ok(runRes.run.expiredOauthStatesDeleted >= 1);
  assert.ok(runRes.run.draftsArchived >= 3);
  assert.ok(runRes.run.failedDraftsArchived >= 1);
  assert.ok(runRes.run.articlesArchived >= 1);
  assert.ok(runRes.run.uploadsDeleted >= 1);
  assert.ok(runRes.run.bytesReclaimed > 0);

  // Calling again on same Kigali day skips
  const secondToday = await runDailyHousekeepingIfDue({
    now: new Date('2026-06-15T08:00:00.000Z'),
  });
  assert.equal(secondToday.executed, false);
  assert.match(secondToday.skippedReason || '', /already executed today/i);

  // Protected records remain untouched
  for (const pid of [publishedPostId, scheduledPostId, approvedPostId]) {
    const row = await db.get<{ status: string; archived_at: string | null }>(
      `SELECT status, archived_at FROM posts WHERE id = ?`,
      [pid],
    );
    assert.ok(row);
    assert.equal(row.archived_at, null);
  }
  const keptRwanda = await db.get<{ archived_at: string | null }>(
    `SELECT archived_at FROM posts WHERE id = ?`,
    [rwandaKeepDraftId1],
  );
  assert.equal(keptRwanda?.archived_at, null);

  const histStillExists = await db.get<{ id: string }>(`SELECT id FROM publishing_history WHERE id = ?`, [histId]);
  assert.ok(histStillExists);
  const accStillExists = await db.get<{ encrypted_access_token: string }>(
    `SELECT encrypted_access_token FROM social_accounts WHERE id = ?`,
    [accId],
  );
  assert.equal(decryptSecret(accStillExists!.encrypted_access_token), 'protected-linkedin-token-xyz');

  // Verify upload safety
  assert.equal(fs.existsSync(path.join(uploadsDir, orphanFile)), false);
  assert.equal(fs.existsSync(path.join(uploadsDir, archivedRefFile)), true);
  assert.equal(fs.existsSync(path.join(uploadsDir, articleRefFile)), true);

  // Verify archive browser & restore + 409 conflict protection
  const archivedList = await listArchivedPosts({ limit: 50, offset: 0 });
  const archivedIds = new Set(archivedList.posts.map((p) => p.id));
  assert.equal(archivedIds.has(staleDraftId), true);
  assert.equal(archivedIds.has(staleFailedId), true);
  assert.equal(archivedIds.has(dupDraftId), true);
  assert.equal(archivedIds.has(lowCapDraftId), true);

  // Insert an active post for conflictArticleId + accId, then attempt restore of archived dupDraftId -> 409 conflict
  await insertPost({
    id: crypto.randomUUID(),
    title: 'New Active Conflict Post',
    status: 'published',
    articleId: conflictArticleId,
    updatedAt: freshIso,
    publishedAt: freshIso,
  });
  await assert.rejects(
    () => restoreArchivedPost(dupDraftId, { id: user.id, email: user.email }),
    (err: unknown) => err instanceof RestoreConflictError && err.statusCode === 409,
  );

  // Restoring staleDraftId succeeds and brings back pre_archive_status ('pending_approval')
  const restored = await restoreArchivedPost(staleDraftId, { id: user.id, email: user.email });
  assert.equal(restored.restoredStatus, 'pending_approval');
  const restoredRow = await db.get<{ status: string; archived_at: string | null }>(
    `SELECT status, archived_at FROM posts WHERE id = ?`,
    [staleDraftId],
  );
  assert.equal(restoredRow?.status, 'pending_approval');
  assert.equal(restoredRow?.archived_at, null);

  // Pause & resume housekeeping
  const pausedCfg = await pauseHousekeeping({ id: user.id, email: user.email });
  assert.equal(pausedCfg.paused, true);
  await db.run(`UPDATE housekeeping_config SET last_run_date = '' WHERE id = 'default'`);
  const pausedRun = await runDailyHousekeepingIfDue({
    now: new Date('2026-06-16T04:00:00.000Z'),
  });
  assert.equal(pausedRun.executed, false);
  assert.match(pausedRun.skippedReason || '', /paused/i);
  const resumedCfg = await resumeHousekeeping({ id: user.id, email: user.email });
  assert.equal(resumedCfg.paused, false);

  // Clean up test upload refs & rows
  try {
    fs.unlinkSync(path.join(uploadsDir, archivedRefFile));
    fs.unlinkSync(path.join(uploadsDir, articleRefFile));
  } catch {
    // ignore
  }
  await cleanupUnusedUploads({ minAgeMs: 0 });
});

test('System Health, Housekeeping API, Pagination, and Bounded Cache HTTP integration', async () => {
  const db = await getDb();
  const app = await createApp();
  const server = http.createServer(app);

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const editorEmail = 'phase2-editor@newsplus.ink';
    const editorPass = 'EditorPhase2#2026';
    const editorId = crypto.randomUUID();
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active, created_at)
       VALUES (?, ?, 'Phase2 Editor', 'editor', ?, 1, ?)`,
      [editorId, editorEmail, await hashPassword(editorPass), new Date().toISOString()],
    );

    const httpCall = async (
      route: string,
      opts: { method?: string; cookie?: string; body?: unknown } = {},
    ) => {
      const res = await originalFetch(`${baseUrl}${route}`, {
        method: opts.method ?? 'GET',
        headers: {
          Origin: baseUrl,
          ...(opts.cookie ? { Cookie: opts.cookie } : {}),
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }
      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie') as string]
            : [];
      return { status: res.status, text, json, setCookies };
    };
    // 1. Editor receives 403 on admin health & housekeeping routes
    const edLogin = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: editorEmail, password: editorPass },
    });
    assert.equal(edLogin.status, 200);
    const editorCookie = edLogin.setCookies.map((c) => c.split(';')[0]).join('; ');

    assert.equal((await httpCall('/api/admin/system-health', { cookie: editorCookie })).status, 403);
    assert.equal(
      (
        await httpCall('/api/admin/housekeeping/run', {
          method: 'POST',
          cookie: editorCookie,
          body: { confirm: true },
        })
      ).status,
      403,
    );

    // 2. Seed and log in as Admin
    const adminEmail = 'phase2-admin@newsplus.ink';
    const adminPass = 'AdminPhase2#2026';
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active, created_at)
       VALUES (?, ?, 'Phase2 Admin', 'admin', ?, 1, ?)`,
      [crypto.randomUUID(), adminEmail, await hashPassword(adminPass), new Date().toISOString()],
    );
    const adminLogin = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: adminEmail, password: adminPass },
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 3. System health endpoint returns full telemetry
    const healthRes = await httpCall('/api/admin/system-health', { cookie: adminCookie });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json?.['timezone'], 'Africa/Kigali');
    assert.ok(healthRes.json?.['database']);
    assert.ok(healthRes.json?.['worker']);
    assert.ok(healthRes.json?.['cache']);
    assert.ok(healthRes.json?.['rateLimiter']);
    assert.ok(healthRes.json?.['housekeeping']);

    const hkSummary = await getSystemHealthReport();
    assert.ok(hkSummary.database.tables.some((t) => t.table === 'posts'));

    // 4. Manual housekeeping run rejects missing confirm=true (400) and succeeds with confirm=true
    const unconfirmed = await httpCall('/api/admin/housekeeping/run', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(unconfirmed.status, 400);

    const confirmed = await httpCall('/api/admin/housekeeping/run', {
      method: 'POST',
      cookie: adminCookie,
      body: { confirm: true },
    });
    assert.equal(confirmed.status, 200);

    // 5. Update housekeeping config + pause/resume via API
    const cfgRes = await httpCall('/api/admin/housekeeping/config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { targetActiveDrafts: 120, draftRetentionDays: 14 },
    });
    assert.equal(cfgRes.status, 200);
    const updatedCfg = cfgRes.json?.['config'] as Record<string, unknown>;
    assert.equal(updatedCfg['targetActiveDrafts'], 120);

    const pRes = await httpCall('/api/admin/housekeeping/pause', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(pRes.status, 200);
    assert.equal((pRes.json?.['config'] as Record<string, unknown>)['paused'], true);

    const rRes = await httpCall('/api/admin/housekeeping/resume', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(rRes.status, 200);
    assert.equal((rRes.json?.['config'] as Record<string, unknown>)['paused'], false);

    // 6. Paginated endpoints & archived filtering
    const postsPage = await httpCall('/api/posts?limit=2&offset=0', { cookie: adminCookie });
    assert.equal(postsPage.status, 200);
    assert.equal(typeof postsPage.json?.['total'], 'number');
    assert.equal(postsPage.json?.['limit'], 2);
    assert.equal(postsPage.json?.['offset'], 0);
    assert.equal(typeof postsPage.json?.['hasMore'], 'boolean');
    const returnedPosts = (postsPage.json?.['posts'] as Array<Record<string, unknown>>) || [];
    assert.ok(returnedPosts.length <= 2);
    for (const p of returnedPosts) {
      assert.equal(Boolean(p['archivedAt']), false);
    }

    for (const ep of ['/api/articles?limit=2&offset=0', '/api/history?limit=2&offset=0', '/api/audit-logs?limit=2&offset=0']) {
      const pageRes = await httpCall(ep, { cookie: adminCookie });
      assert.equal(pageRes.status, 200);
      assert.equal(typeof pageRes.json?.['total'], 'number');
      assert.equal(pageRes.json?.['limit'], 2);
      assert.equal(typeof pageRes.json?.['hasMore'], 'boolean');
    }

    // 7. Dashboard & auto-publish caching + write invalidation
    appCache.resetStats();
    const d1 = await httpCall('/api/dashboard', { cookie: adminCookie });
    const d2 = await httpCall('/api/dashboard', { cookie: adminCookie });
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);
    const statsAfterDash = appCache.getStats();
    assert.ok(statsAfterDash.hits >= 1);

    const a1 = await httpCall('/api/auto-publish', { cookie: adminCookie });
    const a2 = await httpCall('/api/auto-publish', { cookie: adminCookie });
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    assert.ok(appCache.getStats().hits >= 2);

    // Mutating posts invalidates dashboard & auto-publish cache keys
    const createdPost = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Cache Invalidation Test Post',
        content: 'Testing cache invalidation upon post creation.',
        platform: 'linkedin',
        hashtags: ['NewsPlus'],
      },
    });
    assert.equal(createdPost.status, 201);
    assert.equal(appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY), undefined);

    const createdPostId = String((createdPost.json?.['post'] as Record<string, unknown>)['id']);
    await httpCall('/api/dashboard', { cookie: adminCookie });
    assert.ok(appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY));
    const approvedRes = await httpCall(`/api/posts/${createdPostId}/approve`, {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(approvedRes.status, 200);
    assert.equal(appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY), undefined);

    await httpCall('/api/dashboard', { cookie: adminCookie });
    assert.ok(appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY));
    const pausedRes = await httpCall(`/api/posts/${createdPostId}/pause`, {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(pausedRes.status, 200);
    assert.equal(appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY), undefined);

    // Malformed upstream publishedAt must not crash offline drafting or News+ sync
    const safeDraft = await generatePlatformDraftFromArticle({
      platform: 'linkedin',
      title: 'Kigali Innovation City Expands Tech Hub',
      summary: 'New research facilities open in Kigali this quarter.',
      articleUrl: 'https://newsplus.ink/article/malformed-date-test',
      publishedAt: 'not-a-valid-date',
    });
    assert.ok(safeDraft.title.includes('Kigali Innovation City'));

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          articles: [
            {
              id: 'malformed-pubdate-1',
              title: 'Rwanda Fintech Exports Reach New Milestone',
              summaryShort: 'Kigali-based fintech startups expand across East Africa.',
              featuredImage: 'https://newsplus.ink/images/fintech.jpg',
              category: 'Business',
              region: 'Rwanda',
              mainPublisher: { name: 'News+' },
              publishedAt: 'invalid-upstream-date-value',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;
    try {
      const syncOutcome = await syncNewsPlusArticles(5, []);
      assert.equal(syncOutcome.fetched, 1);
      assert.equal(syncOutcome.inserted + syncOutcome.updated, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
