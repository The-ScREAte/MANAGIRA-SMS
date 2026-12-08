// What a school sees when the server can't lock or open saved keys (integration keys, sign-in
// secrets, stored files). The real cause (a missing or bad SETTINGS_ENCRYPTION_KEY) is for the
// server's log, once per process; people only ever get one calm sentence, never a variable name.

const PLAIN_MESSAGE = "Saving integration keys isn't available right now. Please contact Managira support.";
const UNREADABLE_MESSAGE = "A saved key can't be read right now. Enter it again, or contact Managira support.";
const SUPPORT_URL = "/legal/help";

class SecretsUnavailableError extends Error {
  constructor(cause, message = PLAIN_MESSAGE) {
    super(message);
    this.name = "SecretsUnavailableError";
    this.code = "SECRETS_UNAVAILABLE";
    this.status = 503;
    this.expose = true;
    // For logs only. Never printed on a page.
    this.cause = cause;
  }
}

const logged = new Set();
// One log line per cause per process (not per request), with the variable's name.
function logOnce(cause) {
  const text = String(cause || "unknown");
  if (logged.has(text)) return;
  logged.add(text);
  console.error(`[Settings encryption] ${text}`);
}

function secretsUnavailable(cause, message) {
  logOnce(cause);
  return new SecretsUnavailableError(cause, message);
}

const isSecretsUnavailable = (error) => Boolean(error && error.code === "SECRETS_UNAVAILABLE");

// Anything that still names the server's own settings must never be shown.
const LEAKY = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|SECRET|TOKEN)\b|process\.env/;

// The words to show for any error that may carry a configuration cause.
function friendlyMessage(error, fallback = "Something went wrong. Please try again.") {
  if (isSecretsUnavailable(error)) return error.message || PLAIN_MESSAGE;
  const text = String((error && error.message) || "").trim();
  if (!text) return fallback;
  if (LEAKY.test(text)) {
    logOnce(`Hid a configuration message from a page: ${text.slice(0, 200)}`);
    return PLAIN_MESSAGE;
  }
  return text;
}

function wantsJson(req) {
  const accept = String(req.get("accept") || "").toLowerCase();
  const type = String(req.get("content-type") || "").toLowerCase();
  return Boolean(
    req.xhr ||
    accept.includes("application/json") ||
    type.includes("application/json") ||
    String(req.get("x-requested-with") || "").toLowerCase() === "xmlhttprequest"
  );
}

// Route guard for anything that needs to lock a key: refuses plainly, never with a stack.
// JSON callers get { success: false, message }, pages get the message and go back.
function requireSecretsReady(backTo = "/account/integrations") {
  return (req, res, next) => {
    const { isSettingsEncryptionKeyConfigured } = require("./encryption");
    if (isSettingsEncryptionKeyConfigured()) return next();
    // The cause was logged once at start (server.js); a refused save adds nothing to the log.
    if (wantsJson(req)) return res.status(503).json({ success: false, code: "SECRETS_UNAVAILABLE", message: PLAIN_MESSAGE, supportUrl: SUPPORT_URL });
    if (typeof req.flash === "function") req.flash("error", PLAIN_MESSAGE);
    return res.redirect(backTo);
  };
}

// Whether to show the calm card on Integrations: only to managers (and a Managira admin looking in).
function integrationsNotice(session, configured) {
  if (configured) return null;
  const { isManagerSession } = require("./sessionRole");
  if (!isManagerSession(session)) return null;
  return { message: PLAIN_MESSAGE, supportUrl: SUPPORT_URL };
}

module.exports = {
  PLAIN_MESSAGE,
  UNREADABLE_MESSAGE,
  SUPPORT_URL,
  SecretsUnavailableError,
  secretsUnavailable,
  isSecretsUnavailable,
  friendlyMessage,
  requireSecretsReady,
  integrationsNotice,
  logOnce,
  wantsJson,
};
