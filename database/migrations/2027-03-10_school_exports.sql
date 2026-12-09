-- Admin › Export a school's data (utils/schoolExport/): one row per export a Managira Admin asks for.
-- The archive itself lives in private storage under school-exports/<school>/; this row is the job,
-- its progress and the audit of what was handed over. Managira's own table (not a school's data:
-- it is never exported or moved). Safe to repeat.
CREATE TABLE IF NOT EXISTS school_exports (
  export_id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  school_name TEXT NOT NULL DEFAULT '',
  hub_id INTEGER,
  requested_by_user_id INTEGER NOT NULL,
  requested_by TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  contact_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  format TEXT NOT NULL DEFAULT 'csv' CHECK (format IN ('csv', 'json', 'ndjson')),
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'cancelled', 'expired')),
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  tables JSONB NOT NULL DEFAULT '[]'::jsonb,
  file_token TEXT NOT NULL,
  result_key TEXT,
  size_bytes BIGINT,
  sha256 TEXT,
  files_embedded INTEGER NOT NULL DEFAULT 0,
  files_linked INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  runner TEXT,
  env TEXT NOT NULL DEFAULT 'production',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ
);
-- A school has at most one export open at a time.
CREATE UNIQUE INDEX IF NOT EXISTS school_exports_one_open_idx ON school_exports (organization_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS school_exports_school_idx ON school_exports (organization_id, export_id DESC);
CREATE INDEX IF NOT EXISTS school_exports_queue_idx ON school_exports (status, export_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS school_exports_expiry_idx ON school_exports (expires_at) WHERE status = 'ready';
