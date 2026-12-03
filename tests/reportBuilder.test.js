const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REPORTS,
  FAMILIES,
  getReport,
  splitTerms,
  normalizeColumns,
  normalizeCriteria,
  buildQueries,
} = require("../utils/reportBuilder");
const createReportBuilderController = require("../controllers/reportBuilderController");
const { createReportService, isScheduleDue, csvCell, toCsv } = createReportBuilderController._test;

// A fake database whose school has every plan feature the reports look for.
const PLAN_FEATURES = ["Student and Guardian Profile", "Assessment Tracking", "Attendance Tracking", "School Website", "Class Base Merit Sheet", "PayGira"];
const planRows = (sql) => {
  if (sql.includes("o.plan_id")) return { rows: [{ plan_id: 1, is_hub_member: false }] };
  if (sql.includes("plan_features")) return { rows: PLAN_FEATURES.map((feature_name) => ({ feature_name })) };
  return null;
};

const allowAll = async () => true;

test("report builder only accepts configured report columns", () => {
  const report = getReport("students");
  assert.deepEqual(
    normalizeColumns(report, ["student_name", "email", "parent_phone", "student_name", "s.email; DROP TABLE students"]),
    ["student_name", "email", "parent_phone"]
  );
  assert.deepEqual(normalizeColumns(report, ["not_a_column"]), report.defaultColumns);
  assert.equal(getReport("custom_sql"), null);
  assert.equal(getReport("constructor"), null);
});

test("fee columns and criteria need the fee permission", () => {
  const report = getReport("students");
  assert.deepEqual(normalizeColumns(report, ["student_name", "fee_balance"], new Set()), ["student_name"]);
  assert.deepEqual(normalizeColumns(report, ["student_name", "fee_balance"], new Set(["paygira_org_bills", "feature:fees"])), ["student_name", "fee_balance"]);
  assert.deepEqual(normalizeCriteria(report, { fees: "owing" }, new Set()).values, {});
});

test("every report has valid defaults, criteria, joins and a date criterion", () => {
  for (const [key, report] of Object.entries(REPORTS)) {
    assert.ok(report.title && report.variant, `${key} needs a title and a view label`);
    assert.ok(report.defaultColumns.every((column) => Object.hasOwn(report.columns, column)), `${key} default columns`);
    assert.ok(!report.defaultSort || Object.hasOwn(report.columns, report.defaultSort.key), `${key} default sort`);
    assert.equal(new Set(report.criteria.map((criterion) => criterion.key)).size, report.criteria.length, `${key} criteria keys`);
    assert.ok(report.criteria.some((criterion) => ["date", "term"].includes(criterion.type)), `${key} needs a date or term filter`);
    for (const item of [...Object.values(report.columns), ...report.criteria]) {
      assert.ok(!item.join || report.joins?.[item.join], `${key} join ${item.join}`);
    }
  }
});

test("every report belongs to exactly one list entry", () => {
  const views = FAMILIES.flatMap((family) => family.views);
  assert.deepEqual([...views].sort(), Object.keys(REPORTS).sort());
  assert.equal(new Set(views).size, views.length);
  assert.ok(FAMILIES.length <= 16, "the list stays short");
});

test("students cover former students and bus riders", () => {
  const report = getReport("students");
  const queries = buildQueries(report, { columns: ["student_name", "bus_route", "left_on"], criteria: { status: "left" }, organizationId: 63 });
  assert.match(queries.data.sql, /bus ON TRUE/);
  assert.match(queries.count.sql, /arch ON TRUE/);
  assert.deepEqual(normalizeColumns(report, ["student_name", "bus_route"], new Set(["manage_students"])), ["student_name"]);
  assert.deepEqual(normalizeColumns(report, ["student_name", "bus_route"], new Set(["feature:transport"])), ["student_name", "bus_route"]);
});

test("text criteria accept several names at once", () => {
  assert.deepEqual(splitTerms(" Ama, Kofi Mensah ;Ama\nYaw "), ["Ama", "Kofi Mensah", "Yaw"]);
  const report = getReport("students");
  const { count } = buildQueries(report, { columns: ["student_name"], criteria: { search: "Ama, Yaw" }, organizationId: 63 });
  assert.deepEqual(count.values, [63, "Ama%", "% Ama%", "Yaw%", "% Yaw%"]);
  const anywhere = buildQueries(report, { columns: ["student_name"], criteria: { hometown: "Accra" }, organizationId: 63 });
  assert.deepEqual(anywhere.count.values, [63, "%Accra%"]);
});

test("criteria are limited to the report's own definitions and validated", () => {
  const report = getReport("attendance");
  const result = normalizeCriteria(report, {
    search: "  Ana  ",
    class: "12abc",
    term: "42",
    unknown: "x",
    date: { from: "2025-03-01", to: "" },
  });
  assert.equal(result.error, null);
  assert.deepEqual(result.values, { search: "Ana", term: [42], date: { from: "2025-03-01", to: "" } });
  // Class, term and list filters take one or more values.
  assert.deepEqual(normalizeCriteria(report, { class: ["3", "x", 5, "3"], status: ["Absent", ""] }).values, { class: [3, 5], status: ["Absent"] });
  assert.equal(normalizeCriteria(report, { date: { from: "2025-02-30" } }).error, "Enter dates in a valid YYYY-MM-DD format.");
  assert.equal(normalizeCriteria(report, { date: { from: "2025-04-02", to: "2025-04-01" } }).error,
    "The start date must be before the end date.");
  assert.deepEqual(normalizeCriteria(getReport("students"), { status: "1=1" }).values, {});
});

test("report SQL binds organization, criteria and class scope as values", () => {
  const report = getReport("assessment_results");
  const criteria = normalizeCriteria(report, { class: "7", term: "9", search: "Ava%' OR 1=1 --" }).values;
  const queries = buildQueries(report, {
    columns: ["student_name", "percentage"], criteria, organizationId: 63, allowedClassIds: [7, 8], limit: 50, offset: 50,
  });
  assert.match(queries.count.sql, /ar\.organization_id = \$1/);
  assert.match(queries.count.sql, /ar\.class_id = ANY\(\$2::int\[\]\)/);
  assert.match(queries.count.sql, /ar\.class_id = ANY\(\$3::int\[\]\) AND ar\.term_id = ANY\(\$4::int\[\]\)/);
  assert.deepEqual(queries.count.values, [63, [7, 8], [7], [9], "Ava%' OR 1=1 --%", "% Ava%' OR 1=1 --%"]);
  assert.match(queries.data.sql, /LIMIT \$7 OFFSET \$8/);
  assert.deepEqual(queries.data.values.slice(-2), [50, 50]);
});

test("optional joins are only added when a column or criterion needs them", () => {
  const report = getReport("students");
  const plain = buildQueries(report, { columns: ["student_name"], organizationId: 63 });
  assert.doesNotMatch(plain.data.sql, /parent ON TRUE|att ON TRUE|fees ON TRUE/);
  const withParent = buildQueries(report, { columns: ["student_name", "parent_phone"], criteria: { absences: "any" }, organizationId: 63 });
  assert.match(withParent.data.sql, /parent ON TRUE/);
  assert.match(withParent.data.sql, /att ON TRUE/);
  assert.match(withParent.count.sql, /att ON TRUE/);
  assert.doesNotMatch(withParent.count.sql, /parent ON TRUE/);
});

test("grouped attendance reports filter dates inside the rollup", () => {
  const queries = buildQueries(getReport("class_attendance"), {
    columns: ["date", "present"], criteria: { date: { from: "2026-01-01", to: "2026-01-31" } }, organizationId: 63,
  });
  assert.match(queries.count.sql, /WHERE date >= \$2::date AND date < \(\$3::date \+ 1\)\s+GROUP BY/);
  assert.deepEqual(queries.count.values, [63, "2026-01-01", "2026-01-31"]);
});

test("sorting only uses selected columns", () => {
  const report = getReport("activity_log");
  const query = (sort) => buildQueries(report, { columns: ["created_at", "user_name"], organizationId: 63, sort }).sort;
  assert.deepEqual(query(), { key: "created_at", dir: "desc" });
  assert.deepEqual(query({ key: "user_name", dir: "asc" }), { key: "user_name", dir: "asc" });
  assert.deepEqual(query({ key: "l.user_name; --", dir: "asc" }), { key: "created_at", dir: "desc" });
});

test("class-limited staff get no rows without classes; only org-wide reports skip the class limit", () => {
  assert.match(buildQueries(getReport("students"), { columns: ["student_name"], organizationId: 63, allowedClassIds: [] }).count.sql, /1 = 0/);
  assert.match(buildQueries(getReport("parents"), { columns: getReport("parents").defaultColumns, organizationId: 63, allowedClassIds: [5] }).count.sql, /1 = 0/);
  assert.doesNotMatch(buildQueries(getReport("staff"), { columns: getReport("staff").defaultColumns, organizationId: 63, allowedClassIds: [5] }).count.sql, /1 = 0/);
});

test("page lists only the reports a role may run, grouped", async () => {
  const db = { async query(sql) { return planRows(sql) || { rows: [] }; } };
  const render = async (session, hasPermission) => {
    const controller = createReportBuilderController(db, { hasPermission });
    const response = {
      locals: { isEmbeddedFrame: true },
      status(code) { this.statusCode = code; return this; },
      send(value) { this.body = value; return this; },
      render(view, locals) { this.view = view; this.rendered = locals; return this; },
    };
    await controller.page({ session, query: { type: "activity_log" } }, response);
    return response;
  };

  const admin = await render({ organizationId: 63, userId: 1, userRole: "admin" }, allowAll);
  assert.equal(admin.view, "common/reportBuilder");
  const adminKeys = admin.rendered.reportTypes.map(({ key }) => key);
  assert.ok(adminKeys.includes("activity_log"));
  assert.ok(admin.rendered.families.some((family) => family.key === "attendance" && family.views.length === 3));
  assert.ok(!adminKeys.includes("fee_balances"), "fee reports need the school to use fees");
  assert.equal(admin.rendered.initialType, "activity_log");

  const teacher = await render({ organizationId: 63, userId: 5, userRole: "Teacher" },
    async (_db, _identity, key) => key === "mark_attendance" || key === "manage_reports");
  const teacherKeys = teacher.rendered.reportTypes.map(({ key }) => key);
  assert.ok(teacherKeys.includes("attendance"));
  assert.ok(!teacherKeys.includes("activity_log"), "teachers do not see school-wide reports");
  assert.ok(!teacherKeys.includes("students"), "teachers need the student permission");
  assert.equal(teacher.rendered.initialType, "");
});

test("report preview scopes a teacher's rows to assigned classes and the active school", async () => {
  const queries = [];
  const db = {
    async query(sql, values) {
      if (planRows(sql)) return planRows(sql);
      queries.push({ sql, values });
      if (sql.includes("FROM user_classes")) return { rows: [{ class_id: 12 }] };
      if (sql.includes("COUNT(*)")) return { rows: [{ total: 1 }] };
      return { rows: [{ student_name: "Ava Student" }] };
    },
  };
  const controller = createReportBuilderController(db, { hasPermission: allowAll });
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await controller.run({
    session: { organizationId: 63, userId: 808, userRole: "Teacher" },
    body: { reportType: "students", columns: ["student_name"], criteria: {}, page: 1 },
  }, response);

  assert.equal(response.body.success, true);
  assert.equal(response.body.rows[0].student_name, "Ava Student");
  const countQuery = queries.find(({ sql }) => sql.includes("COUNT(*)::int AS total"));
  assert.match(countQuery.sql, /s\.class_id = ANY\(\$2::int\[\]\)/);
  assert.deepEqual(countQuery.values, [63, [12]]);
});

test("saved reports are limited to their owner or people they are shared with", async () => {
  const queries = [];
  const db = {
    async query(sql, values) {
      queries.push({ sql, values });
      return { rows: [] };
    },
  };
  const controller = createReportBuilderController(db, { hasPermission: allowAll });
  const makeResponse = () => ({
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  });
  const req = { session: { organizationId: 99, userId: 4, userRole: "Teacher" }, params: { reportId: "123" }, body: {} };
  for (const action of ["loadSaved", "deleteSaved", "update", "sharing", "updateShares", "updateSchedule", "favorite"]) {
    const response = makeResponse();
    await controller[action](req, response);
    assert.equal(response.statusCode, 404, action);
  }
  const loadQuery = queries.find(({ sql }) => sql.includes("FROM custom_report_definitions r") && sql.includes("custom_report_shares"));
  assert.match(loadQuery.sql, /r\.organization_id = \$2/);
  assert.match(loadQuery.sql, /r\.created_by = \$3/);
  const deleteQuery = queries.find(({ sql }) => sql.includes("DELETE FROM custom_report_definitions"));
  assert.match(deleteQuery.sql, /created_by = \$3/);
  assert.deepEqual(deleteQuery.values, [123, 99, 4]);
});

test("schedules are due once a day from 7 AM school time", () => {
  const monday8am = new Date("2026-11-02T08:00:00Z");
  assert.equal(isScheduleDue({ frequency: "daily", last_sent_on: null }, monday8am, "UTC"), true);
  assert.equal(isScheduleDue({ frequency: "daily", last_sent_on: "2026-11-02" }, monday8am, "UTC"), false);
  assert.equal(isScheduleDue({ frequency: "daily", last_sent_on: null }, new Date("2026-11-02T06:00:00Z"), "UTC"), false);
  assert.equal(isScheduleDue({ frequency: "weekly", weekday: 1, last_sent_on: "2026-10-26" }, monday8am, "UTC"), true);
  assert.equal(isScheduleDue({ frequency: "weekly", weekday: 2, last_sent_on: null }, monday8am, "UTC"), false);
  assert.equal(isScheduleDue({ frequency: "weekly", weekdays: [1, 3, 5], last_sent_on: null }, monday8am, "UTC"), true);
  assert.equal(isScheduleDue({ frequency: "weekly", weekdays: [2, 4], last_sent_on: null }, monday8am, "UTC"), false);
  assert.equal(isScheduleDue({ frequency: "monthly", month_day: 31, last_sent_on: null }, new Date("2026-11-30T09:00:00Z"), "UTC"), true);
  // 08:00 UTC is 01:00 in Denver: not yet due there.
  assert.equal(isScheduleDue({ frequency: "daily", last_sent_on: null }, monday8am, "America/Denver"), false);
});

test("CSV output quotes values and neutralizes spreadsheet formulas", () => {
  assert.equal(csvCell('A "quote"'), '"A ""quote"""');
  assert.equal(csvCell("=HYPERLINK(\"bad\")"), `"'=HYPERLINK(""bad"")"`);
  assert.equal(
    toCsv([{ student_name: "Doe, Jane", email: null }], ["student_name", "email"], getReport("students")),
    '﻿"Student name","Email"\r\n"Doe, Jane",""'
  );
});

test("report service exposes access checks for scheduled sends", () => {
  const service = createReportService({ query: async () => ({ rows: [] }) }, { hasPermission: allowAll });
  assert.equal(typeof service.getContext, "function");
  assert.equal(typeof service.loadData, "function");
});

test("export header choices are stored as plain yes/no flags", () => {
  const { normalizeBranding, hasBranding, imageInfo } = require("../utils/reportBranding");
  assert.deepEqual(normalizeBranding({ orgName: true, logo: "yes", phone: true, extra: true }),
    { orgName: true, logo: false, address: false, phone: true, date: false, align: "left" });
  assert.equal(normalizeBranding({ align: "center" }).align, "center");
  assert.equal(normalizeBranding({ align: "top" }).align, "left");
  assert.equal(hasBranding(normalizeBranding({})), false);
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(120, 16);
  png.writeUInt32BE(60, 20);
  assert.deepEqual(imageInfo(png), { extension: "png", width: 120, height: 60 });
  assert.equal(imageInfo(Buffer.from("<svg></svg>")), null);
});

test("Excel export puts the school header above the table", async () => {
  const ExcelJS = require("exceljs");
  const { toWorkbook } = createReportBuilderController._test;
  const header = { orgName: "Test School", address: "1 Main St", phone: "555", date: "1 November 2026", logo: null };
  const buffer = await toWorkbook([{ student_name: "Ama" }], ["student_name"], getReport("students"), { title: "Roster", header });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.getCell("A1").value, "Test School");
  assert.equal(sheet.getCell("A4").value, "Roster");
  assert.equal(sheet.getCell("A5").value, "Generated 1 November 2026");
  assert.equal(sheet.getCell("A7").value, "Student name");
  assert.equal(sheet.getCell("A8").value, "Ama");
  const centered = new ExcelJS.Workbook();
  await centered.xlsx.load(await toWorkbook([{ student_name: "Ama", class_name: "JHS 1" }], ["student_name", "class_name"], getReport("students"), { title: "Roster", header: { ...header, align: "center" } }));
  assert.equal(centered.worksheets[0].getCell("A1").alignment.horizontal, "center");
  assert.equal(centered.worksheets[0].getCell("A1").value, "Test School");
  const plain = new ExcelJS.Workbook();
  await plain.xlsx.load(await toWorkbook([{ student_name: "Ama" }], ["student_name"], getReport("students")));
  assert.equal(plain.worksheets[0].getCell("A1").value, "Student name");
});

test("merit sheet ranks within class and term and adds the school's own columns", async () => {
  const report = getReport("merit_ranking");
  const queries = buildQueries(report, { columns: ["position", "student_name", "overall_grade"], criteria: { class: [7], term: [9], position: "top5" }, organizationId: 63 });
  assert.match(queries.data.sql, /RANK\(\) OVER \(PARTITION BY g\.class_id, g\.term_id ORDER BY ROUND\(g\.total \* 100\.0 \/ NULLIF\(g\.max_total, 0\), 2\) DESC NULLS LAST\)/);
  assert.match(queries.data.sql, /ar\.class_id = ANY\(\$2::int\[\]\) AND ar\.term_id = ANY\(\$3::int\[\]\)/);
  assert.match(queries.data.sql, /m\.position <= 5/);
  assert.match(queries.data.sql, /FROM score_remarks b/);
  const db = {
    async query(sql) {
      if (sql.includes("FROM subjects")) return { rows: [{ name: "Maths" }, { name: "Akan's Literature" }] };
      if (sql.includes("organization_custom_remark_types")) return { rows: [{ id: 4, type_key: "custom:head's-remark", label: "Head's remark" }] };
      return { rows: [] };
    },
  };
  const extra = await report.extend(db, 63);
  const subjectColumn = Object.values(extra.columns).find((column) => column.label === "Akan's Literature");
  assert.match(subjectColumn.expression, /->> 'Akan''s Literature'/);
  assert.equal(extra.columns.remark_4.label, "Head's remark");
  assert.match(extra.columns.remark_4.expression, /->> 'custom:head''s-remark'/);
  assert.ok(extra.criteria.some((criterion) => criterion.key === "remark_4"));
});

test("a merit sheet is one term (the current one by default) and leaves out students who left", () => {
  for (const key of ["merit_ranking", "merit_subjects"]) {
    const report = getReport(key);
    const noTerm = buildQueries(report, { columns: ["student_name"], criteria: { class: [7] }, organizationId: 63 }).data.sql;
    assert.match(noTerm, /IN \(SELECT ct\.term_id FROM terms ct WHERE ct\.organization_id = \$1 AND \(COALESCE\(ct\.current_term, FALSE\) OR COALESCE\(ct\.current, FALSE\)\)\)/, key);
    const chosen = buildQueries(report, { columns: ["student_name"], criteria: { class: [7], term: [9] }, organizationId: 63 }).data.sql;
    assert.doesNotMatch(chosen, /FROM terms ct/, key);
    // A student who left counts only where they were enrolled in that class and term.
    assert.match(chosen, /COALESCE\(sl\.graduated, FALSE\)[\s\S]*esl\.class_id = ar\.class_id/, key);
  }
  // Other reports keep every term when none is chosen.
  assert.doesNotMatch(buildQueries(getReport("assessment_results"), { columns: ["student_name"], criteria: {}, organizationId: 63 }).data.sql, /FROM terms ct/);
});

test("the merit sheet has each subject's grade, a best-six aggregate and a numbered, surname-first list", async () => {
  const report = getReport("merit_ranking");
  for (const key of ["row_no", "name_surname_first", "aggregate", "best_six_total"]) assert.ok(report.columns[key], key);
  const sql = buildQueries(report, { columns: ["row_no", "name_surname_first", "aggregate", "best_six_total"], criteria: { class: [7], term: [9], totals: "overall" }, organizationId: 63 });
  assert.match(sql.data.sql, /ORDER BY sg\.core DESC, sg\.grade_number ASC NULLS LAST, sg\.total DESC NULLS LAST/);
  assert.match(sql.data.sql, /SUM\(ss\.grade_number\) FILTER \(WHERE ss\.pick <= 6\) AS aggregate/);
  // The row number and the aggregate are never summed in the totals row.
  assert.ok(!sql.summary.measured.some((m) => m.key === "row_no" || m.key === "aggregate"));
  const db = { async query(q) { return { rows: q.includes("FROM subjects") ? [{ name: "Mathematics" }] : [] }; } };
  const extra = await report.extend(db, 63);
  const grade = Object.values(extra.columns).find((column) => column.label === "Mathematics grade");
  assert.match(grade.expression, /m\.subject_grades ->> 'Mathematics'/);
  assert.equal(grade.heading, "Grade", "headed just Grade on the results and in exports");
  // "No" counts down the rows in the order shown.
  const byAggregate = buildQueries(report, { columns: ["row_no", "aggregate"], criteria: { class: [7], term: [9] }, organizationId: 63, sort: { key: "aggregate", dir: "asc" } });
  assert.match(byAggregate.data.sql, /ROW_NUMBER\(\) OVER \(ORDER BY m\.aggregate ASC NULLS LAST, m\.student_id ASC\) AS "row_no"/);
});

test("scheduled emails give each shared person only their own access, or no copy", async () => {
  const { runDueReportSchedules } = require("../controllers/reportBuilderController");
  const now = new Date("2026-11-04T08:30:00Z");
  const schedule = {
    report_id: 7, report_name: "Staff", report_type: "staff", columns_json: ["name", "email"], criteria_json: {}, branding_json: {},
    created_by: 1, owner_email: "owner@example.invalid", owner_first_name: "O", owner_role: "Manager", organization_id: 63,
    organization_name: "School", whatsapp_timezone: "UTC", frequency: "weekly", file_format: "csv", include_shared: true,
    weekdays: [0, 1, 2, 3, 4, 5, 6], weekday: now.getUTCDay(), day_of_week: now.getUTCDay(), days_of_week: [0, 1, 2, 3, 4, 5, 6],
    send_hour: 8, hour: 8, last_sent_on: null,
  };
  const db = {
    async query(sql) {
      if (sql.includes("FROM custom_report_schedules sch")) return { rows: [schedule] };
      if (sql.includes("FROM custom_report_shares sh")) {
        return { rows: [
          { user_id: 2, email: "allowed@example.invalid", role: "Manager" },
          { user_id: 3, email: "blocked@example.invalid", role: "Manager" },
          { user_id: 4, email: "no-report-builder@example.invalid", role: "Manager" },
        ] };
      }
      if (sql.includes("COUNT(*)")) return { rows: [{ total: 1 }] };
      if (/^\s*SELECT/i.test(sql)) return { rows: [{ name: "A", email: "a@x" }] };
      return { rows: [] };
    },
  };
  const sent = [];
  const summary = await runDueReportSchedules(db, {
    now,
    send: async (message) => { sent.push(message.to); },
    // Person 4 lost Report Builder: no copy, even though they can see staff.
    hasPermission: async (_db, identity, key) => (key === "reports_builder" ? identity.userId !== 4 : key === "manage_employees" && identity.userId !== 3),
  });
  assert.equal(summary.failed, 0);
  assert.deepEqual(sent.sort(), ["allowed@example.invalid", "owner@example.invalid"]);
});

test("a scheduled report stops when its owner loses Report Builder", async () => {
  const { runDueReportSchedules } = require("../controllers/reportBuilderController");
  const now = new Date("2026-11-04T08:30:00Z");
  const schedule = {
    report_id: 8, report_name: "Staff", report_type: "staff", columns_json: ["name"], criteria_json: {}, branding_json: {},
    created_by: 1, owner_email: "owner@example.invalid", owner_role: "Teacher", organization_id: 63, organization_name: "School",
    whatsapp_timezone: "UTC", frequency: "weekly", file_format: "csv", include_shared: false,
    weekdays: [0, 1, 2, 3, 4, 5, 6], weekday: now.getUTCDay(), day_of_week: now.getUTCDay(), days_of_week: [0, 1, 2, 3, 4, 5, 6],
    send_hour: 8, hour: 8, last_sent_on: null,
  };
  const errors = [];
  const db = {
    async query(sql, params) {
      if (sql.includes("FROM custom_report_schedules sch")) return { rows: [schedule] };
      if (sql.includes("last_error")) errors.push(params[2]);
      return { rows: [] };
    },
  };
  const sent = [];
  const summary = await runDueReportSchedules(db, { now, send: async (m) => { sent.push(m.to); }, hasPermission: async (_db, _who, key) => key !== "reports_builder" });
  assert.deepEqual(sent, []);
  assert.equal(summary.failed, 1);
  assert.match(String(errors[0]), /no longer has Report Builder/);
});

test("link columns open the record's page in Managira, only for people who may open it", () => {
  const links = Object.entries(REPORTS).flatMap(([name, report]) =>
    Object.entries(report.columns).filter(([, column]) => column.type === "link").map(([key, column]) => ({ name, key, column })));
  assert.ok(links.length >= 20, "most reports offer a link");
  for (const { name, key, column } of links) {
    assert.match(column.expression, /^CASE WHEN .+ IS NULL THEN NULL ELSE '\/(common|print)\//, `${name}.${key} builds a Managira path`);
  }
  assert.equal(REPORTS.students.columns.student_link.permission, "manage_students");
  assert.deepEqual(normalizeColumns(REPORTS.students, ["student_name", "student_link"], new Set(["manage_students", "feature:links"])), ["student_name", "student_link"]);
  assert.deepEqual(normalizeColumns(REPORTS.students, ["student_name", "student_link"], new Set(["mark_attendance", "feature:links"])), ["student_name"]);
  assert.deepEqual(normalizeColumns(REPORTS.students, ["student_name", "student_link"], new Set(["manage_students"])), ["student_name"], "only where released");
  for (const view of ["classes", "subjects_list", "assessment_list", "bills", "email_log"]) {
    assert.ok(FAMILIES.some((family) => family.views.includes(view)), `${view} is listed`);
  }
});

// Real database (the local copy), rolled back: "Can edit" lets the person save changes to the report;
// sharing, scheduling and deleting stay with its owner; a view-only share can't save.
(process.env.DB_CONNECTION_STRING ? test : test.skip)("a report shared with Can edit takes that person's changes; view-only can't", async () => {
  const { Client } = require("pg");
  const c = new Client({ connectionString: process.env.DB_CONNECTION_STRING, ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query("BEGIN");
    const hasColumn = (await c.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_report_shares' AND column_name = 'can_edit'")).rows.length;
    if (!hasColumn) await c.query("ALTER TABLE custom_report_shares ADD COLUMN can_edit BOOLEAN NOT NULL DEFAULT FALSE");
    const staff = (await c.query(`SELECT user_id FROM users WHERE organization_id = 63 AND removed_at IS NULL AND account_type::text IN ('Manager', 'Supervisor') ORDER BY account_type::text, user_id LIMIT 3`)).rows.map((r) => r.user_id);
    assert.equal(staff.length, 3);
    const [owner, editor, viewer] = staff;
    const controller = createReportBuilderController(c, { hasPermission: allowAll });
    const reply = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } });
    const as = (userId, extra = {}) => ({ session: { organizationId: 63, userId, userRole: "Manager" }, params: {}, body: {}, ...extra });

    let res = reply();
    await controller.save(as(owner, { body: { name: "Zz can edit", reportType: "students", columns: ["student_name"], criteria: {} } }), res);
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    const reportId = String(res.body.report.report_id);

    res = reply();
    await controller.updateShares(as(owner, { params: { reportId }, body: { userIds: [editor, viewer], editorIds: [editor] } }), res);
    assert.deepEqual(res.body.editorIds, [editor]);

    res = reply();
    await controller.sharing(as(owner, { params: { reportId } }), res);
    assert.deepEqual(res.body.editorIds, [editor]);

    // The editor saves a change to the same report; it stays the owner's.
    res = reply();
    await controller.update(as(editor, { params: { reportId }, body: { name: "Zz renamed", reportType: "students", columns: ["student_name", "student_id"], criteria: {} } }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.report.report_name, "Zz renamed");
    assert.equal(res.body.report.is_owner, false);
    assert.equal(res.body.report.can_edit, true);
    const row = (await c.query("SELECT created_by, columns_json FROM custom_report_definitions WHERE report_id = $1", [reportId])).rows[0];
    assert.equal(row.created_by, owner);
    assert.deepEqual(row.columns_json, ["student_name", "student_id"]);

    // A view-only share can't save, and nobody but the owner shares or deletes.
    res = reply();
    await controller.update(as(viewer, { params: { reportId }, body: { name: "Nope", reportType: "students", columns: ["student_name"], criteria: {} } }), res);
    assert.equal(res.statusCode, 404);
    for (const action of ["updateShares", "deleteSaved"]) {
      res = reply();
      await controller[action](as(editor, { params: { reportId }, body: { userIds: [] } }), res);
      assert.equal(res.statusCode, 404, action);
    }
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
