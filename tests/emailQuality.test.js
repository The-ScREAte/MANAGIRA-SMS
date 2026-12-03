// Every kind of email: plain subject, no spam words, a text part with the link, one button,
// typed text escaped, security wording where it matters, links only to our own domains.
process.env.EMAIL_LOOK = "modern";
process.env.EMAIL_LINK_SECRET = "email-quality-test";
const test = require("node:test");
const assert = require("node:assert/strict");
const { renderCleanEmail, cleanSubject } = require("../utils/emailHelper");
const { htmlToPlainText } = require("../utils/emailLayout");
const { check } = require("../utils/emailSpamCheck");
const { samples } = require("./helpers/emailSamples");

for (const [name, sample] of Object.entries(samples())) {
  test(`${name}: plain subject, clean body, text part, security wording`, () => {
    const html = renderCleanEmail(sample.options);
    const text = htmlToPlainText(html);
    assert.equal(cleanSubject(sample.subject), sample.subject, "subject needs no cleaning");
    assert.deepEqual(check({ subject: sample.subject, html, text }), []);
    assert.ok((html.match(/padding:12px 24px/g) || []).length <= 1, "one button at most");
    assert.match(html, /<html lang="en"/);
    if (/<img/i.test(html)) assert.match(html, /<img[^>]*alt="[^"]+"/, "logo has alt text");
    assert.ok(text.includes("support@managira.com"), "support address in the footer");
    if (sample.link) assert.ok(text.includes(sample.link), "full link in the text part");
    if (sample.link) assert.ok(html.includes(`>${sample.link}</a>`), "full link shown under the button");
    for (const phrase of sample.need || []) assert.ok(text.includes(phrase), `says "${phrase}"`);
    assert.ok(!/Unsubscribe/i.test(html.replace(/<!--[\s\S]*?-->/g, "")), "the unsubscribe line is added per recipient, only for optional categories");
  });
}

test("subjects are cleaned of brackets, emoji, shouting and 'Action required'", () => {
  assert.equal(cleanSubject("ACTION REQUIRED: [Urgent] Pay now!! 🎉"), "Urgent Pay now");
  assert.equal(cleanSubject("YOUR PAYMENT DID NOT GO THROUGH"), "Your payment did not go through");
  assert.equal(cleanSubject("Your Managira code is 123456"), "Your Managira code is 123456");
});

test("typed text is escaped and javascript links are dropped", () => {
  const html = renderCleanEmail({ title: "x <b>", schoolName: "A <i>School</i>", paragraphs: ["ok"], cta: { text: "Go", url: "javascript:alert(1)" } });
  assert.ok(!html.includes("<i>School") && !html.includes("javascript:"));
});

test("the spam checker flags what filters dislike", () => {
  const flags = check({ subject: "FREE!!! Act now [Urgent]", html: '<a href="http://bit.ly/x">https://managira.com</a>' });
  assert.ok(flags.some((f) => /spam word in subject/.test(f)) && flags.some((f) => /brackets/.test(f)) && flags.some((f) => /not https/.test(f)), flags.join("; "));
});

test("a real builder: the sign-in code email (captured, never sent)", async () => {
  const helper = require("../utils/emailHelper");
  const sent = [];
  const original = helper.sendEmailInBackground;
  helper.sendEmailInBackground = (mail) => { sent.push(mail); return Promise.resolve(true); };
  delete require.cache[require.resolve("../utils/loginCode")];
  const { sendCode } = require("../utils/loginCode");
  sendCode("maria@example.com", "482913", { firstName: "Maria" });
  helper.sendEmailInBackground = original;
  delete require.cache[require.resolve("../utils/loginCode")];
  assert.equal(sent.length, 1);
  const mail = sent[0];
  assert.equal(mail.subject, "Your Managira code is 482913");
  assert.equal(mail.senderName, "Managira");
  assert.equal(mail.sender, "reminders");
  assert.deepEqual(check({ subject: mail.subject, html: mail.html, text: mail.text }), []);
  assert.ok(mail.text.includes("Never share this code") && mail.text.includes("ignore this email"));
  assert.ok(mail.html.includes("Never share this code"));
});

test("a real builder: Managira news is clean and has no unsubscribe until it is sent per recipient", () => {
  const { buildCampaignEmailHtml } = require("../utils/adminEmailCampaigns");
  const html = buildCampaignEmailHtml("What is new in Managira", "Two updates this month.\n\nRead more at https://managira.com/legal/user-documentation");
  assert.deepEqual(check({ subject: "What is new in Managira", html }), []);
});

test("every email subject written in the code is plain: no colon labels, brackets, shouting or spam words", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!/node_modules|\.claude|tests|public/.test(e.name)) walk(p); } else if (e.name.endsWith(".js")) files.push(p); } };
  ["controllers", "utils", "jobs"].forEach((d) => walk(path.join(root, d)));
  const problems = [];
  let seen = 0;
  for (const file of files) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const m = line.match(/^\s*subject:\s*(?:oneLine\(|plainSubject\(|subjectLine\()?(`[^`]*`|"[^"]*"|'[^']*')/);
      if (!m) return;
      const nearby = lines.slice(Math.max(0, i - 12), i + 12).join("\n");
      if (!/(sendEmail|renderCleanEmail|html:|mailOptions|\bto:)/.test(nearby)) return;
      seen += 1;
      const value = m[1].slice(1, -1).replace(/\$\{[^}]*\}/g, "X");
      const flags = check({ subject: value }).filter((flag) => flag !== "empty");
      if (cleanSubject(value) !== value.trim() && !/^X/.test(value)) flags.push("changed by cleanSubject");
      if (/^[A-Z][\w/' -]*: /.test(value) && !/^(Re|Fwd):/.test(value)) flags.push("colon label");
      if (/#\d|#X/.test(value)) flags.push("hash number");
      if (/^Reminder:/i.test(value)) flags.push("Reminder: prefix");
      if (flags.length) problems.push(`${path.relative(root, file)}:${i + 1} "${value}" ${flags.join(", ")}`);
    });
  }
  assert.ok(seen > 40, `only ${seen} subjects scanned`);
  assert.deepEqual(problems, []);
});
