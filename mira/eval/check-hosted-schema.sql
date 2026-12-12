-- READ-ONLY. For the hosted database. Shows whether Mira's newer tables and columns are there
-- (created by "create if missing" code the first time Mira's schema setup ran against it).
-- Nothing here changes anything: every statement is a SELECT.
SELECT 'mira_tasks'         AS what, to_regclass('public.mira_tasks')     IS NOT NULL AS exists
UNION ALL SELECT 'mira_task_runs',       to_regclass('public.mira_task_runs') IS NOT NULL
UNION ALL SELECT 'mira_usage_ledger.cached_tokens',
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'mira_usage_ledger' AND column_name = 'cached_tokens')
UNION ALL SELECT 'mira_usage_ledger.turn_id',
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'mira_usage_ledger' AND column_name = 'turn_id');

-- If mira_tasks exists: it should be empty until the mira_tasks feature is switched on for a school.
-- SELECT COUNT(*) AS tasks FROM mira_tasks;
