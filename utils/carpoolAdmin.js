"use strict";

// The school's side of carpools (Transportation › Carpools): overview, every carpool, requests when
// the school approves each one, today's board, settings, the "Approved driver" mark, and pausing or
// suspending a carpool or a member. Staff see names, classes and meeting-point names, never an address
// (there is none) and never a phone number a family didn't share with its carpool.
const carpools = require("./carpools");
const { CarpoolError, toId, clean } = carpools;

const PAGE_MAX = 100;
const pageOf = (query) => {
  const limit = Math.min(PAGE_MAX, Math.max(5, Number.parseInt(query.limit, 10) || 20));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  return { limit, offset: (page - 1) * limit, page };
};

async function overview(db, organizationId) {
  const clock = await carpools.schoolClock(db, organizationId);
  const [counts, today] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'active')::int AS active, COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
              COUNT(*) FILTER (WHERE status IN ('paused', 'suspended'))::int AS paused,
              (SELECT COUNT(DISTINCT k.student_id)::int FROM carpool_member_children k JOIN carpools c2 ON c2.carpool_id = k.carpool_id AND c2.status = 'active' WHERE k.organization_id = $1 AND k.state = 'active') AS children,
              (SELECT COUNT(*)::int FROM carpool_members m JOIN carpools c3 ON c3.carpool_id = m.carpool_id AND c3.status = 'active' WHERE m.organization_id = $1 AND m.state = 'active') AS families
         FROM carpools WHERE organization_id = $1`, [organizationId]
    ),
    todayBoard(db, organizationId, clock),
  ]);
  const rides = today.rides;
  return {
    ...counts.rows[0], ridesToday: rides.length, noDriverToday: rides.filter((r) => r.warning === "no_driver").length,
    lateToday: rides.filter((r) => r.warning === "late").length, onTheWay: rides.filter((r) => r.status === "on_my_way").length, today: clock.today,
  };
}

const PLAN_SQL = `(SELECT COALESCE(json_agg(json_build_object('weekday', p.weekday, 'direction', p.direction) ORDER BY p.weekday, p.direction), '[]'::json) FROM carpool_plan p WHERE p.carpool_id = c.carpool_id)`;

// All carpools, newest first, with filters and the shared pager's page.
async function list(db, organizationId, query = {}) {
  const { limit, offset } = pageOf(query);
  const where = ["c.organization_id = $1"];
  const values = [organizationId];
  const add = (sql, value) => { values.push(value); where.push(sql.replace("?", `$${values.length}`)); };
  const status = String(query.status || "");
  if (["pending", "active", "paused", "suspended", "ended"].includes(status)) add("c.status = ?", status);
  const q = clean(query.q, 60);
  if (q) {
    values.push(q);
    const i = values.length;
    where.push(`(c.name ILIKE '%' || $${i} || '%' OR EXISTS (SELECT 1 FROM guardian_profiles g WHERE g.guardian_id = c.owner_guardian_id AND (g.first_name || ' ' || g.last_name) ILIKE '%' || $${i} || '%'))`);
  }
  const classId = toId(query.classId);
  if (classId) add("EXISTS (SELECT 1 FROM carpool_member_children k JOIN students s ON s.student_id = k.student_id WHERE k.carpool_id = c.carpool_id AND k.state = 'active' AND s.class_id = ?)", classId);
  // Today only: carpools with a ride on the school's day. Their rides also fill each row's "Today" column.
  const clock = await carpools.schoolClock(db, organizationId);
  const board = await todayBoard(db, organizationId, clock);
  if (query.today === "1" || query.today === 1 || query.today === true) add("c.carpool_id = ANY(?::int[])", [...new Set(board.rides.map((r) => r.carpoolId))]);
  const studentQ = clean(query.student, 60);
  if (studentQ) add("EXISTS (SELECT 1 FROM carpool_member_children k JOIN students s ON s.student_id = k.student_id WHERE k.carpool_id = c.carpool_id AND k.state = 'active' AND (s.first_name || ' ' || s.last_name) ILIKE '%' || ? || '%')", studentQ);
  const base = `FROM carpools c LEFT JOIN guardian_profiles o ON o.guardian_id = c.owner_guardian_id WHERE ${where.join(" AND ")}`;
  const [total, rows] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS n ${base}`, values),
    db.query(
      `SELECT c.carpool_id, c.name, c.status, c.seats, c.suspended_reason, c.created_at, o.first_name AS owner_first, o.last_name AS owner_last,
              (SELECT p.area_label FROM carpool_points p WHERE p.carpool_id = c.carpool_id ORDER BY p.position, p.point_id LIMIT 1) AS area,
              (SELECT string_agg(DISTINCT cl.class_name, ', ' ORDER BY cl.class_name) FROM carpool_member_children k JOIN students s ON s.student_id = k.student_id JOIN classes cl ON cl.class_id = s.class_id WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS classes,
              (SELECT COUNT(*)::int FROM carpool_member_children k WHERE k.carpool_id = c.carpool_id AND k.state = 'active') AS kids,
              (SELECT COUNT(*)::int FROM carpool_members m WHERE m.carpool_id = c.carpool_id AND m.state = 'active') AS families,
              (SELECT MAX(r.ride_date)::text FROM carpool_runs r WHERE r.carpool_id = c.carpool_id AND r.status <> 'planned') AS last_ride,
              ${PLAN_SQL} AS plan
         ${base} ORDER BY c.created_at DESC, c.carpool_id DESC LIMIT ${limit} OFFSET ${offset}`, values
    ),
  ]);
  return {
    total: total.rows[0].n,
    carpools: rows.rows.map((r) => ({
      carpoolId: Number(r.carpool_id), name: r.name, status: r.status, seats: Number(r.seats), reason: r.suspended_reason || "", area: r.area || "",
      owner: carpools.fullName(r.owner_first, r.owner_last) || "—", classes: r.classes || "", kids: r.kids, families: r.families, lastRide: r.last_ride || "", plan: r.plan, createdAt: r.created_at,
      today: board.rides.filter((ride) => ride.carpoolId === Number(r.carpool_id)).map((ride) => ({ direction: ride.direction, status: ride.status, warning: ride.warning, driver: ride.driver, time: ride.time })),
    })),
  };
}

// One carpool for the school: members and their children by name and class, points, plan, recent rides and the audit.
async function detail(db, organizationId, carpoolId) {
  const carpool = (await db.query("SELECT c.*, o.first_name AS owner_first, o.last_name AS owner_last FROM carpools c LEFT JOIN guardian_profiles o ON o.guardian_id = c.owner_guardian_id WHERE c.carpool_id = $1 AND c.organization_id = $2", [carpoolId, organizationId])).rows[0];
  if (!carpool) throw new CarpoolError("That carpool wasn't found.", 404);
  const [members, kids, points, plan, runs, events] = await Promise.all([
    db.query(
      `SELECT m.member_id, m.role, m.state, m.requested_at, m.consent_version, m.consent_at, gp.guardian_id, gp.first_name, gp.last_name,
              EXISTS (SELECT 1 FROM carpool_approved_drivers a WHERE a.organization_id = $2 AND a.guardian_id = m.guardian_id) AS approved
         FROM carpool_members m JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id
        WHERE m.carpool_id = $1 AND m.organization_id = $2 AND m.state IN ('active', 'requested', 'suspended') ORDER BY m.member_id`, [carpoolId, organizationId]
    ),
    db.query(
      `SELECT k.member_id, k.student_id, k.needs_booster, s.first_name, s.last_name, cl.class_name FROM carpool_member_children k
         JOIN students s ON s.student_id = k.student_id LEFT JOIN classes cl ON cl.class_id = s.class_id WHERE k.carpool_id = $1 AND k.organization_id = $2`, [carpoolId, organizationId]
    ),
    db.query("SELECT point_id, label, area_label, lat, lng FROM carpool_points WHERE carpool_id = $1 ORDER BY position, point_id", [carpoolId]),
    db.query("SELECT weekday, direction, driver_member_id, time_label FROM carpool_plan WHERE carpool_id = $1 ORDER BY weekday, direction", [carpoolId]),
    db.query("SELECT ride_date::text AS day, direction, status FROM carpool_runs WHERE carpool_id = $1 ORDER BY ride_date DESC, direction LIMIT 10", [carpoolId]),
    db.query("SELECT kind, actor_type, detail, at FROM carpool_events WHERE organization_id = $1 AND carpool_id = $2 ORDER BY at DESC LIMIT 25", [organizationId, carpoolId]),
  ]);
  const name = new Map(members.rows.map((m) => [Number(m.member_id), carpools.fullName(m.first_name, m.last_name)]));
  const clock = await carpools.schoolClock(db, organizationId);
  const todayRides = carpool.status === "active" ? (await todayBoard(db, organizationId, clock)).rides.filter((r) => r.carpoolId === carpoolId) : [];
  return {
    today: todayRides.map((r) => ({ direction: r.direction, time: r.time, status: r.status, warning: r.warning, driver: r.driver, runId: r.runId, sharing: r.sharing, riders: r.riders.map((x) => x.name) })),
    carpool: { id: carpoolId, name: carpool.name, status: carpool.status, seats: Number(carpool.seats), notes: carpool.notes || "", reason: carpool.suspended_reason || "", owner: carpools.fullName(carpool.owner_first, carpool.owner_last) || "—" },
    members: members.rows.map((m) => ({
      memberId: Number(m.member_id), guardianId: Number(m.guardian_id), name: carpools.fullName(m.first_name, m.last_name), role: m.role, state: m.state, approved: m.approved === true,
      consent: m.consent_version ? `v${m.consent_version}` : "", children: kids.rows.filter((k) => Number(k.member_id) === Number(m.member_id)).map((k) => ({ studentId: Number(k.student_id), name: carpools.fullName(k.first_name, k.last_name), className: k.class_name || "", booster: k.needs_booster === true })),
    })),
    points: points.rows.map((p) => ({ id: Number(p.point_id), label: p.label, area: p.area_label, lat: Number(p.lat), lng: Number(p.lng) })),
    plan: plan.rows.map((p) => ({ weekday: Number(p.weekday), direction: p.direction, driver: p.driver_member_id ? name.get(Number(p.driver_member_id)) || "" : "", time: p.time_label || "" })),
    runs: runs.rows, events: events.rows.map((e) => ({ kind: e.kind, by: e.actor_type, detail: e.detail || "", at: e.at })),
  };
}

// Today: every carpool ride of the school's day, with the driver, who is riding, and what needs attention.
async function todayBoard(db, organizationId, clock, { classId = null, studentQ = "" } = {}) {
  const weekday = carpools.weekdayOfKey(clock.today);
  const [pools, plans, days, runs, kids, members] = await Promise.all([
    db.query("SELECT carpool_id, name FROM carpools WHERE organization_id = $1 AND status = 'active'", [organizationId]),
    db.query("SELECT p.carpool_id, p.direction, p.driver_member_id, p.time_label FROM carpool_plan p JOIN carpools c ON c.carpool_id = p.carpool_id AND c.status = 'active' WHERE p.organization_id = $1 AND p.weekday = $2", [organizationId, weekday]),
    db.query("SELECT carpool_id, direction, status, driver_member_id, asked_member_id, time_label FROM carpool_days WHERE organization_id = $1 AND ride_date = $2", [organizationId, clock.today]),
    db.query("SELECT run_id, carpool_id, direction, status, share_location FROM carpool_runs WHERE organization_id = $1 AND ride_date = $2", [organizationId, clock.today]),
    db.query(
      `SELECT k.carpool_id, k.student_id, s.first_name, s.last_name, s.class_id, cl.class_name,
              (SELECT json_object_agg(a.direction, a.mode) FROM transport_ride_answers a WHERE a.organization_id = $1 AND a.student_id = k.student_id AND a.ride_date = $2) AS answers
         FROM carpool_member_children k JOIN carpool_members m ON m.member_id = k.member_id AND m.state = 'active'
         JOIN carpools c ON c.carpool_id = k.carpool_id AND c.status = 'active'
         JOIN students s ON s.student_id = k.student_id LEFT JOIN classes cl ON cl.class_id = s.class_id
        WHERE k.organization_id = $1 AND k.state = 'active'`, [organizationId, clock.today]
    ),
    db.query("SELECT m.member_id, gp.first_name, gp.last_name FROM carpool_members m JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id WHERE m.organization_id = $1 AND m.state = 'active'", [organizationId]),
  ]);
  const name = new Map(pools.rows.map((r) => [Number(r.carpool_id), r.name]));
  const driverName = new Map(members.rows.map((r) => [Number(r.member_id), carpools.fullName(r.first_name, r.last_name)]));
  const rides = [];
  const keys = new Set([...plans.rows.map((p) => `${p.carpool_id}:${p.direction}`), ...days.rows.filter((d) => d.status === "extra").map((d) => `${d.carpool_id}:${d.direction}`)]);
  for (const key of keys) {
    const [cid, direction] = key.split(":");
    const carpoolId = Number(cid);
    const ride = carpools.planRide(plans.rows.find((p) => Number(p.carpool_id) === carpoolId && p.direction === direction), days.rows.find((d) => Number(d.carpool_id) === carpoolId && d.direction === direction));
    if (!ride) continue;
    const run = runs.rows.find((r) => Number(r.carpool_id) === carpoolId && r.direction === direction);
    const riders = kids.rows
      .filter((k) => Number(k.carpool_id) === carpoolId && !((k.answers || {})[direction] && k.answers[direction] !== "carpool"))
      .map((k) => ({ studentId: Number(k.student_id), name: carpools.fullName(k.first_name, k.last_name), classId: k.class_id ? Number(k.class_id) : null, className: k.class_name || "" }));
    if (classId && !riders.some((r) => r.classId === classId)) continue;
    if (studentQ && !riders.some((r) => r.name.toLowerCase().includes(studentQ.toLowerCase()))) continue;
    let status = ride.status === "planned" ? (run ? run.status : "planned") : ride.status;
    let warning = null;
    if (ride.status === "open" || ride.status === "asked") warning = "no_driver";
    else if (status === "planned" && ride.time && /^\d\d:\d\d$/.test(ride.time)) {
      // Late: still not started 10 minutes to 2 hours after its time (after that the ride is over, not late).
      const late = clock.minutes - (Number(ride.time.slice(0, 2)) * 60 + Number(ride.time.slice(3)));
      if (late > 10 && late <= 120) warning = "late";
    }
    rides.push({
      carpoolId, name: name.get(carpoolId) || "", direction, time: ride.time || "", status, warning, driver: ride.driverMemberId ? driverName.get(ride.driverMemberId) || "" : "",
      riders, runId: run ? Number(run.run_id) : null, sharing: Boolean(run && run.share_location),
    });
  }
  rides.sort((a, b) => a.direction.localeCompare(b.direction) || String(a.time).localeCompare(String(b.time)) || a.name.localeCompare(b.name));
  return { today: clock.today, rides };
}
async function today(db, organizationId, query = {}) {
  const clock = await carpools.schoolClock(db, organizationId);
  return todayBoard(db, organizationId, clock, { classId: toId(query.classId), studentQ: clean(query.student, 60) });
}

// Pending carpools when the school approves each one.
async function requests(db, organizationId, query = {}) {
  return list(db, organizationId, { ...query, status: "pending" });
}

const STATUS_AFTER = { approve: "active", decline: "ended", suspend: "suspended", pause: "paused", restore: "active" };
const FROM = { approve: ["pending"], decline: ["pending"], suspend: ["active", "paused"], pause: ["active"], restore: ["suspended", "paused"] };

async function setStatus(db, organizationId, carpoolId, action, input, actor) {
  if (!STATUS_AFTER[action]) throw new CarpoolError("That isn't something a school can do to a carpool.", 400);
  const current = (await db.query("SELECT status, name FROM carpools WHERE carpool_id = $1 AND organization_id = $2", [carpoolId, organizationId])).rows[0];
  if (!current) throw new CarpoolError("That carpool wasn't found.", 404);
  if (!FROM[action].includes(current.status)) throw new CarpoolError(`This carpool is ${current.status}.`, 409);
  const reason = ["suspend", "decline", "pause"].includes(action) ? clean(input.reason, 200) : "";
  await db.query(
    `UPDATE carpools SET status = $3, suspended_reason = $4, suspended_by = $5, suspended_at = CASE WHEN $3 IN ('suspended', 'paused') THEN NOW() END, updated_at = NOW()
      WHERE carpool_id = $1 AND organization_id = $2`,
    [carpoolId, organizationId, STATUS_AFTER[action], reason || null, actor.userId || null]
  );
  if (STATUS_AFTER[action] !== "active") require("./carpoolLive").endForCarpool(organizationId, carpoolId);
  carpools.touchBus(organizationId);
  await carpools.audit(db, organizationId, carpoolId, "staff", actor.userId, `school_${action}`, reason ? "with a reason" : "");
  // Families hear it neutrally and once.
  const members = (await db.query("SELECT guardian_id FROM carpool_members WHERE carpool_id = $1 AND state = 'active'", [carpoolId])).rows;
  const wording = {
    approve: [`“${current.name}” was approved`, "You can start planning your rides."],
    decline: [`“${current.name}” wasn't approved`, "Ask your school if you have questions."],
    suspend: [`“${current.name}” is paused by your school`, "Rides are on hold. Ask your school if you have questions."],
    pause: [`“${current.name}” is paused by your school`, "Rides are on hold. Ask your school if you have questions."],
    restore: [`“${current.name}” is running again`, "Your school lifted the pause."],
  }[action];
  carpools.background(require("./carpoolNotices").tell(db, organizationId, "carpool_decision", members.map((m) => ({ guardianId: Number(m.guardian_id) })), () => ({
    refKey: `adm:${carpoolId}:${action}:${Date.now()}`, title: wording[0], body: wording[1], link: `/carpool/c/${carpoolId}`,
  })));
  return { ok: true, status: STATUS_AFTER[action] };
}

// Pause a member (their driving and rides stop), bring them back, or remove them.
async function setMember(db, organizationId, carpoolId, memberId, action, actor) {
  const member = (await db.query("SELECT * FROM carpool_members WHERE member_id = $1 AND carpool_id = $2 AND organization_id = $3", [memberId, carpoolId, organizationId])).rows[0];
  if (!member) throw new CarpoolError("That member wasn't found.", 404);
  if (action === "suspend") {
    if (member.state !== "active") throw new CarpoolError("That member isn't active.", 409);
    await db.query("UPDATE carpool_members SET state = 'suspended', share_phone = FALSE WHERE member_id = $1", [memberId]);
    await db.query("UPDATE carpool_plan SET driver_member_id = NULL WHERE carpool_id = $1 AND driver_member_id = $2", [carpoolId, memberId]);
    require("./carpoolLive").endForGuardian(organizationId, Number(member.guardian_id));
  } else if (action === "restore") {
    if (member.state !== "suspended") throw new CarpoolError("That member isn't paused.", 409);
    await db.query("UPDATE carpool_members SET state = 'active' WHERE member_id = $1", [memberId]);
  } else if (action === "remove") {
    if (member.role === "owner") throw new CarpoolError("Pause or end the carpool instead.", 400);
    await carpools.leaveMember(db, organizationId, carpoolId, member, { actorType: "staff", actorId: actor.userId, kind: "school_removed", newState: "removed" });
    return { ok: true };
  } else throw new CarpoolError("That isn't something a school can do to a member.", 400);
  carpools.touchBus(organizationId);
  await carpools.audit(db, organizationId, carpoolId, "staff", actor.userId, `school_member_${action}`, `member=${memberId}`);
  return { ok: true };
}

// "Approved driver": the school's own mark on a parent. Managira runs no background checks.
async function approvedDrivers(db, organizationId, query = {}) {
  const q = clean(query.q, 60);
  const { rows } = await db.query(
    `SELECT g.guardian_id, g.first_name, g.last_name,
            EXISTS (SELECT 1 FROM carpool_approved_drivers a WHERE a.organization_id = $1 AND a.guardian_id = g.guardian_id) AS approved,
            (SELECT string_agg(s.first_name, ', ' ORDER BY s.first_name) FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id WHERE gs.guardian_id = g.guardian_id) AS kids
       FROM guardian_profiles g
      WHERE g.organization_id = $1
        AND ((($2::text <> '') AND length($2::text) >= 2 AND (g.first_name || ' ' || g.last_name) ILIKE '%' || $2::text || '%')
          OR ($2::text = '' AND EXISTS (SELECT 1 FROM carpool_approved_drivers a WHERE a.organization_id = $1 AND a.guardian_id = g.guardian_id)))
        AND EXISTS (SELECT 1 FROM guardian_students gs WHERE gs.guardian_id = g.guardian_id)
      ORDER BY approved DESC, LOWER(g.last_name), LOWER(g.first_name) LIMIT 25`,
    [organizationId, q]
  );
  return rows.map((r) => ({ guardianId: Number(r.guardian_id), name: carpools.fullName(r.first_name, r.last_name), approved: r.approved === true, children: r.kids || "" }));
}

async function setApprovedDriver(db, organizationId, guardianId, on, actor) {
  const guardian = await carpools.guardianOf(db, organizationId, guardianId);
  if (!guardian) throw new CarpoolError("That parent wasn't found.", 404);
  if (on) {
    await db.query(
      "INSERT INTO carpool_approved_drivers (organization_id, guardian_id, marked_by) VALUES ($1, $2, $3) ON CONFLICT (organization_id, guardian_id) DO UPDATE SET marked_by = EXCLUDED.marked_by, marked_at = NOW()",
      [organizationId, guardianId, actor.userId || null]
    );
  } else {
    await db.query("DELETE FROM carpool_approved_drivers WHERE organization_id = $1 AND guardian_id = $2", [organizationId, guardianId]);
  }
  await carpools.audit(db, organizationId, null, "staff", actor.userId, on ? "approved_driver" : "approved_driver_removed", `guardian=${guardianId}`);
  return { ok: true };
}

module.exports = { overview, list, detail, today, todayBoard, requests, setStatus, setMember, approvedDrivers, setApprovedDriver };
