"use strict";

// A stand-in for Stripe.js (https://js.stripe.com/v3/) on a local copy, served at
// /__fake-stripe/stripe.js (utils/paygira/fakeStripeRoutes.js) and swapped in by tests and by hand
// (a browser extension or Puppeteer's request interception). It draws a small box in place of
// Stripe's payment form and confirms through /__fake-stripe/confirm, so a payment can be paid,
// declined, started as a bank debit (ACH) or sent to bank verification without Stripe.
//
// Choose what the next confirmation does with window.__fakeStripeScenario (or the box's menu):
// "card_ok" (default), "card_declined", "ach" or "ach_micro".
module.exports = `(function () {
  var lastTypes = null; // the ways to pay the page asked the form to offer (a card or a bank account, or both)
  function offered() {
    var types = lastTypes || [];
    return { cards: !types.length || types.some(function (t) { return t !== 'us_bank_account'; }), banks: !types.length || types.indexOf('us_bank_account') >= 0 };
  }
  // What the next confirmation does. A form that offers only a card (or only a bank account) can only do that kind.
  var scenario = function () {
    var v = window.__fakeStripeScenario || 'card_ok', o = offered();
    if (o.cards && !o.banks && !/^card/.test(v)) return 'card_ok';
    if (o.banks && !o.cards && !/^ach/.test(v)) return 'ach';
    return v;
  };
  function box(selector) {
    var host = document.querySelector(selector);
    if (!host) return null;
    var o = offered();
    host.innerHTML = '<div data-fake-stripe="1" style="border:1px dashed #94a3b8;border-radius:8px;padding:10px;font:13px system-ui">' +
      '<label>Stand-in payment form (local copy)<br><select data-fake-scenario style="margin-top:6px;padding:4px">' +
      (o.cards ? '<option value="card_ok">Card 4242 (paid)</option><option value="card_declined">Card (declined)</option>' : '') +
      (o.banks ? '<option value="ach">US bank account (debit starts)</option><option value="ach_micro">US bank account (needs small deposits)</option>' : '') + '</select></label></div>';
    var sel = host.querySelector('[data-fake-scenario]');
    sel.value = scenario();
    sel.addEventListener('change', function () { window.__fakeStripeScenario = sel.value; });
    return host;
  }
  function element(type) {
    var host = null, handlers = {};
    return {
      mount: function (selector) { host = box(selector); if (handlers.ready) handlers.ready({ availablePaymentMethods: null }); },
      on: function (name, fn) { handlers[name] = fn; },
      update: function () {}, destroy: function () {}, unmount: function () {}, collapse: function () {},
    };
  }
  window.Stripe = function (key) {
    return {
      elements: function (options) {
        lastTypes = options && Array.isArray(options.paymentMethodTypes) ? options.paymentMethodTypes : null;
        return {
          create: function (type) { return element(type); },
          submit: function () { return Promise.resolve({}); },
          update: function () {},
          getElement: function () { return null; },
        };
      },
      confirmPayment: function (args) {
        return fetch('/__fake-stripe/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ client_secret: args.clientSecret, scenario: scenario() }) })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data.error) return { error: data.error };
            return { paymentIntent: data.paymentIntent };
          });
      },
      // Bank accounts for automatic payments: the stand-in links "Stripe Test Bank" at once.
      collectBankAccountForSetup: function (args) { return Promise.resolve({ setupIntent: { client_secret: args.clientSecret, status: 'requires_confirmation' } }); },
      confirmUsBankAccountSetup: function (clientSecret) {
        return fetch('/__fake-stripe/confirm-setup', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ client_secret: clientSecret, scenario: scenario() }) })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.error ? { error: data.error } : { setupIntent: data.setupIntent }; });
      },
      confirmCardSetup: function (clientSecret) { return Promise.resolve({ setupIntent: { id: window.__fakeSetupIntentId, status: 'succeeded' } }); },
    };
  };
})();`;
