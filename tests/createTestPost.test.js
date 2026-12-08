// Create test answers in words, never silently: no tests, no name, no weight, or a name already in the class,
// subject and term. Runs the controller against the local test database (:55432) in a transaction that is rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const skip = local ? false : "needs the local test database (:55432)";

function harness(pool) {
  const db = {
    query: (...a) => pool.query(...a),
    connect: async () => {
      const client = await pool.connect();
      const query = client.query.bind(client);
      client.query = (text, ...rest) => query(/^\s*COMMIT\s*$/i.test(String(text)) ? "ROLLBACK" : text, ...rest);
      return client;
    },
  };
  const call = async (tests) => {
    const req = { body: { termId: 100, tests }, session: { organizationId: 63, userId: 240, user: { user_id: 240, account_type: "Manager", organization_id: 63 }, accountType: "Manager" }, query: {}, flash() {} };
    let status = 200, payload = null;
    const res = { status(code) { status = code; return this; }, json(body) { payload = body; return this; } };
    await require("../controllers/commonController").commonController.createTestPost(req, res, db);
    return { status, payload };
  };
  return call;
}
const one = (o) => ({ testName: "ZZ unit", testWeight: "10", maxScore: "50", scaleBase: "100", category: "Class Assessment", entryMode: "score", classes: ["146"], subjects: ["146-1128"], ...o });

test("createTestPost refuses empty or incomplete tests with a clear message", { skip }, async () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    const call = harness(pool);
    assert.match((await call([])).payload.error, /Add at least one test/);
    assert.match((await call([one({ testName: "  " })])).payload.error, /needs a name/);
    // The weight is the school's own: a missing one is refused (never filled in), as are 0, a negative and text; any
    // number above 0 is accepted as typed (tests/reportSettingsFixes.test.js).
    assert.match((await call([one({ testWeight: "" })])).payload.error, /enter a weight/);
    assert.match((await call([one({ testWeight: undefined })])).payload.error, /enter a weight/);
    assert.match((await call([one({ testWeight: "0" })])).payload.error, /weight above 0/);
    assert.match((await call([one({ testWeight: "-3" })])).payload.error, /weight above 0/);
    assert.match((await call([one({ testWeight: "abc" })])).payload.error, /weight above 0/);
    assert.match((await call([one({ maxScore: "" })])).payload.error, /out of/);
  } finally { await pool.end(); }
});

test("createTestPost says so when the name is already in the class, subject and term", { skip }, async () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  // The way it answers without the simpler form (feature simple_new_test, tests/newTestSimple.test.js has the other way).
  const features = require("../utils/shards/features");
  const realIsOn = features.isOn;
  features.isOn = (key, o) => (key === "simple_new_test" ? false : realIsOn(key, o));
  try {
    const call = harness(pool);
    const existing = (await pool.query("SELECT title, class_id, subject_id FROM assessments WHERE organization_id = 63 AND term_id = 100 AND class_id = 146 AND obsolete_at IS NULL LIMIT 1")).rows[0];
    assert.ok(existing, "the local copy has an assessment in class 146");
    const { status, payload } = await call([one({ testName: existing.title, subjects: [`146-${existing.subject_id}`] })]);
    assert.equal(status, 400);
    assert.match(payload.error, /already exists this term/);
  } finally { features.isOn = realIsOn; await pool.end(); }
});
