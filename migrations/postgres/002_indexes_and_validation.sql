-- News+ Social Publisher — PostgreSQL Performance & Integrity Indexes (002)
-- Owner: Rebero Incorporated Tech Ltd

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_posts_status_updated
  ON posts(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_publishing_history_post
  ON publishing_history(post_id, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_publishing_history_date
  ON publishing_history(published_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
  ON audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_news_articles_published
  ON news_articles(published_at DESC, fetched_at DESC);
