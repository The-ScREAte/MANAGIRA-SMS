"use strict";

// Staff side of activities: a teacher's class tab and the Management Tools page.
const activities = require("../utils/classActivities");

const MANAGERS = new Set(["organization", "admin", "mini admin", "manager", "supervisor", "superviser"]);
const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};
const actorOf = (req) => ({
  userId: req.session.userId || req.session.user?.user_id || null,
  name: [req.session.firstName || req.session.user?.first_name, req.session.lastName || req.session.user?.last_name].filter(Boolean).join(" ").trim(),
});

// Who may put an activity where: managers and Events & Announcements holders anywhere (the whole
// school too); a teacher on the classes they are assigned to. Drivers are linked to classes for the
// bus, not for teaching, so they never add activities. One read at most.
const isDriver = (req) => String(req.session.userRole || req.session.accountType || "").toLowerCase() === "driver";
async function scopeOf(db, req, res) {
  if (res.locals.__activityScope) return res.locals.__activityScope;
  const role = String(req.session.userRole || req.session.accountType || "").toLowerCase();
  const held = res.locals.userPermissions || [];
  let scope;
  if (MANAGERS.has(role) || held.includes("publish_events_announcements")) scope = { whole: true, classIds: null };
  else if (isDriver(req)) scope = { whole: false, classIds: new Set() };
  else {
    const { rows } = await db.query(
      "SELECT DISTINCT uc.class_id FROM user_classes uc JOIN classes c ON c.class_id = uc.class_id WHERE uc.user_id = $1 AND c.organization_id = $2",
      [actorOf(req).userId || 0, req.session.organizationId]
    );
    scope = { whole: false, classIds: new Set(rows.map((row) => Number(row.class_id))) };
  }
  res.locals.__activityScope = scope;
  return scope;
}
// May this person put an activity on this class (null = the whole school)?
const allows = (scope, classId) => (classId ? scope.whole || scope.classIds.has(Number(classId)) : scope.whole);
const canChange = async (db, req, res, classId) => allows(await scopeOf(db, req, res), classId);

async function answer(res, work) {
  try {
    return res.json({ success: true, ...(await work()) });
  } catch (error) {
    if (error instanceof activities.ActivityError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("[Activities]", error.message);
    return res.status(500).json({ success: false, message: "Something went wrong. Try again." });
  }
}

module.exports = {
  // Does this person add activities anywhere (the Create pop-up shows its Activity tab only then)?
  canAddAny: async (db, req, res) => {
    const scope = await scopeOf(db, req, res);
    return scope.whole || scope.classIds.size > 0;
  },

  // Activities sit with events and announcements (one place): the old page opens that tab.
  page: async (req, res, db) => {
    if (!res.locals.workspaceAccess().management.activities) {
      req.flash("error", "You do not have permission to access that page.");
      return res.redirect("/common/management");
    }
    if (!req.query.standalone) {
      const embed = req.query.embed || (String(req.get("sec-fetch-dest") || "").toLowerCase() === "iframe" ? "workspace" : "");
      return res.redirect(`/common/manageEventsAnnouncements?tab=activities${embed ? `&embed=${encodeURIComponent(embed)}` : ""}`);
    }
    try {
      const { rows: classes } = await db.query(
        "SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY LOWER(class_name)",
        [req.session.organizationId]
      );
      return res.render("common/manageActivities", {
        title: "Activities",
        classes: classes.map((row) => ({ id: Number(row.class_id), name: row.class_name })),
      });
    } catch (error) {
      console.error("[Activities] page:", error.message);
      req.flash("error", "Activities could not load. Try again.");
      return res.redirect("/common/management");
    }
  },

  list: (req, res, db) => answer(res, async () => {
    const classId = toId(req.query.classId);
    if (!(await canChange(db, req, res, classId))) throw new activities.ActivityError("You can only see your own classes.", 403);
    const list = await activities.listActivities(db, req.session.organizationId, { classIds: classId ? [classId] : null, from: req.query.from, to: req.query.to });
    // A class's tab: its own activities and those for one of its students. Activities made for several classes come as one.
    const shown = classId ? list.filter((row) => row.classId === classId || row.studentId) : list;
    return { activities: activities.groupBatches(classId ? await activities.withSiblings(db, req.session.organizationId, shown) : shown), oneStudent: await activities.hasExtras(db) };
  }),

  // Where this person can add an activity, for the dashboard's New task dialog: the whole school
  // and every class (Events & Announcements), or a teacher's own classes.
  classes: (req, res, db) => answer(res, async () => {
    const organizationId = req.session.organizationId;
    const scope = await scopeOf(db, req, res);
    const wholeSchool = scope.whole;
    const { rows } = wholeSchool
      ? await db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY LOWER(class_name)", [organizationId])
      : await db.query(
        "SELECT class_id, class_name FROM classes WHERE organization_id = $2 AND obsolete_at IS NULL AND class_id = ANY($1::int[]) ORDER BY LOWER(class_name)",
        [[...scope.classIds], organizationId]
      );
    return {
      wholeSchool,
      classes: rows.map((row) => ({ id: Number(row.class_id), name: row.class_name })),
      oneStudent: await activities.hasExtras(db),
      groups: await activities.hasBatch(db),
    };
  }),

  // The students of a class, to pick one for an activity just for them.
  students: (req, res, db) => answer(res, async () => {
    const classId = toId(req.query.classId);
    if (!classId) return { students: [] };
    if (!(await canChange(db, req, res, classId))) throw new activities.ActivityError("You can only see your own classes.", 403);
    const { rows } = await db.query(
      `SELECT student_id, first_name, last_name FROM students
        WHERE organization_id = $1 AND class_id = $2 AND COALESCE(graduated, FALSE) = FALSE
        ORDER BY LOWER(first_name), LOWER(last_name)`,
      [req.session.organizationId, classId]
    );
    return { students: rows.map((row) => ({ id: Number(row.student_id), name: [row.first_name, row.last_name].filter(Boolean).join(" ") })) };
  }),

  save: (req, res, db) => answer(res, async () => {
    const organizationId = req.session.organizationId;
    const body = req.body || {};
    const id = toId(body.id);
    // Several classes at once (the Create pop-up): classIds, or wholeSchool for everyone.
    if (Array.isArray(body.classIds) || body.wholeSchool === true) return saveForClasses(db, req, res, id, body);
    let classId = toId(body.classId);
    const studentId = toId(body.studentId);
    const activity = activities.readActivity(body);
    // For one student: their class decides who may add it, and the activity follows the student.
    if (studentId) {
      const student = (await db.query("SELECT class_id FROM students WHERE organization_id = $1 AND student_id = $2", [organizationId, studentId])).rows[0];
      if (!student) throw new activities.ActivityError("That student isn't part of this school.");
      classId = null;
      if (!(await canChange(db, req, res, toId(student.class_id)))) throw new activities.ActivityError("You can only add activities for students in your own classes.", 403);
    } else {
      if (classId) {
        const known = await db.query("SELECT 1 FROM classes WHERE organization_id = $1 AND class_id = $2", [organizationId, classId]);
        if (!known.rows.length) throw new activities.ActivityError("That class isn't part of this school.");
      }
      if (!(await canChange(db, req, res, classId))) throw new activities.ActivityError("You can only add activities for your own classes.", 403);
    }
    if (id) {
      const current = await activities.findActivity(db, organizationId, id);
      if (!current) throw new activities.ActivityError("That activity no longer exists.", 404);
      const owner = current.student_id ? toId(current.student_class_id) : toId(current.class_id);
      if (!(await canChange(db, req, res, owner))) throw new activities.ActivityError("You can only change activities for your own classes.", 403);
    }
    return { id: await activities.saveActivity(db, organizationId, actorOf(req), id, classId, activity, studentId) };
  }),

  remove: (req, res, db) => answer(res, async () => {
    const organizationId = req.session.organizationId;
    const id = toId(req.params.id);
    const current = id ? await activities.findActivity(db, organizationId, id) : null;
    if (!current) throw new activities.ActivityError("That activity no longer exists.", 404);
    const owner = current.student_id ? toId(current.student_class_id) : toId(current.class_id);
    if (!(await canChange(db, req, res, owner))) throw new activities.ActivityError("You can only change activities for your own classes.", 403);
    // One made for several classes goes from all of them, and only someone who may change every one of them can do that.
    const group = current.batch_key ? await activities.groupOf(db, organizationId, id) : [{ id, classId: owner }];
    const scope = await scopeOf(db, req, res);
    if (group.some((row) => !allows(scope, row.classId))) throw new activities.ActivityError("This activity also covers classes that aren't yours. Ask a manager to delete it.", 403);
    await activities.deleteActivityGroup(db, organizationId, group.map((row) => row.id));
    return {};
  }),
};

// One activity for the classes chosen, or the whole school: every class is checked against the person's
// own scope before anything is written, then all of it is saved in one transaction.
async function saveForClasses(db, req, res, id, body) {
  const organizationId = req.session.organizationId;
  const wholeSchool = body.wholeSchool === true;
  const requested = Array.isArray(body.classIds) ? body.classIds : [];
  const classIds = [];
  for (const value of requested) {
    const classId = toId(value);
    if (!classId || String(value).trim() !== String(classId)) throw new activities.ActivityError("One of those classes isn't valid.");
    if (!classIds.includes(classId)) classIds.push(classId);
  }
  if (wholeSchool && classIds.length) throw new activities.ActivityError("Choose Whole school or classes, not both.");
  if (!wholeSchool && !classIds.length) throw new activities.ActivityError("Choose who the activity is for.");
  if (classIds.length > activities.MAX_CLASSES) throw new activities.ActivityError(`Pick at most ${activities.MAX_CLASSES} classes. To reach everyone, choose Whole school.`);
  const scope = await scopeOf(db, req, res);
  if (wholeSchool && !scope.whole) throw new activities.ActivityError("Only people who run the school can add an activity for everyone.", 403);
  const refused = classIds.filter((classId) => !allows(scope, classId));
  if (refused.length) throw new activities.ActivityError("You can only add activities for your own classes.", 403);
  const activity = activities.readActivity(body);
  const actor = actorOf(req);
  if (id) {
    const current = await activities.findActivity(db, organizationId, id);
    if (!current) throw new activities.ActivityError("That activity no longer exists.", 404);
    if (current.student_id) throw new activities.ActivityError("This activity is for one student. Change it from their class.", 400);
    const group = await activities.groupOf(db, organizationId, id);
    if (group.some((row) => !allows(scope, row.classId))) throw new activities.ActivityError("This activity also covers classes that aren't yours. Ask a manager to change it.", 403);
    return { id: await activities.saveActivityGroup(db, organizationId, actor, group, classIds, activity) };
  }
  // A class that isn't this school's is refused inside the transaction too (nothing is written).
  const studentId = toId(body.studentId);
  if (studentId) {
    if (classIds.length !== 1) throw new activities.ActivityError("Pick one class to add an activity for one student.");
    const student = (await db.query("SELECT 1 FROM students WHERE organization_id = $1 AND student_id = $2 AND class_id = $3", [organizationId, studentId, classIds[0]])).rows[0];
    if (!student) throw new activities.ActivityError("That student isn't in this class.");
    const made = await activities.saveActivityBatch(db, organizationId, actor, [], activity, studentId);
    return { id: made.ids[0], ids: made.ids };
  }
  const made = await activities.saveActivityBatch(db, organizationId, actor, classIds, activity);
  return { id: made.ids[0], ids: made.ids, count: made.ids.length };
}
