// Mail Room texting: counts, shared numbers, no-credit stops, send again for a whole send, and the
// page's wiring. The provider is stubbed (nothing leaves the machine); the database is the local copy.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const sms = require("../utils/smsIntegration");
const calls = [];
let behaviour = () => ({});
sms.getSmsIntegrationStatus = async () => ({ activeProvider: "africastalking", providers: { africastalking: { configured: true, activated: true, credentialsReadable: true, senderId: "X" } } });
sms.getTenantSmsCredentials = async () => ({ provider: "africastalking", countryCode: "US" });
sms.sendSms = async (tenant, message, to) => { calls.push({ message, to }); return behaviour(to[0]); };
for (const m of ["../utils/guardianMessaging", "../controllers/guardianMessagingController"]) delete require.cache[require.resolve(m)];
const controller = require("../controllers/guardianMessagingController");
const db = require("../config/db");

const LOCAL_DB = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "");
const DB_SKIP = LOCAL_DB ? false : "needs the local test database (:55432)";

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

function reqFor(body, extra = {}) {
  return {
    body, query: {}, params: {}, get: () => "",
    session: { organizationId: 63, accountType: "Organization", userRole: "Manager", user: { user_id: 63, account_type: "Manager" }, mailroomVerifiedUntil: Date.now() + 600000, ...extra },
  };
}
function resFor() {
  const res = { statusCode: 200, headersSent: false, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("reach counts: usable numbers, shared ones once, no number, no email", async () => {
  const fake = { async query() { return { rows: [{ organization_country: "US" }] }; } };
  const reach = await controller.__reachFor(fake, { session: { organizationId: 63 } }, 63, [
    { email: "a@example.com", phone: "(202) 456-1111" },
    { email: "a@example.com", phone: "2024561111" },
    { email: "", phone: "555-0100" },
    { email: "bad", phone: "" },
  ]);
  assert.equal(reach.phone, 1);
  assert.equal(reach.sharedPhones, 1);
  assert.equal(reach.unusablePhones, 1);
  assert.equal(reach.noPhone, 1);
  assert.equal(reach.email, 1);
  assert.equal(reach.sharedEmails, 1);
  assert.equal(reach.noEmail, 1);
});

test("the Mail Room routes need the Mail Room permission", () => {
  const routes = read("routes/accountRoute.js");
  for (const name of ["mailroomSend", "mailroomResend", "mailroomHistory", "mailroomReach", "mailroomDirectory"]) {
    const at = routes.indexOf(`/messaging/${name}"`);
    assert.ok(at > 0, name);
    assert.match(routes.slice(at, at + 160), /requirePermission\(PERMISSIONS\.MAILROOM\)/, name);
  }
  assert.match(read("routes/commonRoute.js"), /"\/mailroom\/message\/:id", checkFeatureAccess, isAuthenticated, requirePermission\(PERMISSIONS\.MAILROOM\)/);
});

test("the page uses the shared patterns and prints names as text", () => {
  const view = read("views/common/mailroom.ejs");
  const js = read("public/js/mailroomPage.js");
  assert.match(view, /class="dlg-overlay"[^>]*id="mrConfirmBackdrop"|id="mrConfirmBackdrop"[^>]*class="dlg-overlay"/);
  assert.match(view, /listPager\.js/);
  assert.match(js, /ManagiraPager\.create/);
  assert.match(js, /ManagiraDrawer/);
  assert.match(js, /mrSetupLink'\)\.hidden = !state\.canSetUp/);
  assert.ok(!/Manrope/.test(view));
  assert.ok(!/innerHTML = [^;]*\$\{(?!escapeHtml)[^}]*guardianName/.test(js));
  const message = read("views/common/mailroomMessage.ejs");
  assert.ok(!/<%-\s*(row|p|m|_meta)/.test(message), "the message panel never prints data unescaped");
});

async function fixtures() {
  const student = (await db.query("SELECT student_id FROM students WHERE organization_id = 63 LIMIT 1")).rows[0].student_id;
  const made = {};
  const rows = [["A", "(202) 456-2201"], ["B", "202-456-2201"], ["C", "555-0100"], ["D", "(202) 456-2204"], ["E", ""]];
  for (const [name, phone] of rows) {
    const g = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, phone, email) VALUES (63, 'MRTEXT', $1, $2, $3) RETURNING guardian_id", [name, phone || null, `${name.toLowerCase()}@mrtext.invalid`])).rows[0];
    await db.query("INSERT INTO guardian_students (guardian_id, student_id, relationship) VALUES ($1, $2, 'Parent')", [g.guardian_id, student]);
    made[name] = `profile:${g.guardian_id}`;
  }
  return made;
}
async function cleanup() {
  await db.query("DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE first_name = 'MRTEXT' AND organization_id = 63)");
  await db.query("DELETE FROM guardian_profiles WHERE first_name = 'MRTEXT' AND organization_id = 63");
  await db.query("DELETE FROM delivery_audit_history WHERE organization_id = 63 AND event_name = 'mailroom_send' AND metadata::text LIKE '%MRTEXT-%'");
}

test("a text to a class: bad and missing numbers are skipped, a shared number once, a failure can be sent again", { skip: DB_SKIP }, async () => {
  await cleanup();
  const keys = await fixtures();
  try {
    calls.length = 0;
    behaviour = () => ({});
    const recipients = Object.values(keys).map((k) => ({ keys: [k], phone: "000", email: "evil@evil.invalid" }));
    // Another school's parent (a local copy may have none, then an unknown id stands in): never in this school's scope.
    const foreign = (await db.query("SELECT guardian_id FROM guardian_profiles WHERE organization_id <> 63 LIMIT 1")).rows[0];
    recipients.push({ keys: [`profile:${foreign ? foreign.guardian_id : 999999998}`] }, { keys: ["profile:999999999"] });
    const res = resFor();
    await controller.mailroomSend(reqFor({ channel: "sms", message: "MRTEXT-1 hello from {{schoolName}}", recipients }), res);
    assert.equal(res.body.success, true);
    assert.equal(res.body.sharedContacts, 1, "B shares A's number");
    assert.equal(res.body.skippedOutOfScope >= 2, true, "another school's or unknown ids are never used");
    await wait(400);
    assert.deepEqual(calls.map((c) => c.to[0]).sort(), ["(202) 456-2201", "(202) 456-2204"], "the database's numbers, never the request's");

    // History: bad number recorded as failed with the reason, nothing "sent" that wasn't.
    const rows = (await db.query("SELECT status, metadata FROM delivery_audit_history WHERE batch_id = $1 ORDER BY id", [res.body.batchId])).rows;
    assert.equal(rows.length, 3);
    assert.equal(rows.filter((r) => r.status === "failed").length, 1);
    assert.match(rows.find((r) => r.status === "failed").metadata.error, /Invalid phone number/);

    // No credit: the batch stops and the rest read "Not sent. ..."
    behaviour = () => { const e = new Error("The provider is out of credit."); e.fatal = true; e.code = "no_balance"; throw e; };
    const res2 = resFor();
    await controller.mailroomSend(reqFor({ channel: "sms", message: "MRTEXT-2 closed", recipients: [{ keys: [keys.A] }, { keys: [keys.D] }] }), res2);
    await wait(500);
    const stopped = (await db.query("SELECT status, metadata FROM delivery_audit_history WHERE batch_id = $1", [res2.body.batchId])).rows;
    assert.ok(stopped.every((r) => r.status === "failed"));
    assert.ok(stopped.some((r) => /^Not sent\./.test(r.metadata.error)));

    // Send the whole batch again at once; two presses never send twice.
    calls.length = 0;
    behaviour = () => ({});
    const [a, b] = [resFor(), resFor()];
    await Promise.all([controller.mailroomResend(reqFor({ batchId: res2.body.batchId }), a), controller.mailroomResend(reqFor({ batchId: res2.body.batchId }), b)]);
    const winners = [a, b].filter((r) => r.body && r.body.success);
    assert.equal(winners.length, 1);
    assert.equal(winners[0].body.count, 2);
    await wait(500);
    assert.equal(calls.length, 2);
    const after = (await db.query("SELECT status FROM delivery_audit_history WHERE batch_id = $1", [res2.body.batchId])).rows;
    assert.ok(after.every((r) => r.status === "sent"));
    const again = resFor();
    await controller.mailroomResend(reqFor({ batchId: res2.body.batchId }), again);
    assert.equal(again.statusCode, 409);

    // Another school never finds this batch.
    const other = resFor();
    await controller.mailroomResend(reqFor({ batchId: res2.body.batchId }, { organizationId: 999999 }), other);
    assert.equal(other.statusCode, 404);
  } finally {
    await cleanup();
  }
});

test("an over-long text and a missing password are refused before anything is sent", async () => {
  calls.length = 0;
  const long = resFor();
  await controller.mailroomSend(reqFor({ channel: "sms", message: "a".repeat(800), recipients: [{ keys: ["profile:1"] }] }), long);
  assert.equal(long.statusCode, 400);
  assert.match(long.body.message, /too long/);
  const noPassword = resFor();
  await controller.mailroomSend(reqFor({ channel: "sms", message: "hi", recipients: [{ keys: ["profile:1"] }] }, { mailroomVerifiedUntil: 0 }), noPassword);
  assert.equal(noPassword.statusCode, 401);
  assert.equal(calls.length, 0);
});

test.after(async () => { await db.end?.().catch(() => {}); });
