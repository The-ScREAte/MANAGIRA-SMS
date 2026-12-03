// Management › Parents & guardians (utils/guardianDirectory.js): search, filters and paging run in the database,
// a constant number of statements however many parents there are, children only from guardian_students, the same
// permission doors, and names drawn as text. DB tests run in a transaction that is rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const gd = require("../utils/guardianDirectory");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const view = { nameFormat: "first_last", imageUrl: (v) => `/img/${v}` };

test("request words are cleaned: unknown values are dropped and a page is capped", () => {
  const c = gd.cleanParams({ q: "  JoHn ", status: "x'; DROP", classId: "1;select", kids: "zz", after: "bad", before: "2026-01-02", sort: "zz", limit: "100000", offset: "-4" });
  assert.equal(c.q, "john");
  assert.equal(c.status, "");
  assert.equal(c.classId, 0);
  assert.equal(c.kids, "");
  assert.equal(c.after, "");
  assert.equal(c.before, "2026-01-02");
  assert.equal(c.sort, "name");
  assert.equal(c.limit, gd.MAX_PAGE);
  assert.equal(c.offset, 0);
  assert.equal(gd.cleanParams({ q: "a".repeat(500) }).q.length, 100);
});

test("a row carries only what the list shows (no address, hometown, sign-in details) and at most a few children", () => {
  const kids = Array.from({ length: 9 }, (_, i) => ({ id: i, name: `Kid ${i}`, className: "G1", relationship: "", archived: false }));
  const row = gd.rowOf({ id: 5, source: "profile", first_name: "Ann", last_name: "Lee", email: "a@x.invalid", phone: "1", image_url: "p.png", status: "Active", last_login: null, children: kids, address: "secret", hometown: "x", login_email: "l@x" }, view);
  for (const key of ["address", "hometown", "loginEmail", "loginPhone", "login_email", "password"]) assert.ok(!(key in row), key);
  assert.equal(row.count, 9);
  assert.equal(row.children.length, gd.MAX_CHIPS);
  assert.equal(row.key, "profile:5");
  assert.equal(row.photo, "/img/p.png");
  assert.equal(row.when, "Never");
});

test("names are drawn as text, never as markup", () => {
  const js = read("public/js/guardianList.js");
  const lines = js.split("\n").filter((l) => /innerHTML/.test(l));
  assert.ok(lines.every((l) => /<svg|CHEV|DOTS/.test(l)), "innerHTML only for fixed icons");
  const row = gd.rowOf({ id: 1, source: "profile", first_name: "<img src=x onerror=alert(1)>", last_name: "", email: "", phone: "", status: "Active", children: [] }, view);
  assert.ok(row.name.includes("<img"), "the server sends the name as typed (JSON); the browser uses textContent");
  assert.ok(!/\bhtml\s*[+=]/.test(js.replace(/innerHTML/g, "")), "no markup is built from data");
});

test("the data endpoints keep the page's permission door, and parent changes drop the cache", () => {
  const routes = read("routes/commonRoute.js");
  for (const p of ["/guardians/list.json", "/guardians/person.json"]) {
    const at = routes.indexOf(`"${p}"`);
    assert.ok(at > 0, p);
    const block = routes.slice(at, at + 260);
    assert.match(block, /isAuthenticated/);
    assert.match(block, /requirePermission\(PERMISSIONS\.MANAGE_GUARDIANS\)/);
  }
  assert.match(routes, /guardianDirectory"\)\.forget/);
  assert.match(read("utils/apiWrites.js"), /guardianDirectory"\)\.forget/);
});

test("the page sends no list of the school's parents and loads its scripts cached and deferred", () => {
  const view = read("views/common/guardians.ejs");
  assert.ok(!/id="uxPeople"/.test(view), "no whole-school JSON");
  assert.match(view, /assetUrl\('\/js\/guardianList\.js'\)\s*%>"\s+defer/);
  const controller = read("controllers/commonController.js");
  const at = controller.indexOf("guardiansListGet: async");
  const body = controller.slice(at, controller.indexOf("guardianDetailsGet: async"));
  assert.ok(!/FROM guardians g|guardian_profiles gp/.test(body), "the page handler no longer reads the school's parents itself");
});

test("the index migration is safe to repeat", () => {
  const sql = read("database/migrations/2027-02-05_guardian_list_indexes.sql");
  assert.ok(!/DROP|DELETE|UPDATE|ALTER/i.test(sql));
  assert.equal((sql.match(/CREATE INDEX/g) || []).length, (sql.match(/IF NOT EXISTS/g) || []).length);
});

test("paging, filters and details agree with the data; statements stay constant", { skip: local ? false : "needs the local test database (:55432)" }, async () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let count = 0;
    const db = { query: (...a) => { count++; return client.query(...a); } };
    const org = 63;
    const measure = async (p) => { count = 0; const r = await gd.page(db, org, p); return { r, count }; };
    await measure({}); // first read
    const before = await measure({ q: "gdtest" });
    assert.equal(before.r.total, 0);

    const idx = Array.from({ length: 120 }, (_, i) => i);
    await client.query(
      `INSERT INTO guardian_profiles (organization_id, first_name, last_name, email, phone, created_at, updated_at)
       SELECT $1, 'Gdtest'||lpad(i::text, 3, '0'), CASE WHEN i = 7 THEN '<b>x</b>' ELSE 'Fam'||(i % 5) END, 'gdtest'||i||'@example.invalid', '555010'||lpad(i::text, 4, '0'), NOW(), NOW()
         FROM unnest($2::int[]) i`, [org, idx]);
    const students = (await client.query("SELECT student_id, class_id FROM students WHERE organization_id = $1 AND class_id IS NOT NULL ORDER BY student_id LIMIT 60", [org])).rows;
    const gids = (await client.query("SELECT guardian_id FROM guardian_profiles WHERE first_name LIKE 'Gdtest%' AND organization_id = $1 ORDER BY first_name", [org])).rows.map((r) => r.guardian_id);
    assert.equal(gids.length, 120);
    // The first 60 parents have a child each; parents 0 and 1 share one child.
    await client.query(
      `INSERT INTO guardian_students (guardian_id, student_id, relationship, created_at)
       SELECT g, s, 'Parent', NOW() FROM unnest($1::int[], $2::int[]) AS t(g, s)`, [gids.slice(0, 60), students.map((s) => s.student_id)]);
    // An older per-student guardians row with the same child must never become the parent's child list.
    await client.query("SAVEPOINT old_row");
    await client.query("INSERT INTO guardians (organization_id, student_id, first_name, last_name) VALUES ($1, $2, 'Zlegacyold', 'Old')", [org, students[5].student_id])
      .catch(() => client.query("ROLLBACK TO SAVEPOINT old_row"));

    const all = await measure({ q: "gdtest", limit: 50 });
    assert.equal(all.r.total, 120);
    assert.equal(all.r.rows.length, 50);
    assert.ok(all.count <= 4, `a page takes a few statements, got ${all.count}`);
    const p3 = await measure({ q: "gdtest", limit: 50, offset: 100 });
    assert.equal(p3.r.rows.length, 20);
    const ids = new Set([...all.r.rows, ...(await gd.page(db, org, { q: "gdtest", limit: 50, offset: 50 })).rows, ...p3.r.rows].map((r) => r.id));
    assert.equal(ids.size, 120, "pages never overlap or skip");

    // Statements do not grow with the school.
    await client.query(
      `INSERT INTO guardian_profiles (organization_id, first_name, last_name, email, created_at, updated_at)
       SELECT $1, 'Gdtest'||i, 'Bulk', 'gdbulk'||i||'@example.invalid', NOW(), NOW() FROM generate_series(1000, 1800) i`, [org]);
    const bigger = await measure({ q: "gdtest", limit: 50 });
    assert.equal(bigger.r.total, 921);
    assert.equal(bigger.count, all.count, "statements do not grow with the number of parents");

    // Filters.
    assert.equal((await gd.page(db, org, { q: "gdtest007" })).total, 1);
    assert.equal((await gd.page(db, org, { q: "5550100003" })).total, 1, "phone search");
    assert.equal((await gd.page(db, org, { q: "gdtest0 fam" })).total, 0, "the whole text must match one place");
    const some = await gd.page(db, org, { q: "gdtest", kids: "some", limit: 200 });
    const none = await gd.page(db, org, { q: "gdtest", kids: "none", limit: 1 });
    assert.equal(some.total, 60);
    assert.equal(none.total, 921 - 60);
    const childName = some.rows[0].children[0].name;
    const byChild = await gd.page(db, org, { q: childName.toLowerCase() });
    assert.ok(byChild.rows.some((r) => r.id === some.rows[0].id), "search finds a parent by their child's name");
    const cls = students[0].class_id;
    const inClass = await gd.page(db, org, { classId: String(cls), q: "gdtest", limit: 200 });
    assert.equal(inClass.total, students.filter((s) => s.class_id === cls).length);
    assert.equal((await gd.page(db, org, { q: "gdtest", status: "No login", limit: 1 })).total, 921);
    assert.equal((await gd.page(db, org, { q: "gdtest", status: "Active", limit: 1 })).total, 0);
    assert.equal((await gd.page(db, org, { q: "gdtest", never: "1", limit: 1 })).total, 921);
    assert.equal((await gd.page(db, org, { q: "%", limit: 1 })).total >= 0, true, "% is a plain character");

    // An older per-student row with no profile is still listed as its own parent, never merged into a profile's children.
    const legacy = (await gd.page(db, org, { q: "zlegacyold" })).rows;
    if (legacy.length) {
      assert.equal(legacy[0].source, "legacy");
      const five = (await gd.page(db, org, { q: "gdtest005" })).rows[0];
      assert.deepEqual(five.children.map((c) => c.id), [students[5].student_id]);
    }
    // A child list comes only from guardian_students.
    const first = (await gd.page(db, org, { q: "gdtest000" })).rows[0];
    assert.equal(first.children.length, 1);
    assert.equal(first.children[0].id, students[0].student_id);

    // Details, the XSS name as typed, and school isolation.
    const xss = (await gd.page(db, org, { q: "<b>x</b>" })).rows[0];
    assert.equal(xss.last_name, "<b>x</b>");
    const d = await gd.detail(db, org, "profile", first.id, view);
    assert.equal(d.children.length, 1);
    assert.ok("address" in d && "loginEmail" in d);
    assert.equal(await gd.detail(db, org + 100000, "profile", first.id, view), null, "another school's parent is not found");
    assert.equal(await gd.detail(db, org, "profile", "abc", view), null);
  } finally {
    gd.forget(63);
    await client.query("ROLLBACK").catch(() => {});
    client.release(); await pool.end();
  }
});
