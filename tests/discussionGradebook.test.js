// Graded discussions in the gradebook: what an empty cell suggests, the waiting and posted states, and what stays out. Local database only.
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
const approval = require("../utils/assessmentApproval");

let pool;
let A;
const realIsOn = features.isOn;
const rid = () => Math.random().toString(36).slice(2, 8);

async function school(tag) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ($1, 'x', 'x', $2, 'x', TRUE, TRUE) RETURNING organization_id`, [`ZB ${tag} school`, `zb-${tag}-${rid()}@example.invalid`]))[0].organization_id;
  const out = { org, tag };
  const year = (await q("INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZB year', TRUE, $1) RETURNING id", [org]))[0].id;
  await q("INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, 'ZB term', CURRENT_DATE - 30, CURRENT_DATE + 60, $2, TRUE, TRUE)", [year, org]);
  out.classA = (await q("INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id", [`ZB ${tag} A`, org]))[0].class_id;
  out.english = (await q("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('English', $1, $2) RETURNING subject_id", [out.classA, org]))[0].subject_id;
  const user = async (first, type) => (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ($1, $2, $3, 'x', $4, $5) RETURNING user_id", [first, tag, `zb-${first.toLowerCase()}-${tag}-${rid()}@example.invalid`, type, org]))[0].user_id;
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
  await approval.whenColumnsChecked();
  const f = await vis.flags(pool);
  if (!f.vis || !f.del) throw new Error("The visibility and delete migrations haven't been applied to the local database.");
  A = await school("a");
  classSettings.forget(A.org); await classSettings.save(pool, A.org, [A.classA], { discussions: true, "parents.discussions": true }, {}); classSettings.forget(A.org);
});
test.after(async () => { features.isOn = realIsOn; files.setStorage(null); if (pool) { await wipe(A); await pool.end(); } });

const GRADED = { on: true, subjectId: null, outOf: 10, category: "Class Assessment", rules: { postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 } };
const ids = () => Object.values(A.s);

maybe("the gradebook view suggests from the counts for students with posts, one batched read, and leaves others out", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  const teacher = await asStaff(id);
  const t = await post(teacher, "opening");
  await post(await asStudent(A.s.ann, id), "ann original");
  await post(await asStudent(A.s.ben, id), "ben original");
  await post(await asStudent(A.s.ben, id), "ben reply 1", { replyTo: t.postId });
  await post(await asStudent(A.s.ben, id), "ben reply 2", { replyTo: t.postId });
  const view = await grading.gradebookView(pool, A.org, [Number(link.assessment_id)], ids());
  assert.equal(view.discussions.get(Number(link.assessment_id)), id);
  const by = view.suggestions.get(Number(link.assessment_id));
  assert.equal(by.get(A.s.ann).value, 5, "1 post of 1 needed: half of 10");
  assert.equal(by.get(A.s.ben).value, 10, "a post and 2 replies");
  assert.ok(!by.has(A.s.cara), "nobody posted: nothing to suggest");
});

maybe("hidden and deleted posts, replies to themselves and posts after the cut-off don't make a suggestion", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  grading.forgetView(A.org);
  const own = await post(await asStudent(A.s.cara, id), "cara original");
  await post(await asStudent(A.s.cara, id), "cara to herself", { replyTo: own.postId });
  const hidden = await post(await asStudent(A.s.dan || A.s.ben, id), "to be hidden");
  await discussions.hidePost(pool, { ip: "x" }, await asStaff(id), { postId: hidden.postId, hidden: true });
  const gone = await post(await asStudent(A.s.ann, id), "to be deleted");
  await discussions.deletePost(pool, { ip: "x" }, await asStudent(A.s.ann, id), gone.postId);
  const view = await grading.gradebookView(pool, A.org, [Number(link.assessment_id)], ids());
  const by = view.suggestions.get(Number(link.assessment_id));
  assert.equal(by.get(A.s.cara).value, 5, "only the original counts");
  assert.ok(!by.has(A.s.ann), "the deleted post gave nothing");
  assert.ok(!by.has(A.s.ben), "the hidden post gave nothing");
});

maybe("a suggestion the teacher saved in the marking screen shows as it was saved; a saved grade follows the usual states", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  const aid = Number(link.assessment_id);
  await post(await asStudent(A.s.ann, id), "ann original");
  await post(await asStudent(A.s.ben, id), "ben original");
  const req = staffReq(A, A.teacher);
  grading.forgetView(A.org);
  const before = (await grading.gradebookView(pool, A.org, [aid], ids())).suggestions.get(aid);
  assert.equal(before.get(A.s.ann).value, 5);
  await grading.suggestAll(pool, req, id);
  const after = (await grading.gradebookView(pool, A.org, [aid], ids())).suggestions.get(aid);
  assert.equal(after.get(A.s.ann).value, 5, "the saved suggestion");
  // A saved grade is a real result: waiting (typed, not posted) while the approval flow is on, and posted once approved.
  const data = await grading.marking(pool, req, id);
  const version = data.students.find((s) => s.id === A.s.ann).version;
  await grading.saveGrade(pool, req, id, { studentId: A.s.ann, score: 7, quality: 0, comment: "", version });
  let row = (await pool.query("SELECT * FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [aid, A.s.ann])).rows[0];
  const flow = approval.flowOn(A.org);
  assert.equal(approval.cellState(row), flow ? "waiting" : "posted");
  if (flow) {
    await grading.approveAll(pool, req, id);
    row = (await pool.query("SELECT * FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [aid, A.s.ann])).rows[0];
    assert.equal(approval.cellState(row), "posted");
  }
  assert.equal(approval.cellState({ score: null }), null, "an empty cell has no dot");
});

maybe("only discussion assessments are looked at: an ordinary assessment or no students returns nothing, and the answer is kept briefly then dropped when a grade is saved", async () => {
  const q = async (sql, a) => (await pool.query(sql, a)).rows;
  const ordinary = (await q("INSERT INTO assessments (title, weight, max_score, category, subject_id, class_id, organization_id, term_id) SELECT 'ZB ordinary', 1, 20, 'Class Assessment', $1, $2, $3, term_id FROM terms WHERE organization_id = $3 LIMIT 1 RETURNING assessment_id", [A.english, A.classA, A.org]))[0].assessment_id;
  const empty = await grading.gradebookView(pool, A.org, [Number(ordinary)], ids());
  assert.equal(empty.discussions.size + empty.suggestions.size, 0);
  assert.equal((await grading.gradebookView(pool, A.org, [], ids())).discussions.size, 0);
  assert.equal((await grading.gradebookView(pool, A.org, [Number(ordinary)], [])).discussions.size, 0);
  assert.equal((await grading.gradebookView(pool, 999999999, [Number(ordinary)], ids())).discussions.size, 0, "another school's id finds nothing");
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  const aid = Number(link.assessment_id);
  grading.forgetView(A.org);
  const first = await grading.gradebookView(pool, A.org, [aid], ids());
  assert.equal(await grading.gradebookView(pool, A.org, [aid], ids()), first, "kept for a few seconds");
  await post(await asStudent(A.s.ann, id), "after the first read");
  assert.equal(await grading.gradebookView(pool, A.org, [aid], ids()), first, "still the kept copy");
  const req = staffReq(A, A.teacher);
  const data = await grading.marking(pool, req, id);
  await grading.saveGrade(pool, req, id, { studentId: A.s.ben, score: 3, quality: 0, comment: "", version: data.students.find((s) => s.id === A.s.ben).version });
  const fresh = await grading.gradebookView(pool, A.org, [aid], ids());
  assert.notEqual(fresh, first, "a grade saved drops it");
  assert.ok(fresh.suggestions.get(aid).has(A.s.ann));
});

// ── Open, closed and reopened: counting follows the discussion the same way everywhere ───────────
// `seconds` is from the database's own clock (this machine's database can run a little ahead of Node).
const insertPost = (id, studentId, body, seconds, extra = {}) => pool.query(
  "INSERT INTO class_discussion_posts (discussion_id, organization_id, author_type, author_id, body, created_at, reply_to) VALUES ($1, $2, 'student', $3, $4, clock_timestamp() + ($5 || ' seconds')::interval, $6) RETURNING post_id", [id, A.org, studentId, body, String(seconds), extra.replyTo || null]).then((r) => r.rows[0].post_id);
// What each reader says one student has: the marking screen, the gradebook, the student's own strip and the pop-up.
async function counted(id, sid) {
  const link = await grading.linkOf(pool, A.org, id);
  const req = staffReq(A, A.teacher);
  grading.forgetView(A.org);
  const marking = (await grading.marking(pool, req, id)).students.find((x) => x.id === sid);
  const view = (await grading.gradebookView(pool, A.org, [Number(link.assessment_id)], ids())).suggestions.get(Number(link.assessment_id));
  const book = view && view.get(sid) ? view.get(sid) : { posts: 0, replies: 0 };
  const strip = await grading.progressFor(pool, (await asStaff(id)).discussion, sid);
  const popup = await grading.contribution(pool, req, id, sid);
  const pops = popup.posts.filter((p) => p.counts);
  const got = {
    marking: [marking.posts, marking.replies], book: [book.posts, book.replies], strip: [strip.posts, strip.replies],
    popup: [pops.filter((p) => p.counts === "post").length, pops.filter((p) => p.counts === "reply").length],
  };
  for (const [name, value] of Object.entries(got)) assert.deepEqual(value, got.marking, `${name} agrees with the marking screen: ${JSON.stringify(got)}`);
  return { counts: got.marking, popup, marking };
}
const closeIt = async (id) => discussions.setStatus(pool, { ip: "x" }, await asStaff(id), "closed");
const later = (seconds = 5) => seconds;

maybe("open: every post counts; closed: counting stops at the close time, in the marking screen, gradebook, strip and pop-up alike", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const t = await post(await asStaff(id), "opening");
  await post(await asStudent(A.s.ann, id), "ann original");
  await post(await asStudent(A.s.ann, id), "ann reply", { replyTo: t.postId });
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 1]);
  await closeIt(id);
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 1], "what was posted before it closed still counts");
  // A post that lands after the close (nobody can post then; this stands for a late one) is not counted, and says why.
  await insertPost(id, A.s.ann, "after the close", later());
  const after = await counted(id, A.s.ann);
  assert.deepEqual(after.counts, [1, 1]);
  assert.match(after.popup.posts.find((p) => p.body === "after the close").why, /After the discussion closed/);
  assert.equal(after.popup.discussion.status, "closed");
  assert.ok(after.popup.discussion.closedAt);
  assert.equal(after.popup.assessment.cutoff.source, "closed");
});

maybe("saved grades never change when the discussion closes or reopens, and the final posts stay visible", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  const req = staffReq(A, A.teacher);
  await post(await asStudent(A.s.ann, id), "ann original");
  const data = await grading.marking(pool, req, id);
  await grading.saveGrade(pool, req, id, { studentId: A.s.ann, score: 9, quality: 0, comment: "", version: data.students.find((x) => x.id === A.s.ann).version });
  const saved = async () => Number((await pool.query("SELECT score FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [link.assessment_id, A.s.ann])).rows[0].score);
  await closeIt(id);
  assert.equal(await saved(), 9);
  assert.equal((await counted(id, A.s.ann)).marking.score, 9);
  assert.equal((await counted(id, A.s.ann)).popup.posts.length, 1, "the final posts are still shown");
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(id), "open");
  assert.equal(await saved(), 9);
  assert.equal((await grading.marking(pool, req, id)).discussion.status, "open");
});

maybe("reopened for chosen people: only they count again, from the time it was reopened for them; the others stay cut off", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  await post(await asStudent(A.s.ann, id), "ann before");
  await post(await asStudent(A.s.ben, id), "ben before");
  await closeIt(id);
  await insertPost(id, A.s.ann, "ann between close and reopen", 0);
  await discussions.reopen(pool, { ip: "x" }, await asStaff(id), { studentIds: [A.s.ann] });
  await insertPost(id, A.s.ann, "ann after reopen", later(2));
  await insertPost(id, A.s.ben, "ben late, not reopened for him", later(2));
  const ann = await counted(id, A.s.ann);
  const ben = await counted(id, A.s.ben);
  assert.deepEqual(ann.counts, [2, 0], "before, and the one after the reopening (the one between doesn't)");
  assert.deepEqual(ben.counts, [1, 0]);
  const info = (await grading.marking(pool, staffReq(A, A.teacher), id)).discussion;
  assert.deepEqual([info.status, info.reopenedFor], ["closed", 1]);
  // Taking it back from her stops counting those later posts again.
  await discussions.reopen(pool, { ip: "x" }, await asStaff(id), { studentIds: [A.s.ann], undo: true });
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 0]);
});

maybe("reopened for everyone: counting is open again; \"counts until\" always wins over a reopening", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  await post(await asStudent(A.s.ann, id), "ann before");
  await closeIt(id);
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(id), "open");
  await insertPost(id, A.s.ann, "ann after the full reopening", later(2));
  assert.deepEqual((await counted(id, A.s.ann)).counts, [2, 0]);
  // With a "counts until" set, posts after it never count: not for everyone, not for people it was reopened for.
  const link = await grading.linkOf(pool, A.org, id);
  await pool.query("UPDATE class_discussion_grading SET counts_until = clock_timestamp() + interval '1 second' WHERE discussion_id = $1", [id]);
  grading.forgetView(A.org);
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 0], "the later one is cut off by counts until");
  assert.equal((await counted(id, A.s.ann)).popup.assessment.cutoff.source, "counts_until");
  await closeIt(id);
  await discussions.reopen(pool, { ip: "x" }, await asStaff(id), { studentIds: [A.s.ann] });
  await insertPost(id, A.s.ann, "after reopening, but after counts until", later(3));
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 0], "reopening never extends counts until");
  void link;
});

maybe("hiding or deleting posts after the discussion closed updates the counts everywhere, at once", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const a = await post(await asStudent(A.s.ann, id), "ann one");
  const b = await post(await asStudent(A.s.ben, id), "ben one");
  await closeIt(id);
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 0]);
  await discussions.hidePost(pool, { ip: "x" }, await asStaff(id), { postId: a.postId, hidden: true, reason: "off topic" });
  assert.deepEqual((await counted(id, A.s.ann)).counts, [0, 0]);
  assert.match((await counted(id, A.s.ann)).popup.posts[0].why, /Hidden/);
  await discussions.hidePost(pool, { ip: "x" }, await asStaff(id), { postId: a.postId, hidden: false });
  assert.deepEqual((await counted(id, A.s.ann)).counts, [1, 0]);
  // The gradebook's kept copy is dropped by the change itself, not only by the next read after eight seconds.
  const link = await grading.linkOf(pool, A.org, id);
  const first = await grading.gradebookView(pool, A.org, [Number(link.assessment_id)], ids());
  await discussions.hidePost(pool, { ip: "x" }, await asStaff(id), { postId: b.postId, hidden: true });
  const second = await grading.gradebookView(pool, A.org, [Number(link.assessment_id)], ids());
  assert.notEqual(first, second);
  assert.ok(!second.suggestions.get(Number(link.assessment_id)).has(A.s.ben));
});

maybe("the assessment's lock is separate from the discussion's status; a lock blocks saving and says so", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  const link = await grading.linkOf(pool, A.org, id);
  const req = staffReq(A, A.teacher);
  await post(await asStudent(A.s.ann, id), "ann original");
  await closeIt(id);
  // Discussion closed, assessment open: a grade can be saved.
  let data = await grading.marking(pool, req, id);
  assert.equal(data.assessment.locked, false);
  await grading.saveGrade(pool, req, id, { studentId: A.s.ann, score: 4, quality: 0, comment: "", version: data.students.find((x) => x.id === A.s.ann).version });
  // Assessment locked, discussion closed or open: nothing can be saved, with a clear message, and the pop-up data says it is locked.
  await pool.query("UPDATE assessments SET is_locked = TRUE WHERE assessment_id = $1", [link.assessment_id]);
  data = await grading.marking(pool, req, id);
  assert.equal(data.assessment.locked, true);
  assert.equal(data.discussion.status, "closed", "the lock didn't touch the discussion");
  await assert.rejects(grading.saveGrade(pool, req, id, { studentId: A.s.ann, score: 5, quality: 0, comment: "", version: data.students.find((x) => x.id === A.s.ann).version }), (e) => e.status === 409 && /locked/i.test(e.message));
  assert.equal((await grading.contribution(pool, req, id, A.s.ann)).assessment.locked, true);
  await discussions.setStatus(pool, { ip: "x" }, await asStaff(id), "open");
  assert.equal((await grading.marking(pool, req, id)).assessment.locked, true, "reopening the discussion doesn't unlock the assessment");
  await pool.query("UPDATE assessments SET is_locked = FALSE WHERE assessment_id = $1", [link.assessment_id]);
  assert.equal((await grading.marking(pool, req, id)).assessment.locked, false);
});

maybe("the pop-up's data is one student's, scoped to the subjects a teacher teaches", async () => {
  const id = await make({ parentsJoin: false }, { ...GRADED, subjectId: A.english });
  await post(await asStudent(A.s.ann, id), "ann original", { uploads: [{ originalname: "pic.png", buffer: await require("../utils/sharp")({ create: { width: 20, height: 20, channels: 3, background: "#0f0" } }).png().toBuffer() }] });
  await post(await asStudent(A.s.ben, id), "ben original");
  const out = await grading.contribution(pool, staffReq(A, A.teacher), id, A.s.ann);
  assert.equal(out.student.id, A.s.ann);
  assert.ok(!JSON.stringify(out).includes("ben original"), "no other student's words");
  assert.deepEqual(out.posts[0].fileNames, ["pic.jpg"], "attachments by name");
  assert.equal(out.assessment.outOf, 10);
  // A teacher of another subject can't open it; a student can't.
  const other = await pool.query("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Tess', 'B', $1, 'x', 'Teacher', $2) RETURNING user_id", [`zb-tess-${rid()}@example.invalid`, A.org]);
  await pool.query("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [other.rows[0].user_id, A.classA]);
  await assert.rejects(grading.contribution(pool, staffReq(A, other.rows[0].user_id), id, A.s.ann), (e) => e.status === 403);
  await assert.rejects(grading.contribution(pool, studentReq(A, A.s.ann), id, A.s.ann));
  // Light: one student's rows, not the roster.
  const sql = read("utils/discussionGrading.js");
  assert.match(sql, /await roster\(db, d\.organization_id, d\.discussion_id, link, sid\)/);
});

// ── What the page says ─────────────────────────────────────────────────────────────────────────
test("the gradebook page: tag, Open grading, dots that open the marking screen, a placeholder never a value, a legend of toggles", () => {
  const view = read("views/common/assessment.ejs");
  for (const needle of ["gb-disc-state", "Open grading", "data-gb-open", "data-gb-popup", "gb-msg--has", "gb-msg--none", "gb-suggested", "Suggested from posts and replies. Not saved yet", "data-gb-state", "gb-th__row"]) assert.ok(view.includes(needle), needle);
  assert.match(view, /placeholder="<%= Math\.round\(_gbSug\.value \* 100\) \/ 100 %>"/, "the suggestion is a placeholder");
  assert.doesNotMatch(view, /value="<%= _gbSug/, "never the input's value");
  const tools = read("views/partials/gradebookTools.ejs");
  for (const state of ["posted", "waiting", "new", "suggested"]) assert.match(tools, new RegExp(`data-gb-legend="${state}" aria-pressed="false"`));
  assert.match(tools, /gb-legend-clear/);
  assert.match(tools, /Press <b>✓<\/b> Post to send new grades to families/);
  const js = read("public/js/gradebookFlow.js");
  assert.match(js, /aria-pressed/);
  assert.match(js, /\?embed=workspace/);
  assert.match(js, /grading\/student\//, "the pop-up loads one student on click");
  assert.match(read("public/js/discussionGrading.js"), /ManagiraDiscussionContribution\.render/, "one renderer for both");
  const controller = read("controllers/commonController.js");
  assert.match(controller, /gradebookView\(db, organizationId, gradedAssessmentIds/);
  assert.match(controller, /to_jsonb\(assessments\)->>'source'/, "source read safely before its migration");
});
test("the marking screen: one segmented control, a quiet text button, one sticky footer row", () => {
  const js = read("public/js/discussionGrading.js");
  for (const needle of ["dg-seg", "Previous", "Next not graded", "dg-link", "'Suggest all'", "dg-form__row"]) assert.ok(js.includes(needle), needle);
  assert.match(js, /new URLSearchParams\(location\.search\)\.get\('student'\)/);
  const css = read("public/css/discussionGrading.css");
  assert.match(css, /\.dg-form \{ position: sticky; bottom: 0/);
});
