"use strict";

// Finance › Bills (feature finance_simple): the data views/account/finance/bills.ejs draws.
// Every bill in one list (once, repeating, installments) plus the yearly agreements, and what the
// New bill panel needs (classes, students, terms, collectors, ways to pay, saved bills). The page
// sends compact rows and draws them in the browser.
const agreements = require("../agreements");
const billOptions = require("../billOptions");
const installmentPlans = require("../installmentPlans");

const KIND = { one_time: "once", recurring: "repeating", installment: "installments" };
const day = (v) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const num = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function load(ctx) {
  const { fin, db, organizationId, psp, stripeRuntime, access } = ctx;
  const familyBillingPage = require("../familyBillingPage");

  const [optionsOn, plansOn] = await Promise.all([billOptions.active(db, organizationId).catch(() => false), installmentPlans.active(db, organizationId).catch(() => false)]);
  const schoolOpts = await require("../schoolOptions").optionsFor(organizationId, psp).catch(() => ({ agreements: true }));
  const [refs, templates, destinations, family, agreementBillIds] = await Promise.all([
    fin.loadClassesAndStudents(organizationId, { includeEnrollmentLinks: false }),
    fin.loadTemplates(organizationId).catch(() => []),
    fin.resolveBillCollectionDestinations(db, organizationId, ctx.profile, psp).catch(() => ({ options: [], defaultValue: "cash", provider: "" })),
    familyBillingPage.forSection(db, organizationId, "agreements", { stripeOn: stripeRuntime.stripeOn }).catch(() => ({})),
    agreements.ready(db).then((ok) => (ok ? db.query("SELECT bill_id FROM finance_agreement_bills WHERE organization_id = $1", [organizationId]).then((r) => new Set(r.rows.map((x) => Number(x.bill_id)))) : new Set())).catch(() => new Set()),
  ]);

  // Every bill (the old list asked for 500 at a time).
  let bills = [];
  for (let page = 1; page <= 6; page += 1) {
    const got = await fin.loadBills(organizationId, { page, pageSize: 500 });
    bills = bills.concat(got.rows);
    if (!got.pagination.hasMore) break;
  }
  bills = bills.filter((b) => !agreementBillIds.has(Number(b.bill_id)));

  const className = new Map(refs.classes.map((c) => [Number(c.class_id), c.class_name]));
  const people = new Map(refs.employees.map((e) => [Number(e.user_id), [e.first_name, e.last_name].filter(Boolean).join(" ")]));
  const rows = bills.map((b) => {
    const classIds = b.target_class_ids || [];
    const who = b.applies_to === "classes"
      ? (classIds.length <= 2 ? classIds.map((id) => className.get(Number(id))).filter(Boolean).join(", ") : `${classIds.length} classes`)
      : b.applies_to === "students" ? plural((b.target_student_ids || []).length, "student") : "Every class";
    return {
      id: b.bill_id, t: b.title, k: KIND[b.bill_type] || "once", st: b.status || "active", ap: b.applies_to || "school", who, n: Number(b.assigned_count || 0),
      due: day(b.due_date), rec: b.recurrence || "", end: day(b.recurrence_end_date), amt: num(b.amount), billed: num(b.total_amount), paid: num(b.total_paid),
      by: (b.assignee_ids || []).map((id) => people.get(Number(id))).filter(Boolean).join(", "), term: b.term_id || 0, year: b.school_year_id || 0,
      occ: (b.scheduled_occurrence_dates || []).length,
      kind: b.kind || "", plan: Boolean(b.plan_request_id),
    };
  });

  const agreementRows = (family.agreementsFeature && schoolOpts.agreements ? family.agreements || [] : []).map((a) => ({
    id: a.agreement_id, ag: true, t: a.title, k: "agreements", st: a.status, who: `${a.families} famil${a.families === 1 ? "y" : "ies"}`, n: a.families,
    signed: a.signed, signedTotal: num(a.signed_total), due: a.first_due || "", plans: a.plans || [],
    full: { title: a.title, fees: a.fees, sibling: a.sibling, plans: a.plans, spread_months: a.spread_months, first_due: a.first_due, sign_by: a.sign_by, note: a.note, class_ids: a.class_ids, school_year_id: a.school_year_id },
  }));

  const currentTerm = refs.terms.find((t) => t.current) || refs.terms[0] || null;
  const allowed = fin.computeAllowedMethods(psp, { stripeOn: stripeRuntime.stripeOn });
  const provider = String(destinations.provider || "").toLowerCase();
  const data = {
    bills: rows,
    agreements: agreementRows,
    classes: refs.classes.map((c) => [c.class_id, c.class_name]),
    students: refs.students.map((s) => [s.student_id, [s.first_name, s.last_name].filter(Boolean).join(" "), s.class_id || 0]),
    employees: refs.employees.map((e) => [e.user_id, [e.first_name, e.last_name].filter(Boolean).join(" "), e.account_type]),
    terms: refs.terms.map((t) => ({ id: t.term_id, name: t.name, year: t.school_year_id, current: !!t.current })),
    years: refs.years.map((y) => ({ id: y.school_year_id, name: y.name, current: !!y.current })),
    currentTerm: currentTerm ? { id: currentTerm.term_id, year: currentTerm.school_year_id } : null,
    templates: templates.map((t) => ({ id: t.template_id, name: t.name, description: t.description || "", amount: num(t.amount), type: t.bill_type || "one_time", recurrence: t.recurrence || "", lateFee: num(t.late_fee_amount), lateDays: t.late_fee_after_days || 7 })),
    destinations: destinations.options || [],
    defaultDestination: destinations.defaultValue || "cash",
    methods: { card: provider === "paystack" ? true : !!allowed.stripeOn, cardLabel: provider === "paystack" ? "Card (Paystack)" : "Card", transfer: provider === "stripe" ? false : !!(allowed.bankOn || allowed.momoOn || provider === "paystack"), transferLabel: provider === "paystack" ? "Mobile money / bank" : "Bank / mobile money" },
    agreementsOn: !!family.agreementsFeature && !!schoolOpts.agreements,
    discountsOn: await (async () => { const d = require("../discounts"); return d.isOn(organizationId) && (await d.ready(db)); })().catch(() => false),
    agreementYears: (family.agreementYears || []).map((y) => ({ id: y.id, name: y.year_label, current: !!y.current })),
    // More ways to make a bill (feature finance_bill_options): the kinds to choose from, and whether the panel shows its extras.
    billOptions: optionsOn,
    kinds: optionsOn ? await billOptions.kindsFor(db, organizationId).catch(() => billOptions.BUILT_IN_KINDS) : [],
    // Installments after a bill exists (feature paygira_installment_requests): requests waiting, as the list's own rows.
    installments: plansOn ? await (async () => {
      const [requests, settings] = await Promise.all([installmentPlans.listForSchool(db, organizationId).catch(() => []), installmentPlans.settingsFor(organizationId, psp)]);
      return { on: true, asking: settings.on, maxParts: settings.maxParts, requests };
    })() : null,
    can: { create: !!access.bills, remove: !!access.canDeleteBills },
    // The school's own day (utils/schoolTime.js), for the form's "not in the past" check.
    today: await require("../../schoolTime").today(organizationId).catch(() => new Date().toISOString().slice(0, 10)),
  };
  return { data, canCreate: !!access.bills };
}

module.exports = { load };
