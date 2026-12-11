-- News+ Social Publisher — Editable Admin Settings & Service Diagnostics (004)
-- Owner: Rebero Incorporated Tech Ltd

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  is_secret INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'admin',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS service_diagnostics (
  service TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'missing',
  config_saved INTEGER NOT NULL DEFAULT 0,
  config_valid INTEGER NOT NULL DEFAULT 0,
  service_reachable INTEGER,
  account_connected INTEGER,
  message TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER,
  details_json TEXT NOT NULL DEFAULT '{}',
  checked_at TEXT,
  checked_by TEXT NOT NULL DEFAULT ''
);
