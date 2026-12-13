import type {
  AutoPublishConfig,
  EditorialCategory,
  EditorialCategoryMetric,
  EditorialWeights,
  RwandaCoverageMetrics,
} from '../shared/types.ts';
import type { DbClient } from './db.ts';
import { getZonedDateAndTimeParts } from '../src/utils/timezone.ts';

export const DEFAULT_EDITORIAL_WEIGHTS: EditorialWeights = {
  sports: 30,
  entertainment: 25,
  politics: 20,
  business_tech: 15,
  other: 10,
};

export const EDITORIAL_CATEGORY_ORDER: EditorialCategory[] = [
  'sports',
  'entertainment',
  'politics',
  'business_tech',
  'other',
];

export const EDITORIAL_CATEGORY_LABELS: Record<EditorialCategory, string> = {
  sports: 'Sports',
  entertainment: 'Entertainment',
  politics: 'Politics & Governance',
  business_tech: 'Business & Tech',
  other: 'Other News',
};

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'source',
  'si',
  'igshid',
  'ocid',
  'cmpid',
]);

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'after',
  'amid',
  'says',
  'said',
  'will',
  'have',
  'has',
  'been',
  'were',
  'are',
  'was',
  'new',
  'news',
  'more',
  'than',
  'about',
  'against',
  'between',
  'under',
  'how',
  'why',
  'what',
  'when',
  'where',
  'who',
]);

const CREDIBLE_RWANDA_DOMAINS = [
  'newtimes.co.rw',
  'ktpress.rw',
  'igihe.com',
  'igihe.rw',
  'rba.co.rw',
  'taarifa.rw',
  'kigalitoday.com',
  'rwandaeye.com',
  'gov.rw',
  'rdb.rw',
  'rwandair.com',
  'ferwafa.rw',
  'ferwaba.rw',
  'bnr.rw',
  'rra.gov.rw',
  'irembo.gov.rw',
  'kigali.gov.rw',
];

const RWANDA_PRIMARY_TERMS = /\b(rwanda|rwandan|rwandans|kigali)\b/i;
const RWANDA_ENTITY_TERMS =
  /\b(amavubi|apr fc|rayon sports|kiyovu sports|mukura victory|police fc|ferwafa|ferwaba|tour du rwanda|bk arena|visit rwanda|rwandair|irembo|kwita izina|umuganda|paul kagame|kagame|rpf-inkotanyi|nyungwe|volcanoes national park|lake kivu|rubavu|musanze|huye|bugesera|rwamagana|nyamagabe|muhanga|nyanza|karongi|rusizi|gicumbi|kayonza|bank of kigali|mtn rwanda|airtel rwanda|patriots bbc|reg bbc|kigali peace marathon)\b/i;

const SPORTS_TERMS =
  /\b(football|soccer|premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|uefa|fifa|caf|afcon|african cup|basketball|nba|basketball africa league|bal|athletics|marathon|track and field|cycling|tour du rwanda|tour de france|rugby|tennis|wimbledon|us open|french open|australian open|olympics|olympic|paralympic|world cup|amavubi|apr fc|rayon sports|ferwafa|ferwaba|coach|manager|striker|midfielder|goalkeeper|playoff|playoffs|tournament|championship|grand prix|formula 1|f1|medal|stadium|athlete|matchday|transfer|referee|bk arena)\b/i;

const ENTERTAINMENT_TERMS =
  /\b(music|album|single|concert|festival|grammy|grammys|bet awards|afrobeats|amapiano|film|movie|cinema|box office|netflix|hollywood|nollywood|tv show|television|series|celebrity|actor|actress|singer|rapper|musician|artist|comedian|comedy|fashion|red carpet|culture|cultural|art exhibition|soundtrack|entertainment|kigali jazz|trace awards|broadway)\b/i;

const POLITICS_TERMS =
  /\b(politics|political|government|parliament|senate|cabinet|minister|ministry|president|presidential|prime minister|election|elections|ballot|vote|voting|diplomacy|diplomat|ambassador|treaty|united nations|un security council|african union|east african community|eac|summit|geopolitics|geopolitical|sanctions|foreign policy|legislation|bill passed|constitutional|governance|bilateral|ceasefire|state department|white house|kremlin|european union)\b/i;

const BUSINESS_TECH_TERMS =
  /\b(business|economy|economic|gdp|inflation|central bank|bnr|fintech|startup|startups|artificial intelligence|software|technology|tech|telecom|investment|investor|investors|trade|export|import|market|stock|stocks|bank|banking|energy|solar|infrastructure|aviation|rwandair|tourism|rdb|finance|financial|venture capital|cryptocurrency|semiconductor|cloud computing|cybersecurity)\b/i;

const RUMOR_OR_CLICKBAIT_TERMS =
  /\b(unconfirmed|rumor|rumours|rumors|you won't believe|shocking secret|viral claim|unverified claim|gossip says|anonymous tip)\b/i;

const SENSITIVE_ALLEGATION_TERMS =
  /\b(alleged|allegedly|accused|scandal|corruption|bribery|coup|fraud|indicted|arrested|sanctioned|impeachment|embezzlement|whistleblower)\b/i;

export function normalizeEditorialWeights(raw?: Partial<EditorialWeights> | null): EditorialWeights {
  const input = raw ?? {};
  const values: EditorialWeights = {
    sports: Math.max(0, Number(input.sports ?? DEFAULT_EDITORIAL_WEIGHTS.sports)),
    entertainment: Math.max(0, Number(input.entertainment ?? DEFAULT_EDITORIAL_WEIGHTS.entertainment)),
    politics: Math.max(0, Number(input.politics ?? DEFAULT_EDITORIAL_WEIGHTS.politics)),
    business_tech: Math.max(0, Number(input.business_tech ?? DEFAULT_EDITORIAL_WEIGHTS.business_tech)),
    other: Math.max(0, Number(input.other ?? DEFAULT_EDITORIAL_WEIGHTS.other)),
  };
  for (const key of EDITORIAL_CATEGORY_ORDER) {
    if (!Number.isFinite(values[key])) {
      values[key] = DEFAULT_EDITORIAL_WEIGHTS[key];
    }
  }
  const sum =
    values.sports + values.entertainment + values.politics + values.business_tech + values.other;
  if (sum <= 0) {
    return { ...DEFAULT_EDITORIAL_WEIGHTS };
  }
  if (Math.abs(sum - 100) < 0.001) {
    return {
      sports: Math.round(values.sports),
      entertainment: Math.round(values.entertainment),
      politics: Math.round(values.politics),
      business_tech: Math.round(values.business_tech),
      other: Math.round(values.other),
    };
  }
  // Normalize cleanly to integer percentages summing to 100
  const scaled = EDITORIAL_CATEGORY_ORDER.map((k) => ({
    key: k,
    exact: (values[k] / sum) * 100,
    floor: Math.floor((values[k] / sum) * 100),
  }));
  let remainder = 100 - scaled.reduce((acc, item) => acc + item.floor, 0);
  const byFraction = [...scaled].sort((a, b) => (b.exact - b.floor) - (a.exact - a.floor));
  const out = { ...DEFAULT_EDITORIAL_WEIGHTS };
  for (const item of scaled) {
    out[item.key] = item.floor;
  }
  for (const item of byFraction) {
    if (remainder <= 0) break;
    out[item.key] += 1;
    remainder -= 1;
  }
  return out;
}

export function normalizeUrlForDedup(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const keepParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
        continue;
      }
      keepParams.append(key, value);
    }
    keepParams.sort();
    const qs = keepParams.toString();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return `${parsed.protocol.toLowerCase()}//${host}${cleanPath}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function normalizeHeadlineForDedup(title: string): string {
  const withoutSuffix = (title || '')
    .replace(/\s+[|\-–—]\s+[^|\-–—]{2,40}$/, '')
    .toLowerCase();
  return withoutSuffix
    .replace(/['’"`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractHeadlineTokens(title: string): Set<string> {
  const norm = normalizeHeadlineForDedup(title);
  const tokens = norm
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

export function areHeadlinesSubstantiallyIdentical(titleA: string, titleB: string): boolean {
  const normA = normalizeHeadlineForDedup(titleA);
  const normB = normalizeHeadlineForDedup(titleB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const tokensA = extractHeadlineTokens(titleA);
  const tokensB = extractHeadlineTokens(titleB);
  if (tokensA.size < 3 || tokensB.size < 3) {
    return false;
  }
  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const minSize = Math.min(tokensA.size, tokensB.size);
  const containment = minSize > 0 ? intersection / minSize : 0;
  return jaccard >= 0.72 || (minSize >= 4 && containment >= 0.85);
}

export function extractSummaryTokens(text: string): Set<string> {
  const norm = (text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/['’"`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return new Set();
  const tokens = norm
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 4 && !STOPWORDS.has(t));
  return new Set(tokens);
}

export function computeTokenJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

const DEVELOPING_UPDATE_RE =
  /\b(update|updated|latest|live updates?|breaking update|developing story|new developments?)\b/i;

export function isDevelopingStoryUpdate(
  candidateTitle: string,
  candidateSummary: string,
  existingTitle: string,
  existingSummary: string,
): boolean {
  if (!DEVELOPING_UPDATE_RE.test(candidateTitle) || DEVELOPING_UPDATE_RE.test(existingTitle)) {
    return false;
  }
  const candSummaryTokens = extractSummaryTokens(candidateSummary);
  const existSummaryTokens = extractSummaryTokens(existingSummary);
  if (candSummaryTokens.size < 5) return false;
  let novelTokens = 0;
  for (const tok of candSummaryTokens) {
    if (!existSummaryTokens.has(tok)) novelTokens += 1;
  }
  const summaryJaccard = computeTokenJaccard(candSummaryTokens, existSummaryTokens);
  return novelTokens >= 4 && summaryJaccard < 0.55;
}

export function areStoriesSubstantiallySimilar(
  candidate: { title: string; summary?: string },
  existing: { title: string; summary?: string },
): boolean {
  const headlineMatch = areHeadlinesSubstantiallyIdentical(candidate.title, existing.title);
  if (headlineMatch) {
    if (
      isDevelopingStoryUpdate(
        candidate.title,
        candidate.summary || '',
        existing.title,
        existing.summary || '',
      )
    ) {
      return false;
    }
    return true;
  }

  const candHeadlineTokens = extractHeadlineTokens(candidate.title);
  const existHeadlineTokens = extractHeadlineTokens(existing.title);
  const headlineJaccard = computeTokenJaccard(candHeadlineTokens, existHeadlineTokens);

  const candSummaryTokens = extractSummaryTokens(candidate.summary || '');
  const existSummaryTokens = extractSummaryTokens(existing.summary || '');
  if (candSummaryTokens.size >= 6 && existSummaryTokens.size >= 6) {
    const summaryJaccard = computeTokenJaccard(candSummaryTokens, existSummaryTokens);
    if (summaryJaccard >= 0.65 && headlineJaccard >= 0.4) {
      return true;
    }
  }
  return false;
}

function extractDomainHost(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function classifyRwandaRelevance(article: {
  title?: string;
  summary?: string;
  category?: string;
  region?: string;
  publisherName?: string;
  publisher_name?: string;
  originalUrl?: string;
  original_url?: string;
  articleUrl?: string;
  article_url?: string;
}): { isRwanda: boolean; confidence: number; reason: string } {
  const title = (article.title || '').trim();
  const summary = (article.summary || '').trim();
  const region = (article.region || '').trim().toLowerCase();
  const category = (article.category || '').trim().toLowerCase();
  const publisher = (article.publisherName || article.publisher_name || '').trim().toLowerCase();
  const originalHost = extractDomainHost(article.originalUrl || article.original_url || '');
  const articleHost = extractDomainHost(article.articleUrl || article.article_url || '');

  let score = 0;
  const reasons: string[] = [];

  if (region === 'rwanda' || region.includes('rwanda')) {
    score += 45;
    reasons.push('region=Rwanda');
  }
  if (category.includes('rwanda')) {
    score += 35;
    reasons.push('category=Rwanda');
  }

  const matchesCredibleDomain = CREDIBLE_RWANDA_DOMAINS.some(
    (dom) =>
      originalHost === dom ||
      originalHost.endsWith(`.${dom}`) ||
      articleHost === dom ||
      articleHost.endsWith(`.${dom}`),
  );
  if (matchesCredibleDomain) {
    score += 50;
    reasons.push(`domain=${originalHost || articleHost}`);
  }

  if (
    publisher.includes('new times') ||
    publisher.includes('kt press') ||
    publisher.includes('igihe') ||
    publisher.includes('rba') ||
    publisher.includes('taarifa') ||
    publisher.includes('kigali today')
  ) {
    score += 45;
    reasons.push('credible-rwanda-publisher');
  }

  if (RWANDA_PRIMARY_TERMS.test(title)) {
    score += 50;
    reasons.push('title-mentions-rwanda-or-kigali');
  } else if (RWANDA_PRIMARY_TERMS.test(summary)) {
    score += 35;
    reasons.push('summary-mentions-rwanda-or-kigali');
  }

  if (RWANDA_ENTITY_TERMS.test(title)) {
    score += 45;
    reasons.push('title-mentions-rwanda-entity');
  } else if (RWANDA_ENTITY_TERMS.test(summary)) {
    score += 30;
    reasons.push('summary-mentions-rwanda-entity');
  }

  const confidence = Math.min(100, score);
  return {
    isRwanda: confidence >= 45,
    confidence,
    reason: reasons.length > 0 ? reasons.join(', ') : 'international-or-non-rwanda',
  };
}

export function classifyEditorialCategory(article: {
  title?: string;
  summary?: string;
  category?: string;
}): EditorialCategory {
  const rawCategory = (article.category || '').trim().toLowerCase();
  const title = (article.title || '').trim();
  const summary = (article.summary || '').trim();
  const combined = `${title} ${summary}`;

  // Explicit source category mapping first
  if (/\b(sport|sports|football|soccer|basketball|athletics|cycling|rugby|tennis)\b/.test(rawCategory)) {
    return 'sports';
  }
  if (/\b(entertainment|music|film|movies|celebrity|arts|culture|fashion|showbiz)\b/.test(rawCategory)) {
    return 'entertainment';
  }
  if (/\b(politic|politics|governance|diplomacy|government|policy|world politics|elections)\b/.test(rawCategory)) {
    return 'politics';
  }
  if (/\b(business|economy|finance|tech|technology|fintech|markets|trade|innovation|infrastructure)\b/.test(rawCategory)) {
    return 'business_tech';
  }

  // Score keyword matches in title (weight 2) + summary (weight 1)
  const countMatches = (re: RegExp, text: string): number => {
    const globalRe = new RegExp(re.source, 'gi');
    return text.match(globalRe)?.length ?? 0;
  };

  const scores: Record<EditorialCategory, number> = {
    sports: countMatches(SPORTS_TERMS, title) * 2 + countMatches(SPORTS_TERMS, summary),
    entertainment:
      countMatches(ENTERTAINMENT_TERMS, title) * 2 + countMatches(ENTERTAINMENT_TERMS, summary),
    politics: countMatches(POLITICS_TERMS, title) * 2 + countMatches(POLITICS_TERMS, summary),
    business_tech:
      countMatches(BUSINESS_TECH_TERMS, title) * 2 + countMatches(BUSINESS_TECH_TERMS, summary),
    other: 0,
  };

  // Priority hierarchy resolves ties cleanly: Sports > Entertainment > Politics > Business/Tech
  let bestCategory: EditorialCategory = 'other';
  let bestScore = 0;
  for (const cat of ['sports', 'entertainment', 'politics', 'business_tech'] as const) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCategory = cat;
    }
  }

  if (bestCategory === 'other' && combined.trim()) {
    if (SPORTS_TERMS.test(combined)) return 'sports';
    if (ENTERTAINMENT_TERMS.test(combined)) return 'entertainment';
    if (POLITICS_TERMS.test(combined)) return 'politics';
    if (BUSINESS_TECH_TERMS.test(combined)) return 'business_tech';
  }

  return bestCategory;
}

export function evaluateEditorialFactuality(
  article: {
    title?: string;
    summary?: string;
    articleUrl?: string;
    article_url?: string;
    originalUrl?: string;
    original_url?: string;
    publisherName?: string;
    publisher_name?: string;
    publishedAt?: string | null;
    published_at?: string | null;
  },
  editorialCategory: EditorialCategory,
): { passed: boolean; requiresManualReview: boolean; reason: string } {
  const title = (article.title || '').trim();
  const summary = (article.summary || '').trim();
  const articleUrl = (article.articleUrl || article.article_url || '').trim();
  const originalUrl = (article.originalUrl || article.original_url || '').trim();
  const publisher = (article.publisherName || article.publisher_name || '').trim();

  if (title.length < 10) {
    return { passed: false, requiresManualReview: true, reason: 'Headline too short for newsroom quality.' };
  }
  if (!/^https?:\/\//i.test(articleUrl) && !/^https?:\/\//i.test(originalUrl)) {
    return { passed: false, requiresManualReview: true, reason: 'Missing valid canonical source URL.' };
  }

  const combined = `${title} ${summary}`;
  const hasRumorMarker = RUMOR_OR_CLICKBAIT_TERMS.test(combined);
  const hasSensitiveAllegation = SENSITIVE_ALLEGATION_TERMS.test(combined);
  const hasAttribution =
    Boolean(publisher) || Boolean(originalUrl) || /\b(according to|said|announced|confirmed|reported|statement)\b/i.test(summary);
  const letters = title.replace(/[^a-zA-Z]/g, '');
  const upperLetters = letters.replace(/[^A-Z]/g, '');
  const excessiveAllCaps = letters.length >= 12 && upperLetters.length / letters.length > 0.65;

  if (hasRumorMarker || excessiveAllCaps) {
    return {
      passed: false,
      requiresManualReview: true,
      reason: 'Held for manual editorial verification: headline/summary contains unverified or sensationalist phrasing.',
    };
  }

  if (editorialCategory === 'politics' || hasSensitiveAllegation) {
    if (!hasAttribution || summary.length < 25) {
      return {
        passed: false,
        requiresManualReview: true,
        reason:
          'Sensitive/political story lacks clear source attribution or corroborating summary; requires manual editorial review.',
      };
    }
  }

  return {
    passed: true,
    requiresManualReview: false,
    reason: 'Verified publisher attribution, canonical URL, and editorial factuality check passed.',
  };
}

export async function computeEditorialCoverageMetrics(
  db: DbClient,
  referenceNow: Date,
  config: Pick<AutoPublishConfig, 'timezone' | 'rwandaMinimumShare' | 'editorialWeights'>,
): Promise<{
  rwandaCoverage: RwandaCoverageMetrics;
  topicDistribution: EditorialCategoryMetric[];
}> {
  const cutoff24hIso = new Date(referenceNow.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const referenceIso = referenceNow.toISOString();
  const todayInZone = getZonedDateAndTimeParts(referenceNow, config.timezone).date;

  const publishedRows = await db.query<{
    editorial_category: string | null;
    is_rwanda: number | boolean | null;
  }>(
    `SELECT editorial_category, is_rwanda
     FROM posts
     WHERE status = 'published'
       AND published_at IS NOT NULL
       AND published_at >= ?
       AND published_at <= ?`,
    [cutoff24hIso, referenceIso],
  );

  const totalPublished = publishedRows.length;
  let rwandaPublished = 0;
  const categoryCounts: Record<EditorialCategory, number> = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0,
  };

  for (const row of publishedRows) {
    if (Boolean(row.is_rwanda)) {
      rwandaPublished += 1;
    }
    const rawCat = String(row.editorial_category || 'other') as EditorialCategory;
    if (rawCat in categoryCounts) {
      categoryCounts[rawCat] += 1;
    } else {
      categoryCounts.other += 1;
    }
  }

  const plannedRows = await db.query<{
    is_rwanda: number | boolean | null;
    status: string;
  }>(
    `SELECT p.is_rwanda, s.status
     FROM auto_publish_slots s
     JOIN posts p ON p.id = s.post_id
     WHERE s.schedule_date = ?
       AND s.status IN ('scheduled', 'pending_approval', 'published')`,
    [todayInZone],
  );

  const plannedTotalToday = plannedRows.length;
  const plannedRwandaToday = plannedRows.filter((r) => Boolean(r.is_rwanda)).length;

  const targetPercentage = Math.min(Math.max(config.rwandaMinimumShare ?? 30, 0), 100);
  const percentage =
    totalPublished > 0 ? Math.round((rwandaPublished / totalPublished) * 1000) / 10 : 0;
  const requiredCount =
    totalPublished > 0 ? Math.ceil((totalPublished * targetPercentage) / 100) : 0;
  const shortfallCount = Math.max(0, requiredCount - rwandaPublished);
  const onTarget = totalPublished > 0 ? percentage >= targetPercentage : true;

  const weights = normalizeEditorialWeights(config.editorialWeights);
  const topicDistribution: EditorialCategoryMetric[] = EDITORIAL_CATEGORY_ORDER.map((cat) => {
    const cnt = categoryCounts[cat];
    return {
      category: cat,
      label: EDITORIAL_CATEGORY_LABELS[cat],
      targetPercentage: weights[cat],
      publishedCount: cnt,
      actualPercentage: totalPublished > 0 ? Math.round((cnt / totalPublished) * 1000) / 10 : 0,
    };
  });

  return {
    rwandaCoverage: {
      windowHours: 24,
      targetPercentage,
      totalPublished,
      rwandaPublished,
      percentage,
      shortfallCount,
      onTarget,
      plannedRwandaToday,
      plannedTotalToday,
    },
    topicDistribution,
  };
}

export type EditorialCandidateArticle = {
  id: string;
  external_id: string;
  title: string;
  article_url: string;
  original_url?: string;
  summary: string;
  image_url: string;
  category: string;
  region: string;
  publisher_name: string;
  published_at?: string | null;
  fetched_at?: string;
  editorial_category?: string;
  is_rwanda?: number | boolean;
  rwanda_confidence?: number;
  normalized_url?: string;
  normalized_title?: string;
};

export interface RecentDedupPostRef {
  article_id: string | null;
  account_id: string | null;
  article_url: string;
  article_title: string;
  title: string;
  article_summary?: string | null;
  editorial_category?: string | null;
  is_rwanda?: number | boolean | null;
}

export function isArticleDuplicateInCooldown(
  candidate: EditorialCandidateArticle,
  recentPosts: RecentDedupPostRef[],
  usedNormalizedUrlsInRun: Set<string>,
  usedTitlesInRun: Array<string | { title: string; summary?: string }>,
): boolean {
  const candArticleUrl = normalizeUrlForDedup(candidate.article_url);
  const candOrigUrl = normalizeUrlForDedup(candidate.original_url || '');
  if (candArticleUrl && usedNormalizedUrlsInRun.has(candArticleUrl)) return true;
  if (candOrigUrl && usedNormalizedUrlsInRun.has(candOrigUrl)) return true;

  for (const usedEntry of usedTitlesInRun) {
    const existing = typeof usedEntry === 'string' ? { title: usedEntry } : usedEntry;
    if (areStoriesSubstantiallySimilar({ title: candidate.title, summary: candidate.summary }, existing)) {
      return true;
    }
  }

  for (const post of recentPosts) {
    const postUrl = normalizeUrlForDedup(post.article_url);
    if (postUrl && (postUrl === candArticleUrl || (candOrigUrl && postUrl === candOrigUrl))) {
      return true;
    }
    const existingTitle = post.article_title || post.title;
    if (
      existingTitle &&
      areStoriesSubstantiallySimilar(
        { title: candidate.title, summary: candidate.summary },
        { title: existingTitle, summary: post.article_summary || '' },
      )
    ) {
      return true;
    }
  }

  return false;
}

export function scoreEditorialCandidate(params: {
  article: EditorialCandidateArticle;
  editorialCategory: EditorialCategory;
  isRwanda: boolean;
  rwandaConfidence: number;
  needsRwandaBoost: boolean;
  categoryShares: Record<EditorialCategory, number>;
  weights: EditorialWeights;
  referenceDate: Date;
}): number {
  let score = 0;

  // 1. Rwanda 30% quota prioritization when rolling/planned share is below target
  if (params.isRwanda) {
    score += params.needsRwandaBoost ? 1000 : 80;
    score += Math.min(40, Math.round(params.rwandaConfidence * 0.4));
  }

  // 2. Editorial priority & configurable weight deficit
  const targetShare = params.weights[params.editorialCategory] / 100;
  const currentShare = params.categoryShares[params.editorialCategory] ?? 0;
  const deficit = Math.max(-0.5, targetShare - currentShare);
  score += deficit * 300;

  const basePriority: Record<EditorialCategory, number> = {
    sports: 90,
    entertainment: 70,
    politics: 50,
    business_tech: 35,
    other: 15,
  };
  score += basePriority[params.editorialCategory] + params.weights[params.editorialCategory];

  // 3. Recency decay (fresh stories preferred; older stories lose points gently)
  const publishedMs = params.article.published_at
    ? new Date(params.article.published_at).getTime()
    : params.article.fetched_at
      ? new Date(params.article.fetched_at).getTime()
      : params.referenceDate.getTime();
  if (Number.isFinite(publishedMs)) {
    const ageHours = Math.max(0, (params.referenceDate.getTime() - publishedMs) / 3_600_000);
    score += Math.max(-60, 48 - ageHours * 1.5);
  }

  // 4. Presentation completeness (has summary + image)
  if ((params.article.summary || '').trim().length >= 30) score += 12;
  if ((params.article.image_url || '').trim().startsWith('https://')) score += 10;

  return score;
}
