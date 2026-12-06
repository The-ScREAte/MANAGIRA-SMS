// One-click Google Calendar / Outlook connections (OAuth), one way: a "Managira" calendar is
// made in the person's account and kept in step with their Managira events, personal events
// and tasks. Nothing is read from their other calendars, so Google is asked only for the
// calendar Managira makes (calendar.app.created).
const crypto = require("crypto");
const axios = require("axios");
// Loaded on first use: this library alone is over 100 MB of memory.
const googleLib = () => require("googleapis").google;
const { createGoogleOauthClient, hasGoogleOauthConfig } = require("./googleClassroomSync");
const { lockSecret, openSecret } = require("./calendarSync");

const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.app.created",
];
const MS_SCOPES = ["openid", "email", "offline_access", "User.Read", "Calendars.ReadWrite"];
// Microsoft's own addresses; the local test copy points them at a stand-in service.
const MS_AUTH = String(process.env.MICROSOFT_LOGIN_URL || "https://login.microsoftonline.com/common/oauth2/v2.0").replace(/\/$/, "");
const GRAPH = String(process.env.MICROSOFT_GRAPH_URL || "https://graph.microsoft.com/v1.0").replace(/\/$/, "");

let schemaPromise = null;
function ensureConnectSchema(db) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      // Early version keyed connections by (user, provider) — one account each. Upgrade to one row
      // per connected account so several Google/Outlook accounts can be connected.
      const old = await db.query(
        `SELECT 1 FROM information_schema.tables t
          WHERE t.table_name = 'calendar_connections'
            AND NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_name = 'calendar_connections' AND c.column_name = 'connection_id')`
      );
      if (old.rowCount) {
        await db.query(`DROP TABLE IF EXISTS calendar_push_map`);
        await db.query(`DROP TABLE IF EXISTS calendar_connections`);
      }
      await db.query(`
        CREATE TABLE IF NOT EXISTS calendar_connections (
          connection_id SERIAL PRIMARY KEY,
          organization_id INTEGER NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL,
          provider VARCHAR(20) NOT NULL,
          account_email TEXT,
          access_token TEXT,
          refresh_token TEXT,
          expires_at TIMESTAMPTZ,
          time_zone VARCHAR(64),
          managira_calendar_id TEXT,
          show_in_managira BOOLEAN NOT NULL DEFAULT TRUE,
          last_synced_at TIMESTAMPTZ,
          last_error TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, provider, account_email)
        )
      `);
      await db.query(`CREATE INDEX IF NOT EXISTS idx_calendar_connections_org ON calendar_connections (organization_id, user_id)`);
      await db.query(`ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS push_enabled BOOLEAN NOT NULL DEFAULT TRUE`);
      await db.query(`
        CREATE TABLE IF NOT EXISTS calendar_push_map (
          connection_id INTEGER NOT NULL REFERENCES calendar_connections(connection_id) ON DELETE CASCADE,
          item_uid VARCHAR(80) NOT NULL,
          remote_id TEXT NOT NULL,
          hash VARCHAR(40) NOT NULL,
          PRIMARY KEY (connection_id, item_uid)
        )
      `);
      await lockExistingSignIns(db).catch((err) => console.error("[Calendar] locking sign-ins:", err.message));
    })().catch((err) => { schemaPromise = null; throw err; });
  }
  return schemaPromise;
}

// Sign-ins saved before they were stored locked.
async function lockExistingSignIns(db) {
  const { rows } = await db.query(
    `SELECT connection_id, access_token, refresh_token FROM calendar_connections
      WHERE (access_token IS NOT NULL AND access_token NOT LIKE 'enc1:%') OR (refresh_token IS NOT NULL AND refresh_token NOT LIKE 'enc1:%')`
  );
  for (const row of rows) {
    await db.query(`UPDATE calendar_connections SET access_token = $2, refresh_token = $3 WHERE connection_id = $1`, [row.connection_id, lockSecret(row.access_token), lockSecret(row.refresh_token)]);
  }
}

const msConfigured = () => !!(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET);
const providersConfigured = () => ({ google: hasGoogleOauthConfig(), outlook: msConfigured() });

function msRedirectUri(req) {
  return process.env.MICROSOFT_REDIRECT_URI || `${req.protocol}://${req.get("host")}/common/calendar/connect/outlook/callback`;
}

function validTimeZone(tz) {
  try { Intl.DateTimeFormat(undefined, { timeZone: tz }); return tz; } catch (_e) { return null; }
}

// The school's zone, but only one it really has (saved, or from its country): a school with no country yet is not "UTC".
function knownSchoolZone(organizationId) {
  try {
    const entry = require("./schoolTime").peek(organizationId);
    return entry && (entry.source === "saved" || entry.source === "country") ? entry.zone : null;
  } catch (_e) { return null; }
}

// ---------- start / finish OAuth ----------
function startUrl(req, provider) {
  const state = crypto.randomBytes(18).toString("hex");
  req.session.calendarOauth = {
    state,
    provider,
    // The school's own zone when it has one (what a class time means is the school's), else the browser's.
    timeZone: knownSchoolZone(req.session && req.session.organizationId) || validTimeZone(String(req.query.tz || "")) || Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  if (provider === "google") {
    // Only what the calendar needs: never merged with what Google Classroom was given.
    return createGoogleOauthClient().generateAuthUrl({
      access_type: "offline",
      prompt: "select_account consent",
      scope: GOOGLE_SCOPES,
      state,
    });
  }
  const p = new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID,
    response_type: "code",
    redirect_uri: msRedirectUri(req),
    response_mode: "query",
    scope: MS_SCOPES.join(" "),
    state,
    prompt: "select_account",
  });
  return `${MS_AUTH}/authorize?${p}`;
}

// True when this OAuth callback belongs to a calendar connection (shared Google redirect URI).
function isCalendarCallback(req) {
  const pending = req.session && req.session.calendarOauth;
  return !!(pending && req.query.state && pending.state === String(req.query.state));
}

async function finishOauth(db, req, provider) {
  const pending = req.session.calendarOauth;
  req.session.calendarOauth = null;
  if (!pending || pending.state !== String(req.query.state || "") || pending.provider !== provider) throw new Error("The sign-in expired. Please try again.");
  if (req.query.error) throw new Error(provider === "google" ? "Google sign-in was cancelled." : "Microsoft sign-in was cancelled.");
  const code = String(req.query.code || "");
  if (!code) throw new Error("No authorization code was returned.");
  let tokens;
  let email = "";
  if (provider === "google") {
    const client = createGoogleOauthClient();
    const r = await client.getToken(code);
    tokens = { access: r.tokens.access_token, refresh: r.tokens.refresh_token, expires: r.tokens.expiry_date ? new Date(r.tokens.expiry_date) : null };
    const granted = String(r.tokens.scope || "");
    if (!granted.includes("calendar")) throw new Error("Calendar access wasn't granted. Please allow access to your calendar.");
    client.setCredentials(r.tokens);
    try { email = (await googleLib().oauth2({ version: "v2", auth: client }).userinfo.get()).data.email || ""; } catch (_e) { email = ""; }
  } else {
    const r = await axios.post(`${MS_AUTH}/token`, new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID,
      client_secret: process.env.MICROSOFT_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: msRedirectUri(req),
      scope: MS_SCOPES.join(" "),
    }), { timeout: 10000 });
    tokens = { access: r.data.access_token, refresh: r.data.refresh_token, expires: new Date(Date.now() + (r.data.expires_in || 3600) * 1000) };
    try {
      const me = await axios.get(`${GRAPH}/me`, { headers: { Authorization: `Bearer ${tokens.access}` }, timeout: 8000 });
      email = me.data.mail || me.data.userPrincipalName || "";
    } catch (_e) { email = ""; }
  }
  // One account per provider: connecting a different account replaces the old one.
  const userId = Number(req.session.userId || req.session.user?.user_id);
  const normalizedEmail = (email || `${provider} account`).toLowerCase();
  const others = await db.query(
    `SELECT * FROM calendar_connections WHERE user_id = $1 AND provider = $2 AND account_email <> $3`,
    [userId, provider, normalizedEmail]
  );
  for (const old of others.rows) await disconnect(db, old);
  const saved = await db.query(
    `INSERT INTO calendar_connections (organization_id, user_id, provider, account_email, access_token, refresh_token, expires_at, time_zone)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (user_id, provider, account_email) DO UPDATE SET
       organization_id = EXCLUDED.organization_id,
       access_token = EXCLUDED.access_token, refresh_token = COALESCE(EXCLUDED.refresh_token, calendar_connections.refresh_token),
       expires_at = EXCLUDED.expires_at, time_zone = EXCLUDED.time_zone, last_error = NULL, push_enabled = TRUE
     RETURNING connection_id`,
    [Number(req.session.organizationId), userId, provider, normalizedEmail, lockSecret(tokens.access), lockSecret(tokens.refresh), tokens.expires, pending.timeZone]
  );
  return { email, connectionId: saved.rows[0].connection_id };
}

// ---------- API clients ----------
function realGoogleApi(db, conn) {
  const client = createGoogleOauthClient();
  client.setCredentials({ access_token: openSecret(conn.access_token), refresh_token: openSecret(conn.refresh_token), expiry_date: conn.expires_at ? new Date(conn.expires_at).getTime() : undefined });
  client.on("tokens", (t) => {
    db.query(
      `UPDATE calendar_connections SET access_token = $2, expires_at = $3, refresh_token = COALESCE($4, refresh_token) WHERE connection_id = $1`,
      [conn.connection_id, lockSecret(t.access_token), t.expiry_date ? new Date(t.expiry_date) : null, lockSecret(t.refresh_token)]
    ).catch(() => {});
  });
  return googleLib().calendar({ version: "v3", auth: client });
}

async function msToken(db, conn) {
  if (conn.access_token && conn.expires_at && new Date(conn.expires_at).getTime() > Date.now() + 60000) return openSecret(conn.access_token);
  const r = await axios.post(`${MS_AUTH}/token`, new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID,
    client_secret: process.env.MICROSOFT_CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: openSecret(conn.refresh_token),
    scope: MS_SCOPES.join(" "),
  }), { timeout: 10000 });
  conn.access_token = lockSecret(r.data.access_token);
  conn.expires_at = new Date(Date.now() + (r.data.expires_in || 3600) * 1000);
  await db.query(
    `UPDATE calendar_connections SET access_token = $2, expires_at = $3, refresh_token = COALESCE($4, refresh_token) WHERE connection_id = $1`,
    [conn.connection_id, conn.access_token, conn.expires_at, lockSecret(r.data.refresh_token)]
  );
  return r.data.access_token;
}
async function realGraph(db, conn, method, path, data, headers = {}) {
  const token = await msToken(db, conn);
  const r = await axios({ method, url: `${GRAPH}${path}`, data, timeout: 12000, headers: { Authorization: `Bearer ${token}`, ...headers } });
  return r.data;
}

// Swappable in tests (tests/calendarConnect.test.js) so sync logic can be checked without real accounts.
const deps = { googleApi: realGoogleApi, graph: realGraph };
const googleApi = (db, conn) => deps.googleApi(db, conn);
const graph = (...args) => deps.graph(...args);

// ---------- push (Managira -> Google/Outlook) ----------
const sha = (o) => crypto.createHash("sha1").update(JSON.stringify(o)).digest("hex");
const plusDays = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const plusHour = (time) => { const [h, m] = time.split(":").map(Number); return `${String(Math.min(23, h + 1)).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };

async function ensureManagiraCalendar(db, conn, orgName) {
  if (conn.managira_calendar_id) return conn.managira_calendar_id;
  const name = `Managira · ${orgName || "School"}`;
  let id;
  if (conn.provider === "google") {
    const r = await googleApi(db, conn).calendars.insert({ requestBody: { summary: name, description: "Events, personal events and tasks from Managira. Updated automatically.", timeZone: conn.time_zone || undefined } });
    id = r.data.id;
  } else {
    const r = await graph(db, conn, "post", "/me/calendars", { name, color: "lightTeal" });
    id = r.id;
  }
  await db.query(`UPDATE calendar_connections SET managira_calendar_id = $2 WHERE connection_id = $1`, [conn.connection_id, id]);
  conn.managira_calendar_id = id;
  return id;
}

function remoteBody(provider, it, tz) {
  const timed = !it.allDay && it.startTime;
  // An end at or before the start (a one-day event saved with its times the wrong way round)
  // would be refused: it gets an hour instead.
  const sameDay = !it.endDate || it.endDate === it.date;
  const endTime = timed && (!it.endTime || (sameDay && it.endTime <= it.startTime)) ? plusHour(it.startTime) : (it.endTime || null);
  const description = [it.details, it.url ? `Open in Managira: ${it.url}` : ""].filter(Boolean).join("\n\n");
  if (provider === "google") {
    return {
      summary: it.title,
      description,
      location: it.location || undefined,
      start: timed ? { dateTime: `${it.date}T${it.startTime}:00`, timeZone: tz } : { date: it.date },
      end: timed ? { dateTime: `${it.endDate || it.date}T${endTime}:00`, timeZone: tz } : { date: plusDays(it.endDate || it.date, 1) },
      source: it.url ? { title: "Managira", url: it.url } : undefined,
      extendedProperties: { private: { managiraUid: it.uid } },
    };
  }
  return {
    subject: it.title,
    body: { contentType: "text", content: description },
    location: it.location ? { displayName: it.location } : undefined,
    isAllDay: !timed,
    start: { dateTime: timed ? `${it.date}T${it.startTime}:00` : `${it.date}T00:00:00`, timeZone: tz },
    end: { dateTime: timed ? `${it.endDate || it.date}T${endTime}:00` : `${plusDays(it.endDate || it.date, 1)}T00:00:00`, timeZone: tz },
  };
}

const goneStatus = (err) => [404, 410].includes(Number(err?.code || err?.response?.status));
const statusOf = (err) => Number(err?.code || err?.response?.status || 0);
const pause = (ms) => (deps.pause ? deps.pause(ms) : new Promise((resolve) => setTimeout(resolve, ms)));
// Google or Microsoft saying "slow down" (403/429 rate limits) or having a moment (5xx): wait and
// try again, a little longer each time, so a sync never stops halfway over it.
function busyAnswer(err) {
  const status = statusOf(err);
  const reason = JSON.stringify(err?.response?.data || err?.errors || "") + " " + String(err?.message || "");
  return status === 429 || status >= 500 || (status === 403 && /rate ?limit|userRateLimitExceeded|rateLimitExceeded|quotaExceeded|usage limits/i.test(reason));
}
async function patiently(call, { tries = 4, waitMs = 1000 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (err) {
      if (attempt >= tries || !busyAnswer(err)) throw err;
      await pause(waitMs * attempt);
    }
  }
}

/** items: [{ uid, title, details, location, date, endDate, startTime, endTime, allDay, url }] */
async function pushItems(db, conn, items, orgName) {
  try {
    return await pushOnce(db, conn, items, orgName);
  } catch (err) {
    if (!goneStatus(err) || !conn.managira_calendar_id) throw err;
    // The Managira calendar was deleted in Google or Outlook: while connected, it's made again
    // with everything in it. Disconnecting in Managira is how to stop.
    await db.query(`UPDATE calendar_connections SET managira_calendar_id = NULL WHERE connection_id = $1`, [conn.connection_id]);
    await db.query(`DELETE FROM calendar_push_map WHERE connection_id = $1`, [conn.connection_id]);
    conn.managira_calendar_id = null;
    return pushOnce(db, conn, items, orgName);
  }
}

async function pushOnce(db, conn, items, orgName) {
  // Times in the items are the school's wall-clock times, so they are sent in the school's zone (the one the
  // person's browser had at connect time is only the fallback for a school with no country yet).
  let tz = conn.time_zone || "UTC";
  try {
    const st = require("./schoolTime");
    const entry = await st.entryFor(conn.organization_id, db);
    if (entry && (entry.source === "saved" || entry.source === "country")) tz = entry.zone;
  } catch (_e) { /* the connection's own zone */ }
  const isNew = !conn.managira_calendar_id;
  const calId = await patiently(() => ensureManagiraCalendar(db, conn, orgName));
  // A calendar made a moment ago can take a few seconds to accept events.
  const intoNew = isNew ? (call) => patiently(async () => {
    try { return await call(); } catch (err) { if (goneStatus(err)) { const e = new Error("not ready yet"); e.code = 503; throw e; } throw err; }
  }, { tries: 5, waitMs: 1500 }) : (call) => patiently(call);
  const map = new Map((await db.query(`SELECT item_uid, remote_id, hash FROM calendar_push_map WHERE connection_id = $1`, [conn.connection_id])).rows.map((r) => [r.item_uid, r]));
  const g = conn.provider === "google" ? googleApi(db, conn) : null;
  const seen = new Set();
  for (const it of items) {
    seen.add(it.uid);
    const body = remoteBody(conn.provider, it, tz);
    const hash = sha(body);
    const prev = map.get(it.uid);
    if (prev && prev.hash === hash) continue;
    let remoteId = prev ? prev.remote_id : null;
    try {
      if (remoteId) {
        if (g) await patiently(() => g.events.patch({ calendarId: calId, eventId: remoteId, requestBody: body }));
        else await patiently(() => graph(db, conn, "patch", `/me/events/${encodeURIComponent(remoteId)}`, body));
      }
    } catch (err) {
      if (!goneStatus(err)) throw err;
      remoteId = null;
    }
    if (!remoteId) {
      try {
        if (g) remoteId = (await intoNew(() => g.events.insert({ calendarId: calId, requestBody: body }))).data.id;
        else remoteId = (await intoNew(() => graph(db, conn, "post", `/me/calendars/${encodeURIComponent(calId)}/events`, body))).id;
      } catch (err) {
        const status = Number(err?.code || err?.response?.status || 0);
        if (status !== 400 || friendlyError(err) === "reconnect") throw err;
        console.error(`[Calendar] skipped one item the calendar refused (${it.uid}):`, String(err.message).slice(0, 160));
        continue;
      }
    }
    await db.query(
      `INSERT INTO calendar_push_map (connection_id, item_uid, remote_id, hash) VALUES ($1,$2,$3,$4)
       ON CONFLICT (connection_id, item_uid) DO UPDATE SET remote_id = EXCLUDED.remote_id, hash = EXCLUDED.hash`,
      [conn.connection_id, it.uid, remoteId, hash]
    );
  }
  for (const [uid, row] of map) {
    if (seen.has(uid)) continue;
    try {
      if (g) await patiently(() => g.events.delete({ calendarId: calId, eventId: row.remote_id }));
      else await patiently(() => graph(db, conn, "delete", `/me/events/${encodeURIComponent(row.remote_id)}`));
    } catch (err) { if (!goneStatus(err)) throw err; }
    await db.query(`DELETE FROM calendar_push_map WHERE connection_id = $1 AND item_uid = $2`, [conn.connection_id, uid]);
  }
}

async function disconnect(db, conn) {
  try {
    if (conn.managira_calendar_id) {
      if (conn.provider === "google") await googleApi(db, conn).calendars.delete({ calendarId: conn.managira_calendar_id });
      else await graph(db, conn, "delete", `/me/calendars/${encodeURIComponent(conn.managira_calendar_id)}`);
    }
  } catch (_e) { /* calendar may already be gone */ }
  if (conn.provider === "google" && conn.refresh_token) {
    axios.post(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(openSecret(conn.refresh_token))}`).catch(() => {});
  }
  await db.query(`DELETE FROM calendar_connections WHERE connection_id = $1`, [conn.connection_id]);
}

// Error codes stored on the connection; the UI turns them into plain words.
//   setup     – Managira's Google/Microsoft app isn't fully switched on yet (platform side; retried automatically)
//   reconnect – the person removed access or it expired; they need to connect again
//   other:…   – anything else (retried automatically)
function friendlyError(err) {
  const status = Number(err?.code || err?.response?.status || 0);
  const data = err?.response?.data || {};
  // Google's sign-in errors come as { error: "invalid_grant", error_description: "Bad Request" }:
  // the code is what says the access has ended, so it is read along with the words.
  const code = typeof data.error === "string" ? data.error : "";
  const msg = data.error?.message || data.error_description || err?.message || "Unknown error";
  if (status === 401 || /invalid_grant|unauthorized_client|invalid_client/i.test(`${code} ${msg} ${err?.message || ""}`)) return "reconnect";
  if (status === 403 && /insufficient|scope/i.test(msg)) return "reconnect";
  if (status === 403 && /has not been used|disabled|accessNotConfigured/i.test(msg)) {
    console.error("[Calendar] Platform setup needed:", msg.slice(0, 300));
    return "setup";
  }
  return `other:${String(msg).slice(0, 180)}`;
}

module.exports = {
  GOOGLE_SCOPES, ensureConnectSchema, providersConfigured, startUrl, isCalendarCallback, finishOauth,
  pushItems, disconnect, friendlyError, busyAnswer,
  __setDeps: (next) => Object.assign(deps, next),
};
