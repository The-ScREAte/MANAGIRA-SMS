// The staff history log (utils/termStaff.js): an append-and-close record of who was on each class and subject,
// by school year and term. Runs on a copy of the local test database inside a transaction that is always rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const skip = local ? false : "needs the local test database (:55432)";
const ORG = 63;

async function withTransaction(fn) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [{ exists }] } = await client.query("SELECT to_regclass('public.term_staff_history') IS NOT NULL AS exists");
    assert.ok(exists, "run database/migrations/2027-01-24_term_staff_history.sql on the local copy first");
    // This school's earlier history rows (an e2e run commits some) must not decide what "the first sync" is: gone inside the rolled-back transaction.
    await client.query("DELETE FROM term_staff_history WHERE organization_id = $1", [ORG]);
    const make = async (label) => (await client.query(
      `INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password)
       VALUES ($1, 'ZT', $2, $3, 'Teacher', $3, 'x') RETURNING user_id`, [ORG, label, `zt-${label}-${Date.now()}@example.invalid`]
    )).rows[0].user_id;
    const klass = (await client.query("INSERT INTO classes (organization_id, class_name) VALUES ($1, 'ZT history class') RETURNING class_id", [ORG])).rows[0].class_id;
    await fn({ client, make, klass });
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

const rowsFor = async (client, klass) => (await client.query("SELECT * FROM term_staff_history WHERE class_id = $1 ORDER BY id", [klass])).rows;

test("someone added then removed the same day leaves one closed row", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A");
    await termStaff.sync(client, ORG, { source: "test" });
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [a, klass]);
    await termStaff.sync(client, ORG, { source: "staff_form_edit", changedBy: a });
    await client.query("DELETE FROM user_classes WHERE class_id = $1", [klass]);
    await termStaff.sync(client, ORG, { source: "staff_form_edit", changedBy: a });
    const rows = await rowsFor(client, klass);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, "main");
    assert.ok(rows[0].started_at && rows[0].ended_at, "closed");
    assert.equal(rows[0].source, "staff_form_edit");
    assert.equal(rows[0].started_by, a);
    assert.ok(rows[0].school_year_id, "tied to the term's school year");
  });
});

test("a change of main teacher ends one row and starts another", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A"), b = await make("B");
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $3, TRUE), ($2, $3, FALSE)", [a, b, klass]);
    await termStaff.sync(client, ORG, { source: "test" });
    await client.query("UPDATE user_classes SET main = (user_id = $1) WHERE class_id = $2", [b, klass]);
    await termStaff.sync(client, ORG, { source: "main_teacher_set" });
    const rows = await rowsFor(client, klass);
    const aMain = rows.find((r) => r.user_id === a && r.role === "main");
    const bMain = rows.find((r) => r.user_id === b && r.role === "main");
    assert.ok(aMain.ended_at, "the old main teacher's row is closed");
    assert.equal(bMain.ended_at, null);
    assert.equal(new Date(aMain.ended_at).getTime(), new Date(bMain.started_at).getTime(), "end and start match");
    assert.equal(rows.filter((r) => r.source === "existing").length, 1, "the first sync records what existed, marked existing");
  });
});

test("a subject teacher is recorded with the subject", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A");
    const subject = (await client.query("INSERT INTO subjects (organization_id, class_id, subject_name) VALUES ($1, $2, 'ZT subject') RETURNING subject_id", [ORG, klass])).rows[0].subject_id;
    await client.query("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [a, subject]);
    await termStaff.sync(client, ORG, { source: "test" });
    const rows = await rowsFor(client, klass);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, "subject");
    assert.equal(rows[0].subject_id, subject);
    assert.equal((await termStaff.check(client, ORG)).ok, true, "open rows match the live assignments");
    await client.query("DELETE FROM user_subjects WHERE user_id = $1", [a]);
    const stale = await termStaff.check(client, ORG);
    assert.equal(stale.ok, false);
    assert.equal(stale.extra.length, 1);
  });
});

test("a new term closes the old term's rows and opens the same people in the right year and term", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A");
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [a, klass]);
    const [current, other] = (await client.query("SELECT term_id, school_year_id, current FROM terms WHERE organization_id = $1 ORDER BY current DESC, term_id", [ORG])).rows;
    assert.ok(current.current && other, "the local copy has a current term and another");
    await termStaff.sync(client, ORG, { source: "test" });
    await termStaff.rollTerm(client, ORG, other.term_id, { changedBy: a });
    const rows = await rowsFor(client, klass);
    const before = rows.find((r) => r.term_id === current.term_id), after = rows.find((r) => r.term_id === other.term_id);
    assert.ok(before.ended_at, "the old term's row ends");
    assert.equal(before.ended_source, "term_change");
    assert.equal(after.ended_at, null);
    assert.equal(after.user_id, a);
    assert.equal(after.role, "main");
    assert.equal(after.school_year_id, other.school_year_id);
    assert.equal(after.source, "term_change");
    assert.equal(before.school_year_id, current.school_year_id);
    // The caller then makes the new term current; asking again changes nothing.
    await client.query("UPDATE terms SET current = (term_id = $2) WHERE organization_id = $1", [ORG, other.term_id]);
    await termStaff.rollTerm(client, ORG, other.term_id);
    assert.equal((await rowsFor(client, klass)).length, 2);
    const history = await termStaff.historyFor(client, ORG, { termId: other.term_id, classId: klass });
    assert.equal(history.length, 1);
  });
});

test("a term made current some other way closes the old term's rows at the next sync", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A");
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [a, klass]);
    const [current, other] = (await client.query("SELECT term_id, school_year_id, current FROM terms WHERE organization_id = $1 ORDER BY current DESC, term_id", [ORG])).rows;
    await termStaff.sync(client, ORG, { source: "test" });
    // First-time setup style: the flag moves with no rollTerm.
    await client.query("UPDATE terms SET current = (term_id = $2) WHERE organization_id = $1", [ORG, other.term_id]);
    await termStaff.sync(client, ORG, { source: "nightly_check" });
    const rows = await rowsFor(client, klass);
    const before = rows.find((r) => r.term_id === current.term_id), after = rows.find((r) => r.term_id === other.term_id);
    assert.ok(before.ended_at, "the old term's row ends");
    assert.equal(before.ended_source, "term_change");
    assert.equal(after.ended_at, null);
    assert.equal(after.source, "term_change", "not mistaken for the first record");
    assert.equal(after.school_year_id, other.school_year_id);
    assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM term_staff_history WHERE organization_id = $1 AND ended_at IS NULL AND term_id <> $2", [ORG, other.term_id])).rows[0].n, 0);
  });
});

test("the staff save still works when the log can't be written", { skip }, async () => {
  await withTransaction(async ({ client, make, klass }) => {
    const termStaff = require("../utils/termStaff");
    const a = await make("A");
    await termStaff.sync(client, ORG, { source: "test" }); // the table is known to exist
    await client.query("DROP TABLE term_staff_history"); // rolled back with the test
    const originalError = console.error; console.error = () => {};
    try {
      await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [a, klass]);
      const result = await termStaff.sync(client, ORG, { source: "staff_form_edit" });
      assert.equal(result, null);
    } finally { console.error = originalError; }
    // The transaction is still usable: the assignment is there.
    const { rows } = await client.query("SELECT 1 FROM user_classes WHERE class_id = $1", [klass]);
    assert.equal(rows.length, 1);
  });
});
