-- Parents & guardians reads one page of parents at a time: a parent's last sign-in is the newest 'Login' of their
-- own (user_role = 'Guardian'; staff ids overlap numerically), and the list runs in name order within a school.
-- Indexes only, safe to repeat; the code works without them.
DO $$
BEGIN
  IF to_regclass('public.organization_activity_logs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_org_activity_logs_guardian_login
      ON organization_activity_logs (organization_id, user_id, created_at DESC)
      WHERE action_type = 'Login' AND user_role = 'Guardian';
  END IF;
  IF to_regclass('public.guardian_profiles') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_guardian_profiles_org_order
      ON guardian_profiles (organization_id, first_name, last_name, guardian_id DESC);
  END IF;
  IF to_regclass('public.guardian_students') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_guardian_students_student_guardian
      ON guardian_students (student_id, guardian_id);
  END IF;
END $$;
