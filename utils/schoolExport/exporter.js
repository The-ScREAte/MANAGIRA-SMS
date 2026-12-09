"use strict";
// One export of one school, start to finish (docs/SCHOOL_EXPORT.md). Everything streams: a table is read
// with a server-side cursor 1,000 rows at a time inside ONE read-only snapshot (so the archive agrees with
// itself), written straight into a ZIP that flows to private storage while it is made, and forgotten.
// Memory stays flat however big the school is; nothing is written to the server's disk.
// A table that can't be read fails the export cleanly (the partial archive is removed): an export that is
// quietly missing a table is worse than none.
const crypto = require("crypto");
const { PassThrough, Readable, Transform, pipeline: pipe } = require("stream");
const { loadCatalog } = require("../shards/catalog");
const manifest = require("./manifest");
const { buildPlan, ident } = require("./plan");
const { tableWriter, JSON_TYPE } = require("./serialize");
const { ZipWriter } = require("./zipStream");
const files = require("./files");

const BATCH = Math.max(100, Number(process.env.EXPORT_BATCH_ROWS || 1000));
const ORDER_UP_TO = 100000; // a table this small is written in primary-key order; bigger ones in storage order
const FORMATS = { csv: "CSV files", json: "JSON files", ndjson: "JSON lines (NDJSON)" };

class Cancelled extends Error { constructor() { super("cancelled"); this.cancelled = true; } }
class TableFailed extends Error { constructor(table, cause) { super(`The table ${table} couldn't be read.`); this.table = table; this.cause = cause; } }

const stamp = () => new Date().toISOString();

function readme(info) {
  return [
    `Managira data export for ${info.school.name}`,
    `Made ${info.generatedAt}. Format: ${FORMATS[info.format]}.`,
    "",
    "WHAT IS HERE",
    "  _manifest.json   every table in this archive: its file, row count, columns (name, type, how it is written),",
    "                   keys that link tables together, what was left out and why. Start here.",
    `  data/            one file per table (${info.format === "csv" ? ".csv" : info.format === "json" ? ".json" : ".ndjson"}), named after the table.`,
    "  files/           files this school stored (photos, student files, report card PDFs, form answers), if they were included,",
    "                   and files/manifest listing every stored file the records point to.",
    "",
    "HOW VALUES ARE WRITTEN",
    "  Dates are YYYY-MM-DD. Moments are ISO 8601 in UTC with a Z (2026-12-04T09:30:00.000000Z). Columns stored without a zone are",
    `  written as stored, without a Z. The school's own time zone is ${info.school.timeZone}.`,
    "  Whole numbers are numbers. Money and other exact decimals, and large ids, are written as text (\"85.50\") so nothing is rounded.",
    "  Yes/no is true or false. Nothing is empty in JSON (null); an empty cell in CSV is nothing.",
    "  JSON and list columns hold JSON (in CSV, a JSON text in the cell).",
    info.format === "csv" ? "  CSV: comma separated, UTF-8" + (info.bom ? " with a byte order mark so Excel reads accents" : "") + ", a header row, quotes where needed (RFC 4180).\n  A text cell that begins with = + - or @ has an apostrophe added in front so a spreadsheet never runs it as a formula.\n  Remove that one character if you load the data into another system." : "  JSON: one array per table file." + (info.format === "ndjson" ? " NDJSON: one object per line." : ""),
    "",
    "WHAT IS NOT HERE, ON PURPOSE",
    "  Passwords, sign-in tokens, API keys, two-step secrets, payment card tokens and links that open a file are never exported.",
    "  Managira's own records (price lists, other schools) are not a school's data. _manifest.json lists every table left out and why.",
    "",
    "RELATING TABLES",
    "  Each table lists its primary key and foreign keys in _manifest.json. Ids are the ids Managira uses, kept as they are.",
    "",
  ].join("\n");
}

async function schoolFacts(client, orgId) {
  const { rows } = await client.query("SELECT organization_name, organization_country, to_jsonb(o)->>'time_zone' AS time_zone, created_at FROM organizations o WHERE organization_id = $1", [orgId]);
  if (!rows[0]) throw new Error("That school doesn't exist.");
  let zone = rows[0].time_zone;
  if (!zone) {
    try { zone = require("../countryTimeZones").defaultZoneFor(rows[0].organization_country) || "UTC"; } catch (_e) { zone = "UTC"; }
  }
  return { name: rows[0].organization_name, country: rows[0].organization_country || "", timeZone: zone, createdAt: rows[0].created_at };
}

async function* tableChunks(client, table, writer, expected, { onRows, isCancelled }) {
  yield writer.head();
  const order = expected <= ORDER_UP_TO && table.primaryKey.length ? ` ORDER BY ${table.primaryKey.map((c) => `t.${ident(c)}`).join(", ")}` : "";
  let opened = false;
  let seen = 0;
  try {
    await client.query(`DECLARE mgx_cursor NO SCROLL CURSOR FOR SELECT ${table.select} FROM ${table.from}${order}`);
    opened = true;
    for (;;) {
      if (isCancelled()) throw new Cancelled();
      const { rows } = await client.query({ text: `FETCH FORWARD ${BATCH} FROM mgx_cursor`, rowMode: "array" });
      if (!rows.length) break;
      seen += rows.length;
      yield writer.rows(rows);
      onRows(rows.length);
    }
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    throw new TableFailed(table.name, error);
  } finally {
    if (opened) await client.query("CLOSE mgx_cursor").catch(() => {});
  }
  if (seen !== expected) throw new TableFailed(table.name, new Error(`counted ${expected}, read ${seen}`));
  yield writer.tail();
}

// storage.put(key, readable) -> Promise; db.connect() -> pg client (given back in finally).
async function runExport({ db, orgId, options, key, storage, openFile, onProgress = () => {}, isCancelled = () => false, exportId = null, reason = "" }) {
  const format = FORMATS[options.format] ? options.format : "csv";
  const areas = Array.isArray(options.areas) && options.areas.length ? options.areas.filter((a) => manifest.AREAS.some((x) => x.id === a)) : manifest.AREAS.map((a) => a.id);
  const embed = options.includeFiles === true;
  const bom = options.bom !== false;
  const client = await db.connect();
  const pass = new PassThrough({ highWaterMark: 1 << 20 });
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const meter = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); bytes += chunk.length; cb(null, chunk); } });
  let putting = null;
  let inTransaction = false;
  let released = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    inTransaction = true;
    await client.query("SET LOCAL statement_timeout = '15min'");
    const catalog = await loadCatalog(client);
    const school = await schoolFacts(client, orgId);
    const plan = buildPlan(catalog, { orgId, areas });
    const comments = new Map((await client.query(`
      SELECT c.relname AS t, a.attname AS c, d.description AS d FROM pg_description d
        JOIN pg_class c ON c.oid = d.objoid JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND d.objsubid > 0`)).rows.map((r) => [`${r.t}.${r.c}`, r.d]));

    putting = storage.put(key, pipe(pass, meter, () => {}));
    putting.catch(() => {}); // surfaced below
    const zip = new ZipWriter(pass, { level: Number(process.env.EXPORT_ZIP_LEVEL || 4) });

    const state = { tablesTotal: plan.tables.length, tablesDone: 0, rows: 0, table: null, phase: "tables" };
    onProgress({ ...state });
    const summary = [];
    for (const table of plan.tables) {
      if (isCancelled()) throw new Cancelled();
      state.table = table.name;
      onProgress({ ...state });
      let expected;
      try {
        expected = Number((await client.query(`SELECT COUNT(*) AS n FROM ${table.from}`)).rows[0].n);
      } catch (error) { throw new TableFailed(table.name, error); }
      const writer = tableWriter(format, table.columns, { bom });
      const file = `data/${table.name}.${writer.extension}`;
      await zip.addEntry(file, Readable.from(tableChunks(client, table, writer, expected, {
        onRows: (n) => { state.rows += n; onProgress({ ...state }); },
        isCancelled,
      })), { zip64: true });
      state.tablesDone += 1;
      summary.push({
        name: table.name, file, area: table.area, rows: expected,
        description: table.description,
        ordered_by: expected <= ORDER_UP_TO && table.primaryKey.length ? table.primaryKey : "storage order",
        primary_key: table.primaryKey,
        foreign_keys: table.foreignKeys,
        columns: table.columns.map((c) => ({ name: c.name, type: c.type, json_type: JSON_TYPE[c.kind], nullable: !c.required, description: comments.get(`${table.name}.${c.name}`) || undefined, written_without_zone: /without time zone/.test(c.type) || undefined })),
        left_out_columns: table.leftOut,
      });
      onProgress({ ...state });
    }

    // The file references are read in the same snapshot, then the database is let go before any file is copied.
    let refs = [];
    if (areas.some((a) => manifest.FILE_SOURCES.some((s) => s.area === a))) refs = await files.collectRefs(client, catalog, orgId, areas, { isCancelled });
    await client.query("COMMIT");
    inTransaction = false;
    client.release();
    released = true;

    state.phase = "files";
    state.filesTotal = refs.length;
    state.filesDone = 0;
    onProgress({ ...state });
    const copied = await files.embedFiles(zip, refs, {
      embed, open: openFile, isCancelled,
      onFile: (n) => { state.filesDone = n; if (n % 25 === 0) onProgress({ ...state }); },
    });
    const fileRows = copied.rows;
    const fileColumns = ["area", "table", "record_id", "column", "what", "key", "file_name", "status", "archive_path", "size_bytes", "sha256", "content_type", "note"].map((name) => ({ name, kind: "text" }));
    const listWriter = tableWriter(format, fileColumns, { bom });
    const asList = (rows, columns) => {
      const w = tableWriter(format, columns, { bom });
      return w.head() + w.rows(rows.map((r) => columns.map((c) => r[c.name]))) + w.tail();
    };
    await zip.addEntry(`files/manifest.${listWriter.extension}`, asList(fileRows, fileColumns));
    if (copied.links.length) {
      await zip.addEntry(`files/links.${listWriter.extension}`, asList(copied.links, ["key", "file_name", "url", "valid_days"].map((name) => ({ name, kind: "text" }))));
    }

    state.phase = "finishing";
    onProgress({ ...state });
    const left = plan.skipped.map((s) => ({ table: s.table, group: s.group, reason: s.why }));
    const generatedAt = stamp();
    const doc = {
      format_version: 1,
      generated_at: generatedAt,
      generator: "Managira school export",
      export_id: exportId,
      reference: String(reason || "").slice(0, 300),
      school: { organization_id: orgId, name: school.name, country: school.country, time_zone: school.timeZone },
      format: { name: format, label: FORMATS[format], csv_byte_order_mark: format === "csv" ? bom : undefined },
      consistency: "Every table was read inside one read-only database snapshot, so the tables agree with each other.",
      conventions: {
        timestamps: "ISO 8601 in UTC with a Z; columns stored without a time zone are written as stored (no Z).",
        school_time_zone: school.timeZone,
        numbers: "smallint, integer and floating point are numbers; bigint and numeric are exact decimal strings.",
        booleans: "true / false", nulls: format === "csv" ? "empty cell" : "null",
        json: "json, jsonb and array columns are JSON",
        csv_formula_safety: format === "csv" ? "text cells beginning with = + - @ tab or return carry a leading apostrophe" : "not applied",
      },
      areas: manifest.AREAS.filter((a) => areas.includes(a.id)).map((a) => ({ id: a.id, label: a.label })),
      totals: { tables: summary.length, rows: summary.reduce((n, t) => n + t.rows, 0) },
      tables: summary,
      left_out_tables: left,
      not_chosen_tables: plan.notChosen,
      files: { listed: fileRows.length, included: copied.included, linked: copied.linked, embedded_bytes: copied.embeddedBytes, asked_to_include: embed, manifest: `files/manifest.${listWriter.extension}`, links: copied.links.length ? `files/links.${listWriter.extension}` : null },
    };
    await zip.addEntry("_manifest.json", JSON.stringify(doc, null, 1));
    await zip.addEntry("README.txt", readme({ school, format, generatedAt, bom }));
    await zip.finish();
    pass.end();
    await putting;
    return {
      bytes, sha256: hash.digest("hex"), tables: summary.map((t) => ({ name: t.name, rows: t.rows, area: t.area })),
      rows: doc.totals.rows, filesListed: fileRows.length, filesIncluded: copied.included, filesLinked: copied.linked,
      filesMissing: fileRows.filter((r) => r.status === "missing" || r.status === "error").length, leftOut: left.length,
    };
  } catch (error) {
    pass.destroy(error);
    if (putting) await putting.catch(() => {});
    throw error;
  } finally {
    if (inTransaction) await client.query("ROLLBACK").catch(() => {});
    if (!released) client.release();
  }
}

module.exports = { runExport, Cancelled, TableFailed, FORMATS, BATCH };
