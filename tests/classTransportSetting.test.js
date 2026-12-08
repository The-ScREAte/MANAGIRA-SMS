// Class settings › Class menu: which items a class's own Class Tools menu has (Transportation with School bus and Carpool,
// Discussions, Lesson plans, Docs & sheets, Finance (PayGira), Parent messages), in the classroom's Class settings and in
// Management › Class settings (the same partial). Needs the local test database (:55432) for the parts that save and read
// (school 63, class 146, term 100); the rest only reads files and code. Class 146's rows are put back afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ejs = require("ejs");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const skipDb = local ? false : "needs the local test database (:55432)";
const ORG = 63;
const CLASS = 146;
const TERM = 100;
const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const classSettings = require("../utils/classSettings");
const controller = require("../controllers/classSettingsController");
const transportController = require("../controllers/classTransportController");

const KEYS = ["transportTab", "transportBus", "transportCarpool", "discussions", "lessonPlans", "docsSheets", "financeTab", "parentMessages"];

// ---------- defaults, and what is written ----------
test("the Class menu's defaults live in one constant: Transportation, Finance and Parent messages on; Discussions, Lesson plans and Docs & sheets off", () => {
  assert.deepEqual(Object.keys(classSettings.MENU_DEFAULTS).sort(), [...KEYS].sort());
  assert.deepEqual(classSettings.MENU_KEYS.slice().sort(), [...KEYS].sort());
  const d = classSettings.withDefaults(null);
  ["transportTab", "transportBus", "transportCarpool", "financeTab", "parentMessages"].forEach((k) => assert.equal(d[k], true, k));
  ["discussions", "lessonPlans", "docsSheets"].forEach((k) => assert.equal(d[k], false, k));
  KEYS.forEach((k) => assert.equal(classSettings.DEFAULTS[k], classSettings.MENU_DEFAULTS[k], k));
  KEYS.forEach((k) => assert.ok(classSettings.SWITCHES.some((s) => s.key === k && s.group === "class"), `${k} is a class switch`));
  // The Share with item "transport" (what families see) is a different thing.
  assert.ok(classSettings.SHARE_ITEMS.some((i) => i.key === "transport"));
  assert.ok(!KEYS.includes("transport"));
});

test("a default is never written to a class's row until someone chooses it", () => {
  const saved = classSettings.applyChanges(null, { lunch: false });
  KEYS.forEach((k) => assert.ok(!(k in saved), `${k} is not stored`));
  const chosen = classSettings.applyChanges(saved, { lessonPlans: true, transportBus: false });
  assert.equal(chosen.lessonPlans, true);
  assert.equal(chosen.transportBus, false);
  assert.ok(!("docsSheets" in chosen) && !("financeTab" in chosen) && !("parentMessages" in chosen) && !("transportTab" in chosen));
  assert.equal(classSettings.applyChanges(chosen, { lunch: true }).lessonPlans, true, "a choice stays as saved");
  // Choosing the default value is still a choice (so a later default change leaves that class alone).
  assert.equal(classSettings.applyChanges(null, { financeTab: true }).financeTab, true);
});

test("the last of School bus and Carpool can't be turned off while Transportation is on", () => {
  const busOff = { transportBus: false };
  assert.equal(classSettings.transportConflict(busOff, "transportCarpool", false), true);
  assert.equal(classSettings.transportConflict(null, "transportBus", false), false);
  assert.equal(classSettings.transportConflict(busOff, "transportCarpool", true), false);
  // With Transportation off, the two may both be off; turning Transportation on again with neither is refused.
  assert.equal(classSettings.transportConflict({ transportTab: false, transportBus: false }, "transportCarpool", false), false);
  assert.equal(classSettings.transportConflict({ transportTab: false, transportBus: false, transportCarpool: false }, "transportTab", true), true);
  // applyChanges itself never saves a class with Transportation on and neither tab.
  const next = classSettings.applyChanges(busOff, { transportCarpool: false });
  assert.ok(next.transportCarpool === true || next.transportBus === true);
});

test("transportShown: the class's switches AND what the school really has", () => {
  const s = (over) => classSettings.withDefaults(over);
  const both = { bus: true, carpool: true };
  assert.deepEqual(classSettings.transportShown(s(null), both), { item: true, bus: true, carpool: true });
  assert.deepEqual(classSettings.transportShown(s({ transportBus: false }), both), { item: true, bus: false, carpool: true });
  assert.deepEqual(classSettings.transportShown(s({ transportCarpool: false }), both), { item: true, bus: true, carpool: false });
  assert.deepEqual(classSettings.transportShown(s({ transportTab: false }), both), { item: false, bus: false, carpool: false });
  // A school with only the bus: that tab shows whenever Transportation is on for the class (the sub-switches are not offered then).
  assert.deepEqual(classSettings.transportShown(s({ transportBus: false }), { bus: true, carpool: false }), { item: true, bus: true, carpool: false });
  assert.deepEqual(classSettings.transportShown(s(null), { bus: false, carpool: false }), { item: false, bus: false, carpool: false });
});

test("locks: every Class menu switch can be locked, and the lock is kept", () => {
  const locked = classSettings.applyChanges(null, Object.fromEntries(KEYS.map((k) => [`lock:${k}`, true])));
  assert.deepEqual(Object.keys(locked.locks).sort(), [...KEYS].sort());
  KEYS.forEach((k) => assert.equal(classSettings.isLocked(locked, k), true, k));
  assert.equal(classSettings.isLocked(classSettings.applyChanges(locked, { "lock:docsSheets": false }), "docsSheets"), false);
});

test("a school with no class settings keeps every item in every class's menu", () => {
  const features = require("../utils/shards/features");
  const real = features.isOn;
  features.isOn = (key, opts) => (key === "class_settings" ? false : real(key, opts));
  try {
    assert.equal(classSettings.withDefaults(null).discussions, false, "the plain defaults");
    // With raw the class's own settings come back without touching a database.
    return classSettings.settingsFor({ query: () => { throw new Error("no database"); } }, 999999, 1, { raw: true }).then((settings) => {
      KEYS.forEach((k) => assert.equal(settings[k], true, k));
    });
  } finally { features.isOn = real; }
});

// ---------- the page: one Class menu group, drawn once for the classroom and Management ----------
const render = (file, locals) => ejs.render(read(file), locals, { filename: path.join(root, file) });
const SWITCHES = classSettings.SWITCHES.filter((s) => s.group === "class").map((s) => ({ key: s.key, label: s.label, help: s.help }));
const AUDIENCES = classSettings.AUDIENCES;
const SHARE = [{ key: "attendance", label: "Attendance", help: "", needs: "attendance" }, { key: "lessonNotes", label: "Lesson plans", help: "", needs: "lessonPlans" }];
const keysOf = SWITCHES.map((s) => s.key).concat(SHARE.flatMap((i) => AUDIENCES.map((a) => `${a.key}.${i.key}`)));
const room = (over = {}, on = {}) => ({ id: CLASS, name: "6th Grade", on: Object.fromEntries(keysOf.map((k) => [k, classSettings.MENU_DEFAULTS[k] !== false])), locked: {}, notices: { absent: { on: true, count: 3 }, late: { on: true, count: 3 } }, ...over, ...(on.on ? { on: { ...Object.fromEntries(keysOf.map((k) => [k, classSettings.MENU_DEFAULTS[k] !== false])), ...on.on } } : {}) });
const groups = (over = {}) => render("views/partials/classSettingsGroups.ejs", { r: room(), mode: "classroom", canLock: true, classSwitches: SWITCHES, shareItems: SHARE, audiences: AUDIENCES, noticesOn: false, disabled: null, classId: CLASS, ...over });

test("the Class menu is one group with one row each; School bus, Carpool and Inspect lesson plans sit under theirs", () => {
  const html = groups();
  assert.match(html, /cset-group__title">Class menu</);
  assert.equal((html.match(/cset-group__title/g) || []).length, 3, "Attendance and lunch, Student portal, Class menu: no group of its own for Discussions or Lesson plans");
  KEYS.concat("inspectNotes").forEach((k) => assert.match(html, new RegExp(`data-cs-key="${k}"`), k));
  // Under: shown while the one above is on.
  assert.match(html, /cset-row--sub" data-cs-row data-cs-needs="transportTab"/);
  assert.match(html, /data-cs-needs="lessonPlans"[^>]*title="Every lesson plan/);
  // Off by default: Discussions, Lesson plans and Docs & sheets read unticked; Transportation, Finance and Parent messages ticked.
  const box = (k) => html.match(new RegExp(`<input[^>]*data-cs-key="${k}"[^>]*>`))[0];
  ["discussions", "lessonPlans", "docsSheets"].forEach((k) => assert.doesNotMatch(box(k), /\schecked/, k));
  ["transportTab", "financeTab", "parentMessages"].forEach((k) => assert.match(box(k), /\schecked/, k));
  // The sub rows hide while their parent is off.
  const off = groups({ r: room({}, { on: { transportTab: false } }) });
  assert.match(off, /cset-row--sub" data-cs-row data-cs-needs="transportTab" hidden/);
  // Every one is lockable, and Share with › Lesson plans follows the class's Lesson plans switch.
  KEYS.forEach((k) => assert.match(html, new RegExp(`data-cs-lock-keys="${k}"`), `${k} lock`));
  assert.match(html, /data-cs-needs="lessonPlans"[^>]*title=""[^>]*hidden|data-cs-needs="lessonPlans" hidden/);
});

test("Management draws the same rows for All classes (mixed switches) and each class", () => {
  const all = render("views/partials/classSettingsGroups.ejs", { r: { id: null, name: "All classes", any: Object.fromEntries(keysOf.map((k) => [k, true])), on: room().on, locked: {}, notices: room().notices }, mode: "all", canLock: true, classSwitches: SWITCHES, shareItems: SHARE, audiences: AUDIENCES, noticesOn: false, disabled: null, classId: null });
  KEYS.forEach((k) => assert.match(all, new RegExp(`data-cs-key="${k}" data-cs-all`), `${k} all`));
  const one = groups({ mode: "class" });
  KEYS.forEach((k) => assert.match(one, new RegExp(`data-cs-key="${k}" data-cs-class="${CLASS}"`), `${k} class`));
  const js = read("public/js/classSettings.js");
  assert.match(js, /\['attendance', 'lunch', 'discussions', 'lessonPlans', 'transportTab'\]/, "the rows that follow another switch follow these");
  assert.match(js, /Reload the class to see it in the menu/);
});

test("the classroom menu, its panels and its addresses follow the class's own switches", () => {
  const view = read("views/common/classDashboard.ejs");
  assert.match(view, /_transportItem = transportActive && /);
  assert.match(view, /_cm\.docsSheets === true/);
  assert.match(view, /_cm\.financeTab !== false/);
  assert.match(view, /_lessonPlansShown = Boolean\(locals\.featureOn && featureOn\('lesson_notes'\) && _cm\.lessonPlans === true\)/);
  assert.match(view, /_messagesShown = _cm\.parentMessages !== false/);
  assert.match(view, /if \(tabKey === 'transportation' && document\.getElementById\('panel-transportation'\)\)/);
  assert.match(view, /if \(tabKey === 'reports' && document\.getElementById\('panel-reports'\)\)/);
  assert.match(view, /tabKey === 'paygira' && workspaceContext\.canOpenPaygira/);
  assert.match(view, /CLASS_MENU_ITEMS/);
  const ctl = read("controllers/commonController.js");
  assert.match(ctl, /routePanel === 'transportation' && classTransportTabs\.item/);
  assert.match(ctl, /routePanel === 'docs' && classMenu\.docsSheets === true/);
  assert.match(ctl, /routePanel === 'reports' && classMenu\.parentMessages !== false/);
  assert.match(ctl, /routePanel === 'paygira' && canOpenPaygiraWorkspace && classMenu\.financeTab !== false/);
  assert.match(ctl, /classMenu\.lessonPlans === true\) \{/);
  assert.match(ctl, /Parent messages are off for this class/);
});

test("the page finder lists a class's Lesson plans page only where its menu has it", () => {
  const { pagesFor } = require("../utils/pageFinder");
  const on = (key) => key === "lesson_notes";
  const access = require("../utils/workspaceAccess").workspaceAccess({ permissions: [], role: "Teacher", featureOn: on });
  const pages = pagesFor(access, on, { classes: [{ id: 1, name: "A", lessonPlans: true }, { id: 2, name: "B", lessonPlans: false }] });
  assert.ok(pages.some((p) => p.url === "/common/classDashboard/1/lesson-plans"));
  assert.ok(!pages.some((p) => p.url === "/common/classDashboard/2/lesson-plans"));
  assert.ok(pages.some((p) => p.url === "/common/classDashboard/2"), "the class itself is still listed");
});

// ---------- the database: the routes, the locks, All classes ----------
let pool;
let snapshot = null;
const manager = () => ({ ip: "127.0.0.1", session: { organizationId: ORG, userId: 240, user: { user_id: 240, account_type: "Manager" }, userRole: "Manager", accountType: "Manager", firstName: "Test", lastName: "Manager" } });
const reply = () => ({ code: 200, body: null, headers: {}, locals: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set(k, v) { this.headers[k] = v; return this; } });
const stored = async (id = CLASS) => (await pool.query("SELECT settings FROM class_settings WHERE organization_id = $1 AND class_id = $2", [ORG, id])).rows[0];
const saveVia = async (body, req = manager()) => { req.body = body; const res = reply(); await controller.save(req, res, pool); classSettings.forget(ORG); return res; };
const peopleVia = async (tab) => { const req = manager(); req.params = { classId: String(CLASS) }; req.query = { termId: String(TERM), tab }; const res = reply(); await transportController.people(req, res, pool); return res; };

test("set up: keep class settings as they are", { skip: skipDb }, async () => {
  pool = new Pool({ connectionString: url, max: 4 });
  snapshot = (await pool.query("SELECT class_id, settings FROM class_settings WHERE organization_id = $1", [ORG])).rows;
  assert.ok((await pool.query("SELECT 1 FROM classes WHERE class_id = $1 AND organization_id = $2", [CLASS, ORG])).rowCount, "the test school's class 146");
});

test("a class that never touched the setting has everything as today: Transportation on with both tabs, nothing stored", { skip: skipDb }, async () => {
  await pool.query("UPDATE class_settings SET settings = settings - 'transportTab' - 'transportBus' - 'transportCarpool' WHERE organization_id = $1", [ORG]);
  classSettings.forget(ORG);
  const menu = await classSettings.menuFor(pool, ORG, CLASS);
  assert.equal(menu.transportTab, true);
  assert.equal(menu.discussions, false);
  assert.equal(menu.lessonPlans, false);
  assert.equal(menu.docsSheets, false);
  assert.equal(menu.financeTab, true);
  assert.equal(menu.parentMessages, true);
  const carpoolOn = await require("../utils/carpools").stateFor(pool, ORG).then((s) => s.on);
  const bus = await peopleVia("bus");
  assert.equal(bus.code, 200);
  assert.equal(bus.body.success, true);
  assert.equal(bus.body.enabled, true);
  if (carpoolOn) assert.equal((await peopleVia("carpool")).body.enabled, true);
  assert.ok(!("transportTab" in ((await stored()) || { settings: {} }).settings));
});

test("Discussions is off for a class that never chose, and on only after the class chooses it", { skip: skipDb }, async () => {
  await pool.query("UPDATE class_settings SET settings = settings - 'discussions' WHERE organization_id = $1", [ORG]);
  classSettings.forget(ORG);
  const features = require("../utils/shards/features");
  const real = features.isOn;
  features.isOn = (key, opts) => (key === "class_discussions" ? true : real(key, opts));
  try {
    assert.equal(await classSettings.discussionsOn(pool, ORG, CLASS, "staff"), false);
    assert.equal((await classSettings.discussionsOnFor(pool, ORG, [CLASS], "staff")).get(CLASS), false);
    assert.equal((await saveVia({ classId: CLASS, key: "discussions", on: true })).body.success, true);
    assert.equal(await classSettings.discussionsOn(pool, ORG, CLASS, "staff"), true);
  } finally { features.isOn = real; }
});

test("Transportation off: the class page answers with a sentence and nothing is changed", { skip: skipDb }, async () => {
  const before = (await pool.query("SELECT COUNT(*)::int AS n FROM transport_student_assignments WHERE organization_id = $1", [ORG])).rows[0].n;
  const res = await saveVia({ classId: CLASS, key: "transportTab", on: false });
  assert.equal(res.body.success, true);
  assert.deepEqual((await stored()).settings.transportTab, false);
  const bus = await peopleVia("bus");
  assert.equal(bus.code, 403);
  assert.match(bus.body.message, /Transportation is off for this class/);
  assert.equal((await peopleVia("carpool")).code, 403);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM transport_student_assignments WHERE organization_id = $1", [ORG])).rows[0].n, before, "no assignment is touched");
  // The menu helper the classroom page reads.
  const shown = classSettings.transportShown(await classSettings.settingsFor(pool, ORG, CLASS, { raw: true }), { bus: true, carpool: true });
  assert.equal(shown.item, false);
  assert.equal((await saveVia({ classId: CLASS, key: "transportTab", on: true })).body.success, true);
  assert.equal((await peopleVia("bus")).code, 200);
});

test("School bus only, Carpool only, and the last one can't be turned off", { skip: skipDb }, async () => {
  const carpoolOn = await require("../utils/carpools").stateFor(pool, ORG).then((s) => s.on);
  if (!carpoolOn) return; // the sub-switches are offered only where the school has carpools
  assert.equal((await saveVia({ classId: CLASS, key: "transportBus", on: false })).body.success, true);
  assert.equal((await peopleVia("bus")).code, 403);
  assert.match((await peopleVia("bus")).body.message, /School bus tab is off/);
  assert.equal((await peopleVia("carpool")).body.enabled, true);
  const refused = await saveVia({ classId: CLASS, key: "transportCarpool", on: false });
  assert.equal(refused.code, 409);
  assert.match(refused.body.message, /Keep School bus or Carpool on/);
  assert.equal((await stored()).settings.transportCarpool, undefined, "nothing was written");
  assert.equal((await saveVia({ classId: CLASS, key: "transportBus", on: true })).body.success, true);
  assert.equal((await saveVia({ classId: CLASS, key: "transportCarpool", on: false })).body.success, true);
  assert.equal((await peopleVia("carpool")).code, 403);
  assert.equal((await peopleVia("bus")).code, 200);
  assert.equal((await saveVia({ classId: CLASS, key: "transportBus", on: false })).code, 409);
  await saveVia({ classId: CLASS, key: "transportCarpool", on: true });
});

test("locks: a class's teacher can't change a locked Class menu switch; a manager can lock and still change it", { skip: skipDb }, async () => {
  const lock = await saveVia({ classId: CLASS, key: "docsSheets", keys: ["docsSheets"], lock: true });
  assert.equal(lock.body.success, true);
  const teacherRequest = () => ({ ...manager(), session: { ...manager().session, userId: 4242, userRole: "Teacher", accountType: "Teacher", user: { user_id: 4242, account_type: "Teacher" } } });
  const realAccess = classSettings.access;
  classSettings.access = async () => ({ on: true, all: false, classIds: new Set([CLASS]) });
  try {
    const refused = await saveVia({ classId: CLASS, key: "docsSheets", on: true }, teacherRequest());
    assert.equal(refused.code, 403);
    assert.match(refused.body.message, /locked this setting/);
    assert.equal((await saveVia({ classId: CLASS, key: "lessonPlans", on: true }, teacherRequest())).body.success, true, "an unlocked one is theirs");
    assert.equal((await saveVia({ classId: CLASS, key: "docsSheets", keys: ["docsSheets"], lock: false }, teacherRequest())).code, 403, "only a manager locks");
  } finally { classSettings.access = realAccess; }
  assert.equal((await saveVia({ classId: CLASS, key: "docsSheets", on: true })).body.success, true, "a manager still changes it");
  assert.equal((await saveVia({ classId: CLASS, key: "docsSheets", keys: ["docsSheets"], lock: false })).body.success, true);
});

test("All classes sets every class; a class's own row follows", { skip: skipDb }, async () => {
  const ids = (await pool.query("SELECT class_id FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL", [ORG])).rows.map((r) => Number(r.class_id));
  assert.ok(ids.length > 1);
  const res = await saveVia({ all: true, key: "parentMessages", on: false });
  assert.equal(res.body.success, true);
  assert.equal(res.body.classIds.length, ids.length);
  for (const id of ids) assert.equal((await classSettings.menuFor(pool, ORG, id)).parentMessages, false, `class ${id}`);
  const back = await saveVia({ all: true, key: "parentMessages", on: true });
  assert.equal(back.body.success, true);
  const clash = await saveVia({ all: true, key: "transportBus", on: false });
  assert.equal(clash.body.success, true, "every class still has Carpool, so it is allowed");
  await saveVia({ all: true, key: "transportBus", on: true });
});

test("Share with › Lesson plans reads off for a class whose menu has no Lesson plans, whoever reads it", { skip: skipDb }, async () => {
  await saveVia({ classId: CLASS, key: "parents.lessonNotes", on: true });
  await saveVia({ classId: CLASS, key: "students.lessonNotes", on: true });
  await saveVia({ classId: CLASS, key: "lessonPlans", on: false });
  const off = await classSettings.settingsFor(pool, ORG, CLASS);
  assert.equal(off.parents.lessonNotes, false);
  assert.equal(off.students.lessonNotes, false);
  assert.equal((await classSettings.parentsSeeFor(pool, ORG, [])).size, 0);
  const own = await classSettings.settingsFor(pool, ORG, CLASS, { raw: true });
  assert.equal(own.parents.lessonNotes, true, "what the class chose is still saved");
  await saveVia({ classId: CLASS, key: "lessonPlans", on: true });
  const on = await classSettings.settingsFor(pool, ORG, CLASS);
  assert.equal(on.parents.lessonNotes, true);
  const lessonNotes = require("../utils/lessonNotes");
  await saveVia({ classId: CLASS, key: "lessonPlans", on: false });
  await assert.rejects(lessonNotes.scopeFor(pool, manager(), CLASS), (error) => error.status === 403 && /Lesson plans are off/.test(error.message));
  await assert.rejects(lessonNotes.privilegedScope(pool, manager(), CLASS), (error) => error.status === 403 && error.off === true);
});

test("Management's rows for a class carry the Class menu", { skip: skipDb }, async () => {
  const req = manager();
  req.query = { class: String(CLASS) };
  req.app = { render: (name, locals, cb) => ejs.renderFile(path.join(root, "views", `${name}.ejs`), locals, cb) };
  const res = reply();
  res.locals.assetUrl = (p) => p;
  await controller.managementRows(req, res, pool);
  assert.equal(res.body.success, true);
  ["transportTab", "discussions", "lessonPlans", "docsSheets", "financeTab", "parentMessages"].forEach((k) => assert.match(res.body.html, new RegExp(`data-cs-key="${k}" data-cs-class="${CLASS}"`), k));
});

test("tear down: put class settings back", { skip: skipDb }, async () => {
  if (snapshot) {
    await pool.query("DELETE FROM class_settings WHERE organization_id = $1 AND NOT (class_id = ANY($2::int[]))", [ORG, snapshot.map((r) => Number(r.class_id))]);
    for (const row of snapshot) {
      await pool.query("UPDATE class_settings SET settings = $3::jsonb WHERE organization_id = $1 AND class_id = $2", [ORG, row.class_id, JSON.stringify(row.settings)]);
    }
  }
  classSettings.forget(ORG);
  if (pool) await pool.end();
});

test("the file header and AGENTS.md describe the keys", () => {
  const head = read("utils/classSettings.js").split("const { BoundedMap }")[0];
  ["transportTab", "transportBus", "transportCarpool", "lessonPlans", "docsSheets", "financeTab", "parentMessages"].forEach((k) => assert.match(head, new RegExp(k), k));
  const agents = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  assert.match(agents, /Class menu/);
});
