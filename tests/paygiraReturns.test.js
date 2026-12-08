// Money that goes back without a person pressing Refund (utils/paygira/refunds.js, Stripe's webhook in
// controllers/financeController.js): a bank debit sent back AFTER it was counted as paid, a dispute (and
// the school winning it), and a refund made in Stripe's own dashboard. Each reverses the payment once (by
// the event, the payment and the dispute / refund it names), the bill is owed again (an overpayment is taken
// out of credit), and the family and the school are told. Runs on the local test database (:55432) with a
// stand-in Stripe; every row it makes is removed afterwards, and emails go to a file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;
const SECRET = "whsec_localfake";
const outbox = path.join(os.tmpdir(), `returns-outbox-${process.pid}.ndjson`);
process.env.EMAIL_TEST_OUTBOX = outbox;

let db, autopay, refunds, fakeStripe, features, fin, stripe, realIsOn;
const made = { students: [], guardians: [], bills: [] };
const tagText = `ZW${Date.now().toString(36)}`;
let pspBefore = null;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  realIsOn = features.isOn;
  features.isOn = () => true;
  db = require("../config/db");
  autopay = require("../utils/paygira/autopay");
  refunds = require("../utils/paygira/refunds");
  fakeStripe = require("../utils/paygira/fakeStripe");
  fin = require("../controllers/financeController");
  for (const name of ["2027-02-05_autopay_bank_account.sql", "2027-02-06_refunds.sql", "2027-02-07_autopay_rules.sql"]) {
    for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations", name), "utf8"))) await db.query(stmt);
  }
  // The webhook reads Stripe through the platform's client: the shared stand-in.
  stripe = fakeStripe.shared();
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
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_student_credits WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM notifications WHERE organization_id = $1 AND (body LIKE $2 OR recipient_type = 'guardian' AND recipient_id = ANY($3::int[]))", [ORG, `%${tagText}%`, made.guardians]).catch(() => {});
    await db.query("DELETE FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE $2", [ORG, `%${tagText}%`]).catch(() => {});
    await db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_accounts WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [ids]);
    if (pspBefore) await db.query("UPDATE finance_psp_settings SET data = $2::jsonb WHERE organization_id = $1", [ORG, JSON.stringify(pspBefore.data)]);
    else await db.query("DELETE FROM finance_psp_settings WHERE organization_id = $1", [ORG]);
  } finally {
    features.isOn = realIsOn;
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
async function bill(studentId, amount, due = "2027-01-15") {
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status)
     VALUES ($1, $2, $3, 'one_time', 'students', $4, TRUE, TRUE, TRUE, FALSE, FALSE, 'active') RETURNING bill_id`,
    [ORG, `Tuition ${tag()}`, amount, due]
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
async function officePay(b, amount, method = "cash") {
  const row = (await db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method, reference) VALUES ($1,$2,$3,$4,$5,$6,'') RETURNING payment_id", [ORG, b.assignmentId, b.billId, b.studentId, amount, method])).rows[0];
  const s = await sums(b.assignmentId);
  const applied = Math.min(s.total, s.due);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = $2, status = $3 WHERE assignment_id = $1", [b.assignmentId, applied, applied >= s.due ? "paid" : "partial"]);
  await db.query("DELETE FROM finance_student_credits WHERE student_id = $1", [b.studentId]);
  if (s.total > s.due) await db.query("INSERT INTO finance_student_credits (organization_id, student_id, amount) VALUES ($1, $2, $3)", [ORG, b.studentId, round2(s.total - s.due)]);
  return row.payment_id;
}
async function onlinePay(b, guardian, amount, { bank = false, feePercent = 0 } = {}) {
  const fee = round2(amount * feePercent / 100);
  const charged = round2(amount + fee);
  const customer = (await stripe.customers.create({})).id;
  const pm = bank ? stripe.paymentMethods.addBank(customer, {}) : stripe.paymentMethods.add(customer, {});
  const pi = await stripe.paymentIntents.create({
    amount: cents(charged), currency: "usd", customer, payment_method: pm, payment_method_types: [bank ? "us_bank_account" : "card"],
    off_session: true, confirm: true, transfer_data: { destination: "acct_fake" }, ...(fee > 0 ? { application_fee_amount: cents(fee) } : {}),
  });
  if (bank) stripe.settle(pi.id);
  const client = await db.connect();
  try {
    await fin._internal.upsertPendingGuardianStripePayment(client, {
      paymentIntentId: pi.id, organizationId: ORG, guardianId: guardian.id, assignmentId: b.assignmentId, billId: b.billId, studentId: b.studentId,
      requestedAmount: amount, totalExternalAmount: amount, creditAppliedExpected: 0, platformFeePercentage: feePercent, platformFeeAmount: fee,
      platformFeeBearer: "parent", taxAmount: 0, chargedAmount: charged, currency: "USD", selectedOccurrenceDates: [],
      paymentEntries: [{ amount, occurrenceDate: null, notes: "Test payment", creditAmount: 0, externalAmount: amount }], status: "pending", stripeMethodType: bank ? "us_bank_account" : "card",
    });
  } finally { client.release(); }
  assert.equal((await fin._internal.finalizePendingGuardianStripePayment(db, pi.id, { stripe })).status, "completed");
  const row = (await db.query("SELECT payment_id FROM finance_payments WHERE reference = $1", [pi.id])).rows[0];
  return { piId: pi.id, paymentId: row.payment_id };
}
// Stripe's event arrives at the real webhook route handler, signed.
async function webhook(event) {
  const { payload, header } = stripe.signedBody(event, SECRET);
  const out = { status: 200, body: null };
  const res = { status(code) { out.status = code; return res; }, json(body) { out.body = body; return res; }, send(text) { out.body = text; return res; } };
  await fin.financeStripeWebhookPost({ headers: { "stripe-signature": header }, body: Buffer.from(payload) }, res, db);
  return out;
}
const reversals = async (paymentId) => (await db.query("SELECT * FROM finance_refunds WHERE payment_id = $1 ORDER BY refund_id", [paymentId])).rows;
const bell = async (guardianId) => (await db.query("SELECT title FROM notifications WHERE recipient_type = 'guardian' AND recipient_id = $1 ORDER BY 1", [guardianId])).rows.map((r) => r.title);

test("a bank debit sent back after it was counted: the payment is taken back once, the bill is owed again, both sides are told", { skip }, async () => {
  const kid = await student("Ama");
  const mum = await parent("Esi", [kid]);
  const b = await bill(kid, 150);
  const pay = await onlinePay(b, mum, 150, { bank: true });
  assert.equal((await sums(b.assignmentId)).status, "paid");
  fs.rmSync(outbox, { force: true });

  stripe.fail(pay.piId, "The bank returned the payment: insufficient funds (R01).");
  const event = stripe.eventFor(pay.piId, "payment_intent.payment_failed");
  assert.equal((await webhook(event)).status, 200);
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit], [0, 0, 0]);
  assert.notEqual(s.status, "paid");
  const rows = await reversals(pay.paymentId);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].status, Number(rows[0].amount), rows[0].stripe_event_id, rows[0].external_key], ["returned", "succeeded", 150, event.id, `return:${pay.piId}:${pay.paymentId}`]);
  assert.match(rows[0].reason, /didn't have enough money/);
  // The parent's page lists it like any bank payment that didn't clear.
  assert.equal((await db.query("SELECT status FROM finance_pending_stripe_payments WHERE payment_intent_id = $1", [pay.piId])).rows[0].status, "failed");
  assert.equal((await require("../utils/paygira/bankPayments").problems(db, ORG, mum.id)).length, 1);
  // The parent: one plain email and one bell.
  const mails = sent();
  const toParent = mails.filter((m) => m.to === mum.email);
  assert.equal(toParent.length, 1);
  assert.equal(toParent[0].subject, "Your bank sent back a payment of $150.00");
  assert.match(toParent[0].html, /The bill is owed again/);
  assert.deepEqual(await bell(mum.id), ["Your bank sent back a payment of $150.00"]);
  // The school: a bell for the people who correct payments.
  assert.ok((await db.query("SELECT 1 FROM notifications WHERE organization_id = $1 AND type = 'paygira' AND title = 'A bank payment of $150.00 was sent back' AND created_at > NOW() - INTERVAL '1 minute'", [ORG])).rows.length >= 1);
  // The activity log.
  assert.ok((await db.query("SELECT 1 FROM organization_activity_logs WHERE organization_id = $1 AND action_type = 'Payment sent back' AND description LIKE $2", [ORG, `%${tagText}%`])).rows.length >= 1);

  // The same event again, and a different event about the same payment: nothing is reversed a second time.
  const before = sent().length;
  assert.equal((await webhook(event)).status, 200);
  assert.equal((await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"))).status, 200);
  assert.equal((await reversals(pay.paymentId)).length, 1);
  s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  assert.equal(sent().length, before, "nobody is told twice");
});

test("a failure that is only an old attempt's (the payment has since succeeded) changes nothing", { skip }, async () => {
  const kid = await student("Kofi");
  const mum = await parent("Abena", [kid]);
  const b = await bill(kid, 70);
  const pay = await onlinePay(b, mum, 70);
  const out = await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"));
  assert.equal(out.status, 200);
  assert.equal((await reversals(pay.paymentId)).length, 0);
  assert.equal((await sums(b.assignmentId)).paid, 70);
});

test("with refunds off for the school, a late return changes nothing (as before)", { skip }, async () => {
  const kid = await student("Yaw");
  const mum = await parent("Akua", [kid]);
  const b = await bill(kid, 40);
  const pay = await onlinePay(b, mum, 40, { bank: true });
  stripe.fail(pay.piId, "The bank returned the payment.");
  features.isOn = (key) => key !== "paygira_refunds";
  try {
    assert.equal((await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"))).status, 200);
    assert.equal((await webhook(stripe.dispute(pay.piId))).status, 200);
  } finally { features.isOn = () => true; }
  assert.equal((await reversals(pay.paymentId)).length, 0);
  assert.equal((await sums(b.assignmentId)).paid, 40);
});

test("returned after the bill was paid another way: it stays paid and the extra comes out of credit; credit already used is recorded, never negative", { skip }, async () => {
  const kid = await student("Efua");
  const mum = await parent("Ama2", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100, { bank: true });
  await officePay(b, 100, "cash"); // paid again by cash: $100 of credit
  assert.deepEqual([(await sums(b.assignmentId)).paid, (await sums(b.assignmentId)).credit], [100, 100]);
  stripe.fail(pay.piId, "Returned (R01) insufficient funds");
  await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"));
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit, s.status], [100, 100, 0, "paid"]);

  // The same, but the family already used that credit elsewhere: the shortfall is recorded, credit stays at zero.
  const kid2 = await student("Esi3");
  const b2 = await bill(kid2, 100);
  const pay2 = await onlinePay(b2, mum, 100, { bank: true });
  await officePay(b2, 100, "cash");
  await db.query("DELETE FROM finance_student_credits WHERE student_id = $1", [kid2]);
  stripe.fail(pay2.piId, "Returned (R01) insufficient funds");
  await webhook(stripe.eventFor(pay2.piId, "payment_intent.payment_failed"));
  s = await sums(b2.assignmentId);
  assert.deepEqual([s.total, s.paid, s.credit], [100, 100, 0]);
  const row = (await reversals(pay2.paymentId))[0];
  assert.equal(Number(row.credit_shortfall), 100);
  assert.ok((await db.query("SELECT 1 FROM organization_activity_logs WHERE organization_id = $1 AND description LIKE $2 AND changed_fields::text LIKE '%couldn''t be taken back%'", [ORG, `%${tagText}%`])).rows.length >= 1);
});

test("an automatic payment sent back is tried again by the usual rules; one the bank says to stop is not", { skip }, async () => {
  // The school's own day (school 63 is a United States school), not the UTC day.
  const schoolDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));
  const today = schoolDay();
  const plus3 = schoolDay(3);
  const kid = await student("Kwame");
  const mum = await parent("Adwoa", [kid]);
  const b = await bill(kid, 60, today);
  const pay = await onlinePay(b, mum, 60, { bank: true });
  await db.query(
    "INSERT INTO finance_autopay_charges (organization_id, guardian_id, assignment_id, bill_id, student_id, due_on, amount, status, payment_intent_id, method_type) VALUES ($1,$2,$3,$4,$5,$6,60,'paid',$7,'us_bank_account')",
    [ORG, mum.id, b.assignmentId, b.billId, kid, today, pay.piId]
  );
  stripe.fail(pay.piId, "Returned (R01) insufficient funds");
  await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"));
  const c = (await db.query("SELECT status, next_try_on::text AS next, message FROM finance_autopay_charges WHERE assignment_id = $1", [b.assignmentId])).rows[0];
  assert.equal(c.status, "failed");
  assert.equal(c.next, plus3);
  assert.match(c.message, /enough money/);
  assert.notEqual((await sums(b.assignmentId)).status, "paid");

  const kid2 = await student("Kwame2");
  const b2 = await bill(kid2, 60, today);
  const pay2 = await onlinePay(b2, mum, 60, { bank: true });
  await db.query(
    "INSERT INTO finance_autopay_charges (organization_id, guardian_id, assignment_id, bill_id, student_id, due_on, amount, status, payment_intent_id, method_type) VALUES ($1,$2,$3,$4,$5,$6,60,'paid',$7,'us_bank_account')",
    [ORG, mum.id, b2.assignmentId, b2.billId, kid2, today, pay2.piId]
  );
  stripe.fail(pay2.piId, "The bank account is closed (R02).");
  await webhook(stripe.eventFor(pay2.piId, "payment_intent.payment_failed"));
  assert.ok(String((await db.query("SELECT next_try_on::text AS n FROM finance_autopay_charges WHERE assignment_id = $1", [b2.assignmentId])).rows[0].n).startsWith("9999"));
});

test("a dispute takes the payment back at once, a warning does not, winning counts it again, and nothing happens twice", { skip }, async () => {
  const kid = await student("Nana");
  const mum = await parent("Ewura", [kid]);
  const b = await bill(kid, 90);
  const pay = await onlinePay(b, mum, 90);
  fs.rmSync(outbox, { force: true });
  // An early warning takes no money.
  assert.equal((await webhook(stripe.dispute(pay.piId, "charge.dispute.created", { status: "warning_needs_response" }))).status, 200);
  assert.equal((await reversals(pay.paymentId)).length, 0);
  assert.equal((await sums(b.assignmentId)).paid, 90);

  const opened = stripe.dispute(pay.piId, "charge.dispute.created", { status: "needs_response" });
  await webhook(opened);
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  const row = (await reversals(pay.paymentId))[0];
  assert.deepEqual([row.kind, row.status, Number(row.amount)], ["dispute", "succeeded", 90]);
  assert.match(sent().find((m) => m.to === mum.email).html, /disputed with your bank/);
  assert.ok((await db.query("SELECT 1 FROM notifications WHERE organization_id = $1 AND title = 'A payment of $90.00 was disputed' AND created_at > NOW() - INTERVAL '1 minute'", [ORG])).rows.length >= 1);
  // Again, and the funds_withdrawn that follows: still one reversal.
  await webhook(opened);
  await webhook(stripe.dispute(pay.piId, "charge.dispute.funds_withdrawn", { status: "needs_response" }));
  assert.equal((await reversals(pay.paymentId)).length, 1);
  // A disputed payment can't be refunded by hand.
  await assert.rejects(refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount: 10, reason: "Test", by: { name: "Test" } }), /in dispute/);
  assert.equal((await refunds.info(db, ORG, pay.paymentId)).takenBackBy, "dispute");

  // The school wins: the payment counts again, the bill is paid, once.
  const won = stripe.dispute(pay.piId, "charge.dispute.closed", { status: "won" });
  await webhook(won);
  await webhook(won);
  s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.status], [90, 90, "paid"]);
  assert.equal((await reversals(pay.paymentId))[0].status, "reinstated");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM finance_payments WHERE assignment_id = $1", [b.assignmentId])).rows[0].n, 3, "the payment, its reversal and its reinstatement");
  assert.ok(sent().some((m) => m.to === mum.email && /counts again/.test(m.subject)));
});

test("a dispute the school loses: the reversal stands, and a dispute that opened as lost reverses once", { skip }, async () => {
  const kid = await student("Ekow");
  const mum = await parent("Yaa", [kid]);
  const b = await bill(kid, 55);
  const pay = await onlinePay(b, mum, 55);
  await webhook(stripe.dispute(pay.piId, "charge.dispute.created", { status: "needs_response", disputeId: `dp_${tag()}` }));
  await webhook(stripe.dispute(pay.piId, "charge.dispute.closed", { status: "lost" }));
  assert.equal((await sums(b.assignmentId)).paid, 0);
  assert.equal((await reversals(pay.paymentId)).length, 1);
  assert.equal((await reversals(pay.paymentId))[0].status, "succeeded");

  // Closed as lost with no earlier "created" event seen (it was missed): reversed now, once.
  const kid2 = await student("Ekow2");
  const b2 = await bill(kid2, 35);
  const pay2 = await onlinePay(b2, mum, 35);
  const lost = stripe.dispute(pay2.piId, "charge.dispute.closed", { status: "lost" });
  await webhook(lost);
  await webhook(lost);
  assert.equal((await sums(b2.assignmentId)).paid, 0);
  assert.equal((await reversals(pay2.paymentId)).length, 1);
});

test("a refund made in Stripe's dashboard takes the payment back once; part refunds add up; the service fee is shared out", { skip }, async () => {
  const kid = await student("Esi4");
  const mum = await parent("Dede", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100, { feePercent: 3 }); // $103.00 charged
  fs.rmSync(outbox, { force: true });
  // $51.50 refunded in the dashboard: half the bill part and half the fee.
  const first = stripe.dashboardRefund(pay.piId, 5150);
  assert.equal((await webhook(first.event)).status, 200);
  let rows = await reversals(pay.paymentId);
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.amount), Number(r.fee_amount)]), [["dashboard", 50, 1.5]]);
  assert.equal(rows[0].stripe_refund_id, first.refund.id);
  let s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.status], [50, 50, "partial"]);
  assert.equal(sent().filter((m) => m.to === mum.email).length, 1, "the family hears of it (the school's choice is on)");
  assert.match(sent().find((m) => m.to === mum.email).subject, /^A refund of \$50\.00 for Tuition .* was issued$/);

  // The same event again changes nothing; the rest, in a second refund, takes the rest.
  await webhook(first.event);
  assert.equal((await reversals(pay.paymentId)).length, 1);
  const second = stripe.dashboardRefund(pay.piId, 5150);
  await webhook(second.event);
  rows = await reversals(pay.paymentId);
  assert.deepEqual(rows.map((r) => [Number(r.amount), Number(r.fee_amount)]), [[50, 1.5], [50, 1.5]]);
  s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid], [0, 0]);
  // charge.refunded lists every refund each time: the earlier ones are never taken again.
  await webhook(second.event);
  assert.equal((await reversals(pay.paymentId)).length, 2);
  assert.equal(s.credit, 0);
});

test("a refund the school asked for is not counted a second time when Stripe's event for it arrives, even before Managira finished", { skip }, async () => {
  const kid = await student("Kojo");
  const mum = await parent("Maame", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100);
  // 30 dashes first (dashboard), then 20 by hand, whose answer is lost and whose event arrives first.
  await webhook(stripe.dashboardRefund(pay.piId, 3000).event);
  stripe.loseNextRefundAnswer();
  const out = await refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount: 20, reason: "Test", by: { name: "Test" } });
  assert.equal(out.status, "pending");
  const event = { id: "evt_x" + tag(), object: "event", type: "charge.refunded", data: { object: { id: `ch_${pay.piId.slice(3)}`, object: "charge", payment_intent: pay.piId } } };
  await webhook(event);
  let rows = await reversals(pay.paymentId);
  assert.deepEqual(rows.map((r) => [r.kind, r.status, Number(r.amount)]), [["dashboard", "succeeded", 30], ["refund", "succeeded", 20]]);
  assert.equal((await sums(b.assignmentId)).total, 50);
  // Later checks and later events change nothing.
  assert.equal((await refunds.reconcilePending(db, { olderThanMinutes: -1, stripe })).settled, 0);
  await webhook({ ...event, id: "evt_y" + tag() });
  rows = await reversals(pay.paymentId);
  assert.equal(rows.length, 2);
  assert.equal((await sums(b.assignmentId)).total, 50);
  assert.equal(stripe.refundsOf(pay.piId).reduce((n, r) => n + r.amount, 0), 5000);
});

test("a refund Stripe could not complete: the payment counts again and the school is told", { skip }, async () => {
  const kid = await student("Zita");
  const mum = await parent("Dzifa", [kid]);
  const b = await bill(kid, 65);
  const pay = await onlinePay(b, mum, 65);
  const out = await refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount: 65, reason: "Test", notify: false, by: { name: "Test" } });
  assert.equal(out.status, "succeeded");
  assert.equal((await sums(b.assignmentId)).paid, 0);
  const re = stripe.refundsOf(pay.piId)[0];
  const event = { id: "evt_f" + tag(), object: "event", type: "charge.refund.updated", data: { object: { ...re, status: "failed" } } };
  await webhook(event);
  await webhook(event);
  const s = await sums(b.assignmentId);
  assert.deepEqual([s.total, s.paid, s.status], [65, 65, "paid"]);
  assert.equal((await reversals(pay.paymentId))[0].status, "reinstated");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM finance_payments WHERE assignment_id = $1", [b.assignmentId])).rows[0].n, 3);
});

test("events for payments Managira doesn't know, or that aren't about money going back, are answered and ignored", { skip }, async () => {
  const out = await webhook({ id: "evt_z" + tag(), object: "event", type: "charge.refunded", data: { object: { id: "ch_unknown", object: "charge", payment_intent: "pi_unknown_" + tag() } } });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { received: true });
  assert.equal((await webhook({ id: "evt_q" + tag(), object: "event", type: "charge.dispute.created", data: { object: { id: "dp_x", payment_intent: "pi_nothing_" + tag(), status: "needs_response" } } })).status, 200);
  // A bad signature is refused.
  const res = { status(code) { res.code = code; return res; }, json() { return res; }, send() { return res; } };
  await fin.financeStripeWebhookPost({ headers: { "stripe-signature": "t=1,v1=bad" }, body: Buffer.from("{}") }, res, db);
  assert.equal(res.code, 400);
});

// One Stripe payment that paid several dates of a repeating bill: one payment row each, one reference.
async function onlinePayDates(b, guardian, entries, { bank = false } = {}) {
  const amount = entries.reduce((n, e) => n + e.amount, 0);
  const customer = (await stripe.customers.create({})).id;
  const pm = bank ? stripe.paymentMethods.addBank(customer, {}) : stripe.paymentMethods.add(customer, {});
  const pi = await stripe.paymentIntents.create({ amount: cents(amount), currency: "usd", customer, payment_method: pm, payment_method_types: [bank ? "us_bank_account" : "card"], off_session: true, confirm: true, transfer_data: { destination: "acct_fake" } });
  if (bank) stripe.settle(pi.id);
  const client = await db.connect();
  try {
    await fin._internal.upsertPendingGuardianStripePayment(client, {
      paymentIntentId: pi.id, organizationId: ORG, guardianId: guardian.id, assignmentId: b.assignmentId, billId: b.billId, studentId: b.studentId,
      requestedAmount: amount, totalExternalAmount: amount, creditAppliedExpected: 0, platformFeePercentage: 0, platformFeeAmount: 0, platformFeeBearer: "parent", taxAmount: 0,
      chargedAmount: amount, currency: "USD", selectedOccurrenceDates: entries.map((e) => e.date),
      paymentEntries: entries.map((e) => ({ amount: e.amount, occurrenceDate: e.date, notes: "Test", creditAmount: 0, externalAmount: e.amount })), status: "pending", stripeMethodType: bank ? "us_bank_account" : "card",
    });
  } finally { client.release(); }
  assert.equal((await fin._internal.finalizePendingGuardianStripePayment(db, pi.id, { stripe })).status, "completed");
  return { piId: pi.id, rows: (await db.query("SELECT payment_id, amount::float AS amount, occurrence_date::text AS d FROM finance_payments WHERE reference = $1 ORDER BY payment_id", [pi.id])).rows };
}

test("one payment for two dates of a repeating bill: a dashboard refund is shared out in order, a return takes only what is left", { skip }, async () => {
  const kid = await student("Dates");
  const mum = await parent("Mother", [kid]);
  const b = await bill(kid, 30, "2027-01-01");
  await db.query("UPDATE finance_bills SET bill_type = 'recurring', recurrence = 'weekly', recurrence_end_date = '2027-01-15' WHERE bill_id = $1", [b.billId]);
  const pay = await onlinePayDates(b, mum, [{ amount: 30, date: "2027-01-08" }, { amount: 30, date: "2027-01-15" }], { bank: true });
  assert.equal(pay.rows.length, 2);
  await webhook(stripe.dashboardRefund(pay.piId, 4000).event); // $40: all of the first date, $10 of the second
  let rows = (await db.query("SELECT payment_id, amount::float AS amount, occurrence_date::text AS d FROM finance_payments WHERE assignment_id = $1 AND is_refund ORDER BY payment_id", [b.assignmentId])).rows;
  assert.deepEqual(rows.map((r) => [r.amount, r.d]), [[-30, "2027-01-08"], [-10, "2027-01-15"]]);
  stripe.fail(pay.piId, "Returned (R01) insufficient funds");
  await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"));
  rows = (await db.query("SELECT amount::float AS amount, occurrence_date::text AS d FROM finance_payments WHERE assignment_id = $1 AND is_refund ORDER BY payment_id", [b.assignmentId])).rows;
  assert.deepEqual(rows.map((r) => [r.amount, r.d]), [[-30, "2027-01-08"], [-10, "2027-01-15"], [-20, "2027-01-15"]]);
  const byDay = (await db.query("SELECT occurrence_date::text AS d, SUM(amount)::float AS s FROM finance_payments WHERE assignment_id = $1 GROUP BY 1 ORDER BY 1", [b.assignmentId])).rows;
  assert.deepEqual(byDay, [{ d: "2027-01-08", s: 0 }, { d: "2027-01-15", s: 0 }]);
  assert.equal((await sums(b.assignmentId)).paid, 0);
});

test("a part refund by staff, then the bank sends the rest back: only the rest is taken back", { skip }, async () => {
  const kid = await student("Half");
  const mum = await parent("Parent", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100, { bank: true });
  await refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount: 35, reason: "Test", notify: false, by: { name: "Test" } });
  stripe.fail(pay.piId, "Returned (R01) insufficient funds");
  await webhook(stripe.eventFor(pay.piId, "payment_intent.payment_failed"));
  const rows = await reversals(pay.paymentId);
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.amount)]), [["refund", 35], ["returned", 65]]);
  assert.deepEqual([(await sums(b.assignmentId)).total, (await sums(b.assignmentId)).paid], [0, 0]);
});

test("the same event delivered at the same moment (twice or five times) is applied once", { skip }, async () => {
  const kid = await student("Race");
  const mum = await parent("Racer", [kid]);
  const b = await bill(kid, 120);
  const pay = await onlinePay(b, mum, 120, { bank: true });
  stripe.fail(pay.piId, "Returned (R01) insufficient funds");
  const event = stripe.eventFor(pay.piId, "payment_intent.payment_failed");
  fs.rmSync(outbox, { force: true });
  const answers = await Promise.all([1, 2, 3, 4, 5].map(() => webhook(event)));
  assert.ok(answers.every((a) => a.status === 200));
  assert.equal((await reversals(pay.paymentId)).length, 1);
  assert.equal((await sums(b.assignmentId)).total, 0);
  assert.equal(sent().filter((m) => m.to === mum.email).length, 1, "the parent is told once");
  // A dispute and a return at the same moment for one payment: it is taken back once in all.
  const kid2 = await student("Race2");
  const b2 = await bill(kid2, 50);
  const pay2 = await onlinePay(b2, mum, 50, { bank: true });
  stripe.fail(pay2.piId, "Returned (R01) insufficient funds");
  const returned = stripe.eventFor(pay2.piId, "payment_intent.payment_failed");
  const dispute = stripe.dispute(pay2.piId, "charge.dispute.created", { status: "needs_response" });
  await Promise.all([webhook(returned), webhook(dispute), webhook(returned), webhook(dispute)]);
  assert.equal((await sums(b2.assignmentId)).total, 0, "never taken back twice (never below zero)");
  assert.equal((await reversals(pay2.paymentId)).filter((r) => r.status === "succeeded").length, 1);
});

test("a staff refund and a dashboard refund at the same moment never take back more than was paid", { skip }, async () => {
  const kid = await student("Both");
  const mum = await parent("Parent2", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100);
  const dash = stripe.dashboardRefund(pay.piId, 6000);
  const results = await Promise.allSettled([
    refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount: 60, reason: "Test", notify: false, by: { name: "Test" } }),
    webhook(dash.event),
  ]);
  // Stripe refused the second 60 if the dashboard's came first, or the dashboard's was 60 of the remaining 40: either way the books hold.
  const s = await sums(b.assignmentId);
  const taken = round2(100 + s.total * 0 - s.total);
  assert.ok(taken <= 100 + 0.004, "never more than was paid: " + taken);
  assert.ok(s.total >= -0.004, "the payment never goes below zero: " + s.total);
  assert.ok(results.every((r) => r.status === "fulfilled" || r.reason), "no crash");
  const stripeTotal = stripe.refundsOf(pay.piId).reduce((n, r) => n + r.amount, 0);
  assert.ok(stripeTotal <= 10000, "Stripe never refunded more than the charge");
  // Whatever Managira took back equals what Stripe gave back (the books follow the money).
  assert.equal(round2(100 - s.total) * 100, stripeTotal, "Managira and Stripe agree to the cent");
});

test("a three-way refund returns the service fee to the exact cent", { skip }, async () => {
  const kid = await student("Thirds");
  const mum = await parent("Parent3", [kid]);
  const b = await bill(kid, 100);
  const pay = await onlinePay(b, mum, 100, { feePercent: 3 });
  for (const amount of [33.33, 33.33, 33.34]) await refunds.refund(db, { organizationId: ORG, paymentId: pay.paymentId, amount, reason: "Test", notify: false, by: { name: "Test" } });
  const rows = await reversals(pay.paymentId);
  assert.equal(round2(rows.reduce((n, r) => n + Number(r.fee_amount), 0)), 3);
  assert.equal(stripe.refundsOf(pay.piId).reduce((n, r) => n + r.amount, 0), 10300);
  assert.equal((await sums(b.assignmentId)).total, 0);
});
