"use strict";

// A lesson plan as a resource of a question set (feature lesson_notes; assessment_set_resources.lesson_note_id, migration
// 2027-02-19_resource_lesson_notes.sql). The resource is a reference: the note's words and files are read from the note each time
// and nothing is copied, no storage address is kept on the row (file_url stays empty).
//
//  - Teacher: the question set's Resources box offers the posted notes of the set's class (and its subject, or none) that the
//    person wrote; a manager (utils/sessionRole.js) any posted note of that class. Added and removed like any other resource.
//  - Families: the resource is shown by the flags the other resources use (students_see_resources / open-book for students,
//    show_on_parent_portal for parents) and, on top, the class's Share with › Lesson plans for that audience. The note opens
//    read only (a signed-in route that re-checks all of it); its files open through the same checks. A note that isn't posted any
//    more reads "No longer available" and opens nothing. A reviewer's comment or the inspection status never reaches this file.
const classSettings = require("./classSettings");
const lessonNotes = require("./lessonNotes");

const { LessonNoteError } = lessonNotes;
const NOTE_LIMIT = 30;

let columnKnown = false;
async function columnReady(db) {
  if (columnKnown) return true;
  try {
    await db.query("SELECT lesson_note_id FROM assessment_set_resources LIMIT 0");
    columnKnown = true;
    return true;
  } catch (error) {
    if (error && (error.code === "42703" || error.code === "42P01")) return false;
    throw error;
  }
}
const featureOn = (organizationId) => lessonNotes.featureOn(organizationId);

// The class and subject a question set (or, for one not saved yet, its assessment) belongs to.
async function contextOf(db, organizationId, { questionSetId = null, assessmentId = null }) {
  const bySet = lessonNotes.idOf(questionSetId);
  const byAssessment = lessonNotes.idOf(assessmentId);
  let sql;
  let param;
  if (bySet) {
    sql = `SELECT a.assessment_id, a.class_id, a.subject_id FROM assessment_question_sets qs
             JOIN assessments a ON a.assessment_id = qs.assessment_id AND a.organization_id = qs.organization_id
            WHERE qs.organization_id = $1 AND qs.question_set_id = $2`;
    param = bySet;
  } else if (byAssessment) {
    sql = "SELECT assessment_id, class_id, subject_id FROM assessments WHERE organization_id = $1 AND assessment_id = $2";
    param = byAssessment;
  } else {
    return null;
  }
  const { rows } = await db.query(sql, [organizationId, param]);
  return rows[0] ? { classId: Number(rows[0].class_id), subjectId: rows[0].subject_id ? Number(rows[0].subject_id) : null, setId: bySet } : null;
}

// What the teacher may pick: posted notes of this class, for this subject or for no subject in particular; their own, or any for a manager.
async function candidates(db, { organizationId, questionSetId, assessmentId, userId, manager, q = "" }) {
  if (!featureOn(organizationId) || !(await lessonNotes.ready(db))) return { notes: [], enabled: false };
  const ctx = await contextOf(db, organizationId, { questionSetId, assessmentId });
  if (!ctx) throw new LessonNoteError("Choose the assessment first.", 400);
  const params = [organizationId, ctx.classId, ctx.subjectId, ctx.setId || 0];
  const where = ["n.organization_id = $1", "n.class_id = $2", "n.status = 'posted'", "(n.subject_id IS NULL OR n.subject_id = $3::int)"];
  if (!manager) { params.push(Number(userId) || 0); where.push(`n.created_by = $${params.length}`); }
  const term = String(q || "").trim().slice(0, 80);
  if (term) {
    params.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(n.title ILIKE $${params.length} ESCAPE '\\' OR to_char(n.note_date, 'Mon DD, YYYY') ILIKE $${params.length} ESCAPE '\\' OR n.note_date::text ILIKE $${params.length} ESCAPE '\\')`);
  }
  const hasColumn = await columnReady(db);
  const { rows } = await db.query(
    `SELECT n.id, n.title, to_char(n.note_date, 'YYYY-MM-DD') AS day, s.subject_name,
            ${hasColumn ? "EXISTS (SELECT 1 FROM assessment_set_resources r WHERE r.organization_id = n.organization_id AND r.question_set_id = $4::int AND r.lesson_note_id = n.id)" : "FALSE"} AS added
       FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE ${where.join(" AND ")}
      ORDER BY n.note_date DESC, n.id DESC LIMIT ${NOTE_LIMIT}`,
    params
  );
  return { enabled: true, notes: rows.map((r) => ({ id: Number(r.id), title: r.title, date: r.day, subject: r.subject_name || "", added: Boolean(r.added) })) };
}

// Adds the reference. Refused unless the note is posted, in this school, in the set's class, for the set's subject (or none) and
// the person's to give: their own, or any for a manager. Adding the same note twice keeps one.
async function add(db, { organizationId, questionSetId, noteId, userId, manager }) {
  if (!featureOn(organizationId) || !(await lessonNotes.ready(db)) || !(await columnReady(db))) throw new LessonNoteError("Lesson plans aren't available here yet.", 503);
  const ctx = await contextOf(db, organizationId, { questionSetId });
  if (!ctx) throw new LessonNoteError("That set no longer exists.", 404);
  const id = lessonNotes.idOf(noteId);
  const note = id ? await lessonNotes.noteRow(db, organizationId, id) : null;
  if (!note || note.status !== "posted") throw new LessonNoteError("Choose one of your posted lesson plans.", 404);
  if (Number(note.class_id) !== ctx.classId || (note.subject_id && Number(note.subject_id) !== ctx.subjectId)) throw new LessonNoteError("That lesson plan belongs to another class or subject.", 400);
  if (!manager && Number(note.created_by) !== Number(userId)) throw new LessonNoteError("You can add the lesson plans you wrote.", 403);
  const had = await db.query("SELECT resource_id FROM assessment_set_resources WHERE organization_id = $1 AND question_set_id = $2 AND lesson_note_id = $3", [organizationId, questionSetId, id]);
  if (had.rows.length) return view({ resource_id: had.rows[0].resource_id, file_name: note.title, lesson_note_id: id }, note);
  const { rows } = await db.query(
    `INSERT INTO assessment_set_resources (organization_id, question_set_id, file_name, file_url, file_key, uploaded_by, lesson_note_id)
     VALUES ($1, $2, $3, '', NULL, $4, $5) RETURNING resource_id, file_name, lesson_note_id`,
    [organizationId, questionSetId, String(note.title).slice(0, 200), userId || null, id]
  );
  return view(rows[0], note);
}

const view = (row, note) => ({
  id: Number(row.resource_id), name: note ? note.title : row.file_name, link: false, url: null,
  lessonNote: { id: Number(row.lesson_note_id), available: Boolean(note && note.status === "posted"), title: note ? note.title : row.file_name, date: note ? note.day : "", subject: note ? note.subject_name || "" : "" },
});

// The notes some resources point at, for lists: Map(noteId -> { available, title, date, subject }).
async function notesFor(db, organizationId, noteIds) {
  const ids = [...new Set(noteIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map();
  if (!ids.length || !(await lessonNotes.ready(db))) return out;
  const { rows } = await db.query(
    `SELECT n.id, n.title, n.status, to_char(n.note_date, 'YYYY-MM-DD') AS day, s.subject_name, (n.visible_from IS NULL OR n.visible_from <= ${lessonNotes.todaySql(organizationId)}) AS visible_now
       FROM lesson_notes n LEFT JOIN subjects s ON s.subject_id = n.subject_id AND s.organization_id = n.organization_id
      WHERE n.organization_id = $1 AND n.id = ANY($2::int[])`,
    [organizationId, ids]
  );
  // Available: posted and its "visible from" day has come. A posted note whose day hasn't come reads "Not available yet".
  rows.forEach((r) => out.set(Number(r.id), { available: r.status === "posted" && r.visible_now, soon: r.status === "posted" && !r.visible_now, title: r.title, date: r.day, subject: r.subject_name || "" }));
  return out;
}

// A resource row (with lesson_note_id) as the lists show it. Never carries anything but the topic, the day and the subject.
async function annotate(db, organizationId, rows) {
  const notes = await notesFor(db, organizationId, rows.map((r) => r.lessonNoteId).filter(Boolean));
  return rows.map((r) => {
    if (!r.lessonNoteId) return r;
    const n = notes.get(Number(r.lessonNoteId));
    return { ...r, link: false, url: null, name: n ? n.title : r.name, lessonNote: { id: Number(r.lessonNoteId), available: Boolean(n && n.available && featureOn(organizationId)), soon: Boolean(n && n.soon), title: n ? n.title : r.name, date: n ? n.date : "", subject: n ? n.subject : "" } };
  });
}

// Whether the class lets this audience read lesson plans (Class settings › Share with › Lesson plans; off until turned on).
async function classShares(db, organizationId, classId, audience) {
  if (!featureOn(organizationId) || !classId) return false;
  const settings = await classSettings.settingsFor(db, organizationId, classId).catch(() => null);
  return Boolean(settings && settings.lessonPlans === true && (settings[audience] || {}).lessonNotes === true);
}

// The resource rows a family may see in a list: lesson-note ones only where the class shares them with that audience.
async function forFamily(db, organizationId, rows, { audience, classId }) {
  if (!rows.some((r) => r.lessonNoteId)) return rows;
  const shares = await classShares(db, organizationId, classId, audience);
  const kept = rows.filter((r) => !r.lessonNoteId || shares);
  return annotate(db, organizationId, kept);
}

// One lesson-note resource for a family, read only. The caller has already shown the resource's question set to this person by
// the flags the other resources use; this checks the rest. Returns { gone: true } for a note that isn't posted any more,
// null when this person may not read it, otherwise the note's words, never a review or the inspection status.
async function familyNote(db, { organizationId, resourceId, audience, classId }) {
  const rid = lessonNotes.idOf(resourceId);
  if (!rid || !featureOn(organizationId) || !(await columnReady(db)) || !(await lessonNotes.ready(db))) return null;
  if (!(await classShares(db, organizationId, classId, audience))) return null;
  const { rows } = await db.query(
    `SELECT r.question_set_id, r.lesson_note_id, a.class_id AS set_class, a.subject_id AS set_subject
       FROM assessment_set_resources r
       JOIN assessment_question_sets qs ON qs.question_set_id = r.question_set_id AND qs.organization_id = r.organization_id
       JOIN assessments a ON a.assessment_id = qs.assessment_id AND a.organization_id = qs.organization_id
      WHERE r.organization_id = $1 AND r.resource_id = $2 AND r.lesson_note_id IS NOT NULL`,
    [organizationId, rid]
  );
  const resource = rows[0];
  if (!resource || Number(resource.set_class) !== Number(classId)) return null;
  const note = await lessonNotes.noteRow(db, organizationId, Number(resource.lesson_note_id));
  const sameWork = note && Number(note.class_id) === Number(classId) && (!note.subject_id || Number(note.subject_id) === Number(resource.set_subject));
  if (!note || note.status !== "posted" || !sameWork) return { gone: true, setId: Number(resource.question_set_id) };
  if (!note.visible_now) return { gone: true, soon: true, setId: Number(resource.question_set_id) };
  const { rows: files } = await db.query("SELECT id, kind, file_name, size_bytes FROM lesson_note_files WHERE organization_id = $1 AND note_id = $2 ORDER BY id", [organizationId, note.id]);
  return {
    setId: Number(resource.question_set_id), noteId: Number(note.id), title: note.title, date: note.day, subject: note.subject_name || "",
    bodyHtml: lessonNotes.cleanBody(note.body_html), homework: note.homework || "",
    files: files.map((f) => ({ id: Number(f.id), kind: f.kind, name: f.file_name, size: Number(f.size_bytes) || 0 })),
  };
}
// A file inside that note: only the note's own, and only when the note itself may be read.
async function familyNoteFile(db, { organizationId, resourceId, audience, classId, fileId }) {
  const note = await familyNote(db, { organizationId, resourceId, audience, classId });
  const fid = lessonNotes.idOf(fileId);
  if (!note || note.gone || !fid) return null;
  const { rows } = await db.query("SELECT kind, file_name, storage_key FROM lesson_note_files WHERE id = $1 AND note_id = $2 AND organization_id = $3", [fid, note.noteId, organizationId]);
  return rows[0] || null;
}

module.exports = { candidates, add, annotate, forFamily, familyNote, familyNoteFile, notesFor, classShares, columnReady, contextOf, view };
