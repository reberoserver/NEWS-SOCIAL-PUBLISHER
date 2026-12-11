import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, Pause, Play, RotateCcw, XCircle } from 'lucide-react';
import { ALL_SOCIAL_PLATFORMS, getPlatformSpec, isValidSocialPlatform } from '../../shared/platforms';
import type { PostRecord, SocialPlatform, WorkspaceUser } from '../../shared/types';
import { apiFetch } from '../lib/api';
import {
  formatKigaliDateTime,
  getKigaliDateAndTimeParts,
  getMonthGridDays,
  getWeekDaysFromDate,
  kigaliLocalToUtcIso,
} from '../utils/timezone';
import { PlatformBadge } from './PlatformBadge';
import { PostStatusText } from './StatusText';

interface CalendarViewProps {
  user: WorkspaceUser;
  posts: PostRecord[];
  onRefreshAll: () => Promise<void>;
  onOpenInStudio: (postId: string) => void;
}

type CalendarMode = 'month' | 'week' | 'day';

export function CalendarView({ user, posts, onRefreshAll, onOpenInStudio }: CalendarViewProps) {
  const canSchedule = user.role === 'admin' || user.role === 'editor';
  const isAdmin = user.role === 'admin';

  const todayKigali = getKigaliDateAndTimeParts(new Date()).date;
  const [mode, setMode] = useState<CalendarMode>('month');
  const [platformFilter, setPlatformFilter] = useState<'all' | SocialPlatform>('all');
  const [focusDate, setFocusDate] = useState(todayKigali);

  const [selectedPost, setSelectedPost] = useState<PostRecord | null>(null);
  const [schedPostId, setSchedPostId] = useState('');
  const [schedDate, setSchedDate] = useState(todayKigali);
  const [schedTime, setSchedTime] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const calendarPosts = useMemo(
    () =>
      posts.filter(
        (p) =>
          (p.status === 'scheduled' || p.status === 'published' || p.status === 'failed') &&
          (platformFilter === 'all' || p.platform === platformFilter),
      ),
    [posts, platformFilter],
  );

  const schedulablePosts = useMemo(
    () => posts.filter((p) => p.status === 'approved' || p.status === 'draft' || p.status === 'failed'),
    [posts],
  );

  const postsByKigaliDay = useMemo(() => {
    const map = new Map<string, PostRecord[]>();
    for (const p of calendarPosts) {
      const ts = p.scheduledAt || p.publishedAt || p.updatedAt;
      if (!ts) continue;
      const day = getKigaliDateAndTimeParts(ts).date;
      const list = map.get(day) ?? [];
      list.push(p);
      map.set(day, list);
    }
    return map;
  }, [calendarPosts]);

  const [focusYear, focusMonth] = focusDate.split('-').map(Number);
  const monthGridDays = useMemo(
    () => getMonthGridDays(focusYear, (focusMonth || 1) - 1),
    [focusYear, focusMonth],
  );
  const weekDays = useMemo(() => getWeekDaysFromDate(focusDate), [focusDate]);

  const stepCalendar = (direction: -1 | 1) => {
    const base = new Date(`${focusDate}T12:00:00Z`);
    if (mode === 'month') {
      base.setUTCMonth(base.getUTCMonth() + direction);
    } else if (mode === 'week') {
      base.setUTCDate(base.getUTCDate() + 7 * direction);
    } else {
      base.setUTCDate(base.getUTCDate() + direction);
    }
    setFocusDate(base.toISOString().slice(0, 10));
  };

  const handleAssignSchedule = async () => {
    if (!schedPostId) {
      setFeedback({ type: 'error', message: 'Select an approved post to schedule.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const iso = kigaliLocalToUtcIso(schedDate, schedTime);
      await apiFetch(`/api/posts/${schedPostId}/schedule`, {
        method: 'POST',
        body: JSON.stringify({ scheduledAt: iso }),
      });
      await onRefreshAll();
      setFeedback({ type: 'success', message: `Scheduled for ${formatKigaliDateTime(iso)}.` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Schedule failed' });
    } finally {
      setBusy(false);
    }
  };

  const handlePostAction = async (
    post: PostRecord,
    action: 'publish' | 'cancel' | 'reschedule' | 'pause' | 'resume',
  ) => {
    setBusy(true);
    setFeedback(null);
    const platformLabel = getPlatformSpec(
      isValidSocialPlatform(post.platform) ? post.platform : 'linkedin',
    ).label;
    try {
      if (action === 'publish') {
        const res = await apiFetch<{ platformPostId?: string }>(`/api/posts/${post.id}/publish`, {
          method: 'POST',
        });
        setFeedback({
          type: 'success',
          message: `Published to ${platformLabel} (${res.platformPostId}).`,
        });
      } else if (action === 'cancel') {
        await apiFetch(`/api/posts/${post.id}/cancel`, { method: 'POST' });
        setFeedback({ type: 'success', message: 'Scheduled post cancelled.' });
      } else if (action === 'pause') {
        await apiFetch(`/api/posts/${post.id}/pause`, { method: 'POST' });
        setFeedback({ type: 'success', message: 'Scheduled post paused.' });
      } else if (action === 'resume') {
        await apiFetch(`/api/posts/${post.id}/resume`, { method: 'POST' });
        setFeedback({ type: 'success', message: 'Scheduled post resumed.' });
      } else if (action === 'reschedule') {
        const iso = kigaliLocalToUtcIso(schedDate, schedTime);
        await apiFetch(`/api/posts/${post.id}/schedule`, {
          method: 'POST',
          body: JSON.stringify({ scheduledAt: iso }),
        });
        setFeedback({ type: 'success', message: `Rescheduled to ${formatKigaliDateTime(iso)}.` });
      }
      await onRefreshAll();
      setSelectedPost(null);
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Action failed' });
    } finally {
      setBusy(false);
    }
  };

  const openInspector = (post: PostRecord) => {
    setSelectedPost(post);
    const parts = getKigaliDateAndTimeParts(post.scheduledAt || new Date().toISOString());
    setSchedDate(parts.date);
    setSchedTime(parts.time);
  };

  const monthLabel = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${focusDate}T12:00:00Z`));

  return (
    <div className="space-y-6">
      {/* Calendar Toolbar */}
      <div className="bg-[#111827] border border-white/10 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous period"
              onClick={() => stepCalendar(-1)}
              className="p-2 text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setFocusDate(todayKigali)}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
            >
              Today
            </button>
            <button
              type="button"
              aria-label="Next period"
              onClick={() => stepCalendar(1)}
              className="p-2 text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              {mode === 'day' ? focusDate : monthLabel}
            </h2>
            <p className="text-xs text-slate-400">Timezone: Africa/Kigali (CAT · UTC+02:00)</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Platform Filter */}
          <div className="flex items-center gap-1 p-1 bg-[#090d16] border border-white/10 rounded-lg">
            <button
              type="button"
              onClick={() => setPlatformFilter('all')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                platformFilter === 'all' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              All
            </button>
            {ALL_SOCIAL_PLATFORMS.map((p) => {
              const spec = getPlatformSpec(p);
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlatformFilter(p)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    platformFilter === p ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {spec.shortLabel}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#090d16] border border-white/10 rounded-lg self-start">
            {(['month', 'week', 'day'] as const).map((viewMode) => (
              <button
                key={viewMode}
                type="button"
                onClick={() => setMode(viewMode)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                  mode === viewMode
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {viewMode}
              </button>
            ))}
          </div>
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`text-xs px-4 py-3 rounded-lg border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
              : 'bg-red-950/40 border-red-500/30 text-red-300'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Quick Schedule Bar */}
      {canSchedule && (
        <div className="bg-[#111827] border border-white/10 rounded-xl p-4 flex flex-col md:flex-row md:items-end gap-3">
          <div className="flex-1">
            <label htmlFor="cal-post-select" className="block text-xs font-medium text-slate-300 mb-1">
              Schedule Approved Post
            </label>
            <select
              id="cal-post-select"
              value={schedPostId}
              onChange={(e) => setSchedPostId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white"
            >
              <option value="">Select post to schedule...</option>
              {schedulablePosts.map((p) => (
                <option key={p.id} value={p.id}>
                  [{getPlatformSpec(p.platform).shortLabel} · {p.status}] {(p.title || p.content).slice(0, 60)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="cal-date" className="block text-xs font-medium text-slate-300 mb-1">
              Kigali Date
            </label>
            <input
              id="cal-date"
              type="date"
              value={schedDate}
              onChange={(e) => setSchedDate(e.target.value)}
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white font-mono"
            />
          </div>
          <div>
            <label htmlFor="cal-time" className="block text-xs font-medium text-slate-300 mb-1">
              Time (CAT)
            </label>
            <input
              id="cal-time"
              type="time"
              value={schedTime}
              onChange={(e) => setSchedTime(e.target.value)}
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white font-mono"
            />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleAssignSchedule}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
          >
            Schedule Slot
          </button>
        </div>
      )}

      {/* Month View */}
      {mode === 'month' && (
        <div className="bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
          <div className="grid grid-cols-7 border-b border-white/10 bg-[#090d16]">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d} className="px-3 py-2.5 text-xs font-medium text-slate-400 text-center">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-white/10">
            {monthGridDays.map((day) => {
              const items = postsByKigaliDay.get(day) ?? [];
              const inCurrentMonth = Number(day.slice(5, 7)) === focusMonth;
              const isToday = day === todayKigali;
              return (
                <div
                  key={day}
                  className={`min-h-[116px] p-2 ${
                    inCurrentMonth ? 'bg-[#111827]' : 'bg-[#090d16]/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFocusDate(day);
                      setSchedDate(day);
                      setMode('day');
                    }}
                    className={`text-xs font-mono tabular-nums px-1.5 py-0.5 rounded cursor-pointer ${
                      isToday
                        ? 'bg-blue-600 text-white font-semibold'
                        : inCurrentMonth
                          ? 'text-slate-300 hover:bg-white/10'
                          : 'text-slate-600'
                    }`}
                  >
                    {Number(day.slice(8, 10))}
                  </button>
                  <div className="mt-1.5 space-y-1">
                    {items.slice(0, 3).map((post) => (
                      <button
                        key={post.id}
                        type="button"
                        onClick={() => openInspector(post)}
                        className="w-full text-left px-2 py-1 rounded bg-[#161f30] hover:bg-[#1e293b] border border-white/10 text-[11px] text-slate-200 truncate cursor-pointer"
                      >
                        <span className="font-mono text-blue-300 mr-1">
                          [{getPlatformSpec(post.platform).shortLabel}]
                        </span>
                        <span className="font-mono text-slate-400 mr-1">
                          {getKigaliDateAndTimeParts(post.scheduledAt || post.publishedAt || post.updatedAt).time}
                        </span>
                        {post.title || post.content}
                      </button>
                    ))}
                    {items.length > 3 && (
                      <p className="text-[10px] text-slate-400 px-1">+{items.length - 3} more</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Week View */}
      {mode === 'week' && (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-3">
          {weekDays.map((day) => {
            const items = postsByKigaliDay.get(day) ?? [];
            const isToday = day === todayKigali;
            return (
              <div
                key={day}
                className={`bg-[#111827] border rounded-xl p-3 min-h-[260px] ${
                  isToday ? 'border-blue-500/50' : 'border-white/10'
                }`}
              >
                <div className="pb-2 border-b border-white/10 flex items-center justify-between">
                  <span className="text-xs font-mono text-slate-200 tabular-nums">{day}</span>
                  {isToday && <span className="text-[11px] text-blue-400 font-medium">Today</span>}
                </div>
                <div className="mt-3 space-y-2">
                  {items.length === 0 ? (
                    <p className="text-[11px] text-slate-500">No posts</p>
                  ) : (
                    items.map((post) => (
                      <button
                        key={post.id}
                        type="button"
                        onClick={() => openInspector(post)}
                        className="w-full text-left p-2.5 rounded-lg bg-[#090d16] hover:bg-white/5 border border-white/10 space-y-1.5 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <PlatformBadge platform={post.platform} compact />
                          <span className="text-[10px] font-mono text-slate-400">
                            {getKigaliDateAndTimeParts(post.scheduledAt || post.publishedAt || post.updatedAt).time}
                          </span>
                        </div>
                        <PostStatusText status={post.status} />
                        <p className="text-xs text-slate-200 line-clamp-2">
                          {post.title || post.content}
                        </p>
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Day View */}
      {mode === 'day' && (
        <div className="bg-[#111827] border border-white/10 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-white/10">
            <h3 className="text-sm font-semibold text-white font-mono">
              Kigali Schedule for {focusDate}
            </h3>
            <span className="text-xs text-slate-400">
              {(postsByKigaliDay.get(focusDate) ?? []).length} post(s)
            </span>
          </div>
          {(postsByKigaliDay.get(focusDate) ?? []).length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              No scheduled or published posts on {focusDate} (Africa/Kigali).
            </p>
          ) : (
            <div className="divide-y divide-white/10">
              {(postsByKigaliDay.get(focusDate) ?? []).map((post) => (
                <div key={post.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <PlatformBadge platform={post.platform} />
                      <PostStatusText status={post.status} />
                      <span className="text-xs font-mono text-slate-400 tabular-nums">
                        {formatKigaliDateTime(post.scheduledAt || post.publishedAt)}
                      </span>
                    </div>
                    <p className="text-sm text-white line-clamp-2">{post.title || post.content}</p>
                    {post.errorMessage && (
                      <p className="text-xs text-red-400">Error: {post.errorMessage}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openInspector(post)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
                    >
                      Manage
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenInStudio(post.id)}
                      className="px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 rounded-md cursor-pointer"
                    >
                      Edit in Studio
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Selected Post Action Drawer */}
      {selectedPost && (
        <div className="bg-[#111827] border border-blue-500/40 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <PlatformBadge platform={selectedPost.platform} />
                <PostStatusText status={selectedPost.status} />
                {selectedPost.isPaused && (
                  <span className="text-xs font-medium text-amber-300">Paused</span>
                )}
                <span className="text-xs font-mono text-slate-400">
                  {formatKigaliDateTime(selectedPost.scheduledAt || selectedPost.publishedAt)}
                </span>
              </div>
              {selectedPost.title && (
                <p className="mt-2 text-xs font-semibold text-blue-300">{selectedPost.title}</p>
              )}
              <p className="mt-1.5 text-sm text-white whitespace-pre-wrap">{selectedPost.content}</p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPost(null)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>

          {selectedPost.status !== 'published' && canSchedule && (
            <div className="pt-4 border-t border-white/10 flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="drawer-date" className="block text-[11px] text-slate-400 mb-1">
                    Reschedule Date
                  </label>
                  <input
                    id="drawer-date"
                    type="date"
                    value={schedDate}
                    onChange={(e) => setSchedDate(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-[#090d16] border border-white/10 rounded-md text-white font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="drawer-time" className="block text-[11px] text-slate-400 mb-1">
                    Time (CAT)
                  </label>
                  <input
                    id="drawer-time"
                    type="time"
                    value={schedTime}
                    onChange={(e) => setSchedTime(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-[#090d16] border border-white/10 rounded-md text-white font-mono"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handlePostAction(selectedPost, 'reschedule')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-md cursor-pointer"
                >
                  <Clock className="w-3.5 h-3.5" />
                  Save Time
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onOpenInStudio(selectedPost.id)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
                >
                  Edit in Studio
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handlePostAction(selectedPost, selectedPost.isPaused ? 'resume' : 'pause')
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-md cursor-pointer"
                >
                  {selectedPost.isPaused ? (
                    <>
                      <Play className="w-3.5 h-3.5" /> Resume
                    </>
                  ) : (
                    <>
                      <Pause className="w-3.5 h-3.5" /> Pause
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handlePostAction(selectedPost, 'cancel')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 rounded-md cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Cancel Schedule
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePostAction(selectedPost, 'publish')}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md cursor-pointer"
                  >
                    {selectedPost.status === 'failed' ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" /> Retry Publish
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" /> Publish Now
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
