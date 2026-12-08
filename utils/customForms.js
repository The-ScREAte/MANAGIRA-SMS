"use strict";
// The Custom editor. A school designs a section of fields about its
// students, says where it lives (the classroom, the parent, student or driver portal), for which
// classes, and how often it's collected: once, every term, every school year, or many times (a
// log). A section collected once per student can lock when it's sent. Fields are stored with the
// section (custom_sections, extra choices in `options`); answers are custom_section_entries, each
// tagged with the term and school year it was given in.
//
// Answers are read in the editor (Answers: download, remind), on the classroom Forms tab, on
// report cards (`reportCardSections`) and in Report Builder (Students, Custom forms).
//
// Two things happen on their own, with nothing to set up: when a parent, student or driver sends
// a form, the class's main teacher hears of it; and families who haven't filled in a required
// form hear once, two days before its deadline (custom_section_runs keeps it to once).
//
// A section filled in by staff, a parent or a student can also have approval steps after it is sent
// (feature form_flows, utils/formFlows.js): section.flow, started from saveEntry, shown with each answer.
//
// A school's sections are cached for a few seconds (BoundedMap, dropped on every save), and every
// list is read in one statement however many sections or students there are.
//
// The pure parts (normalizing a section or an entry, deciding which fields show) are exported for
// the tests and the pages; the browser renderer (public/js/customFormRender.js) applies the same
// visibility rules.

const crypto = require("crypto");
const { BoundedMap } = require("./boundedMap");

// ── What a section can hold ──────────────────────────────────────────────────────────────
const FIELD_TYPES = {
  text: { label: "Text – single line" },
  textarea: { label: "Text – multiple lines" },
  number: { label: "Number" },
  date: { label: "Date" },
  time: { label: "Time" },
  yesno: { label: "Yes / No" },
  choice: { label: "Dropdown list", options: true },
  checklist: { label: "Checklist (pick several)", options: true },
  rating: { label: "Rating (1–5)" },
  email: { label: "Email" },
  phone: { label: "Phone" },
  url: { label: "Link" },
  file: { label: "File upload" },
  signature: { label: "Signature" },
  seat: { label: "Seat (seating chart)" },
  // A price a family pays (feature form_payments, utils/formPayAmount.js): only in a parent or student portal form.
  payment: { label: "Payment" },
  instructions: { label: "Instructions", input: false },
};
// Section icons (drawn by public/js/customFormRender.js), in the order the picker shows them.
const ICONS = ["form", "clipboard", "check", "survey", "star", "medal", "trophy", "flag", "calendar", "time", "bell", "megaphone",
  "health", "medicine", "thermometer", "bandage", "heart", "shield", "alert", "eye", "consent", "lock", "key", "pin",
  "lunch", "apple", "water", "seat", "groups", "meeting", "behaviour", "chat", "phone", "email",
  "book", "pencil", "cap", "laptop", "science", "art", "music", "sports", "globe", "sun",
  "bus", "pickup", "home", "camera", "shirt", "box", "ticket", "gift", "money"];
const OPS = ["is", "is_not", "contains", "filled", "empty", "more", "less"];
// Where a section lives: the classroom (staff), the parent, student or driver portal.
const FILLED_BY = ["staff", "parent", "student", "driver", "website"];
// A section that lives on the school website (feature public_forms) is filled in by anyone who
// visits: only plain answers, never files, signatures, seats or ratings.
const WEBSITE_TYPES = new Set(["text", "textarea", "number", "date", "email", "phone", "choice", "yesno", "checklist", "instructions"]);
const REPEATS = ["day", "week", "term", "year"];
// Fields answered with a tap. A section made only of these (a few, none shown on a condition)
// is "quick": its list carries each student's answer, so a class can be filled in on one screen
// (inline, as a seating chart, in groups, or as a column on the attendance page).
const QUICK_TYPES = new Set(["yesno", "choice", "rating", "seat"]);
const MAX_QUICK_FIELDS = 4;
const MAX_SEAT = 40;
// Icons an answer can show (a dropdown's choices shown as icons; Yes / No as a tick and a cross).
const ANSWER_ICONS = ["check", "close", "none", "lunch", "bag", "apple", "water", "home", "bus", "pickup", "star", "heart",
  "smile", "meh", "frown", "thumbsUp", "thumbsDown", "flag", "health", "medicine", "book", "pencil", "music", "sports", "art",
  "science", "groups", "sun", "time", "alert", "lock", "money"];
const MAX_SECTIONS = 200;
const MAX_FIELDS = 80;
const MAX_FILES = 5;
// Report-card remarks (feature report_remarks_forms). A typed field of a classroom section on
// report cards can print as one of the card's remarks: the four built-in ones, or one of the
// school's own remark types ("custom:principal-remark", Report Settings › Custom Remarks).
const REMARK_SLOTS = ["teacher", "conduct", "interest", "attitude"];
// The built-in section every school has (options.builtin), and the names it has had.
const BUILTIN_REMARKS = "report_remarks";
const REMARKS_NAME = "Report remarks";
const REMARKS_OLD_NAMES = ["Report card remarks", "Report remarks"];
const REMARK_LABELS = { teacher: "Teacher's Remarks", conduct: "Conduct Remarks", interest: "Interest Remarks", attitude: "Attitude Remarks" };
const remarkSlot = (value) => {
  const slot = String(value || "").trim().toLowerCase();
  return REMARK_SLOTS.includes(slot) || /^custom:[a-z0-9][a-z0-9_-]{0,59}$/.test(slot) ? slot : "";
};
// Phrases a typed field offers to tap (a remark's ready-made remarks).
const MAX_SUGGESTIONS = 40;

const text = (value, max) => String(value == null ? "" : value).replace(/\r\n/g, "\n").trim().slice(0, max);
const intOr = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const newId = (prefix) => `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
const ID = /^f_[a-z0-9]{4,16}$/;

// "Severity of injury" -> "severityOfInjury": the field's name in {{tags}}.
function keyFrom(label) {
  // A name typed as one word keeps its capitals ("hasAllergies"); anything else is camel-cased.
  const raw = String(label || "").trim();
  if (/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(raw)) return raw[0].toLowerCase() + raw.slice(1);
  const words = String(label || "").normalize("NFKD").replace(/[^\w\s]/g, " ").trim().split(/[\s_]+/).filter(Boolean).slice(0, 6);
  const key = words.map((word, i) => (i ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase())).join("").replace(/^\d+/, "");
  return key.slice(0, 40) || "field";
}

// ── Sections ─────────────────────────────────────────────────────────────────────────────
function normalizeCondition(raw, fieldIds) {
  if (!raw || typeof raw !== "object" || !fieldIds.has(String(raw.field))) return null;
  const op = OPS.includes(raw.op) ? raw.op : "is";
  return {
    action: raw.action === "hide" ? "hide" : "show",
    field: String(raw.field),
    op,
    value: ["filled", "empty"].includes(op) ? "" : text(raw.value, 200),
  };
}

function normalizeField(raw, used) {
  const type = FIELD_TYPES[raw && raw.type] ? raw.type : "text";
  const label = text(raw.label, 200) || FIELD_TYPES[type].label;
  let id = ID.test(String(raw.id || "")) ? String(raw.id) : newId("f");
  while (used.ids.has(id)) id = newId("f");
  used.ids.add(id);
  let key = keyFrom(raw.key || label);
  for (let n = 2; used.keys.has(key); n += 1) key = `${keyFrom(raw.key || label)}${n}`;
  used.keys.add(key);
  const field = {
    id,
    type,
    label,
    key,
    help: text(raw.help, 1000),
    required: FIELD_TYPES[type].input !== false && raw.required === true,
    retired: raw.retired === true,
    width: raw.width === "half" ? "half" : "full",
    notes: text(raw.notes, 1000),
    cond: raw.cond || null, // checked once every field is known
  };
  if (FIELD_TYPES[type].options) {
    const seen = new Set();
    field.options = (Array.isArray(raw.options) ? raw.options : [])
      .map((option) => text(option, 120))
      .filter((option) => option && !seen.has(option.toLowerCase()) && seen.add(option.toLowerCase()))
      .slice(0, 60);
    if (type === "choice") {
      // Dropdown, plain-text buttons, or icon buttons (each choice may carry an icon).
      field.display = ["buttons", "icons"].includes(raw.display) ? raw.display : "dropdown";
      if (field.display === "icons") {
        const given = raw.icons && typeof raw.icons === "object" ? raw.icons : {};
        field.icons = Object.fromEntries(field.options.filter((option) => ANSWER_ICONS.includes(given[option])).map((option) => [option, given[option]]));
      }
    }
  }
  // Yes / No as words or as a tick and a cross; a seat on the chart with the student's photo or name only.
  if (type === "yesno" && raw.display === "icons") field.display = "icons";
  if (type === "seat" && raw.display === "names") field.display = "names";
  if (type === "instructions") field.help = text(raw.help, 4000);
  // A Payment field's prices (the family's amount is always worked out on the server from these).
  if (type === "payment") field.pay = require("./formPayAmount").normalizePay(raw.pay);
  // A typed answer may offer phrases to tap (each fills the answer or is added to it), and may
  // print as a report-card remark (normalizeSection keeps that only where it fits).
  if (type === "text" || type === "textarea") {
    const seen = new Set();
    const suggestions = (Array.isArray(raw.suggestions) ? raw.suggestions : [])
      .map((item) => text(item, 300).replace(/\s+/g, " "))
      .filter((item) => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()))
      .slice(0, MAX_SUGGESTIONS);
    if (suggestions.length) field.suggestions = suggestions;
    const slot = remarkSlot(raw.printsAs);
    if (slot) field.printsAs = slot;
  }
  return field;
}

// A section made from a list a school brought from its old system (utils/migration/forms.js):
// which list, and the column each field came from. Shown in a group of its own; kept on every save.
function originOf(raw) {
  if (!raw || typeof raw !== "object" || raw.kind !== "old_system") return null;
  const columns = raw.columns && typeof raw.columns === "object" ? raw.columns : {};
  return {
    kind: "old_system",
    list: text(raw.list, 200),
    columns: Object.fromEntries(Object.entries(columns).filter(([id, column]) => ID.test(id) && typeof column === "string").slice(0, MAX_FIELDS).map(([id, column]) => [id, text(column, 200)])),
    // The field whose date says when each old row was (the entry's day).
    dateField: ID.test(String(raw.dateField || "")) ? String(raw.dateField) : null,
  };
}

// A section as the editor sent it, made safe and complete. Unknown values fall back to defaults.
function normalizeSection(raw = {}) {
  const used = { ids: new Set(), keys: new Set() };
  const web = raw.filledBy === "website";
  // A Payment field lives only in a form a parent or a student fills in.
  const payable = raw.filledBy === "parent" || raw.filledBy === "student";
  const fields = (Array.isArray(raw.fields) ? raw.fields : []).filter((field) => !web || WEBSITE_TYPES.has(field && field.type))
    .filter((field) => payable || !field || field.type !== "payment")
    .slice(0, MAX_FIELDS).map((field) => normalizeField(field || {}, used));
  const fieldIds = new Set(fields.map((field) => field.id));
  fields.forEach((field) => {
    const cond = normalizeCondition(field.cond, fieldIds);
    field.cond = cond && cond.field !== field.id ? cond : null;
  });
  const filledBy = FILLED_BY.includes(raw.filledBy) ? raw.filledBy : "staff";
  // Deadlines and "required" are for what families and students fill in.
  const portal = filledBy === "parent" || filledBy === "student";
  const dueDate = portal && DAY.test(String(raw.dueDate || "")) ? String(raw.dueDate) : null;
  const multiple = !web && raw.multiple === true;
  const repeat = !multiple && REPEATS.includes(raw.repeat) ? raw.repeat : "";
  const tell = raw.tell && typeof raw.tell === "object" ? raw.tell : {};
  const via = raw.via && typeof raw.via === "object" ? raw.via : {};
  // Prints on report cards (never a list, a daily or weekly count, or a protected section).
  const reportCard = !web && !multiple && raw.protected !== true && raw.reportCard === true && repeat !== "day" && repeat !== "week";
  // "Prints as" a remark belongs to a classroom section on report cards: one field per remark,
  // the first one wins.
  const slotsTaken = new Set();
  fields.forEach((field) => {
    if (!field.printsAs) return;
    if (!reportCard || filledBy !== "staff" || field.retired || slotsTaken.has(field.printsAs)) delete field.printsAs;
    else slotsTaken.add(field.printsAs);
  });
  const siteRaw = raw.site && typeof raw.site === "object" ? raw.site : {};
  return {
    name: text(raw.name, 120) || "Untitled section",
    icon: ICONS.includes(raw.icon) ? raw.icon : "form",
    notes: text(raw.notes, 2000),
    multiple,
    // Locked once sent: it can't be changed and leaves the filler's list.
    once: !web && !multiple && raw.once === true,
    // Collected again every day, week, term or school year (a list just keeps growing).
    repeat: web ? "" : repeat,
    reportCard,
    // Its icon beside each student in the classroom's Students list (a classroom section).
    beside: filledBy === "staff" && raw.beside === true,
    // A column on the attendance page: a classroom section collected every day.
    attendance: filledBy === "staff" && repeat === "day" && raw.attendance === true,
    // Who hears when someone sends it: the class's main teacher (unless switched off) and,
    // when asked, the people who build forms.
    tell: web ? { teacher: false, builders: tell.builders !== false } : { teacher: tell.teacher !== false, builders: tell.builders === true },
    // The website button (a section that lives on the school website): shown or not, and its words.
    site: web ? { button: siteRaw.button !== false, text: text(siteRaw.text, 40) } : { button: false, text: "" },
    // How families hear about a parent form, besides their bell (text and WhatsApp only go out
    // while the school has them switched on).
    via: { email: filledBy === "parent" && via.email === true, sms: filledBy === "parent" && via.sms === true, whatsapp: filledBy === "parent" && via.whatsapp === true },
    // Its own tile or menu item where it lives, instead of sitting under "Forms".
    tile: !web && raw.tile === true,
    filledBy,
    classIds: web ? [] : [...new Set((Array.isArray(raw.classIds) ? raw.classIds : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 500),
    // Whoever fills it in always sees it.
    showParents: !web && (filledBy === "parent" || raw.showParents === true),
    showStudents: !web && (filledBy === "student" || raw.showStudents === true),
    protected: !web && raw.protected === true,
    required: portal && raw.required === true,
    dueDate,
    status: ["draft", "live", "archived"].includes(raw.status) ? raw.status : "draft",
    origin: originOf(raw.origin),
    // What happens to a Payment field's total: a bill on the child's account, or (parents) a bill paid right away.
    payment: paymentOf(raw.payment, filledBy, fields),
    // Approval steps after it's sent (feature form_flows, utils/formFlows.js). undefined = not said: keep what is saved.
    flow: require("./formFlows").cleanFlow(raw.flow, filledBy),
    fields,
  };
}

// "Take payment": "bills" adds a bill to the child's account, "now" (parents only) also takes the parent to pay it.
function paymentOf(raw, filledBy, fields) {
  const mode = raw && typeof raw === "object" ? raw.mode : "";
  if (!["bills", "now"].includes(mode) || !(filledBy === "parent" || filledBy === "student")) return null;
  if (!fields.some((field) => field.type === "payment" && !field.retired)) return null;
  return { mode: mode === "now" && filledBy !== "parent" ? "bills" : mode };
}

// ── Which fields show ───────────────────────────────────────────────────────────────────
const isEmpty = (value) => value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)
  || (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length);

function asText(value) {
  if (value === true) return "yes";
  if (value === false) return "no";
  if (Array.isArray(value)) return value.map((item) => (item && typeof item === "object" ? item.name : item)).join(", ");
  if (value && typeof value === "object") return value.name || "";
  return value === null || value === undefined ? "" : String(value);
}

// Whether a value meets one condition (field op value).
function conditionMet(cond, value) {
  if (!cond) return true;
  const want = String(cond.value || "").trim().toLowerCase();
  if (cond.op === "filled") return !isEmpty(value);
  if (cond.op === "empty") return isEmpty(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item && typeof item === "object" ? item.name : item).toLowerCase());
    if (cond.op === "contains" || cond.op === "is") return items.includes(want);
    if (cond.op === "is_not") return !items.includes(want);
    return false;
  }
  const have = asText(value).trim().toLowerCase();
  if (cond.op === "is") return have === want;
  if (cond.op === "is_not") return have !== want;
  if (cond.op === "contains") return have.includes(want);
  if (cond.op === "more" || cond.op === "less") {
    if (isEmpty(value)) return false;
    const a = Number(have);
    const b = Number(want);
    if (Number.isFinite(a) && Number.isFinite(b) && have !== "" && want !== "") return cond.op === "more" ? a > b : a < b;
    return cond.op === "more" ? have > want : have < want; // dates as YYYY-MM-DD
  }
  return false;
}

// A field shows when it has no condition, or its condition (on a field that itself shows) holds.
function isVisible(field, data, byId, depth = 0) {
  if (!field || field.retired) return false;
  if (!field.cond || depth > 10) return true;
  const control = byId.get(field.cond.field);
  if (!control) return true;
  const value = isVisible(control, data, byId, depth + 1) ? data[control.id] : null;
  const met = conditionMet(field.cond, value);
  return field.cond.action === "hide" ? !met : met;
}

// ── Entries ──────────────────────────────────────────────────────────────────────────────
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanValue(field, raw, { organizationId, previous }) {
  if (raw === undefined || raw === null || raw === "") return { value: null };
  switch (field.type) {
    case "text": return { value: text(raw, 2000) || null };
    case "textarea": return { value: text(raw, 10000) || null };
    case "number": {
      const n = Number(String(raw).replace(/,/g, ""));
      return Number.isFinite(n) ? { value: n } : { error: `${field.label}: enter a number.` };
    }
    case "date": {
      const v = String(raw);
      const real = DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
      return real ? { value: v } : { error: `${field.label}: choose a date.` };
    }
    case "time": {
      const v = String(raw);
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? { value: v } : { error: `${field.label}: choose a time.` };
    }
    case "yesno": {
      const v = String(raw).toLowerCase();
      if (raw === true || v === "yes" || v === "true") return { value: true };
      if (raw === false || v === "no" || v === "false") return { value: false };
      return { value: null };
    }
    case "choice": {
      const pick = text(raw, 120);
      return field.options.includes(pick) ? { value: pick } : { error: `${field.label}: choose one of the options.` };
    }
    case "checklist": {
      const picks = (Array.isArray(raw) ? raw : [raw]).map((item) => text(item, 120)).filter((item) => field.options.includes(item));
      return { value: picks.length ? [...new Set(picks)] : null };
    }
    case "rating": {
      const n = Number.parseInt(raw, 10);
      return n >= 1 && n <= 5 ? { value: n } : { value: null };
    }
    case "email": {
      const v = text(raw, 200);
      return EMAIL.test(v) ? { value: v } : { error: `${field.label}: enter an email address.` };
    }
    case "phone": {
      const v = text(raw, 40);
      return /^[0-9+()\-.\s]{5,40}$/.test(v) ? { value: v } : { error: `${field.label}: enter a phone number.` };
    }
    case "url": {
      const v = text(raw, 1000);
      return /^https?:\/\/[^\s]+$/i.test(v) ? { value: v } : { error: `${field.label}: enter a link starting with https://` };
    }
    case "file": {
      const prefix = `custom-forms/${organizationId}/`;
      const files = (Array.isArray(raw) ? raw : []).filter((file) => file && typeof file === "object"
        && String(file.key || "").startsWith(prefix) && String(file.url || "").endsWith(String(file.key)))
        .slice(0, MAX_FILES)
        .map((file) => ({ name: text(file.name, 200) || "File", key: String(file.key), url: String(file.url) }));
      return { value: files.length ? files : null };
    }
    case "seat": {
      const r = Number.parseInt(raw && raw.r, 10);
      const c = Number.parseInt(raw && raw.c, 10);
      return r >= 1 && r <= MAX_SEAT && c >= 1 && c <= MAX_SEAT ? { value: { r, c } } : { value: null };
    }
    case "signature": {
      const name = text(raw && raw.name, 120);
      if (!name) return { value: null };
      if (!(raw && raw.agreed === true)) return { error: `${field.label}: tick the box to sign.` };
      const kept = previous && previous.name === name && previous.at ? previous.at : new Date().toISOString();
      return { value: { name, agreed: true, at: kept } };
    }
    case "payment": {
      const result = require("./formPayAmount").compute(field, raw);
      return result.error ? { error: `${field.label}: ${result.error}` } : { value: result.value };
    }
    default: return { value: null };
  }
}

// What a person sent, checked against the section: values of hidden or retired fields are
// dropped, and a required field that shows must be filled in.
function normalizeEntry(section, payload = {}, { organizationId, previous = {}, partial = false } = {}) {
  const fields = section.fields || [];
  const byId = new Map(fields.map((field) => [field.id, field]));
  const data = {};
  const errors = [];
  // First the raw values (conditions read them), then visibility on the cleaned values.
  fields.forEach((field) => {
    if (FIELD_TYPES[field.type] && FIELD_TYPES[field.type].input === false) return;
    if (field.retired) {
      if (previous[field.id] !== undefined) data[field.id] = previous[field.id]; // kept, not shown
      return;
    }
    const result = cleanValue(field, payload[field.id], { organizationId, previous: previous[field.id] });
    if (result.error) errors.push({ field: field.id, message: result.error });
    else if (result.value !== null) data[field.id] = result.value;
  });
  fields.forEach((field) => {
    if (field.retired || (FIELD_TYPES[field.type] && FIELD_TYPES[field.type].input === false)) return;
    if (!isVisible(field, data, byId)) {
      delete data[field.id];
      for (let i = errors.length - 1; i >= 0; i -= 1) if (errors[i].field === field.id) errors.splice(i, 1);
      return;
    }
    // A quick section is answered a tap at a time, so a row may be saved part done.
    if (!partial && field.required && isEmpty(data[field.id]) && !errors.some((error) => error.field === field.id)) {
      errors.push({ field: field.id, message: `${field.label} is required.` });
    }
  });
  return { data, errors };
}

// A value as words, for notifications, lists, spreadsheets and report cards.
function display(field, value) {
  if (isEmpty(value)) return "";
  if (field && field.type === "yesno") return value ? "Yes" : "No";
  if (field && field.type === "rating") return `${value} / 5`;
  if (field && field.type === "time") {
    const [h, m] = String(value).split(":").map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  if (field && field.type === "signature") return `Signed by ${value.name}`;
  if (field && field.type === "seat") return `Row ${value.r}, seat ${value.c}`;
  if (field && field.type === "payment") return require("./formPayAmount").words(field, value);
  if (field && field.type === "date") {
    const d = new Date(`${value}T00:00:00`);
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  return asText(value);
}

// ── Readiness ────────────────────────────────────────────────────────────────────────────
// The tables and columns come from database/migrations (2026-11-22 to 2026-11-26); until they
// all exist the pages say so instead of failing (checked again each minute).
let tablesReady = false;
let lastCheck = 0;
let checking = null;
function checkTables(db) {
  if (!checking) {
    checking = (db || require("../config/db")).query(
      `SELECT (SELECT COUNT(*) FROM information_schema.tables
                WHERE table_schema = current_schema() AND table_name IN ('custom_sections', 'custom_section_entries', 'custom_section_runs'))
            + (SELECT COUNT(*) FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'custom_sections' AND column_name IN ('once', 'options'))
            + (SELECT COUNT(*) FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'custom_section_entries' AND column_name IN ('term_id', 'entry_date', 'period_key')) AS n`
    ).then(({ rows }) => { tablesReady = Number(rows[0] && rows[0].n) === 8; })
      .catch(() => {})
      .finally(() => { lastCheck = Date.now(); checking = null; });
  }
  return checking;
}
async function ready(db) {
  if (!tablesReady && Date.now() - lastCheck > 60000) await checkTables(db);
  return tablesReady;
}
// For pages and menus that can't wait: the last known answer, checked again in the background.
function readySync() {
  if (!tablesReady && Date.now() - lastCheck > 60000) checkTables();
  return tablesReady;
}
// Report-card remarks collected with the Custom editor, and forms beside each student in the
// classroom (feature report_remarks_forms).
// On for every school: Report remarks is a built-in section (ensureRemarksSection). The feature
// flag report_remarks_forms is kept so it still lists in the admin, but no longer gates anything.
const remarksOn = () => true;

// ── Sections ─────────────────────────────────────────────────────────────────────────────
function fromRow(row) {
  const options = row.options && typeof row.options === "object" ? row.options : {};
  const builtin = options.builtin === BUILTIN_REMARKS;
  return {
    id: Number(row.section_id),
    // One name everywhere: a school's older "Report card remarks" shows as Report remarks.
    name: builtin ? REMARKS_NAME : row.name,
    builtin,
    icon: row.icon,
    notes: row.notes || "",
    multiple: row.multiple,
    once: Boolean(row.once),
    repeat: !row.multiple && REPEATS.includes(options.repeat) ? options.repeat : "",
    reportCard: !row.multiple && !row.protected && options.reportCard === true,
    beside: row.filled_by === "staff" && options.beside === true,
    tile: options.tile === true,
    attendance: row.filled_by === "staff" && options.repeat === "day" && options.attendance === true,
    tell: { teacher: !(options.tell && options.tell.teacher === false), builders: Boolean(options.tell && options.tell.builders === true) },
    site: { button: row.filled_by === "website" && !(options.site && options.site.button === false), text: text(options.site && options.site.text, 40) },
    via: { email: Boolean(options.via && options.via.email), sms: Boolean(options.via && options.via.sms), whatsapp: Boolean(options.via && options.via.whatsapp) },
    filledBy: row.filled_by,
    classIds: (row.class_ids || []).map(Number),
    showParents: row.show_parents,
    showStudents: row.show_students,
    protected: row.protected,
    required: row.required,
    dueDate: row.due_date ? (row.due_date instanceof Date ? row.due_date.toISOString().slice(0, 10) : String(row.due_date).slice(0, 10)) : null,
    status: row.status,
    origin: originOf(options.origin),
    payment: paymentOf(options.payment, row.filled_by, Array.isArray(row.fields) ? row.fields : []),
    flow: require("./formFlows").flowOf(options.flow, row.filled_by),
    fields: Array.isArray(row.fields) ? row.fields : [],
    position: Number(row.position || 0),
    updatedAt: row.updated_at,
  };
}

// A school's sections are read by every bell, portal page and report card, so each server keeps
// them for a few seconds (dropped at once when one is saved here). Callers only read them.
const SECTION_TTL_MS = 20 * 1000;
const sectionCache = new BoundedMap(500);
function forget(organizationId) {
  sectionCache.delete(Number(organizationId));
}
async function listSections(db, organizationId, { status = null, fresh = false } = {}) {
  const key = Number(organizationId);
  let hit = sectionCache.get(key);
  if (fresh || !hit || Date.now() - hit.at > SECTION_TTL_MS) {
    const { rows } = await db.query(
      "SELECT * FROM custom_sections WHERE organization_id = $1 AND status <> 'archived' ORDER BY position, LOWER(name), section_id",
      [key]
    );
    hit = { at: Date.now(), sections: rows.map(fromRow) };
    sectionCache.set(key, hit);
  }
  return status ? hit.sections.filter((section) => section.status === status) : hit.sections;
}

async function getSection(db, organizationId, sectionId) {
  const { rows } = await db.query("SELECT * FROM custom_sections WHERE organization_id = $1 AND section_id = $2", [organizationId, sectionId]);
  return rows[0] ? fromRow(rows[0]) : null;
}

// The built-in Report remarks section: always a classroom section answered once per term that
// prints on report cards, whatever the editor sent. Each field prints as a remark of its own.
const asBuiltinRemarks = (raw) => ({
  ...raw, name: REMARKS_NAME, filledBy: "staff", multiple: false, protected: false, reportCard: true,
  repeat: raw.repeat === "year" ? "year" : "term", classIds: raw.classIds,
});
const remarkTypeKey = (label) => {
  const slug = String(label || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug ? `custom:${slug}` : "";
};
// A field of Report remarks that prints as no remark yet (a new "Head Teacher remark") gets one:
// the school's own remark type of that name, made here so Report Settings, the remark pop-up and
// the report card all know it. A field named like a built-in remark prints as that one.
async function giveRemarkSlots(db, organizationId, section) {
  const byLabel = new Map(Object.entries(REMARK_LABELS).flatMap(([key, label]) => [[label.toLowerCase(), key], [label.toLowerCase().replace(/s$/, ""), key]]));
  for (const field of section.fields) {
    if (field.printsAs || field.retired || (field.type !== "text" && field.type !== "textarea")) continue;
    const label = text(field.label, 60).replace(/\s+/g, " ");
    const builtin = byLabel.get(label.toLowerCase());
    if (builtin) { field.printsAs = builtin; continue; }
    const key = remarkTypeKey(label);
    if (!key || label.length < 2) continue;
    try {
      await db.query(
        `INSERT INTO organization_custom_remark_types (organization_id, type_key, label) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, type_key) DO UPDATE SET updated_at = CURRENT_TIMESTAMP`,
        [organizationId, key, label]
      );
      await db.query("UPDATE organization_custom_remark_types SET obsolete_at = NULL WHERE organization_id = $1 AND type_key = $2 AND obsolete_at IS NOT NULL", [organizationId, key]).catch(() => {});
      field.printsAs = key;
    } catch (error) { /* the remark types table isn't there yet: the field simply prints under its own name */ }
  }
}

// Saves a section (new when there is no id). Returns it with whether it just went live.
// `builtin`: the built-in Report remarks section (made only by ensureRemarksSection).
async function saveSection(db, organizationId, raw, actorId, { builtin = false } = {}) {
  const id = Number.parseInt(raw.id, 10);
  let isBuiltin = builtin;
  let was = null;
  if (!isBuiltin && Number.isInteger(id) && id > 0) {
    const { rows } = await db.query("SELECT options->>'builtin' AS b, options->>'beside' AS beside, options->>'besideChosen' AS chosen FROM custom_sections WHERE section_id = $1 AND organization_id = $2", [id, organizationId]);
    isBuiltin = !!rows[0] && rows[0].b === BUILTIN_REMARKS;
    if (isBuiltin) was = rows[0];
  }
  const clean = normalizeSection(isBuiltin ? asBuiltinRemarks(raw) : raw);
  if (isBuiltin) await giveRemarkSlots(db, organizationId, clean);
  const options = { repeat: clean.repeat, reportCard: clean.reportCard, beside: clean.beside, tile: clean.tile, attendance: clean.attendance, tell: clean.tell, via: clean.via, ...(clean.filledBy === "website" ? { site: clean.site } : {}), ...(clean.origin ? { origin: clean.origin } : {}), ...(clean.payment ? { payment: clean.payment } : {}), ...(clean.flow !== undefined && !isBuiltin ? { flow: clean.flow } : {}), ...(isBuiltin ? { builtin: BUILTIN_REMARKS } : {}),
    // The school itself unticked "Beside each student" (kept, so it is never switched back on for it).
    ...(isBuiltin && !clean.beside && was && (was.chosen === "true" || was.beside === "true") ? { besideChosen: true } : {}) };
  const values = [clean.name, clean.icon, clean.notes || null, clean.multiple, clean.filledBy, clean.classIds, clean.showParents, clean.showStudents,
    clean.protected, clean.required, clean.dueDate, clean.status, JSON.stringify(clean.fields), JSON.stringify(options), clean.once];
  forget(organizationId);
  if (Number.isInteger(id) && id > 0) {
    const { rows } = await db.query(
      `WITH before AS (SELECT status FROM custom_sections WHERE section_id = $16 AND organization_id = $17)
       UPDATE custom_sections SET name = $1, icon = $2, notes = $3, multiple = $4, filled_by = $5, class_ids = $6, show_parents = $7,
              show_students = $8, protected = $9, required = $10, due_date = $11, status = $12, fields = $13::jsonb,
              options = (CASE WHEN $14::jsonb ? 'origin' OR NOT (custom_sections.options ? 'origin') THEN $14::jsonb ELSE $14::jsonb || jsonb_build_object('origin', custom_sections.options->'origin') END)
                       || (CASE WHEN custom_sections.options ? 'seeded' THEN jsonb_build_object('seeded', custom_sections.options->'seeded') ELSE '{}'::jsonb END)
                       || (CASE WHEN NOT ($14::jsonb ? 'flow') AND custom_sections.options ? 'flow' THEN jsonb_build_object('flow', custom_sections.options->'flow') ELSE '{}'::jsonb END),
              once = $15, updated_at = NOW()
        WHERE section_id = $16 AND organization_id = $17
        RETURNING *, (SELECT status FROM before) AS was`,
      [...values, id, organizationId]
    );
    if (!rows[0]) return null;
    return { section: fromRow(rows[0]), wentLive: rows[0].was !== "live" && rows[0].status === "live" };
  }
  // A school keeps at most MAX_SECTIONS, so its lists stay quick to read.
  const { rows } = await db.query(
    `INSERT INTO custom_sections (name, icon, notes, multiple, filled_by, class_ids, show_parents, show_students, protected, required, due_date, status, fields, options,
                                  once, organization_id, created_by, position)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$17,
            COALESCE((SELECT MAX(position) + 1 FROM custom_sections WHERE organization_id = $16), 0)
      WHERE (SELECT COUNT(*) FROM custom_sections WHERE organization_id = $16) < $18
     RETURNING *`,
    [...values, organizationId, actorId || null, MAX_SECTIONS]
  );
  if (!rows[0]) return { error: `A school can have up to ${MAX_SECTIONS} sections. Remove one you no longer use.` };
  return { section: fromRow(rows[0]), wentLive: rows[0].status === "live" };
}

// Report remarks is never deleted (its answers print on report cards): "removing" it hides it,
// and it stays hidden (a marker that it was left out) until the school turns it back on.
async function deleteSection(db, organizationId, sectionId) {
  forget(organizationId);
  const { rowCount: hidden } = await db.query(
    "UPDATE custom_sections SET status = 'draft', updated_at = NOW() WHERE organization_id = $1 AND section_id = $2 AND (options->>'builtin' = $3 OR options->>'seeded' = $4)",
    [organizationId, sectionId, BUILTIN_REMARKS, SEEDED_SKILLS]
  );
  if (hidden) return true;
  const { rowCount } = await db.query("DELETE FROM custom_sections WHERE organization_id = $1 AND section_id = $2", [organizationId, sectionId]);
  if (rowCount > 0) await require("./formFlows").afterSectionDelete(db, organizationId, sectionId).catch((error) => console.error("[Form approvals] section delete:", error.message));
  return rowCount > 0;
}

async function saveOrder(db, organizationId, ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, MAX_SECTIONS);
  if (!list.length) return;
  forget(organizationId);
  await db.query(
    `UPDATE custom_sections s SET position = o.pos FROM unnest($2::int[]) WITH ORDINALITY AS o(id, pos)
      WHERE s.section_id = o.id AND s.organization_id = $1`,
    [organizationId, list]
  );
}

async function entryCounts(db, organizationId) {
  const { rows } = await db.query(
    "SELECT section_id, COUNT(*)::int AS entries FROM custom_section_entries WHERE organization_id = $1 GROUP BY section_id",
    [organizationId]
  );
  return new Map(rows.map((row) => [Number(row.section_id), { entries: row.entries }]));
}

// ── Terms and school years ───────────────────────────────────────────────────────────────
// Every answer remembers the term and school year it was given in. A section collected "every
// term" (or "every year") counts only the answers of that term (or year).
const PERIOD_TTL_MS = 60 * 1000;
const periodCache = new BoundedMap(500);
async function currentPeriod(db, organizationId) {
  // The term and year are kept a minute; the day is always the school's today, never kept.
  return { ...(await currentTermAndYear(db, organizationId)), day: await schoolDay(organizationId) };
}
async function currentTermAndYear(db, organizationId) {
  const key = Number(organizationId);
  const hit = periodCache.get(key);
  if (hit && Date.now() - hit.at < PERIOD_TTL_MS) return hit.value;
  const { rows } = await db.query(
    `SELECT t.term_id, t.school_year_id FROM terms t JOIN school_years sy ON sy.id = t.school_year_id
      WHERE sy.organization_id = $1 AND sy.current = TRUE AND t.current = TRUE
      ORDER BY t.start_date DESC NULLS LAST LIMIT 1`,
    [key]
  );
  const value = { termId: rows[0] ? Number(rows[0].term_id) : null, yearId: rows[0] ? Number(rows[0].school_year_id) : null };
  periodCache.set(key, { at: Date.now(), value });
  return value;
}
// The school's own day ("2026-11-12" in its time zone, utils/schoolTime.js): what "today" means for a
// daily or weekly section. Never throws; the server's day when the school can't be read.
async function schoolDay(organizationId) {
  try { return await require("./schoolTime").today(organizationId); } catch (_e) { return todayKey(); }
}
// The term a page is showing (the classroom can look at another term), else the current one.
async function periodFor(db, organizationId, termId) {
  const id = Number.parseInt(termId, 10);
  if (Number.isInteger(id) && id > 0) {
    const { rows } = await db.query("SELECT term_id, school_year_id FROM terms WHERE organization_id = $1 AND term_id = $2", [organizationId, id]);
    if (rows[0]) return { termId: Number(rows[0].term_id), yearId: Number(rows[0].school_year_id), day: await schoolDay(organizationId) };
  }
  return currentPeriod(db, organizationId);
}
// A period also carries the day a page is working on ("2026-11-12", in the person's own time
// zone); without one it is today.
const dayOf = (period) => (period && DAY.test(String(period.day || "")) ? String(period.day) : todayKey());
const weekStart = (key) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday
  return d.toISOString().slice(0, 10);
};
// SQL for "this entry counts in this period" (the value is bound as `placeholder`), and the value.
const periodSql = (section, alias, placeholder) => {
  if (section.repeat === "day") return `${alias}.entry_date = ${placeholder}::date`;
  if (section.repeat === "week") return `${alias}.entry_date >= ${placeholder}::date AND ${alias}.entry_date < ${placeholder}::date + 7`;
  if (section.repeat === "term") return `${alias}.term_id IS NOT DISTINCT FROM ${placeholder}::int`;
  if (section.repeat === "year") return `${alias}.school_year_id IS NOT DISTINCT FROM ${placeholder}::int`;
  return `${placeholder}::int IS NULL`;
};
const periodValue = (section, period) => (section.repeat === "day" ? dayOf(period) : section.repeat === "week" ? weekStart(dayOf(period))
  : section.repeat === "term" ? period.termId : section.repeat === "year" ? period.yearId : null);
// The same test on a row already read (it carries entry_day, "2026-11-12").
const inPeriod = (section, period, row) => {
  if (section.repeat === "day") return String(row.entry_day || "") === dayOf(period);
  if (section.repeat === "week") { const start = weekStart(dayOf(period)); const day = String(row.entry_day || ""); return day >= start && day < addDays(start, 7); }
  if (section.repeat === "term") return Number(row.term_id || 0) === Number(period.termId || 0);
  if (section.repeat === "year") return Number(row.school_year_id || 0) === Number(period.yearId || 0);
  return true;
};

// What makes an answer the only one for its student and period (a unique index keeps it so,
// even when two saves land together). A list that grows has none.
const periodKey = (section, period) => {
  if (section.multiple) return null;
  if (section.repeat === "day") return `d:${dayOf(period)}`;
  if (section.repeat === "week") return `w:${weekStart(dayOf(period))}`;
  if (section.repeat === "term") return `t:${Number(period.termId) || 0}`;
  if (section.repeat === "year") return `y:${Number(period.yearId) || 0}`;
  return "once";
};

// The fields of a quick section (see QUICK_TYPES), or none.
function quickFields(section) {
  if (!section || section.multiple) return [];
  const fields = (section.fields || []).filter((field) => !field.retired && FIELD_TYPES[field.type] && FIELD_TYPES[field.type].input !== false);
  return fields.length && fields.length <= MAX_QUICK_FIELDS && fields.every((field) => QUICK_TYPES.has(field.type) && !field.cond) ? fields : [];
}

// ── Who sees what ───────────────────────────────────────────────────────────────────────
const FULL_ROLES = new Set(["organization", "manager", "supervisor", "superviser", "admin", "mini admin"]);
const roleOf = (req) => String(req.session?.userRole || req.session?.user?.account_type || req.session?.accountType || "").trim().toLowerCase();

// A member of staff's reach: every student (managers, supervisors, builders) or the students of
// their own classes (teachers and other staff with classes). A driver reaches the students who
// ride with them (`riders`), and only driver-portal sections.
async function staffReach(db, req, { builder = false, riders = null } = {}) {
  const role = roleOf(req);
  if (role === "driver") return { all: false, classes: new Set(), students: new Set(riders || []), driver: true, builder: false };
  if (builder || FULL_ROLES.has(role) || String(req.session?.accountType || "").toLowerCase() === "organization") {
    return { all: true, classes: null, builder };
  }
  const userId = Number(req.session?.userId || req.session?.user?.user_id || 0);
  const { rows } = await db.query(
    `SELECT DISTINCT uc.class_id FROM user_classes uc JOIN classes c ON c.class_id = uc.class_id
      WHERE uc.user_id = $1 AND c.organization_id = $2`,
    [userId, Number(req.session.organizationId)]
  );
  return { all: false, classes: new Set(rows.map((row) => Number(row.class_id))), builder: false };
}

// Sections a member of staff may open: live ones (and hidden ones for builders), protected ones
// only for builders, each limited to classes in their reach.
function sectionsForStaff(sections, reach) {
  return sections.filter((section) => {
    if (section.status === "archived") return false;
    // A form that lives on the school website is read in the Custom editor only, never in a classroom.
    if (section.filledBy === "website") return false;
    if (section.status !== "live" && !reach.builder) return false;
    if (section.protected && !reach.builder) return false;
    if (reach.driver) return section.filledBy === "driver";
    // Driver sections stay with the drivers and the people who run the school.
    if (section.filledBy === "driver" && !reach.all) return false;
    if (reach.all) return true;
    if (!reach.classes.size) return false;
    return !section.classIds.length || section.classIds.some((id) => reach.classes.has(id));
  });
}

const inSection = (section, classId) => !section.classIds.length || section.classIds.includes(Number(classId));

// The fields of a section that print as report-card remarks (see REMARK_SLOTS), and the live
// classroom sections that fill a class's remarks, in the school's order.
const remarkFields = (section) => (section && section.reportCard && section.filledBy === "staff"
  ? (section.fields || []).filter((field) => field.printsAs && !field.retired && (field.type === "text" || field.type === "textarea"))
  : []);
// The built-in Report remarks section takes the remark pop-up over only while it is shown
// beside each student; unticked, the pop-up asks for the remarks again.
const remarkSectionsFor = (sections, classId) => sections.filter((section) => section.status === "live" && inSection(section, classId) && !(section.builtin && !section.beside) && remarkFields(section).length);

// Which of a class's remarks come from the Custom editor (the classroom then stops asking for
// them in its remark pop-up). Read from the school's cached list; nothing where it's off.
async function classRemarks(db, organizationId, classId) {
  if (!remarksOn(organizationId) || !classId || !(await ready(db))) return { slots: new Set(), sections: [] };
  const sections = remarkSectionsFor(await listSections(db, organizationId, { status: "live" }), classId);
  return { slots: new Set(sections.flatMap((section) => remarkFields(section).map((field) => field.printsAs))), sections };
}

// The classroom's Students list: live classroom sections shown beside each student, and the
// students who already have this period's entry (`done`, by section; the term the classroom is
// showing and the person's own day). One read for every student and section; a school without
// such a section reads nothing. `remarkSlots`: the class's remarks that come from the Custom editor.
async function besideFor(db, organizationId, { classId, studentIds, termId = null, day = null, builder = false }) {
  const out = { sections: [], done: {}, remarkSlots: [] };
  if (!remarksOn(organizationId) || !classId || !(await ready(db))) return out;
  const live = await listSections(db, organizationId, { status: "live" });
  out.remarkSlots = [...new Set(remarkSectionsFor(live, classId).flatMap((section) => remarkFields(section).map((field) => field.printsAs)))];
  // A protected section opens only for people who build forms (as in sectionsForStaff).
  const sections = live.filter((section) => section.beside && section.filledBy === "staff" && inSection(section, classId) && (!section.protected || builder));
  out.sections = sections.map((section) => ({
    id: section.id, name: section.name, icon: section.icon, filledBy: section.filledBy, multiple: section.multiple, once: section.once,
    repeat: section.repeat, required: section.required, dueDate: section.dueDate, status: section.status,
  }));
  const ids = [...new Set((studentIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!sections.length || !ids.length) return out;
  const period = { ...(await periodFor(db, organizationId, termId)), day };
  const params = [Number(organizationId), ids];
  const periods = sections.map((section) => {
    params.push(section.id, periodValue(section, period));
    return `(x.section_id = $${params.length - 1} AND ${periodSql(section, "x", `$${params.length}`)})`;
  });
  const { rows } = await db.query(
    `SELECT DISTINCT x.section_id, x.student_id FROM custom_section_entries x
      WHERE x.organization_id = $1 AND x.student_id = ANY($2::int[]) AND (${periods.join(" OR ")})`,
    params
  );
  sections.forEach((section) => { out.done[section.id] = []; });
  rows.forEach((row) => { (out.done[Number(row.section_id)] || []).push(Number(row.student_id)); });
  return out;
}

// Sections that asked for a tile or menu item of their own. It shows where the section lives,
// for the people who fill it in: a child's page ("parent"), a student's dashboard ("student"),
// the driver's page ("driver") or a class's tools ("staff"). Anywhere else the section stays
// under Forms. Read from the school's cached list, so a page pays nothing extra for them.
const ownTile = (section, place) => section.tile && section.filledBy === place;
async function tilesFor(db, organizationId, place, { classId = null, builder = false } = {}) {
  if (!(await ready(db))) return [];
  const sections = (await listSections(db, organizationId, { status: "live" })).filter((section) => ownTile(section, place));
  const shown = sections.filter((section) => {
    if (place !== "driver" && classId && !inSection(section, classId)) return false;
    // A protected section opens only for people who build forms (as in sectionsForStaff).
    return place !== "staff" || !section.protected || builder;
  });
  return shown.map((section) => ({ id: section.id, name: section.name, icon: section.icon }));
}

// The students a section is for, within a reach, with what each has in this period. One pass
// over the section's answers, however many students there are.
async function studentsFor(db, organizationId, section, { reachClasses = null, classId = null, studentIds = null, period = null } = {}) {
  const { activeStudentSql } = require("./activeStudents");
  const now = period || await currentPeriod(db, organizationId);
  const quick = quickFields(section).length > 0;
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.class_id, c.class_name,
            COALESCE(e.entries, 0) AS entries, e.last_at, e.last_by${quick ? ", e.data, e.saved_by_type, s.image_url" : ""}
       FROM students s
       JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
       LEFT JOIN (
         SELECT x.student_id, COUNT(*)::int AS entries, MAX(x.updated_at) AS last_at,
                (ARRAY_AGG(x.saved_by_name ORDER BY x.updated_at DESC))[1] AS last_by${quick ? `,
                (ARRAY_AGG(x.data ORDER BY x.updated_at DESC))[1] AS data,
                (ARRAY_AGG(x.saved_by_type ORDER BY x.updated_at DESC))[1] AS saved_by_type` : ""}
           FROM custom_section_entries x
          WHERE x.section_id = $2 AND ${periodSql(section, "x", "$7")}
          GROUP BY x.student_id
       ) e ON e.student_id = s.student_id
      WHERE s.organization_id = $1 AND ${activeStudentSql("s")}
        AND (cardinality($3::int[]) = 0 OR s.class_id = ANY($3::int[]))
        AND ($4::int[] IS NULL OR s.class_id = ANY($4::int[]))
        AND ($5::int IS NULL OR s.class_id = $5)
        AND ($6::int[] IS NULL OR s.student_id = ANY($6::int[]))
      ORDER BY LOWER(c.class_name), LOWER(s.last_name), LOWER(s.first_name)
      LIMIT 5000`,
    [organizationId, section.id, section.classIds, reachClasses ? [...reachClasses] : null, classId || null, studentIds ? [...studentIds] : null, periodValue(section, now)]
  );
  return rows.map((row) => ({
    id: Number(row.student_id),
    name: [row.first_name, row.last_name].filter(Boolean).join(" "),
    classId: Number(row.class_id),
    className: row.class_name || "",
    entries: Number(row.entries || 0),
    lastAt: row.last_at,
    lastBy: row.last_by || "",
    // A quick section: the answer itself, and who gave it (a family's answer is theirs to change).
    ...(quick ? { data: row.data || null, by: row.saved_by_type || "", photo: row.image_url && row.image_url !== "profilePlaceholder.png" ? row.image_url : "" } : {}),
  }));
}

async function studentInfo(db, organizationId, studentId) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.class_id, s.email, c.class_name
       FROM students s LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND s.student_id = $2`,
    [organizationId, studentId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.student_id),
    firstName: row.first_name || "",
    name: [row.first_name, row.last_name].filter(Boolean).join(" "),
    classId: row.class_id ? Number(row.class_id) : null,
    className: row.class_name || "",
    email: row.email || "",
  };
}

const toEntry = (row) => ({
  id: Number(row.entry_id),
  data: row.data || {},
  savedByType: row.saved_by_type,
  savedById: row.saved_by_id,
  savedBy: row.saved_by_name || "",
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// A student's answers to a section in this period, newest first. `previous` is what they
// answered last term or year (a section collected again), to start the new answer from.
async function entriesFor(db, organizationId, section, studentId, period = null) {
  const now = period || await currentPeriod(db, organizationId);
  const { rows } = await db.query(
    `SELECT entry_id, data, saved_by_type, saved_by_id, saved_by_name, created_at, updated_at, term_id, school_year_id, entry_date::text AS entry_day
       FROM custom_section_entries WHERE organization_id = $1 AND section_id = $2 AND student_id = $3
      ORDER BY created_at DESC, entry_id DESC LIMIT 500`,
    [organizationId, section.id, studentId]
  );
  const current = rows.filter((row) => inPeriod(section, now, row));
  const earlier = section.repeat && !current.length ? rows.find((row) => !inPeriod(section, now, row)) : null;
  return { entries: current.map(toEntry), previous: earlier ? earlier.data || {} : null };
}

// Saves what a person filled in, for this period. One entry per student unless it's a list.
//   override: someone who builds forms may correct anything.
//   paperOnly: staff entering a family's paper form may not change what the family sent.
//   partial: a quick section's row, answered a tap at a time (nothing required yet; emptied, it is removed).
async function saveEntry(db, { organizationId, section, studentId, entryId = null, payload, saver, override = false, paperOnly = false, period = null, partial = false, siteUrl = "" }) {
  const now = period || await currentPeriod(db, organizationId);
  const columns = "entry_id, data, saved_by_type, saved_by_id, term_id, school_year_id";
  let existing = null;
  if (entryId) {
    const { rows } = await db.query(
      `SELECT ${columns} FROM custom_section_entries WHERE organization_id = $1 AND section_id = $2 AND student_id = $3 AND entry_id = $4`,
      [organizationId, section.id, studentId, entryId]
    );
    existing = rows[0] || null;
    if (!existing) return { error: "That entry no longer exists.", status: 404 };
  } else if (!section.multiple) {
    const { rows } = await db.query(
      `SELECT ${columns} FROM custom_section_entries x
        WHERE x.organization_id = $1 AND x.section_id = $2 AND x.student_id = $3 AND ${periodSql(section, "x", "$4")}
        ORDER BY x.entry_id LIMIT 1`,
      [organizationId, section.id, studentId, periodValue(section, now)]
    );
    existing = rows[0] || null;
  }
  // Parents and students change only what someone of their kind saved.
  if (existing && ["parent", "student"].includes(saver.type) && existing.saved_by_type !== saver.type) {
    return { error: "The school already filled this in. Ask the school to change it.", status: 403 };
  }
  if (existing && paperOnly && existing.saved_by_type !== "staff") {
    return { error: "The family already sent this. Someone who builds forms can correct it.", status: 403 };
  }
  // Locked once sent (someone who builds forms can still correct it).
  if (existing && section.once && !override) return { error: "This was already submitted. It can only be sent once.", status: 409 };
  // Waiting for approval, or approved (feature form_flows): what was shown to the approvers stays as it is.
  if (existing && !override) {
    const locked = await require("./formFlows").lockMessage(db, organizationId, existing.entry_id).catch(() => null);
    if (locked) return { error: locked, status: 409 };
  }
  const { data, errors } = normalizeEntry(section, payload, { organizationId, previous: existing ? existing.data || {} : {}, partial });
  if (errors.length) return { errors, status: 400 };
  if (!Object.keys(data).length) {
    if (!partial) return { error: "Fill in at least one field.", status: 400 };
    if (existing) await db.query("DELETE FROM custom_section_entries WHERE entry_id = $1 AND organization_id = $2", [existing.entry_id, organizationId]);
    return { entry: null, cleared: true };
  }
  let row;
  if (existing) {
    ({ rows: [row] } = await db.query(
      `UPDATE custom_section_entries SET data = $1::jsonb, saved_by_type = $2, saved_by_id = $3, saved_by_name = $4, submitted = TRUE, updated_at = NOW()
        WHERE entry_id = $5 RETURNING *`,
      [JSON.stringify(data), saver.type, saver.id || null, saver.name || null, existing.entry_id]
    ));
  } else {
    ({ rows: [row] } = await db.query(
      // Two saves in the same instant end as one answer (the later one), never two.
      `INSERT INTO custom_section_entries (organization_id, section_id, student_id, data, saved_by_type, saved_by_id, saved_by_name, term_id, school_year_id, entry_date, period_key)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10::date, $11)
       ON CONFLICT (section_id, student_id, period_key) WHERE period_key IS NOT NULL
       DO UPDATE SET data = EXCLUDED.data, saved_by_type = EXCLUDED.saved_by_type, saved_by_id = EXCLUDED.saved_by_id, saved_by_name = EXCLUDED.saved_by_name, submitted = TRUE, updated_at = NOW()
       RETURNING *`,
      [organizationId, section.id, studentId, JSON.stringify(data), saver.type, saver.id || null, saver.name || null, now.termId, now.yearId, dayOf(now), periodKey(section, now)]
    ));
  }
  const result = { entry: { id: Number(row.entry_id), data: row.data, createdAt: row.created_at, updatedAt: row.updated_at }, created: !existing };
  // A family's answer to a form that takes payment becomes (or updates) one bill on the child's account
  // (feature form_payments). Staff entering a paper form, partial taps and drivers never make one.
  if (!paperOnly && !partial && ["parent", "student"].includes(saver.type) && section.payment) {
    result.payment = await require("./formPayments").afterSave(db, {
      organizationId, section, studentId, entryId: Number(row.entry_id), data: row.data, period: now, saver,
    }).catch((error) => { console.error("[Form payments] bill:", error.message); return { failed: true }; });
  }
  // Approval steps (feature form_flows): start for an answer sent for the first time. Never fails the save.
  if (!partial && row) {
    const flow = await require("./formFlows").afterSave(db, {
      organizationId, section, entryId: Number(row.entry_id), studentId, saver, created: !existing, override, partial, siteUrl,
    }).catch((error) => { console.error("[Form approvals] start:", error.message); return null; });
    if (flow) result.flow = flow;
  }
  return result;
}

async function deleteEntry(db, organizationId, sectionId, entryId) {
  const { rowCount } = await db.query(
    "DELETE FROM custom_section_entries WHERE organization_id = $1 AND section_id = $2 AND entry_id = $3",
    [organizationId, sectionId, entryId]
  );
  // An answer taken away cancels its bill unless anything was paid on it.
  if (rowCount > 0) await require("./formPayments").afterDelete(db, organizationId, entryId).catch((error) => console.error("[Form payments] delete:", error.message));
  if (rowCount > 0) await require("./formFlows").afterDelete(db, organizationId, entryId).catch((error) => console.error("[Form approvals] delete:", error.message));
  return rowCount > 0;
}

// Whether a school has a live section this audience fills in or reads: decided from the kept
// list, so bells and tiles of schools without one cost no query.
async function liveFor(db, organizationId, audience) {
  const sections = await listSections(db, organizationId, { status: "live" });
  return sections.filter((section) => (audience === "parent" ? section.showParents : audience === "student" ? section.showStudents : section.filledBy === audience));
}

// What a family or a student sees: live sections for the child's class that they fill in or are
// shown, with this period's answers (and whether one is still to do).
async function portalForms(db, organizationId, student, audience, { day = null } = {}) {
  if (!student || !student.classId) return [];
  const sections = (await liveFor(db, organizationId, audience)).filter((section) => inSection(section, student.classId));
  if (!sections.length) return [];
  const [period, { rows }] = await Promise.all([
    currentPeriod(db, organizationId),
    db.query(
      `SELECT entry_id, section_id, data, saved_by_type, saved_by_name, created_at, updated_at, term_id, school_year_id, entry_date::text AS entry_day
         FROM custom_section_entries WHERE organization_id = $1 AND student_id = $2 AND section_id = ANY($3::int[])
        ORDER BY created_at DESC, entry_id DESC LIMIT 1000`,
      [organizationId, student.id, sections.map((section) => section.id)]
    ),
  ]);
  const now = { ...period, day };
  // Where a form has approval steps (feature form_flows), each answer says where it has got to.
  const flows = await require("./formFlows").statusFor(db, organizationId, rows.map((row) => row.entry_id), { trail: false }).catch(() => new Map());
  return sections.map((section) => {
    const all = rows.filter((row) => Number(row.section_id) === section.id);
    const current = all.filter((row) => inPeriod(section, now, row));
    const entries = current.map((row) => ({
      id: Number(row.entry_id),
      data: row.data || {},
      savedByType: row.saved_by_type,
      savedBy: row.saved_by_name || "",
      updatedAt: row.updated_at,
      mine: row.saved_by_type === audience,
      flow: flows.has(Number(row.entry_id)) ? { label: flows.get(Number(row.entry_id)).label, tone: flows.get(Number(row.entry_id)).tone, locks: flows.get(Number(row.entry_id)).locks } : null,
    }));
    const fillsIn = section.filledBy === audience;
    // Sent once and locked: it leaves their list.
    if (fillsIn && section.once && entries.length) return null;
    const earlier = fillsIn && section.repeat && !current.length ? all.find((row) => row.saved_by_type === audience) : null;
    return {
      id: section.id,
      name: section.name,
      icon: section.icon,
      tile: ownTile(section, audience),
      multiple: section.multiple,
      once: section.once,
      repeat: section.repeat,
      fillsIn,
      required: fillsIn && section.required,
      dueDate: section.dueDate,
      todo: fillsIn && !entries.length,
      // Last term's or year's answers, to confirm or change.
      previous: earlier ? earlier.data || {} : null,
      // Obsolete fields and staff notes never leave the server.
      fields: section.fields.filter((field) => !field.retired).map(({ notes, ...field }) => field),
      entries,
    };
  }).filter(Boolean);
}

// The forms many students (or their families) still have to fill in, in one read: what
// portalForms marks `todo`, for a whole school at once (the weekly briefing). One row per
// section and student says whether it has an answer in today's, this week's, this term's or
// this year's period, so no answer is read.
async function toDoMany(db, organizationId, students, audience, { day = null } = {}) {
  const out = new Map();
  const people = (students || []).filter((student) => student && student.id && student.classId);
  if (!people.length) return out;
  const sections = (await liveFor(db, organizationId, audience)).filter((section) => section.filledBy === audience);
  if (!sections.length) return out;
  const current = await currentPeriod(db, organizationId);
  const period = { ...current, day: day || current.day };
  const today = dayOf(period);
  const { rows } = await db.query(
    `SELECT section_id, student_id,
            BOOL_OR(entry_date = $4::date) AS today,
            BOOL_OR(entry_date >= $5::date AND entry_date < $5::date + 7) AS this_week,
            BOOL_OR(term_id = $6) AS this_term,
            BOOL_OR(school_year_id = $7) AS this_year
       FROM custom_section_entries
      WHERE organization_id = $1 AND section_id = ANY($2::int[]) AND student_id = ANY($3::int[])
      GROUP BY section_id, student_id`,
    [organizationId, sections.map((section) => section.id), people.map((student) => student.id), today, weekStart(today), period.termId || 0, period.yearId || 0]
  );
  const answered = new Map(rows.map((row) => [`${row.section_id}:${row.student_id}`, row]));
  const has = (section, row) => {
    if (!row) return false;
    if (section.repeat === "day") return row.today === true;
    if (section.repeat === "week") return row.this_week === true;
    if (section.repeat === "term") return row.this_term === true;
    if (section.repeat === "year") return row.this_year === true;
    return true;
  };
  for (const student of people) {
    const list = sections
      .filter((section) => inSection(section, student.classId) && !has(section, answered.get(`${section.id}:${student.id}`)))
      .map((section) => ({ id: section.id, name: section.name, dueDate: section.dueDate, required: section.required }));
    if (list.length) out.set(Number(student.id), list);
  }
  return out;
}

// ── What happens on its own ─────────────────────────────────────────────────────────────
const addDays = (key, days) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const todayKey = () => new Date().toISOString().slice(0, 10);
const REMIND_DAYS_BEFORE = 2;

// The class's main teacher(s): never drivers, people on hold or removed accounts.
async function mainTeachersOf(db, organizationId, classId) {
  if (!classId) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT u.user_id FROM user_classes uc JOIN users u ON u.user_id = uc.user_id
      WHERE uc.class_id = $1 AND COALESCE(uc.main, FALSE) AND u.organization_id = $2
        AND u.account_type IS DISTINCT FROM 'Driver' AND COALESCE(u.on_hold, FALSE) = FALSE AND u.removed_at IS NULL`,
    [classId, organizationId]
  );
  return rows.map((row) => Number(row.user_id));
}

// Emails leave one after another in the background, so a whole school's families never open
// hundreds of mail connections at once or hold up the request. They speak for the school, and
// a parent can turn them off (school_forms). `paragraphs` are plain text.
function emailPeople(db, organizationId, people, { subject, title, paragraphs, ctaUrl, ctaText, reminder = false }) {
  const { sendEmailSafely, renderCleanEmail, escapeHtml } = require("./emailHelper");
  const list = people.filter((person) => person.email);
  (async () => {
    // Start after the request that asked has been answered.
    await new Promise((resolve) => setImmediate(resolve));
    const school = await db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [organizationId]).catch(() => ({ rows: [] }));
    const schoolName = school.rows[0] ? String(school.rows[0].organization_name || "") : "";
    const line = String(subject || "").replace(/\s+/g, " ").trim();
    const subjectLine = line.length > 70 ? `${line.slice(0, 69).replace(/\s+\S*$/, "")}…` : line;
    for (const person of list) {
      const lines = typeof paragraphs === "function" ? paragraphs(person) : paragraphs;
      const html = renderCleanEmail({
        title,
        greeting: person.first_name ? `Hi ${escapeHtml(person.first_name)},` : "Hello,",
        paragraphs: lines.map((text) => escapeHtml(text)),
        cta: ctaUrl ? { url: typeof ctaUrl === "function" ? ctaUrl(person) : ctaUrl, text: ctaText || "Open the form" } : null,
        schoolName,
        organizationId,
      });
      await sendEmailSafely({
        to: person.email,
        subject: subjectLine,
        html,
        category: "school_forms",
        onBehalfOf: organizationId,
        ...(reminder ? { sender: "reminders" } : {}),
        // The student's Messages log notes how this email ended (utils/studentMessageLog.js).
        ...(person.student_id ? { onOutcome: require("./studentMessageLog").emailOutcome(db, {
          organizationId, studentId: Number(person.student_id), kind: "form", title: reminder ? `Reminder: ${title}` : title,
          recipientName: person.first_name, guardianId: person.guardian_id,
        }) } : {}),
      }, "Custom forms").catch(() => {});
      // Let the server answer everyone else between two emails, however fast the sender is.
      await new Promise((resolve) => setImmediate(resolve));
    }
  })().catch((error) => console.error("[Custom forms] email:", error.message));
}

// Opens where the person works on it: the classroom, the driver portal or the Custom editor.
const staffLink = (section, student) => `/common/custom-forms/go?section=${section.id}${student ? `&student=${student.id}` : ""}`;
const parentLink = (studentId) => `/guardian/child/forms?studentId=${studentId}`;

// The people who build forms, kept for a minute per school (the same check as the pages).
const builderCache = new BoundedMap(500);
async function buildersOf(db, organizationId) {
  const key = Number(organizationId);
  const hit = builderCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.ids;
  const { PERMISSIONS, userHasPermission } = require("../middleware/permissionMiddleware");
  const { rows } = await db.query(
    `SELECT user_id, account_type::text AS role, email FROM users
      WHERE organization_id = $1 AND COALESCE(on_hold, FALSE) = FALSE AND removed_at IS NULL AND account_type IS DISTINCT FROM 'Driver'`,
    [key]
  );
  const ids = [];
  for (const user of rows) {
    const who = { userId: user.user_id, userRole: user.role, accountType: user.role, organizationId: key, userEmail: user.email };
    if (await userHasPermission(db, who, PERMISSIONS.CUSTOM_FORMS)) ids.push(Number(user.user_id));
  }
  builderCache.set(key, { at: Date.now(), ids });
  return ids;
}

// Someone sent a form. A parent, student or driver: the class's main teacher hears of it on
// their bell (unless the section says not to), and the people who build forms when it asks.
// Staff filling in their own class tell nobody, except a log the builders asked to hear about
// (a health office visit, an incident).
async function afterSave(db, { organizationId, section, student, saver }) {
  if (section.status !== "live" || !saver || !student) return;
  const fromStaff = saver.type === "staff";
  if (fromStaff && !(section.multiple && section.tell.builders)) return;
  const ids = new Set();
  if (!fromStaff && section.tell.teacher) (await mainTeachersOf(db, organizationId, student.classId)).forEach((id) => ids.add(id));
  if (section.tell.builders) (await buildersOf(db, organizationId)).forEach((id) => ids.add(id));
  if (fromStaff) ids.delete(Number(saver.id));
  if (!ids.size) return;
  const who = fromStaff ? saver.name || "A member of staff" : saver.type === "parent" ? "A parent" : saver.type === "student" ? student.firstName || "The student" : "The driver";
  await require("./notificationService").createNotifications(db, [...ids].map((id) => ({
    orgId: organizationId, recipientType: "staff", recipientId: id, type: "custom_form",
    title: `${section.name}: ${student.name}`.slice(0, 250), body: `${who} ${fromStaff ? "added an entry" : "sent it"}.`, link: staffLink(section, student), refId: section.id,
  })));
}

// A text or WhatsApp message to each parent (one per parent, their first child on the list),
// through the school's own provider: only while the school has that channel switched on. It
// leaves in the background and never holds up or fails the request.
function messagePeople(db, organizationId, parents, channel, textFor) {
  (async () => {
    const { sendGuardianMessages, getMessagingChannelStatus } = require("./guardianMessaging");
    const status = await getMessagingChannelStatus(db, organizationId);
    if (!status[channel] || !status[channel].ready) return;
    const seen = new Set();
    const recipients = parents.filter((p) => p.phone && !seen.has(p.guardian_id) && seen.add(p.guardian_id))
      .map((p) => ({ phone: p.phone, guardianName: p.first_name || "", studentName: p.child || "", text: textFor(p), studentId: p.student_id, guardianId: p.guardian_id }));
    if (!recipients.length) return;
    const { rows } = await db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [organizationId]);
    const results = await sendGuardianMessages(db, organizationId, { channel, recipients, messageTemplate: "{{schoolName}}: {{text}}", schoolName: rows[0] ? rows[0].organization_name : "" });
    // The student's Messages log notes how each text ended (utils/studentMessageLog.js).
    const messageLog = require("./studentMessageLog");
    (Array.isArray(results) ? results : []).forEach((result, i) => {
      const r = recipients[i];
      if (!r || !result || !r.studentId) return;
      messageLog.record(db, {
        organizationId, studentId: Number(r.studentId), channel, kind: "form", title: "A form to fill in",
        recipient: r.phone, recipientName: r.guardianName, guardianId: r.guardianId,
        status: result.success && !result.skipped ? "sent" : result.skipped ? "skipped" : "failed", reason: result.error,
      });
    });
  })().catch((error) => console.error(`[Custom forms] ${channel}:`, error.message));
}

// Tells the families of these students: their bell always, and email, text or WhatsApp when
// the section asks (`via`). Three statements however many students there are. With `key`, each
// student's family hears once per `fireKey`.
async function tellFamilies(db, { organizationId, section, studentIds, title, bodyFor, key = null, fireKey = "", siteUrl = "", email = false, reminder = false }) {
  const via = section.via || {};
  let ids = [...new Set(studentIds.map(Number))];
  if (key && ids.length) {
    const { rows } = await db.query(
      `INSERT INTO custom_section_runs (organization_id, section_id, entry_id, student_id, rule_id, fire_key)
       SELECT $1, $2, 0, x, $4, $5 FROM unnest($3::int[]) AS x
       ON CONFLICT DO NOTHING RETURNING student_id`,
      [organizationId, section.id, ids, key, fireKey]
    );
    ids = rows.map((row) => Number(row.student_id));
  }
  if (!ids.length) return 0;
  const { rows: parents } = await db.query(
    `SELECT DISTINCT gs.student_id, g.guardian_id, g.first_name, g.email, g.phone, s.first_name AS child
       FROM guardian_students gs
       JOIN guardian_profiles g ON g.guardian_id = gs.guardian_id AND g.organization_id = $2
       JOIN students s ON s.student_id = gs.student_id
      WHERE gs.student_id = ANY($1::int[])`,
    [ids, organizationId]
  );
  await require("./notificationService").createNotifications(db, parents.map((p) => ({
    orgId: organizationId, recipientType: "guardian", recipientId: p.guardian_id, type: "custom_form",
    title: title.slice(0, 250), body: bodyFor(p.child || "your child"), link: parentLink(p.student_id), refId: section.id,
  })));
  // The student's Messages log notes who was told in Managira (utils/studentMessageLog.js).
  parents.forEach((p) => require("./studentMessageLog").record(db, {
    organizationId, studentId: Number(p.student_id), channel: "portal", kind: "form", title, status: "sent",
    recipientName: p.first_name, guardianId: p.guardian_id,
  }));
  ["sms", "whatsapp"].filter((channel) => via[channel]).forEach((channel) => {
    messagePeople(db, organizationId, parents, channel, (p) => `${title}. ${bodyFor(p.child || "your child")}${siteUrl ? ` ${siteUrl}${parentLink(p.student_id)}` : ""}`);
  });
  if (email || via.email) {
    // One email per parent, about their first child on the list.
    const seen = new Set();
    const due = section.dueDate ? ` by ${dueDay(section.dueDate)}` : "";
    emailPeople(db, organizationId, parents.filter((p) => p.email && !seen.has(p.guardian_id) && seen.add(p.guardian_id)), {
      subject: title, title: section.name, reminder,
      paragraphs: (p) => [reminder
        ? `A reminder to fill in ${section.name} for ${p.child || "your child"}${due}.`
        : `Please fill in ${section.name} for ${p.child || "your child"}${due}.`],
      ctaUrl: siteUrl ? (p) => siteUrl + parentLink(p.student_id) : "",
      ctaText: "Fill in the form",
    });
  }
  return ids.length;
}

const dueWords = (section) => (section.dueDate ? ` by ${display({ type: "date" }, section.dueDate)}` : "");
// A deadline in an email, US style: "November 20, 2026".
function dueDay(value) {
  const d = new Date(`${value}T00:00:00`);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

// A parent form went live: the families of its classes hear of it. (Students see theirs on
// their portal and bell.)
async function announce(db, { organizationId, section, siteUrl }) {
  if (section.status !== "live" || section.filledBy !== "parent") return 0;
  const students = await studentsFor(db, organizationId, section);
  return tellFamilies(db, {
    organizationId, section, studentIds: students.map((student) => student.id), siteUrl,
    title: `Please fill in: ${section.name}`, bodyFor: (child) => `For ${child}${dueWords(section)}.`,
  });
}

// "Send a reminder" in Answers: families who haven't filled it in hear now, at most once a day.
async function remindMissing(db, { organizationId, section, reachClasses = null, siteUrl = "", email = false, period = null }) {
  if (section.filledBy !== "parent" || section.status !== "live") return 0;
  const missing = (await studentsFor(db, organizationId, section, { reachClasses, period })).filter((student) => !student.entries);
  return tellFamilies(db, {
    organizationId, section, studentIds: missing.map((student) => student.id), key: "remind", fireKey: await schoolDay(organizationId), siteUrl, email, reminder: true,
    title: `Reminder: ${section.name}`, bodyFor: (child) => `Please fill it in for ${child}${dueWords(section)}.`,
  });
}

// Hourly: a required parent form with a deadline reminds the families who haven't filled it in,
// once, two days before (a missed hour catches up; nothing more than three days late).
// Is a form due on `dueDay` in its reminder window on school day `today`? From REMIND_DAYS_BEFORE days before the
// deadline, catching up (a missed hour) until three days late.
function reminderWindow(dueDay, today) {
  const days = Math.round((Date.parse(`${String(dueDay).slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  const from = days - REMIND_DAYS_BEFORE;
  return from >= -3 && from <= 0;
}

async function runReminders(db, { today = null, siteUrl = process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "" } = {}) {
  if (!(await ready(db))) return { runs: 0 };
  // "Two days before" is counted in each school's own days: ask for a window one day wider each way
  // than the server's day, then keep the sections whose own school's today falls in it.
  const utcToday = today || todayKey();
  const { rows: candidates } = await db.query(
    `SELECT *, due_date::text AS due_day FROM custom_sections WHERE status = 'live' AND filled_by = 'parent' AND required AND due_date IS NOT NULL
        AND due_date - $1::int BETWEEN $2::date - 4 AND $2::date + 1`,
    [REMIND_DAYS_BEFORE, utcToday]
  );
  const ids = [...new Set(candidates.map((row) => Number(row.organization_id)))];
  if (!today) { try { await require("./schoolTime").load(ids, db); } catch (_e) { /* the server's day below */ } }
  const rows = candidates.filter((row) => reminderWindow(row.due_day, today || require("./schoolTime").todayKey(Number(row.organization_id))));
  let runs = 0;
  for (const row of rows) {
    const section = fromRow(row);
    const organizationId = Number(row.organization_id);
    const missing = (await studentsFor(db, organizationId, section)).filter((student) => !student.entries);
    runs += await tellFamilies(db, {
      organizationId, section, studentIds: missing.map((student) => student.id), key: "due", fireKey: section.dueDate, siteUrl, email: true, reminder: true,
      title: `Reminder: ${section.name}`, bodyFor: (child) => `Please fill it in for ${child}${dueWords(section)}.`,
    });
  }
  return { runs };
}

// ── Answers elsewhere: a spreadsheet, and the report card ───────────────────────────────
const answerFields = (section) => section.fields.filter((field) => FIELD_TYPES[field.type] && FIELD_TYPES[field.type].input !== false);
const EXPORT_ROWS = 50000;

// Every answer of a section as spreadsheet rows (Answers › Download): one row per answer, a
// column per field, values as people read them; then the students with nothing yet.
async function exportRows(db, organizationId, section, { reachClasses = null, studentIds = null, period = null } = {}) {
  const students = await studentsFor(db, organizationId, section, { reachClasses, studentIds, period });
  const byId = new Map(students.map((student) => [student.id, student]));
  const fields = answerFields(section);
  const { rows } = await db.query(
    `SELECT e.entry_id, e.student_id, e.data, e.saved_by_type, e.saved_by_name, e.updated_at, e.entry_date::text AS entry_day, t.term_name, sy.year_label
       FROM custom_section_entries e
       LEFT JOIN terms t ON t.term_id = e.term_id AND t.organization_id = e.organization_id
       LEFT JOIN school_years sy ON sy.id = e.school_year_id
      WHERE e.organization_id = $1 AND e.section_id = $2 AND e.student_id = ANY($3::int[])
      ORDER BY e.student_id, e.created_at LIMIT ${EXPORT_ROWS}`,
    [organizationId, section.id, students.map((student) => student.id)]
  );
  // A Status column where steps are (or were) asked after it was sent (feature form_flows).
  const flows = await require("./formFlows").statusFor(db, organizationId, rows.map((row) => row.entry_id), { trail: false }).catch(() => new Map());
  const withStatus = flows.size > 0;
  const header = ["Student", "Class", "Day", "Term", "School year", "Saved", "Saved by", ...(withStatus ? ["Status"] : []), ...fields.map((field) => field.label)];
  const out = rows.map((row) => {
    const student = byId.get(Number(row.student_id)) || {};
    return [student.name || "", student.className || "", row.entry_day || "", row.term_name || "", row.year_label || "", new Date(row.updated_at).toISOString().slice(0, 16).replace("T", " "),
      [row.saved_by_name, row.saved_by_type === "staff" ? "" : `(${row.saved_by_type})`].filter(Boolean).join(" "),
      ...(withStatus ? [(flows.get(Number(row.entry_id)) || {}).label || ""] : []),
      ...fields.map((field) => (field.type === "file" && Array.isArray(row.data[field.id]) ? row.data[field.id].map((f) => require("./storedFiles").fileLink(f, { absolute: true })).filter(Boolean).join(" ") : display(field, row.data[field.id])))];
  });
  students.filter((student) => !student.entries).forEach((student) => out.push([student.name, student.className, "", "", "", "", "Not yet", ...(withStatus ? [""] : []), ...fields.map(() => "")]));
  return [header, ...out];
}

// The attendance page's extra columns: classroom sections collected every day that asked for a
// column (a lunch count), with that day's answers for the class. A school without one costs no
// query; with one, a single read for the whole class.
async function attendanceColumns(db, organizationId, { classId, day, builder = false }) {
  if (!(await ready(db)) || !classId) return [];
  const sections = (await listSections(db, organizationId, { status: "live" }))
    .filter((section) => section.attendance && inSection(section, classId) && (!section.protected || builder))
    .map((section) => ({ section, fields: quickFields(section).filter((field) => field.type !== "seat") }))
    .filter((item) => item.fields.length);
  if (!sections.length) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT ON (e.section_id, e.student_id) e.section_id, e.student_id, e.data
       FROM custom_section_entries e JOIN students s ON s.student_id = e.student_id AND s.organization_id = e.organization_id
      WHERE e.organization_id = $1 AND e.section_id = ANY($2::int[]) AND e.entry_date = $3::date AND s.class_id = $4
      ORDER BY e.section_id, e.student_id, e.updated_at DESC`,
    [organizationId, sections.map((item) => item.section.id), dayOf({ day }), classId]
  );
  return sections.map(({ section, fields }) => ({
    id: section.id,
    name: section.name,
    fields: fields.map((field) => ({ id: field.id, label: field.label, type: field.type, options: field.options || [], display: field.display || "", icons: field.icons || {} })),
    values: Object.fromEntries(rows.filter((row) => Number(row.section_id) === section.id).map((row) => [row.student_id, row.data || {}])),
  }));
}

// What prints on report cards: the sections marked "Show on report cards" for this class (less
// those Report Settings › Advanced unticked for it, `visibility`: { sectionId: false }), with each
// student's answers for the report's term. `sections`: student -> [{ name, rows }]. `remarks`:
// student -> { slot: { text, section } }, the answers of fields that print as a remark (feature
// report_remarks_forms), which then stay out of their section's rows so nothing prints twice.
// Schools without such a section cost no query.
// `every`: a template's own form fields ({{form[Section].Field}}) may use any live section that isn't
// protected, a list or collected daily or weekly, not only those printed on the standard card.
async function reportCard(db, organizationId, { classId, termId, studentIds, visibility = null, every = false }) {
  const result = { sections: new Map(), remarks: new Map() };
  const out = result.sections;
  if (!(await ready(db)) || !studentIds || !studentIds.length) return result;
  const shown = (section) => !visibility || typeof visibility !== "object" || visibility[section.id] !== false;
  const asRemarks = !every && remarksOn(organizationId);
  const usable = (section) => (every ? !section.multiple && !section.protected && section.repeat !== "day" && section.repeat !== "week" : section.reportCard);
  const sections = (await listSections(db, organizationId, { status: "live" })).filter((section) => usable(section) && inSection(section, classId) && shown(section));
  if (!sections.length) return result;
  const [period, { rows }] = await Promise.all([
    periodFor(db, organizationId, termId),
    db.query(
      `SELECT section_id, student_id, data, term_id, school_year_id FROM custom_section_entries
        WHERE organization_id = $1 AND section_id = ANY($2::int[]) AND student_id = ANY($3::int[])
        ORDER BY updated_at DESC LIMIT 20000`,
      [organizationId, sections.map((section) => section.id), studentIds.map(Number)]
    ),
  ]);
  sections.forEach((section) => {
    const byId = new Map(section.fields.map((field) => [field.id, field]));
    const asRemark = asRemarks ? remarkFields(section) : [];
    const mapped = new Set(asRemark.map((field) => field.id));
    const done = new Set();
    rows.forEach((row) => {
      const studentId = Number(row.student_id);
      if (Number(row.section_id) !== section.id || done.has(studentId) || !inPeriod(section, period, row)) return;
      done.add(studentId); // the newest answer of the period
      const data = row.data || {};
      // A remark goes in its usual place on the card; the first section to answer it wins.
      asRemark.forEach((field) => {
        const value = isVisible(field, data, byId) ? display(field, data[field.id]).trim() : "";
        if (!value) return;
        const slots = result.remarks.get(studentId) || {};
        if (!slots[field.printsAs]) slots[field.printsAs] = { text: value, section: section.name, sectionId: section.id };
        result.remarks.set(studentId, slots);
      });
      const lines = answerFields(section)
        .filter((field) => !mapped.has(field.id) && field.type !== "file" && isVisible(field, data, byId) && !isEmpty(data[field.id]))
        .map((field) => ({ label: field.label, value: display(field, data[field.id]) }));
      if (!lines.length) return;
      if (!out.has(studentId)) out.set(studentId, []);
      out.get(studentId).push({ name: section.name, rows: lines });
    });
  });
  return result;
}
const reportCardSections = async (db, organizationId, options) => (await reportCard(db, organizationId, options)).sections;

// ── Report-card remarks (feature report_remarks_forms) ──────────────────────────────────
// The remarks a school uses today: the remark types its classroom pop-up asks for (Report
// Settings › Class Remark Types), then its own remark types, each with its ready-made remarks
// (Global Remarks). `slots`: every remark a field can print as.
async function schoolRemarks(db, organizationId) {
  const org = Number(organizationId);
  const [settings, types, presets] = await Promise.all([
    db.query(
      `SELECT display_settings->'sections'->'classroomRemarkTypes' AS types FROM report_settings
        WHERE organization_id = $1 AND jsonb_typeof(display_settings->'sections'->'classroomRemarkTypes') = 'array'
        ORDER BY setting_id DESC LIMIT 500`,
      [org]
    ).then((r) => r.rows).catch(() => []),
    db.query("SELECT type_key, label, obsolete_at FROM organization_custom_remark_types WHERE organization_id = $1 ORDER BY LOWER(label), id", [org])
      .then((r) => r.rows).catch(() => []),
    db.query("SELECT remark, remark_type FROM remarks WHERE organization_id = $1 AND obsolete_at IS NULL ORDER BY LOWER(remark), id", [org])
      .then((r) => r.rows).catch(() => []),
  ]);
  const custom = types.map((row) => {
    const key = String(row.type_key || "").trim().toLowerCase();
    const pretty = key.replace(/^custom:/, "").split(/[-_\s]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
    return { key, label: text(row.label, 60) || pretty || "Custom remarks", obsolete: Boolean(row.obsolete_at) };
  }).filter((type) => remarkSlot(type.key) && type.key.startsWith("custom:"));
  const labelOf = (key) => REMARK_LABELS[key] || (custom.find((type) => type.key === key) || {}).label || "";
  // The classroom's choice, as the classroom reads it: the newest one that isn't just "teacher".
  const sets = settings.map((row) => (Array.isArray(row.types) ? row.types.map(remarkSlot).filter((key) => key && labelOf(key)) : [])).filter((set) => set.length);
  const asked = sets.find((set) => !(set.length === 1 && set[0] === "teacher")) || sets[0] || ["teacher"];
  // Report remarks starts with the four built-in remarks (and every remark the classroom asked for).
  const used = [...new Set([...REMARK_SLOTS, ...asked, ...custom.filter((type) => !type.obsolete).map((type) => type.key)])];
  return {
    used: used.map((key) => ({
      key,
      label: labelOf(key),
      suggestions: presets.filter((row) => String(row.remark_type || "").trim().toLowerCase() === key).map((row) => String(row.remark || "")),
    })),
    slots: [...REMARK_SLOTS.map((key) => ({ key, label: REMARK_LABELS[key] })), ...custom.filter((type) => !type.obsolete).map(({ key, label }) => ({ key, label }))],
  };
}

// Report remarks, the section every school has: a classroom section collected every term that
// prints on report cards, one long answer per remark (the four built-in ones, then the school's
// own remark types), the school's ready-made remarks offered as suggestions. Made live and shown
// beside each student, so teachers write remarks from the Students list. A school can untick
// "Beside each student": the remark pop-up is then asked again (see remarkSectionsFor).
function remarksSection(remarks) {
  return normalizeSection({
    name: REMARKS_NAME, icon: "pencil", filledBy: "staff", repeat: "term", reportCard: true, beside: true, status: "live",
    notes: "Each field prints as a remark on the report card, in its usual place.",
    fields: ((remarks && remarks.used) || []).map((type) => ({
      type: "textarea", label: type.label, printsAs: type.key, suggestions: type.suggestions,
      key: REMARK_LABELS[type.key] ? `${type.key}Remarks` : keyFrom(type.key.replace(/^custom:/, "").replace(/[-_]+/g, " ")),
    })),
  });
}

// The built-in Report remarks section of a school: made the first time the Custom editor or
// Report Settings reads it, from the school's remark types and ready-made remarks; a school's
// older "Report card remarks" section is adopted (renamed, answers untouched). A section the
// school hid stays hidden: it is only made when the school has none at all.
const ensured = new BoundedMap(500);
async function ensureRemarksSection(db, organizationId, actorId = null) {
  const made = await ensureRemarksOnly(db, organizationId, actorId);
  await ensureSkillsSection(db, organizationId, actorId).catch((error) => console.error("[Custom forms] skills & effort:", error.message));
  return made;
}
async function ensureRemarksOnly(db, organizationId, actorId = null) {
  const org = Number(organizationId);
  if (!org || !(await ready(db))) return null;
  const hit = ensured.get(org);
  if (hit && Date.now() - hit < 60 * 1000) return true;
  const { rows } = await db.query("SELECT section_id, options->>'builtin' AS b, name, options->>'beside' AS beside, options->>'besideChosen' AS chosen FROM custom_sections WHERE organization_id = $1 AND (options->>'builtin' = $2 OR name = ANY($3::text[])) ORDER BY (options->>'builtin' = $2) DESC, section_id LIMIT 1", [org, BUILTIN_REMARKS, REMARKS_OLD_NAMES]);
  if (rows[0] && rows[0].b === BUILTIN_REMARKS) {
    // Shown beside each student unless the school itself unticked that.
    if (rows[0].beside !== "true" && rows[0].chosen !== "true") {
      forget(org);
      await db.query("UPDATE custom_sections SET options = options || '{\"beside\": true}'::jsonb, updated_at = NOW() WHERE organization_id = $1 AND section_id = $2", [org, rows[0].section_id]);
    }
    ensured.set(org, Date.now());
    return true;
  }
  forget(org);
  if (rows[0]) {
    // An older section keeps the school's own choice of "Beside each student".
    await db.query("UPDATE custom_sections SET name = $3, options = options || jsonb_build_object('builtin', $4::text) || CASE WHEN options->>'beside' = 'true' THEN '{}'::jsonb ELSE '{\"besideChosen\": true}'::jsonb END, updated_at = NOW() WHERE organization_id = $1 AND section_id = $2", [org, rows[0].section_id, REMARKS_NAME, BUILTIN_REMARKS]);
  } else {
    const remarks = await schoolRemarks(db, org);
    const seed = remarksSection(remarks);
    // Fields keep their ids across saves, so answers (stored by field id) stay with them.
    const clean = JSON.parse(JSON.stringify(seed));
    const inserted = await db.query(
      `INSERT INTO custom_sections (name, icon, notes, multiple, filled_by, class_ids, show_parents, show_students, protected, required, due_date, status, fields, options, once, organization_id, created_by, position)
       SELECT $1,$2,$3,FALSE,'staff','{}',FALSE,FALSE,FALSE,FALSE,NULL,'live',$4::jsonb,$5::jsonb,FALSE,$6,$7,COALESCE((SELECT MAX(position) + 1 FROM custom_sections WHERE organization_id = $6), 0)
        WHERE NOT EXISTS (SELECT 1 FROM custom_sections WHERE organization_id = $6 AND options->>'builtin' = $8)
          AND (SELECT COUNT(*) FROM custom_sections WHERE organization_id = $6) < $9
       ON CONFLICT DO NOTHING RETURNING section_id`,
      [REMARKS_NAME, clean.icon, clean.notes || null, JSON.stringify(clean.fields), JSON.stringify({ repeat: "term", reportCard: true, beside: true, tile: false, attendance: false, tell: clean.tell, via: clean.via, builtin: BUILTIN_REMARKS }), org, actorId || null, BUILTIN_REMARKS, MAX_SECTIONS]
    ).catch((error) => { console.error("[Custom forms] report remarks:", error.message); return { rows: [] }; });
    if (!inserted.rows.length && !(await db.query("SELECT 1 FROM custom_sections WHERE organization_id = $1 AND options->>'builtin' = $2", [org, BUILTIN_REMARKS])).rows.length) return null;
  }
  forget(org);
  ensured.set(org, Date.now());
  return true;
}

// Skills & effort: a ready-made classroom section every school starts with, collected every term and
// printed on the report card (Effort, Participation, Homework, Punctuality, Works well with others,
// Follows instructions, each Excellent / Good / Satisfactory / Needs improvement). It is made once, the
// first time the school's Custom editor or Report Settings is read (`options.seeded`), only when the
// school has no section of that name, and a school that switches it off or "removes" it keeps it hidden
// (see deleteSection): it is never made again and never turned back on.
const SEEDED_SKILLS = "skills_effort";
const SKILLS_NAME = "Skills & effort";
const SKILL_LEVELS = ["Excellent", "Good", "Satisfactory", "Needs improvement"];
const SKILL_ITEMS = ["Effort", "Participation", "Homework", "Punctuality", "Works well with others", "Follows instructions"];
const seededSkills = new BoundedMap(500);
async function ensureSkillsSection(db, organizationId, actorId = null) {
  const org = Number(organizationId);
  if (!org || !(await ready(db))) return null;
  const hit = seededSkills.get(org);
  if (hit && Date.now() - hit < 5 * 60 * 1000) return true;
  const clean = normalizeSection({
    name: SKILLS_NAME, icon: "star", filledBy: "staff", repeat: "term", reportCard: true, status: "live",
    fields: SKILL_ITEMS.map((label) => ({ type: "choice", label, options: SKILL_LEVELS, width: "half" })),
  });
  const inserted = await db.query(
    `INSERT INTO custom_sections (name, icon, notes, multiple, filled_by, class_ids, show_parents, show_students, protected, required, due_date, status, fields, options, once, organization_id, created_by, position)
     SELECT $1,$2,NULL,FALSE,'staff','{}',FALSE,FALSE,FALSE,FALSE,NULL,'live',$3::jsonb,$4::jsonb,FALSE,$5,$6,COALESCE((SELECT MAX(position) + 1 FROM custom_sections WHERE organization_id = $5), 0)
      WHERE NOT EXISTS (SELECT 1 FROM custom_sections WHERE organization_id = $5 AND (options->>'seeded' = $7 OR lower(name) = lower($1)))
        AND (SELECT COUNT(*) FROM custom_sections WHERE organization_id = $5) < $8
     ON CONFLICT DO NOTHING RETURNING section_id`,
    [SKILLS_NAME, clean.icon, JSON.stringify(clean.fields), JSON.stringify({ repeat: "term", reportCard: true, beside: false, tile: false, attendance: false, tell: clean.tell, via: clean.via, seeded: SEEDED_SKILLS }), org, actorId || null, SEEDED_SKILLS, MAX_SECTIONS - 1]
  );
  if (inserted.rows.length) forget(org);
  seededSkills.set(org, Date.now());
  return true;
}

// Where Report remarks stands for a school, for Report Settings: `state` is "on" (live), "off"
// (the school left it out), or "unavailable" (the Custom editor isn't set up yet).
async function remarksCard(db, organizationId) {
  if (!(await ready(db))) return { state: "unavailable", fields: [] };
  await ensureRemarksSection(db, organizationId).catch(() => null);
  const section = (await listSections(db, organizationId, { fresh: true })).find((item) => item.builtin);
  if (!section) return { state: "unavailable", fields: [] };
  return {
    state: section.status === "live" ? "on" : "off",
    id: section.id,
    beside: section.beside,
    fields: (section.fields || []).filter((field) => !field.retired && (field.type === "text" || field.type === "textarea")).map((field) => ({ id: field.id, label: field.label, printsAs: field.printsAs || "" })),
  };
}

// Report Settings' one list of remarks: a remark checked "in class" is a field of Report remarks, so
// teachers write it from the class's Students list (the icon beside each student); an unchecked one is
// retired (its answers stay with it and come back when it's checked again). The caller saves the
// classroom pop-up's own list with the same keys, so the classroom never asks for anything else.
async function setClassRemarks(db, organizationId, keys, actorId) {
  const org = Number(organizationId);
  if (!org || !(await ready(db))) return null;
  await ensureRemarksSection(db, org, actorId);
  const section = (await listSections(db, org, { fresh: true })).find((item) => item.builtin);
  if (!section) return null;
  const remarks = await schoolRemarks(db, org);
  const wanted = new Set((keys || []).map(remarkSlot).filter(Boolean));
  const fields = JSON.parse(JSON.stringify(section.fields || []));
  const isRemark = (field) => field.type === "text" || field.type === "textarea";
  for (const type of remarks.slots) {
    const label = String(type.label || "").toLowerCase();
    const field = fields.find((item) => isRemark(item) && item.printsAs === type.key)
      || fields.find((item) => isRemark(item) && item.retired && text(item.label, 60).toLowerCase() === label);
    if (wanted.has(type.key)) {
      if (field) {
        field.retired = false;
        field.printsAs = type.key;
      } else {
        const seed = remarks.used.find((item) => item.key === type.key);
        fields.push({
          type: "textarea", label: type.label, printsAs: type.key, suggestions: (seed && seed.suggestions) || [],
          key: REMARK_LABELS[type.key] ? `${type.key}Remarks` : keyFrom(type.key.replace(/^custom:/, "").replace(/[-_]+/g, " ")),
        });
      }
    } else if (field && !field.retired) {
      field.retired = true;
    }
  }
  const saved = await saveSection(db, org, { ...section, fields }, actorId, { builtin: true });
  forget(org);
  return saved && saved.section;
}

// "Turn on": the school's Report remarks live again (made if it has none).
async function turnOnRemarks(db, organizationId, actorId) {
  if (!(await ready(db))) return null;
  await ensureRemarksSection(db, organizationId, actorId);
  forget(organizationId);
  const section = (await listSections(db, organizationId, { fresh: true })).find((item) => item.builtin);
  if (!section) return null;
  if (section.status === "live") return section;
  const saved = await saveSection(db, organizationId, { ...section, status: "live" }, actorId);
  return saved && saved.section;
}

// Report Settings › Advanced (feature report_remarks_forms): the live sections on report cards,
// for its list of which sections each class prints (`remarks`: the fields printing as remarks;
// `ownRows`: whether anything prints under the section's name). Null where the feature is off.
async function reportSettingsSections(db, organizationId) {
  if (!remarksOn(organizationId) || !(await ready(db))) return null;
  return (await listSections(db, organizationId, { status: "live" })).filter((section) => section.reportCard).map((section) => ({
    id: section.id,
    name: section.name,
    classIds: section.classIds,
    remarks: remarkFields(section).map((field) => field.label),
    ownRows: answerFields(section).some((field) => !field.retired && !field.printsAs && field.type !== "file"),
  }));
}

// Forms a student still has to fill in, for their bell and dashboard.
async function studentToDo(db, organizationId, studentId) {
  if (!(await ready(db))) return [];
  if (!(await liveFor(db, organizationId, "student")).some((section) => section.filledBy === "student")) return [];
  const student = await studentInfo(db, organizationId, studentId);
  const forms = await portalForms(db, organizationId, student, "student");
  return forms.filter((form) => form.todo);
}

// A student's dashboard: how many forms under "Forms" are waiting, and the forms with a tile of
// their own (each says whether it is still to do). Nothing is read when no form is for students.
async function studentDashboard(db, organizationId, studentId, { day = null } = {}) {
  const none = { toDo: 0, tiles: [] };
  if (!(await ready(db))) return none;
  if (!(await liveFor(db, organizationId, "student")).length) return none;
  const forms = await portalForms(db, organizationId, await studentInfo(db, organizationId, studentId), "student", { day });
  return {
    toDo: forms.filter((form) => form.todo && !form.tile).length,
    tiles: forms.filter((form) => form.tile).map((form) => ({ id: form.id, name: form.name, icon: form.icon, todo: form.todo })),
  };
}

module.exports = {
  WEBSITE_TYPES, FIELD_TYPES, ICONS, OPS, keyFrom,
  normalizeSection, normalizeEntry, conditionMet, isVisible, isEmpty, display,
  ready, readySync, staffReach, sectionsForStaff, inSection, liveFor, tilesFor, ownTile,
  listSections, getSection, saveSection, deleteSection, saveOrder, entryCounts, forget, setClassRemarks,
  currentPeriod, periodFor, reminderWindow,
  studentsFor, studentInfo, entriesFor, saveEntry, deleteEntry, portalForms, toDoMany,
  buildersOf, afterSave, announce, runReminders, remindMissing, exportRows, reportCardSections, reportCard, studentToDo, studentDashboard,
  quickFields, attendanceColumns, REPEATS, ANSWER_ICONS,
  // Report-card remarks and forms beside each student (feature report_remarks_forms).
  REMARK_SLOTS, REMARK_LABELS, REMARKS_NAME, resetSkillsCache: () => { seededSkills.clear && seededSkills.clear(); }, remarkSlot, remarksOn, ensureRemarksSection, remarksCard, turnOnRemarks, remarkFields, remarkSectionsFor, classRemarks, besideFor,
  schoolRemarks, remarksSection, reportSettingsSections,
};
