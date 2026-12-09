"use strict";

// Admin › Billing rules and Admin › Organizations, one way each:
//
//  Billing rules (/admin/billing-rules; /admin/servicePricing redirects to it), four tabs:
//   - Schools: plans and what they include, price lists by country, and Products: every add-on's
//     standard price, each product's price in a country's list (open the row) and the standard
//     price of a bigger API allowance. A single school's bill is worked out in utils/orgPricing.js.
//   - Hubs: the standard add-on prices a new hub starts with (a hub's own prices are on its
//     Billing page) and the extra products hubs can add (utils/hubBilling.js).
//   - Terms & discounts: billing cycles, the free trial and promo codes.
//   - Payment settings: gateway, platform fee, Paystack and Stripe modes.
//  Organizations (/admin/hubs), two tabs: single schools (with their own pricing, details,
//  licenses, hold and delete) and hubs.
//
// Forms open in the side panel and save in place (public/js/adminHubs.js): every POST answers
// with req.flash + redirect, which the admin router turns into JSON for those forms.

const db = require("../config/db");
const hubBilling = require("../utils/hubBilling");
const orgPricing = require("../utils/orgPricing");
const planCatalog = require("../utils/planCatalog");
const { COUNTRIES_BY_CONTINENT, COUNTRY_NAME_LOOKUP } = require("../utils/countries");
const { getPaystackSettings } = require("../utils/paystackConfig");
const { getPaymentProvider } = require("../utils/paymentProviderConfig");
const { getStripeSettings, getStripePlatformCredentials } = require("../utils/stripeConfig");
const { getPlatformFeeSettings } = require("../utils/platformFee");
const { ensurePaymentProviderSchema } = require("../utils/paymentProviderSchema");
const { invalidateAccessForPlan } = require("../utils/accessCache");

const PRICING = "/admin/billing-rules";
const ORGS = "/admin/hubs";
const subscriptionCancel = require("../utils/subscriptionCancel");
const TABS = ["schools", "hubs", "terms", "payments"];
const TAB_ALIASES = { discounts: "terms", cycles: "terms", trial: "terms", prices: "schools", products: "schools" };
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};
// A switch posts a hidden "0" then "1" when ticked: the last value counts.
const on = (value) => {
  const last = Array.isArray(value) ? value[value.length - 1] : value;
  return last === true || last === "true" || last === "on" || last === "1";
};

// A side-panel form opened by its own address goes back to its page with the panel open.
function panelOnly(req, res, page) {
  if (res.locals.drawer) return true;
  res.redirect(`${page}${page.includes("?") ? "&" : "?"}drawer=${encodeURIComponent(req.originalUrl.split("?")[0])}`);
  return false;
}
const panelMissing = (res, text) => res.status(404).send(`<p class="ahd-missing">${text}</p>`);

async function setting(key, fallback = null) {
  try {
    const row = (await db.query("SELECT value FROM app_settings WHERE key = $1 LIMIT 1", [key])).rows[0];
    return row ? row.value : fallback;
  } catch (_error) {
    return fallback;
  }
}

// ------------------------------------------------------------------ data for the pages

async function loadPlans() {
  const [plans, features] = await Promise.all([
    db.query(
      `SELECT p.id, p.plan_name, p.description, p.is_active,
              COALESCE(ARRAY_AGG(pf.feature_id ORDER BY pf.feature_id) FILTER (WHERE pf.feature_id IS NOT NULL), '{}') AS feature_ids,
              (SELECT COUNT(*)::int FROM organizations o WHERE o.plan_id = p.id AND o.deleted = false) AS schools
         FROM plans p
         LEFT JOIN plan_features pf ON pf.plan_id = p.id
        GROUP BY p.id
        ORDER BY p.id`
    ),
    db.query("SELECT id, feature_name, price_usd FROM features ORDER BY feature_name"),
  ]);
  // The plan features in catalog order (utils/planCatalog.js), and what each plan has of them.
  const catalog = planCatalog.planForm(features.rows);
  const everyPlan = catalog.core.filter((item) => item.headline).map((item) => item.label);
  const withIncludes = (p) => {
    const ids = new Set((p.feature_ids || []).map(Number));
    const included = catalog.choices.filter((item) => item.ids.some((id) => ids.has(id)));
    // `includes`: what the plan has, as schools read it (what every plan has, then its own).
    return { ...p, feature_ids: [...ids], included: included.map((item) => item.key), includes: [...everyPlan, ...included.map((item) => item.label)] };
  };
  return { plans: plans.rows.map(withIncludes), features: features.rows, catalog };
}

// Countries priced together, each with its countries, months per term, plan prices and schools.
async function loadRegions() {
  try {
    const [regions, countries, prices, months, schools] = await Promise.all([
      db.query("SELECT * FROM pricing_regions ORDER BY is_default DESC, LOWER(name), sort_order"),
      db.query("SELECT region_id, country_code, country_name FROM pricing_region_countries ORDER BY country_name"),
      db.query("SELECT * FROM plan_region_prices"),
      db.query("SELECT key, value FROM app_settings WHERE key LIKE 'dynamic_region_term_months_%' OR key IN ('dynamic_term_months')"),
      db.query(
        `SELECT prc.region_id, COUNT(DISTINCT o.organization_id)::int AS n
           FROM pricing_region_countries prc
           JOIN organizations o ON o.deleted = false AND UPPER(TRIM(o.organization_country)) IN (UPPER(prc.country_code), UPPER(prc.country_name))
          GROUP BY prc.region_id`
      ),
    ]);
    const monthsOf = new Map(months.rows.map((r) => [r.key, parseInt(r.value, 10)]));
    const fallbackMonths = monthsOf.get("dynamic_term_months") || 3;
    const schoolsOf = new Map(schools.rows.map((r) => [Number(r.region_id), r.n]));
    return regions.rows.map((region) => ({
      ...region,
      term_months: monthsOf.get(`dynamic_region_term_months_${region.id}`) || fallbackMonths,
      countries: countries.rows.filter((c) => Number(c.region_id) === Number(region.id)),
      prices: prices.rows.filter((p) => Number(p.region_id) === Number(region.id)),
      schools: schoolsOf.get(Number(region.id)) || 0,
    }));
  } catch (error) {
    if (error.code === "42P01") return [];
    throw error;
  }
}

async function loadCycles() {
  try {
    return (await db.query(
      `SELECT c.*, (SELECT COUNT(*)::int FROM payments p JOIN organizations o ON o.organization_id = p.organization_id
                     WHERE p.billing_period_key = c.cycle_key AND o.deleted = false) AS schools
         FROM dynamic_billing_cycles c ORDER BY c.months, c.sort_order`
    )).rows;
  } catch (error) {
    if (error.code === "42P01") return [];
    throw error;
  }
}

// How many single schools use each add-on, and Mira's seats across them.
async function addonUse() {
  const ints = await hubBilling.integrationSql(db);
  const rows = (await db.query(
    `SELECT o.organization_id, ${ints}, ${hubBilling.SEATS_SQL("o")}
       FROM organizations o
      WHERE o.deleted = false AND (o.hub_id IS NULL OR COALESCE(o.is_hub_member, false) = false)`
  )).rows;
  const use = {};
  hubBilling.INTEGRATIONS.forEach(({ key, seat }) => {
    const using = rows.filter((r) => r[`int_${key}`]);
    use[key] = { schools: using.length, seats: seat ? using.reduce((n, r) => n + (Number(r[`seats_${seat}`]) || 0), 0) : null };
  });
  use.total = rows.length;
  return use;
}

// ------------------------------------------------------------------ Billing rules page

async function pricingGet(req, res) {
  try {
    await ensurePaymentProviderSchema(db);
    await hubBilling.ensureHubBillingSchema(db);
    const [{ plans, features, catalog }, regions, cycles, schoolPrices, hubPrices, use, hubFees, addons, addonHubs, trialEnabled, trialDays,
      paystack, stripe, provider, platformFee, regionPrices, apiPrice, promoCodes] = await Promise.all([
      loadPlans(),
      loadRegions(),
      loadCycles(),
      orgPricing.standardAddonPrices(db),
      hubBilling.loadIntegrationPrices(db),
      addonUse(),
      db.query("SELECT integration_fees FROM hub_billing").then((r) => r.rows.map((x) => x.integration_fees || {})),
      hubBilling.listAddons(db),
      db.query(`SELECT addon_id, COUNT(DISTINCT hub_id)::int AS hubs FROM hub_billing_charges WHERE addon_id IS NOT NULL AND status = 'approved' GROUP BY addon_id`)
        .then((r) => Object.fromEntries(r.rows.map((x) => [x.addon_id, x.hubs]))),
      setting("free_trial_enabled", "false"),
      setting("free_trial_days", "7"),
      getPaystackSettings(db),
      getStripeSettings(db),
      getPaymentProvider(db),
      getPlatformFeeSettings(db),
      orgPricing.loadRegionAddonPrices(db),
      orgPricing.apiAllowanceStandardPrice(db),
      db.query("SELECT id, code, discount_percentage, expiration_date FROM promo_codes ORDER BY expiration_date DESC, id DESC LIMIT 200").then((r) => r.rows).catch(() => []),
    ]);
    // Schools given a bigger API allowance at a price: each grant has its own price (Admin › API requests);
    // the standard one here is what a grant starts from.
    const apiPriced = await db.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(monthly_price), 0)::numeric AS total FROM api_allowances WHERE monthly_price > 0")
      .then((r) => ({ schools: r.rows[0].n, total: Number(r.rows[0].total) })).catch(() => ({ schools: 0, total: 0 }));
    const stripeStatus = await getStripePlatformCredentials(db).catch(() => ({ mode: stripe.mode, issue: "Stripe platform key status could not be checked." }));
    // What each Stripe mode needs before it can take payments (the same checks as switching).
    const webhookSet = Boolean(String(process.env.STRIPE_FINANCE_WEBHOOK_SECRET || process.env.STRIPE_CONNECT_WEBHOOK_SECRET || process.env.STRIPE_WEBHOOK_SECRET || "").trim());
    const stripeReadiness = Object.fromEntries(["test", "live"].map((mode) => {
      const live = mode === "live";
      const secret = String((live ? stripe.liveSecretKey : stripe.testSecretKey) || "").trim();
      const publicKey = String((live ? stripe.livePublicKey : stripe.testPublicKey) || "").trim();
      const connect = String((live ? process.env.STRIPE_CONNECT_LIVE_SECRET_KEY : process.env.STRIPE_CONNECT_TEST_SECRET_KEY) || process.env.STRIPE_CONNECT_SECRET_KEY || "").trim();
      const prefix = live ? "sk_live_" : "sk_test_";
      const checks = [
        { label: "Secret and publishable keys", ok: Boolean(secret && publicKey && publicKey.startsWith(live ? "pk_live_" : "pk_test_")) },
        { label: "Platform key for school payouts (Connect)", ok: [connect, secret].some((k) => k.startsWith(prefix)) },
        { label: "Webhook signing secret", ok: webhookSet, needed: live },
      ];
      return [mode, { checks, ready: checks.every((c) => c.ok || c.needed === false) }];
    }));
    // The United States is the main price: the standard price IS the default list's (the United
    // States). Its row is the main input; every other list is an optional override, US first then A-Z.
    const defaultList = regions.find((r) => r.is_default) || null;
    const main = orgPricing.mainPrices({ standard: schoolPrices, byRegion: regionPrices, defaultRegionId: defaultList && defaultList.id, apiStandard: apiPrice });
    const mainName = defaultList && !defaultList.countries.some((c) => String(c.country_code).toUpperCase() === "US") ? defaultList.name : "United States";
    const otherLists = regions.filter((r) => !r.is_default).sort((x, y) => String(x.name).localeCompare(String(y.name), "en", { sensitivity: "base" }));
    res.render("admin/billingRules", {
      title: "Billing rules",
      tab: TABS.includes(req.query.tab) ? req.query.tab : (TAB_ALIASES[req.query.tab] || "schools"),
      plans,
      features,
      catalog,
      regions,
      cycles,
      countriesByContinent: COUNTRIES_BY_CONTINENT,
      integrations: hubBilling.INTEGRATIONS,
      includedIn: planCatalog.addonTiers(),
      planTiers: planCatalog.TIERS,
      apiPriced,
      apiPrice: main.api,
      mainPrices: main.products,
      mainName,
      defaultList,
      otherLists,
      regionPrices,
      promoCodes,
      unitsFor: hubBilling.unitsFor,
      unitOf: hubBilling.unitOf,
      unitLabel: hubBilling.unitLabel,
      seatCount: hubBilling.seatCount,
      seatWho: hubBilling.seatWho,
      perSeat: hubBilling.perSeat,
      schoolPrices: main.products,
      hubPrices,
      use,
      hubOwnPrices: hubBilling.INTEGRATIONS.reduce((m, { key }) => {
        const std = hubPrices[key];
        m[key] = hubFees.filter((f) => f[key] && f[key].on && (!std || Number(f[key].price) !== Number(std.price) || hubBilling.unitOf(key, f[key].unit) !== std.unit)).length;
        return m;
      }, {}),
      hubAddons: addons,
      addonHubs,
      money: hubBilling.money,
      freeTrialEnabled: trialEnabled === "true",
      freeTrialDays: String(trialDays),
      paystackMode: paystack.mode,
      stripeMode: stripe.mode,
      stripeKeys: stripe.masked || {},
      stripeStatus,
      stripeReadiness,
      paymentProvider: provider,
      platformFeePercentage: Number(platformFee.percentage || 0),
      messages: req.flash(),
      showFooterTopSection: false,
    });
  } catch (error) {
    console.error("[Admin pricing]", error.message);
    req.flash("error", "Could not load pricing.");
    res.redirect("/admin");
  }
}

// Add-on prices, one tab at a time: a single school's standard monthly price (Schools), or the
// standard price and billing mode a new hub starts with (Hubs). The Schools save is ONE write: the
// standard prices, each price list's own prices and the API allowance price are checked first and
// then saved together in one transaction, or not at all.
async function addonsPost(req, res) {
  const forHubs = req.body.part === "hubs";
  try {
    if (forHubs) {
      const result = await hubBilling.saveIntegrationPrices(db, { integrations: req.body.hub || {} });
      if (result.errors.length) req.flash("error", result.errors.join(" "));
      else req.flash("success", "Hub add-on prices saved. New hubs start with these; each hub keeps its own.");
    } else {
      const regions = (await db.query("SELECT id, name, is_default FROM pricing_regions").catch(() => ({ rows: [] }))).rows;
      const standard = orgPricing.parseStandardAddonPrices(req.body.school || {});
      const extra = orgPricing.parseRegionAndApiPrices({ byCountry: req.body.byCountry, api: req.body.apiPrice }, regions);
      const errors = [...standard.errors, ...extra.errors];
      if (errors.length) req.flash("error", errors.join(" "));
      else {
        // A price the United States list used to carry for itself becomes the main price (this save);
        // lists that were paying the old standard price keep it, so no bill moves.
        const defaultList = regions.find((r) => r.is_default);
        if (defaultList) {
          extra.byRegion = orgPricing.pinLegacyDefault({
            oldByRegion: await orgPricing.loadRegionAddonPrices(db),
            defaultRegionId: defaultList.id,
            standard: await orgPricing.standardAddonPrices(db),
            apiStandard: await orgPricing.apiAllowanceStandardPrice(db),
            byRegion: extra.byRegion,
            otherRegionIds: regions.filter((r) => !r.is_default).map((r) => r.id),
          });
        }
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          await orgPricing.saveProductPrices(client, { standard: standard.prices, byRegion: extra.byRegion, apiPrice: extra.apiPrice });
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
        const countries = Object.values(extra.byRegion).reduce((n, entries) => n + Object.keys(entries).length, 0);
        console.log(`[Admin billing rules] product prices saved by user ${req.session.userId || "?"}: ${Object.keys(standard.prices).length} standard, ${countries} by country, API allowance $${extra.apiPrice.toFixed(2)}`);
        req.flash("success", "Product prices saved. They apply from each school's next bill.");
      }
    }
  } catch (error) {
    console.error("[Admin billing rules] add-ons:", error.message);
    // Until 2027-03-09_app_settings_value_text.sql has run, a setting holds 255 characters: a few prices fill it.
    req.flash("error", error.code === "22001"
      ? "There are too many prices to save yet. The 2027-03-09 database update (it makes room for them) needs to run first. Nothing was changed."
      : "Could not save the product prices.");
  }
  res.redirect(`${PRICING}?tab=${forHubs ? "hubs" : "schools"}`);
}

// ---------- plans

async function planFormGet(req, res) {
  if (!panelOnly(req, res, PRICING)) return;
  const { plans, catalog } = await loadPlans();
  const plan = plans.find((p) => Number(p.id) === toId(req.params.planId));
  if (!plan) return panelMissing(res, "This plan no longer exists.");
  // The plan's price on the default (United States) list, shown with what it includes.
  const row = (await db.query(
    `SELECT x.base_price_usd, x.free_student_threshold, x.free_student_percent, x.per_student_rate_usd,
            (to_jsonb(x) ->> 'free_student_months') AS free_months,
            (SELECT value FROM app_settings WHERE key = 'dynamic_region_term_months_' || r.id) AS months
       FROM plan_region_prices x JOIN pricing_regions r ON r.id = x.region_id
      WHERE r.is_default AND x.plan_id = $1 AND x.is_active LIMIT 1`,
    [plan.id]
  ).catch(() => ({ rows: [] }))).rows[0];
  const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
  const price = row && Number(row.base_price_usd) > 0 ? {
    base: usd(row.base_price_usd),
    included: row.free_student_percent != null ? `${Number(row.free_student_percent)}% of` : Number(row.free_student_threshold),
    includedFor: Number(row.free_months) > 0 ? ` for a school's first ${Number(row.free_months) === 1 ? "month" : `${Number(row.free_months)} months`}` : "",
    extra: usd(row.per_student_rate_usd),
    per: String(row.months) === "1" ? "month" : "term",
  } : null;
  res.render("admin/forms/pricingPlan", { plan, catalog, price });
}

async function planPost(req, res) {
  const planId = toId(req.params.planId);
  const client = await db.connect();
  try {
    // Chosen plan features (by catalog key), plus what every plan includes, plus the old rows
    // the form no longer offers (the parent portal, Lesson Plans), which stay as they were.
    const chosen = new Set([].concat(req.body.features || []).map(String));
    await client.query("BEGIN");
    const plan = (await client.query("SELECT id, plan_name FROM plans WHERE id = $1 FOR UPDATE", [planId])).rows[0];
    if (!plan) throw Object.assign(new Error("This plan no longer exists."), { shown: true });
    const catalog = planCatalog.planForm((await client.query("SELECT id, feature_name FROM features")).rows);
    const had = new Set((await client.query("SELECT feature_id FROM plan_features WHERE plan_id = $1", [planId])).rows.map((r) => Number(r.feature_id)));
    const known = [...new Set([
      ...catalog.choices.filter((item) => chosen.has(item.key)).flatMap((item) => item.ids),
      ...catalog.coreIds,
      ...catalog.keptIds.filter((id) => had.has(id)),
    ])];
    await client.query("DELETE FROM plan_features WHERE plan_id = $1 AND NOT (feature_id = ANY($2::int[]))", [planId, known]);
    await client.query(
      `INSERT INTO plan_features (plan_id, feature_id)
       SELECT $1, f FROM unnest($2::int[]) AS f
        WHERE NOT EXISTS (SELECT 1 FROM plan_features pf WHERE pf.plan_id = $1 AND pf.feature_id = f)`,
      [planId, known]
    );
    // The plan's fallback total (used only where it has no prices by country) follows its features.
    // One short name per plan ("Starter", "Pro", "Premium"); an empty box keeps the name it has.
    const name = String(req.body.name || "").trim().replace(/\s+/g, " ").slice(0, 60) || plan.plan_name;
    const taken = (await client.query("SELECT 1 FROM plans WHERE LOWER(TRIM(plan_name)) = LOWER($1) AND id <> $2", [name, planId])).rowCount;
    if (taken) throw Object.assign(new Error(`Another plan is already called ${name}.`), { shown: true });
    await client.query(
      `UPDATE plans SET plan_name = $4, description = $2, is_active = $3,
              total_cost = COALESCE((SELECT SUM(f.price_usd) FROM plan_features pf JOIN features f ON f.id = pf.feature_id WHERE pf.plan_id = $1), 0)
        WHERE id = $1`,
      [planId, String(req.body.description || "").trim().slice(0, 500), on(req.body.isActive), name]
    );
    await client.query("COMMIT");
    await invalidateAccessForPlan(db, planId).catch(() => {});
    req.flash("success", `${name} saved.`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (!error.shown) console.error("[Admin pricing] plan:", error.message);
    req.flash("error", error.shown ? error.message : "Could not save the plan.");
  } finally {
    client.release();
  }
  res.redirect(`${PRICING}?tab=schools`);
}

// ---------- prices by country

// Free students for a time, and a school's own free students, need the 2026-11-20 database
// update; until it has run here, the forms say so (checked once a minute).
const columnChecks = new Map();
async function columnReady(table, column) {
  const key = `${table}.${column}`;
  const seen = columnChecks.get(key);
  if (seen && Date.now() - seen.at < 60000) return seen.ready;
  const ready = (await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2", [table, column]
  ).catch(() => ({ rows: [] }))).rows.length > 0;
  columnChecks.set(key, { at: Date.now(), ready });
  return ready;
}
const freeMonthsReady = () => columnReady("plan_region_prices", "free_student_months");
const FREE_MONTHS_CHOICES = [1, 2, 3, 4, 5, 6, 9, 12];

async function regionFormGet(req, res) {
  if (!panelOnly(req, res, PRICING)) return;
  const [{ plans }, regions] = await Promise.all([loadPlans(), loadRegions()]);
  const regionId = toId(req.params.regionId);
  const region = regionId ? regions.find((r) => Number(r.id) === regionId) : null;
  if (regionId && !region) return panelMissing(res, "This price list no longer exists.");
  // Countries already priced elsewhere are marked, so moving one is a choice.
  const takenBy = {};
  regions.forEach((r) => r.countries.forEach((c) => { if (!region || Number(r.id) !== Number(region.id)) takenBy[c.country_code] = r.name; }));
  res.render("admin/forms/pricingRegion", {
    region,
    plans: plans.filter((p) => p.is_active || (region && region.prices.some((x) => Number(x.plan_id) === Number(p.id)))),
    countriesByContinent: COUNTRIES_BY_CONTINENT,
    takenBy,
    defaultMonths: parseInt(await setting("dynamic_term_months", "3"), 10) || 3,
    freeMonthsReady: await freeMonthsReady(),
    freeMonthsChoices: FREE_MONTHS_CHOICES,
  });
}

function parseRegionPrices(body, planIds) {
  const errors = [];
  const prices = [];
  const all = body.prices && typeof body.prices === "object" ? body.prices : {};
  // Fields are named prices[plan_<id>][...]: a bare number would be read as an array index.
  planIds.forEach((planId) => {
    const p = all[`plan_${planId}`] || {};
    const blank = ["base", "free", "rate"].every((k) => String(p[k] == null ? "" : p[k]).trim() === "");
    if (blank) return;
    const base = orgPricing.parsePrice(p.base);
    // Free students: a number, or a share of the school's students.
    const asPercent = p.freeUnit === "percent";
    const freeText = String(p.free == null ? "" : p.free).replace(/[%\s]/g, "") || "0";
    const free = Number(freeText);
    const rateText = String(p.rate == null ? "" : p.rate).replace(/[$,\s]/g, "");
    const rate = rateText ? Number(rateText) : 0;
    // How long the free students last: blank for always, or a school's first N months.
    const monthsText = String(p.freeMonths == null ? "" : p.freeMonths).trim();
    const freeMonths = monthsText ? Number(monthsText) : null;
    if (base == null || Number.isNaN(base)) errors.push("Enter each plan's monthly price.");
    else if (asPercent && (!Number.isFinite(free) || free < 0 || free > 100)) errors.push("A share of free students must be between 0 and 100%.");
    else if (!asPercent && (!Number.isInteger(free) || free < 0 || free > 1000000)) errors.push("Free students must be a whole number.");
    else if (!Number.isFinite(rate) || rate < 0 || rate > 100000) errors.push("Enter the price per student, or 0.");
    else if (freeMonths != null && (!Number.isInteger(freeMonths) || freeMonths < 1 || freeMonths > 36)) errors.push("Free students can be for a school's first 1 to 36 months, or always.");
    else prices.push({ planId, base, free: asPercent ? 0 : free, freePercent: asPercent ? Math.round(free * 100) / 100 : null, rate: Math.round(rate * 10000) / 10000, freeMonths });
  });
  return { errors: [...new Set(errors)], prices };
}

async function regionPost(req, res) {
  const regionId = toId(req.params.regionId);
  const name = String(req.body.name || "").trim().slice(0, 120);
  const months = Number.parseInt(req.body.termMonths, 10);
  const codes = [...new Set([].concat(req.body.countries || []).map((c) => String(c || "").trim().toUpperCase()).filter((c) => COUNTRY_NAME_LOOKUP[c]))];
  const wantsDefault = on(req.body.isDefault);
  const active = regionId ? on(req.body.isActive) : true;
  const back = `${PRICING}?tab=schools`;
  if (!name) { req.flash("error", "Give the price list a name."); return res.redirect(back); }
  if (!Number.isInteger(months) || months < 1 || months > 12) { req.flash("error", "Months per term must be between 1 and 12."); return res.redirect(back); }
  const planIds = (await db.query("SELECT id FROM plans")).rows.map((r) => Number(r.id));
  const { errors, prices } = parseRegionPrices(req.body, planIds);
  if (errors.length) { req.flash("error", errors.join(" ")); return res.redirect(back); }
  // Free students as a share need the 2026-11-13 database update.
  const percentReady = (await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'plan_region_prices' AND column_name = 'free_student_percent'"
  )).rows.length > 0;
  if (!percentReady && prices.some((p) => p.freePercent != null)) {
    req.flash("error", "Free students as a percentage need the 2026-11-13 database update first.");
    return res.redirect(back);
  }
  const monthsReady = await freeMonthsReady();
  if (!monthsReady && prices.some((p) => p.freeMonths != null)) {
    req.flash("error", "Free students for a school's first months need the 2026-11-20 database update first.");
    return res.redirect(back);
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    let id = regionId;
    if (id) {
      const current = (await client.query("SELECT id, is_default FROM pricing_regions WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!current) throw Object.assign(new Error("This price list no longer exists."), { shown: true });
      if (current.is_default && (!wantsDefault || !active)) {
        throw Object.assign(new Error("One price list must stay the default for countries not listed anywhere. Make another one the default first."), { shown: true });
      }
      await client.query("UPDATE pricing_regions SET name = $2, is_active = $3, updated_at = NOW() WHERE id = $1", [id, name, active]);
    } else {
      const anyDefault = (await client.query("SELECT 1 FROM pricing_regions WHERE is_default = TRUE AND is_active = TRUE LIMIT 1")).rows.length > 0;
      id = (await client.query(
        "INSERT INTO pricing_regions (name, sort_order, is_default, is_active) VALUES ($1, 0, FALSE, TRUE) RETURNING id",
        [name]
      )).rows[0].id;
      if (!anyDefault) await client.query("UPDATE pricing_regions SET is_default = TRUE WHERE id = $1", [id]);
    }
    if (wantsDefault) {
      await client.query("UPDATE pricing_regions SET is_default = FALSE, updated_at = NOW() WHERE id <> $1 AND is_default = TRUE", [id]);
      await client.query("UPDATE pricing_regions SET is_default = TRUE, is_active = TRUE, updated_at = NOW() WHERE id = $1", [id]);
    }
    await client.query(
      `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [`dynamic_region_term_months_${id}`, String(months)]
    );
    // A country is priced by one list only: choosing it here moves it.
    if (codes.length) await client.query("DELETE FROM pricing_region_countries WHERE country_code = ANY($1::text[]) AND region_id <> $2", [codes, id]);
    await client.query("DELETE FROM pricing_region_countries WHERE region_id = $1 AND NOT (country_code = ANY($2::text[]))", [id, codes]);
    await client.query(
      `INSERT INTO pricing_region_countries (region_id, country_code, country_name)
       SELECT $1, c.code, c.name FROM unnest($2::text[], $3::text[]) AS c(code, name)
       ON CONFLICT (country_code) DO UPDATE SET region_id = EXCLUDED.region_id, country_name = EXCLUDED.country_name`,
      [id, codes, codes.map((c) => COUNTRY_NAME_LOOKUP[c])]
    );
    // Plan prices; each change is kept in the audit trail.
    for (const p of prices) {
      const previous = (await client.query(
        `SELECT base_price_usd, free_student_threshold, per_student_rate_usd${percentReady ? ", free_student_percent" : ", NULL AS free_student_percent"}${monthsReady ? ", free_student_months" : ", NULL AS free_student_months"}
           FROM plan_region_prices WHERE plan_id = $1 AND region_id = $2`,
        [p.planId, id]
      )).rows[0];
      const samePercent = (previous && previous.free_student_percent != null ? Number(previous.free_student_percent) : null) === p.freePercent;
      const sameMonths = (previous && previous.free_student_months != null ? Number(previous.free_student_months) : null) === p.freeMonths;
      const samePrices = previous && samePercent && Number(previous.base_price_usd) === p.base && Number(previous.free_student_threshold) === p.free && Number(previous.per_student_rate_usd) === p.rate;
      if (samePrices && sameMonths) continue;
      // How long the free students last, once the row exists.
      const saveMonths = () => (monthsReady && !sameMonths
        ? client.query("UPDATE plan_region_prices SET free_student_months = $3, updated_at = NOW() WHERE plan_id = $1 AND region_id = $2", [p.planId, id, p.freeMonths])
        : null);
      if (samePrices) { await saveMonths(); continue; }
      await client.query(
        percentReady
          ? `INSERT INTO plan_region_prices (plan_id, region_id, base_price_usd, free_student_threshold, per_student_rate_usd, free_student_percent, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, TRUE)
             ON CONFLICT (plan_id, region_id) DO UPDATE SET base_price_usd = EXCLUDED.base_price_usd,
               free_student_threshold = EXCLUDED.free_student_threshold, per_student_rate_usd = EXCLUDED.per_student_rate_usd,
               free_student_percent = EXCLUDED.free_student_percent, updated_at = NOW()`
          : `INSERT INTO plan_region_prices (plan_id, region_id, base_price_usd, free_student_threshold, per_student_rate_usd, is_active)
             VALUES ($1, $2, $3, $4, $5, TRUE)
             ON CONFLICT (plan_id, region_id) DO UPDATE SET base_price_usd = EXCLUDED.base_price_usd,
               free_student_threshold = EXCLUDED.free_student_threshold, per_student_rate_usd = EXCLUDED.per_student_rate_usd, updated_at = NOW()`,
        percentReady ? [p.planId, id, p.base, p.free, p.rate, p.freePercent] : [p.planId, id, p.base, p.free, p.rate]
      );
      await client.query(
        `INSERT INTO plan_region_prices_audit (plan_id, region_id, old_base_price_usd, new_base_price_usd, old_free_student_threshold,
           new_free_student_threshold, old_per_student_rate_usd, new_per_student_rate_usd, changed_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [p.planId, id, previous ? Number(previous.base_price_usd) : null, p.base, previous ? Number(previous.free_student_threshold) : null, p.free,
          previous ? Number(previous.per_student_rate_usd) : null, p.rate, req.session.userId || null]
      ).catch((error) => { if (error.code !== "42P01") throw error; });
      await saveMonths();
    }
    await client.query("COMMIT");
    req.flash("success", `${name} saved.`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") req.flash("error", "Another price list already has that name.");
    else {
      if (!error.shown) console.error("[Admin pricing] region:", error.message);
      req.flash("error", error.shown ? error.message : "Could not save the price list.");
    }
  } finally {
    client.release();
  }
  res.redirect(back);
}

async function regionDeletePost(req, res) {
  const regionId = toId(req.params.regionId);
  try {
    const region = (await db.query("SELECT name, is_default FROM pricing_regions WHERE id = $1", [regionId])).rows[0];
    if (!region) req.flash("error", "This price list no longer exists.");
    else if (region.is_default) req.flash("error", "The default price list can't be removed. Make another one the default first.");
    else {
      // Its countries and plan prices go with it; those schools then use the default list.
      await db.query("DELETE FROM pricing_regions WHERE id = $1", [regionId]);
      await db.query("DELETE FROM app_settings WHERE key = $1", [`dynamic_region_term_months_${regionId}`]);
      await orgPricing.forgetRegionPrices(db, regionId).catch(() => {});
      req.flash("success", `${region.name} removed. Its countries now use the default prices.`);
    }
  } catch (error) {
    console.error("[Admin pricing] region delete:", error.message);
    req.flash("error", "Could not remove the price list.");
  }
  res.redirect(`${PRICING}?tab=schools`);
}

// ---------- terms: billing cycles (their lengths stay: schools' payments are stored by cycle) and the free trial

const TRIAL_DAYS = [1, 7, 14, 30, 60, 90, 120];

// Billing cycles posted as cycles[cycle_<id>][...]: a bare number would be read as an array index.
function parseCycles(body) {
  const rows = body.cycles && typeof body.cycles === "object" && !Array.isArray(body.cycles) ? body.cycles : {};
  const ids = Object.keys(rows).filter((key) => /^cycle_\d+$/.test(key)).map((key) => toId(key.slice(6))).filter(Boolean);
  const plan = [];
  for (const id of ids) {
    const row = rows[`cycle_${id}`] || {};
    const label = String(row.label || "").trim().slice(0, 60);
    const discount = Number(String(row.discount == null ? "" : row.discount).trim() || "0");
    if (!label) throw Object.assign(new Error("Every cycle needs a name."), { shown: true });
    if (!Number.isFinite(discount) || discount < 0 || discount > 50) throw Object.assign(new Error("A cycle's discount must be between 0 and 50%."), { shown: true });
    plan.push([id, label, Math.round(discount), on(row.active)]);
  }
  if (plan.length && !plan.some((p) => p[3])) throw Object.assign(new Error("Keep at least one billing cycle on."), { shown: true });
  return plan;
}

function parseTrial(body) {
  const enabled = body.free_trial_enabled === "true" ? "true" : "false";
  let days = "7";
  if (body.free_trial_days === "5_minutes") days = "5_minutes";
  else if (TRIAL_DAYS.includes(Number.parseInt(body.free_trial_days, 10))) days = String(Number.parseInt(body.free_trial_days, 10));
  return { enabled, days };
}

// One Save for the tab: the cycles and the free trial are checked first, then written together.
async function termsPost(req, res) {
  try {
    const plan = parseCycles(req.body);
    const trial = parseTrial(req.body);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE dynamic_billing_cycles c SET label = v.label, discount_percentage = v.discount, is_active = v.active, updated_at = NOW()
           FROM unnest($1::int[], $2::text[], $3::int[], $4::bool[]) AS v(id, label, discount, active)
          WHERE c.id = v.id`,
        [plan.map((p) => p[0]), plan.map((p) => p[1]), plan.map((p) => p[2]), plan.map((p) => p[3])]
      );
      for (const [key, value] of [["free_trial_enabled", trial.enabled], ["free_trial_days", trial.days]]) {
        await client.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, value]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    req.flash("success", "Billing cycles and free trial saved.");
  } catch (error) {
    if (!error.shown) console.error("[Admin billing rules] terms:", error.message);
    req.flash("error", error.shown ? error.message : "Could not save the billing cycles and free trial.");
  }
  res.redirect(`${PRICING}?tab=terms`);
}

// ------------------------------------------------------------------ Organizations page

// Single schools (not in a hub), with what they pay.
async function loadSchools() {
  const ints = await hubBilling.integrationSql(db);
  const own = await db.query("SELECT custom_monthly_price FROM organizations LIMIT 0").then(() => true).catch(() => false);
  const rows = (await db.query(
    `SELECT o.organization_id, o.organization_name, o.nickname, o.on_hold, o.hold_by, o.scheduled_hold_date, o.max_users, o.created_at,
            o.first_name, o.last_name, o.email, o.organization_country, p.plan_name,
            ${own ? "o.custom_monthly_price, o.custom_discount_percent, o.custom_addon_prices" : "NULL::numeric AS custom_monthly_price, 0 AS custom_discount_percent, NULL::jsonb AS custom_addon_prices"},
            (SELECT COUNT(*)::int FROM users u WHERE u.organization_id = o.organization_id
               AND LOWER(COALESCE(u.account_type::text, '')) NOT IN ('admin', 'internal worker', 'mini admin')) AS user_count,
            pay.status AS payment_status, pay.next_payment_end_date, pay.billing_period_key,
            ${ints}
       FROM organizations o
       LEFT JOIN plans p ON p.id = o.plan_id
       LEFT JOIN LATERAL (
         SELECT status, next_payment_end_date, billing_period_key FROM payments
          WHERE organization_id = o.organization_id ORDER BY created_at DESC NULLS LAST LIMIT 1
       ) pay ON TRUE
      WHERE o.deleted = false AND (o.hub_id IS NULL OR COALESCE(o.is_hub_member, false) = false)
      ORDER BY LOWER(o.organization_name)`
  ).catch(async (error) => {
    if (error.code !== "42703" && error.code !== "42P01") throw error;
    // Older databases without payments.status or billing_period_key: the list without billing.
    return db.query(
      `SELECT o.organization_id, o.organization_name, o.nickname, o.on_hold, o.hold_by, o.scheduled_hold_date, o.max_users, o.created_at,
              o.first_name, o.last_name, o.email, o.organization_country, p.plan_name,
              NULL::numeric AS custom_monthly_price, 0 AS custom_discount_percent, NULL::jsonb AS custom_addon_prices, 0 AS user_count, ${ints}
         FROM organizations o LEFT JOIN plans p ON p.id = o.plan_id
        WHERE o.deleted = false AND (o.hub_id IS NULL OR COALESCE(o.is_hub_member, false) = false)
        ORDER BY LOWER(o.organization_name)`
    );
  })).rows;
  return rows.map((r) => ({
    ...r,
    addons: hubBilling.INTEGRATIONS.filter((i) => r[`int_${i.key}`]).map((i) => i.label),
    ownPricing: orgPricing.normalizeOverrides(r),
    subscription: subscriptionCancel.stateOf(r),
  }));
}

async function loadHubs() {
  await require("../utils/hubAccess").ensureHubAccessSchema(db);
  await hubBilling.ensureHubBillingSchema(db);
  return (await db.query(
    `SELECT h.*, (h.hub_password IS NOT NULL) AS has_password, p.plan_name,
            hb.status AS billing_status, hb.next_charge_at, hb.next_charge_amount, hb.currency AS billing_currency, hb.hold_starts_at,
            (SELECT COUNT(*)::int FROM hub_billing_charges c WHERE c.hub_id = h.hub_id AND c.status = 'pending') AS pending_charges,
            (SELECT COUNT(*)::int FROM hub_users hu WHERE hu.hub_id = h.hub_id) + 1 AS user_count,
            (SELECT COUNT(*)::int FROM organizations WHERE hub_id = h.hub_id AND deleted = false AND is_hub_member = true) AS org_count
       FROM managira_hubs h
       LEFT JOIN plans p ON h.plan_id = p.id
       LEFT JOIN hub_billing hb ON hb.hub_id = h.hub_id
      WHERE h.deleted = false
      ORDER BY h.created_at DESC`
  )).rows.map(({ hub_password, reset_password_token, ...hub }) => hub);
}

async function organizationsGet(req, res) {
  const isAdmin = req.session.accountType === "Admin";
  try {
    const [schools, hubs, migrations] = await Promise.all([loadSchools(), isAdmin ? loadHubs() : [],
      require("../utils/dataMigration").statusesFor(db).catch(() => ({}))]);
    res.render("admin/organizations", {
      // Each school's data migration sandbox, if one is open: { status, allowed, on }.
      migrationByOrg: migrations || {},
      title: "Organizations",
      tab: isAdmin && req.query.tab === "hubs" ? "hubs" : "schools",
      isAdmin,
      schools,
      hubs,
      billingStatus: hubBilling.STATUS,
      money: hubBilling.money,
      messages: req.flash(),
      showFooterTopSection: false,
    });
  } catch (error) {
    console.error("[Admin organizations]", error.message);
    req.flash("error", "Could not load the organizations.");
    res.redirect("/admin");
  }
}

async function schoolForPanel(organizationId) {
  return (await db.query(
    `SELECT o.*, p.plan_name FROM organizations o LEFT JOIN plans p ON p.id = o.plan_id
      WHERE o.organization_id = $1 AND o.deleted = false`,
    [organizationId]
  )).rows[0] || null;
}

// GET /admin/organizations/:id/documents/:n: one of the documents a school sent when it signed up,
// through a link that works for a few minutes (storage is private: utils/storedFiles.js).
async function schoolDocumentGet(req, res) {
  const n = Number(req.params.n);
  const { rows } = await db.query(
    "SELECT proof_of_existence_1, proof_of_existence_2 FROM organizations WHERE organization_id = $1 AND deleted = false",
    [toId(req.params.organizationId)]
  );
  const value = rows[0] ? (n === 1 ? rows[0].proof_of_existence_1 : n === 2 ? rows[0].proof_of_existence_2 : null) : null;
  return require("../utils/storedFiles").redirectToFile(res, value);
}

async function schoolDetailsGet(req, res) {
  if (!panelOnly(req, res, ORGS)) return;
  const org = await schoolForPanel(toId(req.params.organizationId));
  if (!org) return panelMissing(res, "This school no longer exists.");
  const license = await require("../utils/licenses").orgLicense(db, org.organization_id);
  // The school's time zone and where it comes from (saved by the school, its country's, or UTC for no country).
  let timeZone = null;
  try {
    const entry = await require("../utils/schoolTime").entryFor(org.organization_id, db);
    timeZone = { label: require("../utils/countryTimeZones").label(entry.zone), zone: entry.zone, source: entry.source };
  } catch (_e) { timeZone = null; }
  res.render("admin/forms/schoolDetails", { org, license, timeZone, isAdmin: req.session.accountType === "Admin" });
}

// What the school pays now and with its own prices: the side panel previews as you type.
async function schoolPricingGet(req, res) {
  if (!panelOnly(req, res, ORGS)) return;
  const org = await schoolForPanel(toId(req.params.organizationId));
  if (!org) return panelMissing(res, "This school no longer exists.");
  if (org.hub_id && org.is_hub_member) return panelMissing(res, "This school is billed through its hub. Set its prices on the hub's Billing page.");
  const [standard, bill, schoolPrices, cycle] = await Promise.all([
    orgPricing.standardPlanMonthly(db, org).catch(() => ({ monthly: 0, students: 0, region: null })),
    orgPricing.standardPlanMonthly(db, org).then((s) => orgPricing.schoolBill(db, org.organization_id, s.monthly)).catch(() => null),
    orgPricing.schoolStandardAddonPrices(db, org.organization_id),
    db.query(
      `SELECT c.label, c.months, c.discount_percentage FROM payments p JOIN dynamic_billing_cycles c ON c.cycle_key = p.billing_period_key
        WHERE p.organization_id = $1 ORDER BY p.created_at DESC NULLS LAST LIMIT 1`,
      [org.organization_id]
    ).then((r) => r.rows[0] || null).catch(() => null),
  ]);
  res.render("admin/forms/schoolPricing", {
    org,
    standard,
    bill,
    schoolPrices,
    cycle,
    integrations: hubBilling.INTEGRATIONS,
    unitOf: hubBilling.unitOf,
    unitLabel: hubBilling.unitLabel,
    maxDiscount: orgPricing.MAX_DISCOUNT,
    freeOwnReady: await columnReady("organizations", "custom_free_students"),
    freeMonthsChoices: FREE_MONTHS_CHOICES,
  });
}

async function schoolPricingPost(req, res) {
  const organizationId = toId(req.params.organizationId);
  try {
    const { errors, overrides } = orgPricing.parseOverrides(req.body);
    if (errors.length) {
      req.flash("error", errors.join(" "));
      return res.redirect(ORGS);
    }
    const saved = await orgPricing.saveOverrides(db, organizationId, overrides, req.session.userId || null);
    if (!saved) req.flash("error", "This school no longer exists.");
    else req.flash("success", `${saved.organization_name}: prices saved. They apply from its next bill.`);
  } catch (error) {
    if (error.code === "FREE_STUDENTS_COLUMN") req.flash("error", "A school's own free students need the 2026-11-20 database update first. Its other prices were saved.");
    else if (error.code === "42703") req.flash("error", "School prices need the 2026-11-13 database update first.");
    else {
      console.error("[Admin organizations] pricing:", error.message);
      req.flash("error", "Could not save the school's prices.");
    }
  }
  res.redirect(ORGS);
}

// Cancelling a single school's subscription is Managira's to do (utils/subscriptionCancel.js):
// the school asks support. It keeps access to the end of the period it paid for.
const actorOf = (req) => [req.session.firstName, req.session.lastName].filter(Boolean).join(" ") || "Managira";
const longDay = (value) => new Date(value).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

async function schoolCancelPost(req, res) {
  try {
    const result = await subscriptionCancel.cancel(db, toId(req.params.organizationId), { actor: actorOf(req) });
    if (result.error) req.flash("error", result.error);
    else req.flash("success", result.endsNow
      ? `${result.org.organization_name}: subscription cancelled. The school is on hold from today.`
      : `${result.org.organization_name}: subscription cancelled. It keeps access until ${longDay(result.endsOn)}.`);
  } catch (error) {
    console.error("[Admin organizations] cancel subscription:", error.message);
    req.flash("error", "Could not cancel the subscription. Try again.");
  }
  require("../utils/cacheManager").invalidate("admin", "organizations:list");
  res.redirect(String(req.body && req.body.back) === "holds" ? "/admin/scheduled-holds" : ORGS);
}

async function schoolUndoCancelPost(req, res) {
  try {
    const result = await subscriptionCancel.undo(db, toId(req.params.organizationId), { actor: actorOf(req) });
    if (result.error) req.flash("error", result.error);
    else req.flash("success", `${result.org.organization_name}: cancellation undone. The subscription continues.`);
  } catch (error) {
    console.error("[Admin organizations] undo cancellation:", error.message);
    req.flash("error", "Could not undo the cancellation. Try again.");
  }
  require("../utils/cacheManager").invalidate("admin", "organizations:list");
  res.redirect(String(req.body && req.body.back) === "holds" ? "/admin/scheduled-holds" : ORGS);
}

module.exports = {
  pricingGet,
  addonsPost,
  planFormGet,
  planPost,
  regionFormGet,
  regionPost,
  regionDeletePost,
  termsPost,
  organizationsGet,
  schoolDetailsGet,
  schoolDocumentGet,
  schoolPricingGet,
  schoolPricingPost,
  schoolCancelPost,
  schoolUndoCancelPost,
};
