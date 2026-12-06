"use strict";

// Finance › Families (feature finance_simple): the data views/account/finance/families.ejs draws.
// It replaces the old Overview, Student ledger (Balances) and Overdue pages: one list of every
// student with a bill, with the school's numbers above it. `ctx` comes from
// utils/paygira/pages/index.js (organizationId, db, fin = financeController._internal, access, ...).

const autopay = require("../autopay");
const payerShares = require("../payerShares");
const agreements = require("../agreements");

// The current school year and term, the way the old pages chose them.
function currentAcademic(refs) {
  const years = refs.years || [];
  const terms = refs.terms || [];
  const year = years.find((y) => y.current) || years[0] || null;
  const yearId = year ? String(year.school_year_id) : "";
  const ofYear = yearId ? terms.filter((t) => String(t.school_year_id || "") === yearId) : [];
  const term = ofYear.find((t) => t.current) || terms.find((t) => t.current && (!yearId || String(t.school_year_id || "") === yearId)) || ofYear[0] || null;
  return { schoolYearId: year ? String(year.school_year_id) : null, termId: term ? String(term.term_id) : null, year, term };
}

const num = (v) => Number(v || 0);
const r2 = (v) => Math.round(num(v) * 100) / 100;

async function load(ctx) {
  const { db, fin, organizationId: org, access, req, res } = ctx;
  const refs = await fin.loadClassesAndStudents(org, { includeStudents: false, includeEmployees: false, includeEnrollmentLinks: false });
  const current = currentAcademic(refs);
  const filters = fin.overviewFiltersFor(req.query, current);
  const yearId = Number(filters.school_year_id) || null;
  const termId = Number(filters.term_id) || null;

  // The period choice: this term and the two before it, nothing more.
  const recent = (await db.query(
    `SELECT t.term_id, t.term_name, t.school_year_id, t.current, sy.year_label
       FROM terms t LEFT JOIN school_years sy ON sy.id = t.school_year_id
      WHERE t.organization_id = $1
        AND t.start_date <= COALESCE((SELECT start_date FROM terms WHERE organization_id = $1 AND current LIMIT 1), (NOW() AT TIME ZONE $2)::date)
      ORDER BY t.start_date DESC, t.term_id DESC LIMIT 3`,
    [org, await require("../../schoolTime").zoneOf(org).catch(() => "UTC")]
  )).rows;
  const termLabel = (t) => [t.term_name, t.year_label].filter(Boolean).join(" ");
  const periodOptions = recent.map((t, i) => ({
    value: t.current || (!current.term && i === 0) ? "" : `year=${t.school_year_id}&term=${t.term_id}`,
    label: termLabel(t),
  }));
  if (!periodOptions.length) periodOptions.push({ value: "", label: current.term ? current.term.name : "This term" });
  let periodValue = "";
  if (req.query.term) periodValue = `year=${req.query.year || ""}&term=${req.query.term}`;
  if (!periodOptions.some((o) => o.value === periodValue)) periodValue = periodOptions[0].value;
  const periodLabel = (periodOptions.find((o) => o.value === periodValue) || periodOptions[0]).label;

  const statsP = fin.loadOverviewStats(org, filters);
  const billingP = (async () => {
    const rows = [];
    for (let page = 1; page < 40; page += 1) {
      const r = await fin.loadStudentBilling(org, { school_year_id: filters.school_year_id, term_id: filters.term_id, page, pageSize: 5000 });
      rows.push(...r.rows);
      if (!r.pagination.hasMore) break;
    }
    return rows;
  })();
  const [stats, billing] = await Promise.all([statsP, billingP]);
  const withBills = billing.filter((r) => num(r.total_billed) > 0 || num(r.outstanding) > 0);
  const ids = withBills.map((r) => Number(r.student_id));

  const yearSql = yearId ? " AND b.school_year_id = $3" : "";
  const termSql = termId ? ` AND b.term_id = $${yearId ? 4 : 3}` : "";
  const periodParams = [org, ids, ...(yearId ? [yearId] : []), ...(termId ? [termId] : [])];

  const [assignR, parentsR, legacyR, billsR] = await Promise.all([
    db.query(
      `SELECT a.student_id, a.bill_id, a.amount, a.amount_paid, a.late_fee_applied, a.status, b.bill_type,
              b.due_date::text AS due, ((NOW() AT TIME ZONE $${periodParams.length + 1})::date - b.due_date::date) AS days
         FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id
        WHERE a.organization_id = $1 AND a.student_id = ANY($2::int[]) AND a.status <> 'cancelled'
          AND COALESCE(b.status, 'active') <> 'cancelled'${yearSql}${termSql}`,
      // "Days late" is counted in the school's own days (utils/schoolTime.js), not the database's (UTC).
      [...periodParams, await require("../../schoolTime").zoneOf(org).catch(() => "UTC")]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT gs.student_id,
              ARRAY_AGG(TRIM(CONCAT_WS(' ', gp.first_name, gp.last_name)) ORDER BY gs.created_at, gp.guardian_id) AS names,
              BOOL_OR(COALESCE(gp.email, '') <> '') AS has_email,
              BOOL_OR(EXISTS (SELECT 1 FROM guardian_payment_methods pm WHERE pm.organization_id = $1 AND pm.guardian_id = gp.guardian_id)) AS has_card
         FROM guardian_students gs
         JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $1
        WHERE gs.student_id = ANY($2::int[]) GROUP BY gs.student_id`,
      [org, ids]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT student_id, ARRAY_AGG(TRIM(CONCAT_WS(' ', first_name, last_name)) ORDER BY guardian_id) AS names, BOOL_OR(COALESCE(email, '') <> '') AS has_email
         FROM guardians WHERE organization_id = $1 AND student_id = ANY($2::int[]) GROUP BY student_id`,
      [org, ids]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT b.bill_id, b.title FROM finance_bills b
        WHERE b.organization_id = $1 AND COALESCE(b.status, 'active') <> 'cancelled'${yearId ? " AND b.school_year_id = $2" : ""}${termId ? ` AND b.term_id = $${yearId ? 3 : 2}` : ""}
        ORDER BY b.title`,
      [org, ...(yearId ? [yearId] : []), ...(termId ? [termId] : [])]
    ).catch(() => ({ rows: [] })),
  ]);

  // Per student: the bills (for the Bill filter) and how late the oldest unpaid one is.
  const per = new Map();
  let over30Amount = 0;
  const over30Students = new Set();
  for (const a of assignR.rows) {
    const key = Number(a.student_id);
    if (!per.has(key)) per.set(key, { bills: new Set(), days: 0, next: "", lastDue: "", firstDue: "" });
    const p = per.get(key);
    p.bills.add(Number(a.bill_id));
    const owed = num(a.amount) + num(a.late_fee_applied) - num(a.amount_paid);
    // A repeating bill counts as late only when its own status says so (its dates run on a schedule).
    const counts = owed > 0.004 && a.due && (a.bill_type !== "recurring" || a.status === "overdue");
    if (!counts) continue;
    const days = num(a.days);
    if (days > 0) {
      p.days = Math.max(p.days, days);
      if (days >= 30) { over30Amount += owed; over30Students.add(key); }
    } else if (!p.next || a.due < p.next) p.next = a.due;
    if (!p.firstDue || a.due < p.firstDue) p.firstDue = a.due;
    if (!p.lastDue || a.due > p.lastDue) p.lastDue = a.due;
  }
  const parents = new Map(parentsR.rows.map((r) => [Number(r.student_id), r]));
  const legacy = new Map(legacyR.rows.map((r) => [Number(r.student_id), r]));

  const [featureFlags, autopayOn, autopayFailed, sharesMap, unsigned] = await Promise.all([
    (async () => {
      const [a, s, g] = await Promise.all([autopay.ready(db), payerShares.ready(db), agreements.ready(db)]);
      return { autopay: autopay.isOn(org) && a, shared: payerShares.isOn(org) && s, agreements: agreements.isOn(org) && g };
    })(),
    autopay.studentsOn(db, org).catch(() => new Set()),
    db.query(
      `SELECT DISTINCT student_id FROM finance_autopay_charges
        WHERE organization_id = $1 AND status IN ('failed', 'needs_action') AND updated_at > NOW() - INTERVAL '30 days' AND student_id IS NOT NULL`,
      [org]
    ).then((r) => new Set(r.rows.map((x) => Number(x.student_id)))).catch(() => new Set()),
    payerShares.sharesFor(db, org, ids).catch(() => new Map()),
    db.query(
      `SELECT DISTINCT UNNEST(f.student_ids) AS student_id
         FROM finance_agreement_families f JOIN finance_agreements a ON a.agreement_id = f.agreement_id
        WHERE f.organization_id = $1 AND f.status = 'waiting' AND a.status = 'sent'`,
      [org]
    ).then((r) => new Set(r.rows.map((x) => Number(x.student_id)))).catch(() => new Set()),
  ]);
  const schoolOpts = require("../schoolOptions").fromPsp(org, ctx.psp || {});
  featureFlags.shared = featureFlags.shared && schoolOpts.sharedBills;
  featureFlags.agreements = featureFlags.agreements && schoolOpts.agreements;
  let autopaySetting = "off";
  if (featureFlags.autopay) autopaySetting = autopay.settingOf(ctx.psp);
  const showAutopay = featureFlags.autopay && autopaySetting !== "off";

  const placeholderInitials = (r) => `${(r.first_name || "?").charAt(0)}${(r.last_name || "").charAt(0)}`.toUpperCase();
  const rows = withBills.map((r) => {
    const id = Number(r.student_id);
    const p = per.get(id) || { bills: new Set(), days: 0, next: "", lastDue: "", firstDue: "" };
    const pr = parents.get(id);
    const lg = legacy.get(id);
    const names = ((pr && pr.names) || (lg && lg.names) || []).filter(Boolean);
    return {
      id,
      n: `${r.first_name || ""} ${r.last_name || ""}`.trim(),
      i: placeholderInitials(r),
      img: r.image_url ? res.locals.publicImageUrl(r.image_url) : "",
      sid: r.display_student_id_text || "",
      c: r.class_name || "",
      ci: r.class_id || 0,
      pa: names.slice(0, 3),
      b: r2(r.total_billed),
      p: r2(r.total_paid),
      o: r2(r.outstanding),
      cr: r2(r.student_credit),
      d: p.days,
      nd: p.next,
      fd: p.firstDue,
      ld: p.lastDue,
      bl: [...p.bills],
      em: Boolean((pr && pr.has_email) || (lg && lg.has_email)) ? 1 : 0,
      cd: pr && pr.has_card ? 1 : 0,
      ap: showAutopay && autopayOn.has(id) ? 1 : 0,
      af: showAutopay && autopayFailed.has(id) ? 1 : 0,
      sh: featureFlags.shared && (sharesMap.get(id) || []).length ? 1 : 0,
      ag: featureFlags.agreements && unsigned.has(id) ? 1 : 0,
    };
  });

  const t = stats.totals || {};
  const owing = rows.filter((r) => r.o > 0.004);
  const numbers = {
    billed: r2(t.total_billed),
    collected: r2(t.total_collected),
    owed: r2(t.outstanding),
    owedNow: r2(t.due_now),
    owedStudents: owing.length,
    over30: r2(over30Amount),
    over30Students: over30Students.size,
    overdueBills: num(t.overdue_count),
    credit: r2(stats.overpayments),
  };

  const canRecord = Boolean(access.canRecordPayments);
  const can = {
    bills: Boolean(access.bills),
    request: Boolean(access.bills || access.students || access.arrears),
    detail: Boolean(access.bills || access.students || access.payments || access.arrears || canRecord),
    payers: Boolean(access.bills || access.students),
    record: canRecord && Boolean(access.payments || access.menu),
    recovery: Boolean(access.arrears),
    payments: Boolean(access.payments || access.payouts),
    overview: Boolean(access.overview),
  };
  can.record = canRecord;
  // A refund from a student's panel (feature paygira_refunds): whoever may correct payments.
  can.refund = Boolean(access.canCorrectPayments) && (await require("../refunds").active(db, org).catch(() => false));

  const data = {
    rows,
    classes: (refs.classes || []).map((c) => ({ id: c.class_id, name: c.class_name })),
    bills: billsR.rows.map((b) => [b.bill_id, b.title]),
    numbers,
    flags: { autopay: showAutopay, shared: featureFlags.shared, agreements: featureFlags.agreements },
    can,
    period: periodLabel,
  };

  return {
    pageTitle: "Family accounts",
    pageSub: "Who owes and who paid",
    periodOptions,
    periodValue,
    data,
    can,
  };
}

module.exports = { load };
