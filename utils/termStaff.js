"use strict";

// A dated history of who has been on each class and subject (table term_staff_history).
// It is only a record: nothing a page shows reads it. Each row is one person in one role
// (main teacher, assistant, or subject teacher) of one class or subject, within one school year
// and term, from started_at until ended_at (NULL while it still holds). It is an append-and-close
// log: a change ends a row and starts another, so someone added for a day and then removed leaves
// a closed row, and a new main teacher gives two rows whose end and start match.
//
// `sync` compares the live assignments (user_classes, user_subjects) with the open rows of the
// current term and closes and opens the difference, in one statement, inside the caller's
// transaction. It never fails or blocks the save it rides on (a savepoint, and it does nothing
// while the table is missing). When a term becomes current, `rollTerm` closes the old term's
// open rows at its end and opens the same people for the new term. When the table is new, the
// first sync opens one row per existing assignment marked source 'existing'; no history before
// that is invented. `check` is a read-only comparison of open rows against live assignments.

const { alreadyThere } = require("./schemaHas");

const whole = (value) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
const ready = (db) => alreadyThere(db, { tables: ["term_staff_history"] });

// Runs fn without ever making the surrounding transaction fail.
async function safely(db, fn) {
  let inTransaction = true;
  try { await db.query("SAVEPOINT term_staff_log"); } catch (_) { inTransaction = false; }
  try {
    const result = await fn();
    if (inTransaction) await db.query("RELEASE SAVEPOINT term_staff_log").catch(() => {});
    return result;
  } catch (error) {
    if (inTransaction) await db.query("ROLLBACK TO SAVEPOINT term_staff_log").catch(() => {});
    console.error("[termStaff]", error.message);
    return null;
  }
}

// What is assigned today for a school and term, as rows of (class_id, subject_id, user_id, role).
const LIVE_SQL = `
  SELECT c.class_id, NULL::int AS subject_id, uc.user_id,
         CASE WHEN COALESCE(uc.main, FALSE) THEN 'main' ELSE 'assistant' END AS role
    FROM user_classes uc
    JOIN classes c ON c.class_id = uc.class_id AND c.organization_id = $1
    JOIN users u ON u.user_id = uc.user_id AND u.organization_id = $1 AND u.removed_at IS NULL
   WHERE COALESCE(uc.main, FALSE) OR COALESCE((to_jsonb(uc)->>'assistant')::boolean, FALSE)
  UNION ALL
  SELECT s.class_id, s.subject_id, us.user_id, 'subject'
    FROM user_subjects us
    JOIN subjects s ON s.subject_id = us.subject_id AND s.organization_id = $1
                   AND (s.term_id IS NULL OR s.term_id = $2)
    JOIN users u ON u.user_id = us.user_id AND u.organization_id = $1 AND u.removed_at IS NULL
   WHERE s.class_id IS NOT NULL`;

async function currentTerm(db, organizationId) {
  const { rows } = await db.query(
    "SELECT term_id, school_year_id FROM terms WHERE organization_id = $1 AND current = TRUE ORDER BY term_id LIMIT 1", [organizationId]
  );
  return rows[0] ? { termId: Number(rows[0].term_id), schoolYearId: rows[0].school_year_id === null ? null : Number(rows[0].school_year_id) } : null;
}

// Brings the current term's open rows in line with today's assignments. Returns { closed, opened }.
async function sync(db, organizationId, { source = "unknown", changedBy = null, term = null, openSource = null } = {}) {
  if (!(await ready(db))) return null;
  return safely(db, async () => {
    const t = term || (await currentTerm(db, organizationId));
    if (!t) return null;
    // A term made current without rollTerm (first-time setup, Register School Year, a migration):
    // rows still open in any other term end at that term's last day, or now if it hasn't passed.
    if (!term) {
      await db.query(
        `UPDATE term_staff_history h
            SET ended_at = LEAST(NOW(), COALESCE((SELECT t.end_date::timestamp + INTERVAL '1 day' FROM terms t WHERE t.term_id = h.term_id), NOW())),
                ended_by = $3, ended_source = 'term_change'
          WHERE h.organization_id = $1 AND h.term_id <> $2 AND h.ended_at IS NULL`,
        [organizationId, t.termId, whole(changedBy)]
      );
    }
    const { rows } = await db.query(
      `WITH live AS (${LIVE_SQL}),
       first_time AS (SELECT NOT EXISTS (SELECT 1 FROM term_staff_history WHERE organization_id = $1 AND term_id = $2) AS yes,
                             EXISTS (SELECT 1 FROM term_staff_history WHERE organization_id = $1 AND term_id <> $2) AS before),
       closed AS (
         UPDATE term_staff_history h SET ended_at = NOW(), ended_by = $5, ended_source = $4
          WHERE h.organization_id = $1 AND h.term_id = $2 AND h.ended_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM live l WHERE l.class_id = h.class_id AND l.user_id = h.user_id AND l.role = h.role
                              AND l.subject_id IS NOT DISTINCT FROM h.subject_id)
          RETURNING 1
       ), opened AS (
         INSERT INTO term_staff_history (organization_id, school_year_id, term_id, class_id, subject_id, user_id, role, started_at, started_by, source)
         SELECT $1, $3, $2, l.class_id, l.subject_id, l.user_id, l.role, NOW(), $5,
                CASE WHEN (SELECT yes FROM first_time)
                     THEN COALESCE($6, CASE WHEN (SELECT before FROM first_time) THEN 'term_change' ELSE 'existing' END)
                     ELSE $4 END
           FROM live l
          WHERE NOT EXISTS (SELECT 1 FROM term_staff_history h WHERE h.organization_id = $1 AND h.term_id = $2 AND h.ended_at IS NULL
                              AND h.class_id = l.class_id AND h.user_id = l.user_id AND h.role = l.role
                              AND h.subject_id IS NOT DISTINCT FROM l.subject_id)
         ON CONFLICT DO NOTHING
         RETURNING 1
       )
       SELECT (SELECT COUNT(*) FROM closed)::int AS closed, (SELECT COUNT(*) FROM opened)::int AS opened`,
      [organizationId, t.termId, t.schoolYearId, String(source).slice(0, 60), whole(changedBy), openSource]
    );
    return { closed: Number(rows[0].closed), opened: Number(rows[0].opened) };
  });
}

// A different term is about to become current: the old term's open rows end at its last day
// (or now, if that day hasn't passed), and the same people open for the new term.
async function rollTerm(db, organizationId, newTermId, { changedBy = null } = {}) {
  if (!(await ready(db))) return null;
  const next = whole(newTermId);
  if (!next) return null;
  return safely(db, async () => {
    const old = await currentTerm(db, organizationId);
    if (!old || old.termId === next) return null;
    const { rows: found } = await db.query("SELECT term_id, school_year_id FROM terms WHERE organization_id = $1 AND term_id = $2", [organizationId, next]);
    if (!found[0]) return null;
    // Make sure the old term's list is up to date before it ends.
    await sync(db, organizationId, { source: "term_change", changedBy, term: old });
    await db.query(
      `UPDATE term_staff_history h
          SET ended_at = LEAST(NOW(), (SELECT t.end_date::timestamp + INTERVAL '1 day' FROM terms t WHERE t.term_id = h.term_id AND t.end_date IS NOT NULL)),
              ended_by = $3, ended_source = 'term_change'
        WHERE h.organization_id = $1 AND h.term_id = $2 AND h.ended_at IS NULL`,
      [organizationId, old.termId, whole(changedBy)]
    );
    const result = await sync(db, organizationId, { source: "term_change", openSource: "term_change", changedBy, term: { termId: next, schoolYearId: found[0].school_year_id === null ? null : Number(found[0].school_year_id) } });
    return result;
  });
}

// The history, newest first. Filters are all optional.
async function historyFor(db, organizationId, { termId = null, classId = null, userId = null, openOnly = false } = {}) {
  if (!(await ready(db))) return [];
  const { rows } = await db.query(
    `SELECT h.*, u.first_name, u.last_name
       FROM term_staff_history h LEFT JOIN users u ON u.user_id = h.user_id
      WHERE h.organization_id = $1
        AND ($2::int IS NULL OR h.term_id = $2) AND ($3::int IS NULL OR h.class_id = $3) AND ($4::int IS NULL OR h.user_id = $4)
        AND (NOT $5 OR h.ended_at IS NULL)
      ORDER BY h.started_at DESC, h.id DESC LIMIT 5000`,
    [organizationId, whole(termId), whole(classId), whole(userId), Boolean(openOnly)]
  );
  return rows;
}

// Read-only: for the current term, the open rows against today's assignments.
// { ok, missing: [assignments with no open row], extra: [open rows with no assignment] }
async function check(db, organizationId) {
  if (!(await ready(db))) return { ok: true, skipped: true, missing: [], extra: [] };
  const t = await currentTerm(db, organizationId);
  if (!t) return { ok: true, skipped: true, missing: [], extra: [] };
  const { rows } = await db.query(
    `WITH live AS (${LIVE_SQL}),
          open AS (SELECT class_id, subject_id, user_id, role FROM term_staff_history WHERE organization_id = $1 AND term_id = $2 AND ended_at IS NULL)
     SELECT 'missing' AS kind, l.* FROM live l WHERE NOT EXISTS (SELECT 1 FROM open o WHERE o.class_id = l.class_id AND o.user_id = l.user_id AND o.role = l.role AND o.subject_id IS NOT DISTINCT FROM l.subject_id)
     UNION ALL
     SELECT 'extra', o.* FROM open o WHERE NOT EXISTS (SELECT 1 FROM live l WHERE o.class_id = l.class_id AND o.user_id = l.user_id AND o.role = l.role AND o.subject_id IS NOT DISTINCT FROM l.subject_id)`,
    [organizationId, t.termId]
  );
  const missing = rows.filter((r) => r.kind === "missing"), extra = rows.filter((r) => r.kind === "extra");
  return { ok: !missing.length && !extra.length, termId: t.termId, missing, extra };
}

module.exports = { ready, sync, rollTerm, historyFor, check };
