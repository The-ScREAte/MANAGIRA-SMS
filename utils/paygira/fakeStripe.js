"use strict";

// A stand-in for the few Stripe calls automatic payments make, for tests and for a development copy
// started with PAYGIRA_FAKE_STRIPE=1 (utils/paygira/autopay.js refuses it in production). Cards are
// made up; a payment method whose id holds "decline" is declined and one holding "auth" asks for
// the parent's confirmation. Every call is recorded in `calls`.

function create() {
  let n = 0;
  const id = (prefix) => `${prefix}_fake_${Date.now().toString(36)}${(n += 1)}`;
  const customers = new Map();
  const methods = new Map();
  const setups = new Map();
  const intents = new Map();
  const byKey = new Map();
  const calls = [];
  const cardOf = (pmId) => {
    if (!methods.has(pmId)) methods.set(pmId, { id: pmId, type: "card", customer: null, card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 }, billing_details: { name: null } });
    return methods.get(pmId);
  };
  const cardError = (message, code, intent) => Object.assign(new Error(message), { type: "StripeCardError", code, raw: { payment_intent: intent || null } });

  return {
    calls,
    customers: {
      async create(params) { const c = { id: id("cus"), ...params }; customers.set(c.id, c); calls.push(["customers.create", params]); return c; },
    },
    paymentMethods: {
      async retrieve(pmId) { return cardOf(pmId); },
      // Tests: a card saved for a customer (`kind`: "ok", "decline" or "auth"; last4 for the label).
      add(customer, { kind = "ok", last4 = "4242", brand = "visa" } = {}) {
        const pmId = id(kind === "ok" ? "pm" : `pm_${kind}`);
        methods.set(pmId, { id: pmId, type: "card", customer, card: { brand, last4, exp_month: 12, exp_year: 2030 }, billing_details: { name: null } });
        return pmId;
      },
    },
    setupIntents: {
      async create(params) {
        calls.push(["setupIntents.create", params]);
        const pmId = params.payment_method || id("pm");
        const pm = cardOf(pmId);
        pm.customer = params.customer;
        const si = { id: id("seti"), client_secret: `${id("seti")}_secret`, customer: params.customer, payment_method: pmId, status: "succeeded", usage: params.usage };
        setups.set(si.id, si);
        return si;
      },
      async retrieve(siId) { return setups.get(siId) || null; },
    },
    paymentIntents: {
      async create(params, options = {}) {
        calls.push(["paymentIntents.create", params, options]);
        if (options.idempotencyKey && byKey.has(options.idempotencyKey)) return byKey.get(options.idempotencyKey);
        const pm = cardOf(params.payment_method);
        const base = { id: id("pi"), amount: params.amount, currency: params.currency, customer: params.customer, metadata: params.metadata || {}, payment_method: pm };
        if (/decline/.test(params.payment_method)) {
          const intent = { ...base, status: "requires_payment_method", last_payment_error: { message: "Your card was declined." } };
          intents.set(intent.id, intent);
          throw cardError("Your card was declined.", "card_declined", intent);
        }
        if (/auth/.test(params.payment_method)) {
          const intent = { ...base, status: "requires_action" };
          intents.set(intent.id, intent);
          throw cardError("This payment requires authentication.", "authentication_required", intent);
        }
        const intent = { ...base, status: "succeeded", amount_received: params.amount };
        intents.set(intent.id, intent);
        if (options.idempotencyKey) byKey.set(options.idempotencyKey, intent);
        return intent;
      },
      async retrieve(piId) { return intents.get(piId) || null; },
      async search({ query }) {
        const wanted = /autopay_charge_id'\]:'(\d+)'/.exec(String(query || ""));
        return { data: [...intents.values()].filter((pi) => wanted && pi.metadata.autopay_charge_id === wanted[1]) };
      },
    },
  };
}

let sharedOne = null;
const shared = () => (sharedOne = sharedOne || create());

module.exports = { create, shared };
