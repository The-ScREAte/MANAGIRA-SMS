"use strict";

// What is attached to a staff account, so it is never deleted while anything points at it
// (Admin › delete user). Deleting a user used to clear "created by", "marked by" and "received by"
// on scores, attendance, payments and bills, remove their classes and subjects and hand their
// documents to someone else: the record of who did the work was lost. Now any row that points at
// them keeps the account; putting them on hold, or removing them from the school's staff, keeps
// every record.
//
// Every foreign key to users(user_id) is counted (read from the catalog, so a new table is covered
// without a change here), plus the staff history, which has no foreign key. Only the account's own
// settings don't count: they belong to the account and go with it.

const OWN_SETTINGS = new Set([
  "user_permissions",
  "user_email_preferences",
  "user_feature_flags",
  "user_mailroom_classes",
  "staff_access_seen",
  "staff_about",
  "personal_event_tags",
  "school_event_tags",
  "calendar_shares",
  "admins",
]);

const LABELS = {
  user_classes: ["class assignment", "class assignments"],
  user_subjects: ["subject assignment", "subject assignments"],
  term_staff_history: ["teaching record", "teaching records"],
  assessment_results: ["score they entered", "scores they entered"],
  assessments: ["assessment they made", "assessments they made"],
  attendance_records: ["attendance record they marked", "attendance records they marked"],
  documents: ["document they own", "documents they own"],
  students: ["student they added", "students they added"],
  classes: ["class they made", "classes they made"],
  subjects: ["subject they made", "subjects they made"],
  finance_payments: ["payment they received", "payments they received"],
  finance_bills: ["bill", "bills"],
  org_task_assignees: ["task assigned to them", "tasks assigned to them"],
  transport_drivers: ["driver record", "driver records"],
  transport_trip_sessions: ["bus trip", "bus trips"],
  transport_driver_reports: ["driver report", "driver reports"],
  class_activities: ["class activity", "class activities"],
  staff_role_history: ["role history entry", "role history entries"],
  users: ["person they supervise", "people they supervise"],
};
const labelFor = (table, n) => {
  const pair = LABELS[table];
  if (pair) return pair[n === 1 ? 0 : 1];
  const words = table.replace(/_/g, " ");
  return n === 1 ? `${words} record` : `${words} records`;
};

const FK_SQL = `
  SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
   WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND array_length(c.conkey, 1) = 1`;

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

// [{ count, text }], largest first, e.g. [{ count: 72, text: "72 scores they entered" }].
async function attachedToUser(db, userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return [];
  const { rows: keys } = await db.query(FK_SQL);
  const sources = keys.filter((k) => !OWN_SETTINGS.has(k.tbl.replace(/^public\./, "").replace(/"/g, "")));
  const history = await db.query("SELECT to_regclass('public.term_staff_history') IS NOT NULL AS here");
  if (history.rows[0] && history.rows[0].here) sources.push({ tbl: "term_staff_history", col: "user_id" });
  if (!sources.length) return [];
  // One statement for every source.
  const parts = sources.map((s, i) => `SELECT ${i} AS i, COUNT(*)::int AS n FROM ${s.tbl.split(".").map((p) => ident(p.replace(/"/g, ""))).join(".")} WHERE ${ident(s.col)} = $1`);
  const { rows } = await db.query(parts.join(" UNION ALL "), [id]);
  const byTable = new Map();
  for (const row of rows) {
    const n = Number(row.n) || 0;
    if (!n) continue;
    const table = sources[row.i].tbl.replace(/^public\./, "").replace(/"/g, "");
    byTable.set(table, (byTable.get(table) || 0) + n);
  }
  return Array.from(byTable, ([table, count]) => ({ count, text: `${count.toLocaleString("en-US")} ${labelFor(table, count)}` }))
    .sort((a, b) => b.count - a.count);
}

function attachedMessage(name, records) {
  const shown = records.slice(0, 5).map((r) => r.text);
  if (records.length > 5) shown.push(`${records.length - 5} more kind${records.length - 5 === 1 ? "" : "s"} of record`);
  const list = shown.length <= 1 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
  return `${name} can't be deleted because records are attached: ${list}. Put them on hold or remove them from the school's staff instead; their records stay as they are.`;
}

module.exports = { attachedToUser, attachedMessage, OWN_SETTINGS };
