-- Graded class discussions (feature discussion_grading). Safe to repeat; only adds.
-- A discussion can be a gradebook assessment: the link keeps the rules (how many posts and replies, their share of the
-- grade, the cut-off) and the assessment the grades go into. The marking screen keeps a student's suggested score,
-- the quality points the teacher gave and a comment; the grade itself lives in assessment_results like any other.

-- Marks an assessment that was made from a discussion, so the Google Classroom sync leaves it out.
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS source TEXT;

CREATE TABLE IF NOT EXISTS class_discussion_grading (
  discussion_id    INTEGER PRIMARY KEY REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  organization_id  INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  assessment_id    INTEGER NOT NULL REFERENCES assessments(assessment_id) ON DELETE CASCADE,
  class_id         INTEGER NOT NULL,
  subject_id       INTEGER NOT NULL,
  term_id          INTEGER NOT NULL,
  -- Off: posts stop counting, the assessment and the grades stay.
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  -- { postsNeeded, postsShare, repliesNeeded, repliesShare, qualityShare }, shares in percent adding to 100.
  rules            JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Posts after this time don't count (empty: when the discussion closes).
  counts_until     TIMESTAMPTZ,
  created_by       INTEGER,
  created_by_name  VARCHAR(160) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS class_discussion_grading_assessment_idx ON class_discussion_grading (assessment_id);
CREATE INDEX IF NOT EXISTS class_discussion_grading_class_idx ON class_discussion_grading (organization_id, class_id, term_id);

CREATE TABLE IF NOT EXISTS class_discussion_grades (
  discussion_id    INTEGER NOT NULL REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  student_id       INTEGER NOT NULL,
  organization_id  INTEGER NOT NULL,
  -- 'suggested': proposed by "Suggest all" and waiting for the teacher; 'graded': the teacher saved it (the score is in the gradebook).
  status           TEXT NOT NULL DEFAULT 'suggested',
  suggested_score  NUMERIC(6,2),
  quality          NUMERIC(6,2) NOT NULL DEFAULT 0,
  comment          VARCHAR(500) NOT NULL DEFAULT '',
  updated_by_name  VARCHAR(160),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (discussion_id, student_id),
  CONSTRAINT class_discussion_grades_status_check CHECK (status IN ('suggested', 'graded'))
);
CREATE INDEX IF NOT EXISTS class_discussion_grades_org_idx ON class_discussion_grades (organization_id, discussion_id);
