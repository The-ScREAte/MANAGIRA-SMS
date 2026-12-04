-- Activities made together for several classes (the Create pop-up's Activity tab) share one key, so the
-- calendar and Management show them as one, a family gets one notice and one reminder, and changing or
-- deleting one changes them all (utils/classActivities.js saveActivityBatch). Safe to repeat; until it has
-- run, every activity stands alone as before.
ALTER TABLE IF EXISTS class_activities
  ADD COLUMN IF NOT EXISTS batch_key TEXT;

CREATE INDEX IF NOT EXISTS idx_class_activities_batch
  ON class_activities (organization_id, batch_key) WHERE batch_key IS NOT NULL;
