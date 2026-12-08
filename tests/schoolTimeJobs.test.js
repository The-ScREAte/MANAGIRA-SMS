// "Today" in jobs and utils is the SCHOOL's day (utils/schoolTime.js), not the server's UTC day or a browser's.
// Every case here fails with the old logic: the same instant is a different day in Accra, New York and
// Auckland, and 2026-12-04T23:30:00Z / 2026-12-05T02:30:00Z sit across midnight for them. Most cases need no
// database (a small fake answers the school lookup); the ones marked DB run on the local test database (:55432).
const test = require("node:test");
const assert = require("node:assert/strict");

const skip = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "") ? false : "needs the local test database (:55432)";

const schoolTime = require("../utils/schoolTime");

// A database that only knows schools: { id: { country, saved } }.
function fakeSchools(schools) {
  return {
    async query(sql, params) {
      if (/FROM organizations/.test(sql)) {
        const ids = Array.isArray(params[0]) ? params[0] : [params[0]];
        return { rows: ids.filter((id) => schools[id]).map((id) => ({ organization_id: id, country: schools[id].country, saved: schools[id].saved || null, has_column: true })) };
      }
      return { rows: [] };
    },
  };
}
const SCHOOLS = { 9101: { country: "GH" }, 9102: { country: "US" }, 9103: { country: "NZ" }, 9104: { country: "US", saved: "America/Los_Angeles" }, 9105: { country: "" } };

const NIGHT = Date.parse("2026-12-04T23:30:00Z"); // Dec 4 in Accra (23:30) and New York (18:30), Dec 5 in Auckland (12:30)
const AFTER = Date.parse("2026-12-05T02:30:00Z"); // Dec 5 in Accra, Dec 4 in New York (21:30)

async function prime(t) {
  schoolTime.forgetAll();
  await schoolTime.load(Object.keys(SCHOOLS).map(Number), fakeSchools(SCHOOLS));
  t.after(() => schoolTime.forgetAll());
}
const on = new WeakSet();
const at = (t, ms) => { if (on.has(t)) t.mock.timers.setTime(ms); else { t.mock.timers.enable({ apis: ["Date"], now: ms }); on.add(t); } };

test("dueNow.today: the school's day, not the server's", async (t) => {
  const dueNow = require("../utils/paygira/dueNow");
  at(t, AFTER);
  assert.equal(dueNow.today(), "2026-12-05", "with no school it is still the server's day");
  assert.equal(dueNow.today("America/New_York"), "2026-12-04");
  assert.equal(dueNow.today("Africa/Accra"), "2026-12-05");
  // a bill due Dec 4 is "due now" for a New York family at 21:30 on Dec 4, and one due Dec 5 is not
  const bill = (due) => ({ bill_type: "one_time", amount: 10, amount_paid: 0, late_fee_applied: 0, due_date: due });
  assert.equal(dueNow.dueNowOf(bill("2026-12-05"), dueNow.today("America/New_York")), 0);
  assert.equal(dueNow.dueNowOf(bill("2026-12-05"), dueNow.today("Africa/Accra")), 10);
});

test("transportBoarding.dayFrom: with no phone date the day is the school's", async (t) => {
  const { dayFrom } = require("../utils/transportBoarding");
  at(t, AFTER);
  assert.equal(dayFrom(undefined), "2026-12-05");
  assert.equal(dayFrom(undefined, "America/New_York"), "2026-12-04");
  assert.equal(dayFrom("", "Pacific/Auckland"), "2026-12-05");
  assert.equal(dayFrom("2026-12-04", "Africa/Accra"), "2026-12-04", "a phone's own date within a day or two is still honoured");
  assert.equal(dayFrom("1999-01-01", "America/New_York"), "2026-12-04", "a wild date falls back to the school's day");
});

test("placements.todayIso follows the school", async (t) => {
  await prime(t);
  const { todayIso } = require("../utils/placements");
  at(t, NIGHT);
  assert.equal(todayIso(9101), "2026-12-04"); // Accra
  assert.equal(todayIso(9103), "2026-12-05"); // Auckland (New Zealand)
  assert.equal(todayIso(9102), "2026-12-04"); // New York
  at(t, AFTER);
  assert.equal(todayIso(9102), "2026-12-04");
  assert.equal(todayIso(9101), "2026-12-05");
  assert.equal(todayIso(9104), "2026-12-04", "a saved zone (Los Angeles) beats the country's");
});

test("studentDocuments.present: expired / expires soon by the school's day", async (t) => {
  await prime(t);
  const { present } = require("../utils/studentDocuments");
  const row = (org, expires) => ({ document_id: 1, student_id: 2, organization_id: org, doc_type: "other", title: "t", expires_on: expires, shared_with: "staff" });
  at(t, AFTER); // Dec 5 02:30 UTC
  assert.equal(present(row(9102, "2026-12-04")).expired, false, "still Dec 4 in New York: not expired yet");
  assert.equal(present(row(9101, "2026-12-04")).expired, true, "Dec 5 in Accra: expired");
});

test("customForms.reminderWindow counts the school's days", () => {
  const { reminderWindow } = require("../utils/customForms");
  // due Dec 10: reminded from Dec 8 (two days before) until Dec 11 (three days late is the last catch-up day)
  assert.equal(reminderWindow("2026-12-10", "2026-12-07"), false);
  assert.equal(reminderWindow("2026-12-10", "2026-12-08"), true);
  assert.equal(reminderWindow("2026-12-10", "2026-12-10"), true);
  assert.equal(reminderWindow("2026-12-10", "2026-12-08") && !reminderWindow("2026-12-10", "2026-12-07"), true);
});

test("weeklyBriefing schedule: the school's zone is the default, a saved choice stays", () => {
  const { normalizeSchedule, DEFAULT_SCHEDULE } = require("../utils/weeklyBriefing");
  assert.equal(normalizeSchedule(undefined, "Africa/Accra").timeZone, "Africa/Accra");
  assert.equal(normalizeSchedule({ timeZone: "America/Chicago" }, "Africa/Accra").timeZone, "America/Chicago");
  assert.equal(normalizeSchedule({ timeZone: "Not/AZone" }, "Africa/Accra").timeZone, "Africa/Accra");
  assert.equal(normalizeSchedule(undefined, "junk").timeZone, DEFAULT_SCHEDULE.timeZone, "nothing usable: as before");
  assert.equal(normalizeSchedule(undefined).timeZone, DEFAULT_SCHEDULE.timeZone);
});

test("websiteView.schoolWallClock: events and registration use the school's day", async (t) => {
  const { schoolWallClock } = require("../utils/websiteView");
  at(t, NIGHT);
  const accra = schoolWallClock(null, "Africa/Accra");
  const auckland = schoolWallClock(null, "Pacific/Auckland");
  assert.deepEqual([accra.getFullYear(), accra.getMonth() + 1, accra.getDate(), accra.getHours()], [2026, 12, 4, 23]);
  assert.deepEqual([auckland.getFullYear(), auckland.getMonth() + 1, auckland.getDate(), auckland.getHours()], [2026, 12, 5, 12]);
  assert.equal(schoolWallClock(null, null), null, "no zone known: the caller's own now");
});

test("miraRead: a school's tools run on the school's day", async (t) => {
  await prime(t);
  const { reqFor } = require("../utils/miraRead");
  const { timeZoneOf, todayKeyFor } = require("../utils/localDate");
  at(t, AFTER);
  const nyc = reqFor({ userId: 1, organizationId: 9102 });
  assert.equal(timeZoneOf(nyc), "America/New_York");
  assert.equal(todayKeyFor(nyc), "2026-12-04");
  assert.equal(todayKeyFor(reqFor({ userId: 1, organizationId: 9101 })), "2026-12-05");
  // a school with no country yet is not forced onto UTC: the person's own zone (inTimeZone) stays
  const none = reqFor({ userId: 1, organizationId: 9105 });
  assert.equal(none.schoolTimeZone, undefined);
});

test("lessonNotes.todaySql names the school's zone", async (t) => {
  await prime(t);
  const { todaySql } = require("../utils/lessonNotes");
  assert.match(todaySql(9102), /AT TIME ZONE 'America\/New_York'/);
  assert.match(todaySql(9101), /AT TIME ZONE 'Africa\/Accra'/);
  assert.match(todaySql(424242), /AT TIME ZONE '(UTC|[A-Za-z_/]+)'/, "an unknown school gets a valid zone, never an error");
});

test("classActivities.sendActivityReminders: tomorrow is each school's own", async (t) => {
  await prime(t);
  const acts = require("../utils/classActivities");
  // The job runs at 16:00 UTC on Dec 4: Accra's tomorrow is Dec 5, Auckland's (already Dec 5, 05:00) is Dec 6.
  const claimed = [];
  const db = {
    async query(sql, params) {
      if (/SELECT student_id, remind_families, reminded_at FROM class_activities/.test(sql)) return { rows: [] };
      if (/FROM class_activities a/.test(sql)) {
        return { rows: [
          { activity_id: 1, organization_id: 9101, day: "2026-12-05" }, // Accra tomorrow
          { activity_id: 2, organization_id: 9103, day: "2026-12-05" }, // Auckland: that is its today
          { activity_id: 3, organization_id: 9103, day: "2026-12-06" }, // Auckland tomorrow
          { activity_id: 4, organization_id: 9102, day: "2026-12-05" }, // New York tomorrow
        ] };
      }
      if (/UPDATE class_activities SET reminded_at/.test(sql)) { claimed.push(params[0]); return { rows: [] }; }
      return fakeSchools(SCHOOLS).query(sql, params);
    },
  };
  await acts.sendActivityReminders(db, { today: new Date("2026-12-04T16:00:00Z") });
  assert.deepEqual(claimed.sort(), [1, 3, 4]);
});

test("notificationDigestService.getPolicy: a policy with no zone of its own follows the school", async (t) => {
  await prime(t);
  const { getPolicy } = require("../utils/notificationDigestService");
  const db = (zone, org) => ({
    async query(sql, params) {
      if (/FROM notification_policies/.test(sql)) return { rows: [{ organization_id: org, timezone: zone }] };
      return fakeSchools(SCHOOLS).query(sql, params);
    },
  });
  assert.equal((await getPolicy(db("UTC", 9101), 9101)).timezone, "Africa/Accra");
  assert.equal((await getPolicy(db("UTC", 9103), 9103)).timezone, "Pacific/Auckland");
  assert.equal((await getPolicy(db("America/Chicago", 9101), 9101)).timezone, "America/Chicago", "a zone someone set stays");
});

test("autopay.schoolDay and calendar zones", async (t) => {
  await prime(t);
  const autopay = require("../utils/paygira/autopay");
  at(t, AFTER);
  assert.equal(await autopay.schoolDay(9102), "2026-12-04");
  assert.equal(await autopay.schoolDay(9101), "2026-12-05");
  // when the turn-on moment is given, its day is the school's
  assert.equal(await autopay.schoolDay(9102, new Date("2026-12-05T02:30:00Z")), "2026-12-04");
});

test("never throws: a school that can't be read, junk ids", async (t) => {
  schoolTime.forgetAll();
  t.after(() => schoolTime.forgetAll());
  const broken = { async query() { throw new Error("database busy"); } };
  const dueNow = require("../utils/paygira/dueNow");
  const { dayFrom } = require("../utils/transportBoarding");
  assert.match(dueNow.today("not a zone"), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(dayFrom(undefined, "not a zone"), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(await schoolTime.today(777, undefined), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok((await schoolTime.entryFor(778, broken)).zone);
  const { present } = require("../utils/studentDocuments");
  assert.doesNotThrow(() => present({ document_id: 1, student_id: 1, organization_id: "x", doc_type: "other", title: "t", shared_with: "staff" }));
});

// ---- DB ---------------------------------------------------------------------------------------------

test("DB: customForms.currentPeriod carries the school's day", { skip }, async (t) => {
  const db = require("../config/db");
  const cf = require("../utils/customForms");
  const org = 1654;
  const before = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [org])).rows[0];
  t.after(async () => { await db.query("UPDATE organizations SET organization_country = $2 WHERE organization_id = $1", [org, before.organization_country]); schoolTime.forgetAll(); });
  const check = async (country, zone) => {
    await db.query("UPDATE organizations SET organization_country = $2 WHERE organization_id = $1", [org, country]);
    schoolTime.forget(org);
    const period = await cf.currentPeriod(db, org);
    assert.equal(period.day, schoolTime.todayKey(zone), `${country}: the period's day is ${zone}'s today`);
  };
  await check("GH", "Africa/Accra");
  await check("NZ", "Pacific/Auckland");
  await check("US", "America/New_York");
});

test("DB: weeklyBriefing.settingsFor defaults the briefing zone to the school's", { skip }, async (t) => {
  const db = require("../config/db");
  const briefing = require("../utils/weeklyBriefing");
  const org = 1654;
  const before = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [org])).rows[0];
  t.after(async () => { await db.query("UPDATE organizations SET organization_country = $2 WHERE organization_id = $1", [org, before.organization_country]); schoolTime.forgetAll(); });
  await db.query("UPDATE organizations SET organization_country = 'GH' WHERE organization_id = $1", [org]);
  schoolTime.forget(org);
  const saved = (await db.query("SELECT 1 FROM weekly_briefing_settings WHERE organization_id = $1 AND class_id = 0", [org]).catch(() => ({ rows: [{}] }))).rows.length;
  if (saved) return; // this school already chose its own briefing time: nothing to default
  const all = await briefing.settingsFor(db, org, { fresh: true });
  assert.equal(all.schedule.timeZone, "Africa/Accra");
});

test("DB: the late-fee and lesson-plan SQL with a zone parameter runs", { skip }, async () => {
  const pool = require("../config/db");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const billOptions = require("../utils/paygira/billOptions");
    const out = await billOptions.applyLateFees(client, 63, { notify: false });
    assert.ok(Number.isInteger(out.applied));
    const lessonNotes = require("../utils/lessonNotes");
    const r = await client.query(`SELECT ${lessonNotes.todaySql(63)} AS d`);
    assert.match(String(r.rows[0].d.toISOString ? r.rows[0].d.toISOString() : r.rows[0].d), /\d{4}-\d{2}-\d{2}/);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
});
