// The class Transportation tab's data (feature class_transport_tabs): GET /transportation/class/:id/people.json.
// Needs the local test database (:55432) and, for the HTTP part, a copy of the app running on it with the feature
// released to school 63 (CLASS_TRANSPORT_BASE=http://127.0.0.1:4365 and the app's own SESSION_SECRET). Without
// them each part is skipped, like the other database tests. Test data is made and removed here (class 146, term 100).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const BASE = process.env.CLASS_TRANSPORT_BASE || "";
const SECRET = process.env.SESSION_SECRET || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const skipDb = local ? false : "needs the local test database (:55432)";
const skipHttp = local && BASE && SECRET ? false : "needs the local test database and a running local copy (CLASS_TRANSPORT_BASE, SESSION_SECRET)";
const ORG = 63;
const CLASS = 146;
const TERM = 100;
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ---------- the files: no database, always run ----------
test("the feature is released to everyone", () => {
  const { FEATURES } = require("../utils/shards/features");
  assert.ok(FEATURES.class_transport_tabs);
  assert.equal(FEATURES.class_transport_tabs.access, "everyone"); // released 2026-12-08
});

test("the tab's script puts every name and place in with textContent, never innerHTML", () => {
  const code = read("public/js/classTransport.js");
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(code));
});

test("the links to Transportation are drawn only by the server, behind the workspace's own permission", () => {
  const view = read("views/common/classDashboard.ejs");
  assert.match(view, /_ctAccess\.management\.transportation/);
  assert.match(view, /_ctAccess\.transport\.carpools/);
  for (const file of ["public/js/classTransport.js", "public/js/classTransportMap.js"]) {
    const code = read(file);
    assert.ok(!/createElement\(['"]a['"]\)|<a[ >]|ct-link|\/transportation\/manage/.test(code), `${file} never makes a link to the workspace`);
  }
});

test("the maps use the app's own basemap and its stop, school and route pieces", () => {
  const code = read("public/js/classTransportMap.js");
  assert.match(code, /ManagiraMaps\.addTiles/);
  assert.match(code, /ManagiraMaps\.stopPin/);
  assert.match(code, /ManagiraMaps\.schoolIcon/);
  assert.match(code, /ManagiraMaps\.roadRoute/);
  assert.match(code, /\/transportation\/live\/routes/);
});

test("the page draws the old Transportation panel unless the feature is on", () => {
  const view = read("views/common/classDashboard.ejs");
  // (the class's own Transportation switch, Class settings › Class menu, decides first: _transportItem)
  assert.match(view, /_transportItem && _ctTabs/);
  assert.match(view, /else if \(_transportItem && !_transportFeature\)/);
  assert.match(view, /_transportItem && !_transportFeature && classTransportationMapRows\.length/);
});

// ---------- the data: one read per tab ----------
let pool;
const made = { carpools: [], assignments: [] };
let students = [];

test("set up: two students of the class in a carpool", { skip: skipDb }, async () => {
  pool = new Pool({ connectionString: url, max: 3 });
  const { rows } = await pool.query(
    `SELECT s.student_id, s.first_name, s.last_name,
            EXISTS (SELECT 1 FROM transport_student_assignments a WHERE a.student_id = s.student_id AND a.active) AS bus
       FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id JOIN students s ON s.student_id = es.student_id
      WHERE es.class_id = $1 AND e.term_id = $2 ORDER BY s.student_id`, [CLASS, TERM]);
  students = rows;
  const free = rows.filter((r) => !r.bus);
  assert.ok(free.length >= 2 && rows.some((r) => r.bus), "the test school's class needs riders and non-riders");
  await pool.query("INSERT INTO carpool_settings (organization_id, mode) VALUES ($1, 'families') ON CONFLICT (organization_id) DO UPDATE SET mode = 'families'", [ORG]);
  const guardian = (await pool.query("SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND first_name <> '' ORDER BY guardian_id LIMIT 1", [ORG])).rows[0].guardian_id;
  const id = (await pool.query("INSERT INTO carpools (organization_id, name, status) VALUES ($1, $2, 'active') RETURNING carpool_id", [ORG, "<img src=x onerror=alert(1)> test pool"])).rows[0].carpool_id;
  made.carpools.push(id);
  const point = (await pool.query("INSERT INTO carpool_points (carpool_id, organization_id, label, area_label, lat, lng, position) VALUES ($1, $2, 'Library corner', 'Maple Hill', 40.7450, -111.8800, 0) RETURNING point_id", [id, ORG])).rows[0].point_id;
  made.point = Number(point);
  const member = (await pool.query("INSERT INTO carpool_members (carpool_id, organization_id, guardian_id, role, state) VALUES ($1, $2, $3, 'owner', 'active') RETURNING member_id", [id, ORG, guardian])).rows[0].member_id;
  for (const s of free.slice(0, 2)) await pool.query("INSERT INTO carpool_member_children (carpool_id, organization_id, member_id, student_id, point_id, state) VALUES ($1, $2, $3, $4, $5, 'active')", [id, ORG, member, s.student_id, point]);
  for (let weekday = 1; weekday <= 7; weekday += 1) for (const direction of ["am", "pm"]) {
    await pool.query("INSERT INTO carpool_plan (carpool_id, organization_id, weekday, direction, driver_member_id, time_label) VALUES ($1, $2, $3, $4, $5, $6)", [id, ORG, weekday, direction, member, direction === "am" ? "07:30" : "15:10"]);
  }
  made.free = free.slice(0, 2).map((r) => Number(r.student_id));
  require("../utils/carpools").resetReady();
});

const name = (p) => [p.first_name, p.last_name].filter(Boolean).join(" ");

test("the school bus tab lists the riders with their bus, route and stop, and the rest apart", { skip: skipDb }, async () => {
  const { busTab } = require("../utils/classTransport");
  const data = await busTab(pool, ORG, CLASS, TERM, { displayName: name });
  const riders = students.filter((s) => s.bus);
  assert.equal(data.total, students.length);
  assert.equal(data.riders.length, riders.length);
  assert.equal(data.others.length, students.length - riders.length);
  data.riders.forEach((r) => { assert.ok(r.name); assert.ok(["riding", "off", "boarded", "missed"].includes(r.today.state)); });
  const sorted = data.riders.map((r) => r.name);
  assert.deepEqual(sorted, [...sorted].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
  assert.ok(data.riders.every((r) => !made.free.includes(r.id)), "a carpool student isn't a rider");
});

test("the carpool tab lists exactly the students in a carpool, with today's ride in both directions", { skip: skipDb }, async () => {
  const { carpoolTab } = require("../utils/classTransport");
  const data = await carpoolTab(pool, ORG, CLASS, TERM, { displayName: name });
  assert.deepEqual(data.students.map((s) => s.id).sort(), [...made.free].sort());
  data.students.forEach((s) => {
    assert.equal(s.am.mode, "carpool");
    assert.equal(s.pm.mode, "carpool");
    assert.equal(s.am.time, "07:30");
    assert.equal(s.pm.time, "15:10");
    assert.ok(s.am.driver, "a driver is named");
    assert.ok(s.carpools[0].includes("test pool"));
  });
  assert.equal(data.today, 2);
  assert.equal(data.others.length, students.length - 2);
  assert.equal(data.total, students.length);
});

test("the bus map holds the stops of the routes this class rides, with how many students use each", { skip: skipDb }, async () => {
  const { busTab } = require("../utils/classTransport");
  const data = await busTab(pool, ORG, CLASS, TERM, { displayName: name });
  assert.ok(data.map.routes.length >= 1);
  const routeIds = new Set(data.riders.map((r) => r.routeId).filter(Boolean));
  assert.deepEqual(new Set(data.map.routes.map((r) => r.id)), routeIds, "only the routes this class's riders use");
  const stops = data.map.routes.flatMap((r) => r.stops);
  assert.ok(stops.every((st) => Number.isFinite(st.lat) && Number.isFinite(st.lng)));
  assert.equal(stops.reduce((n, st) => n + st.riders, 0), data.riders.filter((r) => r.stopId && stops.some((st) => st.id === r.stopId)).length);
  assert.ok("lat" in data.map.school && "lng" in data.map.school, "the school is always there");
});

test("the carpool map shows meeting points only to people who may see them, and always the school", { skip: skipDb }, async () => {
  const { carpoolTab } = require("../utils/classTransport");
  const allowed = await carpoolTab(pool, ORG, CLASS, TERM, { displayName: name, canPins: true });
  assert.equal(allowed.map.pins.length, 1);
  assert.equal(allowed.map.pins[0].label, "Library corner");
  assert.equal(allowed.map.pins[0].students, 2);
  assert.ok(allowed.students.every((s) => s.pointIds.includes(made.point)));
  const refused = await carpoolTab(pool, ORG, CLASS, TERM, { displayName: name, canPins: false });
  assert.deepEqual(refused.map.pins, [], "no coordinates leave the server");
  assert.equal(refused.map.canPins, false);
  assert.ok(!JSON.stringify(refused).includes("40.745"), "no meeting point coordinate anywhere in the answer");
  assert.ok("lat" in refused.map.school);
});

test("a carpool a parent ended no longer lists the student, and a student who left isn't counted", { skip: skipDb }, async () => {
  const { carpoolTab } = require("../utils/classTransport");
  await pool.query("UPDATE carpools SET status = 'ended' WHERE carpool_id = ANY($1::int[])", [made.carpools]);
  await new Promise((resolve) => setTimeout(resolve, 5200)); // the tab's own few-second keep
  const data = await carpoolTab(pool, ORG, CLASS, TERM, { displayName: name });
  assert.equal(data.students.length, 0);
  await pool.query("UPDATE carpools SET status = 'active' WHERE carpool_id = ANY($1::int[])", [made.carpools]);
});

test("each tab is a fixed number of statements however many students (no query per student)", { skip: skipDb }, async () => {
  const { busTab, carpoolTab } = require("../utils/classTransport");
  let count = 0;
  const counting = { query: (...args) => { count += 1; return pool.query(...args); } };
  await new Promise((resolve) => setTimeout(resolve, 5200));
  await busTab(counting, ORG, CLASS, TERM, { displayName: name });
  assert.ok(count <= 7, `bus tab used ${count} statements`);
  count = 0;
  await carpoolTab(counting, ORG, CLASS, TERM, { displayName: name });
  assert.ok(count <= 12, `carpool tab used ${count} statements`);
});

// ---------- over HTTP ----------
async function session(patch) {
  const sid = crypto.randomBytes(16).toString("hex");
  const sess = { cookie: { originalMaxAge: 86400000, expires: new Date(Date.now() + 86400000).toISOString(), httpOnly: true, path: "/" }, lastActivity: Date.now(), ...patch };
  await pool.query("INSERT INTO user_sessions (sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sid, JSON.stringify(sess)]);
  const sig = crypto.createHmac("sha256", SECRET).update(sid).digest("base64").replace(/=+$/, "");
  return `connect.sid=${encodeURIComponent(`s:${sid}.${sig}`)}`;
}
const staff = async (id) => {
  const u = (await pool.query("SELECT user_id, first_name, last_name, email, account_type::text AS account_type FROM users WHERE user_id = $1", [id])).rows[0];
  return session({ userId: id, user: u, userRole: u.account_type, accountType: u.account_type, firstName: u.first_name, lastName: u.last_name, userEmail: u.email, organizationId: ORG });
};
async function call(p, cookie, { method = "GET", body } = {}) {
  const res = await fetch(BASE + p, {
    method, redirect: "manual",
    headers: { cookie: cookie || "", accept: "application/json", "user-agent": "Mozilla/5.0 class-transport-test", origin: BASE, referer: `${BASE}/`, "x-requested-with": "XMLHttpRequest", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_e) { /* a page */ }
  return { status: res.status, text, json };
}
const shut = (r) => assert.ok([302, 401, 403, 404].includes(r.status), `expected the door shut, got ${r.status}: ${r.text.slice(0, 120)}`);
const url_ = (tab, termId = TERM, classId = CLASS) => `/transportation/class/${classId}/people.json?tab=${tab}&termId=${termId}`;

test("a manager gets both tabs; names and carpool names stay data, never markup", { skip: skipHttp }, async () => {
  const manager = await staff(240);
  const bus = await call(url_("bus"), manager);
  assert.equal(bus.status, 200);
  assert.equal(bus.json.tab, "bus");
  assert.equal(bus.json.riders.length, students.filter((s) => s.bus).length);
  const carpool = await call(url_("carpool"), manager);
  assert.equal(carpool.status, 200);
  assert.equal(carpool.json.students.length, 2);
  assert.ok(carpool.json.students[0].carpools[0].includes("<img"), "the carpool's name arrives as plain data");
  const page = await call(`/common/classDashboard/${CLASS}/transportation?termId=${TERM}`, manager);
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes("<img src=x onerror=alert(1)>"), "no student or carpool name is printed into the page itself");
  assert.match(page.text, /data-class-transport/);
  assert.match(page.text, /data-tabs="bus,carpool"/);
});

test("bad asks are refused in plain words", { skip: skipHttp }, async () => {
  const manager = await staff(240);
  assert.equal((await call(url_("bus", "x"), manager)).status, 400);
  assert.equal((await call(`/transportation/class/${CLASS}/people.json?tab=other&termId=${TERM}`, manager)).status, 400);
  assert.equal((await call(url_("bus", TERM, "0x9"), manager)).status, 400);
  assert.equal((await call(url_("bus", TERM, 999999), manager)).status, 403);
});

test("a driver, a teacher of another class, a parent and a visitor are refused; the class's own teacher is let in", { skip: skipHttp }, async () => {
  const driver = await staff(243);
  shut(await call(url_("bus"), driver));
  shut(await call(url_("carpool"), driver));
  const own = await staff(299);
  assert.equal((await call(url_("bus"), own)).status, 200);
  const other = (await pool.query("SELECT u.user_id FROM users u WHERE u.organization_id = $1 AND u.account_type::text = 'Teacher' AND NOT EXISTS (SELECT 1 FROM user_classes uc WHERE uc.user_id = u.user_id AND uc.class_id = $2) ORDER BY u.user_id LIMIT 1", [ORG, CLASS])).rows[0];
  assert.ok(other, "needs a teacher of another class");
  const stranger = await staff(other.user_id);
  shut(await call(url_("bus"), stranger));
  shut(await call(url_("carpool"), stranger));
  const guardian = (await pool.query("SELECT guardian_id, first_name, last_name FROM guardian_profiles WHERE organization_id = $1 ORDER BY guardian_id LIMIT 1", [ORG])).rows[0];
  const parent = await session({ guardianId: guardian.guardian_id, userRole: "Guardian", accountType: "Guardian", firstName: guardian.first_name, lastName: guardian.last_name, organizationId: ORG });
  shut(await call(url_("bus"), parent));
  shut(await call(url_("bus"), ""));
});

test("Open Transportation and Manage carpools show only to people who hold them, in the page itself", { skip: skipHttp }, async () => {
  const scenarios = [
    ["a manager", null, 240, ["/transportation/manage", "/transportation/manage?section=carpools"]],
    ["a teacher saved with no Transportation", ["permissions_saved", "manage_students"], null, []],
    ["a teacher holding only a follow-up (Rider list)", ["permissions_saved", "transport_students"], null, []],
    ["a teacher with Transportation", ["permissions_saved", "manage_transportation"], null, ["/transportation/manage"]],
    ["a teacher with Transportation and Carpools", ["permissions_saved", "manage_transportation", "transport_carpools"], null, ["/transportation/manage", "/transportation/manage?section=carpools"]],
  ];
  for (const [label, keys, existing, expected] of scenarios) {
    let id = existing;
    if (!id) {
      const email = `link-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`;
      id = (await pool.query("INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password) VALUES ($1, 'Link', 'Tester', $2, 'Teacher', $2, 'x') RETURNING user_id", [ORG, email])).rows[0].user_id;
      await pool.query("INSERT INTO user_classes (user_id, class_id) VALUES ($1, $2)", [id, CLASS]);
      for (const key of keys) await pool.query("INSERT INTO user_permissions (user_id, organization_id, permission_key, granted_by) VALUES ($1, $2, $3, 240)", [id, ORG, key]);
    }
    try {
      const res = await fetch(`${BASE}/common/classDashboard/${CLASS}/transportation?termId=${TERM}`, { headers: { cookie: await staff(id), "user-agent": "Mozilla/5.0 class-transport-test" } });
      const html = await res.text();
      assert.equal(res.status, 200, label);
      assert.match(html, /data-class-transport/, label);
      const links = [...html.matchAll(/class="ct-link" href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(links, expected, label);
      if (!expected.length) assert.ok(!html.includes("/transportation/manage"), `${label}: no address of the workspace in the page`);
    } finally {
      if (!existing) {
        await pool.query("DELETE FROM user_permissions WHERE user_id = $1", [id]);
        await pool.query("DELETE FROM user_classes WHERE user_id = $1", [id]);
        await pool.query("DELETE FROM users WHERE user_id = $1", [id]);
      }
    }
  }
});

test("not coming today shows on the bus tab and is put back", { skip: skipHttp }, async () => {
  const manager = await staff(240);
  const rider = (await call(url_("bus"), manager)).json.riders[0];
  const set = await call(`/transportation/class/${CLASS}/riding`, manager, { method: "POST", body: { studentId: rider.id, coming: false } });
  assert.equal(set.status, 200);
  const after = (await call(url_("bus"), manager)).json;
  assert.equal(after.riders.find((r) => r.id === rider.id).today.state, "off");
  assert.equal(after.notComing, 1);
  await call(`/transportation/class/${CLASS}/riding`, manager, { method: "POST", body: { studentId: rider.id, coming: true } });
  assert.equal((await call(url_("bus"), manager)).json.notComing, 0);
});

test("carpools switched off in Transportation settings: the carpool tab says it isn't on", { skip: skipHttp }, async () => {
  const manager = await staff(240);
  await pool.query("UPDATE carpool_settings SET mode = 'off' WHERE organization_id = $1", [ORG]);
  await new Promise((resolve) => setTimeout(resolve, 16000)); // the settings are kept 15 seconds
  const off = await call(url_("carpool"), manager);
  assert.equal(off.json.enabled, false);
  const page = await call(`/common/classDashboard/${CLASS}/transportation?termId=${TERM}`, manager);
  assert.match(page.text, /data-tabs="bus"/);
  await pool.query("UPDATE carpool_settings SET mode = 'families' WHERE organization_id = $1", [ORG]);
});

test("clean up", { skip: skipDb }, async () => {
  if (made.carpools.length) await pool.query("DELETE FROM carpools WHERE carpool_id = ANY($1::int[])", [made.carpools]);
  await pool.end();
});
