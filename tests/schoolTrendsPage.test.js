// The Over the years page and its two routes, through a running local copy of the app (TRENDS_BASE, default http://127.0.0.1:4345)
// on the local test database. Skipped when there's no such app, like the other page tests. The school is made here.
const test = require("node:test");
const assert = require("node:assert/strict");

const url = process.env.DB_CONNECTION_STRING || "";
const BASE = process.env.TRENDS_BASE || "http://127.0.0.1:4345";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const fixture = require("./helpers/trendsFixture");

let db; let fx; let skip = local ? false : "needs the local test database";
const cookies = {};

test.before(async () => {
  if (skip) return;
  try { if (!(await fetch(`${BASE}/health`)).ok) skip = `no app at ${BASE}`; } catch (_) { skip = `no app at ${BASE}`; }
  if (skip) return;
  db = require("../config/db");
  await db.query("INSERT INTO shard_feature_access (feature_key, access, organization_ids, hub_ids, shard_ids, updated_by) VALUES ('school_trends', 'everyone', '{}', '{}', '{}', 'test') ON CONFLICT (feature_key) DO NOTHING");
  fx = await fixture.build(db);
  await fixture.buildMoney(db, fx);
  for (const who of ["manager", "nofinance", "teacher", "driver"]) cookies[who] = (await fixture.session(db, fx, who)).header;
});
test.after(async () => { if (fx) await fixture.wipe(db, fx.org); if (db) await db.end().catch(() => {}); });

const get = (path, who, accept = "application/json") => fetch(BASE + path, { redirect: "manual", headers: { cookie: cookies[who], accept, "user-agent": "Mozilla/5.0 local-test", "sec-fetch-site": "same-origin" } });
const maybe = (name, fn) => test(name, async (t) => { if (skip) return t.skip(skip); return fn(t); });

maybe("the page offers Over the years with its own panel, and only to the school's own page", async () => {
  const html = await (await get("/stats/organization?embed=workspace", "manager", "text/html")).text();
  assert.match(html, /id="osTabYears"/);
  assert.match(html, /id="osYears"/);
  assert.match(html, /data-start="term"/);
  assert.match(html, /chart\.js@4\.4\.1/, "Chart.js stays pinned");
  const opened = await (await get("/stats/organization?embed=workspace&view=years", "manager", "text/html")).text();
  assert.match(opened, /data-start="years"/);
  const pdfLike = await (await get("/stats/organization?pdf=true", "manager", "text/html")).text();
  assert.doesNotMatch(pdfLike, /id="osTabYears"/, "no tabs in the PDF");
});

maybe("the figures: a manager with Finance gets money, one without gets none, a teacher gets their class only", async () => {
  const m = await (await get("/stats/trends.json", "manager")).json();
  assert.equal(m.ok, true);
  assert.equal(m.years.length, 4);
  assert.equal(m.moneyAllowed, true);
  assert.ok(m.money && m.money.overdue.total === 1270);
  assert.equal(m.available.length, 5);
  const some = await (await get(`/stats/trends.json?years=${fx.years[0].id},${fx.years[1].id}`, "manager")).json();
  assert.deepEqual(some.years.map((y) => y.year_id), [fx.years[0].id, fx.years[1].id]);
  const n = await (await get("/stats/trends.json", "nofinance")).json();
  assert.equal(n.money, null); assert.equal(n.moneyAllowed, false);
  const t = await (await get("/stats/trends.json", "teacher")).json();
  assert.equal(t.scoped, true); assert.equal(t.money, null); assert.deepEqual(t.staff, []);
  assert.equal(new Set(t.byClass.map((r) => r.class_id)).size, 1);
  const other = await (await get("/stats/trends.json?years=999999999", "manager")).json();
  assert.equal(other.years.length, 4, "a year that isn't this school's is ignored");
});

maybe("a driver, and anyone signed out, can't read it", async () => {
  const d = await get("/stats/trends.json", "driver");
  assert.ok([302, 401, 403].includes(d.status), `driver: ${d.status}`);
  cookies.nobody = "connect.sid=none";
  const out = await get("/stats/trends.json", "nobody");
  assert.ok([204, 302, 401, 403].includes(out.status), `signed out: ${out.status}`);
  assert.doesNotMatch(await out.text(), /"years"/, "nothing is served to someone signed out");
  const csv = await get("/stats/trends/export?measure=enrollment_year", "driver");
  assert.ok([302, 401, 403].includes(csv.status));
});

maybe("each chart downloads as a CSV file; money files need money access; a made-up measure is refused", async () => {
  const ok = await get("/stats/trends/export?measure=attendance_group&by=class", "manager");
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-type"), /text\/csv/);
  assert.match(ok.headers.get("content-disposition"), /filename="[^"]+\.csv"/);
  assert.match(await ok.text(), /School year,Class,Present marks,All marks,Attendance rate/);
  assert.equal((await get("/stats/trends/export?measure=overdue", "manager")).status, 200);
  assert.equal((await get("/stats/trends/export?measure=overdue", "nofinance")).status, 404);
  assert.equal((await get("/stats/trends/export?measure=drop_table", "manager")).status, 400);
  const t = await (await get("/stats/trends/export?measure=enrollment_group&by=class", "teacher")).text();
  assert.equal(t.split("\r\n").filter((l) => /Grade 1 - B|Grade 2|Kindergarten/.test(l)).length, 0, "a teacher's file holds only their class");
});
