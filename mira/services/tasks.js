// Mira tasks (feature mira_tasks): a job a member of staff gave Mira in words, which code then runs
// on a schedule. It is a fixed workflow, not an agent: look something up, compare, tell the person,
// and - when a change would help - prepare a PREVIEW that waits for them.
//
//  - A run costs no model tokens: the words come from facts.js (`summary_text` and its table).
//  - The lookup must be a read (Level 0) the owner may use; it runs as the owner, with the owner's own
//    permissions, the school lock and secret scrubbing every chat tool call has.
//  - A change a task suggests is only ever a preview (actions.prepareChange, signed, single use, a day to
//    answer). Nothing at Level 1-3 runs from a task, ever; the owner confirms it in the task's chat, and
//    it then runs through the same actions.runConfirmed a chat uses.
//  - The database is the one source of truth: due tasks are claimed with FOR UPDATE SKIP LOCKED, so any
//    number of servers can tick and each task runs once.
//  - Access is re-read before every run (the owner still on staff, not on hold, still holding Use Mira,
//    the school's Mira still on); if it changed the task is paused and the owner is told.
const crypto = require("crypto");
const db = require("../config/db");
const { ensureMiraSchema } = require("../db/schema");
const { callInternalApi, runAsCaller } = require("../internalApiClient");
const { REGISTRY, runTool } = require("../tools");
const { levelOf } = require("./levels");
const { checkTool, loadAccess } = require("./access");
const { withFacts } = require("./facts");
const actions = require("./actions");
const { checkBudget } = require("./usageLedger");
const { LABELS } = require("./stepLabels");

const KINDS = ["watch", "digest", "reminder", "chase"];
const NOTIFY = ["always", "on_change", "when_condition"];
const OPS = [">", ">=", "<", "<=", "=", "!="];
const MIN_INTERVAL_MINUTES = 60;
const MAX_ACTIVE_PER_PERSON = 10;
const DEFAULT_DAYS = 90;
const MAX_DAYS = 180;
const TASK_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURES_BEFORE_PAUSE = 3;
const ENDING_SOON_MS = 3 * 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;

const clip = (value, max) => String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
const isPlainObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest("hex");

// JSON with sorted keys, so the same figures always give the same fingerprint.
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isPlainObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value === undefined ? null : value);
}

function getPath(value, path) {
  return String(path || "").split(".").filter(Boolean).reduce((node, key) => (node == null ? undefined : node[key]), value);
}

function compare(actual, { op, value }) {
  const a = typeof value === "number" ? Number(actual) : String(actual);
  const b = typeof value === "number" ? value : String(value);
  if (typeof value === "number" && !Number.isFinite(a)) return false;
  switch (op) {
    case ">": return a > b;
    case ">=": return a >= b;
    case "<": return a < b;
    case "<=": return a <= b;
    case "=": return a === b;
    case "!=": return a !== b;
    default: return false;
  }
}

// ── Schedules ──
let cronParser = null;
function cron() {
  if (!cronParser) cronParser = require("cron-parser");
  return cronParser.CronExpressionParser || cronParser;
}
function validZone(zone) {
  if (!zone || typeof zone !== "string" || zone.length > 64) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch (_) { return null; }
}

// The next time a schedule fires after `from` (a Date), or null when it never will again.
function nextRun(schedule, timeZone, from = new Date()) {
  if (schedule && schedule.cron) {
    const it = (cron().parse || cron().parseExpression).call(cron(), schedule.cron, { currentDate: from, tz: validZone(timeZone) || "UTC" });
    return it.next().toDate();
  }
  if (schedule && schedule.every_minutes) return new Date(from.getTime() + Number(schedule.every_minutes) * 60 * 1000);
  if (schedule && schedule.at) {
    const at = new Date(schedule.at);
    return Number.isNaN(at.getTime()) || at <= from ? null : at;
  }
  return null;
}

// What a person said about timing, checked: one of cron / every_minutes / at, never more often than
// once an hour. Returns { ok, schedule } or { ok: false, problem }.
function validateSchedule(input, timeZone, now = new Date()) {
  if (!isPlainObject(input)) return { ok: false, problem: "Say when it should run (for example every weekday at 7:00 AM)." };
  const given = ["cron", "every_minutes", "at"].filter((key) => input[key] !== undefined && input[key] !== null && input[key] !== "");
  if (given.length !== 1) return { ok: false, problem: "Give exactly one timing: a repeating time, an interval, or one date and time." };
  if (input.cron !== undefined) {
    const expression = clip(input.cron, 80);
    if (expression.split(" ").length !== 5) return { ok: false, problem: "A repeating time needs five parts (minute hour day month weekday), for example 0 7 * * 1-5." };
    try {
      const it = (cron().parse || cron().parseExpression).call(cron(), expression, { currentDate: now, tz: validZone(timeZone) || "UTC" });
      const first = it.next().toDate();
      const second = it.next().toDate();
      if (second - first < MIN_INTERVAL_MINUTES * 60 * 1000) return { ok: false, problem: `A task runs at most once an hour; that timing runs more often.` };
    } catch (_) {
      return { ok: false, problem: "That repeating time isn't valid." };
    }
    return { ok: true, schedule: { cron: expression } };
  }
  if (input.every_minutes !== undefined) {
    const minutes = Number(input.every_minutes);
    if (!Number.isInteger(minutes) || minutes < MIN_INTERVAL_MINUTES) return { ok: false, problem: `A task runs at most once an hour (every ${MIN_INTERVAL_MINUTES} minutes or more).` };
    if (minutes > DEFAULT_DAYS * 24 * 60) return { ok: false, problem: "That interval is longer than a task lasts." };
    return { ok: true, schedule: { every_minutes: minutes } };
  }
  const at = new Date(input.at);
  if (Number.isNaN(at.getTime())) return { ok: false, problem: "That date and time isn't valid." };
  if (at <= now) return { ok: false, problem: "That time has already passed." };
  if (at - now > MAX_DAYS * 24 * 60 * 60 * 1000) return { ok: false, problem: `A task lasts at most ${MAX_DAYS} days.` };
  return { ok: true, schedule: { at: at.toISOString() } };
}

// ── The spec ──
// { lookup: { tool, args }, notify, condition?: { path, op, value }, propose?: { tool, args }, write? }
// The lookup is a read the owner may use; a proposed change is only ever previewed.
function validateSpec(spec, { tenant, access }) {
  if (!isPlainObject(spec)) return { ok: false, problem: "A task needs a spec." };
  const lookup = spec.lookup;
  if (!isPlainObject(lookup) || typeof lookup.tool !== "string" || !REGISTRY[lookup.tool]) return { ok: false, problem: "A task needs something to look up." };
  if (levelOf(lookup.tool, REGISTRY[lookup.tool]) !== 0) return { ok: false, problem: "A task can only look things up on its own; a change is always a preview you confirm." };
  const gate = checkTool(lookup.tool, tenant, access);
  if (!gate.allowed) return { ok: false, problem: gate.reason };
  if (lookup.args !== undefined && !isPlainObject(lookup.args)) return { ok: false, problem: "The lookup's details aren't valid." };
  const notify = spec.notify === undefined ? "on_change" : spec.notify;
  if (!NOTIFY.includes(notify)) return { ok: false, problem: `Say when to tell you: ${NOTIFY.join(", ").replace(/_/g, " ")}.` };
  const out = { lookup: { tool: lookup.tool, args: lookup.args || {} }, notify, write: spec.write === true };
  if (spec.condition !== undefined) {
    const c = spec.condition;
    if (!isPlainObject(c) || typeof c.path !== "string" || !c.path.trim() || !OPS.includes(c.op) || !["number", "string"].includes(typeof c.value)) {
      return { ok: false, problem: `A condition needs a field, a comparison (${OPS.join(" ")}) and a value.` };
    }
    out.condition = { path: clip(c.path, 120), op: c.op, value: typeof c.value === "string" ? clip(c.value, 120) : c.value };
  }
  if (notify === "when_condition" && !out.condition) return { ok: false, problem: "\"When a condition is met\" needs a condition." };
  if (spec.propose !== undefined) {
    const p = spec.propose;
    if (!isPlainObject(p) || typeof p.tool !== "string" || !REGISTRY[p.tool]) return { ok: false, problem: "The change to offer isn't a tool Mira has." };
    if ((levelOf(p.tool, REGISTRY[p.tool]) || 0) < 1) return { ok: false, problem: "The change to offer must be a change, not a lookup." };
    const g = checkTool(p.tool, tenant, access);
    if (!g.allowed) return { ok: false, problem: g.reason };
    out.propose = { tool: p.tool, args: isPlainObject(p.args) ? p.args : {} };
  }
  return { ok: true, spec: out };
}

// A person's own words for what a task does, for its preview and its list.
function describe(task) {
  const { spec, schedule } = task;
  const when = schedule.cron ? `on the schedule "${schedule.cron}"` : schedule.every_minutes ? `every ${schedule.every_minutes >= 60 && schedule.every_minutes % 60 === 0 ? `${schedule.every_minutes / 60} hour(s)` : `${schedule.every_minutes} minutes`}` : `once, at ${schedule.at}`;
  const look = String(spec.lookup.tool).replace(/_/g, " ");
  const tell = spec.notify === "always" ? "tell you every time" : spec.notify === "on_change" ? "tell you when it changes" : `tell you when ${spec.condition.path} ${spec.condition.op} ${spec.condition.value}`;
  const offer = spec.propose ? `; offer to ${String(spec.propose.tool).replace(/_/g, " ")} (you confirm it first)` : "";
  return `Check ${look} ${when}; ${tell}${offer}.`;
}

// ── Store ──
const rowToTask = (row) => ({ ...row, spec: row.spec, schedule: row.schedule, owner: row.owner || {} });

async function activeCount(tenant) {
  const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM mira_tasks WHERE tenant_id = $1 AND owner_user_id = $2 AND state IN ('active','paused')`, [tenant.organizationId, tenant.userId]);
  return rows[0].n;
}

// Makes a task (after the person confirmed its preview). Its own chat is where its updates are posted.
async function createTask({ tenant, access, title, kind = "watch", spec, schedule, timeZone, days = DEFAULT_DAYS }) {
  await ensureMiraSchema(db);
  const checkedSpec = validateSpec(spec, { tenant, access });
  if (!checkedSpec.ok) return { ok: false, problem: checkedSpec.problem };
  const zone = validZone(timeZone) || validZone(access && access.schoolTimeZone) || "UTC";
  const checkedSchedule = validateSchedule(schedule, zone);
  if (!checkedSchedule.ok) return { ok: false, problem: checkedSchedule.problem };
  if (!KINDS.includes(kind)) return { ok: false, problem: `A task is one of: ${KINDS.join(", ")}.` };
  const name = clip(title, 160);
  if (!name) return { ok: false, problem: "A task needs a short title." };
  if ((await activeCount(tenant)) >= MAX_ACTIVE_PER_PERSON) return { ok: false, problem: `You already have ${MAX_ACTIVE_PER_PERSON} tasks. Cancel one to make another.` };
  const lasts = Math.max(1, Math.min(Number(days) || DEFAULT_DAYS, MAX_DAYS));
  const first = nextRun(checkedSchedule.schedule, zone);
  if (!first) return { ok: false, problem: "That timing has no next run." };
  const owner = { userRole: tenant.userRole || null, accountType: tenant.accountType || null, userEmail: tenant.userEmail || null, displayName: tenant.displayName || null, roleLabel: tenant.roleLabel || null, organizationName: tenant.organizationName || null };
  const chat = await db.query(
    `INSERT INTO mira_chats (tenant_id, user_id, viewer_type, title) VALUES ($1, $2, 'staff', $3) RETURNING id`,
    [tenant.organizationId, tenant.userId, `Task: ${name}`.slice(0, 255)]
  );
  const { rows } = await db.query(
    `INSERT INTO mira_tasks (tenant_id, owner_user_id, chat_id, title, kind, spec, schedule, owner, time_zone, next_run_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + make_interval(days => $11))
     RETURNING *`,
    [tenant.organizationId, tenant.userId, chat.rows[0].id, name, kind, JSON.stringify(checkedSpec.spec), JSON.stringify(checkedSchedule.schedule), JSON.stringify(owner), zone, first, lasts]
  );
  return { ok: true, task: rowToTask(rows[0]) };
}

async function listTasks(tenant) {
  await ensureMiraSchema(db);
  const { rows } = await db.query(
    `SELECT id, title, kind, state, spec, schedule, time_zone, next_run_at, last_run_at, last_summary, runs, ends_at, chat_id
       FROM mira_tasks WHERE tenant_id = $1 AND owner_user_id = $2 AND state <> 'cancelled' ORDER BY created_at DESC LIMIT 50`,
    [tenant.organizationId, tenant.userId]
  );
  return rows;
}

// One of the person's own tasks (never another person's, never another school's).
async function ownTask(tenant, id) {
  const taskId = Number.parseInt(id, 10);
  if (!Number.isInteger(taskId)) return null;
  const { rows } = await db.query(`SELECT * FROM mira_tasks WHERE id = $1 AND tenant_id = $2 AND owner_user_id = $3`, [taskId, tenant.organizationId, tenant.userId]);
  return rows[0] ? rowToTask(rows[0]) : null;
}

async function setState(tenant, id, state) {
  const task = await ownTask(tenant, id);
  if (!task) return { ok: false, problem: "That task isn't one of yours." };
  if (state === "active") {
    if (["cancelled", "done"].includes(task.state)) return { ok: false, problem: "That task has ended." };
    const next = nextRun(task.schedule, task.time_zone);
    if (!next) return { ok: false, problem: "That task has no next run." };
    await db.query(`UPDATE mira_tasks SET state = 'active', fail_count = 0, next_run_at = $2, updated_at = now() WHERE id = $1`, [task.id, next]);
  } else {
    await db.query(`UPDATE mira_tasks SET state = $2, next_run_at = NULL, updated_at = now() WHERE id = $1`, [task.id, state]);
  }
  return { ok: true, task };
}

// ── Running ──
async function ownerCheck(task) {
  const params = new URLSearchParams({ organizationId: String(task.tenant_id), userId: String(task.owner_user_id), accountType: String((task.owner && task.owner.accountType) || "") });
  return callInternalApi(`/internal/api/mira/owner?${params}`);
}

function tenantOf(task) {
  const o = task.owner || {};
  return {
    organizationId: task.tenant_id, userId: task.owner_user_id, viewerType: "staff",
    userRole: o.userRole || null, accountType: o.accountType || null, userEmail: o.userEmail || null,
    displayName: o.displayName || "there", roleLabel: o.roleLabel || "Staff", organizationName: o.organizationName || `Organization #${task.tenant_id}`,
  };
}

async function record(task, { status, summary = null, changed = null, previewId = null, tokens = 0, startedAt }) {
  await db.query(
    `INSERT INTO mira_task_runs (task_id, started_at, finished_at, status, summary, changed, preview_id, tokens) VALUES ($1, $2, now(), $3, $4, $5, $6, $7)`,
    [task.id, startedAt, status, summary && String(summary).slice(0, 2000), changed, previewId, tokens]
  );
}

// The next run (or the end) after a run: one-off tasks finish, repeating ones are scheduled again.
async function scheduleNext(task, patch = {}) {
  const next = nextRun(task.schedule, task.time_zone);
  const ended = !next || new Date(task.ends_at) <= (next || new Date());
  const state = ended ? "done" : "active";
  await db.query(
    `UPDATE mira_tasks SET state = $2, next_run_at = $3, last_run_at = now(), runs = runs + 1, updated_at = now(),
            last_hash = COALESCE($4, last_hash), last_summary = COALESCE($5, last_summary), last_notified_at = CASE WHEN $6 THEN now() ELSE last_notified_at END,
            fail_count = $7
      WHERE id = $1`,
    [task.id, state, ended ? null : next, patch.hash || null, patch.summary || null, Boolean(patch.notified), patch.failCount === undefined ? 0 : patch.failCount]
  );
}

// Tells the owner: a message in the task's chat (grounded: it carries the lookup it came from), a note on
// their bell, and - when a chat of theirs is open on this server - a task_update event.
async function deliver(task, { summary, table, preview, endingSoon = false }) {
  const tenant = tenantOf(task);
  const lines = [`**${LABELS.task(task.title)}.** ${summary}`];
  if (table) lines.push(table);
  if (preview) lines.push(`**Preview ready:** ${preview.label}. Press Confirm below (or reply yes) within 24 hours; nothing changes until you do.`);
  if (endingSoon) lines.push("This task ends in 3 days. Say so here if you want it to keep going.");
  const content = lines.join("\n\n");
  const toolCalls = [{ name: task.spec.lookup.tool, args: task.spec.lookup.args || {}, status: "ok", result: compactSummary(summary, table), label: `Task: ${task.title}` }];
  await db.query(
    `INSERT INTO mira_chat_messages (chat_id, role, content, tool_calls) VALUES ($1, 'assistant', $2, $3)`,
    [task.chat_id, content, JSON.stringify(toolCalls)]
  );
  await db.query(`UPDATE mira_chats SET updated_at = now() WHERE id = $1`, [task.chat_id]);
  // The school's own sign-in has no staff row for a bell note to be addressed to (its bell is read as the
  // school's id or 0, which could also be a staff member's id), so it gets the chat message only.
  if (!bellFor(tenant)) return notifyListeners(task, summary, preview);
  try {
    await runAsCaller(tenant, () => callInternalApi("/internal/api/mira/notify", {
      method: "POST",
      body: { organizationId: task.tenant_id, userId: task.owner_user_id, title: LABELS.task(task.title), body: String(summary).slice(0, 240), link: "/", refId: `mira-task-${task.id}` },
    }));
  } catch (error) {
    console.error("[mira/tasks] couldn't post to the bell:", error.message);
  }
  notifyListeners(task, summary, preview);
}

// Whether this person has a bell a task can post to: every member of staff does; the school's own account doesn't.
function bellFor(tenant) {
  return String((tenant && tenant.accountType) || "").trim().toLowerCase() !== "organization";
}

function notifyListeners(task, summary, preview) {
  (listeners.get(task.chat_id) || []).forEach((send) => {
    try { send("task_update", { taskId: task.id, title: task.title, summary: String(summary).slice(0, 400), previewId: preview ? preview.id : null, at: new Date().toISOString() }); } catch (_) { /* a closed stream */ }
  });
}

function compactSummary(summary, table) {
  return JSON.stringify({ summary_text: summary, ...(table ? { table } : {}) }).slice(0, 2500);
}

// Open chat streams, so an update can reach a person who is watching that chat.
const listeners = new Map();
function listen(chatId, send) {
  const list = listeners.get(chatId) || [];
  list.push(send);
  listeners.set(chatId, list);
  return () => {
    const rest = (listeners.get(chatId) || []).filter((fn) => fn !== send);
    if (rest.length) listeners.set(chatId, rest); else listeners.delete(chatId);
  };
}

async function pause(task, why, startedAt) {
  await db.query(`UPDATE mira_tasks SET state = 'paused', next_run_at = NULL, updated_at = now() WHERE id = $1`, [task.id]);
  await record(task, { status: "paused", summary: why, startedAt });
  await deliver(task, { summary: why }).catch((error) => console.error("[mira/tasks] couldn't tell the owner:", error.message));
}

async function endTask(task, state, why, startedAt) {
  await db.query(`UPDATE mira_tasks SET state = $2, next_run_at = NULL, last_run_at = now(), updated_at = now() WHERE id = $1`, [task.id, state]);
  await record(task, { status: state === "done" ? "ok" : "paused", summary: why, startedAt });
  await deliver(task, { summary: why }).catch(() => {});
}

// One run of one claimed task. Never throws.
async function runTask(task, now = new Date()) {
  const startedAt = new Date();
  try {
    if (new Date(task.ends_at) <= now) return await endTask(task, "done", "This task reached its end date.", startedAt);
    const who = await ownerCheck(task);
    if (!who.activated || !who.stillStaff || !who.canUse) {
      return await pause(task, "Your Mira access changed, so this task is paused.", startedAt);
    }
    const tenant = tenantOf(task);
    const access = await loadAccess(tenant);
    if (!access.ok) { // can't tell what they may do: try again later, never guess
      return await failed(task, "Mira couldn't check your permissions just now.", startedAt);
    }
    const { tool, args } = task.spec.lookup;
    const gate = checkTool(tool, tenant, access);
    if (!gate.allowed) return await pause(task, `${gate.reason} This task is paused.`, startedAt);
    if (levelOf(tool, REGISTRY[tool]) !== 0) return await endTask(task, "failed", "A task can only look things up on its own.", startedAt);
    if (task.spec.write) {
      const budget = await checkBudget(task.tenant_id);
      if (!budget.allowed) return await failed(task, budget.reason, startedAt);
    }
    const timeZone = access.schoolTimeZone || task.time_zone;
    const { status, result } = await runTool(tool, args, tenant, { access, timeZone });
    const bad = status !== "ok" || !result || (typeof result === "object" && (result.ok === false || ["error", "blocked", "failed"].includes(String(result.status || ""))));
    if (bad) return await failed(task, typeof result === "string" ? result : (result && (result.error_message || result.message)) || "The lookup didn't work.", startedAt);

    const seen = withFacts(tool, result, args);
    const summary = clip((seen && seen.summary_text) || (typeof result === "string" ? result : JSON.stringify(result)), 1500);
    const hash = sha256(stableJson((seen && seen.totals) || (seen && seen.summary_text) || result));
    const changed = hash !== task.last_hash;
    const hit = task.spec.condition ? compare(getPath(seen, task.spec.condition.path) ?? getPath(result, task.spec.condition.path), task.spec.condition) : true;
    const notify = task.spec.notify === "always" || (task.spec.notify === "on_change" && changed) || (task.spec.notify === "when_condition" && hit && changed);

    let preview = null;
    if (hit && changed && task.spec.propose) {
      const prepared = await actions.prepareChange({
        tenant, chatId: task.chat_id, turn: -task.id, tool: task.spec.propose.tool, args: task.spec.propose.args, access,
        context: { timeZone }, ttlMs: TASK_PREVIEW_TTL_MS,
      });
      preview = prepared.preview || null;
    }
    const endingSoon = !task.ends_notice_sent && new Date(task.ends_at) - now <= ENDING_SOON_MS;
    if (notify || preview || endingSoon) {
      await deliver(task, { summary, table: seen && seen.table, preview, endingSoon });
      if (endingSoon) await db.query(`UPDATE mira_tasks SET ends_notice_sent = TRUE WHERE id = $1`, [task.id]);
    }
    await record(task, { status: "ok", summary, changed, previewId: preview && preview.id, startedAt });
    await scheduleNext(task, { hash, summary, notified: notify || Boolean(preview) });
  } catch (error) {
    console.error(`[mira/tasks] task ${task.id} failed:`, error.message);
    await failed(task, "The task hit a problem.", startedAt).catch(() => {});
  }
}

// A run that didn't work: logged; three in a row pause the task and tell the owner.
async function failed(task, why, startedAt) {
  const count = (task.fail_count || 0) + 1;
  await record(task, { status: "error", summary: String(why).slice(0, 500), startedAt });
  if (count >= FAILURES_BEFORE_PAUSE) {
    await db.query(`UPDATE mira_tasks SET state = 'paused', next_run_at = NULL, fail_count = $2, updated_at = now() WHERE id = $1`, [task.id, count]);
    await deliver(task, { summary: `This task didn't work ${FAILURES_BEFORE_PAUSE} times in a row (${String(why).slice(0, 160)}), so it is paused. Resume it when the cause is fixed.` }).catch(() => {});
    return;
  }
  await scheduleNext(task, { failCount: count });
}

const DUE_SQL = `UPDATE mira_tasks SET next_run_at = NULL, updated_at = now()
  WHERE id IN (SELECT id FROM mira_tasks WHERE state = 'active' AND next_run_at <= now() ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED)
  RETURNING *`;

// Claims the tasks that are due and runs them. Two servers (or two ticks) never run the same one.
async function tick() {
  await ensureMiraSchema(db);
  const { rows } = await db.query(DUE_SQL);
  for (const row of rows) await runTask(rowToTask(row));
  return rows.length;
}

// Starts the once-a-minute tick: a BullMQ job scheduler when Redis is there (safe to start on every
// deploy), otherwise a timer. Either way the claim above is what keeps a task from running twice.
let ticker = null;
async function startTicker() {
  if (ticker) return ticker;
  const { bullConnectionOptions, REDIS_URL_CONFIGURED } = require("../config/redis");
  if (REDIS_URL_CONFIGURED) {
    try {
      const { Queue, Worker } = require("bullmq");
      const name = "mira-task-tick";
      const queue = new Queue(name, { connection: bullConnectionOptions() });
      await queue.upsertJobScheduler("mira-task-tick", { every: TICK_MS }, { name: "tick", opts: { removeOnComplete: true, removeOnFail: 50, attempts: 2, backoff: { type: "exponential", delay: 5000 } } });
      const worker = new Worker(name, () => tick(), { connection: bullConnectionOptions(), concurrency: 1 });
      worker.on("failed", (job, error) => console.error("[mira/tasks] tick failed:", error.message));
      ticker = { stop: async () => { await worker.close(); await queue.close(); } };
      return ticker;
    } catch (error) {
      console.error("[mira/tasks] Redis scheduler unavailable, using a timer:", error.message);
    }
  }
  const timer = setInterval(() => tick().catch((error) => console.error("[mira/tasks] tick failed:", error.message)), TICK_MS);
  if (timer.unref) timer.unref();
  ticker = { stop: async () => clearInterval(timer) };
  return ticker;
}

module.exports = {
  KINDS, NOTIFY, OPS, MIN_INTERVAL_MINUTES, MAX_ACTIVE_PER_PERSON, TASK_PREVIEW_TTL_MS, DUE_SQL,
  validateSpec, validateSchedule, nextRun, describe, createTask, listTasks, ownTask, setState,
  runTask, tick, startTicker, deliver, listen, bellFor, compare, getPath, stableJson, sha256, tenantOf,
};
