const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const render = (file, locals) => ejs.render(read(file), locals, { filename: path.join(root, file) });

const classSwitches = [
  { key: "attendance", label: "Take attendance", help: "" },
  { key: "lunch", label: "Take lunch", help: "" },
  { key: "portal", label: "Student portal", help: "" },
  { key: "transportTab", label: "Transportation", help: "" },
  { key: "transportBus", label: "School bus", help: "" },
  { key: "transportCarpool", label: "Carpool", help: "" },
  { key: "discussions", label: "Discussions", help: "" },
  { key: "lessonPlans", label: "Lesson plans", help: "" },
  { key: "inspectNotes", label: "Inspect lesson plans", help: "" },
  { key: "docsSheets", label: "Docs & sheets", help: "" },
  { key: "financeTab", label: "Finance (PayGira)", help: "" },
  { key: "parentMessages", label: "Parent messages", help: "" },
];
const shareItems = [
  { key: "attendance", label: "Attendance", help: "", needs: "attendance" },
  { key: "reportCards", label: "Report cards", help: "", needs: null },
];
const audiences = [{ key: "parents", label: "Parents" }, { key: "students", label: "Students" }];
const keys = [...classSwitches.map((s) => s.key), ...shareItems.flatMap((i) => audiences.map((a) => `${a.key}.${i.key}`))];
const r = (over = {}) => ({ id: 7, name: "Grade 3", on: Object.fromEntries(keys.map((k) => [k, true])), locked: {}, notices: { absent: { on: true, count: 3 }, late: { on: true, count: 3 } }, ...over });
const groups = (over = {}) => render("views/partials/classSettingsGroups.ejs", { r: r(), mode: "class", canLock: false, classSwitches, shareItems, audiences, noticesOn: true, disabled: null, classId: 7, ...over });

test("a class's settings are short groups with plain headings, and the long lists are closed folds", () => {
  const html = groups();
  ["Attendance and lunch", "Student portal", "Class menu"].forEach((title) => assert.match(html, new RegExp(`cset-group__title">${title}<`)));
  assert.match(html, /<details class="cset-fold" data-cs-fold="share">/);
  assert.match(html, /<details class="cset-fold" data-cs-fold="notices"/);
  assert.doesNotMatch(html, /<details[^>]* open/, "folds start closed");
  assert.match(html, /Share with parents and students/);
  // The switches outside the folds: that is all someone sees at first (the Class menu's School bus, Carpool and Inspect lesson plans sit under theirs).
  const beforeFolds = html.slice(0, html.indexOf("<details"));
  assert.equal((beforeFolds.match(/role="switch"/g) || []).length, classSwitches.length);
  // Every switch keeps the key and class the save route and script read.
  keys.forEach((k) => assert.match(html, new RegExp(`data-cs-key="${k.replace(".", "\\.")}" data-cs-class="7"`)));
});

test("padlocks: none for a teacher unless locked, buttons for a manager, a quiet closed one where locked", () => {
  assert.equal((groups().match(/class="cset-lock[ "]/g) || []).length, 0, "no padlock at all without locks");
  const locked = groups({ r: r({ locked: { portal: true } }) });
  assert.match(locked, /cset-lock is-locked is-static/);
  assert.match(locked, /Locked by management/);
  assert.doesNotMatch(locked, /data-cs-lock\b/, "a teacher gets no lock button");
  const manager = groups({ canLock: true, r: r({ locked: { portal: true } }) });
  assert.equal((manager.match(/data-cs-lock-keys="/g) || []).length, classSwitches.length + shareItems.length);
  assert.match(manager, /data-cs-lock-keys="portal"[^>]*aria-pressed="true"[^>]*aria-label="Locked for teachers\. Unlock"/);
  assert.match(manager, /data-cs-lock-keys="parents\.reportCards,students\.reportCards"/);
  assert.match(manager, /tabindex="-1" data-cs-lock/);
});

test("the CSS shows padlocks only in Manage locks mode, and the script turns that mode on and off", () => {
  const css = read("public/css/classSettings.css");
  assert.match(css, /\.cset-lock:not\(\.is-locked\) \{ display: none; \}/);
  assert.match(css, /\.is-lock-mode \.cset-lock:not\(\.is-locked\) \{ display: inline-grid; \}/);
  const js = read("public/js/classSettings.js");
  assert.match(js, /classList\.toggle\('is-lock-mode', on\)/);
  assert.match(js, /'Manage locks'/);
  assert.match(js, /Escape/);
});

test("a class that is locked and a switch the person can't change are disabled for them, not hidden", () => {
  const html = groups({ r: r({ locked: { lunch: true } }), disabled: { lunch: true, inspectNotes: true } });
  assert.match(html, /id="cs-7-lunch"[^>]*disabled/);
  assert.match(html, /id="cs-7-inspectNotes"[^>]*disabled/);
  assert.doesNotMatch(html, /id="cs-7-attendance"[^>]*disabled/);
});

test("rows that follow a class switch hide with it; All classes uses `any`", () => {
  const off = groups({ r: r({ on: Object.assign(r().on, { attendance: false }) }) });
  assert.match(off, /data-cs-needs="attendance" hidden/);
  const all = groups({ mode: "all", r: r({ any: { attendance: true } }) });
  assert.doesNotMatch(all, /data-cs-needs="attendance" hidden/);
  assert.match(all, /data-cs-all/);
});

test("the weekly summary line shows the saved schedule, Off with Turn on, and a link only for a manager", () => {
  const line = (summary) => render("views/partials/classSettingsWeekly.ejs", { summary, fromHub: false });
  const on = { when: "Fridays at 4:00 PM", zone: "Eastern", off: false, canChange: true, changeUrl: "/common/management?panel=class-settings" };
  assert.match(line(on), /Weekly summary email/);
  assert.match(line(on), /Fridays at 4:00 PM · Eastern/);
  assert.match(line(on), /data-no-spa[^>]*>Change</);
  assert.match(line({ ...on, off: true }), /Off/);
  assert.match(line({ ...on, off: true }), />Turn on</);
  const teacher = line({ ...on, canChange: false, changeUrl: null });
  assert.match(teacher, /Fridays at 4:00 PM/);
  assert.doesNotMatch(teacher, /<a /);
  assert.equal(line(null).trim(), "", "nothing where the school has no weekly briefing");
});

test("Management and the classroom both lead with the weekly summary and keep the data model", () => {
  const mgmt = read("views/common/classSettings.ejs");
  assert.ok(mgmt.indexOf("Weekly summary email") < mgmt.indexOf("<h2 class=\"cset-card__title\">Classes</h2>"), "the schedule comes before the class list");
  assert.match(mgmt, /data-cs-lockmode/);
  const room = read("views/partials/classSettingsPanel.ejs");
  assert.ok(room.indexOf("classSettingsWeekly") < room.indexOf("classSettingsGroups"));
  const controller = read("controllers/classSettingsController.js");
  assert.match(controller, /weeklySummary\(db, organizationId, \{ canChange: isManager\(req\) && Boolean\(granted\.all\) \}\)/);
  assert.match(read("utils/classSettings.js"), /key\.startsWith\("lock:"\)/, "locks stay in class_settings.settings.locks");
});
