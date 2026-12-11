import crypto from 'node:crypto';
import { getDb } from './db.ts';
import { generateLinkedInDraftFromArticle } from './ai.ts';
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

export async function createDraftFromNewsArticle(params: {
  articleId: string;
  actorId: string;
  actorEmail: string;
  useAi: boolean;
  tone?: string;
  accountId?: string | null;
}): Promise<{ postId: string; duplicate: boolean }> {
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

  // Prevent duplicate posts for the same article
  const existingPost = await db.get<{ id: string; status: string }>(
    `SELECT id, status FROM posts WHERE article_id = ? AND status <> 'cancelled' LIMIT 1`,
    [article.id],
  );
  if (existingPost) {
    return { postId: existingPost.id, duplicate: true };
  }

  let content = '';
  let hashtags: string[] = [];

  if (params.useAi) {
    const aiDraft = await generateLinkedInDraftFromArticle({
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone || 'editorial',
    });
    content = aiDraft.content;
    hashtags = normalizeHashtags(aiDraft.hashtags);
  } else {
    const cleanSummary = article.summary
      ? `${article.summary.replace(/\s+/g, ' ').trim()}\n\n`
      : '';
    content = `${article.title}\n\n${cleanSummary}Read the full report on News+: ${article.article_url}`;
    hashtags = normalizeHashtags([
      'NewsPlus',
      article.category || 'WorldNews',
      article.region || 'Africa',
    ]);
  }

  // Ensure canonical News+ link is always included
  if (!content.includes(article.article_url)) {
    content = `${content.trim()}\n\nRead full coverage on News+: ${article.article_url}`;
  }

  let targetAccountId = params.accountId ?? null;
  if (!targetAccountId) {
    const defaultAcc = await db.get<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = 'linkedin' AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
    );
    targetAccountId = defaultAcc?.id ?? null;
  }

  const postId = crypto.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO posts (
       id, title, content, hashtags_json, media_urls_json, article_id,
       article_url, article_title, article_summary, article_image_url,
       account_id, platform, status, ai_generated, approval_required,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, 'linkedin', 'draft', ?, 1, ?, ?, ?, ?)`,
    [
      postId,
      article.title,
      content,
      JSON.stringify(hashtags),
      article.id,
      article.article_url,
      article.title,
      article.summary,
      article.image_url,
      targetAccountId,
      params.useAi ? 1 : 0,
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
    details: `Article: ${article.title}`,
  });

  return { postId, duplicate: false };
}
