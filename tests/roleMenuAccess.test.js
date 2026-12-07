"use strict";
// Who sees and reaches what in Management Tools and Settings, role by role: manager, supervisor, teacher, driver,
// the school's own account and a Managira admin looking in. The menu (utils/workspaceAccess.js), the page finder, the
// server's guards on each address and the Settings page must all say the same thing: Billing & plan, Integrations,
// API service accounts, Tenant configuration and Mira's settings belong to managers, and to anyone a manager
// explicitly gave the matching permission on the staff form, never to a role default or an old saved list.
// No database: a stand-in answers the few questions asked of it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  PERMISSIONS,
  PERMISSION_OPTIONS,
  PERMISSIONS_SAVED_KEY,
  MANAGER_ONLY_PERMISSIONS,
  effectivePermissionsForRole,
  userHasPermission,
  requirePermission,
} = require("../middleware/permissionMiddleware");
const { workspaceAccess, MANAGEMENT_GROUPS, managementGroupOf } = require("../utils/workspaceAccess");
const { pagesFor, PAGES } = require("../utils/pageFinder");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const ALL_KEYS = PERMISSION_OPTIONS.filter((o) => !o.retired).map((o) => o.key);
const FEATURES = ["Student and Guardian Profile", "Create Files", "School Website", "PayGira", "Assessment Tracking", "Terminal Report", "Set Assessment Questions"];

let nextSchool = 940000;
const newSchool = () => { nextSchool += 1; return nextSchool; };
const SWITCHES = /SELECT transportation_activated, mira_activated FROM organizations/;
// A database that answers by what the question looks like; anything else finds nothing.
const fakeDb = (savedKeys = []) => ({
  async query(text) {
    const sql = String(text);
    if (SWITCHES.test(sql)) return { rows: [{ transportation_activated: true, mira_activated: true }] };
    if (/SELECT permission_key FROM user_permissions/.test(sql)) return { rows: savedKeys.map((permission_key) => ({ permission_key })) };
    return { rows: [] };
  },
});

// Each role as the app sees it: the session, what is saved on the staff form, and the keys it holds.
const ROLES = {
  manager: { role: "Manager", accountType: "Manager", saved: [...ALL_KEYS, PERMISSIONS_SAVED_KEY] },
  school: { role: "Manager", accountType: "Organization", saved: [] },
  admin: { role: "Admin", accountType: "Admin", saved: [] },
  supervisor: { role: "Supervisor", accountType: "Supervisor", saved: [] },
  teacher: { role: "Teacher", accountType: "Teacher", saved: [] },
  driver: { role: "Driver", accountType: "Driver", saved: [] },
};
const MANAGERS = ["manager", "school", "admin"];
const OTHERS = ["supervisor", "teacher", "driver"];

const actorFor = (name, school, saved = ROLES[name].saved) => ({ userId: 7000 + school, userRole: ROLES[name].role, accountType: ROLES[name].accountType, organizationId: school, userEmail: `${name}@school.example`, saved });
const holds = async (name, key, savedOverride) => {
  const school = newSchool();
  const saved = savedOverride || ROLES[name].saved;
  const actor = actorFor(name, school, saved);
  return userHasPermission(fakeDb(saved), actor, key);
};
// The keys a role holds, the way the app grants them to the menus (managers and the school's account hold everything).
const keysOf = (name, savedOverride) => {
  if (MANAGERS.includes(name) && name !== "manager") return ALL_KEYS;
  return effectivePermissionsForRole(ROLES[name].role, savedOverride || ROLES[name].saved);
};
const accessOf = (name, savedOverride) => workspaceAccess({ permissions: keysOf(name, savedOverride), features: FEATURES, role: ROLES[name].role, featureOn: () => true });

test("the hidden areas are listed once: billing, integrations, service accounts, Mira settings, single sign-on", () => {
  assert.deepEqual([...MANAGER_ONLY_PERMISSIONS].sort(), ["manage_billing", "manage_sso", "settings_integrations", "settings_mira", "settings_service_accounts"]);
});

test("each role's menu: Products & integrations, Service accounts and Mira only for managers and the school's account", () => {
  for (const name of MANAGERS) {
    const a = accessOf(name);
    assert.equal(a.management.integrations, true, name);
    assert.equal(a.management.serviceAccounts, true, name);
    assert.equal(a.management.mira, true, name);
    assert.equal(a.settings.integrations && a.settings.serviceAccounts, true, name);
  }
  for (const name of OTHERS) {
    const a = accessOf(name);
    assert.equal(a.management.integrations, false, name);
    assert.equal(a.management.serviceAccounts, false, name);
    assert.equal(a.management.mira, false, name);
    assert.equal(a.settings.integrations, false, name);
    assert.equal(a.settings.serviceAccounts, false, name);
  }
});

test("Finance (PayGira) settings and the school's billing are never a role default", () => {
  for (const name of OTHERS) {
    const keys = keysOf(name);
    MANAGER_ONLY_PERMISSIONS.forEach((key) => assert.ok(!keys.includes(key), `${name} holds ${key}`));
    const a = accessOf(name);
    assert.equal(a.paygira.settings, false, name);
    assert.equal(a.paygira.payouts, false, name);
    assert.equal(a.paygira.inMenu, false, name);
  }
});

test("the server's answer for each sensitive permission, role by role", async () => {
  for (const key of [...MANAGER_ONLY_PERMISSIONS, PERMISSIONS.MANAGE_SETTINGS]) {
    for (const name of MANAGERS) assert.equal(await holds(name, key), true, `${name} ${key}`);
    for (const name of OTHERS) assert.equal(await holds(name, key), false, `${name} ${key}`);
  }
});

test("an old saved list never gives a teacher or supervisor the follow-ups of Manage Settings; a manager keeps them", async () => {
  const legacy = ["manage_settings", "settings_profile", "manage_students"]; // saved before follow-ups and before the saved marker
  for (const name of ["supervisor", "teacher"]) {
    const keys = effectivePermissionsForRole(ROLES[name].role, ["manage_settings"]);
    assert.ok(keys.includes("settings_profile"), "the ordinary follow-ups still come with it");
    ["settings_integrations", "settings_service_accounts", "settings_mira", "manage_sso"].forEach((key) => assert.ok(!keys.includes(key), `${name} ${key}`));
    assert.equal(await holds(name, "settings_integrations", legacy), false, name);
  }
  const manager = effectivePermissionsForRole("Manager", ["manage_settings"]);
  ["settings_integrations", "settings_service_accounts", "settings_mira"].forEach((key) => assert.ok(manager.includes(key), key));
});

test("what a manager ticks on the staff form is kept, only that one", async () => {
  const saved = ["manage_settings", "settings_integrations", PERMISSIONS_SAVED_KEY];
  assert.equal(await holds("teacher", "settings_integrations", saved), true);
  assert.equal(await holds("teacher", "settings_service_accounts", saved), false);
  assert.equal(await holds("teacher", "manage_billing", saved), false);
  const a = accessOf("teacher", saved);
  assert.equal(a.management.integrations, true);
  assert.equal(a.management.serviceAccounts, false);
  assert.equal(a.management.mira, false);
  // A driver can only ever hold driving permissions, whatever is saved.
  assert.equal(await holds("driver", "settings_integrations", saved), false);
  assert.equal(accessOf("driver", saved).management.integrations, false);
});

test("every Management item, role by role, never offers a page that sends the person away", () => {
  const items = (name) => Object.entries(accessOf(name).management).filter(([key, on]) => key !== "any" && on).map(([key]) => key);
  assert.deepEqual(items("driver"), ["birthdays"]);
  ["integrations", "serviceAccounts", "mira"].forEach((key) => {
    OTHERS.forEach((name) => assert.ok(!items(name).includes(key), `${name} ${key}`));
    MANAGERS.forEach((name) => assert.ok(items(name).includes(key), `${name} ${key}`));
  });
  // Birthdays stays for everyone.
  [...MANAGERS, ...OTHERS].forEach((name) => assert.ok(items(name).includes("birthdays"), name));
});

// ---- the guards on each address -------------------------------------------------------------------------------------

const routerOf = (file) => { const r = require(`../routes/${file}`); return r.stack.filter((layer) => layer.route).map((layer) => ({ path: layer.route.path, methods: Object.keys(layer.route.methods), handlers: layer.route.stack.map((s) => s.handle) })); };
const keysAsked = (route) => route.handlers.flatMap((h) => h.permissionKeys || []);

test("every address of the Integrations, Mira, billing and plan areas asks for the matching permission", () => {
  const account = routerOf("accountRoute");
  const asks = (p, method, key) => {
    const matches = account.filter((r) => r.path === p && r.methods.includes(method));
    assert.ok(matches.length, `${method} ${p} exists`);
    matches.forEach((route) => assert.ok(keysAsked(route).includes(key), `${method} ${p} asks for ${key}`));
  };
  ["/integrations"].forEach((p) => asks(p, "get", PERMISSIONS.SETTINGS_INTEGRATIONS));
  ["/mira", "/mira/info", "/mira/users", "/mira/user/:userId"].forEach((p) => asks(p, "get", PERMISSIONS.SETTINGS_MIRA));
  asks("/mira/user/:userId", "post", PERMISSIONS.SETTINGS_MIRA);
  asks("/mira/activate", "post", PERMISSIONS.SETTINGS_MIRA);
  ["/sms/settings", "/sms/activate", "/whatsapp/connect", "/google-classroom/options", "/student-portal/activate", "/transportation/activate"]
    .forEach((p) => asks(p, "post", PERMISSIONS.SETTINGS_INTEGRATIONS));
  // The driver's Google Maps, Apple Maps and Waze are built in: their old switches have no address any more.
  ["/transportation/google-maps-nav/activate", "/transportation/apple-maps-nav/activate"].forEach((p) => assert.ok(!account.some((r) => r.path === p), `${p} is gone`));
  ["/update-plan", "/update-card"].forEach((p) => asks(p, "get", PERMISSIONS.MANAGE_BILLING));
  ["/update-plan", "/cards/set-primary", "/remove-card", "/settings/payout-preference", "/settings/platform-fee-bearer"].forEach((p) => asks(p, "post", PERMISSIONS.MANAGE_BILLING));
  asks("/invoices/:invoiceId/pdf", "get", PERMISSIONS.MANAGE_BILLING);
});

test("every address of API access asks for Service Accounts", () => {
  const routes = routerOf("apiAccessRoute");
  assert.ok(routes.length > 10);
  routes.forEach((route) => assert.ok(keysAsked(route).includes(PERMISSIONS.SETTINGS_SERVICE_ACCOUNTS), `${route.methods} ${route.path}`));
});

// Runs a guard the way a request meets it: a page visit is redirected, a script's request is answered with JSON 403.
async function meet(guard, name, { json = false } = {}) {
  const school = newSchool();
  const info = ROLES[name];
  const database = fakeDb(info.saved);
  const user = { user_id: 7000 + school, account_type: info.accountType, email: `${name}@school.example` };
  const req = {
    app: { get: () => database }, originalUrl: "/x", headers: json ? { accept: "application/json" } : { accept: "text/html" },
    session: { organizationId: school, userRole: info.role, accountType: info.accountType, ...(name === "school" ? { user: { ...user, user_id: school } } : { user, userId: user.user_id }) },
    flash() {},
  };
  const out = { next: false, status: null, redirect: null, body: null };
  const res = { redirect(to) { out.redirect = to; return this; }, status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
  await guard(req, res, () => { out.next = true; });
  return out;
}

test("direct visits: a manager gets in; a supervisor, teacher or driver is sent back to their dashboard, and a script gets JSON 403", async () => {
  const account = routerOf("accountRoute");
  const hidden = [["/integrations", "get"], ["/mira", "get"], ["/update-plan", "get"], ["/update-plan", "post"], ["/settings/payout-preference", "post"], ["/sms/settings", "post"]];
  for (const [p, method] of hidden) {
    const route = account.find((r) => r.path === p && r.methods.includes(method));
    const guard = route.handlers.find((h) => h.permissionKeys);
    for (const name of MANAGERS) assert.equal((await meet(guard, name)).next, true, `${name} ${method} ${p}`);
    for (const name of OTHERS) {
      const page = await meet(guard, name);
      assert.equal(page.next, false, `${name} ${p}`);
      assert.equal(page.redirect, "/common/orgDashboard", `${name} ${p}`);
      const script = await meet(guard, name, { json: true });
      assert.equal(script.next, false, `${name} ${p} json`);
      assert.equal(script.status, 403, `${name} ${p} json`);
      assert.equal(script.body.success, false);
    }
  }
  const api = routerOf("apiAccessRoute").find((r) => r.path === "/service-accounts" && r.methods.includes("get"));
  const guard = api.handlers.find((h) => h.permissionKeys);
  for (const name of MANAGERS) assert.equal((await meet(guard, name)).next, true, name);
  for (const name of OTHERS) assert.equal((await meet(guard, name)).next, false, name);
});

test("the plan page stays public for visitors, and is refused to signed-in staff without Manage Billing", async () => {
  const route = routerOf("accountRoute").find((r) => r.path === "/service-plan" && r.methods.includes("get"));
  const gate = route.handlers[0];
  assert.equal(gate.name, "billingStaffOnly");
  const visit = async (name, session, json = false) => {
    const school = newSchool();
    const info = ROLES[name || "teacher"];
    const user = { user_id: 7000 + school, account_type: info.accountType, email: `${name}@school.example` };
    const held = session || { organizationId: school, userRole: info.role, accountType: info.accountType, ...(name === "school" ? { user: { ...user, user_id: school } } : { user, userId: user.user_id }) };
    const req = { app: { get: () => fakeDb(info.saved) }, headers: { accept: json ? "application/json" : "text/html" }, session: held, flash() {} };
    const out = { next: false, redirect: null, status: null };
    const res = { redirect(to) { out.redirect = to; return this; }, status(code) { out.status = code; return this; }, json() { return this; } };
    await gate(req, res, () => { out.next = true; });
    return out;
  };
  assert.equal((await visit("teacher", { registrationDetails: { schoolName: "x" } })).next, true, "a new school choosing its plan");
  assert.equal((await visit("teacher", { guardianId: 5, userRole: "Guardian", organizationId: 12 })).next, true, "not staff: left to the page");
  for (const name of MANAGERS) assert.equal((await visit(name)).next, true, name);
  for (const name of ["supervisor", "teacher"]) {
    const page = await visit(name);
    assert.equal(page.next, false, name);
    assert.equal(page.redirect, "/common/orgDashboard", name);
    assert.equal((await visit(name, null, true)).status, 403, name);
  }
  assert.equal((await visit("driver")).redirect, "/driver/dashboard");
});

test("Tenant configuration: managers only, even for someone holding Manage Settings", () => {
  const tenant = require("../controllers/tenantController");
  const check = (session) => { const out = {}; tenant.managersOnly({ session }, { status(c) { out.status = c; return this; }, json(b) { out.body = b; } }, () => { out.next = true; }); return out; };
  assert.equal(check({ userRole: "Manager" }).next, true);
  assert.equal(check({ userRole: "Admin", accountType: "Organization" }).next, true);
  assert.equal(check({ userRole: "Admin", superAdminOrgSwitch: true, organizationId: 5, userId: 9 }).next, true);
  for (const role of ["Supervisor", "Teacher", "Driver"]) assert.equal(check({ userRole: role, accountType: role }).status, 403, role);
  // The route also asks for Manage Settings first.
  const route = routerOf("accountRoute").find((r) => r.path === "/settings/tenant" && r.methods.includes("get"));
  assert.ok(route, "the tenant route is mounted");
  assert.ok(keysAsked(route).includes(PERMISSIONS.MANAGE_SETTINGS));
});

// ---- the page finder, the Settings page and the Management menu ------------------------------------------------------

test("the page finder lists none of the hidden pages to a supervisor, teacher or driver", () => {
  const hiddenLabels = ["Products & integrations", "Products & integrations: Integrations", "Mira", "Service accounts", "Billing & plan"];
  for (const name of [...MANAGERS, ...OTHERS]) {
    const access = accessOf(name);
    const perms = keysOf(name);
    const list = pagesFor(access, () => true, { driver: name === "driver", perms });
    const labels = list.map((p) => p.label);
    for (const label of hiddenLabels) {
      assert.equal(labels.includes(label), MANAGERS.includes(name), `${name} sees ${label}: ${labels.includes(label)}`);
    }
    // "billing" and "api" must not find Settings for someone who can't use them.
    const settings = list.filter((p) => p.label === "Settings").map((p) => p.words).join(" ");
    if (OTHERS.includes(name)) assert.doesNotMatch(settings, /billing|plan|integration/i, name);
  }
});

test("the page finder shows Management in the menu's two groups, in the menu's order", () => {
  const perms = ALL_KEYS;
  const access = workspaceAccess({ permissions: perms, features: FEATURES, role: "Manager", featureOn: () => true });
  const list = pagesFor(access, () => true, { perms });
  const daily = list.filter((p) => p.group === "Daily").map((p) => p.label);
  const setup = list.filter((p) => p.group === "School setup").map((p) => p.label);
  assert.ok(daily.length >= 6 && setup.length >= 6);
  assert.ok(daily.includes("Parents & guardians") && daily.includes("Birthdays"));
  assert.ok(setup.includes("School years & terms") && setup.includes("Products & integrations") && setup.includes("Service accounts"));
  const at = (label) => list.findIndex((p) => p.label === label);
  assert.ok(at("Parents & guardians") < at("School years & terms"), "Daily comes first");
  assert.ok(at("Users / employees") < at("Docs & sheets"));
});

test("Management has two groups, every item in exactly one, and the menu and finder agree on the list", () => {
  assert.deepEqual(MANAGEMENT_GROUPS.map((g) => g.id), ["daily", "setup"]);
  const all = MANAGEMENT_GROUPS.flatMap((g) => g.items);
  assert.equal(new Set(all).size, all.length, "no item twice");
  const view = read("views/common/managementTools.ejs");
  const viewKeys = [...view.matchAll(/^\s+'([a-z-]+)': \{ show: /gm)].map((m) => m[1]);
  assert.deepEqual([...viewKeys].sort(), [...all].sort(), "the menu draws exactly the grouped items");
  PAGES.filter((p) => p.section).forEach((p) => assert.ok(managementGroupOf(p.section), `${p.label} is in a group`));
  assert.equal(managementGroupOf("integrations"), "setup");
  assert.equal(managementGroupOf("birthdays"), "daily");
  // The two "Turn on" shortcuts that opened Integrations again are gone.
  assert.doesNotMatch(view, /nav-link--off|nav-turn-on"/);
});

test("Management shows headings only when both groups have something, quiet like Class Tools' labels", () => {
  const view = read("views/common/managementTools.ejs");
  assert.match(view, /_mgmtHeadings = _mgmtVisible\.length > 1/);
  assert.match(view, /<li class="nav-section-label" role="presentation"/);
  assert.match(view, /nav-section-label > span \{ font-size: 10px; font-weight: 700;[^}]*text-transform: uppercase/);
  assert.match(view, /\.management-nav \.nav-list \{ gap: 4px !important; \}/, "the tight spacing is kept");
  assert.match(view, /min-height: 40px !important/);
});

test("the Settings page sends billing and plan data only to someone who may open Billing & plan", () => {
  const view = read("views/account/settings.ejs");
  assert.match(view, /<% if \(_canBillingSettings\) \{ %>\s*<div class="modal-overlay" id="payment-method-modal">/);
  assert.match(view, /<% \} else \{ %>\s*<div class="modal-overlay" id="payment-method-modal"><\/div>\s*<div class="modal-overlay" id="plan-modal"><\/div>\s*<% \} %>/);
  assert.match(view, /resolvedStripePublishableKey = _canBillingSettings &&/);
  // The nav: Billing & plan, Tenant configuration, Access tokens each behind their own check.
  assert.match(view, /<% if \(_canBillingSettings\) \{ %>\s*<li><button class="nav-link" data-target="billing">/);
  assert.match(view, /<% if \(_canTenant\) \{ %>\s*<li><button class="nav-link" data-target="tenant">/);
  assert.match(view, /<% if \(_canTokenSettings && _canSecuritySettings\) \{ %>\s*<li><button class="nav-link" data-target="access-tokens">/);
  assert.match(view, /_canTenant = Boolean\(\(locals\.userPermissions \|\| \[\]\)\.includes\('manage_settings'\) && _isManager\)/);
});

test("the class menu's first item is Overview, once", () => {
  const view = read("views/common/classDashboard.ejs");
  assert.match(view, /data-nav-key="overview"[\s\S]{0,200}?nav-link-label">Overview</);
  assert.doesNotMatch(view, /nav-link-label">Class Room</);
  assert.equal((view.match(/data-nav-key="overview"/g) || []).length, 1);
  assert.equal((view.match(/data-nav-key="paygira"/g) || []).length, 1, "Finance once in the class menu");
});

test("a typed address of a manager's page opens its Management panel for a manager, and meets the page's own refusal for anyone else", async () => {
  const workspaceOnly = require("../middleware/workspaceOnly");
  const visit = async (pathname, name) => {
    const school = newSchool();
    const info = ROLES[name];
    const user = { user_id: 7000 + school, account_type: info.accountType, email: `${name}@school.example` };
    const req = {
      method: "GET", path: pathname, originalUrl: pathname, query: {},
      session: { organizationId: school, userRole: info.role, accountType: info.accountType, ...(name === "school" ? { user: { ...user, user_id: school } } : { user, userId: user.user_id }) },
      get: (header) => ({ "Sec-Fetch-Dest": "document" })[header],
    };
    const out = { redirected: null, nexted: false };
    await workspaceOnly(fakeDb(info.saved))(req, { redirect: (to) => { out.redirected = to; } }, () => { out.nexted = true; });
    return out;
  };
  for (const [pathname, panel] of [["/account/integrations", "integrations"], ["/account/mira", "mira"], ["/api-access/service-accounts", "service-accounts"]]) {
    for (const name of MANAGERS) assert.match((await visit(pathname, name)).redirected || "", new RegExp(`^/common/management\\?panel=${panel}&`), `${name} ${pathname}`);
    for (const name of OTHERS) {
      const out = await visit(pathname, name);
      assert.equal(out.redirected, null, `${name} ${pathname}`);
      assert.equal(out.nexted, true, `${name} ${pathname} reaches the page's own guard`);
    }
  }
});
