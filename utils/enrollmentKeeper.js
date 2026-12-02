"use strict";

// One place that keeps students enrolled, term by term. Rules:
// - Enrolling is always ADD-only: it never removes a student from a term. Only an explicit,
//   guarded action (Delete Enrollment, Modify Enrollment, a promotion's own reverse) removes anyone.
// - A year's students are enrolled in a TERM of it (the current term of the current year, otherwise
//   the year's first term), never in a term-less or "latest created" enrollment.
// - Every active student with a class is enrolled in the school's current term
//   (`ensureCurrentTermEnrollment`); a student who has attendance, scores or a report card in a term
//   is enrolled in that term (`ensureEnrollmentWhereRecordsExist`). A student already enrolled in a
//   later term (a future intake) is left as they are.
// - One enrollment per school per term (unique index `enrollments_one_per_term`, migration
//   2027-01-24): every writer gets it through `enrollmentFor`, never its own INSERT.
// - Wherever a pupil's class in a term starts, changes or ends, `utils/placements.js` records it
//   (dates and reason) in the same transaction; enrolled_students.class_id stays the class now.
// `db` is a pool or a client.

const placements = require("./placements");

async function currentTerm(db, organizationId) {
  const { rows } = await db.query(
    `SELECT t.term_id, t.school_year_id, t.start_date, to_char(t.start_date, 'YYYY-MM-DD') AS s, to_char(t.end_date, 'YYYY-MM-DD') AS e
       FROM terms t JOIN school_years sy ON sy.id = t.school_year_id AND sy.organization_id = t.organization_id
      WHERE t.organization_id = $1 AND t.current = TRUE AND sy.current = TRUE
      ORDER BY t.start_date DESC LIMIT 1`,
    [organizationId]
  );
  return rows[0] || null;
}

// The term a school year's students are enrolled in: its current term when it is the current year,
// otherwise its first term. null when the year has no terms yet.
async function termForYear(db, organizationId, yearId) {
  const { rows } = await db.query(
    `SELECT t.term_id, t.school_year_id, t.start_date
       FROM terms t JOIN school_years sy ON sy.id = t.school_year_id AND sy.organization_id = t.organization_id
      WHERE t.organization_id = $1 AND t.school_year_id = $2
      ORDER BY (sy.current AND t.current) DESC, t.start_date ASC, t.term_id ASC LIMIT 1`,
    [organizationId, yearId]
  );
  return rows[0] || null;
}

// The index that holds a term to one enrollment; once seen it stays seen (migrations only add).
let oneEnrollmentIndex = false;
async function hasOneEnrollmentIndex(db) {
  if (oneEnrollmentIndex) return true;
  const { rows } = await db.query(`SELECT to_regclass('public.enrollments_one_per_term') IS NOT NULL AS there`);
  if (rows[0] && rows[0].there) oneEnrollmentIndex = true;
  return oneEnrollmentIndex;
}

async function isInsideTransaction(db) {
  if (typeof db.release !== "function") return false;
  const { rows } = await db.query(`SELECT now() <> statement_timestamp() AS inside`);
  return Boolean(rows[0] && rows[0].inside);
}

// The term's enrollment: found, or made once however many saves ask at the same moment. With the
// unique index it is INSERT ... ON CONFLICT DO NOTHING then a read; before the index exists, a
// transaction-level advisory lock on (school, term) makes them take turns. `term` is
// { term_id, school_year_id }. (`useIndex: false` is for tests: it takes the lock path.)
async function enrollmentFor(db, organizationId, term, { useIndex = true } = {}) {
  const find = async (client) => {
    const found = await client.query(
      `SELECT enrollment_id FROM enrollments WHERE organization_id = $1 AND term_id = $2 ORDER BY enrollment_id LIMIT 1`,
      [organizationId, term.term_id]
    );
    return found.rows.length ? found.rows[0].enrollment_id : null;
  };
  const existing = await find(db);
  if (existing) return existing;
  if (useIndex && await hasOneEnrollmentIndex(db)) {
    await db.query(
      `INSERT INTO enrollments (school_year_id, term_id, organization_id, created_at) VALUES ($1, $2, $3, NOW())
       ON CONFLICT (organization_id, term_id) DO NOTHING`,
      [term.school_year_id, term.term_id, organizationId]
    );
    return find(db);
  }
  // No index yet: take turns. Inside the caller's transaction the lock is held until it ends.
  const locked = async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`enrollment:${organizationId}:${term.term_id}`]);
    const again = await find(client);
    if (again) return again;
    const created = await client.query(
      `INSERT INTO enrollments (school_year_id, term_id, organization_id, created_at) VALUES ($1, $2, $3, NOW()) RETURNING enrollment_id`,
      [term.school_year_id, term.term_id, organizationId]
    );
    return created.rows[0].enrollment_id;
  };
  if (await isInsideTransaction(db)) return locked(db);
  const own = typeof db.release === "function" ? db : await db.connect();
  try {
    await own.query("BEGIN");
    const id = await locked(own);
    await own.query("COMMIT");
    return id;
  } catch (error) {
    await own.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (own !== db) own.release();
  }
}

// Edit Student / bulk edit with a school year: enroll these students in that year's term, only
// adding. A student already in the term keeps their place (and takes the new class only when one
// was chosen); every other enrollment they have stays exactly as it was.
async function enrollStudentsInYear(db, { organizationId, yearId, studentIds, classId = null, placement = {} }) {
  const term = await termForYear(db, organizationId, yearId);
  if (!term) {
    const error = new Error("That school year has no terms yet. Add a term to it first, then enroll the student.");
    error.userFacing = true;
    throw error;
  }
  const enrollmentId = await enrollmentFor(db, organizationId, term);
  const ids = (studentIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return { termId: term.term_id, enrollmentId, added: 0 };
  // A pupil already in the term and about to take another class: write down where they are first.
  if (classId) await placements.reconcile(db, { organizationId, termId: term.term_id, studentIds: ids, baselineOnly: true, source: placement.source });
  const added = await db.query(
    `INSERT INTO enrolled_students (enrollment_id, student_id, class_id)
     SELECT $1, s.student_id, COALESCE($4::int, s.class_id)
       FROM students s WHERE s.organization_id = $2 AND s.student_id = ANY($3::int[])
     ON CONFLICT (enrollment_id, student_id) DO NOTHING`,
    [enrollmentId, organizationId, ids, classId]
  );
  if (classId) {
    await db.query(
      `UPDATE enrolled_students SET class_id = $2 WHERE enrollment_id = $1 AND student_id = ANY($3::int[]) AND class_id IS DISTINCT FROM $2`,
      [enrollmentId, classId, ids]
    );
  }
  await placements.reconcile(db, { organizationId, termId: term.term_id, studentIds: ids, ...placement });
  return { termId: term.term_id, enrollmentId, added: added.rowCount || 0 };
}

// A class change moves the student in the school's CURRENT term only: earlier terms keep the class
// they had (report cards and transcripts show it), later terms are planned separately.
// `placement` ({ start, reason, note, changedBy, source }): from which day, and why (placement history).
async function moveStudentsToClassInCurrentTerm(db, { organizationId, studentIds, classId, placement = {} }) {
  const ids = (studentIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length || !classId) return 0;
  const term = await currentTerm(db, organizationId);
  if (!term) return 0;
  await placements.reconcile(db, { organizationId, termId: term.term_id, studentIds: ids, baselineOnly: true, source: placement.source });
  const result = await db.query(
    `UPDATE enrolled_students es SET class_id = $1
       FROM enrollments e
      WHERE es.enrollment_id = e.enrollment_id AND e.organization_id = $2 AND e.term_id = $3
        AND es.student_id = ANY($4::int[]) AND es.class_id IS DISTINCT FROM $1`,
    [classId, organizationId, term.term_id, ids]
  );
  if (result.rowCount) await placements.reconcile(db, { organizationId, termId: term.term_id, studentIds: ids, ...placement });
  return result.rowCount || 0;
}

// Every active student with a class is enrolled in the current term. Add-only.
// neverEnrolledOnly: only students who have no enrollment anywhere (the nightly sweep, which must not
// undo a deliberate removal from a term).
// placementStart: 'today' (a pupil enrolled now, the nightly sweep) or 'termStart' (a term that has just
// become the current one carries everyone over from its first day).
async function ensureCurrentTermEnrollment(db, organizationId, { studentIds = null, neverEnrolledOnly = false, placementStart = "today" } = {}) {
  const term = await currentTerm(db, organizationId);
  if (!term) return { added: 0, termId: null };
  const ids = Array.isArray(studentIds) ? studentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0) : null;
  if (ids && !ids.length) return { added: 0, termId: term.term_id };
  const needs = await db.query(
    `SELECT s.student_id FROM students s
      WHERE s.organization_id = $1 AND NOT COALESCE(s.graduated, FALSE) AND s.class_id IS NOT NULL
        AND ($2::int[] IS NULL OR s.student_id = ANY($2::int[]))
        AND (NOT $5::boolean OR NOT EXISTS (SELECT 1 FROM enrolled_students any_es WHERE any_es.student_id = s.student_id))
        AND NOT EXISTS (
          SELECT 1 FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
            JOIN terms t ON t.term_id = e.term_id
           WHERE es.student_id = s.student_id AND e.organization_id = $1
             AND (t.term_id = $3 OR t.start_date > $4))
      LIMIT 20000`,
    [organizationId, ids, term.term_id, term.start_date, neverEnrolledOnly]
  );
  if (!needs.rows.length) return { added: 0, termId: term.term_id };
  const enrollmentId = await enrollmentFor(db, organizationId, term);
  const result = await db.query(
    `INSERT INTO enrolled_students (enrollment_id, student_id, class_id)
     SELECT $1, s.student_id, s.class_id FROM students s WHERE s.organization_id = $2 AND s.student_id = ANY($3::int[])
     ON CONFLICT (enrollment_id, student_id) DO NOTHING`,
    [enrollmentId, organizationId, needs.rows.map((r) => Number(r.student_id))]
  );
  if (result.rowCount) {
    await placements.reconcile(db, { organizationId, termId: term.term_id, studentIds: needs.rows.map((r) => Number(r.student_id)), start: placementStart, source: "enrollment keeper" });
  }
  return { added: result.rowCount || 0, termId: term.term_id };
}

// A student with attendance, scores or a report card in a term is enrolled in that term (their
// class there is the one on the record, else the class they are in now). Graduated students keep
// their history as it is.
async function ensureEnrollmentWhereRecordsExist(db, organizationId) {
  const { rows } = await db.query(
    `WITH rec AS (
       SELECT student_id, term_id, class_id FROM student_reports WHERE organization_id = $1 AND term_id IS NOT NULL
       UNION ALL SELECT student_id, term_id, class_id FROM attendance_records WHERE organization_id = $1 AND term_id IS NOT NULL
       UNION ALL SELECT ar.student_id, a.term_id, ar.class_id FROM assessment_results ar JOIN assessments a ON a.assessment_id = ar.assessment_id WHERE a.organization_id = $1 AND a.term_id IS NOT NULL)
     SELECT DISTINCT ON (rec.student_id, rec.term_id) rec.student_id, rec.term_id, COALESCE(rec.class_id, s.class_id) AS class_id
       FROM rec JOIN students s ON s.student_id = rec.student_id AND s.organization_id = $1
      WHERE NOT COALESCE(s.graduated, FALSE)
        AND NOT EXISTS (SELECT 1 FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
                         WHERE es.student_id = rec.student_id AND e.term_id = rec.term_id)
      ORDER BY rec.student_id, rec.term_id`,
    [organizationId]
  );
  let added = 0;
  const termRows = new Map();
  const placedByTerm = new Map();
  for (const row of rows) {
    if (!termRows.has(row.term_id)) {
      const t = await db.query(`SELECT term_id, school_year_id FROM terms WHERE term_id = $1 AND organization_id = $2`, [row.term_id, organizationId]);
      termRows.set(row.term_id, t.rows[0] || null);
    }
    const term = termRows.get(row.term_id);
    if (!term) continue;
    const enrollmentId = await enrollmentFor(db, organizationId, term);
    const r = await db.query(
      `INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3) ON CONFLICT (enrollment_id, student_id) DO NOTHING`,
      [enrollmentId, row.student_id, row.class_id]
    );
    added += r.rowCount || 0;
    if (r.rowCount) {
      if (!placedByTerm.has(row.term_id)) placedByTerm.set(row.term_id, []);
      placedByTerm.get(row.term_id).push(Number(row.student_id));
    }
  }
  // Their class there is on the record from the term's first day.
  for (const [termId, studentIds] of placedByTerm) {
    await placements.reconcile(db, { organizationId, termId, studentIds, start: "termStart", source: "enrollment keeper" });
  }
  return { added };
}

// The nightly sweep: every school, add-only. Returns what it repaired.
async function keepEveryoneEnrolled(db) {
  const { rows } = await db.query(`SELECT DISTINCT organization_id FROM students WHERE organization_id IS NOT NULL`);
  const repaired = [];
  for (const { organization_id: organizationId } of rows) {
    try {
      const a = await ensureCurrentTermEnrollment(db, organizationId, { neverEnrolledOnly: true });
      const b = await ensureEnrollmentWhereRecordsExist(db, organizationId);
      if (a.added || b.added) repaired.push({ organizationId, currentTerm: a.added, withRecords: b.added });
    } catch (error) {
      console.error(`[enrollmentKeeper] school ${organizationId}:`, error.message);
    }
  }
  return repaired;
}

// New classes join the current term's enrollment (add-only), so a class made today shows on the
// dashboard and offers its students and assessments today. Nothing happens without a current term.
async function enrollNewClasses(db, organizationId, classIds) {
  const ids = (classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return { added: 0 };
  const term = await currentTerm(db, organizationId);
  if (!term) return { added: 0 };
  const enrollmentId = await enrollmentFor(db, organizationId, term);
  const result = await db.query(
    `INSERT INTO enrolled_classes (enrollment_id, class_id)
     SELECT $1, c.class_id FROM classes c
      WHERE c.organization_id = $2 AND c.class_id = ANY($3::int[])
        AND NOT EXISTS (SELECT 1 FROM enrolled_classes ec WHERE ec.enrollment_id = $1 AND ec.class_id = c.class_id)`,
    [enrollmentId, organizationId, ids]
  );
  return { added: result.rowCount || 0, termId: term.term_id };
}

module.exports = {
  enrollNewClasses, currentTerm, termForYear, enrollmentFor, enrollStudentsInYear, moveStudentsToClassInCurrentTerm,
  ensureCurrentTermEnrollment, ensureEnrollmentWhereRecordsExist, keepEveryoneEnrolled,
};
