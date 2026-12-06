"use strict";

// Placement history (table class_placements, migration 2027-01-24_class_placements.sql): where a pupil
// sat in a term, from which day to which, and why. `enrolled_students.class_id` stays the pupil's class
// in that term NOW and every reader of it keeps working; this is the history behind it.
//
// - Only the writers of a pupil's class in a term touch it, through `reconcile`: it compares what
//   enrolled_students says with the term's open placements and writes the difference (one placement
//   ends the day before the effective date, the next starts on it). A pupil with no rows at all has one
//   implied placement for the whole term (`placementsFor`); nothing is backfilled.
// - Moving a pupil mid-term: `reconcile({ baselineOnly: true })` first (so the class they were in is
//   written down), change enrolled_students, then `reconcile({ start, reason, note })`.
// - Recording never blocks or fails the save it rides on (`safely`) and does nothing until the table exists.
// - A term's placements never run outside that term's dates (`clampDate`).
// `db` is a pool or a client (a client inside the caller's transaction).

const { alreadyThere } = require("./schemaHas");

// A short fixed list, each with a code a state file can map.
const REASONS = [
  { label: "Enrolled", code: "ENROLLED" },
  { label: "Moved class", code: "CLASS_MOVE" },
  { label: "Level change", code: "LEVEL_CHANGE" },
  { label: "Schedule change", code: "SCHEDULE_CHANGE" },
  { label: "Promoted", code: "PROMOTED" },
  { label: "Left school", code: "WITHDRAWN" },
  { label: "Other", code: "OTHER" },
];
// What a person may choose when moving a pupil (the rest are written by the system).
const MOVE_REASONS = ["Moved class", "Level change", "Schedule change", "Other"];

function reasonOf(label, fallback = "Other") {
  const text = String(label || "").trim().toLowerCase();
  return REASONS.find((r) => r.label.toLowerCase() === text) || REASONS.find((r) => r.label === fallback);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
// Today in the school's own time zone when the school is given (utils/schoolTime.js, kept a minute; call
// primeToday(organizationId) first where nothing on the request has), otherwise the server's day as before.
const primeToday = async (organizationId) => {
  if (!organizationId) return;
  try { await require("./schoolTime").entryFor(organizationId); } catch (_e) { /* the server's day */ }
};
const todayIso = (organizationId) => {
  if (organizationId) { try { return require("./schoolTime").todayKey(organizationId); } catch (_e) { /* the server's day below */ } }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// A date held inside the term's own dates (either end may be unknown).
function clampDate(iso, termStart, termEnd) {
  let d = iso;
  if (termStart && d < termStart) d = termStart;
  if (termEnd && d > termEnd) d = termEnd;
  return d;
}

const ready = (db) => alreadyThere(db, { tables: ["class_placements"] });

// Runs `fn` so a failure is logged and never reaches the save it rides on: inside the caller's
// transaction it runs in a savepoint, so a failed statement doesn't poison the transaction.
async function safely(db, fn, fallback = { failed: true, opened: [], closed: [], deleted: [] }) {
  let saved = false;
  if (typeof db.release === "function") {
    try { await db.query("SAVEPOINT placements_try"); saved = true; } catch (_) { /* not in a transaction */ }
  }
  try {
    const result = await fn();
    if (saved) await db.query("RELEASE SAVEPOINT placements_try");
    return result;
  } catch (error) {
    if (saved) await db.query("ROLLBACK TO SAVEPOINT placements_try").catch(() => {});
    console.error("[placements]", error.message);
    return fallback;
  }
}

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : null);

// Brings a term's placements in line with enrolled_students.
//   start        'today' (default), 'termStart' or a YYYY-MM-DD date: the day the new placement begins,
//                held inside the term; an open placement is never ended before its own start.
//   reason/note  why a new placement begins (default: "Moved class" when it replaces one, else "Enrolled").
//   baselineOnly only writes the implied placement of a pupil who has no rows yet (term start): call it
//                BEFORE changing a pupil's class so the class they were in is on record.
//   endReason    why a placement ends with nobody replacing it (a pupil taken out of the term).
// A pupil who has left (students.graduated) is left alone: the placement stays ended.
async function reconcile(db, options = {}) {
  const {
    organizationId, termId, studentIds = null, start = "today", reason = null, note = null,
    changedBy = null, source = null, baselineOnly = false, endReason = "Other", endNote = null,
  } = options;
  const none = { opened: [], closed: [], deleted: [] };
  if (!organizationId || !termId) return none;
  return safely(db, async () => {
    if (!(await ready(db))) return { ...none, skipped: true };
    const ids = cleanIds(studentIds);
    if (ids && !ids.length) return none;
    const { rows: [term] } = await db.query(
      `SELECT term_id, school_year_id, to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e
         FROM terms WHERE term_id = $1 AND organization_id = $2`, [termId, organizationId]);
    if (!term) return none;
    // 'today' means today only inside the term; a term that is over or hasn't begun starts on its first day.
    await primeToday(organizationId);
    const now = todayIso(organizationId);
    const day = baselineOnly || start === "termStart" || (!ISO.test(String(start)) && term.e && now > term.e)
      ? (term.s || now)
      : clampDate(ISO.test(String(start)) ? start : now, term.s, term.e);

    const desired = (await db.query(
      `SELECT DISTINCT ON (es.student_id) es.student_id, es.class_id
         FROM enrolled_students es
         JOIN enrollments e ON e.enrollment_id = es.enrollment_id
         JOIN students s ON s.student_id = es.student_id
        WHERE e.organization_id = $1 AND e.term_id = $2 AND es.class_id IS NOT NULL
          AND NOT COALESCE(s.graduated, FALSE) AND ($3::int[] IS NULL OR es.student_id = ANY($3::int[]))
        ORDER BY es.student_id, e.enrollment_id`, [organizationId, termId, ids])).rows;
    const rows = (await db.query(
      `SELECT p.placement_id, p.student_id, p.class_id, to_char(p.start_date, 'YYYY-MM-DD') AS s, p.end_date IS NULL AS open,
              COALESCE((SELECT st.graduated FROM students st WHERE st.student_id = p.student_id), FALSE) AS gone
         FROM class_placements p WHERE p.organization_id = $1 AND p.term_id = $2 AND ($3::int[] IS NULL OR p.student_id = ANY($3::int[]))`,
      [organizationId, termId, ids])).rows;
    const hasRows = new Set(rows.map((r) => Number(r.student_id)));
    const openOf = new Map(rows.filter((r) => r.open).map((r) => [Number(r.student_id), r]));
    const want = new Map(desired.map((r) => [Number(r.student_id), Number(r.class_id)]));

    const toOpen = []; // { student, cls, from, reason }
    const toEnd = []; // { id, on }
    const toDrop = [];
    const label = reasonOf(reason || "", "Other");
    for (const [studentId, classId] of want) {
      const open = openOf.get(studentId);
      if (baselineOnly) {
        if (!hasRows.has(studentId)) toOpen.push({ student: studentId, cls: classId, from: day, reason: reasonOf("Enrolled") });
        continue;
      }
      if (open && Number(open.class_id) === classId) continue;
      let from = day;
      if (open) {
        from = open.s > day ? open.s : day;
      }
      const why = reason ? label : reasonOf(open || hasRows.has(studentId) ? "Moved class" : "Enrolled");
      if (open) {
        if (from <= open.s) toDrop.push(Number(open.placement_id));
        else toEnd.push({ id: Number(open.placement_id), on: addDays(from, -1), why, note: note || null });
      }
      toOpen.push({ student: studentId, cls: classId, from, reason: why, replaced: Boolean(open) });
    }
    if (!baselineOnly) {
      for (const [studentId, open] of openOf) {
        if (want.has(studentId)) continue;
        if (ids === null || ids.includes(studentId)) {
          // A pupil who has left keeps the placement `leave` already ended; one simply taken out of the term ends today.
          const from = open.s > day ? open.s : day;
          if (from <= open.s) toDrop.push(Number(open.placement_id));
          else toEnd.push({ id: Number(open.placement_id), on: addDays(from, -1), why: reasonOf(open.gone ? "Left school" : endReason), note: endNote || null });
        }
      }
    }
    const result = { opened: [], closed: [], deleted: [] };
    if (toDrop.length) {
      await db.query(`DELETE FROM class_placements WHERE placement_id = ANY($1::int[]) AND organization_id = $2`, [toDrop, organizationId]);
      result.deleted = toDrop;
    }
    if (toEnd.length) {
      await db.query(
        `UPDATE class_placements p SET end_date = x.on_day::date, end_reason = x.why, end_reason_code = x.code, end_note = x.note
           FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[]) AS x(id, on_day, why, code, note)
          WHERE p.placement_id = x.id AND p.organization_id = $6`,
        [toEnd.map((e) => e.id), toEnd.map((e) => e.on),
          toEnd.map((e) => e.why.label), toEnd.map((e) => e.why.code),
          toEnd.map((e) => (e.note ? String(e.note).slice(0, 500) : null)), organizationId]);
      result.closed = toEnd.map((e) => e.id);
    }
    if (toOpen.length) {
      const inserted = await db.query(
        `INSERT INTO class_placements (organization_id, student_id, school_year_id, term_id, class_id, start_date, reason, reason_code, note, changed_by, source)
         SELECT $1, x.student_id, $2, $3, x.class_id, x.from_day::date, x.why, x.code, $9, $10, $11
           FROM unnest($4::int[], $5::int[], $6::text[], $7::text[], $8::text[]) AS x(student_id, class_id, from_day, why, code)
         RETURNING placement_id, student_id`,
        [organizationId, term.school_year_id, termId, toOpen.map((o) => o.student), toOpen.map((o) => o.cls), toOpen.map((o) => o.from),
          toOpen.map((o) => o.reason.label), toOpen.map((o) => o.reason.code), note ? String(note).slice(0, 500) : null, changedBy || null, source || null]);
      result.opened = inserted.rows.map((r) => ({ placementId: Number(r.placement_id), studentId: Number(r.student_id) }));
    }
    return result;
  });
}

// A pupil leaves the school: the placement open on `date` ends that day as "Left school", the reason
// they gave kept as its note. Call it BEFORE the pupil is marked as having left.
async function leave(db, { organizationId, studentIds, date = null, note = null, changedBy = null, source = "withdrawal" }) {
  const ids = cleanIds(studentIds);
  if (!organizationId || !ids || !ids.length) return { closed: [] };
  return safely(db, async () => {
    if (!(await ready(db))) return { closed: [], skipped: true };
    await primeToday(organizationId);
    const on = ISO.test(String(date)) ? date : todayIso(organizationId);
    const { rows: terms } = await db.query(
      `SELECT term_id FROM terms WHERE organization_id = $1 AND (start_date IS NULL OR start_date <= $2::date) AND (end_date IS NULL OR end_date >= $2::date)`,
      [organizationId, on]);
    for (const t of terms) await reconcile(db, { organizationId, termId: t.term_id, studentIds: ids, baselineOnly: true, source });
    const left = reasonOf("Left school");
    const closed = await db.query(
      `UPDATE class_placements p SET end_date = GREATEST(p.start_date, $3::date), end_reason = $4, end_reason_code = $5, end_note = $6
        WHERE p.organization_id = $1 AND p.student_id = ANY($2::int[]) AND p.end_date IS NULL
          AND p.term_id = ANY($7::int[])
        RETURNING placement_id`,
      [organizationId, ids, on, left.label, left.code, note ? String(note).slice(0, 500) : null, terms.map((t) => Number(t.term_id))]);
    return { closed: closed.rows.map((r) => Number(r.placement_id)) };
  }, { closed: [], failed: true });
}

// A pupil comes back (restored from Graduates & Alumni): in the terms that include `date`, a placement
// that ended on that same day as "Left school" is reopened (an undo leaves nothing behind); otherwise
// a new one starts that day, as "Enrolled" with the note "Re-admitted". Call it AFTER the pupil is active again.
async function readmit(db, { organizationId, studentIds, date = null, changedBy = null, source = "re-admission" }) {
  const ids = cleanIds(studentIds);
  if (!organizationId || !ids || !ids.length) return { reopened: 0 };
  return safely(db, async () => {
    if (!(await ready(db))) return { reopened: 0, skipped: true };
    await primeToday(organizationId);
    const on = ISO.test(String(date)) ? date : todayIso(organizationId);
    const { rows: terms } = await db.query(
      `SELECT term_id FROM terms WHERE organization_id = $1 AND (start_date IS NULL OR start_date <= $2::date) AND (end_date IS NULL OR end_date >= $2::date)`,
      [organizationId, on]);
    let reopened = 0;
    for (const t of terms) {
      const back = await db.query(
        `UPDATE class_placements p SET end_date = NULL, end_reason = NULL, end_reason_code = NULL, end_note = NULL
           FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id
          WHERE p.organization_id = $1 AND p.term_id = $2 AND p.student_id = ANY($3::int[]) AND p.end_reason_code = 'WITHDRAWN' AND p.end_date = $4::date
            AND e.organization_id = $1 AND e.term_id = $2 AND es.student_id = p.student_id AND es.class_id = p.class_id`,
        [organizationId, t.term_id, ids, on]);
      reopened += back.rowCount || 0;
      await reconcile(db, { organizationId, termId: t.term_id, studentIds: ids, start: on, reason: "Enrolled", note: "Re-admitted", changedBy, source });
    }
    return { reopened };
  }, { reopened: 0, failed: true });
}

// Placement history of these pupils, as { studentId -> [placements in date order] }, in one query for
// the placements and one for the implied ones. `termId` or `yearId` limits the terms read.
// A pupil with no rows for a term has one implied placement for it: the class in enrolled_students.
async function placementsFor(db, organizationId, { studentIds = null, termId = null, yearId = null } = {}) {
  const ids = cleanIds(studentIds);
  const out = new Map();
  if (ids && !ids.length) return out;
  const { rows: terms } = await db.query(
    `SELECT t.term_id, t.term_name, t.school_year_id, to_char(t.start_date, 'YYYY-MM-DD') AS s, to_char(t.end_date, 'YYYY-MM-DD') AS e
       FROM terms t WHERE t.organization_id = $1 AND ($2::int IS NULL OR t.term_id = $2) AND ($3::int IS NULL OR t.school_year_id = $3)`,
    [organizationId, termId, yearId]);
  if (!terms.length) return out;
  const termIds = terms.map((t) => Number(t.term_id));
  const termById = new Map(terms.map((t) => [Number(t.term_id), t]));
  const has = await ready(db);
  const real = has ? await safely(db, async () => (await db.query(
    `SELECT p.placement_id, p.student_id, p.term_id, p.class_id, c.class_name, to_char(p.start_date, 'YYYY-MM-DD') AS s, to_char(p.end_date, 'YYYY-MM-DD') AS e,
            p.reason, p.reason_code, p.note, p.end_reason, p.end_reason_code, p.end_note
       FROM class_placements p LEFT JOIN classes c ON c.class_id = p.class_id
      WHERE p.organization_id = $1 AND p.term_id = ANY($2::int[]) AND ($3::int[] IS NULL OR p.student_id = ANY($3::int[]))
      ORDER BY p.student_id, p.start_date, p.placement_id`, [organizationId, termIds, ids])).rows, []) : [];
  const covered = new Set(real.map((r) => `${r.student_id}|${r.term_id}`));
  const implied = (await db.query(
    `SELECT DISTINCT ON (es.student_id, e.term_id) es.student_id, e.term_id, es.class_id, c.class_name
       FROM enrolled_students es JOIN enrollments e ON e.enrollment_id = es.enrollment_id LEFT JOIN classes c ON c.class_id = es.class_id
      WHERE e.organization_id = $1 AND e.term_id = ANY($2::int[]) AND es.class_id IS NOT NULL AND ($3::int[] IS NULL OR es.student_id = ANY($3::int[]))
      ORDER BY es.student_id, e.term_id, e.enrollment_id`, [organizationId, termIds, ids])).rows;
  const push = (studentId, entry) => {
    const key = Number(studentId);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(entry);
  };
  for (const r of real) {
    const term = termById.get(Number(r.term_id));
    push(r.student_id, {
      placementId: Number(r.placement_id), termId: Number(r.term_id), termName: term.term_name, yearId: Number(term.school_year_id),
      classId: Number(r.class_id), className: r.class_name || "", start: r.s, end: r.e, endsWithTerm: !r.e,
      reason: r.reason, reasonCode: r.reason_code, note: r.note, endReason: r.end_reason, endReasonCode: r.end_reason_code, endNote: r.end_note, implied: false,
    });
  }
  for (const r of implied) {
    if (covered.has(`${r.student_id}|${r.term_id}`)) continue;
    const term = termById.get(Number(r.term_id));
    push(r.student_id, {
      placementId: null, termId: Number(r.term_id), termName: term.term_name, yearId: Number(term.school_year_id),
      classId: Number(r.class_id), className: r.class_name || "", start: term.s, end: term.e, endsWithTerm: true,
      reason: "Enrolled", reasonCode: "ENROLLED", note: null, endReason: null, endReasonCode: null, endNote: null, implied: true,
    });
  }
  for (const list of out.values()) list.sort((a, b) => String(a.start || "").localeCompare(String(b.start || "")) || (a.placementId || 0) - (b.placementId || 0));
  return out;
}

// Removes a term's placements (the term's enrollment is deleted) or a pupil's (the pupil is deleted).
async function forget(db, { organizationId, termId = null, studentId = null }) {
  return safely(db, async () => {
    if (!(await ready(db))) return { skipped: true };
    await db.query(
      `DELETE FROM class_placements WHERE organization_id = $1 AND ($2::int IS NULL OR term_id = $2) AND ($3::int IS NULL OR student_id = $3)`,
      [organizationId, termId, studentId]);
    return {};
  }, {});
}

// The "Class history" list on the student page: the school year of `termId`, one line per placement,
// read only with the class_placements feature on and only worth showing with more than one.
async function historyForPage(db, organizationId, studentId, termId) {
  if (!require("./shards/features").isOn("class_placements", { organizationId: Number(organizationId) })) return null;
  const { rows: [t] } = await db.query(`SELECT school_year_id FROM terms WHERE term_id = $1 AND organization_id = $2`, [termId, organizationId]);
  if (!t) return null;
  const list = (await placementsFor(db, organizationId, { studentIds: [studentId], yearId: t.school_year_id })).get(Number(studentId)) || [];
  if (list.length < 2) return null;
  const show = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
  return list.map((p) => ({
    term: p.termName, className: p.className, from: show(p.start), to: p.end ? show(p.end) : "End of term",
    reason: p.endReasonCode === "WITHDRAWN" ? "Left school" : p.reason, note: p.endReasonCode === "WITHDRAWN" ? p.endNote : p.note,
  }));
}

// What the move dialog and the routes read from a request: an effective date inside the current term
// and a reason from the short list. With the feature off, `today` and "Moved class" are used.
function moveChoice(body, term, { on = true, organizationId = null } = {}) {
  const today = todayIso(organizationId);
  const base = { start: today, reason: "Moved class", note: null };
  if (!on) return base;
  const asked = String((body && (body.effectiveDate || body.effective_date)) || "").trim();
  const day = ISO.test(asked) ? clampDate(asked, term && term.s, term && term.e) : today;
  const why = MOVE_REASONS.includes(String((body && (body.moveReason || body.move_reason)) || "")) ? String(body.moveReason || body.move_reason) : "Moved class";
  const note = String((body && (body.moveNote || body.move_note)) || "").trim().slice(0, 500) || null;
  return { start: day, reason: why, note };
}

// The placement options of a class change made through a page: the request's date and reason (held to
// the current term and the short list) while the feature is on, otherwise today and "Moved class".
async function moveOptions(db, req, organizationId) {
  const on = require("./shards/features").isOn("class_placements", { organizationId: Number(organizationId) });
  const term = on ? await require("./enrollmentKeeper").currentTerm(db, organizationId).catch(() => null) : null;
  await primeToday(organizationId);
  const choice = moveChoice(req.body, term, { on, organizationId });
  const user = req.session && (req.session.user || {});
  return { ...choice, changedBy: Number(user.user_id || req.session.userId) || null, source: "class change" };
}

// What the move dialog needs: whether it is on for this school, the current term's dates and today.
async function moveInfo(db, organizationId) {
  const on = require("./shards/features").isOn("class_placements", { organizationId: Number(organizationId) });
  if (!on) return { on: false };
  const term = await require("./enrollmentKeeper").currentTerm(db, organizationId);
  if (!term) return { on: false };
  await primeToday(organizationId);
  return { on: true, start: term.s, end: term.e, today: clampDate(todayIso(organizationId), term.s, term.e), reasons: MOVE_REASONS };
}

module.exports = { moveOptions, moveInfo, historyForPage, REASONS, MOVE_REASONS, reasonOf, reconcile, leave, readmit, placementsFor, forget, moveChoice, clampDate, addDays, todayIso, ready };
