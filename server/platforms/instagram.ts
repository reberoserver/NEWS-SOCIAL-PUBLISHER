import { getPlatformRedirectUri } from '../oauthHelpers.ts';
import { getEffectiveMetaCredentials } from '../runtimeConfig.ts';
import { validateExternalHttpUrl } from '../security.ts';
import { PlatformApiError, type MediaAssetPayload, type OAuthAccountUpsertItem, type PlatformAdapter } from './types.ts';

export const INSTAGRAM_OAUTH_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'pages_show_list',
  'pages_read_engagement',
];

interface MetaErrorPayload {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
  };
}

function classifyInstagramError(status: number, body: MetaErrorPayload, fallback: string): PlatformApiError {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  return new PlatformApiError('instagram', msg, status, {
    isTokenExpired: status === 401 || code === 190,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500,
  });
}

function assertInstagramJpeg(img: MediaAssetPayload): void {
  const mime = (img.mimeType || '').toLowerCase();
  const target = (img.fileName || img.url || '').toLowerCase();
  if (mime && mime !== 'image/jpeg' && mime !== 'image/jpg') {
    throw new PlatformApiError(
      'instagram',
      `Instagram Content Publishing API only supports JPEG images (received "${img.mimeType}"). Convert the image to .jpg/.jpeg before publishing.`,
      400,
      { isPermanent: true, isUncertain: false },
    );
  }
  if (!mime && /\.(png|gif|webp|bmp|svg)(?:$|\?)/i.test(target)) {
    throw new PlatformApiError(
      'instagram',
      'Instagram Content Publishing API only supports JPEG (.jpg/.jpeg) image URLs.',
      400,
      { isPermanent: true, isUncertain: false },
    );
  }
}

function assertPublicHttpsMediaUrl(url: string, label: string): void {
  let parsed: URL;
  try {
    parsed = validateExternalHttpUrl(url);
  } catch (err) {
    throw new PlatformApiError(
      'instagram',
      `Instagram ${label} must be hosted on a publicly reachable HTTPS APP_URL (rejected "${url}": ${err instanceof Error ? err.message : 'invalid URL'}).`,
      400,
      { isPermanent: true, isUncertain: false },
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new PlatformApiError(
      'instagram',
      `Instagram ${label} requires an https:// URL (got ${parsed.protocol}). Configure a public HTTPS APP_URL.`,
      400,
      { isPermanent: true, isUncertain: false },
    );
  }
}

async function pollInstagramContainerStatus(
  graphVersion: string,
  containerId: string,
  accessToken: string,
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const statusUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(containerId)}`);
    statusUrl.searchParams.set('fields', 'status_code,status');
    statusUrl.searchParams.set('access_token', accessToken);

    const resp = await fetch(statusUrl.toString(), { signal: AbortSignal.timeout(12_000) });
    if (!resp.ok) break;
    const data = (await resp.json()) as { status_code?: string; status?: string };
    if (data.status_code === 'FINISHED' || data.status_code === 'PUBLISHED') {
      return;
    }
    if (data.status_code === 'ERROR' || data.status_code === 'EXPIRED') {
      throw new PlatformApiError(
        'instagram',
        `Instagram media container processing failed (${data.status || data.status_code})`,
        400,
        { isPermanent: true, isUncertain: false },
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export const instagramAdapter: PlatformAdapter = {
  platform: 'instagram',

  isConfigured() {
    const { appId, appSecret } = getEffectiveMetaCredentials();
    return Boolean(appId && appSecret);
  },

  buildAuthorizeUrl({ state }) {
    const { appId, graphVersion } = getEffectiveMetaCredentials();
    if (!appId) {
      throw new Error('FACEBOOK_APP_ID is not configured on the server.');
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getPlatformRedirectUri('instagram'),
      state,
      scope: INSTAGRAM_OAUTH_SCOPES.join(','),
      response_type: 'code',
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },

  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
    if (!appId || !appSecret) {
      throw new Error('FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are required for Instagram Graph API.');
    }

    const tokenUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    tokenUrl.searchParams.set('client_id', appId);
    tokenUrl.searchParams.set('client_secret', appSecret);
    tokenUrl.searchParams.set('redirect_uri', redirectUri || getPlatformRedirectUri('instagram'));
    tokenUrl.searchParams.set('code', code);

    const tokenResp = await fetch(tokenUrl.toString(), { signal: AbortSignal.timeout(15_000) });
    const tokenData = (await tokenResp.json()) as { access_token?: string } & MetaErrorPayload;
    if (!tokenResp.ok || !tokenData.access_token) {
      throw classifyInstagramError(
        tokenResp.status,
        tokenData,
        `Instagram OAuth exchange failed (${tokenResp.status})`,
      );
    }

    // Upgrade to long-lived user token
    const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    longUrl.searchParams.set('grant_type', 'fb_exchange_token');
    longUrl.searchParams.set('client_id', appId);
    longUrl.searchParams.set('client_secret', appSecret);
    longUrl.searchParams.set('fb_exchange_token', tokenData.access_token);
    const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const longUserToken =
      longResp && longResp.ok
        ? ((await longResp.json()) as { access_token?: string }).access_token || tokenData.access_token
        : tokenData.access_token;

    // Discover Instagram Professional (Business or Creator) accounts linked to managed Facebook Pages
    const accountsUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    accountsUrl.searchParams.set(
      'fields',
      'id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}',
    );
    accountsUrl.searchParams.set('limit', '100');
    accountsUrl.searchParams.set('access_token', longUserToken);

    interface IgPageRow {
      id: string;
      name?: string;
      access_token?: string;
      instagram_business_account?: {
        id: string;
        username?: string;
        name?: string;
        profile_picture_url?: string;
      };
    }

    const found: OAuthAccountUpsertItem[] = [];
    const seenIgIds = new Set<string>();
    let nextUrl: string | undefined = accountsUrl.toString();

    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15_000) });
      const pagesData = (await pagesResp.json()) as {
        data?: IgPageRow[];
        paging?: { next?: string };
      } & MetaErrorPayload;

      if (!pagesResp.ok) {
        throw classifyInstagramError(
          pagesResp.status,
          pagesData,
          `Failed to query Instagram Professional accounts (${pagesResp.status})`,
        );
      }

      for (const page of pagesData.data || []) {
        const ig = page.instagram_business_account;
        if (!ig?.id || !page.access_token || seenIgIds.has(ig.id)) continue;
        seenIgIds.add(ig.id);
        found.push({
          platform: 'instagram',
          accountType: 'business',
          platformAccountId: ig.id,
          profileUrl: ig.username ? `https://www.instagram.com/${ig.username}/` : 'https://www.instagram.com/',
          displayName: ig.name || (ig.username ? `@${ig.username}` : `Instagram ${ig.id}`),
          email: '',
          avatarUrl: ig.profile_picture_url || '',
          accessToken: page.access_token,
          refreshToken: '',
          expiresInSec: null,
          scopes: INSTAGRAM_OAUTH_SCOPES.join(' '),
          metadata: {
            igUserId: ig.id,
            username: ig.username || '',
            linkedPageId: page.id,
            linkedPageName: page.name || '',
            accountCategory: 'professional',
            graphVersion,
          },
        });
      }
      nextUrl = pagesData.paging?.next;
    }

    if (found.length === 0) {
      throw new Error(
        'No Instagram Business/Creator Professional account linked to a managed Facebook Page was found. Convert your Instagram account to Professional and link it to your Facebook Page.',
      );
    }

    return found;
  },

  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata['graphVersion'] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set('fields', 'id,username,name');
    url.searchParams.set('access_token', accessToken);

    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12_000) });
    const body = (await resp.json()) as { id?: string; username?: string; name?: string } & MetaErrorPayload;
    if (!resp.ok || !body.id) {
      throw classifyInstagramError(resp.status, body, `Instagram Graph probe failed (${resp.status})`);
    }
    return {
      reachable: true,
      displayName: body.name || body.username || body.id,
      accountIdentifier: body.username || body.id,
      message: `Verified Instagram Professional account @${body.username || body.id} (Graph ${ver}).`,
      details: {
        igUserId: body.id,
        username: body.username || '',
        graphVersion: ver,
      },
    };
  },

  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const igUserId = String(input.account.metadata['igUserId'] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === 'video');
    const images = input.media.filter((m) => m.kind === 'image');

    if (videos.length === 0 && images.length === 0) {
      throw new PlatformApiError(
        'instagram',
        'Instagram Graph API requires at least one image or Reels video.',
        400,
        { isPermanent: true, isUncertain: false },
      );
    }

    let creationId = '';

    // 1. Reels Video Publishing (supports resumable binary upload for local videos or video_url for HTTPS videos)
    if (videos.length > 0 && videos[0]) {
      const video = videos[0];
      const initParams = new URLSearchParams({
        access_token: input.accessToken,
        media_type: 'REELS',
        caption: input.formattedText,
        share_to_feed: String(input.platformConfig.instagramShareToFeed ?? true),
      });

      if (video.buffer) {
        initParams.set('upload_type', 'resumable');
      } else {
        const videoUrl = video.publicFetchUrl || video.url;
        assertPublicHttpsMediaUrl(videoUrl, 'video_url');
        initParams.set('video_url', videoUrl);
      }

      const initResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        { method: 'POST', body: initParams, signal: AbortSignal.timeout(30_000) },
      );
      const initBody = (await initResp.json()) as { id?: string; uri?: string } & MetaErrorPayload;
      if (!initResp.ok || !initBody.id) {
        throw classifyInstagramError(
          initResp.status,
          initBody,
          `Instagram Reels container creation failed (${initResp.status})`,
        );
      }
      creationId = initBody.id;

      if (video.buffer) {
        const uploadTarget =
          initBody.uri ||
          `https://rupload.facebook.com/ig-api-upload/${graphVersion}/${creationId}`;
        const upResp = await fetch(uploadTarget, {
          method: 'POST',
          headers: {
            Authorization: `OAuth ${input.accessToken}`,
            offset: '0',
            file_size: String(video.buffer.byteLength),
            'Content-Type': 'application/octet-stream',
          },
          body: new Uint8Array(video.buffer),
          signal: AbortSignal.timeout(120_000),
        });
        if (!upResp.ok) {
          throw new PlatformApiError(
            'instagram',
            `Instagram resumable video upload failed (${upResp.status})`,
            upResp.status,
          );
        }
      }

      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else if (images.length === 1) {
      // 2. Single Image Container
      assertInstagramJpeg(images[0]);
      const imgUrl = images[0].publicFetchUrl || images[0].url;
      assertPublicHttpsMediaUrl(imgUrl, 'image_url');
      const containerResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: 'POST',
          body: new URLSearchParams({
            access_token: input.accessToken,
            image_url: imgUrl,
            caption: input.formattedText,
          }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      const containerBody = (await containerResp.json()) as { id?: string } & MetaErrorPayload;
      if (!containerResp.ok || !containerBody.id) {
        throw classifyInstagramError(
          containerResp.status,
          containerBody,
          `Instagram image container creation failed (${containerResp.status})`,
        );
      }
      creationId = containerBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    } else {
      // 3. Carousel Container (2–10 JPEG images)
      const selectedImages = images.slice(0, 10);
      for (const img of selectedImages) {
        assertInstagramJpeg(img);
        assertPublicHttpsMediaUrl(img.publicFetchUrl || img.url, 'carousel image_url');
      }
      const childIds: string[] = [];
      for (const img of selectedImages) {
        const childResp = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
          {
            method: 'POST',
            body: new URLSearchParams({
              access_token: input.accessToken,
              image_url: img.publicFetchUrl || img.url,
              is_carousel_item: 'true',
            }),
            signal: AbortSignal.timeout(30_000),
          },
        );
        const childBody = (await childResp.json()) as { id?: string } & MetaErrorPayload;
        if (!childResp.ok || !childBody.id) {
          throw classifyInstagramError(
            childResp.status,
            childBody,
            `Instagram carousel item creation failed (${childResp.status})`,
          );
        }
        childIds.push(childBody.id);
      }

      const carouselResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media`,
        {
          method: 'POST',
          body: new URLSearchParams({
            access_token: input.accessToken,
            media_type: 'CAROUSEL',
            children: childIds.join(','),
            caption: input.formattedText,
          }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      const carouselBody = (await carouselResp.json()) as { id?: string } & MetaErrorPayload;
      if (!carouselResp.ok || !carouselBody.id) {
        throw classifyInstagramError(
          carouselResp.status,
          carouselBody,
          `Instagram carousel container creation failed (${carouselResp.status})`,
        );
      }
      creationId = carouselBody.id;
      await pollInstagramContainerStatus(graphVersion, creationId, input.accessToken);
    }

    // Step 2: Publish container
    const publishResp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: 'POST',
        body: new URLSearchParams({
          access_token: input.accessToken,
          creation_id: creationId,
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const publishBody = (await publishResp.json()) as { id?: string } & MetaErrorPayload;
    if (!publishResp.ok || !publishBody.id) {
      throw classifyInstagramError(
        publishResp.status,
        publishBody,
        `Instagram media_publish failed (${publishResp.status})`,
      );
    }

    const username = String(input.account.metadata['username'] || '');
    let platformUrl = username
      ? `https://www.instagram.com/${username}/`
      : 'https://www.instagram.com/';

    try {
      const linkUrl = new URL(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(publishBody.id)}`);
      linkUrl.searchParams.set('fields', 'permalink');
      linkUrl.searchParams.set('access_token', input.accessToken);
      const linkResp = await fetch(linkUrl.toString(), { signal: AbortSignal.timeout(8_000) });
      if (linkResp.ok) {
        const linkData = (await linkResp.json()) as { permalink?: string };
        if (linkData.permalink) platformUrl = linkData.permalink;
      }
    } catch {
      // Fallback to profile URL if permalink query is throttled
    }

    return {
      platformPostId: publishBody.id,
      platformUrl,
    };
  },
};
