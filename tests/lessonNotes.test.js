// Lesson plans (feature lesson_notes): who writes and reads which note, the class's Inspect lesson plans switch, the queue and its alerts,
// the review rules, what families see, files (types, limits, privacy), text that people typed, and the wiring of the menus, permission,
// Class settings and the shard move. The database tests run on the local test database inside a transaction that is always rolled back;
// they need database/migrations/2027-02-18_lesson_notes.sql to have run there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ---- wiring (no database) -------------------------------------------------------------------

test("the feature starts on the sandbox only and Mira's map places it", () => {
  assert.match(read("utils/shards/features.js"), /lesson_notes: \{ label: "[^"]+", access: "everyone" \}/);
  assert.ok(read("mira/coverage.json").includes('"lesson_notes"'));
});

test("the migration is safe to repeat, carries the school on every table and changes no data", () => {
  const sql = read("database/migrations/2027-02-18_lesson_notes.sql");
  ["lesson_notes", "lesson_note_reviews", "lesson_note_files"].forEach((table) => assert.ok(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`).test(sql), table));
  assert.equal((sql.match(/organization_id\s+INTEGER NOT NULL/g) || []).length, 3, "organization_id on each table");
  assert.ok(!/DROP |DELETE FROM|UPDATE /i.test(sql.replace(/--[^\n]*/g, "")), "no data change in a migration");
  (sql.match(/CREATE (UNIQUE )?INDEX [^I]/g) || []).forEach((line) => assert.fail(`an index that isn't IF NOT EXISTS: ${line}`));
  assert.match(sql, /status IN \('draft', 'posted'\)/);
  assert.match(sql, /review_status IN \('none', 'waiting', 'reviewed', 'changes'\)/);
});

test("Inspect Lesson Plans is a high-risk Academics permission, hidden from the forms while the feature is off", () => {
  const perms = require("../middleware/permissionMiddleware");
  const option = perms.PERMISSION_OPTIONS.find((o) => o.key === "inspect_lesson_notes");
  assert.ok(option && option.group === "Academics" && option.highRisk === true && option.sandboxFeature === "lesson_notes" && option.description);
  assert.equal(option.parent, undefined);
  const features = require("../utils/shards/features");
  const original = features.isOn;
  try {
    features.isOn = (key, o) => (key === "lesson_notes" ? false : original(key, o));
    assert.ok(!perms.permissionOptionsFor({ organizationId: 63 }).some((o) => o.key === "inspect_lesson_notes"), "hidden while off");
    features.isOn = (key, o) => (key === "lesson_notes" ? true : original(key, o));
    assert.ok(perms.permissionOptionsFor({ organizationId: 63 }).some((o) => o.key === "inspect_lesson_notes"), "offered while on");
  } finally { features.isOn = original; }
  // A manager's form starts with it ticked; nobody else's preset has it; saved rows stay authoritative.
  assert.ok(perms.getSuggestedPermissionsForRole("Manager").includes("inspect_lesson_notes"));
  ["Teacher", "Supervisor", "Driver"].forEach((role) => {
    assert.ok(!perms.rolePresetPermissions(role).includes("inspect_lesson_notes"), role);
    assert.ok(!perms.effectivePermissionsForRole(role, []).includes("inspect_lesson_notes"), `${role} never saved`);
  });
  assert.ok(!perms.effectivePermissionsForRole("Manager", ["permissions_saved", "manage_students"]).includes("inspect_lesson_notes"), "a saved manager without it doesn't hold it");
  assert.ok(perms.effectivePermissionsForRole("Supervisor", ["permissions_saved", "inspect_lesson_notes"]).includes("inspect_lesson_notes"), "a supervisor a manager gave it to");
});

test("the Management item needs the permission and the feature; the page finder and the workspace rule follow", () => {
  const { workspaceAccess } = require("../utils/workspaceAccess");
  const on = (key) => key === "lesson_notes";
  assert.equal(workspaceAccess({ permissions: ["inspect_lesson_notes"], featureOn: on }).management.lessonNotes, true);
  assert.equal(workspaceAccess({ permissions: ["inspect_lesson_notes"], featureOn: () => false }).management.lessonNotes, false, "feature off");
  assert.equal(workspaceAccess({ permissions: ["manage_students", "class_settings_all"], role: "Manager", featureOn: on }).management.lessonNotes, false, "no permission, no item");
  const { pagesFor } = require("../utils/pageFinder");
  const listed = (access, feature) => pagesFor(access, (key) => key === "lesson_notes" && feature, { perms: [] }).some((p) => p.label === "Lesson plans");
  assert.equal(listed(workspaceAccess({ permissions: ["inspect_lesson_notes"], featureOn: on }), true), true);
  assert.equal(listed(workspaceAccess({ permissions: [], featureOn: on }), true), false);
  assert.equal(listed(workspaceAccess({ permissions: ["inspect_lesson_notes"], featureOn: on }), false), false);
  const entry = pagesFor(workspaceAccess({ permissions: ["inspect_lesson_notes"], featureOn: on }), on, {}).find((p) => p.label === "Lesson plans");
  assert.match(entry.url, /^\/common\/management\?panel=lesson-notes&page=%2Fcommon%2Flesson-notes%2Fmanage&label=Lesson%20plans$/);
  const only = read("middleware/workspaceOnly.js");
  assert.match(only, /"\/common\/lesson-notes\/manage": management\("lesson-notes", "Lesson plans"\)/);
  assert.match(only, /lesson-notes\\\/manage\\\/\(\\d\+\)/);
  const hub = read("views/common/managementTools.ejs");
  assert.match(hub, /'lesson-notes': \{ show: menuAccess\.lessonNotes && locals\.featureOn && featureOn\('lesson_notes'\), href: '\/common\/lesson-notes\/manage'/);
  assert.match(hub, /<section class="management-section<%= _mgmtFirst === 'lesson-notes' \? ' active' : '' %>" id="lesson-notes">/);
});

test("Class settings: Inspect lesson plans is a class switch, off by default, lockable, only management changes it; Lesson plans is a Share with row, off for both", () => {
  const settings = require("../utils/classSettings");
  const sw = settings.SWITCHES.find((s) => s.key === "inspectNotes");
  assert.ok(sw && sw.group === "class" && /Inspect lesson plans/.test(sw.label));
  assert.equal(settings.DEFAULTS.inspectNotes, false);
  assert.equal(settings.withDefaults(null).inspectNotes, false);
  assert.equal(settings.withDefaults({ inspectNotes: true }).inspectNotes, true);
  assert.equal(settings.applyChanges(null, { inspectNotes: "true" }).inspectNotes, true);
  assert.equal(settings.applyChanges(null, { "lock:inspectNotes": true }).locks.inspectNotes, true);
  assert.ok(settings.SHARE_ITEMS.some((i) => i.key === "lessonNotes" && i.label === "Lesson plans"));
  assert.equal(settings.DEFAULTS.parents.lessonNotes, false);
  assert.equal(settings.DEFAULTS.students.lessonNotes, false);
  assert.equal(settings.DEFAULTS.parents.agenda, true, "the agenda row keeps its default");
  assert.equal(settings.withDefaults({ parents: { lessonNotes: true } }).parents.lessonNotes, true);
  ["parents.lessonNotes", "students.lessonNotes"].forEach((key) => assert.ok(settings.SWITCHES.some((s) => s.key === key && s.group === "share")));
  const controller = read("controllers/classSettingsController.js");
  assert.match(controller, /\(key !== "lessonNotes" && key !== "inspectNotes" && key !== "lessonPlans"\) \|\| lessonNotesFeatureOn\(organizationId\)/);
  assert.match(controller, /key === "inspectNotes" && !lockOp && !granted\.all\) return fail\(res, 403/);
  assert.match(controller, /key === "inspectNotes" && !granted\.all/);
  assert.match(read("views/common/classSettings.ejs"), /inspectNotes: 'inspects lesson plans'/);
});

test("a class or subject with lesson plans is attached data, and the school's move and removal know the folder", () => {
  const guards = read("utils/recordGuards.js");
  assert.equal((guards.match(/table: "lesson_notes"/g) || []).length, 2, "class and subject");
  assert.match(guards, /table: "lesson_notes", column: "class_id"/);
  assert.match(guards, /table: "lesson_notes", column: "subject_id"/);
  assert.ok(require("../utils/schoolFiles").prefixesFor(63).includes("lesson-notes/63/"));
  assert.ok(!require("../utils/schoolFiles").prefixesFor(63).some((p) => p === "lesson-notes/6/"), "each folder ends in a slash");
  assert.match(read("utils/activityLog.js"), /"\/common\/lesson-notes"/, "the generic log never copies a note's words");
});

test("routes: the classroom's share the class guards, Management's need the permission, files are signed-in routes", () => {
  const routes = read("routes/lessonNotesRoute.js");
  assert.match(routes, /requireClassScope/);
  assert.match(routes, /requireClassDashboardAccess/);
  assert.match(routes, /isAuthenticated/);
  assert.match(routes, /manage\.inspector/);
  ["/manage", "/manage/list.json", "/meta.json", "/list.json", "/targets.json", "/save"].forEach((p) => assert.ok(routes.includes(`"${p}"`), p));
  ["review", "copy", "delete", "files", "file/:fileId"].forEach((p) => assert.ok(routes.includes(p), p));
  assert.ok(!/router\.get\([^)]*(save|delete|review|copy)/.test(routes), "a change of data is never a GET");
  assert.match(read("server.js"), /app\.use\("\/common\/lesson-notes", require\("\.\/routes\/lessonNotesRoute"\)\)/);
  assert.match(read("controllers/lessonNotesController.js"), /lessonFiles\.open\(res, file\)/);
  assert.match(read("utils/lessonNoteFiles.js"), /redirectToFile/);
  assert.ok(!/publicUrl|https:\/\/[^"']*amazonaws/.test(read("utils/lessonNoteFiles.js")), "never a storage address");
});

test("the browser code draws people's words as text and its files go one at a time", () => {
  const classroom = read("public/js/lessonNotes.js");
  (classroom.match(/innerHTML\s*=\s*[^;]+;/g) || []).forEach((line) => assert.ok(/icon\(/.test(line) || /^innerHTML\s*=\s*['"]<span>/.test(line) || /icon\('plus'/.test(line), `innerHTML with data: ${line}`));
  assert.match(classroom, /function renderHtml/);
  assert.match(classroom, /var ALLOWED = \{ P: 'p'/);
  assert.match(classroom, /\^\(https\?:\\\/\\\/\|mailto:\|tel:\)/, "links are web, mail or phone only");
  assert.match(classroom, /document\.getElementById\('top-header'\)/, "pop-ups start under the header");
  const manage = read("public/js/lessonNotesManage.js");
  (manage.match(/innerHTML\s*=\s*[^;]+;/g) || []).forEach((line) => assert.fail(`innerHTML in the Management list: ${line}`));
  assert.match(manage, /event\.origin !== window\.location\.origin/);
  const page = read("views/common/lessonNoteReview.ejs");
  const raw = page.match(/<%-[^%]*%>/g) || [];
  assert.deepEqual(raw.filter((x) => !/note\.bodyHtml|navIcon|JSON\.stringify/.test(x)), [], "only the cleaned body is printed raw");
});

test("the agenda draws a lesson plan's title as a button, and prints it as text", () => {
  const week = read("public/js/agendaWeek.js");
  assert.match(week, /key: 'lessonnote', label: 'Lesson plans'/);
  assert.match(week, /it\.openable && options\.onOpen/);
  assert.match(week, /\.ag-row__link/);
  assert.match(read("public/js/classAgenda.js"), /actions: \[\{ label: 'Lesson plans'/);
  assert.match(read("views/common/classDashboard.ejs"), /_lessonPlansShown = Boolean\(locals\.featureOn && featureOn\('lesson_notes'\) && _cm\.lessonPlans === true\)[\s\S]{0,20000}_lessonPlansShown[\s\S]{0,300}lessonNotes\.js/);
});

test("help guides: writing a note, inspecting notes, and Class settings mention the switch and the row", () => {
  const catalog = require("../utils/docs/catalog");
  const slugs = new Set(catalog.ARTICLES.map((a) => a.slug));
  ["write-a-lesson-note", "inspect-lesson-notes"].forEach((slug) => assert.ok(slugs.has(slug), slug));
  const settings = catalog.ARTICLES.find((a) => a.slug === "class-settings");
  assert.ok(/Inspect lesson plans/.test(JSON.stringify(settings)) && /Lesson plans/.test(JSON.stringify(settings)));
});

// ---- text people typed, no database -------------------------------------------------------------

test("a note's formatted text keeps bold, italic, lists and web links, and nothing that runs", () => {
  const notes = require("../utils/lessonNotes");
  const attacks = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<p onclick="alert(1)">x</p>',
    '<iframe src="//evil.test"></iframe>', '<style>*{display:none}</style>', '<svg onload=alert(1)>', '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>',
    '<a href="//evil.test/x">x</a>', '<object data="x"></object>', '<form action="//evil.test"><input></form>', '<a href="vbscript:x">x</a>',
  ];
  attacks.forEach((attack) => {
    const out = notes.cleanBody(`<p>Hello</p>${attack}`);
    assert.ok(!/<script|<img|<iframe|<style|<svg|<object|<form|<input|onerror|onclick|onload|javascript:|data:|vbscript:|href="\/\//i.test(out), `${attack} -> ${out}`);
    assert.ok(/Hello/.test(out));
  });
  const good = notes.cleanBody('<p>One <strong>two</strong> <em>three</em> <u>four</u></p><ul><li>a</li></ul><ol><li>b</li></ol><a href="https://example.com/x">link</a><a href="mailto:a@b.co">m</a>');
  assert.ok(/<strong>two<\/strong>/.test(good) && /<em>three<\/em>/.test(good) && /<ul><li>a<\/li><\/ul>/.test(good) && /<ol><li>b<\/li><\/ol>/.test(good));
  assert.ok(/<a href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer">link<\/a>/.test(good), good);
  assert.ok(/href="mailto:a@b\.co"/.test(good));
  assert.ok(!/<h1|<table|<div/.test(notes.cleanBody("<h1>x</h1><table><tr><td>y</td></tr></table><div>z</div>")), "no headings, tables or divs");
  assert.equal(notes.plainOf("<p>A &amp; <strong>B</strong></p>"), "A & B");
});

// ---- files: types, limits and where they go -----------------------------------------------------

function stubStorage() {
  const kept = new Map();
  return { kept, put: async (key, buffer, type) => { kept.set(key, { buffer, type }); }, remove: async (key) => { kept.delete(key); }, open: async () => {} };
}
const zipish = (inner) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), Buffer.from(inner)]);
const upload = (name, buffer) => ({ originalname: name, buffer, size: buffer.length, mimetype: "" });

test("files: only the short list is kept, disguised or dangerous ones are named and refused, limits hold, keys are private", async () => {
  const files = require("../utils/lessonNoteFiles");
  const store = stubStorage();
  files.setStorage(store);
  try {
    const sharp = require("../utils/sharp");
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#3b82f6" } }).png().toBuffer();
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF");
    const run = (uploads, options) => files.saveAll(63, 9, uploads, options);
    let out = await run([upload("photo.png", png), upload("plan.pdf", pdf), upload("notes.docx", zipish("[Content_Types].xml word/document.xml"))]);
    assert.equal(out.saved.length, 3, JSON.stringify(out.errors));
    out.saved.forEach((f) => { assert.match(f.key, /^lesson-notes\/63\/9\/\d+-[a-f0-9]{24}\.(jpg|png|pdf|docx)$/); assert.ok(store.kept.has(f.key)); });
    assert.ok(!out.saved.some((f) => /photo\.png|plan\.pdf/.test(f.key)), "the name is never part of the key");
    store.kept.clear();
    out = await run([
      upload("evil.exe", Buffer.from("MZ\x90\x00")), upload("fake.png", Buffer.from("<html><script>alert(1)</script></html>")),
      upload("run.pdf", Buffer.from("%PDF-1.4\n1 0 obj<</OpenAction<</S/JavaScript/JS(app.alert(1))>>>>endobj\n%%EOF")),
      upload("macro.docx", zipish("[Content_Types].xml vbaProject.bin")), upload("page.html", Buffer.from("<p>x</p>")), upload("pic.svg", Buffer.from("<svg onload=alert(1)/>")),
      upload("empty.pdf", Buffer.alloc(0)),
    ]);
    assert.equal(out.saved.length, 0, "nothing dangerous is kept");
    assert.equal(out.errors.length, 7);
    ["evil.exe", "fake.png", "run.pdf", "macro.docx", "page.html", "pic.svg", "empty.pdf"].forEach((name) => assert.ok(out.errors.some((e) => e.startsWith(`${name}:`)), `${name} is named: ${out.errors.join(" | ")}`));
    assert.equal(store.kept.size, 0);
    // at most five a note, counting the ones already there
    out = await run([1, 2, 3, 4].map((n) => upload(`p${n}.pdf`, pdf)), { room: 2 });
    assert.equal(out.saved.length, 2);
    assert.equal(out.errors.length, 2);
    // a file over the size limit
    const big = Buffer.concat([pdf, Buffer.alloc(files.MAX_FILE_BYTES + 10)]);
    out = await run([upload("big.pdf", big)]);
    assert.match(out.errors[0], /over 10 MB/);
    // 25 MB together
    out = await run([upload("a.pdf", pdf)], { usedBytes: files.MAX_TOTAL_BYTES - 5 });
    assert.match(out.errors[0], /25 MB together/);
  } finally { files.setStorage(null); }
});

// ---- the data (local database, rolled back) ----------------------------------------------------

const ORG = 63;      // the local test school
const CLASS = 146;   // Grade 3 (teacher.local, 1004, is its main teacher; Mathematics is subject 1, English 2)
const CLASS_B = 147; // Grade 4
const TODAY = "2027-03-02";

async function tablesThere() {
  if (!local) return false;
  const pool = new Pool({ connectionString: url, max: 1 });
  try { await pool.query("SELECT 1 FROM lesson_notes LIMIT 0"); await pool.query("SELECT 1 FROM lesson_note_reviews LIMIT 0"); await pool.query("SELECT 1 FROM lesson_note_files LIMIT 0"); return true; } catch (_e) { return false; } finally { await pool.end(); }
}
let skip = local ? false : "needs the local test database (:55432)";
const haveTables = tablesThere().then((ok) => { if (local && !ok) skip = "needs 2027-02-18_lesson_notes.sql on the local test database"; });

async function inRolledBack(work, { lessonNotes = true } = {}) {
  await haveTables;
  const pool = new Pool({ connectionString: url, max: 2 });
  const client = await pool.connect();
  const features = require("../utils/shards/features");
  const original = features.isOn;
  features.isOn = (key, options) => (key === "lesson_notes" ? lessonNotes : original(key, options));
  const perms = require("../middleware/permissionMiddleware");
  try {
    await client.query("BEGIN");
    // A clean slate inside the transaction (rolled back): earlier runs or a developer's own notes and settings never matter.
    await client.query("DELETE FROM lesson_notes WHERE organization_id = $1", [ORG]);
    await client.query("UPDATE class_settings SET settings = settings - 'inspectNotes' WHERE organization_id = $1", [ORG]).catch(() => {});
    await client.query("UPDATE class_settings SET settings = (settings - 'parents') - 'students' WHERE organization_id = $1 AND (settings->'parents' ? 'lessonNotes' OR settings->'students' ? 'lessonNotes')", [ORG]).catch(() => {});
    // Lesson plans are off in a class's menu until someone turns them on (Class settings › Class menu): every class of the school has them on here.
    await client.query("INSERT INTO class_settings (organization_id, class_id, settings) SELECT $1, class_id, '{\"lessonPlans\":true}'::jsonb FROM classes WHERE organization_id = $1 ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = class_settings.settings || '{\"lessonPlans\":true}'::jsonb", [ORG]).catch(() => {});
    require("../utils/classSettings").forget(ORG);
    require("../utils/classAgenda").forget(ORG);
    perms.invalidateUserPermissionCache && perms.invalidateUserPermissionCache(ORG);
    await work(client);
  } finally {
    features.isOn = original;
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
    require("../utils/classSettings").forget(ORG);
    require("../utils/classAgenda").forget(ORG);
    require("../utils/lessonNoteFiles").setStorage(null);
    [240, 1004, 1005, 1006].forEach((id) => perms.invalidateUserPermissionCache && perms.invalidateUserPermissionCache(ORG, id));
  }
}

const sessionOf = (id, role, org = ORG) => ({ session: { userId: id, user: { user_id: id, account_type: role }, userRole: role, accountType: role, organizationId: org, firstName: role, lastName: String(id) } });
const noteBody = (extra) => ({ classId: CLASS, date: TODAY, subjectId: 1, title: "Fractions", objectives: "Compare fractions", bodyHtml: "<p>We compared <strong>halves</strong>.</p>", homework: "Page 4", status: "posted", ...extra });
const q = (db, text, params) => db.query(text, params);
const inspectOn = async (db, classId, on = true) => {
  await q(db, `INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb)
               ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = class_settings.settings || EXCLUDED.settings`, [ORG, classId, JSON.stringify({ inspectNotes: on })]);
  require("../utils/classSettings").forget(ORG);
};
const give = async (db, userId, key = "inspect_lesson_notes") => {
  await q(db, "INSERT INTO user_permissions (user_id, organization_id, permission_key) VALUES ($1, $2, $3), ($1, $2, 'permissions_saved') ON CONFLICT DO NOTHING", [userId, ORG, key]);
  require("../middleware/permissionMiddleware").invalidateUserPermissionCache(ORG, userId);
};
async function otherSchool(db) {
  const other = (await q(db, "INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Other school', 'x', 'x', $1, 'x') RETURNING organization_id", [`other-school-${Date.now()}@example.test`])).rows[0].organization_id;
  const klass = (await q(db, "INSERT INTO classes (class_name, organization_id) VALUES ('T Other class', $1) RETURNING class_id", [other])).rows[0].class_id;
  // Lesson plans are off in a class's menu until the class turns them on (utils/classSettings.js MENU_DEFAULTS).
  await q(db, "INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = class_settings.settings || EXCLUDED.settings", [other, klass, JSON.stringify({ lessonPlans: true })]);
  const subject = (await q(db, "INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('T Other maths', $1, $2) RETURNING subject_id", [klass, other])).rows[0].subject_id;
  const user = (await q(db, "INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('O', 'Manager', $1, 'x', 'Manager', $2) RETURNING user_id", [`om-${Date.now()}@example.test`, other])).rows[0].user_id;
  return { other, klass, subject, user };
}

test("the main teacher writes drafts and posts; a draft is private; the list and the detail follow who is looking", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const req = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, req, CLASS);
    const draft = await notes.save(db, scope, req, noteBody({ title: "A draft", status: "draft" }));
    assert.deepEqual([draft.status, draft.reviewStatus, draft.queued, draft.created], ["draft", "none", false, true]);
    const posted = await notes.save(db, scope, req, noteBody({ title: "A posted note" }));
    assert.deepEqual([posted.status, posted.reviewStatus, posted.queued], ["posted", "none", false], "the class doesn't inspect");
    // my notes: both, newest first; the class: only the posted one
    const mine = await notes.list(db, scope, { mine: true });
    assert.deepEqual(mine.notes.map((n) => n.title).sort(), ["A draft", "A posted note"]);
    assert.equal(mine.total, 2);
    assert.deepEqual((await notes.list(db, scope, { mine: false })).notes.map((n) => n.title), ["A posted note"]);
    // search by subject name and by topic, with the wildcard characters taken literally
    assert.equal((await notes.list(db, scope, { q: "mathem" })).total, 2);
    assert.equal((await notes.list(db, scope, { q: "A posted" })).total, 1);
    assert.equal((await notes.list(db, scope, { q: "100%" })).total, 0);
    assert.equal((await notes.list(db, scope, { q: "%" })).total, 0, "a % is a character, not every note");
    // 20 to a page by default; sizes follow the pager's list
    const many = await Promise.all(Array.from({ length: 23 }, (_, i) => notes.save(db, scope, req, noteBody({ title: `Bulk ${i}`, date: `2027-03-${String(10 + (i % 10)).padStart(2, "0")}`, status: "draft" }))));
    assert.equal(many.length, 23);
    const page1 = await notes.list(db, scope, {});
    assert.equal(page1.notes.length, 20);
    assert.equal(page1.total, 25);
    const page2 = await notes.list(db, scope, { page: 2 });
    assert.equal(page2.notes.length, 5);
    assert.equal((await notes.list(db, scope, { limit: 10, page: 3 })).notes.length, 5);
    // another class's teacher or a teacher of another class reads none of it
    const none = await notes.scopeFor(db, sessionOf(240, "Manager"), CLASS);
    assert.ok(!(await notes.list(db, none, { mine: false })).notes.some((n) => n.title === "A draft"), "a manager never reads a draft");
    await assert.rejects(() => notes.detail(db, none, draft.id), (e) => e.status === 404);
    const seen = await notes.detail(db, none, posted.id);
    assert.equal(seen.title, "A posted note");
    assert.equal(seen.canEdit, true, "a manager of the school may change any lesson plan of the class");
    assert.equal(seen.mine, false);
    // the author reads the detail, can edit
    const own = await notes.detail(db, scope, draft.id);
    assert.equal(own.canEdit, true);
    assert.match(own.bodyHtml, /<strong>halves<\/strong>/);
  });
});

test("a subject teacher writes only for their subjects, sees only theirs and the ones for no subject", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    await q(db, "INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, 1) ON CONFLICT DO NOTHING");
    const main = sessionOf(1004, "Teacher");
    const mainScope = await notes.scopeFor(db, main, CLASS);
    await notes.save(db, mainScope, main, noteBody({ title: "Maths by main", subjectId: 1 }));
    await notes.save(db, mainScope, main, noteBody({ title: "English by main", subjectId: 2 }));
    await notes.save(db, mainScope, main, noteBody({ title: "Whole class by main", subjectId: null }));
    const req = sessionOf(1005, "Teacher");
    const scope = await notes.scopeFor(db, req, CLASS);
    assert.equal(scope.whole, false);
    assert.deepEqual((await notes.list(db, scope, { mine: false })).notes.map((n) => n.title).sort(), ["Maths by main", "Whole class by main"]);
    const english = (await q(db, "SELECT id FROM lesson_notes WHERE title = 'English by main'")).rows[0].id;
    await assert.rejects(() => notes.detail(db, scope, english), (e) => e.status === 404, "not their subject");
    await assert.rejects(() => notes.save(db, scope, req, noteBody({ subjectId: 2, title: "x" })), (e) => e.status === 403, "not English");
    await assert.rejects(() => notes.save(db, scope, req, noteBody({ subjectId: null, title: "x" })), (e) => e.status === 400, "a subject is required");
    const made = await notes.save(db, scope, req, noteBody({ subjectId: 1, title: "Maths by Tess" }));
    assert.ok(made.id);
    const meta = await notes.meta(db, scope);
    assert.deepEqual(meta.subjects.map((s) => s.name), ["Mathematics"]);
    assert.equal(meta.whole, false);
    // they only change their own notes
    const mainsMaths = (await q(db, "SELECT id FROM lesson_notes WHERE title = 'Maths by main'")).rows[0].id;
    await assert.rejects(() => notes.save(db, scope, req, noteBody({ id: mainsMaths, subjectId: 1, title: "Taken over" })), (e) => e.status === 404);
    await assert.rejects(() => notes.remove(db, scope, mainsMaths), (e) => e.status === 404);
    const copy = await notes.targets(db, scope, req);
    assert.deepEqual(copy.map((c) => [c.id, c.whole, c.subjects.map((s) => s.name)]), [[CLASS, false, ["Mathematics"]]]);
  });
});

test("who may open which class's notes", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const { other, klass } = await otherSchool(db);
    const refused = (req, classId, status) => assert.rejects(() => notes.scopeFor(db, req, classId), (e) => e.status === status, `${req.session.userRole} ${classId}`);
    await refused(sessionOf(1005, "Teacher"), CLASS, 403); // no class of theirs
    await refused(sessionOf(1004, "Teacher"), CLASS_B, 403);
    await refused(sessionOf(1004, "Driver"), CLASS, 403);
    await refused({ session: { userId: 5, userRole: "Guardian", accountType: "Guardian", organizationId: ORG } }, CLASS, 403);
    await refused({ session: { userId: 5, userRole: "Student", accountType: "Student", organizationId: ORG } }, CLASS, 403);
    await refused(sessionOf(240, "Manager"), klass, 404);
    await refused(sessionOf(240, "Manager", other), CLASS, 404);
    await refused(sessionOf(240, "Manager"), "0x9", 400);
    await refused(sessionOf(240, "Manager"), undefined, 400);
    // the school's own sign-in may read, but has no name to put on a note
    const owner = { session: { userRole: "Organization", accountType: "Organization", organizationId: ORG } };
    const scope = await notes.scopeFor(db, owner, CLASS);
    assert.equal(notes.canWrite(scope), false);
    await assert.rejects(() => notes.save(db, scope, owner, noteBody({})), (e) => e.status === 403);
    assert.equal((await notes.meta(db, scope)).canWrite, false);
  });
});

test("another school never reads, reviews or lists this school's notes, whatever number it names", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const { other, klass, subject, user } = await otherSchool(db);
    const req = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, req, CLASS);
    const mine = await notes.save(db, scope, req, noteBody({ title: "Our note" }));
    const theirsReq = sessionOf(user, "Manager", other);
    const theirs = await notes.scopeFor(db, theirsReq, klass);
    const their = await notes.save(db, theirs, theirsReq, { classId: klass, date: TODAY, subjectId: subject, title: "Their note", objectives: "x", status: "posted" });
    // lists
    assert.deepEqual((await notes.manageList(db, other, {})).notes.map((n) => n.title), ["Their note"]);
    assert.ok(!(await notes.manageList(db, ORG, {})).notes.some((n) => n.title === "Their note"));
    assert.deepEqual((await notes.manageFilters(db, other)).classes.map((c) => c.name), ["T Other class"]);
    // reading by id across schools
    await assert.rejects(() => notes.manageDetail(db, other, mine.id, user), (e) => e.status === 404);
    await assert.rejects(() => notes.manageDetail(db, ORG, their.id, 240), (e) => e.status === 404);
    await assert.rejects(() => notes.detail(theirs && db, theirs, mine.id), (e) => e.status === 404, "this class, another school's note");
    await assert.rejects(() => notes.detail(db, scope, their.id), (e) => e.status === 404);
    // reviewing across schools
    await inspectOn(db, CLASS);
    await assert.rejects(() => notes.review(db, { organizationId: other, reviewerId: user }, mine.id, { decision: "reviewed", comment: "ok ok", version: "1" }), (e) => e.status === 404);
    // files across schools
    await assert.rejects(() => notes.manageFile(db, other, mine.id, 1), (e) => e.status === 404);
    // the class switch is the school's too
    assert.equal(await require("../utils/classSettings").inspectsNotes(db, other, klass), false);
    // a note can't be moved into another school's class or subject
    await assert.rejects(() => notes.save(db, scope, req, noteBody({ id: mine.id, subjectId: subject })), (e) => e.status === 400);
    await assert.rejects(() => notes.scopeFor(db, req, klass), (e) => e.status === 404);
  });
});

test("Inspect lesson plans: a class that turns it on queues posted notes and alerts the holders of the permission; off, nothing is queued or alerted", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    await give(db, 240);                       // a manager given the permission
    await give(db, 1007);                      // a second manager: both hear
    await q(db, "DELETE FROM notifications WHERE organization_id = $1 AND type LIKE 'lesson_note%'", [ORG]);
    const req = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, req, CLASS);
    const row = async (id) => (await q(db, "SELECT status, review_status FROM lesson_notes WHERE id = $1", [id])).rows[0];
    // The school's owner (a manager by email) holds the permission too; the seeded staff are what this test is about.
    const alerts = async () => (await q(db, "SELECT recipient_id, title, body, link, type FROM notifications WHERE organization_id = $1 AND type = 'lesson_note_review' AND recipient_id = ANY($2::int[]) ORDER BY recipient_id", [ORG, [240, 1004, 1005, 1006, 1007]])).rows;

    // off: posted, no review status, no alert
    const off = await notes.save(db, scope, req, noteBody({ title: "Inspection off" }));
    assert.equal(off.queued, false);
    assert.deepEqual(await row(off.id), { status: "posted", review_status: "none" });
    assert.equal((await alerts()).length, 0);

    // on: a draft is not queued; posting queues it
    await inspectOn(db, CLASS, true);
    const draft = await notes.save(db, scope, req, noteBody({ title: "Draft first", status: "draft" }));
    assert.deepEqual(await row(draft.id), { status: "draft", review_status: "none" });
    const queued = await notes.save(db, scope, req, noteBody({ id: draft.id, title: "Draft first" }));
    assert.deepEqual([queued.queued, queued.reviewStatus], [true, "waiting"]);
    assert.deepEqual(await row(draft.id), { status: "posted", review_status: "waiting" });
    await notes.alertInspectors(db, { organizationId: ORG, note: { id: draft.id, title: "Draft first" }, className: scope.className, subjectName: "Mathematics", authorId: 1004, authorName: "Tom Teacher" });
    const heard = await alerts();
    assert.deepEqual(heard.map((a) => a.recipient_id), [240, 1007], "the permission holders; not the supervisor without it, not the author");
    assert.equal(heard[0].title, "New lesson plan: Mathematics, Grade 3, Tom Teacher");
    assert.ok(heard[0].link.startsWith("/common/management?panel=lesson-notes&page=") && decodeURIComponent(heard[0].link).includes(`open=${draft.id}`));
    // the author who holds the permission isn't told of their own note
    await q(db, "DELETE FROM notifications WHERE organization_id = $1 AND type = 'lesson_note_review'", [ORG]);
    await notes.alertInspectors(db, { organizationId: ORG, note: { id: draft.id, title: "x" }, className: "Grade 3", subjectName: "", authorId: 240, authorName: "Mia Manager" });
    assert.deepEqual((await alerts()).map((a) => a.recipient_id), [1007]);
    assert.equal((await alerts())[0].title, "New lesson plan: General, Grade 3, Mia Manager");

    // saving a note that already waits doesn't alert again; moving it to a draft takes it out of the queue
    const again = await notes.save(db, scope, req, noteBody({ id: draft.id, title: "Draft first", homework: "More" }));
    assert.equal(again.queued, false);
    const back = await notes.save(db, scope, req, noteBody({ id: draft.id, title: "Draft first", status: "draft" }));
    assert.equal(back.reviewStatus, "none");
    assert.deepEqual(await row(draft.id), { status: "draft", review_status: "none" });

    // turned off again: a new post isn't queued and the management list says so
    await inspectOn(db, CLASS, false);
    const later = await notes.save(db, scope, req, noteBody({ title: "After off" }));
    assert.equal(later.queued, false);
    const list = await notes.manageList(db, ORG, { q: "After off" });
    assert.deepEqual(list.notes.map((n) => [n.reviewStatus, n.reviewLabel]), [["none", "Not inspected"]]);
    // another class that never turned it on stays out of the queue
    const b = await notes.scopeFor(db, sessionOf(240, "Manager"), CLASS_B);
    const bn = await notes.save(db, b, sessionOf(240, "Manager"), noteBody({ classId: CLASS_B, subjectId: null, title: "Grade 4" }));
    assert.equal(bn.queued, false);
  });
});

test("review: Reviewed or Needs changes with a comment, never by the author, never where the class doesn't inspect, never on a stale version; the teacher hears and keeps the trail; editing re-queues", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    await give(db, 240);
    await inspectOn(db, CLASS, true);
    await q(db, "DELETE FROM notifications WHERE organization_id = $1 AND type LIKE 'lesson_note%'", [ORG]);
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const made = await notes.save(db, scope, teacher, noteBody({ title: "To inspect" }));
    const inspector = { organizationId: ORG, reviewerId: 240, reviewerName: "Mia Manager" };
    const version = async (id) => (await notes.manageDetail(db, ORG, id, 240)).version;
    const status = async (id) => (await q(db, "SELECT review_status FROM lesson_notes WHERE id = $1", [id])).rows[0].review_status;

    // the detail an inspector gets
    const seen = await notes.manageDetail(db, ORG, made.id, 240);
    assert.deepEqual([seen.reviewStatus, seen.canReview, seen.own], ["waiting", true, false]);
    // rules, each refused in words with the right status
    const v = await version(made.id);
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "maybe", comment: "fine", version: v }), (e) => e.status === 400);
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "reviewed", comment: "", version: v }), (e) => e.status === 400 && /comment/i.test(e.message));
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "changes", comment: "  ", version: v }), (e) => e.status === 400 && /what needs to change/i.test(e.message));
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "reviewed", comment: "fine", version: "abc" }), (e) => e.status === 409);
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "reviewed", comment: "fine" }), (e) => e.status === 409);
    await assert.rejects(() => notes.review(db, { ...inspector, reviewerId: 1004 }, made.id, { decision: "reviewed", comment: "my own", version: v }), (e) => e.status === 403, "not their own note");
    assert.equal(await status(made.id), "waiting");
    const draft = await notes.save(db, scope, teacher, noteBody({ title: "Just a draft", status: "draft" }));
    await assert.rejects(() => notes.review(db, inspector, draft.id, { decision: "reviewed", comment: "fine", version: "1" }), (e) => e.status === 404, "drafts aren't reviewed");
    // a class that doesn't inspect
    await inspectOn(db, CLASS, false);
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "reviewed", comment: "fine", version: v }), (e) => e.status === 409);
    const off = await notes.manageDetail(db, ORG, made.id, 240);
    assert.deepEqual([off.canReview, off.reviewStatus], [false, "none"]);
    assert.match(off.why, /doesn't inspect/);
    await inspectOn(db, CLASS, true);
    // a stale version
    await notes.save(db, scope, teacher, noteBody({ id: made.id, title: "To inspect", homework: "Edited after opening" }));
    await assert.rejects(() => notes.review(db, inspector, made.id, { decision: "reviewed", comment: "fine", version: v }), (e) => e.status === 409 && /changed after you opened/.test(e.message));
    // a good one
    const fresh = await version(made.id);
    const done = await notes.review(db, inspector, made.id, { decision: "changes", comment: "  Add the worked example.  ", version: fresh });
    assert.equal(done.comment, "Add the worked example.");
    assert.equal(await status(made.id), "changes");
    await notes.alertAuthor(db, { organizationId: ORG, note: done.note, decision: "changes", comment: done.comment, reviewerName: "Mia Manager" });
    const told = (await q(db, "SELECT recipient_id, type, title, body, link FROM notifications WHERE organization_id = $1 AND type = 'lesson_note_decision'", [ORG])).rows;
    assert.deepEqual(told.map((x) => x.recipient_id), [1004], "only the author");
    assert.match(told[0].title, /^Lesson plan needs changes: To inspect$/);
    assert.match(told[0].body, /Mia Manager: Add the worked example\./);
    assert.match(told[0].link, new RegExp(`^/common/classDashboard/${CLASS}/lesson-plans\\?lessonNote=${made.id}$`));
    // the author sees the trail (who, when, comment); another teacher reading the posted note sees none
    const own = await notes.detail(db, scope, made.id);
    assert.equal(own.reviews.length, 1);
    assert.deepEqual([own.reviews[0].by, own.reviews[0].decision, own.reviews[0].comment], ["Mia Manager", "changes", "Add the worked example."]);
    assert.ok(own.reviews[0].at);
    assert.equal(own.reviewStatus, "changes");
    const colleague = sessionOf(240, "Manager");
    const other = await notes.detail(db, await notes.scopeFor(db, colleague, CLASS), made.id);
    assert.deepEqual([other.reviews.length, other.reviewStatus], [0, "none"], "the trail is the author's and the inspectors'");
    // editing and posting again puts it back in the queue, with the trail kept
    const requeue = await notes.save(db, scope, teacher, noteBody({ id: made.id, title: "To inspect", homework: "Done" }));
    assert.deepEqual([requeue.queued, requeue.requeued, requeue.reviewStatus], [true, true, "waiting"]);
    assert.equal(await status(made.id), "waiting");
    assert.equal((await notes.manageDetail(db, ORG, made.id, 240)).reviews.length, 1, "the trail stays");
    // Reviewed
    const ok = await notes.review(db, inspector, made.id, { decision: "reviewed", comment: "Good lesson.", version: await version(made.id) });
    assert.equal(ok.decision, "reviewed");
    assert.equal(await status(made.id), "reviewed");
    assert.equal((await notes.manageDetail(db, ORG, made.id, 240)).reviews.length, 2);
    // the school's own account (no user id) may review, and is never "the author"
    const school = await notes.review(db, { organizationId: ORG, reviewerId: null, reviewerName: "Managira Int. School" }, made.id, { decision: "reviewed", comment: "Seen by the school.", version: await version(made.id) });
    assert.equal(school.decision, "reviewed");
    // a manager's own note can't be reviewed by them, and a note they didn't write can be
    const manager = sessionOf(240, "Manager");
    const mScope = await notes.scopeFor(db, manager, CLASS);
    const mine = await notes.save(db, mScope, manager, noteBody({ title: "Manager's", subjectId: 2 }));
    assert.equal((await notes.manageDetail(db, ORG, mine.id, 240)).canReview, false);
    assert.match((await notes.manageDetail(db, ORG, mine.id, 240)).why, /You wrote this lesson plan/);
    const mineVersion = await version(mine.id);
    await assert.rejects(() => notes.review(db, inspector, mine.id, { decision: "reviewed", comment: "fine", version: mineVersion }), (e) => e.status === 403);
  });
});

test("Management's list filters by class, subject, teacher, dates, status and search, 20 to a page, and counts what waits", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    await inspectOn(db, CLASS, true);
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const manager = sessionOf(240, "Manager");
    const bScope = await notes.scopeFor(db, manager, CLASS_B);
    const a = await notes.save(db, scope, teacher, noteBody({ title: "Waiting maths", date: "2027-03-02" }));
    const b = await notes.save(db, scope, teacher, noteBody({ title: "Reviewed english", subjectId: 2, date: "2027-03-05" }));
    const c = await notes.save(db, scope, teacher, noteBody({ title: "Changes maths", date: "2027-03-09" }));
    await notes.save(db, bScope, manager, noteBody({ classId: CLASS_B, subjectId: null, title: "Grade four note", date: "2027-03-03" }));
    await notes.save(db, scope, teacher, noteBody({ title: "A draft nobody sees", status: "draft" }));
    const inspector = { organizationId: ORG, reviewerId: 240, reviewerName: "Mia Manager" };
    const ver = async (id) => (await notes.manageDetail(db, ORG, id, 240)).version;
    await notes.review(db, inspector, b.id, { decision: "reviewed", comment: "Very good.", version: await ver(b.id) });
    await notes.review(db, inspector, c.id, { decision: "changes", comment: "Add more.", version: await ver(c.id) });
    const titles = async (filters) => (await notes.manageList(db, ORG, filters)).notes.map((n) => n.title);
    assert.deepEqual((await titles({})).sort(), ["Changes maths", "Grade four note", "Reviewed english", "Waiting maths"], "posted only, never a draft");
    assert.equal((await notes.manageList(db, ORG, {})).notes[0].title, "Waiting maths", "what waits comes first");
    assert.equal((await notes.manageList(db, ORG, {})).waiting, 1);
    assert.deepEqual(await titles({ classId: CLASS_B }), ["Grade four note"]);
    assert.deepEqual((await titles({ subject: "english" })), ["Reviewed english"]);
    assert.deepEqual((await titles({ teacherId: 1004 })).length, 3);
    assert.deepEqual(await titles({ from: "2027-03-04", to: "2027-03-06" }), ["Reviewed english"]);
    assert.deepEqual(await titles({ status: "waiting" }), ["Waiting maths"]);
    assert.deepEqual(await titles({ status: "reviewed" }), ["Reviewed english"]);
    assert.deepEqual(await titles({ status: "changes" }), ["Changes maths"]);
    assert.deepEqual(await titles({ status: "none" }), ["Grade four note"], "a class that doesn't inspect");
    assert.deepEqual(await titles({ q: "changes" }), ["Changes maths"]);
    assert.deepEqual(await titles({ q: "Manager" }), ["Grade four note"], "the teacher's name (the test staff are named by their role)");
    assert.deepEqual(await titles({ from: "not a date", classId: "0x9", teacherId: "abc" }), (await titles({})), "bad values are ignored, not guessed");
    assert.equal((await notes.manageList(db, ORG, { limit: 10 })).limit, 10);
    assert.equal((await notes.manageList(db, ORG, { limit: 7 })).limit, 20, "only the pager's sizes");
    // the filters offer only what exists
    const f = await notes.manageFilters(db, ORG);
    assert.deepEqual(f.classes.map((x) => x.name), ["Grade 3", "Grade 4"]);
    assert.deepEqual(f.subjects, ["English", "Mathematics"]);
    assert.ok(f.teachers.some((x) => x.id === 1004));
    void a;
  });
});

test("a class or subject with lesson plans can't be deleted: recordGuards names them, drafts included", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const guards = require("../utils/recordGuards");
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const { other, klass, subject, user } = await otherSchool(db);
    const req = sessionOf(user, "Manager", other);
    const scope = await notes.scopeFor(db, req, klass);
    const lessonRows = (list) => list.filter((r) => /lesson plan/.test(r.text));
    assert.deepEqual(lessonRows(await guards.savedRecords(db, "class", [klass], other)), [], "nothing yet");
    await notes.save(db, scope, req, { classId: klass, date: TODAY, subjectId: subject, title: "Only a draft", status: "draft" });
    const forClass = await guards.savedRecords(db, "class", [klass], other);
    assert.ok(forClass.some((r) => /1 lesson plan$/.test(r.text)), JSON.stringify(forClass));
    const forSubject = await guards.savedRecords(db, "subject", [subject], other);
    assert.ok(forSubject.some((r) => /1 lesson plan$/.test(r.text)), JSON.stringify(forSubject));
    assert.deepEqual(lessonRows(await guards.savedRecords(db, "class", [klass], ORG)), [], "another school's number says nothing");
  });
});

test("removing: a draft goes; a posted or reviewed note is kept; copies are drafts in classes the person writes in", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const draft = await notes.save(db, scope, teacher, noteBody({ title: "Delete me", status: "draft" }));
    const posted = await notes.save(db, scope, teacher, noteBody({ title: "Keep me" }));
    await assert.rejects(() => notes.remove(db, scope, posted.id), (e) => /Move it back to a draft/.test(e.message));
    await notes.remove(db, scope, draft.id);
    assert.equal((await q(db, "SELECT 1 FROM lesson_notes WHERE id = $1", [draft.id])).rowCount, 0);
    // a draft that was reviewed once is kept
    await q(db, "INSERT INTO lesson_note_reviews (organization_id, note_id, reviewer_id, reviewer_name, decision, comment) VALUES ($1, $2, 240, 'Mia', 'changes', 'Fix')", [ORG, posted.id]);
    await notes.save(db, scope, teacher, noteBody({ id: posted.id, title: "Keep me", status: "draft" }));
    await assert.rejects(() => notes.remove(db, scope, posted.id), (e) => /It has been reviewed/.test(e.message));
    // copy: a new day, same class, a draft with the same words and no files
    const copy = await notes.duplicate(db, scope, teacher, posted.id, { date: "2027-04-01" });
    const row = (await q(db, "SELECT status, review_status, note_date::text AS d, title, created_by FROM lesson_notes WHERE id = $1", [copy.id])).rows[0];
    assert.deepEqual([row.status, row.review_status, row.d, row.title, row.created_by], ["draft", "none", "2027-04-01", "Keep me", 1004]);
    await assert.rejects(() => notes.duplicate(db, scope, teacher, posted.id, { date: "soon" }), (e) => e.status === 400);
    // another class they don't teach is refused; a manager may copy to any class
    await assert.rejects(() => notes.duplicate(db, scope, teacher, posted.id, { date: "2027-04-01", classId: CLASS_B }), (e) => e.status === 403);
    const manager = sessionOf(240, "Manager");
    const mScope = await notes.scopeFor(db, manager, CLASS);
    await notes.save(db, scope, teacher, noteBody({ id: posted.id, title: "Keep me" })); // posted again: a manager may now read it
    const toB = await notes.duplicate(db, mScope, manager, posted.id, { date: "2027-04-02", classId: CLASS_B });
    assert.equal(toB.classId, CLASS_B);
    const subjectOf = (await q(db, "SELECT subject_id FROM lesson_notes WHERE id = $1", [toB.id])).rows[0].subject_id;
    assert.equal(subjectOf, null, "no Mathematics in Grade 4, so no subject");
    const targets = await notes.targets(db, mScope, manager);
    assert.deepEqual(targets.map((c) => c.id).sort(), [146, 147, 148]);
    assert.deepEqual((await notes.targets(db, scope, teacher)).map((c) => c.id), [CLASS]);
    // another teacher can't copy a note they can't read
    await assert.rejects(() => notes.duplicate(db, mScope, manager, copy.id, { date: "2027-04-03" }), (e) => e.status === 404, "a draft of someone else");
  });
});

test("the agenda: posted notes of the class show on their day as items that open the note; subject teachers see only theirs", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    await q(db, "INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, 1) ON CONFLICT DO NOTHING");
    const main = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, main, CLASS);
    await notes.save(db, scope, main, noteBody({ title: "Maths note", date: "2027-03-03" }));
    await notes.save(db, scope, main, noteBody({ title: "English note", subjectId: 2, date: "2027-03-03" }));
    await notes.save(db, scope, main, noteBody({ title: "A draft", date: "2027-03-03", status: "draft" }));
    await notes.save(db, scope, main, noteBody({ title: "Outside the week", date: "2027-05-03" }));
    const feed = await agenda.feed(db, await agenda.scopeFor(db, main, CLASS), { start: "2027-03-01", end: "2027-03-08", fresh: true });
    const items = feed.filter((i) => i.layer === "lessonnote");
    assert.deepEqual(items.map((i) => i.title).sort(), ["English note", "Maths note"]);
    items.forEach((i) => { assert.equal(i.openable, true); assert.equal(i.editable, false); assert.equal(i.date, "2027-03-03"); assert.ok(typeof i.recordId === "number"); });
    assert.equal(items.find((i) => i.title === "Maths note").subtitle, "Lesson plan · Mathematics");
    assert.equal(items.find((i) => i.title === "Maths note").note, "Compare fractions");
    // the other teacher of a subject
    const tess = sessionOf(1005, "Teacher");
    const tessFeed = await agenda.feed(db, await agenda.scopeFor(db, tess, CLASS), { start: "2027-03-01", end: "2027-03-08", fresh: true });
    assert.deepEqual(tessFeed.filter((i) => i.layer === "lessonnote").map((i) => i.title), ["Maths note"]);
    // the button in the header: the meta says so
    const meta = await agenda.metaFor(db, await agenda.scopeFor(db, main, CLASS));
    assert.equal(meta.lessonNotes, true);
  });
  await inRolledBack(async (db) => {
    const main = sessionOf(1004, "Teacher");
    const meta = await agenda.metaFor(db, await agenda.scopeFor(db, main, CLASS));
    assert.equal(meta.lessonNotes, false, "no button while the feature is off");
    const feed = await agenda.feed(db, await agenda.scopeFor(db, main, CLASS), { start: "2027-03-01", end: "2027-03-08", fresh: true });
    assert.equal(feed.filter((i) => i.layer === "lessonnote").length, 0);
  }, { lessonNotes: false });
});

test("families see a posted note on the agenda only where the class shares Lesson plans, as a plain line: title, subject and the homework", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const main = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, main, CLASS);
    await notes.save(db, scope, main, noteBody({ title: "Family visible", date: "2027-03-03", objectives: "Secret objectives", bodyHtml: "<p>Secret body</p>", homework: "Read page 4" }));
    await notes.save(db, scope, main, noteBody({ title: "A draft", date: "2027-03-03", status: "draft", toParents: true }));
    await q(db, "UPDATE lesson_notes SET to_parents = TRUE WHERE title = 'Family visible'");
    const student = { id: 1, classId: CLASS, termId: 101 };
    const ask = (audience) => agenda.familyFeed(db, { organizationId: ORG, student, audience, start: "2027-03-01", end: "2027-03-08" });
    const titles = (res) => res.items.filter((i) => i.layer === "lessonnote").map((i) => i.title);
    // off by default for both
    assert.deepEqual(titles(await ask("parents")), []);
    assert.deepEqual(titles(await ask("students")), []);
    await q(db, `INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb)
                 ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings`, [ORG, CLASS, JSON.stringify({ lessonPlans: true, parents: { lessonNotes: true } })]);
    require("../utils/classSettings").forget(ORG);
    const parents = await ask("parents");
    assert.deepEqual(titles(parents), ["Family visible"]);
    assert.deepEqual(titles(await ask("students")), [], "each audience has its own switch");
    const item = parents.items.find((i) => i.layer === "lessonnote");
    assert.equal(item.openable, false);
    assert.equal(item.subtitle, "Lesson plan · Mathematics");
    // the homework line is its own to-do on the agenda, not a line on the note
    assert.ok(parents.items.some((i) => i.layer === "homework" && i.title === "Read page 4" && i.kind === "todo"));
    assert.ok(!JSON.stringify(parents).includes("Secret"), "never the objectives or the body");
    assert.ok(!JSON.stringify(parents).includes("A draft"));
    // the Agenda row off hides the teacher's own agenda items, not a note the class shares (its own switch decides)
    await q(db, "UPDATE class_settings SET settings = settings || $3::jsonb WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS, JSON.stringify({ parents: { lessonNotes: true, agenda: false } })]);
    require("../utils/classSettings").forget(ORG);
    assert.deepEqual(titles(await ask("parents")), ["Family visible"]);
  });
});

test("files on a note: kept privately, opened only by people who may read the note, and an inspector reads posted notes' files only", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const files = require("../utils/lessonNoteFiles");
  await inRolledBack(async (db) => {
    const store = stubStorage();
    files.setStorage(store);
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const posted = await notes.save(db, scope, teacher, noteBody({ title: "With files" }));
    const draft = await notes.save(db, scope, teacher, noteBody({ title: "Draft with files", status: "draft" }));
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF");
    const added = await notes.addFiles(db, scope, posted.id, [upload("plan.pdf", pdf), upload("evil.exe", Buffer.from("MZ\x90\x00"))]);
    assert.equal(added.added, 1);
    assert.equal(added.errors.length, 1);
    await notes.addFiles(db, scope, draft.id, [upload("secret.pdf", pdf)]);
    const [{ id: fileId, storage_key: key }] = (await q(db, "SELECT id, storage_key FROM lesson_note_files WHERE note_id = $1", [posted.id])).rows;
    assert.match(key, new RegExp(`^lesson-notes/${ORG}/${posted.id}/`));
    const [{ id: draftFile }] = (await q(db, "SELECT id FROM lesson_note_files WHERE note_id = $1", [draft.id])).rows;
    // a limit of five
    for (let i = 0; i < 4; i += 1) await notes.addFiles(db, scope, posted.id, [upload(`extra${i}.pdf`, pdf)]);
    const full = await notes.addFiles(db, scope, posted.id, [upload("one-too-many.pdf", pdf)]);
    assert.equal(full.added, 0);
    assert.match(full.errors[0], /up to 5 files/);
    // who opens what
    assert.equal((await notes.fileFor(db, scope, posted.id, fileId)).storage_key, key, "the author");
    const manager = sessionOf(240, "Manager");
    const mScope = await notes.scopeFor(db, manager, CLASS);
    assert.equal((await notes.fileFor(db, mScope, posted.id, fileId)).storage_key, key, "a posted note's file, for someone who may open the class");
    await assert.rejects(() => notes.fileFor(db, mScope, draft.id, draftFile), (e) => e.status === 404, "a draft's file is private");
    await assert.rejects(() => notes.fileFor(db, scope, draft.id, fileId), (e) => e.status === 404, "a file of another note");
    await assert.rejects(() => notes.fileFor(db, scope, posted.id, "0x9"), (e) => e.status === 404);
    assert.equal((await notes.manageFile(db, ORG, posted.id, fileId)).storage_key, key, "an inspector");
    await assert.rejects(() => notes.manageFile(db, ORG, draft.id, draftFile), (e) => e.status === 404, "an inspector never reads a draft's file");
    // the author adds or removes, and so does a manager of the school (never another teacher: see "a manager's edit rights")
    const byManager = await notes.addFiles(db, mScope, draft.id, [upload("manager.pdf", pdf)]);
    assert.equal(byManager.added, 1, "a manager may add a file: " + JSON.stringify(byManager.errors));
    const managerFile = (await q(db, "SELECT id FROM lesson_note_files WHERE note_id = $1 AND file_name = 'manager.pdf'", [draft.id])).rows[0].id;
    await files.discard([await notes.removeFile(db, mScope, draft.id, managerFile)]);
    const gone = await notes.removeFile(db, scope, posted.id, fileId);
    await files.discard([gone]);
    assert.ok(!store.kept.has(key), "removed from storage");
    // a draft with files is removed with its files
    const removal = await notes.remove(db, scope, draft.id);
    await files.discard(removal.files);
    assert.equal([...store.kept.keys()].filter((k) => k.includes(`/${draft.id}/`)).length, 0);
  });
});

test("the school's own account reads and reviews through Management but writes nothing; a missing table says so and breaks nothing", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const modulePath = require.resolve("../utils/lessonNotes");
  const saved = require.cache[modulePath];
  delete require.cache[modulePath];
  const fresh = require("../utils/lessonNotes");
  const missing = { query: async () => { const e = new Error("no table"); e.code = "42P01"; throw e; } };
  assert.equal(await fresh.ready(missing), false);
  await assert.rejects(() => fresh.manageList(missing, 1, {}), (e) => e.status === 503);
  const scope = { organizationId: 1, classId: 1, className: "X", userId: 1, role: "teacher", manager: true, member: true, whole: true };
  await assert.rejects(() => fresh.save(missing, scope, { session: {} }, { title: "t", date: "2027-03-01" }), (e) => e.status === 503);
  assert.deepEqual(await fresh.agendaItems(missing, scope, { start: "2027-03-01", end: "2027-03-08" }), []);
  if (saved) require.cache[modulePath] = saved; else delete require.cache[modulePath];
});

test("the permission is checked for the panel: holders and the school's own account, not a supervisor without it", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    await give(db, 240);
    const can = async (req) => notes.manageAccess(db, req);
    assert.equal(await can(sessionOf(240, "Manager")), true, "a manager who was given it");
    assert.equal(await can(sessionOf(1006, "Supervisor")), false, "a supervisor without it");
    assert.equal(await can(sessionOf(1004, "Teacher")), false);
    assert.equal(await can({ session: { userRole: "Manager", accountType: "Organization", organizationId: ORG } }), true, "the school's own account");
    await give(db, 1006);
    assert.equal(await can(sessionOf(1006, "Supervisor")), true, "a supervisor a manager gave it to");
    await q(db, "DELETE FROM user_permissions WHERE user_id = 1006 AND permission_key = 'inspect_lesson_notes'");
    require("../middleware/permissionMiddleware").invalidateUserPermissionCache(ORG, 1006);
    assert.equal(await can(sessionOf(1006, "Supervisor")), false, "unticking really removes it");
  });
  await inRolledBack(async (db) => {
    await give(db, 240);
    assert.equal(await notes.manageAccess(db, sessionOf(240, "Manager")), false, "feature off, no panel");
  }, { lessonNotes: false });
});

// ---- a lesson plan as a resource of a question set ------------------------------------------------

test("wiring: the resource is a reference by id, picked in the Resources box and opened through signed-in family routes", () => {
  const sql = read("database/migrations/2027-02-19_resource_lesson_notes.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS lesson_note_id INTEGER/);
  assert.ok(!/DROP |DELETE FROM|UPDATE /i.test(sql.replace(/--[^\n]*/g, "")));
  const resources = read("utils/lessonNoteResources.js");
  assert.match(resources, /VALUES \(\$1, \$2, \$3, '', NULL, \$4, \$5\)/, "no storage address on the row");
  assert.ok(!/review_status|lesson_note_reviews|reviewer/.test(resources.replace(/\/\/[^\n]*/g, "")), "the family code never reads a review");
  assert.match(read("utils/parentResources.js"), /to_jsonb\(r\) ->> 'lesson_note_id'/, "runs before the migration");
  assert.match(read("utils/parentResources.js"), /family \? await resources\.forFamily\(.*\) : all\.filter\(\(row\) => !row\.lessonNoteId\)/, "a caller that doesn't say who reads never gets one");
  assert.match(read("routes/guardianRoute.js"), /\/child\/lesson-note\/:resourceId\(\\\\d\+\)", isGuardianAuthenticated/);
  assert.match(read("routes/guardianRoute.js"), /\/child\/lesson-note\/:resourceId\(\\\\d\+\)\/file\/:fileId\(\\\\d\+\)", isGuardianAuthenticated/);
  assert.match(read("routes/studentRoute.js"), /lesson-note\/:resourceId\(\\\\d\+\)", isStudentAuthenticated/);
  assert.match(read("routes/commonRoute.js"), /parent-portal\/lesson-notes", \.\.\.parentPortalGuards, questionScope/);
  assert.match(read("routes/commonRoute.js"), /parent-portal\/lesson-note", \.\.\.parentPortalGuards, express\.json\(\), questionScope/);
  const picker = read("public/js/setResources.js");
  assert.match(picker, /Add a lesson plan/);
  assert.match(picker, /window\.__lessonNoteResources/);
  const view = read("views/partials/familyLessonNote.ejs");
  assert.deepEqual((view.match(/<%-[^%]*%>/g) || []).filter((x) => !/note\.bodyHtml|navIcon/.test(x)), [], "only the cleaned body is printed raw");
});

async function resourceFixtures(db, { show = true, students = false } = {}) {
  const assessment = (await q(db, `INSERT INTO assessments (title,class_id,subject_id,organization_id,term_id,max_score,edit_window_start,edit_window_end,is_active)
    VALUES ('T Resource test',$2,1,$1,101,20,'2027-03-01 08:00+00','2027-03-30 15:00+00',true) RETURNING assessment_id`, [ORG, CLASS])).rows[0].assessment_id;
  const set = (await q(db, `INSERT INTO assessment_question_sets (organization_id, term_id, class_id, subject_id, assessment_id, set_title, review_status, is_active, show_on_parent_portal, students_see_resources)
    VALUES ($1, 101, $2, 1, $3, 'T set', 'approved', TRUE, $4, $5) RETURNING question_set_id`, [ORG, CLASS, assessment, show, students])).rows[0].question_set_id;
  return { assessment, set };
}
const shareWith = async (db, audience, on = true, classId = CLASS) => {
  await q(db, `INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb)
               ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = jsonb_set(COALESCE(class_settings.settings, '{}'::jsonb), ARRAY[$4::text], COALESCE(class_settings.settings -> $4, '{}'::jsonb) || $5::jsonb)`,
  [ORG, classId, "{}", audience, JSON.stringify({ lessonNotes: on })]);
  require("../utils/classSettings").forget(ORG);
};
const hasResourceColumn = async (db) => (await q(db, "SELECT 1 FROM information_schema.columns WHERE table_name = 'assessment_set_resources' AND column_name = 'lesson_note_id'")).rowCount > 0;

test("picking: a teacher adds only their own posted notes of the set's class and subject; a manager any; one note once", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const resources = require("../utils/lessonNoteResources");
  await inRolledBack(async (db) => {
    if (!(await hasResourceColumn(db))) return t.skip("needs 2027-02-19_resource_lesson_notes.sql");
    await q(db, "INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, 1) ON CONFLICT DO NOTHING");
    const { set, assessment } = await resourceFixtures(db);
    const tom = sessionOf(1004, "Teacher"), tess = sessionOf(1005, "Teacher"), mia = sessionOf(240, "Manager");
    const make = async (req, extra) => (await notes.save(db, await notes.scopeFor(db, req, CLASS), req, noteBody(extra))).id;
    const mine = await make(tom, { title: "Tom's fractions", date: "2027-03-04" });
    const mineNoSubject = await make(tom, { title: "Tom's general", subjectId: null, date: "2027-03-05" });
    const english = await make(tom, { title: "Tom's English", subjectId: 2 });
    const draft = await make(tom, { title: "Tom's draft", status: "draft" });
    const tessNote = await make(tess, { title: "Tess's maths", subjectId: 1 });
    const otherClass = (await notes.save(db, await notes.scopeFor(db, mia, CLASS_B), mia, noteBody({ classId: CLASS_B, subjectId: null, title: "Grade 4 note" }))).id;
    const asTom = { organizationId: ORG, userId: 1004, manager: false };
    // the picker: own, posted, this class, this subject or none; searched by topic or date
    const list = async (who, extra) => (await resources.candidates(db, { ...who, questionSetId: set, ...extra })).notes.map((n) => n.title).sort();
    assert.deepEqual(await list(asTom), ["Tom's fractions", "Tom's general"]);
    assert.deepEqual(await list(asTom, { q: "gener" }), ["Tom's general"]);
    assert.deepEqual(await list(asTom, { q: "2027-03-04" }), ["Tom's fractions"]);
    assert.deepEqual(await list(asTom, { q: "%" }), [], "a % is a character");
    assert.deepEqual(await list({ organizationId: ORG, userId: 240, manager: true }), ["Tess's maths", "Tom's fractions", "Tom's general"], "a manager: any posted note of the class");
    assert.deepEqual((await resources.candidates(db, { ...asTom, assessmentId: assessment })).notes.map((n) => n.title).sort(), ["Tom's fractions", "Tom's general"], "before the set is saved, by its assessment");
    // adding
    const added = await resources.add(db, { ...asTom, questionSetId: set, noteId: mine });
    assert.equal(added.lessonNote.available, true);
    assert.equal(added.url, null);
    assert.equal((await resources.add(db, { ...asTom, questionSetId: set, noteId: mine })).id, added.id, "the same note is one resource");
    assert.equal((await q(db, "SELECT count(*)::int n FROM assessment_set_resources WHERE question_set_id = $1", [set])).rows[0].n, 1);
    const row = (await q(db, "SELECT file_name, file_url, file_key, lesson_note_id FROM assessment_set_resources WHERE resource_id = $1", [added.id])).rows[0];
    assert.deepEqual([row.file_url, row.file_key, row.lesson_note_id], ["", null, mine], "a reference: no address, no copy");
    assert.equal((await list(asTom)).includes("Tom's fractions"), true);
    assert.equal((await resources.candidates(db, { ...asTom, questionSetId: set })).notes.find((n) => n.title === "Tom's fractions").added, true, "marked as added");
    await resources.add(db, { ...asTom, questionSetId: set, noteId: mineNoSubject });
    const refuse = (who, noteId, status, why) => assert.rejects(() => resources.add(db, { questionSetId: set, noteId, ...who }), (e) => e.status === status, why);
    await refuse(asTom, tessNote, 403, "another teacher's note");
    await refuse(asTom, otherClass, 400, "another class's note");
    await refuse(asTom, english, 400, "another subject's note");
    await refuse(asTom, draft, 404, "a draft");
    await refuse(asTom, "0x9", 404, "a bad id");
    await refuse({ organizationId: ORG, userId: 1005, manager: false }, mine, 403, "a colleague of the subject can't add Tom's note");
    const byManager = await resources.add(db, { organizationId: ORG, questionSetId: set, noteId: tessNote, userId: 240, manager: true });
    assert.ok(byManager.id);
    // another school
    const { other, klass, subject, user } = await otherSchool(db);
    const theirs = sessionOf(user, "Manager", other);
    const theirNote = (await notes.save(db, await notes.scopeFor(db, theirs, klass), theirs, { classId: klass, date: TODAY, subjectId: subject, title: "Their note", objectives: "x", status: "posted" })).id;
    await refuse({ organizationId: ORG, userId: 240, manager: true }, theirNote, 404, "another school's note");
    await assert.rejects(() => resources.add(db, { organizationId: other, userId: user, manager: true, questionSetId: set, noteId: theirNote }), (e) => e.status === 404, "another school's set");
    // removal: the existing remove, and the note stays
    assert.equal(await require("../utils/parentResources").removeFile(db, ORG, added.id), true);
    assert.equal((await q(db, "SELECT 1 FROM lesson_notes WHERE id = $1", [mine])).rowCount, 1, "removing the resource keeps the note");
    // the teacher's list names the topic and day, read live from the note
    await q(db, "UPDATE lesson_notes SET title = 'Renamed topic' WHERE id = $1", [mineNoSubject]);
    const settings = await require("../utils/parentResources").readSettings(db, ORG, set);
    const general = settings.files.find((f) => f.lessonNote && f.lessonNote.id === mineNoSubject);
    assert.deepEqual([general.name, general.lessonNote.date, general.lessonNote.available, general.link], ["Renamed topic", "2027-03-05", true, false]);
    // unposting it: the teacher's list says so
    await q(db, "UPDATE lesson_notes SET status = 'draft' WHERE id = $1", [mineNoSubject]);
    assert.equal((await require("../utils/parentResources").readSettings(db, ORG, set)).files.find((f) => f.lessonNote && f.lessonNote.id === mineNoSubject).lessonNote.available, false);
  });
});

test("families: a shared lesson plan opens only by the set's flags and the class's Share with, read only, never with a review", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const resources = require("../utils/lessonNoteResources");
  const parentResources = require("../utils/parentResources");
  await inRolledBack(async (db) => {
    if (!(await hasResourceColumn(db))) return t.skip("needs 2027-02-19_resource_lesson_notes.sql");
    const { set } = await resourceFixtures(db, { show: true, students: true });
    const tom = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, tom, CLASS);
    await inspectOn(db, CLASS, true);
    const note = (await notes.save(db, scope, tom, noteBody({ title: "Shared fractions", bodyHtml: '<p>Hello <strong>class</strong></p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a>', objectives: "Compare <b>fractions</b>", homework: "Page 4" }))).id;
    await q(db, "INSERT INTO lesson_note_reviews (organization_id, note_id, reviewer_id, reviewer_name, decision, comment) VALUES ($1, $2, 240, 'Mia Manager', 'changes', 'SECRET REVIEWER COMMENT')", [ORG, note]);
    const res = await resources.add(db, { organizationId: ORG, questionSetId: set, noteId: note, userId: 1004, manager: false });
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF");
    const store = stubStorage();
    require("../utils/lessonNoteFiles").setStorage(store);
    await notes.addFiles(db, scope, note, [upload("worksheet.pdf", pdf)]);
    const fileId = (await q(db, "SELECT id FROM lesson_note_files WHERE note_id = $1", [note])).rows[0].id;
    const ask = (audience, extra) => resources.familyNote(db, { organizationId: ORG, resourceId: res.id, audience, classId: CLASS, ...extra });
    const list = (audience) => parentResources.filesForSets(db, ORG, [set], { audience, classId: CLASS });
    // Share with › Lesson plans is off for both until the school turns it on: nothing opens, nothing is listed
    assert.equal(await ask("parents"), null);
    assert.equal(await ask("students"), null);
    assert.deepEqual(await list("parents"), []);
    assert.deepEqual(await list("students"), []);
    assert.deepEqual(await parentResources.filesForSets(db, ORG, [set]), [], "a caller that doesn't say who reads never gets one");
    // parents on, students off
    await shareWith(db, "parents", true);
    assert.equal(await ask("students"), null, "each audience has its own switch");
    const parents = await ask("parents");
    assert.deepEqual([parents.title, parents.subject, parents.date, parents.homework], ["Shared fractions", "Mathematics", TODAY, "Page 4"]);
    assert.equal(parents.setId, set);
    assert.deepEqual((await list("parents")).map((f) => [f.name, f.lessonNote.available, f.link]), [["Shared fractions", true, false]]);
    assert.deepEqual(await list("students"), []);
    // nothing of the review or the inspection reaches a family
    const dump = JSON.stringify([parents, await list("parents")]);
    assert.ok(!/SECRET|reviewer|Mia Manager|changes|waiting|review|inspect/i.test(dump), dump);
    // text people typed: formatting only
    assert.ok(/<strong>class<\/strong>/.test(parents.bodyHtml));
    assert.ok(!/<script|<img|onerror|javascript:/i.test(parents.bodyHtml), parents.bodyHtml);
    // the file inside it
    assert.equal((await resources.familyNoteFile(db, { organizationId: ORG, resourceId: res.id, audience: "parents", classId: CLASS, fileId })).file_name, "worksheet.pdf");
    assert.equal(await resources.familyNoteFile(db, { organizationId: ORG, resourceId: res.id, audience: "students", classId: CLASS, fileId }), null, "students' switch is off");
    assert.equal(await resources.familyNoteFile(db, { organizationId: ORG, resourceId: res.id, audience: "parents", classId: CLASS, fileId: fileId + 999 }), null);
    // both on
    await shareWith(db, "students", true);
    assert.ok(await ask("students"));
    assert.equal((await list("students")).length, 1);
    // another class's family (the set isn't theirs), another school
    assert.equal(await ask("parents", { classId: CLASS_B }), null);
    const { other } = await otherSchool(db);
    assert.equal(await resources.familyNote(db, { organizationId: other, resourceId: res.id, audience: "parents", classId: CLASS }), null);
    // the old routes never serve a note's row as a file
    assert.equal(await parentResources.fileById(db, ORG, res.id), null);
    // unposted: no longer available, nothing opens
    await q(db, "UPDATE lesson_notes SET status = 'draft' WHERE id = $1", [note]);
    const gone = await ask("parents");
    assert.deepEqual([gone.gone, gone.setId], [true, set]);
    assert.ok(!JSON.stringify(gone).includes("Shared fractions"));
    assert.equal((await list("parents"))[0].lessonNote.available, false);
    assert.equal(await resources.familyNoteFile(db, { organizationId: ORG, resourceId: res.id, audience: "parents", classId: CLASS, fileId }), null, "its files stay closed");
    // deleted
    await q(db, "DELETE FROM lesson_notes WHERE id = $1", [note]);
    assert.equal((await ask("parents")).gone, true);
    assert.equal((await list("parents"))[0].lessonNote.available, false);
    // a note moved to another class or subject after it was added no longer opens
    const again = (await notes.save(db, scope, tom, noteBody({ title: "Second" }))).id;
    const res2 = await resources.add(db, { organizationId: ORG, questionSetId: set, noteId: again, userId: 1004, manager: false });
    await q(db, "UPDATE lesson_notes SET subject_id = 2 WHERE id = $1", [again]);
    assert.equal((await resources.familyNote(db, { organizationId: ORG, resourceId: res2.id, audience: "parents", classId: CLASS })).gone, true);
    // the feature off
    await q(db, "UPDATE lesson_notes SET subject_id = 1 WHERE id = $1", [again]);
    assert.ok(await resources.familyNote(db, { organizationId: ORG, resourceId: res2.id, audience: "parents", classId: CLASS }));
  });
  await inRolledBack(async (db) => {
    if (!(await hasResourceColumn(db))) return;
    const features = require("../utils/shards/features");
    assert.equal(await resources.familyNote(db, { organizationId: ORG, resourceId: 1, audience: "parents", classId: CLASS }), null, "feature off");
    void features;
  }, { lessonNotes: false });
});

test("a set's resources and the portal flags: parents need show_on_parent_portal, students the test's resources flag", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const resources = require("../utils/lessonNoteResources");
  const parentResources = require("../utils/parentResources");
  await inRolledBack(async (db) => {
    if (!(await hasResourceColumn(db))) return t.skip("needs 2027-02-19_resource_lesson_notes.sql");
    const hidden = await resourceFixtures(db, { show: false, students: false });
    const tom = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, tom, CLASS);
    const id = (await notes.save(db, scope, tom, noteBody({ title: "Flagged" }))).id;
    await resources.add(db, { organizationId: ORG, questionSetId: hidden.set, noteId: id, userId: 1004, manager: false });
    await shareWith(db, "parents", true);
    await shareWith(db, "students", true);
    // the parents' list of sets (the gate the parent routes use) leaves the set out while it isn't shown to parents
    const shownTo = async () => (await parentResources.termSetsForChild(db, ORG, 1, CLASS, 101)).map((r) => Number(r.question_set_id));
    assert.ok(!(await shownTo()).includes(hidden.set), "not shown to parents");
    assert.equal((await parentResources.studentExtras(db, ORG, hidden.set)).students, false, "not shown to students");
    await q(db, "UPDATE assessment_question_sets SET show_on_parent_portal = TRUE WHERE question_set_id = $1", [hidden.set]);
    assert.ok((await shownTo()).includes(hidden.set));
    await q(db, "UPDATE assessment_question_sets SET students_see_resources = TRUE WHERE question_set_id = $1", [hidden.set]);
    assert.equal((await parentResources.studentExtras(db, ORG, hidden.set)).students, true);
  });
});

// ---- a note covers a day, a week or a range; who sees it and from when; posting to other classes ----

test("wiring: the form offers One day, A week and Date range, and builds no agenda or handouts", () => {
  const form = read("public/js/lessonNotes.js");
  assert.match(form, /label: 'One day', value: 'day'/);
  assert.match(form, /label: 'A week', value: 'week'/);
  assert.match(form, /label: 'Date range', value: 'range'/);
  assert.match(form, /Save and post/);
  assert.match(form, /Save draft/);
  assert.match(form, /Visible to students/);
  assert.match(form, /Visible to parents/);
  assert.match(form, /Post to other classes/);
  assert.ok(!/build (an )?agenda|handout/i.test(form + read("utils/lessonNotes.js") + read("controllers/lessonNotesController.js")), "no agenda builder and no handouts yet");
  assert.ok(!/lesson_notes|lessonNotes/.test(read("controllers/familyCalendarController.js")), "not wired into the parent and student calendars");
  assert.match(read("database/migrations/2027-02-18_lesson_notes.sql"), /end_date\s+DATE/);
  assert.match(read("database/migrations/2027-02-18_lesson_notes.sql"), /to_students\s+BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(read("database/migrations/2027-02-18_lesson_notes.sql"), /ADD COLUMN IF NOT EXISTS visible_from DATE/);
  // the title is the teacher's own words: drawn as text everywhere
  assert.match(read("views/common/lessonNoteReview.ejs"), /<h1><%= note\.title %><\/h1>/);
});

test("a day, a week (Monday to Friday) or a range, checked: the last day can't come first and a range is at most the longest term", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const row = async (id) => (await q(db, "SELECT note_date::text AS s, end_date::text AS e, span, visible_from::text AS v, to_students, to_parents FROM lesson_notes WHERE id = $1", [id])).rows[0];
    const day = await notes.save(db, scope, teacher, noteBody({ date: "2027-03-03" }));
    assert.deepEqual((({ s, e, span }) => ({ s, e, span }))(await row(day.id)), { s: "2027-03-03", e: "2027-03-03", span: "day" });
    // a week: any day of it picks Monday to Friday
    for (const picked of ["2027-03-01", "2027-03-03", "2027-03-05", "2027-03-07"]) {
      const week = await notes.save(db, scope, teacher, noteBody({ span: "week", date: picked }));
      const r = await row(week.id);
      assert.deepEqual([r.s, r.e, r.span], ["2027-03-01", "2027-03-05", "week"], `picked ${picked}`);
    }
    const range = await notes.save(db, scope, teacher, noteBody({ span: "range", date: "2027-03-10", endDate: "2027-03-24" }));
    assert.deepEqual([(await row(range.id)).s, (await row(range.id)).e], ["2027-03-10", "2027-03-24"]);
    assert.equal((await notes.save(db, scope, teacher, noteBody({ span: "range", date: "2027-03-10", endDate: "2027-03-10" }))).status, "posted", "a range of one day is fine");
    const refuses = (body, pattern) => assert.rejects(() => notes.save(db, scope, teacher, noteBody(body)), (e) => e.status === 400 && pattern.test(e.message), JSON.stringify(body));
    await refuses({ span: "range", date: "2027-03-10", endDate: "2027-03-09" }, /can't be before the first day/);
    await refuses({ span: "range", date: "2027-03-10" }, /last day/);
    await refuses({ span: "range", date: "", endDate: "2027-03-09" }, /first day/);
    await refuses({ span: "week", date: "nonsense" }, /Pick the week/);
    await refuses({ date: "2027-02-30" }, /Pick the day/);
    await refuses({ visibleFrom: "soon" }, /becomes visible/);
    const longest = (await q(db, "SELECT COALESCE(MAX(end_date - start_date + 1), 0)::int AS n FROM terms WHERE organization_id = $1 AND start_date IS NOT NULL AND end_date IS NOT NULL", [ORG])).rows[0].n || 130;
    const addDays = (k, n) => new Date(Date.parse(`${k}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    assert.ok((await notes.save(db, scope, teacher, noteBody({ span: "range", date: "2027-01-04", endDate: addDays("2027-01-04", longest - 1) }))).id, "exactly one term is fine");
    await refuses({ span: "range", date: "2027-01-04", endDate: addDays("2027-01-04", longest) }, /at most \d+ days/);
    // visibility: defaults to today, hidden choices saved as given
    const vis = await notes.save(db, scope, teacher, noteBody({ toStudents: true, toParents: false, visibleFrom: "2027-04-01" }));
    const v = await row(vis.id);
    assert.deepEqual([v.v, v.to_students, v.to_parents], ["2027-04-01", true, false]);
    // "today" is the school's own day (utils/schoolTime.js), not the database's
    const today = require("../utils/schoolTime").todayKey(scope.organizationId);
    assert.equal((await row(day.id)).v, today, "visible from today when nothing was chosen");
    // editing keeps the period kind and changes it on request
    await notes.save(db, scope, teacher, noteBody({ id: day.id, span: "week", date: "2027-03-17" }));
    assert.deepEqual([(await row(day.id)).s, (await row(day.id)).e, (await row(day.id)).span], ["2027-03-15", "2027-03-19", "week"]);
    // the list shows the range and the visibility
    const list = (await notes.list(db, scope, { q: "Fractions" })).notes.find((n) => n.id === range.id);
    assert.deepEqual([list.rangeLabel, list.span, list.startDate, list.endDate], ["Mar 10 to Mar 24", "range", "2027-03-10", "2027-03-24"]);
    const weekRow = (await notes.list(db, scope, {})).notes.find((n) => n.id === day.id);
    assert.equal(weekRow.rangeLabel, "Week of Mar 15");
    assert.deepEqual([(await notes.detail(db, scope, vis.id)).toStudents, (await notes.detail(db, scope, vis.id)).visibleFrom], [true, "2027-04-01"]);
    // a copy keeps the kind of period from its new day
    const copy = await notes.duplicate(db, scope, teacher, day.id, { date: "2027-05-05" });
    assert.deepEqual([(await row(copy.id)).s, (await row(copy.id)).e, (await row(copy.id)).span], ["2027-05-03", "2027-05-07", "week"]);
    const rangeCopy = await notes.duplicate(db, scope, teacher, range.id, { date: "2027-06-01" });
    assert.deepEqual([(await row(rangeCopy.id)).s, (await row(rangeCopy.id)).e], ["2027-06-01", "2027-06-15"]);
  });
});

test("the agenda: a day note on its day, a week or a range on each school day as one plain item, nothing on weekends", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    await notes.save(db, scope, teacher, noteBody({ title: "Day note", date: "2027-03-03" }));
    await notes.save(db, scope, teacher, noteBody({ title: "Week note", span: "week", date: "2027-03-08" }));
    await notes.save(db, scope, teacher, noteBody({ title: "Range note", span: "range", date: "2027-03-18", endDate: "2027-03-23" }));
    await notes.save(db, scope, teacher, noteBody({ title: "A draft week", span: "week", date: "2027-03-08", status: "draft" }));
    const items = await notes.agendaItems(db, scope, { start: "2027-03-01", end: "2027-03-29" });
    const on = (title) => items.filter((i) => i.title.includes(title)).map((i) => i.date);
    assert.deepEqual(on("Day note"), ["2027-03-03"]);
    assert.deepEqual(on("Week note"), ["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12"]);
    assert.deepEqual(on("Range note"), ["2027-03-18", "2027-03-19", "2027-03-22", "2027-03-23"], "Thursday, Friday, Monday, Tuesday: no Saturday or Sunday");
    assert.ok(!on("draft").length);
    const week = items.find((i) => i.title.includes("Week note"));
    assert.equal(week.title, "Week note");
    assert.equal(week.subtitle, "Lesson plan · Mathematics · Week of Mar 8");
    assert.equal(items.find((i) => i.title.includes("Range note")).subtitle, "Lesson plan · Mathematics · Mar 18 to Mar 23");
    assert.equal(items.find((i) => i.title === "Day note").subtitle, "Lesson plan · Mathematics");
    assert.ok(items.every((i) => ["lessonnote", "homework"].includes(i.layer) && i.openable === true && typeof i.recordId === "number"));
    // only the days inside the window
    assert.deepEqual((await notes.agendaItems(db, scope, { start: "2027-03-10", end: "2027-03-12" })).filter((i) => i.title.includes("Week note")).map((i) => i.date), ["2027-03-10", "2027-03-11"]);
    // through the agenda's own feed, for a week the range crosses
    const feed = await agenda.feed(db, await agenda.scopeFor(db, teacher, CLASS), { start: "2027-03-15", end: "2027-03-22", fresh: true });
    assert.deepEqual(feed.filter((i) => i.layer === "lessonnote").map((i) => i.date), ["2027-03-18", "2027-03-19"]);
  });
});

test("families and students: each audience needs its own yes on the note, the class's Share with and the visible-from day; the title, subject and homework only", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const agenda = require("../utils/classAgenda");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const mk = (extra) => notes.save(db, scope, teacher, noteBody({ date: "2027-03-03", ...extra }));
    await mk({ title: "Parents only", toParents: true });
    await mk({ title: "Students only", toStudents: true });
    await mk({ title: "Both", toParents: true, toStudents: true, span: "week" });
    await mk({ title: "Neither" });
    await mk({ title: "Not yet", toParents: true, toStudents: true, visibleFrom: "2099-01-01" });
    await mk({ title: "A draft for both", toParents: true, toStudents: true, status: "draft" });
    await q(db, "INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ lessonPlans: true, parents: { lessonNotes: true }, students: { lessonNotes: true } })]);
    require("../utils/classSettings").forget(ORG);
    const ask = async (audience) => (await agenda.familyFeed(db, { organizationId: ORG, student: { id: 1, classId: CLASS, termId: 101 }, audience, start: "2027-03-01", end: "2027-03-08" })).items.filter((i) => i.layer === "lessonnote").map((i) => i.title).sort();
    assert.deepEqual(await ask("parents"), ["Parents only", "Both", "Both", "Both", "Both", "Both"].sort());
    assert.deepEqual(await ask("students"), ["Students only", "Both", "Both", "Both", "Both", "Both"].sort());
    // the class stops sharing with students: the note's yes isn't enough
    await q(db, "UPDATE class_settings SET settings = jsonb_set(settings, '{students,lessonNotes}', 'false') WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS]);
    require("../utils/classSettings").forget(ORG);
    assert.deepEqual(await ask("students"), []);
    // a note whose day has come shows
    await q(db, "UPDATE lesson_notes SET visible_from = CURRENT_DATE WHERE title = 'Not yet'");
    assert.ok((await ask("parents")).includes("Not yet"));
    const dump = JSON.stringify((await agenda.familyFeed(db, { organizationId: ORG, student: { id: 1, classId: CLASS, termId: 101 }, audience: "parents", start: "2027-03-01", end: "2027-03-08" })).items);
    assert.ok(!/Compare fractions|halves|body_html|objectives|review|inspect/i.test(dump), "only the title, subject and the homework line");
  });
});

test("post to other classes: one note per class, only classes the person leads or subject-teaches, all checked before the first is made", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const countNotes = async () => (await q(db, "SELECT count(*)::int AS n FROM lesson_notes WHERE organization_id = $1", [ORG])).rows[0].n;
    const mia = sessionOf(240, "Manager");
    const miaScope = await notes.scopeFor(db, mia, CLASS);
    await inspectOn(db, CLASS_B, true);
    const made = await notes.save(db, miaScope, mia, noteBody({ title: "To two classes", alsoClassIds: [CLASS_B, 148, CLASS, "0x9"], toParents: true, visibleFrom: "2027-03-10" }));
    assert.deepEqual(made.copies.map((c) => c.classId).sort(), [147, 148], "this class is not listed twice and a bad id is ignored");
    const rows = (await q(db, "SELECT class_id, status, review_status, subject_id, to_parents, visible_from::text AS v, created_by FROM lesson_notes WHERE organization_id = $1 ORDER BY class_id", [ORG])).rows;
    assert.deepEqual(rows.map((r) => [r.class_id, r.status, r.review_status]), [[146, "posted", "none"], [147, "posted", "waiting"], [148, "posted", "none"]], "each class follows its own Inspect switch");
    assert.ok(rows.every((r) => r.to_parents && r.v === "2027-03-10" && r.created_by === 240));
    assert.ok(rows.filter((r) => r.class_id !== 146).every((r) => r.subject_id === null), "no Mathematics in those classes, so no subject (a manager may)");
    assert.equal(made.copies.find((c) => c.classId === 147).queued, true);
    // a draft stays a draft everywhere
    const draft = await notes.save(db, miaScope, mia, noteBody({ title: "Draft to two", status: "draft", alsoClassIds: [CLASS_B] }));
    assert.deepEqual((await q(db, "SELECT status FROM lesson_notes WHERE title = 'Draft to two'")).rows.map((r) => r.status), ["draft", "draft"]);
    void draft;
    // a teacher posts only to classes they teach: all refused before anything is made
    const before = await countNotes();
    const tom = sessionOf(1004, "Teacher");
    const tomScope = await notes.scopeFor(db, tom, CLASS);
    await assert.rejects(() => notes.save(db, tomScope, tom, noteBody({ title: "Not theirs", alsoClassIds: [CLASS_B] })), (e) => e.status === 403);
    assert.equal(await countNotes(), before, "nothing was made");
    // a subject teacher posts only where they teach the same subject
    await q(db, "INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, 1) ON CONFLICT DO NOTHING");
    await q(db, "INSERT INTO user_classes (user_id, class_id, assistant) VALUES (1005, 147, FALSE) ON CONFLICT DO NOTHING");
    const tess = sessionOf(1005, "Teacher");
    const tessScope = await notes.scopeFor(db, tess, CLASS);
    await assert.rejects(() => notes.save(db, tessScope, tess, noteBody({ title: "No maths there", subjectId: 1, alsoClassIds: [CLASS_B] })), (e) => e.status === 403 && /don't teach Mathematics in Grade 4/.test(e.message));
    assert.equal(await countNotes(), before);
    // when the other class has the same subject by name and they teach it, it goes there with that subject
    const maths = (await q(db, "INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ('Mathematics', $1, $2) RETURNING subject_id", [CLASS_B, ORG])).rows[0].subject_id;
    await q(db, "INSERT INTO user_subjects (user_id, subject_id) VALUES (1005, $1)", [maths]);
    const ok = await notes.save(db, tessScope, tess, noteBody({ title: "Maths in two", subjectId: 1, alsoClassIds: [CLASS_B] }));
    assert.equal(ok.copies.length, 1);
    assert.equal((await q(db, "SELECT subject_id FROM lesson_notes WHERE id = $1", [ok.copies[0].id])).rows[0].subject_id, maths);
    // at most 20 classes at a time; editing never posts anywhere
    await assert.rejects(() => notes.save(db, miaScope, mia, noteBody({ title: "Too many", alsoClassIds: Array.from({ length: 25 }, (_, i) => 900 + i) })), (e) => e.status === 400 && /up to 20/.test(e.message));
    const edited = await notes.save(db, miaScope, mia, noteBody({ id: made.id, title: "To two classes", alsoClassIds: [CLASS_B] }));
    assert.deepEqual(edited.copies, []);
    // files stay on this class's note only
    assert.equal((await q(db, "SELECT count(*)::int n FROM lesson_note_files WHERE organization_id = $1", [ORG])).rows[0].n, 0);
  });
});

test("a title or description with markup is kept as typed text and never runs", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const made = await notes.save(db, scope, teacher, noteBody({ title: '<img src=x onerror=alert(1)> & "quotes"', bodyHtml: '<p onclick=alert(1)>Hi</p><script>alert(2)</script><a href="javascript:alert(3)">x</a><iframe src=//e></iframe>', objectives: "<script>alert(4)</script>", homework: "<b>bold?</b>" }));
    const note = await notes.detail(db, scope, made.id);
    assert.equal(note.title, '<img src=x onerror=alert(1)> & "quotes"', "kept as typed; the pages print it as text");
    assert.ok(!/<script|onclick|javascript:|<iframe/i.test(note.bodyHtml), note.bodyHtml);
    const item = (await notes.agendaItems(db, scope, { start: TODAY, end: "2027-03-03" }))[0];
    assert.equal(item.title, '<img src=x onerror=alert(1)> & "quotes"');
    assert.match(read("public/js/agendaWeek.js"), /el\('button', 'ag-row__title ag-row__link', it\.title\)/, "the agenda draws the title with textContent");
    // the review drawer's page prints it escaped
    const detailForDrawer = await notes.manageDetail(db, ORG, made.id, 240);
    const html = await new Promise((resolve, reject) => require("ejs").renderFile(path.join(__dirname, "..", "views/common/lessonNoteReview.ejs"), {
      note: detailForDrawer, problem: "", drawerId: "", assetUrl: (x) => x, navIcon: () => "", cspNonce: "",
    }, (e, out) => (e ? reject(e) : resolve(out))));
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"), "escaped in the drawer");
    assert.ok(!html.includes("<img src=x"), html.slice(0, 300));
  });
});

test("a lesson plan shared as a resource follows its visible-from day too", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const resources = require("../utils/lessonNoteResources");
  await inRolledBack(async (db) => {
    if (!(await hasResourceColumn(db))) return t.skip("needs 2027-02-19_resource_lesson_notes.sql");
    const { set } = await resourceFixtures(db, { show: true, students: true });
    const tom = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, tom, CLASS);
    const id = (await notes.save(db, scope, tom, noteBody({ title: "Later", visibleFrom: "2099-01-01" }))).id;
    const res = await resources.add(db, { organizationId: ORG, questionSetId: set, noteId: id, userId: 1004, manager: false });
    await shareWith(db, "parents", true);
    const ask = () => resources.familyNote(db, { organizationId: ORG, resourceId: res.id, audience: "parents", classId: CLASS });
    const later = await ask();
    assert.deepEqual([later.gone, later.soon], [true, true]);
    assert.ok(!JSON.stringify(later).includes("Later"));
    const listed = (await require("../utils/parentResources").filesForSets(db, ORG, [set], { audience: "parents", classId: CLASS }))[0];
    assert.deepEqual([listed.lessonNote.available, listed.lessonNote.soon], [false, true]);
    await q(db, "UPDATE lesson_notes SET visible_from = CURRENT_DATE WHERE id = $1", [id]);
    assert.equal((await ask()).title, "Later");
  });
});

// ---- Round 3: the classroom page, Management writing and the families' Lesson plans pages ------------------------------------------

test("Management writing: any class for a manager, never the school's own account, never another school's class; a manager edits any plan of the school", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const tScope = await notes.scopeFor(db, teacher, CLASS);
    const theirs = await notes.save(db, tScope, teacher, noteBody({ title: "Teacher's plan" }));
    // a manager picks any class of the school and writes there
    const manager = sessionOf(240, "Manager");
    const mScope = await notes.privilegedScope(db, manager, CLASS_B);
    assert.equal(mScope.classId, CLASS_B);
    assert.equal(mScope.whole, true);
    assert.equal(mScope.manager, true);
    const made = await notes.save(db, mScope, manager, noteBody({ classId: CLASS_B, subjectId: null, title: "Manager plan", toParents: true }));
    const row = (await q(db, "SELECT created_by, class_id FROM lesson_notes WHERE id = $1", [made.id])).rows[0];
    assert.deepEqual([Number(row.created_by), Number(row.class_id)], [240, CLASS_B], "written by the manager, in the chosen class");
    // the manager changes the teacher's plan in the teacher's class, and it stays the teacher's
    const mScopeA = await notes.privilegedScope(db, manager, CLASS);
    await notes.save(db, mScopeA, manager, noteBody({ id: theirs.id, title: "Teacher's plan, fixed" }));
    const changed = (await q(db, "SELECT title, created_by FROM lesson_notes WHERE id = $1", [theirs.id])).rows[0];
    assert.deepEqual([changed.title, Number(changed.created_by)], ["Teacher's plan, fixed", 1004]);
    // another teacher can't change someone else's plan, even in the class they lead
    const other = sessionOf(1005, "Teacher");
    const otherScope = { ...tScope, userId: 1005, manager: false };
    await assert.rejects(() => notes.save(db, otherScope, other, noteBody({ id: theirs.id, title: "Hijacked" })), (e) => e.status === 404 || e.status === 400 || e.status === 403);
    assert.equal((await q(db, "SELECT title FROM lesson_notes WHERE id = $1", [theirs.id])).rows[0].title, "Teacher's plan, fixed");
    // the school's own sign-in account has no person behind it: it can't write
    const own = { session: { userRole: "Manager", accountType: "Organization", organizationId: ORG } };
    const ownScope = await notes.privilegedScope(db, own, CLASS);
    await assert.rejects(() => notes.save(db, ownScope, own, noteBody({ title: "From the school account" })), (e) => e.status === 403);
    // another school's class is not found, whoever asks
    const foreign = await otherSchool(db);
    await assert.rejects(() => notes.privilegedScope(db, manager, foreign.klass), (e) => e.status === 404);
    await assert.rejects(() => notes.privilegedScope(db, manager, "0x9"), (e) => e.status === 400 || e.status === 404);
    // the class list a manager chooses from is this school's alone
    const classes = await notes.manageClasses(db, ORG);
    assert.ok(classes.some((c) => c.id === CLASS) && classes.some((c) => c.id === CLASS_B));
    assert.ok(!classes.some((c) => c.id === foreign.klass), "never another school's class");
  });
});

test("the classroom list can be filtered by status, and My plans lists drafts that This class never shows", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  await inRolledBack(async (db) => {
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    await notes.save(db, scope, teacher, noteBody({ title: "Posted one" }));
    await notes.save(db, scope, teacher, noteBody({ title: "Draft one", status: "draft" }));
    assert.deepEqual((await notes.list(db, scope, { mine: true, status: "draft" })).notes.map((n) => n.title), ["Draft one"]);
    assert.deepEqual((await notes.list(db, scope, { mine: true, status: "posted" })).notes.map((n) => n.title), ["Posted one"]);
    assert.deepEqual((await notes.list(db, scope, { mine: false })).notes.map((n) => n.title), ["Posted one"], "This class never shows a draft");
    assert.equal((await notes.list(db, scope, { mine: true, status: "nonsense" })).total, 2, "an unknown status filters nothing");
  });
});

test("families' Lesson plans: three conditions, the child's own class and subjects, no objectives, files only by the same rule, another family refused", async (t) => {
  await haveTables;
  if (skip) return t.skip(skip);
  const notes = require("../utils/lessonNotes");
  const files = require("../utils/lessonNoteFiles");
  await inRolledBack(async (db) => {
    const store = stubStorage();
    files.setStorage(store);
    const teacher = sessionOf(1004, "Teacher");
    const scope = await notes.scopeFor(db, teacher, CLASS);
    const mk = (extra) => notes.save(db, scope, teacher, noteBody({ date: "2027-03-03", objectives: "SECRET OBJECTIVES", ...extra }));
    const both = await mk({ title: "Both", toParents: true, toStudents: true, homework: "Page 9" });
    await mk({ title: "Parents only", toParents: true });
    await mk({ title: "Students only", toStudents: true });
    await mk({ title: "Neither" });
    await mk({ title: "Not yet", toParents: true, toStudents: true, visibleFrom: "2099-01-01" });
    await mk({ title: "A draft", toParents: true, toStudents: true, status: "draft" });
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF");
    await notes.addFiles(db, scope, both.id, [upload("sheet.pdf", pdf)]);
    const fileId = (await q(db, "SELECT id FROM lesson_note_files WHERE note_id = $1", [both.id])).rows[0].id;
    const student = { id: 1, classId: CLASS, termId: 101 };
    const ask = (audience, extra) => notes.familyPlans(db, { organizationId: ORG, student, audience, ...extra });
    // the class doesn't share yet: nothing, and nothing opens
    assert.deepEqual([(await ask("parents")).total, (await ask("parents")).shared], [0, false]);
    assert.equal(await notes.familyPlan(db, { organizationId: ORG, noteId: both.id, student, audience: "parents" }), null);
    await q(db, "INSERT INTO class_settings (organization_id, class_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, class_id) DO UPDATE SET settings = EXCLUDED.settings", [ORG, CLASS, JSON.stringify({ lessonPlans: true, parents: { lessonNotes: true }, students: { lessonNotes: true } })]);
    require("../utils/classSettings").forget(ORG);
    assert.deepEqual((await ask("parents")).plans.map((p) => p.title).sort(), ["Both", "Parents only"]);
    assert.deepEqual((await ask("students")).plans.map((p) => p.title).sort(), ["Both", "Students only"]);
    assert.ok((await ask("parents")).shared);
    // a row says what the list shows: title, subject, when and the homework line; never objectives or a review
    const row = (await ask("parents")).plans.find((p) => p.title === "Both");
    assert.equal(row.homework, "Page 9");
    assert.ok(row.subject && row.rangeLabel);
    assert.ok(!/SECRET OBJECTIVES|objectives|review/i.test(JSON.stringify(await ask("parents"))));
    // the plan itself: body (clean) and files, no objectives
    const plan = await notes.familyPlan(db, { organizationId: ORG, noteId: both.id, student, audience: "parents" });
    assert.match(plan.bodyHtml, /<strong>halves<\/strong>/);
    assert.equal(plan.files.length, 1);
    assert.ok(!/SECRET OBJECTIVES/.test(JSON.stringify(plan)) && !("objectives" in plan));
    // a plan for the other audience, a draft or one not yet visible doesn't open by its number
    const byTitle = async (title) => (await q(db, "SELECT id FROM lesson_notes WHERE title = $1", [title])).rows[0].id;
    for (const title of ["Students only", "Neither", "Not yet", "A draft"]) {
      assert.equal(await notes.familyPlan(db, { organizationId: ORG, noteId: await byTitle(title), student, audience: "parents" }), null, `${title} is not for parents`);
    }
    // a file opens only through a plan the family may read
    assert.equal((await notes.familyPlanFile(db, { organizationId: ORG, noteId: both.id, fileId, student, audience: "parents" })).file_name, "sheet.pdf");
    assert.equal(await notes.familyPlanFile(db, { organizationId: ORG, noteId: await byTitle("Neither"), fileId, student, audience: "parents" }), null);
    assert.equal(await notes.familyPlanFile(db, { organizationId: ORG, noteId: both.id, fileId: "0x9", student, audience: "parents" }), null);
    // another class's student, another school's reader, and a subject the student doesn't take
    assert.equal((await notes.familyPlans(db, { organizationId: ORG, student: { id: 1, classId: CLASS_B, termId: 101 }, audience: "parents" })).total, 0, "the child's own class only");
    assert.equal(await notes.familyPlan(db, { organizationId: ORG + 1, noteId: both.id, student, audience: "parents" }), null, "another school");
    // the subject filter narrows the list
    assert.equal((await ask("parents", { subjectId: 2 })).total, 0);
    assert.equal((await ask("parents", { subjectId: 1 })).total, 2);
    // the class stops sharing with students: the note's own yes isn't enough
    await q(db, "UPDATE class_settings SET settings = jsonb_set(settings, '{students,lessonNotes}', 'false') WHERE organization_id = $1 AND class_id = $2", [ORG, CLASS]);
    require("../utils/classSettings").forget(ORG);
    assert.equal((await ask("students")).total, 0);
    assert.equal(await notes.familyPlan(db, { organizationId: ORG, noteId: both.id, student, audience: "students" }), null);
    // the day comes
    await q(db, "UPDATE lesson_notes SET visible_from = CURRENT_DATE WHERE title = 'Not yet'");
    assert.ok((await ask("parents")).plans.some((p) => p.title === "Not yet"));
    // the family's agenda line links to the plan's own page
    const agenda = require("../utils/classAgenda");
    const feed = await agenda.familyFeed(db, { organizationId: ORG, student, audience: "parents", start: "2027-03-01", end: "2027-03-08" });
    const line = feed.items.find((i) => i.layer === "lessonnote" && i.title === "Both");
    assert.match(line.link, new RegExp(`^/guardian/child/lesson-plan/${both.id}\\?studentId=1$`));
    const sFeed = await agenda.familyFeed(db, { organizationId: ORG, student, audience: "students", start: "2027-03-01", end: "2027-03-08" });
    assert.equal(sFeed.items.length, 0, "the class stopped sharing with students");
  });
});

test("wiring: the classroom page, Management's write button, the family tiles and pages, and the wording", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const dash = read("views/common/classDashboard.ejs");
  assert.match(dash, /data-nav-key="lesson-plans"/);
  assert.match(dash, /id="panel-lesson-plans"/);
  assert.match(read("public/js/mgActions.js"), /common-classDashboard\.lessonNotes[^\n]*openWorkspaceTabByKey\('lesson-plans'\)/);
  assert.match(read("controllers/commonController.js"), /routePanel === 'lesson-plans'/);
  assert.match(read("middleware/workspaceOnly.js"), /lesson-notes|lesson-plans/);
  assert.match(read("utils/pageFinder.js"), /classDashboard\/\$\{Number\(c\.id\)\}\/lesson-plans/);
  const pf = require("../utils/pageFinder");
  const finder = (flag) => pf.pagesFor({ management: {}, reports: {}, admissions: {}, paygira: {} }, (k) => k === "lesson_notes" && flag, { classes: [{ id: 146, name: "Grade 3" }], perms: [] });
  assert.ok(finder(true).some((p) => p.url === "/common/classDashboard/146/lesson-plans" && /Lesson plans/.test(p.label)), "the classroom page is in the page finder");
  assert.ok(!finder(false).some((p) => /lesson-plans/.test(p.url)), "and only while the feature is on");
  const manage = read("views/common/lessonNotesManage.ejs");
  assert.match(manage, /data-ln-write/);
  assert.match(manage, /Write a lesson plan/);
  assert.match(read("routes/lessonNotesRoute.js"), /\/manage\/save/);
  assert.match(read("routes/guardianRoute.js"), /\/child\/lesson-plans[^\n]*isGuardianAuthenticated/);
  assert.match(read("routes/guardianRoute.js"), /\/child\/lesson-plan\/:noteId[^\n]*isGuardianAuthenticated/);
  assert.match(read("routes/studentRoute.js"), /\/lesson-plans[^\n]*isStudentAuthenticated/);
  assert.match(read("views/guardian/childHub.ejs"), /lesson-plans/);
  assert.match(read("views/student/dashboard.ejs"), /lesson-plans/);
  // families never see objectives, and typed words are drawn as text
  for (const f of ["views/partials/familyLessonPlansList.ejs", "views/guardian/childLessonPlan.ejs", "views/student/lessonPlan.ejs", "views/partials/familyLessonNote.ejs"]) assert.ok(!/objectives/i.test(read(f)), `${f} never shows objectives`);
  assert.ok(!/innerHTML/.test(read("public/js/familyLessonPlans.js")), "family list built with textContent");
  // the long field and the wording
  const js = read("public/js/lessonNotes.js");
  assert.match(js, /What will be taught \(notes\)/);
  for (const f of ["public/js/lessonNotes.js", "public/js/lessonNotesManage.js", "views/common/lessonNotesManage.ejs", "views/common/lessonNoteReview.ejs", "views/partials/familyLessonNote.ejs"]) {
    assert.ok(!/>\s*Write a note|Add a note|New note|Lesson note/.test(read(f)), `${f}: entries are lesson plans`);
  }
});
