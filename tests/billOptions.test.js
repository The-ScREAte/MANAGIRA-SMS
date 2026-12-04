// More ways to make a bill (utils/paygira/billOptions.js): kinds, items, another amount for some students,
// a late fee as an amount or a percent (added once by the daily job), a plan fee on installments, and that a
// plain bill behaves exactly as before. The maths runs on its own; the rest runs against the local test
// database (:55432) and the running local copy (http://127.0.0.1:4344) at school 63, and removes what it makes.
const test = require("node:test");
const assert = require("node:assert/strict");

const options = require("../utils/paygira/billOptions");
const fixtures = require("./helpers/billFixtures");

// ---------- the maths and what a person types (no database) ----------
test("items: at least two, named, positive, added up to the cent", () => {
  const ok = options.cleanItems([{ name: " Tuition ", amount: "1200.10" }, { name: "Books", amount: "99.95" }, { name: "", amount: "" }]);
  assert.deepEqual(ok.items.map((i) => i.name), ["Tuition", "Books"]);
  assert.equal(ok.total, 1300.05);
  assert.deepEqual(options.cleanItems([]), { items: [], total: 0 });
  assert.throws(() => options.cleanItems([{ name: "Only one", amount: "5" }]), /at least two/);
  assert.throws(() => options.cleanItems([{ name: "A", amount: "5" }, { name: "", amount: "6" }]), /Give item 2 a name/);
  for (const bad of ["0", "-3", "abc", "NaN", "Infinity", "1e9", ""]) assert.throws(() => options.cleanItems([{ name: "A", amount: "5" }, { name: "B", amount: bad }]), /./, bad);
  assert.throws(() => options.cleanItems(Array.from({ length: 21 }, (_, i) => ({ name: `I${i}`, amount: "1" }))), /up to 20/);
  assert.equal(options.cleanItems([{ name: "A", amount: "0.1" }, { name: "B", amount: "0.2" }]).total, 0.3); // no floating point drift
});

test("another amount for some students: only valid ids and positive amounts", () => {
  assert.deepEqual(options.cleanStudentAmounts({ 5: "800", 6: "", x: "3", 7: "-1".replace("-", "") }, { allowed: new Set([5, 7]) }), { 5: 800, 7: 1 });
  assert.deepEqual(options.cleanStudentAmounts({ 5: "800" }, { allowed: new Set([9]) }), {});
  assert.throws(() => options.cleanStudentAmounts({ 5: "0" }), /above zero/);
  assert.throws(() => options.cleanStudentAmounts({ 5: "NaN" }));
});

test("late fee: an amount or a percent, stated plainly; nothing when it is empty", () => {
  assert.deepEqual(options.cleanLateFee({ kind: "percent", value: "5", days: "10" }), { kind: "percent", value: 5, days: 10 });
  assert.deepEqual(options.cleanLateFee({ kind: "nonsense", value: "12.5" }), { kind: "amount", value: 12.5, days: 7 });
  assert.deepEqual(options.cleanLateFee({ kind: "percent", value: "" }), { kind: null, value: 0, days: 7 });
  assert.throws(() => options.cleanLateFee({ kind: "percent", value: "101" }), /100%/);
  assert.equal(options.lateFeeOn({ late_fee_kind: "percent", late_fee_amount: 5 }, 333.33), 16.67);
  assert.equal(options.lateFeeOn({ late_fee_kind: "amount", late_fee_amount: 25 }, 999), 25);
  assert.equal(options.lateFeeOn({ late_fee_kind: null, late_fee_amount: 25 }, 999), 0); // a bill from before: never added
  assert.match(options.lateFeeText({ late_fee_kind: "percent", late_fee_amount: 5, late_fee_after_days: 7 }), /5% of the amount billed .* more than 7 days late/);
  assert.match(options.lateFeeText({ late_fee_kind: "amount", late_fee_amount: 10, late_fee_after_days: 1 }), /\$10\.00 .* more than 1 day late/);
  assert.equal(options.lateFeeText({ late_fee_kind: null, late_fee_amount: 10 }), "");
});

test("plan fee: a flat amount or a percent of the total, shared out to the cent", () => {
  assert.deepEqual(options.cleanPlanFee({ kind: "none", value: "5" }), { kind: "none", value: 0 });
  assert.equal(options.planFeeOn(options.cleanPlanFee({ kind: "percent", value: "5" }), 1000), 50);
  assert.equal(options.planFeeOn(options.cleanPlanFee({ kind: "flat", value: "25" }), 1000), 25);
  assert.throws(() => options.cleanPlanFee({ kind: "percent", value: "150" }), /100%/);
  const split = options.shareCents(10, [333.33, 333.33, 333.34]);
  assert.equal(Math.round(split.reduce((t, x) => t + x * 100, 0)), 1000);
  assert.deepEqual(options.splitCents(100, 3), [33.33, 33.33, 33.34]);
  for (let total = 1; total < 400; total += 37) for (const n of [2, 3, 7, 12]) assert.equal(Math.round(options.splitCents(total / 3, n).reduce((t, x) => t + x * 100, 0)), Math.round(Math.round(total / 3 * 100)));
});

// ---------- the database and the running copy ----------
let ctx, cookie;
test.before(async () => {
  ctx = await fixtures.open("Opts");
  if (ctx.skip) return;
  cookie = await ctx.staffCookie();
  await new Promise((r) => setTimeout(r, 300));
});
test.after(async () => { if (ctx && !ctx.skip) await ctx.cleanup(); });
const live = (name, fn) => test(name, async (t) => { if (!ctx || ctx.skip) return t.skip((ctx && ctx.skip) || "not started"); await fn(t); });

live("a plain bill is exactly what it was: no kind, no items, no late fee kind", async () => {
  const a = await ctx.student("Plain");
  const out = await ctx.create(cookie, { amount: "250", target_student_ids: [a], late_fee_amount: "10", late_fee_after_days: "5" });
  assert.equal(out.success, true, out.message);
  const bill = await ctx.bill(out.id);
  assert.equal(bill.kind, null); assert.equal(bill.student_amounts, null); assert.equal(bill.plan_fee_n, 0);
  // the late fee is stored as the school typed it; the job adds it only for a bill made with a kind
  assert.equal(bill.late_n, 10);
  assert.equal((await ctx.db.query("SELECT COUNT(*)::int AS n FROM finance_bill_items WHERE bill_id = $1", [out.id])).rows[0].n, 0);
  assert.deepEqual((await ctx.rows(out.id)).map((r) => r.amount), [250]);
});

live("kind: a built-in one, then one of the school's own, kept for next time", async () => {
  const a = await ctx.student("Kind");
  const name = `Zk${Date.now().toString(36)}`;
  const first = await ctx.create(cookie, { amount: "40", target_student_ids: [a], bill_kind: "Trip" });
  assert.equal(first.success, true, first.message);
  assert.equal((await ctx.bill(first.id)).kind, "Trip");
  const second = await ctx.create(cookie, { amount: "40", target_student_ids: [a], bill_kind: name });
  assert.equal((await ctx.bill(second.id)).kind, name);
  assert.ok((await options.kindsFor(ctx.db, ctx.ORG)).includes(name));
  // spelled another way, it is the same kind
  const third = await ctx.create(cookie, { amount: "40", target_student_ids: [a], bill_kind: name.toUpperCase() });
  assert.equal((await ctx.bill(third.id)).kind, name);
  assert.equal((await ctx.db.query("SELECT COUNT(*)::int AS n FROM finance_bill_kinds WHERE organization_id = $1 AND lower(name) = lower($2)", [ctx.ORG, name])).rows[0].n, 1);
  // the list filters by kind: Report Builder can read it
  const r = await ctx.db.query("SELECT to_jsonb(b)->>'kind' AS k FROM finance_bills b WHERE bill_id = $1", [first.id]);
  assert.equal(r.rows[0].k, "Trip");
});

live("items: one bill, the total to the cent, each line kept; the invoice lists them", async () => {
  const a = await ctx.student("Items"), b = await ctx.student("Items2");
  const out = await ctx.create(cookie, { amount: "1", target_student_ids: [a, b], items: [{ name: "Tuition", amount: "1200.10" }, { name: "Books", amount: "99.95" }, { name: "Lunch plan", amount: "0.30" }] });
  assert.equal(out.success, true, out.message);
  const bill = await ctx.bill(out.id);
  assert.equal(bill.amount_n, 1300.35, "the amount typed is ignored: the items decide");
  assert.deepEqual((await ctx.rows(out.id)).map((r) => r.amount), [1300.35, 1300.35]);
  const items = (await ctx.db.query("SELECT name, amount::float8 AS amount FROM finance_bill_items WHERE bill_id = $1 ORDER BY position", [out.id])).rows;
  assert.deepEqual(items, [{ name: "Tuition", amount: 1200.1 }, { name: "Books", amount: 99.95 }, { name: "Lunch plan", amount: 0.3 }]);
  assert.equal(Math.round(items.reduce((t, i) => t + i.amount * 100, 0)), Math.round(bill.amount_n * 100));
  const parent = await ctx.parent("Ira", [a]);
  const invoice = await (await ctx.call(`/guardian/paygira/invoice/${(await ctx.rows(out.id))[0].assignment_id}`, await ctx.guardianCookie(parent))).text();
  for (const word of ["Tuition", "Books", "Lunch plan", "1,300.35"]) assert.ok(invoice.includes(word), `invoice shows ${word}`);
  // a receipt for a payment on it names the items too
  const first = (await ctx.rows(out.id))[0];
  const pid = (await ctx.db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method) VALUES ($1, $2, $3, $4, 100, 'cash') RETURNING payment_id", [ctx.ORG, first.assignment_id, out.id, first.student_id])).rows[0].payment_id;
  const receipt = await (await ctx.call(`/guardian/paygira/receipt/${pid}`, await ctx.guardianCookie(parent))).text();
  for (const word of ["Tuition", "Lunch plan", "1,300.35"]) assert.ok(receipt.includes(word), `receipt shows ${word}`);
  // and the student's ledger (Family accounts) lists the items and the kind
  const ledger = await (await ctx.jget(`/account/settings/finance/students/${a}/detail.json`, cookie)).json();
  const line = ledger.bills.find((x) => x.bill_id === out.id);
  assert.deepEqual(line.items.map((i) => i.name), ["Tuition", "Books", "Lunch plan"]);
  // one item is not a bill with items
  const bad = await ctx.create(cookie, { amount: "10", target_student_ids: [a], items: [{ name: "Only", amount: "10" }] });
  assert.equal(bad.success, false); assert.match(bad.message, /at least two/);
  // items and installments don't mix
  const mix = await ctx.create(cookie, { amount: "10", target_student_ids: [a], how: "installments", parts: [{ amount: "5", due_date: ctx.plusDays(5) }, { amount: "5", due_date: ctx.plusDays(10) }], items: [{ name: "A", amount: "5" }, { name: "B", amount: "5" }] });
  assert.equal(mix.success, true); // items are ignored for a plan (the page hides them); nothing is made with items
  assert.equal((await ctx.db.query("SELECT COUNT(*)::int AS n FROM finance_bill_items WHERE bill_id = ANY($1::int[])", [mix.ids])).rows[0].n, 0);
});

live("a different amount for some students; others owe the bill's amount; discounts apply on top", async () => {
  const a = await ctx.student("Per1"), b = await ctx.student("Per2"), c = await ctx.student("Per3"), outsider = await ctx.student("Out");
  const discounts = require("../utils/paygira/discounts");
  await discounts.saveRule(ctx.db, ctx.ORG, { kind: "custom", active: true, mode: "percent", value: "10", student_ids: [b] });
  try {
    const out = await ctx.create(cookie, { amount: "1000", target_student_ids: [a, b, c], student_amounts: { [b]: "800", [c]: "1000", [outsider]: "5" } });
    assert.equal(out.success, true, out.message);
    const r = Object.fromEntries((await ctx.rows(out.id)).map((x) => [x.student_id, x]));
    assert.equal(r[a].amount, 1000);
    assert.equal(r[b].amount, 720, "800 less 10%"); assert.equal(r[b].original, 800); assert.equal(r[b].discount, 80);
    assert.equal(r[c].amount, 1000, "an amount equal to the bill's is not stored");
    assert.equal(r[outsider], undefined);
    assert.deepEqual((await ctx.bill(out.id)).student_amounts, { [b]: 800 });
    // the preview prices each student on their own amount
    const preview = await (await ctx.jpost(`${ctx.bills}/discount-preview`, cookie, { amount: "1000", due_date: ctx.plusDays(20), how: "once", applies_to: "students", target_student_ids: [a, b, c], student_amounts: { [b]: "800" } })).json();
    assert.equal(preview.count, 1);
    assert.deepEqual([preview.items[0].was, preview.items[0].now], [800, 720]);
    // editing the bill's amount keeps each student's own amount; the discount stays in proportion
    const edit = await ctx.jpost(`${ctx.bills}/${out.id}/edit`, cookie, { title: (await ctx.bill(out.id)).title, amount: "1100", due_date: ctx.plusDays(20), how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [a, b, c], accepts_cash: true, status: "active", student_amounts: { [b]: "800" }, items: [], bill_kind: "", late_fee_amount: 0 });
    assert.equal((await edit.json()).success, true);
    const r2 = Object.fromEntries((await ctx.rows(out.id)).map((x) => [x.student_id, x]));
    assert.equal(r2[a].amount, 1100); assert.equal(r2[b].amount, 720); assert.equal(r2[c].amount, 1100);
    // clearing them puts everyone on the bill's amount
    const clear = await ctx.jpost(`${ctx.bills}/${out.id}/edit`, cookie, { title: (await ctx.bill(out.id)).title, amount: "1100", due_date: ctx.plusDays(20), how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [a, b, c], accepts_cash: true, status: "active", student_amounts: {}, items: [], bill_kind: "", late_fee_amount: 0 });
    assert.equal((await clear.json()).success, true);
    assert.equal((await ctx.bill(out.id)).student_amounts, null);
    assert.equal((await ctx.rows(out.id)).find((x) => x.student_id === b).amount, 990, "1100 less 10%");
  } finally { await ctx.db.query("DELETE FROM finance_discount_rules WHERE organization_id = $1 AND kind = 'custom'", [ctx.ORG]); }
});

live("late fee: an amount or a percent, added once by the daily job, never twice, never on a paid or repeating bill", async () => {
  const a = await ctx.student("Late1"), b = await ctx.student("Late2"), c = await ctx.student("Late3");
  const due = "2026-11-10"; // inside the current term, long past
  const percent = await ctx.create(cookie, { amount: "300", due_date: due, target_student_ids: [a, b], late_fee_amount: "5", late_fee_kind: "percent", late_fee_after_days: "7" });
  assert.equal(percent.success, true, percent.message);
  const flat = await ctx.create(cookie, { amount: "300", due_date: due, target_student_ids: [a], late_fee_amount: "12.50", late_fee_kind: "amount", late_fee_after_days: "7" });
  const notYet = await ctx.create(cookie, { amount: "300", due_date: ctx.plusDays(20), target_student_ids: [a], late_fee_amount: "9", late_fee_kind: "amount", late_fee_after_days: "7" });
  const legacy = await ctx.create(cookie, { amount: "300", due_date: due, target_student_ids: [a], late_fee_amount: "30" }); // made without a kind: never added
  assert.equal((await ctx.bill(percent.id)).late_fee_kind, "percent");
  assert.equal((await ctx.bill(legacy.id)).late_fee_kind, null);
  // b already paid in full: no fee
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = amount, status = 'paid' WHERE bill_id = $1 AND student_id = $2", [percent.id, b]);

  const first = await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.ok(first.applied >= 2);
  const p = Object.fromEntries((await ctx.rows(percent.id)).map((x) => [x.student_id, x]));
  assert.equal(p[a].late, 15, "5% of 300"); assert.equal(p[b].late, 0);
  assert.equal((await ctx.rows(flat.id))[0].late, 12.5);
  assert.equal((await ctx.rows(notYet.id))[0].late, 0);
  assert.equal((await ctx.rows(legacy.id))[0].late, 0);
  // never twice
  const second = await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.equal(second.applied, 0);
  assert.equal((await ctx.rows(percent.id)).find((x) => x.student_id === a).late, 15);
  // two runs at once still add it once
  const d = await ctx.create(cookie, { amount: "200", due_date: due, target_student_ids: [c], late_fee_amount: "10", late_fee_kind: "percent", late_fee_after_days: "3" });
  await Promise.all([options.applyLateFees(ctx.db, ctx.ORG, { notify: false }), options.applyLateFees(ctx.db, ctx.ORG, { notify: false }), options.applyLateFees(ctx.db, ctx.ORG, { notify: false })]);
  assert.equal((await ctx.rows(d.id))[0].late, 20);
  // the balance, the invoice and the parent's page all count it
  const parent = await ctx.parent("Lia", [a]);
  const gc = await ctx.guardianCookie(parent);
  const assignment = (await ctx.rows(percent.id)).find((x) => x.student_id === a).assignment_id;
  const invoice = await (await ctx.call(`/guardian/paygira/invoice/${assignment}`, gc)).text();
  assert.ok(invoice.includes("Late fee")); assert.ok(invoice.includes("5% of the amount billed")); assert.ok(invoice.includes("315.00"));
  // editing the late fee afterwards never adds it again or changes what was added
  const bill = await ctx.bill(percent.id);
  const edit = await ctx.jpost(`${ctx.bills}/${percent.id}/edit`, cookie, { title: bill.title, amount: "300", due_date: due, how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [a, b], accepts_cash: true, status: "active", late_fee_amount: "50", late_fee_kind: "percent", late_fee_after_days: "7", items: [], student_amounts: {}, bill_kind: "" });
  assert.equal((await edit.json()).success, true);
  await options.applyLateFees(ctx.db, ctx.ORG, { notify: false });
  assert.equal((await ctx.rows(percent.id)).find((x) => x.student_id === a).late, 15);
  // paying the whole thing (amount and fee) settles it
  const owed = 315;
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = $2 WHERE assignment_id = $1", [assignment, owed]);
  const row = (await ctx.rows(percent.id)).find((x) => x.student_id === a);
  assert.equal(Math.max(row.amount + row.late - row.paid, 0), 0);
});

live("a repeating bill gets no late fee kind, and the form's fee on it is kept as typed", async () => {
  const a = await ctx.student("Rep");
  const out = await ctx.create(cookie, { amount: "20", how: "repeats", recurrence: "weekly", due_date: ctx.plusDays(1), recurrence_end_date: ctx.plusDays(25), target_student_ids: [a], late_fee_amount: "5", late_fee_kind: "percent" });
  assert.equal(out.success, true, out.message);
  assert.equal((await ctx.bill(out.id)).late_fee_kind, null);
});

live("installments: a plan fee as a percent is shared over the parts; the parts add up to the total plus the fee", async () => {
  const a = await ctx.student("Plan");
  const out = await ctx.create(cookie, {
    title: `Plan ${ctx.tag()}`, amount: "1000", how: "installments", target_student_ids: [a], bill_kind: "Tuition", plan_fee_kind: "percent", plan_fee_value: "5",
    parts: [{ amount: "333.33", due_date: ctx.plusDays(5) }, { amount: "333.33", due_date: ctx.plusDays(15) }, { amount: "333.34", due_date: ctx.plusDays(25) }],
  });
  assert.equal(out.success, true, out.message);
  assert.equal(out.ids.length, 3);
  let sum = 0, fees = 0;
  for (const id of out.ids) {
    const bill = await ctx.bill(id);
    assert.equal(bill.kind, "Tuition"); assert.equal(bill.bill_type, "installment");
    const rows = await ctx.rows(id);
    assert.equal(rows.length, 1);
    assert.equal(Math.round(rows[0].amount * 100), Math.round(bill.amount_n * 100));
    sum += Math.round(rows[0].amount * 100); fees += Math.round(bill.plan_fee_n * 100);
  }
  assert.equal(fees, 5000, "5% of 1,000.00");
  assert.equal(sum, 105000);
  const parent = await ctx.parent("Pia", [a]);
  const row = (await ctx.rows(out.ids[0]))[0];
  const invoice = await (await ctx.call(`/guardian/paygira/invoice/${row.assignment_id}`, await ctx.guardianCookie(parent))).text();
  assert.ok(invoice.includes("Payment plan fee"));
  // a flat fee
  const flat = await ctx.create(cookie, { title: `Plan ${ctx.tag()}`, amount: "100", how: "installments", target_student_ids: [a], plan_fee_kind: "flat", plan_fee_value: "10", parts: [{ amount: "50", due_date: ctx.plusDays(5) }, { amount: "50", due_date: ctx.plusDays(15) }] });
  assert.equal(flat.success, true, flat.message);
  const amounts = [];
  for (const id of flat.ids) amounts.push((await ctx.rows(id))[0].amount);
  assert.deepEqual(amounts, [55, 55]);
  // the parts still have to add up to the total typed
  const wrong = await ctx.create(cookie, { amount: "100", how: "installments", target_student_ids: [a], parts: [{ amount: "50", due_date: ctx.plusDays(5) }] });
  assert.equal(wrong.success, false);
});

live("editing a bill with items replaces them and the total follows", async () => {
  const a = await ctx.student("EditItems");
  const out = await ctx.create(cookie, { amount: "1", target_student_ids: [a], items: [{ name: "A", amount: "10" }, { name: "B", amount: "15" }] });
  const bill = await ctx.bill(out.id);
  const edit = await ctx.jpost(`${ctx.bills}/${out.id}/edit`, cookie, { title: bill.title, amount: "1", due_date: ctx.plusDays(20), how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [a], accepts_cash: true, status: "active", items: [{ name: "A", amount: "10" }, { name: "B", amount: "15" }, { name: "C", amount: "7.25" }], bill_kind: "Books", student_amounts: {}, late_fee_amount: 0 });
  assert.equal((await edit.json()).success, true);
  assert.equal((await ctx.bill(out.id)).amount_n, 32.25);
  assert.equal((await ctx.rows(out.id))[0].amount, 32.25);
  assert.equal((await ctx.bill(out.id)).kind, "Books");
  // detail for the panel
  const detail = await (await ctx.jget(`${ctx.bills}/${out.id}/detail.json`, cookie)).json();
  assert.equal(detail.bill.items.length, 3); assert.equal(detail.bill.kind, "Books");
});

live("what the report builder reads, and nothing breaks when a school has a bill without any of this", async () => {
  const list = await (await ctx.call("/account/settings/finance?section=bills&embed=workspace", cookie, { headers: { accept: "text/html", "sec-fetch-dest": "iframe" } })).text();
  assert.ok(list.includes("fbData"), "the Bills page draws");
  const data = JSON.parse(/id="fbData">([\s\S]*?)<\/script>/.exec(list)[1]);
  assert.equal(data.billOptions, true);
  assert.ok(data.kinds.includes("Tuition"));
  // Report Builder reads the kind through the same column
  const rb = await ctx.db.query("SELECT to_jsonb(b)->>'kind' AS kind FROM finance_bills b WHERE organization_id = $1 AND to_jsonb(b)->>'kind' IS NOT NULL LIMIT 1", [ctx.ORG]);
  assert.ok(rb.rows.length);
});
