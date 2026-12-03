-- Report history (Reports > Term reports > History) reads these tables by school, class, term and time.
-- delivery_audit_history is made by the app the first time something is sent, so every statement waits
-- for the table to exist. Safe to repeat.
DO $$
BEGIN
  IF to_regclass('public.delivery_audit_history') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_delivery_audit_org_event_student
      ON delivery_audit_history (organization_id, event_name, student_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_delivery_audit_org_class_term
      ON delivery_audit_history (organization_id, class_id, term_id, created_at DESC);
  END IF;
  IF to_regclass('public.email_history') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_email_history_org_created
      ON email_history (organization_id, created_at DESC);
  END IF;
  IF to_regclass('public.posted_report_cards') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_posted_report_cards_org_posted
      ON posted_report_cards (organization_id, posted_at DESC);
  END IF;
END $$;
