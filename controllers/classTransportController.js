"use strict";

// The class workspace's Transportation tab data (feature class_transport_tabs): GET
// /transportation/class/:classId/people.json?termId=&tab=bus|carpool. The router already refuses everything
// while Transportation is switched off; carpools add their own switch. Who may see a class is the
// carpool class page's rule (a teacher only their own classes, drivers never).
const classTransport = require("../utils/classTransport");
const carpools = require("../utils/carpools");
const features = require("../utils/shards/features");

const toId = (value) => {
  const raw = String(Array.isArray(value) ? value[0] : (value ?? "")).trim();
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

async function people(req, res, db) {
  res.set("Cache-Control", "private, no-store");
  try {
    const organizationId = Number(req.session.organizationId);
    const classId = toId(req.params.classId);
    const termId = toId(req.query.termId);
    const tab = req.query.tab === "carpool" ? "carpool" : req.query.tab === "bus" ? "bus" : null;
    if (!features.isOn("class_transport_tabs", { organizationId })) return res.status(404).json({ success: false, message: "Not available." });
    if (!classId || !termId || !tab) return res.status(400).json({ success: false, message: "That page can't be shown." });
    if (!(await require("./carpoolController").staffSeesClass(db, req, classId))) {
      return res.status(403).json({ success: false, message: "You can only see your own classes." });
    }
    // The class's own Class menu (Class settings): Transportation, and each of School bus and Carpool, can be off for this class.
    // Nothing is changed or deleted; the page just answers with a sentence.
    const carpoolOn = await carpools.stateFor(db, organizationId).then((state) => state.on).catch(() => false);
    const settings = await require("../utils/classSettings").settingsFor(db, organizationId, classId, { raw: true });
    const shown = require("../utils/classSettings").transportShown(settings, { bus: true, carpool: carpoolOn });
    if (settings.transportTab === false) return res.status(403).json({ success: false, off: true, message: "Transportation is off for this class. Turn it on in Class settings." });
    if (tab === "bus" && !shown.bus) return res.status(403).json({ success: false, off: true, message: "The School bus tab is off for this class. Turn it on in Class settings." });
    if (tab === "carpool" && carpoolOn && !shown.carpool) return res.status(403).json({ success: false, off: true, message: "The Carpool tab is off for this class. Turn it on in Class settings." });
    const displayName = typeof res.locals.formatDisplayName === "function"
      ? res.locals.formatDisplayName
      : (person) => [person.first_name, person.last_name].filter(Boolean).join(" ").trim();
    if (tab === "carpool") {
      if (!carpoolOn) return res.json({ success: true, tab, enabled: false });
      // A carpool's meeting points show only to staff who hold Carpools, as they do on the school's own carpool list.
      const perms = require("../middleware/permissionMiddleware");
      const canPins = await perms.userHasPermission(db, perms.sessionActor(req), perms.PERMISSIONS.TRANSPORT_CARPOOLS).catch(() => false);
      const data = await classTransport.carpoolTab(db, organizationId, classId, termId, { displayName, canPins });
      return res.json({ success: true, tab, enabled: true, ...withPhotos(res, data) });
    }
    const data = await classTransport.busTab(db, organizationId, classId, termId, { displayName });
    return res.json({ success: true, tab, enabled: true, ...withPhotos(res, data) });
  } catch (error) {
    console.error("[ClassTransport]", error.message);
    return res.status(500).json({ success: false, message: "We couldn't load this. Try again." });
  }
}

// A stored picture reaches the page only through the image route, never as a storage address.
function withPhotos(res, data) {
  const url = typeof res.locals.publicImageUrl === "function" ? res.locals.publicImageUrl : null;
  const fix = (row) => { if (row && "image" in row) { row.image = row.image && url ? url(row.image, { width: 64 }) : ""; } return row; };
  (data.riders || []).forEach(fix);
  (data.students || []).forEach(fix);
  return data;
}

module.exports = { people };
