import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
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
      timeout: 10000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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

export async function generateLinkedInDraftFromArticle(input: {
  title: string;
  summary: string;
  articleUrl: string;
  category?: string;
  region?: string;
  publisherName?: string;
  tone?: string;
}): Promise<{ content: string; hashtags: string[] }> {
  const ai = getAiClient();
  const prompt = [
    `Write an authoritative, engaging LinkedIn post for Julius Musoni / News+ based on this news article.`,
    `Tone: ${input.tone || 'editorial executive insight'}.`,
    `Headline: ${input.title}`,
    `Summary: ${input.summary || 'No summary provided.'}`,
    `Category: ${input.category || 'News'} | Region: ${input.region || 'Global'} | Source: ${input.publisherName || 'News+'}`,
    `Canonical News+ Link (MUST include in the post text): ${input.articleUrl}`,
    `Requirements:`,
    `- Strong opening hook (1-2 lines, no emojis overload, zero clickbait).`,
    `- Concise analytical takeaway in 2 short paragraphs.`,
    `- Clear call-to-action with the News+ article URL included verbatim.`,
    `- Provide 3-5 relevant LinkedIn hashtags separately in the hashtags array.`,
  ].join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction:
        'You are a senior digital editorial strategist for News+ (Rebero Incorporated Tech Ltd). Write crisp, factual, high-signal LinkedIn posts without hype or hallucinated claims.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          content: {
            type: Type.STRING,
            description: 'The LinkedIn post body text including the News+ URL.',
          },
          hashtags: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '3 to 5 relevant hashtags without spaces.',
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
  if (!parsed.content) {
    throw new Error('Gemini returned an empty post draft.');
  }
  return {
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
  const ai = getAiClient();
  const prompt = [
    `Create a LinkedIn post on the following topic:`,
    `Topic / Brief: ${input.topic}`,
    `Tone: ${input.tone || 'Executive & analytical'}`,
    `Target Audience: ${input.audience || 'Media leaders, founders, and East African professionals'}`,
    input.includeUrl ? `Include this link naturally: ${input.includeUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction:
        'You are a senior LinkedIn editorial writer for Rebero Incorporated Tech Ltd. Produce clear, scannable, human-sounding posts under 1,800 characters.',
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
  if (!parsed.content) {
    throw new Error('Gemini returned an empty post.');
  }
  return {
    content: parsed.content.trim(),
    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags : [],
  };
}

export async function transformPostContent(input: {
  content: string;
  mode: 'rewrite' | 'shorten' | 'improve' | 'hashtags';
  tone?: string;
}): Promise<{ content: string; hashtags: string[] }> {
  const ai = getAiClient();
  const instructionMap: Record<typeof input.mode, string> = {
    rewrite: `Rewrite this LinkedIn post with fresh phrasing and sharper structure while preserving all facts and URLs. Tone: ${input.tone || 'editorial'}.`,
    shorten: 'Condense this LinkedIn post to under 650 characters while keeping the core insight and any URLs intact.',
    improve: 'Improve clarity, opening hook strength, paragraph rhythm, and executive polish without inventing facts.',
    hashtags: 'Keep the post text unchanged and generate 4 to 6 high-signal, relevant LinkedIn hashtags.',
  };

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL_NAME,
    contents: `${instructionMap[input.mode]}\n\nOriginal Post:\n${input.content}`,
    config: {
      systemInstruction:
        'You are a precise LinkedIn copy editor. Preserve all URLs and factual claims. Return valid JSON only.',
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
