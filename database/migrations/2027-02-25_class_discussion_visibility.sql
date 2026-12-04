-- Class discussions: who sees what (feature class_discussions). Safe to repeat.
-- A discussion can show students (and parents) other people's posts always (today's behaviour, the default), only after they post
-- first, only once their grade is posted, from a date and time, or never. A teacher's post can be for everyone or only for one student
-- (their parents and staff see it too).
ALTER TABLE class_discussions ADD COLUMN IF NOT EXISTS students_see TEXT NOT NULL DEFAULT 'always';
ALTER TABLE class_discussions ADD COLUMN IF NOT EXISTS students_see_from TIMESTAMPTZ;
ALTER TABLE class_discussions ADD COLUMN IF NOT EXISTS parents_see TEXT NOT NULL DEFAULT 'all';
ALTER TABLE class_discussions DROP CONSTRAINT IF EXISTS class_discussions_students_see_check;
ALTER TABLE class_discussions ADD CONSTRAINT class_discussions_students_see_check CHECK (students_see IN ('always', 'after_post', 'after_grade', 'from_date', 'never'));
ALTER TABLE class_discussions DROP CONSTRAINT IF EXISTS class_discussions_parents_see_check;
ALTER TABLE class_discussions ADD CONSTRAINT class_discussions_parents_see_check CHECK (parents_see IN ('all', 'own_child'));
ALTER TABLE class_discussion_posts ADD COLUMN IF NOT EXISTS audience_student_id INTEGER;
-- Counting and the "after they post first" rule read a person's own posts, and a delete looks for replies.
CREATE INDEX IF NOT EXISTS class_discussion_posts_person_idx ON class_discussion_posts (discussion_id, author_type, author_id);
CREATE INDEX IF NOT EXISTS class_discussion_posts_reply_idx ON class_discussion_posts (reply_to) WHERE reply_to IS NOT NULL;
