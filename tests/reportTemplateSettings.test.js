// A report template follows Report Settings › What prints for the figures it shows (the layout itself is the
// school's own): attendance, by hand, promotion, overall, columns, grade key, GPA, forms, remarks.
const test = require("node:test");
const assert = require("node:assert/strict");
const tpl = require("../utils/reportTemplate");

const base = (sections = {}, columns = {}, extra = {}) => ({
  locals: { orgName: "Oak", activatePromotion: true, scoreRemarks: [{ gradeLabel: "A", fromPercentage: 90, toPercentage: 100, remark: "Excellent" }], displaySettings: { sections, columns }, ...extra },
  date: (v) => v || "", classSize: 3,
});
const student = {
  student_id: 1, first_name: "Ann", last_name: "Lee", attendance: { presentDays: 45, totalDays: 50 },
  manualAttendancePresentDays: null, overallPercentage: "72.50", totalScoreSum: 580, totalMaxScoreSum: 800, totalGradeNumericScore: 12,
  promotionStatus: "Promoted", promotionClass: "Grade 7", gpa: 3.25,
  customSections: [{ name: "Effort", rows: [{ label: "Level", value: "High" }] }],
  formAnswers: [{ name: "Reading", rows: [{ label: "Letters from", value: "A to M" }] }],
  choiceResults: [{ subject: "Art", title: "Final", choice: "Yes" }],
};
const sub = { subject_name: "Math", classAssessmentScore: "40", examsAssessmentScore: "50", otherAssessmentScore: "5", totalScore: "95", scaledScore: "95 / 100", totalPercentage: "95.00", grade: "A", position: "1st", remarks: "Excellent" };
const get = (token, ctx, s = student, subject = null) => tpl.__resolve(token, ctx, s, subject, 1);

test("attendance follows the class: counted, by hand, or off", () => {
  assert.equal(get("attendance.present", base()), "45");
  assert.equal(get("attendance.percent", base()), "90%");
  const off = base({ attendance: false });
  for (const k of ["present", "total", "percent", "absent"]) assert.equal(get("attendance." + k, off), "", k);
  // By hand: the number typed for the student out of the class's School days; nothing is counted.
  const hand = base({ turnOffAutoAttendance: true, manualAttendanceOutOf: 60 });
  assert.equal(get("attendance.present", hand, { ...student, manualAttendancePresentDays: 51 }), "51");
  assert.equal(get("attendance.total", hand), "60");
  assert.equal(get("attendance.percent", hand, { ...student, manualAttendancePresentDays: 51 }), "85%");
  assert.equal(get("attendance.present", hand), "");
  assert.equal(get("attendance.percent", hand), "");
  assert.equal(get("attendance.total", base({ turnOffAutoAttendance: true })), "");
});

test("promotion needs the term's switch and the card's Show promotion result", () => {
  assert.equal(get("student.promotion", base()), "Promoted");
  assert.equal(get("student.promoted_to", base()), "Grade 7");
  assert.equal(get("student.promoted_to", base({ promotion: false })), "");
  assert.equal(get("student.promotion", base({}, {}, { activatePromotion: false })), "");
});

test("overall and its two parts", () => {
  assert.equal(get("student.overall", base()), "72.50 % | 580.00 / 800.00");
  assert.equal(get("student.overall", base({ overallScore: false })), "72.50 %");
  assert.equal(get("student.overall", base({ overallPercent: false })), "580.00 / 800.00");
  assert.equal(get("student.overall", base({ overall: false })), "");
  assert.equal(get("student.average", base({ overall: false })), "");
  assert.equal(get("student.average", base({ overallPercent: false })), "");
  assert.equal(get("student.total_score", base({ overallScore: false })), "");
  assert.equal(get("student.total_max", base({ overall: false })), "");
  assert.equal(get("student.total_score", base()), "580.00");
});

test("subject columns turned off print nothing", () => {
  const all = { class_score: "40", exam_score: "50", other_score: "5", total: "95", scaled: "95 / 100", percentage: "95.00", grade: "A", position: "1st", remark: "Excellent" };
  const keys = { class_score: "classScore", exam_score: "examsScore", other_score: "otherScore", total: "totalScore", scaled: "scaledScore", percentage: "totalPercentage", grade: "grade", position: "position", remark: "remarksCol" };
  for (const [field, value] of Object.entries(all)) {
    assert.equal(get("subject." + field, base(), student, sub), value, field);
    assert.equal(get("subject." + field, base({}, { [keys[field]]: false }), student, sub), "", field + " off");
    assert.equal(get("subject.name", base({}, { [keys[field]]: false }), student, sub), "Math");
  }
});

test("grade key, grade total, choices and forms follow their switches", () => {
  assert.match(get("grades.key", base()), /A \(90 to 100\) = Excellent/);
  assert.equal(get("grades.key", base({ gradeKey: false })), "");
  assert.equal(get("student.grade_total", base()), "");
  assert.equal(get("student.grade_total", base({ gradePresentation: { showNumberTotalOnReport: true } })), 12);
  assert.match(get("choices.all", base()), /Art – Final: Yes/);
  assert.equal(get("choices.all", base({ choiceResults: false })), "");
  assert.match(get("forms.all", base()), /Effort/);
  assert.equal(get("form[Reading].Letters from", base()), "A to M");
  assert.equal(get("form[Effort].Level", base()), "High");
  assert.equal(get("form[Reading].Letters from", base({ customSections: false })), "");
  assert.equal(get("form[Effort].Level", base({ customSections: false })), "");
});

const feeItems = (ctx, s) => tpl.__itemsFor("fee", ctx, s, "{{fee.name}}").map((x) => x.__fee);

test("fees follow on / off, the typed-in mode and a bill still to come", () => {
  const rows = [{ label: "Total billed", value: "100.00" }, { label: "Balance owed", value: "40.00" }];
  const withRows = { ...student, paygiraAutoRows: rows, paygiraManualResolvedFields: [{ label: "Tuition", value: "450" }] };
  const bills = (extra) => base({ paygiraBills: { enabled: true, mode: "auto", auto: { scope: "past" }, ...extra } });
  assert.equal(get("fees.balance_owed", bills(), withRows), "40.00");
  assert.equal(get("fees.total", bills(), withRows), "100.00");
  assert.equal(get("fees.balance_owed", base({ paygiraBills: { enabled: false } }), withRows), "");
  assert.equal(get("fees.total", base({ paygiraBills: { enabled: false } }), withRows), "");
  assert.equal(get("fees.total", bills({ mode: "manual" }), withRows), "450.00");
  assert.equal(get("fees.balance_owed", bills({ mode: "manual" }), withRows), "");
  // A bill still to come: no past figures; a named bill shows its name in the fee rows.
  const future = bills({ auto: { scope: "future", future: { action: "create" } } });
  assert.equal(get("fees.balance_owed", future, withRows), "");
  assert.equal(get("fees.total", future, withRows), "");
  assert.deepEqual(feeItems(future, withRows), []);
  const named = bills({ auto: { scope: "future", future: { action: "custom", billName: "Next term tuition" } } });
  assert.deepEqual(feeItems(named, withRows), [{ name: "Future Bill", amount: "Next term tuition" }]);
});
