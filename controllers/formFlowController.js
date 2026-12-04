"use strict";
// Form approvals (feature form_flows, utils/formFlows.js): what a person is asked, and their answer.
// The same three calls serve staff, parents and students; who is asking always comes from the session
// (never the request), and a person can only open and answer a task made for them.
//   waiting.json      what is waiting for me (parents and students: for one child / themselves)
//   task/:id.json     one task: the form, who sent it, the answers, the trail
//   task/:id/act      approve, decline or acknowledge
// A builder (permission Custom Editor) can also move, skip or start over a stuck answer.
const flows = require("../utils/formFlows");
const { resolveActor } = require("../utils/workspace");
const { PERMISSIONS, userHasPermission, sessionActor } = require("../middleware/permissionMiddleware");

const orgOf = (req) => Number(req.session.organizationId);
const fail = (res, status, error) => res.status(status).json({ success: false, error });
const noStore = (res) => res.set("Cache-Control", "private, no-store");
const siteUrl = (req) => `${req.protocol}://${req.get("host")}`;
const ipOf = (req) => String(req.ip || "").slice(0, 45) || null;
const roleOf = (req) => String(req.session?.userRole || req.session?.user?.account_type || req.session?.accountType || "").trim();

// The person asking, from the session only. Null when this session can't hold a task.
function personOf(req, audience) {
  if (audience === "staff") {
    const role = roleOf(req);
    // The school's own account and a driver are not members of staff that steps are made for.
    if (String(req.session?.accountType || "").toLowerCase() === "organization" || role.toLowerCase() === "driver" || req.session?.superAdminOrgSwitch || req.session?.hubOrgSwitch) return null;
    const id = Number(req.session?.userId || req.session?.user?.user_id || 0);
    return id ? { type: "staff", id, name: resolveActor(req).name || "Staff", role } : null;
  }
  const name = [req.session?.firstName, req.session?.lastName].filter(Boolean).join(" ").trim();
  if (audience === "parent") {
    const id = Number(req.session?.guardianId || 0);
    return id ? { type: "guardian", id, name: name || "Parent" } : null;
  }
  const id = Number(req.session?.studentId || 0);
  return id ? { type: "student", id, name: name || "Student" } : null;
}

const gate = async (req, res, db, audience) => {
  const organizationId = orgOf(req);
  if (!organizationId || !(await flows.offered(db, organizationId))) { fail(res, 404, "Form approvals aren't available."); return null; }
  const person = personOf(req, audience);
  if (!person) { fail(res, 403, "Sign in as a member of staff, a parent or a student to answer this."); return null; }
  return { organizationId, person };
};

const handler = (audience) => ({
  waiting: async (req, res, db) => {
    const ctx = await gate(req, res, db, audience);
    if (!ctx) return null;
    const studentId = Number.parseInt(req.query.studentId, 10) || null;
    const bucket = req.query.bucket === "old" ? "old" : "new";
    const items = await flows.waitingFor(db, ctx.organizationId, ctx.person, { studentId: audience === "parent" ? studentId : null, bucket });
    noStore(res);
    return res.json({ success: true, items });
  },
  task: async (req, res, db) => {
    const ctx = await gate(req, res, db, audience);
    if (!ctx) return null;
    const result = await flows.view(db, { organizationId: ctx.organizationId, person: ctx.person, taskId: req.params.taskId });
    if (result.error) return fail(res, result.status, result.error);
    noStore(res);
    return res.json({ success: true, ...result });
  },
  act: async (req, res, db) => {
    const ctx = await gate(req, res, db, audience);
    if (!ctx) return null;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const result = await flows.act(db, {
      organizationId: ctx.organizationId, person: ctx.person, taskId: req.params.taskId,
      decision: String(body.decision || ""), note: body.note, siteUrl: siteUrl(req), ip: ipOf(req),
    });
    if (result.error) return fail(res, result.status, result.error);
    return res.json({ success: true, status: result.status, summary: result.summary });
  },
});

// Builders only: the stuck step of one answer.
const owner = (action) => async (req, res, db) => {
  const organizationId = orgOf(req);
  if (!(await flows.offered(db, organizationId))) return fail(res, 404, "Form approvals aren't available.");
  if (!(await userHasPermission(db, sessionActor(req), PERMISSIONS.CUSTOM_FORMS).catch(() => false))) return fail(res, 403, "Only people who build forms can do this.");
  const actor = { type: "staff", id: Number(req.session?.userId || req.session?.user?.user_id || 0) || null, name: resolveActor(req).name || "Staff", role: roleOf(req), ip: ipOf(req) };
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const common = { organizationId, actor, runId: req.params.runId, siteUrl: siteUrl(req) };
  const result = action === "reassign" ? await flows.reassign(db, { ...common, toUserId: body.userId, reason: body.reason })
    : action === "skip" ? await flows.skipStep(db, { ...common, reason: body.reason })
      : await flows.startOver(db, { ...common, reason: body.reason });
  if (result.error) return fail(res, result.status, result.error);
  return res.json({ success: true, summary: result.summary });
};

// The staff page behind a bell notice or an email: what is waiting for me, and the pop-up for one task.
async function page(req, res, db) {
  const organizationId = orgOf(req);
  const on = await flows.offered(db, organizationId);
  return res.render("common/formApprovals", { title: "Waiting for you", on, person: Boolean(personOf(req, "staff")), open: Number.parseInt(req.query.open, 10) || 0 });
}

const wrap = (fn) => async (req, res, db) => {
  try {
    return await fn(req, res, db);
  } catch (error) {
    console.error("[Form approvals]", error.message);
    return fail(res, 500, "Something went wrong. Try again.");
  }
};

const staff = handler("staff");
const parent = handler("parent");
const student = handler("student");

module.exports = {
  page, personOf,
  staffWaiting: wrap(staff.waiting), staffTask: wrap(staff.task), staffAct: wrap(staff.act),
  parentWaiting: wrap(parent.waiting), parentTask: wrap(parent.task), parentAct: wrap(parent.act),
  studentWaiting: wrap(student.waiting), studentTask: wrap(student.task), studentAct: wrap(student.act),
  reassign: wrap(owner("reassign")), skip: wrap(owner("skip")), startOver: wrap(owner("start-over")),
};
