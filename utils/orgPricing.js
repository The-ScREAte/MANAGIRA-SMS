"use strict";

// What a single school pays Managira. A school in a hub is billed through its hub
// (utils/hubBilling.js), never here.
//
//  - Its plan: the price for its country and student count (Pricing › Prices by country,
//    utils/dynamicPricing.js), or the monthly price Managira set for this school; then this
//    school's discount, if it has one.
//  - Its add-ons: those it uses, from the one list hubs are priced on too (hubBilling.INTEGRATIONS),
//    at the standard school price or this school's own. Each is per school, or per seat: Mira per
//    staff seat (once its free trial is over), the student portal per student with access, the
//    parent portal per parent with access.
//
// The bill (jobs/recurringStripeBilling.js) then applies the billing cycle's discount to the
// plan and adds the add-ons and the API allowance for each month of the cycle. The school's
// Billing page shows the same numbers.

const { INTEGRATIONS, INTEGRATION_BY_KEY, SEAT_KEYS, SEATS_SQL, perSeat, unitOf, seatCount, integrationSql, loadAddonPrices, saveAddonPrices } = require("./hubBilling");

// Before school prices lived with the hub ones (hubBilling.loadAddonPrices): { key: price }.
const LEGACY_SETTINGS_KEY = "addon_school_prices";
const MAX_DISCOUNT = 90;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// "" -> null (not set); a bad or negative number -> NaN.
function parsePrice(value) {
  const text = String(value == null ? "" : value).replace(/[$,\s]/g, "");
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= 100000 ? round2(n) : NaN;
}

// ---------------------------------------------------------------- standard add-on prices

// The standard monthly price of each add-on for a single school: { key: { price, unit } }, unit
// "school" or "seat". Free ones are left out.
async function standardAddonPrices(db) {
  let saved = ((await loadAddonPrices(db)) || {}).schools;
  if (!saved) {
    try {
      const row = (await db.query("SELECT value FROM app_settings WHERE key = $1", [LEGACY_SETTINGS_KEY])).rows[0];
      saved = row ? JSON.parse(row.value) : {};
    } catch (_error) {
      saved = {};
    }
  }
  const out = {};
  INTEGRATIONS.forEach(({ key }) => {
    const entry = saved[key];
    const price = round2(entry && typeof entry === "object" ? entry.price : entry);
    if (price > 0) out[key] = { price, unit: unitOf(key, entry && entry.unit) };
  });
  return out;
}

// input: { key: { price: "5.00" | "", unit } }. Empty or 0 makes it free.
function parseStandardAddonPrices(input = {}) {
  const prices = {};
  const errors = [];
  INTEGRATIONS.forEach(({ key, label }) => {
    const entry = input[key] && typeof input[key] === "object" ? input[key] : { price: input[key] };
    const price = parsePrice(entry.price);
    if (Number.isNaN(price)) errors.push(`${label} (United States): enter a price like 5.00, or leave it empty to make it free.`);
    else if (price > 0) prices[key] = { price, unit: unitOf(key, entry.unit) };
  });
  return { errors, prices };
}

async function saveStandardAddonPrices(db, input = {}) {
  const { errors, prices } = parseStandardAddonPrices(input);
  if (errors.length) return { errors };
  await saveAddonPrices(db, "schools", prices);
  return { errors: [], prices };
}

// ---------------------------------------------------------------- prices by country

// A product can cost something different in a country's price list (Billing rules › Products ›
// open a product › By country). Saved in one app setting, next to `addon_prices`:
//   addon_prices_by_region = { "<price list id>": { "<product key>": { price } } }
// The standard price IS the United States price (see mainPrices): a price list with no entry for a
// product uses it; an entry of 0 is free there.
// The unit (per school or per seat) is always the standard price's. Prices are US dollars a month,
// the same unit as the price lists' plan prices. Hubs are never priced by country.
// "api_allowance" is not a product a school switches on: its standard price (and a country's) is
// only what a grant starts from in Admin › API requests, never added to a bill by itself.
const REGION_PRICES_KEY = "addon_prices_by_region";
const API_PRICE_KEY = "api_allowance_price";
const API_ALLOWANCE = "api_allowance";
const productKeys = () => [...INTEGRATIONS.map((i) => i.key), API_ALLOWANCE];

function cleanRegionPrices(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch (_error) { return {}; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const keys = new Set(productKeys());
  const out = {};
  Object.keys(value).forEach((regionId) => {
    if (!/^\d+$/.test(regionId) || !value[regionId] || typeof value[regionId] !== "object") return;
    const entries = {};
    Object.keys(value[regionId]).forEach((key) => {
      if (!keys.has(key)) return;
      const entry = value[regionId][key];
      const n = Number(entry && typeof entry === "object" ? entry.price : entry);
      if (Number.isFinite(n) && n >= 0 && n <= 100000) entries[key] = { price: round2(n) };
    });
    if (Object.keys(entries).length) out[regionId] = entries;
  });
  return out;
}

async function loadRegionAddonPrices(db) {
  try {
    const row = (await db.query("SELECT value FROM app_settings WHERE key = $1", [REGION_PRICES_KEY])).rows[0];
    return row ? cleanRegionPrices(row.value) : {};
  } catch (_error) {
    return {};
  }
}

// The price list a school's country belongs to (its country's, else the default list), or null.
async function regionOfSchool(db, organizationId) {
  const org = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [organizationId])).rows[0];
  if (!org) return null;
  return require("./dynamicPricing").getRegionForCountry(db, org.organization_country || null);
}

// What a school's price list charges differently: { key: { price } }, empty when nothing is
// saved (the only case today), so a bill is then exactly the standard one.
async function regionAddonOverrides(db, organizationId) {
  try {
    const all = await loadRegionAddonPrices(db);
    if (!Object.keys(all).length) return {};
    const region = await regionOfSchool(db, organizationId);
    return (region && all[String(region.id)]) || {};
  } catch (_error) {
    return {};
  }
}

// The standard prices with a price list's own prices on top: { key: { price, unit } }.
function withRegionPrices(standard, overrides) {
  const keys = Object.keys(overrides || {}).filter((key) => key !== API_ALLOWANCE && INTEGRATION_BY_KEY[key]);
  if (!keys.length) return standard;
  const out = { ...standard };
  keys.forEach((key) => {
    out[key] = { price: round2(overrides[key].price), unit: unitOf(key, standard[key] && standard[key].unit), regional: true };
  });
  return out;
}

// What a school is charged for each product before its own prices: the standard price, or its
// country's price list's.
async function schoolStandardAddonPrices(db, organizationId) {
  const [standard, overrides] = await Promise.all([standardAddonPrices(db), regionAddonOverrides(db, organizationId)]);
  return withRegionPrices(standard, overrides);
}

// The standard price a bigger API allowance starts from when a request is granted (a school's
// price list's own, else the standard one); 0 when none is set. Each grant can differ.
async function apiAllowanceStandardPrice(db) {
  try {
    const row = (await db.query("SELECT value FROM app_settings WHERE key = $1", [API_PRICE_KEY])).rows[0];
    const n = Number(row && row.value);
    return Number.isFinite(n) && n > 0 && n <= 100000 ? round2(n) : 0;
  } catch (_error) {
    return 0;
  }
}
// { price, source: "country" | "standard" | "none", region } a grant starts from for this school.
async function apiAllowanceStartingPrice(db, organizationId) {
  const [standard, overrides] = await Promise.all([apiAllowanceStandardPrice(db), regionAddonOverrides(db, organizationId)]);
  if (overrides[API_ALLOWANCE]) {
    const region = await regionOfSchool(db, organizationId).catch(() => null);
    return { price: round2(overrides[API_ALLOWANCE].price), source: "country", region: region ? region.name : null };
  }
  return { price: standard, source: standard > 0 ? "standard" : "none", region: null };
}

// The United States is the main price. The standard price IS the United States price: the default
// price list (the United States) is where a country with no list of its own lands, so every
// country without its own price pays it, and every other country list is only an override on
// top of it. This gives what the main price is now, for the Products table:
//   { products: { key: { price, unit } }, api: price }
// A price the default list used to carry for itself (saved before this was one price) still
// applies to bills (regionAddonOverrides), so it is what the main price shows; saving the page
// folds it into the standard price and drops it, which changes no bill.
function mainPrices({ standard, byRegion, defaultRegionId, apiStandard }) {
  const mine = (defaultRegionId != null && (byRegion || {})[String(defaultRegionId)]) || {};
  const products = {};
  INTEGRATIONS.forEach(({ key }) => {
    const entry = mine[key];
    const price = entry ? round2(entry.price) : standard[key] ? standard[key].price : 0;
    if (price > 0) products[key] = { price, unit: unitOf(key, standard[key] && standard[key].unit) };
  });
  const api = mine[API_ALLOWANCE] ? round2(mine[API_ALLOWANCE].price) : round2(apiStandard);
  return { products, api: api > 0 ? api : 0 };
}

// Folding a legacy default-list price into the main price must change nobody's bill. Before, a
// country with a list of its own but no price for a product paid the STANDARD price while the
// default list could carry a different one for itself. Once that price becomes the main (standard)
// price, such a country would silently follow it, so each of those lists keeps what it paid by an
// explicit entry (the old standard price). Returns the new byRegion; nothing to do (the usual case)
// returns it unchanged.
function pinLegacyDefault({ oldByRegion, defaultRegionId, standard, apiStandard, byRegion, otherRegionIds }) {
  const legacy = (defaultRegionId != null && (oldByRegion || {})[String(defaultRegionId)]) || null;
  if (!legacy) return byRegion;
  const out = {};
  Object.keys(byRegion || {}).forEach((id) => { out[id] = { ...byRegion[id] }; });
  Object.keys(legacy).forEach((key) => {
    const was = key === API_ALLOWANCE ? round2(apiStandard) : (standard[key] ? standard[key].price : 0);
    if (round2(legacy[key].price) === round2(was)) return;
    (otherRegionIds || []).forEach((id) => {
      out[String(id)] = out[String(id)] || {};
      if (!out[String(id)][key]) out[String(id)][key] = { price: was };
    });
  });
  Object.keys(out).forEach((id) => { if (!Object.keys(out[id]).length) delete out[id]; });
  return out;
}

// Checks what Billing rules › Products posts for the prices by country and the API allowance:
// byCountry = { region_<id>: { <key>: "5.00" | "" } }, api = "20.00" | "". Nothing is read from
// the request unchecked: only price lists in `regions` and known products are kept. The default
// list (the United States) has no row of its own: its price is the main price.
function parseRegionAndApiPrices({ byCountry, api }, regions) {
  const errors = [];
  const labelOf = Object.fromEntries(INTEGRATIONS.map((i) => [i.key, i.label]));
  labelOf[API_ALLOWANCE] = "Bigger API allowance";
  const value = {};
  const body = byCountry && typeof byCountry === "object" && !Array.isArray(byCountry) ? byCountry : {};
  (regions || []).forEach(({ id, name, is_default: isDefault }) => {
    if (isDefault) return;
    const row = body[`region_${id}`];
    if (!row || typeof row !== "object") return;
    const entries = {};
    productKeys().forEach((key) => {
      const price = parsePrice(row[key]);
      if (price == null) return;
      if (Number.isNaN(price)) errors.push(`${name} › ${labelOf[key]}: enter a price like 5.00, or leave it empty to use the United States price.`);
      else entries[key] = { price };
    });
    if (Object.keys(entries).length) value[String(id)] = entries;
  });
  const apiPrice = parsePrice(api);
  if (Number.isNaN(apiPrice)) errors.push("Bigger API allowance (United States): enter a price like 20.00, or leave it empty.");
  return { errors, byRegion: value, apiPrice: apiPrice == null ? 0 : apiPrice };
}

// One save: the standard prices, the prices by country and the API allowance price are written
// together or not at all. `client` is a connection already inside a transaction.
async function saveProductPrices(client, { standard, byRegion, apiPrice }) {
  await saveAddonPrices(client, "schools", standard);
  const upsert = (key, value) => client.query(
    "INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [key, value]
  );
  await upsert(REGION_PRICES_KEY, JSON.stringify(byRegion || {}));
  await upsert(API_PRICE_KEY, String(round2(apiPrice || 0)));
}

// A price list that was removed takes its product prices with it.
async function forgetRegionPrices(db, regionId) {
  const all = await loadRegionAddonPrices(db);
  if (!all[String(regionId)]) return;
  delete all[String(regionId)];
  await db.query(
    "INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [REGION_PRICES_KEY, JSON.stringify(all)]
  );
}

// ---------------------------------------------------------------- a school's own prices

const NO_OVERRIDES = Object.freeze({ monthlyPrice: null, discountPercent: 0, addonPrices: {}, freeStudents: null, notes: "", updatedAt: null });

// A school's own free students, in place of its price list's: { count, percent, months }
// (percent null for a number; months null for always). Null: as the price list.
function normalizeFreeStudents(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch (_error) { return null; }
  }
  if (!value || typeof value !== "object") return null;
  const percent = value.percent != null && value.percent !== "" ? Number(value.percent) : null;
  const count = value.count != null && value.count !== "" ? Number(value.count) : 0;
  const months = value.months != null && value.months !== "" ? Number(value.months) : null;
  if (percent != null && !(percent >= 0 && percent <= 100)) return null;
  if (percent == null && !(Number.isInteger(count) && count >= 0)) return null;
  return { count: percent != null ? 0 : count, percent: percent != null ? round2(percent) : null, months: Number.isInteger(months) && months > 0 ? months : null };
}

// A price list row with the school's own free students in place of the list's.
function withSchoolFree(priceRow, freeStudents) {
  if (!priceRow || !freeStudents) return priceRow;
  return {
    ...priceRow,
    free_student_threshold: freeStudents.count,
    free_student_percent: freeStudents.percent,
    free_student_months: freeStudents.months,
  };
}

function normalizeOverrides(row) {
  if (!row) return { ...NO_OVERRIDES, addonPrices: {} };
  const monthly = row.custom_monthly_price == null ? null : round2(row.custom_monthly_price);
  const addonPrices = {};
  const saved = row.custom_addon_prices && typeof row.custom_addon_prices === "object" ? row.custom_addon_prices : {};
  INTEGRATIONS.forEach(({ key }) => {
    if (saved[key] == null || saved[key] === "") return;
    const price = round2(saved[key]);
    if (price >= 0) addonPrices[key] = price;
  });
  return {
    monthlyPrice: monthly != null && monthly > 0 ? monthly : null,
    discountPercent: Math.min(MAX_DISCOUNT, Math.max(0, round2(row.custom_discount_percent))),
    addonPrices,
    freeStudents: normalizeFreeStudents(row.custom_free_students),
    notes: String(row.pricing_notes || ""),
    updatedAt: row.pricing_updated_at || null,
  };
}

// The school's own prices; none until the 2026-11-13 migration has run on this database.
async function schoolOverrides(db, organizationId) {
  try {
    const row = (await db.query(
      `SELECT o.custom_monthly_price, o.custom_discount_percent, o.custom_addon_prices, o.pricing_notes, o.pricing_updated_at,
              (to_jsonb(o) -> 'custom_free_students') AS custom_free_students
         FROM organizations o WHERE o.organization_id = $1`,
      [organizationId]
    )).rows[0];
    return normalizeOverrides(row);
  } catch (error) {
    if (error.code === "42703") return normalizeOverrides(null);
    throw error;
  }
}

// body: { monthlyPrice, discountPercent, notes, addons: { key: { mode: "standard"|"own"|"free", price } } }
function parseOverrides(body = {}) {
  const errors = [];
  const monthly = parsePrice(body.monthlyPrice);
  if (Number.isNaN(monthly)) errors.push("Enter the school's monthly price, or leave it empty for the standard price.");
  const discountText = String(body.discountPercent == null ? "" : body.discountPercent).replace(/[%\s]/g, "");
  const discount = discountText ? Number(discountText) : 0;
  if (!Number.isFinite(discount) || discount < 0 || discount > MAX_DISCOUNT) errors.push(`The discount must be between 0 and ${MAX_DISCOUNT}%.`);
  const addonPrices = {};
  const addons = body.addons && typeof body.addons === "object" ? body.addons : {};
  INTEGRATIONS.forEach(({ key, label }) => {
    const pick = addons[key] || {};
    if (pick.mode === "free") addonPrices[key] = 0;
    else if (pick.mode === "own") {
      const price = parsePrice(pick.price);
      if (price == null || Number.isNaN(price)) errors.push(`${label}: enter this school's price, or choose Standard.`);
      else addonPrices[key] = price;
    }
  });
  // Free students: as the price list, or this school's own number or share, for a time or always.
  const free = body.freeStudents && typeof body.freeStudents === "object" ? body.freeStudents : null;
  let freeStudents = null;
  if (free && free.mode === "own") {
    const asPercent = free.unit === "percent";
    const value = Number(String(free.value == null ? "" : free.value).replace(/[%\s,]/g, "") || "0");
    const monthsText = String(free.months == null ? "" : free.months).trim();
    const months = monthsText ? Number(monthsText) : null;
    if (asPercent && !(Number.isFinite(value) && value >= 0 && value <= 100)) errors.push("This school's free students as a share must be between 0 and 100%.");
    else if (!asPercent && !(Number.isInteger(value) && value >= 0 && value <= 1000000)) errors.push("This school's free students must be a whole number.");
    else if (months != null && !(Number.isInteger(months) && months >= 1 && months <= 36)) errors.push("This school's free students can be for its first 1 to 36 months, or always.");
    else freeStudents = { count: asPercent ? 0 : value, percent: asPercent ? round2(value) : null, months };
  }
  return {
    errors,
    overrides: {
      monthlyPrice: monthly != null && monthly > 0 ? monthly : null,
      discountPercent: errors.length ? 0 : round2(discount),
      addonPrices,
      freeStudents,
      // Only a form that showed the free students choice changes it.
      freeStudentsShown: Boolean(free && free.mode),
      notes: String(body.notes || "").trim().slice(0, 1000),
    },
  };
}

async function saveOverrides(db, organizationId, overrides, updatedBy = null) {
  const own = Object.keys(overrides.addonPrices || {}).length;
  const result = await db.query(
    `UPDATE organizations
        SET custom_monthly_price = $2, custom_discount_percent = $3, custom_addon_prices = $4::jsonb,
            pricing_notes = $5, pricing_updated_at = NOW(), pricing_updated_by = $6
      WHERE organization_id = $1 AND deleted = false
      RETURNING organization_name`,
    [
      organizationId,
      overrides.monthlyPrice,
      overrides.discountPercent || 0,
      own ? JSON.stringify(overrides.addonPrices) : null,
      overrides.notes || null,
      updatedBy,
    ]
  );
  // The school's own free students need the 2026-11-20 database update; until then only an
  // attempt to set them is refused, and everything else saves as before.
  if (result.rows[0] && overrides.freeStudentsShown) {
    try {
      await db.query("UPDATE organizations SET custom_free_students = $2::jsonb WHERE organization_id = $1", [
        organizationId,
        overrides.freeStudents ? JSON.stringify(overrides.freeStudents) : null,
      ]);
    } catch (error) {
      if (error.code !== "42703") throw error;
      if (overrides.freeStudents) throw Object.assign(new Error("needs update"), { code: "FREE_STUDENTS_COLUMN" });
    }
  }
  return result.rows[0] || null;
}

// ---------------------------------------------------------------- what the school uses

// The add-ons a school uses, its seats (staff with Mira, students and parents with access) and
// when Mira's free trial ends.
async function schoolUsage(db, organizationId) {
  const ints = await integrationSql(db);
  const row = (await db.query(
    `SELECT ${ints}, ${SEATS_SQL("o")}, o.mira_trial_ends_at
       FROM organizations o WHERE o.organization_id = $1`,
    [organizationId]
  )).rows[0] || {};
  return {
    on: INTEGRATIONS.filter((i) => row[`int_${i.key}`]).map((i) => i.key),
    seats: Object.fromEntries(SEAT_KEYS.map((k) => [k, Number(row[`seats_${k}`]) || 0])),
    miraTrialEndsAt: row.mira_trial_ends_at || null,
  };
}

// The day a school started paying: the end of its free trial, or the day it signed up and paid.
// Null when it hasn't started (a new school, or one still on its trial).
async function paidSince(db, organizationId) {
  try {
    const row = (await db.query(
      `SELECT CASE WHEN p.is_trial AND p.trial_ends_at IS NOT NULL THEN p.trial_ends_at ELSE p.created_at END AS since
         FROM payments p WHERE p.organization_id = $1 ORDER BY p.created_at ASC LIMIT 1`,
      [organizationId]
    )).rows[0];
    return row && row.since ? new Date(row.since) : null;
  } catch (_error) {
    return null;
  }
}

// Which month of its paid time a school is in on `at` (0 = its first, and before it pays).
async function paidMonthIndex(db, organizationId, at = new Date()) {
  const since = await paidSince(db, organizationId);
  return require("./dynamicPricing").monthsSince(since, at);
}

// The plan's standard monthly price for this school: its country's price for its plan and
// billable students, or, for a plan without country prices, the sum of its features.
// `periodStart` and `periodMonths` price a bill: free students given for a school's first
// months count only for the months of the bill inside that time (the result is the bill's
// average month). Without them, it's this month's price.
async function standardPlanMonthly(db, org, { periodStart = null, periodMonths = 1 } = {}) {
  const { getRegionForCountry, getBestPlanRegionPrice, computeDynamicMonthlyPrice, averageMonthlyOverPeriod } = require("./dynamicPricing");
  const setting = async (key) => {
    try {
      const value = parseInt((await db.query("SELECT value FROM app_settings WHERE key = $1 LIMIT 1", [key])).rows[0]?.value, 10);
      return Number.isInteger(value) && value > 0 ? value : null;
    } catch (_error) {
      return null;
    }
  };
  const students = await require("./studentArchive").countBillableStudents(db, org.organization_id);
  const region = await getRegionForCountry(db, org.organization_country || null);
  const match = await getBestPlanRegionPrice(db, Number(org.plan_id), Number(region?.id || 0) || null);
  if (match?.priceRow) {
    const own = (await schoolOverrides(db, org.organization_id).catch(() => null))?.freeStudents || null;
    const listRow = match.priceRow;
    match.priceRow = withSchoolFree(listRow, own);
    const divider = (await setting("dynamic_term_divider")) || 1;
    const regionId = Number(match.region?.id || region?.id || 0);
    const months = (Number.isInteger(regionId) && regionId > 0 && (await setting(`dynamic_region_term_months_${regionId}`))) || divider;
    const since = await paidSince(db, org.organization_id);
    const monthIndex = require("./dynamicPricing").monthsSince(since, periodStart || new Date());
    const monthly = computeDynamicMonthlyPrice(match.priceRow, students, { termDivider: months, monthIndex });
    const average = averageMonthlyOverPeriod(match.priceRow, students, { termDivider: months, monthIndex, periodMonths });
    // When a school's free students end: its first paid day plus the free months.
    let freeUntil = null;
    if (monthly.freeMonths != null && !monthly.freeEnded) {
      const start = since || new Date();
      freeUntil = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + monthly.freeMonths, start.getUTCDate()));
    }
    return {
      monthly: round2(average),
      students,
      region: match.region?.name || region?.name || null,
      free: { students: monthly.planThreshold, percent: monthly.freePercent, months: monthly.freeMonths, ended: monthly.freeEnded, until: freeUntil, own: Boolean(own) },
      // The price list's own figures, for previews of a school's own free students.
      priceList: {
        base: Number(listRow.base_price_usd) || 0,
        rate: Number(listRow.per_student_rate_usd) || 0,
        monthsPerTerm: months,
        freeStudents: Number(listRow.free_student_threshold) || 0,
        freePercent: require("./dynamicPricing").freeStudentPercent(listRow),
        freeMonths: require("./dynamicPricing").freeStudentMonths(listRow),
      },
      monthIndex,
    };
  }
  const plan = (await db.query(
    `SELECT p.total_cost, COALESCE(SUM(f.price_usd), 0) AS feature_sum
       FROM plans p
       LEFT JOIN plan_features pf ON pf.plan_id = p.id
       LEFT JOIN features f ON f.id = pf.feature_id
      WHERE p.id = $1 GROUP BY p.id, p.total_cost`,
    [Number(org.plan_id) || 0]
  )).rows[0];
  const featureSum = Number(plan?.feature_sum || 0);
  return { monthly: round2(featureSum > 0 ? featureSum : Number(plan?.total_cost || 0)), students, region: null };
}

// ---------------------------------------------------------------- the bill

// The add-on keys the school's plan (or its hub's) includes. If the plan can't be read, none:
// the bill then shows the add-on at its price, never a wrong "included".
async function planAddons(db, organizationId) {
  try {
    const { resolvePlanForOrganization } = require("./accessCache");
    const plan = await resolvePlanForOrganization(db, organizationId);
    if (!plan || !plan.planId) return new Set();
    const { rows } = await db.query(
      "SELECT f.feature_name FROM features f JOIN plan_features pf ON pf.feature_id = f.id WHERE pf.plan_id = $1",
      [plan.planId]
    );
    return require("./planCatalog").includedAddons(rows);
  } catch (_error) {
    return new Set();
  }
}

function planMonthly(standardMonthly, overrides) {
  const standard = round2(standardMonthly);
  const base = overrides.monthlyPrice != null ? overrides.monthlyPrice : standard;
  return {
    standard,
    custom: overrides.monthlyPrice,
    discountPercent: overrides.discountPercent,
    monthly: round2(base * (1 - overrides.discountPercent / 100)),
  };
}

// What the school pays each month, before the billing cycle's discount on the plan.
// Pass `overrides`, `usage` or `prices` to preview unsaved values.
async function schoolBill(db, organizationId, standardMonthly, { overrides, usage, prices } = {}) {
  const own = overrides || (await schoolOverrides(db, organizationId));
  // A price list's own product prices (Billing rules › Products › By country) sit between the
  // standard price and the school's own. Explicit `prices` (a preview or a test) are used as given.
  const [use, standard] = await Promise.all([
    usage || schoolUsage(db, organizationId),
    prices || schoolStandardAddonPrices(db, organizationId),
  ]);
  // Add-ons the school's plan includes (the portals in every plan, Mira from Pro, transportation
  // in Premium) are part of the plan's price: no charge for them.
  const inPlan = await planAddons(db, organizationId);
  const addons = [];
  INTEGRATIONS.forEach(({ key, label }) => {
    if (!use.on.includes(key)) return;
    if (inPlan.has(key)) {
      addons.push({ key, label, unit: unitOf(key), unitPrice: 0, quantity: 0, amount: 0, own: false, free: true, included: true, note: "included in your plan" });
      return;
    }
    const isOwn = Object.prototype.hasOwnProperty.call(own.addonPrices, key);
    const std = standard[key] || { price: 0, unit: unitOf(key) };
    const unit = unitOf(key, std.unit);
    const unitPrice = isOwn ? own.addonPrices[key] : std.price;
    const bySeat = perSeat(key, unit);
    let quantity = bySeat ? use.seats[INTEGRATION_BY_KEY[key].seat] || 0 : 1;
    let note = bySeat ? seatCount(key, quantity) : "";
    const trialEnds = key === "mira" && use.miraTrialEndsAt ? new Date(use.miraTrialEndsAt) : null;
    if (trialEnds && trialEnds > new Date()) {
      quantity = 0;
      note = `free trial until ${trialEnds.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
    }
    addons.push({ key, label, unit, unitPrice, quantity, amount: round2(unitPrice * quantity), own: isOwn, free: !(unitPrice > 0), note, ...(!isOwn && std.regional ? { regional: true } : {}) });
  });
  const plan = planMonthly(standardMonthly, own);
  const addonsMonthly = round2(addons.reduce((sum, line) => sum + line.amount, 0));
  return { plan, addons, addonsMonthly, monthly: round2(plan.monthly + addonsMonthly), overrides: own };
}

module.exports = {
  normalizeFreeStudents,
  withSchoolFree,
  paidSince,
  paidMonthIndex,
  MAX_DISCOUNT,
  parsePrice,
  standardAddonPrices,
  saveStandardAddonPrices,
  parseStandardAddonPrices,
  API_ALLOWANCE,
  productKeys,
  loadRegionAddonPrices,
  regionAddonOverrides,
  withRegionPrices,
  schoolStandardAddonPrices,
  apiAllowanceStandardPrice,
  apiAllowanceStartingPrice,
  parseRegionAndApiPrices,
  mainPrices,
  pinLegacyDefault,
  saveProductPrices,
  forgetRegionPrices,
  schoolOverrides,
  normalizeOverrides,
  parseOverrides,
  saveOverrides,
  schoolUsage,
  standardPlanMonthly,
  planMonthly,
  schoolBill,
};
