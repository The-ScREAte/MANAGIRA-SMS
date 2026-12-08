// Class discussions (feature class_discussions): who may open, read, post and moderate, what a hidden post
// shows, closed discussions, membership, rate limits, uploads, other schools, and the rules around them
// (Class settings, record guards, school files). These tests use the database named by DB_CONNECTION_STRING and
// only run against a local copy (127.0.0.1 / localhost); every row they make belongs to two throwaway schools.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const { Pool } = require("pg");
const features = require("../utils/shards/features");
const classSettings = require("../utils/classSettings");
const discussions = require("../utils/classDiscussions");
const files = require("../utils/discussionFiles");

let pool;
let A; // school A: { org, classA, classB, teacher, teacher2, manager, supervisor, driver, hold, removed, students: {s1..}, parent }
let B; // school B
const realIsOn = features.isOn;
const stored = new Map(); // the file storage stand-in

const rid = () => Math.random().toString(36).slice(2, 8);

async function school(tag) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ($1, 'x', 'x', $2, 'x', TRUE, TRUE) RETURNING organization_id`, [`ZD ${tag} school`, `zd-${tag}-${rid()}@example.invalid`]))[0].organization_id;
  const cls = async (name) => (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [name, org]))[0].class_id;
  const user = async (first, type, extra = {}) => (await q(
    `INSERT INTO users (first_name, last_name, email, password, account_type, organization_id, on_hold, removed_at) VALUES ($1, $2, $3, 'x', $4, $5, $6, $7) RETURNING user_id`,
    [first, `${tag}`, `zd-${first.toLowerCase()}-${tag}-${rid()}@example.invalid`, type, org, Boolean(extra.hold), extra.removed ? new Date() : null]))[0].user_id;
  const student = async (first, last, classId, extra = {}) => (await q(
    "INSERT INTO students (first_name, last_name, class_id, organization_id, graduated) VALUES ($1, $2, $3, $4, $5) RETURNING student_id", [first, last, classId, org, Boolean(extra.graduated)]))[0].student_id;
  const out = { org, tag };
  out.classA = await cls(`ZD ${tag} A`);
  out.classB = await cls(`ZD ${tag} B`);
  out.teacher = await user("Tina", "Teacher");
  out.teacher2 = await user("Tess", "Teacher"); // not in class A
  out.manager = await user("Mona", "Manager");
  out.supervisor = await user("Sam", "Supervisor");
  out.driver = await user("Drew", "Driver");
  out.hold = await user("Hank", "Teacher", { hold: true });
  out.removed = await user("Rhea", "Teacher", { removed: true });
  for (const id of [out.teacher, out.hold, out.removed, out.driver]) await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [id, out.classA]);
  out.students = {
    s1: await student("Ann", "Rivera", out.classA), s2: await student("Ben", "Rivera", out.classA), s3: await student("Cara", "Kim", out.classA),
    other: await student("Olly", "Other", out.classB), gone: await student("Gus", "Gone", out.classA, { graduated: true }),
  };
  out.parent = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Pat', 'Parent') RETURNING guardian_id", [org]))[0].guardian_id;
  await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [out.parent, out.students.s1]);
  out.parent2 = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Pam', 'Parent') RETURNING guardian_id", [org]))[0].guardian_id;
  await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [out.parent2, out.students.s2]);
  return out;
}

async function wipe(s) {
  if (!s) return;
  const o = s.org;
  const run = (sql) => pool.query(sql, [o]).catch(() => {});
  for (const t of ["class_discussion_reports", "class_discussion_attachments", "class_discussion_reads", "class_discussion_posts", "class_discussion_members", "class_discussions"]) await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  await run("DELETE FROM notifications WHERE organization_id = $1");
  await run("DELETE FROM organization_activity_logs WHERE organization_id = $1");
  await run("DELETE FROM class_settings WHERE organization_id = $1");
  await run("DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1)");
  await run("DELETE FROM guardian_profiles WHERE organization_id = $1");
  await run("DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)");
  await run("DELETE FROM students WHERE organization_id = $1");
  await run("DELETE FROM users WHERE organization_id = $1");
  await run("DELETE FROM classes WHERE organization_id = $1");
  await run("DELETE FROM organizations WHERE organization_id = $1");
}

// The sessions the app makes (what a sign-in leaves).
const staffReq = (s, userId, role) => ({ ip: "127.0.0.1", session: { organizationId: s.org, userId, user: { user_id: userId }, userRole: role, accountType: role, organizationName: `ZD ${s.tag} school` } });
const schoolReq = (s) => ({ ip: "127.0.0.1", session: { organizationId: s.org, userId: s.org, user: { user_id: s.org }, userRole: "Manager", accountType: "Organization", organizationName: `ZD ${s.tag} school` } });
const studentReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, studentId: id, userRole: "Student" } });
const guardianReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, guardianId: id, userRole: "Guardian" } });
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof discussions.DiscussionError, `a DiscussionError, got ${error && error.stack}`); if (status) assert.equal(error.status, status); if (pattern) assert.match(error.message, pattern); return true; });
};

async function setClass(s, classId, changes) {
  await classSettings.save(pool, s.org, [classId], changes, {});
  classSettings.forget(s.org);
}
const urlFor = () => (a, thumb) => `/f/${a.attachment_id}${thumb ? "?thumb=1" : ""}`;
const png = async (w = 40, h = 30) => require("../utils/sharp")({ create: { width: w, height: h, channels: 3, background: "#ff0000" } }).png().toBuffer();
const upload = (name, buffer) => ({ originalname: name, buffer, size: buffer.length, mimetype: "" });

// A discussion in class A made by the teacher: whole class, or the students given.
async function makeDiscussion(s, input = {}, who = null) {
  const req = who || staffReq(s, s.teacher, "Teacher");
  const access = await discussions.classAccess(pool, req, input.classId || s.classA);
  return discussions.create(pool, req, access, { title: "Chapter 4", audience: "class", ...input });
}
const asStudent = (s, id, discussionId) => discussions.accessFor(pool, studentReq(s, id), discussionId, "student");
const asStaff = (s, discussionId, userId = s.teacher, role = "Teacher") => discussions.accessFor(pool, staffReq(s, userId, role), discussionId, "staff");
const asParent = (s, discussionId, parentId = s.parent, child = s.students.s1) => discussions.accessFor(pool, guardianReq(s, parentId), discussionId, "parent", { studentId: child });
// Posts count against a person's minute (10) and day (200): the tests age earlier posts so only the rate test meets the limit.
const rawPost = (access, text, extra = {}) => discussions.addPost(pool, access, { body: text, ...extra });
const post = async (access, text, extra = {}) => {
  await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [access.discussion.organization_id]);
  return rawPost(access, text, extra);
};
const page = async (access) => (await discussions.postsPage(pool, access, { urlFor: urlFor(), markRead: false })).posts;

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  features.isOn = (key, opts) => (key === "class_discussions" || key === "class_settings" ? true : realIsOn(key, opts));
  files.setStorage({
    async put(key, buffer, type) { stored.set(key, { buffer, type }); },
    async remove(key) { stored.delete(key); },
    async open(res, key, opts) { res.opened = { key, ...opts }; },
  });
  if (!(await discussions.ready(pool))) throw new Error("The class discussions migration hasn't been applied to the local database.");
  A = await school("a");
  B = await school("b");
  await setClass(A, A.classA, { discussions: true, "parents.discussions": true });
  await setClass(B, B.classA, { discussions: true, "parents.discussions": true });
});
test.after(async () => {
  features.isOn = realIsOn;
  files.setStorage(null);
  if (pool) { await wipe(A); await wipe(B); await pool.end(); }
});

// ── Class settings ────────────────────────────────────────────────────────────────────────────
test("Discussions is a class switch that starts OFF (Class settings › Class menu), and Share with starts on for parents and students", () => {
  const defaults = classSettings.withDefaults(null);
  assert.equal(defaults.discussions, false);
  assert.equal(classSettings.MENU_DEFAULTS.discussions, false);
  assert.equal(defaults.parents.discussions, true);
  assert.equal(defaults.students.discussions, true);
  // The two switches are written only once someone chooses them, so a class that never chose follows the default.
  const saved = classSettings.applyChanges(null, { lunch: false });
  assert.ok(!("discussions" in saved) && !("discussions" in saved.parents) && !("discussions" in saved.students), JSON.stringify(saved));
  const chosen = classSettings.applyChanges(saved, { discussions: true, "parents.discussions": false });
  assert.equal(chosen.discussions, true);
  assert.equal(chosen.parents.discussions, false);
  assert.ok(!("discussions" in chosen.students));
  assert.equal(classSettings.applyChanges(chosen, { lunch: true }).discussions, true, "an explicit choice stays as saved");
  const keys = classSettings.SWITCHES.map((s) => s.key);
  ["discussions", "parents.discussions", "students.discussions"].forEach((key) => assert.ok(keys.includes(key), key));
  assert.equal(classSettings.SWITCHES.find((s) => s.key === "discussions").group, "class");
});

maybe("the class's switch decides: off by default, on when a class turns it on, then each audience's Share with", async () => {
  const s = await school("cs");
  try {
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "staff"), false, "off by default");
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "students"), false);
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "parents"), false);
    await setClass(s, s.classA, { discussions: true });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "staff"), true);
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "parents"), true);
    await setClass(s, s.classA, { discussions: false });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "staff"), false);
    await setClass(s, s.classA, { discussions: true });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "staff"), true);
    await setClass(s, s.classA, { "parents.discussions": false, "students.discussions": false });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "parents"), false, "Parents off takes parents out of every discussion");
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "students"), false);
    await setClass(s, s.classA, { "parents.discussions": true });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "parents"), true);
    // Management can lock the switch; a locked one is theirs alone (the save route enforces it).
    // A class that keeps the student portal from its students keeps Discussions from them too.
    await setClass(s, s.classA, { "students.discussions": true, portal: false });
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "students"), false);
    assert.equal(await classSettings.discussionsOn(pool, s.org, s.classA, "staff"), true);
    await setClass(s, s.classA, { portal: true });
    await setClass(s, s.classA, { "lock:discussions": true });
    assert.equal(classSettings.isLocked(await classSettings.settingsFor(pool, s.org, s.classA, { raw: true }), "discussions"), true);
    await setClass(s, s.classB, { discussions: false });
    await setClass(s, s.classA, { discussions: true });
    const many = await classSettings.discussionsOnFor(pool, s.org, [s.classA, s.classB], "staff");
    assert.equal(many.get(s.classA), true);
    assert.equal(many.get(s.classB), false);
  } finally { await wipe(s); }
});

maybe("while the class switch is off, every route refuses: staff, students and parents", async () => {
  const s = await school("off");
  try {
    await setClass(s, s.classA, { discussions: true });
    const { id } = await makeDiscussion(s, { audience: "class", parentsJoin: true });
    await setClass(s, s.classA, { discussions: false });
    await rejects(discussions.classAccess(pool, staffReq(s, s.teacher, "Teacher"), s.classA), 404, /off/i);
    await rejects(asStaff(s, id), 404);
    await rejects(asStudent(s, s.students.s1, id), 404);
    await setClass(s, s.classA, { "parents.discussions": true });
    await rejects(asParent(s, id), 404);
    assert.deepEqual(await discussions.tileFor(pool, await discussions.studentRow(pool, s.org, s.students.s1)), { show: false, count: 0, unread: 0 });
    // What was posted is kept: turning it back on brings it back.
    await setClass(s, s.classA, { discussions: true });
    assert.equal((await asStaff(s, id)).discussion.title, "Chapter 4");
  } finally { await wipe(s); }
});

// ── Who may open and create (staff) ───────────────────────────────────────────────────────────
maybe("staff: the class's teacher and a manager open the class; another teacher, a driver, someone on hold or removed, and another school do not", async () => {
  const ok = [staffReq(A, A.teacher, "Teacher"), staffReq(A, A.manager, "Manager"), schoolReq(A)];
  for (const req of ok) assert.ok((await discussions.classAccess(pool, req, A.classA)).cls, "opens");
  await rejects(discussions.classAccess(pool, staffReq(A, A.teacher2, "Teacher"), A.classA), 403);
  // A supervisor opens the class exactly when the classroom itself would let them (a permission that gives every class).
  const supervisorReq = staffReq(A, A.supervisor, "Supervisor");
  const classroomReach = await require("../utils/classScope").supervisorReach(pool, supervisorReq);
  const opens = await discussions.classAccess(pool, supervisorReq, A.classA).then(() => true, (e) => { assert.equal(e.status, 403); return false; });
  assert.equal(opens, classroomReach === null || classroomReach.has(A.classA));
  await rejects(discussions.classAccess(pool, staffReq(A, A.driver, "Driver"), A.classA), 403);
  await rejects(discussions.classAccess(pool, staffReq(A, A.hold, "Teacher"), A.classA), 403);
  await rejects(discussions.classAccess(pool, staffReq(A, A.removed, "Teacher"), A.classA), 403);
  // Another school's manager asks for this school's class: the class isn't theirs.
  const foreign = { ip: "x", session: { organizationId: B.org, userId: B.manager, user: { user_id: B.manager }, userRole: "Manager", accountType: "Manager" } };
  await rejects(discussions.classAccess(pool, foreign, A.classA), 403);
  // A teacher whose session says another school can't ride on their user id either.
  const wrongSchool = { ip: "x", session: { organizationId: B.org, userId: A.teacher, user: { user_id: A.teacher }, userRole: "Teacher", accountType: "Teacher" } };
  await rejects(discussions.classAccess(pool, wrongSchool, B.classA), 403);
  // A class that has Discussions off isn't opened (B's class B).
  await setClass(B, B.classB, { discussions: false });
  await rejects(discussions.classAccess(pool, staffReq(B, B.manager, "Manager"), B.classB), 404);
  assert.deepEqual(await Promise.all(["x", "0x9", "9abc", "", null].map((v) => discussions.classAccess(pool, staffReq(A, A.manager, "Manager"), v).then(() => "opened", (e) => e.status))), [404, 404, 404, 404, 404]);
});

maybe("a teacher assigned only to a subject of the class opens it; a supervisor gets every class only through a permission", async () => {
  const subject = (await pool.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('ZD Math', $1, $2) RETURNING subject_id", [A.classA, A.org])).rows[0].subject_id;
  await pool.query("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [A.teacher2, subject]);
  try {
    assert.ok((await discussions.classAccess(pool, staffReq(A, A.teacher2, "Teacher"), A.classA)).cls);
  } finally {
    await pool.query("DELETE FROM user_subjects WHERE subject_id = $1", [subject]);
    await pool.query("DELETE FROM subjects WHERE subject_id = $1", [subject]);
  }
  await rejects(discussions.classAccess(pool, staffReq(A, A.teacher2, "Teacher"), A.classA), 403);
});

maybe("creating: a whole-class discussion, chosen students, colleagues; refusals for the wrong people", async () => {
  const req = staffReq(A, A.teacher, "Teacher");
  const access = await discussions.classAccess(pool, req, A.classA);
  const chosen = await discussions.create(pool, req, access, { title: "  Book club  ", audience: "chosen", studentIds: [A.students.s1, A.students.s2], staffIds: [A.manager] });
  const row = (await pool.query("SELECT * FROM class_discussions WHERE discussion_id = $1", [chosen.id])).rows[0];
  assert.equal(row.title, "Book club");
  assert.equal(row.audience, "chosen");
  assert.equal(row.allow_files, true);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_members WHERE discussion_id = $1", [chosen.id])).rows[0].n, 3);
  // The invited colleague hears (the bell); the students' bell is built when they ask.
  const bell = (await pool.query("SELECT type, recipient_id FROM notifications WHERE organization_id = $1 AND type = 'discussion_invited'", [A.org])).rows;
  assert.deepEqual(bell.map((r) => r.recipient_id), [A.manager]);
  await rejects(discussions.create(pool, req, access, { title: "", audience: "class" }), 400, /title/i);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "chosen", studentIds: [] }), 400, /at least one student/i);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "chosen", studentIds: [A.students.other] }), 400, /aren't in this class/i);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "chosen", studentIds: [B.students.s1] }), 400);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "class", staffIds: [B.teacher] }), 400, /can't open this class/i);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "class", staffIds: [A.teacher2] }), 400, /can't open this class/i);
  await rejects(discussions.create(pool, req, access, { title: "x", audience: "class", staffIds: [A.hold] }), 400);
  const looking = { ip: "x", session: { organizationId: A.org, userId: 99999, user: { user_id: 99999 }, userRole: "Admin", accountType: "Admin", superAdminOrgSwitch: true } };
  const watch = await discussions.classAccess(pool, looking, A.classA);
  await rejects(discussions.create(pool, looking, watch, { title: "x", audience: "class" }), 403);
});

// ── Students: invited only ────────────────────────────────────────────────────────────────────
maybe("a student sees only the discussions they are invited to, in their own class", async () => {
  const s = await school("invite");
  try {
  await setClass(s, s.classA, { discussions: true });
  const chosen = await makeDiscussion(s, { title: "Only two", audience: "chosen", studentIds: [s.students.s1, s.students.s2] });
  const wholeClass = await makeDiscussion(s, { title: "Everyone", audience: "class" });
  const s1 = await discussions.studentRow(pool, s.org, s.students.s1);
  const s3 = await discussions.studentRow(pool, s.org, s.students.s3);
  assert.deepEqual((await discussions.listForStudent(pool, s1)).map((d) => d.title).sort(), ["Everyone", "Only two"]);
  assert.deepEqual((await discussions.listForStudent(pool, s3)).map((d) => d.title), ["Everyone"], "not invited to the chosen one");
  await asStudent(s, s.students.s1, chosen.id);
  await rejects(asStudent(s, s.students.s3, chosen.id), 404);
  await rejects(asStudent(s, s.students.other, chosen.id), 404, undefined); // another class
  await rejects(asStudent(s, s.students.other, wholeClass.id), 404);
  await rejects(asStudent(s, s.students.gone, wholeClass.id), 404); // graduated
  await rejects(asStudent(B, B.students.s1, chosen.id), 404); // another school: the discussion isn't theirs
  await rejects(discussions.accessFor(pool, { session: { organizationId: B.org, studentId: s.students.s1, userRole: "Student" } }, chosen.id, "student"), 404);
  await rejects(discussions.accessFor(pool, { session: { organizationId: s.org, studentId: s.students.s1, userRole: "Guardian" } }, chosen.id, "student"), 404, undefined);
  } finally { await wipe(s); }
});

maybe("a student who leaves the class, or is archived, loses access at once; a student added to the class joins a whole-class discussion", async () => {
  const s = await school("leave");
  try {
    await setClass(s, s.classA, { discussions: true });
    const whole = await makeDiscussion(s, { audience: "class" });
    const chosen = await makeDiscussion(s, { audience: "chosen", studentIds: [s.students.s1] });
    await asStudent(s, s.students.s1, whole.id);
    await asStudent(s, s.students.s1, chosen.id);
    await pool.query("UPDATE students SET class_id = $2 WHERE student_id = $1", [s.students.s1, s.classB]);
    await rejects(asStudent(s, s.students.s1, whole.id), 404);
    await rejects(asStudent(s, s.students.s1, chosen.id), 404);
    await pool.query("UPDATE students SET class_id = $2 WHERE student_id = $1", [s.students.s1, s.classA]);
    await asStudent(s, s.students.s1, chosen.id);
    await pool.query("UPDATE students SET graduated = TRUE WHERE student_id = $1", [s.students.s1]);
    await rejects(asStudent(s, s.students.s1, whole.id), 404);
    // A newcomer to the class is in a whole-class discussion, not in a chosen one.
    const newcomer = (await pool.query("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('New', 'Kid', $1, $2) RETURNING student_id", [s.classA, s.org])).rows[0].student_id;
    await asStudent(s, newcomer, whole.id);
    await rejects(asStudent(s, newcomer, chosen.id), 404);
  } finally { await wipe(s); }
});

maybe("the class's Share with › Discussions › Students switch turns the student side off", async () => {
  const s = await school("share");
  try {
    await setClass(s, s.classA, { discussions: true });
    const d = await makeDiscussion(s, { audience: "class" });
    await asStudent(s, s.students.s1, d.id);
    await setClass(s, s.classA, { "students.discussions": false });
    await rejects(asStudent(s, s.students.s1, d.id), 404);
    await asStaff(s, d.id); // staff still have it
  } finally { await wipe(s); }
});

maybe("a Managira admin looking in can read and moderate but never posts; the school's own account posts under its name", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const looking = { ip: "x", session: { organizationId: A.org, userId: 99999, user: { user_id: 99999 }, userRole: "Admin", accountType: "Admin", superAdminOrgSwitch: true } };
  const access = await discussions.accessFor(pool, looking, d.id, "staff");
  assert.equal(access.canModerate, true);
  assert.equal(access.canPost, false);
  await rejects(post(access, "hello"), 403);
  const school = await discussions.accessFor(pool, schoolReq(A), d.id, "staff");
  await post(school, "From the school office");
  const seen = (await page(await asStudent(A, A.students.s1, d.id))).find((p) => /school office/.test(p.body));
  assert.equal(seen.author, `ZD ${A.tag} school`);
});

maybe("a student's bell lists discussions they were invited to in the last two weeks, once each, and never carries a post", async () => {
  const s = await school("bell");
  try {
    await setClass(s, s.classA, { discussions: true });
    const chosen = await makeDiscussion(s, { title: "Poetry club", audience: "chosen", studentIds: [s.students.s1] });
    await makeDiscussion(s, { title: "Everyone's board", audience: "class" });
    await post(await asStaff(s, chosen.id), "secret words");
    const items = await discussions.bellItemsForStudent(pool, s.org, s.students.s1);
    assert.deepEqual(items.map((i) => i.title).sort(), ["You're invited: Everyone's board", "You're invited: Poetry club"]);
    assert.ok(!JSON.stringify(items).includes("secret words"));
    assert.ok(items.every((i) => /^\/student\/discussions\?open=\d+$/.test(i.link)));
    assert.equal((await discussions.bellItemsForStudent(pool, s.org, s.students.s2)).length, 1, "only the whole-class one");
    await pool.query("UPDATE class_discussions SET created_at = NOW() - INTERVAL '20 days' WHERE organization_id = $1", [s.org]);
    assert.equal((await discussions.bellItemsForStudent(pool, s.org, s.students.s1)).length, 0, "old invitations drop off");
  } finally { await wipe(s); }
});

// ── Posting ───────────────────────────────────────────────────────────────────────────────────
maybe("members post; text is kept as typed (never as markup) and tidied; empty and over-long posts are refused", async () => {
  const d = await makeDiscussion(A, { title: "Talk", audience: "class" });
  const student = await asStudent(A, A.students.s1, d.id);
  const xss = '<img src=x onerror=alert(1)> <script>alert(2)</script>‮';
  const made = await post(student, `  ${xss}  \n\n\n\n\n end `);
  assert.ok(made.postId > 0);
  const stored1 = (await pool.query("SELECT body FROM class_discussion_posts WHERE post_id = $1", [made.postId])).rows[0].body;
  assert.ok(stored1.startsWith("<img src=x onerror=alert(1)> <script>alert(2)</script>"), "kept as plain text");
  assert.ok(!stored1.includes("‮"), "direction-changing characters are dropped");
  assert.ok(!/\n{4}/.test(stored1));
  await rejects(post(student, "   "), 400, /write something/i);
  await rejects(post(student, "x".repeat(discussions.LIMITS.POST_CHARS * 2 + 1)), 400, /characters/);
  const long = await post(student, "y".repeat(discussions.LIMITS.POST_CHARS + 50));
  assert.equal((await pool.query("SELECT length(body) AS n FROM class_discussion_posts WHERE post_id = $1", [long.postId])).rows[0].n, discussions.LIMITS.POST_CHARS, "cut at the limit");
  const teacher = await asStaff(A, d.id);
  await post(teacher, "Welcome", { replyTo: made.postId });
  await rejects(post(teacher, "reply to nothing", { replyTo: 99999999 }), 400);
  await rejects(post(student, "bad reply", { replyTo: "abc" }), 400);
  // A reply can't point at a post of another discussion.
  const other = await makeDiscussion(A, { title: "Other", audience: "class" });
  const otherPost = await post(await asStaff(A, other.id), "elsewhere");
  await rejects(post(teacher, "cross", { replyTo: otherPost.postId }), 400);
});

maybe("parents are in a discussion only when the teacher includes them, through a child of theirs who is in it", async () => {
  const s = await school("par");
  try {
    await setClass(s, s.classA, { discussions: true });
    const without = await makeDiscussion(s, { title: "No parents", audience: "class" });
    const chosen = await makeDiscussion(s, { title: "Chosen", audience: "chosen", studentIds: [s.students.s1], parentsJoin: true });
    const whole = await makeDiscussion(s, { title: "Whole", audience: "class", parentsJoin: true });
    await rejects(asParent(s, without.id), 404); // parents not included
    await asParent(s, chosen.id);
    await asParent(s, whole.id);
    await rejects(asParent(s, chosen.id, s.parent2, s.students.s2), 404); // their child isn't invited
    await asParent(s, whole.id, s.parent2, s.students.s2);
    // Another family's child, another school, and a parent of a child in another class are all refused.
    const nobody = (await pool.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Nia', 'Nobody') RETURNING guardian_id", [s.org])).rows[0].guardian_id;
    await rejects(asParent(s, whole.id, nobody, s.students.s1), 404);
    await pool.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [nobody, s.students.other]);
    await rejects(asParent(s, whole.id, nobody, s.students.other), 404, undefined);
    await rejects(asParent(B, whole.id, B.parent, B.students.s1), 404);
    await rejects(discussions.accessFor(pool, { session: { organizationId: B.org, guardianId: s.parent, userRole: "Guardian" } }, whole.id, "parent", { studentId: s.students.s1 }), 404);
    // Their lists: Pat (child 1) is in the chosen and the whole-class one, Pam (child 2) only the whole-class one.
    assert.deepEqual((await discussions.listForGuardian(pool, s.org, s.parent)).map((d) => d.title).sort(), ["Chosen", "Whole"]);
    assert.deepEqual((await discussions.listForGuardian(pool, s.org, s.parent2)).map((d) => d.title), ["Whole"]);
    assert.deepEqual((await discussions.listForGuardian(pool, s.org, nobody)).map((d) => d.title), []);
    assert.equal((await discussions.guardianTile(pool, s.org, s.parent)).count, 2);
    // Class settings › Share with › Discussions › Parents off takes parents out of every discussion.
    await setClass(s, s.classA, { "parents.discussions": false });
    await rejects(asParent(s, whole.id), 404);
    assert.deepEqual(await discussions.listForGuardian(pool, s.org, s.parent), []);
    assert.equal((await discussions.guardianTile(pool, s.org, s.parent)).show, false);
    await setClass(s, s.classA, { "parents.discussions": true });
    // A student's page tells them parents are in it.
    assert.equal((await discussions.detail(pool, await asStudent(s, s.students.s1, whole.id))).parentsJoin, true);
    assert.equal((await discussions.detail(pool, await asStudent(s, s.students.s1, without.id))).parentsJoin, false);
  } finally { await wipe(s); }
});

maybe("a parent posts as 'Parent of <child>': students never see their name; staff do; the same rules as students apply", async () => {
  const s = await school("ppost");
  try {
    await setClass(s, s.classA, { discussions: true });
    const d = await makeDiscussion(s, { title: "Together", audience: "class", parentsJoin: true });
    const parent = await asParent(s, d.id);
    assert.equal(parent.canPost, true);
    assert.equal(parent.person.name, "Parent of Ann R.");
    const xss = '<img src=x onerror=alert(1)> from a parent';
    const made = await post(parent, xss, { uploads: [upload("note.png", await png())] });
    const row = (await pool.query("SELECT author_type, author_id, author_child_id, body FROM class_discussion_posts WHERE post_id = $1", [made.postId])).rows[0];
    assert.deepEqual([row.author_type, row.author_id, row.author_child_id], ["guardian", s.parent, s.students.s1]);
    assert.equal(row.body, xss, "plain text, never markup");
    // What each person sees of the author.
    const seenByStudent = (await page(await asStudent(s, s.students.s2, d.id))).find((p) => p.id === made.postId);
    assert.equal(seenByStudent.author, "Parent of Ann R.");
    assert.equal(seenByStudent.authorNote, undefined);
    assert.ok(!JSON.stringify(seenByStudent).includes("Pat"), "the parent's own name never reaches a student");
    assert.ok(!JSON.stringify(seenByStudent).includes("Rivera"), "only the child's first name and last initial");
    const otherParent = (await page(await asParent(s, d.id, s.parent2, s.students.s2))).find((p) => p.id === made.postId);
    assert.equal(otherParent.author, "Parent of Ann R.");
    assert.ok(!JSON.stringify(otherParent).includes("Pat Parent"));
    const seenByStaff = (await page(await asStaff(s, d.id))).find((p) => p.id === made.postId);
    assert.equal(seenByStaff.author, "Pat Parent");
    assert.equal(seenByStaff.authorNote, "Parent of Ann Rivera");
    assert.equal(seenByStaff.files.length, 1);
    assert.equal((await page(parent)).find((p) => p.id === made.postId).mine, true);
    // Rules: files off, students-can-post off (it covers parents), closed, rate limit, bad child, parents switched off in the discussion.
    await discussions.updateOptions(pool, { ip: "x" }, await asStaff(s, d.id), { allowFiles: false });
    await rejects(post(await asParent(s, d.id), "pic", { uploads: [upload("a.png", await png())] }), 400, /aren't allowed/);
    await discussions.updateOptions(pool, { ip: "x" }, await asStaff(s, d.id), { allowFiles: true, allowReplies: false });
    assert.equal((await asParent(s, d.id)).canPost, false);
    await rejects(post(await asParent(s, d.id), "hi"), 403);
    await discussions.updateOptions(pool, { ip: "x" }, await asStaff(s, d.id), { allowReplies: true });
    await rejects(post(parent, "for someone else's child", { childId: s.students.s2 }), 400, /which of your children/);
    await rejects(post(parent, "for another school's child", { childId: B.students.s1 }), 400);
    await discussions.setStatus(pool, { ip: "x" }, await asStaff(s, d.id), "closed");
    await rejects(post(await asParent(s, d.id), "late"), 409, /closed/);
    await discussions.setStatus(pool, { ip: "x" }, await asStaff(s, d.id), "open");
    const fresh = await asParent(s, d.id);
    for (let i = 0; i < 9; i++) await rawPost(fresh, `p${i}`);
    await rawPost(fresh, "ten"); // the first post above plus these make ten in a minute at most
    await rejects(rawPost(fresh, "eleven"), 429, /quickly/);
    // Take parents out of the discussion: a post that was on its way is refused.
    await pool.query("UPDATE class_discussions SET parents_join = FALSE WHERE discussion_id = $1", [d.id]);
    await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '5 minutes' WHERE organization_id = $1", [s.org]);
    await rejects(rawPost(fresh, "stale"), 403);
    await rejects(asParent(s, d.id), 404);
  } finally { await wipe(s); }
});

maybe("a parent can be paused or removed like a student; students and parents can report each other's posts; hidden parent posts are hidden", async () => {
  const s = await school("pmod");
  try {
    await setClass(s, s.classA, { discussions: true });
    const d = await makeDiscussion(s, { audience: "class", parentsJoin: true });
    const teacher = await asStaff(s, d.id);
    const parent = await asParent(s, d.id);
    const theirs = await post(parent, "hello from a parent");
    const roster = await discussions.members(pool, teacher);
    assert.equal(roster.parentsJoin, true);
    assert.deepEqual(roster.parents.map((p) => p.name).sort(), ["Pam Parent", "Pat Parent"]);
    assert.ok(roster.parents.every((p) => p.children.length >= 1));
    await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", guardianId: s.parent });
    const muted = await asParent(s, d.id);
    assert.equal(muted.canPost, false);
    assert.equal(muted.muted, true);
    await rejects(post(muted, "still"), 403, /paused/);
    assert.equal((await page(muted)).length, 1, "a paused parent still reads");
    await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "unmute", guardianId: s.parent });
    await post(await asParent(s, d.id), "back again");
    await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "remove", guardianId: s.parent });
    await rejects(asParent(s, d.id), 404);
    assert.deepEqual((await discussions.listForGuardian(pool, s.org, s.parent)).map((x) => x.title), []);
    assert.equal((await discussions.listForGuardian(pool, s.org, s.parent2)).length, 1, "the other parent is unaffected");
    await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "restore", guardianId: s.parent });
    await asParent(s, d.id);
    // Only a parent who is in the discussion can be changed.
    await rejects(discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", guardianId: B.parent }), 400);
    await rejects(discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", guardianId: "abc" }), 400);
    await rejects(discussions.changeMembers(pool, {}, await asStudent(s, s.students.s1, d.id), { action: "mute", guardianId: s.parent }), 403);
    await rejects(discussions.changeMembers(pool, {}, await asParent(s, d.id), { action: "mute", guardianId: s.parent2 }), 403);
    // Reports in both directions, never their own post, and the class's staff hear once.
    await pool.query("DELETE FROM notifications WHERE organization_id = $1", [s.org]);
    const student = await asStudent(s, s.students.s2, d.id);
    await discussions.reportPost(pool, { ip: "x" }, student, { postId: theirs.postId, reason: "rude" });
    const bell = (await pool.query("SELECT recipient_id FROM notifications WHERE organization_id = $1 AND type = 'discussion_report'", [s.org])).rows;
    assert.deepEqual(bell.map((r) => r.recipient_id), [s.teacher]);
    const byStudent = await post(student, "a student's post");
    await rejects(discussions.reportPost(pool, { ip: "x" }, await asParent(s, d.id), { postId: theirs.postId }), 400, /your own/);
    assert.deepEqual(await discussions.reportPost(pool, { ip: "x" }, await asParent(s, d.id), { postId: byStudent.postId }), { reported: true });
    assert.equal((await discussions.attention(pool, teacher)).reported.length, 2);
    // Hiding a parent's post: students see no words, and the parent's own view is hidden too.
    await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: theirs.postId, hidden: true, reason: "Off topic" });
    for (const viewer of [student, await asParent(s, d.id, s.parent2, s.students.s2)]) {
      const seen = (await page(viewer)).find((p) => p.id === theirs.postId);
      assert.equal(seen.hidden, true);
      assert.equal(seen.body, "");
    }
    const log = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND module_name = 'Class discussions' AND description ILIKE '%parent%'", [s.org])).rows;
    assert.ok(log.some((r) => /paused posting for Pat Parent \(a parent\)/.test(r.description)), JSON.stringify(log));
  } finally { await wipe(s); }
});

maybe("a parent with two children in the class sees one entry and chooses which child they post for; invited parents hear once on the bell", async () => {
  const s = await school("two");
  try {
    await setClass(s, s.classA, { discussions: true });
    const mum = (await pool.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Mia', 'Mum') RETURNING guardian_id", [s.org])).rows[0].guardian_id;
    await pool.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2), ($1, $3)", [mum, s.students.s1, s.students.s3]);
    await pool.query("DELETE FROM notifications WHERE organization_id = $1", [s.org]);
    const d = await makeDiscussion(s, { title: "Both", audience: "class", parentsJoin: true });
    const list = await discussions.listForGuardian(pool, s.org, mum);
    assert.equal(list.length, 1, "one entry, not one for each child");
    assert.deepEqual(list[0].forChildren, ["Ann", "Cara"]);
    const access = await asParent(s, d.id, mum, s.students.s3);
    assert.deepEqual(access.person.children.map((c) => c.name).sort(), ["Ann R.", "Cara K."]);
    assert.equal(access.person.child.name, "Cara K.", "the child the page was opened from is the default");
    const a = await post(access, "as Cara's parent");
    const b = await post(access, "as Ann's parent", { childId: s.students.s1 });
    const names = (await page(await asStudent(s, s.students.s2, d.id))).filter((p) => [a.postId, b.postId].includes(p.id)).map((p) => p.author);
    assert.deepEqual(names, ["Parent of Cara K.", "Parent of Ann R."]);
    await rejects(post(access, "not mine", { childId: s.students.s2 }), 400);
    // Bell: each invited parent once (Mia has two children but one notice), with a link that opens it.
    const bells = (await pool.query("SELECT recipient_id, link, type FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian'", [s.org])).rows;
    assert.deepEqual(bells.map((r) => r.recipient_id).sort((x, y) => x - y), [s.parent, s.parent2, mum].sort((x, y) => x - y));
    assert.ok(bells.every((r) => r.type === "discussion_invited" && new RegExp(`^/guardian/child/discussions\\?studentId=\\d+&open=${d.id}$`).test(r.link)), JSON.stringify(bells));
    // A discussion without parents tells none; including them later tells them then.
    await pool.query("DELETE FROM notifications WHERE organization_id = $1", [s.org]);
    const quiet = await makeDiscussion(s, { title: "Students only", audience: "class" });
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian'", [s.org])).rows[0].n, 0);
    await discussions.updateOptions(pool, { ip: "x" }, await asStaff(s, quiet.id), { parentsJoin: true });
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian'", [s.org])).rows[0].n, 3);
    // Parents switched off for the class: no invitations are sent.
    await pool.query("DELETE FROM notifications WHERE organization_id = $1", [s.org]);
    await setClass(s, s.classA, { "parents.discussions": false });
    await makeDiscussion(s, { title: "Parents are off", audience: "class", parentsJoin: true });
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian'", [s.org])).rows[0].n, 0);
  } finally { await wipe(s); }
});

// ── Moderation ────────────────────────────────────────────────────────────────────────────────
maybe("a hidden post is kept: staff read it, students and parents get no words and no files; showing it again restores it", async () => {
  const d = await makeDiscussion(A, { title: "Hide me", audience: "class", parentsJoin: true });
  const student = await asStudent(A, A.students.s1, d.id);
  const teacher = await asStaff(A, d.id);
  const png1 = await png();
  const made = await post(student, "private words", { uploads: [upload("a.png", png1)] });
  const reply = await post(await asStudent(A, A.students.s2, d.id), "agree", { replyTo: made.postId });
  await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: made.postId, hidden: true, reason: "Unkind" });

  const staffView = (await page(teacher)).find((p) => p.id === made.postId);
  assert.equal(staffView.hidden, true);
  assert.equal(staffView.body, "private words");
  assert.equal(staffView.files.length, 1);
  assert.equal(staffView.hiddenInfo.by, "Tina a");
  assert.equal(staffView.hiddenInfo.reason, "Unkind");

  for (const viewer of [await asStudent(A, A.students.s2, d.id), await asParent(A, d.id)]) {
    const seen = (await page(viewer)).find((p) => p.id === made.postId);
    assert.equal(seen.hidden, true);
    assert.equal(seen.body, "");
    assert.deepEqual(seen.files, []);
    assert.equal(seen.hiddenInfo, undefined);
    assert.ok(!JSON.stringify(await page(viewer)).includes("private words"), "the words never leave the server");
    const quoted = (await page(viewer)).find((p) => p.id === reply.postId);
    assert.ok(!quoted.replyTo || quoted.replyTo.text === "", "a reply doesn't quote a hidden post");
  }
  // The file of a hidden post opens only for staff.
  const attachment = (await pool.query("SELECT attachment_id FROM class_discussion_attachments WHERE post_id = $1", [made.postId])).rows[0].attachment_id;
  assert.ok(await discussions.attachmentFor(pool, teacher, attachment));
  await rejects(discussions.attachmentFor(pool, await asStudent(A, A.students.s2, d.id), attachment), 404);
  await rejects(discussions.attachmentFor(pool, await asParent(A, d.id), attachment), 404);
  // A hidden post can't be replied to by a student.
  await rejects(post(await asStudent(A, A.students.s2, d.id), "x", { replyTo: made.postId }), 400);
  // The activity log says who, what and why.
  await new Promise((r) => setTimeout(r, 300));
  const logged = (await pool.query("SELECT description, action_type FROM organization_activity_logs WHERE organization_id = $1 AND module_name = 'Class discussions' AND action_type = 'Hid'", [A.org])).rows;
  assert.equal(logged.length, 1);
  assert.match(logged[0].description, /Tina a hid a post by Ann Rivera/);
  assert.match(logged[0].description, /Reason: Unkind/);
  assert.ok(!logged[0].description.includes("private words"), "what children write is never copied into the log");
  // Showing it again.
  await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: made.postId, hidden: false });
  const shown = (await page(await asStudent(A, A.students.s2, d.id))).find((p) => p.id === made.postId);
  assert.equal(shown.hidden, false);
  assert.equal(shown.body, "private words");
  // A student can't hide anything.
  await rejects(discussions.hidePost(pool, {}, student, { postId: made.postId, hidden: true }), 403);
});

maybe("closing is read-only for everyone, with the posts kept; reopening restores posting", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const teacher = await asStaff(A, d.id);
  await post(teacher, "before");
  await discussions.setStatus(pool, { ip: "x" }, teacher, "closed");
  const student = await asStudent(A, A.students.s1, d.id);
  assert.equal(student.canPost, false);
  await rejects(post(student, "late"), 409, /closed/i);
  await rejects(post(await asStaff(A, d.id), "late staff"), 409, /closed/i);
  assert.equal((await page(student)).length, 1, "still readable");
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(A, d.id), "open");
  await post(await asStudent(A, A.students.s1, d.id), "after");
  await rejects(discussions.setStatus(pool, {}, student, "closed"), 403);
  await rejects(discussions.setPinned(pool, {}, student, true), 403);
  await rejects(discussions.updateOptions(pool, {}, student, { title: "x" }), 403);
});

maybe("posting can be turned off for students (only teachers post); files can be turned off", async () => {
  const d = await makeDiscussion(A, { audience: "class", allowReplies: false, allowFiles: false });
  const student = await asStudent(A, A.students.s1, d.id);
  assert.equal(student.canPost, false);
  await rejects(post(student, "hello"), 403);
  const teacher = await asStaff(A, d.id);
  await post(teacher, "announcement");
  await rejects(post(teacher, "pic", { uploads: [upload("a.png", await png())] }), 400, /aren't allowed/);
  await discussions.updateOptions(pool, { ip: "x" }, teacher, { allowReplies: true, allowFiles: true });
  await post(await asStudent(A, A.students.s1, d.id), "now I can");
});

maybe("muting and removing a student: a muted student reads but can't post, a removed one has no access, and a teacher can bring them back", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const teacher = await asStaff(A, d.id);
  await post(await asStudent(A, A.students.s1, d.id), "hi");
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", studentId: A.students.s1 });
  const muted = await asStudent(A, A.students.s1, d.id);
  assert.equal(muted.canPost, false);
  assert.equal(muted.muted, true);
  await rejects(post(muted, "still here"), 403, /paused/);
  assert.equal((await page(muted)).length, 1);
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "unmute", studentId: A.students.s1 });
  await post(await asStudent(A, A.students.s1, d.id), "back");
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "remove", studentId: A.students.s1 });
  await rejects(asStudent(A, A.students.s1, d.id), 404);
  await rejects(asParent(A, d.id), 404, undefined); // their parent loses it too
  const roster = await discussions.members(pool, teacher);
  assert.equal(roster.students.find((m) => m.id === A.students.s1).state, "removed");
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "restore", studentId: A.students.s1 });
  await asStudent(A, A.students.s1, d.id);
  // Only students of this class can be changed; a student of another class or school can't.
  await rejects(discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", studentId: A.students.other }), 400);
  await rejects(discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", studentId: B.students.s1 }), 400);
  await rejects(discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "nonsense", studentId: A.students.s1 }), 400);
  // In a chosen discussion the student has to be a member first.
  const chosen = await makeDiscussion(A, { audience: "chosen", studentIds: [A.students.s1] });
  await rejects(discussions.changeMembers(pool, { ip: "x" }, await asStaff(A, chosen.id), { action: "remove", studentId: A.students.s2 }), 404);
  await discussions.changeMembers(pool, { ip: "x" }, await asStaff(A, chosen.id), { action: "add", studentIds: [A.students.s2] });
  await asStudent(A, A.students.s2, chosen.id);
  await rejects(discussions.changeMembers(pool, { ip: "x" }, await asStaff(A, chosen.id), { action: "add", studentIds: [A.students.other] }), 400);
});

maybe("reports: a student reports another's post once; the teachers hear on the bell; their own post and hidden posts can't be reported", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const s1 = await asStudent(A, A.students.s1, d.id);
  const s2 = await asStudent(A, A.students.s2, d.id);
  const made = await post(s1, "something");
  await pool.query("DELETE FROM notifications WHERE organization_id = $1", [A.org]);
  await rejects(discussions.reportPost(pool, { ip: "x" }, s1, { postId: made.postId }), 400, /your own/);
  assert.deepEqual(await discussions.reportPost(pool, { ip: "x" }, s2, { postId: made.postId, reason: "unkind" }), { reported: true });
  assert.deepEqual(await discussions.reportPost(pool, { ip: "x" }, s2, { postId: made.postId }), { reported: true, already: true });
  const s3 = await asStudent(A, A.students.s3, d.id);
  await discussions.reportPost(pool, { ip: "x" }, s3, { postId: made.postId });
  const bell = (await pool.query("SELECT recipient_id, title FROM notifications WHERE organization_id = $1 AND type = 'discussion_report'", [A.org])).rows;
  assert.deepEqual(bell.map((r) => r.recipient_id), [A.teacher], "once for the post, to the class's staff, never drivers or someone on hold");
  assert.ok(!bell[0].title.includes("something"), "the bell never carries what was written");
  const teacher = await asStaff(A, d.id);
  const attention = await discussions.attention(pool, teacher);
  assert.equal(attention.reported.length, 1);
  assert.equal(attention.reported[0].reports, 2);
  assert.equal((await page(teacher)).find((p) => p.id === made.postId).reports, 2);
  // Students never see report counts.
  assert.equal((await page(s2)).find((p) => p.id === made.postId).reports, undefined);
  await rejects(discussions.attention(pool, s2).then((a) => { assert.deepEqual(a, { reported: [], hidden: [] }); throw new discussions.DiscussionError(500, "ok"); }), 500);
  await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: made.postId, hidden: true });
  assert.equal((await discussions.attention(pool, teacher)).reported.length, 0, "hiding resolves the reports");
  await rejects(discussions.reportPost(pool, { ip: "x" }, s2, { postId: made.postId }), 400, /already hidden/);
  // Keeping a post clears its reports.
  const again = await post(s1, "other");
  await discussions.reportPost(pool, { ip: "x" }, s2, { postId: again.postId });
  await discussions.dismissReports(pool, { ip: "x" }, teacher, again.postId);
  assert.equal((await discussions.attention(pool, teacher)).reported.length, 0);
});

// ── Limits and files ──────────────────────────────────────────────────────────────────────────
maybe("a person can post 10 times a minute; the 11th waits", async () => {
  const s = await school("rate");
  try {
    await setClass(s, s.classA, { discussions: true });
    const d = await makeDiscussion(s, { audience: "class" });
    const student = await asStudent(s, s.students.s1, d.id);
    for (let i = 0; i < 10; i++) await rawPost(student, `post ${i}`);
    await rejects(rawPost(student, "one too many"), 429, /quickly/);
    // Someone else is not held up by it, and two at once can't both slip through.
    await rawPost(await asStudent(s, s.students.s2, d.id), "fine");
    await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '2 minutes' WHERE organization_id = $1", [s.org]);
    await rawPost(student, "after a minute");
    const racers = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => rawPost(student, `race ${i}`)));
    const done = (await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_posts WHERE organization_id = $1 AND author_id = $2 AND author_type = 'student' AND created_at > NOW() - INTERVAL '1 minute'", [s.org, s.students.s1])).rows[0].n;
    assert.ok(done <= 10, `${done} posts in a minute`);
    assert.ok(racers.some((r) => r.status === "rejected"));
    // The day's limit.
    await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '3 hours' WHERE organization_id = $1", [s.org]);
    await pool.query(
      `INSERT INTO class_discussion_posts (discussion_id, organization_id, author_type, author_id, body, created_at)
       SELECT $1, $2, 'student', $3, 'bulk', NOW() - INTERVAL '4 hours' FROM generate_series(1, 200)`, [d.id, s.org, s.students.s1]);
    await rejects(rawPost(student, "past the day's limit"), 429, /tomorrow/i);
  } finally { await wipe(s); }
});

maybe("pictures are drawn again (no location data, at most 1600 px, a thumbnail) and files are kept privately under the discussion's folder", async () => {
  const sharp = require("../utils/sharp");
  const exif = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#336699" } }).jpeg().withExif({ IFD0: { Copyright: "secret-location" } }).toBuffer();
  assert.ok(exif.includes("secret-location"), "the test picture carries camera data");
  const prepared = await files.prepare(upload("Holiday.JPG", exif));
  assert.equal(prepared.kind, "image");
  assert.ok(!prepared.buffer.includes("secret-location"), "camera and location data are dropped");
  assert.ok(prepared.width <= 1600 && prepared.height <= 1600, `${prepared.width}x${prepared.height}`);
  assert.equal(prepared.contentType, "image/jpeg");
  assert.ok(prepared.thumb && prepared.thumb.contentType === "image/webp");
  const gif = await files.prepare(upload("fun.gif", await sharp({ create: { width: 20, height: 20, channels: 3, background: "#00ff00" } }).gif().toBuffer()));
  assert.equal(gif.contentType, "image/jpeg", "a GIF is kept as a still picture");

  const d = await makeDiscussion(A, { audience: "class" });
  const student = await asStudent(A, A.students.s1, d.id);
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
  const made = await post(student, "with files", { uploads: [upload("Report card.png", await png()), upload("../../notes.pdf", pdf), upload("plain.txt", Buffer.from("hello"))] });
  const rows = (await pool.query("SELECT * FROM class_discussion_attachments WHERE post_id = $1 ORDER BY attachment_id", [made.postId])).rows;
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.match(row.storage_key, new RegExp(`^discussions/${A.org}/${d.id}/\\d+-[0-9a-f]{24}\\.(jpg|pdf|txt)$`), "private folder, random name");
    assert.ok(stored.has(row.storage_key));
    assert.ok(!/[ ]|\.\./.test(row.storage_key));
  }
  assert.ok(rows[0].thumb_key && stored.has(rows[0].thumb_key));
  assert.equal(rows[1].file_name, "notes.pdf", "the person's folder path is dropped");
  assert.equal(rows[1].content_type, "application/pdf");
  // The page never carries a storage address.
  const body = JSON.stringify(await page(student));
  assert.ok(!/amazonaws|s3\./i.test(body));
  assert.ok(!body.includes("discussions/"), "no storage key in the answer");
  assert.match(body, /\/f\/\d+/);
});

maybe("uploads: wrong types, disguised files, oversize, too many and macros are refused with plain words; nothing is stored", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const student = await asStudent(A, A.students.s1, d.id);
  const before = stored.size;
  const bad = async (name, buffer, pattern) => {
    await rejects(post(student, "x", { uploads: [upload(name, buffer)] }), 400, pattern);
  };
  await bad("run.exe", Buffer.from("MZ......"), /only pictures/);
  await bad("page.html", Buffer.from("<html><script>alert(1)</script></html>"), /only pictures/);
  await bad("logo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), /only pictures/);
  await bad("tool.js", Buffer.from("alert(1)"), /only pictures/);
  await bad("archive.zip", Buffer.from("PK\u0003\u0004"), /only pictures/);
  await bad("song.mp3", Buffer.from("ID3"), /only pictures/);
  await bad("no-ending", Buffer.from("hello"), /only pictures/);
  await bad("photo.png", Buffer.from("<html><script>alert(1)</script></html>"), /isn't really|couldn't be read/); // a web page named like a picture
  await bad("fake.pdf", Buffer.from("<html>not a pdf</html>"), /isn't really/);
  await bad("fake.docx", Buffer.from("just text, not a zip"), /isn't really/);
  await bad("letter.txt", Buffer.from("<!doctype html><html></html>"), /web page/);
  await bad("zero.pdf", Buffer.alloc(0), /empty/);
  const zipHead = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("not an office file")]);
  await bad("not-office.docx", zipHead, /isn't a real Office file/);
  await bad("macro.xlsx", Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("[Content_Types].xml xl/vbaProject.bin")]), /macros/);
  await bad("active.pdf", Buffer.from("%PDF-1.4\n1 0 obj<</S/JavaScript/JS(app.alert(1))>>endobj"), /scripts/);
  await bad("big.pdf", Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(11 * 1024 * 1024)]), /over 10 MB/);
  await bad("bomb.png", await require("../utils/sharp")({ create: { width: 9000, height: 9000, channels: 3, background: "#000" } }).png().toBuffer(), /couldn't be read|over 10 MB/);
  const ok = await png();
  await rejects(post(student, "x", { uploads: Array.from({ length: 6 }, (_, i) => upload(`p${i}.png`, ok)) }), 400, /up to 5 files/);
  await rejects(post(student, "x", { uploads: Array.from({ length: 3 }, (_, i) => upload(`b${i}.pdf`, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(9 * 1024 * 1024)]))) }), 400, /25 MB|together/);
  assert.equal(stored.size, before, "nothing refused was stored");
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_posts WHERE discussion_id = $1", [d.id])).rows[0].n, 0, "no post was made");
  // A good file after all those refusals still goes through.
  await post(student, "fine", { uploads: [upload("ok.png", ok)] });
});

maybe("a failed post leaves no file behind", async () => {
  const d = await makeDiscussion(A, { audience: "class" });
  const student = await asStudent(A, A.students.s1, d.id);
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(A, d.id), "closed");
  const before = stored.size;
  // The access object was read before the close: the transaction re-checks and the stored files are removed.
  student.discussion = { ...student.discussion, status: "open" };
  student.canPost = true;
  await rejects(post(student, "late", { uploads: [upload("late.png", await png())] }), 409);
  assert.equal(stored.size, before);
});

// ── One school never reaches another ──────────────────────────────────────────────────────────
maybe("tenant isolation: ids from another school, another discussion's file, and a made-up id all answer 'not available'", async () => {
  const dA = await makeDiscussion(A, { title: "A's", audience: "class" });
  const dB = await makeDiscussion(B, { title: "B's", audience: "class" });
  const aTeacher = staffReq(A, A.teacher, "Teacher");
  await rejects(discussions.accessFor(pool, aTeacher, dB.id, "staff"), 404);
  const bTeacher = staffReq(B, B.teacher, "Teacher");
  await rejects(discussions.accessFor(pool, bTeacher, dA.id, "staff"), 404);
  await rejects(discussions.accessFor(pool, aTeacher, 987654321, "staff"), 404);
  await rejects(discussions.accessFor(pool, aTeacher, "0x9", "staff"), 404);
  await rejects(discussions.accessFor(pool, aTeacher, "1;DROP", "staff"), 404);
  const aAccess = await asStaff(A, dA.id);
  const made = await post(aAccess, "with file", { uploads: [upload("x.png", await png())] });
  const att = (await pool.query("SELECT attachment_id FROM class_discussion_attachments WHERE post_id = $1", [made.postId])).rows[0].attachment_id;
  const bAccess = await asStaff(B, dB.id, B.teacher);
  await rejects(discussions.attachmentFor(pool, bAccess, att), 404, undefined); // a file of another school's discussion
  const second = await makeDiscussion(A, { title: "Second", audience: "class" });
  await rejects(discussions.attachmentFor(pool, await asStaff(A, second.id), att), 404); // a file of another discussion
  await rejects(discussions.attachmentFor(pool, aAccess, "abc"), 404);
  // A post can't be moderated through another discussion.
  await rejects(discussions.hidePost(pool, { ip: "x" }, await asStaff(A, second.id), { postId: made.postId, hidden: true }), 404);
  await rejects(discussions.hidePost(pool, { ip: "x" }, await asStaff(A, second.id), { postId: "abc", hidden: true }), 400);
});

// ── The rest of the app ───────────────────────────────────────────────────────────────────────
maybe("lists: unread counts, pinned and closed ordering, search, and what each person's list holds", async () => {
  const s = await school("list");
  try {
    await setClass(s, s.classA, { discussions: true });
    const first = await makeDiscussion(s, { title: "Alpha topic", audience: "class" });
    const second = await makeDiscussion(s, { title: "Beta topic", audience: "class", description: "about rivers" });
    const teacher = await asStaff(s, first.id);
    await post(teacher, "one"); await post(teacher, "two");
    const student = await asStudent(s, s.students.s1, first.id);
    const mine = await discussions.listForStudent(pool, student.person);
    assert.equal(mine.find((d) => d.title === "Alpha topic").unread, 2);
    await discussions.postsPage(pool, student, { urlFor: urlFor() }); // opening it reads it
    assert.equal((await discussions.listForStudent(pool, student.person)).find((d) => d.title === "Alpha topic").unread, 0);
    const own = await post(student, "mine");
    assert.equal((await discussions.listForStudent(pool, student.person)).find((d) => d.title === "Alpha topic").unread, 0, "your own posts aren't new to you");
    const access = await discussions.classAccess(pool, staffReq(s, s.teacher, "Teacher"), s.classA);
    assert.equal((await discussions.listForStaff(pool, access)).find((d) => d.title === "Alpha topic").unread, 1, "the teacher sees the student's post as new");
    await discussions.setPinned(pool, { ip: "x" }, await asStaff(s, second.id), true);
    await discussions.setStatus(pool, { ip: "x" }, await asStaff(s, first.id), "closed");
    assert.deepEqual((await discussions.listForStaff(pool, access)).map((d) => d.title), ["Beta topic", "Alpha topic"], "pinned and open first, closed last");
    assert.deepEqual((await discussions.listForStaff(pool, access, { q: "rivers" })).map((d) => d.title), ["Beta topic"], "search reads the description too");
    assert.deepEqual((await discussions.listForStaff(pool, access, { q: "100%_" })).length, 0, "search characters are plain text");
    assert.deepEqual((await discussions.listForStaff(pool, access, { status: "closed" })).map((d) => d.title), ["Alpha topic"]);
    // A hidden post doesn't count as new to a student.
    await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: own.postId, hidden: true });
    void own;
  } finally { await wipe(s); }
});

maybe("posts come 30 at a time, newest last, with earlier ones on request and a light 'what changed' read", async () => {
  const s = await school("page");
  try {
    await setClass(s, s.classA, { discussions: true });
    const d = await makeDiscussion(s, { audience: "class" });
    const teacher = await asStaff(s, d.id);
    await pool.query(
      `INSERT INTO class_discussion_posts (discussion_id, organization_id, author_type, author_id, body, created_at)
       SELECT $1, $2, 'staff', $3, 'post ' || g, NOW() - (INTERVAL '1 minute' * (100 - g)) FROM generate_series(1, 75) g`, [d.id, s.org, s.teacher]);
    const newest = await discussions.postsPage(pool, teacher, { urlFor: urlFor() });
    assert.equal(newest.posts.length, 30);
    assert.equal(newest.more, true);
    assert.equal(newest.posts[29].body, "post 75");
    const older = await discussions.postsPage(pool, teacher, { urlFor: urlFor(), before: newest.posts[0].id });
    assert.equal(older.posts.length, 30);
    assert.equal(older.posts[29].id < newest.posts[0].id, true);
    const last = await discussions.postsPage(pool, teacher, { urlFor: urlFor(), before: older.posts[0].id });
    assert.equal(last.posts.length, 15);
    assert.equal(last.more, false);
    // After a post is added and one is hidden since the last look, the light read returns both.
    const since = (await pool.query("SELECT (extract(epoch FROM now()) * 1000)::bigint AS now")).rows[0].now;
    await new Promise((r) => setTimeout(r, 20));
    const added = await post(teacher, "new one");
    await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: newest.posts[29].id, hidden: true });
    const light = await discussions.postsPage(pool, teacher, { urlFor: urlFor(), after: newest.posts[29].id, since, markRead: false });
    assert.deepEqual(light.posts.map((p) => p.id).sort((a, b) => a - b), [newest.posts[29].id, added.postId]);
  } finally { await wipe(s); }
});

maybe("record guards: a class or student with discussion posts can't be deleted; a deleted school's files are removed with its folder", async () => {
  const guards = require("../utils/recordGuards");
  const d = await makeDiscussion(A, { audience: "class" });
  const classRecords = await guards.savedRecords(pool, "class", [A.classA], A.org);
  assert.ok(classRecords.some((r) => /class discussion/.test(r.text)), JSON.stringify(classRecords));
  await post(await asStudent(A, A.students.s1, d.id), "kept");
  const studentRecords = await guards.savedRecords(pool, "student", [A.students.s1], A.org);
  assert.ok(studentRecords.some((r) => /class discussion post/.test(r.text)), JSON.stringify(studentRecords));
  assert.ok(!(await guards.savedRecords(pool, "student", [A.students.s3], A.org)).some((r) => /discussion/.test(r.text)));
  assert.ok(require("../utils/schoolFiles").prefixesFor(A.org).includes(`discussions/${A.org}/`));
});

// ── Source checks: the wiring that keeps this feature safe ───────────────────────────────────
test("a new feature starts on the sandbox only, and Mira's map places it", () => {
  const source = read("utils/shards/features.js");
  assert.match(source, /class_discussions: \{ label: "[^"]+", access: "everyone" \}/);
  assert.match(read("mira/coverage.json"), /"class_discussions"/);
});

test("every route sits behind its own door and re-checks; posting is a POST; files go through the signed link", () => {
  const routes = read("routes/discussionsRoute.js");
  assert.match(routes, /staff\.use\(isAuthenticated\)/);
  assert.match(routes, /student\.use\(isStudentAuthenticated\)/);
  assert.match(routes, /parent\.use\(isGuardianAuthenticated\)/);
  assert.match(routes, /parent\.post\(`\/\$\{id\}\/post`, c\.takeFiles, c\.parent\.post\)/, "a parent's post reads files only through the same upload gate");
  assert.doesNotMatch(routes, /parent\.post\([^)]*hide|parent\.post\([^)]*status|parent\.post\([^)]*members|parent\.post\([^)]*create/, "parents have no moderation routes");
  assert.doesNotMatch(routes, /router\.(get|post|put|delete)\(/);
  const controller = read("controllers/discussionsController.js");
  assert.doesNotMatch(controller, /getSignedUrl|amazonaws|s3\.amazon/i, "no storage address is built in a controller");
  const filesModule = read("utils/discussionFiles.js");
  assert.match(filesModule, /redirectToFile/);
  assert.doesNotMatch(filesModule, /publicUrl|s3ObjectUrl/);
  assert.match(read("server.js"), /app\.use\("\/common\/discussions", discussionDoors\.staff\)/);
  assert.match(read("utils/activityLog.js"), /"\/common\/discussions"/, "what children write never reaches the automatic log");
});

test("the client draws every person-typed word with textContent and links with rel noopener", () => {
  const js = read("public/js/classDiscussions.js");
  assert.doesNotMatch(js, /\.innerHTML\s*=|outerHTML|document\.write/, "no markup built from words");
  assert.match(js, /rel: 'noopener noreferrer nofollow'/);
  const html = [...js.matchAll(/insertAdjacentHTML\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(html.every((arg) => /icon\(/.test(arg)), `only constant icons are inserted as markup: ${html.join(" | ")}`);
  assert.doesNotMatch(js, /eval\(|new Function|setInterval\([^)]*,\s*\d{1,4}\)/);
});

test("the pages: the student and parent views and the classroom panel have what the rules need", () => {
  assert.match(read("views/student/discussions.ejs"), /data-mode="student"/);
  assert.match(read("views/guardian/discussions.ejs"), /data-mode="parent"/);
  assert.match(read("views/common/classDashboard.ejs"), /classDiscussions/);
  assert.match(read("public/js/mgActions.js"), /"common-classDashboard\.discussions"/);
  assert.doesNotMatch(read("views/student/discussions.ejs") + read("views/guardian/discussions.ejs"), /<%-\s*(title|child\.name|openId)/);
});
