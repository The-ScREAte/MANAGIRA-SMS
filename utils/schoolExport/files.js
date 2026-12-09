"use strict";
// The files a school has stored (photos, signatures, student files, report card PDFs, form answers,
// discussion and lesson plan files): found from the database's own references (manifest.FILE_SOURCES),
// listed in files/manifest, and, when asked, streamed into the archive one at a time. Nothing is read
// into memory whole. Files over the size cap are listed with a link that works for 7 days instead.
const crypto = require("crypto");
const path = require("path");
const { Transform } = require("stream");
const manifest = require("./manifest");
const stored = require("../storedFiles");
const schoolFiles = require("../schoolFiles");
const { ident, withSchool } = require("./plan");
const { classifyTable } = require("../shards/schoolTables");

const MAX_REFS = 1000000;
const FILE_CAP_BYTES = () => Math.max(0, Number(process.env.EXPORT_FILES_CAP_MB || 2048)) * 1048576;
const LINK_SECONDS = 7 * 24 * 3600;
const STORED_ALREADY = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "pdf", "zip", "mp4", "mov", "webm", "m4v", "docx", "xlsx", "pptx", "gz", "mp3", "m4a"]);

// A key in another school's own folder is never taken, whatever a row says.
function inAnotherSchool(key, orgId) {
  return schoolFiles.prefixesFor(1).some((prefix) => {
    const match = String(key).match(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/(\\?[/_])1\//, "$1(\\d+)/")}`));
    return Boolean(match && Number(match[1]) !== Number(orgId));
  });
}

function usableKey(value, orgId) {
  const key = stored.keyOf(value);
  if (!key || !key.includes("/") || !stored.isSafeKey(key)) return null;
  if (/^school-exports\//.test(key) || inAnotherSchool(key, orgId)) return null;
  return key;
}

// Every file reference of the school, once per key (the first row that names it is the one listed),
// in the transaction the data was read in, so the list agrees with the data.
async function collectRefs(client, catalog, orgId, areas, { isCancelled = () => false } = {}) {
  const wanted = areas ? new Set(areas) : null;
  const refs = [];
  const byKey = new Map();
  const prefixes = manifest.JSON_FILE_PREFIXES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  for (const source of manifest.FILE_SOURCES) {
    if (wanted && !wanted.has(source.area)) continue;
    const table = catalog.tables.get(source.table);
    if (!table) continue;
    const has = (name) => table.columns.some((c) => c.name === name);
    if (!has(source.column) || !has(source.id) || (source.name && !has(source.name))) continue;
    const kind = classifyTable(source.table, table.columns.map((c) => c.name));
    if (!kind || kind.kind !== "school") continue;
    if (manifest.EXCLUDED_TABLES[source.table]) continue;
    if (isCancelled()) throw new Error("cancelled");
    const where = withSchool(kind.where("t"), orgId);
    const column = `t.${ident(source.column)}`;
    const nameSql = source.name ? `t.${ident(source.name)}::text` : "NULL::text";
    const sql = source.kind === "json"
      ? `SELECT t.${ident(source.id)}::text AS id, m[1] AS v, ${nameSql} AS name FROM ${ident(source.table)} t, LATERAL regexp_matches(${column}::text, '"((?:${prefixes})/[^"\\\\]+)"', 'g') AS m WHERE ${where}`
      : `SELECT t.${ident(source.id)}::text AS id, ${column}::text AS v, ${nameSql} AS name FROM ${ident(source.table)} t WHERE ${where} AND ${column} IS NOT NULL AND ${column}::text <> ''`;
    const { rows } = await client.query(sql);
    for (const row of rows) {
      const key = usableKey(row.v, orgId);
      if (!key) continue;
      const first = byKey.get(key);
      const ref = { area: source.area, table: source.table, id: row.id, column: source.column, what: source.what, key, fileName: row.name || null, firstOf: first ? first.key : null };
      if (first) { ref.duplicate = true; }
      else byKey.set(key, ref);
      refs.push(ref);
      if (refs.length > MAX_REFS) throw new Error("This school has more than a million stored files: split the export by area.");
    }
  }
  return refs;
}

const clean = (text, fallback = "file") => {
  const value = String(text || "").normalize("NFKD").replace(/[^\w.\- ]+/g, "_").replace(/\.{2,}/g, ".").replace(/^[. ]+/, "").replace(/\s+/g, " ").trim().slice(0, 90);
  return value || fallback;
};
// A path made only of cleaned parts: no folder escapes, whatever the key or the name says.
function archivePath(ref, used) {
  const base = clean(ref.fileName || path.posix.basename(ref.key));
  const dir = ["files", clean(ref.area), clean(ref.table), clean(ref.id, "0")].join("/");
  let name = `${dir}/${base}`;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) {
    const dot = base.lastIndexOf(".");
    name = `${dir}/${dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`}`;
  }
  used.add(name.toLowerCase());
  return name;
}

// The default way to read a stored file: { stream, size, contentType } or null when it isn't there.
async function openFromStorage(key) {
  const { GetObjectCommand } = require("@aws-sdk/client-s3");
  const { s3Client } = require("../../config/s3");
  try {
    const out = await s3Client.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }));
    return { stream: out.Body, size: Number(out.ContentLength) || 0, contentType: out.ContentType || null };
  } catch (error) {
    if (error && (error.name === "NoSuchKey" || error.name === "NotFound" || error.$metadata?.httpStatusCode === 404)) return null;
    throw error;
  }
}

// Writes the files into the zip (or, over the cap or when not asked for, only lists them) and returns
// the manifest rows and the links. Failed or missing files never stop the export: each is listed with why.
async function embedFiles(zip, refs, { embed, open = openFromStorage, capBytes = FILE_CAP_BYTES(), onFile = () => {}, isCancelled = () => false } = {}) {
  const used = new Set();
  const placed = new Map();
  const rows = [];
  const links = [];
  let embeddedBytes = 0;
  let capped = false;
  let done = 0;
  for (const ref of refs) {
    if (isCancelled()) throw new Error("cancelled");
    const row = { area: ref.area, table: ref.table, record_id: ref.id, column: ref.column, what: ref.what, key: ref.key, file_name: ref.fileName || path.posix.basename(ref.key), status: "listed", archive_path: "", size_bytes: "", sha256: "", content_type: "", note: "" };
    rows.push(row);
    done += 1;
    onFile(done, refs.length);
    if (ref.duplicate) {
      const earlier = placed.get(ref.key);
      if (earlier) { Object.assign(row, { status: earlier.status, archive_path: earlier.archive_path, size_bytes: earlier.size_bytes, sha256: earlier.sha256, content_type: earlier.content_type, note: "The same file as an earlier row." }); }
      else row.note = "The same file as an earlier row.";
      continue;
    }
    const link = async (why) => {
      row.status = "link";
      row.note = why;
      try {
        const url = await stored.signedUrl(ref.key, { seconds: LINK_SECONDS, downloadName: clean(row.file_name), disposition: "attachment" });
        links.push({ key: ref.key, file_name: row.file_name, url, valid_days: 7 });
      } catch (_e) { row.status = "listed"; row.note = "A link couldn't be made for this file."; }
    };
    placed.set(ref.key, row);
    if (!embed) { row.status = "listed"; row.note = "Not included: the export was asked for without the files."; continue; }
    if (capped) { await link("Over the size limit of this archive: use the link in files/links."); continue; }
    let file = null;
    try { file = await open(ref.key); } catch (error) { row.status = "error"; row.note = "The file couldn't be read from storage."; console.error("[school export] reading a file:", error.name || error.message); continue; }
    if (!file) { row.status = "missing"; row.note = "The record names this file but storage has none."; continue; }
    if (embeddedBytes + (file.size || 0) > capBytes) {
      capped = true;
      if (file.stream && file.stream.destroy) file.stream.destroy();
      await link("Over the size limit of this archive: use the link in files/links.");
      continue;
    }
    const hash = crypto.createHash("sha256");
    let size = 0;
    const measure = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); } });
    const name = archivePath(ref, used);
    const ext = (path.posix.extname(ref.key).slice(1) || "").toLowerCase();
    try {
      await zip.addEntry(name, [file.stream, measure], { deflate: !STORED_ALREADY.has(ext) });
      embeddedBytes += size;
      Object.assign(row, { status: "included", archive_path: name, size_bytes: String(size), sha256: hash.digest("hex"), content_type: file.contentType || "" });
    } catch (error) {
      // The archive has no half-written entry to take back, so a file that broke mid-way stops the export.
      throw new Error(`A file couldn't be copied (${path.posix.basename(ref.key)}): ${error.message}`);
    }
  }
  return { rows, links, embeddedBytes, included: rows.filter((r) => r.status === "included").length, linked: links.length };
}

module.exports = { collectRefs, embedFiles, usableKey, inAnotherSchool, archivePath, FILE_CAP_BYTES, LINK_SECONDS };
