// Graded class discussions (feature discussion_grading): the set-up rules, the gradebook assessment and its link, how posts and replies are
// counted, suggested scores, grading through the approval flow, who may grade, and what must stay out (Google, other schools).
// These tests use the database named by DB_CONNECTION_STRING and only run against a local copy (127.0.0.1 / localhost).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

const { Pool } = require("pg");
const features = require("../utils/shards/features");
const classSettings = require("../utils/classSettings");
const discussions = require("../utils/classDiscussions");
const grading = require("../utils/discussionGrading");
const approval = require("../utils/assessmentApproval");
const files = require("../utils/discussionFiles");

let pool;
let A; // the school under test
let B; // another school
const realIsOn = features.isOn;
const rid = () => Math.random().toString(36).slice(2, 8);

async function school(tag) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ($1, 'x', 'x', $2, 'x', TRUE, TRUE) RETURNING organization_id`, [`ZG ${tag} school`, `zg-${tag}-${rid()}@example.invalid`]))[0].organization_id;
  const out = { org, tag };
  const year = (await q("INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZG year', TRUE, $1) RETURNING id", [org]))[0].id;
  out.term = (await q(
    `INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, 'ZG term', CURRENT_DATE - 30, CURRENT_DATE + 60, $2, TRUE, TRUE) RETURNING term_id`, [year, org]))[0].term_id;
  const cls = async (name) => (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [name, org]))[0].class_id;
  out.classA = await cls(`ZG ${tag} A`);
  out.classB = await cls(`ZG ${tag} B`);
  const subject = async (name, classId) => (await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [name, classId, org]))[0].subject_id;
  out.english = await subject("English", out.classA);
  out.maths = await subject("Maths", out.classA);
  out.otherSubject = await subject("Art", out.classB);
  const user = async (first, type) => (await q(
    "INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ($1, $2, $3, 'x', $4, $5) RETURNING user_id",
    [first, tag, `zg-${first.toLowerCase()}-${tag}-${rid()}@example.invalid`, type, org]))[0].user_id;
  out.teacher = await user("Tina", "Teacher");       // teaches English in class A (not Maths)
  out.teacher2 = await user("Tess", "Teacher");      // teaches nothing in class A
  out.manager = await user("Mona", "Manager");
  // The school's owner (its sign-up email) holds every permission; a manager with no saved permissions holds none.
  await q("UPDATE organizations SET email = (SELECT email FROM users WHERE user_id = $2) WHERE organization_id = $1", [org, out.manager]);
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [out.teacher, out.classA]);
  await q("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [out.teacher, out.english]);
  const student = async (first, last, classId, extra = {}) => (await q(
    "INSERT INTO students (first_name, last_name, class_id, organization_id, graduated) VALUES ($1, $2, $3, $4, $5) RETURNING student_id", [first, last, classId, org, Boolean(extra.graduated)]))[0].student_id;
  out.s = { ann: await student("Ann", "Rivera", out.classA), ben: await student("Ben", "Rivera", out.classA), cara: await student("Cara", "Kim", out.classA), dan: await student("Dan", "Lopez", out.classA), other: await student("Olly", "Other", out.classB) };
  out.parent = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Pat', 'Parent') RETURNING guardian_id", [org]))[0].guardian_id;
  await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [out.parent, out.s.ann]);
  // Discussions are off in a class until it turns them on (Class settings › Class menu): the fixture's classes have them on.
  await classSettings.save(pool, org, [out.classA, out.classB], { discussions: true, "parents.discussions": true }, {});
  classSettings.forget(org);
  return out;
}
async function wipe(s) {
  if (!s) return;
  const o = s.org;
  const run = (sql) => pool.query(sql, [o]).catch(() => {});
  for (const t of ["class_discussion_grades", "class_discussion_grading", "class_discussion_reports", "class_discussion_attachments", "class_discussion_reads", "class_discussion_posts", "class_discussion_members", "class_discussions",
    "category_scores", "assessment_results", "assessments", "notifications", "organization_activity_logs", "class_settings", "guardian_students"]) {
    if (t === "guardian_students") await run("DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1)");
    else await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  }
  await run("DELETE FROM guardian_profiles WHERE organization_id = $1");
  await run("DELETE FROM user_subjects WHERE user_id IN (SELECT user_id FROM users WHERE organization_id = $1)");
  await run("DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)");
  await run("DELETE FROM students WHERE organization_id = $1");
  await run("DELETE FROM users WHERE organization_id = $1");
  await run("DELETE FROM subjects WHERE organization_id = $1");
  await run("DELETE FROM classes WHERE organization_id = $1");
  await run("DELETE FROM terms WHERE organization_id = $1");
  await run("DELETE FROM school_years WHERE organization_id = $1");
  await run("DELETE FROM organizations WHERE organization_id = $1");
}

const staffReq = (s, userId, role) => ({ ip: "127.0.0.1", session: { organizationId: s.org, userId, user: { user_id: userId }, userRole: role, accountType: role, firstName: "T", lastName: s.tag } });
const studentReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, studentId: id, userRole: "Student" } });
const guardianReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, guardianId: id, userRole: "Guardian" } });
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof discussions.DiscussionError, `a DiscussionError, got ${error && error.stack}`); if (status) assert.equal(error.status, status); if (pattern) assert.match(error.message, pattern); return true; });
};
const teacherReq = () => staffReq(A, A.teacher, "Teacher");
const managerReq = (s = A) => staffReq(s, s.manager, "Manager");

// A discussion in class A, graded when `gradingInput` is given.
async function make(s, input = {}, gradingInput = null, who = null) {
  const req = who || staffReq(s, s.teacher, "Teacher");
  const access = await discussions.classAccess(pool, req, s.classA);
  return discussions.create(pool, req, access, { title: "Chapter 4", audience: "class", ...input, grading: gradingInput || undefined });
}
const GRADED = (s) => ({ on: true, subjectId: s.english, outOf: 10, category: "Class Assessment", rules: { postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 } });
const asStudent = (s, studentId, id) => discussions.accessFor(pool, studentReq(s, studentId), id, "student");
const asStaff = (s, id, userId = s.teacher, role = "Teacher") => discussions.accessFor(pool, staffReq(s, userId, role), id, "staff");
// Posts count against a person's minute: age earlier ones so only the tests about it meet the limit.
const post = async (access, text, extra = {}) => {
  await pool.query("UPDATE class_discussion_posts SET created_at = created_at - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [access.discussion.organization_id]);
  return discussions.addPost(pool, access, { body: text, ...extra });
};
const rosterOf = async (s, id) => {
  const link = await grading.linkOf(pool, s.org, id);
  return new Map((await grading.roster(pool, s.org, id, link)).map((r) => [r.id, r]));
};

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 8 });
  features.isOn = (key, opts) => (["class_discussions", "class_settings", "discussion_grading"].includes(key) ? true : realIsOn(key, opts));
  files.setStorage({ async put() {}, async remove() {}, async open() {} });
  if (!(await grading.ready(pool))) throw new Error("The graded discussions migration hasn't been applied to the local database.");
  await approval.whenColumnsChecked();
  A = await school("a");
  B = await school("b");
});
test.after(async () => {
  features.isOn = realIsOn;
  files.setStorage(null);
  if (pool) { await wipe(A); await wipe(B); await pool.end(); }
});

// ── Rules and set-up ──────────────────────────────────────────────────────────────────────────
test("shares are whole percents adding to 100; a share needs a count; the summary reads in plain words", () => {
  const ok = grading.normalizeRules({ postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 });
  assert.deepEqual(ok, { postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 });
  assert.deepEqual(grading.normalizeRules(undefined), grading.DEFAULT_RULES);
  const bad = (rules, pattern) => assert.throws(() => grading.normalizeRules(rules), (e) => e instanceof discussions.DiscussionError && e.status === 400 && pattern.test(e.message));
  bad({ postsShare: 60, repliesShare: 50 }, /add up to 100/);
  bad({ postsShare: 30, repliesShare: 30 }, /add up to 100/);
  bad({ postsShare: 50, repliesShare: 40, qualityShare: 20 }, /add up to 100/);
  bad({ postsShare: 50.5, repliesShare: 49.5 }, /whole number/);
  bad({ postsNeeded: -1 }, /whole number/);
  bad({ postsNeeded: 99 }, /whole number/);
  bad({ postsNeeded: 0, postsShare: 50, repliesShare: 50 }, /at least 1 post/);
  bad({ repliesNeeded: 0 }, /at least 1 reply/);
  assert.equal(grading.summary(ok, 10), "Needs 1 post and 2 replies. 5 points for posts, 5 for replies.");
  assert.equal(grading.summary({ postsNeeded: 3, postsShare: 40, repliesNeeded: 2, repliesShare: 40, qualityShare: 20 }, 20), "Needs 3 posts and 2 replies. 8 points for posts, 8 for replies, 4 for quality (you mark it).");
});

test("suggested score: share * min(1, have / needed), quality is the teacher's, rounded to two decimals, never over the total", () => {
  const rules = { postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 };
  const at = (posts, replies, q) => grading.suggested(rules, 10, { posts, replies }, q);
  assert.equal(at(0, 0), 0);
  assert.equal(at(1, 0), 5);
  assert.equal(at(1, 1), 7.5);
  assert.equal(at(1, 2), 10);
  assert.equal(at(5, 9), 10, "more than needed doesn't go past the total");
  assert.equal(at(1, 1, 3), 7.5, "no quality share: quality points are ignored");
  const q = { postsNeeded: 3, postsShare: 40, repliesNeeded: 3, repliesShare: 40, qualityShare: 20 };
  assert.equal(grading.suggested(q, 20, { posts: 1, replies: 2 }, 0), 8 / 3 + 16 / 3 > 0 ? Math.round((20 * 0.4 / 3 + 20 * 0.4 * 2 / 3) * 100) / 100 : 0);
  assert.equal(grading.suggested(q, 20, { posts: 3, replies: 3 }, 3), 19, "quality up to 20% of 20 = 4 points; 3 given");
  assert.equal(grading.suggested(q, 20, { posts: 3, replies: 3 }, 9), 20, "quality is cut at its share");
  assert.equal(grading.suggested({ postsNeeded: 3, postsShare: 100, repliesNeeded: 0, repliesShare: 0, qualityShare: 0 }, 7, { posts: 1, replies: 0 }), 2.33);
});

maybe("set-up is checked before anything is made: subject, scope, school, permission, out of, category, shares, name clash", async () => {
  const req = teacherReq();
  const access = await discussions.classAccess(pool, req, A.classA);
  const tryMake = (grade, status, pattern) => rejects(discussions.create(pool, req, access, { title: "Bad", audience: "class", grading: { ...GRADED(A), ...grade } }), status, pattern);
  const discussionsBefore = (await pool.query("SELECT COUNT(*)::int AS n FROM class_discussions WHERE organization_id = $1", [A.org])).rows[0].n;
  await tryMake({ subjectId: null }, 400, /Choose the subject/);
  await tryMake({ subjectId: A.maths }, 403, /subject you teach/); // a teacher grades only what they teach
  await tryMake({ subjectId: A.otherSubject }, 403); // a subject of another class
  await tryMake({ subjectId: B.english }, 403); // another school's subject
  await tryMake({ subjectId: "abc" }, 400);
  await tryMake({ outOf: 0 }, 400, /Out of/);
  await tryMake({ outOf: -5 }, 400);
  await tryMake({ outOf: 5000 }, 400);
  await tryMake({ outOf: "ten" }, 400);
  await tryMake({ rules: { postsShare: 70, repliesShare: 70 } }, 400, /100/);
  await tryMake({ countsUntil: "not a date" }, 400, /valid date/);
  // Without Manage Assessments a teacher can't grade at all.
  const perms = require("../middleware/permissionMiddleware");
  const realHas = perms.userHasPermission;
  perms.userHasPermission = async (db, who, key) => (key === perms.PERMISSIONS.MANAGE_ASSESSMENTS ? false : realHas(db, who, key));
  try { await tryMake({}, 403, /Manage Assessments/); assert.deepEqual(await grading.options(pool, req, access), { available: false }); } finally { perms.userHasPermission = realHas; }
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussions WHERE organization_id = $1", [A.org])).rows[0].n, discussionsBefore, "nothing was made by any refusal");
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM assessments WHERE organization_id = $1", [A.org])).rows[0].n, 0);
  // Another teacher who teaches nothing here, and another school's manager, can't set it up or open the class.
  await rejects(discussions.classAccess(pool, staffReq(A, A.teacher2, "Teacher"), A.classA), 403);
  await rejects(discussions.classAccess(pool, managerReq(B), A.classA), 403);
  // The options the dialog shows: the teacher's own subjects only; a manager sees all of the class's.
  assert.deepEqual((await grading.options(pool, req, access)).subjects.map((x) => x.name), ["English"]);
  assert.deepEqual((await grading.options(pool, managerReq(), await discussions.classAccess(pool, managerReq(), A.classA))).subjects.map((x) => x.name), ["English", "Maths"]);
});

maybe("creating makes a plain score assessment in the gradebook and links it; Create test's rules apply", async () => {
  const made = await make(A, { title: "Poetry circle" }, { ...GRADED(A), name: "  Poetry   circle grade ", category: "Nonsense", outOf: "12.5" });
  const link = await grading.linkOf(pool, A.org, made.id);
  const assessment = (await pool.query("SELECT * FROM assessments WHERE assessment_id = $1", [link.assessment_id])).rows[0];
  assert.equal(assessment.title, "Poetry circle grade", "one spelling, spaces tidied");
  assert.equal(Number(assessment.max_score), 12.5);
  assert.equal(assessment.category, "Class Assessment", "an unknown category becomes the default, as Create test does");
  assert.equal(Number(assessment.weight), 1);
  assert.equal(assessment.entry_mode, "score");
  assert.equal(assessment.is_locked, false);
  assert.equal(assessment.show_question_set_on_dashboard, false);
  assert.equal(assessment.google_coursework_id, null);
  assert.equal(assessment.source, "discussion");
  assert.equal(assessment.edit_window_end, null, "nothing is due");
  assert.deepEqual([assessment.class_id, assessment.subject_id, assessment.term_id], [A.classA, A.english, A.term]);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM assessment_question_sets WHERE assessment_id = $1", [link.assessment_id])).rows[0].n, 0, "no online test");
  assert.equal(link.enabled, true);
  // The name defaults to the discussion title; a name already used in the subject this term is refused, and nothing is made.
  const plain = await make(A, { title: "Essays unit" }, { ...GRADED(A), name: "" });
  assert.equal((await pool.query("SELECT title FROM assessments WHERE assessment_id = $1", [(await grading.linkOf(pool, A.org, plain.id)).assessment_id])).rows[0].title, "Essays unit");
  const before = (await pool.query("SELECT COUNT(*)::int AS n FROM class_discussions WHERE organization_id = $1", [A.org])).rows[0].n;
  await rejects(make(A, { title: "Another" }, { ...GRADED(A), name: "essays UNIT" }), 409, /already exists/);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussions WHERE organization_id = $1", [A.org])).rows[0].n, before, "the discussion isn't left behind");
  // Never offered to Google Classroom, in either direction.
  const sync = require("../utils/googleClassroomSync");
  await pool.query("INSERT INTO google_classroom_course_mappings (organization_id, term_id, class_id, subject_id, google_course_id) VALUES ($1, $2, $3, $4, 'course-x')", [A.org, A.term, A.classA, A.english]);
  const control = (await pool.query(
    `INSERT INTO assessments (title, weight, max_score, category, subject_id, organization_id, term_id, class_id, scale_base, entry_mode, group_id)
     VALUES ('ZG plain test', 1, 10, 'Class Assessment', $1, $2, $3, $4, 100, 'score', nextval('assessments_group_id_seq')) RETURNING assessment_id`, [A.english, A.org, A.term, A.classA])).rows[0].assessment_id;
  try {
    const offered = (await sync.assessmentsForGoogle(pool, A.org, { termId: A.term, includeExisting: true, coursework: "all" })).map((row) => Number(row.assessment_id));
    assert.ok(offered.includes(Number(control)), "an ordinary assessment in the same subject is offered");
    assert.ok(!offered.includes(Number(link.assessment_id)), "a discussion assessment is never sent to Google");
  } finally { await pool.query("DELETE FROM google_classroom_course_mappings WHERE organization_id = $1", [A.org]); }
  // A discussion without grading has none.
  const quiet = await make(A, { title: "Just talk" });
  assert.equal(await grading.linkOf(pool, A.org, quiet.id), null);
  assert.equal((await discussions.detail(pool, await asStaff(A, quiet.id))).grading, null);
});

maybe("turning grading off is a grading decision too: it needs Manage Assessments and the subject, like setting it up", async () => {
  const made = await make(A, { title: "Keep counting" }, GRADED(A));
  const enabled = async () => (await grading.linkOf(pool, A.org, made.id)).enabled;
  // A teacher without Manage Assessments can't switch counting off (or on).
  const perms = require("../middleware/permissionMiddleware");
  const realHas = perms.userHasPermission;
  perms.userHasPermission = async (db, who, key) => (key === perms.PERMISSIONS.MANAGE_ASSESSMENTS ? false : realHas(db, who, key));
  try {
    await rejects(grading.saveSetup(pool, teacherReq(), await asStaff(A, made.id), { on: false }), 403, /Manage Assessments/);
    await rejects(discussions.updateOptions(pool, teacherReq(), await asStaff(A, made.id), { title: "Keep counting", grading: { on: false } }), 403, /Manage Assessments/);
  } finally { perms.userHasPermission = realHas; }
  assert.equal(await enabled(), true, "still counting");
  // A teacher of another subject in the class can't switch off a subject they don't teach.
  await pool.query("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE) ON CONFLICT DO NOTHING", [A.teacher2, A.classA]).catch(() => {});
  await pool.query("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [A.teacher2, A.maths]);
  try {
    await rejects(grading.saveSetup(pool, staffReq(A, A.teacher2, "Teacher"), await asStaff(A, made.id, A.teacher2), { on: false }), 403, /subjects you teach/);
  } finally {
    await pool.query("DELETE FROM user_subjects WHERE user_id = $1", [A.teacher2]);
    await pool.query("DELETE FROM user_classes WHERE user_id = $1", [A.teacher2]);
  }
  assert.equal(await enabled(), true, "still counting");
  // A score typed as a list or an object is no score.
  await rejects(grading.saveGrade(pool, teacherReq(), made.id, { studentId: A.s.ann, score: [5] }), 400);
  await rejects(grading.saveGrade(pool, teacherReq(), made.id, { studentId: A.s.ann, score: { a: 1 } }), 400);
  // The person who may grade can.
  assert.equal((await grading.saveSetup(pool, teacherReq(), await asStaff(A, made.id), { on: false })).grading.enabled, false);
});

maybe("editing: while no grade is final the assessment follows; once graded only the rules and the cut-off change; off keeps everything; on again resumes", async () => {
  const made = await make(A, { title: "Edit me" }, GRADED(A));
  const edit = async (change) => grading.saveSetup(pool, teacherReq(), await asStaff(A, made.id), { ...GRADED(A), ...change });
  let r = await edit({ name: "Edited name", outOf: 20, category: "Exams Assessment", subjectId: A.english });
  assert.equal(r.grading.name, "Edited name");
  assert.equal(r.grading.outOf, 20);
  assert.equal(r.grading.category, "Exams Assessment");
  await rejects(edit({ subjectId: A.maths }), 403); // a teacher can't move it to a subject they don't teach
  await rejects(edit({ rules: { postsShare: 10, repliesShare: 10 } }), 400);
  // A grade is entered: the assessment is fixed, the rules are not.
  await post(await asStudent(A, A.s.ann, made.id), "my post");
  const scoreOf = async () => Number((await pool.query("SELECT score FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [r.grading.assessmentId, A.s.ann])).rows[0].score);
  await grading.saveGrade(pool, teacherReq(), made.id, { studentId: A.s.ann, score: 14 });
  r = await edit({ name: "Renamed after grading", outOf: 50, category: "Other", rules: { postsNeeded: 2, postsShare: 100, repliesNeeded: 0, repliesShare: 0, qualityShare: 0 } });
  assert.equal(r.grading.name, "Edited name", "the name stays once a score exists");
  assert.equal(r.grading.outOf, 20);
  assert.equal(r.grading.category, "Exams Assessment");
  assert.equal(r.grading.rules.postsNeeded, 2, "the rules do change");
  assert.equal(await scoreOf(), 14, "an entered score never changes");
  // Off: counting stops, the assessment and its grades stay.
  const off = await grading.saveSetup(pool, teacherReq(), await asStaff(A, made.id), { on: false });
  assert.equal(off.grading.enabled, false);
  assert.equal(await scoreOf(), 14);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM assessments WHERE assessment_id = $1", [r.grading.assessmentId])).rows[0].n, 1);
  assert.equal(await grading.progressFor(pool, (await asStaff(A, made.id)).discussion, A.s.ann), null, "students see no strip while it is off");
  assert.equal((await grading.reviewList(pool, teacherReq(), A.classA, A.term)).some((x) => x.discussionId === made.id), false, "and it leaves the Review list");
  const on = await grading.saveSetup(pool, teacherReq(), await asStaff(A, made.id), { ...GRADED(A) });
  assert.equal(on.grading.enabled, true);
  assert.equal(on.grading.assessmentId, r.grading.assessmentId, "the same assessment, not a second one");
  // Deleting is refused while grades exist: the subject (and class) are attached data.
  const guards = require("../utils/recordGuards");
  assert.ok((await guards.savedRecords(pool, "subject", [A.english], A.org)).some((x) => /graded class discussion/.test(x.text)));
  assert.ok((await guards.savedRecords(pool, "class", [A.classA], A.org)).some((x) => /class discussion/.test(x.text)));
});

// ── Counting ──────────────────────────────────────────────────────────────────────────────────
maybe("counting: originals, replies to someone else, never replies to yourself, hidden, parents and staff, the cut-off, and who is in the roster", async () => {
  const s = await school("count");
  try {
    classSettings.forget(s.org);
    const made = await make(s, { title: "Count", parentsJoin: true }, GRADED(s));
    const id = made.id;
    const teacher = await asStaff(s, id);
    const ann = await asStudent(s, s.s.ann, id), ben = await asStudent(s, s.s.ben, id), cara = await asStudent(s, s.s.cara, id);
    const t1 = await post(teacher, "Welcome, discuss!");
    const a1 = await post(ann, "My first thought");
    const a2 = await post(ann, "Another original");
    const a3 = await post(ann, "Replying to myself", { replyTo: a1.postId });
    const b1 = await post(ben, "Ben's idea");
    const bReplyAnn = await post(ben, "Replying to Ann", { replyTo: a1.postId });
    await post(ben, "Replying to the teacher", { replyTo: t1.postId });
    await post(ben, "Replying to Ben", { replyTo: b1.postId }); // his own: not a reply
    await post(await asParentOf(s, id), "A parent writes", { replyTo: a1.postId });
    await post(await asParentOf(s, id), "A parent's original");
    await post(cara, "Cara replies to Ann", { replyTo: a2.postId });
    const roster = await rosterOf(s, id);
    assert.deepEqual([roster.get(s.s.ann).posts, roster.get(s.s.ann).replies], [2, 0], "Ann: two originals; a reply to herself counts as neither");
    assert.deepEqual([roster.get(s.s.ben).posts, roster.get(s.s.ben).replies], [1, 2], "Ben: one original, a reply to Ann and one to the teacher");
    assert.deepEqual([roster.get(s.s.cara).posts, roster.get(s.s.cara).replies], [0, 1]);
    assert.deepEqual([roster.get(s.s.dan).posts, roster.get(s.s.dan).replies], [0, 0]);
    assert.ok(![...roster.keys()].includes(s.s.other), "a student of another class isn't in it");
    assert.equal(roster.get(s.s.ann).suggested, 5, "1 of 1 posts = 5; no replies");
    assert.equal(roster.get(s.s.ben).suggested, 10);
    assert.equal(roster.get(s.s.cara).suggested, 2.5);
    // Hidden posts don't count; shown again they do.
    await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: a2.postId, hidden: true });
    let again = await rosterOf(s, id);
    assert.deepEqual([again.get(s.s.ann).posts, again.get(s.s.ann).hidden], [1, 1]);
    assert.equal(again.get(s.s.cara).replies, 1, "a reply to a post that was hidden later still counts for the replier");
    await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: a2.postId, hidden: false });
    assert.equal((await rosterOf(s, id)).get(s.s.ann).posts, 2);
    // The cut-off: later posts don't count.
    await pool.query("UPDATE class_discussion_grading SET counts_until = NOW() - INTERVAL '1 minute' WHERE discussion_id = $1", [id]);
    await pool.query("UPDATE class_discussion_posts SET created_at = NOW() WHERE discussion_id = $1 AND post_id = ANY($2::int[])", [id, [a2.postId, bReplyAnn.postId]]);
    const cut = await rosterOf(s, id);
    assert.deepEqual([cut.get(s.s.ann).posts, cut.get(s.s.ben).posts, cut.get(s.s.ben).replies], [1, 1, 1], "only what was posted before the cut-off");
    await pool.query("UPDATE class_discussion_grading SET counts_until = NULL WHERE discussion_id = $1", [id]);
    // Closing sets the cut-off when none was chosen (later posts can't be made anyway), and reopening lifts it.
    await discussions.setStatus(pool, { ip: "x" }, await asStaff(s, id), "closed");
    assert.ok((await rosterOf(s, id)).get(s.s.ann).posts >= 1);
    await discussions.setStatus(pool, { ip: "x" }, await asStaff(s, id), "open");
    // Muted and removed students are listed with their state; a removed one's posts stay recorded.
    await discussions.changeMembers(pool, { ip: "x" }, await asStaff(s, id), { action: "mute", studentId: s.s.cara });
    await discussions.changeMembers(pool, { ip: "x" }, await asStaff(s, id), { action: "remove", studentId: s.s.dan });
    const states = await rosterOf(s, id);
    assert.equal(states.get(s.s.cara).state, "muted");
    assert.equal(states.get(s.s.cara).replies, 1, "a muted student's posts are still counted");
    assert.equal(states.get(s.s.dan).state, "removed");
    // A student who left the class or graduated is no longer a member; a newcomer to the class is, with nothing yet.
    await pool.query("UPDATE students SET class_id = $2 WHERE student_id = $1", [s.s.ben, s.classB]);
    await pool.query("UPDATE students SET graduated = TRUE WHERE student_id = $1", [s.s.cara]);
    const newcomer = (await pool.query("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('New', 'Kid', $1, $2) RETURNING student_id", [s.classA, s.org])).rows[0].student_id;
    const later = await rosterOf(s, id);
    assert.ok(!later.has(s.s.ben) && !later.has(s.s.cara));
    assert.deepEqual([later.get(newcomer).posts, later.get(newcomer).state], [0, "active"]);
    // "Chosen" discussions list only the chosen.
    const chosen = await make(s, { title: "Chosen", audience: "chosen", studentIds: [s.s.ann, s.s.dan] }, GRADED(s));
    assert.deepEqual([...(await rosterOf(s, chosen.id)).keys()].sort((x, y) => x - y), [s.s.ann, s.s.dan].sort((x, y) => x - y));
  } finally { await wipe(s); }
});
async function asParentOf(s, id) { return discussions.accessFor(pool, guardianReq(s, s.parent), id, "parent", { studentId: s.s.ann }); }

maybe("a student sees only their own progress, and it follows each post", async () => {
  const s = await school("progress");
  try {
    const made = await make(s, { title: "Progress" }, GRADED(s));
    const ann = await asStudent(s, s.s.ann, made.id);
    let p = await grading.progressFor(pool, ann.discussion, s.s.ann);
    assert.deepEqual([p.posts, p.postsNeeded, p.replies, p.repliesNeeded], [0, 1, 0, 2]);
    assert.equal(p.summary, "Needs 1 post and 2 replies. 5 points for posts, 5 for replies.");
    const t = await post(await asStaff(s, made.id), "Start");
    await post(ann, "My post");
    await post(ann, "My reply", { replyTo: t.postId });
    p = await grading.progressFor(pool, ann.discussion, s.s.ann);
    assert.deepEqual([p.posts, p.replies], [1, 1]);
    const detail = await discussions.detail(pool, await asStudent(s, s.s.ann, made.id));
    assert.deepEqual([detail.progress.posts, detail.progress.replies], [1, 1]);
    const text = JSON.stringify(detail);
    assert.ok(!/Ben|Cara|Dan/.test(text), "nobody else's progress or name");
    assert.equal(detail.grading, undefined, "a student never gets the teacher's header");
    const staff = await discussions.detail(pool, await asStaff(s, made.id));
    assert.deepEqual([staff.grading.graded, staff.grading.total], [0, 4]);
    // A parent in the discussion sees no grading details at all.
    await discussions.updateOptions(pool, { ip: "x" }, await asStaff(s, made.id), { parentsJoin: true });
    const parent = await asParentOf(s, made.id);
    const parentDetail = JSON.stringify(await discussions.detail(pool, parent));
    assert.ok(!/"progress"|"grading"|Needs 1 post/.test(parentDetail), parentDetail);
  } finally { await wipe(s); }
});

// ── Grading ───────────────────────────────────────────────────────────────────────────────────
maybe("a grade is saved through assessment_results and waits for the teacher's tick; families see it only after", async () => {
  const s = await school("save");
  try {
    const made = await make(s, { title: "Grade me" }, GRADED(s));
    const ann = await asStudent(s, s.s.ann, made.id);
    await post(ann, "Something to grade");
    const link = await grading.linkOf(pool, s.org, made.id);
    const saved = await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: "7.5", comment: "Good thinking <b>x</b>" });
    assert.equal(saved.student.score, 7.5);
    assert.equal(saved.student.status, "graded");
    const row = (await pool.query("SELECT * FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [link.assessment_id, s.s.ann])).rows[0];
    assert.equal(Number(row.score), 7.5);
    assert.deepEqual([row.class_id, row.subject_id, row.term_id, row.category], [s.classA, s.english, s.term, "Class Assessment"]);
    // Waiting for approval: parents and the student see nothing yet.
    assert.ok(approval.flowOn(s.org), "the approval flow is on in this database");
    assert.notEqual(row.pending_since, null);
    assert.equal(row.pending_source, "teacher");
    const seen = async () => (await pool.query(`SELECT ${approval.visibleScore("ar")} AS seen FROM assessment_results ar WHERE ar.assessment_id = $1 AND ar.student_id = $2`, [link.assessment_id, s.s.ann])).rows[0].seen;
    assert.equal(await seen(), null, "not visible before the tick");
    assert.equal((await rosterOf(s, made.id)).get(s.s.ann).waiting, true);
    // Totals follow the normal path.
    assert.equal(Number(row.total_subject_score ?? (await pool.query("SELECT total_subject_score FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [link.assessment_id, s.s.ann])).rows[0].total_subject_score), 7.5);
    // The tick (the same approval the gradebook uses).
    const posted = await grading.approveAll(pool, staffReq(s, s.teacher, "Teacher"), made.id);
    assert.equal(posted.approved, 1);
    assert.equal(Number(await seen()), 7.5);
    assert.equal((await rosterOf(s, made.id)).get(s.s.ann).waiting, false);
    // Editing later: the old grade stays what families see until the new one is approved.
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 9 });
    assert.equal(Number(await seen()), 7.5);
    await grading.approveAll(pool, staffReq(s, s.teacher, "Teacher"), made.id);
    assert.equal(Number(await seen()), 9);
    // Same score again: nothing waits.
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 9, comment: "Better" });
    assert.equal((await rosterOf(s, made.id)).get(s.s.ann).waiting, false);
    // Refusals: out of range, not a number, a student outside the discussion or another school's, locked assessment.
    for (const bad of [-1, 10.01, "abc", "", null]) await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: bad }), 400);
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.other, score: 5 }), 404);
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: B.s.ann, score: 5 }), 404);
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 5, quality: 3 }), 400, /no quality/);
    await pool.query("UPDATE assessments SET is_locked = TRUE WHERE assessment_id = $1", [link.assessment_id]);
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 5 }), 409, /locked/);
    // The log says who graded whom and how much, never what a student wrote or the comment.
    await new Promise((r) => setTimeout(r, 300));
    const logs = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND module_name = 'Class discussions'", [s.org])).rows.map((r) => r.description).join("\n");
    assert.match(logs, /graded Ann Rivera 7.5 out of 10 in the discussion "Grade me"/);
    assert.ok(!/Something to grade|Good thinking|Better/.test(logs));
  } finally { await wipe(s); }
});

maybe("who may grade: the teacher of the subject and a manager; not another teacher, another subject's teacher, a student, a parent, another school", async () => {
  const made = await make(A, { title: "Who grades" }, GRADED(A));
  const attempt = (req) => grading.saveGrade(pool, req, made.id, { studentId: A.s.ann, score: 5 });
  assert.equal((await attempt(teacherReq())).student.score, 5);
  assert.equal((await attempt(managerReq())).student.score, 5);
  await rejects(attempt(staffReq(A, A.teacher2, "Teacher")), undefined);
  await rejects(grading.marking(pool, staffReq(A, A.teacher2, "Teacher"), made.id), undefined);
  await rejects(grading.marking(pool, managerReq(B), made.id), 404);
  await rejects(grading.marking(pool, studentReq(A, A.s.ann), made.id), undefined);
  await rejects(grading.marking(pool, guardianReq(A, A.parent), made.id), undefined);
  // A teacher of the class who doesn't teach this subject: they can open the class but not grade it.
  await pool.query("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE) ON CONFLICT DO NOTHING", [A.teacher2, A.classA]).catch(() => {});
  await pool.query("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [A.teacher2, A.maths]);
  await rejects(grading.marking(pool, staffReq(A, A.teacher2, "Teacher"), made.id), 403, /subjects you teach/);
  await pool.query("DELETE FROM user_subjects WHERE user_id = $1", [A.teacher2]);
  await pool.query("DELETE FROM user_classes WHERE user_id = $1", [A.teacher2]);
  // Not a graded discussion.
  const plain = await make(A, { title: "Plain" });
  await rejects(grading.marking(pool, teacherReq(), plain.id), 404, /isn't graded/);
});

maybe("suggest all fills proposals for students without a grade, never over a grade; changed rules follow in suggestions only", async () => {
  const s = await school("suggest");
  try {
    const made = await make(s, { title: "Suggest" }, GRADED(s));
    const teacher = await asStaff(s, made.id);
    const t = await post(teacher, "Start");
    await post(await asStudent(s, s.s.ann, made.id), "orig");
    await post(await asStudent(s, s.s.ben, made.id), "orig");
    await post(await asStudent(s, s.s.ben, made.id), "reply 1", { replyTo: t.postId });
    await post(await asStudent(s, s.s.ben, made.id), "reply 2", { replyTo: t.postId });
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 3 });
    const r = await grading.suggestAll(pool, staffReq(s, s.teacher, "Teacher"), made.id);
    assert.equal(r.filled, 3, "Ben, Cara and Dan; Ann is graded");
    const byId = new Map(r.students.map((x) => [x.id, x]));
    assert.deepEqual([byId.get(s.s.ann).status, byId.get(s.s.ann).score], ["graded", 3], "a grade is never overwritten");
    assert.deepEqual([byId.get(s.s.ben).status, byId.get(s.s.ben).savedSuggestion], ["suggested", 10]);
    assert.deepEqual([byId.get(s.s.cara).status, byId.get(s.s.cara).savedSuggestion], ["suggested", 0]);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM assessment_results WHERE assessment_id = $1 AND score IS NOT NULL", [(await grading.linkOf(pool, s.org, made.id)).assessment_id])).rows[0].n, 1, "suggestions aren't scores");
    // New rules: suggestions are recomputed; Ann's entered 3 stays.
    await grading.saveSetup(pool, staffReq(s, s.teacher, "Teacher"), await asStaff(s, made.id), { ...GRADED(s), rules: { postsNeeded: 2, postsShare: 100, repliesNeeded: 0, repliesShare: 0, qualityShare: 0 } });
    const after = await rosterOf(s, made.id);
    assert.equal(after.get(s.s.ben).savedSuggestion, 5, "Ben has 1 of 2 posts now");
    assert.equal(after.get(s.s.ann).score, 3);
    // Quality points: shown, capped at their share, part of the suggestion.
    await grading.saveSetup(pool, staffReq(s, s.teacher, "Teacher"), await asStaff(s, made.id), { ...GRADED(s), rules: { postsNeeded: 1, postsShare: 40, repliesNeeded: 2, repliesShare: 40, qualityShare: 20 } });
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ben, score: 9, quality: 2 });
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ben, score: 9, quality: 2.5 }), 400, /0 to 2/);
    assert.equal((await rosterOf(s, made.id)).get(s.s.ben).quality, 2);
  } finally { await wipe(s); }
});

maybe("two teachers saving the same student: the second sees a change notice; parallel saves leave one consistent grade", async () => {
  const s = await school("race");
  try {
    const made = await make(s, { title: "Race" }, GRADED(s));
    const first = await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 4 });
    const seenVersion = first.student.version;
    await grading.saveGrade(pool, staffReq(s, s.manager, "Manager"), made.id, { studentId: s.s.ann, score: 6, version: seenVersion });
    await rejects(grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: 8, version: seenVersion }), 409, /Someone else/);
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), made.id, { studentId: s.s.ann, score: i + 1 })));
    assert.ok(results.every((r) => r.status === "fulfilled"), JSON.stringify(results.filter((r) => r.status === "rejected").map((r) => r.reason && r.reason.message)));
    const rows = (await pool.query("SELECT COUNT(*)::int AS n FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [(await grading.linkOf(pool, s.org, made.id)).assessment_id, s.s.ann])).rows[0].n;
    assert.equal(rows, 1);
  } finally { await wipe(s); }
});

maybe("Review lists graded discussions with X of Y graded for the teacher's own subjects; the counts add to Review", async () => {
  const s = await school("review");
  try {
    const mine = await make(s, { title: "English talk" }, GRADED(s));
    const maths = await make(s, { title: "Maths talk" }, { ...GRADED(s), subjectId: s.maths }, staffReq(s, s.manager, "Manager"));
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), mine.id, { studentId: s.s.ann, score: 5 });
    const list = await grading.reviewList(pool, staffReq(s, s.teacher, "Teacher"), s.classA, s.term);
    assert.deepEqual(list.map((x) => [x.discussion, x.graded, x.total, x.subject]), [["English talk", 1, 4, "English"]], "the English teacher doesn't see Maths");
    const all = await grading.reviewList(pool, staffReq(s, s.manager, "Manager"), s.classA, s.term);
    assert.deepEqual(all.map((x) => x.discussion).sort(), ["English talk", "Maths talk"]);
    assert.equal((await grading.pendingBySubject(pool, staffReq(s, s.manager, "Manager"), s.classA, s.term)).get(s.maths), 1);
    for (const sid of [s.s.ben, s.s.cara, s.s.dan]) await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), mine.id, { studentId: sid, score: 1 });
    await grading.saveGrade(pool, staffReq(s, s.teacher, "Teacher"), mine.id, { studentId: s.s.ann, score: 5 });
    assert.deepEqual((await grading.reviewList(pool, staffReq(s, s.teacher, "Teacher"), s.classA, s.term)).length, 0, "fully graded drops off the list");
    assert.equal((await grading.reviewList(pool, staffReq(s, s.teacher, "Teacher"), s.classA, s.term, { all: true })).length, 1);
    await rejects(grading.marking(pool, staffReq(s, s.teacher, "Teacher"), maths.id), 403);
    // Contribution: each post with the post it answers, and why one doesn't count.
    const t = await post(await asStaff(s, mine.id), "Question for all");
    const ann = await asStudent(s, s.s.ann, mine.id);
    const p1 = await post(ann, "Original");
    await post(ann, "To teacher", { replyTo: t.postId });
    await post(ann, "To self", { replyTo: p1.postId });
    await discussions.hidePost(pool, { ip: "x" }, await asStaff(s, mine.id), { postId: p1.postId, hidden: true, reason: "x" });
    const c = await grading.contribution(pool, staffReq(s, s.teacher, "Teacher"), mine.id, s.s.ann);
    assert.deepEqual(c.posts.map((p) => [p.counts, p.why]), [[null, "Hidden: not counted"], ["reply", ""], [null, "A reply to their own post: not counted"]]);
    assert.equal(c.posts[1].replyTo.author, "Tina " + s.tag);
    assert.match(c.posts[1].replyTo.text, /Question for all/);
    await rejects(grading.contribution(pool, staffReq(s, s.teacher, "Teacher"), mine.id, s.s.other), 404);
    await rejects(grading.contribution(pool, staffReq(s, s.teacher, "Teacher"), mine.id, "abc"), 400);
  } finally { await wipe(s); }
});

maybe("a parent's posts never count, and a discussion that includes parents grades the same", async () => {
  const s = await school("parentcount");
  try {
    const made = await make(s, { title: "With parents", parentsJoin: true }, GRADED(s));
    const parent = await asParentOf(s, made.id);
    await post(parent, "Parent original");
    await post(parent, "Parent original 2");
    const roster = await rosterOf(s, made.id);
    assert.deepEqual([...roster.values()].map((r) => [r.posts, r.replies]).flat().reduce((a, b) => a + b, 0), 0, "nobody was credited for a parent's posts");
  } finally { await wipe(s); }
});

// ── Wiring ────────────────────────────────────────────────────────────────────────────────────
test("a new feature starts on the sandbox only; the migration is new and only adds; Create test and graded discussions share one code path", () => {
  assert.match(read("utils/shards/features.js"), /discussion_grading: \{ label: "[^"]+", access: "everyone" \}/);
  assert.match(read("mira/coverage.json"), /"discussion_grading"/);
  const migration = read("database/migrations/2027-02-22_class_discussion_grading.sql");
  assert.doesNotMatch(migration, /DROP |DELETE FROM|TRUNCATE/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS source/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS class_discussion_grading/);
  assert.match(migration, /organization_id\s+INTEGER NOT NULL REFERENCES organizations/);
  const common = read("controllers/commonController.js");
  assert.match(common, /assessmentCreate\.insertAssessment\(client/, "Create test uses the shared insert");
  assert.match(common, /assessmentCreate\.schoolProblem\(client, req/);
  const grade = read("utils/discussionGrading.js");
  assert.match(grade, /assessmentCreate\.insertAssessment/);
  assert.match(grade, /assessmentCreate\.schoolProblem/);
  assert.doesNotMatch(grade, /INSERT INTO assessments/, "no second copy of the insert");
  assert.doesNotMatch(grade, /sendEmail|sendMail/, "grading sends no email");
  assert.match(read("utils/googleClassroomSync.js"), /NOT_FROM_DISCUSSION_SQL/);
});

test("the marking screen draws students' words only as text and has the keyboard and navigation the brief asks for", () => {
  const js = read("public/js/discussionGrading.js");
  assert.doesNotMatch(js, /\.innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  for (const needle of ["Next not graded", "Suggest all", "Use suggested score", "Save and next", "'Student ' + (i + 1) + ' of '", "ArrowDown", "ArrowUp"]) assert.ok(js.includes(needle), needle);
  const routes = read("routes/discussionsRoute.js");
  assert.match(routes, /grading\/save`, json/);
  assert.match(read("views/common/allClassAssessmentExams.ejs"), /partials\/gradedDiscussionList/);
  assert.match(read("views/partials/gradedDiscussionList.ejs"), /Discussions to grade/);
});
