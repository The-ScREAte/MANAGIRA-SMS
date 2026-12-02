-- Who takes a subject, per term (utils/studentSubjects.js).
--
-- subject_term_settings: one row per subject and term that has been decided on purpose. chosen_only = FALSE
-- means the whole class takes it; TRUE means only the pupils listed in subject_term_students (which may be
-- nobody yet). A subject with no row for a term keeps the older rule (student_subjects), so nothing that
-- is saved today changes: this migration adds tables and writes no rows.
--
-- student_subjects keeps its key (student, subject) and stays the older "own list"; the per-term choices
-- are their own table so a change this term can never reach last term's.

CREATE TABLE IF NOT EXISTS subject_term_settings (
  subject_id      INTEGER NOT NULL REFERENCES subjects(subject_id) ON DELETE CASCADE,
  term_id         INTEGER NOT NULL REFERENCES terms(term_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  chosen_only     BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (subject_id, term_id)
);

CREATE INDEX IF NOT EXISTS subject_term_settings_org_term_idx
  ON subject_term_settings (organization_id, term_id);

CREATE TABLE IF NOT EXISTS subject_term_students (
  subject_id      INTEGER NOT NULL REFERENCES subjects(subject_id) ON DELETE CASCADE,
  term_id         INTEGER NOT NULL REFERENCES terms(term_id) ON DELETE CASCADE,
  student_id      INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (subject_id, term_id, student_id)
);

CREATE INDEX IF NOT EXISTS subject_term_students_student_idx
  ON subject_term_students (student_id, term_id);
CREATE INDEX IF NOT EXISTS subject_term_students_org_term_idx
  ON subject_term_students (organization_id, term_id);
