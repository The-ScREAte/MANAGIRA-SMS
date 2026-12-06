"use strict";

// Reports › School stats › Over the years (feature school_trends): how the school compares from one school year to
// the next. One function, forYears(), answers the page (GET /stats/trends.json), its CSV downloads and Mira's
// get_school_trends, so every one of them states the same numbers.
//
// What is measured, per chosen school year (and per class, and per grade level):
//   students enrolled      distinct students in any term of the year (the same unit as the page's "Enrolled students")
//   attendance             Present marks over all marks, by month and by class (classes that don't take attendance are
//                          left out, exactly as the page does), "Late" counted as present like everywhere else
//   scores                 each student's percentage per subject per term (statsController's STUDENT_SUBJECT_SCORES_CTE,
//                          capped at 100), averaged; pass rate = results at the pass mark or above
//   staff                  active staff who aren't drivers: recorded by the nightly job, else the people on class
//                          assignments that year (term_staff_history), else today's count for the current year
//   money (only with PayGira Overview) billed and collected by month and overdue balances by age, from the same tables
//                          and rules as Finance (see moneyFor)
//
// One statement per measure for all the years asked for (GROUPING SETS give the school, each class and each month
// together), never a query per student or per class. Years that have been over for a month are read from the tiny
// nightly tables (school_stats_class_year, school_stats_monthly) when they hold them; anything else, and everything
// when the tables don't exist yet, is counted from the live tables. Results are kept a few minutes per school.

const { BoundedMap } = require("./boundedMap");

const MAX_YEARS = 8;
const DEFAULT_YEARS = 4;
const FROZEN_AFTER_DAYS = 30;
const CACHE_SECONDS = 180;
const ROWS_MAX = 600; // classes x years sent to a page

const r1 = (value) => (value === null || value === undefined || Number.isNaN(Number(value)) ? null : Math.round(Number(value) * 10) / 10);
const r2 = (value) => Math.round(Number(value || 0) * 100) / 100;
const rate = (part, whole) => (Number(whole) > 0 ? r1((Number(part) / Number(whole)) * 100) : null);
const num = (value) => Number(value || 0);

function statsConstants() {
  const stats = require("../controllers/statsController");
  return { PASS_MARK: stats.PASS_MARK, LOW_ATTENDANCE_RATE: stats.LOW_ATTENDANCE_RATE };
}

// ── Grade levels ("Grade 6", "6A", "JHS 1", "Primary 3"); a class that names no grade is one of "Other classes" ──
const PREFIX = { grade: "Grade", gr: "Grade", g: "Grade", class: "Grade", std: "Grade", standard: "Grade", level: "Grade", primary: "Primary", p: "Primary", basic: "Basic", year: "Year", yr: "Year", form: "Form", jhs: "JHS", shs: "SHS", kg: "KG" };
const PREFIX_RANK = { KG: 0, Grade: 1, Primary: 1, Basic: 1, Year: 1, Form: 2, JHS: 2, SHS: 3 };
const GRADE = /^(?:(grade|gr|primary|basic|year|yr|class|std|standard|level|form|jhs|shs|kg|p|g)\s*)?(\d{1,2})(?:st|nd|rd|th)?\s?([a-f])?\b/i;
const EARLY = /^(kindergarten|nursery|pre[\s-]?k|reception|creche)\b/i;
const OTHER = "Other classes";

function gradeGroup(className) {
  const name = String(className || "").trim();
  const early = name.match(EARLY);
  if (early) return early[1].replace(/pre[\s-]?k/i, "Pre-K").replace(/^./, (c) => c.toUpperCase());
  const m = name.match(GRADE);
  if (!m) return OTHER;
  const word = m[1] ? PREFIX[m[1].toLowerCase()] || "Grade" : "Grade";
  return `${word} ${Number(m[2])}`;
}

function groupSort(a, b) {
  if (a === OTHER) return 1;
  if (b === OTHER) return -1;
  const parse = (label) => {
    const m = String(label).match(/^([A-Za-z-]+)\s+(\d+)$/);
    if (!m) return { rank: -1, n: 0, label };
    return { rank: PREFIX_RANK[m[1]] ?? 5, n: Number(m[2]), label };
  };
  const x = parse(a);
  const y = parse(b);
  return x.rank - y.rank || x.n - y.n || String(a).localeCompare(String(b));
}

// ── The school's years ──────────────────────────────────────────────────────────────────────────
const dayKey = (value) => String(value || "").slice(0, 10) || null;
const todayKey = () => new Date().toISOString().slice(0, 10);
// A school's own today (utils/schoolTime.js): the year it is in, the overdue buckets and the month's
// headcount all follow the school's calendar. The server's UTC day if the zone can't be read.
const schoolToday = async (organizationId) => {
  try { return await require("./schoolTime").today(organizationId); } catch (_e) { return todayKey(); }
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

// Every school year that has anything saved (enrollment, attendance or scores) plus the current one,
// oldest first. `termIds` are the year's terms.
async function yearList(db, organizationId, today = todayKey()) {
  const [years, flags] = await Promise.all([
    db.query(
      `SELECT sy.id, sy.year_label, COALESCE(sy.current, FALSE) AS current,
              MIN(t.start_date)::text AS start_date, MAX(t.end_date)::text AS end_date,
              COALESCE(ARRAY_AGG(t.term_id ORDER BY t.start_date) FILTER (WHERE t.term_id IS NOT NULL), '{}') AS term_ids
         FROM school_years sy
         LEFT JOIN terms t ON t.school_year_id = sy.id AND t.organization_id = sy.organization_id
        WHERE sy.organization_id = $1
        GROUP BY sy.id
        ORDER BY MIN(t.start_date) NULLS LAST, sy.id`,
      [organizationId]
    ),
    db.query(
      `SELECT t.school_year_id AS year_id,
              BOOL_OR(EXISTS (SELECT 1 FROM enrollments e WHERE e.organization_id = $1 AND e.term_id = t.term_id
                               AND EXISTS (SELECT 1 FROM enrolled_students es WHERE es.enrollment_id = e.enrollment_id))) AS enrollment,
              BOOL_OR(EXISTS (SELECT 1 FROM attendance_records a WHERE a.organization_id = $1 AND a.term_id = t.term_id)) AS attendance,
              BOOL_OR(EXISTS (SELECT 1 FROM assessment_results r WHERE r.organization_id = $1 AND r.term_id = t.term_id AND r.total_percentage IS NOT NULL)) AS scores
         FROM terms t WHERE t.organization_id = $1 GROUP BY t.school_year_id`,
      [organizationId]
    ),
  ]);
  const has = new Map(flags.rows.map((row) => [Number(row.year_id), row]));
  return years.rows
    .map((row) => {
      const f = has.get(Number(row.id)) || {};
      const end = dayKey(row.end_date);
      const start = dayKey(row.start_date);
      return {
        id: Number(row.id),
        label: row.year_label,
        current: !!row.current,
        start,
        end,
        started: !start || start <= today,
        ended: !!end && end < today,
        endedDaysAgo: end && end < today ? daysBetween(end, today) : null,
        termIds: (row.term_ids || []).map(Number),
        hasData: !!(f.enrollment || f.attendance || f.scores),
      };
    })
    .filter((year) => year.hasData || year.current);
}

// The years to show: the ones asked for (ids or labels, only this school's), else the latest few with data.
function pickYears(list, { ids = null, labels = null, count = null } = {}) {
  const wanted = new Set((ids || []).map(Number).filter((id) => Number.isInteger(id)));
  const named = new Set((labels || []).map((label) => String(label).trim().toLowerCase()).filter(Boolean));
  let chosen = [];
  if (wanted.size || named.size) {
    chosen = list.filter((year) => wanted.has(year.id) || named.has(String(year.label).trim().toLowerCase()));
  }
  if (!chosen.length) {
    const withData = list.filter((year) => year.hasData);
    const n = Math.min(MAX_YEARS, Math.max(1, Number(count) || DEFAULT_YEARS));
    chosen = withData.slice(-n);
  }
  return chosen.slice(-MAX_YEARS);
}

// ── Tables kept by the nightly job ─────────────────────────────────────────────────────────────
let tablesSeen = false;
let tablesCheckedAt = 0;
async function tablesReady(db) {
  if (tablesSeen) return true;
  if (Date.now() - tablesCheckedAt < 60000) return false;
  tablesCheckedAt = Date.now();
  try {
    const { rows } = await db.query("SELECT to_regclass('public.school_stats_monthly') IS NOT NULL AND to_regclass('public.school_stats_class_year') IS NOT NULL AS ok");
    tablesSeen = !!rows[0]?.ok;
  } catch (_) {
    tablesSeen = false;
  }
  return tablesSeen;
}

// ── Reading the live tables: one statement per measure, for every chosen year at once ───────────
const emptyCell = () => ({ students: 0, att_present: 0, att_marked: 0, results: 0, passed: 0, score_sum: 0 });
const classKey = (yearId, classId) => `${yearId}:${classId}`;

function newRaw() {
  return { byYear: new Map(), byClass: new Map(), byMonth: new Map() };
}
function cellOf(raw, yearId, classId) {
  const map = classId === 0 ? raw.byYear : raw.byClass;
  const key = classId === 0 ? yearId : classKey(yearId, classId);
  if (!map.has(key)) map.set(key, emptyCell());
  return map.get(key);
}

async function loadLive(db, organizationId, years, { classIds = null, offClassIds = [] } = {}) {
  const { PASS_MARK } = statsConstants();
  const raw = newRaw();
  if (!years.length) return raw;
  const yearIds = years.map((year) => year.id);
  const termIds = years.flatMap((year) => year.termIds);
  const only = classIds && classIds.size ? [...classIds] : classIds ? [-1] : null;
  const [enrolled, attendance, scores] = await Promise.all([
    db.query(
      `SELECT t.school_year_id AS year_id, CASE WHEN GROUPING(es.class_id) = 1 THEN 0 ELSE es.class_id END AS class_id,
              COUNT(DISTINCT es.student_id)::int AS students
         FROM enrollments e
         JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
         JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
        WHERE e.organization_id = $1 AND t.school_year_id = ANY($2::int[]) AND ($3::int[] IS NULL OR es.class_id = ANY($3::int[]))
        GROUP BY GROUPING SETS ((t.school_year_id, es.class_id), (t.school_year_id))`,
      [organizationId, yearIds, only]
    ),
    db.query(
      `SELECT x.year_id,
              CASE WHEN GROUPING(x.class_id) = 0 THEN 'class' WHEN GROUPING(x.m) = 0 THEN 'month' ELSE 'year' END AS kind,
              x.class_id, x.m AS month,
              COUNT(*) FILTER (WHERE x.present)::int AS present, COUNT(*)::int AS marked
         FROM (
           SELECT t.school_year_id AS year_id, ar.class_id, to_char(date_trunc('month', ar.date), 'YYYY-MM') AS m, (ar.status = 'Present') AS present
             FROM attendance_records ar
             JOIN terms t ON t.term_id = ar.term_id AND t.organization_id = ar.organization_id
            WHERE ar.organization_id = $1 AND ar.term_id = ANY($2::int[])
              AND ar.class_id <> ALL($3::int[]) AND ($4::int[] IS NULL OR ar.class_id = ANY($4::int[]))
         ) x
        GROUP BY GROUPING SETS ((x.year_id, x.class_id), (x.year_id, x.m), (x.year_id))`,
      [organizationId, termIds, offClassIds.length ? offClassIds : [-1], only]
    ),
    db.query(
      `WITH ss AS (
         SELECT ar.term_id, ar.student_id, ar.class_id, ar.subject_id, LEAST(MAX(ar.total_percentage)::float, 100) AS pct
           FROM assessment_results ar
          WHERE ar.organization_id = $1 AND ar.term_id = ANY($2::int[]) AND ar.total_percentage IS NOT NULL
            AND ($3::int[] IS NULL OR ar.class_id = ANY($3::int[]))
          GROUP BY ar.term_id, ar.student_id, ar.class_id, ar.subject_id
       )
       SELECT t.school_year_id AS year_id, CASE WHEN GROUPING(ss.class_id) = 1 THEN 0 ELSE ss.class_id END AS class_id,
              COUNT(*)::int AS results, COUNT(*) FILTER (WHERE ss.pct >= $4)::int AS passed, COALESCE(SUM(ss.pct), 0)::float AS score_sum
         FROM ss JOIN terms t ON t.term_id = ss.term_id
        GROUP BY GROUPING SETS ((t.school_year_id, ss.class_id), (t.school_year_id))`,
      [organizationId, termIds, only, PASS_MARK]
    ),
  ]);
  enrolled.rows.forEach((row) => { cellOf(raw, Number(row.year_id), Number(row.class_id)).students = row.students; });
  attendance.rows.forEach((row) => {
    if (row.kind === "month") raw.byMonth.set(`${row.year_id}:${row.month}`, { present: row.present, marked: row.marked });
    else {
      const cell = cellOf(raw, Number(row.year_id), row.kind === "year" ? 0 : Number(row.class_id));
      cell.att_present = row.present;
      cell.att_marked = row.marked;
    }
  });
  scores.rows.forEach((row) => {
    const cell = cellOf(raw, Number(row.year_id), Number(row.class_id));
    cell.results = row.results;
    cell.passed = row.passed;
    cell.score_sum = Number(row.score_sum);
  });
  return raw;
}

// What the nightly job stored for years that are over (never for a teacher's narrowed view).
async function loadStored(db, organizationId, yearIds) {
  const raw = newRaw();
  const stored = new Set();
  if (!yearIds.length || !(await tablesReady(db))) return { raw, stored };
  let classRows;
  let monthRows;
  try {
    [classRows, monthRows] = await Promise.all([
    db.query(
      `SELECT school_year_id, class_id, students, att_present, att_marked, results, passed, score_sum::float AS score_sum, frozen
         FROM school_stats_class_year WHERE organization_id = $1 AND school_year_id = ANY($2::int[])`,
      [organizationId, yearIds]
    ),
    db.query(
      `SELECT school_year_id, to_char(month_start, 'YYYY-MM') AS m, att_present, att_marked
         FROM school_stats_monthly WHERE organization_id = $1 AND school_year_id = ANY($2::int[])`,
      [organizationId, yearIds]
    ),
    ]);
  } catch (error) {
    // The tables went missing or couldn't be read: count from the live tables instead.
    tablesSeen = false;
    tablesCheckedAt = Date.now();
    return { raw: newRaw(), stored: new Set() };
  }
  const frozenYears = new Set(classRows.rows.filter((row) => row.frozen && Number(row.class_id) === 0).map((row) => Number(row.school_year_id)));
  classRows.rows.filter((row) => frozenYears.has(Number(row.school_year_id))).forEach((row) => {
    const cell = cellOf(raw, Number(row.school_year_id), Number(row.class_id));
    Object.assign(cell, { students: row.students, att_present: row.att_present, att_marked: row.att_marked, results: row.results, passed: row.passed, score_sum: Number(row.score_sum) });
  });
  monthRows.rows.filter((row) => frozenYears.has(Number(row.school_year_id)) && row.att_marked > 0).forEach((row) => {
    raw.byMonth.set(`${row.school_year_id}:${row.m}`, { present: row.att_present, marked: row.att_marked });
  });
  frozenYears.forEach((id) => stored.add(id));
  return { raw, stored };
}

function mergeRaw(into, from, yearIds) {
  const ids = new Set(yearIds);
  from.byYear.forEach((cell, id) => { if (ids.has(id)) into.byYear.set(id, cell); });
  from.byClass.forEach((cell, key) => { if (ids.has(Number(key.split(":")[0]))) into.byClass.set(key, cell); });
  from.byMonth.forEach((cell, key) => { if (ids.has(Number(key.split(":")[0]))) into.byMonth.set(key, cell); });
}

// Classes that don't take attendance: their marks are left out of every figure, like the page does.
async function attendanceOffClassIds(db, organizationId) {
  try {
    return await require("../controllers/statsController").attendanceOffClassIds(organizationId);
  } catch (_) {
    return [];
  }
}

// ── Staff ───────────────────────────────────────────────────────────────────────────────────────
async function staffByYear(db, organizationId, years) {
  const out = new Map();
  if (!years.length) return out;
  const ids = years.map((year) => year.id);
  const queries = [
    db.query(
      `SELECT DISTINCT ON (school_year_id) school_year_id, staff, teachers
         FROM school_stats_monthly WHERE organization_id = $1 AND school_year_id = ANY($2::int[]) AND staff IS NOT NULL
        ORDER BY school_year_id, month_start DESC`,
      [organizationId, ids]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT h.school_year_id, COUNT(DISTINCT h.user_id)::int AS staff
         FROM term_staff_history h
         JOIN users u ON u.user_id = h.user_id AND u.organization_id = h.organization_id
        WHERE h.organization_id = $1 AND h.school_year_id = ANY($2::int[]) AND u.account_type::text <> 'Driver'
        GROUP BY h.school_year_id`,
      [organizationId, ids]
    ).catch(() => ({ rows: [] })),
    years.some((year) => year.current)
      ? db.query(
        `SELECT COUNT(*)::int AS staff, COUNT(*) FILTER (WHERE account_type::text = 'Teacher')::int AS teachers
           FROM users WHERE organization_id = $1 AND COALESCE(on_hold, FALSE) = FALSE AND account_type::text <> 'Driver'`,
        [organizationId]
      )
      : Promise.resolve({ rows: [] }),
  ];
  const [recorded, history, current] = await Promise.all(queries);
  const recordedBy = new Map(recorded.rows.map((row) => [Number(row.school_year_id), row]));
  const historyBy = new Map(history.rows.map((row) => [Number(row.school_year_id), row]));
  years.forEach((year) => {
    if (year.current && current.rows[0]) out.set(year.id, { staff: current.rows[0].staff, source: "current" });
    else if (recordedBy.has(year.id)) out.set(year.id, { staff: recordedBy.get(year.id).staff, source: "recorded" });
    else if (historyBy.has(year.id)) out.set(year.id, { staff: historyBy.get(year.id).staff, source: "history" });
  });
  return out;
}

// ── Money (PayGira Overview): from the same tables and rules as Finance ──────────────────────────
// Billed: a one-time bill's amount counts in the month of its due date (its creation date when it has none); a
// repeating bill counts its amount on each date of its schedule (Finance's own enrichScheduledAssignment), so a
// year's months add up to the Overview's "Billed". Collected: payments by the month they were received, refunds
// (negative is_refund rows) taking money back. Overdue: families' rule (a bill past its date with money still owing;
// a repeating bill only when its own status says overdue), as of today, aged from the bill's date.
const OVERDUE_BUCKETS = [
  { key: "1-30", label: "1 to 30 days", min: 1, max: 30 },
  { key: "31-60", label: "31 to 60 days", min: 31, max: 60 },
  { key: "61-90", label: "61 to 90 days", min: 61, max: 90 },
  { key: "90+", label: "Over 90 days", min: 91, max: Infinity },
];

async function canSeeMoney(db, actor) {
  try {
    const { userHasPermission, PERMISSIONS } = require("../middleware/permissionMiddleware");
    if (!(await userHasPermission(db, actor, PERMISSIONS.PAYGIRA_WORKSPACE))) return false;
    if (!(await userHasPermission(db, actor, PERMISSIONS.PAYGIRA_OVERVIEW))) return false;
    const { rows } = await db.query("SELECT to_regclass('public.finance_bills') IS NOT NULL AND to_regclass('public.finance_bill_assignments') IS NOT NULL AND to_regclass('public.finance_payments') IS NOT NULL AS ok");
    return !!rows[0]?.ok;
  } catch (_) {
    return false;
  }
}

async function moneyFor(db, organizationId, years) {
  const fin = require("../controllers/financeController")._internal;
  const yearIds = years.map((year) => year.id);
  const zone = await require("./schoolTime").zoneOf(organizationId).catch(() => "UTC");
  const [currencyRow, oneTime, recurring, paid, overdue] = await Promise.all([
    db.query("SELECT organization_currency FROM organizations WHERE organization_id = $1", [organizationId]),
    db.query(
      `SELECT b.school_year_id AS year_id, to_char(date_trunc('month', COALESCE(b.due_date, b.created_at::date)), 'YYYY-MM') AS month,
              COALESCE(SUM(a.amount), 0)::text AS billed
         FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id
        WHERE a.organization_id = $1 AND COALESCE(b.bill_type, 'one_time') <> 'recurring' AND b.school_year_id = ANY($2::int[])
        GROUP BY 1, 2`,
      [organizationId, yearIds]
    ),
    db.query(
      `SELECT b.bill_id, b.school_year_id AS year_id, b.bill_type, b.recurrence, b.due_date, b.recurrence_end_date, b.term_id,
              b.exclude_non_school_days, tm.end_date AS term_end_date, COALESCE(SUM(a.amount), 0)::float AS amount
         FROM finance_bill_assignments a
         JOIN finance_bills b ON b.bill_id = a.bill_id
         LEFT JOIN terms tm ON tm.term_id = b.term_id
        WHERE a.organization_id = $1 AND COALESCE(b.bill_type, 'one_time') = 'recurring' AND b.school_year_id = ANY($2::int[])
        GROUP BY b.bill_id, tm.end_date`,
      [organizationId, yearIds]
    ),
    db.query(
      `SELECT b.school_year_id AS year_id, to_char(date_trunc('month', p.received_at), 'YYYY-MM') AS month, COALESCE(SUM(p.amount), 0)::text AS collected
         FROM finance_payments p JOIN finance_bills b ON b.bill_id = p.bill_id
        WHERE p.organization_id = $1 AND b.school_year_id = ANY($2::int[])
        GROUP BY 1, 2`,
      [organizationId, yearIds]
    ),
    db.query(
      `SELECT CASE WHEN x.days <= 30 THEN '1-30' WHEN x.days <= 60 THEN '31-60' WHEN x.days <= 90 THEN '61-90' ELSE '90+' END AS bucket,
              COALESCE(SUM(x.owed), 0)::text AS amount, COUNT(*)::int AS bills, COUNT(DISTINCT x.student_id)::int AS students
         FROM (
           SELECT a.student_id, (a.amount + COALESCE(a.late_fee_applied, 0) - COALESCE(a.amount_paid, 0)) AS owed, ((NOW() AT TIME ZONE $2)::date - b.due_date::date) AS days
             FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id
            WHERE a.organization_id = $1 AND a.status <> 'cancelled' AND COALESCE(b.status, 'active') <> 'cancelled' AND b.due_date IS NOT NULL
              AND (COALESCE(b.bill_type, 'one_time') <> 'recurring' OR a.status = 'overdue')
         ) x
        WHERE x.owed > 0.004 AND x.days > 0
        GROUP BY 1`,
      [organizationId, zone]
    ),
  ]);

  const months = new Map(); // `${year}:${YYYY-MM}` -> { billed, collected } in cents
  const bump = (yearId, month, field, cents) => {
    if (!month) return;
    const key = `${yearId}:${month}`;
    if (!months.has(key)) months.set(key, { billed: 0, collected: 0 });
    months.get(key)[field] += cents;
  };
  const toCents = (value) => Math.round(Number(value || 0) * 100);
  oneTime.rows.forEach((row) => bump(row.year_id, row.month, "billed", toCents(row.billed)));
  paid.rows.forEach((row) => bump(row.year_id, row.month, "collected", toCents(row.collected)));
  if (recurring.rows.length) {
    const loader = fin.createBillScheduleContextLoader(db, organizationId);
    for (const bill of recurring.rows) {
      const enriched = await fin.enrichScheduledAssignment({ ...bill, amount: Number(bill.amount) }, loader);
      const dates = (enriched.scheduled_occurrence_dates || []).map((d) => String(d).slice(0, 7)).filter(Boolean);
      dates.forEach((month) => bump(bill.year_id, month, "billed", toCents(bill.amount)));
    }
  }

  // Year totals come from Finance's own Overview so they match it to the cent.
  const totals = new Map();
  for (const year of years) {
    const overview = await fin.loadOverviewStats(organizationId, { school_year_id: year.id });
    const t = overview.totals || {};
    totals.set(year.id, { billed: r2(t.total_billed), collected: r2(t.total_collected), outstanding: r2(t.outstanding) });
  }

  const byBucket = new Map(overdue.rows.map((row) => [row.bucket, row]));
  const buckets = OVERDUE_BUCKETS.map((b) => {
    const row = byBucket.get(b.key) || {};
    return { key: b.key, label: b.label, amount: r2(row.amount), bills: num(row.bills), students: num(row.students) };
  });
  return {
    currency: currencyRow.rows[0]?.organization_currency || "USD",
    years: years.map((year) => {
      const own = [...months.entries()].filter(([key]) => key.startsWith(`${year.id}:`)).sort(([a], [b]) => a.localeCompare(b));
      return {
        year_id: year.id,
        ...(totals.get(year.id) || { billed: 0, collected: 0, outstanding: 0 }),
        months: own.map(([key, v]) => ({ month: key.split(":")[1], billed: r2(v.billed / 100), collected: r2(v.collected / 100) })),
      };
    }),
    overdue: { asOf: await schoolToday(organizationId), buckets, total: r2(buckets.reduce((sum, b) => sum + b.amount, 0)), bills: buckets.reduce((s, b) => s + b.bills, 0) },
  };
}

// ── Putting it together ─────────────────────────────────────────────────────────────────────────
const cache = new BoundedMap(200);
const inFlight = new BoundedMap(100);

function cellOut(cell) {
  const c = cell || emptyCell();
  return {
    students: c.students,
    present: c.att_present,
    marked: c.att_marked,
    attendance_rate: rate(c.att_present, c.att_marked),
    results: c.results,
    passed: c.passed,
    average: c.results ? r1(c.score_sum / c.results) : null,
    pass_rate: rate(c.passed, c.results),
    score_sum: c.score_sum,
  };
}

function build({ years, raw, classNames, staff, attendanceOn, scoped, stored }) {
  const classIds = [...new Set([...raw.byClass.keys()].map((key) => Number(key.split(":")[1])))];
  const classes = classIds
    .map((id) => ({ class_id: id, name: classNames.get(id)?.name || "Removed class", order: classNames.get(id)?.order ?? 2147483647 }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name) || a.class_id - b.class_id)
    .map(({ class_id, name }) => ({ class_id, name, group: gradeGroup(name) }));
  const groupOf = new Map(classes.map((c) => [c.class_id, c.group]));
  const groups = [...new Set(classes.map((c) => c.group))].sort(groupSort);

  const yearsOut = years.map((year) => {
    const c = cellOut(raw.byYear.get(year.id));
    return {
      year_id: year.id, label: year.label, current: year.current, start: year.start, end: year.end, ended: year.ended,
      source: stored.has(year.id) ? "stored" : "live",
      has: { enrollment: c.students > 0, attendance: attendanceOn && c.marked > 0, scores: c.results > 0 },
      ...c,
    };
  });

  const classRows = [];
  years.forEach((year) => {
    classes.forEach((cls) => {
      const cell = raw.byClass.get(classKey(year.id, cls.class_id));
      if (cell) classRows.push({ year_id: year.id, class_id: cls.class_id, group: cls.group, ...cellOut(cell) });
    });
  });
  // Grade levels: the classes of one grade added together.
  const gradeRows = [];
  years.forEach((year) => {
    const sums = new Map();
    classRows.filter((row) => row.year_id === year.id).forEach((row) => {
      if (!sums.has(row.group)) sums.set(row.group, emptyCell());
      const s = sums.get(row.group);
      s.students += row.students; s.att_present += row.present; s.att_marked += row.marked;
      s.results += row.results; s.passed += row.passed; s.score_sum += row.score_sum;
    });
    groups.forEach((group) => { if (sums.has(group)) gradeRows.push({ year_id: year.id, group, ...cellOut(sums.get(group)) }); });
  });

  const months = [];
  raw.byMonth.forEach((cell, key) => {
    const [yearId, month] = key.split(":");
    if (years.some((y) => y.id === Number(yearId))) months.push({ year_id: Number(yearId), month, present: cell.present, marked: cell.marked, attendance_rate: rate(cell.present, cell.marked) });
  });
  months.sort((a, b) => a.year_id - b.year_id || a.month.localeCompare(b.month));

  const staffRows = scoped ? [] : years.map((year) => {
    const s = staff.get(year.id);
    const students = (yearsOut.find((y) => y.year_id === year.id) || {}).students || 0;
    return { year_id: year.id, staff: s ? s.staff : null, students, students_per_staff: s && s.staff > 0 && students > 0 ? r1(students / s.staff) : null, source: s ? s.source : null };
  });

  return {
    years: yearsOut,
    classes,
    groups,
    attendanceOn,
    byClass: classRows.slice(0, ROWS_MAX),
    byGrade: gradeRows,
    attendanceMonths: attendanceOn ? months : [],
    staff: staffRows,
    scoped,
  };
}

// forYears({ organizationId, ids|labels|count, scope: Set|null (a teacher's classes), money: bool })
async function forYears(db, opts) {
  const organizationId = Number(opts.organizationId);
  const today = opts.today || await schoolToday(organizationId);
  const list = await yearList(db, organizationId, today);
  const years = pickYears(list, { ids: opts.yearIds, labels: opts.yearLabels, count: opts.count });
  const scope = opts.scope instanceof Set ? opts.scope : null;
  const wantMoney = !!opts.money && !scope;
  const key = [organizationId, years.map((y) => y.id).join(","), scope ? [...scope].sort().join(".") : "all", wantMoney ? "m" : "", today].join("|");
  if (!opts.fresh) {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return { ...hit.value, available: list };
    if (inFlight.has(key)) return { ...(await inFlight.get(key)), available: list };
  }
  const work = (async () => {
    const { LOW_ATTENDANCE_RATE, PASS_MARK } = statsConstants();
    const attendanceOn = await require("./schoolServices").attendanceOn(db, organizationId).catch(() => true);
    const off = attendanceOn ? await attendanceOffClassIds(db, organizationId) : [];
    const raw = newRaw();
    let storedSet = new Set();
    if (!scope && !opts.liveOnly) {
      const stored = await loadStored(db, organizationId, years.filter((y) => y.ended && y.endedDaysAgo > FROZEN_AFTER_DAYS).map((y) => y.id));
      mergeRaw(raw, stored.raw, [...stored.stored]);
      storedSet = stored.stored;
    }
    const liveYears = years.filter((y) => !storedSet.has(y.id));
    const live = await loadLive(db, organizationId, liveYears, { classIds: scope, offClassIds: off });
    mergeRaw(raw, live, liveYears.map((y) => y.id));
    const ids = [...new Set([...raw.byClass.keys()].map((k) => Number(k.split(":")[1])))];
    const [classNames, staff] = await Promise.all([
      ids.length
        ? db.query("SELECT class_id, class_name, dashboard_sort_order FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[])", [organizationId, ids])
        : Promise.resolve({ rows: [] }),
      scope ? Promise.resolve(new Map()) : staffByYear(db, organizationId, years),
    ]);
    const names = new Map(classNames.rows.map((row) => [Number(row.class_id), { name: row.class_name, order: row.dashboard_sort_order ?? 2147483647 }]));
    const value = build({ years, raw, classNames: names, staff, attendanceOn, scoped: !!scope, stored: storedSet });
    value.passMark = PASS_MARK;
    value.lowAttendance = LOW_ATTENDANCE_RATE;
    value.asOf = new Date().toISOString();
    value.money = wantMoney && years.length ? await moneyFor(db, organizationId, years).catch((error) => { console.error("[schoolTrends] money:", error.message); return null; }) : null;
    return value;
  })();
  inFlight.set(key, work);
  try {
    const value = await work;
    cache.set(key, { value, until: Date.now() + CACHE_SECONDS * 1000 });
    return { ...value, available: list };
  } finally {
    inFlight.delete(key);
  }
}

function forget(organizationId) {
  for (const key of [...cache.keys()]) if (key.startsWith(`${organizationId}|`)) cache.delete(key);
}

// The change from one year to the next in each headline figure, worked out here so nobody has to.
function changes(value) {
  const out = [];
  const list = value.years;
  const pairs = [
    ["students", "Students enrolled", (y) => y.students, "students", 0],
    ["attendance_rate", "Attendance rate", (y) => y.attendance_rate, "points", 1],
    ["average", "Average score", (y) => y.average, "points", 1],
    ["pass_rate", "Pass rate", (y) => y.pass_rate, "points", 1],
  ];
  for (let i = 1; i < list.length; i += 1) {
    pairs.forEach(([key, label, get, unit, digits]) => {
      const from = get(list[i - 1]);
      const to = get(list[i]);
      if (from === null || to === null || from === undefined || to === undefined) return;
      if (key === "students" && (!list[i - 1].has.enrollment || !list[i].has.enrollment)) return;
      const diff = Math.round((to - from) * 10 ** digits) / 10 ** digits;
      out.push({ measure: label, from: list[i - 1].label, to: list[i].label, change: diff, text: diff === 0 ? "no change" : `${diff > 0 ? "up" : "down"} ${Math.abs(diff)} ${unit === "points" ? (Math.abs(diff) === 1 ? "point" : "points") : (Math.abs(diff) === 1 ? "student" : "students")}` });
    });
  }
  return out;
}

// ── CSV (formula-safe cells through the page's own csvCell) ─────────────────────────────────────
const MEASURES = ["enrollment_year", "enrollment_group", "attendance_month", "attendance_group", "scores_year", "scores_group", "staff_year", "money_month", "money_year", "overdue"];

function csvFor(measure, value, { by = "grade", moneyYear = null } = {}) {
  const { csvCell } = require("../controllers/statsController");
  const lines = [];
  const row = (...cells) => lines.push(cells.map(csvCell).join(","));
  const pct = (v) => (v === null || v === undefined ? "" : v);
  const yearLabel = new Map(value.years.map((y) => [y.year_id, y.label]));
  const groupRows = by === "class" ? value.byClass : value.byGrade;
  const nameOf = (r) => (by === "class" ? (value.classes.find((c) => c.class_id === r.class_id) || {}).name : r.group);
  const groupHeader = by === "class" ? "Class" : "Grade level";
  const monthName = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  switch (measure) {
    case "enrollment_year":
      row("School year", "Students enrolled");
      value.years.forEach((y) => row(y.label, y.has.enrollment ? y.students : ""));
      break;
    case "enrollment_group":
      row("School year", groupHeader, "Students enrolled");
      groupRows.forEach((r) => row(yearLabel.get(r.year_id), nameOf(r), r.students));
      break;
    case "attendance_month":
      row("School year", "Month", "Present marks", "All marks", "Attendance rate (%)");
      value.attendanceMonths.forEach((m) => row(yearLabel.get(m.year_id), monthName(m.month), m.present, m.marked, pct(m.attendance_rate)));
      break;
    case "attendance_group":
      row("School year", groupHeader, "Present marks", "All marks", "Attendance rate (%)");
      groupRows.filter((r) => r.marked > 0).forEach((r) => row(yearLabel.get(r.year_id), nameOf(r), r.present, r.marked, pct(r.attendance_rate)));
      break;
    case "scores_year":
      row("School year", "Subject results", "Average score (%)", `Pass rate at ${value.passMark}% (%)`);
      value.years.filter((y) => y.has.scores).forEach((y) => row(y.label, y.results, pct(y.average), pct(y.pass_rate)));
      break;
    case "scores_group":
      row("School year", groupHeader, "Subject results", "Average score (%)", `Pass rate at ${value.passMark}% (%)`);
      groupRows.filter((r) => r.results > 0).forEach((r) => row(yearLabel.get(r.year_id), nameOf(r), r.results, pct(r.average), pct(r.pass_rate)));
      break;
    case "staff_year":
      row("School year", "Staff", "Students enrolled", "Students per staff member", "Where the staff count comes from");
      value.staff.forEach((s) => row(yearLabel.get(s.year_id), s.staff ?? "", s.students, pct(s.students_per_staff), { recorded: "Recorded each night", history: "Class assignments that year", current: "Today", null: "Not recorded" }[s.source] || "Not recorded"));
      break;
    case "money_month": {
      if (!value.money) break;
      row("School year", "Month", "Billed", "Collected");
      value.money.years.filter((y) => !moneyYear || y.year_id === Number(moneyYear)).forEach((y) => y.months.forEach((m) => row(yearLabel.get(y.year_id), monthName(m.month), m.billed.toFixed(2), m.collected.toFixed(2))));
      break;
    }
    case "money_year":
      if (!value.money) break;
      row("School year", "Billed", "Collected", "Still owed");
      value.money.years.forEach((y) => row(yearLabel.get(y.year_id), y.billed.toFixed(2), y.collected.toFixed(2), y.outstanding.toFixed(2)));
      break;
    case "overdue":
      if (!value.money) break;
      row(`Overdue balances as of ${value.money.overdue.asOf}`, "Amount", "Bills", "Students");
      value.money.overdue.buckets.forEach((b) => row(b.label, b.amount.toFixed(2), b.bills, b.students));
      break;
    default:
      return null;
  }
  return lines.length ? lines.join("\r\n") : null;
}

// ── The nightly totals (job school-stats-snapshot) ──────────────────────────────────────────────
async function writeYear(db, organizationId, year, raw, { freeze }) {
  const ids = [0];
  const cols = { students: [], present: [], marked: [], results: [], passed: [], sums: [] };
  const push = (cell) => {
    cols.students.push(cell.students); cols.present.push(cell.att_present); cols.marked.push(cell.att_marked);
    cols.results.push(cell.results); cols.passed.push(cell.passed); cols.sums.push(Number(cell.score_sum).toFixed(2));
  };
  push(raw.byYear.get(year.id) || emptyCell());
  raw.byClass.forEach((cell, key) => {
    if (Number(key.split(":")[0]) !== year.id) return;
    ids.push(Number(key.split(":")[1]));
    push(cell);
  });
  await db.query(
    `INSERT INTO school_stats_class_year (organization_id, school_year_id, class_id, students, att_present, att_marked, results, passed, score_sum, frozen, updated_at)
     SELECT $1, $2, u.class_id, u.students, u.present, u.marked, u.results, u.passed, u.sums, $10, NOW()
       FROM unnest($3::int[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[], $9::numeric[]) AS u(class_id, students, present, marked, results, passed, sums)
     ON CONFLICT (organization_id, school_year_id, class_id) DO UPDATE SET students = EXCLUDED.students, att_present = EXCLUDED.att_present,
       att_marked = EXCLUDED.att_marked, results = EXCLUDED.results, passed = EXCLUDED.passed, score_sum = EXCLUDED.score_sum,
       frozen = EXCLUDED.frozen, updated_at = NOW()`,
    [organizationId, year.id, ids, cols.students, cols.present, cols.marked, cols.results, cols.passed, cols.sums, !!freeze]
  );
  await db.query(
    "DELETE FROM school_stats_class_year WHERE organization_id = $1 AND school_year_id = $2 AND NOT (class_id = ANY($3::int[]))",
    [organizationId, year.id, ids]
  );
  const months = [...raw.byMonth.entries()].filter(([key]) => Number(key.split(":")[0]) === year.id);
  if (months.length) {
    await db.query(
      `INSERT INTO school_stats_monthly (organization_id, school_year_id, month_start, att_present, att_marked, updated_at)
       SELECT $1, $2, (u.m || '-01')::date, u.present, u.marked, NOW()
         FROM unnest($3::text[], $4::int[], $5::int[]) AS u(m, present, marked)
       ON CONFLICT (organization_id, school_year_id, month_start) DO UPDATE SET att_present = EXCLUDED.att_present, att_marked = EXCLUDED.att_marked, updated_at = NOW()`,
      [organizationId, year.id, months.map(([key]) => key.split(":")[1]), months.map(([, c]) => c.present), months.map(([, c]) => c.marked)]
    );
  }
}

// One school: years that are over for a month are counted once and kept; the current year and any that ended
// recently are counted again each night; the month's headcount and staff are recorded as they stand.
async function snapshotSchool(db, organizationId, opts = {}) {
  if (!(await tablesReady(db))) return { skipped: true };
  const today = opts.today || await schoolToday(organizationId);
  const years = (await yearList(db, organizationId, today)).filter((y) => y.hasData && y.started);
  const attendanceOn = await require("./schoolServices").attendanceOn(db, organizationId).catch(() => true);
  const off = attendanceOn ? await attendanceOffClassIds(db, organizationId) : [];
  const { rows: frozenRows } = await db.query(
    "SELECT school_year_id FROM school_stats_class_year WHERE organization_id = $1 AND class_id = 0 AND frozen", [organizationId]
  );
  const frozen = new Set(frozenRows.map((r) => Number(r.school_year_id)));
  let written = 0;
  for (const year of years) {
    const over = year.ended && year.endedDaysAgo > FROZEN_AFTER_DAYS;
    if (frozen.has(year.id)) continue;
    const raw = await loadLive(db, organizationId, [year], { offClassIds: off });
    await writeYear(db, organizationId, year, raw, { freeze: over });
    written += 1;
  }
  const current = years.find((y) => y.current);
  if (current) {
    await db.query(
      `INSERT INTO school_stats_monthly (organization_id, school_year_id, month_start, enrolled, staff, teachers, updated_at)
       SELECT $1, $2, date_trunc('month', $3::date)::date,
              (SELECT COUNT(DISTINCT es.student_id) FROM enrollments e JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
                 JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
                WHERE e.organization_id = $1 AND t.school_year_id = $2 AND COALESCE(t.current, FALSE)),
              COUNT(*)::int, COUNT(*) FILTER (WHERE account_type::text = 'Teacher')::int, NOW()
         FROM users WHERE organization_id = $1 AND COALESCE(on_hold, FALSE) = FALSE AND account_type::text <> 'Driver'
       ON CONFLICT (organization_id, school_year_id, month_start) DO UPDATE SET enrolled = EXCLUDED.enrolled, staff = EXCLUDED.staff,
         teachers = EXCLUDED.teachers, updated_at = NOW()`,
      [organizationId, current.id, today]
    );
  }
  forget(organizationId);
  return { years: written };
}

// Every school that has the feature, one after another with a breath between them.
async function snapshotAll(db, { today = null, pauseMs = 25 } = {}) {
  if (!(await tablesReady(db))) return { schools: 0, skipped: true };
  const features = require("./shards/features");
  const { rows } = await db.query(
    `SELECT DISTINCT sy.organization_id FROM school_years sy JOIN organizations o ON o.organization_id = sy.organization_id
      WHERE COALESCE(o.deleted, FALSE) = FALSE AND COALESCE(o.on_hold, FALSE) = FALSE ORDER BY sy.organization_id`
  );
  let schools = 0;
  for (const { organization_id: organizationId } of rows) {
    if (!features.isOn("school_trends", { organizationId })) continue;
    try {
      // Each school is counted on its own day unless the caller named one.
      await snapshotSchool(db, organizationId, today ? { today } : {});
      schools += 1;
    } catch (error) {
      console.error(`[schoolTrends] school ${organizationId}:`, error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  return { schools };
}

module.exports = {
  MAX_YEARS, DEFAULT_YEARS, FROZEN_AFTER_DAYS, MEASURES, OVERDUE_BUCKETS,
  gradeGroup, groupSort, yearList, pickYears, forYears, forget, changes, csvFor, canSeeMoney, moneyFor,
  loadLive, snapshotSchool, snapshotAll,
};
