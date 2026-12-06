"use strict";

// Finance › Families (feature finance_simple): this page's own actions, mounted under /account/settings by
// routes/financeRoute.js. They carry over what the old Overdue page did (notes, saved filters, saved
// reports, emailing parents with the school's own words) and answer JSON, so the page never reloads.
// The emailing and report saving reuse the old handlers (controllers/financeController.js) so a
// message or a report is made exactly as before.

module.exports = ({ router, isAuthenticated, paygiraPage, PERMISSIONS }) => {
  const db = require("../../config/db");
  const c = require("../../controllers/financeController");
  const recovery = [isAuthenticated, ...paygiraPage(PERMISSIONS.PAYGIRA_RECOVERY)];
  const orgOf = (req) => Number(req.session.organizationId);
  const staffName = (req) => [req.session.user?.first_name, req.session.user?.last_name].filter(Boolean).join(" ").trim() || req.session.userName || "Finance User";
  const ids = (list, max = 2000) => [...new Set((Array.isArray(list) ? list : String(list || "").split(",")).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, max);

  // Runs an old form handler that answers with a redirect and a flash message, and gives back
  // that message as JSON.
  async function viaOldHandler(req, res, handler) {
    const original = res.redirect;
    let redirected = false;
    res.redirect = function (target) { redirected = target || true; return this; };
    try {
      await handler(req, res);
    } finally {
      res.redirect = original;
    }
    const flashed = (req.flash && req.flash()) || {};
    const error = (flashed.error || [])[0];
    const success = (flashed.success || [])[0];
    if (error) return res.json({ success: false, message: error });
    if (success) return res.json({ success: true, message: success });
    if (redirected) return res.status(403).json({ success: false, message: "You do not have permission to do that." });
    return null;
  }

  // Who can be emailed, saved filters and saved reports: read when the person opens them.
  router.get("/finance/families/more.json", ...recovery, async (req, res) => {
    const org = orgOf(req);
    try {
      const [loaded, presets, reports] = await Promise.all([
        c._internal.loadArrearsManagementData(org, {}),
        db.query("SELECT preset_id, name, filters FROM finance_arrears_filter_presets WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 24", [org]).catch(() => ({ rows: [] })),
        db.query(
          `SELECT report_id, title, generated_by_name, created_at, record_count, format, total_outstanding
             FROM finance_arrears_reports WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [org]
        ).catch(() => ({ rows: [] })),
      ]);
      const shown = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
      res.json({
        success: true,
        recipients: loaded.recipientReview.recipients.map((r) => ({
          id: Number(r.student_id), student: r.student_name, parent: r.guardian_name || "", email: r.guardian_email || "", phone: r.guardian_phone || "",
          cls: r.class_name || "", owes: Number(r.outstanding || 0), status: r.status,
        })),
        presets: presets.rows.map((p) => ({ id: p.preset_id, name: p.name, filters: p.filters || {} })),
        reports: reports.rows.map((r) => ({ id: r.report_id, title: r.title, by: r.generated_by_name || "", at: shown(r.created_at), count: r.record_count, format: r.format, owed: Number(r.total_outstanding || 0) })),
      });
    } catch (error) {
      console.error("[Families] more:", error.message);
      res.status(500).json({ success: false, message: "That didn't load. Try again." });
    }
  });

  router.post("/finance/families/presets", ...recovery, async (req, res) => {
    const name = String((req.body || {}).name || "").trim().slice(0, 160);
    if (!name) return res.json({ success: false, message: "Give these filters a name." });
    const f = (req.body || {}).filters && typeof req.body.filters === "object" ? req.body.filters : {};
    const clean = {
      schoolYearIds: [], termIds: [],
      classIds: ids(f.classIds, 50).map(String), billIds: ids(f.billIds, 50).map(String),
      statuses: (Array.isArray(f.statuses) ? f.statuses : []).map(String).filter((s) => ["overdue", "partial", "defaulted", "never_paid"].includes(s)),
      dueFrom: /^\d{4}-\d{2}-\d{2}$/.test(f.dueFrom || "") ? f.dueFrom : "", dueTo: /^\d{4}-\d{2}-\d{2}$/.test(f.dueTo || "") ? f.dueTo : "",
      minOutstanding: Number(f.minOutstanding) > 0 ? Number(f.minOutstanding) : 0,
      paymentMethodFilter: ["saved_card", "no_saved_card"].includes(f.paymentMethodFilter) ? f.paymentMethodFilter : "all",
      emailStatusFilter: ["has_email", "no_email"].includes(f.emailStatusFilter) ? f.emailStatusFilter : "all",
      search: String(f.search || "").slice(0, 120),
    };
    try {
      await db.query(
        "INSERT INTO finance_arrears_filter_presets (organization_id, name, filters, created_by) VALUES ($1, $2, $3::jsonb, $4)",
        [orgOf(req), name, JSON.stringify(clean), req.session.user?.user_id || null]
      );
      res.json({ success: true, message: `Saved “${name}”.` });
    } catch (error) {
      console.error("[Families] preset:", error.message);
      res.json({ success: false, message: "That didn't save. Try again." });
    }
  });

  router.post("/finance/families/presets/:id/delete", ...recovery, async (req, res) => {
    await db.query("DELETE FROM finance_arrears_filter_presets WHERE organization_id = $1 AND preset_id = $2", [orgOf(req), Number(req.params.id) || 0]).catch(() => null);
    res.json({ success: true, message: "Removed." });
  });

  // Email parents with the school's own message (the old Overdue page's email, with its fields).
  router.post("/finance/families/email-parents", ...recovery, async (req, res) => {
    const body = req.body || {};
    const chosen = ids(body.studentIds, 500);
    if (!chosen.length) return res.json({ success: false, message: "Choose at least one student." });
    req.body = {
      selected_student_ids: chosen.join(","),
      subject: String(body.subject || "").slice(0, 200),
      body: String(body.body || "").slice(0, 5000),
      include_payment_link: body.includePaymentLink ? "1" : "",
      manual_guardians_json: JSON.stringify(body.manual && typeof body.manual === "object" ? body.manual : {}),
    };
    if (!req.body.subject) delete req.body.subject;
    if (!req.body.body) delete req.body.body;
    const done = await viaOldHandler(req, res, c.arrearsEmailSendPost);
    if (!done && !res.headersSent) res.json({ success: false, message: "Nothing was sent." });
  });

  router.post("/finance/families/report", ...recovery, async (req, res) => {
    const body = req.body || {};
    const chosen = ids(body.studentIds, 5000);
    if (!chosen.length) return res.json({ success: false, message: "Choose at least one student." });
    req.body = {
      selected_student_ids: chosen.join(","),
      report_title: String(body.title || "Overdue balances").slice(0, 200),
      report_period: String(body.period || "").slice(0, 200),
      report_format: body.format === "csv" ? "csv" : "pdf",
      include_sections: (Array.isArray(body.sections) ? body.sections : ["summary", "rows", "bill_breakdown"]).join(","),
      report_notes: String(body.notes || "").slice(0, 2000),
      save_to_library: "1",
      download_immediately: body.download ? "1" : "",
    };
    const done = await viaOldHandler(req, res, c.arrearsReportCreatePost);
    if (!done && !res.headersSent) res.json({ success: false, message: "The report wasn't made." });
  });

  router.post("/finance/families/report/:id/delete", ...recovery, async (req, res) => {
    await db.query("DELETE FROM finance_arrears_reports WHERE organization_id = $1 AND report_id = $2", [orgOf(req), Number(req.params.id) || 0]).catch(() => null);
    res.json({ success: true, message: "Report deleted." });
  });

  // Follow-up notes on a student (what the old Overdue page's Note button saved).
  router.get("/finance/families/:id/notes", ...recovery, async (req, res) => {
    const { rows } = await db.query(
      "SELECT note_id, note, created_by_name, created_at FROM finance_arrears_notes WHERE organization_id = $1 AND student_id = $2 ORDER BY created_at DESC LIMIT 20",
      [orgOf(req), Number(req.params.id) || 0]
    ).catch(() => ({ rows: [] }));
    res.json({ success: true, notes: rows.map((r) => ({ id: r.note_id, note: r.note, by: r.created_by_name || "", at: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : "" })) });
  });

  router.post("/finance/families/:id/notes", ...recovery, async (req, res) => {
    const studentId = Number(req.params.id) || 0;
    const note = String((req.body || {}).note || "").trim().slice(0, 2000);
    if (!note) return res.json({ success: false, message: "Write a note first." });
    try {
      const own = await db.query("SELECT 1 FROM students WHERE student_id = $1 AND organization_id = $2", [studentId, orgOf(req)]);
      if (!own.rows.length) return res.status(404).json({ success: false, message: "That student wasn't found." });
      await db.query(
        `CREATE TABLE IF NOT EXISTS finance_arrears_notes (
           note_id SERIAL PRIMARY KEY,
           organization_id INT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
           student_id INT NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
           note TEXT NOT NULL, created_by INT, created_by_name VARCHAR(160), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`
      ).catch(() => null);
      await db.query(
        "INSERT INTO finance_arrears_notes (organization_id, student_id, note, created_by, created_by_name) VALUES ($1, $2, $3, $4, $5)",
        [orgOf(req), studentId, note, req.session.user?.user_id || null, staffName(req)]
      );
      res.json({ success: true, message: "Note saved.", note: { note, by: staffName(req), at: require("../../utils/localDate").todayKeyFor(req) } });
    } catch (error) {
      console.error("[Families] note:", error.message);
      res.json({ success: false, message: "The note wasn't saved. Try again." });
    }
  });

  // Turn a parent's automatic payments off for them (the only way while the school requires them).
  router.post("/finance/students/:id/autopay/off", isAuthenticated, ...paygiraPage(PERMISSIONS.PAYGIRA_ORG_BILLS, PERMISSIONS.PAYGIRA_BILLS), async (req, res) => {
    try {
      const autopay = require("../../utils/paygira/autopay");
      const studentId = Number(req.params.id);
      const guardianId = Number(req.body && req.body.guardianId);
      if (!(studentId > 0) || !(guardianId > 0)) return res.status(400).json({ success: false, message: "Choose a parent." });
      const done = await autopay.staffTurnOff(db, orgOf(req), studentId, guardianId);
      if (!done) return res.status(404).json({ success: false, message: "That parent doesn't pay automatically." });
      try { c._internal.invalidateFinanceCache(orgOf(req)); } catch (_) {}
      try {
        await require("../../utils/activityLog").logOrganizationActivity({
          organizationId: orgOf(req), userId: req.session.userId || (req.session.user && req.session.user.user_id) || null, userName: staffName(req),
          userRole: req.session.userRole || null, actionType: "Turned off", moduleName: "PayGira", pagePath: "/account/settings/finance",
          recordType: "Automatic payments", recordId: String(guardianId), recordLabel: `Parent #${guardianId}`,
          description: `Turned off a parent's automatic payments (student #${studentId}).`,
        });
      } catch (_) { /* logging never blocks */ }
      return res.json({ success: true, message: "Automatic payments are off for this parent." });
    } catch (error) {
      console.error("[Finance] autopay off:", error.message);
      return res.status(500).json({ success: false, message: "That didn't work. Try again." });
    }
  });
};
