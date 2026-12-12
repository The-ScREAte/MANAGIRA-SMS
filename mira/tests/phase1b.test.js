// Phase 1b fix-ups: the grounding-correction crash, the name check, small-count evidence, the
// provider fallback. A database stand-in lets runTurn run in mock mode without a real database.
process.env.MIRA_MOCK_LLM = "true";
const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../config/db");
const orchestrator = require("../services/orchestrator");
const { unsupportedFigures, unsupportedNames } = require("../services/grounding");
const router = require("../services/modelRouter");

const tenant = { organizationId: 63, viewerType: "staff", userId: 1, userRole: "Manager", accountType: "Organization", displayName: "Test", organizationName: "Test School", roleLabel: "Manager", userEmail: "t@example.org" };

function fakeDatabase() {
  const logged = [];
  const original = db.query;
  db.query = async (sql, params) => {
    const text = String(typeof sql === "string" ? sql : sql.text);
    if (/INSERT INTO mira_chats/.test(text)) return { rows: [{ id: 1, title: "t", pinned: false }] };
    if (/INSERT INTO mira_chat_messages/.test(text)) return { rows: [{ id: logged.length + 1, created_at: new Date() }] };
    if (/INSERT INTO mira_tool_call_log/.test(text)) { logged.push(params); return { rows: [] }; }
    if (/SUM\(estimated_cost_usd\)/.test(text)) return { rows: [{ today_usd: 0, month_usd: 0 }] };
    return { rows: [] };
  };
  return { logged, restore: () => { db.query = original; } };
}

async function turn(userText, reply) {
  process.env.MIRA_TEST_REPLY = reply;
  const events = [];
  const sse = { send: (name, data) => events.push({ name, data }), closed: () => false };
  const fake = fakeDatabase();
  const quiet = console.error; const warn = console.warn;
  console.error = () => {}; console.warn = () => {};
  try { await orchestrator.runTurn({ tenant, chatId: null, userText, sse, classScope: null, images: null }); }
  finally { console.error = quiet; console.warn = warn; fake.restore(); }
  return { events, logged: fake.logged };
}

// F1: a reply the check sends back used to end in "Something went wrong"
test("F1: a reply with an unbacked figure is corrected, never an error", async () => {
  const { events, logged } = await turn("[mira-test-reply]", "There are 4821 students enrolled this term.");
  assert.ok(events.some((e) => e.name === "done"), `events: ${events.map((e) => e.name).join(",")}`);
  assert.ok(!events.some((e) => e.name === "error"), JSON.stringify(events.find((e) => e.name === "error")));
  assert.ok(logged.length >= 1, "the check was logged");
});

// F2: the name check is never skipped
test("F2a: a data question with a guide in front and no tool calls is still name-checked", () => {
  const guide = "Help guide: Attendance. Open Class Tools, then Attendance.";
  // It reads as a how-to ("what are"), so the parts check also needs no data topic in the question.
  assert.ok(orchestrator.topicsAsked("What are the names of students absent today?").length >= 1);
  assert.ok(unsupportedNames("Ama Owusu and Kofi Mensah were absent today.", ["What are the names of students absent today?", guide], [guide]).length >= 1);
});
test("F2b: screen labels from a guide pass the name check", () => {
  const guide = "Open Class Tools, choose Enter Details and then Save Changes.";
  assert.deepEqual(unsupportedNames("Open Class Tools, choose Enter Details and then Save Changes.", ["how do I add a student", guide], [guide]), []);
});

// F3: a date in the context can't back a count
test("F3: 'Dec 3' in the context does not back '3 students owe fees'", () => {
  const context = "Coming days: Thu Dec 3, Fri Dec 4. Today is Wed Dec 2";
  assert.deepEqual(unsupportedFigures("3 students owe fees.", [context, "how many owe fees?"], ["how many owe fees?"]), ["3"]);
  assert.deepEqual(unsupportedFigures("3 students owe fees.", [context], ['{"owing": 3, "students": 3}']), []);
});

// F4: a provider that fails after its first word hands over cleanly
test("F4: a failure after the first token restarts, and only the next provider's text is kept", async () => {
  let kept = ""; let restarts = 0;
  router._setProvidersForTest({
    names: ["openrouter", "telnyx"],
    call: async (provider, { onToken }) => {
      if (provider === "openrouter") { onToken("Half an ans"); throw new Error("stream dropped"); }
      onToken("The full answer."); return { finishReason: "stop", usage: {} };
    },
  });
  const quiet = console.error; console.error = () => {};
  try {
    const result = await router.streamCompletion({ messages: [], onToken: (t) => { kept += t; }, onRestart: () => { restarts += 1; kept = ""; } });
    assert.equal(result.provider, "telnyx");
  } finally { console.error = quiet; router._setProvidersForTest(null); }
  assert.equal(restarts, 1);
  assert.equal(kept, "The full answer.");
});
test("F4: without onRestart a failure after the first token stands", async () => {
  router._setProvidersForTest({ names: ["openrouter", "telnyx"], call: async (provider, { onToken }) => { onToken("x"); throw new Error("dropped"); } });
  const quiet = console.error; console.error = () => {};
  try { await assert.rejects(router.streamCompletion({ messages: [], onToken: () => {} }), /dropped/); }
  finally { console.error = quiet; router._setProvidersForTest(null); }
});
