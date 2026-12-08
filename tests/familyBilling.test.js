// Automatic payments, shared bills and yearly agreements (utils/paygira). Runs on the local test
// database (:55432) with a stand-in Stripe (utils/paygira/fakeStripe.js); every row it makes is
// removed afterwards, and emails go to a file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;
const outbox = path.join(os.tmpdir(), `family-billing-outbox-${process.pid}.ndjson`);
process.env.EMAIL_TEST_OUTBOX = outbox;

let db, autopay, payerShares, agreements, fakeStripe, features;
const made = { students: [], guardians: [], bills: [], agreements: [] };
let pspBefore = null;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  features.isOn = () => true; // the three features, released for this test
  db = require("../config/db");
  autopay = require("../utils/paygira/autopay");
  payerShares = require("../utils/paygira/payerShares");
  agreements = require("../utils/paygira/agreements");
  fakeStripe = require("../utils/paygira/fakeStripe");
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
    if (made.agreements.length) await db.query("DELETE FROM finance_agreements WHERE agreement_id = ANY($1::int[])", [made.agreements]);
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_assignment_payer WHERE assignment_id IN (SELECT assignment_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[]))", [ids]);
    await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_student_credits WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payer_shares WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_autopay WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_payment_methods WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_accounts WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [ids]);
    if (pspBefore) await db.query("UPDATE finance_psp_settings SET data = $2::jsonb WHERE organization_id = $1", [ORG, JSON.stringify(pspBefore.data)]);
    else await db.query("DELETE FROM finance_psp_settings WHERE organization_id = $1", [ORG]);
  } finally {
    fs.rmSync(outbox, { force: true });
    await db.end().catch(() => {});
  }
});

const tag = () => `ZF${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
async function student(first, dob = null) {
  const id = (await db.query(
    "INSERT INTO students (organization_id, first_name, last_name, date_of_birth) VALUES ($1, $2, 'Family', $3) RETURNING student_id",
    [ORG, first, dob]
  )).rows[0].student_id;
  made.students.push(id);
  return id;
}
async function parent(first, studentIds) {
  const email = `${tag().toLowerCase()}@example.invalid`;
  const id = (await db.query(
    "INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, 'Family', $3) RETURNING guardian_id",
    [ORG, first, email]
  )).rows[0].guardian_id;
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
  const assignmentId = (await db.query(
    "INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount) VALUES ($1, $2, $3, $4) RETURNING assignment_id",
    [ORG, billId, studentId, amount]
  )).rows[0].assignment_id;
  return { billId, assignmentId };
}
// The school's own day (these tests use school 63, a United States school), not the UTC day: after 7 pm in New York they differ.
const schoolDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));
const today = schoolDay();
const plusDays = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// A parent with a saved card (the stand-in Stripe's) and automatic payments on.
async function withAutopay(guardianId, stripe, kind = "ok") {
  const customer = (await stripe.customers.create({})).id;
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2", [customer, guardianId]);
  const pm = stripe.paymentMethods.add(customer, { kind });
  const cardId = (await db.query(
    `INSERT INTO guardian_payment_methods (guardian_id, organization_id, brand, last4, exp_month, exp_year, is_default, provider, external_payment_method_id)
     VALUES ($1, $2, 'visa', '4242', 12, 2030, TRUE, 'stripe', $3) RETURNING card_id`,
    [guardianId, ORG, pm]
  )).rows[0].card_id;
  await db.query("INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active) VALUES ($1, $2, $3, TRUE)", [ORG, guardianId, cardId]);
  return { customer, pm, cardId };
}

test("shared bills: each parent sees and pays only their part", { skip }, async () => {
  const kid = await student("Ama");
  const mum = await parent("Esi", [kid]);
  const dad = await parent("Kofi", [kid]);
  const { assignmentId } = await bill(kid, 500, plusDays(20));
  await assert.rejects(payerShares.save(db, ORG, kid, { shares: [{ guardianId: mum, percent: 60 }, { guardianId: dad, percent: 30 }] }), /add up to 100/);
  const stranger = await parent("Yaw", []);
  await assert.rejects(payerShares.save(db, ORG, kid, { shares: [{ guardianId: mum, percent: 50 }, { guardianId: stranger, percent: 50 }] }), /linked to this student/);
  await payerShares.save(db, ORG, kid, { shares: [{ guardianId: mum, percent: 60 }, { guardianId: dad, percent: 40 }] });

  const rows = (await db.query("SELECT a.*, b.bill_type, b.due_date FROM finance_bill_assignments a JOIN finance_bills b USING (bill_id) WHERE a.assignment_id = $1", [assignmentId])).rows;
  const forMum = (await payerShares.forParent(db, ORG, mum, rows)).assignments[0];
  const forDad = (await payerShares.forParent(db, ORG, dad, rows)).assignments[0];
  assert.equal(forMum.scheduled_outstanding_total, 300);
  assert.equal(forDad.scheduled_outstanding_total, 200);
  assert.deepEqual(forMum.share, { percent: 60, whole: false });

  // The office records $100 for the family (no parent named): it counts toward each parent's part.
  const pay = (amount, who) => db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method, paid_by_guardian) SELECT $1, assignment_id, bill_id, student_id, $2, 'card', $3 FROM finance_bill_assignments WHERE assignment_id = $4", [ORG, amount, who, assignmentId]);
  const rowsNow = async () => (await db.query("SELECT a.*, b.bill_type, b.due_date FROM finance_bill_assignments a JOIN finance_bills b USING (bill_id) WHERE a.assignment_id = $1", [assignmentId])).rows;
  await pay(100, null);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = 100, status = 'partial' WHERE assignment_id = $1", [assignmentId]);
  let now = await rowsNow();
  assert.equal((await payerShares.forParent(db, ORG, mum, now)).assignments[0].scheduled_outstanding_total, 240);
  assert.equal((await payerShares.forParent(db, ORG, dad, now)).assignments[0].scheduled_outstanding_total, 160);

  // Mum pays her 240; Dad still owes his 160, and Mum can't pay more than her part.
  await pay(240, mum);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = 340 WHERE assignment_id = $1", [assignmentId]);
  const after = await rowsNow();
  assert.equal((await payerShares.forParent(db, ORG, mum, after)).assignments[0].scheduled_outstanding_total, 0);
  assert.equal((await payerShares.forParent(db, ORG, dad, after)).assignments[0].scheduled_outstanding_total, 160);
  assert.equal((await payerShares.limitFor(db, ORG, mum, after[0])).outstanding, 0);

  // One bill given to Dad alone: Mum no longer sees it at all.
  await payerShares.save(db, ORG, kid, { shares: [{ guardianId: mum, percent: 60 }, { guardianId: dad, percent: 40 }], soleParents: { [assignmentId]: dad } });
  const view = await payerShares.forParent(db, ORG, mum, after);
  assert.equal(view.assignments.length, 0);
  assert.equal(view.paidByOthers.get(kid), 1);

  // Back to the whole family: both see the bill's full balance again.
  await payerShares.save(db, ORG, kid, { shares: [], soleParents: { [assignmentId]: "" } });
  assert.equal((await payerShares.forParent(db, ORG, mum, after)).assignments[0].scheduled_outstanding_total, undefined);
});

test("automatic payments: a due bill is paid once, recorded like any parent payment", { skip }, async () => {
  const stripe = fakeStripe.create();
  autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true }));
  const kid = await student("Kwame");
  const mum = await parent("Abena", [kid]);
  await withAutopay(mum, stripe);
  const due = await bill(kid, 120, today, "Lunch");
  await bill(kid, 999, plusDays(30), "Trip"); // not due yet

  const state = await autopay.parentState(db, ORG, mum);
  assert.equal(state.on, true);
  // Due today, the day it was turned on: the run pays it (only bills due before that day are the
  // parent's to pay on the page, `dueNow`).
  assert.equal(state.dueNow.amount, 0);
  assert.equal(state.next.amount, 999);

  const first = await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians });
  assert.equal(first.paid, 1);
  const payment = (await db.query("SELECT amount, paid_by_guardian, method FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows;
  assert.equal(payment.length, 1);
  assert.equal(Number(payment[0].amount), 120);
  assert.equal(payment[0].paid_by_guardian, mum);
  assert.equal((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [due.assignmentId])).rows[0].status, "paid");
  const created = stripe.calls.filter((c) => c[0] === "paymentIntents.create");
  assert.equal(created.length, 1);
  assert.equal(created[0][1].off_session, true);
  assert.equal(created[0][1].transfer_data.destination, "acct_fake");
  assert.match(created[0][2].idempotencyKey, /^autopay:63:\d+:1$/);

  // Running again the same day charges nothing.
  const again = await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians });
  assert.equal(again.paid, 0);
  assert.equal(stripe.calls.filter((c) => c[0] === "paymentIntents.create").length, 1);
  autopay.setStripeFactory(null);
});

test("automatic payments: a declined card is tried again in 3 days, at most 3 times; a bank check is never retried", { skip }, async () => {
  const stripe = fakeStripe.create();
  autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true }));
  const kid = await student("Efua");
  const mum = await parent("Akua", [kid]);
  await withAutopay(mum, stripe, "decline");
  const due = await bill(kid, 75, today);
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).failed, 1);
  let charge = (await db.query("SELECT status, tries, next_try_on::text AS next FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];
  assert.equal(charge.status, "failed");
  assert.equal(charge.next, plusDays(3));
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(1), notify: false, guardians: made.guardians })).failed, 0, "not before the 3 days");
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(3), notify: false, guardians: made.guardians })).failed, 1);
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(6), notify: false, guardians: made.guardians })).failed, 1);
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(9), notify: false, guardians: made.guardians })).failed, 0, "three tries in all");
  charge = (await db.query("SELECT tries FROM finance_autopay_charges WHERE assignment_id = $1", [due.assignmentId])).rows[0];
  assert.equal(charge.tries, 3);

  const kid2 = await student("Esi");
  const dad = await parent("Kojo", [kid2]);
  await withAutopay(dad, stripe, "auth");
  const due2 = await bill(kid2, 40, today);
  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).needsAction, 1);
  assert.equal((await autopay.runSchool(db, ORG, { today: plusDays(5), notify: false, guardians: made.guardians })).needsAction, 0);
  assert.equal((await db.query("SELECT status FROM finance_autopay_charges WHERE assignment_id = $1", [due2.assignmentId])).rows[0].status, "needs_action");

  // The parent hears about it: one email that names the bill and links to their Finance page.
  fs.rmSync(outbox, { force: true });
  await require("../utils/paygira/autopayNotices").tell(db, ORG, dad, [{ status: "needs_action", item: { billTitle: "Lunch", studentName: "Esi Family", amount: 40, dueOn: today } }], "USD");
  const sent = fs.readFileSync(outbox, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, "Please confirm your school payment");
  assert.equal(sent[0].category, null, "a billing notice can't be switched off");
  assert.match(sent[0].html, /\/guardian\/paygira/);
  autopay.setStripeFactory(null);
});

test("automatic payments on a shared bill charge only this parent's part; turning on and off", { skip }, async () => {
  const stripe = fakeStripe.create();
  autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true }));
  const kid = await student("Yaa");
  const mum = await parent("Adwoa", [kid]);
  const dad = await parent("Kwesi", [kid]);
  await payerShares.save(db, ORG, kid, { shares: [{ guardianId: mum, percent: 50 }, { guardianId: dad, percent: 50 }] });
  const due = await bill(kid, 900, today);

  // Turning on, the way the page does: a SetupIntent for a new card, then on.
  const setup = await autopay.startSetup(db, ORG, mum, {});
  assert.ok(setup.clientSecret && setup.setupIntentId);
  const card = await autopay.finishSetup(db, ORG, mum, { setupIntentId: setup.setupIntentId });
  assert.equal(card.last4, "4242");
  assert.equal((await autopay.parentState(db, ORG, mum)).on, true);

  assert.equal((await autopay.runSchool(db, ORG, { today, notify: false, guardians: made.guardians })).paid, 1);
  const paid = (await db.query("SELECT amount, paid_by_guardian FROM finance_payments WHERE assignment_id = $1", [due.assignmentId])).rows;
  assert.deepEqual(paid.map((p) => [Number(p.amount), p.paid_by_guardian]), [[450, mum]]);
  assert.equal((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [due.assignmentId])).rows[0].status, "partial");

  await autopay.turnOff(db, ORG, mum);
  assert.equal((await autopay.parentState(db, ORG, mum)).on, false);
  await db.query("UPDATE finance_psp_settings SET data = data || '{\"autopay\":\"required\"}'::jsonb WHERE organization_id = $1", [ORG]);
  await assert.rejects(autopay.turnOff(db, ORG, mum), /asks every family/);
  await db.query("UPDATE finance_psp_settings SET data = data || '{\"autopay\":\"offered\"}'::jsonb WHERE organization_id = $1", [ORG]);
  autopay.setStripeFactory(null);
});

test("yearly agreements: each family's total, signing makes the bills once", { skip }, async () => {
  const older = await student("Kofi", "2014-03-01");
  const younger = await student("Ama", "2017-06-01");
  const only = await student("Esi", "2015-01-01");
  const mum = await parent("Akosua", [older, younger]);
  const dad = await parent("Yaw", [older]);
  const other = await parent("Efua", [only]);
  const classOf = (await db.query("SELECT class_id FROM classes WHERE organization_id = $1 LIMIT 1", [ORG])).rows[0].class_id;
  await db.query("UPDATE students SET class_id = $1 WHERE student_id = ANY($2::int[])", [classOf, [older, younger, only]]);

  assert.throws(() => agreements.clean({ title: "", fees: [] }), /name/);
  const id = await agreements.save(db, ORG, {
    title: "Tuition test year",
    fees: [{ name: "Tuition", amount: 1000, per: "student" }, { name: "Building fund", amount: 100, per: "family" }],
    sibling_on: true, sibling_from: 2, sibling_kind: "percent", sibling_value: 10,
    plans: ["full", "two"], first_due: "2027-09-01", spread_months: 10, class_ids: [classOf],
  });
  made.agreements.push(id);
  const sent = await agreements.send(db, ORG, id);
  const mine = (await agreements.forParent(db, ORG, mum)).find((a) => a.agreement_id === id);
  assert.equal(mine.total, 2000, "1000 + 900 (10% off the second child) + 100 for the family");
  assert.ok(sent.added.length >= 2);
  const dadSees = (await agreements.forParent(db, ORG, dad)).find((a) => a.agreement_id === id);
  assert.equal(dadSees.id, mine.id, "parents sharing a child are one family");

  const family = await agreements.familyForParent(db, ORG, mum, mine.id);
  assert.deepEqual(family.plansList.find((p) => p.key === "two").dates, ["2027-09-01", "2028-02-01"]);
  await assert.rejects(agreements.sign(db, ORG, mum, mine.id, { planKey: "monthly", name: "Akosua Family", agreed: true }), /how you'll pay/);
  await assert.rejects(agreements.sign(db, ORG, mum, mine.id, { planKey: "two", name: "Akosua Family", agreed: false }), /agree/);
  const signed = await agreements.sign(db, ORG, mum, mine.id, { planKey: "two", name: "Akosua Family", agreed: true });
  assert.equal(signed.billIds.length, 2);
  const lines = (await db.query("SELECT a.student_id, a.amount, b.due_date::text AS due FROM finance_bill_assignments a JOIN finance_bills b USING (bill_id) WHERE b.bill_id = ANY($1::int[]) ORDER BY b.due_date, a.student_id", [signed.billIds])).rows;
  assert.deepEqual(lines.map((l) => [l.student_id, Number(l.amount), l.due]), [
    [older, 550, "2027-09-01"], [younger, 450, "2027-09-01"], [older, 550, "2028-02-01"], [younger, 450, "2028-02-01"],
  ]);
  await assert.rejects(agreements.sign(db, ORG, dad, mine.id, { planKey: "full", name: "Yaw Family", agreed: true }), /already signed/);

  // Another family choosing the same way joins the same bills.
  const theirs = (await agreements.forParent(db, ORG, other)).find((a) => a.agreement_id === id);
  assert.equal(theirs.total, 1100);
  const second = await agreements.sign(db, ORG, other, theirs.id, { planKey: "two", name: "Efua Family", agreed: true });
  assert.deepEqual(second.billIds, signed.billIds);
  await assert.rejects(agreements.remove(db, ORG, id), /stays/);
});
