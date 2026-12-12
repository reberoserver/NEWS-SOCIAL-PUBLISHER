import assert from 'node:assert/strict';
import test from 'node:test';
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
