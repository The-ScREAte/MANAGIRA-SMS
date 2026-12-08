// Carpools over HTTP: who may open what (manager, a member of staff with and without Carpools, a teacher, a driver,
// a parent in the carpool and out of it, a student, another school's parent, nobody), what the pages print,
// and the limits. It needs the local test database AND a copy of the app running on it (the carpool agent's copy
// is on 4370): set CARPOOL_HTTP_BASE=http://127.0.0.1:4370 and give the app's own SESSION_SECRET. Without
// both it is skipped, like the other database tests. The copy must have the feature released to school 63
// (`transport_carpools` selected for it) and its migration run.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");

const BASE = process.env.CARPOOL_HTTP_BASE || "";
const url = process.env.DB_CONNECTION_STRING || "";
const SECRET = process.env.SESSION_SECRET || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const skip = BASE && local && SECRET ? false : "needs the local test database (:55432) and a running local copy (CARPOOL_HTTP_BASE, SESSION_SECRET)";
const ORG = 63;

let pool;
let carpoolId;
let driverUserId;
const made = { carpools: [], users: [], guardians: [] };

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
const guardian = async (id, org = ORG) => {
  const g = (await pool.query("SELECT first_name, last_name FROM guardian_profiles WHERE guardian_id = $1", [id])).rows[0];
  return session({ guardianId: id, userRole: "Guardian", accountType: "Guardian", firstName: g.first_name, lastName: g.last_name, organizationId: org });
};
const student = (id) => session({ studentId: id, userRole: "Student", accountType: "Student", firstName: "Ann", lastName: "Rivera", organizationId: ORG });
async function call(path, cookie, { method = "GET", body, accept = "application/json" } = {}) {
  const res = await fetch(BASE + path, {
    method, redirect: "manual",
    headers: { cookie: cookie || "", accept, "user-agent": "Mozilla/5.0 carpool-test", origin: BASE, referer: `${BASE}/`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_e) { /* a page */ }
  return { status: res.status, text, json, location: res.headers.get("location") || "" };
}
// Not allowed in, whichever way the door says no: refused, redirected away, or not found.
const shut = (r) => assert.ok([302, 401, 403, 404].includes(r.status), `expected the door shut, got ${r.status}: ${r.text.slice(0, 120)}`);

test("set up: a carpool by Pat, and a driver and another school's parent", { skip }, async () => {
  pool = new Pool({ connectionString: url, max: 2 });
  require("../utils/shards/features").isOn = () => true;
  require("../utils/integrationSwitches").isOn = async () => true;
  const carpools = require("../utils/carpools");
  carpools.resetReady();
  await carpools.saveSettings(pool, ORG, { mode: "families", allowLocation: true }, null);
  await pool.query("INSERT INTO carpool_consents (organization_id, guardian_id, version) SELECT $1, g, 1 FROM unnest(ARRAY[1,2,3,4]) AS g ON CONFLICT (organization_id, guardian_id) DO UPDATE SET version = 1", [ORG]);
  await pool.query("UPDATE carpool_settings SET consent_version = 1 WHERE organization_id = $1", [ORG]);
  carpools.forgetSettings(ORG);
  const weekdays = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [{ weekday, direction: "am", time: "07:30" }, { weekday, direction: "pm", time: "15:15" }]);
  const out = await carpools.createCarpool(pool, { organizationId: ORG, guardianId: 1 }, {
    name: "<img src=x onerror=alert(1)> pool", notes: "</script><script>alert(2)</script>", studentIds: [1], iDrive: true, plan: weekdays,
    point: { label: "<b>Library</b> corner", area: "Maple Hill", lat: 5.6037, lng: -0.187 },
  });
  carpoolId = out.carpoolId;
  made.carpools.push(carpoolId);
  driverUserId = (await pool.query(
    "INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password) VALUES ($1, 'Test', 'Driver', $2, 'Driver', $2, 'x') RETURNING user_id",
    [ORG, `carpool-driver-${Date.now()}@example.invalid`]
  )).rows[0].user_id;
  made.users.push(driverUserId);
  const other = (await pool.query("SELECT organization_id FROM organizations WHERE organization_id <> $1 ORDER BY organization_id LIMIT 1", [ORG])).rows[0].organization_id;
  made.otherOrg = other;
  made.stranger = (await pool.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Eve', 'Elsewhere') RETURNING guardian_id", [other])).rows[0].guardian_id;
  made.guardians.push(made.stranger);
  assert.ok(carpoolId);
});

test("the school's tab: the school's managers and holders of Carpools, nobody else", { skip }, async () => {
  const manager = await staff(240);
  for (const path of ["/carpool/admin/overview.json", "/carpool/admin/list.json", "/carpool/admin/requests.json", "/carpool/admin/today.json", "/carpool/admin/settings.json", `/carpool/admin/carpool/${carpoolId}.json`, "/carpool/admin/drivers.json"]) {
    const r = await call(path, manager);
    assert.equal(r.status, 200, path);
    assert.equal(r.json.success, true, path);
  }
  const list = (await call("/carpool/admin/list.json", manager)).json;
  assert.ok(list.carpools.some((c) => c.carpoolId === carpoolId));
  assert.ok(Array.isArray(list.carpools[0].today) && "classes" in list.carpools[0], "the list's rows carry the classes and today's rides");
  assert.equal((await call("/carpool/admin/list.json?today=1", manager)).status, 200);
  // The drawer page: for the school's managers (and holders of Carpools), drawn from the carpool's own json.
  const drawer = await call(`/carpool/admin/carpool/${carpoolId}/view?embed=workspace`, manager, { accept: "text/html" });
  assert.equal(drawer.status, 200);
  assert.ok(drawer.text.includes(`data-carpool="${carpoolId}"`) && drawer.text.includes("/js/carpoolDrawer.js"));
  assert.equal((await call(`/carpool/admin/carpool/${carpoolId}.json`, manager)).json.today !== undefined, true);
  // A teacher, a supervisor without the permission, a driver, a parent, a student, nobody.
  for (const [who, cookie] of [["teacher", await staff(1004)], ["supervisor", await staff(1006)], ["driver", await staff(driverUserId)], ["parent", await guardian(1)], ["student", await student(1)], ["nobody", ""]]) {
    for (const path of ["/carpool/admin/overview.json", "/carpool/admin/list.json", `/carpool/admin/carpool/${carpoolId}.json`, "/carpool/admin/settings.json"]) shut(await call(path, cookie));
    shut(await call("/carpool/admin/settings", cookie, { method: "POST", body: { mode: "off" } }));
    shut(await call(`/carpool/admin/carpool/${carpoolId}/status`, cookie, { method: "POST", body: { action: "suspend" } }));
    shut(await call(`/carpool/admin/carpool/${carpoolId}/view?embed=workspace`, cookie, { accept: "text/html" }));
    void who;
  }
  // The supervisor gets in when ticked Carpools (and Transportation).
  await pool.query("INSERT INTO user_permissions (user_id, organization_id, permission_key) VALUES (1005, $1, 'manage_transportation'), (1005, $1, 'transport_carpools'), (1005, $1, 'permissions_saved') ON CONFLICT DO NOTHING", [ORG]);
  made.supervisorGranted = true;
    // Tess (a teacher the app hasn't looked up yet) with Transportation and Carpools ticked on her staff form.
  assert.equal((await call("/carpool/admin/overview.json", await staff(1005))).status, 200, "a member of staff ticked Carpools can open the school's tab");
  assert.equal((await call("/carpool/class/146/today.json", await staff(1005))).status, 403, "and still only her own classes on the class page, unless she holds Manage Students");
});

test("a parent: their own carpool and children only; another family, a student and another school get nothing", { skip }, async () => {
  const pat = await guardian(1);
  const state = await call("/carpool/api/state?studentId=1", pat);
  assert.equal(state.status, 200);
  assert.equal(state.json.data.mine[0].carpoolId, carpoolId);
  const find = await call("/carpool/find?studentId=1&embed=workspace", pat, { accept: "text/html" });
  assert.equal(find.status, 200, "the Find drawer");
  assert.ok(find.text.includes('data-view="find"'));
  const detail = await call(`/carpool/api/carpools/${carpoolId}`, pat);
  assert.equal(detail.status, 200);
  assert.ok(detail.json.data.points[0].nav.google.includes("5.6037"), "a member gets the point and navigation");
  // Lee is not in it: not found, nothing to act on.
  const lee = await guardian(3);
  assert.equal((await call(`/carpool/api/carpools/${carpoolId}`, lee)).status, 404);
  assert.equal((await call(`/carpool/c/${carpoolId}`, lee, { accept: "text/html" })).status, 302, "the page sends them home with a message");
  for (const path of [`/carpool/api/carpools/${carpoolId}/day`, `/carpool/api/carpools/${carpoolId}/run`, `/carpool/api/carpools/${carpoolId}/me`, `/carpool/api/carpools/${carpoolId}/leave`]) {
    const r = await call(path, lee, { method: "POST", body: { action: "cancel", date: new Date().toISOString().slice(0, 10), direction: "pm", status: "on_my_way" } });
    assert.ok([403, 404].includes(r.status), `${path}: ${r.status}`);
  }
  assert.equal((await call(`/carpool/api/carpools/${carpoolId}/update`, lee, { method: "POST", body: { name: "Mine now" } })).status, 404);
  assert.equal((await call(`/carpool/api/carpools/${carpoolId}/members/1/decide`, lee, { method: "POST", body: { decision: "approve" } })).status, 404);
  // The list Lee sees has the neighbourhood and nothing else about the carpool.
  const lees = await call("/carpool/api/state?studentId=4", lee);
  const text = JSON.stringify(lees.json.data.nearby);
  assert.ok(text.includes("Maple Hill"));
  assert.ok(!/Library|5\.6037|Pat|Rivera|nav|waze/i.test(text), text);
  // Pat can't act for a child that isn't hers.
  const notMine = await call("/carpool/api/ride", pat, { method: "POST", body: { studentId: 4, date: new Date().toISOString().slice(0, 10), direction: "am", mode: "parent" } });
  assert.equal(notMine.status, 403);
  // Another school's parent: the feature isn't theirs, whatever they ask for.
  const eve = await guardian(made.stranger, made.otherOrg);
  shut(await call(`/carpool/api/carpools/${carpoolId}`, eve));
  shut(await call("/carpool/api/state", eve));
  // A student and a teacher aren't parents.
  shut(await call("/carpool/api/state?studentId=1", await student(1)));
  shut(await call("/carpool/api/state?studentId=1", await staff(1004)));
  shut(await call("/carpool/api/state?studentId=1", ""));
  // Ids are plain numbers.
  assert.equal((await call("/carpool/api/carpools/0x9", pat)).status, 404);
  assert.equal((await call("/carpool/api/carpools/9abc", pat)).status, 404);
  assert.equal((await call("/carpool/api/carpools/-1", pat)).status, 404);
});

test("a student sees a read-only card; a teacher sees only their own classes", { skip }, async () => {
  const card = await call("/carpool/student/today.json", await student(1));
  assert.equal(card.status, 200);
  assert.equal(card.json.enabled, true);
  assert.ok(card.json.items.length >= 1);
  assert.ok(!/5\.6037|lat|phone|Rivera|nav/i.test(JSON.stringify(card.json)), "no point, no phone, no last name");
  shut(await call("/carpool/student/today.json", await guardian(1)));
  shut(await call("/carpool/student/today.json", ""));
  const teacher = await staff(1004);
  const mine = await call("/carpool/class/146/today.json", teacher);
  assert.equal(mine.status, 200);
  assert.ok(!/5\.6037|lat|lng|phone|nav|Library/i.test(JSON.stringify(mine.json)), "names and status, never a point");
  assert.equal((await call("/carpool/class/147/today.json", teacher)).status, 403, "another class");
  assert.equal((await call("/carpool/class/0x9/today.json", teacher)).status, 404);
  assert.equal((await call("/carpool/class/146/today.json", await staff(driverUserId))).status, 403, "a driver has no class");
  shut(await call("/carpool/class/146/today.json", await guardian(1)));
  // The manager may look at any class.
  assert.equal((await call("/carpool/class/147/today.json", await staff(240))).status, 200);
});

test("what a page prints is escaped: a name that is a tag stays text, and a script can't be closed early", { skip }, async () => {
  const pat = await guardian(1);
  for (const path of [`/carpool/c/${carpoolId}`, "/carpool?studentId=1", `/carpool/c/${carpoolId}/edit?embed=workspace`]) {
    const page = await call(path, pat, { accept: "text/html" });
    assert.equal(page.status, 200, path);
    assert.ok(!page.text.includes("<img src=x onerror"), `${path}: the name is not printed as a tag`);
    assert.ok(!page.text.includes("</script><script>alert(2)"), `${path}: notes can't close the data script`);
    assert.ok(!page.text.includes("<b>Library</b>"), `${path}: nor the point's name`);
  }
  const page = await call(`/carpool/c/${carpoolId}`, pat, { accept: "text/html" });
  assert.ok(/id="cpData"/.test(page.text) && /\\u003cimg src=x onerror/.test(page.text), "the data is script-safe JSON");
  // The scripts build everything with textContent.
  const fs = require("node:fs");
  for (const file of ["carpoolCore.js", "carpoolParent.js", "carpoolAdmin.js", "carpoolClass.js"]) {
    const code = fs.readFileSync(require("node:path").join(__dirname, "..", "public", "js", file), "utf8");
    // Only the one helper that draws our own fixed icons may set innerHTML.
    assert.equal((code.match(/\.innerHTML\s*=/g) || []).length, file === "carpoolCore.js" ? 1 : 0, `${file}: innerHTML`);
    assert.ok(!/document\.write\(/.test(code), `${file} doesn't write documents`);
  }
});

test("a live position: only the driver sends it, only the carpool's members read it, and a stranger can't", { skip }, async () => {
  const pat = await guardian(1);
  const lee = await guardian(3);
  const day = new Date().toISOString().slice(0, 10);
  void day;
  const started = await call(`/carpool/api/carpools/${carpoolId}/run`, pat, { method: "POST", body: { direction: "pm", status: "on_my_way", share: true } });
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.sharing, true);
  const runId = started.json.runId;
  assert.equal((await call(`/carpool/api/runs/${runId}/location`, pat, { method: "POST", body: { latitude: 5.6, longitude: -0.18 } })).status, 200);
  assert.equal((await call(`/carpool/api/runs/${runId}/location`, lee, { method: "POST", body: { latitude: 1, longitude: 1 } })).status, 409, "not the driver");
  assert.equal((await call(`/carpool/api/runs/${runId}/live`, lee)).status, 404, "not a member");
  assert.equal((await call(`/carpool/api/runs/${runId}/live`, await guardian(made.stranger, made.otherOrg))).status === 200, false);
  const live = await call(`/carpool/api/runs/${runId}/live`, pat);
  assert.equal(live.json.sharing, true);
  assert.equal(live.json.position.latitude, 5.6);
  const manager = await call(`/carpool/admin/live/${runId}.json`, await staff(240));
  assert.equal(manager.json.sharing, true, "the school can look");
  shut(await call(`/carpool/admin/live/${runId}.json`, await staff(1004)));
  const done = await call(`/carpool/api/carpools/${carpoolId}/run`, pat, { method: "POST", body: { direction: "pm", status: "done" } });
  assert.equal(done.status, 200);
  assert.equal((await call(`/carpool/api/runs/${runId}/live`, pat)).json.sharing, false, "Done ends it");
  assert.equal((await call(`/carpool/api/runs/${runId}/location`, pat, { method: "POST", body: { latitude: 5.7, longitude: -0.18 } })).status, 409);
});

test("limits: a parent who hammers an answer is told to wait", { skip }, async () => {
  const pat = await guardian(1);
  const codes = [];
  for (let i = 0; i < 26; i += 1) codes.push((await call("/carpool/api/consent", pat, { method: "POST", body: { version: 1 } })).status);
  assert.ok(codes.includes(429), `some of ${codes.length} answers were limited: ${codes.join(",")}`);
  assert.equal(codes.filter((c) => c === 200).length <= 20, true);
  // A huge value is cut to its limit, never stored whole.
  const big = await call(`/carpool/api/carpools/${carpoolId}/me`, await guardian(1), { method: "POST", body: { vehicleNote: "x".repeat(40000) } });
  assert.ok([200, 429].includes(big.status), `a huge note is cut (${big.status})`);
  const kept = (await pool.query("SELECT LENGTH(vehicle_note) AS n FROM carpool_members WHERE carpool_id = $1 AND role = 'owner'", [carpoolId])).rows[0].n;
  assert.ok(kept === null || kept <= 60, `kept ${kept} characters`);
});

test("clean up", { skip }, async () => {
  if (!pool) return;
  for (const id of made.carpools) await pool.query("DELETE FROM carpools WHERE carpool_id = $1", [id]);
  await pool.query("DELETE FROM carpool_events WHERE organization_id = $1", [ORG]);
  await pool.query("DELETE FROM alert_events WHERE organization_id = $1 AND kind LIKE 'carpool_%'", [ORG]);
  await pool.query("DELETE FROM carpool_consents WHERE organization_id = $1", [ORG]);
  if (made.supervisorGranted) await pool.query("DELETE FROM user_permissions WHERE user_id = 1005 AND organization_id = $1 AND permission_key IN ('manage_transportation', 'transport_carpools', 'permissions_saved')", [ORG]);
  for (const id of made.users) await pool.query("DELETE FROM users WHERE user_id = $1", [id]);
  for (const id of made.guardians) await pool.query("DELETE FROM guardian_profiles WHERE guardian_id = $1", [id]);
  await pool.end();
});
