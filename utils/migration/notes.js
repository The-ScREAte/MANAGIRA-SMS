"use strict";
// What a school's old system had about a student that Managira has no place for goes into that student's
// Notes (feature student_notes, utils/studentNotes.js) instead of staying only in the read-only archive:
// columns the school kept as details, lists that fit no feature or form, and a parent's extra columns, grouped
// by topic into clear sections. This file only DECIDES and WRITES THE WORDS (pure, no database); the go-live
// (utils/dataMigration.js loadLive) collects the items and stores the notes, and runImport counts them for the
// Review line.
//
// What never goes in (it keeps its own handling): codes, PINs, passwords, Social Security and identity numbers, any detail
// marked restricted (medical, special education, discipline, race and ethnicity, programs), custody and pickup lists (alerts),
// lists marked restricted, logs a system wrote by itself, family-wide lists, and anything the school left out or archived on
// purpose. What is not restricted but reads as health, special education or behavior (a list of that topic, a column of that
// kind, a comment saying so) is written to a note for managers and supervisors only.
const ps = require("./powerschool");
const lists = require("./lists");
const oldForms = require("./forms");

const TITLE = "From your old system";
const TITLE_MANAGERS = "From your old system (managers only)";
const TITLE_MORE = "(continued)";
const TITLE_UPDATE = "(update)";
const MAX_PART_CHARS = 10000; // of plain text in one note (the notes limit is 20,000)
const MAX_ITEM_CHARS = 6000; // one entry never grows past this: a wider one continues in the next entry, so no note is ever too long to keep
const MAX_PARTS = 3; // notes per audience for one student
const MAX_ITEMS = 400; // entries per student: beyond it the rest stay in the archive and a line says how many
const ARCHIVE_NAME = "Records from your old system";

const ORDER = ["Other details", ...oldForms.TOPIC_ORDER, "Parents & contacts"];
// Topics whose text only managers and supervisors read, and what a restricted column kind is called.
const MANAGER_TOPICS = new Set(["Health", "Special education & support", "Behavior & counseling"]);
const KIND_TOPIC = { medical: "Health", sped: "Special education & support", discipline: "Behavior & counseling" };
const KEPT_KINDS = new Set(Object.keys(KIND_TOPIC)); // every other sensitive kind is never written to a note

const squash = (v) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim();
// What an export writes where it has nothing: "n/a", "none", "unknown", dashes, "000-000-0000".
const JUNK = /^(n\/?a|na|none|null|nil|unknown|tbd|tba|undefined|not (available|applicable|provided|given)|no (data|value|info(rmation)?)|-+|\.+|x+|\?+|_+|0+(-0+)*)$/i;
const isJunk = (value) => { const v = squash(value); return !v || JUNK.test(v) || /^(\d)\1{6,}$/.test(v.replace(/\D/g, "")) && /^[\d\s()+.-]+$/.test(v); };

// Dates that say when something HAPPENED to the student; a birthday, a renewal or an expiry date is a detail, not the day of the entry.
const NOT_THE_DAY = /birth|dob|expir|next|follow|renew|until|ending|exit|graduat|anniversar|valid/i;
const LEADING = /^(title|name|item|book|device|subject|event|activity|reason|type|category|description|what)\b/i;
const labelOf = (column) => squash(String(column || "").replace(/^\[[^\]]*\]\s*/, "").replace(/^[A-Za-z]+\./, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " ")).replace(/^./, (c) => c.toUpperCase()).slice(0, 80);
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayText = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? `${MONTH[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : ""; };
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const html = (text) => esc(text).replace(/\r\n?|\n/g, "<br>");

// ---- which lists and columns --------------------------------------------------------------------------------------
// Whether a list's rows may be written to notes: about a student themselves (not a parent's or a family's), nothing
// restricted, not a log a system wrote by itself, and not one of Managira's own features (those load there).
// Lists about custody, court orders and who may collect a child never go in a note: they are alerts on the student.
const CUSTODY_LIST = /custody|court|restrain|protective|pick_?up|release|authori[sz]ed|dismissal|legal/i;
function listEligible(list) {
  if (!list || list.restricted || list.feature) return false;
  if (CUSTODY_LIST.test(lists.baseName(list.name || list.label) || String(list.label || ""))) return false;
  if (list.via && list.via !== "student" && list.via !== "none") return false;
  if (list.perStudent === false) return false;
  return !oldForms.suggest(list).fixed;
}
// A kept column: { label, kind } or null when its values never go in a note.
// Words that make a column an access code or credential, whatever the system calls it ("Portal PIN", "Door code").
const SECRET_NAME = /(^|[^a-z])(pin|pwd|password|passcode|passphrase|combination|login|username|token|secret|(access|security|door|locker|gate|entry|alarm|wifi|wi-fi|unlock|activation|verification)[ _-]?code)([^a-z]|$)|pincode/i;
function columnOf(column, value) {
  if (oldForms.onlyTheStudent(column) || SECRET_NAME.test(String(column).replace(/([a-z])([A-Z])/g, "$1 $2"))) return null;
  const kind = ps.sensitiveOf(column, [value]);
  if (kind && !KEPT_KINDS.has(kind)) return null;
  return { label: labelOf(column), kind: kind || null };
}
// Words that make a free-text comment health, support or behavior information: only managers and supervisors read it.
const PRIVATE_TEXT = /\b(allerg\w*|asthma\w*|diabet\w*|epipen|inhaler|medicat\w*|seizure\w*|diagnos\w*|adhd|autis\w*|anxiety|depress\w*|therap\w*|counsel\w*|iep|504|special ed\w*|accommodation\w*|suspen\w*|expel\w*|expul\w*|detention|disciplin\w*|referral|abuse\w*|neglect\w*|custody|court|probation|police|incident)\b/i;
const textIsPrivate = (value) => PRIVATE_TEXT.test(String(value || ""));
const topicOfKind = (kind) => KIND_TOPIC[kind] || null;

// ---- the items ----------------------------------------------------------------------------------------------------
// An item: { audience: 'staff' | 'managers', topic, heading (a list's name or ""), lead, date (ISO or ""), pairs: [[label, value]] }.
// A column the school kept as a detail (its value on the student). A detail marked restricted (a code, a PIN, an ID
// number, medical, special education, discipline, race, a program) stays only where restricted details are kept.
function extraItem(label, item) {
  const value = squash(item && item.value);
  const name = squash(label).slice(0, 80);
  if (!name || isJunk(value) || (item && item.sensitive)) return null;
  const kind = ps.sensitiveOf(name, [value]);
  if ((kind && !KEPT_KINDS.has(kind)) || SECRET_NAME.test(name)) return null;
  const managers = Boolean(kind) || textIsPrivate(value);
  return { audience: managers ? "managers" : "staff", topic: kind ? topicOfKind(kind) : "Other details", heading: "", lead: "", date: "", pairs: [[name, value]] };
}
// An item with no pairs is nothing; one wider than MAX_ITEM_CHARS continues as more entries of the same kind.
function chunk(item) {
  if (!item.pairs.length) return null;
  const out = [];
  let pairs = [];
  let used = 0;
  for (const pair of item.pairs) {
    const size = pair[0].length + pair[1].length + 6;
    if (pairs.length && used + size > MAX_ITEM_CHARS) { out.push({ ...item, pairs }); pairs = []; used = 0; }
    pairs.push(pair); used += size;
  }
  out.push({ ...item, pairs });
  return out;
}
// One row of a list kept for its student.
function rowItem(listLabel, row, { isoDate = () => "" } = {}) {
  const heading = squash(listLabel).slice(0, 120);
  const topic = oldForms.topicOf(listLabel);
  let managers = MANAGER_TOPICS.has(topic);
  let date = "";
  let dateColumn = null;
  const entries = Object.entries(row || {});
  for (const [column, value] of entries) {
    const name = String(column).replace(/^\[[^\]]*\]/, "");
    if (!/(^|[^a-z])(date|day|dated|when|on)([^a-z]|$)|(date|day)$/i.test(name) || NOT_THE_DAY.test(name) || isJunk(value)) continue;
    const iso = isoDate(squash(value));
    if (iso && iso !== "invalid") { date = iso; dateColumn = column; break; }
  }
  const pairs = [];
  for (const [column, value] of entries) {
    if (column === dateColumn || isJunk(value)) continue;
    const kept = columnOf(column, value);
    if (!kept) continue;
    if ((kept.kind && KIND_TOPIC[kept.kind]) || textIsPrivate(value)) managers = true;
    pairs.push([kept.label, squash(value).slice(0, 2000)]);
  }
  // A row comes back from storage with its columns in no set order: what it is about leads.
  const first = (p) => (LEADING.test(p[0]) ? 0 : 1);
  pairs.sort((a, b) => first(a) - first(b));
  return chunk({ audience: managers ? "managers" : "staff", topic, heading, lead: "", date, pairs });
}
// What a parent's extra columns say (their name and relationship lead the line).
function parentItem(name, relationship, archive) {
  const pairs = [];
  for (const group of Object.values(archive || {})) {
    for (const [column, value] of Object.entries(group && typeof group === "object" ? group : {})) {
      if (isJunk(value)) continue;
      const kept = columnOf(column, value);
      if (kept) pairs.push([kept.label, squash(value).slice(0, 1000)]);
    }
  }
  const who = squash(name);
  if (!who) return null;
  return chunk({ audience: "staff", topic: "Parents & contacts", heading: "", lead: `${who}${relationship ? ` (${squash(relationship)})` : ""}`, date: "", pairs });
}

// ---- the collector: items per student, de-duplicated and bounded ---------------------------------------------------
function collector() {
  const byStudent = new Map();
  return {
    add(studentId, given) {
      if (!studentId || !given) return;
      for (const item of Array.isArray(given) ? given : [given]) this.addOne(studentId, item);
    },
    addOne(studentId, item) {
      let one = byStudent.get(studentId);
      if (!one) byStudent.set(studentId, (one = { items: [], seen: new Set(), more: 0 }));
      const key = `${item.audience}|${item.topic}|${item.heading}|${item.lead}|${item.date}|${item.pairs.map((p) => `${p[0]}=${p[1]}`).join("&")}`.toLowerCase();
      if (one.seen.has(key)) return; // the same line twice says it once
      one.seen.add(key);
      if (one.items.length >= MAX_ITEMS) { one.more += 1; return; }
      one.items.push(item);
    },
    students() { return [...byStudent.keys()]; },
    size() { return byStudent.size; },
    itemsOf(studentId) { return byStudent.get(studentId) || null; },
    get(studentId, { today = "" } = {}) { return build(byStudent.get(studentId), { today }); },
  };
}

// ---- the words ----------------------------------------------------------------------------------------------------
const lineOf = (item) => {
  const pairs = item.pairs.map(([label, value]) => `<strong>${esc(label)}:</strong> ${html(value)}`).join(" · ");
  const lead = item.lead ? `<strong>${esc(item.lead)}</strong> — ` : item.date ? `<strong>${esc(dayText(item.date))}</strong> — ` : "";
  return `<li>${lead}${pairs}</li>`;
};
const sizeOf = (item) => item.pairs.reduce((n, [l, v]) => n + l.length + v.length + 6, 24) + item.lead.length;

// One audience's items, in order: topic, then list, then newest first; and cut into notes that each fit.
function partsOf(items, { today = "", more = 0 } = {}) {
  const rank = (t) => { const i = ORDER.indexOf(t); return i < 0 ? ORDER.length : i; };
  const sorted = items.map((item, i) => ({ item, i })).sort((a, b) => rank(a.item.topic) - rank(b.item.topic)
    || a.item.heading.localeCompare(b.item.heading) || (b.item.date || "").localeCompare(a.item.date || "") || a.i - b.i).map((x) => x.item);
  const intro = `<p>Brought over from your old system${today ? ` on ${esc(dayText(today))}` : ""}. Managira has no field for this information, so it is kept here. The complete records are in ${esc(ARCHIVE_NAME)}.</p>`;
  const parts = [];
  let current = null;
  let used = 0;
  let left = sorted.length;
  for (const item of sorted) {
    if (!current || used + sizeOf(item) > MAX_PART_CHARS) {
      if (parts.length >= MAX_PARTS) break;
      current = []; parts.push(current); used = 0;
    }
    current.push(item); used += sizeOf(item); left -= 1;
  }
  const hidden = left + more; // entries over the caps: said, never dropped without a word
  return parts.map((part, n) => {
    let body = n === 0 ? intro : "";
    let topic = null;
    let heading = null;
    let open = false;
    const close = () => { if (open) { body += "</ul>"; open = false; } };
    for (const item of part) {
      if (item.topic !== topic) { close(); body += `<h3>${esc(item.topic)}</h3>`; topic = item.topic; heading = null; }
      if (item.heading !== heading) { close(); heading = item.heading; if (heading) body += `<h4>${esc(heading)}</h4>`; }
      if (!open) { body += "<ul>"; open = true; }
      body += lineOf(item);
    }
    close();
    if (n === parts.length - 1 && hidden > 0) body += `<p>And ${hidden.toLocaleString("en-US")} more ${hidden === 1 ? "entry is" : "entries are"} in ${esc(ARCHIVE_NAME)}.</p>`;
    return body;
  });
}

// The notes for one student: [{ slot, title, html, visibility }], staff note(s) first. `slot` keeps a note the same note
// when the migration is applied again ("staff:1", "managers:1", "staff:2" for a long one).
function build(one, { today = "" } = {}) {
  if (!one || !one.items.length) return [];
  const out = [];
  for (const audience of ["staff", "managers"]) {
    const items = one.items.filter((x) => x.audience === audience);
    if (!items.length) continue;
    const parts = partsOf(items, { today, more: audience === "staff" ? one.more : 0 });
    parts.forEach((body, n) => {
      const base = audience === "managers" ? TITLE_MANAGERS : TITLE;
      out.push({ slot: `${audience}:${n + 1}`, title: n === 0 ? base : `${base} ${TITLE_MORE}`, html: body, visibility: audience });
    });
  }
  if (one.more && !one.items.some((x) => x.audience === "staff") && out.length) {
    const last = out[out.length - 1];
    last.html += `<p>And ${one.more.toLocaleString("en-US")} more ${one.more === 1 ? "entry is" : "entries are"} in ${esc(ARCHIVE_NAME)}.</p>`;
  }
  return out;
}

module.exports = {
  TITLE, TITLE_MANAGERS, TITLE_UPDATE, ARCHIVE_NAME, MAX_PART_CHARS, MAX_PARTS, MAX_ITEMS, KEPT_KINDS,
  isJunk, labelOf, dayText, listEligible, columnOf, extraItem, rowItem, parentItem, collector, build,
};
