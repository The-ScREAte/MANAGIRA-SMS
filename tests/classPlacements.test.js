// One enrollment per term, and the history of where a pupil sat (dates and reasons). These tests use the
// database named by DB_CONNECTION_STRING and only run against a local copy (127.0.0.1 / localhost).
const test = require("node:test");
const assert = require("node:assert/strict");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;

const { Pool } = require("pg");
const placements = require("../utils/placements");
const keeper = require("../utils/enrollmentKeeper");
const merge = require("../scripts/mergeDuplicateEnrollments");
const { checkSchool } = require("../utils/yearIntegrity");

const day = (n) => placements.addDays(placements.todayIso(), n);
let pool;
let org;
let fx; // { yearId, termId, nextTermId, classA, classB, students: [..] }

async function build(db) {
  const o = (await db.query(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('ZE placements test', 'x', 'x', $1, 'x') RETURNING organization_id`,
    [`ze-placements-${Date.now()}@example.invalid`])).rows[0].organization_id;
  const yearId = (await db.query(`INSERT INTO school_years (year_label, current, organization_id) VALUES ('ZE year', TRUE, $1) RETURNING id`, [o])).rows[0].id;
  const term = async (name, from, to, current) => (await db.query(
    `INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING term_id`,
    [yearId, name, from, to, o, current])).rows[0].term_id;
  const termId = await term("ZE term 1", day(-30), day(30), true);
  const nextTermId = await term("ZE term 2", day(60), day(120), false);
  const cls = async (name) => (await db.query(`INSERT INTO classes (class_name, organization_id) VALUES ($1, $2) RETURNING class_id`, [name, o])).rows[0].class_id;
  const classA = await cls("ZE A");
  const classB = await cls("ZE B");
  const students = [];
  for (const n of ["One", "Two", "Three"]) {
    students.push((await db.query(`INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('ZE', $1, $2, $3) RETURNING student_id`, [n, classA, o])).rows[0].student_id);
  }
  return { o, fx: { yearId, termId, nextTermId, classA, classB, students } };
}

async function wipe(o) {
  const q = (sql) => pool.query(sql, [o]).catch(() => {});
  await q(`DELETE FROM class_placements WHERE organization_id = $1`);
  await q(`DELETE FROM enrolled_students WHERE enrollment_id IN (SELECT enrollment_id FROM enrollments WHERE organization_id = $1)`);
  await q(`DELETE FROM enrolled_classes WHERE enrollment_id IN (SELECT enrollment_id FROM enrollments WHERE organization_id = $1)`);
  await q(`DELETE FROM enrollments WHERE organization_id = $1`);
  await q(`DELETE FROM students WHERE organization_id = $1`);
  await q(`DELETE FROM classes WHERE organization_id = $1`);
  await q(`DELETE FROM terms WHERE organization_id = $1`);
  await q(`DELETE FROM school_years WHERE organization_id = $1`);
  await q(`DELETE FROM organizations WHERE organization_id = $1`);
}

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  const made = await build(pool);
  org = made.o;
  fx = made.fx;
});
test.after(async () => {
  if (!local) return;
  await wipe(org);
  await pool.end();
});

const termOf = () => ({ term_id: fx.termId, school_year_id: fx.yearId });

maybe("two concurrent enrollmentFor calls give one enrollment (index path and lock path)", async () => {
  for (const useIndex of [true, false]) {
    const term = useIndex ? termOf() : { term_id: fx.nextTermId, school_year_id: fx.yearId };
    const ids = await Promise.all(Array.from({ length: 8 }, () => keeper.enrollmentFor(pool, org, term, { useIndex })));
    assert.equal(new Set(ids).size, 1, `useIndex ${useIndex}: every caller gets the same enrollment`);
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM enrollments WHERE organization_id = $1 AND term_id = $2`, [org, term.term_id]);
    assert.equal(rows[0].n, 1);
  }
});

maybe("a mid-term class move writes two placements with the right dates, school year and term", async () => {
  const [sid] = fx.students;
  const enrollmentId = await keeper.enrollmentFor(pool, org, termOf());
  await pool.query(`INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3)`, [enrollmentId, sid, fx.classA]);
  // Before any history exists the pupil has one implied placement for the whole term.
  let list = (await placements.placementsFor(pool, org, { studentIds: [sid], termId: fx.termId })).get(sid);
  assert.equal(list.length, 1);
  assert.equal(list[0].implied, true);
  assert.equal(list[0].start, day(-30));

  const moved = await keeper.moveStudentsToClassInCurrentTerm(pool, {
    organizationId: org, studentIds: [sid], classId: fx.classB, placement: { start: day(-10), reason: "Level change", note: "Moved up a set", changedBy: null, source: "test" },
  });
  assert.equal(moved, 1);
  const { rows } = await pool.query(
    `SELECT class_id, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e, reason, reason_code, end_reason, note, school_year_id, term_id
       FROM class_placements WHERE organization_id = $1 AND student_id = $2 ORDER BY start_date`, [org, sid]);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].class_id, rows[0].s, rows[0].e, rows[0].reason], [fx.classA, day(-30), day(-11), "Enrolled"]);
  assert.deepEqual([rows[1].class_id, rows[1].s, rows[1].e, rows[1].reason, rows[1].reason_code, rows[1].note], [fx.classB, day(-10), null, "Level change", "LEVEL_CHANGE", "Moved up a set"]);
  assert.equal(rows[0].end_reason, "Level change");
  assert.ok(rows.every((r) => r.school_year_id === fx.yearId && r.term_id === fx.termId));
  const now = (await pool.query(`SELECT class_id FROM enrolled_students WHERE enrollment_id = $1 AND student_id = $2`, [enrollmentId, sid])).rows[0];
  assert.equal(now.class_id, fx.classB);

  // A date outside the term is held inside it.
  const [, second] = fx.students;
  await pool.query(`INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3)`, [enrollmentId, second, fx.classA]);
  await keeper.moveStudentsToClassInCurrentTerm(pool, { organizationId: org, studentIds: [second], classId: fx.classB, placement: { start: day(400) } });
  const last = (await pool.query(`SELECT to_char(start_date,'YYYY-MM-DD') AS s FROM class_placements WHERE student_id = $1 ORDER BY start_date DESC LIMIT 1`, [second])).rows[0];
  assert.equal(last.s, day(30));
});

maybe("leaving the school closes the open placement as Left school with the reason as its note", async () => {
  const sid = fx.students[2];
  const enrollmentId = await keeper.enrollmentFor(pool, org, termOf());
  await pool.query(`INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3)`, [enrollmentId, sid, fx.classA]);
  await placements.reconcile(pool, { organizationId: org, termId: fx.termId, studentIds: [sid], start: day(-5) });
  const done = await placements.leave(pool, { organizationId: org, studentIds: [sid], note: "Moved abroad" });
  assert.equal(done.closed.length, 1);
  const { rows } = await pool.query(`SELECT to_char(end_date,'YYYY-MM-DD') AS e, end_reason, end_reason_code, end_note FROM class_placements WHERE student_id = $1`, [sid]);
  // leaving takes the school's own today (utils/schoolTime.js)
  assert.deepEqual([rows[0].e, rows[0].end_reason, rows[0].end_reason_code, rows[0].end_note], [placements.todayIso(org), "Left school", "WITHDRAWN", "Moved abroad"]);
  // Marked as having left, a later whole-term pass doesn't open a placement for them again.
  await pool.query(`UPDATE students SET graduated = TRUE WHERE student_id = $1`, [sid]);
  const again = await placements.reconcile(pool, { organizationId: org, termId: fx.termId });
  assert.equal(again.opened.length, 0);
  // Restored the same day: the placement is reopened, as if nothing happened.
  await pool.query(`UPDATE students SET graduated = FALSE WHERE student_id = $1`, [sid]);
  const back = await placements.readmit(pool, { organizationId: org, studentIds: [sid] });
  assert.equal(back.reopened, 1);
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM class_placements WHERE student_id = $1`, [sid])).rows[0].n, 1);
});

// Duplicates can't exist while the index does, so this test makes them inside a transaction that is rolled
// back: the index is dropped there (DDL is transactional) and every merge step runs on savepoints.
async function inRolledBackTransaction(fn) {
  const c = await pool.connect();
  const shim = {
    query: async (sql, args) => {
      // (the index can't be built while the transaction still has deferred checks pending)
      if (/CREATE UNIQUE INDEX/.test(sql)) await c.query("SET CONSTRAINTS ALL IMMEDIATE");
      return c.query(sql, args);
    },
    connect: async () => ({
      query: (sql, args) => {
        const s = String(sql).trim();
        if (s === "BEGIN") return c.query("SAVEPOINT merge_try");
        if (s === "COMMIT") return c.query("RELEASE SAVEPOINT merge_try");
        if (s === "ROLLBACK") return c.query("ROLLBACK TO SAVEPOINT merge_try");
        return c.query(sql, args);
      },
      release() {},
    }),
  };
  try {
    await c.query("BEGIN");
    await fn(c, shim);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
}

maybe("the merge script's dry run lists a duplicated term and changes nothing; --apply merges it", async () => {
  await inRolledBackTransaction(async (c, shim) => {
    await c.query(`DROP INDEX IF EXISTS enrollments_one_per_term`);
    const term = fx.nextTermId;
    const mk = async () => (await c.query(`INSERT INTO enrollments (school_year_id, term_id, organization_id, created_at) VALUES ($1, $2, $3, NOW()) RETURNING enrollment_id`, [fx.yearId, term, org])).rows[0].enrollment_id;
    const first = (await c.query(`SELECT enrollment_id FROM enrollments WHERE organization_id = $1 AND term_id = $2`, [org, term])).rows[0].enrollment_id;
    const second = await mk();
    const [s1, s2] = fx.students;
    await c.query(`INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3), ($4, $2, $5), ($4, $6, $3)`, [first, s1, fx.classA, second, fx.classB, s2]);

    const checks = await checkSchool(c, org);
    assert.ok(checks.some((f) => f.key === "one-enrollment-per-term"), "the duplicate enrollment is found");
    assert.ok(checks.some((f) => f.key === "one-class-per-student-per-term"), "the pupil in two classes is found");

    const dry = await merge.mergeDuplicates(shim, { schoolId: org, apply: false });
    assert.equal(dry.duplicates.length, 1);
    assert.deepEqual(dry.duplicates[0].merge, [second]);
    assert.equal(dry.duplicates[0].pupilsInTwoClasses.length, 1);
    assert.equal((await c.query(`SELECT COUNT(*)::int AS n FROM enrollments WHERE organization_id = $1 AND term_id = $2`, [org, term])).rows[0].n, 2, "a dry run changes nothing");

    const done = await merge.mergeDuplicates(shim, { schoolId: org, apply: true });
    assert.equal(done.merged, 1);
    assert.equal((await c.query(`SELECT COUNT(*)::int AS n FROM enrollments WHERE organization_id = $1 AND term_id = $2`, [org, term])).rows[0].n, 1);
    const rows = (await c.query(`SELECT student_id, class_id FROM enrolled_students WHERE enrollment_id = $1 ORDER BY student_id`, [first])).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows.find((r) => r.student_id === s1).class_id, fx.classA, "with no records the oldest row wins");
    assert.equal(rows.find((r) => r.student_id === s2).class_id, fx.classA);
    assert.ok((await checkSchool(c, org)).every((f) => !/^one-/.test(f.key)));
  });
});

maybe("the new health checks are clean for a healthy school", async () => {
  const findings = await checkSchool(pool, org);
  assert.ok(!findings.some((f) => /^one-/.test(f.key)));
});

maybe("a save still works when recording fails (the table is gone)", async () => {
  await inRolledBackTransaction(async (c) => {
    await c.query(`DROP TABLE class_placements`);
    const sid = fx.students[1];
    const enrollmentId = (await c.query(`SELECT enrollment_id FROM enrollments WHERE organization_id = $1 AND term_id = $2`, [org, fx.termId])).rows[0].enrollment_id;
    const savedBefore = (await c.query(`SELECT class_id FROM enrolled_students WHERE enrollment_id = $1 AND student_id = $2`, [enrollmentId, sid])).rows[0].class_id;
    const moved = await keeper.moveStudentsToClassInCurrentTerm(c, { organizationId: org, studentIds: [sid], classId: savedBefore === fx.classA ? fx.classB : fx.classA, placement: { start: day(-1) } });
    assert.equal(moved, 1, "the class change itself is saved");
    // the transaction is still usable afterwards
    const { rows } = await c.query(`SELECT class_id FROM enrolled_students WHERE enrollment_id = $1 AND student_id = $2`, [enrollmentId, sid]);
    assert.notEqual(rows[0].class_id, savedBefore);
    const none = await placements.placementsFor(c, org, { studentIds: [sid], termId: fx.termId });
    assert.equal(none.get(sid).length, 1, "read as one implied placement");
  });
});
