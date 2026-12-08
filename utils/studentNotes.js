"use strict";

// Student notes (feature student_notes): working notes staff keep on a student, with formatted text.
//
// THE CONTRACT (other code, such as the data migration, writes through this module and never to the table directly):
//   table student_notes (database/migrations/2027-03-05_student_notes.sql; until it has run, ready() is false and
//   every function here does nothing, so callers may call them unconditionally).
//   - body_html is cleaned on save AND on read (cleanBody): bold, italic, underline, headings, lists and web / mail / phone
//     links; never scripts, handlers, styles, pictures or javascript: links. body_text is the plain copy used for search.
//   - source: 'staff' (the student page's Notes tab), 'form' (the optional note on Add student / Edit student),
//     'admission' (the family's note on the online application, approved with it) or 'migration' (from the school's old system).
//   - visibility: 'staff' = staff who can open the student; 'managers' = managers and supervisors only.
//   - viewing: whoever can open the student (a teacher or supervisor only students of their own classes, inScope).
//     Writing: Edit Students, or a teacher / supervisor of the student's class. Changing or removing a note: its author
//     or a manager (Manager, the school's own account, a Managira admin looking in). Parents, students and drivers never.
//   - a note is attached to its student (ON DELETE CASCADE): deleting a student removes their notes with them.
//
//   addNote(db, { orgId, studentId, bodyHtml | text, title, source, visibility, pinned, createdBy, createdByName, createdAt })
//       -> the stored note (see present) or null (empty body, unknown student or table not there). `text` is plain text:
//       escaped and turned into paragraphs. Pass `createdAt` to keep an old system's date.
//   addNotes(db, orgId, notes[])  one statement for many (unnest); each item shaped like addNote's without orgId -> count stored.
//   listFor(db, { orgId, studentId, manager, limit, offset }) -> { notes, total }, pinned first then newest.
//   countFor(db, orgId, studentId, { manager }) -> number.
//   addNotesWithIds / statesOf / refreshMigrationNotes / removeMigrationNotes: the data migration's own (see above their code).
//   cleanBody(html) -> cleaned html;  plainOf(html) -> plain text;  textToHtml(text) -> html;  ready(db) -> boolean.

const sanitizeHtml = require("./sanitizeHtml");

const FEATURE = "student_notes";
const LIMITS = Object.freeze({ title: 160, bodyText: 20000, bodyHtml: 90000, application: 5000 });
const SOURCES = Object.freeze({
  staff: "",
  form: "Added on the student form",
  admission: "Added at admission",
  migration: "From your old system",
});
const VISIBILITY = Object.freeze({ staff: "Everyone who can open this student", managers: "Managers and supervisors only" });
const PAGE = 8;

const featureOn = (organizationId) => {
  try { return require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) }); } catch (_e) { return false; }
};

// ---- the tables: code works before the migration has run -------------------------------------------------------
let known = false;
let lastMiss = 0;
async function ready(db) {
  if (known) return true;
  if (Date.now() - lastMiss < 60000) return false;
  try {
    const { rows } = await db.query("SELECT to_regclass('public.student_notes') IS NOT NULL AS ok");
    known = rows[0]?.ok === true;
  } catch (_e) { known = false; }
  if (!known) lastMiss = Date.now();
  return known;
}
let columnKnown = false;
let columnMiss = 0;
// pending_students.admission_note (the family's note on the online application).
async function applicationReady(db) {
  if (columnKnown) return true;
  if (Date.now() - columnMiss < 60000) return false;
  try {
    const { rows } = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pending_students' AND column_name = 'admission_note' LIMIT 1");
    columnKnown = rows.length > 0;
  } catch (_e) { columnKnown = false; }
  if (!columnKnown) columnMiss = Date.now();
  return columnKnown;
}

// ---- text ------------------------------------------------------------------------------------------------------
const NOTE_HTML = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "a", "h3", "h4"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowProtocolRelative: false,
  transformTags: {
    a: (tag, attribs) => ({ tagName: "a", attribs: { href: attribs.href || "", target: "_blank", rel: "noopener noreferrer nofollow" } }),
    h1: "h3", h2: "h3", h5: "h4", h6: "h4", div: "p",
  },
};
const NO_TAGS = { allowedTags: [], allowedAttributes: {} };
const unescapeText = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function cleanBody(html) {
  const cleaned = sanitizeHtml(String(html || "").slice(0, 200000), NOTE_HTML);
  return cleaned.replace(/<(p|h3|h4)>(\s|&nbsp;|<br\s*\/?>)*<\/\1>/g, "").trim();
}
// The note's words with the formatting taken off (blocks and line breaks become spaces).
function plainOf(html) {
  const spaced = String(html || "").replace(/<\/(p|li|h3|h4|ul|ol)>|<br\s*\/?>/gi, " ");
  return unescapeText(sanitizeHtml(spaced, NO_TAGS)).replace(/\s+/g, " ").trim();
}
// Plain text (a family's typed note, an old system's text): escaped, one paragraph per blank-line block, line breaks kept.
function textToHtml(text) {
  const blocks = String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().split(/\n{2,}/).filter((b) => b.trim());
  return blocks.map((b) => `<p>${escapeHtml(b.trim()).replace(/\n/g, "<br>")}</p>`).join("");
}
const clean = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

// What a body (html or plain text) becomes: { html, text } or null when there is nothing to keep.
function bodyOf({ bodyHtml, text }, maxText = LIMITS.bodyText) {
  const html = bodyHtml !== undefined && bodyHtml !== null && String(bodyHtml).trim() !== "" ? cleanBody(bodyHtml) : (text ? cleanBody(textToHtml(text)) : "");
  const plain = plainOf(html);
  if (!plain) return null;
  if (plain.length > maxText) return { error: `That note is too long. Keep it under ${maxText.toLocaleString("en-US")} characters.` };
  if (html.length > LIMITS.bodyHtml) return { error: "That note is too long." };
  return { html, text: plain };
}

// ---- who ---------------------------------------------------------------------------------------------------------
const roleOf = (req) => String(req.session?.userRole || req.session?.user?.account_type || req.session?.accountType || "").trim().toLowerCase();
// Managers and supervisors read managers-only notes (the student files' rule).
const seesManagersOnly = (req) => require("./studentDocuments").isManagerRole(req);
// A manager of the school (Manager, its own account, a Managira admin looking in) changes any note.
const isManager = (req) => require("./sessionRole").isManagerSession(req.session || {});
// The signed-in person as a note's author: the school's own account and a looking-in admin have no staff row to point to.
function actorOf(req) {
  const user = req.session?.user || {};
  const own = String(req.session?.accountType || user.account_type || "").trim().toLowerCase() === "organization";
  const lookingIn = require("./sessionRole").lookingIn(req.session);
  const id = own || lookingIn ? null : (Number(user.user_id || req.session?.userId) || null);
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || String(req.session?.organizationName || "") || "Staff";
  return { id, name: name.slice(0, 120) };
}
const sameStudent = (db, req, studentId) => require("./studentDocuments").inScope(db, req, studentId);

// Writing: Edit Students, or a teacher / supervisor assigned to the student's class (main, assistant or subject teacher
// of it counts for reading only; leading the class, or any supervisor assigned to it, writes).
async function canWrite(db, req, student) {
  const perms = require("../middleware/permissionMiddleware");
  if (await perms.userHasPermission(db, perms.sessionActor(req), perms.PERMISSIONS.STUDENTS_EDIT).catch(() => false)) return true;
  const classId = Number(student && student.class_id);
  if (!classId) return false;
  const role = roleOf(req);
  const classScope = require("./classScope");
  if (role === "teacher") return Boolean((await classScope.teacherScope(db, req))?.mainClasses.has(classId));
  if (role === "supervisor" || role === "superviser") return Boolean((await classScope.assignedClasses(db, req))?.has(classId));
  return false;
}
const canChange = (req, row) => isManager(req) || (row.created_by != null && Number(row.created_by) === (actorOf(req).id || -1));

// ---- reading ----------------------------------------------------------------------------------------------------
function present(row, req) {
  const at = (v) => (v instanceof Date ? v.toISOString() : v ? new Date(v).toISOString() : null);
  return {
    id: Number(row.id),
    studentId: Number(row.student_id),
    title: row.title || "",
    bodyHtml: cleanBody(row.body_html),
    source: row.source,
    sourceLabel: SOURCES[row.source] || "",
    visibility: row.visibility,
    visibilityLabel: VISIBILITY[row.visibility] || VISIBILITY.staff,
    pinned: row.pinned === true,
    createdAt: at(row.created_at),
    createdByName: row.created_by_name || "",
    updatedAt: at(row.updated_at),
    edited: row.edited === true,
    canChange: req ? canChange(req, row) : false,
  };
}

async function listFor(db, { orgId, studentId, manager = false, limit = PAGE, offset = 0, req = null }) {
  if (!(await ready(db))) return { notes: [], total: 0 };
  const size = Math.min(50, Math.max(1, Number(limit) || PAGE));
  const { rows } = await db.query(
    `SELECT *, COUNT(*) OVER ()::int AS total FROM student_notes
      WHERE organization_id = $1 AND student_id = $2 AND ($3::boolean OR visibility <> 'managers')
      ORDER BY pinned DESC, created_at DESC, id DESC LIMIT $4 OFFSET $5`,
    [orgId, studentId, manager === true, size, Math.max(0, Number(offset) || 0)]
  );
  return { notes: rows.map((row) => present(row, req)), total: rows[0] ? rows[0].total : 0 };
}
async function countFor(db, orgId, studentId, { manager = false } = {}) {
  if (!(await ready(db))) return 0;
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS n FROM student_notes WHERE organization_id = $1 AND student_id = $2 AND ($3::boolean OR visibility <> 'managers')",
    [orgId, studentId, manager === true]
  );
  return rows[0].n;
}
async function findOne(db, orgId, studentId, id) {
  if (!(await ready(db))) return null;
  const { rows } = await db.query("SELECT * FROM student_notes WHERE organization_id = $1 AND student_id = $2 AND id = $3", [orgId, studentId, id]);
  return rows[0] || null;
}

// ---- writing ----------------------------------------------------------------------------------------------------
const sourceOf = (value) => (Object.prototype.hasOwnProperty.call(SOURCES, value) ? value : "staff");
const visibilityOf = (value) => (value === "managers" ? "managers" : "staff");

function shape(orgId, studentId, input) {
  const body = bodyOf(input);
  if (!body || body.error) return body || null;
  return {
    orgId: Number(orgId), studentId: Number(studentId), html: body.html, text: body.text,
    title: clean(input.title, LIMITS.title) || null,
    source: sourceOf(input.source), visibility: visibilityOf(input.visibility), pinned: input.pinned === true,
    createdBy: Number(input.createdBy) || null, createdByName: clean(input.createdByName, 120) || null,
    createdAt: input.createdAt ? new Date(input.createdAt) : null,
  };
}

async function addNote(db, input) {
  if (!(await ready(db))) return null;
  const made = shape(input.orgId, input.studentId, input);
  if (!made) return null;
  if (made.error) return { error: made.error };
  const { rows } = await db.query(
    `INSERT INTO student_notes (organization_id, student_id, title, body_html, body_text, source, visibility, pinned, created_by, created_by_name, created_at, updated_by, updated_at)
     SELECT $1, s.student_id, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, NOW()), $9, COALESCE($11::timestamptz, NOW())
       FROM students s WHERE s.student_id = $2 AND s.organization_id = $1
     RETURNING *`,
    [made.orgId, made.studentId, made.title, made.html, made.text, made.source, made.visibility, made.pinned, made.createdBy, made.createdByName, made.createdAt && !Number.isNaN(made.createdAt.getTime()) ? made.createdAt.toISOString() : null]
  );
  return rows[0] ? present(rows[0]) : null;
}

// Many at once: one array per column (a statement takes at most 65,535 values). Notes that are empty or too long are skipped.
async function addNotes(db, orgId, notes) {
  if (!(await ready(db)) || !Array.isArray(notes) || !notes.length) return 0;
  const made = notes.map((n) => shape(orgId, n.studentId, n)).filter((n) => n && !n.error);
  let stored = 0;
  for (let i = 0; i < made.length; i += 2000) {
    const part = made.slice(i, i + 2000);
    const { rowCount } = await db.query(
      `INSERT INTO student_notes (organization_id, student_id, title, body_html, body_text, source, visibility, pinned, created_by, created_by_name, created_at, updated_by, updated_at)
       SELECT $1, s.student_id, x.title, x.html, x.text, x.source, x.visibility, x.pinned, x.created_by, x.created_by_name, COALESCE(x.created_at, NOW()), x.created_by, COALESCE(x.created_at, NOW())
         FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::boolean[], $9::int[], $10::text[], $11::timestamptz[])
              AS x(student_id, title, html, text, source, visibility, pinned, created_by, created_by_name, created_at)
         JOIN students s ON s.student_id = x.student_id AND s.organization_id = $1`,
      [orgId, part.map((n) => n.studentId), part.map((n) => n.title), part.map((n) => n.html), part.map((n) => n.text), part.map((n) => n.source),
        part.map((n) => n.visibility), part.map((n) => n.pinned), part.map((n) => n.createdBy), part.map((n) => n.createdByName),
        part.map((n) => (n.createdAt && !Number.isNaN(n.createdAt.getTime()) ? n.createdAt.toISOString() : null))]
    );
    stored += rowCount;
  }
  return stored;
}

// ---- the data migration's notes ---------------------------------------------------------------------------------
// What a school's old system had that Managira has no place for (utils/migration/notes.js) is written here, one note per
// student per audience, and kept the same note when the migration is applied again. All four work in one statement for
// many notes (one array per column) and do nothing before the table exists.
//   addNotesWithIds(db, orgId, notes[{ ref, studentId, title, bodyHtml, visibility }]) -> [{ ref, id }]   (source 'migration')
//   statesOf(db, orgId, ids[]) -> Map(id -> { edited })      the notes that still exist, and whether staff changed them
//   refreshMigrationNotes(db, orgId, [{ id, title, bodyHtml, visibility }]) -> [ids refreshed]   only a migration note nobody has edited
//   removeMigrationNotes(db, orgId, ids[]) -> number removed   likewise only untouched migration notes
async function addNotesWithIds(db, orgId, notes) {
  if (!(await ready(db)) || !Array.isArray(notes) || !notes.length) return [];
  const made = notes.map((n) => ({ ref: String(n.ref), note: shape(orgId, n.studentId, { ...n, text: undefined, source: "migration", createdByName: "Data migration" }) })).filter((n) => n.note && !n.note.error);
  const out = [];
  for (let i = 0; i < made.length; i += 2000) {
    const part = made.slice(i, i + 2000);
    // Numbers set aside first, so each note is known by the one it was made for.
    const { rows: seq } = await db.query("SELECT nextval(pg_get_serial_sequence('student_notes', 'id'))::bigint AS id FROM generate_series(1, $1)", [part.length]);
    const ids = seq.map((r) => String(r.id));
    const { rows } = await db.query(
      `INSERT INTO student_notes (id, organization_id, student_id, title, body_html, body_text, source, visibility, pinned, created_by, created_by_name, created_at, updated_by, updated_at)
       SELECT x.id, $1, s.student_id, x.title, x.html, x.text, 'migration', x.visibility, FALSE, NULL, 'Data migration', NOW(), NULL, NOW()
         FROM unnest($2::bigint[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[]) AS x(id, student_id, title, html, text, visibility)
         JOIN students s ON s.student_id = x.student_id AND s.organization_id = $1
       RETURNING id`,
      [orgId, ids, part.map((n) => n.note.studentId), part.map((n) => n.note.title), part.map((n) => n.note.html), part.map((n) => n.note.text), part.map((n) => n.note.visibility)]
    );
    const stored = new Set(rows.map((r) => String(r.id)));
    part.forEach((n, k) => { if (stored.has(ids[k])) out.push({ ref: n.ref, id: Number(ids[k]) }); });
  }
  return out;
}
async function statesOf(db, orgId, ids) {
  const map = new Map();
  if (!(await ready(db)) || !ids.length) return map;
  const { rows } = await db.query("SELECT id, edited FROM student_notes WHERE organization_id = $1 AND id = ANY($2::bigint[])", [orgId, ids]);
  for (const r of rows) map.set(Number(r.id), { edited: r.edited === true });
  return map;
}
async function refreshMigrationNotes(db, orgId, items) {
  if (!(await ready(db)) || !items.length) return [];
  const done = [];
  const made = items.map((n) => ({ id: Number(n.id), body: bodyOf({ bodyHtml: n.bodyHtml }), title: clean(n.title, LIMITS.title) || null, visibility: visibilityOf(n.visibility) })).filter((n) => n.body && !n.body.error);
  for (let i = 0; i < made.length; i += 2000) {
    const part = made.slice(i, i + 2000);
    const { rows } = await db.query(
      `UPDATE student_notes n SET title = x.title, body_html = x.html, body_text = x.text, visibility = x.visibility, updated_at = NOW()
         FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[]) AS x(id, title, html, text, visibility)
        WHERE n.organization_id = $1 AND n.id = x.id AND n.source = 'migration' AND n.edited = FALSE RETURNING n.id`,
      [orgId, part.map((n) => n.id), part.map((n) => n.title), part.map((n) => n.body.html), part.map((n) => n.body.text), part.map((n) => n.visibility)]
    );
    for (const r of rows) done.push(Number(r.id));
  }
  return done;
}
async function removeMigrationNotes(db, orgId, ids) {
  if (!(await ready(db)) || !ids.length) return 0;
  const { rowCount } = await db.query("DELETE FROM student_notes WHERE organization_id = $1 AND id = ANY($2::bigint[]) AND source = 'migration' AND edited = FALSE", [orgId, ids]);
  return rowCount;
}

async function updateNote(db, { orgId, studentId, id, bodyHtml, text, title, visibility, pinned, updatedBy }) {
  const body = bodyOf({ bodyHtml, text });
  if (!body) return { error: "Write something in the note first." };
  if (body.error) return body;
  const { rows } = await db.query(
    `UPDATE student_notes SET title = $4, body_html = $5, body_text = $6, visibility = $7, pinned = COALESCE($8, pinned), edited = TRUE, updated_by = $9, updated_at = NOW()
      WHERE organization_id = $1 AND student_id = $2 AND id = $3 RETURNING *`,
    [orgId, studentId, id, clean(title, LIMITS.title) || null, body.html, body.text, visibilityOf(visibility), typeof pinned === "boolean" ? pinned : null, Number(updatedBy) || null]
  );
  return rows[0] ? { note: present(rows[0]) } : { error: "That note wasn't found." };
}
async function setPinned(db, orgId, studentId, id, pinned) {
  const { rowCount } = await db.query("UPDATE student_notes SET pinned = $4 WHERE organization_id = $1 AND student_id = $2 AND id = $3", [orgId, studentId, id, pinned === true]);
  return rowCount === 1;
}
async function removeNote(db, orgId, studentId, id) {
  const { rowCount } = await db.query("DELETE FROM student_notes WHERE organization_id = $1 AND student_id = $2 AND id = $3", [orgId, studentId, id]);
  return rowCount === 1;
}

// ---- the forms ---------------------------------------------------------------------------------------------------
// Add student and Edit student: an optional note typed with the student (field studentNote_<key>, its visibility in
// studentNoteVisibility_<key>); it becomes a NEW note, older ones are never touched. Returns { added, problem }.
async function saveFromForm(db, req, { studentId, key, body = {} }) {
  const organizationId = Number(req.session.organizationId);
  const html = body[`studentNote_${key}`];
  if (html === undefined || String(html).trim() === "") return { added: 0 };
  if (!featureOn(organizationId) || !(await ready(db))) return { added: 0 };
  const actor = actorOf(req);
  let visibility = body[`studentNoteVisibility_${key}`] === "managers" ? "managers" : "staff";
  if (visibility === "managers" && !seesManagersOnly(req)) visibility = "staff";
  const saved = await addNote(db, { orgId: organizationId, studentId, bodyHtml: html, title: body[`studentNoteTitle_${key}`], source: "form", visibility, createdBy: actor.id, createdByName: actor.name });
  if (saved && saved.error) return { added: 0, problem: saved.error };
  return { added: saved ? 1 : 0 };
}

// ---- the online application ---------------------------------------------------------------------------------------
// The school's choice (Admission Settings › Student fields): ask the family for a note. Off until chosen.
async function settingsFor(db, orgId) {
  try {
    const { rows } = await db.query("SELECT on_application FROM student_note_settings WHERE organization_id = $1", [orgId]);
    return { onApplication: rows[0] ? rows[0].on_application === true : false, ready: true };
  } catch (_e) { return { onApplication: false, ready: false }; }
}
async function saveSettings(db, orgId, { onApplication }, userId = null) {
  await db.query(
    `INSERT INTO student_note_settings (organization_id, on_application, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET on_application = EXCLUDED.on_application, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [orgId, onApplication === true, userId]
  );
  return settingsFor(db, orgId);
}
// Whether the public application asks for a note: the feature, the school's choice and the columns being there.
async function askedOnApplication(db, orgId) {
  if (!featureOn(orgId) || !(await applicationReady(db)) || !(await ready(db))) return false;
  return (await settingsFor(db, orgId)).onApplication === true;
}
// What a family typed: plain text only, limited, never formatted.
const applicationText = (value) => String(value == null ? "" : value).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, LIMITS.application);
// When an application is approved its note becomes the student's first note (source 'admission').
async function approveApplicationNote(client, { orgId, studentId, applicationNote, createdAt }) {
  const text = applicationText(applicationNote);
  if (!text || !(await ready(client))) return null;
  return addNote(client, { orgId, studentId, text, title: "From the application", source: "admission", visibility: "staff", createdByName: "Family", createdAt });
}

module.exports = {
  FEATURE, LIMITS, SOURCES, VISIBILITY, PAGE,
  featureOn, ready, applicationReady,
  cleanBody, plainOf, textToHtml, bodyOf,
  actorOf, isManager, seesManagersOnly, sameStudent, canWrite, canChange,
  present, listFor, countFor, findOne,
  addNote, addNotes, addNotesWithIds, statesOf, refreshMigrationNotes, removeMigrationNotes, updateNote, setPinned, removeNote,
  saveFromForm,
  settingsFor, saveSettings, askedOnApplication, applicationText, approveApplicationNote,
};
