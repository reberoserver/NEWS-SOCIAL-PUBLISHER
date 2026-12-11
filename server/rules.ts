import type { AppSettingsMap, PostStatus, UserRole } from '../shared/types.ts';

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

const ROLE_PERMISSIONS: Record<UserRole, Set<WorkspaceAction>> = {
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

export function canUserPerform(role: UserRole, action: WorkspaceAction): boolean {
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
