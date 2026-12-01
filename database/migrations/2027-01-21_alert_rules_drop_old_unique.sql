-- alert_rules once had UNIQUE (organization_id, recipient_type, recipient_id, kind). A parent's
-- alerts for one child (student_id > 0) beside the same alert for all children (student_id 0)
-- need one row each, so the person's save answered 500 "duplicate key value". The earlier
-- migration tried to drop that constraint by a name longer than 63 characters, which Postgres
-- had shortened ("..._kin_key"), so it stayed. Drop it by what it covers. Safe to repeat.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'alert_rules'::regclass
      AND con.contype = 'u'
      AND (
        SELECT array_agg(att.attname::text ORDER BY att.attname::text)
        FROM unnest(con.conkey) AS k(attnum)
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
      ) = ARRAY['kind', 'organization_id', 'recipient_id', 'recipient_type']
  LOOP
    EXECUTE format('ALTER TABLE alert_rules DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS alert_rules_unique_idx ON alert_rules (organization_id, recipient_type, recipient_id, kind, student_id);
