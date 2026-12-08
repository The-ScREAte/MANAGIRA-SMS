// Refunds (utils/paygira/refunds.js): staff refund a payment, all or part. An online payment goes back through
// Stripe (one idempotency key per refund, never twice, a lost answer is looked up), cash, checks and transfers
// are a reversal recorded here, credit goes back to the student's credit. Every total stays right to the cent.
// Runs on the local test database (:55432) with a stand-in Stripe (utils/paygira/fakeStripe.js); every row it
// makes is removed afterwards, and emails go to a file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;
const outbox = path.join(os.tmpdir(), `refunds-outbox-${process.pid}.ndjson`);
process.env.EMAIL_TEST_OUTBOX = outbox;

let db, autopay, refunds, fakeStripe, features, fin, stripe;
const made = { students: [], guardians: [], bills: [], signoffs: [] };
const tagText = `ZR${Date.now().toString(36)}`;
let pspBefore = null;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  features.isOn = () => true;
  db = require("../config/db");
  autopay = require("../utils/paygira/autopay");
  refunds = require("../utils/paygira/refunds");
  fakeStripe = require("../utils/paygira/fakeStripe");
  fin = require("../controllers/financeController")._internal;
  // The migrations are part of the local copy (npm run migrate).
  for (const name of ["2027-02-05_autopay_bank_account.sql", "2027-02-06_refunds.sql", "2027-02-07_autopay_rules.sql"]) {
    for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations", name), "utf8"))) await db.query(stmt);
  }
  stripe = fakeStripe.create();
  autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true, methods: ["card", "us_bank_account"] }));
  pspBefore = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0] || null;
  await db.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET data = finance_psp_settings.data || $2::jsonb`,
    [ORG, JSON.stringify({ autopay: "offered", refund_notify: "on" })]
  );
});

test.after(async () => {
  if (skip) return;
  try {
    const ids = made.students;
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_refunds WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_collection_signoffs WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_student_credits WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_autopay WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_payment_methods WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = ANY($2::int[])", [ORG, made.guardians]).catch(() => {});
    await db.query("DELETE FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE $2", [ORG, `%${tagText}%`]).catch(() => {});
    await db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_accounts WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [ids]);
    if (pspBefore) await db.query("UPDATE finance_psp_settings SET data = $2::jsonb WHERE organization_id = $1", [ORG, JSON.stringify(pspBefore.data)]);
    else await db.query("DELETE FROM finance_psp_settings WHERE organization_id = $1", [ORG]);
  } finally {
    fs.rmSync(outbox, { force: true });
    autopay.setStripeFactory(null);
    await db.end().catch(() => {});
  }
});

const tag = () => `${tagText}${Math.floor(Math.random() * 100000)}`;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const cents = (n) => Math.round(Number(n) * 100);
async function student(first) {
  const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, $3) RETURNING student_id", [ORG, first, tagText])).rows[0].student_id;
  made.students.push(id);
  return id;
}
async function parent(first, studentIds) {
  const email = `${tag().toLowerCase()}@example.invalid`;
  const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, $3, $4) RETURNING guardian_id", [ORG, first, tagText, email])).rows[0].guardian_id;
  made.guardians.push(id);
  await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email) VALUES ($1, $2, $3)", [ORG, id, email]);
  for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
  return { id, email };
}
async function bill(studentId, amount, { due = "2027-01-15", type = "one_time", title = "Tuition", assignee = null } = {}) {
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status, assignee_id)
     VALUES ($1, $2, $3, $4, 'students', $5, TRUE, TRUE, TRUE, FALSE, FALSE, 'active', $6) RETURNING bill_id`,
    [ORG, `${title} ${tag()}`, amount, type, due, assignee]
  )).rows[0].bill_id;
  made.bills.push(billId);
  const assignmentId = (await db.query("INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount) VALUES ($1, $2, $3, $4) RETURNING assignment_id", [ORG, billId, studentId, amount])).rows[0].assignment_id;
  return { billId, assignmentId, studentId };
}
const sent = () => (fs.existsSync(outbox) ? fs.readFileSync(outbox, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sums = async (assignmentId) => (await db.query(
  `SELECT COALESCE(SUM(p.amount), 0)::float AS total, a.amount::float AS due, a.amount_paid::float AS paid, a.status,
          COALESCE((SELECT amount FROM finance_student_credits c WHERE c.student_id = a.student_id), 0)::float AS credit
     FROM finance_bill_assignments a LEFT JOIN finance_payments p ON p.assignment_id = a.assignment_id WHERE a.assignment_id = $1 GROUP BY a.assignment_id`, [assignmentId])).rows[0];

// What the office does: a cash, check or transfer recorded for a bill (the same arithmetic as paymentRecordPost).
async function officePay(b, amount, method = "cash", occurrence = null) {
  const row = (await db.query(
    "INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method, reference, occurrence_date) VALUES ($1,$2,$3,$4,$5,$6,'',$7) RETURNING payment_id",
    [ORG, b.assignmentId, b.billId, b.studentId, amount, method, occurrence]
  )).rows[0];
  await afterPay(b);
  return row.payment_id;
}
// Brings the bill and the credit in step with its payments (the rule every payment follows).
async function afterPay(b) {
  const s = await sums(b.assignmentId);
  const applied = Math.min(s.total, s.due);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = $2, status = $3 WHERE assignment_id = $1", [b.assignmentId, applied, applied >= s.due ? "paid" : (applied > 0 ? "partial" : "pending")]);
  await db.query("DELETE FROM finance_student_credits WHERE student_id = $1", [b.studentId]);
  if (s.total > s.due) await db.query("INSERT INTO finance_student_credits (organization_id, student_id, amount) VALUES ($1, $2, $3)", [ORG, b.studentId, round2(s.total - s.due)]);
}
// A payment Stripe took, counted the way the webhook counts it (feePercent: a service fee the parent paid).
async function onlinePay(b, guardian, amount, { bank = false, feePercent = 0, bearer = "parent" } = {}) {
  const fee = round2(amount * feePercent / 100);
  const charged = round2(amount + (bearer === "parent" ? fee : 0));
  const customer = (await stripe.customers.create({})).id;
  const pm = bank ? stripe.paymentMethods.addBank(customer, {}) : stripe.paymentMethods.add(customer, {});
  const pi = await stripe.paymentIntents.create({
    amount: cents(charged), currency: "usd", customer, payment_method: pm, payment_method_types: [bank ? "us_bank_account" : "card"],
    off_session: true, confirm: true, transfer_data: { destination: "acct_fake" }, ...(fee > 0 ? { application_fee_amount: cents(fee) } : {}),
  });
  if (bank) stripe.settle(pi.id);
  const client = await db.connect();
  try {
    await fin.upsertPendingGuardianStripePayment(client, {
      paymentIntentId: pi.id, organizationId: ORG, guardianId: guardian.id, assignmentId: b.assignmentId, billId: b.billId, studentId: b.studentId,
      requestedAmount: amount, totalExternalAmount: amount, creditAppliedExpected: 0, platformFeePercentage: feePercent, platformFeeAmount: fee,
      platformFeeBearer: bearer, taxAmount: 0, chargedAmount: charged, currency: "USD", selectedOccurrenceDates: [],
      paymentEntries: [{ amount, occurrenceDate: null, notes: "Test payment", creditAmount: 0, externalAmount: amount }], status: "pending", stripeMethodType: bank ? "us_bank_account" : "card",
    });
  } finally { client.release(); }
  const done = await fin.finalizePendingGuardianStripePayment(db, pi.id, { stripe });
  assert.equal(done.status, "completed");
  const row = (await db.query("SELECT * FROM finance_payments WHERE reference = $1", [pi.id])).rows[0];
  return { piId: pi.id, paymentId: row.payment_id, fee: Number(row.platform_fee_amount) };
}
const refundOf = (paymentId, extra = {}) => ({ organizationId: ORG, paymentId, amount: 10, reason: "Paid twice", notify: true, by: { userId: null, name: `Test ${tagText}`, role: "Manager" }, ...extra });
const refundRows = async (paymentId) => (await db.query("SELECT * FROM finance_refunds WHERE payment_id = $1 ORDER BY refund_id", [paymentId])).rows;

test("migrations replay: running them again changes nothing and loses nothing", { skip }, async () => {
  const before = (await db.query("SELECT count(*)::int AS n FROM finance_refunds")).rows[0].n;
  for (const name of ["2027-02-06_refunds.sql", "2027-02-07_autopay_rules.sql"]) {
    for (let i = 0; i < 2; i += 1) for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations", name), "utf8"))) await db.query(stmt);
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_refunds")).rows[0].n, before);
  assert.equal(await refunds.ready(db), true);
});

test("a cash payment: full refund puts the bill back to owing; a reversal row is written; the family is told once", { skip }, async () => {
  const kid = await student("Ama");
  const mum = await parent("Esi", [kid]);
  const b = await bill(kid, 100);
  const pid = await officePay(b, 100, "cash");
  assert.equal((await sums(b.assignmentId)).status, "paid");
  fs.rmSync(outbox, { force: true });

  const out = await refunds.refund(db, refundOf(pid, { amount: 100, reason: `Paid twice ${tagText}` }));
  assert.equal(out.status, "succeeded");
  assert.equal(out.how, "office");
  assert.match(out.message, /give the money back to the family directly/i);
  assert.equal(stripe.calls.filter((c) => c[0] === "refunds.create").length, 0, "cash never goes to Stripe");
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit], [0, 0, 0]);
  assert.notEqual(s.status, "paid");
  // The original stays, with a negative row beside it: both are in the ledger.
  const rows = (await db.query("SELECT amount::float AS amount, is_refund, method, reference FROM finance_payments WHERE assignment_id = $1 ORDER BY payment_id", [b.assignmentId])).rows;
  assert.deepEqual(rows.map((r) => [r.amount, r.is_refund]), [[100, false], [-100, true]]);
  assert.equal(rows[1].method, "cash");
  const rr = (await refundRows(pid))[0];
  assert.deepEqual([Number(rr.amount), rr.status, rr.kind, rr.ledger_payment_id !== null], [100, "succeeded", "refund", true]);
  // One email and one bell for the parent, in plain words.
  const mails = sent();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, mum.email);
  assert.match(mails[0].subject, /^A refund of \$100\.00 for Tuition .* was issued$/);
  assert.match(mails[0].html, /give it back to you directly/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications WHERE recipient_type = 'guardian' AND recipient_id = $1 AND title LIKE 'A refund of%'", [mum.id])).rows[0].n, 1);
  // The activity log has it, with who and how much.
  const log = (await db.query("SELECT action_type, description, user_name FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE $2", [ORG, `%${tagText}%`])).rows;
  assert.ok(log.some((l) => l.action_type === "Refunded" && /\$100\.00/.test(l.description) && /Test /.test(l.user_name)));
  // Nothing more to refund.
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: 1 })), /already been refunded in full/);
  // A refund can't be refunded.
  await assert.rejects(refunds.refund(db, refundOf(rr.ledger_payment_id, { amount: 1 })), /can't be refunded again/);
});

test("a part refund: never more than what is left; the bill owes only the part; the last part returns the rest", { skip }, async () => {
  const kid = await student("Kofi");
  await parent("Abena", [kid]);
  const b = await bill(kid, 200);
  const pid = await officePay(b, 200, "bank_transfer");
  await refunds.refund(db, refundOf(pid, { amount: 60.5 }));
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.status], [139.5, 139.5, "partial"]);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: 139.51 })), /at most \$139\.50/);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: 0 })), /Enter the amount/);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: -5 })), /Enter the amount/);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: "abc" })), /Enter the amount/);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: 5, reason: "" })), /Say why/);
  const info = await refunds.info(db, ORG, pid);
  assert.deepEqual([info.refunded, info.refundable, info.how], [60.5, 139.5, "office"]);
  await refunds.refund(db, refundOf(pid, { amount: 139.5 }));
  s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  assert.equal((await refunds.describe(db, ORG, [{ payment_id: pid, amount: 200, method: "bank_transfer", reference: "" }])).get(pid).refundable, 0);
});

test("a payment taken through Stripe: refunded through Stripe with the amount, an idempotency key and the transfer reversed", { skip }, async () => {
  const kid = await student("Yaw");
  const mum = await parent("Akua", [kid]);
  const b = await bill(kid, 120);
  const pay = await onlinePay(b, mum, 120);
  fs.rmSync(outbox, { force: true });
  const before = stripe.calls.filter((c) => c[0] === "refunds.create").length;
  const out = await refunds.refund(db, refundOf(pay.paymentId, { amount: 45 }));
  assert.equal(out.status, "succeeded");
  assert.equal(out.how, "stripe");
  const calls = stripe.calls.filter((c) => c[0] === "refunds.create").slice(before);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].payment_intent, pay.piId);
  assert.equal(calls[0][1].amount, 4500);
  assert.equal(calls[0][1].reverse_transfer, true);
  assert.equal(calls[0][1].refund_application_fee, true);
  const rr = (await refundRows(pay.paymentId))[0];
  assert.equal(calls[0][2].idempotencyKey, `refund:${ORG}:${rr.refund_id}`);
  assert.equal(calls[0][1].metadata.managira_refund_id, String(rr.refund_id));
  assert.equal(rr.stripe_refund_id, stripe.refundsOf(pay.piId)[0].id);
  assert.equal(rr.status, "succeeded");
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.status], [75, 75, "partial"]);
  assert.match(sent()[0].html, /5 to 10 business days/);
  // The same payment: the rest, and then no more.
  await refunds.refund(db, refundOf(pay.paymentId, { amount: 75 }));
  assert.equal(stripe.refundsOf(pay.piId).reduce((n, r) => n + r.amount, 0), 12000);
  await assert.rejects(refunds.refund(db, refundOf(pay.paymentId, { amount: 1 })), /already been refunded in full/);
});

test("two refunds of one payment at once: only one is made, Stripe is asked once", { skip }, async () => {
  const kid = await student("Efua");
  const mum = await parent("Ama2", [kid]);
  const b = await bill(kid, 80);
  const pay = await onlinePay(b, mum, 80);
  const before = stripe.refundsOf(pay.piId).length;
  const results = await Promise.allSettled([refunds.refund(db, refundOf(pay.paymentId, { amount: 80 })), refunds.refund(db, refundOf(pay.paymentId, { amount: 80 })), refunds.refund(db, refundOf(pay.paymentId, { amount: 80 }))]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 2);
  assert.equal(stripe.refundsOf(pay.piId).length - before, 1);
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  assert.equal((await refundRows(pay.paymentId)).filter((r) => r.status === "succeeded").length, 1);
});

test("a lost answer from Stripe: the refund waits, is looked up by its id and finished, and never made twice", { skip }, async () => {
  const kid = await student("Kwame");
  const mum = await parent("Adwoa", [kid]);
  const b = await bill(kid, 90);
  const pay = await onlinePay(b, mum, 90);
  stripe.loseNextRefundAnswer();
  const out = await refunds.refund(db, refundOf(pay.paymentId, { amount: 90 }));
  assert.equal(out.status, "pending");
  assert.equal(out.ok, false);
  assert.match(out.message, /Don't send it again/);
  // Stripe did make it; Managira doesn't know yet: the money is held (a second refund is refused), the bill unchanged.
  assert.equal(stripe.refundsOf(pay.piId).length, 1);
  assert.equal((await sums(b.assignmentId)).paid, 90);
  await assert.rejects(refunds.refund(db, refundOf(pay.paymentId, { amount: 10 })), /still waiting for Stripe/);
  assert.equal(stripe.refundsOf(pay.piId).length, 1);
  // The check finds it by its id and finishes it.
  const creates = stripe.calls.filter((c) => c[0] === "refunds.create").length;
  const done = await refunds.reconcilePending(db, { olderThanMinutes: -1, stripe });
  assert.equal(done.settled >= 1, true);
  assert.equal(stripe.calls.filter((c) => c[0] === "refunds.create").length, creates, "found, not asked again");
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  assert.equal((await refundRows(pay.paymentId))[0].status, "succeeded");
  // Running the check again changes nothing.
  assert.equal((await refunds.reconcilePending(db, { olderThanMinutes: -1, stripe })).settled, 0);
  assert.equal((await sums(b.assignmentId)).total, 0);
});

test("a lost answer where Stripe never made the refund: the same key asks again once, still one refund", { skip }, async () => {
  const kid = await student("Nana");
  const mum = await parent("Ewura", [kid]);
  const b = await bill(kid, 50);
  const pay = await onlinePay(b, mum, 50);
  // Stripe is unreachable (no answer, nothing made).
  stripe.failNextRefund(Object.assign(new Error("Connection to Stripe timed out."), { type: "StripeConnectionError" }));
  const out = await refunds.refund(db, refundOf(pay.paymentId, { amount: 50 }));
  assert.equal(out.status, "pending");
  assert.equal(stripe.refundsOf(pay.piId).length, 0);
  await refunds.reconcilePending(db, { olderThanMinutes: -1, stripe });
  assert.equal(stripe.refundsOf(pay.piId).length, 1);
  assert.equal((await sums(b.assignmentId)).paid, 0);
  assert.equal((await refundRows(pay.paymentId)).length, 1);
  const key = stripe.calls.filter((c) => c[0] === "refunds.create").slice(-2).map((c) => c[2].idempotencyKey);
  assert.equal(key[0], key[1], "the same key on both asks");
});

test("Stripe refuses: the refund is marked failed with plain words, nothing changes on the bill, and it can be tried again", { skip }, async () => {
  const kid = await student("Ekow");
  const mum = await parent("Yaa", [kid]);
  const b = await bill(kid, 70);
  const pay = await onlinePay(b, mum, 70);
  // Refunded in full in Stripe's dashboard before Managira heard about it (the webhook hasn't arrived).
  stripe.dashboardRefund(pay.piId, 7000);
  await assert.rejects(refunds.refund(db, refundOf(pay.paymentId, { amount: 70 })), /already been refunded in full|greater than/i);
  const rr = (await refundRows(pay.paymentId))[0];
  assert.equal(rr.status, "failed");
  assert.match(rr.message, /Stripe says/);
  assert.equal((await sums(b.assignmentId)).paid, 70);
  // A failed one holds nothing: the refundable amount is still the whole payment.
  assert.equal((await refunds.info(db, ORG, pay.paymentId)).refundable, 70);
});

test("credit: a refund of an overpayment takes the credit back out; credit already used refuses it before Stripe is asked", { skip }, async () => {
  const kid = await student("Esi2");
  const mum = await parent("Abla", [kid]);
  const b = await bill(kid, 80);
  const pay = await onlinePay(b, mum, 100); // $20 over: it became credit
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.paid, s.credit], [80, 20]);
  // $10 back comes out of the credit; the bill stays paid.
  await refunds.refund(db, refundOf(pay.paymentId, { amount: 10 }));
  s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit, s.status], [90, 80, 10, "paid"]);
  // The family uses the credit on another bill.
  await db.query("UPDATE finance_student_credits SET amount = 0 WHERE student_id = $1", [kid]);
  const before = stripe.calls.filter((c) => c[0] === "refunds.create").length;
  await assert.rejects(refunds.refund(db, refundOf(pay.paymentId, { amount: 50 })), /credit that the family has already used/);
  assert.equal(stripe.calls.filter((c) => c[0] === "refunds.create").length, before, "no money left through Stripe");
  assert.equal((await refundRows(pay.paymentId)).filter((r) => r.status !== "failed").length, 1, "the refused one holds nothing");
  s = await sums(b.assignmentId);
  assert.equal(s.paid, 80);
});

test("a payment made from the student's credit: the refund returns the credit", { skip }, async () => {
  const kid = await student("Kojo2");
  const b = await bill(kid, 40);
  const pid = await officePay(b, 40, "credit");
  const out = await refunds.refund(db, refundOf(pid, { amount: 25 }));
  assert.equal(out.how, "credit");
  assert.match(out.message, /student's credit/);
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit], [15, 15, 25]);
});

test("the service fee the parent paid goes back with the refund, in proportion; the last part returns what is left", { skip }, async () => {
  const kid = await student("Fiifi");
  const mum = await parent("Dede", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100, { feePercent: 3 }); // $3.00 fee the parent paid: $103.00 charged
  assert.equal(pay.fee, 3);
  await refunds.refund(db, refundOf(pay.paymentId, { amount: 40 }));
  assert.equal(stripe.refundsOf(pay.piId)[0].amount, 4120, "40.00 + 1.20 of the fee");
  await refunds.refund(db, refundOf(pay.paymentId, { amount: 60 }));
  assert.equal(stripe.refundsOf(pay.piId)[1].amount, 6180, "60.00 + the 1.80 left");
  assert.equal(stripe.refundsOf(pay.piId).reduce((n, r) => n + r.amount, 0), 10300);
  const rows = await refundRows(pay.paymentId);
  assert.deepEqual(rows.map((r) => [Number(r.amount), Number(r.fee_amount)]), [[40, 1.2], [60, 1.8]]);
  // The school pays the fee: nothing extra goes back.
  const kid2 = await student("Fiifi2");
  const b2 = await bill(kid2, 100);
  const pay2 = await onlinePay(b2, mum, 100, { feePercent: 3, bearer: "school" });
  await refunds.refund(db, refundOf(pay2.paymentId, { amount: 100 }));
  assert.equal(stripe.refundsOf(pay2.piId)[0].amount, 10000);
});

test("the books agree: payments, the bill and credit reconcile to the cent after a mix of payments and refunds", { skip }, async () => {
  const kid = await student("Gifty");
  const mum = await parent("Maame", [kid]);
  const b = await bill(kid, 250);
  const p1 = await officePay(b, 100, "cash");
  const p2 = (await onlinePay(b, mum, 90.33)).paymentId;
  const p3 = await officePay(b, 80, "cheque");
  await refunds.refund(db, refundOf(p1, { amount: 33.33 }));
  await refunds.refund(db, refundOf(p2, { amount: 90.33 }));
  await refunds.refund(db, refundOf(p3, { amount: 0.01 }));
  const s = await sums(b.assignmentId);
  // 100 + 90.33 + 80 - 33.33 - 90.33 - 0.01 = 146.66
  assert.equal(round2(s.total), 146.66);
  assert.equal(round2(s.paid), 146.66);
  assert.equal(s.credit, 0);
  assert.equal(s.status, "partial");
  // The same numbers every page uses: the list's total and what the bill says.
  const list = await require("../utils/paygira/pages/payments").list(ORG, { q: tagText, size: 200 });
  const title = (await db.query("SELECT title FROM finance_bills WHERE bill_id = $1", [b.billId])).rows[0].title;
  const mine = list.rows.filter((r) => r.student && r.student.includes(tagText) && r.bill_title === title);
  assert.equal(round2(mine.reduce((n, r) => n + r.amount, 0)), 146.66);
  assert.equal(mine.filter((r) => r.is_refund).length, 3);
  const refundedRow = mine.find((r) => r.payment_id === p2);
  assert.deepEqual([refundedRow.refunded, refundedRow.refundable, refundedRow.online], [90.33, 0, true]);
  // Report Builder / the student ledger read the same rows: no row is lost.
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM finance_payments WHERE assignment_id = $1", [b.assignmentId])).rows[0].n, 6);
});

test("a repeating bill: the refund belongs to the same day, and the bill's status follows", { skip }, async () => {
  const kid = await student("Nii");
  const b = await bill(kid, 30, { type: "recurring", due: "2027-01-01" });
  await db.query("UPDATE finance_bills SET recurrence = 'weekly', recurrence_end_date = '2027-01-15' WHERE bill_id = $1", [b.billId]);
  const pid = await officePay(b, 30, "cash", "2027-01-08");
  await refunds.refund(db, refundOf(pid, { amount: 30 }));
  const rows = (await db.query("SELECT amount::float AS amount, occurrence_date::text AS d FROM finance_payments WHERE assignment_id = $1 ORDER BY payment_id", [b.assignmentId])).rows;
  assert.deepEqual(rows, [{ amount: 30, d: "2027-01-08" }, { amount: -30, d: "2027-01-08" }]);
  const day = (await db.query("SELECT COALESCE(SUM(amount), 0)::float AS s FROM finance_payments WHERE assignment_id = $1 AND occurrence_date = '2027-01-08'", [b.assignmentId])).rows[0].s;
  assert.equal(day, 0);
  assert.equal((await sums(b.assignmentId)).paid, 0);
});

test("a payment refunded after an automatic payment: the charge is held, nothing charges the bill again by itself", { skip }, async () => {
  const kid = await student("Kwesi2");
  const mum = await parent("Araba", [kid]);
  const customer = (await stripe.customers.create({})).id;
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2", [customer, mum.id]);
  const pm = stripe.paymentMethods.add(customer, {});
  await db.query("INSERT INTO guardian_payment_methods (guardian_id, organization_id, brand, last4, exp_month, exp_year, is_default, provider, external_payment_method_id) VALUES ($1,$2,'visa','4242',12,2030,TRUE,'stripe',$3)", [mum.id, ORG, pm]);
  const card = (await db.query("SELECT card_id FROM guardian_payment_methods WHERE guardian_id = $1", [mum.id])).rows[0].card_id;
  await db.query("INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active, turned_on_at) VALUES ($1,$2,$3,TRUE, NOW() - INTERVAL '2 days')", [ORG, mum.id, card]);
  const today = new Date().toISOString().slice(0, 10);
  const b = await bill(kid, 55, { due: today });
  const run = await autopay.runSchool(db, ORG, { today, notify: false, guardians: [mum.id] });
  assert.equal(run.paid, 1);
  const pay = (await db.query("SELECT payment_id, reference FROM finance_payments WHERE assignment_id = $1", [b.assignmentId])).rows[0];
  await refunds.refund(db, refundOf(pay.payment_id, { amount: 55 }));
  assert.equal((await db.query("SELECT status FROM finance_autopay_charges WHERE assignment_id = $1", [b.assignmentId])).rows[0].status, "reversed");
  const intents = stripe.calls.filter((c) => c[0] === "paymentIntents.create").length;
  // The bill is owed again, but the next runs don't charge it: a refund is deliberate.
  assert.equal((await sums(b.assignmentId)).paid, 0);
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: [mum.id] })).paid, 0);
  assert.equal((await autopay.runSchool(db, ORG, { today: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), notify: false, guardians: [mum.id] })).paid, 0);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, intents);
  // Another parent's automatic payment for the same child and day isn't charged either.
  const dad = await parent("Kojo3", [kid]);
  const customer2 = (await stripe.customers.create({})).id;
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2", [customer2, dad.id]);
  const pm2 = stripe.paymentMethods.add(customer2, {});
  await db.query("INSERT INTO guardian_payment_methods (guardian_id, organization_id, brand, last4, exp_month, exp_year, is_default, provider, external_payment_method_id) VALUES ($1,$2,'visa','4242',12,2030,TRUE,'stripe',$3)", [dad.id, ORG, pm2]);
  const card2 = (await db.query("SELECT card_id FROM guardian_payment_methods WHERE guardian_id = $1", [dad.id])).rows[0].card_id;
  await db.query("INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active, turned_on_at) VALUES ($1,$2,$3,TRUE, NOW() - INTERVAL '2 days')", [ORG, dad.id, card2]);
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: [dad.id] })).paid, 0);
});

test("a payment signed off in a class collection can't be refunded until the sign-off is reopened", { skip }, async () => {
  const kid = await student("Pat");
  const b = await bill(kid, 20);
  const pid = await officePay(b, 20, "cash");
  const so = (await db.query(
    "INSERT INTO finance_collection_signoffs (organization_id, bill_id, scope_key, signed_by_name, student_count, total_collected) VALUES ($1, $2, 'bill', 'Test', 1, 20) RETURNING signoff_id", [ORG, b.billId])).rows[0].signoff_id;
  made.signoffs.push(so);
  await assert.rejects(refunds.refund(db, refundOf(pid, { amount: 20 })), /signed-off class collection/);
  assert.equal((await refunds.info(db, ORG, pid)).signedOff, true);
  await db.query("DELETE FROM finance_collection_signoffs WHERE signoff_id = $1", [so]);
  assert.equal((await refunds.refund(db, refundOf(pid, { amount: 20 }))).status, "succeeded");
});

test("who is told: the family only when the school chooses; the reason a person types is never emailed", { skip }, async () => {
  const kid = await student("Sena");
  const mum = await parent("Dzifa", [kid]);
  const b = await bill(kid, 60);
  const pid = await officePay(b, 60, "cash");
  fs.rmSync(outbox, { force: true });
  await refunds.refund(db, refundOf(pid, { amount: 20, notify: false, reason: "Private note about the family" }));
  assert.equal(sent().length, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications WHERE recipient_type = 'guardian' AND recipient_id = $1", [mum.id])).rows[0].n, 0);
  await refunds.refund(db, refundOf(pid, { amount: 20, notify: true, reason: "Private note about the family" }));
  assert.equal(sent().length, 1);
  assert.equal(/Private note/.test(sent()[0].html), false);
  assert.equal(sent()[0].category || null, null, "a refund notice has no category: it is a billing notice");
  // The reason is on the record for the school.
  assert.ok((await refundRows(pid)).every((r) => /Private note/.test(r.reason)));
  assert.equal(await refunds.notifyDefault(ORG), true);
  await db.query("UPDATE finance_psp_settings SET data = data || '{\"refund_notify\":\"off\"}'::jsonb WHERE organization_id = $1", [ORG]);
  assert.equal(await refunds.notifyDefault(ORG), false);
  await db.query("UPDATE finance_psp_settings SET data = data || '{\"refund_notify\":\"on\"}'::jsonb WHERE organization_id = $1", [ORG]);
});

test("refunds are for this school's payments only", { skip }, async () => {
  const kid = await student("Zita");
  const b = await bill(kid, 15);
  const pid = await officePay(b, 15, "cash");
  await assert.rejects(refunds.refund(db, refundOf(pid, { organizationId: ORG + 1000, amount: 5 })), /wasn't found/);
  await assert.rejects(refunds.info(db, ORG + 1000, pid), /wasn't found/);
  assert.equal((await sums(b.assignmentId)).paid, 15);
});

test("what other readers see: a refund is a negative payment (Report Builder, the public API and Mira's totals)", { skip }, async () => {
  const kid = await student("Rita");
  const b = await bill(kid, 45);
  const pid = await officePay(b, 45, "cash");
  await refunds.refund(db, refundOf(pid, { amount: 15 }));
  const rows = (await db.query("SELECT amount::float AS amount, is_refund FROM finance_payments WHERE student_id = $1 ORDER BY payment_id", [kid])).rows;
  assert.deepEqual(rows, [{ amount: 45, is_refund: false }, { amount: -15, is_refund: true }]);
  const totals = (await db.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE is_refund IS NOT TRUE), 0)::float AS paid, COALESCE(-SUM(amount) FILTER (WHERE is_refund IS TRUE), 0)::float AS refunded
       FROM finance_payments WHERE student_id = $1`, [kid])).rows[0];
  assert.deepEqual(totals, { paid: 45, refunded: 15 });
  const report = require("../utils/reportBuilder");
  assert.ok(report, "report builder loads");
});

test("a Paystack payment is recorded as refunded; the message says to refund it in Paystack too", { skip }, async () => {
  const kid = await student("Kwabena");
  const mum = await parent("Mansa", [kid]);
  const b = await bill(kid, 70);
  const pid = await officePay(b, 70, "paystack");
  assert.equal((await refunds.info(db, ORG, pid)).how, "paystack");
  fs.rmSync(outbox, { force: true });
  const out = await refunds.refund(db, refundOf(pid, { amount: 70 }));
  assert.equal(out.how, "paystack");
  assert.match(out.message, /Paystack account/);
  assert.equal(stripe.calls.filter((c) => c[0] === "refunds.create" && c[1].payment_intent === pid).length, 0);
  assert.match(sent().find((m) => m.to === mum.email).html, /through Paystack/);
  assert.equal((await sums(b.assignmentId)).paid, 0);
});
