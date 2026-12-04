"use strict";

// Who sees which post in a class discussion (feature class_discussions). One place builds the SQL, so a list, a page of posts, a
// poll, a count, a quote, a file and a report all apply the same rule, per viewer, on the server.
//
//   Staff (moderators) see every post, deleted ones greyed.
//   A student sees their own posts (and their own parent's), the teacher's posts for everyone or only for them, and other students'
//   and parents' posts according to the discussion's `students_see`: always (today's behaviour, the default), after_post (once they
//   have posted), after_grade (once their grade is posted), from_date (from `students_see_from`) or never.
//   A parent (viewing for one child) sees what that child may see plus their own posts; with `parents_see = 'own_child'` only their
//   child's posts, the child's parents' posts and the teacher's posts for everyone or only for that child.
//   A deleted post (`deleted_at`) is seen by nobody but staff.
// Until the migrations (2027-02-25 visibility, 2027-02-26 delete) have run, the matching part of the rule is simply absent.
const { alreadyThere } = require("./schemaHas");

const MODES = Object.freeze(["always", "after_post", "after_grade", "from_date", "never"]);
const PARENT_MODES = Object.freeze(["all", "own_child"]);

let known = { at: 0, vis: false, del: false };
// What the database has. A "yes" is kept; a "no" is asked again every few seconds (a migration run later is noticed quickly).
async function flags(db) {
  if (known.vis && known.del) return known;
  if (Date.now() - known.at < 5000) return known;
  const [vis, del] = await Promise.all([
    alreadyThere(db, { columns: [["class_discussions", "students_see"], ["class_discussions", "students_see_from"], ["class_discussions", "parents_see"], ["class_discussion_posts", "audience_student_id"]] }),
    alreadyThere(db, { columns: [["class_discussion_posts", "deleted_at"], ["class_discussion_posts", "deleted_by_type"]] }),
  ]);
  known = { at: Date.now(), vis, del };
  return known;
}
const forgetFlags = () => { known = { at: 0, vis: false, del: false }; };

const int = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Not a number.");
  return n;
};

// The viewer of a discussion, from an access object (utils/classDiscussions.js accessFor).
function viewerOf(access) {
  if (access.role === "student") return { role: "student", studentId: int(access.person.id), parentsSee: "all" };
  if (access.role === "parent") return { role: "parent", studentId: int(access.person.child.id), guardianId: int(access.person.id), parentsSee: access.discussion.parents_see === "own_child" ? "own_child" : "all" };
  return { role: "moderator" };
}

// Has this grade been posted for the student? (graded discussions: the assessment's result is saved and not waiting for approval)
const gradePosted = (studentId, discussionRef) => `EXISTS (
    SELECT 1 FROM class_discussion_grading gg JOIN assessment_results ar ON ar.assessment_id = gg.assessment_id AND ar.student_id = ${studentId}
     WHERE gg.discussion_id = ${discussionRef} AND ar.score IS NOT NULL AND (to_jsonb(ar)->>'pending_since') IS NULL)`;
const postedFirst = (studentId, discussionRef, del) => `EXISTS (
    SELECT 1 FROM class_discussion_posts op WHERE op.discussion_id = ${discussionRef} AND op.author_type = 'student' AND op.author_id = ${studentId}${del ? " AND op.deleted_at IS NULL" : ""})`;

// "May this student read other people's posts?" as SQL. `literal` (true/false, worked out once for a single discussion) avoids a
// subquery for every post; without it the answer follows each discussion's own column (`d`), for lists.
function othersSql(f, studentId, { literal = null, d = "d", p = "p" } = {}) {
  if (!f.vis) return "TRUE";
  if (literal !== null) return literal ? "TRUE" : "FALSE";
  return `CASE ${d}.students_see
      WHEN 'never' THEN FALSE
      WHEN 'from_date' THEN (${d}.students_see_from IS NOT NULL AND ${d}.students_see_from <= NOW())
      WHEN 'after_post' THEN ${postedFirst(studentId, `${p}.discussion_id`, f.del)}
      WHEN 'after_grade' THEN ${gradePosted(studentId, `${p}.discussion_id`)}
      ELSE TRUE END`;
}

// The condition on posts `p` for this viewer. `others` is the single-discussion answer when known; `withDeleted` keeps posts the
// author deleted (for the poll's "this one is gone" notes: only posts the viewer could otherwise have seen). In a list,
// `perDiscussion` follows each discussion's own `parents_see` (and `d.students_see`), and the viewer's ids may be SQL expressions.
function postPredicate(f, viewer, { others = null, withDeleted = false, p = "p", d = "d", perDiscussion = false } = {}) {
  if (viewer.role === "moderator") return "TRUE";
  const live = f.del && !withDeleted ? `${p}.deleted_at IS NULL AND ` : "";
  const aud = f.vis ? (id) => `(${p}.audience_student_id IS NULL OR ${p}.audience_student_id = ${id})` : () => "TRUE";
  const staffRule = (id) => `(${p}.author_type IN ('staff', 'school') AND ${aud(id)})`;
  const child = viewer.studentId;
  const everyone = () => {
    const own = viewer.role === "student"
      ? `(${p}.author_type = 'student' AND ${p}.author_id = ${child}) OR (${p}.author_type = 'guardian' AND ${p}.author_child_id = ${child})`
      : `(${p}.author_type = 'student' AND ${p}.author_id = ${child}) OR (${p}.author_type = 'guardian' AND (${p}.author_child_id = ${child} OR ${p}.author_id = ${viewer.guardianId}))`;
    return `(${own} OR ${staffRule(child)} OR (${p}.author_type IN ('student', 'guardian') AND ${othersSql(f, child, { literal: others, d, p })}))`;
  };
  const ownChild = () => `((${p}.author_type = 'student' AND ${p}.author_id = ${child}) OR (${p}.author_type = 'guardian' AND (${p}.author_id = ${viewer.guardianId} OR ${p}.author_child_id = ${child})) OR ${staffRule(child)})`;
  if (viewer.role === "student") return `${live}${everyone()}`;
  if (perDiscussion && f.vis) return `${live}CASE WHEN ${d}.parents_see = 'own_child' THEN ${ownChild()} ELSE ${everyone()} END`;
  return `${live}${viewer.parentsSee === "own_child" ? ownChild() : everyone()}`;
}

// Whether this viewer may read other students' posts right now, and why not (for the banner). One small query when it depends on
// the viewer's own posts or grade.
async function viewState(db, f, access) {
  const d = access.discussion;
  const viewer = viewerOf(access);
  const mode = f.vis && MODES.includes(d.students_see) ? d.students_see : "always";
  const parentsSee = f.vis && d.parents_see === "own_child" ? "own_child" : "all";
  const out = { mode, from: d.students_see_from || null, parentsSee, others: true };
  if (viewer.role === "moderator") return out;
  if (viewer.role === "parent" && parentsSee === "own_child") { out.others = false; return out; }
  if (mode === "always") return out;
  if (mode === "never") { out.others = false; return out; }
  if (mode === "from_date") { out.others = Boolean(d.students_see_from) && new Date(d.students_see_from).getTime() <= Date.now() + 0; return out; }
  const id = viewer.studentId;
  const sql = mode === "after_post" ? postedFirst(id, int(d.discussion_id), f.del) : gradePosted(id, int(d.discussion_id));
  const { rows } = await db.query(`SELECT ${sql} AS yes, (SELECT (extract(epoch FROM now()) * 1000)::bigint) AS now`);
  out.others = Boolean(rows[0].yes);
  return out;
}
// The same, but for "from a date" it asks the database's clock (the one NOW() uses everywhere else).
async function viewStateExact(db, f, access) {
  const state = await viewState(db, f, access);
  if (state.mode === "from_date" && state.from && viewerOf(access).role !== "moderator" && !(viewerOf(access).role === "parent" && state.parentsSee === "own_child")) {
    const { rows } = await db.query("SELECT ($1::timestamptz <= NOW()) AS yes", [state.from]);
    state.others = Boolean(rows[0].yes);
  }
  return state;
}

// The wording a person is given for why other posts aren't shown (also the quote chip's reason).
function reasonText(state, role = "student") {
  if (state.others && state.parentsSee !== "own_child") return "";
  const parent = role === "parent";
  if (state.parentsSee === "own_child") return "You see your child's posts and the teacher's posts to them.";
  if (state.mode === "after_post") return parent ? "Other students' posts show once your child has posted." : "Post first to see your classmates' answers.";
  if (state.mode === "after_grade") return parent ? "Other students' posts are hidden until grades are posted." : "Classmates' posts are hidden until grades are posted.";
  if (state.mode === "from_date") return parent ? "Other students' posts show later." : "Classmates' posts show later.";
  if (state.mode === "never") return parent ? "You see your child's posts and the teacher's." : "You see only your own posts and your teacher's.";
  return "";
}
const quoteReason = (state) => (state.mode === "after_post" ? "Hidden until you post" : state.mode === "after_grade" ? "Hidden until grades are posted" : state.mode === "from_date" ? "Hidden for now" : "Not shown to you");

// A teacher's choices, checked. `grading` says whether the discussion is graded (after_grade needs it).
function cleanChoices(input, { graded = false, parentsOn = true } = {}) {
  const out = {};
  if (input.studentsSee !== undefined) {
    const mode = String(input.studentsSee || "always");
    if (!MODES.includes(mode)) return { error: "Choose when students see other posts." };
    if (mode === "after_grade" && !graded) return { error: "“After their grade is posted” needs a graded discussion." };
    out.studentsSee = mode;
    if (mode === "from_date") {
      const at = new Date(input.studentsSeeFrom);
      if (!input.studentsSeeFrom || Number.isNaN(at.getTime())) return { error: "Choose the date and time other posts show from." };
      out.studentsSeeFrom = at.toISOString();
    } else out.studentsSeeFrom = null;
  }
  if (input.parentsSee !== undefined) {
    const mode = String(input.parentsSee || "all");
    if (!PARENT_MODES.includes(mode)) return { error: "Choose what parents see." };
    out.parentsSee = mode;
  }
  return out;
}

module.exports = { MODES, PARENT_MODES, flags, forgetFlags, viewerOf, postPredicate, othersSql, viewState: viewStateExact, reasonText, quoteReason, cleanChoices, int };
