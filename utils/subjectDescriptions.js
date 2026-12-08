"use strict";

// Subject / course descriptions (feature subject_descriptions, migration 2027-03-06_subject_descriptions.sql).
// The school explains what a subject is and what it asks of a student; a small info icon beside the subject's name opens it
// wherever the subject is listed (public/js/subjectInfo.js). A description belongs to the subject of one class, and the
// school edits it by the subject's name, so every class that has "Mathematics" shares one text (a new class that gets the
// subject takes it too: `inherit`). Descriptions are for whoever sees the subject: staff, the parents and the student of its
// class, and visitors of the online admission form for classes it lists; every read carries the school's id.
// Everything is read through to_jsonb, so the code runs before the migration (nothing is found, nothing is shown).
const sanitizeHtml = require("./sanitizeHtml");
const { alreadyThere } = require("./schemaHas");
const features = require("./shards/features");

const FEATURE = "subject_descriptions";
const LIMIT = 5000; // characters of plain text
const MAX_HTML = 60000;

class SubjectDescriptionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });

// ---- the text --------------------------------------------------------------------------------------------------
// What the editor offers: bold, italic, underline, two kinds of list, a heading and links. Nothing else survives.
const ALLOWED = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "h3", "h4", "a"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowProtocolRelative: false,
  transformTags: {
    h1: "h3", h2: "h3", h5: "h4", h6: "h4",
    a: (tag, attribs) => ({ tagName: "a", attribs: { href: attribs.href || "", target: "_blank", rel: "noopener noreferrer" } }),
  },
};
const NO_TAGS = { allowedTags: [], allowedAttributes: {} };

function cleanDescription(html) {
  return sanitizeHtml(String(html || "").slice(0, MAX_HTML), ALLOWED).replace(/<p>(\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, "").trim();
}
// The description with its formatting taken off, for length checks and previews.
function plainOf(html) {
  return sanitizeHtml(String(html || ""), NO_TAGS)
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim();
}
const lengthOf = (text) => Array.from(String(text || "")).length; // characters, an emoji counts as one
// { html, text } to keep, or empty strings when nothing but formatting was typed.
function normalize(input) {
  const html = cleanDescription(input);
  const text = plainOf(html);
  if (!text) return { html: "", text: "" };
  if (lengthOf(text) > LIMIT) throw new SubjectDescriptionError(`A description can be up to ${LIMIT.toLocaleString("en-US")} characters.`);
  return { html, text };
}

// ---- are the columns there --------------------------------------------------------------------------------------
const ready = (db) => alreadyThere(db, { columns: [["subjects", "description_html"], ["subjects", "description_text"], ["subjects", "description_updated_at"]] });
const idList = (ids) => [...new Set((ids || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 2000);

// ---- reading ------------------------------------------------------------------------------------------------------
// One statement for any number of subjects of one school: Map of subject id -> { name, html? } for the ones that have a
// description. `withHtml: false` is for pages that only need to know whether to draw an icon.
async function forSubjects(db, organizationId, ids, { withHtml = true } = {}) {
  const list = idList(ids);
  const found = new Map();
  if (!list.length || !organizationId) return found;
  const { rows } = await db.query(
    `SELECT s.subject_id, s.subject_name${withHtml ? ", to_jsonb(s)->>'description_html' AS html" : ""}
       FROM subjects s
      WHERE s.organization_id = $1 AND s.subject_id = ANY($2::int[])
        AND COALESCE(to_jsonb(s)->>'description_text', '') <> ''`,
    [organizationId, list]
  );
  rows.forEach((row) => found.set(Number(row.subject_id), withHtml ? { name: row.subject_name, html: cleanDescription(row.html) } : { name: row.subject_name }));
  return found;
}
// The ids that have a description, as a Set, when the school has the feature (an empty Set otherwise).
async function idsWith(db, organizationId, ids) {
  if (!featureOn(organizationId)) return new Set();
  try {
    return new Set((await forSubjects(db, organizationId, ids, { withHtml: false })).keys());
  } catch (_error) {
    return new Set();
  }
}
// The same for rows a page already has: sets `has_description` on each row that has a subject_id.
async function markRows(db, organizationId, rows, key = "subject_id") {
  const have = await idsWith(db, organizationId, (rows || []).map((r) => r && r[key]));
  (rows || []).forEach((row) => { if (row) row.has_description = have.has(Number(row[key])); });
  return rows;
}

// The classes of a school's online admission form, with their subjects that have a description: { classId: [{ id, name }] }.
async function publicClassSubjects(db, organizationId) {
  if (!featureOn(organizationId)) return {};
  try {
    const { rows } = await db.query(
      `SELECT s.subject_id, s.subject_name, s.class_id
         FROM subjects s JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
        WHERE s.organization_id = $1 AND s.obsolete_at IS NULL AND c.obsolete_at IS NULL
          AND COALESCE(to_jsonb(s)->>'description_text', '') <> ''
        ORDER BY s.subject_name`,
      [organizationId]
    );
    const out = {};
    rows.forEach((row) => { (out[row.class_id] = out[row.class_id] || []).push({ id: Number(row.subject_id), name: row.subject_name }); });
    return out;
  } catch (_error) {
    return {};
  }
}

// ---- who may read one -----------------------------------------------------------------------------------------------
// The class ids a parent's children are in (their class now and any class they are enrolled in).
const FAMILY_CLASSES = {
  guardian: `SELECT s.class_id FROM students s JOIN guardian_students gs ON gs.student_id = s.student_id WHERE gs.guardian_id = $3 AND s.organization_id = $2
             UNION SELECT es.class_id FROM enrolled_students es JOIN students s ON s.student_id = es.student_id JOIN guardian_students gs ON gs.student_id = s.student_id WHERE gs.guardian_id = $3 AND s.organization_id = $2`,
  student: `SELECT s.class_id FROM students s WHERE s.student_id = $3 AND s.organization_id = $2
            UNION SELECT es.class_id FROM enrolled_students es JOIN students s ON s.student_id = es.student_id WHERE s.student_id = $3 AND s.organization_id = $2`,
};
// One subject's name and description for a door: "staff" (any member of staff of the school), "guardian" and "student" (a
// subject of their own child's / their own class) or "public" (a subject of a class the school's admission form lists).
// Returns { id, name, html } or null when it doesn't exist, has no description or isn't theirs to read.
async function describe(db, { door, organizationId, subjectId, personId = null }) {
  const id = Number(subjectId);
  const org = Number(organizationId);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(org) || org <= 0 || !featureOn(org)) return null;
  let where = "";
  const params = [id, org];
  if (door === "guardian" || door === "student") {
    const who = Number(personId);
    if (!Number.isSafeInteger(who) || who <= 0) return null;
    params.push(who);
    where = ` AND s.class_id IN (${FAMILY_CLASSES[door]})`;
  } else if (door === "public") {
    where = " AND s.obsolete_at IS NULL AND EXISTS (SELECT 1 FROM classes c WHERE c.class_id = s.class_id AND c.organization_id = s.organization_id AND c.obsolete_at IS NULL)";
  } else if (door !== "staff") {
    return null;
  }
  const { rows } = await db.query(
    `SELECT s.subject_id, s.subject_name, to_jsonb(s)->>'description_html' AS html
       FROM subjects s
      WHERE s.subject_id = $1 AND s.organization_id = $2 AND COALESCE(to_jsonb(s)->>'description_text', '') <> ''${where}`,
    params
  );
  if (!rows[0]) return null;
  const html = cleanDescription(rows[0].html);
  return html ? { id, name: rows[0].subject_name, html } : null;
}

// ---- writing --------------------------------------------------------------------------------------------------------
const keyOf = (name) => String(name || "").trim().toLowerCase();
// Whoever holds Manage Classes & Subjects changes the description of a subject in every class of the school that has it (by its
// name, as a rename does); anyone else (a teacher) only the subject rows in their own class scope, the rows named by id.
// `client` is a connection already in a transaction, or the pool. Returns how many subject rows changed.
async function save(client, { organizationId, subjectIds = [], subjectKey = "", html, everywhere = false }) {
  if (!(await ready(client))) throw new SubjectDescriptionError("Descriptions aren't available yet.", 503);
  const { html: clean, text } = normalize(html);
  const org = Number(organizationId);
  if (everywhere) {
    const key = keyOf(subjectKey);
    if (!key) throw new SubjectDescriptionError("Choose a subject.");
    const { rowCount } = await client.query(
      `UPDATE subjects SET description_html = NULLIF($3, ''), description_text = NULLIF($4, ''), description_updated_at = NOW()
        WHERE organization_id = $1 AND LOWER(TRIM(subject_name)) = $2`,
      [org, key, clean, text]
    );
    return rowCount;
  }
  const ids = idList(subjectIds);
  if (!ids.length) throw new SubjectDescriptionError("Choose a subject.");
  const { rowCount } = await client.query(
    `UPDATE subjects SET description_html = NULLIF($3, ''), description_text = NULLIF($4, ''), description_updated_at = NOW()
      WHERE organization_id = $1 AND subject_id = ANY($2::int[])`,
    [org, ids, clean, text]
  );
  return rowCount;
}
// New subject rows take the description a subject of the same name already has in this school (one statement).
async function inherit(client, organizationId, subjectIds) {
  const ids = idList(subjectIds);
  if (!ids.length || !(await ready(client))) return 0;
  const { rowCount } = await client.query(
    `WITH src AS (
       SELECT DISTINCT ON (LOWER(TRIM(o.subject_name))) LOWER(TRIM(o.subject_name)) AS k, o.description_html, o.description_text
         FROM subjects o
        WHERE o.organization_id = $1 AND COALESCE(o.description_text, '') <> ''
        ORDER BY LOWER(TRIM(o.subject_name)), o.description_updated_at DESC NULLS LAST
     )
     UPDATE subjects t SET description_html = src.description_html, description_text = src.description_text, description_updated_at = NOW()
       FROM src
      WHERE t.organization_id = $1 AND t.subject_id = ANY($2::int[]) AND COALESCE(t.description_text, '') = ''
        AND src.k = LOWER(TRIM(t.subject_name))`,
    [Number(organizationId), ids]
  );
  return rowCount;
}

// The info icon for a page drawn on the server: nothing unless the subject is in `have` (a Set from idsWith). Same markup as
// public/js/subjectInfo.js `iconHtml`; the delegated click handler there opens it.
const escapeAttr = (v) => String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ICON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="M12 11v5.2"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/></svg>';
function iconHtml(have, id, name, { door = "", org = "", inline = false } = {}) {
  if (!have || !have.has(Number(id))) return "";
  // inline: a span with role=button, for inside a button that opens something else (a subject card).
  const tag = inline ? "span" : "button";
  return `<${tag}${inline ? ' role="button" tabindex="0"' : ' type="button"'} class="si-btn" data-subject-info="${escapeAttr(id)}" data-si-name="${escapeAttr(name)}"${door ? ` data-si-door="${escapeAttr(door)}"` : ""}${org ? ` data-si-org="${escapeAttr(org)}"` : ""} aria-label="About ${escapeAttr(name)}" title="About this subject">${ICON_SVG}</${tag}>`;
}

module.exports = {
  iconHtml,
  FEATURE, LIMIT, SubjectDescriptionError, featureOn, ready,
  cleanDescription, plainOf, lengthOf, normalize,
  forSubjects, idsWith, markRows, publicClassSubjects, describe, save, inherit,
};
