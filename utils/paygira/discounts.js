"use strict";

// Sibling and staff discounts (feature finance_discounts). A school keeps up to three rules in
// Finance › Settings: Siblings (from the 2nd child, oldest first), Staff children (a parent who works at
// the school) and Custom (ticked students), each an amount off or a percentage, for every bill or for
// chosen kinds of bill. When a bill's amounts are made for its students (`syncBillAssignmentsForAudience`)
// each new assignment gets the best single discount that fits (never stacked): `amount` is what the
// student owes, `original_amount` / `discount_amount` / `discount_label` say how it got there.
// An assignment that already exists is never changed here, and agreement bills have their own sibling
// discount and never come through. With the feature off, or before 2027-01-30_discount_rules.sql has run,
// nothing changes anywhere.

const { schemaHas } = require("../schemaHas");

const KINDS = ["sibling", "staff", "custom"];
const LABELS = { sibling: "Sibling discount", staff: "Staff discount", custom: "Discount" };
const BILL_TYPES = ["one_time", "recurring", "installment"];
const MAX_VALUE = 1000000;
const MAX_CUSTOM = 2000;

const round2 = (n) => Math.round((Number(n) || 0) * 100 + (Number(n) >= 0 ? 1e-9 : -1e-9)) / 100;

class DiscountError extends Error {
  constructor(message, status = 400) { super(message); this.name = "DiscountError"; this.status = status; }
}

function isOn(organizationId) {
  try { return require("../shards/features").isOn("finance_discounts", { organizationId }); } catch (_) { return false; }
}

async function ready(db) {
  return schemaHas(db, {
    tables: ["finance_discount_rules"],
    columns: [["finance_bill_assignments", "original_amount"], ["finance_bill_assignments", "discount_amount"], ["finance_bill_assignments", "discount_label"]],
  }).catch(() => false);
}

// A typed amount or percentage: finite, not negative, in range.
function cleanValue(mode, raw) {
  const text = String(raw == null ? "" : raw).trim().replace(/,/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) throw new DiscountError("Enter the discount as a number, like 10 or 25.50.");
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) throw new DiscountError("The discount must be more than zero.");
  if (mode === "percent" && value > 100) throw new DiscountError("A percentage can't be more than 100.");
  if (value > MAX_VALUE) throw new DiscountError("That discount is too large.");
  return round2(value);
}

// What a person sent for one rule, made safe. Throws DiscountError.
function cleanRule(input) {
  const kind = String(input && input.kind || "");
  if (!KINDS.includes(kind)) throw new DiscountError("Unknown discount.");
  const active = input.active === true || input.active === "true" || input.active === "on";
  const mode = String(input.mode) === "amount" ? "amount" : "percent";
  const appliesTo = String(input.applies_to) === "types" ? "types" : "all";
  const list = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
  const billTypes = [...new Set(list(input.bill_types).map(String).filter((t) => BILL_TYPES.includes(t)))];
  if (appliesTo === "types" && !billTypes.length) throw new DiscountError("Choose which bills it applies to.");
  const ids = [...new Set(list(input.student_ids).map((v) => (/^\d{1,10}$/.test(String(v)) ? Number(v) : 0)).filter((n) => n > 0))];
  if (ids.length > MAX_CUSTOM) throw new DiscountError(`Choose at most ${MAX_CUSTOM} students.`);
  if (kind === "custom" && active && !ids.length) throw new DiscountError("Tick at least one student.");
  // An empty value is fine while the rule is off (it keeps what was typed before).
  let value = 0;
  if (active || String(input.value || "").trim() !== "") value = cleanValue(mode, input.value);
  return { kind, active, mode, value, applies_to: appliesTo, bill_types: appliesTo === "types" ? billTypes : [], student_ids: kind === "custom" ? ids : [] };
}

async function listRules(db, organizationId) {
  const { rows } = await db.query(
    `SELECT rule_id, kind, active, mode, value::float8 AS value, applies_to, bill_types, student_ids
       FROM finance_discount_rules WHERE organization_id = $1 ORDER BY rule_id`,
    [organizationId]
  );
  return rows;
}

async function saveRule(db, organizationId, input, userId = null) {
  const r = cleanRule(input || {});
  if (r.student_ids.length) {
    // Only this school's students.
    const { rows } = await db.query(
      "SELECT student_id FROM students WHERE organization_id = $1 AND student_id = ANY($2::int[])", [organizationId, r.student_ids]
    );
    r.student_ids = rows.map((x) => x.student_id);
    if (r.kind === "custom" && r.active && !r.student_ids.length) throw new DiscountError("Tick at least one student.");
  }
  await db.query(
    `INSERT INTO finance_discount_rules (organization_id, kind, active, mode, value, applies_to, bill_types, student_ids, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::int[], $9, NOW())
     ON CONFLICT (organization_id, kind) DO UPDATE SET active = EXCLUDED.active, mode = EXCLUDED.mode, value = EXCLUDED.value,
       applies_to = EXCLUDED.applies_to, bill_types = EXCLUDED.bill_types, student_ids = EXCLUDED.student_ids,
       updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [organizationId, r.kind, r.active, r.mode, r.value, r.applies_to, r.bill_types, r.student_ids, userId || null]
  );
  return r;
}

// The rules that apply to a kind of bill.
const rulesFor = (rules, billType) => (rules || []).filter((r) => r.active && Number(r.value) > 0
  && (r.applies_to !== "types" || (r.bill_types || []).includes(billType || "one_time")));

function discountOf(rule, amount) {
  const base = round2(amount);
  if (!(base > 0)) return 0;
  const cut = rule.mode === "percent" ? round2(base * Number(rule.value) / 100) : round2(Number(rule.value));
  return Math.max(0, Math.min(base, cut)); // never below zero owed
}

// Who is a later child: each student's place among the children of their parents, oldest first.
// `family` is Map(studentId -> [{ id, dob }]) of every active child sharing a parent with them
// (the student included). Returns Map(studentId -> place, 1 = oldest).
function siblingPlaces(family) {
  const out = new Map();
  for (const [id, kids] of family) {
    const sorted = [...kids].sort((a, b) => {
      const da = a.dob ? String(a.dob) : "9999-99-99", db = b.dob ? String(b.dob) : "9999-99-99";
      return da < db ? -1 : da > db ? 1 : a.id - b.id;
    });
    const at = sorted.findIndex((k) => Number(k.id) === Number(id));
    out.set(Number(id), at < 0 ? 1 : at + 1);
  }
  return out;
}

// The pure part: for each student the best single discount. `facts` = { places: Map, staffKids: Set }.
function pick({ rules, billType, amount, studentIds, facts = {} }) {
  const live = rulesFor(rules, billType);
  const result = new Map();
  if (!live.length || !(Number(amount) > 0)) return result;
  const places = facts.places || new Map();
  const staffKids = facts.staffKids || new Set();
  for (const id of studentIds) {
    let best = null;
    for (const rule of live) {
      const fits = rule.kind === "sibling" ? (places.get(Number(id)) || 1) >= 2
        : rule.kind === "staff" ? staffKids.has(Number(id))
        : rule.kind === "custom" ? (rule.student_ids || []).map(Number).includes(Number(id)) : false;
      if (!fits) continue;
      const cut = discountOf(rule, amount);
      if (cut > 0 && (!best || cut > best.discount)) best = { discount: cut, kind: rule.kind, label: LABELS[rule.kind] };
    }
    if (best) result.set(Number(id), { ...best, original: round2(amount), amount: round2(Number(amount) - best.discount) });
  }
  return result;
}

// What the database knows about these students: their children's places and which have a staff parent.
// Two statements for any number of students.
async function factsFor(db, organizationId, studentIds, rules) {
  const ids = [...new Set((studentIds || []).map(Number).filter((n) => n > 0))];
  const needSibling = (rules || []).some((r) => r.kind === "sibling");
  const needStaff = (rules || []).some((r) => r.kind === "staff");
  const facts = { places: new Map(), staffKids: new Set() };
  if (!ids.length) return facts;
  const { activeStudentSql } = require("../activeStudents");
  const jobs = [];
  if (needSibling) {
    jobs.push(db.query(
      `SELECT m.student_id AS who, k.student_id AS sib, to_char(s.date_of_birth, 'YYYY-MM-DD') AS dob
         FROM guardian_students m
         JOIN guardian_profiles gp ON gp.guardian_id = m.guardian_id AND gp.organization_id = $1
         JOIN guardian_students k ON k.guardian_id = m.guardian_id
         JOIN students s ON s.student_id = k.student_id AND s.organization_id = $1 AND ${activeStudentSql("s")}
        WHERE m.student_id = ANY($2::int[])`,
      [organizationId, ids]
    ).then(({ rows }) => {
      const family = new Map();
      for (const id of ids) family.set(id, new Map());
      for (const r of rows) family.get(Number(r.who)).set(Number(r.sib), { id: Number(r.sib), dob: r.dob });
      for (const id of ids) if (!family.get(id).size) family.get(id).set(id, { id, dob: null });
      // The student themselves may be outside the "active" list (it is a bill for them): keep them in.
      const own = new Map();
      for (const [id, kids] of family) own.set(id, [...kids.values()]);
      facts.places = siblingPlaces(own);
    }));
  }
  if (needStaff) {
    // A parent whose email (their profile's or their sign-in) is an active, not-on-hold member of this school's staff.
    jobs.push(db.query(
      `SELECT DISTINCT gs.student_id
         FROM guardian_students gs
         JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
         LEFT JOIN guardian_accounts ga ON ga.guardian_id = gs.guardian_id
         JOIN users u ON u.organization_id = $1
          AND COALESCE(u.on_hold, FALSE) = FALSE
          AND u.removed_from_organization_id IS NULL
          AND u.account_type IN ('Manager', 'Supervisor', 'Teacher', 'Driver')
          AND NULLIF(btrim(u.email), '') IS NOT NULL
          AND lower(btrim(u.email)) IN (lower(btrim(COALESCE(gp.email, ''))), lower(btrim(COALESCE(ga.login_email, ''))))
        WHERE gs.student_id = ANY($2::int[])`,
      [organizationId, ids]
    ).then(({ rows }) => { rows.forEach((r) => facts.staffKids.add(Number(r.student_id))); }));
  }
  await Promise.all(jobs);
  return facts;
}

// Everything a bill needs, in one go: null when discounts are off or there is nothing to apply.
// `plan(db, organizationId, studentIds, amount, billType)` -> Map(studentId -> { amount, original, discount, label }).
async function plan(db, organizationId, studentIds, amount, billType) {
  if (!isOn(organizationId) || !(Number(amount) > 0) || !(studentIds || []).length) return new Map();
  if (!(await ready(db))) return new Map();
  const rules = rulesFor(await listRules(db, organizationId), billType);
  if (!rules.length) return new Map();
  const facts = await factsFor(db, organizationId, studentIds, rules);
  return pick({ rules, billType, amount, studentIds, facts });
}

// A bill's discounted assignments (read through to_jsonb, so it works before the migration):
// Map(assignmentId -> { scaled(newBillAmount) }). Editing a bill's amount keeps each discount in proportion.
async function existing(db, organizationId, billId) {
  const map = new Map();
  const { rows } = await db.query(
    `SELECT assignment_id, (to_jsonb(a)->>'original_amount')::numeric AS original, (to_jsonb(a)->>'discount_amount')::numeric AS discount
       FROM finance_bill_assignments a WHERE bill_id = $1 AND organization_id = $2 AND to_jsonb(a)->>'original_amount' IS NOT NULL`,
    [billId, organizationId]
  );
  for (const r of rows) {
    const original = Number(r.original), discount = Number(r.discount);
    map.set(Number(r.assignment_id), {
      scaled: (amount) => {
        const base = round2(amount);
        const cut = original > 0 ? Math.min(base, round2(base * discount / original)) : 0;
        return { amount: round2(base - cut), original: base, discount: cut };
      },
    });
  }
  return map;
}

module.exports = { existing, isOn, ready, KINDS, LABELS, BILL_TYPES, DiscountError, cleanRule, cleanValue, listRules, saveRule, rulesFor, discountOf, siblingPlaces, pick, factsFor, plan, round2 };
