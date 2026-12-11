import { getPlatformRedirectUri } from '../oauthHelpers.ts';
import { getEffectiveTikTokCredentials, isTikTokAppAudited } from '../runtimeConfig.ts';
import { validateExternalHttpUrl } from '../security.ts';
import { PlatformApiError, type OAuthAccountUpsertItem, type PlatformAdapter } from './types.ts';

export const TIKTOK_OAUTH_SCOPES = ['user.info.basic', 'video.upload', 'video.publish'];

const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const TIKTOK_USERINFO_URL =
  'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username';
const TIKTOK_CREATOR_INFO_URL = 'https://open.tiktokapis.com/v2/post/publish/creator_info/query/';
const TIKTOK_VIDEO_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/video/init/';
const TIKTOK_INBOX_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';
const TIKTOK_PHOTO_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/content/init/';
const TIKTOK_STATUS_URL = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/';

interface TikTokErrorBlock {
  code?: string;
  message?: string;
  log_id?: string;
}

function classifyTikTokError(status: number, errObj: TikTokErrorBlock | undefined, fallback: string): PlatformApiError {
  const code = errObj?.code || '';
  const msg = errObj?.message ? `${errObj.message} (${code || status})` : fallback;
  const isTokenExpired = status === 401 || code === 'access_token_invalid' || code === 'invalid_token';
  return new PlatformApiError('tiktok', msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500,
  });
}

async function pollTikTokPublishStatus(
  accessToken: string,
  publishId: string,
): Promise<{ status: string; publicPostId?: string }> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const resp = await fetch(TIKTOK_STATUS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ publish_id: publishId }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) break;
    const body = (await resp.json()) as {
      data?: {
        status?: string;
        fail_reason?: string;
        publicaly_available_post_id?: number[];
      };
      error?: TikTokErrorBlock;
    };
    const st = body.data?.status;
    if (st === 'PUBLISH_COMPLETE' || st === 'SEND_TO_USER_INBOX') {
      const publicId = body.data?.publicaly_available_post_id?.[0];
      return { status: st, publicPostId: publicId ? String(publicId) : undefined };
    }
    if (st === 'FAILED') {
      throw new PlatformApiError(
        'tiktok',
        `TikTok publish failed: ${body.data?.fail_reason || 'unknown reason'}`,
        400,
        { isPermanent: true, isUncertain: false },
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { status: 'PROCESSING_SUBMITTED' };
}

export const tiktokAdapter: PlatformAdapter = {
  platform: 'tiktok',

  isConfigured() {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    return Boolean(clientKey && clientSecret);
  },

  buildAuthorizeUrl({ state, codeChallenge }) {
    const { clientKey } = getEffectiveTikTokCredentials();
    if (!clientKey) {
      throw new Error('TIKTOK_CLIENT_KEY is not configured on the server.');
    }
    if (!codeChallenge) {
      throw new Error('PKCE code_challenge is required for TikTok Login Kit v2.');
    }
    const params = new URLSearchParams({
      client_key: clientKey,
      response_type: 'code',
      scope: TIKTOK_OAUTH_SCOPES.join(','),
      redirect_uri: getPlatformRedirectUri('tiktok'),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${TIKTOK_AUTHORIZE_URL}?${params.toString()}`;
  },

  async exchangeAuthorizationCode({ code, codeVerifier, redirectUri }) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error('TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.');
    }
    const bodyParams = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri || getPlatformRedirectUri('tiktok'),
    });
    if (codeVerifier) {
      bodyParams.set('code_verifier', codeVerifier);
    }

    const tokenResp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: bodyParams,
      signal: AbortSignal.timeout(15_000),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      open_id?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new PlatformApiError(
        'tiktok',
        tokenData.error_description || tokenData.error || `TikTok token exchange failed (${tokenResp.status})`,
        tokenResp.status,
      );
    }

    const userResp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const userBody = (await userResp.json()) as {
      data?: {
        user?: {
          open_id?: string;
          display_name?: string;
          avatar_url?: string;
          username?: string;
        };
      };
      error?: TikTokErrorBlock;
    };

    if (!userResp.ok || (userBody.error?.code && userBody.error.code !== 'ok')) {
      throw classifyTikTokError(
        userResp.status,
        userBody.error,
        `TikTok user info query failed (${userResp.status})`,
      );
    }

    const user = userBody.data?.user;
    const openId = user?.open_id || tokenData.open_id || '';
    if (!openId) {
      throw new PlatformApiError(
        'tiktok',
        userBody.error?.message || 'TikTok user info missing open_id',
        userResp.status || 400,
      );
    }

    const item: OAuthAccountUpsertItem = {
      platform: 'tiktok',
      accountType: 'creator',
      platformAccountId: openId,
      profileUrl: user?.username ? `https://www.tiktok.com/@${user.username}` : 'https://www.tiktok.com/',
      displayName: user?.display_name || (user?.username ? `@${user.username}` : `TikTok ${openId}`),
      email: '',
      avatarUrl: user?.avatar_url || '',
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || '',
      expiresInSec: Number(tokenData.expires_in ?? 86400),
      scopes: tokenData.scope || TIKTOK_OAUTH_SCOPES.join(','),
      metadata: {
        openId,
        username: user?.username || '',
      },
    };
    return [item];
  },

  async refreshAccessToken(refreshToken) {
    const { clientKey, clientSecret } = getEffectiveTikTokCredentials();
    if (!clientKey || !clientSecret) {
      throw new Error('TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.');
    }
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await resp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
      error?: string;
    };
    if (!resp.ok || !data.access_token) {
      throw new PlatformApiError(
        'tiktok',
        data.error_description || data.error || `TikTok token refresh failed (${resp.status})`,
        resp.status,
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresInSec: Number(data.expires_in ?? 86400),
    };
  },

  async testConnection({ accessToken, platformAccountId }) {
    const resp = await fetch(TIKTOK_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });
    const body = (await resp.json()) as {
      data?: { user?: { open_id?: string; display_name?: string; username?: string } };
      error?: TikTokErrorBlock;
    };
    if (!resp.ok || (body.error?.code && body.error.code !== 'ok')) {
      throw classifyTikTokError(resp.status, body.error, `TikTok user probe failed (${resp.status})`);
    }
    const u = body.data?.user;
    return {
      reachable: true,
      displayName: u?.display_name || platformAccountId,
      accountIdentifier: u?.username || u?.open_id || platformAccountId,
      message: `Verified TikTok creator token for ${u?.display_name || platformAccountId}.`,
      details: {
        openId: u?.open_id || platformAccountId,
        username: u?.username || '',
      },
    };
  },

  async publish(input) {
    const video = input.media.find((m) => m.kind === 'video' && m.buffer);
    const images = input.media.filter((m) => m.kind === 'image');

    if (!video && images.length === 0) {
      throw new PlatformApiError(
        'tiktok',
        'TikTok Content Posting API v2 requires a video upload or photo carousel.',
        400,
        { isPermanent: true, isUncertain: false },
      );
    }

    // Query creator_info per Content Posting API guidelines
    const creatorResp = await fetch(TIKTOK_CREATOR_INFO_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: '{}',
      signal: AbortSignal.timeout(12_000),
    });
    const creatorBody = (await creatorResp.json().catch(() => ({}))) as {
      data?: {
        privacy_level_options?: string[];
        comment_disabled?: boolean;
        duet_disabled?: boolean;
        stitch_disabled?: boolean;
        max_video_post_duration_sec?: number;
        creator_nickname?: string;
      };
      error?: TikTokErrorBlock;
    };
    if (!creatorResp.ok || (creatorBody.error?.code && creatorBody.error.code !== 'ok')) {
      throw classifyTikTokError(
        creatorResp.status,
        creatorBody.error,
        `TikTok creator_info query failed (${creatorResp.status})`,
      );
    }

    const allowedPrivacy = creatorBody.data?.privacy_level_options || ['SELF_ONLY'];
    const requestedPrivacy = input.platformConfig.tiktokPrivacyLevel || 'SELF_ONLY';
    const postMode = input.platformConfig.tiktokPostMode || 'DIRECT_POST';

    if (postMode === 'DIRECT_POST' && !isTikTokAppAudited() && requestedPrivacy !== 'SELF_ONLY') {
      throw new PlatformApiError(
        'tiktok',
        'TikTok app is unaudited (TIKTOK_APP_AUDITED=false). Direct posting is restricted to SELF_ONLY visibility until TikTok Content Posting API audit approval is granted.',
        403,
        { isPermanent: true, isUncertain: false },
      );
    }

    if (postMode === 'DIRECT_POST' && !allowedPrivacy.includes(requestedPrivacy)) {
      throw new PlatformApiError(
        'tiktok',
        `Requested TikTok privacy level "${requestedPrivacy}" is not permitted by creator_info (${allowedPrivacy.join(', ')}).`,
        403,
        { isPermanent: true, isUncertain: false },
      );
    }

    const effectivePrivacy = requestedPrivacy;
    const disableDuet = Boolean(input.platformConfig.tiktokDisableDuet || creatorBody.data?.duet_disabled);
    const disableComment = Boolean(input.platformConfig.tiktokDisableComment || creatorBody.data?.comment_disabled);
    const disableStitch = Boolean(input.platformConfig.tiktokDisableStitch || creatorBody.data?.stitch_disabled);

    // 1. Video Publishing via FILE_UPLOAD
    if (video && video.buffer) {
      const videoSize = video.buffer.byteLength;
      const chunkSize = Math.min(videoSize, 10 * 1024 * 1024);
      const totalChunkCount = Math.max(1, Math.ceil(videoSize / chunkSize));
      const isInboxDraft = postMode === 'MEDIA_UPLOAD';
      const initEndpoint = isInboxDraft ? TIKTOK_INBOX_INIT_URL : TIKTOK_VIDEO_INIT_URL;

      const initPayload = isInboxDraft
        ? {
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          }
        : {
            post_info: {
              title: input.formattedText.slice(0, 2200),
              privacy_level: effectivePrivacy,
              disable_duet: disableDuet,
              disable_comment: disableComment,
              disable_stitch: disableStitch,
            },
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          };

      const initResp = await fetch(initEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(initPayload),
        signal: AbortSignal.timeout(20_000),
      });
      const initBody = (await initResp.json()) as {
        data?: { publish_id?: string; upload_url?: string };
        error?: TikTokErrorBlock;
      };
      if (
        !initResp.ok ||
        !initBody.data?.publish_id ||
        !initBody.data?.upload_url ||
        (initBody.error?.code && initBody.error.code !== 'ok')
      ) {
        throw classifyTikTokError(
          initResp.status,
          initBody.error,
          `TikTok video init failed (${initResp.status})`,
        );
      }

      // Upload binary chunks sequentially with Content-Range header
      for (let i = 0; i < totalChunkCount; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, videoSize) - 1;
        const slice = video.buffer.subarray(start, end + 1);
        const putResp = await fetch(initBody.data.upload_url, {
          method: 'PUT',
          headers: {
            'Content-Type': video.mimeType || 'video/mp4',
            'Content-Length': String(slice.byteLength),
            'Content-Range': `bytes ${start}-${end}/${videoSize}`,
          },
          body: new Uint8Array(slice),
          signal: AbortSignal.timeout(120_000),
        });
        if (!putResp.ok) {
          throw new PlatformApiError(
            'tiktok',
            `TikTok video chunk upload failed (${putResp.status})`,
            putResp.status,
          );
        }
      }

      const finalStatus = await pollTikTokPublishStatus(input.accessToken, initBody.data.publish_id);
      const username = String(input.account.metadata['username'] || '');
      return {
        platformPostId: finalStatus.publicPostId || initBody.data.publish_id,
        platformUrl: username ? `https://www.tiktok.com/@${username}` : 'https://www.tiktok.com/',
        metadata: {
          publishId: initBody.data.publish_id,
          privacyLevel: effectivePrivacy,
          status: finalStatus.status,
        },
      };
    }

    // 2. Photo Carousel Publishing via PULL_FROM_URL
    const photoUrls = images.map((img) => img.publicFetchUrl || img.url).slice(0, 35);
    for (const photoUrl of photoUrls) {
      let parsed: URL;
      try {
        parsed = validateExternalHttpUrl(photoUrl);
      } catch (err) {
        throw new PlatformApiError(
          'tiktok',
          `TikTok photo PULL_FROM_URL requires a publicly reachable HTTPS APP_URL (rejected "${photoUrl}": ${err instanceof Error ? err.message : 'invalid URL'}).`,
          400,
          { isPermanent: true, isUncertain: false },
        );
      }
      if (parsed.protocol !== 'https:') {
        throw new PlatformApiError(
          'tiktok',
          `TikTok photo PULL_FROM_URL requires HTTPS image URLs on a verified domain (got ${parsed.protocol}).`,
          400,
          { isPermanent: true, isUncertain: false },
        );
      }
    }

    const photoInitResp = await fetch(TIKTOK_PHOTO_INIT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        post_info: {
          title: (input.title || input.articleTitle || 'News+ Update').slice(0, 90),
          description: input.formattedText.slice(0, 2200),
          privacy_level: effectivePrivacy,
          disable_comment: disableComment,
          auto_add_music: true,
        },
        source_info: {
          source: 'PULL_FROM_URL',
          photo_cover_index: 0,
          photo_images: photoUrls,
        },
        post_mode: postMode,
        media_type: 'PHOTO',
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const photoBody = (await photoInitResp.json()) as {
      data?: { publish_id?: string };
      error?: TikTokErrorBlock;
    };
    if (
      !photoInitResp.ok ||
      !photoBody.data?.publish_id ||
      (photoBody.error?.code && photoBody.error.code !== 'ok')
    ) {
      throw classifyTikTokError(
        photoInitResp.status,
        photoBody.error,
        `TikTok photo post init failed (${photoInitResp.status})`,
      );
    }

    const photoStatus = await pollTikTokPublishStatus(input.accessToken, photoBody.data.publish_id);
    const username = String(input.account.metadata['username'] || '');
    return {
      platformPostId: photoStatus.publicPostId || photoBody.data.publish_id,
      platformUrl: username ? `https://www.tiktok.com/@${username}` : 'https://www.tiktok.com/',
      metadata: {
        publishId: photoBody.data.publish_id,
        privacyLevel: effectivePrivacy,
        status: photoStatus.status,
      },
    };
  },
};
