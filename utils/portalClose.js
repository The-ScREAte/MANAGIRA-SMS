"use strict";

// Portal accounts close a set time after a student leaves (feature portal_auto_close; the rule is the school's:
// organizations.portal_close_enabled / portal_close_months, Management Tools > Integrations, under the Student
// portal and Parent portal cards). Account state and the one question "is it closed?" live in utils/portalAccess.js.
//
//  - "Leaves" is a student who graduated or was recorded as transferred or withdrawn (archived_student_info, the
//    day they were archived in the SCHOOL's time zone). A student inside the 24-hour undo window isn't scheduled yet.
//  - Each student who left has one row in portal_close_schedule with the day their portal closes: the day they left
//    plus the school's months, and never sooner than 14 days after the day families are told. Changing the months moves
//    the date (never closer than already promised); turning the rule off cancels everything quietly.
//  - On that day the student's account closes for good. A parent's account closes when EVERY child linked to it at this
//    school (guardian_students) has left and every one of those dates has passed; a parent with a child still at the
//    school stays open. Nothing is deleted: only sign-in is closed. Re-admitting a student leaves a closed account closed;
//    inviting them (or their parent) again opens it with a new password, and a manager can reopen it on purpose.
//  - Families are emailed: once when a date is set (or moves), a reminder 14 days and 3 days before, and a note when it
//    closes. Each email is claimed in portal_close_notices (one per person, kind and date) before it is sent, so a job
//    run twice never repeats it. Emails are the school's own (on its behalf, no category: account notices).
//  - Work only ever happens in a background job (jobs/scheduler.js "portal-close", hourly, school daytime) or right
//    after the school changes the rule or archives students (`syncSoon`); never inside a page's request.
const access = require("./portalAccess");

const NOTICE_DAYS = 14; // families are never given less than this from the day they are told
const REMIND_FAR = 14;
const REMIND_NEAR = 3;
const SEND_FROM_HOUR = 7;
const SEND_UNTIL_HOUR = 20;
const BATCH = 200; // emails a school gets in one run; the rest go the next hour
const CLOSE_BATCH = 500;

const schoolTime = () => require("./schoolTime");
const listNames = (names) => (names.length <= 1 ? names[0] || "" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const dayText = (organizationId, key) => schoolTime().formatDate(organizationId, key, { year: "numeric", month: "long", day: "numeric" });
const addDays = (key, n) => schoolTime().addDays(key, n);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const text = (v) => String(v == null ? "" : v).trim();

// ---------------------------------------------------------------- the schedule

// Writes down who has left, when their portal closes, and cancels what no longer applies. Returns nothing: it only
// puts portal_close_schedule in step with the school's students and its rule.
async function planSchool(db, { organizationId, zone, today, now, settings }) {
  if (!settings.enabled) {
    await db.query("UPDATE portal_close_schedule SET state = 'off', updated_at = NOW() WHERE organization_id = $1 AND state = 'pending'", [organizationId]);
    return;
  }
  // Everyone who has left (past the undo window), with the day they left in the school's own zone.
  await db.query(
    `INSERT INTO portal_close_schedule (organization_id, student_id, left_on, state)
     SELECT s.organization_id, s.student_id, (COALESCE(a.archived_at_ts, a.archived_at::timestamptz) AT TIME ZONE $2)::date, 'pending'
       FROM students s
       JOIN LATERAL (SELECT * FROM archived_student_info x WHERE x.student_id = s.student_id AND x.organization_id = s.organization_id
                      ORDER BY COALESCE(x.archived_at_ts, x.archived_at::timestamptz) DESC LIMIT 1) a ON TRUE
      WHERE s.organization_id = $1 AND COALESCE(s.graduated, FALSE) = TRUE
        AND (a.undo_until IS NULL OR a.undo_until <= $3::timestamptz)
     ON CONFLICT (organization_id, student_id) DO UPDATE SET
       left_on = EXCLUDED.left_on,
       state = CASE WHEN portal_close_schedule.state IN ('off', 'cancelled') OR portal_close_schedule.left_on <> EXCLUDED.left_on THEN 'pending' ELSE portal_close_schedule.state END,
       close_on = CASE WHEN portal_close_schedule.state IN ('off', 'cancelled') OR portal_close_schedule.left_on <> EXCLUDED.left_on THEN NULL ELSE portal_close_schedule.close_on END,
       months_used = CASE WHEN portal_close_schedule.state IN ('off', 'cancelled') OR portal_close_schedule.left_on <> EXCLUDED.left_on THEN NULL ELSE portal_close_schedule.months_used END,
       updated_at = NOW()
     WHERE portal_close_schedule.state IN ('off', 'cancelled') OR portal_close_schedule.left_on <> EXCLUDED.left_on`,
    [organizationId, zone, now]
  );
  // A student who was restored (or is no longer archived) isn't scheduled any more. Nothing is emailed about it.
  await db.query(
    `UPDATE portal_close_schedule c SET state = 'cancelled', close_on = NULL, months_used = NULL, updated_at = NOW()
      WHERE c.organization_id = $1 AND c.state = 'pending'
        AND NOT EXISTS (SELECT 1 FROM students s WHERE s.student_id = c.student_id AND s.organization_id = c.organization_id AND COALESCE(s.graduated, FALSE) = TRUE)`,
    [organizationId]
  );
  // The date: left + months; at least NOTICE_DAYS after today for a date being set; a changed rule moves it, never to a
  // day closer than the one already promised.
  await db.query(
    `UPDATE portal_close_schedule c SET
        close_on = CASE
          WHEN c.close_on IS NULL THEN GREATEST(b.base, $3::date + $4::int)
          WHEN b.base >= c.close_on THEN b.base
          ELSE LEAST(c.close_on, GREATEST(b.base, $3::date + $4::int)) END,
        months_used = $2::int, updated_at = NOW()
       FROM (SELECT student_id, (left_on + make_interval(months => $2::int))::date AS base FROM portal_close_schedule WHERE organization_id = $1) b
      WHERE c.organization_id = $1 AND c.student_id = b.student_id AND c.state = 'pending'
        AND (c.close_on IS NULL OR c.months_used IS DISTINCT FROM $2::int)`,
    [organizationId, settings.months, today, NOTICE_DAYS]
  );
}

// ---------------------------------------------------------------- closing

async function closeStudents(db, { organizationId, today, school, now }) {
  const { rows } = await db.query(
    `SELECT c.student_id, s.first_name, s.last_name FROM portal_close_schedule c
       JOIN students s ON s.student_id = c.student_id AND s.organization_id = c.organization_id
      WHERE c.organization_id = $1 AND c.state = 'pending' AND c.close_on IS NOT NULL AND c.close_on <= $2::date
      ORDER BY c.close_on, c.student_id LIMIT $3`,
    [organizationId, today, CLOSE_BATCH]
  );
  let accounts = 0;
  for (const row of rows) {
    const name = [row.first_name, row.last_name].filter(Boolean).join(" ").trim() || "the student";
    const done = await db.query(
      `UPDATE student_accounts SET closed_at = $4::timestamptz, closed_reason = $3, updated_at = NOW()
        WHERE organization_id = $1 AND student_id = $2 AND to_jsonb(student_accounts) ->> 'closed_at' IS NULL`,
      [organizationId, row.student_id, `${name} left ${school}`, now]
    );
    accounts += done.rowCount || 0;
    await db.query(
      "UPDATE portal_close_schedule SET state = 'closed', closed_at = $3::timestamptz, updated_at = NOW() WHERE organization_id = $1 AND student_id = $2 AND state = 'pending'",
      [organizationId, row.student_id, now]
    );
  }
  return { students: rows.length, accounts };
}

// A parent's account closes only when every child linked to it here has closed.
async function closeParents(db, { organizationId, school, now }) {
  const { rows } = await db.query(
    `SELECT ga.id AS account_id,
            ARRAY_AGG(TRIM(CONCAT_WS(' ', s.first_name, s.last_name)) ORDER BY s.first_name, s.student_id) AS names
       FROM guardian_accounts ga
       JOIN guardian_students gs ON gs.guardian_id = ga.guardian_id
       JOIN students s ON s.student_id = gs.student_id AND s.organization_id = ga.organization_id
       LEFT JOIN portal_close_schedule c ON c.student_id = s.student_id AND c.organization_id = ga.organization_id
      WHERE ga.organization_id = $1 AND to_jsonb(ga) ->> 'closed_at' IS NULL
      GROUP BY ga.id
     HAVING COUNT(*) = COUNT(*) FILTER (WHERE c.state = 'closed')
      LIMIT $2`,
    [organizationId, CLOSE_BATCH]
  );
  for (const row of rows) {
    const names = (row.names || []).map((n) => n || "your child");
    await db.query(
      "UPDATE guardian_accounts SET closed_at = $3::timestamptz, closed_reason = $2, updated_at = NOW() WHERE id = $1 AND to_jsonb(guardian_accounts) ->> 'closed_at' IS NULL",
      [row.account_id, `${listNames(names)} left ${school}`, now]
    );
  }
  return { guardians: rows.length };
}

// ---------------------------------------------------------------- who is told, and what they read

const PARENT_ROWS = (mode) => `
  SELECT ga.id AS account_id, ga.guardian_id,
         COALESCE(NULLIF(BTRIM(ga.login_email), ''), NULLIF(BTRIM(gp.email), '')) AS email,
         gp.first_name,
         MAX(c.close_on)::text AS close_on,
         ARRAY_AGG(s.student_id ORDER BY s.first_name, s.student_id) AS student_ids,
         ARRAY_AGG(s.first_name ORDER BY s.first_name, s.student_id) AS child_names,
         ARRAY_AGG(c.left_on::text ORDER BY s.first_name, s.student_id) AS left_ons
    FROM guardian_accounts ga
    JOIN guardian_profiles gp ON gp.guardian_id = ga.guardian_id AND gp.organization_id = ga.organization_id
    JOIN guardian_students gs ON gs.guardian_id = ga.guardian_id
    JOIN students s ON s.student_id = gs.student_id AND s.organization_id = ga.organization_id
    JOIN portal_close_schedule c ON c.student_id = s.student_id AND c.organization_id = ga.organization_id
   WHERE ga.organization_id = $1 AND ga.password_hash IS NOT NULL
     AND ${mode === "open" ? "ga.closed_at IS NULL" : "ga.closed_at >= $2::timestamptz - INTERVAL '3 days'"}
   GROUP BY ga.id, gp.guardian_id
  HAVING COUNT(*) = (SELECT COUNT(*) FROM guardian_students g2 JOIN students s2 ON s2.student_id = g2.student_id AND s2.organization_id = $1 WHERE g2.guardian_id = ga.guardian_id)
     AND bool_and(c.close_on IS NOT NULL)
     AND ${mode === "open" ? "bool_and(c.state IN ('pending', 'closed')) AND bool_or(c.state = 'pending')" : "bool_and(c.state = 'closed')"}
   ORDER BY ga.id LIMIT 1000`;

const STUDENT_ROWS = (mode) => `
  SELECT sa.student_id, BTRIM(sa.login_email) AS email, s.first_name, c.close_on::text AS close_on, c.left_on::text AS left_on
    FROM portal_close_schedule c
    JOIN student_accounts sa ON sa.student_id = c.student_id AND sa.organization_id = c.organization_id
    JOIN students s ON s.student_id = c.student_id AND s.organization_id = c.organization_id
   WHERE c.organization_id = $1 AND sa.password_hash IS NOT NULL AND BTRIM(COALESCE(sa.login_email, '')) <> '' AND c.close_on IS NOT NULL
     AND ${mode === "open" ? "c.state = 'pending' AND sa.closed_at IS NULL" : "c.state = 'closed' AND sa.closed_at >= $2::timestamptz - INTERVAL '3 days'"}
   ORDER BY sa.student_id LIMIT 1000`;

const KINDS = {
  notice: "notice", r14: "r14", r3: "r3", closed: "closed",
};

// What each email says. `who` is 'student' | 'guardian'; `children` are first names (a parent's email names them).
function compose({ kind, who, first, school, closeOn, organizationId, children = [], leftOn = "", moved = false }) {
  const date = dayText(organizationId, closeOn);
  const portal = who === "student" ? "student portal" : "parent portal";
  const you = who === "student" ? "Your" : "Your";
  const keep = who === "student"
    ? "The school keeps your records. Contact the school if you need a copy of anything, such as your grades or report cards."
    : "The school keeps your child's records. Contact the school if you need a copy of anything, such as report cards or messages.";
  const paragraphs = [];
  let subject;
  if (kind === "notice") {
    subject = moved ? `Your ${portal} closing date is now ${date}` : `Your ${portal} access will close on ${date}`;
    if (who === "student") {
      paragraphs.push(`${school} closes student portal accounts after a student leaves. ${moved ? "Your closing date changed, and your" : "Your"} account will close on ${date}.`);
    } else {
      const left = children.length === 1 && leftOn ? `${children[0]} left ${school} on ${dayText(organizationId, leftOn)}, so your` : children.length
        ? `${listNames(children)} ${children.length === 1 ? "has" : "have all"} left ${school}, so your` : "Your";
      paragraphs.push(`${moved ? "Your closing date changed. " : ""}${left} parent portal account will close on ${date}.`);
    }
    paragraphs.push("Until then you can sign in as usual. After that day you won't be able to sign in again.");
    paragraphs.push(keep);
  } else if (kind === "r14" || kind === "r3") {
    const days = kind === "r14" ? REMIND_FAR : REMIND_NEAR;
    subject = `Your ${portal} access closes in ${days} days`;
    paragraphs.push(`Your ${portal} account at ${school} will close on ${date}, in ${days} days. After that day you won't be able to sign in again.`);
    paragraphs.push("If there is anything you need from it, save it or ask the school for a copy before then.");
    paragraphs.push(keep);
  } else {
    subject = `Your ${portal} account has closed`;
    paragraphs.push(`${you} ${portal} account at ${school} closed on ${date}. You can't sign in to it any more.`);
    paragraphs.push(keep);
  }
  return { subject, title: subject, greeting: first ? `Hi ${first},` : "Hello,", paragraphs };
}

async function schoolNameOf(db, organizationId) {
  const { rows } = await db.query("SELECT organization_name, nickname_display, nickname FROM organizations WHERE organization_id = $1", [organizationId]);
  const row = rows[0] || {};
  return text(row.organization_name) || text(row.nickname_display) || text(row.nickname) || "your school";
}

async function claim(db, organizationId, kind, type, id, closeOn, status = "sent") {
  const { rows } = await db.query(
    `INSERT INTO portal_close_notices (organization_id, kind, person_type, person_id, close_on, status) VALUES ($1, $2, $3, $4, $5::date, $6)
     ON CONFLICT (organization_id, kind, person_type, person_id, close_on) DO NOTHING RETURNING id`,
    [organizationId, kind, type, id, closeOn, status]
  );
  return rows.length ? Number(rows[0].id) : null;
}

// The kinds already claimed for these people, keyed "type:id".
async function claimsFor(db, organizationId) {
  const { rows } = await db.query(
    "SELECT kind, person_type, person_id, close_on::text AS close_on FROM portal_close_notices WHERE organization_id = $1 AND close_on >= CURRENT_DATE - 400",
    [organizationId]
  );
  const map = new Map();
  rows.forEach((r) => {
    const key = `${r.person_type}:${r.person_id}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  });
  return map;
}

// Sends one email to one person and writes it in the student's Messages log (and the bell for a parent).
async function deliver(db, ctx, person) {
  const { organizationId, school, send } = ctx;
  const mail = compose({ ...person.compose, school, organizationId });
  const { renderCleanEmail, escapeHtml } = require("./emailHelper");
  const html = renderCleanEmail({
    title: mail.title,
    greeting: person.compose.first ? `Hi ${escapeHtml(person.compose.first)},` : "Hello,",
    paragraphs: mail.paragraphs.map((p) => escapeHtml(p)),
    schoolName: school,
    organizationId,
  });
  const log = require("./studentMessageLog");
  const base = {
    organizationId, kind: "portal", title: mail.subject, recipientName: person.compose.first,
    recipientKind: person.type === "student" ? "student" : "guardian", guardianId: person.type === "guardian" ? person.id : null,
  };
  const onOutcome = log.emailOutcomeMany(db, person.studentIds, base);
  const sent = await send({ to: person.email, subject: mail.subject, html, onBehalfOf: organizationId, onOutcome }, "Portal close notice");
  if (person.type === "guardian" && person.compose.kind !== "closed") {
    try {
      await require("./notificationService").createNotifications(db, [{
        orgId: organizationId, recipientType: "guardian", recipientId: person.id, type: "portal_close", title: mail.subject, body: mail.paragraphs[0], link: null, refId: null,
      }]);
      await Promise.all(person.studentIds.map((studentId) => log.record(db, { ...base, studentId, channel: "portal", status: "sent" })));
    } catch (_) { /* the email is what counts */ }
  }
  return sent !== false;
}

async function tellPeople(db, ctx, { people, claims }) {
  const out = { notice: 0, r14: 0, r3: 0, closed: 0 };
  for (const person of people) {
    if (ctx.budget.left <= 0) break;
    const mine = claims.get(`${person.type}:${person.id}`) || [];
    const has = (kind, date) => mine.some((c) => c.kind === kind && c.close_on === date);
    const closeOn = person.closeOn;
    let kind = null;
    if (person.mode === "closed") {
      if (!has("closed", closeOn)) kind = "closed";
    } else if (!has("notice", closeOn)) {
      kind = "notice";
    } else {
      const left = daysBetween(ctx.today, closeOn);
      if (left <= 0) continue;
      if (left <= REMIND_NEAR && !has("r3", closeOn)) kind = "r3";
      else if (left > REMIND_NEAR && left <= REMIND_FAR && !has("r14", closeOn)) kind = "r14";
    }
    if (!kind) continue;
    // A reminder that is already late for its day is replaced by the nearer one; the notice itself covers the far one.
    const claimed = await claim(db, ctx.organizationId, kind, person.type, person.id, closeOn);
    if (!claimed) continue;
    if (kind === "notice") {
      const left = daysBetween(ctx.today, closeOn);
      if (left <= REMIND_FAR) await claim(db, ctx.organizationId, "r14", person.type, person.id, closeOn, "skipped");
      if (left <= REMIND_NEAR) await claim(db, ctx.organizationId, "r3", person.type, person.id, closeOn, "skipped");
    } else if (kind === "r3") {
      await claim(db, ctx.organizationId, "r14", person.type, person.id, closeOn, "skipped");
    }
    ctx.budget.left -= 1;
    const movedBefore = kind === "notice" && mine.some((c) => c.kind === "notice" && c.close_on !== closeOn);
    try {
      const ok = await deliver(db, ctx, { ...person, compose: { ...person.compose, kind, closeOn, moved: movedBefore } });
      if (ok) out[kind] += 1;
    } catch (error) {
      // Not sent: take the claim back so the next run tries again (a person is never told twice, and never left out).
      await db.query("DELETE FROM portal_close_notices WHERE id = $1", [claimed]).catch(() => {});
      console.warn(`[Portal close] email for school ${ctx.organizationId} failed:`, error.message);
    }
  }
  return out;
}

async function tellFamilies(db, ctx) {
  const claims = await claimsFor(db, ctx.organizationId);
  const sums = { notice: 0, r14: 0, r3: 0, closed: 0 };
  const add = (r) => Object.keys(sums).forEach((k) => { sums[k] += r[k] || 0; });
  const rowsOf = async (sql, params) => (await db.query(sql, params)).rows;
  const students = (rows, mode) => rows.map((r) => ({
    type: "student", id: Number(r.student_id), email: r.email, studentIds: [Number(r.student_id)], closeOn: r.close_on, mode,
    compose: { who: "student", first: text(r.first_name), closeOn: r.close_on, leftOn: r.left_on },
  }));
  const parents = (rows, mode) => rows.filter((r) => r.email).map((r) => ({
    type: "guardian", id: Number(r.guardian_id), email: r.email, studentIds: (r.student_ids || []).map(Number), closeOn: r.close_on, mode,
    compose: { who: "guardian", first: text(r.first_name), closeOn: r.close_on, children: (r.child_names || []).map((n) => text(n) || "your child"), leftOn: (r.left_ons || [])[0] || "" },
  }));
  add(await tellPeople(db, ctx, { people: students(await rowsOf(STUDENT_ROWS("open"), [ctx.organizationId]), "open"), claims }));
  add(await tellPeople(db, ctx, { people: parents(await rowsOf(PARENT_ROWS("open"), [ctx.organizationId]), "open"), claims }));
  add(await tellPeople(db, ctx, { people: students(await rowsOf(STUDENT_ROWS("closed"), [ctx.organizationId, ctx.now]), "closed"), claims }));
  add(await tellPeople(db, ctx, { people: parents(await rowsOf(PARENT_ROWS("closed"), [ctx.organizationId, ctx.now]), "closed"), claims }));
  return sums;
}

// ---------------------------------------------------------------- one school, and every school

// Puts one school in step and does what is due. `at` is "now" (tests move it). `force` skips the daytime window (the school
// just changed its rule or archived students, and someone is waiting to see it work).
async function syncSchool(db, organizationId, { at = new Date(), force = false, send } = {}) {
  const summary = { ran: false, closed: { students: 0, accounts: 0, guardians: 0 }, told: { notice: 0, r14: 0, r3: 0, closed: 0 } };
  if (!(await access.ready(db)) || !access.featureOn(organizationId)) return summary;
  const settings = await access.settingsFor(db, organizationId);
  await schoolTime().entryFor(organizationId, db).catch(() => null);
  const clock = schoolTime().parts(organizationId, at);
  if (!force && (clock.hour < SEND_FROM_HOUR || clock.hour >= SEND_UNTIL_HOUR)) return summary;
  const school = await schoolNameOf(db, organizationId);
  const today = clock.dateKey;
  summary.ran = true;
  await planSchool(db, { organizationId, zone: clock.zone, today, now: at, settings });
  if (settings.enabled) {
    summary.closed = { ...(await closeStudents(db, { organizationId, today, school, now: at })), guardians: 0 };
    summary.closed.guardians = (await closeParents(db, { organizationId, school, now: at })).guardians;
    if (summary.closed.accounts || summary.closed.guardians) access.forget(organizationId);
    const ctx = { organizationId, school, today, now: at, budget: { left: BATCH }, send: send || ((mail, context) => require("./emailHelper").sendEmailSafely(mail, context)) };
    summary.told = await tellFamilies(db, ctx);
  }
  return summary;
}

// Every school with the rule on (or with dates still pending), a bounded number per run.
async function runSweep(db, { at = new Date(), limit = 300, send } = {}) {
  const summary = { schools: 0, students: 0, guardians: 0, told: 0 };
  if (!(await access.ready(db))) return summary;
  const { rows } = await db.query(
    `SELECT o.organization_id FROM organizations o
      WHERE COALESCE(o.deleted, FALSE) = FALSE AND COALESCE(o.on_hold, FALSE) = FALSE
        AND (o.portal_close_enabled OR EXISTS (SELECT 1 FROM portal_close_schedule c WHERE c.organization_id = o.organization_id AND c.state = 'pending'))
      ORDER BY o.organization_id LIMIT $1`,
    [limit]
  );
  await schoolTime().load(rows.map((r) => r.organization_id), db).catch(() => null);
  for (const row of rows) {
    try {
      const result = await syncSchool(db, Number(row.organization_id), { at, send });
      if (!result.ran) continue;
      summary.schools += 1;
      summary.students += result.closed.students;
      summary.guardians += result.closed.guardians;
      summary.told += Object.values(result.told).reduce((a, b) => a + b, 0);
    } catch (error) {
      console.warn(`[Portal close] school ${row.organization_id}:`, error.message);
    }
  }
  return summary;
}

// Right after a school changes its rule or archives students: the same work, in the background, never inside the request.
function syncSoon(db, organizationId) {
  setImmediate(() => {
    syncSchool(db, Number(organizationId), { force: true }).catch((error) => console.warn(`[Portal close] school ${organizationId}:`, error.message));
  });
}

// ---------------------------------------------------------------- the school's rule

async function saveSettings(db, organizationId, { enabled, months }) {
  const m = access.MONTH_CHOICES.includes(Number(months)) ? Number(months) : access.DEFAULT_MONTHS;
  await db.query("UPDATE organizations SET portal_close_enabled = $2, portal_close_months = $3 WHERE organization_id = $1", [organizationId, Boolean(enabled), m]);
  access.forget(organizationId);
  return { enabled: Boolean(enabled), months: m };
}

// How many students who already left still have an open portal sign-in (shown beside the switch, nothing more).
async function openAfterLeaving(db, organizationId) {
  try {
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n FROM student_accounts sa JOIN students s ON s.student_id = sa.student_id AND s.organization_id = sa.organization_id
        WHERE sa.organization_id = $1 AND sa.password_hash IS NOT NULL AND to_jsonb(sa) ->> 'closed_at' IS NULL AND COALESCE(s.graduated, FALSE) = TRUE`,
      [organizationId]
    );
    return rows[0].n;
  } catch (_) {
    return 0;
  }
}

// ---------------------------------------------------------------- reopening

// What the staff page shows: null while the student's account is open.
async function studentState(db, { organizationId, studentId }) {
  try {
    const { rows } = await db.query(
      `SELECT to_jsonb(sa) ->> 'closed_at' AS closed_at FROM student_accounts sa WHERE sa.organization_id = $1 AND sa.student_id = $2 LIMIT 1`,
      [organizationId, studentId]
    );
    if (!rows[0] || !rows[0].closed_at) return null;
    await schoolTime().entryFor(organizationId, db).catch(() => null);
    return { closedAt: new Date(rows[0].closed_at), text: dayText(organizationId, schoolTime().todayKey(organizationId, new Date(rows[0].closed_at))) };
  } catch (_) {
    return null;
  }
}

// A manager reopens a student's account on purpose, with their parents' closed accounts. The password stays what it was.
async function reopenForStudent(db, { organizationId, studentId, byName }) {
  const student = await db.query("UPDATE student_accounts SET closed_at = NULL, closed_reason = NULL, updated_at = NOW() WHERE organization_id = $1 AND student_id = $2 AND to_jsonb(student_accounts) ->> 'closed_at' IS NOT NULL", [organizationId, studentId]);
  const parents = await db.query(
    `UPDATE guardian_accounts ga SET closed_at = NULL, closed_reason = NULL, updated_at = NOW()
      WHERE ga.organization_id = $1 AND to_jsonb(ga) ->> 'closed_at' IS NOT NULL
        AND ga.guardian_id IN (SELECT gs.guardian_id FROM guardian_students gs WHERE gs.student_id = $2)`,
    [organizationId, studentId]
  );
  await db.query(
    "UPDATE portal_close_schedule SET state = 'reopened', reopened_at = NOW(), reopened_by_name = $3, updated_at = NOW() WHERE organization_id = $1 AND student_id = $2 AND state IN ('pending', 'closed')",
    [organizationId, studentId, text(byName).slice(0, 120) || null]
  );
  access.forget(organizationId);
  return { student: student.rowCount || 0, parents: parents.rowCount || 0 };
}

// Before staff send an invitation or a password link: a closed account of someone who has left stays closed (a manager
// reopens it); one belonging to a student, or a parent with a child, who is back at the school opens again with a NEW
// password (the old one is dropped). Returns { refused } with words, { reopened: true } or {}.
async function beforeInvite(db, { kind, organizationId, id }) {
  try {
    if (!(await access.ready(db))) return {};
    if (kind === "student") {
      const acc = await db.query("SELECT 1 FROM student_accounts WHERE organization_id = $1 AND student_id = $2 AND to_jsonb(student_accounts) ->> 'closed_at' IS NOT NULL", [organizationId, id]);
      if (!acc.rows.length) return {};
      const left = await db.query("SELECT COALESCE(graduated, FALSE) AS left FROM students WHERE organization_id = $1 AND student_id = $2", [organizationId, id]);
      if (left.rows[0] && left.rows[0].left) return { refused: "This student's portal account was closed after they left the school. A manager can reopen it from the student's page." };
      await db.query("UPDATE student_accounts SET closed_at = NULL, closed_reason = NULL, password_hash = NULL, must_reset_password = TRUE, updated_at = NOW() WHERE organization_id = $1 AND student_id = $2", [organizationId, id]);
      await db.query("UPDATE portal_close_schedule SET state = 'cancelled', close_on = NULL, months_used = NULL, updated_at = NOW() WHERE organization_id = $1 AND student_id = $2 AND state IN ('pending', 'closed')", [organizationId, id]);
    } else {
      const acc = await db.query("SELECT id FROM guardian_accounts WHERE organization_id = $1 AND guardian_id = $2 AND to_jsonb(guardian_accounts) ->> 'closed_at' IS NOT NULL", [organizationId, id]);
      if (!acc.rows.length) return {};
      const current = await db.query(
        "SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1 WHERE gs.guardian_id = $2 AND COALESCE(s.graduated, FALSE) = FALSE LIMIT 1",
        [organizationId, id]
      );
      if (!current.rows.length) return { refused: "This parent's portal account was closed after their children left the school. A manager can reopen it from a child's page." };
      await db.query("UPDATE guardian_accounts SET closed_at = NULL, closed_reason = NULL, password_hash = NULL, must_reset_password = TRUE, updated_at = NOW() WHERE organization_id = $1 AND guardian_id = $2", [organizationId, id]);
    }
    access.forget(organizationId);
    return { reopened: true };
  } catch (error) {
    console.warn("[Portal close] invite check:", error.message);
    return {};
  }
}

module.exports = {
  NOTICE_DAYS, REMIND_FAR, REMIND_NEAR, KINDS,
  syncSchool, runSweep, syncSoon, saveSettings, openAfterLeaving, studentState, reopenForStudent, beforeInvite, compose, planSchool,
};
