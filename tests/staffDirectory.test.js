// Users / Employees list (utils/staffDirectory.js): server-side filtering and paging, a constant number of
// statements however many people there are, the same permission doors, and names drawn as text.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const staffDirectory = require("../utils/staffDirectory");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);

const person = (id, extra = {}) => ({
  id, first: `First${id}`, last: `Last${id % 7}`, email: `p${id}@example.invalid`, phone: "", account: "Teacher", roleName: "", title: "",
  status: "Active", removed: false, owner: false, photo: "", joined: null, lastLogin: null, lastDay: "", lastSso: null, lastLoginSso: false,
  signKey: "password", classes: [], permissions: [], search: `first${id} last${id % 7} p${id}@example.invalid`, ...extra,
});
const view = { driverOnly: false, nameFormat: "first_last", imageUrl: (v) => v, canChangeManagers: true, viewerId: 0, provider: null };
const data = {
  classes: [{ id: 1, name: "Grade 1" }, { id: 2, name: "Grade 2" }],
  records: [
    ...Array.from({ length: 95 }, (_, i) => person(i + 1, { classes: i % 2 ? [{ id: 1, name: "Grade 1", subjects: [] }] : [] })),
    person(200, { account: "Driver", roleName: "Bus lead", status: "On hold" }),
    person(201, { account: "Driver", lastLogin: "2026-11-02T10:00:00Z", lastDay: "2026-11-02" }),
    person(300, { status: "Removed", removed: true }),
    person(301, { first: "<img src=x onerror=alert(1)>", search: "<img src=x onerror=alert(1)> p301" }),
  ],
};

test("paging returns only the requested rows and the totals", () => {
  const a = staffDirectory.query(data, { limit: 20, offset: 0 }, view);
  assert.equal(a.rows.length, 20);
  assert.equal(a.total, 98, "removed people stay out of the default list");
  assert.equal(a.pool, 98);
  const b = staffDirectory.query(data, { limit: 20, offset: 80 }, view);
  assert.equal(b.rows.length, 18);
  assert.equal(staffDirectory.query(data, { limit: 100000 }, view).limit, staffDirectory.MAX_PAGE, "a page is capped");
});

test("filters: search, status, role, class, last sign-in", () => {
  assert.equal(staffDirectory.query(data, { q: "p12@" }, view).total, 1);
  assert.equal(staffDirectory.query(data, { status: "Removed" }, view).total, 1);
  assert.equal(staffDirectory.query(data, { status: "On hold" }, view).total, 1);
  assert.equal(staffDirectory.query(data, { role: "Bus lead" }, view).total, 1);
  assert.equal(staffDirectory.query(data, { classId: "1" }, view).total, 47);
  assert.equal(staffDirectory.query(data, { after: "2026-11-01" }, view).total, 1);
  assert.equal(staffDirectory.query(data, { never: "1" }, view).total, 97);
  assert.equal(staffDirectory.query(data, { status: "nonsense" }, view).total, 98, "an unknown status is ignored");
});

test("a lead driver's list shows drivers only", () => {
  const out = staffDirectory.query(data, {}, { ...view, driverOnly: true });
  assert.equal(out.total, 2);
  assert.ok(out.rows.every((r) => r.account === "Driver"));
  assert.deepEqual(staffDirectory.facets(data, { ...view, driverOnly: true }).roles, ["Bus lead", "Driver"]);
});

test("a row carries only what the list shows (no permissions, phone or subjects)", () => {
  const row = staffDirectory.query(data, { limit: 1 }, view).rows[0];
  for (const key of ["permissions", "perms", "phone", "classDetails", "password"]) assert.ok(!(key in row), key);
});

test("names are drawn as text, never as markup", () => {
  const js = read("public/js/staffList.js");
  const withData = js.split("\n").filter((l) => /innerHTML/.test(l));
  assert.ok(withData.every((l) => /<svg/.test(l)), "innerHTML is only used for the fixed menu icon");
  const row = staffDirectory.rowOf(data.records.find((r) => r.id === 301), view);
  assert.ok(row.name.includes("<img"), "the server sends the name as typed (JSON); the browser uses textContent");
});

test("the two data endpoints keep the page's permission door", () => {
  const routes = read("routes/commonRoute.js");
  for (const p of ["/manageEmployees/list.json", "/manageEmployees/person.json"]) {
    const at = routes.indexOf(`"${p}"`);
    assert.ok(at > 0, p);
    const block = routes.slice(at, at + 260);
    assert.match(block, /isAuthenticated/);
    assert.match(block, /requirePermission\(PERMISSIONS\.MANAGE_EMPLOYEES\)/);
  }
});

test("the index migration is safe to repeat", () => {
  const sql = read("database/migrations/2027-02-04_staff_list_indexes.sql");
  assert.ok(!/DROP|DELETE|UPDATE|ALTER/i.test(sql));
  assert.equal((sql.match(/CREATE INDEX/g) || []).length, (sql.match(/IF NOT EXISTS/g) || []).length);
});

test("one read of the school's staff uses the same statements however many people there are", { skip: local ? false : "needs the local test database (:55432)" }, async () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let count = 0;
    const counted = { query: (...a) => { count++; return client.query(...a); } };
    const measure = async () => { staffDirectory.forget(63); count = 0; const d = await staffDirectory.load(counted, 63, "first_last"); return { count, people: d.records.length }; };
    await measure(); // the first read also checks which tables exist
    const small = await measure();
    const idx = Array.from({ length: 400 }, (_, i) => i);
    await client.query(
      `INSERT INTO users (organization_id, email, first_name, last_name, password, account_type)
       SELECT 63, 'sd-test'||i||'@example.invalid', 'SD', 'Test'||i, 'x', 'Teacher' FROM unnest($1::int[]) i`, [idx]);
    const big = await measure();
    assert.equal(big.people, small.people + 400);
    assert.equal(big.count, small.count, "statements do not grow with the number of people");
    assert.ok(big.count <= 14, `expected a small constant number of statements, got ${big.count}`);
  } finally {
    staffDirectory.forget(63);
    await client.query("ROLLBACK").catch(() => {});
    client.release(); await pool.end();
  }
});
