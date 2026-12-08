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
            tsa.assignment_id, b.bus_number, tr.route_name, ts.stop_name,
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
  return rows;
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

async function busTab(db, organizationId, classId, termId, { displayName }) {
  const day = transportBoarding.dayFrom(undefined, organizationId);
  const [rows, school] = await Promise.all([
    kept(`${organizationId}:${classId}:${termId}:bus`, () => busReading(db, organizationId, classId, termId)),
    transportBoarding.schoolDay(db, organizationId, day),
  ]);
  const ids = rows.map((row) => Number(row.student_id));
  const reading = transportBoarding.forStudents(school, ids);
  const name = (row) => displayName({ first_name: row.first_name, last_name: row.last_name });
  const riders = rows.filter((row) => row.assignment_id).map((row) => ({
    id: Number(row.student_id),
    name: name(row),
    initials: initialsOf(row.first_name, row.last_name),
    image: row.image_url || "",
    bus: row.bus_number || "",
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
  return { mode: "carpool", name: c.name, time: c.time || "", driver: carpools.fullName(c.driverFirst, c.driverLast), status, warning };
}

async function membership(db, organizationId, ids) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT k.student_id, c.carpool_id, c.name
       FROM carpool_member_children k
       JOIN carpool_members m ON m.member_id = k.member_id AND m.state = 'active'
       JOIN carpools c ON c.carpool_id = k.carpool_id AND c.status = 'active'
      WHERE k.organization_id = $1 AND k.state = 'active' AND k.student_id = ANY($2::int[])
      ORDER BY c.name, k.carpool_id`,
    [organizationId, ids]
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

async function carpoolTab(db, organizationId, classId, termId, { displayName }) {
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
  const [rides, other] = await Promise.all([
    memberIds.length ? carpools.ridesFor(db, organizationId, memberIds, clock.today) : new Map(),
    otherWays(db, organizationId, ids, clock.today),
  ]);
  const byId = new Map(roster.map((row) => [Number(row.student_id), row]));
  const poolsOf = new Map();
  members.forEach((row) => {
    const id = Number(row.student_id);
    if (!poolsOf.has(id)) poolsOf.set(id, []);
    if (!poolsOf.get(id).includes(row.name)) poolsOf.get(id).push(row.name);
  });
  const name = (row) => displayName({ first_name: row.first_name, last_name: row.last_name });
  const students = memberIds.map((id) => {
    const row = byId.get(id);
    const ride = rides.get(id) || {};
    return { id, name: name(row), initials: initialsOf(row.first_name, row.last_name), image: row.image_url || "", carpools: poolsOf.get(id) || [], am: rideCell(ride.am, clock), pm: rideCell(ride.pm, clock) };
  }).filter((row) => row.name);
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
  };
}

module.exports = { busTab, carpoolTab, initialsOf };
