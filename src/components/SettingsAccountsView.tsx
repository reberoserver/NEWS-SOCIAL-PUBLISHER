import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  UserPlus,
} from 'lucide-react';
import { getPlatformSpec, isValidSocialPlatform, type PlatformSpec } from '../../shared/platforms';
import type {
  AppSettingsMap,
  ServiceConnectionDiagnostic,
  SocialAccountSummary,
  SocialPlatform,
  UserRole,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch, isTrustedOAuthOrigin } from '../lib/api';
import { formatKigaliDateTime } from '../utils/timezone';
import { AdminSettingsSection } from './AdminSettingsSection';
import { HousekeepingHealthPanel } from './HousekeepingHealthPanel';
import { PlatformIcon } from './PlatformBadge';
import { AccountStatusText } from './StatusText';

interface PlatformInfoPayload {
  spec: PlatformSpec;
  configured: boolean;
  redirectUri: string;
  accountsCount: number;
  connectedCount: number;
  publicPublishingAllowed: boolean;
  auditStatusNote: string;
}

interface SettingsAccountsViewProps {
  user: WorkspaceUser;
  accounts: SocialAccountSummary[];
  settings: AppSettingsMap | null;
  onRefreshAll: () => Promise<void>;
}

export function SettingsAccountsView({
  user,
  accounts,
  settings,
  onRefreshAll,
}: SettingsAccountsViewProps) {
  const isAdmin = user.role === 'admin';
  const [platformsInfo, setPlatformsInfo] = useState<PlatformInfoPayload[]>([]);
  const [teamUsers, setTeamUsers] = useState<WorkspaceUser[]>([]);
  const [localSettings, setLocalSettings] = useState<AppSettingsMap | null>(settings);

  const [connectingPlatform, setConnectingPlatform] = useState<SocialPlatform | null>(null);
  const [testingPlatform, setTestingPlatform] = useState<SocialPlatform | null>(null);
  const [copiedPlatformUri, setCopiedPlatformUri] = useState<SocialPlatform | null>(null);
  const [expandedGuides, setExpandedGuides] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('editor');

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  const loadConfigAndUsers = useCallback(() => {
    apiFetch<{ platforms: PlatformInfoPayload[] }>('/api/platforms')
      .then((res) => setPlatformsInfo(res.platforms))
      .catch(() => {});
    if (isAdmin) {
      apiFetch<{ users: WorkspaceUser[] }>('/api/users')
        .then((res) => setTeamUsers(res.users))
        .catch(() => {});
    }
  }, [isAdmin]);

  useEffect(() => {
    loadConfigAndUsers();
  }, [loadConfigAndUsers]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      const msgPlatform: SocialPlatform = isValidSocialPlatform(event.data?.platform)
        ? event.data.platform
        : 'linkedin';
      const label = getPlatformSpec(msgPlatform).label;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnectingPlatform(null);
        setFeedback({ type: 'success', message: `${label} account(s) connected securely.` });
        loadConfigAndUsers();
        void onRefreshAll();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnectingPlatform(null);
        setFeedback({
          type: 'error',
          message: String(event.data?.error || `${label} authorization failed.`),
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onRefreshAll, loadConfigAndUsers]);

  const handleConnectPlatform = async (platform: SocialPlatform) => {
    const spec = getPlatformSpec(platform);
    setFeedback(null);
    setConnectingPlatform(platform);
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/oauth/${platform}/auth-url`);
      const popup = window.open(url, `${platform}_oauth_popup`, 'width=640,height=740');
      if (!popup) {
        setConnectingPlatform(null);
        setFeedback({
          type: 'error',
          message: 'Popup was blocked by your browser. Please allow popups for this site and retry.',
        });
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnectingPlatform(null);
        loadConfigAndUsers();
        await onRefreshAll();
      }, 500);
    } catch (err) {
      setConnectingPlatform(null);
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : `Unable to start ${spec.label} OAuth.`,
      });
    }
  };

  const handleDisconnect = async (account: SocialAccountSummary) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/accounts/${account.id}/disconnect`, { method: 'POST' });
      loadConfigAndUsers();
      await onRefreshAll();
      setFeedback({
        type: 'success',
        message: `${account.displayName} (${getPlatformSpec(account.platform).label}) disconnected and tokens cleared.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Disconnect failed' });
    }
  };

  const handleTestPlatform = async (platform: SocialPlatform) => {
    const spec = getPlatformSpec(platform);
    setFeedback(null);
    setTestingPlatform(platform);
    try {
      const res = await apiFetch<{ diagnostic: ServiceConnectionDiagnostic }>(
        `/api/admin/test/${platform}`,
        { method: 'POST' },
      );
      const okDiag =
        res.diagnostic.status === 'connected' || res.diagnostic.status === 'ready';
      setFeedback({
        type: okDiag ? 'success' : 'error',
        message: res.diagnostic.message,
      });
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : `${spec.label} connection test failed`,
      });
    } finally {
      setTestingPlatform(null);
    }
  };

  const handleSaveSettings = async () => {
    if (!localSettings) return;
    setFeedback(null);
    try {
      const res = await apiFetch<{ settings: AppSettingsMap }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(localSettings),
      });
      setLocalSettings(res.settings);
      await onRefreshAll();
      setFeedback({ type: 'success', message: 'Governance & automation policies saved.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Save failed' });
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiFetch<{ user: WorkspaceUser }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPassword,
          role: newUserRole,
        }),
      });
      setTeamUsers((prev) => [...prev, res.user]);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setFeedback({ type: 'success', message: `Added ${res.user.email} (${res.user.role}).` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Could not add user' });
    }
  };

  const handleToggleUserRole = async (target: WorkspaceUser, nextRole: UserRole) => {
    try {
      await apiFetch(`/api/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setTeamUsers((prev) => prev.map((u) => (u.id === target.id ? { ...u, role: nextRole } : u)));
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Update failed' });
    }
  };

  const handleToggleUserActive = async (target: WorkspaceUser) => {
    const nextActive = !target.active;
    try {
      await apiFetch(`/api/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: nextActive }),
      });
      setTeamUsers((prev) => prev.map((u) => (u.id === target.id ? { ...u, active: nextActive } : u)));
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Update failed' });
    }
  };

  return (
    <div className="space-y-6">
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

      {/* Multi-Platform OAuth Channels & Setup Guides */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">
              Multi-Platform OAuth Channels &amp; Official API Compliance
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Connect and manage official OAuth 2.0 accounts for LinkedIn, Facebook Pages, Instagram Business, YouTube, and TikTok.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {platformsInfo.map((info) => {
            const p = info.spec.id;
            const pAccounts = accounts.filter((a) => a.platform === p);
            const hasConnected = pAccounts.some((a) => a.status === 'connected');
            const guideOpen = Boolean(expandedGuides[p]);

            return (
              <div
                key={p}
                className="bg-[#111827] border border-white/10 rounded-xl p-5 space-y-4 min-w-0"
              >
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-[#090d16] border border-white/10 flex items-center justify-center shrink-0">
                      <PlatformIcon platform={p} className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-white">{info.spec.label}</h3>
                        {info.configured ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                            <CheckCircle2 className="w-3 h-3" /> OAuth Ready
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                            <ShieldAlert className="w-3 h-3" /> Credentials Needed
                          </span>
                        )}
                        {!info.publicPublishingAllowed && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300">
                            <ShieldAlert className="w-3 h-3" /> Private Only (Unaudited)
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {info.spec.officialApiName}
                      </p>
                      {!info.publicPublishingAllowed && info.auditStatusNote && (
                        <p className="text-[11px] text-amber-300/90 mt-1 leading-snug">
                          {info.auditStatusNote}
                        </p>
                      )}
                    </div>
                  </div>

                  {isAdmin && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={testingPlatform === p}
                        onClick={() => void handleTestPlatform(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 disabled:opacity-50 rounded-md cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${testingPlatform === p ? 'animate-spin' : ''}`}
                        />
                        Test
                      </button>
                      <button
                        type="button"
                        disabled={connectingPlatform === p}
                        onClick={() => void handleConnectPlatform(p)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-md cursor-pointer"
                      >
                        {connectingPlatform === p
                          ? 'Authorizing...'
                          : hasConnected
                            ? 'Reconnect / Add'
                            : `Connect ${info.spec.shortLabel}`}
                      </button>
                    </div>
                  )}
                </div>

                {/* Connected Accounts List */}
                {pAccounts.length > 0 ? (
                  <div className="divide-y divide-white/10 border-t border-white/10">
                    {pAccounts.map((acc) => (
                      <div key={acc.id} className="py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-xs font-medium text-white truncate">
                              {acc.displayName}
                            </p>
                            <AccountStatusText status={acc.status} />
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-400 font-mono truncate">
                            {acc.accountType} · {acc.platformAccountId}
                            {acc.tokenExpiresAt
                              ? ` · Exp: ${formatKigaliDateTime(acc.tokenExpiresAt)}`
                              : ''}
                          </p>
                        </div>
                        {isAdmin && acc.status !== 'disconnected' && (
                          <button
                            type="button"
                            onClick={() => handleDisconnect(acc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 rounded-md shrink-0 cursor-pointer"
                          >
                            <Unplug className="w-3 h-3" />
                            Disconnect
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-[#090d16] border border-white/10 text-xs text-slate-400">
                    {info.configured
                      ? `OAuth credentials configured. Click Connect ${info.spec.shortLabel} to authorize.`
                      : `Set ${info.spec.label} client credentials in Admin Runtime & Secrets Configuration below before connecting.`}
                  </div>
                )}

                {/* OAuth Redirect URI + Collapsible Permissions/App Review */}
                <div className="pt-2 border-t border-white/10 space-y-2.5 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[11px] text-slate-400 shrink-0">Redirect URI:</span>
                    <code className="flex-1 min-w-0 px-2.5 py-1 bg-[#090d16] border border-white/10 rounded font-mono text-[11px] text-blue-300 truncate">
                      {info.redirectUri}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(info.redirectUri);
                        setCopiedPlatformUri(p);
                        setTimeout(() => setCopiedPlatformUri(null), 2000);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 bg-white/5 hover:bg-white/10 border border-white/10 rounded text-[11px] text-slate-200 cursor-pointer shrink-0"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedPlatformUri === p ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGuides((prev) => ({ ...prev, [p]: !prev[p] }))
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white cursor-pointer"
                    >
                      {guideOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      {guideOpen
                        ? 'Hide App Review, Scopes & Restrictions'
                        : 'Show App Review, Scopes & Restrictions'}
                    </button>
                    <a
                      href={info.spec.developerPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300"
                    >
                      Developer Portal <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {guideOpen && (
                    <div className="p-3 rounded-lg bg-[#090d16] border border-white/10 space-y-2 text-[11px] text-slate-300 leading-relaxed">
                      <div>
                        <span className="font-semibold text-white">Required Scopes: </span>
                        <code className="font-mono text-blue-300 break-all">
                          {info.spec.requiredScopes.join(', ')}
                        </code>
                      </div>
                      <div>
                        <span className="font-semibold text-amber-300">App Review &amp; Audit: </span>
                        <span className="text-slate-300">{info.spec.appReviewNotes}</span>
                      </div>
                      <div>
                        <span className="font-semibold text-white">API Restrictions:</span>
                        <ul className="mt-1 space-y-1 text-slate-400 list-disc list-inside">
                          {info.spec.publishingRestrictions.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Editorial Governance & Automation Policy */}
      {isAdmin && localSettings && (
        <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-4 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-400" />
              <h2 className="text-base font-semibold text-white">Governance &amp; Automation Policy</h2>
            </div>
            <button
              type="button"
              onClick={handleSaveSettings}
              className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
            >
              Save Policy
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#090d16] border border-white/10 cursor-pointer">
              <input
                type="checkbox"
                checked={localSettings.require_approval_for_all}
                onChange={(e) =>
                  setLocalSettings({ ...localSettings, require_approval_for_all: e.target.checked })
                }
                className="mt-0.5"
              />
              <div>
                <p className="font-medium text-white">Require Admin approval for all posts</p>
                <p className="text-slate-400 mt-0.5">
                  Blocks publishing or scheduling on any platform until an Admin approves the draft.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#090d16] border border-white/10 cursor-pointer">
              <input
                type="checkbox"
                checked={localSettings.require_approval_for_ai}
                onChange={(e) =>
                  setLocalSettings({ ...localSettings, require_approval_for_ai: e.target.checked })
                }
                className="mt-0.5"
              />
              <div>
                <p className="font-medium text-white">Enforce review for legacy &amp; automated drafts</p>
                <p className="text-slate-400 mt-0.5">
                  Requires manual Admin sign-off on any draft flagged for editorial review before publishing.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#090d16] border border-white/10 cursor-pointer">
              <input
                type="checkbox"
                checked={localSettings.auto_fetch_newsplus}
                onChange={(e) =>
                  setLocalSettings({ ...localSettings, auto_fetch_newsplus: e.target.checked })
                }
                className="mt-0.5"
              />
              <div>
                <p className="font-medium text-white">Auto-sync News+ articles in background</p>
                <p className="text-slate-400 mt-0.5">
                  Polls https://newsplus.ink/api/articles every 30 minutes and deduplicates by article ID.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#090d16] border border-white/10 cursor-pointer">
              <input
                type="checkbox"
                checked={localSettings.auto_draft_top_articles}
                onChange={(e) =>
                  setLocalSettings({ ...localSettings, auto_draft_top_articles: e.target.checked })
                }
                className="mt-0.5"
              />
              <div>
                <p className="font-medium text-white">Auto-create drafts from new articles</p>
                <p className="text-slate-400 mt-0.5">
                  Saves new stories as drafts only — still requires Admin approval before publishing.
                </p>
              </div>
            </label>
          </div>
        </section>
      )}

      {/* Team RBAC Management */}
      {isAdmin && (
        <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-white/10">
            <UserPlus className="w-4 h-4 text-blue-400" />
            <h2 className="text-base font-semibold text-white">Team Access &amp; Roles (RBAC)</h2>
          </div>

          <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <input
              type="text"
              required
              value={newUserName}
              onChange={(e) => setNewUserName(e.target.value)}
              placeholder="Full Name"
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white"
            />
            <input
              type="email"
              required
              value={newUserEmail}
              onChange={(e) => setNewUserEmail(e.target.value)}
              placeholder="Email address"
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white"
            />
            <input
              type="password"
              required
              minLength={8}
              value={newUserPassword}
              onChange={(e) => setNewUserPassword(e.target.value)}
              placeholder="Temp password (8+ chars)"
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white"
            />
            <select
              aria-label="New user role"
              value={newUserRole}
              onChange={(e) => setNewUserRole(e.target.value as UserRole)}
              className="px-3 py-2 text-xs bg-[#090d16] border border-white/10 rounded-lg text-white"
            >
              <option value="editor">Editor (Draft &amp; Schedule)</option>
              <option value="viewer">Viewer (Read-Only)</option>
              <option value="admin">Admin (Approve &amp; Publish)</option>
            </select>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
            >
              Add Member
            </button>
          </form>

          <div className="divide-y divide-white/10 border-t border-white/10">
            {teamUsers.map((member) => (
              <div key={member.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <p className="font-medium text-white">
                    {member.name} {!member.active && <span className="text-red-400">(Disabled)</span>}
                  </p>
                  <p className="text-slate-400">{member.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`Role for ${member.email}`}
                    disabled={member.id === user.id}
                    value={member.role}
                    onChange={(e) => handleToggleUserRole(member, e.target.value as UserRole)}
                    className="px-2.5 py-1.5 bg-[#090d16] border border-white/10 rounded-md text-slate-200 disabled:opacity-50"
                  >
                    <option value="admin">Admin</option>
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                  </select>
                  {member.id !== user.id && (
                    <button
                      type="button"
                      onClick={() => handleToggleUserActive(member)}
                      className={`px-2.5 py-1.5 rounded-md border cursor-pointer ${
                        member.active
                          ? 'text-red-300 border-red-500/25 bg-red-500/10 hover:bg-red-500/20'
                          : 'text-emerald-300 border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20'
                      }`}
                    >
                      {member.active ? 'Disable' : 'Enable'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* System Health, Cache & Automated Housekeeping */}
      {isAdmin && <HousekeepingHealthPanel onDataChanged={onRefreshAll} />}

      {/* Editable Admin Settings & Service Connections */}
      {isAdmin && (
        <AdminSettingsSection
          onSettingsChanged={async () => {
            loadConfigAndUsers();
            await onRefreshAll();
          }}
        />
      )}
    </div>
  );
}
