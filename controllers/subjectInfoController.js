"use strict";

// The info icon beside a subject's name (feature subject_descriptions, utils/subjectDescriptions.js): one small answer per door.
//   /subject-info/staff/:id      any signed-in member of staff of the school (and whether they may edit it)
//   /subject-info/guardian/:id   a parent, only a subject of one of their own children's classes
//   /subject-info/student/:id    a student, only a subject of their own class
//   /subject-info/public/:id     a visitor of the online admission form, only a subject of a class the form lists
// plus the editor's two staff routes (edit.json, save). Every answer is for ONE school (the session's, or for a visitor the
// school whose form they are on) and carries nothing but the subject's name and its sanitized description.
const db = require("../config/db");
const descriptions = require("../utils/subjectDescriptions");
const classScope = require("../utils/classScope");
const { userHasPermission, sessionActor, PERMISSIONS } = require("../middleware/permissionMiddleware");
const { logOrganizationActivity } = require("../utils/activityLog");

const orgOf = (req) => Number(req.session && req.session.organizationId);
const userIdOf = (req) => Number((req.session && (req.session.userId || (req.session.user && req.session.user.user_id))) || 0) || 0;
const idOf = (value) => classScope.idOf(value);

function answer(res, subject, { cache }) {
  if (!subject) return res.status(404).json({ success: false, message: "No description." });
  res.set("Cache-Control", cache);
  return res.json({ success: true, id: subject.id, name: subject.name, html: subject.html, canEdit: Boolean(subject.canEdit) });
}

// Whether this person may edit the description of the subject (everywhere = every class that has it).
// Manage Classes & Subjects (managers, the school's own account): any subject of the school, by name. A teacher: a subject of
// their own class scope, that one subject only. Supervisors, drivers and everyone else: no.
async function editRight(req, subjectId) {
  const organizationId = orgOf(req);
  const row = (await db.query("SELECT subject_id, subject_name, class_id FROM subjects WHERE subject_id = $1 AND organization_id = $2", [subjectId, organizationId])).rows[0];
  if (!row) return null;
  if (await userHasPermission(db, sessionActor(req), PERMISSIONS.MANAGE_CLASSES_SUBJECTS)) return { row, everywhere: true };
  const scope = await classScope.teacherScope(db, req);
  if (scope && (await classScope.withinScope(db, organizationId, scope, { classId: Number(row.class_id), subjectId }))) return { row, everywhere: false };
  return null;
}

function readOnly(door, personOf) {
  return async (req, res) => {
    try {
      const organizationId = door === "public" ? idOf(req.query.organizationId || (req.schoolDetails && req.schoolDetails.organization_id)) : orgOf(req);
      const subjectId = idOf(req.params.id);
      const personId = personOf ? personOf(req) : null;
      const subject = organizationId && subjectId ? await descriptions.describe(db, { door, organizationId, subjectId, personId }) : null;
      if (subject && door === "staff") subject.canEdit = Boolean(await editRight(req, subjectId));
      return answer(res, subject, { cache: door === "staff" ? "private, no-store" : door === "public" ? "public, max-age=60" : "private, max-age=60" });
    } catch (error) {
      console.error("[SubjectInfo]", error.message);
      return res.status(500).json({ success: false, message: "The description couldn't load." });
    }
  };
}

module.exports = {
  staff: readOnly("staff"),
  guardian: readOnly("guardian", (req) => Number(req.session.guardianId)),
  student: readOnly("student", (req) => Number(req.session.studentId)),
  publicDoor: readOnly("public"),

  // The editor opens with the text as it is now (it may be empty: this is also how a description is first written).
  edit: async (req, res) => {
    try {
      const organizationId = orgOf(req);
      if (!descriptions.featureOn(organizationId)) return res.status(404).json({ success: false, message: "Not available." });
      const subjectId = idOf(req.query.subjectId);
      const right = subjectId ? await editRight(req, subjectId) : null;
      if (!right) return res.status(403).json({ success: false, message: "You can edit the description of the subjects you teach." });
      const found = (await descriptions.forSubjects(db, organizationId, [subjectId])).get(subjectId);
      res.set("Cache-Control", "private, no-store");
      return res.json({ success: true, id: subjectId, name: right.row.subject_name, html: found ? found.html : "", everywhere: right.everywhere, limit: descriptions.LIMIT });
    } catch (error) {
      console.error("[SubjectInfo]", error.message);
      return res.status(500).json({ success: false, message: "The description couldn't load." });
    }
  },

  save: async (req, res) => {
    try {
      const organizationId = orgOf(req);
      if (!descriptions.featureOn(organizationId)) return res.status(404).json({ success: false, message: "Not available." });
      const subjectId = idOf((req.body || {}).subjectId);
      const right = subjectId ? await editRight(req, subjectId) : null;
      if (!right) return res.status(403).json({ success: false, message: "You can edit the description of the subjects you teach." });
      const changed = await descriptions.save(db, {
        organizationId, subjectIds: [subjectId], subjectKey: right.row.subject_name, html: (req.body || {}).html, everywhere: right.everywhere,
      });
      const who = [req.session.firstName, req.session.lastName].filter(Boolean).join(" ").trim() || (req.session.user && req.session.user.email) || "A member of staff";
      logOrganizationActivity({
        organizationId, userId: userIdOf(req) || null, userName: who, userRole: (req.session && req.session.userRole) || null,
        actionType: "Updated", moduleName: "Classes & subjects", pagePath: "/subject-info", recordType: "Subject", recordId: String(subjectId),
        recordLabel: right.row.subject_name, description: `${who} updated the description of ${right.row.subject_name}`, changedFields: [], ipAddress: req.ip,
      }, db).catch((error) => console.error("[SubjectInfo] activity log:", error.message));
      return res.json({ success: true, changed });
    } catch (error) {
      if (error instanceof descriptions.SubjectDescriptionError) return res.status(error.status || 400).json({ success: false, message: error.message });
      console.error("[SubjectInfo]", error.message);
      return res.status(500).json({ success: false, message: "The description couldn't be saved. Try again." });
    }
  },
};
