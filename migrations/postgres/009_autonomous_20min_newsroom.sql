-- News+ Social Publisher — PostgreSQL Autonomous 24/7 20-Minute Newsroom Upgrade (009)
-- Owner: Rebero Incorporated Tech Ltd

ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS publish_interval_minutes INTEGER NOT NULL DEFAULT 20;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS rwanda_minimum_share INTEGER NOT NULL DEFAULT 30;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS editorial_weights_json TEXT NOT NULL DEFAULT '{"sports":30,"entertainment":25,"politics":20,"business_tech":15,"other":10}';
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS max_catchup_per_run INTEGER NOT NULL DEFAULT 1;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS catchup_max_age_minutes INTEGER NOT NULL DEFAULT 120;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS duplicate_cooldown_hours INTEGER NOT NULL DEFAULT 72;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS last_published_at TIMESTAMPTZ;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS last_worker_tick_at TIMESTAMPTZ;
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS last_worker_status TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE auto_publish_config ADD COLUMN IF NOT EXISTS approved_rss_feeds_json TEXT NOT NULL DEFAULT '[]';

-- Upgrade untouched default auto-publish row to 24/7 20-minute Kigali cadence (72 slots/day)
-- and automatic approval mode while keeping enabled = FALSE until an admin turns it on.
UPDATE auto_publish_config
SET daily_target = 72,
    publish_interval_minutes = 20,
    timezone = 'Africa/Kigali',
    approval_mode = 'automatic',
    schedule_times_json = '["00:00","00:20","00:40","01:00","01:20","01:40","02:00","02:20","02:40","03:00","03:20","03:40","04:00","04:20","04:40","05:00","05:20","05:40","06:00","06:20","06:40","07:00","07:20","07:40","08:00","08:20","08:40","09:00","09:20","09:40","10:00","10:20","10:40","11:00","11:20","11:40","12:00","12:20","12:40","13:00","13:20","13:40","14:00","14:20","14:40","15:00","15:20","15:40","16:00","16:20","16:40","17:00","17:20","17:40","18:00","18:20","18:40","19:00","19:20","19:40","20:00","20:20","20:40","21:00","21:20","21:40","22:00","22:20","22:40","23:00","23:20","23:40"]'
WHERE id = 'default'
  AND enabled = FALSE
  AND updated_by = 'system'
  AND daily_target IN (10, 13);

ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS editorial_category TEXT NOT NULL DEFAULT 'other';
ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS is_rwanda BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS rwanda_confidence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS normalized_url TEXT NOT NULL DEFAULT '';
ALTER TABLE news_articles ADD COLUMN IF NOT EXISTS normalized_title TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_news_articles_editorial
  ON news_articles(is_rwanda, editorial_category, published_at);
CREATE INDEX IF NOT EXISTS idx_news_articles_dedup_url
  ON news_articles(normalized_url);

ALTER TABLE posts ADD COLUMN IF NOT EXISTS editorial_category TEXT NOT NULL DEFAULT 'other';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_rwanda BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS approval_policy TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS approval_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_posts_editorial_window
  ON posts(status, published_at, is_rwanda, editorial_category);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auto_publish_slots_unique_dest
  ON auto_publish_slots(schedule_date, slot_index, account_id)
  WHERE account_id IS NOT NULL AND status <> 'cancelled';

INSERT INTO app_settings (key, value) VALUES
  ('publish_interval_minutes', '20'),
  ('rwanda_minimum_share', '30'),
  ('duplicate_cooldown_hours', '72'),
  ('max_catchup_per_run', '1')
ON CONFLICT (key) DO NOTHING;
