"use strict";

// What each person is shown of carpools, built here and nowhere else so the privacy rules sit in one
// place: a parent sees their own rides with the meeting point and navigation links; a student sees
// a read-only card with the driver's first name; a teacher sees names and status for their own class
// and the driver as an authorised pickup that day, never a point on a map or a phone number.
const carpools = require("./carpools");
const carpoolAdmin = require("./carpoolAdmin");
const carpoolLive = require("./carpoolLive");

const MODE_WORDS = { bus: "Bus", carpool: "Carpool", parent: "Parent pickup", walking: "Walking", none: "Not set" };

// One ride of one child for a parent (a member of the carpool).
function rideForParent(ride, meGuardianId) {
  const carpool = ride.carpool;
  return {
    mode: ride.mode, source: ride.source, conflict: ride.conflict === true, busAssigned: ride.busAssigned === true,
    carpool: carpool ? {
      carpoolId: carpool.carpoolId, name: carpool.name, status: carpool.status, time: carpool.time, substitute: carpool.substitute,
      driver: carpool.driverGuardianId ? carpools.firstAndInitial(carpool.driverFirst, carpool.driverLast) : "", driverIsMe: carpool.driverGuardianId === Number(meGuardianId),
      runStatus: carpool.runStatus, runId: carpool.runId, sharing: carpool.shareLocation === true && carpoolLive.has(carpool.runId),
      point: carpool.pointLabel, area: carpool.areaLabel,
      lat: carpool.pointLat === undefined ? null : carpool.pointLat, lng: carpool.pointLng === undefined ? null : carpool.pointLng, nav: carpool.nav || null,
    } : null,
  };
}

// The parent's carpool page: their children, today's ride for each, their carpools, what to join, and any driving today.
async function parentPage(db, organizationId, guardianId, studentId, { name = "" } = {}) {
  const state = await carpools.stateFor(db, organizationId);
  if (!state.on) return { enabled: false, why: state.why };
  const [children, accepted, approved] = await Promise.all([
    carpools.childrenOf(db, organizationId, guardianId),
    carpools.consentAccepted(db, organizationId, guardianId, state.settings),
    carpools.isApprovedDriver(db, organizationId, guardianId),
  ]);
  const clock = await carpools.schoolClock(db, organizationId);
  const selected = children.find((c) => c.id === Number(studentId)) || children[0] || null;
  const [rides, mine, nearby, driving] = await Promise.all([
    carpools.ridesFor(db, organizationId, children.map((c) => c.id), clock.today, { withPoints: true }),
    carpools.myCarpools(db, organizationId, guardianId),
    selected ? carpools.findNearby(db, organizationId, guardianId, selected.id).catch(() => []) : [],
    drivingToday(db, organizationId, guardianId, clock),
  ]);
  const today = {};
  children.forEach((c) => {
    const entry = rides.get(c.id);
    today[c.id] = { am: rideForParent(entry.am, guardianId), pm: rideForParent(entry.pm, guardianId) };
  });
  return {
    enabled: true, mode: state.settings.mode, allowLocation: state.settings.allowLocation, approvedOnly: state.settings.approvedDriversOnly,
    me: { id: guardianId, name, approvedDriver: approved }, consent: { accepted, version: state.settings.consentVersion, text: state.settings.consentText },
    children, selectedId: selected ? selected.id : null, today, date: clock.today, direction: carpools.directionNow(clock), mine, nearby, driving,
  };
}

// The rides this parent drives today (or could take), with who is riding and where each child waits.
async function drivingToday(db, organizationId, guardianId, clock) {
  const memberships = (await db.query(
    `SELECT m.member_id, m.role, c.carpool_id, c.name FROM carpool_members m JOIN carpools c ON c.carpool_id = m.carpool_id AND c.organization_id = $1 AND c.status = 'active'
      WHERE m.organization_id = $1 AND m.guardian_id = $2 AND m.state = 'active'`, [organizationId, guardianId]
  )).rows;
  if (!memberships.length) return [];
  const ids = memberships.map((m) => Number(m.carpool_id));
  const weekday = carpools.weekdayOfKey(clock.today);
  const [plans, days, runs, kids, members, points] = await Promise.all([
    db.query("SELECT carpool_id, direction, driver_member_id, time_label FROM carpool_plan WHERE carpool_id = ANY($1::int[]) AND weekday = $2", [ids, weekday]),
    db.query("SELECT carpool_id, direction, status, driver_member_id, asked_member_id, time_label FROM carpool_days WHERE carpool_id = ANY($1::int[]) AND ride_date = $2", [ids, clock.today]),
    db.query("SELECT run_id, carpool_id, direction, status, share_location FROM carpool_runs WHERE carpool_id = ANY($1::int[]) AND ride_date = $2", [ids, clock.today]),
    db.query(
      `SELECT k.carpool_id, k.student_id, k.point_id, k.needs_booster, s.first_name, m.guardian_id,
              (SELECT json_object_agg(a.direction, a.mode) FROM transport_ride_answers a WHERE a.organization_id = $2 AND a.student_id = k.student_id AND a.ride_date = $3) AS answers
         FROM carpool_member_children k JOIN carpool_members m ON m.member_id = k.member_id AND m.state = 'active'
         JOIN students s ON s.student_id = k.student_id WHERE k.carpool_id = ANY($1::int[]) AND k.state = 'active'`, [ids, organizationId, clock.today]
    ),
    db.query("SELECT m.member_id, gp.first_name, gp.last_name FROM carpool_members m JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id WHERE m.carpool_id = ANY($1::int[]) AND m.state = 'active'", [ids]),
    db.query("SELECT point_id, carpool_id, label, area_label, lat, lng FROM carpool_points WHERE carpool_id = ANY($1::int[]) ORDER BY position, point_id", [ids]),
  ]);
  const nameOf = new Map(members.rows.map((r) => [Number(r.member_id), carpools.firstAndInitial(r.first_name, r.last_name)]));
  const out = [];
  for (const m of memberships) {
    const carpoolId = Number(m.carpool_id);
    for (const direction of carpools.DIRECTIONS) {
      const ride = carpools.planRide(
        plans.rows.find((p) => Number(p.carpool_id) === carpoolId && p.direction === direction),
        days.rows.find((d) => Number(d.carpool_id) === carpoolId && d.direction === direction)
      );
      if (!ride) continue;
      const run = runs.rows.find((r) => Number(r.carpool_id) === carpoolId && r.direction === direction);
      const mine = ride.driverMemberId === Number(m.member_id);
      const canDrive = m.role !== "rider";
      // Only the driver's sheet lists everyone's children and points; others just see the ride.
      const pts = points.rows.filter((p) => Number(p.carpool_id) === carpoolId);
      const riders = kids.rows
        .filter((k) => Number(k.carpool_id) === carpoolId && !((k.answers || {})[direction] && k.answers[direction] !== "carpool"))
        .map((k) => {
          const p = pts.find((x) => Number(x.point_id) === Number(k.point_id)) || pts[0];
          return { firstName: k.first_name || "", needsBooster: k.needs_booster === true, point: p ? p.label : "", ...(mine && p ? { lat: Number(p.lat), lng: Number(p.lng), nav: carpools.navLinks(p.lat, p.lng) } : {}) };
        });
      out.push({
        carpoolId, name: m.name, direction, time: ride.time || "", status: ride.status === "planned" ? (run ? run.status : "planned") : ride.status,
        driver: ride.driverMemberId ? nameOf.get(ride.driverMemberId) || "" : "", mine, canDrive, extra: Boolean(ride.extra),
        runId: run ? Number(run.run_id) : null, sharing: Boolean(run && run.share_location && carpoolLive.has(Number(run.run_id))),
        riders: mine ? riders : [], riderCount: riders.length,
        points: mine ? pts.map((p) => ({ label: p.label, lat: Number(p.lat), lng: Number(p.lng), nav: carpools.navLinks(p.lat, p.lng) })) : [],
        routeLink: mine ? carpools.routeLink(pts) : null,
      });
    }
  }
  return out.sort((a, b) => a.direction.localeCompare(b.direction) || String(a.time).localeCompare(String(b.time)));
}

// A student's own read-only card: how they go to school and home today. First names only, no phone, no map.
async function studentToday(db, organizationId, studentId) {
  const state = await carpools.stateFor(db, organizationId);
  if (!state.on) return { enabled: false };
  const share = (await require("./classSettings").studentsSeeFor(db, organizationId, [studentId]).catch(() => new Map())).get(studentId) || {};
  if (share.transport === false) return { enabled: false };
  const clock = await carpools.schoolClock(db, organizationId);
  const entry = (await carpools.ridesFor(db, organizationId, [studentId], clock.today)).get(studentId);
  const items = [];
  for (const direction of carpools.DIRECTIONS) {
    const ride = entry[direction];
    if (ride.mode === "none") continue;
    const c = ride.carpool;
    let detail = "";
    if (ride.mode === "carpool" && c) {
      detail = c.driverFirst ? `Driven by ${c.driverFirst}${c.time ? ` at ${formatTime(c.time)}` : ""}` : "No driver yet";
      if (c.pointLabel) detail += ` · ${c.pointLabel}`;
      if (c.status === "cancelled") detail = "Cancelled today";
    }
    items.push({ direction, label: direction === "am" ? "Going to school today" : "Going home today", mode: ride.mode, word: MODE_WORDS[ride.mode], detail, status: c ? c.runStatus : null });
  }
  return { enabled: true, items, direction: carpools.directionNow(clock) };
}

function formatTime(label) {
  const [h, m] = String(label).split(":").map(Number);
  return Number.isFinite(h) ? `${(h % 12) || 12}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` : "";
}

// A class's students and the carpools they ride in today, for the class page. Names and status only.
async function classToday(db, organizationId, classId) {
  const state = await carpools.stateFor(db, organizationId);
  if (!state.on) return { enabled: false };
  const clock = await carpools.schoolClock(db, organizationId);
  const { rows } = await db.query("SELECT student_id FROM students WHERE organization_id = $1 AND class_id = $2 AND COALESCE(graduated, FALSE) = FALSE", [organizationId, classId]);
  const ids = rows.map((r) => Number(r.student_id));
  const [rides, board] = await Promise.all([carpools.ridesFor(db, organizationId, ids, clock.today), carpoolAdmin.todayBoard(db, organizationId, clock, { classId })]);
  const students = {};
  ids.forEach((id) => {
    const entry = rides.get(id);
    const chip = (ride) => ({ mode: ride.mode, detail: ride.carpool ? (ride.carpool.driverFirst ? `${ride.carpool.driverFirst}` : "no driver") : "", status: ride.carpool ? ride.carpool.runStatus : null });
    students[id] = { am: chip(entry.am), pm: chip(entry.pm) };
  });
  // Only this class's children are named on a carpool's line.
  const list = board.rides.map((r) => ({ ...r, riders: r.riders.filter((x) => x.classId === classId).map((x) => ({ studentId: x.studentId, name: x.name })), otherRiders: r.riders.filter((x) => x.classId !== classId).length }));
  return { enabled: true, today: clock.today, direction: carpools.directionNow(clock), students, rides: list };
}

// Carpool drivers authorised to pick up today (the afternoon ride), by student: only on the days they drive.
async function pickupToday(db, organizationId, studentIds) {
  const out = new Map();
  const state = await carpools.stateFor(db, organizationId);
  if (!state.on || !studentIds.length) return out;
  const clock = await carpools.schoolClock(db, organizationId);
  const rides = await carpools.ridesFor(db, organizationId, studentIds, clock.today);
  for (const [id, entry] of rides) {
    const c = entry.pm.mode === "carpool" ? entry.pm.carpool : null;
    if (!c || c.status === "cancelled" || !c.driverGuardianId) continue;
    out.set(id, { driver: carpools.fullName(c.driverFirst, c.driverLast), carpool: c.name, time: c.time ? formatTime(c.time) : "", status: c.runStatus });
  }
  return out;
}

module.exports = { parentPage, drivingToday, studentToday, classToday, pickupToday, rideForParent, formatTime, MODE_WORDS };
