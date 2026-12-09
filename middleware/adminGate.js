"use strict";

// The front door of Managira Admin. One declarative list (utils/adminRouteMap.js) says what every
// address under /admin needs; this reads it on every request, before the route's own guard (which
// stays: two locks on one door). It is the same for every route, so nothing depends on a page
// remembering to ask:
//
//   - a state-changing request must come from the page's own address (not another site, and not
//     a school's subdomain, which holds a school's own typed content);
//   - who: a Managira account of the right kind (Admin, Mini Admin, Internal Worker), never a
//     school's staff, a parent, a student, a hub person or the school's own account;
//   - a quiet spell ends a platform sign-in (2 hours; the school sessions have their own 4);
//   - routes that change money, accounts or data ask for the person's own password again (30 minutes);
//   - the ids in the address and the form are plain whole numbers;
//   - every change, and every refused attempt at one, goes to the audit trail (who, what, which
//     school or hub, never what was typed).
//
// A route with no line in the map is treated as Admin only, and tests/adminGating.test.js fails.

const { BoundedMap } = require("../utils/boundedMap");
const accounts = require("../utils/adminAccounts");
const { ROUTES } = require("../utils/adminRouteMap");
const guard = require("./shardAdminGuard");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const WHO = { admin: ["Admin"], mini: ["Admin", "Mini Admin"], staff: accounts.PLATFORM_TYPES };
const ADMIN_IDLE_MS = Math.max(15, Number(process.env.ADMIN_IDLE_MINUTES || 120)) * 60 * 1000;
const SEEN_WRITE_MS = 5 * 60 * 1000;
const refusedLately = new BoundedMap(2000, { keepUnderPressure: true });
const warnedUnmapped = new Set();

const wantsJson = (req) => /application\/json/i.test(req.get("accept") || "") || Boolean(req.xhr) || req.get("X-Admin-Ajax") === "1"
  || (req.method !== "GET" && /application\/json/i.test(req.get("content-type") || ""));

// The Managira account type of this session, or null for anyone else.
function roleOf(session) {
  if (!session || !session.userId) return null;
  const type = String(session.accountType || "").trim().toLowerCase();
  return accounts.PLATFORM_TYPES.find((name) => name.toLowerCase() === type) || null;
}

// A host with its port (browsers leave out the usual 80 and 443), lower case.
const hostOf = (value) => String(value || "").toLowerCase().replace(/:(80|443)$/, "");

// Why a state-changing request is not from this site's own admin page, or null. Only this very host
// counts: Admin is never reached from a school's subdomain, which carries a school's own typed content.
function crossHostReason(req) {
  if (SAFE_METHODS.has(req.method)) return null;
  const host = hostOf(req.get("host"));
  const origin = req.get("origin");
  try {
    if (origin) return origin === "null" ? "origin" : hostOf(new URL(origin).host) === host ? null : "origin";
    const referer = req.get("referer");
    if (referer) return hostOf(new URL(referer).host) === host ? null : "referer";
  } catch (_) {
    return "origin";
  }
  return null;
}

// ---- finding a request's line in the map ----------------------------------------------------------
const indexes = new WeakMap();
function indexOf(router) {
  let list = indexes.get(router);
  if (!list) {
    list = router.stack.filter((layer) => layer.route).map((layer) => ({ layer, path: layer.route.path, methods: layer.route.methods }));
    indexes.set(router, list);
  }
  return list;
}

// { key, entry } of the route that will answer, in the order Express tries them; null when none will.
function entryFor(router, method, path) {
  const verb = String(method || "GET").toUpperCase() === "HEAD" ? "GET" : String(method || "GET").toUpperCase();
  const lower = verb.toLowerCase();
  for (const item of indexOf(router)) {
    if (item.methods[lower] && item.layer.regexp.test(path)) {
      const key = `${verb} ${item.path}`;
      return { key, entry: ROUTES[key] || null };
    }
  }
  return null;
}

// ---- answers ---------------------------------------------------------------------------------------
function refuse(req, res, message, { status = 403, to = "/admin", extra = {} } = {}) {
  if (wantsJson(req)) return res.status(status).json({ success: false, message, ...extra });
  if (typeof req.flash === "function") req.flash("error", message);
  return res.redirect(to);
}

function endSession(req, res, reason) {
  require("../utils/sessionTimeout").remember(res, reason);
  const to = require("../utils/sessionTimeout").loginUrl(reason);
  return req.session.destroy(() => {
    res.set("X-Managira-Signed-Out", reason);
    if (wantsJson(req)) return res.status(401).json({ success: false, signedOut: true, message: "Your session timed out. Sign in again to continue.", redirect: to });
    return res.redirect(to);
  });
}

// A quiet spell ends a platform sign-in. Counted from the last request to Admin or, inside a school's
// pages, the school's own activity clock.
function idleExpired(req) {
  const session = req.session;
  if (!roleOf(session)) return false;
  const now = Date.now();
  const last = Math.max(Number(session.adminLastSeen) || 0, Number(session.lastActivity) || 0);
  if (last && now - last > ADMIN_IDLE_MS) return true;
  if (!session.adminLastSeen || now - Number(session.adminLastSeen) > SEEN_WRITE_MS) session.adminLastSeen = now;
  return false;
}

// ---- the audit trail ---------------------------------------------------------------------------------
async function record(req, action, target, detail) {
  let actor = `user ${req.session && req.session.userId}`;
  try {
    const { rows } = await require("../config/db").query("SELECT email FROM users WHERE user_id = $1", [req.session.userId]);
    if (rows[0] && rows[0].email) actor = rows[0].email;
  } catch (_) { /* the trail never stops the action */ }
  const role = roleOf(req.session) || "no Managira role";
  require("../utils/shards/registry").audit({ shardActor: `${actor} (${role})`, ip: req.ip }, `admin.${action}`, target || null, detail);
}

function targetOf(req, entry) {
  const parts = [];
  const seen = new Set();
  [...(entry.ints || []), ...Object.keys(req.params || {})].forEach((name) => {
    const value = (req.params && req.params[name] != null ? req.params[name] : req.body && req.body[name]);
    if (value != null && /^\d{1,10}$/.test(String(value)) && !seen.has(name)) {
      seen.add(name);
      parts.push(`${name.replace(/Id$/, "").replace(/_id$/, "")}:${value}`);
    }
  });
  (entry.lists || []).forEach((name) => {
    const list = req.body && req.body[name];
    if (list != null) parts.push(`${name}:${[].concat(list).length}`);
  });
  return parts.join(" ").slice(0, 200) || null;
}

function watchOutcome(req, res, key, entry) {
  const changes = !SAFE_METHODS.has(req.method);
  if (!entry.audit && !changes) return;
  const action = entry.audit || key.replace(/\s+/g, " ").replace(/[^A-Za-z0-9 /:._()|\\-]/g, "");
  let failed = false;
  if (typeof req.flash === "function") {
    const flash = req.flash;
    req.flash = function trackedFlash(type, message) {
      if (message !== undefined && String(type) === "error") failed = true;
      return flash.apply(this, arguments);
    };
  }
  const json = res.json;
  res.json = function trackedJson(payload) {
    if (payload && typeof payload === "object" && payload.success === false) failed = true;
    return json.apply(this, arguments);
  };
  res.on("finish", () => {
    const outcome = res.statusCode >= 400 || failed ? "not done" : "done";
    record(req, action, targetOf(req, entry), { method: req.method, status: res.statusCode, outcome, route: key });
  });
}

// ---- the checks --------------------------------------------------------------------------------------
function badIds(req, entry) {
  for (const name of entry.ints || []) {
    const raw = req.params && req.params[name] != null ? req.params[name] : req.body && req.body[name];
    if (raw === undefined || raw === null || raw === "") {
      if (req.params && Object.prototype.hasOwnProperty.call(req.params, name)) return name;
      continue; // a missing form field is the handler's own message ("Choose a school")
    }
    if (accounts.idOf(raw) === null) return name;
  }
  for (const name of entry.lists || []) {
    const raw = req.body && req.body[name];
    if (raw === undefined || raw === null || raw === "") continue;
    if (accounts.idsOf(raw) === null) return name;
  }
  return null;
}

// The checks for one request whose route and line are known (the admin router and `single` share them).
async function enforce(req, res, next, key, entry) {
  req.adminRoute = { key, entry };

  const reason = crossHostReason(req);
  if (reason) {
    console.warn(`[Security] Blocked admin ${req.method} ${String(req.path).slice(0, 100)} from another origin (${reason})`);
    return refuse(req, res, "This request didn't come from the Admin page itself, so it was blocked. Reload the page and try again.", { status: 403 });
  }

  const role = roleOf(req.session);
  const allowed = WHO[entry.who] || WHO.admin;
  if (!role || !allowed.includes(role)) {
    if (!SAFE_METHODS.has(req.method)) {
      const lately = `${req.sessionID}:${key}`;
      if (!refusedLately.has(lately)) {
        refusedLately.set(lately, Date.now());
        setTimeout(() => refusedLately.delete(lately), 60000).unref();
        record(req, "refused", null, { method: req.method, route: key, needed: entry.who });
      }
    }
    return refuse(req, res, "You do not have permission to access this page.", { to: req.path === "/" ? "/account/login" : "/admin" });
  }

  if (idleExpired(req)) return endSession(req, res, "idle");

  if (entry.fresh && !guard.isFresh(req)) {
    if (req.session.superAdminOrgSwitch) {
      return refuse(req, res, "Go back to Admin first (Back to Admin), then try again: this needs your password confirmed.", { to: "/admin" });
    }
    return guard.requireFreshPassword(req, res, () => {});
  }

  const bad = badIds(req, entry);
  if (bad) return refuse(req, res, "That request isn't valid.", { status: 400, to: "/admin" });

  watchOutcome(req, res, key, entry);
  return next();
}

// The Express middleware to mount once on the admin router, after the sign-in checks.
function middleware(router) {
  return async function adminGate(req, res, next) {
    try {
      const found = entryFor(router, req.method, req.path);
      if (!found) return next(); // no route here: a 404 follows
      let entry = found.entry;
      if (!entry) {
        entry = { who: "admin" };
        if (!warnedUnmapped.has(found.key)) {
          warnedUnmapped.add(found.key);
          console.error(`[adminGate] ${found.key} has no line in utils/adminRouteMap.js: treated as Admin only. Add it.`);
        }
      }
      return await enforce(req, res, next, found.key, entry);
    } catch (error) {
      return next(error);
    }
  };
}

// The same checks for one route that lives outside the admin router but belongs to Admin
// (a platform-wide announcement): who, same host, quiet spell, audit.
function single(key, entry) {
  return (req, res, next) => enforce(req, res, next, key, entry).catch(next);
}

// For the routers mounted beside the admin router (Shards, Migration queue, Backups), which keep
// their own locks: the same-host rule, the quiet-spell rule, and the audit of every change.
function standalone(name) {
  return function adminStandaloneGate(req, res, next) {
    const reason = crossHostReason(req);
    if (reason) return refuse(req, res, "This request didn't come from the Admin page itself, so it was blocked. Reload the page and try again.", { status: 403 });
    if (idleExpired(req)) return endSession(req, res, "idle");
    if (!SAFE_METHODS.has(req.method)) {
      res.on("finish", () => {
        record(req, `${name}.change`, null, { method: req.method, status: res.statusCode, outcome: res.statusCode >= 400 ? "not done" : "done", route: `${req.method} ${req.baseUrl}${String(req.path).replace(/\d+/g, ":id")}` });
      });
    }
    return next();
  };
}

module.exports = { middleware, single, standalone, entryFor, roleOf, crossHostReason, idleExpired, WHO, ADMIN_IDLE_MS };
