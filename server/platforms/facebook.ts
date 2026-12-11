import { getPlatformRedirectUri } from '../oauthHelpers.ts';
import { getEffectiveMetaCredentials } from '../runtimeConfig.ts';
import { validateExternalHttpUrl } from '../security.ts';
import { PlatformApiError, type OAuthAccountUpsertItem, type PlatformAdapter } from './types.ts';

export const FACEBOOK_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
];

interface MetaGraphErrorPayload {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
  };
}

function classifyMetaError(status: number, body: MetaGraphErrorPayload, fallback: string): PlatformApiError {
  const code = body.error?.code;
  const msg = body.error?.message ? `${body.error.message} (${status})` : fallback;
  const isTokenExpired = status === 401 || code === 190;
  return new PlatformApiError('facebook', msg, status, {
    isTokenExpired,
    isPermanent: status >= 400 && status < 500 && status !== 429,
    isUncertain: status >= 500,
  });
}

async function exchangeMetaCodeForLongLivedUserToken(
  code: string,
  redirectUri: string,
): Promise<string> {
  const { appId, appSecret, graphVersion } = getEffectiveMetaCredentials();
  if (!appId || !appSecret) {
    throw new Error('FACEBOOK_APP_ID and FACEBOOK_APP_SECRET are not configured.');
  }

  const shortUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  shortUrl.searchParams.set('client_id', appId);
  shortUrl.searchParams.set('client_secret', appSecret);
  shortUrl.searchParams.set('redirect_uri', redirectUri);
  shortUrl.searchParams.set('code', code);

  const shortResp = await fetch(shortUrl.toString(), { signal: AbortSignal.timeout(15_000) });
  const shortData = (await shortResp.json()) as { access_token?: string } & MetaGraphErrorPayload;
  if (!shortResp.ok || !shortData.access_token) {
    throw classifyMetaError(
      shortResp.status,
      shortData,
      `Facebook token exchange failed (${shortResp.status})`,
    );
  }

  // Upgrade to long-lived 60-day User Access Token so Page tokens returned by /me/accounts are non-expiring
  const longUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  longUrl.searchParams.set('grant_type', 'fb_exchange_token');
  longUrl.searchParams.set('client_id', appId);
  longUrl.searchParams.set('client_secret', appSecret);
  longUrl.searchParams.set('fb_exchange_token', shortData.access_token);

  const longResp = await fetch(longUrl.toString(), { signal: AbortSignal.timeout(15_000) });
  if (!longResp.ok) {
    return shortData.access_token;
  }
  const longData = (await longResp.json()) as { access_token?: string };
  return longData.access_token || shortData.access_token;
}

export const facebookAdapter: PlatformAdapter = {
  platform: 'facebook',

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
      redirect_uri: getPlatformRedirectUri('facebook'),
      state,
      scope: FACEBOOK_OAUTH_SCOPES.join(','),
      response_type: 'code',
    });
    return `https://www.facebook.com/${graphVersion}/dialog/oauth?${params.toString()}`;
  },

  async exchangeAuthorizationCode({ code, redirectUri }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const resolvedRedirect = redirectUri || getPlatformRedirectUri('facebook');
    const userAccessToken = await exchangeMetaCodeForLongLivedUserToken(code, resolvedRedirect);

    const pagesUrl = new URL(`https://graph.facebook.com/${graphVersion}/me/accounts`);
    pagesUrl.searchParams.set(
      'fields',
      'id,name,category,link,picture{url},access_token',
    );
    pagesUrl.searchParams.set('limit', '100');
    pagesUrl.searchParams.set('access_token', userAccessToken);

    interface FbPageRow {
      id: string;
      name?: string;
      category?: string;
      link?: string;
      picture?: { data?: { url?: string } };
      access_token?: string;
    }
    const allRawPages: FbPageRow[] = [];
    let nextUrl: string | undefined = pagesUrl.toString();
    for (let pageIndex = 0; pageIndex < 5 && nextUrl; pageIndex++) {
      const pagesResp = await fetch(nextUrl, { signal: AbortSignal.timeout(15_000) });
      const pagesBody = (await pagesResp.json()) as {
        data?: FbPageRow[];
        paging?: { next?: string };
      } & MetaGraphErrorPayload;

      if (!pagesResp.ok) {
        throw classifyMetaError(
          pagesResp.status,
          pagesBody,
          `Failed to fetch managed Facebook Pages (${pagesResp.status})`,
        );
      }
      if (Array.isArray(pagesBody.data)) {
        allRawPages.push(...pagesBody.data);
      }
      nextUrl = pagesBody.paging?.next;
    }

    const pages = allRawPages.filter((p) => p.id && p.access_token);
    if (pages.length === 0) {
      throw new Error(
        'No managed Facebook Pages found on this Meta account. Ensure you administer a Facebook Page and granted pages_show_list + pages_manage_posts.',
      );
    }

    return pages.map(
      (page): OAuthAccountUpsertItem => ({
        platform: 'facebook',
        accountType: 'page',
        platformAccountId: page.id,
        profileUrl: page.link || `https://www.facebook.com/${page.id}`,
        displayName: page.name || `Facebook Page ${page.id}`,
        email: '',
        avatarUrl: page.picture?.data?.url || '',
        accessToken: page.access_token!,
        refreshToken: '',
        // Long-lived Page access tokens retrieved with a long-lived user token do not expire unless revoked
        expiresInSec: null,
        scopes: FACEBOOK_OAUTH_SCOPES.join(' '),
        metadata: {
          pageId: page.id,
          category: page.category || '',
          graphVersion,
        },
      }),
    );
  },

  async testConnection({ accessToken, platformAccountId, metadata }) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const ver = String(metadata['graphVersion'] || graphVersion);
    const url = new URL(`https://graph.facebook.com/${ver}/${encodeURIComponent(platformAccountId)}`);
    url.searchParams.set('fields', 'id,name,link');
    url.searchParams.set('access_token', accessToken);

    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12_000) });
    const body = (await resp.json()) as { id?: string; name?: string } & MetaGraphErrorPayload;
    if (!resp.ok || !body.id) {
      throw classifyMetaError(
        resp.status,
        body,
        `Facebook Page probe failed (${resp.status})`,
      );
    }

    return {
      reachable: true,
      displayName: body.name || platformAccountId,
      accountIdentifier: body.id,
      message: `Verified Meta Page token for ${body.name || body.id} (Graph ${ver}).`,
      details: {
        pageId: body.id,
        pageName: body.name || '',
        graphVersion: ver,
      },
    };
  },

  async publish(input) {
    const { graphVersion } = getEffectiveMetaCredentials();
    const pageId = String(input.account.metadata['pageId'] || input.account.platformAccountId);
    const videos = input.media.filter((m) => m.kind === 'video' && m.buffer);
    const images = input.media.filter((m) => m.kind === 'image');
    const postType = input.platformConfig.facebookPostType;

    if (postType === 'video' && videos.length === 0) {
      throw new PlatformApiError(
        'facebook',
        'Facebook video post mode requires a video file attachment.',
        400,
        { isPermanent: true, isUncertain: false },
      );
    }
    if (postType === 'photo' && images.length === 0) {
      throw new PlatformApiError(
        'facebook',
        'Facebook photo post mode requires at least one image attachment.',
        400,
        { isPermanent: true, isUncertain: false },
      );
    }
    for (const img of images) {
      if (!img.buffer) {
        const pullUrl = img.publicFetchUrl || img.url;
        try {
          validateExternalHttpUrl(pullUrl);
        } catch (err) {
          throw new PlatformApiError(
            'facebook',
            `Facebook remote photo URL must be publicly reachable (${err instanceof Error ? err.message : 'invalid URL'}).`,
            400,
            { isPermanent: true, isUncertain: false },
          );
        }
      }
    }

    // 1. Video upload to Facebook Page (graph-video.facebook.com)
    if (videos.length > 0 && videos[0]?.buffer) {
      const form = new FormData();
      form.append('access_token', input.accessToken);
      form.append('description', input.formattedText);
      if (input.title) form.append('title', input.title.slice(0, 255));
      form.append(
        'source',
        new Blob([new Uint8Array(videos[0].buffer)], {
          type: videos[0].mimeType || 'video/mp4',
        }),
        videos[0].fileName || 'video.mp4',
      );

      const resp = await fetch(
        `https://graph-video.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/videos`,
        {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(120_000),
        },
      );
      const body = (await resp.json()) as { id?: string } & MetaGraphErrorPayload;
      if (!resp.ok || !body.id) {
        throw classifyMetaError(resp.status, body, `Facebook video upload failed (${resp.status})`);
      }
      return {
        platformPostId: body.id,
        platformUrl: `https://www.facebook.com/${pageId}/videos/${body.id}`,
      };
    }

    // 2. Single photo upload
    if (images.length === 1) {
      const img = images[0];
      let resp: Response;
      if (img.buffer) {
        const form = new FormData();
        form.append('access_token', input.accessToken);
        form.append('caption', input.formattedText);
        form.append('published', 'true');
        form.append(
          'source',
          new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || 'image/jpeg' }),
          img.fileName || 'image.jpg',
        );
        resp = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) },
        );
      } else {
        const form = new URLSearchParams({
          access_token: input.accessToken,
          caption: input.formattedText,
          url: img.publicFetchUrl || img.url,
          published: 'true',
        });
        resp = await fetch(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
          { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) },
        );
      }
      const body = (await resp.json()) as { id?: string; post_id?: string } & MetaGraphErrorPayload;
      if (!resp.ok || (!body.post_id && !body.id)) {
        throw classifyMetaError(resp.status, body, `Facebook photo publish failed (${resp.status})`);
      }
      const postId = body.post_id || body.id!;
      return {
        platformPostId: postId,
        platformUrl: `https://www.facebook.com/${postId.replace('_', '/posts/')}`,
      };
    }

    // 3. Multi-photo post (upload unpublished -> attach via /feed attached_media)
    if (images.length > 1) {
      const attachedMedia: Array<{ media_fbid: string }> = [];
      for (const img of images.slice(0, 10)) {
        let upResp: Response;
        if (img.buffer) {
          const form = new FormData();
          form.append('access_token', input.accessToken);
          form.append('published', 'false');
          form.append(
            'source',
            new Blob([new Uint8Array(img.buffer)], { type: img.mimeType || 'image/jpeg' }),
            img.fileName || 'image.jpg',
          );
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) },
          );
        } else {
          upResp = await fetch(
            `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/photos`,
            {
              method: 'POST',
              body: new URLSearchParams({
                access_token: input.accessToken,
                published: 'false',
                url: img.publicFetchUrl || img.url,
              }),
              signal: AbortSignal.timeout(45_000),
            },
          );
        }
        const upBody = (await upResp.json()) as { id?: string } & MetaGraphErrorPayload;
        if (!upResp.ok || !upBody.id) {
          throw classifyMetaError(
            upResp.status,
            upBody,
            `Facebook multi-photo upload failed (${upResp.status})`,
          );
        }
        attachedMedia.push({ media_fbid: upBody.id });
      }

      const feedParams = new URLSearchParams({
        access_token: input.accessToken,
        message: input.formattedText,
      });
      attachedMedia.forEach((m, idx) => {
        feedParams.set(`attached_media[${idx}]`, JSON.stringify(m));
      });
      const feedResp = await fetch(
        `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
        { method: 'POST', body: feedParams, signal: AbortSignal.timeout(30_000) },
      );
      const feedBody = (await feedResp.json()) as { id?: string } & MetaGraphErrorPayload;
      if (!feedResp.ok || !feedBody.id) {
        throw classifyMetaError(feedResp.status, feedBody, `Facebook feed publish failed (${feedResp.status})`);
      }
      return {
        platformPostId: feedBody.id,
        platformUrl: `https://www.facebook.com/${feedBody.id.replace('_', '/posts/')}`,
      };
    }

    // 4. Text or Link Post via /{page-id}/feed
    const params = new URLSearchParams({
      access_token: input.accessToken,
      message: input.formattedText,
    });
    if (input.articleUrl && input.platformConfig.facebookPostType !== 'text') {
      params.set('link', input.articleUrl);
    }

    const resp = await fetch(
      `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(pageId)}/feed`,
      { method: 'POST', body: params, signal: AbortSignal.timeout(30_000) },
    );
    const body = (await resp.json()) as { id?: string } & MetaGraphErrorPayload;
    if (!resp.ok || !body.id) {
      throw classifyMetaError(resp.status, body, `Facebook feed publish failed (${resp.status})`);
    }
    return {
      platformPostId: body.id,
      platformUrl: `https://www.facebook.com/${body.id.replace('_', '/posts/')}`,
    };
  },
};
