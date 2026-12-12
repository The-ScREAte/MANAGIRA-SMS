// Phase 3: the one path for changes (services/actions.js), preview lifetimes, step labels.
process.env.MIRA_MOCK_LLM = "true";
const test = require("node:test");
const assert = require("node:assert/strict");
const confirmGate = require("../services/confirmGate");
const actions = require("../services/actions");
const { LABELS, label } = require("../services/stepLabels");

const tenant = { organizationId: 63, userId: 240, viewerType: "staff", userRole: "Manager", accountType: "Organization", displayName: "T" };
const access = { ok: true, held: new Set(), notInPlan: new Set(), labels: new Map(), permissions: [], classes: null, features: {} };

test("a change becomes a preview and nothing runs", async () => {
  confirmGate._store.clear();
  const out = await actions.prepareChange({ tenant, chatId: 9, turn: 1, tool: "add_to_my_calendar", args: { title: "Meeting", date: "2026-12-14", time: "10:00" }, access });
  assert.equal(out.outcome, "preview");
  assert.ok(out.preview && out.preview.id);
  assert.equal(out.result.nothing_changed_yet, true);
  assert.equal(confirmGate.waiting(tenant, 9).length, 1);
});
test("a lookup is refused by prepareChange, an unknown tool is 'isn't available'", async () => {
  await assert.rejects(actions.prepareChange({ tenant, chatId: 9, turn: 1, tool: "work_out_date", args: {}, access }), /lookup/);
  const out = await actions.prepareChange({ tenant, chatId: 9, turn: 1, tool: "no_such_tool", args: {}, access });
  assert.match(String(out.result), /isn't available/);
  assert.equal(out.preview, null);
});
test("a preview can wait longer (a task's wait a day), never more, never less than a minute", () => {
  confirmGate._store.clear();
  const mk = (ttlMs) => confirmGate.create({ tenant, chatId: 9, turn: 1, tool: "create_event", args: { title: "x" }, level: 1, label: "x", ttlMs });
  const day = mk(24 * 3600e3), huge = mk(30 * 24 * 3600e3), tiny = mk(5), normal = mk(undefined);
  assert.equal(day.expiresAt - day.createdAt, 24 * 3600e3);
  assert.equal(huge.expiresAt - huge.createdAt, 24 * 3600e3);
  assert.equal(tiny.expiresAt - tiny.createdAt, 60e3);
  assert.equal(normal.expiresAt - normal.createdAt, confirmGate.PREVIEW_TTL_MS);
});
test("the expiry message says the real lifetime", () => {
  confirmGate._store.clear();
  const p = confirmGate.create({ tenant, chatId: 9, turn: 1, tool: "create_event", args: { title: "x" }, level: 1, label: "x", ttlMs: 24 * 3600e3 });
  const later = confirmGate.verify(p.id, tenant, 9, p.expiresAt + 1);
  assert.match(later.reason, /24 hours/);
  const q = confirmGate.create({ tenant, chatId: 9, turn: 1, tool: "create_event", args: { title: "y" }, level: 1, label: "y" });
  assert.match(confirmGate.verify(q.id, tenant, 9, q.expiresAt + 1).reason, /10 minutes/);
});
test("runConfirmed claims once: a second run of the same preview is skipped", async () => {
  confirmGate._store.clear();
  const p = confirmGate.create({ tenant, chatId: 9, turn: 1, tool: "add_to_my_calendar", args: { title: "Meeting", date: "2026-12-14" }, level: 1, label: "Add to my calendar" });
  const events = [];
  const quiet = console.error; console.error = () => {};
  let first; let second;
  try {
    first = await actions.runConfirmed([p], { tenant, chatId: 9, access, emit: (n, d) => events.push(n) });
    second = await actions.runConfirmed([p], { tenant, chatId: 9, access, emit: (n, d) => events.push(n) });
  } finally { console.error = quiet; }
  assert.equal(first.outcomes.length, 1);
  assert.deepEqual(second.outcomes.map((o) => o.state), ["skipped"]);
  assert.ok(events.includes("tool_call") && events.includes("preview_done"));
});
test("step labels are one set of plain words", () => {
  assert.equal(LABELS.understand, "Understanding your request");
  assert.equal(label("lookUp", "attendance"), "Looking up attendance");
  assert.equal(LABELS.prepare, "Preparing the preview");
  assert.equal(LABELS.check, "Verifying against your school's records");
  assert.equal(label("task", "Grade 5 forms"), "Task update: Grade 5 forms");
});
