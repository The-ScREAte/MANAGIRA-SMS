// The classroom's Agenda & schedule page, made clean on every device: the weekly schedule (public/js/classTimetable.js,
// public/css/classTimetable.css, the state in public/js/classDashboard.part1.js) and the week agenda's classroom layout
// (public/js/agendaWeek.js layout "week", public/css/classAgenda.css). These checks read the sources, like the other
// classroom tests; the screens themselves were checked in a real browser at 1440, 1024, 768, 390 and 320 px.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const part1 = read("public/js/classDashboard.part1.js");
const draw = read("public/js/classTimetable.js");
const css = read("public/css/classTimetable.css");
const view = read("views/common/classDashboard.ejs");

test("the classroom loads the schedule's own script and styles, before the code that uses them", () => {
  assert.match(view, /assetUrl\('\/css\/classTimetable\.css'\)/);
  const a = view.indexOf("/js/classTimetable.js");
  const b = view.indexOf("/js/classDashboard.part1.js");
  assert.ok(a > 0 && b > a, "classTimetable.js comes before classDashboard.part1.js");
  assert.match(view, /<% if \(!_classAgendaOn\) \{ %>\s*<div class="workspace-panel-head">/, "the old heading only belongs to the page without the Agenda");
});

test("everything a person types is drawn as text", () => {
  // the only innerHTML are the fixed line icons and the picker's fixed frame
  const uses = draw.match(/innerHTML\s*=/g) || [];
  assert.equal(uses.length, 2, "icon() and the picker's frame");
  assert.match(draw, /el\('span', 'tt-chip__name', name\)/);
  assert.match(draw, /el\('span', 'tt-opt__name', label\)/);
});

test("one markup, two layouts: a week grid, or one day at a time, and never a sideways scroll", () => {
  assert.match(draw, /classList\.toggle\('is-narrow'/);
  assert.match(draw, /new ResizeObserver\(fit\)/, "it follows the width the panel really has");
  assert.match(css, /\.tt\.is-narrow \.tt-cell \{ display: none;/);
  assert.match(css, /\.tt\.is-narrow \.tt-cell\.is-picked \{ display: flex; \}/);
  assert.match(css, /\.tt-days \{ display: none; \}/, "the day strip is only for a narrow panel");
  assert.ok(!/overflow-x:\s*(auto|scroll)/.test(css), "nothing in the schedule scrolls sideways");
  assert.ok(!/min-width:\s*calc\(/.test(css), "no fixed-width table");
  assert.match(css, /min-height: 44px/, "tap targets on a phone");
});

test("empty cells are quiet, today and the period on now are marked, the subject has its colour", () => {
  assert.match(draw, /'tt-none', 'No lesson'/);
  assert.ok(!/Select subject/.test(draw), "no row of 'Select subject' cells");
  assert.match(draw, /is-today/);
  assert.match(draw, /is-now/);
  assert.match(draw, /--tone/);
  assert.match(draw, /'Today'/);
  assert.match(css, /\.tt-cell\.is-now \.tt-chip::after \{ content: "Now"/);
});

test("editing: one clear Edit schedule, Save main and Cancel beside it, Delete far from Save, and nothing is lost by accident", () => {
  assert.match(draw, /button\('Edit schedule', 'is-primary'/);
  assert.match(draw, /right\.appendChild\(cancel\); right\.appendChild\(save\)/);
  // Delete lives in the tools under the grid, never in the bar with Save
  assert.match(draw, /'Delete this schedule'/);
  const bar = draw.slice(draw.indexOf("function bar(host)"), draw.indexOf("function grid(host"));
  assert.ok(!/Delete/.test(bar), "the bar with Save has no Delete");
  // asking first
  assert.match(part1, /async function removeScheduleColumn[\s\S]*?askScheduleConfirm\(message\)/, "a period asks before it goes");
  assert.match(part1, /async function removeScheduleDay[\s\S]*?askScheduleConfirm\('Take '/, "a day with lessons asks before it goes");
  assert.match(part1, /askScheduleConfirm\('Delete this class schedule\?/);
  assert.match(part1, /async function cancelClassScheduleEdit\(\) \{\s*if \(!await confirmDiscardSchedule\(\)\) return;/);
  assert.match(part1, /window\.addEventListener\('beforeunload'/);
  assert.match(part1, /window\.__ttIsDirty = scheduleIsDirty/);
  // coming back to the tab keeps unsaved changes
  assert.match(view, /classScheduleState\.isEditing && window\.ManagiraTimetable && window\.ManagiraTimetable\.isDirty\(\)/);
  // leaving for the Agenda asks too
  const agenda = read("public/js/classAgenda.js");
  assert.match(agenda, /window\.__ttConfirmLeave\(\)\.then/);
});

test("bad times are refused with words, two periods never share times, a double press saves once", () => {
  assert.match(part1, /must end after it starts/);
  assert.match(part1, /Another period already has those times/);
  assert.match(part1, /function saveCurrentClassSchedule\(\) \{\s*if \(!classScheduleState\.isEditing \|\| isScheduleBusy\(\)\) return;/);
  assert.match(part1, /function updateScheduleCell\(dayOfWeek, slotIndex, value, everyDay, focusKey\)/, "a lesson can go to every day at once");
  assert.match(part1, /Keep at least one period/);
  assert.match(part1, /Keep at least one day/);
});

test("a new schedule starts as a school week and the saved data format is unchanged", () => {
  assert.match(part1, /Number\(day\.value\) <= 5/);
  assert.match(part1, /entries: collectScheduleRows\(\)/);
  assert.match(part1, /customLabel: isCustom \? row\.subjectId\.slice\(7\) : null/);
  assert.match(draw, /BREAKS = \['Break', 'Lunch Break', 'Free Period', 'Assembly'\]/, "the breaks keep the names already saved");
  assert.match(draw, /maxlength|slice\(0, 40\)/);
});

test("the subject picker is the shared pop-up, under the app header, with the keyboard", () => {
  assert.match(draw, /dlg-overlay tt-dialog/);
  assert.match(draw, /dlg\.style\.top = header \? header\.offsetHeight/);
  assert.match(draw, /e\.key === 'Escape'/);
  assert.match(draw, /e\.key !== 'Tab'/, "focus stays inside");
  assert.match(css, /\.tt-dialog \{ z-index: 13000; \}/, "just under the header's 13001");
});

test("the old table's styles and handlers are gone", () => {
  const workspace = read("public/css/classWorkspace.css");
  assert.ok(!/\.schedule-table|\.schedule-cell-select|\.schedule-slot-|\.schedule-day-chip|\.schedule-readonly-cell|\.schedule-meta-row/.test(workspace));
  const actions = read("public/js/mgActions.js");
  ["cd.removeColumn", "cd.removeDay", "cd.restoreDay", "cd.scheduleAction"].forEach((id) => assert.ok(!actions.includes('"' + id + '"'), id));
  assert.ok(!/buildScheduleButtonMarkup|getSubjectOptionsMarkup|renderScheduleEditor/.test(part1));
});

test("the week agenda: one list of days with the date beside its rows, a day strip on a phone, one Add button", () => {
  const week = read("public/js/agendaWeek.js");
  const styles = read("public/css/classAgenda.css");
  assert.match(week, /options\.layout === 'week'/);
  assert.match(week, /'Add to agenda'/);
  assert.match(week, /classList\.toggle\('ag--narrow', root\.clientWidth < 640\)/);
  assert.match(week, /el\('div', 'ag-strip'\)/);
  assert.match(week, /'Nothing planned this week'/, "an empty week says so once");
  assert.match(styles, /\.ag--narrow \.ag-day \{ display: none;/);
  assert.match(styles, /\.ag--narrow \.ag-day\.is-picked \{ display: grid; \}/);
  assert.match(styles, /\.ag--week \.ag-day \{ display: grid; grid-template-columns: 148px/);
  // only the classroom asks for the week layout; the parent's and the student's pages and the printed sheet keep their own look
  assert.match(read("public/js/classAgenda.js"), /layout: 'week'/);
  [read("views/guardian/childAgenda.ejs"), read("views/student/agenda.ejs")].forEach((page) => assert.ok(!/layout:\s*'week'/.test(page)));
  // everything new is scoped to the week layout
  const added = styles.slice(styles.indexOf("The classroom's week (agendaWeek.js"));
  const selectors = added.match(/^[^\s@\/}][^{]*\{/gm) || [];
  selectors.forEach((s) => {
    if (s.startsWith("@")) return;
    assert.ok(/ag--week|ag--narrow|ag-weeknav|ag-strip|ag-empty|ag-btn/.test(s), `scoped: ${s.slice(0, 80)}`);
  });
});

test("the agenda's tick box and edit button have a phone-sized target and the strip has names for a screen reader", () => {
  const styles = read("public/css/classAgenda.css");
  assert.match(styles, /\.ag--week \.ag-check::after \{ content: ""; position: absolute; inset: -11px; \}/);
  assert.match(styles, /\.ag--narrow \.ag-row__edit \{ min-width: 44px; height: 44px; \}/);
  assert.match(read("public/js/agendaWeek.js"), /setAttribute\('aria-label', d\.toLocaleDateString\(undefined, \{ weekday: 'long'/);
});
