// Advanced enrolment (feature advanced_enrolment): setting a new student up in what the school has
// switched on, while they are being added. Add student, the student import and an approved online
// application share this one file.
//
//   - What is offered is decided here, once per page (`optionsFor`): a bus route and stop only while
//     Transportation is on, has a running route and the person holds Rider List; a student portal
//     invitation only while the student portal is on and the person holds Manage Students. What isn't
//     available is simply not drawn.
//   - Nothing is written by hand: a rider goes through `transportation.assignRider`, an invitation through
//     the function the caller gives (`inviteStudent`, the same email the student's page sends).
//   - The student is always saved first. An option that fails never loses the student: it is reported in
//     a plain sentence and can be set later on the student's own pages (`apply`, `summarize`).
//   - A family on the public application can only ASK (`readRequest`): a kind of ride, a pickup area in
//     their own words, a portal login. Staff decide when they approve; nothing is assigned by itself.
const features = require("./shards/features");
const transportation = require("./transportation");

const FEATURE = "advanced_enrolment";
const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });

class AdvancedError extends Error {}

// The kinds of ride a family can say they plan on (the school offers the ones that apply to it).
const RIDES = {
  bus: "School bus",
  carpool: "Carpool",
  family: "A parent or guardian drops them off",
  walk: "Walks or bikes",
};
const PICKUP_MAX = 200;

const plainId = (value) => {
  const text = String(value == null ? "" : value).trim();
  return /^[0-9]{1,9}$/.test(text) && Number(text) > 0 ? Number(text) : null;
};
const yes = (value) => ["1", "true", "on", "yes"].includes(String(value == null ? "" : value).trim().toLowerCase());
const cleanText = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

async function hasRoutes(db, organizationId) {
  try {
    const { rows } = await db.query(
      `SELECT EXISTS (SELECT 1 FROM transport_routes WHERE organization_id = $1 AND COALESCE(route_status, 'active') = 'active') AS ok`,
      [organizationId]
    );
    return Boolean(rows[0] && rows[0].ok);
  } catch (_error) {
    return false;
  }
}

async function transportationOn(db, organizationId) {
  try {
    if (!(await require("./integrationSwitches").isOn(db, organizationId, "transportation"))) return false;
    return Boolean((await transportation.getTransportationIntegrationStatus(db, organizationId)).activated);
  } catch (_error) {
    return false;
  }
}

async function portalIntegrationOn(db, organizationId) {
  try {
    return Boolean((await require("./studentPortal").getStudentPortalIntegrationStatus(db, organizationId)).activated);
  } catch (_error) {
    return false;
  }
}

async function carpoolsOn(db, organizationId) {
  try {
    return Boolean((await require("./carpools").stateFor(db, organizationId)).on);
  } catch (_error) {
    return false;
  }
}

// What this person may set up right now: { bus, portal }. Each is the permission AND the school's switch.
async function permissionsFor(db, req) {
  const organizationId = Number(req && req.session && req.session.organizationId);
  if (!organizationId || !featureOn(organizationId)) return { bus: false, portal: false };
  const { userHasPermission, PERMISSIONS, sessionActor } = require("../middleware/permissionMiddleware");
  const actor = sessionActor(req);
  const [rider, students] = await Promise.all([
    userHasPermission(db, actor, PERMISSIONS.TRANSPORT_STUDENTS),
    userHasPermission(db, actor, PERMISSIONS.MANAGE_STUDENTS),
  ]);
  const isDriver = String(actor.userRole || "").toLowerCase() === "driver";
  const [bus, portal] = await Promise.all([
    rider && !isDriver ? transportationOn(db, organizationId) : false,
    students ? portalIntegrationOn(db, organizationId) : false,
  ]);
  return { bus, portal };
}

// The Advanced part of Add student: null when nothing is available (then no button is drawn).
async function optionsFor(db, req) {
  const organizationId = Number(req && req.session && req.session.organizationId);
  if (!organizationId || !featureOn(organizationId)) return null;
  const can = await permissionsFor(db, req);
  const bus = can.bus ? await hasRoutes(db, organizationId) : false;
  const portal = can.portal;
  if (!bus && !portal) return null;
  const options = { bus, portal, carpoolNote: bus ? await carpoolsOn(db, organizationId) : false, portalOffClasses: [] };
  if (portal) {
    // The classes whose students may not use the portal (Class settings): a small list of ids.
    try {
      const classSettings = require("./classSettings");
      const { rows } = await db.query(`SELECT class_id FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL LIMIT 500`, [organizationId]);
      const byClass = await classSettings.settingsForClasses(db, organizationId, rows.map((row) => row.class_id));
      options.portalOffClasses = rows.map((row) => Number(row.class_id)).filter((id) => byClass.get(id) && byClass.get(id).portal === false);
    } catch (_error) { /* the server checks again when it saves */ }
  }
  return options;
}

// Routes with their stops, for the two selects: only routes that run, this school's only.
async function busData(db, organizationId) {
  const { rows } = await db.query(
    `SELECT r.route_id, r.route_name, r.route_code, s.stop_id, s.stop_name
       FROM transport_routes r
       LEFT JOIN transport_stops s ON s.route_id = r.route_id AND s.organization_id = r.organization_id
      WHERE r.organization_id = $1 AND COALESCE(r.route_status, 'active') = 'active'
      ORDER BY LOWER(r.route_name), r.route_id, s.stop_order, LOWER(s.stop_name)
      LIMIT 5000`,
    [organizationId]
  );
  const routes = [];
  const byId = new Map();
  rows.forEach((row) => {
    let route = byId.get(Number(row.route_id));
    if (!route) {
      route = { id: Number(row.route_id), name: row.route_name || `Route ${row.route_id}`, code: row.route_code || "", stops: [] };
      byId.set(route.id, route);
      routes.push(route);
    }
    if (row.stop_id) route.stops.push({ id: Number(row.stop_id), name: row.stop_name || `Stop ${row.stop_id}` });
  });
  return routes;
}

// What one student's form chose. `get(name)` reads the field for that student.
function readChoices(get) {
  const out = {};
  const routeId = plainId(get("advBusRoute"));
  if (routeId) out.bus = { routeId, stopId: plainId(get("advBusStop")) };
  if (yes(get("advPortalInvite"))) out.portal = true;
  return Object.keys(out).length ? out : null;
}

// Apply what was chosen for saved students. entries: [{ studentId, name, address, choices }].
// ctx: { organizationId, can: { bus, portal }, inviteStudent(studentId), afterBus() }.
// Returns [{ studentId, name, option: "bus" | "portal", ok, message }]; never throws. Buses are placed in one
// statement for everyone; invitations go a few at a time.
async function apply(db, ctx, entries) {
  const results = [];
  const todo = (entries || []).filter((entry) => entry && entry.choices);
  const riders = todo.filter((entry) => entry.choices.bus);
  if (riders.length) {
    let answers;
    try {
      if (!ctx.can.bus) throw new AdvancedError("Transportation isn't switched on for your school, or you don't have access to it");
      answers = await transportation.assignRiders(db, {
        organizationId: ctx.organizationId,
        riders: riders.map((entry) => ({ studentId: entry.studentId, routeId: entry.choices.bus.routeId, stopId: entry.choices.bus.stopId, homeAddress: entry.address })),
      });
      if (answers.some((a) => a.ok)) { try { if (ctx.afterBus) ctx.afterBus(); } catch (_error) { /* the trackers' memory expires on its own */ } }
    } catch (error) {
      answers = riders.map(() => ({ ok: false, message: failureWords(error) }));
    }
    riders.forEach((entry, i) => results.push({ studentId: entry.studentId, name: entry.name, option: "bus", ok: Boolean(answers[i].ok), message: answers[i].ok ? undefined : String(answers[i].message).replace(/\.$/, "") }));
  }
  const invites = todo.filter((entry) => entry.choices.portal);
  const sendOne = async (entry) => {
    try {
      if (!ctx.can.portal) throw new AdvancedError("The student portal isn't switched on for your school, or you don't have access to it");
      await ctx.inviteStudent(entry.studentId);
      results.push({ studentId: entry.studentId, name: entry.name, option: "portal", ok: true });
    } catch (error) {
      results.push({ studentId: entry.studentId, name: entry.name, option: "portal", ok: false, message: failureWords(error) });
    }
  };
  const queue = invites.slice();
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { while (queue.length) await sendOne(queue.shift()); }));
  return results;
}

function failureWords(error) {
  if (error instanceof AdvancedError || error instanceof transportation.RiderError) return String(error.message).replace(/\.$/, "");
  return "something went wrong, so nothing was changed";
}

const WHAT = { bus: "Bus assignment", portal: "The portal invitation" };
const WHERE = { bus: "their Transport tab", portal: "their student page" };

// The sentences a person reads after saving: { success, errors[] }.
function summarize(results) {
  const list = Array.isArray(results) ? results : [];
  const done = { bus: 0, portal: 0 };
  const failed = [];
  list.forEach((r) => { if (r.ok) done[r.option] += 1; else failed.push(r); });
  const parts = [];
  if (done.bus) parts.push(`${done.bus} ${done.bus === 1 ? "student" : "students"} put on a bus.`);
  if (done.portal) parts.push(`${done.portal === 1 ? "1 portal invitation" : `${done.portal} portal invitations`} sent.`);
  const errors = failed.slice(0, 3).map((r) => `${r.name || "The student"} was added. ${WHAT[r.option]} didn't go through: ${r.message}. You can set it on ${WHERE[r.option]}.`);
  if (failed.length > 3) errors.push(`${failed.length - 3} more ${failed.length - 3 === 1 ? "student" : "students"} were added, but their extras didn't go through. Check their student pages.`);
  return { success: parts.join(" "), errors };
}

// ---- the online application ----

// Which optional questions this school's application asks: { transport, portal, rides: [keys] }, or null.
// A question is asked only while the school turned it on AND the thing exists for the school.
async function asksFor(db, organizationId) {
  const id = Number(organizationId);
  if (!id || !featureOn(id)) return null;
  let saved = {};
  try {
    const { rows } = await db.query(`SELECT to_jsonb(o)->'admission_asks' AS asks FROM organizations o WHERE organization_id = $1`, [id]);
    saved = (rows[0] && rows[0].asks && typeof rows[0].asks === "object") ? rows[0].asks : {};
  } catch (_error) { saved = {}; }
  const [bus, carpool, portal] = await Promise.all([
    saved.transport ? transportationOn(db, id) : false,
    saved.transport ? carpoolsOn(db, id) : false,
    saved.portal ? portalIntegrationOn(db, id) : false,
  ]);
  const transport = Boolean(saved.transport && (bus || carpool));
  const out = {
    transport,
    portal: Boolean(saved.portal && portal),
    rides: transport ? ["bus", "carpool", "family", "walk"].filter((key) => (key === "bus" ? bus : key === "carpool" ? carpool : true)) : [],
  };
  return out.transport || out.portal ? out : null;
}

// What the school can switch on in Admission settings: { transport, portal } (what exists for it).
async function askChoices(db, organizationId) {
  const id = Number(organizationId);
  if (!id || !featureOn(id)) return null;
  const [bus, carpool, portal] = await Promise.all([transportationOn(db, id), carpoolsOn(db, id), portalIntegrationOn(db, id)]);
  let saved = {};
  try {
    const { rows } = await db.query(`SELECT to_jsonb(o)->'admission_asks' AS asks FROM organizations o WHERE organization_id = $1`, [id]);
    saved = (rows[0] && rows[0].asks && typeof rows[0].asks === "object") ? rows[0].asks : {};
  } catch (_error) { saved = {}; }
  const available = { transport: bus || carpool, portal };
  if (!available.transport && !available.portal) return null;
  return { available, saved: { transport: Boolean(saved.transport), portal: Boolean(saved.portal) } };
}

async function saveAsk(db, organizationId, key, on) {
  if (!["transport", "portal"].includes(key)) throw new AdvancedError("Unknown question.");
  const { rows } = await db.query(
    `UPDATE organizations SET admission_asks = COALESCE(admission_asks, '{}'::jsonb) || jsonb_build_object($2::text, $3::boolean)
      WHERE organization_id = $1 RETURNING admission_asks`,
    [organizationId, key, Boolean(on)]
  );
  return rows[0] ? rows[0].admission_asks : null;
}

// What a visitor sent, cleaned: { ride, pickup, portal } or null. Only what the school asks.
function readRequest(body, asks) {
  if (!asks) return null;
  const out = {};
  if (asks.transport) {
    const ride = String((body && body.advRide) || "").trim();
    if (asks.rides.includes(ride)) {
      out.ride = ride;
      const pickup = cleanText(body && body.advPickup, PICKUP_MAX);
      if (ride === "bus" && pickup) out.pickup = pickup;
    }
  }
  if (asks.portal && yes(body && body.advPortal)) out.portal = true;
  return Object.keys(out).length ? out : null;
}

// For the staff reviewing an application: [{ label, text }].
function describeRequest(request) {
  if (!request || typeof request !== "object") return [];
  const lines = [];
  if (RIDES[request.ride]) lines.push({ key: "ride", label: "Getting to school", text: RIDES[request.ride] });
  if (request.pickup) lines.push({ key: "pickup", label: "Pickup area", text: cleanText(request.pickup, PICKUP_MAX) });
  if (request.portal) lines.push({ key: "portal", label: "Student portal", text: "Would like a login" });
  return lines;
}

// ---- the student import (Add student's Import: a file fills the forms, the person reviews, then saves) ----

// The optional columns an import may carry, for what this school has: { bus, portal } from `optionsFor`.
const IMPORT_COLUMNS = {
  route: ["Bus Route", "Route", "Bus", "School Bus Route", "Transport Route"],
  stop: ["Bus Stop", "Stop", "Pickup Stop", "Pick-up Stop", "Bus Pickup Stop"],
  portal: ["Student Portal Invite", "Student Portal Invitation", "Portal Invite", "Send Portal Invite", "Invite To Student Portal", "Student Portal"],
};
const importHeaders = (options) => [
  ...(options && options.bus ? ["Bus Route", "Bus Stop"] : []),
  ...(options && options.portal ? ["Student Portal Invite"] : []),
];

const squash = (value) => String(value == null ? "" : value).toLowerCase().replace(/\s+/g, " ").trim();
const yesNo = (value) => {
  const v = squash(value);
  if (["yes", "y", "true", "1", "on"].includes(v)) return true;
  if (["no", "n", "false", "0", "off", ""].includes(v)) return false;
  return null;
};

// Turns what the file's columns said (student.advancedRaw: { route, stop, portal }) into choices the form can show
// (student.advanced: { routeId, stopId, portal, flagged }) row by row. A route or stop that isn't the school's, or an
// invitation with no email to go to, is left out and listed as a cell to check; the student is still imported.
function resolveImportRows(students, options, routes) {
  const byName = new Map();
  (routes || []).forEach((route) => { byName.set(squash(route.name), route); if (route.code) byName.set(squash(route.code), route); });
  let used = 0;
  (students || []).forEach((student) => {
    const raw = student && student.advancedRaw;
    if (!student) return;
    delete student.advancedRaw;
    if (!raw) return;
    const out = {};
    const flagged = [];
    const issues = student.customIssues || (student.customIssues = []);
    const issue = (label, rawValue, reason, key) => { issues.push({ fieldId: "adv", label, raw: rawValue, reason }); if (key && !flagged.includes(key)) flagged.push(key); };
    if (options && options.bus && (raw.route || raw.stop)) {
      const route = raw.route ? byName.get(squash(raw.route)) : null;
      if (!raw.route) issue("Bus stop", raw.stop, "needs a bus route as well", "bus");
      else if (!route) issue("Bus route", raw.route, "isn't one of your routes", "bus");
      else {
        out.routeId = route.id;
        if (raw.stop) {
          const stop = route.stops.filter((s) => squash(s.name) === squash(raw.stop))[0];
          if (stop) out.stopId = stop.id;
          else issue("Bus stop", raw.stop, `isn't a stop on ${route.name}`, "bus");
        }
      }
    }
    if (options && options.portal && String(raw.portal || "").trim()) {
      const wants = yesNo(raw.portal);
      if (wants === null) issue("Student portal invite", raw.portal, "use Yes or No", "portal");
      else if (wants) {
        if (!String(student.studentEmail || "").trim()) issue("Student portal invite", raw.portal, "needs the student's email", "portal");
        else out.portal = true;
      }
    }
    if (out.routeId || out.portal || flagged.length) { out.flagged = flagged; student.advanced = out; used += 1; }
  });
  return used;
}

module.exports = {
  IMPORT_COLUMNS, importHeaders, resolveImportRows, squash,
  FEATURE, RIDES, PICKUP_MAX, AdvancedError, featureOn,
  permissionsFor, optionsFor, busData, readChoices, apply, summarize,
  asksFor, askChoices, saveAsk, readRequest, describeRequest,
  plainId, cleanText,
};
