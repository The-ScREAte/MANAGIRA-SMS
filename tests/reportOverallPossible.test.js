const test = require("node:test");
const assert = require("node:assert/strict");
const ejs = require("ejs");
const path = require("path");
const { stayedForTermSql } = require("../utils/stayedForTerm");

const render = (student, sections = {}) => ejs.renderFile(path.join(__dirname, "../views/partials/reportOverall.ejs"), { student, displaySettings: { sections } });

test("before any score, the overall says what it is out of", async () => {
  const html = await render({ totalScoreSum: 0, totalMaxScoreSum: 0, overallPossible: 1000, overallPercentage: "0.00" });
  assert.match(html, /0 \/ 1000/);
  assert.match(html, /0\.00 %/);
});

test("once scores are in, the overall is out of what was scored, as before", async () => {
  const html = await render({ totalScoreSum: 1283, totalMaxScoreSum: 1780, overallPossible: 2000, overallPercentage: "72.08" });
  assert.match(html, /1283 \/ 1780/);
  assert.doesNotMatch(html, /2000/);
});

test("a class with nothing to score yet shows only the percentage", async () => {
  const html = await render({ totalScoreSum: 0, totalMaxScoreSum: 0, overallPossible: 0, overallPercentage: "0.00" });
  assert.doesNotMatch(html, /\d \/ \d/);
  assert.match(html, /0\.00 %/);
});

(process.env.DB_CONNECTION_STRING ? test : test.skip)("a student who left with nothing in the term is off the class's cards; one with scores stays", async () => {
  const { Client } = require("pg");
  const c = new Client({ connectionString: process.env.DB_CONNECTION_STRING, ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query("BEGIN");
    const { rows: [row] } = await c.query(`SELECT es.student_id, es.class_id, e.term_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
      JOIN students s ON s.student_id = es.student_id WHERE s.organization_id = 63 AND NOT COALESCE(s.graduated, FALSE) LIMIT 1`);
    const listed = async () => (await c.query(`SELECT ${stayedForTermSql("$1::int", "$2::int", "$3::int")} AS on_cards`, [row.student_id, row.class_id, row.term_id])).rows[0].on_cards;
    assert.equal(await listed(), true, "still at the school");
    await c.query("UPDATE students SET graduated = TRUE WHERE student_id = $1", [row.student_id]);
    await c.query("DELETE FROM assessment_results WHERE student_id = $1 AND term_id = $2 AND class_id = $3", [row.student_id, row.term_id, row.class_id]);
    await c.query("DELETE FROM attendance_records WHERE student_id = $1 AND term_id = $2 AND class_id = $3", [row.student_id, row.term_id, row.class_id]);
    assert.equal(await listed(), false, "left with nothing in the term");
    const { rows: [a] } = await c.query("SELECT assessment_id, subject_id FROM assessments WHERE class_id = $1 AND term_id = $2 LIMIT 1", [row.class_id, row.term_id]);
    if (a) {
      await c.query("INSERT INTO assessment_results (assessment_id, student_id, class_id, term_id, subject_id, organization_id, score) VALUES ($1,$2,$3,$4,$5,63,10)", [a.assessment_id, row.student_id, row.class_id, row.term_id, a.subject_id]);
      assert.equal(await listed(), true, "left after being scored");
    }
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
