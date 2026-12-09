"use strict";

// Posted report cards keep their numbers (feature frozen_report_cards, table report_card_snapshots from
// database/migrations/2027-03-03_report_card_snapshots.sql).
//
// Posting renders each card once; what that render printed (each subject's scores, percentage, grade
// and position, the overall, the class position, the promotion) is kept with the posted card.
// Opening the card again, or emailing it, shows those numbers, not a fresh calculation, until staff
// post it again: a score changed afterwards shows in the gradebook and on cards not yet posted, and
// a short note on the card says so ("live numbers" opens a fresh calculation, ?live=1).
//
// The post route asks for a one-time capture (`begin`): a signed-in render carrying its token hands the
// finished cards back to the route, which saves them with the posted record. Nothing is written by
// opening a page.

const crypto = require("crypto");
const { BoundedMap } = require("./boundedMap");
const features = require("./shards/features");
const { alreadyThere } = require("./schemaHas");

const FEATURE = "frozen_report_cards";
const captures = new BoundedMap(200, { keepUnderPressure: true });
const CAPTURE_MS = 30 * 60 * 1000;

const SUBJECT_FIELDS = [
  "classAssessmentScore", "examsAssessmentScore", "otherAssessmentScore", "classAssessmentMax", "examsAssessmentMax", "otherAssessmentMax", "totalScore", "scaledScore", "totalPercentage",
  "grade", "gradeRaw", "gradeNumeric", "remarks", "position", "scaledPercent", "gradedCount",
  "eligibleCount", "maxScore", "scoreValue", "maxValue",
];
const STUDENT_FIELDS = [
  "totalScoreSum", "totalMaxScoreSum", "overallPossible", "overallPercentage", "overallMethod", "overallSubjectCount",
  "totalGradeNumericScore", "positionInClass", "class_position", "gpa", "gpaWeighted", "promotionStatus",
  "promotionClassId", "promotionClass",
];

// Which way the scores were worked out. A card posted before version 2 printed each category's weighted
// contribution to the subject and counted only what was graded; version 2 prints each score out of the school's
// own total weight (a blank adds 0 and keeps its weight).
// A kept card keeps what it printed; the version only stops the old category numbers from looking "changed".
// Version 3 prints each category's raw marks (the sum earned), or the version-2 number out of its weight when
// "Wrap raw score to 100%" is on; a card kept before 3 shows its category columns the live way.
const CALC_VERSION = 3;
const CATEGORY_FIELDS = ["classAssessmentScore", "examsAssessmentScore", "otherAssessmentScore", "classAssessmentMax", "examsAssessmentMax", "otherAssessmentMax"];

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) || null });
const tableReady = (db) => alreadyThere(db, { tables: ["report_card_snapshots"] });

// What a card printed, as plain data.
function extract(student) {
  const data = { subjects: {}, calc: CALC_VERSION };
  STUDENT_FIELDS.forEach((key) => { if (student[key] !== undefined) data[key] = student[key]; });
  (student.subjects || []).forEach((subject) => {
    const row = {};
    SUBJECT_FIELDS.forEach((key) => { if (subject[key] !== undefined) row[key] = subject[key]; });
    data.subjects[String(subject.subject_id)] = row;
  });
  return data;
}

function withoutOldCategories(kept, data) {
  if (data.calc === CALC_VERSION) return kept;
  const copy = { ...kept };
  CATEGORY_FIELDS.forEach((key) => { delete copy[key]; });
  return copy;
}

// Puts the kept numbers on a card (the subjects it lists now keep their order).
function apply(student, data) {
  STUDENT_FIELDS.forEach((key) => { if (data[key] !== undefined) student[key] = data[key]; });
  (student.subjects || []).forEach((subject) => {
    const kept = data.subjects && data.subjects[String(subject.subject_id)];
    if (kept) Object.assign(subject, withoutOldCategories(kept, data));
  });
  (student.templateSubjects || []).forEach((subject) => {
    const kept = data.subjects && data.subjects[String(subject.subject_id)];
    if (kept) Object.assign(subject, withoutOldCategories(kept, data));
  });
}

// Whether a fresh calculation prints different numbers than the kept ones (jsonb reorders keys, so
// compare field by field).
function differs(live, kept) {
  const same = (a, b) => String(a === undefined || a === null ? "" : a) === String(b === undefined || b === null ? "" : b);
  for (const key of ["totalScoreSum", "overallPercentage", "positionInClass", "promotionStatus"]) {
    if (!same(live[key], kept[key])) return true;
  }
  const ids = new Set([...Object.keys(live.subjects || {}), ...Object.keys(kept.subjects || {})]);
  for (const id of ids) {
    const a = (live.subjects || {})[id];
    const b = (kept.subjects || {})[id];
    if (!a || !b) return true;
    const keys = ["totalScore", "totalPercentage", "grade", "position"];
    // Category scores are compared only when the kept card worked them out the same way.
    if (kept.calc === CALC_VERSION) keys.push("classAssessmentScore", "examsAssessmentScore", "otherAssessmentScore");
    for (const key of keys) {
      if (!same(a[key], b[key])) return true;
    }
  }
  return false;
}

// The post route's one-time capture for the students it is posting.
function begin({ organizationId, classId, termId, studentIds }) {
  const token = crypto.randomBytes(24).toString("hex");
  captures.set(token, {
    organizationId: Number(organizationId), classId: Number(classId), termId: Number(termId),
    studentIds: new Set((studentIds || []).map(Number)), captured: new Map(), expires: Date.now() + CAPTURE_MS,
  });
  return token;
}

function captureFor(token, { organizationId, classId, termId }) {
  if (!token) return null;
  const record = captures.get(String(token));
  if (!record || record.expires < Date.now()) return null;
  if (record.organizationId !== Number(organizationId) || record.classId !== Number(classId) || record.termId !== Number(termId)) return null;
  return record;
}

function finish(token) {
  const record = captures.get(String(token));
  captures.delete(String(token));
  return record ? record.captured : new Map();
}

async function save(db, { organizationId, classId, termId, postedBy, captured, studentIds }) {
  const ids = (studentIds || []).map(Number).filter((id) => captured.has(id));
  if (!ids.length || !(await tableReady(db))) return 0;
  await db.query(
    `INSERT INTO report_card_snapshots (organization_id, class_id, term_id, student_id, posted_by, posted_at, data)
     SELECT $1, $2, $3, s.student_id, $4, NOW(), s.data::jsonb
       FROM unnest($5::int[], $6::text[]) AS s(student_id, data)
     ON CONFLICT (organization_id, class_id, term_id, student_id)
     DO UPDATE SET posted_by = EXCLUDED.posted_by, posted_at = NOW(), data = EXCLUDED.data`,
    [organizationId, classId, termId, postedBy || null, ids, ids.map((id) => JSON.stringify(captured.get(id)))]
  );
  return ids.length;
}

async function load(db, { organizationId, classId, termId, studentIds }) {
  if (!featureOn(organizationId) || !(await tableReady(db))) return new Map();
  const { rows } = await db.query(
    `SELECT student_id, posted_at, data FROM report_card_snapshots
      WHERE organization_id = $1 AND class_id = $2 AND term_id = $3
        AND ($4::int[] IS NULL OR student_id = ANY($4::int[]))`,
    [organizationId, classId, termId, studentIds && studentIds.length ? studentIds : null]
  );
  return new Map(rows.map((row) => [Number(row.student_id), { postedAt: row.posted_at, data: row.data }]));
}

module.exports = { CALC_VERSION, FEATURE, featureOn, extract, apply, differs, begin, captureFor, finish, save, load, tableReady };
