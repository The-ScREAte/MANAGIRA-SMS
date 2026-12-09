"use strict";
// Where finished exports are kept: Managira's private storage under school-exports/<school>/ (never a
// public prefix: utils/storedFiles.js), or a folder on this machine (SCHOOL_EXPORT_STORAGE=local:/path,
// for tests and a local copy). The archive streams in as it is made. A download is a link that works for
// five minutes (or, from a folder, a stream), only after the admin's password and session were checked.
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const stored = require("../storedFiles");

const KEY_PATTERN = /^school-exports\/\d+\/\d+-[a-f0-9]{16}\.zip$/;
const keyFor = (orgId, exportId, token) => `school-exports/${Number(orgId)}/${Number(exportId)}-${token}.zip`;
const isExportKey = (key) => KEY_PATTERN.test(String(key || "")) && !stored.isPublicKey(key);

const localDir = () => {
  const value = String(process.env.SCHOOL_EXPORT_STORAGE || "");
  return value.startsWith("local:") ? value.slice(6) : null;
};

function check() {
  if (localDir()) return { ok: true, where: "a folder on this server" };
  if (!String(process.env.S3_BUCKET_NAME || "").trim()) return { ok: false, error: "File storage isn't set up (S3_BUCKET_NAME), so exports have nowhere to be kept." };
  return { ok: true, where: "Managira's private storage" };
}

async function put(key, readable) {
  if (!isExportKey(key)) throw new Error("That isn't an export's storage name.");
  const dir = localDir();
  if (dir) {
    const file = path.join(dir, key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.part`;
    try {
      await pipeline(readable, fs.createWriteStream(temporary));
      await fs.promises.rename(temporary, file);
    } catch (error) {
      await fs.promises.rm(temporary, { force: true });
      throw error;
    }
    return;
  }
  const { Upload } = require("@aws-sdk/lib-storage");
  const { s3Client } = require("../../config/s3");
  await new Upload({
    client: s3Client, queueSize: 2, partSize: 8 * 1024 * 1024, leavePartsOnError: false,
    params: { Bucket: process.env.S3_BUCKET_NAME, Key: key, Body: readable, ContentType: "application/zip", ServerSideEncryption: "AES256" },
  }).done();
}

async function remove(key) {
  if (!key) return;
  if (!isExportKey(key)) throw new Error("That isn't an export's storage name.");
  const dir = localDir();
  if (dir) { await fs.promises.rm(path.join(dir, key), { force: true }); await fs.promises.rm(`${path.join(dir, key)}.part`, { force: true }); return; }
  const { DeleteObjectCommand } = require("@aws-sdk/client-s3");
  const { s3Client } = require("../../config/s3");
  await s3Client.send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }));
}

async function exists(key) {
  if (!isExportKey(key)) return false;
  const dir = localDir();
  if (dir) return fs.promises.stat(path.join(dir, key)).then(() => true, () => false);
  const { HeadObjectCommand } = require("@aws-sdk/client-s3");
  const { s3Client } = require("../../config/s3");
  return s3Client.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key })).then(() => true, () => false);
}

// Answers a request for the file: a five-minute link from storage, or the bytes from the folder.
async function send(res, key, downloadName) {
  if (!isExportKey(key)) return res.status(404).send("That export isn't available.");
  res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  const dir = localDir();
  if (dir) {
    const file = path.join(dir, key);
    const info = await fs.promises.stat(file).catch(() => null);
    if (!info) return res.status(404).send("That export isn't available.");
    res.set({ "Content-Type": "application/zip", "Content-Length": String(info.size), "Content-Disposition": `attachment; filename="${downloadName}"` });
    return pipeline(fs.createReadStream(file), res).catch(() => {});
  }
  return stored.redirectToFile(res, key, { downloadName, disposition: "attachment" });
}

module.exports = { keyFor, isExportKey, check, put, remove, exists, send, localDir };
