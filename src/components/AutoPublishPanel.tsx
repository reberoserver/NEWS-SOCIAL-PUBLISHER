import { useEffect, useState } from 'react';
import {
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
  AutoApprovalMode,
  AutoPublishStatusResponse,
  AutoSlotStatus,
  SocialAccountSummary,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch } from '../lib/api';
import { DEFAULT_AUTO_SCHEDULE_TIMES, formatZonedDateTime } from '../utils/timezone';
import { PlatformBadge } from './PlatformBadge';

interface AutoPublishPanelProps {
  user: WorkspaceUser;
  autoPublish: AutoPublishStatusResponse | null;
  accounts: SocialAccountSummary[];
  onRefresh: () => Promise<void>;
  onOpenPostInStudio: (postId: string) => void;
}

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
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [dailyTarget, setDailyTarget] = useState(10);
  const [timezone, setTimezone] = useState('Africa/Kigali');
  const [scheduleTimes, setScheduleTimes] = useState<string[]>([...DEFAULT_AUTO_SCHEDULE_TIMES]);
  const [newTimeInput, setNewTimeInput] = useState('21:00');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [approvalMode, setApprovalMode] = useState<AutoApprovalMode>('approval_required');
  const [useAi, setUseAi] = useState(false);

  useEffect(() => {
    if (!autoPublish?.config) return;
    setDailyTarget(autoPublish.config.dailyTarget);
    setTimezone(autoPublish.config.timezone);
    setScheduleTimes(autoPublish.config.scheduleTimes);
    setSelectedAccountIds(autoPublish.config.selectedAccountIds);
    setApprovalMode(autoPublish.config.approvalMode);
    setUseAi(autoPublish.config.useAi);
  }, [autoPublish?.config]);

  const connectedAccounts = accounts.filter((a) => a.status === 'connected');
  const config = autoPublish?.config;
  const summary = autoPublish?.summary;
  const slots = autoPublish?.todaySlots ?? [];
  const recentHistory = autoPublish?.recentHistory ?? [];

  const handleToggleEnabled = async () => {
    if (!config || !isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const nextEnabled = !config.enabled;
      await apiFetch('/api/auto-publish/config', {
        method: 'PUT',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      await onRefresh();
      setFeedback({
        type: 'success',
        message: nextEnabled
          ? 'Automatic daily publishing enabled.'
          : 'Automatic daily publishing disabled.',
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
        message: config.paused ? 'Auto-publishing resumed.' : 'Auto-publishing paused.',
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

  const handleSaveConfig = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch('/api/auto-publish/config', {
        method: 'PUT',
        body: JSON.stringify({
          dailyTarget,
          timezone,
          scheduleTimes,
          selectedAccountIds,
          approvalMode,
          useAi,
        }),
      });
      await onRefresh();
      setShowConfig(false);
      setFeedback({ type: 'success', message: 'Daily auto-publishing configuration saved.' });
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

  const statusLabel = !config?.enabled
    ? 'Disabled'
    : config.paused
      ? 'Paused'
      : 'Active';
  const statusColor = !config?.enabled
    ? 'text-slate-400'
    : config.paused
      ? 'text-amber-300'
      : 'text-emerald-400';

  return (
    <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-white">Automatic Daily Publishing</h2>
            <span className={`text-xs font-medium ${statusColor}`}>{statusLabel}</span>
            <span className="text-xs text-slate-400 font-mono">
              {config?.timezone || 'Africa/Kigali'}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Distributes up to {config?.dailyTarget ?? 10} unique News+ articles daily across selected destinations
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
                    : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                }`}
              >
                {config?.enabled ? 'Enabled' : 'Enable Auto-Publish'}
              </button>

              <button
                type="button"
                disabled={busy || !config?.enabled}
                onClick={handlePauseResumeGlobal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 disabled:opacity-40 rounded-lg cursor-pointer"
              >
                {config?.paused ? (
                  <>
                    <Play className="w-3.5 h-3.5" /> Resume Queue
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5" /> Pause Queue
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={busy || !config?.enabled || config?.paused}
                onClick={handlePlanNow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Plan Today&apos;s Queue
              </button>

              <button
                type="button"
                onClick={() => setShowConfig((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5" /> {showConfig ? 'Hide Schedule Settings' : 'Configure Schedule'}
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
          Scheduler note: {config.lastError}
        </div>
      )}

      {/* Key Daily Telemetry Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Daily Target</p>
          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
            {summary?.publishedToday ?? 0} / {summary?.dailyTarget ?? config?.dailyTarget ?? 10}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {summary?.plannedArticlesToday ?? 0} unique articles planned
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Next Publication</p>
          <p className="mt-1 text-sm font-semibold text-white font-mono tabular-nums truncate">
            {autoPublish?.nextSlotTime ? `${autoPublish.nextSlotTime} (${config?.timezone === 'Africa/Kigali' ? 'CAT' : config?.timezone})` : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
            {autoPublish?.nextPublicationAt
              ? formatZonedDateTime(autoPublish.nextPublicationAt, config?.timezone)
              : 'No pending slot'}
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Approval Policy</p>
          <p className="mt-1 text-sm font-semibold text-white">
            {config?.approvalMode === 'automatic' ? 'Automatic' : 'Approval Required'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {summary?.pendingApprovalToday ?? 0} awaiting review
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Participating Accounts</p>
          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
            {autoPublish?.participatingAccounts.filter((a) => a.status === 'connected').length ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {summary?.scheduledToday ?? 0} queued jobs
          </p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Paused / Skipped</p>
          <p className="mt-1 text-lg font-semibold text-slate-200 tabular-nums">
            {summary?.pausedToday ?? 0} / {summary?.skippedToday ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Media rules enforced</p>
        </div>

        <div className="p-3.5 rounded-lg bg-[#090d16] border border-white/10">
          <p className="text-[11px] text-slate-400">Failures &amp; Retries</p>
          <p
            className={`mt-1 text-lg font-semibold tabular-nums ${
              (summary?.failedToday ?? 0) > 0 ? 'text-red-400' : 'text-white'
            }`}
          >
            {summary?.failedToday ?? 0} / {summary?.retryingToday ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Auto-backoff active</p>
        </div>
      </div>

      {/* Participating Accounts Strip */}
      {autoPublish && autoPublish.participatingAccounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-300">
          <span className="text-slate-500">Destinations:</span>
          {autoPublish.participatingAccounts.map((acc) => (
            <span
              key={acc.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#090d16] border border-white/10 text-xs"
            >
              <PlatformBadge platform={acc.platform} compact />
              <span className="truncate max-w-[140px]">{acc.displayName}</span>
            </span>
          ))}
        </div>
      )}

      {/* Configurable Schedule & Participating Accounts Editor (Admin) */}
      {showConfig && isAdmin && (
        <div className="p-5 rounded-xl bg-[#090d16] border border-blue-500/30 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="auto-daily-target" className="block text-xs font-medium text-slate-300 mb-1">
                Daily Article Limit (1–24)
              </label>
              <input
                id="auto-daily-target"
                type="number"
                min={1}
                max={24}
                value={dailyTarget}
                onChange={(e) => setDailyTarget(Math.min(24, Math.max(1, Number(e.target.value) || 1)))}
                className="w-full px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white font-mono"
              />
            </div>

            <div>
              <label htmlFor="auto-timezone" className="block text-xs font-medium text-slate-300 mb-1">
                Scheduling Timezone (IANA)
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
                <option value="approval_required">Approval Required (Prepare &amp; Review)</option>
                <option value="automatic">Automatic (Publish at Scheduled Times)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-300">
                Daily Schedule Times ({timezone})
              </p>
              <button
                type="button"
                onClick={() => setScheduleTimes([...DEFAULT_AUTO_SCHEDULE_TIMES])}
                className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                Reset to 10 Default Kigali Slots
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {scheduleTimes.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#111827] border border-white/10 text-xs font-mono text-white"
                >
                  {t}
                  {scheduleTimes.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove slot ${t}`}
                      onClick={() => removeScheduleTime(t)}
                      className="text-slate-400 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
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

          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-300">
              Participating Social Accounts ({selectedAccountIds.length} selected)
            </p>
            {connectedAccounts.length === 0 ? (
              <p className="text-xs text-amber-400">
                No connected accounts available. Connect accounts in Accounts &amp; Setup first.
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
              Use Gemini AI when writing auto-scheduled drafts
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
                Save Auto-Schedule Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Today's Planned Slots Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Daily Slot Queue ({autoPublish?.scheduleDate || 'Today'})
          </h3>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {slots.length} record(s)
          </span>
        </div>

        {slots.length === 0 ? (
          <div className="py-6 px-4 text-center rounded-lg bg-[#090d16] border border-white/10">
            <Clock className="w-5 h-5 text-slate-500 mx-auto mb-1.5" />
            <p className="text-xs text-slate-300">
              No automatic publishing slots queued for {autoPublish?.scheduleDate || 'today'} yet.
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Select participating accounts, configure Kigali time slots, enable Auto-Publish, and click &quot;Plan Today&apos;s Queue&quot;.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/10 rounded-lg bg-[#090d16] border border-white/10 overflow-hidden">
            {slots.map((slot) => {
              const badge = renderSlotStatusLabel(slot.status, slot.retryCount);
              return (
                <div
                  key={slot.id}
                  className="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono font-semibold text-white tabular-nums">
                        {slot.slotTime}
                      </span>
                      <PlatformBadge platform={slot.platform} compact />
                      {slot.accountName && (
                        <span className="text-xs text-slate-400 truncate max-w-[160px]">
                          {slot.accountName}
                        </span>
                      )}
                      <span className={`text-xs font-medium ${badge.className}`}>{badge.label}</span>
                    </div>
                    <p className="text-xs text-slate-200 truncate">
                      {slot.articleTitle || 'No eligible article assigned'}
                    </p>
                    {(slot.errorMessage || slot.reason) && slot.status !== 'scheduled' && slot.status !== 'published' && (
                      <p className="text-[11px] text-slate-400 truncate">
                        {slot.errorMessage || slot.reason}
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
            Recent Auto-Publish Runs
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
