-- News+ Social Publisher — PostgreSQL Per-Account Article Uniqueness (006)
-- Replaces per-(article, platform) uniqueness with per-(article, account) uniqueness
-- so one News+ article can be distributed independently to multiple accounts on the same platform.

DROP INDEX IF EXISTS idx_posts_unique_article_platform;

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_article_account
  ON posts(article_id, account_id)
  WHERE article_id IS NOT NULL AND account_id IS NOT NULL AND status <> 'cancelled';

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_article_platform_unassigned
  ON posts(article_id, platform)
  WHERE article_id IS NOT NULL AND account_id IS NULL AND status <> 'cancelled';
