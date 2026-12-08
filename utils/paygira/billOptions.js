"use strict";

// More ways to make a bill (feature finance_bill_options; 2027-02-08_bill_options.sql):
//   kind            what the bill is for: Tuition, Lunch, Trip, Books, Uniform, Other, or a kind the school added
//   items           several named items on one bill; the bill's amount is their total, the invoice lists each
//   student_amounts a different amount for a few students (everyone else owes the bill's amount)
//   late fee        an amount or a percent of what the student was billed, added ONCE by a daily job once the
//                   bill is `late_fee_after_days` late and still owes something (never for a repeating bill)
//   plan fee        a flat fee or a percent added to an installment plan, spread over its parts; each part's share
//                   is finance_bills.plan_fee and part of its amount (it shows as its own line on the invoice)
// Everything here reads the new columns through to_jsonb or checks they exist first, so the code runs before the
// migration, and a bill made without any of it behaves exactly as it always did.

const { schemaHas } = require("../schemaHas");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cents = (n) => Math.round(round2(n) * 100);
const MAX_MONEY = 10000000;
const BUILT_IN_KINDS = ["Tuition", "Lunch", "Trip", "Books", "Uniform", "Other"];
const MAX_ITEMS = 20;

class BillOptionError extends Error {
  constructor(message, status = 400) { super(message); this.name = "BillOptionError"; this.status = status; }
}

function isOn(organizationId) {
  try { return require("../shards/features").isOn("finance_bill_options", { organizationId }); } catch (_) { return false; }
}
async function ready(db) {
  return schemaHas(db, {
    tables: ["finance_bill_items", "finance_bill_kinds"],
    columns: [["finance_bills", "kind"], ["finance_bills", "late_fee_kind"], ["finance_bills", "student_amounts"], ["finance_bills", "plan_fee"],
      ["finance_bills", "plan_request_id"], ["finance_bill_assignments", "late_fee_applied_at"], ["finance_bill_assignments", "plan_request_id"]],
  }).catch(() => false);
}
// On for this school and its tables exist.
async function active(db, organizationId) {
  return isOn(organizationId) && (await ready(db));
}

// Split an amount into `count` parts in whole cents, the cents left over on the last one.
function splitCents(amount, count) {
  const total = cents(amount);
  const n = Math.max(1, Math.floor(count));
  const part = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - part * (n - 1) : part) / 100);
}
// Share `amount` between weights in whole cents, the largest remainders getting the odd cents, so the shares add up exactly.
function shareCents(amount, weights) {
  const total = cents(amount);
  const sum = weights.reduce((t, w) => t + Math.max(0, Number(w) || 0), 0);
  if (!weights.length) return [];
  if (!(sum > 0)) return splitCents(amount, weights.length);
  const exact = weights.map((w) => (total * Math.max(0, Number(w) || 0)) / sum);
  const floors = exact.map(Math.floor);
  let left = total - floors.reduce((t, x) => t + x, 0);
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length; k += 1, left -= 1) floors[order[k].i] += 1;
  return floors.map((c) => c / 100);
}

// ---------- kinds ----------
const cleanKind = (value) => {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, 40);
  return text || null;
};
async function kindsFor(db, organizationId) {
  const list = BUILT_IN_KINDS.slice();
  try {
    const { rows } = await db.query("SELECT name FROM finance_bill_kinds WHERE organization_id = $1 ORDER BY lower(name)", [organizationId]);
    const seen = new Set(list.map((k) => k.toLowerCase()));
    for (const r of rows) if (!seen.has(String(r.name).toLowerCase())) { list.push(r.name); seen.add(String(r.name).toLowerCase()); }
  } catch (_) { /* before the migration */ }
  return list;
}
// The school's own kind, kept for next time. Returns the name as the school should see it (an existing one keeps its spelling).
async function addKind(db, organizationId, name) {
  const clean = cleanKind(name);
  if (!clean) throw new BillOptionError("Give the kind a name, such as Field trip.");
  const known = (await kindsFor(db, organizationId)).find((k) => k.toLowerCase() === clean.toLowerCase());
  if (known) return known;
  await db.query(
    "INSERT INTO finance_bill_kinds (organization_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [organizationId, clean]
  );
  return clean;
}

// ---------- what a person typed ----------
function money(value, label = "An amount") {
  const text = String(value == null ? "" : value).trim();
  const n = Number(text);
  if (!text || !Number.isFinite(n) || n <= 0 || n > MAX_MONEY) throw new BillOptionError(`${label} must be a number above zero.`);
  return round2(n);
}
// Items: [{ name, amount }]. Blank rows are dropped; at least two items make a bill with items.
function cleanItems(list) {
  const rows = (Array.isArray(list) ? list : []).filter((r) => r && (String(r.name || "").trim() || String(r.amount == null ? "" : r.amount).trim()));
  if (!rows.length) return { items: [], total: 0 };
  if (rows.length > MAX_ITEMS) throw new BillOptionError(`A bill can have up to ${MAX_ITEMS} items.`);
  if (rows.length < 2) throw new BillOptionError("Add at least two items, or use one amount.");
  const items = rows.map((r, i) => {
    const name = String(r.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!name) throw new BillOptionError(`Give item ${i + 1} a name.`);
    return { name, amount: money(r.amount, `The amount for ${name}`) };
  });
  const total = items.reduce((t, x) => t + cents(x.amount), 0) / 100;
  if (total > MAX_MONEY) throw new BillOptionError("That total is too large.");
  return { items, total: round2(total) };
}
// A different amount for some students: { "<student id>": amount }. Only ids in `allowed` (when given).
function cleanStudentAmounts(input, { allowed = null } = {}) {
  const out = {};
  const entries = Array.isArray(input) ? input.map((r) => [r && r.student_id, r && r.amount]) : Object.entries(input && typeof input === "object" ? input : {});
  for (const [rawId, rawAmount] of entries) {
    if (rawAmount === "" || rawAmount == null) continue;
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (allowed && !allowed.has(id)) continue;
    out[id] = money(rawAmount, "A student's amount");
  }
  return out;
}
const LATE_KINDS = ["amount", "percent"];
function cleanLateFee({ kind, value, days } = {}) {
  const amount = Number(value);
  if (!(amount > 0)) return { kind: null, value: 0, days: 7 };
  if (!Number.isFinite(amount)) throw new BillOptionError("Enter the late fee as a number.");
  const k = LATE_KINDS.includes(String(kind)) ? String(kind) : "amount";
  if (k === "percent" && amount > 100) throw new BillOptionError("A late fee can't be more than 100%.");
  if (amount > MAX_MONEY) throw new BillOptionError("That late fee is too large.");
  const raw = String(days == null ? "" : days).trim();
  const d = raw === "" ? 7 : Math.max(0, Math.min(365, Math.floor(Number(raw)) || 0));
  return { kind: k, value: round2(amount), days: d };
}
function cleanPlanFee({ kind, value } = {}) {
  const k = ["flat", "percent"].includes(String(kind)) ? String(kind) : "none";
  const amount = Number(value);
  if (k === "none" || !(amount > 0)) return { kind: "none", value: 0 };
  if (!Number.isFinite(amount) || amount > MAX_MONEY) throw new BillOptionError("Enter the plan fee as a number.");
  if (k === "percent" && amount > 100) throw new BillOptionError("A plan fee can't be more than 100%.");
  return { kind: k, value: round2(amount) };
}
// What a plan fee comes to on a total: a flat fee, or a percent of it (simple, never compounding).
function planFeeOn(fee, total) {
  if (!fee || fee.kind === "none" || !(Number(fee.value) > 0)) return 0;
  return fee.kind === "percent" ? round2((Number(total) || 0) * Number(fee.value) / 100) : round2(fee.value);
}

// ---------- late fees, in words ----------
function lateFeeText(bill) {
  const value = Number(bill && bill.late_fee_amount);
  const kind = bill && bill.late_fee_kind;
  if (!kind || !(value > 0)) return "";
  const days = Number(bill.late_fee_after_days);
  const when = days > 0 ? `more than ${days} day${days === 1 ? "" : "s"} late` : "late";
  const amount = kind === "percent" ? `${String(round2(value)).replace(/\.0+$/, "")}% of the amount billed` : `$${round2(value).toFixed(2)}`;
  return `A late fee of ${amount} is added once if this bill is still unpaid ${when}.`;
}
// What the fee comes to on one share (a percent of what the student was billed).
function lateFeeOn(bill, billed) {
  const value = Number(bill && bill.late_fee_amount);
  if (!bill || !bill.late_fee_kind || !(value > 0)) return 0;
  return bill.late_fee_kind === "percent" ? round2(Number(billed) * value / 100) : round2(value);
}

// ---------- saving what a bill has ----------
// Called in the bill's own transaction after the bill is made or edited. `opts` has only what this bill uses;
// a field that is absent is left alone, so an edit that doesn't send it keeps it.
async function saveForBill(client, organizationId, billId, opts = {}) {
  const sets = [];
  const params = [billId, organizationId];
  const add = (column, value, cast = "") => { params.push(value); sets.push(`${column} = $${params.length}${cast}`); };
  if (Object.prototype.hasOwnProperty.call(opts, "kind")) add("kind", opts.kind);
  if (Object.prototype.hasOwnProperty.call(opts, "lateFeeKind")) add("late_fee_kind", opts.lateFeeKind);
  if (Object.prototype.hasOwnProperty.call(opts, "studentAmounts")) add("student_amounts", opts.studentAmounts && Object.keys(opts.studentAmounts).length ? JSON.stringify(opts.studentAmounts) : null, "::jsonb");
  if (Object.prototype.hasOwnProperty.call(opts, "planFee")) add("plan_fee", round2(opts.planFee));
  if (Object.prototype.hasOwnProperty.call(opts, "planRequestId")) add("plan_request_id", opts.planRequestId || null);
  if (sets.length) await client.query(`UPDATE finance_bills SET ${sets.join(", ")} WHERE bill_id = $1 AND organization_id = $2`, params);
  if (Object.prototype.hasOwnProperty.call(opts, "items")) {
    await client.query("DELETE FROM finance_bill_items WHERE bill_id = $1 AND organization_id = $2", [billId, organizationId]);
    const items = Array.isArray(opts.items) ? opts.items : [];
    if (items.length) {
      await client.query(
        `INSERT INTO finance_bill_items (organization_id, bill_id, position, name, amount)
         SELECT $1, $2, t.p, t.n, t.a FROM unnest($3::int[], $4::text[], $5::numeric[]) AS t(p, n, a)`,
        [organizationId, billId, items.map((_, i) => i + 1), items.map((x) => x.name), items.map((x) => x.amount)]
      );
    }
  }
}

// What the sync of a bill's shares needs: who owes another amount, this bill's plan fee, and whether
// discounts are off for it (the bills of an installment plan made from existing bills: their amounts already had them).
async function syncFacts(db, organizationId, billId) {
  const none = { overrides: new Map(), planFee: 0, skipDiscounts: false };
  try {
    const row = (await db.query(
      `SELECT to_jsonb(b)->'student_amounts' AS sa, to_jsonb(b)->>'plan_fee' AS pf, to_jsonb(b)->>'plan_request_id' AS pr
         FROM finance_bills b WHERE bill_id = $1 AND organization_id = $2`,
      [billId, organizationId]
    )).rows[0];
    if (!row) return none;
    const overrides = new Map();
    const raw = row.sa && typeof row.sa === "object" ? row.sa : {};
    for (const [k, v] of Object.entries(raw)) if (Number(k) > 0 && Number(v) > 0) overrides.set(Number(k), round2(v));
    return { overrides, planFee: round2(row.pf), skipDiscounts: Boolean(row.pr) };
  } catch (_) { return none; }
}

// ---------- reading what a bill has ----------
async function itemsFor(db, organizationId, billIds) {
  const ids = [...new Set((billIds || []).map(Number).filter((n) => n > 0))];
  const map = new Map();
  if (!ids.length) return map;
  try {
    const { rows } = await db.query(
      "SELECT bill_id, name, amount FROM finance_bill_items WHERE organization_id = $1 AND bill_id = ANY($2::int[]) ORDER BY bill_id, position",
      [organizationId, ids]
    );
    for (const r of rows) {
      if (!map.has(r.bill_id)) map.set(r.bill_id, []);
      map.get(r.bill_id).push({ name: r.name, amount: Number(r.amount) });
    }
  } catch (_) { /* before the migration */ }
  return map;
}
// The extra lines of one bill's invoice: kind, items, plan fee and the late-fee words. Empty when there are none.
async function invoiceExtras(db, organizationId, assignment) {
  const out = { kind: "", items: [], planFee: 0, lateFeeText: "", movedToPlan: false };
  try {
    const bill = (await db.query(
      `SELECT to_jsonb(b)->>'kind' AS kind, to_jsonb(b)->>'late_fee_kind' AS late_fee_kind, b.late_fee_amount, b.late_fee_after_days, to_jsonb(b)->>'plan_fee' AS plan_fee
         FROM finance_bills b WHERE b.bill_id = $1 AND b.organization_id = $2`,
      [assignment.bill_id, organizationId]
    )).rows[0];
    if (!bill) return out;
    out.kind = bill.kind || "";
    out.planFee = round2(bill.plan_fee);
    out.lateFeeText = lateFeeText(bill);
    out.items = (await itemsFor(db, organizationId, [assignment.bill_id])).get(Number(assignment.bill_id)) || [];
    out.movedToPlan = Boolean(assignment.plan_request_id);
  } catch (_) { /* before the migration */ }
  return out;
}

// A school's time zone name for SQL; UTC when it can't be read.
const schoolZone = async (organizationId) => {
  try { return await require("../schoolTime").zoneOf(organizationId); } catch (_e) { return "UTC"; }
};

// ---------- the daily late-fee job ----------
// One statement per school: every share still owing on a bill that is late_fee_after_days late gets the fee
// once (late_fee_applied_at is the guard, checked in the same statement that sets it, so two runs at once
// can't add it twice). Only bills made with a late-fee kind (a bill from before this never had its fee added).
// Repeating bills are left out: each date would need its own fee.
async function applyLateFees(db, organizationId, { notify = true } = {}) {
  if (!(await active(db, organizationId))) return { applied: 0 };
  const { rows } = await db.query(
    `UPDATE finance_bill_assignments a
        SET late_fee_applied = CASE WHEN b.late_fee_kind = 'percent' THEN ROUND(a.amount * b.late_fee_amount / 100, 2) ELSE ROUND(b.late_fee_amount, 2) END,
            late_fee_applied_at = now(), updated_at = now()
       FROM finance_bills b
      WHERE a.bill_id = b.bill_id AND a.organization_id = $1 AND b.organization_id = $1
        AND b.late_fee_kind IN ('amount', 'percent') AND COALESCE(b.late_fee_amount, 0) > 0
        AND b.bill_type IN ('one_time', 'installment') AND COALESCE(b.status, 'active') = 'active'
        AND b.due_date IS NOT NULL AND b.due_date + COALESCE(b.late_fee_after_days, 7) < (NOW() AT TIME ZONE $2)::date
        AND a.late_fee_applied_at IS NULL AND a.late_fee_applied = 0
        AND a.status IN ('pending', 'overdue', 'partial')
        AND a.amount - a.amount_paid > 0.004
        AND (CASE WHEN b.late_fee_kind = 'percent' THEN ROUND(a.amount * b.late_fee_amount / 100, 2) ELSE ROUND(b.late_fee_amount, 2) END) > 0
    RETURNING a.assignment_id, a.student_id, a.bill_id, a.late_fee_applied`,
    // "Late" is counted in the school's own days (utils/schoolTime.js), not the database's (UTC).
    [organizationId, await schoolZone(organizationId)]
  );
  if (rows.length && notify) await tellFamilies(db, organizationId, rows).catch((error) => console.error("[Late fees] notice:", error.message));
  return { applied: rows.length, rows };
}
// One bell notice per parent for the day, naming the bills.
async function tellFamilies(db, organizationId, rows) {
  const { createNotification } = require("../notificationService");
  const { rows: people } = await db.query(
    `SELECT gs.guardian_id, ARRAY_AGG(DISTINCT b.title) AS bills
       FROM unnest($2::int[], $3::int[]) AS t(student_id, bill_id)
       JOIN guardian_students gs ON gs.student_id = t.student_id
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
       JOIN finance_bills b ON b.bill_id = t.bill_id AND b.organization_id = $1
      GROUP BY gs.guardian_id`,
    [organizationId, rows.map((r) => r.student_id), rows.map((r) => r.bill_id)]
  );
  for (const p of people) {
    await createNotification(db, {
      orgId: organizationId, recipientType: "guardian", recipientId: Number(p.guardian_id), type: "late_fee",
      title: "A late fee was added to a bill",
      body: `${p.bills.slice(0, 3).join(", ")}${p.bills.length > 3 ? " and more" : ""} was past its due date, so the late fee on the invoice was added. Open Finance (PayGira) to see it.`,
      link: "/guardian/paygira",
    });
  }
}
// Every school that has a bill the job could change, one at a time.
async function runLateFees(db) {
  const { rows } = await db.query(
    `SELECT DISTINCT b.organization_id FROM finance_bills b
      WHERE b.late_fee_kind IN ('amount', 'percent') AND COALESCE(b.late_fee_amount, 0) > 0 AND COALESCE(b.status, 'active') = 'active'
        AND b.due_date IS NOT NULL AND b.due_date + COALESCE(b.late_fee_after_days, 7) < CURRENT_DATE + 1`
  ).catch(() => ({ rows: [] }));
  let applied = 0, schools = 0;
  for (const r of rows) {
    const out = await applyLateFees(db, r.organization_id).catch((error) => { console.error("[Late fees]", r.organization_id, error.message); return { applied: 0 }; });
    if (out.applied) { applied += out.applied; schools += 1; }
  }
  return { applied, schools };
}

module.exports = {
  BillOptionError, BUILT_IN_KINDS, LATE_KINDS, MAX_ITEMS, isOn, ready, active, round2, splitCents, shareCents,
  cleanKind, kindsFor, addKind, cleanItems, cleanStudentAmounts, cleanLateFee, cleanPlanFee, planFeeOn,
  lateFeeText, lateFeeOn, saveForBill, syncFacts, itemsFor, invoiceExtras, applyLateFees, runLateFees,
};
