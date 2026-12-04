"use strict";

// Class discussions (feature class_discussions): a board in a class where a teacher invites the whole
// class or chosen students (and colleagues), and everyone talks with text, pictures and files.
// Safe for children by construction:
//  - no direct messages exist; every post is in a discussion a teacher opened;
//  - a student sees only discussions they are invited to, in their own class, while the class has
//    Discussions on and shares them with students (Class settings); a parent only one the teacher included
//    parents in, for their own child (shown to others as "Parent of Maya J.");
//  - a teacher can hide a post (it is kept: staff still read it, the family sees "hidden by a teacher"),
//    close and reopen a discussion, mute or remove a student; nothing is deleted;
//  - every route asks `accessFor...` here, which checks the school, the class, the person's role and membership.
// Tables: database/migrations/2027-02-15_class_discussions.sql. Files: utils/discussionFiles.js.
const features = require("./shards/features");
const classSettings = require("./classSettings");
const { alreadyThere } = require("./schemaHas");
const files = require("./discussionFiles");
const vis = require("./discussionVisibility");

// What the gradebook shows for graded discussions (utils/discussionGrading.js gradebookView) is kept a few seconds; anything that changes
// what counts (hiding, deleting, closing, reopening, pausing or removing someone) drops it.
const dropGradebookView = (orgId) => { try { require("./discussionGrading").forgetView(Number(orgId)); } catch (_) { /* the gradebook asks again */ } };

const FEATURE = "class_discussions";
const LIMITS = Object.freeze({
  TITLE: 120, DESCRIPTION: 600, POST_CHARS: 4000, REASON: 300,
  PAGE: 30, LIST: 100,
  POSTS_PER_MINUTE: 10, POSTS_PER_DAY: 200, REPORTS_PER_DAY: 20, DISCUSSIONS_PER_DAY: 20,
  INVITED_MAX: 1000, STAFF_INVITED_MAX: 60, PEOPLE_LIST: 300,
});
const TABLES = ["class_discussions", "class_discussion_members", "class_discussion_posts", "class_discussion_attachments", "class_discussion_reports", "class_discussion_reads"];
const STAFF_ROLES = new Set(["Teacher", "Supervisor", "Manager"]);

class DiscussionError extends Error {
  constructor(status, message, code = null) { super(message); this.status = status; this.code = code; }
}
const refuse = (status, message, code) => { throw new DiscussionError(status, message, code); };
const UNAVAILABLE = "That discussion isn't available.";

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });
// Both migrations (2027-02-15 and 2027-02-17, which adds parents) must have run: until then nothing shows.
const reopenReady = (db) => alreadyThere(db, { columns: [["class_discussion_members", "reopened_at"]] });
const ready = (db) => alreadyThere(db, { tables: TABLES, columns: [["class_discussions", "parents_join"], ["class_discussion_posts", "author_child_id"]] });
const toId = (value) => {
  const raw = String(Array.isArray(value) ? value[0] : (value ?? "")).trim();
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 && id < 2147483647 ? id : null;
};
const ids = (list) => [...new Set([].concat(list || []).map(toId).filter(Boolean))];

// Plain text only: control characters out, spaces tidied, never HTML (everything is drawn with textContent).
// Emoji are text like any other: they are four bytes in UTF-8 and two units in a JavaScript string, so length is counted in characters
// (code points) and a cut never lands inside one (a half emoji would turn into a replacement mark). The zero-width joiner stays, because
// it is what holds a family or a profession emoji together; zero-width spaces, direction marks and other invisible controls go.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const wellFormed = (value) => String(value ?? "").replace(LONE_SURROGATE, "");
// Characters (code points) in a text: what "4,000 characters" means to a person.
const countChars = (value) => { const text = String(value ?? ""); let n = 0; for (const _ of text) n += 1; return n; }; // eslint-disable-line no-unused-vars
// The first `max` characters, never cutting an emoji in half.
const clip = (value, max) => { const text = String(value ?? ""); if (text.length <= max) return text; return Array.from(text).slice(0, max).join(""); };
const cleanLine = (value, max) => clip(wellFormed(value).replace(INVISIBLE, "").replace(/\s+/g, " ").trim(), max);
const cleanText = (value, max) => clip(wellFormed(value).replace(/\r\n?/g, "\n").replace(INVISIBLE, "").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim(), max);

// "Ann R." — what a student or parent sees of another child; staff see the full name.
const shortName = (first, last) => {
  const f = cleanLine(first, 60);
  const l = cleanLine(last, 60);
  return l ? `${f} ${l.charAt(0).toUpperCase()}.`.trim() : f;
};
const fullName = (first, last) => [cleanLine(first, 60), cleanLine(last, 60)].filter(Boolean).join(" ");
const initialsOf = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => (Array.from(part)[0] || "").toUpperCase()).join("") || "?";

// ── Who is asking ──────────────────────────────────────────────────────────────────────────────
const sessionRole = require("./sessionRole");

// A member of staff (Teacher, Supervisor, Manager), the school's own account, or a Managira admin
// looking in (read and moderate, never posts). Checked against the database each time a request needs it,
// so someone put on hold or removed loses access at once.
async function staffPrincipal(db, req) {
  if (req._discStaff !== undefined) return req._discStaff;
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  let person = null;
  if (orgId && (s.userId || s.user)) {
    if (sessionRole.lookingIn(s)) {
      person = { kind: "staff", orgId, id: null, authorType: null, role: "Manager", manager: true, school: false, lookingIn: true, name: "Managira support", canPost: false };
    } else if (String(s.accountType || "").trim().toLowerCase() === "organization") {
      person = { kind: "staff", orgId, id: orgId, authorType: "school", role: "School", manager: true, school: true, lookingIn: false, name: cleanLine(s.organizationName || "The school", 160), canPost: true };
    } else {
      const userId = toId(s.userId || (s.user && s.user.user_id));
      if (userId) {
        const { rows } = await db.query(
          `SELECT user_id, first_name, last_name, account_type::text AS role, COALESCE(on_hold, FALSE) AS on_hold, removed_at
             FROM users WHERE user_id = $1 AND organization_id = $2`, [userId, orgId]);
        const row = rows[0];
        if (row && !row.on_hold && !row.removed_at && STAFF_ROLES.has(row.role)) {
          person = { kind: "staff", orgId, id: userId, authorType: "staff", role: row.role, manager: row.role === "Manager", school: false, lookingIn: false, name: fullName(row.first_name, row.last_name) || "Staff", canPost: true };
        }
      }
    }
  }
  req._discStaff = person;
  return person;
}

// Every class this person may open: all of them, or a set. A teacher's: their classes and the classes of the subjects they teach.
// A supervisor's: their own, unless a permission gives them every class (the same rule as the classroom).
async function staffReach(db, req, person) {
  if (person.manager) return { all: true, classes: null };
  if (req._discReach) return req._discReach;
  const { rows } = await db.query(
    `SELECT uc.class_id FROM user_classes uc JOIN classes c ON c.class_id = uc.class_id WHERE uc.user_id = $1 AND c.organization_id = $2
     UNION
     SELECT s.class_id FROM user_subjects us JOIN subjects s ON s.subject_id = us.subject_id WHERE us.user_id = $1 AND s.organization_id = $2 AND s.class_id IS NOT NULL`,
    [person.id, person.orgId]
  );
  let reach = { all: false, classes: new Set(rows.map((r) => Number(r.class_id))) };
  if (person.role === "Supervisor") {
    const perms = require("../middleware/permissionMiddleware");
    const who = perms.sessionActor(req);
    for (const key of require("./classScope").CLASS_VIEW_KEYS) {
      if (await perms.userHasPermission(db, who, key).catch(() => false)) { reach = { all: true, classes: null }; break; }
    }
  }
  req._discReach = reach;
  return reach;
}
const reaches = (reach, classId) => Boolean(reach && (reach.all || (reach.classes && reach.classes.has(Number(classId)))));

async function classRow(db, orgId, classId) {
  const { rows } = await db.query("SELECT class_id, class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [classId, orgId]);
  return rows[0] || null;
}

async function studentPrincipal(db, req) {
  if (req._discStudent !== undefined) return req._discStudent;
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  const studentId = toId(s.studentId);
  let person = null;
  if (orgId && studentId && s.userRole === "Student") person = await studentRow(db, orgId, studentId);
  req._discStudent = person;
  return person;
}
async function studentRow(db, orgId, studentId) {
  const { rows } = await db.query(
    "SELECT student_id, first_name, last_name, class_id, COALESCE(graduated, FALSE) AS graduated FROM students WHERE student_id = $1 AND organization_id = $2", [studentId, orgId]);
  const row = rows[0];
  if (!row || row.graduated || !row.class_id) return null;
  return { kind: "student", orgId, id: Number(row.student_id), classId: Number(row.class_id), name: shortName(row.first_name, row.last_name), fullName: fullName(row.first_name, row.last_name) };
}

// A parent and one of their own children (guardian_students: parent profile to student, nothing else).
async function guardianChild(db, req, studentId) {
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  const guardianId = toId(s.guardianId);
  const child = toId(studentId);
  if (!orgId || !guardianId || !child || s.userRole !== "Guardian") return null;
  const { rows } = await db.query(
    `SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id
      WHERE gs.guardian_id = $1 AND gs.student_id = $2 AND s.organization_id = $3`, [guardianId, child, orgId]);
  if (!rows[0]) return null;
  const student = await studentRow(db, orgId, child);
  return student ? { guardianId, student } : null;
}

// ── Reading one discussion ────────────────────────────────────────────────────────────────────
// One read for the discussion and, for a student, their own membership row (`member_state`): a poll is five queries, not six.
async function loadDiscussion(db, orgId, discussionId, studentId = null) {
  const id = toId(discussionId);
  if (!id) return null;
  const { rows } = await db.query(
    `SELECT d.*, m.state AS member_state, ((to_jsonb(m)->>'reopened_at') IS NOT NULL) AS member_reopened FROM class_discussions d
       LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = $3
      WHERE d.discussion_id = $1 AND d.organization_id = $2`, [id, orgId, studentId || 0]);
  return rows[0] || null;
}
async function memberState(db, discussionId, type, personId) {
  const { rows } = await db.query("SELECT state FROM class_discussion_members WHERE discussion_id = $1 AND person_type = $2 AND person_id = $3", [discussionId, type, personId]);
  return rows[0] ? rows[0].state : null;
}
// Whether a closed discussion was reopened for this person (a mark on their member row; read through to_jsonb so code runs before
// the migration adds the column).
async function reopenedFor(db, discussionId, type, personId) {
  const { rows } = await db.query(
    "SELECT ((to_jsonb(m)->>'reopened_at') IS NOT NULL AND m.state <> 'removed') AS yes FROM class_discussion_members m WHERE m.discussion_id = $1 AND m.person_type = $2 AND m.person_id = $3", [discussionId, type, personId]);
  return Boolean(rows[0] && rows[0].yes);
}
// How many people a closed discussion is reopened for (active members with the mark).
async function reopenedCount(db, discussionId) {
  const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM class_discussion_members m WHERE m.discussion_id = $1 AND m.state = 'active' AND (to_jsonb(m)->>'reopened_at') IS NOT NULL", [discussionId]);
  return rows[0].n;
}
// Whether a student may read a discussion (their class, invited or class-wide, not removed). Returns their state or null.
async function studentState(db, student, discussion) {
  if (!student || Number(discussion.class_id) !== Number(student.classId) || Number(discussion.organization_id) !== Number(student.orgId)) return null;
  const state = discussion.member_state !== undefined && Number(discussion.member_state_for) === Number(student.id) ? discussion.member_state : await memberState(db, discussion.discussion_id, "student", student.id);
  if (discussion.audience === "class") return state === "removed" ? null : (state || "active");
  return state === "active" || state === "muted" ? state : null;
}

// What a person may do in a discussion: { role, discussion, person, canPost, canModerate, mutedNote }. Anything else refuses
// with "That discussion isn't available." (404) so nobody learns which numbers exist.
async function accessFor(db, req, discussionId, kind, { studentId = null } = {}) {
  if (!(await ready(db))) refuse(404, UNAVAILABLE);
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  if (!orgId || !featureOn(orgId)) refuse(404, UNAVAILABLE);
  // The student asking (or the parent's child) is known from the session before the discussion is read, so the membership comes with it.
  const asking = kind === "student" ? toId(s.studentId) : null;
  const discussion = await loadDiscussion(db, orgId, discussionId, asking);
  if (!discussion) refuse(404, UNAVAILABLE);
  if (asking) discussion.member_state_for = asking;
  const open = discussion.status === "open";

  if (kind === "staff") {
    const person = await staffPrincipal(db, req);
    if (!person) refuse(403, UNAVAILABLE);
    if (!reaches(await staffReach(db, req, person), discussion.class_id)) refuse(404, UNAVAILABLE);
    if (!(await classSettings.discussionsOn(db, orgId, discussion.class_id, "staff"))) refuse(404, UNAVAILABLE, "off");
    // Closed: a colleague invited to it posts only if it was reopened for them (the school's own account and managers reopen it for everyone).
    const reopened = !open && person.authorType === "staff" ? await reopenedFor(db, discussion.discussion_id, "staff", person.id) : false;
    return { role: "moderator", discussion, person, canModerate: true, reopened, canPost: (open || reopened) && person.canPost };
  }
  if (kind === "student") {
    const person = await studentPrincipal(db, req);
    const state = person && await studentState(db, person, discussion);
    if (!state) refuse(404, UNAVAILABLE);
    if (!(await classSettings.discussionsOn(db, orgId, discussion.class_id, "students"))) refuse(404, UNAVAILABLE, "off");
    const reopened = !open && Boolean(discussion.member_reopened);
    return { role: "student", discussion, person, canModerate: false, reopened, canPost: (open || reopened) && discussion.allow_replies && state !== "muted", muted: state === "muted" };
  }
  if (kind === "parent") {
    // A parent takes part only where the teacher included parents, through a child of theirs who is in it.
    if (!discussion.parents_join) refuse(404, UNAVAILABLE);
    const found = await parentChildren(db, req, discussion);
    if (!found || !found.children.length || found.state === "removed") refuse(404, UNAVAILABLE);
    if (!(await classSettings.discussionsOn(db, orgId, discussion.class_id, "parents"))) refuse(404, UNAVAILABLE, "off");
    // A child named in the address must be one who is in this discussion (the child's own page lists only theirs).
    const wanted = toId(studentId);
    const child = found.children.find((c) => c.id === wanted) || (wanted ? null : found.children[0]);
    if (!child) refuse(404, UNAVAILABLE);
    const muted = found.state === "muted";
    const reopened = !open && found.reopened;
    return {
      role: "parent", discussion, canModerate: false, muted, reopened,
      person: { kind: "guardian", orgId, id: found.guardianId, children: found.children, child, name: `Parent of ${child.name}` },
      canPost: (open || reopened) && discussion.allow_replies && !muted,
    };
  }
  return refuse(403, UNAVAILABLE);
}

// A parent's own children who are in this discussion (their class, invited or class-wide, not removed), and the parent's own
// state in it (muted or removed). null when this isn't a signed-in parent of this school.
async function parentChildren(db, req, discussion) {
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  const guardianId = toId(s.guardianId);
  if (!orgId || !guardianId || s.userRole !== "Guardian" || Number(discussion.organization_id) !== orgId) return null;
  const { rows } = await db.query(
    `SELECT st.student_id, st.first_name, st.last_name, m.state AS student_state,
            (SELECT g.state FROM class_discussion_members g WHERE g.discussion_id = $4 AND g.person_type = 'guardian' AND g.person_id = $1) AS guardian_state,
            (SELECT (to_jsonb(g)->>'reopened_at') IS NOT NULL FROM class_discussion_members g WHERE g.discussion_id = $4 AND g.person_type = 'guardian' AND g.person_id = $1) AS guardian_reopened
       FROM guardian_students gs JOIN students st ON st.student_id = gs.student_id AND st.organization_id = $2
       LEFT JOIN class_discussion_members m ON m.discussion_id = $4 AND m.person_type = 'student' AND m.person_id = st.student_id
      WHERE gs.guardian_id = $1 AND st.class_id = $3 AND NOT COALESCE(st.graduated, FALSE)
      ORDER BY LOWER(st.first_name), st.student_id`, [guardianId, orgId, discussion.class_id, discussion.discussion_id]);
  const children = rows.filter((r) => (discussion.audience === "class" ? r.student_state !== "removed" : r.student_state === "active" || r.student_state === "muted"))
    .map((r) => ({ id: Number(r.student_id), name: shortName(r.first_name, r.last_name), fullName: fullName(r.first_name, r.last_name) }));
  return { guardianId, children, state: rows[0] ? rows[0].guardian_state : null, reopened: Boolean(rows[0] && rows[0].guardian_reopened) };
}

// The discussions a parent is in, across their children (one entry each, even with several children in the class).
// `childId` limits it to one child of theirs (the child's page lists only that child's discussions).
async function listForGuardian(db, orgId, guardianId, { q = "", childId = null } = {}) {
  if (!featureOn(orgId) || !(await ready(db))) return [];
  const only = toId(childId);
  const kids = (await db.query(
    "SELECT DISTINCT st.class_id FROM guardian_students gs JOIN students st ON st.student_id = gs.student_id AND st.organization_id = $2 WHERE gs.guardian_id = $1 AND st.class_id IS NOT NULL AND NOT COALESCE(st.graduated, FALSE) AND ($3::int IS NULL OR st.student_id = $3)",
    [guardianId, orgId, only])).rows.map((r) => Number(r.class_id));
  const on = await classSettings.discussionsOnFor(db, orgId, kids, "parents");
  const classes = kids.filter((id) => on.get(id));
  if (!classes.length) return [];
  const f = await vis.flags(db);
  const pred = vis.postPredicate(f, { role: "parent", studentId: "ch.child_id", guardianId: vis.int(guardianId), parentsSee: "all" }, { perDiscussion: true });
  const { rows } = await db.query(
    `WITH kids AS (
       SELECT st.student_id, st.class_id, st.first_name, st.last_name FROM guardian_students gs
         JOIN students st ON st.student_id = gs.student_id AND st.organization_id = $1
        WHERE gs.guardian_id = $2 AND st.class_id = ANY($3::int[]) AND NOT COALESCE(st.graduated, FALSE) AND ($5::int IS NULL OR st.student_id = $5)),
     mine AS (
       SELECT d.discussion_id, k.student_id, k.first_name, k.last_name FROM class_discussions d JOIN kids k ON k.class_id = d.class_id
         LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = k.student_id
        WHERE d.organization_id = $1 AND d.parents_join
          AND ((d.audience = 'class' AND COALESCE(m.state, 'active') <> 'removed') OR (d.audience = 'chosen' AND m.state IN ('active', 'muted'))))
     SELECT d.*, (SELECT array_agg(DISTINCT x.first_name ORDER BY x.first_name) FROM mine x WHERE x.discussion_id = d.discussion_id) AS for_children,
            v.n AS vis_count, v.last_at AS vis_last_at, v.unread AS unread,
            CASE WHEN d.audience = 'class'
                 THEN (SELECT COUNT(*) FROM students st WHERE st.organization_id = d.organization_id AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)
                          AND NOT EXISTS (SELECT 1 FROM class_discussion_members mr WHERE mr.discussion_id = d.discussion_id AND mr.person_type = 'student' AND mr.person_id = st.student_id AND mr.state = 'removed'))
                 ELSE (SELECT COUNT(*) FROM class_discussion_members mm WHERE mm.discussion_id = d.discussion_id AND mm.person_type = 'student' AND mm.state <> 'removed') END::int AS member_count,
            (SELECT COUNT(*) FROM class_discussion_members rm WHERE rm.discussion_id = d.discussion_id AND d.status = 'closed' AND rm.state = 'active' AND (to_jsonb(rm)->>'reopened_at') IS NOT NULL)::int AS reopened_count,
            (d.status = 'closed' AND (to_jsonb(gm)->>'reopened_at') IS NOT NULL AND gm.state = 'active') AS reopened_me
       FROM class_discussions d
       LEFT JOIN class_discussion_members gm ON gm.discussion_id = d.discussion_id AND gm.person_type = 'guardian' AND gm.person_id = $2
       LEFT JOIN class_discussion_reads r ON r.discussion_id = d.discussion_id AND r.person_type = 'guardian' AND r.person_id = $2
       LEFT JOIN LATERAL (SELECT MIN(x.student_id) AS child_id FROM mine x WHERE x.discussion_id = d.discussion_id) ch ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS n, MAX(p.created_at) AS last_at,
                COUNT(*) FILTER (WHERE p.post_id > COALESCE(r.last_post_id, 0) AND p.hidden_at IS NULL AND NOT (p.author_type = 'guardian' AND p.author_id = $2))::int AS unread
           FROM class_discussion_posts p WHERE p.discussion_id = d.discussion_id AND ${pred}) v ON TRUE
      WHERE d.discussion_id IN (SELECT discussion_id FROM mine) AND COALESCE(gm.state, 'active') <> 'removed'
        AND ($4::text = '%%' OR d.title ILIKE $4 ESCAPE '\\' OR d.description ILIKE $4 ESCAPE '\\')
      ORDER BY d.pinned DESC, (d.status = 'open') DESC, COALESCE(v.last_at, d.created_at) DESC, d.discussion_id DESC
      LIMIT ${LIMITS.LIST}`, [orgId, guardianId, classes, q ? likeOf(q) : "%%", only]);
  return rows.map((row) => ({ ...listRow(row, "student"), forChildren: row.for_children || [] }));
}

// The tile on a parent's pages: how many discussions they are in and how many posts are new (never throws).
async function guardianTile(db, orgId, guardianId, childId = null) {
  try {
    const list = await listForGuardian(db, orgId, guardianId, { childId });
    return { show: list.length > 0, count: list.length, unread: list.reduce((n, d) => n + d.unread, 0) };
  } catch (error) {
    console.error("[Discussions] parent tile:", error.message);
    return { show: false, count: 0, unread: 0 };
  }
}

// For a class page: the class and what this member of staff may do there (create, moderate).
async function classAccess(db, req, classId) {
  if (!(await ready(db))) refuse(404, "Discussions aren't set up for this school yet.");
  const s = (req && req.session) || {};
  const orgId = Number(s.organizationId);
  const id = toId(classId);
  if (!orgId || !id || !featureOn(orgId)) refuse(404, "Discussions aren't available.");
  const person = await staffPrincipal(db, req);
  if (!person) refuse(403, "You can't open discussions.");
  const cls = await classRow(db, orgId, id);
  if (!cls || !reaches(await staffReach(db, req, person), id)) refuse(403, "You don't have access to this class.");
  if (!(await classSettings.discussionsOn(db, orgId, id, "staff"))) refuse(404, "Discussions are off for this class.", "off");
  return { person, cls, orgId };
}

// ── Lists ─────────────────────────────────────────────────────────────────────────────────────
const likeOf = (q) => `%${clip(wellFormed(q).trim(), 60).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

function listRow(row, role) {
  const out = {
    id: Number(row.discussion_id), classId: Number(row.class_id), title: row.title, description: row.description || "",
    status: row.status, pinned: Boolean(row.pinned), audience: row.audience, allowFiles: Boolean(row.allow_files), allowReplies: Boolean(row.allow_replies), parentsJoin: Boolean(row.parents_join),
    createdBy: row.created_by_name || "", createdAt: row.created_at, lastPostAt: (row.vis_count !== undefined ? row.vis_last_at : row.last_post_at) || row.created_at,
    postCount: Number(row.vis_count !== undefined ? row.vis_count : row.post_count) || 0, unread: Number(row.unread) || 0, members: Number(row.member_count) || 0,
    closedAt: row.closed_at || null, closedBy: row.closed_by_name || null,
    reopenedCount: Number(row.reopened_count) || 0, reopenedForMe: Boolean(row.reopened_me),
  };
  if (role === "moderator") { out.openReports = Number(row.open_reports) || 0; out.hiddenPosts = Number(row.hidden_posts) || 0; out.className = row.class_name || undefined; }
  return out;
}

// A class's discussions for staff: pinned first, open before closed, then the latest talk.
async function listForStaff(db, access, { q = "", status = "" } = {}) {
  const { person } = access;
  const readerType = person.authorType === "school" ? "school" : "staff";
  const f = await vis.flags(db);
  const { rows } = await db.query(
    `SELECT d.*,
            (SELECT COUNT(*) FROM class_discussion_posts p WHERE p.discussion_id = d.discussion_id AND p.post_id > COALESCE(r.last_post_id, 0)${f.del ? " AND p.deleted_at IS NULL" : ""}
                AND NOT (p.author_type = $4 AND p.author_id = $5))::int AS unread,
            (SELECT COUNT(*) FROM class_discussion_reports rp WHERE rp.discussion_id = d.discussion_id AND rp.resolved_at IS NULL)::int AS open_reports,
            (SELECT COUNT(*) FROM class_discussion_members rm WHERE rm.discussion_id = d.discussion_id AND d.status = 'closed' AND rm.state = 'active' AND (to_jsonb(rm)->>'reopened_at') IS NOT NULL)::int AS reopened_count,
            (SELECT COUNT(*) FROM class_discussion_posts hp WHERE hp.discussion_id = d.discussion_id AND hp.hidden_at IS NOT NULL)::int AS hidden_posts,
            CASE WHEN d.audience = 'class'
                 THEN (SELECT COUNT(*) FROM students st WHERE st.organization_id = d.organization_id AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)
                          AND NOT EXISTS (SELECT 1 FROM class_discussion_members mr WHERE mr.discussion_id = d.discussion_id AND mr.person_type = 'student' AND mr.person_id = st.student_id AND mr.state = 'removed'))
                 ELSE (SELECT COUNT(*) FROM class_discussion_members mm WHERE mm.discussion_id = d.discussion_id AND mm.person_type = 'student' AND mm.state <> 'removed') END::int AS member_count
       FROM class_discussions d
       LEFT JOIN class_discussion_reads r ON r.discussion_id = d.discussion_id AND r.person_type = $6 AND r.person_id = $5
      WHERE d.organization_id = $1 AND d.class_id = $2
        AND ($3::text = '' OR d.status = $3)
        AND ($7::text = '%%' OR d.title ILIKE $7 ESCAPE '\\' OR d.description ILIKE $7 ESCAPE '\\')
      ORDER BY d.pinned DESC, (d.status = 'open') DESC, COALESCE(d.last_post_at, d.created_at) DESC, d.discussion_id DESC
      LIMIT ${LIMITS.LIST}`,
    [person.orgId, access.cls.class_id, status === "open" || status === "closed" ? status : "", person.authorType || "none", person.id || 0, readerType, q ? likeOf(q) : "%%"]
  );
  return rows.map((row) => listRow(row, "moderator"));
}

// The discussions a student (or, for a parent, their child) may read in their class, with what is new.
// `light` leaves out the member count (a tile only needs how many discussions and how many posts are new).
async function listForStudent(db, student, { q = "", readerType = "student", readerId = null, viewerIsStudent = true, light = false } = {}) {
  const memberCount = light ? "0" : `CASE WHEN d.audience = 'class'
                 THEN (SELECT COUNT(*) FROM students st WHERE st.organization_id = d.organization_id AND st.class_id = d.class_id AND NOT COALESCE(st.graduated, FALSE)
                          AND NOT EXISTS (SELECT 1 FROM class_discussion_members mr WHERE mr.discussion_id = d.discussion_id AND mr.person_type = 'student' AND mr.person_id = st.student_id AND mr.state = 'removed'))
                 ELSE (SELECT COUNT(*) FROM class_discussion_members mm WHERE mm.discussion_id = d.discussion_id AND mm.person_type = 'student' AND mm.state <> 'removed') END`;
  const f = await vis.flags(db);
  const pred = vis.postPredicate(f, { role: "student", studentId: vis.int(student.id) });
  const { rows } = await db.query(
    `SELECT d.*,
            v.n AS vis_count, v.last_at AS vis_last_at, v.unread AS unread,
            ${memberCount}::int AS member_count,
            (SELECT COUNT(*) FROM class_discussion_members rm WHERE rm.discussion_id = d.discussion_id AND d.status = 'closed' AND rm.state = 'active' AND (to_jsonb(rm)->>'reopened_at') IS NOT NULL)::int AS reopened_count,
            (d.status = 'closed' AND (to_jsonb(m)->>'reopened_at') IS NOT NULL AND m.state = 'active') AS reopened_me
       FROM class_discussions d
       LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = $3
       LEFT JOIN class_discussion_reads r ON r.discussion_id = d.discussion_id AND r.person_type = $4 AND r.person_id = $5
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS n, MAX(p.created_at) AS last_at,
                COUNT(*) FILTER (WHERE p.post_id > COALESCE(r.last_post_id, 0) AND p.hidden_at IS NULL AND NOT (p.author_type = 'student' AND p.author_id = $3 AND $6::boolean))::int AS unread
           FROM class_discussion_posts p WHERE p.discussion_id = d.discussion_id AND ${pred}) v ON TRUE
      WHERE d.organization_id = $1 AND d.class_id = $2
        AND ((d.audience = 'class' AND COALESCE(m.state, 'active') <> 'removed') OR (d.audience = 'chosen' AND m.state IN ('active', 'muted')))
        AND ($7::text = '%%' OR d.title ILIKE $7 ESCAPE '\\' OR d.description ILIKE $7 ESCAPE '\\')
      ORDER BY d.pinned DESC, (d.status = 'open') DESC, COALESCE(v.last_at, d.created_at) DESC, d.discussion_id DESC
      LIMIT ${LIMITS.LIST}`,
    [student.orgId, student.classId, student.id, readerType, readerId || student.id, viewerIsStudent, q ? likeOf(q) : "%%"]
  );
  return rows.map((row) => listRow(row, "student"));
}

// For the tile on a student's dashboard or a child's page: how many discussions and how many new posts (never throws).
async function tileFor(db, student, { audience = "students", readerType = "student", readerId = null } = {}) {
  try {
    if (!student || !featureOn(student.orgId) || !(await ready(db))) return { show: false, count: 0, unread: 0 };
    if (!(await classSettings.discussionsOn(db, student.orgId, student.classId, audience))) return { show: false, count: 0, unread: 0 };
    const list = await listForStudent(db, student, { readerType, readerId, viewerIsStudent: audience === "students", light: true });
    return { show: list.length > 0, count: list.length, unread: list.reduce((n, d) => n + d.unread, 0) };
  } catch (error) {
    console.error("[Discussions] tile:", error.message);
    return { show: false, count: 0, unread: 0 };
  }
}

// A student's bell, built when asked: discussions they were invited to in the last two weeks (never one line per post).
async function bellItemsForStudent(db, orgId, studentId) {
  try {
    if (!featureOn(orgId) || !(await ready(db))) return [];
    const student = await studentRow(db, orgId, studentId);
    if (!student || !(await classSettings.discussionsOn(db, orgId, student.classId, "students"))) return [];
    const all = await listForStudent(db, student);
    const list = all.filter((d) => d.status === "open" && Date.now() - new Date(d.createdAt).getTime() < 14 * 86400000);
    const invited = list.slice(0, 5).map((d) => ({
      id: `student-discussion-${d.id}`, type: "discussion_invited", title: `You're invited: ${d.title}`,
      body: `${d.createdBy ? `From ${d.createdBy}` : "From your class"} · open Discussions to join in.`,
      link: `/student/discussions?open=${d.id}`, created_at: new Date(d.createdAt).toISOString(),
    }));
    // A closed discussion a teacher reopened just for this student (their own mark; closing it again ends it).
    const reopened = all.filter((d) => d.status === "closed" && d.reopenedForMe).slice(0, 5).map((d) => ({
      id: `student-discussion-reopened-${d.id}`, type: "discussion_reopened", title: `Reopened for you: ${d.title}`,
      body: "You can post in this discussion again.", link: `/student/discussions?open=${d.id}`, created_at: new Date(d.lastPostAt || d.createdAt).toISOString(),
    }));
    return [...reopened, ...invited];
  } catch (error) {
    console.error("[Discussions] student bell:", error.message);
    return [];
  }
}

// ── Posts ─────────────────────────────────────────────────────────────────────────────────────
const excerpt = (text) => cleanLine(text, 140);

// The posts of one discussion as the viewer may see them. A hidden post never carries its words or files to a student or
// parent; staff get both, with who hid it and why. `urlFor(attachment, thumb)` builds the file's address for this viewer.
async function presentPosts(db, access, rows, { urlFor, view = null } = {}) {
  if (!rows.length) return [];
  const staff = access.role === "moderator";
  const f = await vis.flags(db);
  const vview = vis.viewerOf(access);
  const pred = vis.postPredicate(f, vview, { others: view ? view.others : null });
  // A post its author deleted: staff read it greyed; everyone else only learns it is gone (a poll's note), never its words.
  const gone = (r) => f.del && r.deleted_at;
  const postIds = rows.filter((r) => staff || !gone(r)).map((r) => Number(r.post_id));
  const replyIds = [...new Set(rows.filter((r) => staff || !gone(r)).map((r) => Number(r.reply_to)).filter(Boolean))];
  const mineIds = rows.filter((r) => !gone(r) && r.in_window && r.author_type === (vview.role === "student" ? "student" : vview.role === "parent" ? "guardian" : access.person.authorType) && Number(r.author_id) === Number(access.person.id)).map((r) => Number(r.post_id));
  const audienceIds = staff ? [...new Set(rows.map((r) => Number(r.audience_student_id)).filter(Boolean))] : [];
  const [attachments, replied, school, repliedTo, audienceNames] = await Promise.all([
    postIds.length ? db.query("SELECT * FROM class_discussion_attachments WHERE post_id = ANY($1::int[]) AND discussion_id = $2 ORDER BY attachment_id", [postIds, access.discussion.discussion_id]) : Promise.resolve({ rows: [] }),
    replyIds.length
      ? db.query(
        `${POST_SELECT} WHERE p.post_id = ANY($1::int[]) AND p.discussion_id = $2 AND ${pred}`, [replyIds, access.discussion.discussion_id])
      : Promise.resolve({ rows: [] }),
    rows.some((r) => r.author_type === "school") ? db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [access.discussion.organization_id]) : Promise.resolve({ rows: [] }),
    // Which of the viewer's own recent posts already have a reply (a post with one can't be deleted).
    mineIds.length ? db.query("SELECT DISTINCT reply_to FROM class_discussion_posts WHERE reply_to = ANY($1::int[])" + (f.del ? " AND deleted_at IS NULL" : ""), [mineIds]) : Promise.resolve({ rows: [] }),
    audienceIds.length ? db.query("SELECT student_id, first_name, last_name FROM students WHERE student_id = ANY($1::int[]) AND organization_id = $2", [audienceIds, access.discussion.organization_id]) : Promise.resolve({ rows: [] }),
  ]);
  const hasReply = new Set(repliedTo.rows.map((r) => Number(r.reply_to)));
  const audienceName = new Map(audienceNames.rows.map((r) => [Number(r.student_id), fullName(r.first_name, r.last_name)]));
  const schoolName = cleanLine((school.rows[0] && school.rows[0].organization_name) || "The school", 160);
  const filesBy = new Map();
  attachments.rows.forEach((a) => { if (!filesBy.has(a.post_id)) filesBy.set(a.post_id, []); filesBy.get(a.post_id).push(a); });
  // Staff see everyone's full name; a student or parent sees another child as "First L.".
  // A parent is "Parent of Maya J." to students and other parents (never their own name or details); staff see the parent's own name.
  const nameOf = (row) => {
    if (row.author_type === "school") return schoolName;
    if (row.author_type === "student") return (staff ? fullName(row.s_first, row.s_last) : shortName(row.s_first, row.s_last)) || "Former student";
    if (row.author_type === "guardian") return staff ? (fullName(row.g_first, row.g_last) || "A parent") : `Parent of ${shortName(row.c_first, row.c_last) || "a student"}`;
    return fullName(row.u_first, row.u_last) || "Staff";
  };
  const quoteBy = new Map(replied.rows.map((r) => [Number(r.post_id), {
    id: Number(r.post_id), author: nameOf(r), text: r.hidden_at && !staff ? "" : excerpt(r.body), hidden: Boolean(r.hidden_at) && !staff ? true : Boolean(r.hidden_at),
  }]));
  // A reply to a post this viewer can't see (not yet, by this discussion's rules) shows why instead of the words.
  const restricted = { id: 0, author: "", text: "", hidden: true, restricted: view ? vis.quoteReason(view) : "Not shown to you" };
  const viewer = access.role === "student" ? { type: "student", id: access.person.id } : access.role === "moderator" ? { type: access.person.authorType, id: access.person.id } : access.role === "parent" ? { type: "guardian", id: access.person.id } : { type: "none", id: 0 };
  return rows.map((r) => {
    const name = nameOf(r);
    if (gone(r) && !staff) return { id: Number(r.post_id), deleted: true };
    const base = {
      id: Number(r.post_id), at: r.created_at, author: name, authorRole: r.author_type === "student" ? "student" : r.author_type === "guardian" ? "parent" : "staff",
      authorNote: staff && r.author_type === "guardian" ? `Parent of ${fullName(r.c_first, r.c_last) || "a student"}` : undefined,
      initials: r.author_type === "guardian" ? `${(shortName(r.c_first, r.c_last) || "?").charAt(0).toUpperCase()}P` : initialsOf(name),
      mine: r.author_type === viewer.type && Number(r.author_id) === Number(viewer.id),
      authorId: staff && r.author_type === "student" ? Number(r.author_id) : undefined,
      replyTo: r.reply_to ? (quoteBy.get(Number(r.reply_to)) || (staff ? null : { ...restricted, id: Number(r.reply_to) })) : null,
    };
    if (!gone(r) && mineIds.includes(Number(r.post_id)) && !hasReply.has(Number(r.post_id))) base.canDelete = true;
    if (r.audience_student_id) {
      if (staff) { base.audience = { studentId: Number(r.audience_student_id), name: audienceName.get(Number(r.audience_student_id)) || "a student" }; }
      else base.audience = { studentId: Number(r.audience_student_id), name: "you" };
    }
    if (gone(r)) base.deleted = true;
    if (r.hidden_at && !staff) return { ...base, hidden: true, body: "", files: [], replyTo: null };
    const out = {
      ...base, hidden: Boolean(r.hidden_at), body: r.body || "",
      files: (filesBy.get(r.post_id) || []).map((a) => ({
        id: Number(a.attachment_id), kind: a.kind, name: a.file_name, type: a.content_type, size: Number(a.size_bytes) || 0, width: a.width, height: a.height,
        url: urlFor(a, false), thumb: a.thumb_key ? urlFor(a, true) : null,
      })),
    };
    if (staff) {
      out.reports = Number(r.report_count) || 0;
      if (r.hidden_at) out.hiddenInfo = { by: r.hidden_by_name || "", at: r.hidden_at, reason: r.hidden_reason || "" };
    }
    return out;
  });
}

const POST_SELECT = `SELECT p.*, (p.created_at > NOW() - INTERVAL '2 hours') AS in_window, s.first_name AS s_first, s.last_name AS s_last, u.first_name AS u_first, u.last_name AS u_last,
            g.first_name AS g_first, g.last_name AS g_last, c.first_name AS c_first, c.last_name AS c_last
     FROM class_discussion_posts p
     LEFT JOIN students s ON p.author_type = 'student' AND s.student_id = p.author_id AND s.organization_id = p.organization_id
     LEFT JOIN users u ON p.author_type = 'staff' AND u.user_id = p.author_id AND u.organization_id = p.organization_id
     LEFT JOIN guardian_profiles g ON p.author_type = 'guardian' AND g.guardian_id = p.author_id AND g.organization_id = p.organization_id
     LEFT JOIN students c ON p.author_type = 'guardian' AND c.student_id = p.author_child_id AND c.organization_id = p.organization_id`;

// One page of posts: the newest 30 (or the 30 before `before`), or what is new after `after` and what changed since `since`
// (a post hidden or shown again). Reading the newest part marks the discussion read for this person.
async function postsPage(db, access, { before = null, after = null, since = null, limit = LIMITS.PAGE, urlFor, markRead = true } = {}) {
  const id = access.discussion.discussion_id;
  const take = Math.max(1, Math.min(Number(limit) || LIMITS.PAGE, 100));
  const f = await vis.flags(db);
  const viewer = vis.viewerOf(access);
  // What this person may see of other people's posts right now (one small query only when it depends on their own posts or grade).
  const view = viewer.role === "moderator" ? null : await vis.viewState(db, f, access);
  const pred = vis.postPredicate(f, viewer, { others: view ? view.others : null });
  const predGone = vis.postPredicate(f, viewer, { others: view ? view.others : null, withDeleted: true });
  let rows;
  let more = false;
  if (after !== null) {
    const sinceDate = since ? new Date(Number(since)) : null;
    const valid = sinceDate && Number.isFinite(sinceDate.getTime());
    ({ rows } = await db.query(
      `${POST_SELECT} WHERE p.discussion_id = $1 AND (p.post_id > $2 ${valid ? "OR p.updated_at > $3" : ""}) AND ${valid ? predGone : pred} ORDER BY p.post_id ASC LIMIT 101`,
      valid ? [id, after, sinceDate] : [id, after]));
    more = rows.length > 100;
    rows = rows.slice(0, 100);
  } else {
    ({ rows } = await db.query(
      `${POST_SELECT} WHERE p.discussion_id = $1 ${before ? "AND p.post_id < $3" : ""} AND ${pred} ORDER BY p.post_id DESC LIMIT $2`,
      before ? [id, take + 1, before] : [id, take + 1]));
    more = rows.length > take;
    rows = rows.slice(0, take).reverse();
  }
  const posts = await presentPosts(db, access, rows, { urlFor, view });
  const newest = rows.length ? Math.max(...rows.filter((r) => !(f.del && r.deleted_at)).map((r) => Number(r.post_id)), 0) : 0;
  // On opening: what this person had read before now, so the page can mark what is new ("New" beside those posts).
  let lastRead;
  if (markRead && before === null && after === null) {
    const reader = readerOf(access);
    const seen = reader.id ? await db.query("SELECT last_post_id FROM class_discussion_reads WHERE discussion_id = $1 AND person_type = $2 AND person_id = $3", [id, reader.type, reader.id]) : { rows: [] };
    lastRead = seen.rows[0] ? Number(seen.rows[0].last_post_id) : 0;
  }
  if (markRead && before === null && newest) await markReadFor(db, access, newest);
  const { rows: clock } = await db.query("SELECT (extract(epoch FROM now()) * 1000)::bigint AS now");
  const out = { posts, more, now: Number(clock[0].now), lastRead };
  if (view) out.view = { others: view.others, mode: view.mode, from: view.from, parentsSee: view.parentsSee, note: vis.reasonText(view, access.role) };
  return out;
}

function readerOf(access) {
  if (access.role === "moderator") return { type: access.person.authorType === "school" ? "school" : "staff", id: access.person.id };
  if (access.role === "student") return { type: "student", id: access.person.id };
  return { type: "guardian", id: access.person.id };
}
async function markReadFor(db, access, lastPostId) {
  const reader = readerOf(access);
  if (!reader.id) return;
  await db.query(
    `INSERT INTO class_discussion_reads (discussion_id, person_type, person_id, organization_id, last_post_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (discussion_id, person_type, person_id) DO UPDATE SET last_post_id = GREATEST(class_discussion_reads.last_post_id, EXCLUDED.last_post_id), updated_at = NOW()
     WHERE class_discussion_reads.last_post_id < EXCLUDED.last_post_id`,
    [access.discussion.discussion_id, reader.type, reader.id, access.discussion.organization_id, lastPostId]
  );
}

// A discussion as its header shows it (status, options, who it's for), with the viewer's own rights.
async function detail(db, access, extra = {}) {
  const d = access.discussion;
  const { rows } = await db.query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [d.class_id, d.organization_id]);
  const base = {
    id: Number(d.discussion_id), classId: Number(d.class_id), className: rows[0] ? rows[0].class_name : "", title: d.title, description: d.description || "",
    status: d.status, pinned: Boolean(d.pinned), audience: d.audience, allowFiles: Boolean(d.allow_files), allowReplies: Boolean(d.allow_replies), parentsJoin: Boolean(d.parents_join),
    createdBy: d.created_by_name || "", createdAt: d.created_at, closedAt: d.closed_at, closedBy: d.closed_by_name || null,
    canPost: Boolean(access.canPost), canModerate: Boolean(access.canModerate), role: access.role, muted: Boolean(access.muted),
    canReport: access.role === "student" || access.role === "parent",
    reopened: { forMe: Boolean(access.reopened), count: 0, canChoose: false },
    children: access.role === "parent" ? access.person.children.map((c) => ({ id: c.id, name: c.name })) : undefined,
    childId: access.role === "parent" ? access.person.child.id : undefined,
    limits: { chars: LIMITS.POST_CHARS, files: files.MAX_FILES, fileMb: files.MAX_FILE_MB, postMb: Math.round(files.MAX_POST_BYTES / 1048576), endings: files.ALLOWED_ENDINGS },
    ...extra,
  };
  // A graded discussion (feature discussion_grading): staff see how many are graded; a student sees only their own progress.
  const grading = require("./discussionGrading");
  if (access.role === "moderator") base.grading = await grading.headerFor(db, access).catch(() => null);
  else if (access.role === "student") base.progress = await grading.progressFor(db, d, access.person.id).catch(() => null);
  // Who sees what: staff get the choices; a student or parent gets what applies to them now and the words for it.
  const f = await vis.flags(db);
  base.deleteMinutes = 120;
  base.visibilityReady = Boolean(f.vis);
  if (access.role === "moderator") {
    base.visibility = { studentsSee: f.vis && d.students_see ? d.students_see : "always", studentsSeeFrom: d.students_see_from || null, parentsSee: f.vis && d.parents_see ? d.parents_see : "all" };
  } else {
    const view = await vis.viewState(db, f, access);
    base.view = { others: view.others, mode: view.mode, from: view.from, parentsSee: view.parentsSee, note: vis.reasonText(view, access.role) };
  }
  if (d.status === "closed") {
    base.reopened.count = await reopenedCount(db, d.discussion_id);
    if (access.canModerate) base.reopened.canChoose = await reopenReady(db);
  }
  if (access.canModerate) {
    const counts = await db.query(
      `SELECT (SELECT COUNT(*) FROM class_discussion_reports WHERE discussion_id = $1 AND resolved_at IS NULL)::int AS reports,
              (SELECT COUNT(*) FROM class_discussion_posts WHERE discussion_id = $1 AND hidden_at IS NOT NULL)::int AS hidden`, [d.discussion_id]);
    base.attention = { reports: counts.rows[0].reports, hidden: counts.rows[0].hidden };
  }
  return base;
}

// What needs a teacher's eye: posts reported and not looked at, and posts hidden (most recent first, at most 10 each).
async function attention(db, access) {
  if (!access.canModerate) return { reported: [], hidden: [] };
  const id = access.discussion.discussion_id;
  const { rows } = await db.query(
    `${POST_SELECT} WHERE p.discussion_id = $1 AND (p.hidden_at IS NOT NULL OR EXISTS (SELECT 1 FROM class_discussion_reports rp WHERE rp.post_id = p.post_id AND rp.resolved_at IS NULL))
      ORDER BY COALESCE(p.hidden_at, p.created_at) DESC LIMIT 20`, [id]);
  const posts = await presentPosts(db, access, rows, { urlFor: () => "" });
  const reportsBy = (await db.query(
    `SELECT post_id, COUNT(*)::int AS n FROM class_discussion_reports WHERE discussion_id = $1 AND resolved_at IS NULL GROUP BY post_id`, [id])).rows;
  const open = new Map(reportsBy.map((r) => [Number(r.post_id), r.n]));
  const brief = (p) => ({ id: p.id, author: p.author, at: p.at, text: excerpt(p.body), files: (p.files || []).length, hidden: p.hidden, hiddenInfo: p.hiddenInfo || null, reports: open.get(p.id) || 0 });
  return {
    reported: posts.filter((p) => open.get(p.id)).map(brief).slice(0, 10),
    hidden: posts.filter((p) => p.hidden).map(brief).slice(0, 10),
  };
}

// ── Writing ───────────────────────────────────────────────────────────────────────────────────
const authorOf = (access) => (access.role === "student" ? { type: "student", id: access.person.id } : access.role === "parent" ? { type: "guardian", id: access.person.id } : { type: access.person.authorType, id: access.person.id });

// Too many posts: 10 a minute and 200 a day per person. Counted inside the saving transaction (one at a time per person).
async function assertRate(client, orgId, author) {
  const { rows } = await client.query(
    `SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 minute')::int AS minute, COUNT(*)::int AS day
       FROM class_discussion_posts WHERE organization_id = $1 AND author_type = $2 AND author_id = $3 AND created_at > NOW() - INTERVAL '1 day'`,
    [orgId, author.type, author.id]);
  if (rows[0].minute >= LIMITS.POSTS_PER_MINUTE) refuse(429, "You're posting quickly. Wait a moment and try again.", "rate");
  if (rows[0].day >= LIMITS.POSTS_PER_DAY) refuse(429, "That's the most posts for one day. Try again tomorrow.", "rate-day");
}

async function withClient(db, fn) {
  const client = await db.connect();
  try { return await fn(client); } finally { client.release(); }
}

// A new post: text and/or files (already read by multer: { originalname, buffer }).
async function addPost(db, access, { body = "", replyTo = null, uploads = [], uploadIds = [], childId = null, audienceStudentId = null } = {}) {
  const d = access.discussion;
  const direct = require("./discussionUploads");
  const f = await vis.flags(db);
  if (d.status !== "open" && !access.reopened) refuse(409, "This discussion is closed.", "closed");
  if (!access.canPost) refuse(403, access.muted ? "A teacher has paused your posting in this discussion." : "You can't post in this discussion.", "cannot-post");
  const text = cleanText(body, LIMITS.POST_CHARS);
  const list = (uploads || []).filter(Boolean);
  const wanted = [...new Set([].concat(uploadIds || []).map(toId).filter(Boolean))];
  const chosen = wanted.length ? await direct.weigh(db, access, wanted) : { count: 0, bytes: 0 };
  if (!text && !list.length && !chosen.count) refuse(400, "Write something or add a file.", "empty");
  if (countChars(body) > LIMITS.POST_CHARS * 2) refuse(400, `Posts can be up to ${LIMITS.POST_CHARS} characters.`, "long");
  if ((list.length || chosen.count) && !d.allow_files) refuse(400, "Files aren't allowed in this discussion.", "no-files");
  if (chosen.bytes > direct.LIMITS.POST_BYTES) refuse(400, `Files on one post can be up to ${Math.round(direct.LIMITS.POST_BYTES / 1048576)} MB together.`, "too-big");
  if (list.length + chosen.count > files.MAX_FILES) refuse(400, `Add up to ${files.MAX_FILES} files to one post.`, "too-many-files");
  if (list.length > files.MAX_FILES) refuse(400, `Add up to ${files.MAX_FILES} files to one post.`, "too-many-files");
  if (list.reduce((n, f) => n + (f.size || (f.buffer && f.buffer.length) || 0), 0) > files.MAX_POST_BYTES) refuse(400, `Files on one post can be up to ${Math.round(files.MAX_POST_BYTES / 1048576)} MB together.`, "too-big");
  const author = authorOf(access);
  if (!author.id || !author.type) refuse(403, "You can't post in this discussion.");
  // A parent posts for one of their own children who is in the discussion ("Parent of Maya J."); a choice outside them is refused.
  let postingFor = null;
  if (access.role === "parent") {
    postingFor = childId ? (access.person.children.find((c) => c.id === toId(childId)) || null) : access.person.child;
    if (!postingFor) refuse(400, "Choose which of your children you are posting for.");
  }
  let reply = null;
  if (replyTo !== null && replyTo !== undefined && replyTo !== "") {
    reply = toId(replyTo);
    if (!reply) refuse(400, "That post can't be replied to.");
    // A post this person can't see, a hidden one or one its author deleted is never replied to (a teacher can show a hidden one again first).
    const viewer = vis.viewerOf(access);
    const view = viewer.role === "moderator" ? null : await vis.viewState(db, f, access);
    const pred = viewer.role === "moderator" ? (f.del ? "p.deleted_at IS NULL" : "TRUE") : vis.postPredicate(f, viewer, { others: view.others });
    const { rows } = await db.query(`SELECT p.hidden_at FROM class_discussion_posts p WHERE p.post_id = $1 AND p.discussion_id = $2 AND ${pred}`, [reply, d.discussion_id]);
    if (!rows[0] || rows[0].hidden_at) refuse(400, "That post can't be replied to.", "reply-hidden");
  }
  // A teacher's post is for everyone, or only for one student (their parents and staff see it too).
  let audience = null;
  if (audienceStudentId !== null && audienceStudentId !== undefined && audienceStudentId !== "") {
    if (access.role !== "moderator") refuse(403, "You can't send a post to one person.");
    if (!f.vis) refuse(409, "Posts to one student aren't available yet.", "not-ready");
    audience = toId(audienceStudentId);
    if (!audience) refuse(400, "Choose a student.");
    const ok = await db.query(
      `SELECT 1 FROM students st LEFT JOIN class_discussion_members m ON m.discussion_id = $1 AND m.person_type = 'student' AND m.person_id = st.student_id
        WHERE st.student_id = $2 AND st.organization_id = $3 AND st.class_id = $4 AND NOT COALESCE(st.graduated, FALSE)
          AND (($5::text = 'class' AND COALESCE(m.state, 'active') <> 'removed') OR ($5::text = 'chosen' AND m.state IN ('active', 'muted')))`,
      [d.discussion_id, audience, d.organization_id, d.class_id, d.audience]);
    if (!ok.rows[0]) refuse(400, "That student isn't in this discussion.");
  }
  // A cheap look first so a person over the limit doesn't have their pictures drawn for nothing.
  await assertRate(db, d.organization_id, author);

  const prepared = [];
  for (const upload of list) {
    const item = await files.prepare(upload);
    if (item.error) refuse(400, item.error, "bad-file");
    prepared.push(item);
  }
  const stored = prepared.length ? await files.save(d.organization_id, d.discussion_id, prepared) : [];
  try {
    return await withClient(db, async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`discussion-post:${d.organization_id}:${author.type}:${author.id}`]);
        await assertRate(client, d.organization_id, author);
        // Closed or removed while the files were on their way: re-read under the lock.
        const fresh = await client.query("SELECT status, parents_join FROM class_discussions WHERE discussion_id = $1 FOR SHARE", [d.discussion_id]);
        if (!fresh.rows[0]) refuse(409, "This discussion is closed.", "closed");
        if (fresh.rows[0].status !== "open") {
          // Closed: only someone it was reopened for may post, checked here so a close that lands while files were on their way holds.
          const memberType = access.role === "student" ? "student" : access.role === "parent" ? "guardian" : "staff";
          const mine = await client.query(
            "SELECT state, ((to_jsonb(m)->>'reopened_at') IS NOT NULL) AS reopened FROM class_discussion_members m WHERE discussion_id = $1 AND person_type = $2 AND person_id = $3", [d.discussion_id, memberType, author.id]);
          if (author.type === "school" || !mine.rows[0] || !mine.rows[0].reopened || mine.rows[0].state === "removed") refuse(409, "This discussion is closed.", "closed");
        }
        if (access.role === "parent") {
          const still = await client.query("SELECT state FROM class_discussion_members WHERE discussion_id = $1 AND person_type = 'guardian' AND person_id = $2", [d.discussion_id, author.id]);
          const state = still.rows[0] ? still.rows[0].state : null;
          if (!fresh.rows[0].parents_join || state === "muted" || state === "removed") refuse(403, "A teacher has paused your posting in this discussion.", "cannot-post");
        }
        if (access.role === "student") {
          const still = await client.query("SELECT state FROM class_discussion_members WHERE discussion_id = $1 AND person_type = 'student' AND person_id = $2", [d.discussion_id, author.id]);
          const state = still.rows[0] ? still.rows[0].state : null;
          if (state === "muted" || state === "removed" || (d.audience === "chosen" && state !== "active")) refuse(403, "A teacher has paused your posting in this discussion.", "cannot-post");
        }
        // The post being answered: held for sharing, so a delete of it that lands at the same moment waits and then sees this reply
        // (a reply arriving first wins; a delete that already happened refuses the reply).
        if (reply) {
          const target = await client.query(`SELECT hidden_at${f.del ? ", deleted_at" : ""} FROM class_discussion_posts WHERE post_id = $1 AND discussion_id = $2 FOR SHARE`, [reply, d.discussion_id]);
          if (!target.rows[0] || target.rows[0].hidden_at || target.rows[0].deleted_at) refuse(400, "That post can't be replied to.", "reply-hidden");
        }
        const inserted = await client.query(
          `INSERT INTO class_discussion_posts (discussion_id, organization_id, author_type, author_id, author_child_id, body, reply_to${audience ? ", audience_student_id" : ""}) VALUES ($1, $2, $3, $4, $5, $6, $7${audience ? ", $8" : ""}) RETURNING post_id, created_at`,
          audience ? [d.discussion_id, d.organization_id, author.type, author.id, postingFor ? postingFor.id : null, text, reply, audience]
            : [d.discussion_id, d.organization_id, author.type, author.id, postingFor ? postingFor.id : null, text, reply]);
        const postId = inserted.rows[0].post_id;
        if (wanted.length) await direct.attach(client, access, postId, wanted);
        if (stored.length) {
          await client.query(
            `INSERT INTO class_discussion_attachments (post_id, discussion_id, organization_id, kind, file_name, content_type, size_bytes, storage_key, thumb_key, width, height)
             SELECT $1, $2, $3, u.kind, u.file_name, u.content_type, u.size_bytes, u.storage_key, NULLIF(u.thumb_key, ''), u.width, u.height
               FROM unnest($4::text[], $5::text[], $6::text[], $7::int[], $8::text[], $9::text[], $10::int[], $11::int[]) AS u(kind, file_name, content_type, size_bytes, storage_key, thumb_key, width, height)`,
            [postId, d.discussion_id, d.organization_id, stored.map((f) => f.kind), stored.map((f) => f.fileName), stored.map((f) => f.contentType), stored.map((f) => f.size),
              stored.map((f) => f.key), stored.map((f) => f.thumbKey || ""), stored.map((f) => f.width), stored.map((f) => f.height)]);
        }
        await client.query("UPDATE class_discussions SET last_post_at = NOW(), post_count = post_count + 1 WHERE discussion_id = $1", [d.discussion_id]);
        await client.query("COMMIT");
        return { postId: Number(postId), at: inserted.rows[0].created_at };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    await files.discard(stored);
    throw error;
  }
}

// What a teacher did, in the activity log: who, what, why. (What children write is never copied into it.)
function record(db, req, access, { action, description, recordLabel, changed = [], why = "" }) {
  const person = access.person || {};
  const d = access.discussion || {};
  const who = person.name || "Someone";
  require("./activityLog").logOrganizationActivity({
    organizationId: d.organization_id || person.orgId,
    userId: person.authorType === "staff" ? person.id : null,
    userName: who,
    userRole: person.role || (access.role === "student" ? "Student" : access.role === "parent" ? "Parent" : null),
    actionType: action,
    moduleName: "Class discussions",
    pagePath: `/common/classDashboard/${d.class_id}/discussions/${d.discussion_id}`,
    recordType: "Discussion",
    recordId: String(d.discussion_id || ""),
    recordLabel: recordLabel || d.title || "",
    description: `${who} ${description}${why ? ` Reason: ${cleanLine(why, LIMITS.REASON)}.` : ""}`,
    changedFields: changed,
    ipAddress: req && req.ip,
  }, db).catch((error) => console.error("[Discussions] activity log:", error.message));
}

async function postOf(db, access, postId) {
  const id = toId(postId);
  if (!id) refuse(400, "Choose a post.");
  const f = await vis.flags(db);
  const viewer = vis.viewerOf(access);
  const pred = viewer.role === "moderator" ? "TRUE" : vis.postPredicate(f, viewer, { others: (await vis.viewState(db, f, access)).others });
  const { rows } = await db.query(`${POST_SELECT} WHERE p.post_id = $1 AND p.discussion_id = $2 AND ${pred}`, [id, access.discussion.discussion_id]);
  if (!rows[0]) refuse(404, "That post wasn't found.");
  return rows[0];
}
const postAuthorName = (row) => (row.author_type === "student" ? fullName(row.s_first, row.s_last) : row.author_type === "staff" ? fullName(row.u_first, row.u_last)
  : row.author_type === "guardian" ? `${fullName(row.g_first, row.g_last) || "a parent"} (parent of ${fullName(row.c_first, row.c_last) || "a student"})` : "the school") || "someone";

// A person deletes their own post: only while it has no replies and is under two hours old. Soft: the row stays (staff read it greyed),
// everyone else sees nothing, counts and grading leave it out. Race-safe: the post is locked for update, and a reply being saved at the
// same moment holds it for sharing, so a reply that gets there first wins and a delete that got there first refuses the reply.
async function deletePost(db, req, access, postId) {
  const f = await vis.flags(db);
  if (!f.del) refuse(409, "Deleting posts isn't available yet.", "not-ready");
  const id = toId(postId);
  if (!id) refuse(400, "Choose a post.");
  if (!access.canPost) refuse(403, "You can't change this discussion right now.", "cannot-post");
  const me = authorOf(access);
  const deleted = await withClient(db, async (client) => {
    await client.query("BEGIN");
    try {
      const { rows } = await client.query(
        "SELECT post_id, author_type, author_id, deleted_at, (created_at > NOW() - INTERVAL '2 hours') AS in_window FROM class_discussion_posts WHERE post_id = $1 AND discussion_id = $2 FOR UPDATE", [id, access.discussion.discussion_id]);
      const row = rows[0];
      if (!row || row.deleted_at) refuse(404, "That post wasn't found.");
      if (row.author_type !== me.type || Number(row.author_id) !== Number(me.id)) refuse(403, "You can only delete your own posts.", "not-yours");
      if (!row.in_window) refuse(409, "A post can be deleted for 2 hours after it is posted.", "late");
      const replies = await client.query("SELECT 1 FROM class_discussion_posts WHERE reply_to = $1 AND deleted_at IS NULL LIMIT 1", [id]);
      if (replies.rows[0]) refuse(409, "Someone replied to this post, so it can't be deleted.", "replied");
      await client.query("UPDATE class_discussion_posts SET deleted_at = NOW(), deleted_by_type = $2, updated_at = NOW() WHERE post_id = $1", [id, me.type]);
      await client.query("UPDATE class_discussions SET post_count = GREATEST(post_count - 1, 0) WHERE discussion_id = $1", [access.discussion.discussion_id]);
      await client.query("COMMIT");
      return id;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
  // The activity log says who deleted and where, never what was written.
  dropGradebookView(access.discussion.organization_id);
  record(db, req, access, { action: "Deleted", description: `deleted their own post in the discussion "${access.discussion.title}".`, changed: [{ field: `Post ${id}`, oldValue: "Posted", newValue: "Deleted by author" }] });
  return { postId: deleted };
}

// Hide a post (or show it again). The post and its files are kept; staff still read them.
async function hidePost(db, req, access, { postId, hidden, reason = "" }) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  const post = await postOf(db, access, postId);
  const why = cleanLine(reason, LIMITS.REASON);
  const who = access.person.name;
  if (hidden) {
    await db.query(
      `UPDATE class_discussion_posts SET hidden_at = COALESCE(hidden_at, NOW()), hidden_by_name = COALESCE(hidden_by_name, $2), hidden_reason = CASE WHEN hidden_at IS NULL THEN $3 ELSE hidden_reason END, updated_at = NOW() WHERE post_id = $1`,
      [post.post_id, who, why || null]);
    await db.query("UPDATE class_discussion_reports SET resolved_at = NOW(), resolved_by_name = $2 WHERE post_id = $1 AND resolved_at IS NULL", [post.post_id, who]);
  } else {
    await db.query("UPDATE class_discussion_posts SET hidden_at = NULL, hidden_by_name = NULL, hidden_reason = NULL, updated_at = NOW() WHERE post_id = $1", [post.post_id]);
  }
  record(db, req, access, {
    action: hidden ? "Hid" : "Showed", recordLabel: access.discussion.title, why,
    description: `${hidden ? "hid" : "showed again"} a post by ${postAuthorName(post)} in the discussion "${access.discussion.title}".`,
    changed: [{ field: `Post ${post.post_id}`, oldValue: hidden ? "Shown" : "Hidden", newValue: hidden ? "Hidden" : "Shown" }],
  });
  dropGradebookView(access.discussion.organization_id);
  return { postId: Number(post.post_id), hidden: Boolean(hidden) };
}

async function setStatus(db, req, access, status) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  if (status !== "open" && status !== "closed") refuse(400, "Choose open or closed.");
  const d = access.discussion;
  if (d.status === status) return { status };
  await db.query(
    `UPDATE class_discussions SET status = $2, closed_at = CASE WHEN $2 = 'closed' THEN NOW() ELSE NULL END, closed_by_name = CASE WHEN $2 = 'closed' THEN $3 ELSE NULL END, updated_at = NOW() WHERE discussion_id = $1`,
    [d.discussion_id, status, access.person.name]);
  // Closing again, or reopening for everyone, ends every "reopened for chosen people".
  if (await reopenReady(db)) await db.query("UPDATE class_discussion_members SET reopened_at = NULL WHERE discussion_id = $1 AND reopened_at IS NOT NULL", [d.discussion_id]);
  record(db, req, access, {
    action: status === "closed" ? "Closed" : "Reopened", description: `${status === "closed" ? "closed" : "reopened"} the discussion "${d.title}".`,
    changed: [{ field: "Status", oldValue: d.status === "open" ? "Open" : "Closed", newValue: status === "open" ? "Open" : "Closed" }],
  });
  dropGradebookView(d.organization_id);
  return { status };
}

async function setPinned(db, req, access, pinned) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  await db.query("UPDATE class_discussions SET pinned = $2, updated_at = NOW() WHERE discussion_id = $1", [access.discussion.discussion_id, Boolean(pinned)]);
  record(db, req, access, { action: "Updated", description: `${pinned ? "pinned" : "unpinned"} the discussion "${access.discussion.title}".` });
  return { pinned: Boolean(pinned) };
}

// The "Who sees what" choices of a create or edit, checked (null when none were sent). Refused before the migration for any choice
// other than today's behaviour.
async function visibilityChoices(db, input, d = null) {
  if (input.studentsSee === undefined && input.parentsSee === undefined) return null;
  const graded = Boolean((input.grading && input.grading.on) || (d && (await require("./discussionGrading").linkOf(db, d.organization_id, d.discussion_id).catch(() => null))?.enabled));
  const choices = vis.cleanChoices(input, { graded });
  if (choices.error) refuse(400, choices.error);
  const f = await vis.flags(db);
  if (!f.vis) {
    if ((choices.studentsSee && choices.studentsSee !== "always") || (choices.parentsSee && choices.parentsSee !== "all")) refuse(409, "Choosing who sees what isn't available yet.", "not-ready");
    return null;
  }
  return choices;
}
async function updateOptions(db, req, access, input) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  const d = access.discussion;
  const title = input.title === undefined ? d.title : cleanLine(input.title, LIMITS.TITLE);
  if (!title) refuse(400, "Give the discussion a title.");
  const description = input.description === undefined ? d.description : cleanText(input.description, LIMITS.DESCRIPTION);
  const allowFiles = typeof input.allowFiles === "boolean" ? input.allowFiles : d.allow_files;
  const allowReplies = typeof input.allowReplies === "boolean" ? input.allowReplies : d.allow_replies;
  const parentsJoin = typeof input.parentsJoin === "boolean" ? input.parentsJoin : Boolean(d.parents_join);
  // Who sees what (applies to everything from now on). Graded: after_grade needs a graded discussion.
  const choices = await visibilityChoices(db, input, d);
  await db.query(
    "UPDATE class_discussions SET title = $2, description = $3, allow_files = $4, allow_replies = $5, parents_join = $6, updated_at = NOW() WHERE discussion_id = $1",
    [d.discussion_id, title, description, allowFiles, allowReplies, parentsJoin]);
  if (choices) {
    await db.query("UPDATE class_discussions SET students_see = COALESCE($2, students_see), students_see_from = CASE WHEN $2::text IS NULL THEN students_see_from ELSE $3::timestamptz END, parents_see = COALESCE($4, parents_see) WHERE discussion_id = $1",
      [d.discussion_id, choices.studentsSee || null, choices.studentsSeeFrom || null, choices.parentsSee || null]);
    if ((choices.studentsSee && choices.studentsSee !== (d.students_see || "always")) || (choices.parentsSee && choices.parentsSee !== (d.parents_see || "all"))) {
      record(db, req, access, { action: "Updated", description: `changed who sees what in the discussion "${d.title}".`,
        changed: [
          choices.studentsSee ? { field: "Students see other posts", oldValue: d.students_see || "always", newValue: choices.studentsSee } : null,
          choices.parentsSee ? { field: "Parents see", oldValue: d.parents_see || "all", newValue: choices.parentsSee } : null,
        ].filter(Boolean) });
    }
  }
  // Including parents later invites them then (the bell, once).
  if (parentsJoin && !d.parents_join) await notifyParents(db, { ...d, parents_join: true });
  const changed = [];
  if (title !== d.title) changed.push({ field: "Title", oldValue: d.title, newValue: title });
  if (allowFiles !== d.allow_files) changed.push({ field: "Files", oldValue: d.allow_files ? "Allowed" : "Not allowed", newValue: allowFiles ? "Allowed" : "Not allowed" });
  if (allowReplies !== d.allow_replies) changed.push({ field: "Students and parents can post", oldValue: d.allow_replies ? "Yes" : "No", newValue: allowReplies ? "Yes" : "No" });
  if (parentsJoin !== Boolean(d.parents_join)) changed.push({ field: "Parents can join", oldValue: d.parents_join ? "Yes" : "No", newValue: parentsJoin ? "Yes" : "No" });
  if (changed.length || description !== d.description) record(db, req, access, { action: "Updated", description: `changed the discussion "${d.title}".`, changed });
  // The "Grade this discussion" section of the edit dialog, checked and saved by utils/discussionGrading.js.
  if (input.grading && typeof input.grading === "object") await require("./discussionGrading").saveSetup(db, req, { ...access, discussion: { ...d, title } }, input.grading);
  return { title, description, allowFiles, allowReplies, parentsJoin };
}

// A report from a student: the teachers are told once per post; one report per person and post.
async function reportPost(db, req, access, { postId, reason = "" }) {
  if (access.role !== "student" && access.role !== "parent") refuse(403, UNAVAILABLE);
  const post = await postOf(db, access, postId);
  const d = access.discussion;
  const reporter = access.role === "student" ? { type: "student", id: access.person.id } : { type: "guardian", id: access.person.id };
  if (post.author_type === reporter.type && Number(post.author_id) === reporter.id) refuse(400, "You can't report your own post.");
  if (post.hidden_at) refuse(400, "That post is already hidden.");
  const day = await db.query("SELECT COUNT(*)::int AS n FROM class_discussion_reports WHERE organization_id = $1 AND reporter_type = $2 AND reporter_id = $3 AND created_at > NOW() - INTERVAL '1 day'", [d.organization_id, reporter.type, reporter.id]);
  if (day.rows[0].n >= LIMITS.REPORTS_PER_DAY) refuse(429, "That's the most reports for one day.", "rate");
  const had = await db.query("SELECT COUNT(*)::int AS n FROM class_discussion_reports WHERE post_id = $1 AND resolved_at IS NULL", [post.post_id]);
  const inserted = await db.query(
    `INSERT INTO class_discussion_reports (post_id, discussion_id, organization_id, reporter_type, reporter_id, reason) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (post_id, reporter_type, reporter_id) DO NOTHING RETURNING report_id`,
    [post.post_id, d.discussion_id, d.organization_id, reporter.type, reporter.id, cleanLine(reason, LIMITS.REASON)]);
  if (!inserted.rows[0]) return { reported: true, already: true };
  await db.query("UPDATE class_discussion_posts SET report_count = report_count + 1 WHERE post_id = $1", [post.post_id]);
  // The teachers hear once for a post (a second report of the same post adds to its count, not to their bell).
  if (!had.rows[0].n) {
    const notices = require("./notificationService");
    const staff = await notices.classStaff(db, { orgId: d.organization_id, classId: d.class_id });
    await notices.createNotifications(db, staff.map((id) => ({
      orgId: d.organization_id, recipientType: "staff", recipientId: id, type: "discussion_report",
      title: `A post was reported in "${d.title}"`, body: "Open the discussion to look at it. You can hide it or keep it.",
      link: `/common/classDashboard/${d.class_id}/discussions/${d.discussion_id}`, refId: d.discussion_id,
    })));
  }
  record(db, req, access, {
    action: "Reported", description: `reported a post by ${postAuthorName(post)} in the discussion "${d.title}".`,
    changed: [{ field: `Post ${post.post_id}`, oldValue: "", newValue: "Reported" }], why: reason,
  });
  return { reported: true };
}

async function dismissReports(db, req, access, postId) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  const post = await postOf(db, access, postId);
  await db.query("UPDATE class_discussion_reports SET resolved_at = NOW(), resolved_by_name = $2 WHERE post_id = $1 AND resolved_at IS NULL", [post.post_id, access.person.name]);
  record(db, req, access, { action: "Updated", description: `kept a reported post by ${postAuthorName(post)} in the discussion "${access.discussion.title}".` });
  return { ok: true };
}

// ── Members ───────────────────────────────────────────────────────────────────────────────────
// Students of the class (not graduated) and the staff who can open it, for the invite picker.
async function people(db, access, { q = "" } = {}) {
  const { cls, orgId } = access;
  const like = q ? likeOf(q) : "%%";
  const [students, staff] = await Promise.all([
    db.query(
      `SELECT student_id, first_name, last_name FROM students
        WHERE organization_id = $1 AND class_id = $2 AND NOT COALESCE(graduated, FALSE)
          AND ($3::text = '%%' OR (first_name || ' ' || last_name) ILIKE $3 ESCAPE '\\')
        ORDER BY LOWER(first_name), LOWER(last_name) LIMIT ${LIMITS.PEOPLE_LIST}`, [orgId, cls.class_id, like]),
    db.query(
      `SELECT u.user_id, u.first_name, u.last_name, u.account_type::text AS role,
              EXISTS (SELECT 1 FROM user_classes uc WHERE uc.user_id = u.user_id AND uc.class_id = $2) AS in_class
         FROM users u
        WHERE u.organization_id = $1 AND u.account_type::text IN ('Teacher', 'Supervisor', 'Manager') AND COALESCE(u.on_hold, FALSE) = FALSE AND u.removed_at IS NULL
          AND ($3::text = '%%' OR (u.first_name || ' ' || u.last_name) ILIKE $3 ESCAPE '\\')
          AND (u.account_type::text = 'Manager' OR EXISTS (SELECT 1 FROM user_classes uc WHERE uc.user_id = u.user_id AND uc.class_id = $2)
               OR EXISTS (SELECT 1 FROM user_subjects us JOIN subjects sb ON sb.subject_id = us.subject_id WHERE us.user_id = u.user_id AND sb.class_id = $2 AND sb.organization_id = $1))
        ORDER BY in_class DESC, LOWER(u.first_name), LOWER(u.last_name) LIMIT ${LIMITS.PEOPLE_LIST}`, [orgId, cls.class_id, like]),
  ]);
  return {
    students: students.rows.map((r) => ({ id: Number(r.student_id), name: fullName(r.first_name, r.last_name) })),
    staff: staff.rows.map((r) => ({ id: Number(r.user_id), name: fullName(r.first_name, r.last_name), role: r.role, inClass: Boolean(r.in_class) })),
  };
}

async function validStudentIds(db, orgId, classId, wanted) {
  const list = ids(wanted);
  if (!list.length) return [];
  const { rows } = await db.query("SELECT student_id FROM students WHERE organization_id = $1 AND class_id = $2 AND NOT COALESCE(graduated, FALSE) AND student_id = ANY($3::int[])", [orgId, classId, list]);
  const ok = new Set(rows.map((r) => Number(r.student_id)));
  if (list.some((id) => !ok.has(id))) refuse(400, "Some of the students chosen aren't in this class.");
  return list;
}
async function validStaffIds(db, orgId, classId, wanted) {
  const list = ids(wanted);
  if (!list.length) return [];
  if (list.length > LIMITS.STAFF_INVITED_MAX) refuse(400, `Invite up to ${LIMITS.STAFF_INVITED_MAX} colleagues.`);
  const { rows } = await db.query(
    `SELECT u.user_id, u.first_name, u.last_name FROM users u
      WHERE u.organization_id = $1 AND u.user_id = ANY($3::int[]) AND u.account_type::text IN ('Teacher', 'Supervisor', 'Manager') AND COALESCE(u.on_hold, FALSE) = FALSE AND u.removed_at IS NULL
        AND (u.account_type::text = 'Manager' OR EXISTS (SELECT 1 FROM user_classes uc WHERE uc.user_id = u.user_id AND uc.class_id = $2)
             OR EXISTS (SELECT 1 FROM user_subjects us JOIN subjects sb ON sb.subject_id = us.subject_id WHERE us.user_id = u.user_id AND sb.class_id = $2 AND sb.organization_id = $1))`,
    [orgId, classId, list]);
  const ok = new Set(rows.map((r) => Number(r.user_id)));
  if (list.some((id) => !ok.has(id))) refuse(400, "Some of the colleagues chosen can't open this class. Add them to the class first.");
  return list;
}

// Opens a discussion. audience 'class' invites every student of the class (now and later); 'chosen' only the students listed.
async function create(db, req, access, input) {
  const { person, cls, orgId } = access;
  if (!person.canPost) refuse(403, "You can't start a discussion here.");
  const title = cleanLine(input.title, LIMITS.TITLE);
  if (!title) refuse(400, "Give the discussion a title.");
  const description = cleanText(input.description, LIMITS.DESCRIPTION);
  const audience = input.audience === "class" ? "class" : "chosen";
  const students = audience === "chosen" ? await validStudentIds(db, orgId, cls.class_id, input.studentIds) : [];
  if (audience === "chosen" && !students.length) refuse(400, "Choose at least one student, or invite the whole class.");
  if (students.length > LIMITS.INVITED_MAX) refuse(400, "That's too many students for one discussion.");
  const staff = (await validStaffIds(db, orgId, cls.class_id, input.staffIds)).filter((id) => id !== person.id);
  const day = await db.query("SELECT COUNT(*)::int AS n FROM class_discussions WHERE organization_id = $1 AND created_by_type = $2 AND created_by_id = $3 AND created_at > NOW() - INTERVAL '1 day'", [orgId, person.authorType, person.id]);
  if (day.rows[0].n >= LIMITS.DISCUSSIONS_PER_DAY) refuse(429, "That's the most new discussions for one day.", "rate");
  const allowFiles = input.allowFiles !== false;
  const allowReplies = input.allowReplies !== false;
  const parentsJoin = input.parentsJoin === true;
  // "Grade this discussion" (feature discussion_grading): everything is checked before anything is made.
  const grading = input.grading && input.grading.on ? require("./discussionGrading") : null;
  const gradingPlan = grading ? await grading.plan(db, req, { orgId, classId: cls.class_id, title }, input.grading) : null;
  const choices = await visibilityChoices(db, input);

  const created = await withClient(db, async (client) => {
    await client.query("BEGIN");
    try {
      const { rows } = await client.query(
        `INSERT INTO class_discussions (organization_id, class_id, title, description, audience, allow_files, allow_replies, parents_join, created_by_type, created_by_id, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [orgId, cls.class_id, title, description, audience, allowFiles, allowReplies, parentsJoin, person.authorType, person.id, person.name]);
      const row = rows[0];
      if (choices) {
        await client.query("UPDATE class_discussions SET students_see = COALESCE($2, students_see), students_see_from = $3::timestamptz, parents_see = COALESCE($4, parents_see) WHERE discussion_id = $1",
          [row.discussion_id, choices.studentsSee || null, choices.studentsSeeFrom || null, choices.parentsSee || null]);
      }
      if (gradingPlan) await grading.create(client, orgId, row, gradingPlan, { id: person.authorType === "staff" ? person.id : null, name: person.name });
      const types = [...students.map(() => "student"), ...staff.map(() => "staff")];
      const members = [...students, ...staff];
      if (members.length) {
        await client.query(
          `INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, invited_by_name)
           SELECT $1, $2, u.t, u.id, $5 FROM unnest($3::text[], $4::int[]) AS u(t, id) ON CONFLICT DO NOTHING`,
          [row.discussion_id, orgId, types, members, person.name]);
      }
      await client.query("COMMIT");
      return row;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
  const made = { ...access, discussion: created };
  record(db, req, made, {
    action: "Created", description: `opened the discussion "${title}" for ${cls.class_name} (${audience === "class" ? "the whole class" : `${students.length} student${students.length === 1 ? "" : "s"}`}${staff.length ? `, ${staff.length} colleague${staff.length === 1 ? "" : "s"}` : ""}).`,
  });
  if (staff.length) {
    await require("./notificationService").createNotifications(db, staff.map((id) => ({
      orgId, recipientType: "staff", recipientId: id, type: "discussion_invited", title: `You were added to "${title}"`,
      body: `${cls.class_name} · opened by ${person.name}`, link: `/common/classDashboard/${cls.class_id}/discussions/${created.discussion_id}`, refId: created.discussion_id,
    })));
  }
  if (parentsJoin) await notifyParents(db, created);
  return { id: Number(created.discussion_id) };
}

// The parents of the students who are in a discussion (guardian_students), with one child of theirs to open it from.
// Removed students' parents are left out; a parent removed or paused on their own keeps their state.
const PARENTS_OF = `FROM students st
     JOIN guardian_students gs ON gs.student_id = st.student_id
     JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = st.organization_id
     LEFT JOIN class_discussion_members sm ON sm.discussion_id = $3 AND sm.person_type = 'student' AND sm.person_id = st.student_id
     LEFT JOIN class_discussion_members gm ON gm.discussion_id = $3 AND gm.person_type = 'guardian' AND gm.person_id = gp.guardian_id
    WHERE st.organization_id = $1 AND st.class_id = $2 AND NOT COALESCE(st.graduated, FALSE)
      AND (($4::text = 'class' AND COALESCE(sm.state, 'active') <> 'removed') OR ($4::text = 'chosen' AND sm.state IN ('active', 'muted')))`;

// Tells the invited parents on their bell, once, with a link to the discussion (no email: the school's parent email settings
// have no discussions category, and a post never sends one).
async function notifyParents(db, discussion) {
  try {
    if (!(await classSettings.discussionsOn(db, discussion.organization_id, discussion.class_id, "parents"))) return;
    const { rows } = await db.query(
      `SELECT gp.guardian_id, MIN(st.student_id) AS child_id ${PARENTS_OF} AND COALESCE(gm.state, 'active') <> 'removed' GROUP BY gp.guardian_id LIMIT 2000`,
      [discussion.organization_id, discussion.class_id, discussion.discussion_id, discussion.audience]);
    const cls = (await db.query("SELECT class_name FROM classes WHERE class_id = $1", [discussion.class_id])).rows[0];
    await require("./notificationService").createNotifications(db, rows.map((r) => ({
      orgId: discussion.organization_id, recipientType: "guardian", recipientId: Number(r.guardian_id), type: "discussion_invited",
      title: `You're invited to a class discussion: ${discussion.title}`, body: `${cls ? cls.class_name : "Your child's class"} · open Discussions on your child's page to read and join in.`,
      link: `/guardian/child/discussions?studentId=${Number(r.child_id)}&open=${Number(discussion.discussion_id)}`, refId: discussion.discussion_id,
    })));
  } catch (error) {
    console.error("[Discussions] parent invitations:", error.message);
  }
}

// Who is in a discussion: the students (for a whole-class discussion, all of the class) with their state, and invited colleagues.
async function members(db, access) {
  const d = access.discussion;
  const [students, staff] = await Promise.all([
    d.audience === "class"
      ? db.query(
        `SELECT st.student_id AS id, st.first_name, st.last_name, COALESCE(m.state, 'active') AS state, ((to_jsonb(m)->>'reopened_at') IS NOT NULL) AS reopened
           FROM students st LEFT JOIN class_discussion_members m ON m.discussion_id = $3 AND m.person_type = 'student' AND m.person_id = st.student_id
          WHERE st.organization_id = $1 AND st.class_id = $2 AND NOT COALESCE(st.graduated, FALSE)
          ORDER BY LOWER(st.first_name), LOWER(st.last_name) LIMIT 1000`, [d.organization_id, d.class_id, d.discussion_id])
      : db.query(
        `SELECT st.student_id AS id, st.first_name, st.last_name, m.state, ((to_jsonb(m)->>'reopened_at') IS NOT NULL) AS reopened
           FROM class_discussion_members m JOIN students st ON st.student_id = m.person_id AND st.organization_id = m.organization_id
          WHERE m.discussion_id = $1 AND m.person_type = 'student' AND st.class_id = $2 AND NOT COALESCE(st.graduated, FALSE)
          ORDER BY LOWER(st.first_name), LOWER(st.last_name) LIMIT 1000`, [d.discussion_id, d.class_id]),
    db.query(
      `SELECT u.user_id AS id, u.first_name, u.last_name, u.account_type::text AS role, ((to_jsonb(m)->>'reopened_at') IS NOT NULL) AS reopened
         FROM class_discussion_members m JOIN users u ON u.user_id = m.person_id AND u.organization_id = m.organization_id
        WHERE m.discussion_id = $1 AND m.person_type = 'staff' ORDER BY LOWER(u.first_name)`, [d.discussion_id]),
  ]);
  let parents = [];
  if (d.parents_join) {
    parents = (await db.query(
      `SELECT gp.guardian_id AS id, gp.first_name, gp.last_name, COALESCE(gm.state, 'active') AS state, array_agg(DISTINCT st.first_name || ' ' || st.last_name) AS kids,
              BOOL_OR((to_jsonb(gm)->>'reopened_at') IS NOT NULL) AS reopened
         ${PARENTS_OF} GROUP BY gp.guardian_id, gp.first_name, gp.last_name, gm.state ORDER BY LOWER(gp.first_name), gp.guardian_id LIMIT 1000`,
      [d.organization_id, d.class_id, d.discussion_id, d.audience])).rows
      .map((r) => ({ id: Number(r.id), name: fullName(r.first_name, r.last_name) || "A parent", state: r.state, children: r.kids || [], reopened: Boolean(r.reopened) }));
  }
  return {
    audience: d.audience, parentsJoin: Boolean(d.parents_join), parents,
    students: students.rows.map((r) => ({ id: Number(r.id), name: fullName(r.first_name, r.last_name), state: r.state, reopened: Boolean(r.reopened) })),
    staff: staff.rows.map((r) => ({ id: Number(r.id), name: fullName(r.first_name, r.last_name), role: r.role, reopened: Boolean(r.reopened) })),
  };
}

// Mute, unmute, remove or bring back a student; add students or colleagues to a chosen discussion.
async function changeMembers(db, req, access, input) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  dropGradebookView(access.discussion.organization_id);
  const d = access.discussion;
  const action = String(input.action || "");
  const who = access.person.name;
  if (action === "add") {
    const students = d.audience === "chosen" ? await validStudentIds(db, d.organization_id, d.class_id, input.studentIds) : [];
    const staff = await validStaffIds(db, d.organization_id, d.class_id, input.staffIds);
    if (!students.length && !staff.length) refuse(400, d.audience === "class" ? "Everyone in the class is already in this discussion." : "Choose who to add.");
    const types = [...students.map(() => "student"), ...staff.map(() => "staff")];
    await db.query(
      `INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, invited_by_name)
       SELECT $1, $2, u.t, u.id, $5 FROM unnest($3::text[], $4::int[]) AS u(t, id)
       ON CONFLICT (discussion_id, person_type, person_id) DO UPDATE SET state = 'active', state_changed_at = NOW(), state_changed_by = EXCLUDED.invited_by_name WHERE class_discussion_members.state = 'removed'`,
      [d.discussion_id, d.organization_id, types, [...students, ...staff], who]);
    record(db, req, access, { action: "Updated", description: `added ${students.length + staff.length} ${students.length + staff.length === 1 ? "person" : "people"} to the discussion "${d.title}".` });
    if (staff.length) {
      await require("./notificationService").createNotifications(db, staff.filter((id) => id !== access.person.id).map((id) => ({
        orgId: d.organization_id, recipientType: "staff", recipientId: id, type: "discussion_invited", title: `You were added to "${d.title}"`,
        body: `Opened by ${d.created_by_name || "a teacher"}`, link: `/common/classDashboard/${d.class_id}/discussions/${d.discussion_id}`, refId: d.discussion_id,
      })));
    }
    return { added: students.length + staff.length };
  }
  if (input.guardianId !== undefined && input.guardianId !== null && input.guardianId !== "") {
    // A parent is paused, removed or brought back like a student (a member row of their own).
    const guardianId = toId(input.guardianId);
    if (!guardianId || !d.parents_join || !["mute", "unmute", "remove", "restore"].includes(action)) refuse(400, "Choose a parent and what to do.");
    const known = await db.query(`SELECT gp.first_name, gp.last_name ${PARENTS_OF} AND gp.guardian_id = $5 LIMIT 1`, [d.organization_id, d.class_id, d.discussion_id, d.audience, guardianId]);
    if (!known.rows[0]) refuse(400, "That parent isn't part of this discussion.");
    const gstate = { mute: "muted", unmute: "active", remove: "removed", restore: "active" }[action];
    await db.query(
      `INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, state, invited_by_name, state_changed_at, state_changed_by)
       VALUES ($1, $2, 'guardian', $3, $4, $5, NOW(), $5)
       ON CONFLICT (discussion_id, person_type, person_id) DO UPDATE SET state = EXCLUDED.state, state_changed_at = NOW(), state_changed_by = EXCLUDED.state_changed_by`,
      [d.discussion_id, d.organization_id, guardianId, gstate, who]);
    const parentName = fullName(known.rows[0].first_name, known.rows[0].last_name) || "a parent";
    const gwords = { mute: "paused posting for", unmute: "allowed posting again for", remove: "removed", restore: "added back" }[action];
    record(db, req, access, {
      action: "Updated", description: `${gwords} ${parentName} (a parent) in the discussion "${d.title}".`, why: input.reason,
      changed: [{ field: parentName, oldValue: "", newValue: { muted: "Muted", active: "Active", removed: "Removed" }[gstate] }],
    });
    return { guardianId, state: gstate };
  }
  const studentId = toId(input.studentId);
  if (!studentId || !["mute", "unmute", "remove", "restore"].includes(action)) refuse(400, "Choose a student and what to do.");
  const [student] = await validStudentIds(db, d.organization_id, d.class_id, [studentId]);
  const state = { mute: "muted", unmute: "active", remove: "removed", restore: "active" }[action];
  if (d.audience === "chosen") {
    const exists = await memberState(db, d.discussion_id, "student", student);
    if (!exists) refuse(404, "That student isn't in this discussion.");
  }
  await db.query(
    `INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, state, invited_by_name, state_changed_at, state_changed_by)
     VALUES ($1, $2, 'student', $3, $4, $5, NOW(), $5)
     ON CONFLICT (discussion_id, person_type, person_id) DO UPDATE SET state = EXCLUDED.state, state_changed_at = NOW(), state_changed_by = EXCLUDED.state_changed_by`,
    [d.discussion_id, d.organization_id, student, state, who]);
  const row = (await db.query("SELECT first_name, last_name FROM students WHERE student_id = $1", [student])).rows[0] || {};
  const label = { mute: "paused posting for", unmute: "allowed posting again for", remove: "removed", restore: "added back" }[action];
  record(db, req, access, {
    action: "Updated", description: `${label} ${fullName(row.first_name, row.last_name) || "a student"} in the discussion "${d.title}".`, why: input.reason,
    changed: [{ field: fullName(row.first_name, row.last_name) || `Student ${student}`, oldValue: "", newValue: { muted: "Muted", active: "Active", removed: "Removed" }[state] }],
  });
  return { studentId: student, state };
}

// Reopen a closed discussion for chosen people (students, parents and invited colleagues of it), or take that back from them.
// Their member row carries the mark; everyone else stays read-only. Paused or removed people are never reopened, and a chosen
// discussion never gains a member this way (only people already in it, as `members` lists them, can be picked).
async function reopen(db, req, access, input) {
  if (!access.canModerate) refuse(403, UNAVAILABLE);
  const d = access.discussion;
  if (!(await reopenReady(db))) refuse(409, "Reopening for chosen people isn't available yet.", "not-ready");
  if (d.status !== "closed") refuse(409, "This discussion is open for everyone.", "open");
  const who = access.person.name;
  if (input.clearAll === true) {
    const cleared = await db.query("UPDATE class_discussion_members SET reopened_at = NULL WHERE discussion_id = $1 AND reopened_at IS NOT NULL", [d.discussion_id]);
    if (cleared.rowCount) record(db, req, access, { action: "Updated", description: `closed the discussion "${d.title}" again for the ${cleared.rowCount} ${cleared.rowCount === 1 ? "person" : "people"} it had been reopened for.` });
    dropGradebookView(d.organization_id);
  return { status: "closed", cleared: cleared.rowCount, reopenedFor: 0 };
  }
  const undo = input.undo === true;
  const wanted = { student: ids(input.studentIds), guardian: ids(input.guardianIds), staff: ids(input.staffIds) };
  if (wanted.student.length + wanted.guardian.length + wanted.staff.length > LIMITS.INVITED_MAX * 2) refuse(400, "That's too many people at once.");
  if (!wanted.student.length && !wanted.guardian.length && !wanted.staff.length) refuse(400, "Choose who to reopen it for.");
  const all = await members(db, access);
  const can = {
    student: new Map(all.students.filter((p) => p.state === "active").map((p) => [p.id, p])),
    guardian: new Map(all.parents.filter((p) => p.state === "active").map((p) => [p.id, p])),
    staff: new Map(all.staff.map((p) => [p.id, p])),
  };
  const chosen = [];
  for (const type of ["student", "guardian", "staff"]) for (const id of wanted[type]) if (can[type].has(id)) chosen.push({ type, id });
  if (!chosen.length) refuse(400, "None of those people can be reopened for. Paused or removed people stay as they are.", "none");
  const types = chosen.map((c) => c.type);
  const pids = chosen.map((c) => c.id);
  let changed;
  if (undo) {
    changed = (await db.query(
      `UPDATE class_discussion_members m SET reopened_at = NULL FROM unnest($2::text[], $3::int[]) AS u(t, id)
        WHERE m.discussion_id = $1 AND m.person_type = u.t AND m.person_id = u.id AND m.reopened_at IS NOT NULL RETURNING m.person_type, m.person_id`, [d.discussion_id, types, pids])).rows;
  } else {
    // A class-wide student or a parent may have no row yet: one is made (active), and a chosen discussion's people already have one.
    changed = (await db.query(
      `INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, invited_by_name, reopened_at)
       SELECT $1, $2, u.t, u.id, $5, NOW() FROM unnest($3::text[], $4::int[]) AS u(t, id)
       ON CONFLICT (discussion_id, person_type, person_id) DO UPDATE SET reopened_at = NOW() WHERE class_discussion_members.state = 'active'
       RETURNING person_type, person_id`, [d.discussion_id, d.organization_id, types, pids, who])).rows;
  }
  const n = changed.length;
  const by = (type) => changed.filter((r) => r.person_type === type).length;
  const single = chosen.length === 1 ? can[chosen[0].type].get(chosen[0].id) : null;
  const parts = [by("student") ? `${by("student")} student${by("student") === 1 ? "" : "s"}` : "", by("guardian") ? `${by("guardian")} parent${by("guardian") === 1 ? "" : "s"}` : "", by("staff") ? `${by("staff")} colleague${by("staff") === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
  record(db, req, access, {
    action: "Updated", why: input.reason,
    description: undo
      ? `closed the discussion "${d.title}" again for ${single ? single.name : `${n} ${n === 1 ? "person" : "people"}`}.`
      : `reopened the closed discussion "${d.title}" for ${single ? single.name : `${n} ${n === 1 ? "person" : "people"} (${parts})`}.`,
    changed: [{ field: "Reopened for", oldValue: undo ? `${n}` : "", newValue: undo ? "" : `${n}` }],
  });
  if (!undo && n) {
    const reopened = new Set(changed.map((r) => `${r.person_type}:${r.person_id}`));
    const staffIds = pids.filter((id, i) => types[i] === "staff" && reopened.has(`staff:${id}`) && id !== access.person.id);
    const guardianIds = pids.filter((id, i) => types[i] === "guardian" && reopened.has(`guardian:${id}`));
    const notices = staffIds.map((id) => ({
      orgId: d.organization_id, recipientType: "staff", recipientId: id, type: "discussion_reopened", title: `"${d.title}" was reopened for you`,
      body: `You can post again. Reopened by ${who}.`, link: `/common/classDashboard/${d.class_id}/discussions/${d.discussion_id}`, refId: d.discussion_id,
    }));
    if (guardianIds.length) {
      const kids = await db.query(`SELECT gp.guardian_id, MIN(st.student_id) AS child_id ${PARENTS_OF} AND gp.guardian_id = ANY($5::int[]) GROUP BY gp.guardian_id`,
        [d.organization_id, d.class_id, d.discussion_id, d.audience, guardianIds]);
      kids.rows.forEach((r) => notices.push({
        orgId: d.organization_id, recipientType: "guardian", recipientId: Number(r.guardian_id), type: "discussion_reopened", title: `"${d.title}" was reopened for you`,
        body: "You can post in this class discussion again.", link: `/guardian/child/discussions?studentId=${Number(r.child_id)}&open=${Number(d.discussion_id)}`, refId: d.discussion_id,
      }));
    }
    if (notices.length) await require("./notificationService").createNotifications(db, notices).catch((error) => console.error("[Discussions] reopen notice:", error.message));
  }
  dropGradebookView(d.organization_id);
  const total = (await db.query("SELECT COUNT(*)::int AS n FROM class_discussion_members WHERE discussion_id = $1 AND reopened_at IS NOT NULL AND state = 'active'", [d.discussion_id])).rows[0].n;
  return { status: "closed", changed: n, skipped: chosen.length - n + (wanted.student.length + wanted.guardian.length + wanted.staff.length - chosen.length), reopenedFor: total };
}

// A file on a post, for someone who may read the post (a hidden post's files only for staff).
async function attachmentFor(db, access, attachmentId) {
  const id = toId(attachmentId);
  if (!id) refuse(404, UNAVAILABLE);
  // A file is only reachable by someone who may see its post (a post not yet shown to them, or deleted, is not found).
  const f = await vis.flags(db);
  const viewer = vis.viewerOf(access);
  const pred = viewer.role === "moderator" ? "TRUE" : vis.postPredicate(f, viewer, { others: (await vis.viewState(db, f, access)).others });
  const { rows } = await db.query(
    `SELECT a.*, p.hidden_at FROM class_discussion_attachments a JOIN class_discussion_posts p ON p.post_id = a.post_id
      WHERE a.attachment_id = $1 AND a.discussion_id = $2 AND a.organization_id = $3 AND ${pred}`, [id, access.discussion.discussion_id, access.discussion.organization_id]);
  const row = rows[0];
  if (!row || (row.hidden_at && !access.canModerate)) refuse(404, UNAVAILABLE);
  return row;
}

module.exports = {
  FEATURE, LIMITS, TABLES, DiscussionError, UNAVAILABLE, featureOn, ready, toId, ids, cleanLine, cleanText, clip, countChars, shortName, fullName, initialsOf,
  staffPrincipal, staffReach, reaches, studentPrincipal, studentRow, guardianChild, parentChildren, listForGuardian, guardianTile, notifyParents,
  accessFor, classAccess, listForStaff, listForStudent, tileFor, bellItemsForStudent, postsPage, detail, attention,
  record, addPost, deletePost, hidePost, setStatus, reopen, reopenReady, reopenedFor, reopenedCount, setPinned, updateOptions, reportPost, dismissReports, people, create, members, changeMembers, attachmentFor, markReadFor,
};
