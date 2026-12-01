"use strict";

// How an assessment's results are recorded.
//
//   score  - a number out of "Score out of" (the usual way).
//   choice - one of the school's own choices, typed when the assessment is set
//            up: Yes / No, Pass / Fail, Complete / Incomplete, anything.
//
// A choice assessment either
//   - gives each choice points (Yes = 10, No = 0): the points are saved as the
//     score, so totals, grades, positions and report cards work exactly as for
//     a typed score ("Score out of" is the highest choice's points); or
//   - gives no points: only the choice is kept. The assessment then weighs 0%
//     with nothing to score out of, so it can never change a total anywhere;
//     the choice itself shows on the score sheet, report card and portals.
//
// Results keep the chosen label in assessment_results.choice_label (and the
// points, if any, in assessment_results.score).
//
// A third kind is a score with an answer (feature assessment_answers, assessments.choice_bands):
// an ordinary score assessment (entry_mode stays 'score', so it counts wherever scores count)
// whose bands turn the score into an answer, Yes from 50% and No below, the way the grade scale
// turns a percentage into a letter. The answer is worked out on every save and kept in
// assessment_results.choice_label, so every reader of a choice (report cards, portals, approval
// through posted_choice) reads it with no special case.

const answers = require("../public/js/assessmentAnswers");

const ENTRY_MODES = ["score", "choice"];
const MAX_CHOICES = 10;
const MAX_LABEL_LENGTH = 40;

const CHOICE_PRESETS = [
  { name: "Yes / No", options: [{ label: "Yes", points: 1 }, { label: "No", points: 0 }] },
  { name: "Pass / Fail", options: [{ label: "Pass", points: 1 }, { label: "Fail", points: 0 }] },
  { name: "Complete / Incomplete", options: [{ label: "Complete", points: 1 }, { label: "Incomplete", points: 0 }] },
  { name: "Met / Not met", options: [{ label: "Met", points: 1 }, { label: "Not met", points: 0 }] },
];

const MAX_BANDS = 10;
// Yes from half marks; the gap between 49.99 and 50 holds no percentage (they have two decimals).
const DEFAULT_BANDS = [{ from: 50, to: 100, label: "Yes" }, { from: 0, to: 49.99, label: "No" }];

let ready = null;
function ensureAssessmentEntrySchema(db) {
  if (!ready) {
    ready = (async () => {
      await db.query(`
        ALTER TABLE assessments
          ADD COLUMN IF NOT EXISTS entry_mode TEXT NOT NULL DEFAULT 'score',
          ADD COLUMN IF NOT EXISTS choice_options JSONB
      `);
      await db.query("ALTER TABLE assessment_results ADD COLUMN IF NOT EXISTS choice_label TEXT");
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

const normalizeMode = (value) => (String(value || "").trim().toLowerCase() === "choice" ? "choice" : "score");
const cleanLabel = (value) => String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_LENGTH);

function parsePoints(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Math.round(Number(value) * 100) / 100;
  return Number.isFinite(n) && n >= 0 && n <= 999.99 ? n : NaN;
}

/**
 * Checks the choices typed for an assessment.
 * Returns { ok: true, options, countsInTotal, maxScore } or { ok: false, error }.
 * Either every choice has points or none does.
 */
function normalizeChoiceOptions(input) {
  let raw = input;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = []; }
  }
  if (!Array.isArray(raw)) raw = [];
  const options = [];
  const seen = new Set();
  for (const item of raw) {
    const label = cleanLabel(item && item.label);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) return { ok: false, error: `The choice "${label}" is listed twice.` };
    seen.add(key);
    const points = parsePoints(item && item.points);
    if (Number.isNaN(points)) return { ok: false, error: `Points for "${label}" must be a number from 0 to 999.99.` };
    options.push({ label, points });
  }
  if (options.length < 2) return { ok: false, error: "Add at least two choices (for example Yes and No)." };
  if (options.length > MAX_CHOICES) return { ok: false, error: `Use at most ${MAX_CHOICES} choices.` };
  const withPoints = options.filter((o) => o.points !== null).length;
  if (withPoints && withPoints !== options.length) {
    return { ok: false, error: "Give every choice points, or leave the points empty for all of them." };
  }
  const countsInTotal = withPoints === options.length;
  const maxScore = countsInTotal ? Math.max(...options.map((o) => o.points)) : 0;
  if (countsInTotal && !(maxScore > 0)) {
    return { ok: false, error: "At least one choice needs more than 0 points, or leave the points empty for all of them." };
  }
  return { ok: true, options, countsInTotal, maxScore };
}

function optionsOf(assessment) {
  let raw = assessment && assessment.choice_options;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = null; }
  }
  return Array.isArray(raw) ? raw.filter((o) => o && cleanLabel(o.label)) : [];
}

const isChoice = (assessment) => normalizeMode(assessment && assessment.entry_mode) === "choice" && optionsOf(assessment).length > 0;
const choiceCountsInTotal = (assessment) => isChoice(assessment) && optionsOf(assessment).every((o) => o.points !== null && o.points !== undefined);

/**
 * The choice a teacher picked (by its label, any letter case), or a number
 * that matches one choice's points (imports, Mira). Returns { label, points }
 * or null when it matches nothing.
 */
function resolveChoice(assessment, value) {
  const options = optionsOf(assessment);
  const text = cleanLabel(value).toLowerCase();
  if (!text) return null;
  const byLabel = options.find((o) => cleanLabel(o.label).toLowerCase() === text);
  if (byLabel) return { label: cleanLabel(byLabel.label), points: byLabel.points == null ? null : Number(byLabel.points) };
  const n = Number(value);
  if (Number.isFinite(n) && choiceCountsInTotal(assessment)) {
    const byPoints = options.filter((o) => Number(o.points) === n);
    if (byPoints.length === 1) return { label: cleanLabel(byPoints[0].label), points: n };
  }
  return null;
}

/**
 * An online test marked out of the assessment's score: the choice it earns is
 * the one with the most points at or below that score (choices with points
 * only). Without points there is no way to tell, so the teacher picks it.
 */
function choiceForScore(assessment, score) {
  if (!choiceCountsInTotal(assessment)) return null;
  const n = Number(score);
  if (!Number.isFinite(n)) return null;
  const sorted = optionsOf(assessment).slice().sort((a, b) => Number(a.points) - Number(b.points));
  let picked = sorted[0];
  for (const option of sorted) if (Number(option.points) <= n) picked = option;
  return picked ? { label: cleanLabel(picked.label), points: Number(picked.points) } : null;
}

/**
 * Checks the bands typed for a score with an answer: 2 to 10 bands of percentages from 0 to 100,
 * each with its own answer, none overlapping (a gap takes the nearest band, as the grade scale).
 * Returns { ok: true, bands } (lowest first) or { ok: false, error }.
 */
function normalizeBands(input) {
  let raw = input;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = []; }
  }
  if (!Array.isArray(raw)) raw = [];
  const bands = [];
  const seen = new Set();
  for (const item of raw) {
    const label = cleanLabel(item && item.label);
    const blank = (v) => v === null || v === undefined || String(v).trim() === "";
    if (!label && blank(item && item.from) && blank(item && item.to)) continue;
    if (!label) return { ok: false, error: "Give every band an answer (for example Yes)." };
    const from = Math.round(Number(item.from) * 100) / 100;
    const to = Math.round(Number(item.to) * 100) / 100;
    if (blank(item.from) || blank(item.to) || !Number.isFinite(from) || !Number.isFinite(to)) {
      return { ok: false, error: `Give "${label}" a from and a to percentage.` };
    }
    if (from < 0 || to > 100 || from > to) return { ok: false, error: `"${label}": percentages run from 0 to 100, and "from" can't be above "to".` };
    const key = label.toLowerCase();
    if (seen.has(key)) return { ok: false, error: `The answer "${label}" is listed twice. Give each band its own answer.` };
    seen.add(key);
    bands.push({ from, to, label });
  }
  if (bands.length < 2) return { ok: false, error: "Add at least two bands (for example Yes from 50% and No below)." };
  if (bands.length > MAX_BANDS) return { ok: false, error: `Use at most ${MAX_BANDS} bands.` };
  bands.sort((a, b) => a.from - b.from);
  for (let i = 1; i < bands.length; i++) {
    if (bands[i].from <= bands[i - 1].to) return { ok: false, error: `"${bands[i - 1].label}" and "${bands[i].label}" overlap. Each percentage can have only one answer.` };
  }
  return { ok: true, bands };
}

function bandsOf(assessment) {
  let raw = assessment && assessment.choice_bands;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = null; }
  }
  return Array.isArray(raw) ? raw.filter((b) => b && cleanLabel(b.label)) : [];
}

// A score assessment whose score also gives an answer.
const isBanded = (assessment) => normalizeMode(assessment && assessment.entry_mode) === "choice" ? false : bandsOf(assessment).length > 0;

// The answer a score earns on this assessment (null when it has no bands or no score).
const answerForScore = (assessment, score) => isBanded(assessment) ? answers.answerFor(bandsOf(assessment), score, assessment.max_score) : null;

// "Yes from 50%" style summary for lists.
const bandSummary = (assessment) => bandsOf(assessment).slice().sort((a, b) => b.from - a.from).map((b) => `${cleanLabel(b.label)} ${b.from}-${b.to}%`).join(" / ");

// SQL for a query that reads assessments (alias a) and must also work before the column exists.
const bandsSql = (alias = "a") => `to_jsonb(${alias})->'choice_bands' AS choice_bands`;

// The same, as a yes / no column: this assessment's score also gives an answer.
const bandedSql = (alias = "a") => `(jsonb_typeof(to_jsonb(${alias})->'choice_bands') = 'array') AS banded`;

// How a result reads where the score and its answer both matter: "Yes · 14 / 20" for a score with an
// answer, the choice alone for a choice, the score alone otherwise.
function resultText({ score, max, choice, banded }) {
  const hasScore = score !== null && score !== undefined && score !== "" && Number.isFinite(Number(score));
  const n = (v) => String(Math.round(Number(v) * 100) / 100);
  if (choice && banded && hasScore) return `${choice} · ${n(score)}${Number(max) > 0 ? ` / ${n(max)}` : ""}`;
  if (choice) return String(choice);
  return hasScore ? n(score) : "";
}

// Is the choice_bands column there (read first, never created while a page loads)?
async function bandsReady(db) {
  return require("./schemaHas").alreadyThere(db, { columns: [["assessments", "choice_bands"]] });
}

// Saved scores of an assessment group take the answer they now earn (after its bands or its
// "Score out of" changed, or when bands were removed). Only score assessments; one statement.
async function refreshAnswers(db, { groupId, organizationId }) {
  const { rows } = await db.query(
    `SELECT ar.student_id, ar.assessment_id, ar.score, ar.choice_label, a.max_score, ${bandsSql("a")}
       FROM assessment_results ar
       JOIN assessments a ON a.assessment_id = ar.assessment_id
      WHERE a.group_id = $1 AND a.organization_id = $2 AND COALESCE(a.entry_mode, 'score') = 'score' AND ar.score IS NOT NULL`,
    [groupId, organizationId]
  );
  const changed = rows
    .map((row) => ({ row, label: answerForScore(row, row.score) }))
    .filter(({ row, label }) => (row.choice_label || null) !== (label || null));
  if (!changed.length) return 0;
  await db.query(
    `UPDATE assessment_results ar SET choice_label = c.label
       FROM unnest($1::int[], $2::int[], $3::text[]) AS c(student_id, assessment_id, label)
      WHERE ar.student_id = c.student_id AND ar.assessment_id = c.assessment_id`,
    [changed.map((c) => c.row.student_id), changed.map((c) => c.row.assessment_id), changed.map((c) => c.label)]
  );
  return changed.length;
}

// "Yes / No" style summary for lists.
const choiceSummary = (assessment) => optionsOf(assessment).map((o) => cleanLabel(o.label)).join(" / ");

module.exports = {
  ENTRY_MODES,
  CHOICE_PRESETS,
  MAX_CHOICES,
  MAX_LABEL_LENGTH,
  ensureAssessmentEntrySchema,
  normalizeMode,
  normalizeChoiceOptions,
  optionsOf,
  isChoice,
  choiceCountsInTotal,
  resolveChoice,
  choiceForScore,
  choiceSummary,
  MAX_BANDS,
  DEFAULT_BANDS,
  normalizeBands,
  bandsOf,
  isBanded,
  answerForScore,
  bandSummary,
  bandsSql,
  bandsReady,
  bandedSql,
  resultText,
  refreshAnswers,
};
