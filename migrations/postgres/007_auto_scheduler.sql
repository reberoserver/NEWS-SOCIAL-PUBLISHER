-- News+ Social Publisher — PostgreSQL Automatic Daily Publishing Scheduler & Worker Locks (007)
-- Owner: Rebero Incorporated Tech Ltd

CREATE TABLE IF NOT EXISTS auto_publish_config (
  id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  daily_target INTEGER NOT NULL DEFAULT 10,
  timezone TEXT NOT NULL DEFAULT 'Africa/Kigali',
  schedule_times_json TEXT NOT NULL DEFAULT '["08:00","09:20","10:40","12:00","13:20","14:40","16:00","17:20","18:40","20:00"]',
  selected_account_ids_json TEXT NOT NULL DEFAULT '[]',
  approval_mode TEXT NOT NULL DEFAULT 'approval_required' CHECK (approval_mode IN ('approval_required', 'automatic')),
  use_ai BOOLEAN NOT NULL DEFAULT FALSE,
  tone TEXT NOT NULL DEFAULT 'editorial',
  last_planned_date TEXT NOT NULL DEFAULT '',
  last_run_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO auto_publish_config (
  id,
  enabled,
  paused,
  daily_target,
  timezone,
  schedule_times_json,
  selected_account_ids_json,
  approval_mode,
  use_ai,
  tone,
  last_planned_date,
  last_error,
  updated_by
) VALUES (
  'default',
  FALSE,
  FALSE,
  10,
  'Africa/Kigali',
  '["08:00","09:20","10:40","12:00","13:20","14:40","16:00","17:20","18:40","20:00"]',
  '[]',
  'approval_required',
  FALSE,
  'editorial',
  '',
  '',
  'system'
) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS auto_publish_slots (
  id TEXT PRIMARY KEY,
  schedule_date TEXT NOT NULL,
  slot_index INTEGER NOT NULL,
  slot_time TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  article_id TEXT REFERENCES news_articles(id) ON DELETE SET NULL,
  article_title TEXT NOT NULL DEFAULT '',
  post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
  platform TEXT NOT NULL DEFAULT 'linkedin',
  status TEXT NOT NULL CHECK (status IN ('planned', 'pending_approval', 'scheduled', 'paused', 'published', 'failed', 'skipped', 'cancelled')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auto_publish_slots_date
  ON auto_publish_slots(schedule_date, slot_index, created_at);

CREATE INDEX IF NOT EXISTS idx_auto_publish_slots_post
  ON auto_publish_slots(post_id);

CREATE TABLE IF NOT EXISTS worker_locks (
  lock_name TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE posts ADD COLUMN IF NOT EXISTS auto_scheduled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS auto_schedule_date TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS auto_slot_time TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_paused BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_posts_auto_scheduled
  ON posts(auto_scheduled, auto_schedule_date, is_paused, status);
