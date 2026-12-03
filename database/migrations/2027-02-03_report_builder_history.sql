-- Report Builder's Report card history (and its per-class summary) reads the same tables as the Report history
-- panel, by school, class, term, student and batch. Indexes only, safe to repeat; the code works without them.
DO $$
BEGIN
  IF to_regclass('public.delivery_audit_history') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_delivery_audit_org_batch
      ON delivery_audit_history (organization_id, batch_id) WHERE batch_id IS NOT NULL;
  END IF;
  IF to_regclass('public.email_history') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_email_history_org_class_term
      ON email_history (organization_id, class_id, term_id, created_at DESC);
  END IF;
END $$;
