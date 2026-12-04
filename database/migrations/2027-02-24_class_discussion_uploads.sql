-- Class discussions: files sent straight to storage (feature class_discussions). Safe to repeat.
-- A file (a video, a long recording, a big document) never passes through the app server: the browser asks for a short-lived upload
-- address, sends the file to private storage under discussions/<school>/<discussion>/pending/, and a "complete" call checks its size and
-- first bytes before it is kept. This table is the list of those uploads; a post uses a 'ready' one once. Pending ones nobody used are
-- removed after a day by the discussion-uploads-cleanup job.
CREATE TABLE IF NOT EXISTS class_discussion_uploads (
  upload_id        SERIAL PRIMARY KEY,
  discussion_id    INTEGER NOT NULL REFERENCES class_discussions(discussion_id) ON DELETE CASCADE,
  organization_id  INTEGER NOT NULL,
  owner_type       TEXT NOT NULL,
  owner_id         INTEGER NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'file',
  file_name        VARCHAR(200) NOT NULL,
  content_type     VARCHAR(120) NOT NULL DEFAULT 'application/octet-stream',
  declared_size    BIGINT NOT NULL DEFAULT 0,
  size_bytes       BIGINT NOT NULL DEFAULT 0,
  pending_key      TEXT NOT NULL,
  storage_key      TEXT,
  thumb_key        TEXT,
  width            INTEGER,
  height           INTEGER,
  status           TEXT NOT NULL DEFAULT 'pending',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at     TIMESTAMPTZ,
  CONSTRAINT class_discussion_uploads_status_check CHECK (status IN ('pending', 'ready', 'used'))
);
CREATE INDEX IF NOT EXISTS class_discussion_uploads_owner_idx ON class_discussion_uploads (discussion_id, owner_type, owner_id, status);
CREATE INDEX IF NOT EXISTS class_discussion_uploads_old_idx ON class_discussion_uploads (created_at) WHERE status <> 'used';

-- Videos and recordings are attachments too.
ALTER TABLE class_discussion_attachments DROP CONSTRAINT IF EXISTS class_discussion_attachments_kind_check;
ALTER TABLE class_discussion_attachments ADD CONSTRAINT class_discussion_attachments_kind_check CHECK (kind IN ('image', 'file', 'video', 'audio'));
ALTER TABLE class_discussion_attachments ALTER COLUMN size_bytes TYPE BIGINT;
