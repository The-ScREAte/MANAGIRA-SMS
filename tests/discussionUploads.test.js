// Class discussions: files sent straight to storage (videos, recordings, documents, pictures). The storage here is an in-memory
// stand-in with the same calls as the real one (presigned PUT, HEAD, ranged read, stream, copy). Local database only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

const { Pool } = require("pg");
const features = require("../utils/shards/features");
const classSettings = require("../utils/classSettings");
const discussions = require("../utils/classDiscussions");
const files = require("../utils/discussionFiles");
const uploads = require("../utils/discussionUploads");

let pool; let A;
const realIsOn = features.isOn;
const rid = () => Math.random().toString(36).slice(2, 8);
const bucket = new Map(); // key -> { buffer, type }
const presigned = [];
const storage = {
  async put(key, buffer, type) { bucket.set(key, { buffer, type }); },
  async remove(key) { bucket.delete(key); },
  async open(res, key) { res.opened = key; },
  async presignPut(key, opts) { presigned.push({ key, ...opts }); return `https://storage.test/${key}?signed`; },
  async head(key) { const o = bucket.get(key); return o ? { size: o.buffer.length, contentType: o.type, etag: `"${o.buffer.length}-${o.buffer[0]}"` } : null; },
  async range(key, from, to) { return bucket.get(key).buffer.subarray(from, to + 1); },
  async stream(key) { const b = bucket.get(key).buffer; return Readable.from((function* () { for (let i = 0; i < b.length; i += 1000) yield b.subarray(i, i + 1000); })()); },
  async copy(from, to, type, { etag = "" } = {}) {
    // Like storage's CopySourceIfMatch: a file replaced after it was checked is not copied.
    const o = bucket.get(from);
    if (etag && etag !== `"${o.buffer.length}-${o.buffer[0]}"`) throw new Error("PreconditionFailed");
    bucket.set(to, { buffer: o.buffer, type });
  },
};
// What the browser does: asks for an address, sends the bytes there.
async function sendFile(access, name, buffer, type = "application/octet-stream", declared = buffer.length) {
  const started = await uploads.start(pool, access, { name, size: declared, type });
  const key = presigned[presigned.length - 1].key;
  bucket.set(key, { buffer, type: started.contentType });
  return started;
}
const rejects = async (promise, status, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof discussions.DiscussionError, `a DiscussionError, got ${error && error.stack}`); if (status) assert.equal(error.status, status); if (pattern) assert.match(error.message, pattern); return true; });
};

async function school() {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(`INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated) VALUES ('ZU school', 'x', 'x', $1, 'x', TRUE, TRUE) RETURNING organization_id`, [`zu-${rid()}@example.invalid`]))[0].organization_id;
  const out = { org };
  out.classA = (await q("INSERT INTO classes (class_name, organization_id) VALUES ('ZU A', $1) RETURNING class_id", [org]))[0].class_id;
  out.teacher = (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Tina', 'U', $1, 'x', 'Teacher', $2) RETURNING user_id", [`zu-t-${rid()}@example.invalid`, org]))[0].user_id;
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [out.teacher, out.classA]);
  out.ann = (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('Ann', 'R', $1, $2) RETURNING student_id", [out.classA, org]))[0].student_id;
  out.ben = (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ('Ben', 'R', $1, $2) RETURNING student_id", [out.classA, org]))[0].student_id;
  return out;
}
const staffReq = () => ({ ip: "127.0.0.1", session: { organizationId: A.org, userId: A.teacher, user: { user_id: A.teacher }, userRole: "Teacher", accountType: "Teacher" } });
const studentReq = (id) => ({ ip: "127.0.0.1", session: { organizationId: A.org, studentId: id, userRole: "Student" } });
let did;
const asStudent = (id) => discussions.accessFor(pool, studentReq(id), did, "student");
const post = async (access, text, extra = {}) => {
  await pool.query("UPDATE class_discussion_posts SET created_at = created_at - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [A.org]);
  return discussions.addPost(pool, access, { body: text, ...extra });
};
const mp4 = (n = 5000) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(n)]);
const wav = () => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(100)]);
const pdf = (extra = "") => Buffer.from(`%PDF-1.4\n1 0 obj<<${extra}>>endobj\n%%EOF`);
const docx = (extra = "") => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(`[Content_Types].xml word/document.xml ${extra}`), Buffer.alloc(3000)]);
const png = async (w = 3000, h = 2000) => require("../utils/sharp")({ create: { width: w, height: h, channels: 3, background: "#f00" } }).png().toBuffer();

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 6 });
  features.isOn = (key, opts) => (key === "class_discussions" || key === "class_settings" ? true : realIsOn(key, opts));
  files.setStorage(storage);
  if (!(await uploads.ready(pool))) throw new Error("2027-02-24_class_discussion_uploads.sql hasn't been applied to the local database.");
  A = await school();
  classSettings.forget(A.org); await classSettings.save(pool, A.org, [A.classA], { discussions: true }, {}); classSettings.forget(A.org);
  const req = staffReq();
  did = (await discussions.create(pool, req, await discussions.classAccess(pool, req, A.classA), { title: "Files", audience: "class" })).id;
});
test.after(async () => {
  features.isOn = realIsOn; files.setStorage(null);
  if (pool) {
    for (const t of ["class_discussion_uploads", "class_discussion_attachments", "class_discussion_reads", "class_discussion_posts", "class_discussion_members", "class_discussions", "organization_activity_logs", "notifications", "class_settings"]) await pool.query(`DELETE FROM ${t} WHERE organization_id = $1`, [A.org]).catch(() => {});
    await pool.query("DELETE FROM user_classes WHERE user_id = $1", [A.teacher]).catch(() => {});
    for (const t of ["students", "users", "classes", "organizations"]) await pool.query(`DELETE FROM ${t} WHERE organization_id = $1`, [A.org]).catch(() => {});
    await pool.end();
  }
});

// ── The allowlist and the sizes (no database needed) ──────────────────────────────────────────
test("the allowlist: pictures, videos, recordings, documents and text; never programs, scripts, pages, SVG, archives or macros", () => {
  for (const ok of ["a.jpg", "a.JPEG", "a.png", "a.gif", "a.webp", "v.mp4", "v.MOV", "v.webm", "r.mp3", "r.m4a", "r.wav", "r.ogg", "d.pdf", "d.docx", "d.xlsx", "d.pptx", "d.doc", "d.xls", "d.ppt", "t.txt", "t.csv"]) assert.ok(!uploads.check({ name: ok, size: 1000 }).error, ok);
  for (const bad of ["p.exe", "p.dll", "p.msi", "s.js", "s.sh", "s.bat", "s.ps1", "s.vbs", "p.html", "p.htm", "p.svg", "p.xml", "a.zip", "a.rar", "a.7z", "a.tar", "a.gz", "m.docm", "m.xlsm", "m.pptm", "p.php", "p.jar", "noending", "a.pdf.exe"]) assert.ok(uploads.check({ name: bad, size: 1000 }).error, bad);
});
test("size limits: pictures 15 MB, video 250 MB, recordings 50 MB, documents 25 MB, and nothing empty", () => {
  const MB = 1048576;
  assert.ok(!uploads.check({ name: "a.png", size: 15 * MB }).error);
  assert.match(uploads.check({ name: "a.png", size: 15 * MB + 1 }).error, /over 15 MB/);
  assert.ok(!uploads.check({ name: "v.mp4", size: 250 * MB }).error);
  assert.match(uploads.check({ name: "v.mp4", size: 250 * MB + 1 }).error, /over 250 MB/);
  assert.ok(!uploads.check({ name: "r.mp3", size: 50 * MB }).error);
  assert.match(uploads.check({ name: "r.mp3", size: 51 * MB }).error, /over 50 MB/);
  assert.ok(!uploads.check({ name: "d.pdf", size: 25 * MB }).error);
  assert.match(uploads.check({ name: "d.pdf", size: 26 * MB }).error, /over 25 MB/);
  assert.match(uploads.check({ name: "d.pdf", size: 0 }).error, /empty/);
  assert.match(uploads.check({ name: "d.pdf", size: "abc" }).error, /empty/);
});
test("the real storage address pins the size and the type in its signature, with no checksum added", async () => {
  Object.assign(process.env, { AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "k", AWS_SECRET_ACCESS_KEY: "s", S3_BUCKET_NAME: "test-bucket" });
  delete process.env.AWS_ENDPOINT_URL_S3; delete process.env.AWS_ENDPOINT_URL;
  files.setStorage(null);
  const address = await files.store().presignPut("discussions/1/2/pending/x.mp4", { contentType: "video/mp4", size: 12345, seconds: 900 });
  files.setStorage(storage);
  const signed = decodeURIComponent(/X-Amz-SignedHeaders=([^&]+)/.exec(address)[1]).split(";");
  assert.ok(signed.includes("content-length") && signed.includes("content-type"), signed.join(","));
  assert.doesNotMatch(address, /checksum/i);
  assert.match(address, /X-Amz-Expires=900/);
  assert.match(address, /\/discussions\/1\/2\/pending\/x\.mp4\?/);
});

// ── The journey of a file ─────────────────────────────────────────────────────────────────────
maybe("a video goes start, upload, complete, post: checked by its first bytes, moved from pending, shown as a video", async () => {
  const ann = await asStudent(A.ann);
  const started = await sendFile(ann, "clip.mp4", mp4(), "video/mp4");
  assert.equal(started.method, "PUT");
  const last = presigned[presigned.length - 1];
  assert.match(last.key, new RegExp(`^discussions/${A.org}/${did}/pending/`));
  assert.deepEqual([last.contentType, last.size], ["video/mp4", mp4().length], "type and size are in the signature");
  const done = await uploads.complete(pool, await asStudent(A.ann), started.uploadId);
  assert.equal(done.ready, true);
  assert.equal(done.kind, "video");
  assert.ok(!bucket.has(last.key), "the pending copy is gone");
  const made = await post(await asStudent(A.ann), "my clip", { uploadIds: [started.uploadId] });
  const posts = (await discussions.postsPage(pool, await asStudent(A.ben), { urlFor: () => (a) => `/f/${a.attachment_id}`, markRead: false })).posts;
  const shown = posts.find((p) => p.id === made.postId);
  assert.deepEqual(shown.files.map((f) => [f.kind, f.name, f.type]), [["video", "clip.mp4", "video/mp4"]]);
  // The upload is used once.
  await rejects(post(await asStudent(A.ann), "again", { uploadIds: [started.uploadId] }), 400, /wasn't ready/);
});

maybe("recordings and documents are kept as they are; pictures are drawn again with a thumbnail", async () => {
  const ann = await asStudent(A.ann);
  const a = await sendFile(ann, "voice.wav", wav(), "audio/wav");
  const d = await sendFile(ann, "notes.pdf", pdf(), "application/pdf");
  const i = await sendFile(ann, "big.png", await png(), "image/png");
  const doneA = await uploads.complete(pool, ann, a.uploadId);
  const doneD = await uploads.complete(pool, ann, d.uploadId);
  const doneI = await uploads.complete(pool, ann, i.uploadId);
  assert.deepEqual([doneA.kind, doneD.kind, doneI.kind], ["audio", "file", "image"]);
  assert.ok(doneI.width <= 1600 && doneI.width > 0, "drawn at most 1600 px");
  const row = (await pool.query("SELECT * FROM class_discussion_uploads WHERE upload_id = $1", [i.uploadId])).rows[0];
  assert.ok(row.thumb_key && bucket.get(row.thumb_key).type === "image/webp", "a thumbnail");
  assert.equal(bucket.get(row.storage_key).type, "image/jpeg");
  assert.ok(!bucket.has(row.pending_key));
});

maybe("a fake file (the ending says one thing, the bytes another) is refused and deleted", async () => {
  const ann = await asStudent(A.ann);
  for (const [name, bytes, why] of [
    ["fake.mp4", Buffer.from("<html><script>alert(1)</script></html>"), /isn't really/],
    ["fake.pdf", Buffer.from("MZ\x90\x00 this is a program"), /isn't really/],
    ["fake.mp3", Buffer.from("just some text, not audio at all"), /isn't really/],
    ["fake.png", Buffer.from("<svg onload=alert(1)></svg>"), /isn't really/],
    ["fake.docx", Buffer.from("plain text pretending to be a document"), /isn't really/],
    ["fake.txt", Buffer.from("<!doctype html><html></html>"), /web page/],
  ]) {
    const started = await sendFile(ann, name, bytes);
    const key = presigned[presigned.length - 1].key;
    await rejects(uploads.complete(pool, ann, started.uploadId), 400, why);
    assert.ok(!bucket.has(key), `${name}: removed from storage`);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_uploads WHERE upload_id = $1", [started.uploadId])).rows[0].n, 0, `${name}: the record is gone`);
  }
  // A picture that is a picture by its first bytes but can't be read is refused too.
  const broken = await sendFile(ann, "broken.png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("garbage")]));
  await rejects(uploads.complete(pool, ann, broken.uploadId), 400, /couldn't be read/);
});

maybe("a file replaced after it was checked is never copied (storage is asked to copy only the version that was checked)", async () => {
  const ann = await asStudent(A.ann);
  const started = await sendFile(ann, "swap.pdf", pdf());
  const key = presigned[presigned.length - 1].key;
  const realCopy = storage.copy;
  // Between the check and the copy the sender sends other bytes of the same size to the still-valid address.
  storage.copy = async (from, to, type, opts) => { bucket.set(key, { buffer: Buffer.from(`%PDF-1.4\n1 0 obj<</S/JavaScript>>endobj\n`.padEnd(pdf().length, " ")), type }); return realCopy(from, to, type, opts); };
  try { await rejects(uploads.complete(pool, ann, started.uploadId), 400, /changed while it was being checked/); } finally { storage.copy = realCopy; }
  assert.ok(!bucket.has(key), "the swapped file is removed");
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_uploads WHERE upload_id = $1", [started.uploadId])).rows[0].n, 0);
  assert.match(read("utils/discussionFiles.js"), /CopySourceIfMatch/);
});

maybe("macros and scripts in documents are refused, found as a stream", async () => {
  const ann = await asStudent(A.ann);
  const macro = await sendFile(ann, "macro.docx", docx("word/vbaProject.bin"));
  await rejects(uploads.complete(pool, ann, macro.uploadId), 400, /macros/);
  const scripted = await sendFile(ann, "scripted.pdf", pdf("/JavaScript (app.alert(1))"));
  await rejects(uploads.complete(pool, ann, scripted.uploadId), 400, /scripts/);
  const noOffice = await sendFile(ann, "empty.docx", Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(3000)]));
  await rejects(uploads.complete(pool, ann, noOffice.uploadId), 400, /real Office file/);
  const fine = await sendFile(ann, "fine.docx", docx());
  assert.equal((await uploads.complete(pool, ann, fine.uploadId)).ready, true);
  // The stream scan finds a pattern split across two reads.
  const found = await uploads.scan(Readable.from([Buffer.from("xx vbaPro"), Buffer.from("ject.bin yy")]), [Buffer.from("vbaProject.bin")]);
  assert.ok(found.has("vbaProject.bin"));
});

maybe("oversize and wrong size: refused before any byte, or at the check when the bytes aren't what was said", async () => {
  const ann = await asStudent(A.ann);
  await rejects(uploads.start(pool, ann, { name: "huge.mp4", size: 251 * 1048576 }), 400, /over 250 MB/);
  await rejects(uploads.start(pool, ann, { name: "huge.pdf", size: 26 * 1048576 }), 400, /over 25 MB/);
  await rejects(uploads.start(pool, ann, { name: "tool.exe", size: 1000 }), 400, /only pictures/);
  await rejects(uploads.start(pool, ann, { name: "empty.pdf", size: 0 }), 400, /empty/);
  // Said to be 1,000 bytes, sent more (or less): the stored size is what counts.
  const lying = await sendFile(ann, "lie.mp4", mp4(9000), "video/mp4", 1000);
  await rejects(uploads.complete(pool, ann, lying.uploadId), 400, /size/);
  // Never sent at all.
  const never = await uploads.start(pool, ann, { name: "never.mp4", size: 5000 });
  await rejects(uploads.complete(pool, ann, never.uploadId), 409, /didn't finish/);
});

maybe("only the owner uses an upload, in their own discussion, within the limits of a post", async () => {
  const ann = await asStudent(A.ann);
  const mine = await sendFile(ann, "mine.pdf", pdf(), "application/pdf");
  await uploads.complete(pool, ann, mine.uploadId);
  await rejects(uploads.complete(pool, await asStudent(A.ben), mine.uploadId), 404);
  await rejects(post(await asStudent(A.ben), "stealing", { uploadIds: [mine.uploadId] }), 400, /wasn't ready/);
  await rejects(uploads.cancel(pool, await asStudent(A.ben), mine.uploadId), 404);
  // A file not finished is not ready; more than five files is too many; files off means no files.
  const waiting = await sendFile(ann, "wait.pdf", pdf(), "application/pdf");
  await rejects(post(await asStudent(A.ann), "x", { uploadIds: [waiting.uploadId] }), 400, /wasn't ready/);
  const ids = [];
  for (let i = 0; i < 6; i++) { const u = await sendFile(ann, `f${i}.pdf`, pdf(), "application/pdf"); await uploads.complete(pool, ann, u.uploadId); ids.push(u.uploadId); }
  await rejects(post(await asStudent(A.ann), "six", { uploadIds: ids }), 400, /up to 5 files/);
  await pool.query("UPDATE class_discussions SET allow_files = FALSE WHERE discussion_id = $1", [did]);
  await rejects(uploads.start(pool, await asStudent(A.ann), { name: "x.pdf", size: 100 }), 400, /aren't allowed/);
  await pool.query("UPDATE class_discussions SET allow_files = TRUE WHERE discussion_id = $1", [did]);
  // Cancelling removes the file and the record.
  const gone = await sendFile(await asStudent(A.ann), "gone.pdf", pdf(), "application/pdf");
  const key = presigned[presigned.length - 1].key;
  await uploads.cancel(pool, await asStudent(A.ann), gone.uploadId);
  assert.ok(!bucket.has(key));
});

maybe("how many can be started: at most 10 unfinished", async () => {
  await pool.query("DELETE FROM class_discussion_uploads WHERE organization_id = $1", [A.org]);
  const ben = await asStudent(A.ben);
  for (let i = 0; i < 10; i++) await uploads.start(pool, ben, { name: `p${i}.pdf`, size: 100 });
  await rejects(uploads.start(pool, ben, { name: "p11.pdf", size: 100 }), 429, /Finish or cancel/);
});

maybe("the clean-up removes old unused uploads and their files, a bounded batch at a time, and never a used one", async () => {
  await pool.query("DELETE FROM class_discussion_uploads WHERE organization_id = $1", [A.org]);
  const ann = await asStudent(A.ann);
  const keys = [];
  for (let i = 0; i < 4; i++) { const u = await sendFile(ann, `old${i}.pdf`, pdf(), "application/pdf"); keys.push(presigned[presigned.length - 1].key); void u; }
  const used = await sendFile(ann, "used.pdf", pdf(), "application/pdf");
  await uploads.complete(pool, ann, used.uploadId);
  await post(await asStudent(A.ann), "keep it", { uploadIds: [used.uploadId] });
  await pool.query("UPDATE class_discussion_uploads SET created_at = NOW() - INTERVAL '2 days' WHERE organization_id = $1", [A.org]);
  assert.equal((await uploads.cleanup(pool, { limit: 3 })).removed, 3, "a bounded batch");
  assert.equal((await uploads.cleanup(pool, { limit: 3 })).removed, 1);
  assert.equal((await uploads.cleanup(pool, { limit: 3 })).removed, 0);
  assert.ok(keys.every((k) => !bucket.has(k)));
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM class_discussion_uploads WHERE status = 'used' AND organization_id = $1", [A.org])).rows[0].n, 1);
});

maybe("a video's poster is drawn again small and kept as the thumbnail", async () => {
  const ann = await asStudent(A.ann);
  const v = await sendFile(ann, "poster.mp4", mp4(), "video/mp4");
  await uploads.poster(pool, ann, v.uploadId, { buffer: await png(900, 500) });
  const done = await uploads.complete(pool, ann, v.uploadId);
  const row = (await pool.query("SELECT thumb_key FROM class_discussion_uploads WHERE upload_id = $1", [done.uploadId])).rows[0];
  assert.ok(row.thumb_key);
  assert.equal(bucket.get(row.thumb_key).type, "image/webp");
  await rejects(uploads.poster(pool, ann, v.uploadId, { buffer: Buffer.alloc(500 * 1024) }), 400);
  const p2 = await sendFile(ann, "voice2.wav", wav(), "audio/wav");
  await rejects(uploads.poster(pool, ann, p2.uploadId, { buffer: await png(100, 100) }), 400);
});

// ── What the code says ────────────────────────────────────────────────────────────────────────
test("big files never go through the app's memory, and storage keys are under the private pending folder", () => {
  const code = read("utils/discussionUploads.js");
  assert.match(code, /pending\//);
  assert.doesNotMatch(code, /multer/);
  assert.match(read("controllers/discussionsController.js"), /posterUpload = multer[^;]*400 \* 1024/);
  assert.match(read("jobs/scheduler.js"), /discussion-uploads-cleanup/);
  const client = read("public/js/discussionUploads.js");
  assert.match(client, /1600/);
  assert.match(client, /xhr\.upload\.onprogress/);
  assert.doesNotMatch(client, /\.innerHTML\s*=/);
  const css = read("public/css/classDiscussions.css");
  assert.match(css, /\.cd-video/);
  assert.match(read("public/js/classDiscussions.js"), /preload: 'none', playsinline: true/);
});
