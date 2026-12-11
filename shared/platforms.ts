import type { SocialPlatform } from './types';

export interface PlatformMediaLimits {
  supportsTextOnly: boolean;
  supportsLinks: boolean;
  supportsImages: boolean;
  supportsVideo: boolean;
  requiresMedia: boolean;
  requiresVideo: boolean;
  maxImages: number;
  maxImageSizeMb: number;
  maxVideoSizeMb: number;
  maxVideoDurationSec: number;
  acceptedImageMimes: string[];
  acceptedVideoMimes: string[];
}

export interface PlatformSpec {
  id: SocialPlatform;
  label: string;
  shortLabel: string;
  accentHex: string;
  badgeTextClass: string;
  maxCaptionLength: number;
  maxTitleLength: number;
  maxHashtags: number;
  recommendedHashtags: number;
  mediaLimits: PlatformMediaLimits;
  oauthCallbackPath: string;
  officialApiName: string;
  requiredScopes: string[];
  appReviewNotes: string;
  publishingRestrictions: string[];
  developerPortalUrl: string;
}

export const ALL_SOCIAL_PLATFORMS: SocialPlatform[] = [
  'linkedin',
  'facebook',
  'instagram',
  'youtube',
  'tiktok',
];

export const PLATFORM_SPECS: Record<SocialPlatform, PlatformSpec> = {
  linkedin: {
    id: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LI',
    accentHex: '#0A66C2',
    badgeTextClass: 'text-[#60a5fa]',
    maxCaptionLength: 3000,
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
      acceptedImageMimes: ['image/jpeg', 'image/png', 'image/gif'],
      acceptedVideoMimes: ['video/mp4'],
    },
    oauthCallbackPath: '/auth/callback',
    officialApiName: 'LinkedIn REST Posts & Media API (/rest/posts)',
    requiredScopes: ['openid', 'profile', 'email', 'w_member_social'],
    appReviewNotes:
      'Self-serve via Share on LinkedIn + Sign In with LinkedIn OpenID Connect. Company page posting (w_organization_social) requires Community Management API review.',
    publishingRestrictions: [
      'Commentary max 3,000 characters; 1–20 images or 1 native video per post.',
      'Personal OAuth tokens expire after 60 days; refresh or reconnect cleanly.',
    ],
    developerPortalUrl: 'https://www.linkedin.com/developers/apps',
  },
  facebook: {
    id: 'facebook',
    label: 'Facebook Pages',
    shortLabel: 'FB',
    accentHex: '#1877F2',
    badgeTextClass: 'text-[#38bdf8]',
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
      acceptedImageMimes: ['image/jpeg', 'image/png', 'image/gif'],
      acceptedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    },
    oauthCallbackPath: '/auth/callback/facebook',
    officialApiName: 'Meta Graph API (/{page-id}/feed, /photos, /videos)',
    requiredScopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
    appReviewNotes:
      'Requires Meta App Review & Business Verification for pages_manage_posts and pages_read_engagement before non-admin/public Page publishing in Live mode.',
    publishingRestrictions: [
      'Publishes to managed Facebook Pages using Page Access Tokens from /me/accounts (personal user profile feed API is deprecated).',
      'Link + photo/video cannot be combined as separate OG attachment cards in a single /photos call; URLs in message stay clickable.',
    ],
    developerPortalUrl: 'https://developers.facebook.com/apps/',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    shortLabel: 'IG',
    accentHex: '#E4405F',
    badgeTextClass: 'text-[#f472b6]',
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
      acceptedImageMimes: ['image/jpeg'],
      acceptedVideoMimes: ['video/mp4', 'video/quicktime'],
    },
    oauthCallbackPath: '/auth/callback/instagram',
    officialApiName: 'Instagram Graph API (/{ig-user-id}/media & /media_publish)',
    requiredScopes: [
      'instagram_basic',
      'instagram_content_publish',
      'pages_show_list',
      'pages_read_engagement',
    ],
    appReviewNotes:
      'Requires an Instagram Professional (Business or Creator) account linked to a Facebook Page, plus Meta App Review & Live Mode for instagram_content_publish.',
    publishingRestrictions: [
      'Text-only posts are NOT permitted by Instagram Graph API; requires at least 1 JPEG image (image/jpeg only, public HTTPS URL), carousel (2–10 JPEGs), or Reels video (MP4/MOV).',
      'Captions do not render clickable external hyperlinks (2,200 chars max, up to 30 hashtags). Rate limit: 50–100 API-published posts per 24h.',
    ],
    developerPortalUrl: 'https://developers.facebook.com/docs/instagram-platform',
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    shortLabel: 'YT',
    accentHex: '#FF0000',
    badgeTextClass: 'text-[#f87171]',
    maxCaptionLength: 5000,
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
      acceptedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    },
    oauthCallbackPath: '/auth/callback/youtube',
    officialApiName: 'YouTube Data API v3 Resumable Upload (videos.insert)',
    requiredScopes: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/userinfo.profile',
    ],
    appReviewNotes:
      'Requires Google Cloud OAuth verification (sensitive/restricted scope review) and YouTube API Services Compliance Audit; unverified apps lock uploads to PRIVATE visibility.',
    publishingRestrictions: [
      'Requires a video file attachment (MP4, MOV, or WebM) plus a Video Title (max 100 chars).',
      'Daily quota cost: videos.insert consumes ~1,600 of default 10,000 quota units/day (~6 uploads/day without quota increase).',
    ],
    developerPortalUrl: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
  },
  tiktok: {
    id: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TT',
    accentHex: '#25F4EE',
    badgeTextClass: 'text-[#2dd4bf]',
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
      acceptedImageMimes: ['image/jpeg', 'image/png', 'image/webp'],
      acceptedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    },
    oauthCallbackPath: '/auth/callback/tiktok',
    officialApiName: 'TikTok Content Posting API v2 (/v2/post/publish/video/init)',
    requiredScopes: ['user.info.basic', 'video.upload', 'video.publish'],
    appReviewNotes:
      'Requires TikTok Login Kit + Content Posting API App Review & Audit. Unaudited apps are strictly restricted to SELF_ONLY (Private) posts.',
    publishingRestrictions: [
      'Requires a video file (direct chunked FILE_UPLOAD) or photo carousel with publicly accessible HTTPS image URLs.',
      'Must query creator_info before posting; commercial disclosure & duet/comment/stitch settings apply per Creator guidelines.',
    ],
    developerPortalUrl: 'https://developers.tiktok.com/apps/',
  },
};

export function isValidSocialPlatform(value: unknown): value is SocialPlatform {
  return (
    value === 'linkedin' ||
    value === 'facebook' ||
    value === 'instagram' ||
    value === 'youtube' ||
    value === 'tiktok'
  );
}

export function getPlatformSpec(platform: SocialPlatform): PlatformSpec {
  return PLATFORM_SPECS[platform];
}
