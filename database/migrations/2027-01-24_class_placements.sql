-- Placement history: where a pupil sat, term by term, with dates and a reason (state reports ask for
-- entry and exit dates). enrolled_students.class_id stays the pupil's class in that term now; this
-- table is the history behind it. A pupil with no rows here has one implied placement for the whole
-- term (utils/placements.js), so nothing is backfilled. Safe to repeat.
-- reason / reason_code / note say why the placement began; end_reason / end_reason_code / end_note
-- why it ended (empty while it is open; an open placement runs to the end of its term).
CREATE TABLE IF NOT EXISTS class_placements (
  placement_id    SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  student_id      INTEGER NOT NULL,
  school_year_id  INTEGER,
  term_id         INTEGER NOT NULL,
  class_id        INTEGER NOT NULL,
  start_date      DATE NOT NULL,
  end_date        DATE,
  reason          TEXT NOT NULL DEFAULT 'Enrolled',
  reason_code     TEXT NOT NULL DEFAULT 'ENROLLED',
  note            TEXT,
  end_reason      TEXT,
  end_reason_code TEXT,
  end_note        TEXT,
  changed_by      INTEGER,
  source          TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS class_placements_student_term ON class_placements (organization_id, student_id, term_id);
CREATE INDEX IF NOT EXISTS class_placements_term_open ON class_placements (term_id) WHERE end_date IS NULL;
