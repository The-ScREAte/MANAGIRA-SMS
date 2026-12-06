"use strict";

// Automatic payments (feature paygira_autopay). The school chooses in PayGira › Settings: off,
// offered (each family decides) or required (families are asked to turn it on). A parent turns it
// on in their Finance page with a saved card made ready for payments without them (a Stripe
// SetupIntent with usage "off_session"), and from then on each bill is paid on its due date: once a
// day the `paygira-autopay` job charges whatever is due for each parent who has it on.
//
// A bill is never charged twice for one day: finance_autopay_charges has one row per parent, bill
// and due day (its unique key), claimed before Stripe is asked, and each Stripe request carries an
// idempotency key made from that row. A charge whose answer was lost is looked up again by its
// payment, never charged again. A declined card is tried twice more, three days apart; a card that
// needs the parent (authentication) is never retried: the parent is emailed to pay on the page.
// The payment is saved by the same code as the parent's own payments (finalizePendingGuardian…),
// so the ledger, receipts and the school's payout are the same, and a shared bill (payerShares)
// charges only this parent's part.
//
// A parent can pay from a card or a US bank account (ACH). A bank account is saved with a SetupIntent
// for us_bank_account; it may first have to be verified with two small deposits (verification
// 'pending': nothing is charged until Stripe says it is verified). A bank debit takes days: the charge
// is 'charging' with its payment recorded as "on its way" (finance_pending_stripe_payments status
// 'processing', so the bill can't be paid a second time and the Stripe webhook counts it when it
// clears, or marks it failed when the bank sends it back).

const { schemaHas } = require("../schemaHas");
const payerShares = require("./payerShares");

const MAX_TRIES = 3;
const RETRY_DAYS = 3;
const SETTINGS = ["off", "offered", "required"];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fin = () => require("../../controllers/financeController")._internal;

function isOn(organizationId) {
  try { return require("../shards/features").isOn("paygira_autopay", { organizationId }); } catch (_) { return false; }
}

async function ready(db) {
  return schemaHas(db, { tables: ["finance_autopay", "finance_autopay_charges"] }).catch(() => false);
}

// The bank-account columns (2027-02-05_autopay_bank_account.sql). Without them only cards are offered.
async function bankReady(db) {
  return schemaHas(db, { columns: [["finance_autopay", "method_type"], ["finance_autopay", "verification"], ["finance_autopay_charges", "method_type"]] }).catch(() => false);
}

// The ways this school's parents can pay automatically: a card always; a US bank account where Managira's
// Stripe has it on, the school offers it (PayGira › Settings) and the school bills in dollars.
async function methodsFor(db, psp, stripeCtx, organizationId) {
  const methods = ["card"];
  if (!(await bankReady(db))) return methods;
  if (Array.isArray(stripeCtx.methods)) return stripeCtx.methods.filter((m) => m === "card" || m === "us_bank_account");
  try {
    const stripeMethods = require("../stripeMethods");
    const available = await stripeMethods.platformMethods(stripeCtx.secretKey);
    const on = stripeMethods.checkoutFor(available, stripeMethods.chosenBy(psp)).types.includes("us_bank_account");
    if (on && String(await currencyOf(organizationId)).toUpperCase() === "USD") methods.push("us_bank_account");
  } catch (_) { /* cards only */ }
  return methods;
}

function settingOf(psp) {
  const value = String((psp && psp.autopay) || "off").toLowerCase();
  return SETTINGS.includes(value) ? value : "off";
}

// ---------- kinds of bill, and what the school requires ----------
// A parent chooses which kinds of bill are paid automatically. A bill's kind is the way it was made: a
// yearly agreement's bill, an installment plan, a repeating bill or a one-time bill (bills have no other
// category). finance_autopay.kinds NULL = every kind (everyone who turned it on before kinds existed).
const KINDS = ["one_time", "recurring", "installment", "agreement"];
const KIND_LABELS = { one_time: "One-time bills", recurring: "Repeating bills", installment: "Installment plans", agreement: "Yearly agreements" };
const cleanKinds = (list) => KINDS.filter((k) => (Array.isArray(list) ? list : []).map(String).includes(k));

// The school's rule for who must pay automatically, only used while the school's setting is "required":
// { kinds: [] (every kind), families: [] (every family; else parent ids) }.
function rulesOf(psp) {
  const raw = (psp && psp.autopay_rules) || {};
  return {
    kinds: cleanKinds(raw.kinds).length === KINDS.length ? [] : cleanKinds(raw.kinds),
    families: [...new Set((Array.isArray(raw.families) ? raw.families : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 2000),
  };
}
function cleanRules(input) {
  const raw = input && typeof input === "object" ? input : {};
  const scopeChosen = raw.scope === undefined ? true : String(raw.scope) === "chosen";
  return rulesOf({ autopay_rules: { kinds: raw.kinds, families: scopeChosen ? raw.families : [] } });
}
// What the school requires of one parent: { on, kinds } (kinds: the ones that can't be turned off).
function requirementFor(psp, guardianId) {
  if (settingOf(psp) !== "required") return { on: false, kinds: [] };
  const rules = rulesOf(psp);
  if (rules.families.length && !rules.families.includes(Number(guardianId))) return { on: false, kinds: [] };
  return { on: true, kinds: rules.kinds.length ? rules.kinds : KINDS.slice() };
}
// The kinds a parent has chosen (everything when they never chose), always including what is required of them.
function kindsFor(more, requirement) {
  const chosen = more && Array.isArray(more.kinds) ? cleanKinds(more.kinds) : KINDS.slice();
  return KINDS.filter((k) => chosen.includes(k) || requirement.kinds.includes(k));
}

// ---------- Stripe ----------
// Tests hand in their own Stripe (setStripeFactory). A local copy started with
// PAYGIRA_FAKE_STRIPE=1 uses utils/paygira/fakeStripe.js, so the whole flow can be seen without
// Stripe; never on Render, and only with a database on this machine.
let stripeFactory = null;
function setStripeFactory(fn) { stripeFactory = fn; }
const fakeAllowed = () => require("./fakeStripe").allowed();

async function stripeFor(organizationId) {
  if (stripeFactory) return stripeFactory(organizationId);
  if (fakeAllowed()) return { stripe: require("./fakeStripe").shared(), connectedAccountId: "acct_fake", publishableKey: "", secretKey: require("./fakeStripe").FAKE_SECRET_KEY, fake: true };
  const f = fin();
  const [psp, profile] = await Promise.all([f.loadPspSettings(organizationId), f.loadOrganizationProfile(organizationId)]);
  const runtime = await f.resolveFinanceStripeRuntime(organizationId, psp, profile);
  if (!runtime.stripeOn || !runtime.connectedAccountId) return null;
  return { stripe: f.getFinanceStripeClient(runtime), connectedAccountId: runtime.connectedAccountId, publishableKey: runtime.publishableKey, secretKey: runtime.secretKey, fake: false };
}

// The school's choice and whether parents can use it now.
async function schoolState(db, organizationId) {
  if (!isOn(organizationId) || !(await ready(db))) return { feature: false, setting: "off", available: false };
  const psp = await fin().loadPspSettings(organizationId);
  const setting = settingOf(psp);
  if (setting === "off") return { feature: true, setting, available: false };
  const stripe = await stripeFor(organizationId).catch(() => null);
  const methods = stripe ? await methodsFor(db, psp, stripe, organizationId) : ["card"];
  return { feature: true, setting, available: Boolean(stripe), fake: Boolean(stripe && stripe.fake), publishableKey: stripe ? stripe.publishableKey : "", methods };
}

// ---------- what a parent owes, and when ----------
// Each bill (and each date of a repeating bill) this parent pays, with what is left of it for them:
// [{ assignmentId, billId, studentId, studentName, billTitle, dueOn, occurrenceDate, amount, acceptsCard }].
async function itemsFor(db, organizationId, guardianId, { to } = {}) {
  const { rows } = await db.query(
    `SELECT a.*, b.title AS bill_title, b.due_date, b.bill_type, b.recurrence, b.recurrence_end_date,
            b.term_id, b.exclude_non_school_days, b.accepts_card, tm.end_date AS term_end_date,
            s.first_name, s.last_name
       FROM finance_bill_assignments a
       JOIN finance_bills b ON b.bill_id = a.bill_id
       JOIN students s ON s.student_id = a.student_id AND s.organization_id = $1
       LEFT JOIN terms tm ON tm.term_id = b.term_id
      WHERE a.organization_id = $1 AND a.status NOT IN ('cancelled', 'paid')
        AND COALESCE(b.status, 'active') = 'active'
        AND EXISTS (SELECT 1 FROM guardian_students gs WHERE gs.student_id = a.student_id AND gs.guardian_id = $2)`,
    [organizationId, guardianId]
  );
  if (!rows.length) return [];
  const f = fin();
  const schedule = f.createBillScheduleContextLoader(db, organizationId);
  let assignments = await Promise.all(rows.map((row) => f.enrichScheduledAssignment(row, schedule)));
  // Which of these bills came from a yearly agreement.
  let agreementBills = new Set();
  if (await schemaHas(db, { tables: ["finance_agreement_bills"] }).catch(() => false)) {
    agreementBills = new Set((await db.query("SELECT bill_id FROM finance_agreement_bills WHERE organization_id = $1 AND bill_id = ANY($2::int[])", [organizationId, [...new Set(rows.map((r) => r.bill_id))]])).rows.map((r) => r.bill_id));
  }
  const kindOfRow = (a) => (agreementBills.has(a.bill_id) ? "agreement" : (String(a.bill_type) === "installment" ? "installment" : (String(a.bill_type) === "recurring" ? "recurring" : "one_time")));
  const recurringIds = assignments.filter((a) => String(a.bill_type) === "recurring").map((a) => a.assignment_id);
  if (recurringIds.length) {
    const paid = await db.query(
      `SELECT assignment_id, occurrence_date::text AS d, COALESCE(SUM(amount), 0) AS paid
         FROM finance_payments WHERE organization_id = $1 AND assignment_id = ANY($2::int[]) AND occurrence_date IS NOT NULL
        GROUP BY assignment_id, occurrence_date`,
      [organizationId, recurringIds]
    );
    const byAssignment = {};
    for (const r of paid.rows) (byAssignment[r.assignment_id] = byAssignment[r.assignment_id] || {})[r.d] = Number(r.paid);
    assignments = assignments.map((a) => ({ ...a, occurrence_payments: byAssignment[a.assignment_id] || {} }));
  }
  // A shared bill: this parent's part only (and nothing for a bill another parent pays alone).
  assignments = (await payerShares.forParent(db, organizationId, guardianId, assignments)).assignments;

  const limit = to ? String(to).slice(0, 10) : null;
  const items = [];
  const name = (a) => [a.first_name, a.last_name].filter(Boolean).join(" ").trim();
  for (const a of assignments) {
    const base = { assignmentId: a.assignment_id, billId: a.bill_id, studentId: a.student_id, studentName: name(a), billTitle: a.bill_title, acceptsCard: Boolean(a.accepts_card), kind: kindOfRow(a) };
    if (String(a.bill_type) === "recurring") {
      const paid = a.occurrence_payments || {};
      for (const date of a.scheduled_occurrence_dates || []) {
        const day = String(date).slice(0, 10);
        if (limit && day > limit) continue;
        const left = round2(Number(a.amount || 0) - Number(paid[day] || 0));
        if (left > 0) items.push({ ...base, dueOn: day, occurrenceDate: day, amount: left });
      }
    } else {
      const due = a.due_date ? new Date(a.due_date).toISOString().slice(0, 10) : null;
      if (!due || (limit && due > limit)) continue;
      const left = round2(a.scheduled_outstanding_total != null
        ? a.scheduled_outstanding_total
        : Number(a.amount || 0) + Number(a.late_fee_applied || 0) - Number(a.amount_paid || 0));
      if (left > 0) items.push({ ...base, dueOn: due, occurrenceDate: null, amount: left });
    }
  }
  return items.sort((x, y) => x.dueOn.localeCompare(y.dueOn) || x.studentName.localeCompare(y.studentName));
}

const todayKey = (now = new Date()) => now.toISOString().slice(0, 10);
// A school's own day: a bill due "today" is due in the school's time zone (utils/schoolTime.js), so a
// school in Ghana and one in California are each charged on their own date. Falls back to the server's day.
const schoolDay = async (organizationId, at) => {
  try { return await require("../schoolTime").today(organizationId, at); } catch (_e) { return todayKey(); }
};
const schoolZone = async (organizationId) => {
  try { return await require("../schoolTime").zoneOf(organizationId); } catch (_e) { return "UTC"; }
};
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---------- a parent's own state ----------
async function parentState(db, organizationId, guardianId, opts = {}) {
  const today = opts.today || await schoolDay(organizationId);
  const school = await schoolState(db, organizationId);
  if (!school.feature || school.setting === "off") return { school, shown: false };
  const [rowR, recentR] = await Promise.all([
    db.query(
      `SELECT ap.active, ap.card_id, ap.turned_on_at, pm.brand, pm.last4, pm.exp_month, pm.exp_year, pm.external_payment_method_id,
              to_jsonb(ap) AS more
         FROM finance_autopay ap
         LEFT JOIN guardian_payment_methods pm ON pm.card_id = ap.card_id AND pm.guardian_id = ap.guardian_id AND pm.organization_id = ap.organization_id
        WHERE ap.organization_id = $1 AND ap.guardian_id = $2`,
      [organizationId, guardianId]
    ),
    db.query(
      `SELECT c.charge_id, c.due_on::text AS due_on, c.amount, c.status, c.message, c.updated_at, b.title AS bill_title
         FROM finance_autopay_charges c LEFT JOIN finance_bills b ON b.bill_id = c.bill_id
        WHERE c.organization_id = $1 AND c.guardian_id = $2
        ORDER BY c.updated_at DESC LIMIT 5`,
      [organizationId, guardianId]
    ),
  ]);
  const row = rowR.rows[0] || null;
  const on = Boolean(row && row.active);
  const more = (row && row.more) || {};
  const method = more.method_type === "us_bank_account" ? "us_bank_account" : "card";
  const card = method === "card" && row && row.card_id && row.last4 ? { cardId: row.card_id, brand: row.brand || "Card", last4: row.last4, expMonth: row.exp_month, expYear: row.exp_year } : null;
  const bank = method === "us_bank_account" && more.bank_payment_method_id ? { name: more.bank_name || "Your bank", last4: more.bank_last4 || "", verification: more.verification || "" } : null;
  // A bank account waiting for its two small deposits: ask Stripe whether it has been verified since.
  if (bank && bank.verification === "pending" && more.setup_intent_id) {
    const verified = await refreshVerification(db, organizationId, guardianId, more.setup_intent_id).catch(() => null);
    if (verified) bank.verification = verified === "verified" ? "" : verified;
  }
  const psp = await fin().loadPspSettings(organizationId);
  const requirement = requirementFor(psp, guardianId);
  const kinds = kindsFor(more, requirement);
  // Only the kinds this parent pays automatically are counted as coming up.
  const items = (await itemsFor(db, organizationId, guardianId, { to: addDays(today, 62) })).filter((i) => !on || kinds.includes(i.kind));
  const card_items = items.filter((i) => i.acceptsCard);
  const since = row && row.turned_on_at ? await schoolDay(organizationId, new Date(row.turned_on_at)) : today;
  const dueNow = card_items.filter((i) => i.dueOn < (on ? since : today) || (!on && i.dueOn <= today));
  const next = card_items.find((i) => i.dueOn > today) || null;
  const nextDay = next ? card_items.filter((i) => i.dueOn === next.dueOn) : [];
  const problem = recentR.rows.find((c) => c.status === "failed" || c.status === "needs_action") || null;
  return {
    school,
    shown: true,
    on,
    method,
    card,
    bank,
    needsCard: on && !card && !bank,
    required: requirement,
    kinds: KINDS.map((key) => ({ key, label: KIND_LABELS[key], on: kinds.includes(key), required: requirement.kinds.includes(key) })),
    dueNow: { count: dueNow.length, amount: round2(dueNow.reduce((s, i) => s + i.amount, 0)) },
    next: next ? { dueOn: next.dueOn, amount: round2(nextDay.reduce((s, i) => s + i.amount, 0)), items: nextDay.map((i) => ({ billTitle: i.billTitle, studentName: i.studentName, amount: i.amount })) } : null,
    recent: recentR.rows.map((c) => ({ dueOn: c.due_on, amount: Number(c.amount), status: c.status, billTitle: c.bill_title || "Bill", message: c.message || "" })),
    problem: problem ? { status: problem.status, billTitle: problem.bill_title || "Bill", amount: Number(problem.amount), message: problem.message || "" } : null,
  };
}

class AutopayError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function stripeCustomerOf(db, stripe, organizationId, guardianId) {
  const row = (await db.query(
    `SELECT gp.stripe_customer_id, gp.first_name, gp.last_name, COALESCE(NULLIF(gp.email, ''), ga.login_email) AS email
       FROM guardian_profiles gp LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
      WHERE gp.guardian_id = $1 AND gp.organization_id = $2 LIMIT 1`,
    [guardianId, organizationId]
  )).rows[0];
  if (!row) throw new AutopayError("Your account wasn't found. Sign in again.", 401);
  if (row.stripe_customer_id) return row.stripe_customer_id;
  const name = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
  const customer = await stripe.customers.create({
    ...(row.email ? { email: row.email } : {}),
    ...(name ? { name } : {}),
    metadata: { guardian_id: String(guardianId), organization_id: String(organizationId) },
  });
  await db.query("UPDATE guardian_profiles SET stripe_customer_id = $1 WHERE guardian_id = $2 AND organization_id = $3", [customer.id, guardianId, organizationId]);
  return customer.id;
}

// Step 1 of turning it on: a SetupIntent that makes a card ready for payments without the parent
// (a saved card is confirmed again; a new one is typed in the page's card box).
async function startSetup(db, organizationId, guardianId, { cardId = null, method = "card" } = {}) {
  const school = await schoolState(db, organizationId);
  if (!school.available) throw new AutopayError("Automatic payments aren't available at your school yet.");
  const { stripe } = await stripeFor(organizationId);
  const customer = await stripeCustomerOf(db, stripe, organizationId, guardianId);
  if (method === "us_bank_account") {
    if (!(school.methods || []).includes("us_bank_account")) throw new AutopayError("Paying from a bank account isn't available at your school yet.");
    // The parent links the account in Stripe's own window (instant check with their bank, or two small
    // deposits); Stripe keeps the account and the debit permission, never us.
    const setupIntent = await stripe.setupIntents.create({
      customer,
      payment_method_types: ["us_bank_account"],
      usage: "off_session",
      payment_method_options: { us_bank_account: { financial_connections: { permissions: ["payment_method"] }, verification_method: "automatic" } },
      metadata: { flow: "guardian_autopay_setup", organization_id: String(organizationId), guardian_id: String(guardianId) },
    });
    return { clientSecret: setupIntent.client_secret, setupIntentId: setupIntent.id, publishableKey: school.publishableKey, fake: school.fake, withCard: false, method: "us_bank_account" };
  }
  let paymentMethod = null;
  if (cardId) {
    const card = (await db.query(
      `SELECT external_payment_method_id FROM guardian_payment_methods
        WHERE card_id = $1 AND guardian_id = $2 AND organization_id = $3 AND external_payment_method_id IS NOT NULL`,
      [cardId, guardianId, organizationId]
    )).rows[0];
    if (!card) throw new AutopayError("That card can't be used. Add it again.");
    paymentMethod = card.external_payment_method_id;
  }
  const setupIntent = await stripe.setupIntents.create({
    customer,
    payment_method_types: ["card"],
    usage: "off_session",
    ...(paymentMethod ? { payment_method: paymentMethod } : {}),
    metadata: { flow: "guardian_autopay_setup", organization_id: String(organizationId), guardian_id: String(guardianId) },
  });
  return { clientSecret: setupIntent.client_secret, setupIntentId: setupIntent.id, publishableKey: school.publishableKey, fake: school.fake, withCard: Boolean(paymentMethod) };
}

// Step 2: the card is ready; save it (if new) and turn automatic payments on with it.
async function finishSetup(db, organizationId, guardianId, { setupIntentId }) {
  const school = await schoolState(db, organizationId);
  if (!school.available) throw new AutopayError("Automatic payments aren't available at your school yet.");
  const { stripe } = await stripeFor(organizationId);
  const own = (await db.query("SELECT stripe_customer_id FROM guardian_profiles WHERE guardian_id = $1 AND organization_id = $2", [guardianId, organizationId])).rows[0];
  const idOf = (v) => (v && typeof v === "object" ? v.id : v) || null;
  const setupIntent = await stripe.setupIntents.retrieve(String(setupIntentId || ""));
  if (!setupIntent || !own || !own.stripe_customer_id || idOf(setupIntent.customer) !== own.stripe_customer_id) {
    throw new AutopayError("The card wasn't confirmed. Try again.");
  }
  const waitsForDeposits = setupIntent.status === "requires_action" && setupIntent.next_action && setupIntent.next_action.type === "verify_with_microdeposits";
  if (!setupIntent.payment_method || (setupIntent.status !== "succeeded" && !waitsForDeposits)) throw new AutopayError("The card wasn't confirmed. Try again.");
  const pm = await stripe.paymentMethods.retrieve(idOf(setupIntent.payment_method));
  if (pm && pm.type === "us_bank_account" && pm.us_bank_account && idOf(pm.customer) === own.stripe_customer_id) {
    if (!(school.methods || []).includes("us_bank_account")) throw new AutopayError("Paying from a bank account isn't available at your school yet.");
    const bank = { name: pm.us_bank_account.bank_name || "Your bank", last4: pm.us_bank_account.last4 || "" };
    await db.query(
      `INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active, turned_on_at, turned_off_at, updated_at, method_type, bank_payment_method_id, bank_name, bank_last4, verification, setup_intent_id)
       VALUES ($1, $2, NULL, TRUE, NOW(), NULL, NOW(), 'us_bank_account', $3, $4, $5, $6, $7)
       ON CONFLICT (organization_id, guardian_id) DO UPDATE SET card_id = NULL, active = TRUE, method_type = 'us_bank_account',
         bank_payment_method_id = EXCLUDED.bank_payment_method_id, bank_name = EXCLUDED.bank_name, bank_last4 = EXCLUDED.bank_last4,
         verification = EXCLUDED.verification, setup_intent_id = EXCLUDED.setup_intent_id,
         turned_on_at = CASE WHEN finance_autopay.active THEN finance_autopay.turned_on_at ELSE NOW() END, turned_off_at = NULL, updated_at = NOW()`,
      [organizationId, guardianId, pm.id, bank.name, bank.last4, waitsForDeposits ? "pending" : null, setupIntent.id]
    );
    return { method: "us_bank_account", bankName: bank.name, last4: bank.last4, pending: waitsForDeposits };
  }
  if (setupIntent.status !== "succeeded") throw new AutopayError("The card wasn't confirmed. Try again.");
  if (!pm || pm.type !== "card" || !pm.card || idOf(pm.customer) !== own.stripe_customer_id) throw new AutopayError("Only a card or a US bank account can pay automatically.");
  await fin().ensureGuardianCardsSchema();
  let card = (await db.query(
    "SELECT card_id FROM guardian_payment_methods WHERE guardian_id = $1 AND organization_id = $2 AND external_payment_method_id = $3 LIMIT 1",
    [guardianId, organizationId, pm.id]
  )).rows[0];
  if (!card) {
    const first = Number((await db.query("SELECT COUNT(*)::int AS n FROM guardian_payment_methods WHERE guardian_id = $1 AND organization_id = $2", [guardianId, organizationId])).rows[0].n) === 0;
    card = (await db.query(
      `INSERT INTO guardian_payment_methods (guardian_id, organization_id, brand, last4, holder_name, exp_month, exp_year, is_default, provider, external_payment_method_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'stripe',$9) RETURNING card_id`,
      [guardianId, organizationId, pm.card.brand || "card", pm.card.last4, (pm.billing_details && pm.billing_details.name) || null, pm.card.exp_month, pm.card.exp_year, first, pm.id]
    )).rows[0];
  }
  await db.query(
    `INSERT INTO finance_autopay (organization_id, guardian_id, card_id, active, turned_on_at, turned_off_at, updated_at)
     VALUES ($1, $2, $3, TRUE, NOW(), NULL, NOW())
     ON CONFLICT (organization_id, guardian_id) DO UPDATE SET card_id = EXCLUDED.card_id, active = TRUE,
       turned_on_at = CASE WHEN finance_autopay.active THEN finance_autopay.turned_on_at ELSE NOW() END, turned_off_at = NULL, updated_at = NOW()`,
    [organizationId, guardianId, card.card_id]
  );
  // Back to a card (from a bank account, if it was one).
  if (await bankReady(db)) {
    await db.query(
      "UPDATE finance_autopay SET method_type = 'card', bank_payment_method_id = NULL, bank_name = NULL, bank_last4 = NULL, verification = NULL, setup_intent_id = NULL WHERE organization_id = $1 AND guardian_id = $2",
      [organizationId, guardianId]
    );
  }
  return { method: "card", cardId: card.card_id, brand: pm.card.brand, last4: pm.card.last4 };
}

async function turnOff(db, organizationId, guardianId) {
  const requirement = requirementFor(await fin().loadPspSettings(organizationId), guardianId);
  if (requirement.on) throw new AutopayError(requirement.kinds.length === KINDS.length ? "Your school asks every family to pay automatically. To stop, contact the school office." : `Your school asks families to pay ${requirement.kinds.map((k) => KIND_LABELS[k].toLowerCase()).join(" and ")} automatically. To stop, contact the school office.`);
  await db.query(
    "UPDATE finance_autopay SET active = FALSE, turned_off_at = NOW(), updated_at = NOW() WHERE organization_id = $1 AND guardian_id = $2",
    [organizationId, guardianId]
  );
}

// A parent chooses which kinds of bill are paid automatically. What the school requires of them stays on.
async function setKinds(db, organizationId, guardianId, chosen) {
  if (!(await schemaHas(db, { columns: [["finance_autopay", "kinds"]] }).catch(() => false))) throw new AutopayError("Choosing by kind of bill isn't available yet.", 503);
  const requirement = requirementFor(await fin().loadPspSettings(organizationId), guardianId);
  const wanted = cleanKinds(chosen);
  const missing = requirement.kinds.filter((k) => !wanted.includes(k));
  if (missing.length) throw new AutopayError(`Your school asks you to pay ${missing.map((k) => KIND_LABELS[k].toLowerCase()).join(" and ")} automatically.`);
  if (!wanted.length) throw new AutopayError("Choose at least one kind of bill, or turn automatic payments off.");
  const { rowCount } = await db.query(
    "UPDATE finance_autopay SET kinds = $3::text[], updated_at = NOW() WHERE organization_id = $1 AND guardian_id = $2 AND active",
    [organizationId, guardianId, wanted.length === KINDS.length ? null : wanted]
  );
  if (!rowCount) throw new AutopayError("Turn on automatic payments first.");
  return { kinds: wanted };
}

// ---------- charging ----------
async function claim(db, item, organizationId, guardianId, today) {
  const { rows } = await db.query(
    `INSERT INTO finance_autopay_charges (organization_id, guardian_id, assignment_id, bill_id, student_id, due_on, occurrence_date, amount, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'charging')
     ON CONFLICT (assignment_id, guardian_id, due_on) DO UPDATE
       SET status = 'charging', tries = finance_autopay_charges.tries + 1, amount = EXCLUDED.amount, message = NULL,
           payment_intent_id = NULL, next_try_on = NULL, updated_at = NOW()
     WHERE finance_autopay_charges.status = 'failed' AND finance_autopay_charges.tries < ${MAX_TRIES}
       AND COALESCE(finance_autopay_charges.next_try_on, $9::date) <= $9::date
     RETURNING charge_id, tries`,
    [organizationId, guardianId, item.assignmentId, item.billId, item.studentId, item.dueOn, item.occurrenceDate, item.amount, today]
  );
  return rows[0] || null;
}

async function mark(db, chargeId, status, { paymentIntentId = null, message = null, nextTryOn = null } = {}) {
  await db.query(
    `UPDATE finance_autopay_charges SET status = $2, payment_intent_id = COALESCE($3, payment_intent_id), message = $4, next_try_on = $5, updated_at = NOW()
      WHERE charge_id = $1`,
    [chargeId, status, paymentIntentId, message ? String(message).slice(0, 300) : null, nextTryOn]
  );
}
// How a charge is paid (a bank debit is worded differently); nothing to do before the column exists.
async function markMethod(db, chargeId, methodType) {
  if (methodType !== "us_bank_account" || !(await bankReady(db))) return;
  await db.query("UPDATE finance_autopay_charges SET method_type = $2 WHERE charge_id = $1", [chargeId, methodType]);
}

// The school's currency, as on the parent's page (kept 5 minutes: the Finance page asks on every visit).
const currencies = new (require("../boundedMap").BoundedMap)(500);
async function currencyOf(organizationId) {
  const seen = currencies.get(organizationId);
  if (seen && seen.at > Date.now() - 5 * 60 * 1000) return seen.code;
  const code = await readCurrency(organizationId);
  currencies.set(organizationId, { at: Date.now(), code });
  return code;
}
async function readCurrency(organizationId) {
  try {
    const f = fin();
    const [psp, profile] = await Promise.all([f.loadPspSettings(organizationId), f.loadOrganizationProfile(organizationId)]);
    const display = await f.buildFinanceDisplayContext({ session: {}, headers: {}, cookies: {}, get: () => "" }, organizationId, psp, profile.organization_country, profile.organization_currency);
    return String((display.financeCurrency && display.financeCurrency.code) || "USD").toUpperCase();
  } catch (_) {
    return "USD";
  }
}

// Save a payment Stripe says succeeded, the same way a parent's own payment is saved.
async function save(db, ctx, charge, item, guardianId, paymentIntent, breakdown) {
  const f = fin();
  const client = await db.connect();
  try {
    await f.upsertPendingGuardianStripePayment(client, {
      paymentIntentId: paymentIntent.id,
      organizationId: ctx.organizationId,
      guardianId,
      assignmentId: item.assignmentId,
      billId: item.billId,
      studentId: item.studentId,
      requestedAmount: item.amount,
      totalExternalAmount: item.amount,
      creditAppliedExpected: 0,
      platformFeePercentage: breakdown.platformFeePercentage,
      platformFeeAmount: breakdown.platformFeeAmount,
      platformFeeBearer: ctx.bearer,
      taxAmount: breakdown.taxAmount,
      chargedAmount: breakdown.totalChargedAmount,
      currency: ctx.currency,
      selectedOccurrenceDates: item.occurrenceDate ? [item.occurrenceDate] : [],
      paymentEntries: [{ amount: item.amount, occurrenceDate: item.occurrenceDate, notes: `Automatic payment by guardian #${guardianId}`, creditAmount: 0, externalAmount: item.amount }],
      status: "pending",
      stripeMethodType: item.methodType || "card",
    });
  } finally {
    client.release();
  }
  const result = await f.finalizePendingGuardianStripePayment(db, paymentIntent.id, { stripe: ctx.stripe });
  if (result.status === "completed" || result.status === "already_processed") {
    await mark(db, charge.charge_id, "paid", { paymentIntentId: paymentIntent.id });
    return true;
  }
  if (result.status === "failed") {
    // The money was taken but the bill can't take it (cancelled or removed meanwhile): give it back.
    try {
      await ctx.stripe.refunds.create({ payment_intent: paymentIntent.id, reverse_transfer: true, refund_application_fee: true },
        { idempotencyKey: `autopay-refund:${paymentIntent.id}` });
      await mark(db, charge.charge_id, "skipped", { paymentIntentId: paymentIntent.id, message: `Refunded: ${result.message || "the bill was no longer open."}` });
    } catch (error) {
      console.error("[Autopay] refund", paymentIntent.id, error.message);
      await mark(db, charge.charge_id, "charging", { paymentIntentId: paymentIntent.id, message: `Charged but not recorded: ${result.message || ""}`.trim() });
    }
    return false;
  }
  await mark(db, charge.charge_id, "charging", { paymentIntentId: paymentIntent.id, message: result.message || null });
  return false;
}

async function chargeOne(db, ctx, guardian, item) {
  item = { ...item, methodType: guardian.methodType || "card" };
  // A payment this bill already has on its way (a bank debit, the parent's own or an earlier automatic one) is
  // never charged again.
  try {
    await require("./bankPayments").refuseIfOnTheWay(db, ctx.organizationId, item.assignmentId, item.occurrenceDate ? [item.occurrenceDate] : []);
  } catch (error) {
    if (error && error.status === 409) return { status: "skipped" };
    throw error;
  }
  const other = (await db.query(
    `SELECT 1 FROM finance_autopay_charges WHERE assignment_id = $1 AND due_on = $2 AND guardian_id <> $3
        AND status IN ('charging', 'needs_action', 'paid', 'reversed') LIMIT 1`,
    [item.assignmentId, item.dueOn, guardian.guardianId]
  )).rows.length;
  if (other) return { status: "skipped" };
  const charge = await claim(db, item, ctx.organizationId, guardian.guardianId, ctx.today);
  if (!charge) return { status: "skipped" };
  await markMethod(db, charge.charge_id, item.methodType);
  const { buildPlatformChargeBreakdown, isPlatformFeeMethod } = require("../platformFee");
  const breakdown = buildPlatformChargeBreakdown(item.amount, { platformFeePercentage: ctx.feePercent, bearer: ctx.bearer, applyPlatformFee: isPlatformFeeMethod("stripe") });
  const fee = Math.round(Number(breakdown.platformFeeAmount || 0) * 100);
  let paymentIntent;
  try {
    paymentIntent = await ctx.stripe.paymentIntents.create({
      amount: Math.round(Number(breakdown.totalChargedAmount) * 100),
      currency: ctx.currency.toLowerCase(),
      customer: guardian.customer,
      payment_method: guardian.paymentMethod,
      payment_method_types: [item.methodType],
      off_session: true,
      confirm: true,
      transfer_data: { destination: ctx.connectedAccountId },
      ...(fee > 0 ? { application_fee_amount: fee } : {}),
      metadata: {
        flow: "guardian_autopay",
        organization_id: String(ctx.organizationId),
        guardian_id: String(guardian.guardianId),
        assignment_id: String(item.assignmentId),
        bill_id: String(item.billId),
        student_id: String(item.studentId),
        autopay_charge_id: String(charge.charge_id),
        platform_fee_bearer: ctx.bearer,
        platform_fee_amount: String(breakdown.platformFeeAmount),
        platform_fee_percentage: String(breakdown.platformFeePercentage),
      },
      description: `Automatic payment · ${item.billTitle} · ${item.studentName}`.slice(0, 300),
    }, { idempotencyKey: `autopay:${ctx.organizationId}:${charge.charge_id}:${charge.tries}` });
  } catch (error) {
    const pi = error && error.raw && error.raw.payment_intent;
    if (error && (error.code === "authentication_required" || (pi && pi.status === "requires_action"))) {
      await mark(db, charge.charge_id, "needs_action", { paymentIntentId: pi && pi.id, message: "Your bank asked you to confirm this payment." });
      return { status: "needs_action", item };
    }
    const declined = error && error.type === "StripeCardError";
    const refused = error && (error.type === "StripeInvalidRequestError" || error.type === "StripePermissionError" || error.type === "StripeAuthenticationError");
    if (!declined && !refused) {
      // No clear answer (a timeout, a dropped connection, Stripe busy): the card may have been charged.
      // The row stays "charging"; the next run looks the payment up by its id and never charges again.
      console.error("[Autopay] charge", charge.charge_id, error && error.message);
      await mark(db, charge.charge_id, "charging", { paymentIntentId: pi && pi.id, message: "Waiting for Stripe's answer." });
      return { status: "charging", item };
    }
    const message = declined ? (error.message || "The card was declined.") : "The payment couldn't be made.";
    const last = charge.tries >= MAX_TRIES;
    await mark(db, charge.charge_id, "failed", { paymentIntentId: pi && pi.id, message, nextTryOn: last ? null : addDays(ctx.today, RETRY_DAYS) });
    if (!declined) console.error("[Autopay] charge refused", charge.charge_id, error && error.message);
    return { status: "failed", item, message, last };
  }
  if (paymentIntent.status === "succeeded") {
    const saved = await save(db, ctx, charge, item, guardian.guardianId, paymentIntent, breakdown);
    return { status: saved ? "paid" : "charging", item, total: breakdown.totalChargedAmount };
  }
  if (paymentIntent.status === "requires_action" || paymentIntent.status === "requires_payment_method") {
    await mark(db, charge.charge_id, "needs_action", { paymentIntentId: paymentIntent.id, message: "Your bank asked you to confirm this payment." });
    return { status: "needs_action", item };
  }
  // processing (a bank debit takes days): it is recorded as on its way, so the bill can't be paid a second
  // time and Stripe's webhook counts it when it clears (or marks it failed if the bank sends it back).
  await onItsWay(db, ctx, charge, item, guardian.guardianId, paymentIntent, breakdown);
  await mark(db, charge.charge_id, "charging", { paymentIntentId: paymentIntent.id });
  return { status: "started", item, total: breakdown.totalChargedAmount, bank: item.methodType === "us_bank_account" };
}

// The payment Stripe is still processing, written down the way the parent's own payments are.
async function onItsWay(db, ctx, charge, item, guardianId, paymentIntent, breakdown) {
  const f = fin();
  const client = await db.connect();
  try {
    await f.upsertPendingGuardianStripePayment(client, {
      paymentIntentId: paymentIntent.id,
      organizationId: ctx.organizationId,
      guardianId,
      assignmentId: item.assignmentId,
      billId: item.billId,
      studentId: item.studentId,
      requestedAmount: item.amount,
      totalExternalAmount: item.amount,
      creditAppliedExpected: 0,
      platformFeePercentage: breakdown.platformFeePercentage,
      platformFeeAmount: breakdown.platformFeeAmount,
      platformFeeBearer: ctx.bearer,
      taxAmount: breakdown.taxAmount,
      chargedAmount: breakdown.totalChargedAmount,
      currency: ctx.currency,
      selectedOccurrenceDates: item.occurrenceDate ? [item.occurrenceDate] : [],
      paymentEntries: [{ amount: item.amount, occurrenceDate: item.occurrenceDate, notes: `Automatic payment by guardian #${guardianId}`, creditAmount: 0, externalAmount: item.amount }],
      status: "processing",
      stripeMethodType: item.methodType || "card",
    });
  } finally {
    client.release();
  }
}

// Charges left "charging" (a lost answer, or a payment still processing): look at the payment
// again and finish it; never charge it again.
async function reconcile(db, ctx) {
  const { rows } = await db.query(
    `SELECT c.*, b.title AS bill_title FROM finance_autopay_charges c LEFT JOIN finance_bills b ON b.bill_id = c.bill_id
      WHERE c.organization_id = $1 AND c.status = 'charging' AND c.updated_at < NOW() - INTERVAL '1 hour'`,
    [ctx.organizationId]
  );
  for (const c of rows) {
    try {
      let pi = null;
      if (c.payment_intent_id) {
        pi = await ctx.stripe.paymentIntents.retrieve(c.payment_intent_id);
        // A payment we recorded that Stripe can't show now isn't a failed one to charge again: leave it for a person.
        if (!pi) continue;
      } else {
        const found = await ctx.stripe.paymentIntents.search({ query: `metadata['autopay_charge_id']:'${c.charge_id}' AND metadata['organization_id']:'${ctx.organizationId}'` });
        pi = (found && found.data && found.data[0]) || null;
      }
      if (!pi) { await mark(db, c.charge_id, "failed", { message: "The payment couldn't be made.", nextTryOn: ctx.today }); continue; }
      if (pi.status === "succeeded") {
        const pending = (await db.query("SELECT status FROM finance_pending_stripe_payments WHERE payment_intent_id = $1", [pi.id])).rows[0];
        if (pending) {
          const result = await fin().finalizePendingGuardianStripePayment(db, pi.id, { stripe: ctx.stripe });
          if (result.status === "completed" || result.status === "already_processed") await settledPaid(db, c.charge_id, pi.id, ctx.currency);
        } else {
          const item = { assignmentId: c.assignment_id, billId: c.bill_id, studentId: c.student_id, occurrenceDate: c.occurrence_date ? new Date(c.occurrence_date).toISOString().slice(0, 10) : null, amount: Number(c.amount), billTitle: c.bill_title || "Bill", methodType: c.method_type || "card" };
          const { buildPlatformChargeBreakdown, isPlatformFeeMethod } = require("../platformFee");
          const breakdown = buildPlatformChargeBreakdown(item.amount, { platformFeePercentage: ctx.feePercent, bearer: ctx.bearer, applyPlatformFee: isPlatformFeeMethod("stripe") });
          await save(db, ctx, c, item, c.guardian_id, pi, breakdown);
        }
      } else if (pi.status === "processing") {
        await mark(db, c.charge_id, "charging", { paymentIntentId: pi.id });
      } else if (pi.status === "requires_action") {
        await mark(db, c.charge_id, "needs_action", { paymentIntentId: pi.id, message: "Your bank asked you to confirm this payment.", nextTryOn: addDays(ctx.today, RETRY_DAYS) });
      } else {
        await settledFailed(db, c.charge_id, pi.id, (pi.last_payment_error && pi.last_payment_error.message) || "The payment couldn't be made.", ctx.today, ctx.currency);
      }
    } catch (error) {
      console.error("[Autopay] reconcile", c.charge_id, error.message);
    }
  }
}

// ---------- a bank debit settles days later (Stripe's webhook, or the next run) ----------
const bankPayments = () => require("./bankPayments");

// What a notice says about a charge: the bill, the child, the amount, the day.
async function itemOfCharge(db, chargeId) {
  const row = (await db.query(
    `SELECT c.charge_id, c.organization_id, c.guardian_id, c.amount, c.due_on::text AS due_on, c.tries, c.method_type, c.message,
            b.title AS bill_title, s.first_name, s.last_name
       FROM finance_autopay_charges c
       LEFT JOIN finance_bills b ON b.bill_id = c.bill_id
       LEFT JOIN students s ON s.student_id = c.student_id
      WHERE c.charge_id = $1`,
    [chargeId]
  )).rows[0];
  if (!row) return null;
  return {
    organizationId: row.organization_id, guardianId: row.guardian_id, tries: row.tries,
    item: { billTitle: row.bill_title || "Bill", studentName: [row.first_name, row.last_name].filter(Boolean).join(" "), amount: Number(row.amount), dueOn: row.due_on, methodType: row.method_type || "card" },
  };
}

// The money arrived: the charge is paid and the parent gets a receipt (once).
async function settledPaid(db, chargeId, paymentIntentId, currency) {
  const changed = await db.query(
    `UPDATE finance_autopay_charges SET status = 'paid', payment_intent_id = COALESCE($2, payment_intent_id), message = NULL, next_try_on = NULL, updated_at = NOW()
      WHERE charge_id = $1 AND status <> 'paid' RETURNING charge_id`,
    [chargeId, paymentIntentId]
  );
  if (!changed.rowCount) return false;
  const info = await itemOfCharge(db, chargeId);
  if (info) await require("./autopayNotices").tell(db, info.organizationId, info.guardianId, [{ status: "paid", item: info.item }], currency || await currencyOf(info.organizationId)).catch((e) => console.error("[Autopay] notice", e.message));
  try { fin().invalidateFinanceCache(info ? info.organizationId : null); } catch (_) {}
  return true;
}

// The charge didn't go through: tried again in a few days, except where trying again would only repeat
// the problem (a closed account, a debit the bank says wasn't authorized) or the tries are used up.
async function settledFailed(db, chargeId, paymentIntentId, reason, today, currency) {
  const info = await itemOfCharge(db, chargeId);
  if (!info) return false;
  const bank = info.item.methodType === "us_bank_account";
  const stop = bank && /closed|authoriz|revoked|unauthor|no_account/i.test(String(reason || ""));
  const last = stop || info.tries >= MAX_TRIES;
  const message = bank ? `The bank sent it back: ${bankPayments().reasonText(reason)}.` : String(reason || "The payment couldn't be made.");
  const changed = await db.query(
    `UPDATE finance_autopay_charges SET status = 'failed', payment_intent_id = COALESCE($2, payment_intent_id), message = $3, next_try_on = $4, updated_at = NOW()
      WHERE charge_id = $1 AND status <> 'failed' RETURNING charge_id`,
    // A debit the bank says to stop (a closed account, not authorized) is never tried again: a date that never comes.
    [chargeId, paymentIntentId, message.slice(0, 300), stop ? "9999-12-31" : (last ? null : addDays(today || await schoolDay(info.organizationId), RETRY_DAYS))]
  );
  if (!changed.rowCount) return false;
  await require("./autopayNotices").tell(db, info.organizationId, info.guardianId, [{ status: "failed", item: info.item, message, last }], currency || await currencyOf(info.organizationId)).catch((e) => console.error("[Autopay] notice", e.message));
  try { fin().invalidateFinanceCache(info.organizationId); } catch (_) {}
  return true;
}

// Stripe says an automatic payment succeeded / failed (the webhook): true when it was one of ours.
async function chargeOfPayment(db, paymentIntentId, statuses) {
  if (!(await ready(db))) return null;
  return (await db.query("SELECT charge_id FROM finance_autopay_charges WHERE payment_intent_id = $1 AND status = ANY($2::text[]) LIMIT 1", [paymentIntentId, statuses])).rows[0] || null;
}
async function onPaymentSucceeded(db, paymentIntentId) {
  const c = await chargeOfPayment(db, paymentIntentId, ["charging", "needs_action", "failed"]);
  if (!c) return false;
  await settledPaid(db, c.charge_id, paymentIntentId);
  return true;
}
async function onPaymentFailed(db, paymentIntentId, reason) {
  const c = await chargeOfPayment(db, paymentIntentId, ["charging", "needs_action"]);
  if (!c) return false;
  await settledFailed(db, c.charge_id, paymentIntentId, reason);
  return true;
}

// A payment that was counted was refunded, or disputed (utils/paygira/refunds.js): its due day stays held,
// so nothing charges the same bill again by itself.
async function onPaymentReversed(db, paymentIntentId, message) {
  if (!(await ready(db))) return false;
  const { rowCount } = await db.query(
    `UPDATE finance_autopay_charges SET status = 'reversed', message = $2, next_try_on = NULL, updated_at = NOW()
      WHERE payment_intent_id = $1 AND status IN ('paid', 'charging')`,
    [paymentIntentId, String(message || "The payment was taken back.").slice(0, 300)]
  );
  return rowCount > 0;
}
// A bank sent a counted payment back: tried again by the usual rules (3 days apart, never for a debit the
// bank says to stop). The parent is told by refunds.js, not here. { retryOn } when it will be tried again.
async function onPaymentReturned(db, paymentIntentId, reason) {
  if (!(await ready(db))) return null;
  const c = (await db.query("SELECT charge_id, tries, method_type, organization_id FROM finance_autopay_charges WHERE payment_intent_id = $1 AND status = 'paid' LIMIT 1", [paymentIntentId])).rows[0];
  if (!c) return null;
  const bank = c.method_type === "us_bank_account";
  const stop = bank && /closed|authoriz|revoked|unauthor|no_account/i.test(String(reason || ""));
  const last = stop || c.tries >= MAX_TRIES;
  const retryOn = last ? null : addDays(await schoolDay(c.organization_id), RETRY_DAYS);
  const message = bank ? `The bank sent it back: ${bankPayments().reasonText(reason)}.` : "The payment was sent back.";
  await db.query(
    "UPDATE finance_autopay_charges SET status = 'failed', message = $2, next_try_on = $3, updated_at = NOW() WHERE charge_id = $1 AND status = 'paid'",
    [c.charge_id, message.slice(0, 300), stop ? "9999-12-31" : retryOn]
  );
  return { retryOn };
}

// A bank account waiting for its two small deposits: has the parent confirmed it since? 'verified',
// 'pending' or 'failed'. Stripe's setup_intent.succeeded event says the same (onSetup below).
async function refreshVerification(db, organizationId, guardianId, setupIntentId, stripeOpt) {
  if (!setupIntentId) return null;
  const stripe = stripeOpt || (await stripeFor(organizationId) || {}).stripe;
  if (!stripe) return null;
  const si = await stripe.setupIntents.retrieve(setupIntentId);
  if (!si) return null;
  const state = si.status === "succeeded" ? "verified" : (si.status === "requires_action" || si.status === "processing" ? "pending" : "failed");
  if (state === "verified") await db.query("UPDATE finance_autopay SET verification = NULL, updated_at = NOW() WHERE organization_id = $1 AND guardian_id = $2 AND setup_intent_id = $3", [organizationId, guardianId, setupIntentId]);
  else if (state === "failed") await db.query("UPDATE finance_autopay SET verification = 'failed', updated_at = NOW() WHERE organization_id = $1 AND guardian_id = $2 AND setup_intent_id = $3", [organizationId, guardianId, setupIntentId]);
  return state;
}
async function onSetup(db, setupIntentId, succeeded) {
  if (!(await ready(db)) || !(await bankReady(db))) return false;
  const { rowCount } = await db.query(
    "UPDATE finance_autopay SET verification = $2, updated_at = NOW() WHERE setup_intent_id = $1 AND verification IS NOT NULL",
    [setupIntentId, succeeded ? null : "failed"]
  );
  return rowCount > 0;
}

// One school: everyone with automatic payments on (or only `guardians`), everything due up to today.
async function runSchool(db, organizationId, opts = {}) {
  const { notify = true, guardians = null } = opts;
  const today = opts.today || await schoolDay(organizationId);
  const zone = await schoolZone(organizationId);
  const summary = { paid: 0, started: 0, failed: 0, needsAction: 0, skipped: 0, amount: 0 };
  const school = await schoolState(db, organizationId);
  if (!school.available) return summary;
  const stripeCtx = await stripeFor(organizationId);
  const { getPlatformFeeSettings, getOrgPlatformFeeBearer } = require("../platformFee");
  const ctx = {
    organizationId,
    today,
    stripe: stripeCtx.stripe,
    connectedAccountId: stripeCtx.connectedAccountId,
    currency: await currencyOf(organizationId),
    feePercent: Number((await getPlatformFeeSettings(db)).percentage || 0),
    bearer: await getOrgPlatformFeeBearer(organizationId, db),
  };
  await reconcile(db, ctx);
  const psp = await fin().loadPspSettings(organizationId);
  // Each parent pays with a card or (where the columns exist) a verified US bank account.
  const { rows: parents } = await db.query(
    `SELECT ap.guardian_id, gp.stripe_customer_id, pm.external_payment_method_id, (ap.turned_on_at AT TIME ZONE $3)::date::text AS since, to_jsonb(ap) AS more
       FROM finance_autopay ap
       JOIN guardian_profiles gp ON gp.guardian_id = ap.guardian_id AND gp.organization_id = ap.organization_id
       LEFT JOIN guardian_payment_methods pm ON pm.card_id = ap.card_id AND pm.guardian_id = ap.guardian_id AND pm.organization_id = ap.organization_id
      WHERE ap.organization_id = $1 AND ap.active AND gp.stripe_customer_id IS NOT NULL
        AND ($2::int[] IS NULL OR ap.guardian_id = ANY($2::int[]))`,
    [organizationId, Array.isArray(guardians) ? guardians.map(Number) : null, zone]
  );
  for (const p of parents) {
    const more = p.more || {};
    const bank = more.method_type === "us_bank_account";
    if (bank) {
      // A bank account still waiting for its two small deposits is charged nothing: ask Stripe once more, then skip.
      if (more.verification) {
        const state = await refreshVerification(db, organizationId, p.guardian_id, more.setup_intent_id, ctx.stripe).catch(() => null);
        if (state !== "verified") continue;
      }
      if (!more.bank_payment_method_id) continue;
    } else if (!p.external_payment_method_id) continue;
    const guardian = { guardianId: p.guardian_id, customer: p.stripe_customer_id, paymentMethod: bank ? more.bank_payment_method_id : p.external_payment_method_id, methodType: bank ? "us_bank_account" : "card" };
    const results = [];
    try {
      // Only bills due from the day automatic payments were turned on: older ones the parent pays themselves.
      // and only the kinds of bill they chose to pay automatically (what the school requires of them always counts).
      const kinds = kindsFor(more, requirementFor(psp, p.guardian_id));
      const items = (await itemsFor(db, organizationId, p.guardian_id, { to: today })).filter((i) => i.acceptsCard && i.dueOn >= p.since && kinds.includes(i.kind));
      for (const item of items) results.push(await chargeOne(db, ctx, guardian, item));
    } catch (error) {
      console.error("[Autopay] parent", p.guardian_id, error.message);
    }
    for (const r of results) {
      if (r.status === "paid") { summary.paid += 1; summary.amount = round2(summary.amount + r.item.amount); }
      else if (r.status === "started") summary.started += 1;
      else if (r.status === "failed") summary.failed += 1;
      else if (r.status === "needs_action") summary.needsAction += 1;
      else if (r.status === "skipped") summary.skipped += 1;
    }
    if (notify && results.some((r) => r.status !== "skipped")) {
      await require("./autopayNotices").tell(db, organizationId, p.guardian_id, results, ctx.currency).catch((e) => console.error("[Autopay] notice", e.message));
    }
  }
  if (summary.paid || summary.started || summary.failed || summary.needsAction) {
    try { fin().invalidateFinanceCache(organizationId); } catch (_) {}
  }
  return summary;
}

// Every school with automatic payments on (the paygira-autopay job, once a day).
async function run(db, opts = {}) {
  if (!(await ready(db))) return { schools: 0 };
  const { rows } = await db.query("SELECT DISTINCT organization_id FROM finance_autopay WHERE active");
  const total = { schools: 0, paid: 0, started: 0, failed: 0, needsAction: 0, amount: 0 };
  for (const { organization_id: organizationId } of rows) {
    if (!isOn(organizationId)) continue;
    try {
      // Each school is charged for its own "today" (unless the caller named a day).
      const s = await runSchool(db, organizationId, opts.today ? { today: opts.today } : {});
      total.schools += 1;
      total.paid += s.paid; total.started += s.started; total.failed += s.failed; total.needsAction += s.needsAction; total.amount = round2(total.amount + s.amount);
    } catch (error) {
      console.error("[Autopay] school", organizationId, error.message);
    }
  }
  return total;
}

// For the school: who has it on and how the last 30 days went (PayGira Overview, the ledger).
async function schoolSummary(db, organizationId) {
  if (!isOn(organizationId) || !(await ready(db))) return null;
  const [onR, chargesR, problemsR] = await Promise.all([
    db.query("SELECT guardian_id FROM finance_autopay WHERE organization_id = $1 AND active", [organizationId]),
    db.query(
      `SELECT status, COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS amount FROM finance_autopay_charges
        WHERE organization_id = $1 AND updated_at > NOW() - INTERVAL '30 days' GROUP BY status`,
      [organizationId]
    ),
    db.query(
      `SELECT c.charge_id, c.status, c.amount, c.due_on::text AS due_on, c.message, c.updated_at, b.title AS bill_title,
              s.first_name AS s_first, s.last_name AS s_last, gp.first_name AS g_first, gp.last_name AS g_last
         FROM finance_autopay_charges c
         LEFT JOIN finance_bills b ON b.bill_id = c.bill_id
         LEFT JOIN students s ON s.student_id = c.student_id
         LEFT JOIN guardian_profiles gp ON gp.guardian_id = c.guardian_id
        WHERE c.organization_id = $1 AND c.status IN ('failed', 'needs_action') AND c.updated_at > NOW() - INTERVAL '30 days'
        ORDER BY c.updated_at DESC LIMIT 20`,
      [organizationId]
    ),
  ]);
  const by = Object.fromEntries(chargesR.rows.map((r) => [r.status, { count: r.n, amount: Number(r.amount) }]));
  return {
    familiesOn: onR.rows.length,
    guardianIds: onR.rows.map((r) => r.guardian_id),
    paid: by.paid || { count: 0, amount: 0 },
    problems: problemsR.rows.map((r) => ({
      status: r.status,
      amount: Number(r.amount),
      dueOn: r.due_on,
      billTitle: r.bill_title || "Bill",
      student: [r.s_first, r.s_last].filter(Boolean).join(" "),
      parent: [r.g_first, r.g_last].filter(Boolean).join(" "),
      message: r.message || "",
      at: r.updated_at,
    })),
  };
}

// Which students have a parent paying automatically (the student ledger's badge and filter).
async function studentsOn(db, organizationId) {
  if (!isOn(organizationId) || !(await ready(db))) return new Set();
  const { rows } = await db.query(
    `SELECT DISTINCT gs.student_id FROM finance_autopay ap
       JOIN guardian_students gs ON gs.guardian_id = ap.guardian_id
       JOIN students s ON s.student_id = gs.student_id AND s.organization_id = ap.organization_id
      WHERE ap.organization_id = $1 AND ap.active`,
    [organizationId]
  );
  return new Set(rows.map((r) => Number(r.student_id)));
}

// For one student's ledger: which of their parents pay automatically, and with what card.
async function forStudent(db, organizationId, studentId) {
  if (!isOn(organizationId) || !(await ready(db))) return [];
  const psp = await fin().loadPspSettings(organizationId);
  const { rows } = await db.query(
    `SELECT gp.guardian_id, gp.first_name, gp.last_name, pm.brand, pm.last4, to_jsonb(ap) AS more
       FROM finance_autopay ap
       JOIN guardian_students gs ON gs.guardian_id = ap.guardian_id AND gs.student_id = $2
       JOIN guardian_profiles gp ON gp.guardian_id = ap.guardian_id
       LEFT JOIN guardian_payment_methods pm ON pm.card_id = ap.card_id AND pm.guardian_id = ap.guardian_id
      WHERE ap.organization_id = $1 AND ap.active`,
    [organizationId, studentId]
  );
  return rows.map((r) => {
    const more = r.more || {};
    const bank = more.method_type === "us_bank_account";
    const label = bank
      ? `${more.bank_name || "Bank account"} •••• ${more.bank_last4 || ""}${more.verification === "pending" ? " (waiting to be verified)" : ""}`.trim()
      : (r.last4 ? `${r.brand || "Card"} •••• ${r.last4}` : "");
    const requirement = requirementFor(psp, r.guardian_id);
    const kinds = kindsFor(more, requirement);
    return {
      guardianId: r.guardian_id, parent: [r.first_name, r.last_name].filter(Boolean).join(" "), card: label,
      required: requirement.on, kinds: kinds.length === KINDS.length ? "" : kinds.map((k) => KIND_LABELS[k]).join(", "),
    };
  });
}

// The school turns a parent's automatic payments off (a parent can't while the school requires
// them). Only a parent of this student, at this school.
async function staffTurnOff(db, organizationId, studentId, guardianId) {
  const { rowCount } = await db.query(
    `UPDATE finance_autopay ap SET active = FALSE, turned_off_at = NOW(), updated_at = NOW()
      WHERE ap.organization_id = $1 AND ap.guardian_id = $3 AND ap.active
        AND EXISTS (SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
                     WHERE gs.guardian_id = $3 AND gs.student_id = $2)`,
    [organizationId, studentId, guardianId]
  );
  return rowCount > 0;
}

module.exports = {
  isOn, ready, settingOf, schoolState, parentState, itemsFor, startSetup, finishSetup, turnOff, setKinds, stripeFor,
  currencyOf, KINDS, KIND_LABELS, cleanRules, rulesOf, requirementFor, kindsFor, onPaymentReversed, onPaymentReturned,
  schoolDay, runSchool, run, schoolSummary, onPaymentSucceeded, onPaymentFailed, onSetup, refreshVerification, bankReady, methodsFor, studentsOn, forStudent, staffTurnOff, setStripeFactory, fakeAllowed, AutopayError, MAX_TRIES, RETRY_DAYS,
};
