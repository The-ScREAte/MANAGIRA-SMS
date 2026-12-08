// Sending report cards: cards are made in small batches (one slow page no longer fails a whole class),
// a failing batch is tried once more, failures read plainly, the Send report dialog never locks a way of
// sending because of how many contacts are drawn, a Ghana number shows in the form the dialog accepts,
// and teachers print beside each other under the Overall row.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

process.env.DB_SSL = process.env.DB_SSL || "false";
process.env.REPORT_PDF_BATCH = "3";

const pdfPath = require.resolve("../utils/pdfService");
const realPdf = require(pdfPath);
const batches = [];
let flaky = true;
require.cache[pdfPath].exports = {
  ...realPdf,
  sessionCookieFromHeader: () => "cookie",
  storePdf: async (key) => `https://storage.example/${key}`,
  renderReportCardsPerStudent: async ({ studentIds }, { onReport, onError }) => {
    batches.push([...studentIds]);
    // The first page of the second batch times out once; the retry works.
    if (flaky && studentIds.includes(4)) { flaky = false; throw new Error("Navigation timeout of 60000 ms exceeded"); }
    for (const id of studentIds) {
      if (id === 9) { await onError(id, new Error("Navigation timeout of 60000 ms exceeded")); continue; }
      await onReport(id, Buffer.from("%PDF-1.4 test"));
    }
  },
};
delete require.cache[require.resolve("../utils/reportPdf")];
const { ensureReportPdfLinks } = require("../utils/reportPdf");

const db = { async query(sql) { return /FROM report_template_classes/.test(sql) ? { rows: [] } : { rows: [{ ok: true }] }; } };
const req = { session: { organizationId: 63 }, headers: { cookie: "connect.sid=s%3Aabc" }, protocol: "http", get: () => "127.0.0.1:1" };
const originalError = console.error;

test("a class is made in small batches, a failed batch is retried once, and a stubborn student reads plainly", async () => {
  console.error = () => {};
  try {
    const students = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => ({ studentId: id, studentName: `S${id}` }));
    const { urls, failed } = await ensureReportPdfLinks(db, req, { classId: 9, termId: 5, students });
    assert.ok(batches.every((b) => b.length <= 3), "no page draws more than a few cards");
    assert.deepEqual([...urls.keys()].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8], "the timed-out batch worked on its retry");
    assert.equal(failed.size, 1);
    assert.equal(failed.get(9), "The report card took too long to prepare.", "plain words, never a raw timeout message");
    assert.ok(batches.filter((b) => b.includes(4)).length === 2, "that batch was tried twice");
  } finally { console.error = originalError; }
});

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("the Send report dialog never locks a way of sending for lack of contacts, and waits for contacts to load", () => {
  const view = read("views/print/printStudentReport.ejs");
  assert.match(view, /function srListIsDrawn/, "an edited list counts only once it is drawn");
  assert.match(view, /box\.disabled = unavailable;/, "only a way of sending that isn't set up is switched off");
  assert.ok(!/box\.disabled = !!reason;/.test(view), "the old rule that greyed a box out for ever is gone");
  assert.ok(!/srPhoneContactsLoaded = true;\s*\n\s*loadSendReportPhoneContacts/.test(view), "contacts are not 'loaded' before they arrive");
  assert.match(view, /srEmailContactsLoaded = true;\s*\n\s*applySrSentStatus\('email'\)/, "loaded is set after the list is drawn");
  assert.match(view, /p\.valid && p\.normalizedPhone\) \? `\+\$\{/, "a valid number keeps its + so the dialog accepts it");
  assert.ok(!/Fix the highlighted entries\./.test(view), "the message says what to fix");
});

test("teachers print as pairs beside each other in the Overall table", async () => {
  const lines = [
    { role: "Class teacher", name: "Ama Mensah", phone: "" },
    { role: "Assistant teacher", name: "Kojo Owusu", phone: "" },
    { role: "Mathematics teacher", name: "Efua Boateng", phone: "" },
    { role: "English teacher", name: "Yaw Adu", phone: "" },
    { role: "Science teacher", name: "Abena Asare", phone: "" },
  ];
  const html = await ejs.renderFile(path.join(__dirname, "..", "views/partials/reportTeacherRows.ejs"), { lines, cols: 8 });
  const rows = html.match(/<tr class="report-teachers-row">/g) || [];
  assert.equal(rows.length, 2, "four to a row in the 8-column table, not one under another");
  assert.equal((html.match(/report-teachers__role/g) || []).length, 5);
  assert.match(html, /colspan="7"/, "the last name stretches to the table's edge");
  const view = read("views/print/printStudentReport.ejs");
  assert.match(view, /include\('\.\.\/partials\/reportTeacherRows'/);
  assert.ok(view.indexOf("reportTeacherRows") < view.indexOf("Total Grade Score:"), "right under the Overall row, before grade total and promotion");
});

test("the Send report dialog asks only for what is ticked, with each error under its own field", () => {
  const view = read("views/print/printStudentReport.ejs");
  // The message and the link code belong to notifying families; the password confirms every action.
  assert.match(view, /function syncSendReportFields\(hasChannel\)/);
  assert.match(view, /id="srMessageWrap" hidden/, "no message box until a way to notify is ticked");
  assert.match(view, /if \(channels\.length && !message\) \{ showSendReportError\('srErrMessage'/);
  assert.match(view, /if \(protect && channels\.length && codeMode === 'own'/, "a code of your own is only checked when families are notified");
  assert.match(view, /if \(!password\) \{ showSendReportError\('srErrPassword'/);
  assert.match(view, /if \(!channels\.length && !post\)/, "nothing ticked says so");
  assert.match(view, /sendBtn\.textContent = hasChannel \? 'Send' : \(posting \? 'Post to portal' : 'Send'\)/, "posting alone is allowed and named");
  assert.ok(!/statusEl\.textContent = 'Pick a channel\.'/.test(view), "the old catch-all footer errors are gone");
  assert.match(view, /function showSendReportResult/, "the result is drawn as short lines");
});

test("a send answers with short plain lines the dialog can draw", () => {
  const ctl = read("controllers/guardianMessagingController.js");
  assert.match(ctl, /describeSend\(\{ channels: channelInfos/);
  assert.match(ctl, /getSentRecipientMap/, "a repeat finds the contact it already went to, however the number was typed");
  assert.match(ctl, /const usable = \(r\) =>/, "unusable numbers and addresses are left out before anything is sent");
});
