"use strict";

// "Also use for other classes" in Report Settings: one route family (GET /print/applyPart/targets, POST
// /print/applyPart) for the three parts of a class's settings. Each part copies exactly its own settings from the
// class being edited to the classes the person ticks, for the same term:
//   promotion  the cut-off and how it is measured (percentage or overall score). The class a student moves up to
//              and the class they repeat belong to each class, so they, the reopen date and the on / off switch
//              stay as the destination has them.
//   grades     the grade bands: letters, ranges and remarks (and whether grades print as letters or numbers).
//   prints     the "What prints on report cards" choices: columns, sections and the total each subject is out of.
//              What belongs to the class itself stays: which assessments are ticked (they have the class's own
//              names), the remark types, the teachers' subjects and the fees.
// A destination that already has the part is only changed when the person ticked it on purpose (`confirmed`):
// the picker tags it "has a rule" and never selects it with Select all. Only this school's classes and terms
// are touched, a teacher only between their own classes (`allowed`), and a class whose grade bands are locked is
// skipped. One request is one apply (the activity log's one line).

const PARTS = Object.freeze(["promotion", "grades", "prints"]);
const { UNIFORM_SUBJECT_SCALING_TERM_ID, normalizeUniformSubjectScaling } = require("./uniformSubjectScaling");

const HAS_RULE_SQL = `(s.promoted_class IS NOT NULL OR s.repeated_class IS NOT NULL OR s.cut_off_point IS NOT NULL OR s.school_reopen_date IS NOT NULL)`;
// Sections that belong to the class (or to another part) and are never copied by "What prints".
const PRINTS_KEEPS = new Set(["classroomRemarkTypes", "paygiraBills", "gradePresentation", "uniformSubjectScaling"]);

const ids = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];

function check({ part, organizationId, termId, sourceClassId }) {
  if (!PARTS.includes(part)) return "Choose what to apply.";
  const org = Number(organizationId);
  const term = Number(termId);
  const source = Number(sourceClassId);
  if (![org, term, source].every((n) => Number.isInteger(n) && n > 0)) return "Choose the class to copy from.";
  return null;
}

async function schoolHas(db, { organizationId, termId, wanted }) {
  const term = await db.query("SELECT 1 FROM terms WHERE term_id = $1 AND organization_id = $2", [termId, organizationId]);
  if (!term.rowCount) return { error: "That term isn't part of this school." };
  const classes = await db.query(
    "SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL AND class_id = ANY($2::int[])",
    [organizationId, wanted]
  );
  if (classes.rowCount !== wanted.length) return { error: "Choose classes from this school." };
  return { classes: classes.rows };
}

// Which of `classIds` already have this part set in this term.
async function havePart(db, { part, organizationId, termId, classIds }) {
  if (!classIds.length) return new Set();
  let rows;
  if (part === "promotion") {
    ({ rows } = await db.query(
      `SELECT s.class_id FROM status_settings s WHERE s.organization_id = $1 AND s.term_id = $2 AND s.class_id = ANY($3::int[]) AND ${HAS_RULE_SQL}`,
      [organizationId, termId, classIds]
    ));
  } else if (part === "grades") {
    ({ rows } = await db.query(
      "SELECT DISTINCT class_id FROM score_remarks WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])",
      [organizationId, termId, classIds]
    ));
  } else {
    ({ rows } = await db.query(
      `SELECT class_id FROM report_settings
        WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])
          AND (display_settings -> 'columns' IS NOT NULL
               OR (display_settings -> 'sections' IS NOT NULL AND (display_settings -> 'sections') - 'classroomRemarkTypes' <> '{}'::jsonb))`,
      [organizationId, termId, classIds]
    ));
  }
  return new Set(rows.map((row) => Number(row.class_id)));
}

// The picker's list: every class of the school but the source, whether it already has the part.
async function targets(db, { part, organizationId, termId, sourceClassId, allowed = null }) {
  const problem = check({ part, organizationId, termId, sourceClassId });
  if (problem) return { error: problem };
  const org = Number(organizationId);
  const term = Number(termId);
  const source = Number(sourceClassId);
  const termOk = await db.query("SELECT 1 FROM terms WHERE term_id = $1 AND organization_id = $2", [term, org]);
  if (!termOk.rowCount) return { error: "That term isn't part of this school." };
  if (allowed && !allowed.has(source)) return { error: "You can only copy between your own classes." };
  const { rows } = await db.query(
    "SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND obsolete_at IS NULL AND class_id <> $2 ORDER BY COALESCE(dashboard_sort_order, 2147483647), class_name, class_id",
    [org, source]
  );
  const visible = rows.filter((row) => !allowed || allowed.has(Number(row.class_id)));
  const have = await havePart(db, { part, organizationId: org, termId: term, classIds: visible.map((row) => Number(row.class_id)) });
  return { classes: visible.map((row) => ({ id: Number(row.class_id), name: row.class_name, has: have.has(Number(row.class_id)) })) };
}

async function copyPromotion(db, { organizationId, termId, source, wanted }) {
  const from = await db.query(
    "SELECT cut_off_point, COALESCE(promotion_basis, 'percentage') AS basis FROM status_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3 AND cut_off_point IS NOT NULL",
    [organizationId, termId, source]
  );
  if (!from.rowCount) return { error: "That class has no cut-off to copy yet. Save its promotion rule first." };
  const made = await db.query(
    `INSERT INTO status_settings (organization_id, class_id, term_id, cut_off_point, promotion_basis, activate_promotion)
     SELECT $1, c, $2, $3, $4, FALSE FROM unnest($5::int[]) AS c
     ON CONFLICT (organization_id, class_id, term_id) DO UPDATE
        SET cut_off_point = EXCLUDED.cut_off_point, promotion_basis = EXCLUDED.promotion_basis
     RETURNING class_id`,
    [organizationId, termId, from.rows[0].cut_off_point, from.rows[0].basis, wanted]
  );
  return { applied: made.rows.map((row) => Number(row.class_id)) };
}

async function copyGrades(db, { organizationId, termId, source, wanted }) {
  const bands = await db.query("SELECT 1 FROM score_remarks WHERE organization_id = $1 AND term_id = $2 AND class_id = $3 LIMIT 1", [organizationId, termId, source]);
  if (!bands.rowCount) return { error: "That class has no grade scale to copy yet. Save its grade scale first." };
  const locked = await db.query(
    "SELECT DISTINCT class_id FROM score_remark_rule_locks WHERE organization_id = $1 AND term_id = $2 AND is_locked = TRUE AND class_id = ANY($3::int[])",
    [organizationId, termId, wanted]
  ).catch(() => ({ rows: [] }));
  const lockedIds = new Set(locked.rows.map((row) => Number(row.class_id)));
  const open = wanted.filter((id) => !lockedIds.has(id));
  if (!open.length) return { applied: [], locked: lockedIds.size };
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM score_remarks WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])", [organizationId, termId, open]);
    await client.query(
      `INSERT INTO score_remarks (organization_id, class_id, remark, from_percentage, to_percentage, term_id, grade_label)
       SELECT $1, c, sr.remark, sr.from_percentage, sr.to_percentage, $2, sr.grade_label
         FROM unnest($4::int[]) AS c
         JOIN score_remarks sr ON sr.organization_id = $1 AND sr.term_id = $2 AND sr.class_id = $3`,
      [organizationId, termId, source, open]
    );
    // The class's way of printing grades (letters, numbers or both) goes with its bands.
    const mode = await client.query("SELECT display_settings #> '{sections,gradePresentation}' AS g FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3", [organizationId, termId, source]);
    const presentation = mode.rows[0] && mode.rows[0].g && typeof mode.rows[0].g === "object" ? mode.rows[0].g : null;
    if (presentation) {
      await client.query(
        `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
         SELECT $1, c, $2, jsonb_build_object('sections', jsonb_build_object('gradePresentation', ($4::jsonb) || jsonb_build_object('applyToClasses', jsonb_build_array(c))))
           FROM unnest($3::int[]) AS c
         ON CONFLICT (organization_id, class_id, term_id) DO UPDATE
           SET display_settings = jsonb_set(COALESCE(report_settings.display_settings, '{}'::jsonb), '{sections}',
                 COALESCE(report_settings.display_settings -> 'sections', '{}'::jsonb) || jsonb_build_object('gradePresentation', EXCLUDED.display_settings #> '{sections,gradePresentation}'), TRUE)`,
        [organizationId, termId, open, JSON.stringify(presentation)]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return { applied: open, locked: lockedIds.size };
}

async function copyPrints(db, { organizationId, termId, source, wanted }) {
  const from = await db.query("SELECT display_settings FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3", [organizationId, termId, source]);
  const saved = from.rows[0] && from.rows[0].display_settings && typeof from.rows[0].display_settings === "object" ? from.rows[0].display_settings : null;
  const persistent = await db.query("SELECT display_settings FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = $3", [organizationId, UNIFORM_SUBJECT_SCALING_TERM_ID, source]);
  const scaling = normalizeUniformSubjectScaling(
    (persistent.rows[0] && persistent.rows[0].display_settings && persistent.rows[0].display_settings.sections && persistent.rows[0].display_settings.sections.uniformSubjectScaling)
    || (saved && saved.sections && saved.sections.uniformSubjectScaling)
  );
  const columns = saved && saved.columns && typeof saved.columns === "object"
    ? Object.fromEntries(Object.entries(saved.columns).filter(([key]) => !key.endsWith("_items")))
    : null;
  const sections = saved && saved.sections && typeof saved.sections === "object"
    ? Object.fromEntries(Object.entries(saved.sections).filter(([key]) => !PRINTS_KEEPS.has(key)))
    : {};
  if (sections.classTeachers && typeof sections.classTeachers === "object") sections.classTeachers = { ...sections.classTeachers, subjectIds: [] };
  if (!columns && !Object.keys(sections).length && !scaling.enabled) return { error: "Save this class's choices first." };

  const existing = await db.query(
    "SELECT class_id, display_settings FROM report_settings WHERE organization_id = $1 AND term_id = $2 AND class_id = ANY($3::int[])",
    [organizationId, termId, wanted]
  );
  const current = new Map(existing.rows.map((row) => [Number(row.class_id), row.display_settings && typeof row.display_settings === "object" ? row.display_settings : {}]));
  const rowClasses = [];
  const rowSettings = [];
  const scalingSettings = [];
  for (const id of wanted) {
    const own = current.get(id) || {};
    const ownSections = own.sections && typeof own.sections === "object" ? own.sections : {};
    const kept = {};
    PRINTS_KEEPS.forEach((key) => { if (key !== "uniformSubjectScaling" && ownSections[key] !== undefined) kept[key] = ownSections[key]; });
    const next = { ...own, sections: { ...kept, ...sections, uniformSubjectScaling: { ...scaling, applyToClasses: [id] } } };
    if (columns) {
      const ownColumns = own.columns && typeof own.columns === "object" ? own.columns : {};
      const keptItems = Object.fromEntries(Object.entries(ownColumns).filter(([key]) => key.endsWith("_items")));
      next.columns = { ...columns, ...keptItems };
    }
    rowClasses.push(id);
    rowSettings.push(JSON.stringify(next));
    scalingSettings.push(JSON.stringify({ sections: { uniformSubjectScaling: { ...scaling, applyToClasses: [id] } } }));
  }
  await db.query(
    `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
     SELECT $1, t.class_id, $2, t.settings::jsonb FROM unnest($3::int[], $4::text[]) AS t(class_id, settings)
     ON CONFLICT (organization_id, class_id, term_id) DO UPDATE SET display_settings = EXCLUDED.display_settings`,
    [organizationId, termId, rowClasses, rowSettings]
  );
  // The total each subject is out of is kept for every term (its own row), as the main save keeps it.
  await db.query(
    `INSERT INTO report_settings (organization_id, class_id, term_id, display_settings)
     SELECT $1, t.class_id, $2, t.settings::jsonb FROM unnest($3::int[], $4::text[]) AS t(class_id, settings)
     ON CONFLICT (organization_id, class_id, term_id) DO UPDATE SET display_settings = jsonb_set(
       COALESCE(report_settings.display_settings, '{}'::jsonb), '{sections}',
       COALESCE(report_settings.display_settings -> 'sections', '{}'::jsonb)
         || jsonb_build_object('uniformSubjectScaling', EXCLUDED.display_settings #> '{sections,uniformSubjectScaling}'), TRUE)`,
    [organizationId, UNIFORM_SUBJECT_SCALING_TERM_ID, rowClasses, scalingSettings]
  );
  return { applied: rowClasses };
}

// Applies one part. `confirmed` is the destinations that already have it which the person ticked on purpose.
// Returns { applied: [class ids], skipped: { has, locked } } or { error }.
async function apply(db, { part, organizationId, termId, sourceClassId, classIds, confirmed = [], allowed = null }) {
  const problem = check({ part, organizationId, termId, sourceClassId });
  if (problem) return { error: problem };
  const org = Number(organizationId);
  const term = Number(termId);
  const source = Number(sourceClassId);
  const raw = Array.isArray(classIds) ? classIds : [];
  if (raw.some((id) => !Number.isInteger(Number(id)) || Number(id) <= 0 || String(id).trim() === "")) return { error: "Choose classes from this school." };
  const wanted = ids(raw).filter((id) => id !== source);
  if (!wanted.length) return { error: "Choose at least one class to copy to." };
  if (wanted.length > 500) return { error: "Choose fewer classes at a time." };
  if (allowed && (!allowed.has(source) || wanted.some((id) => !allowed.has(id)))) return { error: "You can only copy between your own classes." };
  const owned = await schoolHas(db, { organizationId: org, termId: term, wanted: [...new Set([source, ...wanted])] });
  if (owned.error) return owned;
  const sure = new Set(ids(confirmed));
  const have = await havePart(db, { part, organizationId: org, termId: term, classIds: wanted });
  const goes = wanted.filter((id) => !have.has(id) || sure.has(id));
  const skippedHas = wanted.length - goes.length;
  if (!goes.length) return { applied: [], skipped: { has: skippedHas, locked: 0 } };
  const run = part === "promotion" ? copyPromotion : part === "grades" ? copyGrades : copyPrints;
  const done = await run(db, { organizationId: org, termId: term, source, wanted: goes });
  if (done.error) return done;
  return { applied: done.applied, skipped: { has: skippedHas, locked: done.locked || 0 } };
}

const HAS_WORDS = { promotion: "a rule", grades: "a scale", prints: "choices" };
function message(result, part) {
  const n = result.applied.length;
  const bits = [n ? `Applied to ${n} ${n === 1 ? "class" : "classes"}.` : "Nothing was applied."];
  if (result.skipped.has) bits.push(`${result.skipped.has} with ${HAS_WORDS[part] || "it"} already ${result.skipped.has === 1 ? "was" : "were"} left as ${result.skipped.has === 1 ? "it is" : "they are"}.`);
  if (result.skipped.locked) bits.push(`${result.skipped.locked} with locked grades ${result.skipped.locked === 1 ? "was" : "were"} left out.`);
  return bits.join(" ");
}

module.exports = { PARTS, apply, targets, havePart, message };
