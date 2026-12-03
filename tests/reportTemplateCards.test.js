// Report cards made from a school's own layout (template): saved like the standard card, linked by
// text, one student failing never stops a class, and the Send report dialog counts who it reaches.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

process.env.DB_SSL = process.env.DB_SSL || "false";

// Stand in for the PDF engine: two students render, one fails, one never appears.
const pdfPath = require.resolve("../utils/pdfService");
const realPdf = require(pdfPath);
const stored = [];
require.cache[pdfPath].exports = {
  ...realPdf,
  sessionCookieFromHeader: () => "cookie",
  safeFileSegment: realPdf.safeFileSegment,
  storePdf: async (key) => { stored.push(key); return `https://storage.example/${key}`; },
  renderReportCardsPerStudent: async ({ studentIds }, { onReport, onError }) => {
    for (const id of studentIds) {
      if (id === 3) { await onError(id, Object.assign(new Error("x"), { userMessage: "This card has a field that can't be filled." })); continue; }
      if (id === 4) { await onError(id, Object.assign(new Error("x"), { userMessage: "Report card not found for this student in this class and term." })); continue; }
      await onReport(id, Buffer.from("%PDF-1.4 test"));
    }
  },
};
delete require.cache[require.resolve("../utils/reportPdf")];
const { ensureReportPdfLinks, layoutTitleFor, recordLayout } = require("../utils/reportPdf");
const messaging = require("../controllers/guardianMessagingController");

const LOCAL_DB = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "");
const DB_SKIP = LOCAL_DB ? false : "needs the local test database (:55432)";

function fakeDb(templateTitle) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (/FROM report_template_classes/.test(sql)) return { rows: templateTitle ? [{ id: 1, title: templateTitle, doc_type: "spreadsheet", content: "{}" }] : [] };
      if (/to_regclass|information_schema|pg_catalog/i.test(sql)) return { rows: [{ ok: true }] };
      return { rows: [] };
    },
  };
}
const req = { session: { organizationId: 63 }, headers: { cookie: "connect.sid=s%3Aabc" }, protocol: "http", get: () => "127.0.0.1:1" };

test("a class send makes every card from one page load; one failure is named, the rest are saved", async () => {
  const db = fakeDb("Kindergarten card");
  const { urls, failed } = await ensureReportPdfLinks(db, req, {
    classId: 9, termId: 5,
    students: [1, 2, 3, 4].map((id) => ({ studentId: id, studentName: `Student ${id}` })),
  });
  assert.deepEqual([...urls.keys()].sort(), [1, 2]);
  assert.equal(failed.get(3), "This card has a field that can't be filled.");
  assert.match(failed.get(4) || "", /not found/);
  assert.ok(stored.every((k) => k.startsWith("report-cards/org_63/term_5/class_9/student_")), "private folder of the school, per student and term");
  const inserts = db.calls.filter((c) => /INSERT INTO posted_report_cards/.test(c.sql));
  assert.equal(inserts.length, 2, "a record per saved card, so it can be reopened and re-sent");
  const layout = db.calls.find((c) => /SET layout_title/.test(c.sql));
  assert.deepEqual(layout.params.slice(0, 4).map((x) => (Array.isArray(x) ? x.sort().join() : x)), [63, 9, 5, "1,2"]);
  assert.equal(layout.params[4], "Kindergarten card", "the layout used is recorded");
});

test("a class on the standard card records an empty layout; no session fails everyone clearly", async () => {
  assert.equal(await layoutTitleFor(fakeDb(null), 63, 9), "");
  assert.equal(await layoutTitleFor(fakeDb("My layout"), 63, 9), "My layout");
  const noCookie = { ...req, headers: {} };
  const realCookie = require.cache[pdfPath].exports.sessionCookieFromHeader;
  require.cache[pdfPath].exports.sessionCookieFromHeader = () => "";
  delete require.cache[require.resolve("../utils/reportPdf")];
  const fresh = require("../utils/reportPdf");
  const out = await fresh.ensureReportPdfLinks(fakeDb(null), noCookie, { classId: 9, termId: 5, students: [{ studentId: 1, studentName: "A" }, { studentId: 2, studentName: "B" }] });
  assert.equal(out.urls.size, 0);
  assert.equal(out.failed.size, 2);
  assert.match(out.failed.get(1), /Reload the page/);
  require.cache[pdfPath].exports.sessionCookieFromHeader = realCookie;
});

test("recording the layout never fails a post when the column isn't there yet", async () => {
  const db = { async query() { throw new Error('column "layout_title" does not exist'); } };
  await recordLayout(db, { organizationId: 63, classId: 1, termId: 1, studentIds: [1], layoutTitle: "x" });
});

test("a text carries Managira's short link to the template PDF, never the storage address", { skip: DB_SKIP }, async () => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 2 });
  const { createShortLink, resolveShortLink } = require("../utils/shortLink");
  const target = "report-cards/org_63/term_5/class_9/student_1_test_layout.pdf";
  try {
    const link = await createShortLink(pool, { targetUrl: target, organizationId: 63, baseUrl: "https://managira.test" });
    assert.match(link, /^https:\/\/managira\.test\/r\/[A-Za-z0-9_-]+$/);
    const message = `Hi Ama, School: Kofi's report card is ready. View: ${link}`;
    assert.ok(!/amazonaws|storage\.example|report-cards\//.test(message), "no storage address in the message");
    const code = link.split("/r/")[1];
    const resolved = await resolveShortLink(pool, code);
    assert.ok(resolved && JSON.stringify(resolved).includes("student_1_test_layout.pdf"), "the link opens that card's PDF");
  } finally {
    await pool.query("DELETE FROM short_links WHERE target_url = $1", [target]);
    await pool.end();
  }
});

test("Send report counts who each channel reaches: usable numbers only, a shared one once", async () => {
  const db = { async query() { return { rows: [{ organization_country: "US" }] }; } };
  const reqNoPerm = { session: { organizationId: 63 } };
  const reach = await messaging.__reachFor(db, reqNoPerm, 63, [
    { email: "a@example.com", phone: "(202) 456-1111" },
    { email: "A@example.com", phone: "2024561111" },   // same address and number: counted once
    { email: "", phone: "555-0100" },                  // can't receive texts
    { email: "not-an-email", phone: "" },
  ]);
  assert.equal(reach.guardians, 4);
  assert.equal(reach.email, 1);
  assert.equal(reach.phone, 1);
  assert.equal(reach.unusablePhones, 1);
  assert.equal(reach.canSetUp, false);
});
