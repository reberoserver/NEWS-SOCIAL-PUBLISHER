-- News+ Social Publisher — Editable Admin Settings & Service Diagnostics (004)
-- Owner: Rebero Incorporated Tech Ltd

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  is_secret BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'admin',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS service_diagnostics (
  service TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'missing',
  config_saved BOOLEAN NOT NULL DEFAULT FALSE,
  config_valid BOOLEAN NOT NULL DEFAULT FALSE,
  service_reachable BOOLEAN,
  account_connected BOOLEAN,
  message TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER,
  details_json TEXT NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ,
  checked_by TEXT NOT NULL DEFAULT ''
);
