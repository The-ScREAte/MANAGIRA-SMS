-- Refunds, payments sent back by the bank and disputes (utils/paygira/refunds.js). Safe to repeat.
--
-- Every way money goes back to a family is one row here: a refund a member of staff made, a refund
-- made in Stripe's own dashboard, a bank debit sent back after it was counted, and a dispute. The
-- row says what happened; the same step writes a NEGATIVE row in finance_payments (is_refund = TRUE,
-- same bill, student and day for repeating bills) so every total that adds payments stays right.
--
-- external_key makes each reversal happen once: 'refund:<Stripe refund id>', 'return:<payment
-- intent id>:<payment id>', 'dispute:<Stripe dispute id>:<payment id>'. A webhook that arrives
-- twice, or a refund seen by both the staff screen and the webhook, finds its row and stops.
CREATE TABLE IF NOT EXISTS finance_refunds (
  refund_id SERIAL PRIMARY KEY,
  organization_id INT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  payment_id INT REFERENCES finance_payments(payment_id) ON DELETE SET NULL,
  ledger_payment_id INT REFERENCES finance_payments(payment_id) ON DELETE SET NULL,
  assignment_id INT,
  bill_id INT,
  student_id INT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  -- refund (staff) | dashboard (made in Stripe) | returned (the bank sent it back) | dispute
  kind TEXT NOT NULL DEFAULT 'refund',
  -- pending (Stripe not answered yet) | succeeded | failed | reinstated (a dispute won, the payment counts again)
  status TEXT NOT NULL DEFAULT 'pending',
  method TEXT,
  reason TEXT,
  notify_family BOOLEAN NOT NULL DEFAULT TRUE,
  stripe_payment_intent_id TEXT,
  stripe_refund_id TEXT,
  stripe_event_id TEXT,
  external_key TEXT,
  message TEXT,
  credit_shortfall NUMERIC(12, 2) NOT NULL DEFAULT 0,
  requested_by INT,
  requested_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_refunds_key_idx ON finance_refunds (organization_id, external_key) WHERE external_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS finance_refunds_event_idx ON finance_refunds (organization_id, stripe_event_id, payment_id) WHERE stripe_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_refunds_payment_idx ON finance_refunds (payment_id);
CREATE INDEX IF NOT EXISTS finance_refunds_assignment_idx ON finance_refunds (organization_id, assignment_id);
CREATE INDEX IF NOT EXISTS finance_refunds_student_idx ON finance_refunds (organization_id, student_id);
CREATE INDEX IF NOT EXISTS finance_refunds_pi_idx ON finance_refunds (stripe_payment_intent_id) WHERE stripe_payment_intent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_refunds_pending_idx ON finance_refunds (created_at) WHERE status = 'pending';

-- A payment's Stripe payment is looked up by its reference (the payment intent id) when Stripe's webhook arrives.
CREATE INDEX IF NOT EXISTS finance_payments_reference_idx ON finance_payments (reference) WHERE reference IS NOT NULL;

-- An automatic charge whose payment was refunded or disputed is 'reversed': its due day stays held, so nothing
-- charges the same bill again by itself. The list only grows (a file never sets a rule narrower than the live one).
DO $$
BEGIN
  IF to_regclass('public.finance_autopay_charges') IS NOT NULL THEN
    ALTER TABLE finance_autopay_charges DROP CONSTRAINT IF EXISTS finance_autopay_charges_status_check;
    ALTER TABLE finance_autopay_charges ADD CONSTRAINT finance_autopay_charges_status_check
      CHECK (status IN ('charging', 'paid', 'failed', 'needs_action', 'skipped', 'reversed'));
  END IF;
END $$;
