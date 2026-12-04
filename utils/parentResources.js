"use strict";

// What parents can see of a set of questions: whether it shows on the portal, a teacher's
// notes, and attached files. Answer keys never leave this file's queries.
const crypto = require("crypto");
const path = require("path");
const { uploadToS3, deleteFromS3 } = require("../middleware/s3Upload");

const TABLE_MISSING = new Set(["42P01", "42703"]);
const MAX_NOTES = 4000;
const orEmpty = (error, fallback) => {
  if (TABLE_MISSING.has(error.code)) return fallback;
  throw error;
};

async function readSettings(db, organizationId, questionSetId) {
  try {
    const [set, files, extras] = await Promise.all([
      db.query("SELECT show_on_parent_portal, parent_notes FROM assessment_question_sets WHERE organization_id = $1 AND question_set_id = $2", [organizationId, questionSetId]),
      db.query("SELECT r.resource_id, r.file_name, r.file_url, r.file_key, (to_jsonb(r) ->> 'lesson_note_id')::int AS lesson_note_id FROM assessment_set_resources r WHERE r.organization_id = $1 AND r.question_set_id = $2 ORDER BY r.resource_id", [organizationId, questionSetId]),
      studentExtras(db, organizationId, questionSetId),
    ]);
    if (!set.rows[0]) return null;
    // A lesson plan is a reference (feature lesson_notes): its topic, day and subject are read from the note.
    const noted = await require("./lessonNoteResources").annotate(db, organizationId, files.rows.map((row) => ({
      id: Number(row.resource_id), name: row.file_name, link: !row.file_key && !row.lesson_note_id, url: row.file_key || row.lesson_note_id ? null : row.file_url, lessonNoteId: row.lesson_note_id,
    })));
    return {
      show: set.rows[0].show_on_parent_portal,
      students: extras.students,
      notes: set.rows[0].parent_notes || "",
      // A link has no stored file: it opens the address the teacher gave.
      files: noted.map(({ lessonNoteId, ...file }) => file),
    };
  } catch (error) {
    return orEmpty(error, { show: false, students: false, notes: "", files: [] });
  }
}

// Whether students see the set's resources with the test, and the
// teacher's recommendations. Before the column exists: no.
async function studentExtras(db, organizationId, questionSetId) {
  try {
    const { rows } = await db.query(
      "SELECT students_see_resources, parent_notes FROM assessment_question_sets WHERE organization_id = $1 AND question_set_id = $2",
      [organizationId, questionSetId]
    );
    return { students: Boolean(rows[0] && rows[0].students_see_resources), notes: (rows[0] && rows[0].parent_notes) || "" };
  } catch (error) {
    return orEmpty(error, { students: false, notes: "" });
  }
}

async function saveSettings(db, organizationId, questionSetId, { show, notes, students }) {
  const values = [organizationId, questionSetId, show === true, String(notes || "").trim().slice(0, MAX_NOTES) || null];
  if (students !== undefined) {
    try {
      const { rowCount } = await db.query(
        "UPDATE assessment_question_sets SET show_on_parent_portal = $3, parent_notes = $4, students_see_resources = $5 WHERE organization_id = $1 AND question_set_id = $2",
        [...values, students === true]
      );
      return rowCount > 0;
    } catch (error) {
      if (error.code !== "42703") throw error; // before the migration: save the rest
    }
  }
  const { rowCount } = await db.query(
    "UPDATE assessment_question_sets SET show_on_parent_portal = $3, parent_notes = $4 WHERE organization_id = $1 AND question_set_id = $2",
    values
  );
  return rowCount > 0;
}

// A web link as a resource (a video, an article). Only http(s) addresses.
async function addLink(db, organizationId, questionSetId, { url, label }, uploadedBy) {
  const address = String(url || "").trim().slice(0, 1000);
  if (!/^https?:\/\/[^\s]+$/i.test(address)) return null;
  const name = String(label || "").trim().slice(0, 200) || address.replace(/^https?:\/\//i, "").slice(0, 120);
  const { rows } = await db.query(
    `INSERT INTO assessment_set_resources (organization_id, question_set_id, file_name, file_url, file_key, uploaded_by)
     VALUES ($1, $2, $3, $4, NULL, $5) RETURNING resource_id, file_name, file_url`,
    [organizationId, questionSetId, name, address, uploadedBy]
  );
  return { id: Number(rows[0].resource_id), name: rows[0].file_name, link: true, url: rows[0].file_url };
}

async function addFiles(db, organizationId, questionSetId, files, uploadedBy) {
  const added = [];
  for (const file of files) {
    const key = `parent-resources/${organizationId}/${questionSetId}/${crypto.randomUUID()}${path.extname(String(file.originalname || "")).toLowerCase().slice(0, 12)}`;
    const url = await uploadToS3(file, key);
    const { rows } = await db.query(
      `INSERT INTO assessment_set_resources (organization_id, question_set_id, file_name, file_url, file_key, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING resource_id, file_name`,
      [organizationId, questionSetId, String(file.originalname || "File").slice(0, 200), url, key, uploadedBy]
    );
    added.push({ id: Number(rows[0].resource_id), name: rows[0].file_name });
  }
  return added;
}

async function removeFile(db, organizationId, resourceId) {
  const { rows } = await db.query(
    "DELETE FROM assessment_set_resources WHERE organization_id = $1 AND resource_id = $2 RETURNING file_key",
    [organizationId, resourceId]
  );
  if (rows[0]?.file_key) await deleteFromS3(rows[0].file_key).catch((error) => console.error("[Parent resources]", error.message));
  return rows.length > 0;
}

// Of these sets, the ones a teacher chose to show to parents.
async function shownSets(db, organizationId, questionSetIds) {
  if (!questionSetIds.length) return new Map();
  try {
    const { rows } = await db.query(
      "SELECT question_set_id, parent_notes FROM assessment_question_sets WHERE organization_id = $1 AND question_set_id = ANY($2::int[]) AND show_on_parent_portal = TRUE",
      [organizationId, questionSetIds]
    );
    return new Map(rows.map((row) => [Number(row.question_set_id), row]));
  } catch (error) {
    return orEmpty(error, new Map());
  }
}

// `family`: { audience: "parents" | "students", classId } when a family reads the list. A lesson-note resource is left out
// unless the class shares lesson plans with that audience, so a caller that doesn't say who is reading never gets one.
async function filesForSets(db, organizationId, questionSetIds, family = null) {
  if (!questionSetIds.length) return [];
  try {
    const { rows } = await db.query(
      "SELECT r.resource_id, r.question_set_id, r.file_name, r.created_at, r.file_key IS NULL AND (to_jsonb(r) ->> 'lesson_note_id') IS NULL AS is_link, (to_jsonb(r) ->> 'lesson_note_id')::int AS lesson_note_id FROM assessment_set_resources r WHERE r.organization_id = $1 AND r.question_set_id = ANY($2::int[]) ORDER BY r.created_at DESC, r.resource_id DESC",
      [organizationId, questionSetIds]
    );
    const all = rows.map((row) => ({ id: Number(row.resource_id), setId: Number(row.question_set_id), name: row.file_name, at: row.created_at, link: row.is_link, lessonNoteId: row.lesson_note_id }));
    if (!all.some((row) => row.lessonNoteId)) return all;
    const resources = require("./lessonNoteResources");
    const shown = family ? await resources.forFamily(db, organizationId, all, family) : all.filter((row) => !row.lessonNoteId);
    return shown.map(({ lessonNoteId, ...file }) => file);
  } catch (error) {
    return orEmpty(error, []);
  }
}

// Every set shown to parents this term in this child's class and subjects, including ones
// that have closed, as the child's assessment documents.
async function termSetsForChild(db, organizationId, studentId, classId, termId) {
  if (!classId || !termId) return [];
  try {
    const { rows } = await db.query(
      `SELECT qs.question_set_id, qs.set_title, a.title, a.category, s.subject_name
         FROM assessment_question_sets qs
         JOIN assessments a ON a.assessment_id = qs.assessment_id AND a.organization_id = qs.organization_id
         JOIN subjects s ON s.subject_id = a.subject_id AND s.organization_id = a.organization_id
        WHERE qs.organization_id = $1 AND a.class_id = $2 AND a.term_id = $3
          AND qs.show_on_parent_portal = TRUE AND COALESCE(qs.is_active, TRUE) AND COALESCE(a.is_active, TRUE)
          AND LOWER(COALESCE(qs.review_status, 'pending')) = 'approved'
          AND (qs.retake_student_id IS NULL OR qs.retake_student_id = $4)
          AND ${require("./studentSubjects").takesSql("$4::int", "a.subject_id", "$3")}
        ORDER BY s.subject_name, a.title`,
      [organizationId, classId, termId, studentId]
    );
    return rows;
  } catch (error) {
    return orEmpty(error, []);
  }
}

async function fileById(db, organizationId, resourceId) {
  try {
    const { rows } = await db.query(
      "SELECT r.resource_id, r.question_set_id, r.file_name, r.file_url FROM assessment_set_resources r WHERE r.organization_id = $1 AND r.resource_id = $2 AND (to_jsonb(r) ->> 'lesson_note_id') IS NULL",
      [organizationId, resourceId]
    );
    return rows[0] || null;
  } catch (error) {
    return orEmpty(error, null);
  }
}

async function questionsForParents(db, organizationId, questionSetId) {
  const { rows } = await db.query(
    `SELECT question_id, question_type, question_text, options_json, marks
       FROM assessment_questions
      WHERE organization_id = $1 AND question_set_id = $2
      ORDER BY position_index, question_id`,
    [organizationId, questionSetId]
  );
  return rows;
}

module.exports = { readSettings, saveSettings, studentExtras, addLink, addFiles, removeFile, shownSets, filesForSets, termSetsForChild, fileById, questionsForParents };
