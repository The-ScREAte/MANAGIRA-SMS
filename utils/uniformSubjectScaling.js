const subjectScore = require("./subjectScore");

const UNIFORM_SUBJECT_SCALING_TERM_ID = -3;

function normalizeUniformSubjectScaling(value = {}) {
  const enabled = value?.enabled === true;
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

// The scaled score of one student in one subject: the shared formula (utils/subjectScore.js) on the
// school's base. Kept under its old name for callers that already use it.
function calculateUniformSubjectScores(assessments, scoreForAssessment, baseMaxScore, categoryForAssessment) {
  const result = subjectScore.compute({
    assessments, scoreFor: scoreForAssessment, base: baseMaxScore, categoryOf: categoryForAssessment,
  });
  return { totalScore: result.score, maxScore: result.maxScore, categoryScores: result.categoryScores, detail: result };
}

module.exports = {
  UNIFORM_SUBJECT_SCALING_TERM_ID,
  normalizeUniformSubjectScaling,
  calculateUniformSubjectScores,
};
