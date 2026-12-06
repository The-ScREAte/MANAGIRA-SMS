"use strict";

// A test made for several classes or subjects at once is one group (assessments.group_id): editing, locking
// or deleting it changes every class and subject in it. This is the one place that says so (feature
// shared_test_warning): before such a change the server asks for a confirmation, counts what it would touch
// (only what a teacher may change, and how much is outside their classes) and can split chosen classes
// off into a group of their own, keeping their scores and question sets, so a change reaches only them.
//
//   guard(db, req, { organizationId, groupId, termId })
//     -> { ok: true, mode: "all" | "only", pairs, info }   go ahead (mode "only": work on `pairs` after splitOff)
//     -> { ok: false, status, body }                       refused: body.code says why, body.shared has the counts
//
// A request confirms with `sharedScope`: "all" (with `confirmShared`), "class" (with `onlyClassId`) or "mine"
// (a teacher: only the classes and subjects they teach). Nothing is read from the browser but those words.
const features = require("./shards/features");
const classScope = require("./classScope");

const FEATURE = "shared_test_warning";
const SHOWN = 8; // classes named in the warning; the rest are counted

const featureOn = (organizationId) => features.isOn(FEATURE, { organizationId: Number(organizationId) });
const truthy = (value) => value === true || value === "true" || value === "1" || value === 1 || value === "on";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// What a group covers: its classes and subjects, and (for a teacher) which of them are theirs.
async function describe(db, { organizationId, groupId, termId = null, req = null }) {
  const { rows } = await db.query(
    `SELECT a.class_id, a.subject_id, c.class_name, s.subject_name
       FROM assessments a
       LEFT JOIN classes c ON c.class_id = a.class_id
       LEFT JOIN subjects s ON s.subject_id = a.subject_id
      WHERE a.group_id = $1 AND a.organization_id = $2 AND ($3::int IS NULL OR a.term_id = $3)
      ORDER BY COALESCE(c.dashboard_sort_order, 2147483647), c.class_name, c.class_id, s.subject_name`,
    [groupId, Number(organizationId), classScope.idOf(termId)]
  );
  const classes = [];
  const seen = new Set();
  const subjectIds = new Set();
  rows.forEach((row) => {
    const id = Number(row.class_id);
    subjectIds.add(Number(row.subject_id));
    if (!seen.has(id)) { seen.add(id); classes.push({ id, name: row.class_name || "Class" }); }
  });
  const pairs = rows.map((row) => ({ classId: Number(row.class_id), subjectId: Number(row.subject_id) }));

  // Teachers change only the classes and subjects they teach (utils/classScope.js).
  let mine = pairs;
  const scope = req ? await classScope.teacherScope(db, req) : null;
  if (scope) {
    mine = [];
    for (const pair of pairs) {
      if (await classScope.withinScope(db, Number(organizationId), scope, pair)) mine.push(pair);
    }
  }
  const myClassIds = new Set(mine.map((p) => p.classId));
  const mineClasses = classes.filter((c) => myClassIds.has(c.id));
  return {
    mineClasses,
    groupId,
    classCount: classes.length,
    subjectCount: subjectIds.size,
    pairCount: pairs.length,
    shared: classes.length > 1 || subjectIds.size > 1,
    classes: classes.slice(0, SHOWN),
    moreClasses: Math.max(classes.length - SHOWN, 0),
    allClasses: classes,
    pairs,
    mine,
    mineClassCount: myClassIds.size,
    outside: pairs.length - mine.length,
    limited: Boolean(scope),
  };
}

// The sentence the page shows: "This test is shared by 14 classes and 21 subjects."
function sentence(info) {
  const classes = plural(info.classCount, "class", "classes");
  const subjects = plural(info.subjectCount, "subject", "subjects");
  return info.classCount > 1 && info.subjectCount > 1 ? `This test is shared by ${classes} and ${subjects}.`
    : info.classCount > 1 ? `This test is shared by ${classes}.`
    : `This test is shared by ${subjects} in this class.`;
}

// What the browser needs for its dialog (no ids it could be tricked into: the server decides again).
function payload(info) {
  // Someone who may change only some of it is shown (and may choose from) only their own classes.
  const own = info.limited && info.outside > 0;
  const shown = own ? info.mineClasses : info.allClasses;
  return {
    classCount: info.classCount,
    subjectCount: info.subjectCount,
    pairCount: info.pairCount,
    classes: shown.slice(0, SHOWN),
    moreClasses: Math.max(shown.length - SHOWN, 0),
    allClasses: shown,
    mineClassCount: info.mineClassCount,
    outside: info.outside,
    limited: info.limited,
    own,
    sentence: sentence(info),
  };
}

const VERBS = {
  edit: "Your change will update all of them.",
  lock: "This change will update all of them.",
  delete: "Deleting it will remove it from all of them.",
};

async function guard(db, req, { organizationId, groupId, termId = null, verb = "edit" }) {
  if (!featureOn(organizationId)) return { ok: true, mode: "all", pairs: null, info: null };
  const body = req.body && typeof req.body === "object" ? req.body : {};
  // A call that is not a person at a screen (Mira's own confirmed change) has already been confirmed by that person.
  if (req.sharedConfirmed === true) return { ok: true, mode: "all", pairs: null, info: null };

  const info = await describe(db, { organizationId, groupId, termId, req });
  if (!info.shared || !info.pairCount) return { ok: true, mode: "all", pairs: null, info };

  const say = `${sentence(info)} ${VERBS[verb] || VERBS.edit}`;
  const refuse = (status, code, error) => ({ ok: false, status, body: { success: false, error, message: error, code, verb, shared: payload(info) } });
  const scope = String(body.sharedScope || "").trim().toLowerCase();

  if (scope === "all") {
    if (!truthy(body.confirmShared)) return refuse(409, "SHARED_CONFIRM_REQUIRED", say);
    if (info.outside > 0) return refuse(403, "SHARED_OUTSIDE_SCOPE", `${say} ${plural(info.outside, "of them is", "of them are")} not yours, so you can change only your own.`);
    // The page was drawn from a count: a test that changed since is shown again before anything is changed.
    const confirmed = Number.parseInt(body.sharedCount, 10);
    if (Number.isInteger(confirmed) && confirmed !== info.pairCount) return refuse(409, "SHARED_CONFIRM_REQUIRED", `This test changed since you opened it. ${say}`);
    return { ok: true, mode: "all", pairs: null, info };
  }
  if (scope === "class") {
    const classId = classScope.idOf(body.onlyClassId);
    const pairs = info.mine.filter((p) => p.classId === classId);
    if (!classId || !pairs.length) return refuse(403, "SHARED_OUTSIDE_SCOPE", classId && info.pairs.some((p) => p.classId === classId) ? "You can only change the classes and subjects you teach." : "Choose one of the classes this test is shared by.");
    return { ok: true, mode: pairs.length === info.pairCount ? "all" : "only", pairs, info };
  }
  if (scope === "mine") {
    if (!info.limited) return refuse(409, "SHARED_CONFIRM_REQUIRED", say);
    if (!info.mine.length) return refuse(403, "SHARED_OUTSIDE_SCOPE", "You can only change the classes and subjects you teach.");
    return { ok: true, mode: info.mine.length === info.pairCount ? "all" : "only", pairs: info.mine, info };
  }
  // Not confirmed. A teacher with classes outside their own is told so rather than refused silently.
  if (info.outside > 0) return refuse(403, "SHARED_OUTSIDE_SCOPE", `${say} ${plural(info.outside, "of them is", "of them are")} not yours, so you can change only your own.`);
  return refuse(409, "SHARED_CONFIRM_REQUIRED", say);
}

// Moves some of a group's rows (and the question sets on them) into a group of their own, so that a change
// reaches only them. Scores stay with their assessment (they follow assessment_id). Inside the caller's
// transaction. Returns the new group id.
async function splitOff(client, { organizationId, groupId, termId = null, pairs }) {
  if (!pairs || !pairs.length) throw new Error("Nothing to split off.");
  const next = (await client.query("SELECT nextval('assessments_group_id_seq') AS id")).rows[0].id;
  const moved = await client.query(
    `UPDATE assessments SET group_id = $1
      WHERE group_id = $2 AND organization_id = $3 AND ($4::int IS NULL OR term_id = $4)
        AND (class_id, subject_id) IN (SELECT * FROM unnest($5::int[], $6::int[]))
      RETURNING assessment_id`,
    [next, groupId, Number(organizationId), classScope.idOf(termId), pairs.map((p) => p.classId), pairs.map((p) => p.subjectId)]
  );
  if (moved.rowCount) {
    await client.query(
      "UPDATE assessment_question_sets SET group_id = $1 WHERE organization_id = $2 AND assessment_id = ANY($3::int[])",
      [next, Number(organizationId), moved.rows.map((r) => Number(r.assessment_id))]
    );
  }
  return next;
}

// A condition for queries that touch only some of a group's rows: pass the result's `sql` and `values`.
// `alias` is the assessments table's alias; `first` is the number of the first parameter this adds.
function pairFilter(pairs, alias, first) {
  if (!pairs || !pairs.length) return { sql: "", values: [] };
  return {
    sql: ` AND (${alias}.class_id, ${alias}.subject_id) IN (SELECT * FROM unnest($${first}::int[], $${first + 1}::int[]))`,
    values: [pairs.map((p) => p.classId), pairs.map((p) => p.subjectId)],
  };
}

module.exports = { FEATURE, featureOn, describe, guard, splitOff, pairFilter, sentence, payload, SHOWN };
