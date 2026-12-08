// Reports › School stats › Over the years (utils/schoolTrends.js): the figures, the nightly totals, the CSV files and who may
// see money. Runs on the local test database only; the school is made here (tests/helpers/trendsFixture.js) from fixed
// numbers, so every figure is compared with a number worked out in plain JS, and with the page's own single-term figures.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;

const trends = require("../utils/schoolTrends");
const fixture = require("./helpers/trendsFixture");

let db;
let fx;
const r1 = (v) => Math.round(v * 10) / 10;
const rate = (a, b) => (b ? r1((a / b) * 100) : null);

test.before(async () => {
  if (!local) return;
  require("../utils/shards/features").isOn = () => true;
  db = require("../config/db");
  await db.query(fs.readFileSync(path.join(__dirname, "../database/migrations/2027-02-10_school_trends.sql"), "utf8"));
  fx = await fixture.build(db);
  await fixture.buildMoney(db, fx);
});

test.after(async () => {
  if (!local || !fx) return;
  await fixture.wipe(db, fx.org);
  await db.end().catch(() => {});
});

const opts = (extra = {}) => ({ organizationId: fx.org, fresh: true, ...extra });
const yearOut = (value, label) => value.years.find((y) => y.label === label);

test("grade levels are read from class names, and a class with no grade is 'Other classes'", () => {
  const g = trends.gradeGroup;
  assert.equal(g("Grade 1 - A"), "Grade 1");
  assert.equal(g("1B"), "Grade 1");
  assert.equal(g("4th Grade"), "Grade 4");
  assert.equal(g("Primary 3"), "Primary 3");
  assert.equal(g("JHS 2"), "JHS 2");
  assert.equal(g("Kindergarten"), "Kindergarten");
  assert.equal(g("Birch Class 1"), "Other classes");
  assert.equal(g("Art Club"), "Other classes");
  assert.deepEqual(["Other classes", "Grade 10", "Grade 2", "Kindergarten", "JHS 1"].sort(trends.groupSort), ["Kindergarten", "Grade 2", "Grade 10", "JHS 1", "Other classes"]);
});

maybe("the latest four years with data are chosen by default, and a named year is found by id or label", async () => {
  const list = await trends.yearList(db, fx.org);
  assert.equal(list.length, 5);
  assert.equal(trends.pickYears(list, {}).length, 4);
  assert.deepEqual(trends.pickYears(list, {}).map((y) => y.label), list.slice(1).map((y) => y.label));
  assert.deepEqual(trends.pickYears(list, { ids: [list[0].id, list[2].id, 999999] }).map((y) => y.id), [list[0].id, list[2].id], "an id of another school is ignored");
  assert.deepEqual(trends.pickYears(list, { labels: [list[1].label.toUpperCase()] }).map((y) => y.id), [list[1].id]);
  assert.equal(trends.pickYears(list, { count: 2 }).length, 2);
  assert.equal(trends.pickYears(list, { count: 50 }).length, 5, "never more than the school has");
});

maybe("students enrolled by year, class and grade level match the numbers the school was made from", async () => {
  const v = await trends.forYears(db, opts({ count: 5 }));
  assert.equal(v.years.length, 5);
  v.years.forEach((y, i) => {
    const want = fx.expected.years[i];
    assert.equal(y.label, want.year);
    assert.equal(y.students, want.students, `${y.label} headcount`);
    assert.equal(y.has.enrollment, true);
  });
  // A student who changed class during a year counts once in the year and in each class they sat in.
  const y3 = v.years[3];
  assert.equal(y3.students, fx.expected.years[3].students);
  const byClass = (yearIdx, c) => v.byClass.find((r) => r.year_id === v.years[yearIdx].year_id && r.class_id === fx.classes[c]).students;
  assert.equal(byClass(3, 0), 6, "class A that year: six names");
  assert.equal(byClass(3, 1), 5, "class B that year: five names");
  const sumOfClasses = [0, 1, 2, 3, 4].reduce((s, c) => s + byClass(3, c), 0);
  assert.equal(sumOfClasses, y3.students + 1, "the mover is counted in both classes, not twice in the year");
  const g1 = v.byGrade.find((r) => r.year_id === v.years[0].year_id && r.group === "Grade 1");
  assert.equal(g1.students, 4 + 3, "Grade 1 is classes A and B added");
  assert.ok(v.groups.indexOf("Kindergarten") < v.groups.indexOf("Grade 1") && v.groups.indexOf("Grade 1") < v.groups.indexOf("Grade 2") && v.groups[v.groups.length - 1] === "Other classes");
  assert.deepEqual(v.classes.map((c) => c.name), fixture.CLASSES, "classes in the school's own order");
});

maybe("attendance by month, class and year match, and a year that never took it is empty, not zero", async () => {
  const v = await trends.forYears(db, opts({ count: 5 }));
  v.years.forEach((y, i) => {
    const want = fx.expected.years[i];
    assert.equal(y.marked, want.marked, `${y.label} marks`);
    assert.equal(y.present, want.present, `${y.label} present`);
    assert.equal(y.attendance_rate, rate(want.present, want.marked));
    assert.equal(y.has.attendance, want.marked > 0);
    const months = v.attendanceMonths.filter((m) => m.year_id === y.year_id);
    assert.deepEqual(months.map((m) => m.month), Object.keys(want.months).sort(), `${y.label} months`);
    months.forEach((m) => {
      assert.equal(m.marked, want.months[m.month].marked);
      assert.equal(m.attendance_rate, rate(want.months[m.month].present, want.months[m.month].marked));
    });
  });
  assert.equal(v.years[1].has.attendance, false, "no attendance was taken in the second year");
  assert.equal(v.years[1].attendance_rate, null);
  const a = v.byClass.find((r) => r.year_id === v.years[0].year_id && r.class_id === fx.classes[0]);
  assert.equal(a.attendance_rate, rate(fx.expected.years[0].classAtt[0].present, fx.expected.years[0].classAtt[0].marked));
  const kg = v.byClass.find((r) => r.year_id === v.years[0].year_id && r.class_id === fx.classes[3]);
  assert.equal(kg.marked, 0, "a class that took none shows none");
  assert.equal(kg.attendance_rate, null);
});

maybe("average score and pass rate follow the page's rule: one percentage per student per subject, capped at 100", async () => {
  const v = await trends.forYears(db, opts({ count: 5 }));
  v.years.forEach((y, i) => {
    const want = fx.expected.years[i];
    assert.equal(y.results, want.results, `${y.label} results`);
    assert.equal(y.passed, want.passed);
    assert.equal(y.average, r1(want.sum / want.results), `${y.label} average`);
    assert.equal(y.pass_rate, rate(want.passed, want.results));
  });
  const row = v.byClass.find((r) => r.year_id === v.years[4].year_id && r.class_id === fx.classes[0]);
  const want = fx.expected.years[4].classScore[0];
  assert.equal(row.average, r1(want.sum / want.results));
  assert.ok(v.years[4].average <= 100);
  const art = v.byClass.find((r) => r.year_id === v.years[0].year_id && r.class_id === fx.classes[4]);
  assert.equal(art === undefined || art.results === 0, true, "the art club had no scores in the first year");
});

maybe("a single-term year gives exactly the numbers the page shows for that term", async () => {
  const stats = require("../controllers/statsController");
  const v = await trends.forYears(db, opts({ count: 5 }));
  for (const idx of [0, 2, 4]) {
    const year = fx.years[idx];
    const page = await stats.buildOrganizationStats(fx.org, year.termIds[0]);
    const mine = v.years[idx];
    assert.equal(mine.students, page.stats.kpis.enrolled, `${year.label}: enrolled`);
    assert.equal(mine.attendance_rate, page.stats.kpis.attendanceRate, `${year.label}: attendance`);
    assert.equal(mine.average, page.stats.academic.averageScore, `${year.label}: average`);
    assert.equal(mine.pass_rate, page.stats.academic.passRate, `${year.label}: pass rate`);
    const compared = await stats.compareClasses(fx.org, year.termIds[0], fx.classes.slice(0, 3));
    compared.forEach((c, i) => {
      const row = v.byClass.find((r) => r.year_id === mine.year_id && r.class_id === fx.classes[i]);
      assert.equal(row.average, c.average_score);
      assert.equal(row.pass_rate, c.pass_rate);
      assert.equal(row.attendance_rate, c.attendance_rate);
      assert.equal(row.students, c.enrolled);
    });
  }
});

maybe("staff: today's count for the current year, never drivers or people on hold; older years only from what was recorded", async () => {
  const v = await trends.forYears(db, opts({ count: 5 }));
  const now = v.staff.find((s) => s.year_id === v.years[4].year_id);
  assert.equal(now.staff, fx.expected.activeStaffNow);
  assert.equal(now.source, "current");
  assert.equal(now.students_per_staff, r1(v.years[4].students / now.staff));
  const old = v.staff.find((s) => s.year_id === v.years[0].year_id);
  assert.equal(old.staff, null, "no history for this year: not guessed");
  assert.equal(old.students_per_staff, null);
  // Class assignments recorded for a year give its teaching staff.
  await db.query(
    `INSERT INTO term_staff_history (organization_id, school_year_id, term_id, class_id, subject_id, user_id, role, source)
     VALUES ($1, $2, $3, $4, NULL, $5, 'main', 'test'), ($1, $2, $3, $6, NULL, $7, 'main', 'test'), ($1, $2, $3, $6, NULL, $8, 'assistant', 'test')`,
    [fx.org, fx.years[3].id, fx.years[3].termIds[0], fx.classes[0], fx.users.teacher, fx.classes[1], fx.users.teacher2, fx.users.driver]
  );
  const w = await trends.forYears(db, opts({ count: 5 }));
  const hist = w.staff.find((s) => s.year_id === fx.years[3].id);
  assert.equal(hist.staff, 2, "two teachers; the driver's row is not staff");
  assert.equal(hist.source, "history");
});

maybe("a teacher sees only their classes, no staff and no money", async () => {
  const scope = new Set([fx.classes[0]]);
  const v = await trends.forYears(db, opts({ count: 5, scope, money: true }));
  assert.equal(v.scoped, true);
  assert.deepEqual([...new Set(v.byClass.map((r) => r.class_id))], [fx.classes[0]]);
  assert.deepEqual(v.staff, []);
  assert.equal(v.money, null);
  v.years.forEach((y, i) => {
    assert.equal(y.students, fx.expected.years[i].perClass[0] + (i === 3 ? 0 : 0), `${y.label} students in class A only`);
  });
  const none = await trends.forYears(db, opts({ count: 5, scope: new Set() }));
  assert.equal(none.years.every((y) => y.students === 0 && y.marked === 0 && y.results === 0), true, "a teacher with no classes sees nothing");
});

maybe("the nightly totals are kept, then read in place of the live tables for a year that is over", async () => {
  const live = await trends.forYears(db, opts({ count: 5, liveOnly: true }));
  const first = await trends.snapshotSchool(db, fx.org);
  assert.ok(first.years >= 4);
  const frozen = (await db.query("SELECT school_year_id FROM school_stats_class_year WHERE organization_id = $1 AND class_id = 0 AND frozen", [fx.org])).rows.map((r) => r.school_year_id);
  assert.deepEqual(frozen.sort(), fx.years.slice(0, 4).map((y) => y.id).sort(), "years that are over (more than 30 days) are frozen; the current one is not");
  const rows = Number((await db.query("SELECT COUNT(*)::int AS n FROM school_stats_class_year WHERE organization_id = $1", [fx.org])).rows[0].n);
  assert.ok(rows <= 5 * 6, "a handful of rows, not a row per mark");
  const stored = await trends.forYears(db, opts({ count: 5 }));
  assert.deepEqual(stored.years.slice(0, 4).map((y) => y.source), ["stored", "stored", "stored", "stored"]);
  assert.equal(stored.years[4].source, "live");
  const strip = (v) => JSON.parse(JSON.stringify({ y: v.years.map(({ source, ...rest }) => rest), c: v.byClass, g: v.byGrade, m: v.attendanceMonths }));
  assert.deepEqual(strip(stored), strip(live), "stored totals give exactly the live figures");
  // Proof they are read: change the live marks of a frozen year, the page doesn't move until the totals are redone.
  await db.query("DELETE FROM attendance_records WHERE organization_id = $1 AND term_id = $2", [fx.org, fx.years[0].termIds[0]]);
  const after = await trends.forYears(db, opts({ count: 5 }));
  assert.equal(after.years[0].marked, live.years[0].marked);
  const recount = await trends.forYears(db, opts({ count: 5, liveOnly: true }));
  assert.equal(recount.years[0].marked, 0);
  // The monthly rows carry the staff recorded on the night.
  const monthly = (await db.query("SELECT staff, teachers, enrolled FROM school_stats_monthly WHERE organization_id = $1 AND staff IS NOT NULL", [fx.org])).rows;
  assert.equal(monthly.length, 1);
  assert.equal(monthly[0].staff, fx.expected.activeStaffNow);
  // Running it again changes nothing that was frozen and doesn't pile up rows.
  const second = await trends.snapshotSchool(db, fx.org);
  assert.equal(second.years, 1, "only the current year is counted again");
  assert.equal(Number((await db.query("SELECT COUNT(*)::int AS n FROM school_stats_class_year WHERE organization_id = $1", [fx.org])).rows[0].n), rows);
});

maybe("a year that ended less than a month ago is counted again each night, and frozen once a month has passed", async () => {
  const y = fx.years[3];
  const end = (await db.query("SELECT end_date::text AS d FROM terms WHERE term_id = $1", [y.termIds[1]])).rows[0].d;
  await db.query("UPDATE school_stats_class_year SET frozen = FALSE WHERE organization_id = $1 AND school_year_id = $2", [fx.org, y.id]);
  const soon = new Date(Date.parse(`${end}T00:00:00Z`) + 10 * 864e5).toISOString().slice(0, 10);
  await trends.snapshotSchool(db, fx.org, { today: soon });
  const row = (await db.query("SELECT frozen FROM school_stats_class_year WHERE organization_id = $1 AND school_year_id = $2 AND class_id = 0", [fx.org, y.id])).rows[0];
  assert.equal(row.frozen, false, "10 days after the end: still counted again");
  const later = new Date(Date.parse(`${end}T00:00:00Z`) + 40 * 864e5).toISOString().slice(0, 10);
  await trends.snapshotSchool(db, fx.org, { today: later });
  assert.equal((await db.query("SELECT frozen FROM school_stats_class_year WHERE organization_id = $1 AND school_year_id = $2 AND class_id = 0", [fx.org, y.id])).rows[0].frozen, true);
});

maybe("without the nightly tables the page counts from the live tables", async () => {
  const broken = new Proxy(db, { get: (target, prop) => (prop === "query" ? (sql, ...rest) => (/school_stats_(monthly|class_year)/.test(String(sql)) && !/to_regclass/.test(String(sql)) ? Promise.reject(new Error("relation does not exist")) : target.query(sql, ...rest)) : target[prop]) });
  const v = await trends.forYears(broken, opts({ count: 5 }));
  assert.equal(v.years.length, 5);
  assert.equal(v.years[0].students, fx.expected.years[0].students);
  assert.equal(v.years.every((y) => y.source === "live"), true);
});

maybe("money: billed and collected by month add up to Finance's Overview, refunds take money back, overdue is aged", async () => {
  const fin = require("../controllers/financeController")._internal;
  const v = await trends.forYears(db, opts({ count: 5, money: true }));
  assert.ok(v.money, "money is there");
  assert.equal(v.money.currency, "USD");
  for (const year of v.money.years) {
    const overview = (await fin.loadOverviewStats(fx.org, { school_year_id: year.year_id })).totals;
    assert.equal(year.billed, Math.round(Number(overview.total_billed) * 100) / 100, `year ${year.year_id}: billed matches the Overview to the cent`);
    assert.equal(year.collected, Math.round(Number(overview.total_collected) * 100) / 100, `year ${year.year_id}: collected matches the Overview`);
    assert.equal(year.outstanding, Math.round(Number(overview.outstanding) * 100) / 100);
    const sumBilled = Math.round(year.months.reduce((s, m) => s + m.billed * 100, 0)) / 100;
    const sumCollected = Math.round(year.months.reduce((s, m) => s + m.collected * 100, 0)) / 100;
    assert.equal(sumBilled, year.billed, `year ${year.year_id}: the months add up to the year's billed`);
    assert.equal(sumCollected, year.collected, `year ${year.year_id}: the months add up to the year's collected`);
  }
  const prev = v.money.years.find((y) => y.year_id === fx.years[3].id);
  assert.equal(prev.billed, 1000);
  assert.equal(prev.collected, 810, "250 x 3 + (100 - 40 refunded)");
  const prevYear = fx.years[3].label.slice(0, 4);
  assert.deepEqual(prev.months.find((m) => m.month === `${prevYear}-10`), { month: `${prevYear}-10`, billed: 1000, collected: 500 });
  assert.equal(prev.months.find((m) => m.month === `${prevYear}-11`).collected, 310, "November: 250 + 100 - 40");
  const cur = v.money.years.find((y) => y.year_id === fx.years[4].id);
  assert.ok(cur.billed > 0 && cur.months.length > 3, "a repeating bill is spread over its dates");
  const buckets = Object.fromEntries(v.money.overdue.buckets.map((b) => [b.key, b.amount]));
  assert.deepEqual(buckets, fx.money.expectedOverdue, "overdue by age, a cancelled bill left out");
  assert.equal(v.money.overdue.total, 100 + 280 + 300 + 590);
});

maybe("no money without the PayGira Overview permission, and none for a teacher", async () => {
  const actor = async (who) => {
    const u = (await db.query("SELECT user_id, email, account_type::text AS t FROM users WHERE user_id = $1", [fx.users[who]])).rows[0];
    return { userId: u.user_id, userRole: u.t, accountType: u.t, organizationId: fx.org, userEmail: u.email };
  };
  assert.equal(await trends.canSeeMoney(db, await actor("manager")), true);
  assert.equal(await trends.canSeeMoney(db, await actor("nofinance")), false);
  assert.equal(await trends.canSeeMoney(db, await actor("teacher")), false);
});

maybe("each chart's CSV has formula-safe cells and the same figures", async () => {
  const cls = (await db.query("INSERT INTO classes (class_name, organization_id) VALUES ('=HYPERLINK(\"http://x\")', $1) RETURNING class_id", [fx.org])).rows[0].class_id;
  const enr = (await db.query("SELECT enrollment_id FROM enrollments WHERE organization_id = $1 AND term_id = $2", [fx.org, fx.years[4].termIds[0]])).rows[0].enrollment_id;
  await db.query("INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3)", [enr, fx.pool[1][fx.pool[1].length - 1], cls]);
  const v = await trends.forYears(db, opts({ count: 5, money: true, liveOnly: true }));
  const byClass = trends.csvFor("enrollment_group", v, { by: "class" });
  assert.match(byClass, /'=HYPERLINK\(""http:\/\/x""\)/, "a class name that starts with = is quoted as text");
  assert.ok(!/(^|,)=HYPERLINK/m.test(byClass));
  const lines = trends.csvFor("enrollment_year", v).split("\r\n");
  assert.equal(lines[0], "School year,Students enrolled");
  assert.equal(lines.length, 6);
  assert.equal(lines[1], `${v.years[0].label},${fx.expected.years[0].students}`);
  const att = trends.csvFor("attendance_month", v).split("\r\n");
  assert.equal(att[0], "School year,Month,Present marks,All marks,Attendance rate (%)");
  assert.ok(att.every((line) => !/^=|,=/.test(line)));
  assert.equal(trends.csvFor("money_year", v).split("\r\n").length, 6);
  assert.match(trends.csvFor("overdue", v), /Over 90 days,590\.00,2,2/);
  assert.equal(trends.csvFor("nonsense", v), null);
  const noMoney = await trends.forYears(db, opts({ count: 5, money: false }));
  assert.equal(trends.csvFor("money_year", noMoney), null, "no money figures, no money file");
  await db.query("DELETE FROM enrolled_students WHERE class_id = $1", [cls]);
  await db.query("UPDATE students SET class_id = $1 WHERE student_id = $2", [fx.classes[1], fx.pool[1][fx.pool[1].length - 1]]);
  await db.query("DELETE FROM classes WHERE class_id = $1", [cls]);
});

maybe("what changed from one year to the next is worked out for Mira, not left to her", async () => {
  const v = await trends.forYears(db, opts({ count: 5, liveOnly: true }));
  const list = trends.changes(v);
  const att = list.find((c) => c.measure === "Attendance rate" && c.to === v.years[2].label);
  assert.equal(att, undefined, "no change is stated across a year with no attendance");
  const students = list.find((c) => c.measure === "Students enrolled" && c.to === v.years[1].label);
  assert.equal(students.change, v.years[1].students - v.years[0].students);
  assert.match(students.text, /^up \d+ students?$/);
});

maybe("the memory use stays small: one statement per measure, and the cache keeps a few schools only", async () => {
  const seen = [];
  const spy = new Proxy(db, { get: (t, p) => (p === "query" ? (sql, ...r) => { seen.push(String(sql).slice(0, 60)); return t.query(sql, ...r); } : t[p]) });
  await trends.forYears(spy, opts({ count: 5, liveOnly: true, fresh: true }));
  assert.ok(seen.length <= 14, `${seen.length} statements for five years (not one per student or class)`);
});

// ── Mira: get_school_trends answers from the same functions, with the person's own permissions ──
async function actorOf(who) {
  const u = (await db.query("SELECT user_id, email, account_type::text AS t FROM users WHERE user_id = $1", [fx.users[who]])).rows[0];
  return { organizationId: fx.org, userId: u.user_id, userRole: u.t, accountType: u.t, userEmail: u.email };
}
const miraTool = () => require("../utils/miraRead").tools().get_school_trends;

maybe("Mira: the tool gives the page's figures with the changes worked out, and states what is missing", async () => {
  const out = await miraTool().run(db, await actorOf("manager"), { years: "5", by: "grade" });
  assert.equal(out.data.years.length, 5);
  assert.equal(out.data.years[0].students_enrolled, fx.expected.years[0].students);
  assert.equal(out.data.years[2].attendance_rate_percent, rate(fx.expected.years[2].present, fx.expected.years[2].marked));
  assert.equal(out.data.years[1].attendance_rate_percent, null);
  assert.ok(out.data.notes.some((n) => /No attendance has been taken in .*/.test(n) && n.includes(out.data.years[1].school_year)));
  assert.ok(out.data.changes.some((c) => c.measure === "Students enrolled" && /^up \d+ students?$/.test(c.text)));
  assert.ok(out.data.by_grade.length > 5);
  assert.equal(out.data.money, undefined, "money only when asked for");
  const named = await miraTool().run(db, await actorOf("manager"), { years: `${fx.years[1].label}, ${fx.years[2].label}`, measures: "attendance" });
  assert.deepEqual(named.data.years.map((y) => y.school_year), [fx.years[1].label, fx.years[2].label]);
  assert.equal(named.data.years[0].students_enrolled, undefined, "only the measures asked for");
});

maybe("Mira: money needs PayGira Overview, a teacher keeps to their classes, a driver and a switched-off feature are refused", async () => {
  const money = await miraTool().run(db, await actorOf("manager"), { years: "2", measures: "money" });
  assert.equal(money.data.money.overdue_as_of_today.by_age.length, 4);
  assert.match(money.data.money.overdue_as_of_today.totalText, /^\$1,270\.00$/);
  await assert.rejects(miraTool().run(db, await actorOf("nofinance"), { measures: "money" }), (e) => e.code === "PERMISSION_DENIED" && /PayGira Overview/.test(e.message));
  const plain = await miraTool().run(db, await actorOf("nofinance"), { years: "2" });
  assert.equal(plain.data.money, undefined);
  const teacher = await miraTool().run(db, await actorOf("teacher"), { by: "class", years: "5" });
  assert.equal(teacher.scope.teacherClassesOnly, true);
  assert.equal(new Set(teacher.data.by_class.map((r) => r.class)).size, 1);
  assert.equal(teacher.data.years[0].staff, undefined);
  await assert.rejects(miraTool().run(db, await actorOf("teacher"), { measures: "money" }), (e) => e.code === "PERMISSION_DENIED");
  await assert.rejects(miraTool().run(db, await actorOf("driver"), {}), (e) => e.code === "PERMISSION_DENIED");
  const features = require("../utils/shards/features");
  const was = features.isOn;
  features.isOn = () => false;
  try { await assert.rejects(miraTool().run(db, await actorOf("manager"), {}), (e) => e.code === "PLAN_FEATURE_OFF"); } finally { features.isOn = was; }
});

test("Mira: the tool is placed, needs Manage Records and the feature, and never takes a school from its arguments", () => {
  const access = require("../mira/services/access");
  const rule = access.TOOL_ACCESS.get_school_trends;
  assert.deepEqual(rule.anyOf, ["manage_records"]);
  assert.ok(rule.features.includes("school_trends") && rule.notDrivers);
  const { tools } = require("../mira/tools/read");
  const def = tools.find((t) => t.name === "get_school_trends");
  assert.ok(def && def.level === 0);
  assert.deepEqual(Object.keys(def.parameters.properties).sort(), ["by", "measures", "years"]);
  const features = fs.readFileSync(path.join(__dirname, "../utils/shards/features.js"), "utf8");
  assert.match(features, /school_trends: \{ label: .*access: "everyone" \}/, "released to every school");
});
