// The student page's Messages log (utils/studentMessageLog.js, GET /common/student-messages).
// Uses the local copy's database and the throwaway school 63; every row made is removed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Pool } = require("pg");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("the log is wired where messages are sent, and drawn as text only", () => {
  const view = read("views", "common", "studentDetails.ejs");
  const script = view.slice(view.indexOf("// Messages: the parents' conversations and a log"));
  assert.match(script, /\/common\/student-messages/);
  assert.equal((script.match(/\.innerHTML/g) || []).length, 1, "only the fixed channel icon uses innerHTML");
  assert.match(script, /w\.innerHTML = '<svg/);
  assert.match(read("controllers", "commonController.js"), /studentMessageLog"\)\.read\(db/);
  // The sends that write to the log.
  for (const [file, needle] of [
    ["utils/alertRules.js", "studentMessageLog"], ["utils/transportArrivalNotifier.js", "studentMessageLog"],
    ["controllers/financeController.js", "studentMessageLog"], ["utils/customForms.js", "studentMessageLog"],
    ["controllers/commonController.js", "emailOutcome"], ["controllers/internalApiController.js", "logMissed"],
  ]) assert.ok(read(...file.split("/")).includes(needle), `${file} writes to the Messages log`);
  // Email outcomes are observed, never changing a send.
  assert.match(read("utils", "emailHelper.js"), /onOutcome: _onOutcome/);
});

if (!/127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "")) {
  test("needs the local test database (:55432)", { skip: "needs the local test database (:55432)" }, () => {});
  return;
}

process.env.DB_SSL = process.env.DB_SSL || "false";
const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING, max: 3 });
const log = require("../utils/studentMessageLog");

const ORG = 63;
const STUDENT = 1; // Ann Rivera: parents Pat (+15555550100, pat.local@gmail.com) and Sam
const TAG = "smltest";
const fmt = { full: (v) => `full ${new Date(v).toISOString()}`, day: () => "Dec 4", time: () => "3:12 PM" };
const base = { organizationId: ORG, studentId: STUDENT, limit: 30, show: "all", channel: "", fmt, fullContacts: false, canReports: false, canPayments: false, mailroom: null };
const mine = (r) => r.items.filter((i) => i.src === "msg" || i.src === "mail" || i.src === "alert" || i.src === "disp" || String(i.src).startsWith("rep:"));

async function wipe() {
  await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = $1 AND (batch_id = $2 OR metadata->>'ref' LIKE $3)", [ORG, TAG, `${TAG}%`]);
  await pool.query("DELETE FROM delivery_audit_history WHERE organization_id = 999 AND batch_id = $1", [TAG]);
  await pool.query("DELETE FROM notification_dispatches WHERE event_key LIKE $1", [`${TAG}%`]);
  await pool.query("DELETE FROM alert_events WHERE organization_id = $1 AND ref_key LIKE $2", [ORG, `${TAG}%`]);
  await pool.query("DELETE FROM email_history WHERE organization_id = $1 AND batch_id = $2", [ORG, TAG]);
}
const add = (o) => log.record(pool, { organizationId: ORG, studentId: STUDENT, batchId: TAG, ...o });
const at = (id, minutesAgo) => pool.query("UPDATE delivery_audit_history SET created_at = NOW() - ($2 || ' minutes')::interval WHERE id = $1", [id, String(minutesAgo)]);

test.before(wipe);
test.after(async () => { await wipe(); await pool.end(); });

test("a sent, a failed and a skipped message read back plainly, in school time, with masked contacts", async () => {
  await wipe();
  await add({ channel: "sms", kind: "bus", title: "Bus arriving soon for Ann Rivera", recipient: "+15555550100", guardianId: 1, recipientName: "Pat", status: "sent" });
  await add({ channel: "sms", kind: "attendance", title: "Ann was absent", recipient: "+15555550100", guardianId: 1, status: "failed", reason: "Africa's Talking couldn't send this text: {\"raw\":1} SETTINGS_ENCRYPTION_KEY is not set" });
  await add({ channel: "email", kind: "alert", title: "Score alert", recipient: "sam.local@gmail.com", guardianId: 2, status: "skipped", reason: "This person turned off these emails." });
  const r = await log.read(pool, base);
  const rows = mine(r).filter((i) => ["Bus notice", "Attendance notice", "Alert"].includes(i.kindLabel));
  assert.equal(rows.length, 3);
  const failed = rows.find((i) => i.status === "failed");
  assert.equal(failed.channelLabel, "Text message");
  assert.doesNotMatch(failed.reason, /SETTINGS_|KEY|raw|Talking|\{/, "never a provider's words or a setting name");
  assert.ok(failed.reason.length > 10);
  assert.equal(failed.to[0].name, "Pat Rivera", "the parent's full name comes from their profile");
  assert.equal(failed.to[0].contact, "••••0100", "masked without the Mail Room");
  assert.equal(rows.find((i) => i.status === "skipped").to[0].contact, "s•••@gmail.com");
  assert.equal(rows[0].whenLabel.startsWith("full "), true);
  assert.equal(rows[0].dayLabel, "Dec 4");
  // The Mail Room sees the whole contact.
  const full = await log.read(pool, { ...base, fullContacts: true });
  assert.ok(mine(full).some((i) => i.to.some((t) => t.contact === "+15555550100")));
});

test("Failed and channel filters apply on the server", async () => {
  const failedOnly = await log.read(pool, { ...base, show: "failed" });
  assert.ok(failedOnly.items.length >= 1);
  assert.ok(failedOnly.items.every((i) => i.status === "failed"));
  const emails = await log.read(pool, { ...base, channel: "email" });
  assert.ok(emails.items.every((i) => i.channel === "email"));
  assert.ok(emails.items.some((i) => i.kindLabel === "Alert" && i.status === "skipped"));
});

test("paging uses an exact cursor: nothing repeats and nothing is missed", async () => {
  await wipe();
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    const row = await add({ channel: "email", kind: "notice", title: `Page ${i}`, recipient: "pat.local@gmail.com", guardianId: 1, status: "sent" });
    ids.push(row.id);
    await at(row.id, i + 1);
  }
  const first = await log.read(pool, { ...base, limit: 5 });
  const mineFirst = mine(first).filter((i) => /^Page /.test(i.title));
  assert.equal(first.items.length, 5);
  assert.equal(first.hasMore, true);
  const next = await log.read(pool, { ...base, limit: 5, before: first.items[first.items.length - 1].key });
  const together = [...first.items, ...next.items].filter((i) => /^Page /.test(i.title)).map((i) => i.title);
  assert.deepEqual(together, [0, 1, 2, 3, 4, 5, 6].map((i) => `Page ${i}`).filter((t) => together.includes(t)));
  assert.equal(new Set(together).size, together.length, "no repeats");
  assert.equal(together.length, 7, "all seven");
  assert.ok(mineFirst.length <= 5);
  const keys = [...first.items, ...next.items].map((i) => Number(i.key));
  assert.deepEqual(keys, [...keys].sort((a, b) => b - a), "newest first");
});

test("payment requests need PayGira; another school's rows never show", async () => {
  await wipe();
  await add({ channel: "email", kind: "payment", title: "Payment request", recipient: "pat.local@gmail.com", guardianId: 1, status: "sent" });
  await pool.query(`INSERT INTO delivery_audit_history (organization_id, event_domain, event_name, student_id, recipient_emails, status, batch_id, metadata)
                    VALUES (999, 'email', 'family_message', $1, ARRAY['x@y.org'], 'sent', $2, '{"kind":"notice","title":"Other school"}')`, [STUDENT, TAG]);
  const without = await log.read(pool, base);
  assert.ok(!without.items.some((i) => i.kindLabel === "Payment request"));
  assert.ok(!without.items.some((i) => i.title === "Other school"));
  const withPay = await log.read(pool, { ...base, canPayments: true });
  assert.ok(withPay.items.some((i) => i.kindLabel === "Payment request"));
});

test("Mail Room messages need the Mail Room's reach, report cards need Terminal Reports, and a failure keeps its plain reason", async () => {
  await wipe();
  await pool.query(`INSERT INTO delivery_audit_history (organization_id, event_domain, event_name, actor_user_id, actor_name, recipient_emails, status, batch_id, metadata)
                    VALUES ($1, 'sms', 'mailroom_send', 240, 'Test Person', ARRAY['+15555550100'], 'failed', $2, $3::jsonb)`,
    [ORG, TAG, JSON.stringify({ guardianName: "Pat Rivera", message: "Hello Pat", error: "No phone number on file." })]);
  await pool.query(`INSERT INTO delivery_audit_history (organization_id, event_domain, event_name, class_id, term_id, student_id, student_name, actor_user_id, actor_name, recipient_emails, status, batch_id, metadata)
                    VALUES ($1, 'sms', 'report_notify_sent', 146, 100, $2, 'Ann Rivera', 240, 'Test Person', ARRAY['+15555550100'], 'sent', $3, '{"layout":"Standard report card"}')`, [ORG, STUDENT, TAG]);
  await pool.query(`INSERT INTO email_history (organization_id, class_id, term_id, user_id, batch_id, student_id, student_name, recipient_emails, status, error_message)
                    VALUES ($1, 146, 100, 240, $2, $3, 'Ann Rivera', ARRAY['pat.local@gmail.com'], 'failed', 'Mailbox full: 552 5.2.2 <pat@x> at smtp (host)')`, [ORG, TAG, STUDENT]);
  const nothing = await log.read(pool, base);
  assert.ok(!nothing.items.some((i) => i.kindLabel === "Mail Room message" || i.kindLabel === "Report card"));
  const all = await log.read(pool, { ...base, canReports: true, mailroom: { reach: true, onlyUserId: null }, fullContacts: true });
  const mail = all.items.find((i) => i.kindLabel === "Mail Room message");
  assert.ok(mail && mail.status === "failed" && mail.reason === "No phone number on file." && mail.message === "Hello Pat");
  const cards = all.items.filter((i) => i.kindLabel === "Report card" && i.title !== "Posted to the family's portal");
  assert.ok(cards.some((i) => i.channel === "sms" && i.status === "sent"));
  const failedCard = cards.find((i) => i.status === "failed");
  assert.ok(failedCard && failedCard.channel === "email");
  assert.doesNotMatch(failedCard.reason, /smtp|host|<pat/, "a machine's words are not shown");
  // Someone limited to their own sends sees only those.
  const other = await log.read(pool, { ...base, mailroom: { reach: true, onlyUserId: 99999 } });
  assert.ok(!other.items.some((i) => i.kindLabel === "Mail Room message"));
  const blocked = await log.read(pool, { ...base, mailroom: { reach: false, onlyUserId: null } });
  assert.ok(!blocked.items.some((i) => i.kindLabel === "Mail Room message"));
});

test("weekly and attendance emails come from the dispatch table; an old alert shows once, without a channel", async () => {
  await wipe();
  await pool.query(`INSERT INTO notification_dispatches (organization_id, event_type, event_key, recipient_email, recipient_kind, subject, status, error_message, payload)
                    VALUES ($1, 'weekly_parent_digest', $2, 'pat.local@gmail.com', 'guardian', 'Weekly update for Ann', 'failed', 'Not delivered', '{}'),
                           ($1, 'parent_absence_threshold', $2, 'sam.local@gmail.com', 'guardian', 'Ann was absent 2 days this week', 'sent', NULL, $3::jsonb),
                           ($1, 'parent_absence_threshold', $2 || 'x', 'sam.local@gmail.com', 'guardian', 'About another child', 'sent', NULL, '{"studentId": 2}'::jsonb)`,
    [ORG, TAG, JSON.stringify({ studentId: STUDENT })]);
  const a = await pool.query(`INSERT INTO alert_events (organization_id, recipient_type, recipient_id, recipient_email, kind, ref_key, student_id, title)
                    VALUES ($1, 'guardian', 1, 'pat.local@gmail.com', 'absent', $2, $3, 'Ann was absent today') RETURNING id`, [ORG, `${TAG}-old`, STUDENT]);
  const b = await pool.query(`INSERT INTO alert_events (organization_id, recipient_type, recipient_id, recipient_email, kind, ref_key, student_id, title)
                    VALUES ($1, 'guardian', 1, 'pat.local@gmail.com', 'absent', $2, $3, 'Ann was absent (logged)') RETURNING id`, [ORG, `${TAG}-new`, STUDENT]);
  await add({ channel: "portal", kind: "attendance", title: "Ann was absent (logged)", guardianId: 1, status: "sent", ref: `alert:${b.rows[0].id}` });
  const r = await log.read(pool, base);
  const weekly = r.items.find((i) => i.kindLabel === "Weekly summary");
  assert.ok(weekly && weekly.status === "failed" && weekly.reason === "The email couldn't be delivered.");
  assert.ok(r.items.find((i) => i.title === "Ann was absent 2 days this week"));
  assert.ok(!r.items.find((i) => i.title === "About another child"), "an email about another child isn't this student's");
  const old = r.items.filter((i) => i.title === "Ann was absent today");
  assert.equal(old.length, 1);
  assert.equal(old[0].channel, "alert");
  assert.equal(r.items.filter((i) => i.title === "Ann was absent (logged)").length, 1, "an alert that has its own log lines isn't shown twice");
  // A channel filter leaves out what has no channel.
  const sms = await log.read(pool, { ...base, channel: "sms" });
  assert.ok(!sms.items.some((i) => i.channel === "alert"));
  assert.ok(a.rows.length === 1);
});

test("sendEmailSafely reports how each address ended, and the log records it", async () => {
  await wipe();
  const outbox = path.join(os.tmpdir(), `sml-outbox-${process.pid}.jsonl`);
  process.env.EMAIL_TEST_OUTBOX = outbox;
  delete process.env.RENDER;
  const { sendEmailSafely } = require("../utils/emailHelper");
  const seen = [];
  await sendEmailSafely({ to: "pat.local@gmail.com, not-an-address", subject: "Test", html: "<p>x</p>", onOutcome: (a, r) => seen.push([a, r.status, r.code || null]) }, "test");
  assert.deepEqual(seen.sort(), [["not-an-address", "failed", "invalid_format"], ["pat.local@gmail.com", "sent", null]].sort());
  const listener = log.emailOutcome(pool, { organizationId: ORG, studentId: STUDENT, kind: "form", title: "Form", recipientName: "Pat", guardianId: 1 });
  await listener("pat.local@gmail.com", { status: "sent" });
  await listener("bad@", { status: "failed", code: "invalid_format" });
  await pool.query("UPDATE delivery_audit_history SET batch_id = $3 WHERE organization_id = $1 AND student_id = $2 AND event_name = 'family_message' AND metadata->>'title' = 'Form'", [ORG, STUDENT, TAG]);
  const r = await log.read(pool, base);
  const rows = r.items.filter((i) => i.title === "Form");
  assert.equal(rows.length, 2);
  assert.equal(rows.find((i) => i.status === "failed").reason, log.EMAIL_REASON.invalid_format);
  try { fs.unlinkSync(outbox); } catch (_) { /* nothing written */ }
  delete process.env.EMAIL_TEST_OUTBOX;
});

test("recording never throws and a missing student or school records nothing", async () => {
  assert.equal(await log.record(pool, { organizationId: ORG, status: "sent" }), null);
  assert.equal(await log.record(null, { organizationId: ORG, studentId: 1 }), null);
  assert.equal(await log.record({ query: () => { throw new Error("boom"); } }, { organizationId: ORG, studentId: 1 }), null);
});
