import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getPlatformSpec } from '../shared/platforms.ts';
import { normalizeHashtags } from './rules.ts';
import type { SocialPlatform } from '../shared/types.ts';
import { getEffectiveGeminiApiKey } from './runtimeConfig.ts';

export const GEMINI_MODEL_NAME = 'gemini-4-hydrogen';

function getAiClient(overrideApiKey?: string): GoogleGenAI {
  const apiKey = (overrideApiKey !== undefined ? overrideApiKey : getEffectiveGeminiApiKey()).trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Admin Settings or Secrets to use AI Content Studio.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 15000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getPlatformPromptGuidelines(platform: SocialPlatform): string {
  switch (platform) {
    case 'linkedin':
      return 'LinkedIn: structured newsroom post (550–1,350 chars) containing: (1) an engaging, factual headline; (2) a concise fact-based summary with clear source attribution; (3) important background context; (4) a brief "Why it matters" takeaway; (5) 3–6 relevant hashtags (never more than 6); and (6) the canonical News+ URL. Distinguish allegations or opinions from verified facts, never fabricate quotes or claims, and never label older stories as Breaking News.';
    case 'facebook':
      return 'Facebook Page: conversational newsroom summary (200–650 chars) inviting thoughtful discussion, 2–4 hashtags, include the article URL cleanly.';
    case 'instagram':
      return 'Instagram Feed/Reels: punchy visual-first storytelling caption (250–900 chars), line-broken takeaways, DO NOT paste raw ugly URLs inside body (mention "Full story on News+"), 6–10 relevant hashtags.';
    case 'youtube':
      return 'YouTube Video/Shorts: catchy factual Video Title (<= 90 chars), informative video description (300–1,200 chars) with key points, News+ URL reference, and 4–6 hashtags.';
    case 'tiktok':
      return 'TikTok Short Video/Photo Carousel: high-retention spoken/visual hook in first sentence, short punchy caption under 350 chars, 4–6 discovery hashtags, video title under 80 chars.';
  }
}

export async function pingGeminiConnection(overrideApiKey?: string): Promise<{
  model: string;
  reply: string;
  latencyMs: number;
}> {
  const ai = getAiClient(overrideApiKey);
  const start = Date.now();
  const timeoutMs = 12000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const response = await Promise.race([
    ai.models.generateContent({
      model: GEMINI_MODEL_NAME,
      contents: 'Reply with OK',
      config: {
        systemInstruction: 'Reply with exactly OK.',
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Gemini API request timed out after ${timeoutMs / 1000}s.`));
      }, timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });

  const latencyMs = Date.now() - start;
  const reply = (response.text ?? '').trim();
  if (!reply) {
    throw new Error('Gemini API responded without text content.');
  }
  return {
    model: GEMINI_MODEL_NAME,
    reply,
    latencyMs,
  };
}

export async function generatePlatformDraftFromArticle(input: {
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
  const ai = getAiClient();
  const spec = getPlatformSpec(input.platform);
  const maxTags = input.platform === 'linkedin' ? Math.min(spec.maxHashtags, 6) : spec.maxHashtags;
  const prompt = [
    `Write a native ${spec.label} post for Julius Musoni / News+ based on this news article.`,
    `Platform Guidelines: ${getPlatformPromptGuidelines(input.platform)}`,
    `Tone: ${input.tone || 'editorial newsroom insight'}.`,
    `Headline: ${input.title}`,
    `Summary: ${input.summary || 'No summary provided.'}`,
    `Category: ${input.category || 'News'} | Region: ${input.region || 'Global'} | Source: ${input.publisherName || 'News+'}`,
    input.publishedAt ? `Published At: ${input.publishedAt}` : '',
    `Canonical News+ Link: ${input.articleUrl}`,
    `Max caption length: ${spec.maxCaptionLength} chars. Max title length: ${spec.maxTitleLength} chars. Max hashtags: ${maxTags}.`,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction:
        'You are a senior multi-platform newsroom editor for News+ (Rebero Incorporated Tech Ltd). Write factual, well-attributed social copy with context and clear why-it-matters insight. Never invent quotes, fabricate claims, exaggerate unverified allegations as proven facts, or present older stories as breaking news.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: 'Short headline or video title suitable for this platform.',
          },
          content: {
            type: Type.STRING,
            description: 'Platform-formatted post body / caption.',
          },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '3 to 6 relevant hashtags without spaces.',
          },
        },
        required: ['title', 'content', 'hashtags'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    title?: string;
    content?: string;
    hashtags?: string[];
  };
  if (!parsed.content) {
    throw new Error(`Gemini returned an empty ${spec.label} draft.`);
  }
  return {
    title: (parsed.title || input.title).trim().slice(0, spec.maxTitleLength),
    content: parsed.content.trim(),
    hashtags: normalizeHashtags(Array.isArray(parsed.hashtags) ? parsed.hashtags : []).slice(0, maxTags),
  };
}

export async function generateLinkedInDraftFromArticle(input: {
  title: string;
  summary: string;
  articleUrl: string;
  category?: string;
  region?: string;
  publisherName?: string;
  publishedAt?: string | null;
  tone?: string;
}): Promise<{ title: string; content: string; hashtags: string[] }> {
  const res = await generatePlatformDraftFromArticle({ ...input, platform: 'linkedin' });
  return { title: res.title, content: res.content, hashtags: res.hashtags };
}

export async function generateMultiPlatformArticleDrafts(input: {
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
  const ai = getAiClient();
  const uniquePlatforms = Array.from(new Set(input.platforms));
  const platformRules = uniquePlatforms
    .map((p) => `- ${p}: ${getPlatformPromptGuidelines(p)}`)
    .join('\n');

  const prompt = [
    `Adapt this News+ story into distinct, native social posts for the following target platforms: ${uniquePlatforms.join(', ')}.`,
    `Tone: ${input.tone || 'editorial newsroom insight'}.`,
    `Headline: ${input.title}`,
    `Summary: ${input.summary || 'No summary provided.'}`,
    `Category: ${input.category || 'News'} | Region: ${input.region || 'Global'} | Source: ${input.publisherName || 'News+'}`,
    input.publishedAt ? `Published At: ${input.publishedAt}` : '',
    `Canonical News+ Link: ${input.articleUrl}`,
    `Per-Platform Formatting Rules:`,
    platformRules,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction:
        'You are an editorial newsroom distribution director for News+ (Rebero Incorporated Tech Ltd). Tailor tone, attribution, context, why-it-matters takeaway, length, and link placement specifically for each social platform. Never invent facts or quotes.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          drafts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                platform: { type: Type.STRING },
                title: { type: Type.STRING },
                content: { type: Type.STRING },
                hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['platform', 'title', 'content', 'hashtags'],
            },
          },
        },
        required: ['drafts'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    drafts?: Array<{
      platform?: string;
      title?: string;
      content?: string;
      hashtags?: string[];
    }>;
  };

  const out = {} as Record<SocialPlatform, { title: string; content: string; hashtags: string[] }>;
  for (const item of parsed.drafts || []) {
    const p = item.platform as SocialPlatform;
    if (uniquePlatforms.includes(p) && item.content) {
      const spec = getPlatformSpec(p);
      out[p] = {
        title: (item.title || input.title).trim().slice(0, spec.maxTitleLength),
        content: item.content.trim(),
        hashtags: normalizeHashtags(Array.isArray(item.hashtags) ? item.hashtags : []).slice(0, spec.maxHashtags),
      };
    }
  }

  for (const p of uniquePlatforms) {
    if (!out[p]) {
      out[p] = await generatePlatformDraftFromArticle({ ...input, platform: p });
    }
  }
  return out;
}

export async function generatePlatformTopicPost(input: {
  topic: string;
  platform: SocialPlatform;
  tone?: string;
  audience?: string;
  includeUrl?: string;
}): Promise<{ title: string; content: string; hashtags: string[] }> {
  const ai = getAiClient();
  const spec = getPlatformSpec(input.platform);
  const prompt = [
    `Create a ${spec.label} post on the following topic:`,
    `Platform Guidelines: ${getPlatformPromptGuidelines(input.platform)}`,
    `Topic / Brief: ${input.topic}`,
    `Tone: ${input.tone || 'Executive & analytical'}`,
    `Target Audience: ${input.audience || 'Media leaders, founders, and East African professionals'}`,
    input.includeUrl ? `Reference Link: ${input.includeUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction: `You are a senior ${spec.label} editorial strategist for Rebero Incorporated Tech Ltd. Produce authentic, high-signal copy under ${spec.maxCaptionLength} characters.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          content: { type: Type.STRING },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['title', 'content', 'hashtags'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    title?: string;
    content?: string;
    hashtags?: string[];
  };
  if (!parsed.content) {
    throw new Error('Gemini returned an empty post.');
  }
  return {
    title: (parsed.title || input.topic.slice(0, spec.maxTitleLength)).trim(),
    content: parsed.content.trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : [],
  };
}

export async function generateTopicLinkedInPost(input: {
  topic: string;
  tone?: string;
  audience?: string;
  includeUrl?: string;
}): Promise<{ content: string; hashtags: string[] }> {
  const res = await generatePlatformTopicPost({ ...input, platform: 'linkedin' });
  return { content: res.content, hashtags: res.hashtags };
}

export async function transformPostContent(input: {
  content: string;
  mode: 'rewrite' | 'shorten' | 'improve' | 'hashtags';
  tone?: string;
  platform?: SocialPlatform;
}): Promise<{ content: string; hashtags: string[] }> {
  const ai = getAiClient();
  const platform = input.platform || 'linkedin';
  const spec = getPlatformSpec(platform);
  const instructionMap: Record<typeof input.mode, string> = {
    rewrite: `Rewrite this ${spec.label} post with fresh phrasing tailored to ${spec.label} while preserving all facts and URLs. Tone: ${input.tone || 'editorial'}.`,
    shorten: `Condense this ${spec.label} post cleanly (well within ${Math.min(650, spec.maxCaptionLength)} chars) while keeping the core insight and any URLs intact.`,
    improve: `Improve clarity, opening hook strength, and ${spec.label} readability without inventing facts.`,
    hashtags: `Keep the post text unchanged and generate ${spec.recommendedHashtags} high-signal, relevant ${spec.label} hashtags.`,
  };

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: `${instructionMap[input.mode]}\n\nPlatform Rules: ${getPlatformPromptGuidelines(platform)}\n\nOriginal Post:\n${input.content}`,
    config: {
      systemInstruction:
        `You are a precise ${spec.label} copy editor. Preserve all URLs and factual claims. Return valid JSON only.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          content: { type: Type.STRING },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['content', 'hashtags'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    content?: string;
    hashtags?: string[];
  };
  return {
    content: (parsed.content || input.content).trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : [],
  };
}
