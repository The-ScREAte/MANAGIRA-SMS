-- Posted report cards keep their numbers (feature frozen_report_cards, utils/reportSnapshots.js).
-- When a card is posted, what it printed (each subject's scores, percentage, grade and position, the
-- overall, the class position and the promotion) is kept here; opening the card again shows these,
-- never a fresh calculation, until staff post it again. Safe to repeat. Until it has run, nothing is
-- kept and every card is worked out live as before.
CREATE TABLE IF NOT EXISTS report_card_snapshots (
  organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  class_id INTEGER NOT NULL,
  term_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  posted_by INTEGER,
  data JSONB NOT NULL,
  PRIMARY KEY (organization_id, class_id, term_id, student_id)
);
CREATE INDEX IF NOT EXISTS report_card_snapshots_class_term_idx
  ON report_card_snapshots (organization_id, class_id, term_id);
