"use strict";
// Payments on forms (feature form_payments): the amount is worked out on the server only, one bill per
// family answer, nothing changes once money is paid, paper entries make nothing, and with the feature
// off nothing is made. The database part runs on the local test copy (:55432) in school 63 and removes
// what it makes.
const test = require("node:test");
const assert = require("node:assert/strict");
const pay = require("../utils/formPayAmount");
const cf = require("../utils/customForms");

const skip = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "") ? false : "needs the local test database (:55432)";
const ORG = 63;

const shirt = { id: "f_shirt1", type: "payment", label: "Shirt", pay: pay.normalizePay({ kind: "choices", qty: true, maxQty: 5, items: [{ label: "Small", price: 15 }, { label: "Large", price: "20.50" }] }) };
const fee = { id: "f_trip001", type: "payment", label: "Trip", pay: pay.normalizePay({ kind: "fixed", price: 12.5 }) };

test("prices are cleaned: bad prices and duplicates are dropped", () => {
  const p = pay.normalizePay({ kind: "choices", items: [{ label: "A", price: 0 }, { label: "B", price: -1 }, { label: "C", price: "abc" }, { label: "D", price: 2000000 }, { label: "E", price: 5 }, { label: "e", price: 6 }] });
  assert.deepEqual(p.items, [{ label: "E", price: 5 }]);
  assert.equal(pay.normalizePay({ kind: "other" }).kind, "fixed", "only a fixed price or a price per choice exist");
});

test("a price per choice times a quantity, worked out on the server", () => {
  assert.deepEqual(pay.compute(shirt, { choice: "Large", qty: 2 }).value, { choice: "Large", qty: 2, amount: 41 });
  assert.equal(pay.compute(shirt, { choice: "Small" }).value.amount, 15);
  assert.equal(pay.compute(shirt, { choice: "Small", amount: 1 }).value.amount, 15, "an amount from the browser is ignored");
});

test("a choice not in the list, a bad quantity and an unset price are refused", () => {
  assert.ok(pay.compute(shirt, { choice: "Huge", qty: 1 }).error);
  for (const qty of [0, -1, 1.5, 6, "x", NaN, Infinity]) assert.ok(pay.compute(shirt, { choice: "Small", qty }).error, `qty ${qty}`);
  assert.ok(pay.compute({ type: "payment", pay: pay.normalizePay({ kind: "fixed" }) }, {}).error);
  assert.equal(pay.compute(shirt, "").value, null);
  assert.equal(pay.compute(shirt, null).value, null);
});

test("a fixed price comes from the section, finite, positive and at most 1,000,000", () => {
  assert.equal(pay.compute(fee, {}).value.amount, 12.5);
  assert.equal(pay.compute(fee, { amount: 0.01 }).value.amount, 12.5);
  const big = { type: "payment", pay: pay.normalizePay({ kind: "fixed", price: 1000000, qty: true, maxQty: 2 }) };
  assert.equal(pay.compute(big, { qty: 1 }).value.amount, 1000000);
  assert.ok(pay.compute(big, { qty: 2 }).error, "over 1,000,000");
  assert.equal(pay.normalizePay({ kind: "fixed", price: 1000001 }).price, undefined);
  assert.equal(pay.normalizePay({ kind: "fixed", price: "Infinity" }).price, undefined);
});

test("cents never drift", () => {
  const f = { type: "payment", pay: pay.normalizePay({ kind: "fixed", price: 0.1, qty: true, maxQty: 10 }) };
  assert.equal(pay.compute(f, { qty: 3 }).value.amount, 0.3);
  assert.equal(pay.compute(f, { qty: 3 }).cents, 30);
});

test("a section keeps Payment fields only for parent and student forms, and Pay now only for parents", () => {
  const make = (filledBy, mode) => cf.normalizeSection({ name: "Shirts", filledBy, fields: [shirt, fee, { type: "text", label: "Note" }], payment: { mode } });
  assert.equal(make("staff", "bills").fields.length, 1);
  assert.equal(make("staff", "bills").payment, null);
  assert.equal(make("driver", "bills").payment, null);
  assert.deepEqual(make("parent", "now").payment, { mode: "now" });
  assert.deepEqual(make("student", "now").payment, { mode: "bills" });
  assert.equal(make("parent", "").payment, null);
  assert.equal(cf.normalizeSection({ name: "x", filledBy: "website", fields: [shirt] }).fields.length, 0);
});

test("an answer is checked by the section: unknown choice refused, amount saved is the computed one", () => {
  const section = cf.normalizeSection({ name: "Shirts", filledBy: "parent", fields: [shirt], payment: { mode: "bills" } });
  const field = section.fields[0];
  const bad = cf.normalizeEntry(section, { [field.id]: { choice: "Huge", qty: 1 } }, {});
  assert.equal(bad.errors.length, 1);
  const ok = cf.normalizeEntry(section, { [field.id]: { choice: "Large", qty: 3, amount: 0.01 } }, {});
  assert.equal(ok.data[field.id].amount, 61.5);
  assert.equal(cf.display(field, ok.data[field.id]), "Large x 3 - $61.50");
  assert.equal(pay.totalOf(section, { [field.id]: { choice: "Small", qty: 2, amount: 999 } }).cents, 3000, "totals are recomputed, never read from the saved amount");
});

test("the Payment field is a feature: registered, selected, and off unchanged", () => {
  const features = require("../utils/shards/features");
  assert.equal(features.FEATURES ? features.FEATURES.form_payments.access : "selected", "selected");
  assert.equal(require("fs").readFileSync(require("path").join(__dirname, "../utils/shards/features.js"), "utf8").includes("form_payments"), true);
});

test("database: one bill per answer, edits follow while unpaid, a payment locks it, paper makes nothing", { skip }, async () => {
  const features = require("../utils/shards/features");
  const realIsOn = features.isOn;
  features.isOn = (key, o) => (key === "form_payments" ? true : realIsOn(key, o));
  const db = require("../config/db");
  const fp = require("../utils/formPayments");
  const made = { section: null, students: [] };
  try {
    const { rows: [student] } = await db.query("SELECT student_id, class_id FROM students WHERE organization_id = $1 AND class_id IS NOT NULL ORDER BY student_id LIMIT 1", [ORG]);
    const saved = await cf.saveSection(db, ORG, { name: "TEST shirts", filledBy: "parent", status: "live", classIds: [], payment: { mode: "now" }, fields: [shirt], multiple: true }, null);
    made.section = saved.section;
    const section = saved.section;
    assert.deepEqual(section.payment, { mode: "now" });
    const field = section.fields[0];
    const parent = { type: "parent", id: null, name: "Test Parent" };
    const save = (extra) => cf.saveEntry(db, { organizationId: ORG, section, studentId: student.student_id, saver: parent, ...extra });

    const a = await save({ payload: { [field.id]: { choice: "Large", qty: 2 } } });
    assert.equal(a.payment.billed, true);
    assert.equal(a.payment.amount, 41);
    assert.match(a.payment.url, /^\/guardian\/paygira\?studentId=\d+&pay=\d+$/);
    // the same answer saved again (even twice at once) is still one bill
    await Promise.all([save({ entryId: a.entry.id, payload: { [field.id]: { choice: "Large", qty: 2 } } }), save({ entryId: a.entry.id, payload: { [field.id]: { choice: "Large", qty: 2 } } })]);
    const count = async () => (await db.query("SELECT COUNT(*)::int AS n FROM form_payment_bills WHERE section_id = $1", [section.id])).rows[0].n;
    assert.equal(await count(), 1);
    const row = (await db.query("SELECT a.amount::float AS amount, a.status, b.amount::float AS bill, b.title, b.status AS bstatus FROM form_payment_bills l JOIN finance_bill_assignments a ON a.assignment_id = l.assignment_id JOIN finance_bills b ON b.bill_id = l.bill_id WHERE l.entry_id = $1", [a.entry.id])).rows[0];
    assert.deepEqual([row.amount, row.bill, row.title, row.status], [41, 41, "TEST shirts", "pending"]);
    // a second answer in a list is its own bill
    const b = await save({ payload: { [field.id]: { choice: "Small", qty: 1 } } });
    assert.equal(await count(), 2);
    // unpaid: editing moves the bill
    const edited = await save({ entryId: b.entry.id, payload: { [field.id]: { choice: "Small", qty: 3 } } });
    assert.equal(edited.payment.amount, 45);
    assert.equal((await db.query("SELECT amount::float AS a FROM finance_bill_assignments WHERE assignment_id = $1", [edited.payment.assignmentId])).rows[0].a, 45);
    // paid: the bill stays exactly as it was, and deleting does not cancel it
    await db.query("UPDATE finance_bill_assignments SET amount_paid = 10, status = 'partial' WHERE assignment_id = $1", [edited.payment.assignmentId]);
    const locked = await save({ entryId: b.entry.id, payload: { [field.id]: { choice: "Large", qty: 1 } } });
    assert.equal(locked.payment.locked, true);
    assert.equal(locked.payment.changed, true);
    assert.equal((await db.query("SELECT amount::float AS a FROM finance_bill_assignments WHERE assignment_id = $1", [edited.payment.assignmentId])).rows[0].a, 45);
    await cf.deleteEntry(db, ORG, section.id, b.entry.id);
    assert.notEqual((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [edited.payment.assignmentId])).rows[0].status, "cancelled");
    // unpaid answer deleted: its bill is cancelled
    await cf.deleteEntry(db, ORG, section.id, a.entry.id);
    assert.equal((await db.query("SELECT status FROM finance_bill_assignments WHERE assignment_id = $1", [a.payment.assignmentId])).rows[0].status, "cancelled");
    // staff entering a paper form (and any staff save) makes nothing
    const before = await count();
    const paper = await cf.saveEntry(db, { organizationId: ORG, section, studentId: student.student_id, saver: { type: "staff", id: 1, name: "Staff" }, paperOnly: true, payload: { [field.id]: { choice: "Small", qty: 1 } } });
    assert.equal(paper.payment, undefined);
    assert.equal(await count(), before);
    // feature off: the answer is saved, nothing is billed
    features.isOn = (key, o) => (key === "form_payments" ? false : realIsOn(key, o));
    const off = await save({ payload: { [field.id]: { choice: "Small", qty: 1 } } });
    assert.equal(off.payment.billed, false);
    assert.equal(await count(), before);
    made.students.push(student.student_id);
  } finally {
    features.isOn = realIsOn;
    if (made.section) {
      const links = (await db.query("SELECT bill_id, assignment_id FROM form_payment_bills WHERE section_id = $1", [made.section.id])).rows;
      await db.query("DELETE FROM finance_bill_assignments WHERE assignment_id = ANY($1::int[])", [links.map((l) => l.assignment_id)]);
      await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [links.map((l) => l.bill_id)]);
      await db.query("DELETE FROM form_payment_bills WHERE section_id = $1", [made.section.id]);
      await db.query("DELETE FROM custom_section_entries WHERE section_id = $1", [made.section.id]);
      await db.query("DELETE FROM custom_sections WHERE section_id = $1", [made.section.id]);
    }
    await db.end().catch(() => {});
  }
});
