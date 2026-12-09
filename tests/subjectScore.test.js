const test = require("node:test");
const assert = require("node:assert/strict");
const subjectScore = require("../utils/subjectScore");
const reportSnapshots = require("../utils/reportSnapshots");
const fs = require("node:fs");
const path = require("node:path");

// A subject with weights 15, 15, 15 and 40: out of 85, whatever the school's other subjects add up to.
const GRADE6 = [
  { assessment_id: 1, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 2, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 3, max_score: 20, weight: 15, category: "Class Assessment" },
  { assessment_id: 4, max_score: 100, weight: 40, category: "Exams Assessment" },
];
const run = (scores, assessments = GRADE6, base = null) =>
  subjectScore.compute({
    assessments,
    scoreFor: (a) => (a.assessment_id in scores ? scores[a.assessment_id] : null),
    base,
    categoryOf: (a) => (a.category === "Class Assessment" ? "class" : "exams"),
  });
const r2 = (n) => Number(n.toFixed(2));

test("a subject is out of the sum of the school's weights, used exactly as typed", () => {
  const full = run({ 1: 20, 2: 20, 3: 20, 4: 100 });
  assert.equal(full.maxScore, 85);
  assert.equal(full.score, 85);
  assert.equal(full.percent, 100);
  const aguilar = run({ 1: 11, 2: 11, 3: 13, 4: 55 });
  assert.equal(r2(aguilar.score), r2(15 * 0.55 + 15 * 0.55 + 15 * 0.65 + 40 * 0.55));
  assert.equal(aguilar.maxScore, 85);
  assert.equal(aguilar.percent, 56.76);
  // 50 / 50 is out of 100, 60 is out of 60, 150 is out of 150, 250 is out of 250: nothing is rescaled.
  const two = [{ assessment_id: 1, max_score: 10, weight: 50, category: "Class Assessment" }, { assessment_id: 2, max_score: 10, weight: 50, category: "Exams Assessment" }];
  const half = run({ 1: 10, 2: 5 }, two);
  assert.equal(half.score, 75);
  assert.equal(half.maxScore, 100);
  assert.equal(run({ 1: 10, 2: 5 }, [{ ...two[0], weight: 20 }, { ...two[1], weight: 40 }]).maxScore, 60);
  assert.equal(run({ 1: 10, 2: 5 }, [{ ...two[0], weight: 70 }, { ...two[1], weight: 80 }]).maxScore, 150);
  assert.equal(run({ 1: 10, 2: 5 }, [{ ...two[0], weight: 100 }, { ...two[1], weight: 150 }]).maxScore, 250);
});

test("a category also carries the raw marks earned in it, and changes nothing else", () => {
  const list = [
    { assessment_id: 1, max_score: 20, weight: 10, category: "Class Assessment" },
    { assessment_id: 2, max_score: 20, weight: 10, category: "Class Assessment" },
    { assessment_id: 3, max_score: 20, weight: 10, category: "Class Assessment" },
    { assessment_id: 4, max_score: 20, weight: 10, category: "Class Assessment" },
    { assessment_id: 5, max_score: 100, weight: 50, category: "Exams Assessment" },
  ];
  const result = run({ 1: 20, 2: 20, 3: 20, 4: 15, 5: 90 }, list);
  assert.deepEqual([result.categories.class.rawEarned, result.categories.class.rawMax], [75, 80]);
  assert.deepEqual([result.categories.exams.rawEarned, result.categories.exams.rawMax], [90, 100]);
  assert.equal(result.categories.exams.score, 45);
  assert.equal(result.score, 82.5);
  assert.equal(result.maxScore, 90);
});

test("a category's own score is out of that category's own total weight", () => {
  const two = [{ assessment_id: 1, max_score: 10, weight: 50, category: "Class Assessment" }, { assessment_id: 2, max_score: 10, weight: 50, category: "Exams Assessment" }];
  const result = run({ 1: 8, 2: 6 }, two);
  assert.deepEqual([result.categories.class.score, result.categories.class.max], [40, 50]);
  assert.deepEqual([result.categories.exams.score, result.categories.exams.max], [30, 50]);
  assert.equal(result.score, 70);
  assert.equal(result.maxScore, 100);
  // The grade-6 subject: Class Score out of 45, Exam Score out of 40, subject out of 85, and they add up.
  const g = run({ 1: 11, 2: 11, 3: 13, 4: 55 });
  assert.equal(g.categories.class.max, 45);
  assert.equal(g.categories.exams.max, 40);
  assert.equal(r2(g.categories.class.score + g.categories.exams.score), r2(g.score));
  // Which categories a card shows never changes the subject score.
  const onlyClass = run({ 1: 11, 2: 11, 3: 13, 4: 55 }, GRADE6.slice(0, 3));
  assert.notEqual(onlyClass.maxScore, g.maxScore);
  assert.equal(g.score, run({ 1: 11, 2: 11, 3: 13, 4: 55 }).score);
});

test("perfect scores are the whole maximum and zeros are 0, never blank", () => {
  assert.equal(run({ 1: 20, 2: 20, 3: 20, 4: 100 }).percent, 100);
  const zero = run({ 1: 0, 2: 0, 3: 0, 4: 0 });
  assert.equal(zero.percent, 0);
  assert.equal(zero.hasScores, true);
});

test("a blank assessment adds 0 and its weight stays in what the subject is out of", () => {
  const partial = run({ 1: 20, 2: 20, 3: 20 }); // midterm blank
  assert.equal(partial.score, 45);
  assert.equal(partial.maxScore, 85);
  assert.equal(partial.percent, 52.94);
  assert.equal(partial.ungradedCount, 1);
  assert.equal(partial.categories.exams.hasScores, false);
  assert.equal(partial.categories.exams.max, 40);
  // An explicit 0 is the same 0.
  assert.equal(run({ 1: 20, 2: 20, 3: 20, 4: 0 }).score, 45);
  // "" and null are blank too.
  assert.equal(run({ 1: "", 2: null, 3: "  ", 4: 50 }).score, 20);
});

// A blank stays blank until its deadline; after it, it is a graded 0 (the deadline is the assessment's own).
const NOW = new Date("2027-03-10T12:00:00Z");
const DAY = 24 * 3600 * 1000;
const withDeadline = (end, extra = {}) => GRADE6.map((a) => ({ ...a, edit_window_end: end, ...extra }));
const runAt = (scores, assessments, now = NOW, extra = {}) =>
  subjectScore.compute({
    assessments, now, ...extra,
    scoreFor: (a) => (a.assessment_id in scores ? scores[a.assessment_id] : null),
    categoryOf: (a) => (a.category === "Class Assessment" ? "class" : "exams"),
  });

test("before the deadline a blank stays blank: nothing graded, no percentage", () => {
  const open = withDeadline(new Date(NOW.getTime() + DAY));
  const result = runAt({}, open);
  assert.equal(result.hasScores, false);
  assert.equal(result.percent, null);
  assert.equal(result.gradedCount, 0);
  assert.equal(result.maxScore, 85);
  assert.equal(result.categories.exams.hasScores, false);
  // One entered score, the others blank and still open: only the entered one is graded.
  const some = runAt({ 1: 20 }, open);
  assert.equal(some.gradedCount, 1);
  assert.equal(some.score, 15);
});

test("after the deadline a blank is a graded 0 and everything follows it", () => {
  const closed = withDeadline(new Date(NOW.getTime() - DAY));
  const none = runAt({}, closed);
  assert.equal(none.hasScores, true);
  assert.equal(none.percent, 0);
  assert.equal(none.score, 0);
  assert.equal(none.maxScore, 85, "the maximum never changes");
  assert.equal(none.gradedCount, 4);
  assert.equal(none.autoZeroCount, 4);
  assert.deepEqual([none.categories.exams.score, none.categories.exams.max, none.categories.exams.hasScores], [0, 40, true]);
  assert.deepEqual([none.categories.class.score, none.categories.class.max, none.categories.class.hasScores], [0, 45, true]);
  // An entered score always wins; only the blank one counts as 0.
  const mixed = runAt({ 1: 20, 2: 20, 3: 20 }, closed);
  assert.equal(mixed.score, 45);
  assert.equal(mixed.gradedCount, 4);
  assert.equal(mixed.autoZeroCount, 1);
  assert.equal(mixed.percent, 52.94);
  assert.equal(runAt({ 1: 20, 2: 20, 3: 20, 4: 100 }, closed).autoZeroCount, 0);
  // The overall follows: a student with all of it blank is 0 out of the maximum, not left out.
  const overall = subjectScore.overall([{ hasScores: none.hasScores, score: none.score, max: none.maxScore }, { hasScores: true, score: 85, max: 85 }]);
  assert.equal(overall.possible, 170);
  assert.equal(overall.earned, 85);
  assert.equal(overall.percent, 50);
  assert.equal(overall.count, 2);
});

test("no deadline never closes; a late cut-off keeps it open; autoZero false and a database flag are respected", () => {
  assert.equal(runAt({}, GRADE6).hasScores, false, "no edit_window_end: blank stays blank");
  assert.equal(runAt({}, withDeadline(null)).hasScores, false);
  const past = new Date(NOW.getTime() - DAY);
  // Accept late until: closed only when the later of the two has passed (like the test's own "still open").
  assert.equal(runAt({}, withDeadline(past, { late_until: new Date(NOW.getTime() + DAY) })).hasScores, false);
  assert.equal(runAt({}, withDeadline(past, { late_until: new Date(NOW.getTime() - 3600000) })).hasScores, true);
  assert.equal(runAt({}, withDeadline(past.toISOString())).hasScores, true, "dates as text work");
  assert.equal(runAt({}, withDeadline(past), NOW, { autoZero: false }).hasScores, false, "a subject the student doesn't take");
  assert.equal(runAt({}, GRADE6.map((a) => ({ ...a, closed: true }))).percent, 0, "closed worked out by the database");
  assert.equal(runAt({}, withDeadline(past, { closed: false })).hasScores, false, "the database's answer wins");
  assert.equal(subjectScore.isClosed({ edit_window_end: past }, NOW), true);
  assert.equal(subjectScore.isClosed({ edit_window_end: null }, NOW), false);
  assert.equal(subjectScore.isClosed(null, NOW), false);
});

test("nothing graded means no score, never 0, NaN or Infinity, but the maximum is known", () => {
  const none = run({});
  assert.equal(none.hasScores, false);
  assert.equal(none.percent, null);
  assert.equal(none.maxScore, 85);
  assert.equal(subjectScore.compute({ assessments: [], scoreFor: () => 5 }).percent, null);
  assert.equal(run({ 1: 5 }, [{ assessment_id: 1, max_score: 0, weight: 1 }]).percent, null);
  assert.equal(run({ 1: "abc" }, [{ assessment_id: 1, max_score: 10, weight: 1 }]).percent, null);
});

test("without weights each assessment counts by its points", () => {
  const unweighted = [
    { assessment_id: 1, max_score: 20, weight: 0 },
    { assessment_id: 2, max_score: 80, weight: 0 },
  ];
  assert.equal(run({ 1: 10, 2: 40 }, unweighted).percent, 50);
  assert.equal(run({ 1: 10, 2: 40 }, unweighted).maxScore, 100);
  assert.equal(run({ 1: 20, 2: 0 }, unweighted).score, 20);
});

test("only a school's own 'Each subject out of N' writes a subject out of another number", () => {
  const on100 = run({ 1: 11, 2: 11, 3: 13, 4: 55 }, GRADE6, 100);
  assert.equal(on100.maxScore, 100);
  assert.equal(on100.percent, run({ 1: 11, 2: 11, 3: 13, 4: 55 }).percent);
  assert.equal(on100.categories.class.max + on100.categories.exams.max, 85, "categories keep their own total weights");
  assert.throws(() => run({ 1: 1 }, GRADE6, 0), RangeError);
});

test("rounding is half up once, on the final percentage", () => {
  const a = [{ assessment_id: 1, max_score: 200, weight: 1 }];
  assert.equal(run({ 1: 179.99 }, a).percent, 90);
  assert.equal(run({ 1: 0.01 }, a).percent, 0.01);
  assert.equal(run({ 1: 0.005 }, a).percent, 0);
  assert.equal(run({ 1: 0.015 }, a).percent, 0.01);
});

test("the overall is every subject's score over every subject's maximum", () => {
  // 15 subjects each out of 100: out of 1,500.
  const fifteen = Array.from({ length: 15 }, () => ({ hasScores: true, score: 100, max: 100 }));
  const all = subjectScore.overall(fifteen);
  assert.equal(all.possible, 1500);
  assert.equal(all.earned, 1500);
  assert.equal(all.percent, 100);
  // A subject with nothing entered adds its maximum to what it is out of; one with no assessments adds nothing.
  const mixed = subjectScore.overall([{ hasScores: true, score: 85, max: 85 }, { hasScores: false, score: null, max: 100 }, { hasScores: false, score: null, max: 0 }]);
  assert.equal(mixed.possible, 185);
  assert.equal(mixed.percent, 45.95);
  assert.equal(subjectScore.overall([]).percent, null);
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
    assert.ok(Number.isFinite(result.maxScore) && Number.isFinite(result.score) && result.score <= result.maxScore + 1e-9, JSON.stringify({ list, scores, result }));
    if (result.hasScores) assert.ok(Number.isFinite(result.percent) && result.percent >= 0 && result.percent <= 100, JSON.stringify({ list, scores, result }));
    else assert.equal(result.percent, null);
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

test("the gradebook shows the school's own weight and what the subject is out of, with no rule text", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.doesNotMatch(read("public/js/gradebookFlow.js"), /gb-hidden-note|still count/);
  assert.doesNotMatch(read("views/partials/gradebookTools.ejs"), /gb-hidden-note/);
  const view = read("views/common/assessment.ejs");
  assert.doesNotMatch(view, /Not graded · left out|of the term graded|graded only|gb-hidden-note|gb-basis/);
  assert.match(view, /out of <%= Number\(\(locals\.subjectOutOf/);
  assert.match(view, /Weight <%= Number\(assessment\.weight\) %>|'· Weight ' \+ Number\(assessment\.weight\)/);
});
