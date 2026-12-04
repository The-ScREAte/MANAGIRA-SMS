-- Class discussions: a person can delete their own post (feature class_discussions). Safe to repeat.
-- Soft delete: the row stays (staff still read the original, greyed, for safety review); everyone else sees nothing, and counts and
-- grading leave it out. The server allows it only for the author, with no replies, within two hours.
ALTER TABLE class_discussion_posts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE class_discussion_posts ADD COLUMN IF NOT EXISTS deleted_by_type TEXT;
CREATE INDEX IF NOT EXISTS class_discussion_posts_live_idx ON class_discussion_posts (discussion_id, post_id) WHERE deleted_at IS NULL;
