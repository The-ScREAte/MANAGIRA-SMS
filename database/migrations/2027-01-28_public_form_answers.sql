-- Public forms: a Custom editor section that lives on the school website (filled_by = 'website')
-- and the answers visitors send it. Safe to repeat.
ALTER TABLE custom_sections DROP CONSTRAINT IF EXISTS custom_sections_filled_by_check;
ALTER TABLE custom_sections ADD CONSTRAINT custom_sections_filled_by_check
  CHECK (filled_by IN ('staff', 'parent', 'student', 'driver', 'website'));

CREATE TABLE IF NOT EXISTS public_form_answers (
  id              BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  section_id      INTEGER NOT NULL,
  answers         JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_hash         VARCHAR(64),
  user_agent      VARCHAR(200),
  status          VARCHAR(10) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'spam')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS public_form_answers_section_idx ON public_form_answers (organization_id, section_id, created_at);
