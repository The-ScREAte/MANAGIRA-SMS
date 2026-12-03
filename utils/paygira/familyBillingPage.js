"use strict";

// What the school's PayGira pages need from automatic payments, shared bills and yearly agreements,
// read only for the section being drawn.

const autopay = require("./autopay");
const payerShares = require("./payerShares");
const agreements = require("./agreements");

async function forSection(db, organizationId, section, { stripeOn = false } = {}) {
  const out = { autopayFeature: false, sharedFeature: false, agreementsFeature: false };
  const [autopayReady, sharedReady, agreementsReady] = await Promise.all([autopay.ready(db), payerShares.ready(db), agreements.ready(db)]);
  out.autopayFeature = autopay.isOn(organizationId) && autopayReady;
  out.sharedFeature = payerShares.isOn(organizationId) && sharedReady;
  out.agreementsFeature = agreements.isOn(organizationId) && agreementsReady;

  if (section === "settings" && out.autopayFeature) {
    const psp = await require("../../controllers/financeController")._internal.loadPspSettings(organizationId);
    out.autopaySetting = autopay.settingOf(psp);
    out.autopayStripeReady = Boolean(stripeOn) || autopay.fakeAllowed();
  }
  if (section === "overview" && out.autopayFeature) {
    const psp = await require("../../controllers/financeController")._internal.loadPspSettings(organizationId);
    if (autopay.settingOf(psp) !== "off") out.autopaySummary = await autopay.schoolSummary(db, organizationId);
  }
  if (section === "students" && out.autopayFeature) {
    out.autopayStudents = [...(await autopay.studentsOn(db, organizationId))];
  }
  if (section === "agreements" && out.agreementsFeature) {
    const [list, classes, years] = await Promise.all([
      agreements.list(db, organizationId),
      db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY class_name", [organizationId]),
      db.query("SELECT id, year_label, current FROM school_years WHERE organization_id = $1 ORDER BY created_at DESC", [organizationId]),
    ]);
    out.agreements = list.map((a) => ({
      agreement_id: a.agreement_id, title: a.title, status: a.status, families: a.families, signed: a.signed, signed_total: a.signed_total,
      first_due: a.first_due, sign_by: a.sign_by, fees: a.fees, sibling: a.sibling, plans: a.plans, spread_months: a.spread_months,
      note: a.note, class_ids: a.class_ids, school_year_id: a.school_year_id,
    }));
    out.agreementClasses = classes.rows;
    out.agreementYears = years.rows;
  }
  return out;
}

module.exports = { forSection };

// One student's ledger panel: how their bills are shared, which parents pay automatically, and the
// parent who made each payment.
async function forStudentLedger(db, organizationId, studentId) {
  const out = {};
  if (payerShares.isOn(organizationId) && (await payerShares.ready(db))) {
    out.payers = await payerShares.forStudent(db, organizationId, studentId);
  }
  if (await payerShares.ready(db)) {
    const { rows } = await db.query(
      `SELECT p.payment_id, TRIM(CONCAT_WS(' ', gp.first_name, gp.last_name)) AS name
         FROM finance_payments p JOIN guardian_profiles gp ON gp.guardian_id = p.paid_by_guardian
        WHERE p.organization_id = $1 AND p.student_id = $2 AND p.paid_by_guardian IS NOT NULL`,
      [organizationId, studentId]
    );
    out.paidBy = Object.fromEntries(rows.map((r) => [r.payment_id, r.name]));
  }
  if (autopay.isOn(organizationId)) out.autopay = await autopay.forStudent(db, organizationId, studentId);
  return out;
}

module.exports.forStudentLedger = forStudentLedger;
