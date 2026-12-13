-- Phase 2: Archive-first Housekeeping, Gemini Reference Cleanup, and Query Optimization

ALTER TABLE posts ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS archive_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS archived_by TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS pre_archive_status TEXT NOT NULL DEFAULT '';

ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;
ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS archive_reason TEXT NOT NULL DEFAULT '';

-- Remove obsolete Gemini runtime configuration/diagnostics rows
DELETE FROM system_settings WHERE key = 'GEMINI_API_KEY';
DELETE FROM service_diagnostics WHERE service = 'gemini';

CREATE TABLE IF NOT EXISTS housekeeping_config (
  id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  run_hour_kigali INTEGER NOT NULL DEFAULT 3,
  run_minute_kigali INTEGER NOT NULL DEFAULT 0,
  draft_retention_days INTEGER NOT NULL DEFAULT 14,
  failed_retention_days INTEGER NOT NULL DEFAULT 30,
  article_retention_days INTEGER NOT NULL DEFAULT 21,
  target_active_drafts INTEGER NOT NULL DEFAULT 100,
  clean_unused_uploads BOOLEAN NOT NULL DEFAULT TRUE,
  vacuum_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_date TEXT NOT NULL DEFAULT '',
  last_run_at TIMESTAMPTZ NULL,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_summary_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO housekeeping_config (
  id, enabled, paused, run_hour_kigali, run_minute_kigali,
  draft_retention_days, failed_retention_days, article_retention_days,
  target_active_drafts, clean_unused_uploads, vacuum_enabled,
  last_run_date, last_status, last_summary_json, updated_by
) VALUES (
  'default', TRUE, FALSE, 3, 0,
  14, 30, 21,
  100, TRUE, TRUE,
  '', 'idle', '{}', 'migration-010'
) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS housekeeping_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL DEFAULT 'scheduled',
  status TEXT NOT NULL DEFAULT 'completed',
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  expired_sessions_deleted INTEGER NOT NULL DEFAULT 0,
  expired_oauth_states_deleted INTEGER NOT NULL DEFAULT 0,
  stale_locks_deleted INTEGER NOT NULL DEFAULT 0,
  drafts_archived INTEGER NOT NULL DEFAULT 0,
  duplicate_drafts_archived INTEGER NOT NULL DEFAULT 0,
  failed_drafts_archived INTEGER NOT NULL DEFAULT 0,
  articles_archived INTEGER NOT NULL DEFAULT 0,
  uploads_scanned INTEGER NOT NULL DEFAULT 0,
  uploads_deleted INTEGER NOT NULL DEFAULT 0,
  bytes_reclaimed INTEGER NOT NULL DEFAULT 0,
  db_maintenance_detail TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_posts_status_archived_updated ON posts(archived_at, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_status_sched_pub ON posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_news_articles_archived_pub ON news_articles(archived_at, status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_publishing_history_pub_at ON publishing_history(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_housekeeping_runs_started_at ON housekeeping_runs(started_at DESC);
