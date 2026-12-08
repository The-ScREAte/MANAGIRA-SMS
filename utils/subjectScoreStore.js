"use strict";

// Keeps the stored totals and positions of one subject (assessment_results.total_subject_score /
// total_percentage / grade, student_positions) in step with the one formula in utils/subjectScore.js.
// Every writer of scores calls this, so a stored number is never worked out another way: a score
// saved, an online test marked, a discussion graded, Google Classroom's grades, a weight changed.
//
// An assessment whose deadline has passed counts a blank as 0 (utils/subjectScore.js), so a student with no score
// still has a total and a place once something in the subject is closed (`closedSubject` / `refreshClosedSince`:
// the hourly job that refreshes subjects whose deadline just passed). Nothing is written to assessment_results for
// the blank itself.
//
// total_subject_score keeps the raw points earned on the graded assessments (what the old column
// held); total_percentage is the weighted percentage, the number everything else ranks and grades by.

const subjectScore = require("./subjectScore");
const { round2 } = require("./termTotals");

async function loadSubject(db, { organizationId, classId, subjectId, termId, studentIds = null }) {
  const assessments = await db.query(
    `SELECT assessment_id, max_score, weight, category, ${require("./assessmentSimple").closedSql("")} AS closed
       FROM assessments
      WHERE organization_id = $1 AND class_id = $2 AND subject_id = $3 AND term_id = $4
      ORDER BY assessment_id`,
    [organizationId, classId, subjectId, termId]
  );
  const results = await db.query(
    `SELECT student_id, assessment_id, score
       FROM assessment_results
      WHERE organization_id = $1 AND class_id = $2 AND subject_id = $3 AND term_id = $4
        AND score IS NOT NULL
        AND ($5::int[] IS NULL OR student_id = ANY($5::int[]))`,
    [organizationId, classId, subjectId, termId, studentIds && studentIds.length ? studentIds : null]
  );
  const byStudent = new Map();
  results.rows.forEach((row) => {
    const id = Number(row.student_id);
    if (!byStudent.has(id)) byStudent.set(id, new Map());
    byStudent.get(id).set(Number(row.assessment_id), Number(row.score));
  });
  return { assessments: assessments.rows, byStudent };
}

function totalsFor(assessments, scores) {
  return subjectScore.compute({
    assessments,
    scoreFor: (assessment) => (scores && scores.has(Number(assessment.assessment_id)) ? scores.get(Number(assessment.assessment_id)) : null),
  });
}

// Students of the class this term who take the subject and have no scores (so no row in `byStudent`): once an
// assessment of the subject is closed their blanks are 0, so they are placed like everyone else.
async function unscoredTakers(db, { organizationId, classId, subjectId, termId }, skip) {
  const { rows } = await db.query(
    `SELECT DISTINCT es.student_id
       FROM enrolled_students es
       JOIN enrollments e ON es.enrollment_id = e.enrollment_id
      WHERE es.class_id = $1 AND e.term_id = $2 AND e.organization_id = $3
        AND ${require("./stayedForTerm").stayedForTermSql("es.student_id", "es.class_id", "$2::int")}
        AND ${require("./studentSubjects").takesSql("es.student_id", "$4::int", "$2")}`,
    [classId, termId, organizationId, subjectId]
  );
  return rows.map((row) => Number(row.student_id)).filter((id) => !skip.has(id));
}

// Writes totals (for studentIds, or everyone with a score) and positions (always the whole class:
// a place depends on everybody). resolveGrade(percent) -> grade label.
async function refresh(db, ctx, { resolveGrade, studentIds = null } = {}) {
  const { organizationId, classId, subjectId, termId } = ctx;
  const { assessments, byStudent } = await loadSubject(db, ctx);
  if (assessments.some((a) => a.closed === true)) {
    for (const id of await unscoredTakers(db, ctx, new Set(byStudent.keys()))) byStudent.set(id, new Map());
  }
  const rows = [];
  const placeRows = [];
  for (const [studentId, scores] of byStudent) {
    const result = totalsFor(assessments, scores);
    placeRows.push({ id: studentId, percent: result.percent, raw: result.rawEarned });
    rows.push({ studentId, result });
  }
  const wanted = studentIds ? new Set(studentIds.map(Number)) : null;
  // A student asked for who has no score left: their stored total is cleared.
  if (wanted) wanted.forEach((id) => { if (!byStudent.has(id)) rows.push({ studentId: id, result: totalsFor(assessments, null) }); });
  const write = rows.filter((row) => !wanted || wanted.has(row.studentId));
  if (write.length) {
    await db.query(
      `UPDATE assessment_results ar
          SET total_subject_score = t.raw, total_percentage = t.percent, grade = t.grade
         FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::text[]) AS t(student_id, raw, percent, grade)
        WHERE ar.student_id = t.student_id AND ar.subject_id = $5 AND ar.term_id = $6 AND ar.class_id = $7
          AND (ar.total_subject_score IS DISTINCT FROM t.raw
               OR ar.total_percentage IS DISTINCT FROM t.percent
               OR ar.grade IS DISTINCT FROM t.grade)`,
      [
        write.map((row) => row.studentId),
        write.map((row) => round2(row.result.rawEarned)),
        write.map((row) => row.result.percent),
        write.map((row) => (row.result.percent === null ? "-" : (resolveGrade ? resolveGrade(row.result.percent) : "-"))),
        subjectId, termId, classId,
      ]
    );
  }
  const places = subjectScore.rank(placeRows);
  const placed = placeRows.filter((row) => places.has(row.id));
  if (placed.length) {
    await db.query(
      `INSERT INTO student_positions (student_id, subject_id, organization_id, total_subject_score, position, class_id, term_id)
       SELECT p.student_id, $2, $3, p.raw, p.position, $4, $5
         FROM unnest($1::int[], $6::numeric[], $7::int[]) AS p(student_id, raw, position)
       ON CONFLICT (student_id, subject_id) DO UPDATE SET
         total_subject_score = EXCLUDED.total_subject_score, position = EXCLUDED.position,
         class_id = EXCLUDED.class_id, term_id = EXCLUDED.term_id`,
      [placed.map((row) => row.id), subjectId, organizationId, classId, termId, placed.map((row) => round2(row.raw)), placed.map((row) => places.get(row.id))]
    );
  }
  // A student with no score left no longer holds a place.
  const keep = placed.map((row) => row.id);
  for (const table of ["student_positions", "student_term_positions"]) {
    await db.query(
      `DELETE FROM ${table} WHERE subject_id = $1 AND organization_id = $2 AND class_id = $3 AND term_id = $4
          AND NOT (student_id = ANY($5::int[]))`,
      [subjectId, organizationId, classId, termId, keep]
    ).catch(() => {});
  }
  return { rows, places };
}

// Subjects (class, subject, term) with an assessment whose deadline passed in the last `interval`: their stored
// totals and places are redone, because a blank became a 0 when the deadline went by and nobody saved anything.
// A refresh only writes what changed, so a repeat is cheap. Run hourly (jobs/scheduler.js), a bounded batch.
async function refreshClosedSince(db, { interval = "100 minutes", limit = 300 } = {}) {
  const assessmentSimple = require("./assessmentSimple");
  const end = assessmentSimple.ready()
    ? "GREATEST(a.edit_window_end, COALESCE(a.late_until, a.edit_window_end))"
    : "a.edit_window_end";
  const { rows } = await db.query(
    `SELECT DISTINCT a.organization_id, a.class_id, a.subject_id, a.term_id
       FROM assessments a
      WHERE a.edit_window_end IS NOT NULL
        AND ${end} < NOW() AND ${end} >= NOW() - $1::interval
        AND a.subject_id IS NOT NULL AND a.class_id IS NOT NULL AND a.term_id IS NOT NULL
      LIMIT $2`,
    [interval, limit]
  );
  let done = 0;
  for (const row of rows) {
    try {
      // The same call every score save makes (grade labels from the class's scale, then totals and places).
      await require("../controllers/commonController").commonController.updateStudentPositions(db, row.subject_id, row.organization_id, row.class_id, row.term_id);
      done += 1;
    } catch (error) {
      console.error("[Grading] Refreshing a closed subject failed:", error.message);
    }
  }
  return { found: rows.length, done };
}

module.exports = { loadSubject, totalsFor, refresh, refreshClosedSince, unscoredTakers };
