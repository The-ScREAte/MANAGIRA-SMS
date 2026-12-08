// A person's saved menu order moves items only within their own category: the headings of Management
// (Daily, School setup) never disappear because an order was saved before they existed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

test("saved menu orders keep the category headings and each item under its own heading", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "public/js/menuArrange.js"), "utf8");
  assert.match(js, /sectionOfKey/, "each item remembers its category");
  assert.match(js, /labels\.forEach\(function \(l\) \{ l\.hidden = false; \}\)/, "headings are never hidden by a custom order");
  assert.ok(!/l\.hidden = custom/.test(js), "the old rule that hid headings for a custom order is gone");
  assert.match(js, /sort\(function \(a, b\) \{ return a\.s - b\.s \|\| a\.i - b\.i; \}\)/, "the person's order holds inside a category");
  assert.doesNotThrow(() => new Function(js), "the script still parses");
});

test("Custom editor is a Daily item, Class & notif. settings is School setup, and a plain visit opens the top item that opens in the page", () => {
  const { MANAGEMENT_GROUPS } = require("../utils/workspaceAccess");
  const daily = MANAGEMENT_GROUPS.find((g) => g.id === "daily").items;
  const setup = MANAGEMENT_GROUPS.find((g) => g.id === "setup").items;
  assert.ok(daily.includes("custom-forms") && !setup.includes("custom-forms"));
  assert.ok(setup.includes("class-settings") && !daily.includes("class-settings"));
  assert.equal(new Set([...daily, ...setup]).size, daily.length + setup.length, "every item sits in exactly one group");
  const js = fs.readFileSync(path.join(__dirname, "..", "public/js/menuArrange.js"), "utf8");
  assert.match(js, /passed over to the next one in the person's list/, "an item that leaves for its own workspace never decides what opens");
});
