"use strict";

// Who may use the shared "send to families" endpoints (/account/messaging/resolve, broadcast,
// resend, sentStatus, saveContacts). They sit behind a page's own button (report cards, transcripts,
// an announcement or event, a transport notice), so each answers to that page's permission: being
// signed in is not enough. A teacher also keeps to the classes and students they teach.
const { userHasPermission, sessionActor, PERMISSIONS } = require("../middleware/permissionMiddleware");
const classScope = require("./classScope");

const deny = (res, status, message) => res.status(status).json({ success: false, message });

async function holds(db, req, has, ...keys) {
  const actor = sessionActor(req);
  for (const key of keys) {
    // eslint-disable-next-line no-await-in-loop
    if (await has(db, actor, key).catch(() => false)) return true;
  }
  return false;
}

// kind: "context" reads the context from the body; "report" is always about report cards.
function messagingGate(db, kind = "context", { hasPermission = userHasPermission } = {}) {
  const can = (req, ...keys) => holds(db, req, hasPermission, ...keys);
  return async (req, res, next) => {
    try {
      const organizationId = Number(req.session && req.session.organizationId);
      if (!organizationId) return deny(res, 401, "Not authenticated.");
      const body = req.body || {};
      const context = kind === "report" || kind === "contacts" ? "report" : String(body.context || "").toLowerCase();
      let allowed = false;
      if (context === "report") allowed = await can(req, PERMISSIONS.REPORTS_TERMINAL);
      else if (context === "transcript") allowed = await can(req, PERMISSIONS.GENERATE_TRANSCRIPTS);
      else if (context === "announcement") allowed = await can(req, PERMISSIONS.MAILROOM, PERMISSIONS.EVENTS_ANNOUNCEMENTS);
      else if (context === "event") allowed = await can(req, PERMISSIONS.MAILROOM, PERMISSIONS.EVENTS_EVENTS);
      else if (context === "transportation") allowed = await can(req, PERMISSIONS.MAILROOM, PERMISSIONS.MANAGE_TRANSPORTATION);
      else return deny(res, 400, "Unsupported recipient scope.");
      if (!allowed) return deny(res, 403, "You do not have permission to send this.");

      if (kind === "contacts") {
        // Contacts saved from the report-card sender name their student in each change.
        const scope = await classScope.teacherScope(db, req);
        const ids = (Array.isArray(body.changes) ? body.changes : []).map((c) => Number(c && c.studentId)).filter((id) => id > 0);
        const known = ids.length ? await db.query("SELECT student_id FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[])", [organizationId, ids]) : { rows: [] };
        const inSchool = new Set(known.rows.map((r) => Number(r.student_id)));
        if (ids.some((id) => !inSchool.has(id))) return deny(res, 404, "Student not found.");
        if (scope && ids.length) {
          const inClass = await classScope.studentsInClasses(db, organizationId, ids, scope.classes);
          if (ids.some((id) => !inClass.has(id))) return deny(res, 403, "You can only change contacts for students in your classes.");
        }
        return next();
      }
      if (context === "report") {
        const classId = Number(body.classId || 0);
        if (classId) {
          const owned = await db.query("SELECT 1 FROM classes WHERE class_id = $1 AND organization_id = $2", [classId, organizationId]);
          if (!owned.rows.length) return deny(res, 404, "Class not found.");
        }
        // A teacher: their own classes, and only students who are in them.
        const scope = await classScope.teacherScope(db, req);
        if (scope) {
          if (!classId || !scope.classes.has(classId)) return deny(res, 403, "You can only send for the classes you teach.");
          const raw = Array.isArray(body.studentIds) ? body.studentIds : String(body.studentIds || "").split(",");
          const ids = [...raw, body.studentId].filter((v) => v !== undefined && v !== null && String(v).trim() !== "").map(Number);
          if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return deny(res, 400, "Missing report selection.");
          const termId = Number(body.termId || 0) || null;
          const inClass = await classScope.studentsInClasses(db, organizationId, ids, [classId], termId);
          if (ids.some((id) => !inClass.has(id))) return deny(res, 403, "You can only send for students in your classes.");
        }
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = { messagingGate };
