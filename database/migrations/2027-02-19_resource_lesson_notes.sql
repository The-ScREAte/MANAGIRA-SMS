-- A lesson note as a resource on a question set (feature lesson_notes, utils/lessonNoteResources.js): the resource points at
-- the note by id; the note's words and files are never copied, and no storage address is kept on the row (file_url stays empty).
-- Safe to run again.
ALTER TABLE assessment_set_resources ADD COLUMN IF NOT EXISTS lesson_note_id INTEGER;
CREATE INDEX IF NOT EXISTS assessment_set_resources_note ON assessment_set_resources (organization_id, lesson_note_id) WHERE lesson_note_id IS NOT NULL;
