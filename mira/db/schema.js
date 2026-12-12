// Mira's own tables - all prefixed `mira_`, never colliding with the main
// app's schema even though they may live in the same physical Postgres
// instance today (see config/db.js). Idempotent DDL, same
// ensureXSchema(db) convention as the main app (utils/smsIntegration.js
// etc.) - called lazily on first use, not eagerly at boot.
let schemaReady = false;

// Everything below, as it is once set up. Read first: ALTER TABLE and CREATE INDEX lock their table even
// when there is nothing to do, and every new server used to run all of them.
const CORE = ["mira_chats", "mira_chats_tenant_user_idx", "mira_chat_messages", "mira_chat_messages_chat_idx",
  "mira_tool_call_log", "mira_tool_call_log_tenant_idx", "mira_usage_ledger", "mira_usage_ledger_tenant_day_idx",
  "mira_tenant_limits", "mira_user_preferences", "mira_previews", "mira_previews_chat_idx",
  "mira_tasks", "mira_tasks_due_idx", "mira_tasks_owner_idx", "mira_task_runs", "mira_task_runs_task_idx"];
const VECTOR = ["mira_embeddings", "mira_embeddings_tenant_idx", "mira_embeddings_vector_idx"];
const COLUMNS = [["mira_chats", "pinned"], ["mira_chat_messages", "class_scope"], ["mira_chat_messages", "feedback"], ["mira_usage_ledger", "cached_tokens"], ["mira_usage_ledger", "turn_id"]];

async function alreadySetUp(db) {
  try {
    const { rows } = await db.query(
      `SELECT
         (SELECT COUNT(*)::int FROM unnest($1::text[]) r WHERE to_regclass('public.' || r) IS NOT NULL) AS core,
         (SELECT COUNT(*)::int FROM unnest($2::text[]) r WHERE to_regclass('public.' || r) IS NOT NULL) AS vector,
         (SELECT COUNT(*)::int FROM information_schema.columns c
            JOIN unnest($3::text[], $4::text[]) AS w(t, col) ON c.table_name = w.t AND c.column_name = w.col
           WHERE c.table_schema = 'public') AS columns,
         EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') AS vector_available`,
      [CORE, VECTOR, COLUMNS.map((c) => c[0]), COLUMNS.map((c) => c[1])]
    );
    const r = rows[0] || {};
    return r.core === CORE.length && r.columns === COLUMNS.length && (r.vector === VECTOR.length || !r.vector_available);
  } catch (_) {
    return false;
  }
}

async function ensureMiraSchema(db) {
  if (schemaReady) return;
  if (await alreadySetUp(db)) {
    schemaReady = true;
    return;
  }

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_chats (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER NOT NULL,
      user_id         INTEGER NOT NULL,
      viewer_type     VARCHAR(10) NOT NULL DEFAULT 'staff' CHECK (viewer_type IN ('staff','guardian','student')),
      title           VARCHAR(255) NOT NULL DEFAULT 'New chat',
      project_id      VARCHAR(64) NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await db.query(`ALTER TABLE mira_chats ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT false`);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_chats_tenant_user_idx ON mira_chats(tenant_id, viewer_type, user_id, updated_at DESC)`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_chat_messages (
      id              SERIAL PRIMARY KEY,
      chat_id         INTEGER NOT NULL REFERENCES mira_chats(id) ON DELETE CASCADE,
      role            VARCHAR(16) NOT NULL CHECK (role IN ('user','assistant','tool')),
      content         TEXT NOT NULL,
      tool_calls      JSONB NULL,
      class_scope     JSONB NULL,
      feedback        VARCHAR(10) NULL CHECK (feedback IN ('like','dislike')),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await db.query(`ALTER TABLE mira_chat_messages ADD COLUMN IF NOT EXISTS class_scope JSONB NULL`);
  await db.query(`ALTER TABLE mira_chat_messages ADD COLUMN IF NOT EXISTS feedback VARCHAR(10) NULL`);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_chat_messages_chat_idx ON mira_chat_messages(chat_id, created_at ASC)`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_tool_call_log (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER NOT NULL,
      user_id         INTEGER NOT NULL,
      chat_id         INTEGER NULL REFERENCES mira_chats(id) ON DELETE SET NULL,
      tool_name       VARCHAR(64) NOT NULL,
      arguments       JSONB NOT NULL DEFAULT '{}'::jsonb,
      result_summary  TEXT NULL,
      status          VARCHAR(16) NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','denied','error')),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_tool_call_log_tenant_idx ON mira_tool_call_log(tenant_id, created_at DESC)`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_usage_ledger (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER NOT NULL,
      user_id         INTEGER NOT NULL,
      provider        VARCHAR(32) NOT NULL,
      model           VARCHAR(64) NOT NULL,
      prompt_tokens   INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await db.query(`ALTER TABLE mira_usage_ledger ADD COLUMN IF NOT EXISTS cached_tokens INTEGER NOT NULL DEFAULT 0`);
  await db.query(`ALTER TABLE mira_usage_ledger ADD COLUMN IF NOT EXISTS turn_id VARCHAR(36) NULL`);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_usage_ledger_tenant_day_idx ON mira_usage_ledger(tenant_id, created_at)`);

  // Mira tasks (services/tasks.js): jobs a person gave Mira in words, run by code on a schedule.
  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_tasks (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER NOT NULL,
      owner_user_id   INTEGER NOT NULL,
      chat_id         INTEGER NOT NULL REFERENCES mira_chats(id) ON DELETE CASCADE,
      title           VARCHAR(160) NOT NULL,
      kind            VARCHAR(16) NOT NULL CHECK (kind IN ('watch','digest','reminder','chase')),
      spec            JSONB NOT NULL,
      schedule        JSONB NOT NULL,
      owner           JSONB NOT NULL DEFAULT '{}'::jsonb,
      time_zone       VARCHAR(64) NULL,
      state           VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','done','cancelled','failed')),
      next_run_at     TIMESTAMPTZ NULL,
      last_run_at     TIMESTAMPTZ NULL,
      last_hash       TEXT NULL,
      last_summary    TEXT NULL,
      last_notified_at TIMESTAMPTZ NULL,
      runs            INTEGER NOT NULL DEFAULT 0,
      fail_count      INTEGER NOT NULL DEFAULT 0,
      ends_notice_sent BOOLEAN NOT NULL DEFAULT FALSE,
      ends_at         TIMESTAMPTZ NOT NULL DEFAULT now() + interval '90 days',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_tasks_due_idx ON mira_tasks(state, next_run_at)`);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_tasks_owner_idx ON mira_tasks(tenant_id, owner_user_id)`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_task_runs (
      id          SERIAL PRIMARY KEY,
      task_id     INTEGER NOT NULL REFERENCES mira_tasks(id) ON DELETE CASCADE,
      started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ NULL,
      status      VARCHAR(16) NOT NULL CHECK (status IN ('ok','error','skipped','paused')),
      summary     TEXT NULL,
      changed     BOOLEAN NULL,
      preview_id  TEXT NULL,
      tokens      INTEGER NOT NULL DEFAULT 0
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_task_runs_task_idx ON mira_task_runs(task_id, started_at DESC)`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_tenant_limits (
      tenant_id             INTEGER PRIMARY KEY,
      daily_cost_cap_usd    NUMERIC(10,2) NULL,
      monthly_cost_cap_usd  NUMERIC(10,2) NULL,
      requests_per_minute   INTEGER NOT NULL DEFAULT 20,
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_user_preferences (
      tenant_id           INTEGER NOT NULL,
      viewer_type         VARCHAR(10) NOT NULL DEFAULT 'staff' CHECK (viewer_type IN ('staff','guardian','student')),
      user_id             INTEGER NOT NULL,
      custom_instructions TEXT NULL,
      chat_font           VARCHAR(32) NULL,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, viewer_type, user_id)
    )
  `);

  // Previews waiting for the person's Confirm (services/confirmGate.js): kept here so a restart
  // doesn't lose them, and so each is run once only, even across servers. Rows clear away a day
  // after they expire. organization_id ties them to the school (utils/shards/schoolTables.js).
  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_previews (
      id              TEXT PRIMARY KEY,
      organization_id INTEGER NOT NULL,
      user_id         INTEGER NOT NULL,
      chat_id         INTEGER NOT NULL,
      turn            INTEGER NOT NULL DEFAULT 0,
      tool            VARCHAR(64) NOT NULL,
      args            JSONB NOT NULL DEFAULT '{}'::jsonb,
      details_key     TEXT NOT NULL DEFAULT '',
      level           SMALLINT NOT NULL,
      label           TEXT NOT NULL DEFAULT '',
      key_detail      TEXT NOT NULL DEFAULT '',
      state           VARCHAR(16) NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','done','cancelled')),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at      TIMESTAMPTZ NOT NULL
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_previews_chat_idx ON mira_previews(organization_id, user_id, chat_id, expires_at)`);

  // Vector store. Without it Mira still works and answers from the school's
  // data; only the documentation search is skipped.
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS vector`);
  } catch (error) {
    console.error("[mira/schema] documentation search is off, the vector extension isn't available:", error.message);
    schemaReady = true;
    return;
  }
  await db.query(`
    CREATE TABLE IF NOT EXISTS mira_embeddings (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER NOT NULL,
      source_type     VARCHAR(32) NOT NULL,
      source_id       VARCHAR(64) NOT NULL,
      content         TEXT NOT NULL,
      embedding       VECTOR(1536) NOT NULL,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, source_type, source_id)
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS mira_embeddings_tenant_idx ON mira_embeddings(tenant_id, source_type)`);
  await db.query(`
    CREATE INDEX IF NOT EXISTS mira_embeddings_vector_idx ON mira_embeddings
    USING hnsw (embedding vector_cosine_ops)
  `);

  schemaReady = true;
}

module.exports = { ensureMiraSchema };
