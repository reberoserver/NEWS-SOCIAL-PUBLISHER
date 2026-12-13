import {
  LINKEDIN_OAUTH_SCOPES,
  LinkedInApiError,
  buildLinkedInAuthorizeUrl,
  exchangeLinkedInCode,
  fetchLinkedInMemberProfile,
  getLinkedInApiVersion,
  isLinkedInConfigured,
  publishToLinkedInPostsApi,
  refreshLinkedInToken,
} from '../linkedin.ts';
import { PlatformApiError, type PlatformAdapter } from './types.ts';

const LINKEDIN_VIDEOS_INIT_URL = 'https://api.linkedin.com/rest/videos?action=initializeUpload';
const LINKEDIN_POSTS_URL = 'https://api.linkedin.com/rest/posts';

async function uploadVideoToLinkedIn(
  accessToken: string,
  ownerUrn: string,
  videoBuffer: Buffer,
  mimeType: string,
): Promise<string> {
  const version = getLinkedInApiVersion();
  const initResp = await fetch(LINKEDIN_VIDEOS_INIT_URL, {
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
        fileSizeBytes: videoBuffer.byteLength,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    }),
  });
  const initBody = (await initResp.json()) as {
    value?: {
      video?: string;
      uploadInstructions?: Array<{ uploadUrl: string; firstByte: number; lastByte: number }>;
    };
    message?: string;
  };
  if (
    !initResp.ok ||
    !initBody.value?.video ||
    !Array.isArray(initBody.value.uploadInstructions) ||
    initBody.value.uploadInstructions.length === 0
  ) {
    throw new PlatformApiError(
      'linkedin',
      initBody.message || `LinkedIn video initializeUpload failed (${initResp.status})`,
      initResp.status,
    );
  }

  const uploadedPartIds: string[] = [];
  for (const part of initBody.value.uploadInstructions) {
    const chunk = videoBuffer.subarray(part.firstByte, part.lastByte + 1);
    const putResp = await fetch(part.uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': mimeType || 'video/mp4',
      },
      body: new Uint8Array(chunk),
    });
    if (!putResp.ok) {
      throw new PlatformApiError(
        'linkedin',
        `LinkedIn video chunk upload failed (${putResp.status})`,
        putResp.status,
      );
    }
    const etag = putResp.headers.get('etag');
    if (etag) uploadedPartIds.push(etag);
  }

  const finResp = await fetch('https://api.linkedin.com/rest/videos?action=finalizeUpload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: initBody.value.video,
        uploadToken: '',
        uploadedPartIds,
      },
    }),
  });
  if (!finResp.ok) {
    throw new PlatformApiError(
      'linkedin',
      `LinkedIn video finalizeUpload failed (${finResp.status})`,
      finResp.status,
    );
  }
  return initBody.value.video;
}

export const linkedinAdapter: PlatformAdapter = {
  platform: 'linkedin',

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
        platform: 'linkedin',
        accountType: 'personal',
        platformAccountId: profile.sub,
        profileUrl: '',
        displayName: profile.name,
        email: profile.email,
        avatarUrl: profile.picture,
        accessToken: token.access_token,
        refreshToken: token.refresh_token || '',
        expiresInSec: token.expires_in,
        scopes: token.scope || LINKEDIN_OAUTH_SCOPES.join(' '),
        metadata: { sub: profile.sub },
      },
    ];
  },

  async refreshAccessToken(refreshToken) {
    const refreshed = await refreshLinkedInToken(refreshToken);
    return {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token,
      expiresInSec: refreshed.expires_in,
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
        memberSub: profile.sub,
      },
    };
  },

  async publish(input) {
    const videos = input.media.filter((m) => m.kind === 'video' && m.buffer);
    const requestedImages = input.media.filter((m) => m.kind === 'image');
    const images = requestedImages
      .filter((m) => Boolean(m.buffer))
      .map((m) => ({
        buffer: m.buffer!,
        mimeType: m.mimeType || 'image/jpeg',
        altText: m.altText || input.title || 'LinkedIn image attachment',
      }));

    // News+ article featured images should be uploaded as the main feed media,
    // not only attached as the small thumbnail on a LinkedIn article link card.
    // Explicitly attached images retain priority; if the article image is unavailable,
    // the existing article-link card remains the fallback.
    const articleImage = input.articleThumbnail
      ? [{
          buffer: input.articleThumbnail.buffer,
          mimeType: input.articleThumbnail.mimeType || 'image/jpeg',
          altText: input.articleTitle || input.title || 'News+ article image',
        }]
      : [];
    const publishImages = images.length > 0 ? images : articleImage;

    if (requestedImages.length > 0 && images.length === 0 && videos.length === 0 && !input.articleUrl) {
      throw new PlatformApiError(
        'linkedin',
        'Attached LinkedIn image media could not be loaded for upload. Re-upload the image or verify its HTTPS URL.',
        400,
        { isPermanent: true },
      );
    }

    try {
      if (videos.length > 0 && videos[0]?.buffer) {
        const version = getLinkedInApiVersion();
        const ownerUrn = input.account.platformAccountId.startsWith('urn:li:')
          ? input.account.platformAccountId
          : `urn:li:person:${input.account.platformAccountId}`;
        const videoUrn = await uploadVideoToLinkedIn(
          input.accessToken,
          ownerUrn,
          videos[0].buffer,
          videos[0].mimeType || 'video/mp4',
        );
        const resp = await fetch(LINKEDIN_POSTS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${input.accessToken}`,
            'LinkedIn-Version': version,
            'X-Restli-Protocol-Version': '2.0.0',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            author: ownerUrn,
            commentary: input.formattedText,
            visibility: 'PUBLIC',
            distribution: {
              feedDistribution: 'MAIN_FEED',
              targetEntities: [],
              thirdPartyDistributionChannels: [],
            },
            content: {
              media: {
                title: (input.title || 'News+ Video').slice(0, 200),
                id: videoUrn,
              },
            },
            lifecycleState: 'PUBLISHED',
            isReshareDisabledByAuthor: false,
          }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          throw new LinkedInApiError(`LinkedIn video post failed (${resp.status})`, resp.status);
        }
        const postId =
          resp.headers.get('x-restli-id') ||
          resp.headers.get('x-linkedin-id') ||
          `published-${Date.now()}`;
        return { platformPostId: postId };
      }

      let result;
      try {
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          images: publishImages.length > 0 ? publishImages : undefined,
          article:
            publishImages.length === 0 && input.articleUrl
              ? {
                  source: input.articleUrl,
                  title: input.articleTitle || input.title || 'News+ Story',
                  description: input.articleSummary || '',
                  thumbnailImage: input.articleThumbnail,
                }
              : undefined,
        });
      } catch (publishErr) {
        const usingAutoArticleImage =
          images.length === 0 && requestedImages.length === 0 && articleImage.length > 0;
        const isAuthErr =
          publishErr instanceof LinkedInApiError &&
          (publishErr.isTokenExpired || publishErr.statusCode === 401 || publishErr.statusCode === 403);
        if (!usingAutoArticleImage || isAuthErr) {
          throw publishErr;
        }
        console.warn(
          '[LinkedIn] Featured article image upload failed, falling back to article link card:',
          publishErr instanceof Error ? publishErr.message : String(publishErr),
        );
        // Auto-fetched article featured image failed LinkedIn upload; gracefully fall back to link/text post
        result = await publishToLinkedInPostsApi({
          accessToken: input.accessToken,
          personId: input.account.platformAccountId,
          commentary: input.formattedText,
          article: input.articleUrl
            ? {
                source: input.articleUrl,
                title: input.articleTitle || input.title || 'News+ Story',
                description: input.articleSummary || '',
              }
            : undefined,
        });
      }

      return {
        platformPostId: result.platformPostId,
      };
    } catch (err) {
      if (err instanceof PlatformApiError) throw err;
      if (err instanceof LinkedInApiError) {
        throw new PlatformApiError('linkedin', err.message, err.statusCode, {
          isTokenExpired: err.isTokenExpired,
          isPermanent: err.isPermanent,
          isUncertain: err.isUncertain,
          retryAfterSec: err.retryAfterSec,
        });
      }
      throw err;
    }
  },
};
