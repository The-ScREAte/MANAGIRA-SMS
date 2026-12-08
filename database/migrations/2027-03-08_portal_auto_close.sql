-- Portals close a set time after a student leaves (feature portal_auto_close, utils/portalAccess.js, utils/portalClose.js).
-- Safe to run again. Nothing changes for a school until it turns the rule on (Management Tools > Integrations).
--   student_accounts / guardian_accounts.closed_at: the account is closed for good (no sign-in, a session ends);
--     closed_reason: "<names> left <school>", read back in the message the person sees.
--   organizations.portal_close_enabled / portal_close_months: the school's rule (1 to 6 months after a student leaves).
--   portal_close_schedule: one row per student who has left, with the day their portal closes.
--   portal_close_notices: one row per email sent (or skipped) to one person for one close date, so a job run twice never repeats it.
ALTER TABLE student_accounts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE student_accounts ADD COLUMN IF NOT EXISTS closed_reason TEXT;
ALTER TABLE guardian_accounts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE guardian_accounts ADD COLUMN IF NOT EXISTS closed_reason TEXT;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS portal_close_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS portal_close_months SMALLINT NOT NULL DEFAULT 3;

CREATE TABLE IF NOT EXISTS portal_close_schedule (
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  left_on DATE NOT NULL,
  close_on DATE,
  months_used SMALLINT,
  state TEXT NOT NULL DEFAULT 'pending',
  closed_at TIMESTAMPTZ,
  reopened_at TIMESTAMPTZ,
  reopened_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, student_id)
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portal_close_schedule_state_check') THEN
    ALTER TABLE portal_close_schedule ADD CONSTRAINT portal_close_schedule_state_check CHECK (state IN ('pending', 'closed', 'off', 'reopened', 'cancelled'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_portal_close_schedule_due ON portal_close_schedule (organization_id, state, close_on);

CREATE TABLE IF NOT EXISTS portal_close_notices (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  person_type TEXT NOT NULL,
  person_id INTEGER NOT NULL,
  close_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, kind, person_type, person_id, close_on)
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portal_close_notices_kind_check') THEN
    ALTER TABLE portal_close_notices ADD CONSTRAINT portal_close_notices_kind_check CHECK (kind IN ('notice', 'r14', 'r3', 'closed') AND person_type IN ('student', 'guardian'));
  END IF;
END $$;
