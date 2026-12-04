"use strict";

// Bills shared between parents (feature paygira_shared_bills). A child's bills are paid by the
// whole family unless the school shares them: each linked parent gets a percentage
// (finance_payer_shares), and one bill can be given to one parent alone (finance_assignment_payer).
// A parent's share of a bill counts only the payments they made (finance_payments.paid_by_guardian),
// and never more than the bill still owes, so a payment the office records for the family still
// lowers what both parents see. With no rows, nothing changes: every parent sees and pays it all.

const { schemaHas } = require("../schemaHas");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function ready(db) {
  return schemaHas(db, {
    tables: ["finance_payer_shares", "finance_assignment_payer"],
    columns: [["finance_payments", "paid_by_guardian"]],
  }).catch(() => false);
}

function isOn(organizationId) {
  try { return require("../shards/features").isOn("paygira_shared_bills", { organizationId }); } catch (_) { return false; }
}
// On for this school: the feature, and not switched off in Finance › Settings (utils/paygira/schoolOptions.js).
async function enabled(organizationId) {
  if (!isOn(organizationId)) return false;
  return (await require("./schoolOptions").optionsFor(organizationId)).sharedBills;
}

// Each child's shares: Map student_id -> [{ guardianId, percent }].
async function sharesFor(db, organizationId, studentIds) {
  const ids = [...new Set((studentIds || []).map(Number).filter((n) => n > 0))];
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await db.query(
    `SELECT student_id, guardian_id, percent FROM finance_payer_shares
      WHERE organization_id = $1 AND student_id = ANY($2::int[]) ORDER BY percent DESC, guardian_id`,
    [organizationId, ids]
  );
  for (const r of rows) {
    if (!map.has(r.student_id)) map.set(r.student_id, []);
    map.get(r.student_id).push({ guardianId: r.guardian_id, percent: Number(r.percent) });
  }
  return map;
}

// Bills given to one parent: Map assignment_id -> guardian_id.
async function soleParentsFor(db, organizationId, assignmentIds) {
  const ids = [...new Set((assignmentIds || []).map(Number).filter((n) => n > 0))];
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await db.query(
    "SELECT assignment_id, guardian_id FROM finance_assignment_payer WHERE organization_id = $1 AND assignment_id = ANY($2::int[])",
    [organizationId, ids]
  );
  for (const r of rows) map.set(r.assignment_id, r.guardian_id);
  return map;
}

// The part of a bill this parent pays: null when the whole family pays it, else 0..1.
function fractionOf({ guardianId, shares, soleParent }) {
  if (soleParent) return Number(soleParent) === Number(guardianId) ? 1 : 0;
  if (!shares || !shares.length) return null;
  const mine = shares.find((s) => Number(s.guardianId) === Number(guardianId));
  return mine ? Math.max(0, Math.min(1, mine.percent / 100)) : 0;
}

// What counts as paid by one parent on each bill (and each date of a repeating bill): their own
// payments, plus their share of payments nobody is named on (made before the bill was shared, or
// recorded by the office for the family). The parents' parts then add up to what the family owes.
// `fractionOf(assignmentId)` gives this parent's share of each bill.
async function paidBy(db, organizationId, guardianId, assignmentIds, fractionOf = () => 0) {
  const ids = [...new Set((assignmentIds || []).map(Number).filter((n) => n > 0))];
  const total = new Map();
  const byDate = new Map();
  if (!ids.length) return { total, byDate };
  const { rows } = await db.query(
    `SELECT assignment_id, occurrence_date::text AS occurrence_date, (paid_by_guardian IS NULL) AS unnamed,
            COALESCE(SUM(amount), 0) AS paid /* a refund is a negative row (utils/paygira/refunds.js) */
       FROM finance_payments
      WHERE organization_id = $1 AND assignment_id = ANY($3::int[]) AND (paid_by_guardian = $2 OR paid_by_guardian IS NULL)
      GROUP BY assignment_id, occurrence_date, (paid_by_guardian IS NULL)`,
    [organizationId, guardianId, ids]
  );
  for (const r of rows) {
    const amount = r.unnamed ? Number(r.paid) * fractionOf(r.assignment_id) : Number(r.paid);
    total.set(r.assignment_id, round2((total.get(r.assignment_id) || 0) + amount));
    if (r.occurrence_date) {
      if (!byDate.has(r.assignment_id)) byDate.set(r.assignment_id, {});
      const dates = byDate.get(r.assignment_id);
      dates[r.occurrence_date] = round2((dates[r.occurrence_date] || 0) + amount);
    }
  }
  return { total, byDate };
}

// A parent's own view of the family's bills (enriched rows from the parent's Finance page). A
// shared bill shows only this parent's part: `amount` (each date of a repeating bill),
// `scheduled_billed_total`, `amount_paid`, `scheduled_outstanding_total` and `occurrence_payments`
// become theirs, and `share` says so ({ percent, whole }). A bill this parent doesn't pay at all
// is left out and counted in `paidByOthers`. Rows without a share are returned untouched.
async function forParent(db, organizationId, guardianId, assignments) {
  const list = Array.isArray(assignments) ? assignments : [];
  if (!list.length || !(await enabled(organizationId)) || !(await ready(db))) return { assignments: list, paidByOthers: new Map() };
  const [shares, sole] = await Promise.all([
    sharesFor(db, organizationId, list.map((a) => a.student_id)),
    soleParentsFor(db, organizationId, list.map((a) => a.assignment_id)),
  ]);
  const shared = list.filter((a) => fractionOf({ guardianId, shares: shares.get(a.student_id), soleParent: sole.get(a.assignment_id) }) !== null);
  if (!shared.length) return { assignments: list, paidByOthers: new Map() };
  const fractions = new Map(shared.map((a) => [a.assignment_id, fractionOf({ guardianId, shares: shares.get(a.student_id), soleParent: sole.get(a.assignment_id) })]));
  const mine = await paidBy(db, organizationId, guardianId, shared.map((a) => a.assignment_id), (id) => fractions.get(id) || 0);
  const paidByOthers = new Map();
  const out = [];
  for (const a of list) {
    const fraction = fractionOf({ guardianId, shares: shares.get(a.student_id), soleParent: sole.get(a.assignment_id) });
    if (fraction === null) { out.push(a); continue; }
    if (fraction === 0) { paidByOthers.set(a.student_id, (paidByOthers.get(a.student_id) || 0) + 1); continue; }
    const recurring = String(a.bill_type || "") === "recurring";
    const familyOutstanding = Number(a.scheduled_outstanding_total != null
      ? a.scheduled_outstanding_total
      : Math.max(Number(a.amount || 0) + Number(a.late_fee_applied || 0) - Number(a.amount_paid || 0), 0));
    const familyBilled = Number(a.scheduled_billed_total != null ? a.scheduled_billed_total : a.amount || 0) + Number(a.late_fee_applied || 0);
    const myBilled = round2(familyBilled * fraction);
    const myPaid = mine.total.get(a.assignment_id) || 0;
    const myOutstanding = round2(Math.min(familyOutstanding, Math.max(myBilled - myPaid, 0)));
    out.push({
      ...a,
      amount: recurring ? round2(Number(a.amount || 0) * fraction) : myBilled,
      late_fee_applied: 0,
      scheduled_billed_total: myBilled,
      amount_paid: myPaid,
      scheduled_outstanding_total: myOutstanding,
      occurrence_payments: recurring ? (mine.byDate.get(a.assignment_id) || {}) : a.occurrence_payments,
      share: { percent: round2(fraction * 100), whole: fraction === 1 },
    });
  }
  return { assignments: out, paidByOthers };
}

// For a payment this parent is about to make on one bill: null (the whole family pays: no limit
// beyond the bill's), or { fraction, outstanding, perDate(date, dayAmount) } where outstanding is
// the most they can pay now and perDate is what's left of their part of one date.
async function limitFor(db, organizationId, guardianId, row) {
  if (!row || !(await enabled(organizationId)) || !(await ready(db))) return null;
  const [shares, sole] = await Promise.all([
    sharesFor(db, organizationId, [row.student_id]),
    soleParentsFor(db, organizationId, [row.assignment_id]),
  ]);
  const fraction = fractionOf({ guardianId, shares: shares.get(row.student_id), soleParent: sole.get(row.assignment_id) });
  if (fraction === null) return null;
  const mine = await paidBy(db, organizationId, guardianId, [row.assignment_id], () => fraction);
  const paidDates = mine.byDate.get(row.assignment_id) || {};
  const familyOutstanding = Math.max(Number(row.amount || 0) + Number(row.late_fee_applied || 0) - Number(row.amount_paid || 0), 0);
  const myBilled = round2((Number(row.amount || 0) + Number(row.late_fee_applied || 0)) * fraction);
  return {
    fraction,
    outstanding: round2(Math.min(familyOutstanding, Math.max(myBilled - (mine.total.get(row.assignment_id) || 0), 0))),
    perDate: (date, familyLeftForDate) => round2(Math.min(
      Math.max(Number(familyLeftForDate) || 0, 0),
      Math.max(round2(Number(row.amount || 0) * fraction) - (paidDates[date] || 0), 0)
    )),
  };
}

// The school's view of one child (the student ledger): the linked parents, the shares, and which
// bills one parent pays alone.
async function forStudent(db, organizationId, studentId) {
  const [parentsR, shares, billsR] = await Promise.all([
    db.query(
      `SELECT gp.guardian_id, gp.first_name, gp.last_name, gs.relationship
         FROM guardian_students gs
         JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
        WHERE gs.student_id = $2
        ORDER BY gp.first_name, gp.last_name`,
      [organizationId, studentId]
    ),
    sharesFor(db, organizationId, [studentId]),
    db.query(
      `SELECT ap.assignment_id, ap.guardian_id FROM finance_assignment_payer ap
         JOIN finance_bill_assignments a ON a.assignment_id = ap.assignment_id
        WHERE ap.organization_id = $1 AND a.student_id = $2`,
      [organizationId, studentId]
    ),
  ]);
  const list = shares.get(Number(studentId)) || [];
  const percentOf = new Map(list.map((s) => [Number(s.guardianId), s.percent]));
  return {
    shared: list.length > 0,
    parents: parentsR.rows.map((p) => ({
      guardianId: p.guardian_id,
      name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || "Parent",
      relationship: p.relationship || "",
      percent: percentOf.has(Number(p.guardian_id)) ? percentOf.get(Number(p.guardian_id)) : null,
    })),
    soleParents: Object.fromEntries(billsR.rows.map((r) => [r.assignment_id, r.guardian_id])),
  };
}

class ShareError extends Error {}

// Save how a child's bills are paid. `shares`: [{ guardianId, percent }] (empty: the whole family
// pays), adding up to 100, only parents linked to the child. `soleParents`: { assignmentId:
// guardianId | "" } for bills one parent pays alone (empty clears it). One transaction.
async function save(db, organizationId, studentId, { shares = [], soleParents = {}, userId = null } = {}) {
  const linked = new Set((await db.query(
    `SELECT gs.guardian_id FROM guardian_students gs
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
       JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
      WHERE gs.student_id = $2`,
    [organizationId, studentId]
  )).rows.map((r) => Number(r.guardian_id)));
  if (!linked.size) throw new ShareError("This student has no parent accounts linked yet.");
  const clean = (shares || [])
    .map((s) => ({ guardianId: Number(s.guardianId), percent: round2(s.percent) }))
    .filter((s) => s.guardianId > 0 && s.percent > 0);
  if (clean.some((s) => !linked.has(s.guardianId))) throw new ShareError("Only parents linked to this student can share the bills.");
  if (new Set(clean.map((s) => s.guardianId)).size !== clean.length) throw new ShareError("Each parent can be listed once.");
  if (clean.some((s) => s.percent > 100)) throw new ShareError("A share can't be more than 100%.");
  if (clean.length && Math.abs(clean.reduce((sum, s) => sum + s.percent, 0) - 100) > 0.001) {
    throw new ShareError("The shares must add up to 100%.");
  }
  if (clean.length === 1) throw new ShareError("Share the bills between at least two parents, or choose The whole family.");
  const soleEntries = Object.entries(soleParents || {})
    .map(([assignmentId, guardianId]) => [Number(assignmentId), guardianId === "" || guardianId == null ? null : Number(guardianId)])
    .filter(([assignmentId]) => assignmentId > 0);
  if (soleEntries.some(([, g]) => g !== null && !linked.has(g))) throw new ShareError("Only parents linked to this student can pay a bill.");
  const ownBills = new Set((await db.query(
    "SELECT assignment_id FROM finance_bill_assignments WHERE organization_id = $1 AND student_id = $2",
    [organizationId, studentId]
  )).rows.map((r) => Number(r.assignment_id)));
  if (soleEntries.some(([id]) => !ownBills.has(id))) throw new ShareError("That bill isn't this student's.");

  const client = typeof db.connect === "function" ? await db.connect() : db;
  const release = client !== db;
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM finance_payer_shares WHERE organization_id = $1 AND student_id = $2", [organizationId, studentId]);
    if (clean.length) {
      await client.query(
        `INSERT INTO finance_payer_shares (organization_id, student_id, guardian_id, percent, updated_by)
         SELECT $1, $2, g, p, $5 FROM unnest($3::int[], $4::numeric[]) AS t(g, p)`,
        [organizationId, studentId, clean.map((s) => s.guardianId), clean.map((s) => s.percent), userId]
      );
    }
    const clear = soleEntries.filter(([, g]) => g === null).map(([id]) => id);
    const set = soleEntries.filter(([, g]) => g !== null);
    if (clear.length) {
      await client.query("DELETE FROM finance_assignment_payer WHERE organization_id = $1 AND assignment_id = ANY($2::int[])", [organizationId, clear]);
    }
    if (set.length) {
      await client.query(
        `INSERT INTO finance_assignment_payer (assignment_id, organization_id, guardian_id, updated_by)
         SELECT a, $1, g, $4 FROM unnest($2::int[], $3::int[]) AS t(a, g)
         ON CONFLICT (assignment_id) DO UPDATE SET guardian_id = EXCLUDED.guardian_id, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [organizationId, set.map(([id]) => id), set.map(([, g]) => g), userId]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (release) client.release();
  }
}

module.exports = { ready, isOn, enabled, sharesFor, soleParentsFor, fractionOf, paidBy, forParent, limitFor, forStudent, save, ShareError, round2 };
