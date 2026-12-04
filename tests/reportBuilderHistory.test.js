// Report Builder's Report card history (utils/reportBuilder.js `report_history`, `report_history_summary`): the same
// events as the Reports > Terminal reports > History panel, scoped, masked and safe to export.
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
const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 4 });
const rb = require("../utils/reportBuilder");
const rh = require("../utils/reportHistory");
const features = require("../utils/shards/features");
const { createReportService, toCsv } = require("../controllers/reportBuilderController")._test;

const ORG = 63;
const TAG = "Rbhist";
const BATCH = "rbhisttest_1";
let students = [];

const seedStudents = async () => (await pool.query(
  `SELECT es.student_id, es.class_id FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
    WHERE e.organization_id = $1 AND e.term_id = 100 ORDER BY es.class_id, es.student_id LIMIT 40`, [ORG])).rows;
async function clean() {
  await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = $1 AND (student_name LIKE $2 OR batch_id LIKE 'rbhisttest%')", [ORG, `${TAG}%`]);
  await pool.query("DELETE FROM email_history WHERE organization_id = $1 AND student_name LIKE $2", [ORG, `${TAG}%`]);
}
const add = (s, i, event, domain, status, extra = {}) => pool.query(
  `INSERT INTO delivery_audit_history (organization_id, event_domain, event_name, class_id, term_id, student_id, student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, notes, metadata, created_at)
   VALUES ($1,$2,$3,$4,100,$5,$6,240,'Test Person',$7::text[],$8,$9,$10,$11::jsonb,NOW() - ($12 || ' minutes')::interval)`,
  [ORG, domain, event, s.class_id, s.student_id, extra.name || `${TAG} ${s.student_id}`, extra.to || [], status, extra.batch || BATCH, extra.notes || "", JSON.stringify(extra.meta || {}), String(i)]);

test.before(async () => {
  await clean();
  students = await seedStudents();
  for (const [i, s] of students.entries()) {
    await add(s, i, "report_posted", "report", "posted");
    await add(s, i, "report_printed", "report", "printed", { batch: `${BATCH}_p` });
    await add(s, i, "report_sms_sent", "sms", i % 4 === 0 ? "failed" : "sent", {
      meta: { recipientPhone: `+1555010${1000 + i}`, protected: i % 2 === 0, layout: "classic", link: "https://managira.com/r/SECRETCODE12", accessCode: "123456" },
      notes: i % 4 === 0 ? `Rejected ${"+1 (555) 123-4567"} for bob@mail.com see https://managira.com/r/SECRETCODE12` : "",
      name: i === 1 ? `=HYPERLINK("http://x","y")` : undefined,
    });
    if (i === 2) await add(s, i, "report_notify_sent", "email", "sent", { to: ["jane.doe@school.org"], meta: { source: "historyResend" } });
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  features.isOn("report_history_rb", { organizationId: ORG });
  await new Promise((resolve) => setTimeout(resolve, 1500));
});
test.after(async () => { await clean(); await pool.end(); });

const manager = { userId: 240, userRole: "Manager", accountType: "Manager", organizationId: ORG };
const teacher = { userId: 299, userRole: "Teacher", accountType: "Teacher", organizationId: ORG };
const asPermissions = (held) => async (_db, _who, key) => held.includes(key);

async function runAs(identity, held, body, { limit = 100 } = {}) {
  const service = createReportService(pool, { hasPermission: asPermissions(held) });
  const context = await service.getContext(identity);
  const input = service.validateInput(body, context);
  if (input.error) return { error: input.error, context };
  return { ...(await service.loadData(context, input, { limit })), input, context };
}
const HOLDS = ["reports_terminal", "reports_builder"];

test("the rows equal what the History panel lists for the same filters", async () => {
  const filters = rh.filtersFrom({ batch: BATCH });
  const panel = await rh.list(pool, ORG, filters, { size: 200 });
  const fromPanel = [];
  for (const group of panel.rows) {
    for (const r of await rh.rowsFor(pool, ORG, group.key, {})) fromPanel.push(`${r.studentId}|${r.channel}|${r.status}|${r.kind}`);
  }
  const built = await runAs(manager, HOLDS, { reportType: "report_history", columns: ["student_id", "channel", "status", "what"], criteria: { batch: BATCH } }, { limit: 500 });
  assert.ok(!built.error, built.error);
  assert.equal(built.total, fromPanel.length);
  assert.equal(built.total, students.length * 2 + 1);
  const label = { Email: "email", Text: "sms", WhatsApp: "whatsapp", Portal: "posted", Printed: "printed" };
  const status = { Sent: "sent", Failed: "failed", Pending: "progress", Posted: "posted", Printed: "printed" };
  const sid = new Map((await pool.query("SELECT student_id, COALESCE(NULLIF(TRIM(custom_student_id), ''), student_id::text) AS code FROM students WHERE organization_id = $1", [ORG])).rows.map((r) => [r.code, r.student_id]));
  const fromBuilder = built.rows.map((r) => `${sid.get(r.student_id)}|${label[r.channel]}|${status[r.status]}|${r.what === "Transcript" ? "transcript" : "report"}`);
  assert.deepEqual([...fromBuilder].sort(), [...fromPanel].sort());
});

test("status and class filters agree with the panel's totals", async () => {
  const panel = await rh.list(pool, ORG, rh.filtersFrom({ batch: BATCH, status: "failed" }), { size: 200 });
  const built = await runAs(manager, HOLDS, { reportType: "report_history", columns: ["student_id"], criteria: { batch: BATCH, status: "failed" } });
  assert.equal(built.total, panel.rows.reduce((n, r) => n + r.failed, 0));
  const cls = students[0].class_id;
  const one = await runAs(manager, HOLDS, { reportType: "report_history", columns: ["class_name"], criteria: { batch: BATCH, class: [cls] } });
  const inClass = students.filter((x) => x.class_id === cls).length;
  assert.equal(one.total, inClass * 2 + (students[2].class_id === cls ? 1 : 0));
});

test("permission matrix: Terminal Reports needed, teachers keep to their classes, other columns need their permission", async () => {
  const none = await runAs(manager, ["reports_builder"], { reportType: "report_history" });
  assert.equal(none.error, "Choose a report type.");
  const t = await runAs(teacher, HOLDS, { reportType: "report_history", columns: ["class_name", "recipient_full"], criteria: { class: [students[0].class_id, 1001, 99999] } }, { limit: 500 });
  assert.ok(!t.error);
  const allowed = new Set((await pool.query("SELECT class_id FROM user_classes WHERE user_id = 299 UNION SELECT s.class_id FROM user_subjects us JOIN subjects s ON s.subject_id = us.subject_id WHERE us.user_id = 299")).rows.map((r) => Number(r.class_id)));
  const names = new Map((await pool.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1", [ORG])).rows.map((r) => [r.class_name, Number(r.class_id)]));
  assert.ok(t.rows.every((r) => allowed.has(names.get(r.class_name))), "only the teacher's classes");
  assert.ok(!t.input.columns.includes("recipient_full"), "no full contacts without Mail Room");
  const m = await runAs(manager, [...HOLDS, "mailroom"], { reportType: "report_history", columns: ["recipient_full"] });
  assert.ok(m.input.columns.includes("recipient_full"));
  const summary = await runAs(teacher, HOLDS, { reportType: "report_history_summary" });
  assert.ok(summary.rows.every((r) => allowed.has(names.get(r.class_name))));
  const nobody = await runAs({ userId: 0, userRole: "Teacher", accountType: "Teacher", organizationId: ORG }, HOLDS, { reportType: "report_history" });
  assert.equal(nobody.total, 0);
});

test("another school never sees school 63's rows", async () => {
  const other = await runAs({ userId: 500, userRole: "Manager", accountType: "Manager", organizationId: 1 }, HOLDS, { reportType: "report_history", criteria: { batch: BATCH } });
  assert.ok(other.error || other.total === 0, "refused, or nothing to show");
});

test("recipients are masked, links and codes never appear, failure reasons are scrubbed", async () => {
  const out = await runAs(manager, HOLDS, { reportType: "report_history", columns: ["student_name", "recipient", "failure", "link_protected", "event", "layout", "batch"], criteria: { batch: [BATCH, `${BATCH}_p`].join(",") } }, { limit: 500 });
  const text = JSON.stringify(out.rows);
  assert.ok(!/SECRETCODE|123456|https?:\/\/managira|bob@mail|555\) 123|jane\.doe/.test(text), text.slice(0, 300));
  assert.ok(out.rows.some((r) => /^••••\d{4}$/.test(r.recipient || "")));
  assert.ok(out.rows.some((r) => r.recipient === "j***@school.org"));
  assert.ok(out.rows.some((r) => r.link_protected === "Yes") && out.rows.some((r) => r.link_protected === "No"));
  assert.ok(out.rows.some((r) => r.event === "Resent"));
  const sources = fs.readFileSync(path.join(__dirname, "..", "utils", "reportBuilder.js"), "utf8");
  const section = sources.slice(sources.indexOf("  report_history: {"), sources.indexOf("  // Staff\n  staff: {"));
  assert.ok(!/short_links|link_code|access_code|accessCode|metadata->>'link|pdf_url/.test(section));
  const columns = Object.keys(rb.REPORTS.report_history.columns);
  assert.ok(!columns.some((key) => /link_code|token|code$/.test(key)));
});

test("a file made from it is formula-safe", async () => {
  const out = await runAs(manager, HOLDS, { reportType: "report_history", columns: ["student_name", "failure", "recipient"], criteria: { batch: BATCH } }, { limit: 500 });
  assert.ok(out.rows.some((r) => /^=HYPERLINK/.test(r.student_name)), "the odd name is in the rows");
  const csv = toCsv(out.rows, out.input.columns, out.input.report);
  assert.ok(/"'=HYPERLINK/.test(csv));
  assert.ok(!csv.split("\r\n").some((line) => /(^|,)"[=+\-@]/.test(line)));
});

test("the summary counts each student once per class and term", async () => {
  const out = await runAs(manager, HOLDS, { reportType: "report_history_summary", columns: ["class_name", "students", "posted", "sent", "failed", "pending", "not_yet"] }, { limit: 500 });
  assert.ok(out.rows.length > 0);
  for (const r of out.rows) {
    assert.equal(Number(r.not_yet) <= Number(r.students), true);
    assert.equal(Number(r.posted) <= Number(r.students), true);
  }
});

test("hostile text in filters and sorts never reaches the SQL", async () => {
  for (const value of ["'; DROP TABLE students;--", "%' OR 1=1 --", "a\u0000b"]) {
    const out = await runAs(manager, HOLDS, { reportType: "report_history", criteria: { student: value, batch: value, done_by: value, failure: value } });
    assert.ok(!out.error);
  }
  const sorted = await runAs(manager, HOLDS, { reportType: "report_history", sort: { key: "at; DROP TABLE students", dir: "desc" } });
  assert.ok(!sorted.error);
  assert.ok((await pool.query("SELECT COUNT(*)::int AS n FROM students")).rows[0].n > 0);
});

test("with the feature off the reports are not offered and nothing else changes", async () => {
  const real = features.isOn;
  try {
    const before = await createReportService(pool, { hasPermission: asPermissions(HOLDS) }).getContext(manager);
    features.isOn = (key, opts) => (key === "report_history_rb" ? false : real(key, opts));
    const after = await createReportService(pool, { hasPermission: asPermissions(HOLDS) }).getContext(manager);
    assert.ok(before.accessibleReports.has("report_history") === real("report_history_rb", { organizationId: ORG }));
    assert.ok(!after.accessibleReports.has("report_history") && !after.accessibleReports.has("report_history_summary"));
    const rest = [...before.accessibleReports.keys()].filter((k) => !k.startsWith("report_history"));
    assert.deepEqual([...after.accessibleReports.keys()], rest);
  } finally { features.isOn = real; }
});
