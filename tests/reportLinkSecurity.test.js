// Report card link security: a burst of parallel code guesses gets 5 looks at the code (not more),
// a family's saved file gets a plain safe name, and a send's edited contacts can't add recipients
// outside the students being sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

process.env.DB_SSL = process.env.DB_SSL || "false";
const db = require("../config/db");
const R = require("../utils/reportLinkCodes");
const messaging = require("../controllers/guardianMessagingController");

const LOCAL_DB = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "");
const DB_SKIP = LOCAL_DB ? false : "needs the local test database (:55432)";

test("60 parallel wrong guesses get at most 5 looks at the code, then the link is locked", { skip: DB_SKIP }, async () => {
  const link = `SECTEST${Date.now() % 1e6}`.slice(0, 12);
  const salt = "ab12cd";
  await db.query("DELETE FROM report_link_codes WHERE link_code = $1", [link]);
  await db.query("INSERT INTO report_link_codes (link_code, organization_id, code_hash, salt) VALUES ($1, 63, $2, $3)", [link, R.hashCode("123456", salt), salt]);
  let compares = 0;
  const real = crypto.createHmac;
  crypto.createHmac = function patched(...args) { compares += 1; return real.apply(this, args); };
  try {
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => R.tryCode(db, link, String(100000 + i))));
    assert.ok(compares <= R.MAX_WRONG_TRIES, `${compares} looks at the code`);
    assert.ok(results.filter((r) => r.locked).length >= 55);
    const right = await R.tryCode(db, link, "123456");
    assert.equal(right.ok, false, "the right code is refused while locked");
  } finally {
    crypto.createHmac = real;
    await db.query("DELETE FROM report_link_codes WHERE link_code = $1", [link]);
  }
});

test("a lock that ran out starts a fresh count", { skip: DB_SKIP }, async () => {
  const link = `SECTST2${Date.now() % 1e5}`.slice(0, 12);
  await db.query("DELETE FROM report_link_codes WHERE link_code = $1", [link]);
  await db.query("INSERT INTO report_link_codes (link_code, organization_id, code_hash, salt) VALUES ($1, 63, $2, 'zz')", [link, R.hashCode("123456", "zz")]);
  try {
    for (let i = 0; i < 5; i += 1) await R.tryCode(db, link, "000000");
    await db.query("UPDATE report_link_codes SET locked_until = NOW() - interval '1 second' WHERE link_code = $1", [link]);
    const again = await R.tryCode(db, link, "000001");
    assert.equal(again.locked, undefined);
    assert.equal(again.triesLeft, 4);
    assert.equal((await R.tryCode(db, link, "123456")).ok, true);
  } finally {
    await db.query("DELETE FROM report_link_codes WHERE link_code = $1", [link]);
  }
});

test("the saved file's name is plain words: no CR/LF, quotes, slashes, markup or diacritics", async () => {
  const fake = { query: async () => ({ rows: [{ first_name: "Pa\r\nSet-Cookie: x=1\"", last_name: "Müller<script>../", term_name: "Fall; Semester" }] }) };
  const name = await R.downloadNameFor(fake, "https://bucket.s3.amazonaws.com/report-cards/org_1/x.pdf");
  assert.match(name, /^Report card - .+\.pdf$/);
  assert.ok(!/[\r\n"\\/<>;:]/.test(name.replace(/\.pdf$/, "")), name);
  assert.ok(name.includes("Muller"));
  assert.equal(await R.downloadNameFor({ query: async () => ({ rows: [] }) }, "x"), "");
  assert.equal(await R.downloadNameFor({ query: async () => { throw new Error("db"); } }, "x"), "");
});

test("edited contacts only count for the students being sent, and are capped per student", () => {
  const meta = { 10: { studentName: "A", shortLink: "https://x/r/aaaaaaaaaaa" } };
  const many = Array.from({ length: 40 }, (_, i) => ({ value: `p${i}@example.invalid` }));
  const list = messaging.__buildOverrideRecipients({ 10: many, 11: [{ value: "outsider@example.invalid" }], 99999: [{ value: "ghost@example.invalid" }] }, meta, "email");
  assert.equal(list.length, messaging.MAX_CONTACTS_PER_STUDENT);
  assert.ok(list.every((r) => r.studentId === 10));
});
