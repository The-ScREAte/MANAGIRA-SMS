-- Subject / course descriptions (feature subject_descriptions, utils/subjectDescriptions.js): what a subject is and what it
-- asks of a student, written by the school with a small rich text editor. The formatted copy is sanitized when saved and again
-- when read; the plain copy is for length checks and previews. Empty = no description (no info icon is shown anywhere).
-- Safe to run again.
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS description_html TEXT;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS description_text TEXT;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS description_updated_at TIMESTAMPTZ;
