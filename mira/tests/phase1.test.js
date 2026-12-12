// Phase 1 accuracy fixes (B1 to B8): each has a test that failed before its fix.
const test = require("node:test");
const assert = require("node:assert/strict");
const confirmGate = require("../services/confirmGate");

const tenant = { organizationId: 63, userId: 240 };
const make = (level, args, tool = "create_event") =>
  confirmGate.create({ tenant, chatId: 1, turn: 1, tool, args, level, label: tool });
const decide = (userText) => confirmGate.decide({ tenant, chatId: 1, userText });
const fresh = () => confirmGate._store.clear();

// B1: an edit is not a yes
test("B1: plain yes replies run the waiting preview", () => {
  for (const said of ["yes", "yes please", "send it", "ok thanks", "go ahead"]) {
    fresh(); make(1, { title: "Sports Day" });
    assert.equal(decide(said).run.length, 1, said);
  }
});
test("B1: yes to all runs both previews of one reply", () => {
  fresh(); make(1, { title: "A" }); make(1, { title: "B" });
  assert.equal(decide("yes to all").run.length, 2);
});
test("B1: a reply with new details runs nothing", () => {
  for (const said of ["add the time 3pm", "send it to 6B too", "create it with a place"]) {
    fresh(); make(1, { title: "Sports Day" });
    const out = decide(said);
    assert.equal(out.run.length, 0, said);
  }
});
test("B1: a Level 3 reply may carry only its key detail", () => {
  fresh(); make(3, { className: "Grade 6A" }, "delete_class");
  assert.equal(decide("delete Grade 6A").run.length, 1);
  fresh(); make(3, { className: "Grade 6A" }, "delete_class");
  assert.equal(decide("delete Grade 6A and Grade 7B").run.length, 0);
});

// B2: waiting previews are read from the database before anything asks for them
test("B2: a preview made before a restart is loaded back and runs on 'yes'", async () => {
  fresh();
  const p = make(1, { title: "Sports Day" });
  const row = {
    id: p.id, organization_id: p.organizationId, user_id: p.userId, chat_id: p.chatId, turn: p.turn, tool: p.tool, args: p.args,
    details_key: p.key, level: p.level, label: p.label, key_detail: "", state: "waiting", created_ms: p.createdAt, expires_ms: p.expiresAt,
  };
  confirmGate.useDb({ query: async (sql) => (/FROM mira_previews/.test(sql) ? { rows: [row] } : { rows: [] }) });
  try {
    fresh(); // the restart: memory is empty
    assert.equal(confirmGate.waiting(tenant, 1).length, 0);
    await confirmGate.load(tenant, 1);
    assert.equal(confirmGate.waiting(tenant, 1).length, 1);
    assert.equal(decide("yes").run.length, 1);
  } finally { confirmGate.useDb(null); }
});
test("B2: runTurn loads previews before it asks whether one is waiting", () => {
  const src = require("node:fs").readFileSync(require.resolve("../services/orchestrator.js"), "utf8");
  const turn = src.slice(src.indexOf("async function runTurn"));
  assert.ok(turn.indexOf("confirmGate.load(") > 0);
  assert.ok(turn.indexOf("confirmGate.load(") < turn.indexOf("confirmGate.waiting("));
});

// B3: names are checked unless the answer came from the help guides
const { answeredFromHelpGuides } = require("../services/orchestrator");
const { unsupportedNames } = require("../services/grounding");
test("B3: a data question starting 'what are' is not treated as a guide answer", () => {
  assert.equal(answeredFromHelpGuides("What are the names of students absent today?", "", []), false);
  assert.equal(answeredFromHelpGuides("What are the names of students absent today?", "guide text", [{ name: "get_attendance" }]), false);
  assert.equal(answeredFromHelpGuides("How do I add a student?", "guide text", []), true);
  assert.equal(answeredFromHelpGuides("How do I add a student?", "guide text", [{ name: "get_help_guide" }]), true);
  assert.equal(answeredFromHelpGuides("How do I add a student?", "", []), false);
  assert.ok(unsupportedNames("Ama Owusu and Kofi Mensah were absent.", ["What are the names of students absent today?"], []).length >= 1);
});

// B4: Mira's own earlier words, and the plan, are not evidence
const orchestrator = require("../services/orchestrator");
test("B4: the digest's Mira lines are not evidence, the person's lines are", async () => {
  const parts = (await orchestrator.buildContextMessages({
    tenant: { organizationId: 63, viewerType: "staff", userId: 1, userRole: "Manager", accountType: "Organization", displayName: "T", organizationName: "S", roleLabel: "Manager" },
    userText: "hello", history: [], classScope: null,
    access: { ok: false, held: new Set(), labels: new Map(), permissions: [], features: {} },
    digest: "Person: how many in 6A?\nMira: There are 31 students in 6A.",
  })).evidenceParts.join("\n");
  assert.match(parts, /how many in 6A/);
  assert.doesNotMatch(parts, /31 students/);
});
test("B4: context messages carry no extra keys the provider would receive", async () => {
  const messages = await orchestrator.buildContextMessages({
    tenant: { organizationId: 63, viewerType: "staff", userId: 1, userRole: "Manager", accountType: "Organization", displayName: "T", organizationName: "S", roleLabel: "Manager" },
    userText: "hello", history: [], classScope: null,
    access: { ok: false, held: new Set(), labels: new Map(), permissions: [], features: {} }, digest: null,
  });
  messages.forEach((m) => assert.deepEqual(Object.keys(m).sort(), ["content", "role"]));
});

// B7: small counts next to a noun are checked
const { unsupportedFigures } = require("../services/grounding");
test("B7: '3 students owe fees' needs backing", () => {
  assert.deepEqual(unsupportedFigures("3 students owe fees.", ["Nothing about fees here"]), ["3"]);
  assert.deepEqual(unsupportedFigures("3 students owe fees.", ['{"owing": 3, "students": 3}']), []);
});
test("B7: list numbering and plain small numbers still pass", () => {
  assert.deepEqual(unsupportedFigures("1. Ama\n2. Kofi\nSee step 2.", ["x"]), []);
  assert.deepEqual(unsupportedFigures("There are 2 classes in Grade 6.", ['{"classes": 2}']), []);
});

// B8: cost
const { estimateCost } = require("../services/usageLedger");
test("B8: gpt-4o is priced, and cached tokens are cheaper", () => {
  assert.ok(estimateCost("gpt-4o", 1000000, 0) > 0);
  assert.ok(estimateCost("openai/gpt-4o", 1000000, 0) > 0);
  assert.ok(estimateCost("gpt-4o", 1000000, 0, 800000) < estimateCost("gpt-4o", 1000000, 0));
});
