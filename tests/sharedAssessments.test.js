// A test shared by several classes or subjects (feature shared_test_warning, utils/sharedAssessments.js): editing,
// locking or deleting it asks first, the server refuses without the confirmation, "only this class" splits the
// chosen classes off with their scores and question sets, and a teacher can change only their own part.
// Runs against the local test database (:55432) on a school it makes and removes.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const skip = local ? false : "needs the local test database (:55432)";

const features = require("../utils/shards/features");
const shared = require("../utils/sharedAssessments");
const classScope = require("../utils/classScope");
const { commonController: common } = require("../controllers/commonController");

const realIsOn = features.isOn;
let pool;
let S;
const rid = () => Math.random().toString(36).slice(2, 8);
const q = async (sql, args) => (await pool.query(sql, args)).rows;

async function school() {
  const tag = rid();
  const out = { tag };
  out.org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password)
     VALUES ($1, 'x', 'x', $2, 'x') RETURNING organization_id`, [`ZS ${tag} school`, `zs-${tag}@example.invalid`]))[0].organization_id;
  const year = (await q("INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZS year', TRUE, $1) RETURNING id", [out.org]))[0].id;
  out.term = (await q(
    `INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term)
     VALUES ($1, 'ZS term', CURRENT_DATE - 30, CURRENT_DATE + 60, $2, TRUE, TRUE) RETURNING term_id`, [year, out.org]))[0].term_id;
  const cls = async (name) => (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [name, out.org]))[0].class_id;
  const subject = async (name, classId) => (await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [name, classId, out.org]))[0].subject_id;
  out.A = await cls("ZS A"); out.B = await cls("ZS B"); out.C = await cls("ZS C");
  out.engA = await subject("English", out.A); out.engB = await subject("English", out.B); out.engC = await subject("English", out.C);
  out.mathA = await subject("Maths", out.A);
  out.teacher = (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Tina', $1, $2, 'x', 'Teacher', $3) RETURNING user_id", [tag, `zs-t-${tag}@example.invalid`, out.org]))[0].user_id;
  out.stranger = (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Sam', $1, $2, 'x', 'Teacher', $3) RETURNING user_id", [tag, `zs-s-${tag}@example.invalid`, out.org]))[0].user_id;
  // Tina teaches English in class A only.
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [out.teacher, out.A]);
  await q("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [out.teacher, out.engA]);
  out.student = (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('Ann', 'ZS', $1, $2) RETURNING student_id", [out.A, out.org]))[0].student_id;
  return out;
}
async function wipe(s) {
  if (!s) return;
  const run = (sql) => pool.query(sql, [s.org]).catch(() => {});
  for (const t of ["assessment_questions", "assessment_question_sets", "category_scores", "assessment_results", "assessments", "notifications", "organization_activity_logs"]) {
    if (t === "assessment_questions") await run("DELETE FROM assessment_questions WHERE question_set_id IN (SELECT question_set_id FROM assessment_question_sets WHERE organization_id = $1)");
    else await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  }
  await run("DELETE FROM user_subjects WHERE user_id IN (SELECT user_id FROM users WHERE organization_id = $1)");
  await run("DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)");
  for (const t of ["students", "users", "subjects", "classes", "terms", "school_years", "organizations"]) {
    await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  }
}

// One test shared by class A (English and Maths) and classes B and C (English): 4 rows, 3 classes, 4 subjects.
let group = 0;
async function makeGroup(title, pairs = null) {
  const groupId = (await q("SELECT nextval('assessments_group_id_seq') AS id"))[0].id;
  const rows = pairs || [[S.A, S.engA], [S.A, S.mathA], [S.B, S.engB], [S.C, S.engC]];
  const ids = [];
  for (const [classId, subjectId] of rows) {
    ids.push((await q(
      `INSERT INTO assessments (group_id, title, weight, max_score, category, subject_id, organization_id, term_id, class_id, is_locked, is_active)
       VALUES ($1, $2, 10, 50, 'Class Assessment', $3, $4, $5, $6, FALSE, TRUE) RETURNING assessment_id`,
      [groupId, `${title} ${++group}`, subjectId, S.org, S.term, classId]))[0].assessment_id);
  }
  return { groupId, ids };
}
const rowsOf = (groupId) => q("SELECT assessment_id, class_id, subject_id, title, is_locked FROM assessments WHERE group_id = $1 AND organization_id = $2 ORDER BY assessment_id", [groupId, S.org]);

const asManager = () => ({ session: { organizationId: S.org, userId: 1, user: { user_id: 1 }, userRole: "Manager", accountType: "Manager" }, flash() {}, get() { return ""; } });
const asTeacher = (userId = S.teacher) => ({ session: { organizationId: S.org, userId, user: { user_id: userId }, userRole: "Teacher", accountType: "Teacher" }, flash() {}, get() { return ""; } });
const call = async (handler, who, body) => {
  const req = { ...who(), body, query: {} };
  let status = 200;
  let payload = null;
  const res = { status(code) { status = code; return this; }, json(b) { payload = b; return this; } };
  await handler(req, res, pool);
  return { status, payload };
};
const lock = (who, body) => call(common.updateAssessmentControlPost, who, { termId: S.term, action: "lock", ...body });
const del = (who, body) => call(common.deleteAssessmentPost, who, body);
const modify = (who, body) => call(common.modifyAssessmentPost, who, {
  termId: S.term, testName: "Renamed", testWeight: 20, maxScore: 80, category: "Exams Assessment", scaleBase: 100, entryMode: "score", isLocked: "false", ...body,
});
const everyPair = () => ({ classes: [String(S.A), String(S.B), String(S.C)], subjects: [`${S.A}-${S.engA}`, `${S.A}-${S.mathA}`, `${S.B}-${S.engB}`, `${S.C}-${S.engC}`] });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  features.isOn = (key, opts) => (key === "shared_test_warning" ? true : realIsOn(key, opts));
  S = await school();
});
test.after(async () => {
  features.isOn = realIsOn;
  await wait(400); // the save's quiet follow-up work
  if (pool) { await wipe(S); await pool.end(); }
});

test("it counts the classes and subjects a test covers, and a single class and subject isn't shared", { skip }, async () => {
  const g = await makeGroup("Count");
  const info = await shared.describe(pool, { organizationId: S.org, groupId: g.groupId, termId: S.term });
  assert.equal(info.classCount, 3);
  assert.equal(info.subjectCount, 4);
  assert.equal(info.pairCount, 4);
  assert.equal(info.shared, true);
  assert.match(shared.sentence(info), /shared by 3 classes and 4 subjects/);
  const one = await makeGroup("Solo", [[S.B, S.engB]]);
  assert.equal((await shared.describe(pool, { organizationId: S.org, groupId: one.groupId })).shared, false);
  // One class with two subjects is shared too.
  const two = await makeGroup("Two subjects", [[S.A, S.engA], [S.A, S.mathA]]);
  const twoInfo = await shared.describe(pool, { organizationId: S.org, groupId: two.groupId });
  assert.equal(twoInfo.shared, true);
  assert.match(shared.sentence(twoInfo), /shared by 2 subjects in this class/);
  // The warning lists the first eight classes and counts the rest.
  const p = shared.payload({ ...info, allClasses: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: `C${i}` })), limited: false, outside: 0 });
  assert.equal(p.classes.length, 8);
  assert.equal(p.moreClasses, 4);
});

test("locking a shared test is refused without the confirmation, and changes nothing", { skip }, async () => {
  const g = await makeGroup("Lock");
  const refused = await lock(asManager, { groupId: g.groupId });
  assert.equal(refused.status, 409);
  assert.equal(refused.payload.code, "SHARED_CONFIRM_REQUIRED");
  assert.equal(refused.payload.shared.classCount, 3);
  assert.match(refused.payload.error, /shared by 3 classes and 4 subjects/);
  assert.ok((await rowsOf(g.groupId)).every((r) => !r.is_locked));
  // The word "yes" alone is not enough: the scope has to be said.
  assert.equal((await lock(asManager, { groupId: g.groupId, confirmShared: true })).status, 409);
  const done = await lock(asManager, { groupId: g.groupId, sharedScope: "all", confirmShared: true, sharedCount: 4 });
  assert.equal(done.status, 200);
  assert.ok((await rowsOf(g.groupId)).every((r) => r.is_locked));
});

test("a count that no longer matches (the test changed meanwhile) asks again", { skip }, async () => {
  const g = await makeGroup("Stale");
  const stale = await lock(asManager, { groupId: g.groupId, sharedScope: "all", confirmShared: true, sharedCount: 2 });
  assert.equal(stale.status, 409);
  assert.match(stale.payload.error, /changed since/);
  assert.ok((await rowsOf(g.groupId)).every((r) => !r.is_locked));
});

test("a test with one class and one subject needs no confirmation", { skip }, async () => {
  const g = await makeGroup("Single", [[S.B, S.engB]]);
  assert.equal((await lock(asManager, { groupId: g.groupId })).status, 200);
  assert.ok((await rowsOf(g.groupId)).every((r) => r.is_locked));
  assert.equal((await del(asManager, { groupId: g.groupId })).status, 200);
  assert.equal((await rowsOf(g.groupId)).length, 0);
});

test("only this class: those rows move to a group of their own with their scores and question set, the rest stay as they were", { skip }, async () => {
  const g = await makeGroup("Split");
  await q("INSERT INTO assessment_results (assessment_id, student_id, score, organization_id, class_id, subject_id, term_id) VALUES ($1, $2, 7, $3, $4, $5, $6)", [g.ids[0], S.student, S.org, S.A, S.engA, S.term]);
  const set = (await q(
    `INSERT INTO assessment_question_sets (organization_id, term_id, class_id, subject_id, assessment_id, group_id, set_title)
     VALUES ($1, $2, $3, $4, $5, $6, 'Split set') RETURNING question_set_id`, [S.org, S.term, S.A, S.engA, g.ids[0], g.groupId]))[0].question_set_id;
  const none = await lock(asManager, { groupId: g.groupId, sharedScope: "class", onlyClassId: 99999999 });
  assert.equal(none.status, 403);
  const done = await lock(asManager, { groupId: g.groupId, sharedScope: "class", onlyClassId: S.A });
  assert.equal(done.status, 200);
  const left = await rowsOf(g.groupId);
  assert.deepEqual(left.map((r) => Number(r.class_id)).sort(), [S.B, S.C].sort());
  assert.ok(left.every((r) => !r.is_locked), "the other classes are not locked");
  const moved = (await q("SELECT group_id, is_locked FROM assessments WHERE assessment_id = ANY($1)", [[g.ids[0], g.ids[1]]]));
  assert.equal(new Set(moved.map((r) => String(r.group_id))).size, 1);
  assert.notEqual(String(moved[0].group_id), String(g.groupId));
  assert.ok(moved.every((r) => r.is_locked));
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM assessment_results WHERE assessment_id = $1", [g.ids[0]]))[0].n, 1, "the score stays with its test");
  assert.equal(String((await q("SELECT group_id FROM assessment_question_sets WHERE question_set_id = $1", [set]))[0].group_id), String(moved[0].group_id), "the question set follows");
});

test("deleting: refused without the confirmation; all removes every class; only this class removes just that class", { skip }, async () => {
  const g = await makeGroup("Delete");
  const refused = await del(asManager, { groupId: g.groupId });
  assert.equal(refused.status, 409);
  assert.equal(refused.payload.code, "SHARED_CONFIRM_REQUIRED");
  assert.equal((await rowsOf(g.groupId)).length, 4);
  const onlyB = await del(asManager, { groupId: g.groupId, sharedScope: "class", onlyClassId: S.B });
  assert.equal(onlyB.status, 200);
  assert.deepEqual((await rowsOf(g.groupId)).map((r) => Number(r.class_id)).sort(), [S.A, S.A, S.C].sort());
  assert.equal((await del(asManager, { groupId: g.groupId, sharedScope: "all", confirmShared: true })).status, 200);
  assert.equal((await rowsOf(g.groupId)).length, 0);
});

test("deleting a class's part of a test that already has scores is still refused, and nothing is split or removed", { skip }, async () => {
  const g = await makeGroup("Scored");
  await q("INSERT INTO assessment_results (assessment_id, student_id, score, organization_id, class_id, subject_id, term_id) VALUES ($1, $2, 9, $3, $4, $5, $6)", [g.ids[0], S.student, S.org, S.A, S.engA, S.term]);
  const scored = await del(asManager, { groupId: g.groupId, sharedScope: "class", onlyClassId: S.A });
  assert.equal(scored.status, 409);
  assert.equal(scored.payload.canObsolete, true);
  assert.equal((await rowsOf(g.groupId)).length, 4);
  // A class with no scores can still go on its own.
  assert.equal((await del(asManager, { groupId: g.groupId, sharedScope: "class", onlyClassId: S.C })).status, 200);
  assert.equal((await rowsOf(g.groupId)).length, 3);
});

test("editing: refused without the confirmation; all changes every class; only this class changes just that class", { skip }, async () => {
  const g = await makeGroup("Edit");
  const refused = await modify(asManager, { groupId: g.groupId, ...everyPair() });
  assert.equal(refused.status, 409);
  assert.equal(refused.payload.code, "SHARED_CONFIRM_REQUIRED");
  assert.ok((await rowsOf(g.groupId)).every((r) => /^Edit/.test(r.title)), "nothing changed");
  const onlyC = await modify(asManager, { groupId: g.groupId, ...everyPair(), sharedScope: "class", onlyClassId: S.C });
  assert.equal(onlyC.status, 200, JSON.stringify(onlyC.payload));
  const left = await rowsOf(g.groupId);
  assert.equal(left.length, 3);
  assert.ok(left.every((r) => /^Edit/.test(r.title)), "the other classes keep their name");
  const c = (await q("SELECT title, max_score, group_id FROM assessments WHERE assessment_id = $1", [g.ids[3]]))[0];
  assert.equal(c.title, "Renamed");
  assert.equal(Number(c.max_score), 80);
  assert.notEqual(String(c.group_id), String(g.groupId));
  const all = await modify(asManager, { groupId: g.groupId, ...everyPair(), classes: [String(S.A), String(S.B)], subjects: [`${S.A}-${S.engA}`, `${S.A}-${S.mathA}`, `${S.B}-${S.engB}`], sharedScope: "all", confirmShared: true });
  assert.equal(all.status, 200, JSON.stringify(all.payload));
  assert.ok((await rowsOf(g.groupId)).every((r) => r.title === "Renamed"));
});

test("Mira's change, confirmed by the person on its preview, doesn't ask again; with the feature off nothing asks", { skip }, async () => {
  const g = await makeGroup("Mira");
  const req = { ...asManager(), body: { groupId: g.groupId, termId: S.term, action: "lock" }, sharedConfirmed: true };
  let status = 200;
  await common.updateAssessmentControlPost(req, { status(c) { status = c; return this; }, json() { return this; } }, pool);
  assert.equal(status, 200);
  assert.ok((await rowsOf(g.groupId)).every((r) => r.is_locked));
  const off = await makeGroup("Off");
  features.isOn = (key, opts) => (key === "shared_test_warning" ? false : realIsOn(key, opts));
  try {
    assert.equal((await lock(asManager, { groupId: off.groupId })).status, 200);
    assert.ok((await rowsOf(off.groupId)).every((r) => r.is_locked));
  } finally {
    features.isOn = (key, opts) => (key === "shared_test_warning" ? true : realIsOn(key, opts));
  }
});

test("a teacher changes only the classes and subjects they teach, and is told the rest aren't theirs", { skip }, async () => {
  const g = await makeGroup("Teacher");
  const info = await shared.describe(pool, { organizationId: S.org, groupId: g.groupId, termId: S.term, req: asTeacher() });
  assert.equal(info.pairCount, 4);
  assert.equal(info.mine.length, 1, "Tina teaches English in class A only");
  assert.equal(info.outside, 3);
  const p = shared.payload(info);
  assert.equal(p.own, true);
  assert.deepEqual(p.allClasses.map((c) => c.id), [S.A], "only their own class is offered");

  // The route's scope check lets her through to the confirmation (it used to refuse the whole test) ...
  const gate = async (who, groupId) => {
    let passed = false;
    let code = 200;
    await classScope.requireGroupScope(pool)({ ...who(), query: {}, body: { groupId }, get: () => "application/json" }, { status(c) { code = c; return this; }, json() { return this; }, redirect() { return this; } }, () => { passed = true; });
    return { passed, code };
  };
  assert.deepEqual(await gate(asTeacher, g.groupId), { passed: true, code: 200 });
  // ... but a teacher with none of its classes is refused as before.
  assert.equal((await gate(() => asTeacher(S.stranger), g.groupId)).passed, false);

  // Asking to change all of it is answered with who can change what; nothing changes.
  const all = await lock(asTeacher, { groupId: g.groupId, sharedScope: "all", confirmShared: true });
  assert.equal(all.status, 403);
  assert.equal(all.payload.code, "SHARED_OUTSIDE_SCOPE");
  assert.equal(all.payload.shared.outside, 3);
  assert.ok((await rowsOf(g.groupId)).every((r) => !r.is_locked));
  // A class that isn't hers is refused.
  assert.equal((await lock(asTeacher, { groupId: g.groupId, sharedScope: "class", onlyClassId: S.B })).status, 403);
  // "Only my classes" splits off her English in class A and locks just that.
  const mine = await lock(asTeacher, { groupId: g.groupId, sharedScope: "mine" });
  assert.equal(mine.status, 200, JSON.stringify(mine.payload));
  const locked = await q("SELECT assessment_id, is_locked FROM assessments WHERE group_id <> $1 AND assessment_id = ANY($2) ORDER BY assessment_id", [g.groupId, g.ids]);
  assert.deepEqual(locked.map((r) => [Number(r.assessment_id), r.is_locked]), [[Number(g.ids[0]), true]]);
  assert.equal((await rowsOf(g.groupId)).filter((r) => r.is_locked).length, 0);
  assert.equal((await rowsOf(g.groupId)).length, 3);
});

test("a teacher who teaches all of a shared test confirms like anyone else", { skip }, async () => {
  const g = await makeGroup("Teacher all", [[S.A, S.engA]]);
  await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Art', $1, $2)", [S.A, S.org]);
  const art = (await q("SELECT subject_id FROM subjects WHERE class_id = $1 AND subject_name = 'Art' AND organization_id = $2", [S.A, S.org]))[0].subject_id;
  await q("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [S.teacher, art]);
  await q(
    `INSERT INTO assessments (group_id, title, weight, max_score, category, subject_id, organization_id, term_id, class_id, is_locked, is_active)
     VALUES ($1, 'Teacher all x', 10, 50, 'Class Assessment', $2, $3, $4, $5, FALSE, TRUE)`, [g.groupId, art, S.org, S.term, S.A]);
  const refused = await lock(asTeacher, { groupId: g.groupId });
  assert.equal(refused.status, 409);
  assert.equal(refused.payload.shared.own, false);
  assert.equal((await lock(asTeacher, { groupId: g.groupId, sharedScope: "all", confirmShared: true, sharedCount: 2 })).status, 200);
});
