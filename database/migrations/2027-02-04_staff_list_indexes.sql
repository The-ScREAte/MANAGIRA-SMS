-- Users / Employees reads each person's last sign-in from the activity log (one top-1 per person), a school's staff in name
-- order, and a person's subjects by user. Indexes only, safe to repeat; the code works without them.
DO $$
BEGIN
  IF to_regclass('public.organization_activity_logs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_org_activity_logs_last_login
      ON organization_activity_logs (organization_id, user_id, created_at DESC) WHERE action_type = 'Login';
  END IF;
  IF to_regclass('public.users') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_users_org_names
      ON users (organization_id, first_name, last_name);
  END IF;
  IF to_regclass('public.user_subjects') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_user_subjects_subject ON user_subjects (subject_id);
  END IF;
  IF to_regclass('public.user_classes') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_user_classes_user ON user_classes (user_id);
  END IF;
END $$;
