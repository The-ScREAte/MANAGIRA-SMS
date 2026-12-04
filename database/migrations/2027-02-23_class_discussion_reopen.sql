-- Class discussions (feature class_discussions): reopen a closed discussion for chosen people. Safe to repeat.
-- A closed discussion is read-only. A teacher can reopen it for everyone (status back to 'open', as before) or for
-- chosen people: their member row carries the day it was reopened for them, and only they can post while the
-- discussion stays closed. Closing (or reopening for everyone) clears the marks again.
ALTER TABLE class_discussion_members ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS class_discussion_members_reopened_idx ON class_discussion_members (discussion_id) WHERE reopened_at IS NOT NULL;
