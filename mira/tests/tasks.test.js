// Mira tasks (services/tasks.js). A database stand-in lets the runner be exercised without a real database.
process.env.MIRA_MOCK_LLM = "true";
const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../config/db");
const tasks = require("../services/tasks");
const confirmGate = require("../services/confirmGate");
const internal = require("../internalApiClient");

const tenant = { organizationId: 63, userId: 240, viewerType: "staff", userRole: "Manager", accountType: "Manager", userEmail: "m@example.org", displayName: "Manager", roleLabel: "Manager", organizationName: "School" };
const access = (held = [], extra = {}) => ({ ok: true, held: new Set(held), notInPlan: new Set(), labels: new Map(), permissions: [], classes: null, features: { mira_tasks: true, mira_forms: true }, schoolTimeZone: "Africa/Accra", ...extra });
const goodSpec = { lookup: { tool: "work_out_date", args: { from: "2026-12-14", add_days: 1 } }, notify: "on_change" };

// ── Spec ──
test("spec: a lookup must be a read the owner may use", () => {
  assert.equal(tasks.validateSpec(goodSpec, { tenant, access: access() }).ok, true);
  const change = tasks.validateSpec({ lookup: { tool: "create_event", args: {} }, notify: "always" }, { tenant, access: access() });
  assert.equal(change.ok, false);
  assert.match(change.problem, /look things up|preview/i);
  assert.equal(tasks.validateSpec({ lookup: { tool: "no_such_tool" }, notify: "always" }, { tenant, access: access() }).ok, false);
});
test("spec: notify, condition and propose are checked", () => {
  const base = { tenant, access: access() };
  assert.equal(tasks.validateSpec({ ...goodSpec, notify: "sometimes" }, base).ok, false);
  assert.equal(tasks.validateSpec({ ...goodSpec, notify: "when_condition" }, base).ok, false, "needs a condition");
  assert.equal(tasks.validateSpec({ ...goodSpec, condition: { path: "totals.n", op: "~", value: 1 } }, base).ok, false, "bad op");
  assert.equal(tasks.validateSpec({ ...goodSpec, notify: "when_condition", condition: { path: "totals.n", op: ">", value: 0 } }, base).ok, true);
  assert.equal(tasks.validateSpec({ ...goodSpec, propose: { tool: "work_out_date" } }, base).ok, false, "a proposal must be a change");
  assert.equal(tasks.validateSpec({ ...goodSpec, propose: { tool: "add_to_my_calendar", args: { title: "x", date: "2026-12-14" } } }, base).ok, true);
});
test("spec: a lookup the person may not use is refused with the reason", () => {
  const out = tasks.validateSpec({ lookup: { tool: "get_form_requests", args: {} }, notify: "always" }, { tenant, access: access([]) });
  assert.equal(out.ok, false);
});

// ── Schedule ──
test("schedule: at most once an hour, exactly one timing", () => {
  assert.equal(tasks.validateSchedule({ every_minutes: 30 }, "UTC").ok, false);
  assert.equal(tasks.validateSchedule({ every_minutes: 60 }, "UTC").ok, true);
  assert.equal(tasks.validateSchedule({ cron: "*/10 * * * *" }, "UTC").ok, false);
  assert.equal(tasks.validateSchedule({ cron: "0 7 * * 1-5" }, "Africa/Accra").ok, true);
  assert.equal(tasks.validateSchedule({ cron: "0 7 * * 1-5", every_minutes: 60 }, "UTC").ok, false);
  assert.equal(tasks.validateSchedule({ cron: "nonsense" }, "UTC").ok, false);
  assert.equal(tasks.validateSchedule({ at: "2020-01-01T00:00:00Z" }, "UTC").ok, false, "in the past");
  assert.equal(tasks.validateSchedule({ at: new Date(Date.now() + 86400e3).toISOString() }, "UTC").ok, true);
  assert.equal(tasks.validateSchedule({ at: new Date(Date.now() + 400 * 86400e3).toISOString() }, "UTC").ok, false, "beyond 180 days");
});
test("schedule: next run follows the school's time zone", () => {
  const from = new Date("2026-12-14T06:30:00Z"); // Monday, 6:30 in Accra (UTC+0)
  assert.equal(tasks.nextRun({ cron: "0 7 * * 1-5" }, "Africa/Accra", from).toISOString(), "2026-12-14T07:00:00.000Z");
  const lagos = tasks.nextRun({ cron: "0 7 * * 1-5" }, "Africa/Lagos", from); // UTC+1: 7:00 local = 06:00 UTC, already past
  assert.equal(lagos.toISOString(), "2026-12-15T06:00:00.000Z");
  assert.equal(tasks.nextRun({ every_minutes: 90 }, "UTC", from).toISOString(), "2026-12-14T08:00:00.000Z");
});

// ── Small helpers ──
test("compare, getPath and the fingerprint", () => {
  assert.equal(tasks.compare(5, { op: ">", value: 3 }), true);
  assert.equal(tasks.compare(5, { op: "<=", value: 3 }), false);
  assert.equal(tasks.compare("Open", { op: "=", value: "Open" }), true);
  assert.equal(tasks.compare("x", { op: ">", value: 3 }), false);
  assert.equal(tasks.getPath({ totals: { n: 4 } }, "totals.n"), 4);
  assert.equal(tasks.getPath({ totals: {} }, "totals.n.x"), undefined);
  assert.equal(tasks.sha256(tasks.stableJson({ b: 1, a: 2 })), tasks.sha256(tasks.stableJson({ a: 2, b: 1 })));
});

// ── The runner ──
function harness({ owner = { activated: true, stillStaff: true, canUse: true }, last_hash = null, spec = goodSpec, activeTasks = 0 } = {}) {
  const calls = { messages: [], runs: [], updates: [], notify: [], sql: [] };
  const original = { query: db.query };
  db.query = async (sql, params) => {
    const text = String(typeof sql === "string" ? sql : sql.text);
    calls.sql.push(text);
    if (/INSERT INTO mira_chat_messages/.test(text)) calls.messages.push(params);
    if (/INSERT INTO mira_task_runs/.test(text)) calls.runs.push(params);
    if (/UPDATE mira_tasks/.test(text)) calls.updates.push({ text, params });
    if (/COUNT\(\*\)::int AS n FROM mira_tasks/.test(text)) return { rows: [{ n: activeTasks }] };
    if (/INSERT INTO mira_chats/.test(text)) return { rows: [{ id: 5 }] };
    if (/INSERT INTO mira_tasks/.test(text)) return { rows: [{ id: 1, chat_id: 5, title: params[3], kind: params[4], spec: JSON.parse(params[5]), schedule: JSON.parse(params[6]), owner: JSON.parse(params[7]), time_zone: params[8], state: "active", tenant_id: 63, owner_user_id: 240 }] };
    return { rows: [] };
  };
  return { calls, restore: () => { db.query = original.query; } };
}
const task = (overrides = {}) => ({
  id: 7, tenant_id: 63, owner_user_id: 240, chat_id: 5, title: "Date check", kind: "watch", spec: goodSpec,
  schedule: { every_minutes: 60 }, owner: { userRole: "Manager", accountType: "Manager", userEmail: "m@example.org", displayName: "Manager", roleLabel: "Manager", organizationName: "School" },
  time_zone: "Africa/Accra", state: "active", last_hash: null, runs: 0, fail_count: 0, ends_at: new Date(Date.now() + 30 * 86400e3), ends_notice_sent: false, ...overrides,
});

// The main app is stood in for by replacing fetch.
function mainApp(owner, notified = []) {
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const text = String(url);
    const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
    if (/\/mira\/owner/.test(text)) return json(owner);
    if (/\/mira\/access/.test(text)) return json({ held: [], permissions: [], notInPlan: [], features: { mira_tasks: true }, schoolTimeZone: "Africa/Accra", classes: null });
    if (/\/mira\/notify/.test(text)) { notified.push(JSON.parse(init.body)); return json({ ok: true }); }
    return json({});
  };
  return () => { global.fetch = realFetch; };
}
process.env.MIRA_SERVICE_TOKEN = process.env.MIRA_SERVICE_TOKEN || "test-token";

test("runner: a first run posts the result in the task's chat and on the bell, costing no model use", async () => {
  const notified = [];
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true }, notified);
  const h = harness();
  const quiet = console.error; console.error = () => {};
  try {
    await tasks.runTask(task());
  } finally { console.error = quiet; h.restore(); unfetch(); }
  assert.equal(h.calls.messages.length, 1, "one update in the chat");
  assert.match(String(h.calls.messages[0][1]), /Task update: Date check/);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].userId, 240);
  assert.equal(h.calls.runs.length, 1);
  assert.equal(h.calls.runs[0][2], "ok");
  assert.equal(h.calls.runs[0][6], 0, "tokens");
});
test("runner: revoked access pauses the task and says why", async () => {
  const notified = [];
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: false }, notified);
  const h = harness();
  const quiet = console.error; console.error = () => {};
  try { await tasks.runTask(task()); } finally { console.error = quiet; h.restore(); unfetch(); }
  assert.ok(h.calls.updates.some((u) => /state = 'paused'/.test(u.text)));
  assert.match(String(h.calls.messages[0][1]), /access changed/);
  assert.equal(h.calls.runs[0][2], "paused");
});
test("runner: nothing is said when nothing changed (on_change)", async () => {
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true });
  const h = harness();
  const first = (() => {
    const seen = require("../services/facts").withFacts("work_out_date", {}, {});
    return seen;
  })();
  assert.ok(first !== undefined);
  const quiet = console.error; console.error = () => {};
  try {
    await tasks.runTask(task());
    const hash = h.calls.updates.map((u) => u.params).find((p) => p && p[3])?.[3];
    assert.ok(hash, "a fingerprint was kept");
    h.calls.messages.length = 0;
    await tasks.runTask(task({ last_hash: hash }));
  } finally { console.error = quiet; h.restore(); unfetch(); }
  assert.equal(h.calls.messages.length, 0, "unchanged result: no message");
});
test("runner: a task never runs a change; a proposal is a 24-hour preview", async () => {
  confirmGate._store.clear();
  const notified = [];
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true }, notified);
  const h = harness();
  const spec = { ...goodSpec, notify: "always", propose: { tool: "add_to_my_calendar", args: { title: "Review dates", date: "2026-12-15" } } };
  const quiet = console.error; console.error = () => {};
  try { await tasks.runTask(task({ spec })); } finally { console.error = quiet; h.restore(); unfetch(); }
  const waiting = confirmGate.waiting({ organizationId: 63, userId: 240 }, 5);
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].tool, "add_to_my_calendar");
  assert.equal(waiting[0].expiresAt - waiting[0].createdAt, 24 * 3600e3);
  assert.equal(waiting[0].turn, -7);
  assert.match(String(h.calls.messages[0][1]), /Preview ready/);
  assert.ok(!h.calls.sql.some((s) => /INSERT INTO mira_calendar|calendar\/add/.test(s)), "the change itself was not made");
});
test("runner: a task past its end date finishes", async () => {
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true });
  const h = harness();
  const quiet = console.error; console.error = () => {};
  try { await tasks.runTask(task({ ends_at: new Date(Date.now() - 1000) })); } finally { console.error = quiet; h.restore(); unfetch(); }
  assert.ok(h.calls.updates.some((u) => u.params && u.params[1] === "done"));
});

// ── Making one ──
test("create: the 11th active task is refused", async () => {
  const h = harness({ activeTasks: 10 });
  const out = await tasks.createTask({ tenant, access: access(), title: "One more", spec: goodSpec, schedule: { every_minutes: 120 }, timeZone: "UTC" });
  h.restore();
  assert.equal(out.ok, false);
  assert.match(out.problem, /10 tasks/);
});
test("create: a good task is made with its own chat and a first run time", async () => {
  const h = harness({ activeTasks: 2 });
  const out = await tasks.createTask({ tenant, access: access(), title: "Date check", spec: goodSpec, schedule: { cron: "0 7 * * 1-5" }, timeZone: "Africa/Accra" });
  h.restore();
  assert.equal(out.ok, true);
  assert.equal(out.task.chat_id, 5);
});

// ── Claiming ──
test("claim: due tasks are taken with a row lock that skips the ones another server holds", () => {
  assert.match(tasks.DUE_SQL, /FOR UPDATE SKIP LOCKED/);
  assert.match(tasks.DUE_SQL, /state = 'active' AND next_run_at <= now\(\)/);
  assert.match(tasks.DUE_SQL, /SET next_run_at = NULL/);
});

// ── The tools ──
const { REGISTRY } = require("../tools");
test("tools: create_task previews first and only creates after confirm", async () => {
  const h = harness({ activeTasks: 0 });
  const args = { title: "Date check", lookup: goodSpec.lookup, notify: "on_change", schedule: { cron: "0 7 * * 1-5" } };
  const preview = await REGISTRY.create_task.handler(args, tenant, { access: access() });
  assert.equal(preview.status, "confirm");
  assert.equal(h.calls.sql.filter((s) => /INSERT INTO mira_tasks/.test(s)).length, 0);
  const done = await REGISTRY.create_task.handler({ ...args, confirm: true }, tenant, { access: access() });
  h.restore();
  assert.equal(done.status, "done");
});
test("tools: a lookup that is a change, or too frequent a schedule, is refused in plain words", async () => {
  const h = harness();
  const bad = await REGISTRY.create_task.handler({ title: "x", lookup: { tool: "create_event", args: {} }, schedule: { every_minutes: 60 } }, tenant, { access: access() });
  const fast = await REGISTRY.create_task.handler({ title: "x", lookup: goodSpec.lookup, schedule: { every_minutes: 5 } }, tenant, { access: access() });
  h.restore();
  assert.equal(bad.status, "needs_info");
  assert.equal(fast.status, "needs_info");
  assert.match(fast.message, /once an hour/);
});
test("tools: the task tools are native previews, levels are set, and cancel counts as a delete word", () => {
  const { NATIVE_PREVIEW } = require("../services/confirmGate");
  const { levelOf } = require("../services/levels");
  const { isDestructiveTool } = require("../services/toolSelector");
  ["create_task", "pause_task", "resume_task", "cancel_task"].forEach((name) => { assert.ok(NATIVE_PREVIEW.has(name), name); assert.equal(levelOf(name, REGISTRY[name]), 1); });
  assert.equal(levelOf("list_tasks", REGISTRY.list_tasks), 0);
  assert.equal(isDestructiveTool("cancel_task"), true, "offered only when the person asked to cancel");
});
test("tools: the task tools need the mira_tasks feature", () => {
  const { checkTool } = require("../services/access");
  assert.equal(checkTool("create_task", tenant, access([], { features: { mira_tasks: false } })).allowed, false);
  assert.equal(checkTool("create_task", tenant, access()).allowed, true);
});

// ── Two servers claiming at once (needs a database; TASKS_DB_TEST=postgres://... on the local copy) ──
test("claim: two workers racing for due tasks run each exactly once", { skip: !process.env.TASKS_DB_TEST }, async () => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.TASKS_DB_TEST, max: 4 });
  // A fresh copy of the schema module: earlier tests ran it against a stand-in and it remembers that.
  delete require.cache[require.resolve("../db/schema")];
  await require("../db/schema").ensureMiraSchema(pool);
  const chat = await pool.query(`INSERT INTO mira_chats (tenant_id, user_id, viewer_type, title) VALUES (990001, 1, 'staff', 'claim test') RETURNING id`);
  try {
    for (let i = 0; i < 5; i += 1) {
      await pool.query(
        `INSERT INTO mira_tasks (tenant_id, owner_user_id, chat_id, title, kind, spec, schedule, next_run_at) VALUES (990001, 1, $1, $2, 'watch', '{}', '{"every_minutes":60}', now() - interval '1 minute')`,
        [chat.rows[0].id, `claim ${i}`]
      );
    }
    const claim = () => pool.query(tasks.DUE_SQL.replace("WHERE id IN (SELECT id FROM mira_tasks WHERE state", "WHERE tenant_id = 990001 AND id IN (SELECT id FROM mira_tasks WHERE tenant_id = 990001 AND state"));
    const [a, b] = await Promise.all([claim(), claim()]);
    const ids = [...a.rows, ...b.rows].map((r) => r.id);
    assert.equal(ids.length, 5, "all five were claimed");
    assert.equal(new Set(ids).size, 5, "none twice");
  } finally {
    await pool.query(`DELETE FROM mira_chats WHERE id = $1`, [chat.rows[0].id]);
    await pool.end();
  }
});

// ── Trap 10: a task made in chat -> preview -> Confirm -> its first run posts a code-written update ──
test("trap 10: create_task preview, Confirm through the one change path, then the first run speaks", async () => {
  const actions = require("../services/actions");
  confirmGate._store.clear();
  const h = harness({ activeTasks: 0 });
  const notified = [];
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true }, notified);
  const quiet = console.error; console.error = () => {};
  try {
    const prepared = await actions.prepareChange({
      tenant, chatId: 11, turn: 3, tool: "create_task", access: access(),
      args: { title: "Date check", lookup: goodSpec.lookup, notify: "always", schedule: { cron: "0 7 * * 1-5" } },
      context: { timeZone: "Africa/Accra" },
    });
    assert.equal(prepared.outcome, "preview");
    assert.ok(prepared.preview, "a preview waits, nothing created");
    assert.equal(h.calls.sql.filter((s) => /INSERT INTO mira_tasks/.test(s)).length, 0);
    const ran = await actions.runConfirmed([prepared.preview], { tenant, chatId: 11, access: access(), context: { timeZone: "Africa/Accra" } });
    assert.deepEqual(ran.outcomes.map((o) => o.state).filter((state) => state === "failed"), [], JSON.stringify(ran.outcomes));
    assert.equal(h.calls.sql.filter((s) => /INSERT INTO mira_tasks/.test(s)).length, 1, "created only after Confirm");
    await tasks.runTask(task({ spec: { ...goodSpec, notify: "always" } }));
  } finally { console.error = quiet; h.restore(); unfetch(); }
  assert.equal(h.calls.messages.length, 1);
  assert.match(String(h.calls.messages[0][1]), /^\*\*Task update: Date check\./);
  assert.equal(notified.length, 1);
});

// ── The school's own account has no bell to post to ──
test("the school account gets the chat message, and no bell call is made", async () => {
  const notified = [];
  const unfetch = mainApp({ activated: true, stillStaff: true, canUse: true, isSchoolAccount: true }, notified);
  const h = harness();
  const quiet = console.error; console.error = () => {};
  try { await tasks.runTask(task({ owner: { userRole: "Manager", accountType: "Organization", displayName: "School", roleLabel: "Organization Owner", organizationName: "School" } })); }
  finally { console.error = quiet; h.restore(); unfetch(); }
  assert.equal(h.calls.messages.length, 1, "the update is in the task's chat");
  assert.equal(notified.length, 0, "no bell note is sent to an id that isn't a staff row");
  assert.equal(tasks.bellFor({ accountType: "Organization" }), false);
  assert.equal(tasks.bellFor({ accountType: "Manager" }), true);
});
