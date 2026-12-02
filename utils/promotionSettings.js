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

module.exports = { carryForward, carryForwardQuietly, carryForwardReportSettings, carryForwardReportSettingsQuietly };
