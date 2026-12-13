import crypto from 'node:crypto';
import { getPlatformSpec } from '../shared/platforms.ts';
import type { ApprovedRssFeed, EditorialCategory, PostMediaItem, SocialPlatform } from '../shared/types.ts';
import { generateMultiPlatformArticleDrafts, generatePlatformDraftFromArticle } from './ai.ts';
import { getDb } from './db.ts';
import {
  classifyEditorialCategory,
  classifyRwandaRelevance,
  normalizeHeadlineForDedup,
  normalizeUrlForDedup,
} from './editorial.ts';
import { normalizeHashtags } from './rules.ts';
import { getEffectiveNewsPlusBaseUrl } from './runtimeConfig.ts';
import { recordAuditLog, validateExternalHttpUrl } from './security.ts';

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

function stripXmlHtml(raw: string): string {
  const withoutCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1');
  const withoutTags = withoutCdata.replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutTags);
}

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = re.exec(block);
  return match ? stripXmlHtml(match[1]) : '';
}

function extractRssImage(block: string): string {
  const mediaMatch = /<(?:media:content|media:thumbnail|enclosure)\b[^>]*url=["'](https?:\/\/[^"']+)["']/i.exec(block);
  if (mediaMatch?.[1]) return mediaMatch[1].trim();
  const imgMatch = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(block);
  return imgMatch?.[1] ? imgMatch[1].trim() : '';
}

export function parseRssOrAtomFeed(
  xml: string,
  feed: ApprovedRssFeed,
): Array<{
  externalId: string;
  title: string;
  articleUrl: string;
  originalUrl: string;
  summary: string;
  imageUrl: string;
  category: string;
  region: string;
  publisherName: string;
  publishedAt: string;
}> {
  const items: Array<{
    externalId: string;
    title: string;
    articleUrl: string;
    originalUrl: string;
    summary: string;
    imageUrl: string;
    category: string;
    region: string;
    publisherName: string;
    publishedAt: string;
  }> = [];

  const rssMatches = Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  const atomMatches =
    rssMatches.length === 0 ? Array.from(xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) : [];

  for (const m of rssMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, 'title');
    const link = extractXmlTag(block, 'link') || extractXmlTag(block, 'guid');
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const guid = extractXmlTag(block, 'guid') || link;
    const desc =
      extractXmlTag(block, 'description') ||
      extractXmlTag(block, 'content:encoded') ||
      '';
    const pubDateRaw = extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'dc:date');
    const parsedPub = pubDateRaw ? new Date(pubDateRaw) : new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime())
      ? new Date().toISOString()
      : parsedPub.toISOString();
    const category = extractXmlTag(block, 'category') || feed.defaultCategory || 'News';
    const hash = crypto.createHash('sha1').update(`${feed.id}:${guid}`).digest('hex').slice(0, 16);

    items.push({
      externalId: `rss-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: desc.slice(0, 420),
      imageUrl: extractRssImage(block),
      category,
      region: feed.defaultRegion || 'Global',
      publisherName: feed.name || 'RSS Feed',
      publishedAt,
    });
  }

  for (const m of atomMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, 'title');
    const linkAttr = /<link\b[^>]*href=["'](https?:\/\/[^"']+)["']/i.exec(block)?.[1] || '';
    const link = linkAttr || extractXmlTag(block, 'id');
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const entryId = extractXmlTag(block, 'id') || link;
    const summary = extractXmlTag(block, 'summary') || extractXmlTag(block, 'content') || '';
    const updatedRaw = extractXmlTag(block, 'published') || extractXmlTag(block, 'updated');
    const parsedPub = updatedRaw ? new Date(updatedRaw) : new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime())
      ? new Date().toISOString()
      : parsedPub.toISOString();
    const hash = crypto.createHash('sha1').update(`${feed.id}:${entryId}`).digest('hex').slice(0, 16);

    items.push({
      externalId: `atom-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: summary.slice(0, 420),
      imageUrl: extractRssImage(block),
      category: feed.defaultCategory || 'News',
      region: feed.defaultRegion || 'Global',
      publisherName: feed.name || 'RSS Feed',
      publishedAt,
    });
  }

  return items;
}

async function upsertClassifiedArticle(
  db: Awaited<ReturnType<typeof getDb>>,
  item: {
    externalId: string;
    title: string;
    articleUrl: string;
    originalUrl: string;
    summary: string;
    imageUrl: string;
    category: string;
    region: string;
    publisherName: string;
    publishedAt: string;
  },
): Promise<'inserted' | 'updated'> {
  const editorialCategory = classifyEditorialCategory(item);
  const rwandaMatch = classifyRwandaRelevance(item);
  const normalizedUrl = normalizeUrlForDedup(item.originalUrl || item.articleUrl);
  const normalizedTitle = normalizeHeadlineForDedup(item.title);
  const nowIso = new Date().toISOString();

  const existing = await db.get<{ id: string }>(
    'SELECT id FROM news_articles WHERE external_id = ?',
    [item.externalId],
  );

  if (existing) {
    await db.run(
      `UPDATE news_articles
       SET title = ?, article_url = ?, original_url = ?, summary = ?, image_url = ?,
           category = ?, region = ?, publisher_name = ?, published_at = ?, fetched_at = ?,
           editorial_category = ?, is_rwanda = ?, rwanda_confidence = ?,
           normalized_url = ?, normalized_title = ?
       WHERE id = ?`,
      [
        item.title,
        item.articleUrl,
        item.originalUrl,
        item.summary,
        item.imageUrl,
        item.category,
        item.region,
        item.publisherName,
        item.publishedAt,
        nowIso,
        editorialCategory,
        rwandaMatch.isRwanda,
        rwandaMatch.confidence,
        normalizedUrl,
        normalizedTitle,
        existing.id,
      ],
    );
    return 'updated';
  }

  await db.run(
    `INSERT INTO news_articles (
       id, external_id, title, article_url, original_url, summary, image_url,
       category, region, publisher_name, published_at, fetched_at, status,
       editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      item.externalId,
      item.title,
      item.articleUrl,
      item.originalUrl,
      item.summary,
      item.imageUrl,
      item.category,
      item.region,
      item.publisherName,
      item.publishedAt,
      nowIso,
      editorialCategory,
      rwandaMatch.isRwanda,
      rwandaMatch.confidence,
      normalizedUrl,
      normalizedTitle,
    ],
  );
  return 'inserted';
}

export async function syncNewsPlusArticles(
  limit = 25,
  overrideFeeds?: ApprovedRssFeed[],
): Promise<{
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
  let fetched = rawArticles.length;
  let inserted = 0;
  let updated = 0;

  for (const raw of rawArticles) {
    if (!raw.id || !raw.title) continue;
    const articleUrl = `${baseUrl}/article/${encodeURIComponent(raw.id)}`;
    const cleanTitle = decodeHtmlEntities(raw.title);
    const summary = decodeHtmlEntities(raw.summaryMedium || raw.summaryShort || raw.summaryDetailed || '').slice(0, 600);
    const imageUrl = (raw.featuredImage || '').trim();
    const category = (raw.category || 'News').trim();
    const region = (raw.region || 'Global').trim();
    const publisherName = (raw.mainPublisher?.name || 'News+').trim();
    const parsedPub = raw.publishedAt ? new Date(raw.publishedAt) : null;
    const publishedAt =
      parsedPub && !Number.isNaN(parsedPub.getTime())
        ? parsedPub.toISOString()
        : new Date().toISOString();

    const outcome = await upsertClassifiedArticle(db, {
      externalId: raw.id,
      title: cleanTitle,
      articleUrl,
      originalUrl: raw.originalUrl || '',
      summary,
      imageUrl,
      category,
      region,
      publisherName,
      publishedAt,
    });
    if (outcome === 'inserted') inserted += 1;
    else updated += 1;
  }

  // Optional admin-approved RSS/Atom feeds
  let feeds: ApprovedRssFeed[] = overrideFeeds ?? [];
  if (!overrideFeeds) {
    try {
      const cfgRow = await db.get<{ approved_rss_feeds_json?: string }>(
        `SELECT approved_rss_feeds_json FROM auto_publish_config WHERE id = 'default'`,
      );
      const parsed = JSON.parse(String(cfgRow?.approved_rss_feeds_json || '[]')) as ApprovedRssFeed[];
      if (Array.isArray(parsed)) feeds = parsed;
    } catch {
      feeds = [];
    }
  }

  for (const feed of feeds) {
    if (!feed?.enabled || !feed.url) continue;
    try {
      validateExternalHttpUrl(feed.url);
      const rssResp = await fetch(feed.url, {
        headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!rssResp.ok) continue;
      const xml = await rssResp.text();
      const parsedItems = parseRssOrAtomFeed(xml, feed);
      fetched += parsedItems.length;
      for (const rssItem of parsedItems) {
        const outcome = await upsertClassifiedArticle(db, rssItem);
        if (outcome === 'inserted') inserted += 1;
        else updated += 1;
      }
    } catch {
      // Non-fatal: continue even if an optional RSS feed fails temporarily
    }
  }

  return { fetched, inserted, updated };
}

function buildWhyItMattersLine(
  editorialCategory: EditorialCategory,
  isRwanda: boolean,
): string {
  if (isRwanda) {
    switch (editorialCategory) {
      case 'sports':
        return 'Why it matters: Highlights Rwanda’s growing momentum across competitive sports, athlete development, and international fixtures.';
      case 'entertainment':
        return 'Why it matters: Reflects the expanding reach of Rwanda’s creative industry and regional cultural exchange.';
      case 'politics':
        return 'Why it matters: Signals key policy and diplomatic developments shaping governance and regional cooperation in Rwanda.';
      case 'business_tech':
        return 'Why it matters: Tracks investment, digital innovation, and economic activity influencing Rwanda’s growth trajectory.';
      default:
        return 'Why it matters: Provides timely national context for readers following developments across Rwanda.';
    }
  }
  switch (editorialCategory) {
    case 'sports':
      return 'Why it matters: Key developments for fans and stakeholders tracking major regional and global sporting competitions.';
    case 'entertainment':
      return 'Why it matters: Captures major shifts across music, cinema, and cultural moments shaping audiences worldwide.';
    case 'politics':
      return 'Why it matters: Offers important context on policy decisions and international affairs with broader regional impact.';
    case 'business_tech':
      return 'Why it matters: Points to market, technology, and industry trends influencing global and African economies.';
    default:
      return 'Why it matters: Keeps readers informed on consequential developments with verified reporting.';
  }
}

export function buildNewsroomFallbackCopy(
  article: {
    title: string;
    summary: string;
    article_url: string;
    category: string;
    region: string;
    publisher_name?: string;
    published_at?: string | null;
    editorial_category?: string;
    is_rwanda?: number | boolean;
  },
  platform: SocialPlatform,
): { title: string; content: string; hashtags: string[] } {
  const spec = getPlatformSpec(platform);
  const cleanSummary = article.summary ? article.summary.replace(/\s+/g, ' ').trim() : '';
  const editorialCat = (article.editorial_category as EditorialCategory) || classifyEditorialCategory(article);
  const isRwanda =
    article.is_rwanda !== undefined
      ? Boolean(article.is_rwanda)
      : classifyRwandaRelevance(article).isRwanda;
  const publisher = (article.publisher_name || 'News+').trim();
  const dateLabel =
    article.published_at && !Number.isNaN(new Date(article.published_at).getTime())
      ? new Date(article.published_at).toISOString().slice(0, 10)
      : '';

  const categoryTag =
    editorialCat === 'sports'
      ? 'Sports'
      : editorialCat === 'entertainment'
        ? 'Entertainment'
        : editorialCat === 'politics'
          ? 'Politics'
          : editorialCat === 'business_tech'
            ? 'BusinessTech'
            : article.category || 'WorldNews';

  const baseTags = normalizeHashtags([
    'NewsPlus',
    isRwanda ? 'Rwanda' : '',
    categoryTag,
    isRwanda ? 'Kigali' : article.region || 'Africa',
    'Journalism',
  ]).slice(0, platform === 'linkedin' ? 6 : spec.maxHashtags);

  if (platform === 'instagram') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary ? `${cleanSummary}\n\n` : ''}Reported via ${publisher}. Read the full report on News+ (newsplus.ink).`,
      hashtags: normalizeHashtags([...baseTags, 'NewsUpdate']),
    };
  }
  if (platform === 'tiktok') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary ? `${cleanSummary}\n\n` : ''}Follow for verified updates from News+.`,
      hashtags: normalizeHashtags([...baseTags, 'NewsTok']),
    };
  }
  if (platform === 'youtube') {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}\n\n${cleanSummary ? `${cleanSummary}\n\n` : ''}Full story on News+: ${article.article_url}`,
      hashtags: normalizeHashtags([...baseTags, 'VideoReport']),
    };
  }
  if (platform === 'linkedin') {
    const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ''} · ${categoryTag}${isRwanda ? ' · Rwanda' : article.region ? ` · ${article.region}` : ''}.`;
    const whyLine = buildWhyItMattersLine(editorialCat, isRwanda);
    const parts = [
      article.title,
      cleanSummary || `Verified coverage from ${publisher} now available on News+.`,
      attributionLine,
      whyLine,
      `Read the full report on News+: ${article.article_url}`,
    ];
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: parts.join('\n\n'),
      hashtags: baseTags,
    };
  }
  return {
    title: article.title.slice(0, spec.maxTitleLength),
    content: `${article.title}\n\n${cleanSummary ? `${cleanSummary}\n\n` : ''}Read the full report on News+: ${article.article_url}`,
    hashtags: baseTags,
  };
}

export async function createDraftFromNewsArticle(params: {
  articleId: string;
  actorId: string;
  actorEmail: string;
  useAi?: boolean;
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
    original_url: string;
    summary: string;
    image_url: string;
    category: string;
    region: string;
    publisher_name: string;
    published_at: string | null;
    editorial_category?: string;
    is_rwanda?: number | boolean;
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

  const editorialCategory =
    (article.editorial_category as EditorialCategory) || classifyEditorialCategory(article);
  const isRwanda =
    article.is_rwanda !== undefined
      ? Boolean(article.is_rwanda)
      : classifyRwandaRelevance(article).isRwanda;

  let title = article.title;
  let content = '';
  let hashtags: string[] = [];

  if (params.precomputedCopy) {
    title = params.precomputedCopy.title || article.title;
    content = params.precomputedCopy.content;
    hashtags = normalizeHashtags(params.precomputedCopy.hashtags);
  } else if (params.tone && params.tone !== 'editorial') {
    const draft = await generatePlatformDraftFromArticle({
      platform,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      publishedAt: article.published_at,
      tone: params.tone,
    });
    title = draft.title || article.title;
    content = draft.content;
    hashtags = normalizeHashtags(draft.hashtags);
  } else {
    const fallback = buildNewsroomFallbackCopy(article, platform);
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
       editorial_category, is_rwanda,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      false,
      true,
      editorialCategory,
      isRwanda,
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
    action: 'article.draft_created',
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
  useAi?: boolean;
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

  let generatedCopies: Partial<Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>> = {};

  if (platformsNeedingDraft.length > 0 && params.tone && params.tone !== 'editorial') {
    generatedCopies = await generateMultiPlatformArticleDrafts({
      platforms: platformsNeedingDraft,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone,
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
      useAi: false,
      tone: params.tone,
      accountId: target.accountId,
      platform: target.platform,
      distributionGroupId,
      precomputedCopy: generatedCopies[target.platform],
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
