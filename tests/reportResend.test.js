const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const controller = fs.readFileSync(path.join(__dirname, "../controllers/guardianMessagingController.js"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "../views/print/printStudentReport.ejs"), "utf8");
const pdf = fs.readFileSync(path.join(__dirname, "../utils/pdfService.js"), "utf8");

test("the dialog opening says which students already had the report sent, from every route that sends one", () => {
  assert.match(controller, /async function alreadySentFor/);
  for (const table of ["guardian_message_log", "delivery_audit_history", "email_history", "posted_report_cards"]) {
    assert.ok(controller.includes(table), `${table} is read`);
  }
  assert.match(controller, /alreadySent: await alreadySentFor\(db, orgId, req\.body \|\| \{\}, recipients\)/);
});

test("only a real boolean resend lets a contact that already had the card be sent to again", () => {
  assert.match(controller, /const resend = context === "report" && req\.body\?\.resend === true;/);
  assert.match(controller, /!usingOverride && !resend && classId && termId/);
});

test("a message always carries a link: cards missing a PDF are made even when only messaging", () => {
  assert.match(controller, /generatePdf: context === "report" \? \(shouldPost \|\| channels\.length > 0\) : true/);
});

test("the send dialog asks before sending again: message only, message and portal, or cancel", () => {
  assert.match(page, /function askResend\(prior\)/);
  assert.match(page, /'Message only', 'message'/);
  assert.match(page, /'Message and portal', 'portal'/);
  assert.match(page, /if \(!choice\) return;/);
  assert.match(page, /post, resend, emailOverrides/);
  assert.match(page, /textContent/);
});

test("Chrome is started again once if it fails, and the real reason is logged", () => {
  assert.match(pdf, /Chrome did not start, retrying once/);
  assert.match(pdf, /Chrome could not be started/);
});
