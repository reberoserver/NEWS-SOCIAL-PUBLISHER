import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server.ts';
import {
  addDaysToDateStr,
  getZonedDateAndTimeParts,
  zonedLocalToUtcIso,
} from '../src/utils/timezone.ts';
import { closeDb, getDb } from './db.ts';
import {
  areHeadlinesSubstantiallyIdentical,
  classifyEditorialCategory,
  classifyRwandaRelevance,
  evaluateEditorialFactuality,
  normalizeUrlForDedup,
} from './editorial.ts';
import { buildNewsroomFallbackCopy, parseRssOrAtomFeed } from './newsplus.ts';
import { executePublishPost } from './publisher.ts';
import {
  getAutoPublishDashboardStatus,
  planDailyAutoPublish,
  updateAutoPublishConfig,
} from './scheduler.ts';
import { encryptSecret, hashPassword } from './security.ts';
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

before(async () => {
  originalSqlitePath = process.env['SQLITE_PATH'];
  originalDbUrl = process.env['DATABASE_URL'];
  originalTokenKey = process.env['TOKEN_ENCRYPTION_KEY'];
  originalSessionSecret = process.env['SESSION_SECRET'];
  originalBootstrapPath = process.env['BOOTSTRAP_CONFIG_PATH'];
  originalNoAutostart = process.env['NEWSPLUS_NO_AUTOSTART'];
  originalFetch = globalThis.fetch;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsplus-editorial-test-'));
  tempDbPath = path.join(tempDir, 'editorial.db');
  tempBootstrapPath = path.join(tempDir, '.bootstrap-config.json');

  delete process.env['DATABASE_URL'];
  process.env['NEWSPLUS_NO_AUTOSTART'] = '1';
  process.env['BOOTSTRAP_CONFIG_PATH'] = tempBootstrapPath;
  process.env['SQLITE_PATH'] = tempDbPath;
  process.env['SESSION_SECRET'] = 'editorial-test-session-secret-with-at-least-32-chars';
  process.env['TOKEN_ENCRYPTION_KEY'] =
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

  await closeDb();
  resetRuntimeConfigForTesting();
  const db = await getDb();
  await hydrateRuntimeConfigCache();
  await db.run(`UPDATE app_settings SET value = 'false' WHERE key = 'auto_fetch_newsplus'`);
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

  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('editorial classifiers accurately identify Rwanda relevance, topic priorities, factuality holds, and duplicates', () => {
  // Rwanda relevance: true for genuine Kigali/Rwanda stories, false for unrelated global stories
  const rwandaSports = classifyRwandaRelevance({
    title: 'APR FC clinches dramatic win at Amahoro Stadium in Kigali',
    summary: 'Rwandan champions APR FC topped the league table after a strong second half.',
    category: 'Sports',
    region: 'East Africa',
  });
  assert.equal(rwandaSports.isRwanda, true);
  assert.equal(rwandaSports.confidence >= 40, true);

  const foreignStory = classifyRwandaRelevance({
    title: 'Champions League quarterfinal draw announced in Switzerland',
    summary: 'European clubs prepare for two-legged ties across Madrid and London.',
    category: 'Sports',
    region: 'Europe',
  });
  assert.equal(foreignStory.isRwanda, false);

  // Editorial topic classification
  assert.equal(
    classifyEditorialCategory({ title: 'Amavubi basketball qualifier tips off', summary: '', category: '' }),
    'sports',
  );
  assert.equal(
    classifyEditorialCategory({ title: 'Kigali music festival headlined by top African artists', summary: '', category: '' }),
    'entertainment',
  );
  assert.equal(
    classifyEditorialCategory({ title: 'Parliament approves national governance budget bill', summary: '', category: '' }),
    'politics',
  );
  assert.equal(
    classifyEditorialCategory({ title: 'Fintech startup raises seed round for mobile payments', summary: '', category: 'Tech' }),
    'business_tech',
  );

  // Factuality guard holds unattributed/sensational political rumor
  const rumorHold = evaluateEditorialFactuality(
    {
      title: 'Unconfirmed rumor of alleged leaked secret cabinet resignation',
      summary: 'Speculation circulated anonymously online.',
      article_url: 'https://newsplus.ink/article/rumor-1',
    },
    'politics',
  );
  assert.equal(rumorHold.requiresManualReview, true);

  // Attribution-backed standard sports story passes auto-approval
  const cleanSports = evaluateEditorialFactuality(
    {
      title: 'Rayon Sports secures away victory in league fixture',
      summary: 'Coach confirmed the starting lineup ahead of kickoff.',
      article_url: 'https://newsplus.ink/article/sports-clean-1',
    },
    'sports',
  );
  assert.equal(cleanSports.requiresManualReview, false);

  // URL normalization strips tracking params and matches canonical links
  assert.equal(
    normalizeUrlForDedup('https://newsplus.ink/story/kigali-tech?utm_source=linkedin&fbclid=xyz123/'),
    normalizeUrlForDedup('https://www.newsplus.ink/story/kigali-tech'),
  );

  // Near-duplicate headline detection
  assert.equal(
    areHeadlinesSubstantiallyIdentical(
      'Kigali hosts East African Innovation Summit for Fintech Founders',
      'Fintech Founders Gather in Kigali for East African Innovation Summit',
    ),
    true,
  );
  assert.equal(
    areHeadlinesSubstantiallyIdentical(
      'APR FC wins national basketball championship',
      'Rwanda Revenue Authority announces quarterly tax schedule',
    ),
    false,
  );
});

test('LinkedIn newsroom fallback copy and RSS parser produce structured editorial outputs', () => {
  const copy = buildNewsroomFallbackCopy(
    {
      title: 'Rwanda launches regional digital trade corridor in Kigali',
      summary: 'Officials unveiled automated customs tools expected to cut cross-border delays by 40%.',
      article_url: 'https://newsplus.ink/article/digital-corridor',
      category: 'Business',
      region: 'Rwanda',
      publisher_name: 'The New Times',
      published_at: new Date().toISOString(),
    },
    'linkedin',
  );
  assert.equal(copy.content.includes('Reported by The New Times'), true);
  assert.equal(copy.content.includes('Why it matters:'), true);
  assert.equal(copy.content.includes('https://newsplus.ink/article/digital-corridor'), true);
  assert.equal(copy.hashtags.length >= 3 && copy.hashtags.length <= 6, true);

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Kigali Wire</title>
        <item>
          <title>Amavubi squad begins training camp &amp; tactical drills</title>
          <link>https://news.example.rw/sports/amavubi-camp</link>
          <guid>item-1</guid>
          <description><![CDATA[<p>Players arrived in Kigali ahead of qualifiers.</p>]]></description>
          <category>Sports</category>
        </item>
      </channel>
    </rss>`;
  const parsed = parseRssOrAtomFeed(rssXml, {
    id: 'feed-1',
    name: 'Kigali Wire',
    url: 'https://news.example.rw/rss.xml',
    defaultCategory: 'sports',
    defaultRegion: 'Rwanda',
    enabled: true,
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'Amavubi squad begins training camp & tactical drills');
  assert.equal(parsed[0].region, 'Rwanda');
});

test('24/7 20-minute planner, automatic approval, Rwanda 30% quota prioritization, deduplication, and worker pacing work end-to-end', async () => {
  const db = await getDb();
  const now = new Date().toISOString();

  // Seed admin user and connected LinkedIn account
  const adminId = crypto.randomUUID();
  const adminEmail = 'newsroom-admin@newsplus.ink';
  await db.run(
    `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Newsroom Admin', 'admin', ?, 1)`,
    [adminId, adminEmail, await hashPassword('NewsroomPass#2026')],
  );

  const liAccountId = crypto.randomUUID();
  await db.run(
    `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'linkedin', 'personal', 'li-newsroom-1', 'News+ LinkedIn', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [
      liAccountId,
      encryptSecret('li-newsroom-token'),
      new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      adminId,
      now,
      now,
    ],
  );

  const app = await createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const httpCall = async (urlPath: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: opts.method || 'GET',
      headers: {
        Origin: baseUrl,
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      json: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    };
  };

  try {
    const loginRes = await httpCall('/api/auth/login', {
      method: 'POST',
      body: { email: adminEmail, password: 'NewsroomPass#2026' },
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.headers.get('set-cookie')!.split(';')[0];

    // Configure 24/7 20-minute schedule (72 slots/day) and enable via API endpoints
    const cfgRes = await httpCall('/api/auto-publish/config', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        dailyTarget: 72,
        publishIntervalMinutes: 20,
        regenerateScheduleTimes: true,
        timezone: 'Africa/Kigali',
        approvalMode: 'automatic',
        rwandaMinimumShare: 30,
        maxCatchupPerRun: 1,
        catchupMaxAgeMinutes: 120,
        duplicateCooldownHours: 72,
        selectedAccountIds: [liAccountId],
      },
    });
    assert.equal(cfgRes.status, 200);
    const enableRes = await httpCall('/api/auto-publish/enable', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(enableRes.status, 200);
    assert.equal(
      ((enableRes.json?.['config'] as Record<string, unknown>)['scheduleTimes'] as string[]).length,
      72,
    );

    // Seed an existing rolling-24h non-Rwanda published post 2 hours ago to trigger Rwanda >= 30% boost
    const priorPostId = crypto.randomUUID();
    const twoHoursAgoIso = new Date(Date.now() - 2 * 3600_000).toISOString();
    await db.run(
      `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, article_url, account_id, platform, status, published_at, auto_scheduled, editorial_category, is_rwanda, idempotency_key, created_by)
       VALUES (?, 'Global Tech Update', 'Global tech report', '[]', '[]', 'https://newsplus.ink/article/global-baseline', ?, 'linkedin', 'published', ?, ?, 'business_tech', ?, ?, ?)`,
      [priorPostId, liAccountId, twoHoursAgoIso, true, false, `baseline-${Date.now()}`, adminEmail],
    );

    // Compute tomorrow's 01:55 CAT (nighttime!) deterministically relative to current Kigali date
    const todayKigali = getZonedDateAndTimeParts(new Date(), 'Africa/Kigali').date;
    const targetNightDate = addDaysToDateStr(todayKigali, 1);
    const refNightDate = new Date(zonedLocalToUtcIso(targetNightDate, '01:55', 'Africa/Kigali'));
    const freshPubAt = new Date(Date.now() - 20 * 60_000).toISOString();

    const candidates = [
      {
        ext: 'ed-rw-sports-1',
        title: 'APR FC defeats Rayon Sports in thrilling Kigali derby',
        url: 'https://newsplus.ink/article/apr-rayon-derby',
        origUrl: 'https://newsplus.ink/article/apr-rayon-derby?utm_source=feed',
        summary: 'Packed Amahoro Stadium witnessed three goals in Kigali.',
        cat: 'Sports',
        region: 'Rwanda',
        edCat: 'sports',
        isRw: true,
        rwConf: 90,
      },
      {
        ext: 'ed-rw-sports-dup-url',
        title: 'Different title same tracking URL story',
        url: 'https://newsplus.ink/article/apr-rayon-derby?fbclid=duplicate123',
        origUrl: 'https://newsplus.ink/article/apr-rayon-derby?utm_medium=social',
        summary: 'Duplicate link test.',
        cat: 'Sports',
        region: 'Rwanda',
        edCat: 'sports',
        isRw: true,
        rwConf: 90,
      },
      {
        ext: 'ed-rw-sports-dup-headline',
        title: 'Thrilling Kigali Derby: APR FC Defeats Rayon Sports',
        url: 'https://newsplus.ink/article/apr-rayon-derby-repost',
        origUrl: 'https://newsplus.ink/article/apr-rayon-derby-repost',
        summary: 'Near-duplicate headline test.',
        cat: 'Sports',
        region: 'Rwanda',
        edCat: 'sports',
        isRw: true,
        rwConf: 90,
      },
      {
        ext: 'ed-rw-ent-1',
        title: 'Kigali Cultural Festival unveils 2026 Rwandan music lineup',
        url: 'https://newsplus.ink/article/kigali-festival-2026',
        origUrl: '',
        summary: 'Top Rwandan musicians and filmmakers headline Kigali concert series.',
        cat: 'Entertainment',
        region: 'Rwanda',
        edCat: 'entertainment',
        isRw: true,
        rwConf: 85,
      },
      {
        ext: 'ed-global-sports-1',
        title: 'Wimbledon semifinals wrap up in London',
        url: 'https://newsplus.ink/article/wimbledon-semis',
        origUrl: '',
        summary: 'Top seeds advance at Wimbledon championship.',
        cat: 'Sports',
        region: 'Europe',
        edCat: 'sports',
        isRw: false,
        rwConf: 0,
      },
      {
        ext: 'ed-pol-rumor-1',
        title: 'Unconfirmed rumor of alleged leaked minister memo',
        url: 'https://newsplus.ink/article/unconfirmed-memo',
        origUrl: '',
        summary: 'Anonymous speculation over policy direction.',
        cat: 'Politics',
        region: 'Global',
        edCat: 'politics',
        isRw: false,
        rwConf: 0,
      },
    ];

    for (const c of candidates) {
      await db.run(
        `INSERT INTO news_articles (id, external_id, title, article_url, original_url, summary, image_url, category, region, publisher_name, published_at, fetched_at, status, editorial_category, is_rwanda, rwanda_confidence)
         VALUES (?, ?, ?, ?, ?, ?, 'https://newsplus.ink/img/missing-auto-thumb.jpg', ?, ?, 'News+', ?, ?, 'new', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          c.ext,
          c.title,
          c.url,
          c.origUrl,
          c.summary,
          c.cat,
          c.region,
          freshPubAt,
          freshPubAt,
          c.edCat,
          c.isRw,
          c.rwConf,
        ],
      );
    }

    // Plan at 01:55 CAT (nighttime!) on targetNightDate (mocking empty News+ network fetch so only seeded candidates are used)
    const realFetchBeforePlan = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      if (String(input).includes('/api/articles')) {
        return new Response(JSON.stringify({ articles: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return realFetchBeforePlan(input as RequestInfo, init);
    }) as typeof fetch;

    const planRes = await (async () => {
      try {
        return await planDailyAutoPublish({
          referenceDate: refNightDate,
          scheduleDate: targetNightDate,
          forceSyncNews: false,
        });
      } finally {
        globalThis.fetch = realFetchBeforePlan;
      }
    })();
    // Only 4 truly distinct non-duplicate stories should be planned (2 duplicates blocked!)
    assert.equal(planRes.plannedSlots, 4);
    assert.equal(planRes.createdPosts, 4);

    const status = await getAutoPublishDashboardStatus(targetNightDate, refNightDate);
    assert.equal(status.config.dailyTarget, 72);
    assert.equal(status.summary.remainingQueue >= 3, true);
    assert.equal(status.rwandaCoverage.targetPercentage, 30);
    assert.equal(status.topicDistribution.length, 5);

    const plannedWithPosts = status.todaySlots.filter((s) => s.postId);
    assert.equal(plannedWithPosts.length, 4);

    // Nighttime slot 02:00 CAT should exist and receive the highest-priority Rwanda Sports story
    const firstNightSlot = plannedWithPosts[0];
    assert.equal(firstNightSlot.slotTime, '02:00');
    assert.equal(firstNightSlot.isRwanda, true);
    assert.equal(firstNightSlot.editorialCategory, 'sports');
    assert.equal(firstNightSlot.status, 'scheduled');
    assert.equal(firstNightSlot.approvalPolicy, 'auto-24x7-editorial');

    // Rumor story should be held in pending_approval despite automatic mode
    const heldSlot = plannedWithPosts.find((s) => s.articleTitle.includes('Unconfirmed rumor'));
    assert.ok(heldSlot);
    assert.equal(heldSlot.status, 'pending_approval');
    assert.equal(heldSlot.approvalPolicy, 'factuality-hold');

    // Verify auto-approval audit log was written
    const autoAudit = await db.get<{ action: string; details: string }>(
      `SELECT action, details FROM audit_logs WHERE resource_id = ? AND action = 'post.auto_approved'`,
      [firstNightSlot.postId],
    );
    assert.ok(autoAudit);
    assert.equal(autoAudit.details.includes('auto-24x7-editorial'), true);

    // Worker pacing & LinkedIn auto-thumbnail graceful fallback test:
    // Use real wall-clock reference because executePublishPost timestamps published_at with Date.now()
    const tickNow = new Date();
    const scheduledPostIds = plannedWithPosts
      .filter((s) => s.status === 'scheduled')
      .map((s) => s.postId!);
    assert.equal(scheduledPostIds.length, 3);

    // Slot 0: 15 min ago -> eligible for 1-per-tick catch-up
    // Slot 1: 5 min ago -> must wait for 20-min spacing (maxCatchupPerRun=1)
    // Slot 2: 4 hours ago -> expired past catchupMaxAgeMinutes=120
    await db.run(`UPDATE posts SET scheduled_at = ? WHERE id = ?`, [
      new Date(tickNow.getTime() - 15 * 60_000).toISOString(),
      scheduledPostIds[0],
    ]);
    await db.run(`UPDATE posts SET scheduled_at = ? WHERE id = ?`, [
      new Date(tickNow.getTime() - 5 * 60_000).toISOString(),
      scheduledPostIds[1],
    ]);
    await db.run(`UPDATE posts SET scheduled_at = ? WHERE id = ?`, [
      new Date(tickNow.getTime() - 4 * 3600_000).toISOString(),
      scheduledPostIds[2],
    ]);

    // Mock LinkedIn API: thumbnail URL returns 404 (tests graceful fallback), LinkedIn post succeeds!
    let liCalls = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.includes('missing-auto-thumb.jpg')) {
        return new Response('Not found', { status: 404 });
      }
      if (url.startsWith('https://api.linkedin.com/rest/posts')) {
        liCalls += 1;
        return new Response(null, {
          status: 201,
          headers: { 'x-restli-id': `urn:li:share:rw-24x7-${liCalls}` },
        });
      }
      return prevFetch(input as RequestInfo, init);
    }) as typeof fetch;

    try {
      // Disable background sync inside worker for deterministic timing
      const tick1 = await runWorkerTick({ now: tickNow, skipNewsSync: true });
      assert.equal(tick1.expiredCatchup, 1); // Slot 2 expired cleanly without flooding
      assert.equal(tick1.processed, 1); // Only Slot 0 published; Slot 1 waited
      assert.equal(tick1.succeeded, 1);

      // Immediate 5-min cPanel cron follow-up MUST respect 20-minute interval and NOT publish Slot 1 yet
      const tick5MinLater = await runWorkerTick({
        now: new Date(tickNow.getTime() + 5 * 60_000),
        skipNewsSync: true,
      });
      assert.equal(tick5MinLater.processed, 0);

      // 20 minutes later -> Slot 1 publishes cleanly!
      const tick20MinLater = await runWorkerTick({
        now: new Date(tickNow.getTime() + 20 * 60_000),
        skipNewsSync: true,
      });
      assert.equal(tick20MinLater.processed, 1);
      assert.equal(tick20MinLater.succeeded, 1);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // Verify Rwanda coverage calculation now reflects published Rwanda posts (>= 30%)
    const finalStatus = await getAutoPublishDashboardStatus(targetNightDate, new Date(tickNow.getTime() + 20 * 60_000));
    assert.equal(finalStatus.rwandaCoverage.totalPublished >= 3, true);
    assert.equal(finalStatus.rwandaCoverage.rwandaPublished >= 2, true);
    assert.equal(finalStatus.rwandaCoverage.percentage >= 50, true);
    assert.equal(finalStatus.rwandaCoverage.onTarget, true);

    // Disable endpoint check
    const disableRes = await httpCall('/api/auto-publish/disable', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(disableRes.status, 200);
    assert.equal((disableRes.json?.['config'] as Record<string, unknown>)['enabled'], false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('LinkedIn post with auto-fetched thumbnail falls back to link post on image failure, but rejects 401 auth errors', async () => {
  const db = await getDb();
  const now = new Date().toISOString();
  const userRow = await db.get<{ id: string }>('SELECT id FROM users LIMIT 1');
  const accId = crypto.randomUUID();
  await db.run(
    `INSERT INTO social_accounts (id, platform, account_type, platform_account_id, display_name, encrypted_access_token, token_expires_at, status, metadata_json, connected_by, created_at, updated_at)
     VALUES (?, 'linkedin', 'personal', 'li-fallback-1', 'LI Fallback', ?, ?, 'connected', '{}', ?, ?, ?)`,
    [accId, encryptSecret('valid-li-token'), new Date(Date.now() + 7200_000).toISOString(), userRow!.id, now, now],
  );

  // Auto-fetched article_image_url with empty media_items_json: image upload 500 -> link post fallback succeeds
  const postFallbackId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, media_items_json, article_url, article_title, article_summary, article_image_url, account_id, platform, status, approval_required, approved_by, approved_at, idempotency_key, created_by)
     VALUES (?, 'Auto Thumb Fallback', 'Coverage update', '[]', '[]', '[]', 'https://newsplus.ink/article/fallback-test', 'Auto Thumb Fallback', 'Summary', 'https://newsplus.ink/img/broken-thumb.jpg', ?, 'linkedin', 'approved', 0, 'system', ?, ?, 'system')`,
    [postFallbackId, accId, now, `li-fb-${Date.now()}`],
  );

  const prevFetch = globalThis.fetch;
  let postedBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes('broken-thumb.jpg')) {
      return new Response('Upstream error', { status: 500 });
    }
    if (url.startsWith('https://api.linkedin.com/rest/posts')) {
      postedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:fallback-ok' },
      });
    }
    return prevFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const res = await executePublishPost(postFallbackId, {
      id: 'system-worker',
      email: 'scheduler@newsplus.ink',
    });
    assert.equal(res.ok, true);
    assert.equal(postedBody?.['content'] !== undefined, true);
  } finally {
    globalThis.fetch = prevFetch;
  }

  // Simulate 401 unauthorized token expiry -> must mark post failed and NOT silently swallow auth failure
  const postAuthFailId = crypto.randomUUID();
  await db.run(
    `INSERT INTO posts (id, title, content, hashtags_json, media_urls_json, media_items_json, article_url, account_id, platform, status, approval_required, approved_by, approved_at, idempotency_key, created_by)
     VALUES (?, 'Auth Expiry Test', 'Coverage update', '[]', '[]', '[]', 'https://newsplus.ink/article/auth-test', ?, 'linkedin', 'approved', 0, 'system', ?, ?, 'system')`,
    [postAuthFailId, accId, now, `li-auth-${Date.now()}`],
  );

  globalThis.fetch = (async (input, init) => {
    if (String(input).startsWith('https://api.linkedin.com/rest/posts')) {
      return new Response(JSON.stringify({ message: 'Invalid access token' }), { status: 401 });
    }
    return prevFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const failRes = await executePublishPost(postAuthFailId, {
      id: 'system-worker',
      email: 'scheduler@newsplus.ink',
    });
    assert.equal(failRes.ok, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// Ensure updateAutoPublishConfig accepts editorialWeights updates cleanly
test('updateAutoPublishConfig normalizes and persists editorial weights and RSS feeds', async () => {
  const updated = await updateAutoPublishConfig(
    {
      editorialWeights: { sports: 40, entertainment: 20, politics: 20, business_tech: 10, other: 10 },
      approvedRssFeeds: [
        {
          id: 'rss-test-1',
          name: 'Rwanda Sports RSS',
          url: 'https://sports.example.rw/rss.xml',
          defaultCategory: 'sports',
          defaultRegion: 'Rwanda',
          enabled: true,
        },
      ],
    },
    { id: 'admin-test', email: 'newsroom-admin@newsplus.ink' },
  );
  assert.equal(updated.editorialWeights.sports, 40);
  assert.equal(updated.approvedRssFeeds.length, 1);
  assert.equal(updated.approvedRssFeeds[0].name, 'Rwanda Sports RSS');
});
