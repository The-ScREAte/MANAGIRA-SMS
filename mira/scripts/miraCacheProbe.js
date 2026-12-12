// Cache probe: a short conversation in ONE chat (the eval starts a fresh chat per question, so it
// can't show what the provider's prompt cache gives across a conversation). It runs real turns on
// the LOCAL COPY only, then prints the token report for exactly those turns.
//
//   node scripts/miraCacheProbe.js            run the conversation, print tokens per turn
//
// Same settings as evals/run.js: only the AI keys come from .env; the database must be on this machine.
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../..");
const LOCAL_DB = process.env.MIRA_EVAL_DB || "postgres://postgres@127.0.0.1:55432/postgres";
const LOCAL_APP = process.env.MIRA_EVAL_APP || "http://127.0.0.1:4310";
const KEYS = new Set(["OPENROUTER_API_KEY", "TELNYX_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]);
const fromEnv = {};
for (const line of fs.readFileSync(path.join(REPO, ".env"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
  if (!m) continue;
  fromEnv[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  process.env[m[1]] = "";
}
for (const key of KEYS) if (fromEnv[key]) process.env[key] = fromEnv[key];
Object.assign(process.env, {
  DB_CONNECTION_STRING: LOCAL_DB, MIRA_DB_CONNECTION_STRING: LOCAL_DB, DB_SSL: "false", MIRA_DB_SSL: "false",
  MAIN_APP_INTERNAL_BASE_URL: LOCAL_APP, MIRA_SERVICE_TOKEN: process.env.MIRA_EVAL_TOKEN || "test-service-token",
  MIRA_MOCK_LLM: "", NODE_ENV: "production", REDIS_URL: "",
});
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(LOCAL_DB)) {
  console.error("The probe runs only on the local copy (a database on this machine).");
  process.exit(2);
}

const QUESTIONS = [
  "How many students are enrolled at the school?",
  "How many classes does the school have?",
  "Which classes have the most students?",
  "What's on the school calendar next week?",
  "How do parents pay fees online?",
  "How many students are in Grade 4?",
  "Have report cards been posted for any class this term?",
  "Who are the teachers of Grade 4 - Room 1?",
];

const { runTurn } = require("../services/orchestrator");
const db = require("../config/db");

(async () => {
  const tenant = { organizationId: 63, viewerType: "staff", userId: 240, userRole: "Manager", accountType: "Organization", displayName: "Probe", organizationName: "Managira Int. School", roleLabel: "Manager", userEmail: "probe@example.org" };
  const since = new Date(Date.now() - 2000).toISOString();
  let chatId = null;
  for (const question of QUESTIONS) {
    const sse = { send: (name, data) => { if (name === "chat") chatId = data.chatId; }, closed: () => false };
    await runTurn({ tenant, chatId, userText: question, sse, classScope: null, images: null });
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  const { report } = require("./miraTokenReport");
  const result = await report({ since, until: new Date(Date.now() + 1000).toISOString(), tenant: 63, turns: QUESTIONS.length });
  console.log(JSON.stringify(result, null, 2));
  await db.end();
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
