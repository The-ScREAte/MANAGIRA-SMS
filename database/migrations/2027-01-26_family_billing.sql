-- Family billing in PayGira: automatic payments, bills shared between two parents, and yearly
-- tuition agreements families sign (utils/paygira/autopay.js, payerShares.js, agreements.js).
-- Safe to repeat.

-- Which parent made a payment (empty for payments the school recorded without naming one, and
-- for everything before this). A parent's share of a shared bill counts only their own payments.
ALTER TABLE finance_payments ADD COLUMN IF NOT EXISTS paid_by_guardian INTEGER;
CREATE INDEX IF NOT EXISTS finance_payments_paid_by_idx
  ON finance_payments (assignment_id, paid_by_guardian) WHERE paid_by_guardian IS NOT NULL;

-- A parent's automatic payments: on or off, and the saved card they're charged to.
CREATE TABLE IF NOT EXISTS finance_autopay (
  organization_id INTEGER NOT NULL,
  guardian_id     INTEGER NOT NULL,
  card_id         INTEGER,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  turned_on_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  turned_off_at   TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, guardian_id)
);

-- Every automatic charge, one per parent, bill and due day: the unique key is what keeps a bill
-- from ever being charged twice for the same day.
CREATE TABLE IF NOT EXISTS finance_autopay_charges (
  charge_id         SERIAL PRIMARY KEY,
  organization_id   INTEGER NOT NULL,
  guardian_id       INTEGER NOT NULL,
  assignment_id     INTEGER NOT NULL,
  bill_id           INTEGER,
  student_id        INTEGER,
  due_on            DATE NOT NULL,
  occurrence_date   DATE,
  amount            NUMERIC(12,2) NOT NULL,
  status            TEXT NOT NULL DEFAULT 'charging' CHECK (status IN ('charging', 'paid', 'failed', 'needs_action', 'skipped')),
  payment_intent_id TEXT,
  message           TEXT,
  tries             INTEGER NOT NULL DEFAULT 1,
  next_try_on       DATE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, guardian_id, due_on)
);
CREATE INDEX IF NOT EXISTS finance_autopay_charges_org_idx ON finance_autopay_charges (organization_id, status, updated_at DESC);

-- A child's bills shared between parents: each parent's percentage. No rows: the whole family pays.
CREATE TABLE IF NOT EXISTS finance_payer_shares (
  organization_id INTEGER NOT NULL,
  student_id      INTEGER NOT NULL,
  guardian_id     INTEGER NOT NULL,
  percent         NUMERIC(5,2) NOT NULL CHECK (percent >= 0 AND percent <= 100),
  updated_by      INTEGER,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (student_id, guardian_id)
);
CREATE INDEX IF NOT EXISTS finance_payer_shares_org_idx ON finance_payer_shares (organization_id);

-- One bill paid by one parent only, whatever the child's shares say.
CREATE TABLE IF NOT EXISTS finance_assignment_payer (
  assignment_id   INTEGER PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  guardian_id     INTEGER NOT NULL,
  updated_by      INTEGER,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS finance_assignment_payer_org_idx ON finance_assignment_payer (organization_id);

-- A yearly tuition agreement: its fees, sibling discount and the ways families may pay.
CREATE TABLE IF NOT EXISTS finance_agreements (
  agreement_id    SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  title           TEXT NOT NULL,
  school_year_id  INTEGER,
  class_ids       INTEGER[],
  note            TEXT,
  fees            JSONB NOT NULL DEFAULT '[]'::jsonb,
  sibling         JSONB,
  plans           JSONB NOT NULL DEFAULT '["full"]'::jsonb,
  first_due       DATE NOT NULL,
  spread_months   INTEGER NOT NULL DEFAULT 10 CHECK (spread_months BETWEEN 1 AND 12),
  sign_by         DATE,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'closed')),
  created_by      INTEGER,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at         TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS finance_agreements_org_idx ON finance_agreements (organization_id, status);

-- Each family's copy: its children, their lines and total, and the signature.
CREATE TABLE IF NOT EXISTS finance_agreement_families (
  id                 SERIAL PRIMARY KEY,
  organization_id    INTEGER NOT NULL,
  agreement_id       INTEGER NOT NULL REFERENCES finance_agreements(agreement_id) ON DELETE CASCADE,
  family_key         TEXT NOT NULL,
  guardian_ids       INTEGER[] NOT NULL DEFAULT '{}',
  student_ids        INTEGER[] NOT NULL DEFAULT '{}',
  lines              JSONB NOT NULL DEFAULT '{}'::jsonb,
  total              NUMERIC(12,2) NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'signed')),
  plan_key           TEXT,
  signed_by_guardian INTEGER,
  signed_name        TEXT,
  signed_at          TIMESTAMPTZ,
  signed_ip          TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (agreement_id, family_key)
);
CREATE INDEX IF NOT EXISTS finance_agreement_families_guardians_idx ON finance_agreement_families USING GIN (guardian_ids);
CREATE INDEX IF NOT EXISTS finance_agreement_families_org_idx ON finance_agreement_families (organization_id, agreement_id);

-- The PayGira bills an agreement makes: one per way to pay and part (payment 2 of 4).
CREATE TABLE IF NOT EXISTS finance_agreement_bills (
  agreement_id    INTEGER NOT NULL REFERENCES finance_agreements(agreement_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL,
  plan_key        TEXT NOT NULL,
  part            INTEGER NOT NULL,
  bill_id         INTEGER NOT NULL,
  PRIMARY KEY (agreement_id, plan_key, part)
);
