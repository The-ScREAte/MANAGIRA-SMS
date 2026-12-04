"use strict";

// The doors a local copy's stand-in Stripe uses (mounted in server.js only when
// utils/paygira/fakeStripe.js `allowed()`: PAYGIRA_FAKE_STRIPE=1, a database on this machine, not Render):
//   GET  /__fake-stripe/stripe.js       the stand-in Stripe.js
//   POST /__fake-stripe/confirm         the parent's browser confirms a payment { client_secret, scenario }
//   POST /__fake-stripe/settle          the bank pays or returns an ACH debit { payment_intent, result, message }
//                                       and Stripe's webhook for it reaches the real webhook route, signed
//   POST /__fake-stripe/event           what happens to a counted payment later: returned, dispute, dashboard_refund... (same webhook)
const express = require("express");
const fake = require("./fakeStripe");

function router(app) {
  const r = express.Router();
  r.use(express.json({ limit: "20kb" }));
  r.get("/stripe.js", (_req, res) => res.type("application/javascript").send(require("./fakeStripeJs")));

  r.post("/confirm", (req, res) => {
    try {
      const stripe = fake.shared();
      const pi = stripe.intentBySecret(String(req.body.client_secret || ""));
      if (!pi) return res.status(404).json({ error: { message: "No such payment." } });
      const done = stripe.confirmIntent(pi.id, String(req.body.scenario || "card_ok"));
      if (done.status === "requires_payment_method") return res.json({ error: { message: (done.last_payment_error && done.last_payment_error.message) || "Your card was declined." } });
      return res.json({ paymentIntent: { id: done.id, status: done.status, next_action: done.next_action || null } });
    } catch (error) {
      return res.status(400).json({ error: { message: error.message } });
    }
  });

  r.post("/confirm-setup", (req, res) => {
    const stripe = fake.shared();
    const scenario = String(req.body.scenario || "ach");
    const found = stripe.setupIntentBySecret ? stripe.setupIntentBySecret(String(req.body.client_secret || "")) : null;
    if (!found) return res.status(404).json({ error: { message: "No such setup." } });
    if (scenario === "ach_micro") { found.status = "requires_action"; found.next_action = { type: "verify_with_microdeposits" }; }
    else found.status = "succeeded";
    return res.json({ setupIntent: { id: found.id, status: found.status, next_action: found.next_action || null } });
  });

  // Stripe's webhook for an event, signed, to the real route.
  async function deliver(stripe, event) {
    const { payload, header } = stripe.signedBody(event, "whsec_localfake");
    const base = `http://127.0.0.1:${process.env.PORT || 4000}`;
    const answer = await fetch(`${base}/account/settings/finance/webhooks/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": header }, body: payload });
    return { ok: answer.ok, status: answer.status, text: answer.ok ? "" : await answer.text() };
  }

  // The days an ACH payment takes: it pays, or the bank sends it back. Stripe tells the webhook.
  r.post("/settle", async (req, res) => {
    try {
      const stripe = fake.shared();
      const id = String(req.body.payment_intent || "");
      const failed = req.body.result === "failed";
      if (failed) stripe.fail(id, req.body.message || undefined); else stripe.settle(id);
      const event = stripe.eventFor(id, failed ? "payment_intent.payment_failed" : "payment_intent.succeeded");
      if (!event) return res.status(404).json({ ok: false, message: "No such payment." });
      return res.json(await deliver(stripe, event));
    } catch (error) {
      return res.status(500).json({ ok: false, message: error.message });
    }
  });

  // Things that happen to a payment after it was counted, and Stripe's webhook for each (sent `repeat` times):
  //   kind: returned (the bank sends a debit back), dispute, dispute_warning, dispute_won, dispute_lost, dashboard_refund { amount_cents }
  r.post("/event", async (req, res) => {
    try {
      const stripe = fake.shared();
      const id = String(req.body.payment_intent || "");
      const kind = String(req.body.kind || "");
      let event = null;
      if (kind === "returned") { stripe.fail(id, req.body.message || undefined); event = stripe.eventFor(id, "payment_intent.payment_failed"); }
      else if (kind === "dispute") event = stripe.dispute(id, "charge.dispute.created", { status: "needs_response" });
      else if (kind === "dispute_warning") event = stripe.dispute(id, "charge.dispute.created", { status: "warning_needs_response" });
      else if (kind === "dispute_won") event = stripe.dispute(id, "charge.dispute.closed", { status: "won" });
      else if (kind === "dispute_lost") event = stripe.dispute(id, "charge.dispute.closed", { status: "lost" });
      else if (kind === "dashboard_refund") event = stripe.dashboardRefund(id, Number(req.body.amount_cents) || undefined).event;
      if (!event) return res.status(404).json({ ok: false, message: "No such payment or event." });
      let answer = null;
      for (let i = 0; i < Math.min(Math.max(Number(req.body.repeat) || 1, 1), 5); i += 1) answer = await deliver(stripe, event);
      return res.json(answer);
    } catch (error) {
      return res.status(500).json({ ok: false, message: error.message });
    }
  });
  return r;
}

module.exports = { router };
