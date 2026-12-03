"use strict";

// Paying with the school's Stripe balance (where parents' payments land), as Finance › Settings ›
// Cards and accounts chooses it for Payouts, Plan or Backup. Stripe "account debits": the platform
// charges the school's connected account (`charges.create({ source: acct_… })`); if the balance is
// short, Stripe takes the rest from the school's own bank account.
//   jobsFor(orgId)          → { payouts, plan, backup } true where the Stripe balance does that job
//   setJob(orgId, job, on)  → saves it (finance_psp_settings.data.stripe_balance)
//   debit({...})            → { success, id, message, declined } — one idempotency key per attempt
const db = require("../../config/db");
const cfg = require("../stripeConfig");

const JOBS = ["payouts", "plan", "backup"];

async function jobsFor(organizationId, dbClient = db) {
  const row = (await dbClient.query("SELECT data FROM finance_psp_settings WHERE organization_id = $1", [organizationId]).catch(() => ({ rows: [] }))).rows[0];
  const saved = (row && row.data && row.data.stripe_balance) || {};
  return Object.fromEntries(JOBS.map((job) => [job, saved[job] === true]));
}

async function setJob(organizationId, job, on, dbClient = db) {
  if (!JOBS.includes(job)) throw new Error("Unknown job.");
  await dbClient.query(
    `INSERT INTO finance_psp_settings (organization_id, data, updated_at) VALUES ($1, '{}'::jsonb, NOW())
     ON CONFLICT (organization_id) DO NOTHING`, [organizationId]
  );
  await dbClient.query(
    `UPDATE finance_psp_settings
        SET data = COALESCE(data, '{}'::jsonb) || jsonb_build_object('stripe_balance',
                   COALESCE(data->'stripe_balance', '{}'::jsonb) || jsonb_build_object($2::text, $3::boolean)),
            updated_at = NOW()
      WHERE organization_id = $1`,
    [organizationId, job, Boolean(on)]
  );
}

// The school's connected account in the current mode, or null.
async function accountOf(organizationId, dbClient = db) {
  const settings = await cfg.getStripeSettings(dbClient);
  const row = (await dbClient.query(
    "SELECT stripe_connect_account_id, stripe_connect_account_id_test, stripe_connect_account_id_live FROM organizations WHERE organization_id = $1",
    [organizationId]
  )).rows[0] || {};
  return cfg.getStripeConnectAccountId(row, settings.mode) || null;
}

async function debit({ organizationId, amountMinor, currency = "usd", idempotencyKey, description, metadata = {}, dbClient = db }) {
  const account = await accountOf(organizationId, dbClient).catch(() => null);
  if (!account) return { success: false, message: "The school's Stripe account isn't connected." };
  try {
    const stripe = await cfg.getStripePlatformClient(dbClient);
    const charge = await stripe.charges.create({
      amount: Number(amountMinor),
      currency: String(currency || "usd").toLowerCase(),
      source: account,
      description: description || "Managira",
      metadata: { ...metadata, organization_id: String(organizationId), paid_from: "stripe_balance" },
    }, idempotencyKey ? { idempotencyKey } : undefined);
    if (charge.status === "succeeded" || charge.status === "pending") return { success: true, id: charge.id };
    return { success: false, declined: true, message: charge.failure_message || "Stripe didn't take it from the balance." };
  } catch (error) {
    const known = error && (error.type === "StripeCardError" || error.type === "StripeInvalidRequestError" || error.type === "StripePermissionError");
    return { success: false, declined: Boolean(known), message: (error && error.message) || "Stripe didn't take it from the balance." };
  }
}

module.exports = { JOBS, jobsFor, setJob, accountOf, debit };
