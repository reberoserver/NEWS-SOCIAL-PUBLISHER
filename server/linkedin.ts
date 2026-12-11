import { getLinkedInRedirectUri } from './oauthHelpers.ts';
import {
  getEffectiveLinkedInApiVersionRaw,
  getEffectiveLinkedInCredentials,
} from './runtimeConfig.ts';
import { validateExternalHttpUrl } from './security.ts';

const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_USERINFO_URL = 'https://api.linkedin.com/v2/userinfo';
const LINKEDIN_POSTS_URL = 'https://api.linkedin.com/rest/posts';
const LINKEDIN_IMAGES_INIT_URL = 'https://api.linkedin.com/rest/images?action=initializeUpload';

// Official scopes combining Sign In with LinkedIn using OpenID Connect + Share on LinkedIn
export const LINKEDIN_OAUTH_SCOPES = ['openid', 'profile', 'email', 'w_member_social'];

export const DEFAULT_LINKEDIN_API_VERSION = '202611';

// Official documented LinkedIn monthly REST API versions (supported 12 months from release).
export const DOCUMENTED_LINKEDIN_API_VERSIONS = new Set([
  '202512',
  '202601',
  '202602',
  '202603',
  '202604',
  '202611',
]);

export interface LinkedInVersionCheck {
  version: string;
  valid: boolean;
  documented: boolean;
  note: string;
}

export function validateLinkedInApiVersion(
  rawVersion: string | undefined,
  referenceDate: Date = new Date(),
): LinkedInVersionCheck {
  const version = (rawVersion?.trim() || DEFAULT_LINKEDIN_API_VERSION);
  const match = /^(20\d{2})(0[1-9]|1[0-2])(?:\.\d{2})?$/.exec(version);
  if (!match) {
    return {
      version,
      valid: false,
      documented: false,
      note: `Invalid format "${version}". Expected YYYYMM (e.g. 202611 or 202604).`,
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
      note: `Version ${version} is ahead of current UTC month (${refYear}${String(refMonth).padStart(2, '0')}).`,
    };
  }
  if (ageMonths >= 12) {
    return {
      version,
      valid: false,
      documented: DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm),
      note: `Version ${version} is ${ageMonths} months old and past LinkedIn's 12-month support window (sunsetted).`,
    };
  }

  const documented = DOCUMENTED_LINKEDIN_API_VERSIONS.has(baseYm);
  return {
    version,
    valid: true,
    documented,
    note: documented
      ? `Active documented version ${version}`
      : `Active calendar version ${version} (verify release in LinkedIn API docs)`,
  };
}

export function getLinkedInApiVersion(): string {
  const check = validateLinkedInApiVersion(getEffectiveLinkedInApiVersionRaw());
  return check.valid ? check.version : DEFAULT_LINKEDIN_API_VERSION;
}

export function isLinkedInConfigured(): boolean {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  return Boolean(clientId && clientSecret);
}

export function buildLinkedInAuthorizeUrl(state: string): string {
  const { clientId } = getEffectiveLinkedInCredentials();
  if (!clientId) {
    throw new Error('LINKEDIN_CLIENT_ID is not configured on the server.');
  }
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: getLinkedInRedirectUri(),
    state,
    scope: LINKEDIN_OAUTH_SCOPES.join(' '),
  });
  return `${LINKEDIN_AUTHORIZE_URL}?${params.toString()}`;
}

export interface LinkedInTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

export async function exchangeLinkedInCode(code: string): Promise<LinkedInTokenResponse> {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error('LinkedIn client credentials are not configured.');
  }

  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: getLinkedInRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  const data = (await resp.json()) as Partial<LinkedInTokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Token exchange failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184000),
    refresh_token: data.refresh_token,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope,
  };
}

export async function refreshLinkedInToken(refreshToken: string): Promise<LinkedInTokenResponse> {
  const { clientId, clientSecret } = getEffectiveLinkedInCredentials();
  if (!clientId || !clientSecret) {
    throw new Error('LinkedIn client credentials are not configured.');
  }

  const resp = await fetch(LINKEDIN_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  const data = (await resp.json()) as Partial<LinkedInTokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Refresh failed (${resp.status})`);
  }
  return {
    access_token: data.access_token,
    expires_in: Number(data.expires_in ?? 5184000),
    refresh_token: data.refresh_token || refreshToken,
    refresh_token_expires_in: data.refresh_token_expires_in,
    scope: data.scope,
  };
}

export interface LinkedInMemberProfile {
  sub: string;
  name: string;
  email: string;
  picture: string;
}

export async function fetchLinkedInMemberProfile(accessToken: string): Promise<LinkedInMemberProfile> {
  const resp = await fetch(LINKEDIN_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  const data = (await resp.json()) as {
    sub?: string;
    name?: string;
    given_name?: string;
    family_name?: string;
    email?: string;
    picture?: string;
    message?: string;
  };
  if (!resp.ok || !data.sub) {
    throw new Error(data.message || `Failed to fetch LinkedIn userinfo (${resp.status})`);
  }
  return {
    sub: data.sub,
    name: data.name || [data.given_name, data.family_name].filter(Boolean).join(' ') || 'LinkedIn Member',
    email: data.email || '',
    picture: data.picture || '',
  };
}

export async function uploadImageBufferToLinkedIn(
  accessToken: string,
  ownerUrn: string,
  imageBuffer: Buffer,
  mimeType: string,
): Promise<string> {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_IMAGES_INIT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: ownerUrn,
      },
    }),
  });

  const initBody = (await initResp.json()) as {
    value?: { uploadUrl?: string; image?: string };
    message?: string;
  };

  if (!initResp.ok || !initBody.value?.uploadUrl || !initBody.value?.image) {
    throw new LinkedInApiError(
      initBody.message || `LinkedIn image initializeUpload failed (${initResp.status})`,
      initResp.status,
    );
  }

  const uploadResp = await fetch(initBody.value.uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': mimeType || 'image/jpeg',
    },
    body: new Uint8Array(imageBuffer),
  });

  if (!uploadResp.ok) {
    const errText = await uploadResp.text().catch(() => '');
    throw new LinkedInApiError(
      `LinkedIn image binary upload failed (${uploadResp.status}): ${errText.slice(0, 200)}`,
      uploadResp.status,
    );
  }

  return initBody.value.image;
}

export async function fetchExternalImageBuffer(
  imageUrl: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  try {
    const parsed = validateExternalHttpUrl(imageUrl);
    const resp = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: 'image/jpeg,image/png,image/gif' },
    });
    if (!resp.ok) return null;
    const rawCt = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/gif'].includes(rawCt)) {
      return null;
    }
    const arr = await resp.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > 8 * 1024 * 1024) return null;
    return { buffer: Buffer.from(arr), mimeType: rawCt === 'image/jpg' ? 'image/jpeg' : rawCt };
  } catch {
    return null;
  }
}

export interface PublishToLinkedInInput {
  accessToken: string;
  personId: string;
  commentary: string;
  images?: Array<{ buffer: Buffer; mimeType: string; altText?: string }>;
  article?: {
    source: string;
    title: string;
    description: string;
    thumbnailImage?: { buffer: Buffer; mimeType: string };
  };
}

export interface PublishToLinkedInResult {
  platformPostId: string;
  rawStatus: number;
}

export class LinkedInApiError extends Error {
  public readonly statusCode: number;
  public readonly isTokenExpired: boolean;
  public readonly isPermanent: boolean;
  public readonly isUncertain: boolean;
  public readonly retryAfterSec?: number;

  constructor(message: string, statusCode: number, retryAfterSec?: number) {
    super(message);
    this.statusCode = statusCode;
    this.isTokenExpired = statusCode === 401;
    this.isPermanent =
      statusCode === 400 ||
      statusCode === 401 ||
      statusCode === 403 ||
      statusCode === 422 ||
      statusCode === 426;
    this.isUncertain = statusCode >= 500;
    this.retryAfterSec = retryAfterSec;
  }
}

export async function publishToLinkedInPostsApi(
  input: PublishToLinkedInInput,
): Promise<PublishToLinkedInResult> {
  const version = getLinkedInApiVersion();
  const ownerUrn = input.personId.startsWith('urn:li:')
    ? input.personId
    : `urn:li:person:${input.personId}`;

  let contentPayload: Record<string, unknown> | undefined;

  if (input.images && input.images.length > 0) {
    const uploadedUrns: Array<{ id: string; altText: string }> = [];
    for (let i = 0; i < Math.min(input.images.length, 20); i++) {
      const img = input.images[i];
      const urn = await uploadImageBufferToLinkedIn(
        input.accessToken,
        ownerUrn,
        img.buffer,
        img.mimeType,
      );
      uploadedUrns.push({
        id: urn,
        altText: (img.altText || `Post attachment ${i + 1}`).slice(0, 300),
      });
    }

    if (uploadedUrns.length === 1) {
      contentPayload = {
        media: {
          id: uploadedUrns[0].id,
          altText: uploadedUrns[0].altText,
        },
      };
    } else if (uploadedUrns.length >= 2) {
      contentPayload = {
        multiImage: {
          images: uploadedUrns,
        },
      };
    }
  } else if (input.article && input.article.source) {
    let thumbnailUrn: string | undefined;
    if (input.article.thumbnailImage) {
      try {
        thumbnailUrn = await uploadImageBufferToLinkedIn(
          input.accessToken,
          ownerUrn,
          input.article.thumbnailImage.buffer,
          input.article.thumbnailImage.mimeType,
        );
      } catch (err) {
        console.warn('Article thumbnail upload failed, publishing without thumbnail:', err);
      }
    }
    contentPayload = {
      article: {
        source: input.article.source,
        title: (input.article.title || 'News+ Article').slice(0, 200),
        description: (input.article.description || '').slice(0, 400),
        ...(thumbnailUrn ? { thumbnail: thumbnailUrn } : {}),
      },
    };
  }

  const body: Record<string, unknown> = {
    author: ownerUrn,
    commentary: input.commentary,
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
    ...(contentPayload ? { content: contentPayload } : {}),
  };

  const resp = await fetch(LINKEDIN_POSTS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });

  if (!resp.ok) {
    const retryAfterHeader = resp.headers.get('retry-after');
    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : undefined;
    let message = `LinkedIn Posts API error (${resp.status})`;
    try {
      const errJson = (await resp.json()) as { message?: string; errorDetailType?: string };
      if (errJson.message) message = `${errJson.message} (${resp.status})`;
    } catch {
      const txt = await resp.text().catch(() => '');
      if (txt) message = `${txt.slice(0, 220)} (${resp.status})`;
    }
    throw new LinkedInApiError(message, resp.status, Number.isFinite(retryAfterSec) ? retryAfterSec : undefined);
  }

  const restliId = resp.headers.get('x-restli-id') || resp.headers.get('x-linkedin-id') || '';
  return {
    platformPostId: restliId || `published-${Date.now()}`,
    rawStatus: resp.status,
  };
}
