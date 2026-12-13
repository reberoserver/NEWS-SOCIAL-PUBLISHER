import { useCallback, useEffect, useState } from 'react';
import {
  CalendarDays,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Newspaper,
  PenSquare,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import { MotionConfig, motion } from 'motion/react';
import type {
  AppSettingsMap,
  AuditLogItem,
  AutoPublishStatusResponse,
  DashboardSummary,
  NewsArticleItem,
  PostRecord,
  PublishingHistoryItem,
  SocialAccountSummary,
  WorkspaceUser,
} from '../shared/types';
import { apiFetch } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { ContentStudioView } from './components/ContentStudioView';
import { ArticlesFeedView } from './components/ArticlesFeedView';
import { CalendarView } from './components/CalendarView';
import { HistoryAuditView } from './components/HistoryAuditView';
import { SettingsAccountsView } from './components/SettingsAccountsView';

type NavTab = 'dashboard' | 'studio' | 'articles' | 'calendar' | 'history' | 'settings';

interface SessionResponse {
  needsSetup: boolean;
  authenticated: boolean;
  user: WorkspaceUser | null;
  defaultAdminEmail: string;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'studio', label: 'Content Studio', icon: PenSquare },
  { id: 'articles', label: 'News+ Feed', icon: Newspaper },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'history', label: 'History & Audit', icon: History },
  { id: 'settings', label: 'Accounts & Setup', icon: Settings },
];

export default function App() {
  const [sessionState, setSessionState] = useState<SessionResponse | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [autoPublish, setAutoPublish] = useState<AutoPublishStatusResponse | null>(null);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [accounts, setAccounts] = useState<SocialAccountSummary[]>([]);
  const [articles, setArticles] = useState<NewsArticleItem[]>([]);
  const [history, setHistory] = useState<PublishingHistoryItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [settings, setSettings] = useState<AppSettingsMap | null>(null);
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  const loadSession = useCallback(async () => {
    const res = await apiFetch<SessionResponse>('/api/auth/session');
    setSessionState(res);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    setLoadingData(true);
    try {
      const [dashRes, autoRes, postsRes, accRes, artRes, histRes, setRes] = await Promise.all([
        apiFetch<DashboardSummary>('/api/dashboard'),
        apiFetch<AutoPublishStatusResponse>('/api/auto-publish'),
        apiFetch<{ posts: PostRecord[] }>('/api/posts'),
        apiFetch<{ accounts: SocialAccountSummary[] }>('/api/accounts'),
        apiFetch<{ articles: NewsArticleItem[] }>('/api/articles'),
        apiFetch<{ history: PublishingHistoryItem[] }>('/api/history'),
        apiFetch<{ settings: AppSettingsMap }>('/api/settings'),
      ]);
      setDashboard(dashRes);
      setAutoPublish(autoRes);
      setPosts(postsRes.posts);
      setAccounts(accRes.accounts);
      setArticles(artRes.articles);
      setHistory(histRes.history);
      setSettings(setRes.settings);
    } finally {
      setLoadingData(false);
    }
  }, []);

  const refreshAuditLogs = useCallback(async () => {
    if (sessionState?.user?.role !== 'admin') return;
    try {
      const res = await apiFetch<{ logs: AuditLogItem[] }>('/api/audit-logs');
      setAuditLogs(res.logs);
    } catch {
      // Ignore if non-admin
    }
  }, [sessionState?.user?.role]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (!sessionState?.authenticated) return;
    void refreshWorkspace();
    const intervalId = window.setInterval(() => {
      void refreshWorkspace();
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, [sessionState?.authenticated, refreshWorkspace]);

  const handleSignOut = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setDashboard(null);
    setAutoPublish(null);
    setPosts([]);
    setAccounts([]);
    setArticles([]);
    setHistory([]);
    await loadSession();
  };

  const handleNavigate = (tab: NavTab, postId?: string) => {
    if (postId !== undefined) setSelectedPostId(postId);
    setActiveTab(tab);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  if (!sessionState) {
    return (
      <div className="min-h-screen bg-[#090d16] flex items-center justify-center text-sm text-slate-400">
        Loading News+ Social Publisher...
      </div>
    );
  }

  if (!sessionState.authenticated || !sessionState.user) {
    return (
      <AuthGate
        needsSetup={sessionState.needsSetup}
        defaultAdminEmail={sessionState.defaultAdminEmail}
        onAuthenticated={(user) => {
          setSessionState({
            needsSetup: false,
            authenticated: true,
            user,
            defaultAdminEmail: sessionState.defaultAdminEmail,
          });
        }}
      />
    );
  }

  const user = sessionState.user;
  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#090d16] text-slate-100 flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-white/10 bg-[#0b101b] shrink-0">
          <div className="h-16 px-5 flex items-center border-b border-white/10">
            <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
              News+ Social Publisher
            </span>
          </div>

          <nav aria-label="Workspace navigation" className="flex-1 p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-[#161f30] text-white border border-white/10'
                      : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-white/10 space-y-3">
            <div className="text-xs">
              <p className="font-medium text-white truncate">{user.name}</p>
              <p className="text-slate-400 truncate">
                {user.email} · <span className="capitalize">{user.role}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
            <p className="text-[11px] text-slate-500">Rebero Incorporated Tech Ltd</p>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div
              className="fixed inset-0 bg-black/70"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <aside className="relative w-64 max-w-[80vw] bg-[#0b101b] border-r border-white/10 flex flex-col z-10">
              <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
                <span className="text-sm font-bold text-white">News+ Social Publisher</span>
                <button
                  type="button"
                  aria-label="Close navigation"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-2 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavigate(item.id)}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg ${
                        isActive
                          ? 'bg-[#161f30] text-white'
                          : 'text-slate-400 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="p-4 border-t border-white/10">
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 bg-white/5 rounded-lg"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Workspace Viewport */}
        <div className="flex-1 min-w-0 flex flex-col">
          <header className="h-16 px-4 sm:px-6 lg:px-8 border-b border-white/10 bg-[#090d16]/90 backdrop-blur flex items-center justify-between gap-4 sticky top-0 z-30">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                aria-label="Open navigation"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 -ml-2 text-slate-300 hover:text-white cursor-pointer"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-semibold text-white truncate">
                  {activeNavMeta.label}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span className="hidden md:inline text-xs text-slate-400 font-mono whitespace-nowrap">
                Africa/Kigali (CAT)
              </span>
              {(user.role === 'admin' || user.role === 'editor') && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPostId(null);
                    setActiveTab('studio');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New Post
                </button>
              )}
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {activeTab === 'dashboard' && (
                <DashboardView
                  user={user}
                  summary={dashboard}
                  autoPublish={autoPublish}
                  accounts={accounts}
                  loading={loadingData}
                  onRefresh={refreshWorkspace}
                  onNavigate={(tab, postId) => handleNavigate(tab, postId)}
                />
              )}

              {activeTab === 'studio' && (
                <ContentStudioView
                  user={user}
                  posts={posts}
                  accounts={accounts}
                  settings={settings}
                  selectedPostId={selectedPostId}
                  onSelectPost={setSelectedPostId}
                  onRefreshAll={refreshWorkspace}
                />
              )}

              {activeTab === 'articles' && (
                <ArticlesFeedView
                  user={user}
                  articles={articles}
                  accounts={accounts}
                  onRefreshAll={refreshWorkspace}
                  onOpenPostInStudio={(postId) => handleNavigate('studio', postId)}
                />
              )}

              {activeTab === 'calendar' && (
                <CalendarView
                  user={user}
                  posts={posts}
                  onRefreshAll={refreshWorkspace}
                  onOpenInStudio={(postId) => handleNavigate('studio', postId)}
                />
              )}

              {activeTab === 'history' && (
                <HistoryAuditView
                  user={user}
                  history={history}
                  auditLogs={auditLogs}
                  onRefreshLogs={refreshAuditLogs}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsAccountsView
                  user={user}
                  accounts={accounts}
                  settings={settings}
                  onRefreshAll={refreshWorkspace}
                />
              )}
            </motion.div>
          </main>
        </div>
      </div>
    </MotionConfig>
  );
}
