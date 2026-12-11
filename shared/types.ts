export type UserRole = 'admin' | 'editor' | 'viewer';

export type PostStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'cancelled';

export type AccountStatus = 'connected' | 'expired' | 'disconnected';

export interface WorkspaceUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface SocialAccountSummary {
  id: string;
  platform: 'linkedin';
  accountType: 'personal' | 'organization';
  platformAccountId: string;
  profileUrl: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  scopes: string;
  status: AccountStatus;
  tokenExpiresAt: string | null;
  hasRefreshToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NewsArticleItem {
  id: string;
  externalId: string;
  title: string;
  articleUrl: string;
  originalUrl: string;
  summary: string;
  imageUrl: string;
  category: string;
  region: string;
  publisherName: string;
  publishedAt: string | null;
  fetchedAt: string;
  status: 'new' | 'drafted' | 'ignored';
  linkedPostId: string | null;
}

export interface PostRecord {
  id: string;
  title: string;
  content: string;
  hashtags: string[];
  mediaUrls: string[];
  articleId: string | null;
  articleUrl: string;
  articleTitle: string;
  articleSummary: string;
  articleImageUrl: string;
  accountId: string | null;
  accountName?: string;
  platform: 'linkedin';
  status: PostStatus;
  aiGenerated: boolean;
  approvalRequired: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  scheduledAt: string | null;
  publishedAt: string | null;
  platformPostId: string;
  errorMessage: string;
  retryCount: number;
  idempotencyKey: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishingHistoryItem {
  id: string;
  postId: string;
  accountId: string | null;
  platform: string;
  accountName: string;
  postContent: string;
  articleUrl: string;
  articleTitle: string;
  status: 'published' | 'failed';
  platformPostId: string;
  errorDetails: string;
  approvedBy: string;
  publishedAt: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: string;
  ipAddress: string;
  createdAt: string;
}

export interface AppSettingsMap {
  require_approval_for_all: boolean;
  require_approval_for_ai: boolean;
  auto_fetch_newsplus: boolean;
  auto_draft_top_articles: boolean;
  default_timezone: string;
  target_linkedin_profile_url: string;
}

export interface DashboardSummary {
  counts: {
    total: number;
    published: number;
    scheduled: number;
    drafts: number;
    pendingApproval: number;
    failed: number;
  };
  connectedAccounts: SocialAccountSummary[];
  recentActivity: PublishingHistoryItem[];
  upcomingScheduled: PostRecord[];
  performance: {
    successRate: number;
    totalAttempts: number;
    publishedLast7Days: number;
    articlesSynced: number;
    note: string;
  };
}
