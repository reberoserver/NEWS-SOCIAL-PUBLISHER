-- News+ Social Publisher — SQLite Multi-Platform Expansion (005)
-- Owner: Rebero Incorporated Tech Ltd
-- @disable_foreign_keys

-- 1. Rebuild social_accounts to permit all 5 platforms, expanded account_type, and metadata/parent hierarchy
CREATE TABLE social_accounts_new (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('linkedin', 'facebook', 'instagram', 'youtube', 'tiktok')),
  account_type TEXT NOT NULL CHECK (account_type IN ('personal', 'organization', 'page', 'business', 'creator', 'channel')),
  platform_account_id TEXT NOT NULL,
  profile_url TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL DEFAULT '',
  token_expires_at TEXT,
  scopes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('connected', 'expired', 'disconnected')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  parent_account_id TEXT,
  connected_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO social_accounts_new (
  id, platform, account_type, platform_account_id, profile_url, display_name,
  email, avatar_url, encrypted_access_token, encrypted_refresh_token,
  token_expires_at, scopes, status, metadata_json, parent_account_id,
  connected_by, created_at, updated_at
)
SELECT
  id, platform, account_type, platform_account_id, profile_url, display_name,
  email, avatar_url, encrypted_access_token, encrypted_refresh_token,
  token_expires_at, scopes, status, '{}', NULL,
  connected_by, created_at, updated_at
FROM social_accounts;

DROP TABLE social_accounts;
ALTER TABLE social_accounts_new RENAME TO social_accounts;

CREATE UNIQUE INDEX IF NOT EXISTS idx_social_accounts_platform_member
  ON social_accounts(platform, platform_account_id);

CREATE INDEX IF NOT EXISTS idx_social_accounts_platform_status
  ON social_accounts(platform, status);

-- 2. Expand posts to support multi-platform distribution groups, media_items, platform config, and per-(article, platform) uniqueness
DROP INDEX IF EXISTS idx_posts_unique_article;

ALTER TABLE posts ADD COLUMN distribution_group_id TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN platform_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE posts ADD COLUMN media_items_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE posts ADD COLUMN platform_url TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_article_platform
  ON posts(article_id, platform) WHERE article_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_posts_distribution_group
  ON posts(distribution_group_id);

CREATE INDEX IF NOT EXISTS idx_posts_platform_status
  ON posts(platform, status);

-- 3. Expand oauth_states for platform routing and PKCE code_verifier storage (TikTok)
ALTER TABLE oauth_states ADD COLUMN platform TEXT NOT NULL DEFAULT 'linkedin';
ALTER TABLE oauth_states ADD COLUMN code_verifier_enc TEXT NOT NULL DEFAULT '';
ALTER TABLE oauth_states ADD COLUMN redirect_uri TEXT NOT NULL DEFAULT '';

-- 4. Expand publishing_history with optional permalink and response metadata while preserving all existing LinkedIn rows
ALTER TABLE publishing_history ADD COLUMN platform_url TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_history ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_publishing_history_platform
  ON publishing_history(platform, published_at DESC);
