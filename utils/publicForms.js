"use strict";
// Public forms (feature public_forms): a Custom editor section that lives on the school website
// (filled_by = 'website'). A visitor fills it in on a page of its own; each answer is a row in
// public_form_answers, read in the Custom editor (never in a classroom, never in a portal).
//
// Kept safe from spam on every side (see the route: humanCheck's "public-form" proof of work and
// per-network hourly limit):
//  - only the section's own fields are read, each cut to a length (text 500, long text 5000) and
//    checked by the same rules as every Custom editor answer; a required field must be filled;
//  - a form takes at most DAILY_CAP answers a day (beyond it visitors are asked to try again
//    tomorrow and the form builders are told once);
//  - nothing typed is ever emailed back to the visitor; staff hear on their bell with a short
//    preview, and the visitor's network address is kept only as a salted hash.
const crypto = require("crypto");
const { BoundedMap } = require("./boundedMap");
const cf = require("./customForms");
const { alreadyThere } = require("./schemaHas");

const DAILY_CAP = Number(process.env.PUBLIC_FORM_DAILY_CAP || 200);
const MAX_BODY_BYTES = 40 * 1024;
const CAP_TEXT = 500;
const CAP_LONG = 5000;
const EXPORT_ROWS = 20000;
const STATUSES = ["new", "read", "spam"];
const toldToday = new BoundedMap(2000); // "section:day" -> true, so staff hear about a full day once

const featureOn = (organizationId) => require("./shards/features").isOn("public_forms", { organizationId: Number(organizationId) });
const ready = (db) => alreadyThere(db, { tables: ["public_form_answers", "custom_sections"] });
const secret = () => require("./sessionSecret").sessionSecret(process.env.PUBLIC_FORM_SECRET || process.env.HUMAN_CHECK_SECRET);
const ipHash = (ip) => crypto.createHash("sha256").update(`${secret()}|${String(ip || "unknown")}`).digest("hex");
const asId = (value) => { const n = Number.parseInt(value, 10); return Number.isInteger(n) && n > 0 && String(n) === String(value).trim() ? n : null; };

// The section a visitor may open: live, on the website, with its button on, of a school that has
// the feature. Anything else is null (the page answers 404).
async function publicSection(db, organizationId, sectionId) {
  const org = asId(organizationId);
  const id = asId(sectionId);
  if (!org || !id || !featureOn(org) || !(await ready(db)) || !(await cf.ready(db))) return null;
  const section = await cf.getSection(db, org, id);
  if (!section || section.filledBy !== "website" || section.status !== "live" || !section.site.button) return null;
  return section;
}

// The forms the website shows as buttons.
async function formsForSite(db, organizationId) {
  if (!featureOn(organizationId) || !(await ready(db)) || !(await cf.ready(db))) return [];
  const sections = await cf.listSections(db, organizationId, { status: "live" });
  return sections.filter((section) => section.filledBy === "website" && section.site.button)
    .map((section) => ({ id: section.id, text: section.site.text || section.name, url: `/common/publicDashboard/form/${section.id}?organizationId=${Number(organizationId)}` }));
}

// Every website form of a school with its state, for Management › School website.
async function summary(db, organizationId) {
  if (!featureOn(organizationId) || !(await ready(db)) || !(await cf.ready(db))) return null;
  const sections = (await cf.listSections(db, organizationId)).filter((section) => section.filledBy === "website");
  const { rows } = await db.query(
    "SELECT section_id, COUNT(*) FILTER (WHERE status = 'new')::int AS fresh, COUNT(*)::int AS total FROM public_form_answers WHERE organization_id = $1 GROUP BY section_id", [organizationId]);
  const counts = new Map(rows.map((row) => [Number(row.section_id), row]));
  return sections.map((section) => ({
    id: section.id, name: section.name, live: section.status === "live", button: section.site.button,
    fresh: (counts.get(section.id) || {}).fresh || 0, total: (counts.get(section.id) || {}).total || 0,
    url: `/common/publicDashboard/form/${section.id}?organizationId=${Number(organizationId)}`,
  }));
}

// What a visitor sent, reduced to the section's own fields and cut to length before the usual checks.
function pickPayload(section, body) {
  const payload = {};
  (section.fields || []).forEach((field) => {
    if (field.retired || field.type === "instructions" || !cf.WEBSITE_TYPES.has(field.type)) return;
    const raw = body ? body[field.id] : undefined;
    const cap = field.type === "textarea" ? CAP_LONG : CAP_TEXT;
    if (Array.isArray(raw)) payload[field.id] = raw.filter((item) => typeof item === "string").slice(0, 60).map((item) => item.slice(0, 120));
    else if (typeof raw === "string") payload[field.id] = raw.replace(/\r\n/g, "\n").trim().slice(0, cap);
    else if (typeof raw === "number" || typeof raw === "boolean") payload[field.id] = String(raw);
  });
  return payload;
}

function check(section, body) {
  const { data, errors } = cf.normalizeEntry(section, pickPayload(section, body), {});
  if (errors.length) return { errors: errors.map((error) => error.message) };
  if (!Object.keys(data).length) return { errors: ["Please fill in the form."] };
  return { data };
}

const preview = (section, data) => {
  const field = (section.fields || []).find((f) => data[f.id] !== undefined && f.type !== "instructions");
  return field ? cf.display(field, data[field.id]).replace(/\s+/g, " ").slice(0, 80) : "";
};

async function tellBuilders(db, section, { title, body }) {
  if (!section.tell.builders) return;
  const ids = await cf.buildersOf(db, section.organizationId);
  if (!ids.length) return;
  const link = `/common/management?panel=custom-forms&page=${encodeURIComponent(`/common/custom-forms?section=${section.id}&responses=1`)}`;
  await require("./notificationService").createNotifications(db, ids.map((id) => ({
    orgId: section.organizationId, recipientType: "staff", recipientId: id, type: "custom_form", title: title.slice(0, 250), body, link, refId: section.id,
  })));
}

// Saves one answer. Returns { ok: true }, { errors: [...] } or { full: true }.
async function submit(db, { organizationId, section, body, ip, userAgent }) {
  const cleaned = check(section, body);
  if (cleaned.errors) return { errors: cleaned.errors };
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS n FROM public_form_answers WHERE organization_id = $1 AND section_id = $2 AND created_at > NOW() - INTERVAL '24 hours'",
    [organizationId, section.id]);
  if (rows[0].n >= DAILY_CAP) {
    const key = `${section.id}:${new Date().toISOString().slice(0, 10)}`;
    if (!toldToday.has(key)) {
      toldToday.set(key, true);
      await tellBuilders(db, { ...section, organizationId }, { title: `${section.name}: daily limit reached`, body: `The form got ${DAILY_CAP} answers in a day, so it is closed until tomorrow. Check the answers for spam.` }).catch(() => {});
    }
    return { full: true };
  }
  await db.query(
    "INSERT INTO public_form_answers (organization_id, section_id, answers, ip_hash, user_agent) VALUES ($1, $2, $3::jsonb, $4, $5)",
    [organizationId, section.id, JSON.stringify(cleaned.data), ipHash(ip), String(userAgent || "").slice(0, 200) || null]);
  tellBuilders(db, { ...section, organizationId }, { title: `${section.name}: new answer`, body: preview(section, cleaned.data) || "Someone sent the form." })
    .catch((error) => console.error("[Public forms] notice:", error.message));
  return { ok: true };
}

// ── Reading answers (the Custom editor) ─────────────────────────────────────────────────
async function list(db, organizationId, section, { page = 1, per = 20, status = "" } = {}) {
  const limit = [10, 20, 50, 100].includes(Number(per)) ? Number(per) : 20;
  const offset = (Math.max(1, Number.parseInt(page, 10) || 1) - 1) * limit;
  const only = STATUSES.includes(status) ? status : null;
  const [{ rows }, { rows: counts }] = await Promise.all([
    db.query(
      `SELECT id, answers, status, created_at FROM public_form_answers
        WHERE organization_id = $1 AND section_id = $2 AND ($3::text IS NULL OR status = $3)
        ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5`, [organizationId, section.id, only, limit, offset]),
    db.query("SELECT status, COUNT(*)::int AS n FROM public_form_answers WHERE organization_id = $1 AND section_id = $2 GROUP BY status", [organizationId, section.id]),
  ]);
  const by = Object.fromEntries(counts.map((row) => [row.status, row.n]));
  const fields = (section.fields || []).filter((field) => !field.retired && field.type !== "instructions");
  return {
    per: limit, page: offset / limit + 1,
    counts: { new: by.new || 0, read: by.read || 0, spam: by.spam || 0 },
    total: only ? by[only] || 0 : (by.new || 0) + (by.read || 0) + (by.spam || 0),
    fields: fields.map((field) => ({ id: field.id, label: field.label })),
    rows: rows.map((row) => ({
      id: Number(row.id), status: row.status, at: row.created_at,
      // Words, never markup: the page draws them with textContent.
      values: fields.map((field) => cf.display(field, (row.answers || {})[field.id])),
    })),
  };
}

async function setStatus(db, organizationId, sectionId, ids, status) {
  if (!STATUSES.includes(status)) return 0;
  const { rowCount } = await db.query("UPDATE public_form_answers SET status = $4 WHERE organization_id = $1 AND section_id = $2 AND id = ANY($3::bigint[])", [organizationId, sectionId, ids, status]);
  return rowCount;
}
async function remove(db, organizationId, sectionId, ids) {
  const { rowCount } = await db.query("DELETE FROM public_form_answers WHERE organization_id = $1 AND section_id = $2 AND id = ANY($3::bigint[])", [organizationId, sectionId, ids]);
  return rowCount;
}

// Quoted, and a cell starting like a formula is made plain text so a spreadsheet never runs it.
const csvCell = (value) => {
  let out = String(value == null ? "" : value);
  if (/^[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return `"${out.replace(/"/g, '""')}"`;
};
async function csv(db, organizationId, section) {
  const fields = (section.fields || []).filter((field) => !field.retired && field.type !== "instructions");
  const { rows } = await db.query(
    `SELECT answers, status, created_at FROM public_form_answers WHERE organization_id = $1 AND section_id = $2 AND status <> 'spam'
      ORDER BY created_at DESC, id DESC LIMIT ${EXPORT_ROWS}`, [organizationId, section.id]);
  const lines = [["Received", "Status", ...fields.map((field) => field.label)]]
    .concat(rows.map((row) => [new Date(row.created_at).toISOString().slice(0, 16).replace("T", " "), row.status, ...fields.map((field) => cf.display(field, (row.answers || {})[field.id]))]));
  return "﻿" + lines.map((line) => line.map(csvCell).join(",")).join("\r\n");
}

module.exports = { DAILY_CAP, MAX_BODY_BYTES, featureOn, ready, publicSection, formsForSite, summary, pickPayload, check, submit, list, setStatus, remove, csv, csvCell, ipHash, _toldReset: () => toldToday.clear() };
