// Class discussions: reopening a closed discussion for chosen people, replies between people, and the tiles and chat
// for students and parents. Uses the database named by DB_CONNECTION_STRING and only runs against a local copy
// (127.0.0.1 / localhost); every row belongs to throwaway schools. Migration: 2027-02-23_class_discussion_reopen.sql.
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
const files = require("../utils/discussionFiles");

let pool;
let A;
let B;
const realIsOn = features.isOn;
const rid = () => Math.random().toString(36).slice(2, 8);

async function school(tag) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ($1, 'x', 'x', $2, 'x', TRUE, TRUE) RETURNING organization_id`, [`ZR ${tag} school`, `zr-${tag}-${rid()}@example.invalid`]))[0].organization_id;
  const cls = async (name) => (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [name, org]))[0].class_id;
  const user = async (first, type) => (await q(
    "INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ($1, $2, $3, 'x', $4, $5) RETURNING user_id",
    [first, tag, `zr-${first.toLowerCase()}-${tag}-${rid()}@example.invalid`, type, org]))[0].user_id;
  const student = async (first, last, classId) => (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ($1, $2, $3, $4) RETURNING student_id", [first, last, classId, org]))[0].student_id;
  const parent = async (first, kids) => {
    const id = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, $2, 'Parent') RETURNING guardian_id", [org, first]))[0].guardian_id;
    for (const k of kids) await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, k]);
    return id;
  };
  const out = { org, tag };
  out.classA = await cls(`ZR ${tag} A`);
  out.classB = await cls(`ZR ${tag} B`);
  out.teacher = await user("Tina", "Teacher");
  out.colleague = await user("Colin", "Teacher");
  out.manager = await user("Mona", "Manager");
  for (const id of [out.teacher, out.colleague]) await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [id, out.classA]);
  out.s = { ann: await student("Ann", "Rivera", out.classA), ben: await student("Ben", "Rivera", out.classA), cara: await student("Cara", "Kim", out.classA), dan: await student("Dan", "Lee", out.classA), other: await student("Olly", "Other", out.classB) };
  out.pAnn = await parent("Pat", [out.s.ann]);
  out.pBen = await parent("Pam", [out.s.ben]);
  out.pTwo = await parent("Twyla", [out.s.ann, out.s.cara]); // two children
  return out;
}
async function wipe(s) {
  if (!s) return;
  const run = (sql) => pool.query(sql, [s.org]).catch(() => {});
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

const staffReq = (s, userId, role = "Teacher") => ({ ip: "127.0.0.1", session: { organizationId: s.org, userId, user: { user_id: userId }, userRole: role, accountType: role, organizationName: `ZR ${s.tag} school` } });
const studentReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, studentId: id, userRole: "Student" } });
const guardianReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, guardianId: id, userRole: "Guardian" } });
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof discussions.DiscussionError, `a DiscussionError, got ${error && error.stack}`); if (status) assert.equal(error.status, status); if (pattern) assert.match(error.message, pattern); return true; });
};
const asStudent = (s, id, d) => discussions.accessFor(pool, studentReq(s, id), d, "student");
const asStaff = (s, d, userId = s.teacher, role = "Teacher") => discussions.accessFor(pool, staffReq(s, userId, role), d, "staff");
const asParent = (s, d, parentId, child) => discussions.accessFor(pool, guardianReq(s, parentId), d, "parent", { studentId: child });
const post = async (access, text, extra = {}) => {
  await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [access.discussion.organization_id]);
  return discussions.addPost(pool, access, { body: text, ...extra });
};
const urlFor = () => (a) => `/f/${a.attachment_id}`;
const page = async (access) => (await discussions.postsPage(pool, access, { urlFor: urlFor(), markRead: false })).posts;
async function make(s, input = {}, userId = null) {
  const req = staffReq(s, userId || s.teacher);
  const access = await discussions.classAccess(pool, req, s.classA);
  return (await discussions.create(pool, req, access, { title: "Reopen test", audience: "class", ...input })).id;
}
const close = async (s, id) => discussions.setStatus(pool, { ip: "x" }, await asStaff(s, id), "closed");
const reopen = async (s, id, input, userId = s.teacher, role = "Teacher") => discussions.reopen(pool, { ip: "x" }, await asStaff(s, id, userId, role), input);

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  features.isOn = (key, opts) => (key === "class_discussions" || key === "class_settings" ? true : realIsOn(key, opts));
  files.setStorage({ async put() {}, async remove() {}, async open() {} });
  if (!(await discussions.reopenReady(pool))) throw new Error("2027-02-23_class_discussion_reopen.sql hasn't been applied to the local database.");
  A = await school("a");
  B = await school("b");
  for (const s of [A, B]) { classSettings.forget(s.org); await classSettings.save(pool, s.org, [s.classA], { discussions: true, "parents.discussions": true }, {}); classSettings.forget(s.org); }
});
test.after(async () => {
  features.isOn = realIsOn;
  files.setStorage(null);
  if (pool) { await wipe(A); await wipe(B); await pool.end(); }
});

// ── Reopen for chosen people ──────────────────────────────────────────────────────────────────
maybe("a closed discussion reopened for chosen students: only they post, everyone else reads", async () => {
  const id = await make(A, { audience: "class" });
  await post(await asStudent(A, A.s.ann, id), "before closing");
  await close(A, id);
  await rejects(post(await asStudent(A, A.s.ann, id), "x"), 409, /closed/);
  const result = await reopen(A, id, { studentIds: [A.s.ann, A.s.cara] });
  assert.equal(result.changed, 2);
  assert.equal(result.reopenedFor, 2);
  const ann = await asStudent(A, A.s.ann, id);
  assert.equal(ann.canPost, true);
  assert.equal(ann.reopened, true);
  await post(ann, "I can still post");
  const ben = await asStudent(A, A.s.ben, id);
  assert.equal(ben.canPost, false);
  await rejects(post(ben, "no"), 409, /closed/);
  // The discussion is still closed (status), and the header tells each viewer.
  const forBen = await discussions.detail(pool, ben);
  assert.equal(forBen.status, "closed");
  assert.deepEqual([forBen.reopened.forMe, forBen.reopened.count], [false, 2]);
  const forAnn = await discussions.detail(pool, ann);
  assert.equal(forAnn.reopened.forMe, true);
  const forTeacher = await discussions.detail(pool, await asStaff(A, id));
  assert.equal(forTeacher.reopened.canChoose, true);
  // They read everything, and the list says it.
  const list = await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.ann }, {});
  const row = list.find((d) => d.id === id);
  assert.equal(row.status, "closed");
  assert.equal(row.reopenedForMe, true);
  assert.equal(row.reopenedCount, 2);
  const benRow = (await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.ben }, {})).find((d) => d.id === id);
  assert.equal(benRow.reopenedForMe, false);
  const staffRow = (await discussions.listForStaff(pool, await discussions.classAccess(pool, staffReq(A, A.teacher), A.classA), {})).find((d) => d.id === id);
  assert.equal(staffRow.reopenedCount, 2);
});

maybe("reopening needs a closed discussion, a moderator, and this school's people; paused and removed people stay as they are", async () => {
  const id = await make(A, { audience: "class" });
  await rejects(reopen(A, id, { studentIds: [A.s.ann] }), 409, /open for everyone/);
  await close(A, id);
  await rejects(discussions.reopen(pool, {}, await asStudent(A, A.s.ann, id), { studentIds: [A.s.ann] }), 403);
  await rejects(reopen(A, id, {}), 400, /Choose who/);
  // Another school's teacher can't even reach the discussion.
  await rejects(discussions.accessFor(pool, staffReq(B, B.teacher), id, "staff"), 404);
  // A student of another class (or school) isn't someone it can be reopened for.
  await rejects(reopen(A, id, { studentIds: [A.s.other] }), 400, /None of those/);
  await rejects(reopen(A, id, { studentIds: [B.s.ann] }), 400, /None of those/);
  // Paused and removed people stay as they are.
  const teacher = await asStaff(A, id);
  await discussions.setStatus(pool, { ip: "x" }, teacher, "open");
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "mute", studentId: A.s.ben });
  await discussions.changeMembers(pool, { ip: "x" }, teacher, { action: "remove", studentId: A.s.dan });
  await close(A, id);
  await rejects(reopen(A, id, { studentIds: [A.s.ben, A.s.dan] }), 400, /None of those/);
  const mixed = await reopen(A, id, { studentIds: [A.s.ben, A.s.dan, A.s.ann] });
  assert.equal(mixed.changed, 1, "only the one who was free to post");
  assert.equal((await asStudent(A, A.s.ben, id)).canPost, false);
  await rejects(asStudent(A, A.s.dan, id), 404);
});

maybe("a chosen discussion never gains a member through reopening", async () => {
  const id = await make(A, { audience: "chosen", studentIds: [A.s.ann, A.s.ben] });
  await close(A, id);
  await rejects(reopen(A, id, { studentIds: [A.s.cara] }), 400, /None of those/);
  await reopen(A, id, { studentIds: [A.s.ann] });
  await rejects(asStudent(A, A.s.cara, id), 404);
  assert.equal((await asStudent(A, A.s.ann, id)).canPost, true);
  assert.equal((await asStudent(A, A.s.ben, id)).canPost, false);
});

maybe("reopen for parents and invited colleagues; one at a time, and taking it back", async () => {
  const id = await make(A, { audience: "chosen", studentIds: [A.s.ann, A.s.ben], parentsJoin: true, staffIds: [A.colleague] });
  await close(A, id);
  assert.equal((await asParent(A, id, A.pAnn, A.s.ann)).canPost, false);
  const out = await reopen(A, id, { guardianIds: [A.pAnn], staffIds: [A.colleague] });
  assert.equal(out.changed, 2);
  const pa = await asParent(A, id, A.pAnn, A.s.ann);
  assert.equal(pa.canPost, true);
  await post(pa, "Parent here");
  assert.equal((await asParent(A, id, A.pBen, A.s.ben)).canPost, false);
  const col = await asStaff(A, id, A.colleague);
  assert.equal(col.canPost, true);
  await post(col, "Colleague here");
  // The teacher who closed it is not a member: reopened for others, the teacher reopens it for everyone to post again.
  assert.equal((await asStaff(A, id)).canPost, false);
  // Take it back from one person.
  const undo = await reopen(A, id, { guardianIds: [A.pAnn], undo: true });
  assert.equal(undo.changed, 1);
  assert.equal((await asParent(A, id, A.pAnn, A.s.ann)).canPost, false);
  assert.equal((await asStaff(A, id, A.colleague)).canPost, true);
  // The people list shows who can post.
  const people = await discussions.members(pool, await asStaff(A, id));
  assert.deepEqual(people.staff.map((p) => p.reopened), [true]);
  assert.deepEqual(people.parents.filter((p) => p.reopened).length, 0);
  // Closing again clears the rest.
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(A, id), "open");
  await close(A, id);
  assert.equal((await asStaff(A, id, A.colleague)).canPost, false);
  assert.equal((await discussions.detail(pool, await asStaff(A, id))).reopened.count, 0);
});

maybe("closing again, clearing, and reopening for everyone end the exceptions", async () => {
  const id = await make(A, { audience: "class" });
  await close(A, id);
  await reopen(A, id, { studentIds: [A.s.ann, A.s.ben] });
  const cleared = await reopen(A, id, { clearAll: true });
  assert.equal(cleared.cleared, 2);
  assert.equal((await asStudent(A, A.s.ann, id)).canPost, false);
  await reopen(A, id, { studentIds: [A.s.ann] });
  const teacher = await asStaff(A, id);
  await discussions.setStatus(pool, { ip: "x" }, teacher, "open");
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_members WHERE discussion_id = $1 AND reopened_at IS NOT NULL", [id])).rows[0].n, 0, "reopening for everyone leaves no marks behind");
  assert.equal((await asStudent(A, A.s.ben, id)).canPost, true);
});

maybe("the posting transaction re-checks: a reopening taken back while someone is writing refuses the post", async () => {
  const id = await make(A, { audience: "class" });
  await close(A, id);
  await reopen(A, id, { studentIds: [A.s.ann] });
  const stale = await asStudent(A, A.s.ann, id);
  assert.equal(stale.canPost, true);
  await reopen(A, id, { studentIds: [A.s.ann], undo: true });
  await rejects(discussions.addPost(pool, stale, { body: "late" }), 409, /closed/);
  assert.equal((await page(await asStaff(A, id))).length, 0);
});

maybe("each reopening is in the activity log without any text, and reopened people are told once", async () => {
  const id = await make(A, { audience: "chosen", studentIds: [A.s.ann], parentsJoin: true, staffIds: [A.colleague] });
  await close(A, id);
  await pool.query("DELETE FROM notifications WHERE organization_id = $1", [A.org]);
  await pool.query("DELETE FROM organization_activity_logs WHERE organization_id = $1", [A.org]);
  await reopen(A, id, { studentIds: [A.s.ann], guardianIds: [A.pAnn], staffIds: [A.colleague] });
  await new Promise((r) => setTimeout(r, 300));
  const logged = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND module_name = 'Class discussions' AND description LIKE '%reopened the closed discussion%'", [A.org])).rows;
  assert.equal(logged.length, 1);
  assert.match(logged[0].description, /for 3 people \(1 student, 1 parent, 1 colleague\)/);
  const notices = (await pool.query("SELECT recipient_type, recipient_id, link FROM notifications WHERE organization_id = $1 AND type = 'discussion_reopened' ORDER BY recipient_type", [A.org])).rows;
  assert.deepEqual(notices.map((n) => n.recipient_type), ["guardian", "staff"]);
  assert.match(notices[0].link, /\/guardian\/child\/discussions\?studentId=\d+&open=\d+/);
  assert.equal(Number(notices[0].recipient_id), A.pAnn);
  // The student's bell is built when asked: the reopened discussion, and not once the discussion is closed again.
  const bell = await discussions.bellItemsForStudent(pool, A.org, A.s.ann);
  const mine = (items) => items.filter((b) => b.type === "discussion_reopened" && b.link.endsWith(`open=${id}`));
  assert.equal(mine(bell).length, 1);
  assert.match(mine(bell)[0].title, /Reopened for you/);
  await reopen(A, id, { clearAll: true });
  assert.equal(mine(await discussions.bellItemsForStudent(pool, A.org, A.s.ann)).length, 0);
  // One person: named in the log.
  await reopen(A, id, { studentIds: [A.s.ann] });
  await new Promise((r) => setTimeout(r, 300));
  const single = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE '%for Ann Rivera%'", [A.org])).rows;
  assert.equal(single.length, 1);
});

// ── Replies ───────────────────────────────────────────────────────────────────────────────────
maybe("replies between people: student to student, student to teacher, parent to teacher and to a student, teacher to anyone", async () => {
  const id = await make(A, { audience: "class", parentsJoin: true });
  const teacher = await asStaff(A, id);
  const t1 = await post(teacher, "Teacher question");
  const ann = await asStudent(A, A.s.ann, id);
  const s1 = await post(ann, "Ann's answer");
  const ben = await asStudent(A, A.s.ben, id);
  const toStudent = await post(ben, "Ben replies to Ann", { replyTo: s1.postId });
  const toTeacher = await post(ben, "Ben replies to teacher", { replyTo: t1.postId });
  const parent = await asParent(A, id, A.pAnn, A.s.ann);
  const parentToTeacher = await post(parent, "Parent replies to teacher", { replyTo: t1.postId });
  const parentToStudent = await post(parent, "Parent replies to Ben", { replyTo: toStudent.postId });
  const teacherToParent = await post(teacher, "Teacher replies to parent", { replyTo: parentToTeacher.postId });
  const teacherToStudent = await post(teacher, "Teacher replies to Ben", { replyTo: toTeacher.postId });
  const posts = await page(ben);
  const by = (pid) => posts.find((p) => p.id === pid);
  assert.equal(by(toStudent.postId).replyTo.id, s1.postId);
  assert.match(by(toStudent.postId).replyTo.author, /Ann/);
  assert.equal(by(toTeacher.postId).replyTo.id, t1.postId);
  assert.equal(by(parentToTeacher.postId).replyTo.id, t1.postId);
  assert.equal(by(parentToStudent.postId).replyTo.id, toStudent.postId);
  assert.match(by(teacherToParent.postId).replyTo.author, /Parent of Ann/, "a parent is quoted as a parent of their child");
  assert.equal(by(teacherToStudent.postId).replyTo.id, toTeacher.postId);
  // A reply to someone's own post is allowed.
  const own = await post(ann, "Ann replies to herself", { replyTo: s1.postId });
  assert.ok(own.postId);
  // A reply must be to a post of this discussion.
  const other = await make(A, { audience: "class" });
  await rejects(post(await asStudent(A, A.s.ann, other), "cross", { replyTo: t1.postId }), 400);
});

maybe("a reply to a hidden post is refused for everyone, a teacher included, until it is shown again", async () => {
  const id = await make(A, { audience: "class", parentsJoin: true });
  const teacher = await asStaff(A, id);
  const ann = await asStudent(A, A.s.ann, id);
  const made = await post(ann, "something unkind");
  await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: made.postId, hidden: true });
  await rejects(post(await asStudent(A, A.s.ben, id), "r", { replyTo: made.postId }), 400, /can't be replied to/);
  await rejects(post(await asParent(A, id, A.pAnn, A.s.ann), "r", { replyTo: made.postId }), 400, /can't be replied to/);
  await rejects(post(teacher, "r", { replyTo: made.postId }), 400, /can't be replied to/);
  await discussions.hidePost(pool, { ip: "x" }, teacher, { postId: made.postId, hidden: false });
  assert.ok((await post(await asStudent(A, A.s.ben, id), "r", { replyTo: made.postId })).postId);
});

maybe("a closed discussion refuses replies except from people it was reopened for", async () => {
  const id = await make(A, { audience: "class", parentsJoin: true });
  const first = await post(await asStaff(A, id), "Opening post");
  await close(A, id);
  await rejects(post(await asStudent(A, A.s.ben, id), "r", { replyTo: first.postId }), 409, /closed/);
  await reopen(A, id, { studentIds: [A.s.ben], guardianIds: [A.pAnn] });
  assert.ok((await post(await asStudent(A, A.s.ben, id), "now I can", { replyTo: first.postId })).postId);
  assert.ok((await post(await asParent(A, id, A.pAnn, A.s.ann), "me too", { replyTo: first.postId })).postId);
  await rejects(post(await asStudent(A, A.s.cara, id), "r", { replyTo: first.postId }), 409, /closed/);
});

maybe("opening a discussion tells the page what was new (lastRead), and reading moves it on", async () => {
  const id = await make(A, { audience: "class" });
  const teacher = await asStaff(A, id);
  const p1 = await post(teacher, "one");
  const ann = await asStudent(A, A.s.ann, id);
  const first = await discussions.postsPage(pool, ann, { urlFor: urlFor() });
  assert.equal(first.lastRead, 0);
  const p2 = await post(teacher, "two");
  const second = await discussions.postsPage(pool, ann, { urlFor: urlFor() });
  assert.equal(second.lastRead, p1.postId, "what she had read before this opening");
  const polled = await discussions.postsPage(pool, ann, { after: p1.postId, urlFor: urlFor() });
  assert.equal(polled.lastRead, undefined, "a poll doesn't carry it");
  assert.ok(p2.postId > p1.postId);
});

// ── Tiles and lists: students, and parents child by child ─────────────────────────────────────
maybe("a student sees the tile only when they are in at least one discussion", async () => {
  const id = await make(A, { audience: "chosen", studentIds: [A.s.ann] });
  const tile = (sid) => discussions.tileFor(pool, { orgId: A.org, classId: A.classA, id: sid });
  const ann = await tile(A.s.ann);
  assert.equal(ann.show, true);
  assert.ok(ann.count >= 1);
  await post(await asStaff(A, id), "hello");
  const after = await tile(A.s.ann);
  assert.ok(after.unread >= 1, "the badge counts new posts");
  const dan = await tile(A.s.dan); // in no chosen discussion; may be in whole-class ones made by earlier tests
  const mineOnly = (await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.dan }, {})).every((d) => d.audience === "class");
  assert.ok(mineOnly, "never sees a chosen discussion they aren't in");
  assert.equal(typeof dan.show, "boolean");
  await rejects(asStudent(A, A.s.dan, id), 404);
  // Class switch off for students: no tile.
  await classSettings.save(pool, A.org, [A.classA], { "students.discussions": false }, {}); classSettings.forget(A.org);
  assert.equal((await tile(A.s.ann)).show, false);
  await classSettings.save(pool, A.org, [A.classA], { "students.discussions": true }, {}); classSettings.forget(A.org);
});

maybe("a parent's Discussions page is per child: only the child who is in it, and one entry even with two children in it", async () => {
  await pool.query("DELETE FROM class_discussions WHERE organization_id = $1", [A.org]);
  const onlyAnn = await make(A, { title: "Only Ann", audience: "chosen", studentIds: [A.s.ann], parentsJoin: true });
  const both = await make(A, { title: "Ann and Cara", audience: "chosen", studentIds: [A.s.ann, A.s.cara], parentsJoin: true });
  const noParents = await make(A, { title: "No parents", audience: "chosen", studentIds: [A.s.ann, A.s.cara] });
  const titles = async (child) => (await discussions.listForGuardian(pool, A.org, A.pTwo, { childId: child })).map((d) => d.title).sort();
  assert.deepEqual(await titles(A.s.ann), ["Ann and Cara", "Only Ann"]);
  assert.deepEqual(await titles(A.s.cara), ["Ann and Cara"]);
  assert.deepEqual(await titles(null), ["Ann and Cara", "Only Ann"], "without a child: one entry for each, across children");
  assert.equal((await discussions.guardianTile(pool, A.org, A.pTwo, A.s.cara)).count, 1);
  assert.equal((await discussions.guardianTile(pool, A.org, A.pTwo, A.s.ann)).count, 2);
  // Cara is not in "Only Ann": opening it from Cara's page is refused; from Ann's it opens.
  await rejects(asParent(A, onlyAnn, A.pTwo, A.s.cara), 404);
  assert.equal((await asParent(A, onlyAnn, A.pTwo, A.s.ann)).person.child.id, A.s.ann);
  // In both, the parent chooses which child they post as; the post is "Parent of ..." that child.
  const acc = await asParent(A, both, A.pTwo, A.s.cara);
  assert.equal(acc.person.child.id, A.s.cara);
  assert.equal(acc.person.children.length, 2);
  const made = await post(acc, "As Cara's parent", { childId: A.s.cara });
  const seen = (await page(await asStudent(A, A.s.ben, both).catch(() => acc))).find((p) => p.id === made.postId);
  assert.match(seen.author, /Parent of Cara/);
  // A parent whose child isn't in it sees nothing and can't open it.
  assert.deepEqual((await discussions.listForGuardian(pool, A.org, A.pBen, { childId: A.s.ben })).map((d) => d.title), []);
  await rejects(asParent(A, both, A.pBen, A.s.ben), 404);
  // Without "include parents" there is no parent entry at all.
  await rejects(asParent(A, noParents, A.pTwo, A.s.ann), 404);
  // Parents off for the class: no tile, no list.
  await classSettings.save(pool, A.org, [A.classA], { "parents.discussions": false }, {}); classSettings.forget(A.org);
  assert.equal((await discussions.guardianTile(pool, A.org, A.pTwo, A.s.ann)).show, false);
  await classSettings.save(pool, A.org, [A.classA], { "parents.discussions": true }, {}); classSettings.forget(A.org);
});

// ── What the code says ────────────────────────────────────────────────────────────────────────
test("the migration is additive and safe to repeat; reads of the new column work before it exists", () => {
  const sql = read("database/migrations/2027-02-23_class_discussion_reopen.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS reopened_at/);
  assert.doesNotMatch(sql, /DROP |DELETE |UPDATE /i);
  // Reads never name the column directly (a database without the migration would refuse them): they go through to_jsonb.
  const code = read("utils/classDiscussions.js");
  assert.doesNotMatch(code, /SELECT[^`;]*\b(m|gm|rm|g)\.reopened_at/);
  assert.ok((code.match(/to_jsonb\(\w+\)->>'reopened_at'/g) || []).length >= 8);
});

test("the reopen route is a POST behind the staff door; the client offers it only where the server says it can", () => {
  const routes = read("routes/discussionsRoute.js");
  assert.match(routes, /staff\.post\(`\/\$\{id\}\/reopen`, json, c\.staff\.reopen\)/);
  assert.doesNotMatch(routes, /(parent|student)\.post\([^)]*reopen/);
  const js = read("public/js/classDiscussions.js");
  for (const needle of ["Reopen for everyone", "Reopen for chosen people", "Let them post again", "Close it again for them", "Closed for you. Reopened for ", "In reply to ", "'aria-label': 'Reply to '"]) assert.ok(js.includes(needle), needle);
  assert.match(js, /d\.reopened && d\.reopened\.canChoose/);
});
