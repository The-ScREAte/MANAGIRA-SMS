// Shared "Notify Guardians" endpoint used by the Report page, Transcript
// page, Transportation, and Announcements & Events. One button per page
// context opens the same modal (public/js/guardianBroadcast.js); this file
// resolves WHO receives it and WHAT the default message says (server-side,
// so every page agrees), verifies the sender's password, then sends.
const db = require("../config/db");
const bcrypt = require("../utils/passwordHashing");
const { getMessagingChannelStatus, sendGuardianMessages, textTooLongMessage } = require("../utils/guardianMessaging");
const { toInternationalPhone } = require("../utils/phoneNumber");
const { createShortLink } = require("../utils/shortLink");
const { describeSend } = require("../utils/sendSummary");
const { ensureReportPdfLink, ensureReportPdfLinks, layoutTitleFor } = require("../utils/reportPdf");
const { recordMessageSent, getSentRecipientSet, getSentRecipientMap, recordDeliveryAuditRow, updateDeliveryAuditRowStatus } = require("../utils/messageDeliveryLog");
const { MAILROOM_ALL_ACCESS_KEY, isManagerLikeRole, getUserPermissions } = require("../middleware/permissionMiddleware");
const { ensureStudentContactMethodsSchema } = require("../utils/studentContactMethods");
const { activeStudentSql } = require("../utils/activeStudents");

function safeString(value) {
  return String(value == null ? "" : value).trim();
}

// null = unrestricted mailroom access (org owner/manager-like roles, or an
// employee explicitly granted "all contacts"). An array (possibly empty)
// means the employee is scoped to only the guardians of students in those
// classes — set via the mailroom scope control on Add/Edit Employee.
async function getMailroomAllowedClassIds(req) {
  return getMailroomAllowedClassIdsFor({
    orgId: req.session.organizationId,
    userId: req.session?.user?.user_id || req.session?.userId || null,
    userRole: req.session?.userRole || req.session?.user?.account_type || null,
    accountType: req.session?.accountType || req.session?.user?.account_type || null,
  });
}

// Same rule for a caller identified without a browser session (Mira).
async function getMailroomAllowedClassIdsFor({ orgId, userId, userRole, accountType }) {
  if (isManagerLikeRole(userRole) || isManagerLikeRole(accountType)) return null;
  if (
    String(userRole || "").trim().toLowerCase() === "manager" &&
    String(accountType || "").trim().toLowerCase() === "organization"
  ) {
    return null;
  }

  if (!userId) return [];

  const permissions = await getUserPermissions(db, userId, orgId);
  if (permissions.includes(MAILROOM_ALL_ACCESS_KEY)) return null;

  const result = await db
    .query(`SELECT class_id FROM user_mailroom_classes WHERE user_id = $1`, [userId])
    .catch(() => ({ rows: [] }));
  return result.rows.map((row) => Number(row.class_id));
}

// Same directory the left-hand contact list is built from, keyed by
// "source:id" — used server-side to validate that a send request's
// recipients are real, org-scoped, permission-scoped contacts
// rather than trusting whatever phone/email the client happened to submit.
async function getMailroomContactsMap(orgId, restrictedClassIds) {
  await ensureStudentContactMethodsSchema(db);
  const restrictClause = restrictedClassIds ? "AND s.class_id = ANY($2::int[])" : "";
  const params = restrictedClassIds ? [orgId, restrictedClassIds] : [orgId];
  const joinType = restrictedClassIds ? "JOIN" : "LEFT JOIN";

  const result = await db.query(
    `SELECT DISTINCT gp.guardian_id, 'profile' AS source,
            NULLIF(TRIM(gp.phone), '') AS phone, NULLIF(TRIM(gp.email), '') AS email,
            COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS contact_name
     FROM guardian_profiles gp
     ${joinType} guardian_students gs ON gs.guardian_id = gp.guardian_id
     ${joinType} students s ON s.student_id = gs.student_id AND s.organization_id = $1
     WHERE gp.organization_id = $1 ${restrictClause}

     UNION ALL

     SELECT DISTINCT g.guardian_id, 'legacy' AS source,
            NULLIF(TRIM(g.phone), '') AS phone, NULLIF(TRIM(g.email), '') AS email,
            COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS contact_name
     FROM guardians g
     ${joinType} students s ON s.student_id = g.student_id AND s.organization_id = $1
     WHERE g.organization_id = $1 ${restrictClause}

     UNION ALL

     SELECT DISTINCT scm.contact_method_id AS guardian_id, 'student_contact' AS source,
            CASE WHEN scm.contact_type = 'phone' THEN NULLIF(TRIM(scm.value), '') END AS phone,
            CASE WHEN scm.contact_type = 'email' THEN NULLIF(TRIM(scm.value), '') END AS email,
            COALESCE(NULLIF(TRIM(scm.contact_name), ''), 'Student contact') AS contact_name
     FROM student_contact_methods scm
     JOIN students s ON s.student_id = scm.student_id AND s.organization_id = $1
     WHERE scm.organization_id = $1 ${restrictClause}`,
    params
  );

  const map = new Map();
  (result.rows || []).forEach((row) => {
    map.set(`${row.source}:${row.guardian_id}`, {
      phone: safeString(row.phone),
      email: safeString(row.email),
      contactName: safeString(row.contact_name) || "Guardian",
    });
  });
  return map;
}

// The Mailroom contact directory: one entry per guardian contact, with the
// students (and their classes) they're linked to. The same parent is often
// stored once per child, so rows with the same name, phone and email are
// merged into one contact (keys lists every underlying "source:guardianId").
// null restrictedClassIds = every guardian in the school.
async function loadMailroomDirectory(orgId, restrictedClassIds) {
  await ensureStudentContactMethodsSchema(db);
  const restrictClause = restrictedClassIds ? "AND s.class_id = ANY($2::int[])" : "";
  const params = restrictedClassIds ? [orgId, restrictedClassIds] : [orgId];
  const joinType = restrictedClassIds ? "JOIN" : "LEFT JOIN";

  const result = await db.query(
    `SELECT gp.guardian_id, 'profile' AS source,
            NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), '') AS guardian_name,
            NULLIF(TRIM(gp.phone), '') AS phone,
            NULLIF(TRIM(gp.email), '') AS email,
            NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), '') AS student_name,
            c.class_name
     FROM guardian_profiles gp
     ${joinType} guardian_students gs ON gs.guardian_id = gp.guardian_id
     ${joinType} students s ON s.student_id = gs.student_id AND s.organization_id = $1
     LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = $1
     WHERE gp.organization_id = $1
       AND (TRIM(COALESCE(gp.phone, '')) <> '' OR TRIM(COALESCE(gp.email, '')) <> '')
       ${restrictClause}

     UNION ALL

     SELECT g.guardian_id, 'legacy' AS source,
            NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), '') AS guardian_name,
            NULLIF(TRIM(g.phone), '') AS phone,
            NULLIF(TRIM(g.email), '') AS email,
            NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), '') AS student_name,
            c.class_name
     FROM guardians g
     ${joinType} students s ON s.student_id = g.student_id AND s.organization_id = $1
     LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = $1
     WHERE g.organization_id = $1
       AND (TRIM(COALESCE(g.phone, '')) <> '' OR TRIM(COALESCE(g.email, '')) <> '')
       ${restrictClause}

     UNION ALL

     SELECT scm.contact_method_id AS guardian_id, 'student_contact' AS source,
            COALESCE(NULLIF(TRIM(scm.contact_name), ''), 'Student contact') AS guardian_name,
            CASE WHEN scm.contact_type = 'phone' THEN NULLIF(TRIM(scm.value), '') END AS phone,
            CASE WHEN scm.contact_type = 'email' THEN NULLIF(TRIM(scm.value), '') END AS email,
            NULLIF(TRIM(CONCAT(s.first_name, ' ', s.last_name)), '') AS student_name,
            c.class_name
     FROM student_contact_methods scm
     JOIN students s ON s.student_id = scm.student_id AND s.organization_id = $1
     LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = $1
     WHERE scm.organization_id = $1
       AND TRIM(COALESCE(scm.value, '')) <> ''
       ${restrictClause}`,
    params
  );

  const byPerson = new Map();
  (result.rows || []).forEach((row) => {
    const name = safeString(row.guardian_name) || "Guardian";
    const phone = safeString(row.phone);
    const email = safeString(row.email);
    const mergeKey = `${name.toLowerCase()}|${phone.replace(/\D/g, "")}|${email.toLowerCase()}`;
    if (!byPerson.has(mergeKey)) {
      byPerson.set(mergeKey, { guardianName: name, phone, email, keys: new Set(), students: new Set(), classes: new Set() });
    }
    const contact = byPerson.get(mergeKey);
    contact.keys.add(`${row.source}:${row.guardian_id}`);
    if (row.student_name) contact.students.add(safeString(row.student_name));
    if (row.class_name) contact.classes.add(safeString(row.class_name));
  });

  return [...byPerson.values()]
    .map((contact) => {
      const keys = [...contact.keys].sort();
      const [source, guardianId] = keys[0].split(":");
      return {
        id: keys[0],
        keys,
        guardianId: Number(guardianId),
        source,
        guardianName: contact.guardianName,
        phone: contact.phone,
        email: contact.email,
        studentNames: [...contact.students].sort((a, b) => a.localeCompare(b)),
        classNames: [...contact.classes].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      };
    })
    .sort((a, b) => a.guardianName.localeCompare(b.guardianName) || a.id.localeCompare(b.id));
}

// Mailroom sends need the sender's password. Once it's been entered
// correctly, the server remembers that for a short while (in the session,
// never the password itself), so several sends in a row don't each ask
// again - and the browser never has to store the password.
const MAILROOM_VERIFY_WINDOW_MS = 15 * 60 * 1000;
const MAILROOM_MAX_RECIPIENTS = 10000;
const DUPLICATE_NOTE = "Another contact shares this number, so it got this text once.";

async function confirmMailroomSender(req, password) {
  if (password) {
    const ok = await verifyActorPassword(req, password);
    if (ok && req.session) req.session.mailroomVerifiedUntil = Date.now() + MAILROOM_VERIFY_WINDOW_MS;
    return { ok, message: ok ? "" : "Incorrect password." };
  }
  if (req.session && Number(req.session.mailroomVerifiedUntil) > Date.now()) return { ok: true };
  return { ok: false, needsPassword: true, message: "Enter your password to confirm." };
}

// Builds a recipient list straight from the "edit contacts" panel in the
// Send Report modal (studentId -> [values]), instead of the DB-resolved
// guardian rows — lets a school correct a wrong/missing number or email
// for one send without editing the guardian's saved record.
// A student has a few parents and relatives; more than this in one send is abuse, not correction.
const MAX_CONTACTS_PER_STUDENT = 6;
// The most one report send reaches on one channel.
const MAX_REPORT_RECIPIENTS = 1500;
const reportSendsRunning = new Set();

function buildOverrideRecipients(overrides, studentMetaById, fieldName) {
  const list = [];
  Object.entries(overrides || {}).forEach(([studentId, values]) => {
    // Only the students of this send (their cards, their class): a made-up or other class's or
    // school's student number never adds a recipient.
    if (!Object.prototype.hasOwnProperty.call(studentMetaById || {}, String(studentId))) return;
    const meta = studentMetaById[String(studentId)] || {};
    (Array.isArray(values) ? values : []).slice(0, MAX_CONTACTS_PER_STUDENT).forEach((entry) => {
      const raw = entry && typeof entry === "object" ? entry.value : entry;
      const value = safeString(raw);
      if (!value) return;
      const contactName = safeString(entry && typeof entry === "object" ? entry.contactName : "");
      list.push({
        [fieldName]: value,
        studentId: Number(studentId),
        studentName: meta.studentName || "your child",
        className: meta.className || "",
        term: meta.term || "",
        shortLink: meta.shortLink || "",
        guardianName: contactName || "Guardian",
        guardianTitleLastName: contactName || "Guardian",
      });
    });
  });
  return list;
}

// How many guardians each way of sending reaches (same rules as a send: usable numbers, shared ones once).
async function reachFor(dbClient, req, orgId, recipients) {
  const country = (await dbClient.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [orgId]).catch(() => ({ rows: [] }))).rows[0]?.organization_country;
  const emails = new Set();
  const phones = new Set();
  let badPhones = 0;
  let noPhone = 0;
  let noEmail = 0;
  let sharedPhones = 0;
  let sharedEmails = 0;
  recipients.forEach((r) => {
    const email = safeString(r.email).toLowerCase();
    if (!email) noEmail += 1;
    else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (emails.has(email)) sharedEmails += 1; else emails.add(email);
    }
    const phone = safeString(r.phone);
    if (!phone) noPhone += 1;
    else {
      const intl = toInternationalPhone(phone, country);
      if (!intl) badPhones += 1;
      else if (phones.has(intl)) sharedPhones += 1;
      else phones.add(intl);
    }
  });
  let canSetUp = false;
  try {
    const { PERMISSIONS, userHasPermission, sessionActor } = require("../middleware/permissionMiddleware");
    canSetUp = Boolean(await userHasPermission(dbClient, sessionActor(req), PERMISSIONS.SETTINGS_INTEGRATIONS));
  } catch (_) { /* leaves the hint off */ }
  return { guardians: recipients.length, email: emails.size, phone: phones.size, unusablePhones: badPhones, noPhone, noEmail, sharedPhones, sharedEmails, canSetUp };
}

function baseUrlFromRequest(req) {
  const host = safeString(req.get("host"));
  const protocol = safeString(req.protocol) || "https";
  return `${protocol}://${host}`;
}

// The signed-in person's OWN password (utils/confirmOwnPassword.js): a member of staff can't confirm
// with the school's password, and wrong tries wait.
async function verifyActorPassword(req, password) {
  try {
    await require("../utils/confirmOwnPassword").confirmOwnPassword(req, password, { purpose: "send messages to families" });
    return true;
  } catch (error) {
    if (error && error.status === 429) throw error;
    return false;
  }
}

async function getSchoolName(dbClient, organizationId) {
  const row = (
    await dbClient.query("SELECT organization_name FROM organizations WHERE organization_id = $1 LIMIT 1", [organizationId])
  ).rows[0];
  return safeString(row?.organization_name) || "Your School";
}

// One row per guardian for a student. guardianTitleLastName falls back to
// the guardian's full name — this codebase doesn't store an honorific/
// gender field, so "Mr./Mrs. Lastname" can't be reliably generated.
async function getGuardiansForStudent(dbClient, organizationId, studentId) {
  await ensureStudentContactMethodsSchema(dbClient);
  const result = await dbClient.query(
    `SELECT DISTINCT ON (COALESCE(phone, '') || '|' || COALESCE(email, '')) guardian_name, contact_name, phone, email, student_name
     FROM (
       SELECT COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS guardian_name,
              COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS contact_name,
              NULLIF(TRIM(gp.phone), '') AS phone,
              NULLIF(TRIM(gp.email), '') AS email,
              TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name
       FROM guardian_students gs
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $2
       JOIN students s ON s.student_id = gs.student_id
       WHERE gs.student_id = $1

       UNION ALL

       SELECT COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS guardian_name,
              COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS contact_name,
              NULLIF(TRIM(g.phone), '') AS phone, NULLIF(TRIM(g.email), '') AS email, TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name
       FROM guardians g
       JOIN students s ON s.student_id = g.student_id
       WHERE g.student_id = $1 AND g.organization_id = $2

       UNION ALL

       SELECT COALESCE(NULLIF(TRIM(scm.contact_name), ''), 'Student contact') AS guardian_name,
              COALESCE(NULLIF(TRIM(scm.contact_name), ''), 'Student contact') AS contact_name,
              CASE WHEN scm.contact_type = 'phone' THEN NULLIF(TRIM(scm.value), '') END AS phone,
              CASE WHEN scm.contact_type = 'email' THEN NULLIF(TRIM(scm.value), '') END AS email,
              TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name
       FROM student_contact_methods scm
       JOIN students s ON s.student_id = scm.student_id
       WHERE scm.student_id = $1
         AND scm.organization_id = $2
     ) contacts
     WHERE phone IS NOT NULL OR email IS NOT NULL`,
    [studentId, organizationId]
  ).catch(() => ({ rows: [] }));

  return result.rows.map((row) => ({
    phone: safeString(row.phone),
    email: safeString(row.email),
    guardianName: safeString(row.contact_name || row.guardian_name) || "Guardian",
    guardianTitleLastName: safeString(row.contact_name || row.guardian_name) || "Guardian",
    studentName: safeString(row.student_name) || "your child",
  }));
}

async function getGuardiansForClass(dbClient, organizationId, classId) {
  const result = await dbClient.query(
    `SELECT DISTINCT ON (phone) guardian_name, phone, student_name
     FROM (
       SELECT COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS guardian_name,
              gp.phone AS phone,
              TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name
       FROM students s
       JOIN guardian_students gs ON gs.student_id = s.student_id
       JOIN guardian_profiles gp ON gp.guardian_id = gs.guardian_id AND gp.organization_id = $2
       WHERE s.class_id = $1 AND s.organization_id = $2 AND ${activeStudentSql("s")} AND gp.phone IS NOT NULL AND TRIM(gp.phone) <> ''

       UNION ALL

       SELECT COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS guardian_name, g.phone AS phone, TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name
       FROM students s
       JOIN guardians g ON g.student_id = s.student_id
       WHERE s.class_id = $1 AND s.organization_id = $2 AND ${activeStudentSql("s")} AND g.organization_id = $2 AND g.phone IS NOT NULL AND TRIM(g.phone) <> ''
     ) contacts
     WHERE phone IS NOT NULL AND TRIM(phone) <> ''`,
    [classId, organizationId]
  ).catch(() => ({ rows: [] }));

  return result.rows.map((row) => ({
    phone: safeString(row.phone),
    guardianName: safeString(row.guardian_name) || "Guardian",
    guardianTitleLastName: safeString(row.guardian_name) || "Guardian",
    studentName: safeString(row.student_name) || "your child",
  }));
}

async function getAllGuardianContacts(dbClient, organizationId) {
  const result = await dbClient.query(
    `SELECT DISTINCT ON (phone) guardian_name, phone
     FROM (
       SELECT COALESCE(NULLIF(TRIM(CONCAT(gp.first_name, ' ', gp.last_name)), ''), 'Guardian') AS guardian_name, gp.phone AS phone
       FROM guardian_profiles gp
       WHERE gp.organization_id = $1 AND gp.phone IS NOT NULL AND TRIM(gp.phone) <> ''
         AND EXISTS (SELECT 1 FROM guardian_students gs JOIN students s ON s.student_id = gs.student_id AND s.organization_id = $1
                      WHERE gs.guardian_id = gp.guardian_id AND ${activeStudentSql("s")})

       UNION ALL

       SELECT COALESCE(NULLIF(TRIM(CONCAT(g.first_name, ' ', g.last_name)), ''), 'Guardian') AS guardian_name, g.phone AS phone
       FROM guardians g
       WHERE g.organization_id = $1 AND g.phone IS NOT NULL AND TRIM(g.phone) <> ''
         AND EXISTS (SELECT 1 FROM students s WHERE s.student_id = g.student_id AND s.organization_id = $1 AND ${activeStudentSql("s")})
     ) contacts
     WHERE phone IS NOT NULL AND TRIM(phone) <> ''`,
    [organizationId]
  ).catch(() => ({ rows: [] }));

  return result.rows.map((row) => ({
    phone: safeString(row.phone),
    guardianName: safeString(row.guardian_name) || "Guardian",
    guardianTitleLastName: safeString(row.guardian_name) || "Guardian",
  }));
}

// Which of the chosen students already had this term's report card sent (a message that went out) or
// posted. Read only; counts and a few names, so the Send dialog can ask before sending again.
async function alreadySentFor(dbClient, orgId, body, recipients) {
  const none = { count: 0, names: [], posted: 0 };
  try {
    if (safeString(body.context).toLowerCase() !== "report") return none;
    const classId = Number(body.classId);
    const termId = Number(body.termId);
    const ids = [...new Set((recipients || []).map((r) => Number(r.studentId)).filter(Boolean))];
    if (!ids.length || !classId || !termId) return none;
    const keys = ids.map((id) => `${classId}:${termId}:${id}`);
    // A message that went out through any route: this dialog, the Mail Room's report sends or the older
    // email batch. Each part is read on its own so a missing table never hides the others.
    const soft = (q, a) => dbClient.query(q, a).then((r) => r.rows).catch(() => []);
    const [logged, audited, emailed, posted] = await Promise.all([
      soft(`SELECT DISTINCT context_key FROM guardian_message_log
            WHERE organization_id = $1 AND context = 'report' AND context_key = ANY($2::text[])`, [orgId, keys]),
      soft(`SELECT DISTINCT student_id FROM delivery_audit_history
            WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])
              AND status = 'sent' AND event_name IN ('report_notify_sent','report_whatsapp_sent','report_sms_sent')`, [orgId, classId, termId, ids]),
      soft(`SELECT DISTINCT student_id FROM email_history
            WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[]) AND status = 'sent'`, [orgId, classId, termId, ids]),
      dbClient.query(
        `SELECT COUNT(DISTINCT student_id)::int AS n FROM posted_report_cards
         WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])`,
        [orgId, classId, termId, ids]
      ),
    ]);
    const nameOf = new Map((recipients || []).map((r) => [Number(r.studentId), safeString(r.studentName)]));
    const sentSet = new Set([
      ...logged.map((r) => Number(String(r.context_key).split(":")[2])),
      ...audited.map((r) => Number(r.student_id)),
      ...emailed.map((r) => Number(r.student_id)),
    ].filter((id) => ids.includes(id)));
    const sentIds = [...sentSet];
    const names = sentIds.map((id) => nameOf.get(id) || `Student ${id}`);
    return { count: sentIds.length, names: names.slice(0, 5), posted: posted.rows[0]?.n || 0 };
  } catch (_) {
    return none;
  }
}

async function getGuardiansForSelectedStudents(dbClient, organizationId, studentIds, classId, termId) {
  const ids = (Array.isArray(studentIds) ? studentIds : []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0);
  if (!ids.length) return [];

  const [studentRows, postedRows] = await Promise.all([
    dbClient.query(
      `SELECT s.student_id, s.first_name, s.last_name, c.class_name
       FROM students s
       LEFT JOIN classes c ON c.class_id = s.class_id
       WHERE s.organization_id = $1 AND s.student_id = ANY($2::int[])`,
      [organizationId, ids]
    ),
    dbClient.query(
      `SELECT student_id, pdf_url FROM posted_report_cards
       WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])`,
      [organizationId, classId, termId, ids]
    ),
  ]);

  const classNameByStudent = new Map((studentRows.rows || []).map((r) => [Number(r.student_id), safeString(r.class_name)]));
  const pdfUrlByStudent = new Map((postedRows.rows || []).map((r) => [Number(r.student_id), safeString(r.pdf_url)]));

  const guardianRows = await Promise.all(ids.map((id) => getGuardiansForStudent(dbClient, organizationId, id)));

  const recipients = [];
  ids.forEach((studentId, index) => {
    (guardianRows[index] || []).forEach((g) => {
      recipients.push({
        ...g,
        studentId,
        className: classNameByStudent.get(studentId) || "",
        pdfUrl: pdfUrlByStudent.get(studentId) || "",
      });
    });
  });
  return recipients;
}

// Resolves recipients + a sensible default message for a given context.
// Shared by both /resolve (preview) and /broadcast (actual send), so they
// can never disagree about who "12 guardians of Grade 10A" actually is.
async function resolveContext(dbClient, req, body, { generatePdf = true } = {}) {
  const organizationId = req.session.organizationId;
  const context = safeString(body.context).toLowerCase();
  const schoolName = await getSchoolName(dbClient, organizationId);
  const baseUrl = baseUrlFromRequest(req);

  if (context === "transcript") {
    const studentId = Number(body.contextId || 0);
    if (!studentId) throw new Error("Missing student.");
    const studentRow = (
      await dbClient.query(
        `SELECT s.student_id, s.first_name, s.last_name, c.class_name
         FROM students s LEFT JOIN classes c ON c.class_id = s.class_id
         WHERE s.student_id = $1 AND s.organization_id = $2`,
        [studentId, organizationId]
      )
    ).rows[0];
    if (!studentRow) throw new Error("Student not found.");
    const studentName = `${studentRow.first_name || ""} ${studentRow.last_name || ""}`.trim();

    const recipients = await getGuardiansForStudent(dbClient, organizationId, studentId);

    // A transcript is official only when the school emails it, so the text
    // never carries the document itself: it points the parent to their
    // portal and to the school's email to receive the official copy.
    const schoolEmail = safeString(
      (await dbClient.query("SELECT email FROM organizations WHERE organization_id = $1", [organizationId])).rows[0]?.email
    );
    const portalUrl = `${baseUrl}/account/guardian-login`;
    const defaultMessage = `Hi {{guardianTitleLastName}}, {{studentName}}'s transcript from {{schoolName}} is ready. Get the official copy through your parent portal ${portalUrl} or ${
      schoolEmail ? `by emailing ${schoolEmail}` : "from the school office"
    }.`;

    return {
      recipients,
      recipientDescription: `${recipients.length} guardian${recipients.length === 1 ? "" : "s"} of ${studentName || "this student"}`,
      defaultMessage,
      schoolName,
    };
  }

  if (context === "report") {
    const studentIds = Array.isArray(body.studentIds) ? body.studentIds : String(body.studentIds || "").split(",").filter(Boolean);
    const classId = Number(body.classId || 0);
    const termId = Number(body.termId || 0);
    if (!studentIds.length || !classId || !termId) throw new Error("Missing report selection.");
    // Opening the Send dialog is the moment to start the PDF browser, so the Send itself doesn't wait for it.
    if (!generatePdf) { try { require("../utils/pdfService").prewarm(); } catch (_) {} }
    const numericStudentIds = studentIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0);

    const recipients = await getGuardiansForSelectedStudents(dbClient, organizationId, studentIds, classId, termId);

    const termRow = (await dbClient.query("SELECT term_name FROM terms WHERE term_id = $1 AND organization_id = $2 LIMIT 1", [termId, organizationId])).rows[0];
    const termName = safeString(termRow?.term_name) || `Term ${termId}`;
    recipients.forEach((r) => { r.term = termName; });

    // Built regardless of DB-known guardians, so a manually-added email/
    // phone (via the modal's "edit contacts" panel) for a student with no
    // guardian on file still resolves a name/class/link for its message.
    const studentMetaRows = numericStudentIds.length
      ? await dbClient.query(
          `SELECT s.student_id, TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS student_name, c.class_name
           FROM students s LEFT JOIN classes c ON c.class_id = s.class_id
           WHERE s.organization_id = $1 AND s.student_id = ANY($2::int[])`,
          [organizationId, numericStudentIds]
        )
      : { rows: [] };
    const studentMetaById = {};
    (studentMetaRows.rows || []).forEach((r) => {
      studentMetaById[String(r.student_id)] = { studentName: safeString(r.student_name) || "your child", className: safeString(r.class_name) || "" };
    });
    const shortLinkByStudentId = {};

    // "Posted" = every selected student already has a cached report-card
    // PDF (posted_report_cards). Checked WITHOUT generating anything, so
    // opening the modal (a preview) never kicks off Puppeteer — only an
    // actual Send (generatePdf: true) does that, as the explicit "post"
    // step of the send sequence.
    const distinctStudentIds = [...new Set(recipients.map((r) => r.studentId).filter(Boolean))];
    const alreadyPostedIds = new Set(recipients.filter((r) => r.pdfUrl).map((r) => r.studentId));
    const posted = distinctStudentIds.length > 0 && distinctStudentIds.every((id) => alreadyPostedIds.has(id));

    let postedAt = null;
    if (posted) {
      const postedAtRow = (
        await dbClient.query(
          `SELECT MAX(posted_at) AS posted_at FROM posted_report_cards
           WHERE organization_id = $1 AND class_id = $2 AND term_id = $3 AND student_id = ANY($4::int[])`,
          [organizationId, classId, termId, distinctStudentIds]
        )
      ).rows[0];
      postedAt = postedAtRow?.posted_at || null;
    }

    // Report cards always carry the PDF link. Short-linking an already-
    // cached pdfUrl is cheap (DB insert) and happens on every resolve/send.
    // Generating a MISSING one (Puppeteer + S3) — the actual "post" step —
    // only happens when generatePdf is true (i.e. during an actual Send,
    // not while the modal is just previewing recipients).
    const pdfFailedStudentIds = [];
    const pdfUrlByStudentId = new Map();
    const pdfFailureReasons = {};
    // Several students without a PDF yet: made together from one page load, one at a time, and a
    // student whose card can't be made is reported by name instead of stopping the others.
    if (generatePdf) {
      const missing = [...new Set([...recipients.filter((r) => r.studentId && !r.pdfUrl).map((r) => r.studentId), ...numericStudentIds.filter((id) => !recipients.some((r) => r.studentId === id && r.pdfUrl))])];
      if (missing.length > 1) {
        const batch = await ensureReportPdfLinks(dbClient, req, {
          classId, termId,
          students: missing.map((id) => ({ studentId: id, studentName: (studentMetaById[String(id)] || {}).studentName })),
        });
        batch.urls.forEach((url, id) => pdfUrlByStudentId.set(id, url));
        batch.failed.forEach((reason, id) => { pdfFailureReasons[id] = reason; });
      }
      require("../utils/sendJobs").setStage(req._sendJob, "sending");
    }
    const shortLinkByPdfUrl = new Map();
    for (const recipient of recipients) {
      const studentIdKey = recipient.studentId || null;

      let pdfUrl = recipient.pdfUrl || (studentIdKey ? pdfUrlByStudentId.get(studentIdKey) : "");
      if (!pdfUrl && studentIdKey && generatePdf && !pdfFailureReasons[studentIdKey]) {
        // eslint-disable-next-line no-await-in-loop
        pdfUrl = await ensureReportPdfLink(dbClient, req, {
          studentId: studentIdKey,
          classId,
          termId,
          studentName: recipient.studentName,
        }, pdfFailureReasons);
        pdfUrlByStudentId.set(studentIdKey, pdfUrl);
      }
      if (!pdfUrl) {
        if (generatePdf && studentIdKey && !pdfFailedStudentIds.includes(studentIdKey)) pdfFailedStudentIds.push(studentIdKey);
        continue;
      }

      if (!shortLinkByPdfUrl.has(pdfUrl)) {
        // eslint-disable-next-line no-await-in-loop
        const link = await createShortLink(dbClient, { targetUrl: pdfUrl, organizationId, baseUrl });
        shortLinkByPdfUrl.set(pdfUrl, link);
      }
      recipient.shortLink = shortLinkByPdfUrl.get(pdfUrl);
      if (studentIdKey) shortLinkByStudentId[String(studentIdKey)] = recipient.shortLink;
    }

    // A student can have zero guardians on file (never hit the loop above)
    // but still get a manually-added email/phone via the modal's "edit
    // contacts" panel — make sure their PDF/link exists too when sending.
    if (generatePdf) {
      for (const sid of numericStudentIds) {
        if (shortLinkByStudentId[String(sid)]) continue;
        const meta = studentMetaById[String(sid)] || {};
        // eslint-disable-next-line no-await-in-loop
        let pdfUrl = pdfUrlByStudentId.get(sid) || (pdfFailureReasons[sid] ? "" : await ensureReportPdfLink(dbClient, req, { studentId: sid, classId, termId, studentName: meta.studentName }, pdfFailureReasons));
        if (!pdfUrl) {
          if (!pdfFailedStudentIds.includes(sid)) pdfFailedStudentIds.push(sid);
          continue;
        }
        if (!shortLinkByPdfUrl.has(pdfUrl)) {
          // eslint-disable-next-line no-await-in-loop
          const link = await createShortLink(dbClient, { targetUrl: pdfUrl, organizationId, baseUrl });
          shortLinkByPdfUrl.set(pdfUrl, link);
        }
        shortLinkByStudentId[String(sid)] = shortLinkByPdfUrl.get(pdfUrl);
      }
    }

    // Fallback wording only fires if PDF generation genuinely failed for
    // every recipient (e.g. no session cookie available) — not a normal case.
    // While the dialog is only previewing (generatePdf false) nothing is linked yet for a card that
    // hasn't been posted: the link is made when Send posts it, so the suggested text must carry it.
    // (Without this, a first send went out saying "available on your parent portal" with no link.)
    const anyLinked = recipients.some((r) => r.shortLink) || posted || !generatePdf;
    const defaultMessage = anyLinked
      ? `Hi {{guardianTitleLastName}}, {{schoolName}}: {{studentName}}'s {{className}} report card ({{term}}) is ready. View: {{shortLink}}`
      : `Hi {{guardianTitleLastName}}, {{schoolName}}: {{studentName}}'s {{className}} report card ({{term}}) is ready. This is also available on your parent portal.`;

    Object.keys(studentMetaById).forEach((sid) => {
      studentMetaById[sid].term = termName;
      studentMetaById[sid].shortLink = shortLinkByStudentId[sid] || "";
    });

    return {
      recipients,
      recipientDescription: `${recipients.length} guardian${recipients.length === 1 ? "" : "s"} of ${studentIds.length} selected student${studentIds.length === 1 ? "" : "s"}`,
      defaultMessage,
      schoolName,
      posted,
      postedAt,
      pdfFailedStudentIds,
      pdfFailureReasons,
      layout: await layoutTitleFor(dbClient, organizationId, classId),
      studentMetaById,
    };
  }

  if (context === "transportation") {
    const classId = Number(body.contextId || 0);
    if (!classId) throw new Error("Missing class.");
    const classRow = (await dbClient.query("SELECT class_name FROM classes WHERE class_id = $1 AND organization_id = $2", [classId, organizationId])).rows[0];
    const recipients = await getGuardiansForClass(dbClient, organizationId, classId);

    return {
      recipients,
      recipientDescription: `${recipients.length} guardian${recipients.length === 1 ? "" : "s"} of ${safeString(classRow?.class_name) || "this class"}`,
      defaultMessage: `{{schoolName}}: Transport update for {{studentName}}'s route. Please contact the office for details.`,
      schoolName,
    };
  }

  if (context === "announcement" || context === "event") {
    const id = Number(body.contextId || 0);
    if (!id) throw new Error("Missing item.");
    const isEvent = context === "event";
    const row = (
      await dbClient.query(
        isEvent
          ? "SELECT name AS title, event_date AS date, details, visibility FROM school_events WHERE id = $1 AND organization_id = $2"
          : "SELECT message AS title, NULL AS date, message AS details, visibility FROM announcements WHERE announcement_id = $1 AND organization_id = $2",
        [id, organizationId]
      )
    ).rows[0];
    if (!row) throw new Error("Not found.");
    if (safeString(row.visibility).toLowerCase() === "org") {
      throw new Error("This is internal-only — no guardians to notify.");
    }

    const recipients = await getAllGuardianContacts(dbClient, organizationId);
    // Announcements/events are always sent in full — no truncation — with a
    // fixed "Announcement/Event from {schoolName}:" lead-in, so guardians
    // get the complete text rather than a shortened preview.
    const title = safeString(row.title);
    const dateStr = row.date ? new Date(row.date).toISOString().slice(0, 10) : "";
    const detail = safeString(row.details).replace(/\s+/g, " ");

    const defaultMessage = isEvent
      ? `Event from {{schoolName}}: ${title} on ${dateStr || "TBD"}. ${detail}`
      : `Announcement from {{schoolName}}: ${detail}`;

    return {
      recipients,
      recipientDescription: `${recipients.length} guardian${recipients.length === 1 ? "" : "s"} school-wide`,
      defaultMessage,
      schoolName,
    };
  }

  throw new Error("Unsupported recipient scope.");
}

// Turns what the page sent (contact keys) into this school's own contacts the person may message:
// the phone or email always comes from the database, never from the request, a repeated number or
// address is kept once, and anyone outside the person's mailroom classes is left out.
async function scopeMailroomRecipients(req, orgId, recipients, field) {
  const restrictedClassIds = await getMailroomAllowedClassIds(req);
  const allowedContacts = await getMailroomContactsMap(orgId, restrictedClassIds);
  const normalized = [];
  const seenValues = new Set();
  let skippedOutOfScope = 0;
  let duplicates = 0;
  recipients.forEach((r) => {
    const keys = Array.isArray(r && r.keys) && r.keys.length
      ? r.keys.map(safeString)
      : [`${safeString(r && r.source)}:${safeString(r && r.guardianId)}`];
    const allowed = keys.map((key) => allowedContacts.get(key)).find((contact) => contact && contact[field]);
    const value = allowed ? allowed[field] : "";
    if (!value) {
      skippedOutOfScope += 1;
      return;
    }
    const dedupeKey = field === "email" ? value.toLowerCase() : value.replace(/\D/g, "");
    if (seenValues.has(dedupeKey)) { duplicates += 1; return; }
    seenValues.add(dedupeKey);
    normalized.push({
      phone: field === "phone" ? value : "",
      email: field === "email" ? value : "",
      guardianName: allowed.contactName || "Guardian",
      guardianTitleLastName: allowed.contactName || "Guardian",
      studentName: safeString(r.studentName).slice(0, 120),
    });
  });
  return { normalized, skippedOutOfScope, duplicates, allowedContacts };
}

// Records one "pending" Mailroom history row per recipient and sends in the
// background, flipping each row to sent/failed as it resolves. Shared by the
// Mailroom page and Mira. recipients: [{ phone|email, guardianName,
// guardianTitleLastName, studentName }] already validated and de-duplicated.
async function dispatchMailroomSend({ orgId, actorUserId, actorName, channel, recipients, message, emailSubject }) {
  const batchId = `mailroom-${Date.now()}`;
  const subjectMeta = channel === "email" && emailSubject ? { emailSubject } : {};
  const pendingRows = await Promise.all(
    recipients.map((r) =>
      recordDeliveryAuditRow(db, {
        organizationId: orgId,
        eventDomain: channel,
        eventName: "mailroom_send",
        actorUserId,
        actorName,
        recipient: r.phone || r.email,
        status: "pending",
        batchId,
        metadata: { guardianName: r.guardianName, message, ...subjectMeta },
      })
    )
  );

  const schoolName = await getSchoolName(db, orgId);
  sendGuardianMessages(db, orgId, {
    channel,
    recipients,
    messageTemplate: message,
    schoolName,
    emailSubject,
    onResult: (result, index) => {
      const rowId = pendingRows[index]?.id;
      if (!rowId) return;
      updateDeliveryAuditRowStatus(db, {
        id: rowId,
        status: result.success ? "sent" : "failed",
        metadata: { guardianName: result.guardianName, message, ...subjectMeta, error: result.error || null, ...(result.duplicate ? { note: DUPLICATE_NOTE } : {}) },
      }).catch(() => {});
    },
  }).catch((error) => {
    // The batch never started (e.g. provider not configured) — every row
    // that's still pending gets marked failed instead of hanging.
    console.error("[Mailroom] Send batch failed to start:", error);
    pendingRows.forEach((row) => {
      updateDeliveryAuditRowStatus(db, {
        id: row.id,
        status: "failed",
        metadata: { message, ...subjectMeta, error: error?.message || "Send failed." },
      }).catch(() => {});
    });
  });

  return { batchId, pendingRows };
}

async function getActorName(orgId, actorUserId) {
  if (!actorUserId) return "Unknown";
  const row = (
    await db.query(
      `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
       FROM users WHERE user_id = $1 AND organization_id = $2 LIMIT 1`,
      [actorUserId, orgId]
    )
  ).rows[0];
  return row?.actor_name || "Unknown";
}

module.exports = {
  __reachFor: reachFor,
  __buildOverrideRecipients: buildOverrideRecipients,
  MAX_CONTACTS_PER_STUDENT,
  getGuardiansForStudent,
  getGuardiansForClass,
  getAllGuardianContacts,
  getGuardiansForSelectedStudents,
  loadMailroomDirectory,
  getMailroomContactsMap,
  getMailroomAllowedClassIdsFor,
  dispatchMailroomSend,
  getActorName,
  getSchoolName,

  // Org-wide directory for the Mailroom page — every guardian with a phone
  // and/or email on file, grouped by guardian so one row shows both,
  // together with the student(s) they're linked to.
  mailroomDirectory: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      // null = unrestricted (every guardian org-wide); an array (possibly
      // empty) means the employee's mailroom access is scoped to specific
      // classes only.
      const restrictedClassIds = await getMailroomAllowedClassIds(req);
      const contacts = await loadMailroomDirectory(orgId, restrictedClassIds);
      return res.json({ success: true, contacts, restricted: restrictedClassIds !== null });
    } catch (error) {
      console.error("[Mailroom] Unable to load contacts:", error?.message || error);
      return res.status(500).json({ success: false, message: "Unable to load contacts." });
    }
  },

  mailroomDeleteStudentContact: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      await ensureStudentContactMethodsSchema(db);
      const ids = [...new Set(
        (Array.isArray(req.body?.contactMethodIds) ? req.body.contactMethodIds : [])
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      )].slice(0, 30);
      if (!ids.length) {
        return res.status(400).json({ success: false, message: "Select a saved student contact to delete." });
      }

      const restrictedClassIds = await getMailroomAllowedClassIds(req);
      const params = [ids, orgId];
      let scopeClause = "";
      if (restrictedClassIds !== null) {
        params.push(restrictedClassIds);
        scopeClause = `AND s.class_id = ANY($3::int[])`;
      }

      const result = await db.query(
        `DELETE FROM student_contact_methods scm
         USING students s
         WHERE scm.student_id = s.student_id
           AND scm.contact_method_id = ANY($1::int[])
           AND scm.organization_id = $2
           AND s.organization_id = $2
           ${scopeClause}
           AND cardinality($1::int[]) = (
             SELECT COUNT(*)
             FROM student_contact_methods authorized_contact
             JOIN students authorized_student ON authorized_student.student_id = authorized_contact.student_id
             WHERE authorized_contact.contact_method_id = ANY($1::int[])
               AND authorized_contact.organization_id = $2
               AND authorized_student.organization_id = $2
               ${restrictedClassIds !== null ? "AND authorized_student.class_id = ANY($3::int[])" : ""}
           )
         RETURNING scm.contact_method_id`,
        params
      );
      if (!result.rowCount) {
        return res.status(404).json({ success: false, message: "That saved student contact was not found or is outside your Mailroom access." });
      }

      return res.json({
        success: true,
        deleted: result.rowCount,
        message: `Permanently deleted ${result.rowCount} saved contact${result.rowCount === 1 ? "" : "s"}.`,
      });
    } catch (error) {
      console.error("[Mailroom] Unable to delete student contact:", error?.message || error);
      return res.status(500).json({ success: false, message: "Unable to delete the saved contact." });
    }
  },

  // Ad-hoc send to any selection of guardian contacts, not tied to a
  // class/term/student context — password-gated like every other send in
  // this app, logged to the same delivery_audit_history table so it shows
  // up alongside report/transcript sends without needing a second history UI.
  mailroomSend: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const channel = safeString(req.body?.channel).toLowerCase();
      const message = safeString(req.body?.message);
      const password = safeString(req.body?.password);
      const emailSubject = safeString(req.body?.emailSubject).slice(0, 150);
      const recipients = Array.isArray(req.body?.recipients) ? req.body.recipients.filter((r) => r && typeof r === "object") : [];

      if (!["sms", "whatsapp", "email"].includes(channel)) {
        return res.status(400).json({ success: false, message: "Invalid channel." });
      }
      if (!message) return res.status(400).json({ success: false, message: "Message is required." });
      if (!recipients.length) return res.status(400).json({ success: false, message: "Select at least one recipient." });
      if (recipients.length > MAILROOM_MAX_RECIPIENTS) {
        return res.status(400).json({ success: false, message: `Select at most ${MAILROOM_MAX_RECIPIENTS.toLocaleString("en-US")} recipients at a time.` });
      }

      if (channel === "sms") {
        const tooLong = textTooLongMessage(message);
        if (tooLong) return res.status(400).json({ success: false, message: tooLong });
      }

      const confirmation = await confirmMailroomSender(req, password);
      if (!confirmation.ok) {
        return res.status(401).json({ success: false, needsPassword: Boolean(confirmation.needsPassword), message: confirmation.message });
      }

      const channelStatus = await getMessagingChannelStatus(db, orgId);
      if (!channelStatus[channel]?.ready) {
        return res.status(400).json({ success: false, message: `${channel === "sms" ? "Text messages are" : "WhatsApp is"} not set up for this school yet. A manager can turn them on in Management Tools > Products & integrations.` });
      }

      // Never trust a client-submitted phone/email directly: every recipient is checked against
      // this employee's own (permission-scoped) guardian directory and the DB's contact value is
      // what gets used. This is what makes the mailroom class-scope restriction enforceable.
      const field = channel === "email" ? "email" : "phone";
      const scoped = await scopeMailroomRecipients(req, orgId, recipients, field);
      const normalizedRecipients = scoped.normalized;
      const skippedOutOfScope = scoped.skippedOutOfScope;
      const sharedContacts = scoped.duplicates;

      if (!normalizedRecipients.length) {
        return res.status(400).json({
          success: false,
          message: "None of the selected recipients are within your mailroom access.",
        });
      }

      // Numbers that can't receive a text are recorded as failed in History with the reason; say how
      // many up front so staff aren't surprised.
      let unusableNumbers = 0;
      if (channel !== "email") {
        const country = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [orgId])).rows[0]?.organization_country;
        unusableNumbers = normalizedRecipients.filter((r) => !toInternationalPhone(r.phone, country)).length;
      }

      // Provider round trips are the slow part, so each recipient gets a
      // "pending" history row and the response goes back immediately; the
      // page polls history for the flip to sent/failed.
      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
      const actorName = await getActorName(orgId, actorUserId);
      const { batchId, pendingRows } = await dispatchMailroomSend({
        orgId,
        actorUserId,
        actorName,
        channel,
        recipients: normalizedRecipients,
        message,
        emailSubject,
      });

      const skippedNote = skippedOutOfScope
        ? ` (${skippedOutOfScope} recipient${skippedOutOfScope === 1 ? "" : "s"} outside your mailroom access were skipped.)`
        : "";

      return res.json({
        success: true,
        pending: true,
        batchId,
        skippedOutOfScope,
        sharedContacts,
        verifiedForMinutes: MAILROOM_VERIFY_WINDOW_MS / 60000,
        rows: pendingRows.map((row, i) => ({
          id: row.id,
          recipient: normalizedRecipients[i].phone || normalizedRecipients[i].email,
          guardianName: normalizedRecipients[i].guardianName,
          channel,
          status: "pending",
        })),
        unusableNumbers,
        message: `Sending to ${normalizedRecipients.length} recipient${normalizedRecipients.length === 1 ? "" : "s"}...${unusableNumbers ? ` ${unusableNumbers} ${unusableNumbers === 1 ? "has a number that can't" : "have numbers that can't"} receive texts.` : ""}${skippedNote}`,
      });
    } catch (error) {
      if (!res.headersSent) {
        return res.status(500).json({ success: false, message: error?.message || "Unable to send." });
      }
    }
  },

  // Sends failed messages again, in place (each history row flips back to pending, then to
  // sent/failed) rather than creating duplicates. One call takes a single row (`id`) or every
  // failed row of one send (`batchId`). A row is claimed in one statement (failed -> pending), so
  // a double tap or two people pressing it at once can never text a parent twice.
  mailroomResend: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const id = Number(req.body?.id);
      const batchId = safeString(req.body?.batchId).slice(0, 80);
      const password = safeString(req.body?.password);
      if (!id && !batchId) return res.status(400).json({ success: false, message: "Missing message id." });

      const confirmation = await confirmMailroomSender(req, password);
      if (!confirmation.ok) {
        return res.status(401).json({ success: false, needsPassword: Boolean(confirmation.needsPassword), message: confirmation.message });
      }

      // Someone limited to some classes only sees, and so only resends, what they sent themselves.
      const restricted = (await getMailroomAllowedClassIds(req)) !== null;
      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
      const params = [orgId, restricted ? actorUserId || -1 : null];
      let which;
      if (id) { params.push(id); which = "AND id = $3"; } else { params.push(batchId); which = "AND batch_id = $3"; }
      const found = (
        await db.query(
          `SELECT id, event_domain, recipient_emails, metadata, status FROM delivery_audit_history
           WHERE organization_id = $1 AND event_name = 'mailroom_send'
             AND ($2::int IS NULL OR actor_user_id = $2) ${which}
           ORDER BY id LIMIT 2000`,
          params
        )
      ).rows;
      if (!found.length) return res.status(404).json({ success: false, message: "Message not found." });

      const failed = found.filter((row) => safeString(row.status).toLowerCase() === "failed");
      if (!failed.length) {
        const pending = found.some((row) => safeString(row.status).toLowerCase() === "pending");
        return res.status(409).json({ success: false, message: pending ? "These messages are still sending." : "Nothing here needs sending again." });
      }

      // A channel that was switched off since can't be tried again: say so before changing anything.
      const channelStatus = await getMessagingChannelStatus(db, orgId);
      const channels = [...new Set(failed.map((row) => safeString(row.event_domain)))];
      const off = channels.find((c) => !["sms", "whatsapp", "email"].includes(c) || !channelStatus[c]?.ready);
      if (off) {
        return res.status(400).json({ success: false, message: `${off === "sms" ? "Text messages are" : off === "whatsapp" ? "WhatsApp is" : "This channel is"} not set up for this school any more, so these can't be sent again.` });
      }

      const claimed = (
        await db.query(
          `UPDATE delivery_audit_history SET status = 'pending', updated_at = NOW()
           WHERE id = ANY($1::int[]) AND organization_id = $2 AND status = 'failed'
           RETURNING id, event_domain, recipient_emails, metadata`,
          [failed.map((row) => row.id), orgId]
        )
      ).rows;
      if (!claimed.length) return res.status(409).json({ success: false, message: "These messages are already being sent again." });
      res.json({ success: true, count: claimed.length, id: id || undefined, status: "pending" });

      // Same message and channel go out together, in the background.
      const groups = new Map();
      claimed.forEach((row) => {
        const meta = row.metadata || {};
        const channel = safeString(row.event_domain);
        const value = Array.isArray(row.recipient_emails) ? safeString(row.recipient_emails[0]) : "";
        const key = JSON.stringify([channel, safeString(meta.message), safeString(meta.emailSubject)]);
        if (!groups.has(key)) groups.set(key, { channel, message: safeString(meta.message), emailSubject: safeString(meta.emailSubject), rows: [] });
        groups.get(key).rows.push({ row, meta, value });
      });
      const schoolName = await getSchoolName(db, orgId);
      const failRow = (item, error) => updateDeliveryAuditRowStatus(db, {
        id: item.row.id, status: "failed", metadata: { ...item.meta, error },
      }).catch(() => {});
      for (const group of groups.values()) {
        const sendable = group.rows.filter((item) => item.value && group.message);
        group.rows.filter((item) => !item.value || !group.message).forEach((item) => failRow(item, "This message can't be sent again."));
        if (!sendable.length) continue;
        // eslint-disable-next-line no-await-in-loop
        await sendGuardianMessages(db, orgId, {
          channel: group.channel,
          recipients: sendable.map((item) => ({
            phone: group.channel === "email" ? "" : item.value,
            email: group.channel === "email" ? item.value : "",
            guardianName: safeString(item.meta.guardianName) || "Guardian",
            guardianTitleLastName: safeString(item.meta.guardianName) || "Guardian",
            studentName: "",
          })),
          messageTemplate: group.message,
          schoolName,
          emailSubject: group.emailSubject,
          onResult: (result, index) => {
            const item = sendable[index];
            if (!item) return;
            updateDeliveryAuditRowStatus(db, {
              id: item.row.id,
              status: result.success ? "sent" : "failed",
              metadata: { ...item.meta, error: result.error || null, ...(result.duplicate ? { note: DUPLICATE_NOTE } : {}) },
            }).catch(() => {});
          },
        }).catch((error) => sendable.forEach((item) => failRow(item, error?.message || "Send failed.")));
      }
    } catch (error) {
      if (!res.headersSent) {
        return res.status(500).json({ success: false, message: error?.message || "Unable to resend." });
      }
    }
  },

  // How many people a send would reach by each way, counted the way a send counts: only contacts this
  // person may message, usable numbers, a number or address shared by two contacts once.
  mailroomReach: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const recipients = Array.isArray(req.body?.recipients) ? req.body.recipients.filter((r) => r && typeof r === "object").slice(0, MAILROOM_MAX_RECIPIENTS) : [];
      const restrictedClassIds = await getMailroomAllowedClassIds(req);
      const allowed = await getMailroomContactsMap(orgId, restrictedClassIds);
      const list = [];
      let outOfScope = 0;
      recipients.forEach((r) => {
        const keys = Array.isArray(r.keys) && r.keys.length ? r.keys.map(safeString) : [`${safeString(r.source)}:${safeString(r.guardianId)}`];
        const contacts = keys.map((key) => allowed.get(key)).filter(Boolean);
        if (!contacts.length) { outOfScope += 1; return; }
        list.push({ phone: contacts.map((c) => c.phone).find(Boolean) || "", email: contacts.map((c) => c.email).find(Boolean) || "" });
      });
      const reach = await reachFor(db, req, orgId, list);
      const schoolName = await getSchoolName(db, orgId);
      return res.json({ success: true, reach, outOfScope, schoolName });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to count recipients." });
    }
  },

  // One message in the right-hand panel: its text and every person of the same send with the result.
  mailroomMessagePage: async (req, res) => {
    const orgId = req.session.organizationId;
    const id = Number(req.params.id);
    if (!orgId || !Number.isInteger(id) || id <= 0) return res.status(404).send("Message not found.");
    try {
      const restricted = (await getMailroomAllowedClassIds(req)) !== null;
      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
      const scopeUser = restricted ? actorUserId || -1 : null;
      const row = (await db.query(
        `SELECT id, event_domain, recipient_emails, status, batch_id, actor_name, metadata, created_at, updated_at
         FROM delivery_audit_history
         WHERE id = $1 AND organization_id = $2 AND event_name = 'mailroom_send' AND ($3::int IS NULL OR actor_user_id = $3)`,
        [id, orgId, scopeUser]
      )).rows[0];
      if (!row) return res.status(404).send("Message not found.");
      const people = row.batch_id
        ? (await db.query(
          `SELECT id, recipient_emails, status, metadata FROM delivery_audit_history
           WHERE organization_id = $1 AND event_name = 'mailroom_send' AND batch_id = $2 AND ($3::int IS NULL OR actor_user_id = $3)
           ORDER BY id LIMIT 500`,
          [orgId, row.batch_id, scopeUser]
        )).rows
        : [row];
      const drawerId = String(req.query.drawerId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
      res.set("Cache-Control", "private, no-store");
      return res.render("common/mailroomMessage", {
        title: "Message",
        hideGlobalHeader: true,
        hideGlobalFooter: true,
        row,
        people,
        drawerId,
        plainError: require("../utils/sendErrors").plainSendError,
      });
    } catch (error) {
      return res.status(500).send("This message could not be loaded.");
    }
  },

  mailroomHistory: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      // History doesn't track which class a past recipient belonged to, so
      // it can't be filtered row-by-row the way the directory/send are.
      // Instead: a class-restricted employee only ever sees the history of
      // messages THEY sent (which, since sends are already scope-validated,
      // is guaranteed to be within their own scope) — never other
      // employees' sends, which could reveal contacts outside their access.
      // Paged (newest first) over everything kept (3 months retention).
      const restrictedClassIds = await getMailroomAllowedClassIds(req);
      const isRestricted = restrictedClassIds !== null;
      const actorUserId = req.session.userId || req.session.user?.user_id || null;
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const channel = safeString(req.query.channel).toLowerCase();
      const channelFilter = ["sms", "whatsapp", "email"].includes(channel) ? channel : null;

      const statusRaw = safeString(req.query.status).toLowerCase();
      const statusFilter = ["sent", "failed", "pending"].includes(statusRaw) ? statusRaw : null;
      const params = [orgId, isRestricted ? actorUserId : null, channelFilter, limit + 1, offset, statusFilter];
      const result = await db.query(
        `SELECT id, event_domain, recipient_emails, status, batch_id, actor_name, metadata, created_at, updated_at
         FROM delivery_audit_history
         WHERE organization_id = $1 AND event_name = 'mailroom_send'
           AND ($2::int IS NULL OR actor_user_id = $2)
           AND ($3::text IS NULL OR event_domain = $3)
           AND ($6::text IS NULL OR status = $6)
         ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
         LIMIT $4 OFFSET $5`,
        params
      );
      const rows = result.rows || [];
      const shown = rows.slice(0, limit);
      const totalRow = (await db.query(
        `SELECT COUNT(*)::int AS n FROM delivery_audit_history
         WHERE organization_id = $1 AND event_name = 'mailroom_send'
           AND ($2::int IS NULL OR actor_user_id = $2) AND ($3::text IS NULL OR event_domain = $3)
           AND ($4::text IS NULL OR status = $4)`,
        [orgId, isRestricted ? actorUserId : null, channelFilter, statusFilter]
      )).rows[0];
      // How many of each send in view failed in all (the page shows only part of a big send).
      const batchIds = [...new Set(shown.map((row) => row.batch_id).filter(Boolean))];
      const failedCounts = {};
      if (batchIds.length) {
        const counted = await db.query(
          `SELECT batch_id, COUNT(*)::int AS n FROM delivery_audit_history
           WHERE organization_id = $1 AND event_name = 'mailroom_send' AND status = 'failed'
             AND batch_id = ANY($2::text[]) AND ($3::int IS NULL OR actor_user_id = $3)
           GROUP BY batch_id`,
          [orgId, batchIds, isRestricted ? actorUserId : null]
        );
        counted.rows.forEach((row) => { failedCounts[row.batch_id] = row.n; });
      }
      return res.json({ success: true, history: shown, hasMore: rows.length > limit, offset, limit, failedCounts, total: totalRow ? totalRow.n : shown.length });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to load history." });
    }
  },

  channelStatus: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const status = await getMessagingChannelStatus(db, orgId);
      // The "Set up" link is offered only to someone who can open Integrations.
      let canSetUp = false;
      try {
        const { PERMISSIONS, userHasPermission, sessionActor } = require("../middleware/permissionMiddleware");
        canSetUp = Boolean(await userHasPermission(db, sessionActor(req), PERMISSIONS.SETTINGS_INTEGRATIONS));
      } catch (_) { /* leaves the link off */ }
      return res.json({ success: true, ...status, canSetUp });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to check messaging status." });
    }
  },

  // Preview: who gets it + a suggested (still-editable) message, without
  // sending anything and without generating a report PDF that isn't
  // already cached (that only happens on an actual Send — see broadcast).
  resolve: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const channelStatus = await getMessagingChannelStatus(db, orgId);
      const { recipients, recipientDescription, defaultMessage, posted, postedAt, schoolName, layout } = await resolveContext(
        db,
        req,
        req.body || {},
        { generatePdf: false }
      );
      return res.json({
        success: true,
        recipientCount: recipients.length,
        recipientCounts: {
          email: recipients.filter((recipient) => safeString(recipient.email)).length,
          phone: recipients.filter((recipient) => safeString(recipient.phone)).length,
        },
        noPhoneCount: recipients.filter((recipient) => !safeString(recipient.phone)).length,
        // Who each way of sending would really reach, counted the way a send counts: numbers usable
        // after normalising, a shared number or address once. Shown on the Send report dialog.
        reach: await reachFor(db, req, orgId, recipients),
        // Protect report card links with a code (feature report_link_codes): what the dialog offers.
        ...(safeString(req.body?.context).toLowerCase() === "report" && require("../utils/reportLinkCodes").featureOn(orgId)
          ? { linkCodes: { available: true, ...(await require("../utils/reportLinkCodes").settingsFor(db, orgId)) } }
          : {}),
        recipientDescription,
        defaultMessage,
        schoolName: schoolName || "",
        posted: Boolean(posted),
        postedAt: postedAt || null,
        alreadySent: await alreadySentFor(db, orgId, req.body || {}, recipients),
        ...(layout !== undefined ? { layout: layout || "Standard report card" } : {}),
        channels: {
          sms: channelStatus.sms,
          whatsapp: channelStatus.whatsapp,
          email: channelStatus.email,
        },
      });
    } catch (error) {
      return res.status(400).json({ success: false, message: error?.message || "Unable to resolve recipients." });
    }
  },

  // Send sequence: verify password -> post to portal if not already posted
  // (report context only; stops here and reports the error if posting
  // fails) -> fire each selected channel using the now-posted PDF link.
  // `channels` may be a single string (legacy shared modal, one channel at
  // a time) or an array (Send Report modal, multiple checkboxes).
  broadcast: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });

    try {
      const rawChannels = req.body?.channels;
      const channels = (Array.isArray(rawChannels) ? rawChannels : rawChannels ? [rawChannels] : [req.body?.channel])
        .map((c) => safeString(c).toLowerCase())
        .filter((c) => ["sms", "whatsapp", "email"].includes(c));
      const password = safeString(req.body?.password);
      const message = safeString(req.body?.message);
      const context = safeString(req.body?.context).toLowerCase();

      if (!password) return res.status(400).json({ success: false, message: "Enter your password to confirm." });
      const passwordOk = await verifyActorPassword(req, password);
      if (!passwordOk) return res.status(401).json({ success: false, message: "Incorrect password." });

      if (channels.length && !message) {
        return res.status(400).json({ success: false, message: "Message is required." });
      }
      if (channels.includes("sms")) {
        const tooLong = textTooLongMessage(message);
        if (tooLong) return res.status(400).json({ success: false, message: tooLong });
      }

      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
      const actorNameRow = actorUserId
        ? (
            await db.query(
              `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
               FROM users WHERE user_id = $1 AND organization_id = $2 LIMIT 1`,
              [actorUserId, orgId]
            )
          ).rows[0]
        : null;
      const actorName = actorNameRow?.actor_name || "Unknown";
      const batchId = `sr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      // "Post to portal" is now optional (report context) — a school can
      // notify guardians without (re)posting, or post without notifying.
      // Default true for every other context, where posting never applied.
      const shouldPost = context === "report" ? req.body?.post !== false : true;
      // The sender saw "already sent" and chose to send again: earlier sends no longer hold a contact back.
      const resend = context === "report" && req.body?.resend === true;

      // generatePdf: true here is the "post" step — for a report, this is
      // where any not-yet-posted student's PDF actually gets generated.
      const resolved = await resolveContext(
        db,
        req,
        req.body || {},
        { generatePdf: context === "report" ? (shouldPost || channels.length > 0) : true }
      );
      const { schoolName, posted, pdfFailedStudentIds, studentMetaById, pdfFailureReasons } = resolved;
      let recipients = resolved.recipients;

      // One student's card failing never stops the rest: that student is left out and named in the answer.
      let leftOutNote = "";
      const failedPdfIds = new Set((pdfFailedStudentIds || []).map(Number));
      if (context === "report" && (shouldPost || channels.length > 0) && failedPdfIds.size) {
        const requested = new Set((Array.isArray(req.body?.studentIds) ? req.body.studentIds : String(req.body?.studentIds || "").split(",")).map(Number).filter(Boolean));
        const names = [...failedPdfIds].map((id) => (studentMetaById[String(id)] || {}).studentName || `Student ${id}`);
        // A few names, then a count: a whole class listed by name filled the screen.
        const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
        const reasons = [...new Set([...failedPdfIds].map((id) => (pdfFailureReasons || {})[id]).filter(Boolean))];
        const why = reasons.length === 1 ? ` ${reasons[0]}` : "";
        if (requested.size && [...requested].every((id) => failedPdfIds.has(id))) {
          return res.status(500).json({
            success: false,
            message: `Could not make the report card for ${shown}.${why} Nothing was sent. Try again in a moment.`,
            failedStudents: names,
          });
        }
        recipients = recipients.filter((r) => !failedPdfIds.has(Number(r.studentId)));
        leftOutNote = ` Left out because their report card could not be made: ${shown}.${why}`;
      }
      const dropFailed = (list) => (failedPdfIds.size ? list.filter((r) => !failedPdfIds.has(Number(r.studentId))) : list);

      // A protected report card link (feature report_link_codes): each link is replaced by a copy that
      // asks for a code; the code itself is kept nowhere and goes only where the sender chose.
      let protection = null;
      if (context === "report" && channels.length) {
        try {
          protection = await require("../utils/reportLinkCodes").prepareSend(db, { organizationId: orgId, body: req.body || {}, recipients, studentMetaById, message, createdBy: actorUserId });
        } catch (protectError) {
          return res.status(400).json({ success: false, message: protectError?.message || "Could not protect the links. Nothing was sent." });
        }
        if (protection && channels.includes("sms")) {
          const tooLongWithCode = typeof textTooLongMessage === "function" ? textTooLongMessage(protection.messageFor("sms")) : "";
          if (tooLongWithCode) return res.status(400).json({ success: false, message: tooLongWithCode });
        }
      }

      // No channels selected = post-only (report context) / preview-only
      // for other contexts. Posting itself already happened above, and
      // post-only doesn't need any guardian contact info at all.
      if (!channels.length) {
        if (context === "report" && !shouldPost) {
          return res.json({ success: true, posted: false, sentCount: 0, failedCount: 0, message: "No changes made." });
        }
        return res.json({
          success: true,
          posted: true,
          sentCount: 0,
          failedCount: 0,
          message: "Posted to portal.",
        });
      }

      // "Edit contacts" panel in the Send Report modal — corrected/added
      // emails or phone numbers for this send only, keyed by studentId.
      // Only the checked ("include") rows in that panel end up here, so
      // unchecking a contact there is how a school leaves someone out.
      const emailOverrides = context === "report" ? req.body?.emailOverrides : null;
      const phoneOverrides = context === "report" ? req.body?.phoneOverrides : null;

      // For "already sent" checks below — report context sends are keyed
      // by classId:termId:studentId so re-sending the same report doesn't
      // silently re-log against a different key.
      const classId = context === "report" ? Number(req.body?.classId || 0) : null;
      const termId = context === "report" ? Number(req.body?.termId || 0) : null;

      const allResults = [];
      const channelInfos = [];
      let noPhoneCount = 0; // parents with no number for a text, counted once per channel
      const orgCountry = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [orgId]).catch(() => ({ rows: [] }))).rows[0]?.organization_country;
      const zone = await require("../utils/schoolTime").zoneOf(orgId, db).catch(() => null);
      // One spelling of a contact, so "0542 098 361", "+233542098361" and "233542098361" are the same number
      // wherever it was recorded: what was sent before is found whichever way it was typed.
      const canon = (channel, value) => {
        const text = safeString(value).trim();
        if (!text) return "";
        if (channel === "email") return text.toLowerCase();
        return toInternationalPhone(text, orgCountry) || text.replace(/\D/g, "");
      };
      for (const channel of channels) {
        let channelRecipients = recipients;
        let usingOverride = false;
        if (channel === "email" && emailOverrides && Object.keys(emailOverrides).length) {
          channelRecipients = buildOverrideRecipients(emailOverrides, studentMetaById || {}, "email");
          usingOverride = true;
        } else if ((channel === "sms" || channel === "whatsapp") && phoneOverrides && Object.keys(phoneOverrides).length) {
          channelRecipients = buildOverrideRecipients(phoneOverrides, studentMetaById || {}, "phone");
          usingOverride = true;
        }

        channelRecipients = dropFailed(channelRecipients);
        if (channelRecipients.length > MAX_REPORT_RECIPIENTS) {
          return res.status(400).json({ success: false, message: `One send reaches at most ${MAX_REPORT_RECIPIENTS} people. Send the report in smaller groups.` });
        }
        // Only people who can really be reached are sent to: a parent with no contact, or one whose number
        // or address can't work, is counted and left out BEFORE anything is dialed or emailed.
        const contactField = channel === "email" ? "email" : "phone";
        const withoutContact = channelRecipients.filter((r) => !safeString(r[contactField])).length;
        channelRecipients = channelRecipients.filter((r) => safeString(r[contactField]));
        if (channel !== "email") noPhoneCount += withoutContact;
        const usable = (r) => (channel === "email"
          ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeString(r.email))
          : Boolean(toInternationalPhone(safeString(r.phone), orgCountry)));
        const beforeUsable = channelRecipients.length;
        channelRecipients = channelRecipients.filter(usable);
        const unusable = beforeUsable - channelRecipients.length;
        const info = { channel, results: [], noContact: withoutContact, unusable, alreadySent: [] };
        channelInfos.push(info);

        // For the DEFAULT (non-override) path only — a school that opened the edit drawer and explicitly
        // re-checked an "Already sent" row is making an informed choice to resend, so overrides are never
        // filtered here. This is what stops an accidental double-send when someone just hits "Send Report"
        // again: the person is told exactly which contact already received it, and when.
        let skippedAlreadySent = 0;
        if (context === "report" && !usingOverride && !resend && classId && termId) {
          const contextKeys = channelRecipients.map((r) => `${classId}:${termId}:${r.studentId}`);
          // eslint-disable-next-line no-await-in-loop
          const sentMap = await getSentRecipientMap(db, { organizationId: orgId, context: "report", contextKeys, channel });
          const sentCanon = new Map();
          sentMap.forEach((at, key) => {
            const cut = key.lastIndexOf("|");
            sentCanon.set(`${key.slice(0, cut)}|${canon(channel, key.slice(cut + 1))}`, at);
          });
          const kept = [];
          channelRecipients.forEach((r) => {
            const at = sentCanon.get(`${classId}:${termId}:${r.studentId}|${canon(channel, r[contactField])}`);
            if (at) info.alreadySent.push({ studentId: r.studentId, studentName: r.studentName || "", guardianName: r.guardianName || "", contact: r[contactField], at });
            else kept.push(r);
          });
          skippedAlreadySent = channelRecipients.length - kept.length;
          channelRecipients = kept;
          // A contact left out because the report already went there is part of the student's log too.
          for (const a of info.alreadySent) {
            // eslint-disable-next-line no-await-in-loop
            await require("../utils/studentMessageLog").record(db, {
              organizationId: orgId, studentId: a.studentId, channel, kind: "report", title: "Report card",
              recipient: a.contact, recipientName: a.guardianName, status: "skipped", reason: "Already sent earlier, so it wasn't sent again.",
              actorUserId, actorName, batchId,
            });
          }
        }

        if (!channelRecipients.length) {
          // Nothing left to send for this way: said in the lines. It only counts as a failure when nobody
          // could be reached at all (no one was skipped because it already went out).
          if (!skippedAlreadySent) allResults.push({ success: false, error: channel === "email" ? "None of the parents have an email address on file." : "None of the parents have a phone number on file." });
          else allResults.push(...info.alreadySent.map(() => ({ success: false, skipped: true, code: "already_sent", error: "Already sent." })));
          continue;
        }

        // eslint-disable-next-line no-await-in-loop
        const results = await sendGuardianMessages(db, orgId, {
          channel,
          recipients: channelRecipients,
          messageTemplate: protection ? protection.messageFor(channel) : message,
          schoolName,
          // A report card is its own kind of email: families who turned those off aren't sent it.
          ...(context === "report" ? { emailCategory: "report_card_email" } : {}),
        }).catch((error) => channelRecipients.map(() => ({ success: false, error: error?.message || "Send failed." })));

        if (context === "report" && classId && termId) {
          for (const [i, result] of results.entries()) {
            // A failure is kept too, with its plain reason, so the student's Messages log shows what didn't go through.
            if (!result.success || result.skipped) {
              const failedTo = channelRecipients[i];
              if (failedTo && failedTo.studentId) {
                // eslint-disable-next-line no-await-in-loop
                await require("../utils/studentMessageLog").record(db, {
                  organizationId: orgId, studentId: failedTo.studentId, channel, kind: "report", title: "Report card",
                  recipient: channel === "email" ? result.email : result.phone, recipientName: failedTo.guardianName,
                  status: result.skipped ? "skipped" : "failed", reason: result.error, actorUserId, actorName, batchId,
                });
              }
            }
            if (!result.success) continue;
            const recipient = channelRecipients[i];
            const studentId = recipient?.studentId;
            const contact = channel === "email" ? result.email : result.phone;
            if (!studentId || !contact) continue;
            // eslint-disable-next-line no-await-in-loop
            await recordMessageSent(db, {
              organizationId: orgId,
              context: "report",
              contextKey: `${classId}:${termId}:${studentId}`,
              channel,
              recipient: canon(channel, contact),
            }).catch(() => {});
            // Also logged to the shared delivery_audit_history table so
            // this send shows up on the existing Report History page
            // (/print/emailHistoryPage) alongside email sends.
            // eslint-disable-next-line no-await-in-loop
            await recordDeliveryAuditRow(db, {
              organizationId: orgId,
              eventDomain: channel,
              eventName: "report_notify_sent",
              classId,
              termId,
              studentId,
              studentName: recipient?.studentName || null,
              actorUserId,
              actorName,
              recipient: contact,
              status: "sent",
              batchId,
              metadata: { source: "sendReportModal", layout: resolved.layout || "Standard report card", ...(protection ? { protected: true } : {}) },
            }).catch(() => {});
          }
        }

        info.results = results;
        allResults.push(...results);
        if (info.alreadySent.length) allResults.push(...info.alreadySent.map(() => ({ success: false, skipped: true, code: "already_sent", error: "Already sent." })));
      }

      const sentCount = allResults.filter((r) => r.success && !r.skipped).length;
      const skippedCount = allResults.filter((r) => r.skipped).length;
      const failedCount = allResults.filter((r) => !r.success && !r.skipped).length;
      const described = describeSend({ channels: channelInfos, timeZone: zone });
      const lines = [];
      if (context === "report" && shouldPost) lines.push({ channel: "portal", tone: "ok", text: "Posted to the parent and student portal." });
      lines.push(...described.lines);
      if (leftOutNote) lines.push({ channel: "portal", tone: "fail", text: leftOutNote.trim() });
      const multiChannel = new Set(described.lines.map((l) => l.channel)).size > 1;
      const labelOf = { sms: "Text message", whatsapp: "WhatsApp", email: "Email" };
      const plainMessage = lines.map((l) => (multiChannel && labelOf[l.channel] ? `${labelOf[l.channel]}: ${l.text}` : l.text)).join(" ");

      return res.json({
        success: failedCount === 0 && !leftOutNote,
        posted: context === "report" ? shouldPost : undefined,
        ...(leftOutNote ? { partial: true } : {}),
        sentCount,
        failedCount,
        skippedCount,
        // Shown to the sender once (never stored): the code of a protected send.
        ...(protection ? { protection: { code: protection.code, includedInMessage: protection.includeCode, links: protection.linkCount } } : {}),
        results: allResults,
        noPhoneCount,
        lines,
        message: plainMessage,
      });
    } catch (error) {
      return res.status(400).json({ success: false, message: error?.message || "Unable to send." });
    }
  },

  // How far a Mail Room send (or a send again) has got: the rows it wrote, counted by status. Asked by the
  // activity tray while any are pending. A class-limited person sees only their own sends.
  mailroomProgress: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const restricted = (await getMailroomAllowedClassIds(req)) !== null;
      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
      const ids = String(req.query.ids || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000);
      const batchId = safeString(req.query.batchId).slice(0, 80);
      if (!ids.length && !batchId) return res.status(400).json({ success: false, message: "Missing message." });
      const rows = (await db.query(
        `SELECT status, metadata->>'error' AS error FROM delivery_audit_history
         WHERE organization_id = $1 AND event_name = 'mailroom_send'
           AND ($2::int IS NULL OR actor_user_id = $2)
           AND (${ids.length ? "id = ANY($3::int[])" : "batch_id = $3"})
         LIMIT 3000`,
        [orgId, restricted ? actorUserId || -1 : null, ids.length ? ids : batchId]
      )).rows;
      const count = (status) => rows.filter((r) => safeString(r.status).toLowerCase() === status).length;
      const reasons = [...new Set(rows.filter((r) => safeString(r.status).toLowerCase() === "failed" && r.error).map((r) => safeString(r.error).slice(0, 160)))].slice(0, 3);
      res.set("Cache-Control", "no-store");
      return res.json({ success: true, total: rows.length, sent: count("sent"), failed: count("failed"), pending: count("pending"), reasons });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to check progress." });
    }
  },

  // Which guardian contacts (for the given students/channel/report) have
  // already been messaged — lets the "Edit contacts" drawer flag them and
  // default their "include" checkbox to unchecked, so re-sending a report
  // doesn't double-text/email everyone by default.
  sentStatus: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const { classId, termId, studentIds, channel } = req.body || {};
      const normalizedChannel = safeString(channel).toLowerCase();
      const ids = (Array.isArray(studentIds) ? studentIds : []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0);
      if (!classId || !termId || !ids.length || !["sms", "whatsapp", "email"].includes(normalizedChannel)) {
        return res.status(400).json({ success: false, message: "Missing parameters." });
      }

      const contextKeys = ids.map((id) => `${Number(classId)}:${Number(termId)}:${id}`);
      const sentSet = await getSentRecipientSet(db, { organizationId: orgId, context: "report", contextKeys, channel: normalizedChannel });

      // { [studentId]: ["+233...", ...] } — recipients already messaged, in one spelling (a number is
      // always +country code, an address lower case) so the Edit contacts list matches them however they were typed.
      const country = (await db.query("SELECT organization_country FROM organizations WHERE organization_id = $1", [orgId]).catch(() => ({ rows: [] }))).rows[0]?.organization_country;
      const canon = (value) => (normalizedChannel === "email" ? String(value || "").trim().toLowerCase() : (toInternationalPhone(String(value || ""), country) || String(value || "").replace(/\D/g, "")));
      const sentByStudentId = {};
      ids.forEach((id) => {
        const key = `${Number(classId)}:${Number(termId)}:${id}`;
        sentByStudentId[id] = [...new Set([...sentSet]
          .filter((entry) => entry.startsWith(`${key}|`))
          .map((entry) => canon(entry.slice(key.length + 1)))
          .filter(Boolean))];
      });

      return res.json({ success: true, sentByStudentId });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to check delivery status." });
    }
  },

  // Persists report contact edits. New values are stored as student-linked
  // contact methods; edits never replace a guardian's primary details.
  saveContacts: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      await ensureStudentContactMethodsSchema(db);
      const type = safeString(req.body?.type).toLowerCase();
      const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
      if (!["email", "phone"].includes(type)) {
        return res.status(400).json({ success: false, message: "Invalid contact type." });
      }
      if (!changes.length) {
        return res.json({ success: true, saved: 0, failed: 0, skipped: 0 });
      }

      let saved = 0;
      let failed = 0;
      let skipped = 0;
      const savedRows = [];
      const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;

      for (const change of changes) {
        const contactMethodId = Number(change?.contactMethodId || 0);
        const studentId = Number(change?.studentId || 0);
        const source = safeString(change?.source).toLowerCase();
        const contactName = safeString(change?.contactName).slice(0, 160);
        const value = safeString(change?.value);
        const normalizedValue = type === "phone" ? value.replace(/[()\s-]/g, "") : value;
        const isValidValue = type === "email"
          ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedValue)
          : /^\+[1-9]\d{7,14}$/.test(normalizedValue);
        if (!value || !isValidValue) {
          skipped += 1;
          continue;
        }
        if (!contactName) {
          skipped += 1;
          continue;
        }
        try {
          let result;
          if (["new", "profile", "legacy"].includes(source) && studentId) {
            // eslint-disable-next-line no-await-in-loop
            result = await db.query(
              `INSERT INTO student_contact_methods (organization_id, student_id, contact_type, contact_name, value, created_by)
               SELECT $1, s.student_id, $2, $3, $4, $5
               FROM students s
               WHERE s.student_id = $6 AND s.organization_id = $1
               ON CONFLICT (organization_id, student_id, contact_type, LOWER(value))
               DO UPDATE SET contact_name = EXCLUDED.contact_name, updated_at = NOW()
               RETURNING contact_method_id`,
              [orgId, type, contactName, normalizedValue, actorUserId, studentId]
            );
          } else if (source === "student_contact" && contactMethodId) {
            // eslint-disable-next-line no-await-in-loop
            result = await db.query(
              `UPDATE student_contact_methods
               SET value = $1, contact_name = $2, updated_at = NOW()
               WHERE contact_method_id = $3 AND student_id = $4 AND organization_id = $5 AND contact_type = $6
               RETURNING contact_method_id`,
              [normalizedValue, contactName, contactMethodId, studentId, orgId, type]
            );
          }
          if (result?.rowCount > 0) {
            saved += 1;
            savedRows.push({
              rowId: safeString(change?.rowId),
              source: source === "student_contact" ? source : "student_contact",
              guardianId: Number(result.rows[0]?.contact_method_id) || contactMethodId || null,
              contactMethodId: Number(result.rows[0]?.contact_method_id) || contactMethodId || null,
              contactName,
            });
          } else failed += 1;
        } catch (error) {
          console.error("[saveContacts] Unable to save a contact method:", error?.message || error);
          failed += 1;
        }
      }

      return res.json({
        success: failed === 0 && skipped === 0,
        saved,
        failed,
        skipped,
        savedRows,
        message: failed
          ? `Saved ${saved}; ${failed} could not be saved. Check that the contact is valid and not already listed.`
          : skipped
              ? `Saved ${saved}. ${skipped} contact${skipped === 1 ? " needs" : "s need"} a valid name and ${type === "email" ? "email address" : "phone number"}.`
              : `Saved ${saved} contact${saved === 1 ? "" : "s"} for next time. Added contacts are available in Mailroom.`,
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Unable to save contacts." });
    }
  },

  // Resend one specific report message from the History page — for a
  // guardian who says they never got it. Independent of the "already
  // sent" skip logic in broadcast() (this IS the deliberate resend path),
  // but still logs the same way so History shows the new attempt too.
  resend: async (req, res) => {
    const orgId = req.session.organizationId;
    if (!orgId) return res.status(401).json({ success: false, message: "Not authenticated." });
    try {
      const { classId, termId, studentId, channel, recipient, password } = req.body || {};
      const normalizedChannel = safeString(channel).toLowerCase();
      if (!classId || !termId || !studentId || !recipient || !["sms", "whatsapp", "email"].includes(normalizedChannel)) {
        return res.status(400).json({ success: false, message: "Missing parameters." });
      }
      if (!safeString(password)) return res.status(400).json({ success: false, message: "Enter your password to confirm." });
      const passwordOk = await verifyActorPassword(req, password);
      if (!passwordOk) return res.status(401).json({ success: false, message: "Incorrect password." });

      // Resend repeats a message that already went to this address: never a new, typed-in one.
      const wasSent = await db.query(
        `SELECT metadata->>'protected' AS protected
           FROM delivery_audit_history
          WHERE organization_id = $1 AND event_name = 'report_notify_sent' AND class_id = $2 AND term_id = $3 AND student_id = $4
            AND event_domain = $5 AND LOWER($6) = ANY(SELECT LOWER(x) FROM unnest(recipient_emails) AS x)
          ORDER BY created_at DESC LIMIT 5`,
        [orgId, Number(classId), Number(termId), Number(studentId), normalizedChannel, safeString(recipient)]
      );
      if (!wasSent.rows.length) {
        return res.status(404).json({ success: false, message: "That address isn't one this report card was sent to." });
      }
      const wasProtected = wasSent.rows.some((r) => r.protected === "true");

      const { schoolName, defaultMessage, studentMetaById } = await resolveContext(
        db,
        req,
        { context: "report", studentIds: [studentId], classId, termId },
        { generatePdf: true }
      );

      const meta = studentMetaById[String(studentId)] || {};
      const recipientRow = {
        [normalizedChannel === "email" ? "email" : "phone"]: safeString(recipient),
        studentId: Number(studentId),
        studentName: meta.studentName || "your child",
        className: meta.className || "",
        term: meta.term || "",
        shortLink: meta.shortLink || "",
        guardianName: "Guardian",
        guardianTitleLastName: "Guardian",
      };

      // A card first sent with a code is resent with a code: the old code isn't kept anywhere, so the
      // family gets a new link with a new code, shown once to the person pressing Resend.
      let protection = null;
      if (wasProtected) {
        const actor = Number(req.session.userId || req.session.user?.user_id) || null;
        protection = await require("../utils/reportLinkCodes").prepareSend(db, {
          organizationId: orgId,
          body: { protect: true, codeMode: "auto", includeCode: false },
          recipients: [recipientRow],
          studentMetaById: {},
          message: defaultMessage,
          createdBy: actor,
        });
        if (!protection) return res.status(400).json({ success: false, message: "This report card was protected with a code and can't be resent without one right now." });
      }

      const results = await sendGuardianMessages(db, orgId, {
        channel: normalizedChannel,
        recipients: [recipientRow],
        messageTemplate: protection ? protection.messageFor(normalizedChannel) : defaultMessage,
        schoolName,
        emailCategory: "report_card_email",
      });
      const result = results[0] || { success: false, error: "Send failed." };

      if (result.success) {
        const actorUserId = Number(req.session.userId || req.session.user?.user_id) || null;
        const actorNameRow = actorUserId
          ? (
              await db.query(
                `SELECT COALESCE(NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), ''), email, 'Unknown') AS actor_name
                 FROM users WHERE user_id = $1 AND organization_id = $2 LIMIT 1`,
                [actorUserId, orgId]
              )
            ).rows[0]
          : null;
        const contextKey = `${Number(classId)}:${Number(termId)}:${Number(studentId)}`;
        await recordMessageSent(db, { organizationId: orgId, context: "report", contextKey, channel: normalizedChannel, recipient }).catch(() => {});
        await recordDeliveryAuditRow(db, {
          organizationId: orgId,
          eventDomain: normalizedChannel,
          eventName: "report_notify_sent",
          classId: Number(classId),
          termId: Number(termId),
          studentId: Number(studentId),
          studentName: meta.studentName || null,
          actorUserId,
          actorName: actorNameRow?.actor_name || "Unknown",
          recipient,
          status: "sent",
          batchId: `resend_${Date.now()}`,
          metadata: { source: "historyResend", ...(protection ? { protected: true } : {}) },
        }).catch(() => {});
      }

      if (!result.success && Number(studentId)) {
        // A resend that fails is kept in the student's Messages log with its plain reason.
        await require("../utils/studentMessageLog").record(db, {
          organizationId: orgId, studentId: Number(studentId), channel: normalizedChannel, kind: "report", title: "Report card (resent)",
          recipient, recipientName: recipientRow && recipientRow.guardianName, status: "failed", reason: result.error,
          actorUserId: Number(req.session.userId || req.session.user?.user_id) || null, batchId: `resend_${Date.now()}`,
        });
      }

      return res.json({
        success: result.success,
        message: result.success ? (protection ? `Resent with a new code: ${protection.code}. Give it to the family; it is shown only now.` : "Resent.") : require("../utils/sendErrors").plainSendError(result.error || "Resend failed."),
        ...(protection && result.success ? { protection: { code: protection.code } } : {}),
      });
    } catch (error) {
      return res.status(400).json({ success: false, message: error?.message || "Unable to resend." });
    }
  },
};

// Confirming the same report send twice at once (a double tap, a second tab) would message every
// parent twice, because each send checks "already sent" before the other has recorded it. One send
// at a time per school, class and term.
const sendReports = module.exports.broadcast;
// A send that isn't finished in a few seconds carries on as a job (`utils/sendJobs.js`): the page gets an id and
// shows progress, so 50 report cards never mean a minute of silence or a request held open. A quick send, an
// error (wrong password, nothing selected) or one student answers at once, exactly as before.
const QUICK_SEND_MS = Math.max(0, Number(process.env.REPORT_SEND_QUICK_MS) || 4000);
// A page that shows the activity tray asks for `background: true`: it only waits long enough to hear an early
// refusal (a wrong password, nothing selected), and every other send carries on as a job the tray follows.
const BACKGROUND_QUICK_MS = Math.max(0, Number(process.env.SEND_BACKGROUND_QUICK_MS) || 1500);
module.exports.broadcast = async (req, res) => {
  const body = req.body || {};
  const isReport = String(body.context || "").toLowerCase() === "report";
  // One report send at a time per school, class and term; other messages have no such lock.
  const key = isReport ? `${Number(req.session && req.session.organizationId) || 0}:${Number(body.classId) || 0}:${Number(body.termId) || 0}` : "";
  if (key && reportSendsRunning.has(key)) {
    return res.status(409).json({ success: false, message: "This class's report cards are already being sent. Wait for it to finish." });
  }
  if (key) reportSendsRunning.add(key);
  const sendJobs = require("../utils/sendJobs");
  const job = sendJobs.start({ organizationId: req.session && req.session.organizationId, userId: req.session && (req.session.userId || (req.session.user && req.session.user.user_id)) });
  if (!isReport) sendJobs.setStage(job, "sending");
  req._sendJob = job;
  const out = { status: 200, body: null };
  const capture = {
    headersSent: false,
    locals: {},
    status(code) { out.status = Number(code) || 200; return capture; },
    json(payload) { out.body = payload; capture.headersSent = true; return capture; },
    setHeader() { return capture; },
    set() { return capture; },
  };
  const running = Promise.resolve()
    .then(() => sendReports(req, capture))
    .catch((error) => {
      console.error("[send] failed:", error && (error.stack || error.message));
      out.status = 500;
      out.body = { success: false, message: "The send could not be finished. Check the history to see what went out." };
    })
    .finally(() => {
      if (!out.body) { out.status = 500; out.body = { success: false, message: "The send could not be finished. Check the history to see what went out." }; }
      if (key) reportSendsRunning.delete(key);
      sendJobs.finish(job, out);
    });
  let timer;
  const wait = body.background === true ? BACKGROUND_QUICK_MS : QUICK_SEND_MS;
  const quick = await Promise.race([
    running.then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), wait); }),
  ]);
  clearTimeout(timer);
  if (quick) return res.status(out.status).json(out.body);
  return res.status(202).json({ success: true, queued: true, jobId: job.id, total: job.total, stage: job.stage });
};

// Progress of a send that became a job: only for the person who started it.
module.exports.sendStatus = async (req, res) => {
  const orgId = req.session && req.session.organizationId;
  const userId = req.session && (req.session.userId || (req.session.user && req.session.user.user_id));
  if (!orgId || !userId) return res.status(401).json({ success: false, message: "Not authenticated." });
  const job = require("../utils/sendJobs").get(req.query.jobId, { organizationId: orgId, userId });
  if (!job) return res.status(404).json({ success: false, gone: true, message: "This send is no longer being tracked. Open Report history to see what went out." });
  return res.json(require("../utils/sendJobs").view(job));
};
