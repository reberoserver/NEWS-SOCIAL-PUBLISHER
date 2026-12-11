-- News+ Social Publisher — Persistent OAuth State & Publishing Lease Locks (003)
-- Owner: Rebero Incorporated Tech Ltd

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires_at
  ON oauth_states(expires_at);

ALTER TABLE posts ADD COLUMN IF NOT EXISTS publish_lock_token TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS publish_lock_owner TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS publish_lock_heartbeat_at TIMESTAMPTZ;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS publish_lock_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_posts_publishing_lock
  ON posts(status, publish_lock_expires_at);
