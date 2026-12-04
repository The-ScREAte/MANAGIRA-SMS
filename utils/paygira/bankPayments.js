"use strict";

// Payments a parent started that Stripe hasn't settled yet, and ones that came back. A bank account
// (ACH) debit takes a few business days: until Stripe says it succeeded nothing is counted, the bill
// stays unpaid, and the parent sees it as "on its way" (never asked to pay it twice). If the bank sends
// it back, the bill is owed again and the parent hears why, in plain words.
//
// Rows are finance_pending_stripe_payments: 'processing' while it's on its way, 'failed' when Stripe
// said it didn't go through, 'completed' once it was counted. A payment still "processing" after
// ON_ITS_WAY_DAYS is no longer held against the bill (it can't block a parent for ever).

const ON_ITS_WAY_DAYS = 14;
const SHOWN_DAYS = 14;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const isBank = (methodType) => String(methodType || "").toLowerCase() === "us_bank_account";
const dateKeys = (value) => (Array.isArray(value) ? value : []).map((d) => String(d).slice(0, 10));

// Payments this parent has on their way: Map(assignmentId -> { amount, bank, since, dates }).
async function onTheWay(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT assignment_id, total_external_amount, stripe_method_type, selected_occurrence_dates, updated_at, last_error
       FROM finance_pending_stripe_payments
      WHERE organization_id = $1 AND guardian_id = $2 AND status = 'processing'
        AND updated_at > NOW() - ($3 || ' days')::interval`,
    [organizationId, guardianId, String(ON_ITS_WAY_DAYS)]
  );
  const map = new Map();
  for (const r of rows) {
    const key = Number(r.assignment_id);
    const held = map.get(key) || { amount: 0, bank: false, verify: false, since: r.updated_at, dates: [] };
    held.amount = round2(held.amount + Number(r.total_external_amount || 0));
    held.bank = held.bank || isBank(r.stripe_method_type);
    // Waiting for the parent to confirm the bank account with two small deposits: not started yet.
    held.verify = held.verify || r.last_error === "verify_with_microdeposits";
    held.dates = held.dates.concat(dateKeys(r.selected_occurrence_dates));
    map.set(key, held);
  }
  return map;
}

// Refuse a second payment for a bill (or the same dates of a repeating one) while one is on its way.
// `client` may be inside a transaction. Returns nothing; throws an Error with `status` 409.
async function refuseIfOnTheWay(client, organizationId, assignmentId, occurrenceDates = []) {
  const { rows } = await client.query(
    `SELECT total_external_amount, stripe_method_type, selected_occurrence_dates, last_error
       FROM finance_pending_stripe_payments
      WHERE organization_id = $1 AND assignment_id = $2 AND status = 'processing'
        AND updated_at > NOW() - ($3 || ' days')::interval`,
    [organizationId, assignmentId, String(ON_ITS_WAY_DAYS)]
  );
  const wanted = new Set(dateKeys(occurrenceDates));
  const hit = rows.find((r) => {
    const dates = dateKeys(r.selected_occurrence_dates);
    return !wanted.size || !dates.length || dates.some((d) => wanted.has(d));
  });
  if (!hit) return;
  const how = isBank(hit.stripe_method_type) ? "bank payment" : "payment";
  const error = new Error(hit.last_error === "verify_with_microdeposits"
    ? `Your bank payment of ${money(hit.total_external_amount)} for this bill is waiting for you to confirm your bank account (two small deposits, 1 to 2 business days). Stripe emailed you what to do.`
    : `A ${how} of ${money(hit.total_external_amount)} for this bill is already on its way.${isBank(hit.stripe_method_type) ? " Bank payments take a few business days to clear." : ""} The bill shows as paid once it clears. If it doesn't go through, you can pay again.`);
  error.status = 409;
  throw error;
}

// Payments that didn't go through in the last SHOWN_DAYS and haven't been paid since: what the parent's
// page tells them about.
async function problems(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT p.payment_intent_id, p.assignment_id, p.total_external_amount, p.stripe_method_type, p.last_error, p.updated_at,
            b.title AS bill_title, s.first_name, s.last_name, a.status AS assignment_status
       FROM finance_pending_stripe_payments p
       JOIN finance_bill_assignments a ON a.assignment_id = p.assignment_id
       LEFT JOIN finance_bills b ON b.bill_id = p.bill_id
       LEFT JOIN students s ON s.student_id = p.student_id
      WHERE p.organization_id = $1 AND p.guardian_id = $2 AND p.status = 'failed'
        AND p.stripe_method_type = 'us_bank_account' AND p.updated_at > NOW() - ($3 || ' days')::interval
        AND a.status NOT IN ('paid', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM finance_pending_stripe_payments n
                         WHERE n.assignment_id = p.assignment_id AND n.updated_at > p.updated_at AND n.status IN ('processing', 'completed'))
      ORDER BY p.updated_at DESC LIMIT 10`,
    [organizationId, guardianId, String(SHOWN_DAYS)]
  );
  return rows.map((r) => ({
    assignmentId: Number(r.assignment_id),
    billTitle: r.bill_title || "Bill",
    studentName: [r.first_name, r.last_name].filter(Boolean).join(" "),
    amount: round2(r.total_external_amount),
    reason: reasonText(r.last_error),
    at: r.updated_at,
  }));
}

// Stripe's own wording is for developers; the parent hears what happened and what to do.
function reasonText(raw) {
  const text = String(raw || "").trim();
  if (/insufficient|nsf|r01/i.test(text)) return "the account didn't have enough money in it";
  if (/closed|no_account|r02|r03|r04/i.test(text)) return "the bank account couldn't be found or is closed";
  if (/revoked|authoriz|unauthor|r07|r10|r29/i.test(text)) return "the bank said the debit wasn't authorized";
  if (/microdeposit|verif/i.test(text)) return "the bank account wasn't verified";
  return "the bank sent it back";
}

function money(amount, currency = "USD") {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount) || 0); }
  catch (_) { return `${currency} ${(Number(amount) || 0).toFixed(2)}`; }
}

// The parent hears about it (bell and one email): the bill is owed again, why, and that they can pay.
async function tellFailed(db, pending, message) {
  const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../emailHelper");
  const { createNotification } = require("../notificationService");
  const organizationId = pending.organization_id;
  const guardianId = pending.guardian_id;
  const who = (await db.query(
    `SELECT gp.first_name, COALESCE(NULLIF(gp.email, ''), ga.login_email) AS email, o.organization_name,
            b.title AS bill_title, s.first_name AS s_first, s.last_name AS s_last
       FROM guardian_profiles gp
       LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
       LEFT JOIN organizations o ON o.organization_id = gp.organization_id
       LEFT JOIN finance_bills b ON b.bill_id = $3
       LEFT JOIN students s ON s.student_id = $4
      WHERE gp.guardian_id = $1 AND gp.organization_id = $2 LIMIT 1`,
    [guardianId, organizationId, pending.bill_id, pending.student_id]
  )).rows[0] || {};
  const bank = isBank(pending.stripe_method_type);
  const amount = money(pending.total_external_amount, pending.currency || "USD");
  const what = `${who.bill_title || "Bill"}${who.s_first ? ` for ${[who.s_first, who.s_last].filter(Boolean).join(" ")}` : ""}`;
  const reason = bank ? reasonText(message) : String(message || "the payment was declined").replace(/\.$/, "");
  const title = bank ? "Your bank payment didn't go through" : "Your payment didn't go through";
  const page = "/guardian/paygira";
  await createNotification(db, {
    orgId: organizationId, recipientType: "guardian", recipientId: Number(guardianId), type: "payment_failed",
    title, body: `${what}: ${amount}. The bill is unpaid, so you can pay it again.`, link: page,
  });
  if (who.email) {
    const base = (process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");
    await sendEmailSafely({
      to: who.email,
      subject: title,
      html: renderCleanEmail({
        title,
        security: "We never ask for your card number, bank account or password by email. Pay only after signing in at managira.com.",
        greeting: who.first_name ? `Hi ${escapeHtml(who.first_name)},` : "Hello,",
        paragraphs: [`Your ${bank ? "bank " : ""}payment of ${escapeHtml(amount)} for ${escapeHtml(what)} didn't go through: ${escapeHtml(reason)}. Nothing was counted toward the bill, so it is still unpaid.`, "You can pay again on your Finance page."],
        cta: { text: "Pay now", url: `${base}${page}` },
        schoolName: who.organization_name || "",
        organizationId,
      }),
      onBehalfOf: organizationId,
    }, "PayGira payment failed");
  }
}

module.exports = { onTheWay, refuseIfOnTheWay, problems, tellFailed, reasonText, isBank, ON_ITS_WAY_DAYS };
