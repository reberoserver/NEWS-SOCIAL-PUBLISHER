import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeHtmlEntities } from './newsplus';
import {
  buildLinkedInCommentary,
  canUserPerform,
  normalizeHashtags,
  resolvePostStatusAfterEdit,
  validateApprovalForPublish,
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
