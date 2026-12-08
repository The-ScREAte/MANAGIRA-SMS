// The add-on catalog: every product a school or hub can be charged for is one entry of
// hubBilling.INTEGRATIONS, priced in Admin › Billing rules, and an entry nobody has priced adds nothing
// to any bill. The last test needs the local database (DB_CONNECTION_STRING at the local copy), read only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const hubBilling = require("../utils/hubBilling");
const orgPricing = require("../utils/orgPricing");
const planCatalog = require("../utils/planCatalog");

const view = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const NO_DB = { query: async () => ({ rows: [] }) };

// Run `fn` with extra, unpriced entries in the catalog, as a new product would be.
async function withNewProducts(fn) {
  const added = [
    { key: "zz_per_school", label: "ZZ per school", sql: () => "true", seat: "enrolled", unit: "school", where: "test", help: "test" },
    { key: "zz_per_seat", label: "ZZ per seat", sql: () => "true", seat: "student", unit: "seat", where: "test", help: "test" },
  ];
  hubBilling.INTEGRATIONS.push(...added);
  added.forEach((a) => { hubBilling.INTEGRATION_BY_KEY[a.key] = a; });
  try {
    return await fn(added);
  } finally {
    added.forEach((a) => {
      hubBilling.INTEGRATIONS.splice(hubBilling.INTEGRATIONS.indexOf(a), 1);
      delete hubBilling.INTEGRATION_BY_KEY[a.key];
    });
  }
}

const allOn = (seats) => ({ on: hubBilling.INTEGRATIONS.map((i) => i.key), seats, miraTrialEndsAt: null });
const NONE = orgPricing.normalizeOverrides(null);
const SEATS = { staff: 6, student: 120, parent: 90, enrolled: 200, rider: 40 };

test("every product in the list says what it is, how it is on and what a seat is", () => {
  const keys = new Set();
  hubBilling.INTEGRATIONS.forEach((i) => {
    assert.ok(i.key && !keys.has(i.key), `${i.key} is listed once`);
    keys.add(i.key);
    assert.ok(i.label, `${i.key} has a label`);
    assert.ok(hubBilling.SEATS[i.seat], `${i.key} names a kind of seat`);
    assert.ok(["school", "seat"].includes(i.unit), `${i.key} has a default unit`);
    assert.ok(Array.isArray(i.columns) ? i.columns.length : typeof i.sql === "function", `${i.key} says how it is on`);
    assert.ok(i.where && i.help, `${i.key} says where it is switched on and has a tooltip`);
    assert.ok(!/[<>"]/.test(i.help), `${i.key}'s tooltip is plain text`);
    assert.deepEqual(hubBilling.unitsFor(i.key), ["school", "seat"]);
  });
  // A plan can only include a product that is in the list.
  Object.keys(planCatalog.addonTiers()).forEach((key) => assert.ok(keys.has(key), `${key} is a product`));
});

test("Admin › Billing rules and both price pages are built from the one list", () => {
  const pricing = view("views", "admin", "billingRules.ejs");
  assert.equal((pricing.match(/integrations\.forEach/g) || []).length, 2, "Schools and Hubs each list every product");
  assert.match(pricing, /name="school\[<%= i\.key %>\]\[price\]"/);
  assert.match(pricing, /name="hub\[<%= i\.key %>\]\[price\]"/);
  assert.match(pricing, /Free in plans/);
  assert.ok(view("views", "admin", "forms", "schoolPricing.ejs").includes("integrations.forEach"));
  assert.ok(view("views", "admin", "partials", "hubBillingFields.ejs").includes("b.INTEGRATIONS.forEach"));
  const controller = view("controllers", "adminPricingController.js");
  assert.equal((controller.match(/integrations: hubBilling\.INTEGRATIONS/g) || []).length, 2, "the Billing rules page and a school's panel");
});

test("a product nobody has priced adds nothing to a school's bill", async () => {
  const standard = { mira: { price: 4, unit: "seat" }, transportation: { price: 20, unit: "school" } };
  const before = await orgPricing.schoolBill(NO_DB, 1, 100, { overrides: NONE, usage: allOn(SEATS), prices: standard });
  assert.ok(before.addonsMonthly > 0);
  await withNewProducts(async () => {
    const after = await orgPricing.schoolBill(NO_DB, 1, 100, { overrides: NONE, usage: allOn(SEATS), prices: standard });
    assert.equal(after.addonsMonthly, before.addonsMonthly);
    assert.equal(after.monthly, before.monthly);
    ["zz_per_school", "zz_per_seat"].forEach((key) => {
      const line = after.addons.find((l) => l.key === key);
      assert.ok(line, `${key} is on the bill's list`);
      assert.equal(line.amount, 0);
      assert.equal(line.free, true);
    });
    // Once it has a price, each counts as its unit says.
    const priced = await orgPricing.schoolBill(NO_DB, 1, 100, {
      overrides: NONE,
      usage: allOn(SEATS),
      prices: { ...standard, zz_per_school: { price: 3, unit: "school" }, zz_per_seat: { price: 0.5, unit: "seat" } },
    });
    assert.equal(priced.addonsMonthly, before.addonsMonthly + 3 + 0.5 * 120);
    // A school's own price for it wins, and Free costs nothing.
    const own = orgPricing.normalizeOverrides({ custom_addon_prices: { zz_per_school: 0, zz_per_seat: 1 } });
    const custom = await orgPricing.schoolBill(NO_DB, 1, 100, { overrides: own, usage: allOn(SEATS), prices: { ...standard, zz_per_school: { price: 3, unit: "school" } } });
    assert.equal(custom.addonsMonthly, before.addonsMonthly + 120);
  });
});

test("a hub is charged for a new product each month of its bill, and only once it has a fee", async () => {
  await withNewProducts(async () => {
    const usage = {
      integrationSchools: { zz_per_school: 3, zz_per_seat: 3 },
      integrationSeats: { zz_per_school: 600, zz_per_seat: 90 },
      schools: 3,
    };
    const none = { billing_cycle: "quarter", integration_fees: {}, meters: {} };
    assert.equal(hubBilling.computeBill(none, usage, []).total, 0, "no fee: nothing is charged");
    const fees = {
      billing_cycle: "quarter",
      integration_fees: {
        zz_per_school: { on: true, mode: "auto", price: 2, unit: "school" },
        zz_per_seat: { on: true, mode: "auto", price: 0.5, unit: "seat" },
      },
      meters: {},
    };
    const lines = Object.fromEntries(hubBilling.computeBill(fees, usage, []).lines.map((l) => [l.key, l]));
    assert.equal(lines["integration:zz_per_school"].amount, 3 * 2 * 3, "3 schools, a month's price, 3 months");
    assert.equal(lines["integration:zz_per_seat"].amount, 90 * 0.5 * 3, "90 seats, a month's price, 3 months");
    // The hub's contract form takes a fee for it too.
    const parsed = hubBilling.parseContractForm({ billingCycle: "month", integrations: { zz_per_school: { on: "on", price: "2", unit: "seat" } } });
    assert.equal(parsed.values.integration_fees.zz_per_school.unit, "seat");
  });
});

test("a school's real bill and renewal charge don't change while new products are unpriced", async (t) => {
  if (!/127\.0\.0\.1|localhost/.test(process.env.DB_CONNECTION_STRING || "")) return t.skip("needs the local database");
  const db = require("../config/db");
  try {
    const org = (await db.query(
      `SELECT * FROM organizations WHERE deleted = false AND plan_id IS NOT NULL
          AND (hub_id IS NULL OR COALESCE(is_hub_member, false) = false) ORDER BY organization_id LIMIT 1`
    )).rows[0];
    if (!org) return t.skip("no single school in this database");
    const { schoolChargeUsd } = require("../jobs/recurringStripeBilling")._internal;
    const before = await schoolChargeUsd(org);
    await withNewProducts(async () => {
      const after = await schoolChargeUsd(org);
      assert.equal(after && after.chargeAmountUsd, before && before.chargeAmountUsd, "the renewal amount is the same");
      assert.equal(after && after.bill.addonsMonthly, before && before.bill.addonsMonthly);
      assert.equal(after && after.bill.monthly, before && before.bill.monthly);
      assert.ok(after.bill.addons.filter((l) => l.key.startsWith("zz_")).every((l) => l.amount === 0));
      assert.ok(!("zz_per_school" in (await orgPricing.standardAddonPrices(db))), "nothing saved, so free");
    });
  } finally {
    await db.end().catch(() => {});
  }
});
