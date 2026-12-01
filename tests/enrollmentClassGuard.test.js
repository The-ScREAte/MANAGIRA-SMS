// Taking a class out of a term's enrollment is refused while the class has assessments in that term.
// The controller runs against a copy of the local test database inside a transaction that is always rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);

test("modifyEnrollmentPost refuses to drop a class that has assessments", { skip: local ? false : "needs the local test database (:55432)" }, async () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const controller = require("../controllers/enrollmentController");
  try {
    const row = (await pool.query(
      `SELECT e.enrollment_id, e.organization_id, ec.class_id AS with_tests
         FROM enrollments e JOIN enrolled_classes ec ON ec.enrollment_id = e.enrollment_id
        WHERE e.organization_id = 63 AND e.term_id = 100
          AND EXISTS (SELECT 1 FROM assessments a WHERE a.class_id = ec.class_id AND a.term_id = e.term_id)
        LIMIT 1`
    )).rows[0];
    assert.ok(row, "the local copy has a class with assessments in term 100");
    // Every write is rolled back: COMMIT becomes ROLLBACK.
    const db = {
      query: (...a) => pool.query(...a),
      connect: async () => {
        const client = await pool.connect();
        const query = client.query.bind(client);
        client.query = (text, ...rest) => query(/^\s*COMMIT\s*$/i.test(String(text)) ? "ROLLBACK" : text, ...rest);
        return client;
      },
    };
    // Everyone stays enrolled (so the student rule can't be what refuses); only the class with assessments is left out.
    const others = (await pool.query("SELECT class_id FROM enrolled_classes WHERE enrollment_id = $1 AND class_id <> $2", [row.enrollment_id, row.with_tests])).rows.map((r) => r.class_id);
    const people = (await pool.query("SELECT student_id, class_id FROM enrolled_students WHERE enrollment_id = $1", [row.enrollment_id])).rows;
    const selectedStudents = {};
    people.forEach((p) => { (selectedStudents[p.class_id] = selectedStudents[p.class_id] || []).push(p.student_id); });
    const req = { body: { selectedClasses: others, selectedStudents }, params: { enrollmentId: row.enrollment_id }, query: { confirmMove: "1" }, session: { organizationId: 63 }, flash() {} };
    let status = 200, payload = null;
    const res = { status(code) { status = code; return this; }, json(body) { payload = body; return this; }, redirect() { return this; } };
    await controller.modifyEnrollmentPost(req, res, db);
    assert.ok(status === 409 || (payload && payload.success === false), JSON.stringify({ status, payload }));
    assert.match(String(payload && payload.message), /can't leave this term: it already has assessments/);
    const still = await pool.query("SELECT 1 FROM enrolled_classes WHERE enrollment_id = $1 AND class_id = $2", [row.enrollment_id, row.with_tests]);
    assert.equal(still.rowCount, 1);
  } finally { await pool.end(); }
});
