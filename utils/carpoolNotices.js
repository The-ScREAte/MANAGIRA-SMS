"use strict";

// What carpool families are told, and when. Every notice goes through the alerts people set for
// themselves (utils/alertRules.js: the bell by default, email or text only when chosen) and each is
// kept once per person and event (alert_events), so a double tap never tells anyone twice. Text carries
// first names and the meeting point's name only: never an address, a phone number or a last name.
const alertRules = require("./alertRules");
const carpools = require("./carpools");

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayName = (dayKey) => DAY_NAMES[new Date(`${dayKey}T12:00:00Z`).getUTCDay()];
const when = (event) => `${dayName(event.date)} ${event.direction === "am" ? "morning" : "afternoon"}`;
const listNames = (names) => (names.length <= 1 ? names[0] || "" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

// recipients: [{ guardianId, studentIds? }]. Returns how many people were told.
async function tell(db, organizationId, kind, recipients, build) {
  const byGuardian = new Map();
  recipients.forEach((r) => {
    if (!r || !r.guardianId) return;
    const entry = byGuardian.get(Number(r.guardianId)) || { studentIds: new Set() };
    (r.studentIds || []).forEach((id) => entry.studentIds.add(Number(id)));
    byGuardian.set(Number(r.guardianId), entry);
  });
  if (!byGuardian.size) return 0;
  const { rows } = await db.query(
    "SELECT guardian_id, first_name, email, phone FROM guardian_profiles WHERE organization_id = $1 AND guardian_id = ANY($2::int[])",
    [organizationId, [...byGuardian.keys()]]
  );
  const people = rows.map((r) => ({ type: "guardian", audience: "guardian", id: Number(r.guardian_id), email: String(r.email || "").trim(), phone: String(r.phone || "").trim(), firstName: r.first_name }));
  const rules = await alertRules.loadRules(db, organizationId, people);
  const school = await alertRules.schoolOf(db, organizationId);
  const everyChild = [...new Set([...byGuardian.values()].flatMap((e) => [...e.studentIds]))];
  const see = everyChild.length ? await require("./classSettings").parentsSeeFor(db, organizationId, everyChild).catch(() => new Map()) : new Map();
  let told = 0;
  for (const person of people) {
    const entry = byGuardian.get(person.id);
    const kids = [...entry.studentIds];
    // The school may keep the bus (and so the carpool) or alerts from a class's parents: a notice about that child isn't sent.
    const shown = kids.filter((id) => { const share = see.get(id) || {}; return share.transport !== false && share.alerts !== false; });
    if (kids.length && !shown.length) continue;
    const rule = alertRules.ruleFor(rules.get(`guardian:${person.id}`), kind, shown[0] || 0);
    if (!rule || !rule.enabled) continue;
    const event = build(person, shown);
    if (!event) continue;
    if (await alertRules.deliver(db, organizationId, person, rule, { kind, studentId: shown[0] || null, ...event }, school)) told += 1;
  }
  return told;
}

const activeMembers = async (db, carpoolId, { except = 0, canDrive = false } = {}) => (await db.query(
  `SELECT m.member_id, m.guardian_id, m.role,
          COALESCE((SELECT array_agg(k.student_id) FROM carpool_member_children k WHERE k.member_id = m.member_id AND k.state = 'active'), '{}') AS kids
     FROM carpool_members m WHERE m.carpool_id = $1 AND m.state = 'active' AND m.member_id <> $2 AND ($3::boolean = FALSE OR m.role <> 'rider')`,
  [carpoolId, except, canDrive]
)).rows.map((r) => ({ memberId: Number(r.member_id), guardianId: Number(r.guardian_id), studentIds: (r.kids || []).map(Number) }));

async function requestReceived(db, organizationId, carpool, memberId, requesterId) {
  const ownerId = Number(carpool.owner_guardian_id);
  if (!ownerId) return 0;
  const me = await carpools.guardianOf(db, organizationId, requesterId);
  return tell(db, organizationId, "carpool_request", [{ guardianId: ownerId }], () => ({
    refKey: `req:${memberId}:${Date.now()}`, title: `Request to join “${carpool.name}”`,
    body: `${me ? me.first : "A parent"} asked to join. Open the carpool to answer.`, link: `/carpool/c/${carpool.carpool_id}`,
  }));
}

async function decided(db, organizationId, carpool, guardianId, approved, memberId) {
  return tell(db, organizationId, "carpool_decision", [{ guardianId }], () => ({
    refKey: `dec:${memberId}:${Date.now()}`, title: approved ? `You're in “${carpool.name}”` : `Your request to join “${carpool.name}” wasn't accepted`,
    body: approved ? "Open the carpool to see the days and who drives." : "You can look for another carpool.", link: approved ? `/carpool/c/${carpool.carpoolId}` : "/carpool",
  }));
}

async function substituteNeeded(db, organizationId, event, driverMemberId, askedMemberId) {
  const members = await activeMembers(db, event.carpoolId, { except: driverMemberId, canDrive: true });
  const to = askedMemberId ? members.filter((m) => m.memberId === Number(askedMemberId)) : members;
  const key = `sub:${event.carpoolId}:${event.date}:${event.direction}:${askedMemberId || "open"}:${driverMemberId}`;
  return tell(db, organizationId, "carpool_substitute", to.map((m) => ({ guardianId: m.guardianId })), () => ({
    refKey: key, title: askedMemberId ? `Can you drive ${when(event)}?` : `A driver is needed ${when(event)}`,
    body: `“${event.name}”. Open the carpool to take the ride.`, link: `/carpool/c/${event.carpoolId}`,
  }));
}

async function substituteCovered(db, organizationId, event, driverMemberId) {
  const driver = (await db.query("SELECT gp.first_name FROM carpool_members m JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id WHERE m.member_id = $1", [driverMemberId])).rows[0];
  const members = await activeMembers(db, event.carpoolId, { except: driverMemberId });
  return tell(db, organizationId, "carpool_substitute", members.map((m) => ({ guardianId: m.guardianId, studentIds: m.studentIds })), () => ({
    refKey: `cov:${event.carpoolId}:${event.date}:${event.direction}:${driverMemberId}`, title: `${(driver && driver.first_name) || "A parent"} will drive ${when(event)}`,
    body: `“${event.name}”`, link: `/carpool/c/${event.carpoolId}`,
  }));
}

async function cancelled(db, organizationId, event, byGuardianId) {
  const members = (await activeMembers(db, event.carpoolId)).filter((m) => m.guardianId !== Number(byGuardianId));
  return tell(db, organizationId, "carpool_cancelled", members.map((m) => ({ guardianId: m.guardianId, studentIds: m.studentIds })), () => ({
    refKey: `can:${event.carpoolId}:${event.date}:${event.direction}`, title: `Carpool cancelled ${when(event)}`,
    body: `“${event.name}”. Plan another way for your child.`, link: `/carpool/c/${event.carpoolId}`,
  }));
}

// The families whose children ride today: not the driver, and not a parent who answered another way for this ride.
async function runUpdate(db, organizationId, event, status, driverGuardianId) {
  const { rows } = await db.query(
    `SELECT m.guardian_id, k.student_id, s.first_name FROM carpool_member_children k
       JOIN carpool_members m ON m.member_id = k.member_id AND m.state = 'active'
       JOIN students s ON s.student_id = k.student_id AND s.organization_id = $1
      WHERE k.carpool_id = $2 AND k.state = 'active' AND m.guardian_id <> $3
        AND NOT EXISTS (SELECT 1 FROM transport_ride_answers a WHERE a.organization_id = $1 AND a.student_id = k.student_id AND a.ride_date = $4 AND a.direction = $5 AND a.mode <> 'carpool')`,
    [organizationId, event.carpoolId, driverGuardianId, event.date, event.direction]
  );
  if (!rows.length) return 0;
  const driver = await carpools.guardianOf(db, organizationId, driverGuardianId);
  const point = (await db.query("SELECT label FROM carpool_points WHERE carpool_id = $1 ORDER BY position, point_id LIMIT 1", [event.carpoolId])).rows[0];
  const place = point ? point.label : "the meeting point";
  const by = new Map();
  rows.forEach((r) => {
    const entry = by.get(Number(r.guardian_id)) || { guardianId: Number(r.guardian_id), studentIds: [], names: [] };
    entry.studentIds.push(Number(r.student_id));
    entry.names.push(r.first_name || "your child");
    by.set(entry.guardianId, entry);
  });
  const first = driver ? driver.first : "The driver";
  const kind = status === "arrived" ? "carpool_arrived" : "carpool_on_way";
  return tell(db, organizationId, kind, [...by.values()], (person, shown) => {
    const mine = by.get(person.id);
    const names = listNames(mine.names.filter((_, i) => shown.includes(mine.studentIds[i])));
    const morning = event.direction === "am";
    return {
      refKey: `run:${event.runId}:${status}`,
      title: status === "arrived" ? (morning ? "Carpool driver has arrived" : "Carpool driver is at school") : (morning ? "Carpool is on the way" : "Carpool driver is on the way to school"),
      body: status === "arrived" ? (morning ? `${first} is at ${place} for ${names}.` : `${first} is at school to take ${names} home.`) : (morning ? `${first} is picking up ${names} at ${place}.` : `${first} will take ${names} home.`),
      link: `/carpool?studentId=${mine.studentIds[0]}`,
    };
  });
}

// "No driver" reminders: the evening before (6 pm) and the morning of (7 am), in each school's own time.
async function noDriverFor(db, organizationId, dayKey, tag, { onlyDirection = null } = {}) {
  const weekday = carpools.weekdayOfKey(dayKey);
  const [plans, days, pools] = await Promise.all([
    db.query("SELECT p.carpool_id, p.direction, p.driver_member_id, p.time_label FROM carpool_plan p JOIN carpools c ON c.carpool_id = p.carpool_id AND c.status = 'active' WHERE p.organization_id = $1 AND p.weekday = $2", [organizationId, weekday]),
    db.query("SELECT d.carpool_id, d.direction, d.status, d.driver_member_id, d.asked_member_id, d.time_label FROM carpool_days d JOIN carpools c ON c.carpool_id = d.carpool_id AND c.status = 'active' WHERE d.organization_id = $1 AND d.ride_date = $2", [organizationId, dayKey]),
    db.query("SELECT carpool_id, name FROM carpools WHERE organization_id = $1 AND status = 'active'", [organizationId]),
  ]);
  const name = new Map(pools.rows.map((r) => [Number(r.carpool_id), r.name]));
  let told = 0;
  for (const plan of plans.rows) {
    const day = days.rows.find((d) => d.carpool_id === plan.carpool_id && d.direction === plan.direction);
    const ride = carpools.planRide(plan, day);
    if (!ride || !["open", "asked"].includes(ride.status) || (onlyDirection && plan.direction !== onlyDirection)) continue;
    const members = (await activeMembers(db, Number(plan.carpool_id), { canDrive: true }));
    const event = { carpoolId: Number(plan.carpool_id), name: name.get(Number(plan.carpool_id)) || "Carpool", date: dayKey, direction: plan.direction };
    const label = tag === "eve" ? `No driver yet for tomorrow ${event.direction === "am" ? "morning" : "afternoon"}` : `No driver yet for ${event.direction === "am" ? "this morning" : "this afternoon"}`;
    told += await tell(db, organizationId, "carpool_no_driver", members.map((m) => ({ guardianId: m.guardianId })), () => ({
      refKey: `nd:${event.carpoolId}:${dayKey}:${event.direction}:${tag}`, title: label, body: `“${event.name}”. Open the carpool to take the ride.`, link: `/carpool/c/${event.carpoolId}`,
    }));
  }
  return told;
}

// One sweep for every school with an active carpool. Safe to run as often as wanted: each notice is kept once.
async function runSweep(db, { at } = {}) {
  const summary = { schools: 0, told: 0 };
  if (!(await carpools.ready(db))) return summary;
  // A child who has left or graduated no longer holds a seat (Graduate & Withdraw never touches carpools).
  await db.query("DELETE FROM carpool_member_children k USING students s WHERE s.student_id = k.student_id AND COALESCE(s.graduated, FALSE) = TRUE")
    .catch((error) => console.warn("[Carpools] seats of students who left:", error.message));
  const { rows } = await db.query("SELECT DISTINCT organization_id FROM carpools WHERE status = 'active'");
  for (const row of rows) {
    const organizationId = Number(row.organization_id);
    try {
      const state = await carpools.stateFor(db, organizationId);
      if (!state.on) continue;
      summary.schools += 1;
      const clock = await carpools.schoolClock(db, organizationId, at);
      if (clock.hour >= 18) summary.told += await noDriverFor(db, organizationId, carpools.addDays(clock.today, 1), "eve");
      // From 7 am: today's rides with nobody driving (after noon, only the afternoon ride is still ahead).
      if (clock.hour >= 7 && clock.hour < 18) summary.told += await noDriverFor(db, organizationId, clock.today, "am7", { onlyDirection: clock.hour >= 12 ? "pm" : null });
    } catch (error) {
      console.warn(`[Carpools] reminders for school ${organizationId}:`, error.message);
    }
  }
  return summary;
}

module.exports = { tell, requestReceived, decided, substituteNeeded, substituteCovered, cancelled, runUpdate, noDriverFor, runSweep, when, dayName };
