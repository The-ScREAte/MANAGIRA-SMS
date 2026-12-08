"use strict";

// The "Lesson plans" page of a child (parents) and of a student (feature lesson_notes, utils/lessonNotes.js familyPlans): the plans the
// teacher shared with them, read only. Behind the parents' and the student's own doors; the child or student is read from the session
// (a parent only their own children), and every answer re-checks that the plan is posted, in the child's class, for a subject they
// take, that the teacher said yes to that audience, that the class shares Lesson plans with that audience and that its day has come.
const db = require("../config/db");
const notes = require("../utils/lessonNotes");
const lessonFiles = require("../utils/lessonNoteFiles");
const agenda = require("./classAgendaController");

const orgOf = (req) => Number(req.session && req.session.organizationId);
const noStore = (res) => res.set("Cache-Control", "private, no-store");

// Who is asking: { student, audience, base (the page's own address), query (what its links carry), home (where Back goes), label }.
async function who(req, audience) {
  if (!notes.featureOn(orgOf(req))) return null;
  if (audience === "parents") {
    const child = await agenda.parentChild(req);
    if (!child) return null;
    return { student: child, audience, label: child.firstName, home: `/guardian/child?studentId=${child.id}`, query: `studentId=${child.id}`, page: "/guardian/child/lesson-plans", one: "/guardian/child/lesson-plan" };
  }
  const me = await agenda.studentMe(req);
  if (!me) return null;
  return { student: me, audience, label: me.firstName, home: "/student/dashboard", query: "", page: "/student/lesson-plans", one: "/student/lesson-plan" };
}
function make(audience) {
  const gone = (req, res, ctx) => {
    if (typeof req.flash === "function") req.flash("error", "That lesson plan isn't available.");
    return res.redirect(ctx ? ctx.page + (ctx.query ? `?${ctx.query}` : "") : (audience === "parents" ? "/guardian/dashboard" : "/student/dashboard"));
  };
  return {
    page: async (req, res) => {
      try {
        const ctx = await who(req, audience);
        if (!ctx || !(await notes.classSharesWith(db, orgOf(req), ctx.student.classId, audience))) {
          if (typeof req.flash === "function") req.flash("error", ctx ? "Your school isn't sharing lesson plans yet." : "That page isn't available.");
          return res.redirect(ctx ? ctx.home : (audience === "parents" ? "/guardian/dashboard" : "/student/dashboard"));
        }
        noStore(res);
        return res.render(audience === "parents" ? "guardian/childLessonPlans" : "student/lessonPlans", {
          title: "Lesson plans", child: ctx.student, label: ctx.label, listUrl: `${ctx.page}/list.json${ctx.query ? `?${ctx.query}` : ""}`, planBase: ctx.one, query: ctx.query, home: ctx.home,
        });
      } catch (error) {
        console.error("[Lesson plans]", error.message);
        return res.redirect(audience === "parents" ? "/guardian/dashboard" : "/student/dashboard");
      }
    },
    list: async (req, res) => {
      try {
        const ctx = await who(req, audience);
        if (!ctx) return res.status(403).json({ success: false, message: "Not available." });
        const result = await notes.familyPlans(db, { organizationId: orgOf(req), student: ctx.student, audience, subjectId: req.query.subjectId, page: req.query.page, limit: req.query.limit });
        noStore(res);
        return res.json({ success: true, ...result });
      } catch (error) {
        console.error("[Lesson plans]", error.message);
        return res.status(500).json({ success: false, message: "The lesson plans couldn't load. Try again." });
      }
    },
    plan: async (req, res) => {
      let ctx = null;
      try {
        ctx = await who(req, audience);
        const plan = ctx && await notes.familyPlan(db, { organizationId: orgOf(req), noteId: req.params.noteId, student: ctx.student, audience });
        if (!plan) return gone(req, res, ctx);
        noStore(res);
        return res.render(audience === "parents" ? "guardian/childLessonPlan" : "student/lessonPlan", {
          title: plan.title, child: ctx.student, note: plan, back: ctx.page + (ctx.query ? `?${ctx.query}` : ""), fileBase: `${ctx.one}/${plan.id}/file`, q: ctx.query || "v=1", label: ctx.label,
        });
      } catch (error) {
        console.error("[Lesson plans]", error.message);
        return gone(req, res, ctx);
      }
    },
    file: async (req, res) => {
      try {
        const ctx = await who(req, audience);
        const file = ctx && await notes.familyPlanFile(db, { organizationId: orgOf(req), noteId: req.params.noteId, fileId: req.params.fileId, student: ctx.student, audience });
        if (!file) return res.status(404).send("That file isn't available.");
        return lessonFiles.open(res, file);
      } catch (error) {
        console.error("[Lesson plans]", error.message);
        return res.status(404).send("That file isn't available.");
      }
    },
  };
}

module.exports = { parents: make("parents"), students: make("students") };
