"use strict";

// What a parent hears after the day's automatic payments (utils/paygira/autopay.js): one email for
// everything paid (a receipt), one for anything that didn't go through, and the bell for each. A
// receipt and a failed payment are billing notices: no category, so nobody can switch them off.

const { renderCleanEmail, sendEmailSafely, escapeHtml } = require("../emailHelper");
const { createNotification } = require("../notificationService");

const PAGE = "/guardian/paygira";

function money(amount, currency) {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(Number(amount) || 0); }
  catch (_) { return `${currency || "USD"} ${(Number(amount) || 0).toFixed(2)}`; }
}
const dayText = (day) => (day ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : "");

const isBank = (r) => r.item && r.item.methodType === "us_bank_account";

async function tell(db, organizationId, guardianId, results, currency) {
  const paid = results.filter((r) => r.status === "paid");
  const started = results.filter((r) => r.status === "started");
  const failed = results.filter((r) => r.status === "failed");
  const needsAction = results.filter((r) => r.status === "needs_action");
  if (!paid.length && !started.length && !failed.length && !needsAction.length) return;
  const who = (await db.query(
    `SELECT gp.first_name, COALESCE(NULLIF(gp.email, ''), ga.login_email) AS email, o.organization_name
       FROM guardian_profiles gp
       LEFT JOIN guardian_accounts ga ON ga.guardian_id = gp.guardian_id
       LEFT JOIN organizations o ON o.organization_id = gp.organization_id
      WHERE gp.guardian_id = $1 AND gp.organization_id = $2 LIMIT 1`,
    [guardianId, organizationId]
  )).rows[0] || {};
  const school = who.organization_name || "";
  const greeting = who.first_name ? `Hi ${escapeHtml(who.first_name)},` : "Hello,";
  const lines = (list) => list.map((r) => ({ label: `${escapeHtml(r.item.billTitle)} · ${escapeHtml(r.item.studentName)}`, value: escapeHtml(money(r.item.amount, currency)) }));
  const base = (process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "https://managira.com").replace(/\/$/, "");
  const total = (list) => list.reduce((sum, r) => sum + Number(r.item.amount || 0), 0);

  // A bank debit started: it takes a few business days, so say so now (and again when it clears or is sent back).
  if (started.length) {
    await createNotification(db, {
      orgId: organizationId, recipientType: "guardian", recipientId: Number(guardianId), type: "payment_started",
      title: `Bank payment of ${money(total(started), currency)} started`,
      body: `${started.map((r) => `${r.item.billTitle} for ${r.item.studentName}`).join(", ")}. It takes a few business days to clear.`,
      link: PAGE,
    });
    if (who.email) {
      await sendEmailSafely({
        to: who.email,
        subject: `Bank payment of ${money(total(started), currency)} started`,
        html: renderCleanEmail({
          title: "Bank payment started",
          security: "We never ask for your card number, bank account or password by email. Make changes only after signing in at managira.com.",
          greeting,
          paragraphs: [`We started a payment of ${escapeHtml(money(total(started), currency))} from your bank account for what was due today. Bank payments take a few business days to clear. The bill shows as paid once it does, and we will email you if the bank sends it back.`],
          details: lines(started),
          cta: { text: "See your bills", url: `${base}${PAGE}` },
          schoolName: school,
          organizationId,
        }),
        onBehalfOf: organizationId,
      }, "PayGira autopay bank payment started");
    }
  }

  if (paid.length) {
    const bank = paid.every(isBank);
    await createNotification(db, {
      orgId: organizationId, recipientType: "guardian", recipientId: Number(guardianId), type: "payment_made",
      title: `Automatic payment of ${money(total(paid), currency)} made`,
      body: paid.map((r) => `${r.item.billTitle} for ${r.item.studentName}`).join(", "),
      link: PAGE,
    });
    if (who.email) {
      await sendEmailSafely({
        to: who.email,
        subject: `Automatic payment of ${money(total(paid), currency)} made`,
        html: renderCleanEmail({
          title: "Automatic payment made",
          security: "We never ask for your card number or password by email. Make changes only after signing in at managira.com.",
          greeting,
          paragraphs: [bank
            ? `Your bank payment of ${escapeHtml(money(total(paid), currency))} has cleared. Thank you.`
            : `Your card was charged ${escapeHtml(money(total(paid), currency))} for what was due today. Thank you.`],
          details: lines(paid),
          cta: { text: "See your receipts", url: `${base}${PAGE}` },
          schoolName: school,
          organizationId,
        }),
        onBehalfOf: organizationId,
      }, "PayGira autopay receipt");
    }
  }

  const problems = [...needsAction, ...failed];
  if (problems.length) {
    const asked = needsAction.length > 0;
    const bankFail = !asked && failed.every(isBank);
    const title = asked ? "Confirm your payment" : (bankFail ? "Your automatic bank payment didn't go through" : "Your automatic payment didn't go through");
    await createNotification(db, {
      orgId: organizationId, recipientType: "guardian", recipientId: Number(guardianId), type: "autopay_failed",
      title, body: problems.map((r) => `${r.item.billTitle} for ${r.item.studentName}, ${money(r.item.amount, currency)}`).join("; "),
      link: PAGE,
    });
    if (who.email) {
      const retry = failed.some((r) => !r.last);
      await sendEmailSafely({
        to: who.email,
        subject: asked ? "Please confirm your school payment" : title,
        html: renderCleanEmail({
          title,
          greeting,
          paragraphs: [
            asked
              ? "Your bank asked you to confirm this payment, so it wasn't taken. Please pay it on your Finance page."
              : (bankFail
                ? `Your bank sent back the payment for what was due on ${escapeHtml(dayText(problems[0].item.dueOn))}${failed[0] && failed[0].message ? ` (${escapeHtml(String(failed[0].message).replace(/^The bank sent it back: /, "").replace(/\.$/, ""))})` : ""}. The bill is still unpaid.${retry ? " We'll try again in 3 days, or you can pay now." : " Please pay it on your Finance page."}`
                : `We couldn't charge your card for what was due on ${escapeHtml(dayText(problems[0].item.dueOn))}.${retry ? " We'll try again in 3 days, or you can pay now." : " Please pay it on your Finance page."}`),
          ],
          details: lines(problems),
          cta: { text: "Pay now", url: `${base}${PAGE}` },
          schoolName: school,
          organizationId,
        }),
        onBehalfOf: organizationId,
      }, "PayGira autopay problem");
    }
  }
}

module.exports = { tell, money };
