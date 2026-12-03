// Sibling and staff discounts (utils/paygira/discounts.js). The maths is checked on its own; the rest
// runs on the local test database (:55432) at school 63 and removes everything it makes.
const test = require("node:test");
const assert = require("node:assert/strict");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;

const discounts = require("../utils/paygira/discounts");

// ---------- the maths (no database) ----------
const rule = (o) => ({ kind: "sibling", active: true, mode: "percent", value: 10, applies_to: "all", bill_types: [], student_ids: [], ...o });

test("a percentage and a fixed amount; never below zero", () => {
  assert.equal(discounts.discountOf(rule({ mode: "percent", value: 10 }), 1000), 100);
  assert.equal(discounts.discountOf(rule({ mode: "amount", value: 75.5 }), 1000), 75.5);
  assert.equal(discounts.discountOf(rule({ mode: "amount", value: 5000 }), 1000), 1000);
  assert.equal(discounts.discountOf(rule({ mode: "percent", value: 100 }), 333.33), 333.33);
  assert.equal(discounts.discountOf(rule({ mode: "percent", value: 12.5 }), 99.99), 12.5);
});

test("siblings: from the second child, oldest first, ties by id, no birthday last", () => {
  const kids = [{ id: 3, dob: "2020-01-01" }, { id: 1, dob: "2015-05-05" }, { id: 2, dob: "2018-02-02" }];
  const places = discounts.siblingPlaces(new Map([[1, kids], [2, kids], [3, kids]]));
  assert.deepEqual([places.get(1), places.get(2), places.get(3)], [1, 2, 3]);
  const tied = [{ id: 9, dob: "2019-01-01" }, { id: 7, dob: "2019-01-01" }, { id: 8, dob: null }];
  const p2 = discounts.siblingPlaces(new Map([[9, tied], [7, tied], [8, tied]]));
  assert.deepEqual([p2.get(7), p2.get(9), p2.get(8)], [1, 2, 3]);
});

test("pick: siblings, staff, custom; the largest single discount; bill kinds", () => {
  const facts = { places: new Map([[1, 1], [2, 2], [3, 3]]), staffKids: new Set([1, 3]) };
  const rules = [
    rule({ kind: "sibling", mode: "percent", value: 10 }),
    rule({ kind: "staff", mode: "amount", value: 150 }),
    rule({ kind: "custom", mode: "percent", value: 50, student_ids: [2] }),
  ];
  const got = discounts.pick({ rules, billType: "one_time", amount: 1000, studentIds: [1, 2, 3, 4], facts });
  assert.equal(got.get(1).discount, 150); assert.equal(got.get(1).label, "Staff discount"); assert.equal(got.get(1).amount, 850);
  assert.equal(got.get(2).discount, 500); assert.equal(got.get(2).label, "Discount");
  assert.equal(got.get(3).discount, 150); // staff 150 beats sibling 100, not added together
  assert.equal(got.has(4), false);
  // only chosen kinds of bill
  const some = [rule({ applies_to: "types", bill_types: ["recurring"] })];
  assert.equal(discounts.pick({ rules: some, billType: "one_time", amount: 100, studentIds: [2], facts }).size, 0);
  assert.equal(discounts.pick({ rules: some, billType: "recurring", amount: 100, studentIds: [2], facts }).get(2).amount, 90);
  // off rules and zero amounts do nothing
  assert.equal(discounts.pick({ rules: [rule({ active: false })], billType: "one_time", amount: 100, studentIds: [2], facts }).size, 0);
  assert.equal(discounts.pick({ rules, billType: "one_time", amount: 0, studentIds: [2], facts }).size, 0);
});

test("what a person types is checked", () => {
  const ok = { kind: "sibling", active: true, mode: "percent", value: "10", applies_to: "all" };
  assert.equal(discounts.cleanRule(ok).value, 10);
  for (const bad of ["", "abc", "-5", "0", "NaN", "Infinity", "1e9", "101", "10.555"]) assert.throws(() => discounts.cleanRule({ ...ok, value: bad }), /./, bad);
  assert.equal(discounts.cleanRule({ ...ok, mode: "amount", value: "250.5" }).value, 250.5);
  assert.throws(() => discounts.cleanRule({ ...ok, mode: "amount", value: "99999999999" }));
  assert.throws(() => discounts.cleanRule({ ...ok, applies_to: "types", bill_types: ["nonsense"] }), /Choose which bills/);
  assert.throws(() => discounts.cleanRule({ ...ok, kind: "custom", student_ids: [] }), /Tick at least one/);
  assert.throws(() => discounts.cleanRule({ ...ok, kind: "evil" }));
  assert.deepEqual(discounts.cleanRule({ kind: "custom", active: true, value: "5", student_ids: ["3", "x", "3", "0x9"] }).student_ids, [3]);
  assert.equal(discounts.cleanRule({ kind: "staff", active: false, value: "" }).value, 0); // an off rule may be empty
});

// ---------- the database ----------
let db, fin, features, agreementsMod;
const made = { students: [], guardians: [], bills: [], users: [], enrolled: [] };
let enrollmentId = null, termYear = null;
const tag = () => `ZD${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

test.before(async () => {
  if (skip) return;
  features = require("../utils/shards/features");
  features.isOn = () => true;
  db = require("../config/db");
  fin = require("../controllers/financeController")._internal;
  agreementsMod = require("../utils/paygira/agreements");
  await db.query(require("fs").readFileSync(require("path").join(__dirname, "../database/migrations/2027-01-30_discount_rules.sql"), "utf8"));
  const e = (await db.query("SELECT enrollment_id, school_year_id, term_id FROM enrollments WHERE organization_id = $1 AND term_id = (SELECT term_id FROM terms WHERE organization_id = $1 AND current LIMIT 1) LIMIT 1", [ORG])).rows[0];
  enrollmentId = e.enrollment_id; termYear = e;
  await db.query("DELETE FROM finance_discount_rules WHERE organization_id = $1", [ORG]);
});
test.after(async () => {
  if (skip) return;
  try {
    const bills = (await db.query("SELECT DISTINCT bill_id FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [made.students])).rows.map((r) => r.bill_id).concat(made.bills);
    await db.query("DELETE FROM finance_payments WHERE student_id = ANY($1::int[])", [made.students]);
    await db.query("DELETE FROM finance_bill_assignments WHERE student_id = ANY($1::int[])", [made.students]);
    await db.query("DELETE FROM finance_bills WHERE bill_id = ANY($1::int[])", [bills]);
    await db.query("DELETE FROM enrolled_students WHERE student_id = ANY($1::int[])", [made.students]);
    await db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_accounts WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]);
    await db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [made.students]);
    await db.query("DELETE FROM users WHERE user_id = ANY($1::int[])", [made.users]);
    await db.query("DELETE FROM finance_discount_rules WHERE organization_id = $1", [ORG]);
  } finally { await db.end().catch(() => {}); }
});

async function student(first, dob) {
  const id = (await db.query("INSERT INTO students (organization_id, first_name, last_name, date_of_birth) VALUES ($1, $2, 'Disc', $3) RETURNING student_id", [ORG, first, dob])).rows[0].student_id;
  made.students.push(id);
  await db.query("INSERT INTO enrolled_students (enrollment_id, student_id) VALUES ($1, $2)", [enrollmentId, id]);
  return id;
}
async function parent(studentIds, email = `${tag().toLowerCase()}@example.invalid`) {
  const id = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, 'Pat', 'Disc', $2) RETURNING guardian_id", [ORG, email])).rows[0].guardian_id;
  made.guardians.push(id);
  for (const s of studentIds) await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, s]);
  return { id, email };
}
async function makeBill(ids, amount, type = "one_time") {
  const due = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const billId = (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, school_year_id, term_id, status, target_student_ids)
     VALUES ($1, $2, $3, $4, 'students', $5, $6, $7, 'active', $8::int[]) RETURNING bill_id`,
    [ORG, `Fees ${tag()}`, amount, type, due, termYear.school_year_id, termYear.term_id, ids]
  )).rows[0].bill_id;
  made.bills.push(billId);
  await fin.syncBillAssignmentsForAudience(db, ORG, billId, { appliesTo: "students", schoolYearId: termYear.school_year_id, termId: termYear.term_id, targetStudentIds: ids, amount, dueDate: due, status: "active" });
  return billId;
}
const rows = async (billId) => (await db.query(
  "SELECT student_id, amount::float8 AS amount, original_amount::float8 AS original, discount_amount::float8 AS discount, discount_label AS label, status FROM finance_bill_assignments WHERE bill_id = $1", [billId])).rows
  .reduce((m, r) => { m[r.student_id] = r; return m; }, {});

test("a bill's amounts: siblings, the oldest pays full; paid ones are never touched", { skip }, async () => {
  const a = await student("Ann", "2014-03-01"), b = await student("Ben", "2016-03-01"), c = await student("Cy", "2019-03-01"), solo = await student("Solo", "2015-01-01");
  await parent([a, b, c]); await parent([solo]);
  await discounts.saveRule(db, ORG, { kind: "sibling", active: true, mode: "percent", value: "10" });
  const bill1 = await makeBill([c, a, b, solo], 1000);
  const r = await rows(bill1);
  assert.equal(r[a].amount, 1000); assert.equal(r[a].original, null);
  assert.equal(r[b].amount, 900); assert.equal(r[b].original, 1000); assert.equal(r[b].discount, 100); assert.equal(r[b].label, "Sibling discount");
  assert.equal(r[c].amount, 900); assert.equal(r[solo].amount, 1000);

  // Existing assignments never change when rules change and the bill is synced again.
  await discounts.saveRule(db, ORG, { kind: "sibling", active: true, mode: "amount", value: "400" });
  await fin.syncBillAssignmentsForAudience(db, ORG, bill1, { appliesTo: "students", schoolYearId: termYear.school_year_id, termId: termYear.term_id, targetStudentIds: [a, b, c, solo], amount: 1000, status: "active" });
  assert.equal((await rows(bill1))[b].amount, 900);
  // A new bill uses the new rule; a fixed amount can't go below zero.
  await discounts.saveRule(db, ORG, { kind: "sibling", active: true, mode: "amount", value: "5000" });
  const bill2 = await makeBill([a, b], 300);
  const r2 = await rows(bill2);
  assert.equal(r2[b].amount, 0); assert.equal(r2[b].status, "paid"); assert.equal(r2[b].discount, 300);
});

test("staff children: parent's email matches an active staff user of this school only", { skip }, async () => {
  const kid = await student("Staffkid", "2017-01-01"), other = await student("Otherkid", "2017-02-02"), held = await student("Heldkid", "2017-03-03");
  const mail = `${tag().toLowerCase()}@example.invalid`, mail2 = `${tag().toLowerCase()}@example.invalid`, mail3 = `${tag().toLowerCase()}@example.invalid`;
  const mk = async (email, extra = "") => { const id = (await db.query(`INSERT INTO users (organization_id, first_name, last_name, email, account_type${extra ? ", on_hold" : ""}) VALUES ($1, 'S', 'Taff', $2, 'Teacher'${extra ? ", TRUE" : ""}) RETURNING user_id`, [ORG, email])).rows[0].user_id; made.users.push(id); };
  await mk(mail); await mk(mail3, "hold");
  await parent([kid], mail.toUpperCase()); await parent([other], mail2); await parent([held], mail3);
  await discounts.saveRule(db, ORG, { kind: "sibling", active: false, mode: "percent", value: "" });
  await discounts.saveRule(db, ORG, { kind: "staff", active: true, mode: "percent", value: "25" });
  const r = await rows(await makeBill([kid, other, held], 400));
  assert.equal(r[kid].amount, 300); assert.equal(r[kid].label, "Staff discount");
  assert.equal(r[other].amount, 400); assert.equal(r[held].amount, 400); // not staff / on hold
});

test("custom students, and only chosen kinds of bill", { skip }, async () => {
  const x = await student("Xena", "2016-01-01"), y = await student("Yan", "2016-01-02");
  await discounts.saveRule(db, ORG, { kind: "staff", active: false, value: "" });
  await discounts.saveRule(db, ORG, { kind: "custom", active: true, mode: "percent", value: "20", applies_to: "types", bill_types: ["recurring"], student_ids: [x, y, 999999999] });
  const saved = (await discounts.listRules(db, ORG)).find((q) => q.kind === "custom");
  assert.deepEqual(saved.student_ids.sort(), [x, y].sort()); // another school's / unknown ids are dropped
  const once = await rows(await makeBill([x, y], 200, "one_time"));
  assert.equal(once[x].amount, 200);
  const rec = await rows(await makeBill([x, y], 200, "recurring"));
  assert.equal(rec[x].amount, 160); assert.equal(rec[y].discount, 40);
});

test("agreement bills get no second discount", { skip }, async () => {
  const a = await student("Ag", "2014-01-01"), b = await student("Bg", "2016-01-01");
  await parent([a, b]);
  await discounts.saveRule(db, ORG, { kind: "sibling", active: true, mode: "percent", value: "50" });
  const ag = (await db.query("INSERT INTO finance_agreements (organization_id, title, status, first_due) VALUES ($1, 'T', 'sent', CURRENT_DATE) RETURNING agreement_id", [ORG])).rows[0];
  try {
    const due = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
    const billId = (await db.query("INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, school_year_id, term_id, status) VALUES ($1, $2, 100, 'one_time', 'students', $3, $4, $5, 'active') RETURNING bill_id", [ORG, `Ag ${tag()}`, due, termYear.school_year_id, termYear.term_id])).rows[0].bill_id;
    made.bills.push(billId);
    await db.query("INSERT INTO finance_agreement_bills (agreement_id, organization_id, plan_key, part, bill_id) VALUES ($1, $2, 'full', 1, $3)", [ag.agreement_id, ORG, billId]);
    await fin.syncBillAssignmentsForAudience(db, ORG, billId, { appliesTo: "students", schoolYearId: termYear.school_year_id, termId: termYear.term_id, targetStudentIds: [a, b], amount: 100, status: "active" });
    const r = await rows(billId);
    assert.equal(r[b].amount, 100); assert.equal(r[b].original, null);
  } finally { await db.query("DELETE FROM finance_agreements WHERE agreement_id = $1", [ag.agreement_id]); }
});

test("feature off: nothing changes", { skip }, async () => {
  const a = await student("Off1", "2014-01-01"), b = await student("Off2", "2016-01-01");
  await parent([a, b]);
  await discounts.saveRule(db, ORG, { kind: "sibling", active: true, mode: "percent", value: "50" });
  const was = features.isOn;
  features.isOn = (key) => (key === "finance_discounts" ? false : true);
  try {
    const r = await rows(await makeBill([a, b], 100));
    assert.equal(r[b].amount, 100); assert.equal(r[b].original, null);
    assert.equal((await discounts.plan(db, ORG, [a, b], 100, "one_time")).size, 0);
  } finally { features.isOn = was; }
});
