-- One enrollment per school per term: two saves at once could each create the term's enrollment,
-- and a pupil could then sit in two classes in one term. Safe to repeat.
-- The index is made only when no term already has two enrollments; if some do, this file says so
-- and changes nothing: scripts/mergeDuplicateEnrollments.js --apply then merges them and makes the index.
-- Until the index exists, utils/enrollmentKeeper.js enrollmentFor keeps to one with an advisory lock.
DO $$
DECLARE
  v_dupes INTEGER;
BEGIN
  IF to_regclass('public.enrollments') IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass('public.enrollments_one_per_term') IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT COUNT(*) INTO v_dupes FROM (
    SELECT 1 FROM enrollments WHERE term_id IS NOT NULL GROUP BY organization_id, term_id HAVING COUNT(*) > 1
  ) d;
  IF v_dupes > 0 THEN
    RAISE NOTICE 'enrollments_one_per_term not created: % term(s) have more than one enrollment. scripts/mergeDuplicateEnrollments.js --apply merges them and makes the index.', v_dupes;
    RETURN;
  END IF;
  CREATE UNIQUE INDEX enrollments_one_per_term ON enrollments (organization_id, term_id);
END $$;
