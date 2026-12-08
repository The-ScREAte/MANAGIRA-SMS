"use strict";

// The class agenda (feature class_agenda): Class Tools > Agenda & schedule > Agenda, and the Agenda a
// family reads. A week of one class as plain rows under each day. It reads the tables the other
// calendars read and adds one small thing of its own: agenda items a teacher writes for a day
// (class_agenda_items, a to-do with a tick box or a plain note) and the ticks (class_agenda_done).
//
// Staff see, for ONE class and for who is looking:
//   agenda items, tests (on the day they close), lessons, school events and activities, days off and
//   term dates, the class's student birthdays (names, never ages), and their own tasks.
// A family sees only what is shared with them (Class settings > Share with > Agenda): agenda items,
// online tests (approved question sets), events shared with families, the class timetable, days off.
// Never staff-only events, birthdays or anyone's tasks.
const classScope = require("./classScope");
const classSettings = require("./classSettings");
const { classLessonItems, closedDays } = require("./lessonCalendar");
const { listActivities } = require("./classActivities");
const { isElevated, dayIn } = require("./birthdayCalendar");
const { BoundedMap } = require("./boundedMap");
const deadlines = require("./deadlines");
const { alreadyThere } = require("./schemaHas");

const FEATURE = "class_agenda";
const MAX_RANGE_DAYS = 60; // a week and its neighbours; never a term at once
const CACHE_MS = 10 * 1000;
const cache = new BoundedMap(600);
const TONES = ["teal", "blue", "violet", "amber", "rose", "green", "slate"];

const featureOn = (organizationId) => require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) });

// Only a plain positive whole number names a class or an item ("0x9" or "9abc" don't), as in classScope.
const idOf = (value) => {
  const raw = String(Array.isArray(value) ? value[0] : (value ?? "")).trim();
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (value) => (DAY.test(String(value || "")) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) ? String(value) : null);
const addDays = (key, n) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const hhmm = (t) => (t ? String(t).slice(0, 5) : "");
const dateKey = (d) => {
  if (!d) return null;
  if (typeof d === "string") return d.slice(0, 10);
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const toneOf = (id) => (id ? TONES[Number(id) % TONES.length] : "teal");

class AgendaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---- the tables: code works before the migration has run ------------------------------------
let tablesKnown = false;
let missingSince = 0;
async function ready(db) {
  if (tablesKnown) return true;
  if (missingSince && Date.now() - missingSince < 60 * 1000) return false;
  try {
    await db.query("SELECT 1 FROM class_agenda_items LIMIT 0");
    await db.query("SELECT 1 FROM class_agenda_done LIMIT 0");
    tablesKnown = true;
    missingSince = 0;
    return true;
  } catch (error) {
    if (error && error.code === "42P01") { missingSince = Date.now(); return false; }
    throw error;
  }
}

// The optional "Due time" of a to-do (feature due_markers, migration 2027-02-27_agenda_due_time.sql): read through the row as JSON, so
// everything works before the column exists; written only once it does.
const dueTimeThere = (db) => alreadyThere(db, { columns: [["class_agenda_items", "due_time"]] });

const roleOf = (req) => String(req.session?.userRole || req.session?.user?.account_type || req.session?.accountType || "").trim().toLowerCase();
const userIdOf = (req) => Number(req.session?.userId || req.session?.user?.user_id || 0) || 0;

// ---- who is looking ----------------------------------------------------------------------------
// Throws AgendaError when the class isn't theirs: drivers never, a teacher only a class they teach,
// a limited supervisor only their own classes, nobody another school's class.
async function scopeFor(db, req, classId) {
  const organizationId = Number(req.session?.organizationId);
  const id = idOf(classId);
  if (!organizationId || !id) throw new AgendaError("Choose a class.", 400);
  const role = roleOf(req);
  if (role === "driver" || String(req.session?.accountType || "").toLowerCase() === "driver") {
    throw new AgendaError("The class agenda isn't available for drivers.", 403);
  }
  if (["guardian", "student", "parent"].includes(role)) throw new AgendaError("Not available.", 403);
  const found = await db.query(
    "SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2 AND obsolete_at IS NULL",
    [id, organizationId]
  );
  if (!found.rows.length) throw new AgendaError("That class isn't part of this school.", 404);
  const member = await require("./workspace").isOrgMember(db, req);
  const scope = {
    organizationId, classId: id, className: found.rows[0].class_name, role, userId: userIdOf(req), member,
    manager: require("./sessionRole").isManagerSession(req.session),
    whole: true, subjectIds: null, limited: false,
  };
  const teacher = await classScope.teacherScope(db, req);
  if (teacher) {
    if (!teacher.classes.has(id)) throw new AgendaError("You can only open the classes you teach.", 403);
    scope.whole = teacher.mainClasses.has(id);
    scope.ownClasses = teacher.classes;
    scope.wholeClasses = teacher.mainClasses;
    if (!scope.whole) {
      const mine = await db.query(
        "SELECT subject_id FROM subjects WHERE class_id = $1 AND organization_id = $2 AND subject_id = ANY($3::int[])",
        [id, organizationId, [...teacher.subjects]]
      );
      // Someone in the class with no subject of their own there sees every lesson (the main
      // calendar's rule) and no subject's tests.
      scope.subjectIds = mine.rows.map((row) => Number(row.subject_id));
    }
    return scope;
  }
  const reach = await classScope.supervisorReach(db, req);
  if (reach) {
    if (!reach.has(id)) throw new AgendaError("You don't have access to this class.", 403);
    scope.ownClasses = reach;
    scope.wholeClasses = reach;
  }
  return scope;
}

// ---- pieces of a feed ------------------------------------------------------------------------------
const item = (fields) => ({ allDay: true, startTime: "", endTime: "", note: "", subtitle: "", subject: "", tone: "teal", date: "", endDate: "", editable: false, ...fields });
// Each item says which subject it belongs to (by name), for the agenda's subject filter.
const withSubjects = (items, subjects) => {
  items.forEach((i) => {
    if (i.subject || !i.subjectIds || !i.subjectIds.length) return;
    const found = subjects.find((s) => s.id === Number(i.subjectIds[0]));
    if (found) i.subject = found.name;
  });
  return items;
};

async function subjectNames(db, organizationId, classId) {
  const { rows } = await db.query(
    "SELECT subject_id, subject_name FROM subjects WHERE organization_id = $1 AND class_id = $2 AND obsolete_at IS NULL ORDER BY LOWER(subject_name)",
    [organizationId, classId]
  );
  return rows.map((r) => ({ id: Number(r.subject_id), name: r.subject_name }));
}

const subtitleFor = (ids, subjects, className) => {
  const names = (ids || []).map((id) => (subjects.find((s) => s.id === Number(id)) || {}).name).filter(Boolean);
  return names.length ? names.join(", ") : className;
};

function agendaItem(row, { subjects, className, canEdit, done, progress, canTick, dueOn = false }) {
  const ids = (row.subject_ids || []).map(Number);
  const todo = row.kind === "todo";
  return item({
    // A to-do is due on its day (and at its time, when the teacher gave one); a note has no deadline.
    ...(dueOn && todo ? { due: deadlines.onDay(dateKey(row.day), row.due_time) } : {}),
    id: `agenda-${row.id}`, recordId: Number(row.id), layer: "agenda", kind: row.kind === "todo" ? "todo" : "note",
    title: row.title, note: row.note || "", date: dateKey(row.day), endDate: dateKey(row.day),
    subtitle: subtitleFor(ids, subjects, className), tone: ids.length ? toneOf(ids[0]) : "teal",
    tickKey: row.kind === "todo" ? `item:${Number(row.id)}` : undefined,
    subjectIds: ids, editable: Boolean(canEdit(row)), done: row.kind === "todo" ? Boolean(done && done.has(Number(row.id))) : undefined,
    progress: progress ? progress.get(Number(row.id)) : undefined, canTick: Boolean(canTick) && row.kind === "todo",
    createdBy: row.created_by_name || "",
  });
}

async function agendaRows(db, { organizationId, classId, start, end, subjectIds = null, student = null }) {
  const params = [organizationId, classId, start, end];
  let filter = "";
  if (Array.isArray(subjectIds)) {
    // A teacher of some subjects: the class's whole-class items and their own subjects'.
    params.push(subjectIds);
    filter = `AND (cardinality(i.subject_ids) = 0 OR i.subject_ids && $${params.length}::int[])`;
  }
  if (student) {
    // A student or parent: the items for everyone in the class and those for subjects the student takes.
    params.push(student.id, student.termId || 0);
    const takes = require("./studentSubjects").takesSql(`$${params.length - 1}::int`, "ag_s.ag_sid", `$${params.length}`);
    filter += ` AND (cardinality(i.subject_ids) = 0 OR EXISTS (SELECT 1 FROM unnest(i.subject_ids) AS ag_s(ag_sid) WHERE ${takes}))`;
  }
  const { rows } = await db.query(
    `SELECT i.id, i.title, i.note, i.kind, i.subject_ids, i.created_by, i.created_by_name, to_char(i.item_date, 'YYYY-MM-DD') AS day,
            to_jsonb(i)->>'due_time' AS due_time
       FROM class_agenda_items i
      WHERE i.organization_id = $1 AND i.class_id = $2 AND i.item_date >= $3::date AND i.item_date < $4::date ${filter}
      ORDER BY i.item_date, i.id
      LIMIT 500`,
    params
  );
  return rows;
}

async function schoolEvents(db, { organizationId, start, end, audience }) {
  const visible = audience === "staff" ? "COALESCE(visibility, 'org') <> 'public'" : "visibility IN ('public', 'both')";
  const { rows } = await db.query(
    `SELECT id, name, to_char(event_date, 'YYYY-MM-DD') AS day, to_char(COALESCE(end_date, event_date), 'YYYY-MM-DD') AS end_day,
            start_time, end_time, all_day, location, details
       FROM school_events
      WHERE organization_id = $1 AND event_date IS NOT NULL AND ${visible}
        AND event_date < $3::date AND COALESCE(end_date, event_date) >= $2::date
      ORDER BY event_date, start_time NULLS FIRST
      LIMIT 300`,
    [organizationId, start, end]
  );
  return rows.map((row) => {
    const timed = !row.all_day && row.start_time;
    return item({
      id: `event-${row.id}`, recordId: Number(row.id), layer: "event", kind: "event", title: row.name, subtitle: "", tone: "teal",
      note: row.details || "", location: row.location || "", date: row.day, endDate: row.end_day,
      allDay: !timed, startTime: timed ? hhmm(row.start_time) : "", endTime: timed ? hhmm(row.end_time) : "",
    });
  });
}

async function activityItems(db, { organizationId, classId, start, end, studentId = null, staff = false }) {
  const list = await listActivities(db, organizationId, { classIds: [classId], studentIds: studentId ? [studentId] : null, from: start, to: end });
  return list.map((a) => item({
    id: `activity-${a.id}`, recordId: a.id, layer: "event", kind: "activity", title: a.studentName ? `${a.title} (${a.studentName})` : a.title,
    subtitle: a.studentName ? "For this student" : (a.classId === null && !a.studentId ? "Whole school" : ""), tone: "green",
    note: a.details || "", location: a.location || "", date: a.date, endDate: a.endDate || a.date,
    allDay: !a.startTime, startTime: a.startTime || "", endTime: a.endTime || "", openable: staff,
  }));
}

// A test or assessment is on the agenda on the day it closes. Families get online tests only (an approved
// question set): the closing time of a gradebook-only assessment is the teacher's own entry window.
async function assessmentItems(db, { organizationId, classId, start, end, subjectIds = null, student = null, subjects, dueOn = false }) {
  if (Array.isArray(subjectIds) && !subjectIds.length) return [];
  const params = [organizationId, classId, start, end, Array.isArray(subjectIds) ? subjectIds : null];
  let family = "";
  if (student) {
    params.push(student.id, student.termId || 0);
    family = `AND EXISTS (SELECT 1 FROM assessment_question_sets qs
                           WHERE qs.organization_id = a.organization_id AND qs.assessment_id = a.assessment_id
                             AND LOWER(COALESCE(qs.review_status, 'pending')) = 'approved' AND COALESCE(qs.is_active, TRUE) AND qs.retake_student_id IS NULL)
              AND (a.subject_id IS NULL OR ${require("./studentSubjects").takesSql(`$${params.length - 1}::int`, "a.subject_id", `COALESCE(a.term_id, $${params.length})`)})`;
  }
  const { rows } = await db.query(
    `SELECT a.assessment_id, a.title, a.category, a.subject_id, a.edit_window_end
       FROM assessments a
      WHERE a.organization_id = $1 AND a.class_id = $2
        AND a.obsolete_at IS NULL AND COALESCE(a.is_active, TRUE) = TRUE
        AND a.edit_window_end IS NOT NULL
        AND a.edit_window_end >= $3::date - 1 AND a.edit_window_end < $4::date + 1
        AND ($5::int[] IS NULL OR a.subject_id = ANY($5::int[])) ${family}
      ORDER BY a.edit_window_end
      LIMIT 300`,
    params
  );
  return rows.map((row) => {
    const closes = new Date(row.edit_window_end);
    const subject = subjects.find((s) => s.id === Number(row.subject_id));
    return item({
      id: `assessment-${row.assessment_id}`, recordId: Number(row.assessment_id), layer: "assessment", kind: "assessment",
      title: row.title, subtitle: [subject && subject.name, row.category].filter(Boolean).join(" · ") || "Test", tone: toneOf(row.subject_id) === "teal" ? "violet" : toneOf(row.subject_id),
      date: closes.toISOString().slice(0, 10), endDate: closes.toISOString().slice(0, 10), allDay: false, closes: closes.toISOString(), openable: true,
      ...(dueOn ? { due: deadlines.atInstant(closes) } : {}),
      subjectIds: row.subject_id ? [Number(row.subject_id)] : [],
    });
  });
}

async function lessonItemsFor(db, { organizationId, classId, start, end, subjectIds }) {
  const lessons = await classLessonItems(db, {
    organizationId, classIds: [classId], start, end,
    subjectIds: Array.isArray(subjectIds) && subjectIds.length ? subjectIds : null,
  });
  return lessons.map((row) => item({
    id: `lesson-${row.entryId}-${row.date}`, recordId: row.entryId, layer: "lesson", kind: "lesson", title: row.title,
    subtitle: "", tone: row.subjectId ? toneOf(row.subjectId) : "amber", date: row.date, endDate: row.date,
    allDay: false, startTime: row.startTime, endTime: row.endTime, subjectIds: row.subjectId ? [row.subjectId] : [],
  }));
}

// Days off (the attendance calendar's closed days: school closures and public holidays) and the day each
// term begins and ends. Neighbouring days with one name are one entry.
async function dayOffItems(db, { organizationId, start, end }) {
  const { rows: terms } = await db.query(
    `SELECT term_id, term_name, to_char(start_date, 'YYYY-MM-DD') AS start_day, to_char(end_date, 'YYYY-MM-DD') AS end_day
       FROM terms
      WHERE organization_id = $1 AND start_date IS NOT NULL AND end_date IS NOT NULL
        AND start_date < $3::date AND end_date >= $2::date
      ORDER BY start_date
      LIMIT 6`,
    [organizationId, start, end]
  );
  const items = [];
  const lastDay = addDays(end, -1);
  await Promise.all(terms.map(async (term) => {
    const from = term.start_day > start ? term.start_day : start;
    const to = term.end_day < lastDay ? term.end_day : lastDay;
    if (from <= to) {
      const closed = await closedDays(db, organizationId, term.term_id, from, to).catch(() => new Map());
      let run = null;
      const flush = () => {
        if (!run) return;
        items.push(item({
          id: `dayoff-${term.term_id}-${run.first}`, layer: "dayoff", kind: "dayoff", title: run.label,
          subtitle: "No classes", tone: "slate", date: run.first, endDate: run.last,
        }));
        run = null;
      };
      [...closed.keys()].sort().forEach((day) => {
        const label = closed.get(day) || "School closed";
        if (run && run.label === label && addDays(run.last, 1) === day) run.last = day;
        else { flush(); run = { first: day, last: day, label }; }
      });
      flush();
    }
    [[term.start_day, "begins"], [term.end_day, "ends"]].forEach(([day, verb]) => {
      if (day < start || day > lastDay) return;
      items.push(item({ id: `term-${term.term_id}-${verb}`, layer: "dayoff", kind: "term", title: `${term.term_name} ${verb}`, subtitle: "Term date", tone: "slate", date: day, endDate: day }));
    });
  }));
  return items;
}

// The class's students' birthdays, for those the Birthdays page shows them to. Names, never ages.
async function birthdayItemsFor(db, { organizationId, classId, userId, role, start, end }) {
  if (!isElevated(role)) {
    if (!userId) return [];
    const mine = await db.query("SELECT 1 FROM user_classes WHERE user_id = $1 AND class_id = $2 LIMIT 1", [userId, classId]);
    if (!mine.rows.length) return [];
  }
  const { rows } = await db.query(
    `SELECT student_id AS id, first_name, last_name, to_char(date_of_birth, 'YYYY-MM-DD') AS dob
       FROM students
      WHERE organization_id = $1 AND class_id = $2 AND date_of_birth IS NOT NULL AND COALESCE(graduated, FALSE) = FALSE`,
    [organizationId, classId]
  );
  const items = [];
  const firstYear = Number(start.slice(0, 4));
  const lastYear = Number(end.slice(0, 4));
  rows.forEach((p) => {
    const [, bm, bd] = p.dob.split("-").map(Number);
    if (!bm || !bd) return;
    for (let y = firstYear; y <= lastYear; y++) {
      const day = dayIn(y, bm, bd);
      if (day < start || day >= end) continue;
      const name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || "A student";
      items.push(item({ id: `birthday-${p.id}-${y}`, layer: "birthday", kind: "birthday", title: name, subtitle: "Birthday", tone: "rose", date: day, endDate: day }));
    }
  });
  return items;
}

// The viewer's own tasks (to-dos with a due day), ticked off with the tasks routes.
async function taskItems(db, { organizationId, userId, start, end, dueOn = false }) {
  if (!userId) return [];
  const { rows } = await db.query(
    `SELECT t.task_id, t.title, t.details, to_char(t.due_date, 'YYYY-MM-DD') AS day, t.due_time, t.priority,
            me.status AS my_status,
            (SELECT COUNT(*)::int FROM org_task_assignees x WHERE x.task_id = t.task_id) AS assignees,
            (SELECT COUNT(*)::int FROM org_task_assignees x WHERE x.task_id = t.task_id AND x.status = 'done') AS done
       FROM org_tasks t
       LEFT JOIN org_task_assignees me ON me.task_id = t.task_id AND me.user_id = $4
      WHERE t.organization_id = $1 AND t.due_date >= $2::date AND t.due_date < $3::date
        AND (t.created_by = $4 OR me.user_id IS NOT NULL)
      ORDER BY t.due_date, t.due_time NULLS FIRST
      LIMIT 200`,
    [organizationId, start, end, userId]
  ).catch((error) => { if (error.code === "42P01" || error.code === "42703") return { rows: [] }; throw error; });
  return rows.map((t) => item({
    id: `task-${t.task_id}`, recordId: Number(t.task_id), layer: "task", kind: "task", title: t.title, note: t.details || "",
    subtitle: "My task", tone: t.priority === "high" ? "rose" : "blue", date: t.day, endDate: t.day,
    allDay: !t.due_time, startTime: hhmm(t.due_time), done: t.assignees > 0 ? t.done === t.assignees : t.my_status === "done", canTick: true,
    ...(dueOn ? { due: deadlines.onDay(t.day, hhmm(t.due_time)) } : {}),
  }));
}

// ---- staff feed ---------------------------------------------------------------------------------------
function canEditFor(scope) {
  return (row) => scope.manager || (scope.userId > 0 && Number(row.created_by) === scope.userId);
}

async function doneBy(db, { organizationId, itemIds, userId }) {
  const mine = new Set();
  const progress = new Map();
  if (!itemIds.length) return { mine, progress };
  const [own, counts] = await Promise.all([
    userId ? db.query("SELECT item_id FROM class_agenda_done WHERE organization_id = $1 AND item_id = ANY($2::int[]) AND user_id = $3", [organizationId, itemIds, userId]) : { rows: [] },
    db.query("SELECT item_id, COUNT(*)::int AS n FROM class_agenda_done WHERE organization_id = $1 AND item_id = ANY($2::int[]) AND student_id IS NOT NULL GROUP BY item_id", [organizationId, itemIds]),
  ]);
  own.rows.forEach((r) => mine.add(Number(r.item_id)));
  counts.rows.forEach((r) => progress.set(Number(r.item_id), Number(r.n)));
  return { mine, progress };
}

// start inclusive, end exclusive (YYYY-MM-DD). Never longer than MAX_RANGE_DAYS.
async function feed(db, scope, { start, end, fresh = false }) {
  const from = dayOf(start);
  const to = dayOf(end);
  if (!from || !to || to <= from) throw new AgendaError("Choose a range of days.", 400);
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw new AgendaError("That range is too long.", 400);
  const key = [scope.organizationId, scope.classId, scope.userId, scope.role, scope.member ? 1 : 0, scope.manager ? 1 : 0, scope.whole ? "w" : (scope.subjectIds || []).join(","), from, to].join("|");
  const hit = fresh ? null : cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items;
  const common = { organizationId: scope.organizationId, classId: scope.classId, start: from, end: to };
  const subjectIds = scope.whole ? null : scope.subjectIds;
  const guard = (name, work) => work.catch((error) => {
    console.error(`[ClassAgenda] ${name} failed:`, error.message);
    return [];
  });
  const dueOn = deadlines.featureOn(scope.organizationId);
  const subjects = await subjectNames(db, scope.organizationId, scope.classId);
  const classNames = new Map([[scope.classId, scope.className]]);
  const openIn = (classId, tab) => `/common/classDashboard/${Number(classId)}/${tab}`;
  const agenda = (async () => {
    if (!(await ready(db))) return [];
    const rows = await agendaRows(db, { ...common, subjectIds });
    const ticks = await doneBy(db, { organizationId: scope.organizationId, itemIds: rows.filter((r) => r.kind === "todo").map((r) => Number(r.id)), userId: scope.member ? scope.userId : 0 });
    const studentsShare = await studentsSeeAgenda(db, scope.organizationId, scope.classId);
    return rows.map((row) => agendaItem(row, {
      subjects, className: scope.className, canEdit: canEditFor(scope), done: ticks.mine,
      progress: studentsShare && row.kind === "todo" ? new Map([[Number(row.id), { done: ticks.progress.get(Number(row.id)) || 0 }]]) : null,
      canTick: scope.member, dueOn,
    }));
  })();
  const lists = await Promise.all([
    guard("agenda", agenda),
    guard("events", schoolEvents(db, { ...common, audience: "staff" })),
    guard("activities", activityItems(db, { ...common, staff: true })),
    guard("assessments", assessmentItems(db, { ...common, subjectIds, subjects, dueOn })),
    guard("lessons", lessonItemsFor(db, { ...common, subjectIds, subjects, className: scope.className })),
    guard("days off", dayOffItems(db, common)),
    guard("birthdays", birthdayItemsFor(db, { ...common, userId: scope.userId, role: scope.role })),
    guard("tasks", taskItems(db, { organizationId: scope.organizationId, userId: scope.member ? scope.userId : 0, start: from, end: to, dueOn })),
    // Posted lesson plans (feature lesson_notes, utils/lessonNotes.js): plain items that open the note.
    guard("lesson plans", require("./lessonNotes").agendaItems(db, scope, { start: from, end: to })),
    // Deadlines of other kinds (feature due_markers): the class's forms families still fill in, and graded discussions closing.
    dueOn ? guard("deadline forms", deadlines.staffFormItems(db, { organizationId: scope.organizationId, classIds: [scope.classId], from, to, classNames, openIn })) : [],
    dueOn ? guard("deadline discussions", deadlines.staffDiscussionItems(db, { organizationId: scope.organizationId, classIds: [scope.classId], from, to, classNames, openIn, subjectsOf: () => (scope.whole ? null : scope.subjectIds || []) })) : [],
  ]);
  const items = withSubjects(lists.flat(), subjects);
  // A lesson plan's homework is due on its day.
  if (dueOn) items.forEach((i) => { if (i.layer === "homework" && !i.due) i.due = deadlines.onDay(i.date); });
  // The homework to-dos of lesson plans: how many students ticked each (one statement), shown when students can see the agenda.
  const homework = items.filter((i) => i.layer === "homework");
  if (homework.length && (await studentsSeeAgenda(db, scope.organizationId, scope.classId))) {
    const counts = await db.query(
      "SELECT note_id, to_char(note_day, 'YYYY-MM-DD') AS day, COUNT(*)::int AS n FROM class_agenda_done WHERE organization_id = $1 AND note_id = ANY($2::int[]) AND student_id IS NOT NULL GROUP BY note_id, note_day",
      [scope.organizationId, [...new Set(homework.map((i) => i.recordId))]]
    ).then((r) => r.rows).catch(() => []);
    const byKey = new Map(counts.map((r) => [`${r.note_id}:${r.day}`, r.n]));
    homework.forEach((i) => { i.progress = { done: byKey.get(`${i.recordId}:${i.noteDay}`) || 0 }; });
  }
  // How many of the class's students there are, for "x of y done" on to-dos.
  if (items.some((i) => i.progress)) {
    const total = (await db.query("SELECT COUNT(*)::int AS n FROM students WHERE organization_id = $1 AND class_id = $2 AND COALESCE(graduated, FALSE) = FALSE", [scope.organizationId, scope.classId])).rows[0].n;
    items.forEach((i) => { if (i.progress) i.progress.total = total; });
  }
  cache.set(key, { at: Date.now(), items });
  return items;
}

async function studentsSeeAgenda(db, organizationId, classId) {
  const settings = await classSettings.settingsFor(db, organizationId, classId).catch(() => null);
  return !settings || (settings.students || {}).agenda !== false;
}

// What the Add pop-up and the lists need: the class's subjects, and the classes this person may also add to.
async function metaFor(db, scope) {
  const subjects = await subjectNames(db, scope.organizationId, scope.classId);
  const mine = scope.whole ? subjects : subjects.filter((s) => (scope.subjectIds || []).includes(s.id));
  let alsoClasses = [];
  if (scope.whole) {
    const params = [scope.organizationId, scope.classId];
    let limit = "";
    if (!scope.manager && scope.wholeClasses) { params.push([...scope.wholeClasses]); limit = "AND class_id = ANY($3::int[])"; }
    else if (!scope.manager && scope.ownClasses) { params.push([...scope.ownClasses]); limit = "AND class_id = ANY($3::int[])"; }
    const { rows } = await db.query(
      `SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND class_id <> $2 AND obsolete_at IS NULL ${limit} ORDER BY LOWER(class_name) LIMIT 100`,
      params
    );
    alsoClasses = rows.map((r) => ({ id: Number(r.class_id), name: r.class_name }));
    // A class they hold only through a subject is left out (they can't write for the whole class there).
    if (!scope.manager && scope.wholeClasses) alsoClasses = alsoClasses.filter((c) => scope.wholeClasses.has(c.id));
  }
  return {
    classId: scope.classId, className: scope.className, userId: scope.userId, whole: scope.whole,
    subjects: mine, alsoClasses, ready: await ready(db), canAdd: scope.member || scope.manager,
    studentsShare: await studentsSeeAgenda(db, scope.organizationId, scope.classId),
    // The Lesson plans button in the Agenda's header (feature lesson_notes).
    lessonNotes: await require("./lessonNotes").ready(db).then(async (ok) => ok && require("./lessonNotes").featureOn(scope.organizationId) && await classSettings.menuItemOn(db, scope.organizationId, scope.classId, "lessonPlans")).catch(() => false),
    // Deadlines (feature due_markers): the Add pop-up asks for an optional Due time once the column is there.
    dueMarkers: deadlines.featureOn(scope.organizationId),
    dueTime: deadlines.featureOn(scope.organizationId) && (await dueTimeThere(db)),
  };
}

// ---- writing: agenda items ----------------------------------------------------------------------------
const text = (value, max) => String(value === null || value === undefined ? "" : value).replace(/\r\n/g, "\n").trim().slice(0, max);

async function currentTermId(db, organizationId) {
  const { rows } = await db.query(
    "SELECT t.term_id FROM terms t JOIN school_years sy ON sy.id = t.school_year_id WHERE t.organization_id = $1 AND t.current = TRUE AND sy.current = TRUE LIMIT 1",
    [organizationId]
  );
  return rows[0] ? Number(rows[0].term_id) : null;
}

// Create or change one item (and, on create, copies to other classes the person leads).
async function save(db, scope, req, body = {}) {
  if (!(await ready(db))) throw new AgendaError("The agenda isn't set up on this database yet.", 503);
  if (!scope.member && !scope.manager) throw new AgendaError("Adding to the agenda is for members of this school.", 403);
  const title = text(body.title, 200);
  const date = dayOf(body.date);
  const note = text(body.note, 2000);
  const kind = body.kind === "todo" ? "todo" : "note";
  // The optional "Due time" belongs to a to-do (feature due_markers), and is kept only once the column exists.
  const dueTime = kind === "todo" && deadlines.featureOn(scope.organizationId) ? deadlines.cleanTime(body.dueTime) : "";
  const withDueTime = (body.dueTime !== undefined || dueTime) && deadlines.featureOn(scope.organizationId) && (await dueTimeThere(db));
  if (body.dueTime && !dueTime && kind === "todo" && deadlines.featureOn(scope.organizationId)) throw new AgendaError("Pick a time of day, or leave it empty.");
  if (!title) throw new AgendaError("Give the item a title.");
  if (!date) throw new AgendaError("Pick a day.");
  // Subjects: the ones named must be this class's; someone who teaches only some subjects writes only for those.
  const named = [...new Set([].concat(body.subjectIds || []).map(idOf).filter(Boolean))];
  let subjectIds = [];
  if (named.length) {
    const found = await db.query("SELECT subject_id FROM subjects WHERE organization_id = $1 AND class_id = $2 AND subject_id = ANY($3::int[])", [scope.organizationId, scope.classId, named]);
    subjectIds = found.rows.map((r) => Number(r.subject_id));
    if (subjectIds.length !== named.length) throw new AgendaError("One of those subjects isn't part of this class.");
  }
  if (!scope.whole) {
    if (!subjectIds.length || subjectIds.some((id) => !(scope.subjectIds || []).includes(id))) throw new AgendaError("You write items for the subjects you teach in this class.", 403);
  }
  const id = idOf(body.id);
  const termId = await currentTermId(db, scope.organizationId);
  const actor = [req.session.firstName || req.session.user?.first_name, req.session.lastName || req.session.user?.last_name].filter(Boolean).join(" ").trim() || scope.className;
  if (id) {
    const { rows } = await db.query("SELECT created_by FROM class_agenda_items WHERE id = $1 AND organization_id = $2 AND class_id = $3", [id, scope.organizationId, scope.classId]);
    if (!rows.length) throw new AgendaError("That item no longer exists.", 404);
    if (!canEditFor(scope)(rows[0])) throw new AgendaError("You can change the items you wrote.", 403);
    await db.query(
      `UPDATE class_agenda_items SET title = $4, note = $5, kind = $6, item_date = $7, subject_ids = $8::int[], term_id = COALESCE($9, term_id), updated_at = NOW()
        WHERE id = $1 AND organization_id = $2 AND class_id = $3`,
      [id, scope.organizationId, scope.classId, title, note || null, kind, date, subjectIds, termId]
    );
    if (withDueTime || (kind !== "todo" && (await dueTimeThere(db)))) {
      await db.query("UPDATE class_agenda_items SET due_time = $4::time WHERE id = $1 AND organization_id = $2 AND class_id = $3", [id, scope.organizationId, scope.classId, dueTime || null]);
    }
    return { id, copies: 0 };
  }
  // Copies: only to classes this person may write whole-class items for, and only for a whole-class item.
  let classIds = [scope.classId];
  if (!subjectIds.length) {
    const also = [...new Set([].concat(body.alsoClassIds || []).map(idOf).filter(Boolean))].filter((c) => c !== scope.classId);
    if (also.length) {
      const meta = await metaFor(db, scope);
      const allowed = new Set(meta.alsoClasses.map((c) => c.id));
      if (also.some((c) => !allowed.has(c))) throw new AgendaError("You can add to the classes you lead.", 403);
      classIds = classIds.concat(also);
    }
  }
  const made = await db.query(
    `INSERT INTO class_agenda_items (organization_id, class_id, term_id, item_date, title, note, kind, subject_ids, created_by, created_by_name)
     SELECT $1, c, $3, $4::date, $5, $6, $7, $8::int[], $9, $10 FROM unnest($2::int[]) AS c
     RETURNING id`,
    [scope.organizationId, classIds, termId, date, title, note || null, kind, subjectIds, scope.userId || null, actor]
  );
  if (dueTime && (await dueTimeThere(db))) {
    await db.query("UPDATE class_agenda_items SET due_time = $2::time WHERE id = ANY($1::int[]) AND organization_id = $3", [made.rows.map((r) => Number(r.id)), dueTime, scope.organizationId]);
  }
  forget(scope.organizationId);
  return { id: Number(made.rows[0].id), copies: made.rows.length - 1 };
}

async function remove(db, scope, itemId) {
  if (!(await ready(db))) throw new AgendaError("The agenda isn't set up on this database yet.", 503);
  const id = idOf(itemId);
  if (!id) throw new AgendaError("That item no longer exists.", 404);
  const { rows } = await db.query("SELECT created_by FROM class_agenda_items WHERE id = $1 AND organization_id = $2 AND class_id = $3", [id, scope.organizationId, scope.classId]);
  if (!rows.length) throw new AgendaError("That item no longer exists.", 404);
  if (!canEditFor(scope)(rows[0])) throw new AgendaError("You can remove the items you wrote.", 403);
  await db.query("DELETE FROM class_agenda_items WHERE id = $1 AND organization_id = $2", [id, scope.organizationId]);
  forget(scope.organizationId);
}

// A member of staff ticks a to-do off for themselves.
async function tickForStaff(db, scope, itemId, done) {
  if (!(await ready(db))) throw new AgendaError("The agenda isn't set up on this database yet.", 503);
  const id = idOf(itemId);
  if (!id || !scope.member || !scope.userId) throw new AgendaError("Not available.", 403);
  const { rows } = await db.query("SELECT kind, subject_ids FROM class_agenda_items WHERE id = $1 AND organization_id = $2 AND class_id = $3", [id, scope.organizationId, scope.classId]);
  if (!rows.length || rows[0].kind !== "todo") throw new AgendaError("That item can't be ticked.", 404);
  if (!scope.whole && (rows[0].subject_ids || []).length && !(rows[0].subject_ids || []).some((s) => (scope.subjectIds || []).includes(Number(s)))) throw new AgendaError("Not available.", 403);
  if (done) {
    await db.query("INSERT INTO class_agenda_done (organization_id, item_id, user_id) VALUES ($1, $2, $3) ON CONFLICT (item_id, user_id) WHERE user_id IS NOT NULL DO NOTHING", [scope.organizationId, id, scope.userId]);
  } else {
    await db.query("DELETE FROM class_agenda_done WHERE organization_id = $1 AND item_id = $2 AND user_id = $3", [scope.organizationId, id, scope.userId]);
  }
  forget(scope.organizationId);
}

function forget(organizationId) {
  const prefix = `${organizationId}|`;
  for (const key of [...cache.keys()]) if (String(key).startsWith(prefix)) cache.delete(key);
}

// ---- families ----------------------------------------------------------------------------------------------
// audience: "parents" or "students". student: { id, classId, termId }. viewer: { kind: "student" | "guardian", id }, who is
// looking (a tick can be undone only by whoever made it). What is shown, source by source:
//   agenda items, events, activities, the class timetable and days off: while the class shares its Agenda with this audience;
//   lesson plans and their homework to-dos: only when the note's own yes for this audience, Class settings > Share with > Lesson
//     notes and the note's "visible from" day all allow it (utils/lessonNotes.js familyItems);
//   assessments: exactly the open work the family's calendar already lists (the controllers' openWorkFor / getOpenAssessments),
//     only when `withWork` says the person's school has the Testing Room.
// `only` limits the work to some layers (the family calendar has its own events, activities, lessons and work).
const TICKERS = { students: "student", parents: "guardian" };
async function workItems(db, { organizationId, student, audience, from, to, dueOn = false }) {
  const within = (date) => date >= from && date < to;
  const rows = [];
  if (audience === "parents") {
    const work = await require("../controllers/parentHubController").openWorkFor(db, organizationId, { id: student.id, classId: student.classId, termId: student.termId });
    work.filter((w) => w.due).forEach((w) => rows.push({
      id: Number(w.setId), title: w.title, subject: w.subject, category: w.category, date: new Date(w.due).toISOString().slice(0, 10), at: w.due,
      link: `/guardian/child/work/${Number(w.setId)}?studentId=${student.id}`,
    }));
  } else {
    const open = student.classId && student.termId ? await require("../controllers/studentController").getOpenAssessments(db, organizationId, student.id, student.classId, student.termId) : [];
    open.filter((w) => w.edit_window_end).forEach((w) => rows.push({
      id: Number(w.assessment_id), title: w.title, subject: w.subject_name, category: w.category, date: new Date(w.edit_window_end).toISOString().slice(0, 10), at: w.edit_window_end,
      link: `/student/testing-room/${Number(w.assessment_id)}`,
    }));
  }
  return rows.filter((r) => within(r.date)).map((r) => item({
    id: `assessment-${r.id}`, recordId: r.id, layer: "assessment", kind: "assessment", title: r.title,
    subtitle: [r.category || "Assessment", r.subject].filter(Boolean).join(" · "), subject: r.subject || "", tone: "violet", date: r.date, endDate: r.date, link: r.link,
    // A test closes at a moment: the viewer's own clock decides the day and the hour it shows (the Agenda and the calendars).
    ...(dueOn ? { closes: new Date(r.at).toISOString(), due: deadlines.atInstant(r.at) } : {}),
  }));
}

async function familyFeed(db, { organizationId, student, audience, start, end, viewer = null, only = null, withWork = false }) {
  const from = dayOf(start);
  const to = dayOf(end);
  if (!from || !to || to <= from) throw new AgendaError("Choose a range of days.", 400);
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw new AgendaError("That range is too long.", 400);
  const empty = { items: [], shared: false, canTick: false };
  if (!featureOn(organizationId) || !student || !student.classId) return empty;
  const settings = await classSettings.settingsFor(db, organizationId, student.classId).catch(() => null);
  const agendaShared = !(settings && (settings[audience] || {}).agenda === false);
  const notesShared = Boolean(settings && settings.lessonPlans === true && (settings[audience] || {}).lessonNotes === true);
  if (!agendaShared && !notesShared) return empty;
  const cls = await db.query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [student.classId, organizationId]);
  if (!cls.rows.length) return empty;
  const className = cls.rows[0].class_name;
  const want = (layer) => !only || only.includes(layer);
  const subjects = await subjectNames(db, organizationId, student.classId);
  const common = { organizationId, classId: student.classId, start: from, end: to };
  const guard = (name, work) => work.catch((error) => { console.error(`[ClassAgenda] ${name} (family) failed:`, error.message); return []; });
  const me = viewer || { kind: TICKERS[audience], id: student.id };
  const dueOn = deadlines.featureOn(organizationId);
  // Lesson plans (and their homework) first: one statement, and the ticks below cover both kinds of to-do.
  const notes = want("lessonnote") || want("homework")
    ? (notesShared ? await guard("lesson plans", require("./lessonNotes").familyItems(db, { organizationId, classId: student.classId, start: from, end: to, student, audience })) : [])
    : [];
  const agendaRowsP = want("agenda") && agendaShared && (await ready(db)) ? agendaRows(db, { ...common, student }) : Promise.resolve([]);
  const rows = await guard("agenda", agendaRowsP);
  const itemIds = rows.filter((r) => r.kind === "todo").map((r) => Number(r.id));
  const noteIds = [...new Set(notes.filter((n) => n.layer === "homework").map((n) => n.recordId))];
  const ticked = new Map(); // "item:12" / "note:7:2027-03-05" -> who ticked it
  if (itemIds.length || noteIds.length) {
    // Read through the row as JSON: works before the who-ticked columns exist.
    const r = await guard("ticks", db.query(
      `SELECT item_id, note_id, to_char(note_day, 'YYYY-MM-DD') AS day, to_jsonb(d)->>'done_by_kind' AS by_kind, (to_jsonb(d)->>'done_by_id')::int AS by_id
         FROM class_agenda_done d
        WHERE organization_id = $1 AND student_id = $2 AND (item_id = ANY($3::int[]) OR note_id = ANY($4::int[]))`,
      [organizationId, student.id, itemIds, noteIds]
    ).then((x) => x.rows));
    r.forEach((x) => ticked.set(x.item_id ? `item:${x.item_id}` : `note:${x.note_id}:${x.day}`, { kind: x.by_kind || "student", id: x.by_id || student.id }));
  }
  const withTick = (it) => {
    if (it.kind !== "todo" || !it.tickKey) return it;
    const by = ticked.get(it.tickKey);
    it.canTick = true;
    it.done = Boolean(by);
    if (by) { it.canUntick = by.kind === me.kind && Number(by.id) === Number(me.id); it.doneBy = by.kind; }
    return it;
  };
  const agendaItems = rows.map((row) => withTick(agendaItem(row, { subjects, className, canEdit: () => false, done: new Set(), progress: null, canTick: true, dueOn })));
  const noteItems = notes.filter((n) => (n.layer === "homework" ? want("homework") : want("lessonnote"))).map(withTick);
  // A lesson plan's homework is due on its day, and opens the plan like the plan's own line does.
  if (dueOn) noteItems.forEach((n) => { if (n.layer === "homework") { n.due = deadlines.onDay(n.date); } });
  const lists = await Promise.all([
    agendaItems,
    noteItems,
    want("events") && agendaShared ? guard("events", schoolEvents(db, { ...common, audience: "family" })) : [],
    want("activities") && agendaShared ? guard("activities", activityItems(db, { ...common, studentId: student.id })) : [],
    want("assessments") && agendaShared && withWork ? guard("assessments", workItems(db, { organizationId, student, audience, from, to, dueOn })) : [],
    want("lessons") && agendaShared ? guard("lessons", lessonItemsFor(db, { ...common, subjects, className })) : [],
    want("dayoff") && agendaShared ? guard("days off", dayOffItems(db, common)) : [],
  ]);
  return { items: withSubjects(lists.flat(), subjects), shared: true, canTick: true, className };
}

// The agenda's items on the parent's and the student's CALENDAR (utils/familyCalendar.js's kind "agenda"): teacher agenda items,
// lesson plan lines and homework to-dos, from the same function as the week pages (familyFeed), one calendar item for each child.
// Tests are already on the calendar as work and are not repeated. people: [{ id, name, classId, termId }].
async function familyCalendarItems(db, { organizationId, people, audience, from, to, viewer }) {
  if (!featureOn(organizationId)) return [];
  const out = [];
  // Forms, graded discussions and (parents) bills with a deadline: one batched read for all the children (feature due_markers).
  const extras = deadlines.featureOn(organizationId)
    ? await deadlines.familyExtras(db, { organizationId, people: (people || []).filter((p) => p && p.classId), audience, from, to, viewer })
    : [];
  const lists = await Promise.all((people || []).filter((p) => p && p.classId).map(async (person) => {
    const result = await familyFeed(db, { organizationId, student: person, audience, start: from, end: to, viewer, only: ["agenda", "lessonnote", "homework"] }).catch((error) => {
      console.error("[ClassAgenda] calendar items failed:", error.message);
      return { items: [] };
    });
    return { person, result };
  }));
  lists.forEach(({ person, result }) => (result.items || []).forEach((it) => {
    // A week or range note is one bar over its days on the calendar, not a line on each day.
    if (it.layer === "lessonnote") {
      const spans = out.find((o) => o.agenda && o.agenda.type === "lessonnote" && o.agenda.noteId === it.recordId && o.studentIds[0] === person.id);
      if (spans) { if (it.date < spans.date) spans.date = it.date; if (it.date > spans.endDate) spans.endDate = it.date; return; }
    }
    out.push({
      id: `${it.layer}-${it.recordId}-${it.date}-${person.id}`, kind: "agenda",
      title: it.title, date: it.date, endDate: it.endDate || it.date, startTime: null, endTime: null, location: "",
      details: it.note || "", studentIds: [person.id],
      ...(it.due ? { due: it.due } : {}),
      agenda: {
        type: it.layer, noteId: it.layer === "lessonnote" ? it.recordId : undefined, subtitle: it.subtitle || "", todo: it.kind === "todo", done: Boolean(it.done), tickKey: it.tickKey || null,
        canTick: it.kind === "todo" && it.canTick === true, canUntick: it.canUntick === true, doneBy: it.doneBy || null,
      },
    });
  }));
  extras.forEach((it) => out.push({
    id: `${it.layer}-${it.recordId}-${it.studentId}`, kind: "agenda", title: it.title, date: it.date, endDate: it.endDate || it.date, startTime: null, endTime: null, location: "",
    details: "", studentIds: [it.studentId], due: it.due, link: it.link,
    agenda: { type: it.layer, subtitle: it.subtitle || "", todo: false, done: false, tickKey: null, canTick: false, canUntick: false, doneBy: null },
  }));
  return out;
}

// Parse a tick key: "item:12" (a teacher's agenda item) or "note:7:2027-03-05" (a lesson plan's homework on its day).
function parseTickKey(key) {
  const text = String(key || "");
  let m = /^item:(\d{1,9})$/.exec(text);
  if (m) return { type: "item", id: Number(m[1]) };
  m = /^note:(\d{1,9}):(\d{4}-\d{2}-\d{2})$/.exec(text);
  if (m && dayOf(m[2])) return { type: "note", id: Number(m[1]), day: m[2] };
  return null;
}

// Ticking a to-do for a child: the child's own tick, or a parent's for their child (the route has checked the parent is linked).
// The class's Share with decides for that audience; an item must be this child's class's, for a subject they take; a lesson
// note's homework must be one the child's family can see (the note's yes for the audience, Share with > Lesson plans, visible from).
async function tickForChild(db, { organizationId, studentId, itemId, key = null, done, by }) {
  if (!(await ready(db))) throw new AgendaError("The agenda isn't set up on this database yet.", 503);
  const target = parseTickKey(key || `item:${idOf(itemId)}`);
  if (!target) throw new AgendaError("That item no longer exists.", 404);
  const kind = by && by.kind === "guardian" ? "guardian" : "student";
  const audience = kind === "guardian" ? "parents" : "students";
  const me = (await db.query("SELECT class_id FROM students WHERE student_id = $1 AND organization_id = $2", [studentId, organizationId])).rows[0];
  if (!me || !me.class_id) throw new AgendaError("Not available.", 403);
  const settings = await classSettings.settingsFor(db, organizationId, me.class_id).catch(() => null);
  const term = await currentTermId(db, organizationId);
  if (target.type === "item") {
    if (settings && (settings[audience] || {}).agenda === false) throw new AgendaError("Your school isn't sharing the agenda.", 403);
    const takes = require("./studentSubjects").takesSql("$3::int", "ag_s.ag_sid", "$4");
    const { rows } = await db.query(
      `SELECT 1 FROM class_agenda_items i
        WHERE i.id = $1 AND i.organization_id = $2 AND i.class_id = $5 AND i.kind = 'todo'
          AND (cardinality(i.subject_ids) = 0 OR EXISTS (SELECT 1 FROM unnest(i.subject_ids) AS ag_s(ag_sid) WHERE ${takes}))`,
      [target.id, organizationId, studentId, term || 0, me.class_id]
    );
    if (!rows.length) throw new AgendaError("That item isn't on this agenda.", 404);
  } else {
    if (!settings || settings.lessonPlans !== true || (settings[audience] || {}).lessonNotes !== true) throw new AgendaError("That isn't shared with you.", 403);
    const notes = require("./lessonNotes");
    const found = await notes.familyItems(db, { organizationId, classId: me.class_id, start: addDays(target.day, 0), end: addDays(target.day, 1), student: { id: studentId, termId: term }, audience });
    if (!found.some((i) => i.tickKey === `note:${target.id}:${target.day}`)) throw new AgendaError("That item isn't on this agenda.", 404);
  }
  const byId = kind === "guardian" ? Number(by.id) : Number(studentId);
  const where = target.type === "item" ? "item_id = $2" : "note_id = $2 AND note_day = $4::date";
  const args = target.type === "item" ? [organizationId, target.id, studentId] : [organizationId, target.id, studentId, target.day];
  if (done) {
    const cols = target.type === "item" ? "item_id" : "note_id, note_day";
    const conflict = target.type === "item" ? "(item_id, student_id) WHERE student_id IS NOT NULL" : "(note_id, note_day, student_id) WHERE note_id IS NOT NULL AND student_id IS NOT NULL";
    await insertTick(db, { organizationId, target, studentId, kind, byId, cols, conflict });
  } else {
    // Only whoever ticked it undoes it (an older tick with no marker is the student's own).
    const existing = (await db.query(
      `SELECT to_jsonb(d)->>'done_by_kind' AS by_kind, (to_jsonb(d)->>'done_by_id')::int AS by_id FROM class_agenda_done d WHERE organization_id = $1 AND ${where} AND student_id = $3`,
      args
    )).rows[0];
    if (existing) {
      const was = { kind: existing.by_kind || "student", id: existing.by_id || Number(studentId) };
      if (was.kind !== kind || Number(was.id) !== byId) throw new AgendaError("Only the person who ticked this off can undo it.", 403);
      await db.query(`DELETE FROM class_agenda_done WHERE organization_id = $1 AND ${where} AND student_id = $3`, args);
    }
  }
  forget(organizationId);
}
async function insertTick(db, { organizationId, target, studentId, kind, byId, cols, conflict }) {
  const isItem = target.type === "item";
  const targetArgs = isItem ? [target.id] : [target.id, target.day];
  const run = (withBy) => {
    const params = [organizationId, studentId, ...targetArgs, ...(withBy ? [kind, byId] : [])];
    const n = (i) => `$${i}`;
    const targetVals = isItem ? n(3) : `${n(3)}, ${n(4)}::date`;
    const by = withBy ? `, ${n(targetArgs.length + 3)}, ${n(targetArgs.length + 4)}` : "";
    return db.query(
      `INSERT INTO class_agenda_done (organization_id, student_id, ${cols}${withBy ? ", done_by_kind, done_by_id" : ""}) VALUES ($1, $2, ${targetVals}${by}) ON CONFLICT ${conflict} DO NOTHING`,
      params
    );
  };
  await run(true).catch((error) => { if (error && error.code === "42703") return run(false); throw error; });
}
// A student ticks one of their own to-dos.
const tickForStudent = (db, { organizationId, studentId, itemId, key = null, done }) => tickForChild(db, { organizationId, studentId, itemId, key, done, by: { kind: "student", id: studentId } });

// How many to-dos a student still has from today to the end of the week (for a badge); 0 where nothing is shared.
async function todoCount(db, { organizationId, student }) {
  // Today is the school's day (utils/schoolTime.js).
  const today = await require("./schoolTime").today(organizationId).catch(() => new Date().toISOString().slice(0, 10));
  const result = await familyFeed(db, { organizationId, student, audience: "students", start: today, end: addDays(today, 7) });
  return result.items.filter((i) => i.kind === "todo" && !i.done).length;
}

module.exports = {
  FEATURE, MAX_RANGE_DAYS, featureOn, ready, scopeFor, feed, metaFor, save, remove, tickForStaff,
  familyFeed, familyCalendarItems, tickForChild, tickForStudent, todoCount, AgendaError, idOf, forget,
};
