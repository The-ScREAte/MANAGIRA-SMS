const test = require("node:test");
const assert = require("node:assert/strict");

const tpl = require("../utils/reportTemplate");

const bd = { bd: "tblr" };
const doc = (cells) => ({ doc_type: "spreadsheet", content: JSON.stringify({ cells, styles: { A1: bd, B1: bd }, colCount: 3, rowCount: 6, merges: [], colWidths: [160, 120, 80] }) });
const student = { student_id: 7, class_name: "KG 1", manualAttendancePresentDays: 41, attendance: { presentDays: 50, totalDays: 60 }, paygiraAutoRows: [{ label: "Total billed", value: "$900.00" }, { label: "Balance owed", value: "$100.00" }] };
const make = (sections, extra = {}) => { const used = new Set(); return {
  locals: { orgName: "Oak", displaySettings: { sections } },
  date: (v) => v || "", classSize: 3,
  attendanceField: (st) => (sections.turnOffAutoAttendance === true && !used.has(st.student_id) && used.add(st.student_id) ? `<input class="attendance-manual-input" id="manualAttendance-${st.student_id}" value="${st.manualAttendancePresentDays}">` : null),
  billingBlock: () => '<div class="paygira-print-block">BILLING</div>',
  ...extra,
}; };

test("attendance by hand: the layout's Days present is the number box, once per card", () => {
  const html = tpl.renderTemplate(doc({ A1: "Present", B1: "{{attendance.present}}", A2: "Again", B2: "{{attendance.present}}" }), make({ turnOffAutoAttendance: true, manualAttendanceOutOf: 60 }), student);
  assert.equal((html.match(/id="manualAttendance-7"/g) || []).length, 1);
});

test("attendance counted from the register: plain numbers, no box", () => {
  const html = tpl.renderTemplate(doc({ A1: "Present", B1: "{{attendance.present}}/{{attendance.total}}" }), make({}), student);
  assert.ok(!html.includes("manualAttendance-7"));
  assert.ok(html.includes("50/60"));
});

test("attendance by hand: percent and absent still follow the typed number", () => {
  const html = tpl.renderTemplate(doc({ A1: "{{attendance.percent}}", B1: "{{attendance.absent}}" }), make({ turnOffAutoAttendance: true, manualAttendanceOutOf: 60 }), student);
  assert.ok(html.includes("68%") && html.includes(">19<"));
});

test("{{fees.summary}} draws the billing block", () => {
  const html = tpl.renderTemplate(doc({ A1: "{{fees.summary}}" }), make({ paygiraBills: { enabled: true } }), student);
  assert.ok(html.includes("paygira-print-block"));
});

test("placesFees: a layout with any fee field places its own, otherwise the summary goes under the card", () => {
  assert.equal(tpl.placesFees(doc({ A1: "{{fees.outstanding}}" }).content), true);
  assert.equal(tpl.placesFees(doc({ A1: "{{fee.name}}" }).content), true);
  assert.equal(tpl.placesFees(doc({ A1: "{{fees.summary}}" }).content), true);
  assert.equal(tpl.placesFees(doc({ A1: "{{student.name}}" }).content), false);
});

test("billingBlockHtml draws the standard Billing block for auto bills, and nothing when billing is off", () => {
  const on = tpl.billingBlockHtml({ displaySettings: { sections: { paygiraBills: { enabled: true, mode: "auto" } } } }, student);
  assert.ok(on.includes("Total billed") && on.includes("$100.00") && on.includes("paygira-print-block"));
  const off = tpl.billingBlockHtml({ displaySettings: { sections: { paygiraBills: { enabled: false } } } }, student);
  assert.equal(off.trim(), "");
});

test("{{signature.block}} prints the picture, name and title together, and nothing when none is saved", () => {
  const withSig = { locals: { signatureImageUrl: "/s.png", signatureName: "Mrs. <Osei>", signatureTitle: "Head teacher", displaySettings: { sections: {} } }, date: (v) => v || "", classSize: 1 };
  const html = tpl.renderTemplate(doc({ A1: "{{signature.block}}" }), withSig, student);
  assert.ok(html.includes("/s.png") && html.includes("Mrs. &lt;Osei&gt;") && html.includes("Head teacher"));
  const none = tpl.renderTemplate(doc({ A1: "{{signature.block}}" }), { locals: { displaySettings: { sections: {} } }, date: (v) => v || "", classSize: 1 }, student);
  assert.ok(!none.includes("<img"));
});

test("placesOf says what a layout places: signature, attendance and fees", () => {
  const p = tpl.placesOf(doc({ A1: "{{signature.block}}", B1: "{{attendance.present}}" }).content);
  assert.deepEqual(p, { signature: true, attendance: true, fees: false });
  assert.deepEqual(tpl.placesOf(doc({ A1: "{{student.name}}" }).content), { signature: false, attendance: false, fees: false });
});
