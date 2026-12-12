// Token report: what Mira's model passes cost, from mira_usage_ledger.
//
//   node scripts/miraTokenReport.js                       last 7 days
//   node scripts/miraTokenReport.js --since 2026-12-12T06:00:00Z --until 2026-12-12T07:00:00Z
//   node scripts/miraTokenReport.js --since ... --turns 50   (rows made before turn ids existed:
//                                                            the number of turns they cover)
//   --tenant 63   one school        --json   print JSON only
//
// Per pass and per turn: prompt, cached and completion tokens, passes per turn, cost, and the
// cache-hit ratio (cached / prompt). A turn is the passes that share a turn_id; older rows without
// one are grouped as passes by the same person within 20 seconds of each other, or counted as
// --turns turns when that number is given. Billed prompt tokens count cached ones at their price
// (a tenth of the input price): billed = (prompt - cached) + cached * 0.1.
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const db = require("../config/db");

const GAP_MS = 20 * 1000;
const round = (n, d = 0) => (Number.isFinite(n) ? Number(n.toFixed(d)) : 0);

async function report({ since, until, tenant = null, turns: forcedTurns = null }) {
  const { rows } = await db.query(
    `SELECT tenant_id, user_id, model, prompt_tokens, completion_tokens, estimated_cost_usd::float AS cost, created_at,
            to_jsonb(l)->>'cached_tokens' AS cached, to_jsonb(l)->>'turn_id' AS turn_id
       FROM mira_usage_ledger l
      WHERE created_at >= $1 AND created_at < $2 AND ($3::int IS NULL OR tenant_id = $3)
      ORDER BY created_at`,
    [since, until, tenant]
  );
  const passes = rows.map((r) => ({ ...r, cached: Number(r.cached) || 0, prompt: r.prompt_tokens, completion: r.completion_tokens, at: new Date(r.created_at).getTime() }));
  const turns = new Map();
  const lastAt = new Map();
  for (const p of passes) {
    let key = p.turn_id;
    if (!key) {
      const who = `${p.tenant_id}:${p.user_id}`;
      const prev = lastAt.get(who);
      key = prev && p.at - prev.at <= GAP_MS ? prev.key : `${who}@${p.at}`;
      lastAt.set(who, { key, at: p.at });
    }
    if (!turns.has(key)) turns.set(key, []);
    turns.get(key).push(p);
  }
  const sum = (list, f) => list.reduce((t, p) => t + f(p), 0);
  const turnCount = forcedTurns ? Number(forcedTurns) : turns.size;
  const prompt = sum(passes, (p) => p.prompt);
  const cached = sum(passes, (p) => p.cached);
  const completion = sum(passes, (p) => p.completion);
  const billedPrompt = prompt - cached + cached * 0.1;
  return {
    since, until, passes: passes.length, turns: turnCount,
    passesPerTurn: round(passes.length / (turnCount || 1), 2),
    perPass: { prompt: round(prompt / (passes.length || 1)), cached: round(cached / (passes.length || 1)), completion: round(completion / (passes.length || 1)) },
    perTurn: { prompt: round(prompt / (turnCount || 1)), cached: round(cached / (turnCount || 1)), completion: round(completion / (turnCount || 1)), billedPrompt: round(billedPrompt / (turnCount || 1)) },
    cacheHitRatio: round(prompt ? cached / prompt : 0, 3),
    costPerTurnUsd: round(sum(passes, (p) => p.cost) / (turnCount || 1), 5),
    totalCostUsd: round(sum(passes, (p) => p.cost), 4),
    models: [...new Set(passes.map((p) => p.model))],
  };
}

function print(r) {
  console.log(`Mira token report  ${r.since}  to  ${r.until}`);
  console.log(`  passes ${r.passes}   turns ${r.turns}   passes per turn ${r.passesPerTurn}`);
  console.log(`  per pass   prompt ${r.perPass.prompt}   cached ${r.perPass.cached}   completion ${r.perPass.completion}`);
  console.log(`  per turn   prompt ${r.perTurn.prompt}   cached ${r.perTurn.cached}   completion ${r.perTurn.completion}   billed prompt ${r.perTurn.billedPrompt}`);
  console.log(`  cache-hit ratio ${(r.cacheHitRatio * 100).toFixed(1)}%   cost per turn $${r.costPerTurnUsd}   total $${r.totalCostUsd}`);
  console.log(`  models ${r.models.join(", ") || "-"}`);
}

module.exports = { report };
if (require.main === module) {
  const until = arg("until", new Date().toISOString());
  const since = arg("since", new Date(Date.now() - 7 * 86400000).toISOString());
  report({ since, until, tenant: arg("tenant") ? Number(arg("tenant")) : null, turns: arg("turns") })
    .then((r) => { if (process.argv.includes("--json")) console.log(JSON.stringify(r, null, 2)); else print(r); return db.end(); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
