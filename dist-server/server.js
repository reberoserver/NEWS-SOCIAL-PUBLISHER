// server.ts
import "dotenv/config";
import crypto10 from "node:crypto";
import fs5 from "node:fs";
import path6 from "node:path";
import cookieParser from "cookie-parser";
import express from "express";

// shared/platforms.ts
var ALL_SOCIAL_PLATFORMS = [
  "linkedin",
  "facebook",
  "instagram",
  "youtube",
  "tiktok"
];
var PLATFORM_SPECS = {
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    shortLabel: "LI",
    accentHex: "#0A66C2",
    badgeTextClass: "text-[#60a5fa]",
    maxCaptionLength: 3e3,
    maxTitleLength: 200,
    maxHashtags: 10,
    recommendedHashtags: 4,
    mediaLimits: {
      supportsTextOnly: true,
      supportsLinks: true,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: false,
      requiresVideo: false,
      maxImages: 20,
      maxImageSizeMb: 8,
      maxVideoSizeMb: 200,
      maxVideoDurationSec: 600,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/gif"],
      acceptedVideoMimes: ["video/mp4"]
    },
    oauthCallbackPath: "/auth/callback",
    officialApiName: "LinkedIn REST Posts & Media API (/rest/posts)",
    requiredScopes: ["openid", "profile", "email", "w_member_social"],
    appReviewNotes: "Self-serve via Share on LinkedIn + Sign In with LinkedIn OpenID Connect. Company page posting (w_organization_social) requires Community Management API review.",
    publishingRestrictions: [
      "Commentary max 3,000 characters; 1\u201320 images or 1 native video per post.",
      "Personal OAuth tokens expire after 60 days; refresh or reconnect cleanly."
    ],
    developerPortalUrl: "https://www.linkedin.com/developers/apps"
  },
  facebook: {
    id: "facebook",
    label: "Facebook Pages",
    shortLabel: "FB",
    accentHex: "#1877F2",
    badgeTextClass: "text-[#38bdf8]",
    maxCaptionLength: 63206,
    maxTitleLength: 255,
    maxHashtags: 15,
    recommendedHashtags: 3,
    mediaLimits: {
      supportsTextOnly: true,
      supportsLinks: true,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: false,
      requiresVideo: false,
      maxImages: 10,
      maxImageSizeMb: 10,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 14400,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/gif"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/facebook",
    officialApiName: "Meta Graph API (/{page-id}/feed, /photos, /videos)",
    requiredScopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"],
    appReviewNotes: "Requires Meta App Review & Business Verification for pages_manage_posts and pages_read_engagement before non-admin/public Page publishing in Live mode.",
    publishingRestrictions: [
      "Publishes to managed Facebook Pages using Page Access Tokens from /me/accounts (personal user profile feed API is deprecated).",
      "Link + photo/video cannot be combined as separate OG attachment cards in a single /photos call; URLs in message stay clickable."
    ],
    developerPortalUrl: "https://developers.facebook.com/apps/"
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    shortLabel: "IG",
    accentHex: "#E4405F",
    badgeTextClass: "text-[#f472b6]",
    maxCaptionLength: 2200,
    maxTitleLength: 100,
    maxHashtags: 30,
    recommendedHashtags: 8,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: false,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: false,
      maxImages: 10,
      maxImageSizeMb: 8,
      maxVideoSizeMb: 200,
      maxVideoDurationSec: 900,
      acceptedImageMimes: ["image/jpeg"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"]
    },
    oauthCallbackPath: "/auth/callback/instagram",
    officialApiName: "Instagram Graph API (/{ig-user-id}/media & /media_publish)",
    requiredScopes: [
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement"
    ],
    appReviewNotes: "Requires an Instagram Professional (Business or Creator) account linked to a Facebook Page, plus Meta App Review & Live Mode for instagram_content_publish.",
    publishingRestrictions: [
      "Text-only posts are NOT permitted by Instagram Graph API; requires at least 1 JPEG image (image/jpeg only, public HTTPS URL), carousel (2\u201310 JPEGs), or Reels video (MP4/MOV).",
      "Captions do not render clickable external hyperlinks (2,200 chars max, up to 30 hashtags). Rate limit: 50\u2013100 API-published posts per 24h."
    ],
    developerPortalUrl: "https://developers.facebook.com/docs/instagram-platform"
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    shortLabel: "YT",
    accentHex: "#FF0000",
    badgeTextClass: "text-[#f87171]",
    maxCaptionLength: 5e3,
    maxTitleLength: 100,
    maxHashtags: 15,
    recommendedHashtags: 5,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: true,
      supportsImages: false,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: true,
      maxImages: 0,
      maxImageSizeMb: 2,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 43200,
      acceptedImageMimes: [],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/youtube",
    officialApiName: "YouTube Data API v3 Resumable Upload (videos.insert)",
    requiredScopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/userinfo.profile"
    ],
    appReviewNotes: "Requires Google Cloud OAuth verification (sensitive/restricted scope review) and YouTube API Services Compliance Audit; unverified apps lock uploads to PRIVATE visibility.",
    publishingRestrictions: [
      "Requires a video file attachment (MP4, MOV, or WebM) plus a Video Title (max 100 chars).",
      "Daily quota cost: videos.insert consumes ~1,600 of default 10,000 quota units/day (~6 uploads/day without quota increase)."
    ],
    developerPortalUrl: "https://console.cloud.google.com/apis/library/youtube.googleapis.com"
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    shortLabel: "TT",
    accentHex: "#25F4EE",
    badgeTextClass: "text-[#2dd4bf]",
    maxCaptionLength: 2200,
    maxTitleLength: 90,
    maxHashtags: 15,
    recommendedHashtags: 5,
    mediaLimits: {
      supportsTextOnly: false,
      supportsLinks: false,
      supportsImages: true,
      supportsVideo: true,
      requiresMedia: true,
      requiresVideo: false,
      maxImages: 35,
      maxImageSizeMb: 10,
      maxVideoSizeMb: 250,
      maxVideoDurationSec: 600,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"]
    },
    oauthCallbackPath: "/auth/callback/tiktok",
    officialApiName: "TikTok Content Posting API v2 (/v2/post/publish/video/init)",
    requiredScopes: ["user.info.basic", "video.upload", "video.publish"],
    appReviewNotes: "Requires TikTok Login Kit + Content Posting API App Review & Audit. Unaudited apps are strictly restricted to SELF_ONLY (Private) posts.",
    publishingRestrictions: [
      "Requires a video file (direct chunked FILE_UPLOAD) or photo carousel with publicly accessible HTTPS image URLs.",
      "Must query creator_info before posting; commercial disclosure & duet/comment/stitch settings apply per Creator guidelines."
    ],
    developerPortalUrl: "https://developers.tiktok.com/apps/"
  }
};
function isValidSocialPlatform(value) {
  return value === "linkedin" || value === "facebook" || value === "instagram" || value === "youtube" || value === "tiktok";
}
function getPlatformSpec(platform) {
  return PLATFORM_SPECS[platform];
}

// src/utils/timezone.ts
var KIGALI_TIMEZONE = "Africa/Kigali";
function generateIntervalScheduleTimes(intervalMinutes = 20) {
  const safeInterval = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const times = [];
  for (let mins = 0; mins < 24 * 60; mins += safeInterval) {
    const hh = String(Math.floor(mins / 60)).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    times.push(`${hh}:${mm}`);
  }
  return times;
}
var DEFAULT_AUTO_SCHEDULE_TIMES = generateIntervalScheduleTimes(20);
var kigaliPartsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: KIGALI_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});
var kigaliDisplayFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: KIGALI_TIMEZONE,
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});
function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timeZone.trim() }).format(/* @__PURE__ */ new Date());
    return true;
  } catch {
    return false;
  }
}
function getZonedFormatter(timeZone) {
  if (timeZone === KIGALI_TIMEZONE) return kigaliPartsFormatter;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}
function getZonedDateAndTimeParts(iso, timeZone = KIGALI_TIMEZONE) {
  const dateObj = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(dateObj.getTime())) {
    return { date: "", time: "" };
  }
  const tz = isValidTimeZone(timeZone) ? timeZone : KIGALI_TIMEZONE;
  const parts = getZonedFormatter(tz).formatToParts(dateObj);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hour = map["hour"] === "24" ? "00" : map["hour"] || "00";
  return {
    date: `${map["year"]}-${map["month"]}-${map["day"]}`,
    time: `${hour}:${map["minute"]}`
  };
}
function zonedLocalToUtcIso(dateStr, timeStr, timeZone = KIGALI_TIMEZONE) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    throw new Error("Invalid date (YYYY-MM-DD) or time (HH:MM) format");
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error("Date or time values out of range");
  }
  const checkCal = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (checkCal.getUTCFullYear() !== year || checkCal.getUTCMonth() !== month - 1 || checkCal.getUTCDate() !== day) {
    throw new Error("Calendar date does not exist");
  }
  const tz = timeZone.trim();
  if (!isValidTimeZone(tz)) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }
  if (tz === KIGALI_TIMEZONE) {
    const utcMs = Date.UTC(year, month - 1, day, hour - 2, minute, 0, 0);
    return new Date(utcMs).toISOString();
  }
  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const formatter = getZonedFormatter(tz);
  let guessMs = targetWallMs;
  for (let i = 0; i < 4; i++) {
    const parts = formatter.formatToParts(new Date(guessMs));
    const map = {};
    for (const part of parts) {
      if (part.type !== "literal") map[part.type] = part.value;
    }
    const rHour = map["hour"] === "24" ? 0 : Number(map["hour"]);
    const renderedMs = Date.UTC(
      Number(map["year"]),
      Number(map["month"]) - 1,
      Number(map["day"]),
      rHour,
      Number(map["minute"]),
      0,
      0
    );
    const diff = targetWallMs - renderedMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs).toISOString();
}
function addDaysToDateStr(dateStr, deltaDays) {
  const base = /* @__PURE__ */ new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(base.getTime())) {
    throw new Error("Invalid date string");
  }
  const shifted = new Date(base.getTime() + deltaDays * 864e5);
  return shifted.toISOString().slice(0, 10);
}

// server/editorial.ts
var DEFAULT_EDITORIAL_WEIGHTS = {
  sports: 30,
  entertainment: 25,
  politics: 20,
  business_tech: 15,
  other: 10
};
var EDITORIAL_CATEGORY_ORDER = [
  "sports",
  "entertainment",
  "politics",
  "business_tech",
  "other"
];
var EDITORIAL_CATEGORY_LABELS = {
  sports: "Sports",
  entertainment: "Entertainment",
  politics: "Politics & Governance",
  business_tech: "Business & Tech",
  other: "Other News"
};
var TRACKING_QUERY_PARAMS = /* @__PURE__ */ new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "source",
  "si",
  "igshid",
  "ocid",
  "cmpid"
]);
var STOPWORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "after",
  "amid",
  "says",
  "said",
  "will",
  "have",
  "has",
  "been",
  "were",
  "are",
  "was",
  "new",
  "news",
  "more",
  "than",
  "about",
  "against",
  "between",
  "under",
  "how",
  "why",
  "what",
  "when",
  "where",
  "who"
]);
var CREDIBLE_RWANDA_DOMAINS = [
  "newtimes.co.rw",
  "ktpress.rw",
  "igihe.com",
  "igihe.rw",
  "rba.co.rw",
  "taarifa.rw",
  "kigalitoday.com",
  "rwandaeye.com",
  "gov.rw",
  "rdb.rw",
  "rwandair.com",
  "ferwafa.rw",
  "ferwaba.rw",
  "bnr.rw",
  "rra.gov.rw",
  "irembo.gov.rw",
  "kigali.gov.rw"
];
var RWANDA_PRIMARY_TERMS = /\b(rwanda|rwandan|rwandans|kigali)\b/i;
var RWANDA_ENTITY_TERMS = /\b(amavubi|apr fc|rayon sports|kiyovu sports|mukura victory|police fc|ferwafa|ferwaba|tour du rwanda|bk arena|visit rwanda|rwandair|irembo|kwita izina|umuganda|paul kagame|kagame|rpf-inkotanyi|nyungwe|volcanoes national park|lake kivu|rubavu|musanze|huye|bugesera|rwamagana|nyamagabe|muhanga|nyanza|karongi|rusizi|gicumbi|kayonza|bank of kigali|mtn rwanda|airtel rwanda|patriots bbc|reg bbc|kigali peace marathon)\b/i;
var SPORTS_TERMS = /\b(football|soccer|premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|uefa|fifa|caf|afcon|african cup|basketball|nba|basketball africa league|bal|athletics|marathon|track and field|cycling|tour du rwanda|tour de france|rugby|tennis|wimbledon|us open|french open|australian open|olympics|olympic|paralympic|world cup|amavubi|apr fc|rayon sports|ferwafa|ferwaba|coach|manager|striker|midfielder|goalkeeper|playoff|playoffs|tournament|championship|grand prix|formula 1|f1|medal|stadium|athlete|matchday|transfer|referee|bk arena)\b/i;
var ENTERTAINMENT_TERMS = /\b(music|album|single|concert|festival|grammy|grammys|bet awards|afrobeats|amapiano|film|movie|cinema|box office|netflix|hollywood|nollywood|tv show|television|series|celebrity|actor|actress|singer|rapper|musician|artist|comedian|comedy|fashion|red carpet|culture|cultural|art exhibition|soundtrack|entertainment|kigali jazz|trace awards|broadway)\b/i;
var POLITICS_TERMS = /\b(politics|political|government|parliament|senate|cabinet|minister|ministry|president|presidential|prime minister|election|elections|ballot|vote|voting|diplomacy|diplomat|ambassador|treaty|united nations|un security council|african union|east african community|eac|summit|geopolitics|geopolitical|sanctions|foreign policy|legislation|bill passed|constitutional|governance|bilateral|ceasefire|state department|white house|kremlin|european union)\b/i;
var BUSINESS_TECH_TERMS = /\b(business|economy|economic|gdp|inflation|central bank|bnr|fintech|startup|startups|artificial intelligence|software|technology|tech|telecom|investment|investor|investors|trade|export|import|market|stock|stocks|bank|banking|energy|solar|infrastructure|aviation|rwandair|tourism|rdb|finance|financial|venture capital|cryptocurrency|semiconductor|cloud computing|cybersecurity)\b/i;
var RUMOR_OR_CLICKBAIT_TERMS = /\b(unconfirmed|rumor|rumours|rumors|you won't believe|shocking secret|viral claim|unverified claim|gossip says|anonymous tip)\b/i;
var SENSITIVE_ALLEGATION_TERMS = /\b(alleged|allegedly|accused|scandal|corruption|bribery|coup|fraud|indicted|arrested|sanctioned|impeachment|embezzlement|whistleblower)\b/i;
function normalizeEditorialWeights(raw) {
  const input = raw ?? {};
  const values = {
    sports: Math.max(0, Number(input.sports ?? DEFAULT_EDITORIAL_WEIGHTS.sports)),
    entertainment: Math.max(0, Number(input.entertainment ?? DEFAULT_EDITORIAL_WEIGHTS.entertainment)),
    politics: Math.max(0, Number(input.politics ?? DEFAULT_EDITORIAL_WEIGHTS.politics)),
    business_tech: Math.max(0, Number(input.business_tech ?? DEFAULT_EDITORIAL_WEIGHTS.business_tech)),
    other: Math.max(0, Number(input.other ?? DEFAULT_EDITORIAL_WEIGHTS.other))
  };
  for (const key of EDITORIAL_CATEGORY_ORDER) {
    if (!Number.isFinite(values[key])) {
      values[key] = DEFAULT_EDITORIAL_WEIGHTS[key];
    }
  }
  const sum = values.sports + values.entertainment + values.politics + values.business_tech + values.other;
  if (sum <= 0) {
    return { ...DEFAULT_EDITORIAL_WEIGHTS };
  }
  if (Math.abs(sum - 100) < 1e-3) {
    return {
      sports: Math.round(values.sports),
      entertainment: Math.round(values.entertainment),
      politics: Math.round(values.politics),
      business_tech: Math.round(values.business_tech),
      other: Math.round(values.other)
    };
  }
  const scaled = EDITORIAL_CATEGORY_ORDER.map((k) => ({
    key: k,
    exact: values[k] / sum * 100,
    floor: Math.floor(values[k] / sum * 100)
  }));
  let remainder = 100 - scaled.reduce((acc, item) => acc + item.floor, 0);
  const byFraction = [...scaled].sort((a, b) => b.exact - b.floor - (a.exact - a.floor));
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
function normalizeUrlForDedup(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const keepParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) {
        continue;
      }
      keepParams.append(key, value);
    }
    keepParams.sort();
    const qs = keepParams.toString();
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return `${parsed.protocol.toLowerCase()}//${host}${cleanPath}${qs ? `?${qs}` : ""}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, "");
  }
}
function normalizeHeadlineForDedup(title) {
  const withoutSuffix = (title || "").replace(/\s+[|\-–—]\s+[^|\-–—]{2,40}$/, "").toLowerCase();
  return withoutSuffix.replace(/['’"`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function extractHeadlineTokens(title) {
  const norm = normalizeHeadlineForDedup(title);
  const tokens = norm.split(" ").map((t) => t.trim()).filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}
function areHeadlinesSubstantiallyIdentical(titleA, titleB) {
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
  return jaccard >= 0.72 || minSize >= 4 && containment >= 0.85;
}
function extractSummaryTokens(text) {
  const norm = (text || "").toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/['’"`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!norm) return /* @__PURE__ */ new Set();
  const tokens = norm.split(" ").map((t) => t.trim()).filter((t) => t.length >= 4 && !STOPWORDS.has(t));
  return new Set(tokens);
}
function computeTokenJaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}
var DEVELOPING_UPDATE_RE = /\b(update|updated|latest|live updates?|breaking update|developing story|new developments?)\b/i;
function isDevelopingStoryUpdate(candidateTitle, candidateSummary, existingTitle, existingSummary) {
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
function areStoriesSubstantiallySimilar(candidate, existing) {
  const headlineMatch = areHeadlinesSubstantiallyIdentical(candidate.title, existing.title);
  if (headlineMatch) {
    if (isDevelopingStoryUpdate(
      candidate.title,
      candidate.summary || "",
      existing.title,
      existing.summary || ""
    )) {
      return false;
    }
    return true;
  }
  const candHeadlineTokens = extractHeadlineTokens(candidate.title);
  const existHeadlineTokens = extractHeadlineTokens(existing.title);
  const headlineJaccard = computeTokenJaccard(candHeadlineTokens, existHeadlineTokens);
  const candSummaryTokens = extractSummaryTokens(candidate.summary || "");
  const existSummaryTokens = extractSummaryTokens(existing.summary || "");
  if (candSummaryTokens.size >= 6 && existSummaryTokens.size >= 6) {
    const summaryJaccard = computeTokenJaccard(candSummaryTokens, existSummaryTokens);
    if (summaryJaccard >= 0.65 && headlineJaccard >= 0.4) {
      return true;
    }
  }
  return false;
}
function extractDomainHost(rawUrl) {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
function classifyRwandaRelevance(article) {
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const region = (article.region || "").trim().toLowerCase();
  const category = (article.category || "").trim().toLowerCase();
  const publisher = (article.publisherName || article.publisher_name || "").trim().toLowerCase();
  const originalHost = extractDomainHost(article.originalUrl || article.original_url || "");
  const articleHost = extractDomainHost(article.articleUrl || article.article_url || "");
  let score = 0;
  const reasons = [];
  if (region === "rwanda" || region.includes("rwanda")) {
    score += 45;
    reasons.push("region=Rwanda");
  }
  if (category.includes("rwanda")) {
    score += 35;
    reasons.push("category=Rwanda");
  }
  const matchesCredibleDomain = CREDIBLE_RWANDA_DOMAINS.some(
    (dom) => originalHost === dom || originalHost.endsWith(`.${dom}`) || articleHost === dom || articleHost.endsWith(`.${dom}`)
  );
  if (matchesCredibleDomain) {
    score += 50;
    reasons.push(`domain=${originalHost || articleHost}`);
  }
  if (publisher.includes("new times") || publisher.includes("kt press") || publisher.includes("igihe") || publisher.includes("rba") || publisher.includes("taarifa") || publisher.includes("kigali today")) {
    score += 45;
    reasons.push("credible-rwanda-publisher");
  }
  if (RWANDA_PRIMARY_TERMS.test(title)) {
    score += 50;
    reasons.push("title-mentions-rwanda-or-kigali");
  } else if (RWANDA_PRIMARY_TERMS.test(summary)) {
    score += 35;
    reasons.push("summary-mentions-rwanda-or-kigali");
  }
  if (RWANDA_ENTITY_TERMS.test(title)) {
    score += 45;
    reasons.push("title-mentions-rwanda-entity");
  } else if (RWANDA_ENTITY_TERMS.test(summary)) {
    score += 30;
    reasons.push("summary-mentions-rwanda-entity");
  }
  const confidence = Math.min(100, score);
  return {
    isRwanda: confidence >= 45,
    confidence,
    reason: reasons.length > 0 ? reasons.join(", ") : "international-or-non-rwanda"
  };
}
function classifyEditorialCategory(article) {
  const rawCategory = (article.category || "").trim().toLowerCase();
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const combined = `${title} ${summary}`;
  if (/\b(sport|sports|football|soccer|basketball|athletics|cycling|rugby|tennis)\b/.test(rawCategory)) {
    return "sports";
  }
  if (/\b(entertainment|music|film|movies|celebrity|arts|culture|fashion|showbiz)\b/.test(rawCategory)) {
    return "entertainment";
  }
  if (/\b(politic|politics|governance|diplomacy|government|policy|world politics|elections)\b/.test(rawCategory)) {
    return "politics";
  }
  if (/\b(business|economy|finance|tech|technology|fintech|markets|trade|innovation|infrastructure)\b/.test(rawCategory)) {
    return "business_tech";
  }
  const countMatches = (re, text) => {
    const globalRe = new RegExp(re.source, "gi");
    return text.match(globalRe)?.length ?? 0;
  };
  const scores = {
    sports: countMatches(SPORTS_TERMS, title) * 2 + countMatches(SPORTS_TERMS, summary),
    entertainment: countMatches(ENTERTAINMENT_TERMS, title) * 2 + countMatches(ENTERTAINMENT_TERMS, summary),
    politics: countMatches(POLITICS_TERMS, title) * 2 + countMatches(POLITICS_TERMS, summary),
    business_tech: countMatches(BUSINESS_TECH_TERMS, title) * 2 + countMatches(BUSINESS_TECH_TERMS, summary),
    other: 0
  };
  let bestCategory = "other";
  let bestScore = 0;
  for (const cat of ["sports", "entertainment", "politics", "business_tech"]) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCategory = cat;
    }
  }
  if (bestCategory === "other" && combined.trim()) {
    if (SPORTS_TERMS.test(combined)) return "sports";
    if (ENTERTAINMENT_TERMS.test(combined)) return "entertainment";
    if (POLITICS_TERMS.test(combined)) return "politics";
    if (BUSINESS_TECH_TERMS.test(combined)) return "business_tech";
  }
  return bestCategory;
}
function evaluateEditorialFactuality(article, editorialCategory) {
  const title = (article.title || "").trim();
  const summary = (article.summary || "").trim();
  const articleUrl = (article.articleUrl || article.article_url || "").trim();
  const originalUrl = (article.originalUrl || article.original_url || "").trim();
  const publisher = (article.publisherName || article.publisher_name || "").trim();
  if (title.length < 10) {
    return { passed: false, requiresManualReview: true, reason: "Headline too short for newsroom quality." };
  }
  if (!/^https?:\/\//i.test(articleUrl) && !/^https?:\/\//i.test(originalUrl)) {
    return { passed: false, requiresManualReview: true, reason: "Missing valid canonical source URL." };
  }
  const combined = `${title} ${summary}`;
  const hasRumorMarker = RUMOR_OR_CLICKBAIT_TERMS.test(combined);
  const hasSensitiveAllegation = SENSITIVE_ALLEGATION_TERMS.test(combined);
  const hasAttribution = Boolean(publisher) || Boolean(originalUrl) || /\b(according to|said|announced|confirmed|reported|statement)\b/i.test(summary);
  const letters = title.replace(/[^a-zA-Z]/g, "");
  const upperLetters = letters.replace(/[^A-Z]/g, "");
  const excessiveAllCaps = letters.length >= 12 && upperLetters.length / letters.length > 0.65;
  if (hasRumorMarker || excessiveAllCaps) {
    return {
      passed: false,
      requiresManualReview: true,
      reason: "Held for manual editorial verification: headline/summary contains unverified or sensationalist phrasing."
    };
  }
  if (editorialCategory === "politics" || hasSensitiveAllegation) {
    if (!hasAttribution || summary.length < 25) {
      return {
        passed: false,
        requiresManualReview: true,
        reason: "Sensitive/political story lacks clear source attribution or corroborating summary; requires manual editorial review."
      };
    }
  }
  return {
    passed: true,
    requiresManualReview: false,
    reason: "Verified publisher attribution, canonical URL, and editorial factuality check passed."
  };
}
async function computeEditorialCoverageMetrics(db, referenceNow, config) {
  const cutoff24hIso = new Date(referenceNow.getTime() - 24 * 60 * 60 * 1e3).toISOString();
  const referenceIso = referenceNow.toISOString();
  const todayInZone = getZonedDateAndTimeParts(referenceNow, config.timezone).date;
  const publishedRows = await db.query(
    `SELECT editorial_category, is_rwanda
     FROM posts
     WHERE status = 'published'
       AND published_at IS NOT NULL
       AND published_at >= ?
       AND published_at <= ?`,
    [cutoff24hIso, referenceIso]
  );
  const totalPublished = publishedRows.length;
  let rwandaPublished = 0;
  const categoryCounts = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0
  };
  for (const row of publishedRows) {
    if (Boolean(row.is_rwanda)) {
      rwandaPublished += 1;
    }
    const rawCat = String(row.editorial_category || "other");
    if (rawCat in categoryCounts) {
      categoryCounts[rawCat] += 1;
    } else {
      categoryCounts.other += 1;
    }
  }
  const plannedRows = await db.query(
    `SELECT p.is_rwanda, s.status
     FROM auto_publish_slots s
     JOIN posts p ON p.id = s.post_id
     WHERE s.schedule_date = ?
       AND s.status IN ('scheduled', 'pending_approval', 'published')`,
    [todayInZone]
  );
  const plannedTotalToday = plannedRows.length;
  const plannedRwandaToday = plannedRows.filter((r) => Boolean(r.is_rwanda)).length;
  const targetPercentage = Math.min(Math.max(config.rwandaMinimumShare ?? 30, 0), 100);
  const percentage = totalPublished > 0 ? Math.round(rwandaPublished / totalPublished * 1e3) / 10 : 0;
  const requiredCount = totalPublished > 0 ? Math.ceil(totalPublished * targetPercentage / 100) : 0;
  const shortfallCount = Math.max(0, requiredCount - rwandaPublished);
  const onTarget = totalPublished > 0 ? percentage >= targetPercentage : true;
  const weights = normalizeEditorialWeights(config.editorialWeights);
  const topicDistribution = EDITORIAL_CATEGORY_ORDER.map((cat) => {
    const cnt = categoryCounts[cat];
    return {
      category: cat,
      label: EDITORIAL_CATEGORY_LABELS[cat],
      targetPercentage: weights[cat],
      publishedCount: cnt,
      actualPercentage: totalPublished > 0 ? Math.round(cnt / totalPublished * 1e3) / 10 : 0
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
      plannedTotalToday
    },
    topicDistribution
  };
}
function isArticleDuplicateInCooldown(candidate, recentPosts, usedNormalizedUrlsInRun, usedTitlesInRun) {
  const candArticleUrl = normalizeUrlForDedup(candidate.article_url);
  const candOrigUrl = normalizeUrlForDedup(candidate.original_url || "");
  if (candArticleUrl && usedNormalizedUrlsInRun.has(candArticleUrl)) return true;
  if (candOrigUrl && usedNormalizedUrlsInRun.has(candOrigUrl)) return true;
  for (const usedEntry of usedTitlesInRun) {
    const existing = typeof usedEntry === "string" ? { title: usedEntry } : usedEntry;
    if (areStoriesSubstantiallySimilar({ title: candidate.title, summary: candidate.summary }, existing)) {
      return true;
    }
  }
  for (const post of recentPosts) {
    const postUrl = normalizeUrlForDedup(post.article_url);
    if (postUrl && (postUrl === candArticleUrl || candOrigUrl && postUrl === candOrigUrl)) {
      return true;
    }
    const existingTitle = post.article_title || post.title;
    if (existingTitle && areStoriesSubstantiallySimilar(
      { title: candidate.title, summary: candidate.summary },
      { title: existingTitle, summary: post.article_summary || "" }
    )) {
      return true;
    }
  }
  return false;
}
function scoreEditorialCandidate(params) {
  let score = 0;
  if (params.isRwanda) {
    score += params.needsRwandaBoost ? 1e3 : 80;
    score += Math.min(40, Math.round(params.rwandaConfidence * 0.4));
  }
  const targetShare = params.weights[params.editorialCategory] / 100;
  const currentShare = params.categoryShares[params.editorialCategory] ?? 0;
  const deficit = Math.max(-0.5, targetShare - currentShare);
  score += deficit * 300;
  const basePriority = {
    sports: 90,
    entertainment: 70,
    politics: 50,
    business_tech: 35,
    other: 15
  };
  score += basePriority[params.editorialCategory] + params.weights[params.editorialCategory];
  const publishedMs = params.article.published_at ? new Date(params.article.published_at).getTime() : params.article.fetched_at ? new Date(params.article.fetched_at).getTime() : params.referenceDate.getTime();
  if (Number.isFinite(publishedMs)) {
    const ageHours = Math.max(0, (params.referenceDate.getTime() - publishedMs) / 36e5);
    score += Math.max(-60, 48 - ageHours * 1.5);
  }
  if ((params.article.summary || "").trim().length >= 30) score += 12;
  if ((params.article.image_url || "").trim().startsWith("https://")) score += 10;
  return score;
}

// server/rules.ts
var ROLE_PERMISSIONS = {
  viewer: /* @__PURE__ */ new Set(["view_workspace"]),
  editor: /* @__PURE__ */ new Set([
    "view_workspace",
    "create_post",
    "edit_post",
    "use_ai",
    "sync_articles",
    "schedule_post"
  ]),
  admin: /* @__PURE__ */ new Set([
    "view_workspace",
    "create_post",
    "edit_post",
    "delete_post",
    "use_ai",
    "sync_articles",
    "approve_post",
    "schedule_post",
    "publish_post",
    "manage_accounts",
    "manage_settings",
    "manage_users",
    "view_audit_logs"
  ])
};
function canUserPerform(role, action) {
  return ROLE_PERMISSIONS[role]?.has(action) ?? false;
}
function normalizeHashtag(raw) {
  const cleaned = raw.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return cleaned ? `#${cleaned}` : "";
}
function normalizeHashtags(tags) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const tag of tags) {
    const norm = normalizeHashtag(tag);
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}
var LINKEDIN_MAX_COMMENTARY_LENGTH = 3e3;
function buildLinkedInCommentary(content, hashtags, articleUrl) {
  const base = content.trim();
  const normalizedTags = normalizeHashtags(hashtags);
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase())
  );
  const parts = [base];
  if (articleUrl && articleUrl.trim() && !base.includes(articleUrl.trim())) {
    parts.push(`Read full story on News+: ${articleUrl.trim()}`);
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(" "));
  }
  const combined = parts.filter(Boolean).join("\n\n");
  if (combined.length <= LINKEDIN_MAX_COMMENTARY_LENGTH) {
    return combined;
  }
  return `${combined.slice(0, LINKEDIN_MAX_COMMENTARY_LENGTH - 1).trimEnd()}\u2026`;
}
function formatPlatformContent(platform, input) {
  if (platform === "linkedin") {
    const text = buildLinkedInCommentary(input.content, input.hashtags, input.articleUrl);
    return {
      text,
      title: (input.title || "").trim(),
      hashtags: normalizeHashtags(input.hashtags)
    };
  }
  const spec = getPlatformSpec(platform);
  const base = input.content.trim();
  const normalizedTags = normalizeHashtags(input.hashtags).slice(0, spec.maxHashtags);
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase())
  );
  const parts = [base];
  const urlTrimmed = (input.articleUrl || "").trim();
  if ((platform === "facebook" || platform === "youtube") && urlTrimmed && !base.includes(urlTrimmed)) {
    parts.push(`Full story on News+: ${urlTrimmed}`);
  } else if (platform === "instagram" && urlTrimmed && !base.includes(urlTrimmed) && !base.toLowerCase().includes("newsplus.ink")) {
    parts.push("Full coverage on News+ (newsplus.ink)");
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(" "));
  }
  let combined = parts.filter(Boolean).join("\n\n");
  if (combined.length > spec.maxCaptionLength) {
    combined = `${combined.slice(0, spec.maxCaptionLength - 1).trimEnd()}\u2026`;
  }
  const formattedTitle = (input.title || "").trim().slice(0, spec.maxTitleLength);
  return {
    text: combined,
    title: formattedTitle,
    hashtags: normalizedTags
  };
}
function inferMediaKind(url, mimeType) {
  if (mimeType?.startsWith("video/")) return "video";
  const cleanUrl = url.split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".mp4") || cleanUrl.endsWith(".mov") || cleanUrl.endsWith(".webm") || cleanUrl.endsWith(".m4v")) {
    return "video";
  }
  return "image";
}
function normalizeMediaItems(mediaUrls, mediaItems) {
  const byUrl = /* @__PURE__ */ new Map();
  for (const item of mediaItems || []) {
    if (!item?.url) continue;
    byUrl.set(item.url, {
      url: item.url,
      kind: item.kind === "video" ? "video" : inferMediaKind(item.url, item.mimeType),
      mimeType: item.mimeType,
      fileName: item.fileName,
      sizeBytes: item.sizeBytes
    });
  }
  for (const url of mediaUrls || []) {
    if (!url || byUrl.has(url)) continue;
    byUrl.set(url, {
      url,
      kind: inferMediaKind(url)
    });
  }
  return Array.from(byUrl.values());
}
function validatePostForPlatform(input, complianceOverride) {
  const compliance = complianceOverride ?? input.compliance;
  const spec = getPlatformSpec(input.platform);
  const images = input.mediaItems.filter((m) => m.kind === "image");
  const videos = input.mediaItems.filter((m) => m.kind === "video");
  if (!input.content.trim()) {
    return { ok: false, reason: "Post text / caption cannot be empty." };
  }
  const formatted = formatPlatformContent(input.platform, {
    content: input.content,
    hashtags: input.hashtags,
    articleUrl: input.articleUrl,
    title: input.platformConfig?.youtubeTitle || input.title
  });
  if (formatted.text.length > spec.maxCaptionLength) {
    return {
      ok: false,
      reason: `${spec.label} caption exceeds maximum ${spec.maxCaptionLength} characters.`
    };
  }
  if (input.platform === "instagram") {
    if (images.length === 0 && videos.length === 0) {
      return {
        ok: false,
        reason: "Instagram Graph API requires at least one JPEG image or Reels video. Text-only Instagram posts are not permitted."
      };
    }
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Instagram supports at most ${spec.mediaLimits.maxImages} images per carousel.`
      };
    }
    for (const img of images) {
      const mime = (img.mimeType || "").toLowerCase();
      const urlClean = img.url.split("?")[0].toLowerCase();
      const isNonJpegMime = Boolean(mime && mime !== "image/jpeg" && mime !== "image/jpg");
      const isExplicitNonJpegExt = !mime && /\.(png|gif|webp|bmp|svg)$/i.test(urlClean);
      if (isNonJpegMime || isExplicitNonJpegExt) {
        return {
          ok: false,
          reason: "Instagram Graph API image containers only accept JPEG (image/jpeg) files. Upload a .jpg/.jpeg image or a Reels MP4/MOV video."
        };
      }
    }
  }
  if (input.platform === "youtube") {
    if (videos.length === 0) {
      return {
        ok: false,
        reason: "YouTube Data API v3 requires a video upload (MP4, MOV, or WebM) to publish a video."
      };
    }
    const ytTitle = (input.platformConfig?.youtubeTitle || input.title || "").trim();
    if (!ytTitle) {
      return {
        ok: false,
        reason: "YouTube requires a Video Title (max 100 characters)."
      };
    }
    const ytAudited = compliance?.youtubeAppAudited ?? true;
    const requestedYtPrivacy = input.platformConfig?.youtubePrivacyStatus || "private";
    if (!ytAudited && requestedYtPrivacy !== "private") {
      return {
        ok: false,
        reason: 'YouTube app has not passed Google API Services Compliance Audit (YOUTUBE_APP_AUDITED=false). Unaudited apps can only upload with "private" visibility.'
      };
    }
  }
  if (input.platform === "tiktok") {
    if (videos.length === 0 && images.length === 0) {
      return {
        ok: false,
        reason: "TikTok Content Posting API v2 requires a video file or photo carousel images."
      };
    }
    const ttAudited = compliance?.tiktokAppAudited ?? true;
    const requestedTtPrivacy = input.platformConfig?.tiktokPrivacyLevel || "SELF_ONLY";
    if (!ttAudited && requestedTtPrivacy !== "SELF_ONLY") {
      return {
        ok: false,
        reason: 'TikTok app has not passed Content Posting API Audit (TIKTOK_APP_AUDITED=false). Unaudited apps are restricted to "SELF_ONLY" (private) visibility.'
      };
    }
  }
  if (input.platform === "facebook") {
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Facebook Pages support up to ${spec.mediaLimits.maxImages} attached photos per post.`
      };
    }
    const fbType = input.platformConfig?.facebookPostType || "auto";
    if (fbType === "photo" && images.length === 0) {
      return {
        ok: false,
        reason: "Facebook Page photo post requires at least 1 attached image."
      };
    }
    if (fbType === "video" && videos.length === 0) {
      return {
        ok: false,
        reason: "Facebook Page video post requires an attached video."
      };
    }
    if (fbType === "link" && !(input.articleUrl || "").trim()) {
      return {
        ok: false,
        reason: "Facebook Page link post requires an Attached Article URL."
      };
    }
  }
  if (input.platform === "linkedin" && images.length > spec.mediaLimits.maxImages) {
    return {
      ok: false,
      reason: `LinkedIn supports up to ${spec.mediaLimits.maxImages} images per post.`
    };
  }
  return { ok: true };
}
function validateApprovalForPublish(post, settings) {
  if (post.status === "published") {
    return { ok: false, reason: "Post has already been published." };
  }
  if (post.status === "publishing") {
    return { ok: false, reason: "Post publication is already in progress." };
  }
  if (post.status === "cancelled") {
    return { ok: false, reason: "Cancelled posts cannot be published." };
  }
  const mustBeApproved = post.approvalRequired || settings.require_approval_for_all || post.aiGenerated && settings.require_approval_for_ai;
  if (mustBeApproved && (!post.approvedBy || !post.approvedAt)) {
    return {
      ok: false,
      reason: post.aiGenerated ? "Approval policy blocks publishing AI-generated content until an Admin approves it." : "Approval policy requires Admin approval before publishing or scheduling."
    };
  }
  return { ok: true };
}
function resolvePostStatusAfterEdit(currentStatus, contentChanged) {
  if (currentStatus === "published" || currentStatus === "publishing") {
    return { status: currentStatus, clearApproval: false };
  }
  if (contentChanged && (currentStatus === "approved" || currentStatus === "scheduled")) {
    return { status: "pending_approval", clearApproval: true };
  }
  return { status: currentStatus, clearApproval: false };
}

// server/ai.ts
var TOPIC_STOPWORDS = /* @__PURE__ */ new Set([
  "about",
  "after",
  "again",
  "against",
  "all",
  "also",
  "amid",
  "among",
  "and",
  "another",
  "are",
  "around",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "brief",
  "could",
  "daily",
  "during",
  "each",
  "first",
  "from",
  "full",
  "have",
  "here",
  "into",
  "just",
  "like",
  "make",
  "many",
  "more",
  "most",
  "much",
  "must",
  "news",
  "next",
  "only",
  "other",
  "our",
  "over",
  "people",
  "read",
  "report",
  "reported",
  "said",
  "says",
  "should",
  "some",
  "story",
  "such",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "today",
  "under",
  "update",
  "using",
  "very",
  "want",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "would",
  "your"
]);
var CATEGORY_HASHTAGS = {
  sports: ["Sports", "AfricaSports"],
  entertainment: ["Entertainment", "Culture"],
  politics: ["Politics", "Governance"],
  business_tech: ["Business", "Innovation"],
  other: ["NewsPlus", "Headlines"]
};
var TONE_LEAD_IN = {
  executive: {
    linkedin: "Executive Brief:",
    facebook: "Key Briefing:",
    instagram: "Executive Snapshot",
    youtube: "Executive News Brief",
    tiktok: "Briefing"
  },
  breaking: {
    linkedin: "Developing Dispatch:",
    facebook: "Breaking Update:",
    instagram: "Developing Update",
    youtube: "Breaking Report",
    tiktok: "Breaking"
  },
  analytical: {
    linkedin: "Editorial Analysis:",
    facebook: "Closer Look:",
    instagram: "Editorial Insight",
    youtube: "Analytical Report",
    tiktok: "Explainer"
  },
  editorial: {
    linkedin: "",
    facebook: "",
    instagram: "",
    youtube: "",
    tiktok: ""
  }
};
function resolveToneKey(rawTone) {
  const t = (rawTone || "").toLowerCase();
  if (t.includes("break")) return "breaking";
  if (t.includes("exec") || t.includes("policy")) return "executive";
  if (t.includes("analy") || t.includes("thought")) return "analytical";
  return "editorial";
}
function cleanText(raw) {
  return raw.replace(/\s+/g, " ").trim();
}
function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}
function extractDeterministicHashtags(params) {
  const maxTags = Math.min(Math.max(params.maxTags ?? 5, 1), 8);
  const editorialCat = classifyEditorialCategory({
    title: params.title,
    summary: params.content,
    category: params.category
  });
  const rwanda = classifyRwandaRelevance({
    title: params.title,
    summary: params.content,
    category: params.category,
    region: params.region
  });
  const tags = ["NewsPlus"];
  if (rwanda.isRwanda) {
    tags.push("Rwanda", "Kigali");
  }
  for (const catTag of CATEGORY_HASHTAGS[editorialCat]) {
    tags.push(catTag);
  }
  const sourceText = `${params.title || ""} ${params.content || ""}`;
  const words = sourceText.replace(/https?:\/\/\S+/gi, " ").replace(/[^a-zA-Z0-9\s]/g, " ").split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 4 && !TOPIC_STOPWORDS.has(w.toLowerCase()));
  for (const word of words) {
    if (normalizeHashtags(tags).length >= maxTags) break;
    const formatted = word.charAt(0).toUpperCase() + word.slice(1);
    tags.push(formatted);
  }
  return normalizeHashtags(tags).slice(0, maxTags);
}
function buildWhyItMatters(category, isRwanda) {
  if (category === "sports") {
    return isRwanda ? "Why it matters: Highlights competitive momentum, fan engagement, and talent development across Rwandan sports." : "Why it matters: Major fixtures and tournament milestones continue to draw strong regional interest.";
  }
  if (category === "entertainment") {
    return isRwanda ? "Why it matters: Spotlights Rwanda\u2019s expanding creative sector, artists, and cultural events." : "Why it matters: Reflects leading developments across regional and global arts and culture.";
  }
  if (category === "politics") {
    return isRwanda ? "Why it matters: Tracks policy execution, public institutions, and regional diplomacy involving Rwanda." : "Why it matters: Policy decisions and diplomatic talks directly shape regional governance and stability.";
  }
  if (category === "business_tech") {
    return isRwanda ? "Why it matters: Signals investment, digital innovation, and private-sector growth across Rwanda." : "Why it matters: Market and technology shifts carry direct implications for founders, trade, and capital.";
  }
  return isRwanda ? "Why it matters: Verified public-interest reporting from across Rwanda." : "Why it matters: Concise reporting curated by the News+ editorial desk.";
}
async function generatePlatformDraftFromArticle(params) {
  const spec = getPlatformSpec(params.platform);
  const title = cleanText(params.title || "News+ Update");
  const summary = cleanText(params.summary || "");
  const publisher = cleanText(params.publisherName || "News+");
  const toneKey = resolveToneKey(params.tone);
  const lead = TONE_LEAD_IN[toneKey][params.platform];
  const editorialCat = classifyEditorialCategory({
    title,
    summary,
    category: params.category
  });
  const rwanda = classifyRwandaRelevance({
    title,
    summary,
    category: params.category,
    region: params.region,
    publisherName: publisher,
    articleUrl: params.articleUrl
  });
  const hashtags = extractDeterministicHashtags({
    title,
    content: summary,
    category: params.category,
    region: params.region,
    maxTags: params.platform === "instagram" ? 7 : 5
  });
  const parsedPubDate = params.publishedAt ? new Date(params.publishedAt) : null;
  const dateLabel = parsedPubDate && !Number.isNaN(parsedPubDate.getTime()) ? parsedPubDate.toISOString().slice(0, 10) : "";
  const headlineLine = lead ? `${lead} ${title}` : title;
  const trimmedTitle = headlineLine.slice(0, spec.maxTitleLength);
  if (params.platform === "instagram") {
    const bodyParts = [
      headlineLine,
      summary || `Verified coverage reported by ${publisher}.`,
      `Reported via ${publisher}. Full coverage on News+ (newsplus.ink).`
    ];
    return {
      title: trimmedTitle,
      content: bodyParts.filter(Boolean).join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "tiktok") {
    const hook = summary ? `${headlineLine}

${summary}` : headlineLine;
    return {
      title: trimmedTitle,
      content: `${hook}

Follow for verified updates from News+.`.slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "youtube") {
    const parts2 = [
      headlineLine,
      summary || `Verified report via ${publisher}.`,
      params.articleUrl ? `Read full story on News+: ${params.articleUrl}` : ""
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts2.join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  if (params.platform === "facebook") {
    const parts2 = [
      headlineLine,
      summary || `Latest coverage from ${publisher}.`,
      params.articleUrl ? `Read full coverage on News+: ${params.articleUrl}` : ""
    ].filter(Boolean);
    return {
      title: trimmedTitle,
      content: parts2.join("\n\n").slice(0, spec.maxCaptionLength),
      hashtags
    };
  }
  const catLabel = EDITORIAL_CATEGORY_LABELS[editorialCat];
  const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ""} \xB7 ${catLabel}${rwanda.isRwanda ? " \xB7 Rwanda" : params.region ? ` \xB7 ${params.region}` : ""}.`;
  const whyLine = buildWhyItMatters(editorialCat, rwanda.isRwanda);
  const parts = [
    headlineLine,
    summary || `Verified coverage from ${publisher} now available on News+.`,
    attributionLine,
    whyLine,
    params.articleUrl ? `Read the full report on News+: ${params.articleUrl}` : ""
  ].filter(Boolean);
  return {
    title: trimmedTitle,
    content: parts.join("\n\n").slice(0, spec.maxCaptionLength),
    hashtags
  };
}
async function generateMultiPlatformArticleDrafts(params) {
  const result = {};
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
      tone: params.tone
    });
  }
  return result;
}
async function generatePlatformTopicPost(params) {
  const spec = getPlatformSpec(params.platform);
  const topic = cleanText(params.topic);
  const sentences = splitSentences(topic);
  const headline = sentences[0] && sentences[0].length <= 120 ? sentences[0] : topic.slice(0, 110).trim();
  const body = sentences.length > 1 ? sentences.slice(1).join(" ") : topic;
  const audienceNote = params.audience?.trim() ? `Key perspective for ${params.audience.trim()}.` : "";
  const draft = await generatePlatformDraftFromArticle({
    platform: params.platform,
    title: headline,
    summary: [body, audienceNote].filter(Boolean).join(" "),
    articleUrl: params.includeUrl || "",
    publisherName: "News+",
    tone: params.tone || "editorial"
  });
  return {
    title: draft.title.slice(0, spec.maxTitleLength),
    content: draft.content.slice(0, spec.maxCaptionLength),
    hashtags: draft.hashtags
  };
}
async function transformPostContent(params) {
  const platform = params.platform ?? "linkedin";
  const spec = getPlatformSpec(platform);
  const original = params.content.trim();
  const hashtags = extractDeterministicHashtags({
    content: original,
    maxTags: spec.recommendedHashtags || 5
  });
  if (params.mode === "hashtags") {
    return { content: original, hashtags };
  }
  const urlMatch = original.match(/https?:\/\/\S+/i);
  const preservedUrl = urlMatch ? urlMatch[0] : "";
  const bodyWithoutUrl = preservedUrl ? original.replace(preservedUrl, "").replace(/\s+\n/g, "\n").trim() : original;
  const lines = bodyWithoutUrl.split(/\n+/).map((l) => cleanText(l)).filter(Boolean);
  const sentences = splitSentences(lines.join(" "));
  let transformed = bodyWithoutUrl;
  if (params.mode === "shorten") {
    const conciseSentences = sentences.slice(0, 2).join(" ");
    const targetMax = Math.min(spec.maxCaptionLength - 60, 420);
    transformed = conciseSentences.slice(0, targetMax).trim();
    if (preservedUrl && platform !== "instagram") {
      transformed = `${transformed}

Read more: ${preservedUrl}`;
    }
  } else if (params.mode === "rewrite") {
    const toneKey = resolveToneKey(params.tone);
    const lead = TONE_LEAD_IN[toneKey][platform] || "News+ Update:";
    const headline = lines[0] || sentences[0] || "";
    const detail = lines.slice(1).join("\n\n") || sentences.slice(1).join(" ");
    const cleanedHeadline = headline.replace(/^(Executive Brief:|Key Briefing:|Developing Dispatch:|Breaking Update:|Editorial Analysis:|News\+ Update:)\s*/i, "");
    const parts = [
      lead ? `${lead} ${cleanedHeadline}` : cleanedHeadline,
      detail,
      preservedUrl && platform !== "instagram" ? `Full coverage: ${preservedUrl}` : ""
    ].filter(Boolean);
    transformed = parts.join("\n\n");
  } else {
    const dedupedLines = [];
    for (const line of lines) {
      if (!dedupedLines.some((prev) => prev.toLowerCase() === line.toLowerCase())) {
        dedupedLines.push(line);
      }
    }
    transformed = dedupedLines.join("\n\n");
    if (preservedUrl && platform !== "instagram" && !transformed.includes(preservedUrl)) {
      transformed = `${transformed}

Read full coverage on News+: ${preservedUrl}`;
    }
  }
  return {
    content: transformed.slice(0, spec.maxCaptionLength),
    hashtags
  };
}

// server/cache.ts
var CACHE_KEYS = {
  AUTO_PUBLISH_STATUS: "auto-publish:status",
  SETTINGS_PUBLIC: "settings:public",
  DASHBOARD_SUMMARY: "dashboard:summary",
  SYSTEM_HEALTH: "system:health"
};
function estimateBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return 256;
  }
}
var AppCache = class {
  constructor(options = {}) {
    this.store = /* @__PURE__ */ new Map();
    this.hits = 0;
    this.misses = 0;
    this.expiredRemoved = 0;
    this.evictions = 0;
    this.lastCleanupAt = null;
    this.maxEntries = Math.max(10, options.maxEntries ?? 200);
    this.defaultTtlMs = Math.max(500, options.defaultTtlMs ?? 2e4);
  }
  get(key, nowMs = Date.now()) {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return void 0;
    }
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      this.expiredRemoved += 1;
      this.misses += 1;
      return void 0;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }
  set(key, value, ttlMs = this.defaultTtlMs, nowMs = Date.now()) {
    const effectiveTtl = Math.max(100, ttlMs);
    const bytes = estimateBytes(value);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === void 0) break;
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.store.set(key, {
      value,
      expiresAt: nowMs + effectiveTtl,
      bytes
    });
  }
  del(key) {
    return this.store.delete(key);
  }
  invalidatePrefix(prefix) {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
  pruneExpired(nowMs = Date.now()) {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.store.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.expiredRemoved += removed;
    }
    this.lastCleanupAt = new Date(nowMs).toISOString();
    return removed;
  }
  clear() {
    this.store.clear();
  }
  resetStats() {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
    this.expiredRemoved = 0;
    this.evictions = 0;
    this.lastCleanupAt = null;
  }
  getStats(nowMs = Date.now()) {
    this.pruneExpired(nowMs);
    let estimatedBytes = 0;
    for (const entry of this.store.values()) {
      estimatedBytes += entry.bytes;
    }
    const totalRequests = this.hits + this.misses;
    const hitRate = totalRequests > 0 ? Math.round(this.hits / totalRequests * 1e3) / 10 : 0;
    return {
      entries: this.store.size,
      maxEntries: this.maxEntries,
      defaultTtlMs: this.defaultTtlMs,
      hits: this.hits,
      misses: this.misses,
      hitRate,
      expiredRemoved: this.expiredRemoved,
      evictions: this.evictions,
      estimatedBytes,
      lastCleanupAt: this.lastCleanupAt
    };
  }
};
var appCache = new AppCache({
  maxEntries: 200,
  defaultTtlMs: 2e4
});

// server/config.ts
import path3 from "node:path";

// server/oauthHelpers.ts
import crypto3 from "node:crypto";

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { Pool } from "pg";

// server/runtimeConfig.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var globalCfg = globalThis;
function getState() {
  if (!globalCfg.__newsplusRuntimeConfig) {
    globalCfg.__newsplusRuntimeConfig = {
      overrides: {},
      hydrated: false
    };
  }
  return globalCfg.__newsplusRuntimeConfig;
}
function getBootstrapConfigPath() {
  const custom = process.env["BOOTSTRAP_CONFIG_PATH"]?.trim();
  if (custom) return path.resolve(process.cwd(), custom);
  return path.resolve(process.cwd(), "data", ".bootstrap-config.json");
}
function getKekFilePath() {
  return path.join(path.dirname(getBootstrapConfigPath()), ".kek");
}
function ensurePrivateDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 448 });
  }
}
function getKeyEncryptionKey() {
  const envKek = process.env["MASTER_ENCRYPTION_KEY"]?.trim();
  if (envKek) {
    return derive32ByteKey(envKek);
  }
  const kekPath = getKekFilePath();
  if (fs.existsSync(kekPath)) {
    const raw = fs.readFileSync(kekPath, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    if (raw.length >= 16) {
      return derive32ByteKey(raw);
    }
  }
  const dir = path.dirname(kekPath);
  ensurePrivateDir(dir);
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(kekPath, `${generated.toString("hex")}
`, { mode: 384 });
  try {
    fs.chmodSync(kekPath, 384);
  } catch {
  }
  return generated;
}
function derive32ByteKey(raw) {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}
function isStrongEncryptionKeyFormat(raw) {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return true;
  if (Buffer.from(trimmed, "base64").length === 32 && trimmed.length >= 43) return true;
  return trimmed.length >= 32;
}
function encryptWithKey(plaintext, key, prefix = "v1") {
  if (!plaintext) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${prefix}:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptWithKey(ciphertext, key, expectedPrefix = "v1") {
  if (!ciphertext) return "";
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== expectedPrefix) {
    throw new Error("Invalid encrypted secret format");
  }
  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
}
function readBootstrapConfig() {
  const cfgPath = getBootstrapConfigPath();
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function writeBootstrapConfig(data) {
  const cfgPath = getBootstrapConfigPath();
  const dir = path.dirname(cfgPath);
  ensurePrivateDir(dir);
  const tmpPath = `${cfgPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}
`, { mode: 384 });
  fs.renameSync(tmpPath, cfgPath);
  try {
    fs.chmodSync(cfgPath, 384);
  } catch {
  }
}
function maskSecretValue(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `\u2022\u2022\u2022\u2022${trimmed.slice(-4)}`;
}
function computeKeyFingerprint(keyBuf) {
  return crypto.createHash("sha256").update(keyBuf).digest("hex").slice(0, 12);
}
function isEnvPlaceholder(val, placeholders = []) {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || placeholders.includes(trimmed);
}
function setRuntimeOverride(key, entry) {
  const state = getState();
  if (!entry) {
    delete state.overrides[key];
  } else {
    state.overrides[key] = entry;
  }
}
function getRuntimeOverride(key) {
  return getState().overrides[key];
}
function clearAllRuntimeOverrides() {
  const state = getState();
  state.overrides = {};
  state.hydrated = false;
  state.activeSqlitePath = void 0;
  state.ephemeralEncKey = void 0;
  state.ephemeralSessionSecret = void 0;
}
function markRuntimeCacheHydrated(value) {
  getState().hydrated = value;
}
function isRuntimeCacheHydrated() {
  return getState().hydrated;
}
function setActiveSqlitePath(resolvedPath) {
  getState().activeSqlitePath = resolvedPath;
}
function getActiveSqlitePath() {
  return getState().activeSqlitePath;
}
function getConfiguredSqlitePath() {
  const bootstrap = readBootstrapConfig();
  if (bootstrap.sqlitePath && bootstrap.sqlitePath.trim()) {
    return {
      value: bootstrap.sqlitePath.trim(),
      source: "admin",
      updatedAt: bootstrap.sqlitePathUpdatedAt ?? null,
      updatedBy: bootstrap.sqlitePathUpdatedBy ?? ""
    };
  }
  const envVal = process.env["SQLITE_PATH"]?.trim();
  if (envVal) {
    return { value: envVal, source: "env", updatedAt: null, updatedBy: "" };
  }
  return {
    value: "./data/newsplus_publisher.db",
    source: "default",
    updatedAt: null,
    updatedBy: ""
  };
}
function resolveSettingValue(key, placeholders = [], defaultValue = "") {
  if (key === "SQLITE_PATH") {
    return getConfiguredSqlitePath();
  }
  if (key === "TOKEN_ENCRYPTION_KEY") {
    const bootstrap = readBootstrapConfig();
    if (bootstrap.wrappedTokenEncryptionKey) {
      const kek = getKeyEncryptionKey();
      const plain = decryptWithKey(bootstrap.wrappedTokenEncryptionKey, kek, "kek1");
      return {
        value: plain,
        source: "admin",
        updatedAt: bootstrap.tokenKeyUpdatedAt ?? null,
        updatedBy: bootstrap.tokenKeyUpdatedBy ?? ""
      };
    }
    const envRaw2 = process.env["TOKEN_ENCRYPTION_KEY"]?.trim();
    if (envRaw2) {
      return { value: envRaw2, source: "env", updatedAt: null, updatedBy: "" };
    }
    return { value: "", source: "default", updatedAt: null, updatedBy: "" };
  }
  const override = getRuntimeOverride(key);
  if (override && override.value) {
    return override;
  }
  const envRaw = process.env[key]?.trim();
  if (!isEnvPlaceholder(envRaw, placeholders)) {
    return { value: envRaw, source: "env", updatedAt: null, updatedBy: "" };
  }
  return {
    value: defaultValue,
    source: defaultValue ? "default" : "unset",
    updatedAt: null,
    updatedBy: ""
  };
}
function getEffectiveAppUrl() {
  const res = resolveSettingValue("APP_URL", ["MY_APP_URL"]);
  if (res.value) {
    return res.value.replace(/\/+$/, "");
  }
  return `http://localhost:${process.env["PORT"] || "3000"}`;
}
function getEffectiveLinkedInCredentials() {
  return {
    clientId: resolveSettingValue("LINKEDIN_CLIENT_ID").value,
    clientSecret: resolveSettingValue("LINKEDIN_CLIENT_SECRET").value
  };
}
function getEffectiveLinkedInApiVersionRaw() {
  return resolveSettingValue("LINKEDIN_API_VERSION", [], "202611").value;
}
function getEffectiveMetaCredentials() {
  const rawVer = resolveSettingValue("META_GRAPH_API_VERSION", [], "v22.0").value || "v22.0";
  const normalizedVer = rawVer.startsWith("v") ? rawVer : `v${rawVer}`;
  return {
    appId: resolveSettingValue("FACEBOOK_APP_ID").value,
    appSecret: resolveSettingValue("FACEBOOK_APP_SECRET").value,
    graphVersion: normalizedVer
  };
}
function getEffectiveGoogleCredentials() {
  return {
    clientId: resolveSettingValue("GOOGLE_CLIENT_ID").value,
    clientSecret: resolveSettingValue("GOOGLE_CLIENT_SECRET").value
  };
}
function getEffectiveTikTokCredentials() {
  return {
    clientKey: resolveSettingValue("TIKTOK_CLIENT_KEY").value,
    clientSecret: resolveSettingValue("TIKTOK_CLIENT_SECRET").value
  };
}
function isYouTubeAppAudited() {
  const val = resolveSettingValue("YOUTUBE_APP_AUDITED", [], "false").value.toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}
function isTikTokAppAudited() {
  const val = resolveSettingValue("TIKTOK_APP_AUDITED", [], "false").value.toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}
function getEffectiveSessionSecret() {
  const res = resolveSettingValue("SESSION_SECRET");
  if (res.value && res.value.length >= 16) return res.value;
  const state = getState();
  if (!state.ephemeralSessionSecret) {
    state.ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return state.ephemeralSessionSecret;
}
function getEffectiveEncryptionKeyBuffer() {
  const res = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
  if (res.value) {
    return derive32ByteKey(res.value);
  }
  const state = getState();
  if (!state.ephemeralEncKey) {
    state.ephemeralEncKey = crypto.scryptSync(
      getEffectiveSessionSecret(),
      "newsplus-social-publisher-token-salt",
      32
    );
  }
  return state.ephemeralEncKey;
}
function getEffectiveNewsPlusBaseUrl() {
  const val = resolveSettingValue("NEWSPLUS_API_BASE", [], "https://newsplus.ink").value;
  return (val || "https://newsplus.ink").replace(/\/+$/, "");
}
function getEffectiveAdminEmail() {
  return resolveSettingValue("ADMIN_EMAIL", [], "reberoedu@gmail.com").value.toLowerCase();
}
function getEffectiveAdminPasscodeStatus() {
  const override = getRuntimeOverride("ADMIN_PASSCODE");
  if (override && override.value) {
    return {
      source: "admin",
      hash: override.value,
      updatedAt: override.updatedAt,
      updatedBy: override.updatedBy
    };
  }
  const envPlain = process.env["ADMIN_PASSCODE"]?.trim();
  if (envPlain) {
    return { source: "env", envPlain, updatedAt: null, updatedBy: "" };
  }
  return { source: "unset", updatedAt: null, updatedBy: "" };
}
function wrapTokenEncryptionKeyWithKek(plainKeyRaw, actorEmail) {
  const kek = getKeyEncryptionKey();
  const keyBuf = derive32ByteKey(plainKeyRaw);
  const existing = readBootstrapConfig();
  const updated = {
    ...existing,
    wrappedTokenEncryptionKey: encryptWithKey(plainKeyRaw, kek, "kek1"),
    tokenKeyId: computeKeyFingerprint(keyBuf),
    tokenKeyMask: maskSecretValue(plainKeyRaw),
    tokenKeyUpdatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    tokenKeyUpdatedBy: actorEmail
  };
  writeBootstrapConfig(updated);
  return updated;
}
function stageSqlitePathInBootstrap(targetPath, actorEmail) {
  const existing = readBootstrapConfig();
  const updated = {
    ...existing,
    sqlitePath: targetPath,
    sqlitePathUpdatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    sqlitePathUpdatedBy: actorEmail
  };
  writeBootstrapConfig(updated);
  return updated;
}
function clearStagedSqlitePathInBootstrap() {
  const existing = readBootstrapConfig();
  const updated = { ...existing };
  delete updated.sqlitePath;
  delete updated.sqlitePathUpdatedAt;
  delete updated.sqlitePathUpdatedBy;
  writeBootstrapConfig(updated);
  return updated;
}

// server/db.ts
function toPgPlaceholders(sql) {
  let index = 0;
  let inSingleQuote = false;
  let result = "";
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && sql[i - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      result += ch;
    } else if (ch === "?" && !inSingleQuote) {
      index += 1;
      result += `$${index}`;
    } else {
      result += ch;
    }
  }
  return result;
}
function normalizeSqlValues(params) {
  return params.map((p) => {
    if (p === void 0) return null;
    if (typeof p === "boolean") return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p;
  });
}
var SqliteDbClient = class _SqliteDbClient {
  constructor(db) {
    this.dialect = "sqlite";
    this.connectionQueue = Promise.resolve();
    this.closed = false;
    this.db = db;
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  }
  static async open(filePath) {
    const dir = path2.dirname(filePath);
    if (!fs2.existsSync(dir)) {
      fs2.mkdirSync(dir, { recursive: true });
    }
    let sqliteMod;
    try {
      sqliteMod = await import("node:sqlite");
    } catch {
      throw new Error(
        "SQLite fallback requires Node.js 22.5+ (built-in node:sqlite). Set DATABASE_URL to use PostgreSQL on Node 20."
      );
    }
    const db = new sqliteMod.DatabaseSync(filePath);
    return new _SqliteDbClient(db);
  }
  withConnectionLock(fn) {
    const prev = this.connectionQueue;
    let release;
    this.connectionQueue = new Promise((resolve) => {
      release = resolve;
    });
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }
  rawQuery(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeSqlValues(params));
  }
  rawGet(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeSqlValues(params));
    return row;
  }
  rawRun(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeSqlValues(params));
    return { changes: Number(res.changes ?? 0) };
  }
  rawExec(sql) {
    this.db.exec(sql);
  }
  async query(sql, params = []) {
    return this.withConnectionLock(() => this.rawQuery(sql, params));
  }
  async get(sql, params = []) {
    return this.withConnectionLock(() => this.rawGet(sql, params));
  }
  async run(sql, params = []) {
    return this.withConnectionLock(() => this.rawRun(sql, params));
  }
  async exec(sql) {
    return this.withConnectionLock(() => this.rawExec(sql));
  }
  async transaction(fn) {
    return this.withConnectionLock(async () => {
      let txActive = true;
      let savepointDepth = 0;
      const assertActive = () => {
        if (!txActive) {
          throw new Error("Transaction client cannot be used after the transaction has completed.");
        }
      };
      const txClient = {
        dialect: "sqlite",
        query: async (sql, params = []) => {
          assertActive();
          return this.rawQuery(sql, params);
        },
        get: async (sql, params = []) => {
          assertActive();
          return this.rawGet(sql, params);
        },
        run: async (sql, params = []) => {
          assertActive();
          return this.rawRun(sql, params);
        },
        exec: async (sql) => {
          assertActive();
          this.rawExec(sql);
        },
        transaction: async (nested) => {
          assertActive();
          savepointDepth += 1;
          const spName = `sp_${savepointDepth}`;
          this.rawExec(`SAVEPOINT ${spName}`);
          try {
            const innerResult = await nested(txClient);
            this.rawExec(`RELEASE SAVEPOINT ${spName}`);
            return innerResult;
          } catch (err) {
            try {
              this.rawExec(`ROLLBACK TO SAVEPOINT ${spName}`);
              this.rawExec(`RELEASE SAVEPOINT ${spName}`);
            } catch {
            }
            throw err;
          }
        },
        close: async () => {
        }
      };
      this.rawExec("BEGIN IMMEDIATE");
      try {
        const result = await fn(txClient);
        this.rawExec("COMMIT");
        return result;
      } catch (err) {
        try {
          this.rawExec("ROLLBACK");
        } catch {
        }
        throw err;
      } finally {
        txActive = false;
      }
    });
  }
  async close() {
    await this.withConnectionLock(() => {
      if (!this.closed) {
        this.closed = true;
        this.db.close();
      }
    });
  }
};
var PostgresDbClient = class {
  constructor(connectionString, poolOverride) {
    this.dialect = "postgres";
    const rawMax = Number(process.env["PG_POOL_MAX"] || 10);
    const poolMax = Number.isFinite(rawMax) ? Math.min(Math.max(Math.round(rawMax), 2), 30) : 10;
    this.pool = poolOverride ?? new Pool({
      connectionString,
      max: poolMax,
      idleTimeoutMillis: 3e4,
      connectionTimeoutMillis: 1e4,
      maxUses: 7500,
      ssl: process.env["PGSSL"] === "disable" ? false : process.env["NODE_ENV"] === "production" ? { rejectUnauthorized: false } : false
    });
  }
  normalizeRow(row) {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v instanceof Date ? v.toISOString() : v;
    }
    return out;
  }
  async query(sql, params = []) {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows.map((r) => this.normalizeRow(r));
  }
  async get(sql, params = []) {
    const rows = await this.query(sql, params);
    return rows[0];
  }
  async run(sql, params = []) {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return { changes: res.rowCount ?? 0 };
  }
  async exec(sql) {
    await this.pool.query(sql);
  }
  async transaction(fn) {
    const client = await this.pool.connect();
    const txClient = {
      dialect: "postgres",
      query: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows.map((r) => this.normalizeRow(r));
      },
      get: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        const first = res.rows[0];
        return first ? this.normalizeRow(first) : void 0;
      },
      run: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount ?? 0 };
      },
      exec: async (sql) => {
        await client.query(sql);
      },
      transaction: async (nested) => nested(txClient),
      close: async () => {
      }
    };
    try {
      await client.query("BEGIN");
      const result = await fn(txClient);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
  }
  async close() {
    await this.pool.end();
  }
};
var globalDb = globalThis;
async function runMigrations(db) {
  const dir = path2.resolve(
    process.cwd(),
    "migrations",
    db.dialect === "postgres" ? "postgres" : "sqlite"
  );
  if (!fs2.existsSync(dir)) return;
  const files = fs2.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  if (db.dialect === "postgres") {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`
    );
  } else {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`
    );
  }
  for (const file of files) {
    const existing = await db.get(
      "SELECT version FROM schema_migrations WHERE version = ?",
      [file]
    );
    if (existing) continue;
    const sql = fs2.readFileSync(path2.join(dir, file), "utf8");
    const needsForeignKeyOff = db.dialect === "sqlite" && sql.includes("-- @disable_foreign_keys");
    try {
      if (needsForeignKeyOff) {
        await db.exec("PRAGMA foreign_keys = OFF;");
      }
      await db.transaction(async (tx) => {
        await tx.exec(sql);
        if (needsForeignKeyOff) {
          const fkViolations = await tx.query("PRAGMA foreign_key_check;");
          if (fkViolations.length > 0) {
            throw new Error(
              `Foreign key integrity check failed after ${file}: ${JSON.stringify(fkViolations.slice(0, 5))}`
            );
          }
        }
        await tx.run("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      });
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (needsForeignKeyOff) {
        await db.exec("PRAGMA foreign_keys = ON;").catch(() => {
        });
      }
    }
  }
  const defaults = [
    ["require_approval_for_all", "true"],
    ["require_approval_for_ai", "true"],
    ["auto_fetch_newsplus", "true"],
    ["auto_draft_top_articles", "false"],
    ["default_timezone", "Africa/Kigali"],
    ["target_linkedin_profile_url", "https://www.linkedin.com/in/musonijulius/"]
  ];
  for (const [key, value] of defaults) {
    const existing = await db.get(
      "SELECT key FROM app_settings WHERE key = ?",
      [key]
    );
    if (!existing) {
      await db.run("INSERT INTO app_settings (key, value) VALUES (?, ?)", [key, value]);
    }
  }
}
var POSTGRES_FATAL_PREFIX = "[DATABASE-FATAL] PostgreSQL is configured but initialization failed. SQLite fallback is disabled to protect production data.";
function sanitizeDbErrorMessage(err, connectionString) {
  const parts = [];
  if (err instanceof Error) {
    if (err.message) parts.push(err.message);
    const code = err.code;
    if (typeof code === "string" && code && !parts.some((p) => p.includes(code))) {
      parts.push(`code=${code}`);
    }
    const aggregate = err.errors;
    if (Array.isArray(aggregate)) {
      for (const sub of aggregate) {
        if (sub instanceof Error && sub.message) parts.push(sub.message);
        else if (sub) parts.push(String(sub));
      }
    }
  } else if (err !== void 0 && err !== null) {
    parts.push(String(err));
  }
  let msg = parts.filter(Boolean).join("; ") || "Unknown database error";
  if (connectionString) {
    const trimmed = connectionString.trim();
    if (trimmed) {
      msg = msg.split(trimmed).join("[REDACTED_DATABASE_URL]");
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.password) {
        msg = msg.split(parsed.password).join("[REDACTED]");
        try {
          const decoded = decodeURIComponent(parsed.password);
          if (decoded) msg = msg.split(decoded).join("[REDACTED]");
        } catch {
        }
      }
    } catch {
    }
  }
  msg = msg.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, "$1[REDACTED]$3");
  msg = msg.replace(/(postgres(?:ql)?:\/\/)([^/\s@]+@)/gi, "$1[REDACTED]@");
  msg = msg.replace(/(password\s*=\s*)([^\s;&'"]+)/gi, "$1[REDACTED]");
  return msg;
}
async function getDb(factories) {
  if (globalDb.__newsplusDb) return globalDb.__newsplusDb;
  if (globalDb.__newsplusDbInit) return globalDb.__newsplusDbInit;
  const initPromise = (async () => {
    const pgUrl = process.env["DATABASE_URL"]?.trim();
    const runMigrate = factories?.runMigrationsFn ?? runMigrations;
    let client;
    if (pgUrl) {
      try {
        setActiveSqlitePath(void 0);
        client = factories?.createPostgresClient ? await factories.createPostgresClient(pgUrl) : new PostgresDbClient(pgUrl);
        await client.get("SELECT 1 AS ok");
        await runMigrate(client);
        globalDb.__newsplusDb = client;
        return client;
      } catch (err) {
        if (client) {
          await client.close().catch(() => {
          });
        }
        globalDb.__newsplusDb = void 0;
        globalDb.__newsplusDbInit = void 0;
        setActiveSqlitePath(void 0);
        const safeDetail = sanitizeDbErrorMessage(err, pgUrl);
        console.error(`${POSTGRES_FATAL_PREFIX} ${safeDetail}`);
        const fatalError = new Error(`${POSTGRES_FATAL_PREFIX} Cause: ${safeDetail}`, {
          cause: new Error(safeDetail)
        });
        const code = err instanceof Error ? err.code : void 0;
        if (typeof code === "string" && code) {
          fatalError.code = code;
        }
        throw fatalError;
      }
    }
    try {
      const configured = getConfiguredSqlitePath().value || "./data/newsplus_publisher.db";
      const resolvedSqlitePath = path2.resolve(process.cwd(), configured);
      client = factories?.openSqliteClient ? await factories.openSqliteClient(resolvedSqlitePath) : await SqliteDbClient.open(resolvedSqlitePath);
      setActiveSqlitePath(resolvedSqlitePath);
      await runMigrate(client);
      globalDb.__newsplusDb = client;
      return client;
    } catch (err) {
      if (client) {
        await client.close().catch(() => {
        });
      }
      globalDb.__newsplusDb = void 0;
      globalDb.__newsplusDbInit = void 0;
      setActiveSqlitePath(void 0);
      throw err;
    }
  })();
  globalDb.__newsplusDbInit = initPromise;
  return initPromise;
}
async function closeDb() {
  if (globalDb.__newsplusDb) {
    await globalDb.__newsplusDb.close();
    globalDb.__newsplusDb = void 0;
  }
  globalDb.__newsplusDbInit = void 0;
  setActiveSqlitePath(void 0);
}
var CORE_MONITORED_TABLES = [
  "news_articles",
  "posts",
  "publishing_history",
  "auto_publish_slots",
  "audit_logs",
  "sessions",
  "oauth_states",
  "social_accounts",
  "housekeeping_runs"
];
async function getDatabaseStorageStats(db) {
  const tableStats = [];
  const pgSizes = /* @__PURE__ */ new Map();
  let databaseBytes = null;
  if (db.dialect === "postgres") {
    try {
      const dbSizeRow = await db.get(
        `SELECT pg_database_size(current_database()) AS bytes`
      );
      if (dbSizeRow?.bytes !== void 0) {
        databaseBytes = Number(dbSizeRow.bytes);
      }
      const relRows = await db.query(
        `SELECT relname, pg_total_relation_size(relid) AS total_bytes
         FROM pg_catalog.pg_statio_user_tables`
      );
      for (const r of relRows) {
        pgSizes.set(String(r.relname), Number(r.total_bytes || 0));
      }
    } catch {
    }
  } else {
    try {
      const activePath = getActiveSqlitePath();
      if (activePath && fs2.existsSync(activePath)) {
        let total = fs2.statSync(activePath).size;
        const walPath = `${activePath}-wal`;
        if (fs2.existsSync(walPath)) {
          total += fs2.statSync(walPath).size;
        }
        databaseBytes = total;
      } else {
        const pc = await db.get("PRAGMA page_count");
        const ps = await db.get("PRAGMA page_size");
        if (pc?.page_count && ps?.page_size) {
          databaseBytes = Number(pc.page_count) * Number(ps.page_size);
        }
      }
    } catch {
    }
  }
  for (const table of CORE_MONITORED_TABLES) {
    try {
      const row = await db.get(`SELECT COUNT(*) AS cnt FROM ${table}`);
      tableStats.push({
        table,
        rows: Number(row?.cnt ?? 0),
        totalBytes: db.dialect === "postgres" ? pgSizes.get(table) ?? null : null
      });
    } catch {
      tableStats.push({ table, rows: 0, totalBytes: null });
    }
  }
  let activePostsCount = 0;
  let archivedPostsCount = 0;
  let activeArticlesCount = 0;
  let archivedArticlesCount = 0;
  try {
    const postBreakdown = await db.get(
      `SELECT
         SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END) AS active_cnt,
         SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived_cnt
       FROM posts`
    );
    activePostsCount = Number(postBreakdown?.active_cnt ?? 0);
    archivedPostsCount = Number(postBreakdown?.archived_cnt ?? 0);
  } catch {
  }
  try {
    const articleBreakdown = await db.get(
      `SELECT
         SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END) AS active_cnt,
         SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived_cnt
       FROM news_articles`
    );
    activeArticlesCount = Number(articleBreakdown?.active_cnt ?? 0);
    archivedArticlesCount = Number(articleBreakdown?.archived_cnt ?? 0);
  } catch {
  }
  return {
    dialect: db.dialect,
    databaseBytes,
    activePostsCount,
    archivedPostsCount,
    activeArticlesCount,
    archivedArticlesCount,
    tables: tableStats
  };
}
async function runSafeDbMaintenance(db) {
  if (db.dialect === "postgres") {
    const maintained = [];
    const tables = [
      "posts",
      "news_articles",
      "publishing_history",
      "auto_publish_slots",
      "sessions",
      "oauth_states"
    ];
    for (const table of tables) {
      try {
        await db.exec(`VACUUM (ANALYZE) ${table};`);
        maintained.push(table);
      } catch {
        try {
          await db.exec(`ANALYZE ${table};`);
          maintained.push(`${table}(analyze)`);
        } catch {
        }
      }
    }
    return {
      executed: maintained.length > 0,
      detail: maintained.length > 0 ? `PostgreSQL VACUUM (ANALYZE) completed on: ${maintained.join(", ")}` : "PostgreSQL maintenance skipped (insufficient privileges or busy lock)."
    };
  }
  try {
    await db.exec("PRAGMA wal_checkpoint(TRUNCATE); ANALYZE; PRAGMA optimize;");
    return {
      executed: true,
      detail: "SQLite WAL checkpoint, ANALYZE, and PRAGMA optimize completed."
    };
  } catch (err) {
    return {
      executed: false,
      detail: err instanceof Error ? err.message : "SQLite maintenance skipped."
    };
  }
}

// server/security.ts
import crypto2 from "node:crypto";
var MAX_RATE_BUCKETS = 2e3;
var globalSec = globalThis;
function getSessionSecret() {
  return getEffectiveSessionSecret();
}
function encryptSecret(plaintext) {
  return encryptWithKey(plaintext, getEffectiveEncryptionKeyBuffer(), "v1");
}
function decryptSecret(ciphertext) {
  return decryptWithKey(ciphertext, getEffectiveEncryptionKeyBuffer(), "v1");
}
async function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
    crypto2.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}
async function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  const derived = await new Promise((resolve, reject) => {
    crypto2.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  const expected = Buffer.from(hexHash, "hex");
  if (expected.length !== derived.length) return false;
  return crypto2.timingSafeEqual(expected, derived);
}
function hashToken(token) {
  return crypto2.createHmac("sha256", getSessionSecret()).update(token, "utf8").digest("hex");
}
function getAppUrl() {
  return getEffectiveAppUrl();
}
function getExpectedOrigin() {
  return new URL(getAppUrl()).origin;
}
function isAllowedRequestOrigin(req) {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    const secFetchSite = req.headers["sec-fetch-site"];
    return secFetchSite === "same-origin";
  }
  if (originHeader === getExpectedOrigin()) return true;
  try {
    const parsed = new URL(originHeader);
    const reqHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim() || req.headers.host;
    if (reqHost && parsed.host === reqHost) {
      return true;
    }
    if ((parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") && process.env["NODE_ENV"] !== "production") {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
function pruneRateLimitBuckets(now = Date.now()) {
  const buckets = globalSec.__rateBuckets ??= /* @__PURE__ */ new Map();
  const stats = globalSec.__rateStats ??= { expiredPruned: 0, evictions: 0 };
  for (const [k, v] of buckets.entries()) {
    if (v.resetAt <= now) {
      buckets.delete(k);
      stats.expiredPruned += 1;
    }
  }
  while (buckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === void 0) break;
    buckets.delete(oldestKey);
    stats.evictions += 1;
  }
}
function checkRateLimit(bucketKey, maxRequests, windowMs) {
  const buckets = globalSec.__rateBuckets ??= /* @__PURE__ */ new Map();
  const now = Date.now();
  const current = buckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    if (current) {
      buckets.delete(bucketKey);
    }
    if (buckets.size >= MAX_RATE_BUCKETS) {
      pruneRateLimitBuckets(now);
    }
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (current.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1e3))
    };
  }
  current.count += 1;
  buckets.delete(bucketKey);
  buckets.set(bucketKey, current);
  return { allowed: true, retryAfterSec: 0 };
}
function getRateLimiterStats() {
  const buckets = globalSec.__rateBuckets ??= /* @__PURE__ */ new Map();
  const stats = globalSec.__rateStats ??= { expiredPruned: 0, evictions: 0 };
  const now = Date.now();
  for (const [k, v] of buckets.entries()) {
    if (v.resetAt <= now) {
      buckets.delete(k);
      stats.expiredPruned += 1;
    }
  }
  return {
    activeBuckets: buckets.size,
    maxBuckets: MAX_RATE_BUCKETS,
    expiredPruned: stats.expiredPruned,
    evictions: stats.evictions
  };
}
function isPrivateOrLoopbackIp(hostname) {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "0.0.0.0" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  if (/^10\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
function validateExternalHttpUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only HTTP/HTTPS URLs are allowed");
  }
  if (isPrivateOrLoopbackIp(parsed.hostname)) {
    throw new Error("Private or loopback addresses are blocked");
  }
  return parsed;
}
function sanitizeSafeHttpUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL must be a valid http:// or https:// address.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs are permitted.");
  }
  return parsed.toString();
}
function timingSafeEqualStrings(a, b) {
  const digestA = crypto2.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto2.createHash("sha256").update(b, "utf8").digest();
  return crypto2.timingSafeEqual(digestA, digestB);
}
async function recordAuditLog(entry) {
  try {
    const db = await getDb();
    await db.run(
      `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto2.randomUUID(),
        entry.actorId ?? "",
        entry.actorEmail ?? "",
        entry.action,
        entry.resourceType ?? "",
        entry.resourceId ?? "",
        entry.details ?? "",
        entry.ipAddress ?? ""
      ]
    );
  } catch (err) {
    console.error("Failed to record audit log:", err);
  }
}

// server/oauthHelpers.ts
var STATE_TTL_MS = 10 * 60 * 1e3;
var OAUTH_STATE_COOKIE_NAME = "linkedin_oauth_nonce";
var SESSION_COOKIE_NAME = "np_publisher_session";
function getLinkedInRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}
function getPlatformRedirectUri(platform) {
  const spec = getPlatformSpec(platform);
  return `${getAppUrl()}${spec.oauthCallbackPath}`;
}
function sha256Hex(value) {
  return crypto3.createHash("sha256").update(value, "utf8").digest("hex");
}
function generatePkcePair() {
  const codeVerifier = crypto3.randomBytes(32).toString("base64url");
  const codeChallenge = crypto3.createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  return { codeVerifier, codeChallenge };
}
async function createOAuthState(userId, options = {}) {
  const db = await getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
  const state = crypto3.randomBytes(32).toString("hex");
  const nonce = crypto3.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
  const platform = options.platform ?? "linkedin";
  const codeVerifierEnc = options.codeVerifier ? encryptSecret(options.codeVerifier) : "";
  const redirectUri = options.redirectUri ?? getPlatformRedirectUri(platform);
  await db.run(
    `INSERT INTO oauth_states (
       state_hash, nonce_hash, user_id, platform, code_verifier_enc, redirect_uri, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sha256Hex(state),
      sha256Hex(nonce),
      userId,
      platform,
      codeVerifierEnc,
      redirectUri,
      expiresAt,
      nowIso
    ]
  );
  return { state, nonce };
}
async function consumeOAuthState(incomingState, cookieNonce) {
  const res = await consumePlatformOAuthState(incomingState, cookieNonce);
  if (!res.valid) return { valid: false };
  return { valid: true, userId: res.userId };
}
async function consumePlatformOAuthState(incomingState, cookieNonce, expectedPlatform) {
  if (!incomingState || !cookieNonce) return { valid: false };
  const db = await getDb();
  const stateHash = sha256Hex(incomingState);
  const nonceHash = sha256Hex(cookieNonce);
  const entry = await db.get(
    "SELECT user_id, nonce_hash, platform, code_verifier_enc, redirect_uri, expires_at FROM oauth_states WHERE state_hash = ?",
    [stateHash]
  );
  if (!entry) return { valid: false };
  if (expectedPlatform && entry.platform !== expectedPlatform) {
    return { valid: false };
  }
  const expiresMs = new Date(entry.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { valid: false };
  }
  const expectedBuf = Buffer.from(entry.nonce_hash, "utf8");
  const actualBuf = Buffer.from(nonceHash, "utf8");
  const matched = expectedBuf.length === actualBuf.length && crypto3.timingSafeEqual(expectedBuf, actualBuf);
  if (!matched) return { valid: false };
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const delRes = await db.run(
    "DELETE FROM oauth_states WHERE state_hash = ? AND nonce_hash = ? AND expires_at > ?",
    [stateHash, nonceHash, nowIso]
  );
  if (delRes.changes !== 1) return { valid: false };
  let codeVerifier = "";
  if (entry.code_verifier_enc) {
    try {
      codeVerifier = decryptSecret(entry.code_verifier_enc);
    } catch {
      return { valid: false };
    }
  }
  return {
    valid: true,
    userId: entry.user_id,
    platform: entry.platform || "linkedin",
    codeVerifier,
    redirectUri: entry.redirect_uri || ""
  };
}
function buildSignedMediaUrl(filename, ttlSec = 900) {
  const exp = Math.floor(Date.now() / 1e3) + Math.max(ttlSec, 60);
  const sig = crypto3.createHmac("sha256", getSessionSecret()).update(`${filename}:${exp}`, "utf8").digest("hex");
  return `${getAppUrl()}/api/media/public/${encodeURIComponent(filename)}?exp=${exp}&sig=${sig}`;
}
function verifySignedMediaToken(filename, expRaw, sigRaw) {
  if (!filename || !expRaw || !sigRaw) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1e3)) {
    return false;
  }
  const expectedSig = crypto3.createHmac("sha256", getSessionSecret()).update(`${filename}:${exp}`, "utf8").digest("hex");
  return timingSafeEqualStrings(sigRaw, expectedSig);
}
function renderOAuthCallbackHtml(success, errorMessage, platformLabel = "Social Account", platform) {
  const payload = success ? { type: "OAUTH_AUTH_SUCCESS", ...platform ? { platform } : {} } : {
    type: "OAUTH_AUTH_ERROR",
    error: errorMessage || `${platformLabel} authentication failed`,
    ...platform ? { platform } : {}
  };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? `${platformLabel} connected. This window will close automatically.` : `${platformLabel} connection failed: ${errorMessage || "Please close this window and try again."}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${platformLabel.replace(/</g, "&lt;")} OAuth Callback \u2014 News+ Social Publisher</title>
    <style>
      body { background:#090d16; color:#f1f5f9; font-family:system-ui,sans-serif; padding:32px; text-align:center; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText.replace(/</g, "&lt;")}</p>
  </body>
</html>`;
}

// server/linkedin.ts
var LINKEDIN_AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
var LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
var LINKEDIN_USERINFO_URL = "https://api.linkedin.com/v2/userinfo";
var LINKEDIN_POSTS_URL = "https://api.linkedin.com/rest/posts";
var LINKEDIN_IMAGES_INIT_URL = "https://api.linkedin.com/rest/images?action=initializeUpload";
var LINKEDIN_OAUTH_SCOPES = ["openid", "profile", "email", "w_member_social"];
var DEFAULT_LINKEDIN_API_VERSION = "202611";
var DOCUMENTED_LINKEDIN_API_VERSIONS = /* @__PURE__ */ new Set([
  "202512",
  "202601",
  "202602",
  "202603",
  "202604",
  "202611"
]);
function validateLinkedInApiVersion(rawVersion, referenceDate = /* @__PURE__ */ new Date()) {
  const version = rawVersion?.trim() || DEFAULT_LINKEDIN_API_VERSION;
  const match = /^(20\d{2})(0[1-9]|1[0-2])(?:\.\d{2})?$/.exec(version);
  if (!match) {
    return {
      version,
      valid: false,
      documented: false,
      note: `Invalid format "${version}". Expected YYYYMM (e.g. 202611 or 202604).`
    };
  }
  const verYear = Number(match[1]);
  const verMonth = Number(match[2]);
  const baseYm = `${match[1]}${match[2]}`;
  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  const ageMonths = (refYear - verYear) * 12 + (refMonth - verMonth);
  if (ageMonths < 0) {
    return {
      version,
      valid: false,
      documented: false,
      note: `Version ${version} is ahead of current UTC month (${refYear}${String(refMonth).padStart(2, "0")}).`
    };
  }
  if (ageMonths >= 12) {
    return {
      version,
      valid: false,
      documented: DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm),
      note: `Version ${version} is ${ageMonths} months old and past LinkedIn's 12-month support window (sunsetted).`
    };
  }
  const documented = DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm);
  return {
    version,
    valid: true,
    documented,
    note: documented ? `Active documented version ${version}` : `Active calendar version ${version} (verify release in LinkedIn API docs)`
  };
}
function getLinkedInApiVersion() {
  const check = validateLinkedInApiVersion(getEffectiveLinkedInApiVersionRaw());
  return check.valid ? check.version : DEFAULT_LINKEDIN_API_VERSION;
}
function isLinkedInConfigured() {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  return Boolean(clientId && clientSecret);
}
function buildLinkedInAuthorizeUrl(state) {
  const { clientId } = getEffectiveLinkedInCredentials();
  if (!clientId) {
    throw new Error("LINKEDIN_CLIENT_ID is not configured on the server.");
  }
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: getLinkedInRedirectUri(),
    state,
    scope: LINKEDIN_OAUTH_SCOPES.join(" ")
  });
  return `${LINKEDIN_AUTHORIZE_URL}?${params.toString()}`;
}
async function exchangeLinkedInCode(code) {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("LinkedIn client credentials are not configured.");
  }
  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: getLinkedInRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Token exchange failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184e3),
    refresh_token: data.refresh_token,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope
  };
}
async function refreshLinkedInToken(refreshToken) {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("LinkedIn client credentials are not configured.");
  }
  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Refresh failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184e3),
    refresh_token: data.refresh_token || refreshToken,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope
  };
}
async function fetchLinkedInMemberProfile(accessToken) {
  const resp = await fetch(LINKEDIN_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });
  const data = await resp.json();
  if (!resp.ok || !data.sub) {
    throw new Error(data.message || `Failed to fetch LinkedIn userinfo (${resp.status})`);
  }
  return {
    sub: data.sub,
    name: data.name || [data.given_name, data.family_name].filter(Boolean).join(" ") || "LinkedIn Member",
    email: data.email || "",
    picture: data.picture || ""
  };
}
async function uploadImageBufferToLinkedIn(accessToken, ownerUrn, imageBuffer, mimeType) {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_IMAGES_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: ownerUrn
      }
    })
  });
  const initBody = await initResp.json();
  if (!initResp.ok || !initBody.value?.uploadUrl || !initBody.value?.image) {
    throw new LinkedInApiError(
      initBody.message || `LinkedIn image initializeUpload failed (${initResp.status})`,
      initResp.status
    );
  }
  const uploadResp = await fetch(initBody.value.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": mimeType || "image/jpeg"
    },
    body: new Uint8Array(imageBuffer)
  });
  if (!uploadResp.ok) {
    const errText = await uploadResp.text().catch(() => "");
    throw new LinkedInApiError(
      `LinkedIn image binary upload failed (${uploadResp.status}): ${errText.slice(0, 200)}`,
      uploadResp.status
    );
  }
  return initBody.value.image;
}
var LinkedInApiError = class extends Error {
  constructor(message, statusCode, retryAfterSec) {
    super(message);
    this.statusCode = statusCode;
    this.isTokenExpired = statusCode === 401;
    this.isPermanent = statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 422 || statusCode === 426;
    this.isUncertain = statusCode >= 500;
    this.retryAfterSec = retryAfterSec;
  }
};
async function publishToLinkedInPostsApi(input) {
  const version = getLinkedInApiVersion();
  const ownerUrn = input.personId.startsWith("urn:li:") ? input.personId : `urn:li:person:${input.personId}`;
  let contentPayload;
  if (input.images && input.images.length > 0) {
    const uploadedUrns = [];
    for (let i = 0; i < Math.min(input.images.length, 20); i++) {
      const img = input.images[i];
      const urn = await uploadImageBufferToLinkedIn(
        input.accessToken,
        ownerUrn,
        img.buffer,
        img.mimeType
      );
      uploadedUrns.push({
        id: urn,
        altText: (img.altText || `Post attachment ${i + 1}`).slice(0, 300)
      });
    }
    if (uploadedUrns.length === 1) {
      contentPayload = {
        media: {
          id: uploadedUrns[0].id,
          altText: uploadedUrns[0].altText
        }
      };
    } else if (uploadedUrns.length >= 2) {
      contentPayload = {
        multiImage: {
          images: uploadedUrns
        }
      };
    }
  } else if (input.article && input.article.source) {
    let thumbnailUrn;
    if (input.article.thumbnailImage) {
      try {
        thumbnailUrn = await uploadImageBufferToLinkedIn(
          input.accessToken,
          ownerUrn,
          input.article.thumbnailImage.buffer,
          input.article.thumbnailImage.mimeType
        );
      } catch (err) {
        console.warn("Article thumbnail upload failed, publishing without thumbnail:", err);
      }
    }
    contentPayload = {
      article: {
        source: input.article.source,
        title: (input.article.title || "News+ Article").slice(0, 200),
        description: (input.article.description || "").slice(0, 400),
        ...thumbnailUrn ? { thumbnail: thumbnailUrn } : {}
      }
    };
  }
  const body = {
    author: ownerUrn,
    commentary: input.commentary,
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: []
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
    ...contentPayload ? { content: contentPayload } : {}
  };
  const resp = await fetch(LINKEDIN_POSTS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3e4)
  });
  if (!resp.ok) {
    const retryAfterHeader = resp.headers.get("retry-after");
    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : void 0;
    let message = `LinkedIn Posts API error (${resp.status})`;
    try {
      const errJson = await resp.json();
      if (errJson.message) message = `${errJson.message} (${resp.status})`;
    } catch {
      const txt = await resp.text().catch(() => "");
      if (txt) message = `${txt.slice(0, 220)} (${resp.status})`;
    }
    throw new LinkedInApiError(message, resp.status, Number.isFinite(retryAfterSec) ? retryAfterSec : void 0);
  }
  const restliId = resp.headers.get("x-restli-id") || resp.headers.get("x-linkedin-id") || "";
  return {
    platformPostId: restliId || `published-${Date.now()}`,
    rawStatus: resp.status
  };
}

// server/config.ts
function isValidHttpUrl(raw) {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function getEnvironmentStatus() {
  const isProd = process.env["NODE_ENV"] === "production";
  const warnings = [];
  const appUrlResolved = resolveSettingValue("APP_URL", ["MY_APP_URL"]);
  const appUrlConfigured = Boolean(appUrlResolved.value);
  const appUrlValid = !appUrlConfigured || isValidHttpUrl(appUrlResolved.value);
  const effectiveAppUrl = getEffectiveAppUrl();
  if (isProd && (!appUrlConfigured || !appUrlValid || !effectiveAppUrl.startsWith("https://"))) {
    warnings.push(
      "APP_URL should be set to your final https:// domain (e.g. https://publisher.newsplus.ink)."
    );
  }
  const { clientId: liClientId, clientSecret: liClientSecret } = getEffectiveLinkedInCredentials();
  const liIdResolved = resolveSettingValue("LINKEDIN_CLIENT_ID");
  const liSecretResolved = resolveSettingValue("LINKEDIN_CLIENT_SECRET");
  const linkedinConfigured = Boolean(liClientId && liClientSecret);
  if (!linkedinConfigured) {
    warnings.push(
      "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are required to connect LinkedIn OAuth."
    );
  }
  const liVerResolved = resolveSettingValue("LINKEDIN_API_VERSION", [], "202611");
  const liVersionCheck = validateLinkedInApiVersion(liVerResolved.value);
  const liVersion = liVersionCheck.version;
  const liVersionValid = liVersionCheck.valid;
  if (!liVersionValid) {
    warnings.push(`LINKEDIN_API_VERSION issue: ${liVersionCheck.note}`);
  } else if (!liVersionCheck.documented) {
    warnings.push(
      `LINKEDIN_API_VERSION ${liVersion} is not in the verified documented list (202512\u2013202611); verify in LinkedIn Developer docs.`
    );
  }
  const { appId: fbAppId, appSecret: fbAppSecret, graphVersion: metaGraphApiVersion } = getEffectiveMetaCredentials();
  const fbAppIdResolved = resolveSettingValue("FACEBOOK_APP_ID");
  const fbAppSecretResolved = resolveSettingValue("FACEBOOK_APP_SECRET");
  const metaVersionResolved = resolveSettingValue("META_GRAPH_API_VERSION", [], "v22.0");
  const facebookConfigured = Boolean(fbAppId && fbAppSecret);
  const instagramConfigured = facebookConfigured;
  const { clientId: googleClientId, clientSecret: googleClientSecret } = getEffectiveGoogleCredentials();
  const googleIdResolved = resolveSettingValue("GOOGLE_CLIENT_ID");
  const googleSecretResolved = resolveSettingValue("GOOGLE_CLIENT_SECRET");
  const youtubeConfigured = Boolean(googleClientId && googleClientSecret);
  const { clientKey: tiktokClientKey, clientSecret: tiktokClientSecret } = getEffectiveTikTokCredentials();
  const tiktokKeyResolved = resolveSettingValue("TIKTOK_CLIENT_KEY");
  const tiktokSecretResolved = resolveSettingValue("TIKTOK_CLIENT_SECRET");
  const tiktokConfigured = Boolean(tiktokClientKey && tiktokClientSecret);
  const youtubeAppAudited = isYouTubeAppAudited();
  const tiktokAppAudited = isTikTokAppAudited();
  const ytAuditResolved = resolveSettingValue("YOUTUBE_APP_AUDITED", [], "false");
  const ttAuditResolved = resolveSettingValue("TIKTOK_APP_AUDITED", [], "false");
  if (youtubeConfigured && !youtubeAppAudited) {
    warnings.push(
      "YouTube app is unaudited (YOUTUBE_APP_AUDITED=false): uploads are enforced as private until Google API Services Compliance Audit passes."
    );
  }
  if (tiktokConfigured && !tiktokAppAudited) {
    warnings.push(
      "TikTok app is unaudited (TIKTOK_APP_AUDITED=false): posts are enforced as SELF_ONLY until TikTok Content Posting API audit passes."
    );
  }
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  const sqliteMeta = getConfiguredSqlitePath();
  const configuredSqlitePath = path3.resolve(process.cwd(), sqliteMeta.value);
  const activeSqlitePath = getActiveSqlitePath() || configuredSqlitePath;
  const databaseDialect = dbUrl ? "postgres" : "sqlite";
  const dbUrlValid = dbUrl ? /^postgres(ql)?:\/\/.+/i.test(dbUrl) : true;
  const sqliteRestartRequired = databaseDialect === "sqlite" && Boolean(getActiveSqlitePath()) && path3.resolve(activeSqlitePath) !== path3.resolve(configuredSqlitePath);
  if (dbUrl && !dbUrlValid) {
    warnings.push("DATABASE_URL must be a valid postgres:// or postgresql:// connection URI.");
  }
  if (sqliteRestartRequired) {
    warnings.push(
      `SQLITE_PATH staged (${sqliteMeta.value}). Application restart is required before opening the new database file.`
    );
  }
  const sessionResolved = resolveSettingValue("SESSION_SECRET");
  const sessionSecret = sessionResolved.value;
  const sessionSecretValid = Boolean(sessionSecret && sessionSecret.length >= 32);
  if (isProd && !sessionSecretValid) {
    warnings.push(
      "SESSION_SECRET should be a 32+ character random secret in production so sessions survive restarts."
    );
  }
  const encKeyResolved = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
  const encKey = encKeyResolved.value;
  const encKeyValid = Boolean(encKey && isStrongEncryptionKeyFormat(encKey));
  if (isProd && !encKeyValid) {
    warnings.push(
      "TOKEN_ENCRYPTION_KEY should be a fixed 32-byte hex (64 chars) or base64 key in production so OAuth tokens remain decryptable across restarts and cron jobs."
    );
  }
  const newsplusResolved = resolveSettingValue("NEWSPLUS_API_BASE", [], "https://newsplus.ink");
  const newsplusBase = getEffectiveNewsPlusBaseUrl();
  const newsplusValid = isValidHttpUrl(newsplusBase);
  if (!newsplusValid) {
    warnings.push("NEWSPLUS_API_BASE must be a valid HTTP/HTTPS URL.");
  }
  const adminEmailResolved = resolveSettingValue("ADMIN_EMAIL", [], "reberoedu@gmail.com");
  const adminEmail = getEffectiveAdminEmail();
  const passcodeStatus = getEffectiveAdminPasscodeStatus();
  const checks = [
    {
      key: "APP_URL",
      requiredFor: "OAuth callbacks, signed media URLs & origin checks",
      configured: appUrlConfigured,
      valid: appUrlValid,
      source: appUrlResolved.source,
      note: appUrlConfigured ? appUrlValid ? `${effectiveAppUrl} (${appUrlResolved.source})` : "Invalid URL format" : `Runtime fallback (${effectiveAppUrl})`
    },
    {
      key: "LINKEDIN_CLIENT_ID",
      requiredFor: "LinkedIn OAuth 2.0 client",
      configured: Boolean(liClientId),
      valid: Boolean(liClientId),
      source: liIdResolved.source,
      note: liClientId ? `Configured (${liIdResolved.source})` : "Pending LinkedIn Developer App ID"
    },
    {
      key: "LINKEDIN_CLIENT_SECRET",
      requiredFor: "LinkedIn OAuth token exchange",
      configured: Boolean(liClientSecret),
      valid: Boolean(liClientSecret),
      source: liSecretResolved.source,
      note: liClientSecret ? `Configured & encrypted (${liSecretResolved.source})` : "Pending LinkedIn Developer App Secret"
    },
    {
      key: "LINKEDIN_API_VERSION",
      requiredFor: "Versioned /rest/posts & /rest/videos header",
      configured: true,
      valid: liVersionValid,
      source: liVerResolved.source,
      note: liVersionCheck.note
    },
    {
      key: "FACEBOOK_APP_ID",
      requiredFor: "Facebook Pages & Instagram Graph OAuth App ID",
      configured: Boolean(fbAppId),
      valid: Boolean(fbAppId),
      source: fbAppIdResolved.source,
      note: fbAppId ? `Configured (${fbAppIdResolved.source})` : "Pending Meta Developer App ID"
    },
    {
      key: "FACEBOOK_APP_SECRET",
      requiredFor: "Meta Graph OAuth token exchange",
      configured: Boolean(fbAppSecret),
      valid: Boolean(fbAppSecret),
      source: fbAppSecretResolved.source,
      note: fbAppSecret ? `Configured & encrypted (${fbAppSecretResolved.source})` : "Pending Meta Developer App Secret"
    },
    {
      key: "META_GRAPH_API_VERSION",
      requiredFor: "Meta Graph API version (Facebook & Instagram)",
      configured: true,
      valid: /^v\d+\.\d+$/.test(metaGraphApiVersion),
      source: metaVersionResolved.source,
      note: `Graph ${metaGraphApiVersion} (${metaVersionResolved.source})`
    },
    {
      key: "GOOGLE_CLIENT_ID",
      requiredFor: "YouTube Data API v3 OAuth client",
      configured: Boolean(googleClientId),
      valid: Boolean(googleClientId),
      source: googleIdResolved.source,
      note: googleClientId ? `Configured (${googleIdResolved.source})` : "Pending Google Cloud OAuth Client ID"
    },
    {
      key: "GOOGLE_CLIENT_SECRET",
      requiredFor: "YouTube Data API v3 OAuth token exchange",
      configured: Boolean(googleClientSecret),
      valid: Boolean(googleClientSecret),
      source: googleSecretResolved.source,
      note: googleClientSecret ? `Configured & encrypted (${googleSecretResolved.source})` : "Pending Google Cloud OAuth Secret"
    },
    {
      key: "YOUTUBE_APP_AUDITED",
      requiredFor: "Google API Services Compliance Audit status (unlocks public/unlisted uploads)",
      configured: true,
      valid: true,
      source: ytAuditResolved.source,
      note: youtubeAppAudited ? `Audited & verified (${ytAuditResolved.source}) \u2014 public/unlisted/private permitted` : "Unaudited (false) \u2014 uploads strictly locked to private visibility"
    },
    {
      key: "TIKTOK_CLIENT_KEY",
      requiredFor: "TikTok Login Kit & Content Posting API v2",
      configured: Boolean(tiktokClientKey),
      valid: Boolean(tiktokClientKey),
      source: tiktokKeyResolved.source,
      note: tiktokClientKey ? `Configured (${tiktokKeyResolved.source})` : "Pending TikTok Developer Client Key"
    },
    {
      key: "TIKTOK_CLIENT_SECRET",
      requiredFor: "TikTok OAuth 2.0 PKCE token exchange",
      configured: Boolean(tiktokClientSecret),
      valid: Boolean(tiktokClientSecret),
      source: tiktokSecretResolved.source,
      note: tiktokClientSecret ? `Configured & encrypted (${tiktokSecretResolved.source})` : "Pending TikTok Developer Client Secret"
    },
    {
      key: "TIKTOK_APP_AUDITED",
      requiredFor: "TikTok Content Posting API Audit status (unlocks public visibility)",
      configured: true,
      valid: true,
      source: ttAuditResolved.source,
      note: tiktokAppAudited ? `Audited & verified (${ttAuditResolved.source}) \u2014 creator_info visibility options active` : "Unaudited (false) \u2014 posts strictly locked to SELF_ONLY (private)"
    },
    {
      key: databaseDialect === "postgres" ? "DATABASE_URL" : "SQLITE_PATH",
      requiredFor: "Primary persistent datastore",
      configured: true,
      valid: dbUrlValid,
      source: databaseDialect === "postgres" ? "env" : sqliteMeta.source,
      pendingRestart: sqliteRestartRequired,
      note: databaseDialect === "postgres" ? "PostgreSQL configured" : sqliteRestartRequired ? `Restart required: staged ${sqliteMeta.value} (active: ${activeSqlitePath})` : `SQLite (${sqliteMeta.value})`
    },
    {
      key: "SESSION_SECRET",
      requiredFor: "Cookie & signed media URL HMAC signing",
      configured: Boolean(sessionSecret),
      valid: !isProd || sessionSecretValid,
      source: sessionResolved.source,
      note: sessionSecret ? sessionSecretValid ? `Configured 32+ chars (${sessionResolved.source})` : `Configured (short \u2014 recommend 32+ chars, ${sessionResolved.source})` : isProd ? "Missing in production (ephemeral fallback)" : "Dev ephemeral fallback active"
    },
    {
      key: "TOKEN_ENCRYPTION_KEY",
      requiredFor: "AES-256-GCM OAuth token encryption",
      configured: Boolean(encKey),
      valid: !isProd || encKeyValid,
      source: encKeyResolved.source,
      note: encKey ? encKeyValid ? `Configured 32-byte DEK (${encKeyResolved.source}, KEK-wrapped)` : `Configured (derived key \u2014 recommend 64-char hex, ${encKeyResolved.source})` : isProd ? "Missing in production" : "Dev ephemeral fallback active"
    },
    {
      key: "NEWSPLUS_API_BASE",
      requiredFor: "News+ article feed sync",
      configured: true,
      valid: newsplusValid,
      source: newsplusResolved.source,
      note: `${newsplusBase} (${newsplusResolved.source})`
    },
    {
      key: "ADMIN_EMAIL / ADMIN_PASSCODE",
      requiredFor: "Administrator identity & passcode",
      configured: Boolean(adminEmail),
      valid: true,
      source: passcodeStatus.source !== "unset" ? passcodeStatus.source : adminEmailResolved.source,
      note: passcodeStatus.source !== "unset" ? `${adminEmail} (${passcodeStatus.source} hashed passcode)` : `${adminEmail} (DB claim password)`
    }
  ];
  const readyForProduction = linkedinConfigured && dbUrlValid && liVersionValid && newsplusValid && !sqliteRestartRequired && (!isProd || sessionSecretValid && encKeyValid && appUrlConfigured && appUrlValid);
  return {
    readyForProduction,
    nodeVersion: process.version,
    databaseDialect,
    activeSqlitePath,
    configuredSqlitePath,
    sqliteRestartRequired,
    linkedinConfigured,
    facebookConfigured,
    instagramConfigured,
    youtubeConfigured,
    tiktokConfigured,
    youtubeAppAudited,
    tiktokAppAudited,
    appUrl: effectiveAppUrl,
    linkedinApiVersion: liVersion,
    metaGraphApiVersion,
    newsplusApiBase: newsplusBase,
    warnings,
    checks
  };
}
function logStartupConfigWarnings() {
  const report = getEnvironmentStatus();
  if (report.warnings.length > 0) {
    console.warn("[News+ Social Publisher] Configuration advisories:");
    for (const w of report.warnings) {
      console.warn(`  - ${w}`);
    }
  }
  return report;
}

// server/housekeeping.ts
import crypto9 from "node:crypto";
import os3 from "node:os";

// server/publisher.ts
import crypto6 from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path4 from "node:path";

// server/platforms/types.ts
var PlatformApiError = class extends Error {
  constructor(platform, message, statusCode, options = {}) {
    super(message);
    this.platform = platform;
    this.statusCode = statusCode;
    this.isTokenExpired = options.isTokenExpired ?? statusCode === 401;
    this.isPermanent = options.isPermanent ?? (statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 422 || statusCode === 426);
    this.isUncertain = options.isUncertain ?? statusCode >= 500;
    this.retryAfterSec = options.retryAfterSec;
  }
};

// server/platforms/facebook.ts
var FACEBOOK_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts"
];
function classifyMetaError(status, body, fallback) {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  const isTokenExpired = status === 401 || code === 190;
  return new PlatformApiError("facebook", msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
async function exchangeMetaCodeForLongLivedUserToken(code, redirectUri) {
  const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
  if (!appId || !appSecret) {
    throw new Error("FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are not configured.");
  }
  const shortUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  shortUrl.searchParams.set("client_id", appId);
  shortUrl.searchParams.set("client_secret", appSecret);
  shortUrl.searchParams.set("redirect_uri", redirectUri);
  shortUrl.searchParams.set("code", code);
  const shortResp = await fetch(shortUrl.toString(), { signal: AbortSignal.timeout(15e3) });
  const shortData = await shortResp.json();
  if (!shortResp.ok || !shortData.access_token) {
    throw classifyMetaError(
      shortResp.status,
      shortData,
      `Facebook token exchange failed (${shortResp.status})`
    );
  }
  const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", appId);
  longUrl.searchParams.set("client_secret", appSecret);
  longUrl.searchParams.set("fb_exchange_token", shortData.access_token);
  const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15e3) });
  if (!longResp.ok) {
    return shortData.access_token;
  }
  const longData = await longResp.json();
  return longData.access_token || shortData.access_token;
}
var facebookAdapter = {
  platform: "facebook",
  isConfigured() {
    const { appId, appSecret } = getEffectiveMetaCredentials();
    return Boolean(appId && appSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { appId, graphVersion } = getEffectiveMetaCredentials();
    if (!appId) {
      throw new Error("FACEBOOK_APP_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getPlatformRedirectUri("facebook"),
      state,
      scope: FACEBOOK_OAUTH_SCOPES.join(","),
      response_type: "code"
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const resolvedRedirect = redirectUri || getPlatformRedirectUri("facebook");
    const userAccessToken = await exchangeMetaCodeForLongLivedUserToken(code, resolvedRedirect);
    const pagesUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    pagesUrl.searchParams.set(
      "fields",
      "id,name,category,link,picture{url},access_token"
    );
    pagesUrl.searchParams.set("limit", "100");
    pagesUrl.searchParams.set("access_token", userAccessToken);
    const allRawPages = [];
    let nextUrl = pagesUrl.toString();
    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15e3) });
      const pagesBody = await pagesResp.json();
      if (!pagesResp.ok) {
        throw classifyMetaError(
          pagesResp.status,
          pagesBody,
          `Failed to fetch managed Facebook Pages (${pagesResp.status})`
        );
      }
      if (Array.isArray(pagesBody.data)) {
        allRawPages.push(...pagesBody.data);
      }
      nextUrl = pagesBody.paging?.next;
    }
    const pages = allRawPages.filter((p) => p.id && p.access_token);
    if (pages.length === 0) {
      throw new Error(
        "No managed Facebook Pages found on this Meta account. Ensure you administer a Facebook Page and granted pages_show_list + pages_manage_posts."
      );
    }
    return pages.map(
      (page) => ({
        platform: "facebook",
        accountType: "page",
        platformAccountId: page.id,
        profileUrl: page.link || `https://www.facebook.com/${page.id}`,
        displayName: page.name || `Facebook Page ${page.id}`,
        email: "",
        avatarUrl: page.picture?.data?.url || "",
        accessToken: page.access_token,
        refreshToken: "",
        // Long-lived Page access tokens retrieved with a long-lived user token do not expire unless revoked
        expiresInSec: null,
        scopes: FACEBOOK_OAUTH_SCOPES.join(" "),
        metadata: {
          pageId: page.id,
          category: page.category || "",
          graphVersion
        }
      })
    );
  },
  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata["graphVersion"] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set("fields", "id,name,link");
    url.searchParams.set("access_token", accessToken);
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12e3) });
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyMetaError(
        resp.status,
        body,
        `Facebook Page probe failed (${resp.status})`
      );
    }
    return {
      reachable: true,
      displayName: body.name || platformAccountId,
      accountIdentifier: body.id,
      message: `Verified Meta Page token for ${body.name || body.id} (Graph ${ver}).`,
      details: {
        pageId: body.id,
        pageName: body.name || "",
        graphVersion: ver
      }
    };
  },
  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const pageId = String(input.account.metadata["pageId"] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === "video" && m.buffer);
    const images = input.media.filter((m) => m.kind === "image");
    const postType = input.platformConfig.facebookPostType;
    if (postType === "video" && videos.length === 0) {
      throw new PlatformApiError(
        "facebook",
        "Facebook video post mode requires a video file attachment.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    if (postType === "photo" && images.length === 0) {
      throw new PlatformApiError(
        "facebook",
        "Facebook photo post mode requires at least one image attachment.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    for (const img of images) {
      if (!img.buffer) {
        const pullUrl = img.publicFetchUrl || img.url;
        try {
          validateExternalHttpUrl(pullUrl);
        } catch (err) {
          throw new PlatformApiError(
            "facebook",
            `Facebook remote photo URL must be publicly reachable (${err instanceof Error ? err.message : "invalid URL"}).`,
            400,
            { isPermanent: true, isUncertain: false }
          );
        }
      }
    }
    if (videos.length > 0 && videos[0]?.buffer) {
      const form = new FormData();
      form.append("access_token", input.accessToken);
      form.append("description", input.formattedText);
      if (input.title) form.append("title", input.title.slice(0, 255));
      form.append(
        "source",
        new Blob([new Uint8Array(videos[0].buffer)], {
          type: videos[0].mimeType || "video/mp4"
        }),
        videos[0].fileName || "video.mp4"
      );
      const resp2 = await fetch(
        `https://graph-video.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/videos`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(12e4)
        }
      );
      const body2 = await resp2.json();
      if (!resp2.ok || !body2.id) {
        throw classifyMetaError(resp2.status, body2, `Facebook video upload failed (${resp2.status})`);
      }
      return {
        platformPostId: body2.id,
        platformUrl: `https://www.facebook.com/${pageId}/videos/${body2.id}`
      };
    }
    if (images.length === 1) {
      const img = images[0];
      let resp2;
      if (img.buffer) {
        const form = new FormData();
        form.append("access_token", input.accessToken);
        form.append("caption", input.formattedText);
        form.append("published", "true");
        form.append(
          "source",
          new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || "image/jpeg" }),
          img.fileName || "image.jpg"
        );
        resp2 = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
        );
      } else {
        const form = new URLSearchParams({
          access_token: input.accessToken,
          caption: input.formattedText,
          url: img.publicFetchUrl || img.url,
          published: "true"
        });
        resp2 = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
        );
      }
      const body2 = await resp2.json();
      if (!resp2.ok || !body2.post_id && !body2.id) {
        throw classifyMetaError(resp2.status, body2, `Facebook photo publish failed (${resp2.status})`);
      }
      const postId = body2.post_id || body2.id;
      return {
        platformPostId: postId,
        platformUrl: `https://www.facebook.com/${postId.replace("_", "/posts/")}`
      };
    }
    if (images.length > 1) {
      const attachedMedia = [];
      for (const img of images.slice(0, 10)) {
        let upResp;
        if (img.buffer) {
          const form = new FormData();
          form.append("access_token", input.accessToken);
          form.append("published", "false");
          form.append(
            "source",
            new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || "image/jpeg" }),
            img.fileName || "image.jpg"
          );
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            { method: "POST", body: form, signal: AbortSignal.timeout(45e3) }
          );
        } else {
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            {
              method: "POST",
              body: new URLSearchParams({
                access_token: input.accessToken,
                published: "false",
                url: img.publicFetchUrl || img.url
              }),
              signal: AbortSignal.timeout(45e3)
            }
          );
        }
        const upBody = await upResp.json();
        if (!upResp.ok || !upBody.id) {
          throw classifyMetaError(
            upResp.status,
            upBody,
            `Facebook multi-photo upload failed (${upResp.status})`
          );
        }
        attachedMedia.push({ media_fbid: upBody.id });
      }
      const feedParams = new URLSearchParams({
        access_token: input.accessToken,
        message: input.formattedText
      });
      attachedMedia.forEach((m, idx) => {
        feedParams.set(`attached_media[${idx}]`, JSON.stringify(m));
      });
      const feedResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
        { method: "POST", body: feedParams, signal: AbortSignal.timeout(3e4) }
      );
      const feedBody = await feedResp.json();
      if (!feedResp.ok || !feedBody.id) {
        throw classifyMetaError(feedResp.status, feedBody, `Facebook feed publish failed (${feedResp.status})`);
      }
      return {
        platformPostId: feedBody.id,
        platformUrl: `https://www.facebook.com/${feedBody.id.replace("_", "/posts/")}`
      };
    }
    const params = new URLSearchParams({
      access_token: input.accessToken,
      message: input.formattedText
    });
    if (input.articleUrl && input.platformConfig.facebookPostType !== "text") {
      params.set("link", input.articleUrl);
    }
    const resp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
      { method: "POST", body: params, signal: AbortSignal.timeout(3e4) }
    );
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyMetaError(resp.status, body, `Facebook feed publish failed (${resp.status})`);
    }
    return {
      platformPostId: body.id,
      platformUrl: `https://www.facebook.com/${body.id.replace("_", "/posts/")}`
    };
  }
};

// server/platforms/instagram.ts
var INSTAGRAM_OAUTH_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement"
];
function classifyInstagramError(status, body, fallback) {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  return new PlatformApiError("instagram", msg, status, {
    isTokenExpired: status === 401 || code === 190,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
function assertInstagramJpeg(img) {
  const mime = (img.mimeType || "").toLowerCase();
  const target = (img.fileName || img.url || "").toLowerCase();
  if (mime && mime !== "image/jpeg" && mime !== "image/jpg") {
    throw new PlatformApiError(
      "instagram",
      `Instagram Content Publishing API only supports JPEG images (received "${img.mimeType}"). Convert the image to .jpg/.jpeg before publishing.`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
  if (!mime && /\.(png|gif|webp|bmp|svg)(?:$|\?)/i.test(target)) {
    throw new PlatformApiError(
      "instagram",
      "Instagram Content Publishing API only supports JPEG (.jpg/.jpeg) image URLs.",
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
}
function assertPublicHttpsMediaUrl(url, label) {
  let parsed;
  try {
    parsed = validateExternalHttpUrl(url);
  } catch (err) {
    throw new PlatformApiError(
      "instagram",
      `Instagram ${label} must be hosted on a publicly reachable HTTPS APP_URL (rejected "${url}": ${err instanceof Error ? err.message : "invalid URL"}).`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
  if (parsed.protocol !== "https:") {
    throw new PlatformApiError(
      "instagram",
      `Instagram ${label} requires an https:// URL (got ${parsed.protocol}). Configure a public HTTPS APP_URL.`,
      400,
      { isPermanent: true, isUncertain: false }
    );
  }
}
async function pollInstagramContainerStatus(graphVersion, containerId, accessToken) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const statusUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(containerId)}`);
    statusUrl.searchParams.set("fields", "status_code,status");
    statusUrl.searchParams.set("access_token", accessToken);
    const resp = await fetch(statusUrl.toString(), { signal: AbortSignal.timeout(12e3) });
    if (!resp.ok) break;
    const data = await resp.json();
    if (data.status_code === "FINISHED" || data.status_code === "PUBLISHED") {
      return;
    }
    if (data.status_code === "ERROR" || data.status_code === "EXPIRED") {
      throw new PlatformApiError(
        "instagram",
        `Instagram media container processing failed (${data.status || data.status_code})`,
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
var instagramAdapter = {
  platform: "instagram",
  isConfigured() {
    const { appId, appSecret } = getEffectiveMetaCredentials();
    return Boolean(appId && appSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { appId, graphVersion } = getEffectiveMetaCredentials();
    if (!appId) {
      throw new Error("FACEBOOK_APP_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getPlatformRedirectUri("instagram"),
      state,
      scope: INSTAGRAM_OAUTH_SCOPES.join(","),
      response_type: "code"
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
    if (!appId || !appSecret) {
      throw new Error("FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are required for Instagram Graph API.");
    }
    const tokenUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", redirectUri || getPlatformRedirectUri("instagram"));
    tokenUrl.searchParams.set("code", code);
    const tokenResp = await fetch(tokenUrl.toString(), { signal: AbortSignal.timeout(15e3) });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw classifyInstagramError(
        tokenResp.status,
        tokenData,
        `Instagram OAuth exchange failed (${tokenResp.status})`
      );
    }
    const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    longUrl.searchParams.set("grant_type", "fb_exchange_token");
    longUrl.searchParams.set("client_id", appId);
    longUrl.searchParams.set("client_secret", appSecret);
    longUrl.searchParams.set("fb_exchange_token", tokenData.access_token);
    const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15e3) }).catch(() => null);
    const longUserToken = longResp && longResp.ok ? (await longResp.json()).access_token || tokenData.access_token : tokenData.access_token;
    const accountsUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    accountsUrl.searchParams.set(
      "fields",
      "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}"
    );
    accountsUrl.searchParams.set("limit", "100");
    accountsUrl.searchParams.set("access_token", longUserToken);
    const found = [];
    const seenIgIds = /* @__PURE__ */ new Set();
    let nextUrl = accountsUrl.toString();
    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15e3) });
      const pagesData = await pagesResp.json();
      if (!pagesResp.ok) {
        throw classifyInstagramError(
          pagesResp.status,
          pagesData,
          `Failed to query Instagram Professional accounts (${pagesResp.status})`
        );
      }
      for (const page of pagesData.data || []) {
        const ig = page.instagram_business_account;
        if (!ig?.id || !page.access_token || seenIgIds.has(ig.id)) continue;
        seenIgIds.add(ig.id);
        found.push({
          platform: "instagram",
          accountType: "business",
          platformAccountId: ig.id,
          profileUrl: ig.username ? `https://www.instagram.com/${ig.username}/` : "https://www.instagram.com/",
          displayName: ig.name || (ig.username ? `@${ig.username}` : `Instagram ${ig.id}`),
          email: "",
          avatarUrl: ig.profile_picture_url || "",
          accessToken: page.access_token,
          refreshToken: "",
          expiresInSec: null,
          scopes: INSTAGRAM_OAUTH_SCOPES.join(" "),
          metadata: {
            igUserId: ig.id,
            username: ig.username || "",
            linkedPageId: page.id,
            linkedPageName: page.name || "",
            accountCategory: "professional",
            graphVersion
          }
        });
      }
      nextUrl = pagesData.paging?.next;
    }
    if (found.length === 0) {
      throw new Error(
        "No Instagram Business/Creator Professional account linked to a managed Facebook Page was found. Convert your Instagram account to Professional and link it to your Facebook Page."
      );
    }
    return found;
  },
  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata["graphVersion"] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set("fields", "id,username,name");
    url.searchParams.set("access_token", accessToken);
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12e3) });
    const body = await resp.json();
    if (!resp.ok || !body.id) {
      throw classifyInstagramError(resp.status, body, `Instagram Graph probe failed (${resp.status})`);
    }
    return {
      reachable: true,
      displayName: body.name || body.username || body.id,
      accountIdentifier: body.username || body.id,
      message: `Verified Instagram Professional account @${body.username || body.id} (Graph ${ver}).`,
      details: {
        igUserId: body.id,
        username: body.username || "",
        graphVersion: ver
      }
    };
  },
  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const igUserId = String(input.account.metadata["igUserId"] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === "video");
    const images = input.media.filter((m) => m.kind === "image");
    if (videos.length === 0 && images.length === 0) {
      throw new PlatformApiError(
        "instagram",
        "Instagram Graph API requires at least one image or Reels video.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    let creationId = "";
    if (videos.length > 0 && videos[0]) {
      const video = videos[0];
      const initParams = new URLSearchParams({
        access_token: input.accessToken,
        media_type: "REELS",
        caption: input.formattedText,
        share_to_feed: String(input.platformConfig.instagramShareToFeed ?? true)
      });
      if (video.buffer) {
        initParams.set("upload_type", "resumable");
      } else {
        const videoUrl = video.publicFetchUrl || video.url;
        assertPublicHttpsMediaUrl(videoUrl, "video_url");
        initParams.set("video_url", videoUrl);
      }
      const initResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        { method: "POST", body: initParams, signal: AbortSignal.timeout(3e4) }
      );
      const initBody = await initResp.json();
      if (!initResp.ok || !initBody.id) {
        throw classifyInstagramError(
          initResp.status,
          initBody,
          `Instagram Reels container creation failed (${initResp.status})`
        );
      }
      creationId = initBody.id;
      if (video.buffer) {
        const uploadTarget = initBody.uri || `https://rupload.facebook.com/ig-api-upload/${graphVersion}/${creationId}`;
        const upResp = await fetch(uploadTarget, {
          method: "POST",
          headers: {
            Authorization: `OAuth ${input.accessToken}`,
            offset: "0",
            file_size: String(video.buffer.byteLength),
            "Content-Type": "application/octet-stream"
          },
          body: new Uint8Array(video.buffer),
          signal: AbortSignal.timeout(12e4)
        });
        if (!upResp.ok) {
          throw new PlatformApiError(
            "instagram",
            `Instagram resumable video upload failed (${upResp.status})`,
            upResp.status
          );
        }
      }
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else if (images.length === 1) {
      assertInstagramJpeg(images[0]);
      const imgUrl = images[0].publicFetchUrl || images[0].url;
      assertPublicHttpsMediaUrl(imgUrl, "image_url");
      const containerResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: "POST",
          body: new URLSearchParams({
            access_token: input.accessToken,
            image_url: imgUrl,
            caption: input.formattedText
          }),
          signal: AbortSignal.timeout(3e4)
        }
      );
      const containerBody = await containerResp.json();
      if (!containerResp.ok || !containerBody.id) {
        throw classifyInstagramError(
          containerResp.status,
          containerBody,
          `Instagram image container creation failed (${containerResp.status})`
        );
      }
      creationId = containerBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else {
      const selectedImages = images.slice(0, 10);
      for (const img of selectedImages) {
        assertInstagramJpeg(img);
        assertPublicHttpsMediaUrl(img.publicFetchUrl || img.url, "carousel image_url");
      }
      const childIds = [];
      for (const img of selectedImages) {
        const childResp = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
          {
            method: "POST",
            body: new URLSearchParams({
              access_token: input.accessToken,
              image_url: img.publicFetchUrl || img.url,
              is_carousel_item: "true"
            }),
            signal: AbortSignal.timeout(3e4)
          }
        );
        const childBody = await childResp.json();
        if (!childResp.ok || !childBody.id) {
          throw classifyInstagramError(
            childResp.status,
            childBody,
            `Instagram carousel item creation failed (${childResp.status})`
          );
        }
        childIds.push(childBody.id);
      }
      const carouselResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: "POST",
          body: new URLSearchParams({
            access_token: input.accessToken,
            media_type: "CAROUSEL",
            children: childIds.join(","),
            caption: input.formattedText
          }),
          signal: AbortSignal.timeout(3e4)
        }
      );
      const carouselBody = await carouselResp.json();
      if (!carouselResp.ok || !carouselBody.id) {
        throw classifyInstagramError(
          carouselResp.status,
          carouselBody,
          `Instagram carousel container creation failed (${carouselResp.status})`
        );
      }
      creationId = carouselBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    }
    const publishResp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: input.accessToken,
          creation_id: creationId
        }),
        signal: AbortSignal.timeout(3e4)
      }
    );
    const publishBody = await publishResp.json();
    if (!publishResp.ok || !publishBody.id) {
      throw classifyInstagramError(
        publishResp.status,
        publishBody,
        `Instagram media_publish failed (${publishResp.status})`
      );
    }
    const username = String(input.account.metadata["username"] || "");
    let platformUrl = username ? `https://www.instagram.com/${username}/` : "https://www.instagram.com/";
    try {
      const linkUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(publishBody.id)}`);
      linkUrl.searchParams.set("fields", "permalink");
      linkUrl.searchParams.set("access_token", input.accessToken);
      const linkResp = await fetch(linkUrl.toString(), { signal: AbortSignal.timeout(8e3) });
      if (linkResp.ok) {
        const linkData = await linkResp.json();
        if (linkData.permalink) platformUrl = linkData.permalink;
      }
    } catch {
    }
    return {
      platformPostId: publishBody.id,
      platformUrl
    };
  }
};

// server/platforms/linkedin.ts
var LINKEDIN_VIDEOS_INIT_URL = "https://api.linkedin.com/rest/videos?action=initializeUpload";
var LINKEDIN_POSTS_URL2 = "https://api.linkedin.com/rest/posts";
async function uploadVideoToLinkedIn(accessToken, ownerUrn, videoBuffer, mimeType) {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_VIDEOS_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: ownerUrn,
        fileSizeBytes: videoBuffer.byteLength,
        uploadCaptions: false,
        uploadThumbnail: false
      }
    })
  });
  const initBody = await initResp.json();
  if (!initResp.ok || !initBody.value?.video || !Array.isArray(initBody.value.uploadInstructions) || initBody.value.uploadInstructions.length === 0) {
    throw new PlatformApiError(
      "linkedin",
      initBody.message || `LinkedIn video initializeUpload failed (${initResp.status})`,
      initResp.status
    );
  }
  const uploadedPartIds = [];
  for (const part of initBody.value.uploadInstructions) {
    const chunk = videoBuffer.subarray(part.firstByte, part.lastByte + 1);
    const putResp = await fetch(part.uploadUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": mimeType || "video/mp4"
      },
      body: new Uint8Array(chunk)
    });
    if (!putResp.ok) {
      throw new PlatformApiError(
        "linkedin",
        `LinkedIn video chunk upload failed (${putResp.status})`,
        putResp.status
      );
    }
    const etag = putResp.headers.get("etag");
    if (etag) uploadedPartIds.push(etag);
  }
  const finResp = await fetch("https://api.linkedin.com/rest/videos?action=finalizeUpload", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: initBody.value.video,
        uploadToken: "",
        uploadedPartIds
      }
    })
  });
  if (!finResp.ok) {
    throw new PlatformApiError(
      "linkedin",
      `LinkedIn video finalizeUpload failed (${finResp.status})`,
      finResp.status
    );
  }
  return initBody.value.video;
}
var linkedinAdapter = {
  platform: "linkedin",
  isConfigured() {
    return isLinkedInConfigured();
  },
  buildAuthorizeUrl({ state }) {
    return buildLinkedInAuthorizeUrl(state);
  },
  async exchangeAuthorizationCode({ code }) {
    const token = await exchangeLinkedInCode(code);
    const profile = await fetchLinkedInMemberProfile(token.access_token);
    return [
      {
        platform: "linkedin",
        accountType: "personal",
        platformAccountId: profile.sub,
        profileUrl: "",
        displayName: profile.name,
        email: profile.email,
        avatarUrl: profile.picture,
        accessToken: token.access_token,
        refreshToken: token.refresh_token || "",
        expiresInSec: token.expires_in,
        scopes: token.scope || LINKEDIN_OAUTH_SCOPES.join(" "),
        metadata: { sub: profile.sub }
      }
    ];
  },
  async refreshAccessToken(refreshToken) {
    const refreshed = await refreshLinkedInToken(refreshToken);
    return {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token,
      expiresInSec: refreshed.expires_in
    };
  },
  async testConnection({ accessToken }) {
    const profile = await fetchLinkedInMemberProfile(accessToken);
    return {
      reachable: true,
      displayName: profile.name,
      accountIdentifier: profile.sub,
      message: `Verified member token for ${profile.name} (${profile.sub}) via /v2/userinfo.`,
      details: {
        apiVersion: getLinkedInApiVersion(),
        memberName: profile.name,
        memberSub: profile.sub
      }
    };
  },
  async publish(input) {
    const videos = input.media.filter((m) => m.kind === "video" && m.buffer);
    const requestedImages = input.media.filter((m) => m.kind === "image");
    const images = requestedImages.filter((m) => Boolean(m.buffer)).map((m) => ({
      buffer: m.buffer,
      mimeType: m.mimeType || "image/jpeg",
      altText: m.altText || input.title || "LinkedIn image attachment"
    }));
    const articleImage = input.articleThumbnail ? [{
      buffer: input.articleThumbnail.buffer,
      mimeType: input.articleThumbnail.mimeType || "image/jpeg",
      altText: input.articleTitle || input.title || "News+ article image"
    }] : [];
    const publishImages = images.length > 0 ? images : articleImage;
    if (requestedImages.length > 0 && images.length === 0 && videos.length === 0 && !input.articleUrl) {
      throw new PlatformApiError(
        "linkedin",
        "Attached LinkedIn image media could not be loaded for upload. Re-upload the image or verify its HTTPS URL.",
        400,
        { isPermanent: true }
      );
    }
    try {
      if (videos.length > 0 && videos[0]?.buffer) {
        const version = getLinkedInApiVersion();
        const ownerUrn = input.account.platformAccountId.startsWith("urn:li:") ? input.account.platformAccountId : `urn:li:person:${input.account.platformAccountId}`;
        const videoUrn = await uploadVideoToLinkedIn(
          input.accessToken,
          ownerUrn,
          videos[0].buffer,
          videos[0].mimeType || "video/mp4"
        );
        const resp = await fetch(LINKEDIN_POSTS_URL2, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${input.accessToken}`,
            "LinkedIn-Version": version,
            "X-Restli-Protocol-Version": "2.0.0",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            author: ownerUrn,
            commentary: input.formattedText,
            visibility: "PUBLIC",
            distribution: {
              feedDistribution: "MAIN_FEED",
              targetEntities: [],
              thirdPartyDistributionChannels: []
            },
            content: {
              media: {
                title: (input.title || "News+ Video").slice(0, 200),
                id: videoUrn
              }
            },
            lifecycleState: "PUBLISHED",
            isReshareDisabledByAuthor: false
          }),
          signal: AbortSignal.timeout(3e4)
        });
        if (!resp.ok) {
          throw new LinkedInApiError(`LinkedIn video post failed (${resp.status})`, resp.status);
        }
        const postId = resp.headers.get("x-restli-id") || resp.headers.get("x-linkedin-id") || `published-${Date.now()}`;
        return { platformPostId: postId };
      }
      let result;
      try {
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          images: publishImages.length > 0 ? publishImages : void 0,
          article: publishImages.length === 0 && input.articleUrl ? {
            source: input.articleUrl,
            title: input.articleTitle || input.title || "News+ Story",
            description: input.articleSummary || "",
            thumbnailImage: input.articleThumbnail
          } : void 0
        });
      } catch (publishErr) {
        const usingAutoArticleImage = images.length === 0 && requestedImages.length === 0 && articleImage.length > 0;
        const isAuthErr = publishErr instanceof LinkedInApiError && (publishErr.isTokenExpired || publishErr.statusCode === 401 || publishErr.statusCode === 403);
        if (!usingAutoArticleImage || isAuthErr) {
          throw publishErr;
        }
        console.warn(
          "[LinkedIn] Featured article image upload failed, falling back to article link card:",
          publishErr instanceof Error ? publishErr.message : String(publishErr)
        );
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          article: input.articleUrl ? {
            source: input.articleUrl,
            title: input.articleTitle || input.title || "News+ Story",
            description: input.articleSummary || ""
          } : void 0
        });
      }
      return {
        platformPostId: result.platformPostId
      };
    } catch (err) {
      if (err instanceof PlatformApiError) throw err;
      if (err instanceof LinkedInApiError) {
        throw new PlatformApiError("linkedin", err.message, err.statusCode, {
          isTokenExpired: err.isTokenExpired,
          isPermanent: err.isPermanent,
          isUncertain: err.isUncertain,
          retryAfterSec: err.retryAfterSec
        });
      }
      throw err;
    }
  }
};

// server/platforms/tiktok.ts
var TIKTOK_OAUTH_SCOPES = ["user.info.basic", "video.upload", "video.publish"];
var TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
var TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
var TIKTOK_USERINFO_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username";
var TIKTOK_CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/";
var TIKTOK_VIDEO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/";
var TIKTOK_INBOX_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
var TIKTOK_PHOTO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/content/init/";
var TIKTOK_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";
function classifyTikTokError(status, errObj, fallback) {
  const code = errObj?.code || "";
  const msg = errObj?.message ? `${errObj.message} (${code || status})` : fallback;
  const isTokenExpired = status === 401 || code === "access_token_invalid" || code === "invalid_token";
  return new PlatformApiError("tiktok", msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500
  });
}
async function pollTikTokPublishStatus(accessToken, publishId) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const resp = await fetch(TIKTOK_STATUS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify({ publish_id: publishId }),
      signal: AbortSignal.timeout(12e3)
    });
    if (!resp.ok) break;
    const body = await resp.json();
    const st = body.data?.status;
    if (st === "PUBLISH_COMPLETE" || st === "SEND_TO_USER_INBOX") {
      const publicId = body.data?.publicaly_available_post_id?.[0];
      return { status: st, publicPostId: publicId ? String(publicId) : void 0 };
    }
    if (st === "FAILED") {
      throw new PlatformApiError(
        "tiktok",
        `TikTok publish failed: ${body.data?.fail_reason || "unknown reason"}`,
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { status: "PROCESSING_SUBMITTED" };
}
var tiktokAdapter = {
  platform: "tiktok",
  isConfigured() {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    return Boolean(clientKey && clientSecret);
  },
  buildAuthorizeUrl({ state, codeChallenge }) {
    const { clientKey } = getEffectiveTikTokCredentials();
    if (!clientKey) {
      throw new Error("TIKTOK_CLIENT_KEY is not configured on the server.");
    }
    if (!codeChallenge) {
      throw new Error("PKCE code_challenge is required for TikTok Login Kit v2.");
    }
    const params = new URLSearchParams({
      client_key: clientKey,
      response_type: "code",
      scope: TIKTOK_OAUTH_SCOPES.join(","),
      redirect_uri: getPlatformRedirectUri("tiktok"),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256"
    });
    return `${TIKTOK_AUTHORIZE_URL}?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, codeVerifier, redirectUri }) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error("TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.");
    }
    const bodyParams = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri || getPlatformRedirectUri("tiktok")
    });
    if (codeVerifier) {
      bodyParams.set("code_verifier", codeVerifier);
    }
    const tokenResp = await fetch(TIKTOK_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: bodyParams,
      signal: AbortSignal.timeout(15e3)
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        "tiktok",
        tokenData.error_description || tokenData.error || `TikTok token exchange failed (${tokenResp.status})`,
        tokenResp.status
      );
    }
    const userResp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(15e3)
    });
    const userBody = await userResp.json();
    if (!userResp.ok || userBody.error?.code && userBody.error.code !== "ok") {
      throw classifyTikTokError(
        userResp.status,
        userBody.error,
        `TikTok user info query failed (${userResp.status})`
      );
    }
    const user = userBody.data?.user;
    const openId = user?.open_id || tokenData.open_id || "";
    if (!openId) {
      throw new PlatformApiError(
        "tiktok",
        userBody.error?.message || "TikTok user info missing open_id",
        userResp.status || 400
      );
    }
    const item = {
      platform: "tiktok",
      accountType: "creator",
      platformAccountId: openId,
      profileUrl: user?.username ? `https://www.tiktok.com/@${user.username}` : "https://www.tiktok.com/",
      displayName: user?.display_name || (user?.username ? `@${user.username}` : `TikTok ${openId}`),
      email: "",
      avatarUrl: user?.avatar_url || "",
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || "",
      expiresInSec: Number(tokenData.expires_in ?? 86400),
      scopes: tokenData.scope || TIKTOK_OAUTH_SCOPES.join(","),
      metadata: {
        openId,
        username: user?.username || ""
      }
    };
    return [item];
  },
  async refreshAccessToken(refreshToken) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error("TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.");
    }
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        "tiktok",
        data.error_description || data.error || `TikTok token refresh failed (${resp.status})`,
        resp.status
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresInSec: Number(data.expires_in ?? 86400)
    };
  },
  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(12e3)
    });
    const body = await resp.json();
    if (!resp.ok || body.error?.code && body.error.code !== "ok") {
      throw classifyTikTokError(resp.status, body.error, `TikTok user probe failed (${resp.status})`);
    }
    const u = body.data?.user;
    return {
      reachable: true,
      displayName: u?.display_name || platformAccountId,
      accountIdentifier: u?.username || u?.open_id || platformAccountId,
      message: `Verified TikTok creator token for ${u?.display_name || platformAccountId}.`,
      details: {
        openId: u?.open_id || platformAccountId,
        username: u?.username || ""
      }
    };
  },
  async publish(input) {
    const video = input.media.find((m) => m.kind === "video" && m.buffer);
    const images = input.media.filter((m) => m.kind === "image");
    if (!video && images.length === 0) {
      throw new PlatformApiError(
        "tiktok",
        "TikTok Content Posting API v2 requires a video upload or photo carousel.",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    const creatorResp = await fetch(TIKTOK_CREATOR_INFO_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: "{}",
      signal: AbortSignal.timeout(12e3)
    });
    const creatorBody = await creatorResp.json().catch(() => ({}));
    if (!creatorResp.ok || creatorBody.error?.code && creatorBody.error.code !== "ok") {
      throw classifyTikTokError(
        creatorResp.status,
        creatorBody.error,
        `TikTok creator_info query failed (${creatorResp.status})`
      );
    }
    const allowedPrivacy = creatorBody.data?.privacy_level_options || ["SELF_ONLY"];
    const requestedPrivacy = input.platformConfig.tiktokPrivacyLevel || "SELF_ONLY";
    const postMode = input.platformConfig.tiktokPostMode || "DIRECT_POST";
    if (postMode === "DIRECT_POST" && !isTikTokAppAudited() && requestedPrivacy !== "SELF_ONLY") {
      throw new PlatformApiError(
        "tiktok",
        "TikTok app is unaudited (TIKTOK_APP_AUDITED=false). Direct posting is restricted to SELF_ONLY visibility until TikTok Content Posting API audit approval is granted.",
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    if (postMode === "DIRECT_POST" && !allowedPrivacy.includes(requestedPrivacy)) {
      throw new PlatformApiError(
        "tiktok",
        `Requested TikTok privacy level "${requestedPrivacy}" is not permitted by creator_info (${allowedPrivacy.join(", ")}).`,
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    const effectivePrivacy = requestedPrivacy;
    const disableDuet = Boolean(input.platformConfig.tiktokDisableDuet || creatorBody.data?.duet_disabled);
    const disableComment = Boolean(input.platformConfig.tiktokDisableComment || creatorBody.data?.comment_disabled);
    const disableStitch = Boolean(input.platformConfig.tiktokDisableStitch || creatorBody.data?.stitch_disabled);
    if (video && video.buffer) {
      const videoSize = video.buffer.byteLength;
      const chunkSize = Math.min(videoSize, 10 * 1024 * 1024);
      const totalChunkCount = Math.max(1, Math.ceil(videoSize / chunkSize));
      const isInboxDraft = postMode === "MEDIA_UPLOAD";
      const initEndpoint = isInboxDraft ? TIKTOK_INBOX_INIT_URL : TIKTOK_VIDEO_INIT_URL;
      const initPayload = isInboxDraft ? {
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      } : {
        post_info: {
          title: input.formattedText.slice(0, 2200),
          privacy_level: effectivePrivacy,
          disable_duet: disableDuet,
          disable_comment: disableComment,
          disable_stitch: disableStitch
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      };
      const initResp = await fetch(initEndpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8"
        },
        body: JSON.stringify(initPayload),
        signal: AbortSignal.timeout(2e4)
      });
      const initBody = await initResp.json();
      if (!initResp.ok || !initBody.data?.publish_id || !initBody.data?.upload_url || initBody.error?.code && initBody.error.code !== "ok") {
        throw classifyTikTokError(
          initResp.status,
          initBody.error,
          `TikTok video init failed (${initResp.status})`
        );
      }
      for (let i = 0; i < totalChunkCount; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, videoSize) - 1;
        const slice = video.buffer.subarray(start, end + 1);
        const putResp = await fetch(initBody.data.upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": video.mimeType || "video/mp4",
            "Content-Length": String(slice.byteLength),
            "Content-Range": `bytes ${start}-${end}/${videoSize}`
          },
          body: new Uint8Array(slice),
          signal: AbortSignal.timeout(12e4)
        });
        if (!putResp.ok) {
          throw new PlatformApiError(
            "tiktok",
            `TikTok video chunk upload failed (${putResp.status})`,
            putResp.status
          );
        }
      }
      const finalStatus = await pollTikTokPublishStatus(input.accessToken, initBody.data.publish_id);
      const username2 = String(input.account.metadata["username"] || "");
      return {
        platformPostId: finalStatus.publicPostId || initBody.data.publish_id,
        platformUrl: username2 ? `https://www.tiktok.com/@${username2}` : "https://www.tiktok.com/",
        metadata: {
          publishId: initBody.data.publish_id,
          privacyLevel: effectivePrivacy,
          status: finalStatus.status
        }
      };
    }
    const photoUrls = images.map((img) => img.publicFetchUrl || img.url).slice(0, 35);
    for (const photoUrl of photoUrls) {
      let parsed;
      try {
        parsed = validateExternalHttpUrl(photoUrl);
      } catch (err) {
        throw new PlatformApiError(
          "tiktok",
          `TikTok photo PULL_FROM_URL requires a publicly reachable HTTPS APP_URL (rejected "${photoUrl}": ${err instanceof Error ? err.message : "invalid URL"}).`,
          400,
          { isPermanent: true, isUncertain: false }
        );
      }
      if (parsed.protocol !== "https:") {
        throw new PlatformApiError(
          "tiktok",
          `TikTok photo PULL_FROM_URL requires HTTPS image URLs on a verified domain (got ${parsed.protocol}).`,
          400,
          { isPermanent: true, isUncertain: false }
        );
      }
    }
    const photoInitResp = await fetch(TIKTOK_PHOTO_INIT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify({
        post_info: {
          title: (input.title || input.articleTitle || "News+ Update").slice(0, 90),
          description: input.formattedText.slice(0, 2200),
          privacy_level: effectivePrivacy,
          disable_comment: disableComment,
          auto_add_music: true
        },
        source_info: {
          source: "PULL_FROM_URL",
          photo_cover_index: 0,
          photo_images: photoUrls
        },
        post_mode: postMode,
        media_type: "PHOTO"
      }),
      signal: AbortSignal.timeout(3e4)
    });
    const photoBody = await photoInitResp.json();
    if (!photoInitResp.ok || !photoBody.data?.publish_id || photoBody.error?.code && photoBody.error.code !== "ok") {
      throw classifyTikTokError(
        photoInitResp.status,
        photoBody.error,
        `TikTok photo post init failed (${photoInitResp.status})`
      );
    }
    const photoStatus = await pollTikTokPublishStatus(input.accessToken, photoBody.data.publish_id);
    const username = String(input.account.metadata["username"] || "");
    return {
      platformPostId: photoStatus.publicPostId || photoBody.data.publish_id,
      platformUrl: username ? `https://www.tiktok.com/@${username}` : "https://www.tiktok.com/",
      metadata: {
        publishId: photoBody.data.publish_id,
        privacyLevel: effectivePrivacy,
        status: photoStatus.status
      }
    };
  }
};

// server/platforms/youtube.ts
var YOUTUBE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/userinfo.profile"
];
var GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
var GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
var YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=50";
var YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
var youtubeAdapter = {
  platform: "youtube",
  isConfigured() {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    return Boolean(clientId && clientSecret);
  },
  buildAuthorizeUrl({ state }) {
    const { clientId } = getEffectiveGoogleCredentials();
    if (!clientId) {
      throw new Error("GOOGLE_CLIENT_ID is not configured on the server.");
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getPlatformRedirectUri("youtube"),
      response_type: "code",
      scope: YOUTUBE_OAUTH_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state
    });
    return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
  },
  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.");
    }
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri || getPlatformRedirectUri("youtube"),
        grant_type: "authorization_code"
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        "youtube",
        tokenData.error_description || tokenData.error || `Google OAuth token exchange failed (${tokenResp.status})`,
        tokenResp.status
      );
    }
    const chResp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(15e3)
    });
    const chData = await chResp.json();
    if (!chResp.ok) {
      throw new PlatformApiError(
        "youtube",
        chData.error?.message || `Failed to query YouTube channels (${chResp.status})`,
        chResp.status
      );
    }
    const channels = chData.items || [];
    if (channels.length === 0) {
      throw new Error(
        "No YouTube channel found on this Google account. Create a YouTube channel before connecting."
      );
    }
    return channels.map((channel) => {
      const customHandle = channel.snippet?.customUrl || "";
      return {
        platform: "youtube",
        accountType: "channel",
        platformAccountId: channel.id,
        profileUrl: customHandle ? `https://www.youtube.com/${customHandle}` : `https://www.youtube.com/channel/${channel.id}`,
        displayName: channel.snippet?.title || `YouTube Channel ${channel.id}`,
        email: "",
        avatarUrl: channel.snippet?.thumbnails?.medium?.url || channel.snippet?.thumbnails?.default?.url || "",
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || "",
        expiresInSec: Number(tokenData.expires_in ?? 3600),
        scopes: tokenData.scope || YOUTUBE_OAUTH_SCOPES.join(" "),
        metadata: {
          channelId: channel.id,
          customUrl: customHandle
        }
      };
    });
  },
  async refreshAccessToken(refreshToken) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.");
    }
    const resp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token"
      }),
      signal: AbortSignal.timeout(15e3)
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        "youtube",
        data.error_description || data.error || `Google refresh token failed (${resp.status})`,
        resp.status
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken,
      expiresInSec: Number(data.expires_in ?? 3600)
    };
  },
  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(12e3)
    });
    const body = await resp.json();
    if (!resp.ok) {
      throw new PlatformApiError(
        "youtube",
        body.error?.message || `YouTube channels probe failed (${resp.status})`,
        resp.status
      );
    }
    const ch = body.items?.find((item) => item.id === platformAccountId) ?? (platformAccountId ? void 0 : body.items?.[0]);
    if (!ch) {
      throw new PlatformApiError(
        "youtube",
        `YouTube channel ${platformAccountId || "(default)"} was not returned by this Google OAuth token.`,
        404
      );
    }
    return {
      reachable: true,
      displayName: ch.snippet?.title || platformAccountId,
      accountIdentifier: ch.id || platformAccountId,
      message: `Verified YouTube channel ${ch.snippet?.title || platformAccountId} via YouTube Data API v3.`,
      details: {
        channelId: ch.id || platformAccountId,
        customUrl: ch.snippet?.customUrl || "",
        appAudited: isYouTubeAppAudited()
      }
    };
  },
  async publish(input) {
    const video = input.media.find((m) => m.kind === "video" && m.buffer);
    if (!video || !video.buffer) {
      throw new PlatformApiError(
        "youtube",
        "YouTube Data API v3 requires a video binary upload (MP4, MOV, or WebM).",
        400,
        { isPermanent: true, isUncertain: false }
      );
    }
    const videoTitle = (input.platformConfig.youtubeTitle || input.title || input.articleTitle || "").trim().slice(0, 100);
    if (!videoTitle) {
      throw new PlatformApiError("youtube", "YouTube video title is required.", 400, {
        isPermanent: true,
        isUncertain: false
      });
    }
    const privacyStatus = input.platformConfig.youtubePrivacyStatus || "private";
    if (!isYouTubeAppAudited() && privacyStatus !== "private") {
      throw new PlatformApiError(
        "youtube",
        "YouTube app is unaudited (YOUTUBE_APP_AUDITED=false). Unaudited API projects can only upload private videos until YouTube Data API compliance audit approval is granted.",
        403,
        { isPermanent: true, isUncertain: false }
      );
    }
    const mimeType = video.mimeType || "video/mp4";
    const initResp = await fetch(YOUTUBE_UPLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(video.buffer.byteLength),
        "X-Upload-Content-Type": mimeType
      },
      body: JSON.stringify({
        snippet: {
          title: videoTitle,
          description: input.formattedText.slice(0, 5e3),
          tags: input.hashtags.map((t) => t.replace(/^#/, "")).slice(0, 15),
          categoryId: input.platformConfig.youtubeCategoryId || "25"
          // News & Politics
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: Boolean(input.platformConfig.youtubeMadeForKids)
        }
      }),
      signal: AbortSignal.timeout(3e4)
    });
    if (!initResp.ok) {
      const errBody = await initResp.json().catch(() => ({}));
      throw new PlatformApiError(
        "youtube",
        errBody.error?.message || `YouTube upload session init failed (${initResp.status})`,
        initResp.status
      );
    }
    const uploadLocation = initResp.headers.get("location");
    if (!uploadLocation) {
      throw new PlatformApiError(
        "youtube",
        "YouTube resumable upload session did not return a Location header.",
        500
      );
    }
    const putResp = await fetch(uploadLocation, {
      method: "PUT",
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(video.buffer.byteLength)
      },
      body: new Uint8Array(video.buffer),
      signal: AbortSignal.timeout(18e4)
    });
    const putBody = await putResp.json().catch(() => ({}));
    if (!putResp.ok || !putBody.id) {
      throw new PlatformApiError(
        "youtube",
        putBody.error?.message || `YouTube video binary upload failed (${putResp.status})`,
        putResp.status
      );
    }
    return {
      platformPostId: putBody.id,
      platformUrl: `https://www.youtube.com/watch?v=${putBody.id}`,
      metadata: { privacyStatus }
    };
  }
};

// server/platforms/registry.ts
var ADAPTERS = {
  linkedin: linkedinAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  youtube: youtubeAdapter,
  tiktok: tiktokAdapter
};
function getPlatformAdapter(platform) {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    throw new Error(`Unsupported publishing platform: ${String(platform)}`);
  }
  return adapter;
}

// server/scheduler.ts
import crypto5 from "node:crypto";

// server/newsplus.ts
import crypto4 from "node:crypto";
function getNewsPlusBaseUrl() {
  return getEffectiveNewsPlusBaseUrl();
}
function decodeHtmlEntities(input) {
  return input.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10))).replace(/\s+/g, " ").trim();
}
function stripXmlHtml(raw) {
  const withoutCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1");
  const withoutTags = withoutCdata.replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutTags);
}
function extractXmlTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = re.exec(block);
  return match ? stripXmlHtml(match[1]) : "";
}
function extractRssImage(block) {
  const mediaMatch = /<(?:media:content|media:thumbnail|enclosure)\b[^>]*url=["'](https?:\/\/[^"']+)["']/i.exec(block);
  if (mediaMatch?.[1]) return mediaMatch[1].trim();
  const imgMatch = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(block);
  return imgMatch?.[1] ? imgMatch[1].trim() : "";
}
function parseRssOrAtomFeed(xml, feed) {
  const items = [];
  const rssMatches = Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  const atomMatches = rssMatches.length === 0 ? Array.from(xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) : [];
  for (const m of rssMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, "title");
    const link = extractXmlTag(block, "link") || extractXmlTag(block, "guid");
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const guid = extractXmlTag(block, "guid") || link;
    const desc = extractXmlTag(block, "description") || extractXmlTag(block, "content:encoded") || "";
    const pubDateRaw = extractXmlTag(block, "pubDate") || extractXmlTag(block, "dc:date");
    const parsedPub = pubDateRaw ? new Date(pubDateRaw) : /* @__PURE__ */ new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : parsedPub.toISOString();
    const category = extractXmlTag(block, "category") || feed.defaultCategory || "News";
    const hash = crypto4.createHash("sha1").update(`${feed.id}:${guid}`).digest("hex").slice(0, 16);
    items.push({
      externalId: `rss-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: desc.slice(0, 420),
      imageUrl: extractRssImage(block),
      category,
      region: feed.defaultRegion || "Global",
      publisherName: feed.name || "RSS Feed",
      publishedAt
    });
  }
  for (const m of atomMatches.slice(0, 20)) {
    const block = m[1];
    const title = extractXmlTag(block, "title");
    const linkAttr = /<link\b[^>]*href=["'](https?:\/\/[^"']+)["']/i.exec(block)?.[1] || "";
    const link = linkAttr || extractXmlTag(block, "id");
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const entryId = extractXmlTag(block, "id") || link;
    const summary = extractXmlTag(block, "summary") || extractXmlTag(block, "content") || "";
    const updatedRaw = extractXmlTag(block, "published") || extractXmlTag(block, "updated");
    const parsedPub = updatedRaw ? new Date(updatedRaw) : /* @__PURE__ */ new Date();
    const publishedAt = Number.isNaN(parsedPub.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : parsedPub.toISOString();
    const hash = crypto4.createHash("sha1").update(`${feed.id}:${entryId}`).digest("hex").slice(0, 16);
    items.push({
      externalId: `atom-${hash}`,
      title,
      articleUrl: link,
      originalUrl: link,
      summary: summary.slice(0, 420),
      imageUrl: extractRssImage(block),
      category: feed.defaultCategory || "News",
      region: feed.defaultRegion || "Global",
      publisherName: feed.name || "RSS Feed",
      publishedAt
    });
  }
  return items;
}
async function upsertClassifiedArticle(db, item) {
  const editorialCategory = classifyEditorialCategory(item);
  const rwandaMatch = classifyRwandaRelevance(item);
  const normalizedUrl = normalizeUrlForDedup(item.originalUrl || item.articleUrl);
  const normalizedTitle = normalizeHeadlineForDedup(item.title);
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await db.get(
    "SELECT id FROM news_articles WHERE external_id = ?",
    [item.externalId]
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
        existing.id
      ]
    );
    return "updated";
  }
  await db.run(
    `INSERT INTO news_articles (
       id, external_id, title, article_url, original_url, summary, image_url,
       category, region, publisher_name, published_at, fetched_at, status,
       editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`,
    [
      crypto4.randomUUID(),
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
      normalizedTitle
    ]
  );
  return "inserted";
}
async function syncNewsPlusArticles(limit = 25, overrideFeeds) {
  const baseUrl = getNewsPlusBaseUrl();
  const endpoint = `${baseUrl}/api/articles?limit=${Math.min(Math.max(limit, 1), 50)}`;
  const resp = await fetch(endpoint, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12e3)
  });
  if (!resp.ok) {
    throw new Error(`News+ API responded with HTTP ${resp.status}`);
  }
  const payload = await resp.json();
  const rawArticles = Array.isArray(payload.articles) ? payload.articles : [];
  const db = await getDb();
  let fetched = rawArticles.length;
  let inserted = 0;
  let updated = 0;
  for (const raw of rawArticles) {
    if (!raw.id || !raw.title) continue;
    const articleUrl = `${baseUrl}/article/${encodeURIComponent(raw.id)}`;
    const cleanTitle = decodeHtmlEntities(raw.title);
    const summary = decodeHtmlEntities(raw.summaryMedium || raw.summaryShort || raw.summaryDetailed || "").slice(0, 600);
    const imageUrl = (raw.featuredImage || "").trim();
    const category = (raw.category || "News").trim();
    const region = (raw.region || "Global").trim();
    const publisherName = (raw.mainPublisher?.name || "News+").trim();
    const parsedPub = raw.publishedAt ? new Date(raw.publishedAt) : null;
    const publishedAt = parsedPub && !Number.isNaN(parsedPub.getTime()) ? parsedPub.toISOString() : (/* @__PURE__ */ new Date()).toISOString();
    const outcome = await upsertClassifiedArticle(db, {
      externalId: raw.id,
      title: cleanTitle,
      articleUrl,
      originalUrl: raw.originalUrl || "",
      summary,
      imageUrl,
      category,
      region,
      publisherName,
      publishedAt
    });
    if (outcome === "inserted") inserted += 1;
    else updated += 1;
  }
  let feeds = overrideFeeds ?? [];
  if (!overrideFeeds) {
    try {
      const cfgRow = await db.get(
        `SELECT approved_rss_feeds_json FROM auto_publish_config WHERE id = 'default'`
      );
      const parsed = JSON.parse(String(cfgRow?.approved_rss_feeds_json || "[]"));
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
        headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
        signal: AbortSignal.timeout(1e4)
      });
      if (!rssResp.ok) continue;
      const xml = await rssResp.text();
      const parsedItems = parseRssOrAtomFeed(xml, feed);
      fetched += parsedItems.length;
      for (const rssItem of parsedItems) {
        const outcome = await upsertClassifiedArticle(db, rssItem);
        if (outcome === "inserted") inserted += 1;
        else updated += 1;
      }
    } catch {
    }
  }
  return { fetched, inserted, updated };
}
function buildWhyItMattersLine(editorialCategory, isRwanda) {
  if (isRwanda) {
    switch (editorialCategory) {
      case "sports":
        return "Why it matters: Highlights Rwanda\u2019s growing momentum across competitive sports, athlete development, and international fixtures.";
      case "entertainment":
        return "Why it matters: Reflects the expanding reach of Rwanda\u2019s creative industry and regional cultural exchange.";
      case "politics":
        return "Why it matters: Signals key policy and diplomatic developments shaping governance and regional cooperation in Rwanda.";
      case "business_tech":
        return "Why it matters: Tracks investment, digital innovation, and economic activity influencing Rwanda\u2019s growth trajectory.";
      default:
        return "Why it matters: Provides timely national context for readers following developments across Rwanda.";
    }
  }
  switch (editorialCategory) {
    case "sports":
      return "Why it matters: Key developments for fans and stakeholders tracking major regional and global sporting competitions.";
    case "entertainment":
      return "Why it matters: Captures major shifts across music, cinema, and cultural moments shaping audiences worldwide.";
    case "politics":
      return "Why it matters: Offers important context on policy decisions and international affairs with broader regional impact.";
    case "business_tech":
      return "Why it matters: Points to market, technology, and industry trends influencing global and African economies.";
    default:
      return "Why it matters: Keeps readers informed on consequential developments with verified reporting.";
  }
}
function buildNewsroomFallbackCopy(article, platform) {
  const spec = getPlatformSpec(platform);
  const cleanSummary = article.summary ? article.summary.replace(/\s+/g, " ").trim() : "";
  const editorialCat = article.editorial_category || classifyEditorialCategory(article);
  const isRwanda = article.is_rwanda !== void 0 ? Boolean(article.is_rwanda) : classifyRwandaRelevance(article).isRwanda;
  const publisher = (article.publisher_name || "News+").trim();
  const dateLabel = article.published_at && !Number.isNaN(new Date(article.published_at).getTime()) ? new Date(article.published_at).toISOString().slice(0, 10) : "";
  const categoryTag = editorialCat === "sports" ? "Sports" : editorialCat === "entertainment" ? "Entertainment" : editorialCat === "politics" ? "Politics" : editorialCat === "business_tech" ? "BusinessTech" : article.category || "WorldNews";
  const baseTags = normalizeHashtags([
    "NewsPlus",
    isRwanda ? "Rwanda" : "",
    categoryTag,
    isRwanda ? "Kigali" : article.region || "Africa",
    "Journalism"
  ]).slice(0, platform === "linkedin" ? 6 : spec.maxHashtags);
  if (platform === "instagram") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Reported via ${publisher}. Read the full report on News+ (newsplus.ink).`,
      hashtags: normalizeHashtags([...baseTags, "NewsUpdate"])
    };
  }
  if (platform === "tiktok") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Follow for verified updates from News+.`,
      hashtags: normalizeHashtags([...baseTags, "NewsTok"])
    };
  }
  if (platform === "youtube") {
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Full story on News+: ${article.article_url}`,
      hashtags: normalizeHashtags([...baseTags, "VideoReport"])
    };
  }
  if (platform === "linkedin") {
    const attributionLine = `Source context: Reported by ${publisher}${dateLabel ? ` (${dateLabel})` : ""} \xB7 ${categoryTag}${isRwanda ? " \xB7 Rwanda" : article.region ? ` \xB7 ${article.region}` : ""}.`;
    const whyLine = buildWhyItMattersLine(editorialCat, isRwanda);
    const parts = [
      article.title,
      cleanSummary || `Verified coverage from ${publisher} now available on News+.`,
      attributionLine,
      whyLine,
      `Read the full report on News+: ${article.article_url}`
    ];
    return {
      title: article.title.slice(0, spec.maxTitleLength),
      content: parts.join("\n\n"),
      hashtags: baseTags
    };
  }
  return {
    title: article.title.slice(0, spec.maxTitleLength),
    content: `${article.title}

${cleanSummary ? `${cleanSummary}

` : ""}Read the full report on News+: ${article.article_url}`,
    hashtags: baseTags
  };
}
async function createDraftFromNewsArticle(params) {
  const platform = params.platform ?? "linkedin";
  const db = await getDb();
  const article = await db.get("SELECT * FROM news_articles WHERE id = ?", [params.articleId]);
  if (!article) {
    throw new Error("News+ article not found");
  }
  let targetAccountId = params.accountId ?? null;
  if (params.accountId === void 0 || params.accountId === null || params.accountId === "") {
    const defaultAcc = await db.get(
      `SELECT id FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
      [platform]
    );
    targetAccountId = defaultAcc?.id ?? null;
  }
  const existingPost = targetAccountId ? await db.get(
    `SELECT id, status FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' LIMIT 1`,
    [article.id, targetAccountId]
  ) : await db.get(
    `SELECT id, status FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' LIMIT 1`,
    [article.id, platform]
  );
  if (existingPost) {
    return { postId: existingPost.id, accountId: targetAccountId, duplicate: true };
  }
  const editorialCategory = article.editorial_category || classifyEditorialCategory(article);
  const isRwanda = article.is_rwanda !== void 0 ? Boolean(article.is_rwanda) : classifyRwandaRelevance(article).isRwanda;
  let title = article.title;
  let content = "";
  let hashtags = [];
  if (params.precomputedCopy) {
    title = params.precomputedCopy.title || article.title;
    content = params.precomputedCopy.content;
    hashtags = normalizeHashtags(params.precomputedCopy.hashtags);
  } else if (params.tone && params.tone !== "editorial") {
    const draft = await generatePlatformDraftFromArticle({
      platform,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      publishedAt: article.published_at,
      tone: params.tone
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
  if ((platform === "linkedin" || platform === "facebook" || platform === "youtube") && !content.includes(article.article_url)) {
    content = `${content.trim()}

Read full coverage on News+: ${article.article_url}`;
  }
  const initialMediaUrls = [];
  const initialMediaItems = [];
  if (platform === "instagram" && article.image_url) {
    initialMediaUrls.push(article.image_url);
    initialMediaItems.push({ url: article.image_url, kind: "image" });
  }
  const platformConfig = platform === "youtube" ? { youtubeTitle: title.slice(0, 100), youtubePrivacyStatus: "private" } : platform === "tiktok" ? { tiktokPrivacyLevel: "SELF_ONLY" } : platform === "facebook" ? { facebookPostType: "auto" } : {};
  const postId = crypto4.randomUUID();
  const idempotencyKey = `article-${article.external_id}-${platform}-${targetAccountId || "unassigned"}-${crypto4.randomBytes(6).toString("hex")}`;
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
      params.distributionGroupId ?? "",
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
      now
    ]
  );
  await db.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ?`, [article.id]);
  await recordAuditLog({
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    action: "article.draft_created",
    resourceType: "post",
    resourceId: postId,
    details: `Article (${platform}${targetAccountId ? `:${targetAccountId}` : ""}): ${article.title}`
  });
  return { postId, accountId: targetAccountId, duplicate: false };
}
async function distributeNewsArticleToPlatforms(params) {
  const uniquePlatforms = Array.from(new Set(params.platforms ?? []));
  const requestedAccountIds = Array.from(
    new Set((params.accountIds ?? []).map((id) => id.trim()).filter(Boolean))
  );
  if (uniquePlatforms.length === 0 && requestedAccountIds.length === 0) {
    throw new Error("Select at least one target account or platform to distribute this News+ article.");
  }
  const db = await getDb();
  const article = await db.get("SELECT * FROM news_articles WHERE id = ?", [params.articleId]);
  if (!article) {
    throw new Error("News+ article not found");
  }
  const targets = [];
  const platformsCoveredByAccounts = /* @__PURE__ */ new Set();
  if (requestedAccountIds.length > 0) {
    const placeholders = requestedAccountIds.map(() => "?").join(",");
    const accRows = await db.query(
      `SELECT id, platform FROM social_accounts WHERE id IN (${placeholders})`,
      requestedAccountIds
    );
    const accMap = new Map(accRows.map((a) => [a.id, a.platform]));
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
    throw new Error("None of the selected target accounts were found.");
  }
  const existingRows = await db.query(
    `SELECT id, platform, account_id FROM posts WHERE article_id = ? AND status <> 'cancelled'`,
    [article.id]
  );
  const existingAccountSet = new Set(existingRows.map((r) => r.account_id).filter(Boolean));
  const existingUnassignedPlatforms = new Set(
    existingRows.filter((r) => !r.account_id).map((r) => r.platform)
  );
  const platformsNeedingDraft = Array.from(
    new Set(
      targets.filter(
        (t) => t.accountId ? !existingAccountSet.has(t.accountId) : !existingUnassignedPlatforms.has(t.platform)
      ).map((t) => t.platform)
    )
  );
  let generatedCopies = {};
  if (platformsNeedingDraft.length > 0 && params.tone && params.tone !== "editorial") {
    generatedCopies = await generateMultiPlatformArticleDrafts({
      platforms: platformsNeedingDraft,
      title: article.title,
      summary: article.summary,
      articleUrl: article.article_url,
      category: article.category,
      region: article.region,
      publisherName: article.publisher_name,
      tone: params.tone
    });
  }
  const distributionGroupId = crypto4.randomUUID();
  const results = [];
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
      precomputedCopy: generatedCopies[target.platform]
    });
    results.push({
      platform: target.platform,
      accountId: res.accountId,
      postId: res.postId,
      duplicate: res.duplicate
    });
  }
  return { distributionGroupId, results };
}

// server/scheduler.ts
var VALID_TONES = /* @__PURE__ */ new Set(["editorial", "executive", "breaking", "analytical"]);
function normalizeScheduleTimes(rawTimes) {
  if (!Array.isArray(rawTimes)) {
    throw new Error("scheduleTimes must be an array of HH:MM times.");
  }
  const seen = /* @__PURE__ */ new Set();
  const cleaned = [];
  for (const item of rawTimes) {
    const str = String(item || "").trim();
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(str);
    if (!match) {
      throw new Error(`Invalid schedule time "${str}". Expected 24-hour HH:MM format (e.g. 08:00, 14:40).`);
    }
    const norm = `${match[1]}:${match[2]}`;
    if (!seen.has(norm)) {
      seen.add(norm);
      cleaned.push(norm);
    }
  }
  if (cleaned.length === 0) {
    throw new Error("At least one schedule time slot (HH:MM) is required.");
  }
  if (cleaned.length > 144) {
    throw new Error("At most 144 schedule time slots per day are allowed.");
  }
  return cleaned.sort((a, b) => a.localeCompare(b));
}
function resolveEffectiveSlotTimes(scheduleTimes, dailyTarget, intervalMinutes = 20) {
  const target = Math.min(Math.max(Math.floor(dailyTarget || 72), 1), 144);
  const step = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const base = scheduleTimes.length > 0 ? [...scheduleTimes] : [...DEFAULT_AUTO_SCHEDULE_TIMES];
  if (base.length >= target) {
    return base.slice(0, target);
  }
  const existing = new Set(base);
  const [lastH, lastM] = base[base.length - 1].split(":").map(Number);
  let totalMins = lastH * 60 + lastM;
  let guard = 0;
  while (base.length < target && guard < 1500) {
    guard += 1;
    totalMins = (totalMins + (guard > 150 ? 10 : step)) % (24 * 60);
    const hh = String(Math.floor(totalMins / 60)).padStart(2, "0");
    const mm = String(totalMins % 60).padStart(2, "0");
    const cand = `${hh}:${mm}`;
    if (!existing.has(cand)) {
      existing.add(cand);
      base.push(cand);
    }
  }
  return base.sort((a, b) => a.localeCompare(b));
}
function parseApprovedRssFeeds(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item;
    const url = String(obj["url"] || "").trim();
    const name = String(obj["name"] || "").trim() || "RSS Source";
    if (!url) continue;
    try {
      validateExternalHttpUrl(url);
    } catch {
      continue;
    }
    const id = String(obj["id"] || "").trim() || crypto5.randomUUID();
    const defaultCategory = String(obj["defaultCategory"] || "").trim();
    out.push({
      id,
      name,
      url,
      defaultCategory: defaultCategory || void 0,
      defaultRegion: obj["defaultRegion"] ? String(obj["defaultRegion"]).trim() : void 0,
      enabled: obj["enabled"] !== false
    });
  }
  return out;
}
function mapAutoConfigRow(row) {
  let scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  try {
    const parsed = JSON.parse(String(row?.["schedule_times_json"] || "[]"));
    if (Array.isArray(parsed) && parsed.length > 0) {
      scheduleTimes = parsed.map((v) => String(v)).filter((v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
    }
  } catch {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }
  if (scheduleTimes.length === 0) {
    scheduleTimes = [...DEFAULT_AUTO_SCHEDULE_TIMES];
  }
  let selectedAccountIds = [];
  try {
    const parsed = JSON.parse(String(row?.["selected_account_ids_json"] || "[]"));
    if (Array.isArray(parsed)) {
      selectedAccountIds = Array.from(new Set(parsed.map((v) => String(v || "").trim()).filter(Boolean)));
    }
  } catch {
    selectedAccountIds = [];
  }
  let editorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  try {
    const parsedWeights = JSON.parse(String(row?.["editorial_weights_json"] || "{}"));
    editorialWeights = normalizeEditorialWeights(parsedWeights);
  } catch {
    editorialWeights = { ...DEFAULT_EDITORIAL_WEIGHTS };
  }
  const rawTone = String(row?.["tone"] || "editorial");
  const tone = VALID_TONES.has(rawTone) ? rawTone : "editorial";
  const rawMode = String(row?.["approval_mode"] || "automatic");
  const approvalMode = rawMode === "approval_required" ? "approval_required" : "automatic";
  const tz = String(row?.["timezone"] || KIGALI_TIMEZONE);
  return {
    enabled: Boolean(row?.["enabled"]),
    paused: Boolean(row?.["paused"]),
    dailyTarget: Math.min(Math.max(Number(row?.["daily_target"] ?? 72), 1), 144),
    publishIntervalMinutes: Math.min(Math.max(Number(row?.["publish_interval_minutes"] ?? 20), 1), 1440),
    timezone: isValidTimeZone(tz) ? tz : KIGALI_TIMEZONE,
    scheduleTimes,
    selectedAccountIds,
    approvalMode,
    useAi: Boolean(row?.["use_ai"]),
    tone,
    rwandaMinimumShare: Math.min(Math.max(Number(row?.["rwanda_minimum_share"] ?? 30), 0), 100),
    editorialWeights,
    maxCatchupPerRun: Math.min(Math.max(Number(row?.["max_catchup_per_run"] ?? 1), 1), 10),
    catchupMaxAgeMinutes: Math.min(Math.max(Number(row?.["catchup_max_age_minutes"] ?? 120), 0), 1440),
    duplicateCooldownHours: Math.min(Math.max(Number(row?.["duplicate_cooldown_hours"] ?? 72), 1), 720),
    approvedRssFeeds: parseApprovedRssFeeds(row?.["approved_rss_feeds_json"]),
    lastPlannedDate: String(row?.["last_planned_date"] || ""),
    lastRunAt: row?.["last_run_at"] ? String(row["last_run_at"]) : null,
    lastPublishedAt: row?.["last_published_at"] ? String(row["last_published_at"]) : null,
    lastWorkerTickAt: row?.["last_worker_tick_at"] ? String(row["last_worker_tick_at"]) : null,
    lastWorkerStatus: String(row?.["last_worker_status"] || "idle"),
    lastError: String(row?.["last_error"] || ""),
    updatedBy: String(row?.["updated_by"] || "system"),
    updatedAt: String(row?.["updated_at"] || "")
  };
}
async function ensureDefaultAutoConfig(db) {
  const existing = await db.get(`SELECT id FROM auto_publish_config WHERE id = 'default'`);
  if (!existing) {
    await db.run(
      `INSERT INTO auto_publish_config (
         id, enabled, paused, daily_target, publish_interval_minutes, timezone, schedule_times_json,
         selected_account_ids_json, approval_mode, use_ai, tone,
         rwanda_minimum_share, editorial_weights_json, max_catchup_per_run, catchup_max_age_minutes,
         duplicate_cooldown_hours, approved_rss_feeds_json,
         last_planned_date, last_error, updated_by, updated_at
       ) VALUES ('default', ?, ?, 72, 20, 'Africa/Kigali', ?, '[]', 'automatic', ?, 'editorial', 30, ?, 1, 120, 72, '[]', '', '', 'system', ?)`,
      [
        false,
        false,
        JSON.stringify(DEFAULT_AUTO_SCHEDULE_TIMES),
        false,
        JSON.stringify(DEFAULT_EDITORIAL_WEIGHTS),
        (/* @__PURE__ */ new Date()).toISOString()
      ]
    );
  }
}
async function getAutoPublishConfig() {
  const db = await getDb();
  await ensureDefaultAutoConfig(db);
  const row = await db.get(`SELECT * FROM auto_publish_config WHERE id = 'default'`);
  return mapAutoConfigRow(row);
}
async function acquireWorkerLock(db, lockName, ownerToken, leaseMs = 9e4) {
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + leaseMs).toISOString();
  return db.transaction(async (tx) => {
    await tx.run(`DELETE FROM worker_locks WHERE lock_name = ? AND expires_at <= ?`, [lockName, nowIso]);
    const res = await tx.run(
      `INSERT INTO worker_locks (lock_name, owner_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (lock_name) DO NOTHING`,
      [lockName, ownerToken, nowIso, expiresIso]
    );
    return res.changes > 0;
  });
}
async function releaseWorkerLock(db, lockName, ownerToken) {
  await db.run(`DELETE FROM worker_locks WHERE lock_name = ? AND owner_token = ?`, [
    lockName,
    ownerToken
  ]);
}
function evaluateAutoPublishEligibility(article, platform, compliance) {
  const title = (article.title || "").trim();
  const articleUrl = (article.article_url || "").trim();
  const imageUrl = (article.image_url || "").trim();
  if (!title || !articleUrl) {
    return { eligible: false, reason: "Article is missing title or News+ canonical URL." };
  }
  const copy = buildNewsroomFallbackCopy(
    {
      title,
      summary: article.summary || "",
      article_url: articleUrl,
      category: article.category || "News",
      region: article.region || "Africa",
      publisher_name: article.publisher_name || "News+",
      published_at: article.published_at ?? null
    },
    platform
  );
  if (platform === "youtube") {
    return {
      eligible: false,
      reason: "YouTube Data API v3 requires a video upload (MP4/MOV/WebM); text/image News+ articles are skipped."
    };
  }
  if (platform === "instagram") {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: "Instagram Graph API requires a public HTTPS JPEG image; article featured image is missing or non-HTTPS."
      };
    }
    const cleanImg = imageUrl.split("?")[0].toLowerCase();
    if (/\.(png|gif|webp|bmp|svg)$/i.test(cleanImg)) {
      return {
        eligible: false,
        reason: "Instagram Graph API image containers only accept JPEG (.jpg/.jpeg) files."
      };
    }
    const mediaItems = [{ url: imageUrl, kind: "image", mimeType: "image/jpeg" }];
    const check2 = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig: { instagramMediaType: "IMAGE" }
      },
      compliance
    );
    if (!check2.ok) {
      return { eligible: false, reason: check2.reason };
    }
    return {
      eligible: true,
      mediaItems,
      platformConfig: { instagramMediaType: "IMAGE" }
    };
  }
  if (platform === "tiktok") {
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) {
      return {
        eligible: false,
        reason: "TikTok Content Posting API v2 requires a video or verified HTTPS image asset; no compatible media on article."
      };
    }
    const mediaItems = [{ url: imageUrl, kind: "image" }];
    const ttAudited = compliance?.tiktokAppAudited ?? isTikTokAppAudited();
    const platformConfig2 = {
      tiktokPrivacyLevel: ttAudited ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY",
      tiktokPostMode: "DIRECT_POST"
    };
    const check2 = validatePostForPlatform(
      {
        platform,
        title: copy.title,
        content: copy.content,
        hashtags: copy.hashtags,
        mediaItems,
        articleUrl,
        platformConfig: platformConfig2
      },
      { tiktokAppAudited: ttAudited }
    );
    if (!check2.ok) {
      return { eligible: false, reason: check2.reason };
    }
    return { eligible: true, mediaItems, platformConfig: platformConfig2 };
  }
  const platformConfig = platform === "facebook" ? { facebookPostType: "auto" } : {};
  const check = validatePostForPlatform(
    {
      platform,
      title: copy.title,
      content: copy.content,
      hashtags: copy.hashtags,
      mediaItems: [],
      articleUrl,
      platformConfig
    },
    compliance
  );
  if (!check.ok) {
    return { eligible: false, reason: check.reason };
  }
  return { eligible: true, mediaItems: [], platformConfig };
}
async function updateAutoPublishConfig(updates, actor, ipAddress = "") {
  const db = await getDb();
  const current = await getAutoPublishConfig();
  const nextEnabled = typeof updates.enabled === "boolean" ? updates.enabled : current.enabled;
  const nextPaused = typeof updates.paused === "boolean" ? updates.paused : current.paused;
  const nextInterval = updates.publishIntervalMinutes !== void 0 ? Math.floor(Number(updates.publishIntervalMinutes)) : current.publishIntervalMinutes;
  if (!Number.isFinite(nextInterval) || nextInterval < 1 || nextInterval > 1440) {
    throw new Error("publishIntervalMinutes must be an integer between 1 and 1440.");
  }
  const nextDailyTarget = updates.dailyTarget !== void 0 ? Math.floor(Number(updates.dailyTarget)) : updates.regenerateScheduleTimes ? Math.min(144, Math.max(1, Math.floor(1440 / Math.max(nextInterval, 10)))) : current.dailyTarget;
  if (!Number.isFinite(nextDailyTarget) || nextDailyTarget < 1 || nextDailyTarget > 144) {
    throw new Error("dailyTarget must be an integer between 1 and 144.");
  }
  const nextTimezone = typeof updates.timezone === "string" && updates.timezone.trim() ? updates.timezone.trim() : current.timezone;
  if (!isValidTimeZone(nextTimezone)) {
    throw new Error(`Invalid IANA timezone: ${nextTimezone}`);
  }
  const nextScheduleTimes = updates.scheduleTimes !== void 0 ? normalizeScheduleTimes(updates.scheduleTimes) : updates.regenerateScheduleTimes ? generateIntervalScheduleTimes(Math.max(nextInterval, 10)) : current.scheduleTimes;
  let nextSelectedAccountIds = current.selectedAccountIds;
  if (updates.selectedAccountIds !== void 0) {
    if (!Array.isArray(updates.selectedAccountIds)) {
      throw new Error("selectedAccountIds must be an array.");
    }
    const deduped = Array.from(
      new Set(updates.selectedAccountIds.map((v) => String(v || "").trim()).filter(Boolean))
    );
    if (deduped.length > 0) {
      const placeholders = deduped.map(() => "?").join(",");
      const validAccs = await db.query(
        `SELECT id FROM social_accounts WHERE id IN (${placeholders})`,
        deduped
      );
      const validSet = new Set(validAccs.map((a) => a.id));
      nextSelectedAccountIds = deduped.filter((id) => validSet.has(id));
    } else {
      nextSelectedAccountIds = [];
    }
  }
  let nextApprovalMode = current.approvalMode;
  if (updates.approvalMode !== void 0) {
    if (updates.approvalMode !== "approval_required" && updates.approvalMode !== "automatic") {
      throw new Error("approvalMode must be 'approval_required' or 'automatic'.");
    }
    nextApprovalMode = updates.approvalMode;
  }
  const nextUseAi = typeof updates.useAi === "boolean" ? updates.useAi : current.useAi;
  const nextTone = typeof updates.tone === "string" && VALID_TONES.has(updates.tone) ? updates.tone : current.tone;
  const nextRwandaShare = updates.rwandaMinimumShare !== void 0 ? Math.min(Math.max(Math.floor(Number(updates.rwandaMinimumShare)), 0), 100) : current.rwandaMinimumShare;
  const nextWeights = updates.editorialWeights !== void 0 ? normalizeEditorialWeights(updates.editorialWeights) : current.editorialWeights;
  const nextMaxCatchup = updates.maxCatchupPerRun !== void 0 ? Math.min(Math.max(Math.floor(Number(updates.maxCatchupPerRun)), 1), 10) : current.maxCatchupPerRun;
  const nextCatchupMaxAge = updates.catchupMaxAgeMinutes !== void 0 ? Math.min(Math.max(Math.floor(Number(updates.catchupMaxAgeMinutes)), 0), 1440) : current.catchupMaxAgeMinutes;
  const nextCooldownHours = updates.duplicateCooldownHours !== void 0 ? Math.min(Math.max(Math.floor(Number(updates.duplicateCooldownHours)), 1), 720) : current.duplicateCooldownHours;
  const nextRssFeeds = updates.approvedRssFeeds !== void 0 ? parseApprovedRssFeeds(updates.approvedRssFeeds) : current.approvedRssFeeds;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const autoApprovedIds = [];
  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE auto_publish_config
       SET enabled = ?, paused = ?, daily_target = ?, publish_interval_minutes = ?,
           timezone = ?, schedule_times_json = ?, selected_account_ids_json = ?,
           approval_mode = ?, use_ai = ?, tone = ?,
           rwanda_minimum_share = ?, editorial_weights_json = ?,
           max_catchup_per_run = ?, catchup_max_age_minutes = ?, duplicate_cooldown_hours = ?,
           approved_rss_feeds_json = ?,
           last_error = '', updated_by = ?, updated_at = ?
       WHERE id = 'default'`,
      [
        nextEnabled,
        nextPaused,
        nextDailyTarget,
        nextInterval,
        nextTimezone,
        JSON.stringify(nextScheduleTimes),
        JSON.stringify(nextSelectedAccountIds),
        nextApprovalMode,
        nextUseAi,
        nextTone,
        nextRwandaShare,
        JSON.stringify(nextWeights),
        nextMaxCatchup,
        nextCatchupMaxAge,
        nextCooldownHours,
        JSON.stringify(nextRssFeeds),
        actor.email,
        now
      ]
    );
    if (current.approvalMode === "automatic" && nextApprovalMode === "approval_required") {
      await tx.run(
        `UPDATE posts
         SET status = 'pending_approval',
             approval_required = ?,
             approved_by = NULL,
             approved_at = NULL,
             approval_policy = 'manual-approval-required',
             approval_reason = 'Switched to manual approval fallback mode.',
             updated_at = ?
         WHERE auto_scheduled = ?
           AND status = 'scheduled'
           AND approved_by LIKE 'auto-policy:%'`,
        [true, now, true]
      );
      await tx.run(
        `UPDATE auto_publish_slots
         SET status = 'pending_approval', updated_at = ?
         WHERE post_id IN (
           SELECT id FROM posts WHERE auto_scheduled = ? AND status = 'pending_approval'
         ) AND status = 'scheduled'`,
        [now, true]
      );
    }
    if (current.approvalMode === "approval_required" && nextApprovalMode === "automatic") {
      const pendingAutoPosts = await tx.query(
        `SELECT id, title, article_title, article_summary, article_url, editorial_category
         FROM posts
         WHERE auto_scheduled = ? AND status = 'pending_approval'`,
        [true]
      );
      for (const p of pendingAutoPosts) {
        const cat = p.editorial_category || "other";
        const factuality = evaluateEditorialFactuality(
          {
            title: p.article_title || p.title,
            summary: p.article_summary,
            article_url: p.article_url
          },
          cat
        );
        if (factuality.requiresManualReview) continue;
        const policy = "auto-24x7-editorial";
        const reason = "Auto-approved upon enabling automatic approval policy.";
        await tx.run(
          `UPDATE posts
           SET status = 'scheduled',
               approval_required = ?,
               approved_by = ?,
               approved_at = ?,
               approval_policy = ?,
               approval_reason = ?,
               updated_at = ?
           WHERE id = ? AND status = 'pending_approval'`,
          [false, `auto-policy:${actor.email}`, now, policy, reason, now, p.id]
        );
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = 'scheduled', reason = ?, updated_at = ?
           WHERE post_id = ? AND status = 'pending_approval'`,
          [reason, now, p.id]
        );
        autoApprovedIds.push(p.id);
      }
    }
    if (current.paused !== nextPaused) {
      if (nextPaused) {
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = 'paused', updated_at = ?
           WHERE status IN ('pending_approval', 'scheduled')`,
          [now]
        );
      } else {
        await tx.run(
          `UPDATE auto_publish_slots
           SET status = COALESCE(
             (SELECT CASE WHEN posts.is_paused = ? THEN 'paused' ELSE posts.status END FROM posts WHERE posts.id = auto_publish_slots.post_id),
             'pending_approval'
           ),
           updated_at = ?
           WHERE status = 'paused'`,
          [true, now]
        );
      }
    }
  });
  for (const approvedPostId of autoApprovedIds) {
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.auto_approved",
      resourceType: "post",
      resourceId: approvedPostId,
      details: "Policy=auto-24x7-editorial; Reason=Auto-approved upon enabling automatic approval policy.",
      ipAddress
    });
  }
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "auto_publish.config_updated",
    resourceType: "auto_publish_config",
    resourceId: "default",
    details: `enabled=${nextEnabled}, paused=${nextPaused}, interval=${nextInterval}m, target=${nextDailyTarget}, rwandaMin=${nextRwandaShare}%, tz=${nextTimezone}, mode=${nextApprovalMode}, accounts=${nextSelectedAccountIds.length}`,
    ipAddress
  });
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
  return getAutoPublishConfig();
}
async function pauseAutoScheduler(actor, ipAddress = "") {
  return updateAutoPublishConfig({ paused: true }, actor, ipAddress);
}
async function resumeAutoScheduler(actor, ipAddress = "") {
  return updateAutoPublishConfig({ paused: false }, actor, ipAddress);
}
async function syncAutoPublishSlotForPost(postId) {
  const db = await getDb();
  const post = await db.get(
    `SELECT id, status, is_paused, error_message, retry_count, scheduled_at, updated_at
     FROM posts WHERE id = ?`,
    [postId]
  );
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!post) {
    await db.run(
      `UPDATE auto_publish_slots
       SET status = 'cancelled', reason = 'Post removed', updated_at = ?
       WHERE post_id = ?`,
      [now, postId]
    );
    return;
  }
  let nextSlotStatus = "planned";
  if (post.status === "published") nextSlotStatus = "published";
  else if (post.status === "failed") nextSlotStatus = "failed";
  else if (post.status === "cancelled") nextSlotStatus = "cancelled";
  else if (post.is_paused) nextSlotStatus = "paused";
  else if (post.status === "scheduled" || post.status === "approved" || post.status === "publishing") {
    nextSlotStatus = "scheduled";
  } else if (post.status === "pending_approval" || post.status === "draft") {
    nextSlotStatus = "pending_approval";
  }
  await db.run(
    `UPDATE auto_publish_slots
     SET status = ?,
         scheduled_at = COALESCE(?, scheduled_at),
         reason = CASE WHEN ? <> '' THEN ? ELSE reason END,
         updated_at = ?
     WHERE post_id = ?`,
    [
      nextSlotStatus,
      post.scheduled_at,
      post.error_message || "",
      post.error_message || "",
      now,
      postId
    ]
  );
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}
async function planForSingleDate(params) {
  const {
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots,
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun
  } = params;
  const existingSlots = await db.query(
    `SELECT slot_index, article_id, status
     FROM auto_publish_slots
     WHERE schedule_date = ?`,
    [targetDate]
  );
  const occupiedSlotIndexes = new Set(
    existingSlots.filter((s) => s.status !== "cancelled").map((s) => Number(s.slot_index))
  );
  const usedArticlesForDate = new Set(
    existingSlots.filter((s) => s.article_id && s.status !== "cancelled").map((s) => String(s.article_id))
  );
  const compliance = {
    youtubeAppAudited: isYouTubeAppAudited(),
    tiktokAppAudited: isTikTokAppAudited()
  };
  const approvalByPolicy = `auto-policy:${config.updatedBy || actorEmail}`;
  let windowTotal = params.baselineWindowTotal;
  let windowRwanda = params.baselineWindowRwanda;
  const categoryCounts = { ...params.baselineCategoryCounts };
  let plannedSlots = 0;
  let createdPosts = 0;
  let skippedSlots = 0;
  let skippedDestinations = 0;
  for (let slotIndex = 0; slotIndex < slotTimes.length; slotIndex++) {
    if (occupiedSlotIndexes.has(slotIndex)) {
      continue;
    }
    const slotTime = slotTimes[slotIndex];
    const scheduledAt = zonedLocalToUtcIso(targetDate, slotTime, config.timezone);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!includePastSlots && new Date(scheduledAt).getTime() < referenceDate.getTime() - 5 * 60 * 1e3) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : "linkedin",
          "Slot time already passed before daily queue planner executed.",
          nowIso,
          nowIso
        ]
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }
    const currentRwandaShare = windowTotal > 0 ? windowRwanda / windowTotal * 100 : 0;
    const needsRwandaBoost = config.rwandaMinimumShare > 0 && currentRwandaShare < config.rwandaMinimumShare;
    const totalCats = Math.max(
      1,
      categoryCounts.sports + categoryCounts.entertainment + categoryCounts.politics + categoryCounts.business_tech + categoryCounts.other
    );
    const categoryShares = {
      sports: categoryCounts.sports / totalCats,
      entertainment: categoryCounts.entertainment / totalCats,
      politics: categoryCounts.politics / totalCats,
      business_tech: categoryCounts.business_tech / totalCats,
      other: categoryCounts.other / totalCats
    };
    let chosenArticle = null;
    let chosenCategory = "other";
    let chosenIsRwanda = false;
    let chosenScore = -Infinity;
    let eligibleTargets = [];
    let skippedTargets = [];
    for (const candidate of articles) {
      if (usedArticlesForDate.has(candidate.id)) continue;
      if (isArticleDuplicateInCooldown(
        candidate,
        recentCooldownPosts,
        usedNormalizedUrlsInRun,
        usedTitlesInRun
      )) {
        continue;
      }
      const candEligible = [];
      const candSkipped = [];
      for (const acc of accounts) {
        const platform = isValidSocialPlatform(acc.platform) ? acc.platform : "linkedin";
        if (postedArticleAccounts.has(`${candidate.id}:${acc.id}`)) {
          candSkipped.push({
            account: acc,
            platform,
            reason: `Article already exists for ${acc.display_name} (${platform}).`
          });
          continue;
        }
        const evalRes = evaluateAutoPublishEligibility(candidate, platform, compliance);
        if (!evalRes.eligible) {
          candSkipped.push({
            account: acc,
            platform,
            reason: evalRes.reason
          });
          continue;
        }
        candEligible.push({
          account: acc,
          platform,
          mediaItems: evalRes.mediaItems,
          platformConfig: evalRes.platformConfig
        });
      }
      if (candEligible.length === 0) continue;
      const editorialCategory = candidate.editorial_category || classifyEditorialCategory(candidate);
      const rwandaRel = candidate.is_rwanda !== void 0 ? {
        isRwanda: Boolean(candidate.is_rwanda),
        confidence: Number(candidate.rwanda_confidence ?? (candidate.is_rwanda ? 70 : 0))
      } : classifyRwandaRelevance(candidate);
      const score = scoreEditorialCandidate({
        article: candidate,
        editorialCategory,
        isRwanda: rwandaRel.isRwanda,
        rwandaConfidence: rwandaRel.confidence,
        needsRwandaBoost,
        categoryShares,
        weights: config.editorialWeights,
        referenceDate
      });
      if (score > chosenScore) {
        chosenScore = score;
        chosenArticle = candidate;
        chosenCategory = editorialCategory;
        chosenIsRwanda = rwandaRel.isRwanda;
        eligibleTargets = candEligible;
        skippedTargets = candSkipped;
      }
    }
    if (!chosenArticle) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', NULL, NULL, ?, 'skipped', ?, ?, ?)`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          isValidSocialPlatform(accounts[0].platform) ? accounts[0].platform : "linkedin",
          "No remaining eligible non-duplicate News+ articles available for this slot.",
          nowIso,
          nowIso
        ]
      );
      skippedSlots += 1;
      occupiedSlotIndexes.add(slotIndex);
      continue;
    }
    usedArticlesForDate.add(chosenArticle.id);
    const normUrl = normalizeUrlForDedup(chosenArticle.original_url || chosenArticle.article_url);
    if (normUrl) usedNormalizedUrlsInRun.add(normUrl);
    const normAltUrl = normalizeUrlForDedup(chosenArticle.article_url);
    if (normAltUrl) usedNormalizedUrlsInRun.add(normAltUrl);
    usedTitlesInRun.push({ title: chosenArticle.title, summary: chosenArticle.summary });
    occupiedSlotIndexes.add(slotIndex);
    plannedSlots += 1;
    windowTotal += 1;
    if (chosenIsRwanda) windowRwanda += 1;
    categoryCounts[chosenCategory] += 1;
    const distinctPlatforms = Array.from(new Set(eligibleTargets.map((t) => t.platform)));
    const deterministicCopies = config.tone && config.tone !== "editorial" ? await generateMultiPlatformArticleDrafts({
      platforms: distinctPlatforms,
      title: chosenArticle.title,
      summary: chosenArticle.summary,
      articleUrl: chosenArticle.article_url,
      category: chosenArticle.category,
      region: chosenArticle.region,
      publisherName: chosenArticle.publisher_name,
      publishedAt: chosenArticle.published_at,
      tone: config.tone
    }) : {};
    const distributionGroupId = crypto5.randomUUID();
    const factuality = evaluateEditorialFactuality(chosenArticle, chosenCategory);
    const isAutoApproved = config.approvalMode === "automatic" && !factuality.requiresManualReview;
    const postStatus = isAutoApproved ? "scheduled" : "pending_approval";
    const slotStatus = isAutoApproved ? "scheduled" : "pending_approval";
    const approvalPolicy = config.approvalMode === "automatic" ? factuality.requiresManualReview ? "factuality-hold" : "auto-24x7-editorial" : "manual-approval-required";
    const approvalReason = config.approvalMode === "automatic" ? factuality.requiresManualReview ? factuality.reason : "Auto-approved under active 24/7 newsroom publishing policy after attribution and factuality checks." : "Manual approval fallback mode is active.";
    for (const target of eligibleTargets) {
      const copy = deterministicCopies[target.platform] ?? buildNewsroomFallbackCopy(
        {
          ...chosenArticle,
          editorial_category: chosenCategory,
          is_rwanda: chosenIsRwanda
        },
        target.platform
      );
      const hashtags = normalizeHashtags(copy.hashtags);
      let content = copy.content.trim();
      if ((target.platform === "linkedin" || target.platform === "facebook") && !content.includes(chosenArticle.article_url)) {
        content = `${content}

Read full coverage on News+: ${chosenArticle.article_url}`;
      }
      const postId = crypto5.randomUUID();
      const mediaUrls = target.mediaItems.map((m) => m.url);
      const idempotencyKey = `auto-${targetDate}-${slotIndex}-${chosenArticle.external_id}-${target.account.id}-${crypto5.randomBytes(4).toString("hex")}`;
      const insertedPost = await db.transaction(async (tx) => {
        const slotInsert = await tx.run(
          `INSERT INTO auto_publish_slots (
             id, schedule_date, slot_index, slot_time, scheduled_at,
             article_id, article_title, post_id, account_id, platform,
             status, reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto5.randomUUID(),
            targetDate,
            slotIndex,
            slotTime,
            scheduledAt,
            chosenArticle.id,
            chosenArticle.title,
            target.account.id,
            target.platform,
            slotStatus,
            approvalReason,
            nowIso,
            nowIso
          ]
        );
        if (slotInsert.changes === 0) {
          return false;
        }
        await tx.run(
          `INSERT INTO posts (
             id, title, content, hashtags_json, media_urls_json, media_items_json,
             platform_config_json, distribution_group_id, article_id,
             article_url, article_title, article_summary, article_image_url,
             account_id, platform, status, ai_generated, approval_required,
             approved_by, approved_at, scheduled_at,
             auto_scheduled, auto_schedule_date, auto_slot_time, is_paused,
             editorial_category, is_rwanda, approval_policy, approval_reason,
             idempotency_key, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            postId,
            copy.title || chosenArticle.title,
            content,
            JSON.stringify(hashtags),
            JSON.stringify(mediaUrls),
            JSON.stringify(target.mediaItems),
            JSON.stringify(target.platformConfig),
            distributionGroupId,
            chosenArticle.id,
            chosenArticle.article_url,
            chosenArticle.title,
            chosenArticle.summary,
            chosenArticle.image_url,
            target.account.id,
            target.platform,
            postStatus,
            false,
            !isAutoApproved,
            isAutoApproved ? approvalByPolicy : null,
            isAutoApproved ? nowIso : null,
            scheduledAt,
            true,
            targetDate,
            slotTime,
            false,
            chosenCategory,
            chosenIsRwanda,
            approvalPolicy,
            approvalReason,
            idempotencyKey,
            actorEmail,
            nowIso,
            nowIso
          ]
        );
        await tx.run(
          `UPDATE auto_publish_slots SET post_id = ?, updated_at = ?
           WHERE schedule_date = ? AND slot_index = ? AND account_id = ? AND status <> 'cancelled'`,
          [postId, nowIso, targetDate, slotIndex, target.account.id]
        );
        await tx.run(`UPDATE news_articles SET status = 'drafted' WHERE id = ? AND status = 'new'`, [
          chosenArticle.id
        ]);
        return true;
      });
      if (insertedPost) {
        postedArticleAccounts.add(`${chosenArticle.id}:${target.account.id}`);
        createdPosts += 1;
        if (isAutoApproved) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: "post.auto_approved",
            resourceType: "post",
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Category=${chosenCategory}; Rwanda=${chosenIsRwanda}; Reason=${approvalReason}`
          });
        } else if (config.approvalMode === "automatic" && factuality.requiresManualReview) {
          await recordAuditLog({
            actorId,
            actorEmail,
            action: "post.auto_approval_held",
            resourceType: "post",
            resourceId: postId,
            details: `Policy=${approvalPolicy}; Reason=${approvalReason}`
          });
        }
      }
    }
    for (const skipped of skippedTargets) {
      await db.run(
        `INSERT INTO auto_publish_slots (
           id, schedule_date, slot_index, slot_time, scheduled_at,
           article_id, article_title, post_id, account_id, platform,
           status, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'skipped', ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        [
          crypto5.randomUUID(),
          targetDate,
          slotIndex,
          slotTime,
          scheduledAt,
          chosenArticle.id,
          chosenArticle.title,
          skipped.account.id,
          skipped.platform,
          skipped.reason,
          nowIso,
          nowIso
        ]
      );
      skippedDestinations += 1;
    }
  }
  return {
    scheduleDate: targetDate,
    plannedSlots,
    createdPosts,
    skippedSlots,
    skippedDestinations
  };
}
async function planDailyAutoPublish(options = {}) {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const referenceDate = options.referenceDate ?? /* @__PURE__ */ new Date();
  const zonedNow = getZonedDateAndTimeParts(referenceDate, config.timezone);
  const todayInZone = zonedNow.date;
  if (!config.enabled && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: "Auto-publishing is disabled."
    };
  }
  if (config.paused && !options.allowWhenDisabled) {
    return {
      scheduleDate: options.scheduleDate || todayInZone,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: "Auto-publishing is currently paused."
    };
  }
  const slotTimes = resolveEffectiveSlotTimes(
    config.scheduleTimes,
    config.dailyTarget,
    config.publishIntervalMinutes
  );
  let targetDate = options.scheduleDate || todayInZone;
  let lookaheadTomorrowDate = null;
  if (!options.scheduleDate && !options.includePastSlots) {
    const lastTime = slotTimes[slotTimes.length - 1];
    const lastIso = zonedLocalToUtcIso(todayInZone, lastTime, config.timezone);
    if (new Date(lastIso).getTime() < referenceDate.getTime() - 5 * 60 * 1e3) {
      targetDate = addDaysToDateStr(todayInZone, 1);
    } else {
      const remainingFutureSlots = slotTimes.filter((t) => {
        const iso = zonedLocalToUtcIso(todayInZone, t, config.timezone);
        return new Date(iso).getTime() >= referenceDate.getTime() - 5 * 60 * 1e3;
      });
      if (remainingFutureSlots.length <= 4 || zonedNow.time >= "22:00") {
        lookaheadTomorrowDate = addDaysToDateStr(todayInZone, 1);
      }
    }
  }
  if (config.selectedAccountIds.length === 0) {
    const errMsg = "Select at least one connected social account before running automatic publishing.";
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, (/* @__PURE__ */ new Date()).toISOString(), (/* @__PURE__ */ new Date()).toISOString()]
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg
    };
  }
  const placeholders = config.selectedAccountIds.map(() => "?").join(",");
  const accounts = await db.query(
    `SELECT id, platform, display_name, status
     FROM social_accounts
     WHERE id IN (${placeholders}) AND status = 'connected'`,
    config.selectedAccountIds
  );
  if (accounts.length === 0) {
    const errMsg = "None of the selected participating accounts are currently connected. Reconnect an account in Accounts & Setup.";
    await db.run(
      `UPDATE auto_publish_config SET last_error = ?, last_run_at = ?, updated_at = ? WHERE id = 'default'`,
      [errMsg, (/* @__PURE__ */ new Date()).toISOString(), (/* @__PURE__ */ new Date()).toISOString()]
    );
    return {
      scheduleDate: targetDate,
      plannedSlots: 0,
      createdPosts: 0,
      skippedSlots: 0,
      skippedDestinations: 0,
      reason: errMsg
    };
  }
  const countArticlesRow = await db.get(
    `SELECT COUNT(*) as cnt FROM news_articles WHERE status <> 'ignored' AND archived_at IS NULL`
  );
  if (options.forceSyncNews || Number(countArticlesRow?.cnt ?? 0) < Math.min(30, slotTimes.length)) {
    try {
      await syncNewsPlusArticles(50, config.approvedRssFeeds);
    } catch {
    }
  }
  const articles = await db.query(
    `SELECT id, external_id, title, article_url, original_url, summary, image_url,
            category, region, publisher_name, published_at, fetched_at,
            editorial_category, is_rwanda, rwanda_confidence, normalized_url, normalized_title
     FROM news_articles
     WHERE status <> 'ignored' AND archived_at IS NULL
     ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
     LIMIT 300`
  );
  const cooldownCutoffIso = new Date(
    referenceDate.getTime() - config.duplicateCooldownHours * 36e5
  ).toISOString();
  const existingPostsRows = await db.query(
    `SELECT article_id, account_id, platform, article_url, article_title, title, article_summary,
            editorial_category, is_rwanda, created_at, published_at
     FROM posts
     WHERE status <> 'cancelled'
       AND archived_at IS NULL
       AND (
         created_at >= ?
         OR published_at >= ?
         OR status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'publishing')
       )
     ORDER BY COALESCE(published_at, created_at) DESC
     LIMIT 1000`,
    [cooldownCutoffIso, cooldownCutoffIso]
  );
  const postedArticleAccounts = /* @__PURE__ */ new Set();
  const candidateIds = articles.map((a) => a.id).filter(Boolean);
  if (candidateIds.length > 0) {
    const idPlaceholders = candidateIds.map(() => "?").join(",");
    const existingPairs = await db.query(
      `SELECT DISTINCT article_id, account_id
       FROM posts
       WHERE status <> 'cancelled'
         AND article_id IN (${idPlaceholders})
         AND account_id IS NOT NULL`,
      candidateIds
    );
    for (const pair of existingPairs) {
      if (pair.article_id && pair.account_id) {
        postedArticleAccounts.add(`${pair.article_id}:${pair.account_id}`);
      }
    }
  }
  const recentCooldownPosts = [];
  for (const r of existingPostsRows) {
    if (r.article_id && r.account_id) {
      postedArticleAccounts.add(`${r.article_id}:${r.account_id}`);
    }
    const activityTs = r.published_at || r.created_at;
    if (!activityTs || activityTs >= cooldownCutoffIso) {
      recentCooldownPosts.push({
        article_id: r.article_id,
        account_id: r.account_id,
        article_url: r.article_url || "",
        article_title: r.article_title || "",
        title: r.title || "",
        article_summary: r.article_summary || "",
        editorial_category: r.editorial_category,
        is_rwanda: r.is_rwanda
      });
    }
  }
  const coverage = await computeEditorialCoverageMetrics(db, referenceDate, config);
  const categoryCounts = {
    sports: 0,
    entertainment: 0,
    politics: 0,
    business_tech: 0,
    other: 0
  };
  for (const item of coverage.topicDistribution) {
    categoryCounts[item.category] = item.publishedCount;
  }
  const actorId = options.actor?.id || "system-worker";
  const actorEmail = options.actor?.email || "scheduler@newsplus.ink";
  const usedNormalizedUrlsInRun = /* @__PURE__ */ new Set();
  const usedTitlesInRun = [];
  const primaryResult = await planForSingleDate({
    db,
    config,
    targetDate,
    slotTimes,
    accounts,
    referenceDate,
    includePastSlots: Boolean(options.includePastSlots),
    actorId,
    actorEmail,
    articles,
    recentCooldownPosts,
    postedArticleAccounts,
    usedNormalizedUrlsInRun,
    usedTitlesInRun,
    baselineWindowTotal: coverage.rwandaCoverage.totalPublished + coverage.rwandaCoverage.plannedTotalToday,
    baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
    baselineCategoryCounts: categoryCounts
  });
  if (lookaheadTomorrowDate) {
    await planForSingleDate({
      db,
      config,
      targetDate: lookaheadTomorrowDate,
      slotTimes,
      accounts,
      referenceDate,
      includePastSlots: false,
      actorId,
      actorEmail,
      articles,
      recentCooldownPosts,
      postedArticleAccounts,
      usedNormalizedUrlsInRun,
      usedTitlesInRun,
      baselineWindowTotal: coverage.rwandaCoverage.totalPublished + coverage.rwandaCoverage.plannedTotalToday + primaryResult.plannedSlots,
      baselineWindowRwanda: coverage.rwandaCoverage.rwandaPublished + coverage.rwandaCoverage.plannedRwandaToday,
      baselineCategoryCounts: categoryCounts
    });
  }
  const doneNow = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `UPDATE auto_publish_config
     SET last_planned_date = ?, last_run_at = ?, last_error = '', updated_at = ?
     WHERE id = 'default'`,
    [targetDate, doneNow, doneNow]
  );
  if (primaryResult.plannedSlots > 0 || primaryResult.createdPosts > 0) {
    await recordAuditLog({
      actorId,
      actorEmail,
      action: "auto_publish.daily_planned",
      resourceType: "auto_publish_config",
      resourceId: targetDate,
      details: `Planned ${primaryResult.plannedSlots} slots (${primaryResult.createdPosts} posts, ${primaryResult.skippedSlots} skipped slots, ${primaryResult.skippedDestinations} skipped destinations) for ${targetDate} (${config.timezone})`
    });
  }
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
  return primaryResult;
}
async function getAutoPublishDashboardStatus(scheduleDateOverride, referenceDate) {
  const db = await getDb();
  const config = await getAutoPublishConfig();
  const now = referenceDate ?? /* @__PURE__ */ new Date();
  const todayInZone = getZonedDateAndTimeParts(now, config.timezone).date;
  const scheduleDate = scheduleDateOverride || todayInZone;
  let participatingAccounts = [];
  if (config.selectedAccountIds.length > 0) {
    const placeholders = config.selectedAccountIds.map(() => "?").join(",");
    const accRows = await db.query(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts
       WHERE id IN (${placeholders})
       ORDER BY platform ASC, display_name ASC`,
      config.selectedAccountIds
    );
    participatingAccounts = accRows.map((row) => {
      const platform = isValidSocialPlatform(row["platform"]) ? row["platform"] : "linkedin";
      let metadata = {};
      try {
        metadata = JSON.parse(String(row["metadata_json"] || "{}"));
      } catch {
        metadata = {};
      }
      return {
        id: String(row["id"]),
        platform,
        accountType: String(row["account_type"] || "personal"),
        platformAccountId: String(row["platform_account_id"] || ""),
        profileUrl: String(row["profile_url"] || ""),
        displayName: String(row["display_name"] || ""),
        email: String(row["email"] || ""),
        avatarUrl: String(row["avatar_url"] || ""),
        scopes: String(row["scopes"] || ""),
        status: String(row["status"] || "disconnected"),
        tokenExpiresAt: row["token_expires_at"] ? String(row["token_expires_at"]) : null,
        hasRefreshToken: Boolean(row["encrypted_refresh_token"]),
        metadata,
        parentAccountId: row["parent_account_id"] ? String(row["parent_account_id"]) : null,
        createdAt: String(row["created_at"] || ""),
        updatedAt: String(row["updated_at"] || "")
      };
    });
  }
  const slotRows = await db.query(
    `SELECT s.*,
            sa.display_name as account_name,
            p.status as post_status,
            p.is_paused as post_is_paused,
            p.retry_count as post_retry_count,
            p.error_message as post_error_message,
            p.platform_url as post_platform_url,
            p.editorial_category as post_editorial_category,
            p.is_rwanda as post_is_rwanda,
            p.approval_policy as post_approval_policy,
            p.approval_reason as post_approval_reason
     FROM auto_publish_slots s
     LEFT JOIN social_accounts sa ON sa.id = s.account_id
     LEFT JOIN posts p ON p.id = s.post_id
     WHERE s.schedule_date = ?
     ORDER BY s.slot_index ASC, s.created_at ASC`,
    [scheduleDate]
  );
  const todaySlots = slotRows.map((r) => {
    const platform = isValidSocialPlatform(r["platform"]) ? r["platform"] : "linkedin";
    const postStatus = r["post_status"] ? String(r["post_status"]) : void 0;
    const isPaused = Boolean(r["post_is_paused"]) || config.paused;
    let derivedStatus = String(r["status"]);
    if (postStatus === "published") derivedStatus = "published";
    else if (postStatus === "failed") derivedStatus = "failed";
    else if (postStatus === "cancelled") derivedStatus = "cancelled";
    else if (postStatus && isPaused && derivedStatus !== "skipped") derivedStatus = "paused";
    else if (postStatus === "scheduled" || postStatus === "approved" || postStatus === "publishing") {
      derivedStatus = "scheduled";
    } else if (postStatus === "pending_approval" || postStatus === "draft") {
      derivedStatus = "pending_approval";
    }
    return {
      id: String(r["id"]),
      scheduleDate: String(r["schedule_date"]),
      slotIndex: Number(r["slot_index"] ?? 0),
      slotTime: String(r["slot_time"] || ""),
      scheduledAt: String(r["scheduled_at"] || ""),
      articleId: r["article_id"] ? String(r["article_id"]) : null,
      articleTitle: String(r["article_title"] || ""),
      postId: r["post_id"] ? String(r["post_id"]) : null,
      accountId: r["account_id"] ? String(r["account_id"]) : null,
      accountName: String(r["account_name"] || ""),
      platform,
      status: derivedStatus,
      postStatus,
      isPaused: Boolean(r["post_is_paused"]),
      retryCount: Number(r["post_retry_count"] ?? 0),
      errorMessage: String(r["post_error_message"] || r["reason"] || ""),
      platformUrl: String(r["post_platform_url"] || ""),
      editorialCategory: r["post_editorial_category"] ? String(r["post_editorial_category"]) : void 0,
      isRwanda: r["post_is_rwanda"] !== null && r["post_is_rwanda"] !== void 0 ? Boolean(r["post_is_rwanda"]) : void 0,
      approvalPolicy: r["post_approval_policy"] ? String(r["post_approval_policy"]) : void 0,
      approvalReason: r["post_approval_reason"] ? String(r["post_approval_reason"]) : void 0,
      reason: String(r["reason"] || ""),
      createdAt: String(r["created_at"] || ""),
      updatedAt: String(r["updated_at"] || "")
    };
  });
  const activeJobs = todaySlots.filter((s) => s.postId && s.status !== "cancelled");
  const plannedArticleSet = new Set(
    todaySlots.filter((s) => s.articleId && s.status !== "skipped" && s.status !== "cancelled").map((s) => s.articleId)
  );
  const upcomingRow = await db.get(
    `SELECT scheduled_at, auto_slot_time
     FROM posts
     WHERE auto_scheduled = ?
       AND status IN ('scheduled', 'pending_approval')
       AND archived_at IS NULL
       AND is_paused = ?
       AND scheduled_at IS NOT NULL
     ORDER BY scheduled_at ASC
     LIMIT 1`,
    [true, false]
  );
  const nextScheduledSlot = todaySlots.filter((s) => (s.status === "scheduled" || s.status === "pending_approval") && s.scheduledAt).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
  const remainingQueueRow = await db.get(
    `SELECT COUNT(*) as cnt
     FROM posts
     WHERE auto_scheduled = ?
       AND archived_at IS NULL
       AND status IN ('scheduled', 'pending_approval')`,
    [true]
  );
  const lastPublishedRow = await db.get(
    `SELECT published_at
     FROM publishing_history
     WHERE status = 'published'
     ORDER BY published_at DESC
     LIMIT 1`
  );
  const todayStartIso = zonedLocalToUtcIso(todayInZone, "00:00", config.timezone);
  const fetchedTodayRow = await db.get(
    `SELECT COUNT(*) as cnt
     FROM news_articles
     WHERE fetched_at >= ?`,
    [todayStartIso]
  );
  const activeLocksRow = await db.get(
    `SELECT COUNT(*) as cnt FROM worker_locks WHERE expires_at > ?`,
    [now.toISOString()]
  );
  const coverage = await computeEditorialCoverageMetrics(db, now, config);
  const historyRows = await db.query(
    `SELECT ph.*
     FROM publishing_history ph
     JOIN posts p ON p.id = ph.post_id
     WHERE p.auto_scheduled = ?
     ORDER BY ph.published_at DESC
     LIMIT 12`,
    [true]
  );
  const recentHistory = historyRows.map((r) => ({
    id: String(r["id"]),
    postId: String(r["post_id"]),
    accountId: r["account_id"] ? String(r["account_id"]) : null,
    platform: String(r["platform"]),
    accountName: String(r["account_name"] || ""),
    postContent: String(r["post_content"] || ""),
    articleUrl: String(r["article_url"] || ""),
    articleTitle: String(r["article_title"] || ""),
    status: String(r["status"]),
    platformPostId: String(r["platform_post_id"] || ""),
    platformUrl: String(r["platform_url"] || ""),
    errorDetails: String(r["error_details"] || ""),
    approvedBy: String(r["approved_by"] || ""),
    publishedAt: String(r["published_at"] || ""),
    createdAt: String(r["created_at"] || "")
  }));
  let workerHealthStatus = "idle";
  let workerHealthMsg = "Worker ready.";
  if (!config.enabled) {
    workerHealthStatus = "disabled";
    workerHealthMsg = "Automatic publishing is turned off.";
  } else if (config.paused) {
    workerHealthStatus = "paused";
    workerHealthMsg = "Automatic publishing is paused globally; queued posts are preserved.";
  } else if (config.lastError) {
    workerHealthStatus = "attention";
    workerHealthMsg = config.lastError;
  } else if (config.lastWorkerTickAt) {
    const tickAgeMin = (now.getTime() - new Date(config.lastWorkerTickAt).getTime()) / 6e4;
    if (tickAgeMin <= 10) {
      workerHealthStatus = "healthy";
      workerHealthMsg = `Healthy \xB7 ${config.publishIntervalMinutes}-min schedule active`;
    } else {
      workerHealthStatus = "attention";
      workerHealthMsg = `Last worker heartbeat was ${Math.round(tickAgeMin)} min ago.`;
    }
  } else {
    workerHealthStatus = "healthy";
    workerHealthMsg = "Configured for 24/7 autonomous execution.";
  }
  return {
    config,
    scheduleDate,
    nextPublicationAt: upcomingRow?.scheduled_at ?? nextScheduledSlot?.scheduledAt ?? null,
    nextSlotTime: upcomingRow?.auto_slot_time || nextScheduledSlot?.slotTime || null,
    lastSuccessfulPublicationAt: lastPublishedRow?.published_at ?? config.lastPublishedAt ?? null,
    articlesFetchedToday: Number(fetchedTodayRow?.cnt ?? 0),
    summary: {
      dailyTarget: config.dailyTarget,
      plannedArticlesToday: plannedArticleSet.size,
      totalJobsToday: activeJobs.length,
      publishedToday: activeJobs.filter((s) => s.status === "published").length,
      scheduledToday: activeJobs.filter((s) => s.status === "scheduled").length,
      pendingApprovalToday: activeJobs.filter((s) => s.status === "pending_approval").length,
      pausedToday: activeJobs.filter((s) => s.status === "paused").length,
      failedToday: activeJobs.filter((s) => s.status === "failed").length,
      retryingToday: activeJobs.filter((s) => s.status === "scheduled" && (s.retryCount ?? 0) > 0).length,
      skippedToday: todaySlots.filter((s) => s.status === "skipped").length,
      remainingQueue: Number(remainingQueueRow?.cnt ?? 0)
    },
    rwandaCoverage: coverage.rwandaCoverage,
    topicDistribution: coverage.topicDistribution,
    workerHealth: {
      status: workerHealthStatus,
      lastTickAt: config.lastWorkerTickAt,
      lastRunAt: config.lastRunAt,
      lastPublishedAt: lastPublishedRow?.published_at ?? config.lastPublishedAt ?? null,
      lastError: config.lastError,
      activeLocks: Number(activeLocksRow?.cnt ?? 0),
      message: workerHealthMsg
    },
    participatingAccounts,
    todaySlots,
    recentHistory
  };
}

// server/publisher.ts
var UPLOADS_DIR = path4.resolve(process.cwd(), "data", "uploads");
var DEFAULT_PUBLISH_LEASE_MS = 12e4;
var PUBLISH_HEARTBEAT_INTERVAL_MS = 3e4;
var refreshMutexes = /* @__PURE__ */ new Map();
async function withAccountRefreshLock(accountId, fn) {
  const prev = refreshMutexes.get(accountId) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  refreshMutexes.set(accountId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (refreshMutexes.get(accountId) === chained) {
      refreshMutexes.delete(accountId);
    }
  }
}
function getUploadsDir() {
  if (!fs3.existsSync(UPLOADS_DIR)) {
    fs3.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
}
function validateMediaMagicBytes(buffer, expectedExt) {
  if (!buffer || buffer.byteLength < 4) return false;
  switch (expectedExt) {
    case ".jpg":
      return buffer.byteLength >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
    case ".png":
      return buffer.byteLength >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10;
    case ".gif": {
      if (buffer.byteLength < 6) return false;
      const sig = buffer.subarray(0, 6).toString("ascii");
      return sig === "GIF87a" || sig === "GIF89a";
    }
    case ".webp":
      return buffer.byteLength >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    case ".mp4":
      return buffer.byteLength >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp";
    case ".mov": {
      if (buffer.byteLength < 8) return false;
      const box = buffer.subarray(4, 8).toString("ascii");
      return box === "ftyp" || box === "moov" || box === "wide" || box === "mdat" || box === "free";
    }
    case ".webm":
      return buffer.byteLength >= 4 && buffer[0] === 26 && buffer[1] === 69 && buffer[2] === 223 && buffer[3] === 163;
    default:
      return false;
  }
}
function detectImageMimeFromMagicBytes(buffer) {
  if (!buffer || buffer.byteLength < 4) return null;
  if (validateMediaMagicBytes(buffer, ".jpg")) return "image/jpeg";
  if (validateMediaMagicBytes(buffer, ".png")) return "image/png";
  if (validateMediaMagicBytes(buffer, ".gif")) return "image/gif";
  if (validateMediaMagicBytes(buffer, ".webp")) return "image/webp";
  return null;
}
async function cleanupUnusedUploads(options = {}) {
  const minAgeMs = Math.max(options.minAgeMs ?? 24 * 60 * 60 * 1e3, 0);
  const uploadsDir = getUploadsDir();
  const entries = fs3.readdirSync(uploadsDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  if (files.length === 0) return { scanned: 0, deleted: [], reclaimedBytes: 0 };
  const db = await getDb();
  const rows = await db.query(
    `SELECT media_urls_json, media_items_json, article_image_url
     FROM posts
     WHERE status <> 'cancelled' OR archived_at IS NOT NULL`
  );
  const articleRows = await db.query(
    `SELECT image_url FROM news_articles WHERE image_url LIKE '/api/uploads/%'`
  );
  const referenced = /* @__PURE__ */ new Set();
  const recordUrl = (u) => {
    if (typeof u === "string" && u.startsWith("/api/uploads/")) {
      const base = u.slice("/api/uploads/".length).split("?")[0];
      if (/^[a-zA-Z0-9._-]+$/.test(base)) referenced.add(base);
    }
  };
  for (const row of rows) {
    try {
      const urls = JSON.parse(row.media_urls_json || "[]");
      if (Array.isArray(urls)) urls.forEach(recordUrl);
    } catch {
    }
    try {
      const items = JSON.parse(row.media_items_json || "[]");
      if (Array.isArray(items)) items.forEach((it) => it?.url && recordUrl(it.url));
    } catch {
    }
    if (row.article_image_url) {
      recordUrl(row.article_image_url);
    }
  }
  for (const art of articleRows) {
    if (art.image_url) recordUrl(art.image_url);
  }
  const cutoffMs = Date.now() - minAgeMs;
  const deleted = [];
  let reclaimedBytes = 0;
  for (const file of files) {
    if (referenced.has(file)) continue;
    const resolved = path4.resolve(uploadsDir, file);
    if (!resolved.startsWith(uploadsDir + path4.sep)) continue;
    try {
      const stat = fs3.statSync(resolved);
      if (stat.mtimeMs <= cutoffMs) {
        fs3.unlinkSync(resolved);
        deleted.push(file);
        reclaimedBytes += stat.size;
      }
    } catch {
    }
  }
  return { scanned: files.length, deleted, reclaimedBytes };
}
async function loadAppSettings() {
  const db = await getDb();
  const rows = await db.query("SELECT key, value FROM app_settings");
  const map = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return {
    require_approval_for_all: map["require_approval_for_all"] !== "false",
    require_approval_for_ai: map["require_approval_for_ai"] !== "false",
    auto_fetch_newsplus: map["auto_fetch_newsplus"] !== "false",
    auto_draft_top_articles: map["auto_draft_top_articles"] === "true",
    default_timezone: map["default_timezone"] || "Africa/Kigali",
    target_linkedin_profile_url: map["target_linkedin_profile_url"] || "https://www.linkedin.com/in/musonijulius/"
  };
}
function extensionToMimeType(ext) {
  switch (ext.toLowerCase()) {
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".mp4":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    case ".m4v":
      return "video/mp4";
    default:
      return "image/jpeg";
  }
}
function loadLocalUploadBuffer(mediaUrl) {
  const prefix = "/api/uploads/";
  if (!mediaUrl.startsWith(prefix)) return null;
  const filename = mediaUrl.slice(prefix.length);
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const baseDir = getUploadsDir();
  const resolved = path4.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path4.sep) || !fs3.existsSync(resolved)) {
    return null;
  }
  const buffer = fs3.readFileSync(resolved);
  const mimeType = extensionToMimeType(path4.extname(filename));
  const kind = inferMediaKind(filename, mimeType);
  return { buffer, mimeType, fileName: filename, kind };
}
async function fetchExternalMediaBuffer(url, maxBytes = 100 * 1024 * 1024, options = {}) {
  try {
    validateExternalHttpUrl(url);
    const acceptHeader = options.imageOnly || options.linkedInCompatibleImageOnly ? "image/jpeg,image/png,image/gif,*/*;q=0.5" : "image/jpeg,image/png,image/gif,video/mp4,video/quicktime,*/*;q=0.5";
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(3e4),
      headers: {
        Accept: acceptHeader,
        "User-Agent": "NewsPlusSocialPublisher/2.0 (+https://publisher.newsplus.ink)"
      }
    });
    if (!resp.ok) return null;
    const contentLength = Number(resp.headers.get("content-length") || "0");
    if (contentLength > maxBytes) return null;
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxBytes) return null;
    const buffer = Buffer.from(arrayBuf);
    const rawContentType = (resp.headers.get("content-type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
    const detectedImageMime = detectImageMimeFromMagicBytes(buffer);
    if (options.linkedInCompatibleImageOnly) {
      if (detectedImageMime === "image/jpeg" || detectedImageMime === "image/png" || detectedImageMime === "image/gif") {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }
    if (options.imageOnly) {
      if (detectedImageMime) {
        return { buffer, mimeType: detectedImageMime };
      }
      return null;
    }
    if (detectedImageMime) {
      return { buffer, mimeType: detectedImageMime };
    }
    if (rawContentType.startsWith("text/") || rawContentType === "application/json" || rawContentType === "application/xml" || rawContentType === "application/xhtml+xml") {
      return null;
    }
    const mimeType = rawContentType === "image/jpg" ? "image/jpeg" : rawContentType;
    return { buffer, mimeType };
  } catch {
    return null;
  }
}
async function executePublishPost(postId, actor, options = {}) {
  const db = await getDb();
  const settings = await loadAppSettings();
  const leaseMs = Math.max(options.leaseMs ?? DEFAULT_PUBLISH_LEASE_MS, 500);
  const heartbeatIntervalMs = Math.max(
    options.heartbeatIntervalMs ?? PUBLISH_HEARTBEAT_INTERVAL_MS,
    100
  );
  const post = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
  if (!post) {
    return { ok: false, postId, error: "Post not found." };
  }
  const platform = isValidSocialPlatform(post.platform) ? post.platform : "linkedin";
  const spec = getPlatformSpec(platform);
  const adapter = getPlatformAdapter(platform);
  const approvalCheck = validateApprovalForPublish(
    {
      aiGenerated: Boolean(post.ai_generated),
      approvalRequired: Boolean(post.approval_required),
      approvedBy: post.approved_by,
      approvedAt: post.approved_at,
      status: post.status
    },
    settings
  );
  if (!approvalCheck.ok) {
    return { ok: false, postId, error: approvalCheck.reason };
  }
  const account = post.account_id ? await db.get("SELECT * FROM social_accounts WHERE id = ?", [post.account_id]) : post.article_id ? await db.get(
    `SELECT sa.*
           FROM social_accounts sa
           WHERE sa.platform = ?
             AND sa.status = 'connected'
             AND NOT EXISTS (
               SELECT 1 FROM posts p2
               WHERE p2.article_id = ?
                 AND p2.account_id = sa.id
                 AND p2.status <> 'cancelled'
                 AND p2.id <> ?
             )
           ORDER BY sa.updated_at DESC
           LIMIT 1`,
    [platform, post.article_id, post.id]
  ) : await db.get(
    `SELECT * FROM social_accounts WHERE platform = ? AND status = 'connected' ORDER BY updated_at DESC LIMIT 1`,
    [platform]
  );
  if (!account || account.status === "disconnected") {
    return {
      ok: false,
      postId,
      error: `No connected ${spec.label} account. Connect ${spec.label} in Accounts & Setup before publishing.`
    };
  }
  if (account.platform !== platform) {
    return {
      ok: false,
      postId,
      error: `Selected account belongs to ${account.platform}, but this post targets ${spec.label}.`
    };
  }
  if (account.status === "expired") {
    return {
      ok: false,
      postId,
      error: `${spec.label} access token has expired. Reconnect your ${spec.label} account to resume publishing.`
    };
  }
  const lockToken = crypto6.randomUUID();
  const lockOwner = `${os.hostname()}:${process.pid}`;
  const acquiredAt = /* @__PURE__ */ new Date();
  const lockRes = await db.run(
    `UPDATE posts
     SET status = 'publishing',
         publish_lock_token = ?,
         publish_lock_owner = ?,
         publish_lock_heartbeat_at = ?,
         publish_lock_expires_at = ?,
         updated_at = ?
     WHERE id = ?
       AND status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'failed')
       AND publish_lock_token = ''`,
    [
      lockToken,
      lockOwner,
      acquiredAt.toISOString(),
      new Date(acquiredAt.getTime() + leaseMs).toISOString(),
      acquiredAt.toISOString(),
      postId
    ]
  );
  if (lockRes.changes === 0) {
    return {
      ok: false,
      postId,
      error: "Post is already publishing or has already been published."
    };
  }
  const renewLease = async () => {
    const beatAt = /* @__PURE__ */ new Date();
    const res = await db.run(
      `UPDATE posts
       SET publish_lock_heartbeat_at = ?,
           publish_lock_expires_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        beatAt.toISOString(),
        new Date(beatAt.getTime() + leaseMs).toISOString(),
        beatAt.toISOString(),
        postId,
        lockToken
      ]
    );
    return res.changes > 0;
  };
  const heartbeatTimer = setInterval(() => {
    void renewLease().catch(() => {
    });
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();
  try {
    let accessToken = "";
    try {
      accessToken = decryptSecret(account.encrypted_access_token);
    } catch {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        "Stored OAuth token could not be decrypted."
      );
      return { ok: false, postId, error: "Stored OAuth token could not be decrypted." };
    }
    if (account.token_expires_at && new Date(account.token_expires_at).getTime() <= Date.now() + 5 * 60 * 1e3) {
      const refreshOutcome = await withAccountRefreshLock(account.id, async () => {
        const latest = await db.get(
          `SELECT encrypted_access_token, encrypted_refresh_token, token_expires_at, status
           FROM social_accounts WHERE id = ?`,
          [account.id]
        );
        if (!latest || latest.status === "disconnected") {
          return {
            ok: false,
            error: `No connected ${spec.label} account. Reconnect ${spec.label} in Accounts & Setup.`
          };
        }
        if (latest.status === "connected" && latest.token_expires_at && new Date(latest.token_expires_at).getTime() > Date.now() + 5 * 60 * 1e3) {
          return {
            ok: true,
            accessToken: decryptSecret(latest.encrypted_access_token)
          };
        }
        const refreshEnc = latest.encrypted_refresh_token || account.encrypted_refresh_token;
        if (refreshEnc && adapter.refreshAccessToken) {
          try {
            const refreshPlain = decryptSecret(refreshEnc);
            const refreshed = await adapter.refreshAccessToken(refreshPlain);
            const newExpires = refreshed.expiresInSec ? new Date(Date.now() + refreshed.expiresInSec * 1e3).toISOString() : null;
            await db.run(
              `UPDATE social_accounts
               SET encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?, status = 'connected', updated_at = ?
               WHERE id = ?`,
              [
                encryptSecret(refreshed.accessToken),
                refreshed.refreshToken ? encryptSecret(refreshed.refreshToken) : refreshEnc,
                newExpires,
                (/* @__PURE__ */ new Date()).toISOString(),
                account.id
              ]
            );
            return { ok: true, accessToken: refreshed.accessToken };
          } catch {
            await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
              (/* @__PURE__ */ new Date()).toISOString(),
              account.id
            ]);
            return {
              ok: false,
              error: `${spec.label} access token expired and refresh failed. Please reconnect ${spec.label}.`
            };
          }
        }
        await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
          (/* @__PURE__ */ new Date()).toISOString(),
          account.id
        ]);
        return {
          ok: false,
          error: `${spec.label} access token expired. Please reconnect your ${spec.label} account.`
        };
      });
      if (!refreshOutcome.ok) {
        await markPublishFailure(
          db,
          { ...post, platform },
          account,
          actor,
          lockToken,
          refreshOutcome.error
        );
        return { ok: false, postId, error: refreshOutcome.error };
      }
      accessToken = refreshOutcome.accessToken;
    }
    let hashtags = [];
    let mediaUrls = [];
    let rawMediaItems = [];
    let platformConfig = {};
    let accountMetadata = {};
    try {
      hashtags = JSON.parse(post.hashtags_json || "[]");
    } catch {
      hashtags = [];
    }
    try {
      mediaUrls = JSON.parse(post.media_urls_json || "[]");
    } catch {
      mediaUrls = [];
    }
    try {
      rawMediaItems = JSON.parse(post.media_items_json || "[]");
    } catch {
      rawMediaItems = [];
    }
    try {
      platformConfig = JSON.parse(post.platform_config_json || "{}");
    } catch {
      platformConfig = {};
    }
    try {
      accountMetadata = JSON.parse(account.metadata_json || "{}");
    } catch {
      accountMetadata = {};
    }
    const mediaItems = normalizeMediaItems(mediaUrls, rawMediaItems);
    const platformCheck = validatePostForPlatform(
      {
        platform,
        title: post.title,
        content: post.content,
        hashtags,
        mediaItems,
        articleUrl: post.article_url,
        platformConfig
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited()
      }
    );
    if (!platformCheck.ok) {
      await markPublishFailure(
        db,
        { ...post, platform },
        account,
        actor,
        lockToken,
        platformCheck.reason
      );
      return { ok: false, postId, error: platformCheck.reason };
    }
    const formatted = formatPlatformContent(platform, {
      content: post.content,
      hashtags,
      articleUrl: post.article_url,
      title: platformConfig.youtubeTitle || post.title
    });
    const mediaPayloads = [];
    for (const item of mediaItems.slice(0, 35)) {
      const local = loadLocalUploadBuffer(item.url);
      if (local) {
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || local.kind,
          mimeType: item.mimeType || local.mimeType,
          buffer: local.buffer,
          fileName: item.fileName || local.fileName,
          publicFetchUrl: buildSignedMediaUrl(local.fileName, 1800),
          altText: post.title || `${spec.label} attachment`
        });
        continue;
      }
      if (item.url.startsWith("http://") || item.url.startsWith("https://")) {
        const fetched = await fetchExternalMediaBuffer(
          item.url,
          Math.max(spec.mediaLimits.maxVideoSizeMb, spec.mediaLimits.maxImageSizeMb) * 1024 * 1024
        );
        const resolvedMime = item.mimeType || fetched?.mimeType || (item.kind === "video" ? "video/mp4" : "image/jpeg");
        const resolvedKind = inferMediaKind(item.url, resolvedMime);
        mediaPayloads.push({
          url: item.url,
          kind: item.kind || resolvedKind,
          mimeType: resolvedMime,
          buffer: fetched?.buffer,
          fileName: item.fileName,
          publicFetchUrl: item.url,
          altText: post.title || `${spec.label} attachment`
        });
      }
    }
    let articleThumbnail;
    if (mediaPayloads.length === 0 && post.article_url) {
      let resolvedArticleImageUrl = post.article_image_url || "";
      if (!resolvedArticleImageUrl && post.article_id) {
        const linkedArticle = await db.get(
          `SELECT image_url FROM news_articles WHERE id = ?`,
          [post.article_id]
        );
        if (linkedArticle?.image_url) {
          resolvedArticleImageUrl = linkedArticle.image_url;
        }
      }
      if (resolvedArticleImageUrl) {
        if (resolvedArticleImageUrl.startsWith("/api/uploads/")) {
          const localThumb = loadLocalUploadBuffer(resolvedArticleImageUrl);
          if (localThumb && localThumb.kind === "image") {
            articleThumbnail = { buffer: localThumb.buffer, mimeType: localThumb.mimeType };
          }
        } else {
          const fetchedThumb = await fetchExternalMediaBuffer(resolvedArticleImageUrl, 8 * 1024 * 1024, {
            imageOnly: true,
            linkedInCompatibleImageOnly: platform === "linkedin"
          });
          if (fetchedThumb && fetchedThumb.mimeType.startsWith("image/")) {
            articleThumbnail = fetchedThumb;
          }
        }
      }
    }
    const lockActive = await renewLease();
    if (!lockActive) {
      return {
        ok: false,
        postId,
        error: `Publishing lease expired or was reclaimed before ${spec.label} request was sent.`
      };
    }
    const result = await adapter.publish({
      accessToken,
      account: {
        id: account.id,
        platformAccountId: account.platform_account_id,
        displayName: account.display_name,
        metadata: accountMetadata
      },
      title: formatted.title || post.title || post.article_title || "News+ Update",
      formattedText: formatted.text,
      hashtags: formatted.hashtags,
      articleUrl: post.article_url || "",
      articleTitle: post.article_title || post.title || "News+ Story",
      articleSummary: post.article_summary || "",
      articleThumbnail,
      media: mediaPayloads,
      platformConfig
    });
    const finalizeOutcome = await finalizePublishedPost(db, {
      postId: post.id,
      platform,
      accountId: account.id,
      accountDisplayName: account.display_name,
      commentary: formatted.text,
      articleUrl: post.article_url || "",
      articleTitle: post.article_title || "",
      approvedBy: post.approved_by || actor.email,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl || "",
      metadata: result.metadata,
      lockToken
    }).catch(async (txErr) => {
      const txMsg = txErr instanceof Error ? txErr.message : "Database transaction rolled back";
      const rollbackMsg = `External ${spec.label} post succeeded (${result.platformPostId}), but atomic database finalization rolled back (${txMsg}). Automatic retry is disabled; reconcile status before any manual action.`;
      await recordAuditLog({
        actorId: actor.id,
        actorEmail: actor.email,
        action: "post.finalization_rolled_back",
        resourceType: "post",
        resourceId: post.id,
        details: rollbackMsg
      });
      return { ok: false, reason: "rolled_back", error: rollbackMsg };
    });
    if (!finalizeOutcome.ok) {
      if (finalizeOutcome.reason === "lock_lost") {
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: "post.publish_lock_lost",
          resourceType: "post",
          resourceId: post.id,
          details: `${finalizeOutcome.error} (${spec.label} returned ${result.platformPostId})`
        });
      }
      return { ok: false, postId: post.id, error: finalizeOutcome.error };
    }
    await syncAutoPublishSlotForPost(post.id).catch(() => {
    });
    if (post.auto_scheduled) {
      const pubNow = (/* @__PURE__ */ new Date()).toISOString();
      await db.run(
        `UPDATE auto_publish_config
           SET last_published_at = ?, last_worker_status = 'published', last_error = ''
           WHERE id = 'default'`,
        [pubNow]
      ).catch(() => {
      });
    }
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.published",
      resourceType: "post",
      resourceId: post.id,
      details: `Published to ${spec.label} (${account.display_name}) -> ${result.platformPostId}`
    });
    appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
    appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
    return {
      ok: true,
      postId: post.id,
      platformPostId: result.platformPostId,
      platformUrl: result.platformUrl
    };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : `Unknown ${spec.label} publishing error`;
    const isPlatformErr = err instanceof PlatformApiError;
    const isUncertainOutcome = !isPlatformErr || err.isUncertain;
    const canAutoRetry = isPlatformErr && !err.isPermanent && !err.isUncertain && Number(post.retry_count || 0) < 3;
    if (canAutoRetry) {
      const nextAttempt = Number(post.retry_count || 0) + 1;
      const delaySec = Math.min(
        900,
        Math.max(30, err.retryAfterSec ?? 60 * Math.pow(2, nextAttempt - 1))
      );
      const retryAt = new Date(Date.now() + delaySec * 1e3).toISOString();
      const scheduledRes = await db.run(
        `UPDATE posts
         SET status = 'scheduled',
             scheduled_at = ?,
             retry_count = ?,
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [
          retryAt,
          nextAttempt,
          `Rate limited/transient ${spec.label} response (${rawMessage}). Retry #${nextAttempt} scheduled for ${retryAt}.`,
          (/* @__PURE__ */ new Date()).toISOString(),
          post.id,
          lockToken
        ]
      );
      if (scheduledRes.changes === 1) {
        await syncAutoPublishSlotForPost(post.id).catch(() => {
        });
        await recordAuditLog({
          actorId: actor.id,
          actorEmail: actor.email,
          action: "post.retry_scheduled",
          resourceType: "post",
          resourceId: post.id,
          details: `Scheduled retry #${nextAttempt} at ${retryAt} after transient error: ${rawMessage}`
        });
        return {
          ok: false,
          postId: post.id,
          error: `Transient ${spec.label} error; retry #${nextAttempt} scheduled in ${delaySec}s.`
        };
      }
    }
    const message = isUncertainOutcome ? `Uncertain ${spec.label} API outcome (${rawMessage}). Automatic retry is disabled; verify on ${spec.label} before retrying manually.` : rawMessage;
    await markPublishFailure(db, { ...post, platform }, account, actor, lockToken, message, {
      markAccountExpired: isPlatformErr && err.isTokenExpired
    });
    return { ok: false, postId: post.id, error: message };
  } finally {
    clearInterval(heartbeatTimer);
  }
}
async function finalizePublishedPost(db, input) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const platform = input.platform || "linkedin";
  const platformUrl = input.platformUrl || "";
  const metadataJson = JSON.stringify(input.metadata || {});
  return db.transaction(async (tx) => {
    const finalizeRes = await tx.run(
      `UPDATE posts
       SET status = 'published', account_id = ?, published_at = ?, platform_post_id = ?,
           platform_url = ?, error_message = '', is_paused = ?, publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [
        input.accountId,
        now,
        input.platformPostId,
        platformUrl,
        false,
        now,
        input.postId,
        input.lockToken
      ]
    );
    if (finalizeRes.changes !== 1) {
      return {
        ok: false,
        reason: "lock_lost",
        error: "Publishing lock was lost before finalization; verify on the target platform whether the post was published before retrying."
      };
    }
    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, '', ?, ?, ?, ?)`,
      [
        crypto6.randomUUID(),
        input.postId,
        input.accountId,
        platform,
        input.accountDisplayName,
        input.commentary,
        input.articleUrl,
        input.articleTitle,
        input.platformPostId,
        platformUrl,
        input.approvedBy,
        metadataJson,
        now,
        now
      ]
    );
    return { ok: true };
  });
}
async function markPublishFailure(db, post, account, actor, lockToken, errorMessage, options = {}) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const recorded = await db.transaction(async (tx) => {
    if (options.markAccountExpired) {
      await tx.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id
      ]);
    }
    const failRes = await tx.run(
      `UPDATE posts
       SET status = 'failed', error_message = ?, retry_count = ?,
           publish_lock_token = '', publish_lock_owner = '',
           publish_lock_heartbeat_at = NULL, publish_lock_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
      [errorMessage, Number(post.retry_count || 0) + 1, now, post.id, lockToken]
    );
    if (failRes.changes !== 1) {
      return false;
    }
    await tx.run(
      `INSERT INTO publishing_history (
         id, post_id, account_id, platform, account_name, post_content,
         article_url, article_title, status, platform_post_id, platform_url, error_details,
         approved_by, metadata_json, published_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', '', '', ?, ?, '{}', ?, ?)`,
      [
        crypto6.randomUUID(),
        post.id,
        account.id,
        post.platform || "linkedin",
        account.display_name,
        post.content,
        post.article_url || "",
        post.article_title || "",
        errorMessage,
        post.approved_by || "",
        now,
        now
      ]
    );
    return true;
  });
  if (!recorded) {
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "post.publish_lock_lost",
      resourceType: "post",
      resourceId: post.id,
      details: `Publishing lock lost before recording failure: ${errorMessage}`
    });
    return;
  }
  await syncAutoPublishSlotForPost(post.id).catch(() => {
  });
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "post.publish_failed",
    resourceType: "post",
    resourceId: post.id,
    details: errorMessage
  });
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}

// server/worker.ts
import "dotenv/config";
import crypto8 from "node:crypto";
import os2 from "node:os";

// server/settingsStore.ts
import crypto7 from "node:crypto";
import fs4 from "node:fs";
import path5 from "node:path";
var ENCRYPTED_DB_SECRET_KEYS = /* @__PURE__ */ new Set([
  "LINKEDIN_CLIENT_SECRET",
  "FACEBOOK_APP_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "TIKTOK_CLIENT_SECRET",
  "SESSION_SECRET"
]);
var ADMIN_SETTINGS_CATALOG = [
  {
    key: "APP_URL",
    label: "Application URL (APP_URL)",
    description: "Canonical origin used for LinkedIn OAuth redirect callbacks (<APP_URL>/auth/callback) and CSRF origin checks.",
    group: "runtime",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    placeholders: ["MY_APP_URL"]
  },
  {
    key: "SQLITE_PATH",
    label: "SQLite Database Path (SQLITE_PATH)",
    description: "Filesystem location for the local SQLite database file (when DATABASE_URL is not set). Changes require an application restart.",
    group: "runtime",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: true,
    requiresConfirmation: true,
    defaultValue: "./data/newsplus_publisher.db"
  },
  {
    key: "LINKEDIN_CLIENT_ID",
    label: "LinkedIn App Client ID (LINKEDIN_CLIENT_ID)",
    description: "OAuth 2.0 Client ID from your Rebero / News+ app in the LinkedIn Developer Portal.",
    group: "linkedin",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "LINKEDIN_CLIENT_SECRET",
    label: "LinkedIn App Client Secret (LINKEDIN_CLIENT_SECRET)",
    description: "OAuth 2.0 Client Secret encrypted at rest using AES-256-GCM. Never exposed back to the browser.",
    group: "linkedin",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "LINKEDIN_API_VERSION",
    label: "LinkedIn API Version (LINKEDIN_API_VERSION)",
    description: "Monthly YYYYMM version header sent to /rest/posts and /rest/images (validated against LinkedIn 12-month lifecycle).",
    group: "linkedin",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: DEFAULT_LINKEDIN_API_VERSION
  },
  {
    key: "FACEBOOK_APP_ID",
    label: "Meta App ID (FACEBOOK_APP_ID)",
    description: "Meta for Developers App ID powering both Facebook Pages OAuth and Instagram Graph API publishing.",
    group: "meta",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "FACEBOOK_APP_SECRET",
    label: "Meta App Secret (FACEBOOK_APP_SECRET)",
    description: "Meta App Secret encrypted with AES-256-GCM at rest. Used for short-to-long-lived Graph token exchange.",
    group: "meta",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "META_GRAPH_API_VERSION",
    label: "Meta Graph API Version (META_GRAPH_API_VERSION)",
    description: "Version prefix for graph.facebook.com endpoints (e.g. v22.0) used by Facebook Pages & Instagram Graph.",
    group: "meta",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "v22.0"
  },
  {
    key: "GOOGLE_CLIENT_ID",
    label: "Google OAuth Client ID (GOOGLE_CLIENT_ID)",
    description: "Google Cloud OAuth 2.0 Web Client ID with YouTube Data API v3 enabled.",
    group: "youtube",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "GOOGLE_CLIENT_SECRET",
    label: "Google OAuth Client Secret (GOOGLE_CLIENT_SECRET)",
    description: "Google Cloud OAuth Client Secret encrypted at rest for YouTube uploads and offline refresh tokens.",
    group: "youtube",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "YOUTUBE_APP_AUDITED",
    label: "YouTube Compliance Audit Approved (YOUTUBE_APP_AUDITED)",
    description: 'Set to "true" ONLY after Google Cloud OAuth verification & YouTube API Services Compliance Audit approves public/unlisted uploads. Defaults to "false" (private only).',
    group: "youtube",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: "false"
  },
  {
    key: "TIKTOK_CLIENT_KEY",
    label: "TikTok Client Key (TIKTOK_CLIENT_KEY)",
    description: "TikTok Developer Portal Client Key with Login Kit and Content Posting API enabled.",
    group: "tiktok",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "TIKTOK_CLIENT_SECRET",
    label: "TikTok Client Secret (TIKTOK_CLIENT_SECRET)",
    description: "TikTok Developer Client Secret encrypted at rest for PKCE token exchange and refresh.",
    group: "tiktok",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  },
  {
    key: "TIKTOK_APP_AUDITED",
    label: "TikTok Content Posting Audit Approved (TIKTOK_APP_AUDITED)",
    description: 'Set to "true" ONLY after TikTok Login Kit & Content Posting API Audit approves public posting. Defaults to "false" (strictly locked to SELF_ONLY).',
    group: "tiktok",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true,
    defaultValue: "false"
  },
  {
    key: "SESSION_SECRET",
    label: "Session Signing Secret (SESSION_SECRET)",
    description: "HMAC signing key (32+ characters) for session cookies. Rotating immediately invalidates previous active sessions.",
    group: "security",
    isSecret: true,
    canGenerate: true,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: true
  },
  {
    key: "TOKEN_ENCRYPTION_KEY",
    label: "Token Encryption Key \u2014 DEK (TOKEN_ENCRYPTION_KEY)",
    description: "32-byte AES-256-GCM key protecting LinkedIn OAuth tokens and stored secrets. Wrapped independently by a persistent KEK and atomically re-encrypted during rotation.",
    group: "security",
    isSecret: true,
    canGenerate: true,
    canReset: false,
    requiresRestartOnChange: false,
    requiresConfirmation: true
  },
  {
    key: "NEWSPLUS_API_BASE",
    label: "News+ API Endpoint (NEWSPLUS_API_BASE)",
    description: "Base URL for syncing News+ articles (/api/articles) and generating canonical article links.",
    group: "services",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "https://newsplus.ink"
  },
  {
    key: "ADMIN_EMAIL",
    label: "Primary Administrator Email (ADMIN_EMAIL)",
    description: "Primary administrator email identity used for workspace login and governance approvals.",
    group: "admin_access",
    isSecret: false,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false,
    defaultValue: "reberoedu@gmail.com"
  },
  {
    key: "ADMIN_PASSCODE",
    label: "Administrator Passcode (ADMIN_PASSCODE)",
    description: "Primary administrator login passcode stored exclusively as a salted scrypt hash. Never stored or displayed in plaintext.",
    group: "admin_access",
    isSecret: true,
    canGenerate: false,
    canReset: true,
    requiresRestartOnChange: false,
    requiresConfirmation: false
  }
];
var CATALOG_BY_KEY = new Map(
  ADMIN_SETTINGS_CATALOG.map((m) => [m.key, m])
);
function isValidAdminSettingKey(key) {
  return CATALOG_BY_KEY.has(key);
}
async function hydrateRuntimeConfigCache() {
  const db = await getDb();
  const rows = await db.query("SELECT key, value, is_secret, source, updated_by, updated_at FROM system_settings");
  const prevActiveSqlitePath = getActiveSqlitePath();
  clearAllRuntimeOverrides();
  if (prevActiveSqlitePath) {
    setActiveSqlitePath(prevActiveSqlitePath);
  }
  const encKey = getEffectiveEncryptionKeyBuffer();
  for (const row of rows) {
    if (!isValidAdminSettingKey(row.key)) continue;
    if (row.key === "TOKEN_ENCRYPTION_KEY" || row.key === "SQLITE_PATH") {
      continue;
    }
    if (row.key === "ADMIN_PASSCODE") {
      if (row.value && row.value.startsWith("scrypt:")) {
        setRuntimeOverride("ADMIN_PASSCODE", {
          value: row.value,
          source: "admin",
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || ""
        });
      }
      continue;
    }
    if (ENCRYPTED_DB_SECRET_KEYS.has(row.key)) {
      if (!row.value) continue;
      try {
        const plain = decryptWithKey(row.value, encKey, "v1");
        setRuntimeOverride(row.key, {
          value: plain,
          source: "admin",
          updatedAt: row.updated_at || null,
          updatedBy: row.updated_by || ""
        });
      } catch {
        console.warn(
          `[News+ Social Publisher] Could not decrypt stored admin setting ${row.key} with active DEK.`
        );
      }
      continue;
    }
    setRuntimeOverride(row.key, {
      value: row.value,
      source: "admin",
      updatedAt: row.updated_at || null,
      updatedBy: row.updated_by || ""
    });
  }
  markRuntimeCacheHydrated(true);
}
function inspectSqliteTargetPath(candidatePath) {
  const inputPath = candidatePath.trim();
  const activePath = getActiveSqlitePath() || path5.resolve(process.cwd(), getConfiguredSqlitePath().value);
  if (!inputPath || inputPath.includes("\0")) {
    return {
      inputPath,
      resolvedPath: "",
      activePath,
      sameAsActive: false,
      valid: false,
      error: "SQLite path cannot be empty or contain null bytes.",
      fileExists: false,
      isDirectory: false,
      sizeBytes: 0,
      parentDir: "",
      parentDirExists: false,
      writable: false,
      warning: "Provide a valid file path ending in .db or .sqlite."
    };
  }
  const resolvedPath = path5.resolve(process.cwd(), inputPath);
  const parentDir = path5.dirname(resolvedPath);
  const sameAsActive = path5.resolve(activePath) === resolvedPath;
  const fileExists = fs4.existsSync(resolvedPath);
  let isDirectory = false;
  let sizeBytes = 0;
  if (fileExists) {
    const stat = fs4.statSync(resolvedPath);
    isDirectory = stat.isDirectory();
    sizeBytes = isDirectory ? 0 : stat.size;
  }
  if (isDirectory) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: "Target SQLITE_PATH points to a directory rather than a database file.",
      fileExists: true,
      isDirectory: true,
      sizeBytes: 0,
      parentDir,
      parentDirExists: fs4.existsSync(parentDir),
      writable: false,
      warning: "Choose a file path such as ./data/newsplus_publisher.db."
    };
  }
  const ext = path5.extname(resolvedPath).toLowerCase();
  if (![".db", ".sqlite", ".sqlite3"].includes(ext)) {
    return {
      inputPath,
      resolvedPath,
      activePath,
      sameAsActive,
      valid: false,
      error: "SQLite database filenames should end with .db, .sqlite, or .sqlite3.",
      fileExists,
      isDirectory: false,
      sizeBytes,
      parentDir,
      parentDirExists: fs4.existsSync(parentDir),
      writable: false,
      warning: "Use a standard SQLite extension (.db, .sqlite, or .sqlite3)."
    };
  }
  const parentDirExists = fs4.existsSync(parentDir);
  let checkTarget = fileExists ? resolvedPath : parentDir;
  while (!fs4.existsSync(checkTarget)) {
    const next = path5.dirname(checkTarget);
    if (next === checkTarget) break;
    checkTarget = next;
  }
  let writable = false;
  try {
    fs4.accessSync(checkTarget, fs4.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  let warning = "";
  if (!writable) {
    warning = `Target path or parent directory (${checkTarget}) is not writable by this process.`;
  } else if (sameAsActive) {
    warning = "Matches the currently active SQLite database file.";
  } else if (fileExists) {
    warning = `Existing database file found (${sizeBytes.toLocaleString()} bytes). Switching requires an application restart and will load that file instead of the current database.`;
  } else {
    warning = "No database file exists at this path yet. Saving will NOT switch immediately; after restarting, a brand-new empty database will be initialized unless you copy your current .db file there first.";
  }
  return {
    inputPath,
    resolvedPath,
    activePath,
    sameAsActive,
    valid: writable,
    error: writable ? void 0 : warning,
    fileExists,
    isDirectory,
    sizeBytes,
    parentDir,
    parentDirExists,
    writable,
    warning
  };
}
function statusToLabel(status) {
  switch (status) {
    case "ready":
      return "Ready";
    case "missing":
      return "Missing configuration";
    case "invalid":
      return "Invalid configuration";
    case "connected":
      return "Connected";
    case "connection_failed":
      return "Connection failed";
    case "restart_required":
      return "Restart required";
  }
}
async function getAdminSettingsSummaries() {
  const db = await getDb();
  const dbRows = await db.query(
    "SELECT key, updated_at, updated_by FROM system_settings"
  );
  const dbMetaMap = new Map(dbRows.map((r) => [r.key, r]));
  const bootstrap = readBootstrapConfig();
  const envReport = getEnvironmentStatus();
  return ADMIN_SETTINGS_CATALOG.map((meta) => {
    const dbMeta = dbMetaMap.get(meta.key);
    if (meta.key === "ADMIN_PASSCODE") {
      const pStatus = getEffectiveAdminPasscodeStatus();
      const configured2 = pStatus.source !== "unset";
      const status2 = configured2 ? "ready" : "missing";
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: false,
        canReset: pStatus.source === "admin",
        requiresRestartOnChange: false,
        requiresConfirmation: false,
        pendingRestart: false,
        source: pStatus.source,
        configured: configured2,
        valid: true,
        status: status2,
        statusLabel: configured2 ? "Ready" : "DB claim password active",
        value: "",
        maskedValue: configured2 ? "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (scrypt/protected)" : "Not configured",
        validationMessage: pStatus.source === "admin" ? "Salted scrypt passcode hash stored in Admin Settings." : pStatus.source === "env" ? "Environment ADMIN_PASSCODE active." : "Uses workspace user account password.",
        updatedAt: pStatus.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: pStatus.updatedBy || dbMeta?.updated_by || ""
      };
    }
    if (meta.key === "TOKEN_ENCRYPTION_KEY") {
      const resolved2 = resolveSettingValue("TOKEN_ENCRYPTION_KEY");
      const configured2 = Boolean(resolved2.value);
      const valid2 = configured2 ? isStrongEncryptionKeyFormat(resolved2.value) : false;
      let status2 = "missing";
      let validationMessage2 = "Using ephemeral dev fallback. Generate or set a persistent 32-byte key.";
      if (configured2 && valid2) {
        status2 = "ready";
        const keyId = bootstrap.tokenKeyId || computeKeyFingerprint(derive32ByteKey(resolved2.value));
        validationMessage2 = `Active 32-byte AES-256-GCM DEK (Key ID: ${keyId}${resolved2.source === "admin" ? ", wrapped by persistent KEK" : ""}).`;
      } else if (configured2 && !valid2) {
        status2 = "invalid";
        validationMessage2 = "Key is short \u2014 recommend 64 hex chars or 32-byte base64.";
      }
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        group: meta.group,
        isSecret: true,
        canGenerate: true,
        canReset: false,
        requiresRestartOnChange: false,
        requiresConfirmation: true,
        pendingRestart: false,
        source: resolved2.source,
        configured: configured2,
        valid: valid2 || !configured2,
        status: status2,
        statusLabel: statusToLabel(status2),
        value: "",
        maskedValue: configured2 ? bootstrap.tokenKeyMask || maskSecretValue(resolved2.value) : "Not configured",
        validationMessage: validationMessage2,
        updatedAt: resolved2.updatedAt ?? dbMeta?.updated_at ?? null,
        updatedBy: resolved2.updatedBy || dbMeta?.updated_by || ""
      };
    }
    const resolved = resolveSettingValue(meta.key, meta.placeholders || [], meta.defaultValue || "");
    let configured = Boolean(resolved.value);
    let valid = true;
    let status = configured ? "ready" : "missing";
    let validationMessage = "";
    let pendingRestart = false;
    if (meta.key === "APP_URL") {
      const effective = getEffectiveAppUrl();
      if (resolved.value) {
        try {
          const parsed = new URL(resolved.value);
          valid = parsed.protocol === "https:" || parsed.protocol === "http:";
          validationMessage = valid ? `OAuth callback: ${effective}/auth/callback` : "Invalid URL format.";
        } catch {
          valid = false;
          validationMessage = "Must be a valid http:// or https:// URL.";
        }
      } else {
        configured = false;
        valid = true;
        validationMessage = `Using runtime fallback (${effective}). Set explicit https:// URL for production.`;
      }
      status = !configured ? "missing" : valid ? "ready" : "invalid";
    } else if (meta.key === "SQLITE_PATH") {
      const inspection = inspectSqliteTargetPath(resolved.value);
      valid = inspection.valid;
      pendingRestart = envReport.sqliteRestartRequired;
      status = pendingRestart ? "restart_required" : valid ? "ready" : "invalid";
      validationMessage = pendingRestart ? `Staged ${resolved.value} \u2014 application restart required (active: ${inspection.activePath}).` : inspection.warning;
    } else if (meta.key === "LINKEDIN_API_VERSION") {
      const check = validateLinkedInApiVersion(resolved.value);
      valid = check.valid;
      status = valid ? "ready" : "invalid";
      validationMessage = check.note;
    } else if (meta.key === "META_GRAPH_API_VERSION") {
      valid = /^v\d+\.\d+$/.test(resolved.value);
      status = valid ? "ready" : "invalid";
      validationMessage = valid ? `Using graph.facebook.com/${resolved.value}` : "Must match format v22.0";
    } else if (meta.key === "SESSION_SECRET") {
      valid = configured ? resolved.value.length >= 32 : true;
      status = !configured ? "missing" : valid ? "ready" : "invalid";
      validationMessage = !configured ? "Using ephemeral session secret; generate a 32+ character secret for persistence." : valid ? "32+ character HMAC session secret active." : "Secret is shorter than 32 characters.";
    } else if (meta.key === "NEWSPLUS_API_BASE") {
      try {
        validateExternalHttpUrl(resolved.value);
        valid = true;
        validationMessage = `Endpoint: ${resolved.value}/api/articles`;
      } catch (err) {
        valid = false;
        validationMessage = err instanceof Error ? err.message : "Invalid News+ URL";
      }
      status = valid ? "ready" : "invalid";
    } else if (meta.key === "ADMIN_EMAIL") {
      valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolved.value);
      status = valid ? "ready" : "invalid";
      validationMessage = valid ? `Primary admin: ${resolved.value}` : "Invalid email address.";
    } else if (meta.key === "YOUTUBE_APP_AUDITED" || meta.key === "TIKTOK_APP_AUDITED") {
      const normalized = resolved.value.toLowerCase();
      valid = normalized === "true" || normalized === "false";
      status = valid ? "ready" : "invalid";
      validationMessage = !valid ? 'Value must be "true" or "false".' : normalized === "true" ? "Compliance audit marked approved \u2014 public publishing permitted subject to provider scopes." : "Unaudited (false) \u2014 public publishing disabled; enforced private/SELF_ONLY.";
    } else {
      status = configured ? "ready" : "missing";
      validationMessage = configured ? `Configured (${resolved.source}).` : "Pending configuration.";
    }
    return {
      key: meta.key,
      label: meta.label,
      description: meta.description,
      group: meta.group,
      isSecret: meta.isSecret,
      canGenerate: meta.canGenerate,
      canReset: meta.canReset && resolved.source === "admin",
      requiresRestartOnChange: meta.requiresRestartOnChange,
      requiresConfirmation: meta.requiresConfirmation,
      pendingRestart,
      source: resolved.source,
      configured,
      valid,
      status,
      statusLabel: statusToLabel(status),
      value: meta.isSecret ? "" : resolved.value,
      maskedValue: meta.isSecret ? configured ? maskSecretValue(resolved.value) : "Not configured" : "",
      validationMessage,
      updatedAt: resolved.updatedAt ?? dbMeta?.updated_at ?? null,
      updatedBy: resolved.updatedBy || dbMeta?.updated_by || ""
    };
  });
}
async function upsertDbSetting(key, value, isSecret, actorEmail) {
  const db = await getDb();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await db.get("SELECT key FROM system_settings WHERE key = ?", [key]);
  if (existing) {
    await db.run(
      `UPDATE system_settings SET value = ?, is_secret = ?, source = 'admin', updated_by = ?, updated_at = ? WHERE key = ?`,
      [value, Boolean(isSecret), actorEmail, now, key]
    );
  } else {
    await db.run(
      `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at)
       VALUES (?, ?, ?, 'admin', ?, ?)`,
      [key, value, Boolean(isSecret), actorEmail, now]
    );
  }
  return now;
}
async function rotateTokenEncryptionKey(candidateKeyRaw, generate, actor, ipAddress = "") {
  const nextRaw = generate ? crypto7.randomBytes(32).toString("hex") : (candidateKeyRaw || "").trim();
  if (!nextRaw || !isStrongEncryptionKeyFormat(nextRaw)) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be a 64-character hex string, 32-byte base64 key, or 32+ character secret."
    );
  }
  const oldKeyBuf = getEffectiveEncryptionKeyBuffer();
  const newKeyBuf = derive32ByteKey(nextRaw);
  const db = await getDb();
  const accounts = await db.query("SELECT id, display_name, encrypted_access_token, encrypted_refresh_token FROM social_accounts");
  const reEncryptedAccountRows = [];
  for (const acc of accounts) {
    let nextAccess = "";
    let nextRefresh = "";
    if (acc.encrypted_access_token) {
      try {
        const plainAccess = decryptWithKey(acc.encrypted_access_token, oldKeyBuf, "v1");
        nextAccess = encryptWithKey(plainAccess, newKeyBuf, "v1");
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt access token for account "${acc.display_name || acc.id}".`
        );
      }
    }
    if (acc.encrypted_refresh_token) {
      try {
        const plainRefresh = decryptWithKey(acc.encrypted_refresh_token, oldKeyBuf, "v1");
        nextRefresh = encryptWithKey(plainRefresh, newKeyBuf, "v1");
      } catch {
        throw new Error(
          `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt refresh token for account "${acc.display_name || acc.id}".`
        );
      }
    }
    reEncryptedAccountRows.push({ id: acc.id, access: nextAccess, refresh: nextRefresh });
  }
  const secretRows = await db.query(
    `SELECT key, value FROM system_settings WHERE is_secret = ? AND key IN ('LINKEDIN_CLIENT_SECRET', 'FACEBOOK_APP_SECRET', 'GOOGLE_CLIENT_SECRET', 'TIKTOK_CLIENT_SECRET', 'SESSION_SECRET')`,
    [true]
  );
  const reEncryptedSettingRows = [];
  for (const row of secretRows) {
    if (!row.value) continue;
    try {
      const plain = decryptWithKey(row.value, oldKeyBuf, "v1");
      reEncryptedSettingRows.push({
        key: row.key,
        value: encryptWithKey(plain, newKeyBuf, "v1")
      });
    } catch {
      throw new Error(
        `Cannot rotate TOKEN_ENCRYPTION_KEY: failed to decrypt existing stored secret "${row.key}".`
      );
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const keyId = computeKeyFingerprint(newKeyBuf);
  const maskedValue = maskSecretValue(nextRaw);
  await db.transaction(async (tx) => {
    for (const acc of reEncryptedAccountRows) {
      await tx.run(
        `UPDATE social_accounts SET encrypted_access_token = ?, encrypted_refresh_token = ?, updated_at = ? WHERE id = ?`,
        [acc.access, acc.refresh, now, acc.id]
      );
    }
    for (const s of reEncryptedSettingRows) {
      await tx.run(`UPDATE system_settings SET value = ?, updated_at = ? WHERE key = ?`, [
        s.value,
        now,
        s.key
      ]);
    }
    const existingMeta = await tx.get(
      `SELECT key FROM system_settings WHERE key = 'TOKEN_ENCRYPTION_KEY'`
    );
    const metaPayload = `kek-wrapped:${keyId}`;
    if (existingMeta) {
      await tx.run(
        `UPDATE system_settings SET value = ?, is_secret = ?, source = 'admin', updated_by = ?, updated_at = ? WHERE key = 'TOKEN_ENCRYPTION_KEY'`,
        [metaPayload, true, actor.email, now]
      );
    } else {
      await tx.run(
        `INSERT INTO system_settings (key, value, is_secret, source, updated_by, updated_at) VALUES ('TOKEN_ENCRYPTION_KEY', ?, ?, 'admin', ?, ?)`,
        [metaPayload, true, actor.email, now]
      );
    }
  });
  wrapTokenEncryptionKeyWithKek(nextRaw, actor.email);
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "admin_setting.encryption_key_rotated",
    resourceType: "system_settings",
    resourceId: "TOKEN_ENCRYPTION_KEY",
    details: `Rotated DEK (Key ID ${keyId}); re-encrypted ${reEncryptedAccountRows.length} account(s) and ${reEncryptedSettingRows.length} secret(s).`,
    ipAddress
  });
  return {
    keyId,
    maskedValue,
    reEncryptedAccounts: reEncryptedAccountRows.length,
    reEncryptedSettings: reEncryptedSettingRows.length
  };
}
async function updateAdminSetting(key, input, actor, ipAddress = "") {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  const rawValue = typeof input.value === "string" ? input.value.trim() : "";
  const db = await getDb();
  if (key === "TOKEN_ENCRYPTION_KEY") {
    const res = await rotateTokenEncryptionKey(rawValue, Boolean(input.generate), actor, ipAddress);
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "TOKEN_ENCRYPTION_KEY"),
      message: `TOKEN_ENCRYPTION_KEY rotated safely (${res.reEncryptedAccounts} LinkedIn account(s) and ${res.reEncryptedSettings} secret(s) re-encrypted under Key ID ${res.keyId}).`
    };
  }
  if (key === "SQLITE_PATH") {
    const inspection = inspectSqliteTargetPath(rawValue);
    if (!inspection.valid) {
      throw new Error(inspection.error || "Invalid SQLITE_PATH target.");
    }
    if (!inspection.sameAsActive && input.confirmSwitch !== true) {
      throw new Error(
        "Switching SQLITE_PATH requires explicit confirmation (confirmSwitch=true) because the application will point to a different database file on next restart."
      );
    }
    stageSqlitePathInBootstrap(rawValue, actor.email);
    await upsertDbSetting("SQLITE_PATH", rawValue, false, actor.email);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "SQLITE_PATH",
      details: `Staged SQLITE_PATH=${rawValue} (restart required=${!inspection.sameAsActive})`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "SQLITE_PATH"),
      pendingRestart: !inspection.sameAsActive,
      message: inspection.sameAsActive ? "SQLITE_PATH saved (matches active database)." : "SQLITE_PATH staged safely. Restart the application for the new database path to take effect."
    };
  }
  if (key === "SESSION_SECRET") {
    const nextSecret = input.generate ? crypto7.randomBytes(32).toString("hex") : rawValue;
    if (nextSecret.length < 32) {
      throw new Error("SESSION_SECRET must be at least 32 characters long.");
    }
    const encrypted = encryptSecret(nextSecret);
    const updatedAt = await upsertDbSetting("SESSION_SECRET", encrypted, true, actor.email);
    setRuntimeOverride("SESSION_SECRET", {
      value: nextSecret,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await db.run("DELETE FROM sessions");
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.session_secret_rotated",
      resourceType: "system_settings",
      resourceId: "SESSION_SECRET",
      details: "SESSION_SECRET updated; all previous sessions invalidated.",
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "SESSION_SECRET"),
      sessionRotated: true,
      message: "SESSION_SECRET rotated. All prior active sessions have been invalidated."
    };
  }
  if (key === "ADMIN_PASSCODE") {
    if (rawValue.length < 8) {
      throw new Error("ADMIN_PASSCODE must be at least 8 characters long.");
    }
    const hashed = await hashPassword(rawValue);
    const updatedAt = await upsertDbSetting("ADMIN_PASSCODE", hashed, true, actor.email);
    setRuntimeOverride("ADMIN_PASSCODE", {
      value: hashed,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    const adminEmail = getEffectiveAdminEmail();
    await db.run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE LOWER(email) = ?`, [
      hashed,
      (/* @__PURE__ */ new Date()).toISOString(),
      adminEmail
    ]);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.passcode_updated",
      resourceType: "system_settings",
      resourceId: "ADMIN_PASSCODE",
      details: `Updated scrypt passcode hash for ${adminEmail}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "ADMIN_PASSCODE"),
      message: "Administrator passcode securely hashed with scrypt and saved."
    };
  }
  if (key === "ADMIN_EMAIL") {
    const normalized = rawValue.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new Error("Please enter a valid administrator email address.");
    }
    const prevEmail = getEffectiveAdminEmail();
    if (normalized !== prevEmail) {
      const conflict = await db.get(
        "SELECT id FROM users WHERE LOWER(email) = ? AND LOWER(email) <> ?",
        [normalized, prevEmail]
      );
      if (conflict) {
        throw new Error(`Another workspace user already uses ${normalized}.`);
      }
      await db.run(`UPDATE users SET email = ?, updated_at = ? WHERE LOWER(email) = ?`, [
        normalized,
        (/* @__PURE__ */ new Date()).toISOString(),
        prevEmail
      ]);
    }
    const updatedAt = await upsertDbSetting("ADMIN_EMAIL", normalized, false, actor.email);
    setRuntimeOverride("ADMIN_EMAIL", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "ADMIN_EMAIL",
      details: `Updated primary ADMIN_EMAIL to ${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "ADMIN_EMAIL"),
      message: `Administrator email updated to ${normalized}.`
    };
  }
  if (key === "APP_URL") {
    if (!rawValue) {
      throw new Error("APP_URL cannot be empty. Use Reset to revert to runtime fallback.");
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, "");
    const updatedAt = await upsertDbSetting("APP_URL", normalized, false, actor.email);
    setRuntimeOverride("APP_URL", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "APP_URL",
      details: `Updated APP_URL=${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "APP_URL"),
      message: `APP_URL saved (${normalized}). Remember to add ${normalized}/auth/callback in LinkedIn Developer Portal.`
    };
  }
  if (key === "LINKEDIN_API_VERSION") {
    const check = validateLinkedInApiVersion(rawValue);
    if (!check.valid) {
      throw new Error(check.note);
    }
    const updatedAt = await upsertDbSetting("LINKEDIN_API_VERSION", check.version, false, actor.email);
    setRuntimeOverride("LINKEDIN_API_VERSION", {
      value: check.version,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "LINKEDIN_API_VERSION",
      details: `Updated LINKEDIN_API_VERSION=${check.version}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "LINKEDIN_API_VERSION"),
      message: check.documented ? `LinkedIn API version set to ${check.version}.` : `LinkedIn API version set to ${check.version} (${check.note}).`
    };
  }
  if (key === "NEWSPLUS_API_BASE") {
    if (!rawValue) {
      throw new Error("NEWSPLUS_API_BASE cannot be empty.");
    }
    const normalized = sanitizeSafeHttpUrl(rawValue).replace(/\/+$/, "");
    validateExternalHttpUrl(normalized);
    const updatedAt = await upsertDbSetting("NEWSPLUS_API_BASE", normalized, false, actor.email);
    setRuntimeOverride("NEWSPLUS_API_BASE", {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: "NEWSPLUS_API_BASE",
      details: `Updated NEWSPLUS_API_BASE=${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === "NEWSPLUS_API_BASE"),
      message: `News+ API endpoint saved (${normalized}).`
    };
  }
  if (key === "LINKEDIN_CLIENT_ID" || key === "FACEBOOK_APP_ID" || key === "GOOGLE_CLIENT_ID" || key === "TIKTOK_CLIENT_KEY") {
    if (rawValue.length < 4) {
      throw new Error(`${key} appears invalid (too short).`);
    }
    const updatedAt = await upsertDbSetting(key, rawValue, false, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: key,
      details: `Updated ${key}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key),
      message: `${meta.label} saved.`
    };
  }
  if (key === "META_GRAPH_API_VERSION") {
    if (!/^v\d+\.\d+$/.test(rawValue)) {
      throw new Error("META_GRAPH_API_VERSION must follow format v22.0 (e.g. v21.0 or v22.0).");
    }
    const updatedAt = await upsertDbSetting(key, rawValue, false, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: key,
      details: `Updated META_GRAPH_API_VERSION=${rawValue}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key),
      message: `Meta Graph API version set to ${rawValue}.`
    };
  }
  if (key === "YOUTUBE_APP_AUDITED" || key === "TIKTOK_APP_AUDITED") {
    const normalized = rawValue.toLowerCase();
    if (normalized !== "true" && normalized !== "false") {
      throw new Error(`${key} must be either "true" or "false".`);
    }
    if (normalized === "true" && input.confirmSwitch !== true) {
      throw new Error(
        `Enabling ${key} requires explicit confirmation (confirmSwitch=true) that your developer app passed official compliance review.`
      );
    }
    const updatedAt = await upsertDbSetting(key, normalized, false, actor.email);
    setRuntimeOverride(key, {
      value: normalized,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.updated",
      resourceType: "system_settings",
      resourceId: key,
      details: `Updated ${key}=${normalized}`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key),
      message: `${key} set to ${normalized}.`
    };
  }
  if (ENCRYPTED_DB_SECRET_KEYS.has(key)) {
    if (rawValue.length < 6) {
      throw new Error(`${key} must be at least 6 characters.`);
    }
    const encrypted = encryptSecret(rawValue);
    const updatedAt = await upsertDbSetting(key, encrypted, true, actor.email);
    setRuntimeOverride(key, {
      value: rawValue,
      source: "admin",
      updatedAt,
      updatedBy: actor.email
    });
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin_setting.secret_updated",
      resourceType: "system_settings",
      resourceId: key,
      details: `Encrypted & updated ${key} (${maskSecretValue(rawValue)})`,
      ipAddress
    });
    const summaries = await getAdminSettingsSummaries();
    return {
      setting: summaries.find((s) => s.key === key),
      message: `${key} encrypted and saved securely.`
    };
  }
  throw new Error(`Unhandled setting key: ${key}`);
}
async function resetAdminSetting(key, actor, ipAddress = "") {
  const meta = CATALOG_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  if (!meta.canReset) {
    throw new Error(
      `${key} cannot be deleted directly because stored OAuth tokens depend on it. Use Rotate Key instead.`
    );
  }
  const db = await getDb();
  await db.run("DELETE FROM system_settings WHERE key = ?", [key]);
  setRuntimeOverride(key, void 0);
  if (key === "SQLITE_PATH") {
    clearStagedSqlitePathInBootstrap();
  }
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "admin_setting.reset",
    resourceType: "system_settings",
    resourceId: key,
    details: `Cleared Admin Dashboard override for ${key}; reverted to env/default.`,
    ipAddress
  });
  const summaries = await getAdminSettingsSummaries();
  return {
    setting: summaries.find((s) => s.key === key),
    message: `${key} reverted to environment / default configuration.`
  };
}
async function bulkUpdateSafeAdminSettings(updates, actor, ipAddress = "") {
  const blockedKeys = [
    "SQLITE_PATH",
    "TOKEN_ENCRYPTION_KEY",
    "SESSION_SECRET",
    "ADMIN_PASSCODE",
    "YOUTUBE_APP_AUDITED",
    "TIKTOK_APP_AUDITED"
  ];
  const entries = Object.entries(updates).filter(
    ([, val]) => typeof val === "string" && val.trim().length > 0
  );
  if (entries.length === 0) {
    throw new Error("No changed settings were provided.");
  }
  for (const [key] of entries) {
    if (!isValidAdminSettingKey(key)) {
      throw new Error(`Invalid setting key: ${key}`);
    }
    if (blockedKeys.includes(key)) {
      throw new Error(
        `${key} requires explicit confirmation/action and cannot be saved inside batch updates.`
      );
    }
  }
  const updatedKeys = [];
  for (const [key, val] of entries) {
    await updateAdminSetting(key, { value: val }, actor, ipAddress);
    updatedKeys.push(key);
  }
  return {
    updatedKeys,
    message: `Saved ${updatedKeys.length} setting(s): ${updatedKeys.join(", ")}.`
  };
}
async function saveServiceDiagnostic(diag) {
  const db = await getDb();
  const existing = await db.get(
    "SELECT service FROM service_diagnostics WHERE service = ?",
    [diag.service]
  );
  const detailsJson = JSON.stringify(diag.details || {});
  if (existing) {
    await db.run(
      `UPDATE service_diagnostics
       SET status = ?, config_saved = ?, config_valid = ?, service_reachable = ?, account_connected = ?,
           message = ?, latency_ms = ?, details_json = ?, checked_at = ?, checked_by = ?
       WHERE service = ?`,
      [
        diag.status,
        Boolean(diag.configSaved),
        Boolean(diag.configValid),
        diag.serviceReachable === null ? null : Boolean(diag.serviceReachable),
        diag.accountConnected === null ? null : Boolean(diag.accountConnected),
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy,
        diag.service
      ]
    );
  } else {
    await db.run(
      `INSERT INTO service_diagnostics (
         service, status, config_saved, config_valid, service_reachable, account_connected,
         message, latency_ms, details_json, checked_at, checked_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        diag.service,
        diag.status,
        Boolean(diag.configSaved),
        Boolean(diag.configValid),
        diag.serviceReachable === null ? null : Boolean(diag.serviceReachable),
        diag.accountConnected === null ? null : Boolean(diag.accountConnected),
        diag.message,
        diag.latencyMs,
        detailsJson,
        diag.checkedAt,
        diag.checkedBy
      ]
    );
  }
}
async function testPlatformConnection(platform, actor, ipAddress = "") {
  const spec = getPlatformSpec(platform);
  const adapter = getPlatformAdapter(platform);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const label = `${spec.label} API & OAuth`;
  const configSaved = adapter.isConfigured();
  let configValid = configSaved;
  const baseDetails = {
    apiName: spec.officialApiName
  };
  let invalidNote = "";
  if (platform === "linkedin") {
    const verCheck = validateLinkedInApiVersion(
      resolveSettingValue("LINKEDIN_API_VERSION", [], DEFAULT_LINKEDIN_API_VERSION).value
    );
    configValid = configSaved && verCheck.valid;
    baseDetails.apiVersion = verCheck.version;
    if (!verCheck.valid) invalidNote = verCheck.note;
  } else if (platform === "facebook" || platform === "instagram") {
    const { graphVersion } = getEffectiveMetaCredentials();
    const verValid = /^v\d+\.\d+$/.test(graphVersion);
    configValid = configSaved && verValid;
    baseDetails.graphVersion = graphVersion;
    if (!verValid) invalidNote = "META_GRAPH_API_VERSION must match format v22.0.";
  }
  const db = await getDb();
  const account = await db.get(
    `SELECT id, display_name, platform_account_id, encrypted_access_token, metadata_json, status
     FROM social_accounts WHERE platform = ? ORDER BY updated_at DESC LIMIT 1`,
    [platform]
  );
  if (!configSaved) {
    const diag = {
      service: platform,
      label,
      status: "missing",
      statusLabel: statusToLabel("missing"),
      configSaved: false,
      configValid: false,
      serviceReachable: null,
      accountConnected: false,
      message: `Configure ${spec.label} OAuth credentials in Admin Settings before connecting.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  if (!configValid) {
    const diag = {
      service: platform,
      label,
      status: "invalid",
      statusLabel: statusToLabel("invalid"),
      configSaved: true,
      configValid: false,
      serviceReachable: null,
      accountConnected: account?.status === "connected",
      message: invalidNote || `${spec.label} configuration is invalid.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  if (!account || account.status === "disconnected" || !account.encrypted_access_token) {
    const diag = {
      service: platform,
      label,
      status: "ready",
      statusLabel: statusToLabel("ready"),
      configSaved: true,
      configValid: true,
      serviceReachable: null,
      accountConnected: false,
      message: `${spec.label} credentials valid. Click Connect ${spec.label} in Accounts & Setup to authorize.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: baseDetails
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  let accessToken = "";
  try {
    accessToken = decryptWithKey(
      account.encrypted_access_token,
      getEffectiveEncryptionKeyBuffer(),
      "v1"
    );
  } catch {
    const diag = {
      service: platform,
      label,
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: `Stored ${spec.label} OAuth token could not be decrypted with active TOKEN_ENCRYPTION_KEY. Reconnect ${spec.label}.`,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { ...baseDetails, accountName: account.display_name }
    };
    await saveServiceDiagnostic(diag);
    return diag;
  }
  let metadata = {};
  try {
    metadata = JSON.parse(account.metadata_json || "{}");
  } catch {
    metadata = {};
  }
  const start = Date.now();
  try {
    const testResult = await adapter.testConnection({
      accessToken,
      platformAccountId: account.platform_account_id,
      metadata
    });
    const latencyMs = Date.now() - start;
    const diag = {
      service: platform,
      label,
      status: testResult.reachable ? "connected" : "connection_failed",
      statusLabel: statusToLabel(testResult.reachable ? "connected" : "connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: testResult.reachable,
      accountConnected: testResult.reachable,
      message: testResult.message,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        ...baseDetails,
        ...testResult.details || {},
        accountName: testResult.displayName || account.display_name
      }
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: testResult.reachable ? `admin.test_${platform}` : `admin.test_${platform}_failed`,
      resourceType: "service",
      resourceId: platform,
      details: `${testResult.message} (${latencyMs}ms)`,
      ipAddress
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const errMsg = err instanceof Error ? err.message : `${spec.label} verification failed`;
    if (errMsg.includes("(401)")) {
      await db.run(`UPDATE social_accounts SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        account.id
      ]);
    }
    const diag = {
      service: platform,
      label,
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: false,
      message: `${spec.label} API probe failed: ${errMsg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { ...baseDetails, accountName: account.display_name }
    };
    await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: `admin.test_${platform}_failed`,
      resourceType: "service",
      resourceId: platform,
      details: errMsg,
      ipAddress
    });
    return diag;
  }
}
async function testLinkedInConnection(actor, ipAddress = "") {
  return testPlatformConnection("linkedin", actor, ipAddress);
}
async function testNewsPlusConnection(actor, overrideBaseUrl, ipAddress = "") {
  const isTestingUnsaved = overrideBaseUrl !== void 0 && overrideBaseUrl.trim().length > 0;
  const rawBase = isTestingUnsaved ? overrideBaseUrl.trim() : getEffectiveNewsPlusBaseUrl();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let normalizedBase = "";
  try {
    normalizedBase = sanitizeSafeHttpUrl(rawBase).replace(/\/+$/, "");
    validateExternalHttpUrl(normalizedBase);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid NEWSPLUS_API_BASE URL";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "invalid",
      statusLabel: statusToLabel("invalid"),
      configSaved: Boolean(getEffectiveNewsPlusBaseUrl()),
      configValid: false,
      serviceReachable: false,
      accountConnected: null,
      message: msg,
      latencyMs: null,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: rawBase }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    return diag;
  }
  const endpoint = `${normalizedBase}/api/articles?limit=1`;
  const start = Date.now();
  try {
    const resp = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(1e4)
    });
    const latencyMs = Date.now() - start;
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from ${endpoint}`);
    }
    const payload = await resp.json();
    if (!Array.isArray(payload.articles)) {
      throw new Error("Endpoint responded without an articles array.");
    }
    const sampleTitle = payload.articles[0]?.title ? String(payload.articles[0].title).slice(0, 120) : "";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "connected",
      statusLabel: statusToLabel("connected"),
      configSaved: true,
      configValid: true,
      serviceReachable: true,
      accountConnected: null,
      message: `News+ feed reachable (${payload.articles.length} sample article returned in ${latencyMs}ms).`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: {
        baseUrl: normalizedBase,
        sampleCount: payload.articles.length,
        sampleTitle
      }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_newsplus",
      resourceType: "service",
      resourceId: "newsplus",
      details: `Reachable (${normalizedBase}, ${latencyMs}ms)`,
      ipAddress
    });
    return diag;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : "News+ connectivity check failed";
    const diag = {
      service: "newsplus",
      label: "News+ Editorial API",
      status: "connection_failed",
      statusLabel: statusToLabel("connection_failed"),
      configSaved: true,
      configValid: true,
      serviceReachable: false,
      accountConnected: null,
      message: `News+ API unreachable: ${msg}`,
      latencyMs,
      checkedAt: now,
      checkedBy: actor.email,
      details: { baseUrl: normalizedBase }
    };
    if (!isTestingUnsaved) await saveServiceDiagnostic(diag);
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "admin.test_newsplus_failed",
      resourceType: "service",
      resourceId: "newsplus",
      details: msg.slice(0, 200),
      ipAddress
    });
    return diag;
  }
}
async function getAdminSettingsPayload() {
  const db = await getDb();
  const settings = await getAdminSettingsSummaries();
  const environment = getEnvironmentStatus();
  const sqliteInspection = inspectSqliteTargetPath(getConfiguredSqlitePath().value);
  const storedDiags = await db.query("SELECT * FROM service_diagnostics");
  const diagMap = new Map(storedDiags.map((r) => [r.service, r]));
  const latestAccounts = await db.query(
    `SELECT platform, status, display_name FROM social_accounts ORDER BY updated_at DESC`
  );
  const accountCountsByPlatform = /* @__PURE__ */ new Map();
  for (const acc of latestAccounts) {
    const entry = accountCountsByPlatform.get(acc.platform) || {
      connectedCount: 0,
      latestName: acc.display_name,
      latestStatus: acc.status
    };
    if (acc.status === "connected") {
      entry.connectedCount += 1;
      if (entry.latestStatus !== "connected") {
        entry.latestName = acc.display_name;
        entry.latestStatus = "connected";
      }
    }
    accountCountsByPlatform.set(acc.platform, entry);
  }
  const buildSocialDiag = (platform, label, configSaved, configValid, invalidMsg, extraDetails = {}) => {
    const stored = diagMap.get(platform);
    const accInfo = accountCountsByPlatform.get(platform);
    const connected = (accInfo?.connectedCount ?? 0) > 0;
    let status = "missing";
    let message = `Configure ${getPlatformSpec(platform).label} OAuth credentials to enable connection.`;
    if (!configSaved) {
      status = "missing";
    } else if (!configValid) {
      status = "invalid";
      message = invalidMsg;
    } else if (connected) {
      if (stored?.service_reachable === 0 || stored?.service_reachable === false) {
        status = "connection_failed";
        message = stored.message;
      } else {
        status = "connected";
        message = `Connected: ${accInfo?.latestName}${accInfo && accInfo.connectedCount > 1 ? ` (+${accInfo.connectedCount - 1} more)` : ""}.`;
      }
    } else if (accInfo?.latestStatus === "expired") {
      status = "connection_failed";
      message = `${getPlatformSpec(platform).label} token expired. Reconnect OAuth.`;
    } else {
      status = "ready";
      message = `App credentials valid. Click Connect ${getPlatformSpec(platform).label} in Accounts & Setup.`;
    }
    return {
      service: platform,
      label,
      status,
      statusLabel: statusToLabel(status),
      configSaved,
      configValid,
      serviceReachable: stored?.service_reachable === null || stored?.service_reachable === void 0 ? null : Boolean(stored.service_reachable),
      accountConnected: connected,
      message,
      latencyMs: stored?.latency_ms ?? null,
      checkedAt: stored?.checked_at ?? null,
      checkedBy: stored?.checked_by ?? "",
      details: extraDetails
    };
  };
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  const liVer = validateLinkedInApiVersion(
    resolveSettingValue("LINKEDIN_API_VERSION", [], DEFAULT_LINKEDIN_API_VERSION).value
  );
  const { appId: metaAppId, appSecret: metaAppSecret, graphVersion } = getEffectiveMetaCredentials();
  const { clientId: googleId, clientSecret: googleSecret } = getEffectiveGoogleCredentials();
  const { clientKey: ttKey, clientSecret: ttSecret } = getEffectiveTikTokCredentials();
  const linkedinDiag = buildSocialDiag(
    "linkedin",
    "LinkedIn API & Personal OAuth",
    Boolean(clientId && clientSecret),
    Boolean(clientId && clientSecret && liVer.valid),
    liVer.note,
    { apiVersion: liVer.version }
  );
  const facebookDiag = buildSocialDiag(
    "facebook",
    "Facebook Pages (Meta Graph API)",
    Boolean(metaAppId && metaAppSecret),
    Boolean(metaAppId && metaAppSecret && /^v\d+\.\d+$/.test(graphVersion)),
    "Invalid META_GRAPH_API_VERSION.",
    { graphVersion }
  );
  const instagramDiag = buildSocialDiag(
    "instagram",
    "Instagram Graph API (Business/Creator)",
    Boolean(metaAppId && metaAppSecret),
    Boolean(metaAppId && metaAppSecret && /^v\d+\.\d+$/.test(graphVersion)),
    "Invalid META_GRAPH_API_VERSION.",
    { graphVersion }
  );
  const youtubeDiag = buildSocialDiag(
    "youtube",
    "YouTube Data API v3 (Google OAuth)",
    Boolean(googleId && googleSecret),
    Boolean(googleId && googleSecret),
    "Missing Google OAuth credentials.",
    { appAudited: isYouTubeAppAudited() }
  );
  const tiktokDiag = buildSocialDiag(
    "tiktok",
    "TikTok Content Posting API v2",
    Boolean(ttKey && ttSecret),
    Boolean(ttKey && ttSecret),
    "Missing TikTok Developer credentials.",
    { appAudited: isTikTokAppAudited() }
  );
  const newsBase = getEffectiveNewsPlusBaseUrl();
  let newsValid = false;
  let newsErr = "";
  try {
    validateExternalHttpUrl(newsBase);
    newsValid = true;
  } catch (e) {
    newsErr = e instanceof Error ? e.message : "Invalid News+ URL";
  }
  const storedNews = diagMap.get("newsplus");
  let newsStatus = newsValid ? "ready" : "invalid";
  let newsMessage = newsValid ? `Configured: ${newsBase}/api/articles` : newsErr;
  if (newsValid && storedNews) {
    if (storedNews.service_reachable === 1 || storedNews.service_reachable === true) {
      newsStatus = "connected";
      newsMessage = storedNews.message;
    } else if (storedNews.service_reachable === 0 || storedNews.service_reachable === false) {
      newsStatus = "connection_failed";
      newsMessage = storedNews.message;
    }
  }
  const dbStatus = environment.sqliteRestartRequired ? "restart_required" : "connected";
  const dbMessage = environment.sqliteRestartRequired ? `Restart required to switch SQLite database from ${environment.activeSqlitePath} to ${environment.configuredSqlitePath}.` : environment.databaseDialect === "postgres" ? "PostgreSQL connection active and migrations verified." : `SQLite active at ${environment.activeSqlitePath}`;
  const services = [
    linkedinDiag,
    facebookDiag,
    instagramDiag,
    youtubeDiag,
    tiktokDiag,
    {
      service: "newsplus",
      label: "News+ Editorial API",
      status: newsStatus,
      statusLabel: statusToLabel(newsStatus),
      configSaved: Boolean(newsBase),
      configValid: newsValid,
      serviceReachable: storedNews?.service_reachable === null || storedNews?.service_reachable === void 0 ? null : Boolean(storedNews.service_reachable),
      accountConnected: null,
      message: newsMessage,
      latencyMs: storedNews?.latency_ms ?? null,
      checkedAt: storedNews?.checked_at ?? null,
      checkedBy: storedNews?.checked_by ?? "",
      details: { baseUrl: newsBase }
    },
    {
      service: "database",
      label: environment.databaseDialect === "postgres" ? "PostgreSQL Database" : "SQLite Database",
      status: dbStatus,
      statusLabel: statusToLabel(dbStatus),
      configSaved: true,
      configValid: sqliteInspection.valid || environment.databaseDialect === "postgres",
      serviceReachable: true,
      accountConnected: null,
      message: dbMessage,
      latencyMs: null,
      checkedAt: null,
      checkedBy: "system",
      details: {
        dialect: environment.databaseDialect,
        activePath: environment.activeSqlitePath,
        configuredPath: environment.configuredSqlitePath
      }
    }
  ];
  const restartRequiredKeys = settings.filter((s) => s.pendingRestart).map((s) => s.key);
  return {
    settings,
    services,
    environment,
    sqliteInspection,
    restartRequiredKeys
  };
}

// server/worker.ts
var globalWorker = globalThis;
function getWorkerTelemetrySnapshot() {
  const mem = process.memoryUsage();
  const metrics = globalWorker.__workerMetrics ?? {
    totalTicks: 0,
    lastTickAt: null,
    lastTickDurationMs: null,
    lastTickStatus: "idle"
  };
  return {
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    externalBytes: mem.external,
    totalTicks: metrics.totalTicks,
    lastTickAt: metrics.lastTickAt,
    lastTickDurationMs: metrics.lastTickDurationMs,
    lastTickStatus: metrics.lastTickStatus
  };
}
async function runWorkerTick(options = {}) {
  if (globalWorker.__workerRunning) {
    return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
  }
  globalWorker.__workerRunning = true;
  const tickStartMs = Date.now();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let recoveredLocks = 0;
  let expiredCatchup = 0;
  const ownerToken = `${os2.hostname()}:${process.pid}:${crypto8.randomUUID()}`;
  let acquiredDbLock = false;
  let tickFinalStatus = "idle";
  try {
    const db = await getDb();
    if (!isRuntimeCacheHydrated()) {
      await hydrateRuntimeConfigCache();
    }
    acquiredDbLock = await acquireWorkerLock(db, "worker_tick", ownerToken, 9e4);
    if (!acquiredDbLock) {
      return { processed: 0, succeeded: 0, failed: 0, recoveredLocks: 0, expiredCatchup: 0 };
    }
    const now = options.now ?? /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    await db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso]);
    await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = 'running'
       WHERE id = 'default'`,
      [nowIso]
    );
    const legacyCutoff = new Date(nowMs - 5 * 60 * 1e3).toISOString();
    const stalePosts = await db.query(
      `SELECT id, publish_lock_token, publish_lock_owner
       FROM posts
       WHERE status = 'publishing'
         AND (
           (publish_lock_expires_at IS NOT NULL AND publish_lock_expires_at <= ?)
           OR (publish_lock_expires_at IS NULL AND updated_at <= ?)
         )`,
      [nowIso, legacyCutoff]
    );
    for (const stale of stalePosts) {
      const recoveryMsg = "Publication lease expired after worker interruption. Verify on target platform before retrying to avoid duplicate posts.";
      const res = await db.run(
        `UPDATE posts
         SET status = 'failed',
             error_message = ?,
             publish_lock_token = '',
             publish_lock_owner = '',
             publish_lock_heartbeat_at = NULL,
             publish_lock_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'publishing' AND publish_lock_token = ?`,
        [recoveryMsg, nowIso, stale.id, stale.publish_lock_token]
      );
      if (res.changes > 0) {
        recoveredLocks += 1;
        await syncAutoPublishSlotForPost(stale.id);
        await recordAuditLog({
          actorId: "system-worker",
          actorEmail: "scheduler@newsplus.ink",
          action: "post.lock_recovered",
          resourceType: "post",
          resourceId: stale.id,
          details: `${recoveryMsg} (previous owner: ${stale.publish_lock_owner || "unknown"})`
        });
      }
    }
    let autoConfig = await getAutoPublishConfig();
    let plannerError = "";
    if (autoConfig.enabled && !autoConfig.paused) {
      try {
        await planDailyAutoPublish({ referenceDate: now });
        autoConfig = await getAutoPublishConfig();
      } catch (err) {
        plannerError = err instanceof Error ? err.message : String(err);
        console.warn("Auto-publish planner skipped:", plannerError);
        await db.run(
          `UPDATE auto_publish_config
           SET last_error = ?, last_worker_status = 'error', updated_at = ?
           WHERE id = 'default'`,
          [plannerError, nowIso]
        );
      }
    }
    const dueManualPosts = await db.query(
      `SELECT id FROM posts
       WHERE status = 'scheduled'
         AND scheduled_at IS NOT NULL
         AND scheduled_at <= ?
         AND publish_lock_token = ''
         AND is_paused = ?
         AND auto_scheduled = ?
       ORDER BY scheduled_at ASC
       LIMIT 10`,
      [nowIso, false, false]
    );
    for (const row of dueManualPosts) {
      processed += 1;
      const result = await executePublishPost(row.id, {
        id: "system-worker",
        email: "scheduler@newsplus.ink"
      });
      if (result.ok) succeeded += 1;
      else failed += 1;
    }
    let autoPublishedThisTick = 0;
    if (!autoConfig.paused) {
      const dueAutoPosts = await db.query(
        `SELECT id, scheduled_at FROM posts
         WHERE status = 'scheduled'
           AND scheduled_at IS NOT NULL
           AND scheduled_at <= ?
           AND publish_lock_token = ''
           AND is_paused = ?
           AND auto_scheduled = ?
         ORDER BY scheduled_at ASC
         LIMIT 100`,
        [nowIso, false, true]
      );
      const catchupMaxAgeMs = autoConfig.catchupMaxAgeMinutes > 0 ? autoConfig.catchupMaxAgeMinutes * 6e4 : 0;
      const freshDueAutoPosts = [];
      for (const row of dueAutoPosts) {
        const scheduledMs = new Date(row.scheduled_at).getTime();
        if (catchupMaxAgeMs > 0 && Number.isFinite(scheduledMs) && nowMs - scheduledMs > catchupMaxAgeMs) {
          const expireMsg = `Missed scheduled slot exceeded ${autoConfig.catchupMaxAgeMinutes}-minute catch-up window.`;
          const cancelRes = await db.run(
            `UPDATE posts
             SET status = 'cancelled',
                 error_message = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'scheduled' AND publish_lock_token = ''`,
            [expireMsg, nowIso, row.id]
          );
          if (cancelRes.changes > 0) {
            expiredCatchup += 1;
            await syncAutoPublishSlotForPost(row.id);
            await db.run(
              `UPDATE auto_publish_slots
               SET status = 'skipped', reason = ?, updated_at = ?
               WHERE post_id = ?`,
              [expireMsg, nowIso, row.id]
            );
          }
          continue;
        }
        freshDueAutoPosts.push(row);
      }
      if (freshDueAutoPosts.length > 0) {
        const lastAutoRow = await db.get(
          `SELECT MAX(published_at) as last_pub
           FROM posts
           WHERE auto_scheduled = ? AND status = 'published' AND published_at IS NOT NULL`,
          [true]
        );
        const candidatesMs = [
          autoConfig.lastPublishedAt ? new Date(autoConfig.lastPublishedAt).getTime() : NaN,
          lastAutoRow?.last_pub ? new Date(lastAutoRow.last_pub).getTime() : NaN
        ].filter((v) => Number.isFinite(v));
        const lastAutoPubMs = candidatesMs.length > 0 ? Math.max(...candidatesMs) : null;
        const minSpacingMs = Math.max(1, autoConfig.publishIntervalMinutes - 2) * 6e4;
        const maxPerRun = Math.max(1, autoConfig.maxCatchupPerRun);
        let spacingOk = lastAutoPubMs === null || nowMs - lastAutoPubMs >= minSpacingMs;
        for (const row of freshDueAutoPosts) {
          if (autoPublishedThisTick >= maxPerRun) break;
          if (!spacingOk) break;
          processed += 1;
          autoPublishedThisTick += 1;
          const result = await executePublishPost(row.id, {
            id: "system-worker",
            email: "scheduler@newsplus.ink"
          });
          if (result.ok) {
            succeeded += 1;
            spacingOk = maxPerRun > 1;
          } else {
            failed += 1;
            break;
          }
        }
      }
    }
    if (!options.skipNewsSync) {
      const lastSync = globalWorker.__lastNewsSyncAt ?? 0;
      const syncIntervalMs = autoConfig.enabled && !autoConfig.paused ? 15 * 60 * 1e3 : 30 * 60 * 1e3;
      if (lastSync === 0 || nowMs - lastSync >= syncIntervalMs) {
        globalWorker.__lastNewsSyncAt = nowMs;
        const settings = await loadAppSettings();
        if (settings.auto_fetch_newsplus || autoConfig.enabled && !autoConfig.paused) {
          try {
            await syncNewsPlusArticles(50, autoConfig.approvedRssFeeds);
            if (settings.auto_draft_top_articles && !autoConfig.enabled) {
              const fresh = await db.query(
                `SELECT id FROM news_articles WHERE status = 'new' ORDER BY published_at DESC LIMIT 2`
              );
              for (const art of fresh) {
                await createDraftFromNewsArticle({
                  articleId: art.id,
                  actorId: "system-worker",
                  actorEmail: "automation@newsplus.ink",
                  useAi: false
                });
              }
            }
          } catch (err) {
            console.warn("Background News+ sync skipped:", err instanceof Error ? err.message : err);
          }
        }
        try {
          await cleanupUnusedUploads();
        } catch (err) {
          console.warn("Upload cleanup skipped:", err instanceof Error ? err.message : err);
        }
      }
    }
    const finalStatus = plannerError ? "error" : autoConfig.paused ? "paused" : !autoConfig.enabled ? "disabled" : succeeded > 0 ? "published" : "idle";
    tickFinalStatus = finalStatus;
    await db.run(
      `UPDATE auto_publish_config
       SET last_worker_tick_at = ?, last_worker_status = ?
       WHERE id = 'default'`,
      [nowIso, finalStatus]
    );
    try {
      await runDailyHousekeepingIfDue({ now });
    } catch (hkErr) {
      console.warn("Daily housekeeping check skipped:", hkErr instanceof Error ? hkErr.message : hkErr);
    }
    if (recoveredLocks > 0 || expiredCatchup > 0 || processed > 0) {
      appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
      appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
      appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
    }
    appCache.pruneExpired(nowMs);
  } catch (err) {
    tickFinalStatus = "error";
    throw err;
  } finally {
    const prev = globalWorker.__workerMetrics ?? {
      totalTicks: 0,
      lastTickAt: null,
      lastTickDurationMs: null,
      lastTickStatus: "idle"
    };
    globalWorker.__workerMetrics = {
      totalTicks: prev.totalTicks + 1,
      lastTickAt: (/* @__PURE__ */ new Date()).toISOString(),
      lastTickDurationMs: Math.max(1, Date.now() - tickStartMs),
      lastTickStatus: tickFinalStatus
    };
    if (acquiredDbLock) {
      try {
        const db = await getDb();
        await releaseWorkerLock(db, "worker_tick", ownerToken);
      } catch {
      }
    }
    globalWorker.__workerRunning = false;
  }
  return { processed, succeeded, failed, recoveredLocks, expiredCatchup };
}
function startBackgroundWorker() {
  if (globalWorker.__workerTimer) return;
  setTimeout(() => {
    void runWorkerTick();
  }, 5e3);
  globalWorker.__workerTimer = setInterval(() => {
    void runWorkerTick();
  }, 3e4);
}
if (process.argv.includes("--once")) {
  runWorkerTick().then(async (stats) => {
    console.log("Worker tick complete:", JSON.stringify(stats));
    await closeDb();
    process.exit(0);
  }).catch((err) => {
    console.error("Worker tick error:", err);
    process.exit(1);
  });
}

// server/housekeeping.ts
var HOUSEKEEPING_TIMEZONE = "Africa/Kigali";
var CATEGORY_RETENTION_PRIORITY = {
  sports: 400,
  entertainment: 300,
  politics: 200,
  business_tech: 100,
  other: 0
};
function mapConfigRow(row) {
  if (!row) {
    return {
      enabled: true,
      paused: false,
      runHourKigali: 3,
      runMinuteKigali: 0,
      draftRetentionDays: 14,
      failedRetentionDays: 30,
      articleRetentionDays: 21,
      targetActiveDrafts: 100,
      cleanUnusedUploads: true,
      vacuumEnabled: true,
      lastRunDate: "",
      lastRunAt: null,
      lastStatus: "idle",
      lastSummary: {},
      updatedBy: "",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  let parsedSummary = {};
  try {
    parsedSummary = JSON.parse(String(row["last_summary_json"] || "{}"));
  } catch {
    parsedSummary = {};
  }
  return {
    enabled: Boolean(row["enabled"]),
    paused: Boolean(row["paused"]),
    runHourKigali: Number(row["run_hour_kigali"] ?? 3),
    runMinuteKigali: Number(row["run_minute_kigali"] ?? 0),
    draftRetentionDays: Number(row["draft_retention_days"] ?? 14),
    failedRetentionDays: Number(row["failed_retention_days"] ?? 30),
    articleRetentionDays: Number(row["article_retention_days"] ?? 21),
    targetActiveDrafts: Number(row["target_active_drafts"] ?? 100),
    cleanUnusedUploads: Boolean(row["clean_unused_uploads"]),
    vacuumEnabled: Boolean(row["vacuum_enabled"]),
    lastRunDate: String(row["last_run_date"] || ""),
    lastRunAt: row["last_run_at"] ? String(row["last_run_at"]) : null,
    lastStatus: String(row["last_status"] || "idle"),
    lastSummary: parsedSummary,
    updatedBy: String(row["updated_by"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
function mapRunRow(row) {
  return {
    id: String(row["id"]),
    triggerType: String(row["trigger_type"] || "scheduled"),
    status: String(row["status"] || "completed"),
    startedAt: String(row["started_at"]),
    finishedAt: row["finished_at"] ? String(row["finished_at"]) : null,
    durationMs: Number(row["duration_ms"] ?? 0),
    expiredSessionsDeleted: Number(row["expired_sessions_deleted"] ?? 0),
    expiredOauthStatesDeleted: Number(row["expired_oauth_states_deleted"] ?? 0),
    staleLocksDeleted: Number(row["stale_locks_deleted"] ?? 0),
    draftsArchived: Number(row["drafts_archived"] ?? 0),
    duplicateDraftsArchived: Number(row["duplicate_drafts_archived"] ?? 0),
    failedDraftsArchived: Number(row["failed_drafts_archived"] ?? 0),
    articlesArchived: Number(row["articles_archived"] ?? 0),
    uploadsScanned: Number(row["uploads_scanned"] ?? 0),
    uploadsDeleted: Number(row["uploads_deleted"] ?? 0),
    bytesReclaimed: Number(row["bytes_reclaimed"] ?? 0),
    dbMaintenanceDetail: String(row["db_maintenance_detail"] || ""),
    notes: String(row["notes"] || ""),
    createdAt: String(row["created_at"] || "")
  };
}
async function getHousekeepingConfig() {
  const db = await getDb();
  const row = await db.get(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`
  );
  if (row) return mapConfigRow(row);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `INSERT INTO housekeeping_config (id, updated_by, updated_at) VALUES ('default', 'system', ?)
     ON CONFLICT (id) DO NOTHING`,
    [now]
  );
  const seeded = await db.get(
    `SELECT * FROM housekeeping_config WHERE id = 'default'`
  );
  return mapConfigRow(seeded);
}
async function updateHousekeepingConfig(input, actor, ipAddress = "") {
  const db = await getDb();
  const current = await getHousekeepingConfig();
  const nextEnabled = typeof input.enabled === "boolean" ? input.enabled : current.enabled;
  const nextPaused = typeof input.paused === "boolean" ? input.paused : current.paused;
  const nextHour = input.runHourKigali !== void 0 ? Math.min(23, Math.max(0, Math.round(input.runHourKigali))) : current.runHourKigali;
  const nextMinute = input.runMinuteKigali !== void 0 ? Math.min(59, Math.max(0, Math.round(input.runMinuteKigali))) : current.runMinuteKigali;
  const nextDraftDays = input.draftRetentionDays !== void 0 ? Math.min(365, Math.max(1, Math.round(input.draftRetentionDays))) : current.draftRetentionDays;
  const nextFailedDays = input.failedRetentionDays !== void 0 ? Math.min(365, Math.max(1, Math.round(input.failedRetentionDays))) : current.failedRetentionDays;
  const nextArticleDays = input.articleRetentionDays !== void 0 ? Math.min(365, Math.max(1, Math.round(input.articleRetentionDays))) : current.articleRetentionDays;
  const nextTargetDrafts = input.targetActiveDrafts !== void 0 ? Math.min(2e3, Math.max(10, Math.round(input.targetActiveDrafts))) : current.targetActiveDrafts;
  const nextCleanUploads = typeof input.cleanUnusedUploads === "boolean" ? input.cleanUnusedUploads : current.cleanUnusedUploads;
  const nextVacuum = typeof input.vacuumEnabled === "boolean" ? input.vacuumEnabled : current.vacuumEnabled;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.run(
    `UPDATE housekeeping_config
     SET enabled = ?,
         paused = ?,
         run_hour_kigali = ?,
         run_minute_kigali = ?,
         draft_retention_days = ?,
         failed_retention_days = ?,
         article_retention_days = ?,
         target_active_drafts = ?,
         clean_unused_uploads = ?,
         vacuum_enabled = ?,
         updated_by = ?,
         updated_at = ?
     WHERE id = 'default'`,
    [
      nextEnabled,
      nextPaused,
      nextHour,
      nextMinute,
      nextDraftDays,
      nextFailedDays,
      nextArticleDays,
      nextTargetDrafts,
      nextCleanUploads,
      nextVacuum,
      actor.email,
      now
    ]
  );
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "housekeeping.config_updated",
    resourceType: "housekeeping_config",
    resourceId: "default",
    details: `enabled=${nextEnabled}, paused=${nextPaused}, schedule=${String(nextHour).padStart(2, "0")}:${String(nextMinute).padStart(2, "0")} Kigali, draftDays=${nextDraftDays}, failedDays=${nextFailedDays}, articleDays=${nextArticleDays}, targetDrafts=${nextTargetDrafts}`,
    ipAddress
  });
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  return getHousekeepingConfig();
}
async function pauseHousekeeping(actor, ipAddress = "") {
  return updateHousekeepingConfig({ paused: true }, actor, ipAddress);
}
async function resumeHousekeeping(actor, ipAddress = "") {
  return updateHousekeepingConfig({ paused: false }, actor, ipAddress);
}
function computeNextHousekeepingRunKigali(config, now = /* @__PURE__ */ new Date()) {
  if (!config.enabled) return "Disabled";
  if (config.paused) return "Paused";
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  const hh = String(config.runHourKigali).padStart(2, "0");
  const mm = String(config.runMinuteKigali).padStart(2, "0");
  const targetTime = `${hh}:${mm}`;
  if (config.lastRunDate !== zoned.date && zoned.time < targetTime) {
    return `${zoned.date} ${targetTime} EAT`;
  }
  const [y, m, d] = zoned.date.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1));
  const nextDate = tomorrow.toISOString().slice(0, 10);
  return `${nextDate} ${targetTime} EAT`;
}
async function runHousekeepingNow(options = {}) {
  const db = await getDb();
  const config = await getHousekeepingConfig();
  const now = options.now ?? /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  const actor = options.actor ?? { id: "system-housekeeping", email: "housekeeping@newsplus.ink" };
  const triggerType = options.triggerType ?? "manual";
  const ownerToken = `${os3.hostname()}:${process.pid}:${crypto9.randomUUID()}`;
  const acquired = await acquireWorkerLock(db, "daily_housekeeping", ownerToken, 18e4);
  if (!acquired) {
    return {
      executed: false,
      skippedReason: "Daily housekeeping lock is currently held by another process."
    };
  }
  const runId = crypto9.randomUUID();
  const startMs = Date.now();
  let expiredSessionsDeleted = 0;
  let expiredOauthStatesDeleted = 0;
  let staleLocksDeleted = 0;
  let draftsArchived = 0;
  let duplicateDraftsArchived = 0;
  let failedDraftsArchived = 0;
  let articlesArchived = 0;
  let uploadsScanned = 0;
  let uploadsDeleted = 0;
  let bytesReclaimed = 0;
  let dbMaintenanceDetail = "";
  const notes = [];
  try {
    const sessRes = await db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso]);
    expiredSessionsDeleted = sessRes.changes;
    const oauthRes = await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [nowIso]);
    expiredOauthStatesDeleted = oauthRes.changes;
    const lockRes = await db.run(
      `DELETE FROM worker_locks WHERE expires_at <= ? AND lock_name <> 'daily_housekeeping'`,
      [nowIso]
    );
    staleLocksDeleted = lockRes.changes;
    const activeSlotPosts = await db.query(
      `SELECT DISTINCT post_id FROM auto_publish_slots
       WHERE post_id IS NOT NULL
         AND status IN ('planned', 'scheduled', 'pending_approval', 'paused', 'published')`
    );
    const protectedPostIds = new Set(activeSlotPosts.map((r) => String(r.post_id)));
    const archivePost = async (postId, preStatus, reason) => {
      if (protectedPostIds.has(postId)) return false;
      const res = await db.run(
        `UPDATE posts
         SET pre_archive_status = ?,
             archived_at = ?,
             archive_reason = ?,
             archived_by = ?,
             status = 'cancelled',
             is_paused = ?,
             scheduled_at = NULL,
             updated_at = ?
         WHERE id = ?
           AND archived_at IS NULL
           AND status IN ('draft', 'pending_approval', 'failed')
           AND publish_lock_token = ''`,
        [preStatus, nowIso, reason, actor.email, false, nowIso, postId]
      );
      if (res.changes > 0) {
        await syncAutoPublishSlotForPost(postId).catch(() => {
        });
        return true;
      }
      return false;
    };
    const draftCutoffIso = new Date(
      now.getTime() - config.draftRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleDrafts = await db.query(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [draftCutoffIso]
    );
    for (const row of staleDrafts) {
      if (await archivePost(row.id, row.status, "retention:stale-draft")) {
        draftsArchived += 1;
      }
    }
    const failedCutoffIso = new Date(
      now.getTime() - config.failedRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleFailed = await db.query(
      `SELECT id, status FROM posts
       WHERE archived_at IS NULL
         AND status = 'failed'
         AND publish_lock_token = ''
         AND COALESCE(updated_at, created_at) < ?
       LIMIT 500`,
      [failedCutoffIso]
    );
    for (const row of staleFailed) {
      if (await archivePost(row.id, row.status, "retention:stale-failed")) {
        failedDraftsArchived += 1;
      }
    }
    const activeArticlePosts = await db.query(
      `SELECT id, article_id, account_id, platform, status, updated_at, created_at
       FROM posts
       WHERE archived_at IS NULL
         AND article_id IS NOT NULL
         AND status <> 'cancelled'
       ORDER BY updated_at DESC, created_at DESC`
    );
    const strongTargets = /* @__PURE__ */ new Set();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (["published", "scheduled", "approved", "publishing"].includes(p.status)) {
        strongTargets.add(`${p.article_id}:${p.account_id || p.platform}`);
      }
    }
    const seenDraftTargets = /* @__PURE__ */ new Set();
    for (const p of activeArticlePosts) {
      if (!p.article_id) continue;
      if (p.status !== "draft" && p.status !== "pending_approval") continue;
      const targetKey = `${p.article_id}:${p.account_id || p.platform}`;
      if (strongTargets.has(targetKey) || seenDraftTargets.has(targetKey)) {
        if (await archivePost(p.id, p.status, "dedup:superseded-draft")) {
          duplicateDraftsArchived += 1;
        }
      } else {
        seenDraftTargets.add(targetKey);
      }
    }
    const remainingDrafts = await db.query(
      `SELECT id, status, editorial_category, is_rwanda, created_at, updated_at
       FROM posts
       WHERE archived_at IS NULL
         AND status IN ('draft', 'pending_approval')
         AND publish_lock_token = ''`
    );
    const eligibleForCap = remainingDrafts.filter((d) => !protectedPostIds.has(d.id));
    if (remainingDrafts.length > config.targetActiveDrafts && eligibleForCap.length > 0) {
      const excessCount = remainingDrafts.length - config.targetActiveDrafts;
      const sortedLowestFirst = [...eligibleForCap].sort((a, b) => {
        const score = (row) => {
          const rwandaScore = Boolean(row.is_rwanda) ? 1e3 : 0;
          const cat = String(row.editorial_category || "other");
          const catScore = CATEGORY_RETENTION_PRIORITY[cat] ?? 0;
          return rwandaScore + catScore;
        };
        const diff = score(a) - score(b);
        if (diff !== 0) return diff;
        const aTime = new Date(a.updated_at || a.created_at).getTime();
        const bTime = new Date(b.updated_at || b.created_at).getTime();
        return aTime - bTime;
      });
      for (const candidate of sortedLowestFirst.slice(0, excessCount)) {
        if (await archivePost(candidate.id, candidate.status, "cap:target-active-drafts")) {
          draftsArchived += 1;
        }
      }
    }
    const articleCutoffIso = new Date(
      now.getTime() - config.articleRetentionDays * 24 * 60 * 60 * 1e3
    ).toISOString();
    const staleArticles = await db.query(
      `SELECT na.id
       FROM news_articles na
       WHERE na.archived_at IS NULL
         AND COALESCE(na.published_at, na.fetched_at) < ?
         AND NOT EXISTS (
           SELECT 1 FROM posts p
           WHERE p.article_id = na.id
             AND p.archived_at IS NULL
             AND p.status <> 'cancelled'
         )
       LIMIT 1000`,
      [articleCutoffIso]
    );
    for (const art of staleArticles) {
      const res = await db.run(
        `UPDATE news_articles
         SET archived_at = ?, archive_reason = 'retention:stale-article'
         WHERE id = ? AND archived_at IS NULL`,
        [nowIso, art.id]
      );
      articlesArchived += res.changes;
    }
    if (config.cleanUnusedUploads) {
      try {
        const uploadCleanup = await cleanupUnusedUploads();
        uploadsScanned = uploadCleanup.scanned;
        uploadsDeleted = uploadCleanup.deleted.length;
        bytesReclaimed = uploadCleanup.reclaimedBytes;
      } catch (err) {
        notes.push(`Upload cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const runVacuum = options.vacuumOverride !== void 0 ? options.vacuumOverride : config.vacuumEnabled;
    if (runVacuum) {
      const maint = await runSafeDbMaintenance(db);
      dbMaintenanceDetail = maint.detail;
    } else {
      dbMaintenanceDetail = "Skipped by configuration.";
    }
    const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    const notesStr = notes.join(" | ");
    await db.run(
      `INSERT INTO housekeeping_runs (
         id, trigger_type, status, started_at, finished_at, duration_ms,
         expired_sessions_deleted, expired_oauth_states_deleted, stale_locks_deleted,
         drafts_archived, duplicate_drafts_archived, failed_drafts_archived,
         articles_archived, uploads_scanned, uploads_deleted, bytes_reclaimed,
         db_maintenance_detail, notes, created_at
       ) VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runId,
        triggerType,
        nowIso,
        finishedAt,
        durationMs,
        expiredSessionsDeleted,
        expiredOauthStatesDeleted,
        staleLocksDeleted,
        draftsArchived,
        duplicateDraftsArchived,
        failedDraftsArchived,
        articlesArchived,
        uploadsScanned,
        uploadsDeleted,
        bytesReclaimed,
        dbMaintenanceDetail,
        notesStr,
        finishedAt
      ]
    );
    const summaryPayload = {
      runId,
      triggerType,
      durationMs,
      expiredSessionsDeleted,
      expiredOauthStatesDeleted,
      staleLocksDeleted,
      draftsArchived,
      duplicateDraftsArchived,
      failedDraftsArchived,
      articlesArchived,
      uploadsScanned,
      uploadsDeleted,
      bytesReclaimed,
      dbMaintenanceDetail
    };
    await db.run(
      `UPDATE housekeeping_config
       SET last_run_date = ?,
           last_run_at = ?,
           last_status = 'completed',
           last_summary_json = ?,
           updated_at = ?
       WHERE id = 'default'`,
      [zoned.date, finishedAt, JSON.stringify(summaryPayload), finishedAt]
    );
    await recordAuditLog({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "housekeeping.completed",
      resourceType: "housekeeping_run",
      resourceId: runId,
      details: `trigger=${triggerType}, draftsArchived=${draftsArchived}, dupDrafts=${duplicateDraftsArchived}, failedArchived=${failedDraftsArchived}, articlesArchived=${articlesArchived}, sessions=${expiredSessionsDeleted}, oauthStates=${expiredOauthStatesDeleted}, uploadsDeleted=${uploadsDeleted}, bytesReclaimed=${bytesReclaimed}`,
      ipAddress: options.ipAddress ?? ""
    });
    appCache.clear();
    const saved = await db.get(
      `SELECT * FROM housekeeping_runs WHERE id = ?`,
      [runId]
    );
    return {
      executed: true,
      run: saved ? mapRunRow(saved) : void 0
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedAt = (/* @__PURE__ */ new Date()).toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    await db.run(
      `INSERT INTO housekeeping_runs (
           id, trigger_type, status, started_at, finished_at, duration_ms,
           notes, created_at
         ) VALUES (?, ?, 'failed', ?, ?, ?, ?, ?)`,
      [runId, triggerType, nowIso, failedAt, durationMs, errMsg, failedAt]
    ).catch(() => {
    });
    await db.run(
      `UPDATE housekeeping_config
         SET last_run_at = ?, last_status = 'failed', last_summary_json = ?, updated_at = ?
         WHERE id = 'default'`,
      [failedAt, JSON.stringify({ error: errMsg, runId }), failedAt]
    ).catch(() => {
    });
    throw err;
  } finally {
    await releaseWorkerLock(db, "daily_housekeeping", ownerToken).catch(() => {
    });
  }
}
async function runDailyHousekeepingIfDue(options = {}) {
  const config = await getHousekeepingConfig();
  if (!config.enabled) {
    return { executed: false, skippedReason: "Housekeeping is disabled." };
  }
  if (config.paused) {
    return { executed: false, skippedReason: "Housekeeping is paused." };
  }
  const now = options.now ?? /* @__PURE__ */ new Date();
  const zoned = getZonedDateAndTimeParts(now, HOUSEKEEPING_TIMEZONE);
  if (config.lastRunDate === zoned.date) {
    return { executed: false, skippedReason: `Already executed today (${zoned.date}).` };
  }
  const [hhStr, mmStr] = zoned.time.split(":");
  const currentMinuteOfDay = Number(hhStr || 0) * 60 + Number(mmStr || 0);
  const targetMinuteOfDay = config.runHourKigali * 60 + config.runMinuteKigali;
  if (currentMinuteOfDay < targetMinuteOfDay) {
    return {
      executed: false,
      skippedReason: `Scheduled Kigali window (${String(config.runHourKigali).padStart(2, "0")}:${String(config.runMinuteKigali).padStart(2, "0")} EAT) not reached yet.`
    };
  }
  return runHousekeepingNow({
    now,
    triggerType: "scheduled"
  });
}
async function listHousekeepingRuns(limit = 20) {
  const db = await getDb();
  const safeLimit = Math.min(Math.max(1, Math.round(limit)), 100);
  const rows = await db.query(
    `SELECT * FROM housekeeping_runs ORDER BY started_at DESC LIMIT ?`,
    [safeLimit]
  );
  return rows.map(mapRunRow);
}
async function listArchivedPosts(options = {}) {
  const db = await getDb();
  const limit = Math.min(Math.max(1, Math.round(options.limit ?? 25)), 100);
  const offset = Math.max(0, Math.round(options.offset ?? 0));
  const search = (options.search || "").trim();
  const whereParts = ["archived_at IS NOT NULL"];
  const params = [];
  if (search) {
    const pattern = `%${search}%`;
    whereParts.push("(title LIKE ? OR article_title LIKE ? OR archive_reason LIKE ?)");
    params.push(pattern, pattern, pattern);
  }
  const whereClause = `WHERE ${whereParts.join(" AND ")}`;
  const totalRow = await db.get(
    `SELECT COUNT(*) AS cnt FROM posts ${whereClause}`,
    params
  );
  const rows = await db.query(
    `SELECT id, title, platform, pre_archive_status, editorial_category, is_rwanda,
            article_title, article_url, archived_at, archive_reason, archived_by, created_at
     FROM posts
     ${whereClause}
     ORDER BY archived_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return {
    posts: rows.map((r) => {
      const rawPlatform = String(r["platform"] || "linkedin");
      const platform = isValidSocialPlatform(rawPlatform) ? rawPlatform : "linkedin";
      const rawCat = String(r["editorial_category"] || "other");
      return {
        id: String(r["id"]),
        title: String(r["title"] || ""),
        platform,
        preArchiveStatus: String(r["pre_archive_status"] || "draft"),
        editorialCategory: rawCat,
        isRwanda: Boolean(r["is_rwanda"]),
        articleTitle: String(r["article_title"] || ""),
        articleUrl: String(r["article_url"] || ""),
        archivedAt: String(r["archived_at"] || ""),
        archiveReason: String(r["archive_reason"] || ""),
        archivedBy: String(r["archived_by"] || ""),
        createdAt: String(r["created_at"] || "")
      };
    }),
    total: Number(totalRow?.cnt ?? 0),
    limit,
    offset
  };
}
var RestoreConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 409;
  }
};
async function restoreArchivedPost(postId, actor, ipAddress = "") {
  const db = await getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const restoredStatus = await db.transaction(async (tx) => {
    const existing = await tx.get(
      `SELECT id, article_id, account_id, platform, archived_at, pre_archive_status
       FROM posts WHERE id = ?`,
      [postId]
    );
    if (!existing) {
      throw new Error("Archived post not found.");
    }
    if (!existing.archived_at) {
      throw new RestoreConflictError("Post is not currently archived.");
    }
    if (existing.article_id) {
      const conflict = existing.account_id ? await tx.get(
        `SELECT id FROM posts
             WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' AND id <> ?
             LIMIT 1`,
        [existing.article_id, existing.account_id, postId]
      ) : await tx.get(
        `SELECT id FROM posts
             WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' AND id <> ?
             LIMIT 1`,
        [existing.article_id, existing.platform, postId]
      );
      if (conflict) {
        throw new RestoreConflictError(
          "An active post for this article and target account/platform already exists. Cancel or archive the duplicate first."
        );
      }
    }
    const allowedPreStatuses = /* @__PURE__ */ new Set(["draft", "pending_approval", "failed"]);
    const targetStatus = allowedPreStatuses.has(existing.pre_archive_status) ? existing.pre_archive_status : "draft";
    await tx.run(
      `UPDATE posts
       SET status = ?,
           archived_at = NULL,
           archive_reason = '',
           archived_by = '',
           pre_archive_status = '',
           updated_at = ?
       WHERE id = ?`,
      [targetStatus, nowIso, postId]
    );
    return targetStatus;
  });
  await recordAuditLog({
    actorId: actor.id,
    actorEmail: actor.email,
    action: "post.restored_from_archive",
    resourceType: "post",
    resourceId: postId,
    details: `Restored archived post with status=${restoredStatus}`,
    ipAddress
  });
  appCache.clear();
  return { id: postId, restoredStatus };
}
async function getSystemHealthReport() {
  const db = await getDb();
  const [database, config, recentRuns] = await Promise.all([
    getDatabaseStorageStats(db),
    getHousekeepingConfig(),
    listHousekeepingRuns(15)
  ]);
  const worker = getWorkerTelemetrySnapshot();
  const cache = appCache.getStats();
  const rateLimiter = getRateLimiterStats();
  const nextScheduledRunKigali = computeNextHousekeepingRunKigali(config);
  return {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    timezone: HOUSEKEEPING_TIMEZONE,
    database,
    worker,
    cache,
    rateLimiter,
    housekeeping: {
      config,
      recentRuns,
      nextScheduledRunKigali
    }
  };
}

// server.ts
var SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1e3;
var BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/"
};
var STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/auth/callback"
};
function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0].trim();
  return req.ip || "";
}
function parsePaginationParams(query, defaultLimit = 100, maxLimit = 200) {
  const rawLimit = Number(query["limit"]);
  const rawOffset = Number(query["offset"]);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.round(rawLimit), maxLimit) : defaultLimit;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(Math.round(rawOffset), 5e4) : 0;
  return { limit, offset };
}
function invalidateWorkspaceCaches() {
  appCache.del(CACHE_KEYS.DASHBOARD_SUMMARY);
  appCache.del(CACHE_KEYS.SYSTEM_HEALTH);
  appCache.invalidatePrefix(CACHE_KEYS.AUTO_PUBLISH_STATUS);
}
async function resolveSessionUser(req) {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME] || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : void 0);
  if (!rawToken) return null;
  const db = await getDb();
  const tokenHash = hashToken(rawToken);
  const row = await db.get(
    `SELECT s.user_id, s.expires_at, u.email, u.name, u.role, u.active, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now() || !row.active) {
    await db.run("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
    return null;
  }
  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    role: row.role,
    active: Boolean(row.active),
    createdAt: row.created_at
  };
}
function requireOriginForCookieMutation(req, res, next) {
  const usesBearer = Boolean(req.headers.authorization?.startsWith("Bearer "));
  if (!usesBearer && !isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: "Forbidden request origin" });
    return;
  }
  next();
}
function requireAuth(action) {
  return async (req, res, next) => {
    const user = await resolveSessionUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (action && !canUserPerform(user.role, action)) {
      res.status(403).json({ error: `Role '${user.role}' is not permitted to perform '${action}'` });
      return;
    }
    req.authUser = user;
    next();
  };
}
async function createSessionForUser(userId) {
  const db = await getDb();
  const rawToken = crypto10.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [crypto10.randomUUID(), userId, hashToken(rawToken), expiresAt]
  );
  return rawToken;
}
function mapPostRow(row) {
  let hashtags = [];
  let mediaUrls = [];
  let parsedMediaItems = [];
  let platformConfig = {};
  try {
    hashtags = JSON.parse(String(row["hashtags_json"] || "[]"));
  } catch {
    hashtags = [];
  }
  try {
    mediaUrls = JSON.parse(String(row["media_urls_json"] || "[]"));
  } catch {
    mediaUrls = [];
  }
  try {
    parsedMediaItems = JSON.parse(String(row["media_items_json"] || "[]"));
  } catch {
    parsedMediaItems = [];
  }
  try {
    platformConfig = JSON.parse(String(row["platform_config_json"] || "{}"));
  } catch {
    platformConfig = {};
  }
  const platform = isValidSocialPlatform(row["platform"]) ? row["platform"] : "linkedin";
  const mediaItems = normalizeMediaItems(mediaUrls, parsedMediaItems);
  return {
    id: String(row["id"]),
    title: String(row["title"] || ""),
    content: String(row["content"] || ""),
    hashtags,
    mediaUrls,
    mediaItems,
    platformConfig,
    distributionGroupId: String(row["distribution_group_id"] || ""),
    articleId: row["article_id"] ? String(row["article_id"]) : null,
    articleUrl: String(row["article_url"] || ""),
    articleTitle: String(row["article_title"] || ""),
    articleSummary: String(row["article_summary"] || ""),
    articleImageUrl: String(row["article_image_url"] || ""),
    accountId: row["account_id"] ? String(row["account_id"]) : null,
    accountName: row["account_name"] ? String(row["account_name"]) : void 0,
    platform,
    status: String(row["status"]),
    aiGenerated: Boolean(row["ai_generated"]),
    approvalRequired: Boolean(row["approval_required"]),
    approvedBy: row["approved_by"] ? String(row["approved_by"]) : null,
    approvedAt: row["approved_at"] ? String(row["approved_at"]) : null,
    scheduledAt: row["scheduled_at"] ? String(row["scheduled_at"]) : null,
    publishedAt: row["published_at"] ? String(row["published_at"]) : null,
    platformPostId: String(row["platform_post_id"] || ""),
    platformUrl: String(row["platform_url"] || ""),
    errorMessage: String(row["error_message"] || ""),
    retryCount: Number(row["retry_count"] ?? 0),
    idempotencyKey: String(row["idempotency_key"] || ""),
    autoScheduled: Boolean(row["auto_scheduled"]),
    autoScheduleDate: String(row["auto_schedule_date"] || ""),
    autoSlotTime: String(row["auto_slot_time"] || ""),
    isPaused: Boolean(row["is_paused"]),
    editorialCategory: row["editorial_category"] ? String(row["editorial_category"]) : void 0,
    isRwanda: row["is_rwanda"] !== null && row["is_rwanda"] !== void 0 ? Boolean(row["is_rwanda"]) : void 0,
    approvalPolicy: row["approval_policy"] ? String(row["approval_policy"]) : void 0,
    approvalReason: row["approval_reason"] ? String(row["approval_reason"]) : void 0,
    createdBy: String(row["created_by"] || ""),
    createdAt: String(row["created_at"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
function mapAccountRow(row) {
  const platform = isValidSocialPlatform(row["platform"]) ? row["platform"] : "linkedin";
  let metadata = {};
  try {
    metadata = JSON.parse(String(row["metadata_json"] || "{}"));
  } catch {
    metadata = {};
  }
  return {
    id: String(row["id"]),
    platform,
    accountType: String(row["account_type"] || "personal"),
    platformAccountId: String(row["platform_account_id"] || ""),
    profileUrl: String(row["profile_url"] || ""),
    displayName: String(row["display_name"] || ""),
    email: String(row["email"] || ""),
    avatarUrl: String(row["avatar_url"] || ""),
    scopes: String(row["scopes"] || ""),
    status: String(row["status"] || "disconnected"),
    tokenExpiresAt: row["token_expires_at"] ? String(row["token_expires_at"]) : null,
    hasRefreshToken: Boolean(row["encrypted_refresh_token"]),
    metadata,
    parentAccountId: row["parent_account_id"] ? String(row["parent_account_id"]) : null,
    createdAt: String(row["created_at"] || ""),
    updatedAt: String(row["updated_at"] || "")
  };
}
async function upsertPlatformAccounts(userId, items, ipAddress) {
  const db = await getDb();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const savedIds = [];
  await db.transaction(async (tx) => {
    for (const item of items) {
      const expiresAt = item.expiresInSec ? new Date(Date.now() + item.expiresInSec * 1e3).toISOString() : null;
      const encAccess = encryptSecret(item.accessToken);
      const encRefresh = item.refreshToken ? encryptSecret(item.refreshToken) : "";
      const metadataJson = JSON.stringify(item.metadata || {});
      const existing = await tx.get(
        `SELECT id FROM social_accounts WHERE platform = ? AND platform_account_id = ?`,
        [item.platform, item.platformAccountId]
      );
      let accountId = existing?.id;
      if (accountId) {
        await tx.run(
          `UPDATE social_accounts
           SET account_type = ?, profile_url = ?, display_name = ?, email = ?, avatar_url = ?,
               encrypted_access_token = ?, encrypted_refresh_token = ?, token_expires_at = ?,
               scopes = ?, metadata_json = ?, status = 'connected', connected_by = ?, updated_at = ?
           WHERE id = ?`,
          [
            item.accountType,
            item.profileUrl,
            item.displayName,
            item.email,
            item.avatarUrl,
            encAccess,
            encRefresh || "",
            expiresAt,
            item.scopes,
            metadataJson,
            userId,
            now,
            accountId
          ]
        );
      } else {
        accountId = crypto10.randomUUID();
        await tx.run(
          `INSERT INTO social_accounts (
             id, platform, account_type, platform_account_id, profile_url,
             display_name, email, avatar_url, encrypted_access_token,
             encrypted_refresh_token, token_expires_at, scopes, metadata_json, status,
             connected_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?)`,
          [
            accountId,
            item.platform,
            item.accountType,
            item.platformAccountId,
            item.profileUrl,
            item.displayName,
            item.email,
            item.avatarUrl,
            encAccess,
            encRefresh,
            expiresAt,
            item.scopes,
            metadataJson,
            userId,
            now,
            now
          ]
        );
      }
      savedIds.push(accountId);
    }
  });
  for (const item of items) {
    await recordAuditLog({
      actorId: userId,
      actorEmail: item.email || "",
      action: `${item.platform}.account_connected`,
      resourceType: "social_account",
      resourceId: item.platformAccountId,
      details: `Connected ${item.platform} account ${item.displayName} (${item.platformAccountId})`,
      ipAddress
    });
  }
  return savedIds;
}
async function createApp() {
  await getDb();
  await hydrateRuntimeConfigCache();
  if (process.env["NEWSPLUS_NO_AUTOSTART"] !== "1") {
    logStartupConfigWarnings();
  }
  const app = express();
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });
  app.use(express.json({ limit: "15mb" }));
  app.use(cookieParser());
  app.use("/api", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    requireOriginForCookieMutation(req, res, next);
  });
  app.get("/api/health", async (_req, res) => {
    const db = await getDb();
    res.json({ ok: true, dialect: db.dialect, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  app.get("/api/system/env-status", requireAuth("manage_settings"), (_req, res) => {
    res.json(getEnvironmentStatus());
  });
  app.get("/api/auth/session", async (req, res) => {
    const db = await getDb();
    const userCountRow = await db.get("SELECT COUNT(*) as cnt FROM users");
    const userCount = Number(userCountRow?.cnt ?? 0);
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const passcodeConfigured = passcodeStatus.source !== "unset";
    const user = await resolveSessionUser(req);
    res.json({
      needsSetup: userCount === 0 && !passcodeConfigured,
      envPasscodeConfigured: passcodeConfigured,
      authenticated: Boolean(user),
      user,
      defaultAdminEmail: getEffectiveAdminEmail()
    });
  });
  app.post("/api/auth/setup", async (req, res) => {
    const limit = checkRateLimit(`setup:${getClientIp(req)}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: "Too many setup attempts. Try again shortly." });
      return;
    }
    if (getEffectiveAdminPasscodeStatus().source !== "unset") {
      res.status(403).json({ error: "Setup is locked because ADMIN_PASSCODE is configured." });
      return;
    }
    const db = await getDb();
    const existing = await db.get("SELECT COUNT(*) as cnt FROM users");
    if (Number(existing?.cnt ?? 0) > 0) {
      res.status(403).json({ error: "Workspace admin has already been claimed." });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const name = String(req.body?.name || "").trim();
    const password = String(req.body?.password || "");
    if (!email || !email.includes("@")) {
      res.status(400).json({ error: "Please enter a valid admin email address." });
      return;
    }
    if (!name || name.length < 2) {
      res.status(400).json({ error: "Please enter your full name." });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: "Admin password must be at least 8 characters." });
      return;
    }
    const userId = crypto10.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, 'admin', ?, ?)`,
      [userId, email, name, passwordHash, true]
    );
    const sessionToken = await createSessionForUser(userId);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS
    });
    await recordAuditLog({
      actorId: userId,
      actorEmail: email,
      action: "auth.admin_claimed",
      resourceType: "user",
      resourceId: userId,
      ipAddress: getClientIp(req)
    });
    res.status(201).json({
      user: {
        id: userId,
        email,
        name,
        role: "admin",
        active: true,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      }
    });
  });
  app.post("/api/auth/login", async (req, res) => {
    const limit = checkRateLimit(`login:${getClientIp(req)}`, 15, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit exceeded. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const db = await getDb();
    const passcodeStatus = getEffectiveAdminPasscodeStatus();
    const effectiveAdminEmail = getEffectiveAdminEmail();
    let user = await db.get("SELECT * FROM users WHERE LOWER(email) = ?", [email]);
    let passcodeMatched = false;
    if (email === effectiveAdminEmail) {
      if (passcodeStatus.source === "admin" && passcodeStatus.hash) {
        passcodeMatched = await verifyPassword(password, passcodeStatus.hash);
      } else if (passcodeStatus.source === "env" && passcodeStatus.envPlain) {
        passcodeMatched = timingSafeEqualStrings(password, passcodeStatus.envPlain);
      }
    }
    if (passcodeMatched) {
      if (!user) {
        const adminId = crypto10.randomUUID();
        const pwHash = await hashPassword(password);
        await db.run(
          `INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, 'Julius Musoni', 'admin', ?, ?)`,
          [adminId, email, pwHash, true]
        );
        user = await db.get("SELECT * FROM users WHERE id = ?", [adminId]);
      } else if (!user.active) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
    } else {
      if (!user || !user.active) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
      const valid = await verifyPassword(password, user.password_hash);
      if (!valid) {
        res.status(401).json({ error: "Invalid credentials." });
        return;
      }
    }
    if (!user) {
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }
    const sessionToken = await createSessionForUser(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: SESSION_DURATION_MS
    });
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      action: "auth.login",
      resourceType: "user",
      resourceId: user.id,
      ipAddress: getClientIp(req)
    });
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        active: Boolean(user.active),
        createdAt: user.created_at
      }
    });
  });
  app.post("/api/auth/logout", async (req, res) => {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (rawToken) {
      const db = await getDb();
      await db.run("DELETE FROM sessions WHERE token_hash = ?", [hashToken(rawToken)]);
    }
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    res.json({ ok: true });
  });
  app.get("/api/users", requireAuth("manage_users"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      "SELECT id, email, name, role, active, created_at FROM users ORDER BY created_at ASC"
    );
    res.json({
      users: rows.map((r) => ({
        id: String(r["id"]),
        email: String(r["email"]),
        name: String(r["name"]),
        role: String(r["role"]),
        active: Boolean(r["active"]),
        createdAt: String(r["created_at"])
      }))
    });
  });
  app.post("/api/users", requireAuth("manage_users"), async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const name = String(req.body?.name || "").trim();
    const role = String(req.body?.role || "editor");
    const password = String(req.body?.password || "");
    if (!email || !email.includes("@") || !name || password.length < 8) {
      res.status(400).json({ error: "Valid email, name, and 8+ character password are required." });
      return;
    }
    if (!["admin", "editor", "viewer"].includes(role)) {
      res.status(400).json({ error: "Invalid role." });
      return;
    }
    const db = await getDb();
    const existing = await db.get("SELECT id FROM users WHERE LOWER(email) = ?", [email]);
    if (existing) {
      res.status(409).json({ error: "A user with that email already exists." });
      return;
    }
    const id = crypto10.randomUUID();
    const passwordHash = await hashPassword(password);
    await db.run(
      "INSERT INTO users (id, email, name, role, password_hash, active) VALUES (?, ?, ?, ?, ?, ?)",
      [id, email, name, role, passwordHash, true]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "user.created",
      resourceType: "user",
      resourceId: id,
      details: `${email} (${role})`,
      ipAddress: getClientIp(req)
    });
    res.status(201).json({
      user: { id, email, name, role, active: true, createdAt: (/* @__PURE__ */ new Date()).toISOString() }
    });
  });
  app.patch("/api/users/:id", requireAuth("manage_users"), async (req, res) => {
    const targetId = String(req.params["id"] || "");
    const role = req.body?.role;
    const active = req.body?.active;
    if (targetId === req.authUser?.id && active === false) {
      res.status(400).json({ error: "You cannot deactivate your own active admin session." });
      return;
    }
    const db = await getDb();
    const target = await db.get(
      "SELECT id, role, active FROM users WHERE id = ?",
      [targetId]
    );
    if (!target) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    const nextRole = role && ["admin", "editor", "viewer"].includes(role) ? role : target.role;
    const nextActive = typeof active === "boolean" ? active : Boolean(target.active);
    await db.run("UPDATE users SET role = ?, active = ?, updated_at = ? WHERE id = ?", [
      nextRole,
      Boolean(nextActive),
      (/* @__PURE__ */ new Date()).toISOString(),
      targetId
    ]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "user.updated",
      resourceType: "user",
      resourceId: targetId,
      details: `role=${nextRole}, active=${nextActive}`,
      ipAddress: getClientIp(req)
    });
    res.json({ ok: true });
  });
  app.get("/api/platforms", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const accountRows = await db.query(
      `SELECT platform, status FROM social_accounts`
    );
    const ytAudited = isYouTubeAppAudited();
    const ttAudited = isTikTokAppAudited();
    const platforms = ALL_SOCIAL_PLATFORMS.map((p) => {
      const adapter = getPlatformAdapter(p);
      const spec = PLATFORM_SPECS[p];
      const matching = accountRows.filter((a) => a.platform === p);
      let publicPublishingAllowed = true;
      let auditStatusNote = spec.appReviewNotes;
      if (p === "youtube") {
        publicPublishingAllowed = ytAudited;
        auditStatusNote = ytAudited ? "YouTube Data API compliance audit enabled (YOUTUBE_APP_AUDITED=true): Public, Unlisted, and Private uploads permitted." : "Unaudited YouTube API project (YOUTUBE_APP_AUDITED=false): Restricted to Private video uploads only until YouTube API Services compliance audit approval.";
      } else if (p === "tiktok") {
        publicPublishingAllowed = ttAudited;
        auditStatusNote = ttAudited ? "TikTok Content Posting API audit enabled (TIKTOK_APP_AUDITED=true): Public, Friends, and Self-Only direct posting permitted." : "Unaudited TikTok app (TIKTOK_APP_AUDITED=false): Direct posting restricted to SELF_ONLY (Private) until TikTok Content Posting API audit approval.";
      }
      return {
        spec,
        configured: adapter.isConfigured(),
        redirectUri: getPlatformRedirectUri(p),
        accountsCount: matching.length,
        connectedCount: matching.filter((a) => a.status === "connected").length,
        publicPublishingAllowed,
        auditStatusNote
      };
    });
    res.json({ platforms });
  });
  app.get("/api/linkedin/config", requireAuth("view_workspace"), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({
      configured: isLinkedInConfigured(),
      redirectUri: getLinkedInRedirectUri(),
      apiVersion: getLinkedInApiVersion(),
      scopes: LINKEDIN_OAUTH_SCOPES,
      targetProfileUrl: settings.target_linkedin_profile_url
    });
  });
  app.get("/api/linkedin/auth-url", requireAuth("manage_accounts"), async (req, res) => {
    if (!isLinkedInConfigured()) {
      res.status(400).json({
        error: "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are not configured on the server yet. See Settings > LinkedIn Setup."
      });
      return;
    }
    const { state, nonce } = await createOAuthState(req.authUser.id, {
      platform: "linkedin",
      redirectUri: getLinkedInRedirectUri()
    });
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1e3
    });
    const url = buildLinkedInAuthorizeUrl(state);
    res.json({ url });
  });
  app.get("/api/oauth/:platform/auth-url", requireAuth("manage_accounts"), async (req, res) => {
    const rawPlatform = String(req.params["platform"] || "");
    if (!isValidSocialPlatform(rawPlatform)) {
      res.status(400).json({ error: `Unsupported social platform: ${rawPlatform}` });
      return;
    }
    const adapter = getPlatformAdapter(rawPlatform);
    const spec = PLATFORM_SPECS[rawPlatform];
    if (!adapter.isConfigured()) {
      res.status(400).json({
        error: `${spec.label} OAuth credentials are not configured yet. Configure them in Accounts & Setup -> Admin Settings.`
      });
      return;
    }
    const redirectUri = getPlatformRedirectUri(rawPlatform);
    const pkce = rawPlatform === "tiktok" ? generatePkcePair() : void 0;
    const { state, nonce } = await createOAuthState(req.authUser.id, {
      platform: rawPlatform,
      codeVerifier: pkce?.codeVerifier,
      redirectUri
    });
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1e3
    });
    const url = adapter.buildAuthorizeUrl({
      state,
      codeChallenge: pkce?.codeChallenge
    });
    res.json({ url, redirectUri });
  });
  app.get(["/auth/callback", "/auth/callback/"], async (req, res) => {
    const errorParam = typeof req.query["error"] === "string" ? req.query["error"] : void 0;
    const errorDesc = typeof req.query["error_description"] === "string" ? req.query["error_description"] : void 0;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : void 0;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : void 0;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME];
    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);
    const stateCheck = await consumeOAuthState(state, stateNonce);
    if (errorParam || !code || !stateCheck.valid || !stateCheck.userId) {
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, errorDesc || errorParam || "Invalid or expired OAuth state", "LinkedIn", "linkedin"));
      return;
    }
    try {
      const tokenData = await exchangeLinkedInCode(code);
      const profile = await fetchLinkedInMemberProfile(tokenData.access_token);
      const settings = await loadAppSettings();
      await upsertPlatformAccounts(
        stateCheck.userId,
        [
          {
            platform: "linkedin",
            accountType: "personal",
            platformAccountId: profile.sub,
            profileUrl: settings.target_linkedin_profile_url,
            displayName: profile.name,
            email: profile.email,
            avatarUrl: profile.picture,
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token || "",
            expiresInSec: tokenData.expires_in,
            scopes: tokenData.scope || LINKEDIN_OAUTH_SCOPES.join(" "),
            metadata: {}
          }
        ],
        getClientIp(req)
      );
      res.type("html").send(renderOAuthCallbackHtml(true, void 0, "LinkedIn", "linkedin"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "LinkedIn token exchange failed";
      console.error("LinkedIn OAuth callback error:", err);
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, msg, "LinkedIn", "linkedin"));
    }
  });
  app.get(["/auth/callback/:platform", "/auth/callback/:platform/"], async (req, res) => {
    const rawPlatform = String(req.params["platform"] || "");
    if (!isValidSocialPlatform(rawPlatform)) {
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, `Unsupported platform: ${rawPlatform}`));
      return;
    }
    const spec = PLATFORM_SPECS[rawPlatform];
    const errorParam = typeof req.query["error"] === "string" ? req.query["error"] : void 0;
    const errorDesc = typeof req.query["error_description"] === "string" ? req.query["error_description"] : typeof req.query["error_message"] === "string" ? req.query["error_message"] : void 0;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : void 0;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : void 0;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME];
    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);
    const stateCheck = await consumePlatformOAuthState(state, stateNonce, rawPlatform);
    if (errorParam || !code || !stateCheck.valid || !stateCheck.userId) {
      res.status(400).type("html").send(
        renderOAuthCallbackHtml(
          false,
          errorDesc || errorParam || "Invalid or expired OAuth state",
          spec.label,
          rawPlatform
        )
      );
      return;
    }
    try {
      const adapter = getPlatformAdapter(rawPlatform);
      const accountsToUpsert = await adapter.exchangeAuthorizationCode({
        code,
        codeVerifier: stateCheck.codeVerifier,
        redirectUri: stateCheck.redirectUri || getPlatformRedirectUri(rawPlatform)
      });
      await upsertPlatformAccounts(stateCheck.userId, accountsToUpsert, getClientIp(req));
      res.type("html").send(renderOAuthCallbackHtml(true, void 0, spec.label, rawPlatform));
    } catch (err) {
      const msg = err instanceof Error ? err.message : `${spec.label} token exchange failed`;
      console.error(`${spec.label} OAuth callback error:`, err);
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, msg, spec.label, rawPlatform));
    }
  });
  app.get("/api/accounts", requireAuth("view_workspace"), async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts
       ORDER BY updated_at DESC`
    );
    res.json({ accounts: rows.map(mapAccountRow) });
  });
  app.post(
    "/api/accounts/:id/disconnect",
    requireAuth("manage_accounts"),
    async (req, res) => {
      const accountId = String(req.params["id"] || "");
      const db = await getDb();
      const account = await db.get(
        "SELECT id, platform, display_name FROM social_accounts WHERE id = ?",
        [accountId]
      );
      if (!account) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      await db.run(
        `UPDATE social_accounts
         SET status = 'disconnected', encrypted_access_token = '', encrypted_refresh_token = '', updated_at = ?
         WHERE id = ?`,
        [(/* @__PURE__ */ new Date()).toISOString(), accountId]
      );
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: `${account.platform || "social"}.account_disconnected`,
        resourceType: "social_account",
        resourceId: accountId,
        details: `Disconnected ${account.display_name}`,
        ipAddress: getClientIp(req)
      });
      invalidateWorkspaceCaches();
      res.json({ ok: true });
    }
  );
  app.get("/api/dashboard", requireAuth("view_workspace"), async (_req, res) => {
    const cached = appCache.get(CACHE_KEYS.DASHBOARD_SUMMARY);
    if (cached) {
      res.json(cached);
      return;
    }
    const db = await getDb();
    const postCountsRows = await db.query(
      "SELECT status, COUNT(*) as cnt FROM posts WHERE archived_at IS NULL GROUP BY status"
    );
    const countMap = /* @__PURE__ */ new Map();
    for (const r of postCountsRows) {
      countMap.set(r.status, Number(r.cnt));
    }
    const platformStatusRows = await db.query(
      "SELECT platform, status, COUNT(*) as cnt FROM posts WHERE archived_at IS NULL GROUP BY platform, status"
    );
    const accountsRows = await db.query(
      `SELECT id, platform, account_type, platform_account_id, profile_url, display_name,
              email, avatar_url, encrypted_refresh_token, token_expires_at, scopes,
              metadata_json, parent_account_id, status, created_at, updated_at
       FROM social_accounts ORDER BY updated_at DESC`
    );
    const mappedAccounts = accountsRows.map(mapAccountRow);
    const platformBreakdown = ALL_SOCIAL_PLATFORMS.map((p) => {
      const pAccounts = mappedAccounts.filter((a) => a.platform === p);
      const countFor = (st) => platformStatusRows.filter((r) => r.platform === p && r.status === st).reduce((acc, r) => acc + Number(r.cnt), 0);
      return {
        platform: p,
        connectedAccounts: pAccounts.filter((a) => a.status === "connected").length,
        totalAccounts: pAccounts.length,
        published: countFor("published"),
        scheduled: countFor("scheduled"),
        drafts: countFor("draft") + countFor("pending_approval") + countFor("approved"),
        failed: countFor("failed")
      };
    });
    const historyRows = await db.query(
      "SELECT * FROM publishing_history ORDER BY published_at DESC LIMIT 8"
    );
    const upcomingRows = await db.query(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       WHERE p.status = 'scheduled' AND p.archived_at IS NULL
       ORDER BY p.scheduled_at ASC LIMIT 8`
    );
    const historyTotals = await db.query(
      "SELECT status, COUNT(*) as cnt FROM publishing_history GROUP BY status"
    );
    let histPub = 0;
    let histFail = 0;
    for (const r of historyTotals) {
      if (r.status === "published") histPub = Number(r.cnt);
      if (r.status === "failed") histFail = Number(r.cnt);
    }
    const totalAttempts = histPub + histFail;
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1e3).toISOString();
    const recentPubRow = await db.get(
      `SELECT COUNT(*) as cnt FROM publishing_history WHERE status = 'published' AND published_at >= ?`,
      [sevenDaysAgo]
    );
    const articlesCountRow = await db.get(
      "SELECT COUNT(*) as cnt FROM news_articles WHERE archived_at IS NULL"
    );
    const summary = {
      counts: {
        total: (countMap.get("published") ?? 0) + (countMap.get("scheduled") ?? 0) + (countMap.get("draft") ?? 0) + (countMap.get("pending_approval") ?? 0) + (countMap.get("approved") ?? 0) + (countMap.get("publishing") ?? 0) + (countMap.get("failed") ?? 0),
        published: countMap.get("published") ?? 0,
        scheduled: countMap.get("scheduled") ?? 0,
        drafts: countMap.get("draft") ?? 0,
        pendingApproval: countMap.get("pending_approval") ?? 0,
        failed: countMap.get("failed") ?? 0
      },
      platformBreakdown,
      connectedAccounts: mappedAccounts,
      recentActivity: historyRows.map((r) => ({
        id: String(r["id"]),
        postId: String(r["post_id"]),
        accountId: r["account_id"] ? String(r["account_id"]) : null,
        platform: String(r["platform"]),
        accountName: String(r["account_name"] || ""),
        postContent: String(r["post_content"] || ""),
        articleUrl: String(r["article_url"] || ""),
        articleTitle: String(r["article_title"] || ""),
        status: String(r["status"]),
        platformPostId: String(r["platform_post_id"] || ""),
        platformUrl: String(r["platform_url"] || ""),
        errorDetails: String(r["error_details"] || ""),
        approvedBy: String(r["approved_by"] || ""),
        publishedAt: String(r["published_at"] || ""),
        createdAt: String(r["created_at"] || "")
      })),
      upcomingScheduled: upcomingRows.map(mapPostRow),
      performance: {
        successRate: totalAttempts > 0 ? Math.round(histPub / totalAttempts * 100) : 100,
        totalAttempts,
        publishedLast7Days: Number(recentPubRow?.cnt ?? 0),
        articlesSynced: Number(articlesCountRow?.cnt ?? 0),
        note: "Tracks real publishing attempts across LinkedIn, Facebook Pages, Instagram Business, YouTube Data v3, and TikTok Content Posting APIs using official platform identifiers and URLs."
      }
    };
    appCache.set(CACHE_KEYS.DASHBOARD_SUMMARY, summary, 15e3);
    res.json(summary);
  });
  app.get("/api/auto-publish", requireAuth("view_workspace"), async (req, res) => {
    const rawDate = typeof req.query["date"] === "string" ? req.query["date"].trim() : void 0;
    if (rawDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      res.status(400).json({ error: "Invalid date filter. Expected YYYY-MM-DD." });
      return;
    }
    const cacheKey = `${CACHE_KEYS.AUTO_PUBLISH_STATUS}:${rawDate || "today"}`;
    const cached = appCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
    const status = await getAutoPublishDashboardStatus(rawDate || void 0);
    appCache.set(cacheKey, status, 1e4);
    res.json(status);
  });
  app.put("/api/auto-publish/config", requireAuth("manage_settings"), async (req, res) => {
    try {
      const body = req.body ?? {};
      const config = await updateAutoPublishConfig(
        {
          enabled: typeof body.enabled === "boolean" ? body.enabled : void 0,
          paused: typeof body.paused === "boolean" ? body.paused : void 0,
          dailyTarget: body.dailyTarget !== void 0 ? Number(body.dailyTarget) : void 0,
          publishIntervalMinutes: body.publishIntervalMinutes !== void 0 ? Number(body.publishIntervalMinutes) : void 0,
          timezone: typeof body.timezone === "string" ? body.timezone : void 0,
          scheduleTimes: Array.isArray(body.scheduleTimes) ? body.scheduleTimes : void 0,
          regenerateScheduleTimes: typeof body.regenerateScheduleTimes === "boolean" ? body.regenerateScheduleTimes : void 0,
          selectedAccountIds: Array.isArray(body.selectedAccountIds) ? body.selectedAccountIds : void 0,
          approvalMode: body.approvalMode === "automatic" || body.approvalMode === "approval_required" ? body.approvalMode : void 0,
          useAi: typeof body.useAi === "boolean" ? body.useAi : void 0,
          tone: typeof body.tone === "string" ? body.tone : void 0,
          rwandaMinimumShare: body.rwandaMinimumShare !== void 0 ? Number(body.rwandaMinimumShare) : void 0,
          editorialWeights: body.editorialWeights && typeof body.editorialWeights === "object" ? body.editorialWeights : void 0,
          maxCatchupPerRun: body.maxCatchupPerRun !== void 0 ? Number(body.maxCatchupPerRun) : void 0,
          catchupMaxAgeMinutes: body.catchupMaxAgeMinutes !== void 0 ? Number(body.catchupMaxAgeMinutes) : void 0,
          duplicateCooldownHours: body.duplicateCooldownHours !== void 0 ? Number(body.duplicateCooldownHours) : void 0,
          approvedRssFeeds: Array.isArray(body.approvedRssFeeds) ? body.approvedRssFeeds : void 0
        },
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      invalidateWorkspaceCaches();
      const status = await getAutoPublishDashboardStatus();
      res.json({ config, status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Failed to update auto-publish configuration."
      });
    }
  });
  app.post("/api/auto-publish/enable", requireAuth("manage_settings"), async (req, res) => {
    const config = await updateAutoPublishConfig(
      { enabled: true },
      { id: req.authUser.id, email: req.authUser.email },
      getClientIp(req)
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });
  app.post("/api/auto-publish/disable", requireAuth("manage_settings"), async (req, res) => {
    const config = await updateAutoPublishConfig(
      { enabled: false },
      { id: req.authUser.id, email: req.authUser.email },
      getClientIp(req)
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });
  app.post("/api/auto-publish/run-now", requireAuth("manage_settings"), async (req, res) => {
    const limit = checkRateLimit(`auto-run:${req.authUser.id}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Please wait ${limit.retryAfterSec}s before running planner again.` });
      return;
    }
    try {
      const scheduleDate = typeof req.body?.scheduleDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.scheduleDate) ? req.body.scheduleDate : void 0;
      const result = await planDailyAutoPublish({
        scheduleDate,
        forceSyncNews: req.body?.forceSyncNews !== false,
        allowWhenDisabled: Boolean(req.body?.allowWhenDisabled),
        includePastSlots: Boolean(req.body?.includePastSlots),
        actor: { id: req.authUser.id, email: req.authUser.email }
      });
      invalidateWorkspaceCaches();
      const status = await getAutoPublishDashboardStatus(result.scheduleDate);
      res.json({ result, status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Auto-publish planning failed."
      });
    }
  });
  app.post("/api/auto-publish/pause", requireAuth("manage_settings"), async (req, res) => {
    const config = await pauseAutoScheduler(
      { id: req.authUser.id, email: req.authUser.email },
      getClientIp(req)
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });
  app.post("/api/auto-publish/resume", requireAuth("manage_settings"), async (req, res) => {
    const config = await resumeAutoScheduler(
      { id: req.authUser.id, email: req.authUser.email },
      getClientIp(req)
    );
    invalidateWorkspaceCaches();
    const status = await getAutoPublishDashboardStatus();
    res.json({ config, status });
  });
  app.get("/api/articles", requireAuth("view_workspace"), async (req, res) => {
    const db = await getDb();
    const { limit, offset } = parsePaginationParams(req.query, 60, 200);
    const totalRow = await db.get(
      `SELECT COUNT(*) AS cnt FROM news_articles WHERE archived_at IS NULL`
    );
    const total = Number(totalRow?.cnt ?? 0);
    const articleRows = await db.query(
      `SELECT * FROM news_articles
       WHERE archived_at IS NULL
       ORDER BY COALESCE(published_at, fetched_at) DESC, fetched_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    const articleIds = articleRows.map((r) => String(r["id"])).filter(Boolean);
    const postLinks = articleIds.length > 0 ? await db.query(
      `SELECT p.id, p.article_id, p.account_id, sa.display_name as account_name, p.platform, p.status, p.platform_url
             FROM posts p
             LEFT JOIN social_accounts sa ON sa.id = p.account_id
             WHERE p.article_id IN (${articleIds.map(() => "?").join(",")})
               AND p.status <> 'cancelled'
               AND p.archived_at IS NULL`,
      articleIds
    ) : [];
    const linksByArticle = /* @__PURE__ */ new Map();
    for (const row of postLinks) {
      const list = linksByArticle.get(row.article_id) || [];
      const platform = isValidSocialPlatform(row.platform) ? row.platform : "linkedin";
      list.push({
        postId: row.id,
        accountId: row.account_id || null,
        accountName: row.account_name || void 0,
        platform,
        status: row.status,
        platformUrl: row.platform_url || void 0
      });
      linksByArticle.set(row.article_id, list);
    }
    res.json({
      articles: articleRows.map((r) => {
        const id = String(r["id"]);
        const linkedPosts = linksByArticle.get(id) || [];
        return {
          id,
          externalId: String(r["external_id"]),
          title: String(r["title"]),
          articleUrl: String(r["article_url"]),
          originalUrl: String(r["original_url"] || ""),
          summary: String(r["summary"] || ""),
          imageUrl: String(r["image_url"] || ""),
          category: String(r["category"] || ""),
          region: String(r["region"] || ""),
          publisherName: String(r["publisher_name"] || "News+"),
          editorialCategory: r["editorial_category"] ? String(r["editorial_category"]) : void 0,
          isRwanda: r["is_rwanda"] !== null && r["is_rwanda"] !== void 0 ? Boolean(r["is_rwanda"]) : void 0,
          rwandaConfidence: r["rwanda_confidence"] !== null && r["rwanda_confidence"] !== void 0 ? Number(r["rwanda_confidence"]) : void 0,
          publishedAt: r["published_at"] ? String(r["published_at"]) : null,
          fetchedAt: String(r["fetched_at"] || ""),
          status: String(r["status"] || "new"),
          linkedPostId: linkedPosts[0]?.postId ?? null,
          linkedPosts
        };
      }),
      total,
      limit,
      offset,
      hasMore: offset + articleRows.length < total
    });
  });
  app.post("/api/articles/sync", requireAuth("sync_articles"), async (req, res) => {
    const limit = checkRateLimit(`sync:${req.authUser.id}`, 10, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Please wait ${limit.retryAfterSec}s before syncing again.` });
      return;
    }
    try {
      const count = Math.min(Math.max(Number(req.body?.limit ?? 25), 5), 50);
      const result = await syncNewsPlusArticles(count);
      await recordAuditLog({
        actorId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        action: "articles.synced",
        resourceType: "news_articles",
        details: `Fetched ${result.fetched}, inserted ${result.inserted}, updated ${result.updated}`,
        ipAddress: getClientIp(req)
      });
      invalidateWorkspaceCaches();
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to sync News+ articles";
      res.status(502).json({ error: msg });
    }
  });
  app.post("/api/articles/:id/draft", requireAuth("create_post"), async (req, res) => {
    try {
      const articleId = String(req.params["id"] || "");
      const platform = isValidSocialPlatform(req.body?.platform) ? req.body.platform : "linkedin";
      const result = await createDraftFromNewsArticle({
        articleId,
        actorId: req.authUser.id,
        actorEmail: req.authUser.email,
        useAi: false,
        platform,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0,
        accountId: typeof req.body?.accountId === "string" ? req.body.accountId : null
      });
      invalidateWorkspaceCaches();
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create draft from article";
      res.status(400).json({ error: msg });
    }
  });
  app.post("/api/articles/:id/distribute", requireAuth("create_post"), async (req, res) => {
    try {
      const articleId = String(req.params["id"] || "");
      const rawPlatforms = Array.isArray(req.body?.platforms) ? req.body.platforms.filter(isValidSocialPlatform) : [];
      const rawAccountIds = Array.isArray(req.body?.accountIds) ? req.body.accountIds.map((v) => String(v || "").trim()).filter(Boolean) : [];
      if (rawPlatforms.length === 0 && rawAccountIds.length === 0) {
        res.status(400).json({ error: "Select at least one valid target platform or account." });
        return;
      }
      const accountIdsByPlatform = req.body?.accountIdsByPlatform && typeof req.body.accountIdsByPlatform === "object" ? req.body.accountIdsByPlatform : void 0;
      const out = await distributeNewsArticleToPlatforms({
        articleId,
        platforms: rawPlatforms,
        accountIds: rawAccountIds,
        actorId: req.authUser.id,
        actorEmail: req.authUser.email,
        useAi: false,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0,
        accountIdsByPlatform
      });
      invalidateWorkspaceCaches();
      res.status(201).json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to distribute article across platforms";
      res.status(400).json({ error: msg });
    }
  });
  app.post("/api/articles/:id/ignore", requireAuth("sync_articles"), async (req, res) => {
    const articleId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(`UPDATE news_articles SET status = 'ignored' WHERE id = ?`, [articleId]);
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "article.ignored",
      resourceType: "news_article",
      resourceId: articleId,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });
  app.post("/api/ai/generate", requireAuth("create_post"), async (req, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser.id}`, 30, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || "").trim();
    if (!topic) {
      res.status(400).json({ error: "Please provide a topic or editorial brief." });
      return;
    }
    const platform = isValidSocialPlatform(req.body?.platform) ? req.body.platform : "linkedin";
    try {
      const result = await generatePlatformTopicPost({
        topic,
        platform,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0,
        audience: typeof req.body?.audience === "string" ? req.body.audience : void 0,
        includeUrl: typeof req.body?.includeUrl === "string" ? req.body.includeUrl : void 0
      });
      res.json({
        title: result.title,
        content: result.content,
        hashtags: normalizeHashtags(result.hashtags),
        platform
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Editorial draft generation failed";
      res.status(500).json({ error: msg });
    }
  });
  app.post("/api/ai/generate-multi", requireAuth("create_post"), async (req, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser.id}`, 20, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const topic = String(req.body?.topic || "").trim();
    const platforms = Array.isArray(req.body?.platforms) ? req.body.platforms.filter(isValidSocialPlatform) : [];
    if (!topic) {
      res.status(400).json({ error: "Provide a topic or brief for multi-platform draft generation." });
      return;
    }
    if (platforms.length === 0) {
      res.status(400).json({ error: "Select at least one target platform." });
      return;
    }
    try {
      const rawDrafts = await generateMultiPlatformArticleDrafts({
        platforms,
        title: topic.slice(0, 120),
        summary: topic,
        articleUrl: typeof req.body?.includeUrl === "string" ? req.body.includeUrl : "",
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0
      });
      const drafts = {};
      for (const p of platforms) {
        drafts[p] = {
          title: rawDrafts[p].title,
          content: rawDrafts[p].content,
          hashtags: normalizeHashtags(rawDrafts[p].hashtags)
        };
      }
      res.json({ drafts });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Multi-platform template generation failed";
      res.status(500).json({ error: msg });
    }
  });
  app.post("/api/ai/transform", requireAuth("create_post"), async (req, res) => {
    const limit = checkRateLimit(`editorial:${req.authUser.id}`, 40, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const content = String(req.body?.content || "").trim();
    const mode = String(req.body?.mode || "improve");
    const platform = isValidSocialPlatform(req.body?.platform) ? req.body.platform : "linkedin";
    if (!content) {
      res.status(400).json({ error: "Post content is required before formatting." });
      return;
    }
    if (!["rewrite", "shorten", "improve", "hashtags"].includes(mode)) {
      res.status(400).json({ error: "Unsupported formatting mode." });
      return;
    }
    try {
      const result = await transformPostContent({
        content,
        mode,
        platform,
        tone: typeof req.body?.tone === "string" ? req.body.tone : void 0
      });
      res.json({ content: result.content, hashtags: normalizeHashtags(result.hashtags) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Editorial formatting failed";
      res.status(500).json({ error: msg });
    }
  });
  app.post("/api/uploads", requireAuth("create_post"), async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || "");
    const match = /^data:(image\/(?:jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: "Invalid image payload. Supported image formats: JPEG, PNG, and GIF." });
      return;
    }
    const mime = match[1];
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.byteLength === 0 || buffer.byteLength > 5 * 1024 * 1024) {
      res.status(400).json({ error: "Image must be between 1 byte and 5 MB." });
      return;
    }
    const ext = mime.includes("png") ? ".png" : mime.includes("gif") ? ".gif" : ".jpg";
    if (!validateMediaMagicBytes(buffer, ext)) {
      res.status(400).json({ error: "Uploaded image content does not match its declared format." });
      return;
    }
    const filename = `${crypto10.randomUUID()}${ext}`;
    const uploadsDir = getUploadsDir();
    const targetPath = path6.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path6.sep)) {
      res.status(400).json({ error: "Invalid upload path." });
      return;
    }
    fs5.writeFileSync(targetPath, buffer);
    res.status(201).json({
      url: `/api/uploads/${filename}`,
      kind: "image",
      mimeType: mime === "image/jpg" ? "image/jpeg" : mime,
      fileName: filename,
      sizeBytes: buffer.byteLength
    });
  });
  app.post(
    "/api/uploads/media",
    requireAuth("create_post"),
    express.raw({
      type: [
        "video/mp4",
        "video/quicktime",
        "video/webm",
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp",
        "application/octet-stream"
      ],
      limit: "250mb"
    }),
    (req, res) => {
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buffer.byteLength === 0 || buffer.byteLength > 250 * 1024 * 1024) {
        res.status(400).json({ error: "Media file must be between 1 byte and 250 MB." });
        return;
      }
      const rawHeaderMime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      const rawFileNameHeader = String(req.headers["x-file-name"] || "");
      let originalFileName = "media";
      try {
        originalFileName = decodeURIComponent(rawFileNameHeader) || "media";
      } catch {
        originalFileName = rawFileNameHeader || "media";
      }
      const extFromName = path6.extname(originalFileName).toLowerCase();
      const mimeToExt = {
        "video/mp4": ".mp4",
        "video/quicktime": ".mov",
        "video/webm": ".webm",
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/gif": ".gif",
        "image/webp": ".webp"
      };
      const allowedExts = /* @__PURE__ */ new Set([".mp4", ".mov", ".webm", ".jpg", ".jpeg", ".png", ".gif", ".webp"]);
      let ext = mimeToExt[rawHeaderMime] || "";
      if (!ext && allowedExts.has(extFromName)) {
        ext = extFromName === ".jpeg" ? ".jpg" : extFromName;
      }
      if (!ext) {
        res.status(400).json({
          error: "Unsupported media format. Upload MP4, MOV, WebM video or JPEG, PNG, GIF, WebP image."
        });
        return;
      }
      if (!validateMediaMagicBytes(buffer, ext)) {
        res.status(400).json({
          error: "Media file binary header does not match the declared file type or appears corrupted."
        });
        return;
      }
      const filename = `${crypto10.randomUUID()}${ext}`;
      const uploadsDir = getUploadsDir();
      const targetPath = path6.resolve(uploadsDir, filename);
      if (!targetPath.startsWith(uploadsDir + path6.sep)) {
        res.status(400).json({ error: "Invalid upload path." });
        return;
      }
      fs5.writeFileSync(targetPath, buffer);
      const resolvedMime = rawHeaderMime !== "application/octet-stream" && mimeToExt[rawHeaderMime] ? rawHeaderMime : ext === ".mp4" ? "video/mp4" : ext === ".mov" ? "video/quicktime" : ext === ".webm" ? "video/webm" : ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : ext === ".webp" ? "image/webp" : "image/jpeg";
      res.status(201).json({
        url: `/api/uploads/${filename}`,
        kind: inferMediaKind(filename, resolvedMime),
        mimeType: resolvedMime,
        fileName: originalFileName.slice(0, 120),
        sizeBytes: buffer.byteLength
      });
    }
  );
  app.get("/api/uploads/:filename", requireAuth("view_workspace"), (req, res) => {
    const filename = String(req.params["filename"] || "");
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: "Invalid filename" });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path6.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path6.sep) || !fs5.existsSync(resolved)) {
      res.status(404).json({ error: "Media file not found" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.sendFile(resolved);
  });
  app.get("/api/media/public/:filename", (req, res) => {
    const filename = String(req.params["filename"] || "");
    const exp = typeof req.query["exp"] === "string" ? req.query["exp"] : void 0;
    const sig = typeof req.query["sig"] === "string" ? req.query["sig"] : void 0;
    if (!/^[a-zA-Z0-9._-]+$/.test(filename) || !verifySignedMediaToken(filename, exp, sig)) {
      res.status(403).json({ error: "Invalid or expired signed media URL" });
      return;
    }
    const uploadsDir = getUploadsDir();
    const resolved = path6.resolve(uploadsDir, filename);
    if (!resolved.startsWith(uploadsDir + path6.sep) || !fs5.existsSync(resolved)) {
      res.status(404).json({ error: "Media file not found" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cache-Control", "private, no-store");
    res.sendFile(resolved);
  });
  app.get("/api/posts", requireAuth("view_workspace"), async (req, res) => {
    const statusFilter = typeof req.query["status"] === "string" ? req.query["status"] : void 0;
    const platformFilter = typeof req.query["platform"] === "string" && isValidSocialPlatform(req.query["platform"]) ? req.query["platform"] : void 0;
    const includeArchived = req.query["includeArchived"] === "1" || req.query["includeArchived"] === "true";
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();
    const conditions = [];
    const params = [];
    if (!includeArchived) {
      conditions.push("p.archived_at IS NULL");
    }
    if (statusFilter) {
      conditions.push("p.status = ?");
      params.push(statusFilter);
    }
    if (platformFilter) {
      conditions.push("p.platform = ?");
      params.push(platformFilter);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const totalRow = await db.get(
      `SELECT COUNT(*) AS cnt FROM posts p ${whereClause}`,
      params
    );
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query(
      `SELECT p.*, sa.display_name as account_name
       FROM posts p
       LEFT JOIN social_accounts sa ON sa.id = p.account_id
       ${whereClause}
       ORDER BY p.updated_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    res.json({
      posts: rows.map(mapPostRow),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });
  app.post("/api/posts", requireAuth("create_post"), async (req, res) => {
    const content = String(req.body?.content || "").trim();
    if (!content) {
      res.status(400).json({ error: "Post content cannot be empty." });
      return;
    }
    const platform = isValidSocialPlatform(req.body?.platform) ? req.body.platform : "linkedin";
    const title = String(req.body?.title || "").trim();
    const hashtags = normalizeHashtags(Array.isArray(req.body?.hashtags) ? req.body.hashtags : []);
    const rawMediaUrls = Array.isArray(req.body?.mediaUrls) ? req.body.mediaUrls.map(String).filter(Boolean).slice(0, 35) : [];
    const rawMediaItems = Array.isArray(req.body?.mediaItems) ? req.body.mediaItems.slice(0, 35) : [];
    let mediaUrls;
    let sanitizedMediaItems;
    let articleUrl;
    let articleImageUrl;
    try {
      mediaUrls = rawMediaUrls.map((u) => u.startsWith("/api/uploads/") ? u : sanitizeSafeHttpUrl(u));
      sanitizedMediaItems = rawMediaItems.filter((item) => item && typeof item.url === "string" && item.url.trim()).map((item) => ({
        ...item,
        url: item.url.startsWith("/api/uploads/") ? item.url : sanitizeSafeHttpUrl(item.url)
      }));
      articleUrl = sanitizeSafeHttpUrl(String(req.body?.articleUrl || ""));
      articleImageUrl = sanitizeSafeHttpUrl(String(req.body?.articleImageUrl || ""));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid URL" });
      return;
    }
    const mediaItems = normalizeMediaItems(mediaUrls, sanitizedMediaItems);
    const mergedMediaUrls = mediaItems.map((m) => m.url);
    const platformConfig = req.body?.platformConfig && typeof req.body.platformConfig === "object" ? req.body.platformConfig : {};
    const distributionGroupId = typeof req.body?.distributionGroupId === "string" && req.body.distributionGroupId ? req.body.distributionGroupId : "";
    const articleId = typeof req.body?.articleId === "string" && req.body.articleId ? req.body.articleId : null;
    const articleTitle = String(req.body?.articleTitle || "").trim();
    const articleSummary = String(req.body?.articleSummary || "").trim();
    const accountId = typeof req.body?.accountId === "string" && req.body.accountId ? req.body.accountId : null;
    const aiGenerated = Boolean(req.body?.aiGenerated);
    const submitForApproval = Boolean(req.body?.submitForApproval);
    if (submitForApproval) {
      const check = validatePostForPlatform(
        {
          platform,
          title,
          content,
          hashtags,
          mediaItems,
          articleUrl,
          platformConfig
        },
        {
          youtubeAppAudited: isYouTubeAppAudited(),
          tiktokAppAudited: isTikTokAppAudited()
        }
      );
      if (!check.ok) {
        res.status(400).json({ error: check.reason });
        return;
      }
    }
    const db = await getDb();
    if (articleId) {
      const existing = accountId ? await db.get(
        `SELECT id FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' LIMIT 1`,
        [articleId, accountId]
      ) : await db.get(
        `SELECT id FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' LIMIT 1`,
        [articleId, platform]
      );
      if (existing) {
        res.status(409).json({
          error: accountId ? `A ${PLATFORM_SPECS[platform].label} post already exists for this article and target account.` : `An unassigned ${PLATFORM_SPECS[platform].label} post already exists for this News+ article.`,
          existingPostId: existing.id
        });
        return;
      }
    }
    const settings = await loadAppSettings();
    const approvalRequired = settings.require_approval_for_all || aiGenerated && settings.require_approval_for_ai;
    const postId = crypto10.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const status = submitForApproval ? "pending_approval" : "draft";
    await db.run(
      `INSERT INTO posts (
         id, title, content, hashtags_json, media_urls_json, media_items_json,
         platform_config_json, distribution_group_id, article_id,
         article_url, article_title, article_summary, article_image_url,
         account_id, platform, status, ai_generated, approval_required,
         idempotency_key, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        postId,
        title,
        content,
        JSON.stringify(hashtags),
        JSON.stringify(mergedMediaUrls),
        JSON.stringify(mediaItems),
        JSON.stringify(platformConfig),
        distributionGroupId,
        articleId,
        articleUrl,
        articleTitle,
        articleSummary,
        articleImageUrl,
        accountId,
        platform,
        status,
        Boolean(aiGenerated),
        Boolean(approvalRequired),
        `post-${crypto10.randomUUID()}`,
        req.authUser.email,
        now,
        now
      ]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.created",
      resourceType: "post",
      resourceId: postId,
      details: `platform=${platform}, status=${status}`,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    const created = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.status(201).json({ post: mapPostRow(created) });
  });
  app.patch("/api/posts/:id", requireAuth("edit_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const existing = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
    if (!existing) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const currentStatus = String(existing["status"]);
    if (currentStatus === "published" || currentStatus === "publishing") {
      res.status(400).json({ error: "Published posts cannot be edited." });
      return;
    }
    const existingPlatform = isValidSocialPlatform(existing["platform"]) ? existing["platform"] : "linkedin";
    const nextPlatform = isValidSocialPlatform(req.body?.platform) ? req.body.platform : existingPlatform;
    const nextContent = typeof req.body?.content === "string" ? req.body.content.trim() : String(existing["content"]);
    if (!nextContent) {
      res.status(400).json({ error: "Post content cannot be empty." });
      return;
    }
    const nextTitle = typeof req.body?.title === "string" ? req.body.title.trim() : String(existing["title"] || "");
    const nextHashtags = Array.isArray(req.body?.hashtags) ? normalizeHashtags(req.body.hashtags) : JSON.parse(String(existing["hashtags_json"] || "[]"));
    const rawNextMedia = Array.isArray(req.body?.mediaUrls) ? req.body.mediaUrls.map(String).filter(Boolean).slice(0, 35) : JSON.parse(String(existing["media_urls_json"] || "[]"));
    const rawNextMediaItems = Array.isArray(req.body?.mediaItems) ? req.body.mediaItems.slice(0, 35) : JSON.parse(String(existing["media_items_json"] || "[]"));
    let nextMedia;
    let nextMediaItems;
    let nextArticleUrl;
    try {
      nextMedia = rawNextMedia.map((u) => u.startsWith("/api/uploads/") ? u : sanitizeSafeHttpUrl(u));
      const cleanItems = rawNextMediaItems.filter((item) => item && typeof item.url === "string" && item.url.trim()).map((item) => ({
        ...item,
        url: item.url.startsWith("/api/uploads/") ? item.url : sanitizeSafeHttpUrl(item.url)
      }));
      nextMediaItems = normalizeMediaItems(nextMedia, cleanItems);
      nextMedia = nextMediaItems.map((m) => m.url);
      nextArticleUrl = typeof req.body?.articleUrl === "string" ? sanitizeSafeHttpUrl(req.body.articleUrl) : String(existing["article_url"] || "");
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid URL" });
      return;
    }
    const nextPlatformConfig = req.body?.platformConfig && typeof req.body.platformConfig === "object" ? req.body.platformConfig : JSON.parse(String(existing["platform_config_json"] || "{}"));
    const nextAccountId = req.body?.accountId !== void 0 ? req.body.accountId ? String(req.body.accountId) : null : existing["account_id"] ? String(existing["account_id"]) : null;
    const nextAi = typeof req.body?.aiGenerated === "boolean" ? req.body.aiGenerated : Boolean(existing["ai_generated"]);
    const contentChanged = nextPlatform !== existingPlatform || nextContent !== String(existing["content"]) || JSON.stringify(nextHashtags) !== String(existing["hashtags_json"]) || JSON.stringify(nextMedia) !== String(existing["media_urls_json"]) || JSON.stringify(nextPlatformConfig) !== String(existing["platform_config_json"] || "{}") || nextArticleUrl !== String(existing["article_url"] || "");
    const existingArticleId = existing["article_id"] ? String(existing["article_id"]) : null;
    if (existingArticleId) {
      const conflict = nextAccountId ? await db.get(
        `SELECT id FROM posts WHERE article_id = ? AND account_id = ? AND status <> 'cancelled' AND id <> ? LIMIT 1`,
        [existingArticleId, nextAccountId, postId]
      ) : await db.get(
        `SELECT id FROM posts WHERE article_id = ? AND platform = ? AND account_id IS NULL AND status <> 'cancelled' AND id <> ? LIMIT 1`,
        [existingArticleId, nextPlatform, postId]
      );
      if (conflict) {
        res.status(409).json({
          error: nextAccountId ? `Another ${PLATFORM_SPECS[nextPlatform].label} draft already exists for this article and account.` : `Another unassigned ${PLATFORM_SPECS[nextPlatform].label} draft already exists for this article.`,
          existingPostId: conflict.id
        });
        return;
      }
    }
    const transition = resolvePostStatusAfterEdit(currentStatus, contentChanged);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.run(
      `UPDATE posts
       SET platform = ?, title = ?, content = ?, hashtags_json = ?, media_urls_json = ?,
           media_items_json = ?, platform_config_json = ?, article_url = ?,
           account_id = ?, ai_generated = ?, status = ?,
           approved_by = ?, approved_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextPlatform,
        nextTitle,
        nextContent,
        JSON.stringify(nextHashtags),
        JSON.stringify(nextMedia),
        JSON.stringify(nextMediaItems),
        JSON.stringify(nextPlatformConfig),
        nextArticleUrl,
        nextAccountId,
        Boolean(nextAi),
        transition.status,
        transition.clearApproval ? null : existing["approved_by"] ?? null,
        transition.clearApproval ? null : existing["approved_at"] ?? null,
        now,
        postId
      ]
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.updated",
      resourceType: "post",
      resourceId: postId,
      details: transition.clearApproval ? "Approval cleared after edit" : `Updated ${nextPlatform} draft`,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/submit", requireAuth("create_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const row = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
    if (!row) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const post = mapPostRow(row);
    const platformCheck = validatePostForPlatform(
      {
        platform: post.platform,
        title: post.title,
        content: post.content,
        hashtags: post.hashtags,
        mediaItems: post.mediaItems || [],
        articleUrl: post.articleUrl,
        platformConfig: post.platformConfig
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited()
      }
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }
    await db.run(
      `UPDATE posts SET status = 'pending_approval', updated_at = ? WHERE id = ? AND status IN ('draft', 'failed')`,
      [(/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.submitted_for_approval",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/approve", requireAuth("approve_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const row = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
    if (!row) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const mapped = mapPostRow(row);
    if (mapped.status === "published" || mapped.status === "publishing") {
      res.status(400).json({ error: "Post is already published." });
      return;
    }
    const platformCheck = validatePostForPlatform(
      {
        platform: mapped.platform,
        title: mapped.title,
        content: mapped.content,
        hashtags: mapped.hashtags,
        mediaItems: mapped.mediaItems || [],
        articleUrl: mapped.articleUrl,
        platformConfig: mapped.platformConfig
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited()
      }
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextStatus = mapped.scheduledAt ? "scheduled" : "approved";
    await db.run(
      `UPDATE posts SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, req.authUser.email, now, now, postId]
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.approved",
      resourceType: "post",
      resourceId: postId,
      details: `Approved ${mapped.platform} post by ${req.authUser.email}`,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/reject", requireAuth("approve_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(
      `UPDATE posts
       SET status = 'draft', approved_by = NULL, approved_at = NULL, scheduled_at = NULL, updated_at = ?
       WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [(/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.rejected",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/schedule", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const scheduledAtRaw = String(req.body?.scheduledAt || "").trim();
    const parsedDate = new Date(scheduledAtRaw);
    if (!scheduledAtRaw || Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ error: "Valid ISO schedule date/time is required." });
      return;
    }
    const db = await getDb();
    const row = await db.get("SELECT * FROM posts WHERE id = ?", [postId]);
    if (!row) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const mapped = mapPostRow(row);
    const settings = await loadAppSettings();
    const check = validateApprovalForPublish(
      {
        aiGenerated: mapped.aiGenerated,
        approvalRequired: mapped.approvalRequired,
        approvedBy: mapped.approvedBy,
        approvedAt: mapped.approvedAt,
        status: mapped.status
      },
      settings
    );
    if (!check.ok) {
      res.status(400).json({ error: check.reason });
      return;
    }
    const platformCheck = validatePostForPlatform(
      {
        platform: mapped.platform,
        title: mapped.title,
        content: mapped.content,
        hashtags: mapped.hashtags,
        mediaItems: mapped.mediaItems || [],
        articleUrl: mapped.articleUrl,
        platformConfig: mapped.platformConfig
      },
      {
        youtubeAppAudited: isYouTubeAppAudited(),
        tiktokAppAudited: isTikTokAppAudited()
      }
    );
    if (!platformCheck.ok) {
      res.status(400).json({ error: platformCheck.reason });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.run(
      `UPDATE posts SET status = 'scheduled', scheduled_at = ?, error_message = '', updated_at = ? WHERE id = ?`,
      [parsedDate.toISOString(), now, postId]
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.scheduled",
      resourceType: "post",
      resourceId: postId,
      details: `Scheduled ${mapped.platform} for ${parsedDate.toISOString()}`,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/pause", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const row = await db.get("SELECT id, status FROM posts WHERE id = ?", [postId]);
    if (!row) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const status = String(row["status"]);
    if (status === "published" || status === "publishing" || status === "cancelled") {
      res.status(400).json({ error: `Cannot pause a ${status} post.` });
      return;
    }
    await db.run(`UPDATE posts SET is_paused = ?, updated_at = ? WHERE id = ?`, [
      true,
      (/* @__PURE__ */ new Date()).toISOString(),
      postId
    ]);
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.paused",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/resume", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    const row = await db.get("SELECT id, status FROM posts WHERE id = ?", [postId]);
    if (!row) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const status = String(row["status"]);
    if (status === "published" || status === "publishing" || status === "cancelled") {
      res.status(400).json({ error: `Cannot resume a ${status} post.` });
      return;
    }
    await db.run(`UPDATE posts SET is_paused = ?, updated_at = ? WHERE id = ?`, [
      false,
      (/* @__PURE__ */ new Date()).toISOString(),
      postId
    ]);
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.resumed",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    const updated = await db.get(
      `SELECT p.*, sa.display_name as account_name FROM posts p LEFT JOIN social_accounts sa ON sa.id = p.account_id WHERE p.id = ?`,
      [postId]
    );
    invalidateWorkspaceCaches();
    res.json({ post: mapPostRow(updated) });
  });
  app.post("/api/posts/:id/cancel", requireAuth("schedule_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await db.run(
      `UPDATE posts SET status = 'cancelled', is_paused = ?, scheduled_at = NULL, updated_at = ? WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [false, (/* @__PURE__ */ new Date()).toISOString(), postId]
    );
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.cancelled",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });
  app.post("/api/posts/:id/publish", requireAuth("publish_post"), async (req, res) => {
    const limit = checkRateLimit(`publish:${req.authUser.id}`, 20, 6e4);
    if (!limit.allowed) {
      res.status(429).json({ error: `Publish rate limit reached. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const postId = String(req.params["id"] || "");
    const result = await executePublishPost(postId, {
      id: req.authUser.id,
      email: req.authUser.email
    });
    invalidateWorkspaceCaches();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });
  app.delete("/api/posts/:id", requireAuth("delete_post"), async (req, res) => {
    const postId = String(req.params["id"] || "");
    const db = await getDb();
    await syncAutoPublishSlotForPost(postId).catch(() => {
    });
    const resDel = await db.run(
      `DELETE FROM posts WHERE id = ? AND status NOT IN ('published', 'publishing')`,
      [postId]
    );
    if (resDel.changes === 0) {
      res.status(400).json({ error: "Cannot delete published posts or post not found." });
      return;
    }
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "post.deleted",
      resourceType: "post",
      resourceId: postId,
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    res.json({ ok: true });
  });
  app.get("/api/history", requireAuth("view_workspace"), async (req, res) => {
    const platformFilter = typeof req.query["platform"] === "string" && isValidSocialPlatform(req.query["platform"]) ? req.query["platform"] : void 0;
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();
    const whereClause = platformFilter ? "WHERE platform = ?" : "";
    const whereParams = platformFilter ? [platformFilter] : [];
    const totalRow = await db.get(
      `SELECT COUNT(*) AS cnt FROM publishing_history ${whereClause}`,
      whereParams
    );
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query(
      `SELECT * FROM publishing_history ${whereClause} ORDER BY published_at DESC LIMIT ? OFFSET ?`,
      [...whereParams, limit, offset]
    );
    res.json({
      history: rows.map((r) => ({
        id: String(r["id"]),
        postId: String(r["post_id"]),
        accountId: r["account_id"] ? String(r["account_id"]) : null,
        platform: String(r["platform"]),
        accountName: String(r["account_name"] || ""),
        postContent: String(r["post_content"] || ""),
        articleUrl: String(r["article_url"] || ""),
        articleTitle: String(r["article_title"] || ""),
        status: String(r["status"]),
        platformPostId: String(r["platform_post_id"] || ""),
        platformUrl: String(r["platform_url"] || ""),
        errorDetails: String(r["error_details"] || ""),
        approvedBy: String(r["approved_by"] || ""),
        publishedAt: String(r["published_at"] || ""),
        createdAt: String(r["created_at"] || "")
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });
  app.get("/api/audit-logs", requireAuth("view_audit_logs"), async (req, res) => {
    const { limit, offset } = parsePaginationParams(req.query, 100, 200);
    const db = await getDb();
    const totalRow = await db.get("SELECT COUNT(*) AS cnt FROM audit_logs");
    const total = Number(totalRow?.cnt ?? 0);
    const rows = await db.query(
      "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ? OFFSET ?",
      [limit, offset]
    );
    res.json({
      logs: rows.map((r) => ({
        id: String(r["id"]),
        actorId: String(r["actor_id"] || ""),
        actorEmail: String(r["actor_email"] || ""),
        action: String(r["action"]),
        resourceType: String(r["resource_type"] || ""),
        resourceId: String(r["resource_id"] || ""),
        details: String(r["details"] || ""),
        ipAddress: String(r["ip_address"] || ""),
        createdAt: String(r["created_at"] || "")
      })),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total
    });
  });
  app.get("/api/settings", requireAuth("view_workspace"), async (_req, res) => {
    const settings = await loadAppSettings();
    res.json({ settings });
  });
  app.put("/api/settings", requireAuth("manage_settings"), async (req, res) => {
    const body = req.body;
    const db = await getDb();
    const pairs = [];
    if (typeof body.require_approval_for_all === "boolean") {
      pairs.push(["require_approval_for_all", String(body.require_approval_for_all)]);
    }
    if (typeof body.require_approval_for_ai === "boolean") {
      pairs.push(["require_approval_for_ai", String(body.require_approval_for_ai)]);
    }
    if (typeof body.auto_fetch_newsplus === "boolean") {
      pairs.push(["auto_fetch_newsplus", String(body.auto_fetch_newsplus)]);
    }
    if (typeof body.auto_draft_top_articles === "boolean") {
      pairs.push(["auto_draft_top_articles", String(body.auto_draft_top_articles)]);
    }
    if (typeof body.target_linkedin_profile_url === "string" && body.target_linkedin_profile_url.trim()) {
      try {
        pairs.push(["target_linkedin_profile_url", sanitizeSafeHttpUrl(body.target_linkedin_profile_url)]);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Invalid profile URL" });
        return;
      }
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    for (const [key, value] of pairs) {
      const existing = await db.get("SELECT key FROM app_settings WHERE key = ?", [key]);
      if (existing) {
        await db.run("UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?", [value, now, key]);
      } else {
        await db.run("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)", [key, value, now]);
      }
    }
    await recordAuditLog({
      actorId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      action: "settings.updated",
      resourceType: "app_settings",
      details: pairs.map(([k, v]) => `${k}=${v}`).join(", "),
      ipAddress: getClientIp(req)
    });
    invalidateWorkspaceCaches();
    const settings = await loadAppSettings();
    res.json({ settings });
  });
  app.get("/api/admin/settings", requireAuth("manage_settings"), async (_req, res) => {
    try {
      const payload = await getAdminSettingsPayload();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load admin settings" });
    }
  });
  app.post(
    "/api/admin/settings/sqlite/inspect",
    requireAuth("manage_settings"),
    (req, res) => {
      const targetPath = String(req.body?.path || "");
      const inspection = inspectSqliteTargetPath(targetPath);
      res.json({ inspection });
    }
  );
  app.post(
    "/api/admin/settings/bulk",
    requireAuth("manage_settings"),
    async (req, res) => {
      const updates = req.body?.updates && typeof req.body.updates === "object" ? req.body.updates : {};
      try {
        const result = await bulkUpdateSafeAdminSettings(
          updates,
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const payload = await getAdminSettingsPayload();
        res.json({ ...result, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Bulk update failed" });
      }
    }
  );
  app.put(
    "/api/admin/settings/:key",
    requireAuth("manage_settings"),
    async (req, res) => {
      const key = String(req.params["key"] || "");
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await updateAdminSetting(
          key,
          {
            value: typeof req.body?.value === "string" ? req.body.value : void 0,
            generate: Boolean(req.body?.generate),
            confirmSwitch: Boolean(req.body?.confirmSwitch)
          },
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        if (result.sessionRotated) {
          const freshToken = await createSessionForUser(req.authUser.id);
          res.cookie(SESSION_COOKIE_NAME, freshToken, {
            ...BASE_COOKIE_OPTIONS,
            maxAge: SESSION_DURATION_MS
          });
        }
        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          sessionRotated: Boolean(result.sessionRotated),
          pendingRestart: Boolean(result.pendingRestart),
          ...payload
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update setting" });
      }
    }
  );
  app.post(
    "/api/admin/settings/:key/reset",
    requireAuth("manage_settings"),
    async (req, res) => {
      const key = String(req.params["key"] || "");
      if (!isValidAdminSettingKey(key)) {
        res.status(400).json({ error: `Invalid admin setting key: ${key}` });
        return;
      }
      try {
        const result = await resetAdminSetting(
          key,
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const payload = await getAdminSettingsPayload();
        res.json({
          setting: result.setting,
          message: result.message,
          ...payload
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to reset setting" });
      }
    }
  );
  app.post(
    "/api/admin/test/linkedin",
    requireAuth("manage_settings"),
    async (req, res) => {
      const limit = checkRateLimit(`test-li:${req.authUser.id}`, 20, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const diagnostic = await testLinkedInConnection(
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  app.post(
    "/api/admin/test/newsplus",
    requireAuth("manage_settings"),
    async (req, res) => {
      const limit = checkRateLimit(`test-np:${req.authUser.id}`, 20, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const overrideBaseUrl = typeof req.body?.baseUrl === "string" && req.body.baseUrl.trim() ? req.body.baseUrl.trim() : void 0;
      const diagnostic = await testNewsPlusConnection(
        { id: req.authUser.id, email: req.authUser.email },
        overrideBaseUrl,
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  app.post(
    "/api/admin/test/:platform",
    requireAuth("manage_settings"),
    async (req, res) => {
      const rawPlatform = String(req.params["platform"] || "");
      if (!isValidSocialPlatform(rawPlatform)) {
        res.status(404).json({ error: `Unsupported diagnostic target: ${rawPlatform}` });
        return;
      }
      const limit = checkRateLimit(`test-${rawPlatform}:${req.authUser.id}`, 20, 6e4);
      if (!limit.allowed) {
        res.status(429).json({ error: `Rate limit reached. Retry in ${limit.retryAfterSec}s.` });
        return;
      }
      const diagnostic = await testPlatformConnection(
        rawPlatform,
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      const payload = await getAdminSettingsPayload();
      res.json({ diagnostic, ...payload });
    }
  );
  app.get("/api/admin/system-health", requireAuth("manage_settings"), async (_req, res) => {
    try {
      const report = await getSystemHealthReport();
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to load system health report."
      });
    }
  });
  app.put(
    "/api/admin/housekeeping/config",
    requireAuth("manage_settings"),
    async (req, res) => {
      try {
        const body = req.body ?? {};
        const config = await updateHousekeepingConfig(
          {
            enabled: typeof body.enabled === "boolean" ? body.enabled : void 0,
            paused: typeof body.paused === "boolean" ? body.paused : void 0,
            runHourKigali: body.runHourKigali !== void 0 ? Number(body.runHourKigali) : void 0,
            runMinuteKigali: body.runMinuteKigali !== void 0 ? Number(body.runMinuteKigali) : void 0,
            draftRetentionDays: body.draftRetentionDays !== void 0 ? Number(body.draftRetentionDays) : void 0,
            failedRetentionDays: body.failedRetentionDays !== void 0 ? Number(body.failedRetentionDays) : void 0,
            articleRetentionDays: body.articleRetentionDays !== void 0 ? Number(body.articleRetentionDays) : void 0,
            targetActiveDrafts: body.targetActiveDrafts !== void 0 ? Number(body.targetActiveDrafts) : void 0,
            cleanUnusedUploads: typeof body.cleanUnusedUploads === "boolean" ? body.cleanUnusedUploads : void 0,
            vacuumEnabled: typeof body.vacuumEnabled === "boolean" ? body.vacuumEnabled : void 0
          },
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const health = await getSystemHealthReport();
        res.json({ config, health });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Failed to update housekeeping configuration."
        });
      }
    }
  );
  app.post(
    "/api/admin/housekeeping/pause",
    requireAuth("manage_settings"),
    async (req, res) => {
      const config = await pauseHousekeeping(
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      const health = await getSystemHealthReport();
      res.json({ config, health });
    }
  );
  app.post(
    "/api/admin/housekeeping/resume",
    requireAuth("manage_settings"),
    async (req, res) => {
      const config = await resumeHousekeeping(
        { id: req.authUser.id, email: req.authUser.email },
        getClientIp(req)
      );
      const health = await getSystemHealthReport();
      res.json({ config, health });
    }
  );
  app.post(
    "/api/admin/housekeeping/run",
    requireAuth("manage_settings"),
    async (req, res) => {
      if (req.body?.confirm !== true) {
        res.status(400).json({
          error: "Explicit administrator confirmation (confirm: true) is required to run housekeeping."
        });
        return;
      }
      const limit = checkRateLimit(`hk-run:${req.authUser.id}`, 6, 6e4);
      if (!limit.allowed) {
        res.status(429).json({
          error: `Please wait ${limit.retryAfterSec}s before triggering housekeeping again.`
        });
        return;
      }
      try {
        const outcome = await runHousekeepingNow({
          triggerType: "manual",
          actor: { id: req.authUser.id, email: req.authUser.email },
          ipAddress: getClientIp(req)
        });
        const health = await getSystemHealthReport();
        res.json({ outcome, health });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Manual housekeeping run failed."
        });
      }
    }
  );
  app.get(
    "/api/admin/housekeeping/archived",
    requireAuth("manage_settings"),
    async (req, res) => {
      const { limit, offset } = parsePaginationParams(req.query, 25, 100);
      const search = typeof req.query["search"] === "string" ? req.query["search"] : "";
      const result = await listArchivedPosts({ limit, offset, search });
      res.json(result);
    }
  );
  app.post(
    "/api/admin/housekeeping/archived/:id/restore",
    requireAuth("manage_settings"),
    async (req, res) => {
      const postId = String(req.params["id"] || "");
      try {
        const result = await restoreArchivedPost(
          postId,
          { id: req.authUser.id, email: req.authUser.email },
          getClientIp(req)
        );
        const health = await getSystemHealthReport();
        res.json({ ...result, health });
      } catch (err) {
        if (err instanceof RestoreConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        const msg = err instanceof Error ? err.message : "Failed to restore archived post.";
        res.status(msg.includes("not found") ? 404 : 400).json({ error: msg });
      }
    }
  );
  return app;
}
async function startServer() {
  const app = await createApp();
  startBackgroundWorker();
  const port = Number(process.env["PORT"] || 3e3);
  if (process.env["NODE_ENV"] !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path6.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path6.join(distPath, "index.html"));
    });
  }
  app.listen(port, "0.0.0.0", () => {
    console.log(`News+ Social Publisher listening on http://0.0.0.0:${port}`);
  });
}
var isTestRunner = process.env["NEWSPLUS_NO_AUTOSTART"] === "1" || Boolean(process.env["NODE_TEST_CONTEXT"]) || process.argv.some((arg) => arg === "--test" || arg.endsWith(".test.ts"));
if (!isTestRunner) {
  startServer().catch((err) => {
    console.error("Fatal server startup error:", err);
    process.exit(1);
  });
}
export {
  createApp
};
