// The Create pop-up's Activity tab (feature unified_create): one activity for several classes or the whole school, saved in
// one transaction, with a notice and a reminder for each family once. The database tests run on the local test database
// inside a transaction that is always rolled back; they need database/migrations/2027-02-28_activity_batch_key.sql there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ---- wiring (no database) -------------------------------------------------------------------

test("the feature starts on the sandbox only, Mira's map places it, and the migration is additive and safe to repeat", () => {
  assert.match(read("utils/shards/features.js"), /unified_create: \{ label: "[^"]+", access: "everyone" \}/);
  assert.ok(read("mira/coverage.json").includes('"unified_create"'));
  const sql = read("database/migrations/2027-02-28_activity_batch_key.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS batch_key TEXT/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS/);
  assert.ok(!/DROP |DELETE |UPDATE /i.test(sql.replace(/--.*$/gm, "")), "nothing destructive");
});

test("the dashboard, the calendar, the class Agenda's list and Management load the one pop-up only with the feature on", () => {
  [["views/common/calendar.ejs", "createDialog.js"], ["views/common/orgDashboard.ejs", "createDialog.js"],
    ["views/common/classDashboard.ejs", "createDialog.js"], ["views/common/manageEventsAnnouncements.ejs", "createDialog.js"]].forEach(([file, script]) => {
    const view = read(file);
    const at = view.indexOf(script);
    assert.ok(at > 0, `${file} loads ${script}`);
    assert.match(view.slice(Math.max(0, at - 260), at), /featureOn\('unified_create'\)|_createOn/, `${file} gates it`);
  });
  // Workspace.open hands over to it; the old dialog stays for schools without the feature.
  assert.match(read("public/js/workspace.js"), /window\.ManagiraCreate && !opts\.classic\) return window\.ManagiraCreate\.open\(opts\)/);
  assert.match(read("public/js/activities.js"), /if \(window\.ManagiraCreate\) \{/);
});

test("the pop-up shows only the tabs a person may use, remembers the last one, and keeps the server's limit", () => {
  const js = read("public/js/createDialog.js");
  assert.match(js, /\{ key: 'event', label: personalOnly \? 'My event' : 'Event', on: true \}/);
  assert.match(js, /\{ key: 'announcement', label: 'Announcement', on: canAnnounce \}/);
  assert.match(js, /\{ key: 'activity', label: 'Activity', on: canActivity \}/);
  assert.match(js, /\{ key: 'task', label: 'Task', on: canTask \}/);
  assert.match(js, /'mg:create-tab:'/);
  assert.match(js, /try \{ window\.localStorage\.setItem/);
  const limit = /var MAX_CLASSES = (\d+);/.exec(js)[1];
  assert.equal(Number(limit), require("../utils/classActivities").MAX_CLASSES);
  // under the app header, never over it
  assert.match(js, /getElementById\('top-header'\)/);
  // every name a person typed goes through esc() or textContent
  assert.ok(!/\.innerHTML\s*=\s*[^;]*\b(item|ac|ev)\.(title|details|location)\b/.test(js.replace(/esc\([^)]*\)/g, "")), "no raw title or note in markup");
});

test("the calendar and dashboard pass the right permissions to the pop-up", () => {
  const cal = read("public/js/calendarPage.js");
  assert.match(cal, /canEvent: canPublish, canAnnounce: root\.dataset\.canAnnounce === '1', canActivity: root\.dataset\.canActivity === '1'/);
  const controller = read("controllers/workspaceController.js");
  assert.match(controller, /canAnnounce: can\(res, "events_announcements"\)/);
  assert.match(controller, /canActivity: await isOrgMember\(db, req\) && await require\("\.\/activitiesController"\)\.canAddAny/);
  const dash = read("views/common/orgDashboard.ejs");
  assert.match(dash, /const canEventFlag = <%= _perm\('events_events'\)/);
  assert.match(dash, /const canAnnounceFlag = <%= _perm\('events_announcements'\)/);
  // the endpoints and their permission checks are the ones that were there
  assert.match(controller, /need the Events permission/);
  assert.match(controller, /don't have permission to post announcements/);
});

// Noon of the day before `day` in the school's own time zone (reminders go out for the school's tomorrow, utils/schoolTime.js).
async function beforeDay(db, day) {
  const st = require("../utils/schoolTime");
  await st.entryFor(63, db);
  const previous = st.addDays(day, -1);
  return new Date(st.startOfDay(63, previous).getTime() + 12 * 3600 * 1000);
}

// ---- the data (local database, rolled back) ------------------------------------------------

const ORG = 63;
const CLASS_A = 146; // Grade 3 (teacher.local, user 1004, leads it)
const CLASS_B = 147; // Grade 4
const CLASS_C = 148; // Grade 5

let skip = local ? false : "needs the local test database (:55432)";
async function columnThere() {
  if (!local) return false;
  const pool = new Pool({ connectionString: url, max: 1 });
  try { await pool.query("SELECT batch_key FROM class_activities LIMIT 0"); return true; } catch (_e) { return false; } finally { await pool.end(); }
}
const ready = columnThere().then((ok) => { if (local && !ok) skip = "needs 2027-02-28_activity_batch_key.sql on the local test database"; });

// One connection in a transaction that is rolled back; db.connect() gives back the same connection and turns BEGIN / COMMIT / ROLLBACK
// into savepoints, so the code under test keeps its own transaction logic.
async function inRolledBack(work) {
  await ready;
  const pool = new Pool({ connectionString: url, max: 2 });
  const client = await pool.connect();
  const acts = require("../utils/classActivities");
  const db = {
    query: (text, params) => client.query(text, params),
    connect: async () => ({
      query: (text, params) => {
        if (text === "BEGIN") return client.query("SAVEPOINT batch_work");
        if (text === "COMMIT") return client.query("RELEASE SAVEPOINT batch_work");
        if (text === "ROLLBACK") return client.query("ROLLBACK TO SAVEPOINT batch_work");
        return client.query(text, params);
      },
      release: () => {},
    }),
  };
  // Nothing syncs to Google or Outlook from a test, and background notices settle before the rollback.
  const workspace = require("../controllers/workspaceController");
  const realSync = workspace.scheduleOrgSync;
  workspace.scheduleOrgSync = () => {};
  try {
    await client.query("BEGIN");
    await work(db, client, acts);
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally {
    workspace.scheduleOrgSync = realSync;
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

const actor = { userId: 240, name: "Test Manager" };
const activity = (extra = {}) => ({ title: "T Museum trip", date: "2027-04-10", endDate: null, startTime: null, endTime: null, location: "Museum", details: null, remind: false, ...extra });
const rowsOf = async (db, title = "T Museum trip") => (await db.query("SELECT activity_id, class_id, batch_key FROM class_activities WHERE organization_id = $1 AND title = $2 ORDER BY class_id NULLS FIRST", [ORG, title])).rows;

test("several classes: one row each, one batch, all in one save", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const made = await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B, CLASS_C], activity());
    const rows = await rowsOf(db);
    assert.deepEqual(rows.map((r) => r.class_id), [CLASS_A, CLASS_B, CLASS_C]);
    assert.equal(new Set(rows.map((r) => r.batch_key)).size, 1);
    assert.ok(rows[0].batch_key && rows[0].batch_key === made.batchKey);
    assert.equal(made.ids.length, 3);
    // listed as one item that names its classes
    const grouped = acts.groupBatches(await acts.listActivities(db, ORG, { from: "2027-04-01", to: "2027-05-01" })).filter((a) => a.title === "T Museum trip");
    assert.equal(grouped.length, 1);
    assert.deepEqual(grouped[0].classIds.slice().sort(), [CLASS_A, CLASS_B, CLASS_C].sort());
    assert.equal(grouped[0].ids.length, 3);
  });
});

test("one class is a plain row with no batch key; a class twice counts once", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_A], activity({ title: "T One class" }));
    const rows = await rowsOf(db, "T One class");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].batch_key, null);
  });
});

test("the whole school is one row for everyone", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const made = await acts.saveActivityBatch(db, ORG, actor, [], activity({ title: "T School picnic" }));
    const rows = await rowsOf(db, "T School picnic");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].class_id, null);
    assert.equal(made.ids.length, 1);
  });
});

test("a class of another school is refused and nothing is written", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const other = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Other school', 'x', 'x', $1, 'x') RETURNING organization_id", [`other-${Date.now()}@example.test`])).rows[0].organization_id;
    const foreign = (await db.query("INSERT INTO classes (class_name, organization_id) VALUES ('T Foreign', $1) RETURNING class_id", [other])).rows[0].class_id;
    await assert.rejects(() => acts.saveActivityBatch(db, ORG, actor, [CLASS_A, foreign], activity()), (e) => e instanceof acts.ActivityError && /isn't part of this school/.test(e.message));
    assert.equal((await rowsOf(db)).length, 0, "not even the valid class was saved");
    // a class that has been made obsolete is not offered either
    const old = (await db.query("INSERT INTO classes (class_name, organization_id, obsolete_at) VALUES ('T Old', $1, NOW()) RETURNING class_id", [ORG])).rows[0].class_id;
    await assert.rejects(() => acts.saveActivityBatch(db, ORG, actor, [CLASS_A, old], activity()), (e) => e instanceof acts.ActivityError);
    assert.equal((await rowsOf(db)).length, 0);
  });
});

test("more than 30 classes is refused before anything is written", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const ids = Array.from({ length: 31 }, (_v, i) => 1000 + i);
    await assert.rejects(() => acts.saveActivityBatch(db, ORG, actor, ids, activity()), (e) => e instanceof acts.ActivityError && /at most 30/.test(e.message));
    assert.equal((await rowsOf(db)).length, 0);
  });
});

test("a failure part-way leaves no activity behind (all or nothing)", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    // a date the database refuses stops the insert after the classes were checked
    await assert.rejects(() => acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B], activity({ date: "2027-02-31" })));
    assert.equal((await rowsOf(db)).length, 0);
    // and the connection is still usable: the next save works
    await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B], activity());
    assert.equal((await rowsOf(db)).length, 2);
  });
});

test("editing a group: shared details change everywhere, classes can be taken out and added, one transaction", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const made = await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B], activity());
    const group = await acts.groupOf(db, ORG, made.ids[0]);
    assert.equal(group.length, 2);
    await acts.saveActivityGroup(db, ORG, actor, group, [CLASS_B, CLASS_C], activity({ title: "T Museum trip", location: "New place", date: "2027-04-12" }));
    const rows = (await db.query("SELECT class_id, location, to_char(activity_date,'YYYY-MM-DD') AS day, batch_key FROM class_activities WHERE organization_id = $1 AND title = 'T Museum trip' ORDER BY class_id", [ORG])).rows;
    assert.deepEqual(rows.map((r) => r.class_id), [CLASS_B, CLASS_C]);
    assert.ok(rows.every((r) => r.location === "New place" && r.day === "2027-04-12" && r.batch_key === made.batchKey));
    // a class that isn't this school's stops the whole edit
    const again = await acts.groupOf(db, ORG, made.ids[1]);
    await assert.rejects(() => acts.saveActivityGroup(db, ORG, actor, again, [CLASS_B, 99999999], activity({ location: "Nope" })), (e) => e instanceof acts.ActivityError);
    const after = (await db.query("SELECT DISTINCT location FROM class_activities WHERE organization_id = $1 AND title = 'T Museum trip'", [ORG])).rows;
    assert.deepEqual(after.map((r) => r.location), ["New place"]);
    // deleting removes every row made together
    const firstId = (await rowsOf(db))[0].activity_id;
    const current = await acts.groupOf(db, ORG, firstId);
    await acts.deleteActivityGroup(db, ORG, current.map((r) => r.id));
    assert.equal((await rowsOf(db)).length, 0);
  });
});

test("a family with children in several chosen classes gets one notice", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    // Pat (guardian 1) has three children in Grade 3: add Tia, who is in Grade 4
    await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES (1, 5) ON CONFLICT DO NOTHING");
    const title = `T Notice ${Date.now()}`;
    await acts.tellFamilies(db, ORG, [CLASS_A, CLASS_B], activity({ title }));
    const bells = (await db.query("SELECT recipient_id, COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND type = 'class_activity' AND title = $2 GROUP BY recipient_id", [ORG, `New activity: ${title}`])).rows;
    assert.ok(bells.length >= 2, "families of both classes are told");
    assert.ok(bells.every((r) => r.n === 1), "each family once: " + JSON.stringify(bells));
    assert.equal(bells.find((r) => Number(r.recipient_id) === 1).n, 1);
    // the save itself does the same (the notice runs in the background after the transaction)
    const second = `T Notice two ${Date.now()}`;
    await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B], activity({ title: second }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const again = (await db.query("SELECT recipient_id, COUNT(*)::int AS n FROM notifications WHERE organization_id = $1 AND type = 'class_activity' AND title = $2 GROUP BY recipient_id", [ORG, `New activity: ${second}`])).rows;
    assert.ok(again.length >= 2 && again.every((r) => r.n === 1), "one notice each after a save: " + JSON.stringify(again));
  });
});

test("the reminder email is one for a family, naming each child, across the classes made together", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES (1, 5) ON CONFLICT DO NOTHING");
    const title = `T Remind ${Date.now()}`;
    await acts.saveActivityBatch(db, ORG, actor, [CLASS_A, CLASS_B], activity({ title, date: "2027-04-20", remind: true }));
    const helper = require("../utils/emailHelper");
    const sent = [];
    const original = helper.sendEmailInBackground;
    helper.sendEmailInBackground = (message) => { sent.push(message); };
    try {
      const result = await acts.sendActivityReminders(db, { today: await beforeDay(db, "2027-04-20") });
      assert.ok(result.activities >= 1);
    } finally { helper.sendEmailInBackground = original; }
    const mine = sent.filter((m) => /pat\.local@gmail\.com/i.test(m.to) && String(m.subject).includes(title.slice(0, 20)));
    assert.equal(mine.length, 1, "Pat gets one email, not one per class");
    assert.match(mine[0].html, /Ann/);
    assert.match(mine[0].html, /Tia/);
    // and it is claimed once: a second run sends nothing for it
    sent.length = 0;
    helper.sendEmailInBackground = (message) => { sent.push(message); };
    try { await acts.sendActivityReminders(db, { today: await beforeDay(db, "2027-04-20") }); } finally { helper.sendEmailInBackground = original; }
    assert.equal(sent.filter((m) => String(m.subject).includes(title.slice(0, 20))).length, 0);
  });
});

// ---- the controller: who may put an activity where -----------------------------------------

function response() {
  return { statusCode: 200, body: null, locals: { userPermissions: [] }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
const request = (userId, role, body) => ({ body, query: {}, params: {}, session: { userId, user: { user_id: userId }, userRole: role, accountType: role, organizationId: ORG, firstName: "T", lastName: String(userId) } });

test("a teacher adds only to the classes they are assigned to; managers anywhere; nothing is half saved", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const controller = require("../controllers/activitiesController");
    const save = async (req, res) => { await controller.save(req, res, db); return res; };
    const base = { title: "T Scope", date: "2027-04-14" };

    let res = await save(request(1004, "Teacher", { ...base, classIds: [CLASS_B] }), response());
    assert.equal(res.statusCode, 403, "another class refused");
    res = await save(request(1004, "Teacher", { ...base, classIds: [CLASS_A, CLASS_B] }), response());
    assert.equal(res.statusCode, 403, "a mix refused");
    res = await save(request(1004, "Teacher", { ...base, wholeSchool: true }), response());
    assert.equal(res.statusCode, 403, "the whole school refused");
    assert.match(res.body.message, /run the school/);
    res = await save(request(1004, "Teacher", { ...base, classIds: [] }), response());
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /Choose who the activity is for/);
    assert.equal((await rowsOf(db, "T Scope")).length, 0, "nothing was written by the refusals");

    res = await save(request(1004, "Teacher", { ...base, classIds: [CLASS_A] }), response());
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ids.length, 1);

    // a driver is linked to classes for the bus, not for teaching
    res = await save(request(1004, "Driver", { ...base, classIds: [CLASS_A] }), response());
    assert.equal(res.statusCode, 403, "a driver adds nothing");

    // ids must be plain numbers
    res = await save(request(240, "Manager", { ...base, classIds: ["0x9"] }), response());
    assert.equal(res.statusCode, 400);
    res = await save(request(240, "Manager", { ...base, classIds: [CLASS_A, 99999999] }), response());
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /isn't part of this school/);
    res = await save(request(240, "Manager", { ...base, wholeSchool: true, classIds: [CLASS_A] }), response());
    assert.equal(res.statusCode, 400);
    res = await save(request(240, "Manager", { ...base, classIds: Array.from({ length: 31 }, (_v, i) => i + 1) }), response());
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /at most 30/);
    assert.equal((await rowsOf(db, "T Scope")).length, 1, "still only the teacher's own");

    res = await save(request(240, "Manager", { ...base, title: "T Scope all", classIds: [CLASS_A, CLASS_B] }), response());
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.count, 2);
    res = await save(request(240, "Manager", { ...base, title: "T Scope school", wholeSchool: true }), response());
    assert.equal(res.statusCode, 200);

    // a teacher cannot change or delete an activity that also covers classes that aren't theirs
    const group = (await rowsOf(db, "T Scope all"))[0].activity_id;
    res = await save(request(1004, "Teacher", { ...base, title: "T Scope all", id: group, classIds: [CLASS_A] }), response());
    assert.equal(res.statusCode, 403);
    assert.match(res.body.message, /aren't yours/);
    res = response();
    await controller.remove({ ...request(1004, "Teacher", {}), params: { id: String(group) } }, res, db);
    assert.equal(res.statusCode, 403);
    assert.equal((await rowsOf(db, "T Scope all")).length, 2, "still both");
    res = response();
    await controller.remove({ ...request(240, "Manager", {}), params: { id: String(group) } }, res, db);
    assert.equal(res.statusCode, 200);
    assert.equal((await rowsOf(db, "T Scope all")).length, 0, "a manager deletes it from every class");

    // where each person may add: the list the pop-up offers
    res = response();
    await controller.classes({ ...request(1004, "Teacher", {}) }, res, db);
    assert.equal(res.body.wholeSchool, false);
    assert.deepEqual(res.body.classes.map((c) => c.id), [CLASS_A]);
    res = response();
    await controller.classes({ ...request(240, "Manager", {}) }, res, db);
    assert.equal(res.body.wholeSchool, true);
    assert.ok(res.body.classes.length >= 3);
  });
});

test("activities of another school are never listed, changed or deleted", async (t) => {
  await ready;
  if (skip) return t.skip(skip);
  await inRolledBack(async (db, _client, acts) => {
    const other = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Other school', 'x', 'x', $1, 'x') RETURNING organization_id", [`other-${Date.now()}@example.test`])).rows[0].organization_id;
    const row = (await db.query("INSERT INTO class_activities (organization_id, class_id, title, activity_date, created_by_name) VALUES ($1, NULL, 'T Theirs', '2027-04-14', 'x') RETURNING activity_id", [other])).rows[0].activity_id;
    const controller = require("../controllers/activitiesController");
    let res = response();
    await controller.save(request(240, "Manager", { id: row, title: "Taken", date: "2027-04-14", classIds: [CLASS_A] }), res, db);
    assert.equal(res.statusCode, 404);
    res = response();
    await controller.remove({ ...request(240, "Manager", {}), params: { id: String(row) } }, res, db);
    assert.equal(res.statusCode, 404);
    assert.equal((await db.query("SELECT title FROM class_activities WHERE activity_id = $1", [row])).rows[0].title, "T Theirs");
    assert.equal((await acts.listActivities(db, ORG, { from: "2027-04-01", to: "2027-05-01" })).filter((a) => a.title === "T Theirs").length, 0);
  });
});
