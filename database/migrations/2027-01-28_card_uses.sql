-- What each saved card is for (Finance › Settings › Cards): Plan is the primary card (is_primary),
-- Payouts lets it pay staff and vendors, Backup is tried when the plan's or a payout's card is
-- declined. Existing cards keep today's behaviour: every active card could pay and back up.
-- Safe to repeat.
ALTER TABLE stored_cards ADD COLUMN IF NOT EXISTS use_for_payouts BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE stored_cards ADD COLUMN IF NOT EXISTS is_backup BOOLEAN NOT NULL DEFAULT TRUE;
-- A payout paid from the school's Stripe balance has no card.
ALTER TABLE org_payouts ALTER COLUMN card_id DROP NOT NULL;
