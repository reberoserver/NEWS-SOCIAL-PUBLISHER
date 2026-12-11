import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Calendar,
  Check,
  ImagePlus,
  Link2,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AppSettingsMap,
  PostRecord,
  SocialAccountSummary,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch } from '../lib/api';
import { formatKigaliDateTime, getKigaliDateAndTimeParts, kigaliLocalToUtcIso } from '../utils/timezone';
import { PostStatusText } from './StatusText';

interface ContentStudioViewProps {
  user: WorkspaceUser;
  posts: PostRecord[];
  accounts: SocialAccountSummary[];
  settings: AppSettingsMap | null;
  selectedPostId: string | null;
  onSelectPost: (id: string | null) => void;
  onRefreshAll: () => Promise<void>;
}

export function ContentStudioView({
  user,
  posts,
  accounts,
  settings,
  selectedPostId,
  onSelectPost,
  onRefreshAll,
}: ContentStudioViewProps) {
  const canEdit = user.role === 'admin' || user.role === 'editor';
  const isAdmin = user.role === 'admin';

  const selectedPost = useMemo(
    () => posts.find((p) => p.id === selectedPostId) ?? null,
    [posts, selectedPostId],
  );

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [hashtagInput, setHashtagInput] = useState('');
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [articleUrl, setArticleUrl] = useState('');
  const [articleTitle, setArticleTitle] = useState('');
  const [articleImageUrl, setArticleImageUrl] = useState('');
  const [accountId, setAccountId] = useState<string>('');
  const [aiGenerated, setAiGenerated] = useState(false);

  const [aiTopic, setAiTopic] = useState('');
  const [aiTone, setAiTone] = useState('Executive & Analytical');
  const [showAiBrief, setShowAiBrief] = useState(false);

  const [scheduleDate, setScheduleDate] = useState(() => getKigaliDateAndTimeParts(new Date(Date.now() + 3600_000)).date);
  const [scheduleTime, setScheduleTime] = useState(() => getKigaliDateAndTimeParts(new Date(Date.now() + 3600_000)).time);
  const [showScheduleBox, setShowScheduleBox] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const defaultConnectedAccount = accounts.find((a) => a.status === 'connected');
  const lastPostIdRef = useRef<string | null>(null);

  useEffect(() => {
    const nextId = selectedPost?.id ?? null;
    const postSwitched = nextId !== lastPostIdRef.current;
    lastPostIdRef.current = nextId;

    if (selectedPost) {
      setTitle(selectedPost.title);
      setContent(selectedPost.content);
      setHashtags(selectedPost.hashtags);
      setMediaUrls(selectedPost.mediaUrls);
      setArticleUrl(selectedPost.articleUrl);
      setArticleTitle(selectedPost.articleTitle);
      setArticleImageUrl(selectedPost.articleImageUrl);
      setAccountId(selectedPost.accountId || defaultConnectedAccount?.id || '');
      setAiGenerated(selectedPost.aiGenerated);
      if (selectedPost.scheduledAt) {
        const parts = getKigaliDateAndTimeParts(selectedPost.scheduledAt);
        setScheduleDate(parts.date);
        setScheduleTime(parts.time);
      }
      if (postSwitched) {
        setFeedback(null);
      }
    } else {
      setTitle('');
      setContent('');
      setHashtags([]);
      setMediaUrls([]);
      setArticleUrl('');
      setArticleTitle('');
      setArticleImageUrl('');
      setAccountId(defaultConnectedAccount?.id || '');
      setAiGenerated(false);
    }
  }, [selectedPost, defaultConnectedAccount?.id]);

  const handleNewBlank = () => {
    onSelectPost(null);
    setFeedback(null);
    setShowScheduleBox(false);
  };

  const handleAddHashtag = () => {
    const cleaned = hashtagInput.trim().replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
    if (!cleaned) return;
    const tag = `#${cleaned}`;
    if (!hashtags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      setHashtags([...hashtags, tag]);
    }
    setHashtagInput('');
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setBusy('Uploading image...');
    setFeedback(null);
    try {
      const uploaded: string[] = [];
      for (const file of Array.from(files).slice(0, 10)) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read image file'));
          reader.readAsDataURL(file);
        });
        const res = await apiFetch<{ url: string }>('/api/uploads', {
          method: 'POST',
          body: JSON.stringify({ dataUrl }),
        });
        uploaded.push(res.url);
      }
      setMediaUrls((prev) => [...prev, ...uploaded].slice(0, 20));
      setFeedback({ type: 'success', message: `${uploaded.length} image(s) attached.` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setBusy(null);
      e.target.value = '';
    }
  };

  const savePost = async (submitForApproval = false): Promise<PostRecord | null> => {
    if (!content.trim()) {
      setFeedback({ type: 'error', message: 'Post content cannot be empty.' });
      return null;
    }
    setBusy(submitForApproval ? 'Submitting...' : 'Saving...');
    setFeedback(null);
    try {
      let saved: PostRecord;
      if (selectedPost) {
        const res = await apiFetch<{ post: PostRecord }>(`/api/posts/${selectedPost.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title,
            content,
            hashtags,
            mediaUrls,
            articleUrl,
            accountId: accountId || null,
            aiGenerated,
          }),
        });
        saved = res.post;
        if (submitForApproval) {
          await apiFetch(`/api/posts/${saved.id}/submit`, { method: 'POST' });
        }
      } else {
        const res = await apiFetch<{ post: PostRecord }>('/api/posts', {
          method: 'POST',
          body: JSON.stringify({
            title,
            content,
            hashtags,
            mediaUrls,
            articleUrl,
            articleTitle,
            articleImageUrl,
            accountId: accountId || null,
            aiGenerated,
            submitForApproval,
          }),
        });
        saved = res.post;
      }
      await onRefreshAll();
      onSelectPost(saved.id);
      setFeedback({
        type: 'success',
        message: submitForApproval ? 'Saved and submitted for Admin approval.' : 'Draft saved.',
      });
      return saved;
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Save failed' });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const handleAiGenerate = async () => {
    if (!aiTopic.trim()) {
      setFeedback({ type: 'error', message: 'Enter a topic or brief for AI generation.' });
      return;
    }
    setBusy('Generating post with Gemini...');
    setFeedback(null);
    try {
      const res = await apiFetch<{ content: string; hashtags: string[] }>('/api/ai/generate', {
        method: 'POST',
        body: JSON.stringify({ topic: aiTopic, tone: aiTone, includeUrl: articleUrl || undefined }),
      });
      setContent(res.content);
      setHashtags(res.hashtags);
      setAiGenerated(true);
      setShowAiBrief(false);
      setFeedback({
        type: 'success',
        message: 'AI draft generated. Review carefully and obtain Admin approval before publishing.',
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'AI error' });
    } finally {
      setBusy(null);
    }
  };

  const handleAiTransform = async (mode: 'rewrite' | 'shorten' | 'improve' | 'hashtags') => {
    if (!content.trim()) {
      setFeedback({ type: 'error', message: 'Write or paste post text before using AI tools.' });
      return;
    }
    setBusy(`Running AI ${mode}...`);
    setFeedback(null);
    try {
      const res = await apiFetch<{ content: string; hashtags: string[] }>('/api/ai/transform', {
        method: 'POST',
        body: JSON.stringify({ content, mode, tone: aiTone }),
      });
      if (mode !== 'hashtags') {
        setContent(res.content);
      }
      if (res.hashtags.length > 0) {
        setHashtags((prev) => Array.from(new Set([...prev, ...res.hashtags])));
      }
      setAiGenerated(true);
      setFeedback({ type: 'success', message: `AI ${mode} applied.` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'AI transform failed' });
    } finally {
      setBusy(null);
    }
  };

  const handleApprove = async () => {
    const saved = await savePost(false);
    if (!saved) return;
    setBusy('Approving...');
    try {
      await apiFetch(`/api/posts/${saved.id}/approve`, { method: 'POST' });
      await onRefreshAll();
      setFeedback({ type: 'success', message: `Approved by ${user.email}. Ready to publish or schedule.` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Approval failed' });
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async () => {
    if (!selectedPost) return;
    setBusy('Returning to draft...');
    try {
      await apiFetch(`/api/posts/${selectedPost.id}/reject`, { method: 'POST' });
      await onRefreshAll();
      setFeedback({ type: 'success', message: 'Post returned to draft status.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Action failed' });
    } finally {
      setBusy(null);
    }
  };

  const handleSchedule = async () => {
    const saved = await savePost(false);
    if (!saved) return;
    setBusy('Scheduling (Africa/Kigali)...');
    try {
      const scheduledAt = kigaliLocalToUtcIso(scheduleDate, scheduleTime);
      await apiFetch(`/api/posts/${saved.id}/schedule`, {
        method: 'POST',
        body: JSON.stringify({ scheduledAt }),
      });
      await onRefreshAll();
      setShowScheduleBox(false);
      setFeedback({
        type: 'success',
        message: `Scheduled for ${formatKigaliDateTime(scheduledAt)}.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Schedule failed' });
    } finally {
      setBusy(null);
    }
  };

  const handlePublishNow = async () => {
    const saved = await savePost(false);
    if (!saved) return;
    setBusy('Publishing to LinkedIn...');
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; platformPostId?: string; error?: string }>(
        `/api/posts/${saved.id}/publish`,
        { method: 'POST' },
      );
      await onRefreshAll();
      setFeedback({
        type: 'success',
        message: `Published to LinkedIn! Post ID: ${res.platformPostId}`,
      });
    } catch (err) {
      await onRefreshAll();
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'LinkedIn publication failed',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    if (!selectedPost) return;
    setBusy('Deleting...');
    try {
      await apiFetch(`/api/posts/${selectedPost.id}`, { method: 'DELETE' });
      onSelectPost(null);
      await onRefreshAll();
      setFeedback({ type: 'success', message: 'Post deleted.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Delete failed' });
    } finally {
      setBusy(null);
    }
  };

  const previewAuthor =
    accounts.find((a) => a.id === accountId)?.displayName ||
    defaultConnectedAccount?.displayName ||
    'Julius Musoni';

  const previewAvatar =
    accounts.find((a) => a.id === accountId)?.avatarUrl || defaultConnectedAccount?.avatarUrl || '';

  const previewCombinedText = useMemo(() => {
    const parts = [content.trim()];
    if (articleUrl.trim() && !content.includes(articleUrl.trim())) {
      parts.push(`Read full story on News+: ${articleUrl.trim()}`);
    }
    if (hashtags.length > 0) {
      const missing = hashtags.filter((t) => !content.toLowerCase().includes(t.toLowerCase()));
      if (missing.length > 0) parts.push(missing.join(' '));
    }
    return parts.filter(Boolean).join('\n\n');
  }, [content, articleUrl, hashtags]);

  const mustApproveBeforePublish =
    Boolean(settings?.require_approval_for_all ?? true) ||
    (aiGenerated && Boolean(settings?.require_approval_for_ai ?? true));
  const isApproved = Boolean(selectedPost?.approvedBy && selectedPost?.approvedAt);
  const isLockedPublished = selectedPost?.status === 'published' || selectedPost?.status === 'publishing';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Queue Panel */}
      <aside className="lg:col-span-3 bg-[#111827] border border-white/10 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
          <h2 className="text-sm font-semibold text-white">Post Queue</h2>
          {canEdit && (
            <button
              type="button"
              onClick={handleNewBlank}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New
            </button>
          )}
        </div>

        <div className="mt-3 space-y-1 max-h-[540px] overflow-y-auto pr-1">
          {posts.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No drafts yet. Compose a post or import from News+ Feed.
            </p>
          ) : (
            posts.map((post) => {
              const active = post.id === selectedPostId;
              return (
                <button
                  key={post.id}
                  type="button"
                  onClick={() => onSelectPost(post.id)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#161f30] border-blue-500/50'
                      : 'bg-transparent border-transparent hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <PostStatusText status={post.status} />
                    <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {post.scheduledAt
                        ? getKigaliDateAndTimeParts(post.scheduledAt).date
                        : post.createdAt.slice(0, 10)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs font-medium text-slate-200 line-clamp-2">
                    {post.title || post.content}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Center Editor */}
      <section className="lg:col-span-5 bg-[#111827] border border-white/10 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/10">
          <div>
            <h2 className="text-base font-semibold text-white">
              {selectedPost ? 'Edit LinkedIn Post' : 'Compose New LinkedIn Post'}
            </h2>
            {selectedPost && (
              <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                <PostStatusText status={selectedPost.status} />
                {selectedPost.approvedBy && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Approved by {selectedPost.approvedBy}</span>
                  </>
                )}
              </div>
            )}
          </div>

          {canEdit && !isLockedPublished && (
            <button
              type="button"
              onClick={() => setShowAiBrief((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              AI Generator
            </button>
          )}
        </div>

        {feedback && (
          <div
            role="alert"
            className={`text-xs px-3.5 py-2.5 rounded-lg border ${
              feedback.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                : 'bg-red-950/40 border-red-500/30 text-red-300'
            }`}
          >
            {feedback.message}
          </div>
        )}

        {selectedPost?.status === 'failed' && selectedPost.errorMessage && (
          <div className="text-xs px-3.5 py-2.5 rounded-lg border bg-red-950/30 border-red-500/25 text-red-300">
            Last error: {selectedPost.errorMessage}
          </div>
        )}

        {showAiBrief && canEdit && !isLockedPublished && (
          <div className="p-4 bg-[#090d16] border border-white/10 rounded-lg space-y-3">
            <label htmlFor="ai-topic" className="block text-xs font-medium text-slate-300">
              Topic or Editorial Brief
            </label>
            <textarea
              id="ai-topic"
              rows={2}
              value={aiTopic}
              onChange={(e) => setAiTopic(e.target.value)}
              placeholder="e.g., Why independent African business journalism matters for cross-border capital allocation..."
              className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <select
                aria-label="AI Tone"
                value={aiTone}
                onChange={(e) => setAiTone(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-slate-200"
              >
                <option>Executive &amp; Analytical</option>
                <option>Newsroom Breaking Update</option>
                <option>Thought Leadership</option>
                <option>Concise Policy Brief</option>
              </select>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={handleAiGenerate}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md disabled:opacity-50 cursor-pointer"
              >
                Generate Draft
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="post-title" className="block text-xs font-medium text-slate-300 mb-1">
              Internal Label / Headline
            </label>
            <input
              id="post-title"
              type="text"
              disabled={!canEdit || isLockedPublished}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Optional internal title"
              className="w-full px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-60"
            />
          </div>

          <div>
            <label htmlFor="post-account" className="block text-xs font-medium text-slate-300 mb-1">
              Target Account
            </label>
            <select
              id="post-account"
              disabled={!canEdit || isLockedPublished}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white focus:outline-none focus:border-blue-500 disabled:opacity-60"
            >
              <option value="">
                {defaultConnectedAccount
                  ? `${defaultConnectedAccount.displayName} (Default)`
                  : 'Julius Musoni (Connect LinkedIn in Settings)'}
              </option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.displayName} ({acc.status})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="post-content" className="text-xs font-medium text-slate-300">
              LinkedIn Post Commentary
            </label>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {previewCombinedText.length} / 3,000
            </span>
          </div>
          <textarea
            id="post-content"
            rows={8}
            disabled={!canEdit || isLockedPublished}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Write your LinkedIn post commentary here..."
            className="w-full px-3.5 py-2.5 text-sm leading-relaxed bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-60"
          />

          {canEdit && !isLockedPublished && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => handleAiTransform('rewrite')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                <Wand2 className="w-3 h-3" /> Rewrite
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => handleAiTransform('shorten')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                Shorten
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => handleAiTransform('improve')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                Improve
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => handleAiTransform('hashtags')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                Generate Hashtags
              </button>
            </div>
          )}
        </div>

        {/* Hashtags */}
        <div>
          <label htmlFor="hashtag-input" className="block text-xs font-medium text-slate-300 mb-1.5">
            Hashtags
          </label>
          <div className="flex gap-2">
            <input
              id="hashtag-input"
              type="text"
              disabled={!canEdit || isLockedPublished}
              value={hashtagInput}
              onChange={(e) => setHashtagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddHashtag();
                }
              }}
              placeholder="Add hashtag (e.g. RwandaTech)"
              className="flex-1 px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
            <button
              type="button"
              disabled={!canEdit || isLockedPublished}
              onClick={handleAddHashtag}
              className="px-3 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer"
            >
              Add
            </button>
          </div>
          {hashtags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {hashtags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  disabled={!canEdit || isLockedPublished}
                  onClick={() => setHashtags(hashtags.filter((t) => t !== tag))}
                  aria-label={`Remove ${tag}`}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/20 rounded-md cursor-pointer"
                >
                  {tag}
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Article Link & Image Uploads */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/10">
          <div>
            <label htmlFor="article-url" className="block text-xs font-medium text-slate-300 mb-1">
              <span className="inline-flex items-center gap-1">
                <Link2 className="w-3.5 h-3.5" /> Attached Article URL
              </span>
            </label>
            <input
              id="article-url"
              type="url"
              disabled={!canEdit || isLockedPublished}
              value={articleUrl}
              onChange={(e) => setArticleUrl(e.target.value)}
              placeholder="https://newsplus.ink/article/..."
              className="w-full px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-300 mb-1">
              Image Attachments (1–20)
            </span>
            <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 bg-[#090d16] hover:bg-white/5 border border-white/10 rounded-lg cursor-pointer w-full">
              <ImagePlus className="w-4 h-4 text-blue-400 shrink-0" />
              <span className="whitespace-nowrap">Upload Images</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                disabled={!canEdit || isLockedPublished}
                onChange={handleImageUpload}
                className="sr-only"
              />
            </label>
          </div>
        </div>

        {mediaUrls.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {mediaUrls.map((url, idx) => (
              <div key={`${url}-${idx}`} className="relative group rounded-lg overflow-hidden border border-white/10 bg-[#090d16] aspect-square">
                <img src={url} alt={`Attachment ${idx + 1}`} className="w-full h-full object-cover" />
                {canEdit && !isLockedPublished && (
                  <button
                    type="button"
                    aria-label={`Remove image ${idx + 1}`}
                    onClick={() => setMediaUrls(mediaUrls.filter((_, i) => i !== idx))}
                    className="absolute top-1 right-1 p-1 bg-black/70 text-white rounded-md hover:bg-red-600 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Kigali Schedule Picker */}
        {showScheduleBox && canEdit && !isLockedPublished && (
          <div className="p-4 bg-[#090d16] border border-white/10 rounded-lg space-y-3">
            <p className="text-xs font-medium text-white">
              Schedule Publication (Africa/Kigali · CAT UTC+02:00)
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="sched-date" className="block text-[11px] text-slate-400 mb-1">
                  Date
                </label>
                <input
                  id="sched-date"
                  type="date"
                  value={scheduleDate}
                  onChange={(e) => setScheduleDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white font-mono"
                />
              </div>
              <div>
                <label htmlFor="sched-time" className="block text-[11px] text-slate-400 mb-1">
                  Time (Kigali)
                </label>
                <input
                  id="sched-time"
                  type="time"
                  value={scheduleTime}
                  onChange={(e) => setScheduleTime(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowScheduleBox(false)}
                className="px-3 py-1.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={handleSchedule}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 rounded-md cursor-pointer"
              >
                Confirm Schedule
              </button>
            </div>
          </div>
        )}

        {/* Primary Action Footer */}
        {canEdit && !isLockedPublished && (
          <div className="pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => savePost(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer"
              >
                Save Draft
              </button>

              {!isAdmin && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => savePost(true)}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
                >
                  Submit for Approval
                </button>
              )}

              {isAdmin && !isApproved && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={handleApprove}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  Approve Post
                </button>
              )}

              {isAdmin && isApproved && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={handleReject}
                  className="px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-white/5 rounded-lg cursor-pointer"
                >
                  Revoke Approval
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => setShowScheduleBox((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-lg cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
                Schedule
              </button>

              {isAdmin && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={handlePublishNow}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {busy === 'Publishing to LinkedIn...' ? 'Publishing...' : 'Publish Now'}
                </button>
              )}

              {selectedPost && isAdmin && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={handleDelete}
                  aria-label="Delete draft"
                  className="p-2 text-slate-400 hover:text-red-400 rounded-lg hover:bg-white/5 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Right: Real-Time LinkedIn Preview */}
      <aside className="lg:col-span-4 space-y-4">
        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
            <h2 className="text-sm font-semibold text-white">LinkedIn Post Preview</h2>
            <span className="text-xs text-slate-400">Personal Feed</span>
          </div>

          {mustApproveBeforePublish && !isApproved && (
            <div className="mt-4 p-3 rounded-lg bg-amber-950/30 border border-amber-500/25 text-xs text-amber-300">
              {aiGenerated
                ? 'Approval policy active: AI-generated content requires Admin approval before publishing or scheduling.'
                : 'Approval policy active: Admin approval is required before publication.'}
            </div>
          )}

          {/* Simulated LinkedIn Card */}
          <div className="mt-4 bg-[#1b1f23] border border-white/10 rounded-lg p-4 text-slate-100">
            <div className="flex items-center gap-3">
              {previewAvatar ? (
                <img
                  src={previewAvatar}
                  alt={previewAuthor}
                  referrerPolicy="no-referrer"
                  className="w-11 h-11 rounded-full object-cover"
                />
              ) : (
                <div className="w-11 h-11 rounded-full bg-[#0A66C2]/30 flex items-center justify-center text-sm font-semibold text-blue-200">
                  JM
                </div>
              )}
              <div>
                <p className="text-sm font-semibold text-white">{previewAuthor}</p>
                <p className="text-xs text-slate-400">News+ · Rebero Incorporated Tech Ltd</p>
                <p className="text-[11px] text-slate-500">Just now · Public</p>
              </div>
            </div>

            <div className="mt-3 text-sm text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
              {previewCombinedText || (
                <span className="text-slate-500">
                  Your formatted LinkedIn commentary, article link, and hashtags will appear here.
                </span>
              )}
            </div>

            {mediaUrls.length > 0 ? (
              <div
                className={`mt-3 grid gap-1 rounded-lg overflow-hidden ${
                  mediaUrls.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                }`}
              >
                {mediaUrls.slice(0, 4).map((url, idx) => (
                  <img
                    key={`prev-${idx}`}
                    src={url}
                    alt={`Preview attachment ${idx + 1}`}
                    className="w-full h-44 object-cover bg-slate-900"
                  />
                ))}
              </div>
            ) : articleUrl ? (
              <div className="mt-3 rounded-lg overflow-hidden border border-white/10 bg-[#111827]">
                {articleImageUrl && (
                  <img
                    src={articleImageUrl}
                    alt={articleTitle || 'Article preview'}
                    referrerPolicy="no-referrer"
                    className="w-full h-40 object-cover"
                  />
                )}
                <div className="p-3">
                  <p className="text-xs font-semibold text-white line-clamp-2">
                    {articleTitle || 'News+ Article'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400 truncate">{articleUrl}</p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </aside>
    </div>
  );
}
