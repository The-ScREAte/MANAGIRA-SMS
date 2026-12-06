"use strict";

// School carpools (feature transport_carpools). Parents organise a carpool for their own children,
// the school switches it on, sees every carpool and can suspend one. Nothing here is a transport
// service: Managira connects families, records who drives and shows the school. Rules kept here:
//   - only parents linked to a child through guardian_students create, join or drive;
//   - a home address never exists: a carpool has meeting points (exact only for its members) and a
//     neighbourhood label (what other families see); a phone shows only to accepted members who chose to share it;
//   - one effective ride answer per child, day and direction (`ridesFor`): bus, carpool, parent or walking,
//     so a child is never on a bus and in a carpool for the same ride;
//   - every date is the school's own day (utils/schoolTime.js), never the server's.
// Until database/migrations/2027-03-02_carpools.sql has run, `ready()` is false and nothing here does anything.
const { BoundedMap } = require("./boundedMap");
const features = require("./shards/features");
const schoolTime = require("./schoolTime");

const FEATURE = "transport_carpools";
const MODES = ["off", "families", "approval"];
const DIRECTIONS = ["am", "pm"];
const RIDE_MODES = ["bus", "carpool", "parent", "walking"];
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_LABEL = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_CARPOOLS_PER_PARENT = 6;
const MAX_MEMBERS = 12;

const DEFAULT_CONSENT = [
  "Managira and the school do not screen, insure or supervise drivers, and they do not arrange or run this carpool. Families organise it themselves and decide who drives their children.",
  "By continuing I confirm that: I hold a valid driver's licence and insurance if I drive; every child rides in the seat belt, car seat or booster the law requires; I will not use my phone while driving; and I choose which families I share rides with.",
  "I agree to share my first name with the carpool, and my phone number only if I choose to. My home address is never shared. The school may pause or suspend a carpool or a member.",
].join("\n\n");

class CarpoolError extends Error {
  constructor(message, status = 400, code = null, extra = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// ── Small helpers ────────────────────────────────────────────────

const toId = (value) => {
  const raw = String(Array.isArray(value) ? value[0] : (value ?? "")).trim();
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const idList = (value, max = 20) => [...new Set((Array.isArray(value) ? value : [value]).map(toId).filter(Boolean))].slice(0, max);
// Plain text: control characters out, spaces collapsed, cut to length. It is printed with textContent / <%= %> everywhere.
const clean = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const cleanBlock = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const directionOf = (value) => (DIRECTIONS.includes(String(value || "").toLowerCase()) ? String(value).toLowerCase() : null);
const weekdayOfKey = (dayKey) => { const d = new Date(`${dayKey}T12:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; };
const initial = (last) => (String(last || "").trim()[0] ? `${String(last).trim()[0].toUpperCase()}.` : "");
const firstAndInitial = (first, last) => [clean(first, 40), initial(last)].filter(Boolean).join(" ") || "A parent";
const fullName = (first, last) => [first, last].filter(Boolean).join(" ").trim();
const round4 = (value) => Math.round(Number(value) * 1e4) / 1e4;

function coordinates(lat, lng) {
  if (lat === null || lat === undefined || lat === "" || lng === null || lng === undefined || lng === "") return null;
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { lat: round4(a), lng: round4(b) };
}

// Where to open a meeting point in a navigation app. Only ever built for members.
function navLinks(lat, lng) {
  const point = coordinates(lat, lng);
  if (!point) return null;
  const at = `${point.lat},${point.lng}`;
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${at}&travelmode=driving&dir_action=navigate`,
    apple: `https://maps.apple.com/?daddr=${at}&dirflg=d`,
    waze: `https://waze.com/ul?ll=${at}&navigate=yes`,
  };
}
// One Google Maps link through up to three stops (the phone limit), ending at the last one.
function routeLink(points) {
  const list = (points || []).map((p) => coordinates(p.lat, p.lng)).filter(Boolean);
  if (list.length < 2) return null;
  const last = list[list.length - 1];
  const waypoints = list.slice(0, -1).slice(0, 3).map((p) => `${p.lat},${p.lng}`).join("|");
  return `https://www.google.com/maps/dir/?api=1&destination=${last.lat},${last.lng}&waypoints=${encodeURIComponent(waypoints)}&travelmode=driving&dir_action=navigate`;
}

// Notices go out in the background (the tap's answer never waits for them); `idle()` lets a test wait for them.
const pending = new Set();
function background(work, label = "notice") {
  const task = Promise.resolve(work).catch((error) => console.warn(`[Carpools] ${label}:`, error.message)).finally(() => pending.delete(task));
  pending.add(task);
  return task;
}
// A change to who rides makes the bus driver's shared list read again.
const touchBus = (organizationId) => { try { require("./transportBoarding").forgetSchool(organizationId); } catch (_error) { /* nothing cached */ } };
const idle = async () => { while (pending.size) await Promise.all([...pending]); };

// A transaction on a pool, or the same client when the caller is already inside one (tests).
async function tx(db, work) {
  if (typeof db.release === "function" || typeof db.connect !== "function") return work(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// ── Is it on, and what the school chose ──────────────────────────

let readyState = { ok: false, until: 0 };
async function ready(db) {
  if (Date.now() < readyState.until) return readyState.ok;
  try {
    const { rows } = await db.query("SELECT (to_regclass('carpools') IS NOT NULL AND to_regclass('transport_ride_answers') IS NOT NULL AND to_regclass('carpool_settings') IS NOT NULL) AS ok");
    const ok = rows[0] && rows[0].ok === true;
    readyState = { ok, until: Date.now() + (ok ? 5 * 60000 : 20000) };
  } catch (_error) {
    // A busy database never decides this: keep the last answer and ask again soon.
    readyState = { ok: readyState.ok, until: Date.now() + 5000 };
  }
  return readyState.ok;
}
const resetReady = () => { readyState = { ok: false, until: 0 }; settingsCache.clear(); };

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) || null });

const DEFAULT_SETTINGS = Object.freeze({
  mode: "off", approvedDriversOnly: false, allowLocation: false, finderScope: "school",
  consentText: DEFAULT_CONSENT, consentVersion: 1, isDefault: true,
});
const settingsCache = new BoundedMap(2000);
async function settingsFor(db, organizationId) {
  const id = Number(organizationId);
  const hit = settingsCache.get(id);
  if (hit && Date.now() - hit.at < 15000) return hit.value;
  let value = { ...DEFAULT_SETTINGS };
  if (await ready(db)) {
    const { rows } = await db.query("SELECT * FROM carpool_settings WHERE organization_id = $1", [id]);
    if (rows[0]) {
      value = {
        mode: MODES.includes(rows[0].mode) ? rows[0].mode : "off",
        approvedDriversOnly: rows[0].approved_drivers_only === true,
        allowLocation: rows[0].allow_location === true,
        finderScope: rows[0].finder_scope === "class" ? "class" : "school",
        consentText: rows[0].consent_text || DEFAULT_CONSENT,
        consentVersion: Number(rows[0].consent_version) || 1,
        isDefault: false,
      };
    }
  }
  settingsCache.set(id, { at: Date.now(), value });
  return value;
}
const forgetSettings = (organizationId) => settingsCache.delete(Number(organizationId));

// Everything a page needs to know: released to the school, Transportation on, migration run, and the school's mode.
async function stateFor(db, organizationId) {
  if (!featureOn(organizationId)) return { on: false, why: "feature", settings: { ...DEFAULT_SETTINGS } };
  if (!(await ready(db))) return { on: false, why: "migration", settings: { ...DEFAULT_SETTINGS } };
  const { isOn } = require("./integrationSwitches");
  if (!(await isOn(db, organizationId, "transportation"))) return { on: false, why: "transportation", settings: { ...DEFAULT_SETTINGS } };
  const settings = await settingsFor(db, organizationId);
  return { on: settings.mode !== "off", why: settings.mode === "off" ? "mode" : null, settings };
}
async function requireOn(db, organizationId) {
  const state = await stateFor(db, organizationId);
  if (!state.on) throw new CarpoolError("Carpools aren't turned on for your school.", 403, "OFF");
  return state;
}

async function saveSettings(db, organizationId, input, actorId) {
  if (!(await ready(db))) throw new CarpoolError("This isn't available yet.", 503);
  const current = await settingsFor(db, organizationId);
  const mode = MODES.includes(input.mode) ? input.mode : current.mode;
  let text = cleanBlock(input.consentText !== undefined ? input.consentText : current.consentText, 3000);
  if (text.length < 40) text = DEFAULT_CONSENT;
  // A changed text is a new version: everyone accepts it again before their next create or join.
  const version = text !== current.consentText ? current.consentVersion + 1 : current.consentVersion;
  await db.query(
    `INSERT INTO carpool_settings (organization_id, mode, approved_drivers_only, allow_location, finder_scope, consent_text, consent_version, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET mode = EXCLUDED.mode, approved_drivers_only = EXCLUDED.approved_drivers_only,
       allow_location = EXCLUDED.allow_location, finder_scope = EXCLUDED.finder_scope, consent_text = EXCLUDED.consent_text,
       consent_version = EXCLUDED.consent_version, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [organizationId, mode,
      input.approvedDriversOnly === undefined ? current.approvedDriversOnly : input.approvedDriversOnly === true || input.approvedDriversOnly === "true",
      input.allowLocation === undefined ? current.allowLocation : input.allowLocation === true || input.allowLocation === "true",
      input.finderScope === undefined ? current.finderScope : (input.finderScope === "class" ? "class" : "school"), text, version, actorId || null]
  );
  forgetSettings(organizationId);
  return settingsFor(db, organizationId);
}

// The school's day: today's date key, the hour, and ISO weekday (1 Monday to 7 Sunday).
async function schoolClock(db, organizationId, at) {
  await schoolTime.entryFor(organizationId, db);
  const parts = schoolTime.parts(organizationId, at);
  return { today: parts.dateKey, hour: parts.hour, minutes: parts.minutesOfDay, weekday: weekdayOfKey(parts.dateKey), zone: parts.zone };
}
const directionNow = (clock) => (clock.hour < 12 ? "am" : "pm");
const addDays = (dayKey, days) => schoolTime.addDays(dayKey, days);

// ── Parents ──────────────────────────────────────────────────────

async function guardianOf(db, organizationId, guardianId) {
  const { rows } = await db.query(
    "SELECT guardian_id, first_name, last_name, phone, email FROM guardian_profiles WHERE guardian_id = $1 AND organization_id = $2",
    [guardianId, organizationId]
  );
  return rows[0] ? { id: Number(rows[0].guardian_id), first: rows[0].first_name || "", last: rows[0].last_name || "", phone: rows[0].phone || "", email: rows[0].email || "" } : null;
}

// A parent's children at this school: linked through guardian_students only, current students, and
// only those whose class shares the bus and transport with parents (Class settings).
async function childrenOf(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.class_id, c.class_name
       FROM guardian_students gs
       JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
       LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      WHERE gs.guardian_id = $2 AND COALESCE(s.graduated, FALSE) = FALSE
      ORDER BY LOWER(s.first_name), s.student_id`,
    [organizationId, guardianId]
  );
  if (!rows.length) return [];
  const see = await require("./classSettings").parentsSeeFor(db, organizationId, rows.map((r) => Number(r.student_id))).catch(() => new Map());
  return rows
    .filter((r) => { const s = see.get(Number(r.student_id)); return !s || s.transport !== false; })
    .map((r) => ({ id: Number(r.student_id), firstName: r.first_name || "", lastName: r.last_name || "", classId: r.class_id ? Number(r.class_id) : null, className: r.class_name || "" }));
}

// What would keep parents from seeing Carpool even with it switched on, in plain words for the school's Settings:
// the classes that don't share Bus & transport with parents (Class settings › Share with).
async function blockersFor(db, organizationId) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.class_id, c.class_name
       FROM students s LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND COALESCE(s.graduated, FALSE) = FALSE`,
    [organizationId]
  );
  if (!rows.length) return { children: 0, classes: [] };
  const see = await require("./classSettings").parentsSeeFor(db, organizationId, rows.map((r) => Number(r.student_id))).catch(() => new Map());
  const names = new Set();
  let children = 0;
  rows.forEach((r) => {
    const shared = see.get(Number(r.student_id));
    if (shared && shared.transport === false) { children += 1; if (r.class_name) names.add(r.class_name); }
  });
  return { children, classes: [...names].sort().slice(0, 6) };
}

async function consentAccepted(db, organizationId, guardianId, settings) {
  const { rows } = await db.query("SELECT version FROM carpool_consents WHERE organization_id = $1 AND guardian_id = $2", [organizationId, guardianId]);
  return Boolean(rows[0]) && Number(rows[0].version) >= settings.consentVersion;
}
async function acceptConsent(db, organizationId, guardianId, version) {
  const state = await requireOn(db, organizationId);
  if (Number(version) !== state.settings.consentVersion) throw new CarpoolError("The text has changed. Read it again.", 409, "CONSENT");
  await db.query(
    `INSERT INTO carpool_consents (organization_id, guardian_id, version, accepted_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (organization_id, guardian_id) DO UPDATE SET version = EXCLUDED.version, accepted_at = NOW()`,
    [organizationId, guardianId, state.settings.consentVersion]
  );
  await audit(db, organizationId, null, "guardian", guardianId, "consent", `v${state.settings.consentVersion}`);
  return { version: state.settings.consentVersion };
}

async function isApprovedDriver(db, organizationId, guardianId) {
  const { rows } = await db.query("SELECT 1 FROM carpool_approved_drivers WHERE organization_id = $1 AND guardian_id = $2", [organizationId, guardianId]);
  return rows.length > 0;
}

async function audit(db, organizationId, carpoolId, actorType, actorId, kind, detail, dedupeKey = null) {
  try {
    const { rowCount } = await db.query(
      `INSERT INTO carpool_events (organization_id, carpool_id, actor_type, actor_id, kind, detail, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [organizationId, carpoolId || null, actorType, actorId || null, kind, detail ? String(detail).slice(0, 200) : null, dedupeKey]
    );
    return rowCount > 0;
  } catch (error) {
    console.warn("[Carpools] audit not written:", error.message);
    return false;
  }
}

// ── Who rides how: the one effective answer ──────────────────────

// What a carpool does on a day and direction, from its weekly plan row and the day's exception.
// null when it has no ride then.
function planRide(plan, day) {
  if (day && day.status === "cancelled") return { status: "cancelled", driverMemberId: null, time: (plan && plan.time_label) || day.time_label || null };
  if (day && day.status === "extra") return { status: day.driver_member_id ? "planned" : "open", driverMemberId: day.driver_member_id ? Number(day.driver_member_id) : null, time: day.time_label || null, extra: true };
  if (!plan) return null;
  const time = plan.time_label || null;
  if (day && day.status === "covered" && day.driver_member_id) return { status: "planned", driverMemberId: Number(day.driver_member_id), time, substitute: true };
  if (day && (day.status === "open" || day.status === "asked")) return { status: day.status, driverMemberId: null, time, askedMemberId: day.asked_member_id ? Number(day.asked_member_id) : null };
  return plan.driver_member_id ? { status: "planned", driverMemberId: Number(plan.driver_member_id), time } : { status: "open", driverMemberId: null, time };
}

// The one answer for a child's ride: the parent's own answer for the day, else the carpool, else the bus.
function effectiveRide({ answer, carpool, busAssigned, busNotRiding }) {
  if (answer) return { mode: answer.mode, source: "answer", carpool: answer.mode === "carpool" && carpool && carpool.status !== "cancelled" ? carpool : null, conflict: false };
  if (carpool && carpool.status !== "cancelled") {
    const conflict = Boolean(busAssigned) && carpool.busChoice !== "carpool";
    if (conflict) return { mode: busNotRiding ? "parent" : "bus", source: "bus", carpool: null, conflict: true };
    return { mode: "carpool", source: "carpool", carpool, conflict: false };
  }
  // A cancelled ride: a child whose bus was given up for it needs a parent; the others just see it is cancelled.
  if (carpool && carpool.status === "cancelled" && carpool.busChoice === "carpool") return { mode: "parent", source: "carpool_cancelled", carpool, conflict: false };
  if (carpool && carpool.status === "cancelled" && !busAssigned) return { mode: "none", source: "carpool_cancelled", carpool, conflict: false };
  if (busAssigned) return busNotRiding ? { mode: "parent", source: "bus_not_riding", carpool: null, conflict: false } : { mode: "bus", source: "bus", carpool: null, conflict: false };
  return { mode: "none", source: "none", carpool: null, conflict: false };
}

// How each of these children goes on a day, both directions. One read per kind of thing, however many children.
async function ridesFor(db, organizationId, studentIds, dayKey, { withPoints = false } = {}) {
  const ids = idList(studentIds, 5000);
  const result = new Map(ids.map((id) => [id, { am: effectiveRide({}), pm: effectiveRide({}) }]));
  if (!ids.length || !DAY_KEY.test(dayKey)) return result;
  const weekday = weekdayOfKey(dayKey);
  const [answers, kids, assigned, away] = await Promise.all([
    db.query("SELECT student_id, direction, mode FROM transport_ride_answers WHERE organization_id = $1 AND ride_date = $2 AND student_id = ANY($3::int[])", [organizationId, dayKey, ids]),
    db.query(
      `SELECT mc.student_id, mc.bus_choice, mc.point_id, mc.carpool_id, c.name
         FROM carpool_member_children mc
         JOIN carpool_members m ON m.member_id = mc.member_id AND m.state = 'active'
         JOIN carpools c ON c.carpool_id = mc.carpool_id AND c.status = 'active'
        WHERE mc.organization_id = $1 AND mc.state = 'active' AND mc.student_id = ANY($2::int[])
        ORDER BY mc.carpool_id`,
      [organizationId, ids]
    ),
    db.query("SELECT DISTINCT student_id FROM transport_student_assignments WHERE organization_id = $1 AND active = TRUE AND student_id = ANY($2::int[])", [organizationId, ids]).catch(() => ({ rows: [] })),
    db.query("SELECT student_id FROM transport_not_riding WHERE organization_id = $1 AND ride_date = $2 AND student_id = ANY($3::int[])", [organizationId, dayKey, ids]).catch(() => ({ rows: [] })),
  ]);
  const carpoolIds = [...new Set(kids.rows.map((r) => Number(r.carpool_id)))];
  let plans = [], days = [], runs = [], drivers = [], points = [];
  if (carpoolIds.length) {
    [plans, days, runs, points] = (await Promise.all([
      db.query("SELECT carpool_id, direction, driver_member_id, time_label FROM carpool_plan WHERE carpool_id = ANY($1::int[]) AND weekday = $2", [carpoolIds, weekday]),
      db.query("SELECT carpool_id, direction, status, driver_member_id, asked_member_id, time_label FROM carpool_days WHERE carpool_id = ANY($1::int[]) AND ride_date = $2", [carpoolIds, dayKey]),
      db.query("SELECT run_id, carpool_id, direction, status, share_location, driver_member_id FROM carpool_runs WHERE carpool_id = ANY($1::int[]) AND ride_date = $2", [carpoolIds, dayKey]),
      db.query("SELECT point_id, carpool_id, label, area_label, lat, lng FROM carpool_points WHERE carpool_id = ANY($1::int[]) ORDER BY position, point_id", [carpoolIds]),
    ])).map((r) => r.rows);
    const memberIds = [...new Set([...plans, ...days, ...runs].flatMap((r) => [r.driver_member_id, r.asked_member_id]).filter(Boolean).map(Number))];
    if (memberIds.length) {
      drivers = (await db.query(
        `SELECT m.member_id, m.guardian_id, gp.first_name, gp.last_name FROM carpool_members m
           JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id WHERE m.member_id = ANY($1::int[]) AND m.state = 'active'`, [memberIds]
      )).rows;
    }
  }
  const driverBy = new Map(drivers.map((r) => [Number(r.member_id), r]));
  const answerBy = new Map(answers.rows.map((r) => [`${r.student_id}:${r.direction}`, r]));
  const busSet = new Set(assigned.rows.map((r) => Number(r.student_id)));
  const awaySet = new Set(away.rows.map((r) => Number(r.student_id)));
  const planBy = new Map(plans.map((r) => [`${r.carpool_id}:${r.direction}`, r]));
  const dayBy = new Map(days.map((r) => [`${r.carpool_id}:${r.direction}`, r]));
  const runBy = new Map(runs.map((r) => [`${r.carpool_id}:${r.direction}`, r]));
  const pointBy = new Map(points.map((r) => [Number(r.point_id), r]));
  const firstPoint = new Map();
  points.forEach((r) => { if (!firstPoint.has(Number(r.carpool_id))) firstPoint.set(Number(r.carpool_id), r); });
  const carpoolOf = new Map(); // student:direction -> ride (the first carpool, which the overlap check keeps unique)
  for (const kid of kids.rows) {
    for (const direction of DIRECTIONS) {
      const key = `${kid.carpool_id}:${direction}`;
      const ride = planRide(planBy.get(key), dayBy.get(key));
      if (!ride || carpoolOf.has(`${kid.student_id}:${direction}`)) continue;
      const driver = ride.driverMemberId ? driverBy.get(ride.driverMemberId) : null;
      // A driver who left or was paused by the school drives nothing: the ride has no driver.
      if (ride.driverMemberId && !driver && ride.status === "planned") { ride.status = "open"; ride.driverMemberId = null; }
      const run = runBy.get(key);
      const point = pointBy.get(Number(kid.point_id)) || firstPoint.get(Number(kid.carpool_id)) || null;
      carpoolOf.set(`${kid.student_id}:${direction}`, {
        carpoolId: Number(kid.carpool_id), name: kid.name, busChoice: kid.bus_choice, status: ride.status, time: ride.time || null,
        substitute: Boolean(ride.substitute), driverMemberId: ride.driverMemberId || null, driverGuardianId: driver ? Number(driver.guardian_id) : null,
        driverFirst: driver ? driver.first_name || "" : "", driverLast: driver ? driver.last_name || "" : "",
        runId: run ? Number(run.run_id) : null, runStatus: run ? run.status : "planned", shareLocation: Boolean(run && run.share_location),
        pointLabel: point ? point.label : "", areaLabel: point ? point.area_label : "",
        // Coordinates and navigation links only for the member who asked (the parent's own page), never for staff lists.
        ...(withPoints && point ? { pointLat: Number(point.lat), pointLng: Number(point.lng), nav: navLinks(point.lat, point.lng) } : {}),
      });
    }
  }
  for (const id of ids) {
    const entry = result.get(id);
    for (const direction of DIRECTIONS) {
      entry[direction] = effectiveRide({
        answer: answerBy.get(`${id}:${direction}`), carpool: carpoolOf.get(`${id}:${direction}`) || null,
        busAssigned: busSet.has(id), busNotRiding: awaySet.has(id),
      });
      entry[direction].busAssigned = busSet.has(id);
    }
  }
  return result;
}

// Children with a bus who aren't on it for this part of the day (a carpool, a walk or a parent): the bus
// driver's "not riding" list adds them, for the direction the clock says. Nothing when carpools are off.
async function busExclusions(db, organizationId, dayKey) {
  const state = await stateFor(db, organizationId);
  if (!state.on) return [];
  const clock = await schoolClock(db, organizationId);
  const direction = directionNow(clock);
  const weekday = weekdayOfKey(dayKey);
  const { rows } = await db.query(
    `SELECT DISTINCT a.student_id FROM transport_student_assignments a
      WHERE a.organization_id = $1 AND a.active = TRUE AND (
        EXISTS (SELECT 1 FROM transport_ride_answers r WHERE r.organization_id = $1 AND r.student_id = a.student_id AND r.ride_date = $2 AND r.direction = $3)
        OR EXISTS (SELECT 1 FROM carpool_member_children mc JOIN carpool_plan p ON p.carpool_id = mc.carpool_id AND p.weekday = $4 AND p.direction = $3
                    WHERE mc.organization_id = $1 AND mc.student_id = a.student_id AND mc.state = 'active' AND mc.bus_choice = 'carpool'))`,
    [organizationId, dayKey, direction, weekday]
  );
  const ids = rows.map((r) => Number(r.student_id));
  if (!ids.length) return [];
  const rides = await ridesFor(db, organizationId, ids, dayKey);
  return ids.filter((id) => { const ride = rides.get(id); return ride && ride[direction].mode !== "bus"; });
}

// ── Conflicts: bus and other carpools ────────────────────────────

// For children joining a carpool with this weekly plan: who is on a bus, and who is already in another
// carpool on the same day and direction.
async function conflictsFor(db, organizationId, students, plan, { excludeCarpoolId = 0 } = {}) {
  const ids = students.map((s) => s.id);
  if (!ids.length || !plan.length) return { bus: [], carpool: [] };
  const [bus, other] = await Promise.all([
    db.query("SELECT DISTINCT student_id FROM transport_student_assignments WHERE organization_id = $1 AND active = TRUE AND student_id = ANY($2::int[])", [organizationId, ids]).catch(() => ({ rows: [] })),
    db.query(
      `SELECT mc.student_id, c.carpool_id, c.name, p.weekday, p.direction
         FROM carpool_member_children mc
         JOIN carpools c ON c.carpool_id = mc.carpool_id AND c.status IN ('active', 'pending', 'paused')
         JOIN carpool_plan p ON p.carpool_id = c.carpool_id
        WHERE mc.organization_id = $1 AND mc.state = 'active' AND mc.student_id = ANY($2::int[]) AND c.carpool_id <> $3`,
      [organizationId, ids, Number(excludeCarpoolId) || 0]
    ),
  ]);
  const name = new Map(students.map((s) => [s.id, s.firstName]));
  const wanted = new Set(plan.map((p) => `${p.weekday}:${p.direction}`));
  const directions = [...new Set(plan.map((p) => p.direction))];
  const clash = new Map();
  other.rows.forEach((r) => {
    if (!wanted.has(`${r.weekday}:${r.direction}`)) return;
    const key = `${r.student_id}:${r.carpool_id}`;
    if (!clash.has(key)) clash.set(key, { studentId: Number(r.student_id), firstName: name.get(Number(r.student_id)) || "", carpoolName: r.name, rides: [] });
    clash.get(key).rides.push({ weekday: Number(r.weekday), direction: r.direction });
  });
  return {
    bus: bus.rows.map((r) => ({ studentId: Number(r.student_id), firstName: name.get(Number(r.student_id)) || "", directions })),
    carpool: [...clash.values()],
  };
}

function throwConflicts(found, replaceBus) {
  if (found.carpool.length) {
    const first = found.carpool[0];
    throw new CarpoolError(`${first.firstName} is already in “${first.carpoolName}” on some of these days. A child can ride in one carpool for the same ride.`, 409, "CARPOOL_OVERLAP", { students: found.carpool });
  }
  if (found.bus.length && !replaceBus) {
    const names = found.bus.map((b) => b.firstName).join(" and ");
    throw new CarpoolError(`${names} ${found.bus.length > 1 ? "ride" : "rides"} the school bus. A child goes by the bus or by a carpool for the same ride, not both. Choose the carpool instead of the bus on these days?`, 409, "BUS_CONFLICT", { students: found.bus });
  }
}

// ── Making a carpool ─────────────────────────────────────────────

function cleanPoint(input) {
  const label = clean(input && input.label, 80);
  const area = clean(input && (input.area || input.areaLabel), 60);
  const at = coordinates(input && input.lat, input && input.lng);
  if (label.length < 2) throw new CarpoolError("Name the meeting point, such as “Library corner”.", 400);
  if (area.length < 2) throw new CarpoolError("Add the neighbourhood other families will see, such as “Maple Hill”.", 400);
  if (!at) throw new CarpoolError("Drop the meeting point on the map.", 400);
  return { label, area, lat: at.lat, lng: at.lng };
}

function cleanPlan(input, { fallbackTimes = {} } = {}) {
  const rows = [];
  const seen = new Set();
  for (const item of Array.isArray(input) ? input : []) {
    const weekday = Number(item && item.weekday);
    const direction = directionOf(item && item.direction);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7 || !direction || seen.has(`${weekday}:${direction}`)) continue;
    seen.add(`${weekday}:${direction}`);
    const time = String((item && item.time) || fallbackTimes[direction] || "");
    rows.push({ weekday, direction, driverMemberId: toId(item && item.driverMemberId), time: TIME_LABEL.test(time) ? time : null });
  }
  return rows.sort((a, b) => a.weekday - b.weekday || a.direction.localeCompare(b.direction));
}

async function assertChildrenAreTheirs(db, organizationId, guardianId, studentIds) {
  const mine = await childrenOf(db, organizationId, guardianId);
  const byId = new Map(mine.map((c) => [c.id, c]));
  const chosen = studentIds.map((id) => byId.get(id));
  if (!studentIds.length) throw new CarpoolError("Choose at least one of your children.", 400);
  if (chosen.some((c) => !c)) throw new CarpoolError("You can only add your own children.", 403);
  return chosen;
}

async function assertMayDrive(db, organizationId, guardianId, settings) {
  if (settings.approvedDriversOnly && !(await isApprovedDriver(db, organizationId, guardianId))) {
    throw new CarpoolError("Your school only lets parents it has approved drive in a carpool. You can still ride.", 403, "NOT_APPROVED");
  }
}

async function createCarpool(db, ctx, input) {
  const { organizationId, guardianId } = ctx;
  const state = await requireOn(db, organizationId);
  const me = await guardianOf(db, organizationId, guardianId);
  if (!me) throw new CarpoolError("Your account wasn't found.", 403);
  if (!(await consentAccepted(db, organizationId, guardianId, state.settings))) throw new CarpoolError("Read and accept the carpool text first.", 409, "CONSENT", { version: state.settings.consentVersion });
  const owned = await db.query("SELECT COUNT(*)::int AS n FROM carpool_members WHERE organization_id = $1 AND guardian_id = $2 AND role = 'owner' AND state = 'active'", [organizationId, guardianId]);
  if (owned.rows[0].n >= MAX_CARPOOLS_PER_PARENT) throw new CarpoolError("That's the most carpools one parent can start.", 400);
  const name = clean(input.name, 60);
  if (name.length < 2) throw new CarpoolError("Give the carpool a name.", 400);
  const seats = Math.min(8, Math.max(1, Number.parseInt(input.seats, 10) || 4));
  const studentIds = idList(input.studentIds);
  const children = await assertChildrenAreTheirs(db, organizationId, guardianId, studentIds);
  const point = cleanPoint(input.point);
  const plan = cleanPlan(input.plan, { fallbackTimes: input.times || {} });
  if (!plan.length) throw new CarpoolError("Choose the days and whether the carpool runs to school, home, or both.", 400);
  const iDrive = input.iDrive === true || input.iDrive === "true";
  if (iDrive) await assertMayDrive(db, organizationId, guardianId, state.settings);
  const found = await conflictsFor(db, organizationId, children, plan);
  throwConflicts(found, input.replaceBus === true || input.replaceBus === "true");
  const busKids = new Set(found.bus.map((b) => b.studentId));
  const status = state.settings.mode === "approval" ? "pending" : "active";

  const carpoolId = await tx(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(7340, $1)", [organizationId]);
    const recheck = await conflictsFor(client, organizationId, children, plan);
    throwConflicts(recheck, input.replaceBus === true || input.replaceBus === "true");
    busKids.clear();
    recheck.bus.forEach((b) => busKids.add(b.studentId));
    const created = (await client.query(
      "INSERT INTO carpools (organization_id, name, owner_guardian_id, status, seats, notes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING carpool_id",
      [organizationId, name, guardianId, status, seats, cleanBlock(input.notes, 500) || null]
    )).rows[0].carpool_id;
    const pointId = (await client.query(
      "INSERT INTO carpool_points (carpool_id, organization_id, label, area_label, lat, lng, position) VALUES ($1, $2, $3, $4, $5, $6, 0) RETURNING point_id",
      [created, organizationId, point.label, point.area, point.lat, point.lng]
    )).rows[0].point_id;
    const memberId = (await client.query(
      `INSERT INTO carpool_members (carpool_id, organization_id, guardian_id, role, state, share_phone, vehicle_note, seats, consent_version, consent_at, decided_at)
       VALUES ($1, $2, $3, 'owner', 'active', $4, $5, $6, $7, NOW(), NOW()) RETURNING member_id`,
      [created, organizationId, guardianId, input.sharePhone === true || input.sharePhone === "true", clean(input.vehicleNote, 60) || null, seats, state.settings.consentVersion]
    )).rows[0].member_id;
    await client.query(
      `INSERT INTO carpool_member_children (carpool_id, organization_id, member_id, student_id, point_id, needs_booster, bus_choice, state)
       SELECT $1, $2, $3, t.student_id, $4, t.booster, CASE WHEN t.student_id = ANY($7::int[]) THEN 'carpool' END, 'active'
         FROM unnest($5::int[], $6::boolean[]) AS t(student_id, booster)`,
      [created, organizationId, memberId, pointId, studentIds, studentIds.map((id) => (input.boosterIds || []).map(Number).includes(id)), [...busKids]]
    );
    await client.query(
      `INSERT INTO carpool_plan (carpool_id, organization_id, weekday, direction, driver_member_id, time_label)
       SELECT $1, $2, t.weekday, t.direction, CASE WHEN $6::boolean THEN $3::int END, t.time_label
         FROM unnest($4::int[], $5::text[], $7::text[]) AS t(weekday, direction, time_label)`,
      [created, organizationId, memberId, plan.map((p) => p.weekday), plan.map((p) => p.direction), iDrive, plan.map((p) => p.time)]
    );
    await audit(client, organizationId, created, "guardian", guardianId, "created", `${status} children=${studentIds.length}`);
    return created;
  });
  // When the school approves each carpool, the staff who can are told once, in their bell.
  if (status === "pending") {
    background(require("./notificationService").notifyByPermission(db, {
      orgId: organizationId, permission: "transport_carpools", type: "carpool_request", title: "A carpool is waiting for approval",
      body: `“${name}” needs your answer in Transportation › Carpools › Requests.`, link: "/transportation/manage?section=carpools", refId: carpoolId,
    }), "staff notice");
  }
  touchBus(organizationId);
  return { carpoolId, status };
}

// ── The carpool as a member sees it ──────────────────────────────

async function memberOf(db, organizationId, guardianId, carpoolId, { states = ["active"] } = {}) {
  const { rows } = await db.query(
    `SELECT m.*, c.name, c.status AS carpool_status, c.seats AS carpool_seats, c.notes, c.owner_guardian_id
       FROM carpool_members m JOIN carpools c ON c.carpool_id = m.carpool_id AND c.organization_id = $1
      WHERE m.carpool_id = $2 AND m.guardian_id = $3 AND m.organization_id = $1 AND m.state = ANY($4::text[])`,
    [organizationId, carpoolId, guardianId, states]
  );
  if (!rows[0]) throw new CarpoolError("That carpool wasn't found.", 404);
  return rows[0];
}

// Everything for the carpool page. Names and phones only for an accepted member; exact points likewise.
async function detailFor(db, organizationId, guardianId, carpoolId) {
  const me = await memberOf(db, organizationId, guardianId, carpoolId);
  const clock = await schoolClock(db, organizationId);
  const [members, kids, points, plan, days, runs] = await Promise.all([
    db.query(
      `SELECT m.member_id, m.guardian_id, m.role, m.state, m.share_phone, m.vehicle_note, m.seats, m.note, m.requested_at,
              gp.first_name, gp.last_name, gp.phone
         FROM carpool_members m JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id
        WHERE m.carpool_id = $1 AND m.organization_id = $2 AND m.state IN ('active', 'requested') ORDER BY m.member_id`,
      [carpoolId, organizationId]
    ),
    db.query(
      `SELECT mc.id, mc.member_id, mc.student_id, mc.point_id, mc.needs_booster, mc.bus_choice, mc.state, s.first_name, s.last_name, cl.class_name
         FROM carpool_member_children mc JOIN students s ON s.student_id = mc.student_id AND s.organization_id = $2
         LEFT JOIN classes cl ON cl.class_id = s.class_id AND cl.organization_id = s.organization_id
        WHERE mc.carpool_id = $1 AND mc.organization_id = $2 AND mc.state IN ('active', 'requested')`,
      [carpoolId, organizationId]
    ),
    db.query("SELECT point_id, label, area_label, lat, lng, position FROM carpool_points WHERE carpool_id = $1 ORDER BY position, point_id", [carpoolId]),
    db.query("SELECT weekday, direction, driver_member_id, time_label FROM carpool_plan WHERE carpool_id = $1 ORDER BY weekday, direction", [carpoolId]),
    db.query("SELECT ride_date::text AS day, direction, status, driver_member_id, asked_member_id, time_label, reason FROM carpool_days WHERE carpool_id = $1 AND ride_date >= $2::date AND ride_date < $2::date + 15", [carpoolId, clock.today]),
    db.query("SELECT run_id, ride_date::text AS day, direction, status, share_location FROM carpool_runs WHERE carpool_id = $1 AND ride_date >= $2::date AND ride_date < $2::date + 15", [carpoolId, clock.today]),
  ]);
  const isOwner = me.role === "owner";
  const memberRows = members.rows;
  const nameOf = new Map(memberRows.map((m) => [Number(m.member_id), firstAndInitial(m.first_name, m.last_name)]));
  const mineIds = new Set((await childrenOf(db, organizationId, guardianId)).map((c) => c.id));
  const activeMembers = memberRows.filter((m) => m.state === "active");
  const days14 = [];
  for (let i = 0; i < 14; i += 1) {
    const day = addDays(clock.today, i);
    const weekday = weekdayOfKey(day);
    for (const direction of DIRECTIONS) {
      const p = plan.rows.find((r) => Number(r.weekday) === weekday && r.direction === direction);
      const d = days.rows.find((r) => r.day === day && r.direction === direction);
      const ride = planRide(p, d);
      if (!ride) continue;
      const run = runs.rows.find((r) => r.day === day && r.direction === direction);
      days14.push({
        date: day, weekday, direction, time: ride.time, status: ride.status, extra: Boolean(ride.extra), substitute: Boolean(ride.substitute),
        driverMemberId: ride.driverMemberId, driverName: ride.driverMemberId ? nameOf.get(ride.driverMemberId) || "" : "",
        askedMemberId: ride.askedMemberId || null, askedName: ride.askedMemberId ? nameOf.get(ride.askedMemberId) || "" : "",
        mine: ride.driverMemberId === Number(me.member_id), runStatus: run ? run.status : null, reason: d ? d.reason || "" : "",
        runId: run ? Number(run.run_id) : null, sharing: Boolean(run && run.share_location && run.status !== "done" && require("./carpoolLive").has(Number(run.run_id))),
      });
    }
  }
  return {
    carpool: { id: carpoolId, name: me.name, status: me.carpool_status, seats: Number(me.carpool_seats), notes: me.notes || "" },
    me: { memberId: Number(me.member_id), role: me.role, isOwner, sharePhone: me.share_phone === true, vehicleNote: me.vehicle_note || "", canDrive: me.role === "owner" || me.role === "driver" },
    members: activeMembers.map((m) => ({
      memberId: Number(m.member_id), name: firstAndInitial(m.first_name, m.last_name), role: m.role, isMe: Number(m.guardian_id) === Number(guardianId),
      canDrive: m.role === "owner" || m.role === "driver", vehicleNote: m.vehicle_note || "", seats: m.seats ? Number(m.seats) : null,
      phone: m.share_phone === true && m.phone ? m.phone : "",
      children: kids.rows.filter((k) => Number(k.member_id) === Number(m.member_id) && k.state === "active").map((k) => ({
        studentId: mineIds.has(Number(k.student_id)) ? Number(k.student_id) : null, firstName: k.first_name || "", needsBooster: k.needs_booster === true,
        pointId: k.point_id ? Number(k.point_id) : null, className: isOwner || mineIds.has(Number(k.student_id)) ? k.class_name || "" : "",
        busChoice: k.bus_choice === "carpool",
      })),
    })),
    requests: isOwner ? memberRows.filter((m) => m.state === "requested").map((m) => ({
      memberId: Number(m.member_id), name: firstAndInitial(m.first_name, m.last_name), note: m.note || "", canDrive: m.role === "driver",
      children: kids.rows.filter((k) => Number(k.member_id) === Number(m.member_id)).map((k) => ({ firstName: k.first_name || "", className: k.class_name || "", busChoice: k.bus_choice === "carpool" })),
    })) : [],
    points: points.rows.map((p) => ({ id: Number(p.point_id), label: p.label, area: p.area_label, lat: Number(p.lat), lng: Number(p.lng), nav: navLinks(p.lat, p.lng) })),
    routeLink: routeLink(points.rows),
    plan: plan.rows.map((p) => ({ weekday: Number(p.weekday), direction: p.direction, driverMemberId: p.driver_member_id ? Number(p.driver_member_id) : null, time: p.time_label || "" })),
    days: days14,
    seatsTaken: kids.rows.filter((k) => k.state === "active").length,
    today: clock.today,
  };
}

// What another family sees while looking for a carpool: a name, a neighbourhood, days. No person, no point.
async function findNearby(db, organizationId, guardianId, studentId) {
  const state = await requireOn(db, organizationId);
  const [child] = await assertChildrenAreTheirs(db, organizationId, guardianId, [studentId]);
  const { rows } = await db.query(
    `SELECT c.carpool_id, c.name, c.seats, c.created_at,
            (SELECT p.area_label FROM carpool_points p WHERE p.carpool_id = c.carpool_id ORDER BY p.position, p.point_id LIMIT 1) AS area,
            (SELECT COUNT(*)::int FROM carpool_member_children k WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS kids,
            (SELECT COUNT(*)::int FROM carpool_members k WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS families,
            EXISTS (SELECT 1 FROM carpool_member_children k JOIN students s ON s.student_id = k.student_id
                     WHERE k.carpool_id = c.carpool_id AND k.state = 'active' AND $3::int IS NOT NULL AND s.class_id = $3) AS same_class,
            (SELECT COALESCE(json_agg(json_build_object('weekday', weekday, 'direction', direction) ORDER BY weekday, direction), '[]'::json) FROM carpool_plan pl WHERE pl.carpool_id = c.carpool_id) AS plan
       FROM carpools c
      WHERE c.organization_id = $1 AND c.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM carpool_members m WHERE m.carpool_id = c.carpool_id AND m.guardian_id = $2 AND m.state IN ('active', 'requested', 'removed', 'suspended'))
      ORDER BY same_class DESC, c.created_at DESC LIMIT 60`,
    [organizationId, guardianId, child.classId]
  );
  return rows
    .filter((r) => state.settings.finderScope !== "class" || r.same_class)
    .map((r) => ({
      carpoolId: Number(r.carpool_id), name: r.name, area: r.area || "", families: r.families, seatsFree: Math.max(0, Number(r.seats) - r.kids),
      sameClass: r.same_class === true, plan: r.plan,
    }));
}

async function myCarpools(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT c.carpool_id, c.name, c.status, c.seats, m.role, m.state, m.member_id,
            (SELECT p.area_label FROM carpool_points p WHERE p.carpool_id = c.carpool_id ORDER BY p.position, p.point_id LIMIT 1) AS area,
            (SELECT COUNT(*)::int FROM carpool_member_children k WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS kids,
            (SELECT COUNT(*)::int FROM carpool_members k WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS families,
            (SELECT COUNT(*)::int FROM carpool_members k WHERE k.carpool_id = c.carpool_id AND k.state = 'requested') AS waiting,
            (SELECT COALESCE(json_agg(json_build_object('weekday', weekday, 'direction', direction) ORDER BY weekday, direction), '[]'::json) FROM carpool_plan pl WHERE pl.carpool_id = c.carpool_id) AS plan
       FROM carpool_members m JOIN carpools c ON c.carpool_id = m.carpool_id AND c.organization_id = $1
      WHERE m.organization_id = $1 AND m.guardian_id = $2 AND m.state IN ('active', 'requested') AND c.status <> 'ended'
      ORDER BY c.created_at DESC`,
    [organizationId, guardianId]
  );
  return rows.map((r) => ({
    carpoolId: Number(r.carpool_id), name: r.name, status: r.status, role: r.role, state: r.state, area: r.area || "", kids: r.kids, families: r.families,
    seats: Number(r.seats), waiting: r.role === "owner" ? r.waiting : 0, plan: r.plan,
  }));
}

// ── Joining, deciding, leaving ───────────────────────────────────

async function requestJoin(db, ctx, carpoolId, input) {
  const { organizationId, guardianId } = ctx;
  const state = await requireOn(db, organizationId);
  if (!(await consentAccepted(db, organizationId, guardianId, state.settings))) throw new CarpoolError("Read and accept the carpool text first.", 409, "CONSENT", { version: state.settings.consentVersion });
  const studentIds = idList(input.studentIds);
  const children = await assertChildrenAreTheirs(db, organizationId, guardianId, studentIds);
  const carpool = (await db.query("SELECT carpool_id, name, status, seats, owner_guardian_id FROM carpools WHERE carpool_id = $1 AND organization_id = $2", [carpoolId, organizationId])).rows[0];
  if (!carpool || carpool.status !== "active") throw new CarpoolError("That carpool isn't taking requests.", 404);
  const existing = (await db.query("SELECT member_id, state FROM carpool_members WHERE carpool_id = $1 AND guardian_id = $2", [carpoolId, guardianId])).rows[0];
  if (existing && ["active", "requested"].includes(existing.state)) throw new CarpoolError("You are already in this carpool, or have asked to join.", 409);
  if (existing && ["removed", "suspended"].includes(existing.state)) throw new CarpoolError("You can't ask to join this carpool.", 403);
  const counts = (await db.query(
    `SELECT (SELECT COUNT(*)::int FROM carpool_member_children WHERE carpool_id = $1 AND state = 'active') AS kids,
            (SELECT COUNT(*)::int FROM carpool_members WHERE carpool_id = $1 AND state = 'active') AS families,
            (SELECT COUNT(*)::int FROM carpool_members WHERE carpool_id = $1 AND state = 'requested') AS waiting`, [carpoolId]
  )).rows[0];
  if (counts.kids + studentIds.length > Number(carpool.seats) || counts.families >= MAX_MEMBERS) throw new CarpoolError("This carpool is full.", 409, "FULL");
  if (counts.waiting >= 10) throw new CarpoolError("This carpool has too many requests waiting. Try again later.", 429);
  if (state.settings.finderScope === "class") {
    const same = (await db.query(
      `SELECT 1 FROM carpool_member_children k JOIN students s ON s.student_id = k.student_id WHERE k.carpool_id = $1 AND k.state = 'active' AND s.class_id = ANY($2::int[]) LIMIT 1`,
      [carpoolId, children.map((c) => c.classId).filter(Boolean)]
    )).rows;
    if (!same.length) throw new CarpoolError("This carpool is for another class.", 403);
  }
  const plan = (await db.query("SELECT weekday, direction FROM carpool_plan WHERE carpool_id = $1", [carpoolId])).rows.map((r) => ({ weekday: Number(r.weekday), direction: r.direction }));
  const found = await conflictsFor(db, organizationId, children, plan, { excludeCarpoolId: carpoolId });
  throwConflicts(found, input.replaceBus === true || input.replaceBus === "true");
  const busKids = found.bus.map((b) => b.studentId);
  const wantsToDrive = input.canDrive === true || input.canDrive === "true";
  if (wantsToDrive) await assertMayDrive(db, organizationId, guardianId, state.settings);
  const point = (await db.query("SELECT point_id FROM carpool_points WHERE carpool_id = $1 ORDER BY position, point_id LIMIT 1", [carpoolId])).rows[0];
  const memberId = await tx(db, async (client) => {
    const id = (await client.query(
      `INSERT INTO carpool_members (carpool_id, organization_id, guardian_id, role, state, note, vehicle_note, consent_version, consent_at, requested_at, share_phone, decided_at, left_at)
       VALUES ($1, $2, $3, $4, 'requested', $5, $6, $7, NOW(), NOW(), FALSE, NULL, NULL)
       ON CONFLICT (carpool_id, guardian_id) DO UPDATE SET role = EXCLUDED.role, state = 'requested', note = EXCLUDED.note, vehicle_note = EXCLUDED.vehicle_note,
         consent_version = EXCLUDED.consent_version, consent_at = NOW(), requested_at = NOW(), share_phone = FALSE, decided_at = NULL, left_at = NULL
       RETURNING member_id`,
      [carpoolId, organizationId, guardianId, wantsToDrive ? "driver" : "rider", clean(input.note, 200) || null, clean(input.vehicleNote, 60) || null, state.settings.consentVersion]
    )).rows[0].member_id;
    await client.query("DELETE FROM carpool_member_children WHERE carpool_id = $1 AND member_id = $2", [carpoolId, id]);
    await client.query(
      `INSERT INTO carpool_member_children (carpool_id, organization_id, member_id, student_id, point_id, bus_choice, state)
       SELECT $1, $2, $3, t.student_id, $4, CASE WHEN t.student_id = ANY($6::int[]) THEN 'carpool' END, 'requested' FROM unnest($5::int[]) AS t(student_id)
       ON CONFLICT (carpool_id, student_id) DO UPDATE SET member_id = EXCLUDED.member_id, point_id = EXCLUDED.point_id, bus_choice = EXCLUDED.bus_choice, state = 'requested'`,
      [carpoolId, organizationId, id, point ? point.point_id : null, studentIds, busKids]
    );
    await audit(client, organizationId, carpoolId, "guardian", guardianId, "join_requested", `children=${studentIds.length}`);
    return id;
  });
  background(require("./carpoolNotices").requestReceived(db, organizationId, carpool, memberId, guardianId));
  return { memberId };
}

async function decideJoin(db, ctx, carpoolId, memberId, decision) {
  const { organizationId, guardianId } = ctx;
  await requireOn(db, organizationId);
  const owner = await memberOf(db, organizationId, guardianId, carpoolId);
  if (owner.role !== "owner") throw new CarpoolError("Only the person who started the carpool can do this.", 403);
  if (owner.carpool_status === "suspended") throw new CarpoolError("This carpool is suspended by the school.", 403);
  const target = (await db.query("SELECT member_id, guardian_id, state FROM carpool_members WHERE member_id = $1 AND carpool_id = $2 AND organization_id = $3", [memberId, carpoolId, organizationId])).rows[0];
  if (!target || target.state !== "requested") throw new CarpoolError("That request isn't waiting any more.", 404);
  if (decision === "approve") {
    const counts = (await db.query(
      `SELECT (SELECT COUNT(*)::int FROM carpool_member_children WHERE carpool_id = $1 AND state = 'active') AS kids,
              (SELECT COUNT(*)::int FROM carpool_member_children WHERE carpool_id = $1 AND member_id = $2) AS asking,
              (SELECT COUNT(*)::int FROM carpool_members WHERE carpool_id = $1 AND state = 'active') AS families`, [carpoolId, memberId]
    )).rows[0];
    if (counts.kids + counts.asking > Number(owner.carpool_seats) || counts.families >= MAX_MEMBERS) throw new CarpoolError("There aren't enough seats. Raise the seats first.", 409, "FULL");
    const kids = (await db.query(
      `SELECT mc.student_id, s.first_name FROM carpool_member_children mc JOIN students s ON s.student_id = mc.student_id WHERE mc.carpool_id = $1 AND mc.member_id = $2`, [carpoolId, memberId]
    )).rows.map((r) => ({ id: Number(r.student_id), firstName: r.first_name || "" }));
    const plan = (await db.query("SELECT weekday, direction FROM carpool_plan WHERE carpool_id = $1", [carpoolId])).rows.map((r) => ({ weekday: Number(r.weekday), direction: r.direction }));
    await tx(db, async (client) => {
      // One approval at a time per school: two approvals together can't fill the same last seat or put a child in two carpools.
      await client.query("SELECT pg_advisory_xact_lock(7340, $1)", [organizationId]);
      const again = (await client.query(
        `SELECT (SELECT COUNT(*)::int FROM carpool_member_children WHERE carpool_id = $1 AND state = 'active') AS kids,
                (SELECT COUNT(*)::int FROM carpool_member_children WHERE carpool_id = $1 AND member_id = $2) AS asking,
                (SELECT COUNT(*)::int FROM carpool_members WHERE carpool_id = $1 AND state = 'active') AS families,
                (SELECT state FROM carpool_members WHERE member_id = $2 AND carpool_id = $1) AS state`, [carpoolId, memberId]
      )).rows[0];
      if (again.state !== "requested") throw new CarpoolError("That request isn't waiting any more.", 404);
      if (again.kids + again.asking > Number(owner.carpool_seats) || again.families >= MAX_MEMBERS) throw new CarpoolError("There aren't enough seats. Raise the seats first.", 409, "FULL");
      const found = await conflictsFor(client, organizationId, kids, plan, { excludeCarpoolId: carpoolId });
      if (found.carpool.length) throw new CarpoolError(`${found.carpool[0].firstName} is already in another carpool on those days.`, 409, "CARPOOL_OVERLAP");
      await client.query("UPDATE carpool_members SET state = 'active', decided_by = $3, decided_at = NOW() WHERE member_id = $1 AND carpool_id = $2", [memberId, carpoolId, guardianId]);
      await client.query("UPDATE carpool_member_children SET state = 'active' WHERE carpool_id = $1 AND member_id = $2", [carpoolId, memberId]);
      await audit(client, organizationId, carpoolId, "guardian", guardianId, "join_approved", `member=${memberId}`);
    });
  } else {
    await tx(db, async (client) => {
      await client.query("UPDATE carpool_members SET state = 'declined', decided_by = $3, decided_at = NOW() WHERE member_id = $1 AND carpool_id = $2", [memberId, carpoolId, guardianId]);
      await client.query("DELETE FROM carpool_member_children WHERE carpool_id = $1 AND member_id = $2", [carpoolId, memberId]);
      await audit(client, organizationId, carpoolId, "guardian", guardianId, "join_declined", `member=${memberId}`);
    });
  }
  touchBus(organizationId);
  background(require("./carpoolNotices").decided(db, organizationId, { carpoolId, name: owner.name }, Number(target.guardian_id), decision === "approve", memberId));
  return { ok: true };
}

// Leaving takes the parent's phone share, note, live share and driving slots with them.
async function leaveMember(db, organizationId, carpoolId, member, { actorType = "guardian", actorId = null, kind = "left", newState = "left" } = {}) {
  const guardianId = Number(member.guardian_id);
  await tx(db, async (client) => {
    await client.query(
      "UPDATE carpool_members SET state = $3, share_phone = FALSE, vehicle_note = NULL, note = NULL, left_at = NOW() WHERE member_id = $1 AND carpool_id = $2",
      [member.member_id, carpoolId, newState]
    );
    await client.query("DELETE FROM carpool_member_children WHERE carpool_id = $1 AND member_id = $2", [carpoolId, member.member_id]);
    await client.query("UPDATE carpool_plan SET driver_member_id = NULL WHERE carpool_id = $1 AND driver_member_id = $2", [carpoolId, member.member_id]);
    await client.query(
      "UPDATE carpool_days SET status = 'open', driver_member_id = NULL WHERE carpool_id = $1 AND status = 'covered' AND driver_member_id = $2 AND ride_date >= CURRENT_DATE - 1",
      [carpoolId, member.member_id]
    );
    await client.query("DELETE FROM carpool_days WHERE carpool_id = $1 AND status = 'extra' AND driver_member_id = $2", [carpoolId, member.member_id]);
    await client.query("UPDATE carpool_runs SET share_location = FALSE WHERE carpool_id = $1 AND driver_member_id = $2 AND status <> 'done'", [carpoolId, member.member_id]);
    if (member.role === "owner") {
      const next = (await client.query("SELECT member_id, guardian_id FROM carpool_members WHERE carpool_id = $1 AND state = 'active' AND member_id <> $2 ORDER BY member_id LIMIT 1", [carpoolId, member.member_id])).rows[0];
      if (next) {
        await client.query("UPDATE carpool_members SET role = 'owner' WHERE member_id = $1", [next.member_id]);
        await client.query("UPDATE carpools SET owner_guardian_id = $2, updated_at = NOW() WHERE carpool_id = $1", [carpoolId, next.guardian_id]);
      } else {
        await client.query("UPDATE carpools SET status = 'ended', updated_at = NOW() WHERE carpool_id = $1", [carpoolId]);
      }
    }
    await audit(client, organizationId, carpoolId, actorType, actorId || guardianId, kind, `member=${member.member_id}`);
  });
  require("./carpoolLive").endForGuardian(organizationId, guardianId);
  touchBus(organizationId);
}

async function leave(db, ctx, carpoolId) {
  const member = await memberOf(db, ctx.organizationId, ctx.guardianId, carpoolId, { states: ["active", "requested"] });
  await leaveMember(db, ctx.organizationId, carpoolId, member);
  return { ok: true };
}

async function removeMember(db, ctx, carpoolId, memberId) {
  const owner = await memberOf(db, ctx.organizationId, ctx.guardianId, carpoolId);
  if (owner.role !== "owner") throw new CarpoolError("Only the person who started the carpool can do this.", 403);
  const target = (await db.query("SELECT * FROM carpool_members WHERE member_id = $1 AND carpool_id = $2 AND organization_id = $3 AND state = 'active'", [memberId, carpoolId, ctx.organizationId])).rows[0];
  if (!target || target.role === "owner") throw new CarpoolError("That member can't be removed.", 400);
  await leaveMember(db, ctx.organizationId, carpoolId, target, { kind: "removed", newState: "removed" });
  return { ok: true };
}

// A member's own choices: phone sharing, "I can drive", the car.
async function updateMe(db, ctx, carpoolId, input) {
  const state = await requireOn(db, ctx.organizationId);
  const me = await memberOf(db, ctx.organizationId, ctx.guardianId, carpoolId);
  let role = me.role;
  if (me.role !== "owner" && input.canDrive !== undefined) {
    const wants = input.canDrive === true || input.canDrive === "true";
    if (wants) await assertMayDrive(db, ctx.organizationId, ctx.guardianId, state.settings);
    role = wants ? "driver" : "rider";
    if (!wants) {
      await db.query("UPDATE carpool_plan SET driver_member_id = NULL WHERE carpool_id = $1 AND driver_member_id = $2", [carpoolId, me.member_id]);
    }
  }
  await db.query(
    "UPDATE carpool_members SET role = $3, share_phone = $4, vehicle_note = $5 WHERE member_id = $1 AND carpool_id = $2",
    [me.member_id, carpoolId, role, input.sharePhone === undefined ? me.share_phone === true : (input.sharePhone === true || input.sharePhone === "true"),
      input.vehicleNote === undefined ? me.vehicle_note : (clean(input.vehicleNote, 60) || null)]
  );
  return { ok: true };
}

// The owner edits the carpool's name, notes, seats, meeting point and weekly plan.
async function updateCarpool(db, ctx, carpoolId, input) {
  const { organizationId, guardianId } = ctx;
  await requireOn(db, organizationId);
  const owner = await memberOf(db, organizationId, guardianId, carpoolId);
  if (owner.role !== "owner") throw new CarpoolError("Only the person who started the carpool can change it.", 403);
  if (owner.carpool_status === "suspended") throw new CarpoolError("This carpool is suspended by the school.", 403);
  const state = await settingsFor(db, organizationId);
  const sets = [];
  const values = [carpoolId, organizationId];
  const add = (column, value) => { values.push(value); sets.push(`${column} = $${values.length}`); };
  if (input.name !== undefined) { const name = clean(input.name, 60); if (name.length < 2) throw new CarpoolError("Give the carpool a name.", 400); add("name", name); }
  if (input.notes !== undefined) add("notes", cleanBlock(input.notes, 500) || null);
  if (input.seats !== undefined) {
    const seats = Math.min(8, Math.max(1, Number.parseInt(input.seats, 10) || 4));
    const kids = (await db.query("SELECT COUNT(*)::int AS n FROM carpool_member_children WHERE carpool_id = $1 AND state = 'active'", [carpoolId])).rows[0].n;
    if (seats < kids) throw new CarpoolError(`There are ${kids} children in this carpool, so it needs at least ${kids} seats.`, 400);
    add("seats", seats);
  }
  const point = input.point ? cleanPoint(input.point) : null;
  let plan = null;
  if (input.plan !== undefined) {
    plan = cleanPlan(input.plan);
    if (!plan.length) throw new CarpoolError("Choose at least one day.", 400);
    const members = (await db.query("SELECT member_id, guardian_id, role FROM carpool_members WHERE carpool_id = $1 AND state = 'active'", [carpoolId])).rows;
    for (const row of plan) {
      if (!row.driverMemberId) continue;
      const m = members.find((x) => Number(x.member_id) === row.driverMemberId);
      if (!m || m.role === "rider") throw new CarpoolError("A driver has to be a member who can drive.", 400);
      if (state.approvedDriversOnly && !(await isApprovedDriver(db, organizationId, Number(m.guardian_id)))) throw new CarpoolError("Your school only lets parents it has approved drive.", 403, "NOT_APPROVED");
    }
    const kids = (await db.query(
      `SELECT mc.student_id, s.first_name FROM carpool_member_children mc JOIN students s ON s.student_id = mc.student_id WHERE mc.carpool_id = $1 AND mc.state = 'active'`, [carpoolId]
    )).rows.map((r) => ({ id: Number(r.student_id), firstName: r.first_name || "" }));
    const found = await conflictsFor(db, organizationId, kids, plan, { excludeCarpoolId: carpoolId });
    if (found.carpool.length) throw new CarpoolError(`${found.carpool[0].firstName} is already in “${found.carpool[0].carpoolName}” on some of these days.`, 409, "CARPOOL_OVERLAP");
  }
  await tx(db, async (client) => {
    if (sets.length) await client.query(`UPDATE carpools SET ${sets.join(", ")}, updated_at = NOW() WHERE carpool_id = $1 AND organization_id = $2`, values);
    if (point) {
      const first = (await client.query("SELECT point_id FROM carpool_points WHERE carpool_id = $1 ORDER BY position, point_id LIMIT 1", [carpoolId])).rows[0];
      if (first) await client.query("UPDATE carpool_points SET label = $2, area_label = $3, lat = $4, lng = $5 WHERE point_id = $1", [first.point_id, point.label, point.area, point.lat, point.lng]);
      else await client.query("INSERT INTO carpool_points (carpool_id, organization_id, label, area_label, lat, lng) VALUES ($1, $2, $3, $4, $5, $6)", [carpoolId, organizationId, point.label, point.area, point.lat, point.lng]);
    }
    if (plan) {
      await client.query("DELETE FROM carpool_plan WHERE carpool_id = $1", [carpoolId]);
      await client.query(
        `INSERT INTO carpool_plan (carpool_id, organization_id, weekday, direction, driver_member_id, time_label)
         SELECT $1, $2, t.weekday, t.direction, t.driver, t.time_label FROM unnest($3::int[], $4::text[], $5::int[], $6::text[]) AS t(weekday, direction, driver, time_label)`,
        [carpoolId, organizationId, plan.map((p) => p.weekday), plan.map((p) => p.direction), plan.map((p) => p.driverMemberId), plan.map((p) => p.time)]
      );
    }
    touchBus(organizationId);
    await audit(client, organizationId, carpoolId, "guardian", guardianId, "updated", [sets.length ? "details" : "", point ? "point" : "", plan ? "plan" : ""].filter(Boolean).join(","));
  });
  return { ok: true };
}

// ── A day's driving: I'm driving, I can't, asking someone, cancelling ─

async function rideOn(db, organizationId, carpoolId, dayKey, direction) {
  const weekday = weekdayOfKey(dayKey);
  const [plan, day] = await Promise.all([
    db.query("SELECT weekday, direction, driver_member_id, time_label FROM carpool_plan WHERE carpool_id = $1 AND weekday = $2 AND direction = $3", [carpoolId, weekday, direction]),
    db.query("SELECT status, driver_member_id, asked_member_id, time_label FROM carpool_days WHERE carpool_id = $1 AND ride_date = $2 AND direction = $3", [carpoolId, dayKey, direction]),
  ]);
  return { ride: planRide(plan.rows[0], day.rows[0]), hasPlan: Boolean(plan.rows[0]), day: day.rows[0] || null };
}

async function setDayRow(db, organizationId, carpoolId, dayKey, direction, { status, driverMemberId = null, askedMemberId = null, time = null, reason = null, by }) {
  await db.query(
    `INSERT INTO carpool_days (carpool_id, organization_id, ride_date, direction, status, driver_member_id, asked_member_id, time_label, reason, set_by_guardian_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (carpool_id, ride_date, direction) DO UPDATE SET status = EXCLUDED.status, driver_member_id = EXCLUDED.driver_member_id,
       asked_member_id = EXCLUDED.asked_member_id, time_label = COALESCE(EXCLUDED.time_label, carpool_days.time_label), reason = EXCLUDED.reason,
       set_by_guardian_id = EXCLUDED.set_by_guardian_id, updated_at = NOW()`,
    [carpoolId, organizationId, dayKey, direction, status, driverMemberId, askedMemberId, time, reason, by]
  );
}

async function checkDayInput(db, organizationId, input) {
  const clock = await schoolClock(db, organizationId);
  const date = String(input.date || "");
  const direction = directionOf(input.direction);
  if (!DAY_KEY.test(date) || !direction) throw new CarpoolError("Choose a day and a ride.", 400);
  if (date < clock.today || date > addDays(clock.today, 30)) throw new CarpoolError("Choose a day in the next month.", 400);
  return { date, direction, clock };
}

async function dayAction(db, ctx, carpoolId, input) {
  const { organizationId, guardianId } = ctx;
  const state = await requireOn(db, organizationId);
  const me = await memberOf(db, organizationId, guardianId, carpoolId);
  if (me.carpool_status !== "active") throw new CarpoolError(me.carpool_status === "suspended" ? "This carpool is suspended by the school." : "This carpool isn't running.", 403);
  const { date, direction } = await checkDayInput(db, organizationId, input);
  const meId = Number(me.member_id);
  const action = String(input.action || "");
  const canDrive = me.role === "owner" || me.role === "driver";
  const notices = require("./carpoolNotices");
  const event = { carpoolId, name: me.name, date, direction };
  if (action === "drive" && canDrive) await assertMayDrive(db, organizationId, guardianId, state.settings);
  const afterCommit = [];
  // One change to one ride at a time: two parents tapping "I'm driving" together can't both be told yes.
  await tx(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(7341, hashtext($1))", [`${organizationId}:${carpoolId}:${date}:${direction}`]);
    const { ride, hasPlan } = await rideOn(client, organizationId, carpoolId, date, direction);
    if (action === "drive") {
      if (!canDrive) throw new CarpoolError("Turn on “I can drive” first.", 403);
      if (ride && ride.status === "cancelled") throw new CarpoolError("This ride is cancelled.", 409);
      if (ride && ride.driverMemberId && ride.driverMemberId !== meId) throw new CarpoolError("Someone else is driving that ride.", 409);
      if (!ride && !hasPlan) {
        const time = TIME_LABEL.test(String(input.time || "")) ? input.time : null;
        await setDayRow(client, organizationId, carpoolId, date, direction, { status: "extra", driverMemberId: meId, time, by: guardianId });
      } else if (!ride || ride.driverMemberId !== meId) {
        await setDayRow(client, organizationId, carpoolId, date, direction, { status: "covered", driverMemberId: meId, by: guardianId });
        afterCommit.push(() => background(notices.substituteCovered(db, organizationId, event, meId)));
      }
    } else if (action === "cant") {
      if (!ride || ride.driverMemberId !== meId) throw new CarpoolError("You aren't the driver for that ride.", 409);
      const askId = toId(input.askMemberId);
      let asked = null;
      if (askId) {
        asked = (await client.query("SELECT member_id, role FROM carpool_members WHERE member_id = $1 AND carpool_id = $2 AND state = 'active' AND role <> 'rider' AND member_id <> $3", [askId, carpoolId, meId])).rows[0];
        if (!asked) throw new CarpoolError("Choose a member who can drive.", 400);
      }
      await setDayRow(client, organizationId, carpoolId, date, direction, { status: asked ? "asked" : "open", askedMemberId: asked ? askId : null, reason: clean(input.reason, 120) || null, by: guardianId });
      afterCommit.push(() => background(notices.substituteNeeded(db, organizationId, event, meId, asked ? askId : null)));
    } else if (action === "ask") {
      const askId = toId(input.askMemberId);
      if (!ride || ride.status === "cancelled" || (ride.driverMemberId && ride.driverMemberId !== meId)) throw new CarpoolError("That ride has a driver.", 409);
      const asked = askId ? (await client.query("SELECT member_id FROM carpool_members WHERE member_id = $1 AND carpool_id = $2 AND state = 'active' AND role <> 'rider'", [askId, carpoolId])).rows[0] : null;
      if (!asked) throw new CarpoolError("Choose a member who can drive.", 400);
      await setDayRow(client, organizationId, carpoolId, date, direction, { status: "asked", askedMemberId: askId, by: guardianId });
      afterCommit.push(() => background(notices.substituteNeeded(db, organizationId, event, meId, askId)));
    } else if (action === "cancel") {
      const mayCancel = me.role === "owner" || (ride && ride.driverMemberId === meId);
      if (!mayCancel) throw new CarpoolError("Only the person who started the carpool or its driver that day can cancel a ride.", 403);
      if (!ride && !hasPlan) throw new CarpoolError("There's no ride that day.", 404);
      await setDayRow(client, organizationId, carpoolId, date, direction, { status: "cancelled", reason: clean(input.reason, 120) || null, by: guardianId });
      afterCommit.push(() => background(notices.cancelled(db, organizationId, event, guardianId)));
    } else if (action === "restore") {
      if (me.role !== "owner") throw new CarpoolError("Only the person who started the carpool can bring a ride back.", 403);
      await client.query("DELETE FROM carpool_days WHERE carpool_id = $1 AND ride_date = $2 AND direction = $3", [carpoolId, date, direction]);
    } else {
      throw new CarpoolError("That isn't something this carpool can do.", 400);
    }
    await audit(client, organizationId, carpoolId, "guardian", guardianId, `day_${action}`, `${date} ${direction}`);
  });
  afterCommit.forEach((run) => run());
  touchBus(organizationId);
  return { ok: true };
}

// ── Today's drive: on my way, arrived, done ──────────────────────

async function runAction(db, ctx, carpoolId, input) {
  const { organizationId, guardianId } = ctx;
  const state = await requireOn(db, organizationId);
  const me = await memberOf(db, organizationId, guardianId, carpoolId);
  if (me.carpool_status !== "active") throw new CarpoolError("This carpool isn't running.", 403);
  const clock = await schoolClock(db, organizationId);
  const direction = directionOf(input.direction);
  const status = String(input.status || "");
  if (!direction || !["on_my_way", "arrived", "done"].includes(status)) throw new CarpoolError("Choose a ride and what to tell the families.", 400);
  const { ride } = await rideOn(db, organizationId, carpoolId, clock.today, direction);
  if (!ride || ride.status === "cancelled") throw new CarpoolError("There's no ride to start right now.", 409);
  if (ride.driverMemberId !== Number(me.member_id)) throw new CarpoolError("Only today's driver can do this.", 403);
  const share = input.share === true && state.settings.allowLocation && status !== "done";
  const row = (await db.query(
    `INSERT INTO carpool_runs (carpool_id, organization_id, ride_date, direction, driver_member_id, status, share_location, started_at, arrived_at, done_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $6 = 'on_my_way' THEN NOW() END, CASE WHEN $6 = 'arrived' THEN NOW() END, CASE WHEN $6 = 'done' THEN NOW() END, NOW())
     ON CONFLICT (carpool_id, ride_date, direction) DO UPDATE SET driver_member_id = EXCLUDED.driver_member_id,
       status = CASE WHEN carpool_runs.status = 'done' OR (carpool_runs.status = 'arrived' AND EXCLUDED.status = 'on_my_way') THEN carpool_runs.status ELSE EXCLUDED.status END,
       share_location = CASE WHEN EXCLUDED.status = 'done' OR carpool_runs.status = 'done' THEN FALSE WHEN $7 THEN TRUE ELSE carpool_runs.share_location END,
       started_at = COALESCE(carpool_runs.started_at, EXCLUDED.started_at), arrived_at = COALESCE(EXCLUDED.arrived_at, carpool_runs.arrived_at),
       done_at = COALESCE(EXCLUDED.done_at, carpool_runs.done_at), updated_at = NOW()
     RETURNING run_id, share_location, status`,
    [carpoolId, organizationId, clock.today, direction, me.member_id, status, share]
  )).rows[0];
  if (status === "done" || !row.share_location) require("./carpoolLive").end(Number(row.run_id));
  else require("./carpoolLive").begin(Number(row.run_id), { organizationId, carpoolId, guardianId });
  await audit(db, organizationId, carpoolId, "guardian", guardianId, `run_${status}`, `${clock.today} ${direction}`);
  // A run only moves forward (on my way, arrived, done): a late tap never brings a finished ride back or tells families again.
  if (status !== "done" && row.status === status) background(require("./carpoolNotices").runUpdate(db, organizationId, { carpoolId, name: me.name, date: clock.today, direction, runId: Number(row.run_id) }, status, guardianId));
  return { runId: Number(row.run_id), status: row.status, sharing: Boolean(row.share_location) };
}

// ── A child's answer for one ride ────────────────────────────────

async function setAnswer(db, ctx, studentId, input) {
  const { organizationId, guardianId } = ctx;
  await requireOn(db, organizationId);
  const children = await childrenOf(db, organizationId, guardianId);
  const child = children.find((c) => c.id === studentId);
  if (!child) throw new CarpoolError("That child's rides aren't available to you.", 403);
  const { date, direction } = await checkDayInput(db, organizationId, input);
  const mode = input.mode === null || input.mode === "" || input.mode === "clear" ? null : String(input.mode);
  if (mode !== null && !RIDE_MODES.includes(mode)) throw new CarpoolError("Choose bus, carpool, parent pickup or walking.", 400);
  if (mode === null) {
    await db.query("DELETE FROM transport_ride_answers WHERE organization_id = $1 AND student_id = $2 AND ride_date = $3 AND direction = $4", [organizationId, studentId, date, direction]);
    touchBus(organizationId);
    return { ok: true };
  }
  if (mode === "bus") {
    const bus = (await db.query("SELECT 1 FROM transport_student_assignments WHERE organization_id = $1 AND student_id = $2 AND active = TRUE LIMIT 1", [organizationId, studentId])).rows;
    if (!bus.length) throw new CarpoolError(`${child.firstName} isn't on a bus.`, 409);
  }
  if (mode === "carpool") {
    // The carpool has to have a ride that day for this child (the answer without it would mean nothing).
    if (!(await carpoolRideFor(db, organizationId, studentId, date, direction))) throw new CarpoolError(`${child.firstName} has no carpool ride then.`, 409);
  }
  await db.query(
    `INSERT INTO transport_ride_answers (organization_id, student_id, ride_date, direction, mode, set_by, set_by_name, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'parent', $6, NOW())
     ON CONFLICT (organization_id, student_id, ride_date, direction) DO UPDATE SET mode = EXCLUDED.mode, set_by = 'parent', set_by_name = EXCLUDED.set_by_name, updated_at = NOW()`,
    [organizationId, studentId, date, direction, mode, clean(ctx.name, 80) || null]
  );
  await audit(db, organizationId, null, "guardian", guardianId, "ride_answer", `s${studentId} ${date} ${direction} ${mode}`);
  touchBus(organizationId);
  return { ok: true };
}

// The bus page's "Riding after all": for this part of the day the child is on the bus, so another answer for it goes, and
// a child who was in a carpool instead of the bus gets an answer of "bus" for it.
async function backToBus(db, organizationId, studentId, dayKey) {
  const state = await stateFor(db, organizationId);
  if (!state.on) return;
  const direction = directionNow(await schoolClock(db, organizationId));
  await db.query(
    "DELETE FROM transport_ride_answers WHERE organization_id = $1 AND student_id = $2 AND ride_date = $3 AND direction = $4 AND mode <> 'bus'",
    [organizationId, studentId, dayKey, direction]
  );
  const ride = (await ridesFor(db, organizationId, [studentId], dayKey)).get(studentId)[direction];
  if (ride.busAssigned && ride.mode !== "bus") {
    await db.query(
      `INSERT INTO transport_ride_answers (organization_id, student_id, ride_date, direction, mode, set_by, updated_at)
       VALUES ($1, $2, $3, $4, 'bus', 'parent', NOW())
       ON CONFLICT (organization_id, student_id, ride_date, direction) DO UPDATE SET mode = 'bus', updated_at = NOW()`,
      [organizationId, studentId, dayKey, direction]
    );
  }
}

// A child's planned carpool ride for a day, ignoring their own answer for it.
async function carpoolRideFor(db, organizationId, studentId, dayKey, direction) {
  const { rows } = await db.query(
    `SELECT mc.carpool_id FROM carpool_member_children mc
       JOIN carpool_members m ON m.member_id = mc.member_id AND m.state = 'active'
       JOIN carpools c ON c.carpool_id = mc.carpool_id AND c.status = 'active'
       JOIN carpool_plan p ON p.carpool_id = c.carpool_id AND p.weekday = $3 AND p.direction = $4
       LEFT JOIN carpool_days d ON d.carpool_id = c.carpool_id AND d.ride_date = $5 AND d.direction = $4
      WHERE mc.organization_id = $1 AND mc.student_id = $2 AND mc.state = 'active' AND COALESCE(d.status, '') <> 'cancelled' LIMIT 1`,
    [organizationId, studentId, weekdayOfKey(dayKey), direction, dayKey]
  );
  return rows[0] ? Number(rows[0].carpool_id) : null;
}

module.exports = {
  touchBus, FEATURE, MODES, DIRECTIONS, RIDE_MODES, DEFAULT_CONSENT, CarpoolError,
  toId, idList, clean, cleanBlock, directionOf, weekdayOfKey, firstAndInitial, fullName, coordinates, navLinks, routeLink, tx,
  ready, resetReady, featureOn, settingsFor, forgetSettings, stateFor, requireOn, saveSettings,
  schoolClock, directionNow, addDays, guardianOf, childrenOf, blockersFor, consentAccepted, acceptConsent, isApprovedDriver, audit,
  planRide, effectiveRide, ridesFor, busExclusions, conflictsFor, cleanPlan, cleanPoint,
  createCarpool, memberOf, detailFor, findNearby, myCarpools, requestJoin, decideJoin, leave, removeMember, leaveMember, updateMe, updateCarpool,
  dayAction, runAction, setAnswer, carpoolRideFor, backToBus, background, idle,
};
