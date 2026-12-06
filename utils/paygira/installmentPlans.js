"use strict";

// Installments after a bill exists (feature paygira_installment_requests; 2027-02-08_bill_options.sql).
//
// A family asks to pay what it owes in installments (when the school allows it in PayGira › Settings ›
// Options: `installment_requests`, off until chosen, with `installment_max_parts`), or the school starts a plan
// itself. The school approves (changing the parts, the spacing, the first date and a plan fee), or declines with
// a note. A plan with a fee is OFFERED: the family sees the fee and the total before it accepts; a plan without
// one is made at once.
//
// Making the plan turns the unpaid bills into one installment bill per part (the same bills the New bill panel
// makes: bill_type 'installment'), in the same transaction:
//   * only a share that is wholly unpaid moves (no payment, none on its way, no automatic charge started, not
//     a repeating bill, not already an installment, not from a yearly agreement); nothing already paid is touched;
//   * the old share becomes cancelled with amount 0 and `plan_request_id` set, so every total stays right and
//     a later edit of the old bill can't bring it back;
//   * the parts add up to what was owed plus the plan fee, to the cent; discounts are not taken again (the
//     amounts already had them); a late fee already added is part of what is owed;
//   * a bill one parent pays alone stays that parent's; a child whose bills are split between parents keeps
//     the same split on the parts (shares are per child). A family can't ask for a bill split between parents
//     (it would move the other parent's part); the school can start a plan for it.
// The family is told plainly (bell and one email, no category: billing notices).

const { schemaHas } = require("../schemaHas");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SPACINGS = { month: "every month", "2weeks": "every 2 weeks", week: "every week" };
const MIN_PARTS = 2;
const HARD_MAX_PARTS = 12;
const MAX_OPEN_PER_PARENT = 5;
const fin = () => require("../../controllers/financeController")._internal;
const options = () => require("./billOptions");

class PlanError extends Error {
  constructor(message, status = 400) { super(message); this.name = "PlanError"; this.status = status; }
}

function isOn(organizationId) {
  try { return require("../shards/features").isOn("paygira_installment_requests", { organizationId }); } catch (_) { return false; }
}
async function ready(db) {
  return schemaHas(db, {
    tables: ["finance_installment_requests"],
    columns: [["finance_bills", "plan_request_id"], ["finance_bills", "plan_fee"], ["finance_bill_assignments", "plan_request_id"]],
  }).catch(() => false);
}
async function active(db, organizationId) {
  return isOn(organizationId) && (await ready(db));
}

// What the school chose in PayGira › Settings › Options.
function settingsOf(psp = {}) {
  const on = String(psp.installment_requests || "off") === "on";
  const maxParts = Math.max(MIN_PARTS, Math.min(HARD_MAX_PARTS, Math.floor(Number(psp.installment_max_parts)) || 6));
  return { on, maxParts };
}
async function settingsFor(organizationId, psp = null) {
  return settingsOf(psp || (await fin().loadPspSettings(organizationId).catch(() => ({}))));
}

// ---------- the plan (pure) ----------
function addMonths(day, months) {
  const [y, m, d] = day.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}
function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function datesFor(firstDue, parts, spacing) {
  return Array.from({ length: parts }, (_, i) => (spacing === "month" ? addMonths(firstDue, i) : addDays(firstDue, i * (spacing === "week" ? 7 : 14))));
}
// A DATE column comes back as a local-midnight Date: read it with local parts, never through UTC.
const dayOf = (v) => {
  if (!v) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  return String(v).slice(0, 10);
};
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
// "Today" is the school's day (utils/schoolTime.js): a first payment date is "in the past" by the school's calendar.
const today = (organizationId) => {
  if (organizationId) { try { return require("../schoolTime").todayKey(organizationId); } catch (_e) { /* the server's day below */ } }
  return new Date().toISOString().slice(0, 10);
};
const primeSchool = async (organizationId) => { try { await require("../schoolTime").entryFor(organizationId); } catch (_e) { /* the server's day */ } };

// `owed`: [{ studentId, owed }]. The fee: a flat amount for the whole plan (shared between the children in
// proportion to what each owes) or a percent of what each owes. Each child's parts add up to owed + fee.
function buildPlan({ owed, parts, spacing, firstDue, fee }) {
  const o = options();
  const list = (owed || []).filter((x) => Number(x.owed) > 0);
  const students = list.map((x) => ({ studentId: Number(x.studentId), owed: round2(x.owed) }));
  const total = round2(students.reduce((t, x) => t + Math.round(x.owed * 100), 0) / 100);
  let fees;
  if (fee && fee.kind === "percent" && Number(fee.value) > 0) fees = students.map((s) => round2(s.owed * Number(fee.value) / 100));
  else if (fee && fee.kind === "flat" && Number(fee.value) > 0) fees = o.shareCents(round2(fee.value), students.map((s) => s.owed));
  else fees = students.map(() => 0);
  const dates = datesFor(firstDue, parts, spacing);
  const out = students.map((s, i) => {
    const base = o.splitCents(s.owed, parts);
    const feeParts = o.splitCents(fees[i], parts);
    return {
      studentId: s.studentId, owed: s.owed, fee: fees[i], total: round2(s.owed + fees[i]),
      parts: dates.map((due, k) => ({ n: k + 1, due, base: base[k], fee: feeParts[k], amount: round2(base[k] + feeParts[k]) })),
    };
  });
  const feeTotal = round2(out.reduce((t, s) => t + Math.round(s.fee * 100), 0) / 100);
  return { students: out, owed: total, fee: feeTotal, total: round2(total + feeTotal), dates, parts, spacing };
}

// What a person typed for the terms of a plan.
function cleanTerms(input = {}, { maxParts = HARD_MAX_PARTS, requireDate = true, organizationId = null } = {}) {
  const parts = Math.floor(Number(input.parts));
  if (!Number.isInteger(parts) || parts < MIN_PARTS || parts > maxParts) throw new PlanError(`Choose between ${MIN_PARTS} and ${maxParts} payments.`);
  const spacing = Object.prototype.hasOwnProperty.call(SPACINGS, String(input.spacing)) ? String(input.spacing) : "month";
  let firstDue = null;
  if (input.firstDue || requireDate) {
    firstDue = String(input.firstDue || "").slice(0, 10);
    if (!isDay(firstDue)) throw new PlanError("Choose the date of the first payment.");
    if (firstDue < today(organizationId)) throw new PlanError("Choose a first payment date that isn't in the past.");
  }
  let fee;
  try { fee = options().cleanPlanFee({ kind: input.feeKind, value: input.feeValue }); } catch (error) { throw new PlanError(error.message); }
  return { parts, spacing, firstDue, fee };
}

// ---------- which unpaid shares can move ----------
// Each row says why not (`reason`) or null. `forGuardian`: a family's own request (their children only, nothing split
// between parents). `lock`: inside a transaction, hold the rows.
async function candidates(client, organizationId, assignmentIds, { guardianId = null, lock = false, ignoreRequestId = 0 } = {}) {
  const ids = [...new Set((assignmentIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
  if (!ids.length) return [];
  if (lock) await client.query("SELECT 1 FROM finance_bill_assignments WHERE organization_id = $1 AND assignment_id = ANY($2::int[]) ORDER BY assignment_id FOR UPDATE", [organizationId, ids]);
  const { rows } = await client.query(
    `SELECT a.assignment_id, a.student_id, a.bill_id, a.amount, a.amount_paid, a.late_fee_applied, a.status,
            to_jsonb(a)->>'plan_request_id' AS plan_request_id,
            b.title, b.bill_type, b.status AS bill_status, b.due_date, b.term_id, b.school_year_id, b.accepts_card, b.accepts_cash, b.accepts_transfer,
            b.payment_destination, to_jsonb(b)->>'kind' AS kind,
            s.first_name, s.last_name,
            EXISTS (SELECT 1 FROM finance_payments p WHERE p.assignment_id = a.assignment_id) AS has_payments,
            EXISTS (SELECT 1 FROM finance_pending_stripe_payments sp WHERE sp.assignment_id = a.assignment_id AND sp.status IN ('pending', 'processing') AND sp.updated_at > NOW() - INTERVAL '1 day') AS has_pending,
            EXISTS (SELECT 1 FROM finance_autopay_charges c WHERE c.assignment_id = a.assignment_id AND c.status IN ('charging', 'needs_action', 'paid', 'reversed')) AS has_charge,
            EXISTS (SELECT 1 FROM finance_agreement_bills ab WHERE ab.bill_id = a.bill_id) AS is_agreement,
            EXISTS (SELECT 1 FROM finance_installment_requests r WHERE r.organization_id = $1 AND r.status IN ('pending', 'offered')
                      AND a.assignment_id = ANY(r.assignment_ids) AND r.request_id <> $4) AS in_open_request,
            ($3::int IS NULL OR EXISTS (SELECT 1 FROM guardian_students gs JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
                                        WHERE gs.student_id = a.student_id AND gs.guardian_id = $3)) AS linked
       FROM finance_bill_assignments a
       JOIN finance_bills b ON b.bill_id = a.bill_id AND b.organization_id = a.organization_id
       JOIN students s ON s.student_id = a.student_id AND s.organization_id = $1
      WHERE a.organization_id = $1 AND a.assignment_id = ANY($2::int[])`,
    [organizationId, ids, guardianId || null, Number(ignoreRequestId) || 0]
  ).catch(async (error) => {
    // Before agreements exist there is no finance_agreement_bills to ask.
    if (!/finance_agreement_bills|finance_autopay_charges/.test(String(error.message))) throw error;
    return client.query(
      `SELECT a.assignment_id, a.student_id, a.bill_id, a.amount, a.amount_paid, a.late_fee_applied, a.status,
              to_jsonb(a)->>'plan_request_id' AS plan_request_id,
              b.title, b.bill_type, b.status AS bill_status, b.due_date, b.term_id, b.school_year_id, b.accepts_card, b.accepts_cash, b.accepts_transfer,
              b.payment_destination, to_jsonb(b)->>'kind' AS kind, s.first_name, s.last_name,
              EXISTS (SELECT 1 FROM finance_payments p WHERE p.assignment_id = a.assignment_id) AS has_payments,
              FALSE AS has_pending, FALSE AS has_charge, FALSE AS is_agreement,
              EXISTS (SELECT 1 FROM finance_installment_requests r WHERE r.organization_id = $1 AND r.status IN ('pending', 'offered')
                        AND a.assignment_id = ANY(r.assignment_ids) AND r.request_id <> $4) AS in_open_request,
              ($3::int IS NULL OR EXISTS (SELECT 1 FROM guardian_students gs WHERE gs.student_id = a.student_id AND gs.guardian_id = $3)) AS linked
         FROM finance_bill_assignments a
         JOIN finance_bills b ON b.bill_id = a.bill_id AND b.organization_id = a.organization_id
         JOIN students s ON s.student_id = a.student_id AND s.organization_id = $1
        WHERE a.organization_id = $1 AND a.assignment_id = ANY($2::int[])`,
      [organizationId, ids, guardianId || null, Number(ignoreRequestId) || 0]
    );
  });

  // A bill split between a child's parents, or given to one of them (feature paygira_shared_bills).
  const shares = new Map(); const sole = new Map();
  if (guardianId) {
    const payerShares = require("./payerShares");
    if (await payerShares.enabled(organizationId).catch(() => false) && await payerShares.ready(client).catch(() => false)) {
      const [s, p] = await Promise.all([
        payerShares.sharesFor(client, organizationId, rows.map((r) => r.student_id)),
        payerShares.soleParentsFor(client, organizationId, rows.map((r) => r.assignment_id)),
      ]);
      s.forEach((v, k) => shares.set(Number(k), v)); p.forEach((v, k) => sole.set(Number(k), v));
    }
  }
  const payerShares = require("./payerShares");
  return rows.map((r) => {
    const owed = round2(Number(r.amount) + Number(r.late_fee_applied || 0) - Number(r.amount_paid || 0));
    let reason = null;
    if (!r.linked) reason = "That bill isn't yours.";
    else if (r.plan_request_id) reason = "This bill is already in an installment plan.";
    else if (r.bill_status !== "active" || r.status === "cancelled") reason = "This bill is cancelled.";
    else if (r.status === "paid" || owed <= 0) reason = "This bill is paid.";
    else if (r.bill_type === "recurring") reason = "A repeating bill can't be split into installments.";
    else if (r.bill_type === "installment") reason = "This bill is already one installment of a plan.";
    else if (r.is_agreement) reason = "This bill is part of a yearly agreement, which sets its own payments.";
    else if (r.has_payments || Number(r.amount_paid) > 0) reason = "Part of this bill is already paid, so it stays as it is.";
    else if (r.has_pending) reason = "A payment on this bill is on its way. Try again when it clears.";
    else if (r.has_charge) reason = "An automatic payment has started on this bill.";
    else if (r.in_open_request) reason = "This bill is already in a request for installments.";
    else if (guardianId) {
      const fraction = payerShares.fractionOf({ guardianId, shares: shares.get(Number(r.student_id)), soleParent: sole.get(Number(r.assignment_id)) });
      if (fraction !== null && fraction < 1) reason = "This bill is shared between parents. Ask the school to set up installments.";
    }
    return { ...r, owed, reason, soleParent: sole.get(Number(r.assignment_id)) || null };
  });
}

// ---------- reading ----------
const nameOf = (r) => [r.first_name, r.last_name].filter(Boolean).join(" ");
function describeRequest(r, names = new Map()) {
  return {
    id: r.request_id, status: r.status, startedBy: r.started_by, guardianId: r.guardian_id,
    parts: r.parts, spacing: r.spacing, spacingText: SPACINGS[r.spacing] || SPACINGS.month,
    firstDue: dayOf(r.first_due),
    feeKind: r.fee_kind, feeValue: Number(r.fee_value), owed: Number(r.owed_total), fee: Number(r.fee_total),
    total: round2(Number(r.owed_total) + Number(r.fee_total)),
    familyNote: r.family_note || "", schoolNote: r.school_note || "",
    studentIds: r.student_ids || [], assignmentIds: r.assignment_ids || [], billIds: r.bill_ids || [],
    students: (r.student_ids || []).map((id) => names.get(Number(id))).filter(Boolean),
    plan: r.plan || null,
    createdAt: r.created_at, decidedAt: r.decided_at,
  };
}
async function namesOf(db, organizationId, studentIds) {
  const ids = [...new Set((studentIds || []).map(Number).filter((n) => n > 0))];
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await db.query("SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[])", [organizationId, ids]);
  rows.forEach((r) => map.set(Number(r.student_id), nameOf(r)));
  return map;
}

// The school's list: requests waiting for it (and offers waiting for a family), newest first, with who and what.
async function listForSchool(db, organizationId, { status = null, limit = 100 } = {}) {
  const wanted = status ? [status] : ["pending", "offered"];
  const { rows } = await db.query(
    `SELECT r.*, TRIM(CONCAT_WS(' ', gp.first_name, gp.last_name)) AS parent_name
       FROM finance_installment_requests r
       LEFT JOIN guardian_profiles gp ON gp.guardian_id = r.guardian_id
      WHERE r.organization_id = $1 AND r.status = ANY($2::text[])
      ORDER BY r.created_at DESC LIMIT $3`,
    [organizationId, wanted, Math.max(1, Math.min(200, limit))]
  );
  const names = await namesOf(db, organizationId, rows.flatMap((r) => r.student_ids || []));
  const owed = await candidates(db, organizationId, rows.flatMap((r) => r.assignment_ids || []));
  const byId = new Map(owed.map((c) => [Number(c.assignment_id), c]));
  return rows.map((r) => ({
    ...describeRequest(r, names), parent: r.parent_name || "",
    bills: (r.assignment_ids || []).map((id) => byId.get(Number(id))).filter(Boolean).map((c) => ({ assignmentId: c.assignment_id, title: c.title, student: nameOf(c), owed: c.owed, reason: c.reason })),
  }));
}
async function countForSchool(db, organizationId) {
  const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM finance_installment_requests WHERE organization_id = $1 AND status = 'pending'", [organizationId]).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
}
// A child's open request and past ones (for the family's panel).
async function forStudent(db, organizationId, studentId) {
  const { rows } = await db.query(
    `SELECT r.*, TRIM(CONCAT_WS(' ', gp.first_name, gp.last_name)) AS parent_name
       FROM finance_installment_requests r LEFT JOIN guardian_profiles gp ON gp.guardian_id = r.guardian_id
      WHERE r.organization_id = $1 AND $2::int = ANY(r.student_ids) ORDER BY r.created_at DESC LIMIT 10`,
    [organizationId, studentId]
  ).catch(() => ({ rows: [] }));
  return rows.map((r) => ({ ...describeRequest(r), parent: r.parent_name || "" }));
}

// What a parent's Finance page needs: whether they may ask, which of their bills can move, and their requests.
async function forParent(db, organizationId, guardianId, assignments = []) {
  const out = { shown: false, maxParts: 6, eligible: [], requests: [] };
  if (!(await active(db, organizationId))) return out;
  const settings = await settingsFor(organizationId);
  const mine = await db.query(
    `SELECT r.* FROM finance_installment_requests r WHERE r.organization_id = $1 AND r.guardian_id = $2
        AND (r.status IN ('pending', 'offered') OR r.updated_at > NOW() - INTERVAL '45 days')
      ORDER BY r.created_at DESC LIMIT 12`,
    [organizationId, guardianId]
  );
  const names = await namesOf(db, organizationId, mine.rows.flatMap((r) => r.student_ids || []));
  out.requests = mine.rows.map((r) => describeRequest(r, names));
  // Staff-started offers for this parent's children (no guardian of their own on the row).
  const kids = await db.query("SELECT gs.student_id FROM guardian_students gs JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1 WHERE gs.guardian_id = $2", [organizationId, guardianId]);
  const kidIds = kids.rows.map((r) => Number(r.student_id));
  if (kidIds.length) {
    const offers = await db.query(
      `SELECT r.* FROM finance_installment_requests r WHERE r.organization_id = $1 AND r.started_by = 'school' AND r.status = 'offered'
          AND r.student_ids && $2::int[] AND (r.guardian_id IS NULL OR r.guardian_id <> $3) ORDER BY r.created_at DESC LIMIT 5`,
      [organizationId, kidIds, guardianId]
    );
    const more = await namesOf(db, organizationId, offers.rows.flatMap((r) => r.student_ids || []));
    offers.rows.forEach((r) => out.requests.push(describeRequest(r, more)));
  }
  out.maxParts = settings.maxParts;
  if (!settings.on && !out.requests.length) return out;
  out.shown = true;
  out.askingOn = settings.on;
  if (settings.on && assignments.length) {
    const checked = await candidates(db, organizationId, assignments.map((a) => a.assignment_id), { guardianId });
    out.eligible = checked.filter((c) => !c.reason).map((c) => Number(c.assignment_id));
    out.reasons = Object.fromEntries(checked.filter((c) => c.reason).map((c) => [c.assignment_id, c.reason]));
    out.owed = Object.fromEntries(checked.filter((c) => !c.reason).map((c) => [c.assignment_id, c.owed]));
  }
  return out;
}

// ---------- notices ----------
async function familyContacts(db, organizationId, request) {
  const guardianIds = new Set();
  if (request.guardian_id) guardianIds.add(Number(request.guardian_id));
  if (request.started_by === "school" || !request.guardian_id) {
    const { rows } = await db.query(
      "SELECT DISTINCT gs.guardian_id FROM guardian_students gs JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1 WHERE gs.student_id = ANY($2::int[])",
      [organizationId, request.student_ids || []]
    );
    rows.forEach((r) => guardianIds.add(Number(r.guardian_id)));
  }
  if (!guardianIds.size) return [];
  const { rows } = await db.query(
    `SELECT gp.guardian_id, gp.first_name, COALESCE(NULLIF(gp.email, ''), ga.login_email) AS email
       FROM guardian_profiles gp LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
      WHERE gp.organization_id = $1 AND gp.guardian_id = ANY($2::int[])`,
    [organizationId, [...guardianIds]]
  );
  return rows;
}
const dayText = (day) => (day ? new Date(`${String(day).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : "");
const usd = (amount) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(amount) || 0);

// kind: 'offered' (a plan with a fee to accept), 'approved' (the plan is made), 'declined'.
async function tellFamily(db, organizationId, request, kind, { plan = null, currency = "USD" } = {}) {
  const { createNotification } = require("../notificationService");
  const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../emailHelper");
  const money = (n) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(n) || 0); } catch (_) { return usd(n); } };
  const school = (await db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [organizationId])).rows[0] || {};
  const names = await namesOf(db, organizationId, request.student_ids || []);
  const who = (request.student_ids || []).map((id) => names.get(Number(id))).filter(Boolean).join(" and ");
  const base = (process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");
  const parts = plan ? plan.parts : request.parts;
  const spacing = SPACINGS[plan ? plan.spacing : request.spacing] || "";
  const feeText = plan && plan.fee > 0 ? ` It includes a plan fee of ${money(plan.fee)}.` : "";
  const note = String(request.school_note || "").trim();
  const copy = {
    offered: {
      title: "Please review your installment plan", subject: "Please review your installment plan",
      bell: `${school.organization_name || "Your school"} sent a plan for ${who}: ${parts} payments ${spacing}, ${plan ? money(plan.total) : ""} in all.${feeText} Open Finance (PayGira) to accept it or decline.`,
      lines: [`${escapeHtml(school.organization_name || "Your school")} can set up installments for ${escapeHtml(who)}: ${parts} payments, ${escapeHtml(spacing)}, ${plan ? escapeHtml(money(plan.total)) : ""} in all.${escapeHtml(feeText)}`, "Nothing changes until you accept it on your Finance page."],
      cta: "Review the plan",
    },
    approved: {
      title: "Your installment plan is ready", subject: "Your installment plan is ready",
      bell: `Your installment plan for ${who} is ready: ${parts} payments ${spacing}, ${plan ? money(plan.total) : ""} in all.${feeText}`,
      lines: [`Your installment plan for ${escapeHtml(who)} is ready: ${parts} payments, ${escapeHtml(spacing)}, ${plan ? escapeHtml(money(plan.total)) : ""} in all.${escapeHtml(feeText)}`, "Each payment is its own bill on your Finance page."],
      cta: "See your bills",
    },
    declined: {
      title: "About your request to pay in installments", subject: "About your request to pay in installments",
      bell: `${school.organization_name || "Your school"} couldn't set up installments for ${who}.${note ? ` ${note}` : ""} The bills stay as they were.`,
      lines: [`${escapeHtml(school.organization_name || "Your school")} couldn't set up installments for ${escapeHtml(who)}. The bills stay as they were.`, ...(note ? [`From the school: ${escapeHtml(note)}`] : [])],
      cta: "See your bills",
    },
  }[kind];
  if (!copy) return;
  const people = await familyContacts(db, organizationId, request);
  for (const p of people) {
    await createNotification(db, { orgId: organizationId, recipientType: "guardian", recipientId: Number(p.guardian_id), type: `installment_${kind}`, title: copy.title, body: copy.bell, link: "/guardian/paygira" }).catch(() => null);
    if (!p.email) continue;
    const details = plan && kind !== "declined"
      ? plan.students.flatMap((s) => s.parts.map((pt) => ({ label: `${escapeHtml(names.get(Number(s.studentId)) || "")} · payment ${pt.n}, ${escapeHtml(dayText(pt.due))}`, value: escapeHtml(money(pt.amount)) })))
      : [];
    await require("../emailHelper").sendEmailSafely({
      to: p.email, subject: copy.subject,
      html: renderCleanEmail({
        title: copy.title,
        security: "We never ask for your card number or password by email. Make changes only after signing in at managira.com.",
        greeting: p.first_name ? `Hi ${escapeHtml(p.first_name)},` : "Hello,",
        paragraphs: copy.lines, details: details.slice(0, 24),
        cta: { text: copy.cta, url: `${base}/guardian/paygira` },
        schoolName: school.organization_name || "", organizationId,
      }),
      onBehalfOf: organizationId,
    }, `PayGira installment ${kind}`).catch((error) => console.error("[Installments] email:", error.message));
  }
}

// ---------- asking, offering, approving ----------
async function ownedAssignmentIds(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT a.assignment_id FROM finance_bill_assignments a
       JOIN guardian_students gs ON gs.student_id = a.student_id AND gs.guardian_id = $2
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
      WHERE a.organization_id = $1 AND a.status IN ('pending', 'overdue') ORDER BY a.assignment_id LIMIT 500`,
    [organizationId, guardianId]
  );
  return rows.map((r) => Number(r.assignment_id));
}

// A family asks. `assignmentIds` for one bill (or a few), or `all: true` for every bill that can move.
async function ask(db, organizationId, guardianId, input = {}) {
  if (!(await active(db, organizationId))) throw new PlanError("Installments aren't available.", 404);
  const settings = await settingsFor(organizationId);
  if (!settings.on) throw new PlanError("Your school isn't taking installment requests right now.");
  const terms = cleanTerms({ parts: input.parts, spacing: input.spacing }, { maxParts: settings.maxParts, requireDate: false, organizationId });
  const note = String(input.note || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const open = (await db.query("SELECT COUNT(*)::int AS n FROM finance_installment_requests WHERE organization_id = $1 AND guardian_id = $2 AND status IN ('pending', 'offered')", [organizationId, guardianId])).rows[0].n;
  if (open >= MAX_OPEN_PER_PARENT) throw new PlanError("You already have several requests waiting. Wait for the school to answer them first.");
  const wanted = input.all ? await ownedAssignmentIds(db, organizationId, guardianId) : (Array.isArray(input.assignmentIds) ? input.assignmentIds : [input.assignmentIds]);
  const checked = await candidates(db, organizationId, wanted, { guardianId });
  if (!input.all && checked.length !== new Set(wanted.map(Number).filter(Boolean)).size) throw new PlanError("That bill wasn't found.");
  if (!input.all) {
    const blocked = checked.find((c) => c.reason);
    if (blocked) throw new PlanError(blocked.reason);
  }
  const usable = checked.filter((c) => !c.reason);
  if (!usable.length) throw new PlanError("None of your bills can be moved to installments right now.");
  const owed = round2(usable.reduce((t, c) => t + Math.round(c.owed * 100), 0) / 100);
  const { rows } = await db.query(
    `INSERT INTO finance_installment_requests (organization_id, guardian_id, started_by, student_ids, assignment_ids, parts, spacing, owed_total, family_note, status)
     VALUES ($1, $2, 'family', $3::int[], $4::int[], $5, $6, $7, $8, 'pending') RETURNING *`,
    [organizationId, guardianId, [...new Set(usable.map((c) => Number(c.student_id)))], usable.map((c) => Number(c.assignment_id)), terms.parts, terms.spacing, owed, note || null]
  );
  const request = rows[0];
  const names = await namesOf(db, organizationId, request.student_ids);
  await require("../notificationService").notifyByPermission(db, {
    orgId: organizationId, permission: "paygira_bills", type: "installment_request",
    title: "A family asked to pay in installments",
    body: `${[...names.values()].join(" and ")}: ${terms.parts} payments, ${usd(owed)} owed. Open Finance (PayGira) › Bills to answer.`,
    link: `/account/settings/finance?section=bills&request=${request.request_id}`, refId: request.request_id,
  });
  return request;
}

// The plan for a request's terms from what is owed now (nothing is saved). Used by the preview and by approving.
async function quote(db, organizationId, { assignmentIds, terms, guardianId = null, ignoreRequestId = 0, client = db, lock = false }) {
  const checked = await candidates(client, organizationId, assignmentIds, { guardianId, lock, ignoreRequestId });
  const usable = checked.filter((c) => !c.reason);
  const byStudent = new Map();
  usable.forEach((c) => byStudent.set(Number(c.student_id), (byStudent.get(Number(c.student_id)) || 0) + Math.round(c.owed * 100)));
  const plan = buildPlan({ owed: [...byStudent.entries()].map(([studentId, cts]) => ({ studentId, owed: cts / 100 })), parts: terms.parts, spacing: terms.spacing, firstDue: terms.firstDue, fee: terms.fee });
  return { plan, usable, skipped: checked.filter((c) => c.reason) };
}

function savedPlan(plan, extra = {}) {
  return { ...plan, ...extra };
}

// The school answers a request: change the terms, then make the plan (no fee) or offer it (a fee).
async function approve(db, organizationId, requestId, actor, input = {}) {
  const row = (await db.query("SELECT * FROM finance_installment_requests WHERE organization_id = $1 AND request_id = $2", [organizationId, requestId])).rows[0];
  if (!row) throw new PlanError("That request wasn't found.", 404);
  if (!["pending", "offered"].includes(row.status)) throw new PlanError("That request has already been answered.");
  await primeSchool(organizationId);
  const terms = cleanTerms(input, { maxParts: HARD_MAX_PARTS, organizationId });
  const note = String(input.note || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const q = await quote(db, organizationId, { assignmentIds: row.assignment_ids, terms, ignoreRequestId: requestId });
  if (!q.usable.length) throw new PlanError(`Nothing on this request can move to installments any more. ${q.skipped[0] ? q.skipped[0].reason : ""}`.trim());
  const studentIds = [...new Set(q.usable.map((c) => Number(c.student_id)))];
  const usableIds = q.usable.map((c) => Number(c.assignment_id));
  const sets = {
    parts: terms.parts, spacing: terms.spacing, firstDue: terms.firstDue, feeKind: terms.fee.kind, feeValue: terms.fee.value,
    owed: q.plan.owed, fee: q.plan.fee, note, studentIds, assignmentIds: usableIds,
  };
  if (q.plan.fee > 0) {
    // A plan with a fee waits for the family to accept it.
    const { rows } = await db.query(
      `UPDATE finance_installment_requests SET status = 'offered', parts = $3, spacing = $4, first_due = $5, fee_kind = $6, fee_value = $7, owed_total = $8, fee_total = $9,
              school_note = NULLIF($10, ''), student_ids = $11::int[], assignment_ids = $12::int[], plan = $13::jsonb, decided_by = $14, decided_at = now(), updated_at = now()
        WHERE organization_id = $1 AND request_id = $2 AND status IN ('pending', 'offered') RETURNING *`,
      [organizationId, requestId, sets.parts, sets.spacing, sets.firstDue, sets.feeKind, sets.feeValue, sets.owed, sets.fee, sets.note, studentIds, usableIds, JSON.stringify(q.plan), actor && actor.userId || null]
    );
    if (!rows.length) throw new PlanError("That request has already been answered.");
    await tellFamily(db, organizationId, rows[0], "offered", { plan: q.plan });
    return { status: "offered", request: rows[0], plan: q.plan, skipped: q.skipped };
  }
  const made = await execute(db, organizationId, requestId, { terms, note, actor, expectStatus: ["pending", "offered"] });
  return { status: "approved", ...made, skipped: q.skipped };
}

// The school starts a plan on bills that are already out (a student's unpaid bills).
async function start(db, organizationId, actor, input = {}) {
  if (!(await active(db, organizationId))) throw new PlanError("Installments aren't available.", 404);
  await primeSchool(organizationId);
  const terms = cleanTerms(input, { maxParts: HARD_MAX_PARTS, organizationId });
  const note = String(input.note || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const wanted = [...new Set((Array.isArray(input.assignmentIds) ? input.assignmentIds : [input.assignmentIds]).map(Number).filter((n) => n > 0))];
  if (!wanted.length) throw new PlanError("Choose the bill to split.");
  const q = await quote(db, organizationId, { assignmentIds: wanted, terms });
  const blocked = q.skipped[0];
  if (blocked) throw new PlanError(blocked.reason);
  if (!q.usable.length) throw new PlanError("That bill wasn't found.");
  const studentIds = [...new Set(q.usable.map((c) => Number(c.student_id)))];
  const { rows } = await db.query(
    `INSERT INTO finance_installment_requests (organization_id, guardian_id, started_by, student_ids, assignment_ids, parts, spacing, first_due, fee_kind, fee_value, owed_total, fee_total, school_note, status, created_by)
     VALUES ($1, NULL, 'school', $2::int[], $3::int[], $4, $5, $6, $7, $8, $9, $10, NULLIF($11, ''), 'pending', $12) RETURNING *`,
    [organizationId, studentIds, q.usable.map((c) => Number(c.assignment_id)), terms.parts, terms.spacing, terms.firstDue, terms.fee.kind, terms.fee.value, q.plan.owed, q.plan.fee, note, actor && actor.userId || null]
  );
  const request = rows[0];
  if (q.plan.fee > 0) {
    const upd = await db.query("UPDATE finance_installment_requests SET status = 'offered', plan = $3::jsonb, decided_by = $4, decided_at = now(), updated_at = now() WHERE organization_id = $1 AND request_id = $2 RETURNING *", [organizationId, request.request_id, JSON.stringify(q.plan), actor && actor.userId || null]);
    await tellFamily(db, organizationId, upd.rows[0], "offered", { plan: q.plan });
    return { status: "offered", request: upd.rows[0], plan: q.plan };
  }
  const made = await execute(db, organizationId, request.request_id, { terms, note, actor, expectStatus: ["pending"] });
  return { status: "approved", ...made };
}

async function decline(db, organizationId, requestId, actor, noteInput) {
  const note = String(noteInput || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!note) throw new PlanError("Write a short note for the family saying why.");
  const { rows } = await db.query(
    `UPDATE finance_installment_requests SET status = 'declined', school_note = $3, decided_by = $4, decided_at = now(), updated_at = now()
      WHERE organization_id = $1 AND request_id = $2 AND status IN ('pending', 'offered') RETURNING *`,
    [organizationId, requestId, note, actor && actor.userId || null]
  );
  if (!rows.length) throw new PlanError("That request has already been answered.");
  await tellFamily(db, organizationId, rows[0], "declined");
  return rows[0];
}

// The family answers an offer (or takes back a request).
async function respond(db, organizationId, guardianId, requestId, action) {
  const row = (await db.query("SELECT * FROM finance_installment_requests WHERE organization_id = $1 AND request_id = $2", [organizationId, requestId])).rows[0];
  if (!row) throw new PlanError("That request wasn't found.", 404);
  const mine = Number(row.guardian_id) === Number(guardianId)
    || (row.started_by === "school" && (await db.query("SELECT 1 FROM guardian_students gs JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1 WHERE gs.guardian_id = $2 AND gs.student_id = ANY($3::int[]) LIMIT 1", [organizationId, guardianId, row.student_ids])).rows.length > 0);
  if (!mine) throw new PlanError("That request wasn't found.", 404);
  if (action === "withdraw") {
    if (row.started_by === "school" || row.status !== "pending") throw new PlanError("That request can't be taken back.");
    await db.query("UPDATE finance_installment_requests SET status = 'withdrawn', updated_at = now() WHERE request_id = $1 AND status = 'pending'", [requestId]);
    return { status: "withdrawn" };
  }
  if (row.status !== "offered") throw new PlanError("There is no plan waiting for you to answer.");
  if (action === "refuse") {
    await db.query("UPDATE finance_installment_requests SET status = 'declined', school_note = COALESCE(school_note, '') || CASE WHEN COALESCE(school_note, '') = '' THEN '' ELSE ' ' END || 'The family declined the plan.', updated_at = now() WHERE request_id = $1 AND status = 'offered'", [requestId]);
    return { status: "declined" };
  }
  if (action !== "accept") throw new PlanError("Choose Accept or Decline.");
  const terms = { parts: row.parts, spacing: row.spacing, firstDue: dayOf(row.first_due), fee: { kind: row.fee_kind, value: Number(row.fee_value) } };
  await primeSchool(organizationId);
  if (terms.firstDue < today(organizationId)) throw new PlanError("The first payment date has passed. Ask the school to send the plan again.");
  const made = await execute(db, organizationId, requestId, { terms, note: row.school_note || "", actor: null, expectStatus: ["offered"], expectTotal: round2(Number(row.owed_total) + Number(row.fee_total)), acceptedBy: guardianId });
  return { status: "approved", ...made };
}

// Make the plan: one installment bill per part for each child, the old shares closed, all in one transaction.
async function execute(db, organizationId, requestId, { terms, note = "", actor = null, expectStatus = ["pending"], expectTotal = null, acceptedBy = null }) {
  const client = await db.connect();
  let committed = null;
  try {
    await client.query("BEGIN");
    const request = (await client.query("SELECT * FROM finance_installment_requests WHERE organization_id = $1 AND request_id = $2 FOR UPDATE", [organizationId, requestId])).rows[0];
    if (!request) throw new PlanError("That request wasn't found.", 404);
    if (!expectStatus.includes(request.status)) throw new PlanError("That request has already been answered.");
    const q = await quote(client, organizationId, { assignmentIds: request.assignment_ids, terms, ignoreRequestId: requestId, client, lock: true });
    if (!q.usable.length) throw new PlanError(`Nothing can move to installments any more. ${q.skipped[0] ? q.skipped[0].reason : ""}`.trim());
    if (expectTotal != null && Math.abs(q.plan.total - expectTotal) > 0.004) throw new PlanError("What is owed has changed since the plan was made. Ask the school to send it again.");
    const fin_ = fin();
    const o = options();
    const sources = q.usable;
    const sameBill = new Set(sources.map((c) => Number(c.bill_id))).size === 1;
    const titleBase = sameBill ? sources[0].title : "Installment plan";
    const first = sources[0];
    const kind = sameBill ? first.kind || null : null;
    const description = sameBill ? `Part of your installment plan for ${first.title}.` : `Part of your installment plan for ${[...new Set(sources.map((c) => c.title))].slice(0, 4).join(", ")}.`;
    const billIds = [];
    const madeAssignments = [];
    const actorId = (actor && actor.userId) || null;
    for (const student of q.plan.students) {
      const own = sources.filter((c) => Number(c.student_id) === student.studentId);
      const soleParents = new Set(own.map((c) => c.soleParent).filter(Boolean).map(Number));
      const sole = own.every((c) => c.soleParent) && soleParents.size === 1 ? [...soleParents][0] : null;
      for (const part of student.parts) {
        const billId = (await client.query(
          `INSERT INTO finance_bills (organization_id, title, description, amount, bill_type, applies_to, school_year_id, term_id, due_date,
                                     accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status, created_by, payment_destination, target_student_ids)
           VALUES ($1, $2, $3, $4, 'installment', 'students', $5, $6, $7, $8, $9, $10, FALSE, FALSE, 'active', $11, $12, $13::int[]) RETURNING bill_id`,
          [organizationId, `${titleBase} · payment ${part.n} of ${terms.parts}`, description, part.amount, first.school_year_id, first.term_id, part.due,
            first.accepts_card, first.accepts_cash, first.accepts_transfer, actorId, first.payment_destination, [student.studentId]]
        )).rows[0].bill_id;
        await o.saveForBill(client, organizationId, billId, { kind, planFee: part.fee, planRequestId: requestId });
        await fin_.syncBillAssignmentsForAudience(client, organizationId, billId, {
          appliesTo: "students", schoolYearId: first.school_year_id, termId: first.term_id, targetStudentIds: [student.studentId], amount: part.amount, dueDate: part.due, status: "active",
        });
        const made = (await client.query("SELECT assignment_id, amount FROM finance_bill_assignments WHERE bill_id = $1 AND student_id = $2", [billId, student.studentId])).rows[0];
        if (!made || Math.round(Number(made.amount) * 100) !== Math.round(part.amount * 100)) throw new PlanError("That plan couldn't be made because a payment's amount didn't come out right. Nothing was changed.");
        if (sole) await client.query("INSERT INTO finance_assignment_payer (assignment_id, organization_id, guardian_id) VALUES ($1, $2, $3) ON CONFLICT (assignment_id) DO NOTHING", [made.assignment_id, organizationId, sole]).catch(() => null);
        billIds.push(billId);
        madeAssignments.push(Number(made.assignment_id));
      }
    }
    // The totals agree to the cent: what the new shares add up to is what was owed plus the fee.
    const sum = (await client.query("SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::bigint AS c FROM finance_bill_assignments WHERE assignment_id = ANY($1::int[])", [madeAssignments])).rows[0].c;
    if (Number(sum) !== Math.round(q.plan.total * 100)) throw new PlanError("That plan's payments didn't add up to what is owed. Nothing was changed.");
    // The old shares are closed (cancelled, nothing owed) and say which request took them over.
    const closed = await client.query(
      `UPDATE finance_bill_assignments SET status = 'cancelled', amount = 0, late_fee_applied = 0, plan_request_id = $3, updated_at = now()
        WHERE organization_id = $1 AND assignment_id = ANY($2::int[]) AND amount_paid = 0 RETURNING assignment_id`,
      [organizationId, sources.map((c) => Number(c.assignment_id)), requestId]
    );
    if (closed.rows.length !== sources.length) throw new PlanError("A bill changed while the plan was being made. Nothing was changed.");
    const snapshot = savedPlan(q.plan, { was: sources.map((c) => ({ assignmentId: Number(c.assignment_id), billId: Number(c.bill_id), title: c.title, studentId: Number(c.student_id), amount: round2(c.amount), late: round2(c.late_fee_applied) })) });
    const updated = (await client.query(
      `UPDATE finance_installment_requests SET status = 'approved', parts = $3, spacing = $4, first_due = $5, fee_kind = $6, fee_value = $7, owed_total = $8, fee_total = $9,
              student_ids = $10::int[], assignment_ids = $11::int[], bill_ids = $12::int[], plan = $13::jsonb, school_note = COALESCE(NULLIF($14, ''), school_note),
              decided_by = COALESCE($15, decided_by), decided_at = COALESCE(decided_at, now()), updated_at = now()
        WHERE request_id = $1 AND organization_id = $2 RETURNING *`,
      [requestId, organizationId, terms.parts, terms.spacing, terms.firstDue, terms.fee.kind, terms.fee.value, q.plan.owed, q.plan.fee,
        q.plan.students.map((s) => s.studentId), sources.map((c) => Number(c.assignment_id)), billIds, JSON.stringify(snapshot), note, actorId]
    )).rows[0];
    await client.query("COMMIT");
    committed = { request: updated, plan: q.plan, billIds, acceptedBy };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  try { fin().invalidateFinanceCache(organizationId); } catch (_) { /* cache only */ }
  await tellFamily(db, organizationId, committed.request, "approved", { plan: committed.plan }).catch((error) => console.error("[Installments] notice:", error.message));
  return committed;
}

module.exports = {
  PlanError, SPACINGS, MIN_PARTS, HARD_MAX_PARTS, isOn, ready, active, settingsOf, settingsFor, buildPlan, cleanTerms, datesFor, candidates,
  listForSchool, countForSchool, forStudent, forParent, ask, quote, approve, start, decline, respond, execute, describeRequest,
};
