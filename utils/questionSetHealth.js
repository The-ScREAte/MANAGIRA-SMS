"use strict";

// Question sets (feature question_set_complete): a set is named with its subject, and "Approved" means complete.
//
// Complete: at least one question, every question has its text and points, and every choice or true / false
// question has a correct answer (the others are marked by a person, or have free answers). Approval is refused
// while anything is missing, and a saved set that is incomplete is not approved on its own. A set approved before
// this rule that is incomplete is shown as "Needs attention" instead (a derived status: nothing is changed in the
// database, and students keep seeing what they saw).
//
//   problemsOf(questions)  -> { needAnswer, needPoints, needText, noQuestions, count, parts }
//   sentence(problems)     -> "2 questions need an answer. 1 question needs points."
//   statusFor(stored, problems) -> "approved" | "pending" | "rejected" | "attention"
//   displayName({ subject, setTitle, assessmentTitle }) -> "Mathematics - Quiz 1"
const features = require("./shards/features");

const FEATURE = "question_set_complete";
const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });

const NEEDS_ANSWER = new Set(["single_choice", "multiple_choice", "true_false"]);
const clean = (value) => String(value == null ? "" : value).replace(/\s+/g, " ").trim();

function problemsOf(questions) {
  const list = Array.isArray(questions) ? questions : [];
  let needAnswer = 0;
  let needPoints = 0;
  let needText = 0;
  list.forEach((q) => {
    const type = String(q.question_type || q.questionType || "").toLowerCase();
    const answer = q.answer_key !== undefined ? q.answer_key : q.answerKey;
    const marks = Number(q.marks);
    const text = q.question_text !== undefined ? q.question_text : q.questionText;
    if (NEEDS_ANSWER.has(type) && !clean(answer)) needAnswer += 1;
    if (!Number.isFinite(marks) || marks <= 0) needPoints += 1;
    if (!clean(text)) needText += 1;
  });
  const noQuestions = list.length === 0;
  const parts = [];
  if (noQuestions) parts.push("Add at least one question.");
  if (needAnswer) parts.push(`${needAnswer} ${needAnswer === 1 ? "question needs" : "questions need"} an answer.`);
  if (needPoints) parts.push(`${needPoints} ${needPoints === 1 ? "question needs" : "questions need"} points.`);
  if (needText) parts.push(`${needText} ${needText === 1 ? "question needs" : "questions need"} its text.`);
  return { needAnswer, needPoints, needText, noQuestions, count: needAnswer + needPoints + needText + (noQuestions ? 1 : 0), parts };
}

const sentence = (problems) => (problems && problems.parts ? problems.parts.join(" ") : "");
const complete = (problems) => !problems || problems.count === 0;

// What a list shows: an approved set that is incomplete is "attention", never "approved".
function statusFor(stored, problems) {
  const status = String(stored || "pending").toLowerCase();
  return status === "approved" && !complete(problems) ? "attention" : status;
}

// "Mathematics - Quiz 1": the subject first, whatever the stored title is. A title that already starts with the
// subject ("Mathematics · Quiz 1") isn't repeated, and a plain "Question set" is named after its assessment.
function displayName({ subject, setTitle, assessmentTitle } = {}) {
  const sub = clean(subject);
  let base = clean(setTitle);
  if (!base || /^(question set|questions?)$/i.test(base)) base = clean(assessmentTitle) || base;
  if (sub && base.toLowerCase().startsWith(sub.toLowerCase())) {
    const rest = base.slice(sub.length).replace(/^\s*[·\-–—:|]\s*/, "").trim();
    if (rest) base = rest;
    else if (clean(assessmentTitle) && clean(assessmentTitle).toLowerCase() !== sub.toLowerCase()) base = clean(assessmentTitle);
  }
  if (!base) base = "Question set";
  return sub && base.toLowerCase() !== sub.toLowerCase() ? `${sub} - ${base}` : base;
}

async function check(db, questionSetId, organizationId) {
  const { rows } = await db.query(
    `SELECT q.question_type, q.question_text, q.answer_key, q.marks
       FROM assessment_questions q
       JOIN assessment_question_sets s ON s.question_set_id = q.question_set_id
      WHERE q.question_set_id = $1 AND s.organization_id = $2`,
    [Number(questionSetId), Number(organizationId)]
  );
  return problemsOf(rows);
}

module.exports = { FEATURE, featureOn, problemsOf, sentence, complete, statusFor, displayName, check, NEEDS_ANSWER };
