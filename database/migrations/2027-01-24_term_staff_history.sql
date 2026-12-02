-- A dated history of who has been on each class and subject, by school year and term
-- (utils/termStaff.js). It is only a record; no page reads it. A row is one person in one role
-- (main, assistant or subject) from started_at until ended_at (NULL while it still holds).
-- Safe to repeat.
CREATE TABLE IF NOT EXISTS term_staff_history (
  id              BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  school_year_id  INTEGER,
  term_id         INTEGER NOT NULL,
  class_id        INTEGER NOT NULL,
  subject_id      INTEGER,
  user_id         INTEGER NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('main', 'assistant', 'subject')),
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at        TIMESTAMPTZ,
  started_by      INTEGER,
  ended_by        INTEGER,
  source          TEXT NOT NULL DEFAULT 'unknown',
  ended_source    TEXT
);
CREATE INDEX IF NOT EXISTS term_staff_history_term_idx ON term_staff_history (organization_id, term_id, class_id);
CREATE INDEX IF NOT EXISTS term_staff_history_user_idx ON term_staff_history (organization_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS term_staff_history_open_uniq
  ON term_staff_history (organization_id, term_id, class_id, COALESCE(subject_id, 0), user_id, role) WHERE ended_at IS NULL;
