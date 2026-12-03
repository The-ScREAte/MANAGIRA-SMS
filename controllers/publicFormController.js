"use strict";
// Public forms (utils/publicForms.js): the page a visitor fills in, the sending of it, and the
// answers' list in the Custom editor (Custom Editor permission, that school's own sections only).
const cf = require("../utils/customForms");
const pf = require("../utils/publicForms");

const orgOfVisitor = (req) => {
  const given = String((req.query && req.query.organizationId) || "").trim();
  if (/^\d{1,9}$/.test(given) && Number(given) > 0) return Number(given);
  return req.schoolDetails && req.schoolDetails.organization_id ? Number(req.schoolDetails.organization_id) : null;
};
const notFound = (req, res) => res.status(404).type("txt").send("This form isn't available.");
const wantsJson = (req) => /application\/json/.test(String(req.get("accept") || ""));

// GET /common/publicDashboard/form/:id?organizationId=
async function page(req, res, db) {
  const organizationId = orgOfVisitor(req);
  const section = await pf.publicSection(db, organizationId, req.params.id);
  if (!section) return notFound(req, res);
  const { rows } = await db.query("SELECT organization_id, organization_name, logo, theme_color, font_style FROM organizations WHERE organization_id = $1", [organizationId]);
  if (!rows[0]) return notFound(req, res);
  res.set("Cache-Control", "no-store");
  return res.render("common/publicForm", {
    layout: false,
    title: `${section.name} - ${rows[0].organization_name}`,
    orgDetails: rows[0],
    organizationId,
    section: { id: section.id, name: section.name, notes: section.notes, fields: section.fields.filter((field) => !field.retired) },
    sent: req.query.sent === "1",
    error: typeof req.flash === "function" ? (req.flash("error") || [])[0] || "" : "",
  });
}

// POST /common/publicDashboard/form/:id?organizationId= (after requireHuman)
async function send(req, res, db) {
  const reply = (status, message, extra = {}) => {
    if (wantsJson(req)) return res.status(status).json({ success: status < 400, message, ...extra });
    if (status < 400) return res.redirect(`${req.baseUrl}${req.path}?organizationId=${organizationId || ""}&sent=1`);
    if (typeof req.flash === "function") req.flash("error", message);
    return res.redirect(`${req.baseUrl}${req.path}?organizationId=${organizationId || ""}`);
  };
  const organizationId = orgOfVisitor(req);
  if (Number(req.get("content-length") || 0) > pf.MAX_BODY_BYTES) return reply(413, "That is too much to send. Please shorten your answers.");
  const section = await pf.publicSection(db, organizationId, req.params.id);
  if (!section) return reply(404, "This form isn't available.");
  const result = await pf.submit(db, { organizationId, section, body: req.body || {}, ip: req.ip, userAgent: req.get("user-agent") });
  if (result.full) return reply(429, "This form has reached its limit for today. Please try again tomorrow.");
  if (result.errors) return reply(400, result.errors[0], { errors: result.errors });
  return reply(200, "Thank you. Your answers have been sent to the school.");
}

// ── Staff: the Custom editor ────────────────────────────────────────────────────────────
const orgOf = (req) => Number(req.session.organizationId);
async function ownSection(db, req, res) {
  const id = Number.parseInt(req.params.id, 10);
  const section = Number.isInteger(id) && id > 0 && pf.featureOn(orgOf(req)) && (await pf.ready(db)) ? await cf.getSection(db, orgOf(req), id) : null;
  if (!section || section.filledBy !== "website") { res.status(404).json({ success: false, error: "That form isn't available." }); return null; }
  return section;
}
const ids = (body) => (Array.isArray(body && body.ids) ? body.ids : []).map((n) => Number.parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);

async function answers(req, res, db) {
  const section = await ownSection(db, req, res);
  if (!section) return;
  const data = await pf.list(db, orgOf(req), section, { page: req.query.page, per: req.query.per, status: String(req.query.status || "") });
  res.set("Cache-Control", "no-store");
  return res.json({ success: true, ...data });
}
async function mark(req, res, db) {
  const section = await ownSection(db, req, res);
  if (!section) return;
  const changed = await pf.setStatus(db, orgOf(req), section.id, ids(req.body), String((req.body && req.body.status) || ""));
  return res.json({ success: true, changed });
}
async function remove(req, res, db) {
  const section = await ownSection(db, req, res);
  if (!section) return;
  return res.json({ success: true, removed: await pf.remove(db, orgOf(req), section.id, ids(req.body)) });
}
async function download(req, res, db) {
  const section = await ownSection(db, req, res);
  if (!section) return;
  const name = String(section.name || "answers").replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "answers";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  return res.send(await pf.csv(db, orgOf(req), section));
}

const wrap = (handler) => async (req, res, db) => {
  try { return await handler(req, res, db); } catch (error) {
    console.error("[Public forms]", error.message);
    if (req.method === "GET" && !wantsJson(req) && handler === page) return res.status(500).type("txt").send("This form could not load. Please try again.");
    return res.status(500).json({ success: false, message: "Something went wrong. Please try again.", error: "Something went wrong. Please try again." });
  }
};

// A form is small: anything bigger is refused before the proof of work is even checked.
const limit = (req, res, next) => (Number(req.get("content-length") || 0) > pf.MAX_BODY_BYTES
  ? res.status(413).json({ success: false, message: "That is too much to send. Please shorten your answers." })
  : next());

module.exports = { limit, page: wrap(page), send: wrap(send), answers: wrap(answers), mark: wrap(mark), remove: wrap(remove), download: wrap(download) };
