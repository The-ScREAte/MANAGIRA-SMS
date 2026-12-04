// Installments after a bill exists (utils/paygira/installmentPlans.js): a family asks, the school approves,
// changes or declines, a plan with a fee is offered first, and the unpaid bills become installment bills
// that add up to the cent. Runs the plan maths on its own, the rest against the local test database
// (:55432) and the running local copy (http://127.0.0.1:4344) at school 63, and removes what it makes.
const test = require("node:test");
const assert = require("node:assert/strict");

const plans = require("../utils/paygira/installmentPlans");
const fixtures = require("./helpers/billFixtures");

// ---------- the plan (no database) ----------
test("a plan: parts add up to what is owed plus the fee, to the cent, for every number of parts", () => {
  for (const owed of [100, 99.99, 1000.01, 3333.33, 0.07 + 10]) {
    for (const parts of [2, 3, 4, 7, 12]) {
      for (const fee of [{ kind: "none", value: 0 }, { kind: "flat", value: 25 }, { kind: "percent", value: 5 }, { kind: "percent", value: 3.3 }]) {
        const plan = plans.buildPlan({ owed: [{ studentId: 1, owed }, { studentId: 2, owed: owed / 3 }], parts, spacing: "month", firstDue: "2026-12-20", fee });
        let sum = 0;
        plan.students.forEach((s) => {
          const own = s.parts.reduce((t, p) => t + Math.round(p.amount * 100), 0);
          assert.equal(own, Math.round(s.total * 100), `${owed} in ${parts}`);
          assert.equal(Math.round(s.total * 100), Math.round(s.owed * 100) + Math.round(s.fee * 100));
          sum += own;
        });
        assert.equal(sum, Math.round(plan.total * 100));
        assert.equal(Math.round(plan.total * 100), Math.round(plan.owed * 100) + Math.round(plan.fee * 100));
        if (fee.kind === "flat") assert.equal(plan.fee, 25, "a flat fee is for the whole plan, shared between the children");
      }
    }
  }
});

test("a plan's dates: monthly keeps the day (short months end on their last day), weekly and every 2 weeks", () => {
  assert.deepEqual(plans.datesFor("2027-01-31", 4, "month"), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  assert.deepEqual(plans.datesFor("2026-12-20", 3, "2weeks"), ["2026-12-20", "2027-01-03", "2027-01-17"]);
  assert.deepEqual(plans.datesFor("2026-12-20", 3, "week"), ["2026-12-20", "2026-12-27", "2027-01-03"]);
});

test("the terms a person types are checked", () => {
  assert.throws(() => plans.cleanTerms({ parts: 1, spacing: "month", firstDue: "2099-01-01" }), /between 2 and/);
  assert.throws(() => plans.cleanTerms({ parts: 13, spacing: "month", firstDue: "2099-01-01" }), /between 2 and/);
  assert.throws(() => plans.cleanTerms({ parts: 3, spacing: "month", firstDue: "2099-13-45" }), /first payment/);
  assert.throws(() => plans.cleanTerms({ parts: 3, spacing: "month", firstDue: "2001-01-01" }), /past/);
  assert.throws(() => plans.cleanTerms({ parts: 6, firstDue: "2099-01-01" }, { maxParts: 4 }), /between 2 and 4/);
  assert.equal(plans.cleanTerms({ parts: "3", spacing: "nonsense", firstDue: "2099-01-01" }).spacing, "month");
  assert.deepEqual(plans.cleanTerms({ parts: 3, firstDue: "2099-01-01", feeKind: "percent", feeValue: "5" }).fee, { kind: "percent", value: 5 });
  assert.throws(() => plans.cleanTerms({ parts: 3, firstDue: "2099-01-01", feeKind: "percent", feeValue: "500" }), /100%/);
  assert.deepEqual(plans.settingsOf({}), { on: false, maxParts: 6 });
  assert.deepEqual(plans.settingsOf({ installment_requests: "on", installment_max_parts: "99" }), { on: true, maxParts: 12 });
});

// ---------- the database and the running copy ----------
let ctx, cookie;
test.before(async () => {
  ctx = await fixtures.open("Plans");
  if (ctx.skip) return;
  cookie = await ctx.staffCookie();
  await new Promise((r) => setTimeout(r, 300));
});
test.after(async () => { if (ctx && !ctx.skip) await ctx.cleanup(); });
const live = (name, fn) => test(name, async (t) => { if (!ctx || ctx.skip) return t.skip((ctx && ctx.skip) || "not started"); await fn(t); });

const ASK = "/guardian/installments/ask";
const owedSql = "SELECT COALESCE(SUM(amount + late_fee_applied - amount_paid), 0)::float8 AS owed FROM finance_bill_assignments WHERE student_id = $1 AND status <> 'cancelled'";
async function family(first) {
  const kid = await ctx.student(first);
  const mom = await ctx.parent(`${first}Mom`, [kid]);
  return { kid, mom, gc: await ctx.guardianCookie(mom) };
}
const ask = (f, body) => ctx.jpost(ASK, f.gc, body).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const school = (path, body) => ctx.jpost(`${ctx.bills}/installments/${path}`, cookie, body).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const lastRequest = async (kid) => (await ctx.db.query("SELECT * FROM finance_installment_requests WHERE organization_id = $1 AND $2::int = ANY(student_ids) ORDER BY request_id DESC LIMIT 1", [ctx.ORG, kid])).rows[0];

live("off until the school turns it on: a family can't ask, and the school's list is closed", async () => {
  const f = await family("Off");
  const b = await ctx.create(cookie, { amount: "600", target_student_ids: [f.kid] });
  const [a] = await ctx.rows(b.id);
  await ctx.psp({ installment_requests: "off" });
  const refused = await ask(f, { assignment_ids: [a.assignment_id], parts: 3, spacing: "month" });
  assert.equal(refused.success, false); assert.match(refused.message, /isn't taking installment requests/);
  assert.equal((await ctx.db.query("SELECT COUNT(*)::int AS n FROM finance_installment_requests WHERE $1::int = ANY(student_ids)", [f.kid])).rows[0].n, 0);
  // the parent's page offers nothing
  const page = await (await ctx.call("/guardian/paygira", f.gc)).text();
  assert.ok(!page.includes("Ask to pay in installments"));
});

live("a family asks, the school approves with no fee: the unpaid bill becomes parts that add up, the family is told", async () => {
  await ctx.psp({ installment_requests: "on", installment_max_parts: 6 });
  const f = await family("Asks");
  const b = await ctx.create(cookie, { title: `Tuition ${ctx.tag()}`, amount: "1000.01", target_student_ids: [f.kid], bill_kind: "Tuition", due_date: ctx.plusDays(10) });
  const [a] = await ctx.rows(b.id);
  // the parent's page offers it
  const page = await (await ctx.call("/guardian/paygira", f.gc)).text();
  assert.ok(page.includes("Ask to pay in installments"), "the bill has the link");
  assert.ok((await ask(f, { assignment_ids: [a.assignment_id], parts: 9, spacing: "month" })).message.match(/between 2 and 6/), "more parts than the school allows");
  const sent = await ask(f, { assignment_ids: [a.assignment_id], parts: 3, spacing: "month", note: "Paid monthly please" });
  assert.equal(sent.success, true, sent.message);
  let req = await lastRequest(f.kid);
  assert.equal(req.status, "pending"); assert.equal(req.parts, 3); assert.equal(Number(req.owed_total), 1000.01); assert.equal(req.family_note, "Paid monthly please");
  // asking again for the same bill is refused
  assert.match((await ask(f, { assignment_ids: [a.assignment_id], parts: 3, spacing: "month" })).message, /already in a request/);
  // the school's list, with the count
  const list = await (await ctx.jget(`${ctx.bills}/installments.json`, cookie)).json();
  assert.ok(list.requests.some((r) => r.id === req.request_id && r.status === "pending"));
  // preview then approve with new terms
  const preview = await school("preview", { request_id: req.request_id, parts: 4, spacing: "2weeks", first_due: ctx.plusDays(7), fee_kind: "none" });
  assert.equal(preview.success, true, preview.message);
  assert.equal(preview.plan.students[0].parts.length, 4);
  assert.equal(Math.round(preview.plan.total * 100), 100001);
  const ok = await school(`${req.request_id}/approve`, { parts: 4, spacing: "2weeks", first_due: ctx.plusDays(7), fee_kind: "none", note: "Welcome" });
  assert.equal(ok.success, true, ok.message); assert.equal(ok.status, "approved");
  req = await lastRequest(f.kid);
  assert.equal(req.status, "approved"); assert.equal(req.bill_ids.length, 4);
  // the old share is closed and says so; the new ones carry the whole debt
  const old = (await ctx.db.query("SELECT amount::float8 AS amount, status, plan_request_id FROM finance_bill_assignments WHERE assignment_id = $1", [a.assignment_id])).rows[0];
  assert.equal(old.status, "cancelled"); assert.equal(old.amount, 0); assert.equal(old.plan_request_id, req.request_id);
  const parts = (await ctx.db.query("SELECT b.bill_type, b.kind, b.due_date::text AS due, a.amount::float8 AS amount, a.status FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE a.student_id = $1 AND b.plan_request_id = $2 ORDER BY b.due_date", [f.kid, req.request_id])).rows;
  assert.equal(parts.length, 4); assert.ok(parts.every((p) => p.bill_type === "installment" && p.kind === "Tuition" && p.status === "pending"));
  assert.equal(Math.round(parts.reduce((t, p) => t + p.amount * 100, 0)), 100001, "to the cent");
  assert.deepEqual(parts.map((p) => p.due), [ctx.plusDays(7), ctx.plusDays(21), ctx.plusDays(35), ctx.plusDays(49)]);
  assert.equal((await ctx.db.query(owedSql, [f.kid])).rows[0].owed, 1000.01);
  // the family was told (bell), no second plan from the same bill
  const bell = await ctx.db.query("SELECT title FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = $2 AND type = 'installment_approved'", [ctx.ORG, f.mom]);
  assert.equal(bell.rows.length, 1);
  assert.match((await ask(f, { assignment_ids: [a.assignment_id], parts: 3, spacing: "month" })).message, /isn't yours|already in an installment plan|cancelled/);
  // approving twice does nothing
  assert.equal((await school(`${req.request_id}/approve`, { parts: 4, spacing: "month", first_due: ctx.plusDays(7) })).success, false);
  // the parent's page shows the parts, not the old bill; their invoice carries the kind
  const page2 = await (await ctx.call("/guardian/paygira", f.gc)).text();
  assert.ok(page2.includes("payment 1 of 4"));
  assert.ok(!page2.includes(">Ask to pay in installments<"), "a part of a plan can't be split again");
});

live("a plan fee is offered first: the family sees the fee and total, nothing changes until they accept", async () => {
  await ctx.psp({ installment_requests: "on", installment_max_parts: 12 });
  const f = await family("Fee");
  const b = await ctx.create(cookie, { amount: "800", target_student_ids: [f.kid] });
  const [a] = await ctx.rows(b.id);
  assert.equal((await ask(f, { assignment_ids: [a.assignment_id], parts: 4, spacing: "month" })).success, true);
  const req = await lastRequest(f.kid);
  const offered = await school(`${req.request_id}/approve`, { parts: 4, spacing: "month", first_due: ctx.plusDays(7), fee_kind: "percent", fee_value: "5", note: "Includes a small plan fee" });
  assert.equal(offered.success, true, offered.message); assert.equal(offered.status, "offered");
  assert.equal((await lastRequest(f.kid)).status, "offered");
  // nothing changed on the bills
  assert.equal((await ctx.rows(b.id))[0].status, "pending");
  assert.equal((await ctx.db.query("SELECT COUNT(*)::int AS n FROM finance_bills WHERE plan_request_id = $1", [req.request_id])).rows[0].n, 0);
  // the parent sees the fee and the total before accepting
  const page = await (await ctx.call("/guardian/paygira", f.gc)).text();
  assert.ok(page.includes("plan fee of $40.00"), "the fee is shown");
  assert.ok(page.includes("$840.00"), "and the total");
  assert.ok(page.includes("Accept the plan"));
  // the other parent of nobody can't answer it; a stranger's session can't either
  const stranger = await family("Stranger");
  assert.equal((await ctx.jpost(`/guardian/installments/${req.request_id}/accept`, stranger.gc, {})).status, 404);
  // accept
  const accepted = await ctx.jpost(`/guardian/installments/${req.request_id}/accept`, f.gc, {});
  const out = await accepted.json();
  assert.equal(out.success, true, out.message);
  const parts = (await ctx.db.query("SELECT a.amount::float8 AS amount, b.plan_fee::float8 AS fee FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE a.student_id = $1 AND b.plan_request_id = $2 ORDER BY b.due_date", [f.kid, req.request_id])).rows;
  assert.equal(Math.round(parts.reduce((t, p) => t + p.amount * 100, 0)), 84000);
  assert.equal(Math.round(parts.reduce((t, p) => t + p.fee * 100, 0)), 4000);
  assert.equal((await ctx.db.query(owedSql, [f.kid])).rows[0].owed, 840);
  // each part's invoice has the fee as its own line; a second accept does nothing
  const inv = await (await ctx.call(`/guardian/paygira/invoice/${(await ctx.db.query("SELECT a.assignment_id FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE a.student_id = $1 AND b.plan_request_id = $2 LIMIT 1", [f.kid, req.request_id])).rows[0].assignment_id}`, f.gc)).text();
  assert.ok(inv.includes("Payment plan fee") && inv.includes("$10.00"));
  assert.equal((await (await ctx.jpost(`/guardian/installments/${req.request_id}/accept`, f.gc, {})).json()).success, false);
});

live("decline needs a note the family sees; a family can decline an offer or take a request back", async () => {
  await ctx.psp({ installment_requests: "on" });
  const f = await family("Decl");
  const b = await ctx.create(cookie, { amount: "300", target_student_ids: [f.kid] });
  const [a] = await ctx.rows(b.id);
  await ask(f, { assignment_ids: [a.assignment_id], parts: 3, spacing: "month" });
  const req = await lastRequest(f.kid);
  assert.match((await school(`${req.request_id}/decline`, { note: "" })).message, /short note/);
  const done = await school(`${req.request_id}/decline`, { note: "Please pay the first half by Friday" });
  assert.equal(done.success, true, done.message);
  assert.equal((await lastRequest(f.kid)).status, "declined");
  const page = await (await ctx.call("/guardian/paygira", f.gc)).text();
  assert.ok(page.includes("Please pay the first half by Friday"));
  assert.equal((await ctx.rows(b.id))[0].status, "pending", "the bill is as it was");
  // asked again, taken back by the family
  await ask(f, { assignment_ids: [a.assignment_id], parts: 2, spacing: "week" });
  const again = await lastRequest(f.kid);
  assert.equal((await (await ctx.jpost(`/guardian/installments/${again.request_id}/withdraw`, f.gc, {})).json()).success, true);
  assert.equal((await lastRequest(f.kid)).status, "withdrawn");
  // an offer the family declines
  await ask(f, { assignment_ids: [a.assignment_id], parts: 2, spacing: "week" });
  const third = await lastRequest(f.kid);
  await school(`${third.request_id}/approve`, { parts: 2, spacing: "week", first_due: ctx.plusDays(3), fee_kind: "flat", fee_value: "5" });
  assert.equal((await (await ctx.jpost(`/guardian/installments/${third.request_id}/refuse`, f.gc, {})).json()).success, true);
  assert.equal((await ctx.rows(b.id))[0].status, "pending");
});

live("only a bill with nothing paid moves: part paid, repeating, installment, shared and agreement bills stay as they are", async () => {
  await ctx.psp({ installment_requests: "on", shared_bills: "on" });
  const f = await family("Rules");
  const dad = await ctx.parent("RulesDad", [f.kid]);
  const part = await ctx.create(cookie, { amount: "500", target_student_ids: [f.kid], title: `Part ${ctx.tag()}` });
  const [p] = await ctx.rows(part.id);
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = 100, status = 'partial' WHERE assignment_id = $1", [p.assignment_id]);
  await ctx.db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method) VALUES ($1, $2, $3, $4, 100, 'cash')", [ctx.ORG, p.assignment_id, part.id, f.kid]);
  assert.match((await ask(f, { assignment_ids: [p.assignment_id], parts: 3, spacing: "month" })).message, /already paid/);
  const rep = await ctx.create(cookie, { amount: "10", how: "repeats", recurrence: "weekly", due_date: ctx.plusDays(1), recurrence_end_date: ctx.plusDays(25), target_student_ids: [f.kid] });
  const [r] = await ctx.rows(rep.id);
  assert.match((await ask(f, { assignment_ids: [r.assignment_id], parts: 3, spacing: "month" })).message, /repeating/);
  // a bill split between the parents can't be moved by one of them; the school can
  const shared = await ctx.create(cookie, { amount: "400", target_student_ids: [f.kid], title: `Shared ${ctx.tag()}` });
  const [s] = await ctx.rows(shared.id);
  await ctx.db.query("INSERT INTO finance_payer_shares (organization_id, student_id, guardian_id, percent) VALUES ($1, $2, $3, 60), ($1, $2, $4, 40)", [ctx.ORG, f.kid, f.mom, dad]);
  assert.match((await ask(f, { assignment_ids: [s.assignment_id], parts: 2, spacing: "month" })).message, /shared between parents/);
  const started = await school("start", { assignment_ids: [s.assignment_id], parts: 2, spacing: "month", first_due: ctx.plusDays(5), fee_kind: "none" });
  assert.equal(started.success, true, started.message);
  // the parts keep the same split
  const partsOf = (await ctx.db.query("SELECT a.assignment_id, a.amount::float8 AS amount FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE a.student_id = $1 AND b.title LIKE $2", [f.kid, `${(await ctx.bill(shared.id)).title} · payment%`])).rows;
  assert.equal(partsOf.length, 2); assert.equal(Math.round(partsOf.reduce((t, x) => t + x.amount * 100, 0)), 40000);
  // a plan's own part can't be split again
  const [part1] = partsOf;
  assert.match((await ask(f, { assignment_ids: [part1.assignment_id], parts: 2, spacing: "month" })).message, /already one installment|isn't yours|shared between parents/);
  // a bill someone else's is not found
  const other = await family("Other");
  const ob = await ctx.create(cookie, { amount: "50", target_student_ids: [other.kid] });
  assert.match((await ask(f, { assignment_ids: [(await ctx.rows(ob.id))[0].assignment_id], parts: 2, spacing: "month" })).message, /isn't yours/);
});

live("the school starts a plan on a student's unpaid bill; whole balance of several bills; paid parts are never touched", async () => {
  await ctx.psp({ installment_requests: "on" });
  const f = await family("Staff");
  const b1 = await ctx.create(cookie, { amount: "200", target_student_ids: [f.kid], title: `One ${ctx.tag()}` });
  const b2 = await ctx.create(cookie, { amount: "301", target_student_ids: [f.kid], title: `Two ${ctx.tag()}` });
  const [a1] = await ctx.rows(b1.id), [a2] = await ctx.rows(b2.id);
  // a mix of one fine and one that has a payment: refused whole (the school picks bills that can move)
  await ctx.db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method) VALUES ($1, $2, $3, $4, 1, 'cash')", [ctx.ORG, a2.assignment_id, b2.id, f.kid]);
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = 1, status = 'partial' WHERE assignment_id = $1", [a2.assignment_id]);
  assert.equal((await school("start", { assignment_ids: [a1.assignment_id, a2.assignment_id], parts: 2, spacing: "month", first_due: ctx.plusDays(5) })).success, false);
  assert.equal((await ctx.rows(b1.id))[0].status, "pending", "nothing was changed");
  // the family asks for everything that can move: only the unpaid one is in it
  const asked = await ask(f, { all: true, parts: 2, spacing: "month" });
  assert.equal(asked.success, true, asked.message);
  const req = await lastRequest(f.kid);
  assert.deepEqual(req.assignment_ids, [a1.assignment_id]);
  const ok = await school(`${req.request_id}/approve`, { parts: 2, spacing: "week", first_due: ctx.plusDays(2), fee_kind: "none" });
  assert.equal(ok.success, true, ok.message);
  // the part paid on stays exactly as it was
  const kept = (await ctx.db.query("SELECT amount::float8 AS amount, amount_paid::float8 AS paid, status FROM finance_bill_assignments WHERE assignment_id = $1", [a2.assignment_id])).rows[0];
  assert.deepEqual(kept, { amount: 301, paid: 1, status: "partial" });
  // editing the old bill (even its amount) never brings the closed share back
  const old = await ctx.bill(b1.id);
  await ctx.jpost(`${ctx.bills}/${b1.id}/edit`, cookie, { title: old.title, amount: "250", due_date: ctx.plusDays(20), how: "once", bill_type: "one_time", applies_to: "students", target_student_ids: [f.kid], accepts_cash: true, status: "active" });
  const closed = (await ctx.db.query("SELECT amount::float8 AS amount, status FROM finance_bill_assignments WHERE assignment_id = $1", [a1.assignment_id])).rows[0];
  assert.deepEqual(closed, { amount: 0, status: "cancelled" });
  // two children and a flat fee shared by what each owes
  const g = await family("Twins"); const twin = await ctx.student("Twin2"); await ctx.db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [g.mom, twin]);
  const tb = await ctx.create(cookie, { amount: "300", target_student_ids: [g.kid, twin], title: `Twin ${ctx.tag()}` });
  const rows = await ctx.rows(tb.id);
  const both = await school("start", { assignment_ids: rows.map((x) => x.assignment_id), parts: 3, spacing: "month", first_due: ctx.plusDays(3), fee_kind: "flat", fee_value: "10" });
  assert.equal(both.success, true, both.message); assert.equal(both.status, "offered");
  const twinReq = await lastRequest(g.kid);
  assert.equal(Number(twinReq.fee_total), 10);
  const ack = await (await ctx.jpost(`/guardian/installments/${twinReq.request_id}/accept`, g.gc, {})).json();
  assert.equal(ack.success, true, ack.message);
  const tot = (await ctx.db.query("SELECT COALESCE(SUM(a.amount),0)::float8 AS t FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE b.plan_request_id = $1", [twinReq.request_id])).rows[0].t;
  assert.equal(tot, 610);
});

live("a refund on a plan's payment works like any other", async () => {
  await ctx.psp({ installment_requests: "on" });
  const f = await family("Refund");
  const b = await ctx.create(cookie, { amount: "120", target_student_ids: [f.kid] });
  const [a] = await ctx.rows(b.id);
  const start = await school("start", { assignment_ids: [a.assignment_id], parts: 2, spacing: "month", first_due: ctx.plusDays(2), fee_kind: "none" });
  assert.equal(start.success, true, start.message);
  const part = (await ctx.db.query("SELECT a.assignment_id, a.bill_id FROM finance_bill_assignments a JOIN finance_bills b ON b.bill_id = a.bill_id WHERE a.student_id = $1 AND b.plan_request_id IS NOT NULL ORDER BY b.due_date LIMIT 1", [f.kid])).rows[0];
  const rec = await ctx.db.query("INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method) VALUES ($1, $2, $3, $4, 60, 'cash') RETURNING payment_id", [ctx.ORG, part.assignment_id, part.bill_id, f.kid]);
  await ctx.db.query("UPDATE finance_bill_assignments SET amount_paid = 60, status = 'paid' WHERE assignment_id = $1", [part.assignment_id]);
  const refunds = require("../utils/paygira/refunds");
  const out = await refunds.refund(ctx.db, { organizationId: ctx.ORG, paymentId: rec.rows[0].payment_id, amount: 20, reason: "Overpaid a part", notify: false, by: { userId: null, name: "Test", role: "Manager" } }).catch((e) => ({ error: e.message }));
  assert.ok(!out.error, out.error);
  const row = (await ctx.db.query("SELECT amount::float8 AS amount, amount_paid::float8 AS paid, status FROM finance_bill_assignments WHERE assignment_id = $1", [part.assignment_id])).rows[0];
  assert.equal(row.paid, 40); assert.notEqual(row.status, "paid");
});
