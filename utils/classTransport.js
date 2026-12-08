"use strict";

// The class workspace's Transportation tab (feature class_transport_tabs): which students of a class
// ride the school bus and which are in a carpool. Each tab is one read for the whole class, however large:
// the roster in one statement, the bus assignments or the carpool memberships in one more (never a query per
// student), kept a few seconds per class so several teachers opening it add no load. Today's riding state
// (not coming, boarded) is the shared per-school read of utils/transportBoarding.js.
const { BoundedMap } = require("./boundedMap");
const transportBoarding = require("./transportBoarding");
const carpools = require("./carpools");

const KEEP_MS = 5000;
const MAX_STUDENTS = 5000;
const cache = new BoundedMap(500);

const initialsOf = (first, last) => `${String(first || "").trim()[0] || ""}${String(last || "").trim()[0] || ""}`.toUpperCase() || "?";

// Cached for a few seconds. Callers get their own copy, so a caller may change what it receives.
async function kept(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value;
  const pending = Promise.resolve().then(load);
  cache.set(key, { at: Date.now(), value: pending });
  try {
    return await pending;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

// The class's students for a term, with the bus assignment (if any) in the same statement. One row per student.
async function busReading(db, organizationId, classId, termId) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (s.student_id)
            s.student_id, s.first_name, s.last_name, s.image_url,
            tsa.assignment_id, tsa.route_id, tsa.stop_id, b.bus_number, tr.route_name, ts.stop_name,
            to_char(COALESCE(tsa.pickup_time, ts.pickup_time), 'HH24:MI') AS pickup_time,
            to_char(COALESCE(tsa.dropoff_time, ts.dropoff_time), 'HH24:MI') AS dropoff_time
       FROM enrolled_students es
       JOIN enrollments e ON e.enrollment_id = es.enrollment_id
       JOIN students s ON s.student_id = es.student_id
       LEFT JOIN transport_student_assignments tsa
              ON tsa.organization_id = e.organization_id AND tsa.student_id = s.student_id AND tsa.active = TRUE
       LEFT JOIN transport_buses b ON b.organization_id = e.organization_id AND b.bus_id = tsa.bus_id
       LEFT JOIN transport_routes tr ON tr.organization_id = e.organization_id AND tr.route_id = tsa.route_id
       LEFT JOIN transport_stops ts ON ts.organization_id = e.organization_id AND ts.stop_id = tsa.stop_id
      WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id = $3
        AND COALESCE(s.graduated, FALSE) = FALSE
      ORDER BY s.student_id, tsa.assignment_id DESC NULLS LAST
      LIMIT $4`,
    [organizationId, termId, classId, MAX_STUDENTS]
  );
  // The map's data, for the routes this class's riders use: the stops of those routes (the road passes through
  // them all) and the school. Two small statements, never one per student or per route.
  const routeIds = [...new Set(rows.map((row) => Number(row.route_id)).filter((id) => id > 0))];
  const [stops, school] = await Promise.all([
    routeIds.length
      ? db.query(
        `SELECT route_id, stop_id, stop_name, latitude, longitude
           FROM transport_stops
          WHERE organization_id = $1 AND route_id = ANY($2::int[]) AND latitude IS NOT NULL AND longitude IS NOT NULL
          ORDER BY route_id, stop_order, stop_name`,
        [organizationId, routeIds]
      ).then((result) => result.rows).catch(() => [])
      : [],
    schoolPoint(db, organizationId),
  ]);
  return { rows, stops, school };
}

// The school's pin, which every map has. Kept a minute: it hardly ever changes.
const schools = new BoundedMap(500);
async function schoolPoint(db, organizationId) {
  const hit = schools.get(organizationId);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const { rows } = await db.query("SELECT geo_lat, geo_lng, organization_address FROM organizations WHERE organization_id = $1", [organizationId]).catch(() => ({ rows: [] }));
  const lat = Number(rows[0] && rows[0].geo_lat);
  const lng = Number(rows[0] && rows[0].geo_lng);
  const ok = rows[0] && rows[0].geo_lat !== null && rows[0].geo_lng !== null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const value = { lat: ok ? lat : null, lng: ok ? lng : null, address: rows[0] ? String(rows[0].organization_address || "") : "" };
  schools.set(organizationId, { at: Date.now(), value });
  return value;
}

// A student's state on the bus today, from the school's shared read: waiting, not coming (and who said so), boarded, didn't board.
function todayOf(reading, studentId) {
  const away = reading.notRiding.find((row) => row.studentId === studentId);
  const events = reading.events.filter((row) => row.studentId === studentId);
  const last = events.length ? events[events.length - 1] : null;
  if (last) return { state: last.boarded ? "boarded" : "missed", at: last.at, stop: last.stop || "" };
  if (away) return { state: "off", by: away.by };
  return { state: "riding" };
}

// What the map draws: each route's stops in order, with how many of this class ride from each, and the school.
function busMap(reading, riders) {
  const perStop = new Map();
  riders.forEach((rider) => { if (rider.stopId) perStop.set(rider.stopId, (perStop.get(rider.stopId) || 0) + 1); });
  const routes = new Map();
  riders.forEach((rider) => {
    if (rider.routeId && !routes.has(rider.routeId)) routes.set(rider.routeId, { id: rider.routeId, name: rider.route || "Route", bus: rider.bus || "", stops: [] });
  });
  reading.stops.forEach((stop) => {
    const route = routes.get(Number(stop.route_id));
    if (route) route.stops.push({ id: Number(stop.stop_id), name: stop.stop_name || "", lat: Number(stop.latitude), lng: Number(stop.longitude), riders: perStop.get(Number(stop.stop_id)) || 0 });
  });
  return { school: reading.school, routes: [...routes.values()] };
}

async function busTab(db, organizationId, classId, termId, { displayName }) {
  const day = transportBoarding.dayFrom(undefined, organizationId);
  const [reading0, school] = await Promise.all([
    kept(`${organizationId}:${classId}:${termId}:bus`, () => busReading(db, organizationId, classId, termId)),
    transportBoarding.schoolDay(db, organizationId, day),
  ]);
  const rows = reading0.rows;
  const ids = rows.map((row) => Number(row.student_id));
  const reading = transportBoarding.forStudents(school, ids);
  const name = (row) => displayName({ first_name: row.first_name, last_name: row.last_name });
  const riders = rows.filter((row) => row.assignment_id).map((row) => ({
    id: Number(row.student_id),
    name: name(row),
    initials: initialsOf(row.first_name, row.last_name),
    image: row.image_url || "",
    bus: row.bus_number || "",
    routeId: Number(row.route_id) || 0,
    stopId: Number(row.stop_id) || 0,
    route: row.route_name || "",
    stop: row.stop_name || "",
    pickup: row.pickup_time || "",
    dropoff: row.dropoff_time || "",
    today: todayOf(reading, Number(row.student_id)),
  }));
  const others = rows.filter((row) => !row.assignment_id).map((row) => [Number(row.student_id), name(row)]);
  const byName = (a, b) => String(a.name || a[1]).localeCompare(String(b.name || b[1]), undefined, { sensitivity: "base" });
  riders.sort(byName);
  others.sort(byName);
  return {
    day,
    total: rows.length,
    riders,
    others,
    routes: new Set(riders.map((rider) => rider.route).filter(Boolean)).size,
    map: busMap(reading0, riders),
    notComing: riders.filter((rider) => rider.today.state === "off").length,
  };
}

// One carpool ride of a member on a day, as a row cell. A ride that isn't a carpool says how the child goes instead.
function rideCell(ride, clock) {
  if (!ride) return { mode: "none" };
  const cell = { mode: ride.mode };
  const c = ride.carpool;
  if (ride.mode !== "carpool" || !c) return cell;
  const status = c.status === "planned" ? c.runStatus || "planned" : c.status;
  let warning = null;
  if (c.status === "open" || c.status === "asked") warning = "no_driver";
  else if (status === "planned" && c.time && /^\d\d:\d\d$/.test(c.time)) {
    // Late: still not started 10 minutes to 2 hours after its time (the same rule as the school's board).
    const late = clock.minutes - (Number(c.time.slice(0, 2)) * 60 + Number(c.time.slice(3)));
    if (late > 10 && late <= 120) warning = "late";
  }
  // A ride that is on its way and shares its position can be followed on the map (staff who hold Carpools only).
  const following = c.shareLocation && status === "on_my_way" && c.runId ? { runId: c.runId } : {};
  return { mode: "carpool", name: c.name, time: c.time || "", driver: carpools.fullName(c.driverFirst, c.driverLast), status, warning, ...following };
}

async function membership(db, organizationId, ids) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT k.student_id, k.point_id, c.carpool_id, c.name
       FROM carpool_member_children k
       JOIN carpool_members m ON m.member_id = k.member_id AND m.state = 'active'
       JOIN carpools c ON c.carpool_id = k.carpool_id AND c.status = 'active'
      WHERE k.organization_id = $1 AND k.state = 'active' AND k.student_id = ANY($2::int[])
      ORDER BY c.name, k.carpool_id`,
    [organizationId, ids]
  );
  return rows;
}

// The meeting points of these carpools, the only places a carpool map shows (a home address is never stored).
async function pointsOf(db, carpoolIds) {
  if (!carpoolIds.length) return [];
  const { rows } = await db.query(
    "SELECT point_id, carpool_id, label, area_label, lat, lng FROM carpool_points WHERE carpool_id = ANY($1::int[]) ORDER BY carpool_id, position, point_id",
    [carpoolIds]
  );
  return rows;
}

// Students who go another way today by a parent's answer (parent pick-up or walking), counted once each.
async function otherWays(db, organizationId, ids, day) {
  if (!ids.length) return { parent: 0, walking: 0 };
  const { rows } = await db.query(
    `SELECT mode, COUNT(DISTINCT student_id)::int AS n
       FROM transport_ride_answers
      WHERE organization_id = $1 AND ride_date = $2 AND mode IN ('parent', 'walking') AND student_id = ANY($3::int[])
      GROUP BY mode`,
    [organizationId, day, ids]
  );
  const out = { parent: 0, walking: 0 };
  rows.forEach((row) => { out[row.mode] = row.n; });
  return out;
}

async function carpoolTab(db, organizationId, classId, termId, { displayName, canPins = false }) {
  const roster = await kept(`${organizationId}:${classId}:${termId}:roster`, async () => {
    const { rows } = await db.query(
      `SELECT s.student_id, s.first_name, s.last_name, s.image_url
         FROM enrolled_students es
         JOIN enrollments e ON e.enrollment_id = es.enrollment_id
         JOIN students s ON s.student_id = es.student_id
        WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id = $3 AND COALESCE(s.graduated, FALSE) = FALSE
        LIMIT $4`,
      [organizationId, termId, classId, MAX_STUDENTS]
    );
    return rows;
  });
  const clock = await carpools.schoolClock(db, organizationId);
  const ids = roster.map((row) => Number(row.student_id));
  const members = await kept(`${organizationId}:${classId}:${termId}:members`, () => membership(db, organizationId, ids));
  const memberIds = [...new Set(members.map((row) => Number(row.student_id)))];
  const carpoolIds = [...new Set(members.map((row) => Number(row.carpool_id)))];
  const [rides, other, school, points] = await Promise.all([
    memberIds.length ? carpools.ridesFor(db, organizationId, memberIds, clock.today) : new Map(),
    otherWays(db, organizationId, ids, clock.today),
    schoolPoint(db, organizationId),
    canPins ? kept(`${organizationId}:${classId}:${termId}:points`, () => pointsOf(db, carpoolIds)) : [],
  ]);
  const byId = new Map(roster.map((row) => [Number(row.student_id), row]));
  const poolsOf = new Map();
  members.forEach((row) => {
    const id = Number(row.student_id);
    if (!poolsOf.has(id)) poolsOf.set(id, []);
    if (!poolsOf.get(id).includes(row.name)) poolsOf.get(id).push(row.name);
  });
  const name = (row) => displayName({ first_name: row.first_name, last_name: row.last_name });
  const pointIdsOf = new Map();
  members.forEach((row) => {
    if (!row.point_id) return;
    const id = Number(row.student_id);
    if (!pointIdsOf.has(id)) pointIdsOf.set(id, []);
    pointIdsOf.get(id).push(Number(row.point_id));
  });
  const carpoolIdsOf = new Map();
  members.forEach((row) => {
    const id = Number(row.student_id);
    if (!carpoolIdsOf.has(id)) carpoolIdsOf.set(id, []);
    carpoolIdsOf.get(id).push(Number(row.carpool_id));
  });
  const students = memberIds.map((id) => {
    const row = byId.get(id);
    const ride = rides.get(id) || {};
    const cells = { am: rideCell(ride.am, clock), pm: rideCell(ride.pm, clock) };
    // Only staff who hold Carpools may follow a position; everyone else's cells carry no run.
    if (!canPins) { delete cells.am.runId; delete cells.pm.runId; }
    return { id, name: name(row), initials: initialsOf(row.first_name, row.last_name), image: row.image_url || "", carpools: poolsOf.get(id) || [], carpoolIds: carpoolIdsOf.get(id) || [], pointIds: pointIdsOf.get(id) || [], ...cells };
  }).filter((row) => row.name);
  // Pins only for people who may already see a carpool's meeting points (the Carpools permission); the rest see the school.
  const poolName = new Map(members.map((row) => [Number(row.carpool_id), row.name]));
  const studentsIn = new Map();
  members.forEach((row) => studentsIn.set(Number(row.carpool_id), (studentsIn.get(Number(row.carpool_id)) || 0) + 1));
  const pins = points
    .map((row) => ({ id: Number(row.point_id), carpoolId: Number(row.carpool_id), carpool: poolName.get(Number(row.carpool_id)) || "", label: row.label || "", area: row.area_label || "", lat: Number(row.lat), lng: Number(row.lng), students: studentsIn.get(Number(row.carpool_id)) || 0 }))
    .filter((pin) => row_ok(pin));
  const pinned = new Set(pins.map((pin) => pin.carpoolId));
  const carpoolMap = {
    school,
    canPins: Boolean(canPins),
    pins,
    unpinned: canPins ? carpoolIds.filter((id) => !pinned.has(id)).map((id) => poolName.get(id)).filter(Boolean) : [],
  };
  const others = roster.filter((row) => !poolsOf.has(Number(row.student_id))).map((row) => [Number(row.student_id), name(row)]);
  const byName = (a, b) => String(a.name || a[1]).localeCompare(String(b.name || b[1]), undefined, { sensitivity: "base" });
  students.sort(byName);
  others.sort(byName);
  const riding = (row) => row.am.mode === "carpool" || row.pm.mode === "carpool";
  const flagged = (row) => [row.am, row.pm].some((cell) => cell.warning);
  return {
    day: clock.today,
    direction: carpools.directionNow(clock),
    total: roster.length,
    students,
    others,
    today: students.filter(riding).length,
    warnings: students.filter(flagged).length,
    otherWays: other,
    map: carpoolMap,
  };
}

function row_ok(pin) {
  return Number.isFinite(pin.lat) && Number.isFinite(pin.lng) && Math.abs(pin.lat) <= 90 && Math.abs(pin.lng) <= 180 && !(pin.lat === 0 && pin.lng === 0);
}

module.exports = { busTab, carpoolTab, initialsOf };
