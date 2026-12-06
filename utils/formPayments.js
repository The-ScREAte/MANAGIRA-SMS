"use strict";
// Payments on forms (feature form_payments). A Custom editor section that a parent or a student fills
// in can have Payment fields (utils/formPayAmount.js works out what an answer costs, on the server
// only) and the section option "Take payment":
//   bills - each answer becomes one PayGira bill on the child's account (the family pays it from
//           their Finance page like any bill);
//   now   - the same, and a parent is taken straight to the pay panel for that bill.
//
// One bill per answer: `form_payment_bills.entry_id` is the key, and the whole step holds a lock on the
// answer, so two saves landing together still make one bill. Changing an answer changes its bill only
// while nothing has been paid on it (not even a payment on its way); after that the bill stays as it
// was. Deleting an answer cancels its bill the same way. Staff entering a paper form, partial taps and
// drivers never make a bill (saveEntry only calls afterSave for a family's own save).
const { alreadyThere } = require("./schemaHas");
const pay = require("./formPayAmount");

const featureOn = (organizationId) => require("./shards/features").isOn("form_payments", { organizationId: Number(organizationId) });
const ready = (db) => alreadyThere(db, { tables: ["form_payment_bills", "finance_bills", "finance_bill_assignments"] });
// The school's own day (utils/schoolTime.js; the zone is read once and kept a minute), the server's UTC day if it can't be read.
const today = (organizationId) => {
  try { return require("./schoolTime").todayKey(organizationId); } catch (_e) { return new Date().toISOString().slice(0, 10); }
};

// Whether Payment fields and "Take payment" are offered to a school: the feature, and a way to receive money.
async function offered(db, organizationId) {
  if (!featureOn(organizationId) || !(await ready(db))) return false;
  return true;
}

// Any money paid, or on its way, against an assignment (a card payment started in the last two hours counts).
async function hasPayment(client, organizationId, assignmentId, withPending = true) {
  const { rows } = await client.query(
    `SELECT (a.amount_paid > 0
             OR EXISTS (SELECT 1 FROM finance_payments p WHERE p.organization_id = a.organization_id AND p.assignment_id = a.assignment_id)
             ${withPending ? `OR EXISTS (SELECT 1 FROM finance_pending_stripe_payments s WHERE s.organization_id = a.organization_id AND s.assignment_id = a.assignment_id
                         AND (s.status IN ('processing', 'succeeded', 'completed', 'paid') OR (s.status = 'pending' AND s.created_at > NOW() - INTERVAL '2 hours')))` : ""}) AS paid,
            a.status
       FROM finance_bill_assignments a WHERE a.assignment_id = $1 AND a.organization_id = $2`,
    [assignmentId, organizationId]
  );
  return rows[0] ? { paid: Boolean(rows[0].paid), status: rows[0].status } : null;
}
const pendingTable = (db) => alreadyThere(db, { tables: ["finance_pending_stripe_payments"] }).catch(() => false);

const linkFor = (studentId, assignmentId) => `/guardian/paygira?studentId=${Number(studentId)}&pay=${Number(assignmentId)}`;

// Makes, updates or cancels the bill of one answer. Returns what the page needs:
//   { billed: true, amount, assignmentId, billId, mode, url?, locked?, changed? } or { billed: false }.
async function afterSave(db, { organizationId, section, studentId, entryId, data, period = {}, saver = {} }) {
  if (!section || !section.payment || !(await offered(db, organizationId))) return { billed: false };
  const mode = section.payment.mode;
  const total = pay.totalOf(section, data);
  const amount = total.cents / 100;
  const withPending = await pendingTable(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('form-payment:' || $1::text))", [`${organizationId}:${entryId}`]);
    const { rows: [link] } = await client.query(
      "SELECT bill_id, assignment_id, amount FROM form_payment_bills WHERE entry_id = $1 AND organization_id = $2", [entryId, organizationId]);
    let out;
    if (link) {
      const state = await hasPayment(client, organizationId, link.assignment_id, withPending);
      if (!state || state.paid) {
        // Something is paid (or on its way): the bill stays exactly as it was.
        out = { billed: true, locked: true, changed: Math.abs(Number(link.amount) - amount) > 0.004, amount: Number(link.amount), assignmentId: Number(link.assignment_id), billId: Number(link.bill_id), mode };
      } else if (!(amount > 0)) {
        await client.query("UPDATE finance_bill_assignments SET status = 'cancelled', updated_at = NOW() WHERE assignment_id = $1 AND organization_id = $2", [link.assignment_id, organizationId]);
        await client.query("UPDATE finance_bills SET status = 'cancelled', updated_at = NOW() WHERE bill_id = $1 AND organization_id = $2", [link.bill_id, organizationId]);
        await client.query("UPDATE form_payment_bills SET amount = 0 WHERE entry_id = $1", [entryId]);
        out = { billed: false, cancelled: true };
      } else {
        // Unpaid: the bill follows the answer (and comes back if it had been cancelled).
        await client.query("UPDATE finance_bills SET amount = $3, status = 'active', updated_at = NOW() WHERE bill_id = $1 AND organization_id = $2", [link.bill_id, organizationId, amount]);
        await client.query("UPDATE finance_bill_assignments SET amount = $3, status = CASE WHEN status = 'cancelled' THEN 'pending' ELSE status END, updated_at = NOW() WHERE assignment_id = $1 AND organization_id = $2", [link.assignment_id, organizationId, amount]);
        await client.query("UPDATE form_payment_bills SET amount = $2 WHERE entry_id = $1", [entryId, amount]);
        out = { billed: true, amount, assignmentId: Number(link.assignment_id), billId: Number(link.bill_id), mode };
      }
    } else if (!(amount > 0)) {
      out = { billed: false };
    } else {
      await require("./schoolTime").entryFor(organizationId).catch(() => null);
      const due = section.dueDate && section.dueDate >= today(organizationId) ? section.dueDate : today(organizationId);
      const { rows: [bill] } = await client.query(
        `INSERT INTO finance_bills (organization_id, title, description, amount, bill_type, applies_to, school_year_id, term_id, due_date,
                                    accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status, target_student_ids)
         VALUES ($1, $2, $3, $4, 'one_time', 'students', $5, $6, $7::date, TRUE, TRUE, TRUE, FALSE, FALSE, 'active', ARRAY[$8]::int[]) RETURNING bill_id`,
        [organizationId, String(section.name || "Form").slice(0, 190), "From a form the family filled in.", amount, period.yearId || null, period.termId || null, due, studentId]
      );
      const { rows: [assignment] } = await client.query(
        `INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount, amount_paid, status)
         VALUES ($1, $2, $3, $4, 0, 'pending') RETURNING assignment_id`,
        [organizationId, bill.bill_id, studentId, amount]
      );
      await client.query(
        `INSERT INTO form_payment_bills (entry_id, organization_id, section_id, student_id, bill_id, assignment_id, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [entryId, organizationId, section.id, studentId, bill.bill_id, assignment.assignment_id, amount]
      );
      out = { billed: true, amount, assignmentId: Number(assignment.assignment_id), billId: Number(bill.bill_id), mode, created: true };
    }
    await client.query("COMMIT");
    if (out.billed && !out.locked && mode === "now" && saver.type === "parent") out.url = linkFor(studentId, out.assignmentId);
    return out;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* the connection is going back anyway */ }
    throw error;
  } finally {
    client.release();
  }
}

// An answer was deleted: its bill is cancelled unless something was paid on it.
async function afterDelete(db, organizationId, entryId) {
  if (!featureOn(organizationId) || !(await ready(db))) return { cancelled: false };
  const { rows: [link] } = await db.query("SELECT bill_id, assignment_id FROM form_payment_bills WHERE entry_id = $1 AND organization_id = $2", [entryId, organizationId]);
  if (!link) return { cancelled: false };
  const state = await hasPayment(db, organizationId, link.assignment_id, await pendingTable(db));
  if (!state || state.paid) return { cancelled: false, locked: true };
  await db.query("UPDATE finance_bill_assignments SET status = 'cancelled', updated_at = NOW() WHERE assignment_id = $1 AND organization_id = $2", [link.assignment_id, organizationId]);
  await db.query("UPDATE finance_bills SET status = 'cancelled', updated_at = NOW() WHERE bill_id = $1 AND organization_id = $2", [link.bill_id, organizationId]);
  return { cancelled: true };
}

// The sentence a family sees after saving.
function noticeFor(result) {
  if (!result || !result.billed) return "";
  const amount = pay.money(Math.round(result.amount * 100));
  if (result.locked) return result.changed
    ? "Saved. The payment you already made stays as it was. Contact the school to change it."
    : "";
  return result.mode === "now" ? "" : `Saved. ${amount} was added to your child's bills.`;
}

module.exports = { featureOn, ready, offered, afterSave, afterDelete, noticeFor, linkFor, hasPayment };
