"use strict";
// Turns the database's catalog and the decisions in manifest.js into the list of tables an export
// reads. Every school-owned table comes from utils/shards/schoolTables.js (`classifyTable`): the same
// registry, and the same way of reaching a school's rows, that a move between shards uses. A row is
// reached only through that table's own filter (organization_id, or a link written with `via(...)`
// to a parent that has one), never through a bare column that could match another school's rows.
const { classifyTable } = require("../shards/schoolTables");
const manifest = require("./manifest");
const { columnPlan } = require("./serialize");

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
// The ids are checked integers (cursors can't take bound values).
const withSchool = (sql, orgId) => {
  if (!Number.isSafeInteger(orgId) || orgId <= 0) throw new Error("A school id is a positive whole number.");
  return sql.replace(/\$1\b/g, String(orgId)).replace(/\$2\b/g, "NULL");
};

// What the export does with one table of the catalog: { table, include, area, why }.
function decide(name, columnNames) {
  const kind = classifyTable(name, columnNames);
  if (!kind) return { table: name, include: false, group: "undecided", why: "Nobody has decided whether this table belongs to a school: add it to utils/shards/schoolTables.js." };
  if (kind.kind === "platform") {
    const why = manifest.platformReason(name);
    return { table: name, include: false, group: why ? "platform" : "undecided", why: why || "A Managira table with no reason written in utils/schoolExport/manifest.js (PLATFORM_GROUPS)." };
  }
  const excluded = manifest.EXCLUDED_TABLES[name];
  if (excluded) return { table: name, include: false, group: excluded.kind, why: excluded.reason };
  return { table: name, include: true, area: manifest.areaOf(name), kind };
}

// Which columns leave: the decided ones, and any name that looks like a credential nobody has decided.
function columnsFor(name, columns) {
  const out = [];
  const left = [];
  const decided = manifest.EXCLUDED_COLUMNS[name] || {};
  for (const column of columns) {
    if (Object.hasOwn(decided, column.name)) { left.push({ name: column.name, reason: decided[column.name] }); continue; }
    if (manifest.SECRET_PATTERN.test(column.name) && !Object.hasOwn(manifest.KEPT_LOOKALIKES, `${name}.${column.name}`)) {
      left.push({ name: column.name, reason: "The name looks like a credential and nobody has decided yet, so it was left out." });
      continue;
    }
    out.push({ name: column.name, type: column.type, required: column.required, ...columnPlan(column.name, column.type) });
  }
  return { columns: out, left };
}

// The plan for one school: every decision, and for each exported table its columns and SELECT.
function buildPlan(catalog, { orgId, areas = null } = {}) {
  const wanted = areas ? new Set(areas) : null;
  const tables = [];
  const skipped = [];
  const notChosen = [];
  [...catalog.tables.keys()].sort().forEach((name) => {
    const entry = catalog.tables.get(name);
    const decision = decide(name, entry.columns.map((c) => c.name));
    if (!decision.include) { skipped.push(decision); return; }
    if (wanted && !wanted.has(decision.area)) { notChosen.push({ table: name, area: decision.area }); return; }
    const { columns, left } = columnsFor(name, entry.columns);
    const where = withSchool(decision.kind.where("t"), orgId);
    const fks = catalog.foreignKeys.filter((fk) => fk.child === name);
    tables.push({
      name,
      area: decision.area,
      description: manifest.DESCRIPTIONS[name] || "",
      columns,
      leftOut: left,
      primaryKey: entry.primaryKey,
      foreignKeys: fks.map((fk) => ({ columns: fk.columns, references: fk.parent, referenceColumns: fk.parent_columns })),
      from: `${ident(name)} t WHERE ${where}`,
      select: columns.map((c) => `${c.sql} AS ${ident(c.name)}`).join(", "),
    });
  });
  return { tables, skipped, notChosen };
}

// For the tests: every table of a catalog with what happens to it.
function decisionsFor(catalog) {
  return [...catalog.tables.keys()].sort().map((name) => decide(name, catalog.tables.get(name).columns.map((c) => c.name)));
}

module.exports = { buildPlan, decide, decisionsFor, columnsFor, withSchool, ident };
