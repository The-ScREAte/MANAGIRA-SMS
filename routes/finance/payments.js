"use strict";

// Finance › Payments (feature finance_simple): this page's own actions, mounted under /account/settings by
// routes/financeRoute.js. Each route adds its own PayGira permission with `paygiraPage(...)`.
// The recording, deleting and un-signing themselves are the older handlers (controllers/financeController.js);
// these routes only answer in JSON for the side panels.
module.exports = ({ router, isAuthenticated, paygiraPage, PERMISSIONS }) => {
  const db = require("../../config/db");
  const page = require("../../utils/paygira/pages/payments");
  const fin = () => require("../../controllers/financeController");
  const orgOf = (req) => Number(req.session.organizationId);
  const seePayments = [PERMISSIONS.PAYGIRA_PAYMENTS, PERMISSIONS.PAYGIRA_DELETE_PAYMENTS, PERMISSIONS.PAYGIRA_RECORD_PAYMENTS];

  // The list and its numbers.
  router.get("/finance/payments.json", isAuthenticated, paygiraPage(...seePayments), async (req, res) => {
    try { res.json({ success: true, ...(await page.list(orgOf(req), req.query)) }); }
    catch (e) { console.error("[Finance] payments.json", e); res.status(500).json({ success: false, message: "Payments couldn't load." }); }
  });

  // Class collections: waiting for a sign-off, and already signed off.
  router.get("/finance/collections.json", isAuthenticated, paygiraPage(...seePayments), async (req, res) => {
    try {
      const f = fin()._internal;
      const [waiting, history] = await Promise.all([page.waitingList(orgOf(req)), f.loadCollectionSignoffHistory(orgOf(req), { pageSize: 30 })]);
      res.json({
        success: true,
        waiting,
        signed: history.rows.map((r) => ({
          id: r.signoff_id, bill: r.bill_title, date: r.occurrence_date, className: r.class_name, signer: r.signed_by_name || [r.signer_first_name, r.signer_last_name].filter(Boolean).join(" "),
          students: r.student_count, total: Number(r.total_collected || 0), at: r.signed_at, reopened: Number(r.reopened_count || 0),
        })),
      });
    } catch (e) { console.error("[Finance] collections.json", e); res.status(500).json({ success: false, message: "Class collections couldn't load." }); }
  });
  router.get("/finance/collections/detail.json", isAuthenticated, paygiraPage(...seePayments), async (req, res) => {
    const billId = parseInt(req.query.bill_id, 10);
    if (!billId) return res.status(400).json({ success: false, message: "Choose a bill." });
    try { res.json({ success: true, rows: await page.waitingDetail(orgOf(req), billId, req.query.date) }); }
    catch (e) { res.status(500).json({ success: false, message: "That couldn't load." }); }
  });
  router.post("/finance/signoffs/:id/unsign.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_DELETE_PAYMENTS), async (req, res) => {
    res.json(await page.run(fin().signoffUnsignPost, req));
  });

  // Record a payment: find a student, then their bills and parents.
  const recordKeys = [PERMISSIONS.PAYGIRA_RECORD_PAYMENTS];
  router.get("/finance/record/students.json", isAuthenticated, paygiraPage(...recordKeys), async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 60);
    try {
      const params = [orgOf(req)];
      let where = "s.organization_id = $1";
      if (q) { params.push("%" + q.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%"); where += ` AND LOWER(s.first_name || ' ' || s.last_name) LIKE $2`; }
      const r = await db.query(
        `SELECT s.student_id, s.first_name, s.last_name,
                COALESCE((SELECT SUM(a.amount + COALESCE(a.late_fee_applied,0) - COALESCE(a.amount_paid,0)) FROM finance_bill_assignments a
                           WHERE a.student_id = s.student_id AND a.organization_id = s.organization_id AND a.status NOT IN ('paid','cancelled')), 0)::float AS owed
           FROM students s WHERE ${where}
          ORDER BY COALESCE(s.graduated, false), s.first_name, s.last_name LIMIT 12`, params);
      res.json({ success: true, students: r.rows.map((s) => ({ id: s.student_id, name: `${s.first_name} ${s.last_name}`.trim(), owed: s.owed })) });
    } catch (e) { res.status(500).json({ success: false, message: "Search didn't work." }); }
  });
  router.get("/finance/record/student/:id.json", isAuthenticated, paygiraPage(...recordKeys), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const orgId = orgOf(req);
    try {
      const s = (await db.query("SELECT student_id, first_name, last_name FROM students WHERE student_id = $1 AND organization_id = $2", [id, orgId])).rows[0];
      if (!s) return res.status(404).json({ success: false, message: "Student not found." });
      const [bills, parents] = await Promise.all([
        db.query(
          `SELECT a.assignment_id, b.title, (a.amount + COALESCE(a.late_fee_applied,0) - COALESCE(a.amount_paid,0))::float AS owed
             FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id
            WHERE a.organization_id = $1 AND a.student_id = $2 AND a.status NOT IN ('paid','cancelled')
            ORDER BY b.due_date NULLS LAST, a.assignment_id LIMIT 100`, [orgId, id]),
        db.query(
          `SELECT gp.guardian_id, TRIM(CONCAT_WS(' ', gp.first_name, gp.last_name)) AS name FROM guardian_students gs
             JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
            WHERE gs.student_id = $2 ORDER BY gp.first_name, gp.last_name`, [orgId, id]).catch(() => ({ rows: [] })),
      ]);
      res.json({ success: true, student: { id, name: `${s.first_name} ${s.last_name}`.trim() }, bills: bills.rows, parents: parents.rows.map((p) => ({ id: p.guardian_id, name: p.name })) });
    } catch (e) { console.error("[Finance] record student", e); res.status(500).json({ success: false, message: "That student couldn't load." }); }
  });

  // The record itself: the older handler, then who paid and the date, which it doesn't take.
  router.post("/finance/record/payment.json", isAuthenticated, paygiraPage(...recordKeys), async (req, res) => {
    const orgId = orgOf(req);
    const assignmentId = parseInt(req.body.assignment_id, 10);
    const guardianId = parseInt(req.body.paid_by_guardian, 10) || 0;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.received_on || "")) ? String(req.body.received_on) : "";
    if (day && day > require("../../utils/localDate").todayKeyFor(req)) return res.status(400).json({ success: false, message: "The date can't be in the future." });
    const userId = (req.session.user && req.session.user.user_id) || req.session.userId || null;
    let before = 0;
    try { before = Number((await db.query("SELECT COALESCE(MAX(payment_id),0) AS m FROM finance_payments")).rows[0].m); } catch (_) {}
    const out = await page.run(fin().paymentRecordPost, req);
    if (!out.success) return res.status(400).json(out);
    try {
      if (assignmentId && (guardianId || day)) {
        const made = (await db.query(
          `SELECT payment_id, student_id FROM finance_payments WHERE organization_id = $1 AND assignment_id = $2 AND payment_id > $3
              AND received_by IS NOT DISTINCT FROM $4 ORDER BY payment_id DESC LIMIT 1`, [orgId, assignmentId, before, userId])).rows[0];
        if (made) {
          if (day) await db.query("UPDATE finance_payments SET received_at = $2::date + (now()::time) WHERE payment_id = $1", [made.payment_id, day]);
          if (guardianId) {
            const ok = await db.query("SELECT 1 FROM guardian_students WHERE guardian_id = $1 AND student_id = $2", [guardianId, made.student_id]);
            if (ok.rowCount && (await require("../../utils/paygira/payerShares").ready(db))) {
              await db.query("UPDATE finance_payments SET paid_by_guardian = $2 WHERE payment_id = $1", [made.payment_id, guardianId]);
            }
          }
        }
      }
    } catch (e) { console.error("[Finance] record extras", e.message); }
    res.json(out);
  });

  // Refunds (feature paygira_refunds, utils/paygira/refunds.js): the window asks what can be refunded, then
  // the person's own password confirms it. Who may: whoever may correct payments.
  const refunds = () => require("../../utils/paygira/refunds");
  const refundOn = async (req, res) => {
    if (await refunds().active(db, orgOf(req))) return true;
    res.status(404).json({ success: false, message: "Refunds aren't available yet." });
    return false;
  };
  router.get("/finance/payments/:id/refund-info.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_DELETE_PAYMENTS), async (req, res) => {
    try {
      if (!(await refundOn(req, res))) return;
      const info = await refunds().info(db, orgOf(req), Number(req.params.id) || 0);
      res.set("Cache-Control", "no-store").json({ success: true, ...info, reasons: refunds().REASONS });
    } catch (e) {
      if (e && e.name === "RefundError") return res.status(e.status || 400).json({ success: false, message: e.message });
      console.error("[Finance] refund info", e);
      res.status(500).json({ success: false, message: "That didn't load. Try again." });
    }
  });
  router.post("/finance/payments/:id/refund.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_DELETE_PAYMENTS), async (req, res) => {
    try {
      if (!(await refundOn(req, res))) return;
      const body = req.body || {};
      const who = await require("../../utils/confirmOwnPassword").confirmOwnPassword(req, body.password, { purpose: "refund a payment" });
      const out = await refunds().refund(db, {
        organizationId: orgOf(req),
        paymentId: Number(req.params.id) || 0,
        amount: body.amount,
        reason: body.reason,
        notify: body.notify !== false && String(body.notify) !== "false" && String(body.notify) !== "0",
        by: { userId: who.userId, name: who.name, role: who.role, ip: req.ip },
      });
      try { fin()._internal.invalidateFinanceCache(orgOf(req)); } catch (_) { /* cache only */ }
      res.json({ success: out.ok, status: out.status, message: out.message, refundId: out.refund && out.refund.refund_id });
    } catch (e) {
      if (e && (e.name === "RefundError" || e.status)) return res.status(e.status || 400).json({ success: false, message: e.message });
      console.error("[Finance] refund", e);
      res.status(500).json({ success: false, message: "The refund didn't go through. Check the payment before trying again." });
    }
  });

  router.post("/finance/payments/:id/delete.json", isAuthenticated, paygiraPage(PERMISSIONS.PAYGIRA_DELETE_PAYMENTS), async (req, res) => {
    const out = await page.run(fin().paymentDeletePost, req);
    res.status(out.success ? 200 : 400).json(out);
  });
};
