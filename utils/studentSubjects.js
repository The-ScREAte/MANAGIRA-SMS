// Which students a subject belongs to, in one place (gradebook, report cards, report templates and the
// parent and student portals all read it).
//
// A subject nobody has been given on Edit student › Subjects belongs to every student of its class. Once it
// is given to particular students (rows in `student_subjects`) it belongs only to them, plus anyone who
// already has a result in it. Only that explicit list decides whether a subject is "limited": the term lists
// the database keeps (`student_term_subjects`) are also filled by saving a score, so one pupil's first mark
// in a whole-class subject must never turn it into a subject "for them only".

// SQL: true when `student` takes `subject` in `term` (each an SQL expression or $n placeholder).
function takesSql(student, subject, term) {
  return `(
    NOT EXISTS (SELECT 1 FROM student_subjects lim WHERE lim.subject_id = ${subject})
    OR EXISTS (SELECT 1 FROM student_subjects_in_term(${term}::int) t WHERE t.subject_id = ${subject} AND t.student_id = ${student})
    OR EXISTS (SELECT 1 FROM assessment_results ar WHERE ar.subject_id = ${subject} AND ar.term_id = ${term}::int AND ar.student_id = ${student})
  )`;
}

// subject id -> Set of student ids, only for subjects given to particular students.
async function limitedTakers(db, organizationId, termId, subjectIds) {
  const map = new Map();
  if (!subjectIds.length) return map;
  const rows = await db.query(
    `SELECT DISTINCT ss.subject_id, ss.student_id
       FROM student_subjects_in_term($2::int) ss
      WHERE ss.organization_id = $1 AND ss.subject_id = ANY($3::int[])
        AND EXISTS (SELECT 1 FROM student_subjects lim WHERE lim.subject_id = ss.subject_id)`,
    [organizationId, termId, subjectIds.map(Number)]
  ).then((r) => r.rows);
  rows.forEach((row) => {
    const id = Number(row.subject_id);
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(Number(row.student_id));
  });
  return map;
}

module.exports = { takesSql, limitedTakers };
