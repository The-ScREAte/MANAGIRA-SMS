-- Sibling and staff discounts in PayGira (utils/paygira/discounts.js, feature finance_discounts).
-- A school sets up to three rules (siblings, staff children, custom students); they are applied when a
-- bill's per-student amounts are made. Safe to repeat.

CREATE TABLE IF NOT EXISTS finance_discount_rules (
  rule_id         SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('sibling', 'staff', 'custom')),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  mode            TEXT NOT NULL DEFAULT 'percent' CHECK (mode IN ('percent', 'amount')),
  value           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (value >= 0),
  applies_to      TEXT NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all', 'types')),
  bill_types      TEXT[] NOT NULL DEFAULT '{}',
  student_ids     INTEGER[] NOT NULL DEFAULT '{}',
  updated_by      INTEGER,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, kind)
);

-- What a bill's amount was before the discount, the discount and its name. `amount` stays what the
-- student owes, so balances, payments and invoices work as they always did.
ALTER TABLE finance_bill_assignments ADD COLUMN IF NOT EXISTS original_amount NUMERIC(12,2);
ALTER TABLE finance_bill_assignments ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,2);
ALTER TABLE finance_bill_assignments ADD COLUMN IF NOT EXISTS discount_label TEXT;
