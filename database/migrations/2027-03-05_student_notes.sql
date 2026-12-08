-- Student notes (utils/studentNotes.js, feature student_notes): working notes staff keep on a student,
-- with formatted text. Safe to run again.
--   source: staff (written on the student page or Add / Edit student), form (kept for later),
--           admission (the family's note on the online application), migration (from a school's old system).
--   visibility: staff = staff who can open the student; managers = managers and supervisors only.
CREATE TABLE IF NOT EXISTS student_notes (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  title TEXT,
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'staff',
  visibility TEXT NOT NULL DEFAULT 'staff',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited BOOLEAN NOT NULL DEFAULT FALSE
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_notes_source_check') THEN
    ALTER TABLE student_notes ADD CONSTRAINT student_notes_source_check CHECK (source IN ('staff', 'form', 'admission', 'migration'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_notes_visibility_check') THEN
    ALTER TABLE student_notes ADD CONSTRAINT student_notes_visibility_check CHECK (visibility IN ('staff', 'managers'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_student_notes_student ON student_notes (organization_id, student_id, pinned DESC, created_at DESC);

-- The school's choice: ask for a note on the online application (Admission Settings › Student fields). Off until chosen.
CREATE TABLE IF NOT EXISTS student_note_settings (
  organization_id INTEGER PRIMARY KEY REFERENCES organizations(organization_id) ON DELETE CASCADE,
  on_application BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- What a family typed in the note box of the online application, kept with the pending application
-- until it is approved (then it becomes the student's first note, source 'admission').
ALTER TABLE pending_students ADD COLUMN IF NOT EXISTS admission_note TEXT;
