"use strict";
// School statistics over the years (Mira read tool): the same figures as Reports › School stats › Over the years
// (utils/schoolTrends.js forYears), for the school years asked for. Same door as the page (Manage Records, feature
// school_trends); a teacher sees only their own classes; money (PayGira Overview) only for people who hold it.
//
//   get_school_trends   students enrolled, attendance, average score and pass rate, students per staff member, and
//                       billed / collected / overdue, by school year, month, grade level or class. The change from one
//                       year to the next comes worked out (changes[]), so nobody has to subtract.
const { ReadError, needAny, classesInReach, isDriver } = require("./index");

const MEASURES = ["students", "attendance", "scores", "staff", "money"];

const text = (value, suffix = "") => (value === null || value === undefined ? null : `${value}${suffix}`);

module.exports = {
  get_school_trends: {
    async run(db, actor, q) {
      if (isDriver(actor)) throw new ReadError("PERMISSION_DENIED", "Statistics aren't part of a driver's pages.");
      await needAny(db, actor, ["manage_records"], "Manage Records");
      if (!require("../shards/features").isOn("school_trends", { organizationId: actor.organizationId })) {
        throw new ReadError("PLAN_FEATURE_OFF", "Comparing school years isn't turned on for this school yet.");
      }
      const trends = require("../schoolTrends");
      const wanted = String(q.measures || "").split(",").map((m) => m.trim().toLowerCase()).filter((m) => MEASURES.includes(m));
      const measures = wanted.length ? wanted : ["students", "attendance", "scores", "staff"];
      const reach = await classesInReach(db, actor);
      const moneyAllowed = !reach && (await trends.canSeeMoney(db, actor));
      if (measures.includes("money") && !moneyAllowed) {
        throw new ReadError("PERMISSION_DENIED", "You need the PayGira Overview permission to see billed and collected money over the years.");
      }
      const by = q.by === "class" ? "class" : q.by === "grade" ? "grade" : null;
      const yearsArg = String(q.years || "").trim();
      const count = /^\d{1,2}$/.test(yearsArg) ? Number(yearsArg) : null;
      const labels = yearsArg && count === null ? yearsArg.split(",").map((s) => s.trim()).filter(Boolean) : null;
      const v = await trends.forYears(db, { organizationId: actor.organizationId, count, yearLabels: labels, scope: reach, money: measures.includes("money") });
      const attendanceOn = v.attendanceOn;

      const years = v.years.map((y) => ({
        school_year: y.label,
        current: y.current,
        ...(measures.includes("students") ? { students_enrolled: y.has.enrollment ? y.students : null } : {}),
        ...(measures.includes("attendance") && attendanceOn ? { attendance_rate_percent: y.has.attendance ? y.attendance_rate : null, attendance_marks: y.has.attendance ? y.marked : 0 } : {}),
        ...(measures.includes("scores") ? { average_score_percent: y.has.scores ? y.average : null, pass_rate_percent: y.has.scores ? y.pass_rate : null, subject_results: y.results } : {}),
      }));
      if (measures.includes("staff") && !reach) {
        v.staff.forEach((s, i) => Object.assign(years[i], { staff: s.staff, students_per_staff_member: s.students_per_staff, staff_counted_from: s.source }));
      }
      const notes = [];
      const none = (label, test, what) => { const gone = v.years.filter((y) => !test(y)).map((y) => y.label); if (gone.length) notes.push(`${what} ${gone.join(", ")}.`); };
      if (measures.includes("students")) none("students", (y) => y.has.enrollment, "No students are enrolled in");
      if (measures.includes("attendance") && attendanceOn) none("attendance", (y) => y.has.attendance, "No attendance has been taken in");
      if (measures.includes("scores")) none("scores", (y) => y.has.scores, "No scores have been saved in");
      if (measures.includes("attendance") && !attendanceOn) notes.push("This school keeps attendance outside Managira, so there are no attendance figures.");
      if (measures.includes("staff") && reach) notes.push("Staff figures are school-wide and aren't shown for a teacher's own classes.");
      if (measures.includes("staff") && !reach) none("staff", (y) => v.staff.find((s) => s.year_id === y.year_id && s.students_per_staff !== null), "Staff isn't recorded for");

      const labelOf = new Map(v.years.map((y) => [y.year_id, y.label]));
      const data = { years, changes: trends.changes(v).filter((c) => (c.measure === "Attendance rate" ? measures.includes("attendance") && attendanceOn : c.measure === "Students enrolled" ? measures.includes("students") : measures.includes("scores"))), notes };
      if (measures.includes("attendance") && attendanceOn) {
        data.attendance_by_month = v.attendanceMonths.map((m) => ({ school_year: labelOf.get(m.year_id), month: m.month, attendance_rate_percent: m.attendance_rate, present_marks: m.present, all_marks: m.marked }));
      }
      if (by) {
        const rows = by === "class" ? v.byClass : v.byGrade;
        const nameOf = (r) => (by === "class" ? (v.classes.find((c) => c.class_id === r.class_id) || {}).name : r.group);
        data[`by_${by}`] = rows.map((r) => ({
          school_year: labelOf.get(r.year_id), [by === "class" ? "class" : "grade_level"]: nameOf(r),
          ...(measures.includes("students") ? { students_enrolled: r.students } : {}),
          ...(measures.includes("attendance") && attendanceOn ? { attendance_rate_percent: r.attendance_rate } : {}),
          ...(measures.includes("scores") ? { average_score_percent: r.average, pass_rate_percent: r.pass_rate } : {}),
        })).slice(0, 500);
      }
      if (v.money) {
        const fmt = (n) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency: v.money.currency }).format(n); } catch (_) { return String(n); } };
        data.money = {
          currency: v.money.currency,
          by_school_year: v.money.years.map((y) => ({ school_year: labelOf.get(y.year_id), billed: y.billed, billedText: fmt(y.billed), collected: y.collected, collectedText: fmt(y.collected), still_owed: y.outstanding, still_owedText: fmt(y.outstanding) })),
          overdue_as_of_today: { as_of: v.money.overdue.asOf, total: v.money.overdue.total, totalText: fmt(v.money.overdue.total), bills: v.money.overdue.bills, by_age: v.money.overdue.buckets.map((b) => ({ days_late: b.label, amount: b.amount, amountText: fmt(b.amount), bills: b.bills, students: b.students })) },
          billed_and_collected_by_month: v.money.years.flatMap((y) => y.months.map((m) => ({ school_year: labelOf.get(y.year_id), month: m.month, billed: m.billed, collected: m.collected }))).slice(0, 500),
        };
      }
      return {
        data,
        totals: { school_years: years.length, years: years.map((y) => y.school_year), pass_mark_percent: v.passMark },
        scope: { measures, by, teacherClassesOnly: !!reach, page: "/stats/organization?view=years" },
        truncated: false,
      };
    },
  },
};
