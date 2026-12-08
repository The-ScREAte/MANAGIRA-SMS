"use strict";

// The class agenda (feature class_agenda, utils/classAgenda.js): the teacher's routes under /common/class-agenda,
// and the parent's and the student's own pages and feeds. Every one checks the feature, then who is asking.
const db = require("../config/db");
const agenda = require("../utils/classAgenda");
const deadlines = require("../utils/deadlines");

const MARK = "[ClassAgenda]";
const allowsQuestions = (list) => (list || []).some((name) => /set assessment questions|assessment questions/i.test(String(name)));
const allowsTestingRoom = (list) => (list || []).some((name) => /testing room|set assessment questions|assessment questions/i.test(String(name)));

function failure(res, error) {
  if (error instanceof agenda.AgendaError) return res.status(error.status).json({ success: false, error: error.message, message: error.message });
  console.error(MARK, error && error.message);
  return res.status(500).json({ success: false, error: "Something went wrong. Try again.", message: "Something went wrong. Try again." });
}

const orgOf = (req) => Number(req.session && req.session.organizationId);
const off = (req) => !agenda.featureOn(orgOf(req));
// The family calendar keeps a feed 20 seconds; a tick shows there at once.
const forgetCalendar = (req) => { try { require("./familyCalendarController").forgetFeeds(orgOf(req)); } catch (_error) { /* it refreshes on its own */ } };

// Staff: one class, for who is asking.
async function staff(req, res, work, classId) {
  try {
    if (off(req)) return res.status(404).json({ success: false, error: "Not found." });
    const scope = await agenda.scopeFor(db, req, classId);
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, ...(await work(scope)) });
  } catch (error) {
    return failure(res, error);
  }
}

module.exports = {
  feed: (req, res) => staff(req, res, async (scope) => ({
    items: await agenda.feed(db, scope, { start: String(req.query.start || "").slice(0, 10), end: String(req.query.end || "").slice(0, 10), fresh: req.query.fresh === "1" }),
    meta: {
      ...(await agenda.metaFor(db, scope)),
      // "Add an activity" in the + Add menu: the Activities panel's own rule (managers, Events & Announcements, or a teacher of this class).
      canAddActivity: Boolean(scope.manager || (res.locals.userPermissions || []).includes("publish_events_announcements") || (scope.wholeClasses && scope.wholeClasses.has(scope.classId))),
    },
  }), req.query.classId),

  save: (req, res) => staff(req, res, async (scope) => agenda.save(db, scope, req, req.body || {}), (req.body || {}).classId),

  remove: (req, res) => staff(req, res, async (scope) => { await agenda.remove(db, scope, req.params.id); return {}; }, (req.body || {}).classId || req.query.classId),

  tick: (req, res) => staff(req, res, async (scope) => { await agenda.tickForStaff(db, scope, req.params.id, (req.body || {}).done === true); return {}; }, (req.body || {}).classId),

  // ---- parents ----
  // The child must be this parent's; the class's Share with decides what is shown.
  parentChild: async (req) => {
    const { guardianHasStudentAccess } = require("./guardianController");
    const { resolveCurrentStudentTermContext } = require("./studentController");
    const organizationId = orgOf(req);
    const studentId = agenda.idOf(req.query.studentId);
    if (!studentId || !(await guardianHasStudentAccess(db, req.session.guardianId, organizationId, studentId))) return null;
    const row = (await db.query(
      "SELECT s.student_id, s.first_name, s.last_name, s.class_id, c.class_name FROM students s LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id WHERE s.student_id = $1 AND s.organization_id = $2",
      [studentId, organizationId]
    )).rows[0];
    if (!row) return null;
    const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
    return { id: studentId, firstName: row.first_name || "", name: [row.first_name, row.last_name].filter(Boolean).join(" "), className: row.class_name || "", classId: enrolledClassId || row.class_id, termId: selectedTerm ? selectedTerm.term_id : null };
  },

  parentPage: async (req, res) => {
    try {
      if (off(req)) return res.redirect("/guardian/dashboard");
      const child = await module.exports.parentChild(req);
      if (!child) { req.flash("error", "You do not have access to that student."); return res.redirect("/guardian/dashboard"); }
      const result = await agenda.familyFeed(db, { organizationId: orgOf(req), student: child, audience: "parents", start: "2000-01-01", end: "2000-01-02", only: ["none"] });
      if (!result.shared) return res.redirect(`/guardian/child?studentId=${child.id}`);
      res.set("Cache-Control", "private, no-store");
      return res.render("guardian/childAgenda", { title: "Agenda", child, feedUrl: "/guardian/child/agenda/feed", schoolName: req.session.organizationName || "" });
    } catch (error) {
      console.error(MARK, error.message);
      req.flash("error", "The agenda could not load. Try again.");
      return res.redirect("/guardian/dashboard");
    }
  },

  // One feed for all of a parent's children (the page filters by child, as the family calendar does): each child's items come from
  // familyFeed, labelled with the child. A parent's tick for a child goes through parentTick, which checks the child again.
  parentFeed: async (req, res) => {
    try {
      if (off(req)) return res.status(404).json({ success: false, error: "Not found." });
      const organizationId = orgOf(req);
      const { childrenOf } = require("./parentHubController");
      const { resolveCurrentStudentTermContext } = require("./studentController");
      const children = await childrenOf(db, organizationId, req.session.guardianId);
      const people = await Promise.all(children.map(async (child) => {
        const context = await resolveCurrentStudentTermContext(db, organizationId, child.id);
        return { id: child.id, name: child.name, classId: context.enrolledClassId || child.classId, termId: context.selectedTerm ? context.selectedTerm.term_id : null };
      }));
      const start = String(req.query.start || "").slice(0, 10);
      const end = String(req.query.end || "").slice(0, 10);
      const withWork = allowsQuestions(res.locals.allowedFeatures);
      const results = await Promise.all(people.map((person) => agenda.familyFeed(db, { organizationId, student: person, audience: "parents", start, end, viewer: { kind: "guardian", id: Number(req.session.guardianId) }, withWork })));
      const items = [];
      let shared = false;
      results.forEach((result, i) => {
        shared = shared || result.shared;
        (result.items || []).forEach((it) => items.push({ ...it, studentIds: [people[i].id], studentName: people[i].name }));
      });
      // Forms with a deadline, graded discussions closing and the parent's own bills: one batched read for all the children.
      if (deadlines.featureOn(organizationId)) {
        const name = new Map(people.map((p) => [p.id, p.name]));
        const extras = await deadlines.familyExtras(db, {
          organizationId, people: people.filter((p) => p.classId), audience: "parents", from: deadlines.dayText(start) || start, to: deadlines.dayText(end) || end,
          viewer: { kind: "guardian", id: Number(req.session.guardianId) },
        });
        extras.forEach((it) => items.push({ ...it, studentIds: [it.studentId], studentName: name.get(it.studentId) || "" }));
        shared = shared || extras.length > 0;
      }
      res.set("Cache-Control", "private, no-store");
      return res.json({ success: true, items, shared, canTick: shared, meta: { children: people.filter((p) => p.classId).map((p) => ({ id: p.id, name: p.name })), classNames: [...new Set(results.map((r) => r.className).filter(Boolean))], dueMarkers: deadlines.featureOn(organizationId) } });
    } catch (error) {
      return failure(res, error);
    }
  },

  // ---- students ----
  studentMe: async (req) => {
    const { resolveCurrentStudentTermContext } = require("./studentController");
    const organizationId = orgOf(req);
    const row = (await db.query("SELECT student_id, first_name, class_id FROM students WHERE student_id = $1 AND organization_id = $2", [req.session.studentId, organizationId])).rows[0];
    if (!row) return null;
    const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, row.student_id);
    return { id: Number(row.student_id), firstName: row.first_name || "", classId: enrolledClassId || row.class_id, termId: selectedTerm ? selectedTerm.term_id : null };
  },

  studentPage: async (req, res) => {
    try {
      if (off(req)) return res.redirect("/student/dashboard");
      const me = await module.exports.studentMe(req);
      if (!me) return res.redirect("/student/dashboard");
      const result = await agenda.familyFeed(db, { organizationId: orgOf(req), student: me, audience: "students", start: "2000-01-01", end: "2000-01-02", only: ["none"] });
      if (!result.shared) return res.redirect("/student/dashboard");
      res.set("Cache-Control", "private, no-store");
      return res.render("student/agenda", { title: "Agenda", feedUrl: "/student/agenda/feed", schoolName: req.session.organizationName || "" });
    } catch (error) {
      console.error(MARK, error.message);
      req.flash("error", "The agenda could not load. Try again.");
      return res.redirect("/student/dashboard");
    }
  },

  studentFeed: async (req, res) => {
    try {
      if (off(req)) return res.status(404).json({ success: false, error: "Not found." });
      const me = await module.exports.studentMe(req);
      if (!me) return res.status(403).json({ success: false, error: "Not available." });
      const result = await agenda.familyFeed(db, {
        organizationId: orgOf(req), student: me, audience: "students", start: String(req.query.start || "").slice(0, 10), end: String(req.query.end || "").slice(0, 10),
        viewer: { kind: "student", id: me.id }, withWork: allowsTestingRoom(req.session.allowedFeatures),
      });
      if (deadlines.featureOn(orgOf(req)) && me.classId) {
        const extras = await deadlines.familyExtras(db, {
          organizationId: orgOf(req), people: [me], audience: "students", from: String(req.query.start || "").slice(0, 10), to: String(req.query.end || "").slice(0, 10),
        });
        if (extras.length) result.items = [...(result.items || []), ...extras];
      }
      res.set("Cache-Control", "private, no-store");
      return res.json({ success: true, ...result, meta: { className: result.className || "", studentName: me.firstName, dueMarkers: deadlines.featureOn(orgOf(req)) } });
    } catch (error) {
      return failure(res, error);
    }
  },

  // A parent ticks a to-do off for their own child (the child is checked against guardian_students first).
  parentTick: async (req, res) => {
    try {
      if (off(req)) return res.status(404).json({ success: false, error: "Not found." });
      const child = await module.exports.parentChild(req);
      if (!child) return res.status(403).json({ success: false, error: "Not available." });
      await agenda.tickForChild(db, { organizationId: orgOf(req), studentId: child.id, key: (req.body || {}).key, done: (req.body || {}).done === true, by: { kind: "guardian", id: Number(req.session.guardianId) } });
      forgetCalendar(req);
      return res.json({ success: true });
    } catch (error) {
      return failure(res, error);
    }
  },

  studentTick: async (req, res) => {
    try {
      if (off(req)) return res.status(404).json({ success: false, error: "Not found." });
      await agenda.tickForStudent(db, { organizationId: orgOf(req), studentId: Number(req.session.studentId), key: (req.body || {}).key, done: (req.body || {}).done === true });
      forgetCalendar(req);
      return res.json({ success: true });
    } catch (error) {
      return failure(res, error);
    }
  },
};
