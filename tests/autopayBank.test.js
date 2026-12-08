// Automatic payments from a US bank account (ACH): utils/paygira/autopay.js, bankPayments.js. A bank debit
// takes days, so: it is charged once, it is "on its way" (never paid a second time), it counts only when
// Stripe says it cleared, and a debit the bank sends back leaves the bill owed and the parent told. Runs
// on the local test database (:55432) with a stand-in Stripe (utils/paygira/fakeStripe.js); every row it
// makes is removed afterwards, and emails go to a file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;
const outbox = path.join(os.tmpdir(), `autopay-bank-outbox-${process.pid}.ndjson`);
process.env.EMAIL_TEST_OUTBOX = outbox;

let db, autopay, bankPayments, fakeStripe, features, fin;
const made = { students: [], guardians: [], bills: [] };
let pspBefore = null;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  features.isOn = () => true;
  db = require("../config/db");
  autopay = require("../utils/paygira/autopay");
  bankPayments = require("../utils/paygira/bankPayments");
  fakeStripe = require("../utils/paygira/fakeStripe");
  fin = require("../controllers/financeController")._internal;
  // The migration is part of the local copy (npm run migrate); without it the bank-account choice isn't offered.
  if (!(await autopay.bankReady(db))) { for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations/2027-02-05_autopay_bank_account.sql"), "utf8"))) await db.query(stmt); }
  pspBefore = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0] || null;
  await db.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET data = finance_psp_settings.data || $2::jsonb`,
    [ORG, JSON.stringify({ autopay: "offered" })]
  );
});

test.after(async () => {
  if (skip) return;
  try {
    const ids = made.students;
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_student_credits WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_autopay WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_payment_methods WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = ANY($2::int[])", [ORG, made.guardians]).catch(() => {});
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

const tag = () => `ZB${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
async function student(first) {
  const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, 'Bank') RETURNING student_id", [ORG, first])).rows[0].student_id;
  made.students.push(id);
  return id;
}
async function parent(first, studentIds) {
  const email = `${tag().toLowerCase()}@example.invalid`;
  const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, 'Bank', $3) RETURNING guardian_id", [ORG, first, email])).rows[0].guardian_id;
  made.guardians.push(id);
  await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email) VALUES ($1, $2, $3)", [ORG, id, email]);
  for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
  return id;
}
async function bill(studentId, amount, dueDate, title = "Tuition") {
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status)
     VALUES ($1, $2, $3, 'one_time', 'students', $4, TRUE, TRUE, TRUE, FALSE, FALSE, 'active') RETURNING bill_id`,
    [ORG, `${title} ${tag()}`, amount, dueDate]
  )).rows[0].bill_id;
  made.bills.push(billId);
  const assignmentId = (await db.query("INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount) VALUES ($1, $2, $3, $4) RETURNING assignment_id", [ORG, billId, studentId, amount])).rows[0].assignment_id;
  return { billId, assignmentId };
}
// The school's own day (these tests use school 63, a United States school), not the UTC day: after 7 pm in New York they differ.
const schoolDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));
const today = schoolDay();
const plusDays = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const stripeWith = (stripe, methods = ["card", "us_bank_account"]) => autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true, methods }));
const sent = () => (fs.existsSync(outbox) ? fs.readFileSync(outbox, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// What the webhook does when Stripe says a payment cleared (controllers/financeController.js financeStripeWebhookPost).
async function webhookSucceeded(piId, stripe) {
  const settled = await fin.finalizePendingGuardianStripePayment(db, piId, { stripe });
  if (settled && (settled.status === "completed" || settled.status === "already_processed")) await autopay.onPaymentSucceeded(db, piId);
  return settled;
}

// A parent who turned on automatic payments with a bank account, the way the page does.
async function onWithBank(stripe, guardianId, { kind = "ok" } = {}) {
  const customer = (await stripe.customers.create({})).id;
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2", [customer, guardianId]);
  const pm = stripe.paymentMethods.addBank(customer, { kind });
  // The SetupIntent the page makes, with the bank account Stripe.js linked to it.
  const setup = await autopay.startSetup(db, ORG, guardianId, { method: "us_bank_account" });
  const si = await stripe.setupIntents.retrieve(setup.setupIntentId);
  si.payment_method = pm; si.customer = customer;
  if (/micro/.test(pm)) { si.status = "requires_action"; si.next_action = { type: "verify_with_microdeposits" }; } else si.status = "succeeded";
  return { saved: await autopay.finishSetup(db, ORG, guardianId, { setupIntentId: setup.setupIntentId }), pm, setupIntentId: setup.setupIntentId, customer };
}

test("bank account: offered only where the school's Stripe has it on; saved on the parent's automatic payments", { skip }, async () => {
  const stripe = fakeStripe.create();
  const kid = await student("Ama");
  const mum = await parent("Esi", [kid]);
  stripeWith(stripe, ["card"]);
  await assert.rejects(autopay.startSetup(db, ORG, mum, { method: "us_bank_account" }), /bank account isn't available/);
  assert.deepEqual((await autopay.schoolState(db, ORG)).methods, ["card"]);

  stripeWith(stripe);
  assert.deepEqual((await autopay.schoolState(db, ORG)).methods, ["card", "us_bank_account"]);
  const { saved } = await onWithBank(stripe, mum);
  assert.equal(saved.method, "us_bank_account");
  assert.equal(saved.pending, false);
  const state = await autopay.parentState(db, ORG, mum);
  assert.equal(state.on, true);
  assert.equal(state.method, "us_bank_account");
  assert.equal(state.bank.last4, "6789");
  assert.equal(state.bank.verification, "");
  assert.equal(state.needsCard, false);
  const sc = stripe.calls.find((c) => c[0] === "setupIntents.create")[1];
  assert.deepEqual(sc.payment_method_types, ["us_bank_account"]);
  assert.equal(sc.usage, "off_session");
  assert.equal(sc.payment_method_options.us_bank_account.financial_connections.permissions[0], "payment_method");
  // A card is never listed as a bank account: the card list is untouched.
  assert.equal((await db.query("SELECT 1 FROM guardian_payment_methods WHERE guardian_id = $1", [mum])).rows.length, 0);
});

test("bank account: charged once; on its way, not paid; the bill can't be paid twice; it counts when Stripe says it cleared", { skip }, async () => {
  const stripe = fakeStripe.create();
  stripeWith(stripe);
  const kid = await student("Kofi");
  const mum = await parent("Abena", [kid]);
  await onWithBank(stripe, mum);
  const due = await bill(kid, 300, today, "Lunch");
  fs.rmSync(outbox, { force: true });

  const run1 = await autopay.runSchool(db, ORG, { today, notify: true, guardians: made.guardians });
  assert.equal(run1.started, 1);
  assert.equal(run1.paid, 0);
  const created = stripe.calls.filter((c) => c[0] === "paymentIntents.create");
  assert.equal(created.length, 1);
  assert.deepEqual(created[0][1].payment_method_types, ["us_bank_account"]);
  assert.equal(created[0][1].off_session, true);
  // Not counted: no payment, still owed; the charge is 'charging', the payment is recorded as on its way.
  assert.equal((await db.query("SELECT 1 FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows.length, 0);
  assert.notEqual((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [due.assignmentId])).rows[0].status, "paid");
  const charge = (await db.query("SELECT charge_id, status, method_type, payment_intent_id FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];
  assert.equal(charge.status, "charging");
  assert.equal(charge.method_type, "us_bank_account");
  const pending = (await db.query("SELECT status, stripe_method_type FROM finance_pending_stripe_payments WHERE payment_intent_id = $1", [charge.payment_intent_id])).rows[0];
  assert.deepEqual([pending.status, pending.stripe_method_type], ["processing", "us_bank_account"]);
  // The parent is told it started, and that it takes days.
  const mails = sent();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Bank payment of $300.00 started");
  assert.match(mails[0].html, /few business days/);
  assert.equal(mails[0].category, null);

  // Never charged a second time: the next runs (same day, days later) make no payment.
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).started, 0);
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(3), notify: false, guardians: made.guardians })).started, 0);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, 1);
  // ...and the parent can't start a second payment for it by hand.
  const way = await bankPayments.onTheWay(db, ORG, mum);
  assert.equal(way.get(due.assignmentId).amount, 300);
  assert.equal(way.get(due.assignmentId).bank, true);
  await assert.rejects(bankPayments.refuseIfOnTheWay(db, ORG, due.assignmentId, []), (e) => e.status === 409 && /already on its way/.test(e.message));
  await assert.rejects(fin.buildGuardianPaygiraPaymentPlan({ client: db, orgId: ORG, guardianId: mum, assignmentId: due.assignmentId, amount: 300 }), (e) => e.status === 409);

  // The bank pays: the webhook counts it once, the charge is paid, the parent gets a receipt once.
  fs.rmSync(outbox, { force: true });
  stripe.settle(charge.payment_intent_id);
  assert.equal((await webhookSucceeded(charge.payment_intent_id, stripe)).status, "completed");
  assert.equal((await webhookSucceeded(charge.payment_intent_id, stripe)).status, "already_processed");
  const pays = (await db.query("SELECT amount, method, paid_by_guardian FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows;
  assert.deepEqual(pays.map((p) => [Number(p.amount), p.method, p.paid_by_guardian]), [[300, "us_bank_account", mum]]);
  assert.equal((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [due.assignmentId])).rows[0].status, "paid");
  assert.equal((await db.query("SELECT status FROM finance_autopay_charges WHERE charge_id = $1", [charge.charge_id])).rows[0].status, "paid");
  const receipts = sent();
  assert.equal(receipts.length, 1, "one receipt, not one per event");
  assert.equal(receipts[0].subject, "Automatic payment of $300.00 made");
  assert.match(receipts[0].html, /bank payment of \$300\.00 has cleared/);
  assert.equal(bankPayments && (await bankPayments.onTheWay(db, ORG, mum)).size, 0);
});

test("bank account: a debit the bank sends back leaves the bill owed, tells the parent, and is tried again in 3 days (not when the bank says stop)", { skip }, async () => {
  const stripe = fakeStripe.create();
  stripeWith(stripe);
  const kid = await student("Yaw");
  const mum = await parent("Akua", [kid]);
  await onWithBank(stripe, mum);
  const due = await bill(kid, 200, today, "Fees");
  await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians });
  let charge = (await db.query("SELECT charge_id, payment_intent_id, tries FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];

  // Stripe says it failed: what the webhook does (pending failed, then autopay hears of it).
  const failIt = async (piId, reason) => {
    stripe.fail(piId, reason);
    await db.query("UPDATE finance_pending_stripe_payments SET status = 'failed', last_error = $2 WHERE payment_intent_id = $1", [piId, reason]);
    return autopay.onPaymentFailed(db, piId, reason);
  };
  fs.rmSync(outbox, { force: true });
  assert.equal(await failIt(charge.payment_intent_id, "The bank returned the payment: insufficient funds."), true);
  assert.equal(await autopay.onPaymentFailed(db, charge.payment_intent_id, "again"), false, "a repeated event does nothing");
  const row = (await db.query("SELECT status, next_try_on::text AS next, message FROM finance_autopay_charges WHERE charge_id = $1", [charge.charge_id])).rows[0];
  assert.equal(row.status, "failed");
  assert.equal(row.next, plusDays(3));
  assert.match(row.message, /didn't have enough money/);
  assert.equal((await db.query("SELECT 1 FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows.length, 0);
  assert.notEqual((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [due.assignmentId])).rows[0].status, "paid");
  const mails = sent();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Your automatic bank payment didn't go through");
  assert.match(mails[0].html, /still unpaid/);
  assert.match(mails[0].html, /try again in 3 days/);
  // The parent's page lists it, and the bill can be paid again by hand.
  const problems = await bankPayments.problems(db, ORG, mum);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].amount, 200);
  assert.match(problems[0].reason, /enough money/);
  await bankPayments.refuseIfOnTheWay(db, ORG, due.assignmentId, []); // nothing on its way now

  // Not before the 3 days; then once more, with a new debit.
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(1), notify: false, guardians: made.guardians })).started, 0);
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(3), notify: false, guardians: made.guardians })).started, 1);
  charge = (await db.query("SELECT charge_id, payment_intent_id, tries FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];
  assert.equal(charge.tries, 2);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, 2);

  // A closed account is never tried again: nothing to wait for.
  assert.equal(await failIt(charge.payment_intent_id, "The bank account is closed (R02)."), true);
  const stop = (await db.query("SELECT status, next_try_on FROM finance_autopay_charges WHERE charge_id = $1", [charge.charge_id])).rows[0];
  assert.equal(stop.status, "failed");
  assert.ok(String(stop.next_try_on).startsWith("9999") || new Date(stop.next_try_on).getUTCFullYear() === 9999, "a date that never comes");
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(9), notify: false, guardians: made.guardians })).started, 0);
});

test("bank account: waits for two small deposits; nothing is charged until Stripe says it is verified", { skip }, async () => {
  const stripe = fakeStripe.create();
  stripeWith(stripe);
  const kid = await student("Efua");
  const mum = await parent("Ama", [kid]);
  const { saved, setupIntentId } = await onWithBank(stripe, mum, { kind: "micro" });
  assert.equal(saved.pending, true);
  const due = await bill(kid, 90, today);
  let state = await autopay.parentState(db, ORG, mum);
  assert.equal(state.on, true);
  assert.equal(state.bank.verification, "pending");
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).started, 0);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, 0);

  // The parent confirms the deposits in Stripe's window: the next look (or Stripe's event) makes it ready.
  stripe.verifySetup(setupIntentId);
  state = await autopay.parentState(db, ORG, mum);
  assert.equal(state.bank.verification, "");
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).started, 1);

  // Stripe's setup_intent events do the same without anyone looking.
  const kid2 = await student("Esi");
  const dad = await parent("Kojo", [kid2]);
  const second = await onWithBank(stripe, dad, { kind: "micro" });
  assert.equal(await autopay.onSetup(db, second.setupIntentId, true), true);
  assert.equal((await autopay.parentState(db, ORG, dad)).bank.verification, "");
  const third = await parent("Kwesi", []);
  const bad = await onWithBank(stripe, third, { kind: "micro" });
  assert.equal(await autopay.onSetup(db, bad.setupIntentId, false), true);
  assert.equal((await db.query("SELECT verification FROM finance_autopay WHERE guardian_id = $1", [third])).rows[0].verification, "failed");
  void due;
});

test("bank account: a charge whose answer was lost is looked up, never charged twice; reconcile counts it and sends the receipt", { skip }, async () => {
  const stripe = fakeStripe.create();
  stripeWith(stripe);
  const kid = await student("Kwame");
  const mum = await parent("Adwoa", [kid]);
  await onWithBank(stripe, mum);
  const due = await bill(kid, 60, today);
  await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians });
  const charge = (await db.query("SELECT charge_id, payment_intent_id FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];
  // The webhook never arrived; the bank paid; an hour later the daily run finds it.
  stripe.settle(charge.payment_intent_id);
  await db.query("UPDATE finance_autopay_charges SET updated_at = NOW() - INTERVAL '2 hours' WHERE charge_id = $1", [charge.charge_id]);
  fs.rmSync(outbox, { force: true });
  const run = await autopay.runSchool(db, ORG, { today: plusDays(1), notify: false, guardians: made.guardians });
  assert.equal(run.started, 0);
  assert.equal((await db.query("SELECT status FROM finance_autopay_charges WHERE charge_id = $1", [charge.charge_id])).rows[0].status, "paid");
  assert.equal((await db.query("SELECT amount FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows.length, 1);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, 1);
  assert.equal(sent().length, 1);
});

test("a payment on its way is ignored after 14 days, so it can never block a bill for ever; a card still works as before", { skip }, async () => {
  const stripe = fakeStripe.create();
  const kid = await student("Nana");
  const mum = await parent("Ewura", [kid]);
  const due = await bill(kid, 50, plusDays(5));
  await db.query(
    `INSERT INTO finance_pending_stripe_payments (payment_intent_id, organization_id, guardian_id, assignment_id, bill_id, student_id, requested_amount, total_external_amount, status, stripe_method_type, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 50, 50, 'processing', 'us_bank_account', NOW() - INTERVAL '20 days')`,
    [`pi_stale_${tag()}`, ORG, mum, due.assignmentId, due.billId, kid]
  );
  assert.equal((await bankPayments.onTheWay(db, ORG, mum)).size, 0);
  await bankPayments.refuseIfOnTheWay(db, ORG, due.assignmentId, []);
  // A card payment in the middle of processing is held the same way (3-D Secure and the like).
  await db.query("UPDATE finance_pending_stripe_payments SET updated_at = NOW(), stripe_method_type = 'card' WHERE assignment_id = $1", [due.assignmentId]);
  await assert.rejects(bankPayments.refuseIfOnTheWay(db, ORG, due.assignmentId, []), /payment of \$50\.00 for this bill is already on its way/);
  void stripe;
});

test("what the parent reads: Stripe's wording becomes plain words", { skip }, () => {
  assert.match(bankPayments.reasonText("The bank returned the payment: insufficient funds (R01)"), /enough money/);
  assert.match(bankPayments.reasonText("account closed R02"), /closed/);
  assert.match(bankPayments.reasonText("debit not authorized"), /authorized/);
  assert.equal(bankPayments.reasonText(""), "the bank sent it back");
  assert.equal(bankPayments.isBank("us_bank_account"), true);
  assert.equal(bankPayments.isBank("card"), false);
});
