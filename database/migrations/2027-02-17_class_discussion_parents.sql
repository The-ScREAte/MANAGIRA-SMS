-- Class discussions: parents can join (feature class_discussions). Safe to repeat.
-- A teacher can include the parents of the invited students (or of the whole class) in a discussion. Parents read and post like
-- students do, shown to others as "Parent of <child, first name and last initial>"; a parent's post remembers which child they
-- posted for. A parent can be paused or removed like a student (a member row of type 'guardian').
ALTER TABLE class_discussions ADD COLUMN IF NOT EXISTS parents_join BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE class_discussion_posts ADD COLUMN IF NOT EXISTS author_child_id INTEGER;

ALTER TABLE class_discussion_posts DROP CONSTRAINT IF EXISTS class_discussion_posts_author_check;
ALTER TABLE class_discussion_posts ADD CONSTRAINT class_discussion_posts_author_check CHECK (author_type IN ('student', 'staff', 'school', 'guardian'));

ALTER TABLE class_discussion_members DROP CONSTRAINT IF EXISTS class_discussion_members_type_check;
ALTER TABLE class_discussion_members ADD CONSTRAINT class_discussion_members_type_check CHECK (person_type IN ('student', 'staff', 'guardian'));
