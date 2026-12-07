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
