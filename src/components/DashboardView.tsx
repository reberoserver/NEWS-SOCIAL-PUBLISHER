import { ArrowUpRight, CalendarClock, ExternalLink, Linkedin, PenSquare, RefreshCw } from 'lucide-react';
import type { DashboardSummary } from '../../shared/types';
import { formatKigaliDateTime } from '../utils/timezone';
import { AccountStatusText, PostStatusText } from './StatusText';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (tab: 'studio' | 'articles' | 'calendar' | 'history' | 'settings', postId?: string) => void;
}

export function DashboardView({ summary, loading, onRefresh, onNavigate }: DashboardViewProps) {
  if (loading && !summary) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-28 bg-[#111827] border border-white/10 rounded-xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 h-72 bg-[#111827] border border-white/10 rounded-xl" />
          <div className="lg:col-span-7 h-72 bg-[#111827] border border-white/10 rounded-xl" />
        </div>
      </div>
    );
  }

  const counts = summary?.counts ?? {
    total: 0,
    published: 0,
    scheduled: 0,
    drafts: 0,
    pendingApproval: 0,
    failed: 0,
  };
  const accounts = summary?.connectedAccounts ?? [];
  const activity = summary?.recentActivity ?? [];
  const upcoming = summary?.upcomingScheduled ?? [];
  const perf = summary?.performance;

  return (
    <div className="space-y-6">
      {/* KPI Row — full width 5-column grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Total Posts</p>
          <p className="mt-2 text-3xl font-semibold text-white tabular-nums">{counts.total}</p>
          <p className="mt-2 text-xs text-slate-400 tabular-nums">All active workflow posts</p>
        </div>

        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Published Posts</p>
          <p className="mt-2 text-3xl font-semibold text-white tabular-nums">{counts.published}</p>
          <p className="mt-2 text-xs text-slate-400 tabular-nums">
            {perf ? `${perf.publishedLast7Days} published in last 7 days` : 'Direct LinkedIn delivery'}
          </p>
        </div>

        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Scheduled Queue</p>
          <p className="mt-2 text-3xl font-semibold text-white tabular-nums">{counts.scheduled}</p>
          <p className="mt-2 text-xs text-amber-400">Africa/Kigali background worker</p>
        </div>

        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Drafts &amp; Review</p>
          <p className="mt-2 text-3xl font-semibold text-white tabular-nums">
            {counts.drafts + counts.pendingApproval}
          </p>
          <p className="mt-2 text-xs text-slate-400 tabular-nums">
            {counts.drafts} drafts · {counts.pendingApproval} awaiting approval
          </p>
        </div>

        <div className="bg-[#111827] border border-white/10 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Failed Publications</p>
          <p
            className={`mt-2 text-3xl font-semibold tabular-nums ${
              counts.failed > 0 ? 'text-red-400' : 'text-white'
            }`}
          >
            {counts.failed}
          </p>
          <p className="mt-2 text-xs text-slate-400 tabular-nums">
            {perf ? `${perf.successRate}% delivery success rate` : '0 active errors'}
          </p>
        </div>
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Connected Accounts & Performance */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          <section className="bg-[#111827] border border-white/10 rounded-xl p-6">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div>
                <h2 className="text-base font-semibold text-white">Connected Social Accounts</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Phase 1 direct integration · Personal LinkedIn Profile
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Manage OAuth
              </button>
            </div>

            {accounts.length === 0 ? (
              <div className="py-6 border-t border-white/10">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[#0A66C2]/15 border border-[#0A66C2]/30 flex items-center justify-center shrink-0">
                    <Linkedin className="w-5 h-5 text-[#388bfd]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white">Julius Musoni (LinkedIn Profile)</p>
                    <p className="text-xs text-slate-400 mt-0.5 truncate">
                      https://www.linkedin.com/in/musonijulius/
                    </p>
                    <p className="text-xs text-amber-400 mt-2">
                      Not connected yet. Configure LinkedIn OAuth credentials and connect your profile.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="mt-4 w-full py-2 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors cursor-pointer"
                >
                  Open LinkedIn OAuth Setup
                </button>
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {accounts.map((acc) => (
                  <div key={acc.id} className="py-4 first:pt-2 last:pb-0 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      {acc.avatarUrl ? (
                        <img
                          src={acc.avatarUrl}
                          alt={acc.displayName}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full object-cover border border-white/10 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-[#0A66C2]/20 border border-[#0A66C2]/30 flex items-center justify-center text-xs font-semibold text-blue-300 shrink-0">
                          JM
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{acc.displayName}</p>
                        <p className="text-xs text-slate-400 truncate">
                          LinkedIn Personal · {acc.email || acc.platformAccountId}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <AccountStatusText status={acc.status} />
                      {acc.profileUrl && (
                        <a
                          href={acc.profileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
                        >
                          Profile <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-[#111827] border border-white/10 rounded-xl p-6 flex-1">
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="text-base font-semibold text-white">Publishing Performance</h2>
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Refresh dashboard metrics"
                className="p-1.5 text-slate-400 hover:text-white rounded-md hover:bg-white/5 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4 py-3 border-y border-white/10">
              <div>
                <p className="text-xs text-slate-400">API Delivery Rate</p>
                <p className="mt-1 text-xl font-semibold text-white tabular-nums">
                  {perf?.successRate ?? 100}%
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400">News+ Articles Synced</p>
                <p className="mt-1 text-xl font-semibold text-white tabular-nums">
                  {perf?.articlesSynced ?? 0}
                </p>
              </div>
            </div>
            <p className="mt-4 text-xs text-slate-400 leading-relaxed">
              {perf?.note}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <PenSquare className="w-3.5 h-3.5" />
                Open Content Studio
              </button>
              <button
                type="button"
                onClick={() => onNavigate('articles')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Browse News+ Feed
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </section>
        </div>

        {/* Right: Upcoming Schedule & Recent Activity */}
        <div className="lg:col-span-7 flex flex-col gap-6">
          <section className="bg-[#111827] border border-white/10 rounded-xl p-6">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div>
                <h2 className="text-base font-semibold text-white">Upcoming Scheduled (Africa/Kigali)</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Automated server-side worker checks due jobs every 30 seconds
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Calendar
              </button>
            </div>

            {upcoming.length === 0 ? (
              <div className="py-8 text-center border-t border-white/10">
                <CalendarClock className="w-6 h-6 text-slate-500 mx-auto mb-2" />
                <p className="text-sm text-slate-300">No posts scheduled yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Approve a draft in Content Studio and assign an Africa/Kigali publish slot.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {upcoming.map((post) => (
                  <div
                    key={post.id}
                    className="py-3.5 flex items-start justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">
                        {post.title || post.content.slice(0, 72)}
                      </p>
                      <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                        {formatKigaliDateTime(post.scheduledAt)} · Approved by {post.approvedBy || 'Admin'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('studio', post.id)}
                      className="text-xs font-medium text-slate-300 hover:text-white px-2.5 py-1.5 rounded-md bg-white/5 hover:bg-white/10 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Edit
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-[#111827] border border-white/10 rounded-xl p-6 flex-1">
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="text-base font-semibold text-white">Recent Publishing Activity</h2>
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
              >
                View Full History
              </button>
            </div>

            {activity.length === 0 ? (
              <div className="py-8 text-center border-t border-white/10">
                <p className="text-sm text-slate-300">No publishing attempts recorded yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  All LinkedIn publications, platform post IDs, and errors are permanently logged here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {activity.map((item) => (
                  <div key={item.id} className="py-3.5 space-y-1">
                    <div className="flex items-center justify-between gap-3">
                      <PostStatusText status={item.status} />
                      <span className="text-xs text-slate-400 font-mono tabular-nums">
                        {formatKigaliDateTime(item.publishedAt)}
                      </span>
                    </div>
                    <p className="text-sm text-slate-200 line-clamp-1">{item.postContent}</p>
                    <p className="text-xs text-slate-500 font-mono truncate">
                      {item.status === 'published'
                        ? `LinkedIn ID: ${item.platformPostId}`
                        : `Error: ${item.errorDetails}`}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
