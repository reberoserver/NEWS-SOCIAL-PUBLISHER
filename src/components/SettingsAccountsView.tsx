import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, ExternalLink, Linkedin, Server, ShieldCheck, Unplug, UserPlus } from 'lucide-react';
import type {
  AppSettingsMap,
  SocialAccountSummary,
  UserRole,
  WorkspaceUser,
} from '../../shared/types';
import { apiFetch, isTrustedOAuthOrigin } from '../lib/api';
import { formatKigaliDateTime } from '../utils/timezone';
import { AccountStatusText } from './StatusText';

interface LinkedInConfigInfo {
  configured: boolean;
  redirectUri: string;
  apiVersion: string;
  scopes: string[];
  targetProfileUrl: string;
}

interface EnvStatusReport {
  readyForProduction: boolean;
  nodeVersion: string;
  databaseDialect: 'postgres' | 'sqlite';
  linkedinConfigured: boolean;
  geminiConfigured: boolean;
  appUrl: string;
  linkedinApiVersion: string;
  newsplusApiBase: string;
  warnings: string[];
  checks: Array<{
    key: string;
    requiredFor: string;
    configured: boolean;
    valid: boolean;
    note: string;
  }>;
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
  const [config, setConfig] = useState<LinkedInConfigInfo | null>(null);
  const [envStatus, setEnvStatus] = useState<EnvStatusReport | null>(null);
  const [teamUsers, setTeamUsers] = useState<WorkspaceUser[]>([]);
  const [localSettings, setLocalSettings] = useState<AppSettingsMap | null>(settings);

  const [connecting, setConnecting] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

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

  useEffect(() => {
    apiFetch<LinkedInConfigInfo>('/api/linkedin/config')
      .then(setConfig)
      .catch(() => {});
    if (isAdmin) {
      apiFetch<{ users: WorkspaceUser[] }>('/api/users')
        .then((res) => setTeamUsers(res.users))
        .catch(() => {});
      apiFetch<EnvStatusReport>('/api/system/env-status')
        .then(setEnvStatus)
        .catch(() => {});
    }
  }, [isAdmin]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setFeedback({ type: 'success', message: 'LinkedIn account connected securely.' });
        void onRefreshAll();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setFeedback({
          type: 'error',
          message: String(event.data?.error || 'LinkedIn authorization failed.'),
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onRefreshAll]);

  const handleConnectLinkedIn = async () => {
    setFeedback(null);
    setConnecting(true);
    try {
      const { url } = await apiFetch<{ url: string }>('/api/linkedin/auth-url');
      const popup = window.open(url, 'linkedin_oauth_popup', 'width=620,height=720');
      if (!popup) {
        setConnecting(false);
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
        setConnecting(false);
        await onRefreshAll();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to start LinkedIn OAuth.',
      });
    }
  };

  const handleDisconnect = async (accountId: string) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/accounts/${accountId}/disconnect`, { method: 'POST' });
      await onRefreshAll();
      setFeedback({ type: 'success', message: 'LinkedIn account disconnected and tokens cleared.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Disconnect failed' });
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

  const effectiveCallbackUri = `${window.location.origin}/auth/callback`;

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

      {/* LinkedIn OAuth Connection & Setup */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-[#111827] border border-white/10 rounded-xl p-4 sm:p-6 space-y-5 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-[#0A66C2]/15 border border-[#0A66C2]/30 flex items-center justify-center shrink-0">
                <Linkedin className="w-5 h-5 text-[#388bfd]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-white">Direct LinkedIn OAuth 2.0</h2>
                <p className="text-xs text-slate-400 break-all">
                  Target Profile: https://www.linkedin.com/in/musonijulius/
                </p>
              </div>
            </div>
            {isAdmin && (
              <button
                type="button"
                disabled={connecting}
                onClick={handleConnectLinkedIn}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                {connecting ? 'Waiting for LinkedIn...' : accounts.some((a) => a.status === 'connected') ? 'Reconnect LinkedIn' : 'Connect LinkedIn'}
              </button>
            )}
          </div>

          {!config?.configured && (
            <div className="p-3.5 rounded-lg bg-amber-950/30 border border-amber-500/25 text-xs text-amber-200 leading-relaxed">
              Server credentials <span className="font-mono">LINKEDIN_CLIENT_ID</span> and{' '}
              <span className="font-mono">LINKEDIN_CLIENT_SECRET</span> are not set yet. Add them in
              AI Studio Settings &gt; Secrets (or cPanel environment variables) before clicking Connect.
            </div>
          )}

          {accounts.length > 0 && (
            <div className="divide-y divide-white/10 border-t border-white/10">
              {accounts.map((acc) => (
                <div key={acc.id} className="py-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-white truncate">{acc.displayName}</p>
                      <AccountStatusText status={acc.status} />
                    </div>
                    <p className="mt-1 text-xs text-slate-400 font-mono truncate">
                      Member ID: {acc.platformAccountId} · Expires:{' '}
                      {acc.tokenExpiresAt ? formatKigaliDateTime(acc.tokenExpiresAt) : 'Unknown'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Scopes: {acc.scopes} · AES-256-GCM Encrypted
                    </p>
                  </div>
                  {isAdmin && acc.status !== 'disconnected' && (
                    <button
                      type="button"
                      onClick={() => handleDisconnect(acc.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 rounded-md shrink-0 cursor-pointer"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      Disconnect
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* LinkedIn Developer Requirements */}
        <section className="lg:col-span-6 bg-[#111827] border border-white/10 rounded-xl p-4 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white">LinkedIn Developer Portal Setup</h2>
            <a
              href="https://www.linkedin.com/developers/apps"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 shrink-0"
            >
              Developer Portal <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <div>
              <p className="font-medium text-white">1. Authorized Redirect URL</p>
              <div className="mt-1.5 flex items-center gap-2 min-w-0">
                <code className="flex-1 min-w-0 px-3 py-2 bg-[#090d16] border border-white/10 rounded-md font-mono text-[11px] text-blue-300 truncate">
                  {effectiveCallbackUri}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(effectiveCallbackUri);
                    setCopiedUri(true);
                    setTimeout(() => setCopiedUri(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md text-slate-200 cursor-pointer shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedUri ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <div>
              <p className="font-medium text-white">2. Required Self-Serve Products</p>
              <ul className="mt-1 space-y-1 text-slate-400 list-disc list-inside">
                <li>
                  <span className="text-slate-200">Share on LinkedIn</span> — grants{' '}
                  <code className="font-mono text-slate-200">w_member_social</code> for personal profile publishing via <code className="font-mono">/rest/posts</code> &amp; <code className="font-mono">/rest/images</code>.
                </li>
                <li>
                  <span className="text-slate-200">Sign In with LinkedIn using OpenID Connect</span> — grants{' '}
                  <code className="font-mono text-slate-200">openid profile email</code> for <code className="font-mono">/v2/userinfo</code>.
                </li>
              </ul>
            </div>

            <div>
              <p className="font-medium text-white">3. Future Company Pages (Phase 2)</p>
              <p className="mt-1 text-slate-400">
                Publishing to a LinkedIn Organization Page requires applying for LinkedIn&apos;s{' '}
                <span className="text-slate-200">Community Management API</span> (<code className="font-mono">w_organization_social</code>) with business verification.
              </p>
            </div>
          </div>
        </section>
      </div>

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
                  Blocks publishing or scheduling until an Admin explicitly approves the draft.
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
                <p className="font-medium text-white">Enforce review for AI-generated posts</p>
                <p className="text-slate-400 mt-0.5">
                  AI-generated drafts can never publish automatically without human sign-off.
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

      {/* Environment & Runtime Readiness */}
      {isAdmin && envStatus && (
        <section className="bg-[#111827] border border-white/10 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-400" />
              <h2 className="text-base font-semibold text-white">Environment &amp; Runtime Status</h2>
            </div>
            <span className="text-xs font-mono text-slate-400">
              {envStatus.nodeVersion} · {envStatus.databaseDialect.toUpperCase()} · API v{envStatus.linkedinApiVersion}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {envStatus.checks.map((chk) => (
              <div
                key={chk.key}
                className="p-3 rounded-lg bg-[#090d16] border border-white/10 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="font-mono text-slate-200 truncate">{chk.key}</p>
                  <p className="text-slate-400 mt-0.5">{chk.note}</p>
                </div>
                <span
                  className={`font-medium whitespace-nowrap ${
                    chk.configured && chk.valid ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {chk.configured && chk.valid ? 'Ready' : 'Action needed'}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
