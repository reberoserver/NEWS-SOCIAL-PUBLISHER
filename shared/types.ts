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

export type SettingSource = 'admin' | 'env' | 'default' | 'unset';

export type SettingHealthStatus =
  | 'ready'
  | 'missing'
  | 'invalid'
  | 'connected'
  | 'connection_failed'
  | 'restart_required';

export type AdminSettingKey =
  | 'APP_URL'
  | 'LINKEDIN_CLIENT_ID'
  | 'LINKEDIN_CLIENT_SECRET'
  | 'LINKEDIN_API_VERSION'
  | 'SQLITE_PATH'
  | 'SESSION_SECRET'
  | 'TOKEN_ENCRYPTION_KEY'
  | 'GEMINI_API_KEY'
  | 'NEWSPLUS_API_BASE'
  | 'ADMIN_EMAIL'
  | 'ADMIN_PASSCODE';

export type AdminSettingGroup =
  | 'runtime'
  | 'linkedin'
  | 'security'
  | 'services'
  | 'admin_access';

export interface AdminSettingSummary {
  key: AdminSettingKey;
  label: string;
  description: string;
  group: AdminSettingGroup;
  isSecret: boolean;
  canGenerate: boolean;
  canReset: boolean;
  requiresRestartOnChange: boolean;
  requiresConfirmation: boolean;
  pendingRestart: boolean;
  source: SettingSource;
  configured: boolean;
  valid: boolean;
  status: SettingHealthStatus;
  statusLabel: string;
  value: string;
  maskedValue: string;
  validationMessage: string;
  updatedAt: string | null;
  updatedBy: string;
}

export interface ServiceConnectionDiagnostic {
  service: 'linkedin' | 'gemini' | 'newsplus' | 'database';
  label: string;
  status: SettingHealthStatus;
  statusLabel: string;
  configSaved: boolean;
  configValid: boolean;
  serviceReachable: boolean | null;
  accountConnected: boolean | null;
  message: string;
  latencyMs: number | null;
  checkedAt: string | null;
  checkedBy: string;
  details: Record<string, string | number | boolean | null>;
}

export interface SqliteInspectionResult {
  inputPath: string;
  resolvedPath: string;
  activePath: string;
  sameAsActive: boolean;
  valid: boolean;
  error?: string;
  fileExists: boolean;
  isDirectory: boolean;
  sizeBytes: number;
  parentDir: string;
  parentDirExists: boolean;
  writable: boolean;
  warning: string;
}

export interface EnvCheckItem {
  key: string;
  requiredFor: string;
  configured: boolean;
  valid: boolean;
  source: SettingSource;
  pendingRestart?: boolean;
  note: string;
}

export interface EnvironmentStatusReport {
  readyForProduction: boolean;
  nodeVersion: string;
  databaseDialect: 'postgres' | 'sqlite';
  activeSqlitePath: string;
  configuredSqlitePath: string;
  sqliteRestartRequired: boolean;
  linkedinConfigured: boolean;
  geminiConfigured: boolean;
  appUrl: string;
  linkedinApiVersion: string;
  newsplusApiBase: string;
  warnings: string[];
  checks: EnvCheckItem[];
}

export interface AdminSettingsResponse {
  settings: AdminSettingSummary[];
  services: ServiceConnectionDiagnostic[];
  environment: EnvironmentStatusReport;
  sqliteInspection: SqliteInspectionResult;
  restartRequiredKeys: AdminSettingKey[];
}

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
