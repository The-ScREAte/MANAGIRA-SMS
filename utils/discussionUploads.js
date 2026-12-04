"use strict";

// Files sent straight to storage (feature class_discussions; table class_discussion_uploads from 2027-02-24).
// A video or a big document never passes through the app server's memory:
//   1. start     the browser says what it will send (name, size, type); the server checks the kind and size, writes an upload row and
//                returns a short-lived address for a PUT to private storage under discussions/<school>/<discussion>/pending/.
//                Size and type are part of the signature.
//   2. (browser) sends the file to that address, with progress, and can cancel.
//   3. complete  the server asks storage how big it is (must be exactly what was declared), reads the first bytes and checks them
//                against the ending (uploadSniff: mp4/mov/webm/ogg/mp3/m4a/wav/pdf/office/text...), scans documents for macros and
//                scripts as a stream (never all in memory), draws a picture again (sharp), then moves the file to its final key.
//                Anything that fails is deleted.
//   4. post      a post names its ready uploads; they become its attachments, once.
// Pending uploads nobody used are removed after a day (`cleanup`, job discussion-uploads-cleanup, a bounded batch).
// Never accepted: web pages, SVG, scripts, programs, archives, macros.
const crypto = require("crypto");
const path = require("path");
const files = require("./discussionFiles");
const sniff = require("./uploadSniff");

const MB = 1024 * 1024;
const LIMITS = Object.freeze({
  image: { mb: 15, label: "a picture" },
  video: { mb: 250, label: "a video" },
  audio: { mb: 50, label: "a recording" },
  file: { mb: 25, label: "a document" },
  POST_BYTES: 600 * MB,
  PENDING: 10, PER_HOUR: 60,
  POSTER_BYTES: 400 * 1024,
});
const KINDS = {
  image: { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp" },
  video: { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg" },
  audio: { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".weba": "audio/webm", ".aac": "audio/aac" },
  file: {
    ".pdf": "application/pdf", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".txt": "text/plain", ".csv": "text/csv", ".rtf": "application/rtf",
  },
};
const ENDINGS = Object.freeze(Object.values(KINDS).flatMap((group) => Object.keys(group)));
const SHOWN = "pictures, videos, recordings, PDF, Word, Excel, PowerPoint, text and CSV files";
const kindOf = (ext) => Object.keys(KINDS).find((kind) => KINDS[kind][ext]) || null;
const extOf = files.extOf;

// A file a person may be sent is judged here first (before any byte is accepted): the ending, and the size for its kind.
function check({ name, size }) {
  const display = files.displayName(name);
  const ext = extOf(display);
  const kind = kindOf(ext);
  const fail = (message, code) => ({ error: `${display}: ${message}`, code });
  if (!kind) return fail(`only ${SHOWN} can be sent.`, "bad-type");
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return fail("it's empty.", "empty");
  if (bytes > LIMITS[kind].mb * MB) return fail(`it's over ${LIMITS[kind].mb} MB for ${LIMITS[kind].label}.`, "too-big");
  return { display, ext, kind, contentType: KINDS[kind][ext], size: Math.floor(bytes) };
}

const unavailable = (status = 400, message = "That file couldn't be sent.", code = null) => { const discussions = require("./classDiscussions"); throw new discussions.DiscussionError(status, message, code); };
const ready = (db) => require("./schemaHas").alreadyThere(db, { tables: ["class_discussion_uploads"] });
const ownerOf = (access) => (access.role === "student" ? { type: "student", id: access.person.id } : access.role === "parent" ? { type: "guardian", id: access.person.id } : { type: access.person.authorType, id: access.person.id });
const pendingKey = (org, discussion, ext) => `discussions/${Number(org)}/${Number(discussion)}/pending/${Date.now()}-${crypto.randomBytes(12).toString("hex")}${ext}`;

// Step 1.
async function start(db, access, { name, size, type = "" } = {}) {
  const d = access.discussion;
  if (!(await ready(db))) unavailable(409, "Sending big files isn't available yet.", "not-ready");
  if (!access.canPost) unavailable(403, "You can't post in this discussion.", "cannot-post");
  if (!d.allow_files) unavailable(400, "Files aren't allowed in this discussion.", "no-files");
  const found = check({ name, size });
  if (found.error) unavailable(400, found.error, found.code);
  const owner = ownerOf(access);
  if (!owner.id || !owner.type) unavailable(403, "You can't post in this discussion.");
  const counts = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'pending' AND created_at > NOW() - INTERVAL '1 day')::int AS pending, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS hour
       FROM class_discussion_uploads WHERE organization_id = $1 AND owner_type = $2 AND owner_id = $3`, [d.organization_id, owner.type, owner.id]);
  if (counts.rows[0].pending >= LIMITS.PENDING) unavailable(429, "Finish or cancel the files you started before adding more.", "rate");
  if (counts.rows[0].hour >= LIMITS.PER_HOUR) unavailable(429, "That's the most files for one hour. Try again later.", "rate");
  const key = pendingKey(d.organization_id, d.discussion_id, found.ext);
  const inserted = await db.query(
    `INSERT INTO class_discussion_uploads (discussion_id, organization_id, owner_type, owner_id, kind, file_name, content_type, declared_size, pending_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING upload_id`,
    [d.discussion_id, d.organization_id, owner.type, owner.id, found.kind, Array.from(found.display).slice(0, 200).join(""), found.contentType, found.size, key]);
  const url = await files.store().presignPut(key, { contentType: found.contentType, size: found.size, seconds: 900 });
  return { uploadId: Number(inserted.rows[0].upload_id), url, method: "PUT", headers: { "Content-Type": found.contentType }, kind: found.kind, contentType: found.contentType, expiresIn: 900 };
}

async function rowOf(db, access, uploadId, status = null) {
  const id = require("./classDiscussions").toId(uploadId);
  if (!id) unavailable(404, "That file isn't available.");
  const owner = ownerOf(access);
  const { rows } = await db.query(
    "SELECT * FROM class_discussion_uploads WHERE upload_id = $1 AND discussion_id = $2 AND owner_type = $3 AND owner_id = $4", [id, access.discussion.discussion_id, owner.type, owner.id]);
  if (!rows[0] || (status && rows[0].status !== status)) unavailable(404, "That file isn't available.");
  return rows[0];
}

// A stream scanned for byte patterns without keeping it: `need` must appear, `forbid` must not. Returns { found: Set<string> }.
async function scan(stream, patterns) {
  const longest = Math.max(...patterns.map((p) => p.length));
  const found = new Set();
  let tail = Buffer.alloc(0);
  for await (const chunk of stream) {
    const window = Buffer.concat([tail, chunk]);
    for (const pattern of patterns) if (!found.has(pattern.toString("latin1")) && window.includes(pattern)) found.add(pattern.toString("latin1"));
    tail = window.subarray(Math.max(0, window.length - longest + 1));
  }
  return found;
}
const bytes = (text) => Buffer.from(text, "latin1");
const documentPatterns = (ext) => {
  if ([".docx", ".xlsx", ".pptx"].includes(ext)) return { need: [bytes("[Content_Types].xml")], forbid: [bytes("vbaProject.bin")], why: ["isn't a real Office file", "contains macros"] };
  if ([".doc", ".xls", ".ppt"].includes(ext)) return { need: [], forbid: [bytes("_VBA_PROJECT"), Buffer.from("_VBA_PROJECT", "utf16le")], why: [null, "contains macros"] };
  if (ext === ".pdf") return { need: [], forbid: [bytes("/Launch"), bytes("/JavaScript"), bytes("/JS("), bytes("/JS<")], why: [null, "contains scripts"] };
  return { need: [], forbid: [], why: [null, null] };
};

let busy = 0;
const waiting = [];
// Drawing a picture again holds it (and its decoded pixels) in memory: one at a time on the 512 MB instance. A finished one hands its
// place straight to the next in line, so a newcomer can never slip in between.
async function slot(fn) {
  if (busy >= 1) await new Promise((resolve) => waiting.push(resolve));
  else busy += 1;
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else busy -= 1; }
}

// Step 3.
async function complete(db, access, uploadId) {
  if (!(await ready(db))) unavailable(409, "Sending big files isn't available yet.", "not-ready");
  const row = await rowOf(db, access, uploadId);
  if (row.status !== "pending") return present(row);
  const store = files.store();
  const fail = async (message, code = "bad-file") => {
    await store.remove(row.pending_key).catch(() => {});
    await db.query("DELETE FROM class_discussion_uploads WHERE upload_id = $1 AND status = 'pending'", [row.upload_id]);
    unavailable(400, `${row.file_name}: ${message}`, code);
  };
  const head = await store.head(row.pending_key);
  if (!head) unavailable(409, "That file didn't finish sending. Try it again.", "incomplete");
  if (Number(head.size) !== Number(row.declared_size)) await fail("it isn't the size it was said to be.");
  const ext = extOf(row.file_name);
  const kind = row.kind;
  const first = await store.range(row.pending_key, 0, 8191);
  const mismatch = sniff.contentProblem({ originalname: row.file_name, mimetype: "" }, first);
  if (mismatch) await fail(`${mismatch.replace(/^That file /, "it ").replace(/^That file/, "it").replace(/\.$/, "")}.`);

  let finalKey; let thumbKey = null; let width = null; let height = null; let size = Number(row.declared_size); let contentType = row.content_type; let fileName = row.file_name;
  if (kind === "image") {
    // A picture is drawn again (location data and anything hidden dropped), with a thumbnail: the same rules as a picture posted with the text.
    const buffer = Buffer.concat(await collect(await store.stream(row.pending_key)));
    const prepared = await slot(() => files.prepare({ originalname: row.file_name, buffer }, { maxBytes: LIMITS.image.mb * MB, maxMb: LIMITS.image.mb }));
    if (prepared.error) await fail(prepared.error.replace(`${row.file_name}: `, ""));
    finalKey = files.keyFor(row.organization_id, row.discussion_id, prepared.ext);
    await store.put(finalKey, prepared.buffer, prepared.contentType);
    if (prepared.thumb) { thumbKey = files.keyFor(row.organization_id, row.discussion_id, prepared.thumb.ext, "-thumb"); await store.put(thumbKey, prepared.thumb.buffer, prepared.thumb.contentType); }
    ({ size, width, height, contentType, fileName } = { size: prepared.size, width: prepared.width, height: prepared.height, contentType: prepared.contentType, fileName: prepared.fileName });
    await store.remove(row.pending_key).catch(() => {});
  } else {
    if (kind === "file") {
      const rules = documentPatterns(ext);
      if (rules.need.length || rules.forbid.length) {
        const found = await scan(await store.stream(row.pending_key), [...rules.need, ...rules.forbid]);
        if (rules.need.some((p) => !found.has(p.toString("latin1")))) await fail(`it ${rules.why[0]}, so it can't be sent.`);
        if (rules.forbid.some((p) => found.has(p.toString("latin1")))) await fail(`it ${rules.why[1]}, so it can't be sent.`);
      }
    }
    finalKey = files.keyFor(row.organization_id, row.discussion_id, ext);
    // Copied only if the file is still the one that was checked (a replaced file fails the copy).
    try { await store.copy(row.pending_key, finalKey, contentType, { etag: head.etag || "" }); } catch (error) { await fail("it changed while it was being checked."); }
    await store.remove(row.pending_key).catch(() => {});
    thumbKey = row.thumb_key || null; // a video's poster, if the browser sent one
  }
  const updated = await db.query(
    `UPDATE class_discussion_uploads SET status = 'ready', storage_key = $2, thumb_key = COALESCE($3, thumb_key), size_bytes = $4, width = COALESCE($5, width), height = COALESCE($6, height),
            content_type = $7, file_name = $8, completed_at = NOW() WHERE upload_id = $1 AND status = 'pending' RETURNING *`,
    [row.upload_id, finalKey, thumbKey, size, width, height, contentType, fileName]);
  if (!updated.rows[0]) { await files.discard([{ key: finalKey, thumbKey }]); unavailable(409, "That file was already handled.", "done"); }
  return present(updated.rows[0]);
}
async function collect(stream) { const parts = []; for await (const chunk of stream) parts.push(chunk); return parts; }

// A video's poster: one small picture the browser took from a frame, drawn again and kept as the thumbnail.
async function poster(db, access, uploadId, file) {
  const row = await rowOf(db, access, uploadId);
  if (row.kind !== "video" || row.status === "used") unavailable(400, "That file can't have a poster.");
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length || file.buffer.length > LIMITS.POSTER_BYTES) unavailable(400, "The poster is too big.");
  const sharp = require("./sharp");
  let out;
  try {
    const meta = await sharp(file.buffer, { failOn: "error", limitInputPixels: 20e6 }).metadata();
    if (!["jpeg", "png", "webp"].includes(meta.format)) unavailable(400, "The poster isn't a picture.");
    out = await sharp(file.buffer, { failOn: "error", limitInputPixels: 20e6 }).resize(480, 480, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#000000" }).webp({ quality: 70 }).toBuffer({ resolveWithObject: true });
  } catch (error) {
    if (error && error.status) throw error;
    unavailable(400, "The poster couldn't be read.");
  }
  const key = files.keyFor(row.organization_id, row.discussion_id, ".webp", "-poster");
  await files.store().put(key, out.data, "image/webp");
  const old = row.thumb_key;
  await db.query("UPDATE class_discussion_uploads SET thumb_key = $2, width = $3, height = $4 WHERE upload_id = $1", [row.upload_id, key, out.info.width, out.info.height]);
  if (old) await files.store().remove(old).catch(() => {});
  return { uploadId: Number(row.upload_id) };
}

async function cancel(db, access, uploadId) {
  const row = await rowOf(db, access, uploadId);
  if (row.status === "used") unavailable(400, "That file is already part of a post.");
  await files.discard([{ key: row.pending_key, thumbKey: row.thumb_key }, { key: row.storage_key }]);
  await db.query("DELETE FROM class_discussion_uploads WHERE upload_id = $1 AND status <> 'used'", [row.upload_id]);
  return { cancelled: true };
}

const present = (row) => ({ uploadId: Number(row.upload_id), name: row.file_name, kind: row.kind, size: Number(row.size_bytes) || Number(row.declared_size), contentType: row.content_type, width: row.width, height: row.height, ready: row.status === "ready" });

// Step 4, inside the post's transaction: the ready uploads of this person in this discussion become attachments (once).
async function attach(client, access, postId, uploadIds) {
  const ids = [...new Set((uploadIds || []).map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return 0;
  const owner = ownerOf(access);
  const d = access.discussion;
  const { rows } = await client.query(
    "SELECT * FROM class_discussion_uploads WHERE upload_id = ANY($1::int[]) AND discussion_id = $2 AND owner_type = $3 AND owner_id = $4 AND status = 'ready' FOR UPDATE", [ids, d.discussion_id, owner.type, owner.id]);
  if (rows.length !== ids.length) unavailable(400, "A file wasn't ready. Wait for it to finish, or add it again.", "not-ready");
  await client.query(
    `INSERT INTO class_discussion_attachments (post_id, discussion_id, organization_id, kind, file_name, content_type, size_bytes, storage_key, thumb_key, width, height)
     SELECT $1, discussion_id, organization_id, kind, file_name, content_type, size_bytes, storage_key, thumb_key, width, height FROM class_discussion_uploads WHERE upload_id = ANY($2::int[])`, [postId, ids]);
  await client.query("UPDATE class_discussion_uploads SET status = 'used' WHERE upload_id = ANY($1::int[])", [ids]);
  return rows.length;
}
// What a post's chosen uploads weigh, so the post's limits can be checked before it is saved.
async function weigh(db, access, uploadIds) {
  const ids = [...new Set((uploadIds || []).map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return { count: 0, bytes: 0 };
  const owner = ownerOf(access);
  const { rows } = await db.query(
    "SELECT COUNT(*)::int AS n, COALESCE(SUM(size_bytes), 0)::bigint AS bytes FROM class_discussion_uploads WHERE upload_id = ANY($1::int[]) AND discussion_id = $2 AND owner_type = $3 AND owner_id = $4 AND status = 'ready'",
    [ids, access.discussion.discussion_id, owner.type, owner.id]);
  if (rows[0].n !== ids.length) unavailable(400, "A file wasn't ready. Wait for it to finish, or add it again.", "not-ready");
  return { count: rows[0].n, bytes: Number(rows[0].bytes) };
}

// The job: pending (or ready but unused) uploads older than a day are removed, a bounded batch at a time.
async function cleanup(db, { limit = 200, olderThanHours = 24 } = {}) {
  if (!(await ready(db))) return { removed: 0 };
  const { rows } = await db.query(
    "SELECT upload_id, pending_key, storage_key, thumb_key FROM class_discussion_uploads WHERE status <> 'used' AND created_at < NOW() - ($2 || ' hours')::interval ORDER BY created_at LIMIT $1", [limit, String(olderThanHours)]);
  for (const row of rows) await files.discard([{ key: row.pending_key, thumbKey: row.thumb_key }, { key: row.storage_key }]);
  if (rows.length) await db.query("DELETE FROM class_discussion_uploads WHERE upload_id = ANY($1::int[]) AND status <> 'used'", [rows.map((r) => r.upload_id)]);
  return { removed: rows.length };
}

module.exports = { LIMITS, KINDS, ENDINGS, SHOWN, check, kindOf, start, complete, poster, cancel, attach, weigh, cleanup, scan, ready };
