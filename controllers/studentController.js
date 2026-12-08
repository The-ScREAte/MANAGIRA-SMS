const { getClassScheduleForTerm } = require("../utils/classScheduleService");
const sanitizeHtml = require("../utils/sanitizeHtml");
const { ensureStudentPortalSchema } = require("../utils/studentPortal");
const {
  ensureAttendanceCalendarSchema,
  getAttendanceCalendarProfile,
  getAttendanceCalendarDays,
  buildCalendarDayMap,
  toDateKey,
  isAttendanceCountableForDate,
} = require("../utils/attendanceCalendar");
const { getStudentTransportationSnapshot } = require("./transportationController");
const features = require("../utils/shards/features");
const overallLunch = require("../utils/overallLunch");
const assessmentSimple = require("../utils/assessmentSimple");
const assessmentApproval = require("../utils/assessmentApproval");
const questionHelp = require("../utils/questionHelp");
const questionMedia = require("../utils/questionMedia");
const { listActivities } = require("../utils/classActivities");

const STUDENT_TESTING_ROOM_FEATURE_NAMES = [
  "Set Assessment Questions",
  "Assessment Questions",
];

function resolveScheduleWatermarkUrl(req) {
  const rawLogo = String(
    req?.schoolDetails?.logo ||
    req?.schoolDetails?.logo_path ||
    req?.session?.schoolLogo ||
    req?.session?.logo ||
    ""
  ).trim();

  if (!rawLogo) return "";
  if (/^https?:\/\//i.test(rawLogo)) return rawLogo;
  if (rawLogo.startsWith("/")) return rawLogo;

  const s3Bucket = String(process.env.S3_BUCKET_NAME || "").trim();
  const s3Region = String(process.env.AWS_REGION || "").trim();
  if (s3Bucket && s3Region) {
    return `https://${s3Bucket}.s3.${s3Region}.amazonaws.com/${rawLogo.replace(/^\/+/, "")}`;
  }

  return `/uploads/${rawLogo.replace(/^\/+/, "")}`;
}

function canUseStudentTestingRoom(req) {
  const allowedFeatures = Array.isArray(req?.session?.allowedFeatures)
    ? req.session.allowedFeatures
    : [];

  if (!allowedFeatures.length) return false;

  const normalized = new Set(
    allowedFeatures.map((featureName) => String(featureName || "").trim().toLowerCase())
  );

  return STUDENT_TESTING_ROOM_FEATURE_NAMES.some((featureName) =>
    normalized.has(String(featureName || "").trim().toLowerCase())
  );
}

let studentAssessmentLockSchemaReady = false;
let studentAssessmentAttemptIntegrityReady = false;
let assessmentQuestionSetRetakeSchemaReady = false;
let assessmentModeSchemaReady = false;

// Each check below reads first and changes a table only when something is missing (utils/schemaHas.js):
// on a shared database the table changes waited on locks and failed the page.
const { alreadyThere } = require("../utils/schemaHas");

async function ensureAssessmentModeSchema(dbClient) {
  if (assessmentModeSchemaReady) return;
  if (await alreadyThere(dbClient, { columns: [["assessments", "open_book"], ["assessments", "time_limit_minutes"], ["assessments", "max_attempts"]] })) {
    assessmentModeSchemaReady = true;
    return;
  }
  await dbClient.query(`
    ALTER TABLE assessments
      ADD COLUMN IF NOT EXISTS open_book BOOLEAN DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS time_limit_minutes INTEGER,
      ADD COLUMN IF NOT EXISTS max_attempts INTEGER DEFAULT 1
  `);
  assessmentModeSchemaReady = true;
}

async function ensureStudentAssessmentLockSchema(dbClient) {
  if (studentAssessmentLockSchemaReady) return;
  if (await alreadyThere(dbClient, { tables: ["student_assessment_lock_overrides"], triggers: ["trg_validate_student_assessment_lock_override_set"] })) {
    studentAssessmentLockSchemaReady = true;
    return;
  }
  await dbClient.query(`
    CREATE TABLE IF NOT EXISTS student_assessment_lock_overrides (
      id SERIAL PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
      assessment_id INTEGER NOT NULL REFERENCES assessments(assessment_id) ON DELETE CASCADE,
      question_set_id INTEGER REFERENCES assessment_question_sets(question_set_id) ON DELETE SET NULL,
      is_locked BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (organization_id, student_id, assessment_id)
    )
  `);

  await dbClient.query(`
    CREATE OR REPLACE FUNCTION validate_student_assessment_lock_override_set()
    RETURNS trigger AS $$
    BEGIN
      IF NEW.question_set_id IS NULL THEN
        RETURN NEW;
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM assessment_question_sets qs
        WHERE qs.question_set_id = NEW.question_set_id
          AND qs.organization_id = NEW.organization_id
          AND qs.assessment_id = NEW.assessment_id
      ) THEN
        RAISE EXCEPTION 'Invalid question_set_id % for assessment_id % in organization %',
          NEW.question_set_id, NEW.assessment_id, NEW.organization_id;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  await dbClient.query(`
    DROP TRIGGER IF EXISTS trg_validate_student_assessment_lock_override_set
      ON student_assessment_lock_overrides;
  `);

  await dbClient.query(`
    CREATE TRIGGER trg_validate_student_assessment_lock_override_set
    BEFORE INSERT OR UPDATE OF question_set_id, assessment_id, organization_id
    ON student_assessment_lock_overrides
    FOR EACH ROW
    EXECUTE FUNCTION validate_student_assessment_lock_override_set();
  `);

  studentAssessmentLockSchemaReady = true;
}

async function ensureAssessmentQuestionSetRetakeSchema(dbClient) {
  if (assessmentQuestionSetRetakeSchemaReady) return;
  if (await alreadyThere(dbClient, { columns: [["assessment_question_sets", "retake_student_id"]] })) {
    assessmentQuestionSetRetakeSchemaReady = true;
    return;
  }
  await dbClient.query(`
    ALTER TABLE assessment_question_sets
      ADD COLUMN IF NOT EXISTS retake_student_id INTEGER REFERENCES students(student_id) ON DELETE SET NULL
  `);
  assessmentQuestionSetRetakeSchemaReady = true;
}

async function ensureStudentAssessmentAttemptIntegrity(dbClient) {
  if (studentAssessmentAttemptIntegrityReady) return;

  await dbClient.query(`
    WITH ranked_attempts AS (
      SELECT
        attempt_id,
        ROW_NUMBER() OVER (
          PARTITION BY organization_id, student_id, assessment_id, status
          ORDER BY started_at DESC NULLS LAST, updated_at DESC NULLS LAST, attempt_id DESC
        ) AS row_rank
      FROM student_assessment_attempts
      WHERE LOWER(COALESCE(status, '')) = 'in_progress'
    )
    DELETE FROM student_assessment_attempts saa
    USING ranked_attempts ra
    WHERE saa.attempt_id = ra.attempt_id
      AND ra.row_rank > 1
  `);

  await dbClient.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_student_attempts_one_in_progress
      ON student_assessment_attempts (organization_id, student_id, assessment_id)
      WHERE LOWER(COALESCE(status, '')) = 'in_progress'
  `);

  studentAssessmentAttemptIntegrityReady = true;
}

let scoreRemarkGradeSchemaReady = false;

async function ensureScoreRemarkGradeSchema(dbClient) {
  if (scoreRemarkGradeSchemaReady) return;
  await dbClient.query(
    "ALTER TABLE score_remarks ADD COLUMN IF NOT EXISTS grade_label TEXT"
  );
  scoreRemarkGradeSchemaReady = true;
}

function getDefaultGradeLabel(percentage) {
  const value = Number(percentage);
  if (!Number.isFinite(value)) return "-";
  if (value >= 90) return "A";
  if (value >= 80) return "B";
  if (value >= 70) return "C";
  if (value >= 60) return "D";
  return "F";
}

async function getGradeLabelFromScoreRemark(
  dbClient,
  organizationId,
  classId,
  termId,
  percentage
) {
  if (percentage === null || percentage === undefined || Number.isNaN(percentage)) {
    return "-";
  }

  await ensureScoreRemarkGradeSchema(dbClient);

  const remarkResult = await dbClient.query(
    `SELECT grade_label
     FROM score_remarks
     WHERE organization_id = $1
       AND class_id = $2
       AND term_id = $3
       AND NULLIF(TRIM(grade_label), '') IS NOT NULL
     ORDER BY
       CASE
         WHEN $4::numeric BETWEEN from_percentage AND to_percentage THEN 0
         WHEN $4::numeric < from_percentage THEN from_percentage - $4::numeric + 1000
         ELSE $4::numeric - to_percentage
       END ASC,
       from_percentage DESC
     LIMIT 1`,
    [organizationId, classId, termId, percentage]
  );

  const configuredLabel = String(remarkResult.rows[0]?.grade_label || "").trim();
  return configuredLabel || getDefaultGradeLabel(percentage);
}

// The class's grade bands for a term, read once: gradeFor(percentage) gives the same label as
// getGradeLabelFromScoreRemark (the same band order as its SQL), without a query per subject.
async function loadGradeBands(dbClient, organizationId, classId, termId) {
  await ensureScoreRemarkGradeSchema(dbClient);
  const { rows } = await dbClient.query(
    `SELECT grade_label, from_percentage, to_percentage
       FROM score_remarks
      WHERE organization_id = $1
        AND class_id = $2
        AND term_id = $3
        AND NULLIF(TRIM(grade_label), '') IS NOT NULL`,
    [organizationId, classId, termId]
  );
  const num = (value) => (value === null || value === undefined ? null : Number(value));
  const bands = rows.map((row) => ({ label: row.grade_label, from: num(row.from_percentage), to: num(row.to_percentage) }));
  // ORDER BY <distance> ASC (NULLS LAST), from_percentage DESC (NULLS FIRST), as in the SQL.
  const distance = (band, p) => {
    if (band.from !== null && band.to !== null && p >= band.from && p <= band.to) return 0;
    if (band.from !== null && p < band.from) return band.from - p + 1000;
    return band.to !== null ? p - band.to : null;
  };
  const before = (a, da, b, db) => {
    if (da !== db) {
      if (da === null) return false;
      if (db === null) return true;
      return da < db;
    }
    if (a.from === b.from) return false;
    if (a.from === null) return true;
    if (b.from === null) return false;
    return a.from > b.from;
  };
  return (percentage) => {
    if (percentage === null || percentage === undefined || Number.isNaN(percentage)) return "-";
    let best = null;
    let bestDistance = null;
    for (const band of bands) {
      const d = distance(band, percentage);
      if (best === null || before(band, d, best, bestDistance)) { best = band; bestDistance = d; }
    }
    const configuredLabel = String((best && best.label) || "").trim();
    return configuredLabel || getDefaultGradeLabel(percentage);
  };
}

function normalizeAnswerValue(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function toAnswerSet(value) {
  const normalized = String(value || "")
    .split(",")
    .map((part) => normalizeAnswerValue(part))
    .filter(Boolean)
    .sort();
  return normalized;
}

// Choice answers may be saved as letters ("B" or "A,C") while students pick the
// option itself, so a letter key is turned into its option before comparing.
function resolveChoiceAnswerKey(question) {
  const answerKey = String(question.answer_key || "");
  let options = question.options_json;
  if (typeof options === "string") {
    try { options = JSON.parse(options); } catch (error) { options = null; }
  }
  if (!Array.isArray(options) || !options.length) return answerKey;
  const parts = answerKey.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.length || !parts.every((part) => /^[A-Za-z]$/.test(part))) return answerKey;
  // A real one-letter option ("A" as an answer choice) is left as it is.
  if (parts.every((part) => options.some((option) => String(option).trim() === part))) return answerKey;
  const mapped = parts.map((part) => options[part.toUpperCase().charCodeAt(0) - 65]);
  if (mapped.some((value) => value === undefined)) return answerKey;
  return mapped.map((value) => String(value)).join(",");
}

function evaluateResponse(question, rawResponse) {
  const questionType = String(question.question_type || "short_text").toLowerCase();
  const marks = Number(question.marks || 0);

  // "Label the picture": a share of the marks for each spot answered right.
  if (questionType === "image_label") {
    const marked = questionMedia.markLabels(question, rawResponse);
    return { isCorrect: marked.isCorrect, awardedMarks: marked.awardedMarks, normalizedResponse: marked.values };
  }

  if (["essay", "matching"].includes(questionType)) {
    return { isCorrect: null, awardedMarks: 0, normalizedResponse: rawResponse };
  }

  const answerKey = ["multiple_choice", "single_choice", "true_false"].includes(questionType)
    ? resolveChoiceAnswerKey(question)
    : String(question.answer_key || "");
  const responseText = Array.isArray(rawResponse) ? rawResponse.join(",") : String(rawResponse || "");

  if (questionType === "multiple_choice") {
    // The question builder saves several right answers as a JSON list (["2","3"]); older keys are "2,3".
    let keyList = null;
    if (/^\s*\[[\s\S]*\]\s*$/.test(answerKey)) {
      try { const parsed = JSON.parse(answerKey); if (Array.isArray(parsed)) keyList = parsed; } catch (_) { keyList = null; }
    }
    const expected = keyList
      ? keyList.map((part) => normalizeAnswerValue(part)).filter(Boolean).sort()
      : toAnswerSet(answerKey);
    const received = Array.isArray(rawResponse)
      ? rawResponse.map((part) => normalizeAnswerValue(part)).filter(Boolean).sort()
      : toAnswerSet(responseText);
    const correct = expected.length > 0 && expected.join("|") === received.join("|");
    return {
      isCorrect: correct,
      awardedMarks: correct ? marks : 0,
      normalizedResponse: received.join(","),
    };
  }

  const correct = normalizeAnswerValue(answerKey) === normalizeAnswerValue(responseText);
  return {
    isCorrect: correct,
    awardedMarks: correct ? marks : 0,
    normalizedResponse: normalizeAnswerValue(responseText),
  };
}

// What the student's class shares with its students (Class settings): { attendance, lunch,
// reportCards, gpa, transport }, each true unless the class turned it off (and everywhere
// class_settings is off). Nothing hidden is read for the student.
async function studentSees(db, organizationId, studentId) {
  const classSettings = require("../utils/classSettings");
  const id = Number(studentId);
  const see = await classSettings.studentsSeeFor(db, organizationId, [id]);
  return see.get(id) || classSettings.withDefaults(null).students;
}

async function resolveStudentContext(db, organizationId, studentId) {
  const studentResult = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.email, s.image_url,
            s.class_id, c.class_name
       FROM students s
       LEFT JOIN classes c ON c.class_id = s.class_id
      WHERE s.organization_id = $1 AND s.student_id = $2
      LIMIT 1`,
    [organizationId, studentId]
  );

  return studentResult.rows[0] || null;
}

async function resolveCurrentStudentTermContext(db, organizationId, studentId, preferredTermId = null) {
  const safePreferredTermId = Number.parseInt(preferredTermId, 10);

  const loadTermById = async (termId) => {
    if (!Number.isInteger(termId) || termId <= 0) return null;
    const result = await db.query(
      `SELECT t.term_id, t.term_name, t.current, t.school_year_id, sy.year_label,
              t.start_date, t.end_date
         FROM terms t
         JOIN school_years sy ON sy.id = t.school_year_id
        WHERE t.organization_id = $1 AND t.term_id = $2
        LIMIT 1`,
      [organizationId, termId]
    );
    return result.rows[0] || null;
  };

  const loadCurrentTerm = async () => {
    const result = await db.query(
      `SELECT t.term_id, t.term_name, t.current, t.school_year_id, sy.year_label,
              t.start_date, t.end_date
         FROM terms t
         JOIN school_years sy ON sy.id = t.school_year_id
        WHERE t.organization_id = $1 AND t.current = TRUE
        ORDER BY t.start_date DESC, t.term_id DESC
        LIMIT 1`,
      [organizationId]
    );
    return result.rows[0] || null;
  };

  let selectedTerm = await loadTermById(safePreferredTermId);
  if (!selectedTerm) {
    selectedTerm = await loadCurrentTerm();
  }

  if (!selectedTerm) {
    return { selectedTerm: null, enrolledClassId: null, enrolledClassName: null };
  }

  const enrollmentResult = await db.query(
    `SELECT c.class_id, c.class_name
       FROM enrollments e
       JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
       JOIN classes c ON c.class_id = es.class_id
      WHERE e.organization_id = $1
        AND e.term_id = $2
        AND es.student_id = $3
      ORDER BY e.created_at DESC
      LIMIT 1`,
    [organizationId, selectedTerm.term_id, studentId]
  );

  let enrolledClassId = enrollmentResult.rows[0]?.class_id || null;
  let enrolledClassName = enrollmentResult.rows[0]?.class_name || null;

  if (!enrolledClassId && Number.isInteger(safePreferredTermId) && selectedTerm.term_id === safePreferredTermId) {
    const currentTerm = await loadCurrentTerm();
    if (currentTerm && currentTerm.term_id !== selectedTerm.term_id) {
      const currentEnrollmentResult = await db.query(
        `SELECT c.class_id, c.class_name
           FROM enrollments e
           JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
           JOIN classes c ON c.class_id = es.class_id
          WHERE e.organization_id = $1
            AND e.term_id = $2
            AND es.student_id = $3
          ORDER BY e.created_at DESC
          LIMIT 1`,
        [organizationId, currentTerm.term_id, studentId]
      );

      if (currentEnrollmentResult.rows[0]?.class_id) {
        selectedTerm = currentTerm;
        enrolledClassId = currentEnrollmentResult.rows[0].class_id;
        enrolledClassName = currentEnrollmentResult.rows[0].class_name;
      }
    }
  }

  return {
    selectedTerm,
    enrolledClassId,
    enrolledClassName,
  };
}

async function getStudentPortalTermOptions(db, organizationId, studentId) {
  const termResult = await db.query(
    `SELECT t.term_id,
            t.term_name,
            t.current,
            t.school_year_id,
            sy.year_label,
            t.start_date,
            t.end_date,
            EXISTS (
              SELECT 1
                FROM enrollments e
                JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
               WHERE e.organization_id = t.organization_id
                 AND e.term_id = t.term_id
                 AND es.student_id = $2
            ) AS student_enrolled
       FROM terms t
       JOIN school_years sy ON sy.id = t.school_year_id
      WHERE t.organization_id = $1
      ORDER BY t.start_date DESC, t.term_id DESC`,
    [organizationId, studentId]
  );

  return termResult.rows || [];
}

function buildScheduleTableModel(classSchedule) {
  const groupedByDay = Array.isArray(classSchedule?.groupedByDay) ? classSchedule.groupedByDay : [];
  const periodMap = new Map();

  groupedByDay.forEach((day) => {
    (Array.isArray(day.items) ? day.items : []).forEach((item) => {
      const periodKey = `${item.startTime || ""}-${item.endTime || ""}`;
      if (!periodMap.has(periodKey)) {
        periodMap.set(periodKey, {
          key: periodKey,
          startTime: item.startTime || "",
          endTime: item.endTime || "",
        });
      }
    });
  });

  const periods = Array.from(periodMap.values()).sort((a, b) => {
    return String(a.startTime || "").localeCompare(String(b.startTime || ""));
  });

  const rows = groupedByDay.map((day) => {
    const byPeriod = new Map();
    (Array.isArray(day.items) ? day.items : []).forEach((item) => {
      const key = `${item.startTime || ""}-${item.endTime || ""}`;
      byPeriod.set(key, item.customLabel || item.subjectName || "-");
    });

    return {
      dayLabel: day.dayLabel,
      cells: periods.map((period) => byPeriod.get(period.key) || "-"),
    };
  });

  return { periods, rows };
}

function buildAssessmentHeaderKey(assessment) {
  const title = String(assessment?.title || assessment?.assessment_title || "")
    .trim()
    .toLowerCase();
  const weight = Number(assessment?.weight || 0);
  const category = String(assessment?.category || "Assessment")
    .trim()
    .toLowerCase();
  const maxScore = Number(assessment?.max_score || 0);
  return `${title}|${weight}|${category}|${maxScore}`;
}

async function getOpenAssessments(db, organizationId, studentId, classId, termId) {
  if (!classId || !termId) return [];

  await ensureAssessmentModeSchema(db);
  await ensureStudentAssessmentLockSchema(db);
  await ensureAssessmentQuestionSetRetakeSchema(db);

  const assessmentsResult = await db.query(
      `SELECT a.assessment_id, a.title, a.max_score, a.category,
        COALESCE(a.open_book, FALSE) AS open_book,
        COALESCE(salo.is_locked, FALSE) AS is_locked,
        a.time_limit_minutes,
      GREATEST(COALESCE(a.max_attempts, 1), 1) AS max_attempts,
        a.edit_window_end,
        ${assessmentSimple.ready() ? "a.late_until," : ""}
        s.subject_name,
        COALESCE(sa.submitted_count, 0)::int AS submitted_attempts,
            qs.question_set_id,
            qs.question_count,
            qs.question_marks,
            qs.updated_at AS latest_question_update
       FROM assessments a
       JOIN subjects s
         ON s.subject_id = a.subject_id
        AND s.organization_id = a.organization_id
       JOIN LATERAL (
         SELECT
           qs.question_set_id,
           qs.updated_at,
           COALESCE(SUM(q.marks), 0)::numeric AS question_marks,
           COUNT(q.question_id)::int AS question_count
         FROM assessment_question_sets qs
         LEFT JOIN assessment_questions q
           ON q.question_set_id = qs.question_set_id
         WHERE qs.organization_id = a.organization_id
           AND qs.assessment_id = a.assessment_id
           AND LOWER(COALESCE(qs.review_status, 'pending')) = 'approved' AND COALESCE(qs.is_active, TRUE)
             AND (qs.retake_student_id IS NULL OR qs.retake_student_id = $4)
         GROUP BY qs.question_set_id, qs.updated_at, qs.retake_student_id
           ORDER BY
             CASE WHEN qs.retake_student_id = $4 THEN 0 ELSE 1 END,
             qs.updated_at DESC,
             qs.question_set_id DESC
         LIMIT 1
       ) qs ON TRUE
       LEFT JOIN student_assessment_lock_overrides salo
         ON salo.organization_id = a.organization_id
        AND salo.student_id = $4
        AND salo.assessment_id = a.assessment_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS submitted_count
         FROM student_assessment_attempts saa
         WHERE saa.organization_id = a.organization_id
           AND saa.student_id = $4
           AND saa.assessment_id = a.assessment_id
           AND saa.status = 'submitted'
       ) sa ON TRUE
      WHERE a.organization_id = $1
        AND a.class_id = $2
        AND a.term_id = $3
        AND COALESCE(a.is_active, TRUE) = TRUE
        AND (a.edit_window_start IS NULL OR a.edit_window_start <= NOW())
        AND ${assessmentSimple.stillOpenSql("a.")}
        AND ${require("../utils/studentSubjects").takesSql("$4::int", "a.subject_id", "$3")}
        AND COALESCE(salo.is_locked, FALSE) = FALSE
        AND (
          COALESCE(sa.submitted_count, 0) < GREATEST(COALESCE(a.max_attempts, 1), 1)
          OR (salo.id IS NOT NULL AND COALESCE(salo.is_locked, FALSE) = FALSE)
        )
      GROUP BY a.assessment_id, a.title, a.max_score, a.category, a.open_book, salo.is_locked, a.time_limit_minutes, a.max_attempts, a.edit_window_end, s.subject_name, sa.submitted_count, qs.question_count, qs.question_marks, qs.updated_at, qs.question_set_id
      ORDER BY s.subject_name ASC, a.title ASC`,
    [organizationId, classId, termId, studentId]
  );

  return assessmentsResult.rows;
}

async function getCompletedAssessments(db, organizationId, studentId, classId, termId) {
  if (!classId || !termId) return [];

  await ensureAssessmentModeSchema(db);
  await ensureStudentAssessmentLockSchema(db);
  await ensureAssessmentQuestionSetRetakeSchema(db);

  const completedResult = await db.query(
    `WITH latest_submitted AS (
       SELECT DISTINCT ON (saa.assessment_id)
              saa.attempt_id,
              saa.assessment_id,
              saa.organization_id,
              saa.student_id,
              saa.question_set_id,
              saa.score,
              saa.max_score,
              saa.submitted_at
         FROM student_assessment_attempts saa
        WHERE saa.organization_id = $1
          AND saa.student_id = $2
          AND saa.status = 'submitted'
        ORDER BY saa.assessment_id ASC,
                 saa.submitted_at DESC NULLS LAST,
                 saa.updated_at DESC NULLS LAST,
                 saa.attempt_id DESC
     )
         SELECT a.assessment_id, a.title, a.max_score, a.category,
           COALESCE(a.open_book, FALSE) AS open_book,
           a.time_limit_minutes,
           GREATEST(COALESCE(a.max_attempts, 1), 1) AS max_attempts,
           s.subject_name,
            ls.score, ls.max_score AS attempt_max_score, ls.submitted_at,
            COALESCE(a.entry_mode, 'score') AS entry_mode,
            MAX(ar.choice_label) AS choice_result,
            COUNT(q.question_id)::int AS question_count
       FROM latest_submitted ls
       JOIN assessments a
         ON a.assessment_id = ls.assessment_id
        AND a.organization_id = ls.organization_id
       JOIN subjects s
         ON s.subject_id = a.subject_id
        AND s.organization_id = a.organization_id
       LEFT JOIN student_assessment_lock_overrides salo
         ON salo.organization_id = ls.organization_id
        AND salo.student_id = ls.student_id
        AND salo.assessment_id = ls.assessment_id
       LEFT JOIN assessment_questions q ON q.question_set_id = ls.question_set_id
       -- A choice assessment (Yes / No ...) shows its posted choice.
       LEFT JOIN assessment_results ar ON ar.assessment_id = a.assessment_id AND ar.student_id = ls.student_id
      WHERE a.class_id = $3
        AND a.term_id = $4
        AND COALESCE(salo.is_locked, TRUE) = TRUE
      GROUP BY a.assessment_id, a.title, a.max_score, a.category, a.open_book, a.time_limit_minutes, a.max_attempts, s.subject_name,
               ls.score, ls.max_score, ls.submitted_at, a.entry_mode
      ORDER BY ls.submitted_at DESC NULLS LAST, a.title ASC`,
    [organizationId, studentId, classId, termId]
  );

  return completedResult.rows;
}

// The Testing Room (assessments flow): tests locked for this student that they haven't
// submitted (left a secure test), when each unfinished attempt was started (Resume), and
// which finished tests have a posted grade (the rest still wait for the teacher).
async function getTestingRoomExtras(db, organizationId, studentId, classId, termId, { flow = true } = {}) {
  if (!classId || !termId) return { closed: [], locked: [], startedAt: {}, posted: {} };
  const [locked, started, posted, closed] = await Promise.all([
    db.query(
      `SELECT a.assessment_id, a.title, a.category, s.subject_name
         FROM student_assessment_lock_overrides salo
         JOIN assessments a ON a.assessment_id = salo.assessment_id AND a.organization_id = salo.organization_id
         JOIN subjects s ON s.subject_id = a.subject_id AND s.organization_id = a.organization_id
        WHERE salo.organization_id = $1 AND salo.student_id = $2 AND salo.is_locked = TRUE
          AND a.class_id = $3 AND a.term_id = $4 AND COALESCE(a.is_active, TRUE) = TRUE
          AND ${assessmentSimple.stillOpenSql("a.")}
          AND NOT EXISTS (
            SELECT 1 FROM student_assessment_attempts saa
             WHERE saa.organization_id = $1 AND saa.student_id = $2
               AND saa.assessment_id = a.assessment_id AND saa.status = 'submitted'
          )
        ORDER BY s.subject_name, a.title`,
      [organizationId, studentId, classId, termId]
    ),
    db.query(
      `SELECT assessment_id, MAX(started_at) AS started_at
         FROM student_assessment_attempts
        WHERE organization_id = $1 AND student_id = $2 AND class_id = $3 AND term_id = $4
          AND status = 'in_progress' AND started_at IS NOT NULL
        GROUP BY assessment_id`,
      [organizationId, studentId, classId, termId]
    ),
    db.query(
      `SELECT assessment_id FROM assessment_results
        WHERE organization_id = $1 AND student_id = $2 AND class_id = $3 AND term_id = $4
          ${flow ? "AND pending_since IS NULL" : ""} AND (score IS NOT NULL OR choice_label IS NOT NULL)`,
      [organizationId, studentId, classId, termId]
    ),
    // Tests whose time is over and this student didn't hand in: shown as Closed, not removed.
    db.query(
      `SELECT a.assessment_id, a.title, a.category, s.subject_name,
              ${assessmentSimple.ready() ? "GREATEST(a.edit_window_end, COALESCE(a.late_until, a.edit_window_end))" : "a.edit_window_end"} AS closed_at
         FROM assessments a
         JOIN subjects s ON s.subject_id = a.subject_id AND s.organization_id = a.organization_id
        WHERE a.organization_id = $1 AND a.class_id = $3 AND a.term_id = $4 AND COALESCE(a.is_active, TRUE) = TRUE
          AND a.edit_window_end IS NOT NULL AND NOT ${assessmentSimple.stillOpenSql("a.")}
          AND EXISTS (SELECT 1 FROM assessment_question_sets qs
                       WHERE qs.assessment_id = a.assessment_id AND qs.organization_id = a.organization_id
                         AND LOWER(COALESCE(qs.review_status, 'pending')) = 'approved' AND COALESCE(qs.is_active, TRUE))
          AND NOT EXISTS (SELECT 1 FROM student_assessment_attempts saa
                           WHERE saa.organization_id = $1 AND saa.student_id = $2
                             AND saa.assessment_id = a.assessment_id AND saa.status = 'submitted')
        ORDER BY 5 DESC NULLS LAST
        LIMIT 10`,
      [organizationId, studentId, classId, termId]
    ).catch(() => ({ rows: [] })),
  ]);
  return {
    closed: closed.rows,
    locked: locked.rows,
    startedAt: Object.fromEntries(started.rows.map((row) => [row.assessment_id, row.started_at])),
    posted: Object.fromEntries(posted.rows.map((row) => [row.assessment_id, true])),
  };
}

// A timed test still takes answers this long after time runs out (the last save on the
// way, a slow connection). Later than that, only what was saved in time counts.
const TIME_LIMIT_GRACE_MS = 2 * 60 * 1000;
const pastTimeLimit = (startedAt, minutes, graceMs = 0) => {
  const limit = Number(minutes || 0);
  if (!startedAt || !Number.isFinite(limit) || limit <= 0) return false;
  return Date.now() > new Date(startedAt).getTime() + limit * 60 * 1000 + graceMs;
};

// How an open-book resource shows beside the questions: a PDF in a frame, a picture as
// itself, anything else as a link that opens it in a new tab.
function resourceKind(name) {
  const ext = String(name || "").toLowerCase().split(".").pop();
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  return "file";
}

module.exports = {
  dashboardGet: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const testingRoomEnabled = canUseStudentTestingRoom(req);

    try {
      await ensureStudentPortalSchema(db);
      await ensureAssessmentModeSchema(db);
      await ensureStudentAssessmentLockSchema(db);
      await ensureStudentAssessmentAttemptIntegrity(db);

      const student = await resolveStudentContext(db, organizationId, studentId);
      if (!student) {
        req.flash("error", "Student profile not found.");
        return res.redirect("/account/student-login");
      }
      let sees = await studentSees(db, organizationId, studentId);
      const transportationSnapshot = sees.transport
        ? await getStudentTransportationSnapshot(db, organizationId, Number(studentId), { imageUrl: res.locals.publicImageUrl }).catch(() => null)
        : null;

      const availableTerms = await getStudentPortalTermOptions(db, organizationId, studentId);

      const requestedTermId = req.query.termId || req.session.currentTermId || null;
      const { selectedTerm, enrolledClassId, enrolledClassName } = await resolveCurrentStudentTermContext(
        db,
        organizationId,
        studentId,
        requestedTermId
      );
      const scheduleWatermarkUrl = resolveScheduleWatermarkUrl(req);
      if (!selectedTerm) {
        req.flash("error", "No school term is currently available.");
        return res.render("student/dashboard", {
        studentActivities: [],
          title: "Student Portal",
          student,
          selectedTerm: null,
          availableTerms,
          enrolledClassName: null,
          mainTeacher: null,
          subjectTeachers: [],
          subjects: [],
          assessmentGrades: [],
          gradeAssessmentHeaders: [],
          attendanceSummary: { totalDays: 0, present: 0, absent: 0, late: 0, attendanceRate: 0 },
          sees,
          classSchedule: null,
          scheduleTable: { periods: [], rows: [] },
          scheduleWatermarkUrl,
          transportationSnapshot,
          openAssessmentsCount: 0,
          testingRoomEnabled,
          messages: req.flash(),
        });
      }

      req.session.currentTermId = selectedTerm.term_id;

      const effectiveClassId = enrolledClassId || student.class_id;
      // The class they are in for this term decides what they take: a class that doesn't take attendance or lunch
      // shows neither (Class settings, Take attendance / Take lunch; what was saved stays).
      if (effectiveClassId) {
        const termServices = await require("../utils/schoolServices").classServices(db, organizationId, Number(effectiveClassId));
        sees = { ...sees, attendance: sees.attendance && termServices.attendance, lunch: sees.lunch && termServices.lunch };
      }
      // With the assessments flow, the student sees only approved grades.
      const gradeFlow = assessmentApproval.flowOn(organizationId);
      // Overall lunch, beside attendance: days with lunch out of days taken.
      const lunchOn = Boolean(sees.lunch);
      const [mainTeacherResult, subjectTeachersResult, subjectsResult, gradeAssessmentHeadersResult, assessmentGradesResult, assessmentPositionsResult, attendanceResult, classSchedule, openAssessments, lunchTotals, classTakesLunch] = await Promise.all([
        effectiveClassId
          ? db.query(
              `SELECT u.first_name, u.last_name, u.email
                 FROM user_classes uc
                 JOIN users u ON u.user_id = uc.user_id
                WHERE uc.class_id = $1 AND uc.main = TRUE
                LIMIT 1`,
              [effectiveClassId]
            )
          : { rows: [] },
        effectiveClassId
          ? db.query(
              `SELECT u.user_id,
                      u.first_name,
                      u.last_name,
                      u.email,
                      ARRAY_AGG(DISTINCT subj.subject_name ORDER BY subj.subject_name) AS subject_names
                 FROM subjects subj
                 JOIN user_subjects us ON us.subject_id = subj.subject_id
                 JOIN user_classes uc ON uc.user_id = us.user_id AND uc.class_id = $3
                 JOIN users u ON u.user_id = us.user_id AND u.organization_id = subj.organization_id
                WHERE subj.organization_id = $1 AND subj.class_id = $3
                  AND ${require("../utils/studentSubjects").takesSql("$2::int", "subj.subject_id", require("../utils/studentSubjects").currentTermSql("$1"))}
                  AND LOWER(COALESCE(u.account_type::text, '')) = 'teacher'
                GROUP BY u.user_id, u.first_name, u.last_name, u.email
                ORDER BY u.last_name ASC, u.first_name ASC, u.user_id ASC`,
              [organizationId, studentId, effectiveClassId]
            )
          : { rows: [] },
        db.query(
          `SELECT subj.subject_id, subj.subject_name,
                  COALESCE(SUM(${assessmentApproval.visibleScore("ar", gradeFlow)}), 0) AS total_score,
                  COALESCE(SUM(a.max_score), 0) AS total_max_score,
                  CASE WHEN BOOL_OR(${assessmentApproval.waitingSql("ar", gradeFlow)}) THEN NULL ELSE MAX(ar.total_percentage) END AS total_percentage,
                  CASE WHEN BOOL_OR(${assessmentApproval.waitingSql("ar", gradeFlow)}) THEN NULL ELSE MAX(ar.grade) END AS grade
             FROM subjects subj
             LEFT JOIN assessments a
               ON a.subject_id = subj.subject_id
              AND a.organization_id = subj.organization_id
              AND a.term_id = $3
             LEFT JOIN assessment_results ar
               ON ar.assessment_id = a.assessment_id
              AND ar.student_id = $2
            WHERE subj.organization_id = $1
              AND subj.class_id = $4
              AND ${require("../utils/studentSubjects").takesSql("$2::int", "subj.subject_id", "$3")}
            GROUP BY subj.subject_id, subj.subject_name
            ORDER BY subj.subject_name ASC`,
          [organizationId, studentId, selectedTerm.term_id, effectiveClassId]
        ),
        effectiveClassId
          ? db.query(
              `SELECT DISTINCT ON (a.assessment_id)
                      a.assessment_id,
                      a.title,
                      a.weight,
                      a.category,
                      a.max_score
                 FROM assessments a
                 JOIN terms t ON t.term_id = a.term_id AND t.organization_id = a.organization_id
                WHERE a.organization_id = $1
                  AND a.class_id = $2
                  AND a.term_id = $3
                  AND t.school_year_id = $4
                ORDER BY a.assessment_id`,
              [organizationId, effectiveClassId, selectedTerm.term_id, selectedTerm.school_year_id]
            )
          : { rows: [] },
        effectiveClassId
          ? db.query(
              `SELECT subj.subject_id,
                      subj.subject_name,
                      a.assessment_id,
                      a.title AS assessment_title,
                      a.weight,
                      a.category,
                      a.max_score,
                      COALESCE(a.scale_base, 100) AS scale_base,
                      ${assessmentApproval.visibleScore("ar", gradeFlow)} AS score,
                      ${assessmentApproval.visibleChoice("ar", gradeFlow)} AS choice_label,
                      -- Past its deadline a blank counts as 0 (utils/subjectScore.js), but not a score that is only waiting for approval.
                      (${require("../utils/assessmentSimple").closedSql("a.")} AND NOT ${assessmentApproval.waitingSql("ar", gradeFlow)}) AS closed,
                      ${require("../utils/assessmentEntry").bandedSql("a")}
                 FROM subjects subj
                 LEFT JOIN assessments a
                   ON a.subject_id = subj.subject_id
                  AND a.organization_id = subj.organization_id
                  AND a.term_id = $3
                  AND a.class_id = $4
                 LEFT JOIN terms t
                   ON t.term_id = a.term_id
                  AND t.organization_id = a.organization_id
                 LEFT JOIN assessment_results ar
                   ON ar.assessment_id = a.assessment_id
                  AND ar.organization_id = subj.organization_id
                  AND ar.student_id = $2
                  AND ar.term_id = $3
                  AND ar.class_id = $4
                WHERE subj.organization_id = $1
                  AND subj.class_id = $4
                  AND ${require("../utils/studentSubjects").takesSql("$2::int", "subj.subject_id", "$3")}
                  AND (a.assessment_id IS NULL OR t.school_year_id = $5)
                ORDER BY subj.subject_name ASC, a.assessment_id ASC`,
              [organizationId, studentId, selectedTerm.term_id, effectiveClassId, selectedTerm.school_year_id]
            )
          : { rows: [] },
        effectiveClassId
          ? db.query(
              `SELECT subject_id, position
                 FROM student_term_positions
                WHERE student_id = $1
                  AND organization_id = $2
                  AND class_id = $3
                  AND term_id = $4`,
              [studentId, organizationId, effectiveClassId, selectedTerm.term_id]
            )
          : { rows: [] },
        !sees.attendance ? { rows: [] } : effectiveClassId
          ? db.query(
              `SELECT ar.date::text AS date, ar.status
                 FROM attendance_records ar
                 JOIN terms t
                   ON t.term_id = ar.term_id
                  AND t.organization_id = ar.organization_id
                WHERE ar.organization_id = $1
                  AND ar.student_id = $2
                  AND ar.term_id = $3
                  AND t.school_year_id = $4
                  AND ar.class_id = $5`,
              [organizationId, studentId, selectedTerm.term_id, selectedTerm.school_year_id, effectiveClassId]
            )
          : db.query(
              `SELECT ar.date::text AS date, ar.status
                 FROM attendance_records ar
                 JOIN terms t
                   ON t.term_id = ar.term_id
                  AND t.organization_id = ar.organization_id
                WHERE ar.organization_id = $1
                  AND ar.student_id = $2
                  AND ar.term_id = $3
                  AND t.school_year_id = $4`,
              [organizationId, studentId, selectedTerm.term_id, selectedTerm.school_year_id]
            ),
        effectiveClassId
          ? getClassScheduleForTerm(db, {
              organizationId,
              classId: effectiveClassId,
              termId: selectedTerm.term_id,
            })
          : null,
        testingRoomEnabled
          ? getOpenAssessments(db, organizationId, studentId, effectiveClassId, selectedTerm.term_id)
          : Promise.resolve([]),
        lunchOn ? overallLunch.totalsFor(db, organizationId, selectedTerm.term_id, [studentId]) : new Map(),
        lunchOn && effectiveClassId
          ? require("../utils/classSettings").settingsFor(db, organizationId, effectiveClassId).then((s) => s.lunch !== false).catch(() => true)
          : lunchOn,
      ]);

      // Shown where the class takes lunch, or lunch was taken this term before it stopped.
      const lunchTotal = lunchTotals.get(Number(studentId)) || null;
      const lunchSummary = lunchOn && (lunchTotal || classTakesLunch)
        ? { days: lunchTotal ? lunchTotal.days : 0, taken: lunchTotal ? lunchTotal.taken : 0, label: overallLunch.label(lunchTotal) }
        : null;

      const attendanceRows = attendanceResult.rows || [];
      const attendanceByDate = new Map();
      attendanceRows.forEach((row) => {
        const dateKey = toDateKey(row.date);
        if (!dateKey) return;
        attendanceByDate.set(dateKey, String(row.status || "").toLowerCase());
      });

      const attendanceSummary = {
        totalDays: 0,
        present: 0,
        absent: 0,
        late: 0,
        attendanceRate: 0,
      };

      const termStartKey = toDateKey(selectedTerm.start_date);
      const termEndKey = toDateKey(selectedTerm.end_date);
      // Today in the student's own time zone (an evening in the US is already tomorrow in UTC).
      const todayKey = require("../utils/localDate").todayKeyFor(req);
      const effectiveEndKey = termEndKey && termEndKey < todayKey ? termEndKey : todayKey;

      if (sees.attendance && termStartKey && effectiveEndKey && termStartKey <= effectiveEndKey) {
        await ensureAttendanceCalendarSchema(db);
        const attendanceCalendarProfile = await getAttendanceCalendarProfile(db, organizationId, selectedTerm.term_id);
        const attendanceCalendarDays = attendanceCalendarProfile
          ? await getAttendanceCalendarDays(
              db,
              attendanceCalendarProfile.calendar_id,
              new Date(`${termStartKey}T00:00:00.000Z`),
              new Date(`${effectiveEndKey}T23:59:59.999Z`)
            )
          : [];
        const attendanceCalendarDayMap = buildCalendarDayMap(attendanceCalendarDays);

        const cursor = new Date(`${termStartKey}T00:00:00.000Z`);
        const lastDate = new Date(`${effectiveEndKey}T00:00:00.000Z`);

        while (cursor <= lastDate) {
          const dateKey = cursor.toISOString().slice(0, 10);
          const isOfficialTermEnd = Boolean(termEndKey) && dateKey === termEndKey;
          const countable = isOfficialTermEnd
            ? true
            : isAttendanceCountableForDate(dateKey, attendanceCalendarProfile, attendanceCalendarDayMap);

          if (countable) {
            attendanceSummary.totalDays += 1;
            const normalizedStatus = attendanceByDate.get(dateKey);
            if (normalizedStatus === "present") attendanceSummary.present += 1;
            if (normalizedStatus === "late") attendanceSummary.late += 1;
          }

          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }

        attendanceSummary.absent = Math.max(
          attendanceSummary.totalDays - attendanceSummary.present - attendanceSummary.late,
          0
        );
      } else {
        attendanceSummary.totalDays = attendanceRows.length;
        attendanceSummary.present = attendanceRows.filter((item) => String(item.status || "").toLowerCase() === "present").length;
        attendanceSummary.absent = attendanceRows.filter((item) => String(item.status || "").toLowerCase() === "absent").length;
        attendanceSummary.late = attendanceRows.filter((item) => String(item.status || "").toLowerCase() === "late").length;
      }

      if (attendanceSummary.totalDays > 0) {
        attendanceSummary.attendanceRate = Number(((attendanceSummary.present / attendanceSummary.totalDays) * 100).toFixed(1));
      }

      const scheduleTable = buildScheduleTableModel(classSchedule);

      const positionBySubject = {};
      (assessmentPositionsResult.rows || []).forEach((row) => {
        positionBySubject[row.subject_id] = row.position;
      });

      const subjectGradeMap = new Map();
      const gradeAssessmentHeaderMap = new Map();
      (gradeAssessmentHeadersResult.rows || []).forEach((assessment) => {
        const headerKey = buildAssessmentHeaderKey(assessment);
        if (!headerKey || headerKey.startsWith("|")) return;
        if (gradeAssessmentHeaderMap.has(headerKey)) return;

        gradeAssessmentHeaderMap.set(headerKey, {
          assessment_key: headerKey,
          title: assessment.title || "Assessment",
          weight: Number(assessment.weight || 0),
          category: assessment.category || "Assessment",
          max_score: Number(assessment.max_score || 0),
        });
      });

      (assessmentGradesResult.rows || []).forEach((row) => {
        if (!subjectGradeMap.has(row.subject_id)) {
          subjectGradeMap.set(row.subject_id, {
            subject_id: row.subject_id,
            subject_name: row.subject_name,
            total_subject_score: null,
            total_max_score: 0,
            total_percentage: null,
            scaled_score: null,
            grade: "-",
            scale_base: Number(row.scale_base || 100),
            position: positionBySubject[row.subject_id] || "-",
            has_entered_score: false,
            assessment_scores: {},
            _assessments: new Map(),
            _scores: new Map(),
          });
        }

        const summary = subjectGradeMap.get(row.subject_id);
        // The subject's assessments and the scores this student may see: the one formula works on them below.
        if (row.assessment_id) {
          summary._assessments.set(Number(row.assessment_id), { assessment_id: Number(row.assessment_id), max_score: row.max_score, weight: row.weight, closed: row.closed === true });
          if (row.score !== null && row.score !== undefined && Number.isFinite(Number(row.score))) summary._scores.set(Number(row.assessment_id), Number(row.score));
        }
        if (Number.isFinite(Number(row.scale_base))) {
          summary.scale_base = Number(row.scale_base);
        }

        const headerKey = row.assessment_id ? buildAssessmentHeaderKey(row) : null;

        if (row.assessment_id && row.score !== null && row.score !== undefined) {
          if (!headerKey || !gradeAssessmentHeaderMap.has(headerKey)) {
            return;
          }
          const numericScore = Number(row.score);
          const numericMaxScore = Number(row.max_score);
          if (Number.isFinite(numericScore)) {
            summary.total_subject_score = (summary.total_subject_score || 0) + numericScore;
            summary.has_entered_score = true;
            summary.assessment_scores[headerKey] = numericScore;
          }
          // Recorded as a choice (Yes / No ...): show the choice.
          if (row.choice_label) summary.assessment_scores[headerKey] = row.banded ? require("../utils/assessmentEntry").resultText({ score: numericScore, max: numericMaxScore, choice: row.choice_label, banded: true }) : row.choice_label;
          if (Number.isFinite(numericMaxScore)) {
            summary.total_max_score += numericMaxScore;
          }
        } else if (row.assessment_id) {
          if (!headerKey || !gradeAssessmentHeaderMap.has(headerKey)) {
            return;
          }
          // A choice without points has no score, only the choice.
          summary.assessment_scores[headerKey] = row.choice_label || null;
        }
      });

      const gradeAssessmentHeaders = Array.from(gradeAssessmentHeaderMap.values()).sort((a, b) => {
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, {
          sensitivity: "base",
        });
      });

      const subjectSummaries = Array.from(subjectGradeMap.values());
      // One formula for a subject's score (utils/subjectScore.js), on the scores this student may see.
      const subjectScoreFormula = require("../utils/subjectScore");
      subjectSummaries.forEach((summary) => {
        const counted = subjectScoreFormula.compute({
          assessments: Array.from(summary._assessments.values()),
          scoreFor: (assessment) => (summary._scores.has(assessment.assessment_id) ? summary._scores.get(assessment.assessment_id) : null),
        });
        summary._counted = counted;
        summary.total_subject_score = counted.hasScores ? counted.rawEarned : null;
        summary.total_max_score = counted.rawMax;
        summary.has_entered_score = counted.hasScores;
        delete summary._assessments;
        delete summary._scores;
      });
      const needsGrades = subjectSummaries.some((summary) => summary.has_entered_score);
      const gradeFor = needsGrades ? await loadGradeBands(db, organizationId, effectiveClassId, selectedTerm.term_id) : null;
      const assessmentGrades = await Promise.all(
        subjectSummaries.map(async (summary) => {
          const counted = summary._counted;
          delete summary._counted;
          if (!counted || !counted.hasScores) {
            return summary;
          }

          const percentage = counted.percent;
          const scaledScore = (percentage / 100) * Number(summary.scale_base || 100);
          const grade = gradeFor(percentage);

          return {
            ...summary,
            total_percentage: percentage,
            scaled_score: scaledScore,
            grade,
          };
        })
      );

      // GPA (feature family_gpa), unless the class keeps it from its students (Class
      // settings): this term's, from the grades shown, and the cumulative over finished terms.
      const gpaInfo = sees.gpa && features.isOn("family_gpa", { organizationId })
        ? await require("../utils/gpa").familyGpa(db, organizationId, Number(studentId), {
            termGrades: assessmentGrades.filter((g) => g.grade && g.grade !== "-").map((g) => ({ subject_id: g.subject_id, grade: g.grade })),
          }).catch((error) => { console.error("[Student Portal] GPA:", error?.message || error); return null; })
        : null;
      const studentActivities = await listActivities(db, organizationId, { classIds: effectiveClassId ? [Number(effectiveClassId)] : [], studentIds: [Number(studentId)].filter(Boolean), from: require("../utils/localDate").todayKeyFor(req) });
      // Forms the school asks this student to fill in: a badge on the
      // Forms tile, and a tile for each form the school gave one of its own.
      const studentForms = await require("../utils/customForms").studentDashboard(db, organizationId, Number(studentId), { day: require("../utils/localDate").todayKeyFor(req) }).catch(() => ({ toDo: 0, tiles: [] }));
      // Discussions the student is invited to (feature class_discussions): a tile with the number of new posts, only when there is one.
      const classDiscussions = require("../utils/classDiscussions");
      const discussionsTile = classDiscussions.featureOn(organizationId)
        ? await classDiscussions.studentRow(db, organizationId, Number(studentId)).then((me) => (me ? classDiscussions.tileFor(db, me) : { show: false })).catch(() => ({ show: false }))
        : { show: false };
      // The subjects the school described get an info icon beside their name (feature subject_descriptions).
      const subjectDescriptionIds = await require("../utils/subjectDescriptions").idsWith(db, organizationId, (subjectsResult.rows || []).map((row) => row.subject_id).concat(assessmentGrades.map((row) => row.subject_id)));
      res.render("student/dashboard", {
        subjectDescriptionIds,
        discussionsTile,
        gpaInfo,
        // The class may keep the portfolio from its students (Class settings).
        portfolioShared: sees.portfolio !== false,
        formsToDo: studentForms.toDo,
        formTiles: studentForms.tiles,
        studentActivities,
        title: "Student Portal",
        student,
        selectedTerm,
        availableTerms,
        enrolledClassName,
        mainTeacher: mainTeacherResult.rows[0] || null,
        subjectTeachers: subjectTeachersResult.rows || [],
        // Teachers as cards, with what the class shares with students (feature teacher_cards).
        teacherCards: require("../utils/teacherCards").isOn(organizationId) && effectiveClassId
          ? (await require("../utils/teacherCards").forChild(db, organizationId, { id: Number(studentId), classId: Number(effectiveClassId) }, "students").catch(() => ({ teachers: [] }))).teachers
          : null,
        subjects: subjectsResult.rows || [],
        assessmentGrades,
        gradeAssessmentHeaders,
        attendanceSummary,
        lunchSummary,
        sees,
        classSchedule,
        scheduleTable,
        scheduleWatermarkUrl,
        transportationSnapshot,
        openAssessmentsCount: openAssessments.length,
        testingRoomEnabled,
        messages: req.flash(),
      });
    } catch (error) {
      console.error("[StudentDashboard]", error.message || error);
      req.flash("error", "Could not load student dashboard.");
      return res.redirect("/account/student-login");
    }
  },

  testingRoomGet: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const testingRoomEnabled = canUseStudentTestingRoom(req);

    if (!testingRoomEnabled) {
      req.flash("error", "Testing Room is not enabled for your organization.");
      return res.redirect("/student/dashboard");
    }

    try {
      // Table checks never keep a student out of the Testing Room: what it reads is already there.
      await Promise.all([
        ensureStudentPortalSchema(db), ensureAssessmentModeSchema(db), ensureStudentAssessmentLockSchema(db), ensureAssessmentQuestionSetRetakeSchema(db),
      ]).catch((error) => console.warn("[TestingRoom] table check:", error.message));

      const student = await resolveStudentContext(db, organizationId, studentId);
      if (!student) {
        req.flash("error", "Student profile not found.");
        return res.redirect("/account/student-login");
      }

      const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
      if (!selectedTerm) {
        req.flash("error", "No term found for testing room.");
        return res.redirect("/student/dashboard");
      }

      req.session.currentTermId = selectedTerm.term_id;
      const effectiveClassId = enrolledClassId || student.class_id;
      // The assessments flow: a finished test shows its grade once the teacher posts it and
      // chose to share it (and the questions with answers, when shared in full).
      const resultsFlow = assessmentApproval.flowOn(organizationId);
      const [openAssessments, completedAssessments, sharedResults, extras] = await Promise.all([
        getOpenAssessments(db, organizationId, studentId, effectiveClassId, selectedTerm.term_id),
        getCompletedAssessments(db, organizationId, studentId, effectiveClassId, selectedTerm.term_id),
        resultsFlow
          ? require("../utils/testResults").sharedResults(db, organizationId, Number(studentId), { classId: effectiveClassId, termId: selectedTerm.term_id }).catch(() => [])
          : [],
        getTestingRoomExtras(db, organizationId, studentId, effectiveClassId, selectedTerm.term_id, { flow: resultsFlow }),
      ]);

      res.render("student/testingRoom", {
        lockedAssessments: extras.locked,
        closedAssessments: extras.closed,
        startedAtByAssessment: extras.startedAt,
        postedByAssessment: extras.posted,
        title: "Testing Room",
        student,
        terms: [selectedTerm],
        selectedTerm,
        openAssessments,
        completedAssessments,
        resultsFlow,
        sharedResultByAssessment: Object.fromEntries(sharedResults.map((row) => [row.assessmentId, row])),
        messages: req.flash(),
      });
    } catch (error) {
      console.error("[TestingRoom]", error.message || error);
      req.flash("error", "Could not load testing room.");
      return res.redirect("/student/dashboard");
    }
  },

  // A finished test the teacher shared in full: questions, the student's answers, the right ones.
  testResultGet: async (req, res, db) => {
    const organizationId = Number(req.session.organizationId);
    try {
      const result = assessmentApproval.flowOn(organizationId)
        ? await require("../utils/testResults").review(db, organizationId, Number(req.session.studentId), Number.parseInt(req.params.attemptId, 10), res.locals.publicImageUrl)
        : null;
      if (!result) {
        req.flash("error", "That test isn't shared yet.");
        return res.redirect("/student/testing-room");
      }
      return res.render("student/testResult", { title: result.title, result });
    } catch (error) {
      console.error("[Test result]", error.message || error);
      req.flash("error", "That test couldn't be opened.");
      return res.redirect("/student/testing-room");
    }
  },

  takeAssessmentGet: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const assessmentId = Number(req.params.assessmentId);
    const requestedQuestionSetId = Number.parseInt(req.query.questionSetId, 10);
    const testingRoomEnabled = canUseStudentTestingRoom(req);

    if (!testingRoomEnabled) {
      req.flash("error", "Testing Room is not enabled for your organization.");
      return res.redirect("/student/dashboard");
    }

    if (!Number.isInteger(assessmentId) || assessmentId <= 0) {
      req.flash("error", "Invalid assessment.");
      return res.redirect("/student/testing-room");
    }

    try {
      await ensureStudentPortalSchema(db);
      await ensureStudentAssessmentLockSchema(db);
      await ensureAssessmentQuestionSetRetakeSchema(db);

      const student = await resolveStudentContext(db, organizationId, studentId);
      if (!student) {
        req.flash("error", "Student profile not found.");
        return res.redirect("/account/student-login");
      }

      const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
      const effectiveClassId = enrolledClassId || student.class_id;
      if (!selectedTerm || !effectiveClassId) {
        req.flash("error", "Your current class or term could not be resolved.");
        return res.redirect("/student/testing-room");
      }

      const assessmentResult = await db.query(
        `SELECT a.assessment_id, a.title, a.max_score, a.category, a.term_id, a.class_id, a.subject_id,
          COALESCE(a.open_book, FALSE) AS open_book,
          a.time_limit_minutes,
          GREATEST(COALESCE(a.max_attempts, 1), 1) AS max_attempts,
          a.edit_window_start,
          a.edit_window_end,
                s.subject_name
           FROM assessments a
           JOIN subjects s ON s.subject_id = a.subject_id AND s.organization_id = a.organization_id
          WHERE a.organization_id = $1
            AND a.assessment_id = $2
            AND a.class_id = $3
            AND a.term_id = $5
            AND COALESCE(a.is_active, TRUE) = TRUE
            AND (a.edit_window_start IS NULL OR a.edit_window_start <= NOW())
            AND ${assessmentSimple.stillOpenSql("a.")}
            AND ${require("../utils/studentSubjects").takesSql("$4::int", "a.subject_id", "$5")}
          LIMIT 1`,
        [organizationId, assessmentId, effectiveClassId, studentId, selectedTerm.term_id]
      );

      if (!assessmentResult.rows.length) {
        req.flash("error", "This assessment is not open for you.");
        return res.redirect("/student/testing-room");
      }

      const assessment = assessmentResult.rows[0];

      const lockOverrideResult = await db.query(
        `SELECT question_set_id, is_locked
           FROM student_assessment_lock_overrides
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
          LIMIT 1`,
        [organizationId, studentId, assessmentId]
      );

      const explicitUnlock = lockOverrideResult.rows.length && !Boolean(lockOverrideResult.rows[0].is_locked);
      const maxAttempts = Number(assessment.max_attempts || 1);

      const submittedAttemptResult = await db.query(
        `SELECT COUNT(*)::int AS submitted_count
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'submitted'`,
        [organizationId, studentId, assessmentId]
      );
      const submittedAttemptCount = Number(submittedAttemptResult.rows[0]?.submitted_count || 0);
      if (!explicitUnlock && submittedAttemptCount >= maxAttempts) {
        req.flash("success", "Assessment attempt limit reached. This test is now locked unless your teacher unlocks it.");
        return res.redirect("/student/testing-room");
      }

      if (lockOverrideResult.rows.length && Boolean(lockOverrideResult.rows[0].is_locked)) {
        req.flash("error", "This assessment is currently locked for you.");
        return res.redirect("/student/testing-room");
      }

      const preferredQuestionSetId =
        Number.isInteger(requestedQuestionSetId) && requestedQuestionSetId > 0
          ? requestedQuestionSetId
          : (
        lockOverrideResult.rows.length && lockOverrideResult.rows[0].question_set_id
          ? Number(lockOverrideResult.rows[0].question_set_id)
          : null
          );

      let questionSetResult = await db.query(
        `SELECT question_set_id, set_title, set_description
           FROM assessment_question_sets
          WHERE organization_id = $1
            AND assessment_id = $2
            AND ($3::int IS NULL OR question_set_id = $3)
            AND (retake_student_id IS NULL OR retake_student_id = $4)
            AND LOWER(COALESCE(review_status, 'pending')) = 'approved' AND COALESCE(is_active, TRUE)
          ORDER BY
            CASE WHEN retake_student_id = $4 THEN 0 ELSE 1 END,
            updated_at DESC,
            question_set_id DESC
          LIMIT 1`,
        [
          organizationId,
          assessmentId,
          preferredQuestionSetId,
          studentId,
        ]
      );

      // Recover from stale override mapping (e.g. override points to a set that
      // belongs to another assessment or is no longer approved).
      if (!questionSetResult.rows.length && preferredQuestionSetId) {
        questionSetResult = await db.query(
          `SELECT question_set_id, set_title, set_description
             FROM assessment_question_sets
            WHERE organization_id = $1
              AND assessment_id = $2
              AND (retake_student_id IS NULL OR retake_student_id = $3)
              AND LOWER(COALESCE(review_status, 'pending')) = 'approved' AND COALESCE(is_active, TRUE)
            ORDER BY
              CASE WHEN retake_student_id = $3 THEN 0 ELSE 1 END,
              updated_at DESC,
              question_set_id DESC
            LIMIT 1`,
          [organizationId, assessmentId, studentId]
        );

        if (questionSetResult.rows.length) {
          try {
            await db.query(
              `UPDATE student_assessment_lock_overrides
                  SET question_set_id = $4,
                      updated_at = NOW()
                WHERE organization_id = $1
                  AND student_id = $2
                  AND assessment_id = $3`,
              [
                organizationId,
                studentId,
                assessmentId,
                Number(questionSetResult.rows[0].question_set_id),
              ]
            );
          } catch (_) {
            // Non-fatal: proceed with recovered question set even if self-heal update fails.
          }
        }
      }

      if (!questionSetResult.rows.length) {
        req.flash("error", "Questions for this assessment are not available yet.");
        return res.redirect("/student/testing-room");
      }

      const questionSet = questionSetResult.rows[0];

      const questionsResult = await db.query(
        `SELECT question_id, question_type, question_text, options_json, marks, position_index,
                ${assessmentApproval.columnsReady() ? "media_json" : "NULL::jsonb AS media_json"},
                ${(await questionHelp.whenChecked()) ? "help_json" : "NULL::jsonb AS help_json"},
                ${(await require("../utils/rubric").whenChecked()) ? "rubric_json" : "NULL::jsonb AS rubric_json"}
           FROM assessment_questions
          WHERE question_set_id = $1
          ORDER BY ${assessmentSimple.ready()
            ? "CASE WHEN (SELECT shuffle_questions FROM assessment_question_sets WHERE question_set_id = $1) THEN md5(question_id::text || $2::text) END ASC NULLS FIRST,"
            : ""} position_index ASC, question_id ASC`,
        assessmentSimple.ready() ? [questionSet.question_set_id, String(studentId)] : [questionSet.question_set_id]
      );

      if (!questionsResult.rows.length) {
        req.flash("error", "This assessment has no questions yet.");
        return res.redirect("/student/testing-room");
      }

      let attemptResult = await db.query(
        `SELECT attempt_id, question_set_id, started_at
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'in_progress'
          ORDER BY started_at DESC NULLS LAST, updated_at DESC NULLS LAST, attempt_id DESC
          LIMIT 1`,
        [organizationId, studentId, assessmentId]
      );

      let attemptId = attemptResult.rows[0]?.attempt_id || null;
      if (!attemptId) {
        try {
          const createdAttempt = await db.query(
            `INSERT INTO student_assessment_attempts (
               organization_id, student_id, assessment_id, question_set_id, term_id, class_id, status, started_at, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, 'in_progress', NULL, NOW(), NOW())
             RETURNING attempt_id`,
            [organizationId, studentId, assessmentId, questionSet.question_set_id, assessment.term_id, assessment.class_id]
          );
          attemptId = createdAttempt.rows[0].attempt_id;
        } catch (error) {
          if (error && error.code === '23505') {
            const existingAttemptResult = await db.query(
              `SELECT attempt_id, started_at
                 FROM student_assessment_attempts
                WHERE organization_id = $1
                  AND student_id = $2
                  AND assessment_id = $3
                  AND status = 'in_progress'
                ORDER BY started_at DESC NULLS LAST, updated_at DESC NULLS LAST, attempt_id DESC
                LIMIT 1`,
              [organizationId, studentId, assessmentId]
            );
            attemptId = existingAttemptResult.rows[0]?.attempt_id || null;
            attemptResult = existingAttemptResult;
          } else {
            throw error;
          }
        }

        if (!attemptId) {
          throw new Error('Could not create or recover assessment attempt.');
        }
      }

      const responsesResult = await db.query(
        `SELECT question_id, response_text, response_json
           FROM student_assessment_responses
          WHERE attempt_id = $1`,
        [attemptId]
      );

      const responsesByQuestionId = responsesResult.rows.reduce((acc, row) => {
        const key = String(row.question_id);
        if (row.response_json && Array.isArray(row.response_json.values)) {
          acc[key] = row.response_json.values;
        } else {
          acc[key] = row.response_text || "";
        }
        return acc;
      }, {});

      const examFlow = assessmentApproval.flowOn(organizationId);
      // Resources show beside an open-book test, and whenever the
      // teacher chose "Students see these with the test", with the teacher's recommendations.
      const setExtras = await require("../utils/parentResources").studentExtras(db, organizationId, Number(questionSet.question_set_id));
      const showResources = examFlow && (assessment.open_book || setExtras.students);
      const resources = showResources
        ? (await require("../utils/parentResources").filesForSets(db, organizationId, [Number(questionSet.question_set_id)], { audience: "students", classId: Number(assessment.class_id) }).catch(() => []))
          .map((file) => ({ ...file, name: file.lessonNote && !file.lessonNote.available ? `${file.name} (${file.lessonNote.soon ? "not available yet" : "no longer available"})` : file.name, kind: file.lessonNote ? "lessonnote" : (file.link ? "link" : resourceKind(file.name)) }))
        : [];
      res.render(examFlow ? "student/takeAssessmentNext" : "student/takeAssessment", {
        title: examFlow ? `${assessment.title} · ${assessment.subject_name}` : "Take Assessment",
        student,
        assessment,
        maxAttempts,
        submittedAttemptCount,
        remainingAttempts: Math.max(maxAttempts - submittedAttemptCount, 0),
        questionSet,
        // Keep simple formatting (bold, italics, line breaks) the teacher typed; strip everything else.
        questions: questionsResult.rows.map((q) => ({
          ...q,
          question_html: sanitizeHtml(String(q.question_text || ""), {
            allowedTags: ["b", "strong", "i", "em", "u", "br", "sub", "sup", "p"],
            allowedAttributes: {},
          }),
          // The picture (and its numbered spots, never their answers).
          media: questionMedia.forDisplay(q.media_json, res.locals.publicImageUrl),
          media_json: undefined,
          help: questionHelp.forDisplay(q.help_json),
          help_json: undefined,
          // How a written answer is marked: the criteria and their marks.
          rubric: require("../utils/rubric").clean(q.rubric_json),
          rubric_json: undefined,
        })),
        // An open-book test shows the resources the teacher attached.
        resources,
        resourcesShown: showResources && resources.length > 0,
        teacherNotes: setExtras.students ? setExtras.notes : "",
        attemptId,
        attemptStartedAt: attemptResult.rows[0]?.started_at || null,
        responsesByQuestionId,
        messages: req.flash(),
        hideGlobalFooter: true,
        hideGlobalChatbot: true,
        // The new exam screen has its own bar, and its panes fill the window exactly.
        hideGlobalHeader: examFlow,
        disableMainZoom: examFlow,
      });
    } catch (error) {
      console.error("[TakeAssessment]", error.message || error);
      req.flash("error", "Could not open assessment.");
      return res.redirect("/student/testing-room");
    }
  },

  // A resource the teacher attached, opened during an open-book test that is open to this
  // student (the assessments flow).
  testingRoomResourceGet: async (req, res, db) => {
    const organizationId = Number(req.session.organizationId);
    const studentId = Number(req.session.studentId);
    const assessmentId = Number.parseInt(req.params.assessmentId, 10);
    const fileId = Number.parseInt(req.params.fileId, 10);
    const back = () => res.redirect(Number.isInteger(assessmentId) ? `/student/testing-room/${assessmentId}` : "/student/testing-room");
    try {
      if (!assessmentApproval.flowOn(organizationId) || !Number.isInteger(assessmentId) || !Number.isInteger(fileId)) return back();
      const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
      const open = await getOpenAssessments(db, organizationId, studentId, enrolledClassId, selectedTerm && selectedTerm.term_id);
      const test = open.find((row) => Number(row.assessment_id) === assessmentId);
      const extras = test ? await require("../utils/parentResources").studentExtras(db, organizationId, Number(test.question_set_id)) : { students: false };
      if (!test || !(test.open_book || extras.students)) return back();
      const file = await require("../utils/parentResources").fileById(db, organizationId, fileId);
      if (!file || Number(file.question_set_id) !== Number(test.question_set_id)) return back();
      // Storage is private: a link that works for a few minutes (utils/storedFiles.js).
      const link = await require("../utils/storedFiles").signedUrl(file.file_url, { seconds: 300 });
      if (!link) return back();
      res.set("Cache-Control", "private, no-store");
      return res.redirect(link);
    } catch (error) {
      console.error("[Testing room] resource:", error.message);
      return back();
    }
  },

  // A lesson plan the teacher added as a resource of this test (feature lesson_notes), read only, and the files inside it. The test must be
  // one of this student's open tests showing its resources, and the class must share lesson plans with students.
  testingRoomLessonNoteGet: async (req, res, db) => {
    const organizationId = Number(req.session.organizationId);
    const studentId = Number(req.session.studentId);
    const assessmentId = Number.parseInt(req.params.assessmentId, 10);
    const resourceId = Number.parseInt(req.params.resourceId, 10);
    const back = `/student/testing-room/${Number.isInteger(assessmentId) ? assessmentId : ""}`;
    try {
      const found = await studentLessonNote(db, organizationId, studentId, assessmentId, resourceId);
      if (!found) {
        req.flash("error", "That lesson plan isn't available.");
        return res.redirect(back);
      }
      res.set("Cache-Control", "private, no-store");
      return res.render("student/lessonNote", {
        title: found.note.gone ? "Lesson plan" : found.note.title, note: found.note, back,
        fileBase: `/student/testing-room/${assessmentId}/lesson-note/${resourceId}/file`,
      });
    } catch (error) {
      console.error("[Testing room] lesson plan:", error.message);
      return res.redirect(back);
    }
  },

  testingRoomLessonNoteFileGet: async (req, res, db) => {
    const organizationId = Number(req.session.organizationId);
    const studentId = Number(req.session.studentId);
    const assessmentId = Number.parseInt(req.params.assessmentId, 10);
    const resourceId = Number.parseInt(req.params.resourceId, 10);
    try {
      const found = await studentLessonNote(db, organizationId, studentId, assessmentId, resourceId);
      const file = found && !found.note.gone
        ? await require("../utils/lessonNoteResources").familyNoteFile(db, { organizationId, resourceId, audience: "students", classId: found.classId, fileId: req.params.fileId })
        : null;
      if (!file) return res.status(404).send("That file isn't available.");
      return require("../utils/lessonNoteFiles").open(res, file);
    } catch (error) {
      console.error("[Testing room] lesson plan file:", error.message);
      return res.status(404).send("That file isn't available.");
    }
  },

  startAssessmentAttemptPost: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const assessmentId = Number(req.params.assessmentId);
    const attemptId = Number(req.body.attemptId);

    if (!Number.isInteger(assessmentId) || assessmentId <= 0 || !Number.isInteger(attemptId) || attemptId <= 0) {
      return res.status(400).json({ success: false, error: "Invalid assessment start request." });
    }

    // The schema checks and the student's term and class are read before a connection is held for the
    // transaction (they are kept per school for a few seconds, utils/stableReads.js).
    let termContext = null;
    try {
      await ensureStudentPortalSchema(db);
      await ensureAssessmentModeSchema(db);
      await ensureStudentAssessmentLockSchema(db);
      termContext = await resolveCurrentStudentTermContext(db, organizationId, studentId);
    } catch (_) {
      termContext = null;
    }
    const client = await db.connect();
    try {
      if (!termContext) await ensureStudentPortalSchema(client);
      if (!termContext) await ensureAssessmentModeSchema(client);
      if (!termContext) await ensureStudentAssessmentLockSchema(client);
      await client.query("BEGIN");

      const { selectedTerm, enrolledClassId } = termContext || await resolveCurrentStudentTermContext(client, organizationId, studentId);
      const effectiveClassId = enrolledClassId || null;
      if (!selectedTerm || !effectiveClassId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "Your current class or term could not be resolved." });
      }

      const attemptResult = await client.query(
        `SELECT attempt_id, started_at, status
           FROM student_assessment_attempts
          WHERE attempt_id = $1
            AND organization_id = $2
            AND student_id = $3
            AND assessment_id = $4
          FOR UPDATE`,
        [attemptId, organizationId, studentId, assessmentId]
      );

      if (!attemptResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, error: "Assessment attempt not found." });
      }

      const attempt = attemptResult.rows[0];
      if (String(attempt.status || "").toLowerCase() !== "in_progress") {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "This attempt can no longer be started." });
      }

      const assessmentResult = await client.query(
        `SELECT assessment_id,
                term_id,
                class_id,
                subject_id,
                time_limit_minutes,
                GREATEST(COALESCE(max_attempts, 1), 1) AS max_attempts
           FROM assessments
          WHERE assessment_id = $1
            AND organization_id = $2
            AND class_id = $3
            AND term_id = $4
            AND COALESCE(is_active, TRUE) = TRUE
            AND (edit_window_start IS NULL OR edit_window_start <= NOW())
            AND ${assessmentSimple.stillOpenSql("")}
            AND ${require("../utils/studentSubjects").takesSql("$5::int", "assessments.subject_id", "$4")}
          LIMIT 1`,
        [assessmentId, organizationId, effectiveClassId, selectedTerm.term_id, studentId]
      );

      if (!assessmentResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "This assessment is not currently available." });
      }

      const assessment = assessmentResult.rows[0];
      const maxAttempts = Number(assessment.max_attempts || 1);

      const lockOverrideResult = await client.query(
        `SELECT is_locked
           FROM student_assessment_lock_overrides
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
          LIMIT 1`,
        [organizationId, studentId, assessmentId]
      );

      const explicitUnlock = lockOverrideResult.rows.length && !Boolean(lockOverrideResult.rows[0].is_locked);

      if (lockOverrideResult.rows.length && Boolean(lockOverrideResult.rows[0].is_locked)) {
        await client.query("ROLLBACK");
        return res.status(403).json({ success: false, error: "This assessment is currently locked for you." });
      }

      const submittedCountResult = await client.query(
        `SELECT COUNT(*)::int AS submitted_count
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'submitted'`,
        [organizationId, studentId, assessmentId]
      );
      const submittedAttemptCount = Number(submittedCountResult.rows[0]?.submitted_count || 0);
      if (!explicitUnlock && submittedAttemptCount >= maxAttempts) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "You have reached the maximum number of attempts for this assessment." });
      }

      const existingStartedAt = attempt.started_at ? new Date(attempt.started_at) : null;
      const timeLimitMinutes = Number(assessment.time_limit_minutes || 0);
      if (existingStartedAt && Number.isFinite(timeLimitMinutes) && timeLimitMinutes > 0) {
        const expiresAtMs = existingStartedAt.getTime() + (timeLimitMinutes * 60 * 1000);
        if (Date.now() > expiresAtMs) {
          await client.query("ROLLBACK");
          return res.status(409).json({ success: false, error: "Assessment time has elapsed. Further submissions are not allowed." });
        }
      }

      const startedAtResult = await client.query(
        `UPDATE student_assessment_attempts
            SET started_at = COALESCE(started_at, NOW()),
                updated_at = NOW()
          WHERE attempt_id = $1
        RETURNING started_at`,
        [attemptId]
      );

      await client.query("COMMIT");
      return res.json({
        success: true,
        startedAt: startedAtResult.rows[0]?.started_at || new Date().toISOString(),
        timeLimitMinutes: Number.isFinite(timeLimitMinutes) && timeLimitMinutes > 0 ? Math.trunc(timeLimitMinutes) : 0,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ success: false, error: "Could not start assessment." });
    } finally {
      client.release();
    }
  },

  lockAssessmentAttemptPost: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const assessmentId = Number(req.params.assessmentId);
    const attemptId = Number(req.body.attemptId);

    if (!Number.isInteger(assessmentId) || assessmentId <= 0 || !Number.isInteger(attemptId) || attemptId <= 0) {
      return res.status(400).json({ success: false, error: "Invalid assessment lock request." });
    }

    // The schema checks and the student's term and class are read before a connection is held for the
    // transaction (they are kept per school for a few seconds, utils/stableReads.js).
    let termContext = null;
    try {
      await ensureStudentPortalSchema(db);
      await ensureAssessmentModeSchema(db);
      await ensureStudentAssessmentLockSchema(db);
      termContext = await resolveCurrentStudentTermContext(db, organizationId, studentId);
    } catch (_) {
      termContext = null;
    }
    const client = await db.connect();
    try {
      if (!termContext) await ensureStudentPortalSchema(client);
      if (!termContext) await ensureAssessmentModeSchema(client);
      if (!termContext) await ensureStudentAssessmentLockSchema(client);
      await client.query("BEGIN");

      const { selectedTerm, enrolledClassId } = termContext || await resolveCurrentStudentTermContext(client, organizationId, studentId);
      const effectiveClassId = enrolledClassId || null;
      if (!selectedTerm || !effectiveClassId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "Your current class or term could not be resolved." });
      }

      const assessmentResult = await client.query(
        `SELECT COALESCE(open_book, FALSE) AS open_book
           FROM assessments
          WHERE assessment_id = $1
            AND organization_id = $2
            AND class_id = $3
            AND term_id = $4
            AND ${require("../utils/studentSubjects").takesSql("$5::int", "assessments.subject_id", "$4")}
          LIMIT 1`,
        [assessmentId, organizationId, effectiveClassId, selectedTerm.term_id, studentId]
      );

      if (!assessmentResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, error: "Assessment not found." });
      }

      if (Boolean(assessmentResult.rows[0].open_book)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "Lock action is only available in secure mode." });
      }

      const attemptResult = await client.query(
        `SELECT attempt_id, question_set_id, status
           FROM student_assessment_attempts
          WHERE attempt_id = $1
            AND organization_id = $2
            AND student_id = $3
            AND assessment_id = $4
          FOR UPDATE`,
        [attemptId, organizationId, studentId, assessmentId]
      );

      if (!attemptResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, error: "Assessment attempt not found." });
      }

      const attempt = attemptResult.rows[0];
      if (String(attempt.status || "").toLowerCase() !== "in_progress") {
        await client.query("ROLLBACK");
        return res.json({ success: true, alreadyClosed: true });
      }

      await client.query(
        `INSERT INTO student_assessment_lock_overrides (
           organization_id,
           student_id,
           assessment_id,
           question_set_id,
           is_locked,
           created_at,
           updated_at
         ) VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())
         ON CONFLICT (organization_id, student_id, assessment_id)
         DO UPDATE SET
           question_set_id = COALESCE(EXCLUDED.question_set_id, student_assessment_lock_overrides.question_set_id),
           is_locked = TRUE,
           updated_at = NOW()`,
        [organizationId, studentId, assessmentId, attempt.question_set_id || null]
      );

      await client.query("COMMIT");
      return res.json({ success: true, locked: true });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ success: false, error: "Could not lock assessment." });
    } finally {
      client.release();
    }
  },

  submitAssessmentPost: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const assessmentId = Number(req.params.assessmentId);
    const attemptId = Number(req.body.attemptId);
    let responses = req.body.responses && typeof req.body.responses === "object" ? req.body.responses : {};

    if (!Number.isInteger(assessmentId) || assessmentId <= 0 || !Number.isInteger(attemptId) || attemptId <= 0) {
      req.flash("error", "Invalid assessment submission.");
      return res.redirect("/student/testing-room");
    }

    // The schema checks and the student's term and class are read before a connection is held for the
    // transaction (they are kept per school for a few seconds, utils/stableReads.js).
    let termContext = null;
    try {
      await ensureStudentPortalSchema(db);
      await ensureAssessmentModeSchema(db);
      await ensureStudentAssessmentLockSchema(db);
      await ensureStudentAssessmentAttemptIntegrity(db);
      await ensureAssessmentQuestionSetRetakeSchema(db);
      termContext = await resolveCurrentStudentTermContext(db, organizationId, studentId);
    } catch (_) {
      termContext = null;
    }
    const client = await db.connect();
    let released = false;

    try {
      if (!termContext) await ensureStudentPortalSchema(client);
      if (!termContext) await ensureAssessmentModeSchema(client);
      if (!termContext) await ensureStudentAssessmentLockSchema(client);
      if (!termContext) await ensureStudentAssessmentAttemptIntegrity(client);
      if (!termContext) await ensureAssessmentQuestionSetRetakeSchema(client);
      await client.query("BEGIN");

      const { selectedTerm, enrolledClassId } = termContext || await resolveCurrentStudentTermContext(client, organizationId, studentId);
      const effectiveClassId = enrolledClassId || null;
      if (!selectedTerm || !effectiveClassId) {
        await client.query("ROLLBACK");
        req.flash("error", "Your current class or term could not be resolved.");
        return res.redirect("/student/testing-room");
      }

      const attemptResult = await client.query(
        `SELECT attempt_id, question_set_id, status, started_at
           FROM student_assessment_attempts
          WHERE attempt_id = $1
            AND organization_id = $2
            AND student_id = $3
            AND assessment_id = $4
          FOR UPDATE`,
        [attemptId, organizationId, studentId, assessmentId]
      );

      if (!attemptResult.rows.length) {
        await client.query("ROLLBACK");
        req.flash("error", "Assessment attempt not found.");
        return res.redirect("/student/testing-room");
      }

      const attempt = attemptResult.rows[0];
      if (attempt.status === "submitted") {
        await client.query("ROLLBACK");
        req.flash("success", "Assessment completed. This test is now locked and cannot be accessed again.");
        return res.redirect("/student/testing-room");
      }

      const siblingAttemptsResult = await client.query(
        `SELECT attempt_id, status
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'in_progress'
            AND attempt_id <> $4
          FOR UPDATE`,
        [organizationId, studentId, assessmentId, attemptId]
      );

      const assessmentResult = await client.query(
        `SELECT assessment_id, subject_id, term_id, class_id, category,
                COALESCE(open_book, FALSE) AS open_book,
                time_limit_minutes,
                GREATEST(COALESCE(max_attempts, 1), 1) AS max_attempts
           FROM assessments
          WHERE assessment_id = $1
            AND organization_id = $2
            AND class_id = $3
            AND term_id = $4
            AND COALESCE(is_active, TRUE) = TRUE
            AND (edit_window_start IS NULL OR edit_window_start <= NOW())
            AND ${assessmentSimple.stillOpenSql("")}
            AND ${require("../utils/studentSubjects").takesSql("$5::int", "assessments.subject_id", "$4")}
          LIMIT 1`,
        [assessmentId, organizationId, effectiveClassId, selectedTerm.term_id, studentId]
      );

      if (!assessmentResult.rows.length) {
        await client.query("ROLLBACK");
        req.flash("error", "Assessment is no longer available for submission.");
        return res.redirect("/student/testing-room");
      }

      const assessment = assessmentResult.rows[0];
      const maxAttempts = Number(assessment.max_attempts || 1);

      const submittedCountResult = await client.query(
        `SELECT COUNT(*)::int AS submitted_count
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'submitted'`,
        [organizationId, studentId, assessmentId]
      );
      const submittedAttemptCount = Number(submittedCountResult.rows[0]?.submitted_count || 0);

      const attemptStartedAt = attempt.started_at ? new Date(attempt.started_at) : null;
      const timeLimitMinutes = Number(assessment.time_limit_minutes || 0);
      let timedOutAtSubmission = false;
      if (Number.isFinite(timeLimitMinutes) && timeLimitMinutes > 0 && !attemptStartedAt) {
        await client.query("ROLLBACK");
        req.flash("error", "Start the assessment before submitting.");
        return res.redirect(`/student/testing-room/${assessmentId}`);
      }

      if (attemptStartedAt && Number.isFinite(timeLimitMinutes) && timeLimitMinutes > 0) {
        const expiresAtMs = attemptStartedAt.getTime() + (timeLimitMinutes * 60 * 1000);
        if (Date.now() > expiresAtMs) {
          timedOutAtSubmission = true;
        }
      }

      const lockOverrideResult = await client.query(
        `SELECT is_locked
           FROM student_assessment_lock_overrides
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
          LIMIT 1`,
        [organizationId, studentId, assessmentId]
      );

      const explicitUnlock = lockOverrideResult.rows.length && !Boolean(lockOverrideResult.rows[0].is_locked);

      if (!explicitUnlock && submittedAttemptCount >= maxAttempts) {
        await client.query("ROLLBACK");
        req.flash("error", "You have reached the maximum number of attempts for this assessment.");
        return res.redirect("/student/testing-room");
      }

      if (lockOverrideResult.rows.length && Boolean(lockOverrideResult.rows[0].is_locked)) {
        await client.query("ROLLBACK");
        req.flash("error", "This assessment is currently locked for you.");
        return res.redirect("/student/testing-room");
      }

      const questionsResult = await client.query(
        `SELECT question_id, question_type, answer_key, marks, options_json,
                ${assessmentApproval.columnsReady() ? "media_json" : "NULL::jsonb AS media_json"}
           FROM assessment_questions
          WHERE question_set_id = $1
          ORDER BY position_index ASC, question_id ASC`,
        [attempt.question_set_id]
      );

      if (!questionsResult.rows.length) {
        await client.query("ROLLBACK");
        req.flash("error", "No questions were found for this attempt.");
        return res.redirect("/student/testing-room");
      }

      // Sent well after the time limit: only the answers saved in time count.
      if (pastTimeLimit(attempt.started_at, timeLimitMinutes, TIME_LIMIT_GRACE_MS)) {
        const saved = await client.query(
          `SELECT question_id, response_text, response_json FROM student_assessment_responses WHERE attempt_id = $1`,
          [attemptId]
        );
        responses = Object.fromEntries(saved.rows.map((row) => [
          String(row.question_id),
          row.response_json && Array.isArray(row.response_json.values) ? row.response_json.values : (row.response_text || ""),
        ]));
      }

      let autoScore = 0;
      let maxScore = 0;

      await client.query(`DELETE FROM student_assessment_responses WHERE attempt_id = $1`, [attemptId]);

      const answerIds = [];
      const answerTexts = [];
      const answerJson = [];
      const answerCorrect = [];
      const answerMarks = [];
      for (const question of questionsResult.rows) {
        const raw = responses[String(question.question_id)] ?? "";
        const evaluated = evaluateResponse(question, raw);
        const marks = Number(question.marks || 0);

        autoScore += Number(evaluated.awardedMarks || 0);
        maxScore += marks;

        const responseText = Array.isArray(raw) ? raw.join(",") : String(raw || "").trim();
        const responseJson = Array.isArray(raw) ? { values: raw } : null;

        answerIds.push(question.question_id);
        answerTexts.push(responseText || null);
        answerJson.push(responseJson ? JSON.stringify(responseJson) : null);
        answerCorrect.push(evaluated.isCorrect);
        answerMarks.push(Number(evaluated.awardedMarks || 0));
      }

      // One statement for all the answers: the connection is held for one trip, not one per question.
      if (answerIds.length) {
        await client.query(
          `INSERT INTO student_assessment_responses (
             attempt_id, question_id, response_text, response_json, is_correct, awarded_marks, created_at, updated_at
           ) SELECT $1::int, t.question_id, t.response_text, t.response_json::jsonb, t.is_correct, t.awarded_marks, NOW(), NOW()
               FROM unnest($2::int[], $3::text[], $4::text[], $5::boolean[], $6::numeric[])
                    AS t(question_id, response_text, response_json, is_correct, awarded_marks)`,
          [attemptId, answerIds, answerTexts, answerJson, answerCorrect, answerMarks]
        );
      }

      await client.query(
        `UPDATE student_assessment_attempts
            SET status = 'submitted',
                submitted_at = NOW(),
                score = $1,
                auto_graded_score = $1,
                max_score = $2,
                updated_at = NOW()
          WHERE attempt_id = $3`,
        [autoScore, maxScore, attemptId]
      );
      // Handed in after the due date but within "accept late until": marked Late for the teacher.
      if (await assessmentSimple.whenChecked()) {
        await client.query(
          `UPDATE student_assessment_attempts saa
              SET is_late = COALESCE((SELECT a.edit_window_end < NOW() FROM assessments a WHERE a.assessment_id = saa.assessment_id), FALSE)
            WHERE saa.attempt_id = $1`,
          [attemptId]
        );
      }

      // Note: does NOT write into assessment_results here. Scores only become
      // visible on the subject/class dashboard once a teacher explicitly
      // clicks "Post Score" (commonController.postAssessmentQuestionSetScores),
      // which reads student_assessment_attempts.score set above.

      await client.query(
        `DELETE FROM student_assessment_lock_overrides
         WHERE organization_id = $1
           AND student_id = $2
           AND assessment_id = $3`,
        [organizationId, studentId, assessmentId]
      );

      const siblingAttemptIds = siblingAttemptsResult.rows
        .map((row) => Number(row.attempt_id))
        .filter((id) => Number.isInteger(id) && id > 0);

      if (siblingAttemptIds.length) {
        await client.query(
          `DELETE FROM student_assessment_attempts
           WHERE attempt_id = ANY($1::int[])`,
          [siblingAttemptIds]
        );
      }

      const submittedCountAfterResult = await client.query(
        `SELECT COUNT(*)::int AS submitted_count
           FROM student_assessment_attempts
          WHERE organization_id = $1
            AND student_id = $2
            AND assessment_id = $3
            AND status = 'submitted'`,
        [organizationId, studentId, assessmentId]
      );
      const submittedAfter = Number(submittedCountAfterResult.rows[0]?.submitted_count || 0);
      const remainingAttempts = Math.max(maxAttempts - submittedAfter, 0);

      await client.query("COMMIT");
      // Done with the transaction: give the connection back before anything else asks the pool for one
      // (a class handing in together would otherwise hold every connection and wait for another).
      client.release();
      released = true;

      // The assessments flow: the result goes on the gradebook as new, and the teacher checks
      // it and posts the grade. Until then the student isn't shown a score.
      const approvalFlow = assessmentApproval.flowOn(organizationId);
      if (approvalFlow) {
        await assessmentApproval.placeOnlineResult(db, { organizationId: Number(organizationId), attemptId })
          .catch((error) => console.error("[SubmitAssessment] gradebook:", error.message));
      }

      const completionMessage = approvalFlow
        ? `Submitted. Your teacher will check it and post your grade.${remainingAttempts > 0 ? ` Attempts left: ${remainingAttempts}.` : ""}`
        : remainingAttempts > 0
        ? `Assessment completed successfully. Score: ${autoScore.toFixed(2)} / ${maxScore.toFixed(2)}. Attempts left: ${remainingAttempts}.`
        : `Assessment completed successfully. Score: ${autoScore.toFixed(2)} / ${maxScore.toFixed(2)}. Attempt limit reached.`;

      req.flash("success", timedOutAtSubmission
        ? `Time is up. Your assessment has been auto-submitted. ${completionMessage}`
        : completionMessage
      );
      return res.redirect("/student/testing-room");
    } catch (error) {
      if (!released) await client.query("ROLLBACK").catch(() => {});
      console.error("[SubmitAssessment]", error.message || error);
      req.flash("error", "Could not submit assessment. Please try again.");
      return res.redirect(`/student/testing-room/${assessmentId}`);
    } finally {
      if (!released) client.release();
    }
  },

  saveAssessmentDraftPost: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const studentId = req.session.studentId;
    const assessmentId = Number(req.params.assessmentId);
    const attemptId = Number(req.body.attemptId);
    const responses = req.body.responses && typeof req.body.responses === "object" ? req.body.responses : {};

    if (!Number.isInteger(assessmentId) || assessmentId <= 0 || !Number.isInteger(attemptId) || attemptId <= 0) {
      return res.status(400).json({ success: false, error: "Invalid autosave request." });
    }

    // The schema checks and the student's term and class are read before a connection is held for the
    // transaction (they are kept per school for a few seconds, utils/stableReads.js).
    let termContext = null;
    try {
      await ensureStudentPortalSchema(db);
      await ensureAssessmentModeSchema(db);
      termContext = await resolveCurrentStudentTermContext(db, organizationId, studentId);
    } catch (_) {
      termContext = null;
    }
    const client = await db.connect();
    try {
      if (!termContext) await ensureStudentPortalSchema(client);
      if (!termContext) await ensureAssessmentModeSchema(client);
      await client.query("BEGIN");

      const { selectedTerm, enrolledClassId } = termContext || await resolveCurrentStudentTermContext(client, organizationId, studentId);
      const effectiveClassId = enrolledClassId || null;
      if (!selectedTerm || !effectiveClassId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "Your current class or term could not be resolved." });
      }

      const assessmentScopeResult = await client.query(
        `SELECT assessment_id, time_limit_minutes
           FROM assessments
          WHERE assessment_id = $1
            AND organization_id = $2
            AND class_id = $3
            AND term_id = $4
            AND COALESCE(is_active, TRUE) = TRUE
            AND (edit_window_start IS NULL OR edit_window_start <= NOW())
            AND ${assessmentSimple.stillOpenSql("")}
            AND ${require("../utils/studentSubjects").takesSql("$5::int", "assessments.subject_id", "$4")}
          LIMIT 1`,
        [assessmentId, organizationId, effectiveClassId, selectedTerm.term_id, studentId]
      );

      if (!assessmentScopeResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(403).json({ success: false, error: "This assessment is not available for your current class or term." });
      }

      const attemptResult = await client.query(
        `SELECT attempt_id, question_set_id, status, started_at
           FROM student_assessment_attempts
          WHERE attempt_id = $1
            AND organization_id = $2
            AND student_id = $3
            AND assessment_id = $4
          FOR UPDATE`,
        [attemptId, organizationId, studentId, assessmentId]
      );

      if (!attemptResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, error: "Assessment attempt not found." });
      }

      const attempt = attemptResult.rows[0];
      if (String(attempt.status || "").toLowerCase() !== "in_progress") {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "This attempt can no longer be edited." });
      }

      if (pastTimeLimit(attempt.started_at, assessmentScopeResult.rows[0].time_limit_minutes, TIME_LIMIT_GRACE_MS)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, error: "Time is up. Your saved answers are kept." });
      }

      const lockResult = await client.query(
        `SELECT 1 FROM student_assessment_lock_overrides
          WHERE organization_id = $1 AND student_id = $2 AND assessment_id = $3 AND is_locked = TRUE`,
        [organizationId, studentId, assessmentId]
      );
      if (lockResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(403).json({ success: false, error: "This test is locked. Ask your teacher to unlock it." });
      }

      const questionsResult = await client.query(
        `SELECT question_id
           FROM assessment_questions
          WHERE question_set_id = $1`,
        [attempt.question_set_id]
      );

      const allowedQuestionIds = new Set(
        questionsResult.rows.map((row) => String(row.question_id))
      );

      await client.query(`DELETE FROM student_assessment_responses WHERE attempt_id = $1`, [attemptId]);

      const draftIds = [];
      const draftTexts = [];
      const draftJson = [];
      for (const questionId of allowedQuestionIds) {
        const raw = responses[questionId] ?? "";
        const isArrayResponse = Array.isArray(raw);
        // Kept in order, blanks included: a "label the picture" answer belongs to its numbered spot.
        const normalizedArray = isArrayResponse
          ? raw.slice(0, 50).map((value) => String(value || "").trim().slice(0, 2000))
          : [];
        const normalizedText = isArrayResponse
          ? normalizedArray.filter(Boolean).join(",")
          : String(raw || "").trim();

        if (!normalizedText) {
          continue;
        }

        draftIds.push(Number(questionId));
        draftTexts.push(normalizedText || null);
        draftJson.push(isArrayResponse ? JSON.stringify({ values: normalizedArray }) : null);
      }

      // One statement for all the answers: the connection is held for one trip, not one per question.
      if (draftIds.length) {
        await client.query(
          `INSERT INTO student_assessment_responses (
             attempt_id, question_id, response_text, response_json, created_at, updated_at
           ) SELECT $1::int, t.question_id, t.response_text, t.response_json::jsonb, NOW(), NOW()
               FROM unnest($2::int[], $3::text[], $4::text[]) AS t(question_id, response_text, response_json)`,
          [attemptId, draftIds, draftTexts, draftJson]
        );
      }

      const savedAtResult = await client.query(
        `UPDATE student_assessment_attempts
            SET updated_at = NOW()
          WHERE attempt_id = $1
        RETURNING updated_at`,
        [attemptId]
      );

      await client.query("COMMIT");
      return res.json({
        success: true,
        savedAt: savedAtResult.rows[0]?.updated_at || new Date().toISOString(),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ success: false, error: "Could not save draft." });
    } finally {
      client.release();
    }
  },
};

module.exports.evaluateResponse = evaluateResponse;
module.exports.getOpenAssessments = getOpenAssessments;
module.exports.canUseStudentTestingRoom = canUseStudentTestingRoom;
module.exports.studentSees = studentSees;
// The lesson plan behind a resource of one of this student's open tests: the test shows its resources (open book, or the teacher's
// choice to show them to students), the resource is on that test's question set, and the class shares lesson plans with students.
async function studentLessonNote(db, organizationId, studentId, assessmentId, resourceId) {
  if (!assessmentApproval.flowOn(organizationId) || !Number.isInteger(assessmentId) || !Number.isInteger(resourceId)) return null;
  const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
  const open = await getOpenAssessments(db, organizationId, studentId, enrolledClassId, selectedTerm && selectedTerm.term_id);
  const test = open.find((row) => Number(row.assessment_id) === assessmentId);
  if (!test) return null;
  const extras = await require("../utils/parentResources").studentExtras(db, organizationId, Number(test.question_set_id));
  if (!(test.open_book || extras.students)) return null;
  const note = await require("../utils/lessonNoteResources").familyNote(db, { organizationId, resourceId, audience: "students", classId: Number(test.class_id || enrolledClassId) });
  if (!note || Number(note.setId) !== Number(test.question_set_id)) return null;
  return { note, classId: Number(test.class_id || enrolledClassId) };
}

module.exports.resolveCurrentStudentTermContext = resolveCurrentStudentTermContext;

