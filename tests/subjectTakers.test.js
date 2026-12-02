// Who takes a subject, per term (subject_term_settings / subject_term_students): the explicit model that sits
// beside the older rule in utils/studentSubjects.js. Needs the local copy (class 146 of school 63, terms 100
// and 101) with 2027-01-24_subject_takers.sql applied; everything is rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const rule = require("../utils/studentSubjects");
const { takesSql, limitedTakers } = rule;

const connection = process.env.DB_CONNECTION_STRING;
const run = connection ? test : test.skip;

async function inTransaction(body) {
  const client = new Client({ connectionString: connection, ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query("BEGIN");
    await body(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

async function classSetup(c) {
  const { rows: [cls] } = await c.query("SELECT class_id, organization_id FROM classes WHERE class_id = 146");
  const { rows: pupils } = await c.query(
    `SELECT es.student_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
      WHERE es.class_id = 146 AND e.term_id = 100 ORDER BY es.student_id LIMIT 5`
  );
  assert.ok(await rule.checkReady(c), "the 2027-01-24 migration has run");
  const takes = async (studentId, subjectId, term) =>
    (await c.query(`SELECT ${takesSql("$1::int", "$2::int", "$3")} AS takes`, [studentId, subjectId, term])).rows[0].takes;
  return { cls, pupils: pupils.map((p) => p.student_id), takes };
}

const make = async (c, orgId, classId, name) =>
  (await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [name, classId, orgId])).rows[0].subject_id;

run("adding a subject: everyone, only some pupils, or nobody yet", () => inTransaction(async (c) => {
  const { cls, pupils, takes } = await classSetup(c);
  const org = cls.organization_id;
  const everyone = await make(c, org, 146, "Zz everyone");
  const some = await make(c, org, 146, "Zz some");
  const nobody = await make(c, org, 146, "Zz nobody");
  assert.ok(await rule.setSubjectTakers(c, { organizationId: org, subjectId: everyone, classId: 146, termId: 100, mode: "all" }));
  await rule.setSubjectTakers(c, { organizationId: org, subjectId: some, classId: 146, termId: 100, mode: "some", studentIds: [pupils[0], pupils[1], 999999999] });
  await rule.setSubjectTakers(c, { organizationId: org, subjectId: nobody, classId: 146, termId: 100, mode: "none" });

  for (const p of pupils) assert.equal(await takes(p, everyone, 100), true, "everyone takes it");
  assert.equal(await takes(pupils[0], some, 100), true);
  assert.equal(await takes(pupils[1], some, 100), true);
  assert.equal(await takes(pupils[2], some, 100), false, "a pupil not ticked doesn't take it");
  for (const p of pupils) assert.equal(await takes(p, nobody, 100), false, "nobody yet");

  const limited = await limitedTakers(c, org, 100, [everyone, some, nobody]);
  assert.equal(limited.has(everyone), false, "a whole-class subject is not limited");
  assert.deepEqual([...limited.get(some)].sort((a, b) => a - b), [pupils[0], pupils[1]].sort((a, b) => a - b));
  assert.equal(limited.get(nobody).size, 0, "nobody yet is still a subject for chosen pupils");
  // A pupil never listed for a pupil-less subject can be given it later.
  await rule.setPupilSubjects(c, { organizationId: org, studentId: pupils[2], classId: 146, termId: 100, subjectIds: [nobody] });
  assert.equal(await takes(pupils[2], nobody, 100), true);
  assert.equal(await takes(pupils[3], nobody, 100), false);
}));

run("a pupil dropping a subject in one term leaves the earlier term as it was", () => inTransaction(async (c) => {
  const { cls, takes } = await classSetup(c);
  const org = cls.organization_id;
  const { rows: both } = await c.query(
    `SELECT es.student_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
      WHERE es.class_id = 146 AND e.term_id = 101 ORDER BY es.student_id`
  );
  assert.ok(both.length >= 2, "two pupils are in the class in both terms");
  const [dropper, keeper] = both.map((r) => r.student_id);
  const elective = await make(c, org, 146, "Zz elective");
  const core = await make(c, org, 146, "Zz core");

  // Autumn (100, current): the pupil drops the elective. Spring hasn't started, so nothing is written down for it.
  await rule.setPupilSubjects(c, { organizationId: org, studentId: dropper, classId: 146, termId: 100, subjectIds: [core] });
  assert.equal(await takes(dropper, elective, 100), false, "dropped in autumn");
  assert.equal(await takes(keeper, elective, 100), true, "a classmate still takes it");
  const early = await c.query("SELECT COUNT(*)::int AS n FROM subject_term_settings WHERE term_id = 101 AND subject_id = ANY($1::int[])", [[elective, core]]);
  assert.equal(early.rows[0].n, 0, "a term still to come is never written down early");
  // A pupil's choice for a term that hasn't started isn't recorded there.
  assert.equal(await rule.setPupilSubjects(c, { organizationId: org, studentId: dropper, classId: 146, termId: 101, subjectIds: [core, elective] }), false);

  // Spring becomes current: autumn's choices carry on into it.
  await c.query("UPDATE terms SET current = (term_id = 101) WHERE organization_id = $1", [org]);
  await rule.carryToTerm(c, org, 101);
  assert.equal(await takes(dropper, elective, 101), false, "the choice carries on into the next term");
  assert.equal(await takes(keeper, elective, 101), true);

  // In spring the pupil takes it up again; autumn stays as it was.
  await rule.setPupilSubjects(c, { organizationId: org, studentId: dropper, classId: 146, termId: 101, subjectIds: [core, elective] });
  assert.equal(await takes(dropper, elective, 101), true);
  assert.equal(await takes(dropper, elective, 100), false, "autumn is unchanged");
  // And the keeper drops it in spring: autumn still lists it for them.
  await rule.setPupilSubjects(c, { organizationId: org, studentId: keeper, classId: 146, termId: 101, subjectIds: [core] });
  assert.equal(await takes(keeper, elective, 101), false);
  assert.equal(await takes(keeper, elective, 100), true, "the earlier term keeps its list");
  // A second carry never overwrites a choice made in the term.
  await rule.carryToTerm(c, org, 101);
  assert.equal(await takes(dropper, elective, 101), true);
}));

run("editing this year leaves last year's subject list alone", () => inTransaction(async (c) => {
  const { cls, pupils } = await classSetup(c);
  const org = cls.organization_id;
  const { rows: [other] } = await c.query("SELECT class_id FROM classes WHERE organization_id = $1 AND class_id <> 146 ORDER BY class_id LIMIT 1", [org]);
  const lastYear = await make(c, org, other.class_id, "Zz last year");
  const thisA = await make(c, org, 146, "Zz this A");
  const thisB = await make(c, org, 146, "Zz this B");
  await c.query("DELETE FROM student_subjects WHERE student_id = $1", [pupils[0]]);
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1, $2, $3)", [pupils[0], lastYear, org]);
  const listOf = async () => (await c.query("SELECT subject_id FROM student_subjects WHERE student_id = $1 ORDER BY subject_id", [pupils[0]])).rows.map((r) => r.subject_id);

  await rule.replaceOwnList(c, org, pupils[0], [thisA], 146);
  assert.deepEqual(await listOf(), [lastYear, thisA].sort((a, b) => a - b), "last year's list is untouched");
  await rule.replaceOwnList(c, org, pupils[0], [thisB], 146);
  assert.deepEqual(await listOf(), [lastYear, thisB].sort((a, b) => a - b));
  await rule.replaceOwnList(c, org, pupils[0], [], 146);
  assert.deepEqual(await listOf(), [lastYear]);
  // A subject of another class can't be slipped into this class's list.
  await rule.replaceOwnList(c, org, pupils[0], [lastYear], 146);
  assert.deepEqual(await listOf(), [lastYear]);
}));

run("where nothing is saved per term, the older rule reads exactly as before", () => inTransaction(async (c) => {
  await classSetup(c);
  const { rows } = await c.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE ${takesSql("es.student_id", "sub.subject_id", "e.term_id")} IS DISTINCT FROM ${rule.legacyTakesSql("es.student_id", "sub.subject_id", "e.term_id")})::int AS different
       FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
       JOIN subjects sub ON sub.class_id = es.class_id AND sub.organization_id = e.organization_id
      WHERE e.organization_id = 63 AND NOT EXISTS (SELECT 1 FROM subject_term_settings x WHERE x.subject_id = sub.subject_id AND x.term_id = e.term_id)`
  );
  assert.ok(rows[0].total > 0);
  assert.equal(rows[0].different, 0);
}));

run("a class change takes the pupil's choices out of the class they left, only when they have left it", () => inTransaction(async (c) => {
  const { cls, pupils, takes } = await classSetup(c);
  const org = cls.organization_id;
  const some = await make(c, org, 146, "Zz leaves");
  await rule.setSubjectTakers(c, { organizationId: org, subjectId: some, classId: 146, termId: 100, mode: "some", studentIds: [pupils[0]] });
  assert.equal(await takes(pupils[0], some, 100), true);
  await rule.leaveClass(c, { organizationId: org, studentId: pupils[0], classId: 146, termId: 100 });
  assert.equal(await takes(pupils[0], some, 100), true, "still enrolled in the class, so nothing is taken away");
  await c.query(`DELETE FROM enrolled_students es USING enrollments e WHERE e.enrollment_id = es.enrollment_id AND e.term_id = 100 AND es.student_id = $1 AND es.class_id = 146`, [pupils[0]]);
  await rule.leaveClass(c, { organizationId: org, studentId: pupils[0], classId: 146, termId: 100 });
  const { rows } = await c.query("SELECT 1 FROM subject_term_students WHERE student_id = $1 AND subject_id = $2", [pupils[0], some]);
  assert.equal(rows.length, 0);
}));

run("a pupil enrolled ahead for a term to come keeps the subjects they ticked when it begins", () => inTransaction(async (c) => {
  const { cls, pupils, takes } = await classSetup(c);
  const org = cls.organization_id;
  const music = await make(c, org, 146, "Zz music");
  await rule.setSubjectTakers(c, { organizationId: org, subjectId: music, classId: 146, termId: 100, mode: "some", studentIds: [pupils[0]] });
  // A newcomer enrolled only in spring, who ticked music on their own list.
  const { rows: [kid] } = await c.query(
    "INSERT INTO students (first_name, last_name, organization_id, class_id) VALUES ('Zz', 'Newcomer', $1, 146) RETURNING student_id", [org]);
  const { rows: [enr] } = await c.query("SELECT enrollment_id FROM enrollments WHERE organization_id = $1 AND term_id = 101 ORDER BY enrollment_id LIMIT 1", [org]);
  await c.query("INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, 146)", [enr.enrollment_id, kid.student_id]);
  await c.query("INSERT INTO student_subjects (student_id, subject_id, organization_id) VALUES ($1, $2, $3)", [kid.student_id, music, org]);
  await c.query("UPDATE terms SET current = (term_id = 101) WHERE organization_id = $1", [org]);
  await rule.carryToTerm(c, org, 101);
  assert.equal(await takes(kid.student_id, music, 101), true, "the newcomer's ticked subject counts");
  assert.equal(await takes(pupils[1], music, 101), false, "a continuing pupil who wasn't chosen still doesn't take it");
}));
