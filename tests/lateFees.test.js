// The daily late-fee job (utils/paygira/billOptions.js applyLateFees, scheduled as 'paygira-late-fees'): before the
// New bill panel offered a late fee as an amount or a percent, nothing ever wrote late_fee_applied. Now a share
// still owing on a bill made with a late-fee kind, more than late_fee_after_days past its due date, gets the fee
// ONCE (late_fee_applied_at is the guard), and only then. It shows on the invoice and the parent's page, counts in
// what is owed and what the bill's panel says, and is refunded with the rest of a payment. Local test database
// (:55432) and the running local copy; every row made is removed.
const test = require("node:test");
const assert = require("node:assert/strict");
const options = require("../utils/paygira/billOptions");
const fixtures = require("./helpers/billFixtures");

let ctx, cookie, refunds;
test.before(async () => {
  ctx = await fixtures.open("Late");
  if (ctx.skip) return;
  refunds = require("../utils/paygira/refunds");
  for (const name of ["2027-02-06_refunds.sql"]) {
    const fs = require("fs"), path = require("path");
    for (const stmt of require("../scripts/migrate").splitStatements(fs.readFileSync(path.join(__dirname, "../database/migrations", name), "utf8"))) await ctx.db.query(stmt);
  }
  cookie = await ctx.staffCookie();
});
test.after(async () => { if (ctx && !ctx.skip) await ctx.cleanup(); });
const live = (name, fn) => test(name, async (t) => { if (!ctx || ctx.skip) return t.skip((ctx && ctx.skip) || "not started"); await fn(t); });

const LONG_AGO = "2026-11-10"; // inside the school's current term, well past any "after N days"
const one = async (billId, studentId) => (await ctx.rows(billId)).find((r) => r.student_id === studentId);
const lateRows = async (billIds) => (await ctx.db.query("SELECT bill_id, student_id, late_fee_applied::float8 AS late, late_fee_applied_at IS NOT NULL AS stamped FROM finance_bill_assignments WHERE bill_id = ANY($1::int[]) ORDER BY bill_id, student_id", [billIds])).rows;

live("only a bill made with a late-fee kind, still owing, more than N days late, gets the fee; once, never twice", async () => {
  const a = await ctx.student("LfA"), b = await ctx.student("LfB"), c = await ctx.student("LfC"), d = await ctx.student("LfD");
  const flat = await ctx.create(cookie, { amount: "200", due_date: LONG_AGO, target_student_ids: [a, b, c], late_fee_amount: "10", late_fee_kind: "amount", late_fee_after_days: "7" });
  assert.equal(flat.success, true, flat.message);
  const noKind = await ctx.create(cookie, { amount: "200", due_date: LONG_AGO, target_student_ids: [d], late_fee_amount: "10", late_fee_after_days: "7" }); // a bill the old way: the fee was only text
  const noFee = await ctx.create(cookie, { amount: "200", due_date: LONG_AGO, target_student_ids: [d] });
  const early = await ctx.create(cookie, { amount: "200", due_date: ctx.plusDays(3), target_student_ids: [d], late_fee_amount: "10", late_fee_kind: "amount", late_fee_after_days: "7" });
  const draft = await ctx.create(cookie, { amount: "200", due_date: LONG_AGO, target_student_ids: [d], late_fee_amount: "10", late_fee_kind: "amount", status: "draft" });
  const gone = await ctx.create(cookie, { amount: "200", due_date: LONG_AGO, target_student_ids: [d], late_fee_amount: "10", late_fee_kind: "amount" });
  assert.equal((await (await ctx.jpost(`${ctx.bills}/${gone.id}/cancel`, cookie, {})).json()).success, true);
  // b paid part (still owes), c paid in full
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = 50, status = 'partial' WHERE bill_id = $1 AND student_id = $2", [flat.id, b]);
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = amount, status = 'paid' WHERE bill_id = $1 AND student_id = $2", [flat.id, c]);
  const ids = [flat.id, noKind.id, noFee.id, early.id, draft.id, gone.id].filter(Boolean);

  const first = await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.ok(first.applied >= 2);
  const got = Object.fromEntries((await lateRows(ids)).map((r) => [`${r.bill_id}:${r.student_id}`, r]));
  assert.equal(got[`${flat.id}:${a}`].late, 10); assert.equal(got[`${flat.id}:${a}`].stamped, true);
  assert.equal(got[`${flat.id}:${b}`].late, 10, "part paid still owes, so it is late");
  assert.equal(got[`${flat.id}:${c}`].late, 0, "paid in full: no fee");
  for (const [bill, why] of [[noKind, "made without a late-fee kind"], [noFee, "no late fee"], [early, "not late yet"], [draft, "a draft has no shares"], [gone, "cancelled"]]) {
    const rows = (await lateRows([bill.id])).filter((r) => r.student_id === d);
    assert.ok(rows.every((r) => r.late === 0 && !r.stamped), `${why}: nothing added`);
  }
  // never twice, not even three runs at the same moment
  assert.equal((await options.applyLateFees(ctx.db, ctx.ORG, { notify: false })).applied, 0);
  await Promise.all([1, 2, 3].map(() => options.applyLateFees(ctx.db, ctx.ORG, { notify: false })));
  assert.equal((await one(flat.id, a)).late, 10);
  // the fee is not on the share's own amount: amount stays what was billed
  assert.equal((await one(flat.id, a)).amount, 200);
});

live("a fee added by the job shows on the invoice, the parent's page and the bill's panel, and counts in what is owed", async () => {
  const a = await ctx.student("LfShow");
  const parent = await ctx.parent("Lia", [a]);
  const bill = await ctx.create(cookie, { title: `Late show ${ctx.tag()}`, amount: "300", due_date: LONG_AGO, target_student_ids: [a], late_fee_amount: "5", late_fee_kind: "percent", late_fee_after_days: "7" });
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  const row = await one(bill.id, a);
  assert.equal(row.late, 15, "5% of 300");
  const gc = await ctx.guardianCookie(parent);
  const invoice = await (await ctx.call(`/guardian/paygira/invoice/${row.assignment_id}`, gc)).text();
  assert.ok(/Late fee/.test(invoice) && invoice.includes("15.00") && invoice.includes("315.00"), "invoice line and total");
  const page = await (await ctx.call("/guardian/paygira", gc)).text();
  assert.ok(/Includes a late fee of \$15\.00/.test(page), "the parent's page says what is in the amount");
  assert.ok(page.includes("$315.00"), "and shows what is owed");
  const detail = await (await ctx.jget(`${ctx.bills}/${bill.id}/detail.json`, cookie)).json();
  assert.equal(detail.totals.owed, 315); assert.equal(detail.totals.billed, 315);
  // the bell: the parent was told once
  await ctx.db.query("UPDATE finance_bill_assignments SET late_fee_applied = 0, late_fee_applied_at = NULL WHERE assignment_id = $1", [row.assignment_id]);
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: true });
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: true });
  const bells = (await ctx.db.query("SELECT count(*)::int AS n FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = $2 AND type = 'late_fee'", [ctx.ORG, parent])).rows[0].n;
  assert.equal(bells, 1, "told once, not once per run");
});

live("paying the bill and the fee settles it; a refund of that payment puts both back, and the job never adds the fee again", async () => {
  const a = await ctx.student("LfRefund");
  const bill = await ctx.create(cookie, { amount: "100", due_date: LONG_AGO, target_student_ids: [a], late_fee_amount: "10", late_fee_kind: "percent", late_fee_after_days: "3" });
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  let row = await one(bill.id, a);
  assert.equal(row.late, 10);
  // the office records $110 cash (the same arithmetic as the payment page)
  const pay = async (amount) => {
    const p = (await ctx.db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method, reference) VALUES ($1,$2,$3,$4,$5,'cash','') RETURNING payment_id", [ctx.ORG, row.assignment_id, bill.id, a, amount])).rows[0].payment_id;
    const total = Number((await ctx.db.query("SELECT COALESCE(SUM(amount),0) AS s FROM finance_payments WHERE assignment_id = $1", [row.assignment_id])).rows[0].s);
    const applied = Math.min(total, row.amount + row.late);
    await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = $2, status = $3 WHERE assignment_id = $1", [row.assignment_id, applied, applied >= row.amount + row.late ? "paid" : "partial"]);
    return p;
  };
  const pid = await pay(110);
  row = await one(bill.id, a);
  assert.equal(row.paid, 110); assert.equal(row.status, "paid");
  const out = await refunds.refund(ctx.db, { organizationId: ctx.ORG, paymentId: pid, amount: 110, reason: "Paid twice", notify: false, by: { userId: null, name: "Test Late fees", role: "Manager" } });
  assert.ok(out, "the whole $110, fee included, can be refunded");
  row = await one(bill.id, a);
  assert.equal(row.paid, 0); assert.equal(row.status === "paid", false);
  assert.equal(row.late, 10, "the fee stays on the bill: it is owed again");
  assert.equal(Math.round((row.amount + row.late - row.paid) * 100), 11000);
  assert.equal((await options.applyLateFees(ctx.db, ctx.ORG, { notify: false })).applied, 0, "a refund never makes the job add it again");
  assert.equal((await one(bill.id, a)).late, 10);
});

live("editing the late fee after the job ran changes nothing that was added, and a repeating bill never gets one", async () => {
  const a = await ctx.student("LfEdit");
  const bill = await ctx.create(cookie, { title: `Late edit ${ctx.tag()}`, amount: "100", due_date: LONG_AGO, target_student_ids: [a], late_fee_amount: "10", late_fee_kind: "amount", late_fee_after_days: "3" });
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  const b = await ctx.bill(bill.id);
  const edit = await ctx.jpost(`${ctx.bills}/${bill.id}/edit`, cookie, { title: b.title, amount: "100", due_date: LONG_AGO, how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [a], accepts_cash: true, status: "active", late_fee_amount: "99", late_fee_kind: "amount", late_fee_after_days: "3", items: [], student_amounts: {}, bill_kind: "" });
  assert.equal((await edit.json()).success, true);
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.equal((await one(bill.id, a)).late, 10);
  const rep = await ctx.create(cookie, { amount: "20", how: "repeats", recurrence: "weekly", due_date: ctx.plusDays(-30), recurrence_end_date: ctx.plusDays(-5), target_student_ids: [a], late_fee_amount: "5", late_fee_kind: "amount" });
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.ok((await lateRows([rep.id])).every((r) => r.late === 0), "repeating bills are left out");
});

live("the daily job is registered and runs through runLateFees", async () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "../jobs/scheduler.js"), "utf8");
  assert.match(src, /'paygira-late-fees'[\s\S]{0,200}runLateFees/);
  assert.equal(typeof options.runLateFees, "function");
});
