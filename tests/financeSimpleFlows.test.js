// The parent's payments and the class collections, end to end, against a running local copy of
// the app (BASE, default http://127.0.0.1:4344, started with PAYGIRA_FAKE_STRIPE=1) and the local
// test database (:55432). Makes its own students, parents, bills and collector; removes them (and
// restores the school's payment settings and the teacher's password) afterwards. Skips without
// the local database or the running copy.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const url = process.env.DB_CONNECTION_STRING || "";
const BASE = process.env.BASE || "http://127.0.0.1:4344";
process.env.PAYGIRA_FAKE_STRIPE = "1"; // the stand-in Stripe, for the daily run made in this process
const ORG = 63;
const STAFF = 240; // a manager of school 63
const COLLECTOR = 1004; // a teacher of school 63, made the collector of the test bill
let skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";

let db, bcrypt;
const made = { students: [], guardians: [], bills: [], sessions: [] };
let pspBefore = null;
let collectorBefore = null;

const tag = () => `ZS${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
// The school's own day (these tests use school 63, a United States school), not the UTC day: after 7 pm in New York they differ.
const schoolDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));
const today = schoolDay();
const plusDays = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function sessionFor(patch) {
  const sid = crypto.randomBytes(16).toString("hex");
  const sess = { cookie: { originalMaxAge: 86400000, expires: new Date(Date.now() + 86400000).toISOString(), httpOnly: true, path: "/" }, lastActivity: Date.now(), ...patch };
  await db.query("INSERT INTO user_sessions (sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sid, JSON.stringify(sess)]);
  made.sessions.push(sid);
  const sig = crypto.createHmac("sha256", "throwaway-load-test-secret").update(sid).digest("base64").replace(/=+$/, "");
  return "connect.sid=" + encodeURIComponent(`s:${sid}.${sig}`);
}
async function staffCookie(id) {
  const u = (await db.query("SELECT user_id, first_name, last_name, email, account_type::text AS account_type FROM users WHERE user_id=$1", [id])).rows[0];
  return sessionFor({ userId: id, user: u, userRole: u.account_type, accountType: u.account_type, firstName: u.first_name, lastName: u.last_name, userEmail: u.email, organizationId: ORG });
}
async function guardianCookie(id) {
  const g = (await db.query("SELECT first_name, last_name FROM guardian_profiles WHERE guardian_id=$1", [id])).rows[0];
  return sessionFor({ guardianId: id, userRole: "Guardian", accountType: "Guardian", firstName: g.first_name, lastName: g.last_name, organizationId: ORG });
}
const call = (path, cookie, opts = {}) => fetch(BASE + path, {
  redirect: "manual", ...opts,
  headers: { cookie, "user-agent": "Mozilla/5.0 local-test", origin: BASE, referer: BASE + "/", "sec-fetch-site": "same-origin", accept: "text/html,application/json", ...(opts.headers || {}) },
});
const form = (path, cookie, body, json = false) => call(path, cookie, {
  method: "POST",
  body: new URLSearchParams(body).toString(),
  headers: { "content-type": "application/x-www-form-urlencoded", ...(json ? { accept: "application/json", "x-requested-with": "XMLHttpRequest" } : {}) },
});
const jpost = (path, cookie, body) => call(path, cookie, {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", accept: "application/json", "x-requested-with": "XMLHttpRequest" },
});

async function student(first) {
  const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, 'Flows') RETURNING student_id", [ORG, first])).rows[0].student_id;
  made.students.push(id);
  return id;
}
async function parent(first, studentIds) {
  const email = `${tag().toLowerCase()}@example.invalid`;
  const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, 'Flows', $3) RETURNING guardian_id", [ORG, first, email])).rows[0].guardian_id;
  made.guardians.push(id);
  await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email) VALUES ($1, $2, $3)", [ORG, id, email]);
  for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
  return id;
}
async function bill(studentIds, amount, { due = plusDays(10), recurring = false, collector = false, title = "Fees" } = {}) {
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, recurrence, applies_to, due_date, recurrence_end_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status)
     VALUES ($1, $2, $3, $4, $5, 'students', $6, $7, TRUE, TRUE, TRUE, FALSE, FALSE, 'active') RETURNING bill_id`,
    [ORG, `${title} ${tag()}`, amount, recurring ? "recurring" : "one_time", recurring ? "weekly" : null, due, recurring ? plusDays(60) : null]
  )).rows[0].bill_id;
  made.bills.push(billId);
  const ids = [];
  for (const s of studentIds) {
    ids.push((await db.query("INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount) VALUES ($1, $2, $3, $4) RETURNING assignment_id", [ORG, billId, s, amount])).rows[0].assignment_id);
  }
  if (collector) await db.query("INSERT INTO finance_bill_collectors (bill_id, user_id, organization_id) VALUES ($1, $2, $3)", [billId, COLLECTOR, ORG]);
  return { billId, ids };
}
const assignment = async (id) => (await db.query("SELECT amount, amount_paid, status FROM finance_bill_assignments WHERE assignment_id=$1", [id])).rows[0];
const paymentsOf = async (id) => (await db.query("SELECT payment_id, amount::float AS amount, method, paid_by_guardian FROM finance_payments WHERE assignment_id=$1 ORDER BY payment_id", [id])).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
  if (skip) return;
  try { const h = await fetch(BASE + "/health"); if (!h.ok) skip = `no app at ${BASE}`; } catch (_) { skip = `no app at ${BASE}`; }
  if (skip) return;
  db = require("../config/db");
  bcrypt = require("bcryptjs");
  pspBefore = (await db.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [ORG])).rows[0] || null;
  // Office ways on: a bank account to transfer to; automatic payments offered.
  await db.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (organization_id) DO UPDATE SET data = finance_psp_settings.data || $2::jsonb`,
    [ORG, JSON.stringify({ bank_name: "Test Bank", bank_account_number: "000111222", bank_account_name: "Test School", autopay: "offered", shared_bills: "on" })]
  );
  collectorBefore = (await db.query("SELECT password FROM users WHERE user_id = $1", [COLLECTOR])).rows[0].password;
  await sleep(300);
});

test.after(async () => {
  if (skip) return;
  try {
    const ids = made.students;
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [ids])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_collection_signoffs WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_bill_collectors WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM finance_autopay_charges WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_pending_stripe_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM notifications WHERE organization_id = $1 AND title LIKE '%says they paid%' AND ref_id IN (SELECT assignment_id FROM finance_bill_assignments WHERE student_id = ANY($2::int[]))", [ORG, ids]).catch(() => {});
    await db.query("DELETE FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = ANY($2::int[])", [ORG, made.guardians]).catch(() => {});
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [ids]);
    await db.query("DELETE FROM finance_assignment_payer WHERE assignment_id IN (SELECT assignment_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[]))", [ids]).catch(() => {});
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
    if (collectorBefore != null) await db.query("UPDATE users SET password = $2 WHERE user_id = $1", [COLLECTOR, collectorBefore]);
    if (pspBefore) await db.query("UPDATE finance_psp_settings SET data = $2::jsonb WHERE organization_id = $1", [ORG, JSON.stringify(pspBefore.data)]);
    else await db.query("DELETE FROM finance_psp_settings WHERE organization_id = $1", [ORG]);
    await db.query("DELETE FROM user_sessions WHERE sid = ANY($1)", [made.sessions]);
  } finally {
    await db.end().catch(() => {});
  }
});

test("parent: a bank transfer tells the school, which records it; nothing is paid by a hand-made request", { skip }, async () => {
  const kid = await student("Ama");
  const mum = await parent("Esi", [kid]);
  const { ids: [aid] } = await bill([kid], 200);
  const g = await guardianCookie(mum);

  let page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /Fees ZS/);
  assert.match(page, /\$200\.00/);
  // The bank details are in the page's data for the pay window.
  assert.match(page, /Test Bank/);

  // A parent saying they sent a transfer never marks the bill paid: the school is told and
  // records it once the money is there (only Stripe or Paystack can prove money moved).
  const r = await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "75.00", method: "bank_transfer" });
  assert.equal(r.status, 302);
  assert.equal((await paymentsOf(aid)).length, 0);
  assert.equal((await assignment(aid)).status !== "paid", true);
  const told = (await db.query("SELECT count(*)::int AS n FROM notifications WHERE organization_id = $1 AND ref_id = $2 AND title LIKE '%says they paid by bank transfer%'", [ORG, aid])).rows[0].n;
  assert.ok(told >= 1, "the school's finance staff were told");
  // Card, Paystack, mobile money and "other" can't be recorded by hand either.
  for (const method of ["card", "stripe", "paystack", "mobile_money", "other"]) {
    await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "75.00", method, payment_reference: "made-up" });
  }
  assert.equal((await paymentsOf(aid)).length, 0);

  // The school records the transfer, naming the parent who paid.
  const staff = await staffCookie(STAFF);
  let rec = await (await jpost("/account/settings/finance/record/payment.json", staff, { assignment_id: aid, amount: "75.00", method: "bank_transfer", paid_by_guardian: mum })).json();
  assert.equal(rec.success, true, JSON.stringify(rec));
  const pays = await paymentsOf(aid);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].amount, 75);
  assert.equal(pays[0].method, "bank_transfer");
  assert.equal(Number(pays[0].paid_by_guardian), mum);
  let a = await assignment(aid);
  assert.equal(Number(a.amount_paid), 75);
  assert.equal(a.status, "partial");

  page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /\$125\.00/); // what is left
  assert.match(page, new RegExp(`/guardian/paygira/receipt/${pays[0].payment_id}`));
  const receipt = await call(`/guardian/paygira/receipt/${pays[0].payment_id}`, g);
  assert.equal(receipt.status, 200);
  const invoice = await call(`/guardian/paygira/invoice/${aid}`, g);
  assert.equal(invoice.status, 200);

  rec = await (await jpost("/account/settings/finance/record/payment.json", staff, { assignment_id: aid, amount: "125.00", method: "check" })).json();
  assert.equal(rec.success, true, JSON.stringify(rec));
  a = await assignment(aid);
  assert.equal(a.status, "paid");
  assert.equal(Number(a.amount_paid), 200);

  // Amounts that aren't real numbers are refused.
  for (const amount of ["NaN", "Infinity", "-5", "0"]) {
    const bad = await jpost("/account/settings/finance/record/payment.json", staff, { assignment_id: aid, amount, method: "cash" });
    assert.notEqual(bad.status, 200, `amount ${amount}`);
  }
  assert.equal((await paymentsOf(aid)).length, 2);

  const detail = await call(`/account/settings/finance/students/${kid}/detail.json`, staff);
  assert.equal(detail.status, 200);
  const text = JSON.stringify(await detail.json());
  assert.match(text, /bank_transfer|Bank transfer/i);
  assert.match(text, new RegExp(`"payment_id":${pays[0].payment_id}`));
});

test("parent: pays with available credit, never more than the credit or the bill", { skip }, async () => {
  const kid = await student("Kojo");
  const mum = await parent("Abena", [kid]);
  const { ids: [aid] } = await bill([kid], 60);
  await db.query("INSERT INTO finance_student_credits (organization_id, student_id, amount) VALUES ($1, $2, 25)", [ORG, kid]);
  const g = await guardianCookie(mum);
  const page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /\$25\.00/); // credit shown

  // Credit toward the bill; a "transfer" for the rest is only a word to the school.
  await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "35.00", method: "bank_transfer", apply_credit: "true" });
  assert.equal((await paymentsOf(aid)).length, 0);
  await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "0", apply_credit: "true" });
  const pays = await paymentsOf(aid);
  assert.deepEqual(pays.map((p) => [p.method, p.amount]), [["credit", 25]]);
  assert.ok(pays.every((p) => Number(p.paid_by_guardian) === mum));
  const a = await assignment(aid);
  assert.equal(Number(a.amount_paid), 25);
  assert.equal(a.status, "partial");
  const left = (await db.query("SELECT COALESCE(SUM(amount),0)::float AS b FROM finance_student_credits WHERE student_id = $1", [kid])).rows[0];
  assert.equal(left.b, 0);
  // No credit left: nothing more is recorded.
  await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "0", apply_credit: "true" });
  assert.equal((await paymentsOf(aid)).length, 1);
});

test("parent: pays one date of a repeating bill from credit", { skip }, async () => {
  const kid = await student("Yaw");
  const mum = await parent("Akua", [kid]);
  const { ids: [aid] } = await bill([kid], 20, { recurring: true, due: plusDays(-14) });
  await db.query("INSERT INTO finance_student_credits (organization_id, student_id, amount) VALUES ($1, $2, 100)", [ORG, kid]);
  const g = await guardianCookie(mum);
  const page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /Choose dates to pay/);
  const date = plusDays(-14);
  // A transfer by hand records nothing; credit pays the date.
  await form("/guardian/paygira/pay", g, { assignment_id: aid, occurrence_date: date, method: "bank_transfer" });
  assert.equal((await paymentsOf(aid)).length, 0);
  await form("/guardian/paygira/pay", g, { assignment_id: aid, occurrence_dates: date, apply_credit: "true", amount: "0" });
  const pays = await paymentsOf(aid);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].amount, 20);
  assert.equal(Number(pays[0].paid_by_guardian), mum);
  const d = (await db.query("SELECT occurrence_date::text AS d FROM finance_payments WHERE assignment_id=$1", [aid])).rows[0].d;
  assert.equal(d, date);
  // The same date again takes nothing more.
  await form("/guardian/paygira/pay", g, { assignment_id: aid, occurrence_dates: date, apply_credit: "true", amount: "0" });
  assert.equal((await paymentsOf(aid)).length, 1);
});

test("parent: automatic payments on, charged by the daily run, then off", { skip }, async () => {
  const features = require("../utils/shards/features");
  const realIsOn = features.isOn;
  features.isOn = () => true;
  try {
    const kid = await student("Efua");
    const mum = await parent("Maame", [kid]);
    const { ids: [aid] } = await bill([kid], 90, { due: plusDays(0) });
    const g = await guardianCookie(mum);

    let page = await (await call("/guardian/paygira", g)).text();
    assert.match(page, /Automatic payments/i);
    const setup = await (await jpost("/guardian/autopay/setup", g, {})).json();
    assert.equal(setup.success, true, JSON.stringify(setup));
    const on = await (await jpost("/guardian/autopay/on", g, { setup_intent_id: setup.setupIntentId })).json();
    assert.equal(on.success, true, JSON.stringify(on));
    page = await (await call("/guardian/paygira", g)).text();
    assert.match(page, /\bOn\b/);

    const autopay = require("../utils/paygira/autopay");
    await autopay.runSchool(db, ORG, { guardians: [mum], notify: false });
    const pays = await paymentsOf(aid);
    assert.equal(pays.length, 1, "one automatic payment");
    assert.equal(pays[0].amount, 90);
    assert.equal(Number(pays[0].paid_by_guardian), mum);
    assert.equal((await assignment(aid)).status, "paid");
    // Run again: never charged twice.
    await autopay.runSchool(db, ORG, { guardians: [mum], notify: false });
    assert.equal((await paymentsOf(aid)).length, 1);

    // (The page itself may show the run up to a minute late: the app keeps a parent's page for 60 s.)
    assert.equal((await call(`/guardian/paygira/receipt/${pays[0].payment_id}`, g)).status, 200);
    const off = await (await jpost("/guardian/autopay/off", g, {})).json();
    assert.equal(off.success, true);
    const row = (await db.query("SELECT active FROM finance_autopay WHERE guardian_id=$1", [mum])).rows[0];
    assert.ok(!row || row.active === false);
  } finally {
    features.isOn = realIsOn;
  }
});

test("parent: a bill shared 50/50 shows each parent half and refuses more", { skip }, async () => {
  const kid = await student("Nana");
  const mum = await parent("Ewura", [kid]);
  const dad = await parent("Kwesi", [kid]);
  const { ids: [aid] } = await bill([kid], 100);
  const staff = await staffCookie(STAFF);
  const saved = await jpost(`/account/settings/finance/students/${kid}/payers`, staff, { shares: [{ guardianId: mum, percent: 50 }, { guardianId: dad, percent: 50 }], soleParents: {} });
  assert.ok(saved.status < 400, `payers ${saved.status}`);

  const gm = await guardianCookie(mum);
  const gd = await guardianCookie(dad);
  const pm = await (await call("/guardian/paygira", gm)).text();
  assert.match(pm, /Your part: 50%/);
  assert.match(pm, /\$50\.00/);
  // More than their part: refused before any card is asked for.
  const over = await jpost("/guardian/paygira/stripe-intent", gm, { assignment_id: aid, amount: 80 });
  const overBody = await over.json().catch(() => ({}));
  assert.equal(over.status, 400);
  // Without the school's Stripe connected the window says so first; with it, the part is named.
  assert.match(String(overBody.message || ""), /Your part of this bill is \$50\.00|isn’t ready at your school yet|isn’t set up at your school yet/);
  assert.equal((await paymentsOf(aid)).length, 0);
  // The school records mum's half, named as hers.
  let rec = await (await jpost("/account/settings/finance/record/payment.json", staff, { assignment_id: aid, amount: "50.00", method: "check", paid_by_guardian: mum })).json();
  assert.equal(rec.success, true, JSON.stringify(rec));
  const pays = await paymentsOf(aid);
  assert.equal(pays.length, 1);
  assert.equal(Number(pays[0].paid_by_guardian), mum);
  // Mum's part is paid; the other parent still owes their half.
  const pm2 = await (await call("/guardian/paygira", gm)).text();
  assert.doesNotMatch(pm2, /Your part: 50%[\s\S]{0,400}Pay\b[^<]*\$50\.00/);
  const pd = await (await call("/guardian/paygira", gd)).text();
  assert.match(pd, /\$50\.00/);
  rec = await (await jpost("/account/settings/finance/record/payment.json", staff, { assignment_id: aid, amount: "50.00", method: "check", paid_by_guardian: dad })).json();
  assert.equal(rec.success, true, JSON.stringify(rec));
  assert.equal((await assignment(aid)).status, "paid");
});

test("parent: the pay window opens for a card bill when Stripe is not connected", { skip }, async () => {
  const kid = await student("Esi");
  const mum = await parent("Ato", [kid]);
  await bill([kid], 40);
  const g = await guardianCookie(mum);
  const res = await call("/guardian/paygira", g);
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.match(page, /id="pgPayForm"/);
  assert.match(page, /Pay online|Contact the school|school office/i);
  // A card payment is refused with words, not an error page.
  const aid = (await db.query("SELECT assignment_id FROM finance_bill_assignments WHERE student_id=$1", [kid])).rows[0].assignment_id;
  const intent = await jpost("/guardian/paygira/stripe-intent", g, { assignment_id: aid, amount: "40" });
  assert.ok(intent.status < 500, `stripe-intent answered ${intent.status}`);
  const body = await intent.json().catch(() => ({}));
  assert.ok(body.message || body.error || body.success, "an answer in words");
  const card = await form("/guardian/paygira/pay", g, { assignment_id: aid, amount: "40.00", method: "card" });
  assert.equal(card.status, 302);
  assert.equal((await paymentsOf(aid)).length, 0);
});

// The local copy's stand-in Stripe (utils/paygira/fakeStripeRoutes.js): the parent's browser confirms a payment and,
// days later, the bank pays or sends the debit back (Stripe's webhook, signed, reaches the real route).
const stripeConfirm = async (clientSecret, scenario) => (await fetch(BASE + "/__fake-stripe/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_secret: clientSecret, scenario }) })).json();
const stripeSettle = async (paymentIntent, result, message) => (await fetch(BASE + "/__fake-stripe/settle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payment_intent: paymentIntent, result, message }) })).json();

test("parent: a bank payment (ACH) is on its way, not paid; a second payment is refused; it counts once when the bank pays", { skip }, async () => {
  const kid = await student("Kwabena");
  const mum = await parent("Maame", [kid]);
  const { ids: [aid] } = await bill([kid], 450);
  const g = await guardianCookie(mum);
  const intent = await (await jpost("/guardian/paygira/stripe-intent", g, { assignment_id: aid, amount: "450" })).json();
  assert.equal(intent.success, true, JSON.stringify(intent));
  assert.ok(intent.paymentMethodTypes.includes("us_bank_account"), "a bank account is offered where Stripe has it on");
  const confirmed = await stripeConfirm(intent.clientSecret, "ach");
  assert.equal(confirmed.paymentIntent.status, "processing");
  const back = await call(`/guardian/paygira/stripe-return?payment_intent=${intent.paymentIntentId}`, g);
  assert.equal(back.status, 302);
  // Nothing is counted yet; the bill is still owed and says it is on its way.
  assert.equal((await paymentsOf(aid)).length, 0);
  assert.notEqual((await assignment(aid)).status, "paid");
  const page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /on its way/i);
  assert.match(page, /Bank payment of \$450\.00 on its way/);
  // The same bill can't be paid again while the debit is on its way.
  const again = await jpost("/guardian/paygira/stripe-intent", g, { assignment_id: aid, amount: "450" });
  assert.equal(again.status, 409);
  assert.match((await again.json()).message, /already on its way/);
  // The school's ledger shows it, still unpaid.
  const staff = await staffCookie(STAFF);
  const kidDetail = await (await call(`/account/settings/finance/students/${kid}/detail.json`, staff)).json();
  assert.equal(kidDetail.onTheWay.length, 1);
  assert.equal(kidDetail.onTheWay[0].amount, 450);

  // The bank pays (the event arrives twice: counted once).
  assert.equal((await stripeSettle(intent.paymentIntentId, "succeeded")).ok, true);
  assert.equal((await stripeSettle(intent.paymentIntentId, "succeeded")).ok, true);
  const pays = await paymentsOf(aid);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].amount, 450);
  assert.equal(pays[0].method, "us_bank_account");
  assert.equal(Number(pays[0].paid_by_guardian), mum);
  assert.equal((await assignment(aid)).status, "paid");
});

test("parent: a bank debit the bank sends back leaves the bill owed, tells the parent, and lets them pay again", { skip }, async () => {
  const kid = await student("Kwaku");
  const mum = await parent("Yaa", [kid]);
  const { ids: [aid] } = await bill([kid], 200);
  const g = await guardianCookie(mum);
  const intent = await (await jpost("/guardian/paygira/stripe-intent", g, { assignment_id: aid, amount: "200" })).json();
  await stripeConfirm(intent.clientSecret, "ach");
  await call(`/guardian/paygira/stripe-return?payment_intent=${intent.paymentIntentId}`, g);
  assert.equal((await stripeSettle(intent.paymentIntentId, "failed", "The bank returned the payment: insufficient funds (R01).")).ok, true);
  assert.equal((await paymentsOf(aid)).length, 0);
  assert.notEqual((await assignment(aid)).status, "paid");
  const row = (await db.query("SELECT status, last_error FROM finance_pending_stripe_payments WHERE payment_intent_id = $1", [intent.paymentIntentId])).rows[0];
  assert.equal(row.status, "failed");
  // The parent's page says so in plain words and the bill can be paid again.
  const page = await (await call("/guardian/paygira", g)).text();
  assert.match(page, /Your bank payment didn.t go through/);
  assert.match(page, /enough money/);
  const next = await jpost("/guardian/paygira/stripe-intent", g, { assignment_id: aid, amount: "200" });
  assert.equal(next.status, 200);
  const bell = (await db.query("SELECT title FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = $2 AND title LIKE '%bank payment didn%'", [ORG, mum])).rows;
  assert.equal(bell.length, 1, "told once on the bell");
  // A late "failed" event never undoes a payment that cleared.
  const kid2 = await student("Kofi");
  const mum2 = await parent("Efua", [kid2]);
  const { ids: [aid2] } = await bill([kid2], 80);
  const g2 = await guardianCookie(mum2);
  const i2 = await (await jpost("/guardian/paygira/stripe-intent", g2, { assignment_id: aid2, amount: "80" })).json();
  await stripeConfirm(i2.clientSecret, "ach");
  await stripeSettle(i2.paymentIntentId, "succeeded");
  assert.equal((await assignment(aid2)).status, "paid");
  await stripeSettle(i2.paymentIntentId, "failed"); // a failure after it cleared
  const after = await paymentsOf(aid2);
  if (after.length === 1) {
    // Refunds and returned payments off for this school: a late "failed" event never undoes a payment that cleared.
    assert.equal((await db.query("SELECT status FROM finance_pending_stripe_payments WHERE payment_intent_id = $1", [i2.paymentIntentId])).rows[0].status, "completed");
  } else {
    // On (utils/paygira/refunds.js, tests/paygiraReturns.test.js): the bank sent it back, so it is taken back once and the bill is owed again.
    assert.equal(after.length, 2);
    assert.equal(after.reduce((n, p) => n + Number(p.amount), 0), 0);
    assert.notEqual((await assignment(aid2)).status, "paid");
  }
});

test("class collection: tap, edit, mark several, sign off with the teacher's password", { skip }, async () => {
  const [k1, k2, k3] = [await student("Ada"), await student("Bea"), await student("Cy")];
  const { billId, ids: [a1, a2, a3] } = await bill([k1, k2, k3], 30, { collector: true, title: "Trip" });
  const password = `Pw-${tag()}!`;
  await db.query("UPDATE users SET password = $2 WHERE user_id = $1", [COLLECTOR, await bcrypt.hash(password, 10)]);
  const t = await staffCookie(COLLECTOR);

  const page = await (await call("/account/settings/my-paygira?embed=workspace", t, { headers: { "sec-fetch-dest": "iframe" } })).text();
  assert.match(page, /Trip ZS/);

  // One tap on Paid: the whole amount, cash.
  let r = await form("/account/settings/my-paygira/collect", t, { assignment_id: a1, amount: "30.00", method: "cash", embedMode: "workspace" }, true);
  let j = await r.json();
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.ok(j.payment.payment_id, "the tap returns the payment, so Receipt can show");
  assert.equal((await assignment(a1)).status, "paid");

  // Edit: a part payment by "other".
  r = await form("/account/settings/my-paygira/collect", t, { assignment_id: a2, amount: "10.00", method: "other", reference: "R-1", embedMode: "workspace" }, true);
  assert.equal((await r.json()).ok, true);
  const part = await assignment(a2);
  assert.equal(part.status, "partial");
  assert.equal(Number(part.amount_paid), 10);

  // Mark several: the rest of the second and the third.
  r = await jpost("/account/settings/my-paygira/collect/bulk", t, { method: "cash", reference: "", items: [{ assignment_id: a2, amount: 20 }, { assignment_id: a3, amount: 30 }] });
  j = await r.json();
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.equal(j.payments.length, 2);
  for (const id of [a1, a2, a3]) assert.equal((await assignment(id)).status, "paid");
  const total = (await db.query("SELECT COALESCE(SUM(amount),0)::float AS s FROM finance_payments WHERE bill_id=$1", [billId])).rows[0].s;
  assert.equal(total, 90);
  for (const p of (await paymentsOf(a1)).concat(await paymentsOf(a2), await paymentsOf(a3))) assert.ok(p.payment_id);

  // Sign-off: a wrong password is refused and nothing is recorded.
  r = await form("/account/settings/my-paygira/signoff", t, { bill_id: billId, full_name: "Hugo Teacher", password: "wrong-password" }, true);
  assert.notEqual((await r.json()).ok, true);
  assert.equal((await db.query("SELECT 1 FROM finance_collection_signoffs WHERE bill_id=$1", [billId])).rows.length, 0);

  r = await form("/account/settings/my-paygira/signoff", t, { bill_id: billId, full_name: "Hugo Teacher", password }, true);
  j = await r.json();
  assert.equal(j.ok, true, JSON.stringify(j));
  const so = (await db.query("SELECT signed_by_user_id, signed_by_name, student_count, total_collected::float AS total FROM finance_collection_signoffs WHERE bill_id=$1", [billId])).rows;
  assert.equal(so.length, 1);
  assert.equal(so[0].signed_by_user_id, COLLECTOR);
  assert.equal(so[0].student_count, 3);
  assert.equal(so[0].total, 90);

  // Signed off: collecting again is refused, and the bill leaves the collector's page.
  r = await form("/account/settings/my-paygira/collect", t, { assignment_id: a1, amount: "5.00", method: "cash" }, true);
  assert.notEqual((await r.json()).ok, true);
  const after = await (await call("/account/settings/my-paygira?embed=workspace", t, { headers: { "sec-fetch-dest": "iframe" } })).text();
  assert.doesNotMatch(after, /Trip ZS\w+ \(due/);
});

test("class collection: someone who isn't a collector can't collect", { skip }, async () => {
  const k = await student("Dee");
  const { ids: [aid] } = await bill([k], 15, { collector: false, title: "Books" });
  const t = await staffCookie(COLLECTOR);
  const r = await form("/account/settings/my-paygira/collect", t, { assignment_id: aid, amount: "15.00", method: "cash" }, true);
  assert.equal(r.status, 403);
  assert.equal((await paymentsOf(aid)).length, 0);
});
