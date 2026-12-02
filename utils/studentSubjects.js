// Which students a subject belongs to, in one place (gradebook, report cards, report templates and the
// parent and student portals all read it).
//
// Two ways to say it, per subject and term:
//
// 1. Explicit (tables subject_term_settings / subject_term_students, 2027-01-24_subject_takers.sql). A
//    subject's record for a term says whether it is for the whole class (chosen_only = false) or only for
//    the pupils listed (chosen_only = true, which may be nobody yet). Each term has its own record, so a
//    pupil dropping an elective in semester 2 leaves semester 1 as it was. Anyone with a result in the
//    subject that term keeps it. Edit student, adding a subject and the term carry-over write these.
// 2. Where a subject has no record for a term (everything saved before the migration, and terms nobody has
//    edited), the older rule applies unchanged. Edit student › Subjects (and Add student, and a promotion
//    carrying a pupil's subjects to their new class) gives a pupil their own list of subjects in their
//    class (student_subjects). A pupil takes a subject unless BOTH:
//      - classmates enrolled in that class this term are listed for it (the subject is given to particular
//        pupils), and
//      - the pupil has a list of their own in that class that leaves it out.
//    So a pupil nobody ticked subjects for takes every subject of their class (one new pupil's ticks never
//    hide the rest of the class), a subject nobody in the class is listed for this term is the whole class's
//    (last year's pupils, who moved up, don't limit it), and anyone with a result in the subject keeps it.
//
// Only the explicit records and lists decide: `student_term_subjects` is also filled by saving a score, so
// one pupil's first mark in a whole-class subject never turns it into a subject "for them only".
// Until the migration has run (`ready()`), only the older rule is used.

const { alreadyThere } = require("./schemaHas");

let explicitReady = false;
let watching = false;

// True once the explicit tables exist. takesSql is built synchronously, so this is kept up to date by
// `checkReady` (at start-up, and every minute until the tables are there).
const ready = () => explicitReady;

async function checkReady(db) {
  if (explicitReady) return true;
  if (await alreadyThere(db, { tables: ["subject_term_settings", "subject_term_students"] })) explicitReady = true;
  return explicitReady;
}

function watch(db) {
  checkReady(db).catch(() => {});
  if (watching || explicitReady) return;
  watching = true;
  const timer = setInterval(() => {
    checkReady(db).then((ok) => { if (ok) clearInterval(timer); }).catch(() => {});
  }, 60000);
  if (timer.unref) timer.unref();
}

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

// The rule for a subject with no record of its own for the term.
function legacyTakesSql(student, subject, term) {
  return `(
    NOT ${classmatesListed(subject, term)}
    OR NOT ${ownList(student, subject)}
    OR EXISTS (SELECT 1 FROM student_subjects_in_term(${term}::int) t WHERE t.subject_id = ${subject} AND t.student_id = ${student})
    OR EXISTS (SELECT 1 FROM assessment_results ar WHERE ar.subject_id = ${subject} AND ar.term_id = ${term}::int AND ar.student_id = ${student})
  )`;
}

// SQL: true when `student` takes `subject` in `term` (each an SQL expression or $n placeholder).
function takesSql(student, subject, term) {
  const legacy = legacyTakesSql(student, subject, term);
  if (!explicitReady) return legacy;
  return `(COALESCE((
    SELECT NOT sts.chosen_only
        OR EXISTS (SELECT 1 FROM subject_term_students sx WHERE sx.subject_id = ${subject} AND sx.term_id = ${term}::int AND sx.student_id = ${student})
        OR EXISTS (SELECT 1 FROM assessment_results ar WHERE ar.subject_id = ${subject} AND ar.term_id = ${term}::int AND ar.student_id = ${student})
      FROM subject_term_settings sts
     WHERE sts.subject_id = ${subject} AND sts.term_id = ${term}::int
  ), ${legacy}))`;
}

// subject id -> Set of student ids, only for subjects given to particular students this term (a subject
// missing from the map is the whole class's). The set holds the pupils listed for it (or with a result)
// and, for subjects on the older rule, the class's pupils with no subject list of their own.
async function limitedTakers(db, organizationId, termId, subjectIds) {
  const map = new Map();
  if (!subjectIds.length) return map;
  const useExplicit = await checkReady(db).catch(() => false);
  const rows = await db.query(
    `WITH subj AS (
       SELECT subject_id, class_id FROM subjects WHERE organization_id = $1 AND subject_id = ANY($3::int[])
        ${useExplicit ? "AND NOT EXISTS (SELECT 1 FROM subject_term_settings sts WHERE sts.subject_id = subjects.subject_id AND sts.term_id = $2)" : ""}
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
      WHERE NOT EXISTS (SELECT 1 FROM own WHERE own.student_id = enr.student_id AND own.class_id = lm.class_id)
     ${useExplicit ? `
     UNION
     SELECT sts.subject_id, sx.student_id
       FROM subject_term_settings sts JOIN subject_term_students sx ON sx.subject_id = sts.subject_id AND sx.term_id = sts.term_id
      WHERE sts.organization_id = $1 AND sts.term_id = $2 AND sts.chosen_only AND sts.subject_id = ANY($3::int[])
     UNION
     SELECT sts.subject_id, ar.student_id
       FROM subject_term_settings sts JOIN assessment_results ar ON ar.subject_id = sts.subject_id AND ar.term_id = sts.term_id
      WHERE sts.organization_id = $1 AND sts.term_id = $2 AND sts.chosen_only AND sts.subject_id = ANY($3::int[])
        AND ar.student_id IS NOT NULL
     UNION
     SELECT sts.subject_id, NULL::int
       FROM subject_term_settings sts
      WHERE sts.organization_id = $1 AND sts.term_id = $2 AND sts.chosen_only AND sts.subject_id = ANY($3::int[])` : ""}`,
    [organizationId, termId, subjectIds.map(Number)]
  ).then((r) => r.rows);
  rows.forEach((row) => {
    const id = Number(row.subject_id);
    if (!map.has(id)) map.set(id, new Set());
    if (row.student_id != null) map.get(id).add(Number(row.student_id));
  });
  return map;
}

// ---------------------------------------------------------------------------------------------------
// Writing the explicit records. Every function takes a pool or a client (inside the caller's transaction)
// and does nothing, answering false, until the migration has run.

// SQL: the term `t` has started (the current term, or one starting no later than the current term, or
// today with no current term). A term still to come is never written down early: it takes the current
// term's choices when it begins (carryToTerm).
const startedSql = (t, org) => `(${t}.current OR ${t}.start_date <= COALESCE(
    (SELECT MAX(ct.start_date) FROM terms ct WHERE ct.organization_id = ${org} AND ct.current = TRUE), CURRENT_DATE))`;

// Terms that have started in which the class has pupils enrolled (the only terms a class's subjects can
// be taken in).
async function termsOfClass(db, organizationId, classId) {
  const { rows } = await db.query(
    `SELECT DISTINCT e.term_id FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
       JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
      WHERE e.organization_id = $1 AND es.class_id = $2 AND ${startedSql("t", "$1")}`,
    [organizationId, classId]
  );
  return rows.map((row) => Number(row.term_id));
}

// Gives every subject of the class that has no record for the term one that says exactly what the rule in
// force says today (whole class, or the pupils who take it), so what comes next changes only what it
// means to change. Terms other than the one being edited are written down this way before an edit, so
// they keep their lists.
async function writeDownTerm(db, organizationId, classId, termId) {
  await db.query(
    `WITH enr AS (
       SELECT DISTINCT es.student_id FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
        WHERE e.organization_id = $1 AND e.term_id = $3 AND es.class_id = $2
     ), subs AS (
       SELECT s.subject_id FROM subjects s
        WHERE s.organization_id = $1 AND s.class_id = $2 AND s.obsolete_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM subject_term_settings x WHERE x.subject_id = s.subject_id AND x.term_id = $3)
     ), taken AS MATERIALIZED (
       SELECT subs.subject_id, enr.student_id,
              ${legacyTakesSql("enr.student_id", "subs.subject_id", "$3")} AS takes
         FROM subs CROSS JOIN enr
     ), chosen AS MATERIALIZED (
       SELECT subject_id FROM taken GROUP BY subject_id HAVING BOOL_OR(NOT takes)
     ), made AS (
       INSERT INTO subject_term_settings (subject_id, term_id, organization_id, chosen_only)
       SELECT subs.subject_id, $3::int, $1::int, EXISTS (SELECT 1 FROM chosen c WHERE c.subject_id = subs.subject_id) FROM subs
       ON CONFLICT DO NOTHING
       RETURNING subject_id
     )
     INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
     SELECT t.subject_id, $3::int, t.student_id, $1::int FROM taken t
      WHERE t.takes AND t.subject_id IN (SELECT subject_id FROM chosen)
     ON CONFLICT DO NOTHING`,
    [organizationId, classId, termId]
  );
}

async function writeDownClass(db, organizationId, classId, termIds) {
  for (const termId of termIds) await writeDownTerm(db, organizationId, classId, termId);
}

// Sets a pupil's own subject list (student_subjects) for ONE class. That class's rows are replaced; every
// other class's rows (last year's, where the pupil used to be) stay exactly as they were, so an old report
// card still reads the subjects they really took.
async function replaceOwnList(db, organizationId, studentId, subjectIds, classId) {
  if (!classId) throw new Error("replaceOwnList needs the class being changed.");
  await db.query(
    `DELETE FROM student_subjects ss USING subjects s
      WHERE ss.student_id = $1 AND ss.organization_id = $2 AND s.subject_id = ss.subject_id AND s.class_id = $3`,
    [studentId, organizationId, Number(classId)]
  );
  const ids = [...new Set((subjectIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length) {
    await db.query(
      `INSERT INTO student_subjects (student_id, subject_id, organization_id)
       SELECT $1, s.subject_id, $2 FROM subjects s
        WHERE s.subject_id = ANY($3::int[]) AND s.class_id = $4 AND s.organization_id = $2
       ON CONFLICT DO NOTHING`,
      [studentId, organizationId, ids, Number(classId)]
    );
  }
}

// One pupil's subjects in one class for one term (Edit student › Subjects, Add student): the subjects
// ticked are the ones they take. Only that class and that term change; the class's other terms are first
// written down as they stand, so they keep theirs. Returns false when nothing was written.
async function setPupilSubjects(db, { organizationId, studentId, classId, termId, subjectIds }) {
  if (!(await checkReady(db).catch(() => false))) return false;
  if (!organizationId || !studentId || !classId || !termId) return false;
  // A term still to come (a pupil enrolled ahead): their own list decides until it begins.
  const started = await db.query(`SELECT 1 FROM terms t WHERE t.organization_id = $1 AND t.term_id = $2 AND ${startedSql("t", "$1")}`, [organizationId, termId]);
  if (!started.rows.length) return false;
  const inTerm = await db.query(
    `SELECT 1 FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
      WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id = $3 AND es.student_id = $4 LIMIT 1`,
    [organizationId, termId, classId, studentId]
  );
  if (!inTerm.rows.length) return false;
  await writeDownClass(db, organizationId, classId, await termsOfClass(db, organizationId, classId));
  const ticked = [...new Set((subjectIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  // Whole-class subjects the pupil no longer takes become subjects for the pupils who do.
  await db.query(
    `WITH drop_it AS (
       SELECT sts.subject_id FROM subject_term_settings sts JOIN subjects s ON s.subject_id = sts.subject_id
        WHERE sts.term_id = $3 AND s.class_id = $2 AND s.organization_id = $1 AND NOT sts.chosen_only
          AND NOT (s.subject_id = ANY($5::int[]))
     ), flip AS (
       UPDATE subject_term_settings sts SET chosen_only = TRUE, updated_at = NOW()
        WHERE sts.term_id = $3 AND sts.subject_id IN (SELECT subject_id FROM drop_it) RETURNING sts.subject_id
     )
     INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
     SELECT f.subject_id, $3::int, es.student_id, $1::int
       FROM flip f
       JOIN enrollments e ON e.organization_id = $1 AND e.term_id = $3
       JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id AND es.class_id = $2
      WHERE es.student_id <> $4
     ON CONFLICT DO NOTHING`,
    [organizationId, classId, termId, studentId, ticked]
  );
  // Subjects for chosen pupils: add the pupil where ticked, take them out where not.
  await db.query(
    `INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
     SELECT s.subject_id, $3::int, $4::int, $1::int FROM subject_term_settings sts JOIN subjects s ON s.subject_id = sts.subject_id
      WHERE sts.term_id = $3 AND s.class_id = $2 AND s.organization_id = $1 AND sts.chosen_only AND s.subject_id = ANY($5::int[])
     ON CONFLICT DO NOTHING`,
    [organizationId, classId, termId, studentId, ticked]
  );
  await db.query(
    `DELETE FROM subject_term_students x USING subjects s
      WHERE x.subject_id = s.subject_id AND s.class_id = $2 AND s.organization_id = $1
        AND x.term_id = $3 AND x.student_id = $4 AND NOT (s.subject_id = ANY($5::int[]))`,
    [organizationId, classId, termId, studentId, ticked]
  );
  return true;
}

// A pupil leaves a class for a term (a class change): their choices for that class's subjects in that
// term go, so no choice points at a class they are not in. Results keep their subject regardless.
async function leaveClass(db, { organizationId, studentId, classId, termId }) {
  if (!(await checkReady(db).catch(() => false))) return false;
  await db.query(
    `DELETE FROM subject_term_students x USING subjects s
      WHERE x.subject_id = s.subject_id AND s.class_id = $2 AND s.organization_id = $1 AND x.term_id = $3 AND x.student_id = $4
        AND NOT EXISTS (SELECT 1 FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
                         WHERE e.organization_id = $1 AND e.term_id = $3 AND es.class_id = $2 AND es.student_id = $4)`,
    [organizationId, classId, termId, studentId]
  );
  return true;
}

// SQL for the school's current term id, given the school as an SQL expression or $n placeholder.
const currentTermSql = (org) => `(SELECT ct.term_id FROM terms ct WHERE ct.organization_id = ${org}::int AND ct.current = TRUE ORDER BY ct.start_date DESC LIMIT 1)`;

// The school's current term (null when it has none).
async function currentTermId(db, organizationId) {
  const { rows } = await db.query(`SELECT term_id FROM terms WHERE organization_id = $1 AND current = TRUE ORDER BY start_date DESC LIMIT 1`, [organizationId]);
  return rows[0] ? Number(rows[0].term_id) : null;
}

// The subjects of `classId` a pupil takes in `termId` (ids), by the rule in force.
async function takenInClass(db, { organizationId, studentId, classId, termId }) {
  const { rows } = await db.query(
    `SELECT s.subject_id FROM subjects s
      WHERE s.organization_id = $1 AND s.class_id = $2 AND s.obsolete_at IS NULL
        AND ${takesSql("$3::int", "s.subject_id", "$4")}
      ORDER BY s.subject_id`,
    [organizationId, classId, studentId, termId]
  );
  return rows.map((row) => Number(row.subject_id));
}

// Adding a subject to a class: who takes it this term. mode "all" (everyone in the class), "some" (the
// pupils in `studentIds` who are enrolled in the class this term) or "none" (nobody yet).
async function setSubjectTakers(db, { organizationId, subjectId, classId, termId, mode, studentIds = [] }) {
  if (!(await checkReady(db).catch(() => false))) return false;
  const chosen = mode === "some" || mode === "none";
  await db.query(
    `INSERT INTO subject_term_settings (subject_id, term_id, organization_id, chosen_only) VALUES ($1, $2, $3, $4)
     ON CONFLICT (subject_id, term_id) DO UPDATE SET chosen_only = EXCLUDED.chosen_only, updated_at = NOW()`,
    [subjectId, termId, organizationId, chosen]
  );
  await db.query(`DELETE FROM subject_term_students WHERE subject_id = $1 AND term_id = $2`, [subjectId, termId]);
  if (mode === "some") {
    await db.query(
      `INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
       SELECT DISTINCT $1::int, $2::int, es.student_id, $3::int
         FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
        WHERE e.organization_id = $3 AND e.term_id = $2 AND es.class_id = $4 AND es.student_id = ANY($5::int[])
       ON CONFLICT DO NOTHING`,
      [subjectId, termId, organizationId, classId, [...new Set((studentIds || []).map(Number).filter(Number.isInteger))]]
    );
  }
  return true;
}

// Pupils entering a class (a promotion): where a subject of the class is for chosen pupils in the term,
// the pairs given are added to it. A whole-class subject needs nothing.
async function addPupilsToChosenSubjects(db, { organizationId, termId, studentIds, subjectIds }) {
  if (!studentIds.length || !(await checkReady(db).catch(() => false))) return false;
  await db.query(
    `INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
     SELECT t.subject_id, $2::int, t.student_id, $1::int
       FROM unnest($3::int[], $4::int[]) AS t(student_id, subject_id)
       JOIN subject_term_settings sts ON sts.subject_id = t.subject_id AND sts.term_id = $2 AND sts.chosen_only
       JOIN subjects s ON s.subject_id = t.subject_id AND s.organization_id = $1
     ON CONFLICT DO NOTHING`,
    [organizationId, termId, studentIds.map(Number), subjectIds.map(Number)]
  );
  return true;
}

// A new term: each subject's state, and the pupils chosen for it, carry on from the latest earlier term
// that has a record for it, for pupils still in the same class. Adding only: a subject that already has a
// record for the term (or a choice made there) is never touched.
async function carryToTerm(db, organizationId, termId) {
  if (!organizationId || !termId || !(await checkReady(db).catch(() => false))) return 0;
  const result = await db.query(
    `WITH cand AS (
       SELECT DISTINCT ON (p.subject_id) p.subject_id, p.term_id AS from_term, p.chosen_only, s.class_id
         FROM terms cur
         JOIN subject_term_settings p ON p.organization_id = $1 AND p.term_id <> $2
         JOIN terms pt ON pt.term_id = p.term_id AND pt.organization_id = $1 AND pt.start_date < cur.start_date
         JOIN subjects s ON s.subject_id = p.subject_id AND s.organization_id = $1 AND s.obsolete_at IS NULL
        WHERE cur.term_id = $2 AND cur.organization_id = $1
          AND NOT EXISTS (SELECT 1 FROM subject_term_settings own WHERE own.subject_id = p.subject_id AND own.term_id = $2)
          AND EXISTS (SELECT 1 FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
                       WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id = s.class_id)
        ORDER BY p.subject_id, pt.start_date DESC
     ), made AS (
       INSERT INTO subject_term_settings (subject_id, term_id, organization_id, chosen_only)
       SELECT subject_id, $2::int, $1::int, chosen_only FROM cand
       ON CONFLICT DO NOTHING
       RETURNING subject_id
     ), pupils AS (
       INSERT INTO subject_term_students (subject_id, term_id, student_id, organization_id)
       SELECT DISTINCT c.subject_id, $2::int, st.student_id, $1::int
         FROM cand c
         JOIN made m ON m.subject_id = c.subject_id
         JOIN subject_term_students st ON st.subject_id = c.subject_id AND st.term_id = c.from_term
         JOIN enrollments e ON e.organization_id = $1 AND e.term_id = $2
         JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id AND es.student_id = st.student_id AND es.class_id = c.class_id
        WHERE c.chosen_only
       UNION
       -- Newcomers to the class (not in it in the term carried from) who ticked the subject on their own list.
       SELECT DISTINCT c.subject_id, $2::int, es.student_id, $1::int
         FROM cand c
         JOIN made m ON m.subject_id = c.subject_id
         JOIN enrollments e ON e.organization_id = $1 AND e.term_id = $2
         JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id AND es.class_id = c.class_id
         JOIN student_subjects own ON own.student_id = es.student_id AND own.subject_id = c.subject_id
        WHERE c.chosen_only
          AND NOT EXISTS (SELECT 1 FROM enrollments pe JOIN enrolled_students pes ON pes.enrollment_id = pe.enrollment_id
                           WHERE pe.organization_id = $1 AND pe.term_id = c.from_term AND pes.class_id = c.class_id AND pes.student_id = es.student_id)
       ON CONFLICT DO NOTHING
       RETURNING 1
     )
     SELECT (SELECT COUNT(*) FROM made)::int AS made`,
    [organizationId, termId]
  );
  return result.rows[0] ? Number(result.rows[0].made) : 0;
}

// The pupils a class has this term, for the "who takes it" question (name and id, in name order).
async function pupilsOfClasses(db, organizationId, termId, classIds) {
  if (!classIds.length || !termId) return [];
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, es.class_id
       FROM enrollments e
       JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
       JOIN students s ON s.student_id = es.student_id AND s.organization_id = e.organization_id
      WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id = ANY($3::int[]) AND NOT COALESCE(s.graduated, FALSE)
      ORDER BY LOWER(s.last_name), LOWER(s.first_name), s.student_id`,
    [organizationId, termId, classIds.map(Number)]
  );
  const seen = new Set();
  return rows
    .filter((row) => !seen.has(`${row.class_id}:${row.student_id}`) && seen.add(`${row.class_id}:${row.student_id}`))
    .map((row) => ({ id: Number(row.student_id), classId: Number(row.class_id), name: `${row.first_name || ""} ${row.last_name || ""}`.trim() }));
}

module.exports = {
  takesSql, legacyTakesSql, limitedTakers,
  ready, checkReady, watch, currentTermId, currentTermSql, takenInClass,
  replaceOwnList, setPupilSubjects, leaveClass, setSubjectTakers, addPupilsToChosenSubjects, carryToTerm, writeDownClass, termsOfClass, pupilsOfClasses,
};
