import { getPlatformRedirectUri } from '../oauthHelpers.ts';
import { getEffectiveGoogleCredentials, isYouTubeAppAudited } from '../runtimeConfig.ts';
import { PlatformApiError, type OAuthAccountUpsertItem, type PlatformAdapter } from './types.ts';

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/userinfo.profile',
];

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_CHANNELS_URL =
  'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=50';
const YOUTUBE_UPLOAD_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

export const youtubeAdapter: PlatformAdapter = {
  platform: 'youtube',

  isConfigured() {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    return Boolean(clientId && clientSecret);
  },

  buildAuthorizeUrl({ state }) {
    const { clientId } = getEffectiveGoogleCredentials();
    if (!clientId) {
      throw new Error('GOOGLE_CLIENT_ID is not configured on the server.');
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getPlatformRedirectUri('youtube'),
      response_type: 'code',
      scope: YOUTUBE_OAUTH_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
  },

  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.');
    }

    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri || getPlatformRedirectUri('youtube'),
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        'youtube',
        tokenData.error_description || tokenData.error || `Google OAuth token exchange failed (${tokenResp.status})`,
        tokenResp.status,
      );
    }

    const chResp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const chData = (await chResp.json()) as {
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          customUrl?: string;
          thumbnails?: { default?: { url?: string }; medium?: { url?: string } };
        };
      }>;
      error?: { message?: string };
    };
    if (!chResp.ok) {
      throw new PlatformApiError(
        'youtube',
        chData.error?.message || `Failed to query YouTube channels (${chResp.status})`,
        chResp.status,
      );
    }
    const channels = chData.items || [];
    if (channels.length === 0) {
      throw new Error(
        'No YouTube channel found on this Google account. Create a YouTube channel before connecting.',
      );
    }

    return channels.map((channel): OAuthAccountUpsertItem => {
      const customHandle = channel.snippet?.customUrl || '';
      return {
        platform: 'youtube',
        accountType: 'channel',
        platformAccountId: channel.id,
        profileUrl: customHandle
          ? `https://www.youtube.com/${customHandle}`
          : `https://www.youtube.com/channel/${channel.id}`,
        displayName: channel.snippet?.title || `YouTube Channel ${channel.id}`,
        email: '',
        avatarUrl:
          channel.snippet?.thumbnails?.medium?.url ||
          channel.snippet?.thumbnails?.default?.url ||
          '',
        accessToken: tokenData.access_token!,
        refreshToken: tokenData.refresh_token || '',
        expiresInSec: Number(tokenData.expires_in ?? 3600),
        scopes: tokenData.scope || YOUTUBE_OAUTH_SCOPES.join(' '),
        metadata: {
          channelId: channel.id,
          customUrl: customHandle,
        },
      };
    });
  },

  async refreshAccessToken(refreshToken) {
    const { clientId, clientSecret } = getEffectiveGoogleCredentials();
    if (!clientId || !clientSecret) {
      throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.');
    }
    const resp = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await resp.json()) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
      error?: string;
    };
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        'youtube',
        data.error_description || data.error || `Google refresh token failed (${resp.status})`,
        resp.status,
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken,
      expiresInSec: Number(data.expires_in ?? 3600),
    };
  },

  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(YOUTUBE_CHANNELS_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });
    const body = (await resp.json()) as {
      items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string } }>;
      error?: { message?: string };
    };
    if (!resp.ok) {
      throw new PlatformApiError(
        'youtube',
        body.error?.message || `YouTube channels probe failed (${resp.status})`,
        resp.status,
      );
    }
    const ch =
      body.items?.find((item) => item.id === platformAccountId) ??
      (platformAccountId ? undefined : body.items?.[0]);
    if (!ch) {
      throw new PlatformApiError(
        'youtube',
        `YouTube channel ${platformAccountId || '(default)'} was not returned by this Google OAuth token.`,
        404,
      );
    }
    return {
      reachable: true,
      displayName: ch.snippet?.title || platformAccountId,
      accountIdentifier: ch.id || platformAccountId,
      message: `Verified YouTube channel ${ch.snippet?.title || platformAccountId} via YouTube Data API v3.`,
      details: {
        channelId: ch.id || platformAccountId,
        customUrl: ch.snippet?.customUrl || '',
        appAudited: isYouTubeAppAudited(),
      },
    };
  },

  async publish(input) {
    const video = input.media.find((m) => m.kind === 'video' && m.buffer);
    if (!video || !video.buffer) {
      throw new PlatformApiError(
        'youtube',
        'YouTube Data API v3 requires a video binary upload (MP4, MOV, or WebM).',
        400,
        { isPermanent: true, isUncertain: false },
      );
    }

    const videoTitle = (input.platformConfig.youtubeTitle || input.title || input.articleTitle || '')
      .trim()
      .slice(0, 100);
    if (!videoTitle) {
      throw new PlatformApiError('youtube', 'YouTube video title is required.', 400, {
        isPermanent: true,
        isUncertain: false,
      });
    }

    const privacyStatus = input.platformConfig.youtubePrivacyStatus || 'private';
    if (!isYouTubeAppAudited() && privacyStatus !== 'private') {
      throw new PlatformApiError(
        'youtube',
        'YouTube app is unaudited (YOUTUBE_APP_AUDITED=false). Unaudited API projects can only upload private videos until YouTube Data API compliance audit approval is granted.',
        403,
        { isPermanent: true, isUncertain: false },
      );
    }
    const mimeType = video.mimeType || 'video/mp4';

    // Step 1: Initiate YouTube Resumable Upload Session
    const initResp = await fetch(YOUTUBE_UPLOAD_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(video.buffer.byteLength),
        'X-Upload-Content-Type': mimeType,
      },
      body: JSON.stringify({
        snippet: {
          title: videoTitle,
          description: input.formattedText.slice(0, 5000),
          tags: input.hashtags.map((t) => t.replace(/^#/, '')).slice(0, 15),
          categoryId: input.platformConfig.youtubeCategoryId || '25', // News & Politics
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: Boolean(input.platformConfig.youtubeMadeForKids),
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!initResp.ok) {
      const errBody = (await initResp.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      throw new PlatformApiError(
        'youtube',
        errBody.error?.message || `YouTube upload session init failed (${initResp.status})`,
        initResp.status,
      );
    }

    const uploadLocation = initResp.headers.get('location');
    if (!uploadLocation) {
      throw new PlatformApiError(
        'youtube',
        'YouTube resumable upload session did not return a Location header.',
        500,
      );
    }

    // Step 2: Upload video bytes to resumable session URL
    const putResp = await fetch(uploadLocation, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(video.buffer.byteLength),
      },
      body: new Uint8Array(video.buffer),
      signal: AbortSignal.timeout(180_000),
    });

    const putBody = (await putResp.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    if (!putResp.ok || !putBody.id) {
      throw new PlatformApiError(
        'youtube',
        putBody.error?.message || `YouTube video binary upload failed (${putResp.status})`,
        putResp.status,
      );
    }

    return {
      platformPostId: putBody.id,
      platformUrl: `https://www.youtube.com/watch?v=${putBody.id}`,
      metadata: { privacyStatus },
    };
  },
};
