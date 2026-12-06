"use strict";

// A school's own time zone: the country table, how a school's zone is worked out, "today" for
// schools in different countries at the same instant, saving a country's zone, the one-time repair
// script and the request plumbing. Parts that need the database skip without the local test database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const skip = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "") ? false : "needs the local test database (:55432)";

const tz = require("../utils/countryTimeZones");
const schoolTime = require("../utils/schoolTime");
const localDate = require("../utils/localDate");

// ---------------------------------------------------------------------------------------------
// The country table

test("every country in the table has valid zones and its main zone first", () => {
  const all = tz.allCountries();
  assert.ok(all.length >= 240, "a table of every ISO country");
  let withZones = 0;
  for (const c of all) {
    assert.match(c.code, /^[A-Z]{2}$/);
    for (const zone of c.zones) assert.ok(tz.validZone(zone), `${c.code}: ${zone} is a zone this Node can format`);
    assert.equal(new Set(c.zones).size, c.zones.length, `${c.code}: no zone twice`);
    assert.equal(tz.defaultZoneFor(c.code), c.zones[0] || "UTC");
    if (c.zones.length) withZones += 1;
  }
  assert.ok(withZones >= 245);
});

test("the countries Managira has schools in get the right zones", () => {
  assert.equal(tz.defaultZoneFor("GH"), "Africa/Accra");
  assert.equal(tz.defaultZoneFor("NG"), "Africa/Lagos");
  assert.equal(tz.defaultZoneFor("KE"), "Africa/Nairobi");
  assert.equal(tz.defaultZoneFor("ZA"), "Africa/Johannesburg");
  assert.equal(tz.defaultZoneFor("GB"), "Europe/London");
  assert.equal(tz.defaultZoneFor("IN"), "Asia/Kolkata");
  assert.equal(tz.defaultZoneFor("US"), "America/New_York");
  assert.equal(tz.defaultZoneFor("Ghana"), "Africa/Accra", "a country's name works as well as its code");
  assert.equal(tz.defaultZoneFor("United States"), "America/New_York");
  assert.equal(tz.defaultZoneFor("gh"), "Africa/Accra");
});

test("countries with several zones list them, the main zone first", () => {
  const us = tz.zonesFor("US");
  assert.equal(us[0], "America/New_York");
  for (const z of ["America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Phoenix"]) assert.ok(us.includes(z), z);
  assert.ok(us.length >= 25);
  const expectFirst = { CA: "America/Toronto", BR: "America/Sao_Paulo", AU: "Australia/Sydney", RU: "Europe/Moscow", MX: "America/Mexico_City", ID: "Asia/Jakarta", CN: "Asia/Shanghai", AR: "America/Argentina/Buenos_Aires", KZ: "Asia/Almaty" };
  for (const [code, first] of Object.entries(expectFirst)) {
    assert.ok(tz.zonesFor(code).length > 1, `${code} has more than one zone`);
    assert.equal(tz.defaultZoneFor(code), first, code);
    assert.ok(!tz.isSingleZone(code));
  }
  assert.ok(tz.isSingleZone("GH") && tz.isSingleZone("NG") && tz.isSingleZone("KE"));
  assert.deepEqual(tz.zonesFor("GH"), ["Africa/Accra"]);
});

test("a copy of the list is returned, so callers cannot change the table", () => {
  const list = tz.zonesFor("US");
  list.length = 0;
  assert.ok(tz.zonesFor("US").length > 1);
});

test("a school's zone must be one of its country's zones to count as valid there", () => {
  assert.ok(tz.isZoneOfCountry("GH", "Africa/Accra"));
  assert.ok(!tz.isZoneOfCountry("GH", "America/New_York"));
  assert.ok(tz.isZoneOfCountry("US", "America/Chicago"));
  assert.ok(!tz.isZoneOfCountry("", "Africa/Accra"));
  assert.ok(!tz.isZoneOfCountry("GH", null));
});

test("validZone refuses junk and abbreviations", () => {
  for (const bad of [null, undefined, "", " ", "EST", "+05:00", "GMT+5", "Africa/Nowhere", "../etc/passwd", "Africa/Accra; DROP", 5, {}, [], "A".repeat(200), "Africa//Accra"]) {
    assert.equal(tz.validZone(bad), false, String(bad));
  }
  for (const good of ["UTC", "Africa/Accra", "America/Argentina/Buenos_Aires", "America/Indiana/Indianapolis", "Pacific/Kiritimati"]) assert.ok(tz.validZone(good), good);
});

test("zone labels read like 'Accra (GMT+0)' with the current offset", () => {
  assert.equal(tz.label("Africa/Accra"), "Accra (GMT+0)");
  assert.equal(tz.label("Asia/Kolkata"), "Kolkata (GMT+5:30)");
  assert.equal(tz.label("Asia/Kathmandu"), "Kathmandu (GMT+5:45)");
  assert.equal(tz.label("America/Argentina/Buenos_Aires"), "Buenos Aires (GMT-3)");
  assert.equal(tz.label("UTC"), "UTC (GMT+0)");
  assert.equal(tz.label("nonsense"), "");
  // Summer time moves the offset: New York is GMT-5 in winter and GMT-4 in summer.
  assert.equal(tz.label("America/New_York", new Date("2026-12-04T12:00:00Z")), "New York (GMT-5)");
  assert.equal(tz.label("America/New_York", new Date("2026-07-04T12:00:00Z")), "New York (GMT-4)");
  assert.deepEqual(tz.choicesFor("GH", new Date("2026-12-04T12:00:00Z")), [{ zone: "Africa/Accra", label: "Accra (GMT+0)" }]);
});

test("a blank or unknown country is UTC and says so, never an error", () => {
  for (const blank of ["", null, undefined, "  ", "ZZ", "Nowhere", 42, {}]) {
    assert.equal(tz.defaultZoneFor(blank), "UTC");
    assert.deepEqual(tz.zonesFor(blank), []);
    assert.equal(tz.normalizeCountry(blank), "");
    assert.equal(tz.isKnownCountry(blank), false);
  }
  assert.equal(tz.defaultZoneFor("BV"), "UTC", "a country with no zone of its own");
});

test("country names and codes are understood the way schools type them", () => {
  const cases = { Ghana: "GH", "united states": "US", USA: "US", "United States of America": "US", "Côte d'Ivoire": "CI", "Ivory Coast": "CI", "Congo (DR)": "CD", UK: "GB", "South Korea": "KR", "Czech Republic": "CZ", ng: "NG" };
  for (const [input, code] of Object.entries(cases)) assert.equal(tz.normalizeCountry(input), code, input);
});

test("date style follows the country (Ghana writes the day first, the United States the month first)", () => {
  assert.equal(tz.dateFormatFor("GH"), "dd_mm_yyyy");
  assert.equal(tz.dateFormatFor("NG"), "dd_mm_yyyy");
  assert.equal(tz.dateFormatFor("GB"), "dd_mm_yyyy");
  assert.equal(tz.dateFormatFor("US"), "mm_dd_yyyy");
  assert.equal(tz.dateFormatFor("PH"), "mm_dd_yyyy");
  assert.equal(tz.dateFormatFor("JP"), "yyyy_mm_dd");
  assert.equal(tz.dateFormatFor(""), "dd_mm_yyyy");
});

// ---------------------------------------------------------------------------------------------
// How a school's zone is worked out

test("resolution order: its saved zone, then its country's, then UTC", () => {
  assert.deepEqual(pick(schoolTime.resolve({ country: "GH", saved: "Africa/Accra" })), { zone: "Africa/Accra", source: "saved" });
  assert.deepEqual(pick(schoolTime.resolve({ country: "US", saved: "America/Chicago" })), { zone: "America/Chicago", source: "saved" });
  assert.deepEqual(pick(schoolTime.resolve({ country: "GH", saved: null })), { zone: "Africa/Accra", source: "country" });
  assert.deepEqual(pick(schoolTime.resolve({ country: "Ghana", saved: "" })), { zone: "Africa/Accra", source: "country" });
  assert.deepEqual(pick(schoolTime.resolve({ country: "GH", saved: "not/azone" })), { zone: "Africa/Accra", source: "country" }, "an invalid saved zone is ignored");
  assert.deepEqual(pick(schoolTime.resolve({ country: "", saved: null })), { zone: "UTC", source: "default" });
  assert.deepEqual(pick(schoolTime.resolve({})), { zone: "UTC", source: "default" });
  assert.deepEqual(pick(schoolTime.resolve()), { zone: "UTC", source: "default" });
  assert.deepEqual(pick(schoolTime.resolve({ country: "", saved: "Africa/Accra" })), { zone: "Africa/Accra", source: "saved" }, "a valid choice with no country is kept");
});
function pick(e) { return { zone: e.zone, source: e.source }; }

// ---------------------------------------------------------------------------------------------
// Same instant, different schools

test("the same instant is a different day for a Ghana school and a US school near midnight", () => {
  const lateInAccra = new Date("2026-12-04T23:30:00Z"); // 23:30 in Accra, 18:30 in New York, next morning in Auckland
  assert.equal(schoolTime.todayKey("Africa/Accra", lateInAccra), "2026-12-04");
  assert.equal(schoolTime.todayKey("America/New_York", lateInAccra), "2026-12-04");
  assert.equal(schoolTime.todayKey("Pacific/Auckland", lateInAccra), "2026-12-05");
  const afterMidnightInAccra = new Date("2026-12-05T00:30:00Z"); // Dec 5 in Accra, still the evening of Dec 4 in New York
  assert.equal(schoolTime.todayKey("Africa/Accra", afterMidnightInAccra), "2026-12-05");
  assert.equal(schoolTime.todayKey("America/New_York", afterMidnightInAccra), "2026-12-04");
  assert.equal(schoolTime.todayKey("America/Los_Angeles", afterMidnightInAccra), "2026-12-04");
  // The UTC date is what the old code used: it is wrong for a school behind UTC in the evening.
  const eveningInNewYork = new Date("2026-12-05T02:30:00Z");
  assert.equal(eveningInNewYork.toISOString().slice(0, 10), "2026-12-05");
  assert.equal(schoolTime.todayKey("America/New_York", eveningInNewYork), "2026-12-04");
});

test("'signed up yesterday' is not shown as today", () => {
  const signedUp = new Date("2026-12-04T23:30:00Z"); // Dec 4, 23:30 in Accra
  const viewedLater = new Date("2026-12-05T08:00:00Z"); // the next morning in Accra
  const days = (zone) => [schoolTime.todayKey(zone, signedUp), schoolTime.todayKey(zone, viewedLater)];
  const [signedDay, today] = days("Africa/Accra");
  assert.equal(signedDay, "2026-12-04");
  assert.equal(today, "2026-12-05");
  assert.notEqual(signedDay, today, "signed up the day before");
  assert.equal(schoolTime.formatDate("Africa/Accra", signedUp, { format: "dd_mm_yyyy" }), "04/12/2026");
  assert.equal(schoolTime.formatDate("Pacific/Auckland", signedUp, { format: "dd_mm_yyyy" }), "05/12/2026");
  assert.equal(schoolTime.formatDate("America/New_York", signedUp, { format: "mm_dd_yyyy" }), "12/04/2026");
});

test("parts, bounds and day arithmetic follow the school's zone", () => {
  const at = new Date("2026-12-04T23:30:00Z");
  const accra = schoolTime.parts("Africa/Accra", at);
  assert.equal(accra.dateKey, "2026-12-04");
  assert.equal(accra.timeKey, "23:30");
  assert.equal(accra.minutesOfDay, 23 * 60 + 30);
  assert.equal(accra.weekday, 5); // Friday
  const auckland = schoolTime.parts("Pacific/Auckland", at);
  assert.equal(auckland.dateKey, "2026-12-05");
  assert.equal(auckland.timeKey, "12:30");
  assert.equal(auckland.weekday, 6);
  assert.equal(schoolTime.offsetMinutes("Africa/Accra", at), 0);
  assert.equal(schoolTime.offsetMinutes("America/New_York", at), -300);
  assert.equal(schoolTime.offsetMinutes("Asia/Kolkata", at), 330);
  const ny = schoolTime.dayBounds("America/New_York", "2026-12-04");
  assert.equal(ny.start.toISOString(), "2026-12-04T05:00:00.000Z");
  assert.equal(ny.end.toISOString(), "2026-12-05T05:00:00.000Z");
  const ac = schoolTime.dayBounds("Africa/Accra", "2026-12-04");
  assert.equal(ac.start.toISOString(), "2026-12-04T00:00:00.000Z");
  // A day with summer time is 23 hours, not 24.
  const spring = schoolTime.dayBounds("America/New_York", "2027-03-14");
  assert.equal((spring.end - spring.start) / 3600000, 23);
  assert.equal(schoolTime.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(schoolTime.addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(schoolTime.addDays("nonsense", 1), null);
});

test("formatting always passes an explicit zone and a day string is never moved", () => {
  const at = new Date("2026-12-04T23:30:00Z");
  assert.equal(schoolTime.formatDate("Africa/Accra", at, { year: "numeric", month: "short", day: "numeric" }), "Dec 4, 2026");
  assert.equal(schoolTime.formatDate("Pacific/Auckland", at, { year: "numeric", month: "short", day: "numeric" }), "Dec 5, 2026");
  assert.equal(schoolTime.formatTime("Africa/Accra", at), "11:30 PM");
  assert.equal(schoolTime.formatTime("Pacific/Auckland", at), "12:30 PM");
  assert.equal(schoolTime.formatDateTime("America/New_York", at), "Dec 4, 2026, 6:30 PM");
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
    assert.equal(schoolTime.formatDate(zone, "2026-09-15", { format: "dd_mm_yyyy" }), "15/09/2026", `${zone}: a calendar day stays that day`);
  }
  const { formatDisplayDate } = require("../utils/organizationDisplayPreferences");
  assert.equal(formatDisplayDate(at, "dd_mm_yyyy", "Pacific/Auckland"), "05/12/2026");
  assert.equal(formatDisplayDate(at, "dd_mm_yyyy", "Africa/Accra"), "04/12/2026");
  assert.equal(formatDisplayDate("2026-09-15", "dd_mm_yyyy", "Pacific/Auckland"), "15/09/2026");
});

test("nothing here ever throws on bad input", () => {
  const junk = [null, undefined, "", "nonsense", NaN, {}, [], 0, -5, "Mars/Phobos", Symbol.iterator.toString(), new Date("x")];
  for (const target of junk) {
    assert.doesNotThrow(() => schoolTime.todayKey(target));
    assert.match(schoolTime.todayKey(target), /^\d{4}-\d{2}-\d{2}$/);
    assert.doesNotThrow(() => schoolTime.parts(target, junk[3]));
    assert.doesNotThrow(() => schoolTime.formatDate(target, junk[3]));
    assert.doesNotThrow(() => schoolTime.formatTime(target, junk[3]));
    assert.doesNotThrow(() => schoolTime.formatDateTime(target, junk[3]));
    assert.doesNotThrow(() => schoolTime.dayBounds(target, junk[3]));
    assert.doesNotThrow(() => schoolTime.startOfDay(target, "garbage"));
    assert.doesNotThrow(() => schoolTime.forZone(target));
    assert.doesNotThrow(() => tz.label(target));
    assert.doesNotThrow(() => tz.zonesFor(target));
  }
  assert.equal(schoolTime.formatDate("Africa/Accra", "not a date"), "");
  assert.equal(schoolTime.todayKey("Mars/Phobos", new Date("2026-12-04T10:00:00Z")), schoolTime.todayKey(process.env.DEFAULT_TIME_ZONE || "UTC", new Date("2026-12-04T10:00:00Z")));
});

// ---------------------------------------------------------------------------------------------
// The request

test("a request uses the signed-in school's zone, not the browser's cookie", () => {
  const cookie = { headers: { cookie: "mgr_tz=Pacific%2FAuckland" } };
  assert.equal(localDate.timeZoneOf(cookie), "Pacific/Auckland", "signed out: the browser's zone");
  const school = { headers: { cookie: "mgr_tz=Pacific%2FAuckland" }, schoolTimeZone: "Africa/Accra" };
  assert.equal(localDate.timeZoneOf(school), "Africa/Accra", "signed in: the school's zone");
  assert.equal(localDate.timeZoneOf({ headers: {}, schoolTimeZone: "Not/AZone" }), process.env.DEFAULT_TIME_ZONE && tz.validZone(process.env.DEFAULT_TIME_ZONE) ? process.env.DEFAULT_TIME_ZONE : "UTC", "an invalid school zone never wins");
  assert.equal(localDate.todayKeyFor({ headers: {}, schoolTimeZone: "Pacific/Auckland" }), schoolTime.todayKey("Pacific/Auckland"));
  assert.equal(localDate.timeZoneOf(null), process.env.DEFAULT_TIME_ZONE && tz.validZone(process.env.DEFAULT_TIME_ZONE) ? process.env.DEFAULT_TIME_ZONE : "UTC");
});

test("Mira's request zone still works for a request that carries one", () => {
  const seen = localDate.inTimeZone("Africa/Accra", () => localDate.timeZoneOf(null));
  assert.equal(seen, "Africa/Accra");
  assert.equal(localDate.inTimeZone("junk", () => localDate.timeZoneOf({ headers: { cookie: "mgr_tz=Asia%2FTokyo" } })), "Asia/Tokyo");
  // The school's zone still comes first when both exist.
  assert.equal(localDate.inTimeZone("Africa/Accra", () => localDate.timeZoneOf({ headers: {}, schoolTimeZone: "America/Chicago" })), "America/Chicago");
});

test("the middleware puts the school's zone on the request and the views, and never blocks", async () => {
  const mw = schoolTime.middleware();
  // A school whose zone is already known (kept) and one that cannot be read: both call next once.
  const fake = { query: async () => ({ rows: [{ country: "GH", saved: null, has_column: false }] }) };
  const entry = await schoolTime.entryFor(987001, fake);
  assert.equal(entry.zone, "Africa/Accra");
  const req = { session: { organizationId: 987001 }, headers: {} };
  const res = { locals: {} };
  await new Promise((resolve) => mw(req, res, resolve));
  assert.equal(req.schoolTimeZone, "Africa/Accra");
  assert.equal(res.locals.schoolTimeZone, "Africa/Accra");
  assert.equal(res.locals.schoolTime.label, "Accra (GMT+0)");
  assert.match(res.locals.schoolTime.todayKey(), /^\d{4}-\d{2}-\d{2}$/);
  const signedOut = { session: {}, headers: {} };
  const resOut = { locals: {} };
  await new Promise((resolve) => mw(signedOut, resOut, resolve));
  assert.equal(signedOut.schoolTimeZone, undefined, "no school, no zone: the browser's cookie decides");
  const noSession = { headers: {} };
  await new Promise((resolve) => mw(noSession, { locals: {} }, resolve));
  schoolTime.forget(987001);
});

test("a school's own website knows its school without a sign-in", async () => {
  const fake = { query: async () => ({ rows: [{ country: "NG", saved: null }] }) };
  await schoolTime.entryFor(987002, fake);
  const viaHost = { session: {}, headers: {}, schoolDetails: { organization_id: 987002 }, path: "/", query: {} };
  await new Promise((resolve) => schoolTime.middleware()(viaHost, { locals: {} }, resolve));
  assert.equal(viaHost.schoolTimeZone, "Africa/Lagos");
  const viaQuery = { session: {}, headers: {}, path: "/common/publicDashboard", query: { organizationId: "987002" } };
  await new Promise((resolve) => schoolTime.middleware()(viaQuery, { locals: {} }, resolve));
  assert.equal(viaQuery.schoolTimeZone, "Africa/Lagos");
  const otherPath = { session: {}, headers: {}, path: "/account/login", query: { organizationId: "987002" } };
  await new Promise((resolve) => schoolTime.middleware()(otherPath, { locals: {} }, resolve));
  assert.equal(otherPath.schoolTimeZone, undefined, "only the public site trusts that address parameter");
  schoolTime.forget(987002);
});

test("an unreadable school never throws and recovers", async () => {
  let fails = true;
  const flaky = { query: async () => { if (fails) throw new Error("database busy"); return { rows: [{ country: "KE", saved: null }] }; } };
  schoolTime.forget(987003);
  const first = await schoolTime.entryFor(987003, flaky);
  assert.match(first.zone, /^[A-Za-z_\/]+$/);
  assert.ok(["unread", "none"].includes(first.source));
  fails = false;
  schoolTime.forget(987003);
  assert.equal((await schoolTime.entryFor(987003, flaky)).zone, "Africa/Nairobi");
  schoolTime.forget(987003);
  for (const bad of [0, -1, "x", null, undefined, 1.5]) assert.ok(await schoolTime.entryFor(bad, flaky));
});

test("zones are kept per school for a minute and forgotten on save", async () => {
  let reads = 0;
  const counted = { query: async () => { reads += 1; return { rows: [{ country: "GH", saved: null }] }; } };
  schoolTime.forget(987004);
  await schoolTime.entryFor(987004, counted);
  await schoolTime.entryFor(987004, counted);
  await Promise.all([schoolTime.entryFor(987004, counted), schoolTime.entryFor(987004, counted)]);
  assert.equal(reads, 1, "one read for many questions");
  schoolTime.forget(987004);
  await schoolTime.entryFor(987004, counted);
  assert.equal(reads, 2, "forget() makes the next question read again");
  assert.equal(schoolTime.zoneNow(987004), "Africa/Accra");
  schoolTime.forget(987004);
});

test("several schools are read in one statement", async () => {
  let reads = 0;
  const db = { query: async (sql, params) => { reads += 1; return { rows: params[0].map((id) => ({ organization_id: id, country: id % 2 ? "GH" : "US", saved: null })) }; } };
  [987010, 987011, 987012].forEach((id) => schoolTime.forget(id));
  const zones = await schoolTime.load([987010, 987011, 987012, 987010], db);
  assert.equal(reads, 1);
  assert.equal(zones.get(987011), "Africa/Accra");
  assert.equal(zones.get(987010), "America/New_York");
  await schoolTime.load([987010, 987011], db);
  assert.equal(reads, 1, "kept schools are not read again");
  [987010, 987011, 987012].forEach((id) => schoolTime.forget(id));
});

// ---------------------------------------------------------------------------------------------
// Before the column exists, and the country change

test("before the migration, nothing fails and nothing is saved", async () => {
  const queries = [];
  const noColumn = { query: async (sql) => { queries.push(sql); return { rows: [{ ready: false, saved: null, date_format: "dd_mm_yyyy" }] }; } };
  const result = await schoolTime.applyCountry(noColumn, 987005, { country: "GH", previousCountry: "US" });
  assert.equal(result.zone, "Africa/Accra");
  assert.equal(result.saved, false);
  assert.ok(!queries.some((q) => /UPDATE organizations SET time_zone/.test(q)));
  const broken = { query: async () => { throw new Error("boom"); } };
  assert.doesNotThrow(() => schoolTime.applyCountry(broken, 987005, { country: "GH" }));
  await schoolTime.applyCountry(broken, 987005, { country: "GH" });
  await schoolTime.applyCountry(broken, 0, { country: "GH" });
});

test("choosing a country sets its zone; a zone already held in that country stays; a blank country changes nothing", async () => {
  const writes = [];
  let row = { ready: true, saved: null, date_format: "dd_mm_yyyy" };
  const db = {
    query: async (sql, params) => {
      if (/^SELECT/.test(sql)) return { rows: [row] };
      writes.push({ sql, params });
      if (/time_zone = \$2/.test(sql)) row = { ...row, saved: params[1] };
      if (/date_display_format = \$2/.test(sql)) row = { ...row, date_format: params[1] };
      return { rows: [] };
    },
  };
  let r = await schoolTime.applyCountry(db, 987006, { country: "GH", previousCountry: "" });
  assert.deepEqual([r.zone, r.saved, r.changed], ["Africa/Accra", true, true]);
  // The US: the main zone, or the one the person picked among the US zones.
  row = { ready: true, saved: "Africa/Accra", date_format: "dd_mm_yyyy" };
  r = await schoolTime.applyCountry(db, 987006, { country: "US", previousCountry: "GH" });
  assert.equal(r.zone, "America/New_York", "Accra is not a US zone");
  assert.equal(r.dateFormat, "mm_dd_yyyy", "the date style followed because it was still the previous country's");
  row = { ready: true, saved: "America/New_York", date_format: "dd_mm_yyyy" };
  r = await schoolTime.applyCountry(db, 987006, { country: "US", previousCountry: "US", zone: "America/Chicago" });
  assert.equal(r.zone, "America/Chicago", "a zone picked among the country's zones is kept");
  row = { ready: true, saved: "America/Denver", date_format: "yyyy_mm_dd" };
  r = await schoolTime.applyCountry(db, 987006, { country: "US", previousCountry: "US" });
  assert.equal(r.zone, "America/Denver", "a valid choice within the country is never overridden");
  assert.equal(r.dateFormat, null, "a date style the school chose is never overridden");
  row = { ready: true, saved: "America/Denver", date_format: "dd_mm_yyyy" };
  r = await schoolTime.applyCountry(db, 987006, { country: "GH", previousCountry: "US", zone: "America/Chicago" });
  assert.equal(r.zone, "Africa/Accra", "a zone of another country is refused");
  const before = writes.length;
  r = await schoolTime.applyCountry(db, 987006, { country: "", previousCountry: "GH" });
  assert.equal(writes.length, before, "no country, no writes");
  assert.equal(r.country, "");
});

test("Settings describes a country for its time zone control", () => {
  const gh = schoolTime.describeCountry("GH", null);
  assert.equal(gh.single, true);
  assert.equal(gh.label, "Accra (GMT+0)");
  assert.equal(gh.zones.length, 1);
  const us = schoolTime.describeCountry("US", "America/Chicago");
  assert.equal(us.single, false);
  assert.equal(us.zone, "America/Chicago");
  assert.ok(us.zones.every((z) => tz.isZoneOfCountry("US", z.zone)), "only that country's zones");
  const none = schoolTime.describeCountry("", null);
  assert.equal(none.known, false);
  assert.equal(none.label, "UTC (GMT+0)");
  assert.equal(schoolTime.describeCountry("GH", "America/Chicago").zone, "Africa/Accra", "a zone from another country is not offered");
});

// ---------------------------------------------------------------------------------------------
// The repair script

test("the repair script plans each school by the rules and never overrides a valid choice", () => {
  const { plan } = require("../scripts/fixSchoolTimeZones");
  const base = { organization_id: 1, organization_name: "S" };
  assert.equal(plan({ ...base, organization_country: "GH", time_zone: null }).set, "Africa/Accra");
  assert.equal(plan({ ...base, organization_country: "Ghana", time_zone: "" }).set, "Africa/Accra");
  assert.equal(plan({ ...base, organization_country: "US", time_zone: "America/Chicago" }).set, null, "a valid choice stays");
  assert.equal(plan({ ...base, organization_country: "US", time_zone: "Africa/Accra" }).set, "America/New_York", "not a US zone");
  assert.equal(plan({ ...base, organization_country: "GH", time_zone: "Mars/Phobos" }).set, "Africa/Accra", "not a zone");
  assert.equal(plan({ ...base, organization_country: "US", time_zone: null, whatsapp_timezone: "America/Denver" }).set, "America/Denver", "its WhatsApp zone when that is a US zone");
  assert.equal(plan({ ...base, organization_country: "US", time_zone: null, whatsapp_timezone: "Africa/Accra" }).set, "America/New_York");
  const none = plan({ ...base, organization_country: null, time_zone: null });
  assert.equal(none.set, null);
  assert.equal(none.resolved, "UTC");
  assert.match(none.reason, /no country/);
  assert.equal(plan({ ...base, organization_country: "Atlantis", time_zone: null }).set, null);
  assert.ok(plan({ ...base, organization_country: "United States", time_zone: null }).notes.length > 0, "a country stored as a name is pointed out");
});

test("the repair script writes only with --apply, backs up first and can restore", async () => {
  const { main } = require("../scripts/fixSchoolTimeZones");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tzfix-"));
  const rows = [
    { organization_id: 11, organization_name: "Accra", organization_country: "GH", time_zone: null, whatsapp_timezone: null },
    { organization_id: 12, organization_name: "Chicago", organization_country: "US", time_zone: "America/Chicago", whatsapp_timezone: null },
    { organization_id: 13, organization_name: "Nowhere", organization_country: null, time_zone: null, whatsapp_timezone: null },
  ];
  const updates = [];
  const makeDb = () => ({
    query: async (sql, params) => {
      if (/information_schema/.test(sql)) return { rows: [{ "?column?": 1 }] };
      if (/^SELECT/.test(sql.trim())) return { rows: params && params.length ? rows.filter((r) => r.organization_id === params[0]) : rows };
      updates.push({ sql, params });
      return { rows: [] };
    },
    connect: async () => ({ query: async (sql, params) => { if (/UPDATE/.test(sql)) updates.push({ sql, params }); return { rows: [] }; }, release() {} }),
  });
  const log = console.log;
  console.log = () => {};
  try {
    const dry = await main(["--out", dir], makeDb());
    assert.equal(dry.changed, 0);
    assert.equal(updates.length, 0, "a dry run writes nothing");
    assert.equal(fs.readdirSync(dir).length, 0, "and makes no backup");
    const applied = await main(["--apply", "--out", dir], makeDb());
    assert.equal(applied.changed, 1);
    assert.deepEqual(updates.map((u) => u.params), [[11, "Africa/Accra"]]);
    const backup = JSON.parse(fs.readFileSync(applied.backup, "utf8"));
    assert.deepEqual(backup.schools, [{ organization_id: 11, organization_country: "GH", time_zone: null }]);
    updates.length = 0;
    const one = await main(["--org", "12", "--country", "GH", "--zone", "Africa/Accra", "--apply", "--out", dir], makeDb());
    assert.equal(one.changed, 1);
    assert.deepEqual(updates[0].params, [12, "GH", "Africa/Accra"]);
    await assert.rejects(() => main(["--org", "12", "--country", "GH", "--zone", "America/Chicago"], makeDb()), /not a time zone of GH/);
    updates.length = 0;
    await main(["--restore", one.backup, "--apply"], makeDb());
    assert.deepEqual(updates[0].params, [12, "America/Chicago", "US"]);
  } finally {
    console.log = log;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// With the local database

test("SQL 'today' follows the school's zone", { skip }, async () => {
  const db = require("../config/db");
  const at = "2026-12-04T23:30:00Z";
  const dayIn = async (zone) => (await db.query(`SELECT to_char((TIMESTAMPTZ '${at}' AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS d`, [zone])).rows[0].d;
  assert.equal(await dayIn("Africa/Accra"), "2026-12-04");
  assert.equal(await dayIn("America/New_York"), "2026-12-04");
  assert.equal(await dayIn("Pacific/Auckland"), "2026-12-05");
  // The helper's SQL agrees with the JavaScript for the current moment.
  for (const zone of ["Africa/Accra", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const sql = (await db.query(`SELECT to_char(${schoolTime.SQL_TODAY("$1")}, 'YYYY-MM-DD') AS d`, [zone])).rows[0].d;
    assert.ok([schoolTime.todayKey(zone), schoolTime.todayKey(zone, new Date(Date.now() - 1000))].includes(sql), `${zone}: ${sql}`);
  }
  // Rows made at 23:30 in Accra fall in Accra's day but in the next day for Auckland.
  const bounds = schoolTime.dayBounds("Pacific/Auckland", "2026-12-05");
  assert.ok(new Date(at) >= bounds.start && new Date(at) < bounds.end);
  const accra = schoolTime.dayBounds("Africa/Accra", "2026-12-05");
  assert.ok(!(new Date(at) >= accra.start && new Date(at) < accra.end));
});

test("a real school: the saved zone, the country's zone, the cache and the country change", { skip }, async () => {
  const db = require("../config/db");
  const migrated = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'time_zone'")).rows.length > 0;
  const id = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, organization_country) VALUES ('ZT time zone test', 'x', 'x', $1, 'x', 'GH') RETURNING organization_id", [`tz-${Date.now()}-${process.pid}@example.test`])).rows[0].organization_id;
  try {
    schoolTime.forget(id);
    let entry = await schoolTime.entryFor(id, db);
    assert.deepEqual([entry.zone, entry.source], ["Africa/Accra", "country"], "no saved zone: the country's");
    // A country change through the same code Settings, sign-up and first-time setup use.
    await db.query("UPDATE organizations SET organization_country = 'US' WHERE organization_id = $1", [id]);
    const applied = await schoolTime.applyCountry(db, id, { country: "US", previousCountry: "GH" });
    schoolTime.forget(id);
    entry = await schoolTime.entryFor(id, db);
    assert.equal(entry.zone, "America/New_York");
    if (migrated) {
      assert.equal(applied.saved, true);
      assert.equal(entry.source, "saved");
      assert.equal((await db.query("SELECT time_zone FROM organizations WHERE organization_id = $1", [id])).rows[0].time_zone, "America/New_York");
      // The person picked another US zone.
      await schoolTime.applyCountry(db, id, { country: "US", previousCountry: "US", zone: "America/Chicago" });
      assert.equal(await schoolTime.zoneOf(id, db), "America/Chicago");
      // Cache: a write made behind the app's back is not seen until forget() (or a minute).
      await db.query("UPDATE organizations SET time_zone = 'America/Denver' WHERE organization_id = $1", [id]);
      assert.equal(await schoolTime.zoneOf(id, db), "America/Chicago", "kept");
      schoolTime.forget(id);
      assert.equal(await schoolTime.zoneOf(id, db), "America/Denver", "forgotten, read again");
      // A saved zone that is not a real one is ignored.
      await db.query("UPDATE organizations SET time_zone = 'Mars/Phobos' WHERE organization_id = $1", [id]);
      schoolTime.forget(id);
      assert.equal(await schoolTime.zoneOf(id, db), "America/New_York");
      // Changing to Ghana: Accra, and the Ghana school's day differs from a US school's at the same moment.
      await db.query("UPDATE organizations SET organization_country = 'GH' WHERE organization_id = $1", [id]);
      await schoolTime.applyCountry(db, id, { country: "GH", previousCountry: "US" });
      assert.equal(await schoolTime.zoneOf(id, db), "Africa/Accra");
      const late = new Date("2026-12-05T00:30:00Z");
      assert.equal(schoolTime.todayKey(id, late), "2026-12-05");
      assert.equal(schoolTime.todayKey("America/New_York", late), "2026-12-04");
    }
  } finally {
    schoolTime.forget(id);
    await db.query("DELETE FROM organizations WHERE organization_id = $1", [id]).catch(() => {});
  }
});

test("the migration adds the column and is safe to repeat", { skip }, async () => {
  const db = require("../config/db");
  const sql = fs.readFileSync(path.join(__dirname, "..", "database", "migrations", "2027-03-01_school_time_zone.sql"), "utf8");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS time_zone TEXT/);
  assert.ok(!/NOT NULL|DEFAULT/i.test(sql.replace(/--.*$/gm, "")), "nullable, no default: nothing changes for a school until it chooses");
  for (const statement of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
    await db.query(statement);
    await db.query(statement);
  }
  const col = (await db.query("SELECT is_nullable, data_type FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'time_zone'")).rows[0];
  assert.deepEqual([col.is_nullable, col.data_type], ["YES", "text"]);
});

test("the server wires the school's zone after the session and keeps new code behind a column check", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const hydrate = server.indexOf("hydrateOrganizationSession(req)");
  const zone = server.indexOf('require("./utils/schoolTime").middleware()');
  assert.ok(hydrate > 0 && zone > hydrate, "the zone is read after the session is hydrated");
  const st = fs.readFileSync(path.join(__dirname, "..", "utils", "schoolTime.js"), "utf8");
  assert.match(st, /to_jsonb\(o\)/, "reads the column through JSON so it works before the migration");
  assert.match(st, /new BoundedMap/, "caches are bounded");
});

test("first-time setup and Settings both set the zone from the country they save", { skip }, async () => {
  const db = require("../config/db");
  const migrated = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'time_zone'")).rows.length > 0;
  if (!migrated) return;
  const id = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('ZT first setup zone', 'x', 'x', $1, 'x') RETURNING organization_id", [`tz-fs-${Date.now()}-${process.pid}@example.test`])).rows[0].organization_id;
  const zoneOf = async () => (await db.query("SELECT time_zone, date_display_format FROM organizations WHERE organization_id = $1", [id])).rows[0];
  try {
    const firstSetup = require("../utils/firstSetup");
    const req = { session: { organizationId: id } };
    // A school with no country is on UTC until the country is chosen.
    schoolTime.forget(id);
    assert.equal(await schoolTime.zoneOf(id, db), "UTC");
    await firstSetup.saveDetails(db, req, { country: "GH" });
    assert.equal((await zoneOf()).time_zone, "Africa/Accra");
    assert.equal(await schoolTime.zoneOf(id, db), "Africa/Accra", "the cache was forgotten with the save");
    // The country with many zones: a chosen zone is kept, a stray one is ignored.
    await firstSetup.saveDetails(db, req, { country: "US", timeZone: "America/Denver" });
    assert.equal((await zoneOf()).time_zone, "America/Denver");
    await firstSetup.saveDetails(db, req, { country: "GH", timeZone: "America/Denver" });
    assert.equal((await zoneOf()).time_zone, "Africa/Accra");
    // Saving details without a country never touches the zone.
    await firstSetup.saveDetails(db, req, { phone: "+233 24 000 0000" });
    assert.equal((await zoneOf()).time_zone, "Africa/Accra");
  } finally {
    schoolTime.forget(id);
    await db.query("DELETE FROM organizations WHERE organization_id = $1", [id]).catch(() => {});
  }
});
