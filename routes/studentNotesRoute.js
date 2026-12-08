// Student notes (utils/studentNotes.js, feature student_notes): the student page's Notes tab and its add / edit drawer.
// The same door as the student page (Manage Students; a teacher or supervisor only for students of their own classes).
// Writing needs Edit Students or leading the student's class; only a note's author or a manager changes or removes it;
// managers-only notes are read by managers and supervisors. Parents, students and drivers never get here.
const express = require("express");
const db = require("../config/db");
const { isAuthenticated } = require("../middleware/middleware");
const checkFeatureAccess = require("../middleware/checkFeatureAccess");
const { requirePermission, PERMISSIONS } = require("../middleware/permissionMiddleware");
const notes = require("../utils/studentNotes");
const { logOrganizationActivity } = require("../utils/activityLog");

const router = express.Router();
const door = [checkFeatureAccess, isAuthenticated, requirePermission(PERMISSIONS.MANAGE_STUDENTS)];
const json = express.json({ limit: "300kb" });
const toId = (value) => {
  const raw = String(value ?? "").trim();
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const orgOf = (req) => Number(req.session && req.session.organizationId);
const fail = (res, status, message) => res.status(status).json({ success: false, error: message });
const noStore = (res) => res.set("Cache-Control", "private, no-store");

// The student, when this person may open them and the feature and table are there; else answers and returns null.
async function studentFor(req, res) {
  if (!notes.featureOn(orgOf(req))) { fail(res, 404, "Notes aren't available."); return null; }
  if (!(await notes.ready(db))) { fail(res, 503, "Notes are still being set up for your school. Try again later."); return null; }
  const studentId = toId(req.params.studentId);
  const { rows } = studentId
    ? await db.query("SELECT student_id, class_id, first_name, last_name FROM students WHERE student_id = $1 AND organization_id = $2", [studentId, orgOf(req)])
    : { rows: [] };
  if (!rows[0] || !(await notes.sameStudent(db, req, studentId))) { fail(res, 404, "That student wasn't found."); return null; }
  return rows[0];
}
const handle = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (error) {
    console.error("[StudentNotes]", error.message);
    if (!res.headersSent) fail(res, error && error.code === "57014" ? 503 : 500, "Something went wrong. Try again.");
  }
};
function log(req, { action, student, note, description }) {
  const who = notes.actorOf(req);
  logOrganizationActivity({
    organizationId: orgOf(req), userId: Number((req.session.user && req.session.user.user_id) || req.session.userId) || null, userName: who.name,
    userRole: (req.session && req.session.userRole) || null, actionType: action, moduleName: "Student notes", pagePath: "/common/student-notes",
    recordType: "Student note", recordId: String(note.id), recordLabel: `${student.first_name} ${student.last_name}`.trim(), description: description.replace("{who}", who.name),
    changedFields: [], ipAddress: req.ip,
  }, db).catch((error) => console.error("[StudentNotes] activity log:", error.message));
}

const bodyOfRequest = (req) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  let visibility = b.visibility === "managers" ? "managers" : "staff";
  if (visibility === "managers" && !notes.seesManagersOnly(req)) visibility = "staff"; // only managers and supervisors keep a note to managers
  return { bodyHtml: String(b.bodyHtml || ""), title: b.title, visibility, pinned: b.pinned === true };
};

// The list the Notes tab draws: pinned first, then the newest; a few at a time.
router.get("/:studentId(\\d+)/list.json", ...door, handle(async (req, res) => {
  const student = await studentFor(req, res);
  if (!student) return;
  const manager = notes.seesManagersOnly(req);
  const [page, write] = await Promise.all([
    notes.listFor(db, { orgId: orgOf(req), studentId: student.student_id, manager, limit: Number(req.query.limit) || notes.PAGE, offset: Number(req.query.offset) || 0, req }),
    notes.canWrite(db, req, student),
  ]);
  noStore(res);
  return res.json({ success: true, ...page, canWrite: write, canSetManagers: manager });
}));

// The drawer's form: a new note, or one note.
async function renderForm(req, res, noteRow) {
  const student = await studentFor(req, res);
  if (!student) return;
  if (!(await notes.canWrite(db, req, student))) return res.status(403).send("You can't add notes for this student.");
  let note = null;
  if (noteRow !== null) {
    const row = await notes.findOne(db, orgOf(req), student.student_id, toId(req.params.noteId));
    if (!row || (row.visibility === "managers" && !notes.seesManagersOnly(req))) return res.status(404).send("That note wasn't found.");
    if (!notes.canChange(req, row)) return res.status(403).send("Only the author or a manager can change this note.");
    note = notes.present(row, req);
  }
  noStore(res);
  return res.render("common/studentNoteForm", {
    title: note ? "Edit note" : "Add note", hideGlobalHeader: true, hideGlobalFooter: true, hideGlobalChatbot: true,
    student, note, canSetManagers: notes.seesManagersOnly(req), drawerId: String(req.query.drawerId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40),
    limits: notes.LIMITS, messages: [],
  });
}
router.get("/:studentId(\\d+)/new", ...door, handle((req, res) => renderForm(req, res, null)));
router.get("/:studentId(\\d+)/:noteId(\\d+)/edit", ...door, handle((req, res) => renderForm(req, res, true)));

router.post("/:studentId(\\d+)", ...door, json, handle(async (req, res) => {
  const student = await studentFor(req, res);
  if (!student) return;
  if (!(await notes.canWrite(db, req, student))) return fail(res, 403, "You can't add notes for this student.");
  const input = bodyOfRequest(req);
  if (!notes.bodyOf({ bodyHtml: input.bodyHtml })) return fail(res, 400, "Write something in the note first.");
  const actor = notes.actorOf(req);
  const saved = await notes.addNote(db, { orgId: orgOf(req), studentId: student.student_id, ...input, source: "staff", createdBy: actor.id, createdByName: actor.name });
  if (!saved) return fail(res, 400, "The note couldn't be saved.");
  if (saved.error) return fail(res, 400, saved.error);
  log(req, { action: "Created", student, note: saved, description: `{who} added a note for ${student.first_name} ${student.last_name}` });
  noStore(res);
  return res.json({ success: true, note: { ...saved, canChange: true } });
}));

async function ownedNote(req, res) {
  const student = await studentFor(req, res);
  if (!student) return {};
  const row = await notes.findOne(db, orgOf(req), student.student_id, toId(req.params.noteId));
  if (!row || (row.visibility === "managers" && !notes.seesManagersOnly(req))) { fail(res, 404, "That note wasn't found."); return {}; }
  if (!(await notes.canWrite(db, req, student)) || !notes.canChange(req, row)) { fail(res, 403, "Only the author or a manager can change this note."); return {}; }
  return { student, row };
}

router.post("/:studentId(\\d+)/:noteId(\\d+)", ...door, json, handle(async (req, res) => {
  const { student, row } = await ownedNote(req, res);
  if (!row) return;
  const input = bodyOfRequest(req);
  const saved = await notes.updateNote(db, { orgId: orgOf(req), studentId: student.student_id, id: Number(row.id), ...input, pinned: undefined, updatedBy: notes.actorOf(req).id });
  if (saved.error) return fail(res, 400, saved.error);
  log(req, { action: "Updated", student, note: saved.note, description: `{who} edited a note for ${student.first_name} ${student.last_name}` });
  noStore(res);
  return res.json({ success: true, note: { ...saved.note, canChange: true } });
}));

router.post("/:studentId(\\d+)/:noteId(\\d+)/pin", ...door, json, handle(async (req, res) => {
  const { student, row } = await ownedNote(req, res);
  if (!row) return;
  const pinned = req.body && req.body.pinned === true;
  await notes.setPinned(db, orgOf(req), student.student_id, Number(row.id), pinned);
  log(req, { action: pinned ? "Pinned" : "Unpinned", student, note: { id: row.id }, description: `{who} ${pinned ? "pinned" : "unpinned"} a note for ${student.first_name} ${student.last_name}` });
  noStore(res);
  return res.json({ success: true, pinned });
}));

router.post("/:studentId(\\d+)/:noteId(\\d+)/delete", ...door, json, handle(async (req, res) => {
  const { student, row } = await ownedNote(req, res);
  if (!row) return;
  await notes.removeNote(db, orgOf(req), student.student_id, Number(row.id));
  log(req, { action: "Deleted", student, note: { id: row.id }, description: `{who} deleted a note for ${student.first_name} ${student.last_name}` });
  noStore(res);
  return res.json({ success: true });
}));

module.exports = router;
