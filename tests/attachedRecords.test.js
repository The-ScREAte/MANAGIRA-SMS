// Nothing is deleted while anything is attached (utils/recordGuards.js, utils/userAttachments.js), and
// Add student's Future Term offers only terms that haven't started (utils/futureTerms.js). Runs on the
// local test database inside a transaction that is always rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;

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

const teacher = async (client) => (await client.query(
  `INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password)
   VALUES ($1, 'ZA', 'Teacher', $2, 'Teacher', $2, 'x') RETURNING user_id`, [ORG, `za-${Date.now()}-${Math.random()}@example.invalid`]
)).rows[0].user_id;

test("a class with a subject or a teacher, and a subject with a teacher or pupils' choices, are kept", { skip }, async () => {
  await inTransaction(async (client) => {
    const { savedRecords } = require("../utils/recordGuards");
    const klass = (await client.query("INSERT INTO classes (organization_id, class_name) VALUES ($1, 'ZA class') RETURNING class_id", [ORG])).rows[0].class_id;
    assert.deepEqual(await savedRecords(client, "class", [klass], ORG), [], "an empty class can go");
    const subject = (await client.query("INSERT INTO subjects (organization_id, class_id, subject_name) VALUES ($1, $2, 'ZA subject') RETURNING subject_id", [ORG, klass])).rows[0].subject_id;
    assert.deepEqual((await savedRecords(client, "class", [klass], ORG)).map((r) => r.text), ["1 subject"]);
    assert.deepEqual(await savedRecords(client, "subject", [subject], ORG), [], "a subject with nothing attached can go");
    const t = await teacher(client);
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [t, klass]);
    await client.query("INSERT INTO user_subjects (user_id, subject_id) VALUES ($1, $2)", [t, subject]);
    assert.ok((await savedRecords(client, "class", [klass], ORG)).some((r) => r.text === "1 teacher assigned"));
    assert.deepEqual((await savedRecords(client, "subject", [subject], ORG)).map((r) => r.text), ["1 teacher assigned"]);
    await client.query("DELETE FROM user_subjects WHERE subject_id = $1", [subject]);
    const pupil = (await client.query("SELECT student_id FROM students WHERE organization_id = $1 LIMIT 1", [ORG])).rows[0].student_id;
    await client.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1, $2, $3)", [pupil, subject, ORG]);
    assert.deepEqual((await savedRecords(client, "subject", [subject], ORG)).map((r) => r.text), ["1 pupil's subject choice"]);
  });
});

test("a staff account with anything attached isn't deleted; its own settings don't count", { skip }, async () => {
  await inTransaction(async (client) => {
    const { attachedToUser, attachedMessage } = require("../utils/userAttachments");
    const t = await teacher(client);
    await client.query("INSERT INTO user_permissions (user_id, organization_id, permission_key) VALUES ($1, $2, 'use_mira')", [t, ORG]);
    assert.deepEqual(await attachedToUser(client, t), [], "only its own settings: it can go");
    const klass = (await client.query("SELECT class_id FROM classes WHERE organization_id = $1 LIMIT 1", [ORG])).rows[0].class_id;
    await client.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, FALSE)", [t, klass]);
    const attached = await attachedToUser(client, t);
    assert.deepEqual(attached.map((r) => r.text), ["1 class assignment"]);
    assert.match(attachedMessage("ZA Teacher", attached), /can't be deleted because records are attached: 1 class assignment\. Put them on hold/);
  });
});

test("Future Term offers only terms that haven't started", { skip }, async () => {
  await inTransaction(async (client) => {
    const { futureTermsFor, futureTerm } = require("../utils/futureTerms");
    const year = (await client.query("INSERT INTO school_years (organization_id, year_label, created_at) VALUES ($1, 'ZA 2090-2091', NOW()) RETURNING id", [ORG])).rows[0].id;
    const add = async (name, start, end, current = false) => (await client.query(
      "INSERT INTO terms (organization_id, school_year_id, term_name, start_date, end_date, current) VALUES ($1, $2, $3, $4, $5, $6) RETURNING term_id",
      [ORG, year, name, start, end, current]
    )).rows[0].term_id;
    await client.query("UPDATE terms SET current = FALSE WHERE organization_id = $1", [ORG]);
    const past = await add("ZA past", "2090-01-05", "2090-03-30");
    const now = await add("ZA now", "2090-04-10", "2090-06-30", true);
    const next = await add("ZA next", "2090-08-20", "2090-12-15");
    const { schoolYears, nextTerm } = await futureTermsFor(client, ORG);
    const offered = schoolYears.flatMap((y) => y.terms.map((t) => t.term_id));
    assert.ok(offered.includes(next));
    assert.ok(!offered.includes(past) && !offered.includes(now), "neither a past term nor the current one");
    assert.equal(nextTerm.term_id, next, "the soonest future term is chosen first");
    assert.ok(await futureTerm(client, ORG, year, next));
    assert.equal(await futureTerm(client, ORG, year, now), null, "the current term is refused");
    assert.equal(await futureTerm(client, ORG, year, past), null, "a past term is refused");
  });
});
