const subjectScore = require("./subjectScore");

const UNIFORM_SUBJECT_SCALING_TERM_ID = -3;

function normalizeUniformSubjectScaling(value = {}) {
  // "Score every subject out of the same total" is retired: grading follows the school's own weights. A value
  // saved earlier stays stored but never applies (every reader goes through this function).
  const enabled = false;
  const baseMaxScore = Number(value?.baseMaxScore);
  const applyToClasses = Array.isArray(value?.applyToClasses)
    ? [...new Set(value.applyToClasses.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return {
    enabled,
    baseMaxScore: Number.isFinite(baseMaxScore) && baseMaxScore > 0 ? baseMaxScore : 100,
    applyToClasses,
  };
}

// The score of one student in one subject written out of the school's chosen total: the shared formula
// (utils/subjectScore.js) with that base. Kept under its old name for callers that already use it.
function calculateUniformSubjectScores(assessments, scoreForAssessment, baseMaxScore, categoryForAssessment) {
  const result = subjectScore.compute({
    assessments, scoreFor: scoreForAssessment, base: baseMaxScore, categoryOf: categoryForAssessment,
  });
  return {
    totalScore: result.score, maxScore: result.maxScore,
    categoryScores: Object.fromEntries(Object.entries(result.categories).map(([key, value]) => [key, value.score])),
    detail: result,
  };
}

module.exports = {
  UNIFORM_SUBJECT_SCALING_TERM_ID,
  normalizeUniformSubjectScaling,
  calculateUniformSubjectScores,
};
