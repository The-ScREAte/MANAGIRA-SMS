const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const { takesSql, limitedTakers } = require("../utils/studentSubjects");
const tpl = require("../utils/reportTemplate");

const connection = process.env.DB_CONNECTION_STRING;
const run = connection ? test : test.skip;

// Rolled back at the end: nothing stays in the database.
async function inTransaction(body) {
  const client = new Client({ connectionString: connection, ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query("BEGIN");
    // The per-term records exist (2027-01-24_subject_takers.sql); with none saved, everything below reads as before.
    await require("../utils/studentSubjects").checkReady(client);
    await body(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

run("a whole-class subject stays the whole class's after a score is saved for one pupil", () => inTransaction(async (c) => {
  const { rows: [cls] } = await c.query("SELECT class_id, organization_id FROM classes WHERE class_id = 146");
  const { rows: pupils } = await c.query(
    `SELECT es.student_id, e.term_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
      WHERE es.class_id = 146 AND e.term_id = (SELECT e2.term_id FROM enrolled_students es2 JOIN enrollments e2 ON e2.enrollment_id = es2.enrollment_id
        WHERE es2.class_id = 146 GROUP BY e2.term_id ORDER BY COUNT(*) DESC LIMIT 1) ORDER BY es.student_id LIMIT 3`);
  assert.equal(pupils.length, 3);
  const term = pupils[0].term_id;
  const { rows: [subject] } = await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Zz test', 146, $1) RETURNING subject_id", [cls.organization_id]);
  const takes = async (studentId) => (await c.query(`SELECT ${takesSql("$1::int", "$2::int", "$3")} AS takes`, [studentId, subject.subject_id, term])).rows[0].takes;

  // Nobody listed: everyone takes it.
  assert.equal(await takes(pupils[0].student_id), true);
  assert.equal(await takes(pupils[1].student_id), true);

  // A term list row, such as the database writes when a score is saved, doesn't limit the subject.
  await c.query("INSERT INTO student_term_subjects (student_id, subject_id, term_id, organization_id) VALUES ($1,$2,$3,$4)", [pupils[0].student_id, subject.subject_id, term, cls.organization_id]);
  assert.equal(await takes(pupils[1].student_id), true, "one pupil's first mark must not take the subject from the rest");
  assert.equal((await limitedTakers(c, cls.organization_id, term, [subject.subject_id])).size, 0);

  // Given to one pupil on Edit student: a classmate with no list of their own still takes it (one pupil's
  // ticks never hide the rest of the class)...
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1,$2,$3)", [pupils[1].student_id, subject.subject_id, cls.organization_id]);
  assert.equal(await takes(pupils[1].student_id), true);
  await c.query("DELETE FROM student_subjects WHERE student_id = $1", [pupils[2].student_id]);
  assert.equal(await takes(pupils[2].student_id), true, "a pupil nobody ticked subjects for takes every subject");
  let limited = await limitedTakers(c, cls.organization_id, term, [subject.subject_id]);
  assert.ok(limited.get(subject.subject_id).has(pupils[1].student_id));
  assert.ok(limited.get(subject.subject_id).has(pupils[2].student_id));

  // ...but a classmate whose own list in this class leaves it out doesn't take it.
  const { rows: [other] } = await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Zz other', 146, $1) RETURNING subject_id", [cls.organization_id]);
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1,$2,$3)", [pupils[2].student_id, other.subject_id, cls.organization_id]);
  assert.equal(await takes(pupils[2].student_id), false);
  limited = await limitedTakers(c, cls.organization_id, term, [subject.subject_id]);
  assert.ok(!limited.get(subject.subject_id).has(pupils[2].student_id));
}));

run("a list from pupils who have moved to another class doesn't limit the subject", () => inTransaction(async (c) => {
  const { rows: [cls] } = await c.query("SELECT class_id, organization_id FROM classes WHERE class_id = 146");
  const { rows: pupils } = await c.query(
    `SELECT es.student_id, e.term_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
      WHERE es.class_id = 146 ORDER BY es.student_id LIMIT 2`);
  const term = pupils[0].term_id;
  // Someone who isn't enrolled in this class this term (last year's pupil) is listed for the subject.
  const { rows: [outsider] } = await c.query(
    `SELECT s.student_id FROM students s WHERE s.organization_id = $1 AND NOT EXISTS (
       SELECT 1 FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
        WHERE es.student_id = s.student_id AND es.class_id = 146 AND e.term_id = $2) LIMIT 1`, [cls.organization_id, term]);
  const { rows: [subject] } = await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Zz moved', 146, $1) RETURNING subject_id", [cls.organization_id]);
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1,$2,$3)", [outsider.student_id, subject.subject_id, cls.organization_id]);
  // Even a current pupil with a list of their own in the class takes it: nobody here this term is listed.
  const { rows: [other] } = await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Zz kept', 146, $1) RETURNING subject_id", [cls.organization_id]);
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1,$2,$3)", [pupils[0].student_id, other.subject_id, cls.organization_id]);
  const takes = async (studentId) => (await c.query(`SELECT ${takesSql("$1::int", "$2::int", "$3")} AS takes`, [studentId, subject.subject_id, term])).rows[0].takes;
  assert.equal(await takes(pupils[0].student_id), true);
  assert.equal(await takes(pupils[1].student_id), true);
  assert.equal((await limitedTakers(c, cls.organization_id, term, [subject.subject_id])).has(subject.subject_id), false);
}));

test("a template's Please tick rows and subject rows follow the pupil's own subjects", () => {
  const choiceRows = [{ subject: "PERSONAL DEVELOPMENT", title: "I DO MY WORK QUIETLY", choice: "Yes" }, { subject: "NUMERACY", title: "Final exams", choice: "" }];
  const listed = { choiceRows, templateSubjects: [{ subject_name: "NUMERACY", choiceTitles: ["Final exams"], choices: {} }], subjects: [] };
  const unlisted = { choiceRows: [choiceRows[1]], templateSubjects: listed.templateSubjects, subjects: [] };
  const rowText = "{{choice[PERSONAL DEVELOPMENT].title}} {{choice[PERSONAL DEVELOPMENT].mark:Yes}}";
  assert.equal(tpl.__itemsFor("choice", { locals: {} }, listed, rowText).length, 1);
  assert.equal(tpl.__itemsFor("choice", { locals: {} }, unlisted, rowText).length, 0);
  assert.equal(tpl.__itemsFor("subject", { locals: {} }, unlisted, "{{subject.name}} {{subject.choice:Final exams=Yes}}").length, 1);
});
