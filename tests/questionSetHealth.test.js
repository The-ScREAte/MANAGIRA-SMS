// Question sets named with their subject, and "Approved" meaning complete (feature question_set_complete,
// utils/questionSetHealth.js): the sentence for what is missing, the derived "Needs attention" status, approval refused
// while a question lacks its answer or points, and the same approval going through when the feature is off.
const test = require("node:test");
const assert = require("node:assert/strict");
const features = require("../utils/shards/features");
const health = require("../utils/questionSetHealth");
const { commonController: common } = require("../controllers/commonController");

const realIsOn = features.isOn;
const q = (type, answer, marks, text = "What is 2 + 2?") => ({ question_type: type, answer_key: answer, marks, question_text: text });

test("a set is complete with its answers, points and text; the missing parts are named in plain words", () => {
  assert.equal(health.complete(health.problemsOf([q("single_choice", "B", 2), q("short_text", "", 1), q("essay", null, 5)])), true);
  const missing = health.problemsOf([q("single_choice", "", 2), q("true_false", " ", 1), q("short_text", "x", 0), q("essay", "", 3, "")]);
  assert.equal(missing.needAnswer, 2);
  assert.equal(missing.needPoints, 1);
  assert.equal(missing.needText, 1);
  assert.equal(health.sentence(missing), "2 questions need an answer. 1 question needs points. 1 question needs its text.");
  assert.equal(health.sentence(health.problemsOf([q("multiple_choice", "", 1)])), "1 question needs an answer.");
  assert.equal(health.sentence(health.problemsOf([])), "Add at least one question.");
});

test("an approved set that is incomplete shows as Needs attention; nothing else changes", () => {
  const bad = health.problemsOf([q("single_choice", "", 1)]);
  const good = health.problemsOf([q("single_choice", "A", 1)]);
  assert.equal(health.statusFor("approved", bad), "attention");
  assert.equal(health.statusFor("approved", good), "approved");
  assert.equal(health.statusFor("pending", bad), "pending");
  assert.equal(health.statusFor("rejected", bad), "rejected");
});

test("a set is named with its subject, whatever its stored title is", () => {
  const name = (subject, setTitle, assessmentTitle) => health.displayName({ subject, setTitle, assessmentTitle });
  assert.equal(name("Mathematics", "Quiz 1", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("Mathematics", "Mathematics · Quiz 1", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("Mathematics", "mathematics - Quiz 1", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("Mathematics", "Question Set", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("Mathematics", "", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("Mathematics", "Mathematics", "Quiz 1"), "Mathematics - Quiz 1");
  assert.equal(name("", "Quiz 1", ""), "Quiz 1");
});

function review(role, body, rows, status) {
  const calls = [];
  const db = {
    query: async (sql, params) => {
      calls.push(sql);
      if (/FROM assessment_questions q/.test(sql)) return { rows };
      if (/SELECT created_by/.test(sql)) return { rows: [{ created_by: 1 }] };
      if (/SET review_status = \$1/.test(sql)) return { rows: [{ question_set_id: 5, review_status: status || "approved" }] };
      return { rows: [] };
    },
  };
  const out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  return common.reviewAssessmentQuestionSet({ session: { organizationId: 63, userId: 9, userRole: role }, body: { questionSetId: 5, ...body } }, res, db).then(() => ({ ...out, calls }));
}

test("approval is refused while a question lacks an answer or points, naming what is missing; nothing is changed", async () => {
  features.isOn = (key, o) => (key === "question_set_complete" ? true : realIsOn(key, o));
  try {
    const refused = await review("Manager", { action: "approve" }, [q("single_choice", "", 2), q("true_false", "", 1), q("short_text", "x", 0)]);
    assert.equal(refused.code, 409);
    assert.equal(refused.body.code, "SET_INCOMPLETE");
    assert.match(refused.body.error, /2 questions need an answer\. 1 question needs points\./);
    assert.ok(!refused.calls.some((sql) => /SET review_status = \$1/.test(sql)), "the set was not touched");
    const none = await review("Manager", { action: "approve" }, []);
    assert.equal(none.code, 409);
    assert.match(none.body.error, /Add at least one question/);
    const ok = await review("Manager", { action: "approve" }, [q("single_choice", "B", 2), q("essay", "", 5)]);
    assert.equal(ok.code, 200);
    assert.equal(ok.body.success, true);
    // Rejecting never needs a complete set.
    assert.equal((await review("Manager", { action: "reject" }, [], "rejected")).code, 200);
  } finally { features.isOn = realIsOn; }
});

test("with the feature off an incomplete set is approved as before", async () => {
  features.isOn = (key, o) => (key === "question_set_complete" ? false : realIsOn(key, o));
  try {
    const out = await review("Manager", { action: "approve" }, [q("single_choice", "", 0)]);
    assert.equal(out.code, 200);
  } finally { features.isOn = realIsOn; }
});
