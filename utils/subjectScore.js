"use strict";

// ONE formula for a student's score in a subject, whoever shows it: the gradebook, the report card
// (and its templates), the stored totals and positions, the portals, Report Builder and Mira.
//
//   subject score   = sum over the subject's assessments of (earned / out of x weight)
//   subject maximum = sum of the subject's weights          ("out of 85" for 15 + 15 + 15 + 40)
//   percentage      = score / maximum x 100                 (grades, positions and promotion use it)
//
// Everything in it is the school's own: its assessments, the weight it gave each and its categories.
// - A weight is used exactly as typed. Nothing asks for 100, caps or rescales it: weights that add up
//   to 60, 85, 100 or 250 make a subject out of 60, 85, 100 or 250. When no assessment of the subject
//   has a weight, each counts by its points (its maximum is the sum of the "out of"s).
// - An assessment with no score entered adds 0 to the score; its weight stays in the maximum. A 0 that
//   was entered is the same 0. With no score entered at all there is no score (hasScores false, percent
//   null), never 0, but the maximum is still known.
// - A blank stays blank only while its deadline is still ahead. Once the assessment is closed (its due date,
//   or "accept late until" when that is later, has passed: `isClosed`) a student with no score counts as an
//   entered 0 (a graded 0): it is graded, the category shows 0 / N and the subject, percentage, grade, place
//   and overall follow. An assessment with no deadline never closes, so its blank stays blank; a score that
//   was entered always wins. Nothing is written for it: the 0 is worked out here, every time. The maximum is
//   the same either way. `autoZero: false` leaves a student out of it (a subject they don't take).
// - A category's own score (Class Score, Exam Score, any category) is the same sum over that category's
//   assessments, out of that category's own total weight: Classwork 50 and Exams 50 give a Class Score
//   out of 50, an Exam Score out of 50 and a subject out of 100. Showing or hiding a category never
//   changes the subject score.
// - Only when a school chooses "Each subject out of N" (`base`) is the subject written out of N instead of
//   its total weight; its categories stay out of their own total weights.
// - Across subjects (overall): every subject's score over every subject's maximum (see `overall`).
// - Rounding: halves up, once, on the final number (termTotals.round2). Nothing is NaN or Infinity.

const { isBlank, round2, percentOf } = require("./termTotals");

// Has the assessment's deadline passed? `closed` (true / false, worked out by the database with
// assessmentSimple.closedSql) wins; else edit_window_end (and late_until, when later) are compared with `now`.
// No edit_window_end means no deadline: never closed.
function isClosed(assessment, now = new Date()) {
  if (!assessment) return false;
  if (typeof assessment.closed === "boolean") return assessment.closed;
  const at = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isFinite(time) ? time : null;
  };
  const end = at(assessment.edit_window_end);
  if (end === null) return false;
  const late = at(assessment.late_until);
  const clock = now instanceof Date ? now.getTime() : Number(now);
  return Math.max(end, late === null ? end : late) < clock;
}

// assessments: [{ assessment_id, max_score, weight, category?, closed? | edit_window_end?, late_until? }]
// scoreFor(assessment) -> the entered score, or null / "" when none was entered.
// categoryOf(assessment) -> the key its category score is kept under (optional; else the assessment's own category).
// base: only when the school writes every subject out of one number (Report Settings); else null.
// now: the clock the deadlines are read against (tests pass their own). autoZero: false = a blank never becomes 0.
function compute({ assessments, scoreFor, base = null, categoryOf = null, now = new Date(), autoZero = true }) {
  const list = Array.isArray(assessments) ? assessments : [];
  const eligible = [];
  for (const assessment of list) {
    const maxScore = Number(assessment.max_score);
    if (!Number.isFinite(maxScore) || maxScore <= 0) continue;
    eligible.push({ assessment, maxScore, assigned: Number(assessment.weight) });
  }
  let baseNumber = null;
  if (base !== null && base !== undefined) {
    baseNumber = Number(base);
    if (!Number.isFinite(baseNumber) || baseNumber <= 0) throw new RangeError("Base maximum score must be greater than zero.");
  }

  // Whether the subject is weighted is the subject's own, whatever this student was scored on.
  const weighted = eligible.some((entry) => Number.isFinite(entry.assigned) && entry.assigned > 0);
  let totalWeight = 0;
  let earnedWeighted = 0;
  let rawEarned = 0;
  let rawMax = 0;
  let eligibleCount = 0;
  let gradedCount = 0;
  let autoZeroCount = 0;
  const byCategory = {};
  for (const entry of eligible) {
    const weight = weighted ? (Number.isFinite(entry.assigned) && entry.assigned > 0 ? entry.assigned : 0) : entry.maxScore;
    if (!(weight > 0)) continue;
    eligibleCount += 1;
    totalWeight += weight;
    rawMax += entry.maxScore;
    const key = String((categoryOf && categoryOf(entry.assessment)) || entry.assessment.category || "other");
    const slot = byCategory[key] || (byCategory[key] = { score: 0, max: 0, graded: 0, rawEarned: 0, rawMax: 0 });
    slot.rawMax += entry.maxScore;
    slot.max += weight;
    let raw = scoreFor(entry.assessment);
    if (isBlank(raw)) {
      // Past its deadline a blank is a graded 0; before it (or with no deadline) it stays blank.
      if (!autoZero || !isClosed(entry.assessment, now)) continue;
      raw = 0;
      autoZeroCount += 1;
    }
    const earned = Number(raw);
    const part = Math.min(1, Math.max(0, earned / entry.maxScore)) * weight;
    earnedWeighted += part;
    rawEarned += earned;
    gradedCount += 1;
    slot.score += part;
    slot.rawEarned += earned;
    slot.graded += 1;
  }

  const factor = baseNumber !== null && totalWeight > 0 ? baseNumber / totalWeight : 1;
  const maxScore = totalWeight > 0 ? totalWeight * factor : 0;
  const score = earnedWeighted * factor;
  const hasScores = gradedCount > 0;
  const categories = {};
  for (const [key, slot] of Object.entries(byCategory)) {
    categories[key] = { score: slot.score, max: slot.max, hasScores: slot.graded > 0, rawEarned: round2(slot.rawEarned), rawMax: round2(slot.rawMax) };
  }
  return {
    hasScores,
    percent: hasScores ? percentOf(score, maxScore) : null,
    score,
    maxScore,
    base: baseNumber,
    categories,
    gradedCount,
    autoZeroCount,
    eligibleCount,
    ungradedCount: eligibleCount - gradedCount,
    totalWeight,
    rawEarned: round2(rawEarned),
    rawMax: round2(rawMax),
  };
}

// The overall across subjects, on every subject's own maximum: the sum of every subject's score over the
// sum of every subject's maximum. 15 subjects each out of 100 make 1,500, and a student who scored 100 in
// each has 1,500 / 1,500 = 100%; with other totals it is the sum of those totals. A subject with nothing
// entered adds nothing to the score and its full maximum to what the overall is out of; a subject with no
// assessments adds neither.
// subjects: [{ score, max, hasScores }]
function overall(subjects) {
  let earned = 0;
  let possible = 0;
  let count = 0;
  for (const subject of subjects || []) {
    if (!subject) continue;
    const max = Number(subject.max) || 0;
    if (!(max > 0)) continue;
    possible += max;
    if (subject.hasScores) {
      earned += Number(subject.score) || 0;
      count += 1;
    }
  }
  return { earned, possible, count, percent: possible > 0 ? round2((earned / possible) * 100) : null };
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

module.exports = { compute, overall, rank, isClosed };
