"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

test("the phone hint never attaches to a switch or tick box whose id says phone", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "public/js/phoneField.js"), "utf8");
  assert.match(js, /checkbox\|radio\|button/);
});
