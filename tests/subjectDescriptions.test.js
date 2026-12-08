// Subject / course descriptions (feature subject_descriptions, utils/subjectDescriptions.js). The sanitizer and the wiring need no
// database; the rest needs the local copy (DB_CONNECTION_STRING, school 63, class 146) with 2027-03-06_subject_descriptions.sql
// applied, and everything is rolled back. Never run it against the hosted database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const d = require("../utils/subjectDescriptions");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const connection = process.env.DB_CONNECTION_STRING;
const run = connection ? test : test.skip;
// isOn answers from a copy of the feature table; load it once so "selected for school 63" is known.
const featuresLoaded = connection ? require("../utils/shards/features").refresh() : Promise.resolve();

// ---- the sanitizer ----------------------------------------------------------------------------------------------------
test("a description keeps only the editor's formatting", () => {
  const clean = d.cleanDescription(
    '<h1>Title</h1><p onclick="x()" style="color:red">Hi <strong>there</strong> <u>you</u></p><script>alert(1)</script><img src=x onerror=alert(1)>' +
    '<a href="javascript:alert(1)">bad</a><a href="https://example.com/a" onclick="x()">good</a><a href="mailto:a@b.co">mail</a><ul><li>one</li></ul><iframe src="//x"></iframe><table><tr><td>t</td></tr></table>'
  );
  assert.ok(clean.includes("<h3>Title</h3>"), "headings are kept, h1 becomes h3");
  assert.ok(clean.includes("<strong>there</strong>") && clean.includes("<u>you</u>") && clean.includes("<li>one</li>"));
  assert.ok(!/script|onclick|onerror|style=|<img|<iframe|javascript:|<table/i.test(clean), clean);
  assert.ok(clean.includes('href="https://example.com/a"') && clean.includes('rel="noopener noreferrer"') && clean.includes('target="_blank"'));
  assert.ok(clean.includes('href="mailto:a@b.co"'));
  assert.ok(!clean.includes('href="javascript'), "a javascript: link loses its address");
});

test("empty formatting is no description, and the limit counts characters", () => {
  assert.deepEqual(d.normalize("<p> </p><p><br></p>"), { html: "", text: "" });
  assert.equal(d.normalize("<p>Algebra</p>").text, "Algebra");
  assert.equal(d.lengthOf("a\u{1F600}b"), 3, "an emoji is one character");
  assert.doesNotThrow(() => d.normalize(`<p>${"\u{1F600}".repeat(d.LIMIT)}</p>`), "5,000 emoji fit");
  assert.throws(() => d.normalize(`<p>${"x".repeat(d.LIMIT + 1)}</p>`), (e) => e instanceof d.SubjectDescriptionError && /5,000/.test(e.message));
});

test("the icon is drawn only for a subject that has a description, and its words are escaped", () => {
  const have = new Set([7]);
  assert.equal(d.iconHtml(have, 8, "Art"), "");
  assert.equal(d.iconHtml(null, 7, "Art"), "");
  const html = d.iconHtml(have, 7, 'Art "<b>"', { door: "guardian" });
  assert.ok(html.includes('data-subject-info="7"') && html.includes('data-si-door="guardian"') && html.includes('aria-label="About Art &quot;&lt;b&gt;&quot;"'));
  assert.ok(d.iconHtml(have, 7, "Art", { inline: true }).startsWith('<span role="button" tabindex="0"'), "inside a button it is a span with a role");
});

// ---- wiring: every surface carries the icon hook, the feature is gated, nothing leaks ------------------------------------
test("the feature is registered as selected and the migration is safe to repeat", () => {
  const { FEATURES } = require("../utils/shards/features");
  assert.equal(FEATURES.subject_descriptions.access, "selected");
  const sql = read("database/migrations/2027-03-06_subject_descriptions.sql");
  for (const column of ["description_html", "description_text", "description_updated_at"]) assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`));
  assert.ok(!/\b(DROP|DELETE|UPDATE)\b/i.test(sql.replace(/--.*$/gm, "")), "the migration only adds columns");
});

test("every surface that lists subjects has the info icon hook", () => {
  const surfaces = {
    "public/js/addStudentPage.js": /has_description[\s\S]*iconHtml/,
    "views/common/editStudent.ejs": /subjectInfoIcon\(locals\.subjectDescriptionIds/,
    "views/common/admissionPending.ejs": /has_description[\s\S]*iconHtml/,
    "views/common/publicRegisterStudent.ejs": /door: 'public'/,
    "views/guardian/studentAcademicDetails.ejs": /door: 'guardian'/,
    "views/student/dashboard.ejs": /door: 'student'/,
    "views/common/classDashboard.ejs": /subjectInfoIcon\(locals\.subjectDescriptionIds/,
    "views/common/assessment.ejs": /subjectInfoIcon\(locals\.subjectDescriptionIds, subjectId/,
    "views/common/addClassSubject.ejs": /ManagiraSubjectInfo\.show\(\{ name: subject, html: description \}\)/,
    "views/common/manageClassSubjectAndGradYr.ejs": /data-si-edit/,
  };
  for (const [file, pattern] of Object.entries(surfaces)) assert.match(read(file), pattern, `${file} has the icon`);
  assert.match(read("views/partials/head.ejs"), /subjectInfo\.js/, "one shared script on every page");
  assert.match(read("controllers/commonController.js"), /markRows\(db, organizationId, result\.rows\)/, "the class's subject list says which have one");
});

test("the doors read one school and the right person; editing follows scope", () => {
  const controller = read("controllers/subjectInfoController.js");
  assert.match(controller, /MANAGE_CLASSES_SUBJECTS/, "Manage Classes & Subjects edits any subject");
  assert.match(controller, /teacherScope[\s\S]*withinScope/, "a teacher edits only subjects in their class scope");
  assert.match(controller, /logOrganizationActivity/, "one activity line");
  assert.ok(!/description[^\n]*changedFields: \[\{/.test(controller), "the text never goes in the log");
  assert.match(read("utils/activityLog.js"), /"subjectDescription"/, "the add form's text is kept out of the automatic log");
  const route = read("routes/subjectInfoRoute.js");
  assert.match(route, /isGuardianAuthenticated, controller\.guardian/);
  assert.match(route, /isStudentAuthenticated, controller\.student/);
  assert.match(read("server.js"), /app\.use\("\/subject-info"/);
});

// ---- the database ---------------------------------------------------------------------------------------------------------
async function inTransaction(body) {
  await featuresLoaded;
  const client = new Client({ connectionString: connection, ssl: process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query("BEGIN");
    await body(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}
const make = async (c, org, classId, name) =>
  (await c.query("INSERT INTO subjects (subject_name, class_id, organization_id) VALUES ($1, $2, $3) RETURNING subject_id", [name, classId, org])).rows[0].subject_id;
const counting = (c) => { const wrapped = { n: 0, query: (...a) => { wrapped.n += 1; return c.query(...a); } }; return wrapped; };

run("save by name reaches every class of the school, by id only the named subject", () => inTransaction(async (c) => {
  assert.ok(await d.ready(c), "2027-03-06_subject_descriptions.sql has run");
  const a = await make(c, 63, 146, "Zz Described");
  const b = await make(c, 63, 1001, "zz described");
  const other = await make(c, 63, 146, "Zz Other");
  assert.equal(await d.save(c, { organizationId: 63, subjectKey: "ZZ Described", html: "<p>All of it</p>", everywhere: true }), 2);
  const got = await d.forSubjects(c, 63, [a, b, other]);
  assert.deepEqual([...got.keys()].sort(), [a, b].sort());
  assert.equal(got.get(a).html, "<p>All of it</p>");
  // A teacher's save names one subject row.
  assert.equal(await d.save(c, { organizationId: 63, subjectIds: [b], html: "<p>Only this class</p>" }), 1);
  const after = await d.forSubjects(c, 63, [a, b]);
  assert.equal(after.get(a).html, "<p>All of it</p>");
  assert.equal(after.get(b).html, "<p>Only this class</p>");
  // Clearing it removes the description.
  await d.save(c, { organizationId: 63, subjectIds: [b], html: "<p> </p>" });
  assert.deepEqual([...(await d.forSubjects(c, 63, [b])).keys()], []);
}));

run("nothing crosses schools: reads, doors and saves carry the school's id", () => inTransaction(async (c) => {
  const mine = await make(c, 63, 146, "Zz Mine");
  await d.save(c, { organizationId: 63, subjectIds: [mine], html: "<p>Mine</p>" });
  const { rows } = await c.query("SELECT subject_id FROM subjects WHERE organization_id <> 63 LIMIT 1");
  assert.ok(rows[0], "another school has a subject");
  const theirs = rows[0].subject_id;
  // Another school's own subject cannot be changed or read through school 63.
  assert.equal(await d.save(c, { organizationId: 63, subjectIds: [theirs], html: "<p>Hijacked</p>" }), 0);
  assert.equal((await d.forSubjects(c, 63, [theirs])).size, 0);
  assert.equal(await d.describe(c, { door: "staff", organizationId: 63, subjectId: theirs }), null);
  assert.equal(await d.describe(c, { door: "public", organizationId: 63, subjectId: theirs }), null);
  // And school 63's subject is not found through another school.
  const otherOrg = (await c.query("SELECT organization_id FROM subjects WHERE organization_id <> 63 LIMIT 1")).rows[0].organization_id;
  assert.equal((await d.forSubjects(c, otherOrg, [mine])).size, 0);
  assert.equal(await d.describe(c, { door: "staff", organizationId: otherOrg, subjectId: mine }), null);
  assert.deepEqual(await d.publicClassSubjects(c, otherOrg).then((m) => Object.values(m).flat().filter((s) => s.id === mine)), []);
}));

run("the public form lists only the described subjects of this school's open classes", () => inTransaction(async (c) => {
  const live = await make(c, 63, 146, "Zz Public");
  const hidden = await make(c, 63, 146, "Zz Plain");
  await d.save(c, { organizationId: 63, subjectIds: [live], html: "<p>Public text</p>" });
  const map = await d.publicClassSubjects(c, 63);
  assert.ok((map[146] || []).some((s) => s.id === live));
  assert.ok(!(map[146] || []).some((s) => s.id === hidden), "a subject with no description is not listed");
  assert.equal((await d.describe(c, { door: "public", organizationId: 63, subjectId: live })).html, "<p>Public text</p>");
  assert.equal(await d.describe(c, { door: "public", organizationId: 63, subjectId: hidden }), null);
  await c.query("UPDATE subjects SET obsolete_at = NOW() WHERE subject_id = $1", [live]);
  assert.equal(await d.describe(c, { door: "public", organizationId: 63, subjectId: live }), null, "a retired subject is not shown to visitors");
}));

run("families read only subjects of their own child's or own class", () => inTransaction(async (c) => {
  const mine = await make(c, 63, 146, "Zz Family");
  const elsewhere = await make(c, 63, 1001, "Zz Family Two");
  await d.save(c, { organizationId: 63, subjectIds: [mine, elsewhere], html: "<p>Family</p>" });
  const parent = (await c.query("SELECT gs.guardian_id FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id WHERE s.organization_id = 63 AND s.class_id = 146 LIMIT 1")).rows[0].guardian_id;
  const pupil = (await c.query("SELECT student_id FROM students WHERE organization_id = 63 AND class_id = 146 LIMIT 1")).rows[0].student_id;
  const kids = (await c.query("SELECT s.class_id FROM students s JOIN guardian_students gs ON gs.student_id = s.student_id WHERE gs.guardian_id = $1", [parent])).rows.map((r) => r.class_id);
  assert.ok(kids.includes(146) && !kids.includes(1001), "the fixture parent has a child in 146 and none in 1001");
  assert.ok(await d.describe(c, { door: "guardian", organizationId: 63, subjectId: mine, personId: parent }));
  assert.equal(await d.describe(c, { door: "guardian", organizationId: 63, subjectId: elsewhere, personId: parent }), null);
  assert.ok(await d.describe(c, { door: "student", organizationId: 63, subjectId: mine, personId: pupil }));
  assert.equal(await d.describe(c, { door: "student", organizationId: 63, subjectId: elsewhere, personId: pupil }), null);
  assert.equal(await d.describe(c, { door: "guardian", organizationId: 63, subjectId: mine, personId: null }), null);
  assert.equal(await d.describe(c, { door: "nobody", organizationId: 63, subjectId: mine }), null);
}));

run("a page's subjects are read in one statement, and new rows take the description of the same name", () => inTransaction(async (c) => {
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push(await make(c, 63, 146, `Zz Batch ${i}`));
  await d.save(c, { organizationId: 63, subjectIds: ids.slice(0, 3), html: "<p>x</p>" });
  const spy = counting(c);
  const have = await d.idsWith(spy, 63, ids);
  assert.equal(spy.n, 1, "one statement however many subjects");
  assert.equal(have.size, 3);
  // A class that gets "Zz Batch 0" later takes its description.
  const later = await make(c, 63, 1001, "Zz Batch 0");
  assert.equal(await d.inherit(c, 63, [later]), 1);
  assert.equal((await d.forSubjects(c, 63, [later])).get(later).html, "<p>x</p>");
  // A subject that already has its own text is left alone.
  await d.save(c, { organizationId: 63, subjectIds: [later], html: "<p>own</p>" });
  assert.equal(await d.inherit(c, 63, [later]), 0);
}));
