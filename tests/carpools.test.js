// School carpools (utils/carpools.js and friends). The pure rules run anywhere; the rest run on the local test
// database inside a transaction that is always rolled back (school 63's parents Pat 1, Sam 2, Lee 3 and Terry 4;
// children Ann 1, Ben 2, Cora 3 (Pat and Sam), Solo 4 (Lee), Tia 5 (Terry, another class)).
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;

const features = require("../utils/shards/features");
const integrationSwitches = require("../utils/integrationSwitches");
const carpools = require("../utils/carpools");
const notices = require("../utils/carpoolNotices");
const admin = require("../utils/carpoolAdmin");
const views = require("../utils/carpoolViews");
const live = require("../utils/carpoolLive");
const alertRules = require("../utils/alertRules");
const schoolTime = require("../utils/schoolTime");

// The feature is released and Transportation is on, as for a school that has switched carpools on.
features.isOn = () => true;
integrationSwitches.isOn = async () => true;

async function inTransaction(fn) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    carpools.resetReady();
    // The school starts with carpools off and nobody agreed, whatever this copy of the database holds.
    await client.query("DELETE FROM carpool_settings WHERE organization_id = $1", [ORG]);
    await client.query("DELETE FROM carpool_consents WHERE organization_id = $1", [ORG]);
    await client.query("DELETE FROM carpool_approved_drivers WHERE organization_id = $1", [ORG]);
    carpools.forgetSettings(ORG);
    await fn(client);
    await carpools.idle();
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    carpools.resetReady();
    client.release();
    await pool.end();
  }
}

const PAT = { organizationId: ORG, guardianId: 1, name: "Pat Rivera" };
const SAM = { organizationId: ORG, guardianId: 2, name: "Sam Rivera" };
const LEE = { organizationId: ORG, guardianId: 3, name: "Lee Kim" };
const TERRY = { organizationId: ORG, guardianId: 4, name: "Terry Teacher" };
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [{ weekday, direction: "am", time: "07:30" }, { weekday, direction: "pm", time: "15:15" }]);
const POINT = { label: "Library corner", area: "Maple Hill", lat: 5.6037, lng: -0.187 };

async function turnOn(db, mode = "families", extra = {}) {
  await carpools.saveSettings(db, ORG, { mode, allowLocation: true, ...extra }, null);
  for (const ctx of [PAT, SAM, LEE, TERRY]) await carpools.acceptConsent(db, ORG, ctx.guardianId, (await carpools.settingsFor(db, ORG)).consentVersion);
}
const make = (db, ctx = PAT, extra = {}) => carpools.createCarpool(db, ctx, { name: "Maple pool", studentIds: [1, 2], seats: 4, iDrive: true, point: POINT, plan: EVERY_DAY, ...extra });
const todayOf = async (db) => (await carpools.schoolClock(db, ORG)).today;

// ---------- pure rules ----------

test("a weekly plan row and a day's exception make the ride, and a cancelled or open day is never silently driven", () => {
  const plan = { driver_member_id: 7, time_label: "07:30" };
  assert.deepEqual(carpools.planRide(plan, undefined), { status: "planned", driverMemberId: 7, time: "07:30" });
  assert.equal(carpools.planRide(undefined, undefined), null, "no plan, no ride");
  assert.equal(carpools.planRide(undefined, { status: "covered", driver_member_id: 9 }), null, "a substitute needs a ride to cover");
  assert.equal(carpools.planRide(plan, { status: "cancelled" }).status, "cancelled");
  assert.deepEqual(carpools.planRide(plan, { status: "open" }), { status: "open", driverMemberId: null, time: "07:30", askedMemberId: null });
  assert.equal(carpools.planRide(plan, { status: "asked", asked_member_id: 3 }).askedMemberId, 3);
  assert.deepEqual(carpools.planRide(plan, { status: "covered", driver_member_id: 9 }), { status: "planned", driverMemberId: 9, time: "07:30", substitute: true });
  assert.equal(carpools.planRide(undefined, { status: "extra", driver_member_id: 4, time_label: "16:00" }).extra, true, "a one-off ride");
  assert.equal(carpools.planRide({ driver_member_id: null }, undefined).status, "open", "a plan without a driver is open");
});

test("one effective answer per child and ride: the parent's answer, then the carpool, then the bus", () => {
  const carpool = { status: "planned", busChoice: null };
  assert.equal(carpools.effectiveRide({ answer: { mode: "walking" }, carpool, busAssigned: true }).mode, "walking");
  assert.equal(carpools.effectiveRide({ carpool: { ...carpool, busChoice: "carpool" }, busAssigned: true }).mode, "carpool", "the family chose the carpool instead of the bus");
  const both = carpools.effectiveRide({ carpool, busAssigned: true });
  assert.equal(both.mode, "bus", "never on a bus and in a carpool for the same ride");
  assert.equal(both.conflict, true, "and it is flagged for the school");
  assert.equal(carpools.effectiveRide({ carpool: { status: "cancelled", busChoice: "carpool" }, busAssigned: true }).mode, "parent", "a cancelled carpool the bus was given up for needs a parent");
  const cancelled = carpools.effectiveRide({ carpool: { status: "cancelled", busChoice: null } });
  assert.equal(cancelled.mode, "none");
  assert.equal(cancelled.source, "carpool_cancelled", "the family sees it was cancelled");
  assert.equal(carpools.effectiveRide({ busAssigned: true, busNotRiding: true }).mode, "parent");
  assert.equal(carpools.effectiveRide({ busAssigned: true }).mode, "bus");
  assert.equal(carpools.effectiveRide({}).mode, "none");
});

test("a meeting point is rounded, navigation links are built only from real coordinates, and text is cleaned", () => {
  assert.deepEqual(carpools.coordinates("5.60371234", "-0.18701234"), { lat: 5.6037, lng: -0.187 });
  assert.equal(carpools.coordinates("x", "1"), null);
  assert.equal(carpools.coordinates(0, 0), null);
  assert.equal(carpools.coordinates(91, 0), null);
  const nav = carpools.navLinks(5.6037, -0.187);
  assert.match(nav.google, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=5\.6037,-0\.187/);
  assert.match(nav.apple, /^https:\/\/maps\.apple\.com\/\?daddr=5\.6037,-0\.187/);
  assert.match(nav.waze, /^https:\/\/waze\.com\/ul\?ll=5\.6037,-0\.187&navigate=yes/);
  assert.equal(carpools.navLinks(null, 2), null);
  assert.equal(carpools.clean("  a\u0000b \n\n c  ", 10), "a b c");
  assert.equal(carpools.clean("x".repeat(90), 60).length, 60);
  assert.equal(carpools.toId("0x9"), null);
  assert.equal(carpools.toId("12"), 12);
  assert.deepEqual(carpools.idList([1, "2", "0x3", 2, -4]), [1, 2]);
  assert.equal(carpools.weekdayOfKey("2026-12-06"), 7, "Sunday is 7");
  assert.equal(carpools.weekdayOfKey("2026-12-07"), 1, "Monday is 1");
});

test("the school's day, not the server's: a late evening in New York is still the same school day", async () => {
  const asks = (zone) => ({ query: async () => ({ rows: [{ country: "US", saved: zone, has_column: true }] }) });
  const at = new Date("2026-12-06T02:30:00Z");
  schoolTime.forget(999001);
  await schoolTime.entryFor(999001, asks("America/New_York"));
  assert.equal(schoolTime.parts(999001, at).dateKey, "2026-12-05");
  schoolTime.forget(999002);
  await schoolTime.entryFor(999002, asks("Pacific/Auckland"));
  assert.equal(schoolTime.parts(999002, at).dateKey, "2026-12-06");
  assert.equal(carpools.directionNow({ hour: 7 }), "am");
  assert.equal(carpools.directionNow({ hour: 15 }), "pm");
});

test("before the migration has run, nothing here does anything and nothing throws", async () => {
  const notReady = { query: async () => ({ rows: [{ ok: false }] }) };
  carpools.resetReady();
  assert.equal(await carpools.ready(notReady), false);
  assert.equal((await carpools.stateFor(notReady, ORG)).on, false);
  assert.deepEqual(await carpools.busExclusions(notReady, ORG, "2026-12-05"), []);
  assert.deepEqual(await views.parentPage(notReady, ORG, 1, 1), { enabled: false, why: "migration" });
  assert.equal((await views.studentToday(notReady, ORG, 1)).enabled, false);
  assert.equal((await views.classToday(notReady, ORG, 146)).enabled, false);
  assert.equal((await views.pickupToday(notReady, ORG, [1])).size, 0);
  assert.deepEqual(await notices.runSweep(notReady), { schools: 0, told: 0 });
  await assert.rejects(carpools.createCarpool(notReady, PAT, {}), /aren't turned on/);
  carpools.resetReady();
});

test("a busy database never decides whether carpools exist: the last answer is kept", async () => {
  carpools.resetReady();
  const ok = { query: async () => ({ rows: [{ ok: true }] }) };
  assert.equal(await carpools.ready(ok), true);
  carpools.resetReady();
  // After a good answer a failed read keeps it (resetReady clears: ask again, then fail).
  assert.equal(await carpools.ready(ok), true);
  const busy = { query: async () => { throw new Error("timeout"); } };
  assert.equal(await carpools.ready(busy), true);
  carpools.resetReady();
});

test("the alert kinds for carpools are the parent's, in the bell by default and never by text or email until asked", () => {
  const kinds = Object.keys(alertRules.KINDS).filter((k) => k.startsWith("carpool_"));
  assert.deepEqual(kinds.sort(), ["carpool_arrived", "carpool_cancelled", "carpool_decision", "carpool_no_driver", "carpool_on_way", "carpool_request", "carpool_substitute"]);
  for (const kind of kinds) {
    assert.deepEqual(alertRules.KINDS[kind].audiences, ["guardian"], kind);
    assert.equal(alertRules.KINDS[kind].group, "Bus");
    const rule = alertRules.DEFAULTS.guardian.find((r) => r.kind === kind);
    assert.deepEqual(rule.channels, ["bell"], kind);
  }
  assert.ok(!alertRules.kindsFor("guardian", { transportation: true }).some((k) => k.startsWith("carpool_")), "only where the school has carpools on");
  assert.ok(alertRules.kindsFor("guardian", { transportation: true, carpool: true }).includes("carpool_on_way"));
  assert.ok(!alertRules.kindsFor("student", { transportation: true, carpool: true }).some((k) => k.startsWith("carpool_")), "students are not told");
});

test("the Carpools permission is a follow-up of Transportation, hidden until the feature is released", () => {
  const { PERMISSION_OPTIONS, PERMISSIONS, permissionOptionsFor } = require("../middleware/permissionMiddleware");
  const option = PERMISSION_OPTIONS.find((o) => o.key === PERMISSIONS.TRANSPORT_CARPOOLS);
  assert.equal(option.parent, PERMISSIONS.MANAGE_TRANSPORTATION);
  assert.equal(option.sandboxFeature, "transport_carpools");
  assert.ok(permissionOptionsFor({ organizationId: ORG, transportActivated: true }).some((o) => o.key === "transport_carpools"));
  assert.ok(!permissionOptionsFor({ organizationId: ORG, transportActivated: false }).some((o) => o.key === "transport_carpools"), "gone with Transportation");
  const { FEATURES } = require("../utils/shards/features");
  assert.equal(FEATURES.transport_carpools.access, "everyone");
  const { workspaceAccess } = require("../utils/workspaceAccess");
  const held = workspaceAccess({ permissions: ["manage_transportation", "transport_carpools"], featureOn: () => true });
  assert.equal(held.transport.carpools, true);
  assert.equal(workspaceAccess({ permissions: ["manage_transportation"], featureOn: () => true }).transport.carpools, false, "needs its own permission");
  assert.equal(workspaceAccess({ permissions: ["transport_carpools"], featureOn: () => false }).transport.carpools, false, "and the feature");
});

// ---------- creating, consent, joining, leaving ----------

test("a carpool needs the school's mode on and the parent's agreement, and only a parent's own children", { skip }, async () => {
  await inTransaction(async (db) => {
    await assert.rejects(make(db), (e) => e.code === "OFF", "off by default");
    await carpools.saveSettings(db, ORG, { mode: "families" }, null);
    await assert.rejects(make(db), (e) => e.code === "CONSENT", "the text first");
    await assert.rejects(carpools.acceptConsent(db, ORG, 1, 99), (e) => e.code === "CONSENT", "a stale version is refused");
    await carpools.acceptConsent(db, ORG, 1, 1);
    await assert.rejects(make(db, PAT, { studentIds: [4] }), (e) => e.status === 403, "Solo is Lee's child");
    await assert.rejects(make(db, PAT, { studentIds: [] }), /at least one/);
    await assert.rejects(make(db, PAT, { name: "x" }), /name/i);
    await assert.rejects(make(db, PAT, { plan: [] }), /days/);
    await assert.rejects(make(db, PAT, { point: { label: "Library", area: "Maple Hill" } }), /map/);
    await assert.rejects(make(db, PAT, { point: { label: "", area: "Maple Hill", lat: 1, lng: 1 } }), /meeting point/i);
    const made = await make(db);
    assert.equal(made.status, "active");
    const row = (await db.query("SELECT consent_version, consent_at FROM carpool_members WHERE carpool_id = $1", [made.carpoolId])).rows[0];
    assert.equal(row.consent_version, 1, "who agreed to which version, and when");
    assert.ok(row.consent_at);
    // A changed text asks again.
    await carpools.saveSettings(db, ORG, { mode: "families", consentText: `${carpools.DEFAULT_CONSENT}\n\nA new sentence about drivers.` }, null);
    await assert.rejects(make(db, PAT, { name: "Second" }), (e) => e.code === "CONSENT");
  });
});

test("when the school approves each carpool, a new one waits, and the school's answer starts or ends it", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db, "approval");
    const made = await make(db);
    assert.equal(made.status, "pending");
    assert.deepEqual((await views.parentPage(db, ORG, 3, 4)).nearby, [], "nobody can ask to join a carpool the school hasn't approved");
    const waiting = await admin.requests(db, ORG, {});
    assert.equal(waiting.total >= 1, true);
    assert.equal((await admin.overview(db, ORG)).pending, 1);
    await admin.setStatus(db, ORG, made.carpoolId, "approve", {}, { userId: 240 });
    assert.equal((await db.query("SELECT status FROM carpools WHERE carpool_id = $1", [made.carpoolId])).rows[0].status, "active");
    const second = await make(db, PAT, { name: "Other pool", studentIds: [3], plan: [{ weekday: 1, direction: "am", time: "07:30" }] });
    await admin.setStatus(db, ORG, second.carpoolId, "decline", { reason: "not now" }, { userId: 240 });
    assert.equal((await db.query("SELECT status FROM carpools WHERE carpool_id = $1", [second.carpoolId])).rows[0].status, "ended");
    await assert.rejects(admin.setStatus(db, ORG, made.carpoolId, "approve", {}, { userId: 240 }), /is active/);
  });
});

test("asking to join, the owner's answer, and leaving take everything of the parent with them", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const { carpoolId } = await make(db);
    // Lee sees the carpool by neighbourhood only: no name, no point, no phone.
    const found = await carpools.findNearby(db, ORG, 3, 4);
    assert.equal(found.length, 1);
    const text = JSON.stringify(found);
    assert.ok(!/Pat|Rivera|Library corner|5\.60|"lat"|"lng"|phone|\+1555/.test(text), `nothing private in the list: ${text}`);
    assert.equal(found[0].area, "Maple Hill");
    // Lee cannot read the carpool, nor can a parent who isn't in it use its answers.
    await assert.rejects(carpools.detailFor(db, ORG, 3, carpoolId), (e) => e.status === 404);
    await assert.rejects(carpools.requestJoin(db, LEE, carpoolId, { studentIds: [1] }), (e) => e.status === 403, "Ann is not Lee's");
    const asked = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4], note: "Hello", canDrive: true });
    await assert.rejects(carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] }), /already/);
    await assert.rejects(carpools.detailFor(db, ORG, 3, carpoolId), (e) => e.status === 404, "asking is not being in");
    const forOwner = await carpools.detailFor(db, ORG, 1, carpoolId);
    assert.equal(forOwner.requests.length, 1);
    assert.equal(forOwner.requests[0].name, "Lee K.", "first name and an initial");
    assert.ok(!JSON.stringify(forOwner.requests).includes("phone"));
    await assert.rejects(carpools.decideJoin(db, LEE, carpoolId, asked.memberId, "approve"), (e) => e.status === 404 || e.status === 403, "the asker can't answer");
    await carpools.decideJoin(db, PAT, carpoolId, asked.memberId, "approve");
    // Members: names, and a phone only when its owner chose to share it.
    let leeSees = await carpools.detailFor(db, ORG, 3, carpoolId);
    assert.equal(leeSees.members.length, 2);
    assert.ok(leeSees.members.every((m) => m.phone === ""), "no phone until someone shares");
    assert.ok(!JSON.stringify(leeSees).includes("Rivera"), "last names stay home: first name and an initial");
    await carpools.updateMe(db, PAT, carpoolId, { sharePhone: true });
    leeSees = await carpools.detailFor(db, ORG, 3, carpoolId);
    assert.equal(leeSees.members.find((m) => m.name.startsWith("Pat")).phone, "+15555550100");
    assert.equal(leeSees.members.find((m) => m.isMe).phone, "");
    // Leaving removes Lee's children and phone choice and any driving.
    await carpools.updateMe(db, LEE, carpoolId, { sharePhone: true, vehicleNote: "Blue van" });
    await carpools.leave(db, LEE, carpoolId);
    const gone = (await db.query("SELECT state, share_phone, vehicle_note, note FROM carpool_members WHERE member_id = $1", [asked.memberId])).rows[0];
    assert.deepEqual(gone, { state: "left", share_phone: false, vehicle_note: null, note: null });
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM carpool_member_children WHERE member_id = $1", [asked.memberId])).rows[0].n, 0);
    await assert.rejects(carpools.detailFor(db, ORG, 3, carpoolId), (e) => e.status === 404);
    // Declined can ask again; removed by the owner can't.
    const again = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, again.memberId, "approve");
    await carpools.removeMember(db, PAT, carpoolId, again.memberId);
    await assert.rejects(carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] }), (e) => e.status === 403);
  });
});

test("seats are counted, a full carpool says so, and the owner leaving hands it on or ends it", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const { carpoolId } = await make(db, PAT, { studentIds: [1, 2], seats: 2 });
    await assert.rejects(carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] }), (e) => e.code === "FULL");
    await carpools.updateCarpool(db, PAT, carpoolId, { seats: 3 });
    await assert.rejects(carpools.updateCarpool(db, PAT, carpoolId, { seats: 1 }), /needs at least 2 seats/);
    const asked = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, asked.memberId, "approve");
    await carpools.leave(db, PAT, carpoolId);
    const owner = (await db.query("SELECT owner_guardian_id FROM carpools WHERE carpool_id = $1", [carpoolId])).rows[0].owner_guardian_id;
    assert.equal(owner, 3, "the oldest member takes over");
    await carpools.leave(db, LEE, carpoolId);
    assert.equal((await db.query("SELECT status FROM carpools WHERE carpool_id = $1", [carpoolId])).rows[0].status, "ended");
  });
});

// ---------- the bus and other carpools ----------

test("a child on a bus can't also ride a carpool that ride: the parent chooses, and the bus list follows", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    await db.query("INSERT INTO transport_student_assignments (organization_id, student_id) VALUES ($1, 2)", [ORG]);
    await assert.rejects(make(db), (e) => e.code === "BUS_CONFLICT" && /rides the school bus/.test(e.message) && e.extra.students[0].studentId === 2);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM carpools WHERE organization_id = $1 AND name = 'Maple pool'", [ORG])).rows[0].n, 0, "nothing was made");
    const { carpoolId } = await make(db, PAT, { replaceBus: true });
    const kid = (await db.query("SELECT bus_choice FROM carpool_member_children WHERE carpool_id = $1 AND student_id = 2", [carpoolId])).rows[0];
    assert.equal(kid.bus_choice, "carpool");
    const rides = await carpools.ridesFor(db, ORG, [1, 2], clock.today);
    assert.equal(rides.get(2).am.mode, "carpool");
    assert.equal(rides.get(2).pm.mode, "carpool");
    assert.equal(rides.get(1).am.mode, "carpool", "Ann has no bus");
    // The bus driver's list leaves Ben out for the ride the clock is in.
    assert.deepEqual(await carpools.busExclusions(db, ORG, clock.today), [2]);
    // Another carpool the same day and direction is refused too.
    await assert.rejects(make(db, SAM, { name: "Second", studentIds: [2] }), (e) => e.code === "CARPOOL_OVERLAP" && /already in “Maple pool”/.test(e.message));
    // Riding the bus after all (the bus page) takes back today's answer.
    await carpools.setAnswer(db, PAT, 2, { date: clock.today, direction: carpools.directionNow(clock), mode: "bus" });
    assert.deepEqual(await carpools.busExclusions(db, ORG, clock.today), [], "the parent said bus");
  });
});

test("a bus added later never makes a child ride both: the bus wins and the school sees the conflict", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    await make(db);
    await db.query("INSERT INTO transport_student_assignments (organization_id, student_id) VALUES ($1, 1)", [ORG]);
    const ride = (await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).pm;
    assert.equal(ride.mode, "bus");
    assert.equal(ride.conflict, true);
  });
});

// ---------- a day's driving ----------

test("driving: can't, asking someone who must say yes, a substitute, cancelling and bringing a ride back", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db);
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4], canDrive: true });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    const day = (ctx, input) => carpools.dayAction(db, ctx, carpoolId, { date: clock.today, direction: "pm", ...input });
    const ride = async () => (await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).pm.carpool;
    assert.equal((await ride()).driverFirst, "Pat");
    await assert.rejects(day(LEE, { action: "cant" }), /aren't the driver/);
    await assert.rejects(day(LEE, { action: "drive" }), /Someone else is driving/);
    await day(PAT, { action: "cant", askMemberId: lee.memberId });
    assert.equal((await ride()).status, "asked", "asked, not reassigned");
    assert.equal((await ride()).driverFirst, "");
    await day(LEE, { action: "drive" });
    const covered = await ride();
    assert.equal(covered.driverFirst, "Lee");
    assert.equal(covered.substitute, true);
    await assert.rejects(day(SAM, { action: "cancel" }), (e) => e.status === 404 || e.status === 403, "not a member");
    await day(PAT, { action: "cancel" });
    assert.equal((await ride()).status, "cancelled");
    await assert.rejects(day(LEE, { action: "restore" }), /Only the person who started/);
    await day(PAT, { action: "restore" });
    assert.equal((await ride()).driverFirst, "Pat", "the plan is back");
    await assert.rejects(day(PAT, { action: "cant", date: "2020-01-01" }), /next month/);
    await assert.rejects(day(PAT, { action: "dance" }), /isn't something/);
    // One-off ride: a member who can drive adds a day the plan doesn't have.
    const noSunday = await carpools.updateCarpool(db, PAT, carpoolId, { plan: EVERY_DAY.filter((r) => r.weekday !== carpools.weekdayOfKey(clock.today)).map((r) => ({ ...r, driverMemberId: null })) });
    assert.ok(noSunday.ok);
    assert.equal((await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).pm.mode, "none");
    await day(LEE, { action: "drive", time: "16:00" });
    const extra = await ride();
    assert.equal(extra.driverFirst, "Lee");
    assert.equal(extra.time, "16:00");
  });
});

test("a driver who leaves, or whom the school pauses, leaves the ride open, never driven by a stranger", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db);
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4], canDrive: true });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    const plan = (await carpools.detailFor(db, ORG, 1, carpoolId)).plan.map((p) => ({ ...p, driverMemberId: lee.memberId }));
    await carpools.updateCarpool(db, PAT, carpoolId, { plan });
    assert.equal((await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).pm.carpool.driverFirst, "Lee");
    await admin.setMember(db, ORG, carpoolId, lee.memberId, "suspend", { userId: 240 });
    const paused = (await carpools.ridesFor(db, ORG, [1, 4], clock.today));
    assert.equal(paused.get(1).pm.carpool.status, "open");
    assert.equal(paused.get(4).pm.mode, "none", "a paused family's child isn't in the carpool");
    await assert.rejects(carpools.runAction(db, LEE, carpoolId, { direction: "pm", status: "on_my_way" }), (e) => e.status === 404, "a paused member does nothing");
    await admin.setMember(db, ORG, carpoolId, lee.memberId, "restore", { userId: 240 });
    assert.equal((await carpools.ridesFor(db, ORG, [4], clock.today)).get(4).pm.mode, "carpool");
  });
});

test("only the approved may drive when the school says so; the others still ride", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db, "families", { approvedDriversOnly: true });
    await assert.rejects(make(db), (e) => e.code === "NOT_APPROVED");
    await admin.setApprovedDriver(db, ORG, 1, true, { userId: 240 });
    const { carpoolId } = await make(db);
    assert.equal((await admin.approvedDrivers(db, ORG, {})).some((p) => p.guardianId === 1 && p.approved), true);
    await assert.rejects(carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4], canDrive: true }), (e) => e.code === "NOT_APPROVED");
    const rider = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, rider.memberId, "approve");
    await assert.rejects(carpools.updateMe(db, LEE, carpoolId, { canDrive: true }), (e) => e.code === "NOT_APPROVED");
    await admin.setApprovedDriver(db, ORG, 1, false, { userId: 240 });
    await assert.rejects(carpools.dayAction(db, PAT, carpoolId, { action: "drive", date: await todayOf(db), direction: "am" }), (e) => e.code === "NOT_APPROVED", "the mark can be taken back");
  });
});

// ---------- a child's answer for one ride ----------

test("one answer per child, day and direction; the carpool answer needs a ride; clearing goes back to the plan", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    await make(db, PAT, { studentIds: [1] });
    const answer = (mode, extra = {}) => carpools.setAnswer(db, PAT, 1, { date: clock.today, direction: "am", mode, ...extra });
    await answer("parent");
    await answer("walking");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM transport_ride_answers WHERE student_id = 1 AND ride_date = $1 AND direction = 'am'", [clock.today])).rows[0].n, 1, "one row, replaced");
    assert.equal((await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).am.mode, "walking");
    assert.equal((await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).pm.mode, "carpool", "the other direction is untouched");
    await answer("clear");
    assert.equal((await carpools.ridesFor(db, ORG, [1], clock.today)).get(1).am.mode, "carpool");
    await assert.rejects(answer("bus"), /isn't on a bus/);
    await assert.rejects(answer("flying"), /Choose bus/);
    await assert.rejects(carpools.setAnswer(db, PAT, 4, { date: clock.today, direction: "am", mode: "parent" }), (e) => e.status === 403, "Solo is not Pat's");
    await assert.rejects(carpools.setAnswer(db, PAT, 1, { date: "2020-01-01", direction: "am", mode: "parent" }), /next month/);
    await assert.rejects(carpools.setAnswer(db, PAT, 1, { date: clock.today, direction: "noon", mode: "parent" }), /Choose a day/);
    // "Carpool" only where there is a ride.
    await carpools.updateCarpool(db, PAT, (await carpools.myCarpools(db, ORG, 1))[0].carpoolId, { plan: [{ weekday: (carpools.weekdayOfKey(clock.today) % 7) + 1, direction: "am", time: "07:30" }] });
    await assert.rejects(answer("carpool"), /no carpool ride/);
  });
});

// ---------- who is told, and how often ----------

test("on my way and arrived tell the other families once each, never the driver or a child who isn't riding", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db, PAT, { studentIds: [1, 2] });
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    const count = async (kind, guardian) => (await db.query("SELECT COUNT(*)::int AS n FROM alert_events WHERE organization_id = $1 AND kind = $2 AND recipient_id = $3 AND recipient_type = 'guardian'", [ORG, kind, guardian])).rows[0].n;
    const bell = async (guardian) => (await db.query("SELECT COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = $2 AND type = 'alert' AND title LIKE 'Carpool%'", [ORG, guardian])).rows[0].n;
    const before = await bell(3);
    const run = (status) => carpools.runAction(db, PAT, carpoolId, { direction: "pm", status });
    await run("on_my_way");
    await run("on_my_way");
    await carpools.idle();
    assert.equal(await count("carpool_on_way", 3), 1, "once, however many taps");
    assert.equal(await count("carpool_on_way", 1), 0, "not the driver");
    assert.equal((await bell(3)) - before, 1, "in the bell");
    const body = (await db.query("SELECT title, body FROM alert_events WHERE kind = 'carpool_on_way' AND recipient_id = 3 ORDER BY id DESC LIMIT 1")).rows[0];
    assert.ok(!/Kim|Rivera|\+1555|@/.test(`${body.title} ${body.body}`), "first names and the meeting point only");
    assert.match(body.body, /Pat/);
    await run("arrived");
    await carpools.idle();
    assert.equal(await count("carpool_arrived", 3), 1);
    await run("done");
    assert.equal((await db.query("SELECT status FROM carpool_runs WHERE carpool_id = $1 AND ride_date = $2 AND direction = 'pm'", [carpoolId, clock.today])).rows[0].status, "done");
    // Lee's child answered "parent" for the morning: not told about the morning ride.
    await carpools.setAnswer(db, LEE, 4, { date: clock.today, direction: "am", mode: "parent" });
    await carpools.runAction(db, PAT, carpoolId, { direction: "am", status: "on_my_way" });
    await carpools.idle();
    assert.equal(await count("carpool_on_way", 3), 1, "no new notice for a child who isn't riding");
    // Only today's driver may tap.
    await assert.rejects(carpools.runAction(db, LEE, carpoolId, { direction: "am", status: "arrived" }), /Only today's driver/);
    await assert.rejects(carpools.runAction(db, PAT, carpoolId, { direction: "am", status: "flying" }), /Choose a ride/);
  });
});

test("a class that keeps the bus and transport from parents sends them no carpool notice", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const { carpoolId } = await make(db, PAT, { studentIds: [1] });
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    // Pat's own children are in class 146 with Solo: keep transport from parents of class 146.
    await db.query(
      `INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, 146, '{"parents":{"transport":false}}'::jsonb)
       ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings`, [ORG]
    );
    require("../utils/classSettings").forget(ORG);
    await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "on_my_way" });
    await carpools.idle();
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM alert_events WHERE kind = 'carpool_on_way' AND recipient_id = 3")).rows[0].n, 0);
    assert.deepEqual((await carpools.childrenOf(db, ORG, 3)), [], "and Carpool isn't offered for that class");
    require("../utils/classSettings").forget(ORG);
  });
});

test("the reminders: no driver tomorrow (6 pm) and this morning (7 am), in the school's time, once", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    await db.query("UPDATE organizations SET time_zone = 'America/New_York' WHERE organization_id = $1", [ORG]);
    schoolTime.forget(ORG);
    const { carpoolId } = await make(db, PAT, { iDrive: false });
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4], canDrive: true });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    const told = async (kind) => (await db.query("SELECT COUNT(*)::int AS n FROM alert_events WHERE kind = $1 AND ref_key LIKE $2", [kind, `nd:${carpoolId}:%`])).rows[0].n;
    // 6:30 in New York: nothing yet. 18:30: tomorrow's no-driver rides, to the two who can drive.
    const eve = (hour) => new Date(Date.UTC(2026, 11, 9, hour + 5, 30)); // New York is five hours behind UTC in December
    assert.equal((await notices.runSweep(db, { at: eve(6) })).told, 0, "6:30 in the morning is too early");
    assert.equal(await told("carpool_no_driver"), 0);
    const first = await notices.runSweep(db, { at: eve(18) });
    assert.ok(first.told >= 2, "tomorrow morning and afternoon, each to a driver");
    const after = await told("carpool_no_driver");
    await notices.runSweep(db, { at: eve(18) });
    await notices.runSweep(db, { at: eve(19) });
    assert.equal(await told("carpool_no_driver"), after, "never twice for the same ride");
    const title = (await db.query("SELECT title FROM alert_events WHERE kind = 'carpool_no_driver' AND ref_key LIKE $1 LIMIT 1", [`nd:${carpoolId}:%:eve`])).rows[0].title;
    assert.match(title, /No driver yet for tomorrow/);
    // 7:30 in the morning: today's rides.
    await notices.runSweep(db, { at: new Date("2026-12-09T12:30:00Z") });
    assert.ok((await db.query("SELECT COUNT(*)::int AS n FROM alert_events WHERE kind = 'carpool_no_driver' AND ref_key LIKE '%:am7'")).rows[0].n >= 2);
  });
});

test("a ride the school's day says is today is the school's, whatever the server's clock", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    await db.query("UPDATE organizations SET time_zone = 'Pacific/Auckland' WHERE organization_id = $1", [ORG]);
    schoolTime.forget(ORG);
    const auckland = await carpools.schoolClock(db, ORG, new Date("2026-12-05T20:00:00Z"));
    assert.equal(auckland.today, "2026-12-06", "already tomorrow in New Zealand");
    await db.query("UPDATE organizations SET time_zone = 'America/Los_Angeles' WHERE organization_id = $1", [ORG]);
    schoolTime.forget(ORG);
    const la = await carpools.schoolClock(db, ORG, new Date("2026-12-06T03:00:00Z"));
    assert.equal(la.today, "2026-12-05");
    assert.equal(la.weekday, 6, "Saturday evening in Los Angeles");
    schoolTime.forget(ORG);
  });
});

// ---------- what each person is shown ----------

test("a student sees the driver's first name and the meeting point's name, no phone, no coordinates, no last name", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    await carpools.updateMe(db, PAT, (await make(db, PAT, { studentIds: [2] })).carpoolId, { sharePhone: true });
    const card = await views.studentToday(db, ORG, 2);
    assert.equal(card.enabled, true);
    assert.equal(card.items.length, 2);
    assert.match(card.items[0].detail, /Driven by Pat at 7:30 AM · Library corner/);
    assert.ok(!/Rivera|\+1555|5\.6037|-0\.187|"lat"|"lng"|navigat/i.test(JSON.stringify(card)), JSON.stringify(card));
    assert.equal((await views.studentToday(db, ORG, 5)).items.length, 0, "a child in no carpool has nothing to show");
  });
});

test("a student whose class keeps the bus from students sees nothing", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    await make(db, PAT, { studentIds: [2] });
    await db.query(
      `INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, 146, '{"students":{"transport":false}}'::jsonb)
       ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings`, [ORG]
    );
    require("../utils/classSettings").forget(ORG);
    assert.equal((await views.studentToday(db, ORG, 2)).enabled, false);
    require("../utils/classSettings").forget(ORG);
  });
});

test("a class sees names, drivers and status of its own students, never a point, a phone or another class's child", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db, PAT, { studentIds: [1] });
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    const tia = await carpools.requestJoin(db, TERRY, carpoolId, { studentIds: [5] });
    await carpools.decideJoin(db, PAT, carpoolId, tia.memberId, "approve");
    const mine = await views.classToday(db, ORG, 146);
    assert.equal(mine.enabled, true);
    assert.ok(mine.rides.every((r) => r.riders.every((x) => [1, 4].includes(x.studentId))), "Tia is in another class");
    assert.equal(mine.rides[0].otherRiders, 1);
    assert.ok(!/Tia|"lat"|"lng"|phone|navigat|Library|Maple Hill/i.test(JSON.stringify(mine)), JSON.stringify(mine));
    assert.equal(mine.students[1].pm.mode, "carpool");
    const other = await views.classToday(db, ORG, 147);
    assert.ok(other.rides.every((r) => r.riders.every((x) => x.studentId === 5)));
    void clock;
  });
});

test("a carpool driver is an authorised pickup today, only on the days they drive and only for children riding", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db, PAT, { studentIds: [1, 2] });
    let today = await views.pickupToday(db, ORG, [1, 2, 3]);
    assert.deepEqual([...today.keys()].sort(), [1, 2]);
    assert.equal(today.get(1).driver, "Pat Rivera");
    assert.ok(!JSON.stringify([...today.values()]).match(/phone|"lat"|"lng"|\+1555|Maple Hill/));
    // The parent picks Ben up herself today: no carpool driver for him.
    await carpools.setAnswer(db, PAT, 2, { date: clock.today, direction: "pm", mode: "parent" });
    today = await views.pickupToday(db, ORG, [1, 2]);
    assert.deepEqual([...today.keys()], [1]);
    // A day the carpool doesn't run, or a cancelled ride: nobody is authorised.
    await carpools.dayAction(db, PAT, carpoolId, { action: "cancel", date: clock.today, direction: "pm" });
    assert.equal((await views.pickupToday(db, ORG, [1, 2])).size, 0);
    await carpools.dayAction(db, PAT, carpoolId, { action: "restore", date: clock.today, direction: "pm" });
    await carpools.updateCarpool(db, PAT, carpoolId, { plan: EVERY_DAY.filter((r) => r.weekday !== clock.weekday).map((r) => ({ ...r, driverMemberId: null })) });
    assert.equal((await views.pickupToday(db, ORG, [1])).size, 0, "not a day this carpool runs");
  });
});

test("a parent sees the meeting point's coordinates and links only for their own rides", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    await make(db, PAT, { studentIds: [1] });
    const page = await views.parentPage(db, ORG, 1, 1, { name: "Pat" });
    const ride = page.today[1].pm.carpool;
    assert.equal(ride.lat, 5.6037);
    assert.match(ride.nav.google, /destination=5\.6037,-0\.187/);
    assert.equal(page.driving[0].points[0].label, "Library corner");
    assert.ok(page.driving[0].routeLink === null, "one stop has no route");
    // Lee, not in it, sees nothing of the point anywhere.
    const leePage = await views.parentPage(db, ORG, 3, 4, { name: "Lee" });
    assert.ok(!/5\.6037|Library corner|nav|waze/i.test(JSON.stringify(leePage)), "nothing leaks to another family");
    assert.equal(leePage.nearby.length, 1);
  });
});

test("another school's parent, and a parent who isn't linked to the child, reach nothing", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const { carpoolId } = await make(db);
    const other = (await db.query("SELECT organization_id FROM organizations WHERE organization_id <> $1 ORDER BY organization_id LIMIT 1", [ORG])).rows[0].organization_id;
    const stranger = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Eve', 'Elsewhere') RETURNING guardian_id", [other])).rows[0].guardian_id;
    await assert.rejects(carpools.detailFor(db, other, stranger, carpoolId), (e) => e.status === 404 || e.status === 403);
    await assert.rejects(carpools.requestJoin(db, { organizationId: other, guardianId: stranger }, carpoolId, { studentIds: [4] }), (e) => e.status === 403 || e.status === 404);
    await assert.rejects(carpools.createCarpool(db, { organizationId: other, guardianId: stranger }, { name: "Mine", studentIds: [1], point: POINT, plan: EVERY_DAY }), (e) => e.status === 403);
    assert.deepEqual(await carpools.myCarpools(db, other, stranger), []);
    assert.deepEqual((await admin.list(db, other, {})).carpools, [], "the other school's list is its own");
    await assert.rejects(admin.detail(db, other, carpoolId), (e) => e.status === 404);
    await assert.rejects(admin.setStatus(db, other, carpoolId, "suspend", {}, { userId: 1 }), (e) => e.status === 404);
    // A parent not linked to the child: Terry is linked to Tia only.
    await assert.rejects(carpools.requestJoin(db, TERRY, carpoolId, { studentIds: [4] }), (e) => e.status === 403);
    await assert.rejects(carpools.setAnswer(db, TERRY, 1, { date: await todayOf(db), direction: "am", mode: "parent" }), (e) => e.status === 403);
  });
});

test("the school lists, filters, pauses and suspends, and the log has ids only", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const { carpoolId } = await make(db);
    const lee = await carpools.requestJoin(db, LEE, carpoolId, { studentIds: [4] });
    await carpools.decideJoin(db, PAT, carpoolId, lee.memberId, "approve");
    assert.equal((await admin.list(db, ORG, { q: "Maple" })).total >= 1, true);
    assert.equal((await admin.list(db, ORG, { student: "Solo", classId: 146 })).carpools[0].kids, 3);
    assert.equal((await admin.list(db, ORG, { student: "Nobody" })).total, 0);
    assert.equal((await admin.list(db, ORG, { classId: 147 })).total, 0);
    const detail = await admin.detail(db, ORG, carpoolId);
    assert.equal(detail.members.length, 2);
    assert.equal(detail.members[0].children[0].className, "Grade 3");
    // The list's rows carry the classes and what happens today; "today only" keeps the carpools with a ride on the school's day.
    const row = (await admin.list(db, ORG, { q: "Maple" })).carpools.find((c) => c.carpoolId === carpoolId);
    assert.equal(row.classes, "Grade 3");
    assert.ok(Array.isArray(row.today) && row.today.every((r) => ["am", "pm"].includes(r.direction)));
    const todays = await admin.list(db, ORG, { today: "1" });
    assert.equal(todays.carpools.some((c) => c.carpoolId === carpoolId), (await admin.today(db, ORG, {})).rides.some((r) => r.carpoolId === carpoolId));
    assert.ok(Array.isArray(detail.today), "the drawer lists this carpool's rides today");
    await admin.setStatus(db, ORG, carpoolId, "suspend", { reason: "Complaint" }, { userId: 240 });
    assert.equal((await carpools.ridesFor(db, ORG, [1], await todayOf(db))).get(1).pm.mode, "none", "a suspended carpool runs nothing");
    await assert.rejects(carpools.dayAction(db, PAT, carpoolId, { action: "cancel", date: await todayOf(db), direction: "pm" }), /suspended by the school/);
    await assert.rejects(carpools.updateCarpool(db, PAT, carpoolId, { name: "Renamed" }), /suspended/);
    await assert.rejects(carpools.requestJoin(db, TERRY, carpoolId, { studentIds: [5] }), (e) => e.status === 404, "no new requests while suspended");
    await admin.setStatus(db, ORG, carpoolId, "restore", {}, { userId: 240 });
    assert.equal((await carpools.ridesFor(db, ORG, [1], await todayOf(db))).get(1).pm.mode, "carpool");
    const log = (await db.query("SELECT kind, detail, actor_type FROM carpool_events WHERE carpool_id = $1 ORDER BY id", [carpoolId])).rows;
    assert.ok(log.some((e) => e.kind === "school_suspend" && e.actor_type === "staff"));
    assert.ok(log.every((e) => !/@|\+1555|Pat|Lee|Rivera|Maple|Library/.test(`${e.detail || ""}`)), `no names in the log: ${JSON.stringify(log)}`);
  });
});

// ---------- the live position ----------

test("a live position lives in memory only, for the driver's own run, and ends at Done, on leaving, or after 90 minutes", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const clock = await carpools.schoolClock(db, ORG);
    const { carpoolId } = await make(db, PAT, { studentIds: [1] });
    const run = await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "on_my_way", share: true });
    assert.equal(run.sharing, true);
    assert.equal(live.has(run.runId), true);
    assert.equal(live.put(run.runId, 3, { latitude: 1, longitude: 1 }), false, "only the driver can report");
    assert.equal(live.put(run.runId, 1, { latitude: "x", longitude: 1 }), false);
    assert.equal(live.put(run.runId, 1, { latitude: 5.6, longitude: -0.18, headingDeg: 90 }), true);
    assert.equal(live.get(run.runId, { organizationId: ORG, carpoolId }).position.latitude, 5.6);
    assert.equal(live.get(run.runId, { organizationId: 1, carpoolId }), null, "another school's lookup finds nothing");
    assert.equal(live.get(run.runId, { organizationId: ORG, carpoolId: carpoolId + 1 }), null);
    const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name IN ('carpool_runs', 'carpool_days', 'carpool_members', 'carpool_points') AND column_name ~ '(lat|lng|location)'")).rows.map((r) => r.column_name);
    assert.deepEqual(columns.sort(), ["lat", "lng", "share_location"], "a flag and the meeting point: no trail of positions anywhere");
    // The school doesn't allow it: the tap sharing is ignored.
    await carpools.saveSettings(db, ORG, { mode: "families", allowLocation: false }, null);
    const refused = await carpools.runAction(db, PAT, carpoolId, { direction: "am", status: "on_my_way", share: true });
    assert.equal(refused.sharing, false);
    // Done ends it.
    await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "done" });
    assert.equal(live.has(run.runId), false);
    assert.equal(live.get(run.runId), null);
    // Leaving ends a share too.
    await carpools.saveSettings(db, ORG, { mode: "families", allowLocation: true }, null);
    const again = await carpools.runAction(db, PAT, carpoolId, { direction: "am", status: "arrived", share: true });
    assert.equal(live.has(again.runId), true);
    live.endForGuardian(ORG, 1);
    assert.equal(live.has(again.runId), false);
    // After 90 minutes it stops by itself.
    const entry = live.begin(777001, { organizationId: ORG, carpoolId, guardianId: 1 });
    entry.startedAt = Date.now() - live.MAX_SHARE_MS - 1000;
    assert.equal(live.has(777001), false);
    // A driver who keeps posting never brings that ride's share back, and nothing is kept.
    assert.equal(live.put(777001, 1, { latitude: 5.6, longitude: -0.18 }), false);
    assert.equal(live.put(777001, 1, { latitude: 5.6, longitude: -0.18 }), false);
    assert.equal(live.begin(777001, { organizationId: ORG, carpoolId, guardianId: 1 }).fix, null);
    assert.equal(live.get(777001, { organizationId: ORG, carpoolId }), null);
    void clock;
  });
});

test("a ride the school's text and settings don't allow location for never starts sharing, and the answer says what changed", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db, "families", { allowLocation: false });
    const { carpoolId } = await make(db, PAT, { studentIds: [1] });
    const run = await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "on_my_way", share: true });
    assert.equal(run.sharing, false);
    assert.equal(live.has(run.runId), false);
  });
});

test("a child in a carpool keeps the student from being deleted; a child who left the school gives the seat up at the next sweep; a run only moves forward", { skip }, async () => {
  await inTransaction(async (db) => {
    await turnOn(db);
    const guards = require("../utils/recordGuards");
    const { carpoolId } = await make(db, PAT, { studentIds: [1] });
    assert.ok((await guards.savedRecords(db, "student", [1], ORG)).some((r) => /carpool seat/.test(r.text)), "a seat is an attached record");
    assert.ok(!(await guards.savedRecords(db, "student", [3], ORG)).some((r) => /carpool seat/.test(r.text)), "another child has none");
    // Done can't be undone by a late tap, and "on my way" after "arrived" doesn't tell families again.
    const arrived = await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "arrived" });
    const back = await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "on_my_way" });
    assert.equal(back.status, "arrived", "no step back");
    await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "done" });
    const late = await carpools.runAction(db, PAT, carpoolId, { direction: "pm", status: "on_my_way", share: true });
    assert.equal(late.status, "done");
    assert.equal(late.sharing, false, "a finished ride never shares again");
    assert.equal(late.runId, arrived.runId);
    // The school stops the carpool: its live shares end with it.
    live.begin(777002, { organizationId: ORG, carpoolId, guardianId: 1 });
    await admin.setStatus(db, ORG, carpoolId, "suspend", { reason: "test" }, { userId: null });
    assert.equal(live.has(777002), false);
    // A child who graduated no longer holds a seat once the sweep has run.
    await db.query("UPDATE students SET graduated = TRUE WHERE student_id = 1");
    await notices.runSweep(db);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM carpool_member_children WHERE carpool_id = $1 AND student_id = 1", [carpoolId])).rows[0].n, 0);
  });
});

test("together, two approvals can't fill one seat twice and two parents can't both take one ride", { skip: skip || (process.env.SKIP_CARPOOL_RACE === "1" ? "SKIP_CARPOOL_RACE=1" : false) }, async () => {
  // Real connections that commit: the locks are what this checks. Everything it makes is removed again; the children
  // have no class, so no other test's class or school count sees them for the moment they exist.
  const pool = new Pool({ connectionString: url, max: 6 });
  carpools.resetReady();
  const made = { guardians: [], students: [], carpool: null };
  try {
    await pool.query("DELETE FROM carpool_settings WHERE organization_id = $1", [ORG]);
    carpools.forgetSettings(ORG);
    await carpools.saveSettings(pool, ORG, { mode: "families", allowLocation: true }, null);
    const version = (await carpools.settingsFor(pool, ORG)).consentVersion;
    const parentWithChild = async (label) => {
      const student = (await pool.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, 'Race') RETURNING student_id", [ORG, `${label}kid`])).rows[0].student_id;
      const guardian = (await pool.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, $2, 'Race') RETURNING guardian_id", [ORG, label])).rows[0].guardian_id;
      await pool.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [guardian, student]);
      made.guardians.push(guardian); made.students.push(student);
      await carpools.acceptConsent(pool, ORG, guardian, version);
      return { ctx: { organizationId: ORG, guardianId: guardian, name: label }, student };
    };
    const owner = await parentWithChild("Owen"), a = await parentWithChild("Ada"), b = await parentWithChild("Bea");
    const created = await carpools.createCarpool(pool, owner.ctx, { name: "Race pool", studentIds: [owner.student], seats: 2, iDrive: true, point: POINT, plan: EVERY_DAY });
    made.carpool = created.carpoolId;
    const asked = [await carpools.requestJoin(pool, a.ctx, created.carpoolId, { studentIds: [a.student], canDrive: true }), await carpools.requestJoin(pool, b.ctx, created.carpoolId, { studentIds: [b.student], canDrive: true })];
    const answers = await Promise.allSettled(asked.map((x) => carpools.decideJoin(pool, owner.ctx, created.carpoolId, x.memberId, "approve")));
    assert.equal(answers.filter((x) => x.status === "fulfilled").length, 1, "one seat, one approval");
    const kids = (await pool.query("SELECT COUNT(*)::int AS n FROM carpool_member_children WHERE carpool_id = $1 AND state = 'active'", [created.carpoolId])).rows[0].n;
    assert.equal(kids, 2);
    // One ride with no driver: both parents tap "I'm driving" together; one is told yes.
    await carpools.updateCarpool(pool, owner.ctx, created.carpoolId, { seats: 3 });
    const inside = answers.findIndex((x) => x.status === "fulfilled");
    const driver = [a, b][inside];
    await carpools.updateMe(pool, driver.ctx, created.carpoolId, { canDrive: true });
    const clock = await carpools.schoolClock(pool, ORG);
    const day = carpools.addDays(clock.today, 1);
    await carpools.dayAction(pool, owner.ctx, created.carpoolId, { action: "cant", date: day, direction: "am" });
    const claims = await Promise.allSettled([carpools.dayAction(pool, owner.ctx, created.carpoolId, { action: "drive", date: day, direction: "am" }), carpools.dayAction(pool, driver.ctx, created.carpoolId, { action: "drive", date: day, direction: "am" })]);
    assert.equal(claims.filter((x) => x.status === "fulfilled").length, 1, "one driver for one ride");
  } finally {
    await carpools.idle();
    if (made.carpool) await pool.query("DELETE FROM carpools WHERE carpool_id = $1", [made.carpool]);
    await pool.query("DELETE FROM carpool_consents WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await pool.query("DELETE FROM carpool_events WHERE actor_id = ANY($1::int[]) AND actor_type = 'guardian'", [made.guardians]);
    await pool.query("DELETE FROM alert_events WHERE organization_id = $1 AND recipient_id = ANY($2::int[]) AND kind LIKE 'carpool_%'", [ORG, made.guardians]).catch(() => {});
    await pool.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await pool.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await pool.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [made.students]);
    await pool.query("DELETE FROM carpool_settings WHERE organization_id = $1", [ORG]);
    carpools.forgetSettings(ORG);
    carpools.resetReady();
    await pool.end();
  }
});
