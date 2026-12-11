import { useMemo, useState } from 'react';
import { CheckCircle2, ExternalLink, Newspaper, RefreshCw, Sparkles } from 'lucide-react';
import type { NewsArticleItem, WorkspaceUser } from '../../shared/types';
import { apiFetch } from '../lib/api';
import { formatKigaliDateTime } from '../utils/timezone';

interface ArticlesFeedViewProps {
  user: WorkspaceUser;
  articles: NewsArticleItem[];
  onRefreshAll: () => Promise<void>;
  onOpenPostInStudio: (postId: string) => void;
}

export function ArticlesFeedView({
  user,
  articles,
  onRefreshAll,
  onOpenPostInStudio,
}: ArticlesFeedViewProps) {
  const canSync = user.role === 'admin' || user.role === 'editor';
  const [search, setSearch] = useState('');
  const [regionFilter, setRegionFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState<'all' | 'new' | 'drafted'>('all');
  const [syncing, setSyncing] = useState(false);
  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const regions = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const art of articles) {
      if (art.region) set.add(art.region);
    }
    return Array.from(set);
  }, [articles]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return articles.filter((art) => {
      if (art.status === 'ignored') return false;
      if (regionFilter !== 'All' && art.region !== regionFilter) return false;
      if (statusFilter === 'new' && art.linkedPostId) return false;
      if (statusFilter === 'drafted' && !art.linkedPostId) return false;
      if (!q) return true;
      return (
        art.title.toLowerCase().includes(q) ||
        art.summary.toLowerCase().includes(q) ||
        art.category.toLowerCase().includes(q) ||
        art.publisherName.toLowerCase().includes(q)
      );
    });
  }, [articles, search, regionFilter, statusFilter]);

  const handleSync = async () => {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ fetched: number; inserted: number; updated: number }>(
        '/api/articles/sync',
        { method: 'POST', body: JSON.stringify({ limit: 30 }) },
      );
      await onRefreshAll();
      setBanner({
        type: 'success',
        message: `Synced ${res.fetched} articles from newsplus.ink (${res.inserted} new, ${res.updated} updated).`,
      });
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'Sync failed' });
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateDraft = async (articleId: string, useAi: boolean) => {
    setDraftingId(articleId);
    setBanner(null);
    try {
      const res = await apiFetch<{ postId: string; duplicate: boolean }>(
        `/api/articles/${articleId}/draft`,
        {
          method: 'POST',
          body: JSON.stringify({ useAi }),
        },
      );
      await onRefreshAll();
      if (res.duplicate) {
        setBanner({
          type: 'success',
          message: 'Duplicate avoided — opening the existing draft linked to this article.',
        });
      }
      onOpenPostInStudio(res.postId);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not create draft',
      });
    } finally {
      setDraftingId(null);
    }
  };

  const handleIgnore = async (articleId: string) => {
    try {
      await apiFetch(`/api/articles/${articleId}/ignore`, { method: 'POST' });
      await onRefreshAll();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'Action failed' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#111827] border border-white/10 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">News+ Live Feed (newsplus.ink)</h2>
          <p className="text-xs text-slate-400 mt-1">
            Fetches newly published stories from https://newsplus.ink/api/articles, prevents duplicate posts, and creates LinkedIn drafts for editorial approval.
          </p>
        </div>
        {canSync && (
          <button
            type="button"
            disabled={syncing}
            onClick={handleSync}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing News+...' : 'Sync News+ Articles'}
          </button>
        )}
      </div>

      {banner && (
        <div
          role="alert"
          className={`text-xs px-4 py-3 rounded-lg border ${
            banner.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
              : 'bg-red-950/40 border-red-500/30 text-red-300'
          }`}
        >
          {banner.message}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="flex flex-1 gap-3">
          <input
            type="search"
            aria-label="Search News+ articles"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search headlines, publishers, or topics..."
            className="flex-1 max-w-md px-3.5 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
          <select
            aria-label="Filter by region"
            value={regionFilter}
            onChange={(e) => setRegionFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-[#111827] border border-white/10 rounded-lg text-slate-200"
          >
            {regions.map((reg) => (
              <option key={reg} value={reg}>
                {reg}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#111827] border border-white/10 rounded-lg self-start">
          {(['all', 'new', 'drafted'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                statusFilter === tab
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab === 'all' ? 'All' : tab === 'new' ? 'Undrafted' : 'Drafted'}
            </button>
          ))}
        </div>
      </div>

      {/* Article List */}
      {filtered.length === 0 ? (
        <div className="bg-[#111827] border border-white/10 rounded-xl p-12 text-center">
          <Newspaper className="w-8 h-8 text-slate-500 mx-auto mb-3" />
          <p className="text-sm font-medium text-white">No News+ articles loaded yet</p>
          <p className="text-xs text-slate-400 mt-1">
            Click &ldquo;Sync News+ Articles&rdquo; to pull the latest live stories from newsplus.ink.
          </p>
          {canSync && (
            <button
              type="button"
              onClick={handleSync}
              className="mt-4 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
            >
              Sync Now
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((article) => (
            <article
              key={article.id}
              className="bg-[#111827] border border-white/10 rounded-xl overflow-hidden flex flex-col"
            >
              {article.imageUrl && !brokenImages[article.id] ? (
                <img
                  src={article.imageUrl}
                  alt={article.title}
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenImages((prev) => ({ ...prev, [article.id]: true }))
                  }
                  className="w-full h-44 object-cover bg-[#090d16]"
                />
              ) : (
                <div className="w-full h-44 bg-gradient-to-br from-[#161f30] to-[#090d16] flex items-center justify-center border-b border-white/10">
                  <Newspaper className="w-7 h-7 text-slate-500" />
                </div>
              )}

              <div className="p-5 flex-1 flex flex-col">
                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-300 font-medium">{article.publisherName}</span>
                  <span aria-hidden="true">·</span>
                  <span>{article.region || 'Global'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatKigaliDateTime(article.publishedAt)}
                  </span>
                </div>

                <h3 className="mt-2 text-sm font-semibold text-white line-clamp-2 leading-snug">
                  {article.title}
                </h3>

                <p className="mt-2 text-xs text-slate-400 line-clamp-3 leading-relaxed flex-1">
                  {article.summary || 'Full reporting available on News+.'}
                </p>

                <div className="mt-4 pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                  <a
                    href={article.articleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
                  >
                    News+ Link <ExternalLink className="w-3 h-3" />
                  </a>

                  {article.linkedPostId ? (
                    <button
                      type="button"
                      onClick={() => onOpenPostInStudio(article.linkedPostId!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 rounded-md cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Open Linked Draft
                    </button>
                  ) : (
                    canSync && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={draftingId === article.id}
                          onClick={() => handleCreateDraft(article.id, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-md cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          AI Draft
                        </button>
                        <button
                          type="button"
                          disabled={draftingId === article.id}
                          onClick={() => handleCreateDraft(article.id, false)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md cursor-pointer"
                        >
                          Quick Draft
                        </button>
                        <button
                          type="button"
                          onClick={() => handleIgnore(article.id)}
                          className="px-2 py-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          Ignore
                        </button>
                      </div>
                    )
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
