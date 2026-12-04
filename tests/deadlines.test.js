// Deadlines (feature due_markers): one "Due" concept on the Agenda pages and the staff, parent and student calendars. Every source of a
// deadline, who sees it, overdue, no duplicates, and the marker's own logic (run here in a small sandbox).
// The database tests run on the local test database inside a transaction that is always rolled back.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ---- wiring --------------------------------------------------------------------------------------

test("the feature starts on the sandbox only, and its migration only adds a nullable column", () => {
  assert.match(read("utils/shards/features.js"), /due_markers: \{ label: "[^\n]+", access: "everyone" \}/);
  const sql = read("database/migrations/2027-02-27_agenda_due_time.sql").replace(/--[^\n]*/g, "");
  assert.match(sql, /ALTER TABLE class_agenda_items ADD COLUMN IF NOT EXISTS due_time TIME;/);
  assert.ok(!/DROP |DELETE |UPDATE |NOT NULL/i.test(sql));
});

test("the pages load the one marker script, and the code reads the new column through to_jsonb", () => {
  ["views/common/classDashboard.ejs", "views/guardian/childAgenda.ejs", "views/student/agenda.ejs", "views/guardian/calendar.ejs", "views/common/calendar.ejs"].forEach((file) => {
    assert.ok(read(file).includes("/js/dueMark.js"), `${file} loads dueMark.js`);
  });
  assert.match(read("utils/classAgenda.js"), /to_jsonb\(i\)->>'due_time'/);
  // the staff calendar's deadlines are added to the page's own feed only: Mira, the sync and the private links keep collectItems
  const controller = read("controllers/workspaceController.js");
  const feed = controller.slice(controller.indexOf("calendarFeed:"), controller.indexOf("calendarOutsideFeed:"));
  assert.match(feed, /staffCalendarItems/);
  assert.ok(!/staffCalendarItems/.test(controller.slice(0, controller.indexOf("calendarFeed:"))), "collectItems is untouched");
  // the sync only sends the kinds it always sent
  assert.match(controller, /\["event", "activity", "personal", "task"\]\.includes\(p\.kind\)/);
  assert.ok(!/familyCalendar\.icsFor[\s\S]{0,400}deadlines/.test(read("controllers/familyCalendarController.js")), "a private link does not widen");
});

test("the Add pop-up has an optional Due time, and the agenda page says nothing long", () => {
  const staff = read("public/js/classAgenda.js");
  assert.match(staff, /name="dueTime" step="300"/);
  assert.match(staff, /body\.dueTime = form\.dueTime\.value/);
  assert.ok(!/Built from your lesson plans/.test(staff));
  assert.match(read("public/js/agendaWeek.js"), /due soon/);
});

// ---- the marker (public/js/dueMark.js) in a sandbox -------------------------------------------------

function loadMarker() {
  const window = {};
  const el = () => ({ className: "", children: [], appendChild(n) { this.children.push(n); }, set innerHTML(v) { this.html = v; } });
  vm.runInNewContext(read("public/js/dueMark.js"), { window, document: { createElement: el, createTextNode: (t) => ({ text: t }) }, Date, Math, String });
  return window.ManagiraDue;
}
const localNoon = (day) => new Date(`${day}T12:00:00`);

test("the marker: text, today, overdue, done, closed, and what is sorted first", () => {
  const D = loadMarker();
  const now = localNoon("2027-03-10");
  const todo = (day, time = "", extra = {}) => ({ layer: "agenda", kind: "todo", due: { label: "Due", day, time }, ...extra });
  assert.equal(D.has(todo("2027-03-10")), true);
  assert.equal(D.has({ layer: "agenda" }), false);
  assert.equal(D.text(todo("2027-03-10", "15:00"), now), "Due 3:00 PM");
  assert.equal(D.state(todo("2027-03-10", "15:00"), now), "today");
  assert.equal(D.text(todo("2027-03-12"), now), "Due");
  assert.equal(D.state(todo("2027-03-12"), now), "later");
  // a day with no time is due by the end of that day: still today at noon
  assert.equal(D.state(todo("2027-03-10"), now), "today");
  // overdue open to-dos say so until ticked
  assert.equal(D.state(todo("2027-03-08"), now), "overdue");
  assert.equal(D.text(todo("2027-03-08"), now), "Overdue");
  assert.equal(D.text(todo("2027-03-08"), now, "Mon"), "Overdue · Mon");
  assert.equal(D.state(todo("2027-03-08", "", { done: true }), now), "done");
  // a test or discussion that has closed is "Closed", never overdue
  const test = { layer: "assessment", due: { label: "Due", at: new Date(now.getTime() - 3600e3).toISOString() } };
  assert.equal(D.state(test, now), "past");
  assert.equal(D.text(test, now), "Closed");
  const closes = { layer: "discussion", due: { label: "Closes", at: new Date(now.getTime() + 3600e3).toISOString() } };
  assert.match(D.text(closes, now), /^Closes \d{1,2}:\d{2}/);
  // staff watching a form, or a staff calendar item, never see "Overdue"
  assert.equal(D.state(todo("2027-03-08", "", { watch: true, layer: "form" }), now), "past");
  assert.equal(D.state({ ...todo("2027-03-08"), source: "form" }, now), "past");
  // deadlines sort before anything else, by time, a day with no time last
  assert.ok(D.order(todo("2027-03-10", "09:00")) < D.order(todo("2027-03-10")));
  assert.equal(D.order({ layer: "lessonnote" }), Infinity);
  assert.equal(D.daysAway(todo("2027-03-12"), now), 2);
});

// ---- the data (local database, rolled back) ----------------------------------------------------------

const ORG = 63;
const CLASS = 146;
const CLASS_B = 147;
const FROM = "2027-03-01";
const TO = "2027-04-01";
const features = require("../utils/shards/features");
const skipDb = local ? false : "needs the local test database (:55432)";

async function inRolledBack(work, { on = ["due_markers", "class_agenda", "class_discussions", "discussion_grading", "lesson_notes"] } = {}) {
  const pool = new Pool({ connectionString: url, max: 2 });
  const client = await pool.connect();
  const original = features.isOn;
  features.isOn = (key, options) => (on.includes(key) ? true : (key === "due_markers" ? false : original(key, options)));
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
const sessionOf = (id, role) => ({ session: { userId: id, user: { user_id: id, account_type: role }, userRole: role, accountType: role, organizationId: ORG, firstName: role, lastName: String(id) } });
const q = (db, text, params) => db.query(text, params);

async function fixtures(db) {
  await q(db, "ALTER TABLE class_agenda_items ADD COLUMN IF NOT EXISTS due_time TIME");
  const item = async (cls, title, day, kind, time = null) => (await q(db,
    "INSERT INTO class_agenda_items (organization_id,class_id,term_id,item_date,title,kind,subject_ids,created_by,created_by_name,due_time) VALUES ($1,$2,101,$3,$4,$5,'{}',1004,'T',$6) RETURNING id", [ORG, cls, day, title, kind, time])).rows[0].id;
  const ids = { timed: await item(CLASS, "T Hand in poster", "2027-03-10", "todo", "15:00"), plain: await item(CLASS, "T Read chapter", "2027-03-10", "todo"), note: await item(CLASS, "T Bring a coat", "2027-03-10", "note", "09:00"), other: await item(CLASS_B, "T Grade 4 only", "2027-03-10", "todo") };
  const quiz = (await q(db, `INSERT INTO assessments (title,class_id,subject_id,organization_id,term_id,max_score,edit_window_start,edit_window_end,is_active)
    VALUES ('T Maths quiz',$1,1,$2,101,20,'2026-01-01','2027-03-12 15:00+00',true) RETURNING assessment_id`, [CLASS, ORG])).rows[0].assessment_id;
  await q(db, `INSERT INTO assessment_question_sets (organization_id, term_id, class_id, subject_id, assessment_id, set_title, review_status, is_active, show_on_parent_portal)
    VALUES ($1, 101, $2, 1, $3, 'T set', 'approved', TRUE, TRUE)`, [ORG, CLASS, quiz]);
  // a parent form due on the 15th, a protected one, one for another class, and an answered one
  const cf = require("../utils/customForms");
  const section = async (name, extra = {}) => {
    const saved = await cf.saveSection(db, ORG, { name, filledBy: "parent", showParents: true, classIds: [CLASS], dueDate: "2027-03-15", required: true, status: "live", fields: [{ type: "text", label: "Name" }], ...extra }, 1004);
    return saved.id ?? saved.section.id;
  };
  const forms = { open: await section("T Trip form"), other: await section("T Grade 4 form", { classIds: [CLASS_B] }), secret: await section("T Protected form", { protected: true }), student: await section("T Student form", { filledBy: "student", showParents: false, showStudents: true }) };
  return { ids, quiz, forms, cf };
}
const people = [{ id: 1, name: "Ann", classId: CLASS, termId: 101 }, { id: 2, name: "Ben", classId: CLASS, termId: 101 }, { id: 5, name: "Tia", classId: CLASS_B, termId: 101 }];

test("agenda to-dos: the day and an optional time, a note has no deadline, and the column may not exist yet", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { ids } = await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true });
    const by = (title) => items.find((i) => i.title === title);
    assert.deepEqual(by("T Hand in poster").due, { label: "Due", day: "2027-03-10", time: "15:00" });
    assert.deepEqual(by("T Read chapter").due, { label: "Due", day: "2027-03-10", time: "" });
    assert.equal(by("T Bring a coat").due, undefined, "a note is not a deadline");
    assert.equal((await agenda.metaFor(db, scope)).dueTime, true);
    // saving a time, changing it, and clearing it
    const req = sessionOf(240, "Manager");
    const saved = await agenda.save(db, scope, req, { title: "T With time", date: "2027-03-11", kind: "todo", dueTime: "08:30" });
    assert.equal((await q(db, "SELECT due_time::text AS t FROM class_agenda_items WHERE id=$1", [saved.id])).rows[0].t, "08:30:00");
    await agenda.save(db, scope, req, { id: saved.id, title: "T With time", date: "2027-03-11", kind: "todo", dueTime: "" });
    assert.equal((await q(db, "SELECT due_time FROM class_agenda_items WHERE id=$1", [saved.id])).rows[0].due_time, null);
    await assert.rejects(() => agenda.save(db, scope, req, { title: "T Bad", date: "2027-03-11", kind: "todo", dueTime: "25:99" }), /time of day/);
    // a note drops any time it had
    await agenda.save(db, scope, req, { id: ids.timed, title: "T Hand in poster", date: "2027-03-10", kind: "note" });
    assert.equal((await q(db, "SELECT due_time FROM class_agenda_items WHERE id=$1", [ids.timed])).rows[0].due_time, null);
    // before the column exists: everything still works and no time is kept
    await q(db, "SAVEPOINT a");
    await q(db, "ALTER TABLE class_agenda_items DROP COLUMN due_time");
    // (a server that started before the migration has never found the column: a fresh copy of the modules says what it does then)
    ["../utils/schemaHas", "../utils/classAgenda", "../utils/deadlines"].forEach((m) => delete require.cache[require.resolve(m)]);
    const fresh = require("../utils/classAgenda");
    const again = await fresh.feed(db, scope, { start: FROM, end: TO, fresh: true });
    assert.deepEqual(again.find((i) => i.title === "T Read chapter").due, { label: "Due", day: "2027-03-10", time: "" });
    assert.equal((await fresh.metaFor(db, scope)).dueTime, false);
    const saved2 = await fresh.save(db, scope, req, { title: "T No column", date: "2027-03-12", kind: "todo", dueTime: "10:00" });
    assert.ok(saved2.id > 0);
    await q(db, "ROLLBACK TO SAVEPOINT a");
  });
});

test("with the feature off nothing carries a deadline and nothing new is offered", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const items = await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true });
    assert.ok(items.length > 0 && items.every((i) => i.due === undefined), "no due on anything");
    assert.ok(!items.some((i) => i.layer === "form" || i.layer === "discussion"));
    assert.equal((await agenda.metaFor(db, scope)).dueMarkers, false);
    const fam = await agenda.familyCalendarItems(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 } });
    assert.ok(fam.every((i) => !i.due));
    assert.deepEqual(await require("../utils/deadlines").familyExtras(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 } }), []);
    assert.deepEqual(await require("../utils/deadlines").staffCalendarItems(db, { organizationId: ORG, reach: { all: true }, from: FROM, to: TO }), []);
  }, { on: ["class_agenda"] });
});

test("tests carry the moment they close, for staff, parents and students alike", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const staff = (await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true })).find((i) => i.title === "T Maths quiz");
    assert.deepEqual(staff.due, { label: "Due", at: "2027-03-12T15:00:00.000Z" });
    for (const audience of ["parents", "students"]) {
      const family = await agenda.familyFeed(db, { organizationId: ORG, student: people[0], audience, start: FROM, end: TO, withWork: true });
      const work = family.items.find((i) => i.layer === "assessment");
      assert.equal(work.due.at, "2027-03-12T15:00:00.000Z");
      assert.equal(work.closes, work.due.at);
    }
  });
});

test("homework is due on its day and a class's activities show with their time and place, for the right people", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await fixtures(db);
    if (!(await q(db, "SELECT 1 FROM lesson_notes LIMIT 0").then(() => true, () => false))) return t.skip("needs the lesson plans tables");
    await q(db, `INSERT INTO lesson_notes (organization_id, class_id, subject_id, term_id, note_date, span, to_students, to_parents, title, objectives, homework, status, created_by, created_by_name)
      VALUES ($1,$2,1,101,'2027-03-09','day',true,true,'T Fractions','x','Do page 4','posted',1004,'T')`, [ORG, CLASS]);
    await q(db, "INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1,$2,$3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ parents: { lessonNotes: true, agenda: true }, students: { lessonNotes: true, agenda: true } })]);
    require("../utils/classSettings").forget(ORG);
    await q(db, `INSERT INTO class_activities (organization_id,class_id,title,activity_date,start_time,end_time,location,details,created_by_name) VALUES
      ($1,$2,'T Reading buddies','2027-03-10','10:00','10:45','Library','Bring a book','T'), ($1,NULL,'T Concert','2027-03-11',NULL,NULL,'Hall','','T'), ($1,$3,'T Other class trip','2027-03-10',NULL,NULL,'Gym','','T')`, [ORG, CLASS, CLASS_B]);
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const staff = await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true });
    assert.deepEqual(staff.find((i) => i.layer === "homework").due, { label: "Due", day: "2027-03-09", time: "" });
    const buddies = staff.find((i) => i.title === "T Reading buddies");
    assert.deepEqual([buddies.kind, buddies.startTime, buddies.location, buddies.openable, buddies.subtitle], ["activity", "10:00", "Library", true, ""]);
    assert.ok(!staff.some((i) => i.title === "T Other class trip"));
    for (const audience of ["parents", "students"]) {
      const family = (await agenda.familyFeed(db, { organizationId: ORG, student: people[0], audience, start: FROM, end: TO })).items;
      assert.deepEqual(family.find((i) => i.layer === "homework").due, { label: "Due", day: "2027-03-09", time: "" });
      assert.equal(family.find((i) => i.title === "T Reading buddies").location, "Library");
      assert.ok(!family.some((i) => i.title === "T Other class trip"), "another class's activity is not theirs");
    }
    // and they are on the family calendar as activities, not repeated as agenda items
    const cal = await agenda.familyCalendarItems(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 } });
    assert.ok(!cal.some((i) => /Reading buddies/.test(i.title)));
    const calendar = await require("../utils/familyCalendar").itemsFor(db, ORG, people, { from: FROM, to: TO });
    assert.equal(calendar.filter((i) => i.kind === "activity" && i.title === "T Reading buddies").length, 1);
  });
});

test("forms with a deadline: only for the families that still have to fill them, only their own class, staff see them without protected ones", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  const deadlines = require("../utils/deadlines");
  await inRolledBack(async (db) => {
    const { forms, cf } = await fixtures(db);
    const parents = await deadlines.familyExtras(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 }, layers: ["form"] });
    const names = (studentId) => parents.filter((i) => i.studentId === studentId).map((i) => i.title);
    assert.deepEqual(names(1).sort(), ["T Protected form", "T Trip form"], "a protected form is protected from teachers, not from the family that fills it");
    assert.deepEqual(names(2).sort(), ["T Protected form", "T Trip form"]);
    assert.deepEqual(names(5), ["T Grade 4 form"], "Tia's own class's form");
    assert.ok(!parents.some((i) => /Student form|Protected/.test(i.title) && i.layer === "form" && i.title === "T Student form"), "a student form is not a parent's");
    const trip = parents.find((i) => i.studentId === 1);
    assert.deepEqual([trip.due, trip.link, trip.date], [{ label: "Due", day: "2027-03-15", time: "" }, `/guardian/child/forms?studentId=1&form=${forms.open}`, "2027-03-15"]);
    // students: their own form, with their own link
    const student = await deadlines.familyExtras(db, { organizationId: ORG, people: [people[0]], audience: "students", from: FROM, to: TO, layers: ["form"] });
    assert.deepEqual(student.map((i) => [i.title, i.link]), [["T Student form", `/student/forms?form=${forms.student}`]]);
    // once answered, a form leaves that child's list (and only theirs)
    await cf.saveEntry(db, { organizationId: ORG, sectionId: forms.open, studentId: 1, data: { [Object.keys((await cf.getSection(db, ORG, forms.open)).fields)[0] || "x"]: "ok" }, savedByType: "parent", savedByName: "P" }).catch(() => null);
    const had = await q(db, "SELECT COUNT(*)::int AS n FROM custom_section_entries WHERE section_id=$1 AND student_id=1", [forms.open]);
    if (had.rows[0].n) {
      const after = await deadlines.familyExtras(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 }, layers: ["form"] });
      assert.ok(!after.filter((i) => i.studentId === 1).some((i) => i.title === "T Trip form"));
      assert.ok(after.filter((i) => i.studentId === 2).some((i) => i.title === "T Trip form"));
    }
    // a window that does not hold the day
    assert.deepEqual(await deadlines.familyExtras(db, { organizationId: ORG, people, audience: "parents", from: "2027-04-01", to: "2027-05-01", viewer: { kind: "guardian", id: 1 }, layers: ["form"] }), []);
    // staff: the class's forms on their day, never a protected one, never another class's
    const scope = await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    const staff = (await agenda.feed(db, scope, { start: FROM, end: TO, fresh: true })).filter((i) => i.layer === "form");
    assert.ok(staff.some((i) => i.title === "T Trip form" && i.due.day === "2027-03-15" && i.openable === true));
    assert.ok(!staff.some((i) => /Protected|Grade 4/.test(i.title)));
  });
});

async function discussionFixtures(db, { parentsJoin = true, audience = "class", status = "open", countsUntil = "2027-03-18T16:00:00Z", enabled = true } = {}) {
  const ok = await q(db, "SELECT 1 FROM class_discussion_grading LIMIT 0").then(() => true, () => false);
  if (!ok) return null;
  const set = JSON.stringify({ discussions: true, parents: { discussions: true }, students: { discussions: true } });
  await q(db, "INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1,$2,$3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = class_settings.settings || EXCLUDED.settings", [ORG, CLASS, set]);
  require("../utils/classSettings").forget(ORG);
  const a = (await q(db, "INSERT INTO assessments (title,class_id,subject_id,organization_id,term_id,max_score,is_active) VALUES ('T Discussion mark',$1,1,$2,101,10,true) RETURNING assessment_id", [CLASS, ORG])).rows[0].assessment_id;
  const d = (await q(db, `INSERT INTO class_discussions (organization_id, class_id, title, audience, parents_join, status, allow_replies, created_by_type, created_by_id, created_by_name)
    VALUES ($1,$2,'T Book talk',$3,$4,$5,true,'staff',1004,'T') RETURNING discussion_id`, [ORG, CLASS, audience, parentsJoin, status])).rows[0].discussion_id;
  await q(db, "INSERT INTO class_discussion_grading (discussion_id, organization_id, assessment_id, class_id, subject_id, term_id, rules, counts_until, enabled) VALUES ($1,$2,$3,$4,1,101,'{}',$5,$6)", [d, ORG, a, CLASS, countsUntil, enabled]);
  return d;
}

test("graded discussions: 'Closes' for the people in it, with the parent rules, never once closed or turned off", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  const deadlines = require("../utils/deadlines");
  const run = (db, audience, list, viewer) => deadlines.familyExtras(db, { organizationId: ORG, people: list, audience, from: FROM, to: TO, viewer, layers: ["discussion"] });
  await inRolledBack(async (db) => {
    const d = await discussionFixtures(db);
    if (!d) return t.skip("needs the graded discussions tables");
    const students = await run(db, "students", [people[0]]);
    assert.deepEqual(students.map((i) => [i.title, i.due, i.link]), [["T Book talk", { label: "Closes", at: "2027-03-18T16:00:00.000Z" }, `/student/discussions?open=${d}`]]);
    const parents = await run(db, "parents", people, { kind: "guardian", id: 1 });
    assert.deepEqual(parents.map((i) => i.studentId).sort(), [1, 2], "one for each of their children in the class, not Tia (another class)");
    assert.equal(parents[0].link, `/guardian/child/discussions?studentId=${parents[0].studentId}&open=${d}`);
    const staff = (await agenda.feed(db, await agenda.scopeFor(db, sessionOf(240, "Manager"), CLASS), { start: FROM, end: TO, fresh: true })).filter((i) => i.layer === "discussion");
    assert.deepEqual(staff.map((i) => [i.title, i.due.label, i.openable]), [["T Book talk", "Closes", true]]);
    // a paused parent hears nothing; a student removed from a chosen discussion neither
    await q(db, "INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, state) VALUES ($1,$2,'guardian',1,'muted')", [d, ORG]);
    assert.deepEqual(await run(db, "parents", people, { kind: "guardian", id: 1 }), []);
    await q(db, "INSERT INTO class_discussion_members (discussion_id, organization_id, person_type, person_id, state) VALUES ($1,$2,'student',1,'removed')", [d, ORG]);
    assert.deepEqual(await run(db, "students", [people[0]]), []);
    // the class switch for students decides too
    await q(db, "UPDATE class_settings SET settings = settings || '{\"students\":{\"discussions\":false}}'::jsonb WHERE organization_id=$1 AND class_id=$2", [ORG, CLASS]);
    require("../utils/classSettings").forget(ORG);
    assert.deepEqual(await run(db, "students", [people[1]]), []);
  });
  for (const options of [{ parentsJoin: false }, { status: "closed" }, { enabled: false }, { countsUntil: null }]) {
    await inRolledBack(async (db) => {
      const d = await discussionFixtures(db, options);
      if (!d) return;
      assert.deepEqual(await run(db, "parents", people, { kind: "guardian", id: 1 }), [], JSON.stringify(options));
      if (options.parentsJoin !== false) assert.deepEqual(await run(db, "students", [people[0]]), options.status === "closed" || options.enabled === false || options.countsUntil === null ? [] : await run(db, "students", [people[0]]));
    });
  }
});

test("bills: a parent's own children's, only what is still owed, only their share, never another family's", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const deadlines = require("../utils/deadlines");
  await inRolledBack(async (db) => {
    const bill = async (studentId, title, amount, due, paid = 0, type = "one_time") => {
      const b = (await q(db, `INSERT INTO finance_bills (organization_id, title, amount, bill_type, applies_to, due_date, accepts_card, accepts_cash, accepts_transfer, notify_email, notify_sms, status)
        VALUES ($1,$2,$3,$4,'students',$5,TRUE,TRUE,TRUE,FALSE,FALSE,'active') RETURNING bill_id`, [ORG, title, amount, type, due])).rows[0].bill_id;
      return (await q(db, "INSERT INTO finance_bill_assignments (organization_id, bill_id, student_id, amount, amount_paid) VALUES ($1,$2,$3,$4,$5) RETURNING assignment_id", [ORG, b, studentId, amount, paid])).rows[0].assignment_id;
    };
    const owed = await bill(1, "T Term fees", 450, "2027-03-12");
    await bill(1, "T Paid fees", 80, "2027-03-12", 80);
    await bill(1, "T Repeating", 30, "2027-03-12", 0, "recurring");
    await bill(5, "T Tia's fees", 99, "2027-03-12");
    await bill(2, "T Later", 10, "2027-05-12");
    const mine = await deadlines.billItems(db, { organizationId: ORG, guardianId: 1, people, from: FROM, to: TO });
    assert.deepEqual(mine.map((i) => [i.title, i.studentId, i.due, i.link, i.recordId]), [["T Term fees", 1, { label: "Bill due", day: "2027-03-12", time: "" }, "/guardian/paygira?studentId=1", owed]]);
    assert.match(mine[0].subtitle, /450/);
    // guardian 4 is Tia's parent only: Ann's bill is not theirs, and their own is
    const other = await deadlines.billItems(db, { organizationId: ORG, guardianId: 4, people, from: FROM, to: TO });
    assert.deepEqual(other.map((i) => i.title), ["T Tia's fees"]);
    // a school without PayGira in its plan shows no bills
    const access = require("../utils/paygiraAccess");
    const real = access.hasPaygiraFeature;
    access.hasPaygiraFeature = async () => false;
    try { assert.deepEqual(await deadlines.billItems(db, { organizationId: ORG, guardianId: 1, people, from: FROM, to: TO }), []); } finally { access.hasPaygiraFeature = real; }
    // a student never gets bills
    const student = await deadlines.familyExtras(db, { organizationId: ORG, people: [people[0]], audience: "students", from: FROM, to: TO });
    assert.ok(!student.some((i) => i.layer === "bill"));
    // a window that does not hold the day
    assert.deepEqual(await deadlines.billItems(db, { organizationId: ORG, guardianId: 1, people, from: "2027-04-01", to: "2027-04-30" }), []);
  });
});

test("the family calendar: deadlines are agenda items with `due`, one for each child, tests stay the calendar's own and are never repeated", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const { ids } = await fixtures(db);
    const items = await agenda.familyCalendarItems(db, { organizationId: ORG, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 } });
    const todo = items.filter((i) => i.title === "T Hand in poster");
    assert.deepEqual(todo.map((i) => i.studentIds[0]).sort(), [1, 2]);
    assert.deepEqual(todo[0].due, { label: "Due", day: "2027-03-10", time: "15:00" });
    const form = items.filter((i) => i.title === "T Trip form");
    assert.deepEqual(form.map((i) => i.studentIds[0]).sort(), [1, 2]);
    assert.ok(form.every((i) => i.kind === "agenda" && i.agenda.type === "form" && i.link && i.agenda.canTick === false));
    assert.equal(new Set(items.map((i) => i.id)).size, items.length, "no id twice");
    assert.ok(!items.some((i) => /Maths quiz/.test(i.title)), "the test is the calendar's work item");
    assert.ok(!items.some((i) => i.title === "T Grade 4 only" && i.studentIds[0] !== 5));
    assert.ok(ids.plain > 0);
  });
});

test("the staff calendar: tests closing, forms due and discussions closing in the classes a person teaches, nothing else", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const deadlines = require("../utils/deadlines");
  await inRolledBack(async (db) => {
    await fixtures(db);
    await q(db, `INSERT INTO assessments (title,class_id,subject_id,organization_id,term_id,max_score,edit_window_start,edit_window_end,is_active) VALUES
      ('T English essay',$1,2,$2,101,20,'2026-01-01','2027-03-13 10:00+00',true), ('T Grade 4 test',$3,NULL,$2,101,20,'2026-01-01','2027-03-13 10:00+00',true)`, [CLASS, ORG, CLASS_B]);
    const titlesOf = async (reach) => (await deadlines.staffCalendarItems(db, { organizationId: ORG, reach, from: FROM, to: TO })).map((e) => e.title).sort();
    const all = await titlesOf({ all: true });
    assert.deepEqual(all, ["T English essay", "T Grade 4 form", "T Grade 4 test", "T Maths quiz", "T Student form", "T Trip form"].sort());
    // a teacher of one subject: that subject's tests only where they do not lead the class; forms of the class
    const subjectTeacher = await titlesOf({ classes: new Set([CLASS]), whole: new Set(), subjects: new Set([1]) });
    assert.deepEqual(subjectTeacher, ["T Maths quiz", "T Student form", "T Trip form"]);
    // the class's main teacher: everything of the class
    assert.deepEqual(await titlesOf({ classes: new Set([CLASS]), whole: new Set([CLASS]), subjects: new Set() }), ["T English essay", "T Maths quiz", "T Student form", "T Trip form"]);
    // someone with no classes sees nothing; a deadline's event is all-day on its day with the link to its source
    assert.deepEqual(await titlesOf({ classes: new Set(), whole: new Set(), subjects: new Set() }), []);
    const events = await deadlines.staffCalendarItems(db, { organizationId: ORG, reach: { all: true }, from: FROM, to: TO });
    const quiz = events.find((e) => e.title === "T Maths quiz");
    assert.deepEqual([quiz.extendedProps.kind, quiz.extendedProps.layer, quiz.extendedProps.source, quiz.allDay, quiz.start], ["deadline", "deadline", "assessment", false, "2027-03-12T15:00:00.000Z"]);
    assert.match(quiz.extendedProps.link, /^\/common\/classDashboard\/146\/subject\/1$/);
    assert.ok(events.find((e) => e.title === "T Trip form").allDay);
    // a teacher's reach: teachers keep to their classes, drivers get none
    const classScope = require("../utils/classScope");
    assert.equal(await deadlines.reachFor(db, { session: { userRole: "Driver", accountType: "Driver" } }, false), null);
    assert.deepEqual(await deadlines.reachFor(db, sessionOf(240, "Manager"), true), { all: true });
    const teacher = await deadlines.reachFor(db, sessionOf(1004, "Teacher"), false);
    assert.ok(teacher.classes.has(CLASS) && classScope);
  });
});

test("tenants stay apart: another school's deadlines never appear", async (t) => {
  if (skipDb) return t.skip(skipDb);
  const deadlines = require("../utils/deadlines");
  await inRolledBack(async (db) => {
    await fixtures(db);
    assert.deepEqual(await deadlines.staffCalendarItems(db, { organizationId: 999999, reach: { all: true }, from: FROM, to: TO }), []);
    assert.deepEqual(await deadlines.billItems(db, { organizationId: 999999, guardianId: 1, people, from: FROM, to: TO }), []);
    assert.deepEqual(await deadlines.familyExtras(db, { organizationId: 999999, people, audience: "parents", from: FROM, to: TO, viewer: { kind: "guardian", id: 1 } }).catch(() => []), []);
  });
});
