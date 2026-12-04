"use strict";

// Automatic payments, shared bills and yearly agreements (utils/paygira): the school's actions in
// PayGira and the parent's on their Finance page. Every handler checks its feature, and reads the
// school and the parent from the session, never from the request.

const db = require("../config/db");
const autopay = require("../utils/paygira/autopay");
const payerShares = require("../utils/paygira/payerShares");
const agreements = require("../utils/paygira/agreements");
const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../utils/emailHelper");

const json = (res, status, body) => res.status(status).set("Cache-Control", "no-store").json(body);
const fail = (res, error, fallback) => {
  const known = error instanceof autopay.AutopayError || error instanceof agreements.AgreementError || error instanceof payerShares.ShareError;
  if (!known) console.error(`[PayGira] ${fallback}:`, error && error.message);
  return json(res, known ? (error.status || 400) : 500, { success: false, message: known ? error.message : fallback });
};
const forget = (organizationId) => { try { require("./financeController")._internal.invalidateFinanceCache(organizationId); } catch (_) {} };
const staffId = (req) => (req.session && (req.session.userId || (req.session.user && req.session.user.user_id))) || null;
const publicBase = () => (process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");

async function log(req, actionType, recordType, recordId, recordLabel, description) {
  try {
    await require("../utils/activityLog").logOrganizationActivity({
      organizationId: req.session.organizationId,
      userId: staffId(req),
      userName: [req.session.firstName, req.session.lastName].filter(Boolean).join(" ") || "Unknown User",
      userRole: req.session.userRole || null,
      actionType, moduleName: "PayGira", pagePath: "/account/settings/finance",
      recordType, recordId: String(recordId || ""), recordLabel, description,
    });
  } catch (_) { /* logging never blocks a save */ }
}

// ---------- the school ----------

// POST /account/settings/finance/students/:id/payers  { shares, soleParents }
async function payersPost(req, res) {
  const organizationId = req.session.organizationId;
  const studentId = Number(req.params.id);
  if (!payerShares.isOn(organizationId) || !(await payerShares.ready(db))) return json(res, 404, { success: false, message: "Shared bills aren't available." });
  if (!(studentId > 0)) return json(res, 400, { success: false, message: "Choose a student." });
  try {
    const own = (await db.query("SELECT first_name, last_name FROM students WHERE student_id = $1 AND organization_id = $2", [studentId, organizationId])).rows[0];
    if (!own) return json(res, 404, { success: false, message: "That student wasn't found." });
    const body = req.body || {};
    await payerShares.save(db, organizationId, studentId, { shares: Array.isArray(body.shares) ? body.shares : [], soleParents: body.soleParents && typeof body.soleParents === "object" ? body.soleParents : {}, userId: staffId(req) });
    forget(organizationId);
    const name = [own.first_name, own.last_name].filter(Boolean).join(" ");
    await log(req, "Updated", "Who pays", studentId, name, (body.shares || []).length
      ? `Shared ${name}'s bills: ${(body.shares || []).map((s) => `${Number(s.percent)}%`).join(" / ")}.`
      : `${name}'s bills are paid by the whole family.`);
    return json(res, 200, { success: true });
  } catch (error) {
    return fail(res, error, "That didn't save. Try again.");
  }
}

// Agreements: PayGira › Bills › Yearly agreements.
const agreementOn = async (organizationId) => agreements.isOn(organizationId) && (await agreements.ready(db));
const formOf = (body = {}) => {
  const list = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
  const names = list(body.fee_name); const amounts = list(body.fee_amount); const pers = list(body.fee_per);
  return {
    title: body.title,
    fees: names.map((name, i) => ({ name, amount: amounts[i], per: pers[i] })),
    sibling_on: body.sibling_on === "1" || body.sibling_on === "on",
    sibling_from: body.sibling_from, sibling_kind: body.sibling_kind, sibling_value: body.sibling_value,
    plans: list(body.plans),
    first_due: body.first_due, spread_months: body.spread_months, sign_by: body.sign_by,
    note: body.note, school_year_id: body.school_year_id,
    class_ids: body.class_scope === "some" ? list(body.class_ids) : [],
  };
};
const back = (res, id) => res.redirect(`/account/settings/finance?section=agreements${id ? `&agreement=${id}` : ""}`);

// Ask the parents of these families to review and sign: the bell at once (one statement), and an
// email each, sent one after another in the background so the page never waits on mail. Returns
// how many parents were asked.
async function askToSign(organizationId, agreementId, familyIds) {
  const list = await agreements.recipients(db, organizationId, familyIds);
  if (!list.length) return 0;
  const a = (await db.query(
    "SELECT a.title, a.sign_by, o.organization_name FROM finance_agreements a JOIN organizations o ON o.organization_id = a.organization_id WHERE a.agreement_id = $1",
    [agreementId]
  )).rows[0];
  const school = a.organization_name || "";
  const by = a.sign_by ? new Date(a.sign_by).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : "";
  await require("../utils/notificationService").createNotifications(db, list.map((r) => ({
    orgId: organizationId, recipientType: "guardian", recipientId: Number(r.guardian_id), type: "agreement_to_sign",
    title: `Please review and sign ${a.title}`, body: by ? `Sign by ${by}.` : "Choose how you'll pay and sign.", link: `/guardian/agreements/${r.family_id}`,
  })));
  setImmediate(async () => {
    for (const r of list) {
      await sendEmailSafely({
        to: r.email,
        subject: `Please review and sign ${a.title}`,
        html: renderCleanEmail({
          title: "Your agreement is ready to sign",
          greeting: r.first_name ? `Hi ${escapeHtml(r.first_name)},` : "Hello,",
          paragraphs: [
            `${escapeHtml(school || "Your school")} sent your family's ${escapeHtml(a.title)}. It shows each child's fees and your family's total. You choose how to pay, then sign.`,
            by ? `Please sign by ${escapeHtml(by)}.` : "",
          ].filter(Boolean),
          cta: { text: "Review and sign", url: `${publicBase()}/guardian/agreements/${r.family_id}` },
          schoolName: school,
          organizationId,
        }),
        onBehalfOf: organizationId,
      }, "PayGira agreement").catch((error) => console.error("[PayGira] agreement email:", error.message));
      // A pause between emails, so a school's whole list never holds up anyone's pages.
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  });
  return list.length;
}

async function agreementSavePost(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return back(res);
  const agreementId = Number(req.params.id) || null;
  try {
    const id = await agreements.save(db, organizationId, formOf(req.body), { agreementId, userId: staffId(req) });
    let message = agreementId ? "Agreement saved." : "Agreement saved as a draft.";
    if (req.body.then_send === "1") {
      const sent = await agreements.send(db, organizationId, id);
      const emailed = await askToSign(organizationId, id, sent.added.map((f) => f.id));
      message = `Sent to ${sent.families} famil${sent.families === 1 ? "y" : "ies"}${emailed ? `; ${emailed} parent${emailed === 1 ? " is" : "s are"} being emailed` : ""}.${sent.withoutAccount ? ` ${sent.withoutAccount} famil${sent.withoutAccount === 1 ? "y has" : "ies have"} no parent account yet and can't sign until one is set up.` : ""}`;
    }
    await log(req, agreementId ? "Updated" : "Created", "Yearly agreement", id, String(req.body.title || ""), message);
    req.flash && req.flash("success", message);
    return back(res, id);
  } catch (error) {
    if (!(error instanceof agreements.AgreementError)) console.error("[PayGira] agreement save:", error.message);
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "The agreement didn't save. Try again.");
    req.session.agreementDraft = { ...req.body, _id: agreementId };
    return back(res, agreementId);
  }
}

async function agreementSendPost(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return back(res);
  const id = Number(req.params.id);
  try {
    const sent = await agreements.send(db, organizationId, id);
    const emailed = await askToSign(organizationId, id, sent.added.map((f) => f.id));
    const message = sent.added.length
      ? `${sent.added.length} new famil${sent.added.length === 1 ? "y" : "ies"} added${emailed ? `; ${emailed} parent${emailed === 1 ? " is" : "s are"} being emailed` : ""}.`
      : "Every family already has it. Families who haven't signed see today's amounts.";
    await log(req, "Sent", "Yearly agreement", id, "", message);
    req.flash && req.flash("success", message);
  } catch (error) {
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That didn't work. Try again.");
  }
  return back(res, id);
}

const remindedAt = new Map(); // agreement id -> last reminder (one a day)
async function agreementRemindPost(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return back(res);
  const id = Number(req.params.id);
  try {
    const { families } = await agreements.detail(db, organizationId, id);
    const last = remindedAt.get(`${organizationId}:${id}`) || 0;
    if (Date.now() - last < 20 * 60 * 60 * 1000) {
      req.flash && req.flash("error", "Families were reminded less than a day ago.");
      return back(res, id);
    }
    const waiting = families.filter((f) => f.status === "waiting").map((f) => f.id);
    if (!waiting.length) { req.flash && req.flash("success", "Every family has signed."); return back(res, id); }
    remindedAt.set(`${organizationId}:${id}`, Date.now());
    const emailed = await askToSign(organizationId, id, waiting);
    await log(req, "Reminded", "Yearly agreement", id, "", `Reminded ${emailed} parent(s) to sign.`);
    req.flash && req.flash("success", `Reminding ${emailed} parent${emailed === 1 ? "" : "s"} who haven't signed.`);
  } catch (error) {
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That didn't work. Try again.");
  }
  return back(res, id);
}

async function agreementClosePost(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return back(res);
  try {
    await agreements.close(db, organizationId, Number(req.params.id));
    await log(req, "Closed", "Yearly agreement", req.params.id, "", "Closed a yearly agreement: families who haven't signed can no longer sign it.");
    req.flash && req.flash("success", "Agreement closed. Families who signed keep their bills.");
  } catch (error) {
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That didn't work. Try again.");
  }
  return back(res, req.params.id);
}

async function agreementDeletePost(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return back(res);
  try {
    await agreements.remove(db, organizationId, Number(req.params.id));
    await log(req, "Deleted", "Yearly agreement", req.params.id, "", "Deleted a yearly agreement nobody had signed.");
    req.flash && req.flash("success", "Agreement deleted.");
    return back(res);
  } catch (error) {
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That didn't work. Try again.");
    return back(res, req.params.id);
  }
}

// GET /account/settings/finance/agreements/:id.json — the families and where each stands.
async function agreementDetailGet(req, res) {
  const organizationId = req.session.organizationId;
  if (!(await agreementOn(organizationId))) return json(res, 404, { success: false, message: "Not found." });
  try {
    return json(res, 200, { success: true, ...(await agreements.detail(db, organizationId, Number(req.params.id))) });
  } catch (error) {
    return fail(res, error, "That agreement couldn't load.");
  }
}

// ---------- the parent ----------
const parentOf = (req) => ({ organizationId: Number(req.session.organizationId), guardianId: Number(req.session.guardianId) });

// POST /guardian/autopay/setup { card_id? }
async function autopaySetupPost(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  try {
    const method = req.body && req.body.method === "us_bank_account" ? "us_bank_account" : "card";
    const setup = await autopay.startSetup(db, organizationId, guardianId, { cardId: Number(req.body && req.body.card_id) || null, method });
    return json(res, 200, { success: true, ...setup });
  } catch (error) {
    return fail(res, error, "Automatic payments couldn't start. Try again.");
  }
}

// POST /guardian/autopay/on { setup_intent_id }
async function autopayOnPost(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  try {
    const saved = await autopay.finishSetup(db, organizationId, guardianId, { setupIntentId: req.body && req.body.setup_intent_id });
    forget(organizationId);
    if (saved.method === "us_bank_account") {
      await log(req, "Turned on", "Automatic payments", guardianId, `Bank account ending ${saved.last4}`, `A parent turned on automatic payments with a bank account ending ${saved.last4}${saved.pending ? " (waiting for the bank to verify it)" : ""}.`);
      return json(res, 200, { success: true, message: saved.pending
        ? `Your bank account ending ${saved.last4} is saved. Stripe emails you two small deposits to confirm it (1 to 2 business days). Automatic payments start once it is confirmed.`
        : `Automatic payments are on with your bank account ending ${saved.last4}. Bank payments take a few business days to clear.` });
    }
    await log(req, "Turned on", "Automatic payments", guardianId, `Card ending ${saved.last4}`, `A parent turned on automatic payments with a card ending ${saved.last4}.`);
    return json(res, 200, { success: true, message: `Automatic payments are on with your card ending ${saved.last4}.` });
  } catch (error) {
    return fail(res, error, "Automatic payments couldn't be turned on. Try again.");
  }
}

// POST /guardian/autopay/off
async function autopayOffPost(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  try {
    await autopay.turnOff(db, organizationId, guardianId);
    forget(organizationId);
    await log(req, "Turned off", "Automatic payments", guardianId, "", "A parent turned off automatic payments.");
    return json(res, 200, { success: true, message: "Automatic payments are off. You'll pay each bill yourself." });
  } catch (error) {
    return fail(res, error, "That didn't work. Try again.");
  }
}

// POST /guardian/autopay/kinds { kinds: ["one_time", ...] } — which kinds of bill are paid automatically.
async function autopayKindsPost(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  try {
    const saved = await autopay.setKinds(db, organizationId, guardianId, req.body && req.body.kinds);
    forget(organizationId);
    await log(req, "Changed", "Automatic payments", guardianId, "", `A parent chose to pay these automatically: ${saved.kinds.map((k) => autopay.KIND_LABELS[k].toLowerCase()).join(", ")}.`);
    return json(res, 200, { success: true, message: "Saved. Only these kinds of bill are paid automatically." });
  } catch (error) {
    return fail(res, error, "That didn't save. Try again.");
  }
}

// GET /guardian/agreements/:id — review and sign.
async function agreementPageGet(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  if (!(await agreementOn(organizationId))) return res.redirect("/guardian/paygira");
  try {
    const family = await agreements.familyForParent(db, organizationId, guardianId, Number(req.params.id));
    const fc = require("./financeController")._internal;
    const [psp, profile] = await Promise.all([fc.loadPspSettings(organizationId), fc.loadOrganizationProfile(organizationId)]);
    const display = await fc.buildFinanceDisplayContext(req, organizationId, psp, profile.organization_country, profile.organization_currency);
    const autopayState = await autopay.parentState(db, organizationId, guardianId).catch(() => ({ shown: false }));
    return res.render("guardian/agreement", {
      title: family.title,
      family,
      formatMoney: display.formatMoney,
      schoolName: profile.organization_name || "",
      autopayOffered: Boolean(autopayState.shown && autopayState.school && autopayState.school.available && !autopayState.on),
      messages: req.flash ? req.flash() : {},
    });
  } catch (error) {
    if (!(error instanceof agreements.AgreementError)) console.error("[PayGira] agreement page:", error.message);
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That agreement couldn't open.");
    return res.redirect("/guardian/paygira");
  }
}

// POST /guardian/agreements/:id/sign { plan, signed_name, agree }
async function agreementSignPost(req, res) {
  const { organizationId, guardianId } = parentOf(req);
  if (!(await agreementOn(organizationId))) return res.redirect("/guardian/paygira");
  const familyId = Number(req.params.id);
  try {
    const signed = await agreements.sign(db, organizationId, guardianId, familyId, {
      planKey: String((req.body && req.body.plan) || ""),
      name: req.body && req.body.signed_name,
      agreed: req.body && (req.body.agree === "1" || req.body.agree === "on"),
      ip: req.ip,
    });
    forget(organizationId);
    await log(req, "Signed", "Yearly agreement", familyId, signed.title, `A parent signed ${signed.title} (${signed.plan.label}).`);
    req.flash && req.flash("success", `Thank you. You signed ${signed.title} and chose ${signed.plan.label.toLowerCase()}. Your bills are below.`);
    return res.redirect("/guardian/paygira");
  } catch (error) {
    if (!(error instanceof agreements.AgreementError)) console.error("[PayGira] agreement sign:", error.message);
    req.flash && req.flash("error", error instanceof agreements.AgreementError ? error.message : "That didn't save. Try again.");
    return res.redirect(`/guardian/agreements/${familyId}`);
  }
}

// ---------- installments the family asks for (utils/paygira/installmentPlans.js) ----------
// POST /guardian/installments/ask { assignment_ids | all, parts, spacing, note }
//      /guardian/installments/:id/accept | refuse | withdraw
async function installmentAskPost(req, res) {
  const plans = require("../utils/paygira/installmentPlans");
  const organizationId = req.session.organizationId;
  const guardianId = req.session.guardianId;
  try {
    const b = req.body || {};
    const list = Array.isArray(b.assignment_ids) ? b.assignment_ids : (b.assignment_ids ? [b.assignment_ids] : []);
    await plans.ask(db, organizationId, guardianId, { assignmentIds: list, all: b.all === true || b.all === "1" || b.all === "true", parts: b.parts, spacing: b.spacing, note: b.note });
    forget(organizationId);
    return json(res, 200, { success: true, message: "Sent. The school will answer here and by email." });
  } catch (error) {
    if (error && error.name === "PlanError") return json(res, error.status || 400, { success: false, message: error.message });
    return fail(res, error, "That didn't send. Try again.");
  }
}
async function installmentRespondPost(req, res) {
  const plans = require("../utils/paygira/installmentPlans");
  const organizationId = req.session.organizationId;
  try {
    const action = { accept: "accept", refuse: "refuse", withdraw: "withdraw" }[String(req.params.action)];
    if (!action) return json(res, 400, { success: false, message: "Choose Accept or Decline." });
    const made = await plans.respond(db, organizationId, req.session.guardianId, Number(req.params.id), action);
    forget(organizationId);
    const message = { approved: "Your installment plan is ready. Each payment is a bill below.", declined: "Declined. Your bills stay as they were.", withdrawn: "Your request was taken back." }[made.status] || "Done.";
    return json(res, 200, { success: true, status: made.status, message });
  } catch (error) {
    if (error && error.name === "PlanError") return json(res, error.status || 400, { success: false, message: error.message });
    return fail(res, error, "That didn't work. Try again.");
  }
}

module.exports = {
  installmentAskPost, installmentRespondPost,
  payersPost, agreementSavePost, agreementSendPost, agreementRemindPost, agreementClosePost, agreementDeletePost, agreementDetailGet,
  autopaySetupPost, autopayOnPost, autopayOffPost, autopayKindsPost, agreementPageGet, agreementSignPost, askToSign,
};
