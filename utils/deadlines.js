"use strict";

// One "Due" concept (feature due_markers): an item with a deadline carries `due`, and every screen that draws it (the Agenda pages
// and the staff, parent and student calendars) shows the same small flag marker, "Due 3:00 PM".
//
//   due: { label: "Due" | "Closes" | "Bill due", at: ISO instant }          a moment (a test closing, a discussion's "counts until")
//   due: { label: "Due" | "Bill due", day: "YYYY-MM-DD", time: "HH:MM" | "" } a day, and a time of day when the person gave one
//
// Where each deadline comes from, and who sees it (nothing here widens what a person could already open):
//   tests and assignments      assessments.edit_window_end (the "Due date" on Create test); staff in the class's scope, families the
//                              work they can already open (utils/classAgenda.js, controllers/familyCalendarController.js)
//   agenda to-dos              class_agenda_items.item_date and the optional due_time; homework on a lesson plan: its own day
//   forms with a deadline      custom_sections.due_date for the families that still have to fill them in (customForms.toDoMany, the
//                              Requests rule); staff see the form on its day for their classes (never a protected one)
//   graded discussions         class_discussion_grading.counts_until, for an open discussion the person is in ("Closes")
//   bills                      finance_bills.due_date, a parent's own children and only their own share, only what is still owed
// Families' extras (forms, discussions, bills) are batched for all of a family's children: a constant number of statements.
const features = require("./shards/features");
const { alreadyThere } = require("./schemaHas");

const FEATURE = "due_markers";
const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const addDays = (key, n) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dayText = (value) => {
  if (!value) return null;
  if (typeof value === "string") return DAY.test(value.slice(0, 10)) ? value.slice(0, 10) : null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

// ---- the marker ----------------------------------------------------------------------------------
const onDay = (day, time = "", label = "Due") => ({ label, day, time: TIME.test(String(time || "").slice(0, 5)) ? String(time).slice(0, 5) : "" });
function atInstant(value, label = "Due") {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : { label, at: d.toISOString() };
}
// A time entered by a person: "15:00" or "" (anything else is no time).
const cleanTime = (value) => (TIME.test(String(value || "").trim()) ? String(value).trim() : "");

// ---- forms ----------------------------------------------------------------------------------------
// people: [{ id, name, classId }]. audience: "parent" | "student". The same rule as the families' Requests (toDoMany): a live form
// for the child's class that this audience fills in and that has no answer for the current period yet, with a deadline.
async function formItems(db, { organizationId, people, audience, from, to, link }) {
  const cf = require("./customForms");
  const kids = (people || []).filter((p) => p && p.id && p.classId);
  if (!kids.length || !(await cf.ready(db))) return [];
  const todo = await cf.toDoMany(db, organizationId, kids, audience);
  const out = [];
  kids.forEach((kid) => (todo.get(Number(kid.id)) || []).forEach((form) => {
    if (!form.dueDate || form.dueDate < from || form.dueDate >= to) return;
    out.push({
      id: `form-${form.id}-${kid.id}`, recordId: Number(form.id), layer: "form", kind: "form", studentId: Number(kid.id),
      title: form.name, subtitle: form.required ? "Form · Required" : "Form", tone: "amber", date: form.dueDate, endDate: form.dueDate,
      due: onDay(form.dueDate), link: link(kid, form.id),
    });
  }));
  return out;
}

// Staff: the forms families and students still fill in, on their deadline, for the classes in `classIds`. One read of the school's
// sections (kept a few seconds); a protected form is for the people who build forms, so it is never listed here.
async function staffFormItems(db, { organizationId, classIds, from, to, classNames = new Map(), openIn }) {
  const cf = require("./customForms");
  if (!(await cf.ready(db))) return [];
  const sections = (await cf.listSections(db, organizationId, { status: "live" }))
    .filter((s) => (s.filledBy === "parent" || s.filledBy === "student") && s.dueDate && s.dueDate >= from && s.dueDate < to && !s.protected);
  const out = [];
  sections.forEach((s) => {
    const mine = s.classIds && s.classIds.length ? s.classIds.map(Number).filter((id) => classIds.includes(id)) : classIds.slice(0, 1);
    if (!mine.length) return;
    const where = s.classIds && s.classIds.length ? mine.map((id) => classNames.get(id)).filter(Boolean).join(", ") : "";
    out.push({
      id: `form-${s.id}`, recordId: Number(s.id), layer: "form", kind: "form", classId: mine[0], title: s.name,
      subtitle: ["Form", s.filledBy === "parent" ? "For parents" : "For students", where].filter(Boolean).join(" · "), tone: "amber", date: s.dueDate, endDate: s.dueDate,
      due: onDay(s.dueDate), openable: true, link: openIn(mine[0], "forms"),
    });
  });
  return out;
}

// ---- graded discussions -----------------------------------------------------------------------------
const discussionTablesThere = (db) => alreadyThere(db, { tables: ["class_discussions", "class_discussion_grading", "class_discussion_members"] });

// Families: an open, graded discussion with a "counts until" in the window, for each child who is in it and may post (a parent only
// where the teacher included parents, the class shares Discussions with them, and the parent isn't paused or removed).
async function discussionItems(db, { organizationId, people, audience, guardianId = null, from, to }) {
  const classSettings = require("./classSettings");
  const kids = (people || []).filter((p) => p && p.id && p.classId);
  if (!kids.length) return [];
  if (!features.isOn("class_discussions", { organizationId: Number(organizationId) }) || !features.isOn("discussion_grading", { organizationId: Number(organizationId) })) return [];
  if (!(await discussionTablesThere(db))) return [];
  const on = await classSettings.discussionsOnFor(db, organizationId, kids.map((k) => k.classId), audience === "parent" ? "parents" : "students");
  const wanted = kids.filter((k) => on.get(Number(k.classId)));
  if (!wanted.length) return [];
  const parent = audience === "parent";
  const { rows } = await db.query(
    `SELECT d.discussion_id, d.title, g.counts_until, st.student_id
       FROM class_discussions d
       JOIN class_discussion_grading g ON g.discussion_id = d.discussion_id AND g.organization_id = d.organization_id AND g.enabled AND g.counts_until IS NOT NULL
       JOIN students st ON st.organization_id = d.organization_id AND st.class_id = d.class_id AND st.student_id = ANY($2::int[]) AND NOT COALESCE(st.graduated, FALSE)
       LEFT JOIN class_discussion_members m ON m.discussion_id = d.discussion_id AND m.person_type = 'student' AND m.person_id = st.student_id
      WHERE d.organization_id = $1 AND d.status = 'open' AND d.allow_replies
        AND g.counts_until >= $3::date - 1 AND g.counts_until < $4::date + 1
        AND ((d.audience = 'class' AND COALESCE(m.state, 'active') = 'active') OR (d.audience = 'chosen' AND m.state = 'active'))
        AND (NOT $5::boolean OR (d.parents_join AND NOT EXISTS (
              SELECT 1 FROM class_discussion_members gm WHERE gm.discussion_id = d.discussion_id AND gm.person_type = 'guardian' AND gm.person_id = $6 AND gm.state <> 'active')))
      ORDER BY g.counts_until, d.discussion_id
      LIMIT 200`,
    [organizationId, wanted.map((k) => Number(k.id)), from, to, parent, guardianId || 0]
  );
  return rows.map((r) => {
    const due = atInstant(r.counts_until, "Closes");
    return {
      id: `discussion-${r.discussion_id}-${r.student_id}`, recordId: Number(r.discussion_id), layer: "discussion", kind: "discussion", studentId: Number(r.student_id),
      title: r.title, subtitle: "Discussion", tone: "violet", date: due.at.slice(0, 10), endDate: due.at.slice(0, 10), closes: due.at, due,
      link: parent ? `/guardian/child/discussions?studentId=${Number(r.student_id)}&open=${Number(r.discussion_id)}` : `/student/discussions?open=${Number(r.discussion_id)}`,
    };
  });
}

// Staff: the same discussions, for the classes in scope (`subjectsOf(classId)`: null for the whole class, else the subjects a
// teacher holds there).
async function staffDiscussionItems(db, { organizationId, classIds, from, to, subjectsOf = () => null, classNames = new Map(), openIn }) {
  const classSettings = require("./classSettings");
  if (!classIds.length) return [];
  if (!features.isOn("class_discussions", { organizationId: Number(organizationId) }) || !features.isOn("discussion_grading", { organizationId: Number(organizationId) })) return [];
  if (!(await discussionTablesThere(db))) return [];
  const on = await classSettings.discussionsOnFor(db, organizationId, classIds, "staff");
  const open = classIds.filter((id) => on.get(Number(id)));
  if (!open.length) return [];
  const { rows } = await db.query(
    `SELECT d.discussion_id, d.title, d.class_id, g.counts_until, g.subject_id
       FROM class_discussions d
       JOIN class_discussion_grading g ON g.discussion_id = d.discussion_id AND g.organization_id = d.organization_id AND g.enabled AND g.counts_until IS NOT NULL
      WHERE d.organization_id = $1 AND d.class_id = ANY($2::int[]) AND d.status = 'open'
        AND g.counts_until >= $3::date - 1 AND g.counts_until < $4::date + 1
      ORDER BY g.counts_until, d.discussion_id
      LIMIT 200`,
    [organizationId, open, from, to]
  );
  const out = [];
  rows.forEach((r) => {
    const subjects = subjectsOf(Number(r.class_id));
    if (Array.isArray(subjects) && !subjects.includes(Number(r.subject_id))) return;
    const due = atInstant(r.counts_until, "Closes");
    out.push({
      id: `discussion-${r.discussion_id}`, recordId: Number(r.discussion_id), layer: "discussion", kind: "discussion", classId: Number(r.class_id),
      title: r.title, subtitle: ["Discussion", classNames.get(Number(r.class_id))].filter(Boolean).join(" · "), tone: "violet",
      date: due.at.slice(0, 10), endDate: due.at.slice(0, 10), closes: due.at, due, subjectIds: r.subject_id ? [Number(r.subject_id)] : [],
      openable: true, link: openIn(Number(r.class_id), "discussions"),
    });
  });
  return out;
}

// ---- bills (a parent's own) ---------------------------------------------------------------------------
async function billItems(db, { organizationId, guardianId, people, from, to }) {
  const kids = (people || []).filter((p) => p && p.id);
  if (!kids.length || !guardianId) return [];
  if (!(await require("./paygiraAccess").hasPaygiraFeature(db, organizationId).catch(() => false))) return [];
  const { rows } = await db.query(
    `SELECT a.assignment_id, a.student_id, a.amount, a.amount_paid, a.late_fee_applied, b.bill_id, b.title, b.bill_type, to_char(b.due_date, 'YYYY-MM-DD') AS day,
            (SELECT organization_currency FROM organizations WHERE organization_id = $1) AS currency
       FROM finance_bill_assignments a
       JOIN finance_bills b ON b.bill_id = a.bill_id AND b.organization_id = a.organization_id
       JOIN guardian_students gs ON gs.student_id = a.student_id AND gs.guardian_id = $5
      WHERE a.organization_id = $1 AND a.student_id = ANY($2::int[]) AND a.status <> 'cancelled' AND COALESCE(b.status, 'active') <> 'cancelled'
        AND b.due_date >= $3::date AND b.due_date < $4::date AND COALESCE(b.bill_type, '') <> 'recurring'
      ORDER BY b.due_date, a.assignment_id
      LIMIT 300`,
    [organizationId, kids.map((k) => Number(k.id)), from, to, guardianId]
  ).catch((error) => { if (error.code === "42P01" || error.code === "42703") return { rows: [] }; throw error; });
  if (!rows.length) return [];
  // Bills shared between parents show only this parent's part (and none this parent doesn't pay).
  const shared = await require("./paygira/payerShares").forParent(db, organizationId, guardianId, rows).catch(() => ({ assignments: rows }));
  const money = (value, currency) => {
    try { return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(value); } catch (_error) { return String(value); }
  };
  const out = [];
  (shared.assignments || rows).forEach((a) => {
    const owed = a.scheduled_outstanding_total != null
      ? Number(a.scheduled_outstanding_total)
      : Math.max(Number(a.amount || 0) + Number(a.late_fee_applied || 0) - Number(a.amount_paid || 0), 0);
    if (!(owed > 0.004)) return;
    out.push({
      id: `bill-${a.assignment_id}`, recordId: Number(a.assignment_id), layer: "bill", kind: "bill", studentId: Number(a.student_id),
      title: a.title, subtitle: money(owed, a.currency), tone: "rose", date: a.day, endDate: a.day,
      due: onDay(a.day, "", "Bill due"), link: `/guardian/paygira?studentId=${Number(a.student_id)}`,
    });
  });
  return out;
}

// What a family has beyond the class's own agenda: forms, discussions and (parents) bills, for all of a family's children at once.
// `layers` limits it (the agenda pages and the calendars ask for them all).
async function familyExtras(db, { organizationId, people, audience, from, to, viewer = null, layers = null }) {
  if (!featureOn(organizationId)) return [];
  const want = (layer) => !layers || layers.includes(layer);
  const kind = audience === "parents" ? "parent" : "student";
  const guard = (name, work) => work.catch((error) => { console.error(`[Deadlines] ${name} failed:`, error.message); return []; });
  const link = (kid, sectionId) => (kind === "parent" ? `/guardian/child/forms?studentId=${Number(kid.id)}&form=${Number(sectionId)}` : `/student/forms?form=${Number(sectionId)}`);
  const guardianId = kind === "parent" && viewer && viewer.kind === "guardian" ? Number(viewer.id) : null;
  const lists = await Promise.all([
    want("form") ? guard("forms", formItems(db, { organizationId, people, audience: kind, from, to, link })) : [],
    want("discussion") ? guard("discussions", discussionItems(db, { organizationId, people, audience: kind, guardianId, from, to })) : [],
    want("bill") && kind === "parent" ? guard("bills", billItems(db, { organizationId, guardianId, people, from, to })) : [],
  ]);
  return lists.flat();
}

// ---- staff calendar -------------------------------------------------------------------------------------
const openIn = (classId, tab) => `/common/classDashboard/${Number(classId)}/${tab}`;

// Which classes a member of staff's calendar covers: everyone who sees every class (managers, the school's own account), a teacher's
// classes (and their subjects where they don't lead the class), a limited supervisor's own classes; drivers and anyone else: none.
async function reachFor(db, req, seesAllClasses) {
  if (seesAllClasses) return { all: true };
  const role = String((req.session && (req.session.userRole || req.session.accountType)) || "").trim().toLowerCase();
  if (role === "driver") return null;
  const classScope = require("./classScope");
  const teacher = await classScope.teacherScope(db, req);
  if (teacher) return { classes: teacher.classes, whole: teacher.mainClasses, subjects: teacher.subjects };
  const reach = await classScope.supervisorReach(db, req);
  if (reach) return { classes: reach, whole: reach, subjects: new Set() };
  return null;
}

// A member of staff's calendar: tests closing, forms due and graded discussions closing in the classes they teach (the school's own
// account and managers: every class; a teacher: their classes, and only their subjects' tests where they don't lead the class).
// `reach`: { all: true } or { classes: Set, whole: Set, subjects: Set } as classScope reports them. FullCalendar event objects.
async function staffCalendarItems(db, { organizationId, reach, from, to }) {
  if (!featureOn(organizationId) || !reach) return [];
  const ids = reach.all
    ? (await db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY LOWER(class_name) LIMIT 400", [organizationId])).rows
    : (await db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL AND class_id = ANY($2::int[]) ORDER BY LOWER(class_name) LIMIT 400", [organizationId, [...(reach.classes || [])]])).rows;
  if (!ids.length) return [];
  const classIds = ids.map((r) => Number(r.class_id));
  const classNames = new Map(ids.map((r) => [Number(r.class_id), r.class_name]));
  const whole = reach.all ? null : [...(reach.whole || [])];
  const mySubjects = reach.all ? null : [...(reach.subjects || [])];
  const subjectsOf = (classId) => (reach.all || (reach.whole && reach.whole.has(classId)) ? null : mySubjects);
  const guard = (name, work) => work.catch((error) => { console.error(`[Deadlines] ${name} failed:`, error.message); return []; });
  const [tests, forms, discussions] = await Promise.all([
    guard("tests", db.query(
      `SELECT a.assessment_id, a.title, a.class_id, a.category, a.subject_id, a.edit_window_end, s.subject_name
         FROM assessments a LEFT JOIN subjects s ON s.subject_id = a.subject_id AND s.organization_id = a.organization_id
        WHERE a.organization_id = $1 AND a.class_id = ANY($2::int[]) AND a.obsolete_at IS NULL AND COALESCE(a.is_active, TRUE) = TRUE
          AND a.edit_window_end IS NOT NULL AND a.edit_window_end >= $3::date - 1 AND a.edit_window_end < $4::date + 1
          AND ($5::int[] IS NULL OR a.class_id = ANY($5::int[]) OR a.subject_id = ANY($6::int[]))
        ORDER BY a.edit_window_end LIMIT 400`,
      [organizationId, classIds, from, to, whole, mySubjects]
    ).then((r) => r.rows)),
    guard("forms", staffFormItems(db, { organizationId, classIds, from, to, classNames, openIn })),
    guard("discussions", staffDiscussionItems(db, { organizationId, classIds, from, to, subjectsOf, classNames, openIn })),
  ]);
  const out = [];
  const event = (item, source, details) => {
    const day = item.due.at ? null : item.due.day;
    out.push({
      id: `due-${item.id}`, title: item.title, start: day || item.due.at, allDay: Boolean(day), editable: false,
      classNames: ["cal-ev", "cal-ev--due"],
      extendedProps: {
        kind: "deadline", layer: "deadline", source, recordId: item.recordId, details, due: item.due, link: item.link || null,
        classId: item.classId || null, date: item.date,
      },
    });
  };
  tests.forEach((t) => {
    const due = atInstant(t.edit_window_end);
    event({ id: `assessment-${t.assessment_id}`, recordId: Number(t.assessment_id), title: t.title, due, date: due.at.slice(0, 10), classId: Number(t.class_id),
      link: t.subject_id ? `/common/classDashboard/${Number(t.class_id)}/subject/${Number(t.subject_id)}` : openIn(t.class_id, "subjects") },
    "assessment", [classNames.get(Number(t.class_id)), t.subject_name, t.category].filter(Boolean).join(" · "));
  });
  forms.forEach((f) => event(f, "form", f.subtitle));
  discussions.forEach((d) => event(d, "discussion", d.subtitle));
  return out;
}

module.exports = {
  FEATURE, featureOn, onDay, atInstant, cleanTime, addDays, dayText,
  formItems, staffFormItems, discussionItems, staffDiscussionItems, billItems, familyExtras, staffCalendarItems, reachFor,
};
