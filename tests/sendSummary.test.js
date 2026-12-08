// What a send tells the sender: only people who can be reached are sent to, the rest are counted in plain
// words, and a repeated send names the contact it already went to (never sending it twice).
const test = require("node:test");
const assert = require("node:assert/strict");
const { describeSend, maskContact } = require("../utils/sendSummary");

process.env.DB_SSL = process.env.DB_SSL || "false";
const LOCAL_DB = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "");
const DB_SKIP = LOCAL_DB ? false : "needs the local test database (:55432)";

test("a select-all send with two reachable parents says who was reached and who was left out", () => {
  const { lines, message } = describeSend({ channels: [{ channel: "sms", results: [{ success: true, phone: "+233201234567" }, { success: true, phone: "+233542098361" }], noContact: 40, unusable: 1, alreadySent: [] }] });
  assert.deepEqual(lines.map((l) => l.text), [
    "Sent to 2 parents by text.",
    "40 parents have no phone number on file and were left out.",
    "1 number can't receive messages, so it was left out.",
  ]);
  assert.ok(!/undefined|\[object/.test(message));
});

test("a repeat names the number and the day it already went to, once per contact, and masks it", () => {
  const at = new Date("2026-12-05T10:00:00Z");
  const { lines } = describeSend({
    timeZone: "Africa/Accra",
    channels: [{ channel: "sms", results: [], noContact: 0, unusable: 0, alreadySent: [
      { studentName: "Kilikume Phanuel", contact: "+233542098361", at },
      { studentName: "Ama Mensah", contact: "+233542098361", at },
    ] }],
  });
  assert.equal(lines[0].text, "Nothing was sent by text.");
  const skip = lines.find((l) => l.tone === "skip");
  assert.match(skip.text, /^Already sent to ••••8361 for Kilikume Phanuel and 1 more on Dec 5\./);
  assert.ok(!/542098361/.test(skip.text), "the number is never printed in full");
  assert.equal(lines.filter((l) => l.tone === "skip").length, 1, "one line per contact");
});

test("many already-sent contacts collapse to one sentence; failures give one plain reason; two channels say which is which", () => {
  const already = Array.from({ length: 5 }, (_, i) => ({ studentName: `S${i}`, contact: `+23320000000${i}`, at: new Date() }));
  const out = describeSend({ channels: [
    { channel: "sms", results: [{ success: false, error: "Texting isn't available right now. Please contact Managira support." }], alreadySent: already },
    { channel: "email", results: [{ success: true, email: "a@b.co" }] },
  ] });
  assert.match(out.lines.find((l) => l.tone === "skip").text, /^5 contacts already received this earlier/);
  assert.match(out.lines.find((l) => l.tone === "fail").text, /1 message couldn't be sent\. Texting isn't available right now/);
  assert.match(out.message, /Email: Sent to 1 family by email\./);
  assert.equal(maskContact("jane@school.org"), "j•••@school.org");
});

test("the real send leaves out parents it can't reach, then says it already went, with the local provider stood in", { skip: DB_SKIP }, async () => {
  process.chdir(require("path").join(__dirname, ".."));
  const sms = require("../utils/smsIntegration");
  const calls = [];
  let behave = async () => ({ ok: true });
  sms.sendSms = async (tenant, message, numbers) => { calls.push(numbers); return behave(numbers); };
  sms.getTenantSmsCredentials = async () => ({ provider: "twilio", countryCode: "GH" });
  const { Pool } = require("pg");
  const db = require("../config/db");
  const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 2 });
  const ctl = require("../controllers/guardianMessagingController");
  const orig = (await pool.query("SELECT guardian_id, phone FROM guardian_profiles")).rows;
  const org = (await pool.query("SELECT organization_country FROM organizations WHERE organization_id = 63")).rows[0];
  const pairs = (await pool.query(`SELECT es.class_id, e.term_id, array_agg(DISTINCT es.student_id) ids FROM enrollments e JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id WHERE e.organization_id = 63 GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 1`)).rows[0];
  const manager = (await pool.query("SELECT user_id, email FROM users WHERE organization_id = 63 AND account_type::text = 'Manager' ORDER BY user_id LIMIT 1")).rows[0];
  try {
    await pool.query("UPDATE organizations SET organization_country = 'GH' WHERE organization_id = 63");
    await pool.query("UPDATE guardian_profiles SET phone = CASE guardian_id WHEN 1 THEN '0542098361' WHEN 2 THEN '+233201234567' ELSE NULL END");
    await pool.query("DELETE FROM guardian_message_log WHERE organization_id = 63 AND context = 'report'");
    const run = async () => {
      const req = { session: { organizationId: 63, userId: manager.user_id, user: { user_id: manager.user_id, email: manager.email, account_type: "Manager" }, userRole: "Manager", accountType: "Manager", userEmail: manager.email, cookie: {} },
        body: { context: "report", classId: pairs.class_id, termId: pairs.term_id, contextId: pairs.class_id, studentIds: pairs.ids, channels: ["sms"], post: false, password: "Passw0rd!local", message: "Hi {{guardianName}}, {{studentName}} report: {{shortLink}}" },
        headers: {}, protocol: "http", get: () => "127.0.0.1:4344", app: { get: () => db } };
      let out;
      await ctl.broadcast(req, { status() { return this; }, json(b) { out = b; } });
      return out;
    };
    const first = await run();
    assert.ok(first.sentCount >= 1, JSON.stringify(first));
    assert.ok(calls.flat().every((n) => /^(\+233201234567|0542098361)$/.test(n)), "only the two real numbers were ever sent to");
    assert.match(first.lines.find((l) => /parent/.test(l.text) && /left out/.test(l.text)).text, /no phone number on file and (was|were) left out/);
    const before = calls.length;
    const again = await run();
    assert.equal(again.sentCount, 0);
    assert.equal(calls.length, before, "the provider was not called a second time");
    assert.ok(again.lines.some((l) => l.tone === "skip" && /^Already sent to ••••(8361|4567)/.test(l.text)), JSON.stringify(again.lines));
    // The skips are in the student's own log, and so is a failure with its plain reason.
    const skipped = (await pool.query("SELECT count(*)::int n FROM delivery_audit_history WHERE organization_id = 63 AND event_name = 'family_message' AND status = 'skipped' AND batch_id IS NOT NULL")).rows[0].n;
    assert.ok(skipped >= 1, "already-sent skips are logged for the students");
    await pool.query("DELETE FROM guardian_message_log WHERE organization_id = 63 AND context = 'report'");
    behave = async (numbers) => { if (numbers.some((n) => /0542098361/.test(n))) throw new Error("Your text provider has no credit left. Add credit with your provider and try again."); return { ok: true }; };
    const failing = await run();
    assert.ok(failing.failedCount >= 1 && failing.lines.some((l) => l.tone === "fail"), JSON.stringify(failing.lines));
    assert.ok(failing.lines.some((l) => l.tone === "fail" && /no credit left/.test(l.text)), "the plain reason is shown once");
    const failedRow = (await pool.query("SELECT metadata FROM delivery_audit_history WHERE organization_id = 63 AND event_name = 'family_message' AND status = 'failed' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.ok(failedRow, "the failed text is in the log");
    assert.match(JSON.stringify(failedRow.metadata), /no credit left/, "the log keeps the same plain reason");
  } finally {
    for (const g of orig) await pool.query("UPDATE guardian_profiles SET phone = $2 WHERE guardian_id = $1", [g.guardian_id, g.phone]);
    await pool.query("UPDATE organizations SET organization_country = $1 WHERE organization_id = 63", [org.organization_country]);
    await pool.query("DELETE FROM guardian_message_log WHERE organization_id = 63 AND context = 'report'");
    await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = 63 AND event_name = 'family_message' AND batch_id LIKE 'sr_%'").catch(() => {});
    await pool.end();
    await db.end?.().catch?.(() => {});
  }
});

// The app's own connection pool and password workers outlive the test; leave as soon as it is done.
test.after(() => { setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
