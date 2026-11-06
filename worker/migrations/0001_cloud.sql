CREATE TABLE IF NOT EXISTS app_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  config TEXT NOT NULL,
  credentials TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  result TEXT NOT NULL DEFAULT '{"status":"pending","items":[]}',
  next_run INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS providers_due ON providers(next_run);
CREATE TABLE IF NOT EXISTS collection_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS collection_logs_provider ON collection_logs(provider_id, id DESC);
