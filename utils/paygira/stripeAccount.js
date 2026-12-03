"use strict";

// A school's own Stripe account, managed from Finance › Settings without leaving the page:
//   session(orgId, kind)  — a Stripe Connect embedded-components session for the pop-up:
//                           "setup" (Stripe's own sign-up steps) or "manage" (account details,
//                           bank account and payouts). Makes the Express account the first time.
//   check(orgId)          — "Check it works": what Stripe says about the account, as a short list.
//   testPayment(orgId)    — only while Managira's Stripe is in test mode: $1.00 with Stripe's test
//                           card, sent to the school's account the way a parent's is, then refunded.
// The same account columns and Express account as /account/stripe-connect/onboard.
const db = require("../../config/db");
const cfg = require("../stripeConfig");

class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function context(organizationId) {
  const settings = await cfg.getStripeSettings(db);
  const mode = cfg.normalizeMode(settings.mode);
  const stripe = await cfg.getStripePlatformClient(db).catch(() => null);
  if (!stripe) throw new AccountError("Online payments aren't available right now. Try again later.", 503);
  await cfg.ensureStripeConnectAccountSchema(db);
  const row = (await db.query(
    `SELECT stripe_connect_account_id, stripe_connect_account_id_test, stripe_connect_account_id_live, organization_name, email
       FROM organizations WHERE organization_id = $1`,
    [organizationId]
  )).rows[0] || {};
  return { stripe, mode, row, accountId: cfg.getStripeConnectAccountId(row, mode) || null };
}

async function existing(stripe, accountId) {
  if (!accountId) return null;
  try { return await stripe.accounts.retrieve(accountId); } catch (e) {
    if (e && (e.code === "account_invalid" || e.statusCode === 404 || /No such account|does not have access/i.test(String(e.message)))) return null;
    throw e;
  }
}

// The account, made (Express, like the onboarding link) when the school has none yet.
async function accountFor(organizationId, { create = false } = {}) {
  const ctx = await context(organizationId);
  let account = await existing(ctx.stripe, ctx.accountId);
  if (!account && create) {
    account = await ctx.stripe.accounts.create({
      type: "express",
      email: ctx.row.email || undefined,
      business_profile: { name: ctx.row.organization_name || undefined },
      metadata: { organization_id: String(organizationId) },
    });
    await cfg.saveOrganizationStripeConnectAccountId(organizationId, account.id, db, ctx.mode);
  }
  return { ...ctx, account };
}

const statusOf = (account) => ({
  connected: Boolean(account && account.charges_enabled),
  detailsDone: Boolean(account && account.details_submitted),
  last4: account ? String(account.id).slice(-4) : "",
});

async function session(organizationId, kind) {
  const ctx = await accountFor(organizationId, { create: true });
  const components = kind === "manage"
    ? {
      account_management: { enabled: true, features: { external_account_collection: true } },
      payouts: { enabled: true, features: { instant_payouts: false, standard_payouts: true, edit_payout_schedule: true, external_account_collection: true } },
      notification_banner: { enabled: true, features: { external_account_collection: true } },
    }
    : {
      account_onboarding: { enabled: true, features: { external_account_collection: true } },
    };
  const made = await ctx.stripe.accountSessions.create({ account: ctx.account.id, components });
  summaries.delete(organizationId);
  const publishableKey = await cfg.getActiveStripePublicKey(db).catch(() => "");
  if (!publishableKey) throw new AccountError("Online payments aren't available right now. Try again later.", 503);
  return { clientSecret: made.client_secret, publishableKey, testMode: ctx.mode !== "live", ...statusOf(ctx.account) };
}

// "Check it works": each line is ok / not, in plain words, with what to do when it isn't.
async function check(organizationId) {
  const ctx = await accountFor(organizationId);
  const a = ctx.account;
  const testMode = ctx.mode !== "live";
  if (!a) {
    return { testMode, ok: false, connected: false, items: [{ ok: false, label: "Stripe account", hint: "Select Connect Stripe to set it up." }] };
  }
  const due = [...new Set([...(a.requirements?.past_due || []), ...(a.requirements?.currently_due || [])])];
  const banks = (a.external_accounts && a.external_accounts.data) ? a.external_accounts.data.length : 0;
  const items = [
    { ok: true, label: "Stripe account connected" },
    { ok: Boolean(a.details_submitted), label: "School details sent to Stripe", hint: "Open Manage and finish Stripe's steps." },
    { ok: Boolean(a.charges_enabled), label: "Can take payments from families", hint: "Stripe is still checking your details. Open Manage to see what it needs." },
    { ok: Boolean(a.payouts_enabled) && banks > 0, label: "Bank account for deposits", hint: "Open Manage and add the bank account Stripe pays into." },
    { ok: due.length === 0, label: "Nothing Stripe still needs", hint: `Stripe asks for ${due.length} more detail${due.length === 1 ? "" : "s"}. Open Manage to send them.` },
  ];
  return { testMode, ok: items.every((i) => i.ok), ...statusOf(a), items };
}

// $1.00 with Stripe's test card, to the school's account like a parent's payment, refunded at once.
async function testPayment(organizationId) {
  const ctx = await accountFor(organizationId);
  if (ctx.mode === "live") throw new AccountError("Test payments only run while Managira is in test mode. Pay a small bill as a parent to try it for real.");
  if (!ctx.account || !ctx.account.charges_enabled) throw new AccountError("Finish setting up Stripe first.");
  const intent = await ctx.stripe.paymentIntents.create({
    amount: 100,
    currency: cfg.getStripeChargeCurrency(),
    payment_method: "pm_card_visa",
    payment_method_types: ["card"],
    confirm: true,
    transfer_data: { destination: ctx.account.id },
    description: "Managira test payment",
    metadata: { organization_id: String(organizationId), managira_test: "1" },
  }, { idempotencyKey: `stripe-test:${organizationId}:${Date.now()}` });
  if (intent.status !== "succeeded") throw new AccountError("The test payment didn't go through. Open Manage to see what Stripe needs.");
  await ctx.stripe.refunds.create({ payment_intent: intent.id, reverse_transfer: true }).catch(() => null);
  return { ok: true, amount: 1, reference: intent.id };
}

// For the Settings page: the account's name and the bank it pays into, kept 5 minutes per school.
const summaries = new Map();
async function summary(organizationId) {
  const hit = summaries.get(organizationId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;
  const ctx = await accountFor(organizationId);
  const a = ctx.account;
  let value = { connected: false };
  if (a) {
    const bank = (a.external_accounts && a.external_accounts.data || [])[0] || null;
    value = {
      connected: Boolean(a.charges_enabled),
      name: (a.business_profile && a.business_profile.name) || (a.settings && a.settings.dashboard && a.settings.dashboard.display_name) || "",
      bank: bank ? { name: bank.bank_name || (bank.object === "card" ? (bank.brand || "Card") : "Bank account"), last4: bank.last4 || "" } : null,
      payouts: Boolean(a.payouts_enabled),
      testMode: ctx.mode !== "live",
    };
  }
  summaries.set(organizationId, { at: Date.now(), value });
  return value;
}
const forget = (organizationId) => summaries.delete(organizationId);

module.exports = { session, check, testPayment, summary, forget, AccountError };
