// Portal accounts close a set time after a student leaves (feature portal_auto_close, utils/portalAccess.js, utils/portalClose.js).
// The first part reads the code; the rest uses the local test database (:55432) and a throwaway school made for the run, with made-up
// people, all removed afterwards. Emails go to a file (EMAIL_TEST_OUTBOX), never anywhere real.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Pool } = require("pg");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("every door asks utils/portalAccess.js, and the close is one rule", () => {
  assert.match(read("middleware", "studentAuthMiddleware.js"), /portalAccess\.closedFor\(db, \{ kind: "student"/);
  assert.match(read("middleware", "guardianAuthMiddleware.js"), /portalAccess\.closedFor\(db, \{ kind: "guardian"/);
  const accounts = read("controllers", "accountController.js");
  assert.ok((accounts.match(/closedMessage\(db/g) || []).length >= 2, "both portal sign-in pages refuse a closed account in words");
  assert.match(accounts, /if \(row\.closed_at\) \{ closedMatch/);
  assert.match(accounts, /if \(account\.closed_at\) \{ closedMatch/);
  assert.match(read("utils", "sso", "signIn.js"), /portalAccess\.closedFor/);
  assert.match(read("utils", "familyLink.js"), /closed_at'\) IS NULL/);
  // The state is read through to_jsonb (works before the migration) and a failed read never signs anyone out.
  const access = read("utils", "portalAccess.js");
  assert.match(access, /to_jsonb\(a\) ->> 'closed_at'/);
  assert.match(access, /\} catch \(_\) \{\s*return null;/);
  const mw = read("middleware", "guardianAuthMiddleware.js");
  assert.ok(mw.indexOf("closedFor") < mw.indexOf("catch (error)"), "the check sits inside the try that passes busy-database errors on");
});

test("the job, the migration and the feature are in place", () => {
  assert.match(read("jobs", "scheduler.js"), /'portal-close'/);
  assert.match(read("utils", "shards", "features.js"), /portal_auto_close: \{[^\n]*access: "selected"/);
  const sql = read("database", "migrations", "2027-03-08_portal_auto_close.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS closed_at/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS portal_close_notices/);
  assert.match(sql, /UNIQUE \(organization_id, kind, person_type, person_id, close_on\)/);
  const hub = read("utils", "hubBilling.js");
  assert.match(hub, /to_jsonb\(sa\) ->> 'closed_at'\) IS NULL/);
  assert.match(hub, /to_jsonb\(ga\) ->> 'closed_at'\) IS NULL/);
});

if (!/127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "")) {
  test("needs the local test database (:55432)", { skip: "needs the local test database (:55432)" }, () => {});
  return;
}

process.env.DB_SSL = process.env.DB_SSL || "false";
const outbox = path.join(os.tmpdir(), `portal-close-outbox-${process.pid}.jsonl`);
process.env.EMAIL_TEST_OUTBOX = outbox;
const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING, max: 4 });
const access = require("../utils/portalAccess");
const close = require("../utils/portalClose");
const hub = require("../utils/hubBilling");
const { check } = require("../utils/emailSpamCheck");

let ORG = 0; // a throwaway school made for this file (never a school with real-looking people)
const TAG = "pcltest";
let made = { students: [], guardians: [] };
let zone = "UTC";

const mails = () => (fs.existsSync(outbox) ? fs.readFileSync(outbox, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const reset = () => fs.writeFileSync(outbox, "");
const at = (day, hour = 15) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);
const q = (sql, params) => pool.query(sql, params);

async function student(first, { left = null, account = true, current = false } = {}) {
  const id = (await q("INSERT INTO students (organization_id, first_name, last_name, email) VALUES ($1, $2, $3, $4) RETURNING student_id", [ORG, first, TAG, `${TAG}.${first.toLowerCase()}@example.invalid`])).rows[0].student_id;
  made.students.push(id);
  if (left) {
    await q("UPDATE students SET graduated = TRUE WHERE student_id = $1", [id]);
    await q("INSERT INTO archived_student_info (student_id, organization_id, archive_kind, archived_at, archived_at_ts, undo_until, billable_until) VALUES ($1, $2, 'graduated', $3::timestamptz, $3::timestamptz, $3::timestamptz, $3::timestamptz)", [id, ORG, left]);
  }
  if (account) await q("INSERT INTO student_accounts (student_id, organization_id, login_email, password_hash, must_reset_password) VALUES ($1, $2, $3, 'x', FALSE)", [id, ORG, `${TAG}.${first.toLowerCase()}@example.invalid`]);
  return id;
}
async function parent(first, kids, { password = true } = {}) {
  const email = `${TAG}.${first.toLowerCase()}.parent@example.invalid`;
  const id = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, $3, $4) RETURNING guardian_id", [ORG, first, TAG, email])).rows[0].guardian_id;
  made.guardians.push(id);
  await q("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email, password_hash) VALUES ($1, $2, $3, $4)", [ORG, id, email, password ? "x" : null]);
  for (const k of kids) await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [id, k]);
  return id;
}
async function wipe() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('managira.archive_override', 'support', true)");
    await client.query("DELETE FROM portal_close_notices WHERE organization_id = $1 AND person_type = 'student' AND person_id IN (SELECT student_id FROM students WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM portal_close_notices WHERE organization_id = $1 AND person_type = 'guardian' AND person_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM notifications WHERE organization_id = $1 AND type = 'portal_close' AND recipient_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM delivery_audit_history WHERE organization_id = $1 AND student_id IN (SELECT student_id FROM students WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM guardian_accounts WHERE organization_id = $1 AND guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM guardian_profiles WHERE organization_id = $1 AND last_name = $2", [ORG, TAG]);
    await client.query("DELETE FROM student_accounts WHERE organization_id = $1 AND student_id IN (SELECT student_id FROM students WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM archived_student_info WHERE organization_id = $1 AND student_id IN (SELECT student_id FROM students WHERE organization_id = $1 AND last_name = $2)", [ORG, TAG]);
    await client.query("DELETE FROM students WHERE organization_id = $1 AND last_name = $2", [ORG, TAG]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  made = { students: [], guardians: [] };
}
const setRule = (enabled, months) => close.saveSettings(pool, ORG, { enabled, months });
const sync = (day, hour = 15, extra = {}) => close.syncSchool(pool, ORG, { at: at(day, hour), force: true, ...extra });
const row = async (id) => (await q("SELECT state, left_on::text, close_on::text, months_used FROM portal_close_schedule WHERE organization_id = $1 AND student_id = $2", [ORG, id])).rows[0];
const accountClosed = async (table, col, id) => (await q(`SELECT closed_at FROM ${table} WHERE organization_id = $1 AND ${col} = $2`, [ORG, id])).rows[0].closed_at;

test.before(async () => {
  access.featureOn = () => true; // the feature is on for the school under test
  ORG = (await q("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Portal close school', 'x', 'x', $1, 'x') RETURNING organization_id", [`portal-close-${Date.now()}@example.test`])).rows[0].organization_id;
  await q("UPDATE organizations SET student_portal_activated = TRUE, parent_portal_activated = TRUE WHERE organization_id = $1", [ORG]);
  zone = await require("../utils/schoolTime").zoneOf(ORG, pool);
  await wipe();
  reset();
});
test.after(async () => {
  await wipe();
  await q("DELETE FROM organizations WHERE organization_id = $1", [ORG]);
  try { fs.unlinkSync(outbox); } catch (_) { /* gone */ }
  await pool.end();
});

test("a student who left, their parents, the notices, the reminders and the close", async () => {
  await wipe(); reset();
  const maya = await student("Maya", { left: "2027-03-01T15:00:00Z" });
  const noah = await student("Noah", { left: "2027-03-01T15:00:00Z", account: false });
  const sam = await student("Sam"); // still at the school
  const p1 = await parent("Pat", [maya]); // only Maya: closes with her
  const p2 = await parent("Quinn", [maya, sam]); // Sam is still here: stays open
  const p3 = await parent("Robin", [noah]); // Noah never had an account, Robin has
  const p4 = await parent("Sky", [maya], { password: false }); // never set a password: nothing to tell
  const mayaLogin = `${TAG}.maya@example.invalid`;

  await setRule(true, 2);
  const first = await sync("2027-03-10");
  assert.equal(first.ran, true);
  assert.equal((await row(maya)).close_on, "2027-05-01", "left on Mar 1 + 2 months");
  assert.equal((await row(sam)), undefined, "a student still at the school has no date");
  const sent = mails();
  const to = (a) => sent.filter((m) => m.to === a);
  assert.equal(to(mayaLogin).length, 1);
  assert.equal(to(`${TAG}.pat.parent@example.invalid`).length, 1);
  assert.equal(to(`${TAG}.robin.parent@example.invalid`).length, 1);
  assert.equal(to(`${TAG}.quinn.parent@example.invalid`).length, 0, "a parent with a child still at the school is told nothing");
  assert.equal(to(`${TAG}.sky.parent@example.invalid`).length, 0, "no password: no access to lose, no email");
  assert.equal(sent.length, 3);
  const studentMail = to(mayaLogin)[0];
  assert.equal(studentMail.category, null, "an account notice has no category");
  assert.match(studentMail.subject, /^Your student portal access will close on May 1, 2027$/);
  assert.match(studentMail.html, /Hi Maya,/);
  assert.match(studentMail.html, /will close on May 1, 2027/);
  assert.doesNotMatch(studentMail.html, /href="https?:[^"]*(login|sign)/i, "no sign-in link is sent");
  const parentMail = to(`${TAG}.pat.parent@example.invalid`)[0];
  assert.match(parentMail.subject, /^Your parent portal access will close on May 1, 2027$/);
  assert.match(parentMail.html, /Maya left .* on March 1, 2027/);
  sent.forEach((m) => assert.deepEqual(check({ subject: m.subject, html: m.html, text: m.text }), [], m.subject));
  // The student's Messages log and the parent's bell hear about it.
  const log = (await q("SELECT metadata->>'kind' AS kind, status FROM delivery_audit_history WHERE organization_id = $1 AND student_id = $2 AND event_name = 'family_message'", [ORG, maya])).rows;
  assert.ok(log.some((r) => r.kind === "portal" && r.status === "sent"));
  assert.equal((await q("SELECT 1 FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = $2 AND type = 'portal_close'", [ORG, p1])).rowCount, 1);

  // Running it again sends nothing twice.
  reset();
  await sync("2027-03-10");
  await sync("2027-03-10", 20);
  assert.equal(mails().length, 0);

  // Fourteen days before: a reminder once. Three days before: another once.
  await sync("2027-04-17");
  assert.equal(mails().length, 3);
  assert.ok(mails().every((m) => /closes in 14 days$/.test(m.subject)));
  reset();
  await sync("2027-04-17", 18);
  assert.equal(mails().length, 0);
  await sync("2027-04-28");
  assert.equal(mails().length, 3);
  assert.ok(mails().every((m) => /closes in 3 days$/.test(m.subject)));
  reset();
  await sync("2027-04-29");
  assert.equal(mails().length, 0, "nothing again between the reminders and the day");

  // The day: accounts close, the parent with another child stays open, and a confirmation goes out once.
  assert.equal(await accountClosed("student_accounts", "student_id", maya), null);
  await sync("2027-05-01");
  assert.ok(await accountClosed("student_accounts", "student_id", maya));
  assert.ok(await accountClosed("guardian_accounts", "guardian_id", p1));
  assert.ok(await accountClosed("guardian_accounts", "guardian_id", p3));
  assert.equal(await accountClosed("guardian_accounts", "guardian_id", p2), null, "a parent with a child at the school stays open");
  assert.ok(await accountClosed("guardian_accounts", "guardian_id", p4), "an account that never had a password is closed too");
  assert.equal((await row(maya)).state, "closed");
  const closing = mails();
  assert.equal(closing.length, 3);
  assert.ok(closing.every((m) => /account has closed$/.test(m.subject)));
  reset();
  await sync("2027-05-01", 18);
  await sync("2027-05-02");
  assert.equal(mails().length, 0, "a closed account is never emailed again");

  // The one helper says so, with the plain sentence.
  access.forget(ORG);
  const closed = await access.closedFor(pool, { kind: "student", organizationId: ORG, id: maya });
  assert.ok(closed);
  const message = await access.closedMessage(pool, closed, { organizationId: ORG });
  assert.match(message, new RegExp(`^This portal account was closed on .* when Maya ${TAG} left .*\\. Contact the school if you need a copy of anything\\.$`));
  assert.equal(await access.closedFor(pool, { kind: "guardian", organizationId: ORG, id: p2 }), null);
  const parentClosed = await access.closedFor(pool, { kind: "guardian", organizationId: ORG, id: p1 });
  assert.match(parentClosed.reason, new RegExp(`Maya ${TAG} left `));
});

test("sessions end and sign-in is refused for a closed account, and a busy database signs nobody out", async () => {
  const maya = (await q("SELECT student_id FROM students WHERE organization_id = $1 AND first_name = 'Maya' AND last_name = $2", [ORG, TAG])).rows[0].student_id;
  const pat = (await q("SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND first_name = 'Pat' AND last_name = $2", [ORG, TAG])).rows[0].guardian_id;
  const quinn = (await q("SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1 AND first_name = 'Quinn' AND last_name = $2", [ORG, TAG])).rows[0].guardian_id;
  access.forget(ORG);
  const run = async (middleware, session) => {
    const out = { nextCalled: false, redirected: null, flashed: null, regenerated: false };
    const req = {
      session: { ...session, regenerate(cb) { out.regenerated = true; cb(); } },
      flash: (type, text) => { out.flashed = { type, text }; },
      headers: {},
    };
    const res = { redirect: (to) => { out.redirected = to; }, set() {} };
    await middleware(req, res, (e) => { out.nextCalled = true; out.error = e; });
    return out;
  };
  const { isStudentAuthenticated } = require("../middleware/studentAuthMiddleware");
  const { isGuardianAuthenticated } = require("../middleware/guardianAuthMiddleware");
  const student = await run(isStudentAuthenticated, { studentId: maya, userRole: "Student", organizationId: ORG });
  assert.equal(student.nextCalled, false);
  assert.equal(student.redirected, "/account/student-login");
  assert.match(student.flashed.text, /was closed on .* when Maya/);
  assert.equal(student.regenerated, true, "the session is replaced, never flashed after a destroy");
  const closedParent = await run(isGuardianAuthenticated, { guardianId: pat, userRole: "Guardian", organizationId: ORG });
  assert.equal(closedParent.nextCalled, false);
  assert.equal(closedParent.redirected, "/account/guardian-login");
  const openParent = await run(isGuardianAuthenticated, { guardianId: quinn, userRole: "Guardian", organizationId: ORG });
  assert.equal(openParent.nextCalled, true, "the parent with a child still at the school keeps working");

  // A state that can't be read counts as open.
  const broken = { query: async () => { throw Object.assign(new Error("terminating connection"), { code: "57P01" }); } };
  assert.equal(await access.closedFor(broken, { kind: "student", organizationId: 987654, id: 1 }), null);
});

test("seats: an open account is a license from its first password, a closed one stops counting, a bill is unchanged without the rule", async () => {
  await wipe();
  const org = (await q("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ('T Seats school', 'x', 'x', $1, 'x') RETURNING organization_id", [`seats-${Date.now()}@example.test`])).rows[0].organization_id;
  const seats = async () => (await q(`SELECT ${hub.SEATS_SQL("o")} FROM organizations o WHERE o.organization_id = $1`, [org])).rows[0];
  // The count as it was written before this feature: the same statement without closed accounts or the rule.
  const before = async () => (await q(
    `SELECT (SELECT COUNT(*)::int FROM student_accounts sa JOIN students st ON st.student_id = sa.student_id AND st.organization_id = sa.organization_id
              WHERE sa.organization_id = o.organization_id AND sa.password_hash IS NOT NULL AND COALESCE(st.graduated, false) = false) AS students,
            (SELECT COUNT(*)::int FROM guardian_accounts ga WHERE ga.organization_id = o.organization_id AND ga.password_hash IS NOT NULL) AS parents
       FROM organizations o WHERE o.organization_id = $1`, [org])).rows[0];
  try {
    const mk = async (first, graduated, password) => {
      const id = (await q("INSERT INTO students (organization_id, first_name, last_name, graduated) VALUES ($1, $2, 'Seat', $3) RETURNING student_id", [org, first, graduated])).rows[0].student_id;
      await q("INSERT INTO student_accounts (student_id, organization_id, login_email, password_hash) VALUES ($1, $2, $3, $4)", [id, org, `${first}-${org}@example.invalid`, password ? "x" : null]);
      return id;
    };
    const current = await mk("Cur", false, true);
    await mk("Invited", false, false); // invited, no password yet: not a license
    const gone = await mk("Gone", true, true);
    const g = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Par', 'Seat') RETURNING guardian_id", [org])).rows[0].guardian_id;
    await q("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email, password_hash) VALUES ($1, $2, 'par@example.invalid', 'x')", [org, g]);
    // No rule (and no closed account): exactly what it counted before.
    let s = await seats(); let b = await before();
    assert.equal(s.seats_student, b.students); assert.equal(s.seats_parent, b.parents);
    assert.equal(s.seats_student, 1, "a graduated student with an open account still isn't counted where the school has no close rule");
    assert.equal(s.seats_parent, 1);
    // The rule on: a student who left counts while their account is open.
    await q("UPDATE organizations SET portal_close_enabled = TRUE WHERE organization_id = $1", [org]);
    s = await seats();
    assert.equal(s.seats_student, 2);
    // Closed: no longer a license, from the moment it closes.
    await q("UPDATE student_accounts SET closed_at = NOW() WHERE student_id = $1", [gone]);
    await q("UPDATE guardian_accounts SET closed_at = NOW() WHERE guardian_id = $1", [g]);
    s = await seats();
    assert.equal(s.seats_student, 1); assert.equal(s.seats_parent, 0);
    // Access given now is a license from this moment, billed at the next charge (counted when a bill is made).
    await q("UPDATE student_accounts SET password_hash = 'x' WHERE student_id = (SELECT student_id FROM students WHERE organization_id = $1 AND first_name = 'Invited')", [org]);
    assert.equal((await seats()).seats_student, 2);
    assert.ok(current);
  } finally {
    await q("DELETE FROM organizations WHERE organization_id = $1", [org]);
  }
});

test("changing the rule moves the dates, turning it off cancels quietly, a restored student is cancelled, and a late date is never sooner than 14 days", async () => {
  await wipe(); reset();
  const lee = await student("Lee", { left: "2027-03-01T15:00:00Z" });
  await parent("Dana", [lee]);
  await setRule(true, 3);
  await sync("2027-03-10");
  assert.equal((await row(lee)).close_on, "2027-06-01");
  assert.equal(mails().length, 2);
  reset();

  // Shorter: moves earlier, and the family gets one email with the new date.
  await setRule(true, 1);
  await sync("2027-03-12");
  assert.equal((await row(lee)).close_on, "2027-04-01");
  assert.equal(mails().length, 2);
  assert.ok(mails().every((m) => /closing date is now April 1, 2027$/.test(m.subject)));
  reset();
  await sync("2027-03-12", 19);
  assert.equal(mails().length, 0);
  // Longer: moves later, one more email.
  await setRule(true, 5);
  await sync("2027-03-13");
  assert.equal((await row(lee)).close_on, "2027-08-01");
  assert.equal(mails().length, 2);
  reset();

  // Off: nothing is emailed, nothing closes, even on the old date.
  await setRule(false, 5);
  await sync("2027-03-14");
  assert.equal((await row(lee)).state, "off");
  await sync("2027-08-02");
  assert.equal(mails().length, 0);
  assert.equal(await accountClosed("student_accounts", "student_id", lee), null);

  // Back on after the day has long passed: the family is told, and the account closes 14 days later, not at once.
  await setRule(true, 1);
  await sync("2027-09-01");
  assert.equal((await row(lee)).close_on, "2027-09-15");
  assert.equal(mails().length, 2);
  assert.equal(await accountClosed("student_accounts", "student_id", lee), null);
  reset();

  // A restored student is cancelled without a word, and a closed account stays closed (staff invite again).
  await q("UPDATE students SET graduated = FALSE WHERE student_id = $1", [lee]);
  await q("DELETE FROM archived_student_info WHERE student_id = $1", [lee]);
  await sync("2027-09-02");
  assert.equal((await row(lee)).state, "cancelled");
  await sync("2027-09-20");
  assert.equal(mails().length, 0);
  assert.equal(await accountClosed("student_accounts", "student_id", lee), null);
});

test("inside the undo window nothing is scheduled; closed accounts stay closed after a restore; inviting again opens a new one", async () => {
  await wipe(); reset();
  const kit = await student("Kit", { left: "2027-03-01T15:00:00Z" });
  await q("UPDATE archived_student_info SET undo_until = $2::timestamptz WHERE student_id = $1", [kit, "2027-03-12T15:00:00Z"]);
  const par = await parent("Lou", [kit]);
  await setRule(true, 1);
  await sync("2027-03-10");
  assert.equal(await row(kit), undefined, "the school can still undo the graduation: nothing yet");
  assert.equal(mails().length, 0);
  await sync("2027-03-13");
  assert.equal((await row(kit)).close_on, "2027-04-01");
  assert.equal(mails().length, 2);
  await sync("2027-04-02");
  assert.ok(await accountClosed("student_accounts", "student_id", kit));
  assert.ok(await accountClosed("guardian_accounts", "guardian_id", par));

  // Readmitted: the accounts stay closed. Inviting a current student or parent opens it again with a NEW password.
  await q("UPDATE students SET graduated = FALSE WHERE student_id = $1", [kit]);
  await q("DELETE FROM archived_student_info WHERE student_id = $1", [kit]);
  assert.ok(await accountClosed("student_accounts", "student_id", kit));
  const invite = await close.beforeInvite(pool, { kind: "student", organizationId: ORG, id: kit });
  assert.equal(invite.reopened, true);
  const after = (await q("SELECT closed_at, password_hash, must_reset_password FROM student_accounts WHERE student_id = $1", [kit])).rows[0];
  assert.equal(after.closed_at, null); assert.equal(after.password_hash, null); assert.equal(after.must_reset_password, true);
  assert.equal((await close.beforeInvite(pool, { kind: "guardian", organizationId: ORG, id: par })).reopened, true);
  assert.equal((await row(kit)).state, "cancelled");
  // Someone who has left can't be invited by anyone but a manager's reopen.
  await q("UPDATE students SET graduated = TRUE WHERE student_id = $1", [kit]);
  await q("UPDATE student_accounts SET closed_at = NOW(), password_hash = 'x' WHERE student_id = $1", [kit]);
  const refused = await close.beforeInvite(pool, { kind: "student", organizationId: ORG, id: kit });
  assert.match(refused.refused, /A manager can reopen it/);
  // A manager reopens on purpose: the student and their parents' closed accounts, and the rule leaves them open.
  await q("UPDATE guardian_accounts SET closed_at = NOW(), password_hash = 'x' WHERE guardian_id = $1", [par]);
  const reopened = await close.reopenForStudent(pool, { organizationId: ORG, studentId: kit, byName: "A Manager" });
  assert.equal(reopened.student, 1); assert.equal(reopened.parents, 1);
  assert.equal(await accountClosed("student_accounts", "student_id", kit), null);
  await sync("2027-06-01");
  assert.equal(await accountClosed("student_accounts", "student_id", kit), null, "a reopened account isn't closed again by the rule");
});

test("the job only works in the school's daytime, and a school without the rule is left alone", async () => {
  await wipe(); reset();
  const zoneNow = require("../utils/schoolTime");
  const kai = await student("Kai", { left: "2027-03-01T15:00:00Z" });
  await setRule(true, 1);
  // 3 am in the school's own zone: nothing runs.
  const night = new Date(Date.UTC(2027, 2, 10, 3, 0, 0) - zoneNow.offsetMinutes(zone, new Date(Date.UTC(2027, 2, 10, 3, 0, 0))) * 60000);
  const idle = await close.runSweep(pool, { at: night });
  assert.equal((await row(kai)), undefined);
  assert.equal(idle.told, 0);
  // Noon in the school's zone: it does.
  const noon = new Date(Date.UTC(2027, 2, 10, 12, 0, 0) - zoneNow.offsetMinutes(zone, new Date(Date.UTC(2027, 2, 10, 12, 0, 0))) * 60000);
  await close.runSweep(pool, { at: noon });
  assert.ok(await row(kai));
  await setRule(false, 1);
  await close.runSweep(pool, { at: noon });
  assert.equal((await row(kai)).state, "off");
});
