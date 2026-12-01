// Which students a subject belongs to, in one place (gradebook, report cards, report templates and the
// parent and student portals all read it).
//
// Edit student › Subjects (and Add student, and a promotion carrying a pupil's subjects to their new class)
// gives a pupil their own list of subjects in their class. A pupil takes a subject unless BOTH:
//   - classmates enrolled in that class this term are listed for it (the subject is given to particular
//     pupils), and
//   - the pupil has a list of their own in that class that leaves it out.
// So a pupil nobody ticked subjects for takes every subject of their class (one new pupil's ticks never
// hide the rest of the class), a subject nobody in the class is listed for this term is the whole class's
// (last year's pupils, who moved up, don't limit it), and anyone with a result in the subject keeps it.
// Only the explicit lists decide: `student_term_subjects` is also filled by saving a score, so one pupil's
// first mark in a whole-class subject never turns it into a subject "for them only".

// Classmates of the subject's class, enrolled in `term`, listed for `subject`.
const classmatesListed = (subject, term) => `EXISTS (
      SELECT 1 FROM student_subjects lim
        JOIN subjects lsub ON lsub.subject_id = lim.subject_id
        JOIN enrolled_students les ON les.student_id = lim.student_id AND les.class_id = lsub.class_id
        JOIN enrollments le ON le.enrollment_id = les.enrollment_id AND le.term_id = ${term}::int
       WHERE lim.subject_id = ${subject})`;

// The pupil has a subject list of their own in the subject's class.
const ownList = (student, subject) => `EXISTS (
      SELECT 1 FROM student_subjects own
        JOIN subjects osub ON osub.subject_id = own.subject_id
       WHERE own.student_id = ${student}
         AND osub.class_id = (SELECT sc.class_id FROM subjects sc WHERE sc.subject_id = ${subject}))`;

// SQL: true when `student` takes `subject` in `term` (each an SQL expression or $n placeholder).
function takesSql(student, subject, term) {
  return `(
    NOT ${classmatesListed(subject, term)}
    OR NOT ${ownList(student, subject)}
    OR EXISTS (SELECT 1 FROM student_subjects_in_term(${term}::int) t WHERE t.subject_id = ${subject} AND t.student_id = ${student})
    OR EXISTS (SELECT 1 FROM assessment_results ar WHERE ar.subject_id = ${subject} AND ar.term_id = ${term}::int AND ar.student_id = ${student})
  )`;
}

// subject id -> Set of student ids, only for subjects given to particular students this term (a subject
// missing from the map is the whole class's). The set holds the pupils listed for it (or with a result,
// through `student_subjects_in_term`) and the class's pupils with no subject list of their own.
async function limitedTakers(db, organizationId, termId, subjectIds) {
  const map = new Map();
  if (!subjectIds.length) return map;
  const rows = await db.query(
    `WITH subj AS (
       SELECT subject_id, class_id FROM subjects WHERE organization_id = $1 AND subject_id = ANY($3::int[])
     ), enr AS (
       SELECT DISTINCT es.student_id, es.class_id
         FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
        WHERE e.organization_id = $1 AND e.term_id = $2
     ), limited AS (
       SELECT DISTINCT s.subject_id, s.class_id
         FROM subj s
         JOIN student_subjects l ON l.subject_id = s.subject_id
         JOIN enr ON enr.student_id = l.student_id AND enr.class_id = s.class_id
     ), own AS (
       SELECT DISTINCT o.student_id, os.class_id
         FROM student_subjects o JOIN subjects os ON os.subject_id = o.subject_id
        WHERE os.organization_id = $1 AND os.class_id IN (SELECT class_id FROM limited)
     )
     SELECT lm.subject_id, t.student_id
       FROM limited lm JOIN student_subjects_in_term($2::int) t ON t.subject_id = lm.subject_id
     UNION
     SELECT lm.subject_id, enr.student_id
       FROM limited lm JOIN enr ON enr.class_id = lm.class_id
      WHERE NOT EXISTS (SELECT 1 FROM own WHERE own.student_id = enr.student_id AND own.class_id = lm.class_id)`,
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
