// New assessment weights (the school's own), the whole-school notice, one list for "what prints", Other score only where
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

test("a new assessment's weight is the school's own: any number above 0, never made up, never capped", () => {
  const create = require("../utils/assessmentCreate");
  assert.equal(create.defaultWeight, undefined, "no built-in category weights");
  assert.equal(create.CATEGORY_WEIGHTS, undefined);
  assert.equal(create.MAX_WEIGHT, undefined, "no ceiling on a weight");
  for (const missing of [undefined, null, "", "   "]) assert.equal(create.weightMissing(missing), true);
  for (const typed of [0, "0", -2, "abc", 5, "5"]) assert.equal(create.weightMissing(typed), false, `${typed} was typed, so it is checked as typed`);
  assert.match(create.scoreProblem({ weight: undefined, outOf: 10 }, "T"), /enter a weight/);
  assert.match(create.scoreProblem({ weight: "", outOf: 10 }, "T"), /enter a weight/);
  for (const bad of [0, -1, NaN, Infinity, "abc"]) assert.match(create.scoreProblem({ weight: bad, outOf: 10 }, "T"), /weight above 0/, String(bad));
  for (const good of [0.5, 5000, 120, 1e9, "5000", 0.0001]) assert.equal(create.scoreProblem({ weight: good, outOf: 10 }, "T"), null, String(good));
});

test("lastWeights gives only what the school itself last used for each category", async () => {
  const { lastWeights } = require("../utils/assessmentCreate");
  const asked = [];
  const db = { async query(sql, params) { asked.push([sql, params]); return { rows: [{ category: "Class Assessment", weight: "20.00" }, { category: "Exams Assessment", weight: "55" }, { category: "Odd", weight: "9" }] }; } };
  assert.deepEqual(await lastWeights(db, 63), { "Class Assessment": 20, "Exams Assessment": 55 });
  assert.deepEqual(asked[0][1], [63], "only this school's assessments");
  assert.match(asked[0][0], /assessment_id DESC/, "newest first");
  assert.deepEqual(await lastWeights({ query: async () => ({ rows: [] }) }, 63), {}, "none used yet: nothing to start from");
});

test("the create form starts the weight at the school's own last weight (empty when none), and warns about many classes", () => {
  const view = read("views/common/createTest.ejs");
  assert.equal((view.match(/name="testWeight\[\]"[^>]*value="<%= \(locals\.categoryWeights \|\| \{\}\)\['Class Assessment'\] \|\| '' %>"/g) || []).length, 2, "both the first card and 'Add another' start at the school's last weight, else empty");
  assert.doesNotMatch(view, /usual weight|Class Assessment 15|max="1000"/);
  assert.ok(view.includes('<title>New assessment</title>'));
  assert.ok(!/Add New Test/.test(view));
  const code = read("public/js/newTestDefaults.js");
  assert.ok(/dataset\.touched/.test(code) && /'input'/.test(code), "typing marks the weight as the teacher's own");
  assert.ok(/appConfirm/.test(code) && /Editing it later edits it everywhere/.test(code));
  assert.doesNotMatch(code, /'Class Assessment': 15|Exams Assessment': 40/);
  // Run the helper against a tiny fake page: category changes move an untouched weight, never a typed one.
  const listeners = {};
  const weight = { value: "20", dataset: {}, setCustomValidity() {}, matches: (s) => s.includes("testWeight") };
  const card = { querySelector: (s) => (s.includes("testWeight") ? weight : null), querySelectorAll: () => [] };
  const select = { value: "Exams Assessment", matches: (s) => s.includes("category"), closest: () => card };
  const doc = {
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    getElementById: (id) => (id === "ctWeightDefaults" ? { textContent: JSON.stringify({ "Class Assessment": 20, "Exams Assessment": 55 }), dataset: { scope: "1" } } : null),
    querySelectorAll: () => [],
  };
  vm.runInNewContext(code, { document: doc, window: {}, setTimeout, clearTimeout, MutationObserver: undefined });
  const fire = (type, target) => (listeners[type] || []).forEach((fn) => fn({ target }));
  fire("change", select);
  assert.equal(weight.value, "55");
  select.value = "Other"; fire("change", select);
  assert.equal(weight.value, "", "a category the school has never used starts empty, with no number made up");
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
  assert.ok(view.includes("Turn GPA on to set"));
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
  assert.ok(/!allAssessments\.some\(\(assessment\) => categoryKeyOf\(assessment\) === "other"\)\) displaySettings\.columns\.otherScore = false/.test(controller));
  const tpl = read("utils/reportTemplate.js");
  assert.ok(tpl.includes("case 'grades.gpa': return sec.gpa !== true"));
  assert.ok(tpl.includes("case 'grades.gpa_weighted': return sec.gpa !== true"));
});

test("Also use for other classes: one picker in the header of each part, the old banner, disclosure and route are gone", () => {
  const view = read("views/print/reportSettings.ejs");
  for (const part of ["promotion", "grades", "prints"]) assert.ok(view.includes(`data-also="${part}"`), part);
  assert.equal((view.match(/class="rs-also"/g) || []).length, 3, "one action per part, one shared picker");
  assert.equal((view.match(/\/print\/applyPart'/g) || []).length, 1, "one client function sends the apply");
  assert.doesNotMatch(view, /rsPromoNote|Set up promotion|rs-promo-copy|ds-uniform-apply-class|ds-uniform-scaling-classes/);
  assert.doesNotMatch(read("routes/printRoute.js"), /copyPromotionRules/);
  assert.doesNotMatch(read("controllers/printController.js"), /copyPromotionRules/);
  assert.match(read("routes/printRoute.js"), /applyPart\/targets', isAuthenticated, canManageReports/);
  assert.match(read("routes/printRoute.js"), /post\('\/applyPart', isAuthenticated, canManageReports/);
});

test("no 'graded so far' note is left on report cards, templates, snapshots or docs", () => {
  const files = ["controllers/printController.js", "views/print/printStudentReport.ejs", "utils/reportTemplate.js", "utils/reportSnapshots.js", "utils/docs/articles/reports.js", "utils/docs/articles/assessments.js", "views/common/assessment.ejs", "public/js/gradebookFlow.js", "views/partials/gradebookTools.ejs"];
  for (const file of files) assert.doesNotMatch(read(file), /graded so far|left out, not counted|of the term's weight|term graded|gradingNote|Not graded · left out|hidden by your Show filter/i, file);
});

test("Also use for other classes: each part copies only its own settings, kept apart from what is the class's own", async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 3 });
  let client;
  try { client = await pool.connect(); } catch (_) { await pool.end().catch(() => {}); return t.skip("no test database"); }
  const made = [];
  try {
    const term = (await client.query("SELECT term_id FROM terms WHERE organization_id = 63 ORDER BY term_id LIMIT 1")).rows[0];
    if (!term) return t.skip("no sample term");
    const termId = Number(term.term_id);
    for (const name of ["ZZ apply source", "ZZ apply empty", "ZZ apply has"]) made.push(Number((await client.query("INSERT INTO classes (class_name, organization_id) VALUES ($1, 63) RETURNING class_id", [name])).rows[0].class_id));
    const [source, empty, has] = made;
    const part = require("../utils/applyReportPart");
    const copy = (over) => part.apply(pool, { part: "promotion", organizationId: 63, termId, sourceClassId: source, classIds: [empty], ...over });

    // Promotion: the cut-off and its basis only; the class they move up to stays the destination's own.
    assert.match((await copy({})).error, /no cut-off/);
    await client.query("INSERT INTO status_settings (organization_id, class_id, term_id, cut_off_point, promotion_basis, promoted_class) VALUES (63,$1,$4,55,'total_score',$2), (63,$3,$4,40,'percentage',$1)", [source, empty, has, termId]);
    await client.query("DELETE FROM status_settings WHERE organization_id = 63 AND term_id = $1 AND class_id = $2", [termId, empty]);
    let out = await copy({ classIds: [empty, has] });
    assert.deepEqual(out.applied, [empty]);
    assert.equal(out.skipped.has, 1, "a class that has a rule is only changed when ticked on purpose");
    const row = (id) => client.query("SELECT cut_off_point, promotion_basis, promoted_class, activate_promotion FROM status_settings WHERE organization_id = 63 AND term_id = $1 AND class_id = $2", [termId, id]).then((r) => r.rows[0]);
    assert.deepEqual([Number((await row(empty)).cut_off_point), (await row(empty)).promotion_basis, (await row(empty)).promoted_class, (await row(empty)).activate_promotion], [55, "total_score", null, false]);
    assert.equal(Number((await row(has)).cut_off_point), 40);
    out = await copy({ classIds: [has], confirmed: [has] });
    assert.deepEqual(out.applied, [has]);
    assert.deepEqual([Number((await row(has)).cut_off_point), Number((await row(has)).promoted_class)], [55, source], "ticked on purpose: the cut-off follows, the class it moves up to stays");

    // Grade scale: the bands, replacing the destination's own once ticked.
    await client.query("INSERT INTO score_remarks (organization_id, class_id, remark, from_percentage, to_percentage, term_id, grade_label) VALUES (63,$1,'Great',50,100,$2,'P'), (63,$1,'Weak',0,49,$2,'F'), (63,$3,'old',0,100,$2,'Z')", [source, termId, has]);
    out = await part.apply(pool, { part: "grades", organizationId: 63, termId, sourceClassId: source, classIds: [empty, has] });
    assert.deepEqual(out.applied, [empty]);
    assert.deepEqual((await client.query("SELECT grade_label FROM score_remarks WHERE organization_id = 63 AND class_id = $1 AND term_id = $2 ORDER BY from_percentage", [empty, termId])).rows.map((r) => r.grade_label), ["F", "P"]);
    assert.deepEqual((await client.query("SELECT grade_label FROM score_remarks WHERE class_id = $1 AND term_id = $2", [has, termId])).rows.map((r) => r.grade_label), ["Z"], "an existing scale is not replaced silently");
    out = await part.apply(pool, { part: "grades", organizationId: 63, termId, sourceClassId: source, classIds: [has], confirmed: [has] });
    assert.deepEqual((await client.query("SELECT grade_label FROM score_remarks WHERE class_id = $1 AND term_id = $2 ORDER BY from_percentage", [has, termId])).rows.map((r) => r.grade_label), ["F", "P"]);

    // What prints: the columns and sections, never the class's own ticked assessments or remark types.
    await client.query("INSERT INTO report_settings (organization_id, class_id, term_id, display_settings) VALUES (63,$1,$3,$4::jsonb), (63,$2,$3,$5::jsonb)",
      [source, empty, termId, JSON.stringify({ columns: { examsScore: false, classScore_items: { Q1: false } }, sections: { gpa: true, overall: false, classroomRemarkTypes: ["conduct"] } }), JSON.stringify({ sections: { classroomRemarkTypes: ["teacher"] } })]);
    out = await part.apply(pool, { part: "prints", organizationId: 63, termId, sourceClassId: source, classIds: [empty] });
    assert.deepEqual(out.applied, [empty]);
    const ds = (await client.query("SELECT display_settings FROM report_settings WHERE organization_id = 63 AND class_id = $1 AND term_id = $2", [empty, termId])).rows[0].display_settings;
    assert.equal(ds.columns.examsScore, false);
    assert.equal(ds.columns.classScore_items, undefined, "the source's assessment ticks are its own");
    assert.deepEqual([ds.sections.gpa, ds.sections.overall], [true, false]);
    assert.deepEqual(ds.sections.classroomRemarkTypes, ["teacher"], "the destination keeps its own remark types");

    // Refused: another school's class or term, forged and empty ids, and a teacher outside their own classes.
    const foreign = (await client.query("SELECT class_id FROM classes WHERE organization_id <> 63 LIMIT 1")).rows[0];
    for (const bad of [[foreign && foreign.class_id], [99999999], ["abc"], [-1], ["0x9"], []]) {
      assert.ok((await copy({ classIds: bad })).error, JSON.stringify(bad));
    }
    assert.ok((await copy({ classIds: [source] })).error, "the class itself is never a destination");
    assert.match((await part.apply(pool, { part: "grades", organizationId: 63, termId: 999999999, sourceClassId: source, classIds: [empty] })).error, /term/);
    assert.ok((await copy({ part: "nope" })).error);
    assert.ok((await copy({ organizationId: 999999 })).error, "another school's id never reaches these classes");
    assert.match((await copy({ allowed: new Set([source]) })).error, /own classes/, "a teacher between their own classes only");
    assert.match((await copy({ allowed: new Set([empty]) })).error, /own classes/, "and not from a class that is not theirs");
    assert.deepEqual((await part.targets(pool, { part: "grades", organizationId: 63, termId, sourceClassId: source, allowed: new Set([source, empty]) })).classes.map((c) => c.id), [empty], "the picker offers a teacher only their own classes");
    assert.equal(part.message({ applied: [1, 2, 3, 4], skipped: { has: 0, locked: 0 } }, "grades"), "Applied to 4 classes.");
  } finally {
    await client.query("DELETE FROM status_settings WHERE organization_id = 63 AND class_id = ANY($1::int[])", [made]);
    await client.query("DELETE FROM score_remarks WHERE organization_id = 63 AND class_id = ANY($1::int[])", [made]);
    await client.query("DELETE FROM report_settings WHERE organization_id = 63 AND class_id = ANY($1::int[])", [made]);
    await client.query("DELETE FROM classes WHERE organization_id = 63 AND class_id = ANY($1::int[])", [made]);
    client.release();
    await pool.end();
  }
});

test("Scores list: an arrow for every category, the weight beside each assessment, the totals and a pencil, tiny switches", () => {
  const view = read("views/print/reportSettings.ejs");
  assert.match(view, /class="rs-cat__arrow" aria-expanded=/);
  assert.match(view, /aria-label="Edit \$\{dsEsc\(a\.title\)\}"/);
  assert.match(view, /Weight \$\{dsEsc\(a\.weight\)\}/);
  assert.match(view, /id="rsGrandTotal"/);
  assert.match(view, /\/print\/classAssessments\?classId=/);
  assert.match(view, /\/common\/modifyAssessment\?groupId=/);
  assert.match(view, /rs-cat-open/, "open categories are remembered for the tab");
  assert.doesNotMatch(view, /ds-master-off-banner|No assessments in this category this term/);
  // Every on / off setting is a switch drawn on the checkbox itself: same inputs, 18x10 track, 6px knob, 120ms.
  assert.match(view, /input\[type="checkbox"\]:not\(\.ds-paygira-apply-class\)[^{]*\{\s*-webkit-appearance: none; appearance: none;[^}]*width: 18px; height: 10px/);
  assert.match(view, /width: 6px; height: 6px; border-radius: 50%/);
  assert.match(view, /transition: background-color 120ms ease/);
  assert.match(view, /prefers-reduced-motion: reduce/);
  assert.match(view, /html\[data-appearance="dark"\] #advancedDsAccordion #advancedDsPanel input\[type="checkbox"\]/);
  assert.match(read("routes/printRoute.js"), /get\('\/classAssessments', isAuthenticated, canManageReports/);
});

test("Scores list: weights as typed, ranges where subjects differ, no check on the total", () => {
  const view = read("views/print/reportSettings.ejs");
  const helpers = view.slice(view.indexOf("    const rsNum = "), view.indexOf("    const rsWeights = {};"));
  const from = view.slice(view.indexOf("    function rsFromRows("), view.indexOf("    function buildMasterGroupHtml("));
  assert.ok(helpers.includes("rsRange") && from.includes("perSubject"));
  const code = (helpers + from).replace(/^\s*\/\/.*$/gm, "");
  const run = vm.runInNewContext(`const RS_CATS = [['classScore'], ['examsScore'], ['otherScore']];\n${code}\n({ rsFromRows, rsRange })`, {});
  assert.equal(run.rsRange([15, 15]), "15");
  assert.equal(run.rsRange([10, 20]), "10–20");
  assert.equal(run.rsRange([]), "");
  const row = (s, t, c, w, m = 10, e = true, g = 1) => ({ g, s, sn: "S" + s, t, c, w, m, e });
  const out = run.rsFromRows([
    row(1, "Quiz 1", "Class Assessment", 15), row(1, "Quiz 2", "Class Assessment", 15), row(1, "Exam", "Exams Assessment", 40),
    row(2, "Quiz 1", "Class Assessment", 15), row(2, "Quiz 2", "Class Assessment", 15), row(2, "Exam", "Exams Assessment", 40),
  ]);
  assert.deepEqual([out.totals.classScore, out.totals.examsScore, out.grand], ["30", "40", "70"], "the school's weights, not rescaled to 100");
  assert.equal(out.items.classScore.find((i) => i.title === "Quiz 1").weight, "15");
  const mixed = run.rsFromRows([row(1, "Exam", "Exams Assessment", 40, 100), row(2, "Exam", "Exams Assessment", 60, 100, false)]);
  assert.equal(mixed.items.examsScore[0].weight, "40–60");
  assert.equal(mixed.items.examsScore[0].edit, true, "the pencil needs one subject the person may edit");
  assert.equal(run.rsFromRows([row(1, "Only", "Other", 7, 10, false)]).items.otherScore[0].edit, false, "no pencil without the right to edit");
  assert.equal(run.rsFromRows([{ g: 1, s: 1, sn: "", t: "Yes / No", c: "Class Assessment", w: 0, m: 0, e: true }]).grand, "", "an assessment with no weight adds nothing");
});

test("classAssessments gives a class's own assessments with their weights, never another school's", async (t) => {
  if (!/127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "")) return t.skip("needs the local test database (:55432)");
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 2 });
  try {
    const found = (await pool.query("SELECT class_id, term_id, organization_id FROM assessments GROUP BY 1, 2, 3 ORDER BY COUNT(*) DESC LIMIT 1")).rows[0];
    if (!found) { await pool.end(); return t.skip("no assessments"); }
    const controller = require("../controllers/printController")(pool);
    const reply = async (query, organizationId) => {
      let status = 200; let body;
      const res = { status(code) { status = code; return this; }, json(value) { body = value; return this; } };
      await controller.classAssessments({ query, session: { organizationId, userId: 240, user: { user_id: 240, account_type: "Manager" }, userRole: "Manager", accountType: "Manager" } }, res);
      return { status, body };
    };
    const own = await reply({ classId: found.class_id, termId: found.term_id }, found.organization_id);
    assert.equal(own.status, 200);
    assert.ok(own.body.rows.length > 0 && own.body.rows.every((r) => "g" in r && "w" in r && "m" in r && "e" in r));
    const other = await reply({ classId: found.class_id, termId: found.term_id }, 999999);
    assert.deepEqual(other.body.rows, [], "another school's id sees nothing of this class");
    assert.equal((await reply({ classId: "abc", termId: 1 }, 63)).status, 400);
  } finally { await pool.end().catch(() => {}); }
});
