// Admin › Billing rules: the page that was Pricing. Product prices by country (and the API allowance's
// standard price), the old addresses that redirect, every admin menu link pointing at a live page, and
// every kept admin route keeping its guard. The last group needs the local database (:55432) and
// puts back everything it changes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const orgPricing = require("../utils/orgPricing");
const hubBilling = require("../utils/hubBilling");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const local = /127\.0\.0\.1|localhost/.test(process.env.DB_CONNECTION_STRING || "") && /:55432/.test(process.env.DB_CONNECTION_STRING || "");
// The real-school tests share one connection pool, closed once after the last of them.
test.after(async () => { if (local) await require("../config/db").end().catch(() => {}); });

// A database that answers only the settings and tables a bill reads.
function stubDb({ settings = {}, country = "GH", regions = [{ id: 1, name: "Ghana" }, { id: 12, name: "United States", is_default: true }], codes = { GH: 1 } } = {}) {
  return {
    query: async (sql, params = []) => {
      if (/FROM app_settings WHERE key/.test(sql)) return { rows: settings[params[0]] != null ? [{ value: settings[params[0]] }] : [] };
      if (/SELECT organization_country FROM organizations/.test(sql)) return { rows: [{ organization_country: country }] };
      if (/FROM pricing_regions pr\s+JOIN pricing_region_countries/.test(sql)) {
        const id = codes[String(params[0]).toUpperCase()];
        return { rows: id ? [regions.find((r) => r.id === id)] : [] };
      }
      if (/FROM pricing_regions WHERE is_default/.test(sql)) return { rows: [regions.find((r) => r.is_default)] };
      return { rows: [] };
    },
  };
}
const NONE = orgPricing.normalizeOverrides(null);
const usage = (on) => ({ on, seats: { staff: 10, student: 100, parent: 60, enrolled: 100, rider: 20 }, miraTrialEndsAt: null });

test("with nothing saved for any country a school's bill is the standard bill, byte for byte", async () => {
  const settings = { addon_prices: JSON.stringify({ schools: { whatsapp: { price: 10, unit: "school" } } }) };
  const bill = await orgPricing.schoolBill(stubDb({ settings }), 1, 100, { overrides: NONE, usage: usage(["whatsapp"]) });
  assert.equal(bill.addonsMonthly, 10);
  assert.ok(!bill.addons[0].regional, "nothing marks it as a country price");
  // The same with an explicit empty setting, and with a setting that holds only junk.
  for (const junk of ["{}", "[]", "not json", JSON.stringify({ x: { y: 1 } }), JSON.stringify({ 1: { nope: { price: 3 } } })]) {
    const again = await orgPricing.schoolBill(stubDb({ settings: { ...settings, addon_prices_by_region: junk } }), 1, 100, { overrides: NONE, usage: usage(["whatsapp"]) });
    assert.deepEqual(again, bill, `junk setting ${junk} changes nothing`);
  }
});

test("a country's price replaces the standard price only for schools in that country's list", async () => {
  const settings = {
    addon_prices: JSON.stringify({ schools: { whatsapp: { price: 10, unit: "school" }, sms: { price: 2, unit: "school" } } }),
    addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 4 } } }),
  };
  const ghana = await orgPricing.schoolBill(stubDb({ settings, country: "GH" }), 1, 100, { overrides: NONE, usage: usage(["whatsapp", "sms"]) });
  assert.equal(ghana.addons.find((l) => l.key === "whatsapp").amount, 4);
  assert.equal(ghana.addons.find((l) => l.key === "whatsapp").regional, true);
  assert.equal(ghana.addons.find((l) => l.key === "sms").amount, 2, "a product with no country price stays standard");
  // A country in no list uses the default list, which has no price of its own for it here.
  const nigeria = await orgPricing.schoolBill(stubDb({ settings, country: "NG" }), 1, 100, { overrides: NONE, usage: usage(["whatsapp", "sms"]) });
  assert.equal(nigeria.addons.find((l) => l.key === "whatsapp").amount, 10);
  // The default list can have prices that every unlisted country then uses.
  const withDefault = { ...settings, addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 4 } }, 12: { whatsapp: { price: 7 } } }) };
  assert.equal((await orgPricing.schoolBill(stubDb({ settings: withDefault, country: "NG" }), 1, 100, { overrides: NONE, usage: usage(["whatsapp"]) })).addonsMonthly, 7);
  // 0 makes it free there; the school's own price beats the country's; a plan that includes it stays free.
  const free = { ...settings, addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 0 } } }) };
  assert.equal((await orgPricing.schoolBill(stubDb({ settings: free }), 1, 100, { overrides: NONE, usage: usage(["whatsapp"]) })).addonsMonthly, 0);
  const own = orgPricing.normalizeOverrides({ custom_addon_prices: { whatsapp: 6 } });
  assert.equal((await orgPricing.schoolBill(stubDb({ settings }), 1, 100, { overrides: own, usage: usage(["whatsapp"]) })).addonsMonthly, 6);
  // Explicit prices (a preview or a test) are used exactly as given.
  assert.equal((await orgPricing.schoolBill(stubDb({ settings }), 1, 100, { overrides: NONE, usage: usage(["whatsapp"]), prices: { whatsapp: { price: 9, unit: "school" } } })).addonsMonthly, 9);
});

test("a country's price keeps the standard price's unit, per school or per seat", async () => {
  const settings = {
    addon_prices: JSON.stringify({ schools: { mira: { price: 5, unit: "seat" } } }),
    addon_prices_by_region: JSON.stringify({ 1: { mira: { price: 3 } } }),
  };
  const bill = await orgPricing.schoolBill(stubDb({ settings }), 1, 100, { overrides: NONE, usage: usage(["mira"]) });
  assert.equal(bill.addons[0].unit, "seat");
  assert.equal(bill.addons[0].amount, 3 * 10, "10 staff seats at the country's price");
});

test("hubs are never priced by country", () => {
  const source = read("utils", "hubBilling.js");
  assert.ok(!/addon_prices_by_region|regionAddonOverrides|withRegionPrices/.test(source));
});

test("prices by country and the API allowance price are checked before anything is saved", () => {
  const regions = [{ id: 1, name: "Ghana" }, { id: 12, name: "United States" }];
  const ok = orgPricing.parseRegionAndApiPrices({ byCountry: { region_1: { whatsapp: "$3.456", sms: "", api_allowance: "20" }, region_99: { mira: "5" } }, api: "25" }, regions);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.byRegion, { 1: { whatsapp: { price: 3.46 }, api_allowance: { price: 20 } } }, "whole cents, empty skipped, unknown lists dropped");
  assert.equal(ok.apiPrice, 25);
  for (const bad of ["abc", "-1", "NaN", "Infinity", "100001", "1e9"]) {
    const result = orgPricing.parseRegionAndApiPrices({ byCountry: { region_1: { whatsapp: bad } }, api: "" }, regions);
    assert.equal(result.errors.length, 1, `${bad} is refused`);
    assert.match(result.errors[0], /Ghana › WhatsApp/);
  }
  assert.equal(orgPricing.parseRegionAndApiPrices({ byCountry: {}, api: "x" }, regions).errors.length, 1);
  // Nothing posted is nothing saved, and a body that isn't an object is ignored.
  assert.deepEqual(orgPricing.parseRegionAndApiPrices({ byCountry: "x", api: "" }, regions), { errors: [], byRegion: {}, apiPrice: 0 });
});

test("the API allowance starts from the standard price, or its country's", async () => {
  const settings = { api_allowance_price: "25", addon_prices_by_region: JSON.stringify({ 1: { api_allowance: { price: 20 } } }) };
  assert.equal(await orgPricing.apiAllowanceStandardPrice(stubDb({ settings })), 25);
  assert.deepEqual(await orgPricing.apiAllowanceStartingPrice(stubDb({ settings, country: "GH" }), 1), { price: 20, source: "country", region: "Ghana" });
  assert.deepEqual(await orgPricing.apiAllowanceStartingPrice(stubDb({ settings, country: "NG" }), 1), { price: 25, source: "standard", region: null });
  assert.deepEqual(await orgPricing.apiAllowanceStartingPrice(stubDb({ country: "NG" }), 1), { price: 0, source: "none", region: null });
  // It is not a product a school switches on: nothing about it reaches a bill.
  const bill = await orgPricing.schoolBill(stubDb({ settings }), 1, 100, { overrides: NONE, usage: usage([]) });
  assert.equal(bill.addonsMonthly, 0);
  assert.ok(!hubBilling.INTEGRATION_BY_KEY.api_allowance);
});

// ---------------------------------------------------------------- the United States is the main price

// The United States (id 12) is the default list; Ghana (1) and Kenya (2) have lists of their own.
const US_LISTS = { regions: [{ id: 1, name: "Ghana" }, { id: 2, name: "Kenya" }, { id: 12, name: "United States", is_default: true }], codes: { GH: 1, KE: 2, US: 12 } };
const WA = (price) => JSON.stringify({ schools: { whatsapp: { price, unit: "school" } } });
const whatsappFor = async (country, settings, overrides = NONE) => (await orgPricing.schoolBill(stubDb({ ...US_LISTS, country, settings }), 1, 100, { overrides, usage: usage(["whatsapp"]) })).addons[0];

test("the standard price is the United States price: a US school, an unlisted country and a list with no price of its own all pay it", async () => {
  const settings = { addon_prices: WA(10), addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 4 } } }) };
  assert.equal((await whatsappFor("US", settings)).unitPrice, 10, "the United States");
  assert.equal((await whatsappFor("KE", settings)).unitPrice, 10, "a country with a list but no price for it");
  assert.equal((await whatsappFor("FR", settings)).unitPrice, 10, "a country in no list");
  assert.equal((await whatsappFor(null, settings)).unitPrice, 10, "a school with no country");
  const ghana = await whatsappFor("GH", settings);
  assert.equal(ghana.unitPrice, 4, "a listed country with its own price");
  assert.equal(ghana.regional, true);
  assert.ok(!(await whatsappFor("US", settings)).regional && !(await whatsappFor("FR", settings)).regional);
  // Free there (0) is its own price; the school's own beats everything.
  assert.equal((await whatsappFor("GH", { ...settings, addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 0 } } }) })).amount, 0);
  const own = orgPricing.normalizeOverrides({ custom_addon_prices: { whatsapp: 6 } });
  for (const country of ["US", "GH", "FR"]) assert.equal((await whatsappFor(country, settings, own)).unitPrice, 6, `${country}: its own price`);
  // The main price changing moves every country that has no price of its own, and only those.
  const moved = { ...settings, addon_prices: WA(12) };
  assert.deepEqual([await whatsappFor("US", moved), await whatsappFor("KE", moved), await whatsappFor("FR", moved), await whatsappFor("GH", moved)].map((l) => l.unitPrice), [12, 12, 12, 4]);
});

test("hubs are priced by their own list, never by country or the school's United States price", async () => {
  const hubSettings = { addon_prices: JSON.stringify({ schools: { whatsapp: { price: 10, unit: "school" } }, hubs: { whatsapp: { price: 7, mode: "auto", unit: "school" } } }) };
  const withCountry = { ...hubSettings, addon_prices_by_region: JSON.stringify({ 1: { whatsapp: { price: 1 } }, 12: { whatsapp: { price: 2 } } }) };
  assert.deepEqual(await hubBilling.loadIntegrationPrices(stubDb({ settings: hubSettings })), await hubBilling.loadIntegrationPrices(stubDb({ settings: withCountry })));
  assert.equal((await hubBilling.loadIntegrationPrices(stubDb({ settings: withCountry }))).whatsapp.price, 7);
  const bill = hubBilling.computeBill({ billing_cycle: "month", meters: {}, integration_fees: { whatsapp: { on: true, price: 7, mode: "auto" } }, base_fee: 0, discount_type: "none", discount_value: 0, discount_duration: "forever", currency: "usd" }, { integrations: { whatsapp: 3 } }, []);
  assert.equal(bill.total, 21);
});

test("the main price shown is the one bills use, and a price the default list kept for itself is folded without moving any bill", async () => {
  const standard = { whatsapp: { price: 10, unit: "school" }, sms: { price: 2, unit: "school" } };
  assert.deepEqual(orgPricing.mainPrices({ standard, byRegion: {}, defaultRegionId: 12, apiStandard: 25 }), { products: standard, api: 25 });
  // A list of its own is never the main price; the default list's own entry (saved before it was one price) is.
  const legacy = { 12: { whatsapp: { price: 9 }, sms: { price: 0 }, api_allowance: { price: 30 } }, 1: { whatsapp: { price: 4 } } };
  assert.deepEqual(orgPricing.mainPrices({ standard, byRegion: legacy, defaultRegionId: 12, apiStandard: 25 }), { products: { whatsapp: { price: 9, unit: "school" } }, api: 30 }, "9 beats 10, free beats 2");
  assert.deepEqual(orgPricing.mainPrices({ standard, byRegion: legacy, defaultRegionId: null, apiStandard: 0 }), { products: standard, api: 0 });
  // Fold it the way the save does, and every country pays what it paid.
  const before = { addon_prices: JSON.stringify({ schools: { ...standard } }), addon_prices_by_region: JSON.stringify(legacy), api_allowance_price: "25" };
  const read = (settings) => ({ standard: JSON.parse(settings.addon_prices).schools, byRegion: JSON.parse(settings.addon_prices_by_region) });
  const main = orgPricing.mainPrices({ standard, byRegion: legacy, defaultRegionId: 12, apiStandard: 25 });
  const posted = { 1: legacy[1] };
  const byRegion = orgPricing.pinLegacyDefault({ oldByRegion: legacy, defaultRegionId: 12, standard, apiStandard: 25, byRegion: posted, otherRegionIds: [1, 2] });
  const after = { addon_prices: JSON.stringify({ schools: main.products }), addon_prices_by_region: JSON.stringify(byRegion), api_allowance_price: String(main.api) };
  assert.equal(read(after).byRegion[12], undefined, "the default list keeps no price of its own");
  for (const country of ["US", "GH", "KE", "FR"]) {
    const a = await orgPricing.schoolBill(stubDb({ ...US_LISTS, country, settings: before }), 1, 100, { overrides: NONE, usage: usage(["whatsapp", "sms"]) });
    const b = await orgPricing.schoolBill(stubDb({ ...US_LISTS, country, settings: after }), 1, 100, { overrides: NONE, usage: usage(["whatsapp", "sms"]) });
    assert.deepEqual(b.addons.map((l) => [l.key, l.unitPrice, l.amount]), a.addons.map((l) => [l.key, l.unitPrice, l.amount]), `${country}: same bill after the fold`);
    assert.equal((await orgPricing.apiAllowanceStartingPrice(stubDb({ ...US_LISTS, country, settings: before }), 1)).price, (await orgPricing.apiAllowanceStartingPrice(stubDb({ ...US_LISTS, country, settings: after }), 1)).price, `${country}: same API start`);
  }
  // Nothing legacy (the usual case): nothing is added.
  const clean = { 1: { whatsapp: { price: 4 } } };
  assert.equal(orgPricing.pinLegacyDefault({ oldByRegion: clean, defaultRegionId: 12, standard, apiStandard: 0, byRegion: clean, otherRegionIds: [1, 2] }), clean);
  assert.deepEqual(orgPricing.pinLegacyDefault({ oldByRegion: { 12: { whatsapp: { price: 10 } } }, defaultRegionId: 12, standard, apiStandard: 0, byRegion: clean, otherRegionIds: [1, 2] }), clean, "same as the standard price: nothing to pin");
});

test("saving never keeps a price for the default (United States) list: its price is the main one", () => {
  const regions = [{ id: 1, name: "Ghana" }, { id: 12, name: "United States", is_default: true }];
  const result = orgPricing.parseRegionAndApiPrices({ byCountry: { region_1: { whatsapp: "4" }, region_12: { whatsapp: "9" } }, api: "" }, regions);
  assert.deepEqual(result.byRegion, { 1: { whatsapp: { price: 4 } } });
  const bad = orgPricing.parseRegionAndApiPrices({ byCountry: { region_1: { whatsapp: "x" } }, api: "x" }, regions);
  assert.match(bad.errors[0], /Ghana › WhatsApp messages: enter a price like 5\.00, or leave it empty to use the United States price\./);
  assert.match(bad.errors[1], /Bigger API allowance \(United States\)/);
  assert.match(orgPricing.parseStandardAddonPrices({ whatsapp: { price: "x" } }).errors[0], /WhatsApp messages \(United States\): enter a price like 5\.00/);
});

test("the Products row says United States is the main price, lists it first, then the other countries A to Z with what each covers", async () => {
  const ejs = require("ejs");
  const country = (name, code) => ({ country_name: name, country_code: code });
  const us = { id: 12, name: "United States", is_default: true, is_active: true, countries: [country("United States", "US")] };
  const others = [
    { id: 1, name: "Ghana", is_default: false, is_active: true, countries: [country("Ghana", "GH")] },
    { id: 9, name: "East Africa", is_default: false, is_active: true, countries: [country("Kenya", "KE"), country("Tanzania", "TZ")] },
    { id: 10, name: "Nigeria", is_default: false, is_active: false, countries: [] },
  ];
  const html = await ejs.renderFile(path.join(__dirname, "..", "views", "admin", "partials", "billingRulesCountries.ejs"), {
    pkey: "whatsapp", plabel: "WhatsApp messages", otherLists: others, mainName: "United States", defaultList: us, regionPrices: { 1: { whatsapp: { price: 4 } } }, mainText: "$10.00",
  });
  const at = (text) => html.indexOf(text);
  assert.ok(at("United States") < at("Ghana") && at("Main") > -1 && at("Used by every country without its own price") > -1);
  assert.match(html, /3 other countries/, "Ghana, Kenya and Tanzania");
  assert.match(html, /Kenya \(KE\), Tanzania \(TZ\)/, "what each list covers");
  assert.match(html, /<td>[^]*?Ghana<\/strong>[^]*?GH<\/span>/);
  assert.match(html, /placeholder="US \$10\.00"/);
  assert.match(html, /value="4\.00"/);
  assert.match(html, /Countries without a price list use the United States price\./);
  assert.match(html, /data-ap-mirror="whatsapp">\$10\.00</);
  assert.ok(!/name="byCountry\[region_12\]/.test(html), "the United States has no price input of its own here");
  assert.ok(/Off<\/span>/.test(html) && /its countries pay the main price while it is off/.test(html));
  const view = read("views", "admin", "billingRules.ejs");
  assert.match(view, /Price a month \(<%= mainName %>\)/);
  assert.match(view, /data-ap-main-input="<%= i\.key %>"/);
  // The saving needs room for them: a setting used to hold 255 characters.
  assert.match(read("database", "migrations", "2027-03-09_app_settings_value_text.sql"), /ALTER COLUMN value TYPE TEXT/);
});

// ---------------------------------------------------------------- the routes and the menu

function adminRouter() {
  return require("../routes/adminRoute")({ query: async () => ({ rows: [] }) });
}
const labelOf = (layer, method) => `${method.toUpperCase()} ${layer.route.path} :: ${layer.route.stack.slice(0, -1).map((l) => l.handle.name || "anonymous").join(",")}`;

test("every admin route that was kept has the guard it had; the others are the ones moved on purpose", () => {
  const before = JSON.parse(read("tests", "fixtures", "adminRouteGuards.json"));
  const now = new Set();
  adminRouter().stack.filter((l) => l.route).forEach((l) => Object.keys(l.route.methods).forEach((m) => now.add(labelOf(l, m))));
  // Replaced by POST /pricing/terms (cycles and free trial in one Save).
  const retired = new Set(["POST /pricing/cycles :: ensureAdmin", "POST /updateFreeTrialSettings :: ensureAdmin"]);
  before.filter((entry) => !retired.has(entry)).forEach((entry) => assert.ok(now.has(entry), `${entry} is still there with its guard`));
  ["GET /billing-rules :: ensureAdmin", "POST /pricing/terms :: ensureAdmin"].forEach((entry) => assert.ok(now.has(entry), `${entry} is new`));
});

test("the old addresses land on Billing rules, keeping the tab", () => {
  const router = adminRouter();
  const run = (method, url) => {
    const layer = router.stack.find((l) => l.route && l.route.methods[method] && l.regexp.test(url.split("?")[0]));
    assert.ok(layer, `${url} is still an address`);
    let to = null;
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    handler({ originalUrl: "/admin" + url, query: {} }, { redirect: (target) => { to = target; } });
    return to;
  };
  assert.equal(run("get", "/servicePricing"), "/admin/billing-rules");
  assert.equal(run("get", "/servicePricing?tab=hubs"), "/admin/billing-rules?tab=hubs");
  assert.equal(run("get", "/servicePricing?tab=payments"), "/admin/billing-rules?tab=payments");
  assert.equal(run("get", "/create-promo"), "/admin/billing-rules?tab=terms");
  assert.equal(run("get", "/hubs/add-ons"), "/admin/billing-rules?tab=hubs");
});

test("every link in the admin menu points at a live page", () => {
  const router = adminRouter();
  const menu = read("views", "partials", "adminHeader.ejs");
  const hrefs = [...menu.matchAll(/href: '(\/admin[^']*)'/g)].map((m) => m[1]);
  assert.ok(hrefs.includes("/admin/billing-rules") && !hrefs.includes("/admin/servicePricing") && !hrefs.includes("/admin/create-promo"));
  assert.ok(/text: 'Billing rules'/.test(menu) && !/text: 'Pricing'/.test(menu) && !/text: 'Discounts'/.test(menu));
  // Shards, the Migration queue and Backups are separate routers mounted in server.js.
  const mounted = ["/admin/shards", "/admin/migrations", "/admin/backups"];
  const server = read("server.js");
  mounted.forEach((m) => assert.ok(server.includes(`"${m}"`), `${m} is mounted`));
  hrefs.filter((h) => !mounted.includes(h)).forEach((href) => {
    const sub = href.replace(/^\/admin/, "") || "/";
    assert.ok(router.stack.some((l) => l.route && l.route.methods.get && l.regexp.test(sub)), `${href} has a page`);
  });
  // The standard prices are on one page: nothing else in the menu or the other pages links to the old names.
  ["views/admin/apiRequests.ejs", "views/admin/forms/apiGrant.ejs", "views/admin/organizations.ejs"].forEach((file) => {
    assert.ok(!/servicePricing|create-promo/.test(read(...file.split("/"))), `${file} uses the new address`);
  });
});

test("Billing rules has four tabs, one Products save, and a row that opens for each product", () => {
  const view = read("views", "admin", "billingRules.ejs");
  ["schools", "hubs", "terms", "payments"].forEach((tab) => assert.ok(view.includes(`data-ap-panel="${tab}"`), tab));
  assert.match(view, /<h1 class="ad-title">Billing rules<\/h1>/);
  assert.equal((view.match(/data-ap-products-form/g) || []).length, 1, "one form, one Save, for every product price");
  assert.match(view, /name="apiPrice"/);
  assert.match(view, /aria-expanded="false" aria-controls="ap-sub-<%= i\.key %>"/);
  assert.match(view, /action="\/admin\/pricing\/terms"/);
  assert.ok(!/Pricing<\/h1>/.test(view));
  assert.match(read("views", "admin", "partials", "billingRulesCountries.ejs"), /byCountry\[region_<%= region\.id %>\]\[<%= pkey %>\]/);
});

// ---------------------------------------------------------------- a real school (local database)

test("a real school's bill changes only when its country has a price for a product, and goes back when it is removed", async (t) => {
  if (!local) return t.skip("needs the local database (:55432)");
  const db = require("../config/db");
  const keys = ["addon_prices", "addon_prices_by_region", "api_allowance_price"];
  const savedSettings = Object.fromEntries((await db.query("SELECT key, value FROM app_settings WHERE key = ANY($1)", [keys])).rows.map((r) => [r.key, r.value]));
  const org = (await db.query(
    `SELECT * FROM organizations WHERE deleted = false AND plan_id IS NOT NULL
        AND (hub_id IS NULL OR COALESCE(is_hub_member, false) = false) ORDER BY organization_id LIMIT 1`
  )).rows[0];
  if (!org) return t.skip("no single school in this database");
  const ghana = (await db.query("SELECT r.id FROM pricing_regions r JOIN pricing_region_countries c ON c.region_id = r.id WHERE c.country_code = 'GH'")).rows[0];
  if (!ghana) return t.skip("no Ghana price list in this database");
  const flags = (await db.query("SELECT organization_country, whatsapp_activated FROM organizations WHERE organization_id = $1", [org.organization_id])).rows[0];
  const { schoolChargeUsd } = require("../jobs/recurringStripeBilling")._internal;
  const put = (key, value) => db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, value]);
  const setSchool = (country, whatsapp) => db.query("UPDATE organizations SET organization_country = $2, whatsapp_activated = $3 WHERE organization_id = $1", [org.organization_id, country, whatsapp]);
  const charge = async () => schoolChargeUsd((await db.query("SELECT * FROM organizations WHERE organization_id = $1", [org.organization_id])).rows[0]);
  try {
    await db.query("DELETE FROM app_settings WHERE key = ANY($1)", [["addon_prices_by_region", "api_allowance_price"]]);
    await put("addon_prices", JSON.stringify({ schools: { whatsapp: { price: 10, unit: "school" } } }));
    await setSchool("GH", true);
    const standard = await charge();
    const months = standard.periodMonths;
    // 1. Saving no country prices (an empty setting) changes nothing.
    await put("addon_prices_by_region", "{}");
    assert.equal((await charge()).chargeAmountUsd, standard.chargeAmountUsd);
    // 2. A price for the Ghana list changes a Ghana school's bill by exactly the difference.
    await put("addon_prices_by_region", JSON.stringify({ [ghana.id]: { whatsapp: { price: 4 } } }));
    const cheaper = await charge();
    assert.equal(Math.round((standard.chargeAmountUsd - cheaper.chargeAmountUsd) * 100), 6 * months * 100);
    assert.equal(cheaper.bill.addons.find((l) => l.key === "whatsapp").regional, true);
    assert.equal(cheaper.monthlyPrice, standard.monthlyPrice, "the plan's price is untouched");
    // 3. A school in another country's list (the United States, here) pays the standard price.
    await setSchool("US", true);
    const us = await charge();
    await db.query("DELETE FROM app_settings WHERE key = 'addon_prices_by_region'");
    const usStandard = await charge();
    assert.equal(us.bill.addonsMonthly, usStandard.bill.addonsMonthly);
    // 4. A hub's prices are the hubs' own and never move.
    const hubBefore = await hubBilling.loadIntegrationPrices(db);
    await put("addon_prices_by_region", JSON.stringify({ [ghana.id]: { whatsapp: { price: 4 } } }));
    assert.deepEqual(await hubBilling.loadIntegrationPrices(db), hubBefore);
    // 5. Taking the price away (a price list removed, or the setting cleared) is the standard bill again.
    await setSchool("GH", true);
    await orgPricing.forgetRegionPrices(db, ghana.id);
    assert.equal((await charge()).chargeAmountUsd, standard.chargeAmountUsd);
    // 6. The one save writes the three settings together, or none of them.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await orgPricing.saveProductPrices(client, { standard: { whatsapp: { price: 11, unit: "school" } }, byRegion: { [ghana.id]: { whatsapp: { price: 5 } } }, apiPrice: 30 });
      await client.query("ROLLBACK");
    } finally { client.release(); }
    assert.equal((await orgPricing.standardAddonPrices(db)).whatsapp.price, 10, "a rolled-back save left everything as it was");
    assert.equal(await orgPricing.apiAllowanceStandardPrice(db), 0);
  } finally {
    await db.query("DELETE FROM app_settings WHERE key = ANY($1)", [keys]);
    for (const [key, value] of Object.entries(savedSettings)) await put(key, value);
    await db.query("UPDATE organizations SET organization_country = $2, whatsapp_activated = $3 WHERE organization_id = $1", [org.organization_id, flags.organization_country, flags.whatsapp_activated]);
  }
});

test("a real school: the United States price, a country's own price, an unlisted country, its own price and a product its plan includes", async (t) => {
  if (!local) return t.skip("needs the local database (:55432)");
  const db = require("../config/db");
  const keys = ["addon_prices", "addon_prices_by_region", "api_allowance_price"];
  const savedSettings = Object.fromEntries((await db.query("SELECT key, value FROM app_settings WHERE key = ANY($1)", [keys])).rows.map((r) => [r.key, r.value]));
  const org = (await db.query(
    `SELECT * FROM organizations WHERE deleted = false AND plan_id IS NOT NULL
        AND (hub_id IS NULL OR COALESCE(is_hub_member, false) = false) ORDER BY organization_id LIMIT 1`
  )).rows[0];
  const lists = (await db.query(
    `SELECT r.id, r.is_default, c.country_code FROM pricing_regions r JOIN pricing_region_countries c ON c.region_id = r.id WHERE r.is_active`
  )).rows;
  const us = lists.find((l) => l.is_default);
  const ghana = lists.find((l) => l.country_code === "GH" && !l.is_default);
  if (!org || !us || !ghana) return t.skip("needs a single school, a default (United States) list and a Ghana list");
  const saved = (await db.query("SELECT organization_country, whatsapp_activated, student_portal_activated, custom_addon_prices FROM organizations WHERE organization_id = $1", [org.organization_id])).rows[0];
  const { schoolChargeUsd } = require("../jobs/recurringStripeBilling")._internal;
  const put = (key, value) => db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [key, value]);
  const setSchool = (country, own = null) => db.query("UPDATE organizations SET organization_country = $2, whatsapp_activated = true, student_portal_activated = true, custom_addon_prices = $3 WHERE organization_id = $1", [org.organization_id, country, own ? JSON.stringify(own) : null]);
  const bill = async () => (await schoolChargeUsd((await db.query("SELECT * FROM organizations WHERE organization_id = $1", [org.organization_id])).rows[0])).bill;
  const line = (b, key) => b.addons.find((l) => l.key === key);
  try {
    await db.query("DELETE FROM app_settings WHERE key = ANY($1)", [keys]);
    await put("addon_prices", JSON.stringify({ schools: { whatsapp: { price: 10, unit: "school" }, student_portal: { price: 5, unit: "school" } } }));
    await put("addon_prices_by_region", JSON.stringify({ [ghana.id]: { whatsapp: { price: 4 }, student_portal: { price: 3 } } }));
    await put("api_allowance_price", "25");
    await setSchool("US");
    assert.equal(line(await bill(), "whatsapp").unitPrice, 10, "a school in the United States pays the main price");
    assert.equal(line(await bill(), "student_portal").unitPrice, 0, "a product its plan includes is free, whatever the price");
    assert.ok(line(await bill(), "student_portal").included);
    await setSchool("GH");
    assert.equal(line(await bill(), "whatsapp").unitPrice, 4, "a country with its own price");
    assert.equal(line(await bill(), "student_portal").unitPrice, 0, "still free in the plan");
    await setSchool("FR");
    assert.equal(line(await bill(), "whatsapp").unitPrice, 10, "a country in no list pays the United States price");
    await setSchool("GH", { whatsapp: 6 });
    assert.equal(line(await bill(), "whatsapp").unitPrice, 6, "the school's own price beats its country's");
    await setSchool("GH");
    await db.query("DELETE FROM app_settings WHERE key = 'addon_prices_by_region'");
    assert.equal(line(await bill(), "whatsapp").unitPrice, 10, "no country price: the main price again");
    // The API allowance grant starts from the main price, or its country's.
    assert.deepEqual(await orgPricing.apiAllowanceStartingPrice(db, org.organization_id), { price: 25, source: "standard", region: null });
    await put("addon_prices_by_region", JSON.stringify({ [ghana.id]: { api_allowance: { price: 20 } } }));
    assert.equal((await orgPricing.apiAllowanceStartingPrice(db, org.organization_id)).price, 20);
    await setSchool("US");
    assert.equal((await orgPricing.apiAllowanceStartingPrice(db, org.organization_id)).price, 25);
  } finally {
    await db.query("DELETE FROM app_settings WHERE key = ANY($1)", [keys]);
    for (const [key, value] of Object.entries(savedSettings)) await put(key, value);
    await db.query("UPDATE organizations SET organization_country = $2, whatsapp_activated = $3, student_portal_activated = $4, custom_addon_prices = $5 WHERE organization_id = $1",
      [org.organization_id, saved.organization_country, saved.whatsapp_activated, saved.student_portal_activated, saved.custom_addon_prices ? JSON.stringify(saved.custom_addon_prices) : null]);
  }
});
