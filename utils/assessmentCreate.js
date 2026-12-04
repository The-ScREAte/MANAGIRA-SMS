"use strict";

// The rules every new score assessment follows, whoever makes it: Create test (controllers/commonController.js
// createTestPost) and a graded class discussion (utils/discussionGrading.js). One copy, so a rule is never fixed
// in one place only: the three categories the report card has columns for, one spelling for a name in a school,
// a weight and a "Marked out of" above 0, term / class / subject that belong to the school (and, for a teacher,
// to what they teach), and the insert itself (one assessment per class, subject, name and term).
const CATEGORIES = Object.freeze(["Class Assessment", "Exams Assessment", "Other"]);

const cleanName = (value) => String(value || "").trim().replace(/\s+/g, " ");
// Only the categories the form offers: anything else would be missing from the report card's columns.
const normalizeCategory = (category) => (CATEGORIES.includes(category) ? category : "Class Assessment");

// The sentence for a weight or a "Marked out of" that can't be used, or null.
function scoreProblem({ weight, outOf }, name) {
  const w = Number(weight);
  const o = Number(outOf);
  if (!Number.isFinite(w) || w <= 0) return `"${name}": enter a weight above 0.`;
  if (!Number.isFinite(o) || o <= 0) return `"${name}": enter the score it is out of.`;
  return null;
}

// Every term, class and subject named must be this school's: ids are numbered across all schools, and an
// assessment row for another school's class would block its own. A teacher may add assessments only to a class
// and subject they teach. `pairs` is [[classId, subjectId], ...]. Returns { status, error } or null.
async function schoolProblem(client, req, { organizationId, termId, classIds, pairs }) {
  const bad = (ids) => ids.some((id) => !Number.isInteger(id) || id <= 0);
  const subjectIds = [...new Set(pairs.map((p) => p[1]))];
  const termOk = (await client.query("SELECT 1 FROM terms t JOIN school_years sy ON sy.id = t.school_year_id WHERE t.term_id = $1 AND sy.organization_id = $2", [Number.parseInt(termId, 10) || 0, organizationId])).rowCount > 0;
  const classesOk = !bad(classIds) && (await client.query("SELECT COUNT(*)::int AS n FROM classes WHERE class_id = ANY($1::int[]) AND organization_id = $2", [classIds, organizationId])).rows[0].n === classIds.length;
  const subjectRows = bad(subjectIds) || pairs.some((p) => p.length !== 2) ? null
    : (await client.query("SELECT subject_id, class_id FROM subjects WHERE subject_id = ANY($1::int[]) AND organization_id = $2", [subjectIds, organizationId])).rows;
  const subjectClass = new Map((subjectRows || []).map((r) => [Number(r.subject_id), Number(r.class_id)]));
  const subjectsOk = Boolean(subjectRows) && pairs.every(([cls, subj]) => subjectClass.has(subj) && (!subjectClass.get(subj) || subjectClass.get(subj) === cls));
  if (!termOk || !classesOk || !subjectsOk) return { status: 400, error: "Choose the term, classes and subjects from your own school." };
  const classScope = require("./classScope");
  const teacherOnly = await classScope.teacherScope(client, req);
  if (teacherOnly) {
    for (const [cls, subj] of pairs) {
      if (!(await classScope.withinScope(client, organizationId, teacherOnly, { classId: cls, subjectId: subj }))) {
        return { status: 403, error: "You can only add assessments to the classes and subjects you teach." };
      }
    }
    if (classIds.some((id) => !teacherOnly.classes.has(id))) return { status: 403, error: "You can only add assessments to the classes and subjects you teach." };
  }
  return null;
}

// One spelling per assessment name in a school ("EXAMS " is "Exams"): the spelling already used wins.
async function uniqueName(client, organizationId, name) {
  const existing = await client.query(
    `SELECT title FROM assessments
      WHERE organization_id = $1 AND LOWER(REGEXP_REPLACE(TRIM(title), '\\s+', ' ', 'g')) = LOWER($2)
      ORDER BY assessment_id DESC LIMIT 1`,
    [organizationId, name]
  );
  return existing.rows.length ? existing.rows[0].title.trim() : name;
}

// Inserts one assessment (nothing when that class, subject, name and term already has one). Returns the rows made.
async function insertAssessment(client, a) {
  const { rows } = await client.query(
    `INSERT INTO assessments (
       group_id, title, weight, max_score, category, subject_id, organization_id, term_id, class_id,
       is_locked, is_active, edit_window_start, edit_window_end, scale_base, show_question_set_on_dashboard,
       entry_mode, choice_options
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb)
     ON CONFLICT (class_id, subject_id, title, term_id) DO NOTHING
     RETURNING assessment_id, class_id, subject_id, title`,
    [a.groupId, a.title, a.weight, a.maxScore, a.category, a.subjectId, a.organizationId, a.termId, a.classId,
      a.locked, a.active, a.editWindowStart, a.editWindowEnd, a.scaleBase, a.showQuestionSet, a.entryMode, a.choiceOptions ? JSON.stringify(a.choiceOptions) : null]
  );
  return rows;
}
const nextGroupId = async (client) => (await client.query("SELECT nextval('assessments_group_id_seq') AS next_group_id")).rows[0].next_group_id;

module.exports = { CATEGORIES, cleanName, normalizeCategory, scoreProblem, schoolProblem, uniqueName, insertAssessment, nextGroupId };
