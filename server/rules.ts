import type {
  AppSettingsMap,
  PlatformPostConfig,
  PostMediaItem,
  PostStatus,
  SocialPlatform,
} from '../shared/types.ts';
import { getPlatformSpec } from '../shared/platforms.ts';

export type WorkspaceAction =
  | 'view_workspace'
  | 'create_post'
  | 'edit_post'
  | 'delete_post'
  | 'use_ai'
  | 'sync_articles'
  | 'approve_post'
  | 'schedule_post'
  | 'publish_post'
  | 'manage_accounts'
  | 'manage_settings'
  | 'manage_users'
  | 'view_audit_logs';

const ROLE_PERMISSIONS: Record<'admin' | 'editor' | 'viewer', Set<WorkspaceAction>> = {
  viewer: new Set(['view_workspace']),
  editor: new Set([
    'view_workspace',
    'create_post',
    'edit_post',
    'use_ai',
    'sync_articles',
    'schedule_post',
  ]),
  admin: new Set([
    'view_workspace',
    'create_post',
    'edit_post',
    'delete_post',
    'use_ai',
    'sync_articles',
    'approve_post',
    'schedule_post',
    'publish_post',
    'manage_accounts',
    'manage_settings',
    'manage_users',
    'view_audit_logs',
  ]),
};

export function canUserPerform(
  role: 'admin' | 'editor' | 'viewer',
  action: WorkspaceAction,
): boolean {
  return ROLE_PERMISSIONS[role]?.has(action) ?? false;
}

export function normalizeHashtag(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
  return cleaned ? `#${cleaned}` : '';
}

export function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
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

export const LINKEDIN_MAX_COMMENTARY_LENGTH = 3000;

export function buildLinkedInCommentary(
  content: string,
  hashtags: string[],
  articleUrl?: string,
): string {
  const base = content.trim();
  const normalizedTags = normalizeHashtags(hashtags);

  // Append hashtags only if not already embedded in body
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase()),
  );

  const parts: string[] = [base];
  if (articleUrl && articleUrl.trim() && !base.includes(articleUrl.trim())) {
    parts.push(`Read full story on News+: ${articleUrl.trim()}`);
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(' '));
  }

  const combined = parts.filter(Boolean).join('\n\n');
  if (combined.length <= LINKEDIN_MAX_COMMENTARY_LENGTH) {
    return combined;
  }
  return `${combined.slice(0, LINKEDIN_MAX_COMMENTARY_LENGTH - 1).trimEnd()}…`;
}

export function formatPlatformContent(
  platform: SocialPlatform,
  input: {
    content: string;
    hashtags: string[];
    articleUrl?: string;
    title?: string;
  },
): { text: string; title: string; hashtags: string[] } {
  if (platform === 'linkedin') {
    const text = buildLinkedInCommentary(input.content, input.hashtags, input.articleUrl);
    return {
      text,
      title: (input.title || '').trim(),
      hashtags: normalizeHashtags(input.hashtags),
    };
  }

  const spec = getPlatformSpec(platform);
  const base = input.content.trim();
  const normalizedTags = normalizeHashtags(input.hashtags).slice(0, spec.maxHashtags);
  const missingTags = normalizedTags.filter(
    (tag) => !base.toLowerCase().includes(tag.toLowerCase()),
  );

  const parts: string[] = [base];
  const urlTrimmed = (input.articleUrl || '').trim();

  if ((platform === 'facebook' || platform === 'youtube') && urlTrimmed && !base.includes(urlTrimmed)) {
    parts.push(`Full story on News+: ${urlTrimmed}`);
  } else if (platform === 'instagram' && urlTrimmed && !base.includes(urlTrimmed) && !base.toLowerCase().includes('newsplus.ink')) {
    parts.push('Full coverage on News+ (newsplus.ink)');
  }

  if (missingTags.length > 0) {
    parts.push(missingTags.join(' '));
  }

  let combined = parts.filter(Boolean).join('\n\n');
  if (combined.length > spec.maxCaptionLength) {
    combined = `${combined.slice(0, spec.maxCaptionLength - 1).trimEnd()}…`;
  }

  const formattedTitle = (input.title || '').trim().slice(0, spec.maxTitleLength);
  return {
    text: combined,
    title: formattedTitle,
    hashtags: normalizedTags,
  };
}

export function inferMediaKind(url: string, mimeType?: string): 'image' | 'video' {
  if (mimeType?.startsWith('video/')) return 'video';
  const cleanUrl = url.split('?')[0].toLowerCase();
  if (
    cleanUrl.endsWith('.mp4') ||
    cleanUrl.endsWith('.mov') ||
    cleanUrl.endsWith('.webm') ||
    cleanUrl.endsWith('.m4v')
  ) {
    return 'video';
  }
  return 'image';
}

export function normalizeMediaItems(
  mediaUrls: string[],
  mediaItems?: PostMediaItem[],
): PostMediaItem[] {
  const byUrl = new Map<string, PostMediaItem>();
  for (const item of mediaItems || []) {
    if (!item?.url) continue;
    byUrl.set(item.url, {
      url: item.url,
      kind: item.kind === 'video' ? 'video' : inferMediaKind(item.url, item.mimeType),
      mimeType: item.mimeType,
      fileName: item.fileName,
      sizeBytes: item.sizeBytes,
    });
  }
  for (const url of mediaUrls || []) {
    if (!url || byUrl.has(url)) continue;
    byUrl.set(url, {
      url,
      kind: inferMediaKind(url),
    });
  }
  return Array.from(byUrl.values());
}

export function validatePostForPlatform(
  input: {
    platform: SocialPlatform;
    title: string;
    content: string;
    hashtags: string[];
    mediaItems: PostMediaItem[];
    articleUrl?: string;
    platformConfig?: PlatformPostConfig;
    compliance?: {
      youtubeAppAudited?: boolean;
      tiktokAppAudited?: boolean;
    };
  },
  complianceOverride?: {
    youtubeAppAudited?: boolean;
    tiktokAppAudited?: boolean;
  },
): { ok: true } | { ok: false; reason: string } {
  const compliance = complianceOverride ?? input.compliance;
  const spec = getPlatformSpec(input.platform);
  const images = input.mediaItems.filter((m) => m.kind === 'image');
  const videos = input.mediaItems.filter((m) => m.kind === 'video');

  if (!input.content.trim()) {
    return { ok: false, reason: 'Post text / caption cannot be empty.' };
  }

  const formatted = formatPlatformContent(input.platform, {
    content: input.content,
    hashtags: input.hashtags,
    articleUrl: input.articleUrl,
    title: input.platformConfig?.youtubeTitle || input.title,
  });

  if (formatted.text.length > spec.maxCaptionLength) {
    return {
      ok: false,
      reason: `${spec.label} caption exceeds maximum ${spec.maxCaptionLength} characters.`,
    };
  }

  if (input.platform === 'instagram') {
    if (images.length === 0 && videos.length === 0) {
      return {
        ok: false,
        reason:
          'Instagram Graph API requires at least one JPEG image or Reels video. Text-only Instagram posts are not permitted.',
      };
    }
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Instagram supports at most ${spec.mediaLimits.maxImages} images per carousel.`,
      };
    }
    for (const img of images) {
      const mime = (img.mimeType || '').toLowerCase();
      const urlClean = img.url.split('?')[0].toLowerCase();
      const isNonJpegMime = Boolean(mime && mime !== 'image/jpeg' && mime !== 'image/jpg');
      const isExplicitNonJpegExt =
        !mime && /\.(png|gif|webp|bmp|svg)$/i.test(urlClean);
      if (isNonJpegMime || isExplicitNonJpegExt) {
        return {
          ok: false,
          reason:
            'Instagram Graph API image containers only accept JPEG (image/jpeg) files. Upload a .jpg/.jpeg image or a Reels MP4/MOV video.',
        };
      }
    }
  }

  if (input.platform === 'youtube') {
    if (videos.length === 0) {
      return {
        ok: false,
        reason:
          'YouTube Data API v3 requires a video upload (MP4, MOV, or WebM) to publish a video.',
      };
    }
    const ytTitle = (input.platformConfig?.youtubeTitle || input.title || '').trim();
    if (!ytTitle) {
      return {
        ok: false,
        reason: 'YouTube requires a Video Title (max 100 characters).',
      };
    }
    const ytAudited = compliance?.youtubeAppAudited ?? true;
    const requestedYtPrivacy = input.platformConfig?.youtubePrivacyStatus || 'private';
    if (!ytAudited && requestedYtPrivacy !== 'private') {
      return {
        ok: false,
        reason:
          'YouTube app has not passed Google API Services Compliance Audit (YOUTUBE_APP_AUDITED=false). Unaudited apps can only upload with "private" visibility.',
      };
    }
  }

  if (input.platform === 'tiktok') {
    if (videos.length === 0 && images.length === 0) {
      return {
        ok: false,
        reason:
          'TikTok Content Posting API v2 requires a video file or photo carousel images.',
      };
    }
    const ttAudited = compliance?.tiktokAppAudited ?? true;
    const requestedTtPrivacy = input.platformConfig?.tiktokPrivacyLevel || 'SELF_ONLY';
    if (!ttAudited && requestedTtPrivacy !== 'SELF_ONLY') {
      return {
        ok: false,
        reason:
          'TikTok app has not passed Content Posting API Audit (TIKTOK_APP_AUDITED=false). Unaudited apps are restricted to "SELF_ONLY" (private) visibility.',
      };
    }
  }

  if (input.platform === 'facebook') {
    if (images.length > spec.mediaLimits.maxImages) {
      return {
        ok: false,
        reason: `Facebook Pages support up to ${spec.mediaLimits.maxImages} attached photos per post.`,
      };
    }
    const fbType = input.platformConfig?.facebookPostType || 'auto';
    if (fbType === 'photo' && images.length === 0) {
      return {
        ok: false,
        reason: 'Facebook Page photo post requires at least 1 attached image.',
      };
    }
    if (fbType === 'video' && videos.length === 0) {
      return {
        ok: false,
        reason: 'Facebook Page video post requires an attached video.',
      };
    }
    if (fbType === 'link' && !(input.articleUrl || '').trim()) {
      return {
        ok: false,
        reason: 'Facebook Page link post requires an Attached Article URL.',
      };
    }
  }

  if (input.platform === 'linkedin' && images.length > spec.mediaLimits.maxImages) {
    return {
      ok: false,
      reason: `LinkedIn supports up to ${spec.mediaLimits.maxImages} images per post.`,
    };
  }

  return { ok: true };
}

export function validateApprovalForPublish(
  post: {
    aiGenerated: boolean;
    approvalRequired: boolean;
    approvedBy: string | null;
    approvedAt: string | null;
    status: PostStatus;
  },
  settings: Pick<AppSettingsMap, 'require_approval_for_all' | 'require_approval_for_ai'>,
): { ok: true } | { ok: false; reason: string } {
  if (post.status === 'published') {
    return { ok: false, reason: 'Post has already been published.' };
  }
  if (post.status === 'publishing') {
    return { ok: false, reason: 'Post publication is already in progress.' };
  }
  if (post.status === 'cancelled') {
    return { ok: false, reason: 'Cancelled posts cannot be published.' };
  }

  const mustBeApproved =
    post.approvalRequired ||
    settings.require_approval_for_all ||
    (post.aiGenerated && settings.require_approval_for_ai);

  if (mustBeApproved && (!post.approvedBy || !post.approvedAt)) {
    return {
      ok: false,
      reason: post.aiGenerated
        ? 'Approval policy blocks publishing AI-generated content until an Admin approves it.'
        : 'Approval policy requires Admin approval before publishing or scheduling.',
    };
  }

  return { ok: true };
}

export function resolvePostStatusAfterEdit(
  currentStatus: PostStatus,
  contentChanged: boolean,
): { status: PostStatus; clearApproval: boolean } {
  if (currentStatus === 'published' || currentStatus === 'publishing') {
    return { status: currentStatus, clearApproval: false };
  }
  if (contentChanged && (currentStatus === 'approved' || currentStatus === 'scheduled')) {
    return { status: 'pending_approval', clearApproval: true };
  }
  return { status: currentStatus, clearApproval: false };
}
