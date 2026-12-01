"use strict";

// A student who has left (Graduates & Alumni) belongs on a class's report cards, merit sheet and class size
// only for a term where they have something in that class: a score or answer, or attendance. Withdrawn
// before the term's work began, they print no empty card and are never ranked "35th / 35". Everyone still
// at the school is listed as enrolled.
function stayedForTermSql(studentExpr, classExpr, termParam) {
  return `(NOT COALESCE((SELECT sl.graduated FROM students sl WHERE sl.student_id = ${studentExpr}), FALSE)
    OR EXISTS (SELECT 1 FROM assessment_results arl WHERE arl.student_id = ${studentExpr} AND arl.term_id = ${termParam}
                 AND arl.class_id = ${classExpr} AND (arl.score IS NOT NULL OR NULLIF(TRIM(arl.choice_label), '') IS NOT NULL))
    OR EXISTS (SELECT 1 FROM attendance_records atl WHERE atl.student_id = ${studentExpr} AND atl.term_id = ${termParam}
                 AND atl.class_id = ${classExpr}))`;
}

module.exports = { stayedForTermSql };
