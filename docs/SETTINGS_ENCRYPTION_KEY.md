# SETTINGS_ENCRYPTION_KEY

The server locks integration keys (text-message providers, single sign-on client secrets), calendar and Google Classroom sign-ins, two-step secrets and state report files with AES-256-GCM. The key is one server setting, `SETTINGS_ENCRYPTION_KEY`.

- Format: 32 bytes, written as 64 hex characters (or base64 that decodes to 32 bytes).
- Make one, once, and keep it: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- Put it in the server's environment (never in git, never in a message) and keep the same value across deploys. Changing it makes saved keys unreadable; schools then enter them again.

If it is missing or invalid:

- The server logs one line at start (and once per cause after that), naming the variable. `/health/detail` (server's own computer or `HEALTH_DETAIL_TOKEN` only) shows `settingsKey`: `ok`, `missing` or `invalid`. Public `/health` shows nothing.
- Schools never see the variable's name. Integrations opens and reads what it can; managers see one calm card ("Saving integration keys isn't available right now. Please contact Managira support.") and saving a key is refused with that sentence (HTTP 503, `{ success: false, message }` for scripts).
- Code that locks or opens a secret throws `SecretsUnavailableError` (`utils/secretsUnavailable.js`), whose message is already the plain sentence. New routes that need the key use `requireSecretsReady()`; anything that prints an error from unknown code uses `friendlyMessage(error)`.
