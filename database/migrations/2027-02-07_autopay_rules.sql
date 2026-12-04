-- Automatic payments by kind of bill (utils/paygira/autopay.js). Safe to repeat.
-- A parent chooses which kinds of bill are paid automatically: 'one_time', 'recurring', 'installment' and
-- 'agreement' (a bill made by a yearly agreement). NULL means every kind, which is what every parent who
-- turned automatic payments on before this had, so nobody's charges change.
ALTER TABLE finance_autopay ADD COLUMN IF NOT EXISTS kinds TEXT[];
