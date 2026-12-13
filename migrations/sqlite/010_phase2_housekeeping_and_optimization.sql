-- Phase 2: Archive-first Housekeeping, Gemini Reference Cleanup, and Query Optimization

ALTER TABLE posts ADD COLUMN archived_at TEXT NULL;
ALTER TABLE posts ADD COLUMN archive_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN archived_by TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN pre_archive_status TEXT NOT NULL DEFAULT '';

ALTER TABLE news_articles ADD COLUMN archived_at TEXT NULL;
ALTER TABLE news_articles ADD COLUMN archive_reason TEXT NOT NULL DEFAULT '';

-- Remove obsolete Gemini runtime configuration/diagnostics rows
DELETE FROM system_settings WHERE key = 'GEMINI_API_KEY';
DELETE FROM service_diagnostics WHERE service = 'gemini';

CREATE TABLE IF NOT EXISTS housekeeping_config (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  paused INTEGER NOT NULL DEFAULT 0,
  run_hour_kigali INTEGER NOT NULL DEFAULT 3,
  run_minute_kigali INTEGER NOT NULL DEFAULT 0,
  draft_retention_days INTEGER NOT NULL DEFAULT 14,
  failed_retention_days INTEGER NOT NULL DEFAULT 30,
  article_retention_days INTEGER NOT NULL DEFAULT 21,
  target_active_drafts INTEGER NOT NULL DEFAULT 100,
  clean_unused_uploads INTEGER NOT NULL DEFAULT 1,
  vacuum_enabled INTEGER NOT NULL DEFAULT 1,
  last_run_date TEXT NOT NULL DEFAULT '',
  last_run_at TEXT NULL,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_summary_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO housekeeping_config (
  id, enabled, paused, run_hour_kigali, run_minute_kigali,
  draft_retention_days, failed_retention_days, article_retention_days,
  target_active_drafts, clean_unused_uploads, vacuum_enabled,
  last_run_date, last_status, last_summary_json, updated_by
) VALUES (
  'default', 1, 0, 3, 0,
  14, 30, 21,
  100, 1, 1,
  '', 'idle', '{}', 'migration-010'
);

CREATE TABLE IF NOT EXISTS housekeeping_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL DEFAULT 'scheduled',
  status TEXT NOT NULL DEFAULT 'completed',
  started_at TEXT NOT NULL,
  finished_at TEXT NULL,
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
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_posts_status_archived_updated ON posts(archived_at, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_status_sched_pub ON posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_news_articles_archived_pub ON news_articles(archived_at, status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_publishing_history_pub_at ON publishing_history(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_housekeeping_runs_started_at ON housekeeping_runs(started_at DESC);
