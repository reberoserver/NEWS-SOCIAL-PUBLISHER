import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Database,
  Facebook,
  KeyRound,
  Linkedin,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Sparkles,
  UserCog,
  X,
  XCircle,
  Youtube,
} from 'lucide-react';
import type {
  AdminSettingGroup,
  AdminSettingKey,
  AdminSettingSummary,
  AdminSettingsResponse,
  DiagnosticServiceId,
  ServiceConnectionDiagnostic,
  SettingHealthStatus,
  SettingSource,
  SqliteInspectionResult,
} from '../../shared/types';
import { apiFetch } from '../lib/api';
import { formatKigaliDateTime } from '../utils/timezone';

interface AdminSettingsSectionProps {
  onSettingsChanged: () => Promise<void>;
}

const VERIFIED_LINKEDIN_VERSIONS = ['202611', '202604', '202603', '202602', '202601', '202512'];

const GROUP_META: Array<{
  id: AdminSettingGroup;
  title: string;
  subtitle: string;
  icon: typeof Server;
}> = [
  {
    id: 'runtime',
    title: 'Application URL & Database Storage',
    subtitle: 'Canonical OAuth callback origin and local SQLite persistence path.',
    icon: Database,
  },
  {
    id: 'linkedin',
    title: 'LinkedIn API & OAuth Credentials',
    subtitle: 'Personal profile publishing credentials and monthly API version header.',
    icon: Linkedin,
  },
  {
    id: 'meta',
    title: 'Meta Graph API (Facebook Pages & Instagram)',
    subtitle: 'Facebook App ID, App Secret, and Graph API version used by Facebook Pages & Instagram Business.',
    icon: Facebook,
  },
  {
    id: 'youtube',
    title: 'YouTube Data API v3 (Google OAuth 2.0)',
    subtitle: 'Google Cloud OAuth 2.0 client credentials for channel discovery and resumable video uploads.',
    icon: Youtube,
  },
  {
    id: 'tiktok',
    title: 'TikTok Login Kit & Content Posting API v2',
    subtitle: 'TikTok App Client Key and Client Secret for PKCE OAuth and chunked video publishing.',
    icon: Clapperboard,
  },
  {
    id: 'security',
    title: 'Cryptographic Keys & Session Security',
    subtitle: 'Session HMAC secret and KEK-wrapped AES-256-GCM OAuth token encryption key.',
    icon: KeyRound,
  },
  {
    id: 'services',
    title: 'AI & News+ Service Integrations',
    subtitle: 'Server-side Gemini editorial AI key and News+ article sync API endpoint.',
    icon: Sparkles,
  },
  {
    id: 'admin_access',
    title: 'Primary Administrator Access',
    subtitle: 'Primary administrator identity and salted scrypt login passcode.',
    icon: UserCog,
  },
];

function StatusIndicator({ status, label }: { status: SettingHealthStatus; label: string }) {
  switch (status) {
    case 'connected':
    case 'ready':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          {label}
        </span>
      );
    case 'restart_required':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap">
          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
          {label}
        </span>
      );
    case 'missing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {label}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          {label}
        </span>
      );
  }
}

function formatSourceLabel(source: SettingSource): string {
  switch (source) {
    case 'admin':
      return 'Source: Admin Dashboard';
    case 'env':
      return 'Source: Environment';
    case 'default':
      return 'Source: Default';
    default:
      return 'Source: Unconfigured';
  }
}

const CONFIRMATION_COPY: Partial<Record<AdminSettingKey, string>> = {
  APP_URL:
    'Changing APP_URL changes your OAuth redirect URLs for LinkedIn, Facebook, Instagram, YouTube, and TikTok. Ensure matching URLs are registered in each Developer Portal.',
  SQLITE_PATH:
    'I understand changing SQLITE_PATH requires an application restart and will point to a separate database file (existing posts/accounts will not appear unless copied).',
  SESSION_SECRET:
    'I understand rotating SESSION_SECRET immediately invalidates all previous active login sessions.',
  TOKEN_ENCRYPTION_KEY:
    'I understand changing TOKEN_ENCRYPTION_KEY will atomically decrypt and re-encrypt all stored OAuth tokens and secrets across every platform using the new key.',
};

const SAFE_BATCH_KEYS = new Set<AdminSettingKey>([
  'LINKEDIN_CLIENT_ID',
  'LINKEDIN_CLIENT_SECRET',
  'LINKEDIN_API_VERSION',
  'FACEBOOK_APP_ID',
  'FACEBOOK_APP_SECRET',
  'META_GRAPH_API_VERSION',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'TIKTOK_CLIENT_KEY',
  'TIKTOK_CLIENT_SECRET',
  'GEMINI_API_KEY',
  'NEWSPLUS_API_BASE',
  'ADMIN_EMAIL',
]);

export function AdminSettingsSection({ onSettingsChanged }: AdminSettingsSectionProps) {
  const [data, setData] = useState<AdminSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingKeys, setEditingKeys] = useState<Record<string, boolean>>({});
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [confirmChecks, setConfirmChecks] = useState<Record<string, boolean>>({});
  const [customLiVersionMode, setCustomLiVersionMode] = useState(false);

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savingBulk, setSavingBulk] = useState(false);
  const [testingService, setTestingService] = useState<string | null>(null);
  const [inspectingSqlite, setInspectingSqlite] = useState(false);
  const [candidateSqliteInfo, setCandidateSqliteInfo] = useState<SqliteInspectionResult | null>(null);

  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadAdminSettings = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiFetch<AdminSettingsResponse>('/api/admin/settings');
      setData(payload);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to load Admin Settings.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminSettings();
  }, [loadAdminSettings]);

  const startEdit = (item: AdminSettingSummary) => {
    setBanner(null);
    setEditingKeys((prev) => ({ ...prev, [item.key]: true }));
    setDraftValues((prev) => ({
      ...prev,
      [item.key]: item.isSecret ? '' : item.value,
    }));
    setConfirmChecks((prev) => ({ ...prev, [item.key]: false }));
    if (item.key === 'LINKEDIN_API_VERSION') {
      setCustomLiVersionMode(!VERIFIED_LINKEDIN_VERSIONS.includes(item.value));
    }
    if (item.key === 'SQLITE_PATH') {
      setCandidateSqliteInfo(null);
    }
  };

  const cancelEdit = (key: AdminSettingKey) => {
    setEditingKeys((prev) => ({ ...prev, [key]: false }));
    setDraftValues((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setConfirmChecks((prev) => ({ ...prev, [key]: false }));
    if (key === 'SQLITE_PATH') {
      setCandidateSqliteInfo(null);
    }
  };

  const handleInspectSqlite = async (candidatePath: string) => {
    setInspectingSqlite(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ inspection: SqliteInspectionResult }>(
        '/api/admin/settings/sqlite/inspect',
        {
          method: 'POST',
          body: JSON.stringify({ path: candidatePath }),
        },
      );
      setCandidateSqliteInfo(res.inspection);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to inspect SQLite path.',
      });
    } finally {
      setInspectingSqlite(false);
    }
  };

  const handleSaveSetting = async (
    item: AdminSettingSummary,
    options?: { generate?: boolean },
  ) => {
    setBanner(null);
    const value = (draftValues[item.key] ?? '').trim();

    if (!options?.generate && !value) {
      setBanner({
        type: 'error',
        message: item.isSecret
          ? `Enter a new ${item.key} value or click Cancel.`
          : `${item.key} cannot be empty.`,
      });
      return;
    }

    if (item.requiresConfirmation && !confirmChecks[item.key]) {
      setBanner({
        type: 'error',
        message: `Please confirm the warning for ${item.key} before saving.`,
      });
      return;
    }

    setSavingKey(item.key);
    try {
      const res = await apiFetch<
        AdminSettingsResponse & { message: string; pendingRestart?: boolean }
      >(`/api/admin/settings/${encodeURIComponent(item.key)}`, {
        method: 'PUT',
        body: JSON.stringify({
          value: options?.generate ? undefined : value,
          generate: Boolean(options?.generate),
          confirmSwitch: Boolean(confirmChecks[item.key]),
        }),
      });
      setData({
        settings: res.settings,
        services: res.services,
        environment: res.environment,
        sqliteInspection: res.sqliteInspection,
        restartRequiredKeys: res.restartRequiredKeys,
      });
      cancelEdit(item.key);
      setBanner({ type: 'success', message: res.message });
      await onSettingsChanged();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Failed to update ${item.key}.`,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleResetSetting = async (item: AdminSettingSummary) => {
    setBanner(null);
    setSavingKey(item.key);
    try {
      const res = await apiFetch<AdminSettingsResponse & { message: string }>(
        `/api/admin/settings/${encodeURIComponent(item.key)}/reset`,
        { method: 'POST' },
      );
      setData({
        settings: res.settings,
        services: res.services,
        environment: res.environment,
        sqliteInspection: res.sqliteInspection,
        restartRequiredKeys: res.restartRequiredKeys,
      });
      cancelEdit(item.key);
      setBanner({ type: 'success', message: res.message });
      await onSettingsChanged();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Failed to reset ${item.key}.`,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleBulkSaveSafeEdits = async () => {
    if (!data) return;
    const updates: Partial<Record<AdminSettingKey, string>> = {};
    for (const s of data.settings) {
      if (!editingKeys[s.key] || !SAFE_BATCH_KEYS.has(s.key)) continue;
      const val = (draftValues[s.key] ?? '').trim();
      if (val) updates[s.key] = val;
    }
    const keys = Object.keys(updates) as AdminSettingKey[];
    if (keys.length === 0) return;

    setSavingBulk(true);
    setBanner(null);
    try {
      const res = await apiFetch<AdminSettingsResponse & { message: string }>(
        '/api/admin/settings/bulk',
        {
          method: 'POST',
          body: JSON.stringify({ updates }),
        },
      );
      setData({
        settings: res.settings,
        services: res.services,
        environment: res.environment,
        sqliteInspection: res.sqliteInspection,
        restartRequiredKeys: res.restartRequiredKeys,
      });
      for (const k of keys) cancelEdit(k);
      setBanner({ type: 'success', message: res.message });
      await onSettingsChanged();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Batch save failed.',
      });
    } finally {
      setSavingBulk(false);
    }
  };

  const handleTestService = async (
    service: Exclude<DiagnosticServiceId, 'database'>,
    overridePayload?: Record<string, string>,
  ) => {
    setTestingService(service);
    setBanner(null);
    try {
      const res = await apiFetch<
        AdminSettingsResponse & { diagnostic: ServiceConnectionDiagnostic }
      >(`/api/admin/test/${service}`, {
        method: 'POST',
        body: JSON.stringify(overridePayload ?? {}),
      });
      setData({
        settings: res.settings,
        services: res.services,
        environment: res.environment,
        sqliteInspection: res.sqliteInspection,
        restartRequiredKeys: res.restartRequiredKeys,
      });
      const okDiag =
        res.diagnostic.status === 'connected' || res.diagnostic.status === 'ready';
      setBanner({
        type: okDiag ? 'success' : 'error',
        message: res.diagnostic.message,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Connection test for ${service} failed.`,
      });
    } finally {
      setTestingService(null);
    }
  };

  const openSafeBatchCount = (data?.settings ?? []).filter(
    (s) =>
      editingKeys[s.key] &&
      SAFE_BATCH_KEYS.has(s.key) &&
      (draftValues[s.key] ?? '').trim().length > 0,
  ).length;

  if (loading && !data) {
    return (
      <section className="bg-[#111827] border border-white/10 rounded-xl p-6 text-xs text-slate-400">
        Loading Environment &amp; Admin Settings...
      </section>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Feedback banner */}
      {banner && (
        <div
          role="status"
          className={`text-xs px-4 py-3 rounded-lg border ${
            banner.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
              : 'bg-red-950/40 border-red-500/30 text-red-300'
          }`}
        >
          {banner.message}
        </div>
      )}

      {/* Restart Required Warning Banner */}
      {data.restartRequiredKeys.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-950/35 border border-amber-500/35 flex flex-wrap items-start gap-3 text-xs text-amber-200">
          <RefreshCw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-amber-100">
              Application restart required ({data.restartRequiredKeys.join(', ')})
            </p>
            <p className="text-amber-200/85 leading-relaxed">
              Active SQLite file remains{' '}
              <code className="font-mono">{data.environment.activeSqlitePath}</code> until restart.
              Staged path:{' '}
              <code className="font-mono">{data.environment.configuredSqlitePath}</code>.
            </p>
          </div>
        </div>
      )}

      {/* Service Connections & Environment Overview */}
      <section className="bg-[#111827] border border-white/10 rounded-xl p-4 sm:p-6 space-y-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <Activity className="w-4 h-4 text-blue-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white">
                Environment &amp; Service Connections
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 break-all">
                {data.environment.nodeVersion} · {data.environment.databaseDialect.toUpperCase()} ·
                API v{data.environment.linkedinApiVersion} ·{' '}
                {data.environment.readyForProduction
                  ? 'Production checks passing'
                  : 'Configuration review recommended'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadAdminSettings()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.services.map((svc) => (
            <div
              key={svc.service}
              className="p-4 rounded-lg bg-[#090d16] border border-white/10 space-y-3 min-w-0"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white truncate">{svc.label}</p>
                  <p className="text-xs text-slate-400 mt-0.5 leading-relaxed break-words">
                    {svc.message}
                  </p>
                </div>
                <StatusIndicator status={svc.status} label={svc.statusLabel} />
              </div>

              {/* 4 explicit diagnostic dimensions */}
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Config Saved</span>
                  <span className={svc.configSaved ? 'text-emerald-400' : 'text-amber-400'}>
                    {svc.configSaved ? 'Yes' : 'No'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Config Valid</span>
                  <span className={svc.configValid ? 'text-emerald-400' : 'text-red-400'}>
                    {svc.configValid ? 'Valid' : 'Invalid'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Reachable</span>
                  <span
                    className={
                      svc.serviceReachable === true
                        ? 'text-emerald-400'
                        : svc.serviceReachable === false
                          ? 'text-red-400'
                          : 'text-slate-400'
                    }
                  >
                    {svc.serviceReachable === true
                      ? `Yes${svc.latencyMs !== null ? ` (${svc.latencyMs}ms)` : ''}`
                      : svc.serviceReachable === false
                        ? 'Failed'
                        : 'Untested'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Account</span>
                  <span
                    className={
                      svc.accountConnected === true
                        ? 'text-emerald-400'
                        : svc.accountConnected === false
                          ? 'text-amber-400'
                          : 'text-slate-500'
                    }
                  >
                    {svc.accountConnected === true
                      ? 'Connected'
                      : svc.accountConnected === false
                        ? 'Disconnected'
                        : 'N/A'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 font-mono truncate">
                  {svc.checkedAt
                    ? `Checked: ${formatKigaliDateTime(svc.checkedAt)}`
                    : 'Not live-tested yet'}
                </span>
                {svc.service !== 'database' && (
                  <button
                    type="button"
                    disabled={testingService === svc.service}
                    onClick={() =>
                      void handleTestService(svc.service as Exclude<DiagnosticServiceId, 'database'>)
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-md cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${testingService === svc.service ? 'animate-spin' : ''}`}
                    />
                    {testingService === svc.service ? 'Testing...' : 'Test Connection'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Editable Admin Settings Section */}
      <section className="bg-[#111827] border border-white/10 rounded-xl p-4 sm:p-6 space-y-6 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <Server className="w-4 h-4 text-blue-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white">
                Admin Runtime &amp; Secrets Configuration
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Admin Dashboard values override environment defaults. Secrets are encrypted at rest
                using AES-256-GCM and never returned in plaintext.
              </p>
            </div>
          </div>

          {openSafeBatchCount >= 2 && (
            <button
              type="button"
              disabled={savingBulk}
              onClick={() => void handleBulkSaveSafeEdits()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg cursor-pointer shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              {savingBulk ? 'Saving...' : `Save ${openSafeBatchCount} Open Edits`}
            </button>
          )}
        </div>

        <div className="space-y-6">
          {GROUP_META.map((group) => {
            const GroupIcon = group.icon;
            const groupItems = data.settings.filter((s) => s.group === group.id);
            if (groupItems.length === 0) return null;

            return (
              <div
                key={group.id}
                className="rounded-xl border border-white/10 bg-[#090d16]/70 p-4 sm:p-5 space-y-4 min-w-0"
              >
                <div className="flex items-start gap-2.5 pb-3 border-b border-white/10">
                  <GroupIcon className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-white">{group.title}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{group.subtitle}</p>
                  </div>
                </div>

                <div className="divide-y divide-white/10">
                  {groupItems.map((item) => {
                    const isEditing = Boolean(editingKeys[item.key]);
                    const draft = draftValues[item.key] ?? '';
                    const isSaving = savingKey === item.key;
                    const confirmMessage = CONFIRMATION_COPY[item.key];

                    return (
                      <div key={item.key} className="py-4 first:pt-1 last:pb-1 space-y-3 min-w-0">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-white">{item.label}</span>
                              <StatusIndicator status={item.status} label={item.statusLabel} />
                            </div>
                            <p className="text-xs text-slate-400 leading-relaxed">
                              {item.description}
                            </p>
                          </div>

                          {!isEditing && (
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              {item.canGenerate && (
                                <button
                                  type="button"
                                  onClick={() => startEdit(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-md cursor-pointer"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                  Rotate / Replace
                                </button>
                              )}
                              {!item.canGenerate && (
                                <button
                                  type="button"
                                  onClick={() => startEdit(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
                                >
                                  {item.isSecret ? (
                                    <>
                                      <Lock className="w-3.5 h-3.5" />
                                      Replace Secret
                                    </>
                                  ) : (
                                    <>
                                      <Pencil className="w-3.5 h-3.5" />
                                      Edit
                                    </>
                                  )}
                                </button>
                              )}
                              {item.canReset && (
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => void handleResetSetting(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer disabled:opacity-50"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  Reset
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Read-only summary line */}
                        {!isEditing && (
                          <div className="p-3 rounded-lg bg-[#111827] border border-white/10 space-y-1.5 text-xs min-w-0">
                            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                              <code className="font-mono text-slate-200 break-all">
                                {item.isSecret
                                  ? item.maskedValue
                                  : item.value || '(runtime fallback)'}
                              </code>
                              <span className="text-[11px] font-mono text-slate-400">
                                {formatSourceLabel(item.source)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 break-words">
                              {item.validationMessage}
                            </p>
                            {item.updatedAt && (
                              <p className="text-[11px] text-slate-500 font-mono">
                                Last updated: {formatKigaliDateTime(item.updatedAt)}
                                {item.updatedBy ? ` by ${item.updatedBy}` : ''}
                              </p>
                            )}
                          </div>
                        )}

                        {/* Edit / Replace Mode */}
                        {isEditing && (
                          <div className="p-3.5 rounded-lg bg-[#111827] border border-blue-500/30 space-y-3 text-xs">
                            {item.key === 'LINKEDIN_API_VERSION' ? (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  {!customLiVersionMode ? (
                                    <select
                                      aria-label="Select LinkedIn API Version"
                                      value={
                                        VERIFIED_LINKEDIN_VERSIONS.includes(draft)
                                          ? draft
                                          : '202611'
                                      }
                                      onChange={(e) =>
                                        setDraftValues((prev) => ({
                                          ...prev,
                                          [item.key]: e.target.value,
                                        }))
                                      }
                                      className="flex-1 min-w-[200px] px-3 py-2 bg-[#090d16] border border-white/15 rounded-lg text-white font-mono"
                                    >
                                      {VERIFIED_LINKEDIN_VERSIONS.map((v) => (
                                        <option key={v} value={v}>
                                          {v} (Verified Monthly Release)
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      type="text"
                                      value={draft}
                                      onChange={(e) =>
                                        setDraftValues((prev) => ({
                                          ...prev,
                                          [item.key]: e.target.value,
                                        }))
                                      }
                                      placeholder="YYYYMM (e.g. 202611)"
                                      className="flex-1 min-w-[200px] px-3 py-2 bg-[#090d16] border border-white/15 rounded-lg text-white font-mono"
                                    />
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setCustomLiVersionMode((v) => !v)}
                                    className="px-2.5 py-2 text-xs text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg cursor-pointer"
                                  >
                                    {customLiVersionMode ? 'Use Verified List' : 'Enter Custom YYYYMM'}
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <input
                                  type={item.isSecret ? 'password' : 'text'}
                                  autoComplete="new-password"
                                  aria-label={item.label}
                                  value={draft}
                                  onChange={(e) =>
                                    setDraftValues((prev) => ({
                                      ...prev,
                                      [item.key]: e.target.value,
                                    }))
                                  }
                                  placeholder={
                                    item.key === 'TOKEN_ENCRYPTION_KEY'
                                      ? 'Enter 64-char hex or 32-byte base64 key (or click Generate & Rotate)'
                                      : item.key === 'SESSION_SECRET'
                                        ? 'Enter 32+ character secret (or click Generate & Rotate)'
                                        : item.key === 'ADMIN_PASSCODE'
                                          ? 'Enter new 8+ character passcode'
                                          : item.isSecret
                                            ? `Enter new ${item.key}`
                                            : `Enter ${item.key}`
                                  }
                                  className="w-full px-3 py-2 bg-[#090d16] border border-white/15 rounded-lg text-white font-mono"
                                />
                              </div>
                            )}

                            {/* SQLITE_PATH Pre-Save Inspection */}
                            {item.key === 'SQLITE_PATH' && (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={inspectingSqlite || !draft.trim()}
                                    onClick={() => void handleInspectSqlite(draft)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-md cursor-pointer disabled:opacity-50"
                                  >
                                    <Database className="w-3.5 h-3.5" />
                                    {inspectingSqlite ? 'Inspecting...' : 'Inspect Target Path'}
                                  </button>
                                  <span className="text-[11px] text-slate-400 font-mono">
                                    Active DB: {data.environment.activeSqlitePath}
                                  </span>
                                </div>

                                {candidateSqliteInfo && (
                                  <div
                                    className={`p-2.5 rounded-md border text-[11px] space-y-1 ${
                                      candidateSqliteInfo.valid
                                        ? 'bg-[#090d16] border-white/10 text-slate-300'
                                        : 'bg-red-950/35 border-red-500/30 text-red-200'
                                    }`}
                                  >
                                    <p className="font-mono break-all">
                                      Resolved: {candidateSqliteInfo.resolvedPath || 'Invalid'}
                                    </p>
                                    <p>
                                      File exists: {candidateSqliteInfo.fileExists ? `Yes (${candidateSqliteInfo.sizeBytes} bytes)` : 'No'} ·
                                      Parent dir exists: {candidateSqliteInfo.parentDirExists ? 'Yes' : 'No'} ·
                                      Writable: {candidateSqliteInfo.writable ? 'Yes' : 'No'}
                                    </p>
                                    <p className="text-amber-300">{candidateSqliteInfo.warning}</p>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Confirmation Warning Checkbox */}
                            {confirmMessage && (
                              <label className="flex items-start gap-2.5 p-2.5 rounded-md bg-amber-950/30 border border-amber-500/25 text-amber-200 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(confirmChecks[item.key])}
                                  onChange={(e) =>
                                    setConfirmChecks((prev) => ({
                                      ...prev,
                                      [item.key]: e.target.checked,
                                    }))
                                  }
                                  className="mt-0.5"
                                />
                                <span className="leading-relaxed">{confirmMessage}</span>
                              </label>
                            )}

                            {/* Edit Actions */}
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => void handleSaveSetting(item)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-md cursor-pointer"
                              >
                                <Save className="w-3.5 h-3.5" />
                                {isSaving ? 'Saving...' : 'Save'}
                              </button>

                              {item.canGenerate && (
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => void handleSaveSetting(item, { generate: true })}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 disabled:opacity-50 rounded-md cursor-pointer"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                  Generate &amp; Rotate
                                </button>
                              )}

                              {item.key === 'GEMINI_API_KEY' && (
                                <button
                                  type="button"
                                  disabled={testingService === 'gemini'}
                                  onClick={() =>
                                    void handleTestService(
                                      'gemini',
                                      draft.trim() ? { apiKey: draft.trim() } : undefined,
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-md cursor-pointer disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`w-3.5 h-3.5 ${testingService === 'gemini' ? 'animate-spin' : ''}`}
                                  />
                                  {draft.trim() ? 'Test Entered Key' : 'Test Saved Key'}
                                </button>
                              )}

                              {item.key === 'NEWSPLUS_API_BASE' && (
                                <button
                                  type="button"
                                  disabled={testingService === 'newsplus'}
                                  onClick={() =>
                                    void handleTestService(
                                      'newsplus',
                                      draft.trim() ? { baseUrl: draft.trim() } : undefined,
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 rounded-md cursor-pointer disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`w-3.5 h-3.5 ${testingService === 'newsplus' ? 'animate-spin' : ''}`}
                                  />
                                  Test Endpoint
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => cancelEdit(item.key)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
