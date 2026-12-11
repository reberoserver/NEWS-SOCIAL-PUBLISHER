import { useMemo, useState } from 'react';
import { Download, ExternalLink, History, Shield } from 'lucide-react';
import { ALL_SOCIAL_PLATFORMS, getPlatformSpec } from '../../shared/platforms';
import type {
  AuditLogItem,
  PublishingHistoryItem,
  SocialPlatform,
  WorkspaceUser,
} from '../../shared/types';
import { formatKigaliDateTime } from '../utils/timezone';
import { PlatformBadge } from './PlatformBadge';
import { PostStatusText } from './StatusText';

interface HistoryAuditViewProps {
  user: WorkspaceUser;
  history: PublishingHistoryItem[];
  auditLogs: AuditLogItem[];
  onRefreshLogs: () => void;
}

export function HistoryAuditView({
  user,
  history,
  auditLogs,
  onRefreshLogs,
}: HistoryAuditViewProps) {
  const isAdmin = user.role === 'admin';
  const [subTab, setSubTab] = useState<'history' | 'audit'>('history');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'failed'>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | SocialPlatform>('all');
  const [search, setSearch] = useState('');

  const filteredHistory = useMemo(() => {
    const q = search.trim().toLowerCase();
    return history.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (platformFilter !== 'all' && item.platform !== platformFilter) return false;
      if (!q) return true;
      return (
        item.postContent.toLowerCase().includes(q) ||
        item.platformPostId.toLowerCase().includes(q) ||
        item.platform.toLowerCase().includes(q) ||
        item.accountName.toLowerCase().includes(q) ||
        item.articleTitle.toLowerCase().includes(q) ||
        item.errorDetails.toLowerCase().includes(q)
      );
    });
  }, [history, statusFilter, platformFilter, search]);

  const handleDownloadCsv = () => {
    const escape = (val: string) => {
      const safeVal = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
      return `"${safeVal.replace(/"/g, '""')}"`;
    };
    const header = [
      'Date (Africa/Kigali)',
      'Platform',
      'Account',
      'Status',
      'Platform Post ID',
      'Platform URL',
      'Approved By',
      'Article URL',
      'Error Details',
      'Content',
    ].join(',');
    const rows = filteredHistory.map((h) =>
      [
        formatKigaliDateTime(h.publishedAt),
        h.platform,
        h.accountName,
        h.status,
        h.platformPostId,
        h.platformUrl,
        h.approvedBy,
        h.articleUrl,
        h.errorDetails,
        h.postContent.replace(/\s+/g, ' '),
      ]
        .map(escape)
        .join(','),
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `newsplus-publishing-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#111827] border border-white/10 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-[#090d16] border border-white/10 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('history')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              subTab === 'history' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Publishing History
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setSubTab('audit');
                onRefreshLogs();
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                subTab === 'audit' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              Security Audit Log
            </button>
          )}
        </div>

        {subTab === 'history' && (
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={filteredHistory.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 disabled:opacity-40 border border-white/10 rounded-lg cursor-pointer self-start"
          >
            <Download className="w-3.5 h-3.5" />
            Download CSV
          </button>
        )}
      </div>

      {subTab === 'history' ? (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row gap-3 justify-between">
            <input
              type="search"
              aria-label="Search publishing history"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search content, platform, post ID, approver, or error..."
              className="flex-1 max-w-md px-3.5 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white placeholder-slate-500"
            />
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label="Filter by platform"
                value={platformFilter}
                onChange={(e) => setPlatformFilter(e.target.value as 'all' | SocialPlatform)}
                className="px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-slate-200"
              >
                <option value="all">All Platforms</option>
                {ALL_SOCIAL_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {getPlatformSpec(p).label}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1 p-1 bg-[#111827] border border-white/10 rounded-lg self-start">
                {(['all', 'published', 'failed'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                      statusFilter === s ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
            {filteredHistory.length === 0 ? (
              <div className="p-12 text-center">
                <p className="text-sm font-medium text-white">No publishing records found</p>
                <p className="text-xs text-slate-400 mt-1">
                  Every direct or scheduled delivery across LinkedIn, Facebook, Instagram, YouTube, and TikTok is permanently recorded here.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/10 bg-[#090d16] text-xs font-medium text-slate-400">
                      <th className="py-3 px-4">Date (Kigali)</th>
                      <th className="py-3 px-4">Platform / Account</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Content &amp; Article</th>
                      <th className="py-3 px-4">Platform Post ID / Error</th>
                      <th className="py-3 px-4">Approved By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 text-xs">
                    {filteredHistory.map((row) => (
                      <tr key={row.id} className="hover:bg-white/[0.02] align-top">
                        <td className="py-3.5 px-4 font-mono text-slate-300 whitespace-nowrap tabular-nums">
                          {formatKigaliDateTime(row.publishedAt)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap space-y-1">
                          <PlatformBadge platform={row.platform} />
                          <span className="block text-slate-400">{row.accountName || 'Account'}</span>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <PostStatusText status={row.status} />
                        </td>
                        <td className="py-3.5 px-4 max-w-sm">
                          <p className="text-slate-200 line-clamp-2">{row.postContent}</p>
                          {row.articleUrl && (
                            <a
                              href={row.articleUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-1 inline-flex items-center gap-1 text-[11px] text-blue-400 hover:underline"
                            >
                              {row.articleTitle || 'Source Article'} <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </td>
                        <td className="py-3.5 px-4 max-w-xs font-mono">
                          {row.status === 'published' ? (
                            <div className="space-y-1">
                              <span className="text-emerald-300 break-all block">{row.platformPostId}</span>
                              {row.platformUrl && (
                                <a
                                  href={row.platformUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:underline"
                                >
                                  View Live Post <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          ) : (
                            <span className="text-red-300 break-words">{row.errorDetails}</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-300 whitespace-nowrap">
                          {row.approvedBy || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
          {auditLogs.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-400">No audit events yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/10 bg-[#090d16] text-xs font-medium text-slate-400">
                    <th className="py-3 px-4">Timestamp (Kigali)</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Resource</th>
                    <th className="py-3 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10 text-xs">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap tabular-nums">
                        {formatKigaliDateTime(log.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-slate-200 whitespace-nowrap">
                        {log.actorEmail || log.actorId || 'System'}
                      </td>
                      <td className="py-3 px-4 font-mono text-blue-300 whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                        {log.resourceType} {log.resourceId ? `· ${log.resourceId.slice(0, 8)}` : ''}
                      </td>
                      <td className="py-3 px-4 text-slate-300">{log.details || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
