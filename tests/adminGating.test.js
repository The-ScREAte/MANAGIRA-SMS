// Gating of Managira Admin, read from the code (no browser, no server): every address under /admin has a
// line in utils/adminRouteMap.js, nothing is open to the wrong kind of account, money and account
// pages are full-Admin only, and the three routers beside the admin router keep their locks in order.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { ROUTES, STANDALONE } = require("../utils/adminRouteMap");
const gate = require("../middleware/adminGate");
const accounts = require("../utils/adminAccounts");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const adminRouter = () => require("../routes/adminRoute")({ query: async () => ({ rows: [] }) });
const routesOf = (router) => {
  const list = [];
  router.stack.filter((l) => l.route).forEach((l) => Object.keys(l.route.methods).forEach((m) => list.push({ key: `${m.toUpperCase()} ${l.route.path}`, layer: l })));
  return list;
};

test("every address under /admin has a line in the route map, and every line has an address", () => {
  const keys = routesOf(adminRouter()).map((r) => r.key);
  const unmapped = keys.filter((key) => !ROUTES[key]);
  assert.deepEqual(unmapped, [], `add these to utils/adminRouteMap.js: ${unmapped.join(", ")}`);
  const stale = Object.keys(ROUTES).filter((key) => !keys.includes(key));
  assert.deepEqual(stale, [], `these lines have no route any more: ${stale.join(", ")}`);
  assert.equal(new Set(keys).size, keys.length, "no address is registered twice");
});

test("each line says who may open it, and says it plainly", () => {
  for (const [key, entry] of Object.entries(ROUTES)) {
    assert.ok(["admin", "mini", "staff"].includes(entry.who), `${key}: who is admin, mini or staff`);
    if (entry.fresh !== undefined) assert.equal(typeof entry.fresh, "boolean", `${key}: fresh`);
    for (const name of [...(entry.ints || []), ...(entry.lists || [])]) assert.match(name, /^[A-Za-z_]+$/, `${key}: ${name}`);
    if (entry.audit !== undefined) assert.match(entry.audit, /^[a-z_]+\.[a-z_]+$/, `${key}: audit names are group.action`);
  }
});

test("money, prices, payment settings, accounts, deletes, exports and the Super Admin pages are full Admin only", () => {
  const MUST_BE_ADMIN = [
    /^\/(pricing|billing-rules|servicePricing|create-promo|delete-promo)/, /^\/update(Platform|Payment|Paystack|Stripe)/,
    /^\/hubs\/.*(billing|set-password|send-reset|add-ons)/, /^\/hubs\/(create|hold|resume|delete|restore|permanently-delete)/,
    /^\/(hold|resume|delete|restore|permanentlyDelete)(\/bulk)?$/, /^\/organizations\/[^/]*\/(pricing|cancel|undo|licenses)/,
    /^\/(data-export|generate-organization-csv)/, /^\/(createAdmin|toggleAdminHoldStatus|editAdminUser|resendAdminInvite|deleteAdminUser)/,
    /^\/superDashboard/, /^\/superSettings/, /^\/api-requests/, /^\/audit-log/, /^\/contacts\/(restore|permanent-delete)/,
    /^\/(employment|donations|app-demo|announcements|broadcasts|feedback-requests|email-suppressions|scheduled-holds)/,
    /^\/(restoreMessage|permanentDeleteMessage)/, /^\/hub\/:hubId/, /^\/hubs\/:hubId\(\\d\+\)\/(edit|password|organizations)/,
  ];
  for (const [key, entry] of Object.entries(ROUTES)) {
    const route = key.replace(/^[A-Z]+ /, "");
    if (MUST_BE_ADMIN.some((pattern) => pattern.test(route))) assert.equal(entry.who, "admin", `${key} must be Admin only`);
  }
});

test("what Mini Admin and Internal Worker can reach is exactly this list (change it here on purpose)", () => {
  const reach = (who) => Object.entries(ROUTES).filter(([, e]) => e.who === who).map(([key]) => key).sort();
  assert.deepEqual(reach("mini"), [
    "GET /feedback", "GET /helpHistory", "GET /helpMessages", "GET /hubs", "GET /organizations/:organizationId(\\d+)",
    "GET /organizations/:organizationId(\\d+)/documents/:n([12])", "POST /bulkDeleteMessages", "POST /deleteThread",
    "POST /feedback/:id/status", "POST /reopenThread", "POST /respondMessage", "POST /resolveMessage", "POST /tempDeleteMessage",
  ].sort());
  assert.deepEqual(reach("staff"), [
    "GET /", "GET /confirm-password", "GET /contacts/assignees/options", "GET /exit-hub", "GET /exit-org", "GET /org-chart",
    "GET /org/:organization_id", "GET /profile", "POST /confirm-password", "POST /contacts", "POST /contacts/:id/assignee",
    "POST /contacts/:id/delete", "POST /contacts/:id/follow-up", "POST /contacts/:id/joined", "POST /contacts/:id/note",
    "POST /profile", "POST /profile/notifications",
  ].sort());
});

test("a route that needs the password again is Admin only", () => {
  for (const [key, entry] of Object.entries(ROUTES)) if (entry.fresh) assert.equal(entry.who, "admin", key);
});

// ---- the route's own guard agrees with the map -------------------------------------------------------
const SESSIONS = {
  Admin: { userId: 1, accountType: "Admin", userRole: "Admin" },
  "Mini Admin": { userId: 2, accountType: "Mini Admin", userRole: "Mini Admin" },
  "Internal Worker": { userId: 3, accountType: "Internal Worker", userRole: "Internal Worker" },
  Manager: { userId: 4, accountType: "Manager", userRole: "Manager", organizationId: 63 },
  Teacher: { userId: 5, accountType: "Teacher", userRole: "Teacher", organizationId: 63 },
  Organization: { accountType: "Organization", userRole: "Manager", organizationId: 63, user: { user_id: 6 } },
  Hub: { hubId: 2, accountType: "Hub" },
  Nobody: {},
};
const PLATFORM = ["Admin", "Mini Admin", "Internal Worker"];
const STEP_UPS = new Set(["ensureOrgSwitchPasswordVerified", "ensureHubSwitchPasswordVerified", "isAuthenticated", "multerMiddleware", "jsonParser", "urlencodedParser", "loginAdFile", "anonymous", "theirOwnAccount"]);

async function guardPasses(handlers, session) {
  for (const handle of handlers) {
    if (STEP_UPS.has(handle.name) || !handle.name) continue;
    let passed = false;
    const req = { session: { ...session }, params: { organization_id: "1", hubId: "1" }, flash() {}, originalUrl: "/admin/x", get: () => "" };
    const res = { redirect() {}, status() { return res; }, json() {} };
    await handle(req, res, () => { passed = true; });
    if (!passed) return false;
  }
  return true;
}
function gatePasses(entry, session) {
  const role = gate.roleOf(session);
  return Boolean(role && gate.WHO[entry.who].includes(role));
}

test("the route's own guard and the map agree for every kind of account", async () => {
  const router = adminRouter();
  for (const { key, layer } of routesOf(router)) {
    const entry = ROUTES[key];
    const guards = layer.route.stack.slice(0, -1).map((l) => l.handle);
    const narrowed = guards.some((g) => ["ensureOrgChartAccess", "ensureAdminOrGrantedOrg", "ensureAdminOrExitingOrg"].includes(g.name));
    for (const [name, session] of Object.entries(SESSIONS)) {
      const byGate = gatePasses(entry, session);
      const byGuard = await guardPasses(guards, session);
      if (!PLATFORM.includes(name)) {
        assert.equal(byGate, false, `${key}: the gate refuses ${name}`);
        // The route's own guard (a second lock) must refuse them too, unless it has none and the gate is the lock.
        const ownLock = guards.some((g) => /^ensure/.test(g.name));
        if (ownLock) assert.equal(byGuard, false, `${key}: the route's own guard refuses ${name}`);
        continue;
      }
      if (byGuard && !byGate) assert.fail(`${key}: the route lets ${name} in but the map doesn't`);
      if (byGate && !byGuard && !narrowed && guards.some((g) => /^ensure/.test(g.name))) {
        assert.fail(`${key}: the map lets ${name} in but the route's own guard doesn't`);
      }
    }
    if (!guards.some((g) => /^ensure/.test(g.name))) assert.equal(entry.who, "staff", `${key} has no guard of its own, so the map's line is the lock: staff at most`);
  }
});

test("an Internal Worker is refused everything a Mini Admin is, and a Mini Admin everything an Admin alone may do", () => {
  for (const [key, entry] of Object.entries(ROUTES)) {
    const worker = gatePasses(entry, SESSIONS["Internal Worker"]);
    const mini = gatePasses(entry, SESSIONS["Mini Admin"]);
    if (entry.who === "mini") assert.ok(!worker, key);
    if (entry.who === "admin") assert.ok(!worker && !mini, key);
  }
});

// ---- the order of the locks --------------------------------------------------------------------------
test("the gate sits after sign-in checks and before every route", () => {
  const stack = adminRouter().stack;
  const names = stack.map((l) => (l.route ? "route" : l.name));
  const authAt = names.indexOf("isAuthenticated");
  const gateAt = names.indexOf("adminGate");
  const firstRoute = names.indexOf("route");
  assert.ok(authAt >= 0 && gateAt > authAt, "the gate comes after isAuthenticated");
  assert.ok(names.indexOf("fetchUserInfo") < gateAt, "and after the account type is read again from the database");
  assert.ok(gateAt < firstRoute, "and before any route");
});

test("Shards, Migration queue and Backups keep their locks, in order, before every page", () => {
  for (const [prefix, rule] of Object.entries(STANDALONE)) {
    const router = require(rule.module);
    const names = router.stack.map((l) => (l.route ? `route:${l.route.path}` : l.name));
    const at = (name) => names.indexOf(name);
    assert.equal(at("requireSuperAdmin"), 0, `${prefix}: a platform super admin comes first`);
    assert.ok(at("adminStandaloneGate") > at("requireSuperAdmin"), `${prefix}: the same-site, quiet-spell and audit gate`);
    const routeAt = (path) => names.indexOf(`route:${path}`);
    names.forEach((name, index) => {
      if (!name.startsWith("route:")) return;
      const open = rule.open.fresh.includes(name.slice(6));
      if (rule.fresh && !open) assert.ok(at("requireFreshPassword") >= 0 && at("requireFreshPassword") < index, `${prefix} ${name}: the password step comes first`);
      const codeOpen = rule.open.code.includes(name.slice(6));
      if (rule.code && !codeOpen) assert.ok(at("adminCodeGate") >= 0 && at("adminCodeGate") < index, `${prefix} ${name}: the authenticator code comes first`);
    });
    assert.ok(routeAt("/") > 0 || prefix, `${prefix} has pages`);
  }
  const server = read("server.js");
  const standalone = ["/admin/shards", "/admin/migrations", "/admin/backups"].map((p) => server.indexOf(`app.use("${p}"`));
  const admin = server.indexOf('app.use("/admin", adminRoute)');
  standalone.forEach((at) => assert.ok(at > 0 && at < admin, "mounted before the main admin router"));
});

test("nothing else in the app mounts an address under /admin", () => {
  const server = read("server.js");
  const mounts = [...server.matchAll(/app\.(?:get|post|put|delete|use)\(\s*["'`](\/admin[^"'`]*)/g)].map((m) => m[1]);
  const allowed = new Set(["/admin", "/admin/shards", "/admin/migrations", "/admin/backups"]);
  assert.ok(mounts.length >= 4);
  mounts.forEach((mount) => assert.ok(allowed.has(mount), `server.js mounts ${mount}`));
  // The routers that other code mounts under /admin are the four above and nothing else.
  for (const file of fs.readdirSync(path.join(__dirname, "..", "routes")).filter((f) => f.endsWith(".js"))) {
    if (["adminRoute.js", "shardAdminRoute.js", "backupAdminRoute.js", "migrationAdminRoute.js", "carpoolRoute.js"].includes(file)) continue;
    assert.ok(!/\/admin\/(shards|migrations|backups|superDashboard|superSettings)/.test(read("routes", file)), `${file} borrows an admin address`);
  }
});

test("a route nobody wrote down is treated as Admin only, and the road to a line is the right one", () => {
  const router = adminRouter();
  const fake = { stack: [...router.stack] };
  const express = require("express");
  const extra = express.Router();
  extra.get("/brand-new-page", (req, res) => res.end());
  const found = gate.entryFor(extra, "GET", "/brand-new-page");
  assert.equal(found.key, "GET /brand-new-page");
  assert.equal(found.entry, null, "no line: the gate treats it as Admin only and logs it");
  assert.ok(fake.stack.length > 100);
  // The more specific address wins where two could match.
  assert.equal(gate.entryFor(router, "GET", "/hubs/add-ons").key, "GET /hubs/add-ons");
  assert.equal(gate.entryFor(router, "GET", "/hubs/12/billing").key, "GET /hubs/:hubId(\\d+)/billing");
  assert.equal(gate.entryFor(router, "POST", "/hubs/12/set-password").key, "POST /hubs/:hubId/set-password");
  assert.equal(gate.entryFor(router, "HEAD", "/profile").key, "GET /profile");
  assert.equal(gate.entryFor(router, "GET", "/no/such/page"), null);
});

// ---- small rules the gate and the pages share ---------------------------------------------------------
test("ids are plain whole numbers", () => {
  ["1", 12, "2147483647"].forEach((v) => assert.ok(accounts.idOf(v), String(v)));
  ["0", "-1", "12abc", "0x9", "1e3", " ", "", null, undefined, "2147483648", "99999999999", 1.5, "1.5", "١٢", [1], {}].forEach((v) => assert.equal(accounts.idOf(v), null, String(v)));
  assert.deepEqual(accounts.idsOf(["1", "2", "2"]), [1, 2]);
  assert.equal(accounts.idsOf(["1", "x"]), null);
  assert.equal(accounts.idsOf(Array.from({ length: 501 }, (_, i) => i + 1)), null);
});

test("another site, a school's subdomain and a missing origin are told apart", () => {
  const req = (headers, method = "POST") => ({ method, get: (name) => headers[name.toLowerCase()] });
  const host = "managira.com";
  assert.equal(gate.crossHostReason(req({ host, origin: "https://managira.com" })), null);
  assert.equal(gate.crossHostReason(req({ host, origin: "https://evil.example" })), "origin");
  assert.equal(gate.crossHostReason(req({ host, origin: "https://school.managira.com" })), "origin", "a school's own subdomain is not the admin page");
  assert.equal(gate.crossHostReason(req({ host, origin: "null" })), "origin");
  assert.equal(gate.crossHostReason(req({ host, referer: "https://evil.example/admin" })), "referer");
  assert.equal(gate.crossHostReason(req({ host, referer: "https://managira.com/admin/x" })), null);
  assert.equal(gate.crossHostReason(req({ host, origin: "https://evil.example" }, "GET")), null, "reading is not a change");
  assert.equal(gate.crossHostReason(req({ host: "127.0.0.1:4412", origin: "http://127.0.0.1:4412" })), null);
});

test("web links and download names are safe", () => {
  assert.equal(accounts.webLink("https://example.org/give"), "https://example.org/give");
  ["javascript:alert(1)", "data:text/html,x", "//evil.example", "ftp://x.org", "https://x.org/<script>", "not a link", ""].forEach((v) => assert.equal(accounts.webLink(v), null, v));
  assert.equal(accounts.downloadName('Café "North"\r\nX-Evil: 1', ".csv"), "Cafe_North_X-Evil_1.csv");
  assert.ok(!/[\r\n"]/.test(accounts.downloadName("a\r\nb\"c", ".pdf")));
});
