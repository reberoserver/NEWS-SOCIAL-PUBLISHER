import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ApprovedRssFeed,
  AutoApprovalMode,
  AutoPublishStatusResponse,
  AutoSlotStatus,
  EditorialCategory,
  EditorialWeights,
  SocialAccountSummary,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch } from '../lib/api';
import {
  DEFAULT_AUTO_SCHEDULE_TIMES,
  formatKigaliDateTime,
  formatZonedDateTime,
  generateIntervalScheduleTimes,
} from '../utils/timezone';
import { PlatformBadge } from './PlatformBadge';

interface AutoPublishPanelProps {
  user: WorkspaceUser;
  autoPublish: AutoPublishStatusResponse | null;
  accounts: SocialAccountSummary[];
  onRefresh: () => Promise<void>;
  onOpenPostInStudio: (postId: string) => void;
}

const DEFAULT_WEIGHTS: EditorialWeights = {
  sports: 30,
  entertainment: 25,
  politics: 20,
  business_tech: 15,
  other: 10,
};

const CATEGORY_LABELS: Record<EditorialCategory, string> = {
  sports: 'Sports',
  entertainment: 'Entertainment',
  politics: 'Politics & Governance',
  business_tech: 'Business & Tech',
  other: 'Other News',
};

function renderSlotStatusLabel(status: AutoSlotStatus, retryCount?: number): { label: string; className: string } {
  switch (status) {
    case 'published':
      return { label: 'Published', className: 'text-emerald-400' };
    case 'scheduled':
      return {
        label: retryCount && retryCount > 0 ? `Retrying (#${retryCount})` : 'Scheduled',
        className: 'text-amber-300',
      };
    case 'pending_approval':
      return { label: 'Pending Approval', className: 'text-blue-300' };
    case 'paused':
      return { label: 'Paused', className: 'text-slate-300' };
    case 'failed':
      return { label: 'Failed', className: 'text-red-400' };
    case 'skipped':
      return { label: 'Skipped', className: 'text-slate-500' };
    case 'cancelled':
      return { label: 'Cancelled', className: 'text-slate-500' };
    default:
      return { label: 'Planned', className: 'text-slate-300' };
  }
}

function renderWorkerHealthLabel(status: string): { label: string; className: string } {
  switch (status) {
    case 'healthy':
    case 'published':
    case 'running':
      return { label: 'Healthy', className: 'text-emerald-400' };
    case 'paused':
      return { label: 'Paused', className: 'text-amber-300' };
    case 'disabled':
      return { label: 'Standby', className: 'text-slate-400' };
    case 'attention':
    case 'error':
      return { label: 'Attention', className: 'text-red-400' };
    default:
      return { label: 'Ready', className: 'text-slate-200' };
  }
}

export function AutoPublishPanel({
  user,
  autoPublish,
  accounts,
  onRefresh,
  onOpenPostInStudio,
}: AutoPublishPanelProps) {
  const isAdmin = user.role === 'admin';
  const canSchedule = user.role === 'admin' || user.role === 'editor';

  const [showConfig, setShowConfig] = useState(false);
  const [slotFilter, setSlotFilter] = useState<'all' | 'queued' | 'published' | 'held' | 'failed'>('all');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [dailyTarget, setDailyTarget] = useState(72);
  const [publishIntervalMinutes, setPublishIntervalMinutes] = useState(20);
  const [timezone, setTimezone] = useState('Africa/Kigali');
  const [scheduleTimes, setScheduleTimes] = useState<string[]>([...DEFAULT_AUTO_SCHEDULE_TIMES]);
  const [newTimeInput, setNewTimeInput] = useState('21:00');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [approvalMode, setApprovalMode] = useState<AutoApprovalMode>('automatic');
  const [useAi, setUseAi] = useState(false);
  const [rwandaMinimumShare, setRwandaMinimumShare] = useState(30);
  const [editorialWeights, setEditorialWeights] = useState<EditorialWeights>({ ...DEFAULT_WEIGHTS });
  const [duplicateCooldownHours, setDuplicateCooldownHours] = useState(72);
  const [maxCatchupPerRun, setMaxCatchupPerRun] = useState(1);
  const [catchupMaxAgeMinutes, setCatchupMaxAgeMinutes] = useState(120);
  const [approvedRssFeeds, setApprovedRssFeeds] = useState<ApprovedRssFeed[]>([]);
  const [newFeedName, setNewFeedName] = useState('');
  const [newFeedUrl, setNewFeedUrl] = useState('');
  const [newFeedCategory, setNewFeedCategory] = useState<EditorialCategory>('sports');
  const [newFeedRegion, setNewFeedRegion] = useState('Rwanda');

  useEffect(() => {
    if (!autoPublish?.config) return;
    setDailyTarget(autoPublish.config.dailyTarget);
    setPublishIntervalMinutes(autoPublish.config.publishIntervalMinutes);
    setTimezone(autoPublish.config.timezone);
    setScheduleTimes(autoPublish.config.scheduleTimes);
    setSelectedAccountIds(autoPublish.config.selectedAccountIds);
    setApprovalMode(autoPublish.config.approvalMode);
    setUseAi(autoPublish.config.useAi);
    setRwandaMinimumShare(autoPublish.config.rwandaMinimumShare);
    setEditorialWeights(autoPublish.config.editorialWeights ?? { ...DEFAULT_WEIGHTS });
    setDuplicateCooldownHours(autoPublish.config.duplicateCooldownHours);
    setMaxCatchupPerRun(autoPublish.config.maxCatchupPerRun);
    setCatchupMaxAgeMinutes(autoPublish.config.catchupMaxAgeMinutes);
    setApprovedRssFeeds(autoPublish.config.approvedRssFeeds ?? []);
  }, [autoPublish?.config]);

  const connectedAccounts = accounts.filter((a) => a.status === 'connected');
  const linkedInAccounts = accounts.filter((a) => a.platform === 'linkedin');
  const connectedLinkedIn = linkedInAccounts.find((a) => a.status === 'connected');
  const config = autoPublish?.config;
  const summary = autoPublish?.summary;
  const slots = autoPublish?.todaySlots ?? [];
  const recentHistory = autoPublish?.recentHistory ?? [];
  const rwandaCoverage = autoPublish?.rwandaCoverage;
  const topicDistribution = autoPublish?.topicDistribution ?? [];
  const workerHealth = autoPublish?.workerHealth;

  const filteredSlots = slots.filter((slot) => {
    if (slotFilter === 'queued') return slot.status === 'scheduled' || slot.status === 'paused';
    if (slotFilter === 'published') return slot.status === 'published';
    if (slotFilter === 'held') return slot.status === 'pending_approval';
    if (slotFilter === 'failed') return slot.status === 'failed' || slot.status === 'skipped';
    return true;
  });

  const handleToggleEnabled = async () => {
    if (!config || !isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const nextEnabled = !config.enabled;
      await apiFetch(nextEnabled ? '/api/auto-publish/enable' : '/api/auto-publish/disable', {
        method: 'POST',
      });
      await onRefresh();
      setFeedback({
        type: 'success',
        message: nextEnabled
          ? '24/7 automatic publishing enabled.'
          : 'Automatic publishing disabled.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update status',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAutoApproval = async () => {
    if (!config || !isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const nextMode: AutoApprovalMode =
        config.approvalMode === 'automatic' ? 'approval_required' : 'automatic';
      await apiFetch('/api/auto-publish/config', {
        method: 'PUT',
        body: JSON.stringify({ approvalMode: nextMode }),
      });
      await onRefresh();
      setFeedback({
        type: 'success',
        message:
          nextMode === 'automatic'
            ? 'Automatic post approval enabled (eligible scheduled posts publish autonomously).'
            : 'Manual approval fallback enabled.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update approval policy',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePauseResumeGlobal = async () => {
    if (!config || !isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const endpoint = config.paused ? '/api/auto-publish/resume' : '/api/auto-publish/pause';
      await apiFetch(endpoint, { method: 'POST' });
      await onRefresh();
      setFeedback({
        type: 'success',
        message: config.paused
          ? 'Scheduled publishing resumed.'
          : 'All automatic publishing paused; queued posts preserved.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to pause/resume',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePlanNow = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        result: {
          scheduleDate: string;
          plannedSlots: number;
          createdPosts: number;
          skippedSlots: number;
          reason?: string;
        };
      }>('/api/auto-publish/run-now', {
        method: 'POST',
        body: JSON.stringify({ allowWhenDisabled: false, forceSyncNews: true }),
      });
      await onRefresh();
      if (res.result.reason) {
        setFeedback({ type: 'error', message: res.result.reason });
      } else {
        setFeedback({
          type: 'success',
          message: `Planned ${res.result.plannedSlots} slot(s) (${res.result.createdPosts} posts) for ${res.result.scheduleDate}.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to plan queue',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleApply20MinPreset = () => {
    const generated = generateIntervalScheduleTimes(20);
    setPublishIntervalMinutes(20);
    setDailyTarget(generated.length);
    setScheduleTimes(generated);
    setTimezone('Africa/Kigali');
  };

  const handleSaveConfig = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch('/api/auto-publish/config', {
        method: 'PUT',
        body: JSON.stringify({
          dailyTarget,
          publishIntervalMinutes,
          timezone,
          scheduleTimes,
          selectedAccountIds,
          approvalMode,
          useAi,
          rwandaMinimumShare,
          editorialWeights,
          duplicateCooldownHours,
          maxCatchupPerRun,
          catchupMaxAgeMinutes,
          approvedRssFeeds,
        }),
      });
      await onRefresh();
      setShowConfig(false);
      setFeedback({ type: 'success', message: '24/7 newsroom publishing settings saved.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save configuration',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSlotAction = async (
    postId: string,
    action: 'approve' | 'pause' | 'resume' | 'cancel',
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/posts/${postId}/${action}`, { method: 'POST' });
      await onRefresh();
      setFeedback({
        type: 'success',
        message:
          action === 'approve'
            ? 'Scheduled slot approved for publishing.'
            : action === 'pause'
              ? 'Scheduled post paused.'
              : action === 'resume'
                ? 'Scheduled post resumed.'
                : 'Scheduled post cancelled.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Slot action failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const addScheduleTime = () => {
    const clean = newTimeInput.trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clean)) return;
    if (!scheduleTimes.includes(clean)) {
      setScheduleTimes((prev) => [...prev, clean].sort((a, b) => a.localeCompare(b)));
    }
  };

  const removeScheduleTime = (time: string) => {
    if (scheduleTimes.length <= 1) return;
    setScheduleTimes((prev) => prev.filter((t) => t !== time));
  };

  const handleAddRssFeed = () => {
    const url = newFeedUrl.trim();
    const name = newFeedName.trim();
    if (!name || !/^https?:\/\//i.test(url)) return;
    setApprovedRssFeeds((prev) => [
      ...prev,
      {
        id: `rss-${Date.now()}`,
        name,
        url,
        defaultCategory: newFeedCategory,
        defaultRegion: newFeedRegion.trim() || 'Global',
        enabled: true,
      },
    ]);
    setNewFeedName('');
    setNewFeedUrl('');
  };

  const statusLabel = !config?.enabled
    ? 'Auto-Publish OFF'
    : config.paused
      ? 'Paused Globally'
      : '24/7 Active';
  const statusColor = !config?.enabled
    ? 'text-slate-400'
    : config.paused
      ? 'text-amber-300'
      : 'text-emerald-400';

  const workerMeta = renderWorkerHealthLabel(workerHealth?.status ?? 'idle');

  return (
    <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-5">
      {/* Header & Primary Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-white">
              Autonomous 24/7 Newsroom Scheduler
            </h2>
            <span className={`text-xs font-medium ${statusColor}`}>{statusLabel}</span>
            <span className="text-xs text-slate-500">·</span>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              Every {config?.publishIntervalMinutes ?? 20} min ({config?.dailyTarget ?? 72} slots/day ·{' '}
              {config?.timezone || 'Africa/Kigali'})
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Publishes 1 verified News+ story every {config?.publishIntervalMinutes ?? 20} minutes 24/7
            with {config?.rwandaMinimumShare ?? 30}% rolling Rwanda coverage enforcement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={handleToggleEnabled}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  config?.enabled
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500'
                }`}
              >
                {config?.enabled ? 'Disable Auto-Publish' : 'Enable Auto-Publish'}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={handleToggleAutoApproval}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  config?.approvalMode === 'automatic'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                }`}
              >
                {config?.approvalMode === 'automatic'
                  ? 'Auto-Approval: ON'
                  : 'Auto-Approval: OFF'}
              </button>

              <button
                type="button"
                disabled={busy || !config?.enabled}
                onClick={handlePauseResumeGlobal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 disabled:opacity-40 rounded-lg cursor-pointer"
              >
                {config?.paused ? (
                  <>
                    <Play className="w-3.5 h-3.5" /> Resume Publishing
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5" /> Pause All Publishing
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={busy || !config?.enabled || config?.paused}
                onClick={handlePlanNow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Plan 24/7 Queue
              </button>

              <button
                type="button"
                onClick={() => setShowConfig((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5" />{' '}
                {showConfig ? 'Hide Settings' : 'Newsroom Settings'}
              </button>
            </>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`text-xs px-4 py-2.5 rounded-lg border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
              : 'bg-red-950/40 border-red-500/30 text-red-300'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {config?.lastError && (
        <div className="text-xs px-4 py-2.5 rounded-lg border bg-amber-950/30 border-amber-500/30 text-amber-300">
          Scheduler alert: {config.lastError}
        </div>
      )}

      {/* Operational Telemetry Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">LinkedIn Channel</p>
          <p
            className={`mt-1 text-sm font-semibold truncate ${
              connectedLinkedIn ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {connectedLinkedIn ? 'Connected' : 'Disconnected'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
            {connectedLinkedIn?.displayName || 'No active token'}
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Next Publication</p>
          <p className="mt-1 text-sm font-semibold text-white font-mono tabular-nums truncate">
            {autoPublish?.nextSlotTime
              ? `${autoPublish.nextSlotTime} (${config?.timezone === 'Africa/Kigali' ? 'CAT' : config?.timezone})`
              : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
            {autoPublish?.nextPublicationAt
              ? formatZonedDateTime(autoPublish.nextPublicationAt, config?.timezone)
              : 'No pending slot'}
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Last Published</p>
          <p className="mt-1 text-xs font-semibold text-white font-mono tabular-nums truncate">
            {autoPublish?.lastSuccessfulPublicationAt
              ? formatKigaliDateTime(autoPublish.lastSuccessfulPublicationAt)
              : 'None yet'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">Africa/Kigali</p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Published Today</p>
          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
            {summary?.publishedToday ?? 0} / {summary?.dailyTarget ?? config?.dailyTarget ?? 72}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {summary?.plannedArticlesToday ?? 0} planned today
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Remaining Queue</p>
          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
            {summary?.remainingQueue ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {summary?.pendingApprovalToday ?? 0} awaiting review
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Fetched Today</p>
          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
            {autoPublish?.articlesFetchedToday ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">News+ &amp; RSS feed</p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Failed / Skipped</p>
          <p
            className={`mt-1 text-lg font-semibold tabular-nums ${
              (summary?.failedToday ?? 0) > 0 ? 'text-red-400' : 'text-white'
            }`}
          >
            {summary?.failedToday ?? 0} / {summary?.skippedToday ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {summary?.retryingToday ?? 0} retrying
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Worker Health</p>
          <p className={`mt-1 text-sm font-semibold ${workerMeta.className}`}>
            {workerMeta.label}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate" title={workerHealth?.message}>
            {workerHealth?.lastTickAt
              ? formatKigaliDateTime(workerHealth.lastTickAt)
              : workerHealth?.message || 'Ready'}
          </p>
        </div>
      </div>

      {/* Rolling 24h Rwanda Coverage & Editorial Topic Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 p-4 rounded-lg bg-[#090d16] border border-white/10 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Rwanda News Coverage (Rolling 24h)
              </p>
              <p className="text-xs text-slate-400 mt-1">
                Calculated strictly on published posts (target &ge; {rwandaCoverage?.targetPercentage ?? 30}%)
              </p>
            </div>
            <span
              className={`text-xl font-semibold tabular-nums ${
                rwandaCoverage && !rwandaCoverage.onTarget ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              {rwandaCoverage?.percentage ?? 0}%
            </span>
          </div>

          <div className="space-y-2">
            <div className="w-full h-2 rounded-sm bg-white/10 overflow-hidden">
              <div
                className={`h-full transition-all ${
                  rwandaCoverage && !rwandaCoverage.onTarget ? 'bg-amber-400' : 'bg-emerald-500'
                }`}
                style={{ width: `${Math.min(100, rwandaCoverage?.percentage ?? 0)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
              <span>
                {rwandaCoverage?.rwandaPublished ?? 0} Rwanda of {rwandaCoverage?.totalPublished ?? 0}{' '}
                published
              </span>
              <span>
                Planned today: {rwandaCoverage?.plannedRwandaToday ?? 0}/
                {rwandaCoverage?.plannedTotalToday ?? 0} (
                {rwandaCoverage && rwandaCoverage.plannedTotalToday > 0
                  ? Math.round((rwandaCoverage.plannedRwandaToday / rwandaCoverage.plannedTotalToday) * 100)
                  : 0}
                %)
              </span>
            </div>
          </div>

          {rwandaCoverage && !rwandaCoverage.onTarget && (
            <div className="flex items-start gap-2 text-xs text-amber-300 pt-2 border-t border-white/10">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Coverage shortfall of {rwandaCoverage.shortfallCount} Rwanda story
                {rwandaCoverage.shortfallCount === 1 ? '' : 's'} in the rolling 24h window.
                Upcoming slots prioritize genuine Rwanda coverage without fabricating stories.
              </span>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Editorial Topic Distribution (Rolling 24h vs Target)
            </p>
            <span className="text-[11px] text-slate-500">
              Priority: Sports &rarr; Entertainment &rarr; Politics
            </span>
          </div>

          <div className="space-y-2">
            {topicDistribution.map((topic) => (
              <div key={topic.category} className="grid grid-cols-12 items-center gap-3 text-xs">
                <span className="col-span-4 sm:col-span-3 text-slate-200 truncate">
                  {topic.label}
                </span>
                <div className="col-span-5 sm:col-span-6 h-2 rounded-sm bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-blue-500"
                    style={{ width: `${Math.min(100, topic.actualPercentage)}%` }}
                  />
                </div>
                <span className="col-span-3 text-right font-mono text-[11px] text-slate-300 tabular-nums">
                  {topic.actualPercentage}% / {topic.targetPercentage}% ({topic.publishedCount})
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Participating Accounts Strip */}
      {autoPublish && autoPublish.participatingAccounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-300">
          <span className="text-slate-500">Active Destinations:</span>
          {autoPublish.participatingAccounts.map((acc) => (
            <span
              key={acc.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#090d16] border border-white/10 text-xs"
            >
              <PlatformBadge platform={acc.platform} compact />
              <span className="truncate max-w-[160px]">{acc.displayName}</span>
            </span>
          ))}
        </div>
      )}

      {/* Newsroom & Schedule Settings Drawer (Admin) */}
      {showConfig && isAdmin && (
        <div className="p-5 rounded-xl bg-[#090d16] border border-blue-500/30 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
            <div>
              <h3 className="text-sm font-semibold text-white">
                24/7 Publishing Schedule &amp; Editorial Configuration
              </h3>
              <p className="text-xs text-slate-400">
                Configure 20-minute publishing cadence, Rwanda minimum coverage, topic weights, and RSS feeds.
              </p>
            </div>
            <button
              type="button"
              onClick={handleApply20MinPreset}
              className="px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 rounded-lg cursor-pointer"
            >
              Apply 20-Min 24/7 (72 Slots)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="auto-interval" className="block text-xs font-medium text-slate-300 mb-1">
                Interval (Minutes)
              </label>
              <input
                id="auto-interval"
                type="number"
                min={5}
                max={1440}
                value={publishIntervalMinutes}
                onChange={(e) =>
                  setPublishIntervalMinutes(Math.min(1440, Math.max(5, Number(e.target.value) || 20)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="auto-daily-target" className="block text-xs font-medium text-slate-300 mb-1">
                Daily Slot Target (1–144)
              </label>
              <input
                id="auto-daily-target"
                type="number"
                min={1}
                max={144}
                value={dailyTarget}
                onChange={(e) =>
                  setDailyTarget(Math.min(144, Math.max(1, Number(e.target.value) || 72)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="auto-timezone" className="block text-xs font-medium text-slate-300 mb-1">
                Editorial Timezone (IANA)
              </label>
              <input
                id="auto-timezone"
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Africa/Kigali"
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="auto-approval-mode" className="block text-xs font-medium text-slate-300 mb-1">
                Approval Mode
              </label>
              <select
                id="auto-approval-mode"
                value={approvalMode}
                onChange={(e) => setApprovalMode(e.target.value as AutoApprovalMode)}
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white"
              >
                <option value="automatic">Automatic Approval (24/7 Autonomous)</option>
                <option value="approval_required">Manual Approval Fallback</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="rwanda-share" className="block text-xs font-medium text-slate-300 mb-1">
                Rwanda Coverage Minimum (%)
              </label>
              <input
                id="rwanda-share"
                type="number"
                min={0}
                max={100}
                value={rwandaMinimumShare}
                onChange={(e) =>
                  setRwandaMinimumShare(Math.min(100, Math.max(0, Number(e.target.value) || 0)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="dedup-cooldown" className="block text-xs font-medium text-slate-300 mb-1">
                Duplicate Cooldown (Hours)
              </label>
              <input
                id="dedup-cooldown"
                type="number"
                min={1}
                max={720}
                value={duplicateCooldownHours}
                onChange={(e) =>
                  setDuplicateCooldownHours(Math.min(720, Math.max(1, Number(e.target.value) || 72)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="max-catchup" className="block text-xs font-medium text-slate-300 mb-1">
                Max Catch-Up Per Tick
              </label>
              <input
                id="max-catchup"
                type="number"
                min={1}
                max={10}
                value={maxCatchupPerRun}
                onChange={(e) =>
                  setMaxCatchupPerRun(Math.min(10, Math.max(1, Number(e.target.value) || 1)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="catchup-age" className="block text-xs font-medium text-slate-300 mb-1">
                Catch-Up Max Age (Minutes)
              </label>
              <input
                id="catchup-age"
                type="number"
                min={0}
                max={1440}
                value={catchupMaxAgeMinutes}
                onChange={(e) =>
                  setCatchupMaxAgeMinutes(Math.min(1440, Math.max(0, Number(e.target.value) || 0)))
                }
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>
          </div>

          {/* Editorial Hierarchy Weights */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-300">
              Editorial Topic Weights (Target %)
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {(['sports', 'entertainment', 'politics', 'business_tech', 'other'] as EditorialCategory[]).map(
                (cat) => (
                  <div key={cat}>
                    <label
                      htmlFor={`weight-${cat}`}
                      className="block text-[11px] text-slate-400 mb-1 truncate"
                    >
                      {CATEGORY_LABELS[cat]}
                    </label>
                    <input
                      id={`weight-${cat}`}
                      type="number"
                      min={0}
                      max={100}
                      value={editorialWeights[cat]}
                      onChange={(e) =>
                        setEditorialWeights((prev) => ({
                          ...prev,
                          [cat]: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white font-mono"
                    />
                  </div>
                ),
              )}
            </div>
          </div>

          {/* Daily Schedule Slots (compact scrollable grid for 72 slots) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-300">
                Daily Schedule Times ({scheduleTimes.length} slots · {timezone})
              </p>
              <button
                type="button"
                onClick={handleApply20MinPreset}
                className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                Reset to 72 Default 20-Min Slots
              </button>
            </div>

            <div className="max-h-36 overflow-y-auto p-2 rounded-lg bg-[#111827] border border-white/10 flex flex-wrap gap-1.5">
              {scheduleTimes.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#090d16] border border-white/10 text-[11px] font-mono text-white"
                >
                  {t}
                  {scheduleTimes.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove slot ${t}`}
                      onClick={() => removeScheduleTime(t)}
                      className="text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  )}
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="time"
                aria-label="Add daily slot time"
                value={newTimeInput}
                onChange={(e) => setNewTimeInput(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white font-mono"
              />
              <button
                type="button"
                onClick={addScheduleTime}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Time Slot
              </button>
            </div>
          </div>

          {/* Approved RSS Feeds */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-300">
              Supplementary Approved RSS / Atom Feeds ({approvedRssFeeds.length})
            </p>
            {approvedRssFeeds.length > 0 && (
              <div className="divide-y divide-white/10 rounded-lg bg-[#111827] border border-white/10">
                {approvedRssFeeds.map((feed) => (
                  <div
                    key={feed.id}
                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={feed.enabled}
                        onChange={(e) =>
                          setApprovedRssFeeds((prev) =>
                            prev.map((item) =>
                              item.id === feed.id ? { ...item, enabled: e.target.checked } : item,
                            ),
                          )
                        }
                      />
                      <span className="font-medium truncate">{feed.name}</span>
                      <span className="text-slate-400 font-mono truncate max-w-[240px]">
                        {feed.url}
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setApprovedRssFeeds((prev) => prev.filter((item) => item.id !== feed.id))
                      }
                      className="text-slate-400 hover:text-red-400 cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                placeholder="Feed name (e.g. Kigali Sports)"
                value={newFeedName}
                onChange={(e) => setNewFeedName(e.target.value)}
                className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
              />
              <input
                type="url"
                placeholder="https://example.com/rss.xml"
                value={newFeedUrl}
                onChange={(e) => setNewFeedUrl(e.target.value)}
                className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white font-mono"
              />
              <select
                value={newFeedCategory}
                onChange={(e) => setNewFeedCategory(e.target.value as EditorialCategory)}
                className="sm:col-span-2 px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
              >
                <option value="sports">Sports</option>
                <option value="entertainment">Entertainment</option>
                <option value="politics">Politics</option>
                <option value="business_tech">Business/Tech</option>
                <option value="other">Other</option>
              </select>
              <input
                type="text"
                placeholder="Region (e.g. Rwanda)"
                value={newFeedRegion}
                onChange={(e) => setNewFeedRegion(e.target.value)}
                className="sm:col-span-2 px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded-md text-white"
              />
              <button
                type="button"
                onClick={handleAddRssFeed}
                className="sm:col-span-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
              >
                Add
              </button>
            </div>
          </div>

          {/* Participating Accounts */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-300">
              Participating Social Accounts ({selectedAccountIds.length} selected)
            </p>
            {connectedAccounts.length === 0 ? (
              <p className="text-xs text-amber-400">
                No connected accounts available. Connect LinkedIn in Accounts &amp; Setup first.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {connectedAccounts.map((acc) => {
                  const checked = selectedAccountIds.includes(acc.id);
                  return (
                    <label
                      key={acc.id}
                      className={`flex items-center gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer ${
                        checked
                          ? 'bg-blue-500/10 border-blue-500/40 text-white'
                          : 'bg-[#111827] border-white/10 text-slate-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAccount(acc.id)}
                        className="rounded border-white/20"
                      />
                      <PlatformBadge platform={acc.platform} compact />
                      <span className="truncate">{acc.displayName}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useAi}
                onChange={(e) => setUseAi(e.target.checked)}
              />
              Use Gemini AI when generating autonomous newsroom copy (with deterministic fallback)
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowConfig(false)}
                className="px-3 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveConfig}
                className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg cursor-pointer"
              >
                Save Newsroom Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Daily Slot Queue Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            24/7 Slot Queue ({autoPublish?.scheduleDate || 'Today'})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(
              [
                ['all', `All (${slots.length})`],
                ['queued', `Queued (${(summary?.scheduledToday ?? 0) + (summary?.pausedToday ?? 0)})`],
                ['published', `Published (${summary?.publishedToday ?? 0})`],
                ['held', `Review (${summary?.pendingApprovalToday ?? 0})`],
                ['failed', `Failed/Skipped (${(summary?.failedToday ?? 0) + (summary?.skippedToday ?? 0)})`],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSlotFilter(key)}
                className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  slotFilter === key
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white bg-white/5'
                }`}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        {filteredSlots.length === 0 ? (
          <div className="py-6 px-4 text-center rounded-lg bg-[#090d16] border border-white/10">
            <Clock className="w-5 h-5 text-slate-500 mx-auto mb-1.5" />
            <p className="text-xs text-slate-300">
              No slots match this filter for {autoPublish?.scheduleDate || 'today'}.
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Enable Auto-Publish with a connected LinkedIn account and click &quot;Plan 24/7 Queue&quot;.
            </p>
          </div>
        ) : (
          <div className="max-h-[460px] overflow-y-auto divide-y divide-white/10 rounded-lg bg-[#090d16] border border-white/10">
            {filteredSlots.map((slot) => {
              const badge = renderSlotStatusLabel(slot.status, slot.retryCount);
              return (
                <div
                  key={slot.id}
                  className="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-white tabular-nums">
                        {slot.slotTime}
                      </span>
                      <PlatformBadge platform={slot.platform} compact />
                      {slot.editorialCategory && (
                        <span className="text-slate-400">
                          {CATEGORY_LABELS[slot.editorialCategory] || slot.editorialCategory}
                        </span>
                      )}
                      {slot.isRwanda && (
                        <span className="text-emerald-400 font-medium">Rwanda</span>
                      )}
                      {slot.accountName && (
                        <span className="text-slate-500 truncate max-w-[140px]">
                          {slot.accountName}
                        </span>
                      )}
                      <span className={`font-medium ${badge.className}`}>{badge.label}</span>
                    </div>
                    <p className="text-xs text-slate-200 truncate">
                      {slot.articleTitle || 'No eligible article assigned'}
                    </p>
                    {(slot.errorMessage || slot.approvalReason || slot.reason) && (
                      <p className="text-[11px] text-slate-400 truncate">
                        {slot.errorMessage || slot.approvalReason || slot.reason}
                      </p>
                    )}
                  </div>

                  {slot.postId && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {isAdmin && slot.status === 'pending_approval' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSlotAction(slot.postId!, 'approve')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-md cursor-pointer"
                        >
                          <CheckCircle2 className="w-3 h-3" /> Approve
                        </button>
                      )}
                      {canSchedule &&
                        (slot.status === 'scheduled' || slot.status === 'pending_approval') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSlotAction(slot.postId!, 'pause')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-md cursor-pointer"
                          >
                            <Pause className="w-3 h-3" /> Pause
                          </button>
                        )}
                      {canSchedule && slot.isPaused && slot.status === 'paused' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSlotAction(slot.postId!, 'resume')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-md cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" /> Resume
                        </button>
                      )}
                      {canSchedule &&
                        slot.status !== 'published' &&
                        slot.status !== 'cancelled' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSlotAction(slot.postId!, 'cancel')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 rounded-md cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" /> Cancel
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() => onOpenPostInStudio(slot.postId!)}
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 rounded-md cursor-pointer"
                      >
                        Edit
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Auto-Publish History Summary */}
      {recentHistory.length > 0 && (
        <div className="pt-2 border-t border-white/10 space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Recent Autonomous Runs
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {recentHistory.slice(0, 4).map((item) => (
              <div
                key={item.id}
                className="p-3 rounded-lg bg-[#090d16] border border-white/10 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <PlatformBadge platform={item.platform} compact />
                    <span
                      className={`text-[11px] font-medium ${
                        item.status === 'published' ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {item.status === 'published' ? 'Published' : 'Failed'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-200 truncate mt-1">
                    {item.articleTitle || item.postContent}
                  </p>
                </div>
                <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                  {formatZonedDateTime(item.publishedAt, config?.timezone)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
