const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const express = require("express");
const expressLayouts = require("express-ejs-layouts");

const { ssoAuth, pageAuth } = require("./middleware/ssoAuth");
const { tenantScope } = require("./middleware/tenantScope");
const { requireMiraActivated } = require("./middleware/requireMiraActivated");

const app = express();
// Run alone (its own hosted service), it uses the port the host gives it.
const PORT = Number(process.env.MIRA_PORT) || (require.main === module && Number(process.env.PORT)) || 4100;
// The browser-facing URL of the main app (for links like Logout) - not to
// be confused with MAIN_APP_INTERNAL_BASE_URL, which internalApiClient.js
// uses for server-to-server calls and may differ (e.g. an internal
// hostname in production vs. the public one).
const MAIN_APP_PUBLIC_URL = process.env.MAIN_APP_PUBLIC_URL || process.env.MAIN_APP_INTERNAL_BASE_URL || "http://localhost:4000";

app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");
app.use(expressLayouts);
app.set("layout", "layout");

// Default 100kb is too small for a chat message carrying a base64 image
// data URL (a 5MB upload inflates to ~6.7MB base64) - raised to cover
// that with headroom. File uploads themselves go through multer's own
// memory storage (routes/uploadRoute.js), not this parser.
// Only Managira's own pages may show Mira in a frame: the side panel opened from the header
// (?embed=panel, public/js/miraPanel.js in the main app).
const FRAME_ANCESTORS = (() => {
  const list = ["'self'", "https://managira.com", "https://*.managira.com"];
  try { list.push(new URL(MAIN_APP_PUBLIC_URL).origin); } catch (_) {}
  if (process.env.NODE_ENV !== "production") list.push("http://localhost:*", "http://127.0.0.1:*");
  return [...new Set(list)].join(" ");
})();
app.use((req, res, next) => {
  res.setHeader("Content-Security-Policy", `frame-ancestors ${FRAME_ANCESTORS}`);
  next();
});

app.use(express.json({ limit: "10mb" }));
// Light to load: files are compressed (never the chat's live stream), and scripts and styles are
// cached for a year under a version that changes with every deploy (?v= in the views).
const compression = require("compression");
app.use(compression({
  filter: (req, res) => !req.path.startsWith("/api/chat") && !/text\/event-stream/.test(String(res.getHeader("Content-Type") || "")) && compression.filter(req, res),
}));
app.locals.assetV = String(process.env.RENDER_GIT_COMMIT || "").slice(0, 10) || Date.now().toString(36);
app.use((req, res, next) => {
  if (req.method === "GET" && /\.(?:js|css|png|svg|webp|ico|woff2?)$/.test(req.path)) {
    res.setHeader("Cache-Control", req.query.v ? "public, max-age=31536000, immutable" : "public, max-age=3600");
  }
  next();
});
app.use(express.static(path.join(__dirname, "public"), { cacheControl: false }));

// No auth - used by the deploy platform / uptime checks. `providers` is
// boolean-only (never keys/values) - just enough to diagnose "which LLM
// providers does this deployment actually have configured" without needing
// dashboard access to the host's env vars.
app.get("/health", (req, res) => {
  const { PROVIDER_PRIORITY, MOCK_MODE } = require("./services/modelRouter");
  const providers = {
    openrouter: !!process.env.OPENROUTER_API_KEY,
    telnyx: !!process.env.TELNYX_API_KEY,
    openai: !!process.env.OPENAI_API_KEY,
    anthropic: !!process.env.ANTHROPIC_API_KEY,
  };
  res.json({ status: "ok", service: "mira", time: new Date().toISOString(), mockMode: MOCK_MODE, providerPriority: PROVIDER_PRIORITY, providers });
});

// Mira's own login/continue/logout - deliberately unauthenticated (that's
// the point) and mounted before any auth gate. See routes/authRoute.js.
app.use(require("./routes/authRoute"));

// The main page: browser navigation, so an auth failure means a redirect
// to /login, not a raw JSON 401.
app.get("/", pageAuth, tenantScope, requireMiraActivated, async (req, res) => {
  // Settings shows what Mira can do for this person, from their own permissions.
  const { loadAccess, accessSummary } = require("./services/access");
  const fullAccess = await loadAccess(req.tenant);
  const access = accessSummary(req.tenant, fullAccess);
  res.render("index", {
    title: "Mira",
    // Inside Managira's side panel: one compact top bar, and Managira links open behind it.
    embed: req.query.embed === "panel",
    tenant: req.tenant,
    access,
    // Skills (feature mira_skills, services/skills.js).
    miraSkills: Boolean(fullAccess.features && fullAccess.features.mira_skills),
    // Tasks (feature mira_tasks, services/tasks.js).
    miraTasks: Boolean(fullAccess.features && fullAccess.features.mira_tasks),
    mainAppUrl: MAIN_APP_PUBLIC_URL,
  });
});

// JSON APIs: fetch()/SSE callers need a machine-readable 401, not a redirect.
app.use("/api/chat", ssoAuth, tenantScope, requireMiraActivated, require("./routes/chatRoute"));
app.use("/api/classes", ssoAuth, tenantScope, requireMiraActivated, require("./routes/classesRoute"));
app.use("/api/upload", ssoAuth, tenantScope, requireMiraActivated, require("./routes/uploadRoute"));
app.use("/api/preferences", ssoAuth, tenantScope, requireMiraActivated, require("./routes/preferencesRoute"));
app.use("/api/skills", ssoAuth, tenantScope, requireMiraActivated, require("./routes/skillsRoute"));
app.use("/api/tasks", ssoAuth, tenantScope, requireMiraActivated, require("./routes/tasksRoute"));

app.use((req, res) => {
  res.status(404).json({ error: "Not found." });
});

app.use((err, req, res, next) => {
  console.error("[mira] unhandled error", err);
  res.status(500).json({ error: "Something went wrong." });
});

// Run schema setup once at boot, not lazily on whichever request happens to
// hit it first. ensureMiraSchema does ~15 DDL statements (tables, indexes,
// the pgvector extension/HNSW index) - against a remote, non-colocated
// Postgres each round trip has real latency, and doing this on a random
// user's first click added ~1.7s to that one request.
//
// Exported as start() (not just run inline behind require.main === module)
// so a single-process production deploy can start Mira as a second listener
// inside the SAME Node process as the main app, instead of needing it run
// as its own separate OS process/service - see server.js's own startServer,
// which calls this after its own app.listen().
// Throws on failure rather than exiting the process itself - the caller
// decides what that means. Standalone (below), that's fatal, same as
// before. Co-started from the main app's server.js, it isn't: Mira just
// won't be available, but the main app (and everything unrelated to Mira)
// keeps running rather than going down because of a Mira-only problem.
// Network blips (DNS, Wi-Fi reconnecting, the database waking up) are retried
// for about a minute instead of exiting - otherwise nodemon would leave Mira
// down until the next file change.
const TRANSIENT_DB_ERRORS = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "57P03"]);

async function ensureSchemaWithRetry(db, ensureMiraSchema, attempts = 12, delayMs = 5000) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ensureMiraSchema(db);
    } catch (error) {
      const transient = TRANSIENT_DB_ERRORS.has(error && error.code) || /timeout|terminated/i.test(String(error && error.message));
      if (!transient || attempt >= attempts) throw error;
      console.warn(`[Mira] Database not reachable yet (${error.code || error.message}); retrying in ${delayMs / 1000}s (${attempt}/${attempts - 1})...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function start() {
  const db = require("./config/db");
  const { ensureMiraSchema } = require("./db/schema");

  await ensureSchemaWithRetry(db, ensureMiraSchema);

  // Mira tasks tick once a minute. Like the main app's scheduled jobs, a development server runs none
  // (unreleased code must never message real schools) unless RUN_SCHEDULED_JOBS=true.
  if (process.env.NODE_ENV === "production" || process.env.RUN_SCHEDULED_JOBS === "true") {
    require("./services/tasks").startTicker().catch((error) => console.error("[Mira] tasks couldn't start:", error.message));
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, () => {
      console.log(`[Mira] Running on http://localhost:${PORT}`);
      resolve(server);
    });
    server.on("error", reject);
  });
}

if (require.main === module) {
  start().catch((error) => {
    console.error("[Mira] Failed to start, exiting:", error);
    process.exit(1);
  });
}

module.exports = app;
module.exports.start = start;
