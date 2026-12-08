// Advanced enrolment (utils/advancedEnrolment.js, utils/transportation.js assignRider): what a form or an import
// may ask for, what a family's request keeps, and that a route or stop that isn't the school's is refused.
// The pure rules run anywhere; the rider checks run on the local test database inside a rolled-back transaction.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";

const advanced = require("../utils/advancedEnrolment");
const transportation = require("../utils/transportation");

const ROUTES = [
  { id: 1, name: "Route 1 - North", code: "R1", stops: [{ id: 11, name: "Elm St & 5th" }, { id: 12, name: "Oak Ave" }] },
  { id: 2, name: "Route 2 - South", code: "", stops: [{ id: 21, name: "Pine Rd" }] },
];

test("a form's choices are read only as plain ids and a yes", () => {
  const read = (fields) => advanced.readChoices((name) => fields[name]);
  assert.deepEqual(read({ advBusRoute: "98", advBusStop: "283", advPortalInvite: "1" }), { bus: { routeId: 98, stopId: 283 }, portal: true });
  assert.deepEqual(read({ advBusRoute: "98" }), { bus: { routeId: 98, stopId: null } });
  assert.equal(read({}), null);
  assert.equal(read({ advBusRoute: "", advBusStop: "5", advPortalInvite: "" }), null, "a stop without a route is nothing");
  // Anything that isn't a plain whole number is never an id.
  for (const bad of ["98 OR 1=1", "0x9", "-1", "1e3", "9".repeat(40), "0", " ", "<script>"]) {
    assert.equal(read({ advBusRoute: bad }), null, `route ${JSON.stringify(bad)}`);
  }
  assert.equal(read({ advPortalInvite: "maybe" }), null);
  assert.deepEqual(read({ advPortalInvite: "on" }), { portal: true });
});

test("a family can only ask for what the school asks, in words that are cleaned", () => {
  const asks = { transport: true, portal: true, rides: ["bus", "family", "walk"] };
  assert.deepEqual(advanced.readRequest({ advRide: "bus", advPickup: "  Elm St \n 5th ", advPortal: "1" }, asks), { ride: "bus", pickup: "Elm St 5th", portal: true });
  // A kind of ride the school doesn't offer (carpool here) is dropped, and a pickup note belongs only to the bus.
  assert.equal(advanced.readRequest({ advRide: "carpool", advPickup: "x" }, asks), null);
  assert.deepEqual(advanced.readRequest({ advRide: "walk", advPickup: "Elm" }, asks), { ride: "walk" });
  // A question the school didn't turn on is never kept, whatever the visitor sent.
  assert.equal(advanced.readRequest({ advRide: "bus", advPortal: "1" }, { transport: false, portal: false, rides: [] }), null);
  assert.deepEqual(advanced.readRequest({ advRide: "bus", advPortal: "1" }, { transport: false, portal: true, rides: [] }), { portal: true });
  assert.equal(advanced.readRequest({ advRide: "bus" }, null), null);
  // Length is capped and control characters are gone.
  const long = advanced.readRequest({ advRide: "bus", advPickup: `a\u0000b${"x".repeat(900)}` }, asks);
  assert.equal(long.pickup.length, advanced.PICKUP_MAX);
  assert.ok(!/\u0000/.test(long.pickup));
  // Markup stays text: it is stored as typed and escaped where it is shown.
  assert.equal(advanced.readRequest({ advRide: "bus", advPickup: "<b>x</b>" }, asks).pickup, "<b>x</b>");
});

test("a request is described for the staff who approve it", () => {
  assert.deepEqual(advanced.describeRequest({ ride: "bus", pickup: "Elm", portal: true }).map((l) => `${l.label}: ${l.text}`), [
    "Getting to school: School bus", "Pickup area: Elm", "Student portal: Would like a login",
  ]);
  assert.deepEqual(advanced.describeRequest(null), []);
  assert.deepEqual(advanced.describeRequest({ ride: "teleport" }), []);
});

test("import columns: a route or stop that isn't the school's is flagged on its row, never dropped silently", () => {
  const options = { bus: true, portal: true };
  const rows = [
    { firstName: "A", studentEmail: "a@x.org", advancedRaw: { route: "route 1 - north", stop: "oak ave", portal: "YES" } },
    { firstName: "B", studentEmail: "", advancedRaw: { route: "R1", stop: "", portal: "" } },
    { firstName: "C", studentEmail: "c@x.org", advancedRaw: { route: "Route 9", stop: "Elm", portal: "" } },
    { firstName: "D", studentEmail: "d@x.org", advancedRaw: { route: "Route 1 - North", stop: "Pine Rd", portal: "" } },
    { firstName: "E", studentEmail: "", advancedRaw: { route: "", stop: "Oak Ave", portal: "yes" } },
    { firstName: "F", studentEmail: "f@x.org", advancedRaw: { route: "", stop: "", portal: "perhaps" } },
    { firstName: "G", studentEmail: "g@x.org" },
  ];
  advanced.resolveImportRows(rows, options, ROUTES);
  const by = Object.fromEntries(rows.map((r) => [r.firstName, r]));
  assert.deepEqual(by.A.advanced, { routeId: 1, stopId: 12, portal: true, flagged: [] });
  assert.deepEqual(by.B.advanced, { routeId: 1, flagged: [] }, "a route's code finds it");
  assert.deepEqual(by.C.advanced, { flagged: ["bus"] });
  assert.match(by.C.customIssues[0].reason, /isn't one of your routes/);
  assert.deepEqual(by.D.advanced, { routeId: 1, flagged: ["bus"] }, "the route is kept, the stop of another route is not");
  assert.match(by.D.customIssues[0].reason, /isn't a stop on Route 1 - North/);
  assert.match(by.E.customIssues.map((i) => i.reason).join(" "), /needs a bus route as well/);
  assert.match(by.E.customIssues.map((i) => i.reason).join(" "), /needs the student's email/);
  assert.match(by.F.customIssues[0].reason, /use Yes or No/);
  assert.equal(by.G.advanced, undefined);
  rows.forEach((r) => assert.equal(r.advancedRaw, undefined, "the raw cells never travel on"));
  // A school without buses ignores the bus columns even if the data carries them.
  const noBus = [{ firstName: "H", studentEmail: "h@x.org", advancedRaw: { route: "Route 1 - North", stop: "", portal: "yes" } }];
  advanced.resolveImportRows(noBus, { bus: false, portal: true }, ROUTES);
  assert.deepEqual(noBus[0].advanced, { portal: true, flagged: [] });
});

test("after saving, each failure is a plain sentence naming the student and where to set it later", async () => {
  const ctx = {
    organizationId: 63,
    can: { bus: false, portal: true },
    inviteStudent: async (id) => { if (id === 2) throw new advanced.AdvancedError("the student has no email address yet"); return { message: "ok" }; },
  };
  const results = await advanced.apply({ query: async () => ({ rows: [] }) }, ctx, [
    { studentId: 1, name: "Mia Adams", choices: { portal: true } },
    { studentId: 2, name: "Noah Bell", choices: { portal: true, bus: { routeId: 1, stopId: null } } },
    { studentId: 3, name: "Nobody", choices: null },
  ]);
  assert.equal(results.length, 3);
  const said = advanced.summarize(results);
  assert.equal(said.success, "1 portal invitation sent.");
  assert.equal(said.errors.length, 2);
  assert.match(said.errors[0], /^Noah Bell was added\. Bus assignment didn't go through: .* You can set it on their Transport tab\.$/);
  assert.match(said.errors[1], /^Noah Bell was added\. The portal invitation didn't go through: the student has no email address yet\. You can set it on their student page\.$/);
  // Nothing unexpected leaks: an unknown error is not shown.
  const odd = await advanced.apply({}, { organizationId: 63, can: { bus: false, portal: true }, inviteStudent: async () => { throw new Error("connect ECONNREFUSED 10.0.0.1:5432"); } }, [{ studentId: 5, name: "Eve", choices: { portal: true } }]);
  assert.ok(!/ECONNREFUSED/.test(advanced.summarize(odd).errors[0]));
});

test("the application asks only what the school turned on AND has", async () => {
  const features = require("../utils/shards/features");
  const carpools = require("../utils/carpools");
  const switches = require("../utils/integrationSwitches");
  const realOn = features.isOn, realState = carpools.stateFor, realSwitch = switches.isOn;
  try {
    const make = (saved, { transportation, portal }) => ({
      query: async (sql) => {
        if (/admission_asks/.test(sql)) return { rows: [{ asks: saved }] };
        if (/transportation_activated/.test(sql)) return { rows: [{ transportation_activated: transportation }] };
        if (/student_portal_activated/.test(sql)) return { rows: [{ student_portal_activated: portal }] };
        return { rows: [{}] };
      },
    });
    features.isOn = () => true;
    switches.isOn = async () => true;
    carpools.stateFor = async () => ({ on: false });
    assert.deepEqual(await advanced.asksFor(make({ transport: true, portal: true }, { transportation: true, portal: true }), 63), { transport: true, portal: true, rides: ["bus", "family", "walk"] });
    // Nothing is asked until the school turns it on, whatever it has.
    assert.equal(await advanced.asksFor(make({}, { transportation: true, portal: true }), 63), null);
    assert.equal(await advanced.asksFor(make(null, { transportation: true, portal: true }), 63), null);
    // A question for something the school doesn't have is not asked.
    assert.deepEqual(await advanced.asksFor(make({ transport: true, portal: true }, { transportation: false, portal: true }), 63), { transport: false, portal: true, rides: [] });
    assert.equal(await advanced.asksFor(make({ transport: true, portal: true }, { transportation: false, portal: false }), 63), null);
    // Carpools join the rides only while the school has them on.
    carpools.stateFor = async () => ({ on: true });
    assert.deepEqual((await advanced.asksFor(make({ transport: true }, { transportation: true, portal: false }), 63)).rides, ["bus", "carpool", "family", "walk"]);
    // With the feature off, nothing is asked.
    features.isOn = () => false;
    assert.equal(await advanced.asksFor(make({ transport: true, portal: true }, { transportation: true, portal: true }), 63), null);
  } finally {
    features.isOn = realOn; carpools.stateFor = realState; switches.isOn = realSwitch;
  }
});

async function inTransaction(fn) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

test("a rider goes only on this school's running route and a stop of that route", { skip }, async () => {
  await inTransaction(async (db) => {
    const student = (await db.query("SELECT student_id FROM students WHERE organization_id = 63 AND COALESCE(graduated, FALSE) = FALSE ORDER BY student_id LIMIT 1")).rows[0].student_id;
    const org = (await db.query("SELECT organization_id FROM organizations WHERE organization_id <> 63 ORDER BY organization_id LIMIT 1")).rows[0].organization_id;
    const mine = (await db.query("SELECT route_id FROM transport_routes WHERE organization_id = 63 AND COALESCE(route_status, 'active') = 'active' ORDER BY route_id LIMIT 1")).rows[0].route_id;
    const myStop = (await db.query("SELECT stop_id FROM transport_stops WHERE organization_id = 63 AND route_id = $1 ORDER BY stop_id LIMIT 1", [mine])).rows[0].stop_id;
    const otherStop = (await db.query("SELECT stop_id FROM transport_stops WHERE organization_id = 63 AND route_id <> $1 ORDER BY stop_id LIMIT 1", [mine])).rows[0].stop_id;
    const foreign = (await db.query("INSERT INTO transport_routes (organization_id, route_name, route_status) VALUES ($1, 'Foreign route', 'active') RETURNING route_id", [org])).rows[0].route_id;
    const paused = (await db.query("INSERT INTO transport_routes (organization_id, route_name, route_status) VALUES (63, 'Paused route', 'inactive') RETURNING route_id")).rows[0].route_id;
    const refused = async (input, pattern) => assert.rejects(transportation.assignRider(db, { organizationId: 63, studentId: student, ...input }), (error) => error instanceof transportation.RiderError && pattern.test(error.message));
    await refused({ routeId: foreign }, /isn't one of your school's routes/);
    await refused({ routeId: 99999999 }, /isn't one of your school's routes/);
    await refused({ routeId: paused }, /isn't running/);
    await refused({ routeId: mine, stopId: otherStop }, /isn't on the chosen route/);
    await refused({ routeId: mine, stopId: 99999999 }, /isn't one of your school's stops/);
    await refused({ routeId: mine, studentId: 99999999 }, /student couldn't be found/);
    await refused({ routeId: null }, /Choose a route/);
    await db.query("DELETE FROM transport_student_assignments WHERE organization_id = 63 AND student_id = $1", [student]);
    await transportation.assignRider(db, { organizationId: 63, studentId: student, routeId: mine, stopId: myStop, homeAddress: "1 Main St" });
    // Pressed twice, or set again: one row, the last choice.
    await transportation.assignRider(db, { organizationId: 63, studentId: student, routeId: mine, stopId: null });
    const rows = (await db.query("SELECT route_id, stop_id, active, home_address FROM transport_student_assignments WHERE organization_id = 63 AND student_id = $1", [student])).rows;
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].route_id), Number(mine));
    assert.equal(rows[0].stop_id, null);
    assert.equal(rows[0].active, true);
    assert.equal(rows[0].home_address, "1 Main St", "an address already there is kept when none is given");
    // The student is the school's: another school's student is refused.
    const outsider = (await db.query("SELECT student_id FROM students WHERE organization_id <> 63 LIMIT 1")).rows[0];
    if (outsider) await refused({ routeId: mine, studentId: outsider.student_id }, /student couldn't be found/);
  });
});

test("the route list is this school's running routes with their stops, in order", { skip }, async () => {
  await inTransaction(async (db) => {
    const routes = await advanced.busData(db, 63);
    assert.ok(routes.length > 0);
    routes.forEach((route) => {
      assert.ok(Number.isInteger(route.id));
      route.stops.forEach((stop) => assert.ok(Number.isInteger(stop.id) && stop.name));
    });
    const foreignOrg = (await db.query("SELECT organization_id FROM organizations WHERE organization_id <> 63 ORDER BY organization_id LIMIT 1")).rows[0].organization_id;
    assert.deepEqual(await advanced.busData(db, foreignOrg), [], "another school has no routes here");
  });
});

test("many riders are placed in one go, each answered on its own", { skip }, async () => {
  await inTransaction(async (db) => {
    const students = (await db.query("SELECT student_id FROM students WHERE organization_id = 63 AND COALESCE(graduated, FALSE) = FALSE ORDER BY student_id LIMIT 4")).rows.map((r) => r.student_id);
    const mine = (await db.query("SELECT route_id FROM transport_routes WHERE organization_id = 63 AND COALESCE(route_status, 'active') = 'active' ORDER BY route_id LIMIT 1")).rows[0].route_id;
    const myStop = (await db.query("SELECT stop_id FROM transport_stops WHERE organization_id = 63 AND route_id = $1 ORDER BY stop_id LIMIT 1", [mine])).rows[0].stop_id;
    const otherStop = (await db.query("SELECT stop_id FROM transport_stops WHERE organization_id = 63 AND route_id <> $1 ORDER BY stop_id LIMIT 1", [mine])).rows[0].stop_id;
    await db.query("DELETE FROM transport_student_assignments WHERE organization_id = 63 AND student_id = ANY($1::int[])", [students]);
    const answers = await transportation.assignRiders(db, {
      organizationId: 63,
      riders: [
        { studentId: students[0], routeId: mine, stopId: myStop },
        { studentId: students[1], routeId: 99999999 },
        { studentId: students[2], routeId: mine, stopId: otherStop },
        { studentId: students[3], routeId: mine },
        { studentId: 99999999, routeId: mine },
      ],
    });
    assert.deepEqual(answers.map((a) => a.ok), [true, false, false, true, false]);
    assert.match(answers[1].message, /isn't one of your school's routes/);
    assert.match(answers[2].message, /isn't on the chosen route/);
    assert.match(answers[4].message, /student couldn't be found/);
    const placed = (await db.query("SELECT student_id FROM transport_student_assignments WHERE organization_id = 63 AND student_id = ANY($1::int[]) ORDER BY student_id", [students])).rows.map((r) => r.student_id);
    assert.deepEqual(placed, [students[0], students[3]].sort((a, b) => a - b), "only the riders that passed are written");
  });
});
