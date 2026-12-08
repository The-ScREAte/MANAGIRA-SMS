"use strict";

// Graded class discussions (feature discussion_grading): a discussion can be an assessment on the gradebook.
// The teacher chooses a subject, what it is out of and how it is graded (how many posts and replies, and what each is
// worth); the assessment is made through the same rules as Create test (utils/assessmentCreate.js) and linked to the
// discussion (class_discussion_grading, database/migrations/2027-02-22_class_discussion_grading.sql). Each student's
// posts are counted by the server (`roster`: one statement for the whole discussion) and become a suggested score; the
// teacher grades on a marking screen and the grade is saved through the normal assessment_results path, waiting for the
// teacher's tick like every score (utils/assessmentApproval.js). The grade itself is only ever in assessment_results.
//
// Counting: a student's original posts are their visible (not hidden) posts that are not replies; replies are their visible
// posts that answer someone else's post (a reply to their own post counts as neither); posts by parents and staff never count;
// posts after the cut-off don't count; a hidden post counts again once it is shown. Suggested score:
//   outOf * (postsShare% * min(1, posts / postsNeeded) + repliesShare% * min(1, replies / repliesNeeded)) + quality points.
// Nothing here is a Google Classroom assessment (assessments.source = 'discussion'), and nothing sends email.
const features = require("./shards/features");
const { alreadyThere } = require("./schemaHas");
const assessmentCreate = require("./assessmentCreate");
const assessmentApproval = require("./assessmentApproval");
const termTotals = require("./termTotals");
const discussions = require("./classDiscussions");

const FEATURE = "discussion_grading";
const { DiscussionError } = discussions;
const refuse = (status, message, code) => { throw new DiscussionError(status, message, code); };
const DEFAULT_RULES = Object.freeze({ postsNeeded: 1, postsShare: 50, repliesNeeded: 2, repliesShare: 50, qualityShare: 0 });
const DEFAULT_OUT_OF = 10;
const LIMITS = Object.freeze({ NAME: 120, OUT_OF_MAX: 999, POSTS_MAX: 20, REPLIES_MAX: 50, ROSTER: 600, CONTRIBUTION: 200, COMMENT: 500 });

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });
const ready = (db) => alreadyThere(db, {
  tables: ["class_discussions", "class_discussion_grading", "class_discussion_grades"],
  columns: [["assessments", "source"], ["class_discussions", "parents_join"]],
});
const toId = discussions.toId;
const round2 = termTotals.round2;
const num = (v) => (v === null || v === undefined ? null : Number(v));

// ── Rules ─────────────────────────────────────────────────────────────────────────────────────
function whole(value, fallback, min, max, label) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) refuse(400, `${label} must be a whole number from ${min} to ${max}.`);
  return n;
}
// The rules as a teacher typed them, checked: shares are whole percents adding to 100, a share needs a number of posts.
function normalizeRules(input) {
  const raw = input && typeof input === "object" ? input : {};
  const rules = {
    postsNeeded: whole(raw.postsNeeded, DEFAULT_RULES.postsNeeded, 0, LIMITS.POSTS_MAX, "Original posts needed"),
    postsShare: whole(raw.postsShare, DEFAULT_RULES.postsShare, 0, 100, "The share for posts"),
    repliesNeeded: whole(raw.repliesNeeded, DEFAULT_RULES.repliesNeeded, 0, LIMITS.REPLIES_MAX, "Replies needed"),
    repliesShare: whole(raw.repliesShare, DEFAULT_RULES.repliesShare, 0, 100, "The share for replies"),
    qualityShare: whole(raw.qualityShare, DEFAULT_RULES.qualityShare, 0, 100, "The share for quality"),
  };
  if (rules.postsShare + rules.repliesShare + rules.qualityShare !== 100) refuse(400, "The shares for posts, replies and quality must add up to 100%.", "shares");
  if (rules.postsShare > 0 && rules.postsNeeded < 1) refuse(400, "Posts have a share of the grade, so at least 1 post is needed.");
  if (rules.repliesShare > 0 && rules.repliesNeeded < 1) refuse(400, "Replies have a share of the grade, so at least 1 reply is needed.");
  return rules;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
// One line for the set-up dialog and the students' strip: "Needs 1 post and 2 replies. 5 points for posts, 5 for replies."
function summary(rules, outOf) {
  const out = Number(outOf) || 0;
  const needs = [];
  if (rules.postsShare > 0) needs.push(plural(rules.postsNeeded, "post"));
  if (rules.repliesShare > 0) needs.push(plural(rules.repliesNeeded, "reply", "replies"));
  const parts = [[rules.postsShare, "posts"], [rules.repliesShare, "replies"], [rules.qualityShare, "quality (you mark it)"]].filter(([share]) => share > 0)
    .map(([share, label], i) => `${round2((out * share) / 100)} ${i === 0 ? "points " : ""}for ${label}`);
  return `${needs.length ? `Needs ${needs.join(" and ")}. ` : ""}${parts.join(", ")}.`;
}
// The score the counts suggest, to two decimals and never above what it is out of (quality points are the teacher's, up to their share).
function suggested(rules, outOf, counts, quality = 0) {
  const out = Number(outOf) || 0;
  const ratio = (have, need) => (need > 0 ? Math.min(1, Math.max(0, have) / need) : 1);
  const posts = (out * rules.postsShare / 100) * (rules.postsShare > 0 ? ratio(counts.posts, rules.postsNeeded) : 0);
  const replies = (out * rules.repliesShare / 100) * (rules.repliesShare > 0 ? ratio(counts.replies, rules.repliesNeeded) : 0);
  const qualityMax = (out * rules.qualityShare) / 100;
  const q = Math.min(Math.max(Number(quality) || 0, 0), qualityMax);
  return Math.min(out, round2(posts + replies + q));
}

// ── Who may set it up ─────────────────────────────────────────────────────────────────────────
// Needs Manage Assessments, like Create test.
async function mayGrade(db, req) {
  const perms = require("../middleware/permissionMiddleware");
  return perms.userHasPermission(db, perms.sessionActor(req), perms.PERMISSIONS.MANAGE_ASSESSMENTS).catch(() => false);
}
async function currentTerm(db, orgId) {
  const { rows } = await db.query(
    `SELECT t.term_id, t.term_name FROM terms t JOIN school_years sy ON sy.id = t.school_year_id
      WHERE t.organization_id = $1 AND t.current = TRUE AND sy.current = TRUE ORDER BY t.term_id DESC LIMIT 1`, [orgId]);
  return rows[0] || null;
}
// The class's subjects this person may grade (a teacher: their own; others: all of the class's).
async function subjectsFor(db, req, orgId, classId) {
  const { rows } = await db.query("SELECT subject_id, subject_name FROM subjects WHERE organization_id = $1 AND class_id = $2 ORDER BY LOWER(subject_name), subject_id", [orgId, classId]);
  const classScope = require("./classScope");
  const scope = await classScope.teacherScope(db, req);
  if (!scope) return rows.map((r) => ({ id: Number(r.subject_id), name: r.subject_name }));
  const out = [];
  for (const row of rows) if (await classScope.withinScope(db, orgId, scope, { classId: Number(classId), subjectId: Number(row.subject_id) })) out.push({ id: Number(row.subject_id), name: row.subject_name });
  return out;
}

// The link and its assessment for a discussion, or null.
async function linkOf(db, orgId, discussionId) {
  const { rows } = await db.query(
    `SELECT g.*, a.title AS assessment_title, a.max_score, a.category, a.is_locked, COALESCE(a.is_active, TRUE) AS is_active, s.subject_name,
            (SELECT COUNT(*)::int FROM assessment_results ar WHERE ar.assessment_id = g.assessment_id AND ar.score IS NOT NULL) AS scored
       FROM class_discussion_grading g
       JOIN assessments a ON a.assessment_id = g.assessment_id AND a.organization_id = g.organization_id
       LEFT JOIN subjects s ON s.subject_id = g.subject_id
      WHERE g.discussion_id = $1 AND g.organization_id = $2`, [discussionId, orgId]);
  return rows[0] || null;
}
const linkOut = (row) => ({
  assessmentId: Number(row.assessment_id), name: row.assessment_title, subjectId: Number(row.subject_id), subject: row.subject_name || "",
  outOf: Number(row.max_score), category: row.category, enabled: Boolean(row.enabled), rules: normalizeRulesSafe(row.rules),
  countsUntil: row.counts_until, scored: Number(row.scored) || 0,
});
function normalizeRulesSafe(raw) { try { return normalizeRules({ ...DEFAULT_RULES, ...(raw || {}) }); } catch (_) { return { ...DEFAULT_RULES }; } }

// What the set-up section of the dialog needs for a class: whether this person may grade, the subjects, the categories, the defaults.
async function options(db, req, access, discussionId = null) {
  const orgId = access.orgId;
  const base = { available: false };
  if (!featureOn(orgId) || !(await ready(db)) || !(await mayGrade(db, req))) return base;
  const [subjects, term, link] = await Promise.all([
    subjectsFor(db, req, orgId, access.cls.class_id), currentTerm(db, orgId), discussionId ? linkOf(db, orgId, discussionId) : null,
  ]);
  return {
    available: true, subjects, term: term ? { id: Number(term.term_id), name: term.term_name } : null,
    categories: assessmentCreate.CATEGORIES, defaults: { outOf: DEFAULT_OUT_OF, category: "Class Assessment", rules: DEFAULT_RULES },
    grading: link ? linkOut(link) : null,
  };
}

// ── Set-up: check, then write ─────────────────────────────────────────────────────────────────
// Everything is checked here before anything is written (create calls this before it makes the discussion).
async function plan(db, req, { orgId, classId, title }, input, existing = null) {
  if (!featureOn(orgId) || !(await ready(db))) refuse(404, "Grading isn't available for discussions yet.");
  if (!(await mayGrade(db, req))) refuse(403, "You need the Manage Assessments permission to grade a discussion.");
  const body = input && typeof input === "object" ? input : {};
  const subjectId = toId(body.subjectId);
  if (!subjectId) refuse(400, "Choose the subject or course this discussion is graded in.");
  const allowed = await subjectsFor(db, req, orgId, classId);
  if (!allowed.some((s) => s.id === subjectId)) refuse(403, "You can only grade a discussion in a subject you teach in this class.");
  const name = discussions.clip(assessmentCreate.cleanName(body.name || title), LIMITS.NAME);
  if (!name) refuse(400, "Give the assessment a name.");
  const outOfRaw = body.outOf === undefined || body.outOf === "" ? DEFAULT_OUT_OF : Number(body.outOf);
  if (!Number.isFinite(outOfRaw) || outOfRaw <= 0 || outOfRaw > LIMITS.OUT_OF_MAX) refuse(400, `"Out of" must be a number above 0 and up to ${LIMITS.OUT_OF_MAX}.`);
  const outOf = round2(outOfRaw);
  const problem = assessmentCreate.scoreProblem({ weight: 1, outOf }, name);
  if (problem) refuse(400, problem);
  const category = assessmentCreate.normalizeCategory(body.category);
  const rules = normalizeRules(body.rules);
  let countsUntil = null;
  if (body.countsUntil) {
    const when = new Date(body.countsUntil);
    if (Number.isNaN(when.getTime())) refuse(400, "Choose a valid date and time for \"Counts until\".");
    countsUntil = when;
  }
  const term = existing ? { term_id: existing.term_id } : await currentTerm(db, orgId);
  if (!term) refuse(400, "There's no current term to grade in. Set one in School years & terms.");
  const refused = await assessmentCreate.schoolProblem(db, req, { orgId, organizationId: orgId, termId: term.term_id, classIds: [Number(classId)], pairs: [[Number(classId), subjectId]] });
  if (refused) refuse(refused.status, refused.error);
  // The discussion form has no weight box: it starts at the weight this school last gave the category (an
  // existing one keeps its own, edit it under Assessments), and at 1 when the school has none yet.
  const weight = existing ? undefined : ((await assessmentCreate.lastWeights(db, orgId).catch(() => ({})))[category] || 1);
  return { subjectId, name, outOf, category, rules, countsUntil, termId: Number(term.term_id), weight };
}

const actorOf = (person) => ({ id: person.authorType === "staff" ? person.id : null, name: person.name });

// Makes the assessment and the link (inside the caller's transaction). The assessment is a plain score one, entered by the
// teacher: no online test, not on Google, nothing due.
async function create(client, orgId, discussion, plan_, actor) {
  const name = await assessmentCreate.uniqueName(client, orgId, plan_.name);
  const rows = await assessmentCreate.insertAssessment(client, {
    groupId: await assessmentCreate.nextGroupId(client), title: name, weight: plan_.weight || 1, maxScore: plan_.outOf, category: plan_.category,
    subjectId: plan_.subjectId, organizationId: orgId, termId: plan_.termId, classId: discussion.class_id, locked: false, active: true,
    editWindowStart: null, editWindowEnd: null, scaleBase: 100, showQuestionSet: false, entryMode: "score", choiceOptions: null,
  });
  if (!rows.length) refuse(409, `An assessment called "${name}" already exists in that subject this term. Give this one another name.`);
  const assessmentId = Number(rows[0].assessment_id);
  await client.query("UPDATE assessments SET source = 'discussion', created_by = COALESCE($2, created_by) WHERE assessment_id = $1", [assessmentId, actor.id]);
  await client.query(
    `INSERT INTO class_discussion_grading (discussion_id, organization_id, assessment_id, class_id, subject_id, term_id, rules, counts_until, created_by, created_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
    [discussion.discussion_id, orgId, assessmentId, discussion.class_id, plan_.subjectId, plan_.termId, JSON.stringify(plan_.rules), plan_.countsUntil, actor.id, actor.name]);
  return { assessmentId, name };
}

// Changes the set-up (or turns it back on). While nobody has a grade the assessment itself may change (name, subject, out of,
// category); once a score is in the gradebook only the rules, the cut-off and on/off change, and entered scores never do.
async function update(client, orgId, discussion, link, plan_) {
  const locked = Number(link.scored) > 0;
  if (!locked) {
    const clash = await client.query(
      `SELECT 1 FROM assessments WHERE organization_id = $1 AND class_id = $2 AND subject_id = $3 AND term_id = $4 AND LOWER(TRIM(title)) = LOWER($5) AND assessment_id <> $6`,
      [orgId, discussion.class_id, plan_.subjectId, link.term_id, plan_.name, link.assessment_id]);
    if (clash.rowCount) refuse(409, `An assessment called "${plan_.name}" already exists in that subject this term. Give this one another name.`);
    await client.query("UPDATE assessments SET title = $2, max_score = $3, category = $4, subject_id = $5 WHERE assessment_id = $1", [link.assessment_id, plan_.name, plan_.outOf, plan_.category, plan_.subjectId]);
  }
  await client.query(
    "UPDATE class_discussion_grading SET enabled = TRUE, rules = $2::jsonb, counts_until = $3, subject_id = $4, updated_at = NOW() WHERE discussion_id = $1",
    [discussion.discussion_id, JSON.stringify(plan_.rules), plan_.countsUntil, locked ? link.subject_id : plan_.subjectId]);
}

// Saves the "Grade this discussion" section for a discussion that exists (the edit dialog). `input.on` false turns counting off and
// keeps the assessment and every grade. Suggestions that were filled in follow the new rules; entered scores never change.
async function saveSetup(db, req, access, input) {
  if (!access.canModerate) refuse(403, discussions.UNAVAILABLE);
  const d = access.discussion;
  const orgId = Number(d.organization_id);
  if (!featureOn(orgId) || !(await ready(db))) refuse(404, "Grading isn't available for discussions yet.");
  const link = await linkOf(db, orgId, d.discussion_id);
  const on = Boolean(input && input.on);
  if (!on) {
    if (!link) return { grading: null };
    if (link.enabled) {
      // Turning counting off is as much a grading decision as setting it up: Manage Assessments, and (a teacher) the subject it is graded in.
      if (!(await mayGrade(db, req))) refuse(403, "You need the Manage Assessments permission to change grading.");
      const classScope = require("./classScope");
      const scope = await classScope.teacherScope(db, req);
      if (scope && !(await classScope.withinScope(db, orgId, scope, { classId: Number(link.class_id), subjectId: Number(link.subject_id) }))) refuse(403, "You can only change grading for the subjects you teach.");
      await db.query("UPDATE class_discussion_grading SET enabled = FALSE, updated_at = NOW() WHERE discussion_id = $1", [d.discussion_id]);
      discussions.record(db, req, access, { action: "Updated", description: `turned off grading for the discussion "${d.title}" (the assessment and its grades stay).` });
    }
    return { grading: linkOut({ ...link, enabled: false }) };
  }
  const merged = { ...(link ? { subjectId: link.subject_id, name: link.assessment_title, outOf: link.max_score, category: link.category } : {}), ...(input || {}) };
  if (link && Number(link.scored) > 0) { merged.subjectId = link.subject_id; merged.name = link.assessment_title; merged.outOf = link.max_score; merged.category = link.category; }
  const checked = await plan(db, req, { orgId, classId: d.class_id, title: d.title }, merged, link);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`discussion-grading:${d.discussion_id}`]);
    const fresh = await linkOf(client, orgId, d.discussion_id);
    if (fresh) await update(client, orgId, d, fresh, checked); else await create(client, orgId, d, checked, actorOf(access.person));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await refreshSuggestions(db, d.discussion_id, orgId).catch((error) => console.error("[Discussion grading] suggestions:", error.message));
  discussions.record(db, req, access, {
    action: "Updated", description: `${link ? "changed" : "set up"} grading for the discussion "${d.title}" (out of ${checked.outOf}: ${summary(checked.rules, checked.outOf)}).`,
  });
  return { grading: linkOut(await linkOf(db, orgId, d.discussion_id)) };
}

// ── Counting ──────────────────────────────────────────────────────────────────────────────────
// The counting window: posts count up to "counts until" when the teacher set one, otherwise up to the moment the discussion was closed.
// A discussion reopened for chosen people (status still closed) also counts what those people post after it was reopened for them,
// unless "counts until" was set (that always wins). Reopened for everyone clears the close time, so nothing is cut off. One piece of SQL
// is used by the marking screen, the student's strip, the gradebook and the pop-up, so they can never disagree.
//   p: the post's alias, cutoff: SQL for the time (counts_until or closed_at), countsUntil: SQL for counts_until, discussion: SQL for the id.
const windowSql = (p, cutoff, countsUntil, discussion) => `(${cutoff} IS NULL OR ${p}.created_at <= ${cutoff} OR (${countsUntil} IS NULL AND COALESCE(
    (SELECT (to_jsonb(rm)->>'reopened_at')::timestamptz FROM class_discussion_members rm WHERE rm.discussion_id = ${discussion} AND rm.person_type = 'student' AND rm.person_id = ${p}.author_id AND rm.state = 'active'),
    'infinity'::timestamptz) <= ${p}.created_at))`;
// Words for where counting stops, for the set-up and the marking screen.
function cutoffInfo(link, discussion) {
  if (link && link.counts_until) return { at: link.counts_until, source: "counts_until" };
  if (discussion && discussion.status === "closed" && discussion.closed_at) return { at: discussion.closed_at, source: "closed" };
  return { at: null, source: null };
}
// Every student of a discussion with their counts, their grade and their suggestion: one statement. A removed student is listed
// (state 'removed'); a student who left the class or graduated isn't a member any more.
const rosterSql = (del) => `
  WITH d AS (SELECT * FROM class_discussions WHERE discussion_id = $1 AND organization_id = $2),
  g AS (SELECT * FROM class_discussion_grading WHERE discussion_id = $1),
  roster AS (
    SELECT st.student_id, st.first_name, st.last_name, COALESCE(m.state, 'active') AS state
      FROM d JOIN students st ON st.organization_id = d.organization_id AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)
      LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = st.student_id
     WHERE (d.audience = 'class' OR m.state IN ('active', 'muted', 'removed')) AND ($3::int IS NULL OR st.student_id = $3)
     ORDER BY LOWER(st.first_name), LOWER(st.last_name), st.student_id
     LIMIT ${LIMITS.ROSTER}),
  cutoff AS (SELECT COALESCE(g.counts_until, d.closed_at) AS at, g.counts_until AS until FROM d LEFT JOIN g ON TRUE),
  counts AS (
    SELECT p.author_id AS student_id,
           COUNT(*) FILTER (WHERE p.hidden_at IS NULL AND p.reply_to IS NULL)::int AS posts,
           COUNT(*) FILTER (WHERE p.hidden_at IS NULL AND p.reply_to IS NOT NULL AND rp.post_id IS NOT NULL
                              AND NOT (rp.author_type = 'student' AND rp.author_id = p.author_id))::int AS replies,
           COUNT(*) FILTER (WHERE p.hidden_at IS NOT NULL)::int AS hidden
      FROM class_discussion_posts p
      LEFT JOIN class_discussion_posts rp ON rp.post_id = p.reply_to AND rp.discussion_id = p.discussion_id
     WHERE p.discussion_id = $1 AND p.author_type = 'student' AND p.author_id IN (SELECT student_id FROM roster)${del ? " AND p.deleted_at IS NULL" : ""}
       AND ${windowSql("p", "(SELECT at FROM cutoff)", "(SELECT until FROM cutoff)", "p.discussion_id")}
     GROUP BY p.author_id)
  SELECT r.student_id, r.first_name, r.last_name, r.state, COALESCE(c.posts, 0) AS posts, COALESCE(c.replies, 0) AS replies, COALESCE(c.hidden, 0) AS hidden,
         ar.score, (ar.pending_since IS NOT NULL) AS waiting, gr.status AS grade_status, gr.suggested_score, gr.quality, gr.comment, gr.updated_at AS grade_updated_at
    FROM roster r
    LEFT JOIN counts c ON c.student_id = r.student_id
    LEFT JOIN assessment_results ar ON ar.assessment_id = (SELECT assessment_id FROM g) AND ar.student_id = r.student_id
    LEFT JOIN class_discussion_grades gr ON gr.discussion_id = $1 AND gr.student_id = r.student_id`;

function presentStudent(row, rules, outOf) {
  const counts = { posts: Number(row.posts) || 0, replies: Number(row.replies) || 0, hidden: Number(row.hidden) || 0 };
  const quality = Number(row.quality) || 0;
  const score = num(row.score);
  const suggestion = suggested(rules, outOf, counts, quality);
  const status = score !== null ? "graded" : (row.grade_status === "suggested" && row.suggested_score !== null ? "suggested" : "not");
  return {
    id: Number(row.student_id), name: discussions.fullName(row.first_name, row.last_name), state: row.state, ...counts,
    suggested: suggestion, status, score, waiting: Boolean(row.waiting), quality, comment: row.comment || "",
    savedSuggestion: row.grade_status === "suggested" ? num(row.suggested_score) : null,
    version: row.grade_updated_at ? new Date(row.grade_updated_at).getTime() : 0,
  };
}
async function roster(db, orgId, discussionId, link, onlyStudent = null) {
  const { rows } = await db.query(rosterSql((await require("./discussionVisibility").flags(db)).del), [discussionId, orgId, onlyStudent]);
  const rules = normalizeRulesSafe(link.rules);
  return rows.map((row) => presentStudent(row, rules, Number(link.max_score)));
}

// The gradebook's view of graded discussions (feature discussion_grading): for the assessments in view and the class's students, what to
// show in an empty cell: the saved suggestion, or what the counts suggest. One statement for all of them (never one per student), kept
// 8 seconds per school and set of assessments, and dropped whenever a grade is saved here. Display only: nothing is ever saved from it.
const { BoundedMap } = require("./boundedMap");
const viewCache = new BoundedMap(200);
const forgetView = (orgId) => { for (const key of [...viewCache.keys()]) if (String(key).startsWith(`${orgId}:`)) viewCache.delete(key); };
async function gradebookView(db, orgId, assessmentIds, studentIds, { fresh = false } = {}) {
  const out = { discussions: new Map(), suggestions: new Map(), info: new Map() };
  if (!featureOn(orgId) || !assessmentIds.length || !studentIds.length || !(await ready(db))) return out;
  const key = `${orgId}:${assessmentIds.slice().sort((x, y) => x - y).join(",")}:${studentIds.length}`;
  const hit = fresh ? null : viewCache.get(key);
  if (hit && Date.now() - hit.at < 8000) return hit.value;
  const del = (await require("./discussionVisibility").flags(db)).del;
  const { rows } = await db.query(
    `WITH links AS (
       SELECT g.assessment_id, g.discussion_id, g.rules, a.max_score, COALESCE(g.counts_until, d.closed_at) AS cutoff, g.counts_until, d.status, d.closed_at,
              (SELECT COUNT(*)::int FROM class_discussion_members rc WHERE rc.discussion_id = d.discussion_id AND d.status = 'closed' AND rc.state = 'active' AND (to_jsonb(rc)->>'reopened_at') IS NOT NULL) AS reopened_for
         FROM class_discussion_grading g
         JOIN assessments a ON a.assessment_id = g.assessment_id AND a.organization_id = g.organization_id
         JOIN class_discussions d ON d.discussion_id = g.discussion_id
        WHERE g.organization_id = $1 AND g.enabled AND g.assessment_id = ANY($2::int[])),
     counts AS (
       SELECT l.assessment_id, p.author_id AS student_id,
              COUNT(*) FILTER (WHERE p.reply_to IS NULL)::int AS posts,
              COUNT(*) FILTER (WHERE p.reply_to IS NOT NULL AND rp.post_id IS NOT NULL AND NOT (rp.author_type = 'student' AND rp.author_id = p.author_id))::int AS replies
         FROM links l
         JOIN class_discussion_posts p ON p.discussion_id = l.discussion_id AND p.author_type = 'student' AND p.author_id = ANY($3::int[]) AND p.hidden_at IS NULL${del ? " AND p.deleted_at IS NULL" : ""}
              AND ${windowSql("p", "l.cutoff", "l.counts_until", "l.discussion_id")}
         LEFT JOIN class_discussion_posts rp ON rp.post_id = p.reply_to AND rp.discussion_id = p.discussion_id
        GROUP BY l.assessment_id, p.author_id)
     SELECT l.assessment_id, l.discussion_id, l.rules, l.max_score, l.status, l.closed_at, l.counts_until, l.reopened_for, c.student_id, c.posts, c.replies, gr.status AS grade_status, gr.suggested_score, gr.quality
       FROM links l
       LEFT JOIN counts c ON c.assessment_id = l.assessment_id
       LEFT JOIN class_discussion_grades gr ON gr.discussion_id = l.discussion_id AND gr.student_id = c.student_id`,
    [orgId, assessmentIds, studentIds]);
  for (const row of rows) {
    const aid = Number(row.assessment_id);
    out.discussions.set(aid, Number(row.discussion_id));
    out.info.set(aid, { status: row.status, closedAt: row.status === "closed" ? row.closed_at : null, reopenedFor: Number(row.reopened_for) || 0, countsUntil: row.counts_until || null });
    if (row.student_id === null) continue;
    const rules = normalizeRulesSafe(row.rules);
    const counts = { posts: Number(row.posts) || 0, replies: Number(row.replies) || 0 };
    const value = row.grade_status === "suggested" && row.suggested_score !== null ? Number(row.suggested_score) : suggested(rules, Number(row.max_score), counts, Number(row.quality) || 0);
    if (!out.suggestions.has(aid)) out.suggestions.set(aid, new Map());
    out.suggestions.get(aid).set(Number(row.student_id), { value, posts: counts.posts, replies: counts.replies });
  }
  viewCache.set(key, { at: Date.now(), value: out });
  return out;
}

// The gradebook's top Save also saves the suggested scores the page showed (the light italic ones), as real grades that wait to be posted.
// The page only says WHICH cells ({ studentId: { assessmentId: true } }); the score is worked out here from the posts, the same way the
// gradebook showed it, so a browser can't make one up. Parsed: positive whole ids only, at most 5,000 cells.
function parseSuggestedFlags(raw) {
  const out = new Map();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let cells = 0;
  for (const sKey of Object.keys(raw)) {
    const sid = Number(sKey);
    if (!Number.isInteger(sid) || sid <= 0 || !raw[sKey] || typeof raw[sKey] !== "object") continue;
    for (const aKey of Object.keys(raw[sKey])) {
      const aid = Number(aKey);
      if (!Number.isInteger(aid) || aid <= 0 || raw[sKey][aKey] !== true || cells >= 5000) continue;
      if (!out.has(sid)) out.set(sid, new Set());
      out.get(sid).add(aid);
      cells += 1;
    }
  }
  return out;
}
// Which flagged cells may be saved: a graded discussion's assessment that is open for scores, a student who has counted posts, and no score
// saved yet (a saved or posted grade is never overwritten, and a score the teacher typed wins). `canEdit(assessmentId)` is the sheet's own
// open/locked rule; `typed(studentId, assessmentId)` says the teacher typed something there. Returns [{ studentId, assessmentId, value }].
async function suggestedToSave(db, orgId, flags, { canEdit, typed }) {
  if (!flags.size || !featureOn(orgId) || !(await ready(db))) return [];
  const assessmentIds = [...new Set([...flags.values()].flatMap((set) => [...set]))].filter((id) => canEdit(id));
  const studentIds = [...flags.keys()];
  if (!assessmentIds.length) return [];
  const view = await gradebookView(db, orgId, assessmentIds, studentIds, { fresh: true });
  const { rows } = await db.query("SELECT student_id, assessment_id FROM assessment_results WHERE assessment_id = ANY($1::int[]) AND student_id = ANY($2::int[]) AND (score IS NOT NULL OR choice_label IS NOT NULL)", [assessmentIds, studentIds]);
  const saved = new Set(rows.map((r) => `${r.student_id}:${r.assessment_id}`));
  const out = [];
  for (const [studentId, set] of flags) {
    for (const assessmentId of set) {
      if (!assessmentIds.includes(assessmentId) || saved.has(`${studentId}:${assessmentId}`) || typed(studentId, assessmentId)) continue;
      const hint = view.suggestions.get(assessmentId) && view.suggestions.get(assessmentId).get(studentId);
      if (!hint || !(hint.posts || hint.replies) || !Number.isFinite(hint.value)) continue;
      out.push({ studentId, assessmentId, value: hint.value });
    }
  }
  return out;
}

// A student's own progress for the strip above a graded discussion: their counts only, never anyone else's.
async function progressFor(db, discussion, studentId) {
  if (!featureOn(discussion.organization_id) || !(await ready(db))) return null;
  const link = await linkOf(db, discussion.organization_id, discussion.discussion_id);
  if (!link || !link.enabled) return null;
  const rules = normalizeRulesSafe(link.rules);
  const until = link.counts_until || discussion.closed_at || null;
  const { rows } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE p.hidden_at IS NULL AND p.reply_to IS NULL)::int AS posts,
            COUNT(*) FILTER (WHERE p.hidden_at IS NULL AND p.reply_to IS NOT NULL AND rp.post_id IS NOT NULL AND NOT (rp.author_type = 'student' AND rp.author_id = p.author_id))::int AS replies
       FROM class_discussion_posts p LEFT JOIN class_discussion_posts rp ON rp.post_id = p.reply_to AND rp.discussion_id = p.discussion_id
      WHERE p.discussion_id = $1 AND p.author_type = 'student' AND p.author_id = $2 AND ${windowSql("p", "$3::timestamptz", "$4::timestamptz", "$1")}${(await require("./discussionVisibility").flags(db)).del ? " AND p.deleted_at IS NULL" : ""}`,
    [discussion.discussion_id, studentId, discussion.status === "closed" || link.counts_until ? until : null, link.counts_until || null]);
  return {
    rules, outOf: Number(link.max_score), summary: summary(rules, link.max_score), until,
    postsNeeded: rules.postsShare > 0 ? rules.postsNeeded : 0, repliesNeeded: rules.repliesShare > 0 ? rules.repliesNeeded : 0,
    posts: rows[0].posts, replies: rows[0].replies,
  };
}
// For the staff header of a graded discussion.
async function headerFor(db, access) {
  const d = access.discussion;
  if (!featureOn(d.organization_id) || !(await ready(db))) return null;
  const link = await linkOf(db, d.organization_id, d.discussion_id);
  if (!link) return null;
  const list = await roster(db, d.organization_id, d.discussion_id, link);
  const members = list.filter((s) => s.state !== "removed");
  return { ...linkOut(link), summary: summary(normalizeRulesSafe(link.rules), link.max_score), graded: members.filter((s) => s.status === "graded").length, total: members.length };
}

// The suggestions already filled in follow changed rules; entered scores never do.
async function refreshSuggestions(db, discussionId, orgId) {
  const link = await linkOf(db, orgId, discussionId);
  if (!link) return 0;
  const list = (await roster(db, orgId, discussionId, link)).filter((s) => s.status === "suggested");
  if (!list.length) return 0;
  await db.query(
    `UPDATE class_discussion_grades g SET suggested_score = u.score, updated_at = NOW()
       FROM unnest($2::int[], $3::numeric[]) AS u(student_id, score)
      WHERE g.discussion_id = $1 AND g.student_id = u.student_id AND g.status = 'suggested'`,
    [discussionId, list.map((s) => s.id), list.map((s) => s.suggested)]);
  return list.length;
}

// ── Access for the marking screen ─────────────────────────────────────────────────────────────
// Whoever may open the class, hold Manage Assessments and (a teacher) teach the subject. Returns { access, link }.
async function gradingAccess(db, req, discussionId) {
  const access = await discussions.accessFor(db, req, discussionId, "staff");
  if (!featureOn(access.discussion.organization_id) || !(await ready(db))) refuse(404, discussions.UNAVAILABLE);
  if (!(await mayGrade(db, req))) refuse(403, "You need the Manage Assessments permission to grade.");
  const link = await linkOf(db, access.discussion.organization_id, access.discussion.discussion_id);
  if (!link) refuse(404, "This discussion isn't graded.");
  const classScope = require("./classScope");
  const scope = await classScope.teacherScope(db, req);
  if (scope && !(await classScope.withinScope(db, Number(access.discussion.organization_id), scope, { classId: Number(link.class_id), subjectId: Number(link.subject_id) }))) {
    refuse(403, "You can only grade the subjects you teach.");
  }
  return { access, link };
}

// The discussion's state as the marking screen, the pop-up and the gradebook all show it: open or closed, reopened for how many, closed when.
async function discussionInfo(db, d, className = "") {
  const closed = d.status === "closed";
  return {
    id: Number(d.discussion_id), title: d.title, status: d.status, closedAt: closed ? d.closed_at : null, classId: Number(d.class_id), className,
    reopenedFor: closed ? await discussions.reopenedCount(db, d.discussion_id).catch(() => 0) : 0,
  };
}
async function marking(db, req, discussionId) {
  const { access, link } = await gradingAccess(db, req, discussionId);
  const d = access.discussion;
  const students = await roster(db, d.organization_id, d.discussion_id, link);
  const { rows: cls } = await db.query("SELECT class_name FROM classes WHERE class_id = $1", [d.class_id]);
  return {
    discussion: await discussionInfo(db, d, cls[0] ? cls[0].class_name : ""),
    assessment: { ...linkOut(link), summary: summary(normalizeRulesSafe(link.rules), link.max_score), locked: Boolean(link.is_locked) || !link.is_active, cutoff: cutoffInfo(link, d) },
    students,
    approval: assessmentApproval.flowOn(d.organization_id),
  };
}

// One student's whole contribution, in order, each with the post it answers and whether it counts and why not.
async function contribution(db, req, discussionId, studentId) {
  const { access, link } = await gradingAccess(db, req, discussionId);
  const d = access.discussion;
  const sid = toId(studentId);
  if (!sid) refuse(400, "Choose a student.");
  // One student only: their counts, grade and posts (no other student's data), so the gradebook pop-up stays light.
  const student = (await roster(db, d.organization_id, d.discussion_id, link, sid))[0];
  if (!student) refuse(404, "That student isn't in this discussion.");
  const cutoff = cutoffInfo(link, d);
  const { rows } = await db.query(
    `SELECT p.post_id, p.body, p.created_at, p.hidden_at, p.hidden_by_name, p.reply_to, ${(await require("./discussionVisibility").flags(db)).del ? "(p.deleted_at IS NOT NULL)" : "FALSE"} AS deleted,
            rp.author_type AS rp_type, rp.author_id AS rp_id, rp.body AS rp_body, rp.hidden_at AS rp_hidden, rp.created_at AS rp_at,
            rs.first_name AS rs_first, rs.last_name AS rs_last, ru.first_name AS ru_first, ru.last_name AS ru_last,
            rg.first_name AS rg_first, rg.last_name AS rg_last,
            (SELECT COUNT(*)::int FROM class_discussion_attachments a WHERE a.post_id = p.post_id) AS files,
            (SELECT COALESCE(array_agg(a.file_name ORDER BY a.attachment_id), '{}') FROM class_discussion_attachments a WHERE a.post_id = p.post_id) AS file_names,
            ${windowSql("p", "$3::timestamptz", "$4::timestamptz", "p.discussion_id")} AS in_window
       FROM class_discussion_posts p
       LEFT JOIN class_discussion_posts rp ON rp.post_id = p.reply_to AND rp.discussion_id = p.discussion_id
       LEFT JOIN students rs ON rp.author_type = 'student' AND rs.student_id = rp.author_id AND rs.organization_id = p.organization_id
       LEFT JOIN users ru ON rp.author_type = 'staff' AND ru.user_id = rp.author_id AND ru.organization_id = p.organization_id
       LEFT JOIN guardian_profiles rg ON rp.author_type = 'guardian' AND rg.guardian_id = rp.author_id AND rg.organization_id = p.organization_id
      WHERE p.discussion_id = $1 AND p.author_type = 'student' AND p.author_id = $2
      ORDER BY p.post_id LIMIT ${LIMITS.CONTRIBUTION}`, [d.discussion_id, sid, cutoff.at, link.counts_until || null]);
  const nameOfParent = (r) => (r.rp_type === "student" ? discussions.shortName(r.rs_first, r.rs_last) : r.rp_type === "staff" ? discussions.fullName(r.ru_first, r.ru_last) || "Teacher"
    : r.rp_type === "guardian" ? "A parent" : "The school");
  const posts = rows.map((r) => {
    const replyToOwn = r.reply_to && r.rp_type === "student" && Number(r.rp_id) === sid;
    const isReply = Boolean(r.reply_to);
    let counts = isReply ? (replyToOwn || !r.rp_type ? null : "reply") : "post";
    let why = "";
    if (r.deleted) { counts = null; why = "Deleted by the student: not counted"; }
    else if (r.hidden_at) { counts = null; why = "Hidden: not counted"; }
    else if (!r.in_window) { counts = null; why = cutoff.source === "counts_until" ? "After “counts until”: not counted" : "After the discussion closed: not counted"; }
    else if (replyToOwn) { counts = null; why = "A reply to their own post: not counted"; }
    return {
      id: Number(r.post_id), at: r.created_at, body: r.body || "", files: r.files, fileNames: r.file_names || [], hidden: Boolean(r.hidden_at), deleted: Boolean(r.deleted), hiddenBy: r.hidden_by_name || "", counts, why,
      replyTo: isReply ? { author: nameOfParent(r), text: discussions.cleanLine(r.rp_body, 160), hidden: Boolean(r.rp_hidden), at: r.rp_at } : null,
    };
  });
  const { rows: cls } = await db.query("SELECT class_name FROM classes WHERE class_id = $1", [d.class_id]);
  return {
    student, posts,
    discussion: await discussionInfo(db, d, cls[0] ? cls[0].class_name : ""),
    assessment: { ...linkOut(link), summary: summary(normalizeRulesSafe(link.rules), link.max_score), locked: Boolean(link.is_locked) || !link.is_active, cutoff },
  };
}

// ── Saving a grade ────────────────────────────────────────────────────────────────────────────
async function afterScoreChange(db, link, studentId) {
  const { recomputeSubjectTotalsForStudent, commonController } = require("../controllers/commonController");
  await recomputeSubjectTotalsForStudent(db, { studentId, subjectId: link.subject_id, classId: link.class_id, termId: link.term_id, organizationId: link.organization_id });
  await commonController.updateStudentPositions(db, link.subject_id, link.organization_id, link.class_id, link.term_id);
}

// Saves one grade through assessment_results: it waits for the teacher's tick like any score typed on the gradebook, and an entry
// that changes nothing leaves it as it was. `version` (the grade row's last change the screen saw) stops two teachers overwriting each other.
async function saveGrade(db, req, discussionId, input) {
  const { access, link } = await gradingAccess(db, req, discussionId);
  const d = access.discussion;
  const orgId = Number(d.organization_id);
  if (link.is_locked || !link.is_active) refuse(409, "This assessment is locked in the gradebook. Unlock it there to change scores.", "locked");
  const studentId = toId(input.studentId);
  if (!studentId) refuse(400, "Choose a student.");
  const outOf = Number(link.max_score);
  const raw = input.score;
  const score = raw === "" || raw === null || raw === undefined || typeof raw === "object" ? NaN : Number(raw);
  if (!Number.isFinite(score) || score < 0 || score > outOf) refuse(400, `Enter a score from 0 to ${outOf}.`);
  const rules = normalizeRulesSafe(link.rules);
  const qualityMax = round2((outOf * rules.qualityShare) / 100);
  const qualityIn = input.quality === "" || input.quality === undefined || input.quality === null ? 0 : Number(input.quality);
  if (!Number.isFinite(qualityIn) || qualityIn < 0 || qualityIn > qualityMax) refuse(400, qualityMax > 0 ? `Quality is from 0 to ${qualityMax}.` : "This discussion has no quality points.");
  const comment = discussions.cleanText(input.comment, LIMITS.COMMENT);
  const final = round2(score);
  const client = await db.connect();
  let changed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`discussion-grade:${d.discussion_id}:${studentId}`]);
    const member = await client.query(
      `SELECT st.first_name, st.last_name, COALESCE(m.state, 'active') AS state, d.audience, (m.person_id IS NOT NULL) AS has_row
         FROM students st JOIN class_discussions d ON d.discussion_id = $1
         LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = st.student_id
        WHERE st.student_id = $2 AND st.organization_id = $3 AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)`, [d.discussion_id, studentId, orgId]);
    const who = member.rows[0];
    if (!who || (who.audience === "chosen" && !who.has_row)) { await client.query("ROLLBACK"); refuse(404, "That student isn't in this discussion."); }
    if (input.version !== undefined && input.version !== null) {
      const have = await client.query("SELECT updated_at FROM class_discussion_grades WHERE discussion_id = $1 AND student_id = $2", [d.discussion_id, studentId]);
      const now = have.rows[0] ? new Date(have.rows[0].updated_at).getTime() : 0;
      if (now !== Number(input.version)) { await client.query("ROLLBACK"); refuse(409, "Someone else changed this grade a moment ago. The screen is showing the latest.", "changed"); }
    }
    const awaits = assessmentApproval.columnsReady() && assessmentApproval.flowOn(orgId);
    const seen = "CASE WHEN assessment_results.pending_since IS NULL THEN assessment_results.score ELSE assessment_results.posted_score END";
    const before = await client.query("SELECT score FROM assessment_results WHERE assessment_id = $1 AND student_id = $2", [link.assessment_id, studentId]);
    changed = !before.rows[0] || num(before.rows[0].score) !== final;
    const cols = awaits ? ", pending_since, pending_source" : "";
    const vals = awaits ? ", NOW(), 'teacher'" : "";
    const updateWait = awaits
      ? `posted_score = ${seen}, posted_choice = CASE WHEN assessment_results.pending_since IS NULL THEN assessment_results.choice_label ELSE assessment_results.posted_choice END,
         pending_since = CASE WHEN EXCLUDED.score IS DISTINCT FROM ${seen} THEN COALESCE(assessment_results.pending_since, NOW()) END,
         pending_source = CASE WHEN EXCLUDED.score IS DISTINCT FROM ${seen} THEN 'teacher' END,` : "";
    await client.query(
      `INSERT INTO assessment_results (student_id, assessment_id, score, subject_id, term_id, organization_id, class_id, category${cols})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8${vals})
       ON CONFLICT (student_id, assessment_id) DO UPDATE SET ${updateWait} score = EXCLUDED.score, term_id = EXCLUDED.term_id,
         subject_id = EXCLUDED.subject_id, organization_id = EXCLUDED.organization_id, class_id = EXCLUDED.class_id, category = EXCLUDED.category`,
      [studentId, link.assessment_id, final, link.subject_id, link.term_id, orgId, link.class_id, link.category]);
    await client.query(
      `INSERT INTO class_discussion_grades (discussion_id, student_id, organization_id, status, suggested_score, quality, comment, updated_by_name, updated_at)
       VALUES ($1, $2, $3, 'graded', NULL, $4, $5, $6, NOW())
       ON CONFLICT (discussion_id, student_id) DO UPDATE SET status = 'graded', suggested_score = NULL, quality = EXCLUDED.quality, comment = EXCLUDED.comment,
         updated_by_name = EXCLUDED.updated_by_name, updated_at = NOW()`,
      [d.discussion_id, studentId, orgId, round2(qualityIn), comment, access.person.name]);
    await client.query("COMMIT");
    if (changed) await afterScoreChange(db, { ...link, organization_id: orgId }, studentId);
    discussions.record(db, req, access, {
      action: "Updated", description: `graded ${discussions.fullName(who.first_name, who.last_name)} ${final} out of ${outOf} in the discussion "${d.title}".`,
      changed: [{ field: `${discussions.fullName(who.first_name, who.last_name)}: ${link.assessment_title}`, oldValue: before.rows[0] && before.rows[0].score !== null ? String(num(before.rows[0].score)) : "", newValue: String(final) }],
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  const list = await roster(db, orgId, d.discussion_id, link);
  return { student: list.find((s) => s.id === studentId) || null, changed };
}

// Fills a suggested score for every student who has no grade yet (never over a grade, never final): the teacher still checks each.
async function suggestAll(db, req, discussionId) {
  const { access, link } = await gradingAccess(db, req, discussionId);
  const d = access.discussion;
  const orgId = Number(d.organization_id);
  const list = (await roster(db, orgId, d.discussion_id, link)).filter((s) => s.state !== "removed" && s.status !== "graded");
  if (list.length) {
    await db.query(
      `INSERT INTO class_discussion_grades (discussion_id, student_id, organization_id, status, suggested_score, updated_by_name, updated_at)
       SELECT $1, u.student_id, $2, 'suggested', u.score, $5, NOW() FROM unnest($3::int[], $4::numeric[]) AS u(student_id, score)
       ON CONFLICT (discussion_id, student_id) DO UPDATE SET suggested_score = EXCLUDED.suggested_score, updated_by_name = EXCLUDED.updated_by_name, updated_at = NOW()
         WHERE class_discussion_grades.status = 'suggested'`,
      [d.discussion_id, orgId, list.map((s) => s.id), list.map((s) => s.suggested), access.person.name]);
  }
  discussions.record(db, req, access, { action: "Updated", description: `filled suggested scores for ${list.length} student${list.length === 1 ? "" : "s"} in the discussion "${d.title}".` });
  return { filled: list.length, students: await roster(db, orgId, d.discussion_id, link) };
}

// Posts the waiting grades of this assessment to families, the same approval the gradebook's tick does.
async function approveAll(db, req, discussionId) {
  const { access, link } = await gradingAccess(db, req, discussionId);
  const orgId = Number(access.discussion.organization_id);
  if (!assessmentApproval.flowOn(orgId)) return { approved: 0 };
  const userId = Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null;
  const approved = await assessmentApproval.approve(db, { organizationId: orgId, assessmentIds: [link.assessment_id], userId });
  assessmentApproval.tellFamilies(db, orgId, approved).catch((error) => console.error("[Discussion grading] bell:", error.message));
  if (approved.length) discussions.record(db, req, access, { action: "Updated", description: `posted ${approved.length} grade${approved.length === 1 ? "" : "s"} for the discussion "${access.discussion.title}" to families.` });
  return { approved: approved.length };
}

// ── The Review list ───────────────────────────────────────────────────────────────────────────
// Graded discussions of a class and term that still have students to grade (X of Y graded), for the teacher's scope
// (and, with subjectId, of that subject only).
async function reviewList(db, req, classId, termId, { all = false, subjectId = null } = {}) {
  const orgId = Number(req.session && req.session.organizationId);
  if (!orgId || !featureOn(orgId) || !(await ready(db)) || !(await mayGrade(db, req))) return [];
  const classScope = require("./classScope");
  const scope = await classScope.teacherScope(db, req);
  const { rows } = await db.query(
    `SELECT g.discussion_id, g.assessment_id, g.subject_id, g.class_id, a.title AS assessment_title, a.max_score, s.subject_name, d.title AS discussion_title, d.status,
            x.total::int AS total, x.graded::int AS graded
       FROM class_discussion_grading g
       JOIN class_discussions d ON d.discussion_id = g.discussion_id
       JOIN assessments a ON a.assessment_id = g.assessment_id
       LEFT JOIN subjects s ON s.subject_id = g.subject_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE ar.score IS NOT NULL) AS graded
           FROM students st
           LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = st.student_id
           LEFT JOIN assessment_results ar ON ar.assessment_id = g.assessment_id AND ar.student_id = st.student_id
          WHERE st.organization_id = d.organization_id AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)
            AND (d.audience = 'class' OR m.state IN ('active', 'muted')) AND COALESCE(m.state, 'active') <> 'removed') x ON TRUE
      WHERE g.organization_id = $1 AND g.enabled AND g.class_id = $2 AND ($3::int IS NULL OR g.term_id = $3)
      ORDER BY (x.graded < x.total) DESC, d.created_at DESC LIMIT 100`, [orgId, Number(classId), Number(termId) || null]);
  const out = [];
  for (const row of rows) {
    if (scope && !(await classScope.withinScope(db, orgId, scope, { classId: Number(row.class_id), subjectId: Number(row.subject_id) }))) continue;
    if (subjectId && Number(row.subject_id) !== Number(subjectId)) continue; // Review opened from one subject's gradebook lists that subject only.
    if (!all && row.graded >= row.total) continue;
    out.push({ discussionId: Number(row.discussion_id), assessmentId: Number(row.assessment_id), name: row.assessment_title, discussion: row.discussion_title, subject: row.subject_name || "", subjectId: Number(row.subject_id), outOf: Number(row.max_score), graded: row.graded, total: row.total, status: row.status });
  }
  return out;
}
// Per subject: how many graded discussions still wait for grades (added to the numbers beside Review Assessment).
async function pendingBySubject(db, req, classId, termId) {
  const out = new Map();
  try {
    (await reviewList(db, req, classId, termId)).forEach((item) => out.set(item.subjectId, (out.get(item.subjectId) || 0) + 1));
  } catch (error) { console.error("[Discussion grading] counts:", error.message); }
  return out;
}

// A grade saved, suggested or posted changes what the gradebook shows in its empty cells: drop the kept copy of this school's.
const forgetAfter = (fn) => async (db, req, ...rest) => { try { return await fn(db, req, ...rest); } finally { forgetView(Number(req && req.session && req.session.organizationId)); } };

module.exports = {
  gradebookView, forgetView, parseSuggestedFlags, suggestedToSave,
  FEATURE, DEFAULT_RULES, DEFAULT_OUT_OF, LIMITS, featureOn, ready, normalizeRules, summary, suggested, mayGrade, options, plan, create, update, saveSetup: forgetAfter(saveSetup), windowSql, cutoffInfo,
  linkOf, linkOut, roster, progressFor, headerFor, refreshSuggestions, gradingAccess, marking, contribution, saveGrade: forgetAfter(saveGrade), suggestAll: forgetAfter(suggestAll), approveAll: forgetAfter(approveAll), reviewList, pendingBySubject,
};
