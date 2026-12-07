"use strict";

// Keeps the stored totals and positions of one subject (assessment_results.total_subject_score /
// total_percentage / grade, student_positions) in step with the one formula in utils/subjectScore.js.
// Every writer of scores calls this, so a stored number is never worked out another way: a score
// saved, an online test marked, a discussion graded, Google Classroom's grades, a weight changed.
//
// total_subject_score keeps the raw points earned on the graded assessments (what the old column
// held); total_percentage is the weighted percentage, the number everything else ranks and grades by.

const subjectScore = require("./subjectScore");
const { round2 } = require("./termTotals");

async function loadSubject(db, { organizationId, classId, subjectId, termId, studentIds = null }) {
  const assessments = await db.query(
    `SELECT assessment_id, max_score, weight, category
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

// Writes totals (for studentIds, or everyone with a score) and positions (always the whole class:
// a place depends on everybody). resolveGrade(percent) -> grade label.
async function refresh(db, ctx, { resolveGrade, studentIds = null } = {}) {
  const { organizationId, classId, subjectId, termId } = ctx;
  const { assessments, byStudent } = await loadSubject(db, ctx);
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

module.exports = { loadSubject, totalsFor, refresh };
