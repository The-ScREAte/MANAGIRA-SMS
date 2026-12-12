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

// ---- Phase 2: caching order and wire shape ----
const { foldLateSystem, cacheForClaude } = router;
test("T1: the volatile context is folded into the person's message, never before the conversation", () => {
  const messages = [
    { role: "system", content: "Instructions" },
    { role: "system", content: "Person and access" },
    { role: "user", content: "earlier question" },
    { role: "assistant", content: "earlier answer" },
    { role: "system", content: "It's 10:43 PM. Coming days: ..." },
    { role: "system", content: "Plan: ..." },
    { role: "user", content: "today's question" },
  ];
  const out = foldLateSystem(messages);
  assert.deepEqual(out.map((m) => m.role), ["system", "system", "user", "assistant", "user"]);
  assert.match(out[4].content, /^Context for this message[\s\S]*Coming days[\s\S]*Plan: [\s\S]*today's question$/);
  assert.equal(out[2].content, "earlier question", "the conversation is untouched, so its cache holds");
});
test("T1: the cached prefix is the same bytes when only the volatile part changes", () => {
  const base = (time, question) => [
    { role: "system", content: "Instructions" }, { role: "system", content: "Person and access" },
    { role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" },
    { role: "system", content: `It's ${time}` }, { role: "user", content: question },
  ];
  const a = cacheForClaude("anthropic/claude-haiku-5.5", foldLateSystem(base("10:43 PM", "one")));
  const b = cacheForClaude("anthropic/claude-haiku-5.5", foldLateSystem(base("10:44 PM", "two")));
  assert.deepEqual(a.slice(0, 4), b.slice(0, 4));
  assert.notDeepEqual(a[4], b[4]);
  const marked = a.filter((m) => Array.isArray(m.content) && m.content.some((c) => c.cache_control)).length;
  assert.ok(marked >= 3 && marked <= 4, `markers: ${marked}`);
});
test("T1: a chat keeps the areas it used for 30 minutes, and they only grow", () => {
  const t0 = 1_000_000;
  orchestrator.rememberAreas(77, new Set(["attendance_and_lunch"]), t0);
  const next = orchestrator.rememberAreas(77, new Set(["paygira"]), t0 + 60_000);
  assert.deepEqual([...next].sort(), ["attendance_and_lunch", "paygira"]);
  const later = orchestrator.rememberAreas(77, new Set(["website"]), t0 + 40 * 60_000);
  assert.deepEqual([...later], ["website"], "after 30 quiet minutes the chat starts again");
});
test("T1: tool schemas are offered in name order", () => {
  const { selectToolSchemas } = require("../services/toolSelector");
  const names = selectToolSchemas([{ name: "zeta" }, { name: "alpha" }, { name: "get_term" }], new Set(), () => true, { writes: false }).map((s) => s.name);
  const core = names.filter((n) => n !== "load_tools");
  assert.deepEqual(core, [...core].sort());
});
test("T3: a plain single-area lookup needs no planner call", () => {
  const { needsPlan } = require("../services/planner");
  const { asksForAction, areasMentioned } = require("../services/toolSelector");
  const text = "how many students are absent today";
  assert.equal(needsPlan(text), true);
  assert.equal(asksForAction(text, []), false);
  assert.ok(areasMentioned(text).length >= 1);
});

// ---- Speed: the lookups of one round start together ----
test("lookups of one round start together; changes, repeats and bad details are left to the loop", async () => {
  const calls = [
    { name: "work_out_date", args: { from: "2026-12-14", add_days: 3 }, id: "a" },
    { name: "work_out_date", args: { from: "2026-12-14", add_weeks: 1 }, id: "b" },
    { name: "work_out_date", args: { from: "2026-12-14", add_days: 3 }, id: "c" }, // a repeat of the first
    { name: "create_event", args: { title: "Sports day" }, id: "d" },               // a change
    { name: "work_out_date", args: { from: 5 }, id: "e" },                          // details that don't fit
    { name: "not_a_tool", args: {}, id: "f" },
  ];
  const started = orchestrator.startReads(calls, { allowed: () => true, callsThisTurn: new Set(), tenant, runWith: {} });
  assert.deepEqual([...started.keys()].map((c) => c.id), ["a", "b"]);
  const results = await Promise.all([...started.values()].map((e) => e.promise));
  assert.equal(results[0].status, "ok");
  assert.match(JSON.stringify(results[0].result), /2026-12-17|December 17/);
  assert.match(JSON.stringify(results[1].result), /2026-12-21|December 21/);
});
test("a lookup already made this message is not started again, and the ceiling on calls holds", () => {
  const used = new Set(["work_out_date:" + JSON.stringify({ from: "2026-12-14", add_days: 3 })]);
  const started = orchestrator.startReads([{ name: "work_out_date", args: { from: "2026-12-14", add_days: 3 }, id: "a" }], { allowed: () => true, callsThisTurn: used, tenant, runWith: {} });
  assert.equal(started.size, 0);
  const full = new Set(Array.from({ length: 12 }, (_, k) => `x${k}`));
  assert.equal(orchestrator.startReads([{ name: "work_out_date", args: { from: "2026-12-14" }, id: "z" }], { allowed: () => true, callsThisTurn: full, tenant, runWith: {} }).size, 0);
});
