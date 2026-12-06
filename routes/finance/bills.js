"use strict";

// Finance › Bills (feature finance_simple): this page's own actions, mounted under /account/settings by
// routes/financeRoute.js. The old handlers (controllers/financeController.js, familyBillingController.js)
// answer with a flash message and a redirect; `run` calls one of them with the body this page builds and
// turns what it did into JSON, so the rules stay in one place. Every route answers
// { success, message, ... } and never a page.
const db = require("../../config/db");
const billOptions = require("../../utils/paygira/billOptions");
const installmentPlans = require("../../utils/paygira/installmentPlans");

module.exports = ({ router, isAuthenticated, paygiraPage, PERMISSIONS }) => {
  const fin = () => require("../../controllers/financeController");
  const family = () => require("../../controllers/familyBillingController");
  const agreements = require("../../utils/paygira/agreements");
  const BILLS = PERMISSIONS.PAYGIRA_BILLS;
  const REMOVE = PERMISSIONS.PAYGIRA_DELETE_BILLS;

  // Call an old handler as this request with another body; resolves what it flashed and where it redirected.
  function run(req, handler, { body = {}, params = {} } = {}) {
    return new Promise((resolve) => {
      const out = { success: true, message: "", redirect: "" };
      const fake = Object.create(req);
      fake.body = body;
      fake.params = params;
      fake.flash = (type, text) => {
        if (text === undefined) return [];
        if (/error/i.test(String(type))) { out.success = false; out.message = out.message || String(text); } else if (out.success) out.message = String(text);
        return undefined;
      };
      let done = false;
      const finish = (url) => { if (done) return; done = true; out.redirect = String(url || ""); resolve(out); };
      const res = { redirect: (a, b) => finish(typeof a === "number" ? b : a), locals: {}, status() { return this; }, json() { finish(""); }, set() { return this; } };
      Promise.resolve(handler(fake, res)).then(() => setTimeout(() => finish(""), 2000), (error) => {
        console.error("[Finance bills]", error && error.message);
        out.success = false; out.message = out.message || "That didn't work. Try again.";
        finish("");
      });
      setTimeout(() => finish(""), 60000);
    });
  }
  const tidy = (text) => String(text || "").replace(/^Could not (create|update|save) bill:\s*/i, "")
    .replace(/No enrolled students were found for the selected audience in that school year and term\./, "No enrolled students were found for that choice in the bill's term. Enroll students in that term first, or save it as a draft.");
  const send = (res, out, extra = {}) => res.status(out.success ? 200 : 400).set("Cache-Control", "no-store").json({ success: out.success, message: out.message, ...extra });
  const list = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
  const orgOf = (req) => Number(req.session.organizationId);

  // The term a bill belongs to: the one the person chose, else the term the due date falls in. A date
  // outside every term can't be billed (the old form refused it too), so say so in plain words.
  async function termFor(req, body, dueDate) {
    const org = orgOf(req);
    if (body.term_id) {
      const t = (await db.query("SELECT term_id, school_year_id, start_date::text s, end_date::text e FROM terms WHERE term_id = $1 AND organization_id = $2", [Number(body.term_id), org])).rows[0];
      if (t) return { term_id: t.term_id, school_year_id: t.school_year_id, start: t.s, end: t.e };
    }
    const day = String(dueDate || "").slice(0, 10);
    const terms = (await db.query("SELECT term_id, school_year_id, term_name, start_date::text s, end_date::text e, current FROM terms WHERE organization_id = $1 ORDER BY start_date DESC NULLS LAST", [org])).rows;
    const hit = day && terms.find((t) => t.s && t.e && t.s <= day && day <= t.e);
    if (hit) return { term_id: hit.term_id, school_year_id: hit.school_year_id, start: hit.s, end: hit.e };
    const cur = terms.find((t) => t.current) || terms[0];
    const err = new Error(cur ? `${day || "That date"} isn't inside a school term. Choose a due date in ${cur.term_name || "the current term"} (${cur.s} to ${cur.e}) or another term.` : "Set up a school term first (Management › School years & terms).");
    err.friendly = true;
    throw err;
  }

  // The body the old create/edit handlers read, from this page's fields.
  async function billBody(req, b, extra = {}) {
    const term = await termFor(req, b, b.due_date);
    const body = {
      title: String(b.title || "").trim(), description: b.description || "", amount: b.amount, due_date: b.due_date,
      bill_type: b.bill_type || "one_time", recurrence: b.recurrence || "", recurrence_end_date: b.recurrence_end_date || "",
      exclude_non_school_days: b.exclude_non_school_days ? "on" : undefined,
      late_fee_amount: b.late_fee_amount || 0, late_fee_after_days: b.late_fee_after_days || 7,
      applies_to: ["school", "classes", "students"].includes(b.applies_to) ? b.applies_to : "school",
      target_class_ids: list(b.target_class_ids), target_student_ids: list(b.target_student_ids),
      school_year_id: term.school_year_id, term_id: term.term_id,
      accepts_card: b.accepts_card ? "on" : undefined, accepts_cash: b.accepts_cash ? "on" : undefined, accepts_transfer: b.accepts_transfer ? "on" : undefined,
      notify_email: b.notify_email ? "on" : undefined, notify_sms: b.notify_sms ? "on" : undefined,
      assignee_ids: list(b.assignee_ids), payment_destination: b.payment_destination || "",
      status: b.status || "active", ...extra,
    };
    // More ways to make a bill (feature finance_bill_options): passed on only when the page sent them; the
    // handlers check them again. An absent field leaves a saved bill as it is.
    ["bill_kind", "items", "student_amounts", "late_fee_kind", "plan_fee"].forEach((key) => { if (b[key] !== undefined && !(key in body)) body[key] = b[key]; });
    return body;
  }

  // Installment parts made before a later one was refused are taken back (nothing is paid on them).
  // Never a part that has a payment (none can, as families aren't told until every part exists).
  const removeMade = (req, ids) => db.query(
    `DELETE FROM finance_bills WHERE organization_id = $1 AND bill_id = ANY($2::int[])
        AND NOT EXISTS (SELECT 1 FROM finance_payments p WHERE p.bill_id = finance_bills.bill_id)`,
    [orgOf(req), ids]
  ).catch(() => null);
  // The bill this person just made (by title and id, and made by them: someone else's bill of the same name is never picked).
  const newestBill = async (req, title, after) => {
    const me = Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null;
    const r = await db.query(
      `SELECT bill_id FROM finance_bills WHERE organization_id = $1 AND title = $2 AND bill_id > $3
          AND ($4::int IS NULL OR created_by IS NULL OR created_by = $4) ORDER BY bill_id DESC LIMIT 1`,
      [orgOf(req), title, after, me]
    );
    return r.rows[0] ? r.rows[0].bill_id : null;
  };
  const maxBill = async (req) => Number((await db.query("SELECT COALESCE(MAX(bill_id), 0) AS m FROM finance_bills WHERE organization_id = $1", [orgOf(req)])).rows[0].m);

  // Create: one bill, a repeating bill, or an installment plan (one bill per part, each with its own
  // date; the parts are made one after another and all taken back if one is refused).
  router.post("/finance/bills-api/create", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const b = req.body || {};
    const made = [];
    try {
      if (b.how === "installments") {
        const parts = list(b.parts).map((p) => ({ amount: Number(p.amount), due_date: String(p.due_date || "") }));
        if (parts.length < 2 || parts.length > 24) return res.status(400).json({ success: false, message: "Choose 2 to 24 installments." });
        if (parts.some((p) => !(p.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(p.due_date))) return res.status(400).json({ success: false, message: "Every installment needs an amount and a due date." });
        const title = String(b.title || "").trim();
        if (!title) return res.status(400).json({ success: false, message: "Bill title is required." });
        for (const p of parts) await termFor(req, b, p.due_date); // every date must fall in a term before anything is made
        // A plan fee (feature finance_bill_options): a flat amount or a percent of the total, shared out over the parts
        // in proportion to each, so the parts add up to the total plus the fee to the cent.
        let feeParts = parts.map(() => 0);
        if (await billOptions.active(db, orgOf(req)) && b.plan_fee_kind && b.plan_fee_kind !== "none") {
          const fee = billOptions.cleanPlanFee({ kind: b.plan_fee_kind, value: b.plan_fee_value });
          const feeTotal = billOptions.planFeeOn(fee, parts.reduce((t, p) => t + Math.round(p.amount * 100), 0) / 100);
          if (feeTotal > 0) feeParts = billOptions.shareCents(feeTotal, parts.map((p) => p.amount));
        }
        let last = { success: true, message: "" };
        // Families hear about the plan once, after every part exists (none of the parts tells them).
        const tellFamilies = Boolean(b.notify_email);
        for (let i = 0; i < parts.length; i += 1) {
          const name = `${title} · payment ${i + 1} of ${parts.length}`;
          const before = await maxBill(req);
          const body = await billBody(req, { ...b, notify_email: false, notify_sms: false, term_id: b.term_id, title: name, amount: parts[i].amount, due_date: parts[i].due_date, bill_type: "installment", recurrence: "", recurrence_end_date: "", items: undefined, student_amounts: undefined, plan_fee: feeParts[i] }, { no_bell: "1" });
          last = await run(req, fin().billCreatePost, { body });
          const id = last.success ? await newestBill(req, name, before) : null;
          if (!id) {
            if (made.length) await removeMade(req, made);
            return res.status(400).json({ success: false, message: tidy(last.message || "That didn't save.") + (made.length ? " Nothing was sent." : "") });
          }
          made.push(id);
        }
        if (tellFamilies) await run(req, fin().sendReminderPost, { params: { id: String(made[0]) }, body: {} }).catch(() => null);
        // One bell notice per parent for the whole plan.
        if (b.status !== "draft") {
          const kids = await db.query("SELECT DISTINCT student_id FROM finance_bill_assignments WHERE organization_id = $1 AND bill_id = ANY($2::int[])", [orgOf(req), made]).catch(() => ({ rows: [] }));
          await fin()._internal.announceNewBill(orgOf(req), kids.rows.map((r) => r.student_id), title, { parts: parts.length }).catch(() => null);
        }
        return res.json({ success: true, message: `${parts.length} installments sent to families.`, ids: made });
      }
      const body = await billBody(req, b, b.how === "repeats" ? { bill_type: "recurring" } : { bill_type: "one_time", recurrence: "", recurrence_end_date: "" });
      const before = await maxBill(req);
      const out = await run(req, fin().billCreatePost, { body });
      if (!out.success) out.message = tidy(out.message);
      const id = out.success ? await newestBill(req, body.title, before) : null;
      return send(res, out, { id });
    } catch (error) {
      if (made.length) await removeMade(req, made);
      if (error.friendly || error instanceof billOptions.BillOptionError) return res.status(400).json({ success: false, message: error.message });
      console.error("[Finance bills] create:", error.message);
      return res.status(500).json({ success: false, message: "That didn't save. Try again." });
    }
  });

  // New bill: what each student would owe after sibling and staff discounts (feature finance_discounts).
  // Only the students who get a discount are listed; nothing is saved.
  router.post("/finance/bills-api/discount-preview", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const none = { success: true, items: [], count: 0 };
    try {
      const discounts = require("../../utils/paygira/discounts");
      const org = orgOf(req);
      const b = req.body || {};
      const amount = Number(b.amount);
      if (!discounts.isOn(org) || !Number.isFinite(amount) || !(amount > 0) || amount > 100000000) return res.json(none);
      const term = await termFor(req, b, b.due_date).catch(() => null);
      if (!term) return res.json(none);
      const f = fin()._internal;
      const audience = ["school", "classes", "students"].includes(b.applies_to) ? b.applies_to : "school";
      const targets = await f.loadBillAudienceTargets(db, org, null, audience, list(b.target_class_ids), list(b.target_student_ids));
      const ids = await f.loadEligibleBillStudents(db, org, term.school_year_id, term.term_id, audience, targets.targetClassIds, targets.targetStudentIds);
      const type = b.how === "repeats" ? "recurring" : b.how === "installments" ? "installment" : "one_time";
      // Another amount for some students (feature finance_bill_options): each group is priced on its own amount.
      const overrides = (type !== "installment" && await billOptions.active(db, org)) ? billOptions.cleanStudentAmounts(b.student_amounts, { allowed: new Set(ids.map(Number)) }) : {};
      const groups = new Map();
      ids.forEach((id) => { const a = overrides[id] != null ? overrides[id] : amount; if (!groups.has(a)) groups.set(a, []); groups.get(a).push(id); });
      const plan = new Map();
      for (const [groupAmount, members] of groups) (await discounts.plan(db, org, members, groupAmount, type)).forEach((value, key) => plan.set(key, value));
      if (!plan.size) return res.set("Cache-Control", "no-store").json({ ...none, students: ids.length });
      const names = await db.query("SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[]) ORDER BY last_name, first_name", [org, [...plan.keys()]]);
      const items = names.rows.slice(0, 200).map((r) => { const p = plan.get(Number(r.student_id)); return { name: [r.first_name, r.last_name].filter(Boolean).join(" "), was: p.original, now: p.amount, label: p.label }; });
      return res.set("Cache-Control", "no-store").json({ success: true, items, count: plan.size, students: ids.length });
    } catch (error) {
      console.error("[Finance bills] discount preview:", error.message);
      return res.json(none);
    }
  });

  router.post("/finance/bills-api/:id/edit", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const b = req.body || {};
    // An edit keeps the bill's own year and term unless it names another.
    const own = (await db.query("SELECT school_year_id, term_id FROM finance_bills WHERE bill_id = $1 AND organization_id = $2", [Number(req.params.id), orgOf(req)])).rows[0];
    let body;
    try { body = await billBody(req, own && !b.term_id ? { ...b, term_id: own.term_id } : b, { bill_type: b.bill_type || "one_time", status: b.status || "active" }); } catch (error) {
      if (error.friendly) return res.status(400).json({ success: false, message: error.message });
      throw error;
    }
    const out = await run(req, fin().billEditPost, { body, params: { id: String(Number(req.params.id)) } });
    out.message = tidy(out.message);
    return send(res, { ...out, message: out.message || (out.success ? "Bill saved." : "That didn't save.") });
  });

  router.post("/finance/bills-api/:id/cancel", isAuthenticated, paygiraPage(REMOVE), async (req, res) => {
    const out = await run(req, fin().billCancelPost, { params: { id: String(Number(req.params.id)) } });
    return send(res, out);
  });

  // Delete only a bill nothing is paid on.
  router.post("/finance/bills-api/:id/delete", isAuthenticated, paygiraPage(REMOVE), async (req, res) => {
    const id = Number(req.params.id);
    const paid = Number((await db.query("SELECT COALESCE(SUM(amount_paid), 0) AS p FROM finance_bill_assignments WHERE bill_id = $1 AND organization_id = $2", [id, orgOf(req)])).rows[0].p);
    if (paid > 0) return res.status(400).json({ success: false, message: "Money was paid on this bill, so it stays. Cancel it instead." });
    const out = await run(req, fin().billDeletePost, { params: { id: String(id) } });
    return send(res, out);
  });

  router.post("/finance/bills-api/:id/remind", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const out = await run(req, fin().sendReminderPost, { params: { id: String(Number(req.params.id)) } });
    return send(res, out);
  });

  // A bill's side panel: the bill (to edit it) and who owes or paid.
  router.get("/finance/bills-api/:id/detail.json", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const id = Number(req.params.id);
    const org = orgOf(req);
    try {
      const f = fin()._internal;
      const bill = (await db.query("SELECT *, to_char(due_date, 'YYYY-MM-DD') AS due_text, to_char(recurrence_end_date, 'YYYY-MM-DD') AS end_text FROM finance_bills WHERE bill_id = $1 AND organization_id = $2", [id, org])).rows[0];
      if (!bill) return res.status(404).json({ success: false, message: "That bill wasn't found." });
      const collectors = (await db.query("SELECT user_id FROM finance_bill_collectors WHERE bill_id = $1 AND organization_id = $2", [id, org]).catch(() => ({ rows: [] }))).rows.map((r) => r.user_id);
      const { rows } = await db.query(
        `SELECT a.assignment_id, a.student_id, a.amount, a.amount_paid, a.late_fee_applied, a.status, s.first_name, s.last_name, c.class_name,
                b.bill_type, b.recurrence, b.due_date, b.recurrence_end_date, b.term_id, b.exclude_non_school_days, tm.end_date AS term_end_date
           FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id JOIN students s ON s.student_id = a.student_id
           LEFT JOIN classes c ON c.class_id = s.class_id LEFT JOIN terms tm ON tm.term_id = b.term_id
          WHERE a.bill_id = $1 AND a.organization_id = $2 ORDER BY s.last_name, s.first_name LIMIT 3000`,
        [id, org]
      );
      const ctx = f.createBillScheduleContextLoader(db, org);
      const people = await Promise.all(rows.map((r) => f.enrichScheduledAssignment(r, ctx)));
      let autopay = new Set();
      try { autopay = await require("../../utils/paygira/autopay").studentsOn(db, org); } catch (_) { /* optional */ }
      const planOn = bill.bill_type === "one_time" && bill.status === "active" && await installmentPlans.active(db, org).catch(() => false);
      const items = people.map((r) => {
        const billed = Number(r.scheduled_billed_total || r.amount || 0) + (r.status === "cancelled" ? 0 : Number(r.late_fee_applied || 0)); // a late fee the daily job added is billed too
        const paid = Number(r.amount_paid || 0);
        const owed = r.status === "cancelled" ? 0 : Number(r.scheduled_outstanding_total || 0);
        return { s: r.student_id, a: r.assignment_id, name: [r.first_name, r.last_name].filter(Boolean).join(" "), cls: r.class_name || "", billed, paid, owed, st: r.status, auto: autopay.has(Number(r.student_id)), plan: Boolean(planOn && paid <= 0 && owed > 0 && r.status !== "cancelled" && r.status !== "paid") };
      });
      const billItems = (await billOptions.itemsFor(db, org, [id])).get(id) || [];
      const sum = (k) => Math.round(items.reduce((t, x) => t + x[k], 0) * 100) / 100;
      return res.set("Cache-Control", "no-store").json({
        success: true,
        bill: {
          id, title: bill.title, description: bill.description || "", amount: Number(bill.amount), bill_type: bill.bill_type, recurrence: bill.recurrence || "",
          due_date: bill.due_text || "", recurrence_end_date: bill.end_text || "",
          exclude_non_school_days: !!bill.exclude_non_school_days, late_fee_amount: Number(bill.late_fee_amount || 0), late_fee_after_days: bill.late_fee_after_days || 7,
          applies_to: bill.applies_to || "school", target_class_ids: bill.target_class_ids || [], target_student_ids: bill.target_student_ids || [],
          accepts_card: !!bill.accepts_card, accepts_cash: !!bill.accepts_cash, accepts_transfer: !!bill.accepts_transfer, notify_email: !!bill.notify_email, notify_sms: !!bill.notify_sms,
          payment_destination: bill.payment_destination || "", status: bill.status, assignee_ids: collectors.length ? collectors : (bill.assignee_id ? [bill.assignee_id] : []),
          school_year_id: bill.school_year_id, term_id: bill.term_id,
          kind: bill.kind || "", late_fee_kind: bill.late_fee_kind || "", plan_fee: Number(bill.plan_fee || 0), items: billItems,
          student_amounts: bill.student_amounts && typeof bill.student_amounts === "object" ? bill.student_amounts : {},
          late_fee_text: billOptions.lateFeeText(bill), made_by_plan: Boolean(bill.plan_request_id),
        },
        totals: { billed: sum("billed"), paid: sum("paid"), owed: sum("owed") },
        owing: items.filter((x) => x.owed > 0).sort((a, b) => b.owed - a.owed),
        paid: items.filter((x) => x.owed <= 0 && x.paid > 0),
        truncated: rows.length >= 3000,
      });
    } catch (error) {
      console.error("[Finance bills] detail:", error.message);
      return res.status(500).json({ success: false, message: "That bill couldn't load." });
    }
  });

  // Installments after a bill exists (feature paygira_installment_requests, utils/paygira/installmentPlans.js).
  const planFail = (res, error, label) => {
    if (error && error.name === "PlanError") return res.status(error.status || 400).json({ success: false, message: error.message });
    console.error(`[Finance bills] installments ${label}:`, error && error.message);
    return res.status(500).json({ success: false, message: "That didn’t work. Try again." });
  };
  const planActor = (req) => ({ userId: Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null });
  const planOn = async (req, res) => {
    if (await installmentPlans.active(db, orgOf(req))) return true;
    res.status(404).json({ success: false, message: "Installments aren’t available." });
    return false;
  };
  const termsOf = (b, req) => installmentPlans.cleanTerms({ parts: b.parts, spacing: b.spacing, firstDue: b.first_due, feeKind: b.fee_kind, feeValue: b.fee_value }, { organizationId: orgOf(req) });
  // The requests waiting for the school (and offers waiting for a family), newest first.
  router.get("/finance/bills-api/installments.json", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    try {
      if (!(await planOn(req, res))) return;
      const [requests, settings] = await Promise.all([installmentPlans.listForSchool(db, orgOf(req)), installmentPlans.settingsFor(orgOf(req))]);
      return res.set("Cache-Control", "no-store").json({ success: true, requests, settings });
    } catch (error) { return planFail(res, error, "list"); }
  });
  // What a plan would be, from what is owed now (nothing is saved).
  router.post("/finance/bills-api/installments/preview", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    try {
      if (!(await planOn(req, res))) return;
      const b = req.body || {};
      let ids = list(b.assignment_ids);
      let ignore = 0;
      if (b.request_id) {
        const row = (await db.query("SELECT assignment_ids FROM finance_installment_requests WHERE organization_id = $1 AND request_id = $2", [orgOf(req), Number(b.request_id)])).rows[0];
        if (!row) return res.status(404).json({ success: false, message: "That request wasn’t found." });
        ids = row.assignment_ids; ignore = Number(b.request_id);
      }
      const q = await installmentPlans.quote(db, orgOf(req), { assignmentIds: ids, terms: termsOf(b, req), ignoreRequestId: ignore });
      const names = new Map(q.usable.map((c) => [Number(c.student_id), [c.first_name, c.last_name].filter(Boolean).join(" ")]));
      return res.set("Cache-Control", "no-store").json({
        success: true,
        plan: { ...q.plan, students: q.plan.students.map((s) => ({ ...s, name: names.get(s.studentId) || "" })) },
        skipped: q.skipped.map((c) => ({ title: c.title, student: [c.first_name, c.last_name].filter(Boolean).join(" "), reason: c.reason })),
        offer: q.plan.fee > 0,
      });
    } catch (error) { return planFail(res, error, "preview"); }
  });
  router.post("/finance/bills-api/installments/start", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    try {
      if (!(await planOn(req, res))) return;
      const b = req.body || {};
      const made = await installmentPlans.start(db, orgOf(req), planActor(req), { firstDue: String(b.first_due || ""), parts: b.parts, spacing: b.spacing, feeKind: b.fee_kind, feeValue: b.fee_value, assignmentIds: list(b.assignment_ids), note: b.note });
      await logPlan(req, made, "Started");
      return res.json({ success: true, status: made.status, message: made.status === "offered" ? "Plan sent. The family sees the plan fee and accepts it before anything changes." : "Installment plan made. The family was told." });
    } catch (error) { return planFail(res, error, "start"); }
  });
  router.post("/finance/bills-api/installments/:id/approve", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    try {
      if (!(await planOn(req, res))) return;
      const b = req.body || {};
      const made = await installmentPlans.approve(db, orgOf(req), Number(req.params.id), planActor(req), { parts: b.parts, spacing: b.spacing, firstDue: b.first_due, feeKind: b.fee_kind, feeValue: b.fee_value, note: b.note });
      await logPlan(req, made, "Approved");
      const skipped = (made.skipped || []).length ? ` ${made.skipped.length} bill${made.skipped.length === 1 ? " was" : "s were"} left out because ${made.skipped.length === 1 ? "it" : "they"} can’t move any more.` : "";
      return res.json({ success: true, status: made.status, message: (made.status === "offered" ? "Plan sent. The family sees the plan fee and accepts it before anything changes." : "Installment plan made. The family was told.") + skipped });
    } catch (error) { return planFail(res, error, "approve"); }
  });
  router.post("/finance/bills-api/installments/:id/decline", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    try {
      if (!(await planOn(req, res))) return;
      const row = await installmentPlans.decline(db, orgOf(req), Number(req.params.id), planActor(req), (req.body || {}).note);
      await logPlan(req, { request: row }, "Declined");
      return res.json({ success: true, message: "Declined. The family was told." });
    } catch (error) { return planFail(res, error, "decline"); }
  });
  async function logPlan(req, made, action) {
    try {
      const request = made.request || {};
      await fin()._internal.logPaygira(req, {
        actionType: action, recordType: "Installment plan", recordId: request.request_id, recordLabel: `Installment request #${request.request_id}`,
        description: `${action} an installment plan request: ${request.parts} payments, ${request.student_ids ? request.student_ids.length : 0} student(s), $${Number(request.owed_total || 0).toFixed(2)} owed${Number(request.fee_total) > 0 ? `, plan fee $${Number(request.fee_total).toFixed(2)}` : ""}.`,
        changedFields: [{ field: "Status", value: request.status || "" }],
      });
    } catch (_) { /* the log is not the answer */ }
  }

  // Saved bills (the old Template Library): save one, delete one.
  router.post("/finance/bills-api/templates", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const b = req.body || {};
    if (!String(b.name || "").trim()) return res.status(400).json({ success: false, message: "Give the saved bill a name." });
    if (!(Number(b.amount) > 0)) return res.status(400).json({ success: false, message: "Enter an amount above zero." });
    const out = await run(req, fin().templateCreatePost, { body: { name: String(b.name).trim(), description: b.description, amount: b.amount, bill_type: b.bill_type, recurrence: b.recurrence, late_fee_amount: b.late_fee_amount, late_fee_after_days: b.late_fee_after_days } });
    const row = out.success ? (await db.query("SELECT template_id FROM finance_fee_templates WHERE organization_id = $1 AND name = $2 ORDER BY template_id DESC LIMIT 1", [orgOf(req), String(b.name).trim()])).rows[0] : null;
    return send(res, out, { id: row && row.template_id });
  });
  router.post("/finance/bills-api/templates/:id/delete", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    const out = await run(req, fin().templateDeletePost, { params: { id: String(Number(req.params.id)) } });
    return send(res, out);
  });

  // Yearly agreements: the same handlers as before, answering JSON.
  const redirectedId = (out) => { const m = /[?&]agreement=(\d+)/.exec(out.redirect || ""); return m ? Number(m[1]) : null; };
  const agreementsOn = async (req) => agreements.isOn(orgOf(req)) && (await agreements.ready(db));
  router.post("/finance/bills-api/agreements", isAuthenticated, paygiraPage(BILLS), async (req, res) => {
    if (!(await agreementsOn(req))) return res.status(404).json({ success: false, message: "Yearly agreements aren't available." });
    const out = await run(req, family().agreementSavePost, { body: req.body || {}, params: { id: req.body && req.body.id ? String(Number(req.body.id)) : undefined } });
    return send(res, out, { id: redirectedId(out) });
  });
  ["send", "remind", "close", "delete"].forEach((action) => {
    const handler = { send: "agreementSendPost", remind: "agreementRemindPost", close: "agreementClosePost", delete: "agreementDeletePost" }[action];
    router.post(`/finance/bills-api/agreements/:id/${action}`, isAuthenticated, paygiraPage(BILLS), async (req, res) => {
      if (!(await agreementsOn(req))) return res.status(404).json({ success: false, message: "Yearly agreements aren't available." });
      const out = await run(req, family()[handler], { params: { id: String(Number(req.params.id)) } });
      return send(res, out);
    });
  });
};
