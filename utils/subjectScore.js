"use strict";

// ONE formula for a student's score in a subject, whoever shows it: the gradebook, the report card
// (and its templates), the stored totals and positions, the portals, Report Builder and Mira.
//
//   subject score = sum over GRADED assessments of (earned / out of x weight)  /  sum of those weights
//
// - An assessment is graded for a student when a score was entered, 0 included. A blank one is "not
//   graded yet": it is left out of the numerator and of the weights alike, so the rest still adds up
//   to the whole subject, and the page says what share of the term's weight it is based on.
// - A weight is the assessment's share of the term grade; weights are relative (15, 15, 15, 40 and
//   45, 45, 45, 120 are the same). When no assessment of the subject has a weight, each counts by its
//   points (out of).
// - An assessment counts at most its full marks; a subject never passes 100 %.
// - Rounding: halves up, once, on the final percentage (termTotals.round2). Nothing is NaN or
//   Infinity: with nothing graded there is no score (null / hasScores false), never 0.
//
// A report card that scales a subject to a base ("Each subject out of 100") prints the same score on
// that base; its Class and Exam parts are the weighted contributions of those categories to it.

const { isBlank, round2, percentOf } = require("./termTotals");

// assessments: [{ assessment_id, max_score, weight, category? }]
// scoreFor(assessment) -> the entered score, or null / "" when none was entered.
// categoryOf(assessment) -> the key its contribution is added under (optional).
function compute({ assessments, scoreFor, base = 100, categoryOf = null }) {
  const list = Array.isArray(assessments) ? assessments : [];
  const eligible = [];
  for (const assessment of list) {
    const maxScore = Number(assessment.max_score);
    if (!Number.isFinite(maxScore) || maxScore <= 0) continue;
    eligible.push({ assessment, maxScore, assigned: Number(assessment.weight) });
  }
  const baseNumber = Number(base);
  if (!Number.isFinite(baseNumber) || baseNumber <= 0) throw new RangeError("Base maximum score must be greater than zero.");

  const empty = {
    hasScores: false, percent: null, score: 0, maxScore: 0, base: baseNumber, categoryScores: {},
    gradedCount: 0, eligibleCount: 0, ungradedCount: 0,
    gradedWeight: 0, totalWeight: 0, gradedShare: null, rawEarned: 0, rawMax: 0,
  };

  // Whether the subject is weighted is the subject's own, whatever this student was scored on.
  const weighted = eligible.some((entry) => Number.isFinite(entry.assigned) && entry.assigned > 0);
  let totalWeight = 0;
  let gradedWeight = 0;
  let rawEarned = 0;
  let rawMax = 0;
  let eligibleCount = 0;
  const graded = [];
  for (const entry of eligible) {
    const weight = weighted ? (Number.isFinite(entry.assigned) && entry.assigned > 0 ? entry.assigned : 0) : entry.maxScore;
    if (!(weight > 0)) continue;
    eligibleCount += 1;
    totalWeight += weight;
    const raw = scoreFor(entry.assessment);
    if (isBlank(raw)) continue;
    const earned = Number(raw);
    gradedWeight += weight;
    rawEarned += earned;
    rawMax += entry.maxScore;
    graded.push({ ...entry, weight, ratio: Math.min(1, Math.max(0, earned / entry.maxScore)) });
  }
  if (!graded.length) return { ...empty, eligibleCount, ungradedCount: eligibleCount, totalWeight, gradedShare: totalWeight > 0 ? 0 : null };

  const multiplier = baseNumber / gradedWeight;
  const categoryScores = {};
  let score = 0;
  for (const entry of graded) {
    const part = entry.ratio * entry.weight * multiplier;
    const key = String((categoryOf && categoryOf(entry.assessment)) || "other");
    categoryScores[key] = (categoryScores[key] || 0) + part;
    score += part;
  }
  score = Math.min(baseNumber, score);
  return {
    hasScores: true,
    percent: percentOf(score, baseNumber),
    score,
    maxScore: baseNumber,
    base: baseNumber,
    categoryScores,
    gradedCount: graded.length,
    eligibleCount,
    ungradedCount: eligibleCount - graded.length,
    gradedWeight,
    totalWeight,
    // The share of the term's weight this score is based on, 0 to 100.
    gradedShare: round2((gradedWeight / totalWeight) * 100),
    rawEarned: round2(rawEarned),
    rawMax: round2(rawMax),
  };
}

// "Based on 85% of the term graded" / "" when everything is graded.
function basisNote(result) {
  if (!result || !result.hasScores) return "";
  if (!(result.gradedShare < 100)) return "";
  const share = Number.isInteger(result.gradedShare) ? String(result.gradedShare) : result.gradedShare.toFixed(1);
  return `Based on ${share}% of the term's assessments graded`;
}

// Place students by percent, highest first; equal percents share a place. Students with no score
// have no place. rows: [{ id, percent }] -> Map id -> place.
function rank(rows) {
  const scored = (rows || []).filter((row) => row && Number.isFinite(row.percent)).sort((a, b) => b.percent - a.percent);
  const places = new Map();
  let place = 0;
  scored.forEach((row, index) => {
    if (index === 0 || row.percent !== scored[index - 1].percent) place = index + 1;
    places.set(row.id, place);
  });
  return places;
}

module.exports = { compute, basisNote, rank };
