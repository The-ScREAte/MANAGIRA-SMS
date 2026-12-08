-- Class agenda: the homework line of a lesson note is a to-do on the agenda, ticked by the student (or a parent for their
-- child). It is worked out from the note, not stored per day, so its tick is kept against the note and the day it falls on.
-- Safe to run again. (Needs 2027-02-16_class_agenda.sql; it names no lesson_notes foreign key, so the order of the two
-- feature migrations never matters.)
ALTER TABLE class_agenda_done ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS note_id INTEGER;
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS note_day DATE;
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS done_by_kind VARCHAR(10);
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS done_by_id   INTEGER;
ALTER TABLE class_agenda_done DROP CONSTRAINT IF EXISTS class_agenda_done_one_target;
ALTER TABLE class_agenda_done ADD CONSTRAINT class_agenda_done_one_target
  CHECK ((item_id IS NOT NULL AND note_id IS NULL) OR (item_id IS NULL AND note_id IS NOT NULL AND note_day IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS class_agenda_done_note_student ON class_agenda_done (note_id, note_day, student_id) WHERE note_id IS NOT NULL AND student_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS class_agenda_done_note ON class_agenda_done (organization_id, note_id) WHERE note_id IS NOT NULL;
