-- Finance › Payments reads each page's refund rows by the payment they were recorded as (ledger_payment_id), and deleting
-- a payment looks for refunds pointing at it: an index keeps both from reading every school's refunds. Safe to repeat.
CREATE INDEX IF NOT EXISTS finance_refunds_ledger_payment_idx ON finance_refunds (ledger_payment_id) WHERE ledger_payment_id IS NOT NULL;
