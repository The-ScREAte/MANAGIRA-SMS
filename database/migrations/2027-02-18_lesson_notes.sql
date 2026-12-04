-- Lesson notes (feature lesson_notes, utils/lessonNotes.js): what a teacher taught in a class on a day, kept as a
-- draft or posted to the class's Agenda, and the inspection of posted notes by the people who hold Inspect Lesson
-- Notes (Management › Lesson notes) for the classes whose Class settings turn "Inspect lesson notes" on.
-- Safe to run again. Every table carries organization_id, so a school's move finds them by itself.
CREATE TABLE IF NOT EXISTS lesson_notes (
  id              SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  class_id        INTEGER NOT NULL,
  subject_id      INTEGER,
  term_id         INTEGER,
  -- note_date is the first day. A note covers a day, a school week (Monday to Friday) or a range of days; no row is kept per day.
  note_date       DATE NOT NULL,
  end_date        DATE,
  span            VARCHAR(5) NOT NULL DEFAULT 'day',
  -- Hidden from families and students until this day; each audience also needs its own yes and the class's Share with › Lesson notes.
  visible_from    DATE,
  to_students     BOOLEAN NOT NULL DEFAULT FALSE,
  to_parents      BOOLEAN NOT NULL DEFAULT FALSE,
  title           VARCHAR(200) NOT NULL,
  objectives      TEXT,
  body_html       TEXT,
  homework        TEXT,
  status          VARCHAR(8) NOT NULL DEFAULT 'draft',
  -- none: not in the queue (a draft, or its class doesn't inspect), waiting, reviewed, changes (needs changes)
  review_status   VARCHAR(8) NOT NULL DEFAULT 'none',
  created_by      INTEGER NOT NULL,
  created_by_name TEXT,
  posted_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT lesson_notes_status_check CHECK (status IN ('draft', 'posted')),
  CONSTRAINT lesson_notes_review_check CHECK (review_status IN ('none', 'waiting', 'reviewed', 'changes'))
);
CREATE INDEX IF NOT EXISTS lesson_notes_class_day ON lesson_notes (organization_id, class_id, note_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS lesson_notes_queue ON lesson_notes (organization_id, status, review_status, note_date DESC);
CREATE INDEX IF NOT EXISTS lesson_notes_author ON lesson_notes (organization_id, created_by, note_date DESC);

-- Who looked at a posted note and what they said: kept for good, so the teacher keeps a trail.
CREATE TABLE IF NOT EXISTS lesson_note_reviews (
  id              SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  note_id         INTEGER NOT NULL REFERENCES lesson_notes (id) ON DELETE CASCADE,
  reviewer_id     INTEGER,
  reviewer_name   TEXT,
  decision        VARCHAR(8) NOT NULL,
  comment         TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT lesson_note_reviews_decision_check CHECK (decision IN ('reviewed', 'changes'))
);
CREATE INDEX IF NOT EXISTS lesson_note_reviews_note ON lesson_note_reviews (note_id, created_at);

-- Files on a note: private storage under lesson-notes/<school>/<note>/, opened only through the note's own route.
CREATE TABLE IF NOT EXISTS lesson_note_files (
  id              SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  note_id         INTEGER NOT NULL REFERENCES lesson_notes (id) ON DELETE CASCADE,
  kind            VARCHAR(8) NOT NULL DEFAULT 'file',
  file_name       TEXT NOT NULL,
  content_type    TEXT,
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  storage_key     TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS lesson_note_files_note ON lesson_note_files (note_id);

-- A database that made the table before a note could cover more than a day gets the same columns and rules (safe to repeat).
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS end_date DATE;
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS span VARCHAR(5) NOT NULL DEFAULT 'day';
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS visible_from DATE;
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS to_students BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS to_parents BOOLEAN NOT NULL DEFAULT FALSE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lesson_notes_span_check') THEN
    ALTER TABLE lesson_notes ADD CONSTRAINT lesson_notes_span_check CHECK (span IN ('day', 'week', 'range'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lesson_notes_end_check') THEN
    ALTER TABLE lesson_notes ADD CONSTRAINT lesson_notes_end_check CHECK (end_date IS NULL OR end_date >= note_date);
  END IF;
END $$;
