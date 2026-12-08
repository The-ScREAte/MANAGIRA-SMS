"use strict";

// The school's rule for closing portal accounts after a student leaves (feature portal_auto_close,
// utils/portalClose.js), and a manager reopening one account on purpose. Everything here answers JSON.
const access = require("../utils/portalAccess");
const portalClose = require("../utils/portalClose");
const { logOrganizationActivity } = require("../utils/activityLog");
const { isManagerSession } = require("../utils/sessionRole");

const who = (req) => {
  const name = `${req.session.firstName || req.session.user?.first_name || ""} ${req.session.lastName || req.session.user?.last_name || ""}`.trim()
    || req.session.user?.email || "A member of staff";
  return { name, id: req.session.user?.user_id || req.session.userId || req.session.organizationId, role: req.session.userRole || req.session.accountType || "User" };
};

// POST /account/portal-close/save  { enabled, months }  (Integrations permission, like the portals' own switches)
async function save(req, res, db) {
  const orgId = Number(req.session.organizationId);
  try {
    if (!orgId || !access.featureOn(orgId) || !(await access.ready(db))) {
      return res.status(404).json({ success: false, message: "This isn't available yet." });
    }
    const months = Number(req.body.months);
    if (!access.MONTH_CHOICES.includes(months)) return res.status(400).json({ success: false, message: "Choose between 1 and 6 months." });
    const enabled = req.body.enabled === true || req.body.enabled === "true" || req.body.enabled === "1" || req.body.enabled === 1;
    const { rows } = await db.query("SELECT student_portal_activated, parent_portal_activated FROM organizations WHERE organization_id = $1", [orgId]);
    const hasParents = await require("../utils/guardianPortalAccess").hasGuardianPortalFeature(db, orgId).catch(() => false);
    if (enabled && !(rows[0] && rows[0].student_portal_activated) && !hasParents) {
      return res.status(400).json({ success: false, message: "Switch on the Student portal or the Parent portal first." });
    }
    const before = await access.settingsFor(db, orgId);
    const after = await portalClose.saveSettings(db, orgId, { enabled, months });
    const actor = who(req);
    logOrganizationActivity({
      organizationId: orgId, userId: actor.id, userName: actor.name, userRole: actor.role,
      actionType: "Updated", moduleName: "Integrations", pagePath: "/account/integrations", recordType: "Integration", recordLabel: "Portal accounts after a student leaves",
      description: after.enabled
        ? `${actor.name} set portal accounts to close ${after.months} month${after.months === 1 ? "" : "s"} after a student leaves.`
        : `${actor.name} turned off closing portal accounts after a student leaves.`,
      changedFields: [
        { field: "enabled", oldValue: String(before.enabled), newValue: String(after.enabled) },
        { field: "months", oldValue: String(before.months), newValue: String(after.months) },
      ],
      ipAddress: req.ip,
    }).catch(() => {});
    // The dates, and the emails to families, are worked out in the background, never in this request.
    portalClose.syncSoon(db, orgId);
    return res.json({ success: true, settings: after, open: await portalClose.openAfterLeaving(db, orgId) });
  } catch (error) {
    console.error("[portalClose.save]", error.message);
    return res.status(500).json({ success: false, message: "That couldn't be saved. Please try again." });
  }
}

// POST /common/studentPortalReopen  { studentId }  (a manager, from the student's page)
async function reopen(req, res, db) {
  const orgId = Number(req.session.organizationId);
  const studentId = Number.parseInt(req.body.studentId, 10);
  try {
    if (!isManagerSession(req.session)) return res.status(403).json({ success: false, error: "Only a manager can reopen a closed portal account." });
    if (!orgId || !Number.isInteger(studentId) || studentId <= 0 || !(await access.ready(db))) {
      return res.status(400).json({ success: false, error: "That student couldn't be found." });
    }
    const found = await db.query("SELECT first_name, last_name FROM students WHERE organization_id = $1 AND student_id = $2", [orgId, studentId]);
    if (!found.rows.length) return res.status(404).json({ success: false, error: "That student couldn't be found." });
    const actor = who(req);
    const done = await portalClose.reopenForStudent(db, { organizationId: orgId, studentId, byName: actor.name });
    if (!done.student && !done.parents) return res.status(409).json({ success: false, error: "Nothing was closed." });
    const name = `${found.rows[0].first_name || ""} ${found.rows[0].last_name || ""}`.trim();
    logOrganizationActivity({
      organizationId: orgId, userId: actor.id, userName: actor.name, userRole: actor.role,
      actionType: "Updated", moduleName: "Students", pagePath: "/common/studentDetails", recordType: "Student", recordId: studentId, recordLabel: name,
      description: `${actor.name} reopened the portal access of ${name}${done.parents ? ` and ${done.parents} parent account${done.parents === 1 ? "" : "s"}` : ""} after it was closed.`,
      changedFields: [{ field: "portal_closed", oldValue: "closed", newValue: "open" }],
      ipAddress: req.ip,
    }).catch(() => {});
    return res.json({ success: true, message: `Portal access reopened for ${name}${done.parents ? ` and ${done.parents} parent${done.parents === 1 ? "" : "s"}` : ""}. It will not close again by itself.` });
  } catch (error) {
    console.error("[portalClose.reopen]", error.message);
    return res.status(500).json({ success: false, error: "That couldn't be reopened. Please try again." });
  }
}

module.exports = { save, reopen };
