"use strict";

// Is a student's or parent's portal account closed? (feature portal_auto_close, utils/portalClose.js)
//
// A closed account (student_accounts / guardian_accounts .closed_at) can never sign in again and an open
// session ends on its next request. Every door asks here and nowhere else: the student and parent sign-in
// pages, single sign-on, the two per-request checks (middleware/studentAuthMiddleware.js,
// guardianAuthMiddleware.js) and switching to another school's child (utils/familyLink.js).
//
// Reading the state never throws: if it can't be read, the account is treated as open, so a busy database
// never signs anyone out or locks anyone out (the same rule as the auth middleware). Everything reads the
// columns through to_jsonb, so this works before 2027-03-08_portal_auto_close.sql has run (nothing is closed).
const { createShortCache } = require("./shortCache");

const FEATURE = "portal_auto_close";
const MONTH_CHOICES = [1, 2, 3, 4, 5, 6];
const DEFAULT_MONTHS = 3;

const featureOn = (organizationId) => {
  try { return require("./shards/features").isOn(FEATURE, { organizationId: Number(organizationId) }); } catch (_) { return false; }
};

const states = createShortCache({ ttlMs: 15000, max: 50000 });

const TABLE = { student: ["student_accounts", "student_id"], guardian: ["guardian_accounts", "guardian_id"] };

// { closedAt, reason } when this person's account at this school is closed, else null. `kind`: 'student' | 'guardian'.
async function closedFor(db, { kind, organizationId, id }) {
  const target = TABLE[kind];
  const org = Number(organizationId);
  const who = Number(id);
  if (!target || !org || !who) return null;
  try {
    return await states.get(org, `${kind}:${who}`, async () => {
      const { rows } = await db.query(
        `SELECT to_jsonb(a) ->> 'closed_at' AS closed_at, to_jsonb(a) ->> 'closed_reason' AS closed_reason
           FROM ${target[0]} a WHERE a.organization_id = $1 AND a.${target[1]} = $2
          ORDER BY (to_jsonb(a) ->> 'closed_at') IS NULL DESC LIMIT 1`,
        [org, who]
      );
      const row = rows[0];
      return row && row.closed_at ? { closedAt: new Date(row.closed_at), reason: row.closed_reason || "" } : null;
    });
  } catch (_) {
    return null;
  }
}

// The plain sentence a person reads. `school` is the school's name; the date is in the school's own zone.
async function closedMessage(db, closed, { organizationId, schoolName } = {}) {
  const schoolTime = require("./schoolTime");
  await schoolTime.entryFor(organizationId, db).catch(() => null);
  const date = schoolTime.formatDate(organizationId || null, closed.closedAt, { year: "numeric", month: "long", day: "numeric" });
  const reason = String(closed.reason || "").trim();
  const when = reason ? ` when ${reason}` : (schoolName ? ` after a student left ${schoolName}` : "");
  return `This portal account was closed on ${date}${when}. Contact the school if you need a copy of anything.`;
}

// Ends a signed-in session whose account was closed and sends the person to their login page with the message.
// (Flash inside regenerate: never after destroy, which throws outside a handler.)
function endSession(req, res, { loginPath, message }) {
  const finish = () => res.redirect(loginPath);
  try {
    req.session.regenerate((error) => {
      if (!error) {
        try { req.flash("error", message); } catch (_) { /* the message is a courtesy */ }
      }
      finish();
    });
  } catch (_) {
    finish();
  }
}

const forget = (organizationId) => {
  try { require("./shortCache").forgetSchool(organizationId); } catch (_) { /* a stale answer lasts seconds */ }
};

// The school's rule: { enabled, months }. Off for a school that never chose (and before the migration).
async function settingsFor(db, organizationId) {
  try {
    const { rows } = await db.query(
      `SELECT COALESCE((to_jsonb(o) ->> 'portal_close_enabled')::boolean, FALSE) AS enabled,
              (to_jsonb(o) ->> 'portal_close_months')::int AS months
         FROM organizations o WHERE o.organization_id = $1`,
      [Number(organizationId)]
    );
    const row = rows[0] || {};
    const months = MONTH_CHOICES.includes(Number(row.months)) ? Number(row.months) : DEFAULT_MONTHS;
    return { enabled: Boolean(row.enabled), months };
  } catch (_) {
    return { enabled: false, months: DEFAULT_MONTHS };
  }
}

// Whether the migration has run (columns and tables). Kept once found; "not yet" is asked again after a minute.
let known = null;
let checkedAt = 0;
async function ready(db) {
  if (known === true || (known === false && Date.now() - checkedAt < 60000)) return known;
  try {
    const { rows } = await db.query(
      `SELECT (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = current_schema()
                 AND ((table_name = 'student_accounts' AND column_name IN ('closed_at', 'closed_reason'))
                   OR (table_name = 'guardian_accounts' AND column_name IN ('closed_at', 'closed_reason'))
                   OR (table_name = 'organizations' AND column_name IN ('portal_close_enabled', 'portal_close_months')))) AS columns,
              (SELECT COUNT(*) FROM unnest(ARRAY['portal_close_schedule', 'portal_close_notices']) t WHERE to_regclass(current_schema() || '.' || t) IS NOT NULL) AS tables`
    );
    known = Number(rows[0].columns) === 6 && Number(rows[0].tables) === 2;
    checkedAt = Date.now();
  } catch (_) {
    return Boolean(known); // a failed read keeps its last answer
  }
  return known;
}

// Reopen is a manager's deliberate act, from the student's page (utils/portalClose.js reopenForStudent).
module.exports = { FEATURE, MONTH_CHOICES, DEFAULT_MONTHS, featureOn, closedFor, closedMessage, endSession, forget, settingsFor, ready };
