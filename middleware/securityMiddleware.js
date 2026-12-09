"use strict";

// Security headers and cross-site request protection for every response.
// See docs/SECURITY.md for the full list of protections in the app.

const contentSecurityPolicy = require("../utils/contentSecurityPolicy");
const isProduction = process.env.NODE_ENV === "production";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Our own sites: managira.com and every school subdomain (*.managira.com), compared as whole
// host names (parsed, lower-case, one or more plain labels before managira.com), never by a
// text suffix on the raw address. Anything else must be the very host this request came to.
const SUBDOMAIN_OF_OURS = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+managira\.com$/;
function isOwnHost(hostname, requestHost) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (requestHost && host === String(requestHost).toLowerCase().split(":")[0]) return true;
  if (host === "managira.com" || SUBDOMAIN_OF_OURS.test(host)) return true;
  if (!isProduction && (host === "localhost" || host === "127.0.0.1")) return true;
  return false;
}

// Mira's address, for the side panel opened from the header (public/js/miraPanel.js).
const MIRA_ORIGIN = (() => {
  try {
    const url = process.env.MIRA_PUBLIC_URL || (isProduction ? "" : require("../utils/miraIntegration").miraPublicUrl());
    const origin = url ? new URL(url).origin : "";
    return /^https?:\/\/[a-z0-9.:-]+$/i.test(origin) ? origin : "";
  } catch (_) {
    return "";
  }
})();

function securityHeaders(req, res, next) {
  // Browsers must not guess file types (stops uploaded files running as scripts).
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Only our own pages may frame ours (stops clickjacking).
  // One nonce per response: every inline <script> in a page carries it (nonce="<%= locals.cspNonce %>").
  res.locals.cspNonce = require("crypto").randomBytes(16).toString("base64");
  for (const h of contentSecurityPolicy.headers({ miraOrigin: MIRA_ORIGIN, nonce: res.locals.cspNonce })) res.setHeader(h.name, h.value);
  res.setHeader("X-Frame-Options", "SAMEORIGIN"); // older browsers; CSP above wins in modern ones
  // Don't leak full page addresses (which can hold IDs) to other sites.
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Camera, microphone and location only for our own pages, never embedded sites; Mira's
  // panel (its own address) may use the microphone for voice input.
  res.setHeader("Permissions-Policy", `camera=(self), microphone=(self${MIRA_ORIGIN ? ` "${MIRA_ORIGIN}"` : ""}), geolocation=(self), payment=(self)`);
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  if (isProduction) {
    // Always use HTTPS for managira.com for the next year.
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  res.removeHeader("X-Powered-By");
  next();
}

// Blocks form posts and API calls that come from another website while the
// user is signed in (CSRF). Server-to-server calls (Stripe/Paystack webhooks,
// Mira) send no Origin header and pass; signature checks protect those.
// These deletes used to be plain links (GET); they are POSTs now (the origin check
// below covers them). The list stays as a backstop: should one ever be a GET again,
// another website still can't trigger it by embedding the address.
// Case-insensitive, as Express routes are (/common/DeleteSubject reaches /common/deleteSubject).
const GET_ACTIONS_THAT_CHANGE_DATA = /^\/account\/(deleteImage|deleteText)\/|^\/common\/(deleteGraduationYearGroup|deleteSubject|deleteClass)(\/|$|\?)|^\/common\/deleteStudentImage\/|^\/print\/delete(StatusSettings|SignatureImage|SignatureForClass|EntireSignature|TranscriptSignatureForClass|EntireTranscriptSignature)(\/|$|\?)|^\/print\/(deleteRemark|deleteScoreRemark)\/|^\/admin\/(org|hub)\/\d+|^\/admin\/exit-(org|hub)\/?$|^\/admin\/employment\/applications\/\d+\/analyze\/?$/i;

function fromAnotherSite(req) {
  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "cross-site";
  const referer = req.get("referer");
  if (!referer) return false;
  try { return !isOwnHost(new URL(referer).hostname, req.get("host")); } catch (_) { return true; }
}

// A sign-on provider answers with a post from its own site. Its answer proves itself: it's
// signed, single use, and only counts in the browser that started the sign-in.
const SSO_ANSWER = /^\/account\/sso\/saml\/[a-f0-9]{24}\/acs$/;
// Mail providers send one-click unsubscribes (RFC 8058) from their own sites; the signed link is the proof.
const EMAIL_UNSUBSCRIBE = /^\/email\/unsubscribe$/;

// Callers that prove themselves another way and never ride a browser's cookies: Managira's own
// API (bearer tokens), Mira's service calls (service token) and payment / messaging provider
// callbacks (signatures or a secret).
const OWN_AUTH_POSTS = /^\/csp-report$|^\/api\/v1\/|^\/internal\/(api|shard)\/|^\/account\/(webhook|paystack-webhook|whatsapp\/webhook|sms\/webhook\/[a-z]+|settings\/finance\/webhooks\/.*)$/i;

// Signing in (and its code, reset and password-setting steps) must never fail just because a
// browser sent no Origin or Referer (a privacy setting, a home-screen app, an old stale cookie): there
// is no signed-in session to ride yet. Only a request that names ANOTHER site is refused there.
const SIGN_IN_POSTS = /^\/account\/(login|guardian-login|student-login|login\/(continue|verify-code|resend-code)|reset-password|set-password|forgot-password|forgot-username)\/?$|^\/hub\/(login|forgot-password|reset-password)\/?$|^\/common\/set-password\/?$/i;

const hasSessionCookie = (req) => /(?:^|;\s*)connect\.sid=/.test(String(req.get("cookie") || ""));
const hostOf = (value) => { try { return new URL(value).hostname; } catch (_) { return ""; } };

// Why a state-changing request should be refused, or null. Own sites only: the Origin the
// browser sends, else the Referer, else (no cookie, so nothing to ride) it passes. A request
// carrying a sign-in cookie with neither header is refused: browsers always send one on a post.
function crossSiteReason(req) {
  const host = req.get("host");
  const origin = req.get("origin");
  if (origin && origin !== "null") return isOwnHost(hostOf(origin), host) ? null : "origin";
  const cookie = hasSessionCookie(req);
  if (origin === "null") return cookie && !SIGN_IN_POSTS.test(String(req.path || "")) ? "origin" : null;
  const referer = req.get("referer");
  if (referer) return isOwnHost(hostOf(referer), host) ? null : "referer";
  if (!cookie) return null;
  if (SIGN_IN_POSTS.test(String(req.path || ""))) return null;
  if (req.get("sec-fetch-site") === "same-origin") return null;
  return "no-origin";
}

function crossSiteRequestGuard(req, res, next) {
  if (req.method === "POST" && (SSO_ANSWER.test(req.path) || EMAIL_UNSUBSCRIBE.test(req.path))) return next();
  if (SAFE_METHODS.has(req.method)) {
    if (req.method === "GET" && GET_ACTIONS_THAT_CHANGE_DATA.test(req.path) && fromAnotherSite(req)) {
      console.warn(`[Security] Blocked cross-site GET ${req.originalUrl}`);
      return res.status(403).send("This request came from another website and was blocked.");
    }
    return next();
  }
  if (OWN_AUTH_POSTS.test(req.path)) return next();
  const reason = crossSiteReason(req);
  if (!reason) {
    if (req.get("sec-fetch-site") === "cross-site" && hasSessionCookie(req)) return refuse(req, res, "fetch-site");
    return next();
  }
  return refuse(req, res, reason);
}

function refuse(req, res, reason) {
  console.warn(`[Security] Blocked cross-site ${req.method} ${String(req.path).slice(0, 120)} (${reason}) from ${String(req.get("origin") || req.get("referer") || "no origin").slice(0, 120)}`);
  const wantsJson = req.xhr || /json/i.test(req.get("accept") || "") || /json/i.test(req.get("content-type") || "");
  const message = reason === "no-origin" ? "This request couldn't be checked. Reload the page and try again." : "This request came from another website and was blocked.";
  if (wantsJson) return res.status(403).json({ success: false, message });
  return res.status(403).send(message);
}

// Fair-use request limit, so one user or one network can't flood the server.
// Signed-in users are counted per session (a whole school shares one network);
// visitors who aren't signed in are counted per network address.
const { checkRateLimit } = require("../utils/rateLimiter");
const REQUEST_WINDOW_MS = 60 * 1000;
// One sign-in is often several tabs at once (each page, its panels and its checks), so the allowance is
// generous: it is only there to stop a script or a runaway loop, never a person working.
const SIGNED_IN_PER_MINUTE = Number(process.env.REQUEST_LIMIT_SIGNED_IN || 1200);
// A whole school signs in from one address at 8am, a few requests each, so this is only for floods.
const VISITOR_PER_MINUTE = Number(process.env.REQUEST_LIMIT_VISITOR || 3000);
// Health checks and payment/messaging provider callbacks are never limited.
const PICTURE_PATH = /^\/public-image$/;
const PICTURE_FACTOR = 5;
// The quiet checks every open tab makes on its own (is the sign-in still on, the bell's count, the page
// finder's list) have an allowance of their own, so ten open tabs never use up the pages'.
const BACKGROUND_PATH = /^\/(account\/session-status|notifications\/count|common\/page-finder\.json)$/;
const UNLIMITED_PATHS = /^\/(health|favicon\.ico|school-icon|service-worker\.js)$|^\/account\/settings\/finance\/webhooks\/|^\/account\/(paystack-webhook|webhook|whatsapp\/webhook)$/;

function requestRateLimit(req, res, next) {
  if (UNLIMITED_PATHS.test(req.path)) return next();
  const s = req.session || {};
  const signedIn = Boolean(s.userId || s.organizationId || s.studentId || s.guardianId || s.hubId);
  const { clientIp, securityLog } = require("../utils/authRateLimit");
  // Pictures (/public-image: a photo per student on report cards, class lists, attendance) have an
  // allowance of their own, five times the pages': a few saves of Report Settings reload a whole class
  // of photos, and counting them with the pages refused the person's own pages and session checks.
  const picture = PICTURE_PATH.test(req.path);
  const background = !picture && BACKGROUND_PATH.test(req.path);
  const who = signedIn ? `req:session:${req.sessionID}` : `req:ip:${clientIp(req)}`;
  const key = picture ? `${who}:img` : background ? `${who}:bg` : who;
  const max = (signedIn ? SIGNED_IN_PER_MINUTE : VISITOR_PER_MINUTE) * (picture || background ? PICTURE_FACTOR : 1);
  const limit = checkRateLimit(key, { max, windowMs: REQUEST_WINDOW_MS });
  if (limit.allowed) return next();

  // Log once per window, not on every refused request.
  if (checkRateLimit(`${key}:logged`, { max: 1, windowMs: REQUEST_WINDOW_MS }).allowed) {
    securityLog("request_rate_limited", req, { signedIn });
  }
  const retrySeconds = Math.ceil((limit.retryAfterMs || REQUEST_WINDOW_MS) / 1000);
  res.set("Retry-After", String(retrySeconds));
  const message = "Too many requests. Please wait a moment and try again.";
  if (req.xhr || /json/i.test(req.get("accept") || "")) return res.status(429).json({ success: false, message });
  return res.status(429).type("txt").send(message);
}

module.exports = { securityHeaders, crossSiteRequestGuard, crossSiteReason, requestRateLimit, isOwnHost };
