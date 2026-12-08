"use strict";

// Finance › Settings (feature finance_simple): the one place a school sets up money. This builds what
// views/account/finance/settings.ejs draws; each part reads from the same place the older pages did
// (payout account: utils/payoutDestination.js; online ways: utils/stripeMethods.js; office ways and the
// rest: finance_psp_settings; fee: organizations.platform_fee_bearer; cards: stored_cards).
// `ctx` comes from utils/paygira/pages/index.js.
async function load(ctx) {
  const { fin, db, organizationId, psp, profile, stripeRuntime, req } = ctx;
  const stripeMethods = require("../../stripeMethods");
  const autopay = require("../autopay");
  const options = require("../schoolOptions");
  const { userHasPermission, sessionActor, PERMISSIONS } = require("../../../middleware/permissionMiddleware");

  const creds = await require("../../stripeConfig").getStripePlatformCredentials(db).catch(() => ({ secretKey: "" }));
  const secretKey = String((creds && creds.secretKey) || "").trim();
  const [available, destination, templates, autopayReady, cards, feeBearer, feePct, canBilling] = await Promise.all([
    secretKey ? stripeMethods.platformMethods(secretKey).catch(() => new Set(["card"])) : Promise.resolve(null),
    require("../../payoutDestination").resolveSchoolPayoutDestination(organizationId, db, { fresh: true }).catch(() => ({})),
    fin.loadTemplates(organizationId).catch(() => []),
    autopay.ready(db).catch(() => false),
    require("../../orgChargeCards").getOrgChargeCards(db, organizationId).catch(() => []),
    require("../../platformFee").getOrgPlatformFeeBearer(organizationId).catch(() => "parent"),
    require("../../platformFee").getPlatformFeeSettings().then((s) => s.percentage).catch(() => 0),
    userHasPermission(db, sessionActor(req), PERMISSIONS.MANAGE_BILLING).catch(() => false),
  ]);
  const stripeKey = await require("../../stripeConfig").getActiveStripePublicKey(db).catch(() => "");
  // A school in a hub: its hub pays the plan, so its cards have no Plan switch.
  const hubSchool = (await db.query("SELECT (is_hub_member AND hub_id IS NOT NULL) AS hub FROM organizations WHERE organization_id = $1", [organizationId]).catch(() => ({ rows: [] }))).rows[0]?.hub === true;
  const payoutCounts = (await db.query(
    "SELECT card_id, count(*)::int AS n FROM org_payouts WHERE organization_id = $1 AND status IN ('active','paused') GROUP BY card_id", [organizationId]
  ).catch(() => ({ rows: [] }))).rows.reduce((m, r) => { m[r.card_id] = r.n; return m; }, {});
  // The school's Paystack accounts (bank or mobile money), managed on this page (public/js/financePaystack.js).
  const paystackAccounts = canBilling
    ? (await db.query(
      `SELECT id, account_type, business_name, account_holder_name, bank_name, account_number, momo_provider, momo_number, is_primary
         FROM paystack_subaccounts WHERE organization_id = $1 AND account_type IN ('bank', 'mobile_money')
        ORDER BY is_primary DESC, created_at`, [organizationId]
    ).catch(() => ({ rows: [] }))).rows
    : [];
  // Managira's whole platform in Stripe's test mode (Admin › Billing rules › Payment settings): say so.
  const testMode = (await require("../../stripeConfig").getStripeSettings(db).then((x) => x.mode).catch(() => "live")) !== "live";
  const opt = options.fromPsp(organizationId, psp);

  // Where payments go.
  const stripeOn = Boolean(destination.stripe && destination.stripe.available);
  const paystackOn = Boolean(destination.paystack && destination.paystack.available);
  const showPaystack = paystackOn || Boolean(destination.paystack && destination.paystack.countrySupported);
  const provider = destination.provider || "";
  const accountId = String((destination.stripe && destination.stripe.accountId) || "");
  const last4 = accountId ? accountId.slice(-4) : "";
  const connected = Boolean(provider);

  // Ways to pay online: what Stripe has on; before Stripe is set up, the catalog (shown as coming).
  const chosen = stripeMethods.chosenBy(psp);
  const live = available ? stripeMethods.choicesFor(available, chosen) : [];
  const methods = live.length
    ? live.map((m) => ({ id: m.id, label: m.label, detail: m.detail, on: Boolean(m.on), fixed: Boolean(m.fixed), soon: false }))
    : stripeMethods.CATALOG.map((m) => ({ id: m.id, label: m.label, detail: m.detail, on: m.id === "card", fixed: m.id === "card", soon: m.id !== "card" }));
  const offered = methods.filter((m) => m.on && !m.soon).map((m) => m.label.replace(/ \(ACH\)$/, ""));

  const allowed = fin.computeAllowedMethods(psp, { stripeOn: connected });
  const office = {
    bank_name: String(psp.bank_name || ""), bank_account_name: String(psp.bank_account_name || ""),
    bank_account_number: String(psp.bank_account_number || ""), bank_branch: String(psp.bank_branch || ""),
    momo_provider: String(psp.momo_provider || ""), momo_number: String(psp.momo_number || ""), momo_name: String(psp.momo_name || ""),
  };
  const usCountry = /^(us|usa|united states)/i.test(String(profile.organization_country || ""));
  const feeText = feeBearer === "school" ? "Service fee paid by the school" : "Service fee paid by parents";

  const strip = [];
  if (testMode && connected && provider !== "paystack") strip.push("Test mode: no real money moves");
  strip.push(connected
    ? `Online payments: ${provider === "paystack" ? "Paystack" : "Stripe"} connected`
    : "Online payments: Not connected");
  // The ways' own names (Card, Apple Pay, Bank account); a long list ends "and N more".
  const named = offered.map((label, i) => (i === 0 ? label : label.replace(/^Card$/, "card")));
  const shortList = named.length > 3 ? [...named.slice(0, 3), `${named.length - 3} more`] : named;
  strip.push(connected ? `Families can pay by ${listWords(shortList)}` : "Families can’t pay online yet");
  if (allowed.bankOn) strip.push("Bank transfer details shown");
  strip.push(feeText);

  return {
    can: { save: Boolean((ctx.access || {}).settings), billing: canBilling, payouts: Boolean((ctx.access || {}).payouts), addCard: Boolean(canBilling && stripeKey && String(profile.billing_provider || "stripe") === "stripe") },
    stripeKey: canBilling ? String(stripeKey || "") : "",
    strip,
    payout: {
      connected, provider, last4, stripeOn, paystackOn, showPaystack,
      stripeStarted: Boolean(accountId) && !stripeOn, // an account made, Stripe's steps not finished
      preference: destination.preference || "", reason: destination.reason || "",
      both: stripeOn && paystackOn,
      text: connected
        ? (provider === "paystack" ? "Parent payments go to your Paystack account." : `Parent payments go to your Stripe account${last4 ? " ending " + last4 : ""}.`)
        : "No account is connected yet, so families can’t pay online.",
    },
    methods,
    stripeKnown: Boolean(available),
    office, officeMomo: Boolean(office.momo_provider || office.momo_number || !usCountry),
    fee: { bearer: feeBearer, pct: Number(feePct) || 0 },
    autopay: autopay.isOn(organizationId) && autopayReady
      ? await autopayFor(db, organizationId, psp, connected)
      : null,
    // Refunds (feature paygira_refunds): whether families are emailed when a refund is made.
    refunds: (await require("../refunds").active(db, organizationId).catch(() => false)) ? { notify: String(psp.refund_notify || "on") !== "off" } : null,
    shared: opt.sharedBills ? { on: true } : (require("../payerShares").isOn(organizationId) ? { on: false } : null),
    agreements: opt.agreements ? { on: true } : (require("../agreements").isOn(organizationId) ? { on: false } : null),
    // Installments after a bill exists (feature paygira_installment_requests): off until the school chooses.
    installments: require("../installmentPlans").isOn(organizationId) ? require("../installmentPlans").settingsOf(psp) : null,
    discounts: await discountsFor(db, organizationId),
    paystackAccounts: paystackAccounts.map((a) => {
      const momo = a.account_type === "mobile_money";
      const number = String((momo ? a.momo_number : a.account_number) || "");
      const MOMO = { mtn: "MTN", vodafone: "Vodafone Cash", airtel_tigo: "AirtelTigo", orange: "Orange Money" };
      return {
        id: a.id, type: a.account_type, primary: Boolean(a.is_primary),
        label: momo ? `${MOMO[String(a.momo_provider || "").toLowerCase()] || "Mobile money"}` : String(a.bank_name || "Bank account"),
        kind: momo ? "Mobile money" : "Bank account",
        last4: number.slice(-4),
        holder: String(a.account_holder_name || a.business_name || ""),
      };
    }),
    country: String(profile.organization_country || ""),
    cards: cards.map((c) => ({
      id: c.id, code: c.authorization_code, brand: String(c.card_type || "Card"), last4: c.last4 || "", exp: c.exp_month && c.exp_year ? `${c.exp_month}/${String(c.exp_year).slice(-2)}` : "",
      primary: c.is_primary, provider: String(c.provider || "stripe"), name: String(c.display_name || ""), payouts: c.use_for_payouts !== false, backup: c.is_backup !== false,
      payoutCount: payoutCounts[c.id] || 0,
    })),
    hubSchool,
    stripeJobs: await require("../stripeBalance").jobsFor(organizationId).catch(() => ({ payouts: false, plan: false, backup: false })),
    invoiceNote: String((psp && psp.invoice_footer) || ""),
    savedBills: templates.length,
  };
}

// Automatic payments: the school's choice, and who is required to use them and for which kinds of bill.
async function autopayFor(db, organizationId, psp, connected) {
  const autopay = require("../autopay");
  const rules = autopay.rulesOf(psp);
  const families = rules.families.length
    ? (await db.query(
      "SELECT guardian_id, first_name, last_name FROM guardian_profiles WHERE organization_id = $1 AND guardian_id = ANY($2::int[]) ORDER BY first_name, last_name LIMIT 500",
      [organizationId, rules.families]
    ).catch(() => ({ rows: [] }))).rows.map((g) => ({ id: g.guardian_id, name: [g.first_name, g.last_name].filter(Boolean).join(" ") }))
    : [];
  const agreementsOn = require("../agreements").isOn(organizationId);
  return {
    setting: autopay.settingOf(psp),
    ready: connected || autopay.fakeAllowed(),
    scope: rules.families.length ? "chosen" : "all",
    families,
    kinds: autopay.KINDS.filter((k) => k !== "agreement" || agreementsOn).map((key) => ({ key, label: autopay.KIND_LABELS[key], on: !rules.kinds.length || rules.kinds.includes(key) })),
  };
}

// Sibling and staff discounts (feature finance_discounts): the three rules as the page draws them.
// null where the feature is off or its table isn't there yet (the page then shows nothing).
async function discountsFor(db, organizationId) {
  const discounts = require("../discounts");
  if (!discounts.isOn(organizationId) || !(await discounts.ready(db))) return null;
  const rules = await discounts.listRules(db, organizationId).catch(() => []);
  const byKind = {};
  for (const kind of discounts.KINDS) {
    const r = rules.find((x) => x.kind === kind);
    byKind[kind] = r
      ? { active: r.active, mode: r.mode, value: r.value > 0 ? r.value : "", applies_to: r.applies_to, bill_types: r.bill_types || [], students: (r.student_ids || []).length }
      : { active: false, mode: "percent", value: "", applies_to: "all", bill_types: [], students: 0 };
  }
  // Names of the ticked students (the picker asks for the rest as someone searches).
  const custom = rules.find((x) => x.kind === "custom");
  const chosen = custom && custom.student_ids.length
    ? (await db.query("SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[]) ORDER BY last_name, first_name LIMIT 200", [organizationId, custom.student_ids])).rows
        .map((x) => ({ id: x.student_id, name: [x.first_name, x.last_name].filter(Boolean).join(" ") }))
    : [];
  return { rules: byKind, chosen };
}

function listWords(items) {
  const list = items.filter(Boolean);
  if (list.length <= 1) return list[0] || "card";
  return list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
}

module.exports = { load };
