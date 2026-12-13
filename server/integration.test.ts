import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import type { Pool } from 'pg';
import { createApp } from '../server.ts';
import { getEnvironmentStatus } from './config.ts';
import { closeDb, getDb, PostgresDbClient, runMigrations, SqliteDbClient } from './db.ts';
import { LinkedInApiError, validateLinkedInApiVersion } from './linkedin.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { consumeOAuthState, createOAuthState } from './oauthHelpers.ts';
import {
  cleanupUnusedUploads,
  executePublishPost,
  finalizePublishedPost,
  getUploadsDir,
} from './publisher.ts';
import { resolvePostStatusAfterEdit } from './rules.ts';
import {
  getBootstrapConfigPath,
  getKekFilePath,
  readBootstrapConfig,
} from './runtimeConfig.ts';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  sanitizeSafeHttpUrl,
  timingSafeEqualStrings,
  validateExternalHttpUrl,
  verifyPassword,
} from './security.ts';
import {
  hydrateRuntimeConfigCache,
  inspectSqliteTargetPath,
  resetRuntimeConfigForTesting,
  rotateTokenEncryptionKey,
} from './settingsStore.ts';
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

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

before(async () => {
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalDbUrl = process.env['DATABASE_URL'];
  originalTokenKey = process.env['TOKEN_ENCRYPTION_KEY'];
  originalSessionSecret = process.env['SESSION_SECRET'];
  originalBootstrapPath = process.env['BOOTSTRAP_CONFIG_PATH'];
  originalNoAutostart = process.env['NEWSPLUS_NO_AUTOSTART'];
  originalFetch = globalThis.fetch;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-pub-test-'));
  tempDbPath = path.join(tempDir, 'test.db');
  tempBootstrapPath = path.join(tempDir, '.bootstrap-config.json');

  delete process.env['DATABASE_URL'];
  process.env['NEWSPLUS_NO_AUTOSTART'] = '1';
  process.env['BOOTSTRAP_CONFIG_PATH'] = tempBootstrapPath;
  process.env['SQLITE_PATH'] = tempDbPath;
  process.env['SESSION_SECRET'] = 'test-session-secret-with-at-least-32-chars-1234';
  process.env['TOKEN_ENCRYPTION_KEY'] =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  await closeDb();
  resetRuntimeConfigForTesting();
  const db = await getDb();
  await hydrateRuntimeConfigCache();
  // Keep News+ background sync disabled during deterministic worker unit tests unless explicitly invoked
  await db.run(`UPDATE app_settings SET value = 'false' WHERE key = 'auto_fetch_newsplus'`);
});

after(async () => {
  globalThis.fetch = originalFetch;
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

test('migrations 001, 002 & 003 apply idempotently with expected tables and indexes', async () => {
  const db = await getDb();
  // Re-running migrations should be a safe no-op
  await runMigrations(db);

  const migrations = await db.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC',
  );
  assert.deepEqual(
    migrations.map((m) => m.version),
    [
      '001_initial.sql',
      '002_indexes_and_validation.sql',
      '003_oauth_and_worker_locks.sql',
      '004_system_settings.sql',
      '005_multi_platform.sql',
      '006_multi_account_uniqueness.sql',
      '007_auto_scheduler.sql',
      '008_hourly_default_schedule.sql',
      '009_autonomous_20min_newsroom.sql',
      '010_phase2_housekeeping_and_optimization.sql',
    ],
  );

  const indexes = await db.query<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'`,
  );
  const indexNames = new Set(indexes.map((i) => i.name));
  assert.equal(indexNames.has('idx_sessions_expires_at'), true);
  assert.equal(indexNames.has('idx_posts_status_updated'), true);
  assert.equal(indexNames.has('idx_publishing_history_post'), true);
  assert.equal(indexNames.has('idx_oauth_states_expires_at'), true);
  assert.equal(indexNames.has('idx_posts_publishing_lock'), true);
});

test('security primitives: password hashing, constant-time compare, AES-256-GCM encryption, and URL guards', async () => {
  const hash = await hashPassword('ReberoSecure#2026');
  assert.equal(await verifyPassword('ReberoSecure#2026', hash), true);
  assert.equal(await verifyPassword('wrong-pass', hash), false);

  assert.equal(timingSafeEqualStrings('alpha-secret', 'alpha-secret'), true);
  assert.equal(timingSafeEqualStrings('alpha-secret', 'alpha-secreX'), false);

  const plaintextToken = 'AQV-real-oauth-token-example-xyz';
  const encrypted = encryptSecret(plaintextToken);
  assert.equal(encrypted.startsWith('v1:'), true);
  assert.equal(encrypted.includes(plaintextToken), false);
  assert.equal(decryptSecret(encrypted), plaintextToken);

  assert.equal(sanitizeSafeHttpUrl('https://newsplus.ink/story/1'), 'https://newsplus.ink/story/1');
  assert.throws(() => sanitizeSafeHttpUrl('javascript:alert(1)'));
  assert.throws(() => sanitizeSafeHttpUrl('data:text/html,<script>1</script>'));
  assert.throws(() => validateExternalHttpUrl('http://127.0.0.1:3000/secret'));
  assert.throws(() => validateExternalHttpUrl('http://169.254.169.254/latest/meta-data'));
});

test('OAuth state generation persists in DB across restarts and enforces atomic non-destructive nonce validation', async () => {
  const db = await getDb();
  const userId = crypto.randomUUID();
  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'OAuth Test', 'admin', 'scrypt:a:b', 1)`,
    [userId, `oauth-${userId}@newsplus.ink`],
  );

  // 1. Wrong nonce must NOT consume a valid state; legitimate callback afterwards must still succeed
  const pair1 = await createOAuthState(userId);
  assert.deepEqual(await consumeOAuthState(pair1.state, 'wrong-nonce'), { valid: false });
  assert.deepEqual(await consumeOAuthState(pair1.state, pair1.nonce), {
    valid: true,
    userId,
  });
  // Replay after valid consumption is rejected
  assert.deepEqual(await consumeOAuthState(pair1.state, pair1.nonce), { valid: false });

  // 2. Restart persistence: survive closeDb() before callback arrives, then reject replay
  const pair2 = await createOAuthState(userId);
  await closeDb();
  assert.deepEqual(await consumeOAuthState(pair2.state, pair2.nonce), {
    valid: true,
    userId,
  });
  assert.deepEqual(await consumeOAuthState(pair2.state, pair2.nonce), { valid: false });

  // 3. Expired DB state is rejected
  const pair3 = await createOAuthState(userId);
  const db2 = await getDb();
  await db2.run(`UPDATE oauth_states SET expires_at = ?`, [new Date(Date.now() - 5000).toISOString()]);
  assert.deepEqual(await consumeOAuthState(pair3.state, pair3.nonce), { valid: false });

  // 4. Concurrent consumption: only 1 of 6 simultaneous callbacks may succeed
  const pair4 = await createOAuthState(userId);
  const concurrentResults = await Promise.all(
    Array.from({ length: 6 }, () => consumeOAuthState(pair4.state, pair4.nonce)),
  );
  const succeeded = concurrentResults.filter((r) => r.valid);
  const failed = concurrentResults.filter((r) => !r.valid);
  assert.equal(succeeded.length, 1);
  assert.equal(succeeded[0]?.userId, userId);
  assert.equal(failed.length, 5);
});

test('LinkedIn API version validation, getEnvironmentStatus secret masking, and error classification', () => {
  const refDate = new Date('2026-12-10T12:00:00.000Z');
  assert.equal(validateLinkedInApiVersion('202611', refDate).valid, true);
  assert.equal(validateLinkedInApiVersion('202604', refDate).documented, true);
  // Reject invalid calendar month, future month, and >12-month sunsetted version
  assert.equal(validateLinkedInApiVersion('202613', refDate).valid, false);
  assert.equal(validateLinkedInApiVersion('202600', refDate).valid, false);
  assert.equal(validateLinkedInApiVersion('202702', refDate).valid, false);
  assert.equal(validateLinkedInApiVersion('202501', refDate).valid, false);

  const prevSecret = process.env['LINKEDIN_CLIENT_SECRET'];
  process.env['LINKEDIN_CLIENT_SECRET'] = 'super-secret-value-never-expose';
  try {
    const status = getEnvironmentStatus();
    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes('super-secret-value-never-expose'), false);
    assert.equal(serialized.includes('test-session-secret-with-at-least-32-chars-1234'), false);
    assert.equal(serialized.includes('0123456789abcdef0123456789abcdef'), false);
  } finally {
    if (prevSecret !== undefined) process.env['LINKEDIN_CLIENT_SECRET'] = prevSecret;
    else delete process.env['LINKEDIN_CLIENT_SECRET'];
  }

  const err401 = new LinkedInApiError('Unauthorized', 401);
  assert.equal(err401.isTokenExpired, true);
  assert.equal(err401.isPermanent, true);

  const err426 = new LinkedInApiError('Version sunsetted', 426);
  assert.equal(err426.isPermanent, true);

  const err429 = new LinkedInApiError('Too Many Requests', 429, 60);
  assert.equal(err429.isTokenExpired, false);
  assert.equal(err429.isPermanent, false);
  assert.equal(err429.retryAfterSec, 60);
});

test('end-to-end DB + LinkedIn API mock publishing: approval gate, text post, article post, multiImage post, duplicate guard, and failure recovery', async () => {
  const db = await getDb();

  // 1. Seed admin user + connected LinkedIn personal account with encrypted token
  const adminId = crypto.randomUUID();
  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, 'admin', ?, 1)`,
    [adminId, 'reberoedu@gmail.com', 'Julius Musoni', await hashPassword('ReberoAdmin#2026')],
  );

  const accountId = crypto.randomUUID();
  const encryptedAccess = encryptSecret('mock-linkedin-access-token');
  await db.run(
    `INSERT INTO social_accounts (
       id, platform, account_type, platform_account_id, profile_url, display_name,
       email, avatar_url, encrypted_access_token, encrypted_refresh_token,
       token_expires_at, scopes, status, connected_by
     ) VALUES (?, 'linkedin', 'personal', 'member-julius-123', 'https://www.linkedin.com/in/musonijulius/', 'Julius Musoni',
       'reberoedu@gmail.com', '', ?, '', ?, 'openid profile email w_member_social', 'connected', ?)`,
    [
      accountId,
      encryptedAccess,
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      adminId,
    ],
  );

  // Ensure token stored in DB is encrypted, never plaintext
  const storedAcc = await db.get<{ encrypted_access_token: string }>(
    'SELECT encrypted_access_token FROM social_accounts WHERE id = ?',
    [accountId],
  );
  assert.equal(storedAcc?.encrypted_access_token.startsWith('v1:'), true);

  // 2. Unapproved AI draft is blocked by approval policy
  const textPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, idempotency_key, created_by
     ) VALUES (?, 'Text Launch', 'Building sovereign publishing infrastructure in Kigali.', '["NewsPlus","RwandaTech"]', '[]', ?, 'linkedin',
       'draft', 1, 1, ?, 'reberoedu@gmail.com')`,
    [textPostId, accountId, `idem-${textPostId}`],
  );

  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Fetch must not run when approval gate blocks');
  }) as typeof fetch;

  const blockedRes = await executePublishPost(textPostId, {
    id: adminId,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.error || '', /Approval policy/i);
  assert.equal(fetchCalls, 0);

  // Verify editing an approved post clears approval
  const editCheck = resolvePostStatusAfterEdit('approved', true);
  assert.deepEqual(editCheck, { status: 'pending_approval', clearApproval: true });

  // 3. Approve and publish text-only post via mocked LinkedIn /rest/posts
  const nowIso = new Date().toISOString();
  await db.run(
    `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
    [nowIso, textPostId],
  );

  const capturedBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/posts') {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('X-Restli-Protocol-Version'), '2.0.0');
      assert.match(headers.get('Linkedin-Version') || '', /^20\d{4}$/);
      assert.equal(headers.get('Authorization'), 'Bearer mock-linkedin-access-token');
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      capturedBodies.push(body);
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:7999000111222' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  const textRes = await executePublishPost(textPostId, {
    id: adminId,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(textRes.ok, true);
  assert.equal(textRes.platformPostId, 'urn:li:share:7999000111222');
  assert.equal(capturedBodies[0]['author'], 'urn:li:person:member-julius-123');
  assert.equal(capturedBodies[0]['lifecycleState'], 'PUBLISHED');

  // 4. Duplicate publish guard blocks re-publishing an already published post
  const dupRes = await executePublishPost(textPostId, {
    id: adminId,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.error || '', /already been published/i);

  // 5. Article sync + duplicate article prevention + article publish with thumbnail upload
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://newsplus.ink/api/articles')) {
      return new Response(
        JSON.stringify({
          articles: [
            {
              id: 'art-kigali-01',
              title: 'Kigali Innovation Hub Expands',
              originalUrl: 'https://newsplus.ink/article/art-kigali-01',
              featuredImage: 'https://cdn.newsplus.ink/hub.png',
              summaryShort: 'Regional engineering teams launch new media tooling.',
              category: 'Technology',
              region: 'Rwanda',
              publishedAt: '2026-12-10T10:00:00.000Z',
              mainPublisher: { name: 'News+' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://cdn.newsplus.ink/hub.png') {
      return new Response(TINY_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
      return new Response(
        JSON.stringify({
          value: {
            uploadUrl: 'https://upload.linkedin.example/put/article-thumb',
            image: 'urn:li:image:thumb-001',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://upload.linkedin.example/put/article-thumb') {
      assert.equal(init?.method, 'PUT');
      return new Response(null, { status: 201 });
    }
    if (url === 'https://api.linkedin.com/rest/posts') {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      capturedBodies.push(body);
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:7999000111333' },
      });
    }
    throw new Error(`Unexpected URL in article test: ${url}`);
  }) as typeof fetch;

  const syncRes = await syncNewsPlusArticles(10);
  assert.equal(syncRes.inserted, 1);

  const articleRow = await db.get<{ id: string }>(
    'SELECT id FROM news_articles WHERE external_id = ?',
    ['art-kigali-01'],
  );
  assert.ok(articleRow);

  const firstDraft = await createDraftFromNewsArticle({
    articleId: articleRow.id,
    actorId: adminId,
    actorEmail: 'reberoedu@gmail.com',
    useAi: false,
    accountId,
  });
  assert.equal(firstDraft.duplicate, false);

  const dupDraft = await createDraftFromNewsArticle({
    articleId: articleRow.id,
    actorId: adminId,
    actorEmail: 'reberoedu@gmail.com',
    useAi: false,
    accountId,
  });
  assert.equal(dupDraft.duplicate, true);
  assert.equal(dupDraft.postId, firstDraft.postId);

  await db.run(
    `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
    [nowIso, firstDraft.postId],
  );
  const articlePubRes = await executePublishPost(firstDraft.postId, {
    id: adminId,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(articlePubRes.ok, true);
  const lastArticleContent = capturedBodies[capturedBodies.length - 1]['content'] as {
    media?: { id: string; altText?: string };
    article?: unknown;
  };
  assert.equal(lastArticleContent.media?.id, 'urn:li:image:thumb-001');
  assert.match(lastArticleContent.media?.altText || '', /Kigali Innovation Hub Expands/);
  assert.equal(lastArticleContent.article, undefined);

  // 6. Multi-image local upload post via mocked LinkedIn /rest/images + multiImage payload
  const uploadsDir = getUploadsDir();
  const imgName1 = `test-img-1-${crypto.randomUUID()}.png`;
  const imgName2 = `test-img-2-${crypto.randomUUID()}.png`;
  fs.writeFileSync(path.join(uploadsDir, imgName1), TINY_PNG);
  fs.writeFileSync(path.join(uploadsDir, imgName2), TINY_PNG);

  try {
    const multiPostId = crypto.randomUUID();
    await db.run(
      `INSERT INTO posts (
         id, title, content, hashtags_json, media_urls_json, account_id, platform,
         status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
       ) VALUES (?, 'Photo Gallery', 'Visual update from Kigali.', '[]', ?, ?, 'linkedin',
         'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
      [
        multiPostId,
        JSON.stringify([`/api/uploads/${imgName1}`, `/api/uploads/${imgName2}`]),
        accountId,
        nowIso,
        `idem-${multiPostId}`,
      ],
    );

    let imgCounter = 0;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
        imgCounter += 1;
        return new Response(
          JSON.stringify({
            value: {
              uploadUrl: `https://upload.linkedin.example/put/img-${imgCounter}`,
              image: `urn:li:image:gallery-${imgCounter}`,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://upload.linkedin.example/put/img-')) {
        assert.equal(init?.method, 'PUT');
        return new Response(null, { status: 201 });
      }
      if (url === 'https://api.linkedin.com/rest/posts') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        return new Response(null, {
          status: 201,
          headers: { 'x-restli-id': 'urn:li:share:7999000111444' },
        });
      }
      throw new Error(`Unexpected URL in multiImage test: ${url}`);
    }) as typeof fetch;

    const multiRes = await executePublishPost(multiPostId, {
      id: adminId,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(multiRes.ok, true);
    const multiPayload = capturedBodies[capturedBodies.length - 1]['content'] as {
      multiImage?: { images: Array<{ id: string }> };
    };
    assert.equal(multiPayload.multiImage?.images.length, 2);
  } finally {
    fs.rmSync(path.join(uploadsDir, imgName1), { force: true });
    fs.rmSync(path.join(uploadsDir, imgName2), { force: true });
  }

  // 7. Scheduled worker tick + active heartbeat lease safety + expired lock recovery + expired session cleanup
  const expiredSessionId = crypto.randomUUID();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [expiredSessionId, adminId, `hash-${expiredSessionId}`, new Date(Date.now() - 60_000).toISOString()],
  );

  // 7a. Slow active publication keeps its lease alive via heartbeat and is NOT interrupted by concurrent runWorkerTick()
  const slowActiveId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Slow Active Publish', 'Large media upload in progress.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [slowActiveId, accountId, nowIso, `idem-${slowActiveId}`],
  );

  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/posts') {
      await new Promise((r) => setTimeout(r, 350));
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:7999000111999' },
      });
    }
    throw new Error(`Unexpected URL in slow active publish test: ${url}`);
  }) as typeof fetch;

  const slowPromise = executePublishPost(
    slowActiveId,
    { id: adminId, email: 'reberoedu@gmail.com' },
    { leaseMs: 500, heartbeatIntervalMs: 100 },
  );
  await new Promise((r) => setTimeout(r, 180));
  const midFlightTick = await runWorkerTick();
  assert.equal(midFlightTick.recoveredLocks, 0);

  const slowRes = await slowPromise;
  assert.equal(slowRes.ok, true);
  assert.equal(slowRes.platformPostId, 'urn:li:share:7999000111999');

  // 7b. Truly expired lease lock (crashed worker) is safely transitioned to 'failed' without auto-retry
  const stalePostId = crypto.randomUUID();
  const expiredLeaseIso = new Date(Date.now() - 60 * 1000).toISOString();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at,
       publish_lock_token, publish_lock_owner, publish_lock_heartbeat_at, publish_lock_expires_at,
       idempotency_key, created_by, updated_at
     ) VALUES (?, 'Interrupted Post', 'In-flight before restart', '[]', '[]', ?, 'linkedin',
       'publishing', 0, 1, 'reberoedu@gmail.com', ?, 'dead-lock-token-1', 'cpanel-worker:999', ?, ?, ?, 'reberoedu@gmail.com', ?)`,
    [stalePostId, accountId, nowIso, expiredLeaseIso, expiredLeaseIso, `idem-${stalePostId}`, expiredLeaseIso],
  );

  const dueScheduledId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, scheduled_at, idempotency_key, created_by
     ) VALUES (?, 'Due Scheduled', 'Scheduled Kigali morning dispatch.', '[]', '[]', ?, 'linkedin',
       'scheduled', 0, 1, 'reberoedu@gmail.com', ?, ?, ?, 'reberoedu@gmail.com')`,
    [
      dueScheduledId,
      accountId,
      nowIso,
      new Date(Date.now() - 30_000).toISOString(),
      `idem-${dueScheduledId}`,
    ],
  );

  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/posts') {
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:7999000111555' },
      });
    }
    throw new Error(`Unexpected URL in worker tick test: ${url}`);
  }) as typeof fetch;

  const tickStats = await runWorkerTick();
  assert.equal(tickStats.recoveredLocks, 1);
  assert.equal(tickStats.processed, 1);
  assert.equal(tickStats.succeeded, 1);

  const recoveredPost = await db.get<{ status: string; error_message: string; publish_lock_token: string }>(
    'SELECT status, error_message, publish_lock_token FROM posts WHERE id = ?',
    [stalePostId],
  );
  assert.equal(recoveredPost?.status, 'failed');
  assert.equal(recoveredPost?.publish_lock_token, '');
  assert.match(recoveredPost?.error_message || '', /Publication lease expired/i);

  const expiredSessRow = await db.get<{ id: string }>('SELECT id FROM sessions WHERE id = ?', [
    expiredSessionId,
  ]);
  assert.equal(expiredSessRow, undefined);

  // 8. LinkedIn 401 failure marks account expired, marks post failed, and records permanent publishing_history
  const failPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Will Fail 401', 'Testing expired token handling.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [failPostId, accountId, nowIso, `idem-${failPostId}`],
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: 'Invalid access token' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  const failRes = await executePublishPost(failPostId, {
    id: adminId,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(failRes.ok, false);
  assert.match(failRes.error || '', /Invalid access token/i);

  const accAfter401 = await db.get<{ status: string }>(
    'SELECT status FROM social_accounts WHERE id = ?',
    [accountId],
  );
  assert.equal(accAfter401?.status, 'expired');

  const histFail = await db.get<{ status: string; error_details: string }>(
    `SELECT status, error_details FROM publishing_history WHERE post_id = ?`,
    [failPostId],
  );
  assert.equal(histFail?.status, 'failed');
  assert.match(histFail?.error_details || '', /Invalid access token/i);
});

test('publishing finalization: lock ownership loss prevention and uncertain external outcome safety', async () => {
  const db = await getDb();
  const adminRow = await db.get<{ id: string }>(
    `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
  );
  assert.ok(adminRow);
  const accountRow = await db.get<{ id: string }>(
    `SELECT id FROM social_accounts WHERE platform = 'linkedin' LIMIT 1`,
  );
  assert.ok(accountRow);

  // Restore connected state + fresh encrypted access & refresh tokens
  await db.run(
    `UPDATE social_accounts
     SET status = 'connected', encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?
     WHERE id = ?`,
    [
      encryptSecret('fresh-access-token-lock-test'),
      encryptSecret('fresh-refresh-token-lock-test'),
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      accountRow.id,
    ],
  );

  const nowIso = new Date().toISOString();

  // 1. Lock ownership loss on success path: worker loses lock while LinkedIn request is in-flight
  const lockLostPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Lock Loss Success', 'Testing lock ownership check at finalization.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [lockLostPostId, accountRow.id, nowIso, `idem-${lockLostPostId}`],
  );

  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/posts') {
      // Simulate another worker reclaiming an expired lease mid-flight
      await db.run(
        `UPDATE posts
         SET status = 'failed', error_message = 'Reclaimed by supervisor', publish_lock_token = '', publish_lock_owner = ''
         WHERE id = ?`,
        [lockLostPostId],
      );
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:lost-lock-123' },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  const lockLostRes = await executePublishPost(lockLostPostId, {
    id: adminRow.id,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(lockLostRes.ok, false);
  assert.match(lockLostRes.error || '', /Publishing lock was lost/i);

  const postAfterLockLoss = await db.get<{ status: string; platform_post_id: string }>(
    'SELECT status, platform_post_id FROM posts WHERE id = ?',
    [lockLostPostId],
  );
  assert.equal(postAfterLockLoss?.status, 'failed');
  assert.equal(postAfterLockLoss?.platform_post_id, '');

  const historyAfterLockLoss = await db.query<{ id: string }>(
    'SELECT id FROM publishing_history WHERE post_id = ?',
    [lockLostPostId],
  );
  assert.equal(historyAfterLockLoss.length, 0);

  const lockLostAudit = await db.get<{ action: string }>(
    `SELECT action FROM audit_logs WHERE resource_id = ? AND action = 'post.publish_lock_lost'`,
    [lockLostPostId],
  );
  assert.equal(lockLostAudit?.action, 'post.publish_lock_lost');

  // 2. Lock ownership loss on failure path must NOT insert stale failure history or overwrite another worker
  const lockLostFailPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Lock Loss Failure', 'Testing lock check on error path.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [lockLostFailPostId, accountRow.id, nowIso, `idem-${lockLostFailPostId}`],
  );

  globalThis.fetch = (async () => {
    await db.run(
      `UPDATE posts
       SET status = 'published', platform_post_id = 'urn:li:share:winner-999', publish_lock_token = ''
       WHERE id = ?`,
      [lockLostFailPostId],
    );
    return new Response(JSON.stringify({ message: 'Upstream timeout' }), {
      status: 504,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const lockLostFailRes = await executePublishPost(lockLostFailPostId, {
    id: adminRow.id,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(lockLostFailRes.ok, false);

  const postWinner = await db.get<{ status: string; platform_post_id: string }>(
    'SELECT status, platform_post_id FROM posts WHERE id = ?',
    [lockLostFailPostId],
  );
  assert.equal(postWinner?.status, 'published');
  assert.equal(postWinner?.platform_post_id, 'urn:li:share:winner-999');
  const staleFailHistory = await db.query<{ id: string }>(
    'SELECT id FROM publishing_history WHERE post_id = ?',
    [lockLostFailPostId],
  );
  assert.equal(staleFailHistory.length, 0);

  // 3. Uncertain LinkedIn API outcome (504 / network error): marks failed, never auto-retried by worker
  const uncertainPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Uncertain 504', 'Testing uncertain outcome handling.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [uncertainPostId, accountRow.id, nowIso, `idem-${uncertainPostId}`],
  );

  let linkedinCalls = 0;
  globalThis.fetch = (async () => {
    linkedinCalls += 1;
    return new Response(JSON.stringify({ message: 'Gateway Timeout' }), {
      status: 504,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const uncertainRes = await executePublishPost(uncertainPostId, {
    id: adminRow.id,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(uncertainRes.ok, false);
  assert.match(uncertainRes.error || '', /Uncertain LinkedIn API outcome/i);
  assert.match(uncertainRes.error || '', /Automatic retry is disabled/i);
  assert.equal(linkedinCalls, 1);

  const uncertainPostRow = await db.get<{ status: string; error_message: string }>(
    'SELECT status, error_message FROM posts WHERE id = ?',
    [uncertainPostId],
  );
  assert.equal(uncertainPostRow?.status, 'failed');
  assert.match(uncertainPostRow?.error_message || '', /Uncertain LinkedIn API outcome/i);

  // Worker tick must NOT automatically retry the uncertain failed post
  const tickAfterUncertain = await runWorkerTick();
  assert.equal(tickAfterUncertain.processed, 0);
  assert.equal(linkedinCalls, 1);
});

test('atomic publishing finalization: transaction commit, history insert rollback, concurrent finalization, and Postgres transaction contract', async () => {
  const db = await getDb();
  const adminRow = await db.get<{ id: string }>(
    `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
  );
  assert.ok(adminRow);
  const accountRow = await db.get<{ id: string }>(
    `SELECT id FROM social_accounts WHERE platform = 'linkedin' LIMIT 1`,
  );
  assert.ok(accountRow);

  await db.run(
    `UPDATE social_accounts
     SET status = 'connected', encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?
     WHERE id = ?`,
    [
      encryptSecret('fresh-access-token-atomic-test'),
      encryptSecret('fresh-refresh-token-atomic-test'),
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      accountRow.id,
    ],
  );

  const nowIso = new Date().toISOString();

  // 1. Successful atomic finalization commits both posts update and publishing_history insert
  const atomicSuccessId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Atomic Success', 'Testing single-transaction finalization.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [atomicSuccessId, accountRow.id, nowIso, `idem-${atomicSuccessId}`],
  );

  globalThis.fetch = (async () =>
    new Response(null, {
      status: 201,
      headers: { 'x-restli-id': 'urn:li:share:atomic-success-001' },
    })) as typeof fetch;

  const successRes = await executePublishPost(atomicSuccessId, {
    id: adminRow.id,
    email: 'reberoedu@gmail.com',
  });
  assert.equal(successRes.ok, true);
  assert.equal(successRes.platformPostId, 'urn:li:share:atomic-success-001');

  const postAfterAtomic = await db.get<{
    status: string;
    platform_post_id: string;
    publish_lock_token: string;
    published_at: string | null;
  }>(
    'SELECT status, platform_post_id, publish_lock_token, published_at FROM posts WHERE id = ?',
    [atomicSuccessId],
  );
  assert.equal(postAfterAtomic?.status, 'published');
  assert.equal(postAfterAtomic?.platform_post_id, 'urn:li:share:atomic-success-001');
  assert.equal(postAfterAtomic?.publish_lock_token, '');
  assert.ok(postAfterAtomic?.published_at);

  const histAfterAtomic = await db.query<{ status: string; platform_post_id: string }>(
    'SELECT status, platform_post_id FROM publishing_history WHERE post_id = ?',
    [atomicSuccessId],
  );
  assert.equal(histAfterAtomic.length, 1);
  assert.equal(histAfterAtomic[0].status, 'published');
  assert.equal(histAfterAtomic[0].platform_post_id, 'urn:li:share:atomic-success-001');

  // 2. History insertion failure rolls back the post status update and NEVER triggers a second LinkedIn publish
  const rollbackPostId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by
     ) VALUES (?, 'Rollback Test', 'Testing rollback when history insert fails.', '[]', '[]', ?, 'linkedin',
       'approved', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com')`,
    [rollbackPostId, accountRow.id, nowIso, `idem-${rollbackPostId}`],
  );

  const triggerName = `fail_hist_${rollbackPostId.replace(/-/g, '')}`;
  await db.exec(
    `CREATE TRIGGER ${triggerName}
     BEFORE INSERT ON publishing_history
     WHEN NEW.post_id = '${rollbackPostId}'
     BEGIN
       SELECT RAISE(ABORT, 'simulated history insert failure');
     END;`,
  );

  let rollbackFetchCount = 0;
  try {
    globalThis.fetch = (async () => {
      rollbackFetchCount += 1;
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:rolled-back-002' },
      });
    }) as typeof fetch;

    const rollbackRes = await executePublishPost(rollbackPostId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(rollbackRes.ok, false);
    assert.match(rollbackRes.error || '', /rolled back/i);
    assert.match(rollbackRes.error || '', /Automatic retry is disabled/i);
    assert.equal(rollbackFetchCount, 1);

    const postAfterRollback = await db.get<{
      status: string;
      platform_post_id: string;
      published_at: string | null;
      publish_lock_token: string;
    }>(
      'SELECT status, platform_post_id, published_at, publish_lock_token FROM posts WHERE id = ?',
      [rollbackPostId],
    );
    assert.equal(postAfterRollback?.status, 'publishing');
    assert.equal(postAfterRollback?.platform_post_id, '');
    assert.equal(postAfterRollback?.published_at, null);
    assert.notEqual(postAfterRollback?.publish_lock_token, '');

    const histAfterRollback = await db.query<{ id: string }>(
      'SELECT id FROM publishing_history WHERE post_id = ?',
      [rollbackPostId],
    );
    assert.equal(histAfterRollback.length, 0);

    const rollbackAudit = await db.get<{ action: string; details: string }>(
      `SELECT action, details FROM audit_logs WHERE resource_id = ? AND action = 'post.finalization_rolled_back'`,
      [rollbackPostId],
    );
    assert.equal(rollbackAudit?.action, 'post.finalization_rolled_back');
    assert.match(rollbackAudit?.details || '', /urn:li:share:rolled-back-002/);
  } finally {
    await db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
  }

  // Subsequent worker tick must NOT automatically re-publish after DB rollback
  const tickAfterRollback = await runWorkerTick();
  assert.equal(tickAfterRollback.processed, 0);
  assert.equal(rollbackFetchCount, 1);

  // Clean up rolled-back post lock so subsequent tests remain isolated
  await db.run(
    `UPDATE posts SET status = 'failed', publish_lock_token = '', publish_lock_owner = '' WHERE id = ?`,
    [rollbackPostId],
  );

  // 3. Concurrent finalization attempts with the same lock token: exactly one wins, others get lock_lost
  const concurrentPostId = crypto.randomUUID();
  const concurrentLockToken = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by,
       publish_lock_token, publish_lock_owner, publish_lock_heartbeat_at, publish_lock_expires_at
     ) VALUES (?, 'Concurrent Finalize', 'Testing concurrent transaction serialization.', '[]', '[]', ?, 'linkedin',
       'publishing', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com',
       ?, 'worker-test', ?, ?)`,
    [
      concurrentPostId,
      accountRow.id,
      nowIso,
      `idem-${concurrentPostId}`,
      concurrentLockToken,
      nowIso,
      new Date(Date.now() + 60_000).toISOString(),
    ],
  );

  const concurrentOutcomes = await Promise.all(
    [0, 1, 2].map(() =>
      finalizePublishedPost(db, {
        postId: concurrentPostId,
        accountId: accountRow.id,
        accountDisplayName: 'Julius Musoni',
        commentary: 'Concurrent Finalize body',
        articleUrl: '',
        articleTitle: '',
        approvedBy: 'reberoedu@gmail.com',
        platformPostId: 'urn:li:share:concurrent-winner',
        lockToken: concurrentLockToken,
      }),
    ),
  );
  const winners = concurrentOutcomes.filter((o) => o.ok);
  const losers = concurrentOutcomes.filter((o) => !o.ok);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 2);
  for (const loser of losers) {
    assert.equal(loser.ok, false);
    if (!loser.ok) {
      assert.equal(loser.reason, 'lock_lost');
    }
  }

  const concurrentHistory = await db.query<{ id: string }>(
    'SELECT id FROM publishing_history WHERE post_id = ?',
    [concurrentPostId],
  );
  assert.equal(concurrentHistory.length, 1);

  // 4. Direct PostgresDbClient transaction contract verification (pinned PoolClient, $1..$n SQL, COMMIT vs ROLLBACK)
  const executedPgQueries: Array<{ sql: string; params?: unknown[] }> = [];
  let releaseCalls = 0;
  let simulateHistoryFail = false;
  const fakePool = {
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        executedPgQueries.push({ sql, params });
        if (sql.includes('INSERT INTO publishing_history') && simulateHistoryFail) {
          throw new Error('simulated pg constraint violation');
        }
        if (sql.includes('UPDATE posts')) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {
        releaseCalls += 1;
      },
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
    end: async () => {},
  } as unknown as Pool;

  const pgClient = new PostgresDbClient('postgresql://mock:mock@127.0.0.1:5432/mock', fakePool);
  const pgOk = await finalizePublishedPost(pgClient, {
    postId: 'pg-post-1',
    accountId: 'pg-acc-1',
    accountDisplayName: 'PG Author',
    commentary: 'PG post text',
    articleUrl: '',
    articleTitle: '',
    approvedBy: 'reberoedu@gmail.com',
    platformPostId: 'urn:li:share:pg-1',
    lockToken: 'pg-lock-1',
  });
  assert.equal(pgOk.ok, true);
  assert.equal(releaseCalls, 1);
  assert.equal(executedPgQueries[0]?.sql, 'BEGIN');
  assert.match(
    executedPgQueries[1]?.sql || '',
    /UPDATE posts[\s\S]*is_paused = \$5[\s\S]*WHERE id = \$7 AND status = 'publishing' AND publish_lock_token = \$8/,
  );
  assert.equal(executedPgQueries[1]?.params?.[4], false);
  assert.match(executedPgQueries[2]?.sql || '', /INSERT INTO publishing_history[\s\S]*VALUES \(\$1, \$2/);
  assert.equal(executedPgQueries[3]?.sql, 'COMMIT');

  executedPgQueries.length = 0;
  simulateHistoryFail = true;
  await assert.rejects(
    () =>
      finalizePublishedPost(pgClient, {
        postId: 'pg-post-2',
        accountId: 'pg-acc-1',
        accountDisplayName: 'PG Author',
        commentary: 'PG rollback text',
        articleUrl: '',
        articleTitle: '',
        approvedBy: 'reberoedu@gmail.com',
        platformPostId: 'urn:li:share:pg-2',
        lockToken: 'pg-lock-2',
      }),
    /simulated pg constraint violation/,
  );
  assert.equal(releaseCalls, 2);
  assert.equal(executedPgQueries[0]?.sql, 'BEGIN');
  assert.match(executedPgQueries[1]?.sql || '', /UPDATE posts/);
  assert.match(executedPgQueries[2]?.sql || '', /INSERT INTO publishing_history/);
  assert.equal(executedPgQueries[3]?.sql, 'ROLLBACK');
});

test('SQLite connection serialization: concurrent transactions, mid-transaction ordinary queries/writes, rollback isolation, nested SAVEPOINTs, and publishing finalization', async () => {
  const isoDbPath = path.join(tempDir, `sqlite-concurrency-${crypto.randomUUID()}.db`);
  const isoDb = await SqliteDbClient.open(isoDbPath);
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  try {
    await isoDb.exec(`CREATE TABLE kv_items (id TEXT PRIMARY KEY, val TEXT NOT NULL);`);

    // 1. Two concurrent transactions execute strictly sequentially without interleaving
    const timeline: string[] = [];
    const tx1 = isoDb.transaction(async (tx) => {
      timeline.push('tx1:start');
      await tx.run(`INSERT INTO kv_items (id, val) VALUES ('t1-a', 'one')`);
      await pause(25);
      await tx.run(`INSERT INTO kv_items (id, val) VALUES ('t1-b', 'two')`);
      timeline.push('tx1:end');
      return 'tx1-done';
    });
    const tx2 = isoDb.transaction(async (tx) => {
      timeline.push('tx2:start');
      const rows = await tx.query<{ id: string }>(`SELECT id FROM kv_items ORDER BY id`);
      await tx.run(`INSERT INTO kv_items (id, val) VALUES ('t2-count', ?)`, [String(rows.length)]);
      timeline.push('tx2:end');
      return rows.length;
    });

    const [tx1Res, tx2Count] = await Promise.all([tx1, tx2]);
    assert.equal(tx1Res, 'tx1-done');
    assert.equal(tx2Count, 2);
    assert.deepEqual(timeline, ['tx1:start', 'tx1:end', 'tx2:start', 'tx2:end']);

    // 2. Ordinary query & get arriving while a transaction is open must wait until tx finishes
    //    (cannot read uncommitted dirty data if tx rolls back, and sees committed data only after COMMIT)
    let txCommitOrder: string[] = [];
    let midTxQueryDone = false;
    const commitTx = isoDb.transaction(async (tx) => {
      txCommitOrder.push('tx:begin');
      await tx.run(`INSERT INTO kv_items (id, val) VALUES ('committed-item', 'visible-after-commit')`);
      await pause(30);
      assert.equal(midTxQueryDone, false);
      txCommitOrder.push('tx:commit');
    });

    // Give commitTx a tick to enter and hold the connection lock, then issue ordinary query/get
    await pause(5);
    const queuedQueryPromise = isoDb
      .query<{ id: string; val: string }>(`SELECT id, val FROM kv_items WHERE id = 'committed-item'`)
      .then((rows) => {
        midTxQueryDone = true;
        txCommitOrder.push('query:done');
        return rows;
      });
    const queuedGetPromise = isoDb
      .get<{ val: string }>(`SELECT val FROM kv_items WHERE id = 'committed-item'`)
      .then((row) => {
        txCommitOrder.push('get:done');
        return row;
      });

    const [, queriedRows, gotRow] = await Promise.all([commitTx, queuedQueryPromise, queuedGetPromise]);
    assert.equal(queriedRows.length, 1);
    assert.equal(queriedRows[0]?.val, 'visible-after-commit');
    assert.equal(gotRow?.val, 'visible-after-commit');
    assert.deepEqual(txCommitOrder, ['tx:begin', 'tx:commit', 'query:done', 'get:done']);

    // 3. Ordinary write (run & exec) arriving during an open transaction that later ROLLS BACK:
    //    the rollback must undo ONLY the transaction writes, never the queued ordinary writes!
    const rollbackTimeline: string[] = [];
    let ordinaryWriteRanDuringTx = false;

    const failingTx = isoDb.transaction(async (tx) => {
      rollbackTimeline.push('failtx:begin');
      await tx.run(`INSERT INTO kv_items (id, val) VALUES ('should-rollback', 'dirty')`);
      await pause(30);
      assert.equal(ordinaryWriteRanDuringTx, false);
      rollbackTimeline.push('failtx:throwing');
      throw new Error('intentional rollback');
    });

    await pause(5);
    const midTxDirtyRead = isoDb.get<{ val: string }>(
      `SELECT val FROM kv_items WHERE id = 'should-rollback'`,
    );
    const midTxOrdinaryRun = isoDb
      .run(`INSERT INTO kv_items (id, val) VALUES ('ordinary-run-after-rollback', 'persisted')`)
      .then((res) => {
        ordinaryWriteRanDuringTx = true;
        rollbackTimeline.push('ordinary-run:done');
        return res;
      });
    const midTxOrdinaryExec = isoDb
      .exec(`INSERT INTO kv_items (id, val) VALUES ('ordinary-exec-after-rollback', 'persisted-exec')`)
      .then(() => {
        rollbackTimeline.push('ordinary-exec:done');
      });

    await assert.rejects(() => failingTx, /intentional rollback/);
    const [dirtyReadRow, runRes] = await Promise.all([
      midTxDirtyRead,
      midTxOrdinaryRun,
      midTxOrdinaryExec,
    ]);
    assert.equal(dirtyReadRow, undefined);
    assert.equal(runRes.changes, 1);
    assert.deepEqual(rollbackTimeline, [
      'failtx:begin',
      'failtx:throwing',
      'ordinary-run:done',
      'ordinary-exec:done',
    ]);

    const ordinaryRows = await isoDb.query<{ id: string; val: string }>(
      `SELECT id, val FROM kv_items WHERE id IN ('should-rollback', 'ordinary-run-after-rollback', 'ordinary-exec-after-rollback') ORDER BY id`,
    );
    assert.deepEqual(
      ordinaryRows.map((r) => ({ id: r.id, val: r.val })),
      [
        { id: 'ordinary-exec-after-rollback', val: 'persisted-exec' },
        { id: 'ordinary-run-after-rollback', val: 'persisted' },
      ],
    );

    // 4. Nested transactions: preserve inner execution without deadlock and isolate caught SAVEPOINT rollbacks
    await isoDb.transaction(async (outer) => {
      await outer.run(`INSERT INTO kv_items (id, val) VALUES ('outer-before', 'ok')`);

      await outer.transaction(async (inner) => {
        await inner.run(`INSERT INTO kv_items (id, val) VALUES ('inner-committed', 'ok')`);
      });

      await assert.rejects(
        () =>
          outer.transaction(async (inner) => {
            await inner.run(`INSERT INTO kv_items (id, val) VALUES ('inner-rolled-back', 'bad')`);
            throw new Error('nested inner failure');
          }),
        /nested inner failure/,
      );

      await outer.run(`INSERT INTO kv_items (id, val) VALUES ('outer-after', 'ok')`);
    });

    const nestedResults = await isoDb.query<{ id: string }>(
      `SELECT id FROM kv_items WHERE id IN ('outer-before', 'inner-committed', 'inner-rolled-back', 'outer-after') ORDER BY id`,
    );
    assert.deepEqual(
      nestedResults.map((r) => r.id),
      ['inner-committed', 'outer-after', 'outer-before'],
    );

    // Uncaught nested error rolls back the entire outer transaction
    await assert.rejects(
      () =>
        isoDb.transaction(async (outer) => {
          await outer.run(`INSERT INTO kv_items (id, val) VALUES ('outer-will-rollback', 'bad')`);
          await outer.transaction(async (inner) => {
            await inner.run(`INSERT INTO kv_items (id, val) VALUES ('inner-will-rollback', 'bad')`);
            throw new Error('uncaught nested abort');
          });
        }),
      /uncaught nested abort/,
    );
    const abortedNested = await isoDb.query<{ id: string }>(
      `SELECT id FROM kv_items WHERE id IN ('outer-will-rollback', 'inner-will-rollback')`,
    );
    assert.equal(abortedNested.length, 0);
  } finally {
    await isoDb.close();
  }

  // 5. Publishing finalization + history insertion with concurrent ordinary DB reads/writes on shared app DB
  const appDb = await getDb();
  const accountRow = await appDb.get<{ id: string }>(
    `SELECT id FROM social_accounts WHERE platform = 'linkedin' LIMIT 1`,
  );
  assert.ok(accountRow);

  const postId = crypto.randomUUID();
  const lockToken = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await appDb.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, account_id, platform,
       status, ai_generated, approval_required, approved_by, approved_at, idempotency_key, created_by,
       publish_lock_token, publish_lock_owner, publish_lock_heartbeat_at, publish_lock_expires_at
     ) VALUES (?, 'Serialized Finalize', 'Testing finalization under concurrent DB ops.', '[]', '[]', ?, 'linkedin',
       'publishing', 0, 1, 'reberoedu@gmail.com', ?, ?, 'reberoedu@gmail.com',
       ?, 'worker-serialization', ?, ?)`,
    [
      postId,
      accountRow.id,
      nowIso,
      `idem-${postId}`,
      lockToken,
      nowIso,
      new Date(Date.now() + 60_000).toISOString(),
    ],
  );

  const [finalizeRes, readAfterRes, concurrentWriteRes] = await Promise.all([
    finalizePublishedPost(appDb, {
      postId,
      accountId: accountRow.id,
      accountDisplayName: 'Julius Musoni',
      commentary: 'Serialized Finalize body',
      articleUrl: '',
      articleTitle: '',
      approvedBy: 'reberoedu@gmail.com',
      platformPostId: 'urn:li:share:serialized-finalize-01',
      lockToken,
    }),
    appDb.get<{ status: string; platform_post_id: string }>(
      'SELECT status, platform_post_id FROM posts WHERE id = ?',
      [postId],
    ),
    appDb.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, ip_address, created_at)
       VALUES (?, 'system', 'scheduler@newsplus.ink', 'test.concurrent_ordinary_write', 'post', ?, 'concurrent op', '', ?)`,
      [crypto.randomUUID(), postId, nowIso],
    ),
  ]);

  assert.equal(finalizeRes.ok, true);
  assert.equal(concurrentWriteRes.changes, 1);
  assert.equal(readAfterRes?.status, 'published');
  assert.equal(readAfterRes?.platform_post_id, 'urn:li:share:serialized-finalize-01');

  const histRows = await appDb.query<{ status: string; platform_post_id: string }>(
    'SELECT status, platform_post_id FROM publishing_history WHERE post_id = ?',
    [postId],
  );
  assert.equal(histRows.length, 1);
  assert.equal(histRows[0]?.status, 'published');
  assert.equal(histRows[0]?.platform_post_id, 'urn:li:share:serialized-finalize-01');
});

test('Admin Settings API: RBAC, secret encryption/masking, KEK-wrapped DEK rotation, session rotation, SQLITE_PATH guards, OAuth callback, and News+ retrieval', async () => {
  const realFetch = originalFetch;
  const app = await createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const httpCall = async (
    route: string,
    opts: {
      method?: string;
      cookie?: string;
      body?: unknown;
      origin?: string;
    } = {},
  ) => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.method && opts.method !== 'GET') {
      headers['Origin'] = opts.origin ?? baseUrl;
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await realFetch(`${baseUrl}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: 'manual',
    });
    const setCookies =
      typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    const text = await resp.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: resp.status, json, text, setCookies };
  };

  try {
    const db = await getDb();

    // Create editor and viewer users alongside seeded admin (reberoedu@gmail.com / ReberoAdmin#2026)
    const editorId = crypto.randomUUID();
    const viewerId = crypto.randomUUID();
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, 'editor@newsplus.ink', 'News Editor', 'editor', ?, 1)`,
      [editorId, await hashPassword('EditorPass#2026')],
    );
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, 'viewer@newsplus.ink', 'News Viewer', 'viewer', ?, 1)`,
      [viewerId, await hashPassword('ViewerPass#2026')],
    );

    // 1. Unauthenticated requests blocked with 401
    const unauthSettings = await httpCall('/api/admin/settings');
    assert.equal(unauthSettings.status, 401);

    // 2. Editor & Viewer blocked with 403
    const editorLogin = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'editor@newsplus.ink', password: 'EditorPass#2026' },
    });
    assert.equal(editorLogin.status, 200);
    const editorCookie = editorLogin.setCookies.map((c) => c.split(';')[0]).join('; ');

    const viewerLogin = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'viewer@newsplus.ink', password: 'ViewerPass#2026' },
    });
    assert.equal(viewerLogin.status, 200);
    const viewerCookie = viewerLogin.setCookies.map((c) => c.split(';')[0]).join('; ');

    for (const cookie of [editorCookie, viewerCookie]) {
      assert.equal((await httpCall('/api/admin/settings', { cookie })).status, 403);
      assert.equal(
        (
          await httpCall('/api/admin/settings/APP_URL', {
            method: 'PUT',
            cookie,
            body: { value: 'https://evil.example', confirmSwitch: true },
          })
        ).status,
        403,
      );
      assert.equal(
        (await httpCall('/api/admin/test/newsplus', { method: 'POST', cookie, body: {} })).status,
        403,
      );
      assert.equal(
        (await httpCall('/api/admin/test/gemini', { method: 'POST', cookie, body: {} })).status,
        403,
      );
      assert.equal(
        (await httpCall('/api/admin/test/linkedin', { method: 'POST', cookie, body: {} })).status,
        403,
      );
      assert.equal(
        (
          await httpCall('/api/admin/settings/ADMIN_PASSCODE', {
            method: 'PUT',
            cookie,
            body: { value: 'UnauthorizedPass#2026' },
          })
        ).status,
        403,
      );
    }
    assert.equal(
      (
        await httpCall('/api/admin/settings/ADMIN_PASSCODE', {
          method: 'PUT',
          body: { value: 'UnauthPass#2026' },
        })
      ).status,
      401,
    );

    // 3. Log in as Admin
    const adminLogin = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: 'ReberoAdmin#2026' },
    });
    assert.equal(adminLogin.status, 200);
    let adminCookie = adminLogin.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 4. Reject invalid inputs (invalid LinkedIn version, XSS APP_URL, loopback SSRF NEWSPLUS_API_BASE)
    const badVer = await httpCall('/api/admin/settings/LINKEDIN_API_VERSION', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: '202501' },
    });
    assert.equal(badVer.status, 400);

    const badAppUrl = await httpCall('/api/admin/settings/APP_URL', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: 'javascript:alert(1)', confirmSwitch: true },
    });
    assert.equal(badAppUrl.status, 400);

    const badNewsUrl = await httpCall('/api/admin/settings/NEWSPLUS_API_BASE', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: 'http://127.0.0.1:8080' },
    });
    assert.equal(badNewsUrl.status, 400);

    // 5. Save real Admin Settings & verify encryption at rest + masking in API response
    const liSecretPlain = 'li-client-secret-top-secret-98765';
    const fbSecretPlain = 'fb-app-secret-top-secret-54321';

    assert.equal(
      (
        await httpCall('/api/admin/settings/APP_URL', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: baseUrl, confirmSwitch: true },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await httpCall('/api/admin/settings/LINKEDIN_CLIENT_ID', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: '77mockclientid99' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await httpCall('/api/admin/settings/LINKEDIN_CLIENT_SECRET', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: liSecretPlain },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await httpCall('/api/admin/settings/LINKEDIN_API_VERSION', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: '202604' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await httpCall('/api/admin/settings/FACEBOOK_APP_SECRET', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: fbSecretPlain },
        })
      ).status,
      200,
    );
    // Removed GEMINI_API_KEY must be rejected cleanly
    assert.equal(
      (
        await httpCall('/api/admin/settings/GEMINI_API_KEY', {
          method: 'PUT',
          cookie: adminCookie,
          body: { value: 'AIzaSyRemoved' },
        })
      ).status,
      400,
    );

    const settingsResp = await httpCall('/api/admin/settings', { cookie: adminCookie });
    assert.equal(settingsResp.status, 200);
    assert.equal(settingsResp.text.includes(liSecretPlain), false);
    assert.equal(settingsResp.text.includes(fbSecretPlain), false);
    assert.equal(settingsResp.text.includes('GEMINI_API_KEY'), false);

    // Verify encrypted DB values at rest
    const dbLiSecret = await db.get<{ value: string; is_secret: number }>(
      `SELECT value, is_secret FROM system_settings WHERE key = 'LINKEDIN_CLIENT_SECRET'`,
    );
    assert.equal(dbLiSecret?.is_secret, 1);
    assert.equal(dbLiSecret?.value.startsWith('v1:'), true);
    assert.equal(dbLiSecret?.value.includes(liSecretPlain), false);

    // 6. Persist across simulated cold restart (closeDb + reset cache + hydrate)
    await closeDb();
    resetRuntimeConfigForTesting();
    await getDb();
    await hydrateRuntimeConfigCache();

    const afterRestartResp = await httpCall('/api/admin/settings', { cookie: adminCookie });
    assert.equal(afterRestartResp.status, 200);
    const settingsArray = afterRestartResp.json?.['settings'] as Array<Record<string, unknown>>;
    const verItem = settingsArray.find((s) => s['key'] === 'LINKEDIN_API_VERSION');
    assert.equal(verItem?.['value'], '202604');
    assert.equal(verItem?.['source'], 'admin');
    assert.equal(decryptSecret((await (await getDb()).get<{ value: string }>(`SELECT value FROM system_settings WHERE key = 'FACEBOOK_APP_SECRET'`))!.value), fbSecretPlain);

    // 7. KEK-wrapped TOKEN_ENCRYPTION_KEY & safe atomic DEK rotation
    const preRotAcc = await (await getDb()).get<{
      encrypted_access_token: string;
      encrypted_refresh_token: string;
    }>(`SELECT encrypted_access_token, encrypted_refresh_token FROM social_accounts WHERE platform = 'linkedin' LIMIT 1`);
    assert.ok(preRotAcc);
    const expectedAccessBeforeRotation = decryptSecret(preRotAcc.encrypted_access_token);
    const expectedRefreshBeforeRotation = decryptSecret(preRotAcc.encrypted_refresh_token);

    const newDekHex = crypto.randomBytes(32).toString('hex');
    const rotateRes = await httpCall('/api/admin/settings/TOKEN_ENCRYPTION_KEY', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: newDekHex, confirmSwitch: true },
    });
    assert.equal(rotateRes.status, 200);
    assert.equal(rotateRes.text.includes(newDekHex), false);

    const bootCfg = readBootstrapConfig();
    assert.equal(Boolean(bootCfg.wrappedTokenEncryptionKey?.startsWith('kek1:')), true);
    assert.equal(fs.existsSync(getBootstrapConfigPath()), true);
    assert.equal(fs.existsSync(getKekFilePath()), true);
    assert.equal(fs.statSync(getBootstrapConfigPath()).mode & 0o777, 0o600);
    assert.equal(fs.statSync(getKekFilePath()).mode & 0o777, 0o600);

    // Secrets & ALL social_accounts tokens (access + refresh) must still decrypt cleanly after rotation + restart!
    await closeDb();
    resetRuntimeConfigForTesting();
    await getDb();
    await hydrateRuntimeConfigCache();
    const dbAfterRot = await getDb();
    const reEncryptedFb = await dbAfterRot.get<{ value: string }>(
      `SELECT value FROM system_settings WHERE key = 'FACEBOOK_APP_SECRET'`,
    );
    const reEncryptedLi = await dbAfterRot.get<{ value: string }>(
      `SELECT value FROM system_settings WHERE key = 'LINKEDIN_CLIENT_SECRET'`,
    );
    const reEncryptedAcc = await dbAfterRot.get<{
      encrypted_access_token: string;
      encrypted_refresh_token: string;
    }>(`SELECT encrypted_access_token, encrypted_refresh_token FROM social_accounts WHERE platform = 'linkedin' LIMIT 1`);
    assert.equal(decryptSecret(reEncryptedFb!.value), fbSecretPlain);
    assert.equal(decryptSecret(reEncryptedLi!.value), liSecretPlain);
    assert.equal(decryptSecret(reEncryptedAcc!.encrypted_access_token), expectedAccessBeforeRotation);
    assert.equal(decryptSecret(reEncryptedAcc!.encrypted_refresh_token), expectedRefreshBeforeRotation);

    // Also test failed rotation rollback safety if an existing token is corrupted
    const corruptAccId = crypto.randomUUID();
    const existingAdmin = await dbAfterRot.get<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
    );
    await dbAfterRot.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, status, connected_by)
       VALUES (?, 'linkedin', 'personal', 'corrupt-sub', 'Corrupt Acc', 'v1:bad:bad:bad', 'expired', ?)`,
      [corruptAccId, existingAdmin!.id],
    );
    await assert.rejects(() =>
      rotateTokenEncryptionKey(undefined, true, { id: existingAdmin!.id, email: 'reberoedu@gmail.com' }),
    );
    // Clean up corrupt row and ensure previous key still decrypts FACEBOOK_APP_SECRET intact
    await dbAfterRot.run('DELETE FROM social_accounts WHERE id = ?', [corruptAccId]);
    assert.equal(decryptSecret(reEncryptedFb!.value), fbSecretPlain);

    // 8. SESSION_SECRET rotation invalidates previous session cookie
    const oldAdminCookie = adminCookie;
    const sessRotate = await httpCall('/api/admin/settings/SESSION_SECRET', {
      method: 'PUT',
      cookie: oldAdminCookie,
      body: { generate: true, confirmSwitch: true },
    });
    assert.equal(sessRotate.status, 200);
    assert.equal(sessRotate.json?.['sessionRotated'], true);
    // Old cookie must fail with 401
    assert.equal((await httpCall('/api/admin/settings', { cookie: oldAdminCookie })).status, 401);
    // New cookie returned by rotation works
    adminCookie = sessRotate.setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.equal((await httpCall('/api/admin/settings', { cookie: adminCookie })).status, 200);

    // 9. SQLITE_PATH safe inspection, confirmation guard, & restart-required state (never mutates live DB)
    const stagedSqliteTarget = path.join(tempDir, 'staged-next.db');
    const inspectRes = await httpCall('/api/admin/settings/sqlite/inspect', {
      method: 'POST',
      cookie: adminCookie,
      body: { path: stagedSqliteTarget },
    });
    assert.equal(inspectRes.status, 200);
    assert.equal((inspectRes.json?.['inspection'] as Record<string, unknown>)['valid'], true);
    assert.equal((inspectRes.json?.['inspection'] as Record<string, unknown>)['fileExists'], false);

    // Reject without confirmation
    const unconfirmedSqlite = await httpCall('/api/admin/settings/SQLITE_PATH', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: stagedSqliteTarget },
    });
    assert.equal(unconfirmedSqlite.status, 400);

    // Stage with confirmation -> marks pendingRestart=true, does NOT create file prematurely
    const confirmedSqlite = await httpCall('/api/admin/settings/SQLITE_PATH', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: stagedSqliteTarget, confirmSwitch: true },
    });
    assert.equal(confirmedSqlite.status, 200);
    assert.equal(confirmedSqlite.json?.['pendingRestart'], true);
    assert.equal(fs.existsSync(stagedSqliteTarget), false);
    assert.equal(inspectSqliteTargetPath(stagedSqliteTarget).sameAsActive, false);

    // Reset SQLITE_PATH override so subsequent tests stay on tempDbPath
    const resetSqlite = await httpCall('/api/admin/settings/SQLITE_PATH/reset', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(resetSqlite.status, 200);

    // 10. ADMIN_PASSCODE scrypt hashing & login verification
    const newPasscode = 'KigaliAdmin#2027!';
    const passUpdate = await httpCall('/api/admin/settings/ADMIN_PASSCODE', {
      method: 'PUT',
      cookie: adminCookie,
      body: { value: newPasscode },
    });
    assert.equal(passUpdate.status, 200);
    assert.equal(passUpdate.text.includes(newPasscode), false);
    const dbPassRow = await dbAfterRot.get<{ value: string }>(
      `SELECT value FROM system_settings WHERE key = 'ADMIN_PASSCODE'`,
    );
    assert.equal(dbPassRow?.value.startsWith('scrypt:'), true);

    const oldPassFail = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: 'ReberoAdmin#2026' },
    });
    assert.equal(oldPassFail.status, 401);

    const newPassOk = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: newPasscode },
    });
    assert.equal(newPassOk.status, 200);
    adminCookie = newPassOk.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 11. News+ connectivity test (failed then reachable) + News+ /api/articles retrieval
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://newsplus.ink/api/articles')) {
        return new Response('Upstream error', { status: 503 });
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const newsFail = await httpCall('/api/admin/test/newsplus', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(newsFail.status, 200);
    assert.equal((newsFail.json?.['diagnostic'] as Record<string, unknown>)['status'], 'connection_failed');

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://newsplus.ink/api/articles')) {
        return new Response(
          JSON.stringify({ articles: [{ id: 'ping-1', title: 'Rwanda Tech Summit' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const newsOk = await httpCall('/api/admin/test/newsplus', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(newsOk.status, 200);
    assert.equal((newsOk.json?.['diagnostic'] as Record<string, unknown>)['status'], 'connected');
    assert.equal((newsOk.json?.['diagnostic'] as Record<string, unknown>)['serviceReachable'], true);

    const articlesRes = await httpCall('/api/articles', { cookie: adminCookie });
    assert.equal(articlesRes.status, 200);
    assert.equal(Array.isArray(articlesRes.json?.['articles']), true);
    assert.equal((articlesRes.json?.['articles'] as unknown[]).length >= 1, true);

    // 12. LinkedIn OAuth HTTP flow (/api/linkedin/auth-url -> /auth/callback -> /api/admin/test/linkedin)
    //     Mock ONLY LinkedIn token & userinfo exchange; never publish any LinkedIn post!
    const authUrlRes = await httpCall('/api/linkedin/auth-url', { cookie: adminCookie });
    assert.equal(authUrlRes.status, 200);
    const authorizeUrl = new URL(String(authUrlRes.json?.['url']));
    assert.equal(authorizeUrl.searchParams.get('client_id'), '77mockclientid99');
    const oauthState = authorizeUrl.searchParams.get('state') || '';
    const oauthNonceCookie = authUrlRes.setCookies
      .find((c) => c.startsWith('linkedin_oauth_nonce='))!
      .split(';')[0];

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url === 'https://www.linkedin.com/oauth/v2/accessToken') {
        return new Response(
          JSON.stringify({
            access_token: 'mock-oauth-live-access-token',
            expires_in: 5184000,
            refresh_token: 'mock-oauth-refresh-token',
            scope: 'openid profile email w_member_social',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.linkedin.com/v2/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'julius-oauth-sub-999',
            name: 'Julius Musoni',
            email: 'reberoedu@gmail.com',
            picture: '',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const cbRes = await httpCall(
      `/auth/callback?code=mock-auth-code&state=${encodeURIComponent(oauthState)}`,
      { cookie: `${adminCookie}; ${oauthNonceCookie}` },
    );
    assert.equal(cbRes.status, 200);
    assert.match(cbRes.text, /OAUTH_AUTH_SUCCESS/);

    // Verify Test LinkedIn Connection endpoint hits /v2/userinfo cleanly and reports connected
    const liTestRes = await httpCall('/api/admin/test/linkedin', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(liTestRes.status, 200);
    const liDiag = liTestRes.json?.['diagnostic'] as Record<string, unknown>;
    assert.equal(liDiag['status'], 'connected');
    assert.equal(liDiag['accountConnected'], true);
    assert.equal(liDiag['serviceReachable'], true);

    // 13. Removed Gemini diagnostic endpoint returns 404
    const gemRemovedRes = await httpCall('/api/admin/test/gemini', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(gemRemovedRes.status, 404);

    // 14. Verify settings changes are audited and no plaintext secret appears in audit logs
    const auditRes = await httpCall('/api/audit-logs', { cookie: adminCookie });
    assert.equal(auditRes.status, 200);
    const auditActions = new Set(
      ((auditRes.json?.['logs'] as Array<Record<string, unknown>>) || []).map((l) => String(l['action'])),
    );
    assert.equal(auditActions.has('admin_setting.updated'), true);
    assert.equal(auditActions.has('admin_setting.secret_updated'), true);
    assert.equal(auditActions.has('admin_setting.encryption_key_rotated'), true);
    assert.equal(auditActions.has('admin_setting.session_secret_rotated'), true);
    assert.equal(auditActions.has('admin_setting.passcode_updated'), true);
    assert.equal(auditRes.text.includes(liSecretPlain), false);
    assert.equal(auditRes.text.includes(fbSecretPlain), false);
    assert.equal(auditRes.text.includes(newPasscode), false);
    assert.equal(auditRes.text.includes(newDekHex), false);
  } finally {
    globalThis.fetch = originalFetch;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Multi-Platform Publishing: Meta (FB & IG), YouTube, TikTok OAuth, News+ distribution, media uploads & signed URLs', async () => {
  const realFetch = originalFetch;
  const app = await createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const httpCall = async (
    route: string,
    opts: {
      method?: string;
      cookie?: string;
      body?: unknown;
      rawBody?: Buffer;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.method && opts.method !== 'GET') {
      headers['Origin'] = baseUrl;
    }
    if (opts.body !== undefined && !opts.rawBody) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await realFetch(`${baseUrl}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.rawBody
        ? new Uint8Array(opts.rawBody)
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : undefined,
    });
    const setCookies =
      typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    const text = await resp.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: resp.status, json, text, setCookies };
  };

  let uploadedVideoFile = '';
  let uploadedImageFile = '';
  try {
    const db = await getDb();
    const adminRow = await db.get<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
    );
    assert.ok(adminRow);

    // Log in with rotated password from previous test (or fallback if test run individually)
    let loginRes = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: 'KigaliAdmin#2027!' },
    });
    if (loginRes.status !== 200) {
      loginRes = await httpCall('/api/auth/login', {
        method: 'POST',
        body: { email: 'reberoedu@gmail.com', password: 'ReberoAdmin#2026' },
      });
    }
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 1. Configure Meta, Google (YouTube), and TikTok credentials via Admin Settings
    const bulkCreds = await httpCall('/api/admin/settings/bulk', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        updates: {
          APP_URL: 'https://publisher.newsplus.ink',
          FACEBOOK_APP_ID: '1020304050607080',
          FACEBOOK_APP_SECRET: 'meta-secret-xyz-123456',
          GOOGLE_CLIENT_ID: 'google-client-id-123.apps.googleusercontent.com',
          GOOGLE_CLIENT_SECRET: 'google-client-secret-xyz',
          TIKTOK_CLIENT_KEY: 'aw_tiktok_client_key_123',
          TIKTOK_CLIENT_SECRET: 'tiktok-client-secret-xyz',
        },
      },
    });
    assert.equal(bulkCreds.status, 200);
    assert.equal(bulkCreds.text.includes('meta-secret-xyz-123456'), false);
    assert.equal(bulkCreds.text.includes('google-client-secret-xyz'), false);
    assert.equal(bulkCreds.text.includes('tiktok-client-secret-xyz'), false);

    // Verify /api/platforms reports all 5 configured and YT/TT unaudited by default
    const platformsRes = await httpCall('/api/platforms', { cookie: adminCookie });
    assert.equal(platformsRes.status, 200);
    const platformsList = platformsRes.json?.['platforms'] as Array<{
      spec: { id: string };
      configured: boolean;
      redirectUri: string;
      publicPublishingAllowed: boolean;
    }>;
    assert.equal(platformsList.length, 5);
    assert.equal(platformsList.every((p) => p.configured), true);
    assert.equal(platformsList.find((p) => p.spec.id === 'youtube')?.publicPublishingAllowed, false);
    assert.equal(platformsList.find((p) => p.spec.id === 'tiktok')?.publicPublishingAllowed, false);

    // 2. Test Facebook Pages + Instagram + YouTube + TikTok OAuth callbacks
    const connectViaOAuth = async (
      platform: 'facebook' | 'instagram' | 'youtube' | 'tiktok',
      mockFetchImpl: typeof fetch,
    ) => {
      const authUrlRes = await httpCall(`/api/oauth/${platform}/auth-url`, { cookie: adminCookie });
      assert.equal(authUrlRes.status, 200);
      const authUrl = new URL(String(authUrlRes.json?.['url']));
      const state = authUrl.searchParams.get('state') || '';
      const nonceCookie = authUrlRes.setCookies
        .find((c) => c.startsWith('linkedin_oauth_nonce='))!
        .split(';')[0];

      globalThis.fetch = mockFetchImpl;
      const cb = await httpCall(
        `/auth/callback/${platform}?code=mock-code-${platform}&state=${encodeURIComponent(state)}`,
        { cookie: `${adminCookie}; ${nonceCookie}` },
      );
      assert.equal(cb.status, 200);
      assert.match(cb.text, /OAUTH_AUTH_SUCCESS/);
    };

    // Facebook Pages (returns 2 managed Pages)
    await connectViaOAuth('facebook', (async (input, init) => {
      const u = String(input);
      if (u.includes('/oauth/access_token') && u.includes('fb_exchange_token')) {
        return new Response(
          JSON.stringify({ access_token: 'fb-long-user-token', expires_in: 5184000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/oauth/access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'fb-short-user-token', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/me/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'fb-page-newsplus-1',
                name: 'News+ Rwanda Page',
                access_token: 'fb-page-token-1',
                link: 'https://www.facebook.com/newsplusrwanda',
              },
              {
                id: 'fb-page-rebero-2',
                name: 'Rebero Tech Page',
                access_token: 'fb-page-token-2',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch);

    // Instagram Business via Linked Facebook Page
    await connectViaOAuth('instagram', (async (input, init) => {
      const u = String(input);
      if (u.includes('/oauth/access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'ig-user-token', expires_in: 5184000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/me/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'fb-page-newsplus-1',
                name: 'News+ Rwanda Page',
                access_token: 'fb-page-token-1',
                instagram_business_account: {
                  id: 'ig-biz-17841400',
                  username: 'newsplus_rw',
                  name: 'News+ Rwanda',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch);

    // YouTube Channel
    await connectViaOAuth('youtube', (async (input, init) => {
      const u = String(input);
      if (u === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'yt-access-token',
            refresh_token: 'yt-refresh-token',
            expires_in: 3599,
            scope: 'https://www.googleapis.com/auth/youtube.upload',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('youtube/v3/channels')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_newsplus_rw',
                snippet: { title: 'News+ TV', customUrl: '@newsplustv' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch);

    // TikTok Creator (verifies PKCE code_verifier passed cleanly)
    await connectViaOAuth('tiktok', (async (input, init) => {
      const u = String(input);
      if (u === 'https://open.tiktokapis.com/v2/oauth/token/') {
        const bodyStr = String(init?.body || '');
        assert.equal(bodyStr.includes('code_verifier='), true);
        return new Response(
          JSON.stringify({
            open_id: 'tt-open-id-555',
            access_token: 'tt-access-token',
            refresh_token: 'tt-refresh-token',
            expires_in: 86400,
            scope: 'user.info.basic,video.upload,video.publish',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('tiktokapis.com/v2/user/info/')) {
        return new Response(
          JSON.stringify({
            data: { user: { open_id: 'tt-open-id-555', display_name: 'News+ TikTok', username: 'newsplustk' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch);

    const accountsRes = await httpCall('/api/accounts', { cookie: adminCookie });
    const accountsList = accountsRes.json?.['accounts'] as Array<{
      id: string;
      platform: string;
      status: string;
    }>;
    assert.equal(accountsList.some((a) => a.platform === 'facebook' && a.status === 'connected'), true);
    assert.equal(accountsList.some((a) => a.platform === 'instagram' && a.status === 'connected'), true);
    assert.equal(accountsList.some((a) => a.platform === 'youtube' && a.status === 'connected'), true);
    assert.equal(accountsList.some((a) => a.platform === 'tiktok' && a.status === 'connected'), true);

    // 3. Binary Video & Image upload via /api/uploads/media + HMAC signed /api/media/public/:filename
    const mockMp4 = Buffer.from('00000018667479706d703432', 'hex');
    const vidUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: mockMp4,
      headers: {
        'Content-Type': 'video/mp4',
        'x-file-name': encodeURIComponent('kigali-brief.mp4'),
      },
    });
    assert.equal(vidUp.status, 201);
    assert.equal(vidUp.json?.['kind'], 'video');
    uploadedVideoFile = path.basename(String(vidUp.json?.['url']));

    const imgUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: TINY_JPEG,
      headers: {
        'Content-Type': 'image/jpeg',
        'x-file-name': encodeURIComponent('kigali-cover.jpg'),
      },
    });
    assert.equal(imgUp.status, 201);
    assert.equal(imgUp.json?.['kind'], 'image');
    uploadedImageFile = path.basename(String(imgUp.json?.['url']));

    // Unsigned / tampered public media route must return 403
    const badPublic = await httpCall(`/api/media/public/${uploadedImageFile}?exp=9999999999999&sig=bad`);
    assert.equal(badPublic.status, 403);

    // 4. Multi-platform News+ distribution + per-platform deduplication
    const testArticleId = crypto.randomUUID();
    await db.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, image_url, category, region, publisher_name, fetched_at, status)
       VALUES (?, ?, 'East Africa Fibre Corridor Launches', 'https://newsplus.ink/article/fibre-ea', 'https://newsplus.ink/article/fibre-ea',
               'Cross-border high-capacity fibre link connects Kigali to Mombasa.', '', 'Tech', 'Rwanda', 'News+', ?, 'new')`,
      [testArticleId, `ext-${testArticleId}`, new Date().toISOString()],
    );

    const dist1 = await httpCall(`/api/articles/${testArticleId}/distribute`, {
      method: 'POST',
      cookie: adminCookie,
      body: { platforms: ['facebook', 'instagram', 'youtube', 'tiktok'], useAi: false },
    });
    assert.equal(dist1.status, 201);
    const distResults = dist1.json?.['results'] as Array<{
      platform: string;
      postId: string;
      duplicate: boolean;
    }>;
    assert.equal(distResults.length, 4);
    assert.equal(distResults.every((r) => !r.duplicate), true);

    // Re-distributing same article across facebook & youtube detects duplicates per platform cleanly
    const dist2 = await httpCall(`/api/articles/${testArticleId}/distribute`, {
      method: 'POST',
      cookie: adminCookie,
      body: { platforms: ['facebook', 'youtube'], useAi: false },
    });
    assert.equal(dist2.status, 201);
    const dist2Results = dist2.json?.['results'] as Array<{ duplicate: boolean }>;
    assert.equal(dist2Results.every((r) => r.duplicate), true);

    // 5. Execute actual publish on Facebook Pages, Instagram, YouTube, and TikTok using official API mocks
    const nowIso = new Date().toISOString();
    const fbPostId = distResults.find((r) => r.platform === 'facebook')!.postId;
    const igPostId = distResults.find((r) => r.platform === 'instagram')!.postId;
    const ytPostId = distResults.find((r) => r.platform === 'youtube')!.postId;
    const ttPostId = distResults.find((r) => r.platform === 'tiktok')!.postId;

    // Attach image to Instagram, video to YouTube & TikTok, and approve all 4
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [nowIso, fbPostId],
    );
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ?, media_urls_json = ?, media_items_json = ? WHERE id = ?`,
      [
        nowIso,
        JSON.stringify([`/api/uploads/${uploadedImageFile}`]),
        JSON.stringify([{ url: `/api/uploads/${uploadedImageFile}`, kind: 'image' }]),
        igPostId,
      ],
    );
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ?, media_urls_json = ?, media_items_json = ? WHERE id = ?`,
      [
        nowIso,
        JSON.stringify([`/api/uploads/${uploadedVideoFile}`]),
        JSON.stringify([{ url: `/api/uploads/${uploadedVideoFile}`, kind: 'video', mimeType: 'video/mp4' }]),
        ytPostId,
      ],
    );
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ?, media_urls_json = ?, media_items_json = ? WHERE id = ?`,
      [
        nowIso,
        JSON.stringify([`/api/uploads/${uploadedVideoFile}`]),
        JSON.stringify([{ url: `/api/uploads/${uploadedVideoFile}`, kind: 'video', mimeType: 'video/mp4' }]),
        ttPostId,
      ],
    );

    globalThis.fetch = (async (input, init) => {
      const u = String(input);
      // Facebook Pages feed
      if (u.includes('graph.facebook.com') && u.endsWith('/feed')) {
        return new Response(JSON.stringify({ id: 'fb-page-newsplus-1_998877' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // Instagram media container -> status -> publish
      if (u.includes('graph.facebook.com') && u.endsWith('/ig-biz-17841400/media')) {
        return new Response(JSON.stringify({ id: 'ig-container-111' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('graph.facebook.com') && u.includes('ig-container-111?fields=status_code')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('graph.facebook.com') && u.endsWith('/ig-biz-17841400/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig-published-222' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('graph.facebook.com') && u.includes('ig-published-222?fields=permalink')) {
        return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/mock222/' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // YouTube resumable upload init & binary PUT
      if (u.includes('www.googleapis.com/upload/youtube/v3/videos')) {
        return new Response(null, {
          status: 200,
          headers: { Location: 'https://upload.youtube.example/session-1' },
        });
      }
      if (u === 'https://upload.youtube.example/session-1') {
        assert.equal(init?.method, 'PUT');
        return new Response(JSON.stringify({ id: 'yt-vid-333' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // TikTok creator_info -> video init -> PUT upload -> status fetch
      if (u.includes('tiktokapis.com/v2/post/publish/creator_info/query/')) {
        return new Response(
          JSON.stringify({
            data: {
              privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
              max_video_post_duration_sec: 600,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('tiktokapis.com/v2/post/publish/video/init/')) {
        return new Response(
          JSON.stringify({
            data: {
              publish_id: 'tt-pub-444',
              upload_url: 'https://upload.tiktok.example/chunk-1',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u === 'https://upload.tiktok.example/chunk-1') {
        assert.equal(init?.method, 'PUT');
        return new Response(null, { status: 201 });
      }
      if (u.includes('tiktokapis.com/v2/post/publish/status/fetch/')) {
        return new Response(
          JSON.stringify({
            data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7444555666'] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const fbPub = await executePublishPost(fbPostId, { id: adminRow.id, email: 'reberoedu@gmail.com' });
    assert.equal(fbPub.ok, true);
    assert.equal(fbPub.platformPostId, 'fb-page-newsplus-1_998877');

    const igPub = await executePublishPost(igPostId, { id: adminRow.id, email: 'reberoedu@gmail.com' });
    assert.equal(igPub.ok, true);
    assert.equal(igPub.platformPostId, 'ig-published-222');
    assert.equal(igPub.platformUrl, 'https://www.instagram.com/p/mock222/');

    const ytPub = await executePublishPost(ytPostId, { id: adminRow.id, email: 'reberoedu@gmail.com' });
    assert.equal(ytPub.ok, true);
    assert.equal(ytPub.platformPostId, 'yt-vid-333');
    assert.equal(ytPub.platformUrl, 'https://www.youtube.com/watch?v=yt-vid-333');

    const ttPub = await executePublishPost(ttPostId, { id: adminRow.id, email: 'reberoedu@gmail.com' });
    assert.equal(ttPub.ok, true);
    assert.equal(ttPub.platformPostId, '7444555666');

    // Verify dashboard platform breakdown & history API reflect all platforms
    const dash = await httpCall('/api/dashboard', { cookie: adminCookie });
    assert.equal(dash.status, 200);
    const breakdown = dash.json?.['platformBreakdown'] as Array<{
      platform: string;
      published: number;
    }>;
    assert.equal(breakdown.find((b) => b.platform === 'facebook')?.published, 1);
    assert.equal(breakdown.find((b) => b.platform === 'instagram')?.published, 1);
    assert.equal(breakdown.find((b) => b.platform === 'youtube')?.published, 1);
    assert.equal(breakdown.find((b) => b.platform === 'tiktok')?.published, 1);
  } finally {
    globalThis.fetch = originalFetch;
    const uploadsDir = getUploadsDir();
    if (uploadedVideoFile) fs.rmSync(path.join(uploadsDir, uploadedVideoFile), { force: true });
    if (uploadedImageFile) fs.rmSync(path.join(uploadsDir, uploadedImageFile), { force: true });
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('migrations 005 & 006 upgrade pre-005 production-like DB and post-005 DB while preserving LinkedIn history, tokens, and FK integrity', async () => {
  const migrationsDir = path.resolve(process.cwd(), 'migrations', 'sqlite');

  // Case A: Production-like snapshot at migration 004 (pre-005)
  const legacyDbPath = path.join(tempDir, 'legacy-pre005.db');
  const legacyDb = await SqliteDbClient.open(legacyDbPath);
  try {
    await legacyDb.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    for (const file of [
      '001_initial.sql',
      '002_indexes_and_validation.sql',
      '003_oauth_and_worker_locks.sql',
      '004_system_settings.sql',
    ]) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await legacyDb.exec(sql);
      await legacyDb.run('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
    }

    const adminId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    const articleId = crypto.randomUUID();
    const pubPostId = crypto.randomUUID();
    const schedPostId = crypto.randomUUID();
    const encAccess = encryptSecret('legacy-linkedin-access-token-secret');
    const encRefresh = encryptSecret('legacy-linkedin-refresh-token-secret');

    await legacyDb.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, 'reberoedu@gmail.com', 'Julius', 'admin', 'scrypt:a:b', 1)`,
      [adminId],
    );
    await legacyDb.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, profile_url, display_name, email, encrypted_access_token, encrypted_refresh_token, status, connected_by)
       VALUES (?, 'linkedin', 'personal', 'member-sub-legacy', 'https://www.linkedin.com/in/musonijulius/', 'Julius Musoni', 'reberoedu@gmail.com', ?, ?, 'connected', ?)`,
      [accountId, encAccess, encRefresh, adminId],
    );
    await legacyDb.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, summary, status)
       VALUES (?, 'legacy-art-1', 'Legacy LinkedIn Report', 'https://newsplus.ink/article/legacy-1', 'Summary', 'drafted')`,
      [articleId],
    );
    await legacyDb.run(
      `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, article_id, article_url, article_title, account_id, platform, status, ai_generated, approval_required, approved_by, approved_at, published_at, platform_post_id, idempotency_key, created_by)
       VALUES (?, 'Published Legacy', 'Legacy commentary', '["#NewsPlus"]', '[]', ?, 'https://newsplus.ink/article/legacy-1', 'Legacy LinkedIn Report', ?, 'linkedin', 'published', 0, 1, 'reberoedu@gmail.com', '2026-12-01T10:00:00Z', '2026-12-01T10:05:00Z', 'urn:li:share:legacy-999', 'idem-pub-1', 'reberoedu@gmail.com')`,
      [pubPostId, articleId, accountId],
    );
    await legacyDb.run(
      `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, account_id, platform, status, scheduled_at, idempotency_key, created_by)
       VALUES (?, 'Scheduled Legacy', 'Upcoming commentary', '[]', '[]', ?, 'linkedin', 'scheduled', '2026-12-20T09:00:00Z', 'idem-sched-1', 'reberoedu@gmail.com')`,
      [schedPostId, accountId],
    );
    await legacyDb.run(
      `INSERT INTO publishing_history (id, post_id, account_id, platform, account_name, post_content, article_url, article_title, status, platform_post_id, approved_by, published_at)
       VALUES (?, ?, ?, 'linkedin', 'Julius Musoni', 'Legacy commentary', 'https://newsplus.ink/article/legacy-1', 'Legacy LinkedIn Report', 'published', 'urn:li:share:legacy-999', 'reberoedu@gmail.com', '2026-12-01T10:05:00Z')`,
      [crypto.randomUUID(), pubPostId, accountId],
    );
    await legacyDb.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details)
       VALUES (?, ?, 'reberoedu@gmail.com', 'post.published', 'post', ?, 'Legacy published audit')`,
      [crypto.randomUUID(), adminId, pubPostId],
    );

    // Run 005 & 006 upgrade cleanly
    await runMigrations(legacyDb);

    // Zero foreign-key violations
    const fkViolations = await legacyDb.query('PRAGMA foreign_key_check;');
    assert.equal(fkViolations.length, 0);

    // Verify migrations recorded
    const applied = await legacyDb.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    );
    assert.deepEqual(
      applied.map((m) => m.version),
      [
        '001_initial.sql',
        '002_indexes_and_validation.sql',
        '003_oauth_and_worker_locks.sql',
        '004_system_settings.sql',
        '005_multi_platform.sql',
        '006_multi_account_uniqueness.sql',
        '007_auto_scheduler.sql',
        '008_hourly_default_schedule.sql',
        '009_autonomous_20min_newsroom.sql',
        '010_phase2_housekeeping_and_optimization.sql',
      ],
    );

    // Verify encrypted tokens, posts, history & audit records survived identically
    const migratedAcc = await legacyDb.get<{
      platform: string;
      account_type: string;
      encrypted_access_token: string;
      encrypted_refresh_token: string;
    }>('SELECT platform, account_type, encrypted_access_token, encrypted_refresh_token FROM social_accounts WHERE id = ?', [
      accountId,
    ]);
    assert.ok(migratedAcc);
    assert.equal(migratedAcc.platform, 'linkedin');
    assert.equal(decryptSecret(migratedAcc.encrypted_access_token), 'legacy-linkedin-access-token-secret');
    assert.equal(decryptSecret(migratedAcc.encrypted_refresh_token), 'legacy-linkedin-refresh-token-secret');

    const migratedPost = await legacyDb.get<{ platform: string; platform_post_id: string }>(
      'SELECT platform, platform_post_id FROM posts WHERE id = ?',
      [pubPostId],
    );
    assert.equal(migratedPost?.platform, 'linkedin');
    assert.equal(migratedPost?.platform_post_id, 'urn:li:share:legacy-999');

    const migratedHist = await legacyDb.get<{ platform: string; post_id: string }>(
      'SELECT platform, post_id FROM publishing_history WHERE post_id = ?',
      [pubPostId],
    );
    assert.equal(migratedHist?.platform, 'linkedin');

    const auditCount = await legacyDb.get<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM audit_logs WHERE resource_id = ?',
      [pubPostId],
    );
    assert.equal(Number(auditCount?.cnt), 1);

    // Verify migration 006 replaced idx_posts_unique_article_platform with per-account index
    const oldIdx = await legacyDb.get<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_unique_article_platform'`,
    );
    assert.equal(oldIdx, undefined);
    const newIdx = await legacyDb.get<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_unique_article_account'`,
    );
    assert.ok(newIdx);
  } finally {
    await legacyDb.close();
  }

  // Case B: Existing post-005 DB snapshot upgrading through migration 006
  const post005DbPath = path.join(tempDir, 'post005-upgrade.db');
  const post005Db = await SqliteDbClient.open(post005DbPath);
  try {
    await post005Db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    for (const file of [
      '001_initial.sql',
      '002_indexes_and_validation.sql',
      '003_oauth_and_worker_locks.sql',
      '004_system_settings.sql',
      '005_multi_platform.sql',
    ]) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await post005Db.exec(sql);
      await post005Db.run('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
    }
    const oldBefore = await post005Db.get<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_unique_article_platform'`,
    );
    assert.ok(oldBefore);

    await runMigrations(post005Db);
    assert.equal((await post005Db.query('PRAGMA foreign_key_check;')).length, 0);
    const oldAfter = await post005Db.get<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_unique_article_platform'`,
    );
    assert.equal(oldAfter, undefined);
    const newAfter = await post005Db.get<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_unique_article_account'`,
    );
    assert.ok(newAfter);
  } finally {
    await post005Db.close();
  }
});

test('multi-account same-platform distribution, token refresh, audit locks, media rejections, failure handling, and LinkedIn backward compat', async () => {
  const realFetch = globalThis.fetch;
  const app = await createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const httpCall = async (
    urlPath: string,
    opts: { method?: string; cookie?: string; body?: unknown; rawBody?: Buffer; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.method && opts.method !== 'GET') {
      headers['Origin'] = baseUrl;
    }
    if (opts.body !== undefined && !opts.rawBody) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await realFetch(`${baseUrl}${urlPath}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.rawBody
        ? new Uint8Array(opts.rawBody)
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : undefined,
    });
    const text = await resp.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: resp.status, json, text, setCookies: resp.headers.getSetCookie?.() || [] };
  };

  let uploadedPngFile = '';
  let uploadedVidFile = '';
  try {
    const db = await getDb();
    const adminRow = await db.get<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
    );
    assert.ok(adminRow);

    let loginRes = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: 'KigaliAdmin#2027!' },
    });
    if (loginRes.status !== 200) {
      loginRes = await httpCall('/api/auth/login', {
        method: 'POST',
        body: { email: 'reberoedu@gmail.com', password: 'ReberoAdmin#2026' },
      });
    }
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 1. Same-platform multi-account News+ distribution (2 Facebook Pages) + conflict detection
    const fbPages = await db.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM social_accounts WHERE platform = 'facebook' AND status = 'connected' ORDER BY display_name ASC`,
    );
    assert.equal(fbPages.length >= 2, true);
    const fb1 = fbPages[0]!;
    const fb2 = fbPages[1]!;

    const multiArticleId = crypto.randomUUID();
    await db.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, image_url, category, region, publisher_name, fetched_at, status)
       VALUES (?, ?, 'Kigali Innovation City Phase II', 'https://newsplus.ink/article/kic-2', 'https://newsplus.ink/article/kic-2',
               'Regional research labs expand.', '', 'Economy', 'Rwanda', 'News+', ?, 'new')`,
      [multiArticleId, `ext-${multiArticleId}`, new Date().toISOString()],
    );

    const distMulti = await httpCall(`/api/articles/${multiArticleId}/distribute`, {
      method: 'POST',
      cookie: adminCookie,
      body: { accountIds: [fb1.id, fb2.id], useAi: false },
    });
    assert.equal(distMulti.status, 201);
    const multiResults = distMulti.json?.['results'] as Array<{
      platform: string;
      accountId: string;
      postId: string;
      duplicate: boolean;
    }>;
    assert.equal(multiResults.length, 2);
    assert.equal(multiResults[0]?.duplicate, false);
    assert.equal(multiResults[1]?.duplicate, false);
    assert.notEqual(multiResults[0]?.postId, multiResults[1]?.postId);

    // Re-distributing to the same 2 Facebook Pages deduplicates by (article_id, account_id)
    const distDup = await httpCall(`/api/articles/${multiArticleId}/distribute`, {
      method: 'POST',
      cookie: adminCookie,
      body: { accountIds: [fb1.id, fb2.id], useAi: false },
    });
    assert.equal(distDup.status, 201);
    assert.equal(
      (distDup.json?.['results'] as Array<{ duplicate: boolean }>).every((r) => r.duplicate),
      true,
    );

    // Duplicate POST /api/posts on same (articleId, fb1.id) returns 409 Conflict
    const dupCreate = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'facebook',
        accountId: fb1.id,
        articleId: multiArticleId,
        content: 'Duplicate attempt on Page 1',
      },
    });
    assert.equal(dupCreate.status, 409);

    // PATCH /api/posts/:id moving fb2 draft onto fb1 returns 409 Conflict cleanly
    const conflictPatch = await httpCall(`/api/posts/${multiResults[1]!.postId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { accountId: fb1.id },
    });
    assert.equal(conflictPatch.status, 409);

    // /api/articles returns accountId & accountName on linkedPosts
    const artsRes = await httpCall('/api/articles', { cookie: adminCookie });
    assert.equal(artsRes.status, 200);
    const foundArt = (
      artsRes.json?.['articles'] as Array<{
        id: string;
        linkedPosts: Array<{ accountId: string | null; accountName?: string }>;
      }>
    ).find((a) => a.id === multiArticleId);
    assert.ok(foundArt);
    assert.equal(foundArt.linkedPosts.length, 2);
    assert.equal(Boolean(foundArt.linkedPosts[0]?.accountName), true);

    // Publish BOTH Facebook Page posts independently
    const nowIso = new Date().toISOString();
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id IN (?, ?)`,
      [nowIso, multiResults[0]!.postId, multiResults[1]!.postId],
    );
    globalThis.fetch = (async (input) => {
      const u = String(input);
      if (u.includes('fb-page-newsplus-1/feed')) {
        return new Response(JSON.stringify({ id: 'fb-page-newsplus-1_101' }), { status: 200 });
      }
      if (u.includes('fb-page-rebero-2/feed')) {
        return new Response(JSON.stringify({ id: 'fb-page-rebero-2_202' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const pubFb1 = await executePublishPost(multiResults[0]!.postId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    const pubFb2 = await executePublishPost(multiResults[1]!.postId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(pubFb1.ok, true);
    assert.equal(pubFb2.ok, true);
    assert.notEqual(pubFb1.platformPostId, pubFb2.platformPostId);

    // 2. Upload PNG + MP4 for compliance and failure checks
    const pngUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: TINY_PNG,
      headers: { 'Content-Type': 'image/png', 'x-file-name': 'ig-invalid.png' },
    });
    uploadedPngFile = path.basename(String(pngUp.json?.['url']));

    const vidUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: Buffer.from('00000018667479706d703432', 'hex'),
      headers: { 'Content-Type': 'video/mp4', 'x-file-name': 'clip.mp4' },
    });
    uploadedVidFile = path.basename(String(vidUp.json?.['url']));

    // 3. YouTube: unaudited public upload blocked; expiring token refreshes automatically and publishes private
    const ytAcc = await db.get<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = 'youtube' AND status = 'connected' LIMIT 1`,
    );
    assert.ok(ytAcc);

    const ytPublicBlocked = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'youtube',
        accountId: ytAcc.id,
        title: 'Unaudited Public Test',
        content: 'Should be rejected when YOUTUBE_APP_AUDITED=false',
        mediaUrls: [`/api/uploads/${uploadedVidFile}`],
        platformConfig: { youtubeTitle: 'Unaudited Public Test', youtubePrivacyStatus: 'public' },
        submitForApproval: true,
      },
    });
    assert.equal(ytPublicBlocked.status, 400);
    assert.match(String(ytPublicBlocked.json?.['error'] || ''), /unaudited|private/i);

    // Set YouTube token near expiry -> executePublishPost refreshes access token cleanly before upload
    await db.run(`UPDATE social_accounts SET token_expires_at = ? WHERE id = ?`, [
      new Date(Date.now() + 60_000).toISOString(),
      ytAcc.id,
    ]);
    const ytPrivatePost = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'youtube',
        accountId: ytAcc.id,
        title: 'Private Audit Safe Upload',
        content: 'Valid private upload after token refresh.',
        mediaUrls: [`/api/uploads/${uploadedVidFile}`],
        platformConfig: { youtubeTitle: 'Private Audit Safe Upload', youtubePrivacyStatus: 'private' },
      },
    });
    assert.equal(ytPrivatePost.status, 201);
    const ytPostId = String((ytPrivatePost.json?.['post'] as { id: string }).id);
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [nowIso, ytPostId],
    );

    let ytRefreshedCalled = false;
    globalThis.fetch = (async (input) => {
      const u = String(input);
      if (u === 'https://oauth2.googleapis.com/token') {
        ytRefreshedCalled = true;
        return new Response(
          JSON.stringify({ access_token: 'yt-refreshed-token-new', expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (u.includes('upload/youtube/v3/videos')) {
        return new Response(null, { status: 200, headers: { Location: 'https://upload.yt.example/r1' } });
      }
      if (u === 'https://upload.yt.example/r1') {
        return new Response(JSON.stringify({ id: 'yt-refreshed-vid-1' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const ytRes = await executePublishPost(ytPostId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(ytRefreshedCalled, true);
    assert.equal(ytRes.ok, true);
    assert.equal(ytRes.platformPostId, 'yt-refreshed-vid-1');

    // 4. TikTok: unaudited PUBLIC_TO_EVERYONE blocked; token refresh + 401 failure marks account expired
    const ttAcc = await db.get<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = 'tiktok' AND status = 'connected' LIMIT 1`,
    );
    assert.ok(ttAcc);

    const ttPublicBlocked = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'tiktok',
        accountId: ttAcc.id,
        title: 'TikTok Public Blocked',
        content: 'Must be SELF_ONLY while unaudited',
        mediaUrls: [`/api/uploads/${uploadedVidFile}`],
        platformConfig: { tiktokPrivacyLevel: 'PUBLIC_TO_EVERYONE', tiktokPostMode: 'DIRECT_POST' },
        submitForApproval: true,
      },
    });
    assert.equal(ttPublicBlocked.status, 400);
    assert.match(String(ttPublicBlocked.json?.['error'] || ''), /SELF_ONLY|unaudited/i);

    const ttValidPost = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'tiktok',
        accountId: ttAcc.id,
        title: 'TikTok Token Failure Test',
        content: 'Tests 401 token expiry marking.',
        mediaUrls: [`/api/uploads/${uploadedVidFile}`],
        platformConfig: { tiktokPrivacyLevel: 'SELF_ONLY', tiktokPostMode: 'DIRECT_POST' },
      },
    });
    const ttFailPostId = String((ttValidPost.json?.['post'] as { id: string }).id);
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [nowIso, ttFailPostId],
    );
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 'access_token_invalid', message: 'Token revoked' } }),
        { status: 401 },
      )) as typeof fetch;

    const ttFailRes = await executePublishPost(ttFailPostId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(ttFailRes.ok, false);
    const ttAccAfter = await db.get<{ status: string }>('SELECT status FROM social_accounts WHERE id = ?', [
      ttAcc.id,
    ]);
    assert.equal(ttAccAfter?.status, 'expired');

    // 5. Instagram: PNG image rejected before calling Graph API
    const igAcc = await db.get<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = 'instagram' AND status = 'connected' LIMIT 1`,
    );
    assert.ok(igAcc);
    const igPngPost = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'instagram',
        accountId: igAcc.id,
        title: 'IG PNG Reject',
        content: 'PNG must fail Instagram validation',
        mediaUrls: [`/api/uploads/${uploadedPngFile}`],
        submitForApproval: true,
      },
    });
    assert.equal(igPngPost.status, 400);
    assert.match(String(igPngPost.json?.['error'] || ''), /JPEG/i);

    // 6. Direct adapter-level compliance & pagination checks (YouTube multi-channel, IG paginated + HTTPS URL, TikTok PULL_FROM_URL HTTPS + creator_info)
    const { youtubeAdapter } = await import('./platforms/youtube.ts');
    const { tiktokAdapter } = await import('./platforms/tiktok.ts');
    const { instagramAdapter } = await import('./platforms/instagram.ts');

    // YouTube returns ALL channels from mine=true&maxResults=50
    globalThis.fetch = (async (input) => {
      const u = String(input);
      if (u === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'yt-tok', expires_in: 3600 }), { status: 200 });
      }
      if (u.includes('youtube/v3/channels') && u.includes('maxResults=50')) {
        return new Response(
          JSON.stringify({
            items: [
              { id: 'UC_ch1', snippet: { title: 'Channel One', customUrl: '@ch1' } },
              { id: 'UC_ch2', snippet: { title: 'Channel Two', customUrl: '@ch2' } },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const ytChannels = await youtubeAdapter.exchangeAuthorizationCode({
      code: 'yt-code',
      redirectUri: 'https://publisher.newsplus.ink/auth/callback/youtube',
    });
    assert.equal(ytChannels.length, 2);

    // YouTube adapter rejects public upload directly when unaudited
    await assert.rejects(
      () =>
        youtubeAdapter.publish({
          accessToken: 'yt-tok',
          account: { id: 'a1', platformAccountId: 'UC_ch1', displayName: 'Channel One', metadata: {} },
          title: 'Public Locked',
          formattedText: 'Desc',
          hashtags: [],
          articleUrl: '',
          articleTitle: '',
          articleSummary: '',
          media: [{ url: '/api/uploads/v.mp4', kind: 'video', buffer: Buffer.from('1234'), mimeType: 'video/mp4' }],
          platformConfig: { youtubeTitle: 'Public Locked', youtubePrivacyStatus: 'public' },
        }),
      /unaudited|private/i,
    );

    // Instagram paginates /me/accounts across paging.next and rejects http://localhost image_url
    globalThis.fetch = (async (input) => {
      const u = String(input);
      if (u.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'meta-tok' }), { status: 200 });
      }
      if (u.includes('/me/accounts') && !u.includes('after=page2')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'p1',
                name: 'Page 1',
                access_token: 'ptok1',
                instagram_business_account: { id: 'ig_1', username: 'ig_one' },
              },
            ],
            paging: { next: 'https://graph.facebook.com/v22.0/me/accounts?after=page2' },
          }),
          { status: 200 },
        );
      }
      if (u.includes('after=page2')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'p2',
                name: 'Page 2',
                access_token: 'ptok2',
                instagram_business_account: { id: 'ig_2', username: 'ig_two' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const igAccounts = await instagramAdapter.exchangeAuthorizationCode({
      code: 'ig-code',
      redirectUri: 'https://publisher.newsplus.ink/auth/callback/instagram',
    });
    assert.equal(igAccounts.length, 2);

    await assert.rejects(
      () =>
        instagramAdapter.publish({
          accessToken: 'ptok1',
          account: { id: 'ig1', platformAccountId: 'ig_1', displayName: '@ig_one', metadata: {} },
          title: 'IG Localhost Reject',
          formattedText: 'Caption',
          hashtags: [],
          articleUrl: '',
          articleTitle: '',
          articleSummary: '',
          media: [
            {
              url: 'http://localhost:3000/api/media/public/photo.jpg?exp=1&sig=x',
              kind: 'image',
              mimeType: 'image/jpeg',
            },
          ],
          platformConfig: {},
        }),
      /HTTPS|loopback|publicly reachable/i,
    );

    // TikTok rejects PULL_FROM_URL on http://localhost
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: { privacy_level_options: ['SELF_ONLY'], comment_disabled: true },
        }),
        { status: 200 },
      )) as typeof fetch;
    await assert.rejects(
      () =>
        tiktokAdapter.publish({
          accessToken: 'tt-tok',
          account: { id: 'tt1', platformAccountId: 'open1', displayName: 'TT', metadata: {} },
          title: 'TT Photo Localhost',
          formattedText: 'Caption',
          hashtags: [],
          articleUrl: '',
          articleTitle: '',
          articleSummary: '',
          media: [
            {
              url: 'http://localhost:3000/api/media/public/photo.jpg?exp=1&sig=x',
              kind: 'image',
              mimeType: 'image/jpeg',
            },
          ],
          platformConfig: { tiktokPrivacyLevel: 'SELF_ONLY', tiktokPostMode: 'DIRECT_POST' },
        }),
      /HTTPS|loopback|publicly reachable/i,
    );

    // 7. LinkedIn backward compatibility: /api/linkedin/config & /api/linkedin/auth-url still function
    const liCfg = await httpCall('/api/linkedin/config', { cookie: adminCookie });
    assert.equal(liCfg.status, 200);
    assert.equal(liCfg.json?.['configured'], true);
    const liAuth = await httpCall('/api/linkedin/auth-url', { cookie: adminCookie });
    assert.equal(liAuth.status, 200);
    assert.match(String(liAuth.json?.['url'] || ''), /linkedin\.com\/oauth\/v2\/authorization/);
  } finally {
    globalThis.fetch = originalFetch;
    const uploadsDir = getUploadsDir();
    if (uploadedPngFile) fs.rmSync(path.join(uploadsDir, uploadedPngFile), { force: true });
    if (uploadedVidFile) fs.rmSync(path.join(uploadsDir, uploadedVidFile), { force: true });
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SQLite migration atomic FK rollback, media magic-byte security & cleanup, multi-account IG/YT/TT & cancel recovery, and transient backoff retry', async () => {
  const realFetch = originalFetch;

  // 1. Verify SQLite migration runner atomically rolls back if PRAGMA foreign_key_check fails (never leaving broken migration in schema_migrations)
  const fkTestDir = fs.mkdtempSync(path.join(tempDir, 'fk-rollback-'));
  const fkMigrationsRoot = path.join(fkTestDir, 'migrations', 'sqlite');
  fs.mkdirSync(fkMigrationsRoot, { recursive: true });
  const srcMigrations = path.resolve(process.cwd(), 'migrations', 'sqlite');
  for (const f of fs.readdirSync(srcMigrations).filter((x) => x.endsWith('.sql'))) {
    fs.copyFileSync(path.join(srcMigrations, f), path.join(fkMigrationsRoot, f));
  }
  // Write a synthetic broken migration 999 that disables FKs and inserts a dangling orphan row
  fs.writeFileSync(
    path.join(fkMigrationsRoot, '999_broken_fk.sql'),
    `-- @disable_foreign_keys\nINSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('bad-sess', 'nonexistent-user-id', 'hash-bad', '2099-01-01T00:00:00Z');`,
    'utf8',
  );
  const fkDbPath = path.join(fkTestDir, 'fk.db');
  const fkDb = await SqliteDbClient.open(fkDbPath);
  const prevCwd = process.cwd();
  try {
    process.chdir(fkTestDir);
    await assert.rejects(() => runMigrations(fkDb), /Foreign key integrity check failed/i);
    const badApplied = await fkDb.get<{ version: string }>(
      `SELECT version FROM schema_migrations WHERE version = '999_broken_fk.sql'`,
    );
    assert.equal(badApplied, undefined);
    const orphanSess = await fkDb.get<{ id: string }>(
      `SELECT id FROM sessions WHERE id = 'bad-sess'`,
    );
    assert.equal(orphanSess, undefined);
    const fkSetting = await fkDb.get<{ foreign_keys: number }>('PRAGMA foreign_keys;');
    assert.equal(Number(fkSetting?.foreign_keys), 1);
  } finally {
    process.chdir(prevCwd);
    await fkDb.close();
  }

  // 2. App-level tests for media magic-byte validation, cleanup, multi-account IG/YT/TT, cancellation re-publish, failure isolation, and 429 retry
  const app = await createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const httpCall = async (
    urlPath: string,
    opts: { method?: string; cookie?: string; body?: unknown; rawBody?: Buffer; headers?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.method && opts.method !== 'GET') headers['Origin'] = baseUrl;
    if (opts.body !== undefined && !opts.rawBody) headers['Content-Type'] = 'application/json';
    const resp = await realFetch(`${baseUrl}${urlPath}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.rawBody
        ? new Uint8Array(opts.rawBody)
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : undefined,
    });
    const text = await resp.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: resp.status, json, text, setCookies: resp.headers.getSetCookie?.() || [] };
  };

  let keptJpg = '';
  let keptVid = '';
  let orphanFile = '';
  try {
    const db = await getDb();
    const adminRow = await db.get<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = 'reberoedu@gmail.com'`,
    );
    assert.ok(adminRow);

    let loginRes = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: 'reberoedu@gmail.com', password: 'KigaliAdmin#2027!' },
    });
    if (loginRes.status !== 200) {
      loginRes = await httpCall('/api/auth/login', {
        method: 'POST',
        body: { email: 'reberoedu@gmail.com', password: 'ReberoAdmin#2026' },
      });
    }
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.setCookies.map((c) => c.split(';')[0]).join('; ');

    // 2a. Reject HTML/XSS script disguised as image/jpeg via both /api/uploads and /api/uploads/media
    const spoofedDataUrl = `data:image/jpeg;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    const spoofBase64Res = await httpCall('/api/uploads', {
      method: 'POST',
      cookie: adminCookie,
      body: { dataUrl: spoofedDataUrl },
    });
    assert.equal(spoofBase64Res.status, 400);

    const spoofBinRes = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: Buffer.from('<script>alert(1)</script>', 'utf8'),
      headers: { 'Content-Type': 'image/jpeg', 'x-file-name': 'evil.jpg' },
    });
    assert.equal(spoofBinRes.status, 400);

    // Upload real JPEG + MP4 and verify cleanupUnusedUploads removes unreferenced stale files only
    const jpgUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: TINY_JPEG,
      headers: { 'Content-Type': 'image/jpeg', 'x-file-name': 'keep.jpg' },
    });
    assert.equal(jpgUp.status, 201);
    keptJpg = path.basename(String(jpgUp.json?.['url']));

    const vidUp = await httpCall('/api/uploads/media', {
      method: 'POST',
      cookie: adminCookie,
      rawBody: Buffer.from('00000018667479706d703432', 'hex'),
      headers: { 'Content-Type': 'video/mp4', 'x-file-name': 'keep.mp4' },
    });
    assert.equal(vidUp.status, 201);
    keptVid = path.basename(String(vidUp.json?.['url']));

    orphanFile = `orphan-${crypto.randomUUID()}.jpg`;
    const orphanPath = path.join(getUploadsDir(), orphanFile);
    fs.writeFileSync(orphanPath, TINY_JPEG);
    const staleTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(orphanPath, staleTime, staleTime);

    // 2b. Seed second IG, YT, and TT accounts and verify same-platform multi-account distribution + cancel recovery + failure isolation
    const nowIso = new Date().toISOString();
    const farExp = new Date(Date.now() + 3600 * 1000).toISOString();
    const encTok = encryptSecret('multi-acct-tok');
    const ig2Id = crypto.randomUUID();
    const yt2Id = crypto.randomUUID();
    const tt2Id = crypto.randomUUID();

    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'instagram', 'business', 'ig_biz_2', '@newsplus_biz2', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [ig2Id, encTok, farExp, adminRow.id, nowIso, nowIso],
    );
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'youtube', 'channel', 'UC_NEWSPLUS_2', 'NewsPlus Channel 2', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [yt2Id, encTok, farExp, adminRow.id, nowIso, nowIso],
    );
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'tiktok', 'creator', 'tt_open_2', 'NewsPlus TikTok 2', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [tt2Id, encTok, farExp, adminRow.id, nowIso, nowIso],
    );

    const ig1Id = crypto.randomUUID();
    const yt1Id = crypto.randomUUID();
    const tt1Id = crypto.randomUUID();
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'instagram', 'business', ?, '@newsplus_biz1', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [ig1Id, `ig_biz_1_${ig1Id.slice(0, 6)}`, encTok, farExp, adminRow.id, nowIso, nowIso],
    );
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'youtube', 'channel', ?, 'NewsPlus Channel 1', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [yt1Id, `UC_NEWSPLUS_1_${yt1Id.slice(0, 6)}`, encTok, farExp, adminRow.id, nowIso, nowIso],
    );
    await db.run(
      `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
       VALUES (?, 'tiktok', 'creator', ?, 'NewsPlus TikTok 1', ?, ?, 'connected', '{}', ?, ?, ?)`,
      [tt1Id, `tt_open_1_${tt1Id.slice(0, 6)}`, encTok, farExp, adminRow.id, nowIso, nowIso],
    );
    const ig1 = { id: ig1Id };
    const yt1 = { id: yt1Id };
    const tt1 = { id: tt1Id };

    const articleId = crypto.randomUUID();
    await db.run(
      `INSERT INTO news_articles (id, external_id, title, article_url, summary, status, fetched_at)
       VALUES (?, ?, 'Multi-Account Matrix Story', 'https://newsplus.ink/article/matrix-1', 'Summary', 'new', ?)`,
      [articleId, `matrix-${articleId}`, nowIso],
    );

    const distAll = await httpCall(`/api/articles/${articleId}/distribute`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        accountIds: [ig1.id, ig2Id, yt1.id, yt2Id, tt1.id, tt2Id],
        useAi: false,
        mediaUrls: [`/api/uploads/${keptJpg}`],
      },
    });
    assert.equal(distAll.status, 201);
    const createdAll = distAll.json?.['results'] as Array<{
      postId: string;
      platform: string;
      accountId: string;
      duplicate: boolean;
    }>;
    assert.equal(createdAll.length, 6);
    assert.equal(createdAll.every((r) => !r.duplicate && Boolean(r.postId)), true);

    // Attach keptJpg to IG posts and keptVid to YT/TT posts, approve all, and test cancel + recreate
    const igFirstPostId = createdAll.find((c) => c.accountId === ig1.id)!.postId;
    const cancelRes = await httpCall(`/api/posts/${igFirstPostId}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(cancelRes.status, 200);

    // Cancelling allows recreating a new post for the exact same (articleId, ig1.id)
    const recreateRes = await httpCall('/api/posts', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        platform: 'instagram',
        accountId: ig1.id,
        articleId,
        articleUrl: 'https://newsplus.ink/article/matrix-1',
        title: 'Recreated IG Post',
        content: 'Recreated after cancel',
        mediaUrls: [`/api/uploads/${keptJpg}`],
        mediaItems: [{ url: `/api/uploads/${keptJpg}`, kind: 'image', mimeType: 'image/jpeg' }],
      },
    });
    assert.equal(recreateRes.status, 201);
    const recreatedIg1Id = String((recreateRes.json?.['post'] as Record<string, unknown>)['id']);

    // Run cleanupUnusedUploads now: orphanFile MUST be deleted, keptJpg (referenced by live posts) MUST stay!
    const cleanupRes = await cleanupUnusedUploads({ minAgeMs: 60_000 });
    assert.equal(cleanupRes.deleted.includes(orphanFile), true);
    assert.equal(fs.existsSync(orphanPath), false);
    assert.equal(fs.existsSync(path.join(getUploadsDir(), keptJpg)), true);

    // Approve recreated IG1 + IG2 and simulate IG1 failing while IG2 succeeds independently
    const ig2PostId = createdAll.find((c) => c.accountId === ig2Id)!.postId;
    await db.run(
      `UPDATE posts SET media_urls_json = ?, media_items_json = ?, status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [
        JSON.stringify([`/api/uploads/${keptJpg}`]),
        JSON.stringify([{ url: `/api/uploads/${keptJpg}`, kind: 'image', mimeType: 'image/jpeg' }]),
        nowIso,
        ig2PostId,
      ],
    );
    await db.run(
      `UPDATE posts SET status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [nowIso, recreatedIg1Id],
    );
    // Reference keptVid on a YT post for exponential backoff retry test
    const yt2PostId = createdAll.find((c) => c.accountId === yt2Id)!.postId;
    await db.run(
      `UPDATE posts SET media_urls_json = ?, media_items_json = ?, status = 'approved', approved_by = 'reberoedu@gmail.com', approved_at = ? WHERE id = ?`,
      [
        JSON.stringify([`/api/uploads/${keptVid}`]),
        JSON.stringify([{ url: `/api/uploads/${keptVid}`, kind: 'video', mimeType: 'video/mp4' }]),
        nowIso,
        yt2PostId,
      ],
    );

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      // Fail IG1 container creation permanently, succeed IG2 container & publish
      if (url.includes('/ig_biz_2/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig_pub_2_ok' }), { status: 200 });
      }
      if (url.includes('/ig_cont_2')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
      }
      if (url.includes('/ig_biz_2/media')) {
        return new Response(JSON.stringify({ id: 'ig_cont_2' }), { status: 200 });
      }
      if (url.includes('/media') && !url.includes('ig_biz_2')) {
        return new Response(
          JSON.stringify({ error: { message: 'IG Account 1 permission error', code: 10 } }),
          { status: 403 },
        );
      }
      // Return HTTP 429 rate-limit on YouTube upload initiation to verify exponential backoff scheduling
      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
        return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
          status: 429,
          headers: { 'Retry-After': '120' },
        });
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const failIg1 = await executePublishPost(recreatedIg1Id, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(failIg1.ok, false);

    // IG2 still publishes cleanly — failure on IG1 did NOT cancel or affect IG2
    const okIg2 = await executePublishPost(ig2PostId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(okIg2.ok, true);
    assert.equal(okIg2.platformPostId, 'ig_pub_2_ok');

    // Transient 429 on YT2 schedules automatic backoff retry ('scheduled', retry_count = 1, cleared lock)
    const retryYt2 = await executePublishPost(yt2PostId, {
      id: adminRow.id,
      email: 'reberoedu@gmail.com',
    });
    assert.equal(retryYt2.ok, false);
    assert.match(retryYt2.error || '', /retry #1 scheduled/i);
    const yt2After = await db.get<{ status: string; retry_count: number; publish_lock_token: string }>(
      'SELECT status, retry_count, publish_lock_token FROM posts WHERE id = ?',
      [yt2PostId],
    );
    assert.equal(yt2After?.status, 'scheduled');
    assert.equal(Number(yt2After?.retry_count), 1);
    assert.equal(yt2After?.publish_lock_token, '');
  } finally {
    globalThis.fetch = originalFetch;
    const uploadsDir = getUploadsDir();
    if (keptJpg) fs.rmSync(path.join(uploadsDir, keptJpg), { force: true });
    if (keptVid) fs.rmSync(path.join(uploadsDir, keptVid), { force: true });
    if (orphanFile) fs.rmSync(path.join(uploadsDir, orphanFile), { force: true });
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
