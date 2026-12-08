// Class discussions: who sees what (students_see, parents_see, posts to one student), deleting one's own post.
// Migrations 2027-02-25_class_discussion_visibility.sql and 2027-02-26_class_discussion_delete.sql. Local database only; throwaway schools.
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
const vis = require("../utils/discussionVisibility");
const files = require("../utils/discussionFiles");

let pool;
let A;
const realIsOn = features.isOn;
const rid = () => Math.random().toString(36).slice(2, 8);

async function school(tag) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ($1, 'x', 'x', $2, 'x', TRUE, TRUE) RETURNING organization_id`, [`ZV ${tag} school`, `zv-${tag}-${rid()}@example.invalid`]))[0].organization_id;
  const out = { org, tag };
  const year = (await q("INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZV year', TRUE, $1) RETURNING id", [org]))[0].id;
  await q("INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, 'ZV term', CURRENT_DATE - 30, CURRENT_DATE + 60, $2, TRUE, TRUE)", [year, org]);
  out.classA = (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [`ZV ${tag} A`, org]))[0].class_id;
  out.english = (await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('English', $1, $2) RETURNING subject_id", [out.classA, org]))[0].subject_id;
  const user = async (first, type) => (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ($1, $2, $3, 'x', $4, $5) RETURNING user_id", [first, tag, `zv-${first.toLowerCase()}-${tag}-${rid()}@example.invalid`, type, org]))[0].user_id;
  out.teacher = await user("Tina", "Teacher");
  out.manager = await user("Mona", "Manager");
  await q("UPDATE organizations SET email = (SELECT email FROM users WHERE user_id = $2) WHERE organization_id = $1", [org, out.manager]);
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [out.teacher, out.classA]);
  await q("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [out.teacher, out.english]);
  const student = async (first, last) => (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ($1, $2, $3, $4) RETURNING student_id", [first, last, out.classA, org]))[0].student_id;
  out.s = { ann: await student("Ann", "Rivera"), ben: await student("Ben", "Rivera"), cara: await student("Cara", "Kim") };
  const parent = async (first, kids) => { const id = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, $2, 'Parent') RETURNING guardian_id", [org, first]))[0].guardian_id; for (const k of kids) await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, k]); return id; };
  out.pAnn = await parent("Pat", [out.s.ann]);
  out.pBen = await parent("Pam", [out.s.ben]);
  return out;
}
async function wipe(s) {
  if (!s) return;
  const run = (sql) => pool.query(sql, [s.org]).catch(() => {});
  for (const t of ["class_discussion_grades", "class_discussion_grading", "class_discussion_reports", "class_discussion_attachments", "class_discussion_uploads", "class_discussion_reads", "class_discussion_posts", "class_discussion_members", "class_discussions", "category_scores", "assessment_results", "assessments", "notifications", "organization_activity_logs", "class_settings"]) await run(`DELETE FROM ${t} WHERE organization_id = $1`);
  await run("DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1)");
  await run("DELETE FROM guardian_profiles WHERE organization_id = $1");
  await run("DELETE FROM user_subjects WHERE user_id IN (SELECT user_id FROM users WHERE organization_id = $1)");
  await run("DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)");
  for (const t of ["students", "users", "subjects", "classes", "terms", "school_years", "organizations"]) await run(`DELETE FROM ${t} WHERE ${t === "organizations" ? "organization_id" : "organization_id"} = $1`);
}

const staffReq = (s, userId, role = "Teacher") => ({ ip: "127.0.0.1", session: { organizationId: s.org, userId, user: { user_id: userId }, userRole: role, accountType: role, organizationName: `ZV ${s.tag} school` } });
const studentReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, studentId: id, userRole: "Student" } });
const guardianReq = (s, id) => ({ ip: "127.0.0.1", session: { organizationId: s.org, guardianId: id, userRole: "Guardian" } });
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof discussions.DiscussionError, `a DiscussionError, got ${error && error.stack}`); if (status) assert.equal(error.status, status); if (pattern) assert.match(error.message, pattern); return true; });
};
const asStudent = (id, d) => discussions.accessFor(pool, studentReq(A, id), d, "student");
const asStaff = (d, userId = A.teacher, role = "Teacher") => discussions.accessFor(pool, staffReq(A, userId, role), d, "staff");
const asParent = (d, parentId, child) => discussions.accessFor(pool, guardianReq(A, parentId), d, "parent", { studentId: child });
const post = async (access, text, extra = {}) => {
  await pool.query("UPDATE class_discussion_posts SET created_at = created_at - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [access.discussion.organization_id]);
  return discussions.addPost(pool, access, { body: text, ...extra });
};
const urlFor = () => (a, thumb) => `/f/${a.attachment_id}${thumb ? "?t" : ""}`;
const bodies = async (access, opts = {}) => (await discussions.postsPage(pool, access, { urlFor: urlFor(), markRead: false, ...opts })).posts.filter((p) => !p.deleted || access.role === "moderator").map((p) => p.body || (p.hidden ? "[hidden]" : ""));
async function make(input = {}, grade = null) {
  const req = staffReq(A, A.teacher);
  const access = await discussions.classAccess(pool, req, A.classA);
  return (await discussions.create(pool, req, access, { title: "Visibility " + rid(), audience: "class", parentsJoin: true, ...input, grading: grade || undefined })).id;
}
const setSee = async (id, input) => discussions.updateOptions(pool, { ip: "x" }, await asStaff(id), input);
const png = async () => require("../utils/sharp")({ create: { width: 40, height: 30, channels: 3, background: "#00f" } }).png().toBuffer();

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 8 });
  features.isOn = (key, opts) => (["class_discussions", "class_settings", "discussion_grading"].includes(key) ? true : realIsOn(key, opts));
  const stored = new Map();
  files.setStorage({ async put(key, buffer, type) { stored.set(key, type); }, async remove(key) { stored.delete(key); }, async open(res, key) { res.opened = key; } });
  const f = await vis.flags(pool);
  if (!f.vis || !f.del) throw new Error("The visibility and delete migrations haven't been applied to the local database.");
  A = await school("a");
  classSettings.forget(A.org); await classSettings.save(pool, A.org, [A.classA], { discussions: true, "parents.discussions": true }, {}); classSettings.forget(A.org);
});
test.after(async () => { features.isOn = realIsOn; files.setStorage(null); if (pool) { await wipe(A); await pool.end(); } });

// ── Students: each mode ───────────────────────────────────────────────────────────────────────
maybe("always (the default): everyone sees every post, as before", async () => {
  const id = await make({ parentsJoin: false });
  const t = await post(await asStaff(id), "teacher to all");
  await post(await asStudent(A.s.ann, id), "ann says");
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all", "ann says"]);
  assert.equal((await discussions.detail(pool, await asStudent(A.s.ben, id))).view.others, true);
  assert.ok(t.postId);
});

maybe("after_post: a student sees classmates' posts only once they have posted; the teacher's posts to everyone always", async () => {
  const id = await make({ parentsJoin: false, studentsSee: "after_post" });
  await post(await asStaff(id), "teacher to all");
  await post(await asStudent(A.s.ann, id), "ann says");
  const ben = await asStudent(A.s.ben, id);
  assert.deepEqual(await bodies(ben), ["teacher to all"]);
  const info = await discussions.detail(pool, ben);
  assert.equal(info.view.others, false);
  assert.match(info.view.note, /Post first to see your classmates' answers/);
  await post(ben, "ben says");
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all", "ann says", "ben says"]);
  assert.equal((await discussions.detail(pool, await asStudent(A.s.ben, id))).view.others, true);
  // A student whose only post was deleted is back to not seeing others.
  const cara = await asStudent(A.s.cara, id);
  const mine = await post(cara, "cara says");
  assert.equal((await bodies(await asStudent(A.s.cara, id))).length, 4);
  await discussions.deletePost(pool, { ip: "x" }, await asStudent(A.s.cara, id), mine.postId);
  assert.deepEqual(await bodies(await asStudent(A.s.cara, id)), ["teacher to all"]);
});

maybe("from_date: hidden before the time, shown from it; never: only their own posts and the teacher's", async () => {
  const later = new Date(Date.now() + 3600e3).toISOString();
  const id = await make({ parentsJoin: false, studentsSee: "from_date", studentsSeeFrom: later });
  await post(await asStaff(id), "teacher to all");
  await post(await asStudent(A.s.ann, id), "ann says");
  const ben = await asStudent(A.s.ben, id);
  assert.deepEqual(await bodies(ben), ["teacher to all"]);
  assert.equal((await discussions.detail(pool, ben)).view.mode, "from_date");
  assert.ok((await discussions.detail(pool, ben)).view.from);
  await setSee(id, { studentsSee: "from_date", studentsSeeFrom: new Date(Date.now() - 1000).toISOString() });
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all", "ann says"]);
  await setSee(id, { studentsSee: "never" });
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all"]);
  await post(await asStudent(A.s.ben, id), "ben says");
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all", "ben says"], "their own posts always show");
  assert.deepEqual(await bodies(await asStudent(A.s.ann, id)), ["teacher to all", "ann says"]);
  await rejects(setSee(id, { studentsSee: "from_date" }), 400, /date and time/);
  await rejects(setSee(id, { studentsSee: "sometimes" }), 400);
});

maybe("after_grade: classmates' posts show once the student's grade is posted (graded discussions only)", async () => {
  await rejects(make({ studentsSee: "after_grade" }), 400, /graded discussion/);
  const id = await make({ parentsJoin: false, studentsSee: "after_grade" }, { on: true, subjectId: A.english, outOf: 10, category: "Class Assessment", rules: { postsNeeded: 1, postsShare: 50, repliesNeeded: 1, repliesShare: 50, qualityShare: 0 } });
  await post(await asStaff(id), "teacher to all");
  await post(await asStudent(A.s.ann, id), "ann says");
  const ben = await asStudent(A.s.ben, id);
  assert.deepEqual(await bodies(ben), ["teacher to all"]);
  assert.match((await discussions.detail(pool, ben)).view.note, /hidden until grades are posted/);
  const link = await grading.linkOf(pool, A.org, id);
  await pool.query("INSERT INTO assessment_results (assessment_id, student_id, organization_id, score) VALUES ($1, $2, $3, 7)", [link.assessment_id, A.s.ben, A.org]);
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["teacher to all", "ann says"]);
  assert.deepEqual(await bodies(await asStudent(A.s.cara, id)), ["teacher to all"], "another student's grade is theirs alone");
  // Counting for grading is unaffected by what is shown.
  const roster = new Map((await grading.roster(pool, A.org, id, link)).map((r) => [r.id, r]));
  assert.equal(roster.get(A.s.ann).posts, 1);
});

// ── Teacher posts to one student ──────────────────────────────────────────────────────────────
maybe("a teacher's post to one student shows to that student, their parents and staff only", async () => {
  const id = await make({ parentsJoin: true });
  const teacher = await asStaff(id);
  await post(teacher, "to everyone");
  await post(teacher, "just for Ann", { audienceStudentId: A.s.ann });
  assert.deepEqual(await bodies(await asStudent(A.s.ann, id)), ["to everyone", "just for Ann"]);
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), ["to everyone"]);
  assert.deepEqual(await bodies(await asParent(id, A.pAnn, A.s.ann)), ["to everyone", "just for Ann"]);
  assert.deepEqual(await bodies(await asParent(id, A.pBen, A.s.ben)), ["to everyone"]);
  const staffView = (await discussions.postsPage(pool, teacher, { urlFor: urlFor(), markRead: false })).posts;
  assert.equal(staffView.find((p) => p.body === "just for Ann").audience.name, "Ann Rivera");
  const annView = (await discussions.postsPage(pool, await asStudent(A.s.ann, id), { urlFor: urlFor(), markRead: false })).posts;
  assert.equal(annView.find((p) => p.body === "just for Ann").audience.name, "you");
  // Only a teacher can address a post; a student in the discussion is required; the same for a student outside it.
  await rejects(post(await asStudent(A.s.ann, id), "x", { audienceStudentId: A.s.ben }), 403);
  await rejects(post(teacher, "x", { audienceStudentId: 99999999 }), 400);
  // Counts and the list follow the viewer.
  const benList = (await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.ben }, {})).find((d) => d.id === id);
  const annList = (await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.ann }, {})).find((d) => d.id === id);
  assert.deepEqual([benList.postCount, annList.postCount], [1, 2]);
  assert.deepEqual([benList.unread, annList.unread], [1, 2], "the badge counts only what each may see");
});

// ── Parents ───────────────────────────────────────────────────────────────────────────────────
maybe("parents see: all posts their child may see, or only their own child's and the teacher's", async () => {
  const id = await make({ parentsJoin: true, parentsSee: "own_child" });
  const teacher = await asStaff(id);
  await post(teacher, "to everyone");
  await post(await asStudent(A.s.ann, id), "ann says");
  await post(await asStudent(A.s.ben, id), "ben says");
  await post(await asParent(id, A.pAnn, A.s.ann), "ann's parent says");
  await post(await asParent(id, A.pBen, A.s.ben), "ben's parent says");
  assert.deepEqual(await bodies(await asParent(id, A.pAnn, A.s.ann)), ["to everyone", "ann says", "ann's parent says"]);
  assert.deepEqual(await bodies(await asParent(id, A.pBen, A.s.ben)), ["to everyone", "ben says", "ben's parent says"]);
  assert.equal((await discussions.detail(pool, await asParent(id, A.pAnn, A.s.ann))).view.parentsSee, "own_child");
  // The list and tile count only what that parent sees.
  const row = (await discussions.listForGuardian(pool, A.org, A.pAnn, { childId: A.s.ann })).find((d) => d.id === id);
  assert.equal(row.postCount, 3);
  await setSee(id, { parentsSee: "all" });
  assert.equal((await bodies(await asParent(id, A.pAnn, A.s.ann))).length, 5);
  // Parents inherit the student's restriction: with "after they post first", nothing of others until their child has posted.
  const second = await make({ parentsJoin: true, studentsSee: "after_post" });
  await post(await asStudent(A.s.ann, second), "ann says");
  assert.deepEqual(await bodies(await asParent(second, A.pBen, A.s.ben)), []);
  await post(await asStudent(A.s.ben, second), "ben says");
  assert.deepEqual(await bodies(await asParent(second, A.pBen, A.s.ben)), ["ann says", "ben says"]);
});

// ── Leaks: polling, paging, quotes, files, reports, replies, counts ────────────────────────────
maybe("nothing leaks: poll, earlier pages, quotes, files, reports and replies follow the same rule", async () => {
  const id = await make({ parentsJoin: false, studentsSee: "after_post" });
  const ann = await post(await asStudent(A.s.ann, id), "ann's answer", { uploads: [{ originalname: "pic.png", buffer: await png() }] });
  const ben = await asStudent(A.s.ben, id);
  // Poll: nothing of Ann's, though her post is newer than "after 0".
  const polled = await discussions.postsPage(pool, ben, { after: 0, since: Date.now() - 60000, urlFor: urlFor() });
  assert.deepEqual(polled.posts, []);
  assert.equal(polled.view.others, false);
  // Earlier pages.
  assert.deepEqual((await discussions.postsPage(pool, ben, { before: ann.postId + 1000, urlFor: urlFor(), markRead: false })).posts, []);
  // A file of a post not shown to them is not found; staff open it.
  const attachment = (await pool.query("SELECT attachment_id FROM class_discussion_attachments WHERE post_id = $1", [ann.postId])).rows[0].attachment_id;
  await rejects(discussions.attachmentFor(pool, ben, attachment), 404);
  assert.ok(await discussions.attachmentFor(pool, await asStaff(id), attachment));
  assert.ok(await discussions.attachmentFor(pool, await asStudent(A.s.ann, id), attachment), "the author opens their own file");
  // A reply to a post they can't see is refused; they can't report it either.
  await rejects(post(ben, "replying", { replyTo: ann.postId }), 400, /can't be replied to/);
  await rejects(discussions.reportPost(pool, { ip: "x" }, ben, { postId: ann.postId }), 404);
  // A reply (from the teacher) to Ann's post shows Ben a restricted quote, not her words, until he posts.
  const teacher = await asStaff(id);
  const reply = await post(teacher, "good point, Ann", { replyTo: ann.postId });
  const seen = (await discussions.postsPage(pool, ben, { urlFor: urlFor(), markRead: false })).posts.find((p) => p.id === reply.postId);
  assert.equal(seen.replyTo.restricted, "Hidden until you post");
  assert.equal(seen.replyTo.text, "");
  assert.ok(!JSON.stringify(seen).includes("ann's answer"));
  await post(ben, "ben's answer");
  const after = (await discussions.postsPage(pool, await asStudent(A.s.ben, id), { urlFor: urlFor(), markRead: false })).posts.find((p) => p.id === reply.postId);
  assert.match(after.replyTo.text, /ann's answer/);
  // The student bell never carries a post's words.
  const bell = JSON.stringify(await discussions.bellItemsForStudent(pool, A.org, A.s.cara));
  assert.ok(!bell.includes("answer"));
});

maybe("counts, last-post time and badges are per viewer", async () => {
  const id = await make({ parentsJoin: false, studentsSee: "never" });
  await post(await asStudent(A.s.ann, id), "ann");
  await post(await asStudent(A.s.ann, id), "ann again");
  const row = (sid) => discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: sid }, {}).then((l) => l.find((d) => d.id === id));
  const ben = await row(A.s.ben);
  assert.equal(ben.postCount, 0);
  assert.equal(ben.unread, 0);
  assert.equal(ben.lastPostAt.toString(), ben.createdAt.toString(), "the time of a post he can't see isn't shown");
  assert.equal((await row(A.s.ann)).postCount, 2);
  const tile = await discussions.tileFor(pool, { orgId: A.org, classId: A.classA, id: A.s.ben });
  assert.ok(tile.unread >= 0);
  const staffRow = (await discussions.listForStaff(pool, await discussions.classAccess(pool, staffReq(A, A.teacher), A.classA), {})).find((d) => d.id === id);
  assert.equal(staffRow.postCount, 2, "staff count everything");
});

maybe("a teacher's change applies from then on; staff always see everything", async () => {
  const id = await make({ parentsJoin: false });
  await post(await asStudent(A.s.ann, id), "ann");
  assert.equal((await bodies(await asStudent(A.s.ben, id))).length, 1);
  await setSee(id, { studentsSee: "never" });
  assert.equal((await bodies(await asStudent(A.s.ben, id))).length, 0);
  assert.equal((await bodies(await asStaff(id))).length, 1);
  assert.equal((await bodies(await asStaff(id, A.manager, "Manager"))).length, 1);
  await setSee(id, { studentsSee: "always" });
  assert.equal((await bodies(await asStudent(A.s.ben, id))).length, 1);
  await new Promise((r) => setTimeout(r, 250));
  const logged = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE '%who sees what%'", [A.org])).rows;
  assert.ok(logged.length >= 2);
});

// ── Delete one's own post ─────────────────────────────────────────────────────────────────────
maybe("delete own post: only the author, no replies, within two hours; others see nothing, staff see it greyed", async () => {
  const id = await make({ parentsJoin: true });
  const ann = await asStudent(A.s.ann, id);
  const mine = await post(ann, "oops, wrong thread");
  const listed = (await discussions.postsPage(pool, await asStudent(A.s.ann, id), { urlFor: urlFor(), markRead: false })).posts.find((p) => p.id === mine.postId);
  assert.equal(listed.canDelete, true);
  const others = (await discussions.postsPage(pool, await asStudent(A.s.ben, id), { urlFor: urlFor(), markRead: false })).posts.find((p) => p.id === mine.postId);
  assert.ok(!others.canDelete);
  await rejects(discussions.deletePost(pool, { ip: "x" }, await asStudent(A.s.ben, id), mine.postId), 403, /your own/);
  await rejects(discussions.deletePost(pool, { ip: "x" }, await asParent(id, A.pAnn, A.s.ann), mine.postId), 403);
  await discussions.deletePost(pool, { ip: "x" }, ann, mine.postId);
  assert.deepEqual(await bodies(await asStudent(A.s.ben, id)), []);
  const staffPost = (await discussions.postsPage(pool, await asStaff(id), { urlFor: urlFor(), markRead: false })).posts.find((p) => p.id === mine.postId);
  assert.equal(staffPost.deleted, true);
  assert.equal(staffPost.body, "oops, wrong thread", "the original is kept for review");
  await rejects(discussions.deletePost(pool, { ip: "x" }, ann, mine.postId), 404);
  // A poll tells others it is gone (a note without words), and counts leave it out.
  const note = (await discussions.postsPage(pool, await asStudent(A.s.ben, id), { after: mine.postId, since: Date.now() - 60000, urlFor: urlFor() })).posts.find((p) => p.id === mine.postId);
  assert.deepEqual(note, { id: mine.postId, deleted: true });
  const row = (await discussions.listForStudent(pool, { orgId: A.org, classId: A.classA, id: A.s.ben }, {})).find((d) => d.id === id);
  assert.equal(row.postCount, 0);
  // The log says who and where, never what.
  await new Promise((r) => setTimeout(r, 250));
  const logged = (await pool.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND action_type = 'Deleted'", [A.org])).rows;
  assert.ok(logged.length >= 1 && logged.every((l) => !/wrong thread/.test(l.description)));
});

maybe("a post with a reply, or older than two hours, can't be deleted; a reply and a delete at once never both win", async () => {
  const id = await make({ parentsJoin: false });
  const ann = await asStudent(A.s.ann, id);
  const first = await post(ann, "my post");
  await post(await asStudent(A.s.ben, id), "a reply", { replyTo: first.postId });
  await rejects(discussions.deletePost(pool, { ip: "x" }, ann, first.postId), 409, /replied/);
  const old = await post(ann, "old post");
  await pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '3 hours' WHERE post_id = $1", [old.postId]);
  await rejects(discussions.deletePost(pool, { ip: "x" }, ann, old.postId), 409, /2 hours/);
  // The race: ten rounds of a delete and a reply started together; afterwards a deleted post has no reply and a replied post is not deleted.
  for (let i = 0; i < 10; i++) {
    const p = await post(await asStudent(A.s.ann, id), `race ${i}`);
    const results = await Promise.allSettled([
      discussions.deletePost(pool, { ip: "x" }, await asStudent(A.s.ann, id), p.postId),
      post(await asStudent(A.s.ben, id), `racing reply ${i}`, { replyTo: p.postId }),
    ]);
    const row = (await pool.query("SELECT deleted_at FROM class_discussion_posts WHERE post_id = $1", [p.postId])).rows[0];
    const replies = (await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_posts WHERE reply_to = $1 AND deleted_at IS NULL", [p.postId])).rows[0].n;
    assert.ok(!(row.deleted_at && replies > 0), `round ${i}: deleted with a reply (${results.map((r) => r.status).join(",")})`);
    assert.ok(results.some((r) => r.status === "fulfilled"), "one of them wins");
  }
});

maybe("deleted posts don't count for grading, files go with them for everyone but staff, and a teacher can delete their own", async () => {
  const id = await make({ parentsJoin: false }, { on: true, subjectId: A.english, outOf: 10, category: "Class Assessment", rules: { postsNeeded: 1, postsShare: 50, repliesNeeded: 1, repliesShare: 50, qualityShare: 0 } });
  const link = await grading.linkOf(pool, A.org, id);
  const countOf = async () => (await grading.roster(pool, A.org, id, link)).find((r) => r.id === A.s.ann).posts;
  const p = await post(await asStudent(A.s.ann, id), "with a picture", { uploads: [{ originalname: "pic.png", buffer: await png() }] });
  assert.equal(await countOf(), 1);
  const attachment = (await pool.query("SELECT attachment_id FROM class_discussion_attachments WHERE post_id = $1", [p.postId])).rows[0].attachment_id;
  await discussions.deletePost(pool, { ip: "x" }, await asStudent(A.s.ann, id), p.postId);
  assert.equal(await countOf(), 0);
  await rejects(discussions.attachmentFor(pool, await asStudent(A.s.ann, id), attachment), 404);
  await rejects(discussions.attachmentFor(pool, await asStudent(A.s.ben, id), attachment), 404);
  assert.ok(await discussions.attachmentFor(pool, await asStaff(id), attachment), "staff can still open it");
  const contribution = await grading.contribution(pool, staffReq(A, A.teacher), id, A.s.ann);
  assert.equal(contribution.posts[0].counts, null);
  assert.match(contribution.posts[0].why, /Deleted/);
  // A teacher deletes their own post (not someone else's).
  const t = await post(await asStaff(id), "teacher note");
  await discussions.deletePost(pool, { ip: "x" }, await asStaff(id), t.postId);
  await rejects(discussions.deletePost(pool, { ip: "x" }, await asStaff(id), p.postId), 404);
});

// ── What the code says ────────────────────────────────────────────────────────────────────────
test("migrations are additive and the code reads new columns only where it knows they exist", () => {
  for (const name of ["2027-02-24_class_discussion_uploads", "2027-02-25_class_discussion_visibility", "2027-02-26_class_discussion_delete"]) {
    const sql = read(`database/migrations/${name}.sql`);
    assert.doesNotMatch(sql, /DROP TABLE|DROP COLUMN|DELETE FROM|TRUNCATE/i, name);
    assert.match(sql, /IF NOT EXISTS|IF EXISTS/, name);
  }
  const code = read("utils/discussionVisibility.js");
  assert.match(code, /f\.vis/);
  assert.match(code, /f\.del/);
});
test("the routes for uploads and delete sit behind each door", () => {
  const routes = read("routes/discussionsRoute.js");
  for (const door of ["staff", "student", "parent"]) {
    assert.match(routes, new RegExp(`${door}\\.post\\(\`/\\$\\{id\\}/delete\``));
    assert.match(routes, new RegExp(`${door}\\.post\\(\`/\\$\\{id\\}/uploads/start\``));
    assert.match(routes, new RegExp(`${door}\\.post\\(\`/\\$\\{id\\}/uploads/:uploadId\\(\\\\\\\\d\\+\\)/complete\``));
  }
  const js = read("public/js/classDiscussions.js");
  for (const needle of ["Who sees what", "Only after they post first", "Delete post", "uploadIds", "audienceStudentId"]) assert.ok(js.includes(needle), needle);
});
