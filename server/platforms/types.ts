import type {
  PlatformPostConfig,
  SocialAccountType,
  SocialPlatform,
} from '../../shared/types.ts';

export class PlatformApiError extends Error {
  public readonly platform: SocialPlatform;
  public readonly statusCode: number;
  public readonly isTokenExpired: boolean;
  public readonly isPermanent: boolean;
  public readonly isUncertain: boolean;
  public readonly retryAfterSec?: number;

  constructor(
    platform: SocialPlatform,
    message: string,
    statusCode: number,
    options: {
      isTokenExpired?: boolean;
      isPermanent?: boolean;
      isUncertain?: boolean;
      retryAfterSec?: number;
    } = {},
  ) {
    super(message);
    this.platform = platform;
    this.statusCode = statusCode;
    this.isTokenExpired = options.isTokenExpired ?? statusCode === 401;
    this.isPermanent =
      options.isPermanent ??
      (statusCode === 400 ||
        statusCode === 401 ||
        statusCode === 403 ||
        statusCode === 422 ||
        statusCode === 426);
    this.isUncertain = options.isUncertain ?? statusCode >= 500;
    this.retryAfterSec = options.retryAfterSec;
  }
}

export interface MediaAssetPayload {
  url: string;
  kind: 'image' | 'video';
  mimeType: string;
  buffer?: Buffer;
  fileName?: string;
  publicFetchUrl?: string;
  altText?: string;
}

export interface OAuthAccountUpsertItem {
  platform: SocialPlatform;
  accountType: SocialAccountType;
  platformAccountId: string;
  profileUrl: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  accessToken: string;
  refreshToken: string;
  expiresInSec: number | null;
  scopes: string;
  metadata: Record<string, unknown>;
}

export interface PlatformTokenRefreshResult {
  accessToken: string;
  refreshToken?: string;
  expiresInSec: number | null;
}

export interface PlatformPublishInput {
  accessToken: string;
  account: {
    id: string;
    platformAccountId: string;
    displayName: string;
    metadata: Record<string, unknown>;
  };
  title: string;
  formattedText: string;
  hashtags: string[];
  articleUrl: string;
  articleTitle: string;
  articleSummary: string;
  articleThumbnail?: { buffer: Buffer; mimeType: string };
  media: MediaAssetPayload[];
  platformConfig: PlatformPostConfig;
}

export interface PlatformPublishOutcome {
  platformPostId: string;
  platformUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface PlatformConnectionTestResult {
  reachable: boolean;
  displayName?: string;
  accountIdentifier?: string;
  message: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface PlatformAdapter {
  readonly platform: SocialPlatform;
  isConfigured(): boolean;
  buildAuthorizeUrl(params: { state: string; codeChallenge?: string }): string;
  exchangeAuthorizationCode(params: {
    code: string;
    codeVerifier?: string;
    redirectUri?: string;
  }): Promise<OAuthAccountUpsertItem[]>;
  refreshAccessToken?(refreshToken: string): Promise<PlatformTokenRefreshResult>;
  testConnection(input: {
    accessToken: string;
    platformAccountId: string;
    metadata: Record<string, unknown>;
  }): Promise<PlatformConnectionTestResult>;
  publish(input: PlatformPublishInput): Promise<PlatformPublishOutcome>;
}
