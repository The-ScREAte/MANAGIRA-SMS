"use strict";

// window.ManagiraTime (public/js/managiraTime.js): school time for browser code. Loaded in a
// plain vm context with a stub window/document, so no browser and no database are needed, and
// compared with utils/schoolTime.js so the server and the page always agree on the school's day.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "js", "managiraTime.js"), "utf8");

function load({ meta, prefs, browserZone } = {}) {
  const window = {};
  if (prefs) window.displayPreferences = prefs;
  window.document = { querySelector: (sel) => (sel === 'meta[name="school-tz"]' && meta !== undefined ? { getAttribute: () => meta } : null) };
  const intl = browserZone
    ? Object.assign(Object.create(Intl), {
        DateTimeFormat: new Proxy(Intl.DateTimeFormat, {
          // Intl.DateTimeFormat().resolvedOptions().timeZone is the "browser" zone
          construct(target, args) { return new target(args[0], Object.assign({ timeZone: browserZone }, args[1] || {})); },
          apply(target, self, args) { return new target(args[0], Object.assign({ timeZone: browserZone }, args[1] || {})); },
        }),
      })
    : Intl;
  const context = vm.createContext({ window, Intl: intl, Date, Math, Number, String, Object, isNaN });
  vm.runInContext(SOURCE, context);
  return window.ManagiraTime;
}

const NOON = new Date("2026-12-04T12:00:00Z");
const NEAR_MIDNIGHT = new Date("2026-12-04T23:30:00Z");

test("the same instant is a different school day in different zones", () => {
  assert.strictEqual(load({ meta: "Africa/Accra" }).todayKey(NEAR_MIDNIGHT), "2026-12-04");
  assert.strictEqual(load({ meta: "America/New_York" }).todayKey(NEAR_MIDNIGHT), "2026-12-04");
  assert.strictEqual(load({ meta: "Pacific/Auckland" }).todayKey(NEAR_MIDNIGHT), "2026-12-05");
  assert.strictEqual(load({ meta: "America/Los_Angeles" }).todayKey(new Date("2026-12-05T03:00:00Z")), "2026-12-04");
  assert.strictEqual(load({ meta: "Asia/Kolkata" }).parts(NEAR_MIDNIGHT).timeKey, "05:00");
});

test("a person who signed up at 23:30 in Accra signed up that day, in New York and in Auckland the next", () => {
  const signedUp = new Date("2026-12-03T23:30:00Z");
  assert.strictEqual(load({ meta: "Africa/Accra" }).dayKey(signedUp), "2026-12-03");
  assert.strictEqual(load({ meta: "Pacific/Auckland" }).dayKey(signedUp), "2026-12-04");
  assert.strictEqual(load({ meta: "America/New_York" }).dayKey(signedUp), "2026-12-03");
});

test("a calendar day is never moved by a zone", () => {
  for (const zone of ["Pacific/Auckland", "America/Los_Angeles", "Pacific/Kiritimati", "Etc/GMT+12"]) {
    const T = load({ meta: zone });
    assert.strictEqual(T.dayKey("2026-12-04"), "2026-12-04");
    assert.strictEqual(T.formatDate("2026-12-04", { format: "dd_mm_yyyy" }), "04/12/2026");
    assert.strictEqual(T.formatDate("2026-12-04", { format: "mm_dd_yyyy" }), "12/04/2026");
    assert.strictEqual(T.formatDate("2026-12-04", { format: "yyyy_mm_dd" }), "2026/12/04");
    assert.match(T.formatDate("2026-12-04", { day: "numeric", month: "long", year: "numeric", locale: "en-US" }), /December 4, 2026/);
  }
});

test("addDays is calendar arithmetic: summer-time changes never make a day 23 or 25 hours", () => {
  const T = load({ meta: "America/New_York" });
  assert.strictEqual(T.addDays("2026-03-07", 1), "2026-03-08"); // US clocks go forward on 8 March 2026
  assert.strictEqual(T.addDays("2026-03-08", 1), "2026-03-09");
  assert.strictEqual(T.addDays("2026-11-01", 1), "2026-11-02"); // and back on 1 November
  assert.strictEqual(T.addDays("2026-12-31", 1), "2027-01-01");
  assert.strictEqual(T.addDays("2028-02-28", 1), "2028-02-29");
  assert.strictEqual(T.addDays("2026-12-04", -4), "2026-11-30");
  assert.strictEqual(T.addDays("junk", 1), null);
  assert.strictEqual(T.weekdayOf("2026-12-04"), 5); // a Friday
  assert.strictEqual(T.mondayOf("2026-12-04"), "2026-11-30");
  assert.strictEqual(T.mondayOf("2026-12-06"), "2026-11-30");
});

test("startOfDay is the moment the school's day begins, summer time included", () => {
  assert.strictEqual(load({ meta: "Africa/Accra" }).startOfDay("2026-12-04").toISOString(), "2026-12-04T00:00:00.000Z");
  assert.strictEqual(load({ meta: "America/New_York" }).startOfDay("2026-12-04").toISOString(), "2026-12-04T05:00:00.000Z");
  assert.strictEqual(load({ meta: "America/New_York" }).startOfDay("2026-07-04").toISOString(), "2026-07-04T04:00:00.000Z");
  assert.strictEqual(load({ meta: "Pacific/Auckland" }).startOfDay("2026-12-05").toISOString(), "2026-12-04T11:00:00.000Z");
  const T = load({ meta: "America/New_York" });
  assert.strictEqual(T.startOfDay("2026-03-09").getTime() - T.startOfDay("2026-03-08").getTime(), 23 * 3600 * 1000);
});

test("formatDate, formatTime and formatDateTime always use the school's zone", () => {
  const accra = load({ meta: "Africa/Accra" });
  const auckland = load({ meta: "Pacific/Auckland" });
  assert.strictEqual(accra.formatTime(NEAR_MIDNIGHT, { locale: "en-US", hour: "numeric", minute: "2-digit" }), "11:30 PM");
  assert.strictEqual(auckland.formatTime(NEAR_MIDNIGHT, { locale: "en-US", hour: "numeric", minute: "2-digit" }), "12:30 PM");
  assert.strictEqual(accra.formatDate(NEAR_MIDNIGHT, { format: "dd_mm_yyyy" }), "04/12/2026");
  assert.strictEqual(auckland.formatDate(NEAR_MIDNIGHT, { format: "dd_mm_yyyy" }), "05/12/2026");
  assert.match(auckland.formatDateTime(NEAR_MIDNIGHT, { locale: "en-US" }), /Dec 5, 2026/);
  assert.strictEqual(auckland.formatDateTime(NEAR_MIDNIGHT, { format: "dd_mm_yyyy", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), "05/12/2026 12:30");
});

test("the school's date format preference is the default numeric style", () => {
  assert.strictEqual(load({ meta: "Africa/Accra", prefs: { dateDisplayFormat: "mm_dd_yyyy" } }).formatDate(NOON), "12/04/2026");
  assert.strictEqual(load({ meta: "Africa/Accra", prefs: { dateDisplayFormat: "yyyy_mm_dd" } }).formatDate(NOON), "2026/12/04");
  assert.match(load({ meta: "Africa/Accra" }).formatDate(NOON, { locale: "en-US" }), /Dec 4, 2026/);
});

test("relative() speaks in school days", () => {
  const T = load({ meta: "Pacific/Auckland" });
  const today = T.todayKey();
  assert.strictEqual(T.relative(new Date()), "Today");
  assert.strictEqual(T.relative(T.addDays(today, -1)), "Yesterday");
  assert.strictEqual(T.relative(T.addDays(today, 1)), "Tomorrow");
  assert.strictEqual(T.relative(T.addDays(today, -3)), T.weekdayName(T.addDays(today, -3)));
  assert.notStrictEqual(T.relative(T.addDays(today, -30)), "Today");
  assert.strictEqual(T.relative("nonsense"), "");
  assert.strictEqual(T.isToday(new Date()), true);
  assert.strictEqual(T.isToday(T.addDays(today, -1)), false);
});

test("an invalid or missing zone falls back to the browser's, then UTC, and never throws", () => {
  for (const meta of ["Not/AZone", "", "   ", "../etc/passwd", undefined]) {
    const T = load({ meta, browserZone: "Africa/Nairobi" });
    assert.strictEqual(T.zone(), "Africa/Nairobi");
    assert.doesNotThrow(() => T.todayKey());
    assert.strictEqual(T.parts(NOON).hour, 15);
  }
  const noBrowser = load({ meta: "Bogus/Zone" });
  assert.ok(noBrowser.zone());
  for (const bad of [null, undefined, "", "abc", NaN, {}, [], new Date("nope"), 1e20]) {
    const T = load({ meta: "Africa/Accra" });
    assert.doesNotThrow(() => { T.dayKey(bad); T.formatDate(bad); T.formatTime(bad); T.formatDateTime(bad); T.relative(bad); T.isToday(bad); T.addDays(bad, 1); T.weekdayOf(bad); T.startOfDay(bad); });
  }
  assert.strictEqual(load({ meta: "Africa/Accra" }).formatDate("nope"), "");
  assert.strictEqual(load({ meta: "Africa/Accra" }).dayKey("nope"), "");
});

test("wall() and todayDate() give the school's clock as a local Date", () => {
  const T = load({ meta: "Pacific/Auckland" });
  const p = T.parts();
  const w = T.wall();
  assert.strictEqual(w.getFullYear(), p.year);
  assert.strictEqual(w.getMonth() + 1, p.month);
  assert.strictEqual(w.getDate(), p.day);
  assert.strictEqual(w.getHours(), p.hour);
  const d = T.todayDate();
  assert.strictEqual(d.getHours(), 0);
  assert.strictEqual(d.getDate(), p.day);
});

test("it agrees with utils/schoolTime.js on a grid of instants and zones", () => {
  const server = require("../utils/schoolTime");
  const zones = ["Africa/Accra", "America/New_York", "Pacific/Auckland", "Asia/Kolkata", "Asia/Kathmandu", "Australia/Lord_Howe", "America/St_Johns", "Pacific/Kiritimati", "Etc/GMT+12", "UTC", "Europe/London", "America/Sao_Paulo"];
  const instants = [];
  for (let day = 0; day < 400; day += 13) for (const hour of [0, 6, 11, 17, 23]) instants.push(new Date(Date.UTC(2026, 0, 1 + day, hour, 29, 31)));
  instants.push(new Date("2026-03-08T07:00:00Z"), new Date("2026-03-08T06:59:59Z"), new Date("2026-11-01T05:59:59Z"), new Date("2026-11-01T06:00:00Z"), new Date("2026-12-31T23:59:59Z"));
  let checked = 0;
  for (const zone of zones) {
    const T = load({ meta: zone });
    for (const at of instants) {
      const a = T.parts(at);
      const b = server.parts(zone, at);
      for (const k of ["year", "month", "day", "hour", "minute", "second", "weekday", "dateKey", "timeKey", "minutesOfDay"]) {
        assert.strictEqual(a[k], b[k], `${zone} ${at.toISOString()} ${k}`);
      }
      assert.strictEqual(T.todayKey(at), server.todayKey(zone, at));
      assert.strictEqual(T.dayKey(at), server.todayKey(zone, at));
      checked += 1;
    }
    for (const key of ["2026-03-08", "2026-03-09", "2026-11-01", "2026-07-04", "2026-12-25", "2027-01-01"]) {
      assert.strictEqual(T.startOfDay(key).getTime(), server.startOfDay(zone, key).getTime(), `${zone} startOfDay ${key}`);
      assert.strictEqual(T.addDays(key, 9), server.addDays(key, 9));
    }
    assert.strictEqual(T.formatDate(NEAR_MIDNIGHT, { format: "dd_mm_yyyy" }), server.formatDate(zone, NEAR_MIDNIGHT, { format: "dd_mm_yyyy" }));
    assert.strictEqual(T.formatDate("2026-12-04", { format: "mm_dd_yyyy" }), server.formatDate(zone, "2026-12-04", { format: "mm_dd_yyyy" }));
  }
  assert.ok(checked > 1000);
});
