"use strict";
// Admin › Platform › Export a school's data (utils/schoolExport/, docs/SCHOOL_EXPORT.md). Full Admin only, with the
// password confirmed again (utils/adminRouteMap.js lines). The page only asks and shows: the export itself runs in the
// background (jobs.js) and streams into private storage; a download is a link that works for five minutes.
const db = require("../config/db");
const accounts = require("../utils/adminAccounts");
const jobs = require("../utils/schoolExport/jobs");
const storage = require("../utils/schoolExport/storage");
const manifest = require("../utils/schoolExport/manifest");
const { FORMATS } = require("../utils/schoolExport/exporter");

const adminOf = async (req) => {
  let email = "";
  try { email = (await db.query("SELECT email FROM users WHERE user_id = $1", [req.session.userId])).rows[0]?.email || ""; } catch (_e) { /* the audit still has the id */ }
  return { id: Number(req.session.userId), email };
};
const actorOf = (admin) => `${admin.email || `user ${admin.id}`} (Admin)`;
const sizeOf = (bytes) => (bytes === null || bytes === undefined ? "" : Number(bytes) >= 1073741824 ? `${(bytes / 1073741824).toFixed(2)} GB` : Number(bytes) >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// The same shape for the page and for its progress requests.
function viewOf(job, adminId) {
  const p = job.progress || {};
  const total = Number(p.tablesTotal) || 0;
  const fileTotal = Number(p.filesTotal) || 0;
  const done = job.status === "ready" ? 100 : total ? Math.min(99, Math.round(((p.phase === "files" || p.phase === "finishing" ? total : Number(p.tablesDone) || 0) / total) * (fileTotal && p.phase === "files" ? 85 : 95) + (p.phase === "files" && fileTotal ? ((Number(p.filesDone) || 0) / fileTotal) * 14 : 0))) : 0;
  const words = job.status === "queued" ? "Waiting its turn"
    : job.status === "running" ? (p.phase === "files" ? `Copying files (${(p.filesDone || 0).toLocaleString("en-US")} of ${fileTotal.toLocaleString("en-US")})`
      : p.phase === "finishing" ? "Finishing the archive"
      : total ? `${p.table ? `Reading ${p.table}` : "Starting"} (${p.tablesDone || 0} of ${total} tables, ${(p.rows || 0).toLocaleString("en-US")} rows)` : "Starting")
      : "";
  return {
    id: Number(job.export_id), schoolId: Number(job.organization_id), school: job.school_name, status: job.status,
    format: FORMATS[job.format] || job.format, reason: job.reason, by: job.requested_by, mine: Number(job.requested_by_user_id) === Number(adminId),
    areas: ((job.options && job.options.areas) || []).length, includeFiles: Boolean(job.options && job.options.includeFiles),
    size: sizeOf(job.size_bytes), tables: Array.isArray(job.tables) ? job.tables.length : 0,
    rows: Array.isArray(job.tables) ? job.tables.reduce((n, t) => n + (Number(t.rows) || 0), 0) : Number(p.rows) || 0,
    filesEmbedded: job.files_embedded || 0, filesLinked: job.files_linked || 0, filesMissing: Number(p.filesMissing) || 0,
    error: job.error, percent: done, words, cancelling: Boolean(job.cancel_requested) && ["queued", "running"].includes(job.status),
    created: job.created_at, finished: job.finished_at, expires: job.expires_at, open: ["queued", "running"].includes(job.status),
    sha: job.sha256 || "",
  };
}

const controller = {
  // GET /admin/school-export?q=&school=
  page: async (req, res) => {
    try {
      const ready = await jobs.ready(db);
      const check = storage.check();
      const q = String(req.query.q || "").trim().slice(0, 80);
      const schoolId = accounts.idOf(req.query.school);
      let school = null;
      let hub = null;
      const hubId = accounts.idOf(req.query.hub);
      if (hubId) {
        hub = (await db.query(`SELECT h.hub_id, h.hub_name, COUNT(o.organization_id)::int AS schools FROM managira_hubs h LEFT JOIN organizations o ON o.hub_id = h.hub_id AND COALESCE(o.deleted, FALSE) = FALSE WHERE h.hub_id = $1 GROUP BY h.hub_id, h.hub_name`, [hubId])).rows[0] || null;
        if (!hub) req.flash("error", "That hub doesn't exist.");
      }
      let results = [];
      let hubs = [];
      if (schoolId) {
        school = (await db.query("SELECT organization_id, organization_name, hub_id, COALESCE(deleted, FALSE) AS deleted, COALESCE(on_hold, FALSE) AS on_hold, organization_country FROM organizations WHERE organization_id = $1", [schoolId])).rows[0] || null;
        if (!school) req.flash("error", "That school doesn't exist.");
      } else if (q && !hub) {
        const id = accounts.idOf(q);
        results = (await db.query(
          `SELECT organization_id, organization_name, hub_id, COALESCE(deleted, FALSE) AS deleted, COALESCE(on_hold, FALSE) AS on_hold, organization_country
             FROM organizations WHERE ($2::int IS NOT NULL AND organization_id = $2) OR organization_name ILIKE $1 OR nickname ILIKE $1 OR email ILIKE $1
            ORDER BY organization_name LIMIT 25`, [`%${q.replace(/[%_\\]/g, "\\$&")}%`, id])).rows;
        hubs = (await db.query(
          `SELECT h.hub_id, h.hub_name, COUNT(o.organization_id)::int AS schools FROM managira_hubs h LEFT JOIN organizations o ON o.hub_id = h.hub_id AND COALESCE(o.deleted, FALSE) = FALSE
            WHERE h.hub_name ILIKE $1 OR h.hub_nickname ILIKE $1 GROUP BY h.hub_id, h.hub_name ORDER BY h.hub_name LIMIT 10`, [`%${q.replace(/[%_\\]/g, "\\$&")}%`])).rows;
      }
      const admin = Number(req.session.userId);
      const list = ready ? (school ? await jobs.list(db, school.organization_id, 20) : (await db.query("SELECT * FROM school_exports ORDER BY export_id DESC LIMIT 12")).rows) : [];
      res.render("admin/schoolExport", {
        title: "Export a school's data", ready, storage: check, q, school, hub, results, hubs, areas: manifest.AREAS, formats: FORMATS,
        exports: list.map((job) => viewOf(job, admin)), keepDays: jobs.KEEP_DAYS, capGb: Number(process.env.EXPORT_FILES_CAP_MB || 2048) / 1024,
        messages: req.flash(),
      });
    } catch (error) {
      console.error("[School export] page:", error.message);
      req.flash("error", "The export page couldn't be loaded. Try again.");
      res.redirect("/admin");
    }
  },

  // POST /admin/school-export (one school)
  start: async (req, res) => {
    const back = (id) => `/admin/school-export${id ? `?school=${id}` : ""}`;
    try {
      const orgId = accounts.idOf(req.body.organizationId);
      if (!orgId) { req.flash("error", "Choose a school."); return res.redirect(back()); }
      const admin = await adminOf(req);
      const out = await jobs.enqueue(db, { orgId, admin, reason: req.body.reason, contactConfirmed: req.body.contactConfirmed === "1" || req.body.contactConfirmed === "on", input: { format: req.body.format, areas: req.body.areas, includeFiles: req.body.includeFiles, bom: req.body.bom === undefined ? undefined : req.body.bom !== "0" } });
      if (out.refused) req.flash("error", out.refused);
      else if (out.busy) req.flash("error", "This school already has an export running. Wait for it to finish, or cancel it.");
      else {
        const o = jobs.cleanOptions({ format: req.body.format, areas: req.body.areas, includeFiles: req.body.includeFiles });
        jobs.audit(actorOf(admin), "admin.school_export.started", `school:${orgId}`, { export: Number(out.job.export_id), format: o.format, areas: o.areas, files: o.includeFiles });
        req.flash("success", "The export is queued. It runs in the background: this page shows its progress.");
      }
      return res.redirect(back(orgId));
    } catch (error) {
      console.error("[School export] start:", error.message);
      req.flash("error", "The export couldn't be started. Try again.");
      return res.redirect(back());
    }
  },

  // POST /admin/school-export/hub: one export per school of the hub, each its own job.
  startHub: async (req, res) => {
    try {
      const hubId = accounts.idOf(req.body.hubId);
      if (!hubId) { req.flash("error", "Choose a hub."); return res.redirect("/admin/school-export"); }
      const { rows: hub } = await db.query("SELECT hub_id, hub_name FROM managira_hubs WHERE hub_id = $1", [hubId]);
      if (!hub[0]) { req.flash("error", "That hub doesn't exist."); return res.redirect("/admin/school-export"); }
      const { rows: schools } = await db.query("SELECT organization_id FROM organizations WHERE hub_id = $1 AND COALESCE(deleted, FALSE) = FALSE ORDER BY organization_id LIMIT 200", [hubId]);
      if (!schools.length) { req.flash("error", "That hub has no schools."); return res.redirect("/admin/school-export"); }
      const admin = await adminOf(req);
      let started = 0;
      let refusal = null;
      let skipped = 0;
      for (const school of schools) {
        const out = await jobs.enqueue(db, { orgId: school.organization_id, admin, reason: req.body.reason, contactConfirmed: req.body.contactConfirmed === "1" || req.body.contactConfirmed === "on", input: { format: req.body.format, areas: req.body.areas, includeFiles: req.body.includeFiles } });
        if (out.job) { started += 1; jobs.audit(actorOf(admin), "admin.school_export.started", `school:${school.organization_id}`, { export: Number(out.job.export_id), hub: hubId, format: out.job.format }); }
        else if (out.busy) skipped += 1;
        else { refusal = out.refused; break; }
      }
      if (refusal && !started) req.flash("error", refusal);
      else req.flash("success", `${started} export${started === 1 ? "" : "s"} queued for ${hub[0].hub_name}, one per school, run one after another.${skipped ? ` ${skipped} school${skipped === 1 ? " already had" : "s already had"} an export open and ${skipped === 1 ? "was" : "were"} left alone.` : ""}${refusal ? ` Stopped early: ${refusal}` : ""}`);
      return res.redirect("/admin/school-export");
    } catch (error) {
      console.error("[School export] hub:", error.message);
      req.flash("error", "The hub's exports couldn't be started. Try again.");
      return res.redirect("/admin/school-export");
    }
  },

  // GET /admin/school-export/:id/status.json
  statusJson: async (req, res) => {
    try {
      const job = await jobs.status(db, accounts.idOf(req.params.id));
      if (!job) return res.status(404).json({ success: false, message: "That export doesn't exist." });
      return res.set("Cache-Control", "no-store").json({ success: true, export: viewOf(job, req.session.userId) });
    } catch (_e) {
      return res.status(500).json({ success: false, message: "Progress couldn't be read." });
    }
  },

  cancel: async (req, res) => {
    const id = accounts.idOf(req.params.id);
    const job = id ? await jobs.get(db, id) : null;
    if (!job) { req.flash("error", "That export doesn't exist."); return res.redirect("/admin/school-export"); }
    const done = await jobs.cancel(db, id);
    if (done) { jobs.audit(actorOf(await adminOf(req)), "admin.school_export.cancelled", `school:${job.organization_id}`, { export: id }); req.flash("success", done.status === "cancelled" ? "Cancelled." : "Cancelling: it stops within a few seconds."); }
    else req.flash("error", "That export isn't running.");
    return res.redirect(`/admin/school-export?school=${job.organization_id}`);
  },

  remove: async (req, res) => {
    const id = accounts.idOf(req.params.id);
    const job = id ? await jobs.get(db, id) : null;
    if (!job) { req.flash("error", "That export doesn't exist."); return res.redirect("/admin/school-export"); }
    try {
      const out = await jobs.remove(db, id);
      if (out && out.open) req.flash("error", "Cancel the export first.");
      else { jobs.audit(actorOf(await adminOf(req)), "admin.school_export.deleted", `school:${job.organization_id}`, { export: id, size: job.size_bytes ? Number(job.size_bytes) : null }); req.flash("success", "Deleted. The file is gone from storage."); }
    } catch (error) { req.flash("error", error.message); }
    return res.redirect(`/admin/school-export?school=${job.organization_id}`);
  },

  // GET /admin/school-export/:id/download: only the admin who asked, only a ready export, one link that works for minutes.
  download: async (req, res) => {
    const id = accounts.idOf(req.params.id);
    const job = id ? await jobs.get(db, id) : null;
    const back = job ? `/admin/school-export?school=${job.organization_id}` : "/admin/school-export";
    if (!job || job.status !== "ready" || !job.result_key) { req.flash("error", "That export isn't ready to download."); return res.redirect(back); }
    if (Number(job.requested_by_user_id) !== Number(req.session.userId)) { req.flash("error", "An export can be downloaded only by the admin who started it. Start your own, with your own reason."); return res.redirect(back); }
    if (job.expires_at && new Date(job.expires_at) < new Date()) { req.flash("error", "That export has expired."); return res.redirect(back); }
    const name = `managira-export-${String(job.school_name || "school").normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "school"}-${new Date(job.finished_at || Date.now()).toISOString().slice(0, 10)}-${job.format}.zip`;
    jobs.audit(actorOf(await adminOf(req)), "admin.school_export.download_issued", `school:${job.organization_id}`, { export: id, bytes: job.size_bytes ? Number(job.size_bytes) : null });
    return storage.send(res, job.result_key, name);
  },

  // The old address of Admin › Data Export.
  oldAddress: (req, res) => res.redirect(301, "/admin/school-export"),
};

module.exports = controller;
module.exports.viewOf = viewOf;
