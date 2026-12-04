"use strict";

// Refunds and payments taken back (feature paygira_refunds). One engine for every way money goes back
// to a family:
//   refund     a member of staff refunds a payment, all or part (Finance › Payments, a student's panel)
//   dashboard  a refund made in Stripe's own dashboard, seen through Stripe's webhook
//   returned   a bank debit the bank sends back after it was counted as paid
//   dispute    a dispute opened on a payment (and, if the school wins, the payment counts again)
//
// Each reversal is one row in finance_refunds that says what happened, plus a NEGATIVE row in
// finance_payments (is_refund = TRUE, the same bill, student and day) so every total that adds payments
// (the ledger, the overview, class collections, receipts, Report Builder) stays right to the cent.
// The bill's paid / owing, its status and the student's credit are worked out the way Delete does
// (settleAssignment): an overpayment that became credit comes back out of the credit.
//
// Never twice: a staff refund is claimed as a 'pending' row (counted against what can still be refunded)
// before Stripe is asked, and Stripe's request carries an idempotency key made from that row; an answer
// that was lost is looked up in Stripe by the row's id (reconcilePending) and never sent again. Each
// reversal Stripe tells us about has an external_key ('refund:<re_…>', 'return:<pi>:<payment>',
// 'dispute:<dp_…>:<payment>') with a unique index, so a webhook that arrives twice, or a refund seen by
// both the staff screen and the webhook, is applied once.
//
// Stripe: a refund goes back to the original card or bank account. The platform's destination charges
// reverse the transfer to the school and the application fee in proportion (`reverse_transfer`,
// `refund_application_fee`, as automatic payments already do). When the parent paid the service fee, a
// proportional part of it goes back with the refund (fee_amount).

const { schemaHas } = require("../schemaHas");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cents = (n) => Math.round(Number(n || 0) * 100);
const fin = () => require("../../controllers/financeController")._internal;
const autopay = () => require("./autopay");

class RefundError extends Error {
  constructor(message, status = 400) { super(message); this.name = "RefundError"; this.status = status; }
}

function isOn(organizationId) {
  try { return require("../shards/features").isOn("paygira_refunds", { organizationId }); } catch (_) { return false; }
}
async function ready(db) {
  return schemaHas(db, { tables: ["finance_refunds"] }).catch(() => false);
}
// On for this school and the table is there.
async function active(db, organizationId) {
  return isOn(organizationId) && (await ready(db));
}

// A payment Stripe took (its reference is the payment intent), as opposed to one a member of staff recorded.
const isStripePayment = (payment) => /^pi_/.test(String(payment && payment.reference || ""));
// How a refund of this payment is made: 'stripe' (through Stripe), 'credit' (back to the student's credit),
// 'paystack' (the school refunds in Paystack, then records it) or 'office' (cash, a check, a transfer).
function howOf(payment) {
  if (isStripePayment(payment)) return "stripe";
  const method = String((payment && payment.method) || "").toLowerCase();
  if (method === "credit") return "credit";
  return method === "paystack" ? "paystack" : "office";
}

const KIND_WORDS = {
  refund: "Refund",
  dashboard: "Refund made in Stripe",
  returned: "Returned by the bank",
  dispute: "Disputed",
};
const kindWord = (kind) => KIND_WORDS[kind] || "Refund";

// Reasons offered in the refund window (a plain word, never a code); anything else the person types.
const REASONS = ["Paid twice", "Charged the wrong amount", "Family asked for it", "Child left the school", "Bill was a mistake", "Other"];

function money(amount, currency = "USD") {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount) || 0); }
  catch (_) { return `${currency} ${(Number(amount) || 0).toFixed(2)}`; }
}

// ---------- reading ----------

// What each payment has had taken back so far (rows still waiting on Stripe count: they hold the money).
async function refundedMap(db, organizationId, paymentIds) {
  const ids = [...new Set((paymentIds || []).map(Number).filter(Boolean))];
  const map = new Map(ids.map((id) => [id, { amount: 0, fee: 0, pending: 0 }]));
  if (!ids.length || !(await ready(db))) return map;
  const { rows } = await db.query(
    `SELECT payment_id, COALESCE(SUM(amount), 0)::float AS amount, COALESCE(SUM(fee_amount), 0)::float AS fee,
            COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0)::float AS pending
       FROM finance_refunds
      WHERE organization_id = $1 AND payment_id = ANY($2::int[]) AND status IN ('pending', 'succeeded')
      GROUP BY payment_id`,
    [organizationId, ids]
  );
  for (const r of rows) map.set(Number(r.payment_id), { amount: round2(r.amount), fee: round2(r.fee), pending: round2(r.pending) });
  return map;
}

// For a page of payments: { refunded, refundable, how } per payment id. `how`: 'stripe' (goes back
// through Stripe), 'credit' (goes back to the student's credit) or 'office' (a reversal recorded here;
// the school gives the money back itself).
async function describe(db, organizationId, payments) {
  const rows = (payments || []).filter((p) => p && !p.is_refund && Number(p.amount) > 0);
  const refunded = await refundedMap(db, organizationId, rows.map((p) => p.payment_id));
  const out = new Map();
  for (const p of rows) {
    const done = refunded.get(Number(p.payment_id)) || { amount: 0, fee: 0, pending: 0 };
    const left = Math.max(round2(Number(p.amount) - done.amount), 0);
    out.set(Number(p.payment_id), {
      refunded: done.amount,
      pending: done.pending,
      refundable: left,
      how: howOf(p),
    });
  }
  return out;
}

// What the school chose about telling families (PayGira › Settings › Options): on unless turned off.
async function notifyDefault(organizationId) {
  try { return String((await fin().loadPspSettings(organizationId)).refund_notify || "on") !== "off"; } catch (_) { return true; }
}

// The window's facts for one payment.
async function info(db, organizationId, paymentId) {
  const { rows } = await db.query(
    `SELECT p.payment_id, p.amount, p.method, p.reference, p.received_at, p.is_refund, p.platform_fee_amount, p.platform_fee_bearer, p.paid_by_guardian,
            b.title AS bill_title, s.first_name, s.last_name
       FROM finance_payments p
       LEFT JOIN finance_bills b ON b.bill_id = p.bill_id
       LEFT JOIN students s ON s.student_id = p.student_id
      WHERE p.payment_id = $1 AND p.organization_id = $2`,
    [paymentId, organizationId]
  );
  const p = rows[0];
  if (!p) throw new RefundError("That payment wasn't found.", 404);
  if (p.is_refund || Number(p.amount) <= 0) throw new RefundError("A refund can't be refunded again.");
  const d = (await describe(db, organizationId, [p])).get(Number(p.payment_id));
  const sig = await signedOff(db, organizationId, p.payment_id);
  const bank = d.refundable <= 0.004
    ? (await db.query("SELECT kind FROM finance_refunds WHERE payment_id = $1 AND status = 'succeeded' AND kind IN ('returned', 'dispute') LIMIT 1", [p.payment_id])).rows[0]
    : null;
  return {
    takenBackBy: bank ? bank.kind : "",
    paymentId: p.payment_id,
    student: [p.first_name, p.last_name].filter(Boolean).join(" "),
    bill: p.bill_title || "Bill",
    amount: Number(p.amount),
    method: p.method,
    receivedAt: p.received_at,
    refunded: d.refunded,
    refundable: d.refundable,
    how: d.how,
    returnsFee: d.how === "stripe" && String(p.platform_fee_bearer || "parent") === "parent" && Number(p.platform_fee_amount) > 0,
    signedOff: sig,
    notify: await notifyDefault(organizationId),
  };
}

// A payment collected in class and already signed off can't be refunded until the sign-off is reopened.
async function signedOff(db, organizationId, paymentId) {
  const { rows } = await db.query(
    `SELECT 1 FROM finance_payments p
       JOIN finance_collection_signoffs h ON h.organization_id = p.organization_id AND h.bill_id = p.bill_id
        AND (h.scope_key = 'bill' OR (p.occurrence_date IS NOT NULL AND h.scope_key = p.occurrence_date::text))
      WHERE p.payment_id = $1 AND p.organization_id = $2 LIMIT 1`,
    [paymentId, organizationId]
  ).catch(() => ({ rows: [] }));
  return rows.length > 0;
}

// ---------- the bill, the ledger and the credit ----------

// After a payment row was added or taken back (delta: the signed change to the payments' total, -25 for a
// refund of 25): the bill's paid amount and status, and the student's credit. `credit` is the money that
// goes straight to or from the student's credit, apart from overpayment (a refunded credit-method payment
// returns its credit). `force`: a bank return or a dispute can't be refused, so credit that isn't there is
// recorded as a shortfall instead of an error.
async function settleAssignment(client, { organizationId, assignmentId, delta, credit = 0, force = false }) {
  const f = fin();
  const a = (await client.query(
    `SELECT a.assignment_id, a.student_id, a.amount, a.late_fee_applied, a.status, b.bill_type, b.recurrence, b.due_date,
            b.recurrence_end_date, b.term_id, b.exclude_non_school_days, tm.end_date AS term_end_date
       FROM finance_bill_assignments a
       JOIN finance_bills b ON b.bill_id = a.bill_id
       LEFT JOIN terms tm ON tm.term_id = b.term_id
      WHERE a.assignment_id = $1 AND a.organization_id = $2
      FOR UPDATE OF a`,
    [assignmentId, organizationId]
  )).rows[0];
  if (!a) return null;
  const sumAfter = Number((await client.query(
    "SELECT COALESCE(SUM(amount), 0) AS s FROM finance_payments WHERE organization_id = $1 AND assignment_id = $2", [organizationId, assignmentId]
  )).rows[0].s);
  const sumBefore = sumAfter - delta;
  const recurring = String(a.bill_type || "").toLowerCase() === "recurring";
  const scheduled = recurring
    ? await f.getScheduledBilledAmount(a, f.createBillScheduleContextLoader(client, organizationId))
    : Number(a.amount || 0);
  const totalDue = Number(scheduled || 0) + Number(a.late_fee_applied || 0);
  const creditBefore = a.student_id ? await f.getStudentCreditBalance(client, organizationId, a.student_id, { forUpdate: true }) : 0;
  let adjustment = credit;
  if (!recurring) adjustment += Math.max(sumAfter - totalDue, 0) - Math.max(sumBefore - totalDue, 0);
  let wanted = creditBefore + adjustment;
  let shortfall = 0;
  if (wanted < -0.004) {
    if (!force) throw new RefundError("Part of this payment became credit that the family has already used on other bills. It can't be taken back until that is sorted out.");
    shortfall = round2(-wanted);
    wanted = 0;
  }
  const applied = Math.min(Math.max(sumAfter, 0), totalDue);
  const status = a.status === "cancelled"
    ? "cancelled"
    : (recurring
      ? (applied >= totalDue ? "paid" : (applied > 0 ? "partial" : f.recalcAssignmentStatus(a.amount, a.late_fee_applied, applied, a.due_date)))
      : f.recalcAssignmentStatus(a.amount, a.late_fee_applied, applied, a.due_date));
  await client.query(
    "UPDATE finance_bill_assignments SET amount_paid = $1, status = $2, updated_at = now() WHERE assignment_id = $3 AND organization_id = $4",
    [applied, status, assignmentId, organizationId]
  );
  const creditAfter = a.student_id ? await f.setStudentCreditBalance(client, organizationId, a.student_id, wanted) : 0;
  return { amountPaid: applied, status, creditBefore, creditAfter, shortfall };
}

// The part of a payment's service fee that goes back with `amount`: the parent paid it only when the
// parent bears it, and the last refund of a payment returns whatever is left.
function feeShare(payment, amount, done) {
  if (String(payment.platform_fee_bearer || "parent").toLowerCase() === "school") return 0;
  const total = Number(payment.platform_fee_amount || 0);
  if (!(total > 0) || !(Number(payment.amount) > 0)) return 0;
  const left = Math.max(round2(total - Number((done && done.fee) || 0)), 0);
  const leftAmount = round2(Number(payment.amount) - Number((done && done.amount) || 0));
  if (amount >= leftAmount - 0.004) return left;
  return Math.min(round2(total * amount / Number(payment.amount)), left);
}

// Writes the negative payment row and settles the bill. Returns what the notices and the log need.
async function applyReversal(client, row, payment, { force = false, by = {} } = {}) {
  const amount = Number(row.amount);
  const inserted = await client.query(
    `INSERT INTO finance_payments
       (organization_id, assignment_id, bill_id, student_id, amount, method, reference, notes, occurrence_date, received_by,
        is_refund, paid_by_guardian, platform_fee_percentage, platform_fee_amount, platform_fee_bearer, tax_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,$12,$13,$14,0)
     RETURNING payment_id`,
    [
      row.organization_id, payment.assignment_id, payment.bill_id, payment.student_id, -amount, payment.method,
      row.stripe_refund_id || `REFUND-${row.refund_id}`,
      `${kindWord(row.kind)}${row.reason ? `: ${row.reason}` : ""}`.slice(0, 500),
      payment.occurrence_date || null, by.userId || null, payment.paid_by_guardian || null,
      payment.platform_fee_percentage || 0, -Number(row.fee_amount || 0), payment.platform_fee_bearer || null,
    ]
  );
  const ledgerId = inserted.rows[0].payment_id;
  let settled = null;
  if (payment.assignment_id) {
    settled = await settleAssignment(client, {
      organizationId: row.organization_id, assignmentId: payment.assignment_id, delta: -amount,
      credit: String(payment.method || "").toLowerCase() === "credit" ? amount : 0, force,
    });
  }
  return { ledgerId, settled };
}

// ---------- notices, log ----------

const PAGE = "/guardian/paygira";
const base = () => (process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");

async function context(db, row) {
  const { rows } = await db.query(
    `SELECT b.title AS bill_title, s.first_name AS s_first, s.last_name AS s_last, o.organization_name, o.email AS school_email,
            p.paid_by_guardian, p.method, p.reference
       FROM finance_refunds r
       LEFT JOIN finance_bills b ON b.bill_id = r.bill_id
       LEFT JOIN students s ON s.student_id = r.student_id
       LEFT JOIN organizations o ON o.organization_id = r.organization_id
       LEFT JOIN finance_payments p ON p.payment_id = r.payment_id
      WHERE r.refund_id = $1`,
    [row.refund_id]
  );
  return { ...(rows[0] || {}), currency: await autopay().currencyOf(row.organization_id).catch(() => "USD") };
}

// Who hears about it: the parent who paid, or every parent of the child (up to 4 who have an email).
async function familyOf(db, organizationId, studentId, payerId) {
  const { rows } = await db.query(
    `SELECT gp.guardian_id, gp.first_name, COALESCE(NULLIF(gp.email, ''), ga.login_email) AS email
       FROM guardian_students gs
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
       LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
      WHERE gs.student_id = $2 AND ($3::int IS NULL OR gp.guardian_id = $3)
      ORDER BY gs.created_at, gp.guardian_id LIMIT 4`,
    [organizationId, studentId, payerId || null]
  ).catch(() => ({ rows: [] }));
  if (rows.length || !payerId) return rows;
  return familyOf(db, organizationId, studentId, null);
}

// One plain email and one bell for the family: what happened to which bill, and what it means now.
async function tellFamily(db, row, ctx) {
  const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../emailHelper");
  const { createNotification } = require("../notificationService");
  const organizationId = row.organization_id;
  const amount = money(row.amount, ctx.currency);
  const what = `${ctx.bill_title || "your bill"}${ctx.s_first ? ` for ${[ctx.s_first, ctx.s_last].filter(Boolean).join(" ")}` : ""}`;
  const stripe = isStripePayment({ reference: ctx.reference });
  let title; let lines;
  if (row.kind === "refund" || row.kind === "dashboard") {
    title = `A refund of ${amount} for ${ctx.bill_title || "a bill"} was issued`;
    const how = String(ctx.method || "").toLowerCase() === "credit"
      ? "It was added back to your child's account credit."
      : (stripe ? "It goes back to the card or bank account you paid with and can take 5 to 10 business days to appear." : (String(ctx.method || "").toLowerCase() === "paystack" ? "The school is sending it back through Paystack." : "The school will give it back to you directly."));
    lines = [`${escapeHtml(ctx.organization_name || "Your school")} refunded ${escapeHtml(amount)} for ${escapeHtml(what)}. ${how}`];
  } else if (row.kind === "returned") {
    title = `Your bank sent back a payment of ${amount}`;
    const why = String(row.reason || "").replace(/^The bank sent it back:\s*/i, "").replace(/\.$/, "");
    lines = [`Your bank sent back the payment of ${escapeHtml(amount)} for ${escapeHtml(what)}${why ? ` (${escapeHtml(why)})` : ""}. The bill is owed again.`, "You can pay it again on your Finance page, or contact the school office."];
  } else if (row.kind === "dispute") {
    title = `A payment of ${amount} was disputed`;
    lines = [`The payment of ${escapeHtml(amount)} for ${escapeHtml(what)} was disputed with your bank or card company, so it is not counted for now. The bill is owed again until the dispute is settled.`, "If you didn't mean to dispute it, please contact the school office."];
  } else if (row.kind === "reinstated") {
    title = `Your payment of ${amount} counts again`;
    lines = [`The dispute on your payment of ${escapeHtml(amount)} for ${escapeHtml(what)} was settled, so the payment counts again.`];
  } else return;
  for (const g of await familyOf(db, organizationId, row.student_id, ctx.paid_by_guardian)) {
    await createNotification(db, { orgId: organizationId, recipientType: "guardian", recipientId: Number(g.guardian_id), type: row.kind === "returned" || row.kind === "dispute" ? "payment_failed" : "payment_made", title, body: `${what}.`, link: PAGE }).catch(() => {});
    if (g.email) {
      await sendEmailSafely({
        to: g.email,
        subject: title,
        html: renderCleanEmail({
          title,
          security: "We never ask for your card number, bank account or password by email. Make changes only after signing in at managira.com.",
          greeting: g.first_name ? `Hi ${escapeHtml(g.first_name)},` : "Hello,",
          paragraphs: lines,
          cta: { text: "See your bills", url: `${base()}${PAGE}` },
          schoolName: ctx.organization_name || "",
          organizationId,
        }),
        onBehalfOf: organizationId,
      }, "PayGira refund notice").catch((e) => console.error("[Refunds] email", e.message));
    }
  }
}

// The school hears about a payment it didn't take back itself: bell for those who correct payments, and
// one email to the school's own address. Plain: what, which student, what it means for the bill.
async function tellSchool(db, row, ctx) {
  const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../emailHelper");
  const organizationId = row.organization_id;
  const amount = money(row.amount, ctx.currency);
  const student = [ctx.s_first, ctx.s_last].filter(Boolean).join(" ");
  const bill = ctx.bill_title || "a bill";
  const lead = {
    returned: `A bank payment of ${amount} was sent back`,
    dispute: `A payment of ${amount} was disputed`,
    dashboard: `A refund of ${amount} was made in Stripe`,
    reinstated: `A dispute was won and ${amount} counts again`,
  }[row.kind];
  if (!lead) return;
  const effect = row.kind === "reinstated"
    ? `The payment counts again, so the bill shows as paid.`
    : `${bill}${student ? ` for ${student}` : ""} owes this money again.${Number(row.credit_shortfall) > 0 ? ` ${money(row.credit_shortfall, ctx.currency)} of it had already been used as credit and can't be taken back, so look at this student's account.` : ""}`;
  try {
    await require("../notificationService").notifyByPermission(db, {
      orgId: organizationId, permission: "paygira_payments", type: "paygira", title: lead,
      body: `${bill}${student ? ` (${student})` : ""}. ${effect}`, link: "/account/settings/finance?section=payments", refId: row.refund_id,
    });
  } catch (_) { /* the bell never blocks the money */ }
  if (ctx.school_email) {
    await sendEmailSafely({
      to: ctx.school_email,
      subject: lead,
      html: renderCleanEmail({
        title: lead,
        security: "We never ask for your card number or password by email. Open payments only after signing in at managira.com.",
        greeting: "Hello,",
        paragraphs: [escapeHtml(`${bill}${student ? ` for ${student}` : ""}. ${effect}`), row.reason ? escapeHtml(`Reason given: ${row.reason}`) : ""].filter(Boolean),
        cta: { text: "Open payments", url: `${base()}/account/settings/finance?section=payments` },
        organizationId,
      }),
    }, "PayGira reversal notice").catch((e) => console.error("[Refunds] school email", e.message));
  }
}

async function logIt(row, ctx, by, extra = "") {
  try {
    const student = [ctx.s_first, ctx.s_last].filter(Boolean).join(" ") || `student #${row.student_id || "?"}`;
    const action = { refund: "Refunded", dashboard: "Refunded in Stripe", returned: "Payment sent back", dispute: "Payment disputed", reinstated: "Dispute won" }[row.kind] || "Refunded";
    await require("../activityLog").logOrganizationActivity({
      organizationId: row.organization_id,
      userId: by && by.userId || null,
      userName: (by && by.name) || "Stripe",
      userRole: (by && by.role) || (by && by.userId ? null : "System"),
      actionType: action,
      moduleName: "PayGira",
      pagePath: "/account/settings/finance",
      recordType: "Payment",
      recordId: row.payment_id || row.refund_id,
      recordLabel: `${student} — ${ctx.bill_title || "Bill"}`,
      description: `${action}: ${money(row.amount, ctx.currency)} for ${student} on "${ctx.bill_title || "Bill"}"${row.reason ? ` (${row.reason})` : ""}.${extra ? ` ${extra}` : ""}`,
      changedFields: [
        { field: "Amount", value: money(row.amount, ctx.currency) },
        ...(Number(row.fee_amount) > 0 ? [{ field: "Service fee returned", value: money(row.fee_amount, ctx.currency) }] : []),
        { field: "Kind", value: kindWord(row.kind) },
        ...(row.stripe_refund_id ? [{ field: "Stripe refund", value: row.stripe_refund_id }] : []),
        ...(Number(row.credit_shortfall) > 0 ? [{ field: "Credit that couldn't be taken back", value: money(row.credit_shortfall, ctx.currency) }] : []),
      ],
      ipAddress: by && by.ip || null,
    });
  } catch (e) { console.error("[Refunds] log", e.message); }
}

// After the money is settled and committed: tell people and refresh the pages. Never blocks or throws.
async function afterCommit(db, row, by, { tellParent, tellStaff, extra = "" } = {}) {
  try {
    const ctx = await context(db, row);
    await logIt(row, ctx, by, extra);
    if (tellParent) await tellFamily(db, row, ctx);
    if (tellStaff) await tellSchool(db, row, ctx);
  } catch (e) { console.error("[Refunds] notices", e.message); }
  try { fin().invalidateFinanceCache(row.organization_id); } catch (_) { /* cache only */ }
}

// ---------- a refund a member of staff makes ----------

// Stripe's answers that mean "no": it won't refund this, and asking again wouldn't change that.
const definite = (error) => error && (error.type === "StripeInvalidRequestError" || error.type === "StripePermissionError" || error.type === "StripeAuthenticationError" || error.type === "StripeCardError");
function plainStripeReason(error) {
  const text = String((error && error.message) || "");
  if (/already.*refunded|greater than unrefunded|exceeds? .*unrefunded/i.test(text)) return "Stripe says this payment has already been refunded in full, or the amount is more than what is left to refund.";
  if (/insufficient|balance/i.test(text)) return "The school's Stripe account doesn't have enough money to take this back right now. Try again after the next payout arrives.";
  if (/dispute/i.test(text)) return "This payment is being disputed, so it can't be refunded.";
  return "Stripe wouldn't refund this payment.";
}

/**
 * Refund (part of) a payment.
 *   { organizationId, paymentId, amount, reason, notify, by: { userId, name, role, ip }, stripe? }
 * Returns { ok, status: 'succeeded' | 'pending', refund, message }. Throws RefundError (with a plain
 * message) when it can't be done.
 */
async function refund(db, opts) {
  const organizationId = Number(opts.organizationId);
  const paymentId = Number(opts.paymentId);
  const amount = round2(Number(opts.amount));
  const reason = String(opts.reason || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const by = opts.by || {};
  if (!(await ready(db))) throw new RefundError("Refunds aren't set up yet.", 503);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) throw new RefundError("Enter the amount to refund.");
  if (reason.length < 3) throw new RefundError("Say why it is being refunded.");
  const currency = await autopay().currencyOf(organizationId).catch(() => "USD");

  const client = await db.connect();
  let row; let payment; let how;
  try {
    await client.query("BEGIN");
    payment = (await client.query(
      `SELECT p.* FROM finance_payments p WHERE p.payment_id = $1 AND p.organization_id = $2 FOR UPDATE`, [paymentId, organizationId]
    )).rows[0];
    if (!payment) throw new RefundError("That payment wasn't found.", 404);
    if (payment.is_refund || Number(payment.amount) <= 0) throw new RefundError("A refund can't be refunded again.");
    if (await signedOff(client, organizationId, paymentId)) throw new RefundError("This payment belongs to a signed-off class collection. Reopen the sign-off first, then refund it.");
    const done = (await refundedMap(client, organizationId, [paymentId])).get(paymentId);
    const left = round2(Number(payment.amount) - done.amount);
    if (done.pending > 0) throw new RefundError("A refund of this payment is still waiting for Stripe. Wait for it to finish, then try again.", 409);
    if (left <= 0.004) {
      const bank = (await client.query("SELECT kind FROM finance_refunds WHERE payment_id = $1 AND status = 'succeeded' AND kind IN ('returned', 'dispute') LIMIT 1", [paymentId])).rows[0];
      throw new RefundError(bank
        ? (bank.kind === "dispute" ? "This payment is in dispute, so it has already been taken back and can't be refunded." : "The bank sent this payment back, so there is nothing left to refund.")
        : "This payment has already been refunded in full.");
    }
    if (amount > left + 0.004) throw new RefundError(`You can refund at most ${money(left, currency)} of this payment.`);
    how = howOf(payment);
    const fee = how === "stripe" ? feeShare(payment, amount, done) : 0;
    let stripe = null;
    if (how === "stripe") {
      stripe = opts.stripe || ((await autopay().stripeFor(organizationId).catch(() => null)) || {}).stripe;
      if (!stripe) throw new RefundError("Stripe isn't connected for this school right now, so the refund can't be sent. Connect Stripe in Settings, then try again.");
    }
    row = (await client.query(
      `INSERT INTO finance_refunds (organization_id, payment_id, assignment_id, bill_id, student_id, amount, fee_amount, kind, status, method, reason,
          notify_family, stripe_payment_intent_id, requested_by, requested_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'refund','pending',$8,$9,$10,$11,$12,$13) RETURNING *`,
      [organizationId, paymentId, payment.assignment_id, payment.bill_id, payment.student_id, amount, fee, payment.method, reason,
        opts.notify !== false, how === "stripe" ? payment.reference : null, by.userId || null, by.name || null]
    )).rows[0];
    if (how === "stripe") {
      // Try the bill and credit side now and put it back: money must not leave through Stripe for a refund the
      // bill can't take (credit the family already used). Nothing is kept.
      await client.query("SAVEPOINT refund_check");
      try { await applyReversal(client, row, payment, { force: false, by }); } finally { await client.query("ROLLBACK TO SAVEPOINT refund_check"); }
    } else {
      // Cash, a check, a transfer or credit: nothing for Stripe to do. The reversal is written now, in this step.
      const { ledgerId, settled } = await applyReversal(client, row, payment, { by });
      row = (await client.query(
        `UPDATE finance_refunds SET status = 'succeeded', ledger_payment_id = $2, credit_shortfall = $3, processed_at = now(), updated_at = now() WHERE refund_id = $1 RETURNING *`,
        [row.refund_id, ledgerId, settled ? settled.shortfall : 0]
      )).rows[0];
    }
    await client.query("COMMIT");
    if (how !== "stripe") {
      await afterCommit(db, row, by, { tellParent: row.notify_family });
      return {
        ok: true, status: "succeeded", refund: row, how,
        message: how === "credit" ? "The amount went back to the student's credit."
          : (how === "paystack" ? "The refund was recorded. Refund the money in your Paystack account too, so the family gets it." : "The refund was recorded. Give the money back to the family directly."),
      };
    }
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* already over */ }
    throw error;
  } finally {
    client.release();
  }
  return sendToStripe(db, row, payment, { by, stripe: opts.stripe });
}

// Step two of an online refund: ask Stripe (once; the key is the row's id), then write the reversal.
async function sendToStripe(db, row, payment, { by = {}, stripe: given = null } = {}) {
  const stripe = given || ((await autopay().stripeFor(row.organization_id).catch(() => null)) || {}).stripe;
  if (!stripe) return { ok: false, status: "pending", refund: row, message: "Stripe isn't connected right now. The refund is waiting." };
  let answer;
  try {
    const destination = await isDestinationCharge(stripe, payment.reference);
    answer = await stripe.refunds.create({
      payment_intent: payment.reference,
      amount: cents(Number(row.amount) + Number(row.fee_amount)),
      reason: "requested_by_customer",
      ...(destination ? { reverse_transfer: true, refund_application_fee: true } : {}),
      metadata: { managira_refund_id: String(row.refund_id), organization_id: String(row.organization_id), payment_id: String(payment.payment_id) },
    }, { idempotencyKey: `refund:${row.organization_id}:${row.refund_id}` });
  } catch (error) {
    if (definite(error)) {
      const message = plainStripeReason(error);
      await db.query("UPDATE finance_refunds SET status = 'failed', message = $2, processed_at = now(), updated_at = now() WHERE refund_id = $1 AND status = 'pending'", [row.refund_id, message]);
      throw new RefundError(message);
    }
    // No clear answer (a timeout, a dropped connection, Stripe busy): the refund may have been made. It stays
    // 'pending', holding the money, and reconcilePending looks it up by its id: it is never asked for twice.
    console.error("[Refunds] stripe", row.refund_id, error && error.message);
    return { ok: false, status: "pending", refund: row, message: "Stripe hasn't answered yet. The refund is being checked and will show once Stripe confirms it. Don't send it again." };
  }
  if (answer && (answer.status === "failed" || answer.status === "canceled")) {
    const message = "Stripe couldn't send this refund. The family's card or bank account may be closed.";
    await db.query("UPDATE finance_refunds SET status = 'failed', message = $2, stripe_refund_id = $3, processed_at = now(), updated_at = now() WHERE refund_id = $1 AND status = 'pending'", [row.refund_id, message, answer.id || null]);
    throw new RefundError(message);
  }
  const settled = await settlePending(db, row.refund_id, answer, { by });
  return { ok: true, status: settled ? "succeeded" : "pending", refund: settled || row, how: "stripe", message: "Refunded through Stripe. It goes back to the card or bank account the family paid with and can take 5 to 10 business days to appear." };
}

// Is this the platform's destination charge (money was sent to the school's account)?
async function isDestinationCharge(stripe, paymentIntentId) {
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
    return Boolean(pi && pi.transfer_data && pi.transfer_data.destination);
  } catch (_) { return true; } // the platform's setup: every PayGira charge is a destination charge
}

// Writes the reversal for a refund Stripe made (the staff screen, the webhook or the look-up all come
// here). Does nothing if it was already written. Returns the row when it was written now.
async function settlePending(db, refundId, stripeRefund, { by = {}, eventId = null } = {}) {
  const client = await db.connect();
  let row; let settled; let ledgerId; let payment;
  try {
    await client.query("BEGIN");
    row = (await client.query("SELECT * FROM finance_refunds WHERE refund_id = $1 FOR UPDATE", [refundId])).rows[0];
    if (!row || row.status !== "pending") { await client.query("ROLLBACK"); return null; }
    payment = (await client.query("SELECT * FROM finance_payments WHERE payment_id = $1 FOR UPDATE", [row.payment_id])).rows[0];
    if (!payment) throw new RefundError("The payment is gone.");
    row.stripe_refund_id = (stripeRefund && stripeRefund.id) || row.stripe_refund_id;
    const applied = await applyReversal(client, row, payment, { force: true, by: { userId: row.requested_by } });
    ledgerId = applied.ledgerId; settled = applied.settled;
    row = (await client.query(
      `UPDATE finance_refunds SET status = 'succeeded', ledger_payment_id = $2, stripe_refund_id = COALESCE($3, stripe_refund_id), stripe_event_id = COALESCE($4, stripe_event_id),
              external_key = COALESCE(external_key, $5), credit_shortfall = $6, processed_at = now(), updated_at = now()
        WHERE refund_id = $1 RETURNING *`,
      [refundId, ledgerId, row.stripe_refund_id, eventId, row.stripe_refund_id ? `refund:${row.stripe_refund_id}` : null, settled ? settled.shortfall : 0]
    )).rows[0];
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* already over */ }
    throw error;
  } finally {
    client.release();
  }
  await afterCommit(db, row, by.userId || by.name ? by : { userId: row.requested_by, name: row.requested_by_name }, { tellParent: row.notify_family });
  await markAutopayReversed(db, row.stripe_payment_intent_id, "A refund was issued.");
  return row;
}

// A refund asked of Stripe whose answer was lost: look it up by its id in Stripe and finish it. If Stripe
// has no such refund (and the idempotency key could still answer), ask once more with the same key;
// after a day the key is gone, so a person decides.
async function reconcilePending(db, { olderThanMinutes = 10, stripe: given = null } = {}) {
  if (!(await ready(db))) return { settled: 0, failed: 0 };
  const { rows } = await db.query(
    `SELECT * FROM finance_refunds WHERE status = 'pending' AND kind = 'refund' AND updated_at < now() - ($1 || ' minutes')::interval ORDER BY refund_id LIMIT 50`,
    [String(olderThanMinutes)]
  );
  const out = { settled: 0, failed: 0 };
  for (const row of rows) {
    try {
      const stripe = given || ((await autopay().stripeFor(row.organization_id).catch(() => null)) || {}).stripe;
      if (!stripe) continue;
      const list = await stripe.refunds.list({ payment_intent: row.stripe_payment_intent_id, limit: 100 });
      const found = ((list && list.data) || []).find((r) => r.metadata && String(r.metadata.managira_refund_id) === String(row.refund_id));
      if (found && found.status !== "failed" && found.status !== "canceled") {
        if (await settlePending(db, row.refund_id, found, { by: { userId: row.requested_by, name: row.requested_by_name } })) out.settled += 1;
      } else if (found) {
        await db.query("UPDATE finance_refunds SET status = 'failed', message = $2, stripe_refund_id = $3, processed_at = now(), updated_at = now() WHERE refund_id = $1 AND status = 'pending'", [row.refund_id, "Stripe couldn't send this refund.", found.id]);
        out.failed += 1;
      } else if (Date.now() - new Date(row.created_at).getTime() < 20 * 60 * 60 * 1000) {
        const payment = (await db.query("SELECT * FROM finance_payments WHERE payment_id = $1", [row.payment_id])).rows[0];
        if (payment) {
          try { await sendToStripe(db, row, payment, { stripe }); } catch (_) { /* a refusal is saved on the row */ }
        }
      } else {
        await db.query("UPDATE finance_refunds SET status = 'failed', message = $2, processed_at = now(), updated_at = now() WHERE refund_id = $1 AND status = 'pending'", [row.refund_id, "Stripe never confirmed this refund. Check the payment in your Stripe account before trying again."]);
        out.failed += 1;
      }
    } catch (error) {
      console.error("[Refunds] reconcile", row.refund_id, error.message);
    }
  }
  return out;
}

// ---------- things that happen outside Managira (Stripe's webhook) ----------

// The payments Stripe took under one payment intent, oldest first, with what is still counted of each.
async function countedUnder(client, paymentIntentId, { countPending = true } = {}) {
  const states = countPending ? ["pending", "succeeded"] : ["succeeded"];
  const { rows } = await client.query(
    `SELECT p.*, COALESCE((SELECT SUM(r.amount) FROM finance_refunds r WHERE r.payment_id = p.payment_id AND r.status = ANY($2::text[])), 0)::float AS taken_back,
            COALESCE((SELECT SUM(r.fee_amount) FROM finance_refunds r WHERE r.payment_id = p.payment_id AND r.status = ANY($2::text[])), 0)::float AS fee_back
       FROM finance_payments p
      WHERE p.reference = $1 AND NOT p.is_refund AND p.amount > 0
      ORDER BY p.payment_id`,
    [paymentIntentId, states]
  );
  return rows.map((p) => ({ ...p, left: round2(Number(p.amount) - Number(p.taken_back)), feeLeft: round2(Math.max(Number(p.platform_fee_bearer === "school" ? 0 : p.platform_fee_amount) - Number(p.fee_back), 0)) }))
    .filter((p) => p.left > 0.004);
}

/**
 * Take back what Stripe says was taken back, once. `plan`: [{ payment, amount, fee }]; `key(payment)`
 * makes the external_key. Each payment is its own row; one that was already written is skipped.
 */
async function recordExternal(db, { kind, reason, eventId = null, stripeRefundId = null, plan, keyFor, notifyParent, by = null }) {
  const written = [];
  for (const item of plan) {
    const client = await db.connect(); // always handed back, whichever way this payment ends (finally below)
    let row = null;
    try {
      await client.query("BEGIN");
      const payment = (await client.query("SELECT * FROM finance_payments WHERE payment_id = $1 FOR UPDATE", [item.payment.payment_id])).rows[0];
      if (!payment) { await client.query("ROLLBACK"); continue; }
      // What is still counted of this payment is read again now that it is locked: a return, a dispute and a
      // refund arriving together each see the others' rows, so a payment is never taken back more than once.
      const taken = (await client.query(
        "SELECT COALESCE(SUM(amount), 0)::float AS amount, COALESCE(SUM(fee_amount), 0)::float AS fee FROM finance_refunds WHERE payment_id = $1 AND status = ANY($2::text[])",
        // A refund Stripe already made is real whatever a waiting staff refund of the same money turns out to do (Stripe
        // won't let both through); a return or dispute counts the waiting ones too.
        [payment.payment_id, kind === "dashboard" ? ["succeeded"] : ["pending", "succeeded"]]
      )).rows[0];
      const left = round2(Number(payment.amount) - Number(taken.amount));
      const feeLeft = round2(Math.max((String(payment.platform_fee_bearer || "parent") === "school" ? 0 : Number(payment.platform_fee_amount || 0)) - Number(taken.fee), 0));
      if (left <= 0.004) { await client.query("ROLLBACK"); continue; }
      let amount = item.amount;
      let fee = item.fee || 0;
      if (amount > left) { amount = left; fee = Math.min(fee, feeLeft); }
      if (amount >= left - 0.004) fee = feeLeft;
      const claimed = await client.query(
        `INSERT INTO finance_refunds (organization_id, payment_id, assignment_id, bill_id, student_id, amount, fee_amount, kind, status, method, reason,
            notify_family, stripe_payment_intent_id, stripe_refund_id, stripe_event_id, external_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT DO NOTHING RETURNING *`,
        [payment.organization_id, payment.payment_id, payment.assignment_id, payment.bill_id, payment.student_id, amount, fee, kind,
          payment.method, reason, notifyParent !== false, payment.reference, stripeRefundId, eventId, keyFor(payment)]
      );
      if (!claimed.rows.length) { await client.query("ROLLBACK"); continue; } // seen before: this event or this reversal
      row = claimed.rows[0];
      const applied = await applyReversal(client, row, payment, { force: true, by: {} });
      row = (await client.query(
        "UPDATE finance_refunds SET status = 'succeeded', ledger_payment_id = $2, credit_shortfall = $3, processed_at = now(), updated_at = now() WHERE refund_id = $1 RETURNING *",
        [row.refund_id, applied.ledgerId, applied.settled ? applied.settled.shortfall : 0]
      )).rows[0];
      await client.query("COMMIT");
      written.push(row);
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) { /* already over */ }
      throw error;
    } finally {
      client.release();
    }
  }
  return written;
}

// Tells the people about each reversal written, once per payment intent / dispute / refund.
async function announce(db, rows, { tellParent, tellStaff, by = null, extra = "" }) {
  for (const row of rows) await afterCommit(db, row, by, { tellParent, tellStaff, extra });
}

// An automatic payment that was taken back stops holding its due day: a bank return can be tried again by
// the usual rules, a refund or dispute is never charged again by itself.
async function markAutopayReversed(db, paymentIntentId, message) {
  if (!paymentIntentId) return;
  try { await autopay().onPaymentReversed(db, paymentIntentId, message); } catch (e) { console.error("[Refunds] autopay", e.message); }
}

// payment_intent.payment_failed for a payment that was already counted: the bank sent it back.
async function onReturned(db, { paymentIntentId, reason = "", eventId = null }) {
  if (!(await ready(db))) return { written: 0 };
  const client = await db.connect();
  let plan;
  try { plan = (await countedUnder(client, paymentIntentId)).map((payment) => ({ payment, amount: payment.left, fee: payment.feeLeft })); }
  finally { client.release(); }
  if (!plan.length) return { written: 0 };
  const bankReason = require("./bankPayments").reasonText(reason);
  const rows = await recordExternal(db, {
    kind: "returned", reason: `The bank sent it back: ${bankReason}`, eventId, plan,
    keyFor: (p) => `return:${paymentIntentId}:${p.payment_id}`, notifyParent: true,
  });
  if (!rows.length) return { written: 0 };
  // The parent's page lists a payment that was sent back like any bank payment that didn't clear.
  await db.query(
    "UPDATE finance_pending_stripe_payments SET status = 'failed', last_error = $2, updated_at = NOW() WHERE payment_intent_id = $1 AND status = 'completed'",
    [paymentIntentId, String(reason || "The bank sent it back.").slice(0, 300)]
  ).catch(() => null);
  const retry = await autopay().onPaymentReturned(db, paymentIntentId, reason).catch((e) => { console.error("[Refunds] autopay", e.message); return null; });
  await announce(db, rows, { tellParent: true, tellStaff: true, extra: retry && retry.retryOn ? `Automatic payments will try again on ${retry.retryOn}.` : "" });
  return { written: rows.length };
}

// charge.dispute.created: funds are withdrawn, so the payment stops counting.
async function onDispute(db, { paymentIntentId, disputeId, reason = "", eventId = null }) {
  if (!(await ready(db))) return { written: 0 };
  const client = await db.connect();
  let plan;
  try { plan = (await countedUnder(client, paymentIntentId)).map((payment) => ({ payment, amount: payment.left, fee: payment.feeLeft })); }
  finally { client.release(); }
  if (!plan.length) return { written: 0 };
  const rows = await recordExternal(db, {
    kind: "dispute", reason: `Disputed${reason ? `: ${String(reason).replace(/_/g, " ")}` : ""}`, eventId, plan,
    keyFor: (p) => `dispute:${disputeId}:${p.payment_id}`, notifyParent: true,
  });
  if (!rows.length) return { written: 0 };
  await markAutopayReversed(db, paymentIntentId, "The payment was disputed.");
  await announce(db, rows, { tellParent: true, tellStaff: true });
  return { written: rows.length };
}

// charge.dispute.closed (won) or funds_reinstated: the payment counts again.
async function onDisputeWon(db, { disputeId, eventId = null }) {
  if (!(await ready(db))) return { written: 0 };
  const { rows } = await db.query(
    "SELECT refund_id FROM finance_refunds WHERE kind = 'dispute' AND status = 'succeeded' AND external_key LIKE $1 ORDER BY refund_id",
    [`dispute:${disputeId}:%`]
  );
  const done = [];
  for (const r of rows) {
    const row = await reinstate(db, r.refund_id, { eventId, reason: "The dispute was won." });
    if (row) done.push(row);
  }
  if (done.length) await announce(db, done.map((x) => ({ ...x, kind: "reinstated" })), { tellParent: true, tellStaff: true });
  return { written: done.length };
}

// Puts a reversal back: the payment counts again (a won dispute, a refund Stripe could not make).
async function reinstate(db, refundId, { eventId = null, reason = "" } = {}) {
  const client = await db.connect();
  let row;
  try {
    await client.query("BEGIN");
    row = (await client.query("SELECT * FROM finance_refunds WHERE refund_id = $1 FOR UPDATE", [refundId])).rows[0];
    if (!row || row.status !== "succeeded") { await client.query("ROLLBACK"); return null; }
    const payment = (await client.query("SELECT * FROM finance_payments WHERE payment_id = $1 FOR UPDATE", [row.payment_id])).rows[0];
    if (!payment) { await client.query("ROLLBACK"); return null; }
    await client.query(
      `INSERT INTO finance_payments
         (organization_id, assignment_id, bill_id, student_id, amount, method, reference, notes, occurrence_date, is_refund, paid_by_guardian,
          platform_fee_percentage, platform_fee_amount, platform_fee_bearer, tax_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,$10,$11,$12,$13,0)`,
      [row.organization_id, payment.assignment_id, payment.bill_id, payment.student_id, row.amount, payment.method, `REINSTATED-${row.refund_id}`,
        `${reason || "Counted again"}`.slice(0, 500), payment.occurrence_date || null, payment.paid_by_guardian || null,
        payment.platform_fee_percentage || 0, row.fee_amount || 0, payment.platform_fee_bearer || null]
    );
    let shortfall = 0;
    if (payment.assignment_id) {
      const settled = await settleAssignment(client, {
        organizationId: row.organization_id, assignmentId: payment.assignment_id, delta: Number(row.amount),
        credit: String(payment.method || "").toLowerCase() === "credit" ? -Number(row.amount) : 0, force: true,
      });
      shortfall = settled ? settled.shortfall : 0;
    }
    row = (await client.query(
      "UPDATE finance_refunds SET status = 'reinstated', credit_shortfall = credit_shortfall + $2, stripe_event_id = COALESCE($3, stripe_event_id), message = $4, updated_at = now() WHERE refund_id = $1 RETURNING *",
      [refundId, shortfall, eventId, reason || null]
    )).rows[0];
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* already over */ }
    throw error;
  } finally {
    client.release();
  }
  return row;
}

// A refund made in Stripe's dashboard (or by anything that isn't us): charge.refunded. Every succeeded
// refund of the payment that we haven't written is taken back here; ours are skipped (their own row
// finishes them). `stripeRefunds`: Stripe's list for the payment intent.
async function onStripeRefunds(db, { paymentIntentId, stripeRefunds, eventId = null }) {
  if (!(await ready(db))) return { written: 0 };
  let written = 0;
  for (const sr of stripeRefunds || []) {
    if (!sr || (sr.status !== "succeeded" && sr.status !== "pending")) continue;
    const ours = sr.metadata && sr.metadata.managira_refund_id;
    if (ours) {
      // One of ours: if its staff step never finished (the server stopped), finish it from here.
      const done = await settlePending(db, Number(ours), sr, { eventId });
      if (done) written += 1;
      continue;
    }
    const known = await db.query("SELECT 1 FROM finance_refunds WHERE external_key = $1 OR stripe_refund_id = $2 LIMIT 1", [`refund:${sr.id}`, sr.id]);
    if (known.rows.length) continue;
    const client = await db.connect();
    let plan;
    try {
      let left = Number(sr.amount) || 0;
      plan = [];
      for (const payment of await countedUnder(client, paymentIntentId, { countPending: false })) {
        if (left <= 0) break;
        const capacity = cents(payment.left + payment.feeLeft);
        const take = Math.min(left, capacity);
        left -= take;
        const whole = take >= capacity;
        const amount = whole ? payment.left : round2((take / 100) * payment.left / (payment.left + payment.feeLeft));
        const fee = whole ? payment.feeLeft : round2(take / 100 - amount);
        if (amount > 0) plan.push({ payment, amount, fee });
      }
    } finally { client.release(); }
    if (!plan.length) continue;
    const rows = await recordExternal(db, {
      kind: "dashboard", reason: "Refunded in the Stripe dashboard", eventId, stripeRefundId: sr.id, plan,
      keyFor: (p) => `refund:${sr.id}:${p.payment_id}`, notifyParent: await notifyDefault(plan[0].payment.organization_id),
    });
    if (!rows.length) continue;
    // 'refund:<id>' alone is what staff-made refunds use; the payment suffix keeps each payment's row unique.
    await markAutopayReversed(db, paymentIntentId, "A refund was issued.");
    await announce(db, rows, { tellParent: rows[0].notify_family, tellStaff: true });
    written += rows.length;
  }
  return { written };
}

// A refund Stripe said it made but then could not complete (charge.refund.updated, status failed):
// the money never went back, so the payment counts again.
async function onRefundFailed(db, { stripeRefund, eventId = null }) {
  if (!(await ready(db)) || !stripeRefund) return { written: 0 };
  const { rows } = await db.query(
    "SELECT refund_id FROM finance_refunds WHERE status = 'succeeded' AND (stripe_refund_id = $1 OR external_key LIKE $2) ORDER BY refund_id",
    [stripeRefund.id, `refund:${stripeRefund.id}%`]
  );
  const done = [];
  for (const r of rows) {
    const row = await reinstate(db, r.refund_id, { eventId, reason: "Stripe couldn't complete the refund, so the payment counts again." });
    if (row) done.push(row);
  }
  if (done.length) await announce(db, done.map((x) => ({ ...x, kind: "reinstated" })), { tellParent: false, tellStaff: true });
  return { written: done.length };
}

// ---------- Stripe's webhook ----------

const idOf = (v) => (v && typeof v === "object" ? v.id : v) || null;

// The school a payment intent belongs to (its payment rows), or null.
async function organizationOf(db, paymentIntentId) {
  if (!paymentIntentId) return null;
  const { rows } = await db.query("SELECT organization_id FROM finance_payments WHERE reference = $1 LIMIT 1", [paymentIntentId]);
  return rows[0] ? Number(rows[0].organization_id) : null;
}

// Handles the events about money going back: charge.refunded (a refund made in Stripe's dashboard, or ours),
// charge.refund.updated, charge.dispute.created / funds_withdrawn / funds_reinstated / closed. Returns true
// when the event was one of these (so the webhook's other cases are skipped), whatever came of it.
const EVENTS = /^(charge\.refunded|charge\.refund\.updated|refund\.updated|charge\.dispute\.(created|funds_withdrawn|funds_reinstated|closed))$/;
async function handleWebhook(db, event, stripe) {
  if (!event || !EVENTS.test(String(event.type))) return false;
  const obj = (event.data && event.data.object) || {};
  const isDispute = /dispute/.test(event.type);
  const isRefundObject = /^(charge\.refund\.updated|refund\.updated)$/.test(event.type);
  let paymentIntentId = isDispute || isRefundObject ? idOf(obj.payment_intent) : idOf(obj.payment_intent);
  if (!paymentIntentId && obj.charge && stripe && stripe.charges) {
    const charge = await stripe.charges.retrieve(idOf(obj.charge)).catch(() => null);
    paymentIntentId = charge ? idOf(charge.payment_intent) : null;
  }
  const organizationId = await organizationOf(db, paymentIntentId);
  if (!organizationId || !(await active(db, organizationId))) return true;

  if (event.type === "charge.refunded") {
    const list = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 });
    await onStripeRefunds(db, { paymentIntentId, stripeRefunds: (list && list.data) || [], eventId: event.id });
  } else if (isRefundObject) {
    if (obj.status === "failed" || obj.status === "canceled") await onRefundFailed(db, { stripeRefund: obj, eventId: event.id });
    else if (obj.status === "succeeded") await onStripeRefunds(db, { paymentIntentId, stripeRefunds: [obj], eventId: event.id });
  } else if (event.type === "charge.dispute.created" || event.type === "charge.dispute.funds_withdrawn") {
    // An early warning ("inquiry") takes no money: nothing to take back until it becomes a dispute.
    if (!/^warning_/.test(String(obj.status || ""))) await onDispute(db, { paymentIntentId, disputeId: obj.id, reason: obj.reason, eventId: event.id });
  } else if (event.type === "charge.dispute.funds_reinstated") {
    await onDisputeWon(db, { disputeId: obj.id, eventId: event.id });
  } else if (event.type === "charge.dispute.closed") {
    if (obj.status === "won") await onDisputeWon(db, { disputeId: obj.id, eventId: event.id });
    else if (obj.status === "lost") await onDispute(db, { paymentIntentId, disputeId: obj.id, reason: obj.reason, eventId: event.id });
  }
  return true;
}

module.exports = {
  handleWebhook, organizationOf,
  isOn, ready, active, describe, info, refund, sendToStripe, settlePending, reconcilePending,
  onReturned, onDispute, onDisputeWon, onStripeRefunds, onRefundFailed, reinstate, settleAssignment, recordExternal,
  refundedMap, isStripePayment, notifyDefault, signedOff, tellFamily, tellSchool, kindWord,
  RefundError, REASONS, KIND_WORDS,
};
