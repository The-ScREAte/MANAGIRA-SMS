"use strict";

// Yearly tuition agreements (feature paygira_agreements). The school sets the year's fees once (per
// child or per family), an optional sibling discount and the ways families may pay (in full, 2 or
// 4 payments, or monthly), then sends it. Each family (the parents and children linked through
// guardian_students) gets its own copy with its own total, in Requests and on the Finance page; a
// parent picks how to pay, types their name and signs. Signing makes the PayGira bills at once:
// one bill per way to pay and part ("Tuition 2026-27 · payment 2 of 4"), shared by every family
// that chose it, each child's amount on their own line. Nothing is billed before a family signs.

const { schemaHas } = require("../schemaHas");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const PLAN_KEYS = ["full", "two", "four", "monthly"];
const PLAN_LABELS = { full: "Pay in full", two: "2 payments", four: "4 payments", monthly: "Monthly" };

function isOn(organizationId) {
  try { return require("../shards/features").isOn("paygira_agreements", { organizationId }); } catch (_) { return false; }
}
async function ready(db) {
  return schemaHas(db, { tables: ["finance_agreements", "finance_agreement_families", "finance_agreement_bills"] }).catch(() => false);
}

class AgreementError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const dayOf = (value) => (value ? (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10) : null);
function addMonths(day, months) {
  const [y, m, d] = day.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

// How many payments a way to pay has, and their dates: spread evenly over the months the school
// chose, starting on the first due date (monthly: one a month).
function countOf(planKey, spreadMonths) {
  if (planKey === "two") return 2;
  if (planKey === "four") return 4;
  if (planKey === "monthly") return Math.max(1, Math.min(12, Number(spreadMonths) || 10));
  return 1;
}
function scheduleFor(agreement, planKey) {
  const first = dayOf(agreement.first_due || agreement.firstDue);
  const spread = Math.max(1, Math.min(12, Number(agreement.spread_months || agreement.spreadMonths) || 10));
  const count = countOf(planKey, spread);
  const step = count === 1 ? 0 : (planKey === "monthly" ? 1 : Math.max(1, Math.floor(spread / count)));
  return Array.from({ length: count }, (_, i) => addMonths(first, i * step));
}
// Equal parts, the cents left over on the last one.
function split(amount, count) {
  const cents = Math.round(round2(amount) * 100);
  const part = Math.floor(cents / count);
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? cents - part * (count - 1) : part) / 100);
}
function plansFor(agreement, total) {
  const keys = (Array.isArray(agreement.plans) ? agreement.plans : ["full"]).filter((k) => PLAN_KEYS.includes(k));
  return keys.map((key) => {
    const dates = scheduleFor(agreement, key);
    const parts = split(total, dates.length);
    return { key, label: key === "monthly" ? `${dates.length} monthly payments` : PLAN_LABELS[key], count: dates.length, dates, parts };
  });
}

// What the school typed, checked and tidied.
function clean(input = {}) {
  const title = String(input.title || "").trim().slice(0, 120);
  if (!title) throw new AgreementError("Give the agreement a name, such as Tuition 2026-27.");
  const fees = (Array.isArray(input.fees) ? input.fees : [])
    .map((f) => ({ name: String(f.name || "").trim().slice(0, 80), amount: round2(f.amount), per: f.per === "family" ? "family" : "student" }))
    .filter((f) => f.name || f.amount);
  if (!fees.length) throw new AgreementError("Add at least one fee.");
  if (fees.some((f) => !f.name)) throw new AgreementError("Give each fee a name.");
  if (fees.some((f) => !(f.amount > 0) || f.amount > 1000000)) throw new AgreementError("Each fee needs an amount above 0.");
  let sibling = null;
  const sv = Number(input.sibling_value);
  if (input.sibling_on && sv > 0) {
    const kind = input.sibling_kind === "amount" ? "amount" : "percent";
    if (kind === "percent" && sv > 100) throw new AgreementError("A discount can't be more than 100%.");
    sibling = { from: Math.max(2, Math.min(6, Number(input.sibling_from) || 2)), kind, value: round2(sv) };
  }
  const plans = [...new Set((Array.isArray(input.plans) ? input.plans : [input.plans]).filter((k) => PLAN_KEYS.includes(k)))];
  if (!plans.length) throw new AgreementError("Choose at least one way to pay.");
  const firstDue = dayOf(input.first_due);
  if (!firstDue || !/^\d{4}-\d{2}-\d{2}$/.test(firstDue)) throw new AgreementError("Choose the first due date.");
  const signBy = input.sign_by ? dayOf(input.sign_by) : null;
  const classIds = (Array.isArray(input.class_ids) ? input.class_ids : (input.class_ids ? [input.class_ids] : []))
    .map(Number).filter((n) => n > 0);
  return {
    title,
    fees,
    sibling,
    plans: PLAN_KEYS.filter((k) => plans.includes(k)),
    first_due: firstDue,
    spread_months: Math.max(1, Math.min(12, Number(input.spread_months) || 10)),
    sign_by: signBy,
    note: String(input.note || "").trim().slice(0, 1000) || null,
    school_year_id: Number(input.school_year_id) > 0 ? Number(input.school_year_id) : null,
    class_ids: classIds.length ? classIds : null,
  };
}

// A family's lines: each child's own fees (less the sibling discount from the nth child, oldest
// first), the family fees once, and what each child carries on the bills (family fees on the eldest).
function linesFor(agreement, children) {
  const fees = Array.isArray(agreement.fees) ? agreement.fees : [];
  const perChild = fees.filter((f) => f.per !== "family");
  const perFamily = fees.filter((f) => f.per === "family");
  const sibling = agreement.sibling || null;
  const kids = children.map((child, index) => {
    const items = perChild.map((f) => ({ name: f.name, amount: round2(f.amount) }));
    const own = round2(items.reduce((s, i) => s + i.amount, 0));
    let discount = 0;
    if (sibling && index + 1 >= Number(sibling.from || 2)) {
      discount = sibling.kind === "amount" ? Math.min(own, round2(sibling.value)) : round2(own * Number(sibling.value) / 100);
    }
    return { studentId: child.student_id, name: child.name, items, discount, subtotal: round2(own - discount) };
  });
  const family = perFamily.map((f) => ({ name: f.name, amount: round2(f.amount) }));
  const familyTotal = round2(family.reduce((s, i) => s + i.amount, 0));
  const total = round2(kids.reduce((s, k) => s + k.subtotal, 0) + familyTotal);
  const carry = {};
  kids.forEach((k, i) => { carry[k.studentId] = round2(k.subtotal + (i === 0 ? familyTotal : 0)); });
  return { lines: { children: kids, family, sibling }, total, carry };
}

// The families an agreement goes to: children (current, in the chosen classes) and the parents
// linked to them, grouped so that parents sharing a child are one family.
async function familiesOf(db, organizationId, agreement) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.date_of_birth, gs.guardian_id,
            EXISTS (SELECT 1 FROM guardian_accounts ga WHERE ga.guardian_id = gs.guardian_id) AS has_account
       FROM students s
       JOIN guardian_students gs ON gs.student_id = s.student_id
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
      WHERE s.organization_id = $1 AND COALESCE(s.graduated, FALSE) = FALSE
        AND ($2::int[] IS NULL OR s.class_id = ANY($2::int[]))`,
    [organizationId, agreement.class_ids && agreement.class_ids.length ? agreement.class_ids : null]
  );
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => { parent.has(a) || parent.set(a, a); parent.has(b) || parent.set(b, b); const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const students = new Map();
  const accounts = new Set();
  for (const r of rows) {
    join(`s${r.student_id}`, `g${r.guardian_id}`);
    students.set(r.student_id, r);
    if (r.has_account) accounts.add(r.guardian_id);
  }
  const groups = new Map();
  for (const key of parent.keys()) {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, { studentIds: [], guardianIds: [] });
    (key[0] === "s" ? groups.get(root).studentIds : groups.get(root).guardianIds).push(Number(key.slice(1)));
  }
  return [...groups.values()].map((g) => {
    const children = g.studentIds.map((id) => students.get(id))
      .sort((a, b) => (a.date_of_birth && b.date_of_birth ? new Date(a.date_of_birth) - new Date(b.date_of_birth) : (a.date_of_birth ? -1 : b.date_of_birth ? 1 : a.student_id - b.student_id)))
      .map((s) => ({ student_id: s.student_id, name: [s.first_name, s.last_name].filter(Boolean).join(" ").trim() }));
    const studentIds = children.map((c) => c.student_id);
    return { key: [...studentIds].sort((a, b) => a - b).join("-"), studentIds, guardianIds: g.guardianIds.sort((a, b) => a - b), children, canSign: g.guardianIds.some((id) => accounts.has(id)) };
  });
}

async function own(db, organizationId, agreementId, { lock = false } = {}) {
  const row = (await db.query(
    `SELECT * FROM finance_agreements WHERE agreement_id = $1 AND organization_id = $2${lock ? " FOR UPDATE" : ""}`,
    [agreementId, organizationId]
  )).rows[0];
  if (!row) throw new AgreementError("That agreement wasn't found.", 404);
  return row;
}

async function save(db, organizationId, input, { agreementId = null, userId = null } = {}) {
  const a = clean(input);
  if (a.school_year_id && !(await db.query("SELECT 1 FROM school_years WHERE id = $1 AND organization_id = $2", [a.school_year_id, organizationId])).rows.length) {
    throw new AgreementError("Choose one of your school years.");
  }
  if (a.class_ids) {
    const own = (await db.query("SELECT class_id FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[])", [organizationId, a.class_ids])).rows.length;
    if (own !== a.class_ids.length) throw new AgreementError("Choose classes from your school.");
  }
  if (agreementId) {
    const current = await own(db, organizationId, agreementId);
    if (current.status !== "draft") throw new AgreementError("This agreement was already sent, so its fees can't change. Make a new one instead.");
    await db.query(
      `UPDATE finance_agreements SET title=$3, fees=$4::jsonb, sibling=$5::jsonb, plans=$6::jsonb, first_due=$7, spread_months=$8,
              sign_by=$9, note=$10, school_year_id=$11, class_ids=$12, updated_at=NOW()
        WHERE agreement_id=$1 AND organization_id=$2`,
      [agreementId, organizationId, a.title, JSON.stringify(a.fees), a.sibling ? JSON.stringify(a.sibling) : null, JSON.stringify(a.plans), a.first_due, a.spread_months, a.sign_by, a.note, a.school_year_id, a.class_ids]
    );
    return agreementId;
  }
  const { rows } = await db.query(
    `INSERT INTO finance_agreements (organization_id, title, fees, sibling, plans, first_due, spread_months, sign_by, note, school_year_id, class_ids, created_by)
     VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10,$11,$12) RETURNING agreement_id`,
    [organizationId, a.title, JSON.stringify(a.fees), a.sibling ? JSON.stringify(a.sibling) : null, JSON.stringify(a.plans), a.first_due, a.spread_months, a.sign_by, a.note, a.school_year_id, a.class_ids, userId]
  );
  return rows[0].agreement_id;
}

// Send (or bring up to date): every family gets its copy; a family that hasn't signed gets today's
// lines; one that signed keeps what it signed. Returns the families that are new, to be emailed.
async function send(db, organizationId, agreementId) {
  const agreement = await own(db, organizationId, agreementId);
  if (agreement.status === "closed") throw new AgreementError("This agreement is closed.");
  const families = (await familiesOf(db, organizationId, agreement)).filter((f) => f.studentIds.length);
  if (!families.length) throw new AgreementError("No families with linked parent accounts were found for these classes.");
  const rows = families.map((f) => ({ ...f, ...linesFor(agreement, f.children) }));
  const { rows: added } = await db.query(
    `INSERT INTO finance_agreement_families (organization_id, agreement_id, family_key, guardian_ids, student_ids, lines, total)
     SELECT $1, $2, k, string_to_array(g, ',')::int[], string_to_array(s, ',')::int[], l::jsonb, t
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::numeric[]) AS x(k, g, s, l, t)
     ON CONFLICT (agreement_id, family_key) DO UPDATE
       SET guardian_ids = EXCLUDED.guardian_ids, lines = EXCLUDED.lines, total = EXCLUDED.total, updated_at = NOW()
       WHERE finance_agreement_families.status = 'waiting'
     RETURNING id, (xmax = 0) AS is_new, guardian_ids`,
    [
      organizationId, agreementId,
      rows.map((r) => r.key),
      rows.map((r) => r.guardianIds.join(",")),
      rows.map((r) => r.studentIds.join(",")),
      rows.map((r) => JSON.stringify({ ...r.lines, carry: r.carry })),
      rows.map((r) => r.total),
    ]
  );
  // A family that changed (a sibling linked since) has a new copy; its old unsigned one goes.
  await db.query(
    "DELETE FROM finance_agreement_families WHERE agreement_id = $1 AND organization_id = $2 AND status = 'waiting' AND family_key <> ALL($3::text[])",
    [agreementId, organizationId, rows.map((r) => r.key)]
  );
  await db.query(
    "UPDATE finance_agreements SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE agreement_id = $1 AND organization_id = $2",
    [agreementId, organizationId]
  );
  return { families: families.length, added: added.filter((r) => r.is_new), withoutAccount: families.filter((f) => !f.canSign).length };
}

async function close(db, organizationId, agreementId) {
  await own(db, organizationId, agreementId);
  await db.query("UPDATE finance_agreements SET status = 'closed', updated_at = NOW() WHERE agreement_id = $1 AND organization_id = $2", [agreementId, organizationId]);
}

// A draft, or a sent agreement nobody has signed, can be deleted; a signed one made bills and stays.
async function remove(db, organizationId, agreementId) {
  await own(db, organizationId, agreementId);
  const signed = Number((await db.query("SELECT COUNT(*)::int AS n FROM finance_agreement_families WHERE agreement_id = $1 AND status = 'signed'", [agreementId])).rows[0].n);
  if (signed) throw new AgreementError(`${signed} famil${signed === 1 ? "y has" : "ies have"} signed this agreement, so it stays. Close it instead.`);
  await db.query("DELETE FROM finance_agreements WHERE agreement_id = $1 AND organization_id = $2", [agreementId, organizationId]);
}

// For PayGira › Bills › Yearly agreements.
async function list(db, organizationId) {
  const { rows } = await db.query(
    `SELECT a.*, COUNT(f.id)::int AS families,
            COUNT(f.id) FILTER (WHERE f.status = 'signed')::int AS signed,
            COALESCE(SUM(f.total) FILTER (WHERE f.status = 'signed'), 0) AS signed_total
       FROM finance_agreements a LEFT JOIN finance_agreement_families f ON f.agreement_id = a.agreement_id
      WHERE a.organization_id = $1 GROUP BY a.agreement_id ORDER BY a.created_at DESC`,
    [organizationId]
  );
  return rows.map((r) => ({ ...r, signed_total: Number(r.signed_total), first_due: dayOf(r.first_due), sign_by: dayOf(r.sign_by) }));
}

const nameSql = "TRIM(CONCAT_WS(' ', first_name, last_name))";
async function detail(db, organizationId, agreementId) {
  const agreement = await own(db, organizationId, agreementId);
  const { rows } = await db.query(
    `SELECT f.*, (SELECT string_agg(${nameSql}, ', ' ORDER BY first_name) FROM guardian_profiles WHERE guardian_id = ANY(f.guardian_ids)) AS parents,
            (SELECT ${nameSql} FROM guardian_profiles WHERE guardian_id = f.signed_by_guardian) AS signer
       FROM finance_agreement_families f WHERE f.agreement_id = $1 AND f.organization_id = $2
      ORDER BY f.status DESC, f.total DESC, f.id`,
    [agreementId, organizationId]
  );
  return {
    agreement: { ...agreement, first_due: dayOf(agreement.first_due), sign_by: dayOf(agreement.sign_by), plansPreview: plansFor(agreement, 1000) },
    families: rows.map((r) => ({
      id: r.id, status: r.status, total: Number(r.total), parents: r.parents || "", signer: r.signer || "", signedName: r.signed_name || "",
      signedAt: r.signed_at, plan: r.plan_key ? (plansFor(agreement, Number(r.total)).find((p) => p.key === r.plan_key) || {}).label || r.plan_key : "",
      children: ((r.lines && r.lines.children) || []).map((c) => c.name).join(", "),
    })),
  };
}

// For a parent: the agreements sent to their family (waiting first).
async function forParent(db, organizationId, guardianId) {
  if (!isOn(organizationId) || !(await ready(db))) return [];
  if (!(await require("./schoolOptions").optionsFor(organizationId)).agreements) return [];
  const { rows } = await db.query(
    `SELECT f.id, f.status, f.total, f.lines, f.plan_key, f.signed_at, f.signed_name, a.agreement_id, a.title, a.sign_by, a.first_due, a.spread_months, a.plans, a.note, a.updated_at
       FROM finance_agreement_families f JOIN finance_agreements a ON a.agreement_id = f.agreement_id
      WHERE f.organization_id = $1 AND $2 = ANY(f.guardian_ids) AND a.status IN ('sent', 'closed')
        AND (a.status = 'sent' OR f.status = 'signed')
      ORDER BY (f.status = 'waiting') DESC, a.created_at DESC`,
    [organizationId, guardianId]
  );
  return rows.map((r) => ({ ...r, total: Number(r.total), sign_by: dayOf(r.sign_by), first_due: dayOf(r.first_due) }));
}

async function familyForParent(db, organizationId, guardianId, familyId) {
  const r = (await db.query(
    `SELECT f.*, a.title, a.note, a.sign_by, a.first_due, a.spread_months, a.plans, a.status AS agreement_status, a.school_year_id, a.created_by,
            (SELECT ${nameSql} FROM guardian_profiles WHERE guardian_id = f.signed_by_guardian) AS signer
       FROM finance_agreement_families f JOIN finance_agreements a ON a.agreement_id = f.agreement_id
      WHERE f.id = $1 AND f.organization_id = $2 AND $3 = ANY(f.guardian_ids)`,
    [familyId, organizationId, guardianId]
  )).rows[0];
  if (!r || (r.agreement_status === "draft")) throw new AgreementError("That agreement wasn't found.", 404);
  const total = Number(r.total);
  return { ...r, total, sign_by: dayOf(r.sign_by), first_due: dayOf(r.first_due), plansList: plansFor(r, total) };
}

// The bill for one way to pay and part, made the first time a family signs for it.
async function billFor(client, organizationId, family, planKey, part, count, dueOn, amount) {
  const existing = (await client.query(
    `SELECT ab.bill_id FROM finance_agreement_bills ab
       JOIN finance_bills b ON b.bill_id = ab.bill_id AND b.organization_id = ab.organization_id AND COALESCE(b.status, 'active') = 'active'
      WHERE ab.agreement_id = $1 AND ab.plan_key = $2 AND ab.part = $3`,
    [family.agreement_id, planKey, part]
  )).rows[0];
  if (existing) return existing.bill_id;
  const title = count === 1 ? family.title : `${family.title} · payment ${part} of ${count}`;
  const { rows } = await client.query(
    `INSERT INTO finance_bills (organization_id, title, description, amount, bill_type, applies_to, school_year_id, due_date,
                                accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status, created_by, target_student_ids)
     VALUES ($1, $2, $3, $4, $5, 'students', $6, $7, TRUE, TRUE, TRUE, FALSE, FALSE, 'active', $8, '{}'::int[]) RETURNING bill_id`,
    [organizationId, title.slice(0, 200), "Part of your yearly agreement.", amount, count === 1 ? "one_time" : "installment", family.school_year_id || null, dueOn, family.created_by || null]
  );
  await client.query(
    `INSERT INTO finance_agreement_bills (agreement_id, organization_id, plan_key, part, bill_id) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (agreement_id, plan_key, part) DO UPDATE SET bill_id = EXCLUDED.bill_id`,
    [family.agreement_id, organizationId, planKey, part, rows[0].bill_id]
  );
  return rows[0].bill_id;
}

// A parent signs for their family: the chosen way to pay, their typed name, and the bills.
async function sign(db, organizationId, guardianId, familyId, { planKey, name, agreed, ip = null } = {}) {
  const typed = String(name || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!typed || typed.length < 3) throw new AgreementError("Type your full name to sign.");
  if (!agreed) throw new AgreementError("Tick the box to agree.");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const f = (await client.query(
      `SELECT f.*, a.title, a.first_due, a.spread_months, a.plans, a.status AS agreement_status, a.school_year_id, a.created_by, a.sign_by
         FROM finance_agreement_families f JOIN finance_agreements a ON a.agreement_id = f.agreement_id
        WHERE f.id = $1 AND f.organization_id = $2 AND $3 = ANY(f.guardian_ids) FOR UPDATE OF f`,
      [familyId, organizationId, guardianId]
    )).rows[0];
    if (!f) throw new AgreementError("That agreement wasn't found.", 404);
    if (f.status === "signed") throw new AgreementError("Your family already signed this agreement.");
    if (f.agreement_status !== "sent") throw new AgreementError("This agreement is closed. Contact the school office.");
    // "Past the sign-by day" is the school's day (utils/schoolTime.js), not UTC's.
    const schoolToday = await require("../schoolTime").today(organizationId).catch(() => new Date().toISOString().slice(0, 10));
    if (f.sign_by && dayOf(f.sign_by) < schoolToday) throw new AgreementError("The date to sign has passed. Contact the school office.");
    const stillParent = (await client.query(
      "SELECT 1 FROM guardian_students WHERE guardian_id = $1 AND student_id = ANY($2::int[]) LIMIT 1",
      [guardianId, f.student_ids || []]
    )).rows.length;
    if (!stillParent) throw new AgreementError("That agreement wasn't found.", 404);
    const already = (await client.query(
      `SELECT 1 FROM finance_agreement_families WHERE agreement_id = $1 AND id <> $2 AND status = 'signed' AND student_ids && $3::int[] LIMIT 1`,
      [f.agreement_id, familyId, f.student_ids || []]
    )).rows.length;
    if (already) throw new AgreementError("Another copy of this agreement was already signed for your child. Contact the school office.");
    const plan = plansFor(f, Number(f.total)).find((p) => p.key === planKey);
    if (!plan) throw new AgreementError("Choose how you'll pay.");
    // One agreement's bills are made one family at a time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finance-agreement:' || $1::text))", [f.agreement_id]);
    const carry = (f.lines && f.lines.carry) || {};
    const studentIds = (f.student_ids || []).filter((id) => Number(carry[id]) > 0);
    const billIds = [];
    for (let i = 0; i < plan.count; i += 1) {
      const parts = studentIds.map((id) => split(Number(carry[id]), plan.count)[i]);
      const billId = await billFor(client, organizationId, f, plan.key, i + 1, plan.count, plan.dates[i], parts[0] || 0);
      billIds.push(billId);
      await client.query(
        `INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount, amount_paid, status)
         SELECT $1, $2, s, a, 0, 'pending' FROM unnest($3::int[], $4::numeric[]) AS t(s, a) WHERE a > 0
         ON CONFLICT (bill_id, student_id) DO NOTHING`,
        [organizationId, billId, studentIds, parts]
      );
      await client.query(
        `UPDATE finance_bills SET target_student_ids = (SELECT ARRAY(SELECT DISTINCT unnest(COALESCE(target_student_ids, '{}'::int[]) || $2::int[]))), updated_at = NOW()
          WHERE bill_id = $1`,
        [billId, studentIds]
      );
    }
    await client.query(
      `UPDATE finance_agreement_families SET status = 'signed', plan_key = $2, signed_by_guardian = $3, signed_name = $4,
              signed_at = NOW(), signed_ip = $5, updated_at = NOW() WHERE id = $1`,
      [familyId, plan.key, guardianId, typed, ip ? String(ip).slice(0, 60) : null]
    );
    await client.query("COMMIT");
    return { plan, billIds, title: f.title, total: Number(f.total) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// The parents of the given families who can sign in, with an address, for the "please sign" email.
async function recipients(db, organizationId, familyIds) {
  if (!familyIds.length) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT ON (gp.guardian_id) f.id AS family_id, gp.guardian_id, gp.first_name,
            COALESCE(NULLIF(ga.login_email, ''), NULLIF(gp.email, '')) AS email
       FROM finance_agreement_families f
       JOIN guardian_profiles gp ON gp.guardian_id = ANY(f.guardian_ids) AND gp.organization_id = f.organization_id
       JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
      WHERE f.organization_id = $1 AND f.id = ANY($2::int[]) AND f.status = 'waiting'`,
    [organizationId, familyIds]
  );
  return rows.filter((r) => r.email);
}

// A bill an agreement made (each family's amount is its own): not edited, cancelled or deleted on its own.
async function isAgreementBill(db, organizationId, billId) {
  if (!(await ready(db))) return false;
  return (await db.query("SELECT 1 FROM finance_agreement_bills WHERE organization_id = $1 AND bill_id = $2 LIMIT 1", [organizationId, Number(billId) || 0])).rows.length > 0;
}

module.exports = {
  isAgreementBill,
  isOn, ready, AgreementError, PLAN_KEYS, PLAN_LABELS, clean, scheduleFor, plansFor, split, linesFor, familiesOf,
  save, send, close, remove, list, detail, forParent, familyForParent, sign, recipients, round2,
};
