import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeHtmlEntities } from './newsplus';
import {
  buildLinkedInCommentary,
  canUserPerform,
  formatPlatformContent,
  inferMediaKind,
  normalizeHashtags,
  normalizeMediaItems,
  resolvePostStatusAfterEdit,
  validateApprovalForPublish,
  validatePostForPlatform,
} from './rules';

test('RBAC matrix restricts viewer and editor properly while permitting admin', () => {
  assert.equal(canUserPerform('viewer', 'view_workspace'), true);
  assert.equal(canUserPerform('viewer', 'create_post'), false);
  assert.equal(canUserPerform('editor', 'create_post'), true);
  assert.equal(canUserPerform('editor', 'use_ai'), true);
  assert.equal(canUserPerform('editor', 'approve_post'), false);
  assert.equal(canUserPerform('editor', 'publish_post'), false);
  assert.equal(canUserPerform('admin', 'approve_post'), true);
  assert.equal(canUserPerform('admin', 'publish_post'), true);
  assert.equal(canUserPerform('admin', 'manage_accounts'), true);
});

test('approval policy blocks unapproved AI-generated and gated posts', () => {
  const settings = { require_approval_for_all: true, require_approval_for_ai: true };
  const unapprovedAi = validateApprovalForPublish(
    {
      aiGenerated: true,
      approvalRequired: true,
      approvedBy: null,
      approvedAt: null,
      status: 'draft',
    },
    settings,
  );
  assert.equal(unapprovedAi.ok, false);

  const approvedAi = validateApprovalForPublish(
    {
      aiGenerated: true,
      approvalRequired: true,
      approvedBy: 'reberoedu@gmail.com',
      approvedAt: '2026-12-11T06:00:00.000Z',
      status: 'approved',
    },
    settings,
  );
  assert.equal(approvedAi.ok, true);
});

test('editing an approved or scheduled post clears prior approval', () => {
  const res = resolvePostStatusAfterEdit('approved', true);
  assert.deepEqual(res, { status: 'pending_approval', clearApproval: true });

  const unchanged = resolvePostStatusAfterEdit('scheduled', false);
  assert.deepEqual(unchanged, { status: 'scheduled', clearApproval: false });
});

test('buildLinkedInCommentary formats link and deduplicated hashtags safely', () => {
  const tags = normalizeHashtags(['NewsPlus', '#newsplus', 'Rwanda Tech', 'Africa']);
  assert.deepEqual(tags, ['#NewsPlus', '#RwandaTech', '#Africa']);

  const text = buildLinkedInCommentary(
    'New strategic report published today.',
    tags,
    'https://newsplus.ink/article/abc-123',
  );
  assert.equal(text.includes('https://newsplus.ink/article/abc-123'), true);
  assert.equal(text.includes('#NewsPlus #RwandaTech #Africa'), true);
});

test('decodeHtmlEntities decodes named and numeric entities cleanly', () => {
  assert.equal(
    decodeHtmlEntities('ASUNCION, Dec 10 (Reuters)&nbsp;-&nbsp;Caf&#xE9; &amp; News'),
    'ASUNCION, Dec 10 (Reuters) - Café & News',
  );
});

test('formatPlatformContent and validatePostForPlatform enforce platform-specific API constraints', () => {
  // Instagram suppresses raw clickable external URLs and rejects text-only posts
  const igFormatted = formatPlatformContent('instagram', {
    content: 'Kigali tech ecosystem expands rapidly.',
    hashtags: ['NewsPlus', 'Kigali'],
    articleUrl: 'https://newsplus.ink/article/kigali-tech',
  });
  assert.equal(igFormatted.text.includes('https://newsplus.ink/article/kigali-tech'), false);
  assert.equal(igFormatted.text.includes('newsplus.ink'), true);
  assert.equal(igFormatted.text.includes('#NewsPlus #Kigali'), true);

  const igTextOnly = validatePostForPlatform({
    platform: 'instagram',
    title: 'IG Test',
    content: 'No image attached',
    hashtags: ['#NewsPlus'],
    mediaItems: [],
  });
  assert.equal(igTextOnly.ok, false);

  const igWithImage = validatePostForPlatform({
    platform: 'instagram',
    title: 'IG Valid',
    content: 'Visual update',
    hashtags: ['#NewsPlus'],
    mediaItems: [{ url: '/api/uploads/photo.jpg', kind: 'image' }],
  });
  assert.equal(igWithImage.ok, true);

  // YouTube requires a video and a title
  const ytNoVideo = validatePostForPlatform({
    platform: 'youtube',
    title: 'YT Dispatch',
    content: 'Description',
    hashtags: [],
    mediaItems: [{ url: '/api/uploads/photo.jpg', kind: 'image' }],
  });
  assert.equal(ytNoVideo.ok, false);

  const ytNoTitle = validatePostForPlatform({
    platform: 'youtube',
    title: '',
    content: 'Description',
    hashtags: [],
    mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
  });
  assert.equal(ytNoTitle.ok, false);

  const ytValid = validatePostForPlatform({
    platform: 'youtube',
    title: 'Rwanda Innovation Dispatch',
    content: 'Description',
    hashtags: ['#Rwanda'],
    mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
  });
  assert.equal(ytValid.ok, true);

  // TikTok requires video or photo carousel; Facebook allows link/text-only
  const ttNoMedia = validatePostForPlatform({
    platform: 'tiktok',
    title: 'TikTok Test',
    content: 'Short caption',
    hashtags: [],
    mediaItems: [],
  });
  assert.equal(ttNoMedia.ok, false);

  const fbTextOnly = validatePostForPlatform({
    platform: 'facebook',
    title: 'Facebook Update',
    content: 'Breaking update from News+.',
    hashtags: ['#NewsPlus'],
    mediaItems: [],
    articleUrl: 'https://newsplus.ink/article/fb-1',
  });
  assert.equal(fbTextOnly.ok, true);

  assert.equal(inferMediaKind('/api/uploads/demo.mp4'), 'video');
  assert.equal(inferMediaKind('/api/uploads/demo.jpg'), 'image');
  const normalized = normalizeMediaItems(['/api/uploads/clip.mov', '/api/uploads/pic.png']);
  assert.deepEqual(
    normalized.map((m) => m.kind),
    ['video', 'image'],
  );

  // Instagram strictly requires JPEG images (rejects PNG/WebP)
  const igPng = validatePostForPlatform({
    platform: 'instagram',
    title: 'IG PNG',
    content: 'Visual post',
    hashtags: [],
    mediaItems: [{ url: '/api/uploads/photo.png', kind: 'image', mimeType: 'image/png' }],
  });
  assert.equal(igPng.ok, false);
  assert.match(igPng.reason || '', /JPEG/i);

  // YouTube audit lock: unaudited blocks public/unlisted; allows private; audited allows public
  const ytUnauditedPublic = validatePostForPlatform(
    {
      platform: 'youtube',
      title: 'Public Video',
      content: 'Description',
      hashtags: [],
      mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
      platformConfig: { youtubeTitle: 'Public Video', youtubePrivacyStatus: 'public' },
    },
    { youtubeAppAudited: false },
  );
  assert.equal(ytUnauditedPublic.ok, false);
  assert.match(ytUnauditedPublic.reason || '', /unaudited|private/i);

  const ytUnauditedPrivate = validatePostForPlatform(
    {
      platform: 'youtube',
      title: 'Private Video',
      content: 'Description',
      hashtags: [],
      mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
      platformConfig: { youtubeTitle: 'Private Video', youtubePrivacyStatus: 'private' },
    },
    { youtubeAppAudited: false },
  );
  assert.equal(ytUnauditedPrivate.ok, true);

  const ytAuditedPublic = validatePostForPlatform(
    {
      platform: 'youtube',
      title: 'Audited Public Video',
      content: 'Description',
      hashtags: [],
      mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
      platformConfig: { youtubeTitle: 'Audited Public Video', youtubePrivacyStatus: 'public' },
    },
    { youtubeAppAudited: true },
  );
  assert.equal(ytAuditedPublic.ok, true);

  // TikTok audit lock: unaudited blocks PUBLIC_TO_EVERYONE on DIRECT_POST; allows SELF_ONLY
  const ttUnauditedPublic = validatePostForPlatform(
    {
      platform: 'tiktok',
      title: 'TikTok Public',
      content: 'Caption',
      hashtags: [],
      mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
      platformConfig: { tiktokPrivacyLevel: 'PUBLIC_TO_EVERYONE', tiktokPostMode: 'DIRECT_POST' },
    },
    { tiktokAppAudited: false },
  );
  assert.equal(ttUnauditedPublic.ok, false);
  assert.match(ttUnauditedPublic.reason || '', /SELF_ONLY|unaudited/i);

  const ttUnauditedSelfOnly = validatePostForPlatform(
    {
      platform: 'tiktok',
      title: 'TikTok Private',
      content: 'Caption',
      hashtags: [],
      mediaItems: [{ url: '/api/uploads/clip.mp4', kind: 'video' }],
      platformConfig: { tiktokPrivacyLevel: 'SELF_ONLY', tiktokPostMode: 'DIRECT_POST' },
    },
    { tiktokAppAudited: false },
  );
  assert.equal(ttUnauditedSelfOnly.ok, true);

  // Facebook explicit postType validation
  const fbPhotoMissing = validatePostForPlatform({
    platform: 'facebook',
    title: 'FB Photo',
    content: 'Caption',
    hashtags: [],
    mediaItems: [],
    platformConfig: { facebookPostType: 'photo' },
  });
  assert.equal(fbPhotoMissing.ok, false);
});

import {
  evaluateAutoPublishEligibility,
  normalizeScheduleTimes,
  resolveEffectiveSlotTimes,
} from './scheduler';

test('auto-scheduler validates and resolves schedule times cleanly', () => {
  const sorted = normalizeScheduleTimes(['14:40', '08:00', '08:00', '20:00']);
  assert.deepEqual(sorted, ['08:00', '14:40', '20:00']);
  assert.throws(() => normalizeScheduleTimes(['25:00']));
  assert.throws(() => normalizeScheduleTimes([]));

  const expanded = resolveEffectiveSlotTimes(['08:00', '09:00'], 4);
  assert.equal(expanded.length, 4);
});

test('evaluateAutoPublishEligibility enforces per-platform media requirements for News+ articles', () => {
  const articleWithJpg = {
    title: 'Kigali Innovation Hub',
    summary: 'Summary of report',
    article_url: 'https://newsplus.ink/article/hub-1',
    image_url: 'https://newsplus.ink/media/hub.jpg',
  };
  const articleWithPng = {
    ...articleWithJpg,
    image_url: 'https://newsplus.ink/media/hub.png',
  };
  const articleNoImage = {
    ...articleWithJpg,
    image_url: '',
  };

  assert.equal(evaluateAutoPublishEligibility(articleNoImage, 'linkedin').eligible, true);
  assert.equal(evaluateAutoPublishEligibility(articleNoImage, 'facebook').eligible, true);
  assert.equal(evaluateAutoPublishEligibility(articleWithJpg, 'youtube').eligible, false);
  assert.equal(evaluateAutoPublishEligibility(articleWithJpg, 'instagram').eligible, true);
  assert.equal(evaluateAutoPublishEligibility(articleWithPng, 'instagram').eligible, false);
  assert.equal(evaluateAutoPublishEligibility(articleNoImage, 'instagram').eligible, false);
  assert.equal(evaluateAutoPublishEligibility(articleWithJpg, 'tiktok').eligible, true);
  assert.equal(evaluateAutoPublishEligibility(articleNoImage, 'tiktok').eligible, false);
});

