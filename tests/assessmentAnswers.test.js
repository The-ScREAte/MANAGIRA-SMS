const test = require("node:test");
const assert = require("node:assert");
const entry = require("../utils/assessmentEntry");

const yesNo = { entry_mode: "score", max_score: 20, choice_bands: entry.DEFAULT_BANDS };

test("a score earns Yes from half marks and No below", () => {
  assert.strictEqual(entry.answerForScore(yesNo, 10), "Yes");
  assert.strictEqual(entry.answerForScore(yesNo, 9.9), "No");
  assert.strictEqual(entry.answerForScore(yesNo, 0), "No");
  assert.strictEqual(entry.answerForScore(yesNo, 20), "Yes");
  assert.strictEqual(entry.answerForScore(yesNo, 22), "Yes", "above the maximum still takes the top band");
  assert.strictEqual(entry.answerForScore(yesNo, "9.99"), "No", "scores arrive as text");
});

test("no score, no maximum or no bands means no answer", () => {
  assert.strictEqual(entry.answerForScore(yesNo, null), null);
  assert.strictEqual(entry.answerForScore(yesNo, ""), null);
  assert.strictEqual(entry.answerForScore({ ...yesNo, max_score: 0 }, 5), null);
  assert.strictEqual(entry.answerForScore({ entry_mode: "score", max_score: 10 }, 5), null);
  assert.strictEqual(entry.isBanded({ entry_mode: "score", max_score: 10, choice_bands: [] }), false);
});

test("a gap takes the nearest band, a tie the higher one (like the grade scale)", () => {
  const a = { entry_mode: "score", max_score: 100, choice_bands: [{ from: 0, to: 40, label: "No" }, { from: 60, to: 100, label: "Yes" }, { from: 41, to: 59, label: "Almost" }] };
  assert.strictEqual(entry.answerForScore(a, 41), "Almost");
  const gap = { entry_mode: "score", max_score: 100, choice_bands: [{ from: 0, to: 40, label: "No" }, { from: 60, to: 100, label: "Yes" }] };
  assert.strictEqual(entry.answerForScore(gap, 45), "No");
  assert.strictEqual(entry.answerForScore(gap, 55), "Yes");
  assert.strictEqual(entry.answerForScore(gap, 50), "Yes", "equal distance: the higher band");
});

test("a stored JSON string works", () => {
  assert.strictEqual(entry.answerForScore({ entry_mode: "score", max_score: 10, choice_bands: JSON.stringify(entry.DEFAULT_BANDS) }, 6), "Yes");
});

test("a choice assessment is never banded", () => {
  assert.strictEqual(entry.isBanded({ entry_mode: "choice", choice_options: [{ label: "Yes" }, { label: "No" }], choice_bands: entry.DEFAULT_BANDS }), false);
});

test("bands are checked", () => {
  const ok = entry.normalizeBands(entry.DEFAULT_BANDS);
  assert.ok(ok.ok);
  assert.deepStrictEqual(ok.bands.map((b) => b.label), ["No", "Yes"], "lowest first");
  assert.ok(entry.normalizeBands(JSON.stringify(entry.DEFAULT_BANDS)).ok);
  assert.ok(!entry.normalizeBands([{ from: 0, to: 100, label: "Yes" }]).ok, "at least two");
  assert.ok(!entry.normalizeBands([{ from: 0, to: 60, label: "Yes" }, { from: 50, to: 100, label: "No" }]).ok, "no overlap");
  assert.ok(!entry.normalizeBands([{ from: 0, to: 49, label: "Yes" }, { from: 50, to: 100, label: "yes" }]).ok, "own answers");
  assert.ok(!entry.normalizeBands([{ from: 0, to: 49, label: "No" }, { from: 50, to: 120, label: "Yes" }]).ok, "up to 100");
  assert.ok(!entry.normalizeBands([{ from: 60, to: 49, label: "No" }, { from: 70, to: 100, label: "Yes" }]).ok, "from above to");
  assert.ok(!entry.normalizeBands([{ from: 0, to: 49, label: "" }, { from: 50, to: 100, label: "Yes" }]).ok, "an answer on each band");
  assert.ok(!entry.normalizeBands([{ from: 0, to: 49, label: "No" }, { from: "", to: 100, label: "Yes" }]).ok, "both percentages");
  assert.ok(entry.normalizeBands([{ from: 0, to: 49, label: "No" }, { from: 50, to: 100, label: "Yes" }, { label: "", from: "", to: "" }]).ok, "empty rows are skipped");
  assert.ok(!entry.normalizeBands(Array.from({ length: 11 }, (_, i) => ({ from: i * 9, to: i * 9 + 8, label: "B" + i }))).ok, "at most 10");
});
