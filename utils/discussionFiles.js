"use strict";

// Files on a class discussion's posts (feature class_discussions). A child may send these, so
// nothing is trusted: the ending must be on a short list, the first bytes must match it
// (utils/uploadSniff.js), a picture is drawn again by sharp (so location data and anything hidden
// in it are dropped) and every file is kept privately under discussions/<school>/<discussion>/,
// opened only through the discussion's own route (a link that works for minutes).
// Never accepted: web pages, SVG, scripts, programs, archives, macros, media.
const crypto = require("crypto");
const path = require("path");
const sniff = require("./uploadSniff");

const MAX_FILE_MB = 10;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const MAX_FILES = 5;
const MAX_POST_BYTES = 25 * 1024 * 1024;
const PICTURE_SIDE = 1600;
const THUMB_SIDE = 480;
const MAX_PIXELS = 40e6;

const IMAGES = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);
const DOCUMENTS = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt"]);
const TYPES = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain",
};
const ALLOWED_ENDINGS = [...IMAGES, ...DOCUMENTS];
const extOf = (name) => path.extname(String(name || "")).toLowerCase();
const isAllowedEnding = (name) => ALLOWED_ENDINGS.includes(extOf(name));
const SHOWN = "pictures (JPG, PNG, GIF, WebP), PDF, Word, Excel, PowerPoint and plain text";

// The name a person sees: no folders, no control characters, at most 120 characters.
function displayName(original) {
  // Emoji in a name are kept whole: a cut never lands inside one, and a half emoji (a lone surrogate) is dropped.
  const base = String(original || "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "").split(/[\\/]/).pop().normalize("NFC").replace(/[\u0000-\u001f\u007f"<>|*?:]/g, "").replace(/\s+/g, " ").trim();
  const ext = extOf(base);
  const stem = Array.from((ext ? base.slice(0, -ext.length) : base).replace(/^\.+/, "").trim()).slice(0, 100).join("") || "file";
  return `${stem}${ext}`;
}
const keyFor = (organizationId, discussionId, ext, suffix = "") =>
  `discussions/${Number(organizationId)}/${Number(discussionId)}/${Date.now()}-${crypto.randomBytes(12).toString("hex")}${suffix}${ext}`;

// The macros an Office file can carry are refused (a new-format file with a macro project, an old-format file with VBA).
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
function officeProblem(ext, buffer) {
  if ([".docx", ".xlsx", ".pptx"].includes(ext)) {
    if (!buffer.includes("[Content_Types].xml")) return "isn't a real Office file";
    if (buffer.includes("vbaProject.bin")) return "contains macros";
    return null;
  }
  if ([".doc", ".xls", ".ppt"].includes(ext) && buffer.subarray(0, 8).equals(OLE_MAGIC)) {
    if (buffer.includes(Buffer.from("_VBA_PROJECT", "utf16le")) || buffer.includes("_VBA_PROJECT") || buffer.includes(Buffer.from("VBA", "utf16le").subarray(0, 6))) return "contains macros";
  }
  return null;
}
// A PDF that starts a program or runs script is refused (a plain one is fine).
function pdfProblem(buffer) {
  const text = buffer.toString("latin1");
  if (/\/Launch\b/.test(text) || /\/JavaScript\b/.test(text) || /\/JS\s*[(<]/.test(text)) return "contains scripts";
  return null;
}

// Checks one uploaded file ({ originalname, buffer, size }) and returns what to store, or { error }.
// Pictures are drawn again (sharp, through utils/sharp.js): turned the right way up, at most 1600 px,
// with no location or camera data; a GIF is kept as a still picture.
async function prepare(file, { maxBytes = MAX_FILE_BYTES, maxMb = MAX_FILE_MB } = {}) {
  const name = displayName(file && file.originalname);
  const ext = extOf(name);
  const buffer = file && file.buffer;
  const fail = (reason) => ({ error: `${name}: ${reason}` });
  if (!Buffer.isBuffer(buffer) || !buffer.length) return fail("it's empty.");
  if (!ALLOWED_ENDINGS.includes(ext)) return fail(`only ${SHOWN} can be sent.`);
  if (buffer.length > maxBytes) return fail(`it's over ${maxMb} MB.`);
  const mismatch = sniff.contentProblem({ originalname: name, mimetype: "" }, buffer.subarray(0, 8192));
  if (mismatch) return fail(`${mismatch.replace(/^That file /, "it ").replace(/^That file/, "it").replace(/\.$/, "")}.`);

  if (IMAGES.has(ext)) {
    let sharp;
    try { sharp = require("./sharp"); } catch (_) { return fail("pictures can't be handled right now."); }
    try {
      const meta = await sharp(buffer, { failOn: "error", limitInputPixels: MAX_PIXELS }).metadata();
      if (!["jpeg", "png", "gif", "webp"].includes(meta.format)) return fail("that isn't a picture we can use.");
      // A picture keeps its see-through parts only when it really has some (a GIF always carries the channel).
      const keepAlpha = Boolean(meta.hasAlpha) && meta.format !== "jpeg" && !(await sharp(buffer, { failOn: "error", limitInputPixels: MAX_PIXELS, animated: false }).stats()).isOpaque;
      const draw = () => sharp(buffer, { failOn: "error", limitInputPixels: MAX_PIXELS, animated: false }).rotate();
      let main = draw().resize(PICTURE_SIDE, PICTURE_SIDE, { fit: "inside", withoutEnlargement: true });
      main = keepAlpha ? main.png({ compressionLevel: 9 }) : main.flatten({ background: "#ffffff" }).jpeg({ quality: 84 });
      const out = await main.toBuffer({ resolveWithObject: true });
      const thumb = await draw().resize(THUMB_SIDE, THUMB_SIDE, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).webp({ quality: 72 }).toBuffer();
      const outExt = keepAlpha ? ".png" : ".jpg";
      const stem = name.slice(0, name.length - ext.length);
      return {
        kind: "image", fileName: `${stem}${outExt}`, ext: outExt, contentType: keepAlpha ? "image/png" : "image/jpeg",
        buffer: out.data, size: out.data.length, width: out.info.width, height: out.info.height,
        thumb: { buffer: thumb, ext: ".webp", contentType: "image/webp" },
      };
    } catch (_) {
      return fail("that picture couldn't be read.");
    }
  }
  const problem = ext === ".pdf" ? pdfProblem(buffer) : officeProblem(ext, buffer);
  if (problem) return fail(`it ${problem}, so it can't be sent.`);
  return { kind: "file", fileName: name, ext, contentType: TYPES[ext] || "application/octet-stream", buffer, size: buffer.length, width: null, height: null, thumb: null };
}

// ── Storage (S3 through the app's own helpers; tests put their own in with setStorage) ───────────
let storage = null;
let presignClient = null;
// A client of its own for upload addresses: no checksum is added to the address (the browser sends the bytes as they are).
function signingClient() {
  if (presignClient) return presignClient;
  const { S3Client } = require("@aws-sdk/client-s3");
  const custom = String(process.env.AWS_ENDPOINT_URL_S3 || process.env.AWS_ENDPOINT_URL || "").trim();
  presignClient = new S3Client({
    region: process.env.AWS_REGION, requestChecksumCalculation: "WHEN_REQUIRED", forcePathStyle: Boolean(custom),
    credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY },
  });
  return presignClient;
}
const bucket = () => String(process.env.S3_BUCKET_NAME || "").trim();
const defaultStorage = () => ({
  async put(key, buffer, contentType) {
    const { uploadToS3 } = require("../middleware/s3Upload");
    await uploadToS3({ buffer, mimetype: contentType, originalname: path.basename(key) }, key);
  },
  async remove(key) { await require("../middleware/s3Upload").deleteFromS3(key); },
  async open(res, key, { downloadName, disposition }) { return require("./storedFiles").redirectToFile(res, key, { downloadName, disposition }); },
  // Direct uploads: the browser sends the file to this address; size and type are part of the signature.
  async presignPut(key, { contentType, size, seconds = 900 }) {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
    return getSignedUrl(signingClient(), new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: contentType, ContentLength: size }),
      { expiresIn: seconds, signableHeaders: new Set(["content-type", "content-length"]) });
  },
  async head(key) {
    const { HeadObjectCommand } = require("@aws-sdk/client-s3");
    try {
      const out = await require("../config/s3").s3Client.send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
      return { size: Number(out.ContentLength) || 0, contentType: out.ContentType || "", etag: out.ETag || "" };
    } catch (error) {
      if (error.name === "NotFound" || error.$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  },
  async range(key, from, to) {
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    const out = await require("../config/s3").s3Client.send(new GetObjectCommand({ Bucket: bucket(), Key: key, Range: `bytes=${from}-${to}` }));
    return Buffer.from(await out.Body.transformToByteArray());
  },
  async stream(key) {
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    return (await require("../config/s3").s3Client.send(new GetObjectCommand({ Bucket: bucket(), Key: key }))).Body;
  },
  // `etag` (what head saw): the copy is refused if the file was replaced after it was checked (the upload address stays valid for a few minutes).
  async copy(fromKey, toKey, contentType, { etag = "" } = {}) {
    const { CopyObjectCommand } = require("@aws-sdk/client-s3");
    await require("../config/s3").s3Client.send(new CopyObjectCommand({ Bucket: bucket(), Key: toKey, CopySource: `${bucket()}/${fromKey.split("/").map(encodeURIComponent).join("/")}`, ContentType: contentType, MetadataDirective: "REPLACE", ...(etag ? { CopySourceIfMatch: etag } : {}) }));
  },
});
const store = () => storage || (storage = defaultStorage());
const setStorage = (replacement) => { storage = replacement || null; };

// Stores what prepare() made; returns the rows to save. A failure part-way removes what was stored.
async function save(organizationId, discussionId, prepared) {
  const saved = [];
  try {
    for (const item of prepared) {
      const key = keyFor(organizationId, discussionId, item.ext);
      await store().put(key, item.buffer, item.contentType);
      const row = { kind: item.kind, fileName: item.fileName, contentType: item.contentType, size: item.size, key, thumbKey: null, width: item.width, height: item.height };
      saved.push(row);
      if (item.thumb) {
        const thumbKey = keyFor(organizationId, discussionId, item.thumb.ext, "-thumb");
        await store().put(thumbKey, item.thumb.buffer, item.thumb.contentType);
        row.thumbKey = thumbKey;
      }
    }
    return saved;
  } catch (error) {
    await discard(saved);
    throw error;
  }
}
async function discard(rows) {
  for (const row of rows || []) {
    for (const key of [row.key, row.thumbKey, row.storage_key, row.thumb_key]) {
      if (key) await store().remove(key).catch((error) => console.error("[Discussions] couldn't remove a file:", error.message));
    }
  }
}
// Sends the person to a stored file: pictures open in the page, everything else downloads.
async function open(res, attachment, { thumb = false } = {}) {
  const key = thumb && attachment.thumb_key ? attachment.thumb_key : attachment.storage_key;
  // Pictures, videos and recordings play in the page; every other file downloads.
  const inline = thumb || ["image", "video", "audio"].includes(attachment.kind);
  return store().open(res, key, { downloadName: thumb && attachment.thumb_key ? null : String(attachment.file_name || "file").replace(/[^\x20-\x7e]/g, "_"), disposition: inline ? "inline" : "attachment" });
}

module.exports = {
  prepare, save, discard, open, setStorage, store, displayName, isAllowedEnding, extOf, keyFor,
  MAX_FILE_MB, MAX_FILE_BYTES, MAX_FILES, MAX_POST_BYTES, ALLOWED_ENDINGS, SHOWN,
};
