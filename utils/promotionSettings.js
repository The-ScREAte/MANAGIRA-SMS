"use strict";

// Promotion settings (Report Settings: cut-off, basis, promoted and repeated class, reopen date,
// "Activate promotion") belong to a class and a term, but once a school has set them up they stay
// as they are: a term with no settings of its own for a class starts from that class's settings in
// the term before it (the latest earlier term by start date) and keeps them until someone changes
// them there. Adding only: a row that exists is never overwritten, so a manual change always wins.
// `db` is a pool or a client.
async function carryForward(db, organizationId, termId) {
  if (!organizationId || !termId) return 0;
  const result = await db.query(
    `INSERT INTO status_settings
       (organization_id, class_id, term_id, cut_off_point, promoted_class, repeated_class,
        school_reopen_date, activate_promotion, promotion_basis)
     SELECT DISTINCT ON (c.class_id)
            $1, c.class_id, $2, prev.cut_off_point, prev.promoted_class, prev.repeated_class,
            NULL, COALESCE(prev.activate_promotion, FALSE), COALESCE(prev.promotion_basis, 'percentage')
       FROM terms cur
       JOIN classes c ON c.organization_id = $1
       JOIN status_settings prev ON prev.organization_id = $1 AND prev.class_id = c.class_id AND prev.term_id <> $2
       JOIN terms pt ON pt.term_id = prev.term_id AND pt.organization_id = $1 AND pt.start_date < cur.start_date
      WHERE cur.term_id = $2 AND cur.organization_id = $1
        AND NOT EXISTS (SELECT 1 FROM status_settings own
                         WHERE own.organization_id = $1 AND own.class_id = c.class_id AND own.term_id = $2)
      ORDER BY c.class_id, pt.start_date DESC, prev.id DESC
     ON CONFLICT (organization_id, class_id, term_id) DO NOTHING`,
    [organizationId, termId]
  );
  return result.rowCount || 0;
}

// Never lets a failed carry-forward stop the page it was called from.
function carryForwardQuietly(db, organizationId, termId) {
  return carryForward(db, organizationId, termId).catch((error) => {
    console.error("[promotionSettings] carry forward:", error.message);
    return 0;
  }).then(async (made) => {
    // Who takes each subject carries on too (adding only; utils/studentSubjects.js).
    await require("./studentSubjects").carryToTerm(db, organizationId, termId).catch((error) => {
      console.error("[promotionSettings] carry subjects:", error.message);
    });
    return made;
  });
}

// What the report card prints (report_settings.display_settings) and the grade scale
// (score_remarks) belong to a class and a term too. A term with none of its own for a class starts
// from that class's latest earlier term, so a school sets them up once, not every semester.
// Adding only: a class that already has its own is never touched. The bill dates of the Fees table
// are left blank (they belong to one term's period). `db` is a pool or a client.
const { BoundedMap } = require("./boundedMap");
const recentlyCarried = new BoundedMap(500);

// `defaultScale`: the app's own starting grade scale (printController's buildDefaultScoreRemarkRows).
// A term opened before the carry-over existed was given that default; when it is still exactly the
// default, no report card of the class has been written in it yet, and the term before had the
// school's own scale, it is taken as never set and replaced by the earlier term's.
async function carryForwardReportSettings(db, organizationId, termId, { defaultScale = null } = {}) {
  if (!organizationId || !termId) return 0;
  const key = `${organizationId}:${termId}`;
  if (Date.now() - (recentlyCarried.get(key) || 0) < 60000) return 0;
  recentlyCarried.set(key, Date.now());
  let made = 0;
  const cleared = `CASE WHEN prev.display_settings #> '{sections,paygiraBills,auto}' IS NOT NULL
        THEN jsonb_set(jsonb_set(prev.display_settings, '{sections,paygiraBills,auto,dateFrom}', '""'::jsonb), '{sections,paygiraBills,auto,dateTo}', '""'::jsonb)
        ELSE prev.display_settings END`;
  const latestPrev = `
       FROM terms cur
       JOIN classes c ON c.organization_id = $1 AND c.obsolete_at IS NULL
       JOIN report_settings prev ON prev.organization_id = $1 AND prev.class_id = c.class_id
            AND prev.term_id > 0 AND prev.term_id <> $2 AND prev.display_settings IS NOT NULL
            AND prev.display_settings ? 'columns'
       JOIN terms pt ON pt.term_id = prev.term_id AND pt.organization_id = $1 AND pt.start_date < cur.start_date
      WHERE cur.term_id = $2 AND cur.organization_id = $1`;
  // A class with no row at all.
  made += (await db.query(
    `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
     SELECT DISTINCT ON (c.class_id) $1, c.class_id, $2, ${cleared}
     ${latestPrev}
        AND NOT EXISTS (SELECT 1 FROM report_settings own WHERE own.organization_id = $1 AND own.class_id = c.class_id AND own.term_id = $2)
      ORDER BY c.class_id, pt.start_date DESC
     ON CONFLICT (organization_id, class_id, term_id) DO NOTHING`,
    [organizationId, termId]
  )).rowCount || 0;
  // A row that holds nothing but the classroom remark types (or nothing): take the rest, keep those.
  made += (await db.query(
    `UPDATE report_settings own
        SET display_settings = jsonb_set(src.ds, '{sections,classroomRemarkTypes}',
              COALESCE(own.display_settings #> '{sections,classroomRemarkTypes}', src.ds #> '{sections,classroomRemarkTypes}', '[]'::jsonb), TRUE)
       FROM (SELECT DISTINCT ON (c.class_id) c.class_id, ${cleared} AS ds
             ${latestPrev}
             ORDER BY c.class_id, pt.start_date DESC) src
      WHERE own.organization_id = $1 AND own.term_id = $2 AND own.class_id = src.class_id
        AND (own.display_settings IS NULL
             OR (NOT own.display_settings ? 'columns'
                 AND COALESCE(own.display_settings -> 'sections', '{}'::jsonb) - 'classroomRemarkTypes' = '{}'::jsonb))`,
    [organizationId, termId]
  )).rowCount || 0;
  if (Array.isArray(defaultScale) && defaultScale.length) {
    made += (await db.query(
      `WITH def AS (
         SELECT string_agg((d.f)::float8 || '-' || (d.t)::float8 || '|' || COALESCE(d.g, '') || '|' || COALESCE(d.r, ''), ',' ORDER BY d.f) AS sig
           FROM jsonb_to_recordset($3::jsonb) AS d(f numeric, t numeric, g text, r text)),
       sigs AS (
         SELECT sr.class_id, sr.term_id,
                string_agg((sr.from_percentage)::float8 || '-' || (sr.to_percentage)::float8 || '|' || COALESCE(sr.grade_label, '') || '|' || COALESCE(sr.remark, ''), ',' ORDER BY sr.from_percentage) AS sig
           FROM score_remarks sr
          WHERE sr.organization_id = $1
          GROUP BY sr.class_id, sr.term_id),
       stale AS (
         SELECT own.class_id
           FROM sigs own
           CROSS JOIN def
           JOIN terms cur ON cur.term_id = $2 AND cur.organization_id = $1
          WHERE own.term_id = $2 AND own.sig = def.sig
            AND NOT EXISTS (SELECT 1 FROM student_reports rep WHERE rep.organization_id = $1 AND rep.class_id = own.class_id AND rep.term_id = $2)
            AND (SELECT prev.sig FROM sigs prev JOIN terms pt ON pt.term_id = prev.term_id AND pt.organization_id = $1
                  WHERE prev.class_id = own.class_id AND prev.term_id <> $2 AND pt.start_date < cur.start_date
                  ORDER BY pt.start_date DESC LIMIT 1) <> def.sig)
       DELETE FROM score_remarks sr USING stale
        WHERE sr.organization_id = $1 AND sr.term_id = $2 AND sr.class_id = stale.class_id`,
      [organizationId, termId, JSON.stringify(defaultScale.map((row) => ({ f: row.from, t: row.to, g: row.gradeLabel, r: row.remark })))]
    )).rowCount ? 1 : 0;
  }
  // The grade scale: only where the class has no bands in this term and didn't clear them on purpose.
  made += (await db.query(
    `WITH pick AS (
       SELECT DISTINCT ON (c.class_id) c.class_id, sr.term_id AS from_term
         FROM terms cur
         JOIN classes c ON c.organization_id = $1 AND c.obsolete_at IS NULL
         JOIN score_remarks sr ON sr.organization_id = $1 AND sr.class_id = c.class_id AND sr.term_id <> $2
         JOIN terms pt ON pt.term_id = sr.term_id AND pt.organization_id = $1 AND pt.start_date < cur.start_date
        WHERE cur.term_id = $2 AND cur.organization_id = $1
          AND NOT EXISTS (SELECT 1 FROM score_remarks own WHERE own.organization_id = $1 AND own.class_id = c.class_id AND own.term_id = $2)
          AND NOT EXISTS (SELECT 1 FROM score_remark_default_state st WHERE st.organization_id = $1 AND st.class_id = c.class_id AND st.term_id = $2 AND st.defaults_suppressed)
        ORDER BY c.class_id, pt.start_date DESC)
     INSERT INTO score_remarks (organization_id, class_id, remark, from_percentage, to_percentage, term_id, grade_label)
     SELECT $1, sr.class_id, sr.remark, sr.from_percentage, sr.to_percentage, $2, sr.grade_label
       FROM pick JOIN score_remarks sr ON sr.organization_id = $1 AND sr.class_id = pick.class_id AND sr.term_id = pick.from_term
     ON CONFLICT DO NOTHING`,
    [organizationId, termId]
  )).rowCount || 0;
  return made;
}

function carryForwardReportSettingsQuietly(db, organizationId, termId, options) {
  return carryForwardReportSettings(db, organizationId, termId, options).catch((error) => {
    console.error("[promotionSettings] report settings carry forward:", error.message);
    return 0;
  });
}

// A class "has a promotion rule" when any of these is set (the same test the Report Settings class list uses).
const HAS_RULE_SQL = `(s.promoted_class IS NOT NULL OR s.repeated_class IS NOT NULL OR s.cut_off_point IS NOT NULL OR s.school_reopen_date IS NOT NULL)`;

// Copies one class's cut-off and how it is measured (percentage or overall score) to other classes of the same
// term, for the school that asked. Never over a class that already has a rule (decided inside the statement, so
// two presses at once can't overwrite one either). The promoted and repeated class belong to each class (the class
// they move on to), so they are left empty: the school chooses them. `allowed` is a Set of class ids a teacher may
// work on, or null for everyone. Returns { copied: [class ids], skipped: number } or { error }.
async function copyRules(db, { organizationId, termId, sourceClassId, classIds, allowed = null }) {
  const org = Number(organizationId);
  const term = Number(termId);
  const source = Number(sourceClassId);
  const wanted = [...new Set((Array.isArray(classIds) ? classIds : []).map(Number).filter((id) => Number.isInteger(id) && id > 0 && id !== source))];
  if (!Number.isInteger(org) || org <= 0 || !Number.isInteger(term) || term <= 0 || !Number.isInteger(source) || source <= 0) return { error: "Choose the class to copy from." };
  if (!wanted.length) return { error: "Choose at least one class to copy to." };
  if (wanted.length > 500) return { error: "Choose fewer classes at a time." };
  if (allowed && (!allowed.has(source) || wanted.some((id) => !allowed.has(id)))) return { error: "You can only copy between your own classes." };
  const termOk = await db.query("SELECT 1 FROM terms WHERE term_id = $1 AND organization_id = $2", [term, org]);
  if (!termOk.rowCount) return { error: "That term isn't part of this school." };
  const from = await db.query(
    `SELECT cut_off_point FROM status_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3 AND cut_off_point IS NOT NULL`,
    [org, term, source]
  );
  if (!from.rowCount) return { error: "That class has no cut-off to copy yet. Save its promotion rule first." };
  const made = await db.query(
    `WITH src AS (
       SELECT cut_off_point, COALESCE(promotion_basis, 'percentage') AS basis
         FROM status_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3 AND cut_off_point IS NOT NULL),
     targets AS (
       SELECT c.class_id FROM classes c
        WHERE c.organization_id = $1 AND c.obsolete_at IS NULL AND c.class_id = ANY($4::int[])
          AND NOT EXISTS (SELECT 1 FROM status_settings s WHERE s.organization_id = $1 AND s.term_id = $2 AND s.class_id = c.class_id AND ${HAS_RULE_SQL}))
     INSERT INTO status_settings (organization_id, class_id, term_id, cut_off_point, promotion_basis, activate_promotion)
     SELECT $1, t.class_id, $2, src.cut_off_point, src.basis, FALSE FROM targets t CROSS JOIN src
     ON CONFLICT (organization_id, class_id, term_id) DO UPDATE
        SET cut_off_point = EXCLUDED.cut_off_point, promotion_basis = EXCLUDED.promotion_basis
      WHERE status_settings.promoted_class IS NULL AND status_settings.repeated_class IS NULL
        AND status_settings.cut_off_point IS NULL AND status_settings.school_reopen_date IS NULL
     RETURNING class_id`,
    [org, term, source, wanted]
  );
  const copied = made.rows.map((row) => Number(row.class_id));
  return { copied, skipped: wanted.length - copied.length };
}

module.exports = { copyRules, carryForward, carryForwardQuietly, carryForwardReportSettings, carryForwardReportSettingsQuietly };
