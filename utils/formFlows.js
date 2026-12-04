"use strict";
// Form approvals (feature form_flows). A Custom editor section can say what happens after an answer is
// sent: up to five steps, in order. Each step asks someone to APPROVE (they approve or decline; declining
// stops it), to ACKNOWLEDGE (they confirm they have seen it) or JUST TELLS them (and goes straight on).
// A step is for a person, a role ("a manager"), the class's main teacher, the person who filled it in,
// the student, or the student's parents.
//
// The steps live in the section (custom_sections.options->'flow', cleaned by cleanFlow). Progress is in
// custom_flow_runs (one per answer, the steps copied when it began), custom_flow_tasks (who is being
// asked now) and custom_flow_events (the trail). Rules worth keeping:
//   - A run starts once per answer, when the answer is first sent (`created`), never because it was
//     saved again. While it is running, or approved, the person who filled it in can't change the
//     answers (what was approved is what is there); a declined answer can be fixed and sent again,
//     which starts a new round. Someone who builds forms may change anything, and "Start over".
//   - Every move is one compare-and-set on the run (`current_step`, `round`, `status`), so a double
//     click, two tabs or two people answering at once settle the step exactly once.
//   - Who acts always comes from the session. The person must still be valid at the moment they act.
//   - A step with nobody left to ask is skipped, the trail says so and the form's owner is told.
//   - A step waiting longer than the form's reminder days (3) sends one reminder.
const { alreadyThere } = require("./schemaHas");

const FEATURE = "form_flows";
const MAX_STEPS = 5;
const ACTIONS = ["approve", "acknowledge", "tell"];
const KINDS = ["person", "role", "school_role", "main_teacher", "filler", "student", "parents"];
const ROLES = ["Manager", "Supervisor"];
// Forms that can have steps: filled in by staff, a parent or a student (never the website's or a driver's).
const PLACES = new Set(["staff", "parent", "student"]);
const STAFF_TYPES = ["Manager", "Supervisor", "Teacher"];
const REMIND_DEFAULT = 3;
const WORDS = { approve: "approve", acknowledge: "acknowledge", tell: "know" };

const featureOn = (organizationId) => require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) });
const ready = (db) => alreadyThere(db, { tables: ["custom_flow_runs", "custom_flow_tasks", "custom_flow_events"] });
const offered = async (db, organizationId) => featureOn(organizationId) && (await ready(db));

const clip = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const toId = (value) => {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const nameOf = (row) => [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
const list = (names) => (names.length <= 1 ? names.join("") : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} and ${names.length - 1} others`);

// ── What the builder saves ───────────────────────────────────────────────────────────────────
function cleanWho(raw) {
  const who = raw && typeof raw === "object" ? raw : {};
  const kind = KINDS.includes(who.kind) ? who.kind : null;
  if (!kind) return null;
  if (kind === "person") return { kind, userId: toId(who.userId) };
  if (kind === "role") return { kind, role: ROLES.includes(who.role) ? who.role : null };
  if (kind === "school_role") return { kind, roleId: toId(who.roleId) };
  return { kind };
}

function cleanStep(raw, used) {
  if (!raw || typeof raw !== "object" || !ACTIONS.includes(raw.action)) return null;
  const who = cleanWho(raw.who);
  if (!who) return null;
  let id = /^s_[a-z0-9]{4,12}$/.test(String(raw.id || "")) ? String(raw.id) : "";
  while (!id || used.has(id)) id = `s_${Math.random().toString(36).slice(2, 10).padEnd(8, "x")}`;
  used.add(id);
  return { id, action: raw.action, who, message: clip(raw.message, 400), email: raw.email !== false };
}

// A section's steps as the editor sent them, made safe. `undefined` = the editor said nothing (keep what
// is saved); null = no steps.
function cleanFlow(raw, filledBy) {
  if (raw === undefined) return undefined;
  if (!PLACES.has(filledBy) || !raw || typeof raw !== "object") return null;
  const used = new Set();
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, MAX_STEPS).map((step) => cleanStep(step, used)).filter(Boolean);
  if (!steps.length) return null;
  const days = Number.parseInt(raw.remindDays, 10);
  return { steps, remindDays: Number.isInteger(days) && days >= 1 && days <= 30 ? days : REMIND_DEFAULT };
}
// A section read back from the database (never undefined).
const flowOf = (raw, filledBy) => cleanFlow(raw === undefined ? null : raw, filledBy) || null;

const isBuilderUser = async (db, organizationId, userId) => {
  const { rows } = await db.query(
    "SELECT user_id, account_type::text AS role, email FROM users WHERE organization_id = $1 AND user_id = $2 AND removed_at IS NULL AND COALESCE(on_hold, FALSE) = FALSE",
    [organizationId, userId]
  );
  if (!rows[0]) return false;
  const { PERMISSIONS, userHasPermission } = require("../middleware/permissionMiddleware");
  const who = { userId: Number(userId), userRole: rows[0].role, accountType: rows[0].role, organizationId: Number(organizationId), userEmail: rows[0].email };
  return userHasPermission(db, who, PERMISSIONS.CUSTOM_FORMS).catch(() => false);
};

// Friendly refusals when a builder saves steps. Returns a sentence, or null when all is well.
async function validate(db, organizationId, section) {
  const flow = section.flow;
  if (!flow || !flow.steps || !flow.steps.length) return null;
  for (let i = 0; i < flow.steps.length; i += 1) {
    const step = flow.steps[i];
    const n = i + 1;
    const who = step.who;
    if (who.kind === "person" && !who.userId) return `Step ${n}: choose who it is for.`;
    if (who.kind === "role" && !who.role) return `Step ${n}: choose who it is for.`;
    if (who.kind === "school_role" && !who.roleId) return `Step ${n}: choose who it is for.`;
    if (step.action === "approve" && who.kind === "filler") return `Step ${n}: the person who fills it in can't approve their own form. Choose someone else, or use Ask to acknowledge.`;
    if (who.kind === "person") {
      const { rows } = await db.query(
        "SELECT 1 FROM users WHERE organization_id = $1 AND user_id = $2 AND removed_at IS NULL AND COALESCE(on_hold, FALSE) = FALSE AND account_type::text = ANY($3::text[])",
        [organizationId, who.userId, STAFF_TYPES]
      );
      if (!rows[0]) return `Step ${n}: choose someone who is still a member of your staff.`;
    }
    if (who.kind === "school_role") {
      const { rows } = await db.query("SELECT 1 FROM school_roles WHERE organization_id = $1 AND role_id = $2 AND archived_at IS NULL", [organizationId, who.roleId]).catch(() => ({ rows: [] }));
      if (!rows[0]) return `Step ${n}: that role no longer exists. Choose who it is for.`;
    }
    // A protected form's answers are for people who build forms only: nobody else is asked about them.
    if (section.protected && step.action !== "tell") {
      const okay = who.kind === "person" && (await isBuilderUser(db, organizationId, who.userId));
      if (!okay) return `Step ${n}: this form is protected, so only people who build forms can read its answers. Choose a person who builds forms, or turn off Protected.`;
    }
  }
  return null;
}

// ── Who a step is for, right now ─────────────────────────────────────────────────────────────
const staffPerson = (row) => ({ type: "staff", id: Number(row.user_id), name: nameOf(row) || "Staff", firstName: row.first_name || "", email: row.email || "" });
const ACTIVE_STAFF = "u.organization_id = $1 AND u.removed_at IS NULL AND COALESCE(u.on_hold, FALSE) = FALSE AND u.account_type::text = ANY($2::text[])";

async function parentsOf(db, organizationId, studentId) {
  const { rows } = await db.query(
    `SELECT DISTINCT g.guardian_id, g.first_name, g.last_name, g.email
       FROM guardian_students gs JOIN guardian_profiles g ON g.guardian_id = gs.guardian_id AND g.organization_id = $1
      WHERE gs.student_id = $2 ORDER BY g.guardian_id`,
    [organizationId, studentId]
  );
  return rows.map((row) => ({ type: "guardian", id: Number(row.guardian_id), name: nameOf(row) || "Parent", firstName: row.first_name || "", email: row.email || "" }));
}

async function studentPerson(db, organizationId, studentId) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, a.login_email
       FROM students s JOIN student_accounts a ON a.student_id = s.student_id AND a.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND s.student_id = $2 AND COALESCE(s.graduated, FALSE) = FALSE`,
    [organizationId, studentId]
  );
  return rows[0] ? [{ type: "student", id: Number(rows[0].student_id), name: nameOf(rows[0]) || "Student", firstName: rows[0].first_name || "", email: rows[0].login_email || "" }] : [];
}

async function peopleFor(db, run, step) {
  const org = Number(run.organization_id);
  const who = step.who || {};
  if (who.kind === "person") {
    const { rows } = await db.query(`SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u WHERE ${ACTIVE_STAFF} AND u.user_id = $3`, [org, STAFF_TYPES, who.userId]);
    return rows.map(staffPerson);
  }
  if (who.kind === "role") {
    const { rows } = await db.query(`SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u WHERE ${ACTIVE_STAFF} AND u.account_type::text = $3 ORDER BY u.user_id LIMIT 50`, [org, STAFF_TYPES, who.role]);
    return rows.map(staffPerson);
  }
  if (who.kind === "school_role") {
    const { rows } = await db.query(
      `SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u JOIN school_roles r ON r.role_id = u.school_role_id AND r.organization_id = u.organization_id AND r.archived_at IS NULL
        WHERE ${ACTIVE_STAFF} AND r.role_id = $3 ORDER BY u.user_id LIMIT 50`,
      [org, STAFF_TYPES, who.roleId]
    ).catch(() => ({ rows: [] }));
    return rows.map(staffPerson);
  }
  if (who.kind === "main_teacher") {
    const { rows } = await db.query(
      `SELECT DISTINCT u.user_id, u.first_name, u.last_name, u.email FROM students s
         JOIN user_classes uc ON uc.class_id = s.class_id AND COALESCE(uc.main, FALSE)
         JOIN users u ON u.user_id = uc.user_id
        WHERE ${ACTIVE_STAFF} AND s.organization_id = $1 AND s.student_id = $3 ORDER BY u.user_id`,
      [org, STAFF_TYPES, run.student_id]
    );
    return rows.map(staffPerson);
  }
  if (who.kind === "student") return studentPerson(db, org, Number(run.student_id));
  if (who.kind === "parents") return parentsOf(db, org, Number(run.student_id));
  if (who.kind === "filler") {
    const id = Number(run.filler_id) || 0;
    if (!id) return [];
    if (run.filler_type === "staff") {
      const { rows } = await db.query(`SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u WHERE ${ACTIVE_STAFF} AND u.user_id = $3`, [org, STAFF_TYPES, id]);
      return rows.map(staffPerson);
    }
    if (run.filler_type === "parent") return (await parentsOf(db, org, Number(run.student_id))).filter((p) => p.id === id);
    if (run.filler_type === "student") return Number(run.student_id) === id ? studentPerson(db, org, id) : [];
  }
  return [];
}

// The kind of person the filler is, as a task knows it.
const fillerKey = (run) => ({ staff: "staff", parent: "guardian", student: "student" }[run.filler_type] || "");
const isFiller = (run, person) => fillerKey(run) === person.type && Number(run.filler_id) === Number(person.id);

// Whether this person may still act on this answer (asked again at the moment they act).
async function stillValid(db, run, person) {
  const org = Number(run.organization_id);
  if (person.type === "staff") {
    const { rows } = await db.query(`SELECT 1 FROM users u WHERE ${ACTIVE_STAFF} AND u.user_id = $3`, [org, STAFF_TYPES, person.id]);
    return Boolean(rows[0]);
  }
  if (person.type === "guardian") return (await parentsOf(db, org, Number(run.student_id))).some((p) => p.id === Number(person.id));
  if (person.type === "student") return Number(person.id) === Number(run.student_id) && (await studentPerson(db, org, Number(person.id))).length > 0;
  return false;
}

// One person of a run, by the kind of task they hold.
async function personOf(db, run, type, id) {
  if (type === "staff") return (await peopleFor(db, run, { who: { kind: "person", userId: Number(id) } }))[0] || null;
  if (type === "guardian") return (await parentsOf(db, Number(run.organization_id), Number(run.student_id))).find((p) => p.id === Number(id)) || null;
  return (await studentPerson(db, Number(run.organization_id), Number(id)))[0] || null;
}

// ── The trail ────────────────────────────────────────────────────────────────────────────────
async function event(db, run, kind, { stepIndex = null, actor = null, personName = null, note = null, onlyOnce = false } = {}) {
  const params = [run.organization_id, run.run_id, run.round, stepIndex, kind, actor ? actor.type : null, actor ? actor.id || null : null, actor ? clip(actor.name, 200) || null : null, personName ? clip(personName, 400) : null, note ? clip(note, 600) : null];
  const sql = `INSERT INTO custom_flow_events (organization_id, run_id, round, step_index, kind, actor_type, actor_id, actor_name, person_name, note)
               SELECT $1::int, $2::bigint, $3::int, $4::int, $5::text, $6::text, $7::int, $8::text, $9::text, $10::text`;
  const { rowCount } = await db.query(onlyOnce
    ? `${sql} WHERE NOT EXISTS (SELECT 1 FROM custom_flow_events WHERE run_id = $2::bigint AND round = $3::int AND step_index IS NOT DISTINCT FROM $4::int AND kind = $5::text)`
    : sql, params);
  return rowCount > 0;
}

const day = (value) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function trailText(ev) {
  const by = ev.actor_name || "Someone";
  const note = ev.note ? ` "${ev.note}"` : "";
  switch (ev.kind) {
    case "started": return `Sent by ${by}`;
    case "waiting": return `Waiting for ${ev.person_name}`;
    case "approved": return `Approved by ${by}${note}`;
    case "acknowledged": return `Acknowledged by ${by}`;
    case "declined": return `Declined by ${by}${note}`;
    case "told": return `${ev.person_name} was told`;
    case "skipped": return ev.actor_name ? `Skipped by ${by}${note}` : `Skipped. ${ev.note || ""}`.trim();
    case "reassigned": return `Moved to ${ev.person_name} by ${by}${note}`;
    case "reminded": return `Reminder sent to ${ev.person_name}`;
    case "completed": return "All steps are done";
    case "restarted": return ev.actor_name ? `Started over by ${by}${note}` : "Sent again";
    case "edited": return `Answers changed by ${by}`;
    default: return ev.kind;
  }
}

// ── Telling people ───────────────────────────────────────────────────────────────────────────
const linkFor = (person, run, taskId, ask) => {
  const sid = Number(run.student_id);
  if (person.type === "guardian") return `/guardian/child/forms?studentId=${sid}${ask && taskId ? `&flow=${taskId}` : ""}`;
  if (person.type === "student") return `/student/forms${ask && taskId ? `?flow=${taskId}` : ""}`;
  return ask && taskId ? `/common/form-approvals?open=${taskId}` : `/common/custom-forms/go?section=${Number(run.section_id)}&student=${sid}`;
};

async function context(db, run, ctx = {}) {
  const cf = require("./customForms");
  const [section, student, school] = await Promise.all([
    cf.getSection(db, Number(run.organization_id), Number(run.section_id)),
    cf.studentInfo(db, Number(run.organization_id), Number(run.student_id)),
    db.query("SELECT organization_name FROM organizations WHERE organization_id = $1", [run.organization_id]).then(({ rows }) => (rows[0] ? String(rows[0].organization_name || "") : "")).catch(() => ""),
  ]);
  return { section, student, schoolName: school, siteUrl: ctx.siteUrl || process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "" };
}

// Emails leave one after another in the background (never holding up a request). They are the school's
// own (so "via Managira", replies to the school) and, being something a person must act on, carry no
// category: nobody can switch them off.
function sendMails(db, run, info, mails) {
  const list = mails.filter((mail) => mail.to);
  if (!list.length) return;
  (async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const { sendEmailSafely, renderCleanEmail, escapeHtml } = require("./emailHelper");
    for (const mail of list) {
      const html = renderCleanEmail({
        title: mail.title,
        greeting: mail.firstName ? `Hi ${escapeHtml(mail.firstName)},` : "Hello,",
        paragraphs: mail.paragraphs.map((line) => escapeHtml(line)),
        cta: mail.url ? { url: info.siteUrl + mail.url, text: mail.button } : null,
        security: "If you weren't expecting this, you can ignore this email. Managira will never ask for your password by email.",
        schoolName: info.schoolName,
        organizationId: Number(run.organization_id),
      });
      await sendEmailSafely({ to: mail.to, subject: mail.subject, html, onBehalfOf: Number(run.organization_id), ...(mail.reminder ? { sender: "reminders" } : {}) }, "Form approvals").catch(() => {});
      await new Promise((resolve) => setImmediate(resolve));
    }
  })().catch((error) => console.error("[Form approvals] email:", error.message));
}

// A bell notice (staff and parents; students have no stored bell, they see it on their page) and, when
// asked, an email.
async function tell(db, run, info, people, { kind, step, tasks = new Map(), actor = null, note = "" }) {
  const { section, student } = info;
  const form = section ? section.name : "A form";
  const child = student ? student.name : "the student";
  const sender = run.filler_name || "Someone";
  const ask = kind === "ask" || kind === "remind";
  const verb = step ? WORDS[step.action] : "know";
  const notices = [];
  const mails = [];
  for (const person of people) {
    const taskId = tasks.get(`${person.type}:${person.id}`) || null;
    const url = linkFor(person, run, taskId, ask);
    let title;
    let body;
    let subject;
    let heading;
    let lines;
    let button;
    if (kind === "ask") {
      title = step.action === "approve" ? `Please approve ${form}` : `Please acknowledge ${form}`;
      body = `For ${child}. Sent by ${sender}.`;
      subject = step.action === "approve" ? `Please approve ${form} for ${child}` : `Please acknowledge ${form} for ${child}`;
      heading = step.action === "approve" ? "Please approve this form" : "Please acknowledge this form";
      lines = [step.action === "approve"
        ? `${sender} sent ${form} for ${child}. Please look at it and approve or decline it.`
        : `${sender} sent ${form} for ${child}. Please read it and let the school know you have seen it.`];
      if (step.message) lines.push(step.message);
      button = step.action === "approve" ? "Review and approve" : "Read and acknowledge";
    } else if (kind === "tell") {
      title = `${form} was sent`;
      body = `For ${child}. Sent by ${sender}.`;
      subject = `${form} for ${child} was sent`;
      heading = "A form was sent";
      lines = [`${sender} sent ${form} for ${child}.`];
      if (step && step.message) lines.push(step.message);
      button = "Open it";
    } else if (kind === "remind") {
      title = `Still waiting for you: ${form}`;
      body = `For ${child}. Please ${verb}.`;
      subject = `${form} for ${child} is still waiting for you`;
      heading = "This is still waiting for you";
      lines = [`${form} for ${child} has been waiting for you for a few days. Please ${verb} it when you can.`];
      button = "Open it";
    } else if (kind === "declined") {
      title = `${form} was declined`;
      body = `For ${child}. ${actor ? `${actor.name} declined it` : "It was declined"}${note ? `: ${note}` : "."}`;
      subject = `${form} for ${child} was declined`;
      heading = "Your form was declined";
      lines = [`${actor ? actor.name : "Someone"} declined ${form} for ${child}.`].concat(note ? [`They wrote: ${note}`] : [], ["You can change your answers and send it again."]);
      button = "Open it";
    } else if (kind === "done") {
      title = `${form} was approved`;
      body = `For ${child}. Every step is done.`;
      subject = `${form} for ${child} was approved`;
      heading = "Your form was approved";
      lines = [`${form} for ${child} has been through every step.`];
      button = "Open it";
    } else {
      title = `${form} needs a look`;
      body = note;
      subject = `${form} for ${child} needs a look`;
      heading = "A form needs a look";
      lines = [note];
      button = "Open it";
    }
    if (person.type !== "student") notices.push({ orgId: run.organization_id, recipientType: person.type, recipientId: person.id, type: "custom_form", title: title.slice(0, 250), body: body.slice(0, 500), link: url, refId: run.section_id });
    // The email goes out when the step says so (default on); a decline, an approval and a "needs a look" always do.
    const wantsMail = kind === "ask" || kind === "tell" || kind === "remind" ? !step || step.email !== false : kind === "declined";
    if (wantsMail && person.email) mails.push({ to: person.email, firstName: person.firstName, subject, title: heading, paragraphs: lines, url, button, reminder: kind === "remind" });
  }
  if (notices.length) await require("./notificationService").createNotifications(db, notices);
  sendMails(db, run, info, mails);
}

// The form's owner (who made it, else the people who build forms) hears when a step can't go on.
async function ownersOf(db, organizationId, sectionId) {
  const { rows } = await db.query("SELECT created_by FROM custom_sections WHERE organization_id = $1 AND section_id = $2", [organizationId, sectionId]);
  const maker = rows[0] && toId(rows[0].created_by);
  if (maker) {
    const { rows: ok } = await db.query(`SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u WHERE ${ACTIVE_STAFF} AND u.user_id = $3`, [organizationId, STAFF_TYPES, maker]);
    if (ok[0]) return ok.map(staffPerson);
  }
  const ids = await require("./customForms").buildersOf(db, organizationId);
  if (!ids.length) return [];
  const { rows: people } = await db.query("SELECT u.user_id, u.first_name, u.last_name, u.email FROM users u WHERE u.organization_id = $1 AND u.user_id = ANY($2::int[]) ORDER BY u.user_id LIMIT 5", [organizationId, ids]);
  return people.map(staffPerson);
}

async function logActivity(db, run, info, actor, actionType, description) {
  try {
    await require("./activityLog").logOrganizationActivity({
      organizationId: Number(run.organization_id), userId: actor && actor.type === "staff" ? actor.id : null,
      userName: (actor && actor.name) || "Managira", userRole: actor ? (actor.role || (actor.type === "guardian" ? "Parent" : actor.type === "student" ? "Student" : null)) : "System",
      actionType, moduleName: "Custom forms", pagePath: "/common/forms/flow", recordType: "Form response", recordId: String(run.entry_id),
      recordLabel: info.section ? info.section.name : null, description: description.slice(0, 600), ipAddress: actor && actor.ip ? actor.ip : null,
    }, db);
  } catch (error) { /* the log never holds up the work */ }
}

// ── Moving through the steps ─────────────────────────────────────────────────────────────────
// The only way to move: one statement that succeeds for one caller only. `rev` changes with every move, so a
// move made from an older look at the run (a person replaced meanwhile, a step skipped) never lands.
async function advanceFrom(db, run, k, rev = null) {
  const { rows } = await db.query(
    `UPDATE custom_flow_runs SET current_step = current_step + 1, rev = rev + 1, updated_at = NOW()
      WHERE run_id = $1 AND current_step = $2 AND round = $3 AND status = 'running' AND ($4::int IS NULL OR rev = $4::int) RETURNING current_step, rev`,
    [run.run_id, k, run.round, rev]
  );
  return rows[0] ? { step: Number(rows[0].current_step), rev: Number(rows[0].rev) } : null;
}

async function finish(db, run, info) {
  const { rows } = await db.query(
    "UPDATE custom_flow_runs SET status = 'completed', finished_at = NOW(), updated_at = NOW() WHERE run_id = $1 AND round = $2 AND status = 'running' AND current_step >= $3 RETURNING run_id",
    [run.run_id, run.round, run.steps.length]
  );
  if (!rows[0]) return;
  await event(db, run, "completed");
  await logActivity(db, run, info, null, "Completed", `Every step of ${info.section ? info.section.name : "a form"} for ${info.student ? info.student.name : "a student"} is done.`);
  if (run.steps.some((step) => step.action === "approve")) {
    const who = fillerKey(run) ? await peopleFor(db, run, { who: { kind: "filler" } }) : [];
    await tell(db, run, info, who, { kind: "done" });
  }
}

// Starts work on step k and carries on through steps that need nobody to answer (tell, or nobody left to ask).
async function enterStep(db, run, k, ctx) {
  const info = await context(db, run, ctx);
  let at = k;
  let rev = run.rev;
  for (let guard = 0; guard < MAX_STEPS + 2; guard += 1) {
    if (at >= run.steps.length) return finish(db, run, info);
    const step = run.steps[at];
    let people = await peopleFor(db, run, step);
    if (step.action === "approve") people = people.filter((person) => !isFiller(run, person));
    if (!people.length) {
      const reason = `Nobody to ask for step ${at + 1} (${whoWords(step.who)}), so it was skipped.`;
      if (await event(db, run, "skipped", { stepIndex: at, note: reason, onlyOnce: true })) {
        await tell(db, run, info, await ownersOf(db, run.organization_id, run.section_id), { kind: "note", note: reason });
        await logActivity(db, run, info, null, "Skipped", `${reason} (${info.section ? info.section.name : "form"}, ${info.student ? info.student.name : "student"}).`);
      }
      const next = await advanceFrom(db, run, at, rev);
      if (next === null) return;
      at = next.step;
      rev = next.rev;
      continue;
    }
    if (step.action === "tell") {
      if (await event(db, run, "told", { stepIndex: at, personName: list(people.map((p) => p.name)), onlyOnce: true })) {
        await tell(db, run, info, people, { kind: "tell", step });
      }
      const next = await advanceFrom(db, run, at, rev);
      if (next === null) return;
      at = next.step;
      rev = next.rev;
      continue;
    }
    // Only while the run is still exactly here (the row is held while the statement runs, so a move
    // made at the same moment either lands first and these people are never asked, or waits and
    // closes them): a step someone skipped or a round someone restarted is never asked about.
    const { rows } = await db.query(
      `INSERT INTO custom_flow_tasks (organization_id, run_id, round, step_index, person_type, person_id, person_name)
       SELECT $1, $2, $3, $4, p.type, p.id, p.name FROM unnest($5::text[], $6::int[], $7::text[]) AS p(type, id, name)
        WHERE EXISTS (SELECT 1 FROM custom_flow_runs WHERE run_id = $2 AND round = $3 AND current_step = $4 AND status = 'running' AND rev = $8 FOR SHARE)
       ON CONFLICT (run_id, round, step_index, person_type, person_id) DO NOTHING
       RETURNING task_id, person_type, person_id`,
      [run.organization_id, run.run_id, run.round, at, people.map((p) => p.type), people.map((p) => p.id), people.map((p) => p.name), rev]
    );
    if (rows.length) {
      await event(db, run, "waiting", { stepIndex: at, personName: list(people.map((p) => p.name)) });
      const tasks = new Map(rows.map((row) => [`${row.person_type}:${row.person_id}`, Number(row.task_id)]));
      await tell(db, run, info, people.filter((p) => tasks.has(`${p.type}:${p.id}`)), { kind: "ask", step, tasks });
    }
    return;
  }
}

const whoWords = (who) => ({
  person: "that person", role: `a ${(who.role || "manager").toLowerCase()}`, school_role: "that role", main_teacher: "the class's main teacher",
  filler: "the person who filled it in", student: "the student", parents: "the student's parents",
}[who.kind] || "someone");

const rowToRun = (row) => ({ ...row, organization_id: Number(row.organization_id), run_id: Number(row.run_id), steps: Array.isArray(row.steps) ? row.steps : [], round: Number(row.round), current_step: Number(row.current_step), rev: Number(row.rev || 0) });

async function runOf(db, organizationId, entryId) {
  const { rows } = await db.query("SELECT * FROM custom_flow_runs WHERE organization_id = $1 AND entry_id = $2", [organizationId, entryId]);
  return rows[0] ? rowToRun(rows[0]) : null;
}

// Called after an answer is saved. Starts the steps once, for an answer sent for the first time; a declined
// answer sent again starts a new round. Never throws into the save.
async function afterSave(db, { organizationId, section, entryId, studentId, saver, created, override = false, partial = false, siteUrl = "" }) {
  if (partial || !section || section.status !== "live" || !entryId) return null;
  if (!(await offered(db, organizationId))) return null;
  const steps = section.flow && section.flow.steps ? section.flow.steps : [];
  const existing = await runOf(db, organizationId, entryId);
  const actor = { type: saver.type === "parent" ? "guardian" : saver.type, id: saver.id || null, name: saver.name || "" };
  if (!existing) {
    if (!created || !steps.length) return null;
    const { rows } = await db.query(
      `INSERT INTO custom_flow_runs (organization_id, section_id, entry_id, student_id, steps, remind_days, filler_type, filler_id, filler_name)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9) ON CONFLICT (entry_id) DO NOTHING RETURNING *`,
      [organizationId, section.id, entryId, studentId, JSON.stringify(steps), section.flow.remindDays || REMIND_DEFAULT, saver.type, saver.id || null, clip(saver.name, 200) || null]
    );
    if (!rows[0]) return null;
    const run = rowToRun(rows[0]);
    await event(db, run, "started", { actor });
    await logActivity(db, run, { section }, actor, "Sent", `Sent ${section.name} for approval steps (${steps.length} step${steps.length === 1 ? "" : "s"}).`);
    await enterStep(db, run, 0, { siteUrl });
    return summaryOf(db, organizationId, entryId);
  }
  if (existing.status === "declined" && !override && steps.length) return restart(db, existing, { section, actor, siteUrl, reason: "", steps });
  if (override && existing.status === "running") await event(db, existing, "edited", { actor });
  return null;
}

// A new round: the steps as the section has them now, from the first.
async function restart(db, run, { section, actor, siteUrl, reason, steps = null }) {
  const nextSteps = steps && steps.length ? steps : run.steps;
  const { rows } = await db.query(
    `UPDATE custom_flow_runs SET status = 'running', current_step = 0, round = round + 1, steps = $2::jsonb, finished_at = NULL, updated_at = NOW(),
            filler_type = COALESCE($6, filler_type), filler_id = COALESCE($7, filler_id), filler_name = COALESCE($8, filler_name), rev = rev + 1
      WHERE run_id = $1 AND round = $3 AND status = $4 AND organization_id = $5 AND rev = $9 RETURNING *`,
    [run.run_id, JSON.stringify(nextSteps), run.round, run.status, run.organization_id, actor && !reason ? (actor.type === "guardian" ? "parent" : actor.type) : null, actor && !reason ? actor.id || null : null, actor && !reason ? clip(actor.name, 200) || null : null, run.rev]
  );
  if (!rows[0]) return null;
  const fresh = rowToRun(rows[0]);
  await db.query("UPDATE custom_flow_tasks SET status = 'closed', acted_at = COALESCE(acted_at, NOW()) WHERE run_id = $1 AND round < $2 AND status = 'waiting'", [fresh.run_id, fresh.round]);
  await event(db, fresh, "restarted", { actor: reason ? actor : null, note: reason });
  await logActivity(db, fresh, { section }, actor, "Restarted", `${reason ? "Started over" : "Sent again"}: ${section ? section.name : "form"}.`);
  await enterStep(db, fresh, 0, { siteUrl });
  return summaryOf(db, fresh.organization_id, fresh.entry_id);
}

// ── What a person does ───────────────────────────────────────────────────────────────────────
const refuse = (status, error) => ({ error, status });

async function act(db, { organizationId, person, taskId, decision, note = "", siteUrl = "", ip = null }) {
  const id = toId(taskId);
  if (!id) return refuse(404, "That isn't waiting for you.");
  const { rows } = await db.query(
    `SELECT t.task_id, t.status AS task_status, t.step_index, t.round AS task_round, r.*
       FROM custom_flow_tasks t JOIN custom_flow_runs r ON r.run_id = t.run_id AND r.organization_id = t.organization_id
      WHERE t.task_id = $1 AND t.organization_id = $2 AND t.person_type = $3 AND t.person_id = $4`,
    [id, organizationId, person.type, person.id]
  );
  const row = rows[0];
  if (!row) return refuse(404, "That isn't waiting for you.");
  const run = rowToRun(row);
  const stepIndex = Number(row.step_index);
  if (row.task_status === "done") return refuse(409, "You already answered this.");
  if (row.task_status !== "waiting" || run.status !== "running" || run.current_step !== stepIndex || Number(row.task_round) !== run.round) {
    return refuse(409, "This was already settled, or it was stopped, so there is nothing left to do.");
  }
  const step = run.steps[stepIndex];
  if (!step) return refuse(409, "This step no longer exists.");
  const decline = decision === "decline";
  if (step.action === "approve" && !["approve", "decline"].includes(decision)) return refuse(400, "Choose Approve or Decline.");
  if (step.action === "acknowledge" && decision !== "acknowledge") return refuse(400, "Acknowledge it to go on.");
  if (!["approve", "acknowledge"].includes(step.action)) return refuse(409, "Nothing to answer here.");
  const text = clip(note, 500);
  if (decline && text.length < 3) return refuse(400, "Add a short note so they know what to change.");
  if (!(await stillValid(db, run, person))) return refuse(403, "You can't answer this any more. Ask the school.");
  const info = await context(db, run, { siteUrl });
  if (!info.section) return refuse(404, "That form no longer exists.");
  if (info.section.protected && person.type === "staff" && !(await isBuilderUser(db, organizationId, person.id))) {
    return refuse(403, "You can't read this form's answers any more. Ask the school.");
  }
  // Settle the step: exactly one caller wins.
  const { rows: won } = await db.query(
    decline
      ? "UPDATE custom_flow_runs SET status = 'declined', finished_at = NOW(), rev = rev + 1, updated_at = NOW() WHERE run_id = $1 AND current_step = $2 AND round = $3 AND status = 'running' AND rev = $4 RETURNING run_id, rev"
      : "UPDATE custom_flow_runs SET current_step = current_step + 1, rev = rev + 1, updated_at = NOW() WHERE run_id = $1 AND current_step = $2 AND round = $3 AND status = 'running' AND rev = $4 RETURNING run_id, rev",
    [run.run_id, stepIndex, run.round, run.rev]
  );
  if (!won[0]) return refuse(409, "Someone else just answered this.");
  await db.query(
    "UPDATE custom_flow_tasks SET status = CASE WHEN task_id = $1 THEN 'done' ELSE 'closed' END, acted_at = NOW() WHERE run_id = $2 AND round = $3 AND step_index = $4 AND status = 'waiting'",
    [id, run.run_id, run.round, stepIndex]
  );
  const actor = { type: person.type, id: person.id, name: person.name, role: person.role, ip };
  const kind = decline ? "declined" : decision === "approve" ? "approved" : "acknowledged";
  await event(db, run, kind, { stepIndex, actor, note: text });
  const formName = info.section.name;
  const childName = info.student ? info.student.name : "a student";
  await logActivity(db, run, info, actor, decline ? "Declined" : decision === "approve" ? "Approved" : "Acknowledged",
    `${decline ? "Declined" : decision === "approve" ? "Approved" : "Acknowledged"} ${formName} for ${childName} (step ${stepIndex + 1} of ${run.steps.length})${text ? `: ${text}` : "."}`);
  try {
    if (decline) {
      const filler = fillerKey(run) ? await peopleFor(db, run, { who: { kind: "filler" } }) : [];
      const owners = await ownersOf(db, organizationId, run.section_id);
      const seen = new Set();
      const both = filler.concat(owners).filter((p) => !(p.type === person.type && p.id === Number(person.id)) && !seen.has(`${p.type}:${p.id}`) && seen.add(`${p.type}:${p.id}`));
      await tell(db, run, info, both, { kind: "declined", actor, note: text });
    } else {
      await enterStep(db, { ...run, current_step: stepIndex + 1, rev: Number(won[0].rev) }, stepIndex + 1, { siteUrl });
    }
  } catch (error) {
    console.error("[Form approvals] next step:", error.message); // reconcile() carries on from here
  }
  return { ok: true, status: decline ? "declined" : "moved", summary: await summaryOf(db, organizationId, run.entry_id) };
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────
// The state of some answers' runs, with who is being waited for and the trail.
async function statusFor(db, organizationId, entryIds, { trail = true } = {}) {
  const out = new Map();
  const ids = [...new Set((entryIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length || !(await offered(db, organizationId))) return out;
  const { rows: runs } = await db.query("SELECT * FROM custom_flow_runs WHERE organization_id = $1 AND entry_id = ANY($2::int[])", [organizationId, ids]);
  if (!runs.length) return out;
  const runIds = runs.map((r) => r.run_id);
  const [tasks, events] = await Promise.all([
    db.query("SELECT task_id, run_id, round, step_index, person_type, person_id, person_name FROM custom_flow_tasks WHERE organization_id = $1 AND run_id = ANY($2::bigint[]) AND status = 'waiting' ORDER BY task_id", [organizationId, runIds]),
    trail ? db.query("SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY event_id DESC) AS n FROM custom_flow_events WHERE organization_id = $1 AND run_id = ANY($2::bigint[])) x WHERE n <= 40 ORDER BY event_id", [organizationId, runIds]) : { rows: [] },
  ]);
  for (const raw of runs) {
    const run = rowToRun(raw);
    const waiting = tasks.rows.filter((t) => String(t.run_id) === String(run.run_id) && Number(t.round) === run.round && Number(t.step_index) === run.current_step);
    const names = waiting.map((t) => t.person_name || "Someone");
    const step = run.steps[run.current_step];
    const hasApprove = run.steps.some((s) => s.action === "approve");
    const events_ = events.rows.filter((e) => String(e.run_id) === String(run.run_id));
    const declined = [...events_].reverse().find((e) => e.kind === "declined" && Number(e.round) === run.round);
    let label;
    let tone;
    if (run.status === "running") { label = names.length && step ? `Waiting for ${list(names)} to ${WORDS[step.action]}` : "In progress"; tone = "wait"; }
    else if (run.status === "completed") { label = hasApprove ? "Approved" : "Done"; tone = "ok"; }
    else if (run.status === "declined") { label = `Declined${declined && declined.actor_name ? ` by ${declined.actor_name}` : ""}`; tone = "bad"; }
    else { label = "Stopped"; tone = "off"; }
    out.set(Number(run.entry_id), {
      runId: run.run_id, status: run.status, label, tone, round: run.round,
      step: run.status === "running" ? run.current_step + 1 : null, steps: run.steps.length, canAnswerStep: step ? step.action : null,
      waitingOn: waiting.map((t) => ({ taskId: Number(t.task_id), type: t.person_type, id: Number(t.person_id), name: t.person_name || "Someone" })),
      note: declined ? declined.note || "" : "",
      locks: run.status === "running" || (run.status === "completed" && hasApprove),
      trail: events_.map((e) => ({ text: trailText(e), at: e.created_at, kind: e.kind })),
    });
  }
  return out;
}

const summaryOf = async (db, organizationId, entryId) => (await statusFor(db, organizationId, [entryId], { trail: false })).get(Number(entryId)) || null;

// Whether this answer can't be changed by the person who filled it in (waiting for approval, or approved).
async function lockMessage(db, organizationId, entryId) {
  if (!(await offered(db, organizationId))) return null;
  const { rows } = await db.query("SELECT status, steps FROM custom_flow_runs WHERE organization_id = $1 AND entry_id = $2", [organizationId, entryId]);
  const run = rows[0];
  if (!run) return null;
  if (run.status === "running") return "This is waiting for approval, so it can't be changed right now.";
  if (run.status === "completed" && (run.steps || []).some((s) => s.action === "approve")) return "This was approved, so it can't be changed.";
  return null;
}

// What shows in the pop-up for one task: the form, who sent it and the answers (never more than the form
// itself lets that person read), what is asked and what has happened so far.
async function view(db, { organizationId, person, taskId }) {
  const id = toId(taskId);
  if (!id) return refuse(404, "That isn't waiting for you.");
  const { rows } = await db.query(
    `SELECT t.task_id, t.status AS task_status, t.step_index, t.round AS task_round, t.acted_at, r.*
       FROM custom_flow_tasks t JOIN custom_flow_runs r ON r.run_id = t.run_id AND r.organization_id = t.organization_id
      WHERE t.task_id = $1 AND t.organization_id = $2 AND t.person_type = $3 AND t.person_id = $4`,
    [id, organizationId, person.type, person.id]
  );
  const row = rows[0];
  if (!row) return refuse(404, "That isn't waiting for you.");
  const run = rowToRun(row);
  const cf = require("./customForms");
  const info = await context(db, run);
  if (!info.section || !info.student) return refuse(404, "That form no longer exists.");
  if (!(await stillValid(db, run, person))) return refuse(403, "You can't open this any more. Ask the school.");
  if (info.section.protected && person.type === "staff" && !(await isBuilderUser(db, organizationId, person.id))) return refuse(403, "You can't read this form's answers any more. Ask the school.");
  const { rows: [entry] } = await db.query("SELECT data, created_at, updated_at FROM custom_section_entries WHERE organization_id = $1 AND entry_id = $2", [organizationId, run.entry_id]);
  if (!entry) return refuse(404, "That answer no longer exists.");
  const data = entry.data || {};
  const byId = new Map(info.section.fields.map((field) => [field.id, field]));
  const fields = info.section.fields
    .filter((field) => !field.retired && cf.FIELD_TYPES[field.type] && cf.FIELD_TYPES[field.type].input !== false && cf.isVisible(field, data, byId))
    .map((field) => ({ label: field.label, text: cf.display(field, data[field.id]) }))
    .filter((item) => String(item.text || "").trim());
  const step = run.steps[Number(row.step_index)] || {};
  const status = (await statusFor(db, organizationId, [run.entry_id])).get(Number(run.entry_id));
  const waiting = row.task_status === "waiting" && run.status === "running" && run.current_step === Number(row.step_index) && Number(row.task_round) === run.round;
  return {
    ok: true,
    task: { id, action: step.action, message: step.message || "", waiting, answered: row.task_status === "done", step: Number(row.step_index) + 1, steps: run.steps.length },
    form: { id: info.section.id, name: info.section.name, icon: info.section.icon },
    student: { id: info.student.id, name: info.student.name, className: info.student.className },
    sentBy: run.filler_name || "", sentAt: run.started_at,
    fields, status,
  };
}

// What is waiting for a person (newest asked last), or what they answered lately.
async function waitingFor(db, organizationId, person, { studentId = null, bucket = "new" } = {}) {
  if (!(await offered(db, organizationId))) return [];
  const done = bucket === "old";
  const { rows } = await db.query(
    `SELECT t.task_id, t.step_index, t.created_at, t.acted_at, r.run_id, r.entry_id, r.student_id, r.steps, r.filler_name, r.status AS run_status, cs.section_id, cs.name AS form_name, cs.icon,
            s.first_name, s.last_name
       FROM custom_flow_tasks t
       JOIN custom_flow_runs r ON r.run_id = t.run_id AND r.organization_id = t.organization_id
       JOIN custom_sections cs ON cs.section_id = r.section_id AND cs.organization_id = r.organization_id
       JOIN students s ON s.student_id = r.student_id AND s.organization_id = r.organization_id
      WHERE t.organization_id = $1 AND t.person_type = $2 AND t.person_id = $3 AND ($4::int IS NULL OR r.student_id = $4)
        AND ${done ? "t.status = 'done'" : "t.status = 'waiting' AND r.status = 'running' AND r.current_step = t.step_index AND r.round = t.round"}
      ORDER BY ${done ? "t.acted_at DESC" : "t.created_at"} LIMIT ${done ? 30 : 50}`,
    [organizationId, person.type, person.id, studentId]
  );
  return rows.map((row) => {
    const step = (row.steps || [])[Number(row.step_index)] || {};
    return {
      taskId: Number(row.task_id), formId: Number(row.section_id), formName: row.form_name, icon: row.icon || null, studentId: Number(row.student_id), studentName: nameOf(row),
      action: step.action || "approve", sentBy: row.filler_name || "", since: row.created_at, answeredAt: row.acted_at, runStatus: row.run_status,
    };
  });
}

// ── For the form's owner: stuck steps ────────────────────────────────────────────────────────
async function openRun(db, organizationId, runId) {
  const { rows } = await db.query("SELECT * FROM custom_flow_runs WHERE organization_id = $1 AND run_id = $2", [organizationId, toId(runId) || 0]);
  return rows[0] ? rowToRun(rows[0]) : null;
}

async function reassign(db, { organizationId, actor, runId, toUserId, reason, siteUrl = "" }) {
  const run = await openRun(db, organizationId, runId);
  if (!run) return refuse(404, "That answer no longer exists.");
  const step = run.steps[run.current_step];
  if (run.status !== "running" || !step || step.action === "tell") return refuse(409, "There is no step waiting to move.");
  const why = clip(reason, 400);
  if (why.length < 3) return refuse(400, "Say why you are moving it, so the trail explains it.");
  const info = await context(db, run, { siteUrl });
  const [person] = await peopleFor(db, run, { who: { kind: "person", userId: toId(toUserId) } });
  if (!person) return refuse(400, "Choose someone who is still a member of your staff.");
  if (step.action === "approve" && isFiller(run, person)) return refuse(400, "The person who sent it can't approve it.");
  if (info.section && info.section.protected && !(await isBuilderUser(db, organizationId, person.id))) return refuse(400, "This form is protected. Choose a person who builds forms.");
  const { rows: guard } = await db.query("UPDATE custom_flow_runs SET rev = rev + 1, updated_at = NOW() WHERE run_id = $1 AND current_step = $2 AND round = $3 AND status = 'running' AND rev = $4 RETURNING rev", [run.run_id, run.current_step, run.round, run.rev]);
  if (!guard[0]) return refuse(409, "It just moved on. Look again.");
  await db.query("UPDATE custom_flow_tasks SET status = 'closed', acted_at = NOW() WHERE run_id = $1 AND round = $2 AND step_index = $3 AND status = 'waiting'", [run.run_id, run.round, run.current_step]);
  const { rows: made } = await db.query(
    `INSERT INTO custom_flow_tasks (organization_id, run_id, round, step_index, person_type, person_id, person_name) VALUES ($1, $2, $3, $4, 'staff', $5, $6)
     ON CONFLICT (run_id, round, step_index, person_type, person_id) DO UPDATE SET status = 'waiting', created_at = NOW(), acted_at = NULL, reminded_at = NULL RETURNING task_id`,
    [organizationId, run.run_id, run.round, run.current_step, person.id, person.name]
  );
  await event(db, run, "reassigned", { stepIndex: run.current_step, actor, personName: person.name, note: why });
  await logActivity(db, run, info, actor, "Moved", `Moved the waiting step of ${info.section ? info.section.name : "a form"} for ${info.student ? info.student.name : "a student"} to ${person.name}: ${why}`);
  await tell(db, run, info, [person], { kind: "ask", step, tasks: new Map([[`staff:${person.id}`, Number(made[0].task_id)]]) });
  return { ok: true, summary: await summaryOf(db, organizationId, run.entry_id) };
}

async function skipStep(db, { organizationId, actor, runId, reason, siteUrl = "" }) {
  const run = await openRun(db, organizationId, runId);
  if (!run) return refuse(404, "That answer no longer exists.");
  if (run.status !== "running") return refuse(409, "There is no step waiting to skip.");
  const why = clip(reason, 400);
  if (why.length < 3) return refuse(400, "Say why you are skipping it, so the trail explains it.");
  const info = await context(db, run, { siteUrl });
  const next = await advanceFrom(db, run, run.current_step, run.rev);
  if (next === null) return refuse(409, "It just moved on. Look again.");
  await db.query("UPDATE custom_flow_tasks SET status = 'closed', acted_at = NOW() WHERE run_id = $1 AND round = $2 AND step_index = $3 AND status = 'waiting'", [run.run_id, run.round, run.current_step]);
  await event(db, run, "skipped", { stepIndex: run.current_step, actor, note: why });
  await logActivity(db, run, info, actor, "Skipped", `Skipped step ${run.current_step + 1} of ${info.section ? info.section.name : "a form"} for ${info.student ? info.student.name : "a student"}: ${why}`);
  await enterStep(db, { ...run, current_step: next.step, rev: next.rev }, next.step, { siteUrl });
  return { ok: true, summary: await summaryOf(db, organizationId, run.entry_id) };
}

async function startOver(db, { organizationId, actor, runId, reason = "", siteUrl = "" }) {
  const run = await openRun(db, organizationId, runId);
  if (!run) return refuse(404, "That answer no longer exists.");
  const section = await require("./customForms").getSection(db, organizationId, run.section_id);
  const steps = section && section.flow && section.flow.steps.length ? section.flow.steps : run.steps;
  const result = await restart(db, run, { section, actor, siteUrl, reason: clip(reason, 400) || "Started over", steps });
  return result ? { ok: true, summary: result } : refuse(409, "It just changed. Look again.");
}

// ── On its own ───────────────────────────────────────────────────────────────────────────────
// Hourly: one reminder for each step still waiting after the form's reminder days, and a look for runs a
// restart or a crash left between two steps.
async function runReminders(db, { siteUrl = process.env.BASE_URL_PRODUCTION || process.env.BASE_URL || "" } = {}) {
  if (!(await ready(db))) return { reminders: 0, resumed: 0 };
  let reminders = 0;
  const { rows } = await db.query(
    `SELECT t.task_id, t.person_type, t.person_id, r.organization_id FROM custom_flow_tasks t
       JOIN custom_flow_runs r ON r.run_id = t.run_id AND r.organization_id = t.organization_id
      WHERE t.status = 'waiting' AND t.reminded_at IS NULL AND r.status = 'running' AND r.current_step = t.step_index AND r.round = t.round
        AND t.created_at <= NOW() - make_interval(days => r.remind_days)
      ORDER BY t.task_id LIMIT 200`
  );
  for (const due of rows) {
    if (!featureOn(due.organization_id)) continue;
    const { rows: claimed } = await db.query(
      `UPDATE custom_flow_tasks t SET reminded_at = NOW() FROM custom_flow_runs r
        WHERE t.task_id = $1 AND t.status = 'waiting' AND t.reminded_at IS NULL AND r.run_id = t.run_id AND r.status = 'running' AND r.current_step = t.step_index AND r.round = t.round
        RETURNING t.person_type, t.person_id, t.person_name, r.*, t.task_id AS the_task, t.step_index AS the_step`,
      [due.task_id]
    );
    if (!claimed[0]) continue;
    const run = rowToRun(claimed[0]);
    const step = run.steps[Number(claimed[0].the_step)];
    const person = await personOf(db, run, claimed[0].person_type, Number(claimed[0].person_id));
    if (!person || !step) continue;
    const info = await context(db, run, { siteUrl });
    await tell(db, run, info, [person], { kind: "remind", step, tasks: new Map([[`${person.type}:${person.id}`, Number(claimed[0].the_task)]]) });
    await event(db, run, "reminded", { stepIndex: Number(claimed[0].the_step), personName: person.name });
    reminders += 1;
  }
  return { reminders, resumed: await reconcile(db, { siteUrl }) };
}

// Runs whose current step was never started (the server stopped between two statements) carry on.
async function reconcile(db, { siteUrl = "" } = {}) {
  const { rows } = await db.query(
    `SELECT r.* FROM custom_flow_runs r
      WHERE r.status = 'running' AND r.updated_at < NOW() - INTERVAL '10 minutes'
        AND NOT EXISTS (SELECT 1 FROM custom_flow_tasks t WHERE t.run_id = r.run_id AND t.round = r.round AND t.step_index = r.current_step AND t.status = 'waiting')
      ORDER BY r.run_id LIMIT 100`
  );
  let resumed = 0;
  for (const raw of rows) {
    if (!featureOn(raw.organization_id)) continue;
    const run = rowToRun(raw);
    await db.query("UPDATE custom_flow_runs SET updated_at = NOW() WHERE run_id = $1", [run.run_id]);
    await enterStep(db, run, run.current_step, { siteUrl }).then(() => { resumed += 1; }).catch((error) => console.error("[Form approvals] resume:", error.message));
  }
  return resumed;
}

// An answer or a whole form taken away takes its steps with it.
async function afterDelete(db, organizationId, entryId) {
  if (!(await ready(db))) return;
  const { rows } = await db.query("DELETE FROM custom_flow_runs WHERE organization_id = $1 AND entry_id = $2 RETURNING run_id", [organizationId, entryId]);
  if (rows.length) await dropRuns(db, organizationId, rows.map((r) => r.run_id));
}
async function afterSectionDelete(db, organizationId, sectionId) {
  if (!(await ready(db))) return;
  const { rows } = await db.query("DELETE FROM custom_flow_runs WHERE organization_id = $1 AND section_id = $2 RETURNING run_id", [organizationId, sectionId]);
  if (rows.length) await dropRuns(db, organizationId, rows.map((r) => r.run_id));
}
async function dropRuns(db, organizationId, runIds) {
  await db.query("DELETE FROM custom_flow_tasks WHERE organization_id = $1 AND run_id = ANY($2::bigint[])", [organizationId, runIds]);
  await db.query("DELETE FROM custom_flow_events WHERE organization_id = $1 AND run_id = ANY($2::bigint[])", [organizationId, runIds]);
}

// The staff a builder may choose from (and the roles), for the editor's "Who" lists.
async function choices(db, organizationId) {
  const [staff, roles] = await Promise.all([
    db.query(`SELECT u.user_id, u.first_name, u.last_name, u.account_type::text AS role FROM users u WHERE ${ACTIVE_STAFF} ORDER BY LOWER(u.first_name), LOWER(u.last_name) LIMIT 500`, [organizationId, STAFF_TYPES]),
    db.query("SELECT role_id, name FROM school_roles WHERE organization_id = $1 AND archived_at IS NULL ORDER BY LOWER(name)", [organizationId]).catch(() => ({ rows: [] })),
  ]);
  return {
    staff: staff.rows.map((row) => ({ id: Number(row.user_id), name: nameOf(row) || "Staff", role: row.role })),
    roles: roles.rows.map((row) => ({ id: Number(row.role_id), name: row.name })),
  };
}

module.exports = {
  FEATURE, MAX_STEPS, ACTIONS, KINDS, ROLES, REMIND_DEFAULT,
  featureOn, ready, offered, cleanFlow, flowOf, validate, isBuilderUser,
  afterSave, act, view, waitingFor, statusFor, summaryOf, lockMessage,
  reassign, skipStep, startOver, runReminders, reconcile, afterDelete, afterSectionDelete, choices, trailText,
  _peopleFor: peopleFor, _enterStep: enterStep,
};
