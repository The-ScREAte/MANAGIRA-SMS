"use strict";

// What a family owes today, apart from what is only scheduled. A repeating bill is one row that stands for
// every date of its schedule, and a yearly agreement or installment plan is several bills with dates months
// apart, so "what is owed" as a single sum counts money that isn't due yet. This is the one place that splits
// the two: an assignment is due once its date (or, for a repeating bill, each date) has come.

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const dayKey = (v) => String(v || "").slice(0, 10);

// Today as a school day key (YYYY-MM-DD). Due dates are plain days, so "today" is the school's day:
// pass the school's zone (or id) to get it; with nothing it is the server's (UTC) day, as before.
// Callers that have a request pass localDate.todayKeyFor(req) as `day` instead.
function today(zone) {
  if (zone) {
    try { return require("../schoolTime").todayKey(zone); } catch (_e) { /* the server's day below */ }
  }
  return new Date().toISOString().slice(0, 10);
}

// What this assignment owes on or before `day`. `a` is an assignment row as the parent's and staff pages
// read them: amount (per date for a repeating bill), amount_paid, late_fee_applied, bill_type, due_date,
// and for a repeating bill scheduled_occurrence_dates and occurrence_payments (date -> paid so far).
function dueNowOf(a, day = today()) {
  const type = String(a.bill_type || "");
  const late = Number(a.late_fee_applied || 0);
  if (type !== "recurring") {
    const owed = Math.max(Number(a.amount || 0) + late - Number(a.amount_paid || 0), 0);
    const due = dayKey(a.due_date);
    return !due || due <= day ? round2(owed) : 0;
  }
  const paid = a.occurrence_payments || {};
  const dates = (a.scheduled_occurrence_dates || []).map(dayKey).filter((d) => d && d <= day);
  const each = Number(a.amount || 0);
  const owed = dates.reduce((sum, d) => sum + Math.max(each - Number(paid[d] || 0), 0), 0);
  return round2(owed > 0 ? owed + late : 0);
}

// The assignments' due-now total, never more than what they still owe in all (a shared bill shows a parent's
// part, which can be smaller than the family's).
function sumDueNow(list, day = today()) {
  return round2((list || []).reduce((sum, a) => {
    const all = a.scheduled_outstanding_total != null
      ? Number(a.scheduled_outstanding_total)
      : Math.max(Number(a.amount || 0) + Number(a.late_fee_applied || 0) - Number(a.amount_paid || 0), 0);
    return sum + Math.min(dueNowOf(a, day), Math.max(all, 0));
  }, 0));
}

// What was paid on each date of repeating bills: Map-like object assignmentId -> { date: paid }.
async function occurrencePayments(db, organizationId, assignmentIds) {
  const ids = (assignmentIds || []).filter((x) => x != null);
  if (!ids.length) return {};
  const { rows } = await db.query(
    `SELECT assignment_id, occurrence_date::text AS occurrence_date, COALESCE(SUM(amount), 0) AS paid_amount
       FROM finance_payments
      WHERE organization_id = $1 AND assignment_id = ANY($2::int[]) AND occurrence_date IS NOT NULL
      GROUP BY assignment_id, occurrence_date`,
    [organizationId, ids]
  );
  const out = {};
  for (const r of rows) {
    const key = String(r.assignment_id);
    if (!out[key]) out[key] = {};
    out[key][r.occurrence_date] = Number(r.paid_amount || 0);
  }
  return out;
}

module.exports = { dueNowOf, sumDueNow, occurrencePayments, today };
