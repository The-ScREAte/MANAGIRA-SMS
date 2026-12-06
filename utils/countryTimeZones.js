"use strict";

// Which time zones a country has, from the tz database (utils/countryTimeZones.data.js, made by
// scripts/generateCountryTimeZones.js). A school's time zone comes from its country: this file
// answers "what is the usual zone of Ghana", "which zones may a school in Brazil choose" and
// "how do we write that for a person" (label). Nothing in it reads the database, and nothing
// throws: an unknown country or zone gives the safe answer (UTC, false, "").
const DATA = require("./countryTimeZones.data");

const COUNTRIES = DATA.countries;
const FALLBACK_ZONE = "UTC";

// ----- zones -------------------------------------------------------------------------------

const formatters = new Map();
function formatterFor(zone) {
  let entry = formatters.get(zone);
  if (entry === undefined) {
    try { entry = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }); } catch (_e) { entry = null; }
    if (formatters.size >= 600) formatters.clear();
    formatters.set(zone, entry);
  }
  return entry;
}

// A real IANA zone ("Africa/Accra", "America/Argentina/Buenos_Aires", "UTC"), nothing else:
// offsets like "+05:00" and abbreviations like "EST" are refused so what is saved is always a
// zone with a name people can look up.
const ZONE_SHAPE = /^(UTC|[A-Za-z][A-Za-z_]*(\/[A-Za-z0-9_+-]+){1,2})$/;
function validZone(zone) {
  if (typeof zone !== "string") return false;
  const z = zone.trim();
  if (!z || z.length > 64 || !ZONE_SHAPE.test(z)) return false;
  return formatterFor(z) !== null;
}

// ----- countries ---------------------------------------------------------------------------

const squash = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");

const ALIASES = {
  usa: "US", unitedstatesofamerica: "US", us: "US", america: "US",
  uk: "GB", greatbritain: "GB", england: "GB", scotland: "GB", wales: "GB", northernireland: "GB",
  ivorycoast: "CI", cotedivoire: "CI",
  czechrepublic: "CZ", czechia: "CZ",
  southkorea: "KR", republicofkorea: "KR", korea: "KR", northkorea: "KP",
  russia: "RU", russianfederation: "RU", vietnam: "VN", laos: "LA", syria: "SY", iran: "IR", tanzania: "TZ",
  bolivia: "BO", venezuela: "VE", moldova: "MD", brunei: "BN", macedonia: "MK", northmacedonia: "MK",
  capeverde: "CV", caboverde: "CV", swaziland: "SZ", eswatini: "SZ", burma: "MM", myanmar: "MM",
  congodr: "CD", drcongo: "CD", democraticrepublicofthecongo: "CD", congokinshasa: "CD", drc: "CD",
  congorepublic: "CG", republicofthecongo: "CG", congobrazzaville: "CG",
  gambia: "GM", thegambia: "GM", bahamas: "BS", thebahamas: "BS", turkiye: "TR", palestine: "PS", timorleste: "TL", easttimor: "TL",
  saotomeandprincipe: "ST", unitedarabemirates: "AE", uae: "AE", hongkong: "HK", macau: "MO", taiwan: "TW", kosovo: "XK",
};

let byName = null;
function nameIndex() {
  if (byName) return byName;
  const map = new Map();
  const add = (name, code) => { const k = squash(name); if (k && !map.has(k)) map.set(k, code); };
  let display = null;
  try { display = new Intl.DisplayNames("en", { type: "region" }); } catch (_e) { display = null; }
  for (const [code, info] of Object.entries(COUNTRIES)) {
    add(info.name, code);
    if (display) { try { add(display.of(code), code); } catch (_e) { /* not a region Intl knows */ } }
  }
  try {
    const { COUNTRY_NAME_LOOKUP } = require("./countries");
    for (const [code, name] of Object.entries(COUNTRY_NAME_LOOKUP)) add(name, code);
  } catch (_e) { /* the pricing list is optional here */ }
  for (const [k, code] of Object.entries(ALIASES)) if (!map.has(k)) map.set(k, code);
  byName = map;
  return byName;
}

// "gh", "GH", "Ghana", "United States" -> "GH" / "US". "" when it isn't a country we know.
function normalizeCountry(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw) return "";
  const upper = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper) && COUNTRIES[upper]) return upper;
  return nameIndex().get(squash(raw)) || "";
}

const isKnownCountry = (country) => Boolean(COUNTRIES[normalizeCountry(country)]);

function countryName(country) {
  const code = normalizeCountry(country);
  return code ? COUNTRIES[code].name : "";
}

// ----- the table's questions ---------------------------------------------------------------

// A country's zones, the main one first. A copy: callers may sort or filter it.
function zonesFor(country) {
  const code = normalizeCountry(country);
  return code ? COUNTRIES[code].zones.slice() : [];
}

// The zone a school in that country starts with: Ghana "Africa/Accra", the United States
// "America/New_York". Blank, unknown or zoneless countries give UTC.
function defaultZoneFor(country) {
  const code = normalizeCountry(country);
  return (code && COUNTRIES[code].zones[0]) || FALLBACK_ZONE;
}

function isZoneOfCountry(country, zone) {
  const code = normalizeCountry(country);
  return Boolean(code) && typeof zone === "string" && COUNTRIES[code].zones.includes(zone.trim());
}

// A country with one zone has nothing to choose (Ghana, Nigeria, Kenya).
const isSingleZone = (country) => zonesFor(country).length <= 1;

// "GMT+0", "GMT-5", "GMT+5:30" for a zone at a moment (summer time moves it).
function offsetText(zone, at = new Date()) {
  const f = validZone(zone) ? formatterFor(zone) : null;
  if (!f) return "GMT+0";
  try {
    const part = f.formatToParts(at instanceof Date ? at : new Date(at)).find((p) => p.type === "timeZoneName");
    const m = /GMT([+−-])(\d{1,2})(?::(\d{2}))?/.exec(String((part && part.value) || "").replace("−", "-"));
    if (!m) return "GMT+0";
    const hours = String(Number(m[2]));
    return `GMT${m[1] === "-" ? "-" : "+"}${hours}${m[3] && m[3] !== "00" ? ":" + m[3] : ""}`;
  } catch (_e) {
    return "GMT+0";
  }
}

// "Accra (GMT+0)", "Buenos Aires (GMT-3)", "UTC (GMT+0)". Blank for something that isn't a zone.
function label(zone, at = new Date()) {
  if (!validZone(zone)) return "";
  const names = zone.split("/").map((part) => part.replace(/_/g, " "));
  // "Center, North Dakota" rather than a bare "Center"; Argentina's zones are named by city alone.
  const city = names.length === 3 && names[1] !== "Argentina" ? `${names[2]}, ${names[1]}` : names[names.length - 1];
  return `${city} (${offsetText(zone, at)})`;
}

// What a Settings select offers: only this country's zones, the main one first.
function choicesFor(country, at = new Date()) {
  return zonesFor(country).map((zone) => ({ zone, label: label(zone, at) }));
}

const allCountries = () => Object.entries(COUNTRIES).map(([code, c]) => ({ code, name: c.name, zones: c.zones.slice() }));

// ----- how dates are written there ---------------------------------------------------------

// The date formats a school can choose (organizations.date_display_format): dd_mm_yyyy,
// mm_dd_yyyy, yyyy_mm_dd. Most of the world writes the day first; these write the month first
// or the year first. A short fixed list rather than Intl's locale data on purpose: CLDR's English
// for Ghana and Zimbabwe says year-first, which no school there uses.
const MONTH_FIRST = new Set(["US", "PH", "CA", "FM", "MH", "PW", "GU", "MP", "AS", "VI", "UM"]);
const YEAR_FIRST = new Set(["CN", "JP", "KR", "KP", "TW", "HU", "LT", "MN", "HK", "MO"]);

function dateFormatFor(country) {
  const code = normalizeCountry(country);
  if (MONTH_FIRST.has(code)) return "mm_dd_yyyy";
  if (YEAR_FIRST.has(code)) return "yyyy_mm_dd";
  return "dd_mm_yyyy";
}

module.exports = {
  FALLBACK_ZONE,
  validZone,
  normalizeCountry,
  isKnownCountry,
  countryName,
  zonesFor,
  defaultZoneFor,
  isZoneOfCountry,
  isSingleZone,
  offsetText,
  label,
  choicesFor,
  allCountries,
  dateFormatFor,
  tzVersion: DATA.version,
};
