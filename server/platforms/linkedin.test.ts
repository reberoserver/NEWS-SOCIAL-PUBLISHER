import assert from 'node:assert/strict';
import test from 'node:test';
import { detectImageMimeFromMagicBytes, fetchExternalMediaBuffer } from '../publisher.ts';
import { linkedinAdapter } from './linkedin.ts';

test('LinkedIn publishes a News+ featured image as the main feed media', async () => {
  const originalFetch = globalThis.fetch;
  const publishedBodies: Array<Record<string, unknown>> = [];
  const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
      return new Response(
        JSON.stringify({
          value: {
            uploadUrl: 'https://upload.linkedin.example/newsplus-featured-image',
            image: 'urn:li:image:newsplus-featured-001',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://upload.linkedin.example/newsplus-featured-image') {
      assert.equal(init?.method, 'PUT');
      assert.equal(new Headers(init?.headers).get('Content-Type'), 'image/jpeg');
      assert.deepEqual(Buffer.from(init?.body as Uint8Array), imageBytes);
      return new Response(null, { status: 201 });
    }
    if (url === 'https://api.linkedin.com/rest/posts') {
      publishedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:newsplus-featured-001' },
      });
    }
    throw new Error(`Unexpected LinkedIn request: ${url}`);
  }) as typeof fetch;

  try {
    const result = await linkedinAdapter.publish({
      accessToken: 'mock-access-token',
      account: {
        id: 'account-1',
        platformAccountId: 'member-123',
        displayName: 'News+',
        metadata: {},
      },
      title: 'News+ featured image test',
      formattedText: 'News+ article headline and summary. Read the full report: https://newsplus.ink/story/1',
      hashtags: ['NewsPlus', 'Africa'],
      articleUrl: 'https://newsplus.ink/story/1',
      articleTitle: 'News+ featured image test',
      articleSummary: 'A test article summary.',
      articleThumbnail: { buffer: imageBytes, mimeType: 'image/jpeg' },
      media: [],
      platformConfig: {},
    });

    assert.equal(result.platformPostId, 'urn:li:share:newsplus-featured-001');
    assert.equal(publishedBodies.length, 1);
    const content = publishedBodies[0]?.['content'] as {
      media?: { id?: string; altText?: string };
      article?: unknown;
    };
    assert.equal(content.media?.id, 'urn:li:image:newsplus-featured-001');
    assert.match(content.media?.altText || '', /News\+ featured image test/);
    assert.equal(content.article, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LinkedIn preserves PNG MIME type for featured images and prioritizes explicit attached media', async () => {
  const originalFetch = globalThis.fetch;
  const uploadHeaders: string[] = [];
  const publishedBodies: Array<Record<string, unknown>> = [];
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const explicitJpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
      return new Response(
        JSON.stringify({
          value: {
            uploadUrl: 'https://upload.linkedin.example/image-slot',
            image: `urn:li:image:slot-${uploadHeaders.length + 1}`,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://upload.linkedin.example/image-slot') {
      uploadHeaders.push(new Headers(init?.headers).get('Content-Type') || '');
      return new Response(null, { status: 201 });
    }
    if (url === 'https://api.linkedin.com/rest/posts') {
      publishedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': `urn:li:share:slot-${publishedBodies.length}` },
      });
    }
    throw new Error(`Unexpected LinkedIn request: ${url}`);
  }) as typeof fetch;

  try {
    // 1) PNG featured image -> media.id upload with image/png header
    await linkedinAdapter.publish({
      accessToken: 'mock-access-token',
      account: { id: 'a1', platformAccountId: 'm1', displayName: 'News+', metadata: {} },
      title: 'PNG Story',
      formattedText: 'PNG headline https://newsplus.ink/story/2',
      hashtags: [],
      articleUrl: 'https://newsplus.ink/story/2',
      articleTitle: 'PNG Story',
      articleSummary: 'Summary',
      articleThumbnail: { buffer: pngBytes, mimeType: 'image/png' },
      media: [],
      platformConfig: {},
    });

    assert.equal(uploadHeaders[0], 'image/png');

    // 2) Explicit attached media overrides articleThumbnail
    await linkedinAdapter.publish({
      accessToken: 'mock-access-token',
      account: { id: 'a1', platformAccountId: 'm1', displayName: 'News+', metadata: {} },
      title: 'Override Story',
      formattedText: 'Override headline https://newsplus.ink/story/3',
      hashtags: [],
      articleUrl: 'https://newsplus.ink/story/3',
      articleTitle: 'Override Story',
      articleSummary: 'Summary',
      articleThumbnail: { buffer: pngBytes, mimeType: 'image/png' },
      media: [
        {
          url: '/api/uploads/explicit.jpg',
          kind: 'image',
          mimeType: 'image/jpeg',
          buffer: explicitJpgBytes,
          altText: 'Explicit media',
        },
      ],
      platformConfig: {},
    });

    assert.equal(uploadHeaders[1], 'image/jpeg');
    const overrideContent = publishedBodies[1]?.['content'] as { media?: { id?: string } };
    assert.equal(overrideContent.media?.id, 'urn:li:image:slot-2');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LinkedIn falls back to article card only when featured image upload fails non-auth error', async () => {
  const originalFetch = globalThis.fetch;
  const publishedBodies: Array<Record<string, unknown>> = [];
  const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
      return new Response(JSON.stringify({ message: 'Unsupported image format' }), {
        status: 415,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === 'https://api.linkedin.com/rest/posts') {
      publishedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:fallback-1' },
      });
    }
    throw new Error(`Unexpected LinkedIn request: ${url}`);
  }) as typeof fetch;

  try {
    const res = await linkedinAdapter.publish({
      accessToken: 'mock-access-token',
      account: { id: 'a1', platformAccountId: 'm1', displayName: 'News+', metadata: {} },
      title: 'Fallback Story',
      formattedText: 'Fallback commentary',
      hashtags: [],
      articleUrl: 'https://newsplus.ink/story/fallback',
      articleTitle: 'Fallback Story',
      articleSummary: 'Fallback summary',
      articleThumbnail: { buffer: imageBytes, mimeType: 'image/jpeg' },
      media: [],
      platformConfig: {},
    });
    assert.equal(res.platformPostId, 'urn:li:share:fallback-1');
    const content = publishedBodies[0]?.['content'] as {
      media?: unknown;
      article?: { source?: string };
    };
    assert.equal(content.media, undefined);
    assert.equal(content.article?.source, 'https://newsplus.ink/story/fallback');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchExternalMediaBuffer validates image magic bytes and rejects HTML/WebP when LinkedIn-compatible image is required', async () => {
  const originalFetch = globalThis.fetch;
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const webpBytes = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  const htmlBytes = Buffer.from('<!doctype html><html><body>Not an image</body></html>');

  assert.equal(detectImageMimeFromMagicBytes(jpegBytes), 'image/jpeg');
  assert.equal(detectImageMimeFromMagicBytes(webpBytes), 'image/webp');
  assert.equal(detectImageMimeFromMagicBytes(htmlBytes), null);

  let requestedAcceptHeader = '';
  globalThis.fetch = (async (input, init) => {
    requestedAcceptHeader = new Headers(init?.headers).get('Accept') || '';
    const url = String(input);
    if (url.endsWith('/photo.jpg')) {
      return new Response(jpegBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }
    if (url.endsWith('/photo.webp')) {
      return new Response(webpBytes, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    }
    return new Response(htmlBytes, {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  }) as typeof fetch;

  try {
    const valid = await fetchExternalMediaBuffer('https://cdn.newsplus.ink/photo.jpg', 1024 * 1024, {
      linkedInCompatibleImageOnly: true,
    });
    assert.ok(valid);
    assert.equal(valid.mimeType, 'image/jpeg');
    assert.match(requestedAcceptHeader, /image\/jpeg/);

    const spoofedWebp = await fetchExternalMediaBuffer('https://cdn.newsplus.ink/photo.webp', 1024 * 1024, {
      linkedInCompatibleImageOnly: true,
    });
    assert.equal(spoofedWebp, null);

    const htmlPage = await fetchExternalMediaBuffer('https://cdn.newsplus.ink/error', 1024 * 1024, {
      linkedInCompatibleImageOnly: true,
    });
    assert.equal(htmlPage, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
