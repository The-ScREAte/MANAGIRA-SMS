const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");

const sms = require("../utils/smsIntegration");
const realSendSms = sms.sendSms;
const { toInternationalPhone } = require("../utils/phoneNumber");

test("Ghana numbers are read however they were typed", () => {
  for (const typed of ["0551234567", "055 123 4567", "055-123-4567", "+233551234567", "233551234567", "2330551234567", "+233 0551 234 567", "00233551234567"]) {
    assert.equal(toInternationalPhone(typed, "GH"), "+233551234567", typed);
  }
  assert.equal(toInternationalPhone("12345", "GH"), null);
  assert.equal(toInternationalPhone("not a number", "GH"), null);
});

test("provider answers become sentences staff can act on", () => {
  const credit = sms.friendlySmsError("africastalking", "InsufficientBalance");
  assert.match(credit.message, /out of credit/);
  assert.equal(credit.fatal, true);
  assert.equal(sms.friendlySmsError("africastalking", "InvalidSenderId").code, "bad_sender");
  assert.equal(sms.friendlySmsError("arkesel", "Invalid API key").code, "bad_credentials");
  const number = sms.friendlySmsError("africastalking", "InvalidPhoneNumber");
  assert.equal(number.fatal, false);
  assert.equal(number.code, "bad_number");
  assert.match(sms.friendlySmsError("twilio", "something odd").message, /Twilio couldn't send this text: something odd/);
});

test("Africa's Talking: a balance problem reaches the sender as plain words", async () => {
  const original = axios.post;
  axios.post = async () => ({ data: { SMSMessageData: { Message: "Sent to 0/1", Recipients: [{ status: "InsufficientBalance", statusCode: 405 }] } } });
  try {
    await assert.rejects(
      realSendSms({ provider: "africastalking", username: "u", apiKey: "k", countryCode: "GH" }, "Hi", ["0551234567"]),
      (error) => error.fatal === true && error.code === "no_balance" && /out of credit/.test(error.message)
    );
  } finally { axios.post = original; }
});

test("Africa's Talking: a queued message counts as accepted", async () => {
  const original = axios.post;
  axios.post = async () => ({ data: { SMSMessageData: { Recipients: [{ status: "Sent", statusCode: 101, messageId: "m1" }] } } });
  try {
    const result = await realSendSms({ provider: "africastalking", username: "u", apiKey: "k", countryCode: "GH" }, "Hi", ["0551234567"]);
    assert.equal(result.providerMessageId, "m1");
  } finally { axios.post = original; }
});

// guardianMessaging reads smsIntegration's functions when it loads, so stub them first.
const calls = [];
let behaviour = () => {};
sms.getTenantSmsCredentials = async () => ({ provider: "africastalking", countryCode: "GH" });
sms.sendSms = async (tenant, message, to) => { calls.push({ message, to }); return behaviour(to[0]); };
delete require.cache[require.resolve("../utils/guardianMessaging")];
const gm = require("../utils/guardianMessaging");

test("text characters are simplified without losing letters", () => {
  assert.equal(gm.sanitizeForSms("José — Ama’s “class” …"), 'Jose - Ama\'s "class" ...');
  assert.equal(gm.sanitizeForSms("Hi 😀"), "Hi");
});

test("segment counting and the length limit", () => {
  assert.equal(gm.countSmsSegments("a".repeat(160)).segments, 1);
  assert.equal(gm.countSmsSegments("a".repeat(161)).segments, 2);
  assert.equal(gm.countSmsSegments("[".repeat(100)).segments, 2); // each takes two places
  assert.equal(gm.textTooLongMessage("a".repeat(612)), "");
  assert.match(gm.textTooLongMessage("a".repeat(700)), /too long/);
});

test("a batch skips missing and bad numbers, sends a repeated number once, and stops when there's no credit", async () => {
  calls.length = 0;
  behaviour = () => ({ success: true });
  const results = await gm.sendGuardianMessages({}, 1, {
    channel: "sms",
    messageTemplate: "{{schoolName}}: hello",
    schoolName: "Deseret",
    recipients: [
      { phone: "0551234567", guardianName: "A" },
      { phone: "", guardianName: "B" },
      { phone: "12", guardianName: "C" },
      { phone: "+233 55 123 4567", guardianName: "D" },
    ],
  });
  assert.deepEqual(results.map((r) => [r.success, r.code || ""]), [[true, ""], [false, "no_phone"], [false, "bad_number"], [true, ""]]);
  assert.equal(results[3].duplicate, true);
  assert.equal(calls.length, 1);
  assert.equal(gm.summarizeSend(results), "Sent to 2 parents. 1 has no phone number. 1 has a number that can't receive texts.");

  calls.length = 0;
  behaviour = () => { const e = new Error("The Africa's Talking account is out of credit."); e.fatal = true; e.code = "no_balance"; throw e; };
  const stopped = await gm.sendGuardianMessages({}, 1, {
    channel: "sms", messageTemplate: "Hi",
    recipients: [{ phone: "0551234567" }, { phone: "0241234567" }, { phone: "0201234567" }],
  });
  assert.equal(calls.length, 1, "no point asking the provider again after it said there's no credit");
  assert.ok(stopped.every((r) => !r.success && r.code === "no_balance"));
  assert.match(stopped[1].error, /^Not sent\./);
});

test("an over-long text is refused before anything is sent", async () => {
  calls.length = 0;
  await assert.rejects(
    gm.sendGuardianMessages({}, 1, { channel: "sms", messageTemplate: "a".repeat(800), recipients: [{ phone: "0551234567" }] }),
    /too long/
  );
  assert.equal(calls.length, 0);
});

test("clipForSms cuts at a word", () => {
  const clipped = gm.clipForSms(`${"word ".repeat(80)}end`, 100);
  assert.ok(clipped.length <= 100);
  assert.ok(clipped.endsWith("..."));
});

test("the screens' counter says the same as the server", () => {
  global.window = {};
  delete require.cache[require.resolve("../public/js/textMessageTools.js")];
  require("../public/js/textMessageTools.js");
  const d = global.window.ManagiraText.describe("Hello — José");
  assert.equal(d.clean, "Hello - Jose");
  assert.equal(d.text, "12 characters, about 1 text message");
  assert.equal(global.window.ManagiraText.describe("a".repeat(700)).tooLong, true);
  delete global.window;
});
