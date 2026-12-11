import crypto from 'node:crypto';
import { getPlatformSpec } from '../shared/platforms.ts';
import type { PostMediaItem, SocialPlatform } from '../shared/types.ts';
import { generateMultiPlatformArticleDrafts, generatePlatformDraftFromArticle } from './ai.ts';
import { getDb } from './db.ts';
import { normalizeHashtags } from './rules.ts';
import { getEffectiveNewsPlusBaseUrl } from './runtimeConfig.ts';
import { recordAuditLog } from './security.ts';

interface RawNewsPlusArticle {
  id: string;
  title?: string;
  originalUrl?: string;
  featuredImage?: string;
  summaryShort?: string;
  summaryMedium?: string;
  summaryDetailed?: string;
  category?: string;
  region?: string;
  publishedAt?: string;
  mainPublisher?: { name?: string };
}

export function getNewsPlusBaseUrl(): string {
  return getEffectiveNewsPlusBaseUrl();
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

export async function syncNewsPlusArticles(limit = 25): Promise<{
  fetched: number;
  inserted: number;
  updated: number;
}> {
  const baseUrl = getNewsPlusBaseUrl();
  const endpoint = `${baseUrl}/api/articles?limit=${Math.min(Math.max(limit, 1), 50)}`;

  const resp = await fetch(endpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) {
    throw new Error(`News+ API responded with HTTP ${resp.status}`);
  }
  const payload = (await resp.json()) as { articles?: RawNewsPlusArticle[] };
  const rawArticles = Array.isArray(payload.articles) ? payload.articles : [];

  const db = await getDb();
  let inserted = 0;
  let updated = 0;

  for (const raw of rawArticles) {
    if (!raw.id || !raw.title) continue;
    const articleUrl = `${baseUrl}/article/${encodeURIComponent(raw.id)}`;
    const cleanTitle = decodeHtmlEntities(raw.title);
    const summary = decodeHtmlEntities(raw.summaryMedium || raw.summaryShort || raw.summaryDetailed || '');
    const imageUrl = (raw.featuredImage || '').trim();
    const category = (raw.category || 'News').trim();
    const region = (raw.region || 'Global').trim();
    const publisherName = (raw.mainPublisher?.name || 'News+').trim();
    const publishedAt = raw.publishedAt ? new Date(raw.publishedAt).toISOString() : new Date().toISOString();

    const existing = await db.get<{ id: string }>(
      'SELECT id FROM news_articles WHERE external_id = ?',
      [raw.id],
    );

    if (existing) {
      await db.run(
        `UPDATE news_articles
         SET title = ?, article_url = ?, original_url = ?, summary = ?, image_url = ?,
             category = ?, region = ?, publisher_name = ?, published_at = ?, fetched_at = ?
         WHERE id = ?`,
        [
          cleanTitle,
          articleUrl,
          raw.originalUrl || '',
          summary,
          imageUrl,
          category,
          region,
          publisherName,
          publishedAt,
          new Date().toISOString(),
          existing.id,
        ],
      );
      updated += 1;
    } else {
      await db.run(
        `INSERT INTO news_articles (
           id, external_id, title, article_url, original_url, summary, image_url,
           category, region, publisher_name, published_at, fetched_at, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
        [
          crypto.randomUUID(),
          raw.id,
          cleanTitle,
          articleUrl,
          raw.originalUrl || '',
          summary,
          imageUrl,
          category,
          region,
          publisherName,
          publishedAt,
          new Date().toISOString(),
        ],
      );
      inserted += 1;
    }
  }

  return { fetched: rawArticles.length, inserted, updated };
}

function buildFallbackPlatformCopy(
  article: {
    title: string;
    summary: string;
    article_url: string;
    category: string;
    region: string;
  },
  platform: SocialPlatform,
): { title: string; content: string; hashtags: string[] } {
  const spec = getPlatformSpec(platform);
  const cleanSummary = article.summary ? `${article.summary.replace(/\s+/g, ' ').trim()}\n\n` : '';
  const baseTags = normalizeHashtags([
    'NewsPlus',
    article.category || 'WorldNews',
    article.region || 'Africa',
  ]);

  if (platform === 'instagram') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary}Read the full report on News+ (newsplus.ink).`,
      hashtags: normalizeHashtags([...baseTags, 'BreakingNews', 'Journalism']),
    };
  }
  if (platform === 'tiktok') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary}Follow for more updates from News+.`,
      hashtags: normalizeHashtags([...baseTags, 'NewsTok', 'Update']),
    };
  }
  if (platform === 'youtube') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary}Full story on News+: ${article.article_url}`,
      hashtags: normalizeHashtags([...baseTags, 'NewsPlus', 'VideoReport']),
    };
  }
  return {
    title: article.title.slice(0, spec.maxTitleLength),
    content: `${article.title}\n\n${cleanSummary}Read the full report on News+: ${article.article_url}`,
    hashtags: baseTags,
  };
}

export async function createDraftFromNewsArticle(params: {
  articleId: string;
  actorId: string;
  actorEmail: string;
  useAi: boolean;
  tone?: string;
  accountId?: string | null;
  platform?: SocialPlatform;
  distributionGroupId?: string | null;
  precomputedCopy?: { title: string; content: string; hashtags: string[] };
}): Promise<{ postId: string; accountId: string | null; duplicate: boolean }> {
  const platform: SocialPlatform = params.platform ?? 'linkedin';
  const db = await getDb();
  const article = await db.get<{
    id: string;
    external_id: string;
    title: string;
    article_url: string;
    summary: string;
    image_url: string;
    category: string;
    region: string;
    publisher_name: string;
  }>('SELECT * FROM news_articles WHERE id = ?', [params.articleId]);

  if (!article) {
    throw new Error('News+ article not found');
  }

  let targetAccountId: string | null = params.accountId ?? null;
  if (params.accountId === undefined || params.accountId === null || params.accountId === '') {
    const defaultAcc = await db.get<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
      [platform],
    );
    targetAccountId = defaultAcc?.id ?? null;
  }

  // Prevent duplicate non-cancelled posts for the same (article, account) pair, allowing multiple accounts on the same platform
  const existingPost = targetAccountId
    ? await db.get<{ id: string; status: string }>(
        `SELECT id, status FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' LIMIT 1`,
        [article.id, targetAccountId],
      )
    : await db.get<{ id: string; status: string }>(
        `SELECT id, status FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' LIMIT 1`,
        [article.id, platform],
      );
  if (existingPost) {
    return { postId: existingPost.id, accountId: targetAccountId, duplicate: true };
  }

  let title = article.title;
  let content = '';
  let hashtags: string[] = [];

  if (params.precomputedCopy) {
    title = params.precomputedCopy.title || article.title;
    content = params.precomputedCopy.content;
    hashtags = normalizeHashtags(params.precomputedCopy.hashtags);
  } else if (params.useAi) {
    const aiDraft = await generatePlatformDraftFromArticle({
      platform,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone || 'editorial',
    });
    title = aiDraft.title || article.title;
    content = aiDraft.content;
    hashtags = normalizeHashtags(aiDraft.hashtags);
  } else {
    const fallback = buildFallbackPlatformCopy(article, platform);
    title = fallback.title;
    content = fallback.content;
    hashtags = fallback.hashtags;
  }

  // Ensure canonical News+ link is included for link-friendly platforms
  if (
    (platform === 'linkedin' || platform === 'facebook' || platform === 'youtube') &&
    !content.includes(article.article_url)
  ) {
    content = `${content.trim()}\n\nRead full coverage on News+: ${article.article_url}`;
  }

  // For media-required image platforms (e.g. Instagram), attach featured image automatically when available
  const initialMediaUrls: string[] = [];
  const initialMediaItems: PostMediaItem[] = [];
  if (platform === 'instagram' && article.image_url) {
    initialMediaUrls.push(article.image_url);
    initialMediaItems.push({ url: article.image_url, kind: 'image' });
  }

  const platformConfig =
    platform === 'youtube'
      ? { youtubeTitle: title.slice(0, 100), youtubePrivacyStatus: 'private' as const }
      : platform === 'tiktok'
        ? { tiktokPrivacyLevel: 'SELF_ONLY' as const }
        : platform === 'facebook'
          ? { facebookPostType: 'auto' as const }
          : {};

  const postId = crypto.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${platform}-${targetAccountId || 'unassigned'}-${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, media_items_json,
       platform_config_json, distribution_group_id, article_id,
       article_url, article_title, article_summary, article_image_url,
       account_id, platform, status, ai_generated, approval_required,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
    [
      postId,
      title,
      content,
      JSON.stringify(hashtags),
      JSON.stringify(initialMediaUrls),
      JSON.stringify(initialMediaItems),
      JSON.stringify(platformConfig),
      params.distributionGroupId ?? '',
      article.id,
      article.article_url,
      article.title,
      article.summary,
      article.image_url,
      targetAccountId,
      platform,
      Boolean(params.useAi),
      true,
      idempotencyKey,
      params.actorEmail,
      now,
      now,
    ],
  );

  await db.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ?`, [article.id]);

  await recordAuditLog({
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    action: params.useAi ? 'article.ai_draft_created' : 'article.draft_created',
    resourceType: 'post',
    resourceId: postId,
    details: `Article (${platform}${targetAccountId ? `:${targetAccountId}` : ''}): ${article.title}`,
  });

  return { postId, accountId: targetAccountId, duplicate: false };
}

export async function distributeNewsArticleToPlatforms(params: {
  articleId: string;
  platforms?: SocialPlatform[];
  accountIds?: string[];
  actorId: string;
  actorEmail: string;
  useAi: boolean;
  tone?: string;
  accountIdsByPlatform?: Partial<Record<SocialPlatform, string>>;
}): Promise<{
  distributionGroupId: string;
  results: Array<{
    platform: SocialPlatform;
    accountId: string | null;
    postId: string;
    duplicate: boolean;
  }>;
}> {
  const uniquePlatforms = Array.from(new Set(params.platforms ?? []));
  const requestedAccountIds = Array.from(
    new Set((params.accountIds ?? []).map((id) => id.trim()).filter(Boolean)),
  );
  if (uniquePlatforms.length === 0 && requestedAccountIds.length === 0) {
    throw new Error('Select at least one target account or platform to distribute this News+ article.');
  }

  const db = await getDb();
  const article = await db.get<{
    id: string;
    external_id: string;
    title: string;
    article_url: string;
    summary: string;
    image_url: string;
    category: string;
    region: string;
    publisher_name: string;
  }>('SELECT * FROM news_articles WHERE id = ?', [params.articleId]);

  if (!article) {
    throw new Error('News+ article not found');
  }

  const targets: Array<{ platform: SocialPlatform; accountId: string | undefined }> = [];
  const platformsCoveredByAccounts = new Set<SocialPlatform>();

  if (requestedAccountIds.length > 0) {
    const placeholders = requestedAccountIds.map(() => '?').join(',');
    const accRows = await db.query<{ id: string; platform: string }>(
      `SELECT id, platform FROM social_accounts WHERE id IN (${placeholders})`,
      requestedAccountIds,
    );
    const accMap = new Map(accRows.map((a) => [a.id, a.platform as SocialPlatform]));
    for (const accId of requestedAccountIds) {
      const accPlatform = accMap.get(accId);
      if (accPlatform) {
        targets.push({ platform: accPlatform, accountId: accId });
        platformsCoveredByAccounts.add(accPlatform);
      }
    }
  }

  for (const p of uniquePlatforms) {
    if (!platformsCoveredByAccounts.has(p)) {
      targets.push({ platform: p, accountId: params.accountIdsByPlatform?.[p] });
    }
  }

  if (targets.length === 0) {
    throw new Error('None of the selected target accounts were found.');
  }

  // Deduplicate exact (platform, accountId) pairs while resolving unassigned default accounts
  const existingRows = await db.query<{ id: string; platform: string; account_id: string | null }>(
    `SELECT id, platform, account_id FROM posts WHERE article_id = ? AND status <> 'cancelled'`,
    [article.id],
  );
  const existingAccountSet = new Set(existingRows.map((r) => r.account_id).filter(Boolean));
  const existingUnassignedPlatforms = new Set(
    existingRows.filter((r) => !r.account_id).map((r) => r.platform as SocialPlatform),
  );

  const platformsNeedingDraft = Array.from(
    new Set(
      targets
        .filter((t) =>
          t.accountId
            ? !existingAccountSet.has(t.accountId)
            : !existingUnassignedPlatforms.has(t.platform),
        )
        .map((t) => t.platform),
    ),
  );

  let aiCopies: Partial<Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>> = {};

  if (params.useAi && platformsNeedingDraft.length > 0) {
    aiCopies = await generateMultiPlatformArticleDrafts({
      platforms: platformsNeedingDraft,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone || 'editorial',
    });
  }

  const distributionGroupId = crypto.randomUUID();
  const results: Array<{
    platform: SocialPlatform;
    accountId: string | null;
    postId: string;
    duplicate: boolean;
  }> = [];

  for (const target of targets) {
    const res = await createDraftFromNewsArticle({
      articleId: article.id,
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      useAi: params.useAi,
      tone: params.tone,
      accountId: target.accountId,
      platform: target.platform,
      distributionGroupId,
      precomputedCopy: aiCopies[target.platform],
    });
    results.push({
      platform: target.platform,
      accountId: res.accountId,
      postId: res.postId,
      duplicate: res.duplicate,
    });
  }

  return { distributionGroupId, results };
}
