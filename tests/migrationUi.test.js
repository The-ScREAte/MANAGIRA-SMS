// Data migration, the school's side: the pages stay clean (no inline styles, no dead styles, every step has its words),
// upload problems are said in plain words with the file's name, and the button looks can't be overridden by the app's
// own submit-button rule. Source and handler checks only: nothing here touches a database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const ejs = require("ejs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const viewFiles = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? viewFiles(path.join(dir, e.name)) : e.name.endsWith(".ejs") ? [path.join(dir, e.name)] : []));
const views = viewFiles("views/migration");

test("every migration view compiles", () => {
  for (const file of views) assert.doesNotThrow(() => ejs.compile(read(file), { filename: path.join(root, file) }), file);
});

test("migration views carry no inline styles except a progress bar's width", () => {
  for (const file of views) {
    const bad = read(file).split("\n").filter((line) => /\sstyle="/.test(line) && !/data-(task|sending)-bar|mg-task__bar/.test(line));
    assert.deepEqual(bad, [], `${file} has inline styles`);
  }
});

test("a button in a form keeps the migration look whatever the app's submit-button rule says", () => {
  const css = read("public/css/migration.css");
  assert.match(css, /\.mg button\[type="submit"\]\.mg-btn\s*\{[^}]*!important/);
  assert.match(css, /\.mg button\[type="submit"\]\.mg-btn--primary\s*\{[^}]*!important/);
  assert.match(css, /\.mg button\[type="submit"\]\.mg-approval\.is-on/);
});

test("the migration stylesheet has no rules for classes nothing uses", () => {
  const css = read("public/css/migration.css");
  const used = [...views, ...["public/js/migrationTask.js"]].map(read).join("\n");
  const dynamic = /^mg-(pill|row|task|chip|step|btn|path)--/; // built from a status word in the views
  const dead = [...new Set([...css.matchAll(/\.(mg-[a-z0-9_-]+)/g)].map((m) => m[1]))].filter((c) => !dynamic.test(c) && !new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(used));
  assert.deepEqual(dead, []);
});

test("each step says in one line what it is for", () => {
  const school = read("views/migration/school.ejs");
  const controllerSteps = /const STEPS = \[([^\]]+)\]/.exec(read("controllers/dataMigrationController.js"))[1].match(/"(\w+)"/g).map((s) => s.replace(/"/g, ""));
  const help = /const _stepHelp = \{([\s\S]*?)\n  \};/.exec(school)[1];
  for (const step of controllerSteps) assert.match(help, new RegExp(`\\b${step}:`), `no line for ${step}`);
});

test("every step but the last leads to the next one", () => {
  const school = read("views/migration/school.ejs");
  for (const next of ["map", "notes", "check", "roles", "review", "live"]) assert.match(school, new RegExp(`_nextBtn\\('${next}'|href="/common/migration\\?step=${next}&(amp;)?embed=workspace"`), `no way on to ${next}`);
});

// The upload route's file filter and its error, with a stand-in handler after it.
function serve() {
  const controller = require("../controllers/dataMigrationController");
  const app = express();
  app.post("/upload", controller.uploadHandler, (req, res) => res.json({ ok: true, files: (req.files || []).length, skipped: req.skippedFiles || [] }));
  return new Promise((resolve) => { const server = http.createServer(app).listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const send = async (base, files) => {
  const form = new FormData();
  for (const [name, content] of files) form.append("files", new Blob([content]), name);
  const res = await fetch(`${base}/upload`, { method: "POST", body: form, headers: { Accept: "application/json" } });
  return { status: res.status, body: await res.json() };
};

test("a file of a kind Managira doesn't read is named, not silently dropped", async () => {
  const { server, base } = await serve();
  try {
    const { status, body } = await send(base, [["students.csv", "Student_Number,First_Name\n1,Ava\n"], ["run.exe", "MZ"]]);
    assert.equal(status, 200);
    assert.equal(body.files, 1);
    assert.deepEqual(body.skipped, ["run.exe"]);
  } finally { server.close(); }
});

test("a file that is not what its name says is refused with its name and a plain reason", async () => {
  const { server, base } = await serve();
  try {
    const { status, body } = await send(base, [["garbage.csv", Buffer.from([0, 1, 2, 3, 255, 254, 0, 5])]]);
    assert.equal(status, 400);
    assert.equal(body.ok, false);
    assert.match(body.error, /^garbage\.csv: /);
    assert.doesNotMatch(body.error, /Try again\.$/);
  } finally { server.close(); }
});

test("only a school's managers get as far as an upload is read, and one request is capped", () => {
  const controller = require("../controllers/dataMigrationController");
  const run = (gate, req) => { const out = { next: false, status: null, body: null, redirect: null };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; }, redirect(to) { out.redirect = to; } };
    gate({ flash() {}, get: (h) => (/accept/i.test(h) ? "application/json" : ""), headers: {}, session: {}, ...req }, res, () => { out.next = true; });
    return out; };
  // A teacher's session: not a manager.
  const teacher = run(controller.adminGate, { session: { userRole: "Teacher", accountType: "Teacher", user: { account_type: "Teacher" } } });
  assert.equal(teacher.next, false);
  assert.equal(teacher.status, 403);
  const tooBig = run(controller.sizeGate, { headers: { "content-length": String(500 * 1024 * 1024) } });
  assert.equal(tooBig.next, false);
  assert.equal(tooBig.status, 413);
  assert.equal(run(controller.sizeGate, { headers: { "content-length": String(80 * 1024 * 1024) } }).next, true);
  const routes = read("routes/commonRoute.js");
  assert.match(routes, /const migrationGate = \[isAuthenticated, migration\.adminGate, migration\.codeGate\]/);
  assert.match(routes, /\/migration\/upload", \.\.\.migrationGate, migration\.sizeGate, migration\.uploadHandler/);
});

test("a teacher reaches an old record or document only for a student of their own classes", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "controllers/dataMigrationController.js"), "utf8");
  assert.match(src, /archive\.student_id && !isOrgAdmin\(req\.session\) && !\(await require\("\.\.\/utils\/studentDocuments"\)\.inScope\(db, req, archive\.student_id\)\)/);
  assert.match(src, /doc\.student_id && !isOrgAdmin\(req\.session\) && !\(await require\("\.\.\/utils\/studentDocuments"\)\.inScope\(db, req, doc\.student_id\)\)/);
});
