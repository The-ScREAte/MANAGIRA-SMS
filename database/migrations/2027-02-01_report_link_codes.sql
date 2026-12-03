-- Report cards sent by text, WhatsApp or email can be protected with a short code
-- (feature report_link_codes, utils/reportLinkCodes.js). One row per protected short link
-- (short_links.code): only a keyed hash of the code is kept, never the code itself.
-- A school's last choice is remembered in report_link_settings. Safe to repeat.
CREATE TABLE IF NOT EXISTS report_link_codes (
  link_code TEXT PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_report_link_codes_org ON report_link_codes (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS report_link_settings (
  organization_id INTEGER PRIMARY KEY,
  protect BOOLEAN NOT NULL DEFAULT FALSE,
  include_code BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
