// Report card links protected with a code (utils/reportLinkCodes.js, feature report_link_codes).
// Uses the local copy's database (DB_CONNECTION_STRING) and the throwaway school 63; every row made is removed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { Pool } = require("pg");

// Needs the local test database; without it (CI, a plain checkout) the file is skipped.
if (!/127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "")) {
  test("needs the local test database (:55432)", { skip: "needs the local test database (:55432)" }, () => {});
  return;
}

process.env.DB_SSL = process.env.DB_SSL || "false";
const pool = new Pool({ connectionString: process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres", max: 4 });
const rlc = require("../utils/reportLinkCodes");
const { createShortLink, resolveShortLink } = require("../utils/shortLink");
const features = require("../utils/shards/features");

const ORG = 63;
const madeLinks = [];
let featureIsOn = true;
const realIsOn = features.isOn;
features.isOn = (key, opts) => (key === rlc.FEATURE ? featureIsOn : realIsOn(key, opts));

async function newLink(target = "images/report-cards/63/1/test.pdf", org = ORG) {
  const url = await createShortLink(pool, { targetUrl: target, organizationId: org, baseUrl: "https://managira.test" });
  madeLinks.push(rlc.linkCodeOf(url));
  return url;
}

test.after(async () => {
  features.isOn = realIsOn;
  const targets = ["images/report-cards/63/1/test.pdf", "images/report-cards/1/1/x.pdf", "missing/old.pdf"];
  await pool.query("DELETE FROM report_link_codes WHERE link_code IN (SELECT code FROM short_links WHERE target_url = ANY($1::text[])) OR link_code = ANY($2::text[])", [targets, madeLinks]);
  await pool.query("DELETE FROM short_links WHERE target_url = ANY($1::text[]) OR code = ANY($2::text[])", [targets, madeLinks]);
  await pool.query("DELETE FROM report_link_settings WHERE organization_id = $1", [ORG]);
  await pool.end();
});

test("a code is 4 to 6 digits, made at random, and only a keyed hash is kept", () => {
  assert.ok(rlc.isValidCode("1234") && rlc.isValidCode("123456"));
  for (const bad of ["123", "1234567", "12a4", "", "12 34", null]) assert.equal(rlc.isValidCode(bad), false, String(bad));
  for (let i = 0; i < 50; i += 1) assert.match(rlc.generateCode(6), /^\d{6}$/);
  assert.match(rlc.generateCode(4), /^\d{4}$/);
  const salt = "abc123";
  const hash = rlc.hashCode("482913", salt);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(!hash.includes("482913"));
  assert.equal(rlc.matches("482913", salt, hash), true);
  assert.equal(rlc.matches("48 29-13", salt, hash), true, "spaces and dashes a family types are ignored");
  assert.equal(rlc.matches("482914", salt, hash), false);
  assert.equal(rlc.matches("482913", "other-salt", hash), false, "the salt is part of the hash");
  assert.equal(rlc.matches("482913", salt, ""), false);
});

test("protecting makes new links, keeps only hashes, and refuses another school's link", async () => {
  const open = await newLink();
  const other = await newLink("images/report-cards/1/1/x.pdf", 1);
  const map = await rlc.protectLinks(pool, { organizationId: ORG, links: [open], code: "246810".slice(0, 6) });
  const fresh = map.get(open);
  madeLinks.push(rlc.linkCodeOf(fresh));
  assert.ok(fresh && fresh !== open, "a new link, the first text keeps working");
  assert.match(fresh, /^https:\/\/managira\.test\/r\/[A-Za-z0-9_-]{11}$/, "short, absolute, 64 random bits");
  const rows = (await pool.query("SELECT * FROM report_link_codes WHERE link_code = $1", [rlc.linkCodeOf(fresh)])).rows;
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows[0]).includes("246810"), "the code is not stored");
  assert.equal((await pool.query("SELECT 1 FROM report_link_codes WHERE link_code = $1", [rlc.linkCodeOf(open)])).rowCount, 0, "the old link stays unprotected");
  const target = (await pool.query("SELECT target_url FROM short_links WHERE code = $1", [rlc.linkCodeOf(fresh)])).rows[0].target_url;
  assert.equal(target, "images/report-cards/63/1/test.pdf");
  const crossed = await rlc.protectLinks(pool, { organizationId: ORG, links: [other], code: "1234" });
  assert.equal(crossed.size, 0, "a link of another school is never protected from here");
  await assert.rejects(rlc.protectLinks(pool, { organizationId: ORG, links: [open], code: "12" }), /4 to 6 digits/);
});

test("5 wrong tries lock the link for 15 minutes, even for the right code; parallel guesses can't beat it", async () => {
  const link = await newLink();
  const fresh = (await rlc.protectLinks(pool, { organizationId: ORG, links: [link], code: "4321" })).get(link);
  const code = rlc.linkCodeOf(fresh);
  madeLinks.push(code);
  assert.deepEqual(await rlc.tryCode(pool, code, "0000"), { ok: false, triesLeft: 4 });
  assert.equal((await rlc.tryCode(pool, code, "4321")).ok, true, "the right code opens it and clears the count");
  for (let i = 0; i < 4; i += 1) assert.equal((await rlc.tryCode(pool, code, "1111")).ok, false);
  const fifth = await rlc.tryCode(pool, code, "1111");
  assert.equal(fifth.locked, true);
  assert.equal((await rlc.tryCode(pool, code, "4321")).ok, false, "locked: even the right code waits");
  assert.equal((await rlc.tryCode(pool, code, "4321")).locked, true);
  await pool.query("UPDATE report_link_codes SET locked_until = NOW() - interval '1 minute' WHERE link_code = $1", [code]);
  assert.equal((await rlc.tryCode(pool, code, "4321")).ok, true, "after the wait it works again");

  const link2 = await newLink();
  const fresh2 = (await rlc.protectLinks(pool, { organizationId: ORG, links: [link2], code: "9999" })).get(link2);
  const code2 = rlc.linkCodeOf(fresh2);
  madeLinks.push(code2);
  const burst = await Promise.all(Array.from({ length: 30 }, (_, i) => rlc.tryCode(pool, code2, String(1000 + i))));
  assert.equal(burst.filter((r) => r.triesLeft !== undefined || r.locked).length, 30);
  assert.ok(burst.filter((r) => r.triesLeft !== undefined).length <= 5, "no more than 5 looks at the code in a burst");
  assert.equal((await rlc.tryCode(pool, "nope-nope-nope", "1234")).ok, false);
});

test("a network gets 40 tries per 15 minutes across every link", () => {
  const now = Date.now();
  let allowed = 0;
  for (let i = 0; i < 60; i += 1) if (rlc.networkAllowed("203.0.113.9", now)) allowed += 1;
  assert.equal(allowed, rlc.NETWORK_TRIES);
  assert.equal(rlc.networkAllowed("203.0.113.9", now + 16 * 60 * 1000), true, "a new window starts after 15 minutes");
  assert.equal(rlc.networkAllowed("203.0.113.10", now), true, "another network is untouched");
});

test("the unlock cookie is signed, belongs to one link and ends after 30 minutes", () => {
  const cookie = rlc.unlockCookie("AAAAAAAAAAA");
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.path, "/r/AAAAAAAAAAA");
  assert.equal(cookie.options.maxAge, 30 * 60 * 1000);
  const req = (value, name = cookie.name) => ({ headers: { cookie: `a=b; ${name}=${value}` } });
  assert.equal(rlc.isUnlocked(req(cookie.value), "AAAAAAAAAAA"), true);
  assert.equal(rlc.isUnlocked(req(cookie.value), "BBBBBBBBBBB"), false, "not for another link");
  assert.equal(rlc.isUnlocked(req(cookie.value.replace(/.$/, "x")), "AAAAAAAAAAA"), false, "tampered");
  assert.equal(rlc.isUnlocked(req(cookie.value), "AAAAAAAAAAA", Date.now() + 31 * 60 * 1000), false, "expired");
  assert.equal(rlc.isUnlocked({ headers: {} }, "AAAAAAAAAAA"), false);
  assert.equal(rlc.isUnlocked(req("1.2"), "AAAAAAAAAAA"), false);
});

test("a send: code in the message only when chosen; links swapped; feature off changes nothing", async () => {
  const a = await newLink();
  const b = await newLink();
  const recipients = [{ studentId: 1, shortLink: a }, { studentId: 1, shortLink: a }, { studentId: 2, shortLink: b }];
  const meta = { 1: { shortLink: a }, 2: { shortLink: b } };

  featureIsOn = false;
  assert.equal(await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true }, recipients, studentMetaById: meta, message: "Hi {{shortLink}}" }), null);
  assert.equal(recipients[0].shortLink, a, "feature off: the link is the one made before");

  featureIsOn = true;
  assert.equal(await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: false }, recipients, studentMetaById: meta, message: "Hi" }), null, "left off: unchanged");
  assert.equal(recipients[2].shortLink, b);
  assert.deepEqual(await rlc.settingsFor(pool, ORG), { protect: false, includeCode: false }, "the choice is remembered");

  await assert.rejects(rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true, codeMode: "own", accessCode: "12" }, recipients, studentMetaById: meta, message: "Hi" }), /4 to 6 digits/);

  const hidden = await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true, codeMode: "own", accessCode: "5566", includeCode: false }, recipients, studentMetaById: meta, message: "Report: {{shortLink}}" }, ORG);
  for (const r of recipients) madeLinks.push(rlc.linkCodeOf(r.shortLink));
  assert.equal(hidden.code, "5566");
  assert.equal(recipients[0].shortLink, recipients[1].shortLink, "one student, one protected link");
  assert.notEqual(recipients[0].shortLink, recipients[2].shortLink);
  assert.equal(meta[1].shortLink, recipients[0].shortLink, "the contact editor's links follow");
  assert.ok(!hidden.messageFor("sms").includes("5566"), "not included: the code is not in the text");
  assert.ok(!hidden.messageFor("email").includes("5566"), "nor in the email");
  assert.match(hidden.messageFor("sms"), /code is needed/);
  assert.deepEqual(await rlc.settingsFor(pool, ORG), { protect: true, includeCode: false });

  const c = await newLink();
  const shown = await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true, codeMode: "auto", includeCode: true }, recipients: [{ shortLink: c }], studentMetaById: {}, message: "Report: {{shortLink}}" });
  madeLinks.push(...(await pool.query("SELECT code FROM short_links WHERE organization_id = $1 AND created_at > NOW() - interval '1 minute'", [ORG])).rows.map((r) => r.code));
  assert.match(shown.code, /^\d{6}$/);
  assert.equal(shown.messageFor("sms").split(shown.code).length, 2, "the code once");
  assert.match(shown.messageFor("sms"), /Code: \d{6}$/);
  const inPlace = await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true, codeMode: "own", accessCode: "7788", includeCode: true }, recipients: [{ shortLink: await newLink() }], studentMetaById: {}, message: "Open {{shortLink}} with {{accessCode}}." });
  assert.equal(inPlace.messageFor("sms"), "Open {{shortLink}} with 7788.", "a placeholder the sender wrote is filled in, not repeated");
  const dropped = await rlc.prepareSend(pool, { organizationId: ORG, body: { protect: true, codeMode: "own", accessCode: "7788", includeCode: false }, recipients: [], studentMetaById: {}, message: "Open {{accessCode}} x" });
  assert.ok(!dropped.messageFor("sms").includes("7788"), "a placeholder never leaks the code when it isn't included");

  const rows = (await pool.query("SELECT code_hash, salt FROM report_link_codes WHERE organization_id = $1", [ORG])).rows;
  assert.ok(rows.length >= 3);
  for (const row of rows) for (const code of ["5566", "7788", shown.code]) assert.ok(!JSON.stringify(row).includes(code), "no code in storage");
});

test("the activity log never records a link code", () => {
  assert.match(fs.readFileSync(path.join(__dirname, "..", "utils", "activityLog.js"), "utf8"), /SENSITIVE_KEYS = new Set\(\[[^\]]*"accessCode"/s);
});

// The public route, as a visitor with no sign-in sees it.
async function withServer(run) {
  const app = express();
  app.set("views", path.join(__dirname, "..", "views"));
  app.set("view engine", "ejs");
  app.use((req, res, next) => { res.locals.publicImageUrl = (v) => `/img/${v}`; next(); });
  const signedUrl = async (target) => (/^missing/.test(target) ? "" : `https://files.test/${target}?sig=1`);
  app.post("/r/:code", express.urlencoded({ extended: false }), async (req, res) => {
    if ((await rlc.submit(req, res, pool)) === false) res.sendStatus(404);
  });
  app.get("/r/:code", async (req, res) => {
    if ((await rlc.open(req, res, pool, { resolveShortLink, signedUrl })) === false) res.status(299).send("as before");
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await run(base); } finally { await new Promise((resolve) => server.close(resolve)); }
}

const call = (url, options = {}) => fetch(url, { redirect: "manual", ...options });
const form = (code) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `code=${encodeURIComponent(code)}` });

test("a family opens the link with no sign-in: a protected one asks for the code, a wrong code is refused, the right one opens it", async () => {
  const plain = await newLink();
  const link = await newLink();
  const fresh = (await rlc.protectLinks(pool, { organizationId: ORG, links: [link], code: "135790".slice(0, 6) })).get(link);
  const code = rlc.linkCodeOf(fresh);
  madeLinks.push(code);
  const expired = await newLink("missing/old.pdf");

  await withServer(async (base) => {
    featureIsOn = true;
    let r = await call(`${base}/r/${rlc.linkCodeOf(plain)}`);
    assert.equal(r.status, 302, "an unprotected link goes straight to the PDF");
    assert.match(r.headers.get("location"), /^https:\/\/files\.test\//);

    r = await call(`${base}/r/${code}`);
    assert.equal(r.status, 200);
    let html = await r.text();
    assert.match(html, /Enter your code/);
    assert.ok(!html.includes("files.test"), "no file address before the code");
    assert.match(r.headers.get("cache-control"), /no-store/);
    assert.match(html, /Managira Int\. School/, "the school's name");
    assert.match(html, /name="viewport"/, "phone friendly");

    r = await call(`${base}/r/${code}`, form("000000"));
    assert.equal(r.status, 401);
    html = await r.text();
    assert.match(html, /That code isn(?:&#39;|')t right\. 4 tries left\./);

    r = await call(`${base}/r/${code}`, form("135790"));
    assert.equal(r.status, 303);
    const cookie = r.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, new RegExp(`Path=/r/${code}`));
    r = await call(`${base}/r/${code}`, { headers: { cookie: cookie.split(";")[0] } });
    assert.equal(r.status, 302, "with the cookie the PDF opens");
    assert.match(r.headers.get("location"), /^https:\/\/files\.test\//);
    r = await call(`${base}/r/${code}`);
    assert.equal(r.status, 200, "a fresh browser asks again");

    r = await call(`${base}/r/${rlc.linkCodeOf(expired)}`);
    assert.equal(r.status, 410);
    assert.match(await r.text(), /This link has expired/);

    for (let i = 0; i < 5; i += 1) await call(`${base}/r/${code}`, form("111111"));
    r = await call(`${base}/r/${code}`, form("135790"));
    assert.equal(r.status, 429, "locked after 5 wrong tries");
    assert.match(await r.text(), /Please wait/);
    r = await call(`${base}/r/${code}`);
    assert.equal(r.status, 429, "the code page itself says to wait");

    r = await call(`${base}/r/${rlc.linkCodeOf(plain)}`, form("1234"));
    assert.equal(r.status, 404, "an unprotected link takes no code");

    featureIsOn = false;
    r = await call(`${base}/r/${code}`);
    assert.equal(r.status, 299, "feature off: the route does what it did before");
    r = await call(`${base}/r/${code}`, form("135790"));
    assert.equal(r.status, 404);
    featureIsOn = true;
  });
});

test("a code is never written to the console while links are made and tried", async () => {
  const seen = [];
  const originals = {};
  for (const level of ["log", "info", "warn", "error"]) {
    originals[level] = console[level];
    console[level] = (...args) => seen.push(args.map(String).join(" "));
  }
  try {
    const link = await newLink();
    const fresh = (await rlc.protectLinks(pool, { organizationId: ORG, links: [link], code: "864209".slice(0, 6) })).get(link);
    madeLinks.push(rlc.linkCodeOf(fresh));
    await rlc.tryCode(pool, rlc.linkCodeOf(fresh), "864209");
    await rlc.tryCode(pool, rlc.linkCodeOf(fresh), "111222");
  } finally {
    Object.assign(console, originals);
  }
  assert.ok(!seen.join("\n").includes("864209"));
});
