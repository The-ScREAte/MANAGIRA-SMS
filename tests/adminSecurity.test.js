// Attacks on Managira Admin, run against a local copy of the app (the throwaway database, never the
// hosted one). Start the copy first:
//   CODE_DIR=<this checkout> node ~/.managira-local-copy/tools/loadtest/startApp.js 4412
// and run this file with DB_CONNECTION_STRING at the local database (postgres://postgres@127.0.0.1:55432/postgres)
// and ADMIN_SEC_BASE=http://127.0.0.1:4412 (the default). Without a running copy every test is skipped.
//
// Every id used here is one no school has, so a guard that failed would find nothing to change; the
// people it makes are removed again at the end.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const BASE = process.env.ADMIN_SEC_BASE || "http://127.0.0.1:4412";
const DB_URL = process.env.DB_CONNECTION_STRING || "";
const LOCAL = /127\.0\.0\.1|localhost/.test(DB_URL) && /:55432/.test(DB_URL);
const NOBODY_ID = 2147000000; // a whole number no school, hub, user or ticket has
const PASSWORD = "Test-pass-12345";
const TAG = "adminsec";

let pool;
let up = false;
const people = {};
const sids = [];
const startedAt = new Date();

async function reachable() {
  try {
    return (await fetch(`${BASE}/health`)).ok;
  } catch (_) {
    return false;
  }
}

async function makeSession(patch = {}) {
  const r = await fetch(`${BASE}/account/login?x=${crypto.randomBytes(3).toString("hex")}`, { redirect: "manual" });
  const raw = (r.headers.get("set-cookie") || "").match(/connect\.sid=([^;]+)/);
  const sid = decodeURIComponent(raw[1]).replace(/^s:/, "").split(".")[0];
  sids.push(sid);
  await pool.query("UPDATE user_sessions SET sess = sess::jsonb || $1::jsonb WHERE sid = $2", [JSON.stringify({ lastActivity: Date.now(), ...patch }), sid]);
  return { cookie: `connect.sid=${raw[1]}`, sid };
}

async function call(session, method, path, { body, form = true, headers = {}, json = true } = {}) {
  const init = {
    method,
    redirect: "manual",
    headers: {
      ...(session ? { Cookie: session.cookie } : {}),
      Origin: BASE,
      Referer: `${BASE}/admin`,
      "Sec-Fetch-Site": "same-origin",
      ...(json ? { Accept: "application/json" } : {}),
      ...headers,
    },
  };
  if (body !== undefined) {
    if (form) {
      init.headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(Object.entries(body).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, String(x)]) : [[k, String(v)]]))).toString();
    } else {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
  }
  const res = await fetch(`${BASE}${path}`, init);
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location") || "", text, headers: res.headers };
}

const refused = (res) => res.status === 401 || res.status === 403;

test.before(async () => {
  up = LOCAL && (await reachable());
  if (!up) return;
  pool = new Pool({ connectionString: DB_URL, max: 4 });
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const make = async (kind, email) => (await pool.query(
    `INSERT INTO users (first_name, last_name, email, account_type, password, organization_id) VALUES ($1, 'Sec', $2, $3, $4, NULL) RETURNING user_id`,
    [kind.replace(/\W/g, ""), email, kind, hash]
  )).rows[0].user_id;
  const admin = (await pool.query("SELECT user_id FROM users WHERE account_type = 'Admin' AND organization_id IS NULL AND email NOT LIKE $1 ORDER BY user_id LIMIT 1", [`${TAG}-%`])).rows[0].user_id;
  const teacher = (await pool.query("SELECT user_id, organization_id FROM users WHERE account_type = 'Teacher' AND organization_id IS NOT NULL ORDER BY user_id LIMIT 1")).rows[0];
  const manager = (await pool.query("SELECT user_id, organization_id FROM users WHERE account_type = 'Manager' AND organization_id IS NOT NULL ORDER BY user_id LIMIT 1")).rows[0];
  Object.assign(people, {
    admin,
    admin2: await make("Admin", `${TAG}-admin2@example.invalid`),
    mini: await make("Mini Admin", `${TAG}-mini@example.invalid`),
    worker: await make("Internal Worker", `${TAG}-worker@example.invalid`),
    teacher,
    manager,
  });
  const fresh = Date.now() + 3600e3;
  const platform = (id, type, more = {}) => ({ userId: id, accountType: type, userRole: type, firstName: "Sec", ...more });
  const sessions = {
    admin: await makeSession(platform(admin, "Admin", { shardConfirmedAt: fresh })),
    adminNoStepUp: await makeSession(platform(admin, "Admin")),
    admin2: await makeSession(platform(people.admin2, "Admin", { shardConfirmedAt: fresh })),
    mini: await makeSession(platform(people.mini, "Mini Admin", { shardConfirmedAt: fresh })),
    worker: await makeSession(platform(people.worker, "Internal Worker", { shardConfirmedAt: fresh })),
    manager: await makeSession({ userId: manager.user_id, accountType: "Manager", userRole: "Manager", organizationId: manager.organization_id, shardConfirmedAt: fresh }),
    teacher: await makeSession({ userId: teacher.user_id, accountType: "Teacher", userRole: "Teacher", organizationId: teacher.organization_id }),
    school: await makeSession({ accountType: "Organization", userRole: "Manager", organizationId: manager.organization_id, user: { user_id: 1, email: "school@example.invalid", account_type: "Organization" } }),
    hub: await makeSession({ hubId: 2, accountType: "Hub", hubEmail: "hub@example.invalid" }),
    parent: await makeSession({ guardianId: 31457, accountType: "Guardian", userRole: "Guardian", organizationId: 63 }),
    student: await makeSession({ studentId: 1, accountType: "Student", userRole: "Student", organizationId: 63 }),
  };
  people.sessions = sessions;
});

test.after(async () => {
  if (!pool) return;
  await pool.query("DELETE FROM internal_contacts WHERE contact_name LIKE $1", [`${TAG}%`]).catch(() => {});
  await pool.query("DELETE FROM employment WHERE title LIKE $1", [`${TAG}%`]).catch(() => {});
  await pool.query("DELETE FROM shard_audit WHERE created_at >= $1 AND (action LIKE 'admin.%')", [startedAt]).catch(() => {});
  await pool.query("DELETE FROM users WHERE email LIKE $1", [`${TAG}-%`]).catch(() => {});
  if (sids.length) await pool.query("DELETE FROM user_sessions WHERE sid = ANY($1)", [sids]).catch(() => {});
  await pool.end();
});

const skipUnlessUp = (t) => { if (!up) { t.skip(`needs the local copy at ${BASE} and the local database`); return true; } return false; };

// ---------------------------------------------------------------------------------------------------
const SENSITIVE = [
  ["GET", "/admin/billing-rules", undefined, "admin"],
  ["GET", "/admin/employment", undefined, "admin"],
  ["GET", "/admin/api-requests", undefined, "admin"],
  ["GET", "/admin/school-export", undefined, "admin"],
  ["GET", "/admin/superSettings", undefined, "admin"],
  ["GET", "/admin/superDashboard", undefined, "admin"],
  ["GET", "/admin/superDashboard/users/ajax", undefined, "admin"],
  ["GET", "/admin/audit-log.json", undefined, "admin"],
  ["POST", "/admin/hold", { orgId: NOBODY_ID }, "admin"],
  ["POST", "/admin/delete", { orgId: NOBODY_ID }, "admin"],
  ["POST", "/admin/permanentlyDelete", { orgId: NOBODY_ID }, "admin"],
  ["POST", "/admin/hubs/permanently-delete", { hubId: NOBODY_ID }, "admin"],
  ["POST", "/admin/school-export", { organizationId: NOBODY_ID, format: "csv", reason: "adminsec probe", contactConfirmed: "1" }, "admin"],
  ["POST", "/admin/createAdmin", { firstName: "X", lastName: "Y", adminEmail: `${TAG}-nope@example.invalid`, adminRole: "Admin", adminUsername: "x" }, "admin"],
  ["POST", "/admin/editAdminUser/" + NOBODY_ID, { firstName: "X", lastName: "Y", email: `${TAG}-x@example.invalid`, accountType: "Admin" }, "admin"],
  ["POST", "/admin/deleteAdminUser/" + NOBODY_ID, {}, "admin"],
  ["POST", "/admin/toggleAdminHoldStatus", { userId: NOBODY_ID }, "admin"],
  ["POST", "/admin/superDashboard/users/" + NOBODY_ID + "/permissions", { contactAccessMode: "all" }, "admin"],
  ["POST", "/admin/updateStripeSettings", { stripe_mode: "test" }, "admin"],
  ["POST", "/admin/updatePlatformFeeSettings", { platform_fee_percentage: "1" }, "admin"],
  ["POST", "/admin/pricing/addons", {}, "admin"],
  ["POST", "/admin/hubs/" + NOBODY_ID + "/set-password", { newPassword: "Whatever-12345" }, "admin"],
  ["POST", "/admin/api-requests/" + NOBODY_ID + "/grant", {}, "admin"],
  ["POST", "/admin/employment/applications/" + NOBODY_ID + "/hire", {}, "admin"],
  ["POST", "/admin/announcements/ads/reorder", { order: [] }, "admin"],
  ["GET", "/admin/helpMessages", undefined, "mini"],
  ["POST", "/admin/respondMessage", { threadId: NOBODY_ID, response: "x" }, "mini"],
  ["GET", "/admin/hubs", undefined, "mini"],
  ["GET", "/admin/profile", undefined, "staff"],
  ["POST", "/admin/contacts", { contact_name: `${TAG} probe` }, "staff"],
];
const ROLES = ["mini", "worker", "manager", "teacher", "school", "hub", "parent", "student"];
const rank = { admin: ["admin", "admin2"], mini: ["admin", "admin2", "mini"], staff: ["admin", "admin2", "mini", "worker"] };

test("every kind of account against the sensitive addresses: only the right ones get in", async (t) => {
  if (skipUnlessUp(t)) return;
  const s = people.sessions;
  for (const [method, path, body, need] of SENSITIVE) {
    for (const who of [...ROLES, "anonymous"]) {
      if (rank[need].includes(who)) continue;
      const res = await call(who === "anonymous" ? null : s[who], method, path, { body });
      assert.ok(refused(res), `${who} ${method} ${path} -> ${res.status} (wanted 401 or 403)`);
      assert.ok(!/<html|<!doctype/i.test(res.text), `${who} ${method} ${path} drew a page`);
    }
    for (const who of rank[need]) {
      const res = await call(s[who], method, path, { body });
      assert.ok(!refused(res) && res.status < 500, `${who} ${method} ${path} -> ${res.status} (should be let in)`);
    }
  }
});

test("a signed-in Mini Admin or Internal Worker can't edit, hold or delete a full Admin", async (t) => {
  if (skipUnlessUp(t)) return;
  const s = people.sessions;
  for (const who of ["mini", "worker"]) {
    for (const [method, path, body] of [
      ["POST", `/admin/editAdminUser/${people.admin}`, { firstName: "Evil", lastName: "Edit", email: `${TAG}-evil@example.invalid`, accountType: "Internal Worker" }],
      ["POST", "/admin/toggleAdminHoldStatus", { userId: people.admin }],
      ["POST", `/admin/deleteAdminUser/${people.admin}`, {}],
      ["POST", `/admin/superDashboard/users/${people.admin}/delete`, {}],
      ["POST", `/admin/superDashboard/users/${people.admin}/status`, { status: "hold" }],
      ["POST", `/admin/resendAdminInvite/${people.admin}`, {}],
    ]) assert.ok(refused(await call(s[who], method, path, { body })), `${who} ${path}`);
  }
  const row = (await pool.query("SELECT account_type::text AS t, COALESCE(on_hold, FALSE) AS h, first_name FROM users WHERE user_id = $1", [people.admin])).rows[0];
  assert.equal(row.t, "Admin");
  assert.equal(row.h, false);
  assert.notEqual(row.first_name, "Evil");
});

test("a request that doesn't come from the Admin page itself is refused (another site, a school's subdomain, a null origin)", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  const body = { orgId: NOBODY_ID };
  for (const origin of ["https://evil.example", "https://evil.managira.com", "null", "http://127.0.0.1:9999"]) {
    const res = await call(admin, "POST", "/admin/hold", { body, headers: { Origin: origin, Referer: "" } });
    assert.equal(res.status, 403, `Origin ${origin}`);
  }
  // Only a Referer, from another site.
  assert.equal((await call(admin, "POST", "/admin/hold", { body, headers: { Origin: "", Referer: "https://evil.example/x", "Sec-Fetch-Site": "same-origin" } })).status, 403);
  // Neither header, but a browser that says it's cross-site, or a session cookie and no way to tell.
  assert.equal((await call(admin, "POST", "/admin/hold", { body, headers: { Origin: "", Referer: "", "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await call(admin, "POST", "/admin/hold", { body, headers: { Origin: "", Referer: "", "Sec-Fetch-Site": "" } })).status, 403);
  // The same host, the way the real page posts, gets through to the handler.
  assert.ok(!refused(await call(admin, "POST", "/admin/hold", { body })));
  // An address that changes the session is not something another site can start from a link or an image.
  const asLink = await call(admin, "GET", "/admin/org/63", { headers: { "Sec-Fetch-Site": "cross-site" }, json: false });
  assert.equal(asLink.status, 403);
});

test("ids that aren't plain numbers never reach the database", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  for (const bad of ["-1", "0", "0x9", "1e3", "12abc", "1; DROP TABLE users", "99999999999", "' OR 1=1 --", "1.5", "<script>"]) {
    for (const path of ["/admin/hold", "/admin/delete", "/admin/permanentlyDelete", "/admin/restore"]) {
      const res = await call(admin, "POST", path, { body: { orgId: bad } });
      assert.equal(res.status, 400, `${path} orgId=${bad} -> ${res.status}`);
    }
    assert.equal((await call(admin, "POST", "/admin/toggleAdminHoldStatus", { body: { userId: bad } })).status, 400, `toggle userId=${bad}`);
    assert.equal((await call(admin, "POST", "/admin/respondMessage", { body: { threadId: bad, response: "x" } })).status, 400, `ticket ${bad}`);
  }
  // A list: not a number inside it, or too many, is refused whole.
  assert.equal((await call(admin, "POST", "/admin/permanentlyDelete/bulk", { body: { orgIds: ["1", "x"] } })).status, 400);
  assert.equal((await call(admin, "POST", "/admin/permanentlyDelete/bulk", { body: { orgIds: Array.from({ length: 501 }, (_, i) => i + 1) } })).status, 400);
  assert.equal((await call(admin, "POST", "/admin/hubs/permanently-delete/bulk", { body: { hubIds: ["abc"] } })).status, 400);
  // A form field sent twice is a list, not a number.
  assert.equal((await call(admin, "POST", "/admin/hold", { body: { orgId: ["1", "2"] } })).status, 400);
  // An address with a bad id never matches a page.
  for (const path of ["/admin/editAdminUser/abc", "/admin/org/abc", "/admin/hub/1x", "/admin/hubs/abc/billing"]) {
    const res = await call(admin, "GET", path);
    assert.ok(res.status === 400 || res.status === 404 || (res.status === 302 && /\/admin/.test(res.location)), `${path} -> ${res.status} ${res.location}`);
    assert.ok(!/at .*\(.*\.js:\d+/.test(res.text), `${path} shows no stack`);
  }
});

test("a page that needs the password again asks for it, and goes back to itself", async (t) => {
  if (skipUnlessUp(t)) return;
  const bare = people.sessions.adminNoStepUp;
  const page = await call(bare, "GET", "/admin/school-export", { json: false });
  assert.equal(page.status, 302);
  assert.equal(page.location, "/admin/shards/confirm?next=%2Fadmin%2Fschool-export");
  const post = await call(bare, "POST", "/admin/school-export", { body: { organizationId: 63, format: "csv", reason: "adminsec probe", contactConfirmed: "1" } });
  assert.equal(post.status, 401);
  assert.match(post.text, /confirm/i);
  const form = await call(bare, "POST", "/admin/createAdmin", { body: { firstName: "A", lastName: "B", adminEmail: `${TAG}-q@example.invalid`, adminRole: "Admin" }, json: false });
  assert.equal(form.status, 302);
  assert.match(form.location, /^\/admin\/shards\/confirm/);
  // Nothing was made.
  assert.equal((await pool.query("SELECT 1 FROM users WHERE email = $1", [`${TAG}-q@example.invalid`])).rowCount, 0);
  // The password page itself only sends people back to a Super Admin page, never anywhere else.
  for (const next of ["https://evil.example", "//evil.example", "/admin/../account/login", "javascript:alert(1)", "/account/logout"]) {
    const res = await call(bare, "GET", `/admin/shards/confirm?next=${encodeURIComponent(next)}`, { json: false });
    assert.ok(!/evil\.example|javascript:/.test(res.text.replace(/<script[\s\S]*?<\/script>/g, "")), `next=${next}`);
  }
  // With the password confirmed the same page opens.
  assert.equal((await call(people.sessions.admin, "GET", "/admin/school-export", { json: false })).status, 200);
  const old = await call(people.sessions.admin, "GET", "/admin/data-export", { json: false });
  assert.equal(old.status, 301);
  assert.equal(old.location, "/admin/school-export");
});

test("the school-switch password step never sends anyone outside /admin, and a school's staff can't use it", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  for (const target of ["https://evil.example", "//evil.example/admin/org/1", "/admin/org/1/../../../account/logout", "/account/login", "/admin/org/1\r\nSet-Cookie: x=1"]) {
    const res = await call(admin, "POST", "/admin/confirm-password", { body: { password: "wrong-password-1", redirectUrl: target }, json: false });
    assert.equal(res.status, 302);
    assert.ok(!/evil\.example/.test(res.location), `${target} -> ${res.location}`);
    assert.ok(/^\/admin\/confirm-password\?redirect=/.test(res.location), res.location);
    const page = await call(admin, "GET", `/admin/confirm-password?redirect=${encodeURIComponent(target)}`, { json: false });
    assert.ok(page.status === 302 && page.location === "/admin", `${target} -> ${page.status}`);
  }
  for (const who of ["manager", "teacher", "school", "parent", "student", "hub"]) {
    assert.ok(refused(await call(people.sessions[who], "POST", "/admin/confirm-password", { body: { password: PASSWORD, redirectUrl: "/admin/org/63" } })), who);
    assert.ok(refused(await call(people.sessions[who], "GET", "/admin/org/63")), who);
    assert.ok(refused(await call(people.sessions[who], "GET", "/admin/hub/2")), who);
  }
  // The right password for the right school, once; the grant is only for that one school.
  const ok = await call(people.sessions.mini, "POST", "/admin/confirm-password", { body: { password: PASSWORD, redirectUrl: "/admin/org/63" }, json: false });
  assert.equal(ok.location, "/admin/org/63");
  const sess = (await pool.query("SELECT sess FROM user_sessions WHERE sid = $1", [people.sessions.mini.sid])).rows[0].sess;
  assert.deepEqual(sess.orgSwitchVerifiedOrgIds, [63]);
});

test("an Internal Worker opens only the school they were granted, and a stranger's grant row means nothing", async (t) => {
  if (skipUnlessUp(t)) return;
  const worker = people.sessions.worker;
  const before = (await call(worker, "GET", "/admin/org/63", { json: false }));
  assert.equal(before.status, 302);
  assert.equal(before.location, "/admin", "no grant: sent back, nothing opened");
  let sess = (await pool.query("SELECT sess FROM user_sessions WHERE sid = $1", [worker.sid])).rows[0].sess;
  assert.ok(!sess.superAdminOrgSwitch);
  // A grant row for a school's own teacher is not a way in.
  await pool.query("INSERT INTO user_extra_organizations (user_id, organization_id, granted_by) VALUES ($1, 63, $2) ON CONFLICT DO NOTHING", [people.teacher.user_id, people.admin]);
  try {
    const t1 = await call(people.sessions.teacher, "GET", "/admin/org/63", { json: false });
    assert.ok(t1.status === 403 || (t1.status === 302 && !/orgDashboard/.test(t1.location)), `${t1.status} ${t1.location}`);
    sess = (await pool.query("SELECT sess FROM user_sessions WHERE sid = $1", [people.sessions.teacher.sid])).rows[0].sess;
    assert.ok(!sess.superAdminOrgSwitch, "the teacher is still a teacher");
  } finally {
    await pool.query("DELETE FROM user_extra_organizations WHERE user_id = $1", [people.teacher.user_id]);
  }
});

test("Managira accounts can't be changed through the admin-user pages by or into a lockout, and a school's staff are out of reach", async (t) => {
  if (skipUnlessUp(t)) return;
  const a2 = people.sessions.admin2;
  const manager = people.manager.user_id;
  const before = (await pool.query("SELECT first_name, email, account_type::text AS t, on_hold, reset_password_token FROM users WHERE user_id = $1", [manager])).rows[0];
  // A school's own manager is not an "admin user": none of these touch them.
  for (const [method, path, body] of [
    ["POST", `/admin/editAdminUser/${manager}`, { firstName: "Taken", lastName: "Over", email: `${TAG}-takeover@example.invalid`, accountType: "Admin" }],
    ["POST", "/admin/toggleAdminHoldStatus", { userId: manager }],
    ["POST", `/admin/deleteAdminUser/${manager}`, {}],
    ["POST", `/admin/resendAdminInvite/${manager}`, {}],
  ]) {
    const res = await call(a2, method, path, { body, json: false });
    assert.equal(res.status, 302);
  }
  assert.equal((await call(a2, "GET", `/admin/editAdminUser/${manager}`, { json: false })).status, 302, "the edit page doesn't open for a school's staff");
  const after = (await pool.query("SELECT first_name, email, account_type::text AS t, on_hold, reset_password_token FROM users WHERE user_id = $1", [manager])).rows[0];
  assert.deepEqual(after, before, "the school's manager is exactly as it was");

  // Nobody holds, deletes or changes the role of themselves.
  const me = people.admin2;
  await call(a2, "POST", "/admin/toggleAdminHoldStatus", { body: { userId: me }, json: false });
  await call(a2, "POST", `/admin/deleteAdminUser/${me}`, { json: false });
  await call(a2, "POST", `/admin/editAdminUser/${me}`, { body: { firstName: "Admin", lastName: "Sec", email: `${TAG}-admin2@example.invalid`, accountType: "Internal Worker" }, json: false });
  await call(a2, "POST", `/admin/superDashboard/users/${me}/delete`, {});
  await call(a2, "POST", `/admin/superDashboard/users/${me}/status`, { body: { status: "hold" } });
  const self = (await pool.query("SELECT account_type::text AS t, COALESCE(on_hold, FALSE) AS h FROM users WHERE user_id = $1", [me])).rows[0];
  assert.deepEqual(self, { t: "Admin", h: false }, "still a full Admin, still active");

  // A second Admin can change the first's name, but the email must be a real, unused address.
  const dup = await call(a2, "POST", `/admin/editAdminUser/${people.mini}`, { body: { firstName: "Mini", lastName: "Sec", email: `${TAG.toUpperCase()}-ADMIN2@example.invalid`, accountType: "Mini Admin" }, json: false });
  assert.equal(dup.status, 302);
  assert.equal((await pool.query("SELECT email FROM users WHERE user_id = $1", [people.mini])).rows[0].email, `${TAG}-mini@example.invalid`, "a capital-letter copy of someone's address is still their address");
  await call(a2, "POST", `/admin/editAdminUser/${people.mini}`, { body: { firstName: "Mini", lastName: "Sec", email: "not an email", accountType: "Mini Admin" }, json: false });
  assert.equal((await pool.query("SELECT email FROM users WHERE user_id = $1", [people.mini])).rows[0].email, `${TAG}-mini@example.invalid`);
  // Making an Admin takes a real name and address.
  for (const adminEmail of ["x", "a@b", "a b@example.invalid", `${TAG}-ADMIN2@example.invalid`]) {
    await call(a2, "POST", "/admin/createAdmin", { body: { firstName: "N", lastName: "M", adminEmail, adminRole: "Admin", adminUsername: "n" }, json: false });
  }
  assert.equal((await pool.query("SELECT 1 FROM users WHERE LOWER(email) LIKE $1 AND user_id <> $2", [`${TAG}-admin2@%`, people.admin2])).rowCount, 0);
});

test("the last full Admin who can sign in is never the one removed", async (t) => {
  if (skipUnlessUp(t)) return;
  const accounts = require("../utils/adminAccounts");
  const rows = await pool.query("SELECT user_id, account_type::text AS account_type, organization_id, COALESCE(on_hold, FALSE) AS on_hold FROM users WHERE user_id = ANY($1)", [[people.admin, people.admin2]]);
  const [a1, a2] = [people.admin, people.admin2].map((id) => rows.rows.find((r) => r.user_id === id));
  assert.equal(await accounts.isLastAdmin(pool, a1), false, "two Admins: neither is the last");
  await pool.query("UPDATE users SET on_hold = TRUE WHERE user_id = $1", [people.admin2]);
  try {
    assert.equal(await accounts.isLastAdmin(pool, a1), true, "the other is on hold: this one is the last");
    // The deletion routine says so, not just the helper.
    const { superDashboardDeleteUserAjax } = require("../controllers/adminController");
    const reply = {};
    await superDashboardDeleteUserAjax({ params: { userId: String(people.admin) }, session: { userId: people.mini } }, { status(code) { reply.status = code; return this; }, json(body) { reply.body = body; } });
    assert.equal(reply.status, 409);
    assert.match(reply.body.message, /last full Admin/);
    assert.ok((await pool.query("SELECT 1 FROM users WHERE user_id = $1", [people.admin])).rowCount === 1, "still there");
  } finally {
    await pool.query("UPDATE users SET on_hold = FALSE WHERE user_id = $1", [people.admin2]);
  }
  assert.equal(await accounts.isLastAdmin(pool, a2), false);
});

test("a platform sign-in ends after a quiet spell", async (t) => {
  if (skipUnlessUp(t)) return;
  const quiet = await makeSession({ userId: people.admin, accountType: "Admin", userRole: "Admin", adminLastSeen: Date.now() - 3 * 3600e3, lastActivity: Date.now() - 3 * 3600e3 });
  const page = await call(quiet, "GET", "/admin", { json: false });
  assert.equal(page.status, 302);
  assert.match(page.location, /\/account\/login\?reason=idle/);
  const gone = await pool.query("SELECT 1 FROM user_sessions WHERE sid = $1", [quiet.sid]);
  assert.equal(gone.rowCount, 0, "the session is gone");
  assert.ok(refused(await call(quiet, "GET", "/admin/billing-rules")), "and nothing opens with it");
  const busy = await makeSession({ userId: people.admin, accountType: "Admin", userRole: "Admin", adminLastSeen: Date.now() - 60 * 60e3 });
  assert.equal((await call(busy, "GET", "/admin", { json: false })).status, 200, "an hour is not too long");
});

test("typed text is stored as text and drawn as text; web links are only web links", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  const payload = `${TAG} <img src=x onerror=alert(1)> <script>alert(2)</script>`;
  await call(admin, "POST", "/admin/contacts", { body: { contact_name: payload, organization_name: "<b>Org</b>", notes: "</textarea><script>alert(3)</script>" }, json: false });
  const stored = (await pool.query("SELECT contact_name FROM internal_contacts WHERE contact_name LIKE $1", [`${TAG} <img%`])).rows;
  assert.equal(stored.length, 1);
  const dash = await call(admin, "GET", "/admin", { json: false });
  assert.equal(dash.status, 200);
  assert.ok(/&lt;img/.test(dash.text), "the typed name is on the page, as text");
  assert.ok(!/<img src=x onerror=alert\(1\)>/.test(dash.text), "no raw tag from a typed name");
  assert.ok(!/<script>alert\(2\)<\/script>/.test(dash.text) && !/<script>alert\(3\)<\/script>/.test(dash.text));
  // A very long note is cut, not stored whole.
  await call(admin, "POST", "/admin/contacts", { body: { contact_name: `${TAG} long`, notes: "n".repeat(200000) }, json: false });
  const long = (await pool.query("SELECT length(notes) AS n FROM internal_contacts WHERE contact_name = $1", [`${TAG} long`])).rows[0];
  assert.ok(long.n <= 5000);
  // Job links: javascript:, data: and friends are refused.
  for (const link of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "//evil.example"]) {
    await call(admin, "POST", "/admin/employment", { body: { title: `${TAG} job ${link.slice(0, 4)}`, description: "d", application_mode: "external", external_link: link }, json: false });
  }
  assert.equal((await pool.query("SELECT 1 FROM employment WHERE title LIKE $1", [`${TAG} job%`])).rowCount, 0, "no job with a script link was saved");
  await call(admin, "POST", "/admin/employment", { body: { title: `${TAG} job ok`, description: "d", application_mode: "external", external_link: "https://example.org/apply" }, json: false });
  assert.equal((await pool.query("SELECT 1 FROM employment WHERE title = $1", [`${TAG} job ok`])).rowCount, 1);
});

test("search boxes and filters are parameters, never SQL", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  const total = (await call(admin, "GET", "/admin/superDashboard/users/ajax?tab=all")).text;
  const all = JSON.parse(total).users.length;
  for (const q of ["' OR '1'='1", "%' OR 1=1 --", "'; DROP TABLE users; --", "\\", "%"]) {
    const res = await call(admin, "GET", `/admin/superDashboard/users/ajax?q=${encodeURIComponent(q)}&role=${encodeURIComponent(q)}&organizationId=${encodeURIComponent(q)}`);
    assert.ok(res.status === 200 || res.status === 500, `${q}: ${res.status}`);
    if (res.status === 200) assert.ok(JSON.parse(res.text).users.length <= all, `${q} shows no more than everyone`);
    assert.ok(!/syntax error|pg_|SELECT |relation "/i.test(res.text), `${q}: no database text`);
  }
  assert.ok((await pool.query("SELECT 1 FROM users LIMIT 1")).rowCount === 1, "users is still there");
});

test("admin pages carry no keys, secrets or database text, and errors show no stack", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  const pages = ["/admin", "/admin/billing-rules", "/admin/billing-rules?tab=payments", "/admin/hubs", "/admin/superDashboard", "/admin/superSettings", "/admin/school-export",
    "/admin/employment", "/admin/donations", "/admin/announcements", "/admin/api-requests", "/admin/app-demo", "/admin/org-chart", "/admin/profile", "/admin/shards",
    "/admin/shards/features", "/admin/shards/releases", "/admin/shards/new", "/admin/scheduled-holds", "/admin/email-suppressions", "/admin/feedback", "/admin/helpMessages",
    "/admin/helpHistory", "/admin/audit-log.json", "/admin/superDashboard/users/ajax", "/admin/backups", "/admin/migrations", "/admin/no-such-page", "/admin/hubs/abc/billing",
    `/admin/hubs/${NOBODY_ID}/billing`, `/admin/organizations/${NOBODY_ID}`, `/admin/editAdminUser/${NOBODY_ID}`, `/admin/feedback-requests/${NOBODY_ID}`];
  const secret = /sk_(live|test)_[A-Za-z0-9]{8,}|rk_(live|test)_|whsec_[A-Za-z0-9]{8,}|postgres(ql)?:\/\/[^\s"'<]+@|-----BEGIN [A-Z ]*PRIVATE|AKIA[0-9A-Z]{12,}|SESSION_SECRET|SETTINGS_ENCRYPTION_KEY=|\$2[aby]\$\d\d\$[./A-Za-z0-9]{40,}/;
  const stack = /\n\s+at .*\((?:\/|file:|node:).*:\d+:\d+\)|node_modules\/|ECONNREFUSED|syntax error at or near|relation "[a-z_]+" does not exist|column "[a-z_]+" does not exist/;
  for (const path of pages) {
    const res = await call(admin, "GET", path, { json: false });
    assert.ok(!secret.test(res.text), `${path} shows a secret`);
    assert.ok(!stack.test(res.text), `${path} shows a stack or database text`);
  }
  // The shards and users pages never carry a stored database address or a password hash.
  const shards = (await call(admin, "GET", "/admin/shards", { json: false })).text;
  assert.ok(!/db_url_encrypted|enc:v\d|DB_CONNECTION_STRING/.test(shards));
});

test("every change and every refused attempt is written to the audit trail, without what was typed", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  await call(admin, "POST", "/admin/hold", { body: { orgId: NOBODY_ID } });
  await call(people.sessions.manager, "POST", "/admin/delete", { body: { orgId: NOBODY_ID } });
  await call(admin, "POST", "/admin/contacts", { body: { contact_name: `${TAG} audited`, notes: "SECRET-NOTE-TEXT" }, json: false });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const { rows } = await pool.query("SELECT actor, action, target, detail::text AS detail FROM shard_audit WHERE created_at >= $1 AND action LIKE 'admin.%' ORDER BY created_at", [startedAt]);
  const hold = rows.find((r) => r.action === "admin.school.hold");
  assert.ok(hold, "the hold is in the trail");
  assert.match(hold.actor, /@example\.invalid \(Admin\)$/);
  assert.equal(hold.target, `org:${NOBODY_ID}`);
  assert.match(hold.detail, /"outcome":\s*"not done"/, "it found no such school, and says so");
  assert.ok(rows.find((r) => r.action === "admin.refused" && /POST \/delete/.test(r.detail)), "the refused attempt by a school's manager is in the trail");
  assert.ok(rows.find((r) => /contacts/.test(r.action) || /contacts/.test(r.detail)), "a plain change is audited under its route");
  assert.ok(!rows.some((r) => /SECRET-NOTE-TEXT/.test(r.detail + r.target)), "what was typed is never kept");
  const log = JSON.parse((await call(admin, "GET", "/admin/audit-log.json")).text);
  assert.ok(log.success && log.entries.length >= 3 && log.entries.every((e) => /^admin\./.test(e.action)));
  assert.ok(refused(await call(people.sessions.mini, "GET", "/admin/audit-log.json")), "only a full Admin reads the trail");
});

test("permanent deletes only remove what was already deleted", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  // A live school, a live hub and a ticket that is not in review are each one request away from gone, unless refused here.
  const live = (await pool.query("SELECT organization_id FROM organizations WHERE deleted = false ORDER BY organization_id LIMIT 1")).rows[0].organization_id;
  const orgs = (await pool.query("SELECT COUNT(*)::int AS n FROM organizations")).rows[0].n;
  await call(admin, "POST", "/admin/permanentlyDelete", { body: { orgId: live }, json: false });
  await call(admin, "POST", "/admin/permanentlyDelete/bulk", { body: { orgIds: [live] }, json: false });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM organizations")).rows[0].n, orgs, "the live school is still there");
  const hub = (await pool.query("SELECT hub_id FROM managira_hubs WHERE deleted = false ORDER BY hub_id LIMIT 1")).rows[0];
  if (hub) {
    await call(admin, "POST", "/admin/hubs/permanently-delete", { body: { hubId: hub.hub_id }, json: false });
    await call(admin, "POST", "/admin/hubs/permanently-delete/bulk", { body: { hubIds: [hub.hub_id] }, json: false });
    assert.equal((await pool.query("SELECT 1 FROM managira_hubs WHERE hub_id = $1", [hub.hub_id])).rowCount, 1, "the live hub is still there");
  }
  const ticket = (await pool.query("INSERT INTO help_threads (name, email, is_resolved, is_deleted) VALUES ($1, 'x@example.invalid', false, false) RETURNING id", [`${TAG} ticket`])).rows[0].id;
  try {
    await call(admin, "POST", "/admin/permanentDeleteMessage", { body: { threadId: ticket }, json: false });
    await call(admin, "POST", "/admin/deleteThread", { body: { threadId: ticket }, json: false });
    await call(people.sessions.mini, "POST", "/admin/deleteThread", { body: { threadId: ticket }, json: false });
    assert.equal((await pool.query("SELECT 1 FROM help_threads WHERE id = $1", [ticket])).rowCount, 1, "an open ticket isn't deleted for good");
    await pool.query("UPDATE help_threads SET is_deleted = true WHERE id = $1", [ticket]);
    await call(admin, "POST", "/admin/permanentDeleteMessage", { body: { threadId: ticket }, json: false });
    assert.equal((await pool.query("SELECT 1 FROM help_threads WHERE id = $1", [ticket])).rowCount, 0, "one in review can be");
  } finally {
    await pool.query("DELETE FROM help_threads WHERE name = $1", [`${TAG} ticket`]);
  }
});

test("a donation's picture to remove comes from the donation, never from the address", async (t) => {
  if (skipUnlessUp(t)) return;
  const admin = people.sessions.admin;
  const id = (await pool.query("INSERT INTO donations (title, description, external_link, image_url, s3_key) VALUES ($1, 'd', 'https://example.org', 'https://example.org/x.png', $2) RETURNING id", [`${TAG} donation`, `${TAG}/own-picture.png`])).rows[0].id;
  try {
    const res = await call(admin, "POST", `/admin/donations/delete/${id}?imageKey=${encodeURIComponent("student-documents/63/1/other-file.pdf")}`, { json: false });
    assert.equal(res.status, 302);
    assert.equal((await pool.query("SELECT 1 FROM donations WHERE id = $1", [id])).rowCount, 0);
  } finally {
    await pool.query("DELETE FROM donations WHERE title = $1", [`${TAG} donation`]);
  }
});

test("Mini Admin and Internal Worker keep to what they were given", async (t) => {
  if (skipUnlessUp(t)) return;
  const s = people.sessions;
  assert.ok(!refused(await call(s.mini, "GET", "/admin/helpMessages", { json: false })));
  assert.ok(!refused(await call(s.mini, "GET", "/admin/hubs", { json: false })));
  assert.ok(!refused(await call(s.worker, "GET", "/admin/profile", { json: false })));
  assert.ok(!refused(await call(s.worker, "GET", "/admin", { json: false })));
  for (const path of ["/admin/helpMessages", "/admin/hubs", "/admin/feedback", `/admin/organizations/${NOBODY_ID}`]) assert.ok(refused(await call(s.worker, "GET", path)), `worker ${path}`);
  for (const path of ["/admin/billing-rules", "/admin/superSettings", "/admin/school-export", "/admin/api-requests", "/admin/shards", "/admin/backups", "/admin/migrations"]) {
    assert.ok(refused(await call(s.mini, "GET", path)) || (await call(s.mini, "GET", path, { json: false })).status === 302, `mini ${path}`);
  }
});

test("Shards, Backups and the Migration queue refuse everyone but a full Admin, check the origin and need the password", async (t) => {
  if (skipUnlessUp(t)) return;
  const s = people.sessions;
  for (const path of ["/admin/shards", "/admin/shards/features", "/admin/backups", "/admin/migrations"]) {
    for (const who of ["mini", "worker", "manager", "teacher", "school", "hub", "parent", "student"]) assert.ok(refused(await call(s[who], "GET", path)), `${who} ${path}`);
    assert.ok(refused(await call(null, "GET", path)), `anonymous ${path}`);
  }
  for (const [path, body] of [["/admin/shards/moves", { organizationId: 1 }], ["/admin/backups/run", {}], [`/admin/migrations/${NOBODY_ID}/rollback`, {}]]) {
    for (const who of ["mini", "worker", "manager", "teacher"]) assert.ok(refused(await call(s[who], "POST", path, { body })), `${who} ${path}`);
    assert.equal((await call(s.admin, "POST", path, { body, headers: { Origin: "https://evil.managira.com" } })).status, 403, `${path} from a school's subdomain`);
    const bare = await call(s.adminNoStepUp, "POST", path, { body });
    assert.ok(bare.status === 401 || bare.status === 403, `${path} without the password step: ${bare.status}`);
  }
  const page = await call(s.adminNoStepUp, "GET", "/admin/shards", { json: false });
  assert.equal(page.status, 302);
  assert.match(page.location, /^\/admin\/shards\/confirm/);
});

test("a platform-wide announcement is for a full Admin from the Admin page, its buttons only link to the web or this site, and it is audited", async (t) => {
  if (skipUnlessUp(t)) return;
  const s = people.sessions;
  const body = { title: `${TAG} announce`, body: "x", display_type: "banner", cta_links: [
    { label: "bad", url: "javascript:alert(1)" }, { label: "data", url: "data:text/html,x" }, { label: "ok", url: "https://example.org/a" }, { label: "site", url: "/common/orgDashboard" },
  ], targets: [{ target_type: "role", target_value: "manager" }], is_active: false };
  for (const who of ["mini", "worker", "manager", "teacher", "school", "hub", "parent", "student"]) {
    assert.ok(refused(await call(s[who], "POST", "/announcements/global", { body, form: false })), who);
  }
  assert.ok(refused(await call(null, "POST", "/announcements/global", { body, form: false })));
  assert.equal((await call(s.admin, "POST", "/announcements/global", { body, form: false, headers: { Origin: "https://evil.managira.com" } })).status, 403);
  try {
    const res = await call(s.admin, "POST", "/announcements/global", { body, form: false });
    assert.equal(res.status, 201, res.text.slice(0, 200));
    const links = JSON.parse(res.text).announcement.cta_links;
    assert.deepEqual(links.map((l) => l.url), ["https://example.org/a", "/common/orgDashboard"]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const audited = await pool.query("SELECT 1 FROM shard_audit WHERE action = 'admin.announcement.global' AND created_at >= $1", [startedAt]);
    assert.ok(audited.rowCount >= 1);
  } finally {
    await pool.query("DELETE FROM broadcast_announcement_targets WHERE announcement_id IN (SELECT id FROM broadcast_announcements WHERE title = $1)", [`${TAG} announce`]).catch(() => {});
    await pool.query("DELETE FROM broadcast_announcements WHERE title = $1", [`${TAG} announce`]).catch(() => {});
  }
});
