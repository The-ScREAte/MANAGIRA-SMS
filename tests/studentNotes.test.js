// Student notes (feature student_notes): the text that is kept (what the editor may send and what survives), who may read, write and
// change a note, the optional note on the forms and the online application, and the wiring (feature, migration, tab, routes, card, search).
// The database tests run on the local test database inside a transaction that is always rolled back; they need
// database/migrations/2027-03-05_student_notes.sql to have run there (DB_CONNECTION_STRING at 127.0.0.1:55432).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const notes = require("../utils/studentNotes");

// ---- wiring (no database) -------------------------------------------------------------------

test("the feature starts on the sandbox only, and the module's contract is documented", () => {
  assert.match(read("utils/shards/features.js"), /student_notes: \{ label: "[^"]+", access: "selected" \}/);
  const head = read("utils/studentNotes.js").split("\n").slice(0, 32).join("\n");
  ["addNote(", "addNotes(", "listFor(", "cleanBody(", "migration", "admission", "managers"].forEach((word) => assert.ok(head.includes(word), word));
  ["addNote", "addNotes", "listFor", "countFor", "cleanBody", "plainOf", "textToHtml", "ready"].forEach((name) => assert.equal(typeof notes[name], "function", name));
});

test("the migration is safe to repeat, carries the school and changes no data", () => {
  const sql = read("database/migrations/2027-03-05_student_notes.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS student_notes/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS student_note_settings/);
  assert.match(sql, /organization_id INTEGER NOT NULL REFERENCES organizations\(organization_id\) ON DELETE CASCADE/);
  assert.match(sql, /student_id INTEGER NOT NULL REFERENCES students\(student_id\) ON DELETE CASCADE/);
  assert.match(sql, /source IN \('staff', 'form', 'admission', 'migration'\)/);
  assert.match(sql, /visibility IN \('staff', 'managers'\)/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS admission_note/);
  assert.ok(!/DROP |DELETE FROM|UPDATE /i.test(sql.replace(/--[^\n]*/g, "")), "no data change in a migration");
  (sql.match(/CREATE (UNIQUE )?INDEX [^I]/g) || []).forEach((line) => assert.fail(`an index that isn't IF NOT EXISTS: ${line}`));
});

test("the table needs no shard classification of its own: it carries organization_id", () => {
  const { classifyTable } = require("../utils/shards/schoolTables");
  assert.equal(classifyTable("student_notes", ["id", "organization_id", "student_id"]).kind, "school");
  assert.equal(classifyTable("student_note_settings", ["organization_id"]).kind, "school");
});

test("routes: the student page's door, JSON bodies, nothing changes on a GET, and the log never copies the words", () => {
  const routes = read("routes/studentNotesRoute.js");
  assert.match(routes, /const door = \[checkFeatureAccess, isAuthenticated, requirePermission\(PERMISSIONS\.MANAGE_STUDENTS\)\]/);
  assert.ok(!/router\.get\([^)]*(delete|pin|save)/.test(routes), "a change of data is never a GET");
  assert.match(routes, /notes\.sameStudent/, "a teacher or supervisor keeps to their own classes");
  assert.match(routes, /notes\.canChange\(req, row\)/, "only the author or a manager changes a note");
  assert.match(read("server.js"), /app\.use\("\/common\/student-notes", require\("\.\/routes\/studentNotesRoute"\)\)/);
  assert.match(read("utils/activityLog.js"), /"\/common\/student-notes"/);
});

test("the student page has a Notes tab for staff only, read when opened; the card, search and forms point at it", () => {
  const page = read("views/common/studentDetails.ejs");
  assert.match(page, /_isStaff && locals\.studentNotes[^%]*%><button[^>]*data-sd-tab="notes"/);
  assert.match(page, /include\('\.\.\/partials\/studentNotesTab'/);
  const tab = read("public/js/studentNotes.js");
  assert.match(tab, /window\.addEventListener\('sd:tab'/, "loaded when the tab is opened");
  assert.ok(!/innerHTML\s*=\s*[^;]*(n\.|note\.|data)/.test(tab.replace(/innerHTML = icon\([^;]*;/g, "")), "a note's words never go through innerHTML");
  assert.match(tab, /ManagiraRichNote\.render\(body, n\.bodyHtml\)/);
  assert.match(tab, /exactWidth: true, belowHeader: true/, "the drawer starts under the app header");
  assert.match(read("controllers/personCardController.js"), /label: notesCount \? `Notes \(\$\{notesCount\}\)` : "Notes"/);
  assert.match(read("utils/deepSearch.js"), /FROM student_notes n JOIN students s/);
  assert.match(read("utils/deepSearch.js"), /n\.visibility <> 'managers'/);
  assert.match(read("controllers/commonController.js"), /saveFromForm\(db, req, \{ studentId: Number\(studentId\), key: "new"/);
  assert.match(read("views/common/addStudent.ejs"), /noteKey: '__INDEX__'/);
  assert.match(read("views/common/editStudent.ejs"), /noteKey: 'new'/);
});

test("a top-level visit of the note form goes to the student's Notes tab", async () => {
  const workspaceOnly = require("../middleware/workspaceOnly");
  assert.ok(workspaceOnly.ruleFor("/common/student-notes/12/new"));
  assert.ok(workspaceOnly.ruleFor("/common/student-notes/12/34/edit"));
});

test("the online application asks for a note only when the school chose, as plain text, and shows it to the reviewer", () => {
  const ctl = read("controllers/commonController.js");
  assert.match(ctl, /admissionNoteOn: await require\("\.\.\/utils\/studentNotes"\)\.askedOnApplication/);
  assert.match(ctl, /applicationText\(body\.admissionNote\)/);
  assert.match(ctl, /UPDATE pending_students SET admission_note/);
  assert.match(ctl, /approveApplicationNote\(client/);
  assert.match(read("views/common/publicRegisterStudent.ejs"), /locals\.admissionNoteOn[\s\S]{0,400}name="admissionNote"[^>]*maxlength="5000"/);
  assert.match(read("views/common/admissionPending.ejs"), /Note from the family/);
  assert.match(read("views/common/admissionSettings.ejs"), /Ask families for a note on the online application/);
  assert.match(read("routes/commonRoute.js"), /"\/admissionSettings\/note"/);
});

// ---- the text that is kept, no database -----------------------------------------------------

test("a note keeps headings, bold, italic, underline, lists and web links, and nothing that runs", () => {
  const attacks = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<p onclick="alert(1)">x</p>',
    '<iframe src="//evil.test"></iframe>', '<style>*{display:none}</style>', '<svg onload=alert(1)>', '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>',
    '<a href="//evil.test/x">x</a>', '<object data="x"></object>', '<form action="//evil.test"><input></form>', '<a href="vbscript:x">x</a>',
    '<a href="JaVaScRiPt:alert(1)">x</a>', '<math><mtext></mtext></math>', '<p style="background:url(javascript:1)">x</p>',
  ];
  attacks.forEach((attack) => {
    const out = notes.cleanBody(`<p>Hello</p>${attack}`);
    assert.ok(!/<script|<img|<iframe|<style|<svg|<object|<form|<input|onerror|onclick|onload|javascript:|data:|vbscript:|href="\/\/|style=/i.test(out), `${attack} -> ${out}`);
    assert.ok(/Hello/.test(out));
  });
  const good = notes.cleanBody('<h1>Title</h1><p>One <strong>two</strong> <em>three</em> <u>four</u></p><ul><li>a</li></ul><ol><li>b</li></ol><a href="https://example.com/x" onclick="x()">link</a><a href="mailto:a@b.co">m</a>');
  assert.match(good, /<h3>Title<\/h3>/, "a big heading becomes the one heading size");
  assert.match(good, /<strong>two<\/strong>/);
  assert.match(good, /<em>three<\/em>/);
  assert.match(good, /<u>four<\/u>/);
  assert.match(good, /<ul><li>a<\/li><\/ul>/);
  assert.match(good, /<ol><li>b<\/li><\/ol>/);
  assert.match(good, /<a href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer nofollow">link<\/a>/);
  assert.ok(!/onclick/.test(good));
});

test("plain text from a family or an old system is escaped into paragraphs; the search copy has no tags", () => {
  const html = notes.textToHtml('Hello <b>there</b> & "friends"\nsecond line\n\nNew <script>alert(1)</script> paragraph');
  assert.equal(html, '<p>Hello &lt;b&gt;there&lt;/b&gt; &amp; &quot;friends&quot;<br>second line</p><p>New &lt;script&gt;alert(1)&lt;/script&gt; paragraph</p>');
  const cleaned = notes.cleanBody(html);
  assert.ok(!/<b>|<script/.test(cleaned) && /&lt;script&gt;/.test(cleaned), "cleaning escaped text keeps it text");
  assert.equal(notes.plainOf("<p>One</p><p>Two <strong>three</strong></p><ul><li>a</li><li>b</li></ul>"), "One Two three a b");
  assert.equal(notes.plainOf(notes.cleanBody(html)), 'Hello <b>there</b> & "friends" second line New <script>alert(1)</script> paragraph');
  assert.equal(notes.applicationText("x".repeat(6000)).length, 5000);
  assert.equal(notes.applicationText("  hi\u0000 there  "), "hi there");
});

test("an empty or too long note is refused before anything is saved", () => {
  assert.equal(notes.bodyOf({ bodyHtml: "<p> </p><p><br></p>" }), null);
  assert.equal(notes.bodyOf({ text: "   " }), null);
  const long = notes.bodyOf({ text: "a".repeat(notes.LIMITS.bodyText + 1) });
  assert.match(long.error, /too long/);
  assert.ok(notes.bodyOf({ bodyHtml: "<p>Fine</p>" }).html.includes("Fine"));
});

// ---- the database ------------------------------------------------------------------------------

async function withTransaction(fn) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}
const request = (role, userId, extra = {}) => ({ session: { organizationId: 63, userRole: role, accountType: role, userId, user: { user_id: userId, account_type: role, first_name: role, last_name: String(userId), ...(extra.user || {}) }, ...(extra.session || {}) } });

async function fixture(db) {
  const led = (await db.query("SELECT uc.user_id, uc.class_id FROM user_classes uc JOIN users u ON u.user_id = uc.user_id WHERE u.organization_id = 63 AND u.account_type = 'Teacher' AND uc.main = TRUE AND EXISTS (SELECT 1 FROM students s WHERE s.class_id = uc.class_id) ORDER BY uc.user_id LIMIT 1")).rows[0];
  const mine = (await db.query("SELECT student_id, class_id FROM students WHERE class_id = $1 AND organization_id = 63 ORDER BY student_id LIMIT 1", [led.class_id])).rows[0];
  const other = (await db.query("SELECT student_id, class_id FROM students WHERE organization_id = 63 AND class_id <> $1 AND class_id NOT IN (SELECT class_id FROM user_classes WHERE user_id = $2) ORDER BY student_id LIMIT 1", [led.class_id, led.user_id])).rows[0];
  const foreign = (await db.query("SELECT student_id FROM students WHERE organization_id <> 63 LIMIT 1")).rows[0];
  return { teacher: led.user_id, mine, other, foreign };
}

test("create, list order, pinned first, visibility, edited, batch and counts", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    assert.equal(await notes.ready(db), true, "run the migration on the local database first");
    const { mine } = await fixture(db);
    const a = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "First", title: "  Meeting\n with the family ", createdBy: 240, createdByName: "Manager One", createdAt: "2027-01-01T10:00:00Z" });
    const b = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, bodyHtml: "<p>Second <script>x</script></p>", createdBy: 240, createdByName: "Manager One", createdAt: "2027-01-02T10:00:00Z" });
    const c = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, bodyHtml: "<p>Private</p>", visibility: "managers", createdBy: 240, createdAt: "2027-01-03T10:00:00Z" });
    assert.equal(a.title, "Meeting with the family", "a title is one tidy line");
    assert.ok(!/script/.test(b.bodyHtml), "cleaned on save");
    assert.equal(a.source, "staff");
    assert.equal(await notes.addNote(db, { orgId: 63, studentId: mine.student_id, bodyHtml: "<p> </p>" }), null, "an empty note isn't kept");

    // Newest first; a managers-only note only for managers and supervisors.
    const asManager = await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: true });
    assert.deepEqual(asManager.notes.map((n) => n.id), [c.id, b.id, a.id]);
    assert.equal(asManager.total, 3);
    const asTeacher = await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: false });
    assert.deepEqual(asTeacher.notes.map((n) => n.id), [b.id, a.id], "a teacher never reads a managers-only note");
    assert.equal(await notes.countFor(db, 63, mine.student_id, { manager: false }), 2);
    assert.equal(await notes.countFor(db, 63, mine.student_id, { manager: true }), 3);

    // Pinned first.
    assert.equal(await notes.setPinned(db, 63, mine.student_id, a.id, true), true);
    assert.deepEqual((await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: false })).notes.map((n) => n.id), [a.id, b.id]);

    // Edited: marked, and the plain copy follows.
    const edited = await notes.updateNote(db, { orgId: 63, studentId: mine.student_id, id: b.id, bodyHtml: "<p>Second, <strong>changed</strong></p>", title: "T", visibility: "staff", updatedBy: 240 });
    assert.equal(edited.note.edited, true);
    assert.equal((await db.query("SELECT body_text FROM student_notes WHERE id = $1", [b.id])).rows[0].body_text, "Second, changed");
    assert.match((await notes.updateNote(db, { orgId: 63, studentId: mine.student_id, id: b.id, bodyHtml: "<p></p>" })).error, /Write something/);

    // Paged.
    const paged = await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: true, limit: 2, offset: 2 });
    assert.equal(paged.notes.length, 1);
    assert.equal(paged.total, 3);

    // A batch, from a migration: one statement, notes for students of other schools or empty ones are skipped.
    const { foreign } = await fixture(db);
    const stored = await notes.addNotes(db, 63, [
      { studentId: mine.student_id, text: "From the old system", title: "From your old system", source: "migration", createdByName: "Migration" },
      { studentId: mine.student_id, text: "", source: "migration" },
      ...(foreign ? [{ studentId: foreign.student_id, text: "Not this school's", source: "migration" }] : []),
    ]);
    assert.equal(stored, 1);
    const migrated = (await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: true, limit: 50 })).notes.find((n) => n.source === "migration");
    assert.equal(migrated.sourceLabel, "From your old system");
    if (foreign) assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE student_id = $1", [foreign.student_id])).rows[0].n, 0);

    // Another school's student is never given a note under this school.
    if (foreign) assert.equal(await notes.addNote(db, { orgId: 63, studentId: foreign.student_id, text: "x" }), null);
    // The database refuses a source or visibility that isn't on the list (the code turns unknown ones into the defaults).
    const odd = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "odd", source: "hacker", visibility: "everyone" });
    assert.equal(odd.source, "staff");
    assert.equal(odd.visibility, "staff");
  });
});

test("who may write and who may change: author, manager, class teacher, other teachers, drivers", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { teacher, mine, other } = await fixture(db);
    const note = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "By the teacher", createdBy: teacher, createdByName: "Teacher" });
    const row = await notes.findOne(db, 63, mine.student_id, note.id);

    // Scope: the class teacher reaches their student, not another class's.
    const lead = request("Teacher", teacher);
    assert.equal(await notes.sameStudent(db, lead, mine.student_id), true);
    if (other) assert.equal(await notes.sameStudent(db, lead, other.student_id), false, "a teacher keeps to their own classes");
    assert.equal(await notes.sameStudent(db, request("Manager", 240), mine.student_id), true);
    assert.equal(await notes.canWrite(db, lead, { class_id: mine.class_id }), true, "the class's own teacher writes");
    assert.equal(await notes.canWrite(db, request("Driver", 243), { class_id: mine.class_id }), false, "drivers never");
    assert.equal(await notes.canWrite(db, request("Student", 999), { class_id: mine.class_id }), false);

    // Change or remove: the author or a manager.
    assert.equal(notes.canChange(lead, row), true, "the author");
    assert.equal(notes.canChange(request("Teacher", teacher + 5000), row), false, "another teacher");
    assert.equal(notes.canChange(request("Supervisor", 241), row), false, "a supervisor reads managers-only notes but doesn't change others' notes");
    assert.equal(notes.canChange(request("Manager", 240), row), true, "a manager");
    assert.equal(notes.canChange(request("Admin", 7, { session: { superAdminOrgSwitch: true } }), row), true, "a Managira admin looking in");
    const own = request("Manager", 240, { session: { accountType: "Organization" } });
    assert.equal(notes.actorOf(own).id, null, "the school's own sign-in has no staff row to point to");
    assert.equal(notes.canChange(own, row), true);
    assert.equal(notes.seesManagersOnly(request("Teacher", teacher)), false);
    assert.equal(notes.seesManagersOnly(request("Supervisor", 241)), true);
    assert.equal(notes.seesManagersOnly(request("Driver", 243)), false);
  });
});

test("parents, students and drivers hold no door to the page that holds notes", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const perms = require("../middleware/permissionMiddleware");
    for (const [role, id] of [["Driver", 243], ["Student", 5], ["Guardian", 5], ["Parent", 5]]) {
      const holds = await perms.userHasPermission(db, { userId: id, userRole: role, organizationId: 63, accountType: role, userEmail: null }, perms.PERMISSIONS.MANAGE_STUDENTS);
      assert.equal(holds, false, role);
    }
    // And no portal page, report card, template or Mira tool reads the table.
    const readers = ["controllers/guardianController.js", "controllers/studentController.js", "controllers/parentHubController.js", "utils/reportFields.js", "utils/reportTemplate.js", "utils/portfolio.js", "utils/weeklyBriefing.js"];
    readers.forEach((file) => assert.ok(!/student_notes|studentNotes/.test(read(file)), `${file} never reads student notes`));
    assert.ok(!fs.readdirSync(path.join(__dirname, "..", "mira/tools/read")).some((f) => /note/i.test(read(`mira/tools/read/${f}`).match(/student_notes/) ? f : "")), "Mira doesn't read them");
  });
});

test("the application's note becomes the student's first note, once, as plain text", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { mine } = await fixture(db);
    const made = await notes.approveApplicationNote(db, { orgId: 63, studentId: mine.student_id, applicationNote: 'Allergic to <b>nuts</b>\n\nPlease call "mum"', createdAt: "2027-02-01T09:00:00Z" });
    assert.equal(made.source, "admission");
    assert.equal(made.sourceLabel, "Added at admission");
    assert.equal(made.visibility, "staff");
    assert.equal(made.createdByName, "Family");
    assert.ok(!/<b>/.test(made.bodyHtml) && /&lt;b&gt;nuts&lt;\/b&gt;/.test(made.bodyHtml), "what a family types is text, never markup");
    assert.equal(await notes.approveApplicationNote(db, { orgId: 63, studentId: mine.student_id, applicationNote: "   " }), null, "an empty one adds nothing");
    // The school's switch is off until chosen, then saved.
    assert.equal((await notes.settingsFor(db, 63)).onApplication, false);
    assert.equal((await notes.saveSettings(db, 63, { onApplication: true }, 240)).onApplication, true);
    assert.equal((await notes.saveSettings(db, 63, { onApplication: false }, 240)).onApplication, false);
  });
});

test("the optional note on Add student and Edit student adds a NEW note and never touches the old ones", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { teacher, mine } = await fixture(db);
    const features = require("../utils/shards/features");
    const original = features.isOn;
    features.isOn = (key, o) => (key === "student_notes" ? true : original(key, o));
    try {
      const old = await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "Old", createdBy: 240 });
      const body = { studentNote_new: "<p>From the form <script>1</script></p>", studentNoteTitle_new: "Form note", studentNoteVisibility_new: "managers" };
      // A teacher can't give a managers-only note: it is kept for staff who can open the student.
      const asTeacher = await notes.saveFromForm(db, request("Teacher", teacher), { studentId: mine.student_id, key: "new", body });
      assert.equal(asTeacher.added, 1);
      const asManager = await notes.saveFromForm(db, request("Manager", 240), { studentId: mine.student_id, key: "new", body });
      assert.equal(asManager.added, 1);
      assert.equal((await notes.saveFromForm(db, request("Manager", 240), { studentId: mine.student_id, key: "new", body: { studentNote_new: "<p></p>" } })).added, 0, "empty adds nothing");
      assert.equal((await notes.saveFromForm(db, request("Manager", 240), { studentId: mine.student_id, key: "0", body: {} })).added, 0, "nothing sent, nothing added");
      const list = (await notes.listFor(db, { orgId: 63, studentId: mine.student_id, manager: true, limit: 50 })).notes;
      const made = list.filter((n) => n.source === "form");
      assert.equal(made.length, 2);
      assert.deepEqual(made.map((n) => n.visibility).sort(), ["managers", "staff"]);
      assert.ok(made.every((n) => !/script/.test(n.bodyHtml) && n.title === "Form note"));
      assert.equal(list.find((n) => n.id === old.id).edited, false, "the old note is untouched");
    } finally { features.isOn = original; }
  });
});

test("a student's notes go with the student, and a school's go with the school", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const cls = (await db.query("SELECT class_id FROM classes WHERE organization_id = 63 LIMIT 1")).rows[0];
    const made = await db.query("INSERT INTO students (first_name, last_name, organization_id, class_id) VALUES ('Note', 'Cascade', 63, $1) RETURNING student_id", [cls.class_id]);
    const id = made.rows[0].student_id;
    await notes.addNote(db, { orgId: 63, studentId: id, text: "Gone with the student" });
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE student_id = $1", [id])).rows[0].n, 1);
    await db.query("DELETE FROM students WHERE student_id = $1", [id]);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE student_id = $1", [id])).rows[0].n, 0, "no orphans");
  });
});

test("Search deeper finds notes for people who may read them, never managers-only ones for a teacher", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { teacher, mine } = await fixture(db);
    await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "zebrafinch sighting in class", createdBy: 240 });
    await notes.addNote(db, { orgId: 63, studentId: mine.student_id, text: "zebrafinch secret for managers", visibility: "managers", createdBy: 240 });
    const features = require("../utils/shards/features");
    const original = features.isOn;
    features.isOn = (key, o) => (key === "student_notes" ? true : original(key, o));
    try {
      const { PROVIDERS } = require("../utils/deepSearch");
      const base = { organizationId: 63, userId: teacher, role: "teacher", manager: false };
      const seen = (rows) => rows.filter((r) => r.meta === "Student note").map((r) => r.text);
      const asTeacher = await PROVIDERS.notes(db, { ...base, classIds: [mine.class_id], seesManagersFiles: false }, "%zebrafinch%", "zebrafinch", false);
      assert.deepEqual(seen(asTeacher).length, 1);
      assert.ok(/sighting/.test(seen(asTeacher)[0]));
      const asManager = await PROVIDERS.notes(db, { ...base, role: "manager", manager: true, classIds: null, seesManagersFiles: true }, "%zebrafinch%", "zebrafinch", false);
      assert.equal(seen(asManager).length, 2);
      const elsewhere = await PROVIDERS.notes(db, { ...base, classIds: [-1], seesManagersFiles: false }, "%zebrafinch%", "zebrafinch", false);
      assert.equal(seen(elsewhere).length, 0, "a teacher's other classes don't reach it");
    } finally { features.isOn = original; }
  });
});
