const test = require("node:test");
const assert = require("node:assert/strict");
const { plainSendError, NOT_AVAILABLE, GENERIC } = require("../utils/sendErrors");

test("a missing server key is never shown: one calm sentence instead", () => {
  const raw = "SETTINGS_ENCRYPTION_KEY is not set. Generate one with `openssl rand -hex 32` and set it in the server environment.";
  assert.equal(plainSendError(raw), NOT_AVAILABLE);
  assert.equal(plainSendError(`Not sent. ${raw}`), NOT_AVAILABLE);
  assert.doesNotMatch(plainSendError(raw), /KEY|openssl|environment/);
});

test("plain sentences we wrote stay as they are, a provider's own words are dropped, and empty or messy answers get a short default", () => {
  assert.equal(plainSendError("No phone number on file."), "No phone number on file.");
  assert.match(plainSendError("The Africa's Talking account is out of credit. Top it up with Africa's Talking, then send again."), /out of credit/);
  assert.match(plainSendError("Africa's Talking didn't accept the saved keys. Save them again in Management Tools > Products & integrations."), /Management Tools > Products & integrations/);
  assert.equal(plainSendError("Africa's Talking couldn't send this text: {\"raw\":1}"), "Africa's Talking couldn't send this text.");
  assert.equal(plainSendError(""), GENERIC);
  assert.equal(plainSendError("x".repeat(300)), GENERIC);
});
