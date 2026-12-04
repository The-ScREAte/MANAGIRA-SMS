"use strict";

// Finance › Payments (feature finance_simple): money in. The page itself is drawn in the browser from
// the JSON these functions give (routes/finance/payments.js); `load` only says what the person may do.
const db = require("../../../config/db");

const methodNames = require("../methodNames");
const ONLINE = methodNames.ONLINE;
const OFFICE = methodNames.OFFICE;
const GROUPS = {
  card: ["card", "stripe", "paystack", "apple_pay", "google_pay", "link"], bank_account: ["us_bank_account", "ach"], autopay: ["autopay"], cash: ["cash"], check: ["cheque", "check"],
  bank: ["bank_transfer", "transfer"], credit: ["credit"], other: ["other", "momo", "mobile_money", "cashapp", "affirm", "afterpay_clearpay", "klarna"],
};
const SIZES = [10, 20, 50, 100, 200];

async function load(ctx) {
  const a = ctx.access || {};
  const can = {
    payments: Boolean(a.payments || a.canSeePayments || a.canRecordPayments || a.canCorrectPayments),
    record: Boolean(a.canRecordPayments),
    remove: Boolean(a.canCorrectPayments),
    payouts: Boolean(a.payouts),
  };
  // Two tabs on one page: Payments and Payouts. A person who has only one of them gets only that one.
  const wantsPayouts = String(ctx.req.query.tab || "").toLowerCase() === "payouts";
  const tab = (wantsPayouts && can.payouts) || !can.payments ? "payouts" : "payments";
  const payouts = can.payouts ? await require("./payouts").load(ctx) : null;
  // Refunds (feature paygira_refunds): the Refund button and its window, for whoever may correct payments.
  const refunds = require("../refunds");
  can.refund = can.remove && (await refunds.active(db, ctx.organizationId).catch(() => false));
  return {
    can, tab, payouts,
    openRecord: Number(ctx.req.query.record) > 0 ? Number(ctx.req.query.record) : 0,
  };
}

function dateOnly(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null; }

// Asked once: a column found stays found (utils/schemaHas.js), so listing payments doesn't read the catalog each time.
async function hasPayerColumn() {
  return require("../../schemaHas").alreadyThere(db, { columns: [["finance_payments", "paid_by_guardian"]] });
}

// One page of payments with the numbers over the whole school.
async function list(orgId, q = {}) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const PAGE = SIZES.includes(Number(q.size)) ? Number(q.size) : 20;
  const where = ["p.organization_id = $1"];
  const params = [orgId];
  const hasPayer = await hasPayerColumn();
  const text = String(q.q || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (text) {
    params.push("%" + text.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%");
    const n = params.length;
    where.push(`(LOWER(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) LIKE $${n}
      OR LOWER(COALESCE(b.title,'')) LIKE $${n} OR LOWER(COALESCE(p.reference,'')) LIKE $${n}
      ${hasPayer ? `OR EXISTS (SELECT 1 FROM guardian_profiles g2 WHERE g2.guardian_id = p.paid_by_guardian AND LOWER(COALESCE(g2.first_name,'') || ' ' || COALESCE(g2.last_name,'')) LIKE $${n})` : ""})`);
  }
  const how = GROUPS[String(q.how || "")];
  if (how) { params.push(how); where.push(`LOWER(p.method) = ANY($${params.length}::text[])`); }
  const from = dateOnly(q.from), to = dateOnly(q.to);
  if (from) { params.push(from); where.push(`p.received_at >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`p.received_at < ($${params.length}::date + 1)`); }
  const base = `FROM finance_payments p
      LEFT JOIN students s ON s.student_id = p.student_id AND s.organization_id = p.organization_id
      LEFT JOIN finance_bills b ON b.bill_id = p.bill_id AND b.organization_id = p.organization_id`;
  const payerCols = hasPayer ? `, TRIM(CONCAT_WS(' ', g.first_name, g.last_name)) AS payer` : `, NULL AS payer`;
  const payerJoin = hasPayer ? `LEFT JOIN guardian_profiles g ON g.guardian_id = p.paid_by_guardian` : "";
  const [rows, total, nums, waiting] = await Promise.all([
    db.query(
      `SELECT p.payment_id, p.amount::float AS amount, LOWER(p.method) AS method, p.received_at, p.is_refund, p.reference, p.notes,
              s.first_name, s.last_name, b.title AS bill_title ${payerCols}
         ${base} ${payerJoin}
        WHERE ${where.join(" AND ")}
        ORDER BY p.received_at DESC, p.payment_id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, params),
    db.query(`SELECT COUNT(*)::int AS n ${base} WHERE ${where.join(" AND ")}`, params),
    db.query(
      // A refund is a negative row, so what was collected is the plain total.
      `SELECT COALESCE(SUM(CASE WHEN p.received_at >= date_trunc('week', now()) THEN p.amount END), 0)::float AS week,
              COALESCE(SUM(CASE WHEN LOWER(p.method) = ANY($2::text[]) THEN p.amount END), 0)::float AS online,
              COALESCE(SUM(CASE WHEN LOWER(p.method) = ANY($3::text[]) THEN p.amount END), 0)::float AS office
         FROM finance_payments p WHERE p.organization_id = $1 AND p.received_at >= now() - interval '30 days'`,
      [orgId, ONLINE, OFFICE]),
    waitingList(orgId).catch(() => []),
  ]);
  // What each payment has had taken back, and what each refund row is (a refund, a bank return, a dispute).
  const refunds = require("../refunds");
  const [described, reversals] = await Promise.all([
    refunds.describe(db, orgId, rows.rows).catch(() => new Map()),
    refunds.ready(db).then((on) => (on && rows.rows.some((r) => r.is_refund)
      ? db.query("SELECT ledger_payment_id, kind, reason, status FROM finance_refunds WHERE organization_id = $1 AND ledger_payment_id = ANY($2::int[])", [orgId, rows.rows.filter((r) => r.is_refund).map((r) => r.payment_id)]).then((q) => new Map(q.rows.map((x) => [Number(x.ledger_payment_id), x])))
      : new Map())).catch(() => new Map()),
  ]);
  return {
    rows: rows.rows.map((r) => {
      const d = described.get(Number(r.payment_id));
      const rev = reversals.get(Number(r.payment_id));
      return {
        ...r,
        how: methodNames.label(r.method),
        student: [r.first_name, r.last_name].filter(Boolean).join(" ") || "Unknown student",
        // For the Refund button: what can still go back, and how (Stripe, the student's credit, or recorded by the school).
        refundable: d ? d.refundable : 0,
        refunded: d ? d.refunded : 0,
        refundVia: d ? d.how : "",
        online: refunds.isStripePayment(r),
        reversal: r.is_refund ? { kind: rev ? rev.kind : "refund", label: refunds.kindWord(rev ? rev.kind : "refund"), reason: rev ? rev.reason : "" } : null,
      };
    }),
    total: total.rows[0].n, page, pageSize: PAGE,
    nums: { week: nums.rows[0].week, online: nums.rows[0].online, office: nums.rows[0].office, waiting: waiting.length },
  };
}

// Money teachers took in class that nobody has signed off yet (bills with collectors, paid in hand).
async function waitingList(orgId) {
  const r = await db.query(
    `SELECT p.bill_id, b.title, p.occurrence_date::text AS occurrence_date,
            COUNT(DISTINCT p.student_id)::int AS students, SUM(p.amount)::float AS total, MAX(p.received_at) AS last_at
       FROM finance_payments p
       JOIN finance_bills b ON b.bill_id = p.bill_id AND b.organization_id = p.organization_id
      WHERE p.organization_id = $1 AND LOWER(p.method) = ANY($2::text[])
        AND (b.assignee_id IS NOT NULL OR EXISTS (SELECT 1 FROM finance_bill_collectors c WHERE c.bill_id = b.bill_id))
        AND NOT EXISTS (SELECT 1 FROM finance_collection_signoffs h
                         WHERE h.organization_id = p.organization_id AND h.bill_id = p.bill_id
                           AND (h.scope_key = 'bill' OR h.occurrence_date = p.occurrence_date))
      GROUP BY p.bill_id, b.title, p.occurrence_date
      HAVING SUM(p.amount) > 0
      ORDER BY MAX(p.received_at) DESC LIMIT 30`,
    [orgId, OFFICE]
  );
  return r.rows;
}

async function waitingDetail(orgId, billId, date) {
  const r = await db.query(
    `SELECT p.payment_id, p.amount::float AS amount, p.received_at, s.first_name, s.last_name
       FROM finance_payments p
       LEFT JOIN students s ON s.student_id = p.student_id AND s.organization_id = p.organization_id
      WHERE p.organization_id = $1 AND p.bill_id = $2
        AND (($3::date IS NULL AND p.occurrence_date IS NULL) OR p.occurrence_date = $3::date)
      ORDER BY s.first_name, s.last_name`,
    [orgId, billId, dateOnly(date)]
  );
  return r.rows.map((x) => ({ id: x.payment_id, amount: x.amount, at: x.received_at, student: [x.first_name, x.last_name].filter(Boolean).join(" ") }));
}

// Runs an older handler (it answers with a flash message and a redirect) and gives back
// { success, message } so a side panel can show it.
function run(handler, req) {
  return new Promise((resolve) => {
    const msgs = { success: [], error: [] };
    const realFlash = req.flash;
    req.flash = (type, text) => { if (text === undefined) return []; (msgs[type] || (msgs[type] = [])).push(text); };
    const res = {
      redirect() { const bad = msgs.error.length > 0 || (msgs.success.length === 0); resolve({ success: !bad, message: (msgs.error[0] || msgs.success[0] || "") }); },
      status() { return res; },
      json(body) { resolve(body); },
      send(text) { resolve({ success: false, message: String(text) }); },
    };
    Promise.resolve(handler(req, res)).catch((e) => { console.error("[Finance]", e); resolve({ success: false, message: "That didn't go through. Try again." }); })
      .finally(() => { req.flash = realFlash; });
  });
}

module.exports = { load, list, waitingList, waitingDetail, run, METHODS: methodNames.NAMES, GROUPS };
