// Automatic payments by kind of bill, and the school's rule for who must (utils/paygira/autopay.js).
// A parent chooses which kinds of bill (one-time, repeating, installments, a yearly agreement's) are paid
// automatically; everyone who had it on before keeps every kind. The school's Required can be for every
// family or chosen families, and for every kind or chosen kinds: a family it covers can't turn it off (the
// school can), and can't drop a required kind. A charge is still one per parent, bill and day. Runs on the
// local test database (:55432) with a stand-in Stripe; every row it makes is removed afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;
const outbox = path.join(os.tmpdir(), `autopay-rules-outbox-${process.pid}.ndjson`);
process.env.EMAIL_TEST_OUTBOX = outbox;

let db, autopay, fakeStripe, features, stripe;
const made = { students: [], guardians: [], bills: [], agreements: [] };
const tagText = `ZK${Date.now().toString(36)}`;
let pspBefore = null;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  features.isOn = () => true;
  db = require("../config/db");
  autopay = require("../utils/paygira/autopay");
  fakeStripe = require("../utils/paygira/fakeStripe");
  for (const name of ["2027-02-05_autopay_bank_account.sql", "2027-02-06_refunds.sql", "2027-02-07_autopay_rules.sql"]) {
    for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations", name), "utf8"))) await db.query(stmt);
  }
  stripe = fakeStripe.create();
  autopay.setStripeFactory(async () => ({ stripe, connectedAccountId: "acct_fake", publishableKey: "", fake: true, methods: ["card", "us_bank_account"] }));
  pspBefore = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0] || null;
  await setPsp({ autopay: "offered", autopay_rules: null });
});

test.after(async () => {
  if (skip) return;
  try {
    const ids = made.students;
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_agreement_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_agreements WHERE agreement_id = ANY($1::int[])", [made.agreements]);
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

const tag = () => `${tagText}${Math.floor(Math.random() * 100000)}`;
// The school's own day (these tests use school 63, a United States school), not the UTC day: after 7 pm in New York they differ.
const schoolDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));
const today = schoolDay();
async function setPsp(patch) {
  const current = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0];
  const data = { ...((current && current.data) || {}), ...patch };
  for (const k of Object.keys(data)) if (data[k] === null) delete data[k];
  await db.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET data = $2::jsonb, updated_at = NOW()`,
    [ORG, JSON.stringify(data)]
  );
}
async function student(first) {
  const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, $3) RETURNING student_id", [ORG, first, tagText])).rows[0].student_id;
  made.students.push(id);
  return id;
}
// A parent with a saved card and automatic payments on (since two days ago, so today's bills count).
async function onParent(first, studentIds, { kinds = null } = {}) {
  const email = `${tag().toLowerCase()}@example.invalid`;
  const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, $3, $4) RETURNING guardian_id", [ORG, first, tagText, email])).rows[0].guardian_id;
  made.guardians.push(id);
  await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email) VALUES ($1, $2, $3)", [ORG, id, email]);
  for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
  const customer = (await stripe.customers.create({})).id;
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2", [customer, id]);
  const pm = stripe.paymentMethods.add(customer, {});
  const card = (await db.query(
    "INSERT INTO guardian_payment_methods (guardian_id, organization_id, brand, last4, exp_month, exp_year, is_default, provider, external_payment_method_id) VALUES ($1,$2,'visa','4242',12,2030,TRUE,'stripe',$3) RETURNING card_id", [id, ORG, pm]
  )).rows[0].card_id;
  await db.query("INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active, turned_on_at, kinds) VALUES ($1,$2,$3,TRUE, NOW() - INTERVAL '2 days', $4::text[])", [ORG, id, card, kinds]);
  return id;
}
async function bill(studentId, amount, type, { due = today, agreement = false } = {}) {
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status)
     VALUES ($1, $2, $3, $4, 'students', $5, TRUE, TRUE, TRUE, FALSE, FALSE, 'active') RETURNING bill_id`,
    [ORG, `${type} ${tag()}`, amount, type, due]
  )).rows[0].bill_id;
  made.bills.push(billId);
  if (type === "recurring") await db.query("UPDATE finance_bills SET recurrence = 'monthly', recurrence_end_date = $2 WHERE bill_id = $1", [billId, due]);
  if (agreement) {
    const agreementId = (await db.query("INSERT INTO finance_agreements (organization_id, title, first_due) VALUES ($1, $2, $3) RETURNING agreement_id", [ORG, `Agreement ${tag()}`, due])).rows[0].agreement_id;
    made.agreements.push(agreementId);
    await db.query("INSERT INTO finance_agreement_bills (agreement_id, organization_id, plan_key, part, bill_id) VALUES ($1, $2, 'full', 1, $3)", [agreementId, ORG, billId]);
  }
  const assignmentId = (await db.query("INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount) VALUES ($1, $2, $3, $4) RETURNING assignment_id", [ORG, billId, studentId, amount])).rows[0].assignment_id;
  return { billId, assignmentId };
}
const paidIds = async (assignmentIds) => (await db.query("SELECT assignment_id FROM finance_autopay_charges WHERE assignment_id = ANY($1::int[]) AND status = 'paid' ORDER BY assignment_id", [assignmentIds])).rows.map((r) => r.assignment_id);
const run = (guardians, extra = {}) => autopay.runSchool(db, ORG, { today, notify: false, guardians, ...extra });

test("kinds: a bill is one-time, repeating, an installment or a yearly agreement's; the rules read plainly", { skip }, () => {
  assert.deepEqual(autopay.KINDS, ["one_time", "recurring", "installment", "agreement"]);
  // The school's rule: nothing chosen is "every kind" / "every family"; every kind ticked is the same.
  assert.deepEqual(autopay.rulesOf({}), { kinds: [], families: [] });
  assert.deepEqual(autopay.rulesOf({ autopay_rules: { kinds: ["installment"], families: [3, "3", 4, -1, "x"] } }), { kinds: ["installment"], families: [3, 4] });
  assert.deepEqual(autopay.rulesOf({ autopay_rules: { kinds: autopay.KINDS, families: [] } }).kinds, []);
  assert.deepEqual(autopay.cleanRules({ scope: "all", kinds: ["recurring", "nonsense"], families: [9] }), { kinds: ["recurring"], families: [] });
  assert.deepEqual(autopay.cleanRules({ scope: "chosen", kinds: [], families: [9, 9, 10] }), { kinds: [], families: [9, 10] });
  // Who is required of what.
  assert.deepEqual(autopay.requirementFor({ autopay: "offered", autopay_rules: { kinds: ["installment"] } }, 1), { on: false, kinds: [] });
  assert.deepEqual(autopay.requirementFor({ autopay: "required" }, 1), { on: true, kinds: autopay.KINDS });
  assert.deepEqual(autopay.requirementFor({ autopay: "required", autopay_rules: { kinds: ["installment"] } }, 1), { on: true, kinds: ["installment"] });
  assert.deepEqual(autopay.requirementFor({ autopay: "required", autopay_rules: { families: [7] } }, 1), { on: false, kinds: [] });
  assert.deepEqual(autopay.requirementFor({ autopay: "required", autopay_rules: { families: [7], kinds: ["agreement"] } }, 7), { on: true, kinds: ["agreement"] });
  // What a parent pays automatically: everything unless they chose, and always what is required.
  assert.deepEqual(autopay.kindsFor({}, { on: false, kinds: [] }), autopay.KINDS);
  assert.deepEqual(autopay.kindsFor({ kinds: ["one_time"] }, { on: false, kinds: [] }), ["one_time"]);
  assert.deepEqual(autopay.kindsFor({ kinds: ["one_time"] }, { on: true, kinds: ["installment"] }), ["one_time", "installment"]);
});

test("a parent who had it on before (no choice made) pays every kind; the daily run charges all of them, once", { skip }, async () => {
  await setPsp({ autopay: "offered", autopay_rules: null });
  const kid = await student("Ama");
  const mum = await onParent("Esi", [kid]);
  const a = await bill(kid, 10, "one_time");
  const b = await bill(kid, 20, "installment");
  const c = await bill(kid, 30, "recurring");
  const d = await bill(kid, 40, "one_time", { agreement: true });
  const result = await run([mum]);
  assert.equal(result.paid, 4);
  assert.deepEqual(await paidIds([a, b, c, d].map((x) => x.assignmentId)), [a, b, c, d].map((x) => x.assignmentId).sort((x, y) => x - y));
  // Never twice: the next runs charge nothing and ask Stripe for nothing.
  const asked = stripe.calls.filter((x) => x[0] === "paymentIntents.create").length;
  assert.equal((await run([mum])).paid, 0);
  assert.equal((await run([mum], { today: schoolDay(1) })).paid, 0);
  assert.equal(stripe.calls.filter((x) => x[0] === "paymentIntents.create").length, asked);
  const state = await autopay.parentState(db, ORG, mum);
  assert.deepEqual(state.kinds.map((k) => [k.key, k.on, k.required]), [["one_time", true, false], ["recurring", true, false], ["installment", true, false], ["agreement", true, false]]);
});

test("a parent who chose only some kinds: the daily run charges those kinds only, and the page counts only those as coming up", { skip }, async () => {
  await setPsp({ autopay: "offered", autopay_rules: null });
  const kid = await student("Kofi");
  const mum = await onParent("Abena", [kid], { kinds: ["one_time", "installment"] });
  const one = await bill(kid, 10, "one_time");
  const inst = await bill(kid, 20, "installment");
  const rec = await bill(kid, 30, "recurring");
  const agr = await bill(kid, 40, "installment", { agreement: true });
  assert.equal((await run([mum])).paid, 2);
  assert.deepEqual(await paidIds([one, inst, rec, agr].map((x) => x.assignmentId)), [one.assignmentId, inst.assignmentId].sort((x, y) => x - y));
  const state = await autopay.parentState(db, ORG, mum);
  assert.deepEqual(state.kinds.filter((k) => k.on).map((k) => k.key), ["one_time", "installment"]);
  // An agreement's bill is an agreement's even though it is an installment bill.
  const items = await autopay.itemsFor(db, ORG, mum, { to: today });
  assert.equal(items.find((i) => i.assignmentId === agr.assignmentId).kind, "agreement");
  assert.equal(items.find((i) => i.assignmentId === rec.assignmentId).kind, "recurring");
  assert.equal(items.find((i) => i.assignmentId === inst.assignmentId), undefined, "a paid one is gone");
  // Choosing again: all four stores "every kind"; none is refused; only a parent with it on can choose.
  await autopay.setKinds(db, ORG, mum, ["one_time", "recurring", "installment", "agreement"]);
  assert.equal((await db.query("SELECT kinds FROM finance_autopay WHERE guardian_id = $1", [mum])).rows[0].kinds, null);
  await assert.rejects(autopay.setKinds(db, ORG, mum, []), /at least one kind/);
  await assert.rejects(autopay.setKinds(db, ORG, mum, ["nonsense"]), /at least one kind/);
  assert.equal((await run([mum])).paid, 2, "the kinds left out earlier are paid now");
  const stranger = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'No', $2) RETURNING guardian_id", [ORG, tagText])).rows[0].guardian_id;
  made.guardians.push(stranger);
  await assert.rejects(autopay.setKinds(db, ORG, stranger, ["one_time"]), /Turn on automatic payments first/);
  await autopay.setKinds(db, ORG, mum, ["recurring"]);
  assert.deepEqual((await db.query("SELECT kinds FROM finance_autopay WHERE guardian_id = $1", [mum])).rows[0].kinds, ["recurring"]);
});

test("required for every family and every kind: a parent can't turn it off or drop a kind; the school can turn it off", { skip }, async () => {
  await setPsp({ autopay: "required", autopay_rules: null });
  const kid = await student("Yaw");
  const mum = await onParent("Akua", [kid]);
  await assert.rejects(autopay.turnOff(db, ORG, mum), /asks every family to pay automatically/);
  await assert.rejects(autopay.setKinds(db, ORG, mum, ["one_time"]), /asks you to pay/);
  const state = await autopay.parentState(db, ORG, mum);
  assert.deepEqual(state.required, { on: true, kinds: autopay.KINDS });
  assert.ok(state.kinds.every((k) => k.on && k.required));
  assert.equal((await db.query("SELECT active FROM finance_autopay WHERE guardian_id = $1", [mum])).rows[0].active, true);
  // The school can (Family accounts › Turn off).
  assert.equal(await autopay.staffTurnOff(db, ORG, kid, mum), true);
  assert.equal((await db.query("SELECT active FROM finance_autopay WHERE guardian_id = $1", [mum])).rows[0].active, false);
});

test("required for one kind of bill: it can't be turned off or dropped, the other kinds are the family's choice", { skip }, async () => {
  await setPsp({ autopay: "required", autopay_rules: { kinds: ["installment"], families: [] } });
  const kid = await student("Efua");
  const mum = await onParent("Ama2", [kid], { kinds: ["one_time"] });
  // What they chose is kept, and the required kind is added.
  let state = await autopay.parentState(db, ORG, mum);
  assert.deepEqual(state.kinds.filter((k) => k.on).map((k) => k.key), ["one_time", "installment"]);
  assert.deepEqual(state.kinds.filter((k) => k.required).map((k) => k.key), ["installment"]);
  const one = await bill(kid, 10, "one_time");
  const inst = await bill(kid, 20, "installment");
  const rec = await bill(kid, 30, "recurring");
  assert.equal((await run([mum])).paid, 2);
  assert.deepEqual(await paidIds([one, inst, rec].map((x) => x.assignmentId)), [one.assignmentId, inst.assignmentId].sort((x, y) => x - y));
  await assert.rejects(autopay.turnOff(db, ORG, mum), /pay installment plans automatically/);
  await assert.rejects(autopay.setKinds(db, ORG, mum, ["one_time", "recurring"]), /installment plans automatically/);
  await autopay.setKinds(db, ORG, mum, ["installment", "recurring"]);
  state = await autopay.parentState(db, ORG, mum);
  assert.deepEqual(state.kinds.filter((k) => k.on).map((k) => k.key), ["recurring", "installment"]);
});

test("required for chosen families only: they can't turn it off; everyone else can, and is only offered it", { skip }, async () => {
  const kid1 = await student("Esi2");
  const kid2 = await student("Kojo2");
  const chosen = await onParent("Adwoa", [kid1]);
  const other = await onParent("Kwame", [kid2]);
  await setPsp({ autopay: "required", autopay_rules: { kinds: [], families: [chosen] } });
  await assert.rejects(autopay.turnOff(db, ORG, chosen), /asks every family|asks families/);
  assert.equal((await autopay.parentState(db, ORG, other)).required.on, false);
  await autopay.turnOff(db, ORG, other);
  assert.equal((await db.query("SELECT active FROM finance_autopay WHERE guardian_id = $1", [other])).rows[0].active, false);
  // Changing who is chosen takes effect straight away.
  await setPsp({ autopay: "required", autopay_rules: { kinds: [], families: [other] } });
  await autopay.turnOff(db, ORG, chosen);
  assert.equal((await db.query("SELECT active FROM finance_autopay WHERE guardian_id = $1", [chosen])).rows[0].active, false);
  // Off for the school again: nobody is required, everyone may switch.
  await setPsp({ autopay: "offered", autopay_rules: { kinds: ["installment"], families: [other] } });
  assert.equal((await autopay.parentState(db, ORG, other)).required.on, false);
  await autopay.turnOff(db, ORG, other);
});

test("the school's side: the student's panel says who pays automatically, whether it is required and which kinds", { skip }, async () => {
  await setPsp({ autopay: "required", autopay_rules: { kinds: ["installment"], families: [] } });
  const kid = await student("Nii");
  const mum = await onParent("Maame", [kid], { kinds: ["one_time", "installment"] });
  const rows = await autopay.forStudent(db, ORG, kid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].guardianId, mum);
  assert.equal(rows[0].required, true);
  assert.equal(rows[0].kinds, "One-time bills, Installment plans");
  await setPsp({ autopay: "offered", autopay_rules: null });
  const plain = await autopay.forStudent(db, ORG, kid);
  assert.equal(plain[0].required, false);
  await db.query("UPDATE finance_autopay SET kinds = NULL WHERE guardian_id = $1", [mum]);
  assert.equal((await autopay.forStudent(db, ORG, kid))[0].kinds, "");
});

test("the settings save keeps only this school's parents and normal rules (pspSavePost)", { skip }, async () => {
  const fin = require("../controllers/financeController");
  const kid = await student("Ewura");
  const mine = await onParent("Dede", [kid]);
  const foreign = (await db.query("SELECT guardian_id FROM guardian_profiles WHERE organization_id <> $1 LIMIT 1", [ORG])).rows[0];
  const req = {
    session: { organizationId: ORG, userId: null, user: {}, accountType: "Organization", userRole: "Organization" },
    params: { provider: "general" }, body: { autopay: "required", autopay_rules: { scope: "chosen", kinds: ["installment", "bogus"], families: [mine, 999999999, ...(foreign ? [foreign.guardian_id] : [])] } },
    flash() { return []; }, ip: "127.0.0.1", app: { get: () => db },
  };
  const res = { redirect() {}, status() { return res; }, json() { return res; } };
  await fin.pspSavePost(req, res);
  const saved = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0].data;
  assert.equal(saved.autopay, "required");
  assert.deepEqual(saved.autopay_rules, { kinds: ["installment"], families: [mine] });
});
