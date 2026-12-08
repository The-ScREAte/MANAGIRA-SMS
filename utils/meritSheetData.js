// Merit sheet numbers, shared by the merit sheet page (printController) and
// Mira (internalApiController) so both always show the same totals, grades
// and positions.
const { buildStudentDisplayId, getOrganizationStudentIdSettings } = require("./studentIdDisplay");
const { formatDisplayName } = require("./organizationDisplayPreferences");
const termTotals = require("./termTotals");

// Optional merit sheet columns staff can show or hide. S/N, student name and
// the assessment scores are always shown. The defaults are the original
// layout, so links and callers that do not choose columns are unchanged.
const MERIT_SHEET_COLUMN_KEYS = [
  "studentId",
  "gender",
  "grade",
  "subjectTotal",
  "total",
  "average",
  "percentage",
  "overallGrade",
  "position",
  "remark",
];
const DEFAULT_MERIT_SHEET_COLUMNS = ["studentId", "grade", "total", "average", "position"];

// Accepts an array or comma-separated list of column keys; undefined means
// "not chosen" and gives the defaults. Returns the enabled keys in order.
function parseMeritSheetColumns(input) {
  if (input === undefined || input === null) return [...DEFAULT_MERIT_SHEET_COLUMNS];
  const requested = new Set(
    (Array.isArray(input) ? input : String(input).split(","))
      .map((value) => String(value || "").trim())
      .filter(Boolean)
  );
  return MERIT_SHEET_COLUMN_KEYS.filter((key) => requested.has(key));
}

function meritSheetColumnFlags(columnKeys) {
  const enabled = new Set(columnKeys);
  return Object.fromEntries(MERIT_SHEET_COLUMN_KEYS.map((key) => [key, enabled.has(key)]));
}

// Picks the school's grade band for a percentage (Report Settings grading
// scale): the band containing it, else the nearest band, else the higher one.
function resolveScoreBand(bands, percentage) {
  if (!Number.isFinite(percentage) || !bands.length) return null;
  let best = null;
  let bestDistance = Infinity;
  bands.forEach((band) => {
    const from = Number(band.from_percentage);
    const to = Number(band.to_percentage);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    const distance = percentage >= from && percentage <= to ? 0 : percentage < from ? from - percentage + 1000 : percentage - to;
    if (!best || distance < bestDistance || (distance === bestDistance && from > Number(best.from_percentage))) {
      best = band;
      bestDistance = distance;
    }
  });
  return best;
}

function formatMeritSheetGrade(label, mode = "letters") {
  const original = String(label || "").trim();
  if (!original) return "-";
  if (mode !== "numbers") return original;
  const numberMatch = original.match(/-?\d+(?:\.\d+)?/);
  return numberMatch ? String(Number(numberMatch[0])) : original;
}

function getOrdinalSuffix(n) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

// Loads and computes a merit sheet for one class and term over the selected
// subjects and assessments. Returns null when the class or term does not
// belong to the organization.
async function buildMeritSheetData(db, { organizationId, classId, termId, subjectIds, assessmentIds, nameDisplayFormat }) {
  // Everything below depends only on the organization, class, term and
  // selection, so the reads run together.
  const [
    organizationResult,
    studentIdSettings,
    classDetailsResult,
    subjectsResult,
    assessmentsResult,
    studentsResult,
    scoresResult,
    scoreBandsResult,
    gradeDisplaySettingsResult,
  ] = await Promise.all([
    db.query(
      `
        SELECT organization_name, logo_path
        FROM organizations
        WHERE organization_id = $1
    `,
      [organizationId]
    ),
    getOrganizationStudentIdSettings(db, organizationId),
    db.query(
      `
        SELECT c.class_name, t.term_name, sy.year_label
        FROM classes c
        JOIN terms t ON t.term_id = $1 AND t.organization_id = $2
        JOIN school_years sy ON t.school_year_id = sy.id
        WHERE c.class_id = $3 AND c.organization_id = $2
    `,
      [termId, organizationId, classId]
    ),
    db.query(
      `SELECT subject_id, subject_name
       FROM subjects
       WHERE subject_id = ANY($1::int[]) AND class_id = $2 AND organization_id = $3
       ORDER BY subject_name ASC, subject_id ASC`,
      [subjectIds, classId, organizationId]
    ),
    db.query(
      `SELECT assessment_id, subject_id, title, weight, category, max_score, ${require("./assessmentSimple").closedSql("")} AS closed
       FROM assessments
       WHERE assessment_id = ANY($1::int[]) AND class_id = $2 AND term_id = $3 AND organization_id = $4
       ORDER BY assessment_id ASC`,
      [assessmentIds, classId, termId, organizationId]
    ),
    db.query(`SELECT es.student_id, s.custom_student_id, s.first_name, s.last_name, s.gender
     FROM enrolled_students es
     JOIN students s ON es.student_id = s.student_id
     JOIN enrollments e ON es.enrollment_id = e.enrollment_id
     WHERE es.class_id = $1
       AND e.term_id = $2
       AND e.organization_id = $3
       AND ${require("./stayedForTerm").stayedForTermSql("es.student_id", "es.class_id", "$2::int")}`, [classId, termId, organizationId]),
    db.query(
      `
        SELECT
          ar.student_id,
          a.subject_id,
          a.title AS assessment_title,
          ar.score,
          COALESCE(
            (
              SELECT NULLIF(sr.grade_label, '')
              FROM score_remarks sr
              WHERE sr.organization_id = $3
                AND sr.class_id = $1
                AND sr.term_id = $2
              ORDER BY
                CASE
                  WHEN ar.total_percentage >= sr.from_percentage
                       AND ar.total_percentage <= sr.to_percentage THEN 0
                  ELSE 1
                END,
                CASE
                  WHEN ar.total_percentage > sr.to_percentage THEN ar.total_percentage - sr.to_percentage
                  WHEN ar.total_percentage < sr.from_percentage THEN sr.from_percentage - ar.total_percentage + 1000
                  ELSE 0
                END,
                sr.from_percentage DESC
              LIMIT 1
            ),
            CASE
              WHEN ar.total_percentage IS NULL THEN NULL
              WHEN ar.total_percentage >= 90 THEN 'A'
              WHEN ar.total_percentage >= 80 THEN 'B'
              WHEN ar.total_percentage >= 70 THEN 'C'
              WHEN ar.total_percentage >= 60 THEN 'D'
              ELSE 'F'
            END
          ) AS grade,
          a.weight
        FROM assessment_results ar
        JOIN assessments a ON ar.assessment_id = a.assessment_id
        WHERE ar.class_id = $1 AND ar.term_id = $2 AND ar.organization_id = $3
    `,
      [classId, termId, organizationId]
    ),
    // The class's grading scale for this term (Overall Grade and Remark).
    db.query(
      `SELECT from_percentage, to_percentage, NULLIF(TRIM(grade_label), '') AS grade_label, NULLIF(TRIM(remark), '') AS remark
     FROM score_remarks
     WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
      [organizationId, classId, termId]
    ),
    db.query(
      `SELECT display_settings
       FROM report_settings
       WHERE organization_id = $1 AND class_id = $2 AND term_id = $3`,
      [organizationId, classId, termId]
    ),
  ]);

  const organization = organizationResult.rows[0] || null;
  const classDetails = classDetailsResult.rows[0] || null;
  if (!organization || !classDetails) {
    return { organization, classDetails: null };
  }

  const assessmentsBySubject = new Map();
  assessmentsResult.rows.forEach((assessment) => {
    const key = Number(assessment.subject_id);
    if (!assessmentsBySubject.has(key)) assessmentsBySubject.set(key, []);
    assessmentsBySubject.get(key).push(assessment);
  });
  const selectedSubjectsData = subjectsResult.rows.map((subject) => ({
    ...subject,
    assessments: assessmentsBySubject.get(Number(subject.subject_id)) || [],
  }));

  const students = studentsResult.rows;
  // A subject given to particular students (Edit student › Subjects) counts only for them, as on the report card.
  const takersBySubject = await require("./studentSubjects")
    .limitedTakers(db, organizationId, termId, selectedSubjectsData.map((subject) => Number(subject.subject_id)))
    .catch(() => new Map());
  const scoreBands = scoreBandsResult.rows;
  const displaySettings = gradeDisplaySettingsResult.rows[0]?.display_settings || {};
  const gradeMode = displaySettings.sections?.gradePresentation?.mode === "numbers"
    ? "numbers"
    : displaySettings.sections?.gradePresentation?.mode === "both"
      ? "both"
      : "letters";

  // Scores indexed by student, subject and assessment title.
  const scoreByKey = new Map();
  scoresResult.rows.forEach((score) => {
    const key = `${score.student_id}|${score.subject_id}|${score.assessment_title}`;
    if (!scoreByKey.has(key)) scoreByKey.set(key, score);
  });

  // Process students and attach scores, grades, and positions
  const meritSheetData = students.map((student) => {
    const studentScores = selectedSubjectsData.map((subject) => {
      // Out of every subject the student takes, scored yet or not (utils/subjectScore.js `overall`): a subject with
      // assessments but nothing entered adds its full maximum (the sum of its weights) to what the student is out of, like the report card.
      const takers = takersBySubject.get(Number(subject.subject_id));
      const takes = !takers || takers.has(Number(student.student_id));
      const subjectAssessments = subject.assessments.map((assessment) => {
        const scoreData = scoreByKey.get(`${student.student_id}|${subject.subject_id}|${assessment.title}`);

        // A score that was never entered shows "-" and isn't counted (utils/termTotals.js), as in the gradebook,
        // until the assessment's deadline has passed: then it is a 0 (utils/subjectScore.js).
        const entered = scoreData && !termTotals.isBlank(scoreData.score);
        const zero = !entered && takes && assessment.closed === true;
        return {
          title: assessment.title,
          score: entered ? scoreData.score : (zero ? 0 : "-"),
          grade: scoreData ? scoreData.grade : "-",
          weight: assessment.weight,
          max: Number(assessment.max_score) || 0,
          closed: assessment.closed === true && takes,
        };
      });

      // The one formula (utils/subjectScore.js): each assessment by the school's weight, out of the sum of the weights.
      const counted = require("./subjectScore").compute({
        assessments: subjectAssessments.map((assessment, index) => ({ assessment_id: index, max_score: assessment.max, weight: assessment.weight, closed: assessment.closed })),
        scoreFor: (assessment) => {
          const found = subjectAssessments[assessment.assessment_id];
          return found && found.score !== "-" ? found.score : null;
        },
      });

      return {
        subjectName: subject.subject_name,
        assessments: subjectAssessments,
        totalScore: counted.hasScores ? counted.score : 0,
        maxScore: counted.hasScores || takes ? counted.maxScore : 0,
        entered: counted.gradedCount,
      };
    });

    const totalScore = studentScores.reduce(
      (total, subject) => total + subject.totalScore,
      0
    );
    // Out of every subject the student takes (each out of the sum of its weights), and the average over the subjects they have scores in.
    const maxPossibleTotal = studentScores.reduce((total, subject) => total + subject.maxScore, 0);
    const scoredSubjects = studentScores.filter((subject) => subject.entered > 0).length;
    const averageScore = scoredSubjects > 0 ? totalScore / scoredSubjects : 0;
    // Two decimals (halves up), as on the gradebook and report card; the grade band is looked up from it.
    const hasRecordedScore = studentScores.some((subject) =>
      subject.assessments.some((assessment) => assessment.score !== "-" && assessment.score !== null)
    );
    // No scores yet: no percentage, rather than 0 out of everything.
    const percentageValue = hasRecordedScore ? termTotals.percentOf(totalScore, maxPossibleTotal) : null;
    // No scores yet: no grade band, rather than the lowest band.
    const scoreBand = percentageValue === null || !hasRecordedScore ? null : resolveScoreBand(scoreBands, percentageValue);
    const genderText = String(student.gender || "").trim();

    return {
      studentId: buildStudentDisplayId(student, studentIdSettings),
      name:
        formatDisplayName(student, nameDisplayFormat) ||
        [student.first_name, student.last_name].filter(Boolean).join(" ").trim(),
      scores: studentScores,
      totalScore: termTotals.round2(totalScore).toFixed(2),
      averageScore: termTotals.round2(averageScore).toFixed(2),
      percentage: percentageValue === null ? "-" : `${percentageValue.toFixed(2)}%`,
      percentageValue,
      gender: genderText ? genderText.charAt(0).toUpperCase() + genderText.slice(1).toLowerCase() : "-",
      overallGrade: formatMeritSheetGrade(scoreBand?.grade_label, gradeMode),
      remark: scoreBand?.remark || "-",
    };
  });

  // Sort students by total score and assign positions
  // Ranked by each student's overall percentage: their subjects' scores over every subject's maximum, the
  // same overall the report card ranks by. Without a percentage, last.
  const rankKey = (student) => (student.percentageValue === null ? -Infinity : student.percentageValue);
  meritSheetData.sort((a, b) => rankKey(b) - rankKey(a) || Number(b.totalScore) - Number(a.totalScore));
  const hasAnyRecordedScore = meritSheetData.some((student) =>
    Array.isArray(student.scores) &&
    student.scores.some((subject) =>
      Array.isArray(subject.assessments) &&
      subject.assessments.some((assessment) => assessment.score !== "-" && assessment.score !== null)
    )
  );

  // Standard competition ranking (1, 1, 3) so tied totals share a
  // position, matching the report card and score sheet.
  let previousRoundedTotal = null;
  let previousPosition = 0;
  meritSheetData.forEach((student, index) => {
    const roundedTotal = rankKey(student);
    const position = roundedTotal === previousRoundedTotal ? previousPosition : index + 1;
    previousRoundedTotal = roundedTotal;
    previousPosition = position;
    // A student with no scores yet holds no place (the gradebook and report card show "-").
    student.position = hasAnyRecordedScore && student.percentageValue !== null
      ? `${position}${getOrdinalSuffix(position)}`
      : "-";
  });

  return {
    organization,
    classDetails,
    subjects: selectedSubjectsData,
    meritSheet: meritSheetData,
    hasAnyRecordedScore,
  };
}

module.exports = {
  MERIT_SHEET_COLUMN_KEYS,
  DEFAULT_MERIT_SHEET_COLUMNS,
  parseMeritSheetColumns,
  meritSheetColumnFlags,
  resolveScoreBand,
  formatMeritSheetGrade,
  buildMeritSheetData,
};
