// Rows with options under them (Overall, Remarks, Custom editor forms, Promote students, Show teachers, Score every
// subject out of the same total) keep those options folded until the row's arrow opens them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const view = fs.readFileSync(path.join(__dirname, "..", "views/print/reportSettings.ejs"), "utf8");

test("the view still compiles", () => {
  ejs.compile(view, { filename: path.join(__dirname, "..", "views/print/reportSettings.ejs") });
});

test("every row with options has an arrow and a box that starts folded, remembered for the tab", () => {
  for (const key of ["overall", "promotion", "remarks", "forms", "teachers"]) {
    assert.match(view, new RegExp(`rsSubArrow\\('${key}'`), `${key} has its arrow`);
    assert.match(view, new RegExp(`id="rs-subs-${key}"[^>]*data-sub-box="${key}"|data-sub-box="\\$\\{asSub\\}"`), `${key} has its box`);
  }
  assert.match(view, /const rsSubOpen = \(key\) => rsSubState\[key\] === true;/, "folded unless the person opened it");
  assert.match(view, /rs-sub:v1/);
  assert.match(view, /\.rs-sub-closed \{ display: none !important; \}/);
});

test("the arrow and the count go when the row's own switch is off, and the switches are untouched", () => {
  for (const id of ["ds-adv-overall", "ds-adv-activatePromotion", "ds-adv-teachers"]) {
    assert.ok(view.includes(`:has(#${id}:not(:checked)) .rs-sub-arrow`), id);
  }
  for (const id of ["ds-adv-overall", "ds-adv-overallScore", "ds-adv-overallPercent", "ds-adv-activatePromotion", "ds-adv-teachers", "ds-adv-teachersPhone", "ds-adv-teachersMain", "ds-adv-teachersAssistants"]) {
    assert.equal((view.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `${id} kept once`);
  }
  assert.match(view, /class="ds-adv-remarks-all"/);
  assert.match(view, /class="ds-adv-cf-all"/);
});

test("Score every subject out of the same total is gone from the page", () => {
  assert.doesNotMatch(view, /ds-uniform-scaling|Score every subject out of the same total|normalizeUniformSubjectScalingState/);
});

test("the summary counts the options that are on, only when there is more than one", () => {
  assert.match(view, /boxes\.length > 1\) \? boxes\.filter\(\(cb\) => cb\.checked\)\.length \+ ' of ' \+ boxes\.length : ''/);
});
