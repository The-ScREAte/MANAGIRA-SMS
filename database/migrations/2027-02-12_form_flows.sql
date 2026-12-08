-- Form approvals (feature form_flows). Safe to repeat.
-- A Custom editor section can say what happens after an answer is sent: steps in order, each one
-- asking someone to approve, to acknowledge, or just telling them. The steps themselves are kept in the
-- section (custom_sections.options->'flow'); these tables keep how far each answer has got.

-- One run per answer (the answer's id is the key, so two saves landing together still make one).
CREATE TABLE IF NOT EXISTS custom_flow_runs (
  run_id          BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  section_id      INTEGER NOT NULL,
  entry_id        INTEGER NOT NULL,
  student_id      INTEGER NOT NULL,
  -- The steps as they were when the run began (changing the section later never changes a run).
  steps           JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- The step being worked on (steps.length once every step is done).
  current_step    INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'running',
  -- How many times it has been started (a declined answer sent again starts a new round).
  round           INTEGER NOT NULL DEFAULT 1,
  -- Changes with every move: a move made from an older look at the run never lands.
  rev             INTEGER NOT NULL DEFAULT 0,
  remind_days     INTEGER NOT NULL DEFAULT 3,
  filler_type     TEXT,
  filler_id       INTEGER,
  filler_name     TEXT,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at     TIMESTAMPTZ,
  CONSTRAINT custom_flow_runs_status_check CHECK (status IN ('running', 'completed', 'declined', 'cancelled'))
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_flow_runs_entry_idx ON custom_flow_runs (entry_id);
CREATE INDEX IF NOT EXISTS custom_flow_runs_org_idx ON custom_flow_runs (organization_id, section_id, status);

-- Who is being asked at the step being worked on. One row per person; the first to answer settles the step.
CREATE TABLE IF NOT EXISTS custom_flow_tasks (
  task_id         BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  run_id          BIGINT NOT NULL,
  round           INTEGER NOT NULL DEFAULT 1,
  step_index      INTEGER NOT NULL,
  person_type     TEXT NOT NULL,
  person_id       INTEGER NOT NULL,
  person_name     TEXT,
  status          TEXT NOT NULL DEFAULT 'waiting',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acted_at        TIMESTAMPTZ,
  reminded_at     TIMESTAMPTZ,
  CONSTRAINT custom_flow_tasks_person_check CHECK (person_type IN ('staff', 'guardian', 'student')),
  CONSTRAINT custom_flow_tasks_status_check CHECK (status IN ('waiting', 'done', 'closed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_flow_tasks_person_idx ON custom_flow_tasks (run_id, round, step_index, person_type, person_id);
CREATE INDEX IF NOT EXISTS custom_flow_tasks_waiting_idx ON custom_flow_tasks (organization_id, person_type, person_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS custom_flow_tasks_due_idx ON custom_flow_tasks (created_at) WHERE status = 'waiting' AND reminded_at IS NULL;

-- What happened, in order: the trail shown beside an answer.
CREATE TABLE IF NOT EXISTS custom_flow_events (
  event_id        BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  run_id          BIGINT NOT NULL,
  round           INTEGER NOT NULL DEFAULT 1,
  step_index      INTEGER,
  kind            TEXT NOT NULL,
  actor_type      TEXT,
  actor_id        INTEGER,
  actor_name      TEXT,
  person_name     TEXT,
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS custom_flow_events_run_idx ON custom_flow_events (run_id, event_id);
