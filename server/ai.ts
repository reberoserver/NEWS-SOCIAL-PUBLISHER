import { getPlatformSpec } from '../shared/platforms.ts';
import type { EditorialCategory, SocialPlatform } from '../shared/types.ts';
import {
  EDITORIAL_CATEGORY_LABELS,
  classifyEditorialCategory,
  classifyRwandaRelevance,
} from './editorial.ts';
import { normalizeHashtags } from './rules.ts';

const TOPIC_STOPWORDS = new Set([
  'about', 'after', 'again', 'against', 'all', 'also', 'amid', 'among', 'and', 'another', 'are',
  'around', 'because', 'been', 'before', 'being', 'between', 'both', 'brief', 'could', 'daily',
  'during', 'each', 'first', 'from', 'full', 'have', 'here', 'into', 'just', 'like', 'make',
  'many', 'more', 'most', 'much', 'must', 'news', 'next', 'only', 'other', 'our', 'over', 'people',
  'read', 'report', 'reported', 'said', 'says', 'should', 'some', 'story', 'such', 'than', 'that',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'today', 'under',
  'update', 'using', 'very', 'want', 'were', 'what', 'when', 'where', 'which', 'while', 'will',
  'with', 'would', 'your',
]);

const CATEGORY_HASHTAGS: Record<EditorialCategory, string[]> = {
  sports: ['Sports', 'AfricaSports'],
  entertainment: ['Entertainment', 'Culture'],
  politics: ['Politics', 'Governance'],
  business_tech: ['Business', 'Innovation'],
  other: ['NewsPlus', 'Headlines'],
};

const TONE_LEAD_IN: Record<string, Record<SocialPlatform, string>> = {
  executive: {
    linkedin: 'Executive Brief:',
    facebook: 'Key Briefing:',
    instagram: 'Executive Snapshot',
    youtube: 'Executive News Brief',
    tiktok: 'Briefing',
  },
  breaking: {
    linkedin: 'Developing Dispatch:',
    facebook: 'Breaking Update:',
    instagram: 'Developing Update',
    youtube: 'Breaking Report',
    tiktok: 'Breaking',
  },
  analytical: {
    linkedin: 'Editorial Analysis:',
    facebook: 'Closer Look:',
    instagram: 'Editorial Insight',
    youtube: 'Analytical Report',
    tiktok: 'Explainer',
  },
  editorial: {
    linkedin: '',
    facebook: '',
    instagram: '',
    youtube: '',
    tiktok: '',
  },
};

function resolveToneKey(rawTone?: string): keyof typeof TONE_LEAD_IN {
  const t = (rawTone || '').toLowerCase();
  if (t.includes('break')) return 'breaking';
  if (t.includes('exec') || t.includes('policy')) return 'executive';
  if (t.includes('analy') || t.includes('thought')) return 'analytical';
  return 'editorial';
}

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function extractDeterministicHashtags(params: {
  title?: string;
  content?: string;
  category?: string;
  region?: string;
  maxTags?: number;
}): string[] {
  const maxTags = Math.min(Math.max(params.maxTags ?? 5, 1), 8);
  const editorialCat = classifyEditorialCategory({
    title: params.title,
    summary: params.content,
    category: params.category,
  });
  const rwanda = classifyRwandaRelevance({
    title: params.title,
    summary: params.content,
    category: params.category,
    region: params.region,
  });

  const tags: string[] = ['NewsPlus'];
  if (rwanda.isRwanda) {
    tags.push('Rwanda', 'Kigali');
  }
  for (const catTag of CATEGORY_HASHTAGS[editorialCat]) {
    tags.push(catTag);
  }

  // Extract capitalized keywords or long topic words deterministically
  const sourceText = `${params.title || ''} ${params.content || ''}`;
  const words = sourceText
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !TOPIC_STOPWORDS.has(w.toLowerCase()));

  for (const word of words) {
    if (normalizeHashtags(tags).length >= maxTags) break;
    const formatted = word.charAt(0).toUpperCase() + word.slice(1);
    tags.push(formatted);
  }

  return normalizeHashtags(tags).slice(0, maxTags);
}

function buildWhyItMatters(category: EditorialCategory, isRwanda: boolean): string {
  if (category === 'sports') {
    return isRwanda
      ? 'Why it matters: Highlights competitive momentum, fan engagement, and talent development across Rwandan sports.'
      : 'Why it matters: Major fixtures and tournament milestones continue to draw strong regional interest.';
  }
  if (category === 'entertainment') {
    return isRwanda
      ? 'Why it matters: Spotlights Rwanda’s expanding creative sector, artists, and cultural events.'
      : 'Why it matters: Reflects leading developments across regional and global arts and culture.';
  }
  if (category === 'politics') {
    return isRwanda
      ? 'Why it matters: Tracks policy execution, public institutions, and regional diplomacy involving Rwanda.'
      : 'Why it matters: Policy decisions and diplomatic talks directly shape regional governance and stability.';
  }
  if (category === 'business_tech') {
    return isRwanda
      ? 'Why it matters: Signals investment, digital innovation, and private-sector growth across Rwanda.'
      : 'Why it matters: Market and technology shifts carry direct implications for founders, trade, and capital.';
  }
  return isRwanda
    ? 'Why it matters: Verified public-interest reporting from across Rwanda.'
    : 'Why it matters: Concise reporting curated by the News+ editorial desk.';
}

export async function generatePlatformDraftFromArticle(params: {
  platform: SocialPlatform;
  title: string;
  summary: string;
  articleUrl: string;
  category?: string;
  region?: string;
  publisherName?: string;
  publishedAt?: string | null;
  tone?: string;
}): Promise<{ title: string; content: string; hashtags: string[] }> {
  const spec = getPlatformSpec(params.platform);
  const title = cleanText(params.title || 'News+ Update');
  const summary = cleanText(params.summary || '');
  const publisher = cleanText(params.publisherName || 'News+');
  const toneKey = resolveToneKey(params.tone);
  const lead = TONE_LEAD_IN[toneKey][params.platform];
  const editorialCat = classifyEditorialCategory({
    title,
    summary,
    category: params.category,
  });
  const rwanda = classifyRwandaRelevance({
    title,
    summary,
    category: params.category,
    region: params.region,
    publisherName: publisher,
    articleUrl: params.articleUrl,
  });

  const hashtags = extractDeterministicHashtags({
    title,
    content: summary,
    category: params.category,
    region: params.region,
    maxTags: params.platform === 'instagram' ? 7 : 5,
  });

  const parsedPubDate = params.publishedAt ? new Date(params.publishedAt) : null;
  const dateLabel =
    parsedPubDate && !Number.isNaN(parsedPubDate.getTime())
      ? parsedPubDate.toISOString().slice(0, 10)
      : '';
  const headlineLine = lead ? `${lead} ${title}` : title;
  const trimmedTitle = headlineLine.slice(0, spec.maxTitleLength);

  if (params.platform === 'instagram') {
    const bodyParts = [
      headlineLine,
      summary || `Verified coverage reported by ${publisher}.`,
      `Reported via ${publisher}. Full coverage on News+ (newsplus.ink).`,
    ];
    return {
      title: trimmedTitle,
      content: bodyParts.filter(Boolean).join('\n\n').slice(0, spec.maxCaptionLength),
      hashtags,
    };
  }

  if (params.platform === 'tiktok') {
    const hook = summary ? `${headlineLine}\n\n${summary}` : headlineLine;
    return {
      title: trimmedTitle,
      content: `${hook}\n\nFollow for verified updates from News+.`.slice(0, spec.maxCaptionLength),
      hashtags,
    };
  }

  if (params.platform === 'youtube') {
    const parts = [
      headlineLine,
      summary || `Verified report via ${publisher}.`,
      params.articleUrl ? `Read full story on News+: ${params.articleUrl}` : '',
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts.join('\n\n').slice(0, spec.maxCaptionLength),
      hashtags,
    };
  }

  if (params.platform === 'facebook') {
    const parts = [
      headlineLine,
      summary || `Latest coverage from ${publisher}.`,
      params.articleUrl ? `Read full coverage on News+: ${params.articleUrl}` : '',
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts.join('\n\n').slice(0, spec.maxCaptionLength),
      hashtags,
    };
  }

  // LinkedIn editorial format: clear headline, factual summary, source attribution, context, canonical URL
  const catLabel = EDITORIAL_CATEGORY_LABELS[editorialCat];
  const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ''} · ${catLabel}${rwanda.isRwanda ? ' · Rwanda' : params.region ? ` · ${params.region}` : ''}.`;
  const whyLine = buildWhyItMatters(editorialCat, rwanda.isRwanda);
  const parts = [
    headlineLine,
    summary || `Verified coverage from ${publisher} now available on News+.`,
    attributionLine,
    whyLine,
    params.articleUrl ? `Read the full report on News+: ${params.articleUrl}` : '',
  ].filter(Boolean);

  return {
    title: trimmedTitle,
    content: parts.join('\n\n').slice(0, spec.maxCaptionLength),
    hashtags,
  };
}

export async function generateMultiPlatformArticleDrafts(params: {
  platforms: SocialPlatform[];
  title: string;
  summary: string;
  articleUrl: string;
  category?: string;
  region?: string;
  publisherName?: string;
  publishedAt?: string | null;
  tone?: string;
}): Promise<Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>> {
  const result = {} as Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>;
  for (const platform of params.platforms) {
    result[platform] = await generatePlatformDraftFromArticle({
      platform,
      title: params.title,
      summary: params.summary,
      articleUrl: params.articleUrl,
      category: params.category,
      region: params.region,
      publisherName: params.publisherName,
      publishedAt: params.publishedAt,
      tone: params.tone,
    });
  }
  return result;
}

export async function generatePlatformTopicPost(params: {
  topic: string;
  platform: SocialPlatform;
  tone?: string;
  audience?: string;
  includeUrl?: string;
}): Promise<{ title: string; content: string; hashtags: string[] }> {
  const spec = getPlatformSpec(params.platform);
  const topic = cleanText(params.topic);
  const sentences = splitSentences(topic);
  const headline =
    sentences[0] && sentences[0].length <= 120
      ? sentences[0]
      : topic.slice(0, 110).trim();
  const body =
    sentences.length > 1
      ? sentences.slice(1).join(' ')
      : topic;

  const audienceNote = params.audience?.trim()
    ? `Key perspective for ${params.audience.trim()}.`
    : '';

  const draft = await generatePlatformDraftFromArticle({
    platform: params.platform,
    title: headline,
    summary: [body, audienceNote].filter(Boolean).join(' '),
    articleUrl: params.includeUrl || '',
    publisherName: 'News+',
    tone: params.tone || 'editorial',
  });

  return {
    title: draft.title.slice(0, spec.maxTitleLength),
    content: draft.content.slice(0, spec.maxCaptionLength),
    hashtags: draft.hashtags,
  };
}

export async function transformPostContent(params: {
  content: string;
  mode: 'rewrite' | 'shorten' | 'improve' | 'hashtags';
  platform?: SocialPlatform;
  tone?: string;
}): Promise<{ content: string; hashtags: string[] }> {
  const platform: SocialPlatform = params.platform ?? 'linkedin';
  const spec = getPlatformSpec(platform);
  const original = params.content.trim();
  const hashtags = extractDeterministicHashtags({
    content: original,
    maxTags: spec.recommendedHashtags || 5,
  });

  if (params.mode === 'hashtags') {
    return { content: original, hashtags };
  }

  // Extract any canonical URL to preserve link fidelity
  const urlMatch = original.match(/https?:\/\/\S+/i);
  const preservedUrl = urlMatch ? urlMatch[0] : '';
  const bodyWithoutUrl = preservedUrl
    ? original.replace(preservedUrl, '').replace(/\s+\n/g, '\n').trim()
    : original;

  const lines = bodyWithoutUrl
    .split(/\n+/)
    .map((l) => cleanText(l))
    .filter(Boolean);
  const sentences = splitSentences(lines.join(' '));

  let transformed = bodyWithoutUrl;

  if (params.mode === 'shorten') {
    const conciseSentences = sentences.slice(0, 2).join(' ');
    const targetMax = Math.min(spec.maxCaptionLength - 60, 420);
    transformed = conciseSentences.slice(0, targetMax).trim();
    if (preservedUrl && platform !== 'instagram') {
      transformed = `${transformed}\n\nRead more: ${preservedUrl}`;
    }
  } else if (params.mode === 'rewrite') {
    const toneKey = resolveToneKey(params.tone);
    const lead = TONE_LEAD_IN[toneKey][platform] || 'News+ Update:';
    const headline = lines[0] || sentences[0] || '';
    const detail = lines.slice(1).join('\n\n') || sentences.slice(1).join(' ');
    const cleanedHeadline = headline.replace(/^(Executive Brief:|Key Briefing:|Developing Dispatch:|Breaking Update:|Editorial Analysis:|News\+ Update:)\s*/i, '');
    const parts = [
      lead ? `${lead} ${cleanedHeadline}` : cleanedHeadline,
      detail,
      preservedUrl && platform !== 'instagram' ? `Full coverage: ${preservedUrl}` : '',
    ].filter(Boolean);
    transformed = parts.join('\n\n');
  } else {
    // 'improve': normalize spacing, strip redundant whitespace, preserve structure & canonical attribution
    const dedupedLines: string[] = [];
    for (const line of lines) {
      if (!dedupedLines.some((prev) => prev.toLowerCase() === line.toLowerCase())) {
        dedupedLines.push(line);
      }
    }
    transformed = dedupedLines.join('\n\n');
    if (preservedUrl && platform !== 'instagram' && !transformed.includes(preservedUrl)) {
      transformed = `${transformed}\n\nRead full coverage on News+: ${preservedUrl}`;
    }
  }

  return {
    content: transformed.slice(0, spec.maxCaptionLength),
    hashtags,
  };
}
