const test = require("node:test");
const assert = require("node:assert/strict");

const tpl = require("../utils/reportTemplate");
const fields = require("../utils/reportFields");

const ctx = () => ({
  locals: { orgName: "Oak", displaySettings: { sections: { paygiraBills: { enabled: true, mode: "manual" } } } },
  date: (v) => v || "", classSize: 3,
});
const bd = { bd: "tblr" };
const sheet = {
  cells: {
    A1: "Class: {{student.class}}",
    A3: "PLEASE TICK", B3: "YES",
    A4: "{{choice[PERSONAL DEVELOPMENT].title}}", B4: "{{choice[PERSONAL DEVELOPMENT].mark:Yes}}",
    A6: "SCHOOL BILLS",
    A7: "{{fee.name}}", B7: "{{fee.amount}}",
    A8: "TOTAL", B8: "{{fees.total}}",
    A9: "CANTEEN", B9: "{{school.currency}} {{fee[Canteen].amount}}",
  },
  styles: { A3: bd, B3: bd, A4: bd, B4: bd, A6: bd, B6: bd, A7: bd, B7: bd, A8: bd, B8: bd },
  colCount: 3, rowCount: 10, merges: [], colWidths: [200, 100, 50],
};
const doc = { doc_type: "spreadsheet", content: JSON.stringify(sheet) };
const render = (student) => tpl.renderTemplate(doc, ctx(), student);
const card = {
  student_id: 1, class_name: "KG 1", schoolCurrency: "GHS",
  choiceResults: [{ subject: "PERSONAL DEVELOPMENT", title: "I can count", choice: "Yes" }],
  paygiraManualResolvedFields: [{ label: "TUITION FEE", value: "450" }, { label: "Canteen", value: "10" }, { label: "FIRST AID", value: "5" }],
};

test("a block with rows prints its heading", () => {
  const html = render(card);
  assert.match(html, /PLEASE TICK/);
  assert.match(html, /I can count/);
  assert.match(html, /SCHOOL BILLS/);
});

test("a block with no rows leaves out the heading rows above it, and only those", () => {
  const html = render({ student_id: 2, class_name: "KG 1", paygiraManualResolvedFields: [] });
  assert.doesNotMatch(html, /PLEASE TICK/);
  assert.doesNotMatch(html, /YES/);
  assert.doesNotMatch(html, /SCHOOL BILLS/);
  assert.match(html, /Class: KG 1/);
  assert.match(html, /TOTAL/); // a row with its own field stays
  assert.match(html, /CANTEEN/);
});

test("a fee placed by name shows there and leaves the fee rows and the total", () => {
  const html = render(card);
  assert.match(html, /TUITION FEE/);
  assert.doesNotMatch(html, />Canteen</); // not in the fee rows
  assert.match(html, />455\.00</); // 450 + 5, no canteen
  assert.match(html, /GHS 10\.00/);
});

test("school currency and the teacher's phone", () => {
  assert.equal(tpl.__resolve("school.currency", ctx(), card, null, 1), "GHS");
  assert.equal(tpl.__resolve("school.currency", ctx(), {}, null, 1), "");
  const t = { classTeachers: { main: "Ms A", assistants: [], mainPhone: "0244" } };
  assert.equal(tpl.__resolve("teacher.main_phone", ctx(), t, null, 1), "0244");
  assert.equal(tpl.__resolve("teacher.main_phone", ctx(), {}, null, 1), "");
  assert.ok(fields.needs("{{teacher.main_phone}}").phone);
  assert.ok(fields.needs("{{school.currency}}").currency);
});

test("a sheet can set its text size and row padding to fit one page", () => {
  const withSettings = (settings) => tpl.renderTemplate({ doc_type: "spreadsheet", content: JSON.stringify(Object.assign({}, sheet, { settings })) }, ctx(), card);
  const small = withSettings({ fontSize: 11, padding: 2 });
  assert.match(small, /<table class="rt-sheet" style="font-size:11px">/);
  assert.match(small, /padding-top:2px;padding-bottom:2px;/);
  const plain = withSettings({});
  assert.doesNotMatch(plain, /font-size:11px">/);
  assert.doesNotMatch(plain, /padding-top/);
  assert.match(withSettings({ padding: 0 }), /padding-top:0px/);
  assert.doesNotMatch(withSettings({ fontSize: 99, padding: 50 }), /font-size:99px|padding-top:50px/);
});
