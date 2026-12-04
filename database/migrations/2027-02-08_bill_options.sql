-- More ways to make a bill, and installment requests (utils/paygira/billOptions.js, installmentPlans.js).
-- Safe to repeat. Nothing here changes an existing bill: every new column is empty or zero for them.
--
-- kind: what the bill is for (Tuition, Lunch, Trip, Books, Uniform, Other, or one the school added).
--   NULL = no kind chosen.
-- late_fee_kind: NULL = a bill made before this (its late fee, if any, was never added to anyone's
--   balance, and still isn't); 'amount' or 'percent' = the daily late-fee job adds the late fee once,
--   after the bill has been late_fee_after_days late. late_fee_amount holds the amount or the percent.
-- student_amounts: { "<student id>": amount } for the few students who owe another amount than amount.
-- plan_fee: this bill's share of an installment plan fee (part of the bill's amount, shown as its own
--   line on the invoice). plan_request_id: the installment request that made this bill.
ALTER TABLE finance_bills ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE finance_bills ADD COLUMN IF NOT EXISTS late_fee_kind TEXT;
ALTER TABLE finance_bills ADD COLUMN IF NOT EXISTS student_amounts JSONB;
ALTER TABLE finance_bills ADD COLUMN IF NOT EXISTS plan_fee NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE finance_bills ADD COLUMN IF NOT EXISTS plan_request_id INT;

-- A student's share of a bill: when the late fee was added (once), and the installment request that
-- replaced the share (such a share is cancelled with amount 0, and the plan's own bills carry the debt).
ALTER TABLE finance_bill_assignments ADD COLUMN IF NOT EXISTS late_fee_applied_at TIMESTAMPTZ;
ALTER TABLE finance_bill_assignments ADD COLUMN IF NOT EXISTS plan_request_id INT;

-- The kinds a school added itself (the built-in ones live in code).
CREATE TABLE IF NOT EXISTS finance_bill_kinds (
  kind_id SERIAL PRIMARY KEY,
  organization_id INT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS finance_bill_kinds_name_idx ON finance_bill_kinds (organization_id, lower(name));

-- The lines of a bill with several items. The bill's amount is their total (to the cent).
CREATE TABLE IF NOT EXISTS finance_bill_items (
  item_id SERIAL PRIMARY KEY,
  organization_id INT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  bill_id INT NOT NULL REFERENCES finance_bills(bill_id) ON DELETE CASCADE,
  position INT NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL,
  UNIQUE (bill_id, position)
);
CREATE INDEX IF NOT EXISTS finance_bill_items_org_idx ON finance_bill_items (organization_id, bill_id);

-- A family asking to pay what it owes in installments, or the school offering it. 'pending' waits for
-- the school; 'offered' waits for the family to accept (a plan with a fee); 'approved' made the plan.
CREATE TABLE IF NOT EXISTS finance_installment_requests (
  request_id SERIAL PRIMARY KEY,
  organization_id INT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  guardian_id INT,
  started_by TEXT NOT NULL DEFAULT 'family',
  student_ids INT[] NOT NULL DEFAULT '{}',
  assignment_ids INT[] NOT NULL DEFAULT '{}',
  parts INT NOT NULL DEFAULT 2,
  spacing TEXT NOT NULL DEFAULT 'month',
  first_due DATE,
  fee_kind TEXT NOT NULL DEFAULT 'none',
  fee_value NUMERIC(12, 2) NOT NULL DEFAULT 0,
  owed_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  fee_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  family_note TEXT,
  school_note TEXT,
  plan JSONB,
  bill_ids INT[] NOT NULL DEFAULT '{}',
  decided_by INT,
  decided_at TIMESTAMPTZ,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_installment_requests_org_idx ON finance_installment_requests (organization_id, status);
CREATE INDEX IF NOT EXISTS finance_installment_requests_guardian_idx ON finance_installment_requests (organization_id, guardian_id);
