-- Class agenda (feature class_agenda, utils/classAgenda.js): the items a teacher puts on a class's
-- agenda for a day (a to-do with a tick box, or a plain note), and who ticked a to-do off.
-- Safe to run again. Both tables carry organization_id, so a school's move finds them by itself.
CREATE TABLE IF NOT EXISTS class_agenda_items (
  id              SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  class_id        INTEGER NOT NULL,
  term_id         INTEGER,
  item_date       DATE NOT NULL,
  title           VARCHAR(200) NOT NULL,
  note            TEXT,
  kind            VARCHAR(8) NOT NULL DEFAULT 'note',
  subject_ids     INTEGER[] NOT NULL DEFAULT '{}',
  created_by      INTEGER,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_agenda_items_kind_check CHECK (kind IN ('todo', 'note'))
);
CREATE INDEX IF NOT EXISTS class_agenda_items_class_day ON class_agenda_items (organization_id, class_id, item_date);

-- A tick: a student's own (student_id) or a member of staff's own (user_id), never both.
CREATE TABLE IF NOT EXISTS class_agenda_done (
  id              SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  item_id         INTEGER NOT NULL REFERENCES class_agenda_items (id) ON DELETE CASCADE,
  student_id      INTEGER,
  user_id         INTEGER,
  done_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_agenda_done_one_owner CHECK ((student_id IS NULL) <> (user_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS class_agenda_done_student ON class_agenda_done (item_id, student_id) WHERE student_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS class_agenda_done_user ON class_agenda_done (item_id, user_id) WHERE user_id IS NOT NULL;

-- Who ticked it: a student's own tick (the student), or a parent for their child (guardian). Older rows have neither
-- and count as the student's own. A tick by staff (user_id) has no marker.
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS done_by_kind VARCHAR(10);
ALTER TABLE class_agenda_done ADD COLUMN IF NOT EXISTS done_by_id   INTEGER;
