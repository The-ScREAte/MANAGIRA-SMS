"use strict";

// Report cards sent by text, WhatsApp or email can be protected with a short code
// (feature report_link_codes). The link is still Managira's own short link (/r/<code>, 64 random
// bits, utils/shortLink.js) and opens without signing in; a protected one asks for the code first.
//
//  - Only a keyed hash of the code is stored (HMAC-SHA256 with a per-link salt and a server key),
//    never the code. A 4 to 6 digit code is too small for a slow hash to matter, so the protection
//    is the key (a copy of the database alone can't be tried offline) and the limits below.
//  - 5 wrong tries on a link, counted BEFORE the code is compared (so parallel guesses can't beat
//    the limit), lock that link for 15 minutes; each network also gets 40 tries per 15 minutes
//    across every link. Comparison is constant time.
//  - A right code opens the link in that browser only: a signed, httpOnly cookie scoped to the
//    link's own path, 30 minutes. The link itself lasts FILE_LINK_DAYS like any other.
//  - Nothing here logs or keeps the code. The sender sees it once after sending, and it reaches
//    families only in the text if the sender chose "Include the code in the message".
const crypto = require("crypto");
const { BoundedMap } = require("./boundedMap");
const { alreadyThere } = require("./schemaHas");
const { sessionSecret } = require("./sessionSecret");

const FEATURE = "report_link_codes";
const MAX_WRONG_TRIES = 5;
const LOCK_MINUTES = 15;
const UNLOCK_MINUTES = 30;
const NETWORK_TRIES = 40;
const NETWORK_WINDOW_MS = 15 * 60 * 1000;

function safeString(value) {
  return String(value == null ? "" : value).trim();
}

function featureOn(organizationId) {
  try {
    return require("./shards/features").isOn(FEATURE, { organizationId });
  } catch (_) {
    return false;
  }
}

async function tablesReady(db) {
  return alreadyThere(db, { tables: ["report_link_codes", "report_link_settings"] });
}

// ---- the code --------------------------------------------------------------------------------

const TYPED_CODE = /^\d{4,6}$/;

// What someone typed (a family, or the sender): digits only, spaces and dashes dropped.
function cleanCode(value) {
  return safeString(value).replace(/[\s-]+/g, "");
}

function isValidCode(value) {
  return TYPED_CODE.test(safeString(value));
}

function generateCode(digits = 6) {
  const length = Math.min(6, Math.max(4, Number(digits) || 6));
  return String(crypto.randomInt(0, 10 ** length)).padStart(length, "0");
}

// A key that survives a restart (SESSION_SECRET may be a random per-process one).
function hashKey() {
  return safeString(process.env.REPORT_LINK_CODE_KEY) || safeString(process.env.SETTINGS_ENCRYPTION_KEY) || sessionSecret();
}

function hashCode(code, salt) {
  return crypto.createHmac("sha256", hashKey()).update(`${salt}:${cleanCode(code)}`).digest("hex");
}

function matches(code, salt, hash) {
  const a = Buffer.from(hashCode(code, salt), "hex");
  const b = Buffer.from(safeString(hash), "hex");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

// ---- links -----------------------------------------------------------------------------------

function linkCodeOf(url) {
  const match = /\/r\/([A-Za-z0-9_-]{6,16})(?:[/?#]|$)/.exec(safeString(url));
  return match ? match[1] : "";
}

// Makes a protected copy of each short link (a new link: an earlier unprotected text keeps working
// and one link is never changed after it went out). Returns Map(oldUrl -> protected url).
// Every link must belong to this school.
async function protectLinks(db, { organizationId, links, code, createdBy = null }) {
  const { createShortLink } = require("./shortLink");
  const unique = [...new Set((links || []).map(safeString).filter(Boolean))];
  const result = new Map();
  if (!unique.length) return result;
  if (!isValidCode(code)) throw new Error("The code needs 4 to 6 digits.");
  if (!(await tablesReady(db))) throw new Error("Protecting links isn't available yet.");

  const codes = unique.map(linkCodeOf);
  const { rows } = await db.query(
    "SELECT code, target_url FROM short_links WHERE organization_id = $1 AND code = ANY($2::text[])",
    [organizationId, codes.filter(Boolean)]
  );
  const targetByCode = new Map(rows.map((row) => [row.code, row.target_url]));

  const created = [];
  for (const [index, url] of unique.entries()) {
    const target = targetByCode.get(codes[index]);
    if (!target) continue;
    const base = url.slice(0, url.indexOf("/r/"));
    // eslint-disable-next-line no-await-in-loop
    const fresh = await createShortLink(db, { targetUrl: target, organizationId, baseUrl: base });
    const salt = crypto.randomBytes(12).toString("hex");
    created.push({ url, fresh, linkCode: linkCodeOf(fresh), salt, hash: hashCode(code, salt) });
  }
  if (created.length) {
    await db.query(
      `INSERT INTO report_link_codes (link_code, organization_id, code_hash, salt, created_by)
       SELECT l, $1, h, s, $5 FROM unnest($2::text[], $3::text[], $4::text[]) AS t(l, h, s)
       ON CONFLICT (link_code) DO NOTHING`,
      [organizationId, created.map((c) => c.linkCode), created.map((c) => c.hash), created.map((c) => c.salt), createdBy]
    );
  }
  created.forEach((c) => result.set(c.url, c.fresh));
  return result;
}

// The school's last choice, so the dialog opens the way they left it.
async function settingsFor(db, organizationId) {
  const fallback = { protect: false, includeCode: false };
  try {
    if (!(await tablesReady(db))) return fallback;
    const { rows } = await db.query("SELECT protect, include_code FROM report_link_settings WHERE organization_id = $1", [organizationId]);
    return rows[0] ? { protect: Boolean(rows[0].protect), includeCode: Boolean(rows[0].include_code) } : fallback;
  } catch (_) {
    return fallback;
  }
}

async function saveSettings(db, organizationId, { protect, includeCode }) {
  try {
    if (!(await tablesReady(db))) return;
    await db.query(
      `INSERT INTO report_link_settings (organization_id, protect, include_code) VALUES ($1, $2, $3)
       ON CONFLICT (organization_id) DO UPDATE SET protect = EXCLUDED.protect, include_code = EXCLUDED.include_code, updated_at = NOW()`,
      [organizationId, Boolean(protect), Boolean(includeCode)]
    );
  } catch (_) { /* a choice that can't be remembered never stops a send */ }
}

// ---- a send ----------------------------------------------------------------------------------

// What the sender asked for in the Send report dialog: { protect, codeMode: "auto" | "own",
// accessCode, includeCode }. Returns null when nothing is protected (feature off for the school,
// or the sender left it off). Otherwise every recipient's link (and the links the contact editor
// uses, studentMetaById) is replaced by a protected copy, and `messageFor(channel)` gives the text
// to send: the message with the code added only if the sender chose that. Never returns the code
// into anything that is stored: it is for this response only.
async function prepareSend(db, { organizationId, body, recipients, studentMetaById, message, createdBy = null }) {
  const asked = body && (body.protect === true || body.protect === "true");
  if (!featureOn(organizationId)) return null;
  const includeCode = Boolean(body && (body.includeCode === true || body.includeCode === "true"));
  // The choice is remembered for next time even when this send turns protection off.
  await saveSettings(db, organizationId, { protect: asked, includeCode });
  if (!asked) return null;

  const typed = cleanCode(body.accessCode);
  const own = body.codeMode === "own";
  if (own && !isValidCode(typed)) throw new Error("Type a code of 4 to 6 digits, or let Managira make one.");
  const code = own ? typed : generateCode(6);

  const links = new Set();
  (recipients || []).forEach((r) => { if (r.shortLink) links.add(r.shortLink); });
  Object.values(studentMetaById || {}).forEach((m) => { if (m && m.shortLink) links.add(m.shortLink); });
  const swapped = await protectLinks(db, { organizationId, links: [...links], code, createdBy });
  if (links.size && swapped.size < links.size) throw new Error("Could not protect every link. Nothing was sent.");
  (recipients || []).forEach((r) => { if (swapped.has(r.shortLink)) r.shortLink = swapped.get(r.shortLink); });
  Object.values(studentMetaById || {}).forEach((m) => { if (m && swapped.has(m.shortLink)) m.shortLink = swapped.get(m.shortLink); });

  const base = String(message || "").replace(/\{\{\s*accessCode\s*\}\}/g, includeCode ? code : "");
  const hasCode = includeCode && base.includes(code);
  const messageFor = (channel) => {
    if (hasCode) return base;
    if (includeCode) return channel === "email" ? `${base}\n\nCode: ${code}` : `${base} Code: ${code}`;
    return channel === "email" ? `${base}\n\nYou will need a code to open it.` : `${base} A code is needed to open it.`;
  };
  return { code, includeCode, linkCount: links.size, messageFor };
}

// ---- trying a code ---------------------------------------------------------------------------

// One call per try. The try is counted first (one statement), then compared: a burst of parallel
// guesses can't get more than MAX_WRONG_TRIES looks at the code.
async function tryCode(db, linkCode, input) {
  // The try is counted AND the lock is set in this one statement: a burst of parallel guesses can't
  // slip in between the 5th try and the lock. A lock that has run out starts the count again.
  const reserved = await db.query(
    `UPDATE report_link_codes
        SET failed_attempts = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_attempts + 1 END,
            locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_attempts + 1 END) >= $2
                                THEN NOW() + make_interval(mins => $3) ELSE NULL END
      WHERE link_code = $1 AND (locked_until IS NULL OR locked_until <= NOW())
      RETURNING failed_attempts, salt, code_hash`,
    [linkCode, MAX_WRONG_TRIES, LOCK_MINUTES]
  );
  const row = reserved.rows[0];
  if (!row) {
    const state = await db.query("SELECT locked_until FROM report_link_codes WHERE link_code = $1", [linkCode]);
    return { ok: false, locked: Boolean(state.rows[0]), minutes: LOCK_MINUTES, unknown: !state.rows[0] };
  }
  if (isValidCode(cleanCode(input)) && matches(input, row.salt, row.code_hash)) {
    await db.query("UPDATE report_link_codes SET failed_attempts = 0, locked_until = NULL WHERE link_code = $1", [linkCode]);
    return { ok: true };
  }
  const used = Number(row.failed_attempts);
  if (used >= MAX_WRONG_TRIES) return { ok: false, locked: true, minutes: LOCK_MINUTES };
  return { ok: false, triesLeft: MAX_WRONG_TRIES - used };
}

const networkTries = new BoundedMap(5000, { keepUnderPressure: true });

function networkAllowed(ip, now = Date.now()) {
  const key = safeString(ip) || "unknown";
  const entry = networkTries.get(key);
  if (!entry || entry.resetAt <= now) {
    networkTries.set(key, { count: 1, resetAt: now + NETWORK_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= NETWORK_TRIES;
}

// ---- the unlock cookie -----------------------------------------------------------------------

function cookieName(linkCode) {
  return `rl_${linkCode}`;
}

function sign(linkCode, expires) {
  return crypto.createHmac("sha256", sessionSecret()).update(`report-link:${linkCode}:${expires}`).digest("base64url");
}

function unlockCookie(linkCode, now = Date.now()) {
  const expires = now + UNLOCK_MINUTES * 60 * 1000;
  return {
    name: cookieName(linkCode),
    value: `${expires}.${sign(linkCode, expires)}`,
    options: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && process.env.SESSION_COOKIE_SECURE !== "false",
      path: `/r/${linkCode}`,
      maxAge: UNLOCK_MINUTES * 60 * 1000,
    },
  };
}

function readCookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function isUnlocked(req, linkCode, now = Date.now()) {
  const value = readCookie(req.headers && req.headers.cookie, cookieName(linkCode));
  const [expires, signature] = value.split(".");
  if (!expires || !signature || !/^\d{10,16}$/.test(expires) || Number(expires) < now) return false;
  const expected = Buffer.from(sign(linkCode, expires));
  const given = Buffer.from(signature);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

// ---- what /r/<code> does when the feature is on ----------------------------------------------

async function linkRow(db, linkCode) {
  try {
    const { rows } = await db.query(
      `SELECT l.organization_id, (c.link_code IS NOT NULL) AS protected, c.locked_until > NOW() AS locked
         FROM short_links l
         LEFT JOIN report_link_codes c ON c.link_code = l.code
        WHERE l.code = $1 LIMIT 1`,
      [linkCode]
    );
    return rows[0] || null;
  } catch (_) {
    return null;
  }
}

async function schoolOf(db, organizationId) {
  const { rows } = await db.query("SELECT organization_name, logo FROM organizations WHERE organization_id = $1", [organizationId]);
  return { name: safeString(rows[0] && rows[0].organization_name) || "Your school", logo: safeString(rows[0] && rows[0].logo) };
}

// What a family's phone calls the saved file: "Report card - Pablo Mensah - Fall Semester.pdf".
// Plain letters only (no path, no student id, no header-breaking characters); "" when the link isn't
// a posted report card, which leaves the file's own name.
async function downloadNameFor(db, target) {
  try {
    const { rows } = await db.query(
      `SELECT s.first_name, s.last_name, t.term_name
         FROM posted_report_cards p
         JOIN students s ON s.student_id = p.student_id AND s.organization_id = p.organization_id
         LEFT JOIN terms t ON t.term_id = p.term_id AND t.organization_id = p.organization_id
        WHERE p.pdf_url = $1 LIMIT 1`,
      [target]
    );
    if (!rows[0]) return "";
    const plain = (v) => safeString(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim();
    const parts = ["Report card", plain(`${rows[0].first_name || ""} ${rows[0].last_name || ""}`), plain(rows[0].term_name)].filter(Boolean);
    return `${parts.join(" - ").slice(0, 120)}.pdf`;
  } catch (_) {
    return "";
  }
}

function showPage(res, status, view) {
  res.set("Cache-Control", "private, no-store");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Robots-Tag", "noindex, nofollow");
  return res.status(status).render("public/reportLink", { layout: false, ...view });
}

// Returns false when the feature isn't on for this link: the caller does what it always did.
async function open(req, res, db, { resolveShortLink, signedUrl }) {
  const linkCode = safeString(req.params.code);
  if (!/^[A-Za-z0-9_-]{6,16}$/.test(linkCode)) return false;
  const row = await linkRow(db, linkCode);
  if (!row || !featureOn(row.organization_id)) return false;

  const school = await schoolOf(db, row.organization_id);
  const base = { school: school.name, logo: school.logo ? res.locals.publicImageUrl(school.logo, { public: true, width: 128 }) : "", linkCode };
  const target = await resolveShortLink(db, linkCode);
  const link = target ? await signedUrl(target, { seconds: 600, downloadName: await downloadNameFor(db, target) || null }) : "";
  if (!link) return showPage(res, 410, { ...base, mode: "expired" });

  if (row.protected && !isUnlocked(req, linkCode)) {
    if (row.locked) return showPage(res, 429, { ...base, mode: "locked", minutes: LOCK_MINUTES });
    return showPage(res, 200, { ...base, mode: "code" });
  }
  res.set("Cache-Control", "private, no-store");
  res.set("Referrer-Policy", "no-referrer");
  return res.redirect(302, link);
}

async function submit(req, res, db) {
  const linkCode = safeString(req.params.code);
  if (!/^[A-Za-z0-9_-]{6,16}$/.test(linkCode)) return false;
  const row = await linkRow(db, linkCode);
  if (!row || !row.protected || !featureOn(row.organization_id)) return false;

  const school = await schoolOf(db, row.organization_id);
  const base = { school: school.name, logo: school.logo ? res.locals.publicImageUrl(school.logo, { public: true, width: 128 }) : "", linkCode };
  if (!networkAllowed(req.ip)) return showPage(res, 429, { ...base, mode: "locked", minutes: LOCK_MINUTES });

  const result = await tryCode(db, linkCode, req.body && req.body.code);
  if (result.ok) {
    const cookie = unlockCookie(linkCode);
    res.cookie(cookie.name, cookie.value, cookie.options);
    res.set("Cache-Control", "private, no-store");
    return res.redirect(303, `/r/${linkCode}`);
  }
  if (result.locked) return showPage(res, 429, { ...base, mode: "locked", minutes: result.minutes });
  return showPage(res, 401, { ...base, mode: "code", error: "That code isn't right.", triesLeft: result.triesLeft });
}

module.exports = {
  FEATURE,
  MAX_WRONG_TRIES,
  LOCK_MINUTES,
  UNLOCK_MINUTES,
  NETWORK_TRIES,
  featureOn,
  tablesReady,
  isValidCode,
  cleanCode,
  generateCode,
  hashCode,
  matches,
  linkCodeOf,
  protectLinks,
  settingsFor,
  saveSettings,
  prepareSend,
  tryCode,
  networkAllowed,
  unlockCookie,
  isUnlocked,
  open,
  submit,
  downloadNameFor,
};
