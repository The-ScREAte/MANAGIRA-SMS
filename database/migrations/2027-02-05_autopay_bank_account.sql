-- Automatic payments from a US bank account (ACH), next to a card (utils/paygira/autopay.js).
-- A bank account is saved on the parent's automatic-payments row, not in guardian_payment_methods (that
-- list is cards, shown and used as cards). Safe to repeat.

-- What pays: 'card' (card_id as before) or 'us_bank_account' (the Stripe payment method below).
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS method_type TEXT NOT NULL DEFAULT 'card';
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS bank_payment_method_id TEXT;
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS bank_name TEXT;
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS bank_last4 TEXT;
-- 'pending' while the bank account waits for the two small deposits to be confirmed; empty when ready.
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS verification TEXT;
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS setup_intent_id TEXT;

-- How each automatic charge was paid, so a bank debit (days to clear) is worded as one.
ALTER TABLE finance_autopay_charges ADD COLUMN IF NOT EXISTS method_type TEXT;
CREATE INDEX IF NOT EXISTS finance_autopay_charges_pi_idx ON finance_autopay_charges (payment_intent_id) WHERE payment_intent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_autopay_setup_idx ON finance_autopay (setup_intent_id) WHERE setup_intent_id IS NOT NULL;

-- "Is a payment for this bill on its way?" (utils/paygira/bankPayments.js): only payments still processing.
DO $$
BEGIN
  IF to_regclass('public.finance_pending_stripe_payments') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS finance_pending_stripe_processing_idx
      ON finance_pending_stripe_payments (assignment_id) WHERE status = 'processing';
  END IF;
END $$;
