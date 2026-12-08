const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pagesFor } = require("../utils/pageFinder");
const { workspaceAccess } = require("../utils/workspaceAccess");
const workspaceOnly = require("../middleware/workspaceOnly");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("page finder lists Birthdays as a Management panel for everyone, drivers included", () => {
  ["Teacher", "Driver", "Manager"].forEach((role) => {
    const access = workspaceAccess({ permissions: [], features: [], role });
    const list = pagesFor(access, () => false, { driver: role === "Driver", perms: [] });
    const page = list.find((entry) => entry.label === "Birthdays");
    assert.ok(page, role);
    assert.match(page.url, /^\/common\/management\?panel=birthdays&page=%2Fcommon%2Fbirthdays&label=Birthdays$/);
  });
});

test("page finder lists Finance (PayGira) only for someone with its pages", () => {
  const labels = (permissions) => pagesFor(workspaceAccess({ permissions, features: ["PayGira"], role: "Manager" }), () => false, { perms: permissions }).map((entry) => entry.label);
  assert.ok(!labels([]).some((label) => label.startsWith("Finance (PayGira)")));
  assert.ok(labels(["paygira_workspace", "paygira_bills"]).includes("Finance (PayGira): All bills"));
});

// Runs the middleware as a browser's top-level visit.
async function visit(pathname, role, extra = {}) {
  const req = { method: "GET", path: pathname, originalUrl: pathname + (extra.search || ""), query: extra.query || {}, session: { userId: 1, userRole: role }, get: (name) => ({ "Sec-Fetch-Dest": extra.dest || "document" })[name] };
  let redirected = null;
  let nexted = false;
  await workspaceOnly({})(req, { redirect: (to) => { redirected = to; } }, () => { nexted = true; });
  return { redirected, nexted };
}

test("a top-level visit of Birthdays goes into Management's Birthdays panel, for every role", async () => {
  for (const role of ["Manager", "Supervisor", "Teacher", "Driver"]) {
    const { redirected } = await visit("/common/birthdays", role);
    assert.equal(redirected, "/common/management?panel=birthdays&page=%2Fcommon%2Fbirthdays&label=Birthdays", role);
  }
});

test("the panel's own request (embed=workspace, an iframe, a script) is not sent anywhere, so nothing loops", async () => {
  assert.equal((await visit("/common/birthdays", "Teacher", { query: { embed: "workspace" } })).nexted, true);
  assert.equal((await visit("/common/birthdays", "Driver", { dest: "iframe" })).nexted, true);
  assert.equal((await visit("/common/birthdays", "Driver", { dest: "empty" })).nexted, true);
});

test("a driver's Management pages open in Management; a teacher's go to their class", async () => {
  assert.match((await visit("/common/manageEmployees", "Driver")).redirected, /^\/common\/management\?panel=employees/);
  assert.equal((await visit("/common/manageEmployees", "Teacher")).redirected, null);
  assert.equal((await visit("/common/assessment", "Teacher", { query: { classId: "5" } })).redirected, "/common/classDashboard/5/subjects");
});

test("the hamburger has Finance (PayGira) where Birthdays was, and Birthdays is only in Management", () => {
  const header = read("views/partials/header.ejs");
  assert.ok(!header.includes('href="/common/birthdays"'));
  assert.match(header, /menuAccess\.paygira\.inMenu[\s\S]{0,200}href="\/account\/settings\/finance"[\s\S]{0,200}Finance \(PayGira\)/);
  const hub = read("views/common/managementTools.ejs");
  assert.match(hub, /'birthdays': \{ show: true, href: '\/common\/birthdays'/);
  assert.match(hub, /<section class="management-section<%= _mgmtFirst === 'birthdays' \? ' active' : '' %>" id="birthdays">/);
  assert.ok(!hub.includes("Finance (PayGira)"));
});

test("a driver may open Management and Birthdays, and nothing else by that", () => {
  const source = read("middleware/middleware.js");
  assert.match(source, /common\\\/\(management\|birthdays\)/);
});
