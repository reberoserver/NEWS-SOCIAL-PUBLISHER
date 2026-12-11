import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { getEnvironmentStatus } from './config.ts';
import { closeDb, getDb, runMigrations } from './db.ts';
import { LinkedInApiError, validateLinkedInApiVersion } from './linkedin.ts';
import { createDraftFromNewsArticle, syncNewsPlusArticles } from './newsplus.ts';
import { consumeOAuthState, createOAuthState } from './oauthHelpers.ts';
import { executePublishPost, getUploadsDir } from './publisher.ts';
import { resolvePostStatusAfterEdit } from './rules.ts';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  sanitizeSafeHttpUrl,
  timingSafeEqualStrings,
  validateExternalHttpUrl,
  verifyPassword,
} from './security.ts';
import { runWorkerTick } from './worker.ts';

let tempDir = '';
let tempDbPath = '';
let originalSqlitePath: string | undefined;
let originalDbUrl: string | undefined;
let originalTokenKey: string | undefined;
let originalSessionSecret: string | undefined;
let originalFetch: typeof globalThis.fetch;

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

before(async () => {
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalDbUrl = process.env['DATABASE_URL'];
  originalTokenKey = process.env['TOKEN_ENCRYPTION_KEY'];
  originalSessionSecret = process.env['SESSION_SECRET'];
  originalFetch = globalThis.fetch;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-pub-test-'));
  tempDbPath = path.join(tempDir, 'test.db');

  delete process.env['DATABASE_URL'];
  process.env['SQLITE_PATH'] = tempDbPath;
  process.env['SESSION_SECRET'] = 'test-session-secret-with-at-least-32-chars-1234';
  process.env['TOKEN_ENCRYPTION_KEY'] =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  await closeDb();
  const db = await getDb();
  // Keep News+ background sync disabled during deterministic worker unit tests unless explicitly invoked
  await db.run(`UPDATE app_settings SET value = 'false' WHERE key = 'auto_fetch_newsplus'`);
});

after(async () => {
  globalThis.fetch = originalFetch;
  await closeDb();
  if (originalSqlitePath !== undefined) process.env['SQLITE_PATH'] = originalSqlitePath;
  else delete process.env['SQLITE_PATH'];
  if (originalDbUrl !== undefined) process.env['DATABASE_URL'] = originalDbUrl;
  if (originalTokenKey !== undefined) process.env['TOKEN_ENCRYPTION_KEY'] = originalTokenKey;
  else delete process.env['TOKEN_ENCRYPTION_KEY'];
  if (originalSessionSecret !== undefined) process.env['SESSION_SECRET'] = originalSessionSecret;
  else delete process.env['SESSION_SECRET'];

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
    ['001_initial.sql', '002_indexes_and_validation.sql', '003_oauth_and_worker_locks.sql'],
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

test('OAuth state generation persists in DB across restarts and enforces single-use CSRF nonce validation', async () => {
  const db = await getDb();
  const userId = crypto.randomUUID();
  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'OAuth Test', 'admin', 'scrypt:a:b', 1)`,
    [userId, `oauth-${userId}@newsplus.ink`],
  );

  const pair1 = await createOAuthState(userId);
  assert.deepEqual(await consumeOAuthState(pair1.state, 'wrong-nonce'), { valid: false });
  // State should have been deleted on failed check (prevent brute force replay)
  assert.deepEqual(await consumeOAuthState(pair1.state, pair1.nonce), { valid: false });

  // Simulate application restart / separate worker process via closeDb() before callback arrives
  const pair2 = await createOAuthState(userId);
  await closeDb();
  assert.deepEqual(await consumeOAuthState(pair2.state, pair2.nonce), {
    valid: true,
    userId,
  });
  // Single-use replay rejected
  assert.deepEqual(await consumeOAuthState(pair2.state, pair2.nonce), { valid: false });

  // Expired DB state is rejected
  const pair3 = await createOAuthState(userId);
  const db2 = await getDb();
  await db2.run(`UPDATE oauth_states SET expires_at = ?`, [new Date(Date.now() - 5000).toISOString()]);
  assert.deepEqual(await consumeOAuthState(pair3.state, pair3.nonce), { valid: false });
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
    article?: { source: string; thumbnail?: string };
  };
  assert.equal(lastArticleContent.article?.source, 'https://newsplus.ink/article/art-kigali-01');
  assert.equal(lastArticleContent.article?.thumbnail, 'urn:li:image:thumb-001');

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
