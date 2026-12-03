"use strict";

// Finance › Payments › Payouts tab (feature finance_simple): paying staff and vendors. The tab is part of the
// Payments page (views/account/finance/payments.ejs, utils/paygira/pages/payments.js); its list, form and history are
// drawn in the browser from the existing /account/settings/payouts.json routes (routes/payoutRoute.js,
// controllers/payoutController.js). This only gives the page what it needs.
async function load(ctx) {
  const codes = ["USD", "GHS", "NGN", "GBP", "EUR"];
  return { currencies: [ctx.currency, ...codes.filter((c) => c !== ctx.currency)] };
}

module.exports = { load };
