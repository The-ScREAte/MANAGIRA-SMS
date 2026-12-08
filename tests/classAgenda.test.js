// The class agenda (feature class_agenda): what a class's week holds and leaves out, who may read and write it,
// what Class settings > Share with > Agenda decides for parents and students, a student's own tick, copies to
// other classes, and the wiring of the classroom, the portals and the migration.
// The database tests run on the local test database inside a transaction that is always rolled back; they need
// database/migrations/2027-02-16_class_agenda.sql to have run there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ---- wiring (no database) -------------------------------------------------------------------

test("the feature starts on the sandbox only, Mira's map places it, and nothing of the old calendar is left", () => {
  assert.match(read("utils/shards/features.js"), /class_agenda: \{ label: "[^"]+", access: "everyone" \}/);
  assert.ok(read("mira/coverage.json").includes('"class_agenda"'));
  assert.ok(!read("mira/coverage.json").includes("class_calendar"));
  ["utils/classCalendar.js", "public/js/classCalendar.js", "public/css/classCalendar.css", "controllers/classCalendarController.js"].forEach((file) => {
    assert.ok(!fs.existsSync(path.join(__dirname, "..", file)), `${file} is gone`);
  });
});

test("the classroom item is Agenda & schedule only with the feature on, and the panel has no calendar grid", () => {
  const view = read("views/common/classDashboard.ejs");
  assert.match(view, /_classAgendaOn = Boolean\(locals\.featureOn && featureOn\('class_agenda'\)\)/);
  assert.match(view, /_classAgendaOn \? 'Agenda & schedule' : 'Class Schedule'/);
  assert.match(view, /data-cc-view="agenda"[^>]*>Agenda<\/button>/);
  assert.match(view, /data-nav-key="schedule"/, "the tab key and address stay the schedule's");
  assert.match(view, /routePath: workspaceContext\.basePath \+ '\/schedule'/);
  assert.ok(!/fullcalendar|id="calendar"/i.test(view.slice(view.indexOf('id="panel-schedule"'), view.indexOf('id="panel-schedule"') + 4000)), "no FullCalendar in this panel");
  // every piece of the feature is inside a feature check
  const pane = view.slice(view.indexOf('data-cc-pane="agenda"') - 120, view.indexOf("classAgenda.js") + 60);
  assert.match(pane, /<% if \(_classAgendaOn\) \{ %>/);
});

test("old and new addresses open the same tab", () => {
  const controller = read("controllers/commonController.js");
  assert.match(controller, /routePanel === 'schedule' \|\| routePanel === 'calendar' \|\| routePanel === 'agenda'/);
  assert.match(controller, /\['agenda', 'calendar'\]\.includes\(String\(req\.query\.view/);
  const view = read("views/common/classDashboard.ejs");
  assert.match(view, /segments\[0\] === 'calendar' \|\| segments\[0\] === 'agenda'/);
  assert.match(view, /safeRoute\.itemId === 'agenda' \|\| safeRoute\.itemId === 'calendar'/);
});

test("routes: staff ones share the classroom's class guards, the portals use their own doors", () => {
  const routes = read("routes/commonRoute.js");
  const block = routes.slice(routes.indexOf("class-agenda/feed") - 400, routes.indexOf("class-agenda/:id(\\\\d+)/done") + 300);
  assert.match(block, /isAuthenticated/);
  assert.match(block, /blockGuardians/);
  assert.match(block, /requireClassScope/);
  assert.match(block, /requireClassDashboardAccess/);
  ["feed", "save", "delete", "done"].forEach((name) => assert.ok(block.includes(name), name));
  assert.match(read("routes/guardianRoute.js"), /router\.get\("\/child\/agenda", isGuardianAuthenticated/);
  assert.match(read("routes/guardianRoute.js"), /router\.get\("\/child\/agenda\/feed", isGuardianAuthenticated/);
  assert.match(read("routes/studentRoute.js"), /router\.get\("\/agenda", isStudentAuthenticated/);
  assert.match(read("routes/studentRoute.js"), /router\.post\("\/agenda\/tick", isStudentAuthenticated/);
  assert.match(read("routes/guardianRoute.js"), /router\.post\("\/child\/agenda\/tick", isGuardianAuthenticated/);
  // a parent's tick and every parent page check the child is theirs first
  const controller = read("controllers/classAgendaController.js");
  assert.match(controller, /parentTick[\s\S]*?parentChild\(req\)[\s\S]*?tickForChild/);
  assert.match(controller, /guardianHasStudentAccess/);
});

test("Share with has an Agenda row, offered only with the feature and on by default", () => {
  const settings = require("../utils/classSettings");
  const item = settings.SHARE_ITEMS.find((i) => i.key === "agenda");
  assert.ok(item, "an Agenda item");
  assert.equal(settings.DEFAULTS.parents.agenda, true);
  assert.equal(settings.DEFAULTS.students.agenda, true);
  assert.equal(settings.withDefaults({ parents: { agenda: false } }).parents.agenda, false);
  assert.equal(settings.withDefaults({ parents: { agenda: false } }).students.agenda, true);
  // lockable like the others
  assert.ok(settings.SWITCHES.some((s) => s.key === "parents.agenda") && settings.SWITCHES.some((s) => s.key === "students.agenda"));
  assert.equal(settings.applyChanges(null, { "lock:parents.agenda": true }).locks["parents.agenda"], true);
  assert.match(read("controllers/classSettingsController.js"), /key !== "agenda" \|\| agendaFeatureOn\(organizationId\)/);
});

test("the migration is safe to repeat and both tables carry the school, so a move finds them", () => {
  const sql = read("database/migrations/2027-02-16_class_agenda.sql");
  assert.ok(/CREATE TABLE IF NOT EXISTS class_agenda_items/.test(sql) && /CREATE TABLE IF NOT EXISTS class_agenda_done/.test(sql));
  assert.ok(!/DROP |DELETE FROM|UPDATE /i.test(sql.replace(/--[^\n]*/g, "")), "no data change in a migration");
  (sql.match(/CREATE (UNIQUE )?INDEX/g) || []).forEach(() => {});
  assert.ok(/CREATE UNIQUE INDEX IF NOT EXISTS/.test(sql) && /CREATE INDEX IF NOT EXISTS/.test(sql));
  assert.equal((sql.match(/organization_id\s+INTEGER NOT NULL/g) || []).length, 2);
});

test("the agenda draws people's words as text and the CSV is formula-safe", () => {
  const script = read("public/js/agendaWeek.js");
  // innerHTML only ever receives the small built-in icons
  (script.match(/innerHTML\s*=\s*[^;]+;/g) || []).forEach((line) => assert.ok(/icon\(/.test(line), `innerHTML with data: ${line}`));
  assert.match(script, /function safeCell/);
  assert.match(script, /\^\[=\+\\-@/);
  const staff = read("public/js/classAgenda.js");
  // the Add pop-up writes subject and class names with esc()
  assert.ok(/esc\(s\.name\)/.test(staff) && /esc\(c\.name\)/.test(staff));
  assert.ok(/function read\(key\) \{ try/.test(staff) && /function write\(key, value\) \{ try/.test(staff), "every storage call is guarded");
});

test("each day lists the planning, then a compact Schedule that the filter can hide", () => {
  const script = read("public/js/agendaWeek.js");
  assert.match(script, /key: 'lesson', label: 'Schedule'/, "the filter's Schedule tick");
  assert.match(script, /var hidden = new Set\(\);/, "Schedule is on by default");
  assert.match(script, /ag-sched__head', 'Schedule'/);
  assert.match(script, /var SHOW = 4;/, "the first four periods, the rest behind a toggle");
  assert.match(script, /it\.layer === 'dayoff'/, "a day off shows no schedule");
  assert.match(script, /mg:ag:hidden2:/);
  assert.match(read("public/css/classAgenda.css"), /\.ag-sched__row \{[^}]*padding: 6px 0;[^}]*font-size: 12\.5px/);
});

test("the portals' pages are drawn from the shared head and the shared renderer", () => {
  assert.match(read("views/guardian/childAgenda.ejs"), /partials\/portalHead/);
  assert.match(read("views/student/agenda.ejs"), /partials\/portalHead/);
  assert.match(read("views/guardian/childHub.ejs"), /showAgenda/);
  assert.match(read("views/student/dashboard.ejs"), /featureOn\('class_agenda'\) && _sees\.agenda !== false/);
});

test("before the tables exist, ready() says so, asks again later and breaks nothing", async () => {
  const modulePath = require.resolve("../utils/classAgenda");
  const saved = require.cache[modulePath];
  delete require.cache[modulePath];
  const fresh = require("../utils/classAgenda");
  const missing = { query: async () => { const e = new Error("no table"); e.code = "42P01"; throw e; } };
  assert.equal(await fresh.ready(missing), false);
  const scope = { organizationId: 1, classId: 1, className: "X", userId: 1, role: "teacher", manager: true, member: true, whole: true, ownClasses: null };
  await assert.rejects(() => fresh.save(missing, scope, { session: {} }, { title: "t", date: "2027-03-01" }), (e) => e.status === 503);
  if (saved) require.cache[modulePath] = saved; else delete require.cache[modulePath];
});

// ---- the data (local database, rolled back) ------------------------------------------------

const ORG = 63;      // the local test school
const CLASS = 146;   // Grade 3 (teacher.local is its main teacher; students 1, 2, 3, 4, 6, 7)
const CLASS_B = 147; // Grade 4
const FROM = "2027-03-01";
const TO = "2027-04-01";

async function tablesThere() {
  if (!local) return false;
  const pool = new Pool({ connectionString: url, max: 1 });
  try { await pool.query("SELECT 1 FROM class_agenda_items LIMIT 0"); await pool.query("SELECT 1 FROM class_agenda_done LIMIT 0"); return true; } catch (_e) { return false; } finally { await pool.end(); }
}
let skip = local ? false : "needs the local test database (:55432)";
const haveTables = tablesThere().then((ok) => { if (local && !ok) skip = "needs 2027-02-16_class_agenda.sql on the local test database"; });

async function inRolledBack(work) {
  await haveTables;
  const pool = new Pool({ connectionString: url, max: 2 });
  const client = await pool.connect();
  const features = require("../utils/shards/features");
  const original = features.isOn;
  features.isOn = (key, options) => (key === "class_agenda" ? true : original(key, options));
  try {
    await client.query("BEGIN");
    require("../utils/classSettings").forget(ORG);
    require("../utils/classAgenda").forget(ORG);
    await work(client);
  } finally {
    features.isOn = original;
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
    require("../utils/classSettings").forget(ORG);
  }
}

const sessionOf = (id, role, org = ORG) => ({ session: { userId: id, user: { user_id: id, account_type: role }, userRole: role, accountType: role, organizationId: org, firstName: role, lastName: String(id) } });
const titles = (items, layer) => items.filter((i) => !layer || i.layer === layer).map((i) => i.title).sort();

async function fixtures(db) {
  const q = (text, params) => db.query(text, params);
  await q(`INSERT INTO school_events (organization_id,name,event_date,end_date,all_day,visibility,color) VALUES
    ($1,'T Open day','2027-03-10','2027-03-10',true,'both','teal'),
    ($1,'T Staff only','2027-03-11','2027-03-11',true,'org','blue')`, [ORG]);
  await q(`INSERT INTO class_activities (organization_id,class_id,title,activity_date,created_by_name) VALUES
    ($1,NULL,'T Whole school sports','2027-03-15','M'), ($1,$2,'T Class trip','2027-03-16','T'), ($1,$3,'T Other class trip','2027-03-17','T')`, [ORG, CLASS, CLASS_B]);
  const sets = await q(`INSERT INTO assessments (title,class_id,subject_id,organization_id,term_id,max_score,edit_window_start,edit_window_end,is_active) VALUES
    ('T Maths quiz',$2,1,$1,101,20,'2027-03-18 08:00+00','2027-03-19 15:00+00',true),
    ('T English essay',$2,2,$1,101,20,'2027-03-18 08:00+00','2027-03-20 15:00+00',true),
    ('T Other class test',$3,NULL,$1,101,20,'2027-03-18 08:00+00','2027-03-19 15:00+00',true)
    RETURNING assessment_id, title`, [ORG, CLASS, CLASS_B]);
  // only the Maths quiz is an online test a family may see
  const quiz = sets.rows.find((r) => r.title === "T Maths quiz").assessment_id;
  await q(`INSERT INTO assessment_question_sets (organization_id, term_id, class_id, subject_id, assessment_id, set_title, review_status, is_active)
           VALUES ($1, 101, $2, 1, $3, 'T set', 'approved', TRUE)`, [ORG, CLASS, quiz]);
  const sched = await q("INSERT INTO class_schedules (organization_id,class_id,school_year_id,term_id) VALUES ($1,$2,1,101) RETURNING schedule_id", [ORG, CLASS]);
  await q(`INSERT INTO class_schedule_entries (schedule_id,day_of_week,start_time,end_time,subject_id,row_order) VALUES ($1,1,'09:00','10:00',1,0), ($1,1,'10:30','11:30',2,1)`, [sched.rows[0].schedule_id]);
  const cal = await q("INSERT INTO organization_attendance_calendars (organization_id,school_year_id,term_id,country_code,include_public_holidays) VALUES ($1,1,101,'ZZ',false) RETURNING calendar_id", [ORG]);
  for (const day of ["2027-03-24", "2027-03-25"]) {
    await q("INSERT INTO organization_attendance_calendar_days (calendar_id,organization_id,calendar_date,label,source,counts_for_attendance) VALUES ($1,$2,$3,'T Mid-term break','manual',false)", [cal.rows[0].calendar_id, ORG, day]);
  }
  await q("UPDATE students SET date_of_birth='2016-03-09' WHERE student_id=1 AND organization_id=$1", [ORG]);
  await q("UPDATE students SET date_of_birth='2017-03-14' WHERE student_id=5 AND organization_id=$1", [ORG]);
  const task = await q("INSERT INTO org_tasks (organization_id,title,due_date,created_by,created_by_name) VALUES ($1,'T My task','2027-03-09',1004,'T') RETURNING task_id", [ORG]);
  await q("INSERT INTO org_task_assignees (task_id,user_id) VALUES ($1,1004)", [task.rows[0].task_id]);
  const theirs = await q("INSERT INTO org_tasks (organization_id,title,due_date,created_by,created_by_name) VALUES ($1,'T Manager task','2027-03-09',240,'M') RETURNING task_id", [ORG]);
  await q("INSERT INTO org_task_assignees (task_id,user_id) VALUES ($1,240)", [theirs.rows[0].task_id]);
  // agenda items: a whole-class to-do and note (teacher), a Maths one, an English one, and one for the other class
  const mk = async (classId, title, date, kind, subjects, by) => (await q(
    "INSERT INTO class_agenda_items (organization_id,class_id,term_id,item_date,title,note,kind,subject_ids,created_by,created_by_name) VALUES ($1,$2,101,$3,$4,'n',$5,$6::int[],$7,'T') RETURNING id",
    [ORG, classId, date, title, kind, subjects, by]
  )).rows[0].id;
  const ids = {
    homework: await mk(CLASS, "T Read chapter 3", "2027-03-02", "todo", [], 1004),
    note: await mk(CLASS, "T Bring a coat", "2027-03-02", "note", [], 1004),
    maths: await mk(CLASS, "T Maths worksheet", "2027-03-03", "todo", [1], 1004),
    english: await mk(CLASS, "T English poem", "2027-03-03", "todo", [2], 1004),
    other: await mk(CLASS_B, "T Grade 4 only", "2027-03-02", "todo", [], 1004),
  };
  // another school with the same dates: none of it may appear
  const other = (await q("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Other school', 'x', 'x', $1, 'x') RETURNING organization_id", [`other-school-${Date.now()}@example.test`])).rows[0].organization_id;
  const otherClass = (await q("INSERT INTO classes (class_name, organization_id) VALUES ('T Other class', $1) RETURNING class_id", [other])).rows[0].class_id;
  await q(`INSERT INTO school_events (organization_id,name,event_date,end_date,all_day,visibility,color) VALUES ($1,'T Other school event','2027-03-10','2027-03-10',true,'both','teal')`, [other]);
  await q("INSERT INTO class_agenda_items (organization_id,class_id,item_date,title,kind) VALUES ($1,$2,'2027-03-02','T Other school item','todo')", [other, otherClass]);
  return { ids, other, otherClass };
}

test("a manager's class feed: what is in it and what is left out", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    assert.equal(scope.whole, true);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO });
    assert.deepEqual(titles(items, "agenda"), ["T Bring a coat", "T English poem", "T Maths worksheet", "T Read chapter 3"]);
    assert.ok(!titles(items).includes("T Grade 4 only") && !titles(items).includes("T Other school item"));
    // kinds: a to-do has a tick, a note doesn't
    const note = items.find((i) => i.title === "T Bring a coat");
    assert.equal(note.kind, "note");
    assert.equal(note.done, undefined);
    assert.equal(items.find((i) => i.title === "T Read chapter 3").kind, "todo");
    assert.equal(items.find((i) => i.title === "T Maths worksheet").subtitle, "Mathematics");
    assert.equal(items.find((i) => i.title === "T Read chapter 3").subtitle, "Grade 3");
    // a manager may change any item
    assert.ok(items.filter((i) => i.layer === "agenda").every((i) => i.editable === true));
    // events: staff-only ones too; activities for this class and the whole school only
    assert.deepEqual(titles(items, "event"), ["T Class trip", "T Open day", "T Staff only", "T Whole school sports"]);
    // tests on the day they close
    assert.deepEqual(titles(items, "assessment").map((s) => s.split(" · ")[0]), ["T English essay", "T Maths quiz"]);
    assert.equal(items.find((i) => i.title.startsWith("T Maths quiz")).closes, "2027-03-19T15:00:00.000Z");
    // lessons: Mondays of March, two a day, never a day the school is closed
    assert.equal(items.filter((i) => i.layer === "lesson").length, 10);
    // days off: one entry for two neighbouring days with one name
    assert.deepEqual(items.filter((i) => i.layer === "dayoff").map((i) => [i.title, i.date, i.endDate]), [["T Mid-term break", "2027-03-24", "2027-03-25"]]);
    // birthdays: names only
    const birthdays = items.filter((i) => i.layer === "birthday");
    assert.equal(birthdays.length, 1);
    assert.ok(!/\d/.test(birthdays[0].title) && !("age" in birthdays[0]));
    // the manager's own task only
    assert.deepEqual(titles(items, "task"), ["T Manager task"]);
    // nothing of another school
    assert.ok(!titles(items).some((x) => /Other school/.test(x)));
  });
});

test("the other class sees only its own agenda", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS_B);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO });
    assert.deepEqual(titles(items, "agenda"), ["T Grade 4 only"]);
    assert.deepEqual(titles(items, "assessment"), ["T Other class test"]);
  });
});

test("a teacher: their own tasks, their own items, a colleague's untouched", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { ids } = await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(1004, "Teacher"), CLASS);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO });
    assert.deepEqual(titles(items, "task"), ["T My task"], "never a colleague's task");
    assert.ok(items.filter((i) => i.layer === "agenda").every((i) => i.editable === true), "written by this teacher");
    // an item written by someone else can't be changed or removed by this teacher, but a manager may
    await db.query("UPDATE class_agenda_items SET created_by = 240 WHERE id = $1", [ids.homework]);
    require("../utils/classAgenda").forget(ORG);
    const again = await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true });
    assert.equal(again.find((i) => i.recordId === ids.homework).editable, false);
    await assert.rejects(() => agenda.remove(db, scope, ids.homework), (e) => e.status === 403);
    await assert.rejects(() => agenda.save(db, scope, sessionOf(1004, "Teacher"), { id: ids.homework, title: "x", date: "2027-03-02", kind: "todo" }), (e) => e.status === 403);
    const manager = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    await agenda.save(db, manager, sessionOf(240, "Manager"), { id: ids.homework, title: "T Read chapter 4", date: "2027-03-04", kind: "todo" });
    assert.equal((await db.query("SELECT title, item_date::text d FROM class_agenda_items WHERE id=$1", [ids.homework])).rows[0].title, "T Read chapter 4");
    await agenda.remove(db, manager, ids.homework);
    assert.equal((await db.query("SELECT 1 FROM class_agenda_items WHERE id=$1", [ids.homework])).rowCount, 0);
  });
});

test("a teacher of some subjects: those subjects' items, tests and lessons, and writes only for them", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    await db.query("INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, 1) ON CONFLICT DO NOTHING");
    const scope = await agenda.scopeFor(db, sessionOf(1005, "Teacher"), CLASS);
    assert.equal(scope.whole, false);
    assert.deepEqual(scope.subjectIds, [1]);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO });
    // whole-class items and the Maths one; not the English one
    assert.deepEqual(titles(items, "agenda"), ["T Bring a coat", "T Maths worksheet", "T Read chapter 3"]);
    assert.deepEqual(titles(items, "assessment").map((s) => s.split(" · ")[0]), ["T Maths quiz"]);
    assert.equal(items.filter((i) => i.layer === "lesson").length, 5);
    assert.equal(items.filter((i) => i.layer === "birthday").length, 0);
    const req = sessionOf(1005, "Teacher");
    await assert.rejects(() => agenda.save(db, scope, req, { title: "x", date: "2027-03-05", kind: "note" }), (e) => e.status === 403, "not for the whole class");
    await assert.rejects(() => agenda.save(db, scope, req, { title: "x", date: "2027-03-05", kind: "note", subjectIds: [2] }), (e) => e.status === 403, "not for English");
    const made = await agenda.save(db, scope, req, { title: "T Maths test prep", date: "2027-03-05", kind: "todo", subjectIds: [1] });
    assert.ok(made.id > 0);
    assert.deepEqual(scope.subjectIds, [1]);
  });
});

test("who may open which class", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { other, otherClass } = await fixtures(db);
    const refused = (req, classId, status) => assert.rejects(() => agenda.scopeFor(db, req, classId), (e) => e.status === status, `${req.session.userRole} ${classId}`);
    await refused(sessionOf(1005, "Teacher"), CLASS, 403);
    await refused(sessionOf(1004, "Teacher"), CLASS_B, 403);
    await refused(sessionOf(1004, "Driver"), CLASS, 403);
    await refused({ session: { userId: 5, userRole: "Guardian", accountType: "Guardian", organizationId: ORG } }, CLASS, 403);
    await refused({ session: { userId: 5, userRole: "Student", accountType: "Student", organizationId: ORG } }, CLASS, 403);
    await refused(sessionOf(240, "Manager"), otherClass, 404);
    await refused(sessionOf(240, "Manager", other), CLASS, 404);
    await refused(sessionOf(240, "Manager"), "0x9", 400);
    await refused(sessionOf(240, "Manager"), undefined, 400);
    const school = await agenda.scopeFor(db, { session: { userRole: "Organization", accountType: "Organization", organizationId: ORG } }, CLASS);
    assert.equal(school.member, false);
    assert.equal(school.manager, true);
    // the school's own sign-in may read but has no tasks, and can't write as nobody
    const items = await agenda.feed(db, school, { start: FROM, end: TO });
    assert.deepEqual(titles(items, "task"), []);
  });
});

test("a range is one week and its neighbours, never more", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const bad = (range) => assert.rejects(() => agenda.feed(db, scope, range), (e) => e.status === 400);
    await bad({ start: "2027-03-01", end: "2027-03-01" });
    await bad({ start: "2027-04-01", end: "2027-03-01" });
    await bad({ start: "soon", end: "later" });
    await bad({ start: "2027-03-01", end: "2027-06-01" });
    assert.equal(Array.isArray(await agenda.feed(db, scope, { start: "2027-03-01", end: "2027-04-30" })), true, "60 days is the longest");
  });
});

test("writing: validation, text kept as text, and copies only to classes the person leads", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const teacher = await agenda.scopeFor(db, sessionOf(1004, "Teacher"), CLASS);
    const req = sessionOf(1004, "Teacher");
    await assert.rejects(() => agenda.save(db, teacher, req, { title: "  ", date: "2027-03-05" }), (e) => e.status === 400);
    await assert.rejects(() => agenda.save(db, teacher, req, { title: "x", date: "not a day" }), (e) => e.status === 400);
    await assert.rejects(() => agenda.save(db, teacher, req, { title: "x", date: "2027-03-05", subjectIds: [999999] }), (e) => e.status === 400, "a subject that isn't this class's");
    // markup stays text, and is cut to its limits
    const long = "x".repeat(400);
    const made = await agenda.save(db, teacher, req, { title: `<script>alert(1)</script>${long}`, note: "- <img src=x onerror=1>", date: "2027-03-05", kind: "weird" });
    const row = (await db.query("SELECT title, note, kind FROM class_agenda_items WHERE id=$1", [made.id])).rows[0];
    assert.equal(row.title.length, 200);
    assert.ok(row.title.startsWith("<script>"), "stored as typed, drawn with textContent");
    assert.equal(row.kind, "note", "anything but todo is a note");
    // a teacher can't copy to a class they don't lead
    await assert.rejects(() => agenda.save(db, teacher, req, { title: "x", date: "2027-03-05", kind: "todo", alsoClassIds: [CLASS_B] }), (e) => e.status === 403);
    assert.equal((await db.query("SELECT 1 FROM class_agenda_items WHERE class_id=$1 AND title='x'", [CLASS_B])).rowCount, 0);
    const meta = await agenda.metaFor(db, teacher);
    assert.deepEqual(meta.alsoClasses, [], "teacher.local leads one class");
    // once they lead Grade 4 as an assistant, it is offered and copied
    await db.query("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES (1004, $1, FALSE, TRUE) ON CONFLICT DO NOTHING", [CLASS_B]);
    const both = await agenda.scopeFor(db, sessionOf(1004, "Teacher"), CLASS);
    assert.deepEqual((await agenda.metaFor(db, both)).alsoClasses.map((c) => c.id), [CLASS_B]);
    const copied = await agenda.save(db, both, req, { title: "T Copy me", date: "2027-03-08", kind: "todo", alsoClassIds: [CLASS_B, CLASS_B] });
    assert.equal(copied.copies, 1);
    const rows = (await db.query("SELECT class_id, created_by FROM class_agenda_items WHERE title='T Copy me' ORDER BY class_id")).rows;
    assert.deepEqual(rows.map((r) => Number(r.class_id)), [CLASS, CLASS_B]);
    // a copy never goes to another school's class
    const other = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Other', 'x', 'x', $1, 'x') RETURNING organization_id", [`o-${Date.now()}@example.test`])).rows[0].organization_id;
    const foreign = (await db.query("INSERT INTO classes (class_name, organization_id) VALUES ('T Foreign', $1) RETURNING class_id", [other])).rows[0].class_id;
    const manager = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    await assert.rejects(() => agenda.save(db, manager, sessionOf(240, "Manager"), { title: "x", date: "2027-03-05", alsoClassIds: [foreign] }), (e) => e.status === 403);
    // a manager may copy to any class of their school
    const wide = await agenda.save(db, manager, sessionOf(240, "Manager"), { title: "T Everyone", date: "2027-03-09", kind: "note", alsoClassIds: [CLASS_B] });
    assert.equal(wide.copies, 1);
    // copies are for whole classes: with subjects chosen, nothing is copied
    const sub = await agenda.save(db, manager, sessionOf(240, "Manager"), { title: "T Subject only", date: "2027-03-09", kind: "note", subjectIds: [1], alsoClassIds: [CLASS_B] });
    assert.equal(sub.copies, 0);
  });
});

test("ticks: a teacher's own, a student's own, per student, and the teacher sees x of y", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { ids } = await fixtures(db);
    const teacher = await agenda.scopeFor(db, sessionOf(1004, "Teacher"), CLASS);
    await agenda.tickForStaff(db, teacher, ids.homework, true);
    await agenda.tickForStaff(db, teacher, ids.homework, true); // twice is still once
    assert.equal((await db.query("SELECT 1 FROM class_agenda_done WHERE item_id=$1 AND user_id=1004", [ids.homework])).rowCount, 1);
    const coat = (await db.query("SELECT id FROM class_agenda_items WHERE title='T Bring a coat'")).rows[0].id;
    await assert.rejects(() => agenda.tickForStaff(db, teacher, coat, true), (e) => e.status === 404, "a note has no tick");
    await assert.rejects(() => agenda.tickForStaff(db, teacher, ids.other, true), (e) => e.status === 404, "another class's item");
    let mine = (await agenda.feed(db, teacher, { start: FROM, end: TO, fresh: true })).find((i) => i.recordId === ids.homework);
    assert.equal(mine.done, true);
    // two students tick; each tick is the student's own
    await agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: ids.homework, done: true });
    await agenda.tickForStudent(db, { organizationId: ORG, studentId: 2, itemId: ids.homework, done: true });
    await agenda.tickForStudent(db, { organizationId: ORG, studentId: 2, itemId: ids.homework, done: true });
    assert.equal((await db.query("SELECT 1 FROM class_agenda_done WHERE item_id=$1 AND student_id IS NOT NULL", [ids.homework])).rowCount, 2);
    mine = (await agenda.feed(db, teacher, { start: FROM, end: TO, fresh: true })).find((i) => i.recordId === ids.homework);
    assert.deepEqual(mine.progress, { done: 2, total: 6 }, "2 of the class's 6 students");
    assert.equal(mine.done, true, "the teacher's own tick is apart from the students'");
    // one student's tick isn't another's
    const ann = await agenda.familyFeed(db, { organizationId: ORG, student: { id: 1, classId: CLASS, termId: 101 }, audience: "students", start: FROM, end: TO });
    const cora = await agenda.familyFeed(db, { organizationId: ORG, student: { id: 3, classId: CLASS, termId: 101 }, audience: "students", start: FROM, end: TO });
    assert.equal(ann.items.find((i) => i.recordId === ids.homework).done, true);
    assert.equal(cora.items.find((i) => i.recordId === ids.homework).done, false);
    assert.equal(ann.canTick, true);
    // un-tick
    await agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: ids.homework, done: false });
    assert.equal((await db.query("SELECT 1 FROM class_agenda_done WHERE item_id=$1 AND student_id=1", [ids.homework])).rowCount, 0);
    // a student can't tick another class's item, a note, or a missing item
    await assert.rejects(() => agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: ids.other, done: true }), (e) => e.status === 404);
    const noteId = (await db.query("SELECT id FROM class_agenda_items WHERE title='T Bring a coat'")).rows[0].id;
    await assert.rejects(() => agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: noteId, done: true }), (e) => e.status === 404);
    await assert.rejects(() => agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: 99999999, done: true }), (e) => e.status === 404);
    // and not into another school's item
    await assert.rejects(() => agenda.tickForStudent(db, { organizationId: 999999, studentId: 1, itemId: ids.homework, done: true }), (e) => e.status === 403 || e.status === 404);
  });
});

test("families see only what is shared with them, and the school's switches decide", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  const settings = require("../utils/classSettings");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const ann = { id: 1, classId: CLASS, termId: 101 };
    const feedOf = (audience, student = ann) => agenda.familyFeed(db, { organizationId: ORG, student, audience, start: FROM, end: TO });
    const parent = await feedOf("parents");
    assert.equal(parent.shared, true);
    assert.equal(parent.canTick, true, "a parent may tick for their own child");
    assert.deepEqual(titles(parent.items, "agenda"), ["T Bring a coat", "T English poem", "T Maths worksheet", "T Read chapter 3"]);
    // events shared with families (not the staff-only one), the class's activities, the timetable, days off, online tests
    const names = titles(parent.items);
    assert.ok(names.includes("T Open day") && !names.includes("T Staff only"));
    assert.ok(names.includes("T Class trip") && names.includes("T Whole school sports") && !names.includes("T Other class trip"));
    assert.equal(parent.items.filter((i) => i.layer === "assessment").length, 0, "tests come only from the family's own open work (see the assessments test)");
    assert.equal(parent.items.filter((i) => i.layer === "lesson").length, 10);
    assert.equal(parent.items.filter((i) => i.layer === "dayoff").length, 1);
    // never staff-only things
    assert.equal(parent.items.filter((i) => ["birthday", "task"].includes(i.layer)).length, 0);
    assert.ok(parent.items.every((i) => i.editable === false));
    assert.ok(!JSON.stringify(parent.items).includes("T Manager"), "nobody's tasks");
    const student = await feedOf("students");
    assert.equal(student.canTick, true);
    assert.ok(student.items.filter((i) => i.kind === "todo").every((i) => i.canTick === true));
    // a different class's student sees theirs
    const tia = await feedOf("parents", { id: 5, classId: CLASS_B, termId: 101 });
    assert.deepEqual(titles(tia.items, "agenda"), ["T Grade 4 only"]);
    // the class turns Agenda off for parents only
    await db.query("INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ parents: { agenda: false } })]);
    settings.forget(ORG);
    const off = await feedOf("parents");
    assert.deepEqual([off.shared, off.items.length], [false, 0]);
    assert.equal((await feedOf("students")).shared, true, "students keep it");
    // ...and a student whose class turned it off can't tick either
    await db.query("UPDATE class_settings SET settings = $3::jsonb WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS, JSON.stringify({ students: { agenda: false } })]);
    settings.forget(ORG);
    const id = (await db.query("SELECT id FROM class_agenda_items WHERE title='T Read chapter 3'")).rows[0].id;
    await assert.rejects(() => agenda.tickForStudent(db, { organizationId: ORG, studentId: 1, itemId: id, done: true }), (e) => e.status === 403);
    assert.equal((await feedOf("students")).shared, false);
  });
});

test("while the feature is off for a school, families and staff get nothing and the routes answer 404", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await haveTables;
  assert.equal(agenda.featureOn(999999), false, "selected: nobody gets it until released");
  const result = await agenda.familyFeed({ query: async () => { throw new Error("never reached"); } }, { organizationId: 999999, student: { id: 1, classId: 1 }, audience: "parents", start: FROM, end: TO });
  assert.deepEqual([result.shared, result.items.length], [false, 0]);
  const controller = require("../controllers/classAgendaController");
  let status = 200;
  let body = null;
  const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; }, set() { return this; } };
  await controller.feed({ session: { organizationId: 999999, userId: 1 }, query: { classId: "1", start: FROM, end: TO } }, res);
  assert.equal(status, 404);
  assert.equal(body.success, false);
  status = 200;
  await controller.studentTick({ session: { organizationId: 999999, studentId: 1 }, params: { id: "1" }, body: { done: true } }, res);
  assert.equal(status, 404);
});

// ---- built from lesson plans and assessments ---------------------------------------------------------

// Lesson plans (feature lesson_notes) the agenda is built from: a day note, a week note and a range ending on a Sunday.
async function noteFixtures(db) {
  const q = (text, params) => db.query(text, params);
  const mk = async (fields) => (await q(
    `INSERT INTO lesson_notes (organization_id, class_id, subject_id, term_id, note_date, end_date, span, visible_from, to_students, to_parents, title, objectives, homework, status, created_by, created_by_name)
     VALUES ($1, $2, $3, 101, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1004, 'T') RETURNING id`,
    [ORG, CLASS, fields.subject === undefined ? 1 : fields.subject, fields.date, fields.end || null, fields.span || "day", fields.from || null, fields.students !== false, fields.parents !== false, fields.title, fields.objectives || "Objectives here", fields.homework === undefined ? null : fields.homework, fields.status || "posted"]
  )).rows[0].id;
  return {
    day: await mk({ date: "2027-03-03", title: "T Fractions", homework: "Do page 4" }),
    week: await mk({ date: "2027-03-08", end: "2027-03-12", span: "week", title: "T Week of poems", subject: 2, homework: "Learn a poem" }),
    range: await mk({ date: "2027-03-15", end: "2027-03-21", span: "range", title: "T Project", subject: null, homework: "Hand in the project" }),
    draft: await mk({ date: "2027-03-04", title: "T Draft note", homework: "Draft homework", status: "draft" }),
    studentsOnly: await mk({ date: "2027-03-05", title: "T For students", parents: false, homework: "Students homework" }),
    hidden: await mk({ date: "2027-03-02", title: "T Later", from: "2999-01-01", homework: "Later homework" }),
    noHomework: await mk({ date: "2027-03-09", title: "T No homework", homework: null }),
  };
}
async function shareNotes(db, parents = true, students = true) {
  await db.query("INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ parents: { lessonNotes: parents }, students: { lessonNotes: students } })]);
  require("../utils/classSettings").forget(ORG);
}
async function notesReady(db) {
  return db.query("SELECT 1 FROM lesson_notes LIMIT 0").then(() => true, () => false);
}

test("the agenda shows posted lesson plans on their days and the homework line as a to-do, for staff", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  const features = require("../utils/shards/features");
  await inRolledBack(async (db) => {
    if (!(await notesReady(db))) return t.skip("needs the lesson plans tables");
    const ids = await noteFixtures(db);
    // Lesson plans are off in a class's menu until the class turns them on (utils/classSettings.js MENU_DEFAULTS).
    await db.query("INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = class_settings.settings || EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ lessonPlans: true })]);
    const orig = features.isOn;
    features.isOn = (key, o) => (key === "lesson_notes" ? true : orig(key, o));
    try {
      const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
      const items = await agenda.feed(db, scope, { start: FROM, end: TO });
      const lines = items.filter((i) => i.layer === "lessonnote");
      const on = (id) => lines.filter((i) => i.recordId === id).map((i) => i.date);
      assert.deepEqual(on(ids.day), ["2027-03-03"], "a day note is on its day");
      assert.deepEqual(on(ids.week), ["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12"], "a week note on each school day");
      assert.deepEqual(on(ids.range), ["2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19"], "a range's weekend is left out");
      assert.deepEqual(on(ids.draft), [], "a draft isn't on the agenda");
      // the homework line: one to-do, on the day of a day note and on the last school day of a week or range
      const homework = items.filter((i) => i.layer === "homework");
      const dayOf = (id) => homework.filter((i) => i.recordId === id).map((i) => i.date);
      assert.deepEqual(dayOf(ids.day), ["2027-03-03"]);
      assert.deepEqual(dayOf(ids.week), ["2027-03-12"]);
      assert.deepEqual(dayOf(ids.range), ["2027-03-19"], "a range ending on a Sunday: its last school day");
      assert.deepEqual(dayOf(ids.noHomework), [], "no homework line, no to-do");
      assert.ok(homework.every((i) => i.kind === "todo" && /^note:\d+:\d{4}-\d{2}-\d{2}$/.test(i.tickKey)));
      assert.ok(homework.every((i) => i.openable === true && i.canTick !== true), "staff open the note; the tick is the students'");
      // a week's lines do not repeat in a window that starts in the middle of it
      const part = await agenda.feed(db, scope, { start: "2027-03-10", end: "2027-03-12", fresh: true });
      assert.deepEqual(part.filter((i) => i.layer === "lessonnote" && i.recordId === ids.week).map((i) => i.date), ["2027-03-10", "2027-03-11"]);
    } finally { features.isOn = orig; }
  });
});

test("families see a lesson plan's lines and homework only on the note's own yes, the class's Share with and its visible-from day", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  const features = require("../utils/shards/features");
  await inRolledBack(async (db) => {
    if (!(await notesReady(db))) return t.skip("needs the lesson plans tables");
    const ids = await noteFixtures(db);
    const orig = features.isOn;
    features.isOn = (key, o) => (["lesson_notes", "class_agenda"].includes(key) ? true : orig(key, o));
    try {
      const ann = { id: 1, classId: CLASS, termId: 101 };
      const feedOf = (audience) => agenda.familyFeed(db, { organizationId: ORG, student: ann, audience, start: FROM, end: TO });
      const recordsOf = (result, layer) => [...new Set(result.items.filter((i) => i.layer === layer).map((i) => i.recordId))].sort((a, b) => a - b);
      // the class shares lesson plans with both: students see 5 of the 7 notes' lines, parents 4 (one is for students only)
      await shareNotes(db, true, true);
      const students = await feedOf("students");
      const parents = await feedOf("parents");
      assert.deepEqual(recordsOf(students, "lessonnote"), [ids.day, ids.week, ids.range, ids.studentsOnly, ids.noHomework].sort((a, b) => a - b));
      assert.deepEqual(recordsOf(parents, "lessonnote"), [ids.day, ids.week, ids.range, ids.noHomework].sort((a, b) => a - b), "the note's own yes for parents");
      assert.ok(!students.items.some((i) => i.recordId === ids.hidden || i.recordId === ids.draft), "visible-from not reached, and drafts, stay hidden");
      assert.deepEqual(students.items.filter((i) => i.layer === "homework").map((i) => i.date).sort(), ["2027-03-03", "2027-03-05", "2027-03-12", "2027-03-19"]);
      assert.ok(students.items.filter((i) => i.layer === "homework").every((i) => i.canTick === true && i.done === false));
      // a note line shows its topic and subject, never the full note
      const line = students.items.find((i) => i.layer === "lessonnote" && i.recordId === ids.day);
      assert.equal(line.subtitle, "Lesson plan · Mathematics");
      assert.equal(line.note, "", "the objectives and the body stay with the staff");
      // the class turns Share with > Lesson plans off for parents: nothing of it for them, students unchanged
      await shareNotes(db, false, true);
      assert.equal(recordsOf(await feedOf("parents"), "lessonnote").length, 0);
      assert.equal(recordsOf(await feedOf("students"), "lessonnote").length, 5);
      // and with both Agenda and Lesson plans off for parents, the parent's agenda is closed
      await db.query("UPDATE class_settings SET settings = $3::jsonb WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS, JSON.stringify({ parents: { lessonNotes: false, agenda: false } })]);
      require("../utils/classSettings").forget(ORG);
      assert.deepEqual([(await feedOf("parents")).shared], [false]);
      // Agenda off but Lesson plans on: only the notes and their homework, not the teacher's items, events or lessons
      await db.query("UPDATE class_settings SET settings = $3::jsonb WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS, JSON.stringify({ parents: { lessonNotes: true, agenda: false } })]);
      require("../utils/classSettings").forget(ORG);
      const notesOnly = await feedOf("parents");
      assert.ok(notesOnly.shared && notesOnly.items.every((i) => ["lessonnote", "homework"].includes(i.layer)), notesOnly.items.map((i) => i.layer).join());
    } finally { features.isOn = orig; }
  });
});

test("ticking a homework to-do: the student's own, a parent for their child, who undoes it, and the teacher's count", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  const features = require("../utils/shards/features");
  await inRolledBack(async (db) => {
    if (!(await notesReady(db))) return t.skip("needs the lesson plans tables");
    const ids = await noteFixtures(db);
    await shareNotes(db, true, true);
    const orig = features.isOn;
    features.isOn = (key, o) => (["lesson_notes", "class_agenda"].includes(key) ? true : orig(key, o));
    try {
      const key = `note:${ids.day}:2027-03-03`;
      const tick = (studentId, by, done, k = key) => agenda.tickForChild(db, { organizationId: ORG, studentId, key: k, done, by });
      const count = async () => (await db.query("SELECT COUNT(*)::int AS n FROM class_agenda_done WHERE note_id = $1 AND student_id IS NOT NULL", [ids.day])).rows[0].n;
      await tick(1, { kind: "student", id: 1 }, true);
      await tick(1, { kind: "student", id: 1 }, true);
      assert.equal(await count(), 1, "twice is still once");
      // a parent ticks for another child; recorded as the parent's
      await tick(2, { kind: "guardian", id: 77 }, true);
      const row = (await db.query("SELECT done_by_kind, done_by_id FROM class_agenda_done WHERE note_id=$1 AND student_id=2", [ids.day])).rows[0];
      assert.deepEqual([row.done_by_kind, Number(row.done_by_id)], ["guardian", 77]);
      // only the person who ticked it undoes it: the child can't undo a parent's tick, another parent can't either
      await assert.rejects(() => tick(2, { kind: "student", id: 2 }, false), (e) => e.status === 403);
      await assert.rejects(() => tick(2, { kind: "guardian", id: 78 }, false), (e) => e.status === 403);
      await tick(2, { kind: "guardian", id: 77 }, false);
      assert.equal(await count(), 1);
      // a parent can't undo the student's own tick
      await assert.rejects(() => tick(1, { kind: "guardian", id: 77 }, false), (e) => e.status === 403);
      // the family sees who ticked, and what they may undo
      const student = await agenda.familyFeed(db, { organizationId: ORG, student: { id: 1, classId: CLASS, termId: 101 }, audience: "students", start: FROM, end: TO, viewer: { kind: "student", id: 1 } });
      const mine = student.items.find((i) => i.tickKey === key);
      assert.deepEqual([mine.done, mine.canUntick, mine.doneBy], [true, true, "student"]);
      const asParent = await agenda.familyFeed(db, { organizationId: ORG, student: { id: 1, classId: CLASS, termId: 101 }, audience: "parents", start: FROM, end: TO, viewer: { kind: "guardian", id: 77 } });
      assert.deepEqual([asParent.items.find((i) => i.tickKey === key).done, asParent.items.find((i) => i.tickKey === key).canUntick], [true, false]);
      // the teacher's count includes every child's tick
      await tick(2, { kind: "guardian", id: 77 }, true);
      const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
      const staff = (await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true })).find((i) => i.tickKey === key);
      assert.deepEqual(staff.progress, { done: 2, total: 6 });
      // refusals: a note that isn't shared with that audience, a draft, a note for another day, a bad key, another class's child
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, `note:${ids.draft}:2027-03-04`), (e) => e.status === 404);
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, `note:${ids.hidden}:2027-03-02`), (e) => e.status === 404);
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, `note:${ids.day}:2027-03-04`), (e) => e.status === 404, "not its day");
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, `note:${ids.noHomework}:2027-03-09`), (e) => e.status === 404, "no homework line");
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, "note:1; DROP TABLE x"), (e) => e.status === 404);
      await assert.rejects(() => tick(5, { kind: "student", id: 5 }, true), (e) => e.status === 404 || e.status === 403, "a child of another class");
      await assert.rejects(() => tickAcross(), (e) => e.status === 403 || e.status === 404, "another school");
      async function tickAcross() { return agenda.tickForChild(db, { organizationId: 999999, studentId: 1, key, done: true, by: { kind: "student", id: 1 } }); }
      // the parents' tick for students-only notes is refused
      await assert.rejects(() => tick(1, { kind: "guardian", id: 77 }, true, `note:${ids.studentsOnly}:2027-03-05`), (e) => e.status === 404);
      // the school turned Lesson plans off for students
      await shareNotes(db, true, false);
      await assert.rejects(() => tick(1, { kind: "student", id: 1 }, true, `note:${ids.week}:2027-03-12`), (e) => e.status === 403);
    } finally { features.isOn = orig; }
  });
});

test("assessments on a family's agenda are exactly the work the family can already open, on the day it closes", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { ids } = await fixtures(db);
    // the quiz has been open since the start of the year and is an online test the parents may see
    await db.query("UPDATE assessments SET edit_window_start = '2026-01-01' WHERE organization_id = $1 AND title = 'T Maths quiz'", [ORG]);
    await db.query("UPDATE assessment_question_sets SET show_on_parent_portal = TRUE WHERE organization_id = $1 AND set_title = 'T set'", [ORG]);
    const ann = { id: 1, classId: CLASS, termId: 101 };
    const quizId = (await db.query("SELECT assessment_id FROM assessments WHERE title='T Maths quiz'")).rows[0].assessment_id;
    const setId = (await db.query("SELECT question_set_id FROM assessment_question_sets WHERE set_title='T set'")).rows[0].question_set_id;
    const student = await agenda.familyFeed(db, { organizationId: ORG, student: ann, audience: "students", start: FROM, end: TO, withWork: true });
    const work = student.items.filter((i) => i.layer === "assessment");
    assert.deepEqual(work.map((i) => [i.title, i.date, i.link]), [["T Maths quiz", "2027-03-19", `/student/testing-room/${quizId}`]], "a gradebook-only assessment is not shown");
    assert.match(work[0].subtitle, /Mathematics/);
    const parent = await agenda.familyFeed(db, { organizationId: ORG, student: ann, audience: "parents", start: FROM, end: TO, withWork: true });
    assert.deepEqual(parent.items.filter((i) => i.layer === "assessment").map((i) => [i.title, i.date, i.link]), [["T Maths quiz", "2027-03-19", `/guardian/child/work/${setId}?studentId=1`]]);
    // a school without the Testing Room, or a window not containing the day: nothing
    assert.equal((await agenda.familyFeed(db, { organizationId: ORG, student: ann, audience: "students", start: FROM, end: TO, withWork: false })).items.filter((i) => i.layer === "assessment").length, 0);
    assert.equal((await agenda.familyFeed(db, { organizationId: ORG, student: ann, audience: "students", start: "2027-03-01", end: "2027-03-10", withWork: true })).items.filter((i) => i.layer === "assessment").length, 0);
    // teachers see every assessment of the class on its closing day, and it opens the Gradebook (openable)
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const staff = (await agenda.feed(db, scope, { start: FROM, end: TO })).filter((i) => i.layer === "assessment");
    assert.equal(staff.length, 2);
    assert.ok(staff.every((i) => i.openable === true && i.subjectIds.length === 1));
    assert.ok(ids.homework > 0);
  });
});

test("the family calendar gets the agenda as kind 'agenda', one item for each child, and not the tests again", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const agenda = require("../utils/classAgenda");
  const features = require("../utils/shards/features");
  await inRolledBack(async (db) => {
    if (!(await notesReady(db))) return t.skip("needs the lesson plans tables");
    const { ids } = await fixtures(db);
    const notes = await noteFixtures(db);
    await shareNotes(db, true, true);
    const orig = features.isOn;
    features.isOn = (key, o) => (["lesson_notes", "class_agenda"].includes(key) ? true : orig(key, o));
    try {
      const people = [{ id: 1, name: "Ann", classId: CLASS, termId: 101 }, { id: 2, name: "Ben", classId: CLASS, termId: 101 }, { id: 5, name: "Tia", classId: CLASS_B, termId: 101 }];
      const items = await agenda.familyCalendarItems(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 77 } });
      assert.ok(items.length > 0 && items.every((i) => i.kind === "agenda" && i.studentIds.length === 1));
      assert.equal(new Set(items.map((i) => i.id)).size, items.length, "every id is its own");
      const week = items.find((i) => i.title === "T Week of poems" && i.studentIds[0] === 1);
      assert.deepEqual([week.date, week.endDate], ["2027-03-08", "2027-03-12"], "a week note is one bar over its days");
      const types = new Set(items.map((i) => i.agenda.type));
      assert.deepEqual([...types].sort(), ["agenda", "homework", "lessonnote"]);
      assert.ok(!items.some((i) => /quiz|essay/i.test(i.title)), "tests are already on the calendar as work");
      const titlesOf = (child) => items.filter((i) => i.studentIds[0] === child).map((i) => i.title);
      assert.ok(titlesOf(1).includes("T Read chapter 3") && titlesOf(2).includes("T Read chapter 3"), "each child gets the class's item");
      assert.ok(titlesOf(5).includes("T Grade 4 only") && !titlesOf(5).includes("T Read chapter 3"), "Tia's own class");
      const homework = items.find((i) => i.agenda.type === "homework" && i.studentIds[0] === 1);
      assert.deepEqual([homework.agenda.todo, homework.agenda.canTick, homework.agenda.done], [true, true, false]);
      assert.ok(homework.agenda.tickKey.startsWith("note:"));
      assert.ok(ids.homework && notes.day);
      // nothing when the feature is off
      features.isOn = (key, o) => (key === "class_agenda" ? false : orig(key, o));
      assert.deepEqual(await agenda.familyCalendarItems(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO }), []);
    } finally { features.isOn = orig; }
  });
});
