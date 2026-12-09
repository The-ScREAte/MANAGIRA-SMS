// Admin › Export a school's data (utils/schoolExport/, docs/SCHOOL_EXPORT.md): that nothing a school saved is left out by
// accident, nothing of another school or any secret is ever in an archive, the files are written the way the manifest says,
// and the queue, the routes and the download behave. The table checks read the local test database's catalog; the
// archive checks make a second school here (with look-alike ids) and take it away again.
// Signing a download link needs a client with credentials: made-up ones are enough for a link that is never opened.
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
process.env.AWS_ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID || "test";
process.env.AWS_SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY || "test";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { Readable } = require("stream");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;

const manifest = require("../utils/schoolExport/manifest");
const serialize = require("../utils/schoolExport/serialize");
const { ZipWriter, safeEntryName } = require("../utils/schoolExport/zipStream");
const plan = require("../utils/schoolExport/plan");
const filesLib = require("../utils/schoolExport/files");
const tables = require("../utils/shards/schoolTables");

let db;
let catalog;
const FOLDER = fs.mkdtempSync(path.join(os.tmpdir(), "mg-export-test-"));
process.env.SCHOOL_EXPORT_STORAGE = `local:${FOLDER}`;
const storage = require("../utils/schoolExport/storage");
const jobs = require("../utils/schoolExport/jobs");
const exporter = require("../utils/schoolExport/exporter");
const REASON = "schoolExport.test";
const admin = { id: 310, email: "user310@example.invalid" };
const fx = { org: null, other: 63 };

test.before(async () => {
  if (!local) return;
  db = require("../config/db");
  await db.query(fs.readFileSync(path.join(__dirname, "../database/migrations/2027-03-10_school_exports.sql"), "utf8"));
  const { loadCatalog } = require("../utils/shards/catalog");
  catalog = await loadCatalog(db);
});

test.after(async () => {
  if (db) {
    await db.query("DELETE FROM school_exports WHERE reason LIKE $1", [`${REASON}%`]).catch(() => {});
    if (fx.org) await removeFixture().catch((error) => console.error("fixture cleanup:", error.message));
    await db.end();
  }
  fs.rmSync(FOLDER, { recursive: true, force: true });
});

// ---- the decisions are complete -----------------------------------------------------------------------------------
test("every table named in the shard registry has a decision here, with a reason when it isn't exported", () => {
  const names = new Set([...Object.keys(tables.LINKED), ...Object.keys(tables.HUB_TABLES), ...tables.REFERENCE, ...tables.PLATFORM]);
  names.forEach((name) => {
    const decision = plan.decide(name, ["organization_id"]);
    if (tables.PLATFORM.has(name)) {
      assert.equal(decision.include, false, `${name} is Managira's`);
      assert.ok(manifest.platformReason(name), `${name} is in schoolTables.js PLATFORM but utils/schoolExport/manifest.js PLATFORM_GROUPS gives no reason`);
    }
  });
});

maybe("every table in the database is exported or left out for a written reason (a new table needs a decision)", () => {
  const undecided = plan.decisionsFor(catalog).filter((d) => d.group === "undecided");
  assert.deepEqual(undecided.map((d) => `${d.table}: ${d.why}`), []);
  const decisions = plan.decisionsFor(catalog);
  assert.ok(decisions.filter((d) => d.include).length > 250, "most tables are a school's");
  decisions.filter((d) => !d.include).forEach((d) => assert.ok(d.why && d.why.length > 10, `${d.table} has a reason`));
});

maybe("what is left out of school tables is real, and every credential-looking column has been decided", () => {
  Object.keys(manifest.EXCLUDED_TABLES).forEach((name) => {
    assert.ok(catalog.tables.has(name), `${name} (EXCLUDED_TABLES) is a table`);
    assert.equal(plan.decide(name, catalog.tables.get(name).columns.map((c) => c.name)).include, false);
    assert.ok(manifest.EXCLUDED_TABLES[name].reason.length > 15 && manifest.EXCLUDED_TABLES[name].kind, `${name} has a kind and reason`);
  });
  for (const [name, columns] of Object.entries(manifest.EXCLUDED_COLUMNS)) {
    assert.ok(catalog.tables.has(name), `${name} (EXCLUDED_COLUMNS) is a table`);
    Object.keys(columns).forEach((column) => assert.ok(catalog.tables.get(name).columns.some((c) => c.name === column), `${name}.${column} is a column`));
  }
  Object.keys(manifest.KEPT_LOOKALIKES).forEach((key) => {
    const [name, column] = key.split(".");
    assert.ok(catalog.tables.has(name) && catalog.tables.get(name).columns.some((c) => c.name === column), `${key} (KEPT_LOOKALIKES) is a column`);
  });
  const undecided = [];
  plan.decisionsFor(catalog).filter((d) => d.include).forEach((d) => {
    catalog.tables.get(d.table).columns.forEach((c) => {
      if (manifest.SECRET_PATTERN.test(c.name) && !manifest.EXCLUDED_COLUMNS[d.table]?.[c.name] && !manifest.KEPT_LOOKALIKES[`${d.table}.${c.name}`]) undecided.push(`${d.table}.${c.name}`);
    });
  });
  assert.deepEqual(undecided, [], "decide these in manifest.js: EXCLUDED_COLUMNS (a secret) or KEPT_LOOKALIKES (not one)");
});

maybe("every exported table belongs to an area, files point at real columns, and every select runs", async () => {
  const ids = new Set(manifest.AREAS.map((a) => a.id));
  assert.equal(ids.size, manifest.AREAS.length);
  const built = plan.buildPlan(catalog, { orgId: 63 });
  assert.ok(built.tables.length > 250);
  for (const t of built.tables) {
    assert.ok(ids.has(t.area), `${t.name} has an area`);
    assert.match(t.from, /IN \(63\)/, `${t.name} reaches its school only through its own filter`);
    assert.ok(t.columns.length, `${t.name} keeps at least one column`);
  }
  for (const source of manifest.FILE_SOURCES) {
    const table = catalog.tables.get(source.table);
    assert.ok(table, `${source.table} is a table`);
    [source.column, source.id, source.name].filter(Boolean).forEach((column) => assert.ok(table.columns.some((c) => c.name === column), `${source.table}.${column} exists`));
    assert.ok(ids.has(source.area), `${source.table} file area`);
  }
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY");
    for (const t of built.tables) await client.query(`SELECT ${t.select} FROM ${t.from} LIMIT 1`).catch((error) => assert.fail(`${t.name}: ${error.message}`));
  } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
});

test("one school's id is a checked whole number, and a link to a school goes through its parent", () => {
  assert.throws(() => plan.withSchool("x IN ($1)", "63; DROP"), /positive whole number/);
  assert.throws(() => plan.withSchool("x IN ($1)", -1));
  assert.equal(plan.withSchool("a IN ($1)", 63), "a IN (63)");
  const guardianStudents = tables.classifyTable("guardian_students", ["guardian_id", "student_id"]);
  assert.match(guardianStudents.where("t"), /t\."student_id" IN \(SELECT parent_row\."student_id" FROM "students" parent_row WHERE parent_row\."organization_id" IN \(\$1\)\)/);
});

// ---- values are written the documented way ---------------------------------------------------------------------------
test("CSV cells are safe in a spreadsheet, and JSON is left as it is", () => {
  const { csvCell, jsonValue } = serialize;
  assert.equal(csvCell("text", "=HYPERLINK(\"http://x\")"), "\"'=HYPERLINK(\"\"http://x\"\")\"");
  for (const bad of ["=1+1", "+1", "-1+1", "@SUM(A1)", "\tx", "\rx"]) assert.ok(csvCell("text", bad).replace(/^"/, "").startsWith("'"), JSON.stringify(bad));
  assert.equal(csvCell("int", -5), "-5", "a real number is not changed");
  assert.equal(csvCell("decimal", "-12.50"), "-12.50");
  assert.equal(csvCell("text", "a,b"), "\"a,b\"");
  assert.equal(csvCell("text", "line\nbreak"), "\"line\nbreak\"");
  assert.equal(csvCell("text", null), "");
  assert.equal(csvCell("bool", false), "false");
  assert.equal(jsonValue("text", "=1+1"), JSON.stringify("=1+1"), "JSON keeps the value exactly");
  assert.equal(jsonValue("decimal", "85.50"), "\"85.50\"");
  assert.equal(jsonValue("int", 7), "7");
  assert.equal(jsonValue("json", "{\"a\":1}"), "{\"a\":1}");
  assert.equal(jsonValue("bool", true), "true");
  assert.equal(jsonValue("text", null), "null");
});

test("a table writer makes valid CSV, JSON and NDJSON", () => {
  const columns = [{ name: "id", kind: "int" }, { name: "name", kind: "text" }, { name: "data", kind: "json" }, { name: "n", kind: "decimal" }];
  const rows = [[1, "A \"quoted\", name", "{\"x\":[1,2]}", "1.10"], [2, "=cmd", null, null]];
  const csv = serialize.tableWriter("csv", columns, { bom: true });
  const text = csv.head() + csv.rows(rows) + csv.tail();
  assert.ok(text.startsWith("\ufeffid,name,data,n\r\n"));
  assert.ok(text.includes("1,\"A \"\"quoted\"\", name\",\"{\"\"x\"\":[1,2]}\",1.10\r\n"));
  assert.ok(text.includes("2,'=cmd,,\r\n"));
  const json = serialize.tableWriter("json", columns);
  const parsed = JSON.parse(json.head() + json.rows([rows[0]]) + json.rows([rows[1]]) + json.tail());
  assert.deepEqual(parsed, [{ id: 1, name: "A \"quoted\", name", data: { x: [1, 2] }, n: "1.10" }, { id: 2, name: "=cmd", data: null, n: null }]);
  const empty = serialize.tableWriter("json", columns);
  assert.deepEqual(JSON.parse(empty.head() + empty.tail()), []);
  const nd = serialize.tableWriter("ndjson", columns);
  assert.deepEqual((nd.head() + nd.rows(rows) + nd.tail()).trim().split("\n").map((l) => JSON.parse(l).id), [1, 2]);
});

maybe("every type is written the documented way", async () => {
  const cases = [
    ["timestamp with time zone", "'2026-12-04 09:30:00+05'::timestamptz", "time", "2026-12-04T04:30:00.000000Z"],
    ["timestamp without time zone", "'2026-12-04 09:30:00'::timestamp", "time", "2026-12-04T09:30:00.000000"],
    ["date", "'2026-12-04'::date", "time", "2026-12-04"],
    ["numeric(12,2)", "85.5::numeric(12,2)", "decimal", "85.50"],
    ["bigint", "9007199254740993::bigint", "decimal", "9007199254740993"],
    ["integer", "42", "int", 42],
    ["boolean", "true", "bool", true],
    ["jsonb", "'{\"a\": [1, 2]}'::jsonb", "json", "{\"a\": [1, 2]}"],
    ["text[]", "ARRAY['a','b']::text[]", "json", "[\"a\", \"b\"]"],
    ["integer[]", "ARRAY[1,2]", "json", "[1, 2]"],
    ["bytea", "'\\x4142'::bytea", "text", "QUI="],
    ["text", "E'it''s \"é\"\\n'", "text", "it's \"é\"\n"],
    ["double precision", "1.5::float8", "float", "1.5"],
  ];
  for (const [type, literal, kind, expected] of cases) {
    const col = serialize.columnPlan("c", type);
    assert.equal(col.kind, kind, type);
    const { rows } = await db.query({ text: `SELECT ${col.sql} AS c FROM (SELECT ${literal} AS c) t`, rowMode: "array" });
    assert.equal(rows[0][0], expected, type);
  }
});

// ---- the archive ----------------------------------------------------------------------------------------------------
test("the zip writer makes archives other tools read, with zip64 entries, and refuses a name that escapes", async () => {
  const file = path.join(FOLDER, "w.zip");
  const out = fs.createWriteStream(file);
  const zip = new ZipWriter(out);
  const big = "row,1,\"x y\"\n".repeat(20000);
  await zip.addEntry("data/a.csv", Readable.from([big.slice(0, 1000), big.slice(1000)]), { zip64: true });
  await zip.addEntry("files/é ü/b.bin", Buffer.from([1, 2, 3]), { deflate: false });
  await zip.addEntry("empty.txt", "");
  await zip.finish();
  out.end();
  await new Promise((resolve) => out.on("close", resolve));
  const unzipper = require("unzipper");
  const directory = await unzipper.Open.file(file);
  assert.deepEqual(directory.files.map((f) => f.path), ["data/a.csv", "files/é ü/b.bin", "empty.txt"]);
  assert.equal((await directory.files[0].buffer()).toString(), big);
  assert.deepEqual([...(await directory.files[1].buffer())], [1, 2, 3]);
  for (const bad of ["../x", "/abs", "a/../../b", "a/./b", "c:\\x\\..\\y", "", "a\u0000b"]) assert.throws(() => safeEntryName(bad), /refuses|archive/, JSON.stringify(bad));
  await assert.rejects(async () => { const z = new ZipWriter(fs.createWriteStream(path.join(FOLDER, "x.zip"))); await z.addEntry("same", "1"); await z.addEntry("same", "2"); }, /already has/);
});

test("a stored file's archive path is built from cleaned parts only, and another school's folder is refused", () => {
  const used = new Set();
  const ref = (overrides) => ({ area: "documents", table: "student_documents", id: "5", fileName: "x.pdf", key: "student-documents/63/5/x.pdf", ...overrides });
  for (const name of ["../../etc/passwd", "/abs/path.pdf", "a\\..\\b.pdf", "..", ".hidden", "con\u0000.pdf", "é ü.pdf"]) {
    const p = filesLib.archivePath(ref({ fileName: name }), used);
    assert.ok(p.startsWith("files/documents/student_documents/5/"), p);
    assert.doesNotThrow(() => safeEntryName(p), p);
    assert.ok(!p.slice(10).includes(".."), p);
  }
  assert.notEqual(filesLib.archivePath(ref(), new Set(["files/documents/student_documents/5/x.pdf"])), "files/documents/student_documents/5/x.pdf", "a second file of the same name gets a number");
  assert.equal(filesLib.usableKey("student-documents/12/5/x.pdf", 63), null, "another school's folder");
  assert.equal(filesLib.usableKey("report-cards/org_12/a.pdf", 63), null);
  assert.equal(filesLib.usableKey("student-documents/63/5/x.pdf", 63), "student-documents/63/5/x.pdf");
  assert.equal(filesLib.usableKey("images/logos/old-flat.png", 63), "images/logos/old-flat.png", "an old key with no school folder is the row's own");
  assert.equal(filesLib.usableKey("profilePlaceholder.png", 63), null, "the app's own placeholder picture isn't a stored file");
  assert.equal(filesLib.usableKey("https://example.com/a/b.png", 63), null, "another site");
  assert.equal(filesLib.usableKey("school-exports/63/1-ab.zip", 63), null, "never an export inside an export");
  assert.equal(filesLib.usableKey("a/../../b", 63), null);
});

test("files over the cap are listed with a link, missing ones are marked, nothing stops the export", async () => {
  process.env.S3_BUCKET_NAME = process.env.S3_BUCKET_NAME || "test-bucket";
  const file = path.join(FOLDER, "f.zip");
  const out = fs.createWriteStream(file);
  const zip = new ZipWriter(out);
  const refs = ["a", "gone", "b", "c", "dup"].map((n, i) => ({ area: "documents", table: "student_documents", id: String(i), column: "storage_key", what: "Student file", key: `student-documents/63/${i}/${n}.png`, fileName: `${n}.png`, duplicate: n === "dup" }));
  refs[4].key = refs[0].key;
  refs[0].key = refs[0].key;
  const open = async (key) => (key.includes("gone") ? null : { stream: Readable.from([Buffer.alloc(600, 1)]), size: 600, contentType: "image/png" });
  const out2 = await filesLib.embedFiles(zip, refs, { embed: true, open, capBytes: 1000 });
  await zip.finish(); out.end();
  assert.deepEqual(out2.rows.map((r) => r.status), ["included", "missing", "link", "link", "included"]);
  assert.equal(out2.rows[4].note, "The same file as an earlier row.");
  assert.equal(out2.embeddedBytes, 600);
  assert.equal(out2.links.length, 2);
  assert.ok(out2.rows[0].sha256.length === 64 && out2.rows[0].archive_path.startsWith("files/"));
  const off = await filesLib.embedFiles(new ZipWriter(fs.createWriteStream(path.join(FOLDER, "g.zip"))), refs.slice(0, 2), { embed: false, open });
  assert.deepEqual(off.rows.map((r) => r.status), ["listed", "listed"]);
});

// ---- a real export ---------------------------------------------------------------------------------------------------
async function makeFixture() {
  const stamp = Date.now();
  const org = (await db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ($1, 'x', 'x', $2, $3) RETURNING organization_id", [`SX Lookalike ${stamp}`, `sx-${stamp}@example.invalid`, "$2b$10$ORGPASSWORDHASHORGPASSWORDHASHORGPASSWORDHASHORGPASSW"])).rows[0].organization_id;
  fx.org = org;
  const klass = (await db.query("INSERT INTO classes (class_name, organization_id) VALUES ('SX Class', $1) RETURNING class_id", [org])).rows[0].class_id;
  const user = (await db.query("INSERT INTO users (organization_id, first_name, last_name, email, account_type, username, password, reset_password_token) VALUES ($1, 'Sx', 'Teacher', $2, 'Teacher', $2, $3, 'RESET-TOKEN-SECRET') RETURNING user_id", [org, `sx-t-${stamp}@example.invalid`, "$2b$10$USERPASSWORDHASHUSERPASSWORDHASHUSERPASSWORDHASHUSERPASS"])).rows[0].user_id;
  // A teacher of this school assigned to a class that belongs to school 63: a link that must never pull a row of 63 in.
  const foreignClass = (await db.query("SELECT class_id FROM classes WHERE organization_id = 63 LIMIT 1")).rows[0].class_id;
  await db.query("INSERT INTO user_classes (user_id, class_id) VALUES ($1, $2), ($1, $3)", [user, klass, foreignClass]);
  const student = (await db.query("INSERT INTO students (first_name, last_name, class_id, organization_id, hometown, image_url) VALUES ($1, 'Pupil', $2, $3, 'Kumasi, \"Ashanti\"', $4) RETURNING student_id", ["=cmd|' /C calc'!A0", klass, org, `student-documents/${org}/1/photo.png`])).rows[0].student_id;
  const guardian = (await db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Sx', 'Parent') RETURNING guardian_id", [org])).rows[0].guardian_id;
  await db.query("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [guardian, student]);
  await db.query("INSERT INTO guardian_accounts (organization_id, guardian_id, login_email, password_hash, reset_password_token) VALUES ($1, $2, $3, $4, 'GUARDIAN-RESET-TOKEN')", [org, guardian, `sx-g-${stamp}@example.invalid`, "$2b$10$GUARDIANHASHGUARDIANHASHGUARDIANHASHGUARDIANHASHGUARDIA"]);
  await db.query("INSERT INTO stored_cards (organization_id, authorization_code, last4, signature) VALUES ($1, 'AUTH_SECRET_CODE_1234', '4242', 'SIG_SECRET')", [org]);
  await db.query("INSERT INTO calendar_connections (organization_id, user_id, provider, access_token, refresh_token) VALUES ($1, $2, 'google', 'ACCESS_TOKEN_SECRET', 'REFRESH_TOKEN_SECRET')", [org, user]);
  await db.query("INSERT INTO sso_connections (organization_id, public_id, provider, protocol, display_name, oidc_client_secret_locked) VALUES ($1, $2, 'google', 'oidc', 'Google', 'CLIENT_SECRET_LOCKED_VALUE')", [org, `sx${stamp}`]);
  await db.query("INSERT INTO student_notes (organization_id, student_id) VALUES ($1, $2)", [org, student]);
  Object.assign(fx, { klass, user, student, guardian, foreignClass });
}
async function removeFixture() {
  const org = fx.org;
  await db.query("DELETE FROM sso_connections WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM calendar_connections WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM stored_cards WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM student_notes WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM guardian_accounts WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM guardian_students WHERE guardian_id = $1", [fx.guardian]);
  await db.query("DELETE FROM guardian_profiles WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM students WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM user_classes WHERE user_id = $1", [fx.user]);
  await db.query("DELETE FROM users WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM classes WHERE organization_id = $1", [org]);
  await db.query("DELETE FROM organizations WHERE organization_id = $1", [org]);
}

async function runAndOpen(orgId, format, extra = {}) {
  const key = storage.keyFor(orgId, 900000 + Math.floor(Math.random() * 99999), crypto.randomBytes(8).toString("hex"));
  const result = await exporter.runExport({ db, orgId, options: { format, includeFiles: true, ...extra }, key, storage, reason: REASON, openFile: async (k) => ({ stream: Readable.from([Buffer.from(`file ${k}`)]), size: 20, contentType: "image/png" }) });
  const unzipper = require("unzipper");
  const dir = await unzipper.Open.file(path.join(FOLDER, key));
  const read = async (name) => (await dir.files.find((f) => f.path === name).buffer()).toString("utf8");
  return { result, dir, read, names: dir.files.map((f) => f.path), key };
}
const lines = (text) => text.split("\n").filter(Boolean);

maybe("an export holds exactly the school's rows, the manifest says so, and nothing of another school or any secret is in it", async () => {
  await makeFixture();
  const mine = await runAndOpen(fx.org, "ndjson");
  const other = await runAndOpen(fx.other, "ndjson");
  const doc = JSON.parse(await mine.read("_manifest.json"));
  assert.equal(doc.school.organization_id, fx.org);
  assert.ok(mine.names.includes("README.txt") && mine.names.includes("files/manifest.ndjson"));

  // Every exported table has its file and its row count equals the database's own, counted the same independent way.
  const built = plan.buildPlan(catalog, { orgId: fx.org });
  assert.equal(doc.tables.length, built.tables.length);
  for (const t of doc.tables) {
    assert.ok(mine.names.includes(t.file), `${t.name} has a file`);
    const text = await mine.read(t.file);
    assert.equal(lines(text).length, t.rows, `${t.name}: rows in the file match the manifest`);
    assert.ok(t.columns.every((c) => c.name && c.type && c.json_type), `${t.name}: columns are described`);
  }
  const leftOut = doc.left_out_tables.map((t) => t.table);
  assert.ok(leftOut.includes("account_mfa") && leftOut.includes("user_sessions") && leftOut.includes("shards"));
  assert.ok(doc.left_out_tables.every((t) => t.reason));

  // This school's own counts, by direct SQL that doesn't use the plan.
  const count = async (sql, ...p) => Number((await db.query(sql, p)).rows[0].n);
  const rowsOf = (name) => doc.tables.find((t) => t.name === name).rows;
  assert.equal(rowsOf("users"), await count("SELECT COUNT(*) n FROM users WHERE organization_id = $1", fx.org));
  assert.equal(rowsOf("students"), 1);
  assert.equal(rowsOf("classes"), 1);
  assert.equal(rowsOf("organizations"), 1);
  assert.equal(rowsOf("guardian_students"), 1);
  assert.equal(rowsOf("user_classes"), 2, "both of the teacher's links are this school's rows");
  assert.equal(rowsOf("enrolled_students"), 0);
  // The look-alike link names a class of school 63 but the class itself is not in this export.
  const classes = lines(await mine.read("data/classes.ndjson")).map((l) => JSON.parse(l));
  assert.deepEqual(classes.map((c) => c.class_id), [fx.klass]);
  assert.ok(!classes.some((c) => c.organization_id === 63));

  // Nothing of the other school is in this one, row by row, in every table.
  for (const t of doc.tables) {
    const mineRows = new Set(lines(await mine.read(t.file)));
    const otherDoc = await other.read(t.file).catch(() => "");
    for (const row of lines(otherDoc)) assert.ok(!mineRows.has(row), `${t.name}: a row of school 63 is in the lookalike school's export`);
    const parsed = [...mineRows].map((l) => JSON.parse(l));
    if (catalog.tables.get(t.name).columns.some((c) => c.name === "organization_id")) parsed.forEach((r) => assert.equal(r.organization_id, fx.org, `${t.name} has only this school's rows`));
  }
  // And the other way: school 63's export holds no row of the lookalike.
  assert.ok(!(await other.read("data/students.ndjson")).includes(String(fx.student) + ",\"first_name\":\"=cmd"));
  assert.ok(!(await other.read("data/users.ndjson")).includes("Sx"));

  // No secret, anywhere in any file.
  const everything = (await Promise.all(mine.dir.files.filter((f) => !f.path.startsWith("files/") || f.path.startsWith("files/manifest")).map((f) => f.buffer().then((b) => b.toString("utf8"))))).join("\n");
  for (const secret of ["$2b$10$", "USERPASSWORDHASH", "GUARDIANHASH", "ORGPASSWORDHASH", "RESET-TOKEN-SECRET", "GUARDIAN-RESET-TOKEN", "AUTH_SECRET_CODE_1234", "SIG_SECRET", "ACCESS_TOKEN_SECRET", "REFRESH_TOKEN_SECRET", "CLIENT_SECRET_LOCKED_VALUE", "sk_live", "sk_test", "whsec_"]) assert.ok(!everything.includes(secret), `${secret} is in the archive`);
  const everythingOf63 = (await Promise.all(other.dir.files.filter((f) => f.path.startsWith("data/")).map((f) => f.buffer().then((b) => b.toString("utf8"))))).join("\n");
  assert.ok(!/\$2[aby]\$\d\d\$/.test(everythingOf63), "no bcrypt hash in school 63's export");
  assert.ok(!/\b(sk|rk)_(live|test)_[A-Za-z0-9]/.test(everythingOf63) && !everythingOf63.includes("whsec_"));
  const users = lines(await mine.read("data/users.ndjson")).map((l) => JSON.parse(l));
  assert.ok(users.length && users.every((u) => !("password" in u) && !("reset_password_token" in u)));
  assert.ok(!("password_hash" in JSON.parse(lines(await mine.read("data/guardian_accounts.ndjson"))[0])));
  const card = JSON.parse(lines(await mine.read("data/stored_cards.ndjson"))[0]);
  assert.equal(card.last4, "4242");
  assert.ok(!("authorization_code" in card) && !("signature" in card));
  const org = JSON.parse(lines(await mine.read("data/organizations.ndjson"))[0]);
  assert.ok(!("password" in org) && !("whatsapp_access_token" in org) && !("sms_twilio_auth_token_encrypted" in org));
  assert.ok(doc.tables.find((t) => t.name === "users").left_out_columns.some((c) => c.name === "password"));

  // The file list names this school's own file; the placeholder-style or foreign ones are not taken.
  const list = lines(await mine.read("files/manifest.ndjson")).map((l) => JSON.parse(l));
  assert.deepEqual(list.map((f) => f.key), [`student-documents/${fx.org}/1/photo.png`]);
  assert.equal(list[0].status, "included");
  assert.ok(mine.names.includes(list[0].archive_path));
  assert.equal(await mine.read(list[0].archive_path), `file student-documents/${fx.org}/1/photo.png`);
});

maybe("CSV and JSON exports carry the same rows, CSV cells are formula-safe, the areas chosen are the only ones, files can be left out", async () => {
  const csv = await runAndOpen(fx.org, "csv", { areas: ["people"], includeFiles: false });
  const json = await runAndOpen(fx.org, "json", { areas: ["people"], includeFiles: false });
  const doc = JSON.parse(await csv.read("_manifest.json"));
  assert.ok(doc.tables.every((t) => t.area === "people"));
  assert.ok(doc.not_chosen_tables.length > 100);
  assert.ok(csv.names.includes("data/students.csv") && !csv.names.includes("data/classes.csv"));
  const students = await csv.read("data/students.csv");
  assert.ok(students.startsWith("\ufeff"));
  assert.ok(students.includes("'=cmd|' /C calc'!A0"), "a student's name that is a formula gets an apostrophe in CSV");
  assert.ok(students.includes("\"Kumasi, \"\"Ashanti\"\"\""));
  const asJson = JSON.parse(await json.read("data/students.json"));
  assert.equal(asJson[0].first_name, "=cmd|' /C calc'!A0", "JSON keeps the value exactly");
  assert.equal(asJson[0].hometown, "Kumasi, \"Ashanti\"");
  const list = JSON.parse(await json.read("files/manifest.json"));
  assert.ok(list.every((f) => f.status === "listed"));
  assert.ok(!json.names.some((n) => n.startsWith("files/people/")), "files were not asked for");
});

maybe("a table that can't be read fails the export cleanly and leaves no archive", async () => {
  const bad = { ...catalog, tables: new Map(catalog.tables) };
  const key = storage.keyFor(fx.org, 900100, "aaaaaaaaaaaaaaaa");
  const broken = await db.query("SELECT 1"); // keep the pool warm
  assert.ok(broken);
  const original = plan.buildPlan;
  const client = await db.connect();
  const faultyDb = { connect: async () => { const c = await db.connect(); const q = c.query.bind(c); c.query = (arg, ...rest) => { const text = typeof arg === "string" ? arg : arg.text; if (/DECLARE mgx_cursor.*FROM "students" t WHERE/.test(text)) return Promise.reject(new Error("boom: relation exploded")); return q(arg, ...rest); }; return c; } };
  client.release();
  await assert.rejects(exporter.runExport({ db: faultyDb, orgId: fx.org, options: { format: "csv" }, key, storage }), (error) => error.table === "students" && /couldn't be read/.test(error.message));
  assert.equal(await storage.exists(key), false, "no half archive is kept");
  assert.equal(plan.buildPlan, original);
  assert.ok(bad);
});

// ---- the queue ------------------------------------------------------------------------------------------------------
const wait = async (cond, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await cond(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };
const start = (overrides = {}) => jobs.enqueue(db, { orgId: fx.org, admin, reason: `${REASON} run`, contactConfirmed: true, input: { format: "csv" }, ...overrides });

maybe("an export is refused without a reason, the contact tick, or a real school, and a school has one open at a time", async () => {
  assert.match((await start({ reason: "  " })).refused, /why/);
  assert.match((await start({ reason: "x".repeat(301) })).refused, /too long/);
  assert.match((await start({ contactConfirmed: false })).refused, /authorised contact/);
  assert.match((await start({ orgId: 2147483000 })).refused, /doesn't exist/);
  const first = await start();
  assert.ok(first.job, JSON.stringify(first));
  const second = await start({ reason: `${REASON} second` });
  assert.ok(second.busy, "a second export for the school waits for the first");
  await wait(async () => (await jobs.get(db, first.job.export_id)).status === "ready");
  const done = await jobs.get(db, first.job.export_id);
  assert.equal(done.status, "ready");
  assert.equal(done.files_embedded, 0);
  const file = path.join(FOLDER, done.result_key);
  assert.equal(Number(done.size_bytes), fs.statSync(file).size);
  assert.equal(done.sha256, crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  assert.ok(new Date(done.expires_at) > Date.now() + 6 * 86400000);
  assert.ok(Array.isArray(done.tables) && done.tables.length > 250 && done.tables.every((t) => Number.isInteger(t.rows)));
  assert.match(done.result_key, /^school-exports\/\d+\/\d+-[a-f0-9]{16}\.zip$/);
  assert.equal(require("../utils/storedFiles").isPublicKey(done.result_key), false);
  await jobs.remove(db, done.export_id);
  assert.equal(fs.existsSync(file), false, "deleting removes the stored file");
  assert.equal(await jobs.get(db, done.export_id), null);
});

maybe("an admin can start only so many exports an hour", async () => {
  const probe = { id: 4242424, email: "limit@example.invalid" };
  for (let i = 0; i < jobs.STARTS_PER_HOUR; i += 1) {
    await db.query("INSERT INTO school_exports (organization_id, requested_by_user_id, reason, file_token, status) VALUES ($1, $2, $3, 'x', 'failed')", [fx.org, probe.id, `${REASON} limit`]);
  }
  assert.match((await start({ admin: probe })).refused, /exports in the last hour/);
});

maybe("a queued export can be cancelled, a running one is taken back, and a stale one goes back in the queue once", async () => {
  const queued = (await db.query("INSERT INTO school_exports (organization_id, requested_by_user_id, reason, file_token, status, env) VALUES ($1, $2, $3, 'bbbbbbbbbbbbbbbb', 'queued', 'ghost') RETURNING export_id", [fx.org, admin.id, `${REASON} q`])).rows[0].export_id;
  assert.equal((await jobs.cancel(db, queued)).status, "cancelled");
  assert.equal((await jobs.get(db, queued)).status, "cancelled");
  assert.equal(await jobs.cancel(db, queued), null, "a finished one can't be cancelled");
  const stale = (await db.query("INSERT INTO school_exports (organization_id, requested_by_user_id, reason, file_token, status, attempts, heartbeat_at, env) VALUES ($1, $2, $3, 'cccccccccccccccc', 'running', 1, NOW() - INTERVAL '5 minutes', $4) RETURNING export_id", [fx.org, admin.id, `${REASON} s`, process.env.NODE_ENV === "production" ? "production" : "development"])).rows[0].export_id;
  await jobs.recover(db);
  assert.equal((await jobs.get(db, stale)).status, "queued", "back in the queue");
  await db.query("UPDATE school_exports SET status = 'running', attempts = 2, heartbeat_at = NOW() - INTERVAL '5 minutes' WHERE export_id = $1", [stale]);
  await jobs.recover(db);
  const failed = await jobs.get(db, stale);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /Nothing was handed over/);
  assert.ok(!/select|from "|stack/i.test(failed.error), "plain words, never SQL");
});

maybe("a running export that is cancelled stops and leaves nothing behind; a failed one says which table in plain words", async () => {
  const original = exporter.runExport;
  try {
    exporter.runExport = async ({ isCancelled, key }) => { await storage.put(key, Readable.from([Buffer.from("partial")])); await wait(() => isCancelled(), 10000); throw new exporter.Cancelled(); };
    const out = await start({ reason: `${REASON} cancel` });
    await wait(async () => (await jobs.get(db, out.job.export_id)).status === "running");
    await jobs.cancel(db, out.job.export_id);
    await wait(async () => (await jobs.get(db, out.job.export_id)).status === "cancelled");
    assert.equal(await storage.exists(storage.keyFor(fx.org, out.job.export_id, out.job.file_token)), false);
    exporter.runExport = async () => { throw new exporter.TableFailed("attendance_records", new Error("relation \"x\" does not exist")); };
    const bad = await start({ reason: `${REASON} fail` });
    await wait(async () => (await jobs.get(db, bad.job.export_id)).status === "failed");
    const row = await jobs.get(db, bad.job.export_id);
    assert.match(row.error, /"attendance_records" couldn't be read, so nothing was exported/);
    assert.ok(!/relation|does not exist/.test(row.error));
  } finally { exporter.runExport = original; }
});

maybe("expired exports are removed from storage by the nightly purge", async () => {
  const key = storage.keyFor(fx.org, 900200, "dddddddddddddddd");
  await storage.put(key, Readable.from([Buffer.from("zip")]));
  const id = (await db.query("INSERT INTO school_exports (organization_id, requested_by_user_id, reason, file_token, status, result_key, expires_at) VALUES ($1, $2, $3, 'dddddddddddddddd', 'ready', $4, NOW() - INTERVAL '1 minute') RETURNING export_id", [fx.org, admin.id, `${REASON} old`, key])).rows[0].export_id;
  const fresh = storage.keyFor(fx.org, 900201, "eeeeeeeeeeeeeeee");
  await storage.put(fresh, Readable.from([Buffer.from("zip")]));
  const keep = (await db.query("INSERT INTO school_exports (organization_id, requested_by_user_id, reason, file_token, status, result_key, expires_at) VALUES ($1, $2, $3, 'eeeeeeeeeeeeeeee', 'ready', $4, NOW() + INTERVAL '3 days') RETURNING export_id", [fx.org, admin.id, `${REASON} fresh`, fresh])).rows[0].export_id;
  await jobs.purgeExpired(db);
  assert.equal(await storage.exists(key), false);
  assert.equal((await jobs.get(db, id)).status, "expired");
  assert.equal((await jobs.get(db, id)).result_key, null);
  assert.equal(await storage.exists(fresh), true);
  assert.equal((await jobs.get(db, keep)).status, "ready");
});

// ---- the page's door ------------------------------------------------------------------------------------------------
test("every address of the export is Admin only and asks for the password again; a Mini Admin, a worker and a school are refused", () => {
  const { ROUTES } = require("../utils/adminRouteMap");
  const gate = require("../middleware/adminGate");
  const mine = Object.entries(ROUTES).filter(([key]) => /school-export|data-export/.test(key));
  assert.ok(mine.length >= 8);
  for (const [key, entry] of mine) {
    assert.equal(entry.who, "admin", key);
    if (!/data-export/.test(key)) assert.equal(entry.fresh, true, `${key} asks for the password again`);
    for (const type of ["Mini Admin", "Internal Worker", "Manager", "Teacher"]) assert.ok(!gate.WHO[entry.who].includes(type), `${key}: ${type}`);
    if (/:id/.test(key)) assert.deepEqual(entry.ints, ["id"], `${key}: a plain whole number`);
    if (/^POST/.test(key) || /download/.test(key)) assert.ok(entry.audit, `${key} is audited`);
  }
  assert.equal(ROUTES["POST /school-export"].ints[0], "organizationId");
  assert.equal(ROUTES["POST /school-export/hub"].ints[0], "hubId");
  assert.ok(!ROUTES["POST /generate-organization-csv"], "the old export is gone");
});

maybe("only the admin who started an export can download it, only while it is ready, with safe headers", async () => {
  const controller = require("../controllers/schoolExportController");
  const key = storage.keyFor(fx.org, 900300, "ffffffffffffffff");
  await storage.put(key, Readable.from([Buffer.from("PK-zip-bytes")]));
  const id = (await db.query("INSERT INTO school_exports (organization_id, school_name, format, requested_by_user_id, reason, file_token, status, result_key, expires_at, finished_at) VALUES ($1, 'Big, Fancy \"School\"', 'csv', $2, $3, 'ffffffffffffffff', 'ready', $4, NOW() + INTERVAL '3 days', NOW()) RETURNING export_id", [fx.org, admin.id, `${REASON} dl`, key])).rows[0].export_id;
  const express = require("express");
  const app = express();
  const flashes = [];
  app.use((req, _res, next) => { req.session = { userId: Number(req.get("x-user")) }; req.flash = (t, m) => { if (m) flashes.push(m); return []; }; next(); });
  app.get("/school-export/:id/download", controller.download);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/school-export/${id}/download`;
    const refused = await fetch(base, { headers: { "x-user": "999" }, redirect: "manual" });
    assert.equal(refused.status, 302);
    assert.match(flashes.at(-1), /only by the admin who started it/);
    const ok = await fetch(base, { headers: { "x-user": String(admin.id) } });
    assert.equal(ok.status, 200);
    assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), "PK-zip-bytes");
    assert.equal(ok.headers.get("cache-control"), "no-store");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.match(ok.headers.get("content-disposition"), /^attachment; filename="managira-export-Big-Fancy-School-\d{4}-\d\d-\d\d-csv\.zip"$/);
    await db.query("UPDATE school_exports SET status = 'expired' WHERE export_id = $1", [id]);
    await fetch(base, { headers: { "x-user": String(admin.id) }, redirect: "manual" });
    assert.match(flashes.at(-1), /isn't ready/);
  } finally { server.close(); }
});

test("the school's folders list the exports folder, so a deleted school takes its exports with it", () => {
  const prefixes = require("../utils/schoolFiles").prefixesFor(63);
  assert.ok(prefixes.includes("school-exports/63/"));
  assert.ok(!require("../utils/storedFiles").PUBLIC_PREFIXES.some((p) => "school-exports/63/x.zip".startsWith(p)));
});
