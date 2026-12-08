"use strict";

// A stand-in for the Stripe calls PayGira makes, for tests and for a development copy started with
// PAYGIRA_FAKE_STRIPE=1 on a database on this machine (`allowed()`; never on Render). Cards are made
// up; a payment method whose id holds "decline" is declined and one holding "auth" asks for the
// parent's confirmation; one holding "bank" is a US bank account (ACH): a charge to it is
// "processing" until `settle` / `fail`, and one holding "micro" must first be verified with two
// small deposits (`verifySetup`). Every call is recorded in `calls`.
//
// On a local copy the parent's checkout is driven through the same object: the server makes
// payment intents as it would with Stripe, a stand-in Stripe.js (utils/paygira/fakeStripeJs.js,
// served at /__fake-stripe/stripe.js) confirms them through /__fake-stripe/confirm, and `settle` /
// `fail` act as the days an ACH payment takes (the webhook an event would send).

// The stand-in is only ever used with a database on this machine.
const allowed = () => process.env.PAYGIRA_FAKE_STRIPE === "1" && process.env.RENDER === undefined
  && /@(127\.0\.0\.1|localhost)[:/]/.test(String(process.env.DB_CONNECTION_STRING || ""));
const FAKE_SECRET_KEY = "sk_test_localfake_00000000";
const FAKE_PUBLISHABLE_KEY = "pk_test_localfake_00000000";
const isFakeKey = (key) => String(key || "").startsWith("sk_test_localfake");

function create() {
  let n = 0;
  const id = (prefix) => `${prefix}_fake_${Date.now().toString(36)}${(n += 1)}`;
  const customers = new Map();
  const methods = new Map();
  const setups = new Map();
  const intents = new Map();
  const byKey = new Map();
  const refunded = new Map();       // payment intent id -> the last refund made
  const refundList = new Map();     // payment intent id -> every refund made, oldest first
  const refundByKey = new Map();    // idempotency key -> the refund it made
  const disputes = new Map();       // payment intent id -> the dispute opened on it
  let nextRefundFailure = null;
  let loseNextRefundAnswer = false;
  const calls = [];
  const bankOf = (pmId, customer = null) => ({ id: pmId, type: "us_bank_account", customer, us_bank_account: { bank_name: "STRIPE TEST BANK", last4: "6789", account_type: "checking" }, billing_details: { name: null } });
  const cardMade = (pmId, customer = null, last4 = "4242") => ({ id: pmId, type: "card", customer, card: { brand: "visa", last4, exp_month: 12, exp_year: 2030 }, billing_details: { name: null } });
  const methodOf = (pmId) => {
    if (!pmId) return null;
    if (!methods.has(pmId)) methods.set(pmId, /bank/.test(pmId) ? bankOf(pmId) : cardMade(pmId));
    return methods.get(pmId);
  };
  const cardError = (message, code, intent) => Object.assign(new Error(message), { type: "StripeCardError", code, raw: { payment_intent: intent || null } });
  const typeOf = (pm) => (pm && pm.type) || "card";
  // What Stripe sends back: a copy, so a caller can't change the stand-in's own record.
  const out = (intent) => (intent ? { ...intent } : null);

  const api = {
    calls,
    customers: {
      async create(params) { const c = { id: id("cus"), ...params }; customers.set(c.id, c); calls.push(["customers.create", params]); return c; },
    },
    paymentMethods: {
      async retrieve(pmId) { return methodOf(pmId); },
      // Tests: a card saved for a customer (`kind`: "ok", "decline" or "auth"; last4 for the label).
      add(customer, { kind = "ok", last4 = "4242", brand = "visa" } = {}) {
        const pmId = id(kind === "ok" ? "pm" : `pm_${kind}`);
        methods.set(pmId, { id: pmId, type: "card", customer, card: { brand, last4, exp_month: 12, exp_year: 2030 }, billing_details: { name: null } });
        return pmId;
      },
      // Tests: a US bank account saved for a customer (`kind`: "ok", "decline" (the bank refuses the debit) or "micro").
      addBank(customer, { kind = "ok" } = {}) {
        const pmId = id(kind === "ok" ? "pm_bank" : `pm_bank_${kind}`);
        methods.set(pmId, bankOf(pmId, customer));
        return pmId;
      },
    },
    setupIntents: {
      async create(params) {
        calls.push(["setupIntents.create", params]);
        const bank = (params.payment_method_types || []).includes("us_bank_account") || /bank/.test(params.payment_method || "");
        const pmId = params.payment_method || id(bank ? "pm_bank" : "pm");
        const pm = methodOf(pmId);
        pm.customer = params.customer;
        const si = { id: id("seti"), client_secret: `${id("seti")}_secret`, customer: params.customer, payment_method: pmId, status: "succeeded", usage: params.usage, payment_method_types: params.payment_method_types || ["card"], metadata: params.metadata || {} };
        // A bank account that isn't verified at once waits for the two small deposits.
        if (bank && /micro/.test(pmId)) { si.status = "requires_action"; si.next_action = { type: "verify_with_microdeposits" }; }
        setups.set(si.id, si);
        return si;
      },
      async retrieve(siId) { return setups.get(siId) || null; },
    },
    paymentIntents: {
      async create(params, options = {}) {
        calls.push(["paymentIntents.create", params, options]);
        if (options.idempotencyKey && byKey.has(options.idempotencyKey)) return byKey.get(options.idempotencyKey);
        const pm = methodOf(params.payment_method);
        const base = {
          id: id("pi"), amount: params.amount, currency: params.currency, customer: params.customer, metadata: params.metadata || {},
          payment_method: pm, payment_method_types: params.payment_method_types || ["card"], transfer_data: params.transfer_data || null,
          application_fee_amount: params.application_fee_amount || 0, description: params.description || "",
        };
        // A payment the parent still has to confirm in their own browser (Stripe.js): nothing is charged yet.
        if (!params.confirm) {
          const intent = { ...base, status: pm ? "requires_confirmation" : "requires_payment_method", client_secret: `${base.id}_secret_${id("s")}` };
          intents.set(intent.id, intent);
          return out(intent);
        }
        if (/decline/.test(params.payment_method || "")) {
          const intent = { ...base, status: "requires_payment_method", last_payment_error: { message: "Your card was declined." } };
          intents.set(intent.id, intent);
          throw cardError("Your card was declined.", "card_declined", intent);
        }
        if (/auth/.test(params.payment_method || "")) {
          const intent = { ...base, status: "requires_action" };
          intents.set(intent.id, intent);
          throw cardError("This payment requires authentication.", "authentication_required", intent);
        }
        // A US bank account is debited over days: "processing" now, "succeeded" or failed later.
        if (typeOf(pm) === "us_bank_account") {
          const intent = { ...base, status: "processing" };
          intents.set(intent.id, intent);
          if (options.idempotencyKey) byKey.set(options.idempotencyKey, intent);
          return out(intent);
        }
        const intent = { ...base, status: "succeeded", amount_received: params.amount };
        intents.set(intent.id, intent);
        if (options.idempotencyKey) byKey.set(options.idempotencyKey, intent);
        return out(intent);
      },
      async retrieve(piId) { const pi = intents.get(piId); return pi ? { ...out(pi), latest_charge: `ch_${pi.id.slice(3)}` } : null; },
      async cancel(piId) { const pi = intents.get(piId); if (pi) pi.status = "canceled"; return out(pi); },
      async search({ query }) {
        const wanted = /autopay_charge_id'\]:'(\d+)'/.exec(String(query || ""));
        return { data: [...intents.values()].filter((pi) => wanted && pi.metadata.autopay_charge_id === wanted[1]).map(out) };
      },
    },
    // Refunds, as Stripe makes them: the amount can never pass what is left of the charge, the same
    // idempotency key answers with the same refund, and a charge in dispute can't be refunded.
    refunds: {
      async create(params, options = {}) {
        calls.push(["refunds.create", params, options]);
        if (options.idempotencyKey && refundByKey.has(options.idempotencyKey)) return { ...refundByKey.get(options.idempotencyKey) };
        if (nextRefundFailure) { const error = nextRefundFailure; nextRefundFailure = null; throw error; }
        const pi = intents.get(params.payment_intent);
        if (!pi) throw Object.assign(new Error("No such payment_intent"), { type: "StripeInvalidRequestError" });
        const paid = pi.amount_received || pi.amount;
        const done = (refundList.get(pi.id) || []).filter((r) => r.status !== "failed" && r.status !== "canceled").reduce((sum, r) => sum + r.amount, 0);
        const wanted = params.amount || (paid - done);
        if (pi.status !== "succeeded") throw Object.assign(new Error("This payment hasn't been paid, so it can't be refunded."), { type: "StripeInvalidRequestError" });
        if (disputes.has(pi.id)) throw Object.assign(new Error("This charge has a dispute and can't be refunded."), { type: "StripeInvalidRequestError" });
        if (wanted <= 0 || wanted > paid - done) {
          throw Object.assign(new Error(`Refund amount ($${(wanted / 100).toFixed(2)}) is greater than unrefunded amount on charge ($${((paid - done) / 100).toFixed(2)})`), { type: "StripeInvalidRequestError" });
        }
        const refund = { id: id("re"), object: "refund", payment_intent: pi.id, charge: `ch_${pi.id.slice(3)}`, amount: wanted, currency: pi.currency, status: "succeeded", metadata: params.metadata || {}, reverse_transfer: Boolean(params.reverse_transfer), refund_application_fee: Boolean(params.refund_application_fee) };
        refundList.set(pi.id, [...(refundList.get(pi.id) || []), refund]);
        refunded.set(pi.id, refund);
        if (options.idempotencyKey) refundByKey.set(options.idempotencyKey, refund);
        // The answer never arrives (a dropped connection) after Stripe made the refund.
        if (loseNextRefundAnswer) { loseNextRefundAnswer = false; throw Object.assign(new Error("Connection to Stripe was lost."), { type: "StripeConnectionError" }); }
        return { ...refund };
      },
      async list(params = {}) {
        return { data: (refundList.get(params.payment_intent) || []).map((r) => ({ ...r })) };
      },
    },
    charges: {
      async retrieve(chargeId) {
        const pi = [...intents.values()].find((p) => `ch_${p.id.slice(3)}` === chargeId);
        return pi ? { id: chargeId, object: "charge", payment_intent: pi.id, amount: pi.amount, status: pi.status === "succeeded" ? "succeeded" : "failed" } : null;
      },
    },
    // The school's connected account, always ready.
    accounts: { async retrieve(accountId) { return { id: accountId || "acct_fake", charges_enabled: true, payouts_enabled: true, details_submitted: true }; } },
    // What Managira's Stripe account has switched on (utils/stripeMethods.js reads it).
    paymentMethodConfigurations: {
      async list() {
        const on = { available: true, display_preference: { value: "on" } };
        return { data: [{ id: "pmc_fake", is_default: true, active: true, card: on, us_bank_account: on, link: on }] };
      },
    },
    // Real signature checking, offline.
    webhooks: new (require("stripe"))(FAKE_SECRET_KEY).webhooks,

    // ----- what happens outside our server (the parent's browser, the bank, days passing) -----
    // The parent confirms a payment in Stripe.js. `scenario`: "card_ok", "card_declined", "ach" (the bank
    // account is linked and the debit starts), "ach_micro" (two small deposits to verify first).
    confirmIntent(piId, scenario = "card_ok") {
      const pi = intents.get(piId);
      if (!pi) throw Object.assign(new Error("No such payment_intent"), { type: "StripeInvalidRequestError" });
      const bank = /^ach/.test(scenario);
      pi.payment_method = pi.payment_method || (bank ? bankOf(id("pm_bank"), pi.customer) : cardMade(id(scenario === "card_declined" ? "pm_decline" : "pm"), pi.customer));
      if (pi.payment_method.id) methods.set(pi.payment_method.id, pi.payment_method);
      if (scenario === "card_declined") {
        pi.status = "requires_payment_method";
        pi.last_payment_error = { message: "Your card was declined.", code: "card_declined" };
      } else if (scenario === "ach_micro") {
        pi.status = "requires_action";
        pi.next_action = { type: "verify_with_microdeposits" };
      } else if (bank) {
        pi.status = "processing";
      } else {
        pi.status = "succeeded";
        pi.amount_received = pi.amount;
      }
      return out(pi);
    },
    // Days pass and the bank pays...
    settle(piId) {
      const pi = intents.get(piId);
      if (!pi || pi.status === "succeeded") return out(pi);
      pi.status = "succeeded"; pi.amount_received = pi.amount; delete pi.next_action; delete pi.last_payment_error;
      return out(pi);
    },
    // ...or sends the debit back.
    fail(piId, message = "The bank returned the payment: the account has insufficient funds.") {
      const pi = intents.get(piId);
      if (!pi) return null;
      pi.status = "requires_payment_method"; pi.last_payment_error = { message, code: "payment_intent_payment_attempt_failed" };
      return out(pi);
    },
    // Tests: the next refund Stripe is asked for is refused (`error`), or is made but its answer is lost.
    failNextRefund(error) { nextRefundFailure = error || Object.assign(new Error("Stripe is unavailable."), { type: "StripeInvalidRequestError" }); },
    loseNextRefundAnswer() { loseNextRefundAnswer = true; },
    refundsOf(piId) { return (refundList.get(piId) || []).map((r) => ({ ...r })); },
    // A refund made in Stripe's own dashboard: no Managira metadata. Returns it and the event Stripe would send.
    dashboardRefund(piId, cents) {
      const pi = intents.get(piId);
      const refund = { id: id("re"), object: "refund", payment_intent: pi.id, charge: `ch_${pi.id.slice(3)}`, amount: cents || pi.amount, currency: pi.currency, status: "succeeded", metadata: {} };
      refundList.set(pi.id, [...(refundList.get(pi.id) || []), refund]);
      return { refund, event: { id: id("evt"), object: "event", type: "charge.refunded", data: { object: { id: refund.charge, object: "charge", payment_intent: pi.id, amount: pi.amount, amount_refunded: refund.amount } } } };
    },
    // A dispute opened on a payment (`status`: needs_response, warning_needs_response, won, lost), as the event Stripe sends.
    dispute(piId, type = "charge.dispute.created", { status = "needs_response", reason = "fraudulent", disputeId = null } = {}) {
      const pi = intents.get(piId);
      const existing = disputes.get(piId);
      const dispute = existing || { id: disputeId || id("dp"), object: "dispute", payment_intent: pi.id, charge: `ch_${pi.id.slice(3)}`, amount: pi.amount, reason };
      dispute.status = status;
      if (!/^warning_/.test(status)) disputes.set(piId, dispute);
      if (status === "won") disputes.delete(piId);
      return { id: id("evt"), object: "event", type, data: { object: { ...dispute } } };
    },
    verifySetup(siId) { const si = setups.get(siId); if (si) { si.status = "succeeded"; delete si.next_action; } return si; },
    setupIntentBySecret(secret) { return [...setups.values()].find((si) => si.client_secret === secret) || null; },
    intentBySecret(secret) { return [...intents.values()].find((pi) => pi.client_secret === secret) || null; },
    refundOf(piId) { return refunded.get(piId) || null; },
    // A webhook event Stripe would send for this payment, signed with the school-finance webhook secret.
    eventFor(piId, type) {
      const pi = intents.get(piId);
      if (!pi) return null;
      return { id: id("evt"), object: "event", type, data: { object: out(pi) } };
    },
    signedBody(event, secret) {
      const payload = JSON.stringify(event);
      return { payload, header: api.webhooks.generateTestHeaderString({ payload, secret }) };
    },
  };
  return api;
}

let sharedOne = null;
const shared = () => (sharedOne = sharedOne || create());

// A client for a secret key: the shared stand-in for the made-up key a local copy uses, otherwise null.
const clientFor = (secretKey) => (allowed() && isFakeKey(secretKey) ? shared() : null);

module.exports = { create, shared, allowed, clientFor, isFakeKey, FAKE_SECRET_KEY, FAKE_PUBLISHABLE_KEY };
