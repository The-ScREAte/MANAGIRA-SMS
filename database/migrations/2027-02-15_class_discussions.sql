-- Class discussions (feature class_discussions). Safe to repeat.
-- A teacher opens a discussion board in a class, invites the whole class or chosen students (and
-- colleagues), and they talk: text, pictures and files. Posts are never deleted: a teacher hides one
-- (it stays, for staff) and closes or reopens the whole discussion. No direct messages exist.
-- Every table carries organization_id, so a school's rows move and go with the school.
-- class_id is deliberately not a foreign key: a class holding a discussion is protected by
-- utils/recordGuards.js (attached data), and a school's own deletion removes everything by organization.

CREATE TABLE IF NOT EXISTS class_discussions (
  discussion_id    SERIAL PRIMARY KEY,
  organization_id  INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  class_id         INTEGER NOT NULL,
  title            VARCHAR(120) NOT NULL,
  description      VARCHAR(600) NOT NULL DEFAULT '',
  -- 'class': every student of the class (now and later); 'chosen': only students with a member row.
  audience         TEXT NOT NULL DEFAULT 'chosen',
  allow_files      BOOLEAN NOT NULL DEFAULT TRUE,
  -- Off: only staff post, students read.
  allow_replies    BOOLEAN NOT NULL DEFAULT TRUE,
  status           TEXT NOT NULL DEFAULT 'open',
  pinned           BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_type  TEXT NOT NULL DEFAULT 'staff',
  created_by_id    INTEGER,
  created_by_name  VARCHAR(160) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at        TIMESTAMPTZ,
  closed_by_name   VARCHAR(160),
  last_post_at     TIMESTAMPTZ,
  post_count       INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT class_discussions_audience_check CHECK (audience IN ('class', 'chosen')),
  CONSTRAINT class_discussions_status_check CHECK (status IN ('open', 'closed'))
);
CREATE INDEX IF NOT EXISTS class_discussions_class_idx ON class_discussions (organization_id, class_id, status);

-- Chosen students, invited colleagues, and the exceptions for a whole-class discussion (a student
-- removed or muted). A removed person has no access; a muted one reads but can't post.
CREATE TABLE IF NOT EXISTS class_discussion_members (
  member_id        SERIAL PRIMARY KEY,
  discussion_id    INTEGER NOT NULL REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  organization_id  INTEGER NOT NULL,
  person_type      TEXT NOT NULL,
  person_id        INTEGER NOT NULL,
  state            TEXT NOT NULL DEFAULT 'active',
  invited_by_name  VARCHAR(160),
  invited_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  state_changed_at TIMESTAMPTZ,
  state_changed_by VARCHAR(160),
  CONSTRAINT class_discussion_members_type_check CHECK (person_type IN ('student', 'staff')),
  CONSTRAINT class_discussion_members_state_check CHECK (state IN ('active', 'muted', 'removed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS class_discussion_members_one_idx ON class_discussion_members (discussion_id, person_type, person_id);
CREATE INDEX IF NOT EXISTS class_discussion_members_person_idx ON class_discussion_members (organization_id, person_type, person_id);

CREATE TABLE IF NOT EXISTS class_discussion_posts (
  post_id          SERIAL PRIMARY KEY,
  discussion_id    INTEGER NOT NULL REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  organization_id  INTEGER NOT NULL,
  -- 'school' is the school's own account (author_id is the school's id).
  author_type      TEXT NOT NULL,
  author_id        INTEGER NOT NULL,
  body             TEXT NOT NULL DEFAULT '',
  reply_to         INTEGER,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set when a post is hidden or shown again, so a page that is open learns of it.
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hidden_at        TIMESTAMPTZ,
  hidden_by_name   VARCHAR(160),
  hidden_reason    VARCHAR(300),
  report_count     INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT class_discussion_posts_author_check CHECK (author_type IN ('student', 'staff', 'school'))
);
CREATE INDEX IF NOT EXISTS class_discussion_posts_thread_idx ON class_discussion_posts (discussion_id, post_id);
CREATE INDEX IF NOT EXISTS class_discussion_posts_author_idx ON class_discussion_posts (organization_id, author_type, author_id, created_at);
CREATE INDEX IF NOT EXISTS class_discussion_posts_changed_idx ON class_discussion_posts (discussion_id, updated_at);

-- Files on a post. A picture is drawn again on the server (location data dropped, at most 1600 px)
-- and has a small thumbnail; every other file is kept as it came. All of it is private storage under
-- discussions/<school>/<discussion>/ and opened only through the discussion's own route.
CREATE TABLE IF NOT EXISTS class_discussion_attachments (
  attachment_id    SERIAL PRIMARY KEY,
  post_id          INTEGER NOT NULL REFERENCES class_discussion_posts(post_id) ON DELETE CASCADE,
  discussion_id    INTEGER NOT NULL,
  organization_id  INTEGER NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'file',
  file_name        VARCHAR(200) NOT NULL,
  content_type     VARCHAR(120) NOT NULL DEFAULT 'application/octet-stream',
  size_bytes       INTEGER NOT NULL DEFAULT 0,
  storage_key      TEXT NOT NULL,
  thumb_key        TEXT,
  width            INTEGER,
  height           INTEGER,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_discussion_attachments_kind_check CHECK (kind IN ('image', 'file'))
);
CREATE INDEX IF NOT EXISTS class_discussion_attachments_post_idx ON class_discussion_attachments (post_id);
CREATE INDEX IF NOT EXISTS class_discussion_attachments_discussion_idx ON class_discussion_attachments (discussion_id);

-- A student's (or parent's, or colleague's) report of a post. One per person and post.
CREATE TABLE IF NOT EXISTS class_discussion_reports (
  report_id        SERIAL PRIMARY KEY,
  post_id          INTEGER NOT NULL REFERENCES class_discussion_posts(post_id) ON DELETE CASCADE,
  discussion_id    INTEGER NOT NULL,
  organization_id  INTEGER NOT NULL,
  reporter_type    TEXT NOT NULL,
  reporter_id      INTEGER NOT NULL,
  reason           VARCHAR(300) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at      TIMESTAMPTZ,
  resolved_by_name VARCHAR(160)
);
CREATE UNIQUE INDEX IF NOT EXISTS class_discussion_reports_one_idx ON class_discussion_reports (post_id, reporter_type, reporter_id);
CREATE INDEX IF NOT EXISTS class_discussion_reports_open_idx ON class_discussion_reports (discussion_id) WHERE resolved_at IS NULL;

-- What each person has read, so the list can show how many posts are new. One row per person and
-- discussion, written only while they have the discussion open.
CREATE TABLE IF NOT EXISTS class_discussion_reads (
  discussion_id    INTEGER NOT NULL REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  person_type      TEXT NOT NULL,
  person_id        INTEGER NOT NULL,
  organization_id  INTEGER NOT NULL,
  last_post_id     INTEGER NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (discussion_id, person_type, person_id)
);
