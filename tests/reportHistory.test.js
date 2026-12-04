// Report history (utils/reportHistory.js, views/print/reportHistory.ejs) and the activity log's report lines.
// Uses the local copy's database (DB_CONNECTION_STRING) and the throwaway school 63; every row made is removed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

// Needs the local test database; without it (CI, a plain checkout) the file is skipped.
if (!/127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "")) {
  test("needs the local test database (:55432)", { skip: "needs the local test database (:55432)" }, () => {});
  return;
}

process.env.DB_SSL = process.env.DB_SSL || "false";
const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 3 });
const rh = require("../utils/reportHistory");
const { describeReportDelivery } = require("../utils/activityLog");

const ORG = 63;
const TAG = "Rhtest";
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

async function audit(rows) {
  for (const r of rows) {
    await pool.query(
      `INSERT INTO delivery_audit_history (organization_id, event_domain, event_name, class_id, term_id, student_id, student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, notes, metadata, created_at)
       VALUES ($1,$2,$3,$4,100,$5,$6,240,'Test Person',$7::text[],$8,$9,$10,$11::jsonb,$12)`,
      [ORG, r.domain, r.event, r.cls, r.sid, `${TAG} ${r.sid}`, r.to || [], r.status, r.batch || null, r.notes || "", JSON.stringify(r.meta || {}), r.at || new Date()]
    );
  }
}

test.before(async () => {
  await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = $1 AND student_name LIKE $2", [ORG, `${TAG}%`]);
  const rows = [];
  for (let i = 0; i < 45; i += 1) rows.push({ domain: "sms", event: "report_notify_sent", cls: 1001, sid: 900000 + i, to: ["+15550000000"], status: "sent", at: new Date(Date.now() - i * 60000) });
  for (let i = 0; i < 18; i += 1) rows.push({ domain: "whatsapp", event: "report_notify_sent", cls: 1002, sid: 900100 + i, to: ["+15550000001"], status: i < 3 ? "failed" : "sent", batch: "rhtest_batch", notes: i < 3 ? "Number is not reachable." : "", meta: i === 0 ? { protected: true } : {} });
  rows.push({ domain: "report", event: "report_printed", cls: 1001, sid: 900200, status: "printed", notes: "Report printed from printStudentReport page." });
  rows.push({ domain: "mailroom", event: "mailroom_send", cls: 1001, sid: 900201, status: "sent" });
  rows.push({ domain: "report", event: "report_saved", cls: 1001, sid: 900202, status: "saved" });
  await audit(rows);
});
test.after(async () => {
  await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = $1 AND student_name LIKE $2", [ORG, `${TAG}%`]);
  await pool.end();
});

test("filters are checked values", () => {
  const f = rh.filtersFrom({ classId: "0x9", termId: "12", status: "bogus", channel: "sms", from: "2026-13-1", q: "  Ab  " });
  assert.equal(f.classId, null);
  assert.equal(f.termId, 12);
  assert.equal(f.status, "");
  assert.equal(f.channel, "sms");
  assert.equal(f.from, "");
  assert.equal(f.q, "ab");
});

test("paging: 20 at a time, no overlap, whole-list totals", async () => {
  const f = rh.filtersFrom({ q: TAG.toLowerCase(), channel: "sms" });
  const seen = new Set();
  let total = 0;
  for (const page of [1, 2, 3]) {
    const r = await rh.list(pool, ORG, f, { page, size: 20 });
    total = r.total;
    assert.equal(r.rows.length, page === 3 ? 5 : 20);
    r.rows.forEach((row) => { assert.ok(!seen.has(row.key)); seen.add(row.key); });
    assert.equal(r.summary.sent, 45);
  }
  assert.equal(total, 45);
});

test("a batch is one row with a plain failure count and detail rows", async () => {
  const r = await rh.list(pool, ORG, rh.filtersFrom({ batch: "rhtest_batch" }), { page: 1, size: 20 });
  assert.equal(r.total, 1);
  const row = r.rows[0];
  assert.equal(row.students, 18);
  assert.equal(row.failed, 3);
  assert.equal(row.channel, "whatsapp");
  assert.equal(row.status, "failed");
  assert.equal(row.protected, true);
  const detail = await rh.rowsFor(pool, ORG, row.key);
  assert.equal(detail.length, 18);
  assert.equal(detail[0].status, "failed");              // failures first
  assert.match(detail[0].note, /not reachable/);
  assert.equal(detail[0].resend, true);                   // goes again through /account/messaging/resend
  assert.equal(detail.filter((d) => d.status === "failed").length, 3);
});

test("status filter keeps whole batches that have a failure", async () => {
  const r = await rh.list(pool, ORG, rh.filtersFrom({ status: "failed", q: TAG.toLowerCase() }), { page: 1, size: 20 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.summary.failed, 3);
});

test("a print is neutral: printed status, no error note, and other events stay out", async () => {
  const r = await rh.list(pool, ORG, rh.filtersFrom({ status: "printed", q: TAG.toLowerCase() }), { page: 1, size: 20 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].status, "printed");
  assert.equal(r.rows[0].failed, 0);
  const detail = await rh.rowsFor(pool, ORG, r.rows[0].key);
  assert.equal(detail[0].note, "");
  const all = await rh.list(pool, ORG, rh.filtersFrom({ q: TAG.toLowerCase() }), { page: 1, size: 200 });
  const students = all.rows.reduce((n, x) => n + x.count, 0);
  assert.equal(students, 45 + 18 + 1, "mailroom messages and saved edits are not report history");
});

test("a teacher's scope limits rows, details and counts", async () => {
  const f = rh.filtersFrom({ q: TAG.toLowerCase() });
  const mine = await rh.list(pool, ORG, f, { page: 1, size: 200, allowedClasses: [1001] });
  assert.ok(mine.rows.length > 0);
  assert.ok(mine.rows.every((x) => x.classId === 1001));
  assert.equal((await rh.list(pool, ORG, f, { page: 1, size: 200, allowedClasses: [] })).total, 0);
  const other = await rh.list(pool, ORG, rh.filtersFrom({ batch: "rhtest_batch" }), { page: 1, size: 20 });
  assert.deepEqual(await rh.rowsFor(pool, ORG, other.rows[0].key, { allowedClasses: [1001] }), []);
  assert.equal(await rh.pdfOf(pool, ORG, "dah", 1, { allowedClasses: [] }), null);
});

test("another school's rows never show", async () => {
  const r = await rh.list(pool, 999999, rh.filtersFrom({ q: TAG.toLowerCase() }), { page: 1, size: 20 });
  assert.equal(r.total, 0);
});

test("routes: the old address still opens the page, retry and details keep their guards", () => {
  const route = read("routes", "printRoute.js");
  assert.match(route, /router\.get\('\/emailHistoryPage', isAuthenticated, canOpenReportCards/);
  assert.match(route, /render\('print\/reportHistory'/);
  assert.match(route, /router\.get\('\/reportHistory\/rows', isAuthenticated, canOpenReportCards/);
  assert.match(route, /router\.get\('\/emailHistory', isAuthenticated, canOpenReportCards/);
  assert.match(read("middleware", "workspaceOnly.js"), /"\/print\/emailHistoryPage": hub\(/);
  assert.match(read("controllers", "printController.js"), /A teacher retries only their own classes' emails/);
  assert.ok(!fs.existsSync(path.join(__dirname, "..", "views", "print", "emailHistory.ejs")));
});

test("History opens as a panel from the report card page and is not fetched until clicked", () => {
  const page = read("views", "print", "printStudentReport.ejs");
  assert.equal((page.match(/data-report-history/g) || []).length, 2);
  assert.match(page, /reportHistoryDrawer\.js/);
  const js = read("public", "js", "reportHistoryDrawer.js");
  assert.match(js, /closeOnOutside: true/);
  assert.match(js, /exactWidth: true/);
  assert.match(js, /belowHeader: true/);
});

test("the page template renders", async () => {
  const ejs = require("ejs");
  const html = await ejs.renderFile(path.join(__dirname, "..", "views", "print", "reportHistory.ejs"), {
    assetUrl: (p) => p, organizationId: ORG, inDrawer: true, start: { classId: "", termId: "", batch: "" },
    filterClasses: [{ class_id: 1, class_name: "<b>Class</b>" }], filterTerms: [{ term_id: 2, term_name: "Fall" }],
  });
  assert.match(html, /Report history/);
  assert.match(html, /rh--drawer/);
  assert.ok(!html.includes("<b>Class</b>"));
});

test("activity log: one clear line per print, post, send, resend and retry", async () => {
  const labels = { classes: "4th Grade", terms: "Fall Semester" };
  const database = { query: async (sql) => ({ rows: [{ label: sql.includes("FROM classes") ? labels.classes : labels.terms }] }) };
  const make = (pagePath, body, result) => describeReportDelivery(database, { method: "POST", _activityResult: result }, { organizationId: ORG, pagePath, changedFields: [] }, body);

  const printed = await make("/print/logDeliveryEvent", { eventName: "report_printed", studentIds: [1, 2, 3], classId: 4, termId: 5, batchId: "b1" }, {});
  assert.equal(printed.actionType, "Printed");
  assert.match(printed.description, /^Printed report cards — 3 students · 4th Grade · Fall Semester\.$/);
  assert.equal(printed.recordType, "Report history");
  assert.match(printed.changedFields.find((f) => f.field === "Report history").value, /emailHistoryPage\?classId=4&termId=5&batch=b1$/);

  const posted = await make("/print/postReportCards", { studentIds: [1], classId: 4, termId: 5 }, { success: true, batchId: "p1" });
  assert.match(posted.description, /^Posted report cards — 1 student/);

  const sent = await make("/print/smsReports", { studentIds: [1, 2, 3, 4], classId: 4, termId: 5 }, { sentCount: 3, failedCount: 1, batchId: "s1", success: false });
  assert.match(sent.description, /^Sent report cards by text message — 4 students · 4th Grade · Fall Semester · 3 sent, 1 failed\.$/);
  assert.equal(sent.recordId, "s1");

  const modal = await make("/account/messaging/broadcast", { context: "report", channels: ["email", "whatsapp"], studentIds: [1, 2], classId: 4, termId: 5 }, { success: true, posted: true });
  assert.match(modal.description, /^Posted and sent report cards by email and WhatsApp/);

  assert.match((await make("/account/messaging/resend", { channel: "sms", studentId: 1, classId: 4, termId: 5 }, {})).description, /^Resent report cards by text message/);
  assert.match((await make("/print/retryEmail", { emailIds: [1] }, {})).description, /^Retried report cards by email/);

  // Not report deliveries: left to the generic line.
  assert.equal(await make("/account/messaging/broadcast", { context: "mailroom" }, {}), null);
  assert.equal(await make("/print/logDeliveryEvent", { eventName: "x" }, {}), null);
  assert.equal(await make("/print/saveRemarks", {}, {}), null);
});
