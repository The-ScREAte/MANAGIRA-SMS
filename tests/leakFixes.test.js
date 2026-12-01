const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("previewing a document as a report card needs a report template, or the person's own or shared document", async () => {
  const reportTemplate = require("../utils/reportTemplate");
  const seen = [];
  const db = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; } };
  await reportTemplate.templateById(db, 63, 76, 4737);
  const last = seen[seen.length - 1];
  assert.match(last.sql, /report_template = TRUE/);
  assert.match(last.sql, /created_by = \$3/);
  assert.match(last.sql, /document_permissions/);
  assert.deepEqual(last.params, [76, 63, 4737]);
  await reportTemplate.templateById(db, 63, 76);
  assert.equal(seen[seen.length - 1].params[2], null);
});

test("report template fields never offer a contact-card field that holds a code, PIN or similar", async () => {
  const fields = require("../utils/reportFields");
  const db = {
    query: async (sql) => {
      if (/FROM contact_fields/.test(sql)) return { rows: [{ label: "Work phone", section: "More" }, { label: "Locker combination", section: "More" }, { label: "Custody order", section: "More" }] };
      return { rows: [] };
    },
  };
  const groups = await fields.groupsFor(db, 63);
  const offered = groups.flatMap((g) => g.fields.map((f) => f[0]));
  assert.ok(offered.includes("guardian.field[Work phone]"));
  assert.ok(!offered.some((key) => /combination|custody/i.test(key)));
});

test("the WhatsApp webhook acts on nothing unless Meta's signature can be checked", () => {
  const source = read("controllers", "accountController.js");
  const at = source.indexOf("whatsappWebhookPost: async");
  const head = source.slice(at, at + 1600);
  // No secret: answered (so Meta keeps the webhook on) but ignored, before anything is read or changed.
  assert.match(head, /if \(!appSecret\) \{[\s\S]*?return res\.status\(200\)\.json\(\{ received: true, ignored: true \}\)/);
  // With the secret, a missing or wrong signature is refused.
  assert.match(head, /timingSafeEqual/);
});

test("report-card delivery logging and staff messages to families are guarded", () => {
  assert.match(read("routes", "printRoute.js"), /router\.post\('\/logDeliveryEvent', isAuthenticated, canOpenReportCards/);
  const controller = read("controllers", "commonController.js");
  const at = controller.indexOf("staffReportStudent: async");
  const body = controller.slice(at, at + 4500);
  assert.match(body, /assignedClasses/);
  assert.match(body, /guardian_students/);
  const reply = controller.indexOf("staffReplyToReport: async");
  assert.match(controller.slice(reply, reply + 2500), /assignedClasses/);
});

test("deleting a file answers 404 for another school's document before anyone is notified", () => {
  const source = read("controllers", "documentController.js");
  const at = source.indexOf("async deleteDocument");
  const body = source.slice(at, at + 1800);
  assert.ok(body.indexOf("File not found.") > -1 && body.indexOf("File not found.") < body.indexOf("document_deleted"));
});
