// New assessment weights by category, the whole-school notice, one list for "what prints", Other score only where
// the class has Other assessments, GPA weights only while GPA prints, the class Report Settings opens on, and
// copying a promotion cut-off to classes that have none (never over a rule that exists).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");
const vm = require("vm");

process.env.DB_SSL = process.env.DB_SSL || "false";
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("a new assessment starts at its category's usual weight, and only a missing weight is filled in", () => {
  const create = require("../utils/assessmentCreate");
  assert.equal(create.defaultWeight("Class Assessment"), 15);
  assert.equal(create.defaultWeight("Exams Assessment"), 40);
  assert.equal(create.defaultWeight("Other"), 1);
  assert.equal(create.defaultWeight(undefined), 15, "no category counts as Class Assessment, like normalizeCategory");
  assert.equal(create.defaultWeight("Hax"), 15);
  for (const missing of [undefined, null, "", "   "]) assert.equal(create.weightMissing(missing), true);
  for (const typed of [0, "0", -2, "abc", 5, "5"]) assert.equal(create.weightMissing(typed), false, `${typed} was typed, so it is checked as typed`);
  assert.ok(create.scoreProblem({ weight: 0, outOf: 10 }, "T"));
  assert.ok(create.scoreProblem({ weight: -1, outOf: 10 }, "T"));
  assert.ok(create.scoreProblem({ weight: NaN, outOf: 10 }, "T"));
  assert.ok(create.scoreProblem({ weight: Infinity, outOf: 10 }, "T"));
  assert.ok(create.scoreProblem({ weight: 1e30, outOf: 10 }, "T"), "a weight beyond the limit is refused");
  assert.equal(create.scoreProblem({ weight: 40, outOf: 10 }, "T"), null);
  assert.equal(create.scoreProblem({ weight: create.MAX_WEIGHT, outOf: 10 }, "T"), null);
});

test("the create form starts weight at 15, follows the category until the teacher types a weight, and warns about many classes", () => {
  const view = read("views/common/createTest.ejs");
  assert.equal((view.match(/name="testWeight\[\]"[^>]*value="<%= \(locals\.categoryWeights/g) || []).length, 2, "both the first card and 'Add another' start at the category's weight");
  assert.ok(view.includes('<title>New assessment</title>'));
  assert.ok(!/Add New Test/.test(view));
  const code = read("public/js/newTestDefaults.js");
  assert.ok(/dataset\.touched/.test(code) && /'input'/.test(code), "typing marks the weight as the teacher's own");
  assert.ok(/appConfirm/.test(code) && /Editing it later edits it everywhere/.test(code));
  // Run the helper against a tiny fake page: category changes move an untouched weight, never a typed one.
  const listeners = {};
  const weight = { value: "15", dataset: {}, matches: (s) => s.includes("testWeight") };
  const card = { querySelector: (s) => (s.includes("testWeight") ? weight : null), querySelectorAll: () => [] };
  const select = { value: "Exams Assessment", matches: (s) => s.includes("category"), closest: () => card };
  const doc = {
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    getElementById: (id) => (id === "ctWeightDefaults" ? { textContent: JSON.stringify({ "Class Assessment": 15, "Exams Assessment": 40, Other: 1 }), dataset: { scope: "1" } } : null),
    querySelectorAll: () => [],
  };
  vm.runInNewContext(code, { document: doc, window: {}, setTimeout, clearTimeout, MutationObserver: undefined });
  const fire = (type, target) => (listeners[type] || []).forEach((fn) => fn({ target }));
  fire("change", select);
  assert.equal(weight.value, "40");
  select.value = "Other"; fire("change", select);
  assert.equal(weight.value, "1");
  weight.value = "7"; fire("input", weight);
  select.value = "Exams Assessment"; fire("change", select);
  assert.equal(weight.value, "7", "a weight the teacher typed stays");
});

test("every edited view still compiles", () => {
  for (const file of ["views/common/createTest.ejs", "views/print/reportSettings.ejs", "views/common/manageAssessment.ejs", "views/print/printStudentReport.ejs"]) {
    assert.doesNotThrow(() => ejs.compile(read(file), { filename: path.join(__dirname, "..", file) }), file);
  }
});

test("Report Settings: one 'On the report card' list, GPA weights only while GPA is on, the class comes from where the person was", () => {
  const view = read("views/print/reportSettings.ejs");
  assert.ok(view.includes("group('On the report card'"));
  assert.ok(!view.includes("group('Also on the report card'"), "no second list asking the same question");
  assert.ok(!/group\('Assessment weights'/.test(view) && !/group\('Remarks'/.test(view) && !/group\('Promotion', ''/.test(view));
  assert.ok(view.includes("gpaFold.hidden = !gpaHtml || !on"), "the weights part hides while GPA is off");
  assert.ok(view.includes("GPA is off. Turn it on"));
  assert.ok(view.includes("mg-report-class") && view.includes("remember"));
  assert.ok(read("views/print/printStudentReport.ejs").includes("mg-report-class"), "Terminal reports tells Report Settings which class it is on");
  assert.ok(read("controllers/commonController.js").includes("&remember=1"));
  // Every saved key is still read and saved: nothing was renamed.
  for (const key of ["teacherRemarks", "conductRemarks", "attitudeRemarks", "interestRemarks", "customRemarksVisibility", "gradeKey", "choiceResults", "gpa", "customSections", "activatePromotion", "overall", "lunch", "attendance", "promotion"]) {
    assert.ok(view.includes(key), key);
  }
});

test("a report card has an Other score column only where the class has Other assessments, and no GPA field while GPA is off", () => {
  const controller = read("controllers/printController.js");
  assert.ok(/!allAssessments\.some\(\(assessment\) => OTHER_CATS\.includes\(assessment\.category\)\)\) displaySettings\.columns\.otherScore = false/.test(controller));
  const tpl = read("utils/reportTemplate.js");
  assert.ok(tpl.includes("case 'grades.gpa': return sec.gpa !== true"));
  assert.ok(tpl.includes("case 'grades.gpa_weighted': return sec.gpa !== true"));
});

test("copying promotion rules: cut-off and basis only, never over a class that has a rule, a teacher only between their classes", async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 1 });
  let client;
  try { client = await pool.connect(); } catch (_) { await pool.end().catch(() => {}); return t.skip("no test database"); }
  try {
    const ids = (await client.query("SELECT class_id FROM classes WHERE organization_id = 63 AND obsolete_at IS NULL ORDER BY class_id LIMIT 4")).rows.map((r) => Number(r.class_id));
    const term = (await client.query("SELECT term_id FROM terms WHERE organization_id = 63 ORDER BY term_id LIMIT 1")).rows[0];
    if (ids.length < 4 || !term) return t.skip("no sample classes");
    const [source, noRow, emptyRow, hasRule] = ids;
    const termId = Number(term.term_id);
    const { copyRules } = require("../utils/promotionSettings");
    await client.query("BEGIN");
    await client.query("DELETE FROM status_settings WHERE organization_id = 63 AND term_id = $1 AND class_id = ANY($2::int[])", [termId, ids]);
    await client.query(
      `INSERT INTO status_settings (organization_id, class_id, term_id, cut_off_point, promotion_basis, promoted_class, activate_promotion)
       VALUES (63,$1,$4,55,'total_score',$3,TRUE), (63,$2,$4,NULL,'percentage',NULL,FALSE), (63,$5,$4,40,'percentage',$1,FALSE)`,
      [source, emptyRow, noRow, termId, hasRule]
    );
    const out = await copyRules(client, { organizationId: 63, termId, sourceClassId: source, classIds: [noRow, emptyRow, hasRule, source] });
    assert.deepEqual([...out.copied].sort(), [noRow, emptyRow].sort(), "only the class with no row and the one with an empty row");
    assert.equal(out.skipped, 1);
    const rows = Object.fromEntries((await client.query("SELECT * FROM status_settings WHERE organization_id = 63 AND term_id = $1", [termId])).rows.map((r) => [r.class_id, r]));
    for (const id of [noRow, emptyRow]) {
      assert.equal(Number(rows[id].cut_off_point), 55);
      assert.equal(rows[id].promotion_basis, "total_score");
      assert.equal(rows[id].promoted_class, null, "the class they move up to is left for the school");
      assert.equal(rows[id].repeated_class, null);
      assert.equal(rows[id].activate_promotion, false, "promotion is not switched on for them");
    }
    assert.equal(Number(rows[hasRule].cut_off_point), 40, "an existing rule is untouched");
    assert.equal(Number(rows[hasRule].promoted_class), source);
    assert.equal(Number(rows[source].cut_off_point), 55);
    // A second press copies nothing; a source with no cut-off, bad input and a teacher outside their classes are refused.
    assert.deepEqual((await copyRules(client, { organizationId: 63, termId, sourceClassId: source, classIds: [noRow] })).copied, []);
    assert.ok((await copyRules(client, { organizationId: 63, termId, sourceClassId: noRow, classIds: [source] })).copied.length === 0);
    assert.ok((await copyRules(client, { organizationId: 63, termId, sourceClassId: "abc", classIds: [noRow] })).error);
    assert.ok((await copyRules(client, { organizationId: 63, termId, sourceClassId: source, classIds: [] })).error);
    assert.ok((await copyRules(client, { organizationId: 63, termId, sourceClassId: source, classIds: [noRow], allowed: new Set([source]) })).error);
    assert.ok((await copyRules(client, { organizationId: 999999, termId, sourceClassId: source, classIds: [noRow] })).error, "another school's term is refused");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
});
