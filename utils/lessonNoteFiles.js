"use strict";

// Files on a lesson plan (feature lesson_notes). Teachers add them, so the same checks as every file a
// person sends us apply (the discussions' rules, utils/discussionFiles.js): the ending must be on a short
// list, the first bytes must match it, a picture is drawn again (no location data), Office files with
// macros and PDFs that run scripts are refused. They are kept privately under lesson-notes/<school>/<note>/
// and opened only through the note's own routes (a link that works for minutes).
const crypto = require("crypto");
const path = require("path");
const files = require("./discussionFiles");

const MAX_FILES = 5;
const MAX_FILE_MB = files.MAX_FILE_MB;
const MAX_FILE_BYTES = files.MAX_FILE_BYTES;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const SHOWN = files.SHOWN;

const keyFor = (organizationId, noteId, ext) =>
  `lesson-notes/${Number(organizationId)}/${Number(noteId)}/${Date.now()}-${crypto.randomBytes(12).toString("hex")}${ext}`;

// Storage: S3 through the app's own helpers; tests put their own in with setStorage.
let storage = null;
const defaultStorage = () => ({
  async put(key, buffer, contentType) {
    const { uploadToS3 } = require("../middleware/s3Upload");
    await uploadToS3({ buffer, mimetype: contentType, originalname: path.basename(key) }, key);
  },
  async remove(key) { await require("../middleware/s3Upload").deleteFromS3(key); },
  async open(res, key, options) { return require("./storedFiles").redirectToFile(res, key, options); },
});
const store = () => storage || (storage = defaultStorage());
const setStorage = (replacement) => { storage = replacement || null; };

// Checks and stores uploaded files ({ originalname, buffer, size }); returns { saved: [rows], errors: [words] }.
// `room` is how many more files the note may take. A file that fails is named and left out; the rest are kept.
async function saveAll(organizationId, noteId, uploads, { room = MAX_FILES, usedBytes = 0 } = {}) {
  const saved = [];
  const errors = [];
  let total = usedBytes;
  for (const upload of uploads || []) {
    if (saved.length >= room) { errors.push(`${files.displayName(upload && upload.originalname)}: a note holds up to ${MAX_FILES} files.`); continue; }
    const prepared = await files.prepare(upload);
    if (prepared.error) { errors.push(prepared.error); continue; }
    if (total + prepared.size > MAX_TOTAL_BYTES) { errors.push(`${prepared.fileName}: the files on one note can be up to ${Math.round(MAX_TOTAL_BYTES / 1048576)} MB together.`); continue; }
    const key = keyFor(organizationId, noteId, prepared.ext);
    try {
      await store().put(key, prepared.buffer, prepared.contentType);
    } catch (error) {
      console.error("[LessonNotes] couldn't store a file:", error && error.message);
      errors.push(`${prepared.fileName}: it couldn't be saved. Try again.`);
      continue;
    }
    total += prepared.size;
    saved.push({ kind: prepared.kind, fileName: prepared.fileName, contentType: prepared.contentType, size: prepared.size, key });
  }
  return { saved, errors };
}

async function discard(rows) {
  for (const row of rows || []) {
    const key = row && (row.key || row.storage_key);
    if (key) await store().remove(key).catch((error) => console.error("[LessonNotes] couldn't remove a file:", error && error.message));
  }
}

// Sends the person to a stored file (the route has already checked who may open it): pictures open in the
// page, everything else downloads.
async function open(res, file) {
  const image = file.kind === "image";
  return store().open(res, file.storage_key, {
    downloadName: String(file.file_name || "file").replace(/[^\x20-\x7e]/g, "_"),
    disposition: image ? "inline" : "attachment",
  });
}

module.exports = { saveAll, discard, open, setStorage, keyFor, MAX_FILES, MAX_FILE_MB, MAX_FILE_BYTES, MAX_TOTAL_BYTES, SHOWN };
