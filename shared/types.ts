export type UserRole = 'admin' | 'editor' | 'viewer';

export type SocialPlatform = 'linkedin' | 'facebook' | 'instagram' | 'youtube' | 'tiktok';

export type SocialAccountType =
  | 'personal'
  | 'organization'
  | 'page'
  | 'business'
  | 'creator'
  | 'channel';

export type MediaKind = 'image' | 'video';

export interface PostMediaItem {
  url: string;
  kind: MediaKind;
  mimeType?: string;
  fileName?: string;
  sizeBytes?: number;
}

export interface PlatformPostConfig {
  // YouTube specific
  youtubeTitle?: string;
  youtubePrivacyStatus?: 'public' | 'unlisted' | 'private';
  youtubeCategoryId?: string;
  youtubeMadeForKids?: boolean;
  // Instagram specific
  instagramMediaType?: 'IMAGE' | 'REELS' | 'CAROUSEL';
  instagramShareToFeed?: boolean;
  // Facebook Pages specific
  facebookPostType?: 'auto' | 'text' | 'link' | 'photo' | 'video';
  // TikTok specific
  tiktokPrivacyLevel?:
    | 'PUBLIC_TO_EVERYONE'
    | 'MUTUAL_FOLLOW_FRIENDS'
    | 'FOLLOWER_OF_CREATOR'
    | 'SELF_ONLY';
  tiktokDisableComment?: boolean;
  tiktokDisableDuet?: boolean;
  tiktokDisableStitch?: boolean;
  tiktokPostMode?: 'DIRECT_POST' | 'MEDIA_UPLOAD';
}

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
  | 'FACEBOOK_APP_ID'
  | 'FACEBOOK_APP_SECRET'
  | 'META_GRAPH_API_VERSION'
  | 'GOOGLE_CLIENT_ID'
  | 'GOOGLE_CLIENT_SECRET'
  | 'YOUTUBE_APP_AUDITED'
  | 'TIKTOK_CLIENT_KEY'
  | 'TIKTOK_CLIENT_SECRET'
  | 'TIKTOK_APP_AUDITED'
  | 'SQLITE_PATH'
  | 'SESSION_SECRET'
  | 'TOKEN_ENCRYPTION_KEY'
  | 'NEWSPLUS_API_BASE'
  | 'ADMIN_EMAIL'
  | 'ADMIN_PASSCODE';

export type AdminSettingGroup =
  | 'runtime'
  | 'linkedin'
  | 'meta'
  | 'youtube'
  | 'tiktok'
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

export type DiagnosticServiceId =
  | 'linkedin'
  | 'facebook'
  | 'instagram'
  | 'youtube'
  | 'tiktok'
  | 'newsplus'
  | 'database';

export interface ServiceConnectionDiagnostic {
  service: DiagnosticServiceId;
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
  facebookConfigured: boolean;
  instagramConfigured: boolean;
  youtubeConfigured: boolean;
  tiktokConfigured: boolean;
  youtubeAppAudited: boolean;
  tiktokAppAudited: boolean;
  appUrl: string;
  linkedinApiVersion: string;
  metaGraphApiVersion: string;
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
  platform: SocialPlatform;
  accountType: SocialAccountType;
  platformAccountId: string;
  profileUrl: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  scopes: string;
  status: AccountStatus;
  metadata?: Record<string, unknown>;
  parentAccountId?: string | null;
  tokenExpiresAt: string | null;
  hasRefreshToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ArticleLinkedPostRef {
  postId: string;
  platform: SocialPlatform;
  accountId: string | null;
  accountName?: string;
  status: PostStatus;
  platformUrl?: string;
}

export type EditorialCategory =
  | 'sports'
  | 'entertainment'
  | 'politics'
  | 'business_tech'
  | 'other';

export interface EditorialWeights {
  sports: number;
  entertainment: number;
  politics: number;
  business_tech: number;
  other: number;
}

export interface ApprovedRssFeed {
  id: string;
  name: string;
  url: string;
  defaultCategory?: EditorialCategory;
  defaultRegion?: string;
  enabled: boolean;
}

export interface RwandaCoverageMetrics {
  windowHours: number;
  targetPercentage: number;
  totalPublished: number;
  rwandaPublished: number;
  percentage: number;
  shortfallCount: number;
  onTarget: boolean;
  plannedRwandaToday: number;
  plannedTotalToday: number;
}

export interface EditorialCategoryMetric {
  category: EditorialCategory;
  label: string;
  targetPercentage: number;
  publishedCount: number;
  actualPercentage: number;
}

export interface WorkerHealthSummary {
  status: 'healthy' | 'paused' | 'disabled' | 'attention' | 'idle';
  lastTickAt: string | null;
  lastRunAt: string | null;
  lastPublishedAt: string | null;
  lastError: string;
  activeLocks: number;
  message: string;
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
  editorialCategory?: EditorialCategory;
  isRwanda?: boolean;
  rwandaConfidence?: number;
  linkedPostId: string | null;
  linkedPosts: ArticleLinkedPostRef[];
}

export interface PostRecord {
  id: string;
  title: string;
  content: string;
  hashtags: string[];
  mediaUrls: string[];
  mediaItems: PostMediaItem[];
  articleId: string | null;
  articleUrl: string;
  articleTitle: string;
  articleSummary: string;
  articleImageUrl: string;
  accountId: string | null;
  accountName?: string;
  platform: SocialPlatform;
  distributionGroupId: string;
  platformConfig: PlatformPostConfig;
  platformUrl: string;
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
  autoScheduled?: boolean;
  autoScheduleDate?: string;
  autoSlotTime?: string;
  isPaused?: boolean;
  editorialCategory?: EditorialCategory;
  isRwanda?: boolean;
  approvalPolicy?: string;
  approvalReason?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishingHistoryItem {
  id: string;
  postId: string;
  accountId: string | null;
  platform: SocialPlatform | string;
  accountName: string;
  postContent: string;
  articleUrl: string;
  articleTitle: string;
  status: 'published' | 'failed';
  platformPostId: string;
  platformUrl: string;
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

export interface PlatformBreakdownItem {
  platform: SocialPlatform;
  connectedAccounts: number;
  totalAccounts?: number;
  published: number;
  scheduled: number;
  drafts: number;
  failed: number;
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
  platformBreakdown: PlatformBreakdownItem[];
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

export type AutoApprovalMode = 'approval_required' | 'automatic';

export type AutoSlotStatus =
  | 'planned'
  | 'pending_approval'
  | 'scheduled'
  | 'paused'
  | 'published'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface AutoPublishConfig {
  enabled: boolean;
  paused: boolean;
  dailyTarget: number;
  publishIntervalMinutes: number;
  timezone: string;
  scheduleTimes: string[];
  selectedAccountIds: string[];
  approvalMode: AutoApprovalMode;
  useAi: boolean;
  tone: 'editorial' | 'executive' | 'breaking' | 'analytical';
  rwandaMinimumShare: number;
  editorialWeights: EditorialWeights;
  maxCatchupPerRun: number;
  catchupMaxAgeMinutes: number;
  duplicateCooldownHours: number;
  approvedRssFeeds: ApprovedRssFeed[];
  lastPlannedDate: string;
  lastRunAt: string | null;
  lastPublishedAt: string | null;
  lastWorkerTickAt: string | null;
  lastWorkerStatus: string;
  lastError: string;
  updatedBy: string;
  updatedAt: string;
}

export interface AutoPublishSlot {
  id: string;
  scheduleDate: string;
  slotIndex: number;
  slotTime: string;
  scheduledAt: string;
  articleId: string | null;
  articleTitle: string;
  postId: string | null;
  accountId: string | null;
  accountName: string;
  platform: SocialPlatform;
  status: AutoSlotStatus;
  postStatus?: PostStatus;
  isPaused?: boolean;
  retryCount?: number;
  errorMessage?: string;
  platformUrl?: string;
  editorialCategory?: EditorialCategory;
  isRwanda?: boolean;
  approvalPolicy?: string;
  approvalReason?: string;
  reason: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutoPublishStatusResponse {
  config: AutoPublishConfig;
  scheduleDate: string;
  nextPublicationAt: string | null;
  nextSlotTime: string | null;
  lastSuccessfulPublicationAt: string | null;
  articlesFetchedToday: number;
  summary: {
    dailyTarget: number;
    plannedArticlesToday: number;
    totalJobsToday: number;
    publishedToday: number;
    scheduledToday: number;
    pendingApprovalToday: number;
    pausedToday: number;
    failedToday: number;
    retryingToday: number;
    skippedToday: number;
    remainingQueue: number;
  };
  rwandaCoverage: RwandaCoverageMetrics;
  topicDistribution: EditorialCategoryMetric[];
  workerHealth: WorkerHealthSummary;
  participatingAccounts: SocialAccountSummary[];
  todaySlots: AutoPublishSlot[];
  recentHistory: PublishingHistoryItem[];
}

export interface CacheStatsSnapshot {
  entries: number;
  maxEntries: number;
  defaultTtlMs: number;
  hits: number;
  misses: number;
  hitRate: number;
  expiredRemoved: number;
  evictions: number;
  estimatedBytes: number;
  lastCleanupAt: string | null;
}

export interface RateLimiterStatsSnapshot {
  activeBuckets: number;
  maxBuckets: number;
  expiredPruned: number;
  evictions: number;
}

export interface DatabaseTableStat {
  table: string;
  rows: number;
  totalBytes: number | null;
}

export interface DatabaseStorageStats {
  dialect: 'postgres' | 'sqlite';
  databaseBytes: number | null;
  activePostsCount: number;
  archivedPostsCount: number;
  activeArticlesCount: number;
  archivedArticlesCount: number;
  tables: DatabaseTableStat[];
}

export interface WorkerTelemetrySnapshot {
  pid: number;
  uptimeSec: number;
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  totalTicks: number;
  lastTickAt: string | null;
  lastTickDurationMs: number | null;
  lastTickStatus: string;
}

export interface HousekeepingConfig {
  enabled: boolean;
  paused: boolean;
  runHourKigali: number;
  runMinuteKigali: number;
  draftRetentionDays: number;
  failedRetentionDays: number;
  articleRetentionDays: number;
  targetActiveDrafts: number;
  cleanUnusedUploads: boolean;
  vacuumEnabled: boolean;
  lastRunDate: string;
  lastRunAt: string | null;
  lastStatus: string;
  lastSummary: Record<string, unknown>;
  updatedBy: string;
  updatedAt: string;
}

export interface HousekeepingRunRecord {
  id: string;
  triggerType: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  expiredSessionsDeleted: number;
  expiredOauthStatesDeleted: number;
  staleLocksDeleted: number;
  draftsArchived: number;
  duplicateDraftsArchived: number;
  failedDraftsArchived: number;
  articlesArchived: number;
  uploadsScanned: number;
  uploadsDeleted: number;
  bytesReclaimed: number;
  dbMaintenanceDetail: string;
  notes: string;
  createdAt: string;
}

export interface ArchivedPostItem {
  id: string;
  title: string;
  platform: SocialPlatform;
  preArchiveStatus: string;
  editorialCategory: EditorialCategory;
  isRwanda: boolean;
  articleTitle: string;
  articleUrl: string;
  archivedAt: string;
  archiveReason: string;
  archivedBy: string;
  createdAt: string;
}

export interface SystemHealthResponse {
  timestamp: string;
  timezone: string;
  database: DatabaseStorageStats;
  worker: WorkerTelemetrySnapshot;
  cache: CacheStatsSnapshot;
  rateLimiter: RateLimiterStatsSnapshot;
  housekeeping: {
    config: HousekeepingConfig;
    recentRuns: HousekeepingRunRecord[];
    nextScheduledRunKigali: string;
  };
}

