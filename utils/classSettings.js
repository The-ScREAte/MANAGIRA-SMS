"use strict";

// Class settings (feature class_settings): what each class has switched on and who sees what
// about it. One row per class in class_settings (database/migrations/2026-12-09_class_settings.sql);
// a class without a row, or a key missing from its row, uses DEFAULTS. Read through here only.
//
// "Share with": each item (attendance, lunch, report cards, GPA, bus & transport, student files,
// portfolio, and a teacher's email, phone and About me) has a switch for parents and one for
// students. Everything is on until a school turns it off, except a teacher's phone (off until on).
//
// Who may change them (permission Class Settings, follow-up Every Class):
//  - Every Class: every class, from Management › Class settings and in any classroom;
//  - Class Settings alone: the classes the person leads (main or assistant teacher), in the classroom;
//  - neither: nothing, and the page isn't offered.
// The school's attendance calendar stays in Settings › School rules (one per school and term);
// Class settings shows it and links there.
//
// "Class menu": which items a class's own Class Tools menu offers (the item, its panel, its address and, where the item has
// them, its routes and page-finder line). One switch each; a class that never chose has the default, which is never written to
// its row until someone chooses (so a default can change later; applyChanges prunes them, see MENU_DEFAULTS):
//   transportTab (on)  Transportation: the class's School bus / Carpool page. Its sub-switches transportBus and transportCarpool
//                      (on) say which of the two tabs the class has; at least one stays on while transportTab is on. A tab
//                      also needs the school to really have it (Transportation integration, carpools.stateFor): transportShown.
//                      (Distinct from the Share with item "transport", which is what parents and students see.)
//   discussions (OFF)  Discussions;  lessonPlans (OFF)  Lesson plans;  docsSheets (OFF)  Docs & sheets;
//   financeTab (on)    Finance (PayGira), the class collector's page;  parentMessages (on)  Parent messages.
// Turning one off only hides it and refuses its class-scoped routes; nothing saved is changed or deleted.

const { BoundedMap } = require("./boundedMap");

const FEATURE = "class_settings";

// What each item covers. Every audience starts with everything shared.
const SHARE_ITEMS = [
  { key: "attendance", label: "Attendance", help: "Daily attendance and overall attendance." },
  { key: "lunch", label: "Lunch", help: "Lunch days and overall lunch." },
  { key: "reportCards", label: "Report cards", help: "Report cards, as soon as they're published." },
  { key: "gpa", label: "GPA", help: "This term's GPA and the cumulative GPA over finished terms (letter grades only)." },
  { key: "transport", label: "Bus & transport", help: "The bus tracker, boarding and driver reports about the student." },
  { key: "files", label: "Student files", help: "Files on the student's record set to Family." },
  { key: "portfolio", label: "Portfolio", help: "Marked work and documented tests, term by term." },
  // Feature class_agenda. The class agenda: items the teacher wrote, online tests, events shared with families and the class timetable.
  // Students also tick their own to-dos off; parents only read.
  { key: "agenda", label: "Agenda", help: "The class agenda: items the teacher writes, online tests, events and the class timetable. Students tick their own to-dos; parents only read." },
  // Feature lesson_notes. A teacher's posted lesson plan shows on the Agenda for the people it is shared with here (their title,
  // subject and homework line only: never the full note or its files). Off until the school turns it on, for both audiences.
  { key: "lessonNotes", label: "Lesson plans", help: "Posted lesson plans on the class agenda (the title, the subject and the homework line) and the lesson plans a teacher shares as a test resource, which open read only. Never a reviewer's comments. Off until you turn it on." },
  // Feature alert_rules. The school decides whether families can set alerts about this class's students;
  // an alert about attendance, the bus or report cards also follows that item's own switch.
  { key: "alerts", label: "Alerts", help: "Whether they can set alerts about scores, absences and the bus. Each alert also follows its own item (attendance, bus & transport, report cards)." },
  // About the child's teachers (feature teacher_cards; their names always show on the Teachers page).
  { key: "teacherEmail", label: "Teacher's email", help: "Each teacher's email on the Teachers page." },
  { key: "teacherPhone", label: "Teacher's phone", help: "Each teacher's phone number on the Teachers page. Off until a school turns it on." },
  { key: "teacherAbout", label: "Teacher's About me", help: "The fun fact and photos each teacher adds to their profile." },
  // Feature class_discussions. Students and parents take part only in discussions a teacher invited them to;
  // switching Parents off takes the class's parents out of every discussion.
  { key: "discussions", label: "Discussions", help: "Students and parents: the discussions they are invited to, where they can read and post. Parents are only in a discussion when the teacher includes them; switch Parents off to keep them out of every discussion in this class." },
];
// Off until a school turns it on: a teacher's phone is often their own.
const OFF_BY_DEFAULT = new Set(["teacherPhone"]);
// Off until a school turns it on, for one audience only (discussions are on for both: a teacher decides who joins each one).
const OFF_BY_DEFAULT_FOR = Object.freeze({ parents: new Set(["lessonNotes"]), students: new Set(["lessonNotes"]) });
const AUDIENCES = [
  { key: "parents", label: "Parents" },
  { key: "students", label: "Students" },
];
const shareDefaults = (audience) => Object.freeze(Object.fromEntries(SHARE_ITEMS.map((item) => [item.key, !OFF_BY_DEFAULT.has(item.key) && !(OFF_BY_DEFAULT_FOR[audience] && OFF_BY_DEFAULT_FOR[audience].has(item.key))])));

// Tell parents when a student is absent or late several times in a week (feature attendance_notices): on, after 3.
const NOTICE_DEFAULTS = Object.freeze({ absent: Object.freeze({ on: true, count: 3 }), late: Object.freeze({ on: true, count: 3 }) });
const NOTICE_KINDS = ["absent", "late"];
const NOTICE_MAX = 10;
function normalizeNotices(raw) {
  const given = raw && typeof raw === "object" ? raw : {};
  return Object.fromEntries(NOTICE_KINDS.map((kind) => {
    const row = given[kind] && typeof given[kind] === "object" ? given[kind] : {};
    const count = Math.round(Number(row.count));
    return [kind, {
      on: typeof row.on === "boolean" ? row.on : NOTICE_DEFAULTS[kind].on,
      count: Number.isFinite(count) ? Math.min(NOTICE_MAX, Math.max(1, count)) : NOTICE_DEFAULTS[kind].count,
    }];
  }));
}

// The Class menu's defaults, in one place: off for Discussions, Lesson plans and Docs & sheets until a school turns them on.
const MENU_DEFAULTS = Object.freeze({
  transportTab: true, transportBus: true, transportCarpool: true,
  discussions: false, lessonPlans: false, docsSheets: false,
  financeTab: true, parentMessages: true,
});
const MENU_KEYS = Object.freeze(Object.keys(MENU_DEFAULTS));

const DEFAULTS = Object.freeze({
  // Take attendance on the class's attendance page; off, the class has no attendance anywhere (utils/schoolServices.js classServices).
  attendance: true,
  // Take lunch beside attendance on the class attendance page.
  lunch: true,
  // Whether this class's students may use the student portal: on, and management or the class can
  // turn it off (the invite on a student's page and its endpoints follow it).
  portal: true,
  // The Class menu (see the header): every default is in MENU_DEFAULTS, above.
  ...MENU_DEFAULTS,
  // Lesson plans posted in this class go to the school's inspection queue (feature lesson_notes): off until management turns it on.
  inspectNotes: false,
  parents: shareDefaults("parents"),
  students: shareDefaults("students"),
});

// Every switch, with its stored key ("lunch", "parents.attendance", "students.lunch", ...).
const SWITCHES = [
  { key: "attendance", group: "class", label: "Take attendance", help: "Daily attendance for this class: its page, report cards, student pages, the portals and notices. Off: none of it shows for this class (what was saved stays)." },
  { key: "lunch", group: "class", label: "Take lunch", help: "A plate beside each student's checkbox on the attendance page, saved with attendance." },
  { key: "portal", group: "class", label: "Student portal", help: "Lets this class's students use the student portal; it decides who can be invited." },
  // The Class menu: whether each item is in the class's Class Tools menu.
  { key: "transportTab", group: "class", label: "Transportation", help: "Shows Transportation in this class's menu: who rides the school bus and who is in a carpool. Off: it isn't in the menu (nothing about buses or carpools is changed)." },
  { key: "transportBus", group: "class", label: "School bus", help: "The School bus tab on this class's Transportation page." },
  { key: "transportCarpool", group: "class", label: "Carpool", help: "The Carpool tab on this class's Transportation page." },
  { key: "discussions", group: "class", label: "Discussions", help: "Lets this class's teachers open discussion boards where invited students and parents talk, share pictures and files, and teachers moderate. Off until you turn it on. Off: no Discussions anywhere for this class (what was posted is kept)." },
  { key: "lessonPlans", group: "class", label: "Lesson plans", help: "Shows Lesson plans in this class's menu, and lets its teachers write them and families read the ones shared. Off until you turn it on. Off: no Lesson plans for this class (what was written is kept)." },
  { key: "inspectNotes", group: "class", label: "Inspect lesson plans", help: "Every lesson plan posted in this class goes to the school's inspection queue and the people who inspect are alerted. Off: managers can still read the notes, but nothing is queued. Only management changes it." },
  { key: "docsSheets", group: "class", label: "Docs & sheets", help: "Shows Docs & sheets in this class's menu. Off until you turn it on. Off: it isn't in the menu (the documents are kept)." },
  { key: "financeTab", group: "class", label: "Finance (PayGira)", help: "Shows Finance (PayGira) in this class's menu, for the people who collect for the class. Off: it isn't in the menu (the school's Finance is not changed)." },
  { key: "parentMessages", group: "class", label: "Parent messages", help: "Shows Parent messages in this class's menu. Off: it isn't in the menu and this class's message pages say so (messages already sent are kept; the school's Mail Room and the parents' own messages are not changed)." },
  ...SHARE_ITEMS.flatMap((item) => AUDIENCES.map((audience) => ({
    key: `${audience.key}.${item.key}`, group: "share", item: item.key, audience: audience.key,
    label: `${item.label} · ${audience.label}`, help: item.help,
  }))),
];
const SWITCH_KEYS = new Set(SWITCHES.map((s) => s.key));

const isOn = (organizationId) => require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) });

// A full settings object: the stored values over the defaults, every key a boolean.
function withDefaults(stored) {
  const raw = stored && typeof stored === "object" ? stored : {};
  const bool = (value, fallback) => (typeof value === "boolean" ? value : fallback);
  const share = (audience) => {
    const given = raw[audience] && typeof raw[audience] === "object" ? raw[audience] : {};
    return Object.fromEntries(SHARE_ITEMS.map((item) => [item.key, bool(given[item.key], DEFAULTS[audience][item.key])]));
  };
  // Settings management has locked: the class's own teachers can't change them (only Every Class can).
  const locks = {};
  if (raw.locks && typeof raw.locks === "object") Object.keys(raw.locks).forEach((key) => { if (SWITCH_KEYS.has(key) && raw.locks[key] === true) locks[key] = true; });
  const menu = Object.fromEntries(MENU_KEYS.map((key) => [key, bool(raw[key], DEFAULTS[key])]));
  return { attendance: bool(raw.attendance, DEFAULTS.attendance), lunch: bool(raw.lunch, DEFAULTS.lunch), portal: bool(raw.portal, DEFAULTS.portal), ...menu, inspectNotes: bool(raw.inspectNotes, DEFAULTS.inspectNotes), parents: share("parents"), students: share("students"), notices: normalizeNotices(raw.notices), locks };
}

// Where the feature is off for a school there are no switches, so every class behaves as before: everything on (every menu item too).
const everythingOn = () => ({ ...withDefaults(null), portal: true, ...Object.fromEntries(MENU_KEYS.map((key) => [key, true])) });
const isLocked = (settings, key) => Boolean(settings && settings.locks && settings.locks[key] === true);

// A school's rows, read at most every few seconds (pages ask once per class or student).
const CACHE_MS = 5000;
const cache = new BoundedMap(2000);
// When the table is missing (migration not run yet), ask again after a minute rather than never.
let missingSince = 0;
const MISSING_RETRY_MS = 60 * 1000;
const tableMissingNow = () => missingSince && Date.now() - missingSince < MISSING_RETRY_MS;

async function schoolRows(db, organizationId) {
  const orgId = Number(organizationId);
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
  let rows = new Map();
  if (!tableMissingNow()) {
    try {
      const result = await db.query("SELECT class_id, settings FROM class_settings WHERE organization_id = $1", [orgId]);
      rows = new Map(result.rows.map((r) => [Number(r.class_id), r.settings]));
      missingSince = 0;
    } catch (error) {
      if (error && error.code === "42P01") missingSince = Date.now(); // the migration hasn't run here yet
      else throw error;
    }
  }
  cache.set(orgId, { at: Date.now(), rows });
  return rows;
}

function forget(organizationId) { cache.delete(Number(organizationId)); }

// Whether the class_settings table exists on this database (pages show a note until it does).
// A "yes" stays a yes (a table is never dropped while the server runs): asked once per process, not on every class page.
let tableKnown = false;
async function ready(db) {
  if (tableKnown) return true;
  if (tableMissingNow()) return false;
  try { await db.query("SELECT 1 FROM class_settings LIMIT 0"); missingSince = 0; tableKnown = true; return true; } catch (error) {
    if (error && error.code === "42P01") { missingSince = Date.now(); return false; }
    throw error;
  }
}

// What the school itself turned off (Class & notif. settings, "School": utils/schoolServices.js) wins over every class:
// no attendance or lunch is shown, shared or sent, whatever a class's own switches say. A class's own Take attendance and
// Take lunch switches then decide for that class the same way, so what comes back says what the class really takes:
// settings.attendance and settings.lunch are the effective values (utils/schoolServices.js classServices reads them).
// { raw: true } gives the class's own switches as saved (the settings pages draw those).
function overlay(settings, svc) {
  const attendance = svc.attendance && settings.attendance !== false;
  const lunch = svc.lunch && settings.lunch !== false;
  // A class without Lesson plans in its own menu shares none with anyone (Share with › Lesson plans reads off).
  const plans = settings.lessonPlans === true;
  if (attendance && lunch && (plans || (!settings.parents.lessonNotes && !settings.students.lessonNotes))) return settings;
  const next = { ...settings, attendance, lunch, parents: { ...settings.parents }, students: { ...settings.students }, notices: { absent: { ...settings.notices.absent }, late: { ...settings.notices.late } } };
  if (!plans) { next.parents.lessonNotes = false; next.students.lessonNotes = false; }
  if (!lunch) { next.parents.lunch = false; next.students.lunch = false; }
  if (!attendance) {
    next.parents.attendance = false; next.students.attendance = false;
    next.notices.absent.on = false; next.notices.late.on = false;
  }
  return next;
}
const servicesOf = (db, organizationId) => require("./schoolServices").services(db, organizationId);

// One class's settings.
async function settingsFor(db, organizationId, classId, { raw = false } = {}) {
  const base = isOn(organizationId) ? withDefaults((await schoolRows(db, organizationId)).get(Number(classId))) : everythingOn();
  return raw ? base : overlay(base, await servicesOf(db, organizationId));
}

// Many classes at once: Map(classId -> settings).
async function settingsForClasses(db, organizationId, classIds, { raw = false } = {}) {
  const out = new Map();
  const ids = [...new Set((classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const rows = isOn(organizationId) ? await schoolRows(db, organizationId) : null;
  const svc = raw ? null : await servicesOf(db, organizationId);
  ids.forEach((id) => { const base = rows ? withDefaults(rows.get(id)) : everythingOn(); out.set(id, svc ? overlay(base, svc) : base); });
  return out;
}

// Whether something about a student is shared with an audience ("parents" or "students"; key:
// attendance, lunch, reportCards, transport), decided by the student's class (students.class_id).
// A student without a class: the defaults.
async function shared(db, organizationId, studentId, audience, key) {
  const svc = await servicesOf(db, organizationId);
  if ((key === "attendance" && !svc.attendance) || (key === "lunch" && !svc.lunch)) return false;
  if (!isOn(organizationId)) return true;
  const { rows } = await db.query("SELECT class_id FROM students WHERE student_id = $1 AND organization_id = $2", [Number(studentId), Number(organizationId)]);
  const classId = rows[0] && rows[0].class_id;
  const settings = classId ? await settingsFor(db, organizationId, classId) : withDefaults(null);
  return (settings[audience] || {})[key] !== false;
}

// For a list of students (a parent with several children): Map(studentId -> { attendance, lunch, ... }).
async function sharedFor(db, organizationId, studentIds, audience) {
  const out = new Map();
  const ids = [...new Set((studentIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return out;
  if (!isOn(organizationId)) { const all = overlay(everythingOn(), await servicesOf(db, organizationId))[audience]; ids.forEach((id) => out.set(id, all)); return out; }
  const { rows } = await db.query("SELECT student_id, class_id FROM students WHERE student_id = ANY($1::int[]) AND organization_id = $2", [ids, Number(organizationId)]);
  const byClass = await settingsForClasses(db, organizationId, rows.map((r) => r.class_id));
  const fallback = overlay(withDefaults(null), await servicesOf(db, organizationId));
  const classOf = new Map(rows.map((r) => [Number(r.student_id), Number(r.class_id) || null]));
  ids.forEach((id) => out.set(id, (byClass.get(classOf.get(id)) || fallback)[audience]));
  return out;
}

// Whether a class's students may use the student portal (every class, while the feature is off).
async function portalOn(db, organizationId, classId) {
  if (!isOn(organizationId)) return true;
  if (!classId) return DEFAULTS.portal;
  return Boolean((await settingsFor(db, organizationId, classId)).portal);
}

// Whether a class has Discussions on for an audience ("staff", "students" or "parents"): the school has the feature, class settings
// are on, the class's own Discussions switch is on, and (for students and parents) the class shares Discussions with them. Class
// settings off for a school means no Discussions (its switch can't be turned on). The school's attendance/lunch services don't apply.
async function discussionsOn(db, organizationId, classId, audience = "staff") {
  if (!require("./shards/features").isOn("class_discussions", { organizationId: Number(organizationId) })) return false;
  if (!classId) return false;
  const settings = await settingsFor(db, organizationId, classId, { raw: true });
  if (settings.discussions !== true) return false;
  // Students use the student portal: a class that keeps it from its students keeps Discussions from them too.
  if (audience === "students" && settings.portal === false) return false;
  return audience === "staff" || (settings[audience] || {}).discussions !== false;
}
// The same for many classes: Map(classId -> boolean).
async function discussionsOnFor(db, organizationId, classIds, audience = "staff") {
  const out = new Map();
  const ids = [...new Set((classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return out;
  const on = require("./shards/features").isOn("class_discussions", { organizationId: Number(organizationId) });
  if (!on) { ids.forEach((id) => out.set(id, false)); return out; }
  const byClass = await settingsForClasses(db, organizationId, ids, { raw: true });
  ids.forEach((id) => { const s = byClass.get(id); out.set(id, Boolean(s && s.discussions === true && !(audience === "students" && s.portal === false) && (audience === "staff" || (s[audience] || {}).discussions !== false))); });
  return out;
}

// Whether a class's posted lesson plans are inspected (feature lesson_notes, the class's Inspect lesson plans switch).
// Where class settings are off for the school there is no switch, so nothing is inspected.
async function inspectsNotes(db, organizationId, classId) {
  if (!isOn(organizationId) || !classId) return false;
  const features = require("./shards/features");
  if (!features.isOn("lesson_notes", { organizationId: Number(organizationId) })) return false;
  return (await settingsFor(db, organizationId, classId, { raw: true })).inspectNotes === true;
}
// The same for many classes: Map(classId -> boolean).
async function inspectsNotesFor(db, organizationId, classIds) {
  const out = new Map();
  const ids = [...new Set((classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const on = isOn(organizationId) && require("./shards/features").isOn("lesson_notes", { organizationId: Number(organizationId) });
  if (!on) { ids.forEach((id) => out.set(id, false)); return out; }
  const byClass = await settingsForClasses(db, organizationId, ids, { raw: true });
  ids.forEach((id) => out.set(id, Boolean(byClass.get(id) && byClass.get(id).inspectNotes === true)));
  return out;
}

// What is stored (not the defaults) for some classes: Map(classId -> settings object or undefined).
async function storedFor(db, organizationId, classIds) {
  const rows = await schoolRows(db, organizationId);
  return new Map((classIds || []).map((id) => [Number(id), rows.get(Number(id))]));
}

// Whether a change would leave Transportation on with neither tab (the save route refuses it with a sentence).
function transportConflict(current, key, on) {
  if (!["transportTab", "transportBus", "transportCarpool"].includes(key)) return false;
  const before = withDefaults(current);
  const after = withDefaults(applyChanges(current, { [key]: on }));
  // applyChanges ignores such a change, so it conflicts when the value didn't move although it was asked to.
  return after[key] !== Boolean(on) && before[key] !== Boolean(on);
}

// What a class's Transportation page offers: { item, bus, carpool }. `has` says what the school really has (bus: the Transportation
// integration is on; carpool: carpools.stateFor is on). A tab shows only when the class's switch is on AND the school has it; when the
// school has only one of the two, that one shows whenever the class has Transportation on (the sub-switches are not offered then).
function transportShown(settings, has = {}) {
  const s = settings || withDefaults(null);
  const bus = Boolean(has.bus), carpool = Boolean(has.carpool);
  if (s.transportTab === false || (!bus && !carpool)) return { item: false, bus: false, carpool: false };
  const both = bus && carpool;
  const showBus = bus && (!both || s.transportBus !== false);
  const showCarpool = carpool && (!both || s.transportCarpool !== false);
  return { item: showBus || showCarpool, bus: showBus, carpool: showCarpool };
}

// The Class menu for one class: { discussions, lessonPlans, docsSheets, financeTab, parentMessages, transportTab, transportBus, transportCarpool },
// booleans from the class's own switches (every one on where the school has no class settings).
async function menuFor(db, organizationId, classId) {
  const settings = await settingsFor(db, organizationId, classId, { raw: true });
  return Object.fromEntries(MENU_KEYS.map((key) => [key, settings[key] === true]));
}
// The same for many classes: Map(classId -> menu).
async function menuForClasses(db, organizationId, classIds) {
  const byClass = await settingsForClasses(db, organizationId, classIds, { raw: true });
  return new Map([...byClass].map(([id, settings]) => [id, Object.fromEntries(MENU_KEYS.map((key) => [key, settings[key] === true]))]));
}
// One item of it, for a route that has to refuse: menuItemOn(db, org, class, "lessonPlans").
async function menuItemOn(db, organizationId, classId, key) {
  if (!MENU_KEYS.includes(key) || !classId) return false;
  return (await settingsFor(db, organizationId, classId, { raw: true }))[key] === true;
}

const parentsSee = (db, organizationId, studentId, key) => shared(db, organizationId, studentId, "parents", key);
const parentsSeeFor = (db, organizationId, studentIds) => sharedFor(db, organizationId, studentIds, "parents");
const studentsSee = (db, organizationId, studentId, key) => shared(db, organizationId, studentId, "students", key);
const studentsSeeFor = (db, organizationId, studentIds) => sharedFor(db, organizationId, studentIds, "students");

// Turn changes like { "parents.lunch": false, "students.attendance": true, lunch: true } into a
// stored object, keeping only known keys.
function applyChanges(current, changes) {
  const next = withDefaults(current);
  const given = (key) => Boolean(changes && Object.prototype.hasOwnProperty.call(changes, key));
  // The Class menu's switches and the Discussions share switches are written only once someone chose them, so a default that
  // changes later reaches every class that never chose.
  const chosen = (key) => Boolean(current && typeof current === "object" && typeof current[key] === "boolean");
  const chose = { parents: Boolean(current && current.parents && typeof current.parents.discussions === "boolean"), students: Boolean(current && current.students && typeof current.students.discussions === "boolean") };
  const before = { transportBus: next.transportBus, transportCarpool: next.transportCarpool, transportTab: next.transportTab };
  const prune = () => {
    // Transportation keeps at least one of its two tabs: a change that would leave none is ignored.
    if (next.transportTab && !next.transportBus && !next.transportCarpool) { next.transportBus = before.transportBus; next.transportCarpool = before.transportCarpool; next.transportTab = before.transportTab; }
    MENU_KEYS.forEach((key) => { if (!chosen(key) && !given(key)) delete next[key]; });
    ["parents", "students"].forEach((who) => { if (!chose[who] && !given(`${who}.discussions`)) delete next[who].discussions; });
    return next;
  };
  Object.entries(changes || {}).forEach(([key, value]) => {
    // "notices": { absent: { on, count }, late: { on, count } }, any part of it.
    if (key === "notices") {
      if (value && typeof value === "object") NOTICE_KINDS.forEach((kind) => { if (value[kind] && typeof value[kind] === "object") next.notices[kind] = normalizeNotices({ [kind]: { ...next.notices[kind], ...value[kind] } })[kind]; });
      return;
    }
    const on = value === true || value === "true" || value === "on" || value === 1 || value === "1";
    // "lock:<switch>": management locks (or unlocks) a switch for the class.
    if (key.startsWith("lock:")) {
      const target = key.slice(5);
      if (!SWITCH_KEYS.has(target)) return;
      if (on) next.locks[target] = true; else delete next.locks[target];
      return;
    }
    if (!SWITCH_KEYS.has(key)) return;
    const [first, second] = key.split(".");
    if (second) next[first][second] = on;
    else next[first] = on;
  });
  return prune();
}

// Saves changes for one or more classes in one statement (one array per column). Two saves at
// once take turns (a per-school lock) and each starts from what the other wrote, so neither is lost.
async function save(db, organizationId, classIds, changes, { userId = null } = {}) {
  const orgId = Number(organizationId);
  const ids = [...new Set((classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`class-settings:${orgId}`]);
    const { rows: owned } = await client.query("SELECT class_id FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[])", [orgId, ids]);
    const ownedIds = owned.map((r) => Number(r.class_id));
    if (!ownedIds.length) { await client.query("ROLLBACK"); return []; }
    const { rows: current } = await client.query(
      "SELECT class_id, settings FROM class_settings WHERE organization_id = $1 AND class_id = ANY($2::int[])",
      [orgId, ownedIds]
    );
    const stored = new Map(current.map((r) => [Number(r.class_id), r.settings]));
    const values = ownedIds.map((id) => JSON.stringify(applyChanges(stored.get(id), changes)));
    await client.query(
      `INSERT INTO class_settings (organization_id, class_id, settings, updated_by, updated_at)
       SELECT $1, u.class_id, u.settings::jsonb, $4, NOW()
         FROM unnest($2::int[], $3::text[]) AS u(class_id, settings)
       ON CONFLICT (organization_id, class_id) DO UPDATE
         SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         WHERE class_settings.settings IS DISTINCT FROM EXCLUDED.settings`,
      [orgId, ownedIds, values, userId ? Number(userId) : null]
    );
    await client.query("COMMIT");
    forget(orgId);
    return ownedIds;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// What the signed-in person may manage: { all, classIds } (classIds: a Set, for "own classes").
async function access(db, req) {
  const { userHasPermission, PERMISSIONS, sessionActor } = require("../middleware/permissionMiddleware");
  const organizationId = Number(req.session && req.session.organizationId);
  if (!organizationId || !isOn(organizationId)) return { all: false, classIds: new Set(), on: false };
  const who = sessionActor(req);
  const [all, own] = await Promise.all([
    userHasPermission(db, who, PERMISSIONS.CLASS_SETTINGS_ALL),
    userHasPermission(db, who, PERMISSIONS.CLASS_SETTINGS),
  ]);
  if (all) return { all: true, classIds: null, on: true };
  if (!own) return { all: false, classIds: new Set(), on: true };
  const userId = Number(req.session.userId || (req.session.user && req.session.user.user_id) || 0);
  if (!userId) return { all: false, classIds: new Set(), on: true };
  const whole = await require("./mainTeacher").wholeClassSql(db, "uc");
  const { rows } = await db.query(
    `SELECT uc.class_id FROM user_classes uc JOIN classes c ON c.class_id = uc.class_id AND c.organization_id = $2
      WHERE uc.user_id = $1 AND ${whole}`,
    [userId, organizationId]
  );
  return { all: false, classIds: new Set(rows.map((r) => Number(r.class_id))), on: true };
}

const canManage = (granted, classId) => Boolean(granted && granted.on && (granted.all || (granted.classIds && granted.classIds.has(Number(classId)))));

module.exports = {
  FEATURE, DEFAULTS, MENU_DEFAULTS, MENU_KEYS, transportShown, transportConflict, storedFor, menuFor, menuForClasses, menuItemOn, SHARE_ITEMS, AUDIENCES, SWITCHES, isOn, ready, withDefaults, settingsFor, settingsForClasses,
  isLocked, portalOn, discussionsOn, discussionsOnFor, inspectsNotes, inspectsNotesFor, shared, sharedFor, parentsSee, parentsSeeFor, studentsSee, studentsSeeFor, applyChanges, save, access, canManage, forget,
  NOTICE_DEFAULTS, NOTICE_MAX, normalizeNotices,
};
