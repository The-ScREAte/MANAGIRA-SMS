// The simpler Add new test form (feature simple_new_test): a name used once in a class, subject and term is refused before
// anything is made (with the next free name), the stored "Scaled out of" follows Out of, and the name check tells a teacher
// only about the classes and subjects they teach. Runs against the local test database (:55432) on a school it makes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const skip = local ? false : "needs the local test database (:55432)";

const features = require("../utils/shards/features");
const create = require("../utils/assessmentCreate");
const { commonController: common } = require("../controllers/commonController");
const realIsOn = features.isOn;
let pool;
let S;
const rid = () => Math.random().toString(36).slice(2, 8);
const q = async (sql, args) => (await pool.query(sql, args)).rows;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

async function school() {
  const tag = rid();
  const out = { tag };
  out.org = (await q(`INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ($1, 'x', 'x', $2, 'x') RETURNING organization_id`, [`ZN ${tag} school`, `zn-${tag}@example.invalid`]))[0].organization_id;
  const year = (await q("INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZN year', TRUE, $1) RETURNING id", [out.org]))[0].id;
  out.term = (await q(`INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, 'ZN term', CURRENT_DATE - 30, CURRENT_DATE + 60, $2, TRUE, TRUE) RETURNING term_id`, [year, out.org]))[0].term_id;
  const cls = async (name) => (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [name, out.org]))[0].class_id;
  const subject = async (name, classId) => (await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [name, classId, out.org]))[0].subject_id;
  out.A = await cls("6th Grade"); out.B = await cls("7th Grade");
  out.cs = await subject("Computer Science", out.A); out.csB = await subject("Computer Science", out.B); out.art = await subject("Art", out.A);
  out.teacher = (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Tina', $1, $2, 'x', 'Teacher', $3) RETURNING user_id", [tag, `zn-t-${tag}@example.invalid`, out.org]))[0].user_id;
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [out.teacher, out.A]);
  await q("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [out.teacher, out.cs]);
  return out;
}
async function wipe(s) {
  if (!s) return;
  const run = (sql) => pool.query(sql, [s.org]).catch(() => {});
  for (const t of ["category_scores", "assessment_results", "assessments", "notifications", "organization_activity_logs"]) await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  await run("DELETE FROM user_subjects WHERE user_id IN (SELECT user_id FROM users WHERE organization_id = $1)");
  await run("DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)");
  for (const t of ["users", "subjects", "classes", "terms", "school_years", "organizations"]) await run(`DELETE FROM ${t} WHERE organization_id = $1`);
}
const who = (role, userId = 1) => ({ session: { organizationId: S.org, userId, user: { user_id: userId }, userRole: role, accountType: role }, flash() {}, get() { return ""; } });
const run = async (handler, req) => {
  let status = 200; let payload = null;
  await handler(req, { status(c) { status = c; return this; }, json(b) { payload = b; return this; } }, pool);
  return { status, payload };
};
const post = (tests, role = "Manager", userId = 1) => run(common.createTestPost, { ...who(role, userId), body: { termId: S.term, tests }, query: {} });
const one = (o = {}) => ({ testName: "Class Test 2", testWeight: "1", maxScore: "20", category: "Class Assessment", entryMode: "score", classes: [String(S.A)], subjects: [`${S.A}-${S.cs}`], ...o });
const titles = async () => (await q("SELECT title, scale_base, class_id FROM assessments WHERE organization_id = $1 ORDER BY assessment_id", [S.org]));

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  features.isOn = (key, opts) => (key === "simple_new_test" ? true : realIsOn(key, opts));
  S = await school();
});
test.after(async () => {
  features.isOn = realIsOn;
  await new Promise((r) => setTimeout(r, 400));
  if (pool) { await wipe(S); await pool.end(); }
});

test("the next free name keeps the number going and skips names already used", () => {
  assert.equal(create.nextFreeName("Class Test 2", [{ title: "class test 3" }]), "Class Test 4");
  assert.equal(create.nextFreeName("Quiz", []), "Quiz 2");
  assert.equal(create.nextFreeName("Exam", [{ title: "Exam 2" }, { title: "Exam 3" }]), "Exam 4");
  const taken = create.takenProblem("  class   TEST 2 ", [{ title: "Class Test 2", class_name: "6th Grade", subject_name: "Computer Science" }]);
  assert.equal(taken.message, "class TEST 2 is already used in 6th Grade Computer Science this term. Choose another name, for example class TEST 3.");
  assert.equal(create.takenProblem("Class Test 5", [{ title: "Class Test 2" }]), null);
});

test("a name already used in the class, subject and term is refused before anything is made, with a free name", { skip }, async () => {
  assert.equal((await post([one()])).status, 200);
  const again = await post([one()]);
  assert.equal(again.status, 409);
  assert.equal(again.payload.code, "NAME_TAKEN");
  assert.match(again.payload.error, /Class Test 2 is already used in 6th Grade Computer Science this term\. Choose another name/);
  assert.equal(again.payload.suggestion, "Class Test 3");
  // One class taken, another free: nothing at all is made (no half-made test).
  const mixed = await post([one({ classes: [String(S.A), String(S.B)], subjects: [`${S.A}-${S.cs}`, `${S.B}-${S.csB}`] })]);
  assert.equal(mixed.status, 409);
  assert.equal((await titles()).length, 1);
  // The same name in a class and subject that don't have it is fine.
  assert.equal((await post([one({ classes: [String(S.B)], subjects: [`${S.B}-${S.csB}`] })])).status, 200);
  assert.equal((await post([one({ testName: "Class Test 3" })])).status, 200);
});

test("Scaled out of follows Out of when the form doesn't send it (and a sent one is kept)", { skip }, async () => {
  assert.equal((await post([one({ testName: "Scale A", maxScore: "40" })])).status, 200);
  assert.equal((await post([one({ testName: "Scale B", maxScore: "40", scaleBase: "100" })])).status, 200);
  const rows = await titles();
  assert.equal(Number(rows.find((r) => r.title === "Scale A").scale_base), 40);
  assert.equal(Number(rows.find((r) => r.title === "Scale B").scale_base), 100);
});

test("with the feature off the old way holds: a taken name is skipped and the scale defaults to 100", { skip }, async () => {
  features.isOn = (key, opts) => (key === "simple_new_test" ? false : realIsOn(key, opts));
  try {
    const skipped = await post([one({ testName: "Old way" }), one({ testName: "Old way" })]);
    assert.ok(skipped.status === 200 || skipped.status === 400);
    assert.equal(Number((await titles()).find((r) => r.title === "Old way").scale_base), 100);
  } finally { features.isOn = (key, opts) => (key === "simple_new_test" ? true : realIsOn(key, opts)); }
});

test("the name check says where a name is used, and tells a teacher only about their own classes and subjects", { skip }, async () => {
  const ask = (role, userId, name, pairs) => run(common.createTestNameCheck, { ...who(role, userId), query: { termId: String(S.term), name, pairs } });
  const manager = await ask("Manager", 1, "Class Test 2", `${S.A}-${S.cs},${S.B}-${S.csB}`);
  assert.equal(manager.payload.taken, true);
  assert.equal(manager.payload.suggestion, "Class Test 4");
  assert.deepEqual(manager.payload.where.sort(), ["6th Grade Computer Science", "7th Grade Computer Science"]);
  // Tina teaches Computer Science in the 6th grade only: the 7th grade isn't shown to her, and Art isn't hers.
  const teacher = await ask("Teacher", S.teacher, "Class Test 2", `${S.B}-${S.csB},${S.A}-${S.art}`);
  assert.equal(teacher.payload.taken, false);
  const own = await ask("Teacher", S.teacher, "Class Test 2", `${S.A}-${S.cs}`);
  assert.equal(own.payload.taken, true);
  // Nothing typed yet: the next name after the latest one used.
  const empty = await ask("Manager", 1, "", `${S.A}-${S.cs}`);
  assert.equal(empty.payload.taken, false);
  assert.match(empty.payload.suggestion, /^(Class Test|Scale|Old way)/);
  assert.equal((await ask("Manager", 1, "x", "")).payload.taken, false);
});

test("the form: Out of is the one number, dates are a day and an optional time, classes are chips, and the Name is a plain text field", () => {
  const view = read("views/common/createTest.ejs");
  assert.match(view, /<input type="text" name="testName\[\]"/);
  assert.doesNotMatch(view, /<select[^>]*name="testName/);
  assert.match(view, /simpleTest/);
  const js = read("public/js/newTestSimple.js");
  assert.match(js, /scaleBase\[\]/);
  assert.match(js, /type = 'date'/);
  assert.match(js, /nt-chip/);
  assert.match(js, /name-check/);
  // Both entry points (Management and the gradebook) open the same page.
  assert.match(read("views/common/manageAssessment.ejs"), /\/common\/createTest\?/);
  assert.match(read("public/js/assessmentFlow.js"), /\/common\/createTest\?/);
});
