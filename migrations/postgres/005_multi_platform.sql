-- News+ Social Publisher — PostgreSQL Multi-Platform Expansion (005)
-- Owner: Rebero Incorporated Tech Ltd

-- 1. Expand social_accounts constraints & metadata
ALTER TABLE social_accounts DROP CONSTRAINT IF EXISTS social_accounts_platform_check;
ALTER TABLE social_accounts
  ADD CONSTRAINT social_accounts_platform_check
  CHECK (platform IN ('linkedin', 'facebook', 'instagram', 'youtube', 'tiktok'));

ALTER TABLE social_accounts DROP CONSTRAINT IF EXISTS social_accounts_account_type_check;
ALTER TABLE social_accounts
  ADD CONSTRAINT social_accounts_account_type_check
  CHECK (account_type IN ('personal', 'organization', 'page', 'business', 'creator', 'channel'));

ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS metadata_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS parent_account_id TEXT;

CREATE INDEX IF NOT EXISTS idx_social_accounts_platform_status
  ON social_accounts(platform, status);

-- 2. Expand posts to support multi-platform distribution groups, media_items, platform config, and per-(article, platform) uniqueness
DROP INDEX IF EXISTS idx_posts_unique_article;

ALTER TABLE posts ADD COLUMN IF NOT EXISTS distribution_group_id TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS platform_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS media_items_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS platform_url TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_article_platform
  ON posts(article_id, platform) WHERE article_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_posts_distribution_group
  ON posts(distribution_group_id);

CREATE INDEX IF NOT EXISTS idx_posts_platform_status
  ON posts(platform, status);

-- 3. Expand oauth_states for platform routing and PKCE code_verifier storage (TikTok)
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'linkedin';
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS code_verifier_enc TEXT NOT NULL DEFAULT '';
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS redirect_uri TEXT NOT NULL DEFAULT '';

-- 4. Expand publishing_history with optional permalink and metadata
ALTER TABLE publishing_history ADD COLUMN IF NOT EXISTS platform_url TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_history ADD COLUMN IF NOT EXISTS metadata_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_publishing_history_platform
  ON publishing_history(platform, published_at DESC);
