-- Payments on forms (feature form_payments). Safe to repeat.

-- One bill per family answer to a form that takes payment (the answer's id is the key, so two saves
-- landing together still make one bill).
CREATE TABLE IF NOT EXISTS form_payment_bills (
  entry_id        INTEGER PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  section_id      INTEGER NOT NULL,
  student_id      INTEGER NOT NULL,
  bill_id         INTEGER NOT NULL,
  assignment_id   INTEGER NOT NULL,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS form_payment_bills_assignment_idx ON form_payment_bills (assignment_id);
CREATE INDEX IF NOT EXISTS form_payment_bills_org_idx ON form_payment_bills (organization_id, section_id);
