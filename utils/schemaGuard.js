"use strict";

// Pages and start-up code still keep their tables up to date with statements such as
// "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS ...", "CREATE INDEX IF NOT EXISTS ..." and
// "VALIDATE CONSTRAINT ...". config/db.js runs each once per process, but every new server (each
// deploy) still ran about 230 of them, and ALTER TABLE takes the table's strongest lock even when
// it changes nothing: one slow query on organizations and every page queued behind it.
//
// `alreadyDone(sql, query)` answers from one read of the catalog whether a statement would change
// nothing, so it can be skipped. It is conservative: only the forms below are understood, and a
// statement (or a script of several) is skipped only when every part is proven done. Anything else
// (DO blocks, functions, ADD CONSTRAINT, data changes) runs as before. The catalog read is kept until
// a statement actually runs, then read again, so a drop followed by an add is never misjudged.

const IDENT = String.raw`(?:"[^"]+"|[a-z_][a-z0-9_$]*)`;
const NAME = String.raw`(?:(?:public|"public")\.)?(${IDENT})`;
const ident = (raw) => (raw.startsWith('"') ? raw.slice(1, -1) : raw.toLowerCase());

let generation = 0;
let snapshot = null; // { generation, promise }

const CATALOG_SQL = `
  SELECT
    (SELECT COALESCE(json_agg(c.relname), '[]'::json) FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r','p','i','I','S','v','m','f')) AS rel,
    (SELECT COALESCE(json_agg(json_build_array(c.relname, a.attname, a.attnotnull, pg_get_expr(d.adbin, d.adrelid))), '[]'::json)
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = current_schema() AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped) AS col,
    (SELECT COALESCE(json_agg(json_build_array(c.relname, k.conname, k.convalidated)), '[]'::json)
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema()) AS con,
    (SELECT COALESCE(json_agg(extname), '[]'::json) FROM pg_extension) AS ext`;

function catalog(query) {
  if (snapshot && snapshot.generation === generation) return snapshot.promise;
  const mine = generation;
  const promise = query(CATALOG_SQL).then(({ rows }) => {
    const r = rows[0] || {};
    const cols = new Map();
    for (const [table, column, notNull, def] of r.col || []) cols.set(`${table}.${column}`, { notNull, def });
    const cons = new Map();
    for (const [table, name, validated] of r.con || []) cons.set(`${table}.${name}`, validated);
    return { rel: new Set(r.rel || []), cols, cons, ext: new Set(r.ext || []) };
  });
  snapshot = { generation: mine, promise };
  // A failed read is never kept: the statement just runs.
  promise.catch(() => { if (snapshot && snapshot.promise === promise) snapshot = null; });
  return promise;
}

// A statement ran (or may have): what was read before can't be trusted any more.
function changed() {
  generation += 1;
  snapshot = null;
}

// Splits on commas (or semicolons) that are outside brackets and quotes.
function splitTop(text, sep) {
  const parts = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === sep && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const sameDefault = (stored, wanted) => {
  if (stored == null) return false;
  const a = String(stored).trim().toLowerCase();
  const b = String(wanted).trim().toLowerCase();
  return a === b || a.startsWith(b + "::");
};

// One ALTER TABLE action on `table`: true when it would change nothing, null when not understood.
function actionDone(action, table, cat) {
  const a = action.replace(/\s+/g, " ").trim();
  let m;
  if ((m = a.match(new RegExp(`^add (?:column )?if not exists (${IDENT})\\b`, "i")))) return cat.cols.has(`${table}.${ident(m[1])}`);
  if ((m = a.match(new RegExp(`^validate constraint (${IDENT})$`, "i")))) return cat.cons.get(`${table}.${ident(m[1])}`) === true;
  if ((m = a.match(new RegExp(`^drop constraint if exists (${IDENT})(?: (?:cascade|restrict))?$`, "i")))) return !cat.cons.has(`${table}.${ident(m[1])}`);
  if ((m = a.match(new RegExp(`^drop (?:column )?if exists (${IDENT})(?: (?:cascade|restrict))?$`, "i")))) return !cat.cols.has(`${table}.${ident(m[1])}`);
  if ((m = a.match(new RegExp(`^alter (?:column )?(${IDENT}) (drop|set) not null$`, "i")))) {
    const col = cat.cols.get(`${table}.${ident(m[1])}`);
    return col ? col.notNull === (m[2].toLowerCase() === "set") : false;
  }
  if ((m = a.match(new RegExp(`^alter (?:column )?(${IDENT}) set default (.+)$`, "i")))) {
    const col = cat.cols.get(`${table}.${ident(m[1])}`);
    return col ? sameDefault(col.def, m[2]) : false;
  }
  return null;
}

// One statement: true when done, false when it must run, null when not understood.
function statementDone(statement, cat) {
  const s = statement.replace(/\s+/g, " ").trim();
  let m;
  if ((m = s.match(new RegExp(`^create table if not exists ${NAME} ?\\(`, "i")))) return cat.rel.has(ident(m[1]));
  if ((m = s.match(new RegExp(`^create (?:unique )?index (?:concurrently )?if not exists (${IDENT}) on `, "i")))) return cat.rel.has(ident(m[1]));
  if ((m = s.match(new RegExp(`^create sequence if not exists ${NAME}\\b`, "i")))) return cat.rel.has(ident(m[1]));
  if ((m = s.match(new RegExp(`^create extension if not exists (${IDENT})\\b`, "i")))) return cat.ext.has(ident(m[1]));
  if ((m = s.match(new RegExp(`^alter table (if exists )?(?:only )?${NAME} (.+)$`, "i")))) {
    const table = ident(m[2]);
    if (!cat.rel.has(table)) return m[1] ? true : false;
    const actions = splitTop(m[3], ",");
    if (!actions.length) return null;
    for (const action of actions) {
      const done = actionDone(action, table, cat);
      if (done !== true) return done;
    }
    return true;
  }
  return null;
}

const stripComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");

// The guard must never add a wait: a statement run while every connection is busy (start-up fires many at
// once, and a transaction may hold a connection while it waits for one) would otherwise queue the catalog
// read behind them all. So the read is made only when a connection is free now, and given up after
// READ_WAIT_MS; either way the statement simply runs, as it always did.
const READ_WAIT_MS = 2000;
const withinWait = (promise) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("catalog read too slow")), READ_WAIT_MS);
  if (timer.unref) timer.unref();
  promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
});

// True only when every statement in `sql` is proven to change nothing. `hasFreeConnection` (optional)
// says whether a connection can be had without waiting.
async function alreadyDone(sql, query, hasFreeConnection) {
  if (typeof sql !== "string" || sql.includes("$")) return false; // DO blocks, functions, parameters
  const statements = splitTop(stripComments(sql), ";");
  if (!statements.length) return false;
  // Understood forms only; anything else means the whole script runs.
  if (!statements.every((s) => /^(create|alter)\s/i.test(s))) return false;
  const fresh = !(snapshot && snapshot.generation === generation);
  if (fresh && typeof hasFreeConnection === "function" && !hasFreeConnection()) return false;
  let cat;
  try { cat = await withinWait(catalog(query)); } catch (_) { return false; }
  return statements.every((s) => statementDone(s, cat) === true);
}

module.exports = { alreadyDone, changed, _statementDone: statementDone, _splitTop: splitTop };
