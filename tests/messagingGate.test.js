const test = require("node:test");
const assert = require("node:assert/strict");
const { messagingGate } = require("../utils/messagingGate");
const { PERMISSIONS } = require("../middleware/permissionMiddleware");

// Teacher 5 teaches class 1 (student 100 is in it); student 200 is in class 3. Class 3 exists in the school.
const db = {
  query: async (sql, params) => {
    if (/FROM user_classes/.test(sql)) return { rows: params[0] === 5 ? [{ class_id: 1, main: true }] : [] };
    if (/FROM user_subjects/.test(sql)) return { rows: [] };
    if (/FROM classes/.test(sql)) return { rows: [{}] };
    if (/FROM students s\s+WHERE s.organization_id/.test(sql) && /enrolled_students/.test(sql)) return { rows: params[1].filter((id) => id === 100).map((student_id) => ({ student_id })) };
    if (/FROM students WHERE organization_id/.test(sql)) return { rows: params[1].map((student_id) => ({ student_id })) };
    return { rows: [] };
  },
};
const run = async (kind, { role = "Teacher", userId = 5, held = [], body = {} } = {}) => {
  const req = { session: { userRole: role, userId, organizationId: 9 }, body };
  let status = null; let nextCalled = false;
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  await messagingGate(db, kind, { hasPermission: async (_db, _actor, key) => held.includes(key) })(req, res, () => { nextCalled = true; });
  return { status, nextCalled };
};

test("sending to families needs the permission of the page it comes from", async () => {
  const body = { context: "report", classId: 1, termId: 1, studentIds: [100] };
  assert.equal((await run("context", { held: [], body })).status, 403);
  assert.equal((await run("context", { held: [PERMISSIONS.REPORTS_TERMINAL], body })).nextCalled, true);
  for (const context of ["announcement", "event", "transportation", "transcript"]) {
    assert.equal((await run("context", { role: "Manager", held: [], body: { context, contextId: 1 } })).status, 403, context);
  }
  assert.equal((await run("context", { role: "Manager", held: [PERMISSIONS.MAILROOM], body: { context: "announcement", contextId: 1 } })).nextCalled, true);
  assert.equal((await run("context", { role: "Manager", held: [PERMISSIONS.GENERATE_TRANSCRIPTS], body: { context: "transcript", contextId: 100 } })).nextCalled, true);
  assert.equal((await run("context", { held: [], body: { context: "other" } })).status, 400);
});

test("a teacher sends report cards only for their own classes and students", async () => {
  const held = [PERMISSIONS.REPORTS_TERMINAL];
  assert.equal((await run("context", { held, body: { context: "report", classId: 3, termId: 1, studentIds: [100] } })).status, 403);
  assert.equal((await run("context", { held, body: { context: "report", classId: 1, termId: 1, studentIds: [100, 200] } })).status, 403);
  assert.equal((await run("report", { held, body: { classId: 1, termId: 1, studentId: 200 } })).status, 403);
  assert.equal((await run("report", { held, body: { classId: 1, termId: 1, studentId: 100 } })).nextCalled, true);
  // A manager is not limited to classes.
  assert.equal((await run("context", { role: "Manager", held, body: { context: "report", classId: 3, termId: 1, studentIds: [200] } })).nextCalled, true);
});

test("saved contacts follow the same rule", async () => {
  const held = [PERMISSIONS.REPORTS_TERMINAL];
  const change = (studentId) => ({ changes: [{ studentId, source: "new" }] });
  assert.equal((await run("contacts", { held: [], body: change(100) })).status, 403);
  assert.equal((await run("contacts", { held, body: change(200) })).status, 403);
  assert.equal((await run("contacts", { held, body: change(100) })).nextCalled, true);
});

test("the messaging routes all go through the gate", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "routes", "accountRoute.js"), "utf8");
  for (const name of ["resolve", "broadcast", "sentStatus", "saveContacts", "resend"]) {
    const block = source.slice(source.indexOf(`"/messaging/${name}"`), source.indexOf(`"/messaging/${name}"`) + 160);
    assert.match(block, /messagingGate\(db/, name);
  }
});
