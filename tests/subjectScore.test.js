const test = require("node:test");
const assert = require("node:assert/strict");
const subjectScore = require("../utils/subjectScore");
const { calculateUniformSubjectScores } = require("../utils/uniformSubjectScaling");
const reportSnapshots = require("../utils/reportSnapshots");
const fs = require("node:fs");
const path = require("node:path");

// Grade 6 Mathematics from the audit: Quiz 1, Homework 1, Quiz 2 (class, 15 each) and Midterm (exam, 40).
const GRADE6 = [
  { assessment_id: 1, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 2, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 3, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 4, max_score: 100, weight: 40, category: "Exams Assessment" },
];
const run = (scores, assessments = GRADE6, base = 100) =>
  subjectScore.compute({
    assessments,
    scoreFor: (a) => (a.assessment_id in scores ? scores[a.assessment_id] : null),
    base,
    categoryOf: (a) => (a.category === "Class Assessment" ? "class" : "exams"),
  });

test("the audit's students get the weighted score, the same everywhere", () => {
  const aguilar = run({ 1: 11, 2: 11, 3: 13, 4: 55 });
  assert.equal(aguilar.percent, 56.76);
  const stone = run({ 1: 20, 2: 19, 3: 19, 4: 89 });
  assert.equal(stone.percent, 93.06);
  // The report card's Class Score and Exam Score are the parts of that same score (52.94 and 47.06 at most).
  assert.equal(Number((aguilar.categoryScores.class + aguilar.categoryScores.exams).toFixed(2)), 56.76);
  assert.equal(Number(run({ 1: 20, 2: 20, 3: 20, 4: 100 }).categoryScores.class.toFixed(2)), 52.94);
  assert.equal(Number(run({ 1: 20, 2: 20, 3: 20, 4: 100 }).categoryScores.exams.toFixed(2)), 47.06);
  // The old function the report card used gives the same number.
  const old = calculateUniformSubjectScores(GRADE6, (a) => ({ 1: 11, 2: 11, 3: 13, 4: 55 })[a.assessment_id], 100, () => "x");
  assert.equal(old.totalScore, aguilar.score);
});

test("perfect scores are 100 and zeros are 0, never blank", () => {
  assert.equal(run({ 1: 20, 2: 20, 3: 20, 4: 100 }).percent, 100);
  const zero = run({ 1: 0, 2: 0, 3: 0, 4: 0 });
  assert.equal(zero.percent, 0);
  assert.equal(zero.hasScores, true);
});

test("a blank assessment is not graded yet: left out of the score and of the weights", () => {
  const partial = run({ 1: 20, 2: 20, 3: 20 }); // midterm blank
  assert.equal(partial.percent, 100);
  assert.equal(partial.gradedShare, 52.94);
  assert.equal(partial.ungradedCount, 1);
  assert.match(subjectScore.basisNote(partial), /Based on 52\.9% of the term's assessments graded/);
  // An explicit 0 counts as 0.
  const withZero = run({ 1: 20, 2: 20, 3: 20, 4: 0 });
  assert.equal(withZero.percent, 52.94);
  assert.equal(subjectScore.basisNote(withZero), "");
  // "" and null are blank too.
  assert.equal(run({ 1: "", 2: null, 3: "  ", 4: 50 }).percent, 50);
});

test("nothing graded means no score, never 0, NaN or Infinity", () => {
  const none = run({});
  assert.equal(none.hasScores, false);
  assert.equal(none.percent, null);
  assert.equal(none.gradedShare, 0);
  assert.equal(subjectScore.compute({ assessments: [], scoreFor: () => 5 }).percent, null);
  assert.equal(run({ 1: 5 }, [{ assessment_id: 1, max_score: 0, weight: 1 }]).percent, null);
  assert.equal(run({ 1: "abc" }, [{ assessment_id: 1, max_score: 10, weight: 1 }]).percent, null);
});

test("weights are relative, and without weights each counts by its points", () => {
  const scores = { 1: 10, 2: 10, 3: 10, 4: 100 };
  const doubled = GRADE6.map((a) => ({ ...a, weight: a.weight * 2 }));
  assert.equal(run(scores).percent, run(scores, doubled).percent);
  const unweighted = [
    { assessment_id: 1, max_score: 20, weight: 0 },
    { assessment_id: 2, max_score: 80, weight: 0 },
  ];
  assert.equal(run({ 1: 10, 2: 40 }, unweighted).percent, 50);
  assert.equal(run({ 1: 20, 2: 0 }, unweighted).percent, 20);
});

test("a score above full marks never lifts the subject above 100", () => {
  assert.equal(run({ 1: 25, 2: 25, 3: 25, 4: 120 }).percent, 100);
  assert.ok(run({ 1: 25, 2: 25, 3: 25, 4: 120 }).score <= 100);
});

test("rounding is half up once, on the final percentage", () => {
  const a = [{ assessment_id: 1, max_score: 200, weight: 1 }];
  assert.equal(run({ 1: 179.99 }, a).percent, 90);
  assert.equal(run({ 1: 0.01 }, a).percent, 0.01);
  assert.equal(run({ 1: 0.005 }, a).percent, 0);
  assert.equal(run({ 1: 0.015 }, a).percent, 0.01);
});

test("the score on another base is the same percentage", () => {
  const on100 = run({ 1: 11, 2: 11, 3: 13, 4: 55 });
  const on50 = run({ 1: 11, 2: 11, 3: 13, 4: 55 }, GRADE6, 50);
  assert.equal(on50.percent, on100.percent);
  assert.equal(Number(on50.score.toFixed(2)), 28.38);
});

test("property: any pattern of blanks, zeros and scores stays in range and finite", () => {
  let seed = 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let n = 0; n < 2000; n++) {
    const count = 1 + Math.floor(rand() * 8);
    const list = Array.from({ length: count }, (_, i) => ({ assessment_id: i, max_score: Math.round(rand() * 100) || 10, weight: rand() < 0.2 ? 0 : Math.round(rand() * 50) }));
    const scores = {};
    list.forEach((a) => { const r = rand(); if (r < 0.3) return; scores[a.assessment_id] = r < 0.4 ? 0 : Math.round(rand() * a.max_score * 1.2 * 100) / 100; });
    const result = subjectScore.compute({ assessments: list, scoreFor: (a) => (a.assessment_id in scores ? scores[a.assessment_id] : null) });
    if (result.hasScores) {
      assert.ok(Number.isFinite(result.percent) && result.percent >= 0 && result.percent <= 100, JSON.stringify({ list, scores, result }));
      assert.ok(result.gradedShare > 0 && result.gradedShare <= 100);
    } else {
      assert.equal(result.percent, null);
    }
  }
});

test("places: highest first, equal percentages share one, nobody ungraded has one", () => {
  const places = subjectScore.rank([{ id: 1, percent: 80 }, { id: 2, percent: 90 }, { id: 3, percent: 80 }, { id: 4, percent: null }, { id: 5, percent: 70 }]);
  assert.deepEqual([...places.entries()].sort((a, b) => a[0] - b[0]), [[1, 2], [2, 1], [3, 2], [5, 4]]);
});

test("the gradebook, the report card and the stored totals all use the one formula", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(read("controllers/commonController.js"), /subjectScore\.compute|subjectScore"\)\.compute/);
  assert.match(read("controllers/printController.js"), /subjectScore\.compute/);
  assert.match(read("utils/subjectScoreStore.js"), /subjectScore\.compute/);
  assert.match(read("controllers/studentController.js"), /subjectScoreFormula\.compute/);
  // No second raw-sum percentage left in the writers of stored totals.
  assert.doesNotMatch(read("controllers/commonController.js"), /ROUND\(SUM\(ar\.score\) \* 100/);
});

test("a posted card keeps what it printed, and says when a fresh calculation differs", () => {
  const student = {
    totalScoreSum: 68.5, overallPercentage: "68.50", positionInClass: "3rd / 30 students", promotionStatus: "Promoted",
    subjects: [{ subject_id: 7, subject_name: "Science", totalScore: "68.50", totalPercentage: "68.50 %", grade: "D", position: "18th", classAssessmentScore: "44.10", examsAssessmentScore: "24.40" }],
  };
  const kept = JSON.parse(JSON.stringify(reportSnapshots.extract(student)));
  const later = JSON.parse(JSON.stringify(student));
  later.overallPercentage = "84.10";
  later.subjects[0].totalScore = "84.10";
  later.subjects[0].grade = "B";
  assert.equal(reportSnapshots.differs(reportSnapshots.extract(later), kept), true);
  assert.equal(reportSnapshots.differs(reportSnapshots.extract(student), kept), false);
  reportSnapshots.apply(later, kept);
  assert.deepEqual(reportSnapshots.extract(later), reportSnapshots.extract(student));
  assert.equal(later.subjects[0].grade, "D");
});

test("a capture token works only for its own school, class and term", () => {
  const token = reportSnapshots.begin({ organizationId: 1, classId: 2, termId: 3, studentIds: [10] });
  assert.ok(reportSnapshots.captureFor(token, { organizationId: 1, classId: 2, termId: 3 }));
  assert.equal(reportSnapshots.captureFor(token, { organizationId: 9, classId: 2, termId: 3 }), null);
  assert.equal(reportSnapshots.captureFor("nope", { organizationId: 1, classId: 2, termId: 3 }), null);
  reportSnapshots.finish(token);
  assert.equal(reportSnapshots.captureFor(token, { organizationId: 1, classId: 2, termId: 3 }), null);
});

test("every assessment that feeds a total has a column, or says it is hidden", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(read("public/js/gradebookFlow.js"), /gb-hidden-note/);
  assert.match(read("views/partials/gradebookTools.ejs"), /id="gb-hidden-note"/);
  const view = read("views/common/assessment.ejs");
  assert.match(view, /Not graded · left out/);
  assert.match(view, /Based on <%= Number\(_how\.gradedShare\.toFixed\(1\)\) %>% of the term graded/);
  assert.match(view, /not in the total until saved/i);
});
