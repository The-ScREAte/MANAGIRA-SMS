"use strict";

// The simpler Finance (feature finance_simple): Families, Bills, Payments, Pay staff & vendors and Settings.
// A normal visit gets the hub (views/account/paygiraHub.ejs: the menu on the left, each page in a
// panel); a panel, a frame or a background fetch gets the page itself, drawn from
// views/account/finance/<page>.ejs with the data from utils/paygira/pages/<page>.js.
// Old addresses (section=overview, students, arrears, subscriptions, agreements) open the
// page they now belong to.

const PAGES = ["families", "bills", "payments", "payouts", "settings"];
const OLD = { overview: "families", students: "families", arrears: "families", subscriptions: "bills", agreements: "bills", templates: "bills", reports: "families", payouts: "payments" };

function sectionOf(req, access) {
  const asked = String(req.query.section || "").toLowerCase();
  const wanted = OLD[asked] || asked;
  const allowed = (access.menu || []).map((place) => place.id);
  return allowed.includes(wanted) ? wanted : allowed[0] || null;
}

async function show(req, res, access) {
  // Pay staff & vendors is the Payouts tab of Payments.
  if (String(req.query.section || "").toLowerCase() === "payouts" && !req.query.tab) req.query.tab = "payouts";
  const section = sectionOf(req, access);
  if (!section) {
    req.flash && req.flash("error", "You do not have permission to open Finance.");
    return res.redirect("/account/settings?section=profile");
  }
  const wantsHub = !res.locals.isEmbeddedFrame
    && !req.get("X-Silent-Reload")
    && (req.get("X-Managira-Hub") === "1"
      || String(req.get("sec-fetch-dest") || "document").toLowerCase() === "document"
      || req.get("X-Requested-With") === "XMLHttpRequest");
  if (wantsHub) {
    return res.render("account/paygiraHub", {
      title: "Finance (PayGira)",
      disableMainZoom: true,
      initialSection: section,
      messages: req.flash ? req.flash() : {},
    });
  }
  try {
    const ctx = await context(req, res, access);
    const data = await require(`./${section}`).load(ctx);
    return res.render(`account/finance/${section}`, {
      title: "Finance (PayGira)",
      section,
      access,
      money: ctx.money,
      currency: ctx.currency,
      messages: req.flash ? req.flash() : {},
      ...data,
    });
  } catch (error) {
    console.error(`[Finance] ${section}:`, error);
    return res.status(500).render("account/finance/_error", { title: "Finance (PayGira)", section, message: "This page couldn't load. Try again." });
  }
}

// What every page needs: the school, its money format and payment set-up, who is asking.
async function context(req, res, access) {
  const fin = require("../../../controllers/financeController")._internal;
  const db = require("../../../config/db");
  const organizationId = Number(req.session.organizationId);
  const [psp, profile] = await Promise.all([fin.loadPspSettings(organizationId), fin.loadOrganizationProfile(organizationId)]);
  const [stripeRuntime, display] = await Promise.all([
    fin.resolveFinanceStripeRuntime(organizationId, psp, profile),
    fin.buildFinanceDisplayContext(req, organizationId, psp, profile.organization_country, profile.organization_currency),
  ]);
  return {
    req,
    res,
    db,
    fin,
    organizationId,
    access,
    psp,
    profile,
    stripeRuntime,
    money: display.formatMoney,
    currency: (display.financeCurrency && display.financeCurrency.code) || "USD",
    display,
  };
}

module.exports = { show, context, PAGES, OLD };
