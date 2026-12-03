"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const cf = require("../utils/customForms");
const pf = require("../utils/publicForms");

const make = (extra = {}) => cf.normalizeSection({
  name: "Contact us", filledBy: "website", status: "live", multiple: true, repeat: "term", once: true, reportCard: true, tile: true, protected: true,
  classIds: [1, 2], showParents: true, required: true, dueDate: "2027-01-01", tell: { teacher: true }, via: { email: true },
  fields: [
    { id: "f_name1", type: "text", label: "Name", required: true },
    { id: "f_mail1", type: "email", label: "Email" },
    { id: "f_note1", type: "textarea", label: "Message" },
    { id: "f_file1", type: "file", label: "Upload" },
    { id: "f_sign1", type: "signature", label: "Sign" },
    { id: "f_seat1", type: "seat", label: "Seat" },
    { id: "f_pick1", type: "checklist", label: "Pick", options: ["A", "B"] },
    { id: "f_num01", type: "number", label: "Count" },
  ], ...extra,
});

test("a website section keeps only what fits it", () => {
  const s = make();
  assert.equal(s.filledBy, "website");
  assert.deepEqual(s.fields.map((f) => f.type), ["text", "email", "textarea", "checklist", "number"]);
  assert.equal(s.multiple, false); assert.equal(s.repeat, ""); assert.equal(s.once, false); assert.equal(s.reportCard, false);
  assert.equal(s.tile, false); assert.equal(s.protected, false); assert.deepEqual(s.classIds, []);
  assert.equal(s.showParents, false); assert.equal(s.required, false); assert.equal(s.dueDate, null);
  assert.deepEqual(s.tell, { teacher: false, builders: true });
  assert.deepEqual(s.via, { email: false, sms: false, whatsapp: false });
  assert.deepEqual(s.site, { button: true, text: "" });
  assert.deepEqual(make({ site: { button: false, text: "Ask us" } }).site, { button: false, text: "Ask us" });
});

test("a website form is never a classroom form", () => {
  const s = { ...make(), id: 5 };
  assert.equal(cf.sectionsForStaff([s], { all: true, builder: true }).length, 0);
  assert.equal(cf.sectionsForStaff([s], { driver: true, students: new Set() }).length, 0);
});

test("only the form's own fields are read, each cut to length", () => {
  const s = make();
  const payload = pf.pickPayload(s, { f_name1: " Ann ", f_note1: "x".repeat(9000), f_mail1: "a".repeat(900), evil: "1", f_file1: "x", f_pick1: ["A", { a: 1 }, "B"], f_num01: { a: 1 }, __proto__x: 1 });
  assert.deepEqual(Object.keys(payload).sort(), ["f_mail1", "f_name1", "f_note1", "f_pick1"]);
  assert.equal(payload.f_name1, "Ann");
  assert.equal(payload.f_note1.length, 5000);
  assert.equal(payload.f_mail1.length, 500);
  assert.deepEqual(payload.f_pick1, ["A", "B"]);
});

test("required, email and number answers are checked on the server", () => {
  const s = make();
  assert.match(pf.check(s, { f_mail1: "a@b.co" }).errors[0], /required/i);
  assert.match(pf.check(s, { f_name1: "Ann", f_mail1: "nope" }).errors[0], /email/i);
  assert.match(pf.check(s, { f_name1: "Ann", f_num01: "abc" }).errors[0], /number/i);
  assert.match(pf.check(s, {}).errors[0], /./);
  const ok = pf.check(s, { f_name1: "Ann", f_mail1: "a@b.co", f_num01: "1,200", extra: "ignored" });
  assert.deepEqual(ok.data, { f_name1: "Ann", f_mail1: "a@b.co", f_num01: 1200 });
});

test("a script typed into an answer stays plain text", () => {
  const s = make();
  const ok = pf.check(s, { f_name1: "<script>alert(1)</script>" });
  assert.equal(ok.data.f_name1, "<script>alert(1)</script>"); // stored as text; pages draw it with <%= %> / textContent
});

test("CSV cells are formula-safe and the address is never kept raw", () => {
  assert.equal(pf.csvCell("=1+1"), "\"'=1+1\"");
  assert.equal(pf.csvCell('a"b'), '"a""b"');
  const h = pf.ipHash("203.0.113.9");
  assert.match(h, /^[a-f0-9]{64}$/);
  assert.notEqual(h, pf.ipHash("203.0.113.10"));
  assert.ok(!h.includes("203"));
});

test("a daily cap and a hidden field are in force", () => {
  assert.equal(pf.DAILY_CAP, 200);
  const hc = require("../utils/humanCheck");
  assert.ok(hc.FORMS.includes("public-form"));
  hc._reset();
  assert.equal(hc.verify({ body: { company_website: "x" }, ip: "1.1.1.1" }, "public-form").ok, false);
  assert.equal(hc.verify({ body: {}, ip: "1.1.1.1" }, "public-form").ok, false);
});
