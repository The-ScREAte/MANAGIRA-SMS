-- Assessments with an answer (feature assessment_answers): a score assessment can carry bands that
-- turn the score into an answer, [{ "from": 50, "to": 100, "label": "Yes" }, ...] in percent of the
-- score the assessment is out of. Empty means a plain score. Safe to repeat.
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS choice_bands JSONB;
