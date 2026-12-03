"use strict";

// What a school has switched on in Finance › Settings, read in one place (the choices live in
// finance_psp_settings.data). Each option also needs its feature (utils/shards/features.js) and its
// tables. Shared bills and yearly agreements are on until a school turns them off; automatic
// payments are off until a school offers them.
//   sharedBills  — Who pays (a child's bills split between parents) on a student's panel
//   agreements   — Yearly agreement as a way to bill, and families signing it
//   autopay      — "off" | "offered" | "required"

const loadPsp = (organizationId) => require("../../controllers/financeController")._internal.loadPspSettings(organizationId);

function fromPsp(organizationId, psp = {}) {
  const autopay = require("./autopay");
  const payerShares = require("./payerShares");
  const agreements = require("./agreements");
  return {
    sharedBills: payerShares.isOn(organizationId) && String(psp.shared_bills || "on") !== "off",
    agreements: agreements.isOn(organizationId) && String(psp.agreements || "on") !== "off",
    autopay: autopay.isOn(organizationId) ? autopay.settingOf(psp) : "off",
  };
}

async function optionsFor(organizationId, psp = null) {
  return fromPsp(organizationId, psp || (await loadPsp(organizationId).catch(() => ({}))));
}

module.exports = { optionsFor, fromPsp };
