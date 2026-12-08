const cacheManager = require("./cacheManager");
const { UNIFORM_SUBJECT_SCALING_TERM_ID } = require("./uniformSubjectScaling");
// Report Builder definitions. Every report is a fixed, reviewed SQL source:
// users only pick column keys and criteria values, which are validated against
// these definitions and always bound as query parameters.
//
// A report has a base `from` (a string, or a function of the criteria for
// reports that filter inside a grouped subquery) plus optional `joins` that
// are only added when a chosen column or criterion needs them.

const STUDENT_NAME = "TRIM(CONCAT_WS(' ', s.first_name, s.last_name))";
const STUDENT_NAME_SURNAME_FIRST = "UPPER(TRIM(CONCAT_WS(' ', s.last_name, s.first_name)))";
const STUDENT_ID = "COALESCE(NULLIF(TRIM(s.custom_student_id), ''), s.student_id::text)";
const CURRENT_TERM = `(SELECT ct.term_id FROM terms ct
   WHERE ct.organization_id = s.organization_id AND (ct.current_term OR ct.current)
   ORDER BY ct.current_term DESC, ct.start_date DESC NULLS LAST LIMIT 1)`;

const initcap = (expression) => `INITCAP(REPLACE(${expression}::text, '_', ' '))`;
const fullName = (alias) => `TRIM(CONCAT_WS(' ', ${alias}.first_name, ${alias}.last_name))`;
const audience = (expression) => `CASE ${expression} WHEN 'both' THEN 'Staff & parents' WHEN 'org' THEN 'Staff'
  WHEN 'public' THEN 'Public' ELSE INITCAP(${expression}) END`;

// ---- Shared joins and columns ----------------------------------------------

const STUDENT_JOINS = {
  parent: `LEFT JOIN LATERAL (
      SELECT
        STRING_AGG(DISTINCT NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), ''), '; ') AS parent_name,
        -- Parent profile IDs; an older parent record's ID only when there's no profile.
        COALESCE(STRING_AGG(DISTINCT p.guardian_id::text, '; ') FILTER (WHERE p.source = 'p'),
                 STRING_AGG(DISTINCT p.guardian_id::text, '; ')) AS parent_id,
        STRING_AGG(DISTINCT NULLIF(TRIM(p.relationship), ''), '; ') AS parent_relationship,
        STRING_AGG(DISTINCT NULLIF(TRIM(p.phone), ''), '; ') AS parent_phone,
        STRING_AGG(DISTINCT NULLIF(TRIM(p.email), ''), '; ') AS parent_email,
        STRING_AGG(DISTINCT NULLIF(TRIM(p.address), ''), '; ') AS parent_address,
        -- The same person can be in both lists; count each name once.
        COUNT(DISTINCT LOWER(NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), ''))) AS parent_count
      FROM (
        SELECT 'p' AS source, gp.guardian_id, gp.first_name, gp.last_name, gs.relationship, gp.phone, gp.email, gp.address
          FROM guardian_students gs
          JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = s.organization_id
         WHERE gs.student_id = s.student_id
        UNION ALL
        SELECT 'g', g.guardian_id, g.first_name, g.last_name, NULL::varchar, g.phone, g.email, g.address
          FROM guardians g
         WHERE g.organization_id = s.organization_id AND g.student_id = s.student_id
      ) p
    ) parent ON TRUE`,
  // /*ATT_OFF*/ becomes a test for the student's class not taking attendance (Class settings › Take attendance): those
  // students' figures come back empty (buildQueries fills it in).
  attendance: `LEFT JOIN LATERAL (
      SELECT CASE WHEN /*ATT_OFF*/ THEN NULL ELSE COUNT(*) END AS days,
             CASE WHEN /*ATT_OFF*/ THEN NULL ELSE COUNT(*) FILTER (WHERE a2.status::text ILIKE 'present') END AS present,
             CASE WHEN /*ATT_OFF*/ THEN NULL ELSE COUNT(*) FILTER (WHERE a2.status::text ILIKE 'absent') END AS absent
        FROM attendance_records a2
       WHERE a2.student_id = s.student_id AND a2.organization_id = s.organization_id
         AND a2.term_id = ${CURRENT_TERM}
    ) att ON TRUE`,
  fees: `LEFT JOIN LATERAL (
      SELECT SUM(COALESCE(f2.amount, 0) + COALESCE(f2.late_fee_applied, 0)) AS billed,
             SUM(COALESCE(f2.amount_paid, 0)) AS paid,
             SUM(GREATEST(COALESCE(f2.amount, 0) + COALESCE(f2.late_fee_applied, 0) - COALESCE(f2.amount_paid, 0), 0)) AS balance
        FROM finance_bill_assignments f2
       WHERE f2.student_id = s.student_id AND f2.organization_id = s.organization_id
    ) fees ON TRUE`,
  portal: `LEFT JOIN LATERAL (
      SELECT sa.login_email FROM student_accounts sa
       WHERE sa.student_id = s.student_id AND sa.organization_id = s.organization_id
       LIMIT 1
    ) portal ON TRUE`,
  bus: `LEFT JOIN LATERAL (
      SELECT t2.route_id, r2.route_name, COALESCE(NULLIF(b2.bus_name, ''), b2.bus_number) AS bus_name, st2.stop_name,
             TO_CHAR(COALESCE(t2.pickup_time, st2.pickup_time), 'HH24:MI') AS pickup_time,
             TO_CHAR(COALESCE(t2.dropoff_time, st2.dropoff_time), 'HH24:MI') AS dropoff_time
        FROM transport_student_assignments t2
        LEFT JOIN transport_routes r2 ON r2.route_id = t2.route_id AND r2.organization_id = t2.organization_id
        LEFT JOIN transport_buses b2 ON b2.bus_id = t2.bus_id AND b2.organization_id = t2.organization_id
        LEFT JOIN transport_stops st2 ON st2.stop_id = t2.stop_id AND st2.organization_id = t2.organization_id
       WHERE t2.student_id = s.student_id AND t2.organization_id = s.organization_id AND COALESCE(t2.active, TRUE)
       ORDER BY t2.assignment_id DESC
       LIMIT 1
    ) bus ON TRUE`,
  archive: `LEFT JOIN LATERAL (
      SELECT a2.archive_kind, a2.reason, a2.reason_note, COALESCE(a2.archived_at_ts, a2.archived_at) AS left_at
        FROM archived_student_info a2
       WHERE a2.student_id = s.student_id AND a2.organization_id = s.organization_id
       ORDER BY COALESCE(a2.archived_at_ts, a2.archived_at) DESC NULLS LAST
       LIMIT 1
    ) arch ON TRUE`,
};

// Every report about students offers these (a report's own column with the
// same key wins).
const STUDENT_COLUMNS = {
  student_name: { label: "Student name", expression: STUDENT_NAME },
  student_id: { label: "Student ID", expression: STUDENT_ID },
  first_name: { label: "First name", expression: "s.first_name" },
  last_name: { label: "Last name", expression: "s.last_name" },
  gender: { label: "Gender", expression: initcap("s.gender") },
  date_of_birth: { label: "Date of birth", expression: "s.date_of_birth", type: "date" },
  email: { label: "Student email", expression: "s.email" },
  hometown: { label: "Hometown", expression: "s.hometown" },
  address: { label: "Home address", expression: "s.address" },
};

// The school's own student fields (Admission Settings › Student fields: race and ethnicity,
// Programs & Indicators, a state student ID...), each a column of the student reports, so a state
// file can carry them. Field ids come from the database, so they're safe to name in SQL.
async function studentFieldColumns(db, organizationId) {
  const { rows } = await db.query(
    "SELECT field_id, label, field_type FROM student_form_fields WHERE organization_id = $1 AND status = 'active' ORDER BY position, field_id LIMIT 200",
    [organizationId]
  ).catch(() => ({ rows: [] }));
  const columns = {};
  rows.forEach((row) => {
    const id = Number(row.field_id);
    if (!Number.isInteger(id) || id <= 0) return;
    const value = `(SELECT v.value FROM student_field_values v WHERE v.field_id = ${id} AND v.student_id = s.student_id AND v.organization_id = s.organization_id)`;
    columns[`field_${id}`] = {
      label: String(row.label || "Student field").slice(0, 120),
      expression: row.field_type === "yes_no" ? `INITCAP(${value})` : row.field_type === "date" ? `NULLIF(${value}, '')::date` : value,
      group: "Student fields",
      ...(row.field_type === "date" ? { type: "date" } : row.field_type === "number" ? { type: "number" } : {}),
    };
  });
  return columns;
}

const PARENT_CRITERIA = new Set(["parent", "parent_id", "parent_contact", "parent_address"]);
const PARENT_COLUMNS = {
  parent_name: { label: "Parent / guardian", expression: "parent.parent_name", join: "parent", permission: "manage_guardians" },
  parent_id: { label: "Parent ID", expression: "parent.parent_id", join: "parent", permission: "manage_guardians" },
  parent_relationship: { label: "Relationship", expression: "parent.parent_relationship", join: "parent", permission: "manage_guardians" },
  parent_phone: { label: "Parent phone", expression: "parent.parent_phone", join: "parent", permission: "manage_guardians" },
  parent_email: { label: "Parent email", expression: "parent.parent_email", join: "parent", permission: "manage_guardians" },
  parent_address: { label: "Parent address", expression: "parent.parent_address", join: "parent", permission: "manage_guardians" },
  parent_count: { label: "No. of parents", expression: "COALESCE(parent.parent_count, 0)", type: "number", join: "parent" },
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const birthMonthCriterion = (expression, key = "birth_month") => choiceCriterion(key, "Birth month",
  MONTHS.map((name, i) => ({ value: String(i + 1), label: name, sql: `EXTRACT(MONTH FROM ${expression}) = ${i + 1}` })));
// IDs match exactly; several can be listed ("12, 15").
const idCriterion = (key, label, where) => ({
  key, label, type: "text",
  where: (bind, value) => {
    const ids = splitTerms(value).filter((v) => /^\d+$/.test(v)).map(Number).filter(Number.isSafeInteger);
    return ids.length ? where(bind(ids)) : "1 = 0";
  },
});

// ---- Criteria helpers ---------------------------------------------------------
// type: text | class | term | select (several values) | choice (one) | date
// where(bind, value) returns a SQL fragment; values only reach SQL through bind().

// Text criteria accept several names at once ("Ama, Kofi Mensah"): a record
// matches when any of them matches.
function splitTerms(value) {
  return [...new Set(String(value || "").split(/[,;\n]+/).map((term) => term.trim()).filter(Boolean))].slice(0, 25);
}

const fieldsMatch = (expressions) => (like) =>
  `(${expressions.map((expression) => `COALESCE(${expression}::text, '') ILIKE ${like}`).join(" OR ")})`;

// Name searches match from the start of a word ("Abena" finds "Abena Poku",
// not "Kwabena"); other text matches anywhere.
function textCriterion(key, label, match, { wordStart = false, ...extra } = {}) {
  return {
    key,
    label,
    type: "text",
    ...extra,
    where: (bind, value) => {
      const terms = splitTerms(value);
      if (!terms.length) return null;
      return `(${terms.map((term) => (wordStart
        ? `(${match(bind(`${term}%`))} OR ${match(bind(`% ${term}%`))})`
        : match(bind(`%${term}%`)))).join(" OR ")})`;
    },
  };
}
const nameCriterion = (key, label, match) => textCriterion(key, label, match, { wordStart: true });

const parentMatch = (fields) => (like) => `(EXISTS (
    SELECT 1 FROM guardian_students gsx
      JOIN guardian_profiles gpx ON gpx.guardian_id = gsx.guardian_id AND gpx.organization_id = s.organization_id
     WHERE gsx.student_id = s.student_id AND ${fieldsMatch(fields.map((field) => field.replace(/\bg\./g, "gpx.")))(like)})
  OR EXISTS (
    SELECT 1 FROM guardians gx
     WHERE gx.student_id = s.student_id AND gx.organization_id = s.organization_id
       AND ${fieldsMatch(fields.map((field) => field.replace(/\bg\./g, "gx.")))(like)}))`;

// "Student name" matches the start of a first or last name, so it covers both.
// Every report about students can be narrowed by these (a report's own
// criterion with the same key wins).
function studentCriteria() {
  return [
    nameCriterion("search", "Student name", fieldsMatch([STUDENT_NAME, "CONCAT_WS(' ', s.last_name, s.first_name)"])),
    textCriterion("student_id", "Student ID", fieldsMatch([STUDENT_ID])),
    textCriterion("student_email", "Student email", fieldsMatch(["s.email"])),
    selectCriterion("gender", "Gender", "s.gender", distinctOptions("students", "gender")),
    birthMonthCriterion("s.date_of_birth"),
    dateCriterion("Date of birth between", "s.date_of_birth", "dob"),
    textCriterion("hometown", "Hometown", fieldsMatch(["s.hometown"])),
    textCriterion("home_address", "Home address", fieldsMatch(["s.address"])),
    nameCriterion("parent", "Parent name", parentMatch(["CONCAT_WS(' ', g.first_name, g.last_name)"])),
    idCriterion("parent_id", "Parent ID", (ids) => `(EXISTS (SELECT 1 FROM guardian_students gsi WHERE gsi.student_id = s.student_id AND gsi.guardian_id = ANY(${ids}::int[]))
      OR EXISTS (SELECT 1 FROM guardians gi WHERE gi.student_id = s.student_id AND gi.organization_id = s.organization_id AND gi.guardian_id = ANY(${ids}::int[])))`),
    textCriterion("parent_contact", "Parent phone or email", parentMatch(["g.phone", "g.email"])),
    textCriterion("parent_address", "Parent address", parentMatch(["g.address"])),
  ].map((criterion) => (PARENT_CRITERIA.has(criterion.key) ? { ...criterion, permission: "manage_guardians" } : criterion));
}

const classCriterion = (expression, label = "Class") => ({
  key: "class",
  label,
  type: "class",
  where: (bind, value) => `${expression} = ANY(${bind(value)}::int[])`,
});

const termCriterion = (expression) => ({
  termExpression: expression,
  key: "term",
  label: "Term",
  type: "term",
  where: (bind, value) => `${expression} = ANY(${bind(value)}::int[])`,
});

// Options come from the school's own data (optionsSql takes $1 = organization id
// and returns value/label); the chosen value is bound as text.
function selectCriterion(key, label, expression, optionsSql, extra = {}) {
  return {
    key,
    label,
    type: "select",
    optionsSql,
    ...extra,
    where: (bind, value) => `${expression}::text = ANY(${bind(value)}::text[])`,
  };
}

// Fixed choices that map to reviewed SQL fragments (no user value reaches SQL).
function choiceCriterion(key, label, options, extra = {}) {
  return {
    key,
    label,
    type: "choice",
    ...extra,
    options: options.map(({ value, label: optionLabel }) => ({ value, label: optionLabel })),
    where: (bind, value) => options.find((option) => option.value === value)?.sql || null,
  };
}

function dateRangeSql(bind, expression, value) {
  const clauses = [];
  if (value.from) clauses.push(`${expression} >= ${bind(value.from)}::date`);
  if (value.to) clauses.push(`${expression} < (${bind(value.to)}::date + 1)`);
  return clauses.length ? clauses.join(" AND ") : null;
}

function dateCriterion(label, expression, key = "date") {
  return { key, label, type: "date", where: (bind, value) => dateRangeSql(bind, expression, value) };
}

const distinctOptions = (table, expression, extra = "") => `
  SELECT DISTINCT ${expression}::text AS value, ${initcap(expression)} AS label
    FROM ${table}
   WHERE organization_id = $1 AND ${expression} IS NOT NULL AND ${expression}::text <> '' ${extra}
   ORDER BY 2 LIMIT 200`;

const CHANNEL_LABEL = (column) => `CASE ${column}
  WHEN 'email' THEN 'Email' WHEN 'sms' THEN 'Text (SMS)' WHEN 'whatsapp' THEN 'WhatsApp'
  WHEN 'report' THEN 'Report card' WHEN 'transcript' THEN 'Transcript' ELSE INITCAP(${column}) END`;

// Grouped attendance reports filter dates inside the subquery, so the date
// criterion is applied by `from` rather than the outer WHERE.
function attendanceRollup(groupBy, bind, criteria) {
  const dateSql = criteria.date ? dateRangeSql(bind, "date", criteria.date) : null;
  return `(
      SELECT organization_id, ${groupBy},
             COUNT(*) AS days,
             COUNT(*) FILTER (WHERE status::text ILIKE 'present') AS present,
             COUNT(*) FILTER (WHERE status::text ILIKE 'absent') AS absent
        FROM attendance_records
       ${dateSql ? `WHERE ${dateSql}` : ""}
       GROUP BY organization_id, ${groupBy}
    ) x`;
}

// School days in each term so far, counted as the class attendance page counts them for its
// "Overall" (days present on school days / school days): the term's days up to today (and inside
// "Dates between"), less the weekends, public holidays and excluded days of the school's
// attendance calendar (its term's, else its latest); a day the school added back counts, and the
// term's last day always counts. With no attendance calendar every day counts. Joined only when
// one of these columns is chosen (per term once, then each student's present marks on those days).
const SCHOOL_DAY_COLUMNS = ["school_days", "school_present", "school_rate"];
function schoolDaysJoin(bind, criteria) {
  const range = criteria.date || {};
  const from = range.from ? `GREATEST(tt.start_date, ${bind(range.from)}::date)` : "tt.start_date";
  const to = `LEAST(tt.end_date, CURRENT_DATE${range.to ? `, ${bind(range.to)}::date` : ""})`;
  return `LEFT JOIN (
      SELECT tt.term_id,
             ARRAY_AGG(g.day) FILTER (WHERE g.day = tt.end_date OR cal.calendar_id IS NULL OR CASE
               WHEN LOWER(cd.source) = 'manual' THEN cd.counts_for_attendance
               WHEN LOWER(cd.source) = 'public_holiday' AND cal.include_public_holidays THEN FALSE
               ELSE NOT (EXTRACT(DOW FROM g.day)::int = ANY(COALESCE(NULLIF(cal.weekend_days, '{}'), ARRAY[0, 6]::smallint[])))
             END) AS days
        FROM terms tt
        LEFT JOIN LATERAL (
          SELECT oc.calendar_id, oc.weekend_days, oc.include_public_holidays
            FROM organization_attendance_calendars oc
           WHERE oc.organization_id = tt.organization_id
           ORDER BY (oc.term_id = tt.term_id) DESC, oc.updated_at DESC, oc.created_at DESC
           LIMIT 1
        ) cal ON TRUE
        CROSS JOIN LATERAL generate_series((${from})::timestamp, (${to})::timestamp, INTERVAL '1 day') AS gs(day)
        CROSS JOIN LATERAL (SELECT gs.day::date AS day) g
        LEFT JOIN organization_attendance_calendar_days cd ON cd.calendar_id = cal.calendar_id AND cd.calendar_date = g.day
       WHERE tt.organization_id = $1 ${criteria.term ? `AND tt.term_id = ANY(${bind(criteria.term)}::int[])` : ""}
       GROUP BY tt.term_id
    ) sd ON sd.term_id = x.term_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS present FROM attendance_records a3
       WHERE a3.organization_id = x.organization_id AND a3.student_id = x.student_id
         AND a3.class_id = x.class_id AND a3.term_id = x.term_id
         AND a3.status::text ILIKE 'present' AND a3.date = ANY(sd.days)
    ) sp ON TRUE`;
}

// Lunch, taken beside attendance on the class attendance page: one
// class_lunch row per student per day, had lunch or not; no row = lunch wasn't taken that day.
// Grouped like attendanceRollup, dates filtered inside. Per student, "days lunch was taken" are
// the class's (every day lunch was taken for the class that term), as the page's "Overall" shows.
function lunchRollup(groupBy, bind, criteria, { classDays = false } = {}) {
  const dates = (alias) => (criteria.date ? `AND ${dateRangeSql(bind, `${alias}.lunch_date`, criteria.date)}` : "");
  const columns = groupBy.map((column) => `l.${column}`).join(", ");
  const grouped = `
      SELECT l.organization_id, ${columns},
             COUNT(*) AS recorded,
             COUNT(*) FILTER (WHERE l.had_lunch) AS had,
             COUNT(*) FILTER (WHERE NOT l.had_lunch) AS without
        FROM class_lunch l
       WHERE l.organization_id = $1 ${dates("l")}
       GROUP BY l.organization_id, ${columns}`;
  if (!classDays) return `(${grouped}) x`;
  return `(
      SELECT g.*, COALESCE(cd.days, 0) AS class_days
        FROM (${grouped}) g
        LEFT JOIN (
          SELECT d.class_id, d.term_id, COUNT(DISTINCT d.lunch_date) AS days
            FROM class_lunch d
           WHERE d.organization_id = $1 ${dates("d")}
           GROUP BY d.class_id, d.term_id
        ) cd ON cd.class_id = g.class_id AND cd.term_id IS NOT DISTINCT FROM g.term_id
    ) x`;
}
// Who marked a day's lunch: a member of staff, or the school's own account (whose session
// carries the school's id as its user id), never someone of another school.
const LUNCH_MARKED_BY = `COALESCE(NULLIF(${fullName("mu")}, ''), NULLIF(TRIM(mo.organization_name), ''))`;

// ---- Merit sheet helpers ------------------------------------------------------

// A SQL string literal for school-defined names (subjects, categories, remark
// keys). The database uses standard strings, so doubling quotes is enough.
const sqlText = (value) => `'${String(value ?? "").replace(/\u0000/g, "").replace(/'/g, "''")}'`;
const shortHash = (value) => require("crypto").createHash("md5").update(String(value)).digest("hex").slice(0, 10);

// One Custom editor field's answer as people read it (answers are stored as JSON by field id).
function customAnswerSql(field) {
  const value = `e.data -> ${sqlText(field.id)}`;
  const text = `e.data ->> ${sqlText(field.id)}`;
  const items = `jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END) AS x(item)`;
  switch (field.type) {
    case "number": case "rating": return { sql: `CASE WHEN jsonb_typeof(${value}) = 'number' THEN (${text})::numeric END`, type: "number" };
    case "date": return { sql: `CASE WHEN (${text}) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (${text})::date END`, type: "date" };
    case "yesno": return { sql: `CASE ${text} WHEN 'true' THEN 'Yes' WHEN 'false' THEN 'No' END` };
    case "checklist": return { sql: `(SELECT STRING_AGG(x.item #>> '{}', ', ') FROM ${items})` };
    case "file": return { sql: `(SELECT STRING_AGG(x.item ->> 'name', ', ') FROM ${items})` };
    case "signature": return { sql: `${value} ->> 'name'` };
    case "seat": return { sql: `CASE WHEN jsonb_typeof(${value}) = 'object' THEN 'Row ' || (${value} ->> 'r') || ', seat ' || (${value} ->> 'c') END` };
    default: return { sql: text };
  }
}

function customRemarkTypes(db, organizationId) {
  return db.query(
    `SELECT id, type_key, label FROM organization_custom_remark_types
      WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY label, id`,
    [organizationId]
  ).then((result) => result.rows).catch(() => []);
}

// One row per student, subject, class and term: recorded scores summed (per
// assessment category too), out of the subject's maximum, and ranked within
// the subject. $1 is always the school; class and term narrow it early.
// A subject's score is the one formula (utils/subjectScore.js): each assessment's earned / out of x the school's
// weight (its points when the subject has no weights), out of the sum of all the subject's weights; a score never
// entered adds 0 and its weight stays in the total, as in the gradebook.
// The school may also choose: "settings" (each class's Report Settings), or any number each subject is
// written out of (1-1000), as on the report card. Not chosen = out of the subject's own weights.
const scaleValue = (value) => {
  const text = String(value ?? "").trim();
  if (text === "settings") return text;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 && number <= 1000 ? String(Math.round(number * 100) / 100) : null;
};
const scaleCriterion = () => ({
  key: "scale",
  label: "Subject scaling",
  type: "scale",
  group: "Scoring",
  // Each class's own Report Settings, shown (not changed) under "As in Report Settings".
  optionsSql: `SELECT c.class_id::text AS value,
      c.class_name || ': ' || CASE WHEN us.display_settings -> 'sections' -> 'uniformSubjectScaling' ->> 'enabled' = 'true'
        THEN 'each subject out of ' || COALESCE(NULLIF(us.display_settings -> 'sections' -> 'uniformSubjectScaling' ->> 'baseMaxScore', ''), '100')
        ELSE 'off (each subject out of its weights)' END AS label
      FROM classes c
      LEFT JOIN report_settings us ON us.organization_id = c.organization_id AND us.class_id = c.class_id AND us.term_id = ${UNIFORM_SUBJECT_SCALING_TERM_ID}
     WHERE c.organization_id = $1
     ORDER BY c.class_name`,
  inFrom: true,
  where: () => null,
});

const countedCriteria = (withSubjects) => [
  ...(withSubjects ? [selectCriterion("subjects", "Subjects counted", "NULL",
    "SELECT DISTINCT TRIM(subject_name) AS value, TRIM(subject_name) AS label FROM subjects WHERE organization_id = $1 AND obsolete_at IS NULL AND NULLIF(TRIM(subject_name), '') IS NOT NULL ORDER BY 1 LIMIT 150",
    { group: "Scoring", inFrom: true })] : []),
  // Each assessment within its subject ("Mathematics › Midterm Exam"), so picking
  // subjects first narrows this list to their assessments.
  selectCriterion("assessments", "Assessments counted", "NULL",
    `SELECT TRIM(su.subject_name) || ' › ' || TRIM(a.title) AS value, TRIM(su.subject_name) || ' › ' || TRIM(a.title) AS label,
            STRING_AGG(DISTINCT a.class_id::text, ',') AS classes, STRING_AGG(DISTINCT a.term_id::text, ',') AS terms
       FROM assessments a JOIN subjects su ON su.subject_id = a.subject_id AND su.organization_id = a.organization_id
      WHERE a.organization_id = $1 AND a.obsolete_at IS NULL AND COALESCE(a.entry_mode, 'score') = 'score' AND NULLIF(TRIM(a.title), '') IS NOT NULL
      GROUP BY 1, 2
      ORDER BY 1 LIMIT 1000`,
    { group: "Scoring", inFrom: true, dependsOn: ["subjects", "class", "term"] }),
  selectCriterion("categories", "Categories counted", "NULL",
    "SELECT DISTINCT COALESCE(NULLIF(TRIM(category), ''), 'Other') AS value, COALESCE(NULLIF(TRIM(category), ''), 'Other') AS label FROM assessments WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY 1 LIMIT 50",
    { group: "Scoring", inFrom: true }),
];
function subjectTotals(bind, criteria) {
  const scope = (alias) => [
    criteria.class ? `AND ${alias}.class_id = ANY(${bind(criteria.class)}::int[])` : "",
    criteria.term ? `AND ${alias}.term_id = ANY(${bind(criteria.term)}::int[])` : "",
  ].join(" ");
  // "Count only…" (Scoring): the chosen subjects, assessments or categories,
  // applied to scores and to the maximums, so percentages stay right.
  const counted = (alias) => [
    criteria.subjects ? `AND ${alias}.subject_id IN (SELECT sx.subject_id FROM subjects sx WHERE sx.organization_id = $1 AND TRIM(sx.subject_name) = ANY(${bind(criteria.subjects)}::text[]))` : "",
    criteria.assessments ? `AND (SELECT TRIM(sy.subject_name) FROM subjects sy WHERE sy.subject_id = ${alias}.subject_id) || ' › ' || TRIM(${alias}.title) = ANY(${bind(criteria.assessments)}::text[])` : "",
    criteria.categories ? `AND COALESCE(NULLIF(TRIM(${alias}.category), ''), 'Other') = ANY(${bind(criteria.categories)}::text[])` : "",
  ].join(" ");
  const scale = scaleValue(criteria.scale);
  // The base each subject is written out of (NULL = out of its own weights).
  const base = !scale ? "NULL::numeric"
    : scale === "settings"
      ? `(SELECT CASE WHEN us.display_settings -> 'sections' -> 'uniformSubjectScaling' ->> 'enabled' = 'true'
                 THEN COALESCE(NULLIF(us.display_settings -> 'sections' -> 'uniformSubjectScaling' ->> 'baseMaxScore', '')::numeric, 100) END
            FROM report_settings us
           WHERE us.organization_id = r.organization_id AND us.class_id = r.class_id AND us.term_id = ${UNIFORM_SUBJECT_SCALING_TERM_ID}
           LIMIT 1)`
      : `${Number(scale)}::numeric`;
  // Whether the subject is weighted at all is the subject's own, not the student's.
  const subjectWeights = `(
                      SELECT class_id, term_id, subject_id, BOOL_OR(COALESCE(weight, 0) > 0) AS weighted,
                             SUM(GREATEST(COALESCE(weight, 0), 0)) AS all_weight, SUM(max_score) AS all_max
                        FROM assessments a2
                       WHERE a2.organization_id = $1 AND a2.obsolete_at IS NULL AND COALESCE(a2.entry_mode, 'score') = 'score' AND a2.max_score > 0
                         ${counted("a2")}
                       GROUP BY 1, 2, 3
                    )`;
  return `(
      SELECT r.organization_id, r.student_id, r.class_id, r.term_id, r.subject_id, r.categories,
             -- The one formula (utils/subjectScore.js): earned / out of x the school's weight, out of the sum of all the
             -- subject's weights (a blank adds 0 and keeps its weight); out of the chosen number only when one is chosen.
             CASE WHEN b.base IS NULL THEN r.scaled_sum
                  ELSE r.scaled_sum / NULLIF(r.total_weight, 0) * b.base END AS total,
             COALESCE(b.base, r.total_weight) AS max_total, sub.subject_name,
             RANK() OVER (PARTITION BY r.class_id, r.term_id, r.subject_id
                          ORDER BY ROUND(r.scaled_sum / NULLIF(r.total_weight, 0) * 100.0, 2) DESC NULLS LAST) AS subject_rank
        FROM (
          SELECT k.organization_id, k.student_id, k.class_id, k.term_id, k.subject_id,
                 SUM(k.cat_total) AS raw_total, SUM(k.cat_scaled) AS scaled_sum, MAX(k.total_weight) AS total_weight,
                 MAX(k.present_max) AS present_max,
                 JSONB_OBJECT_AGG(k.category, k.cat_total) AS categories
            FROM (
              -- One row per score entered. The maximum and the weights it is measured against are the
              -- subject's own (every assessment of it, scored or not, from "sw").
              SELECT p.organization_id, p.student_id, p.class_id, p.term_id, p.subject_id, p.category,
                     SUM(p.score) AS cat_total,
                     SUM(LEAST(1, GREATEST(0, p.score / NULLIF(p.max_score, 0)))
                         * CASE WHEN p.weighted THEN COALESCE(p.weight, 0) ELSE p.max_score END) AS cat_scaled,
                     MAX(CASE WHEN p.weighted THEN p.all_weight ELSE p.all_max END) AS total_weight,
                     MAX(p.all_max) AS present_max
                FROM (
                  SELECT ar.organization_id, ar.student_id, ar.class_id, ar.term_id, a.subject_id,
                         COALESCE(NULLIF(TRIM(a.category), ''), 'Other') AS category,
                         ar.score, a.max_score, a.weight, sw.weighted, sw.all_weight, sw.all_max
                    FROM assessment_results ar
                    JOIN assessments a ON a.assessment_id = ar.assessment_id AND a.organization_id = ar.organization_id
                    LEFT JOIN ${subjectWeights} sw ON sw.class_id = ar.class_id AND sw.term_id = ar.term_id AND sw.subject_id = a.subject_id
                   WHERE ar.organization_id = $1 AND a.obsolete_at IS NULL AND COALESCE(a.entry_mode, 'score') = 'score'
                     AND ar.score IS NOT NULL
                     -- A student who has left counts only where they were enrolled in that class and term
                     -- (the same students as the report cards): scores kept after they left don't rank.
                     AND NOT EXISTS (
                       SELECT 1 FROM students sl
                        WHERE sl.student_id = ar.student_id AND COALESCE(sl.graduated, FALSE)
                          AND NOT EXISTS (SELECT 1 FROM enrolled_students esl JOIN enrollments el ON el.enrollment_id = esl.enrollment_id
                                           WHERE esl.student_id = ar.student_id AND el.term_id = ar.term_id
                                             AND esl.class_id = ar.class_id AND el.organization_id = $1))
                     ${scope("ar")} ${counted("a")}
                  UNION ALL
                  -- A score never entered counts as an entered 0 once its assessment's deadline has passed
                  -- (utils/subjectScore.js): one 0 for each student who takes the subject and has no score on it.
                  SELECT a.organization_id, es.student_id, a.class_id, a.term_id, a.subject_id,
                         COALESCE(NULLIF(TRIM(a.category), ''), 'Other') AS category,
                         0::numeric AS score, a.max_score, a.weight, sw.weighted, sw.all_weight, sw.all_max
                    FROM assessments a
                    JOIN (SELECT DISTINCT es0.student_id, es0.class_id, e0.term_id
                            FROM enrolled_students es0 JOIN enrollments e0 ON e0.enrollment_id = es0.enrollment_id
                           WHERE e0.organization_id = $1) es ON es.class_id = a.class_id AND es.term_id = a.term_id
                    LEFT JOIN ${subjectWeights} sw ON sw.class_id = a.class_id AND sw.term_id = a.term_id AND sw.subject_id = a.subject_id
                   WHERE a.organization_id = $1 AND a.obsolete_at IS NULL AND COALESCE(a.entry_mode, 'score') = 'score'
                     AND a.max_score > 0 AND ${require("./assessmentSimple").closedSql("a.")}
                     AND NOT EXISTS (SELECT 1 FROM assessment_results arz
                                      WHERE arz.assessment_id = a.assessment_id AND arz.student_id = es.student_id AND arz.score IS NOT NULL)
                     AND ${require("./studentSubjects").takesSql("es.student_id", "a.subject_id", "a.term_id")}
                     AND ${require("./stayedForTerm").stayedForTermSql("es.student_id", "es.class_id", "a.term_id")}
                     ${scope("a")} ${counted("a")}
                ) p
               GROUP BY 1, 2, 3, 4, 5, 6
            ) k
           GROUP BY 1, 2, 3, 4, 5
        ) r
        LEFT JOIN LATERAL (SELECT ${base} AS base) b ON TRUE
        LEFT JOIN subjects sub ON sub.subject_id = r.subject_id AND sub.organization_id = r.organization_id
    ) ss`;
}

// The class's grade band for a percentage: the band that contains it, else
// the nearest band (the same rule the merit sheet and report card use).
const gradeBand = (alias, percentage) => `LEFT JOIN LATERAL (
      SELECT NULLIF(TRIM(b.grade_label), '') AS grade, NULLIF(TRIM(b.remark), '') AS remark
        FROM score_remarks b
       WHERE b.organization_id = ${alias}.organization_id AND b.class_id = ${alias}.class_id
         AND b.term_id = ${alias}.term_id AND (${percentage}) IS NOT NULL
       ORDER BY CASE WHEN (${percentage}) BETWEEN b.from_percentage AND b.to_percentage THEN 0 ELSE 1 END,
                CASE WHEN (${percentage}) > b.to_percentage THEN (${percentage}) - b.to_percentage
                     ELSE b.from_percentage - (${percentage}) + 1000 END,
                b.from_percentage DESC
       LIMIT 1
    ) band ON TRUE`;

// ---- Report definitions -----------------------------------------------------
// orgWide: not about any one class, so class-limited staff who hold the
// report's permission can still run it.
// classExpression: reports with one can be scoped to a teacher's classes;
// reports without one are only offered to school-wide roles.

// ---- Report card history ------------------------------------------------------
// The same events the Reports › Terminal reports › History panel lists (utils/reportHistory.js is the one
// place that reads email_history, delivery_audit_history and posted_report_cards), one row per student per
// event. Nothing here ever reads a link, short code, access code or token: only whether a link was protected.
const reportHistory = require("./reportHistory");
const HISTORY_EVENTS = `SELECT e.*, $1::int AS organization_id FROM (${reportHistory.eventsSql([], 0, reportHistory.filtersFrom({}), null, { extra: true })}) e`;
// A failure reason is the provider's own text: web addresses and numbers are taken out, emails are masked.
const scrubText = (expression) => `NULLIF(LEFT(
  REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(${expression}, '(https?://|www\\.)\\S+', '[link removed]', 'gi'),
    '(^|\\s)/[a-z]/[A-Za-z0-9_-]{6,}', '\\1[link removed]', 'g'),
    '([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+)', '\\1***@\\2', 'g'),
    '\\+?[0-9][0-9 ().-]{6,}[0-9]', '[number removed]', 'g'), 300), '')`;
const HISTORY_CHANNEL = `CASE h.channel WHEN 'email' THEN 'Email' WHEN 'sms' THEN 'Text' WHEN 'whatsapp' THEN 'WhatsApp'
  WHEN 'posted' THEN 'Portal' WHEN 'printed' THEN 'Printed' ELSE INITCAP(h.channel) END`;
const HISTORY_STATUS = `CASE h.status WHEN 'sent' THEN 'Sent' WHEN 'failed' THEN 'Failed' WHEN 'progress' THEN 'Pending'
  WHEN 'posted' THEN 'Posted' WHEN 'printed' THEN 'Printed' ELSE INITCAP(h.status) END`;
const HISTORY_EVENT = `CASE WHEN h.channel = 'posted' THEN 'Posted' WHEN h.channel = 'printed' THEN 'Printed'
  WHEN h.resent THEN 'Resent' ELSE 'Sent' END`;
const HISTORY_FAILURE = scrubText("CASE WHEN h.status = 'failed' THEN h.note END");
const HISTORY_PHONE = "NULLIF(REGEXP_REPLACE(COALESCE(h.phone, ''), '[^0-9]', '', 'g'), '')";
const HISTORY_RECIPIENT_FULL = "COALESCE(NULLIF(ARRAY_TO_STRING(h.recipients, '; '), ''), h.phone)";
const HISTORY_RECIPIENT_MASKED = `COALESCE(
  NULLIF(REGEXP_REPLACE(ARRAY_TO_STRING(h.recipients, '; '), '([^@;[:space:]])[^@;[:space:]]*@', '\\1***@', 'g'), ''),
  CASE WHEN ${HISTORY_PHONE} IS NULL THEN NULL ELSE '••••' || RIGHT(${HISTORY_PHONE}, 4) END)`;
const historyChoice = (key, label, options) => choiceCriterion(key, label, options.map(([value, text, sql]) => ({ value, label: text, sql })));
const countOf = (condition) => `(CASE WHEN ${condition} THEN 1 ELSE 0 END)`;

const REPORTS = {
  // Students
  students: {
    title: "Students",
    variant: "Students",
    permission: "manage_students",
    requires: "profile",
    organizationExpression: "s.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["s.student_id"],
    from: `FROM students s
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "student_id", "class_name", "gender", "student_status", "parent_name", "parent_phone"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      gender: { label: "Gender", expression: "s.gender" },
      date_of_birth: { label: "Date of birth", expression: "s.date_of_birth", type: "date" },
      age: { label: "Age", expression: "DATE_PART('year', AGE(s.date_of_birth))::int", type: "number" },
      email: { label: "Email", expression: "s.email" },
      hometown: { label: "Hometown", expression: "s.hometown" },
      address: { label: "Address", expression: "s.address" },
      student_status: {
        label: "Status",
        expression: "CASE WHEN arch.archive_kind IS NOT NULL THEN INITCAP(arch.archive_kind) WHEN COALESCE(s.graduated, FALSE) THEN 'Graduated' ELSE 'Active' END",
        join: "archive",
      },
      left_on: { label: "Left on", expression: "arch.left_at", type: "datetime", join: "archive" },
      leaving_reason: { label: "Reason for leaving", expression: "INITCAP(REPLACE(arch.reason, '_', ' '))", join: "archive" },
      portal_account: { label: "Student portal", expression: "CASE WHEN portal.login_email IS NULL THEN 'No' ELSE 'Yes' END", join: "portal" },
      bus_route: { label: "Bus route", expression: "bus.route_name", join: "bus", requires: "transport" },
      bus_stop: { label: "Bus stop", expression: "bus.stop_name", join: "bus", requires: "transport" },
      pickup_time: { label: "Pickup time", expression: "bus.pickup_time", join: "bus", requires: "transport" },
      days_absent: { label: "Absent (this term)", expression: "att.absent", type: "number", join: "attendance", permission: "mark_attendance", requires: "attendance" },
      attendance_rate: { label: "Attendance % (this term)", expression: "ROUND(att.present * 100.0 / NULLIF(att.days, 0), 1)", type: "number", join: "attendance", permission: "mark_attendance", requires: "attendance" },
      fee_balance: { label: "Fee balance", expression: "fees.balance", type: "money", join: "fees", permission: "paygira_org_bills", requires: "fees" },
      ...PARENT_COLUMNS,
      parent_relationship: { label: "Relationship", expression: "parent.parent_relationship", join: "parent", permission: "manage_guardians" },
    },
    criteria: [
      ...studentCriteria({ parentContact: true }),
      classCriterion("s.class_id"),
      selectCriterion("gender", "Gender", "s.gender", distinctOptions("students", "gender")),
      choiceCriterion("status", "Status", [
        { value: "active", label: "Current students", sql: "arch.archive_kind IS NULL AND COALESCE(s.graduated, FALSE) = FALSE" },
        { value: "graduated", label: "Graduated", sql: "arch.archive_kind IS NULL AND COALESCE(s.graduated, FALSE) = TRUE" },
        { value: "left", label: "Withdrew or left", sql: "arch.archive_kind IS NOT NULL" },
        { value: "former", label: "All former students", sql: "(arch.archive_kind IS NOT NULL OR COALESCE(s.graduated, FALSE) = TRUE)" },
      ], { join: "archive" }),
      dateCriterion("Born between", "s.date_of_birth"),
      { ...dateCriterion("Left between", "arch.left_at", "left"), join: "archive" },
      selectCriterion("bus_route", "Bus route", "bus.route_id",
        "SELECT route_id::text AS value, route_name AS label FROM transport_routes WHERE organization_id = $1 ORDER BY route_name LIMIT 200",
        { join: "bus", requires: "transport" }),
      textCriterion("hometown", "Hometown or address", fieldsMatch(["s.hometown", "s.address"])),
      choiceCriterion("portal", "Student portal", [
        { value: "yes", label: "Has an account", sql: "portal.login_email IS NOT NULL" },
        { value: "no", label: "No account", sql: "portal.login_email IS NULL" },
      ], { join: "portal" }),
      choiceCriterion("absences", "Absences this term", [
        { value: "any", label: "Absent at least once", sql: "att.absent > 0" },
        { value: "3plus", label: "Absent 3+ days", sql: "att.absent >= 3" },
        { value: "none", label: "Never absent", sql: "COALESCE(att.absent, 0) = 0" },
      ], { join: "attendance", permission: "mark_attendance", requires: "attendance" }),
      choiceCriterion("fees", "Fees", [
        { value: "owing", label: "Has a balance", sql: "fees.balance > 0" },
        { value: "clear", label: "No balance", sql: "COALESCE(fees.balance, 0) = 0" },
      ], { join: "fees", permission: "paygira_org_bills", requires: "fees" }),
    ],
    async extend(db, organizationId) {
      return { columns: await studentFieldColumns(db, organizationId), criteria: [] };
    },
  },
  enrollments: {
    title: "Admissions & enrollment",
    variant: "Enrollment by term",
    permission: "manage_students",
    requires: "profile",
    organizationExpression: "e.organization_id",
    classExpression: "es.class_id",
    stableOrderExpressions: ["e.enrollment_id", "es.student_id"],
    from: `FROM enrollments e
      JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
      JOIN students s ON s.student_id = es.student_id AND s.organization_id = e.organization_id
      LEFT JOIN classes c ON c.class_id = es.class_id AND c.organization_id = e.organization_id
      LEFT JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
      LEFT JOIN school_years sy ON sy.id = e.school_year_id AND sy.organization_id = e.organization_id`,
    joins: {
      ...STUDENT_JOINS,
      // The placement history row for the class the pupil is in this term (feature class_placements);
      // with no history rows the placement is the whole term.
      placement: `LEFT JOIN LATERAL (
          SELECT p2.start_date AS entered, p2.end_date AS left_on, COALESCE(p2.end_reason, p2.reason) AS why
            FROM class_placements p2
           WHERE p2.organization_id = e.organization_id AND p2.student_id = es.student_id AND p2.term_id = e.term_id AND p2.class_id = es.class_id
           ORDER BY p2.start_date DESC, p2.placement_id DESC LIMIT 1
        ) pl ON TRUE`,
    },
    defaultColumns: ["student_name", "student_id", "class_name", "school_year", "term_name"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      school_year: { label: "School year", expression: "sy.year_label" },
      term_name: { label: "Term", expression: "t.term_name" },
      gender: { label: "Gender", expression: "s.gender" },
      enrolled_on: { label: "Enrolled on", expression: "e.created_at", type: "datetime" },
      entered_class: { label: "Entered class", expression: "COALESCE(pl.entered, t.start_date)", type: "date", join: "placement", requires: "placements", group: "Class history" },
      left_class: { label: "Left class", expression: "pl.left_on", type: "date", join: "placement", requires: "placements", group: "Class history" },
      placement_reason: { label: "Reason", expression: "COALESCE(pl.why, 'Enrolled')", join: "placement", requires: "placements", group: "Class history" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("es.class_id"),
      termCriterion("e.term_id"),
      selectCriterion("school_year", "School year", "e.school_year_id",
        "SELECT id::text AS value, year_label AS label FROM school_years WHERE organization_id = $1 ORDER BY year_label DESC LIMIT 50"),
      dateCriterion("Enrolled between", "e.created_at"),
    ],
    async extend(db, organizationId) {
      return { columns: await studentFieldColumns(db, organizationId), criteria: [] };
    },
  },
  admissions: {
    title: "Admissions & enrollment",
    variant: "Online applications",
    permission: "approve_admissions",
    requires: "website",
    organizationExpression: "p.organization_id",
    classExpression: "p.class_id",
    stableOrderExpressions: ["p.pending_id"],
    from: `FROM pending_students p
      LEFT JOIN classes c ON c.class_id = p.class_id AND c.organization_id = p.organization_id
      LEFT JOIN terms t ON t.term_id = p.term_id AND t.organization_id = p.organization_id`,
    defaultColumns: ["applicant_name", "class_name", "gender", "submitted_at", "status"],
    defaultSort: { key: "submitted_at", dir: "desc" },
    columns: {
      applicant_name: { label: "Applicant", expression: fullName("p") },
      class_name: { label: "Class applied for", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      gender: { label: "Gender", expression: "p.gender" },
      date_of_birth: { label: "Date of birth", expression: "p.date_of_birth", type: "date" },
      email: { label: "Email", expression: "p.email" },
      hometown: { label: "Hometown", expression: "p.hometown" },
      enrollment_type: { label: "Enrollment type", expression: initcap("p.enrollment_type") },
      submitted_at: { label: "Submitted", expression: "p.submitted_at", type: "datetime" },
      status: { label: "Status", expression: initcap("COALESCE(p.status, 'pending')") },
      payment: {
        label: "Payment",
        expression: "CASE WHEN COALESCE(p.payment_pending, FALSE) THEN 'Pending' WHEN COALESCE(p.stripe_payment_verified, FALSE) THEN 'Paid' ELSE '—' END",
      },
    },
    criteria: [
      nameCriterion("search", "Applicant name", fieldsMatch([fullName("p")])),
      textCriterion("email", "Email", fieldsMatch(["p.email"])),
      classCriterion("p.class_id"),
      termCriterion("p.term_id"),
      selectCriterion("status", "Status", "COALESCE(p.status, 'pending')", distinctOptions("pending_students", "COALESCE(status, 'pending')")),
      selectCriterion("gender", "Gender", "p.gender", distinctOptions("pending_students", "gender")),
      dateCriterion("Submitted between", "p.submitted_at"),
    ],
  },
  // Academics
  assessment_results: {
    title: "Assessments",
    variant: "Recorded scores",
    permission: "manage_assessments",
    requires: "assessments",
    organizationExpression: "ar.organization_id",
    classExpression: "ar.class_id",
    stableOrderExpressions: ["ar.student_id", "ar.assessment_id", "ar.subject_id", "ar.category", "ar.choice_label"],
    from: `FROM assessment_results ar
      JOIN students s ON s.student_id = ar.student_id AND s.organization_id = ar.organization_id
      LEFT JOIN classes c ON c.class_id = ar.class_id AND c.organization_id = ar.organization_id
      LEFT JOIN subjects sub ON sub.subject_id = ar.subject_id AND sub.organization_id = ar.organization_id
      LEFT JOIN assessments a ON a.assessment_id = ar.assessment_id AND a.organization_id = ar.organization_id
      LEFT JOIN terms t ON t.term_id = ar.term_id AND t.organization_id = ar.organization_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "class_name", "subject_name", "assessment_name", "score", "percentage"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      subject_name: { label: "Subject", expression: "sub.subject_name" },
      assessment_name: { label: "Assessment", expression: "COALESCE(a.title, ar.title)" },
      category: { label: "Category", expression: "COALESCE(ar.category, a.category)" },
      score: { label: "Score", expression: "ar.score", type: "number" },
      max_score: { label: "Out of", expression: "a.max_score", type: "number" },
      answer: { label: "Answer (Yes / No)", expression: "ar.choice_label", requires: "answers" },
      percentage: { label: "Total %", expression: "ar.total_percentage", type: "number" },
      grade: { label: "Grade", expression: "ar.grade" },
      position: { label: "Position", expression: "ar.position", type: "number" },
      term_name: { label: "Term", expression: "t.term_name" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("ar.class_id"),
      termCriterion("ar.term_id"),
      selectCriterion("subject", "Subject", "sub.subject_name", distinctOptions("subjects", "subject_name", "AND obsolete_at IS NULL")),
      selectCriterion("category", "Category", "COALESCE(ar.category, a.category)", distinctOptions("assessments", "category")),
      textCriterion("assessment", "Assessment name", fieldsMatch(["COALESCE(a.title, ar.title)"])),
      selectCriterion("grade", "Grade", "ar.grade", distinctOptions("assessment_results", "grade")),
      choiceCriterion("score_band", "Total %", [
        { value: "below50", label: "Below 50%", sql: "ar.total_percentage < 50" },
        { value: "50to79", label: "50% – 79%", sql: "ar.total_percentage >= 50 AND ar.total_percentage < 80" },
        { value: "80plus", label: "80% and above", sql: "ar.total_percentage >= 80" },
      ]),
      dateCriterion("Term dates between", "t.start_date"),
    ],
  },
  online_tests: {
    title: "Assessments",
    variant: "Online tests",
    permission: "manage_assessments",
    requires: "assessments",
    organizationExpression: "sa.organization_id",
    classExpression: "sa.class_id",
    stableOrderExpressions: ["sa.attempt_id"],
    from: `FROM student_assessment_attempts sa
      JOIN students s ON s.student_id = sa.student_id AND s.organization_id = sa.organization_id
      LEFT JOIN classes c ON c.class_id = sa.class_id AND c.organization_id = sa.organization_id
      LEFT JOIN assessments a ON a.assessment_id = sa.assessment_id AND a.organization_id = sa.organization_id
      LEFT JOIN assessment_question_sets qs ON qs.question_set_id = sa.question_set_id AND qs.organization_id = sa.organization_id
      LEFT JOIN subjects sub ON sub.subject_id = COALESCE(qs.subject_id, a.subject_id) AND sub.organization_id = sa.organization_id
      LEFT JOIN terms t ON t.term_id = sa.term_id AND t.organization_id = sa.organization_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "class_name", "subject_name", "test_name", "status", "score", "percent"],
    defaultSort: { key: "submitted_at", dir: "desc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      subject_name: { label: "Subject", expression: "sub.subject_name" },
      test_name: { label: "Test", expression: "COALESCE(NULLIF(qs.set_title, ''), a.title)" },
      status: { label: "Status", expression: initcap("sa.status") },
      submitted_at: { label: "Submitted", expression: "sa.submitted_at", type: "datetime" },
      minutes: { label: "Minutes taken", expression: "ROUND(EXTRACT(EPOCH FROM (sa.submitted_at - sa.started_at)) / 60)", type: "number" },
      score: { label: "Score", expression: "sa.score", type: "number" },
      max_score: { label: "Out of", expression: "sa.max_score", type: "number" },
      percent: { label: "Score %", expression: "ROUND(sa.score * 100.0 / NULLIF(sa.max_score, 0), 1)", type: "number" },
      term_name: { label: "Term", expression: "t.term_name" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("sa.class_id"),
      termCriterion("sa.term_id"),
      selectCriterion("subject", "Subject", "sub.subject_name", distinctOptions("subjects", "subject_name", "AND obsolete_at IS NULL")),
      selectCriterion("status", "Status", "sa.status", distinctOptions("student_assessment_attempts", "status")),
      textCriterion("test", "Test name", fieldsMatch(["qs.set_title", "a.title"])),
      dateCriterion("Submitted between", "sa.submitted_at"),
    ],
  },
  // Merit sheet: totals of recorded scores per subject, ranked within each
  // class and term, graded with the class's grading scale (Report Settings).
  merit_ranking: {
    title: "Merit sheet",
    currentTermByDefault: true,
    variant: "Class ranking",
    permission: "manage_reports",
    requires: "merit",
    organizationExpression: "m.organization_id",
    classExpression: "m.class_id",
    defaultCriteria: ["class", "term", "scale"],
    stableOrderExpressions: ["m.student_id"],
    from: (bind, criteria) => `FROM (
        SELECT g.*,
               RANK() OVER (PARTITION BY g.class_id, g.term_id ORDER BY ROUND(g.total * 100.0 / NULLIF(g.max_total, 0), 2) DESC NULLS LAST) AS position,
               COUNT(*) OVER (PARTITION BY g.class_id, g.term_id) AS class_size
          FROM (
            SELECT ss.organization_id, ss.student_id, ss.class_id, ss.term_id,
                   COUNT(*) AS subjects, SUM(ss.total) AS total, SUM(ss.max_total) AS max_total,
                   JSONB_OBJECT_AGG(ss.subject_name, ss.total) AS subject_totals,
                   (ARRAY_AGG(ss.subject_name ORDER BY ss.total / NULLIF(ss.max_total, 0) DESC NULLS LAST))[1] AS best_subject,
                   (ARRAY_AGG(ss.subject_name ORDER BY ss.total / NULLIF(ss.max_total, 0) ASC NULLS LAST))[1] AS weakest_subject,
                   JSONB_OBJECT_AGG(ss.subject_name, ss.subject_grade) AS subject_grades,
                   SUM(ss.grade_number) FILTER (WHERE ss.pick <= 6) AS aggregate,
                   SUM(ss.total) FILTER (WHERE ss.pick <= 6) AS best_six_total
              FROM (
                -- Each subject's grade from the class's grade scale, and the "best six" as a WAEC/BECE
                -- aggregate counts them: the core subjects (English, Mathematics, Science, Social Studies)
                -- and then the best grades of the rest (a tie goes to the higher score), six in all.
                SELECT sg.*, ROW_NUMBER() OVER (PARTITION BY sg.student_id, sg.class_id, sg.term_id
                         ORDER BY sg.core DESC, sg.grade_number ASC NULLS LAST, sg.total DESC NULLS LAST, sg.subject_name) AS pick
                  FROM (
                    SELECT ss.*, sband.grade AS subject_grade,
                           CASE WHEN sband.grade ~ '^[0-9]+([.][0-9]+)?$' THEN sband.grade::numeric END AS grade_number,
                           (ss.subject_name ~* '(^|[^a-z])(english|math(s|ematics)?|social stud(y|ies)|(integrated |general )?science)([^a-z]|$)'
                            AND ss.subject_name !~* 'computer|computing') AS core
                      FROM ${subjectTotals(bind, criteria)}
                      ${gradeBand("ss", "ROUND(ss.total * 100.0 / NULLIF(ss.max_total, 0), 2)").replace(") band ON TRUE", ") sband ON TRUE")}
                  ) sg
              ) ss
             GROUP BY ss.organization_id, ss.student_id, ss.class_id, ss.term_id
          ) g
      ) m
      JOIN students s ON s.student_id = m.student_id AND s.organization_id = m.organization_id
      LEFT JOIN classes c ON c.class_id = m.class_id AND c.organization_id = m.organization_id
      LEFT JOIN terms t ON t.term_id = m.term_id AND t.organization_id = m.organization_id
      LEFT JOIN school_years sy ON sy.id = t.school_year_id AND sy.organization_id = t.organization_id
      LEFT JOIN student_reports srp ON srp.organization_id = m.organization_id AND srp.class_id = m.class_id
        AND srp.term_id = m.term_id AND srp.student_id = m.student_id
      LEFT JOIN classes pc ON pc.class_id = srp.promotion_class_id AND pc.organization_id = m.organization_id
      ${gradeBand("m", "ROUND(m.total * 100.0 / NULLIF(m.max_total, 0), 2)")}`,
    joins: STUDENT_JOINS,
    defaultColumns: ["position", "student_name", "student_id", "class_name", "total", "average", "percentage", "overall_grade", "remark"],
    defaultSort: { key: "position", dir: "asc" },
    columns: {
      row_no: { label: "No", expression: `ROW_NUMBER() OVER (ORDER BY ${STUDENT_NAME_SURNAME_FIRST}, m.student_id)`, type: "number", total: "none", rowNumber: true },
      position: { label: "Position", expression: "m.position", type: "number" },
      class_size: { label: "Class size", expression: "m.class_size", type: "number" },
      ...STUDENT_COLUMNS,
      name_surname_first: { label: "Name (surname first)", expression: STUDENT_NAME_SURNAME_FIRST },
      aggregate: { label: "Aggregate (best six grades)", expression: "m.aggregate", type: "number", total: "none" },
      best_six_total: { label: "Total of best six", expression: "ROUND(m.best_six_total, 2)", type: "number" },
      gender: { label: "Gender", expression: "s.gender" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      total: { label: "Total score", expression: "ROUND(m.total, 2)", type: "number" },
      max_total: { label: "Out of", expression: "ROUND(m.max_total, 2)", type: "number" },
      average: { label: "Average", expression: "ROUND(m.total / NULLIF(m.subjects, 0), 2)", type: "number" },
      percentage: { label: "Percentage", expression: "ROUND(m.total * 100.0 / NULLIF(m.max_total, 0), 2)", type: "number" },
      overall_grade: { label: "Overall grade", expression: "band.grade" },
      remark: { label: "Grade remark", expression: "band.remark" },
      best_subject: { label: "Best subject", expression: "m.best_subject" },
      weakest_subject: { label: "Weakest subject", expression: "m.weakest_subject" },
      teacher_remark: { label: "Teacher's remark", expression: "NULLIF(TRIM(srp.teacher_remarks), '')" },
      conduct: { label: "Conduct", expression: "NULLIF(TRIM(srp.conduct_remarks), '')" },
      attitude: { label: "Attitude", expression: "NULLIF(TRIM(srp.attitude_remarks), '')" },
      interest: { label: "Interest", expression: "NULLIF(TRIM(srp.interest_remarks), '')" },
      promotion_status: { label: "Promotion", expression: initcap("NULLIF(TRIM(srp.promotion_status), '')") },
      promoted_to: { label: "Promoted to", expression: "pc.class_name" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      classCriterion("m.class_id"),
      termCriterion("m.term_id"),
      scaleCriterion(),
      ...countedCriteria(true),
      ...studentCriteria(),
      selectCriterion("gender", "Gender", "s.gender", distinctOptions("students", "gender")),
      selectCriterion("grade", "Overall grade", "band.grade",
        "SELECT DISTINCT TRIM(grade_label) AS value, TRIM(grade_label) AS label FROM score_remarks WHERE organization_id = $1 AND NULLIF(TRIM(grade_label), '') IS NOT NULL ORDER BY 1 LIMIT 100"),
      selectCriterion("remark", "Grade remark", "band.remark",
        "SELECT DISTINCT TRIM(remark) AS value, TRIM(remark) AS label FROM score_remarks WHERE organization_id = $1 AND NULLIF(TRIM(remark), '') IS NOT NULL ORDER BY 1 LIMIT 100"),
      choiceCriterion("position", "Position", [
        { value: "top3", label: "Top 3", sql: "m.position <= 3" },
        { value: "top5", label: "Top 5", sql: "m.position <= 5" },
        { value: "top10", label: "Top 10", sql: "m.position <= 10" },
        { value: "bottom5", label: "Bottom 5", sql: "m.position > m.class_size - 5" },
      ]),
      choiceCriterion("percentage", "Percentage", [
        { value: "below50", label: "Below 50%", sql: "m.total * 100.0 / NULLIF(m.max_total, 0) < 50" },
        { value: "50to69", label: "50% – 69%", sql: "m.total * 100.0 / NULLIF(m.max_total, 0) >= 50 AND m.total * 100.0 / NULLIF(m.max_total, 0) < 70" },
        { value: "70to84", label: "70% – 84%", sql: "m.total * 100.0 / NULLIF(m.max_total, 0) >= 70 AND m.total * 100.0 / NULLIF(m.max_total, 0) < 85" },
        { value: "85plus", label: "85% and above", sql: "m.total * 100.0 / NULLIF(m.max_total, 0) >= 85" },
      ]),
      selectCriterion("promotion", "Promotion", "srp.promotion_status", distinctOptions("student_reports", "promotion_status")),
      selectCriterion("conduct", "Conduct", "srp.conduct_remarks", distinctOptions("student_reports", "conduct_remarks")),
      selectCriterion("attitude", "Attitude", "srp.attitude_remarks", distinctOptions("student_reports", "attitude_remarks")),
      selectCriterion("interest", "Interest", "srp.interest_remarks", distinctOptions("student_reports", "interest_remarks")),
      textCriterion("teacher_remark", "Teacher's remark", fieldsMatch(["srp.teacher_remarks"])),
    ],
    // Each subject as its own column, and the school's own remark types.
    async extend(db, organizationId) {
      const [subjects, remarkTypes] = await Promise.all([
        db.query(`SELECT DISTINCT TRIM(subject_name) AS name FROM subjects
                   WHERE organization_id = $1 AND obsolete_at IS NULL AND NULLIF(TRIM(subject_name), '') IS NOT NULL
                   ORDER BY 1 LIMIT 150`, [organizationId]),
        customRemarkTypes(db, organizationId),
      ]);
      const columns = {};
      const criteria = [];
      remarkTypes.forEach((type) => {
        const expression = `NULLIF(TRIM(srp.custom_remarks_json ->> ${sqlText(type.type_key)}), '')`;
        columns[`remark_${type.id}`] = { label: type.label, expression };
        criteria.push(textCriterion(`remark_${type.id}`, type.label, fieldsMatch([expression])));
      });
      subjects.rows.forEach(({ name }) => {
        columns[`subject_${shortHash(name)}`] = { label: name, expression: `ROUND((m.subject_totals ->> ${sqlText(name)})::numeric, 2)`, type: "number", group: "Subject scores" };
        // The subject's grade on the class's grade scale, to sit beside its score: headed just "Grade"
        // on the results and in exports, named with its subject in the column list.
        columns[`subjectgrade_${shortHash(name)}`] = { label: `${name} grade`, heading: "Grade", align: "center", expression: `(m.subject_grades ->> ${sqlText(name)})`, group: "Subject grades" };
      });
      return { columns, criteria };
    },
  },
  merit_subjects: {
    title: "Merit sheet",
    currentTermByDefault: true,
    variant: "By subject",
    permission: "manage_reports",
    requires: "merit",
    organizationExpression: "ss.organization_id",
    classExpression: "ss.class_id",
    defaultCriteria: ["class", "term", "scale"],
    stableOrderExpressions: ["ss.student_id", "ss.subject_id"],
    from: (bind, criteria) => `FROM ${subjectTotals(bind, criteria)}
      JOIN students s ON s.student_id = ss.student_id AND s.organization_id = ss.organization_id
      LEFT JOIN classes c ON c.class_id = ss.class_id AND c.organization_id = ss.organization_id
      LEFT JOIN terms t ON t.term_id = ss.term_id AND t.organization_id = ss.organization_id
      -- Saved report-card positions hold for the normal calculation only; with
      -- scaling or chosen assessments/categories the position comes from these scores.
      LEFT JOIN student_term_positions stp ON stp.organization_id = ss.organization_id AND stp.student_id = ss.student_id
        AND stp.subject_id = ss.subject_id AND stp.term_id = ss.term_id
        AND ${scaleValue(criteria.scale) || criteria.assessments || criteria.categories ? "FALSE" : "TRUE"}
      ${gradeBand("ss", "ROUND(ss.total * 100.0 / NULLIF(ss.max_total, 0), 2)")}`,
    joins: STUDENT_JOINS,
    defaultColumns: ["subject_name", "subject_position", "student_name", "class_name", "total", "max_total", "percentage", "grade", "remark"],
    defaultSort: { key: "subject_name", dir: "asc" },
    columns: {
      subject_name: { label: "Subject", expression: "ss.subject_name" },
      subject_position: { label: "Position in subject", expression: "COALESCE(stp.position, ss.subject_rank)", type: "number" },
      ...STUDENT_COLUMNS,
      gender: { label: "Gender", expression: "s.gender" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      total: { label: "Subject total", expression: "ROUND(ss.total, 2)", type: "number" },
      max_total: { label: "Out of", expression: "ROUND(ss.max_total, 2)", type: "number" },
      percentage: { label: "Percentage", expression: "ROUND(ss.total * 100.0 / NULLIF(ss.max_total, 0), 2)", type: "number" },
      grade: { label: "Grade", expression: "band.grade" },
      remark: { label: "Grade remark", expression: "band.remark" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      classCriterion("ss.class_id"),
      termCriterion("ss.term_id"),
      scaleCriterion(),
      ...countedCriteria(false),
      ...studentCriteria(),
      selectCriterion("subject", "Subject", "ss.subject_name",
        "SELECT DISTINCT TRIM(subject_name) AS value, TRIM(subject_name) AS label FROM subjects WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY 1 LIMIT 150"),
      selectCriterion("grade", "Grade", "band.grade",
        "SELECT DISTINCT TRIM(grade_label) AS value, TRIM(grade_label) AS label FROM score_remarks WHERE organization_id = $1 AND NULLIF(TRIM(grade_label), '') IS NOT NULL ORDER BY 1 LIMIT 100"),
      selectCriterion("remark", "Grade remark", "band.remark",
        "SELECT DISTINCT TRIM(remark) AS value, TRIM(remark) AS label FROM score_remarks WHERE organization_id = $1 AND NULLIF(TRIM(remark), '') IS NOT NULL ORDER BY 1 LIMIT 100"),
      choiceCriterion("position", "Position in subject", [
        { value: "top3", label: "Top 3", sql: "COALESCE(stp.position, ss.subject_rank) <= 3" },
        { value: "top5", label: "Top 5", sql: "COALESCE(stp.position, ss.subject_rank) <= 5" },
        { value: "top10", label: "Top 10", sql: "COALESCE(stp.position, ss.subject_rank) <= 10" },
      ]),
      choiceCriterion("percentage", "Percentage", [
        { value: "below50", label: "Below 50%", sql: "ss.total * 100.0 / NULLIF(ss.max_total, 0) < 50" },
        { value: "50to69", label: "50% – 69%", sql: "ss.total * 100.0 / NULLIF(ss.max_total, 0) >= 50 AND ss.total * 100.0 / NULLIF(ss.max_total, 0) < 70" },
        { value: "70to84", label: "70% – 84%", sql: "ss.total * 100.0 / NULLIF(ss.max_total, 0) >= 70 AND ss.total * 100.0 / NULLIF(ss.max_total, 0) < 85" },
        { value: "85plus", label: "85% and above", sql: "ss.total * 100.0 / NULLIF(ss.max_total, 0) >= 85" },
      ]),
    ],
    // A score column for each assessment category the school uses (e.g. Class work, Exams).
    async extend(db, organizationId) {
      const categories = await db.query(
        `SELECT DISTINCT COALESCE(NULLIF(TRIM(category), ''), 'Other') AS name FROM assessments
          WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY 1 LIMIT 50`,
        [organizationId]
      );
      const columns = {};
      categories.rows.forEach(({ name }) => {
        columns[`category_${shortHash(name)}`] = { label: name, expression: `ROUND((ss.categories ->> ${sqlText(name)})::numeric, 2)`, type: "number", group: "Category scores" };
      });
      return { columns, criteria: [] };
    },
  },

  // Attendance
  attendance: {
    title: "Attendance",
    variant: "Each mark",
    permission: "mark_attendance",
    requires: "attendance",
    organizationExpression: "ar.organization_id",
    classExpression: "ar.class_id",
    stableOrderExpressions: ["ar.student_id", "ar.class_id"],
    from: `FROM attendance_records ar
      JOIN students s ON s.student_id = ar.student_id AND s.organization_id = ar.organization_id
      LEFT JOIN classes c ON c.class_id = ar.class_id AND c.organization_id = ar.organization_id
      LEFT JOIN terms t ON t.term_id = ar.term_id AND t.organization_id = ar.organization_id
      LEFT JOIN users mu ON mu.user_id = ar.marked_by`,
    joins: STUDENT_JOINS,
    defaultColumns: ["date", "student_name", "class_name", "status"],
    defaultSort: { key: "date", dir: "desc" },
    columns: {
      date: { label: "Date", expression: "ar.date", type: "date" },
      weekday: { label: "Day", expression: "TRIM(TO_CHAR(ar.date, 'Day'))" },
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      status: { label: "Status", expression: "ar.status::text" },
      term_name: { label: "Term", expression: "t.term_name" },
      marked_by: { label: "Marked by", expression: fullName("mu") },
      // The mark as it stands was saved then (a change updates it); first marked is the first save.
      marked_at: { label: "Marked at", expression: "COALESCE(ar.updated_at, ar.marked_at)", type: "datetime" },
      first_marked: { label: "First marked", expression: "ar.marked_at", type: "datetime" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("ar.class_id"),
      termCriterion("ar.term_id"),
      selectCriterion("status", "Status", "ar.status", distinctOptions("attendance_records", "status")),
      nameCriterion("marked_by", "Marked by", fieldsMatch([fullName("mu")])),
      dateCriterion("Date between", "ar.date"),
    ],
  },
  attendance_summary: {
    title: "Attendance",
    variant: "Per student",
    permission: "mark_attendance",
    requires: "attendance",
    organizationExpression: "x.organization_id",
    classExpression: "x.class_id",
    stableOrderExpressions: ["x.student_id", "x.class_id", "x.term_id"],
    from: (bind, criteria, columns = []) => `FROM ${attendanceRollup("student_id, class_id, term_id", bind, criteria)}
      JOIN students s ON s.student_id = x.student_id AND s.organization_id = x.organization_id
      LEFT JOIN classes c ON c.class_id = x.class_id AND c.organization_id = x.organization_id
      LEFT JOIN terms t ON t.term_id = x.term_id AND t.organization_id = x.organization_id
      ${columns.some((key) => SCHOOL_DAY_COLUMNS.includes(key)) ? schoolDaysJoin(bind, criteria) : ""}`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "class_name", "term_name", "days", "present", "absent", "rate"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      days: { label: "Days marked", expression: "x.days", type: "number" },
      present: { label: "Present", expression: "x.present", type: "number" },
      absent: { label: "Absent", expression: "x.absent", type: "number" },
      rate: { label: "Attendance %", expression: "ROUND(x.present * 100.0 / NULLIF(x.days, 0), 1)", type: "number" },
      // The page's "Overall": days present on school days out of the term's school days so far.
      school_days: { label: "School days", expression: "COALESCE(CARDINALITY(sd.days), 0)", type: "number", requires: "attendanceCalendar" },
      school_present: { label: "Present on school days", expression: "COALESCE(sp.present, 0)", type: "number", requires: "attendanceCalendar" },
      school_rate: { label: "Attendance % of school days", expression: "ROUND(sp.present * 100.0 / NULLIF(CARDINALITY(sd.days), 0), 1)", type: "number", requires: "attendanceCalendar" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("x.class_id"),
      termCriterion("x.term_id"),
      { ...dateCriterion("Dates between", "date"), where: () => null, inFrom: true },
      choiceCriterion("rate", "Attendance rate", [
        { value: "below75", label: "Below 75%", sql: "x.present * 100.0 / NULLIF(x.days, 0) < 75" },
        { value: "below90", label: "Below 90%", sql: "x.present * 100.0 / NULLIF(x.days, 0) < 90" },
        { value: "90plus", label: "90% or higher", sql: "x.present * 100.0 / NULLIF(x.days, 0) >= 90" },
      ]),
      choiceCriterion("absent", "Days absent", [
        { value: "any", label: "1 or more", sql: "x.absent > 0" },
        { value: "3plus", label: "3 or more", sql: "x.absent >= 3" },
        { value: "5plus", label: "5 or more", sql: "x.absent >= 5" },
      ]),
    ],
  },
  class_attendance: {
    title: "Attendance",
    variant: "Per class & day",
    permission: "mark_attendance",
    requires: "attendance",
    organizationExpression: "x.organization_id",
    classExpression: "x.class_id",
    stableOrderExpressions: ["x.class_id"],
    from: (bind, criteria) => `FROM ${attendanceRollup("class_id, term_id, date", bind, criteria)}
      LEFT JOIN classes c ON c.class_id = x.class_id AND c.organization_id = x.organization_id
      LEFT JOIN terms t ON t.term_id = x.term_id AND t.organization_id = x.organization_id`,
    defaultColumns: ["date", "class_name", "days", "present", "absent", "rate"],
    defaultSort: { key: "date", dir: "desc" },
    columns: {
      date: { label: "Date", expression: "x.date", type: "date" },
      weekday: { label: "Day", expression: "TRIM(TO_CHAR(x.date, 'Day'))" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      days: { label: "Students marked", expression: "x.days", type: "number" },
      present: { label: "Present", expression: "x.present", type: "number" },
      absent: { label: "Absent", expression: "x.absent", type: "number" },
      rate: { label: "Attendance %", expression: "ROUND(x.present * 100.0 / NULLIF(x.days, 0), 1)", type: "number" },
    },
    criteria: [
      classCriterion("x.class_id"),
      termCriterion("x.term_id"),
      { ...dateCriterion("Date between", "date"), where: () => null, inFrom: true },
      choiceCriterion("rate", "Attendance rate", [
        { value: "below90", label: "Below 90%", sql: "x.present * 100.0 / NULLIF(x.days, 0) < 90" },
        { value: "full", label: "Everyone present", sql: "x.absent = 0" },
      ]),
    ],
  },

  // Lunch, in the Attendance entry beside the marks it is taken with.
  lunch: {
    title: "Attendance",
    variant: "Lunch each day",
    permission: "mark_attendance",
    requires: "lunch",
    organizationExpression: "cl.organization_id",
    classExpression: "cl.class_id",
    stableOrderExpressions: ["cl.lunch_id"],
    from: `FROM class_lunch cl
      JOIN students s ON s.student_id = cl.student_id AND s.organization_id = cl.organization_id
      LEFT JOIN classes c ON c.class_id = cl.class_id AND c.organization_id = cl.organization_id
      LEFT JOIN terms t ON t.term_id = cl.term_id AND t.organization_id = cl.organization_id
      LEFT JOIN users mu ON mu.user_id = cl.marked_by AND mu.organization_id = cl.organization_id
      LEFT JOIN organizations mo ON mo.organization_id = cl.organization_id AND cl.marked_by = cl.organization_id AND mu.user_id IS NULL`,
    joins: {
      ...STUDENT_JOINS,
      // The day's attendance mark beside its lunch.
      day_mark: `LEFT JOIN LATERAL (
          SELECT a2.status::text AS status FROM attendance_records a2
           WHERE a2.organization_id = cl.organization_id AND a2.student_id = cl.student_id AND a2.date = cl.lunch_date
           ORDER BY (a2.term_id = cl.term_id) DESC NULLS LAST
           LIMIT 1
        ) dm ON TRUE`,
    },
    defaultColumns: ["date", "student_name", "class_name", "had_lunch"],
    defaultSort: { key: "date", dir: "desc" },
    columns: {
      date: { label: "Date", expression: "cl.lunch_date", type: "date" },
      weekday: { label: "Day", expression: "TRIM(TO_CHAR(cl.lunch_date, 'Day'))" },
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      had_lunch: { label: "Had lunch", expression: "CASE WHEN cl.had_lunch THEN 'Yes' ELSE 'No' END" },
      attendance_status: { label: "Attendance that day", expression: "dm.status", join: "day_mark" },
      term_name: { label: "Term", expression: "t.term_name" },
      marked_by: { label: "Marked by", expression: LUNCH_MARKED_BY },
      marked_at: { label: "Marked at", expression: "COALESCE(cl.updated_at, cl.marked_at)", type: "datetime" },
      first_marked: { label: "First marked", expression: "cl.marked_at", type: "datetime" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("cl.class_id"),
      termCriterion("cl.term_id"),
      choiceCriterion("had_lunch", "Had lunch", [
        { value: "yes", label: "Had lunch", sql: "cl.had_lunch" },
        { value: "no", label: "No lunch", sql: "NOT cl.had_lunch" },
      ]),
      nameCriterion("marked_by", "Marked by", fieldsMatch([LUNCH_MARKED_BY])),
      dateCriterion("Date between", "cl.lunch_date"),
    ],
  },
  lunch_summary: {
    title: "Attendance",
    variant: "Lunch per student",
    permission: "mark_attendance",
    requires: "lunch",
    organizationExpression: "x.organization_id",
    classExpression: "x.class_id",
    stableOrderExpressions: ["x.student_id", "x.class_id", "x.term_id"],
    from: (bind, criteria) => `FROM ${lunchRollup(["student_id", "class_id", "term_id"], bind, criteria, { classDays: true })}
      JOIN students s ON s.student_id = x.student_id AND s.organization_id = x.organization_id
      LEFT JOIN classes c ON c.class_id = x.class_id AND c.organization_id = x.organization_id
      LEFT JOIN terms t ON t.term_id = x.term_id AND t.organization_id = x.organization_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "class_name", "term_name", "class_days", "had", "without", "rate"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      class_days: { label: "Days lunch was taken", expression: "x.class_days", type: "number" },
      had: { label: "Days with lunch", expression: "x.had", type: "number" },
      without: { label: "Days without lunch", expression: "x.without", type: "number" },
      not_recorded: { label: "Not recorded", expression: "GREATEST(x.class_days - x.recorded, 0)", type: "number" },
      rate: { label: "Lunch %", expression: "ROUND(x.had * 100.0 / NULLIF(x.class_days, 0), 1)", type: "number" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("x.class_id"),
      termCriterion("x.term_id"),
      { ...dateCriterion("Dates between", "lunch_date"), where: () => null, inFrom: true },
      choiceCriterion("without", "Days without lunch", [
        { value: "any", label: "1 or more", sql: "x.without > 0" },
        { value: "3plus", label: "3 or more", sql: "x.without >= 3" },
        { value: "none", label: "None", sql: "x.without = 0" },
      ]),
      choiceCriterion("rate", "Lunch rate", [
        { value: "below50", label: "Below 50%", sql: "x.had * 100.0 / NULLIF(x.class_days, 0) < 50" },
        { value: "below90", label: "Below 90%", sql: "x.had * 100.0 / NULLIF(x.class_days, 0) < 90" },
        { value: "90plus", label: "90% or higher", sql: "x.had * 100.0 / NULLIF(x.class_days, 0) >= 90" },
      ]),
    ],
  },
  class_lunch: {
    title: "Attendance",
    variant: "Lunch per class & day",
    permission: "mark_attendance",
    requires: "lunch",
    organizationExpression: "x.organization_id",
    classExpression: "x.class_id",
    stableOrderExpressions: ["x.class_id", "x.term_id"],
    from: (bind, criteria) => `FROM ${lunchRollup(["class_id", "term_id", "lunch_date"], bind, criteria)}
      LEFT JOIN classes c ON c.class_id = x.class_id AND c.organization_id = x.organization_id
      LEFT JOIN terms t ON t.term_id = x.term_id AND t.organization_id = x.organization_id`,
    defaultColumns: ["date", "class_name", "recorded", "had", "without"],
    defaultSort: { key: "date", dir: "desc" },
    columns: {
      date: { label: "Date", expression: "x.lunch_date", type: "date" },
      weekday: { label: "Day", expression: "TRIM(TO_CHAR(x.lunch_date, 'Day'))" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      recorded: { label: "Students recorded", expression: "x.recorded", type: "number" },
      had: { label: "Had lunch", expression: "x.had", type: "number" },
      without: { label: "No lunch", expression: "x.without", type: "number" },
      rate: { label: "Lunch %", expression: "ROUND(x.had * 100.0 / NULLIF(x.recorded, 0), 1)", type: "number" },
    },
    criteria: [
      classCriterion("x.class_id"),
      termCriterion("x.term_id"),
      { ...dateCriterion("Date between", "lunch_date"), where: () => null, inFrom: true },
      choiceCriterion("without", "No lunch", [
        { value: "any", label: "Someone had no lunch", sql: "x.without > 0" },
        { value: "none", label: "Everyone had lunch", sql: "x.without = 0" },
      ]),
    ],
  },

  // Parents & messages
  parents: {
    title: "Parents & guardians",
    variant: "Parents & guardians",
    permission: "manage_guardians",
    requires: "profile",
    organizationExpression: "gp.organization_id",
    classExpression: null,
    stableOrderExpressions: ["gp.guardian_id"],
    from: `FROM guardian_profiles gp
      LEFT JOIN LATERAL (
        SELECT STRING_AGG(DISTINCT TRIM(CONCAT_WS(' ', s.first_name, s.last_name)), '; ') AS children,
               STRING_AGG(DISTINCT c.class_name, '; ') AS classes,
               STRING_AGG(DISTINCT NULLIF(TRIM(gs.relationship), ''), '; ') AS relationship,
               COUNT(DISTINCT s.student_id) AS child_count
          FROM guardian_students gs
          JOIN students s ON s.student_id = gs.student_id AND s.organization_id = gp.organization_id
          LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
         WHERE gs.guardian_id = gp.guardian_id
      ) kids ON TRUE
      LEFT JOIN LATERAL (
        SELECT ga.login_email, ga.login_phone FROM guardian_accounts ga
         WHERE ga.guardian_id = gp.guardian_id AND ga.organization_id = gp.organization_id
         LIMIT 1
      ) portal ON TRUE`,
    defaultColumns: ["parent_name", "phone", "email", "children", "portal_account"],
    defaultSort: { key: "parent_name", dir: "asc" },
    columns: {
      parent_name: { label: "Parent / guardian", expression: fullName("gp") },
      parent_id: { label: "Parent ID", expression: "gp.guardian_id::text" },
      first_name: { label: "First name", expression: "gp.first_name" },
      last_name: { label: "Last name", expression: "gp.last_name" },
      date_of_birth: { label: "Date of birth", expression: "gp.date_of_birth", type: "date" },
      phone: { label: "Phone", expression: "gp.phone" },
      email: { label: "Email", expression: "gp.email" },
      address: { label: "Address", expression: "gp.address" },
      hometown: { label: "Hometown", expression: "gp.hometown" },
      relationship: { label: "Relationship", expression: "kids.relationship" },
      children: { label: "Children", expression: "kids.children" },
      classes: { label: "Children's classes", expression: "kids.classes" },
      child_count: { label: "No. of children", expression: "kids.child_count", type: "number" },
      portal_account: {
        label: "Parent portal",
        expression: "CASE WHEN portal.login_email IS NULL AND portal.login_phone IS NULL THEN 'No' ELSE 'Yes' END",
      },
      portal_login: { label: "Portal login", expression: "COALESCE(portal.login_email, portal.login_phone)" },
      created_at: { label: "Added", expression: "gp.created_at", type: "datetime" },
    },
    criteria: [
      nameCriterion("search", "Parent name", fieldsMatch([fullName("gp"), "CONCAT_WS(' ', gp.last_name, gp.first_name)"])),
      idCriterion("parent_id", "Parent ID", (ids) => `gp.guardian_id = ANY(${ids}::int[])`),
      textCriterion("contact", "Phone or email", fieldsMatch(["gp.phone", "gp.email"])),
      textCriterion("address", "Address", fieldsMatch(["gp.address"])),
      textCriterion("hometown", "Hometown", fieldsMatch(["gp.hometown"])),
      textCriterion("relationship", "Relationship", fieldsMatch(["kids.relationship"])),
      birthMonthCriterion("gp.date_of_birth"),
      nameCriterion("child", "Child's name", fieldsMatch(["kids.children"])),
      textCriterion("child_id", "Child's student ID", (like) => `EXISTS (
          SELECT 1 FROM guardian_students gs3 JOIN students s ON s.student_id = gs3.student_id AND s.organization_id = gp.organization_id
           WHERE gs3.guardian_id = gp.guardian_id AND ${STUDENT_ID} ILIKE ${like})`),
      choiceCriterion("child_count", "No. of children", [
        { value: "1", label: "1 child", sql: "kids.child_count = 1" },
        { value: "2", label: "2 children", sql: "kids.child_count = 2" },
        { value: "3plus", label: "3 or more", sql: "kids.child_count >= 3" },
        { value: "0", label: "No children linked", sql: "COALESCE(kids.child_count, 0) = 0" },
      ]),
      {
        key: "class",
        label: "Child's class",
        type: "class",
        where: (bind, value) => `EXISTS (
          SELECT 1 FROM guardian_students gs2
            JOIN students s2 ON s2.student_id = gs2.student_id AND s2.organization_id = gp.organization_id
           WHERE gs2.guardian_id = gp.guardian_id AND s2.class_id = ANY(${bind(value)}::int[]))`,
      },
      choiceCriterion("portal", "Parent portal", [
        { value: "yes", label: "Has an account", sql: "(portal.login_email IS NOT NULL OR portal.login_phone IS NOT NULL)" },
        { value: "no", label: "No account", sql: "(portal.login_email IS NULL AND portal.login_phone IS NULL)" },
      ]),
      choiceCriterion("contact_missing", "Missing details", [
        { value: "no_email", label: "No email", sql: "COALESCE(TRIM(gp.email), '') = ''" },
        { value: "no_phone", label: "No phone", sql: "COALESCE(TRIM(gp.phone), '') = ''" },
      ]),
      dateCriterion("Added between", "gp.created_at"),
    ],
  },
  parent_messages: {
    title: "Parent messages",
    variant: "Parent messages",
    permission: "manage_guardians",
    requires: "profile",
    organizationExpression: "gr.organization_id",
    classExpression: "s.class_id",
    baseWhere: "gr.deleted_at IS NULL",
    stableOrderExpressions: ["gr.report_id"],
    from: `FROM guardian_reports gr
      LEFT JOIN guardian_profiles gp ON gp.guardian_id = gr.guardian_id AND gp.organization_id = gr.organization_id
      LEFT JOIN students s ON s.student_id = gr.student_id AND s.organization_id = gr.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS replies, MAX(created_at) AS last_reply_at,
               STRING_AGG(DISTINCT rr.sender_name, '; ') FILTER (WHERE rr.sender_type <> 'guardian') AS staff_repliers
          FROM guardian_report_replies rr WHERE rr.report_id = gr.report_id
      ) rep ON TRUE`,
    defaultColumns: ["created_at", "parent_name", "student_name", "subject", "status", "replies"],
    defaultSort: { key: "created_at", dir: "desc" },
    columns: {
      created_at: { label: "Received", expression: "gr.created_at", type: "datetime" },
      parent_name: { label: "Parent", expression: fullName("gp") },
      parent_phone: { label: "Parent phone", expression: "gp.phone" },
      student_name: { label: "Student", expression: STUDENT_NAME },
      class_name: { label: "Class", expression: "c.class_name" },
      subject: { label: "Subject", expression: "gr.subject" },
      message: { label: "Message", expression: "gr.message" },
      report_type: { label: "Type", expression: initcap("gr.report_type") },
      priority: { label: "Priority", expression: initcap("gr.priority") },
      status: { label: "Status", expression: initcap("gr.status") },
      replies: { label: "Replies", expression: "rep.replies", type: "number" },
      staff_repliers: { label: "Answered by", expression: "rep.staff_repliers" },
      last_reply_at: { label: "Last reply", expression: "rep.last_reply_at", type: "datetime" },
      resolved_at: { label: "Resolved", expression: "gr.resolved_at", type: "datetime" },
    },
    criteria: [
      textCriterion("search", "Subject or message", fieldsMatch(["gr.subject", "gr.message"])),
      nameCriterion("parent", "Parent name", fieldsMatch([fullName("gp")])),
      nameCriterion("student", "Student name", fieldsMatch([STUDENT_NAME])),
      classCriterion("s.class_id"),
      selectCriterion("status", "Status", "gr.status", distinctOptions("guardian_reports", "status")),
      selectCriterion("priority", "Priority", "gr.priority", distinctOptions("guardian_reports", "priority")),
      choiceCriterion("answered", "Replies", [
        { value: "none", label: "Not answered yet", sql: "COALESCE(rep.replies, 0) = 0" },
        { value: "some", label: "Has replies", sql: "rep.replies > 0" },
      ]),
      dateCriterion("Received between", "gr.created_at"),
    ],
  },
  message_delivery: {
    title: "Messages sent",
    variant: "Sent",
    permission: "mailroom",
    organizationExpression: "d.organization_id",
    classExpression: "d.class_id",
    stableOrderExpressions: ["d.id"],
    from: `FROM delivery_audit_history d
      LEFT JOIN classes c ON c.class_id = d.class_id AND c.organization_id = d.organization_id
      LEFT JOIN terms t ON t.term_id = d.term_id AND t.organization_id = d.organization_id`,
    defaultColumns: ["created_at", "channel", "activity", "recipients", "status"],
    defaultSort: { key: "created_at", dir: "desc" },
    columns: {
      created_at: { label: "Date", expression: "d.created_at", type: "datetime" },
      channel: { label: "Channel", expression: CHANNEL_LABEL("d.event_domain") },
      activity: { label: "Activity", expression: initcap("d.event_name") },
      recipients: { label: "Recipients", expression: "ARRAY_TO_STRING(d.recipient_emails, '; ')" },
      student_name: { label: "Student", expression: "d.student_name" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      sent_by: { label: "Sent by", expression: "d.actor_name" },
      status: { label: "Status", expression: initcap("d.status") },
      notes: { label: "Notes", expression: "d.notes" },
    },
    criteria: [
      textCriterion("recipient", "Recipient", fieldsMatch(["ARRAY_TO_STRING(d.recipient_emails, ' ')"])),
      nameCriterion("student", "Student name", fieldsMatch(["d.student_name"])),
      nameCriterion("sender", "Sent by", fieldsMatch(["d.actor_name"])),
      selectCriterion("channel", "Channel", "d.event_domain",
        `SELECT DISTINCT event_domain AS value, ${CHANNEL_LABEL("event_domain")} AS label
           FROM delivery_audit_history WHERE organization_id = $1 AND event_domain IS NOT NULL ORDER BY 2 LIMIT 50`,
        { messagingChannels: true }),
      selectCriterion("status", "Status", "d.status", distinctOptions("delivery_audit_history", "status")),
      classCriterion("d.class_id"),
      dateCriterion("Date between", "d.created_at"),
    ],
  },
  failed_emails: {
    title: "Messages sent",
    variant: "Undelivered",
    permission: "mailroom",
    organizationExpression: "f.organization_id",
    classExpression: null,
    stableOrderExpressions: ["f.id"],
    from: "FROM email_delivery_failures f",
    defaultColumns: ["failed_email", "user_type", "reason", "failure_count", "last_failed_at"],
    defaultSort: { key: "last_failed_at", dir: "desc" },
    columns: {
      failed_email: { label: "Email", expression: "f.failed_email" },
      user_type: { label: "Belongs to", expression: initcap("f.user_type") },
      reason: { label: "Reason", expression: "f.reason" },
      failure_count: { label: "Failures", expression: "f.failure_count", type: "number" },
      first_failed_at: { label: "First failed", expression: "f.first_failed_at", type: "datetime" },
      last_failed_at: { label: "Last failed", expression: "f.last_failed_at", type: "datetime" },
    },
    criteria: [
      textCriterion("email", "Email", fieldsMatch(["f.failed_email"])),
      textCriterion("reason", "Reason", fieldsMatch(["f.reason"])),
      selectCriterion("user_type", "Belongs to", "f.user_type", distinctOptions("email_delivery_failures", "user_type")),
      dateCriterion("Last failed between", "f.last_failed_at"),
    ],
  },

  report_history: {
    title: "Report card history",
    variant: "Every event",
    permission: "reports_terminal",
    releaseFeature: "report_history_rb",
    withSubjectClasses: true,
    organizationExpression: "h.organization_id",
    classExpression: "h.class_id",
    stableOrderExpressions: ["h.src", "h.id"],
    from: `FROM (${HISTORY_EVENTS}) h
      LEFT JOIN students s ON s.student_id = h.student_id AND s.organization_id = $1
      LEFT JOIN classes c ON c.class_id = h.class_id AND c.organization_id = $1
      LEFT JOIN terms t ON t.term_id = h.term_id AND t.organization_id = $1
      LEFT JOIN users u ON u.user_id = h.actor_id AND u.organization_id = $1`,
    defaultColumns: ["student_name", "student_id", "class_name", "what", "event", "channel", "status", "failure", "recipient", "done_by", "at"],
    defaultSort: { key: "at", dir: "desc" },
    columns: {
      student_name: { label: "Student", expression: "COALESCE(NULLIF(h.student_name, ''), NULLIF(" + STUDENT_NAME + ", ''))" },
      student_id: { label: "Student ID", expression: "COALESCE(NULLIF(TRIM(s.custom_student_id), ''), h.student_id::text)" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      what: { label: "What", expression: "CASE h.kind WHEN 'transcript' THEN 'Transcript' ELSE 'Report card' END" },
      event: { label: "Event", expression: HISTORY_EVENT },
      channel: { label: "Channel", expression: HISTORY_CHANNEL },
      status: { label: "Status", expression: HISTORY_STATUS },
      failure: { label: "Failure reason", expression: HISTORY_FAILURE },
      recipient: { label: "Recipient", expression: HISTORY_RECIPIENT_MASKED },
      recipient_full: { label: "Recipient (full)", expression: HISTORY_RECIPIENT_FULL, permission: "mailroom" },
      link_protected: { label: "Protected link", expression: "CASE WHEN h.protected THEN 'Yes' ELSE 'No' END" },
      layout: { label: "Layout used", expression: "h.layout" },
      batch: { label: "Batch id", expression: "h.batch" },
      done_by: { label: "Done by", expression: "COALESCE(NULLIF(TRIM(h.actor_name), ''), NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''))" },
      at: { label: "Date and time", expression: "h.at", type: "datetime" },
      history_link: {
        label: "Open history",
        expression: `CASE WHEN h.batch IS NULL AND h.class_id IS NULL THEN NULL ELSE '/print/emailHistoryPage?'
          || COALESCE(CASE WHEN h.batch ~ '^[A-Za-z0-9_.:-]{1,120}$' THEN 'batch=' || h.batch END, 'classId=' || h.class_id || '&termId=' || h.term_id) END`,
        type: "link",
        requires: "links",
      },
      n_sent: { label: "Sent (count)", expression: countOf("h.status = 'sent'"), type: "number", group: "Counts" },
      n_failed: { label: "Failed (count)", expression: countOf("h.status = 'failed'"), type: "number", group: "Counts" },
      n_pending: { label: "Pending (count)", expression: countOf("h.status = 'progress'"), type: "number", group: "Counts" },
      n_posted: { label: "Posted (count)", expression: countOf("h.status = 'posted'"), type: "number", group: "Counts" },
      n_printed: { label: "Printed (count)", expression: countOf("h.status = 'printed'"), type: "number", group: "Counts" },
    },
    criteria: [
      classCriterion("h.class_id"),
      termCriterion("h.term_id"),
      nameCriterion("student", "Student name", fieldsMatch(["h.student_name"])),
      textCriterion("student_id", "Student ID", fieldsMatch(["s.custom_student_id", "h.student_id"])),
      historyChoice("what", "What", [["report", "Report card", "h.kind = 'report'"], ["transcript", "Transcript", "h.kind = 'transcript'"]]),
      historyChoice("event", "Event", [
        ["printed", "Printed", "h.channel = 'printed'"], ["posted", "Posted", "h.channel = 'posted'"],
        ["sent", "Sent", "h.channel NOT IN ('posted', 'printed') AND NOT h.resent"], ["resent", "Resent", "h.resent AND h.channel NOT IN ('posted', 'printed')"]]),
      historyChoice("channel", "Channel", [
        ["email", "Email", "h.channel = 'email'"], ["sms", "Text", "h.channel = 'sms'"], ["whatsapp", "WhatsApp", "h.channel = 'whatsapp'"],
        ["posted", "Portal", "h.channel = 'posted'"], ["printed", "Printed", "h.channel = 'printed'"]]),
      historyChoice("status", "Status", [
        ["sent", "Sent", "h.status = 'sent'"], ["failed", "Failed", "h.status = 'failed'"], ["progress", "Pending", "h.status = 'progress'"],
        ["posted", "Posted", "h.status = 'posted'"], ["printed", "Printed", "h.status = 'printed'"]]),
      dateCriterion("Date between", "h.at"),
      nameCriterion("done_by", "Done by", fieldsMatch(["h.actor_name", "CONCAT_WS(' ', u.first_name, u.last_name)"])),
      // Exact, like the History panel's Batch ID box (several can be listed).
      { key: "batch", label: "Batch id (exact)", type: "text", where: (bind, value) => {
        const ids = splitTerms(value);
        return ids.length ? `h.batch = ANY(${bind(ids)}::text[])` : null;
      } },
      textCriterion("failure", "Failure reason", fieldsMatch([HISTORY_FAILURE])),
    ],
  },
  report_history_summary: {
    title: "Report card history",
    variant: "Delivery summary",
    permission: "reports_terminal",
    releaseFeature: "report_history_rb",
    withSubjectClasses: true,
    organizationExpression: "g.organization_id",
    classExpression: "g.class_id",
    stableOrderExpressions: ["g.class_id", "g.term_id"],
    // One row per class and term: every enrolled student counted once for the furthest their report card got.
    from: `FROM (
      SELECT x.organization_id, x.class_id, x.term_id,
             COUNT(*)::int AS students,
             COUNT(*) FILTER (WHERE x.posted)::int AS posted,
             COUNT(*) FILTER (WHERE x.sent)::int AS sent,
             COUNT(*) FILTER (WHERE x.failed)::int AS failed,
             COUNT(*) FILTER (WHERE x.pending)::int AS pending,
             COUNT(*) FILTER (WHERE NOT (x.posted OR x.sent OR x.failed OR x.pending))::int AS not_yet
        FROM (
          SELECT $1::int AS organization_id, es.class_id, e.term_id, es.student_id,
                 COALESCE(BOOL_OR(h.status = 'posted'), FALSE) AS posted,
                 COALESCE(BOOL_OR(h.status = 'sent'), FALSE) AS sent,
                 COALESCE(BOOL_OR(h.status = 'failed'), FALSE) AS failed,
                 COALESCE(BOOL_OR(h.status = 'progress'), FALSE) AS pending
            FROM enrolled_students es
            JOIN enrollments e ON e.enrollment_id = es.enrollment_id AND e.organization_id = $1
            LEFT JOIN (${HISTORY_EVENTS}) h ON h.student_id = es.student_id AND h.class_id = es.class_id AND h.term_id = e.term_id AND h.kind = 'report'
           GROUP BY es.class_id, e.term_id, es.student_id
        ) x GROUP BY x.organization_id, x.class_id, x.term_id
    ) g
      LEFT JOIN classes c ON c.class_id = g.class_id AND c.organization_id = $1
      LEFT JOIN terms t ON t.term_id = g.term_id AND t.organization_id = $1`,
    defaultColumns: ["class_name", "term_name", "students", "posted", "sent", "failed", "pending", "not_yet"],
    defaultSort: { key: "class_name", dir: "asc" },
    columns: {
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      students: { label: "Students", expression: "g.students", type: "number" },
      posted: { label: "Posted", expression: "g.posted", type: "number" },
      sent: { label: "Sent", expression: "g.sent", type: "number" },
      failed: { label: "Failed", expression: "g.failed", type: "number" },
      pending: { label: "Pending", expression: "g.pending", type: "number" },
      not_yet: { label: "Not yet sent", expression: "g.not_yet", type: "number" },
      class_link: { label: "Class page", expression: "CASE WHEN g.class_id IS NULL THEN NULL ELSE '/common/classDashboard/' || g.class_id END", type: "link", requires: "links" },
      history_link: {
        label: "Open history",
        expression: "CASE WHEN g.class_id IS NULL THEN NULL ELSE '/print/emailHistoryPage?classId=' || g.class_id || '&termId=' || g.term_id END",
        type: "link",
        requires: "links",
      },
    },
    criteria: [
      classCriterion("g.class_id"),
      termCriterion("g.term_id"),
    ],
  },

  // Staff
  staff: {
    title: "Staff",
    variant: "Staff list",
    permission: "manage_employees",
    orgWide: true,
    organizationExpression: "u.organization_id",
    classExpression: null,
    baseWhere: "u.removed_at IS NULL",
    stableOrderExpressions: ["u.user_id"],
    from: `FROM users u
      LEFT JOIN users sup ON sup.user_id = u.supervisor_user_id`,
    joins: {
      classes: `LEFT JOIN LATERAL (
          SELECT STRING_AGG(DISTINCT c.class_name, '; ') AS classes
            FROM user_classes uc
            JOIN classes c ON c.class_id = uc.class_id AND c.organization_id = u.organization_id
           WHERE uc.user_id = u.user_id AND c.obsolete_at IS NULL
        ) cls ON TRUE`,
      activity: `LEFT JOIN LATERAL (
          SELECT MAX(l.created_at) AS last_active,
                 MAX(l.created_at) FILTER (WHERE l.action_type = 'Login') AS last_login
            FROM organization_activity_logs l
           WHERE l.organization_id = u.organization_id AND l.user_id = u.user_id
        ) act ON TRUE`,
    },
    defaultColumns: ["staff_name", "role", "email", "phone", "classes", "status"],
    defaultSort: { key: "staff_name", dir: "asc" },
    columns: {
      staff_name: { label: "Name", expression: fullName("u") },
      username: { label: "Username", expression: "u.username" },
      role: { label: "Role", expression: "u.account_type::text" },
      job_title: { label: "Job title", expression: "u.org_role_title" },
      email: { label: "Email", expression: "u.email" },
      phone: { label: "Phone", expression: "u.phone_number" },
      classes: { label: "Classes", expression: "cls.classes", join: "classes" },
      supervisor: { label: "Supervisor", expression: fullName("sup") },
      date_of_birth: { label: "Date of birth", expression: "u.date_of_birth", type: "date" },
      created_at: { label: "Joined", expression: "u.created_at", type: "datetime" },
      last_login: { label: "Last login", expression: "act.last_login", type: "datetime", join: "activity" },
      last_active: { label: "Last active", expression: "act.last_active", type: "datetime", join: "activity" },
      status: { label: "Status", expression: "CASE WHEN COALESCE(u.on_hold, FALSE) THEN 'On hold' ELSE 'Active' END" },
    },
    criteria: [
      nameCriterion("search", "Name", fieldsMatch([fullName("u"), "CONCAT_WS(' ', u.last_name, u.first_name)"])),
      nameCriterion("username", "Username", fieldsMatch(["u.username"])),
      textCriterion("contact", "Email or phone", fieldsMatch(["u.email", "u.phone_number"])),
      selectCriterion("role", "Role", "u.account_type",
        "SELECT DISTINCT account_type::text AS value, account_type::text AS label FROM users WHERE organization_id = $1 AND removed_at IS NULL ORDER BY 1"),
      {
        key: "class",
        label: "Teaches class",
        type: "class",
        where: (bind, value) => `EXISTS (SELECT 1 FROM user_classes uc2 WHERE uc2.user_id = u.user_id AND uc2.class_id = ANY(${bind(value)}::int[]))`,
      },
      choiceCriterion("status", "Status", [
        { value: "active", label: "Active", sql: "COALESCE(u.on_hold, FALSE) = FALSE" },
        { value: "on_hold", label: "On hold", sql: "COALESCE(u.on_hold, FALSE) = TRUE" },
      ]),
      choiceCriterion("inactive", "Not active for", [
        { value: "7", label: "7+ days", sql: "(act.last_active IS NULL OR act.last_active < NOW() - INTERVAL '7 days')" },
        { value: "30", label: "30+ days", sql: "(act.last_active IS NULL OR act.last_active < NOW() - INTERVAL '30 days')" },
      ], { join: "activity" }),
      dateCriterion("Joined between", "u.created_at"),
    ],
  },
  staff_tasks: {
    title: "Staff",
    variant: "Tasks",
    permission: "manage_employees",
    orgWide: true,
    organizationExpression: "tk.organization_id",
    classExpression: null,
    stableOrderExpressions: ["tk.task_id"],
    from: `FROM org_tasks tk
      LEFT JOIN LATERAL (
        SELECT STRING_AGG(TRIM(CONCAT_WS(' ', au.first_name, au.last_name)), '; ') AS assignees,
               COUNT(*) AS total,
               COUNT(*) FILTER (WHERE ta.status = 'done' OR ta.done_at IS NOT NULL) AS done
          FROM org_task_assignees ta
          LEFT JOIN users au ON au.user_id = ta.user_id
         WHERE ta.task_id = tk.task_id
      ) asg ON TRUE`,
    defaultColumns: ["title", "assignees", "due_date", "priority", "progress", "status"],
    defaultSort: { key: "due_date", dir: "desc" },
    columns: {
      title: { label: "Task", expression: "tk.title" },
      details: { label: "Details", expression: "tk.details" },
      assignees: { label: "Assigned to", expression: "asg.assignees" },
      due_date: { label: "Due", expression: "tk.due_date", type: "date" },
      priority: { label: "Priority", expression: initcap("tk.priority") },
      progress: { label: "Done", expression: "CONCAT(asg.done, ' of ', asg.total)" },
      status: {
        label: "Status",
        expression: "CASE WHEN asg.total > 0 AND asg.done = asg.total THEN 'Done' WHEN tk.due_date < CURRENT_DATE THEN 'Overdue' ELSE 'Open' END",
      },
      created_by: { label: "Created by", expression: "tk.created_by_name" },
      created_at: { label: "Created", expression: "tk.created_at", type: "datetime" },
    },
    criteria: [
      textCriterion("search", "Task", fieldsMatch(["tk.title", "tk.details"])),
      nameCriterion("assignee", "Assigned to", fieldsMatch(["asg.assignees"])),
      nameCriterion("created_by", "Created by", fieldsMatch(["tk.created_by_name"])),
      selectCriterion("priority", "Priority", "tk.priority", distinctOptions("org_tasks", "priority")),
      choiceCriterion("status", "Status", [
        { value: "open", label: "Open", sql: "NOT (asg.total > 0 AND asg.done = asg.total) AND (tk.due_date IS NULL OR tk.due_date >= CURRENT_DATE)" },
        { value: "overdue", label: "Overdue", sql: "NOT (asg.total > 0 AND asg.done = asg.total) AND tk.due_date < CURRENT_DATE" },
        { value: "done", label: "Done", sql: "asg.total > 0 AND asg.done = asg.total" },
      ]),
      dateCriterion("Due between", "tk.due_date"),
      dateCriterion("Created between", "tk.created_at", "created"),
    ],
  },

  // Custom editor: one row per answer. Each section's fields are added as columns, grouped
  // under the section's name (extend), so a school reports on the forms it built itself.
  custom_answers: {
    title: "Students",
    variant: "Custom forms",
    permission: "custom_forms",
    requires: "customForms",
    organizationExpression: "e.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["e.entry_id"],
    from: `FROM custom_section_entries e
      JOIN custom_sections cs ON cs.section_id = e.section_id AND cs.organization_id = e.organization_id
      JOIN students s ON s.student_id = e.student_id AND s.organization_id = e.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
      LEFT JOIN school_years sy ON sy.id = e.school_year_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["form", "student_name", "class_name", "saved_at", "saved_by"],
    defaultSort: { key: "saved_at", dir: "desc" },
    columns: {
      form: { label: "Form", expression: "cs.name" },
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      filled_by: { label: "Filled in by", expression: "CASE cs.filled_by WHEN 'staff' THEN 'Staff' WHEN 'parent' THEN 'Parent' WHEN 'student' THEN 'Student' ELSE 'Driver' END" },
      term_name: { label: "Term", expression: "t.term_name" },
      school_year: { label: "School year", expression: "sy.year_label" },
      entry_day: { label: "Day", expression: "e.entry_date", type: "date" },
      saved_at: { label: "Saved", expression: "e.updated_at", type: "datetime" },
      saved_by: { label: "Saved by", expression: "e.saved_by_name" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      selectCriterion("form", "Form", "e.section_id",
        "SELECT section_id::text AS value, name AS label FROM custom_sections WHERE organization_id = $1 AND status <> 'archived' ORDER BY position, name LIMIT 200"),
      ...studentCriteria(),
      classCriterion("s.class_id"),
      termCriterion("e.term_id"),
      dateCriterion("Day between", "e.entry_date", "day"),
      dateCriterion("Saved between", "e.updated_at"),
    ],
    async extend(db, organizationId) {
      const { rows } = await db.query(
        "SELECT section_id, name, fields FROM custom_sections WHERE organization_id = $1 AND status <> 'archived' ORDER BY position, name LIMIT 200",
        [organizationId]
      );
      const columns = {};
      rows.forEach((row) => (Array.isArray(row.fields) ? row.fields : []).forEach((field) => {
        // Field ids are made by the server (f_ and letters or digits), so they are safe to name in SQL.
        if (!field || field.type === "instructions" || !/^f_[a-z0-9]{4,16}$/.test(String(field.id))) return;
        const answer = customAnswerSql(field);
        columns[`answer_${row.section_id}_${field.id}`] = {
          label: String(field.label || "Answer").slice(0, 120),
          expression: `CASE WHEN e.section_id = ${Number(row.section_id)} THEN ${answer.sql} END`,
          group: row.name,
          ...(answer.type ? { type: answer.type } : {}),
        };
      }));
      return { columns, criteria: [] };
    },
  },

  // Fees & payments
  fee_balances: {
    title: "Fees & payments",
    variant: "Balances",
    permission: "paygira_org_bills",
    requires: "fees",
    organizationExpression: "fa.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["fa.assignment_id"],
    from: `FROM finance_bill_assignments fa
      JOIN finance_bills b ON b.bill_id = fa.bill_id AND b.organization_id = fa.organization_id
      JOIN students s ON s.student_id = fa.student_id AND s.organization_id = fa.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN terms t ON t.term_id = b.term_id AND t.organization_id = b.organization_id`,
    joins: STUDENT_JOINS,
    defaultColumns: ["student_name", "class_name", "bill", "amount", "paid", "balance", "status"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      bill: { label: "Bill", expression: "b.title" },
      bill_type: { label: "Bill type", expression: initcap("b.bill_type") },
      // What the bill is for (2027-02-08_bill_options.sql); read through to_jsonb so the report runs before the migration.
      bill_kind: { label: "Kind of bill", expression: "to_jsonb(b)->>'kind'" },
      term_name: { label: "Term", expression: "t.term_name" },
      billed_on: { label: "Billed on", expression: "fa.created_at", type: "datetime" },
      due_date: { label: "Due", expression: "b.due_date", type: "date" },
      amount: { label: "Billed", expression: "COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0)", type: "money" },
      late_fee: { label: "Late fee", expression: "COALESCE(fa.late_fee_applied, 0)", type: "money" },
      paid: { label: "Paid", expression: "COALESCE(fa.amount_paid, 0)", type: "money" },
      balance: {
        label: "Balance",
        expression: "GREATEST(COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0) - COALESCE(fa.amount_paid, 0), 0)",
        type: "money",
      },
      status: { label: "Status", expression: initcap("fa.status") },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      classCriterion("s.class_id"),
      termCriterion("b.term_id"),
      selectCriterion("bill", "Bill", "b.bill_id",
        "SELECT bill_id::text AS value, title AS label FROM finance_bills WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 200"),
      selectCriterion("status", "Status", "fa.status", distinctOptions("finance_bill_assignments", "status")),
      choiceCriterion("balance", "Balance", [
        { value: "owing", label: "Still owing", sql: "COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0) - COALESCE(fa.amount_paid, 0) > 0" },
        { value: "cleared", label: "Paid in full", sql: "COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0) - COALESCE(fa.amount_paid, 0) <= 0" },
        { value: "overdue", label: "Overdue", sql: "b.due_date < CURRENT_DATE AND COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0) - COALESCE(fa.amount_paid, 0) > 0" },
      ]),
      dateCriterion("Due between", "b.due_date"),
      dateCriterion("Billed between", "fa.created_at", "billed"),
    ],
  },
  payments: {
    title: "Fees & payments",
    variant: "Payments",
    permission: "paygira_payments",
    requires: "fees",
    organizationExpression: "fp.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["fp.payment_id"],
    from: `FROM finance_payments fp
      LEFT JOIN students s ON s.student_id = fp.student_id AND s.organization_id = fp.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN finance_bills b ON b.bill_id = fp.bill_id AND b.organization_id = fp.organization_id
      LEFT JOIN users ru ON ru.user_id = fp.received_by`,
    joins: STUDENT_JOINS,
    defaultColumns: ["received_at", "student_name", "class_name", "bill", "amount", "method"],
    defaultSort: { key: "received_at", dir: "desc" },
    columns: {
      received_at: { label: "Date", expression: "fp.received_at", type: "datetime" },
      ...STUDENT_COLUMNS,
      class_name: { label: "Class", expression: "c.class_name" },
      bill: { label: "Bill", expression: "b.title" },
      amount: { label: "Amount", expression: "fp.amount", type: "money" },
      kind: { label: "Type", expression: "CASE WHEN COALESCE(fp.is_refund, FALSE) THEN 'Refund' ELSE 'Payment' END" },
      method: { label: "Method", expression: initcap("fp.method") },
      reference: { label: "Reference", expression: "fp.reference" },
      received_by: { label: "Received by", expression: fullName("ru") },
      notes: { label: "Notes", expression: "fp.notes" },
      ...PARENT_COLUMNS,
    },
    criteria: [
      ...studentCriteria(),
      textCriterion("reference", "Reference", fieldsMatch(["fp.reference"])),
      nameCriterion("received_by", "Received by", fieldsMatch([fullName("ru")])),
      classCriterion("s.class_id"),
      selectCriterion("method", "Method", "fp.method", distinctOptions("finance_payments", "method")),
      selectCriterion("bill", "Bill", "fp.bill_id",
        "SELECT bill_id::text AS value, title AS label FROM finance_bills WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 200"),
      choiceCriterion("kind", "Type", [
        { value: "payment", label: "Payments", sql: "COALESCE(fp.is_refund, FALSE) = FALSE" },
        { value: "refund", label: "Refunds", sql: "COALESCE(fp.is_refund, FALSE) = TRUE" },
      ]),
      dateCriterion("Paid between", "fp.received_at"),
    ],
  },

  // School activity
  announcements: {
    title: "Announcements & events",
    variant: "Announcements",
    permission: "publish_events_announcements",
    orgWide: true,
    organizationExpression: "an.organization_id",
    classExpression: null,
    stableOrderExpressions: ["an.announcement_id"],
    from: `FROM announcements an
      LEFT JOIN terms t ON t.term_id = an.term_id AND t.organization_id = an.organization_id
      LEFT JOIN school_years sy ON sy.id = an.school_year_id AND sy.organization_id = an.organization_id`,
    defaultColumns: ["created_at", "message", "audience", "term_name"],
    defaultSort: { key: "created_at", dir: "desc" },
    columns: {
      created_at: { label: "Posted", expression: "an.created_at", type: "datetime" },
      message: { label: "Announcement", expression: "an.message" },
      audience: { label: "Audience", expression: audience("an.visibility") },
      term_name: { label: "Term", expression: "t.term_name" },
      school_year: { label: "School year", expression: "sy.year_label" },
    },
    criteria: [
      textCriterion("search", "Announcement text", fieldsMatch(["an.message"])),
      selectCriterion("audience", "Audience", "an.visibility",
        `SELECT DISTINCT visibility AS value, ${audience("visibility")} AS label FROM announcements WHERE organization_id = $1 AND visibility IS NOT NULL ORDER BY 2`),
      termCriterion("an.term_id"),
      dateCriterion("Posted between", "an.created_at"),
    ],
  },
  events: {
    title: "Announcements & events",
    variant: "Events",
    permission: "publish_events_announcements",
    orgWide: true,
    organizationExpression: "ev.organization_id",
    classExpression: null,
    stableOrderExpressions: ["ev.id"],
    from: `FROM school_events ev
      LEFT JOIN terms t ON t.term_id = ev.term_id AND t.organization_id = ev.organization_id
      LEFT JOIN users eu ON eu.user_id = ev.created_by`,
    defaultColumns: ["event_date", "name", "time", "location", "audience"],
    defaultSort: { key: "event_date", dir: "desc" },
    columns: {
      event_date: { label: "Date", expression: "ev.event_date", type: "date" },
      end_date: { label: "End date", expression: "ev.end_date", type: "date" },
      name: { label: "Event", expression: "ev.name" },
      time: {
        label: "Time",
        expression: "CASE WHEN COALESCE(ev.all_day, FALSE) OR ev.start_time IS NULL THEN 'All day' ELSE CONCAT_WS(' – ', TO_CHAR(ev.start_time, 'HH24:MI'), TO_CHAR(ev.end_time, 'HH24:MI')) END",
      },
      location: { label: "Location", expression: "ev.location" },
      details: { label: "Details", expression: "ev.details" },
      audience: { label: "Audience", expression: audience("ev.visibility") },
      term_name: { label: "Term", expression: "t.term_name" },
      created_by: { label: "Created by", expression: fullName("eu") },
    },
    criteria: [
      textCriterion("search", "Event name", fieldsMatch(["ev.name"])),
      textCriterion("details", "Details or location", fieldsMatch(["ev.details", "ev.location"])),
      selectCriterion("audience", "Audience", "ev.visibility",
        `SELECT DISTINCT visibility AS value, ${audience("visibility")} AS label FROM school_events WHERE organization_id = $1 AND visibility IS NOT NULL ORDER BY 2`),
      termCriterion("ev.term_id"),
      dateCriterion("Date between", "ev.event_date"),
    ],
  },
  // Audit: one row per record the log mentions (student, user, payment…), with
  // how often it changed, when, by whom and what last happened.
  activity_audit: {
    title: "Activity log",
    variant: "Audit by record",
    permission: "manage_records",
    orgWide: true,
    organizationExpression: "au.organization_id",
    classExpression: null,
    stableOrderExpressions: ["au.record_type", "au.record_key"],
    from: `FROM (
        SELECT l.organization_id, COALESCE(NULLIF(TRIM(l.record_type), ''), 'Other') AS record_type,
               COALESCE(NULLIF(l.record_id, ''), NULLIF(TRIM(l.record_label), ''), 'Not linked to a record') AS record_key,
               (ARRAY_AGG(NULLIF(TRIM(l.record_label), '') ORDER BY l.created_at DESC) FILTER (WHERE NULLIF(TRIM(l.record_label), '') IS NOT NULL))[1] AS record_label,
               NULLIF(l.record_id, '') AS record_id,
               COUNT(*) AS changes, COUNT(DISTINCT l.user_name) AS people,
               MIN(l.created_at) AS first_at, MAX(l.created_at) AS last_at,
               (ARRAY_AGG(l.user_name ORDER BY l.created_at DESC))[1] AS last_by,
               (ARRAY_AGG(l.user_id ORDER BY l.created_at DESC))[1] AS last_by_id,
               (ARRAY_AGG(l.action_type ORDER BY l.created_at DESC))[1] AS last_action,
               (ARRAY_AGG(LEFT(l.description, 200) ORDER BY l.created_at DESC))[1] AS last_details,
               STRING_AGG(DISTINCT l.module_name, '; ') AS areas
          FROM organization_activity_logs l
         WHERE l.organization_id = $1
         GROUP BY l.organization_id, 2, 3, 5
      ) au`,
    defaultColumns: ["record_type", "record_label", "changes", "last_at", "last_by", "last_action"],
    defaultSort: { key: "last_at", dir: "desc" },
    columns: {
      record_type: { label: "Record type", expression: "au.record_type", group: "Record" },
      record_label: { label: "Record", expression: "COALESCE(au.record_label, au.record_key)", group: "Record" },
      record_id: { label: "Record ID", expression: "au.record_id", group: "Record" },
      areas: { label: "Area", expression: "au.areas", group: "Record" },
      changes: { label: "Changes", expression: "au.changes", type: "number", group: "Audit" },
      people: { label: "People who changed it", expression: "au.people", type: "number", group: "Audit" },
      first_at: { label: "First recorded", expression: "au.first_at", type: "datetime", group: "Audit" },
      last_at: { label: "Last changed", expression: "au.last_at", type: "datetime", group: "Audit" },
      last_by: { label: "Last changed by", expression: "au.last_by", group: "Audit" },
      last_action: { label: "Last action", expression: "au.last_action", group: "Audit" },
      last_details: { label: "Last change details", expression: "au.last_details", group: "Audit" },
    },
    criteria: [
      textCriterion("record", "Record (student, class…)", fieldsMatch(["au.record_label", "au.record_key"]), { group: "Record" }),
      selectCriterion("record_type", "Record type", "au.record_type",
        "SELECT DISTINCT COALESCE(NULLIF(TRIM(record_type), ''), 'Other') AS value, COALESCE(NULLIF(TRIM(record_type), ''), 'Other') AS label FROM organization_activity_logs WHERE organization_id = $1 ORDER BY 1 LIMIT 100", { group: "Record" }),
      selectCriterion("employee", "Last changed by", "au.last_by_id",
        "SELECT user_id::text AS value, TRIM(CONCAT_WS(' ', first_name, last_name)) || COALESCE(' · ' || NULLIF(account_type::text, ''), '') AS label FROM users WHERE organization_id = $1 ORDER BY 2 LIMIT 1000", { group: "Audit" }),
      choiceCriterion("changes", "Number of changes", [
        { value: "1", label: "Changed once", sql: "au.changes = 1" },
        { value: "2to5", label: "2 to 5 times", sql: "au.changes BETWEEN 2 AND 5" },
        { value: "6plus", label: "6 or more times", sql: "au.changes >= 6" },
      ], { group: "Audit" }),
      dateCriterion("Last changed between", "au.last_at"),
    ],
  },
  activity_log: {
    title: "Activity log",
    variant: "Activity log",
    permission: "manage_records",
    orgWide: true,
    organizationExpression: "l.organization_id",
    classExpression: null,
    stableOrderExpressions: ["l.log_id"],
    from: "FROM organization_activity_logs l",
    defaultColumns: ["created_at", "user_name", "action_type", "module_name", "description"],
    defaultSort: { key: "created_at", dir: "desc" },
    columns: {
      created_at: { label: "Date & time", expression: "l.created_at", type: "datetime" },
      user_name: { label: "User", expression: "l.user_name" },
      user_role: { label: "Role", expression: "l.user_role" },
      action_type: { label: "Action", expression: "l.action_type" },
      module_name: { label: "Area", expression: "l.module_name" },
      record_label: { label: "Record", expression: "l.record_label" },
      record_type: { label: "Record type", expression: "l.record_type" },
      description: { label: "Details", expression: "l.description" },
    },
    criteria: [
      textCriterion("search", "Search the log", fieldsMatch(["l.action_type", "l.module_name", "l.record_label", "l.description"])),
      textCriterion("record", "Record (student, class…)", fieldsMatch(["l.record_label"])),
      selectCriterion("employee", "Employee", "l.user_id",
        "SELECT user_id::text AS value, TRIM(CONCAT_WS(' ', first_name, last_name)) || COALESCE(' · ' || NULLIF(account_type::text, ''), '') AS label FROM users WHERE organization_id = $1 ORDER BY 2 LIMIT 1000"),
      selectCriterion("record_type", "Record type", "l.record_type",
        "SELECT DISTINCT record_type AS value, INITCAP(REPLACE(record_type, '_', ' ')) AS label FROM organization_activity_logs WHERE organization_id = $1 AND NULLIF(record_type, '') IS NOT NULL ORDER BY 2 LIMIT 100"),
      selectCriterion("user", "Name in the log", "l.user_name",
        "SELECT DISTINCT user_name AS value, user_name AS label FROM organization_activity_logs WHERE organization_id = $1 ORDER BY 1 LIMIT 300"),
      selectCriterion("role", "Role", "l.user_role",
        "SELECT DISTINCT user_role AS value, user_role AS label FROM organization_activity_logs WHERE organization_id = $1 AND user_role IS NOT NULL ORDER BY 1 LIMIT 100"),
      selectCriterion("action", "Action", "l.action_type",
        "SELECT DISTINCT action_type AS value, action_type AS label FROM organization_activity_logs WHERE organization_id = $1 ORDER BY 1 LIMIT 100"),
      selectCriterion("area", "Area", "l.module_name",
        "SELECT DISTINCT module_name AS value, module_name AS label FROM organization_activity_logs WHERE organization_id = $1 ORDER BY 1 LIMIT 200"),
      dateCriterion("Date between", "l.created_at"),
    ],
  },
};

// What the "Create new report" list shows: a few entries, each with one or
// more views (report keys). Views of one entry are switched on the next steps.
// ---- Transportation -------------------------------------------------------------
// A driver with Report Builder sees the rows about their own work; the matching
// transportation permission opens everyone's (`fullAccess`, `ownerWhere`).
const DRIVER_BUILDER = "driver_report_builder";
const RIDER_PERMISSIONS = ["transport_students", "transport_student_routes"];
const busName = (alias) => `COALESCE(NULLIF(${alias}.bus_name, ''), ${alias}.bus_number)`;
const clockTime = (expression) => `TO_CHAR(${expression}, 'HH12:MI AM')`;
const yesNo = (expression) => `CASE WHEN ${expression} THEN 'Yes' ELSE 'No' END`;
const ROUTE_OPTIONS = "SELECT route_id::text AS value, route_name AS label FROM transport_routes WHERE organization_id = $1 ORDER BY route_name LIMIT 200";
const BUS_OPTIONS = "SELECT bus_id::text AS value, COALESCE(NULLIF(bus_name, ''), bus_number) AS label FROM transport_buses WHERE organization_id = $1 ORDER BY 2 LIMIT 200";
const REPORT_CATEGORY = (column) => `CASE ${column}
  WHEN 'student' THEN 'Student' WHEN 'bus' THEN 'Bus' WHEN 'route' THEN 'Route or road'
  WHEN 'complaint' THEN 'Complaint' WHEN 'arrival' THEN 'Arrival check' ELSE 'Other' END`;
const ARRIVAL_REASON = (column) => `CASE ${column}
  WHEN 'absent' THEN 'Absent today' WHEN 'parent' THEN 'Picked up by parent' WHEN 'elsewhere' THEN 'Got off elsewhere'
  WHEN 'missed' THEN 'Missed the bus' WHEN 'other' THEN 'Other' END`;
const DROVE_IT = (expression) => (bind, viewerId) => `${expression} = ${bind(viewerId)}`;

Object.assign(REPORTS, {
  transport_riders: {
    title: "Riders",
    variant: "Riders",
    permission: [...RIDER_PERMISSIONS, DRIVER_BUILDER],
    fullAccess: RIDER_PERMISSIONS,
    ownerWhere: (bind, viewerId) => {
      const me = bind(viewerId);
      return `(a.bus_id IN (SELECT bus_id FROM transport_buses WHERE driver_user_id = ${me})
        OR a.bus_id IN (SELECT assigned_bus_id FROM transport_drivers WHERE user_id = ${me})
        OR a.route_id IN (SELECT assigned_route_id FROM transport_drivers WHERE user_id = ${me}))`;
    },
    requires: "transport",
    orgWide: true,
    organizationExpression: "a.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["a.assignment_id"],
    from: `FROM transport_student_assignments a
      JOIN students s ON s.student_id = a.student_id AND s.organization_id = a.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN transport_buses b ON b.bus_id = a.bus_id AND b.organization_id = a.organization_id
      LEFT JOIN transport_routes r ON r.route_id = a.route_id AND r.organization_id = a.organization_id
      LEFT JOIN transport_stops st ON st.stop_id = a.stop_id AND st.organization_id = a.organization_id`,
    joins: { parent: STUDENT_JOINS.parent },
    defaultColumns: ["student_name", "class_name", "bus", "route", "stop", "pickup_time", "status"],
    defaultSort: { key: "student_name", dir: "asc" },
    columns: {
      student_name: { label: "Student", expression: STUDENT_NAME },
      student_id: { label: "Student ID", expression: STUDENT_ID },
      class_name: { label: "Class", expression: "c.class_name" },
      bus: { label: "Bus", expression: busName("b") },
      license_plate: { label: "License plate", expression: "b.license_plate" },
      route: { label: "Route", expression: "r.route_name" },
      stop: { label: "Stop", expression: "st.stop_name" },
      pickup_time: { label: "Pickup time", expression: clockTime("a.pickup_time") },
      dropoff_time: { label: "Drop-off time", expression: clockTime("a.dropoff_time") },
      distance_km: { label: "Distance (km)", expression: "a.distance_km", type: "number" },
      home_address: { label: "Home address", expression: "a.home_address", permission: [...RIDER_PERMISSIONS, "driver_student_details"] },
      parent_name: { label: "Parent / guardian", expression: "parent.parent_name", join: "parent", permission: [...RIDER_PERMISSIONS, "driver_student_details"] },
      parent_phone: { label: "Parent phone", expression: "parent.parent_phone", join: "parent", permission: [...RIDER_PERMISSIONS, "driver_student_details"] },
      status: { label: "Status", expression: "CASE WHEN a.active THEN 'Active' ELSE 'Not riding' END" },
      added_at: { label: "Added", expression: "a.created_at", type: "datetime" },
    },
    criteria: [
      nameCriterion("search", "Student", fieldsMatch([STUDENT_NAME])),
      classCriterion("s.class_id"),
      selectCriterion("bus", "Bus", "a.bus_id", BUS_OPTIONS),
      selectCriterion("route", "Route", "a.route_id", ROUTE_OPTIONS),
      choiceCriterion("status", "Status", [
        { value: "active", label: "Active", sql: "a.active = TRUE" },
        { value: "inactive", label: "Not riding", sql: "a.active = FALSE" },
      ]),
      dateCriterion("Added between", "a.created_at"),
    ],
  },

  transport_requests: {
    title: "Bus requests",
    variant: "Bus requests",
    permission: RIDER_PERMISSIONS,
    requires: "transportRequests",
    orgWide: true,
    organizationExpression: "q.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["q.request_id"],
    from: `FROM transport_student_requests q
      JOIN students s ON s.student_id = q.student_id AND s.organization_id = q.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN transport_routes r ON r.route_id = q.route_id AND r.organization_id = q.organization_id
      LEFT JOIN transport_stops st ON st.stop_id = q.stop_id AND st.organization_id = q.organization_id`,
    defaultColumns: ["requested_at", "student_name", "class_name", "requester", "route", "status"],
    defaultSort: { key: "requested_at", dir: "desc" },
    columns: {
      requested_at: { label: "Requested", expression: "q.created_at", type: "datetime" },
      student_name: { label: "Student", expression: STUDENT_NAME },
      class_name: { label: "Class", expression: "c.class_name" },
      requester: { label: "Requested by", expression: "q.requester_name" },
      requester_type: { label: "Requester type", expression: initcap("q.requester_type") },
      address: { label: "Address", expression: "q.address" },
      route: { label: "Route", expression: "r.route_name" },
      stop: { label: "Stop", expression: "st.stop_name" },
      distance_km: { label: "Distance (km)", expression: "q.distance_km", type: "number" },
      status: { label: "Status", expression: initcap("q.status") },
      decided_by: { label: "Decided by", expression: "q.decided_by_name" },
      decided_at: { label: "Decided", expression: "q.decided_at", type: "datetime" },
      decision_note: { label: "Note", expression: "q.decision_note" },
    },
    criteria: [
      nameCriterion("search", "Student", fieldsMatch([STUDENT_NAME])),
      classCriterion("s.class_id"),
      selectCriterion("route", "Route", "q.route_id", ROUTE_OPTIONS),
      selectCriterion("status", "Status", "q.status", distinctOptions("transport_student_requests", "status")),
      dateCriterion("Requested between", "q.created_at"),
    ],
  },

  transport_trips: {
    title: "Trips",
    variant: "Trips",
    permission: ["manage_transportation", DRIVER_BUILDER],
    fullAccess: "manage_transportation",
    ownerWhere: DROVE_IT("t.driver_user_id"),
    requires: "transport",
    orgWide: true,
    organizationExpression: "t.organization_id",
    classExpression: null,
    stableOrderExpressions: ["t.trip_id"],
    from: `FROM transport_trip_sessions t
      LEFT JOIN transport_routes r ON r.route_id = t.route_id AND r.organization_id = t.organization_id
      LEFT JOIN transport_buses b ON b.bus_id = t.bus_id AND b.organization_id = t.organization_id
      LEFT JOIN users d ON d.user_id = t.driver_user_id`,
    joins: {
      arrivals: `LEFT JOIN LATERAL (
          SELECT COUNT(*) FILTER (WHERE ar.arrived)::int AS arrived, COUNT(*) FILTER (WHERE NOT ar.arrived)::int AS missed
            FROM transport_trip_arrivals ar
           WHERE ar.trip_id = t.trip_id AND ar.organization_id = t.organization_id
        ) arr ON TRUE`,
    },
    defaultColumns: ["started_at", "route", "bus", "driver", "minutes", "status"],
    defaultSort: { key: "started_at", dir: "desc" },
    columns: {
      started_at: { label: "Started", expression: "t.started_at", type: "datetime" },
      ended_at: { label: "Ended", expression: "t.ended_at", type: "datetime" },
      minutes: { label: "Minutes", expression: "ROUND(EXTRACT(EPOCH FROM (t.ended_at - t.started_at)) / 60)", type: "number" },
      route: { label: "Route", expression: "r.route_name" },
      bus: { label: "Bus", expression: busName("b") },
      driver: { label: "Driver", expression: fullName("d") },
      arrived: { label: "Arrived", expression: "arr.arrived", type: "number", join: "arrivals", requires: "transportChecks" },
      not_arrived: { label: "Did not arrive", expression: "arr.missed", type: "number", join: "arrivals", requires: "transportChecks" },
      status: { label: "Status", expression: initcap("t.status") },
    },
    criteria: [
      selectCriterion("route", "Route", "t.route_id", ROUTE_OPTIONS),
      selectCriterion("bus", "Bus", "t.bus_id", BUS_OPTIONS),
      selectCriterion("driver", "Driver", "t.driver_user_id",
        `SELECT DISTINCT d.user_id::text AS value, ${fullName("d")} AS label FROM transport_trip_sessions t JOIN users d ON d.user_id = t.driver_user_id WHERE t.organization_id = $1 ORDER BY 2 LIMIT 200`,
        { permission: "manage_transportation" }),
      selectCriterion("status", "Status", "t.status", distinctOptions("transport_trip_sessions", "status")),
      dateCriterion("Started between", "t.started_at"),
    ],
  },

  transport_arrivals: {
    title: "Arrival checks",
    variant: "Arrival checks",
    permission: ["transport_reports", DRIVER_BUILDER],
    fullAccess: "transport_reports",
    ownerWhere: DROVE_IT("ar.driver_user_id"),
    requires: "transportChecks",
    orgWide: true,
    organizationExpression: "ar.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["ar.arrival_id"],
    from: `FROM transport_trip_arrivals ar
      JOIN students s ON s.student_id = ar.student_id AND s.organization_id = ar.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN transport_trip_sessions t ON t.trip_id = ar.trip_id AND t.organization_id = ar.organization_id
      LEFT JOIN transport_routes r ON r.route_id = t.route_id AND r.organization_id = ar.organization_id
      LEFT JOIN transport_buses b ON b.bus_id = t.bus_id AND b.organization_id = ar.organization_id
      LEFT JOIN users d ON d.user_id = ar.driver_user_id`,
    defaultColumns: ["checked_at", "student_name", "class_name", "route", "arrived", "reason", "parent_status"],
    defaultSort: { key: "checked_at", dir: "desc" },
    columns: {
      checked_at: { label: "Checked", expression: "ar.created_at", type: "datetime" },
      student_name: { label: "Student", expression: STUDENT_NAME },
      student_id: { label: "Student ID", expression: STUDENT_ID },
      class_name: { label: "Class", expression: "c.class_name" },
      route: { label: "Route", expression: "r.route_name" },
      bus: { label: "Bus", expression: busName("b") },
      driver: { label: "Driver", expression: fullName("d") },
      arrived: { label: "Arrived", expression: yesNo("ar.arrived") },
      reason: { label: "Reason", expression: ARRIVAL_REASON("ar.reason") },
      note: { label: "Note", expression: "ar.note" },
      parent_status: { label: "Parent answer", expression: initcap("ar.parent_status") },
      parent_answered_at: { label: "Parent answered", expression: "ar.parent_answered_at", type: "datetime" },
    },
    criteria: [
      nameCriterion("search", "Student", fieldsMatch([STUDENT_NAME])),
      classCriterion("s.class_id"),
      selectCriterion("route", "Route", "t.route_id", ROUTE_OPTIONS),
      choiceCriterion("arrived", "Arrived", [
        { value: "yes", label: "Yes", sql: "ar.arrived = TRUE" },
        { value: "no", label: "No", sql: "ar.arrived = FALSE" },
      ]),
      selectCriterion("parent_status", "Parent answer", "ar.parent_status", distinctOptions("transport_trip_arrivals", "parent_status")),
      dateCriterion("Checked between", "ar.created_at"),
    ],
  },

  transport_driver_reports: {
    title: "Driver reports",
    variant: "Driver reports",
    permission: ["transport_reports", DRIVER_BUILDER],
    fullAccess: "transport_reports",
    ownerWhere: DROVE_IT("dr.driver_user_id"),
    requires: "transportChecks",
    orgWide: true,
    organizationExpression: "dr.organization_id",
    classExpression: "s.class_id",
    stableOrderExpressions: ["dr.report_id"],
    from: `FROM transport_driver_reports dr
      LEFT JOIN students s ON s.student_id = dr.student_id AND s.organization_id = dr.organization_id
      LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      LEFT JOIN transport_routes r ON r.route_id = dr.route_id AND r.organization_id = dr.organization_id
      LEFT JOIN transport_buses b ON b.bus_id = dr.bus_id AND b.organization_id = dr.organization_id`,
    defaultColumns: ["reported_at", "category", "issue", "student_name", "driver", "priority", "status"],
    defaultSort: { key: "reported_at", dir: "desc" },
    columns: {
      reported_at: { label: "Reported", expression: "dr.created_at", type: "datetime" },
      category: { label: "Type", expression: REPORT_CATEGORY("dr.category") },
      issue: { label: "Issue", expression: "dr.issue" },
      student_name: { label: "Student", expression: `NULLIF(${STUDENT_NAME}, '')` },
      class_name: { label: "Class", expression: "c.class_name" },
      driver: { label: "Driver", expression: "dr.driver_name" },
      route: { label: "Route", expression: "r.route_name" },
      bus: { label: "Bus", expression: busName("b") },
      priority: { label: "Priority", expression: initcap("dr.priority") },
      status: { label: "Status", expression: initcap("dr.status") },
      details: { label: "Details", expression: "dr.details" },
      shared_parents: { label: "Shared with parents", expression: yesNo("dr.share_with_parents"), permission: "transport_reports" },
      shared_teachers: { label: "Shared with teachers", expression: yesNo("dr.share_with_teachers"), permission: "transport_reports" },
      lead_note: { label: "Lead's note", expression: "dr.review_note", permission: "transport_reports" },
      reviewed_by: { label: "Reviewed by", expression: "dr.reviewed_by_name", permission: "transport_reports" },
      reviewed_at: { label: "Reviewed", expression: "dr.reviewed_at", type: "datetime", permission: "transport_reports" },
    },
    criteria: [
      selectCriterion("category", "Type", "dr.category", distinctOptions("transport_driver_reports", "category")),
      textCriterion("issue", "Issue", fieldsMatch(["dr.issue"])),
      nameCriterion("search", "Student", fieldsMatch([STUDENT_NAME])),
      classCriterion("s.class_id"),
      selectCriterion("driver", "Driver", "dr.driver_user_id",
        "SELECT DISTINCT driver_user_id::text AS value, driver_name AS label FROM transport_driver_reports WHERE organization_id = $1 ORDER BY 2 LIMIT 200",
        { permission: "transport_reports" }),
      choiceCriterion("priority", "Priority", [
        { value: "normal", label: "Normal", sql: "dr.priority = 'normal'" },
        { value: "urgent", label: "Urgent", sql: "dr.priority = 'urgent'" },
      ]),
      choiceCriterion("status", "Status", [
        { value: "new", label: "New", sql: "dr.status = 'new'" },
        { value: "reviewed", label: "Reviewed", sql: "dr.status = 'reviewed'" },
      ]),
      dateCriterion("Reported between", "dr.created_at"),
    ],
  },

  transport_buses_list: {
    title: "Buses",
    variant: "Buses",
    permission: "transport_buses",
    requires: "transport",
    orgWide: true,
    organizationExpression: "b.organization_id",
    classExpression: null,
    stableOrderExpressions: ["b.bus_id"],
    from: `FROM transport_buses b
      LEFT JOIN users d ON d.user_id = b.driver_user_id`,
    joins: {
      riders: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS total FROM transport_student_assignments a
           WHERE a.bus_id = b.bus_id AND a.organization_id = b.organization_id AND a.active
        ) rid ON TRUE`,
    },
    defaultColumns: ["bus", "license_plate", "capacity", "riders", "driver", "status"],
    defaultSort: { key: "bus", dir: "asc" },
    columns: {
      bus: { label: "Bus", expression: busName("b") },
      bus_number: { label: "Bus number", expression: "b.bus_number" },
      license_plate: { label: "License plate", expression: "b.license_plate" },
      vehicle: { label: "Vehicle", expression: "NULLIF(TRIM(CONCAT_WS(' ', b.vehicle_year, b.vehicle_make, b.vehicle_model)), '')" },
      vehicle_color: { label: "Color", expression: "b.vehicle_color" },
      fuel_type: { label: "Fuel", expression: "b.fuel_type" },
      odometer: { label: "Odometer", expression: "b.odometer", type: "number" },
      capacity: { label: "Seats", expression: "b.capacity", type: "number" },
      riders: { label: "Riders", expression: "rid.total", type: "number", join: "riders" },
      driver: { label: "Driver", expression: fullName("d") },
      status: { label: "Status", expression: initcap("b.status") },
      added_at: { label: "Added", expression: "b.created_at", type: "datetime" },
    },
    criteria: [
      textCriterion("search", "Bus", fieldsMatch(["b.bus_name", "b.bus_number", "b.license_plate"])),
      selectCriterion("status", "Status", "b.status", distinctOptions("transport_buses", "status")),
      dateCriterion("Added between", "b.created_at"),
    ],
  },

  transport_driver_list: {
    title: "Drivers",
    variant: "Drivers",
    permission: "transport_drivers",
    requires: "transport",
    orgWide: true,
    organizationExpression: "dv.organization_id",
    classExpression: null,
    stableOrderExpressions: ["dv.driver_id"],
    from: `FROM transport_drivers dv
      LEFT JOIN transport_buses b ON b.bus_id = dv.assigned_bus_id AND b.organization_id = dv.organization_id
      LEFT JOIN transport_routes r ON r.route_id = dv.assigned_route_id AND r.organization_id = dv.organization_id`,
    joins: {
      trips: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS total, MAX(t.started_at) AS last_trip FROM transport_trip_sessions t
           WHERE t.driver_user_id = dv.user_id AND t.organization_id = dv.organization_id
        ) tr ON TRUE`,
    },
    defaultColumns: ["driver", "phone", "bus", "route", "trips", "last_trip", "status"],
    defaultSort: { key: "driver", dir: "asc" },
    columns: {
      driver: { label: "Driver", expression: "dv.driver_name" },
      phone: { label: "Phone", expression: "dv.phone" },
      email: { label: "Email", expression: "dv.email" },
      license_number: { label: "License number", expression: "dv.license_number" },
      bus: { label: "Bus", expression: busName("b") },
      route: { label: "Route", expression: "r.route_name" },
      trips: { label: "Trips", expression: "tr.total", type: "number", join: "trips" },
      last_trip: { label: "Last trip", expression: "tr.last_trip", type: "datetime", join: "trips" },
      status: { label: "Status", expression: initcap("dv.status") },
      added_at: { label: "Added", expression: "dv.created_at", type: "datetime" },
    },
    criteria: [
      nameCriterion("search", "Driver", fieldsMatch(["dv.driver_name"])),
      selectCriterion("status", "Status", "dv.status", distinctOptions("transport_drivers", "status")),
      dateCriterion("Added between", "dv.created_at"),
    ],
  },

  transport_routes_list: {
    title: "Routes",
    variant: "Routes",
    permission: "transport_routes",
    requires: "transport",
    orgWide: true,
    organizationExpression: "r.organization_id",
    classExpression: null,
    stableOrderExpressions: ["r.route_id"],
    from: "FROM transport_routes r",
    joins: {
      stops: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS total FROM transport_stops st
           WHERE st.route_id = r.route_id AND st.organization_id = r.organization_id
        ) stp ON TRUE`,
      riders: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS total FROM transport_student_assignments a
           WHERE a.route_id = r.route_id AND a.organization_id = r.organization_id AND a.active
        ) rid ON TRUE`,
    },
    defaultColumns: ["route", "route_code", "stops", "riders", "status"],
    defaultSort: { key: "route", dir: "asc" },
    columns: {
      route: { label: "Route", expression: "r.route_name" },
      route_code: { label: "Code", expression: "r.route_code" },
      stops: { label: "Stops", expression: "stp.total", type: "number", join: "stops" },
      riders: { label: "Riders", expression: "rid.total", type: "number", join: "riders" },
      destination: { label: "Destination", expression: "r.destination_address" },
      status: { label: "Status", expression: initcap("r.route_status") },
      added_at: { label: "Added", expression: "r.created_at", type: "datetime" },
    },
    criteria: [
      textCriterion("search", "Route", fieldsMatch(["r.route_name", "r.route_code"])),
      selectCriterion("status", "Status", "r.route_status", distinctOptions("transport_routes", "route_status")),
      dateCriterion("Added between", "r.created_at"),
    ],
  },
});


// `also` adds to a description only for people who can open that view.
// More views: classes, subjects, assessments one per row, bills, and the emails Managira sent.
const ACTIVE_STUDENT = `COALESCE(s.graduated, FALSE) = FALSE
  AND NOT EXISTS (SELECT 1 FROM archived_student_info arc WHERE arc.student_id = s.student_id AND arc.organization_id = s.organization_id)`;
const AMOUNT_OWED = "GREATEST(COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0) - COALESCE(fa.amount_paid, 0), 0)";
const EMAIL_KIND = `CASE
    WHEN nd.event_type = 'weekly_briefing_parent' THEN 'Weekly briefing (family)'
    WHEN nd.event_type = 'weekly_briefing_student' THEN 'Weekly briefing (student)'
    WHEN nd.event_type = 'weekly_parent_digest' THEN 'Weekly parent update'
    WHEN nd.event_type IN ('weekly_teacher_digest', 'weekly_manager_digest') THEN 'Weekly staff summary'
    WHEN nd.event_type = 'parent_absence_threshold' THEN 'Absence alert'
    WHEN nd.event_type = 'broadcast_event' THEN 'Event'
    WHEN nd.event_type = 'broadcast_announcement' THEN 'Announcement'
    ELSE INITCAP(REPLACE(nd.event_type, '_', ' ')) END`;

Object.assign(REPORTS, {
  classes: {
    releaseFeature: "report_builder_more",
    title: "Classes & subjects",
    variant: "Classes",
    permission: "manage_classes_subjects",
    organizationExpression: "c.organization_id",
    classExpression: "c.class_id",
    baseWhere: "c.obsolete_at IS NULL",
    stableOrderExpressions: ["c.class_id"],
    from: "FROM classes c",
    joins: {
      staff: `LEFT JOIN LATERAL (
          SELECT STRING_AGG(${fullName("u")}, '; ' ORDER BY u.first_name) FILTER (WHERE uc.main) AS main_teacher,
                 STRING_AGG(${fullName("u")}, '; ' ORDER BY u.first_name) FILTER (WHERE COALESCE(uc.assistant, FALSE)) AS assistants,
                 COUNT(DISTINCT u.user_id)::int AS staff_count
            FROM user_classes uc
            JOIN users u ON u.user_id = uc.user_id AND u.organization_id = c.organization_id AND u.removed_at IS NULL
           WHERE uc.class_id = c.class_id
        ) stf ON TRUE`,
      students: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS students,
                 COUNT(*) FILTER (WHERE LOWER(COALESCE(s.gender, '')) IN ('male', 'm', 'boy'))::int AS boys,
                 COUNT(*) FILTER (WHERE LOWER(COALESCE(s.gender, '')) IN ('female', 'f', 'girl'))::int AS girls
            FROM students s
           WHERE s.class_id = c.class_id AND s.organization_id = c.organization_id AND ${ACTIVE_STUDENT}
        ) roll ON TRUE`,
      subjects: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS subjects FROM subjects sub
           WHERE sub.class_id = c.class_id AND sub.organization_id = c.organization_id AND sub.obsolete_at IS NULL
        ) subj ON TRUE`,
    },
    defaultColumns: ["class_name", "main_teacher", "students", "subjects"],
    defaultSort: { key: "class_name", dir: "asc" },
    columns: {
      class_name: { label: "Class", expression: "c.class_name" },
      main_teacher: { label: "Main teacher", expression: "stf.main_teacher", join: "staff" },
      assistants: { label: "Assistant teachers", expression: "stf.assistants", join: "staff" },
      staff_count: { label: "Staff in the class", expression: "stf.staff_count", type: "number", join: "staff" },
      students: { label: "Students", expression: "COALESCE(roll.students, 0)", type: "number", join: "students" },
      boys: { label: "Boys", expression: "COALESCE(roll.boys, 0)", type: "number", join: "students" },
      girls: { label: "Girls", expression: "COALESCE(roll.girls, 0)", type: "number", join: "students" },
      subjects: { label: "Subjects", expression: "COALESCE(subj.subjects, 0)", type: "number", join: "subjects" },
    },
    criteria: [
      classCriterion("c.class_id"),
      {
        key: "term",
        label: "Has subjects in term",
        type: "term",
        where: (bind, value) => `EXISTS (SELECT 1 FROM subjects tsub WHERE tsub.class_id = c.class_id AND tsub.organization_id = c.organization_id AND tsub.term_id = ANY(${bind(value)}::int[]))`,
      },
      nameCriterion("teacher", "Teacher", fieldsMatch(["stf.main_teacher", "stf.assistants"])),
      choiceCriterion("main", "Main teacher", [
        { value: "none", label: "No main teacher", sql: "stf.main_teacher IS NULL" },
        { value: "set", label: "Has a main teacher", sql: "stf.main_teacher IS NOT NULL" },
      ], { join: "staff" }),
    ].map((criterion) => (criterion.key === "teacher" ? { ...criterion, join: "staff" } : criterion)),
  },
  subjects_list: {
    releaseFeature: "report_builder_more",
    title: "Classes & subjects",
    variant: "Subjects",
    permission: "manage_classes_subjects",
    organizationExpression: "sub.organization_id",
    classExpression: "sub.class_id",
    baseWhere: "sub.obsolete_at IS NULL",
    stableOrderExpressions: ["sub.subject_id"],
    from: `FROM subjects sub
      LEFT JOIN classes c ON c.class_id = sub.class_id AND c.organization_id = sub.organization_id
      LEFT JOIN terms t ON t.term_id = sub.term_id AND t.organization_id = sub.organization_id`,
    joins: {
      teachers: `LEFT JOIN LATERAL (
          SELECT STRING_AGG(${fullName("u")}, '; ' ORDER BY u.first_name) AS teachers
            FROM user_subjects us
            JOIN users u ON u.user_id = us.user_id AND u.organization_id = sub.organization_id AND u.removed_at IS NULL
           WHERE us.subject_id = sub.subject_id
        ) tch ON TRUE`,
      // A getter: whether the per-term choices exist is only known once the server has looked.
      get takers() {
        const rule = require("./studentSubjects");
        return `LEFT JOIN LATERAL (
          SELECT COUNT(DISTINCT es.student_id)::int AS students
            FROM enrollments te
            JOIN enrolled_students es ON es.enrollment_id = te.enrollment_id AND es.class_id = sub.class_id
           WHERE te.organization_id = sub.organization_id AND te.term_id = ${rule.currentTermSql("sub.organization_id")}
             AND ${rule.takesSql("es.student_id", "sub.subject_id", rule.currentTermSql("sub.organization_id"))}
        ) tk ON TRUE`;
      },
      assessments: `LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS assessments FROM assessments a
           WHERE a.subject_id = sub.subject_id AND a.organization_id = sub.organization_id AND a.obsolete_at IS NULL
        ) asm ON TRUE`,
    },
    defaultColumns: ["subject_name", "class_name", "teachers", "students"],
    defaultSort: { key: "class_name", dir: "asc" },
    columns: {
      subject_name: { label: "Subject", expression: "sub.subject_name" },
      class_name: { label: "Class", expression: "c.class_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      teachers: { label: "Teachers", expression: "tch.teachers", join: "teachers" },
      students: { label: "Students taking it", expression: "COALESCE(tk.students, 0)", type: "number", join: "takers" },
      assessments: { label: "Assessments", expression: "COALESCE(asm.assessments, 0)", type: "number", join: "assessments" },
    },
    criteria: [
      classCriterion("sub.class_id"),
      termCriterion("sub.term_id"),
      nameCriterion("subject", "Subject", fieldsMatch(["sub.subject_name"])),
      choiceCriterion("teacher", "Teacher", [
        { value: "none", label: "No teacher", sql: "tch.teachers IS NULL" },
        { value: "set", label: "Has a teacher", sql: "tch.teachers IS NOT NULL" },
      ], { join: "teachers" }),
    ],
  },
  assessment_list: {
    releaseFeature: "report_builder_more",
    title: "Assessments",
    variant: "Assessments list",
    permission: "manage_assessments",
    requires: "assessments",
    organizationExpression: "a.organization_id",
    classExpression: "a.class_id",
    baseWhere: "a.obsolete_at IS NULL",
    stableOrderExpressions: ["a.assessment_id"],
    from: `FROM assessments a
      LEFT JOIN classes c ON c.class_id = a.class_id AND c.organization_id = a.organization_id
      LEFT JOIN subjects sub ON sub.subject_id = a.subject_id AND sub.organization_id = a.organization_id
      LEFT JOIN terms t ON t.term_id = a.term_id AND t.organization_id = a.organization_id`,
    joins: {
      results: `LEFT JOIN LATERAL (
          SELECT COUNT(*) FILTER (WHERE ar.score IS NOT NULL OR NULLIF(TRIM(ar.choice_label), '') IS NOT NULL)::int AS recorded,
                 ROUND(AVG(ar.score * 100.0 / NULLIF(a.max_score, 0)) FILTER (WHERE ar.score IS NOT NULL), 1) AS average
            FROM assessment_results ar
           WHERE ar.assessment_id = a.assessment_id AND ar.organization_id = a.organization_id
        ) res ON TRUE`,
    },
    defaultColumns: ["assessment_name", "class_name", "subject_name", "max_score", "recorded", "average"],
    defaultSort: { key: "class_name", dir: "asc" },
    columns: {
      assessment_name: { label: "Assessment", expression: "a.title" },
      class_name: { label: "Class", expression: "c.class_name" },
      subject_name: { label: "Subject", expression: "sub.subject_name" },
      term_name: { label: "Term", expression: "t.term_name" },
      category: { label: "Category", expression: "a.category" },
      max_score: { label: "Out of", expression: "a.max_score", type: "number" },
      weight: { label: "Weight", expression: "a.weight", type: "number" },
      opens: { label: "Opens", expression: "a.edit_window_start", type: "datetime" },
      closes: { label: "Closes", expression: "a.edit_window_end", type: "datetime" },
      locked: { label: "Scores", expression: "CASE WHEN COALESCE(a.is_locked, FALSE) THEN 'Locked' ELSE 'Open' END" },
      recorded: { label: "Scores recorded", expression: "COALESCE(res.recorded, 0)", type: "number", join: "results" },
      average: { label: "Average %", expression: "res.average", type: "number", join: "results" },
    },
    criteria: [
      classCriterion("a.class_id"),
      termCriterion("a.term_id"),
      selectCriterion("subject", "Subject", "a.subject_id",
        "SELECT subject_id::text AS value, subject_name AS label FROM subjects WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY subject_name LIMIT 200"),
      nameCriterion("title", "Assessment", fieldsMatch(["a.title"])),
      choiceCriterion("locked", "Scores", [
        { value: "open", label: "Open", sql: "COALESCE(a.is_locked, FALSE) = FALSE" },
        { value: "locked", label: "Locked", sql: "COALESCE(a.is_locked, FALSE) = TRUE" },
      ]),
      choiceCriterion("recorded", "Scores recorded", [
        { value: "none", label: "None yet", sql: "COALESCE(res.recorded, 0) = 0" },
        { value: "some", label: "At least one", sql: "COALESCE(res.recorded, 0) > 0" },
      ], { join: "results" }),
    ],
  },
  bills: {
    releaseFeature: "report_builder_more",
    title: "Fees & payments",
    variant: "Bills",
    permission: "paygira_org_bills",
    requires: "fees",
    orgWide: true,
    organizationExpression: "b.organization_id",
    classExpression: null,
    stableOrderExpressions: ["b.bill_id"],
    from: `FROM finance_bills b
      LEFT JOIN terms t ON t.term_id = b.term_id AND t.organization_id = b.organization_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS students,
               COALESCE(SUM(COALESCE(fa.amount, 0) + COALESCE(fa.late_fee_applied, 0)), 0) AS billed,
               COALESCE(SUM(COALESCE(fa.amount_paid, 0)), 0) AS paid,
               COALESCE(SUM(${AMOUNT_OWED}), 0) AS owed,
               COUNT(*) FILTER (WHERE ${AMOUNT_OWED} > 0)::int AS owing
          FROM finance_bill_assignments fa
         WHERE fa.bill_id = b.bill_id AND fa.organization_id = b.organization_id
      ) agg ON TRUE`,
    defaultColumns: ["bill", "due_date", "students", "billed", "paid", "owed"],
    defaultSort: { key: "due_date", dir: "desc" },
    columns: {
      bill: { label: "Bill", expression: "b.title" },
      bill_type: { label: "Bill type", expression: initcap("b.bill_type") },
      bill_kind: { label: "Kind of bill", expression: "to_jsonb(b)->>'kind'" },
      term_name: { label: "Term", expression: "t.term_name" },
      repeats: { label: "Repeats", expression: initcap("COALESCE(NULLIF(b.recurrence, ''), 'once')") },
      status: { label: "Status", expression: initcap("b.status") },
      created_at: { label: "Created", expression: "b.created_at", type: "datetime" },
      due_date: { label: "Due", expression: "b.due_date", type: "date" },
      students: { label: "Students billed", expression: "agg.students", type: "number" },
      billed: { label: "Billed", expression: "agg.billed", type: "money" },
      paid: { label: "Paid", expression: "agg.paid", type: "money" },
      owed: { label: "Still owed", expression: "agg.owed", type: "money" },
      owing: { label: "Students owing", expression: "agg.owing", type: "number" },
    },
    criteria: [
      termCriterion("b.term_id"),
      nameCriterion("bill", "Bill", fieldsMatch(["b.title"])),
      selectCriterion("status", "Status", "b.status", distinctOptions("finance_bills", "status")),
      choiceCriterion("owed", "Balance", [
        { value: "owing", label: "Still owed", sql: "agg.owed > 0" },
        { value: "cleared", label: "Paid in full", sql: "agg.owed <= 0" },
      ]),
      dateCriterion("Due between", "b.due_date"),
    ],
  },
  email_log: {
    releaseFeature: "report_builder_more",
    title: "Messages sent",
    variant: "Emails from Managira",
    permission: "mailroom",
    orgWide: true,
    organizationExpression: "nd.organization_id",
    classExpression: null,
    stableOrderExpressions: ["nd.dispatch_id"],
    from: "FROM notification_dispatches nd",
    defaultColumns: ["sent_at", "kind", "recipient", "subject", "status"],
    defaultSort: { key: "sent_at", dir: "desc" },
    columns: {
      sent_at: { label: "Sent", expression: "COALESCE(nd.sent_at, nd.created_at)", type: "datetime" },
      kind: { label: "Kind", expression: EMAIL_KIND },
      recipient: { label: "To", expression: "nd.recipient_email" },
      recipient_kind: { label: "Recipient", expression: initcap("COALESCE(nd.recipient_kind, '')") },
      subject: { label: "Subject", expression: "nd.subject" },
      status: { label: "Status", expression: initcap("nd.status") },
      problem: { label: "Problem", expression: "nd.error_message" },
    },
    criteria: [
      dateCriterion("Sent between", "nd.created_at"),
      choiceCriterion("kind", "Kind", [
        { value: "briefing", label: "Weekly briefings", sql: "nd.event_type LIKE 'weekly_briefing_%'" },
        { value: "digest", label: "Weekly updates and summaries", sql: "nd.event_type IN ('weekly_parent_digest', 'weekly_teacher_digest', 'weekly_manager_digest')" },
        { value: "absence", label: "Absence alerts", sql: "nd.event_type = 'parent_absence_threshold'" },
        { value: "school", label: "Events and announcements", sql: "nd.event_type LIKE 'broadcast_%'" },
      ]),
      choiceCriterion("status", "Status", [
        { value: "sent", label: "Sent", sql: "nd.status = 'sent'" },
        { value: "failed", label: "Not delivered", sql: "nd.status = 'failed'" },
        { value: "queued", label: "Waiting", sql: "nd.status = 'queued'" },
      ]),
      textCriterion("recipient", "Recipient", fieldsMatch(["nd.recipient_email"])),
    ],
  },
});

// "Open in Managira": a column that links each row to its page in Managira (the student's page,
// a member of staff, a parent, a class). The page is built from record ids only, shown as an Open
// link on screen and as the page's full address in a downloaded or emailed file. Each link column
// carries the permission its page needs, so nobody is offered a page that would turn them away.
const LINK_KINDS = {
  student: { key: "student_link", label: "Student page", path: (id) => `'/common/studentDetails?studentId=' || ${id}`, permission: "manage_students" },
  staff: { key: "staff_link", label: "Staff page", path: (id) => `'/common/employeeDetails?userId=' || ${id}`, permission: "manage_employees" },
  parent: { key: "parent_link", label: "Parent page", path: (id) => `'/common/guardianDetails?source=profile&guardianId=' || ${id}`, permission: "manage_guardians" },
  class: { key: "class_link", label: "Class page", path: (id) => `'/common/classDashboard/' || ${id}` },
};
const RECORD_LINKS = {
  students: [["student", "s.student_id"]],
  enrollments: [["student", "s.student_id"]],
  assessment_results: [["student", "s.student_id"]],
  online_tests: [["student", "s.student_id"]],
  merit_ranking: [["student", "s.student_id"]],
  merit_subjects: [["student", "s.student_id"]],
  attendance: [["student", "s.student_id"]],
  attendance_summary: [["student", "s.student_id"]],
  class_attendance: [["class", "x.class_id"]],
  lunch: [["student", "s.student_id"]],
  lunch_summary: [["student", "s.student_id"]],
  class_lunch: [["class", "x.class_id"]],
  parents: [["parent", "gp.guardian_id"]],
  parent_messages: [["student", "s.student_id"]],
  report_history: [["student", "s.student_id"]],
  staff: [["staff", "u.user_id"]],
  custom_answers: [["student", "s.student_id"]],
  fee_balances: [["student", "s.student_id"]],
  payments: [["student", "s.student_id"]],
  transport_riders: [["student", "s.student_id"]],
  transport_requests: [["student", "s.student_id"]],
  transport_arrivals: [["student", "s.student_id"]],
  transport_driver_reports: [["student", "s.student_id"]],
  transport_driver_list: [["staff", "dv.user_id"]],
  classes: [["class", "c.class_id"]],
  subjects_list: [["class", "sub.class_id"]],
  assessment_list: [["class", "a.class_id"]],
};
Object.entries(RECORD_LINKS).forEach(([name, links]) => {
  const report = REPORTS[name];
  if (!report) return;
  links.forEach(([kind, id]) => {
    const link = LINK_KINDS[kind];
    report.columns[link.key] = {
      label: link.label,
      expression: `CASE WHEN ${id} IS NULL THEN NULL ELSE ${link.path(id)} END`,
      type: "link",
      requires: "links",
      ...(link.permission ? { permission: link.permission } : {}),
    };
  });
});

const FAMILIES = [
  { key: "students", group: "Students", title: "Students", description: "Profiles, class, parents, bus and status, current and former", also: { custom_answers: ", and answers to your custom forms" }, views: ["students", "custom_answers"] },
  { key: "admissions", group: "Students", title: "Admissions & enrollment", description: "Online applications and enrollment by term", views: ["admissions", "enrollments"] },
  { key: "assessments", group: "Students", title: "Assessments", description: "Recorded scores and online tests", also: { assessment_list: ", and each assessment's progress" }, views: ["assessment_results", "online_tests", "assessment_list"] },
  { key: "merit", group: "Students", title: "Merit sheet", description: "Class rankings by term: totals, averages, grades, positions and remarks", views: ["merit_ranking", "merit_subjects"] },
  { key: "attendance", group: "Students", title: "Attendance", description: "Daily marks, totals per student and class counts", also: { lunch: ", and lunch" }, views: ["attendance", "attendance_summary", "class_attendance", "lunch", "lunch_summary", "class_lunch"] },
  { key: "parents", group: "Parents & messages", title: "Parents & guardians", description: "Contacts, children and parent portal access", views: ["parents"] },
  { key: "parent_messages", group: "Parents & messages", title: "Parent messages", description: "Messages from parents and how they were handled", views: ["parent_messages"] },
  { key: "messages", group: "Parents & messages", title: "Messages sent", description: "Emails, texts and report cards, and undelivered emails", also: { email_log: ", and the emails Managira sent for the school" }, views: ["message_delivery", "email_log", "failed_emails"] },
  { key: "report_cards", group: "Parents & messages", title: "Report card history", description: "Every report card and transcript printed, posted or sent, and how each ended, student by student", also: { report_history_summary: ", and a count per class" }, views: ["report_history", "report_history_summary"] },
  { key: "staff", group: "School", title: "Staff", description: "Staff contacts, roles, classes and tasks", also: { classes: ", plus class and subject lists" }, views: ["staff", "staff_tasks", "classes", "subjects_list"] },
  { key: "fees", group: "School", title: "Fees & payments", description: "Balances owed and payments received", also: { bills: ", and each bill's totals" }, views: ["fee_balances", "payments", "bills"] },
  { key: "school_updates", group: "School", title: "Announcements & events", description: "Posts to staff and parents, and calendar events", views: ["announcements", "events"] },
  { key: "activity_log", group: "School", title: "Activity log", description: "Who did what in the app, and when", views: ["activity_log", "activity_audit"] },
  { key: "transport_people", group: "Transportation", title: "Riders & requests", description: "Who rides which bus, and requests for a bus", views: ["transport_riders", "transport_requests"] },
  { key: "transport_trips", group: "Transportation", title: "Trips & reports", description: "Trips driven, arrival checks and driver reports", views: ["transport_trips", "transport_arrivals", "transport_driver_reports"] },
  { key: "transport_fleet", group: "Transportation", title: "Buses, drivers & routes", description: "The fleet, its drivers and the routes they run", views: ["transport_buses_list", "transport_driver_list", "transport_routes_list"] },
];
const GROUP_ORDER = ["Students", "Parents & messages", "School", "Transportation"];

// Class and term lead every filter list, in that order.
const FILTER_ORDER = { class: 0, term: 1 };
Object.values(REPORTS).forEach((report) => {
  report.criteria.sort((a, b) => (FILTER_ORDER[a.type] ?? 2) - (FILTER_ORDER[b.type] ?? 2));
});

// School features some reports, columns and criteria depend on ($1 = organization id).
// The school's plan, from the same cached list every page already uses.
async function planHas(db, organizationId, names) {
  const { resolvePlanForOrganization } = require("./accessCache");
  const plan = await resolvePlanForOrganization(db, organizationId);
  if (!plan?.planId) return false;
  const features = await cacheManager.getOrFetch(
    "organization",
    `access:allowed-features:${organizationId}:${plan.planId}`,
    async () => (await db.query(
      `SELECT f.feature_name FROM features f JOIN plan_features pf ON pf.feature_id = f.id WHERE pf.plan_id = $1`,
      [plan.planId]
    )).rows.map((row) => row.feature_name),
    { ttl: 90 }
  );
  return (require("./planCatalog").withCore(Array.isArray(features) ? features : [], organizationId) || []).some((name) => names.includes(name));
}

const tableExists = (...tables) => async (db) => (await db.query(
  "SELECT COUNT(*)::int AS found FROM unnest($1::text[]) AS name WHERE to_regclass('public.' || name) IS NOT NULL",
  [tables]
)).rows[0]?.found === tables.length;

const FEATURES = {
  transport: "SELECT EXISTS (SELECT 1 FROM transport_routes WHERE organization_id = $1) AS available",
  // Newer tables: their reports appear once the school's database has them.
  transportChecks: tableExists("transport_trip_arrivals", "transport_driver_reports"),
  transportRequests: tableExists("transport_student_requests"),
  // The Custom editor's tables (kept in memory once they exist).
  customForms: (db) => require("./customForms").ready(db),
  // Fee reports need PayGira in the plan, and the school using it.
  fees: async (db, organizationId) => (await planHas(db, organizationId, ["PayGira", "Pay Gira", "PayGira & Payments", "PayGira and Payments"]))
    && (await db.query("SELECT EXISTS (SELECT 1 FROM finance_bills WHERE organization_id = $1) AS available", [organizationId])).rows[0]?.available,
  merit: (db, organizationId) => planHas(db, organizationId, ["Class Base Merit Sheet", "Class Base Merrit sheet"]),
  profile: (db, organizationId) => planHas(db, organizationId, ["Student and Guardian Profile", "Student and Guadian Profile"]),
  assessments: (db, organizationId) => planHas(db, organizationId, ["Assessment Tracking", "Assessment tracking feature"]),
  // Attendance and lunch the school turned off in Managira (Class & notif. settings, School) have no reports or columns.
  attendance: async (db, organizationId) => (await require("./schoolServices").attendanceOn(db, organizationId))
    && planHas(db, organizationId, ["Attendance Tracking", "Attendance tracking feature"]),
  // The attendance calendar's tables (made on the first visit to attendance pages).
  attendanceCalendar: async (db, organizationId) => (await require("./schoolServices").attendanceOn(db, organizationId))
    && tableExists("organization_attendance_calendars", "organization_attendance_calendar_days")(db),
  // Lunch is taken on the class attendance page: its table made, and attendance in the plan.
  lunch: async (db, organizationId) => (await require("./schoolServices").lunchOn(db, organizationId))
    && (await tableExists("class_lunch")(db))
    && planHas(db, organizationId, ["Attendance Tracking", "Attendance tracking feature"]),
  website: (db, organizationId) => planHas(db, organizationId, ["School Website", "SchoolWebsite"]),
  // Open in Managira link columns (released by report_builder_more).
  links: async (db, organizationId) => require("./shards/features").isOn("report_builder_more", { organizationId: Number(organizationId) }),
  // The class history columns of the Enrollment report (feature class_placements, once its table exists).
  placements: async (db, organizationId) => require("./shards/features").isOn("class_placements", { organizationId: Number(organizationId) })
    && (await tableExists("class_placements")(db)),
  // The Answer column: what a Yes / No assessment or a score with an answer gave (feature assessment_answers).
  answers: async (db, organizationId) => require("./shards/features").isOn("assessment_answers", { organizationId: Number(organizationId) }),
};

const PAGE_SIZES = [25, 50, 100];
const PAGE_SIZE = 25;
// The most rows each kind of file takes. A CSV is plain text and cheap at any size; an Excel or
// Word file is built in memory (100,000 rows of Excel needs about 1 GB), so they take fewer.
const EXPORT_ROWS = Object.freeze({ csv: 100000, xlsx: 25000, docx: 10000 });
const MAX_EXPORT_ROWS = EXPORT_ROWS.csv;
const exportRowsFor = (format) => EXPORT_ROWS[format] || EXPORT_ROWS.xlsx;

function getReport(reportType) {
  const key = String(reportType || "");
  return Object.hasOwn(REPORTS, key) ? REPORTS[key] : null;
}

// Columns and criteria can carry their own permission (fee figures need the
// fee permission even on the student roster).
// `granted` holds the person's permissions plus "feature:<name>" for features the school uses.
const holdsAny = (granted, keys) => [].concat(keys).some((key) => granted.has(key));
const allowedBy = (granted) => (item) => !granted
  || ((!item.permission || holdsAny(granted, item.permission)) && (!item.requires || granted.has(`feature:${item.requires}`)));

// The reader's id when this report shows them only their own rows; otherwise null.
const ownRowsFor = (report, granted, userId) => (report.fullAccess && !holdsAny(granted, report.fullAccess) ? (userId || 0) : null);

function normalizeColumns(report, selectedColumns, granted = null) {
  const requested = Array.isArray(selectedColumns) ? selectedColumns : [];
  const allowed = allowedBy(granted);
  const valid = [...new Set(requested.filter((key) =>
    typeof key === "string" && Object.hasOwn(report.columns, key) && allowed(report.columns[key])))];
  return valid.length ? valid : report.defaultColumns.filter((key) => allowed(report.columns[key]));
}

function normalizeDate(value) {
  const raw = String(value || "");
  if (!raw) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw ? null : raw;
}

// Keeps only criteria this report defines, with values of the right shape.
// Returns { values, error }.
function normalizeCriteria(report, criteria = {}, granted = null) {
  const safe = criteria && typeof criteria === "object" && !Array.isArray(criteria) ? criteria : {};
  const allowed = allowedBy(granted);
  const values = {};
  for (const definition of report.criteria || []) {
    if (!Object.hasOwn(safe, definition.key) || !allowed(definition)) continue;
    const raw = safe[definition.key];
    if (definition.type === "date") {
      const range = raw && typeof raw === "object" ? raw : {};
      const from = normalizeDate(range.from);
      const to = normalizeDate(range.to);
      if (from === null || to === null) return { values, error: "Enter dates in a valid YYYY-MM-DD format." };
      if (from && to && from > to) return { values, error: "The start date must be before the end date." };
      if (from || to) values[definition.key] = { from, to };
      continue;
    }
    // Class, term and list filters accept one or more values (older saved
    // reports stored a single value).
    if (["class", "term", "select"].includes(definition.type)) {
      const list = [...new Set((Array.isArray(raw) ? raw : [raw])
        .map((item) => String(item ?? "").replace(/\u0000/g, "").trim().slice(0, 100)).filter(Boolean))].slice(0, 200);
      const picked = definition.type === "select"
        ? list
        : list.filter((item) => /^\d+$/.test(item)).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
      if (picked.length) values[definition.key] = picked;
      continue;
    }
    const text = String(raw ?? "").replace(/\u0000/g, "").trim().slice(0, definition.type === "text" ? 500 : 100);
    if (!text) continue;
    if (definition.type === "scale") {
      const scale = scaleValue(text);
      if (scale) values[definition.key] = scale;
      else return { values, error: "Subject scaling: enter a number between 1 and 1000." };
    } else if (definition.type === "choice") {
      if (definition.options.some((option) => option.value === text)) values[definition.key] = text;
    } else {
      values[definition.key] = text;
    }
  }
  return { values, error: null };
}

function normalizeSort(report, columns, sort) {
  const requested = sort && typeof sort === "object" ? sort : {};
  const fallback = report.defaultSort && columns.includes(report.defaultSort.key)
    ? report.defaultSort
    : { key: columns[0], dir: "asc" };
  const key = columns.includes(requested.key) ? requested.key : fallback.key;
  const dir = requested.key === key && ["asc", "desc"].includes(requested.dir)
    ? requested.dir
    : (key === fallback.key ? fallback.dir : "asc");
  return { key, dir };
}

// Builds the count and data queries for one run. Both share the same bound
// values; the data query adds LIMIT/OFFSET at the end.
// The classes whose own Take attendance / Take lunch switch is off (or the school's): their attendance and lunch rows
// and figures are left out of every report. { attendance: [classId], lunch: [classId] }.
async function loadOffClasses(db, organizationId) {
  const none = { attendance: [], lunch: [] };
  try {
    const svc = require("./schoolServices");
    const ids = (await db.query("SELECT class_id FROM classes WHERE organization_id = $1", [organizationId])).rows.map((r) => Number(r.class_id));
    const byClass = await svc.classServicesFor(db, organizationId, ids);
    return {
      attendance: ids.filter((id) => byClass.get(id) && !byClass.get(id).attendance),
      lunch: ids.filter((id) => byClass.get(id) && !byClass.get(id).lunch),
    };
  } catch (error) {
    return none;
  }
}
// Class ids are whole numbers from the database, so they are written into the SQL as they are.
const idArray = (ids) => `ARRAY[${ids.map(Number).filter(Number.isInteger).join(",")}]::int[]`;

function buildQueries(report, { columns, criteria = {}, organizationId, allowedClassIds = null, ownRowsOf = null, offClasses = null, sort, limit, offset = 0 }) {
  const values = [organizationId];
  const bind = (value) => {
    values.push(value);
    return `$${values.length}`;
  };

  // A grouped report's `from` may add a join only when a chosen column needs it.
  const fromSql = typeof report.from === "function" ? report.from(bind, criteria, columns) : report.from;
  const clauses = [`${report.organizationExpression} = $1`];
  if (report.baseWhere) clauses.push(report.baseWhere);
  if (ownRowsOf !== null) clauses.push(report.ownerWhere(bind, ownRowsOf));
  if (allowedClassIds) {
    if (report.orgWide) { /* Not about any one class: the report's permission decides. */ }
    else if (!allowedClassIds.length || !report.classExpression) clauses.push("1 = 0");
    else clauses.push(`${report.classExpression} = ANY(${bind(allowedClassIds)}::int[])`);
  }
  // A class that doesn't take attendance (or lunch) has no rows in the attendance (or lunch) reports.
  const offList = offClasses && (report.requires === "attendance" ? offClasses.attendance : report.requires === "lunch" ? offClasses.lunch : null);
  if (offList && offList.length && report.classExpression && !report.orgWide) {
    clauses.push(`(${report.classExpression} IS NULL OR NOT (${report.classExpression} = ANY(${idArray(offList)})))`);
  }
  const criteriaJoins = new Set();
  for (const definition of report.criteria || []) {
    if (!Object.hasOwn(criteria, definition.key) || definition.inFrom) continue;
    const clause = definition.where(bind, criteria[definition.key]);
    if (!clause) continue;
    clauses.push(clause);
    if (definition.join) criteriaJoins.add(definition.join);
  }
  // A merit sheet ranks one term: with no term chosen it is the current term (when the school has
  // one), never every term at once (last year's class lists ranked beside this year's).
  if (report.currentTermByDefault && !criteria.term) {
    const termExpression = (report.criteria || []).find((definition) => definition.key === "term")?.termExpression;
    if (termExpression) {
      const current = "SELECT ct.term_id FROM terms ct WHERE ct.organization_id = $1 AND (COALESCE(ct.current_term, FALSE) OR COALESCE(ct.current, FALSE))";
      clauses.push(`(NOT EXISTS (${current}) OR ${termExpression} IN (${current}))`);
    }
  }
  const whereSql = clauses.join(" AND ");
  const order = normalizeSort(report, columns, sort);
  const dataJoins = new Set(criteriaJoins);
  columns.forEach((key) => { if (report.columns[key].join) dataJoins.add(report.columns[key].join); });
  const attOffSql = offClasses && offClasses.attendance.length ? `s.class_id = ANY(${idArray(offClasses.attendance)})` : "FALSE";
  const joinSql = (names) => [...names].map((name) => String(report.joins[name]).split("/*ATT_OFF*/").join(attOffSql)).join("\n");

  // Plain dates are returned as text so they never shift with the server's time zone.
  const direction = order.dir === "desc" ? "DESC" : "ASC";
  const stableOrder = report.stableOrderExpressions.map((expression) => `${expression} ${direction}`).join(", ");
  const selections = columns.map((key) => {
    const column = report.columns[key];
    // A row number ("No") counts down the rows in the order they're shown; sorted by itself, it is
    // its own order (names).
    if (column.rowNumber && order.key !== key) {
      return `ROW_NUMBER() OVER (ORDER BY ${report.columns[order.key].expression} ${direction} NULLS LAST, ${stableOrder}) AS "${key}"`;
    }
    const expression = column.type === "date" ? `TO_CHAR(${column.expression}, 'YYYY-MM-DD')` : column.expression;
    return `${expression} AS "${key}"`;
  }).join(", ");

  const countSql = `SELECT COUNT(*)::int AS total ${fromSql} ${joinSql(criteriaJoins)} WHERE ${whereSql}`;
  let dataSql = `SELECT ${selections} ${fromSql} ${joinSql(dataJoins)} WHERE ${whereSql}
    ORDER BY ${report.columns[order.key].expression} ${direction} NULLS LAST, ${stableOrder}`;
  const dataValues = [...values];
  if (Number.isInteger(limit)) {
    dataValues.push(limit);
    dataSql += ` LIMIT $${dataValues.length}`;
    if (offset > 0) {
      dataValues.push(offset);
      dataSql += ` OFFSET $${dataValues.length}`;
    }
  }
  // Totals over every matching record (not just this page), overall or per class.
  let summary = null;
  const totalsMode = criteria.totals;
  const measured = columns.filter((key) => ["number", "money"].includes(report.columns[key].type) && totalKind(report.columns[key]) !== "none");
  if (totalsMode && measured.length) {
    const classColumn = totalsMode === "class" ? report.columns.class_name : null;
    const summaryJoins = new Set(criteriaJoins);
    measured.forEach((key) => { if (report.columns[key].join) summaryJoins.add(report.columns[key].join); });
    if (classColumn && classColumn.join) summaryJoins.add(classColumn.join);
    const aggregates = measured.map((key, i) => {
      const expression = `(${report.columns[key].expression})::numeric`;
      return `SUM(${expression}) AS "s${i}", AVG(${expression}) AS "a${i}", COUNT(${expression}) AS "c${i}"`;
    }).join(", ");
    const group = classColumn ? `COALESCE((${classColumn.expression})::text, 'No class')` : "'All'";
    summary = {
      sql: `SELECT ${group} AS grp, COUNT(*)::int AS records, ${aggregates} ${fromSql} ${joinSql(summaryJoins)} WHERE ${whereSql}
        ${classColumn ? `GROUP BY ROLLUP (${group}) ORDER BY GROUPING(${group}), 1` : ""}`,
      values,
      measured: measured.map((key) => ({ key, kind: totalKind(report.columns[key]) })),
      byClass: Boolean(classColumn),
    };
  }
  return { count: { sql: countSql, values }, data: { sql: dataSql, values: dataValues }, sort: order, summary };
}

// How a number column adds up: amounts and counts get a total and an
// average; percentages, averages and rates only an average; positions and
// sizes neither (adding them up means nothing).
function totalKind(column) {
  if (column.total === "none") return "none";
  const label = String(column.label || "");
  if (/position|rank|class size|\bid\b|year/i.test(label)) return "none";
  if (/%|percent|average|rate|^age$|out of/i.test(label)) return "average";
  return "total";
}

// "Totals" (Summary section): sums and averages under the results.
Object.values(REPORTS).forEach((report) => {
  const numbers = Object.values(report.columns || {}).filter((column) => ["number", "money"].includes(column.type) && totalKind(column) !== "none");
  if (!numbers.length || !Array.isArray(report.criteria)) return;
  report.criteria.push({
    key: "totals",
    label: "Totals",
    type: "choice",
    group: "Summary",
    inFrom: true,
    options: [
      { value: "all", label: "Totals for all records" },
      ...(report.columns.class_name ? [{ value: "class", label: "Totals per class" }] : []),
    ],
    where: () => null,
  });
});

// One criterion per key: a report's own definition (listed after the shared
// ones) replaces the shared one in its place.
Object.values(REPORTS).forEach((report) => {
  if (!Array.isArray(report.criteria)) return;
  const last = new Map(report.criteria.map((criterion) => [criterion.key, criterion]));
  const seen = new Set();
  report.criteria = report.criteria.filter((criterion) => !seen.has(criterion.key) && seen.add(criterion.key)).map((criterion) => last.get(criterion.key));
});
// Every report with a term can also be narrowed to, shown and sorted by school year.
const schoolYearOf = (termExpression) => `(SELECT sy3.year_label FROM terms t3
    JOIN school_years sy3 ON sy3.id = t3.school_year_id AND sy3.organization_id = t3.organization_id
   WHERE t3.term_id = ${termExpression})`;
Object.values(REPORTS).forEach((report) => {
  const term = (report.criteria || []).find((criterion) => criterion.key === "term" && criterion.termExpression);
  if (!term) return;
  if (!report.criteria.some((criterion) => criterion.key === "school_year")) {
    report.criteria.splice(report.criteria.indexOf(term) + 1, 0, selectCriterion("school_year", "School year",
      `(SELECT t4.school_year_id FROM terms t4 WHERE t4.term_id = ${term.termExpression})`,
      "SELECT id::text AS value, year_label AS label FROM school_years WHERE organization_id = $1 ORDER BY year_label DESC LIMIT 50"));
  }
  if (report.columns && !Object.values(report.columns).some((column) => column.label === "School year")) {
    report.columns.school_year = { label: "School year", expression: schoolYearOf(term.termExpression) };
  }
});

// The Students report already has "Born between" and "Hometown or address".
REPORTS.students.criteria = REPORTS.students.criteria.filter((criterion) => !["dob", "home_address"].includes(criterion.key));

module.exports = {
  loadOffClasses,
  subjectTotalsSql: subjectTotals,
  REPORTS,
  FAMILIES,
  FEATURES,
  GROUP_ORDER,
  PAGE_SIZES,
  PAGE_SIZE,
  MAX_EXPORT_ROWS,
  EXPORT_ROWS,
  exportRowsFor,
  getReport,
  allowedBy,
  ownRowsFor,
  splitTerms,
  normalizeColumns,
  normalizeCriteria,
  normalizeSort,
  buildQueries,
};
