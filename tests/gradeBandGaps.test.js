const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { resolveScoreBand } = require("../utils/meritSheetData");

// The printed US scale leaves gaps (C 70-79, D 60-69). A percentage in a gap belongs to the band below it:
// 69.94 is a D, 79.5 a C, 89.99 a B. It used to go to the nearer band (69.94 -> C).
const bands = [
  { grade_label: "A", from_percentage: 90, to_percentage: 100 },
  { grade_label: "B", from_percentage: 80, to_percentage: 89 },
  { grade_label: "C", from_percentage: 70, to_percentage: 79 },
  { grade_label: "D", from_percentage: 60, to_percentage: 69 },
  { grade_label: "F", from_percentage: 0, to_percentage: 59 },
];

test("a percentage between two bands takes the band below", () => {
  const g = (p) => resolveScoreBand(bands, p).grade_label;
  assert.equal(g(69.94), "D");
  assert.equal(g(69.01), "D");
  assert.equal(g(79.5), "C");
  assert.equal(g(89.99), "B");
  assert.equal(g(59.99), "F");
});

test("inside a band, on its edges, below the lowest and above the highest", () => {
  const g = (p) => resolveScoreBand(bands, p).grade_label;
  assert.equal(g(70), "C");
  assert.equal(g(69), "D");
  assert.equal(g(90), "A");
  assert.equal(g(100), "A");
  assert.equal(g(0), "F");
  assert.equal(g(-3), "F");
  assert.equal(g(104), "A");
});

test("every place that picks a grade band prefers the band below in a gap", () => {
  const root = path.join(__dirname, "..");
  const places = {
    "controllers/printController.js": /entry\.from - value \+ 1000/,
    "controllers/commonController.js": /band\.from - percentage \+ 1000/,
    "controllers/studentController.js": /band\.from - p \+ 1000/,
    "controllers/guardianController.js": /from_percentage - ar\.total_percentage::numeric \+ 1000/,
    "controllers/adminController.js": /from_percentage - ar\.total_percentage::numeric \+ 1000/,
    "utils/gpa.js": /from_percentage - ar\.total_percentage::numeric \+ 1000/,
    "utils/meritSheetData.js": /from - percentage \+ 1000/,
    "utils/miraRead/people.js": /band\.from - p \+ 1000/,
    "utils/miraRead/academics.js": /from_percentage - g\.pct \+ 1000/,
    "utils/reportBuilder.js": /b\.from_percentage - \(\$\{percentage\}\) \+ 1000/,
  };
  for (const [file, re] of Object.entries(places)) {
    assert.match(fs.readFileSync(path.join(root, file), "utf8"), re, file);
  }
});
