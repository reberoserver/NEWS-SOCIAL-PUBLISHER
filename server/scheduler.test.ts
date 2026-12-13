import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server.ts';
import { closeDb, getDb, SqliteDbClient } from './db.ts';
import { distributeNewsArticleToPlatforms } from './newsplus.ts';
import { SESSION_COOKIE_NAME } from './oauthHelpers.ts';
import { executePublishPost } from './publisher.ts';
import {
  acquireWorkerLock,
  getAutoPublishDashboardStatus,
  planDailyAutoPublish,
  releaseWorkerLock,
} from './scheduler.ts';
import { decryptSecret, encryptSecret, hashPassword } from './security.ts';
import { hydrateRuntimeConfigCache, resetRuntimeConfigForTesting } from './settingsStore.ts';
import { runWorkerTick } from './worker.ts';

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

let server: http.Server;
let baseUrl = '';
let adminId = '';
let adminCookie = '';
let editorCookie = '';

async function httpCall(
  urlPath: string,
  opts: { method?: string; cookie?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers['Cookie'] = opts.cookie;
  if (opts.method && opts.method !== 'GET') headers['Origin'] = baseUrl;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await globalThis.fetch(`${baseUrl}${urlPath}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await resp.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: resp.status, json, setCookies: resp.headers.getSetCookie?.() || [] };
}

function extractCookie(setCookies: string[]): string {
  for (const raw of setCookies) {
    const part = raw.split(';')[0];
    if (part.startsWith(`${SESSION_COOKIE_NAME}=`)) return part;
  }
  return '';
}

before(async () => {
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalDbUrl = process.env['DATABASE_URL'];
  originalTokenKey = process.env['TOKEN_ENCRYPTION_KEY'];
  originalSessionSecret = process.env['SESSION_SECRET'];
  originalBootstrapPath = process.env['BOOTSTRAP_CONFIG_PATH'];
  originalNoAutostart = process.env['NEWSPLUS_NO_AUTOSTART'];
  originalFetch = globalThis.fetch;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-sched-test-'));
  tempDbPath = path.join(tempDir, 'scheduler-test.db');
  tempBootstrapPath = path.join(tempDir, '.bootstrap-config.json');

  delete process.env['DATABASE_URL'];
  process.env['NEWSPLUS_NO_AUTOSTART'] = '1';
  process.env['BOOTSTRAP_CONFIG_PATH'] = tempBootstrapPath;
  process.env['SQLITE_PATH'] = tempDbPath;
  process.env['SESSION_SECRET'] = 'sched-test-session-secret-with-32-chars-ok';
  process.env['TOKEN_ENCRYPTION_KEY'] =
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

  await closeDb();
  resetRuntimeConfigForTesting();
  const db = await getDb();
  await hydrateRuntimeConfigCache();
  await db.run(`UPDATE app_settings SET value = 'false' WHERE key = 'auto_fetch_newsplus'`);

  const now = new Date().toISOString();
  adminId = crypto.randomUUID();
  const editorId = crypto.randomUUID();
  const adminHash = await hashPassword('AdminSched#2026!');
  const editorHash = await hashPassword('EditorSched#2026!');

  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active, created_at, updated_at)
     VALUES (?, 'admin-sched@newsplus.ink', 'Sched Admin', 'admin', ?, 1, ?, ?)`,
    [adminId, adminHash, now, now],
  );
  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active, created_at, updated_at)
     VALUES (?, 'editor-sched@newsplus.ink', 'Sched Editor', 'editor', ?, 1, ?, ?)`,
    [editorId, editorHash, now, now],
  );

  const app = await createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminLogin = await httpCall('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin-sched@newsplus.ink', password: 'AdminSched#2026!' },
  });
  assert.equal(adminLogin.status, 200);
  adminCookie = extractCookie(adminLogin.setCookies);
  assert.ok(adminCookie);

  const editorLogin = await httpCall('/api/auth/login', {
    method: 'POST',
    body: { email: 'editor-sched@newsplus.ink', password: 'EditorSched#2026!' },
  });
  assert.equal(editorLogin.status, 200);
  editorCookie = extractCookie(editorLogin.setCookies);
  assert.ok(editorCookie);
});

after(async () => {
  globalThis.fetch = originalFetch;
  server?.closeAllConnections?.();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await closeDb();
  resetRuntimeConfigForTesting();
  if (originalSqlitePath !== undefined) process.env['SQLITE_PATH'] = originalSqlitePath;
  else delete process.env['SQLITE_PATH'];
  if (originalDbUrl !== undefined) process.env['DATABASE_URL'] = originalDbUrl;
  if (originalTokenKey !== undefined) process.env['TOKEN_ENCRYPTION_KEY'] = originalTokenKey;
  else delete process.env['TOKEN_ENCRYPTION_KEY'];
  if (originalSessionSecret !== undefined) process.env['SESSION_SECRET'] = originalSessionSecret;
  else delete process.env['SESSION_SECRET'];
  if (originalBootstrapPath !== undefined) process.env['BOOTSTRAP_CONFIG_PATH'] = originalBootstrapPath;
  else delete process.env['BOOTSTRAP_CONFIG_PATH'];
  if (originalNoAutostart !== undefined) process.env['NEWSPLUS_NO_AUTOSTART'] = originalNoAutostart;
  else delete process.env['NEWSPLUS_NO_AUTOSTART'];

  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('DB uniqueness: multi-account same platform, cross-platform, nullable account_id guard, and cancelled post reuse', async () => {
  const db = await getDb();
  const now = new Date().toISOString();
  const farExp = new Date(Date.now() + 7200 * 1000).toISOString();
  const tok = encryptSecret('multi-dest-token');

  // Seed 2 Facebook Pages, 2 Instagram accounts, 2 YouTube channels, 2 TikTok accounts, 1 LinkedIn account
  const accs = [
    { id: crypto.randomUUID(), platform: 'linkedin', type: 'personal', pid: 'li-sub-1', name: 'Julius LI' },
    { id: crypto.randomUUID(), platform: 'facebook', type: 'page', pid: 'fb-page-a', name: 'NewsPlus Page A' },
    { id: crypto.randomUUID(), platform: 'facebook', type: 'page', pid: 'fb-page-b', name: 'NewsPlus Page B' },
    { id: crypto.randomUUID(), platform: 'instagram', type: 'business', pid: 'ig-a', name: '@newsplus_a' },
    { id: crypto.randomUUID(), platform: 'instagram', type: 'business', pid: 'ig-b', name: '@newsplus_b' },
    { id: crypto.randomUUID(), platform: 'youtube', type: 'channel', pid: 'yt-a', name: 'NewsPlus YT A' },
    { id: crypto.randomUUID(), platform: 'youtube', type: 'channel', pid: 'yt-b', name: 'NewsPlus YT B' },
    { id: crypto.randomUUID(), platform: 'tiktok', type: 'creator', pid: 'tt-a', name: 'NewsPlus TT A' },
    { id: crypto.randomUUID(), platform: 'tiktok', type: 'creator', pid: 'tt-b', name: 'NewsPlus TT B' },
  ];

  for (const a of accs) {
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', '{}', ?, ?, ?)`,
      [a.id, a.platform, a.type, a.pid, a.name, tok, farExp, adminId, now, now],
    );
  }

  const artId = crypto.randomUUID();
  await db.run(
    `INSERT INTO news_articles (id, external_id, title, article_url, summary, image_url, status, fetched_at)
     VALUES (?, ?, 'Uniqueness Matrix Article', 'https://newsplus.ink/article/uniq-1', 'Summary', 'https://newsplus.ink/img/uniq.jpg', 'new', ?)`,
    [artId, `uniq-${artId}`, now],
  );

  // Distribute single article to all 9 accounts across all 5 platforms
  const dist = await distributeNewsArticleToPlatforms({
    articleId: artId,
    accountIds: accs.map((a) => a.id),
    actorId: adminId,
    actorEmail: 'admin-sched@newsplus.ink',
    useAi: false,
  });
  assert.equal(dist.results.length, 9);
  assert.equal(dist.results.every((r) => !r.duplicate), true);

  // Active duplicate on exact same (article_id, account_id) MUST fail at DB unique index level
  const fbAId = accs.find((a) => a.pid === 'fb-page-a')!.id;
  await assert.rejects(
    db.run(
      `INSERT INTO posts (id, content, article_id, account_id, platform, status, idempotency_key, created_by)
       VALUES (?, 'Duplicate FB Page A', ?, ?, 'facebook', 'draft', ?, 'admin-sched@newsplus.ink')`,
      [crypto.randomUUID(), artId, fbAId, `dup-fb-a-${Date.now()}`],
    ),
    /UNIQUE/i,
  );

  // Nullable account_id duplicate protection: one active unassigned LinkedIn post allowed; second active unassigned rejected
  const artNullId = crypto.randomUUID();
  await db.run(
    `INSERT INTO news_articles (id, external_id, title, article_url, summary, status, fetched_at)
     VALUES (?, ?, 'Nullable Unassigned Article', 'https://newsplus.ink/article/null-1', 'Summary', 'new', ?)`,
    [artNullId, `null-${artNullId}`, now],
  );

  const nullPost1 = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (id, content, article_id, account_id, platform, status, approval_required, approved_by, approved_at, idempotency_key, created_by)
     VALUES (?, 'First unassigned FB post', ?, NULL, 'facebook', 'approved', 0, 'admin-sched@newsplus.ink', ?, ?, 'admin-sched@newsplus.ink')`,
    [nullPost1, artNullId, now, `null-1-${Date.now()}`],
  );

  await assert.rejects(
    db.run(
      `INSERT INTO posts (id, content, article_id, account_id, platform, status, idempotency_key, created_by)
       VALUES (?, 'Second active unassigned FB post', ?, NULL, 'facebook', 'draft', ?, 'admin-sched@newsplus.ink')`,
      [crypto.randomUUID(), artNullId, `null-2-${Date.now()}`],
    ),
    /UNIQUE/i,
  );

  // Cancelling nullPost1 allows creating another unassigned post for (artNullId, facebook)
  await db.run(`UPDATE posts SET status = 'cancelled' WHERE id = ?`, [nullPost1]);
  const nullPost2 = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (id, content, article_id, account_id, platform, status, approval_required, approved_by, approved_at, idempotency_key, created_by)
     VALUES (?, 'Post after cancel', ?, NULL, 'facebook', 'approved', 0, 'admin-sched@newsplus.ink', ?, ?, 'admin-sched@newsplus.ink')`,
    [nullPost2, artNullId, now, `null-after-cancel-${Date.now()}`],
  );

  // Unassigned collision guard on publish: if fb-page-b already has an active post for artNullId,
  // publishing unassigned nullPost2 MUST pick fb-page-a instead of colliding on fb-page-b!
  const fbBId = accs.find((a) => a.pid === 'fb-page-b')!.id;
  await db.run(`UPDATE social_accounts SET updated_at = ? WHERE id = ?`, [
    new Date(Date.now() + 10_000).toISOString(),
    fbBId,
  ]);
  await db.run(
    `INSERT INTO posts (id, content, article_id, account_id, platform, status, idempotency_key, created_by)
     VALUES (?, 'Existing FB B post', ?, ?, 'facebook', 'draft', ?, 'admin-sched@newsplus.ink')`,
    [crypto.randomUUID(), artNullId, fbBId, `fb-b-existing-${Date.now()}`],
  );

  const realFetch = globalThis.fetch;
  let fbCalledAccount = '';
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://graph.facebook.com/')) {
      fbCalledAccount = url;
      return new Response(JSON.stringify({ id: 'fb_post_no_collision_1' }), { status: 200 });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const pubRes = await executePublishPost(nullPost2, {
      id: adminId,
      email: 'admin-sched@newsplus.ink',
    });
    assert.equal(pubRes.ok, true);
    assert.equal(fbCalledAccount.includes('fb-page-a'), true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('auto-scheduler plans 10 hourly Kigali daily slots, enforces media eligibility, approval modes, pause/resume, and worker DB locks', async () => {
  const db = await getDb();
  const now = new Date().toISOString();
  const farExp = new Date(Date.now() + 7200 * 1000).toISOString();
  const tok = encryptSecret('sched-tok');

  // Clear posts/slots from previous test cleanly for deterministic 10-slot verification
  await db.run('DELETE FROM auto_publish_slots');
  await db.run('DELETE FROM publishing_history');
  await db.run('DELETE FROM posts');
  await db.run('DELETE FROM news_articles');

  const liAccId = crypto.randomUUID();
  const igAccId = crypto.randomUUID();
  const ytAccId = crypto.randomUUID();
  await db.run(
    `INSERT OR IGNORE INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'linkedin', 'personal', 'sched-li-1', 'Sched LinkedIn', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [liAccId, tok, farExp, adminId, now, now],
  );
  await db.run(
    `INSERT OR IGNORE INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'instagram', 'business', 'sched-ig-1', 'Sched Instagram', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [igAccId, tok, farExp, adminId, now, now],
  );
  await db.run(
    `INSERT OR IGNORE INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'youtube', 'channel', 'sched-yt-1', 'Sched YouTube', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [ytAccId, tok, farExp, adminId, now, now],
  );

  // Seed 12 eligible News+ articles (mix of JPG image, PNG image, and no image)
  for (let i = 1; i <= 12; i++) {
    const imgUrl =
      i % 3 === 0
        ? 'https://newsplus.ink/img/non-jpeg.png'
        : i % 2 === 0
          ? `https://newsplus.ink/img/story-${i}.jpg`
          : '';
    const pubAt = new Date(Date.UTC(2026, 5, 14, 12, 0 - i)).toISOString();
    await db.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, summary, image_url, published_at, fetched_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
      [
        crypto.randomUUID(),
        `sched-art-${i}`,
        `News+ Daily Headline #${i}`,
        `https://newsplus.ink/article/daily-${i}`,
        `Editorial summary for daily headline #${i}.`,
        imgUrl,
        pubAt,
        now,
      ],
    );
  }

  // Non-admin Editor CANNOT modify auto-publish config (RBAC enforcement)
  const editorAttempt = await httpCall('/api/auto-publish/config', {
    method: 'PUT',
    cookie: editorCookie,
    body: { enabled: true, approvalMode: 'automatic' },
  });
  assert.equal(editorAttempt.status, 403);

  // Admin enables auto-publishing with default 10 Kigali times in approval_required mode
  const cfgRes = await httpCall('/api/auto-publish/config', {
    method: 'PUT',
    cookie: adminCookie,
    body: {
      enabled: true,
      dailyTarget: 10,
      timezone: 'Africa/Kigali',
      scheduleTimes: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'],
      approvalMode: 'approval_required',
      selectedAccountIds: [liAccId, igAccId, ytAccId],
    },
  });
  assert.equal(cfgRes.status, 200);

  // Run daily planner at 07:00 Kigali (05:00 UTC) on 2026-06-15 -> plans 10 distinct articles across 10 slots
  const plan1 = await planDailyAutoPublish({
    referenceDate: new Date('2026-06-15T05:00:00.000Z'),
    scheduleDate: '2026-06-15',
  });
  assert.equal(plan1.plannedSlots, 10);

  // Re-running planner (simulating server restart) MUST be idempotent and add 0 duplicate slots/posts
  const plan2 = await planDailyAutoPublish({
    referenceDate: new Date('2026-06-15T06:00:00.000Z'),
    scheduleDate: '2026-06-15',
  });
  assert.equal(plan2.plannedSlots, 0);
  assert.equal(plan2.createdPosts, 0);

  const dashStatus = await getAutoPublishDashboardStatus('2026-06-15');
  assert.equal(dashStatus.summary.dailyTarget, 10);
  assert.equal(dashStatus.summary.plannedArticlesToday, 10);
  assert.equal(dashStatus.summary.pendingApprovalToday > 0, true);
  assert.equal(dashStatus.summary.scheduledToday, 0);
  // YouTube (all 10) + non-JPEG Instagram slots were skipped cleanly without breaking queue
  assert.equal(dashStatus.summary.skippedToday >= 10, true);

  const createdLiSlots = dashStatus.todaySlots.filter(
    (s) => s.platform === 'linkedin' && s.postId,
  );
  assert.equal(createdLiSlots.length, 10);
  const distinctArticles = new Set(createdLiSlots.map((s) => s.articleId));
  assert.equal(distinctArticles.size, 10);
  assert.deepEqual(
    createdLiSlots.map((s) => s.slotTime),
    ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'],
  );

  // Worker tick MUST NOT publish unapproved pending_approval posts even if scheduled_at is due
  const firstPostId = createdLiSlots[0].postId!;
  await db.run(`UPDATE posts SET scheduled_at = ? WHERE id = ?`, [
    new Date(Date.now() - 5 * 60_000).toISOString(),
    firstPostId,
  ]);
  const blockedTick = await runWorkerTick();
  assert.equal(blockedTick.processed, 0);

  // Approving firstPostId transitions it to scheduled, and pausing it prevents worker from publishing
  const appRes = await httpCall(`/api/posts/${firstPostId}/approve`, {
    method: 'POST',
    cookie: adminCookie,
    body: {},
  });
  assert.equal(appRes.status, 200);
  assert.equal((appRes.json?.['post'] as Record<string, unknown>)['status'], 'scheduled');

  const pausePostRes = await httpCall(`/api/posts/${firstPostId}/pause`, {
    method: 'POST',
    cookie: adminCookie,
    body: {},
  });
  assert.equal(pausePostRes.status, 200);
  assert.equal((pausePostRes.json?.['post'] as Record<string, unknown>)['isPaused'], true);

  const pausedTick = await runWorkerTick();
  assert.equal(pausedTick.processed, 0);

  // Resume individual post and verify global pause skips auto_scheduled posts while manual scheduled posts still publish
  await httpCall(`/api/posts/${firstPostId}/resume`, {
    method: 'POST',
    cookie: adminCookie,
    body: {},
  });
  await httpCall('/api/auto-publish/pause', { method: 'POST', cookie: adminCookie, body: {} });

  const manualPostId = crypto.randomUUID();
  const manualNow = new Date().toISOString();
  await db.run(
    `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, account_id, platform, status, ai_generated, approval_required, approved_by, approved_at, scheduled_at, auto_scheduled, is_paused, idempotency_key, created_by)
     VALUES (?, 'Manual Scheduled Post', 'Manual post executes while auto scheduler is paused', '[]', '[]', ?, 'linkedin', 'scheduled', ?, ?, 'admin-sched@newsplus.ink', ?, '2020-01-01T00:00:00.000Z', ?, ?, ?, 'admin-sched@newsplus.ink')`,
    [manualPostId, liAccId, false, false, manualNow, false, false, `manual-pause-${Date.now()}`],
  );

  // Mock LinkedIn publish API for manual post during global pause AND resumed auto post
  const realFetch = globalThis.fetch;
  let liShareSeq = 0;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://api.linkedin.com/rest/posts')) {
      liShareSeq += 1;
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': `urn:li:share:auto-slot-${liShareSeq}` },
      });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const globalPausedTick = await runWorkerTick();
    assert.equal(globalPausedTick.processed, 1);
    assert.equal(globalPausedTick.succeeded, 1);
    const manualAfter = await db.get<{ status: string }>('SELECT status FROM posts WHERE id = ?', [manualPostId]);
    const autoAfterPaused = await db.get<{ status: string }>('SELECT status FROM posts WHERE id = ?', [firstPostId]);
    assert.equal(manualAfter?.status, 'published');
    assert.equal(autoAfterPaused?.status, 'scheduled');

    await httpCall('/api/auto-publish/resume', { method: 'POST', cookie: adminCookie, body: {} });
    const activeTick = await runWorkerTick();
    assert.equal(activeTick.succeeded, 1);
  } finally {
    globalThis.fetch = realFetch;
  }

  const afterDash = await getAutoPublishDashboardStatus('2026-06-15');
  assert.equal(afterDash.summary.publishedToday, 1);

  // Seed 2 fresh eligible articles for Day 2 automatic scheduling test
  for (let d2 = 1; d2 <= 2; d2++) {
    await db.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, summary, image_url, published_at, fetched_at, status)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, 'new')`,
      [
        crypto.randomUUID(),
        `sched-day2-${d2}`,
        `News+ Day2 Story #${d2}`,
        `https://newsplus.ink/article/day2-${d2}`,
        `Summary day2 #${d2}`,
        new Date().toISOString(),
        new Date().toISOString(),
      ],
    );
  }

  // Test automatic mode -> switching back to approval_required demotes auto-policy posts cleanly
  await httpCall('/api/auto-publish/config', {
    method: 'PUT',
    cookie: adminCookie,
    body: {
      approvalMode: 'automatic',
      dailyTarget: 2,
      scheduleTimes: ['08:00', '09:20'],
      selectedAccountIds: [liAccId],
    },
  });
  const planAutoDay2 = await planDailyAutoPublish({
    referenceDate: new Date('2026-06-16T05:00:00.000Z'),
    scheduleDate: '2026-06-16',
  });
  assert.equal(planAutoDay2.plannedSlots, 2);

  const day2AutoStatus = await getAutoPublishDashboardStatus('2026-06-16');
  assert.equal(day2AutoStatus.summary.scheduledToday, 2);

  // Switch back to approval_required -> un-published auto-policy scheduled posts are demoted to pending_approval
  await httpCall('/api/auto-publish/config', {
    method: 'PUT',
    cookie: adminCookie,
    body: { approvalMode: 'approval_required' },
  });
  const day2DemotedStatus = await getAutoPublishDashboardStatus('2026-06-16');
  assert.equal(day2DemotedStatus.summary.scheduledToday, 0);
  assert.equal(day2DemotedStatus.summary.pendingApprovalToday, 2);

  // Verify DB cross-process worker lock rejects second owner while active, and allows after release
  const lock1 = await acquireWorkerLock(db, 'test_lock', 'worker-a', 60_000);
  const lock2 = await acquireWorkerLock(db, 'test_lock', 'worker-b', 60_000);
  assert.equal(lock1, true);
  assert.equal(lock2, false);
  await releaseWorkerLock(db, 'test_lock', 'worker-a');
  const lock3 = await acquireWorkerLock(db, 'test_lock', 'worker-b', 60_000);
  assert.equal(lock3, true);
  await releaseWorkerLock(db, 'test_lock', 'worker-b');
});

test('concurrent token refresh mutex prevents double refresh on single-use rotating refresh tokens and LinkedIn rejects unreadable explicit image', async () => {
  const db = await getDb();
  const now = new Date().toISOString();
  const expiringSoon = new Date(Date.now() + 60 * 1000).toISOString(); // inside 5-min refresh window

  const ttId = crypto.randomUUID();
  await db.run(
    `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, encrypted_refresh_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'tiktok', 'creator', 'tt-concurrent-1', 'Concurrent TT', ?, ?, ?, 'connected', '{}', ?, ?, ?)`,
    [ttId, encryptSecret('stale-access-tok'), encryptSecret('single-use-refresh-1'), expiringSoon, adminId, now, now],
  );

  // Create 4 distinct approved TikTok posts targeting ttId
  const postIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const pid = crypto.randomUUID();
    postIds.push(pid);
    await db.run(
      `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, media_items_json, platform_config_json, account_id, platform, status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by)
       VALUES (?, ?, ?, '[]', ?, ?, ?, ?, 'tiktok', 'approved', 0, 0, 'admin-sched@newsplus.ink', ?, ?, 'admin-sched@newsplus.ink')`,
      [
        pid,
        `Concurrent TT #${i}`,
        `TikTok concurrent caption #${i}`,
        JSON.stringify([`https://newsplus.ink/img/tt-${i}.jpg`]),
        JSON.stringify([{ url: `https://newsplus.ink/img/tt-${i}.jpg`, kind: 'image' }]),
        JSON.stringify({ tiktokPrivacyLevel: 'SELF_ONLY', tiktokPostMode: 'DIRECT_POST' }),
        ttId,
        now,
        `tt-conc-${i}-${Date.now()}`,
      ],
    );
  }

  const prevTtKey = process.env['TIKTOK_CLIENT_KEY'];
  const prevTtSecret = process.env['TIKTOK_CLIENT_SECRET'];
  process.env['TIKTOK_CLIENT_KEY'] = 'tt-test-client-key';
  process.env['TIKTOK_CLIENT_SECRET'] = 'tt-test-client-secret';

  let refreshCalls = 0;
  let ttPublishCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://newsplus.ink/img/')) {
      return new Response(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    }
    if (url.startsWith('https://open.tiktokapis.com/v2/oauth/token/')) {
      refreshCalls += 1;
      // Simulate realistic network delay to amplify concurrency window
      await new Promise((r) => setTimeout(r, 35));
      return new Response(
        JSON.stringify({
          access_token: 'fresh-rotated-access-token',
          refresh_token: 'fresh-rotated-refresh-token-2',
          expires_in: 7200,
        }),
        { status: 200 },
      );
    }
    if (url.startsWith('https://open.tiktokapis.com/v2/post/publish/creator_info/query/')) {
      return new Response(
        JSON.stringify({
          data: {
            privacy_level_options: ['SELF_ONLY'],
            comment_disabled: false,
            duet_disabled: false,
            stitch_disabled: false,
          },
          error: { code: 'ok' },
        }),
        { status: 200 },
      );
    }
    if (url.startsWith('https://open.tiktokapis.com/v2/post/publish/content/init/')) {
      ttPublishCalls += 1;
      return new Response(
        JSON.stringify({
          data: { publish_id: `tt_pub_${ttPublishCalls}` },
          error: { code: 'ok' },
        }),
        { status: 200 },
      );
    }
    if (url.startsWith('https://open.tiktokapis.com/v2/post/publish/status/fetch/')) {
      return new Response(
        JSON.stringify({
          data: { status: 'PUBLISH_COMPLETE' },
          error: { code: 'ok' },
        }),
        { status: 200 },
      );
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const results = await Promise.all(
      postIds.map((pid) =>
        executePublishPost(pid, { id: adminId, email: 'admin-sched@newsplus.ink' }),
      ),
    );
    assert.equal(results.every((r) => r.ok), true);
    assert.equal(refreshCalls, 1); // Exactly ONE refresh call despite 4 parallel publishes!
    const updatedAcc = await db.get<{ encrypted_refresh_token: string }>(
      `SELECT encrypted_refresh_token FROM social_accounts WHERE id = ?`,
      [ttId],
    );
    assert.equal(decryptSecret(updatedAcc!.encrypted_refresh_token), 'fresh-rotated-refresh-token-2');
  } finally {
    globalThis.fetch = realFetch;
    if (prevTtKey !== undefined) process.env['TIKTOK_CLIENT_KEY'] = prevTtKey;
    else delete process.env['TIKTOK_CLIENT_KEY'];
    if (prevTtSecret !== undefined) process.env['TIKTOK_CLIENT_SECRET'] = prevTtSecret;
    else delete process.env['TIKTOK_CLIENT_SECRET'];
  }

  // Verify LinkedIn fails cleanly (never silently drops explicit image attachment) when image URL fails and articleUrl is empty
  const liId = crypto.randomUUID();
  await db.run(
    `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'linkedin', 'personal', 'li-img-guard-1', 'LI Img Guard', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [liId, encryptSecret('li-tok'), new Date(Date.now() + 7200 * 1000).toISOString(), adminId, now, now],
  );
  const liBadImgPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, media_items_json, article_url, account_id, platform, status, approval_required, approved_by, approved_at, idempotency_key, created_by)
     VALUES (?, 'LI Broken Img', 'Caption with missing external img', '[]', ?, ?, '', ?, 'linkedin', 'approved', 0, 'admin-sched@newsplus.ink', ?, ?, 'admin-sched@newsplus.ink')`,
    [
      liBadImgPostId,
      JSON.stringify(['https://example.invalid/missing-photo.jpg']),
      JSON.stringify([{ url: 'https://example.invalid/missing-photo.jpg', kind: 'image', mimeType: 'image/jpeg' }]),
      liId,
      now,
      `li-bad-img-${Date.now()}`,
    ],
  );

  globalThis.fetch = (async (input, init) => {
    if (String(input).includes('example.invalid')) {
      return new Response('Not Found', { status: 404 });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const liRes = await executePublishPost(liBadImgPostId, {
      id: adminId,
      email: 'admin-sched@newsplus.ink',
    });
    assert.equal(liRes.ok, false);
    assert.match(liRes.error || '', /image media could not be loaded/i);
  } finally {
    globalThis.fetch = realFetch;
  }

  // Verify migration runner compatibility cleanly on a fresh temporary SqliteDbClient
  const freshPath = path.join(tempDir, 'fresh-verify.db');
  const freshDb = await SqliteDbClient.open(freshPath);
  try {
    const { runMigrations } = await import('./db.ts');
    await runMigrations(freshDb);
    const fk = await freshDb.query('PRAGMA foreign_key_check;');
    assert.equal(fk.length, 0);
    const cfg = await freshDb.get<{
      approval_mode: string;
      daily_target: number;
      publish_interval_minutes: number;
      enabled: number | boolean;
    }>(
      `SELECT approval_mode, daily_target, publish_interval_minutes, enabled FROM auto_publish_config WHERE id = 'default'`,
    );
    assert.equal(cfg?.approval_mode, 'automatic');
    assert.equal(Number(cfg?.daily_target), 72);
    assert.equal(Number(cfg?.publish_interval_minutes), 20);
    assert.equal(Boolean(cfg?.enabled), false);
  } finally {
    await freshDb.close();
  }
});
