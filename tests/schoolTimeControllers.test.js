"use strict";

// Controllers, routes and server-rendered pages count a day in the SCHOOL's own time zone, not the
// server's, the browser's or UTC. Each case uses one instant and zones on either side of it:
//   2026-12-04T23:30:00Z is still Dec 4 in Accra and New York, and already Dec 5 in Auckland;
//   2026-12-05T02:30:00Z is still Dec 4 in New York.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ejs = require("ejs");

const skip = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "") ? false : "needs the local test database (:55432)";

const schoolTime = require("../utils/schoolTime");
const { todayKeyFor } = require("../utils/localDate");

const LATE = new Date("2026-12-04T23:30:00Z");
const NEXT = new Date("2026-12-05T02:30:00Z");

test("a request's today is the school's day, whatever the browser says", () => {
  const cookie = "mgr_tz=Pacific/Auckland";
  const at = (zone) => schoolTime.todayKey(zone, LATE);
  assert.equal(at("Africa/Accra"), "2026-12-04");
  assert.equal(at("America/New_York"), "2026-12-04");
  assert.equal(at("Pacific/Auckland"), "2026-12-05");
  assert.equal(schoolTime.todayKey("America/New_York", NEXT), "2026-12-04");
  // The request carries the school's zone; the cookie only counts when there is none.
  const withSchool = { headers: { cookie }, schoolTimeZone: "America/New_York" };
  const without = { headers: { cookie } };
  assert.notEqual(todayKeyFor(withSchool), undefined);
  assert.equal(require("../utils/localDate").timeZoneOf(withSchool), "America/New_York");
  assert.equal(require("../utils/localDate").timeZoneOf(without), "Pacific/Auckland");
});

test("birthdays are 'today' on the school's day (dashboard, class birthdays, Mira)", () => {
  const { mock } = require("node:test");
  const common = require("../controllers/commonController");
  const student = { student_id: 1, first_name: "Ama", last_name: "Mensah", class_name: "Grade 4", date_of_birth: new Date("2015-12-05T00:00:00Z") };
  const cardsFor = (zone) => common.buildUpcomingBirthdayCards([student], 7, {
    referenceDate: new Date(`${schoolTime.todayKey(zone, LATE)}T12:00:00Z`),
  });
  // At 23:30 UTC on Dec 4 it is Dec 5 in Auckland: the birthday is today there, tomorrow in Accra.
  assert.equal(cardsFor("Pacific/Auckland")[0].isToday, true);
  assert.equal(cardsFor("Africa/Accra")[0].daysUntil, 1);
  assert.equal(cardsFor("America/New_York")[0].daysUntil, 1);
  // The helper the controllers use builds that reference from the school's day.
  const timers = mock.timers;
  timers.enable({ apis: ["Date"], now: LATE.getTime() });
  try {
    schoolTime.forgetAll();
    assert.equal(common.schoolReferenceDate("Pacific/Auckland").toISOString(), "2026-12-05T12:00:00.000Z");
    assert.equal(common.schoolReferenceDate("America/New_York").toISOString(), "2026-12-04T12:00:00.000Z");
    assert.doesNotThrow(() => common.schoolReferenceDate(undefined));
  } finally { timers.reset(); }
});

test("Mira's events: days until an event count from the school's today, not the server's", () => {
  const { daysUntil, eventTiming } = require("../controllers/internalApiController");
  const eventDay = new Date(2026, 11, 5); // a date column arrives as the server's midnight
  assert.equal(daysUntil(eventDay, "2026-12-04"), 1);
  assert.equal(daysUntil(eventDay, "2026-12-05"), 0);
  assert.equal(eventTiming(eventDay, "2026-12-05"), "today", "Auckland already counts Dec 5 as today");
  assert.equal(eventTiming(eventDay, "2026-12-04"), "tomorrow");
  assert.equal(eventTiming("2026-12-03", "2026-12-04"), "yesterday");
  assert.equal(daysUntil(null, "2026-12-04"), null);
  assert.equal(daysUntil("nonsense", "2026-12-04"), null);
});

test("a student's bell reads the school's clock (birthday popup, 'opens in N days')", () => {
  const router = require("../routes/notificationsRoute");
  const accra = router.schoolWall("Africa/Accra", LATE);
  const auckland = router.schoolWall("Pacific/Auckland", LATE);
  assert.deepEqual([accra.getMonth(), accra.getDate()], [11, 4]);
  assert.deepEqual([auckland.getMonth(), auckland.getDate()], [11, 5]);
  assert.doesNotThrow(() => router.schoolWall("Not/AZone", LATE));
  assert.doesNotThrow(() => router.schoolWall(undefined, LATE));
  // A test closing at 23:30 UTC is a Dec 5 deadline in Auckland, Dec 4 in New York.
  assert.match(router.formatDateLabel(LATE, "Pacific/Auckland"), /Dec 5, 2026/);
  assert.match(router.formatDateLabel(LATE, "America/New_York"), /Dec 4, 2026/);
  assert.equal(router.formatDateLabel("nope", "UTC"), "");
});

test("scheduled report emails count the school's day and hour (not UTC, not WhatsApp's zone)", () => {
  const rb = require("../controllers/reportBuilderController");
  const row = (extra) => ({ frequency: "daily", send_hour: 8, last_sent_on: null, ...extra });
  const zoneOf = rb.shared.scheduleZoneOf;
  assert.equal(zoneOf({ organization_country: "GH" }), "Africa/Accra");
  assert.equal(zoneOf({ organization_country: "NZ", school_time_zone: "Pacific/Chatham" }), "Pacific/Chatham", "a saved zone wins");
  assert.equal(zoneOf({ organization_country: "", whatsapp_timezone: "Africa/Lagos" }), "Africa/Lagos", "a school with no country falls back to its WhatsApp zone");
  assert.equal(zoneOf({}), "UTC");
  const at = new Date("2026-12-04T19:30:00Z"); // 08:30 Dec 5 in Auckland, 19:30 Dec 4 in Accra
  assert.equal(rb._test.isScheduleDue(row(), at, zoneOf({ organization_country: "NZ" })), true);
  assert.equal(rb._test.isScheduleDue(row({ last_sent_on: "2026-12-05" }), at, zoneOf({ organization_country: "NZ" })), false, "already sent on the school's day");
  assert.equal(rb._test.isScheduleDue(row({ last_sent_on: "2026-12-04" }), at, zoneOf({ organization_country: "NZ" })), true, "yesterday's send does not count");
  assert.equal(rb.shared.localParts(at, zoneOf({ organization_country: "GH" })).isoDate, "2026-12-04");
  assert.equal(rb.shared.localParts(at, zoneOf({ organization_country: "NZ" })).isoDate, "2026-12-05");
});

test("a signed-up-at moment shows the school's day (the 'signed up yesterday' bug)", () => {
  const { formatDisplayDate } = require("../utils/organizationDisplayPreferences");
  const signedUp = new Date("2026-12-04T23:30:00Z");
  assert.equal(formatDisplayDate(signedUp, "dd_mm_yyyy", "Africa/Accra"), "04/12/2026");
  assert.equal(formatDisplayDate(signedUp, "mm_dd_yyyy", "America/New_York"), "12/04/2026");
  assert.equal(formatDisplayDate(signedUp, "dd_mm_yyyy", "Pacific/Auckland"), "05/12/2026");
  assert.equal(formatDisplayDate("2026-12-04", "dd_mm_yyyy", "Pacific/Auckland"), "04/12/2026", "a calendar day never moves");
});

test("the views read the school's zone: a moment is the school's day, a date column is left alone", () => {
  const sample = (zone, value) => ejs.render(
    "<%= locals.schoolTime ? schoolTime.formatDate(v, { month: 'short', day: 'numeric', year: 'numeric' }) : 'none' %>|<%= locals.schoolTime ? schoolTime.formatDateTime(v, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'none' %>",
    { v: value, schoolTime: zone ? schoolTime.forZone(zone) : undefined }
  );
  assert.equal(sample("Pacific/Auckland", LATE), "Dec 5, 2026|Dec 5, 12:30 PM");
  assert.equal(sample("America/New_York", LATE), "Dec 4, 2026|Dec 4, 6:30 PM");
  assert.equal(sample("Africa/Accra", LATE), "Dec 4, 2026|Dec 4, 11:30 PM");
  assert.equal(sample(null, LATE), "none|none", "no school: the page keeps its old fallback");
});

test("every changed template still compiles", () => {
  const views = [
    "guardian/reportDetails", "common/lessonNoteReview", "student/takeAssessment", "student/takeAssessmentNext", "print/portfolioTest",
    "finance/invoice", "finance/receipt", "common/manageRecords", "promotion/applyPromotion", "common/weeklyBriefing", "common/archivedStudents",
    "common/studentDetails", "common/studentDocumentForm", "common/documents", "stats/organizationStats", "common/assessment", "guardian/childList",
    "partials/testReview", "partials/website/site", "transportation/manage",
  ];
  for (const view of views) {
    const file = path.join(__dirname, "..", "views", `${view}.ejs`);
    assert.doesNotThrow(() => ejs.compile(fs.readFileSync(file, "utf8"), { filename: file }), view);
  }
});

test("no changed place still asks the server for 'today'", () => {
  const root = path.join(__dirname, "..");
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  // The school's own day replaced these (each used UTC or the database's CURRENT_DATE).
  const banned = [
    ["controllers/parentHubController.js", /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/],
    ["controllers/financeController.js", /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/],
    ["routes/finance/payments.js", /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/],
    ["routes/finance/families.js", /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/],
    ["controllers/commonController.js", /CURRENT_DATE/],
    ["controllers/printController.js", /CURRENT_DATE/],
    ["controllers/financeController.js", /CURRENT_DATE/],
    ["controllers/internalApiController.js", /CURRENT_DATE/],
  ];
  for (const [file, pattern] of banned) assert.doesNotMatch(read(file), pattern, `${file} still counts today on the server`);
});

test("a school's zone reaches the controllers' today (Kiritimati and Pago Pago are never on the same day)", { skip }, async () => {
  const db = require("../config/db");
  const has = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'time_zone'")).rowCount;
  if (!has) return; // the migration has not run on this database: the country's zone is used
  const org = (await db.query("SELECT organization_id, to_jsonb(o) ->> 'time_zone' AS zone FROM organizations o ORDER BY organization_id LIMIT 1")).rows[0];
  const id = Number(org.organization_id);
  try {
    schoolTime.forget(id);
    await db.query("UPDATE organizations SET time_zone = 'Pacific/Kiritimati' WHERE organization_id = $1", [id]);
    schoolTime.forget(id);
    assert.equal(await schoolTime.zoneOf(id), "Pacific/Kiritimati");
    const east = schoolTime.todayKey(id);
    await db.query("UPDATE organizations SET time_zone = 'Pacific/Pago_Pago' WHERE organization_id = $1", [id]);
    schoolTime.forget(id);
    assert.equal(await schoolTime.zoneOf(id), "Pacific/Pago_Pago");
    const west = schoolTime.todayKey(id);
    assert.notEqual(east, west, "25 hours apart: always different calendar days");
    // Mira's internal calls name only the school.
    const { schoolTodayOf } = require("../controllers/internalApiController");
    assert.equal(await schoolTodayOf(id), west);
    schoolTime.forget(id);
    await db.query("UPDATE organizations SET time_zone = 'Pacific/Kiritimati' WHERE organization_id = $1", [id]);
    assert.equal(await schoolTodayOf(id), east, "after Settings saves, forget() makes the new zone count at once");
  } finally {
    await db.query("UPDATE organizations SET time_zone = $2 WHERE organization_id = $1", [id, org.zone]);
    schoolTime.forget(id);
  }
});

test("an unknown school or a bad zone never throws", async () => {
  const { schoolTodayOf } = require("../controllers/internalApiController");
  assert.match(await schoolTodayOf(0), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(await schoolTodayOf("not a number"), /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotThrow(() => schoolTime.forZone("Nope/Nowhere").formatDateTime(LATE));
  assert.equal(schoolTime.forZone("Nope/Nowhere").formatDate("garbage"), "");
});
