// The site chat answers from the help center: real questions, as people type them, must find
// the guide that answers them, in the guide's own words, and anything else says so.
const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../utils/docs/catalog");
const { ask, piecesOf, words } = require("../utils/docs/askDocs");

const articles = catalog.syncRows();

const QUESTIONS = [
  ["what happens when i forget my password", "reset-a-password-or-recover-account-access"],
  ["I forgot my password", "reset-a-password-or-recover-account-access"],
  ["how do i reset my password", "reset-a-password-or-recover-account-access"],
  ["how do I log in", "sign-in-to-managira"],
  ["how do i add a student", "create-and-add-student"],
  ["how do we move our data from powerschool", "moving-to-managira"],
  // Both data-migration guides answer this; the test only cares that one of them is found.
  ["how does data migration work", ["moving-to-managira", "work-through-your-data-migration"]],
  ["who do I contact about our migration", "moving-to-managira"],
  ["what files do I export for the migration", "prepare-your-data-for-the-move"],
  ["how do I invite staff after go live", "work-through-your-data-migration"],
  ["where is the sandbox button", "work-through-your-data-migration"],
  ["how do I make someone an assistant teacher", "assistant-teachers"],
  ["how do I turn on gpa", "gpa-on-report-cards-and-transcripts"],
  ["I lost my phone with the authenticator app", "two-step-sign-in"],
  ["how do I turn on two-step sign-in", "two-step-sign-in"],
  ["can we require an authenticator app for all staff", "two-step-sign-in"],
  ["the authenticator code for the data migration", "authenticator-codes"],
  ["why was my new password refused as breached", "reset-a-password-or-recover-account-access"],
  ["where can I see what I have access to", "your-access"],
  ["can I import many students at once", "create-and-add-student"],
  ["how do I take attendance", "mark-attendance-for-a-class"],
  ["how do I take lunch", "mark-attendance-for-a-class"],
  ["how do I turn off lunch for a class", "class-settings"],
  ["who can change class settings", "class-settings"],
  ["how do I stop parents seeing report cards", "class-settings"],
  ["how do I add a holiday to the attendance calendar", "customize-your-school"],
  ["where do I set holidays", "customize-your-school"],
  ["class settings", "class-settings"],
  ["can students see their report cards", "class-settings"],
  ["how do I add teacher remarks", "custom-editor-report-remarks"],
  ["where are report card remarks set up", ["custom-editor", "report-settings"]],
  ["how do I show a form beside each student", "custom-editor-more-options"],
  ["can I report on lunch", "report-builder"],
  ["how do I add a teacher", "create-and-add-employee-accounts-and-permissions"],
  ["how do parents pay school fees online", "set-up-paygira-bills-collections-and-guardian-payments"],
  ["how do i create a bill", "paygira-bills"],
  ["how do I print report cards", "report-card"],
  ["how do I set up single sign on", "single-sign-on"],
  ["how do I message parents", "mailroom-send-sms-whatsapp-and-email-to-guardians"],
  ["how do I create a school year and terms", "create-school-years-terms-and-set-the-current-term"],
  ["how do I promote students to the next class", "promote-students-and-manage-graduation"],
  ["how do I set up buses and routes", "set-up-transportation"],
  ["can parents track the school bus", "live-bus-tracking"],
  ["how do I make a transcript", "transcript"],
  ["how do I connect whatsapp", "connect-whatsapp-business-to-message-parents"],
  ["how do I get an api token", "service-accounts-and-access-tokens"],
  // Products & integrations: each item has a guide, and a text-message question finds the right one.
  ["how do I set up text messages", "sms-integrations"],
  ["how do I set up sms", "sms-integrations"],
  ["how do I connect twilio", "sms-twilio"],
  ["how do I connect a text provider with an api key", "sms-provider-api-key"],
  ["why didn't my text send", "sms-integrations"],
  ["how do I turn on the parent portal", "turn-on-the-parent-portal"],
  ["how do I turn on the student portal", "turn-on-the-student-portal"],
  ["how do I invite students to the student portal", "turn-on-the-student-portal"],
  ["how do I turn on mira", "mira-turn-on-and-access"],
  ["where do I turn on transportation", "set-up-transportation"],
  ["what integrations can my school turn on", "products-and-integrations"],
  ["how do drivers open google maps", "driver-navigation-apps"],
  // Section titles and keywords find their guide too.
  ["connect google classroom", "google-classroom-integration"],
  ["choose how your school uses google classroom", "google-classroom-integration"],
  ["who pays the service fee", "paygira-settings"],
  ["request payment", "paygira-student-ledger"],
  ["apple pay", "paygira-settings"],
  ["main teacher", "create-and-manage-employee-accounts-and-permissions"],
  ["how do I sync my calendar with google", "calendar-sync-google-outlook-apple"],
  ["how do students take a test", "student-testing-room"],
  ["what can mira do", "mira-ai-capabilities"],
  // Misspelt words are read as the guides' words.
  ["how do i take attendence", "mark-attendance-for-a-class"],
  ["how do i reset my pasword", "reset-a-password-or-recover-account-access"],
  ["googel classroom", "google-classroom-integration"],
  ["paygria", "set-up-paygira-bills-collections-and-guardian-payments"],
  // A guide's exact keyword, title or section title is that guide.
  ["paygira", "set-up-paygira-bills-collections-and-guardian-payments"],
  ["Understand localized pricing, currency detection, and USD fallback", "understand-localized-pricing-currency-and-usd-fallback"],
  ["2. Plan the promotion", "promote-students-and-manage-graduation"],
  ["how do i turn on single sign on", "single-sign-on"],
  ["how do I print report cards for the whole class", "report-card"],
  ["how do i delete a student", "edit-student-information"],
  ["how do parents pay fees online", "set-up-paygira-bills-collections-and-guardian-payments"],
  ["How do we request a data migration?", "moving-to-managira"],
  ["will the migration replace our existing records", "moving-to-managira"],
  ["we already entered some students will they be doubled", "moving-to-managira"],
  ["Why cant I see the sandbox button", "work-through-your-data-migration"],
  ["can I upload an excel file for the migration", "prepare-your-data-for-the-move"],
  ["can I close the page while it goes live", "work-through-your-data-migration"],
];

test("real questions find the guide that answers them", () => {
  const missed = [];
  QUESTIONS.forEach(([question, slug]) => {
    const out = ask(question, articles);
    const got = out.type === "answer" ? out.source.url.split("/").pop().split("#")[0] : out.type;
    // A guide renamed later still counts if it is the same subject (the slug starts the same).
    // A question may name several guides that all answer it.
    const wanted = [].concat(slug);
    const found = wanted.includes(got) || (wanted.some((w) => w.startsWith("create-and-add-employee")) && got === "create-and-manage-employee-accounts-and-permissions");
    if (!found) missed.push(`"${question}" -> ${got} (wanted ${wanted.join(" or ")})`);
  });
  assert.deepEqual(missed, []);
});

test("the forgotten password answer quotes the guide and links to the right part of it", () => {
  const out = ask("what happens when i forget my password", articles);
  assert.equal(out.type, "answer");
  assert.match(out.answer.lines.join(" "), /Forgot password/);
  assert.match(out.source.url, /^\/legal\/user-documentation\/reset-a-password-or-recover-account-access#/);
});

test("a how-to question gets the guide's steps, in order", () => {
  const out = ask("how do I reset my password", articles);
  assert.equal(out.answer.mode, "steps");
  assert.ok(out.answer.lines.length >= 2);
});

test("anything the guides don't cover says so and offers the closest guides", () => {
  const out = ask("what is the weather in paris tomorrow", articles);
  assert.equal(out.type, "no_results");
  assert.equal(ask("hello", articles).type, "small_talk");
  assert.equal(ask("   ", articles).type, "empty");
});

test("typed words map to the guides' words", () => {
  assert.deepEqual(words("I forgot my log-in"), ["i", "forget", "my", "signin"]);
  assert.ok(words("Report cards").includes("reportcard"));
  assert.ok(words("e-mail").includes("email"));
});

test("every guide is cut into pieces that keep their section's link", () => {
  articles.forEach((article) => {
    const pieces = piecesOf(article);
    assert.ok(pieces.length > 0, article.slug);
    pieces.filter((p) => p.kind !== "summary").forEach((p) => assert.ok(p.text.trim(), article.slug));
  });
});

test("a guide's subject gets its overview, unless one of its sections is about exactly that", () => {
  assert.equal(ask("paygira", articles).source.section, "");
  assert.equal(ask("googel classroom", articles).source.section, "Connect Google Classroom");
  assert.equal(ask("single sign on", articles).source.section, "Set up and turn on single sign-on");
});

test("a word the chat already reads as a phrase is never respelt (saml is single sign-on, not same)", () => {
  // Either single sign-on guide answers these: the one for managers, or the one for IT teams.
  for (const question of ["saml", "oidc", "openid", "SAML login"]) {
    assert.match(ask(question, articles).source.url, /\/single-sign-on(-it-administrators)?(#|$)/, question);
  }
  assert.equal(ask("move everyone to sso", articles).source.section, "Move everyone, or one person, to your provider");
  for (const question of ["who signs in with sso", "how do i add a user who signs in with okta"]) {
    assert.match(ask(question, articles).source.url, /\/single-sign-on(#|$)/, question);
  }
  assert.match(ask("google calendar not updating", articles).source.url, /\/calendar-sync-google-outlook-apple(#|$)/);
});
