// A small test school with five school years of known data, for the "Over the years" tests (tests/schoolTrends.test.js)
// and for looking at the page. Everything is made from fixed numbers, and `expected` is worked out here in plain JS,
// so a test compares the page's figures with numbers it did not get from SQL. Local database only.
const crypto = require("crypto");

const NAME = "ZT trends test school";
const MONTHS = ["09", "10", "11"]; // attendance is marked in these months of each year that takes it
const CLASSES = ["Grade 1 - A", "Grade 1 - B", "Grade 2", "Kindergarten", "Art Club"];
// Students per class in each year, oldest first. Year 3 has a student who moves from A to B in term 2.
const PER_CLASS = [
  [4, 3, 2, 2, 1],
  [5, 3, 3, 2, 1],
  [5, 4, 3, 3, 0],
  [6, 4, 4, 3, 2],
  [6, 5, 4, 4, 2],
];
const ATTENDANCE_YEARS = [0, 2, 3, 4]; // year 1 never took attendance
const ATTENDANCE_CLASSES = [0, 1, 2]; // the others took none
const DAYS = [3, 10, 17, 24];

const day = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

function startYear() {
  const now = new Date();
  return now.getUTCMonth() + 1 >= 8 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

async function build(db) {
  const first = startYear() - 4;
  const org = (await db.query(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, organization_currency, plan_id)
     VALUES ($1, 'x', 'x', $2, 'x', 'USD', 3) RETURNING organization_id`, [NAME, `zt-trends-${Date.now()}@example.invalid`]
  )).rows[0].organization_id;
  const fx = { org, years: [], classes: [], users: {}, students: {}, expected: { years: [], classes: {}, attendance: {}, scores: {} } };

  const classIds = [];
  for (const name of CLASSES) classIds.push((await db.query("INSERT INTO classes (class_name, organization_id, dashboard_sort_order) VALUES ($1, $2, $3) RETURNING class_id", [name, org, classIds.length + 1])).rows[0].class_id);
  fx.classes = classIds;
  const subjects = [];
  for (let c = 0; c < classIds.length; c += 1) {
    const ids = [];
    for (const s of ["Math", "English"]) ids.push((await db.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [s, classIds[c], org])).rows[0].subject_id);
    subjects.push(ids);
  }
  // A pool of students for each class, as many as the biggest year needs.
  const pool = [];
  for (let c = 0; c < classIds.length; c += 1) {
    const need = Math.max(...PER_CLASS.map((row) => row[c])) + 1;
    const ids = [];
    for (let i = 0; i < need; i += 1) ids.push((await db.query("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ($1, $2, $3, $4) RETURNING student_id", [`ZT${c}`, `Pupil${i}`, classIds[c], org])).rows[0].student_id);
    pool.push(ids);
  }
  fx.pool = pool;

  let attendanceRows = 0;
  for (let y = 0; y < 5; y += 1) {
    const label = `${first + y}-${first + y + 1}`;
    const current = y === 4;
    const yearId = (await db.query("INSERT INTO school_years (year_label, current, organization_id) VALUES ($1, $2, $3) RETURNING id", [label, current, org])).rows[0].id;
    const termDefs = y === 3
      ? [["Term 1", day(first + y, 8, 15), day(first + y, 12, 20)], ["Term 2", day(first + y + 1, 1, 5), day(first + y + 1, 6, 15)]]
      : [["Term 1", day(first + y, 8, 15), day(first + y + 1, 6, 15)]];
    const termIds = [];
    for (let t = 0; t < termDefs.length; t += 1) {
      const isCurrent = current && t === termDefs.length - 1;
      termIds.push((await db.query(
        `INSERT INTO terms (school_year_id, term_name, start_date, end_date, organization_id, current, current_term) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING term_id`,
        [yearId, termDefs[t][0], termDefs[t][1], termDefs[t][2], org, isCurrent]
      )).rows[0].term_id);
    }
    fx.years.push({ id: yearId, label, current, termIds, index: y });

    // Enrollment: every term lists the year's students; in year 3 a student moves from A to B for term 2.
    const placed = []; // per term: Map class index -> [student ids]
    for (let t = 0; t < termIds.length; t += 1) {
      const eid = (await db.query("INSERT INTO enrollments (school_year_id, term_id, organization_id) VALUES ($1, $2, $3) RETURNING enrollment_id", [yearId, termIds[t], org])).rows[0].enrollment_id;
      const byClass = new Map();
      for (let c = 0; c < classIds.length; c += 1) {
        let ids = pool[c].slice(0, PER_CLASS[y][c]);
        if (y === 3 && c === 0 && t === 1) ids = ids.slice(1); // the first student leaves A ...
        if (y === 3 && c === 1 && t === 1) ids = [pool[0][0], ...ids]; // ... and joins B
        byClass.set(c, ids);
        for (const sid of ids) await db.query("INSERT INTO enrolled_students (enrollment_id, student_id, class_id) VALUES ($1, $2, $3)", [eid, sid, classIds[c]]);
      }
      placed.push(byClass);
    }
    const everyone = new Set();
    const perClass = {};
    for (let c = 0; c < classIds.length; c += 1) {
      const set = new Set();
      placed.forEach((byClass) => byClass.get(c).forEach((sid) => { set.add(sid); everyone.add(sid); }));
      perClass[c] = set.size;
    }
    const entry = { year: label, students: everyone.size, perClass, present: 0, marked: 0, results: 0, passed: 0, sum: 0, months: {}, classAtt: {}, classScore: {} };

    // Attendance: four days in each of three months, a fixed pattern of absences, only for classes that took it.
    if (ATTENDANCE_YEARS.includes(y)) {
      for (const c of ATTENDANCE_CLASSES) {
        const ids = placed[placed.length - 1].get(c);
        entry.classAtt[c] = { present: 0, marked: 0 };
        for (const m of MONTHS) {
          const calendarYear = first + y;
          for (const d of DAYS) {
            for (let i = 0; i < ids.length; i += 1) {
              const present = (i + d + y) % 5 !== 0;
              const status = present ? "Present" : "Absent";
              await db.query("INSERT INTO attendance_records (student_id, class_id, date, status, organization_id, term_id) VALUES ($1, $2, $3, $4, $5, $6)", [ids[i], classIds[c], day(calendarYear, m, d), status, org, termIds[0]]);
              attendanceRows += 1;
              entry.marked += 1; entry.classAtt[c].marked += 1;
              const key = `${calendarYear}-${m}`;
              entry.months[key] = entry.months[key] || { present: 0, marked: 0 };
              entry.months[key].marked += 1;
              if (present) { entry.present += 1; entry.classAtt[c].present += 1; entry.months[key].present += 1; }
            }
          }
        }
      }
    }

    // Scores: each student has a percentage in two subjects for each term; one is typed above 100 (counts as 100).
    if (y !== 0 || true) {
      for (let t = 0; t < termIds.length; t += 1) {
        for (let c = 0; c < classIds.length; c += 1) {
          if (c === 4 && y < 2) continue; // no scores for the art club in the first two years
          const ids = placed[t].get(c);
          for (let s = 0; s < 2; s += 1) {
            const a = (await db.query(
              `INSERT INTO assessments (class_id, subject_id, title, organization_id, term_id, max_score) VALUES ($1, $2, $3, $4, $5, 100) RETURNING assessment_id`,
              [classIds[c], subjects[c][s], `ZT test ${y}-${t}-${c}-${s}`, org, termIds[t]]
            )).rows[0].assessment_id;
            for (let i = 0; i < ids.length; i += 1) {
              let pct = 40 + ((i * 7 + y * 5 + s * 11 + t * 3 + c) % 55);
              if (y === 4 && c === 0 && s === 0 && i === 0) pct = 120;
              const counted = Math.min(pct, 100);
              await db.query(
                `INSERT INTO assessment_results (assessment_id, student_id, class_id, term_id, subject_id, organization_id, score, total_percentage) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [a, ids[i], classIds[c], termIds[t], subjects[c][s], org, pct, pct]
              );
              entry.results += 1; entry.sum += counted; if (counted >= 50) entry.passed += 1;
              const cs = (entry.classScore[c] = entry.classScore[c] || { results: 0, sum: 0, passed: 0 });
              cs.results += 1; cs.sum += counted; if (counted >= 50) cs.passed += 1;
            }
          }
        }
      }
    }
    fx.expected.years.push(entry);
  }

  // Staff: two teachers, a manager, a manager without Finance, a driver and a teacher on hold.
  const user = async (key, type, extra = {}) => {
    const id = (await db.query(
      `INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password, on_hold)
       VALUES ($1, $2, 'Staff', $3, $4, $3, 'x', $5) RETURNING user_id`,
      [org, `ZT${key}`, `zt-${key}-${org}@example.invalid`, type, !!extra.hold]
    )).rows[0].user_id;
    fx.users[key] = id;
    return id;
  };
  await user("manager", "Manager"); await user("nofinance", "Manager"); await user("teacher", "Teacher"); await user("teacher2", "Teacher");
  await user("driver", "Driver"); await user("held", "Teacher", { hold: true });
  await db.query("INSERT INTO user_classes (user_id, class_id, main) VALUES ($1, $2, TRUE)", [fx.users.teacher, classIds[0]]);
  fx.expected.activeStaffNow = 4; // manager, nofinance, teacher, teacher2 (not the driver, not the one on hold)

  const pm = require("../../middleware/permissionMiddleware");
  await pm.ensurePermissionsSchema(db);
  const all = [...pm.PERMISSION_OPTIONS.filter((o) => !o.retired).map((o) => o.key), pm.PERMISSIONS_SAVED_KEY];
  for (const key of all) await db.query("INSERT INTO user_permissions (user_id, organization_id, permission_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [fx.users.manager, org, key]);
  for (const who of ["nofinance", "teacher"]) {
    for (const key of ["manage_records", pm.PERMISSIONS_SAVED_KEY]) await db.query("INSERT INTO user_permissions (user_id, organization_id, permission_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [fx.users[who], org, key]);
  }
  fx.attendanceRows = attendanceRows;
  return fx;
}

// Money for the last two years: one-time bills (some paid, one refunded), a repeating bill, bills overdue by age.
async function buildMoney(db, fx) {
  const org = fx.org;
  const [yPrev, yNow] = [fx.years[3], fx.years[4]];
  const kids = fx.pool[0].slice(0, 4);
  const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const bill = async (year, title, type, due, extra = {}) => (await db.query(
    `INSERT INTO finance_bills (organization_id, title, amount, bill_type, school_year_id, term_id, due_date, status, recurrence, recurrence_end_date, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING bill_id`,
    [org, title, extra.amount || 100, type, year.id, year.termIds[0], due, extra.status || "active", extra.recurrence || null, extra.end || null, extra.created || due]
  )).rows[0].bill_id;
  const assign = async (billId, studentId, amount, paid, status, late = 0) => (await db.query(
    `INSERT INTO finance_bill_assignments (bill_id, organization_id, student_id, amount, amount_paid, late_fee_applied, status) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING assignment_id`,
    [billId, org, studentId, amount, paid, late, status]
  )).rows[0].assignment_id;
  const pay = async (billId, assignmentId, studentId, amount, when, refund = false, occurrence = null) => db.query(
    `INSERT INTO finance_payments (organization_id, assignment_id, bill_id, student_id, amount, method, received_at, is_refund, occurrence_date) VALUES ($1, $2, $3, $4, $5, 'cash', $6, $7, $8)`,
    [org, assignmentId, billId, studentId, amount, when, refund, occurrence]
  );
  const m = fx.money = { paid: {}, billed: {} };

  // Last year: 4 students owe 250 each, due in October; three pay in full in October and November, one pays 100 and is refunded 40.
  const yp = yPrev.label.slice(0, 4);
  const b1 = await bill(yPrev, "ZT tuition last year", "one_time", `${yp}-10-15`, { amount: 250 });
  const a = [];
  for (let i = 0; i < 4; i += 1) a.push(await assign(b1, kids[i], 250, 0, "pending"));
  await pay(b1, a[0], kids[0], 250, `${yp}-10-20 10:00`); await pay(b1, a[1], kids[1], 250, `${yp}-10-25 10:00`); await pay(b1, a[2], kids[2], 250, `${yp}-11-02 10:00`);
  await pay(b1, a[3], kids[3], 100, `${yp}-11-05 10:00`); await pay(b1, a[3], kids[3], -40, `${yp}-11-09 10:00`, true);
  for (let i = 0; i < 3; i += 1) await db.query("UPDATE finance_bill_assignments SET amount_paid = 250, status = 'paid' WHERE assignment_id = $1", [a[i]]);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = 60, status = 'partial' WHERE assignment_id = $1", [a[3]]);
  m.prev = { billed: 1000, collected: 810, oct: { billed: 1000, collected: 500 }, nov: { collected: 310 } };

  // This year: a one-time bill with a due date 50 days ago (two students, one pays), a repeating monthly bill,
  // and bills overdue by 10, 45, 75 and 120 days, plus a cancelled bill that must not count.
  const cy = yNow.label.slice(0, 4);
  const b2 = await bill(yNow, "ZT books this year", "one_time", iso(-50), { amount: 80, created: iso(-60) });
  const a5 = await assign(b2, kids[0], 80, 80, "paid"); const a6 = await assign(b2, kids[1], 80, 0, "overdue");
  await pay(b2, a5, kids[0], 80, `${iso(-40)} 09:00`);
  const rec = await bill(yNow, "ZT monthly bus", "recurring", `${cy}-09-01`, { amount: 30, recurrence: "monthly", end: `${cy}-12-31` });
  const r1 = await assign(rec, kids[0], 30, 0, "pending"); const r2 = await assign(rec, kids[1], 30, 0, "pending");
  await pay(rec, r1, kids[0], 30, `${cy}-09-03 09:00`, false, `${cy}-09-01`);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = 30 WHERE assignment_id = $1", [r1]);
  await db.query("UPDATE finance_bill_assignments SET amount_paid = 80 WHERE assignment_id = $1", [a5]);
  const overdueDays = [10, 45, 75, 120];
  const owed = [100, 200, 300, 400];
  for (let i = 0; i < 4; i += 1) {
    const b = await bill(yNow, `ZT overdue ${overdueDays[i]}`, "one_time", iso(-overdueDays[i]), { amount: owed[i] });
    await assign(b, kids[2], owed[i], 0, "overdue");
  }
  const cancelled = await bill(yNow, "ZT cancelled bill", "one_time", iso(-200), { amount: 999, status: "cancelled" });
  await assign(cancelled, kids[3], 999, 0, "cancelled");
  // (last year's partly paid bill still owes 190, long overdue)
  m.expectedOverdue = { "1-30": 100, "31-60": 200 + 80, "61-90": 300, "90+": 400 + 190 };
}

async function wipe(db, org) {
  const q = (sql) => db.query(sql, [org]).catch(() => {});
  await q("DELETE FROM finance_payments WHERE organization_id = $1");
  await q("DELETE FROM finance_bill_assignments WHERE organization_id = $1");
  await q("DELETE FROM finance_bills WHERE organization_id = $1");
  await q("DELETE FROM assessment_results WHERE organization_id = $1");
  await q("DELETE FROM assessments WHERE organization_id = $1");
  await q("DELETE FROM attendance_records WHERE organization_id = $1");
  await q("DELETE FROM enrolled_students WHERE enrollment_id IN (SELECT enrollment_id FROM enrollments WHERE organization_id = $1)");
  await q("DELETE FROM enrollments WHERE organization_id = $1");
  await q("DELETE FROM term_staff_history WHERE organization_id = $1");
  await q("DELETE FROM school_stats_monthly WHERE organization_id = $1");
  await q("DELETE FROM school_stats_class_year WHERE organization_id = $1");
  await q("DELETE FROM user_classes WHERE user_id IN (SELECT user_id FROM users WHERE organization_id = $1)");
  await q("DELETE FROM user_permissions WHERE organization_id = $1");
  await q("DELETE FROM users WHERE organization_id = $1");
  await q("DELETE FROM students WHERE organization_id = $1");
  await q("DELETE FROM subjects WHERE organization_id = $1");
  await q("DELETE FROM classes WHERE organization_id = $1");
  await q("DELETE FROM terms WHERE organization_id = $1");
  await q("DELETE FROM school_years WHERE organization_id = $1");
  await q("DELETE FROM organizations WHERE organization_id = $1");
}

async function session(db, fx, who, secret = "throwaway-load-test-secret") {
  const id = fx.users[who];
  const u = (await db.query("SELECT user_id, first_name, last_name, email, account_type::text AS account_type FROM users WHERE user_id = $1", [id])).rows[0];
  const sid = crypto.randomBytes(16).toString("hex");
  const sess = {
    cookie: { originalMaxAge: 86400000, expires: new Date(Date.now() + 86400000).toISOString(), httpOnly: true, path: "/" }, lastActivity: Date.now(),
    userId: id, user: u, userRole: u.account_type, accountType: u.account_type, firstName: u.first_name, lastName: u.last_name, userEmail: u.email, organizationId: fx.org, organizationName: NAME,
  };
  await db.query("INSERT INTO user_sessions (sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sid, JSON.stringify(sess)]);
  const sig = crypto.createHmac("sha256", secret).update(sid).digest("base64").replace(/=+$/, "");
  return { sid, value: `s:${sid}.${sig}`, header: `connect.sid=${encodeURIComponent(`s:${sid}.${sig}`)}` };
}

module.exports = { build, buildMoney, wipe, session, NAME, CLASSES, PER_CLASS, startYear };
