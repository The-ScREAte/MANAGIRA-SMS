"use strict";

// Lesson plans (feature lesson_notes): what a teacher taught a class on a day, and the inspection of posted notes.
//
//  - A teacher writes notes for the classes they teach (the whole class as its main or assistant teacher, otherwise
//    only the subjects they teach there), keeps them as drafts or posts them. A posted note shows on the class's
//    Agenda on its date, and in the Lesson plans list opened from the Agenda's header. Only the author changes a note.
//  - Class settings: "Inspect lesson plans" (class switch, off until management turns it on). While it's on, every note
//    posted in the class is "Waiting for review", the people holding Inspect Lesson Plans are alerted, and they mark it
//    Reviewed or Needs changes with a comment the teacher sees. Editing and posting again puts it back in the queue.
//  - Class settings › Share with › Lesson plans (off for parents and students): families see a posted note on the
//    agenda as a plain line (title, subject and the homework line), never the full note, its files or any review.
//  - Management › Lesson plans lists every posted note of the school for people holding Inspect Lesson Plans.
//
// The tables are database/migrations/2027-02-18_lesson_notes.sql; until it has run, ready() is false and nothing breaks.
const classScope = require("./classScope");
const classSettings = require("./classSettings");
const sanitizeHtml = require("./sanitizeHtml");
const websiteView = require("./websiteView");

const FEATURE = "lesson_notes";
const PERMISSION = "inspect_lesson_notes";
const LIMITS = Object.freeze({ title: 200, objectives: 2000, homework: 1000, bodyText: 12000, comment: 1000, search: 80 });
const PAGE_SIZES = [10, 20, 50, 100, 200];
const REVIEW_LABELS = Object.freeze({ none: "Not inspected", waiting: "Waiting for review", reviewed: "Reviewed", changes: "Needs changes" });

const featureOn = (organizationId) => require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) });
const idOf = classScope.idOf || ((value) => {
  const id = Number(String(value ?? "").trim());
  return /^\d+$/.test(String(value ?? "").trim()) && Number.isSafeInteger(id) && id > 0 ? id : null;
});

class LessonNoteError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---- the tables: code works before the migration has run ----------------------------------------------------
let tablesKnown = false;
let missingSince = 0;
async function ready(db) {
  if (tablesKnown) return true;
  if (missingSince && Date.now() - missingSince < 60 * 1000) return false;
  try {
    await db.query("SELECT 1 FROM lesson_notes LIMIT 0");
    await db.query("SELECT 1 FROM lesson_note_reviews LIMIT 0");
    await db.query("SELECT 1 FROM lesson_note_files LIMIT 0");
    tablesKnown = true;
    missingSince = 0;
    return true;
  } catch (error) {
    if (error && error.code === "42P01") { missingSince = Date.now(); return false; }
    throw error;
  }
}
const needReady = async (db) => { if (!(await ready(db))) throw new LessonNoteError("Lesson plans aren't set up on this database yet.", 503); };

// ---- text ------------------------------------------------------------------------------------------------------
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (value) => (DAY.test(String(value || "")) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === String(value) ? String(value) : null);
// ---- a note covers a day, a school week (Monday to Friday) or a range of days ----
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (key) => (dayOf(key) ? `${MONTHS[Number(key.slice(5, 7)) - 1]} ${Number(key.slice(8, 10))}` : "");
const addDays = (key, n) => { const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const mondayOf = (key) => addDays(key, -((new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7));
const isWeekday = (key) => { const d = new Date(`${key}T12:00:00Z`).getUTCDay(); return d >= 1 && d <= 5; };
function rangeLabel(span, start, end) {
  if (span === "week") return `Week of ${shortDay(start)}`;
  if (span === "range" && end && end !== start) return `${shortDay(start)} to ${shortDay(end)}`;
  return shortDay(start);
}
// The longest a range may be: one school term, the longest the school has (130 days where it has none yet).
async function longestTermDays(db, organizationId) {
  const { rows } = await db.query("SELECT COALESCE(MAX(end_date - start_date + 1), 0)::int AS n FROM terms WHERE organization_id = $1 AND start_date IS NOT NULL AND end_date IS NOT NULL", [organizationId]);
  return rows[0].n > 0 ? rows[0].n : 130;
}
// Day, week or range, validated: { span, start, end }. A week is the Monday to Friday of the week the given day is in.
async function periodOf(db, organizationId, body) {
  const span = body.span === "week" || body.span === "range" ? body.span : "day";
  const first = dayOf(body.date);
  if (!first) throw new LessonNoteError(span === "range" ? "Pick the first day." : (span === "week" ? "Pick the week." : "Pick the day of the lesson."));
  if (span === "day") return { span, start: first, end: first };
  if (span === "week") { const monday = mondayOf(first); return { span, start: monday, end: addDays(monday, 4) }; }
  const last = dayOf(body.endDate);
  if (!last) throw new LessonNoteError("Pick the last day.");
  if (last < first) throw new LessonNoteError("The last day can't be before the first day.");
  const longest = await longestTermDays(db, organizationId);
  if (daysBetween(first, last) + 1 > longest) throw new LessonNoteError(`A range can be at most ${longest} days, the length of your longest term.`);
  return { span, start: first, end: last };
}

const text = (value, max) => String(value === null || value === undefined ? "" : value).replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

// The formatting the editor offers: bold, italic, underline, lists and links. Nothing else survives: no scripts, handlers,
// styles, pictures or headings. It goes through the same sanitizer the school website's articles use, last.
const NOTE_HTML = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "a"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowProtocolRelative: false,
  transformTags: { a: (tag, attribs) => ({ tagName: "a", attribs: { href: attribs.href || "", target: "_blank", rel: "noopener noreferrer" } }) },
};
const NO_TAGS = { allowedTags: [], allowedAttributes: {} };
// The note's text with its formatting taken off, for length checks and previews.
const plainOf = (html) => sanitizeHtml(String(html || ""), NO_TAGS).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
function cleanBody(html) {
  const narrow = sanitizeHtml(String(html || "").slice(0, 120000), NOTE_HTML);
  const out = typeof websiteView.articleHtml === "function" ? websiteView.articleHtml(narrow) : narrow;
  return out.replace(/<p>\s*<\/p>/g, "").trim();
}
const excerpt = (value, max) => {
  const line = String(value || "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : line;
};
const like = (value) => `%${String(value || "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- who is looking ---------------------------------------------------------------------------------------------
// The agenda's rules for a class (drivers, parents and students never; a teacher only a class they teach, the whole class as
// its main or assistant teacher, otherwise only their subjects; a limited supervisor their own classes; another school's
// class is "not found"), turned into this module's errors.
async function scopeFor(db, req, classId) {
  let scope;
  try {
    scope = await require("./classAgenda").scopeFor(db, req, classId);
  } catch (error) {
    if (error && error.status) throw new LessonNoteError(error.message, error.status);
    throw error;
  }
  await requireOn(db, scope.organizationId, scope.classId, scope.className);
  return scope;
}
// A class whose Class menu has Lesson plans off (Class settings) has no lesson plan routes: nothing written is changed or deleted.
async function requireOn(db, organizationId, classId, className = "") {
  if (!(await classSettings.menuItemOn(db, organizationId, classId, "lessonPlans"))) {
    const error = new LessonNoteError(`Lesson plans are off for ${className || "this class"}. Turn them on in Class settings.`, 403);
    error.off = true;
    throw error;
  }
}
// Writing from Management: someone holding Inspect Lesson Plans (checked by the route) may write for any class of the school, with every
// subject of it. The school's own sign-in still has no name to put on a plan (canWrite).
async function privilegedScope(db, req, classId) {
  const organizationId = Number(req.session && req.session.organizationId);
  const id = idOf(classId);
  if (!organizationId || !id) throw new LessonNoteError("Choose a class.", 400);
  const found = await db.query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2 AND obsolete_at IS NULL", [id, organizationId]);
  if (!found.rows.length) throw new LessonNoteError("That class isn't part of this school.", 404);
  await requireOn(db, organizationId, id, found.rows[0].class_name);
  return {
    organizationId, classId: id, className: found.rows[0].class_name, role: String((req.session && (req.session.userRole || (req.session.user && req.session.user.account_type))) || "").trim().toLowerCase(),
    userId: Number((req.session && (req.session.userId || (req.session.user && req.session.user.user_id))) || 0) || 0,
    member: await require("./workspace").isOrgMember(db, req), manager: require("./sessionRole").isManagerSession(req.session),
    whole: true, subjectIds: null, limited: false, ownClasses: null, wholeClasses: null, privileged: true,
  };
}
// Writing needs a member of staff of the school (the school's own sign-in has no name to put on a note).
const canWrite = (scope) => Boolean(scope && scope.member && scope.userId > 0);
const subjectVisible = (scope, subjectId) => scope.whole || !subjectId || (scope.subjectIds || []).includes(Number(subjectId));

async function subjectsOf(db, organizationId, classId) {
  const { rows } = await db.query(
    "SELECT subject_id, subject_name FROM subjects WHERE organization_id = $1 AND class_id = $2 AND obsolete_at IS NULL ORDER BY LOWER(subject_name)",
    [organizationId, classId]
  );
  return rows.map((row) => ({ id: Number(row.subject_id), name: row.subject_name }));
}
// The subjects this person may write a note for in the class.
const writableSubjects = (scope, subjects) => (scope.whole ? subjects : subjects.filter((s) => (scope.subjectIds || []).includes(s.id)));

async function currentTermId(db, organizationId) {
  const { rows } = await db.query(
    "SELECT t.term_id FROM terms t JOIN school_years sy ON sy.id = t.school_year_id WHERE t.organization_id = $1 AND t.current = TRUE AND sy.current = TRUE LIMIT 1",
    [organizationId]
  );
  return rows[0] ? Number(rows[0].term_id) : null;
}

const actorName = (req) => [req.session.firstName || (req.session.user && req.session.user.first_name), req.session.lastName || (req.session.user && req.session.user.last_name)].filter(Boolean).join(" ").trim()
  || (req.session.user && req.session.user.email) || "A member of staff";

// ---- reading a note ----------------------------------------------------------------------------------------------
// The version an inspector opened: the note's last change to the microsecond.
const VERSION = "floor(extract(epoch FROM n.updated_at) * 1000000)::bigint";
// "Today" in SQL is the school's own day (utils/schoolTime.js), not the database's: a plan whose visible-from day has
// come shows to families from the start of that day in the school. The placeholder is filled when a query runs (qd),
// with the school's zone written as a validated name, never anything a person typed.
const TODAY = "<<SCHOOL_TODAY>>";
function todaySql(organizationId) {
  let zone = "UTC";
  try {
    const known = require("./schoolTime").zoneNow(organizationId);
    if (require("./countryTimeZones").validZone(known)) zone = known;
  } catch (_e) { zone = "UTC"; }
  return `(NOW() AT TIME ZONE '${zone}')::date`;
}
async function qd(db, organizationId, sql, params) {
  if (String(sql).includes(TODAY)) {
    try { await require("./schoolTime").entryFor(organizationId, db); } catch (_e) { /* the zone known, or UTC */ }
  }
  return db.query(String(sql).split(TODAY).join(todaySql(organizationId)), params);
}

const COLUMNS = `n.id, n.organization_id, n.class_id, n.subject_id, n.note_date, to_char(n.note_date, 'YYYY-MM-DD') AS day, to_char(n.end_date, 'YYYY-MM-DD') AS end_day, n.span, to_char(n.visible_from, 'YYYY-MM-DD') AS visible_day, n.to_students, n.to_parents, (n.visible_from IS NULL OR n.visible_from <= ${TODAY}) AS visible_now, n.title, n.objectives, n.body_html, n.homework,
  n.status, n.review_status, n.created_by, n.created_by_name, n.posted_at, n.updated_at, ${VERSION} AS version`;

function shape(row, { inspected = false } = {}) {
  return {
    id: Number(row.id), classId: Number(row.class_id), className: row.class_name || "", subjectId: row.subject_id ? Number(row.subject_id) : null,
    subjectName: row.subject_name || "", date: row.day, title: row.title, status: row.status,
    startDate: row.day, endDate: row.end_day || row.day, span: row.span || "day", rangeLabel: rangeLabel(row.span || "day", row.day, row.end_day || row.day),
    visibleFrom: row.visible_day || row.day, toStudents: Boolean(row.to_students), toParents: Boolean(row.to_parents),
    // What an inspector sees: a class that isn't inspected has no review status, whatever was kept.
    reviewStatus: inspected ? row.review_status : "none",
    reviewLabel: REVIEW_LABELS[inspected ? row.review_status : "none"],
    reviewedBy: inspected && row.reviewed_by ? row.reviewed_by : "",
    authorId: Number(row.created_by), authorName: row.created_by_name || "", postedAt: row.posted_at ? new Date(row.posted_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null, files: Number(row.files) || 0, inspected,
  };
}

// A person may read a note when it is theirs (draft or posted), or posted in a class they may open and for a subject they may see.
const readable = (scope, row) => Number(row.created_by) === scope.userId || (row.status === "posted" && subjectVisible(scope, row.subject_id));

async function filesOf(db, organizationId, noteId) {
  const { rows } = await db.query(
    "SELECT id, kind, file_name, content_type, size_bytes FROM lesson_note_files WHERE organization_id = $1 AND note_id = $2 ORDER BY id",
    [organizationId, noteId]
  );
  return rows.map((f) => ({ id: Number(f.id), kind: f.kind, name: f.file_name, type: f.content_type || "", size: Number(f.size_bytes) || 0 }));
}
async function reviewsOf(db, organizationId, noteId) {
  const { rows } = await db.query(
    "SELECT id, reviewer_id, reviewer_name, decision, comment, created_at FROM lesson_note_reviews WHERE organization_id = $1 AND note_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100",
    [organizationId, noteId]
  );
  return rows.map((r) => ({ id: Number(r.id), by: r.reviewer_name || "A reviewer", decision: r.decision, label: REVIEW_LABELS[r.decision], comment: r.comment, at: new Date(r.created_at).toISOString() }));
}

async function noteRow(db, organizationId, id) {
  const { rows } = await qd(db, organizationId, 
    `SELECT ${COLUMNS}, c.class_name, s.subject_name
       FROM lesson_notes n
       JOIN classes c ON c.class_id = n.class_id AND c.organization_id = n.organization_id
       LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.id = $1 AND n.organization_id = $2`,
    [id, organizationId]
  );
  return rows[0] || null;
}

// One note for the classroom: its words, files and, for its author, the review trail.
async function detail(db, scope, noteId) {
  await needReady(db);
  const id = idOf(noteId);
  const row = id ? await noteRow(db, scope.organizationId, id) : null;
  if (!row || Number(row.class_id) !== scope.classId || !readable(scope, row)) throw new LessonNoteError("That lesson plan isn't available.", 404);
  const mine = Number(row.created_by) === scope.userId;
  const inspected = await classSettings.inspectsNotes(db, scope.organizationId, scope.classId);
  const [files, reviews] = await Promise.all([filesOf(db, scope.organizationId, id), mine ? reviewsOf(db, scope.organizationId, id) : []]);
  return {
    // The review is the author's to see: someone else reading a posted note sees none of it.
    ...shape(row, { inspected: inspected && mine }), objectives: row.objectives || "", bodyHtml: cleanBody(row.body_html), homework: row.homework || "",
    version: String(row.version), mine, canEdit: (mine || Boolean(scope.manager)) && canWrite(scope), files, reviews,
  };
}

// The class's Lesson plans list: this person's own notes (drafts too), or every posted note of the class they may read.
async function list(db, scope, { mine = true, q = "", subjectId = null, status = "", page = 1, limit = 20 } = {}) {
  await needReady(db);
  const size = PAGE_SIZES.includes(Number(limit)) ? Number(limit) : 20;
  const offset = (Math.max(1, Math.floor(Number(page)) || 1) - 1) * size;
  const params = [scope.organizationId, scope.classId];
  const where = ["n.organization_id = $1", "n.class_id = $2"];
  if (mine) {
    params.push(scope.userId);
    where.push(`n.created_by = $${params.length}`);
  } else {
    where.push("n.status = 'posted'");
    if (!scope.whole) { params.push(scope.subjectIds || []); where.push(`(n.subject_id IS NULL OR n.subject_id = ANY($${params.length}::int[]))`); }
  }
  const subject = idOf(subjectId);
  if (subject) { params.push(subject); where.push(`n.subject_id = $${params.length}`); }
  // Draft or posted; waiting, reviewed or needs changes only where the class inspects (and, for others' plans, never).
  const inspectedNow = await classSettings.inspectsNotes(db, scope.organizationId, scope.classId);
  if (status === "draft") where.push("n.status = 'draft'");
  else if (status === "posted") where.push("n.status = 'posted'");
  else if (["waiting", "reviewed", "changes"].includes(status)) where.push(inspectedNow && mine ? `n.status = 'posted' AND n.review_status = '${status}'` : "FALSE");
  const term = text(q, LIMITS.search);
  if (term) { params.push(like(term)); where.push(`(n.title ILIKE $${params.length} ESCAPE '\\' OR s.subject_name ILIKE $${params.length} ESCAPE '\\' OR n.objectives ILIKE $${params.length} ESCAPE '\\')`); }
  params.push(size, offset);
  const { rows } = await qd(db, scope.organizationId, 
    `SELECT ${COLUMNS}, c.class_name, s.subject_name, COUNT(*) OVER()::int AS total,
            (SELECT COUNT(*)::int FROM lesson_note_files f WHERE f.note_id = n.id) AS files,
            (SELECT r.reviewer_name FROM lesson_note_reviews r WHERE r.note_id = n.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS reviewed_by
       FROM lesson_notes n
       JOIN classes c ON c.class_id = n.class_id AND c.organization_id = n.organization_id
       LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE ${where.join(" AND ")}
      ORDER BY n.note_date DESC, n.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  const inspected = await classSettings.inspectsNotes(db, scope.organizationId, scope.classId);
  return {
    // What inspection decided is the author's to see: another teacher's note shows no review status.
    notes: rows.map((row) => {
      const mine = Number(row.created_by) === scope.userId;
      return { ...shape(row, { inspected: inspected && mine }), inspected, mine };
    }),
    total: rows.length ? Number(rows[0].total) : 0, page: Math.floor(offset / size) + 1, limit: size, inspected,
  };
}

// What the write dialog needs: this class's subjects (the ones this person may write for), and the classes a note can be copied to.
async function meta(db, scope) {
  const ok = await ready(db);
  const subjects = await subjectsOf(db, scope.organizationId, scope.classId);
  const inspected = await classSettings.inspectsNotes(db, scope.organizationId, scope.classId);
  // Whether the class shares lesson plans with each audience (Class settings › Share with › Lesson plans): the form's yes and no
  // for students and parents are offered only where it does.
  const shared = await classSettings.settingsFor(db, scope.organizationId, scope.classId).catch(() => null);
  return {
    shares: { parents: Boolean(shared && (shared.parents || {}).lessonNotes === true), students: Boolean(shared && (shared.students || {}).lessonNotes === true) },
    maxRangeDays: ok ? await longestTermDays(db, scope.organizationId).catch(() => 130) : 130,
    ready: ok, classId: scope.classId, className: scope.className, canWrite: ok && canWrite(scope), whole: scope.whole,
    subjects: writableSubjects(scope, subjects), allSubjects: subjects, inspected, userId: scope.userId,
  };
}

// The classes this person may copy a note to, each with the subjects they may write there (copies are drafts).
async function targets(db, scope, req) {
  if (!canWrite(scope)) return [];
  const teacher = scope.privileged ? null : await classScope.teacherScope(db, req);
  let classIds = null; // null: every class of the school
  if (teacher) classIds = [...teacher.classes];
  else if (scope.ownClasses && !scope.privileged) classIds = [...scope.ownClasses];
  const params = [scope.organizationId];
  let limit = "";
  if (classIds) { params.push(classIds); limit = "AND class_id = ANY($2::int[])"; }
  const { rows } = await db.query(
    `SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ${limit} ORDER BY LOWER(class_name) LIMIT 100`,
    params
  );
  // Only classes whose Class menu has Lesson plans on.
  const menu = await classSettings.menuForClasses(db, scope.organizationId, rows.map((r) => Number(r.class_id)));
  const open = rows.filter((r) => (menu.get(Number(r.class_id)) || {}).lessonPlans === true);
  rows.length = 0; rows.push(...open);
  const ids = rows.map((r) => Number(r.class_id));
  if (!ids.length) return [];
  const { rows: subjectRows } = await db.query(
    "SELECT subject_id, class_id, subject_name FROM subjects WHERE organization_id = $1 AND class_id = ANY($2::int[]) AND obsolete_at IS NULL ORDER BY LOWER(subject_name)",
    [scope.organizationId, ids]
  );
  return rows.map((r) => {
    const classId = Number(r.class_id);
    // The main or assistant teacher of a class (and a manager) writes for every subject; a subject teacher only for theirs.
    const whole = !teacher || teacher.mainClasses.has(classId);
    const subjects = subjectRows
      .filter((s) => Number(s.class_id) === classId && (whole || teacher.subjects.has(Number(s.subject_id))))
      .map((s) => ({ id: Number(s.subject_id), name: s.subject_name }));
    return { id: classId, name: r.class_name, whole, subjects };
  });
}

// ---- writing ---------------------------------------------------------------------------------------------------
function readFields(body) {
  const title = text(body.title, LIMITS.title);
  const date = dayOf(body.date);
  const objectives = text(body.objectives, LIMITS.objectives);
  const homework = text(body.homework, LIMITS.homework);
  const html = cleanBody(body.bodyHtml);
  if (plainOf(html).length > LIMITS.bodyText) throw new LessonNoteError(`The description can be up to ${LIMITS.bodyText.toLocaleString("en-US")} characters.`);
  const status = body.status === "posted" ? "posted" : "draft";
  return { title, date, objectives, homework, html, status };
}

async function checkSubject(db, scope, subjectId) {
  const id = subjectId === null || subjectId === undefined || subjectId === "" ? null : idOf(subjectId);
  if (subjectId !== null && subjectId !== undefined && subjectId !== "" && !id) throw new LessonNoteError("Choose one of the class's subjects.");
  if (id) {
    const found = await db.query("SELECT 1 FROM subjects WHERE subject_id = $1 AND organization_id = $2 AND class_id = $3 AND obsolete_at IS NULL", [id, scope.organizationId, scope.classId]);
    if (!found.rows.length) throw new LessonNoteError("That subject isn't part of this class.");
    if (!scope.whole && !(scope.subjectIds || []).includes(id)) throw new LessonNoteError("You write lesson plans for the subjects you teach in this class.", 403);
  } else if (!scope.whole) {
    throw new LessonNoteError("Choose the subject this lesson plan is for.");
  }
  return id;
}

// The class's own subject with this name that the person may write for there (a main teacher: any of the class; a subject teacher: theirs).
async function sameSubjectIn(db, target, name) {
  if (!name) return null;
  const subjects = writableSubjects(target, await subjectsOf(db, target.organizationId, target.classId));
  const found = subjects.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return found ? found.id : null;
}

// "Post to other classes": the classes the person may write in (the ones they lead, or subject-teach with the same subject), each
// checked before anything is made. One note per class, the same rule as Copy. Returns [{ scope, subjectId }].
async function resolveOthers(db, scope, req, classIds, subjectName) {
  const ids = [...new Set([].concat(classIds || []).map(idOf).filter(Boolean))].filter((id) => id !== scope.classId);
  if (!ids.length) return [];
  if (ids.length > 20) throw new LessonNoteError("Post to up to 20 other classes at a time.");
  const out = [];
  for (const classId of ids) {
    let target;
    try { target = scope.privileged ? await privilegedScope(db, req, classId) : await scopeFor(db, req, classId); } catch (error) {
      if (error.off) throw error;
      if (error.status === 403 || error.status === 404) throw new LessonNoteError("You can post to the classes you teach.", 403);
      throw error;
    }
    if (!canWrite(target)) throw new LessonNoteError("You can post to the classes you teach.", 403);
    let subjectId = await sameSubjectIn(db, target, subjectName);
    if (!subjectId && !target.whole) throw new LessonNoteError(`You don't teach ${subjectName || "that subject"} in ${target.className}, so the lesson plan can't go there.`, 403);
    out.push({ scope: target, subjectId });
  }
  return out;
}

// One new note row; returns { id, inspected }. The words, dates and visibility are already checked.
async function insertRow(db, target, req, { subjectId, period, fields, flags, status }) {
  const inspected = status === "posted" && await classSettings.inspectsNotes(db, target.organizationId, target.classId);
  const reviewStatus = status === "posted" && inspected ? "waiting" : "none";
  const term = await currentTermId(db, target.organizationId);
  const { rows } = await qd(db, target.organizationId, 
    `INSERT INTO lesson_notes (organization_id, class_id, subject_id, term_id, note_date, end_date, span, visible_from, to_students, to_parents, title, objectives, body_html, homework,
                               status, review_status, created_by, created_by_name, posted_at)
     VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, COALESCE($8::date, ${TODAY}), $9, $10, $11, $12, $13, $14, $15::text, $16::text, $17, $18, CASE WHEN $15::text = 'posted' THEN NOW() END)
     RETURNING id`,
    [target.organizationId, target.classId, subjectId, term, period.start, period.end, period.span, flags.visibleFrom, flags.toStudents, flags.toParents, fields.title,
      fields.objectives || null, fields.html || null, fields.homework || null, status, reviewStatus, target.userId, actorName(req)]
  );
  return { id: Number(rows[0].id), inspected, reviewStatus, className: target.className, classId: target.classId };
}

// Creates or changes a note of the person's own. Returns what the caller needs to alert and log:
// { id, status, reviewStatus, queued (the note just entered the inspection queue), created, copies: [{ id, classId, className, queued }] }.
// A new note may also be posted to other classes (`alsoClassIds`): one note per class, checked before the first is made.
async function save(db, scope, req, body = {}) {
  await needReady(db);
  if (!canWrite(scope)) throw new LessonNoteError("Writing lesson plans is for members of this school's staff.", 403);
  const fields = readFields(body);
  if (!fields.title) throw new LessonNoteError("Give the lesson plan a title.");
  const period = await periodOf(db, scope.organizationId, body);
  const rawFrom = body.visibleFrom === undefined || body.visibleFrom === null || body.visibleFrom === "" ? null : dayOf(body.visibleFrom);
  if (body.visibleFrom && !rawFrom) throw new LessonNoteError("Pick the day it becomes visible.");
  const flags = { visibleFrom: rawFrom, toStudents: body.toStudents === true, toParents: body.toParents === true };
  const subjectId = await checkSubject(db, scope, body.subjectId);
  if (fields.status === "posted" && !fields.objectives && !plainOf(fields.html) && !fields.homework) {
    throw new LessonNoteError("Add a description before you post it. You can keep it as a draft meanwhile.");
  }
  const id = body.id === undefined || body.id === null || body.id === "" ? null : idOf(body.id);
  if (body.id !== undefined && body.id !== null && body.id !== "" && !id) throw new LessonNoteError("That lesson plan isn't available.", 404);
  if (!id) {
    const subjectName = subjectId ? ((await subjectsOf(db, scope.organizationId, scope.classId)).find((x) => x.id === subjectId) || {}).name : "";
    const others = await resolveOthers(db, scope, req, body.alsoClassIds, subjectName);
    const made = await insertRow(db, scope, req, { subjectId, period, fields, flags, status: fields.status });
    const copies = [];
    for (const target of others) {
      const copy = await insertRow(db, target.scope, req, { subjectId: target.subjectId, period, fields, flags, status: fields.status });
      copies.push({ id: copy.id, classId: copy.classId, className: copy.className, queued: copy.inspected && fields.status === "posted", subjectId: target.subjectId });
    }
    forgetAgenda(scope.organizationId);
    return { id: made.id, status: fields.status, reviewStatus: made.reviewStatus, queued: made.inspected && fields.status === "posted", requeued: false, created: true, inspected: made.inspected, copies };
  }
  const inspected = fields.status === "posted" && await classSettings.inspectsNotes(db, scope.organizationId, scope.classId);
  const reviewStart = inspected ? "waiting" : "none";
  // One statement reads the note as it was and changes it, so two saves at once can't both think they queued it.
  const { rows } = await qd(db, scope.organizationId, 
    `WITH old AS (
       SELECT id, status, review_status FROM lesson_notes
        WHERE id = $1 AND organization_id = $2 AND class_id = $3 AND (created_by = $4 OR $19::boolean) FOR UPDATE)
     UPDATE lesson_notes n
        SET subject_id = $5, note_date = $6::date, end_date = $14::date, span = $15, visible_from = COALESCE($16::date, n.visible_from, ${TODAY}),
            to_students = $17, to_parents = $18, title = $7, objectives = $8, body_html = $9, homework = $10, status = $11::text,
            review_status = CASE WHEN $11::text = 'posted' THEN $12::text ELSE 'none' END,
            posted_at = CASE WHEN $11::text = 'posted' THEN COALESCE(n.posted_at, NOW()) ELSE NULL END,
            term_id = COALESCE(n.term_id, $13), updated_at = clock_timestamp()
       FROM old
      WHERE n.id = old.id
      RETURNING n.id, old.status AS old_status, old.review_status AS old_review`,
    [id, scope.organizationId, scope.classId, scope.userId, subjectId, period.start, fields.title, fields.objectives || null, fields.html || null, fields.homework || null,
      fields.status, reviewStart, await currentTermId(db, scope.organizationId), period.end, period.span, flags.visibleFrom, flags.toStudents, flags.toParents, Boolean(scope.manager)]
  );
  if (!rows.length) throw new LessonNoteError("That lesson plan isn't available, or it isn't yours to change.", 404);
  forgetAgenda(scope.organizationId);
  const was = rows[0];
  const queued = inspected && !(was.old_status === "posted" && was.old_review === "waiting");
  // A note that had been reviewed (or asked for changes) and is posted again is back in the queue.
  const requeued = inspected && was.old_status === "posted" && (was.old_review === "reviewed" || was.old_review === "changes");
  return { id, status: fields.status, reviewStatus: fields.status === "posted" ? reviewStart : "none", queued, requeued, created: false, inspected, copies: [] };
}

// Copies a note as a draft (same words, no files) to another day and, optionally, another class the person may write in.
async function duplicate(db, scope, req, noteId, { date, classId = null, subjectId = null } = {}) {
  await needReady(db);
  if (!canWrite(scope)) throw new LessonNoteError("Writing lesson plans is for members of this school's staff.", 403);
  const id = idOf(noteId);
  const row = id ? await noteRow(db, scope.organizationId, id) : null;
  if (!row || Number(row.class_id) !== scope.classId || !readable(scope, row)) throw new LessonNoteError("That lesson plan isn't available.", 404);
  const day = dayOf(date);
  if (!day) throw new LessonNoteError("Pick the day for the copy.");
  const targetClass = classId ? idOf(classId) : scope.classId;
  if (!targetClass) throw new LessonNoteError("Choose a class.");
  let target = scope;
  if (targetClass !== scope.classId) {
    // Any class this person may open, with their own rights there (the whole class or only their subjects).
    target = await scopeFor(db, req, targetClass);
    if (!canWrite(target)) throw new LessonNoteError("You can copy a lesson plan to the classes you teach.", 403);
  }
  let subject = null;
  if (targetClass === scope.classId) {
    subject = row.subject_id ? Number(row.subject_id) : null;
    if (subjectId !== null && subjectId !== undefined && subjectId !== "") subject = idOf(subjectId);
  } else if (subjectId !== null && subjectId !== undefined && subjectId !== "") {
    subject = idOf(subjectId);
  } else if (row.subject_id) {
    // The same subject name in the other class, when it has one.
    const same = await db.query(
      "SELECT subject_id FROM subjects WHERE organization_id = $1 AND class_id = $2 AND obsolete_at IS NULL AND LOWER(subject_name) = LOWER($3) LIMIT 1",
      [scope.organizationId, targetClass, row.subject_name || ""]
    );
    subject = same.rows[0] ? Number(same.rows[0].subject_id) : null;
  }
  const checked = await checkSubject(db, target, subject);
  // The copy covers the same kind of period from the new day: a day, the week of it, or as many days as the original.
  const oldSpan = row.span || "day";
  const length = daysBetween(row.day, row.end_day || row.day);
  const period = oldSpan === "week" ? { span: "week", start: mondayOf(day), end: addDays(mondayOf(day), 4) }
    : { span: oldSpan, start: day, end: oldSpan === "range" ? addDays(day, length) : day };
  const made = await insertRow(db, target, req, {
    subjectId: checked, period, status: "draft",
    fields: { title: row.title, objectives: row.objectives, html: cleanBody(row.body_html), homework: row.homework },
    flags: { visibleFrom: null, toStudents: Boolean(row.to_students), toParents: Boolean(row.to_parents) },
  });
  forgetAgenda(scope.organizationId);
  return { id: made.id, classId: targetClass, className: target.className, date: day };
}

// Removes a draft of the person's own that nobody has reviewed. A posted note is moved back to a draft first.
async function remove(db, scope, noteId) {
  await needReady(db);
  const id = idOf(noteId);
  const row = id ? await noteRow(db, scope.organizationId, id) : null;
  if (!row || Number(row.class_id) !== scope.classId || Number(row.created_by) !== scope.userId) throw new LessonNoteError("That lesson plan isn't available, or it isn't yours to remove.", 404);
  if (row.status === "posted") throw new LessonNoteError("Move it back to a draft before you remove it.");
  const reviews = await db.query("SELECT 1 FROM lesson_note_reviews WHERE organization_id = $1 AND note_id = $2 LIMIT 1", [scope.organizationId, id]);
  if (reviews.rows.length) throw new LessonNoteError("It has been reviewed, so it is kept. You can leave it as a draft.");
  const files = (await db.query("SELECT storage_key FROM lesson_note_files WHERE organization_id = $1 AND note_id = $2", [scope.organizationId, id])).rows;
  const gone = await db.query("DELETE FROM lesson_notes WHERE id = $1 AND organization_id = $2 AND created_by = $3 AND status = 'draft' RETURNING id", [id, scope.organizationId, scope.userId]);
  if (!gone.rows.length) throw new LessonNoteError("That lesson plan isn't available.", 404);
  forgetAgenda(scope.organizationId);
  return { id, label: row.title, className: row.class_name, files };
}

// ---- files ------------------------------------------------------------------------------------------------------
async function ownNote(db, scope, noteId) {
  await needReady(db);
  const id = idOf(noteId);
  const row = id ? await noteRow(db, scope.organizationId, id) : null;
  if (!row || Number(row.class_id) !== scope.classId || (Number(row.created_by) !== scope.userId && !scope.manager) || !canWrite(scope)) throw new LessonNoteError("That lesson plan isn't available, or it isn't yours to change.", 404);
  return row;
}
async function addFiles(db, scope, noteId, uploads) {
  const row = await ownNote(db, scope, noteId);
  const lessonFiles = require("./lessonNoteFiles");
  const have = (await db.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(size_bytes), 0)::bigint AS bytes FROM lesson_note_files WHERE organization_id = $1 AND note_id = $2", [scope.organizationId, row.id])).rows[0];
  const room = Math.max(0, lessonFiles.MAX_FILES - Number(have.n));
  const { saved, errors } = await lessonFiles.saveAll(scope.organizationId, row.id, uploads, { room, usedBytes: Number(have.bytes) });
  if (saved.length) {
    try {
      await db.query(
        `INSERT INTO lesson_note_files (organization_id, note_id, kind, file_name, content_type, size_bytes, storage_key)
         SELECT $1, $2, u.kind, u.file_name, u.content_type, u.size_bytes, u.storage_key
           FROM unnest($3::text[], $4::text[], $5::text[], $6::int[], $7::text[]) AS u(kind, file_name, content_type, size_bytes, storage_key)`,
        [scope.organizationId, row.id, saved.map((f) => f.kind), saved.map((f) => f.fileName), saved.map((f) => f.contentType), saved.map((f) => f.size), saved.map((f) => f.key)]
      );
      // A posted note whose files changed is a change to the note: it goes back to the queue like any edit.
      await db.query("UPDATE lesson_notes SET updated_at = clock_timestamp() WHERE id = $1 AND organization_id = $2", [row.id, scope.organizationId]);
    } catch (error) {
      await lessonFiles.discard(saved);
      throw error;
    }
  }
  return { added: saved.length, errors, names: saved.map((f) => f.fileName), note: row };
}
async function removeFile(db, scope, noteId, fileId) {
  const row = await ownNote(db, scope, noteId);
  const fid = idOf(fileId);
  const gone = fid ? await db.query("DELETE FROM lesson_note_files WHERE id = $1 AND note_id = $2 AND organization_id = $3 RETURNING storage_key, file_name", [fid, row.id, scope.organizationId]) : { rows: [] };
  if (!gone.rows.length) throw new LessonNoteError("That file isn't on this lesson plan.", 404);
  await db.query("UPDATE lesson_notes SET updated_at = clock_timestamp() WHERE id = $1 AND organization_id = $2", [row.id, scope.organizationId]);
  return { storage_key: gone.rows[0].storage_key, name: gone.rows[0].file_name, note: row };
}
// The file a person may open from the classroom: the same rule as reading the note.
async function fileFor(db, scope, noteId, fileId) {
  await needReady(db);
  const id = idOf(noteId);
  const fid = idOf(fileId);
  const row = id ? await noteRow(db, scope.organizationId, id) : null;
  if (!row || !fid || Number(row.class_id) !== scope.classId || !readable(scope, row)) throw new LessonNoteError("That file isn't available.", 404);
  const file = (await db.query("SELECT kind, file_name, storage_key FROM lesson_note_files WHERE id = $1 AND note_id = $2 AND organization_id = $3", [fid, id, scope.organizationId])).rows[0];
  if (!file) throw new LessonNoteError("That file isn't available.", 404);
  return file;
}

// ---- the Agenda ------------------------------------------------------------------------------------------------------
function forgetAgenda(organizationId) {
  try { require("./classAgenda").forget(organizationId); } catch (_error) { /* the agenda keeps its copy a few seconds */ }
}
const toneOf = (id) => ["teal", "blue", "violet", "amber", "rose", "green", "slate"][Number(id) % 7] || "teal";

// A note's days on the agenda inside [start, end): a day note on its day, a week or range on each school day (Monday to Friday) of
// its range, as one plain item each. Nothing is stored per day; this is worked out from the note's first and last day.
function daysOnAgenda(row, start, end) {
  const first = row.day;
  const last = row.end_day || row.day;
  if ((row.span || "day") === "day") return first >= start && first < end ? [first] : [];
  const days = [];
  let day = first < start ? start : first;
  for (let n = 0; n < 400 && day <= last && day < end; n += 1, day = addDays(day, 1)) if (isWeekday(day)) days.push(day);
  return days;
}
// The homework line of a note is one to-do on the agenda: on a day note's own day, and on the LAST school day (Monday to Friday)
// of a week or range note. `tickKey` names it for the tick routes (utils/classAgenda.js keeps the ticks against note and day).
function homeworkDay(row) {
  const first = row.day;
  if ((row.span || "day") === "day") return first;
  let day = row.end_day || row.day;
  for (let n = 0; n < 3 && !isWeekday(day); n += 1) day = addDays(day, -1);
  return day < first ? first : day;
}
function homeworkItems(row, start, end, extra = {}) {
  const text = String(row.homework || "").trim();
  if (!text) return [];
  const day = homeworkDay(row);
  if (day < start || day >= end) return [];
  return [{
    allDay: true, startTime: "", endTime: "", editable: false, endDate: day, date: day,
    id: `homework-${row.id}-${day}`, recordId: Number(row.id), layer: "homework", kind: "todo", tickKey: `note:${Number(row.id)}:${day}`, noteDay: day,
    title: excerpt(text, 140), subtitle: `${row.subject_name || "Lesson plan"} · Homework`, note: "", tone: row.subject_id ? toneOf(row.subject_id) : "teal",
    subjectIds: row.subject_id ? [Number(row.subject_id)] : [], ...extra,
  }];
}
// On the agenda a note's line says its own topic; the small line under it says what it is: "Lesson plan · English" and, for a week
// or range, which one ("· Week of Dec 7").
const agendaTitle = (row) => row.title;
const agendaSubtitle = (row) => ["Lesson plan", row.subject_name, (row.span || "day") === "day" ? "" : rangeLabel(row.span, row.day, row.end_day || row.day)].filter(Boolean).join(" · ");
const AGENDA_COLUMNS = `n.id, n.title, n.objectives, n.homework, n.subject_id, s.subject_name, n.span, n.created_by,
       to_char(n.note_date, 'YYYY-MM-DD') AS day, to_char(COALESCE(n.end_date, n.note_date), 'YYYY-MM-DD') AS end_day`;
const OVERLAP = "COALESCE(n.end_date, n.note_date) >= $3::date AND n.note_date < $4::date";

// Posted notes on the staff agenda: plain items that open the note. A teacher of some subjects sees the notes of their
// subjects and the ones for no subject in particular.
async function agendaItems(db, scope, { start, end }) {
  if (!featureOn(scope.organizationId) || !(await ready(db))) return [];
  if (!(await classSettings.menuItemOn(db, scope.organizationId, scope.classId, "lessonPlans"))) return [];
  const params = [scope.organizationId, scope.classId, start, end];
  let filter = "";
  if (!scope.whole) { params.push(scope.subjectIds || []); filter = `AND (n.subject_id IS NULL OR n.subject_id = ANY($${params.length}::int[]))`; }
  const { rows } = await db.query(
    `SELECT ${AGENDA_COLUMNS}
       FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.organization_id = $1 AND n.class_id = $2 AND n.status = 'posted' AND ${OVERLAP} ${filter}
      ORDER BY n.note_date, n.id LIMIT 300`,
    params
  );
  const items = [];
  rows.forEach((row) => daysOnAgenda(row, start, end).forEach((day) => items.push({
    allDay: true, startTime: "", endTime: "", editable: false, endDate: day, date: day,
    id: `lessonnote-${row.id}-${day}`, recordId: Number(row.id), layer: "lessonnote", kind: "lessonnote", openable: true, mine: Number(row.created_by) === scope.userId,
    title: agendaTitle(row), subtitle: agendaSubtitle(row), note: excerpt(row.objectives, 160), tone: row.subject_id ? toneOf(row.subject_id) : "teal",
    subjectIds: row.subject_id ? [Number(row.subject_id)] : [],
  })));
  // The homework line, a to-do on its day (teachers see how many of the class have ticked it; the tick is the students').
  rows.forEach((row) => items.push(...homeworkItems(row, start, end, { openable: true, mine: Number(row.created_by) === scope.userId })));
  return items.slice(0, 600);
}

// Posted notes for a family, only where the class shares Lesson plans with that audience (the caller checks), the teacher said yes to
// that audience for this note, and its "visible from" day has come: the title, the subject and the homework line, for a subject the
// student takes. Never the full note, a file or a review.
async function familyItems(db, { organizationId, classId, start, end, student, audience = "parents" }) {
  if (!featureOn(organizationId) || !(await ready(db))) return [];
  if (!(await classSettings.menuItemOn(db, organizationId, classId, "lessonPlans"))) return [];
  const takes = require("./studentSubjects").takesSql("$5::int", "n.subject_id", "$6");
  const flag = audience === "students" ? "n.to_students" : "n.to_parents";
  const { rows } = await qd(db, organizationId, 
    `SELECT ${AGENDA_COLUMNS}
       FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.organization_id = $1 AND n.class_id = $2 AND n.status = 'posted' AND ${OVERLAP}
        AND ${flag} = TRUE AND (n.visible_from IS NULL OR n.visible_from <= ${TODAY})
        AND (n.subject_id IS NULL OR ${takes})
      ORDER BY n.note_date, n.id LIMIT 300`,
    [organizationId, classId, start, end, student.id, student.termId || 0]
  );
  const items = [];
  rows.forEach((row) => daysOnAgenda(row, start, end).forEach((day) => items.push({
    allDay: true, startTime: "", endTime: "", editable: false, endDate: day, date: day,
    id: `lessonnote-${row.id}-${day}`, recordId: Number(row.id), layer: "lessonnote", kind: "lessonnote", openable: false,
    // Each line opens the plan's own read-only page (the child's for a parent, the student's own).
    link: audience === "students" ? `/student/lesson-plan/${Number(row.id)}` : `/guardian/child/lesson-plan/${Number(row.id)}?studentId=${Number(student.id)}`,
    title: agendaTitle(row), subtitle: agendaSubtitle(row), note: "", tone: row.subject_id ? toneOf(row.subject_id) : "teal",
    subjectIds: row.subject_id ? [Number(row.subject_id)] : [],
  })));
  rows.forEach((row) => items.push(...homeworkItems(row, start, end)));
  return items.slice(0, 600);
}

// ---- alerts ------------------------------------------------------------------------------------------------------
const hubLink = (noteId) => `/common/management?panel=lesson-notes&page=${encodeURIComponent(`/common/lesson-notes/manage?open=${Number(noteId)}`)}&label=${encodeURIComponent("Lesson plans")}`;
const classroomLink = (classId, noteId) => `/common/classDashboard/${Number(classId)}/lesson-plans?lessonNote=${Number(noteId)}`;
const clip = (value, max) => String(value || "").slice(0, max);

// A note just entered the queue: everyone who holds Inspect Lesson Plans (not the author) hears, on the bell only.
async function alertInspectors(db, { organizationId, note, className, subjectName, authorId, authorName, again = false }) {
  const { notifyByPermission } = require("./notificationService");
  const title = clip(`${again ? "Lesson plan updated" : "New lesson plan"}: ${subjectName || "General"}, ${className}, ${authorName}`, 250);
  await notifyByPermission(db, {
    orgId: organizationId, permission: PERMISSION, type: "lesson_note_review", title, body: clip(note.title, 300), link: hubLink(note.id), refId: Number(note.id), exceptUserId: authorId,
  });
}
// The author hears what the inspector decided, with the comment.
async function alertAuthor(db, { organizationId, note, decision, comment, reviewerName }) {
  const { createNotification } = require("./notificationService");
  const title = clip(decision === "reviewed" ? `Lesson plan reviewed: ${note.title}` : `Lesson plan needs changes: ${note.title}`, 250);
  await createNotification(db, {
    orgId: organizationId, recipientType: "staff", recipientId: Number(note.created_by), type: "lesson_note_decision", title,
    body: clip(`${reviewerName}: ${comment}`, 500), link: classroomLink(note.class_id, note.id), refId: Number(note.id),
  });
}

// ---- Management: every posted note of the school ---------------------------------------------------------------------------
// Who may open the panel: the permission, with the feature (and the tables) in place. The school's own account and a manager
// who was never saved hold it by default; everyone else only when a manager gave it.
async function manageAccess(db, req) {
  const organizationId = Number(req.session && req.session.organizationId);
  if (!organizationId || !featureOn(organizationId)) return false;
  const { userHasPermission, sessionActor } = require("../middleware/permissionMiddleware");
  return userHasPermission(db, sessionActor(req), PERMISSION);
}

async function inspectedClassIds(db, organizationId) {
  const { rows } = await db.query("SELECT class_id FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL", [organizationId]);
  const map = await classSettings.inspectsNotesFor(db, organizationId, rows.map((r) => r.class_id));
  return [...map.entries()].filter(([, on]) => on).map(([id]) => id);
}

async function manageList(db, organizationId, filters = {}) {
  await needReady(db);
  const size = PAGE_SIZES.includes(Number(filters.limit)) ? Number(filters.limit) : 20;
  const offset = (Math.max(1, Math.floor(Number(filters.page)) || 1) - 1) * size;
  const inspected = await inspectedClassIds(db, organizationId);
  const params = [organizationId, inspected];
  const where = ["n.organization_id = $1", "n.status = 'posted'"];
  const add = (sql, value) => { params.push(value); where.push(sql.replace("?", `$${params.length}`)); };
  const classId = idOf(filters.classId);
  if (classId) add("n.class_id = ?", classId);
  if (filters.subject) add("LOWER(s.subject_name) = LOWER(?)", text(filters.subject, 120));
  const teacher = idOf(filters.teacherId);
  if (teacher) add("n.created_by = ?", teacher);
  const from = dayOf(filters.from);
  const to = dayOf(filters.to);
  if (from) add("COALESCE(n.end_date, n.note_date) >= ?::date", from);
  if (to) add("n.note_date <= ?::date", to);
  const status = String(filters.status || "");
  if (["waiting", "reviewed", "changes"].includes(status)) { params.push(status); where.push(`n.class_id = ANY($2::int[]) AND n.review_status = $${params.length}`); }
  else if (status === "none") where.push("(NOT n.class_id = ANY($2::int[]) OR n.review_status = 'none')");
  const term = text(filters.q, LIMITS.search);
  if (term) { params.push(like(term)); where.push(`(n.title ILIKE $${params.length} ESCAPE '\\' OR s.subject_name ILIKE $${params.length} ESCAPE '\\' OR c.class_name ILIKE $${params.length} ESCAPE '\\' OR n.created_by_name ILIKE $${params.length} ESCAPE '\\')`); }
  params.push(size, offset);
  const { rows } = await qd(db, organizationId, 
    `SELECT ${COLUMNS}, c.class_name, s.subject_name, COUNT(*) OVER()::int AS total,
            (SELECT COUNT(*)::int FROM lesson_note_files f WHERE f.note_id = n.id) AS files
       FROM lesson_notes n
       JOIN classes c ON c.class_id = n.class_id AND c.organization_id = n.organization_id
       LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE ${where.join(" AND ")}
      ORDER BY (n.review_status = 'waiting' AND n.class_id = ANY($2::int[])) DESC, n.note_date DESC, n.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  const waiting = (await db.query(
    "SELECT COUNT(*)::int AS n FROM lesson_notes WHERE organization_id = $1 AND status = 'posted' AND review_status = 'waiting' AND class_id = ANY($2::int[])",
    [organizationId, inspected]
  )).rows[0].n;
  const set = new Set(inspected);
  return {
    notes: rows.map((row) => shape(row, { inspected: set.has(Number(row.class_id)) })),
    total: rows.length ? Number(rows[0].total) : 0, page: Math.floor(offset / size) + 1, limit: size, waiting,
  };
}

// What the filters offer: only classes, subjects and teachers that have a posted note.
async function manageFilters(db, organizationId) {
  await needReady(db);
  const [classes, subjects, teachers] = await Promise.all([
    db.query(`SELECT DISTINCT c.class_id AS id, c.class_name AS name FROM lesson_notes n JOIN classes c ON c.class_id = n.class_id AND c.organization_id = n.organization_id
               WHERE n.organization_id = $1 AND n.status = 'posted' ORDER BY c.class_name LIMIT 300`, [organizationId]),
    db.query(`SELECT DISTINCT s.subject_name AS name FROM lesson_notes n JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
               WHERE n.organization_id = $1 AND n.status = 'posted' ORDER BY s.subject_name LIMIT 300`, [organizationId]),
    db.query(`SELECT created_by AS id, MAX(created_by_name) AS name FROM lesson_notes WHERE organization_id = $1 AND status = 'posted' GROUP BY created_by ORDER BY MAX(created_by_name) LIMIT 300`, [organizationId]),
  ]);
  return {
    classes: classes.rows.map((r) => ({ id: Number(r.id), name: r.name })),
    subjects: subjects.rows.map((r) => r.name),
    teachers: teachers.rows.map((r) => ({ id: Number(r.id), name: r.name || "Teacher" })),
  };
}

// One posted note for an inspector, read only, with its files and the whole trail.
async function manageDetail(db, organizationId, noteId, viewerUserId, { manager = false } = {}) {
  await needReady(db);
  const id = idOf(noteId);
  const row = id ? await noteRow(db, organizationId, id) : null;
  if (!row || row.status !== "posted") throw new LessonNoteError("That lesson plan isn't available.", 404);
  const inspected = await classSettings.inspectsNotes(db, organizationId, Number(row.class_id));
  const [files, reviews] = await Promise.all([filesOf(db, organizationId, id), reviewsOf(db, organizationId, id)]);
  const own = Boolean(viewerUserId) && Number(row.created_by) === Number(viewerUserId);
  return {
    ...shape(row, { inspected }), objectives: row.objectives || "", bodyHtml: cleanBody(row.body_html), homework: row.homework || "",
    version: String(row.version), files, reviews, own, canEdit: own || Boolean(manager), canReview: inspected && !own,
    why: !inspected ? "This class doesn't inspect lesson plans, so there is nothing to review." : (own ? "You wrote this lesson plan, so someone else reviews it." : ""),
  };
}
async function manageFile(db, organizationId, noteId, fileId) {
  await needReady(db);
  const id = idOf(noteId);
  const fid = idOf(fileId);
  const row = id ? await noteRow(db, organizationId, id) : null;
  if (!row || row.status !== "posted" || !fid) throw new LessonNoteError("That file isn't available.", 404);
  const file = (await db.query("SELECT kind, file_name, storage_key FROM lesson_note_files WHERE id = $1 AND note_id = $2 AND organization_id = $3", [fid, id, organizationId])).rows[0];
  if (!file) throw new LessonNoteError("That file isn't available.", 404);
  return file;
}

// Marks a posted note Reviewed or Needs changes, with a comment. The rules, all enforced here:
//  - only a posted note of a class that inspects lesson plans right now;
//  - never by its author;
//  - on the version the inspector opened (an edit in between asks them to open it again).
async function review(db, { organizationId, reviewerId = null, reviewerName = "A reviewer" }, noteId, { decision, comment, version } = {}) {
  await needReady(db);
  const id = idOf(noteId);
  if (!id) throw new LessonNoteError("That lesson plan isn't available.", 404);
  if (decision !== "reviewed" && decision !== "changes") throw new LessonNoteError("Choose Reviewed or Needs changes.");
  const words = text(comment, LIMITS.comment);
  if (words.length < 3) throw new LessonNoteError(decision === "changes" ? "Say what needs to change." : "Add a short comment.");
  if (!/^\d{1,16}$/.test(String(version || ""))) throw new LessonNoteError("Open the lesson plan again before you review it.", 409);
  const row = await noteRow(db, organizationId, id);
  if (!row || row.status !== "posted") throw new LessonNoteError("That lesson plan isn't available.", 404);
  if (!(await classSettings.inspectsNotes(db, organizationId, Number(row.class_id)))) throw new LessonNoteError("This class doesn't inspect lesson plans, so there is nothing to review.", 409);
  if (reviewerId && Number(row.created_by) === Number(reviewerId)) throw new LessonNoteError("You wrote this lesson plan, so someone else reviews it.", 403);
  const done = await db.query(
    `WITH upd AS (
       UPDATE lesson_notes n SET review_status = $3
        WHERE n.id = $1 AND n.organization_id = $2 AND n.status = 'posted'
          AND (${VERSION})::text = $4 AND ($5::int IS NULL OR n.created_by <> $5::int)
        RETURNING n.id)
     INSERT INTO lesson_note_reviews (organization_id, note_id, reviewer_id, reviewer_name, decision, comment)
     SELECT $2, upd.id, $5::int, $6, $3, $7 FROM upd RETURNING id`,
    [id, organizationId, decision, String(version), reviewerId ? Number(reviewerId) : null, reviewerName, words]
  );
  if (!done.rows.length) throw new LessonNoteError("This lesson plan was changed after you opened it. Open it again to review what it says now.", 409);
  return { id, decision, comment: words, note: row };
}

// ---- Management: the classes the form's first field offers ----------------------------------------------------------------
async function manageClasses(db, organizationId) {
  const { rows } = await db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY LOWER(class_name) LIMIT 300", [organizationId]);
  // Only classes whose Class menu has Lesson plans on can be written for.
  const menu = await classSettings.menuForClasses(db, organizationId, rows.map((r) => Number(r.class_id)));
  return rows.filter((r) => (menu.get(Number(r.class_id)) || {}).lessonPlans === true).map((r) => ({ id: Number(r.class_id), name: r.class_name }));
}

// ---- Families: the "Lesson plans" page of a child (parents) and of a student ----------------------------------------------------
// A plan is theirs to read when ALL of these hold: it is posted, in the child's own class, for a subject the student takes (or none),
// the teacher said yes to that audience, the class shares Lesson plans with that audience (Share with) and its visible-from day has come.
// They read the title, subject, days, homework line, description and files; never the objectives, a review or the inspection.
const familyWhere = (audience) => `n.status = 'posted' AND ${audience === "students" ? "n.to_students" : "n.to_parents"} = TRUE AND (n.visible_from IS NULL OR n.visible_from <= ${TODAY})`;
async function classSharesWith(db, organizationId, classId, audience) {
  if (!featureOn(organizationId) || !classId) return false;
  const settings = await classSettings.settingsFor(db, organizationId, classId).catch(() => null);
  // The class must have Lesson plans in its own menu too (Class settings › Class menu), besides sharing them with this audience.
  return Boolean(settings && settings.lessonPlans === true && (settings[audience] || {}).lessonNotes === true);
}
const planRow = (row) => ({
  id: Number(row.id), title: row.title, subjectId: row.subject_id ? Number(row.subject_id) : null, subject: row.subject_name || "",
  span: row.span || "day", startDate: row.day, endDate: row.end_day || row.day, rangeLabel: rangeLabel(row.span || "day", row.day, row.end_day || row.day),
  homework: excerpt(row.homework, 200),
});
async function familyPlans(db, { organizationId, student, audience, subjectId = null, page = 1, limit = 20 }) {
  const empty = { plans: [], total: 0, page: 1, limit: 20, subjects: [], shared: false };
  if (!student || !student.classId || !(await ready(db)) || !(await classSharesWith(db, organizationId, student.classId, audience))) return empty;
  const size = PAGE_SIZES.includes(Number(limit)) ? Number(limit) : 20;
  const offset = (Math.max(1, Math.floor(Number(page)) || 1) - 1) * size;
  const takes = require("./studentSubjects").takesSql("$3::int", "n.subject_id", "$4");
  const base = `FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.organization_id = $1 AND n.class_id = $2 AND ${familyWhere(audience)} AND (n.subject_id IS NULL OR ${takes})`;
  const params = [organizationId, student.classId, student.id, student.termId || 0];
  const subject = idOf(subjectId);
  const filter = subject ? ` AND n.subject_id = $${params.push(subject)}` : "";
  params.push(size, offset);
  const [{ rows }, subjects] = await Promise.all([
    qd(db, organizationId, `SELECT n.id, n.title, n.homework, n.subject_id, s.subject_name, n.span, to_char(n.note_date, 'YYYY-MM-DD') AS day, to_char(COALESCE(n.end_date, n.note_date), 'YYYY-MM-DD') AS end_day, COUNT(*) OVER()::int AS total
              ${base}${filter} ORDER BY n.note_date DESC, n.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params),
    qd(db, organizationId, `SELECT DISTINCT s.subject_id, s.subject_name ${base} AND n.subject_id IS NOT NULL ORDER BY s.subject_name LIMIT 60`, params.slice(0, 4)),
  ]);
  return { shared: true, plans: rows.map(planRow), total: rows.length ? Number(rows[0].total) : 0, page: Math.floor(offset / size) + 1, limit: size, subjects: subjects.rows.map((r) => ({ id: Number(r.subject_id), name: r.subject_name })) };
}
async function familyPlan(db, { organizationId, noteId, student, audience }) {
  const id = idOf(noteId);
  if (!id || !student || !student.classId || !(await ready(db)) || !(await classSharesWith(db, organizationId, student.classId, audience))) return null;
  const takes = require("./studentSubjects").takesSql("$4::int", "n.subject_id", "$5");
  const { rows } = await qd(db, organizationId, 
    `SELECT n.id, n.title, n.homework, n.body_html, n.subject_id, s.subject_name, n.span, to_char(n.note_date, 'YYYY-MM-DD') AS day, to_char(COALESCE(n.end_date, n.note_date), 'YYYY-MM-DD') AS end_day
       FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.id = $1 AND n.organization_id = $2 AND n.class_id = $3 AND ${familyWhere(audience)} AND (n.subject_id IS NULL OR ${takes})`,
    [id, organizationId, student.classId, student.id, student.termId || 0]
  );
  if (!rows[0]) return null;
  const files = await filesOf(db, organizationId, id);
  return { ...planRow(rows[0]), date: rows[0].day, homework: rows[0].homework || "", bodyHtml: cleanBody(rows[0].body_html), files };
}
async function familyPlanFile(db, { organizationId, noteId, fileId, student, audience }) {
  const plan = await familyPlan(db, { organizationId, noteId, student, audience });
  const fid = idOf(fileId);
  if (!plan || !fid) return null;
  const { rows } = await db.query("SELECT kind, file_name, storage_key FROM lesson_note_files WHERE id = $1 AND note_id = $2 AND organization_id = $3", [fid, plan.id, organizationId]);
  return rows[0] || null;
}

module.exports = {
  todaySql,
  privilegedScope,
  FEATURE, PERMISSION, LIMITS, PAGE_SIZES, REVIEW_LABELS, featureOn, ready, LessonNoteError, idOf, dayOf, cleanBody, plainOf, excerpt,
  scopeFor, canWrite, readable, subjectVisible, meta, targets, list, detail, save, duplicate, remove, addFiles, removeFile, fileFor,
  agendaItems, familyItems, homeworkDay, homeworkItems, forgetAgenda, alertInspectors, alertAuthor, hubLink, classroomLink, noteRow,
  manageClasses, familyPlans, familyPlan, familyPlanFile, classSharesWith, manageAccess, manageList, manageFilters, manageDetail, manageFile, review, actorName,
};
