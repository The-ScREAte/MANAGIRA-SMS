"use strict";
// The queue behind Admin › Export a school's data. The same pattern as the data migration's background
// tasks (utils/migration/tasks.js): the work never runs inside a page's request; a job is claimed with
// FOR UPDATE SKIP LOCKED by any server, each server runs EXPORT_TASKS_AT_ONCE at a time (1), the job holds
// an advisory lock and a heartbeat every 15 seconds, and one whose server stopped (90 seconds quiet)
// goes back in the queue once. A school has at most one open export (a unique index), an admin at most
// EXPORT_STARTS_PER_HOUR starts an hour. Nothing polls the database on its own: starting, the page's
// progress requests, and one look 100 seconds after a production server starts move the queue.
const crypto = require("crypto");
const os = require("os");
const { alreadyThere } = require("../schemaHas");
const storage = require("./storage");
const exporter = require("./exporter");
const manifest = require("./manifest");

const AT_ONCE = Math.max(1, Number(process.env.EXPORT_TASKS_AT_ONCE) || 1);
const STALE_SECONDS = 90;
const HEARTBEAT_MS = 15000;
const LOCK_SPACE = 61804;
const KEEP_DAYS = 7;
const STARTS_PER_HOUR = Math.max(1, Number(process.env.EXPORT_STARTS_PER_HOUR) || 6);
const RUNNER = `${os.hostname()}:${process.pid}`;
const ENV = process.env.NODE_ENV === "production" ? "production" : "development";
let active = 0;
let pumping = false;
let readyUntil = 0;
let readyValue = false;

async function ready(db) {
  if (Date.now() < readyUntil) return readyValue;
  readyValue = await alreadyThere(db, { tables: ["school_exports"] });
  readyUntil = Date.now() + (readyValue ? 60000 : 5000);
  return readyValue;
}

const audit = (actor, action, target, detail) => require("../shards/registry").audit({ shardActor: actor || "system (export job)", ip: null }, action, target, detail);

// ── Starting ────────────────────────────────────────────────────────────────────────────────────
function cleanOptions(input = {}) {
  const format = ["csv", "json", "ndjson"].includes(input.format) ? input.format : "csv";
  const known = manifest.AREAS.map((a) => a.id);
  const areas = (Array.isArray(input.areas) ? input.areas : [input.areas]).filter((a) => known.includes(a));
  return { format, areas: areas.length ? [...new Set(areas)] : known, includeFiles: input.includeFiles === true || input.includeFiles === "1" || input.includeFiles === "on", bom: input.bom === undefined ? true : !(input.bom === false || input.bom === "0") };
}

// { job } or { refused: "plain words" } or { busy: job }.
async function enqueue(db, { orgId, admin, reason, contactConfirmed, input }) {
  if (!(await ready(db))) return { refused: "Exports need the database update 2027-03-10_school_exports.sql first." };
  const why = String(reason || "").replace(/\s+/g, " ").trim();
  if (why.length < 5) return { refused: "Say why this export is made (a request reference or a short reason)." };
  if (why.length > 300) return { refused: "The reason is too long: 300 characters at most." };
  if (contactConfirmed !== true) return { refused: "Confirm that the export is released only to the school's authorised contact." };
  const check = storage.check();
  if (!check.ok) return { refused: check.error };
  const { rows: [school] } = await db.query("SELECT organization_id, organization_name, hub_id FROM organizations WHERE organization_id = $1", [orgId]);
  if (!school) return { refused: "That school doesn't exist." };
  const { rows: [recent] } = await db.query("SELECT COUNT(*)::int AS n FROM school_exports WHERE requested_by_user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'", [admin.id]);
  if (recent.n >= STARTS_PER_HOUR) return { refused: `That is ${STARTS_PER_HOUR} exports in the last hour. Wait a little before starting another.` };
  const options = cleanOptions(input);
  try {
    const { rows: [job] } = await db.query(
      `INSERT INTO school_exports (organization_id, school_name, hub_id, requested_by_user_id, requested_by, reason, contact_confirmed, format, options, file_token, env)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8::jsonb, $9, $10) RETURNING *`,
      [school.organization_id, school.organization_name || "", school.hub_id || null, admin.id, admin.email || "", why, options.format, JSON.stringify(options), crypto.randomBytes(8).toString("hex"), ENV]
    );
    setImmediate(() => pump(db));
    return { job };
  } catch (error) {
    if (error.code === "23505") return { busy: await openFor(db, orgId) };
    throw error;
  }
}
const openFor = async (db, orgId) => (await db.query("SELECT * FROM school_exports WHERE organization_id = $1 AND status IN ('queued', 'running') LIMIT 1", [orgId])).rows[0] || null;

// ── The queue ───────────────────────────────────────────────────────────────────────────────────
async function recover(db) {
  const { rows } = await db.query(
    `UPDATE school_exports
        SET status = CASE WHEN attempts < 2 THEN 'queued' ELSE 'failed' END,
            error = CASE WHEN attempts < 2 THEN NULL ELSE 'The server restarted while this was running. Nothing was handed over: start it again.' END,
            finished_at = CASE WHEN attempts < 2 THEN NULL ELSE NOW() END
      WHERE status = 'running' AND env = $2 AND heartbeat_at < NOW() - make_interval(secs => $1)
      RETURNING export_id, status, result_key, file_token, organization_id`,
    [STALE_SECONDS, ENV]
  );
  for (const row of rows) await storage.remove(storage.keyFor(row.organization_id, row.export_id, row.file_token)).catch(() => {});
  return rows.length;
}

async function claim(db) {
  const { rows: [job] } = await db.query(
    `UPDATE school_exports SET status = 'running', started_at = COALESCE(started_at, NOW()), heartbeat_at = NOW(), attempts = attempts + 1, runner = $1
      WHERE export_id = (SELECT export_id FROM school_exports WHERE status = 'queued' AND env = $2 ORDER BY export_id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`,
    [RUNNER, ENV]
  );
  return job || null;
}

async function pump(db) {
  if (pumping) return;
  pumping = true;
  try {
    if (!(await ready(db))) return;
    await recover(db);
    while (active < AT_ONCE) {
      const job = await claim(db);
      if (!job) break;
      active += 1;
      run(db, job).finally(() => { active -= 1; setImmediate(() => pump(db)); });
    }
  } catch (error) {
    console.error("[School export] queue:", error.message);
  } finally {
    pumping = false;
  }
}

// What a failure says: plain words, never SQL or a stack.
function plainFailure(error) {
  if (error instanceof exporter.TableFailed) return `The table "${error.table}" couldn't be read, so nothing was exported. Try again; if it happens again, contact the platform team with this export's number.`;
  const text = String(error && error.message || "");
  if (/^A file couldn't be copied/.test(text)) return `${text} Nothing was handed over: try again.`;
  if (/more than a million/.test(text)) return text;
  return "The export stopped part way and nothing was handed over. Try again; if it happens again, contact the platform team.";
}

async function run(db, job) {
  const lock = await db.connect();
  let locked = false;
  let cancelled = false;
  const key = storage.keyFor(job.organization_id, job.export_id, job.file_token);
  const beat = setInterval(() => {
    db.query("UPDATE school_exports SET heartbeat_at = NOW() WHERE export_id = $1 AND status = 'running' RETURNING cancel_requested", [job.export_id])
      .then((r) => { if (r.rows[0] && r.rows[0].cancel_requested) cancelled = true; }).catch(() => {});
  }, 2000);
  beat.unref();
  let last = 0;
  let writing = false;
  const progress = (state) => {
    if (writing || Date.now() - last < 1000) return;
    writing = true;
    last = Date.now();
    db.query("UPDATE school_exports SET progress = $2::jsonb, heartbeat_at = NOW() WHERE export_id = $1", [job.export_id, JSON.stringify(state)])
      .catch(() => {}).finally(() => { writing = false; });
  };
  try {
    locked = (await lock.query("SELECT pg_try_advisory_lock($1, $2) AS ok", [LOCK_SPACE, job.export_id])).rows[0].ok;
    if (!locked) return;
    const result = await exporter.runExport({
      db, orgId: job.organization_id, options: job.options || {}, key, storage, exportId: Number(job.export_id), reason: job.reason,
      onProgress: progress, isCancelled: () => cancelled,
    }).then((value) => ({ value }), (error) => ({ error }));
    if (result.value) {
      const v = result.value;
      await db.query(
        `UPDATE school_exports SET status = 'ready', result_key = $2, size_bytes = $3, sha256 = $4, tables = $5::jsonb, files_embedded = $6, files_linked = $7,
                progress = $8::jsonb, finished_at = NOW(), heartbeat_at = NOW(), expires_at = NOW() + make_interval(days => $9), error = NULL
          WHERE export_id = $1`,
        [job.export_id, key, v.bytes, v.sha256, JSON.stringify(v.tables), v.filesIncluded, v.filesLinked,
          JSON.stringify({ phase: "done", tablesDone: v.tables.length, tablesTotal: v.tables.length, rows: v.rows, filesTotal: v.filesListed, filesDone: v.filesListed, filesMissing: v.filesMissing }), KEEP_DAYS]
      );
      audit(`${job.requested_by} (Admin)`, "admin.school_export.finished", `school:${job.organization_id}`, { export: Number(job.export_id), tables: v.tables.length, rows: v.rows, bytes: v.bytes, files: v.filesListed, included: v.filesIncluded });
    } else {
      const error = result.error;
      await storage.remove(key).catch(() => {});
      if (error && error.cancelled) {
        await db.query("UPDATE school_exports SET status = 'cancelled', finished_at = NOW(), heartbeat_at = NOW(), error = 'Cancelled.' WHERE export_id = $1", [job.export_id]);
      } else {
        console.error(`[School export] export ${job.export_id} of school ${job.organization_id}:`, (error && error.cause && (error.cause.stack || error.cause.message)) || (error && (error.stack || error.message)));
        await db.query("UPDATE school_exports SET status = 'failed', finished_at = NOW(), heartbeat_at = NOW(), error = $2 WHERE export_id = $1", [job.export_id, plainFailure(error)]);
        audit(`${job.requested_by} (Admin)`, "admin.school_export.failed", `school:${job.organization_id}`, { export: Number(job.export_id), table: error && error.table || null });
      }
    }
  } catch (error) {
    console.error("[School export] running:", error.message);
  } finally {
    clearInterval(beat);
    if (locked) await lock.query("SELECT pg_advisory_unlock($1, $2)", [LOCK_SPACE, job.export_id]).catch(() => {});
    lock.release();
  }
}

// ── Reading and changing ────────────────────────────────────────────────────────────────────────
const columns = `export_id, organization_id, school_name, hub_id, requested_by_user_id, requested_by, reason, format, options, status, cancel_requested,
  progress, tables, size_bytes, sha256, files_embedded, files_linked, error, created_at, started_at, finished_at, heartbeat_at, expires_at`;

async function list(db, orgId, limit = 20) {
  if (!(await ready(db))) return [];
  const { rows } = await db.query(`SELECT ${columns} FROM school_exports WHERE organization_id = $1 ORDER BY export_id DESC LIMIT $2`, [orgId, limit]);
  return rows;
}
async function get(db, id) {
  if (!(await ready(db))) return null;
  return (await db.query("SELECT * FROM school_exports WHERE export_id = $1", [id])).rows[0] || null;
}
// For the page's progress requests: also what wakes the queue after a restart.
async function status(db, id) {
  const job = (await db.query(`SELECT ${columns} FROM school_exports WHERE export_id = $1`, [id])).rows[0];
  if (!job) return null;
  if (job.status === "queued" || (job.status === "running" && Date.now() - new Date(job.heartbeat_at || job.started_at || job.created_at).getTime() > STALE_SECONDS * 1000)) setImmediate(() => pump(db));
  return job;
}

// Queued: cancelled at once. Running: the job notices within seconds and removes what it wrote.
async function cancel(db, id) {
  const { rows: [job] } = await db.query(
    `UPDATE school_exports SET cancel_requested = TRUE,
            status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
            finished_at = CASE WHEN status = 'queued' THEN NOW() ELSE finished_at END,
            error = CASE WHEN status = 'queued' THEN 'Cancelled.' ELSE error END
      WHERE export_id = $1 AND status IN ('queued', 'running') RETURNING status`, [id]);
  return job || null;
}

// Removes the stored file and the row (the audit trail keeps the record that it happened).
async function remove(db, id) {
  const job = await get(db, id);
  if (!job) return null;
  if (["queued", "running"].includes(job.status)) return { open: true };
  await storage.remove(job.result_key).catch((error) => { console.error("[School export] removing a file:", error.message); throw new Error("The file couldn't be removed from storage."); });
  await db.query("DELETE FROM school_exports WHERE export_id = $1", [id]);
  return { removed: job };
}

// Nightly: a result older than its 7 days is removed from storage (the row stays, as Expired, and goes
// after 90 days); a stuck or finished-but-unkept row is tidied.
async function purgeExpired(db) {
  if (!(await ready(db))) return { purged: 0 };
  const { rows } = await db.query("SELECT export_id, result_key FROM school_exports WHERE status = 'ready' AND expires_at < NOW() ORDER BY export_id LIMIT 200");
  let purged = 0;
  for (const row of rows) {
    try {
      await storage.remove(row.result_key);
      await db.query("UPDATE school_exports SET status = 'expired', result_key = NULL WHERE export_id = $1 AND status = 'ready'", [row.export_id]);
      purged += 1;
    } catch (error) { console.error("[School export] purge:", error.message); }
  }
  await db.query("DELETE FROM school_exports WHERE status IN ('expired', 'failed', 'cancelled') AND COALESCE(finished_at, created_at) < NOW() - INTERVAL '90 days'");
  return { purged };
}

function wakeAfterStart(db) {
  if (ENV !== "production") return;
  setTimeout(() => pump(db), (STALE_SECONDS + 10) * 1000).unref();
}

module.exports = { enqueue, pump, recover, claim, run, list, get, status, cancel, remove, purgeExpired, wakeAfterStart, cleanOptions, ready, plainFailure, openFor, audit, KEEP_DAYS, STARTS_PER_HOUR, STALE_SECONDS };
