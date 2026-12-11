import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  ExternalLink,
  Film,
  ImagePlus,
  Link2,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { ALL_SOCIAL_PLATFORMS, getPlatformSpec, isValidSocialPlatform } from '../../shared/platforms';
import type {
  AppSettingsMap,
  PlatformPostConfig,
  PostMediaItem,
  PostRecord,
  SocialAccountSummary,
  SocialPlatform,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { formatKigaliDateTime, getKigaliDateAndTimeParts, kigaliLocalToUtcIso } from '../utils/timezone';
import { PlatformBadge, PlatformIcon } from './PlatformBadge';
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

  const [queueFilter, setQueueFilter] = useState<'all' | SocialPlatform>('all');
  const selectedPost = useMemo(
    () => posts.find((p) => p.id === selectedPostId) ?? null,
    [posts, selectedPostId],
  );

  const [platform, setPlatform] = useState<SocialPlatform>('linkedin');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [hashtagInput, setHashtagInput] = useState('');
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [mediaItems, setMediaItems] = useState<PostMediaItem[]>([]);
  const [articleUrl, setArticleUrl] = useState('');
  const [articleTitle, setArticleTitle] = useState('');
  const [articleImageUrl, setArticleImageUrl] = useState('');
  const [accountId, setAccountId] = useState<string>('');
  const [platformConfig, setPlatformConfig] = useState<PlatformPostConfig>({});
  const [aiGenerated, setAiGenerated] = useState(false);

  const [aiTopic, setAiTopic] = useState('');
  const [aiTone, setAiTone] = useState('Executive & Analytical');
  const [aiMultiPlatforms, setAiMultiPlatforms] = useState<SocialPlatform[]>([]);
  const [showAiBrief, setShowAiBrief] = useState(false);

  const [scheduleDate, setScheduleDate] = useState(
    () => getKigaliDateAndTimeParts(new Date(Date.now() + 3600_000)).date,
  );
  const [scheduleTime, setScheduleTime] = useState(
    () => getKigaliDateAndTimeParts(new Date(Date.now() + 3600_000)).time,
  );
  const [showScheduleBox, setShowScheduleBox] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    url?: string;
  } | null>(null);

  const platformAccounts = useMemo(
    () => accounts.filter((a) => a.platform === platform),
    [accounts, platform],
  );
  const defaultConnectedForPlatform = useMemo(
    () => platformAccounts.find((a) => a.status === 'connected') ?? null,
    [platformAccounts],
  );

  const [platformAudit, setPlatformAudit] = useState<
    Partial<Record<SocialPlatform, { publicPublishingAllowed: boolean; auditStatusNote: string }>>
  >({});

  useEffect(() => {
    apiFetch<{
      platforms: Array<{
        spec: { id: SocialPlatform };
        publicPublishingAllowed?: boolean;
        auditStatusNote?: string;
      }>;
    }>('/api/platforms')
      .then((res) => {
        const map: Partial<
          Record<SocialPlatform, { publicPublishingAllowed: boolean; auditStatusNote: string }>
        > = {};
        for (const item of res.platforms || []) {
          map[item.spec.id] = {
            publicPublishingAllowed: item.publicPublishingAllowed !== false,
            auditStatusNote: item.auditStatusNote || '',
          };
        }
        setPlatformAudit(map);
      })
      .catch(() => {});
  }, []);

  const youtubePublicAllowed = platformAudit.youtube?.publicPublishingAllowed ?? false;
  const tiktokPublicAllowed = platformAudit.tiktok?.publicPublishingAllowed ?? false;

  const lastPostIdRef = useRef<string | null>(null);

  useEffect(() => {
    const nextId = selectedPost?.id ?? null;
    const postSwitched = nextId !== lastPostIdRef.current;
    lastPostIdRef.current = nextId;

    if (selectedPost) {
      const nextPlatform = isValidSocialPlatform(selectedPost.platform)
        ? selectedPost.platform
        : 'linkedin';
      setPlatform(nextPlatform);
      setTitle(selectedPost.title);
      setContent(selectedPost.content);
      setHashtags(selectedPost.hashtags);
      const normalizedMedia: PostMediaItem[] =
        selectedPost.mediaItems && selectedPost.mediaItems.length > 0
          ? selectedPost.mediaItems
          : selectedPost.mediaUrls.map((url) => ({
              url,
              kind: /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? 'video' : 'image',
            }));
      setMediaItems(normalizedMedia);
      setArticleUrl(selectedPost.articleUrl);
      setArticleTitle(selectedPost.articleTitle);
      setArticleImageUrl(selectedPost.articleImageUrl);
      setPlatformConfig(selectedPost.platformConfig ?? {});
      const matchingConnected = accounts.find(
        (a) => a.platform === nextPlatform && a.status === 'connected',
      );
      setAccountId(selectedPost.accountId || matchingConnected?.id || '');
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
      setMediaItems([]);
      setArticleUrl('');
      setArticleTitle('');
      setArticleImageUrl('');
      setPlatformConfig({});
      const matchingConnected = accounts.find(
        (a) => a.platform === platform && a.status === 'connected',
      );
      setAccountId(matchingConnected?.id || '');
      setAiGenerated(false);
    }
  }, [selectedPost, accounts]);

  const handlePlatformChange = (nextPlatform: SocialPlatform) => {
    setPlatform(nextPlatform);
    const matching = accounts.find((a) => a.platform === nextPlatform && a.status === 'connected');
    setAccountId(matching?.id || '');
  };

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

  const handleMediaUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setBusy('Uploading media...');
    setFeedback(null);
    try {
      const uploaded: PostMediaItem[] = [];
      for (const file of Array.from(files).slice(0, 10)) {
        const item = await uploadMediaFile(file);
        uploaded.push(item);
      }
      setMediaItems((prev) => [...prev, ...uploaded].slice(0, 20));
      const videoCount = uploaded.filter((u) => u.kind === 'video').length;
      const imgCount = uploaded.length - videoCount;
      setFeedback({
        type: 'success',
        message: `Attached ${imgCount > 0 ? `${imgCount} image(s)` : ''}${imgCount > 0 && videoCount > 0 ? ' & ' : ''}${videoCount > 0 ? `${videoCount} video(s)` : ''}.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setBusy(null);
      e.target.value = '';
    }
  };

  const savePost = async (submitForApproval = false): Promise<PostRecord | null> => {
    if (!content.trim()) {
      setFeedback({ type: 'error', message: 'Post content / caption cannot be empty.' });
      return null;
    }
    setBusy(submitForApproval ? 'Submitting...' : 'Saving...');
    setFeedback(null);
    const mediaUrls = mediaItems.map((m) => m.url);
    try {
      let saved: PostRecord;
      if (selectedPost) {
        const res = await apiFetch<{ post: PostRecord }>(`/api/posts/${selectedPost.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            platform,
            title,
            content,
            hashtags,
            mediaUrls,
            mediaItems,
            platformConfig,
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
            platform,
            title,
            content,
            hashtags,
            mediaUrls,
            mediaItems,
            platformConfig,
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
    setBusy('Generating with Gemini...');
    setFeedback(null);
    try {
      if (aiMultiPlatforms.length > 0 && !selectedPost) {
        const targets = Array.from(new Set<SocialPlatform>([platform, ...aiMultiPlatforms]));
        const res = await apiFetch<{
          drafts: Record<string, { title: string; content: string; hashtags: string[] }>;
        }>('/api/ai/generate-multi', {
          method: 'POST',
          body: JSON.stringify({
            topic: aiTopic,
            platforms: targets,
            tone: aiTone,
            includeUrl: articleUrl || undefined,
          }),
        });

        const groupId = crypto.randomUUID();
        let primaryPostId: string | null = null;
        for (const targetPlatform of targets) {
          const d = res.drafts[targetPlatform];
          if (!d) continue;
          const acc = accounts.find((a) => a.platform === targetPlatform && a.status === 'connected');
          const created = await apiFetch<{ post: PostRecord }>('/api/posts', {
            method: 'POST',
            body: JSON.stringify({
              platform: targetPlatform,
              title: d.title,
              content: d.content,
              hashtags: d.hashtags,
              mediaUrls: mediaItems.map((m) => m.url),
              mediaItems,
              platformConfig:
                targetPlatform === 'youtube'
                  ? { youtubeTitle: d.title.slice(0, 100), youtubePrivacyStatus: 'private' }
                  : targetPlatform === 'tiktok'
                    ? { tiktokPrivacyLevel: 'SELF_ONLY' }
                    : {},
              articleUrl,
              accountId: acc?.id || null,
              distributionGroupId: groupId,
              aiGenerated: true,
            }),
          });
          if (targetPlatform === platform) primaryPostId = created.post.id;
        }
        await onRefreshAll();
        if (primaryPostId) onSelectPost(primaryPostId);
        setShowAiBrief(false);
        setAiMultiPlatforms([]);
        setFeedback({
          type: 'success',
          message: `Created ${targets.length} platform-tailored AI drafts (${targets.map((p) => getPlatformSpec(p).shortLabel).join(', ')}).`,
        });
      } else {
        const res = await apiFetch<{ title?: string; content: string; hashtags: string[] }>(
          '/api/ai/generate',
          {
            method: 'POST',
            body: JSON.stringify({
              topic: aiTopic,
              platform,
              tone: aiTone,
              includeUrl: articleUrl || undefined,
            }),
          },
        );
        if (res.title && !title) setTitle(res.title);
        if (platform === 'youtube' && res.title) {
          setPlatformConfig((prev) => ({ ...prev, youtubeTitle: res.title!.slice(0, 100) }));
        }
        setContent(res.content);
        setHashtags(res.hashtags);
        setAiGenerated(true);
        setShowAiBrief(false);
        setFeedback({
          type: 'success',
          message: `AI draft generated for ${getPlatformSpec(platform).label}. Review carefully before publishing.`,
        });
      }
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
        body: JSON.stringify({ content, mode, platform, tone: aiTone }),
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
    const spec = getPlatformSpec(platform);
    setBusy(`Publishing to ${spec.label}...`);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        platformPostId?: string;
        platformUrl?: string;
        error?: string;
      }>(`/api/posts/${saved.id}/publish`, { method: 'POST' });
      await onRefreshAll();
      setFeedback({
        type: 'success',
        message: `Published to ${spec.label}! Post ID: ${res.platformPostId}`,
        url: res.platformUrl,
      });
    } catch (err) {
      await onRefreshAll();
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : `${spec.label} publication failed`,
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

  const spec = getPlatformSpec(platform);

  const filteredQueuePosts = useMemo(
    () =>
      queueFilter === 'all' ? posts : posts.filter((p) => p.platform === queueFilter),
    [posts, queueFilter],
  );

  const selectedAccount =
    accounts.find((a) => a.id === accountId) || defaultConnectedForPlatform;
  const previewAuthor = selectedAccount?.displayName || `News+ ${spec.label}`;
  const previewAvatar = selectedAccount?.avatarUrl || '';
  const previewInitials =
    previewAuthor
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase())
      .join('') || spec.shortLabel;

  const previewCombinedText = useMemo(() => {
    const parts = [content.trim()];
    if (
      (platform === 'linkedin' || platform === 'facebook' || platform === 'youtube') &&
      articleUrl.trim() &&
      !content.includes(articleUrl.trim())
    ) {
      parts.push(`Full story on News+: ${articleUrl.trim()}`);
    } else if (
      platform === 'instagram' &&
      articleUrl.trim() &&
      !content.toLowerCase().includes('newsplus.ink')
    ) {
      parts.push('Full coverage on News+ (newsplus.ink)');
    }
    if (hashtags.length > 0) {
      const missing = hashtags.filter((t) => !content.toLowerCase().includes(t.toLowerCase()));
      if (missing.length > 0) parts.push(missing.join(' '));
    }
    return parts.filter(Boolean).join('\n\n');
  }, [content, articleUrl, hashtags, platform]);

  const platformRequirementWarning = useMemo(() => {
    const images = mediaItems.filter((m) => m.kind === 'image');
    const videos = mediaItems.filter((m) => m.kind === 'video');
    if (platform === 'instagram') {
      if (images.length === 0 && videos.length === 0) {
        return 'Instagram Graph API requires at least 1 JPEG image or Reels video (text-only posts are not permitted).';
      }
      const nonJpeg = images.find((img) => {
        const mime = (img.mimeType || '').toLowerCase();
        if (mime && mime !== 'image/jpeg' && mime !== 'image/jpg') return true;
        return !mime && /\.(png|gif|webp|bmp|svg)(?:$|\?)/i.test(img.url);
      });
      if (nonJpeg) {
        return 'Instagram Graph API only accepts JPEG (.jpg/.jpeg) images. Convert PNG/WebP images to JPEG or upload a Reels video.';
      }
    }
    if (platform === 'youtube') {
      if (videos.length === 0) {
        return 'YouTube Data API v3 requires a video upload (MP4, MOV, or WebM).';
      }
      if (!(platformConfig.youtubeTitle || title).trim()) {
        return 'YouTube requires a Video Title (max 100 characters).';
      }
      if (!youtubePublicAllowed && (platformConfig.youtubePrivacyStatus || 'private') !== 'private') {
        return 'YouTube app is unaudited (YOUTUBE_APP_AUDITED=false): switch Visibility to Private to publish.';
      }
    }
    if (platform === 'tiktok') {
      if (videos.length === 0 && images.length === 0) {
        return 'TikTok Content Posting API v2 requires a video upload or photo carousel images.';
      }
      if (
        !tiktokPublicAllowed &&
        (platformConfig.tiktokPostMode || 'DIRECT_POST') === 'DIRECT_POST' &&
        (platformConfig.tiktokPrivacyLevel || 'SELF_ONLY') !== 'SELF_ONLY'
      ) {
        return 'TikTok app is unaudited (TIKTOK_APP_AUDITED=false): switch Privacy to Only Me (SELF_ONLY) or use Draft Inbox.';
      }
    }
    if (previewCombinedText.length > spec.maxCaptionLength) {
      return `Caption exceeds ${spec.label} limit (${previewCombinedText.length} / ${spec.maxCaptionLength} chars).`;
    }
    return null;
  }, [
    platform,
    mediaItems,
    platformConfig.youtubeTitle,
    platformConfig.youtubePrivacyStatus,
    platformConfig.tiktokPrivacyLevel,
    platformConfig.tiktokPostMode,
    youtubePublicAllowed,
    tiktokPublicAllowed,
    title,
    previewCombinedText.length,
    spec,
  ]);

  const mustApproveBeforePublish =
    Boolean(settings?.require_approval_for_all ?? true) ||
    (aiGenerated && Boolean(settings?.require_approval_for_ai ?? true));
  const isApproved = Boolean(selectedPost?.approvedBy && selectedPost?.approvedAt);
  const isLockedPublished =
    selectedPost?.status === 'published' || selectedPost?.status === 'publishing';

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

        <div className="mt-3 flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setQueueFilter('all')}
            className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer ${
              queueFilter === 'all'
                ? 'bg-blue-600 text-white'
                : 'bg-[#090d16] text-slate-400 hover:text-white'
            }`}
          >
            All ({posts.length})
          </button>
          {ALL_SOCIAL_PLATFORMS.map((p) => {
            const pSpec = getPlatformSpec(p);
            const cnt = posts.filter((item) => item.platform === p).length;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setQueueFilter(p)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer ${
                  queueFilter === p
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#090d16] text-slate-400 hover:text-white'
                }`}
              >
                {pSpec.shortLabel} {cnt > 0 ? `(${cnt})` : ''}
              </button>
            );
          })}
        </div>

        <div className="mt-3 space-y-1 max-h-[540px] overflow-y-auto pr-1">
          {filteredQueuePosts.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No drafts match this filter.
            </p>
          ) : (
            filteredQueuePosts.map((post) => {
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
                    <PlatformBadge platform={post.platform} compact />
                    <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {post.scheduledAt
                        ? getKigaliDateAndTimeParts(post.scheduledAt).date
                        : post.createdAt.slice(0, 10)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <PostStatusText status={post.status} />
                    {post.mediaUrls.length > 0 && (
                      <span className="text-[10px] font-mono text-slate-400">
                        {post.mediaUrls.length} media
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-200 line-clamp-2">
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
              {selectedPost ? `Edit ${spec.label} Post` : `Compose New ${spec.label} Post`}
            </h2>
            {selectedPost && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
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

        {/* Platform Selector */}
        <div className="space-y-2">
          <span className="block text-xs font-medium text-slate-300">Target Social Platform</span>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {ALL_SOCIAL_PLATFORMS.map((p) => {
              const pSpec = getPlatformSpec(p);
              const active = platform === p;
              return (
                <button
                  key={p}
                  type="button"
                  disabled={!canEdit || isLockedPublished}
                  onClick={() => handlePlatformChange(p)}
                  className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                    active
                      ? 'bg-[#161f30] border-blue-500 text-white'
                      : 'bg-[#090d16] border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  <PlatformIcon platform={p} className="w-3.5 h-3.5" />
                  <span className="truncate">{pSpec.shortLabel}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-400">
            <span className="text-slate-200 font-medium">{spec.label}</span> · {spec.officialApiName} · Max {spec.maxCaptionLength.toLocaleString()} chars
          </p>
        </div>

        {feedback && (
          <div
            role="alert"
            className={`text-xs px-3.5 py-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                : 'bg-red-950/40 border-red-500/30 text-red-300'
            }`}
          >
            <span>{feedback.message}</span>
            {feedback.url && (
              <a
                href={feedback.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-blue-300 hover:underline font-medium"
              >
                View Live Post <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

        {selectedPost?.status === 'failed' && selectedPost.errorMessage && (
          <div className="text-xs px-3.5 py-2.5 rounded-lg border bg-red-950/30 border-red-500/25 text-red-300">
            Last error: {selectedPost.errorMessage}
          </div>
        )}

        {platformRequirementWarning && (
          <div className="text-xs px-3.5 py-2.5 rounded-lg border bg-amber-950/30 border-amber-500/25 text-amber-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{platformRequirementWarning}</span>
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
            {!selectedPost && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-slate-400">
                  Optionally cross-generate linked drafts for additional channels:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_SOCIAL_PLATFORMS.filter((p) => p !== platform).map((p) => {
                    const checked = aiMultiPlatforms.includes(p);
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() =>
                          setAiMultiPlatforms((prev) =>
                            checked ? prev.filter((item) => item !== p) : [...prev, p],
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md border cursor-pointer ${
                          checked
                            ? 'bg-blue-600/20 border-blue-500/50 text-white'
                            : 'bg-[#111827] border-white/10 text-slate-400'
                        }`}
                      >
                        <PlatformIcon platform={p} className="w-3 h-3" />
                        {getPlatformSpec(p).shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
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
                {aiMultiPlatforms.length > 0 && !selectedPost
                  ? `Generate ${aiMultiPlatforms.length + 1} Platform Drafts`
                  : `Generate for ${spec.label}`}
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
              Target {spec.label} Account
            </label>
            <select
              id="post-account"
              disabled={!canEdit || isLockedPublished}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white focus:outline-none focus:border-blue-500 disabled:opacity-60"
            >
              <option value="">
                {defaultConnectedForPlatform
                  ? `${defaultConnectedForPlatform.displayName} (Default)`
                  : `Connect ${spec.label} in Accounts & Setup`}
              </option>
              {platformAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.displayName} ({acc.accountType} · {acc.status})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Platform-Specific Controls */}
        {platform === 'youtube' && (
          <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="yt-title" className="block text-xs font-medium text-slate-300 mb-1">
                  YouTube Video Title (Required · max 100 chars)
                </label>
                <input
                  id="yt-title"
                  type="text"
                  maxLength={100}
                  disabled={!canEdit || isLockedPublished}
                  value={platformConfig.youtubeTitle ?? title}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({ ...prev, youtubeTitle: e.target.value }))
                  }
                  placeholder="Compelling YouTube headline..."
                  className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
                />
              </div>
              <div>
                <label htmlFor="yt-privacy" className="block text-xs font-medium text-slate-300 mb-1">
                  Visibility
                </label>
                <select
                  id="yt-privacy"
                  disabled={!canEdit || isLockedPublished}
                  value={platformConfig.youtubePrivacyStatus ?? 'private'}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({
                      ...prev,
                      youtubePrivacyStatus: e.target.value as 'public' | 'unlisted' | 'private',
                    }))
                  }
                  className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
                >
                  <option value="private">Private (Default)</option>
                  <option value="unlisted" disabled={!youtubePublicAllowed}>
                    Unlisted {!youtubePublicAllowed ? '(Audit Required)' : ''}
                  </option>
                  <option value="public" disabled={!youtubePublicAllowed}>
                    Public {!youtubePublicAllowed ? '(Audit Required)' : ''}
                  </option>
                </select>
              </div>
            </div>
            {!youtubePublicAllowed && (
              <p className="text-[11px] text-amber-300">
                Unaudited YouTube project: Public and Unlisted visibility require YouTube API compliance audit approval (YOUTUBE_APP_AUDITED=true).
              </p>
            )}
          </div>
        )}

        {platform === 'tiktok' && (
          <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="tt-privacy" className="block text-xs font-medium text-slate-300 mb-1">
                  TikTok Privacy Level
                </label>
                <select
                  id="tt-privacy"
                  disabled={!canEdit || isLockedPublished}
                  value={platformConfig.tiktokPrivacyLevel ?? 'SELF_ONLY'}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({
                      ...prev,
                      tiktokPrivacyLevel: e.target.value as PlatformPostConfig['tiktokPrivacyLevel'],
                    }))
                  }
                  className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
                >
                  <option value="SELF_ONLY">Only Me (Private / Unaudited)</option>
                  <option value="MUTUAL_FOLLOW_FRIENDS" disabled={!tiktokPublicAllowed}>
                    Friends {!tiktokPublicAllowed ? '(Audit Required)' : ''}
                  </option>
                  <option value="FOLLOWER_OF_CREATOR" disabled={!tiktokPublicAllowed}>
                    Followers {!tiktokPublicAllowed ? '(Audit Required)' : ''}
                  </option>
                  <option value="PUBLIC_TO_EVERYONE" disabled={!tiktokPublicAllowed}>
                    Everyone (Public) {!tiktokPublicAllowed ? '(Audit Required)' : ''}
                  </option>
                </select>
              </div>
              <div>
                <label htmlFor="tt-mode" className="block text-xs font-medium text-slate-300 mb-1">
                  Posting Mode
                </label>
                <select
                  id="tt-mode"
                  disabled={!canEdit || isLockedPublished}
                  value={platformConfig.tiktokPostMode ?? 'DIRECT_POST'}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({
                      ...prev,
                      tiktokPostMode: e.target.value as 'DIRECT_POST' | 'MEDIA_UPLOAD',
                    }))
                  }
                  className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
                >
                  <option value="DIRECT_POST">Direct Publish</option>
                  <option value="MEDIA_UPLOAD">Send to TikTok Draft Inbox</option>
                </select>
              </div>
            </div>
            <div className="flex flex-wrap gap-4 text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit || isLockedPublished}
                  checked={Boolean(platformConfig.tiktokDisableComment)}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({ ...prev, tiktokDisableComment: e.target.checked }))
                  }
                />
                Disable comments
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit || isLockedPublished}
                  checked={Boolean(platformConfig.tiktokDisableDuet)}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({ ...prev, tiktokDisableDuet: e.target.checked }))
                  }
                />
                Disable duet
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit || isLockedPublished}
                  checked={Boolean(platformConfig.tiktokDisableStitch)}
                  onChange={(e) =>
                    setPlatformConfig((prev) => ({ ...prev, tiktokDisableStitch: e.target.checked }))
                  }
                />
                Disable stitch
              </label>
            </div>
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="post-content" className="text-xs font-medium text-slate-300">
              {platform === 'youtube' ? 'YouTube Video Description' : `${spec.label} Caption / Commentary`}
            </label>
            <span
              className={`text-xs font-mono tabular-nums ${
                previewCombinedText.length > spec.maxCaptionLength ? 'text-red-400' : 'text-slate-400'
              }`}
            >
              {previewCombinedText.length.toLocaleString()} / {spec.maxCaptionLength.toLocaleString()}
            </span>
          </div>
          <textarea
            id="post-content"
            rows={7}
            disabled={!canEdit || isLockedPublished}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={`Write your ${spec.label} copy here...`}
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
            Hashtags (recommended {spec.recommendedHashtags}, max {spec.maxHashtags})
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

        {/* Article Link & Image/Video Uploads */}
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
              Images &amp; Video Upload (up to 250 MB)
            </span>
            <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 bg-[#090d16] hover:bg-white/5 border border-white/10 rounded-lg cursor-pointer w-full">
              {spec.mediaLimits.requiresVideo ? (
                <Film className="w-4 h-4 text-red-400 shrink-0" />
              ) : (
                <ImagePlus className="w-4 h-4 text-blue-400 shrink-0" />
              )}
              <span className="whitespace-nowrap truncate">
                {spec.mediaLimits.requiresVideo ? 'Upload Video (MP4/MOV/WebM)' : 'Upload Image or Video'}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm"
                multiple
                disabled={!canEdit || isLockedPublished}
                onChange={handleMediaUpload}
                className="sr-only"
              />
            </label>
          </div>
        </div>

        {mediaItems.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {mediaItems.map((item, idx) => (
              <div
                key={`${item.url}-${idx}`}
                className="relative group rounded-lg overflow-hidden border border-white/10 bg-[#090d16] aspect-video"
              >
                {item.kind === 'video' ? (
                  <video src={item.url} controls className="w-full h-full object-cover" />
                ) : (
                  <img
                    src={item.url}
                    alt={`Attachment ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                )}
                <span className="absolute bottom-1 left-1 px-1.5 py-0.5 text-[10px] font-mono bg-black/75 text-white rounded">
                  {item.kind === 'video' ? 'VIDEO' : 'IMG'}
                </span>
                {canEdit && !isLockedPublished && (
                  <button
                    type="button"
                    aria-label={`Remove media ${idx + 1}`}
                    onClick={() => setMediaItems(mediaItems.filter((_, i) => i !== idx))}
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
                  {busy?.startsWith('Publishing to ') ? 'Publishing...' : `Publish to ${spec.shortLabel}`}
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

      {/* Right: Real-Time Platform Preview */}
      <aside className="lg:col-span-4 space-y-4">
        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
            <h2 className="text-sm font-semibold text-white">{spec.label} Preview</h2>
            <PlatformBadge platform={platform} />
          </div>

          {mustApproveBeforePublish && !isApproved && (
            <div className="mt-4 p-3 rounded-lg bg-amber-950/30 border border-amber-500/25 text-xs text-amber-300">
              {aiGenerated
                ? 'Approval policy active: AI-generated content requires Admin approval before publishing or scheduling.'
                : 'Approval policy active: Admin approval is required before publication.'}
            </div>
          )}

          {/* Simulated Platform Card */}
          <div className="mt-4 bg-[#1b1f23] border border-white/10 rounded-lg p-4 text-slate-100 space-y-3">
            <div className="flex items-center gap-3">
              {previewAvatar ? (
                <img
                  src={previewAvatar}
                  alt={previewAuthor}
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-full object-cover"
                />
              ) : (
                <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-xs font-semibold text-white">
                  {previewInitials}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white truncate">{previewAuthor}</p>
                <p className="text-[11px] text-slate-400">
                  {spec.label} · News+ · Just now
                </p>
              </div>
            </div>

            {platform === 'youtube' && (
              <div className="space-y-1.5">
                {mediaItems.find((m) => m.kind === 'video') ? (
                  <video
                    src={mediaItems.find((m) => m.kind === 'video')!.url}
                    controls
                    className="w-full aspect-video rounded-md bg-black object-cover"
                  />
                ) : (
                  <div className="w-full aspect-video rounded-md bg-[#090d16] border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-500">
                    YouTube 16:9 video preview (upload MP4/MOV/WebM)
                  </div>
                )}
                <p className="text-sm font-semibold text-white">
                  {(platformConfig.youtubeTitle || title).trim() || 'Untitled YouTube Video'}
                </p>
              </div>
            )}

            {platform === 'tiktok' && (
              <div>
                {mediaItems.length > 0 ? (
                  mediaItems[0].kind === 'video' ? (
                    <video
                      src={mediaItems[0].url}
                      controls
                      className="w-full max-h-72 rounded-md bg-black object-contain"
                    />
                  ) : (
                    <img
                      src={mediaItems[0].url}
                      alt="TikTok preview"
                      className="w-full h-56 rounded-md object-cover bg-black"
                    />
                  )
                ) : (
                  <div className="w-full h-44 rounded-md bg-[#090d16] border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-500">
                    TikTok video or photo carousel required
                  </div>
                )}
              </div>
            )}

            {platform === 'instagram' && (
              <div>
                {mediaItems.length > 0 ? (
                  mediaItems[0].kind === 'video' ? (
                    <video
                      src={mediaItems[0].url}
                      controls
                      className="w-full max-h-72 rounded-md bg-black object-cover"
                    />
                  ) : (
                    <img
                      src={mediaItems[0].url}
                      alt="Instagram preview"
                      className="w-full h-52 rounded-md object-cover bg-slate-900"
                    />
                  )
                ) : (
                  <div className="w-full h-44 rounded-md bg-[#090d16] border border-dashed border-white/15 flex items-center justify-center text-xs text-slate-500">
                    Instagram requires an image or Reels video
                  </div>
                )}
              </div>
            )}

            <div className="text-sm text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
              {previewCombinedText || (
                <span className="text-slate-500">
                  Your formatted {spec.label} caption and hashtags will appear here.
                </span>
              )}
            </div>

            {(platform === 'linkedin' || platform === 'facebook') &&
              (mediaItems.length > 0 ? (
                <div
                  className={`grid gap-1.5 rounded-lg overflow-hidden ${
                    mediaItems.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                  }`}
                >
                  {mediaItems.slice(0, 4).map((item, idx) =>
                    item.kind === 'video' ? (
                      <video
                        key={`prev-${idx}`}
                        src={item.url}
                        controls
                        className="w-full h-44 object-cover bg-black"
                      />
                    ) : (
                      <img
                        key={`prev-${idx}`}
                        src={item.url}
                        alt={`Preview attachment ${idx + 1}`}
                        className="w-full h-44 object-cover bg-slate-900"
                      />
                    ),
                  )}
                </div>
              ) : articleUrl ? (
                <div className="rounded-lg overflow-hidden border border-white/10 bg-[#111827]">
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
              ) : null)}
          </div>
        </div>
      </aside>
    </div>
  );
}
