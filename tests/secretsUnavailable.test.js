const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const helper = require("../utils/secretsUnavailable");
const { encryptSecret, decryptSecretOrThrow, settingsKeyState } = require("../utils/encryption");

function withKey(value, fn) {
  const before = process.env.SETTINGS_ENCRYPTION_KEY;
  if (value === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY; else process.env.SETTINGS_ENCRYPTION_KEY = value;
  try { return fn(); } finally { if (before === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY; else process.env.SETTINGS_ENCRYPTION_KEY = before; }
}

test("no configuration message ever reaches a person", () => {
  withKey(undefined, () => {
    try { encryptSecret("x"); assert.fail("should refuse"); } catch (error) {
      assert.equal(helper.isSecretsUnavailable(error), true);
      assert.equal(error.status, 503);
      assert.equal(helper.friendlyMessage(error), helper.PLAIN_MESSAGE);
      assert.doesNotMatch(error.message, /[A-Z]+_[A-Z_]+|env|openssl/);
    }
  });
  // An unknown error that still names a setting is hidden too; an ordinary one is kept.
  assert.equal(helper.friendlyMessage(new Error("SETTINGS_ENCRYPTION_KEY must decode to 32 bytes")), helper.PLAIN_MESSAGE);
  assert.equal(helper.friendlyMessage(new Error("Set STRIPE_SECRET_KEY first")), helper.PLAIN_MESSAGE);
  assert.equal(helper.friendlyMessage(new Error("Username is required for live mode.")), "Username is required for live mode.");
  assert.equal(helper.friendlyMessage(null, "Try again."), "Try again.");
});

test("a saved key that can't be opened says so plainly", () => {
  const a = "a".repeat(64);
  const stored = withKey(a, () => encryptSecret("secret"));
  withKey("b".repeat(64), () => {
    assert.throws(() => decryptSecretOrThrow(stored), (error) => error.message === helper.UNREADABLE_MESSAGE && error.code === "SECRETS_UNAVAILABLE");
  });
});

test("the cause is logged once per process, with the variable name", () => {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    withKey(undefined, () => {
      for (let i = 0; i < 5; i += 1) { try { encryptSecret("x"); } catch (_e) { /* expected */ } }
    });
  } finally { console.error = original; }
  assert.ok(lines.length <= 1, `logged ${lines.length} times`);
  assert.equal(withKey(undefined, settingsKeyState), "missing");
  assert.equal(withKey("short", settingsKeyState), "invalid");
  assert.equal(withKey("a".repeat(64), settingsKeyState), "ok");
});

test("the route guard answers 503 in plain words, JSON for scripts and a redirect for pages", () => {
  withKey(undefined, () => {
    const guard = helper.requireSecretsReady("/account/integrations");
    const make = (headers) => {
      const out = { flashed: [] };
      const req = { get: (n) => headers[n.toLowerCase()] || "", flash: (...a) => out.flashed.push(a) };
      const res = { status(c) { out.status = c; return this; }, json(b) { out.json = b; return this; }, redirect(u) { out.redirect = u; return this; } };
      let nexted = false;
      guard(req, res, () => { nexted = true; });
      return { out, nexted };
    };
    const json = make({ accept: "application/json" });
    assert.equal(json.nexted, false);
    assert.equal(json.out.status, 503);
    assert.deepEqual([json.out.json.success, json.out.json.message], [false, helper.PLAIN_MESSAGE]);
    const page = make({});
    assert.equal(page.out.redirect, "/account/integrations");
    assert.deepEqual(page.out.flashed[0], ["error", helper.PLAIN_MESSAGE]);
  });
  withKey("a".repeat(64), () => {
    let nexted = false;
    helper.requireSecretsReady()({ get: () => "" }, {}, () => { nexted = true; });
    assert.equal(nexted, true);
  });
});

test("only managers get the calm card, and only when the key is unusable", () => {
  assert.equal(helper.integrationsNotice({ userRole: "Manager" }, true), null);
  assert.equal(helper.integrationsNotice({ userRole: "Teacher" }, false), null);
  const notice = helper.integrationsNotice({ userRole: "Manager" }, false);
  assert.equal(notice.message, helper.PLAIN_MESSAGE);
  assert.equal(notice.supportUrl, "/legal/help");
  assert.ok(helper.integrationsNotice({ accountType: "Organization" }, false));
});

test("the Integrations page shows the card without a key and never names the variable", () => {
  const view = fs.readFileSync(path.join(__dirname, "..", "views/account/settings.ejs"), "utf8");
  assert.doesNotMatch(view, /SETTINGS_ENCRYPTION_KEY/);
  const start = view.indexOf("secretsNotice) {");
  assert.ok(start > 0, "view carries the notice block");
  const block = view.slice(view.lastIndexOf("<%", start), view.indexOf("<% } %>", start) + 7);
  const html = (secretsNotice) => ejs.render(block, { secretsNotice });
  const withCard = html(helper.integrationsNotice({ userRole: "Manager" }, false));
  assert.match(withCard, /Saving integration keys isn&#39;t available right now\. Please contact Managira support\./);
  assert.match(withCard, /href="\/legal\/help"/);
  assert.doesNotMatch(withCard, /ENCRYPTION|<code>/);
  assert.equal(html(null).trim(), "");
});
