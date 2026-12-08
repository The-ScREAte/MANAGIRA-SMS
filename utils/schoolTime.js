"use strict";

// A school's own time zone, and "school time" built on it. Everyone in a school (staff, parents,
// students, drivers, a hub person looking in) sees that school's day, not their phone's or the
// server's. Which zone a school has, first match wins:
//   1. its saved organizations.time_zone, when it is a real zone,
//   2. the usual zone of its country (utils/countryTimeZones.js: Ghana is Africa/Accra),
//   3. UTC (no country yet; Settings shows a note asking for one).
// The answer is kept per school for 60 seconds (one small read; forget() when Settings saves), and
// nothing here ever throws: an unreadable school, a bad zone or a busy database gives the last
// known zone, then the server's DEFAULT_TIME_ZONE, then UTC.
const { BoundedMap } = require("./boundedMap");
const tz = require("./countryTimeZones");
const { dateKeyIn } = require("./localDate");

const TTL_MS = 60 * 1000;
const FAILED_TTL_MS = 5 * 1000;
const cache = new BoundedMap(5000);
const inFlight = new BoundedMap(500);

const serverDefault = () => (tz.validZone(process.env.DEFAULT_TIME_ZONE) ? process.env.DEFAULT_TIME_ZONE : tz.FALLBACK_ZONE);

// Pure: what a school's row says its zone is.
function resolve({ country, saved } = {}) {
  const code = tz.normalizeCountry(country);
  const own = typeof saved === "string" ? saved.trim() : "";
  if (own && tz.validZone(own)) return { zone: own, source: "saved", country: code, saved: own };
  if (code && tz.zonesFor(code).length) return { zone: tz.defaultZoneFor(code), source: "country", country: code, saved: own || null };
  return { zone: tz.FALLBACK_ZONE, source: "default", country: code, saved: own || null };
}

let columnKnown = false;

async function readRow(db, organizationId) {
  // The column arrives with a migration; until it has, read the row as JSON so this never fails.
  const sql = columnKnown
    ? "SELECT organization_country AS country, time_zone AS saved FROM organizations WHERE organization_id = $1"
    : "SELECT organization_country AS country, to_jsonb(o) ->> 'time_zone' AS saved, (to_jsonb(o) ? 'time_zone') AS has_column FROM organizations o WHERE organization_id = $1";
  const { rows } = await db.query(sql, [organizationId]);
  if (rows[0] && rows[0].has_column === true) columnKnown = true;
  return rows[0] || null;
}

const dbHandle = () => require("../config/db");

// The full answer for a school: { zone, source, country, saved }.
async function entryFor(organizationId, db) {
  const id = Number(organizationId);
  if (!Number.isInteger(id) || id <= 0) return { zone: serverDefault(), source: "none", country: "", saved: null };
  const hit = cache.get(id);
  if (hit && Date.now() < hit.until) return hit.entry;
  if (inFlight.has(id)) return inFlight.get(id);
  const work = (async () => {
    try {
      const row = await readRow(db || dbHandle(), id);
      const entry = row ? resolve(row) : { zone: serverDefault(), source: "none", country: "", saved: null };
      cache.set(id, { entry, until: Date.now() + TTL_MS });
      return entry;
    } catch (_e) {
      // A busy database never makes a page fail: keep what we knew, and look again in a moment.
      const known = hit ? hit.entry : { zone: serverDefault(), source: "unread", country: "", saved: null };
      cache.set(id, { entry: known, until: Date.now() + FAILED_TTL_MS });
      return known;
    }
  })();
  inFlight.set(id, work);
  work.then(() => inFlight.delete(id), () => inFlight.delete(id));
  return work;
}

const zoneOf = async (organizationId, db) => (await entryFor(organizationId, db)).zone;

// Several schools at once (a job going through every school): one statement for those not kept.
async function load(organizationIds, db) {
  const ids = [...new Set((organizationIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const missing = ids.filter((id) => { const hit = cache.get(id); return !(hit && Date.now() < hit.until); });
  if (missing.length) {
    try {
      const handle = db || dbHandle();
      const sql = columnKnown
        ? "SELECT organization_id, organization_country AS country, time_zone AS saved FROM organizations WHERE organization_id = ANY($1::int[])"
        : "SELECT organization_id, organization_country AS country, to_jsonb(o) ->> 'time_zone' AS saved, (to_jsonb(o) ? 'time_zone') AS has_column FROM organizations o WHERE organization_id = ANY($1::int[])";
      const { rows } = await handle.query(sql, [missing]);
      const until = Date.now() + TTL_MS;
      for (const row of rows) {
        if (row.has_column === true) columnKnown = true;
        cache.set(Number(row.organization_id), { entry: resolve(row), until });
      }
    } catch (_e) { /* fall through to what is known */ }
  }
  const out = new Map();
  for (const id of ids) out.set(id, zoneNow(id));
  return out;
}

// What is known right now, without reading anything (a page's middleware has primed it).
function peek(organizationId) {
  const hit = cache.get(Number(organizationId));
  return hit ? hit.entry : null;
}
const zoneNow = (organizationId) => (peek(organizationId) || { zone: serverDefault() }).zone;

// Settings, sign-up and admin call this after changing a country or zone.
function forget(organizationId) {
  const id = Number(organizationId);
  cache.delete(id);
  inFlight.delete(id);
}
const forgetAll = () => { cache.clear(); inFlight.clear(); };

// ----- time in a zone ----------------------------------------------------------------------

// Anything that names a school or a zone: a number (school id), a zone name, or a request.
function zoneFrom(target) {
  if (typeof target === "string" && target.includes("/") || target === "UTC") return tz.validZone(target) ? target : serverDefault();
  if (target && typeof target === "object" && target.headers) return require("./localDate").timeZoneOf(target);
  if (target == null || target === "") return serverDefault();
  return zoneNow(target);
}

const asDate = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

// "2026-12-04" for a moment in a school's day. Without a moment: right now.
function todayKey(target, at) {
  const d = at === undefined ? new Date() : asDate(at);
  try { return dateKeyIn(zoneFrom(target), d || new Date()); } catch (_e) { return dateKeyIn("UTC", d || new Date()); }
}
const today = async (organizationId, at) => { await entryFor(organizationId); return todayKey(organizationId, at); };

const partsFormatters = new Map();
function partsFormatter(zone) {
  let f = partsFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    if (partsFormatters.size >= 300) partsFormatters.clear();
    partsFormatters.set(zone, f);
  }
  return f;
}
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// { year, month, day, hour, minute, second, weekday (0 = Sunday), dateKey, timeKey, minutesOfDay, zone }
function parts(target, at) {
  const zone = zoneFrom(target);
  const d = at === undefined ? new Date() : (asDate(at) || new Date());
  let f;
  try { f = partsFormatter(zone).formatToParts(d); } catch (_e) { f = partsFormatter("UTC").formatToParts(d); }
  const get = (type) => (f.find((p) => p.type === type) || {}).value || "";
  const n = (type) => Number(get(type));
  const hour = n("hour") % 24;
  const out = { zone, year: n("year"), month: n("month"), day: n("day"), hour, minute: n("minute"), second: n("second"), weekday: WEEKDAYS[get("weekday")] ?? 0 };
  const p2 = (v) => String(v).padStart(2, "0");
  out.dateKey = `${out.year}-${p2(out.month)}-${p2(out.day)}`;
  out.timeKey = `${p2(hour)}:${p2(out.minute)}`;
  out.minutesOfDay = hour * 60 + out.minute;
  return out;
}

// The offset (minutes east of UTC) of a zone at a moment.
function offsetMinutes(zone, at = new Date()) {
  const p = parts(zone, at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(new Date(at).getTime() / 1000) * 1000) / 60000);
}

// The moment a school's day starts, as a Date: for SQL like created_at >= $1 AND created_at < $2.
function startOfDay(target, dayKey) {
  const zone = zoneFrom(target);
  const key = DAY_KEY.test(String(dayKey || "")) ? dayKey : todayKey(zone);
  const [y, m, d] = key.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = wall - offsetMinutes(zone, new Date(wall)) * 60000;
  guess = wall - offsetMinutes(zone, new Date(guess)) * 60000;
  return new Date(guess);
}
function dayBounds(target, dayKey) {
  const key = DAY_KEY.test(String(dayKey || "")) ? dayKey : todayKey(target);
  const [y, m, d] = key.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return { key, start: startOfDay(target, key), end: startOfDay(target, next) };
}

// A day key moved by whole days (calendar arithmetic: no zone, no summer time involved).
function addDays(dayKey, days) {
  const m = DAY_KEY.exec(String(dayKey || ""));
  if (!m) return null;
  const [y, mo, d] = String(dayKey).split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d + Number(days || 0))).toISOString().slice(0, 10);
}

// The SQL for "the school's today": pass the zone as a parameter, e.g.
//   db.query(`SELECT ... WHERE day = ${schoolTime.SQL_TODAY('$2')}`, [orgId, zone])
const SQL_TODAY = (param) => `(NOW() AT TIME ZONE ${param})::date`;

// ----- writing it down ---------------------------------------------------------------------

function pad2(n) { return String(n).padStart(2, "0"); }

// A moment (or a calendar day) as people in that school read it. A "YYYY-MM-DD" string is a day,
// never moved by a zone. opts: { format: 'dd_mm_yyyy' | 'mm_dd_yyyy' | 'yyyy_mm_dd' } for the
// school's own number style, otherwise Intl options (locale in opts.locale, default en-US).
function formatDate(target, value, opts = {}) {
  try {
    const { format, locale = "en-US", ...intl } = opts || {};
    const isDay = typeof value === "string" && DAY_KEY.test(value);
    const zone = isDay ? "UTC" : zoneFrom(target);
    const d = isDay ? new Date(`${value}T12:00:00Z`) : asDate(value);
    if (!d) return "";
    if (format) {
      const p = isDay ? { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } : parts(zone, d);
      if (format === "mm_dd_yyyy") return `${pad2(p.month)}/${pad2(p.day)}/${p.year}`;
      if (format === "yyyy_mm_dd") return `${p.year}/${pad2(p.month)}/${pad2(p.day)}`;
      return `${pad2(p.day)}/${pad2(p.month)}/${p.year}`;
    }
    const style = Object.keys(intl).length ? intl : { year: "numeric", month: "short", day: "numeric" };
    return new Intl.DateTimeFormat(locale, { ...style, timeZone: zone }).format(d);
  } catch (_e) { return ""; }
}

function formatTime(target, value, opts = {}) {
  try {
    const d = asDate(value);
    if (!d) return "";
    const { locale = "en-US", ...intl } = opts || {};
    return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", ...intl, timeZone: zoneFrom(target) }).format(d);
  } catch (_e) { return ""; }
}

function formatDateTime(target, value, opts = {}) {
  try {
    const d = asDate(value);
    if (!d) return "";
    const { locale = "en-US", format, ...intl } = opts || {};
    if (format) return `${formatDate(target, d, { format })} ${formatTime(target, d, intl)}`.trim();
    const style = Object.keys(intl).length ? intl : { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
    return new Intl.DateTimeFormat(locale, { ...style, timeZone: zoneFrom(target) }).format(d);
  } catch (_e) { return ""; }
}

// For views: res.locals.schoolTime = schoolTime.forZone(zone)
function forZone(zone) {
  const z = zoneFrom(zone);
  return {
    zone: z,
    label: tz.label(z),
    todayKey: (at) => todayKey(z, at),
    parts: (at) => parts(z, at),
    formatDate: (value, opts) => formatDate(z, value, opts),
    formatTime: (value, opts) => formatTime(z, value, opts),
    formatDateTime: (value, opts) => formatDateTime(z, value, opts),
  };
}

// ----- saving a school's country and zone --------------------------------------------------

// Everything that follows a school's country being saved (Settings, sign-up, first-time setup,
// a hub or Mira editing the school): the time zone follows the country, and so does the date
// format, but only where the school hasn't chosen its own. Call it AFTER the country was written.
//   country          the new country (code or name)
//   previousCountry  what it was (decides whether the school's date format was still "the default")
//   zone             a zone the person chose; used only if it is one of the country's zones
// A zone the school already holds that belongs to the new country stays (a choice is never
// overridden within the country's zones). Blank country: nothing changes (the school stays on what
// it had). Quietly does nothing before the column exists, and never throws.
// Returns { country, zone, from, changed, saved, dateFormat }.
async function applyCountry(db, organizationId, { country, previousCountry, zone, followDateFormat = true } = {}) {
  const id = Number(organizationId);
  const code = tz.normalizeCountry(country);
  const out = { country: code, zone: null, from: null, changed: false, saved: false, dateFormat: null };
  if (!id) return out;
  try {
    const row = (await db.query(
      "SELECT (to_jsonb(o) ? 'time_zone') AS ready, to_jsonb(o) ->> 'time_zone' AS saved, to_jsonb(o) ->> 'date_display_format' AS date_format FROM organizations o WHERE organization_id = $1",
      [id]
    )).rows[0];
    if (!row) return out;
    const current = typeof row.saved === "string" ? row.saved.trim() : "";
    out.from = resolve({ country: previousCountry, saved: current }).zone;
    if (!code) { out.zone = out.from; return out; }
    const asked = typeof zone === "string" ? zone.trim() : "";
    let chosen;
    if (asked && tz.isZoneOfCountry(code, asked)) chosen = asked;
    else if (current && tz.validZone(current) && tz.isZoneOfCountry(code, current)) chosen = current;
    else chosen = tz.defaultZoneFor(code);
    out.zone = chosen;
    out.changed = chosen !== out.from;
    const nextFormat = tz.dateFormatFor(code);
    const formatNow = row.date_format || "";
    const followFormat = followDateFormat && (!formatNow || formatNow === tz.dateFormatFor(previousCountry)) && formatNow !== nextFormat;
    if (row.ready && chosen !== current) {
      await db.query("UPDATE organizations SET time_zone = $2 WHERE organization_id = $1", [id, chosen]);
      out.saved = true;
    }
    if (followFormat) {
      await db.query("UPDATE organizations SET date_display_format = $2 WHERE organization_id = $1", [id, nextFormat]);
      out.dateFormat = nextFormat;
    }
  } catch (_e) { /* the country was saved; the zone follows from it anyway (resolve) */ }
  forget(id);
  try { require("./schoolCountry").forgetSchoolCountry(id); } catch (_e) { /* optional */ }
  return out;
}

// What Settings shows for a country: its zones (the main one first), whether there is anything
// to choose, and which one a school with `currentZone` holds.
function describeCountry(country, currentZone) {
  const code = tz.normalizeCountry(country);
  const zones = tz.choicesFor(code);
  const holds = currentZone && tz.isZoneOfCountry(code, currentZone) ? currentZone : null;
  const zone = holds || tz.defaultZoneFor(code);
  return { country: code, name: tz.countryName(code), known: Boolean(code), zones, single: zones.length <= 1, defaultZone: tz.defaultZoneFor(code), zone, label: tz.label(zone), dateFormat: tz.dateFormatFor(code) };
}

// ----- express -----------------------------------------------------------------------------

// After the session is read: puts the signed-in school's zone on the request (req.schoolTimeZone,
// which localDate.timeZoneOf prefers over the browser's cookie) and on the views.
// The school a signed-out visitor is looking at: a school's own website (its address, or
// /common/publicDashboard?organizationId=) knows its school even without a sign-in.
function siteOrganizationOf(req) {
  const fromHost = req.schoolDetails && Number(req.schoolDetails.organization_id);
  if (fromHost > 0) return fromHost;
  if (/^\/common\/publicDashboard/.test(String(req.path || ""))) {
    const asked = Number(req.query && req.query.organizationId);
    if (Number.isInteger(asked) && asked > 0) return asked;
  }
  return 0;
}

function middleware() {
  return (req, res, next) => {
    const onPublicSite = /^\/common\/publicDashboard/.test(String(req.path || "")) && siteOrganizationOf(req);
    const organizationId = onPublicSite || (req.session && req.session.organizationId) || siteOrganizationOf(req);
    const done = (zone) => {
      if (zone) {
        req.schoolTimeZone = zone;
        res.locals.schoolTimeZone = zone;
        res.locals.schoolTime = forZone(zone);
      }
      next();
    };
    if (!organizationId) return done(null);
    const kept = cache.get(Number(organizationId));
    if (kept && Date.now() < kept.until) return done(kept.entry.zone);
    entryFor(organizationId).then((entry) => done(entry.zone), () => done(null));
  };
}

module.exports = {
  resolve,
  entryFor,
  zoneOf,
  load,
  peek,
  zoneNow,
  forget,
  forgetAll,
  todayKey,
  today,
  parts,
  offsetMinutes,
  startOfDay,
  dayBounds,
  addDays,
  SQL_TODAY,
  formatDate,
  formatTime,
  formatDateTime,
  forZone,
  applyCountry,
  describeCountry,
  middleware,
  TTL_MS,
};
