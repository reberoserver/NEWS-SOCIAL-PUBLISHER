import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  Database,
  HardDrive,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type {
  ArchivedPostItem,
  HousekeepingConfig,
  SystemHealthResponse,
} from '../../shared/types';
import { apiFetch } from '../lib/api';
import { formatKigaliDateTime } from '../utils/timezone';

interface HousekeepingHealthPanelProps {
  onDataChanged?: () => Promise<void>;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

export function HousekeepingHealthPanel({ onDataChanged }: HousekeepingHealthPanelProps) {
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [draftConfig, setDraftConfig] = useState<HousekeepingConfig | null>(null);
  const [archivedPosts, setArchivedPosts] = useState<ArchivedPostItem[]>([]);
  const [archivedTotal, setArchivedTotal] = useState(0);
  const [archiveSearch, setArchiveSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [confirmRunOpen, setConfirmRunOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  const loadHealthAndArchive = useCallback(async (search = archiveSearch) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '15', offset: '0' });
      if (search.trim()) qs.set('search', search.trim());
      const [healthRes, archiveRes] = await Promise.all([
        apiFetch<SystemHealthResponse>('/api/admin/system-health'),
        apiFetch<{ posts: ArchivedPostItem[]; total: number }>(
          `/api/admin/housekeeping/archived?${qs.toString()}`,
        ),
      ]);
      setHealth(healthRes);
      setDraftConfig(healthRes.housekeeping.config);
      setArchivedPosts(archiveRes.posts);
      setArchivedTotal(archiveRes.total);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to load system health telemetry.',
      });
    } finally {
      setLoading(false);
    }
  }, [archiveSearch]);

  useEffect(() => {
    void loadHealthAndArchive('');
  }, []);

  const handleSaveConfig = async () => {
    if (!draftConfig) return;
    setSavingConfig(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ config: HousekeepingConfig; health: SystemHealthResponse }>(
        '/api/admin/housekeeping/config',
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: draftConfig.enabled,
            runHourKigali: draftConfig.runHourKigali,
            runMinuteKigali: draftConfig.runMinuteKigali,
            draftRetentionDays: draftConfig.draftRetentionDays,
            failedRetentionDays: draftConfig.failedRetentionDays,
            articleRetentionDays: draftConfig.articleRetentionDays,
            targetActiveDrafts: draftConfig.targetActiveDrafts,
            cleanUnusedUploads: draftConfig.cleanUnusedUploads,
            vacuumEnabled: draftConfig.vacuumEnabled,
          }),
        },
      );
      setHealth(res.health);
      setDraftConfig(res.config);
      setFeedback({ type: 'success', message: 'Housekeeping retention and schedule saved.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save housekeeping settings.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTogglePause = async () => {
    if (!health) return;
    setFeedback(null);
    const endpoint = health.housekeeping.config.paused
      ? '/api/admin/housekeeping/resume'
      : '/api/admin/housekeeping/pause';
    try {
      const res = await apiFetch<{ config: HousekeepingConfig; health: SystemHealthResponse }>(
        endpoint,
        { method: 'POST' },
      );
      setHealth(res.health);
      setDraftConfig(res.config);
      setFeedback({
        type: 'success',
        message: res.config.paused
          ? 'Automated daily housekeeping paused.'
          : 'Automated daily housekeeping resumed.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update housekeeping pause state.',
      });
    }
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        outcome: { executed: boolean; skippedReason?: string };
        health: SystemHealthResponse;
      }>('/api/admin/housekeeping/run', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      setConfirmRunOpen(false);
      setHealth(res.health);
      setDraftConfig(res.health.housekeeping.config);
      await loadHealthAndArchive(archiveSearch);
      if (onDataChanged) await onDataChanged();
      setFeedback({
        type: res.outcome.executed ? 'success' : 'error',
        message: res.outcome.executed
          ? 'Housekeeping run completed safely. Published posts, schedules, history, and tokens were preserved.'
          : res.outcome.skippedReason || 'Housekeeping run was skipped.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Manual housekeeping run failed.',
      });
    } finally {
      setRunningNow(false);
    }
  };

  const handleRestorePost = async (post: ArchivedPostItem) => {
    setRestoringId(post.id);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        id: string;
        restoredStatus: string;
        health: SystemHealthResponse;
      }>(`/api/admin/housekeeping/archived/${post.id}/restore`, {
        method: 'POST',
      });
      setHealth(res.health);
      await loadHealthAndArchive(archiveSearch);
      if (onDataChanged) await onDataChanged();
      setFeedback({
        type: 'success',
        message: `Restored "${post.title || post.articleTitle || post.id}" to ${res.restoredStatus}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not restore archived post.',
      });
    } finally {
      setRestoringId(null);
    }
  };

  const hkConfig = health?.housekeeping.config;

  return (
    <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/10">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-400" />
            <h2 className="text-base font-semibold text-white">
              System Health, Cache &amp; Automated Housekeeping
            </h2>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Monitors database storage, worker memory, bounded caching, and daily archive-first cleanup in{' '}
            <span className="font-medium text-slate-200">Africa/Kigali</span>. Published posts, schedules,
            history, audit logs, and OAuth tokens are never deleted.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadHealthAndArchive(archiveSearch)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Telemetry
          </button>

          {hkConfig && (
            <button
              type="button"
              onClick={() => void handleTogglePause()}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                hkConfig.paused
                  ? 'text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/25'
                  : 'text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/25'
              }`}
            >
              {hkConfig.paused ? (
                <>
                  <PlayCircle className="w-3.5 h-3.5" /> Resume Housekeeping
                </>
              ) : (
                <>
                  <PauseCircle className="w-3.5 h-3.5" /> Pause Housekeeping
                </>
              )}
            </button>
          )}

          <button
            type="button"
            disabled={runningNow}
            onClick={() => setConfirmRunOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Run Housekeeping Now
          </button>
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

      {confirmRunOpen && (
        <div className="p-4 rounded-lg bg-amber-950/25 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-amber-200 max-w-2xl">
            <p className="font-semibold text-amber-100">Confirm Immediate Housekeeping Run</p>
            <p className="mt-0.5 text-amber-200/85">
              This archives eligible aged/duplicate unapproved drafts, ages out unreferenced articles, purges
              expired sessions/OAuth states, cleans unreferenced upload files, and runs non-blocking{' '}
              <code>VACUUM (ANALYZE)</code> / <code>ANALYZE</code>. Published, approved, and scheduled posts remain untouched.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmRunOpen(false)}
              className="px-3 py-1.5 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={runningNow}
              onClick={() => void handleRunNow()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 rounded-md cursor-pointer disabled:opacity-50"
            >
              {runningNow ? 'Running...' : 'Confirm & Execute'}
            </button>
          </div>
        </div>
      )}

      {health && (
        <>
          {/* Top Telemetry Summary Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Database Storage</span>
                <Database className="w-3.5 h-3.5 text-blue-400" />
              </div>
              <p className="text-lg font-semibold text-white tabular-nums">
                {formatBytes(health.database.databaseBytes)}
              </p>
              <p className="text-[11px] text-slate-400 tabular-nums">
                Engine: <span className="text-slate-200 uppercase">{health.database.dialect}</span> ·{' '}
                {health.database.activePostsCount} active / {health.database.archivedPostsCount} archived posts
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                Articles: {health.database.activeArticlesCount} active ·{' '}
                {health.database.archivedArticlesCount} archived
              </p>
            </div>

            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Worker &amp; Memory</span>
                <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <p className="text-lg font-semibold text-white tabular-nums">
                {formatBytes(health.worker.rssBytes)}{' '}
                <span className="text-xs font-normal text-slate-400">RSS</span>
              </p>
              <p className="text-[11px] text-slate-400 tabular-nums">
                Heap: {formatBytes(health.worker.heapUsedBytes)} / {formatBytes(health.worker.heapTotalBytes)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                Uptime {formatUptime(health.worker.uptimeSec)} · {health.worker.totalTicks} ticks (
                {health.worker.lastTickDurationMs !== null
                  ? `${health.worker.lastTickDurationMs}ms`
                  : 'n/a'}
                )
              </p>
            </div>

            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Bounded App Cache</span>
                <Activity className="w-3.5 h-3.5 text-indigo-400" />
              </div>
              <p className="text-lg font-semibold text-white tabular-nums">
                {health.cache.hitRate}%{' '}
                <span className="text-xs font-normal text-slate-400">hit rate</span>
              </p>
              <p className="text-[11px] text-slate-400 tabular-nums">
                {health.cache.entries}/{health.cache.maxEntries} entries (
                {formatBytes(health.cache.estimatedBytes)}) · {health.cache.evictions} evictions
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                Rate-limit buckets: {health.rateLimiter.activeBuckets}/{health.rateLimiter.maxBuckets}
              </p>
            </div>

            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Daily Housekeeping</span>
                <Archive className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <p className="text-lg font-semibold text-white">
                {health.housekeeping.config.paused
                  ? 'Paused'
                  : health.housekeeping.config.enabled
                    ? 'Active'
                    : 'Disabled'}
              </p>
              <p className="text-[11px] text-slate-400">
                Next run: <span className="text-slate-200">{health.housekeeping.nextScheduledRunKigali}</span>
              </p>
              <p className="text-[11px] text-slate-500">
                Last run:{' '}
                {health.housekeeping.config.lastRunAt
                  ? `${formatKigaliDateTime(health.housekeeping.config.lastRunAt)} (${health.housekeeping.config.lastStatus})`
                  : 'Not executed yet'}
              </p>
            </div>
          </div>

          {/* Retention & Schedule Policy Controls */}
          {draftConfig && (
            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                    Retention &amp; Daily Schedule Policy (Africa/Kigali)
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Default run window: 03:00 EAT · Target ~{draftConfig.targetActiveDrafts} active unapproved drafts.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void handleSaveConfig()}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md cursor-pointer disabled:opacity-50"
                >
                  {savingConfig ? 'Saving...' : 'Save Housekeeping Policy'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Run Hour (EAT)</span>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={draftConfig.runHourKigali}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, runHourKigali: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Run Minute</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={draftConfig.runMinuteKigali}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, runMinuteKigali: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Target Active Drafts</span>
                  <input
                    type="number"
                    min={10}
                    max={2000}
                    value={draftConfig.targetActiveDrafts}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, targetActiveDrafts: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Draft Age (Days)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={draftConfig.draftRetentionDays}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, draftRetentionDays: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Failed Age (Days)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={draftConfig.failedRetentionDays}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, failedRetentionDays: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Article Age (Days)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={draftConfig.articleRetentionDays}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, articleRetentionDays: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-white/10 rounded text-white tabular-nums"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-6 text-xs pt-1">
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.enabled}
                    onChange={(e) => setDraftConfig({ ...draftConfig, enabled: e.target.checked })}
                  />
                  Enable daily scheduled housekeeping
                </label>
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.cleanUnusedUploads}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, cleanUnusedUploads: e.target.checked })
                    }
                  />
                  Clean orphaned upload files
                </label>
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.vacuumEnabled}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, vacuumEnabled: e.target.checked })
                    }
                  />
                  Run safe VACUUM (ANALYZE) maintenance
                </label>
              </div>
            </div>
          )}

          {/* Database Table Row Counts & Recent Housekeeping Runs */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-3">
              <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                Table Row Counts
              </h3>
              <div className="divide-y divide-white/10 text-xs">
                {health.database.tables.map((tbl) => (
                  <div key={tbl.table} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-300">{tbl.table}</span>
                    <span className="tabular-nums text-slate-200">
                      {tbl.rows.toLocaleString()}
                      {tbl.totalBytes !== null ? (
                        <span className="text-slate-500 ml-2">({formatBytes(tbl.totalBytes)})</span>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="xl:col-span-2 p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-3">
              <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                Recent Housekeeping Runs
              </h3>
              {health.housekeeping.recentRuns.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No housekeeping runs recorded yet. Runs execute automatically once daily in Africa/Kigali or when triggered manually.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-400 border-b border-white/10">
                        <th className="py-2 pr-3 font-medium">Executed (Kigali)</th>
                        <th className="py-2 pr-3 font-medium">Trigger</th>
                        <th className="py-2 pr-3 font-medium">Archived</th>
                        <th className="py-2 pr-3 font-medium">Transient Purged</th>
                        <th className="py-2 pr-3 font-medium">Uploads</th>
                        <th className="py-2 font-medium text-right">Duration</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/10">
                      {health.housekeeping.recentRuns.slice(0, 8).map((run) => (
                        <tr key={run.id} className="text-slate-300">
                          <td className="py-2 pr-3 whitespace-nowrap text-[11px]">
                            {formatKigaliDateTime(run.startedAt)}
                          </td>
                          <td className="py-2 pr-3 text-[11px] capitalize">
                            {run.triggerType} ·{' '}
                            <span
                              className={
                                run.status === 'completed' ? 'text-emerald-400' : 'text-red-400'
                              }
                            >
                              {run.status}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-[11px] tabular-nums">
                            {run.draftsArchived} drafts · {run.duplicateDraftsArchived} dupes ·{' '}
                            {run.failedDraftsArchived} failed · {run.articlesArchived} articles
                          </td>
                          <td className="py-2 pr-3 text-[11px] tabular-nums">
                            {run.expiredSessionsDeleted} sess · {run.expiredOauthStatesDeleted} oauth ·{' '}
                            {run.staleLocksDeleted} locks
                          </td>
                          <td className="py-2 pr-3 text-[11px] tabular-nums">
                            {run.uploadsDeleted}/{run.uploadsScanned} ({formatBytes(run.bytesReclaimed)})
                          </td>
                          <td className="py-2 text-right text-[11px] tabular-nums">
                            {run.durationMs}ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Archive Browser & Restore */}
          <div className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                  Archived Drafts &amp; Safe Restore ({archivedTotal})
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Aged or excess drafts are archived cleanly rather than destroyed and can be restored here.
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadHealthAndArchive(archiveSearch);
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={archiveSearch}
                  onChange={(e) => setArchiveSearch(e.target.value)}
                  placeholder="Filter archived drafts..."
                  className="px-2.5 py-1.5 text-xs bg-[#111827] border border-white/10 rounded text-white"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 text-xs text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded cursor-pointer"
                >
                  Search
                </button>
              </form>
            </div>

            {archivedPosts.length === 0 ? (
              <p className="text-xs text-slate-500">No archived posts match the current filter.</p>
            ) : (
              <div className="divide-y divide-white/10">
                {archivedPosts.map((item) => (
                  <div
                    key={item.id}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-white truncate">
                        {item.title || item.articleTitle || item.id}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {item.platform} · prev: {item.preArchiveStatus} · {item.editorialCategory}
                        {item.isRwanda ? ' · Rwanda' : ''} · reason: {item.archiveReason} · archived{' '}
                        {formatKigaliDateTime(item.archivedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={restoringId === item.id}
                      onClick={() => void handleRestorePost(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {restoringId === item.id ? 'Restoring...' : 'Restore'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
