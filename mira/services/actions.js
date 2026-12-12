// The one path for changing anything, whoever asks: a chat turn (orchestrator.js) and a background
// task (tasks.js) both come through these two functions.
//
//   prepareChange   a change is never made here. It becomes a preview (what, who, how many), signed,
//                   single use, bound to this school, person, chat, tool and details.
//   runConfirmed    runs previews the person confirmed, with exactly the previewed details, one after
//                   another, then reads the records back before anything is called "done".
//
// Nothing at Level 1 to 3 runs without the person's confirmation (confirmGate.js). A person makes at
// most DAILY_CONFIRMED_SENDS confirmed Level 2-3 changes a day, counting those that came from tasks.
const db = require("../config/db");
const confirmGate = require("./confirmGate");
const readBack = require("./readBack");
const requestSense = require("./requestSense");
const { levelOf } = require("./levels");
const { checkTool } = require("./access");
const { toolStepLabel } = require("./planner");
const { REGISTRY, runTool } = require("../tools");

const DAILY_CONFIRMED_SENDS = Number(process.env.MIRA_DAILY_CONFIRMED_SENDS) || 50;
// A message reaching more families than this is confirmed by typing how many.
const TYPED_RECIPIENTS = 500;

const actionLabel = (name) => String(name).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
function previewTitle(name, args) {
  const detail = confirmGate.keyDetail(args);
  return detail ? `${actionLabel(name)}: ${detail}`.slice(0, 120) : actionLabel(name);
}

async function confirmedSendsToday(tenant) {
  const names = Object.keys(REGISTRY).filter((name) => (levelOf(name, REGISTRY[name]) || 0) >= 2);
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM mira_tool_call_log
      WHERE tenant_id = $1 AND user_id = $2 AND created_at >= date_trunc('day', now()) AND status = 'ok'
        AND result_summary LIKE 'Confirmed:%' AND tool_name = ANY($3::text[])`,
    [tenant.organizationId, tenant.userId, names]
  ).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
}

// Turns a request for a change into a preview. Returns
//   { status, result, level, preview, outcome, sensed }
// `result` is what the model (or a task) is shown; `preview` is the signed preview when one was made.
//   sense(tool, args)   optional: where it goes, nothing invented, the calendar checked; a returned
//                       value is the answer (nothing is previewed until it is settled)
//   context             what a tool needs to run (images, classScope, timeZone ...)
//   ttlMs               how long the preview waits (10 minutes in a chat; a task's wait a day)
async function prepareChange({ tenant, chatId, turn, tool, args, access, context = {}, ttlMs, sense = null }) {
  const level = levelOf(tool, REGISTRY[tool]);
  if (level === null || level === undefined || !REGISTRY[tool]) {
    return { status: "ok", result: `${tool} isn't available.`, level: null, preview: null, outcome: "unavailable", sensed: false };
  }
  if (level < 1) throw new Error(`prepareChange is for changes; ${tool} is a lookup.`);
  const settled = sense ? sense(tool, args) : null;
  if (settled) return { status: "ok", result: settled, level, preview: null, outcome: (settled && settled.status) || "ok", sensed: true };

  let status;
  let result;
  if (!confirmGate.NATIVE_PREVIEW.has(tool)) {
    // Nothing runs: Managira previews the exact details, after the same access check.
    const gate = checkTool(tool, tenant, access);
    status = gate.allowed ? "ok" : "denied";
    result = gate.allowed
      ? { status: "confirm", nothing_changed_yet: true, action: actionLabel(tool), details: confirmGate.detailsOf(args), ...(requestSense.WHO_SEES[tool] ? { who_sees_it: requestSense.WHO_SEES[tool] } : {}) }
      : gate.reason;
  } else {
    // The tool's own preview (a call without confirm only previews).
    ({ status, result } = await runTool(tool, args, tenant, { ...context, access }));
  }
  const isPreview = status === "ok" && confirmGate.looksLikePreview(result);
  const outcome = isPreview ? "preview" : (result && result.status) || status;
  if (!isPreview) return { status, result, level, preview: null, outcome, sensed: false };

  // A message reaching a whole school is confirmed by typing how many.
  const reach = tool === "send_message" && result && Number(result.contactCount) > TYPED_RECIPIENTS ? Number(result.contactCount) : 0;
  const finalLevel = reach ? 3 : level;
  const preview = confirmGate.create({ tenant, chatId, turn, tool, args, level: finalLevel, label: previewTitle(tool, args), typeToConfirm: reach ? String(reach) : null, ttlMs });
  await confirmGate.save(preview);
  const shown = {
    ...result,
    preview_id: preview.id,
    level: finalLevel,
    how_it_runs: finalLevel >= 3
      ? `Nothing has changed. Show the full impact and the gentler option if there is one. It runs only when the person confirms by typing "${preview.keyDetail}" (or presses Confirm and types it).`
      : "Nothing has changed. Show this preview in full (what, who and how many, when, whether it can be undone) and ask the person to confirm. It runs only when they press Confirm or reply yes.",
  };
  return { status, result: shown, level: finalLevel, preview, outcome, sensed: false };
}

// Runs previews the person confirmed. For each one, in order: the daily limit, the single-use claim,
// the change itself with exactly the previewed details, then the read-back. A failure stops the rest.
// `emit(event, data)` tells the screen (tool_call, tool_result, preview_done); `log(entry)` writes the
// audit line; `context` is what tools need. Returns what happened, for the reply and the evidence:
//   { outcomes: [{ label, state, why? }], calls, results, notes, executed: [{ name, args, status, result, label, content }] }
async function runConfirmed(previews, { tenant, chatId, access, context = {}, emit = () => {}, log = () => {}, compact = (value) => JSON.stringify(value) }) {
  const outcomes = [];
  const calls = [];
  const results = [];
  const notes = [];
  const executed = [];
  const sendsToday = previews.some((p) => p.level >= 2) ? await confirmedSendsToday(tenant) : 0;
  const lookup = (name, lookupArgs) => runTool(name, lookupArgs, tenant, { ...context, access });

  for (const p of previews) {
    if (p.level >= 2 && sendsToday + calls.length >= DAILY_CONFIRMED_SENDS) {
      notes.push(`Not done: ${p.label} - you've reached today's limit of ${DAILY_CONFIRMED_SENDS} confirmed changes that reach people from Mira. It can be done on its page in Managira.`);
      outcomes.push({ label: p.label, state: "skipped", why: `today's limit of ${DAILY_CONFIRMED_SENDS} confirmed changes that reach people from Mira is reached; it can be done on its page in Managira` });
      await confirmGate.mark(p, "cancelled");
      emit("preview_done", { id: p.id, state: "failed" });
      break;
    }
    // Single use, claimed before it runs: in the database too, so a restart or a second server can't
    // run the same preview twice.
    if (!(await confirmGate.claim(p))) {
      outcomes.push({ label: p.label, state: "skipped", why: "it was already confirmed" });
      emit("preview_done", { id: p.id, state: "done" });
      continue;
    }
    const tool = REGISTRY[p.tool];
    const takesConfirm = Boolean(tool && tool.parameters && tool.parameters.properties && tool.parameters.properties.confirm);
    const args = takesConfirm ? { ...p.args, confirm: true } : { ...p.args };
    const label = toolStepLabel(p.tool, args);
    emit("tool_call", { name: p.tool, args, label });
    const { status, result } = await runTool(p.tool, args, tenant, { ...context, access });
    log({ toolName: p.tool, args, status, resultSummary: `Confirmed: ${typeof result === "string" ? result.slice(0, 200) : JSON.stringify(result).slice(0, 200)}`.slice(0, 500) });
    emit("tool_result", { name: p.tool, status, result });
    const failed = status !== "ok" || (result && typeof result === "object" && /^(error|blocked|failed|needs_info|not_found|ambiguous)$/.test(String(result.status || "")));
    // Read back: the record must show the change before it is called done (readBack.js).
    const check = failed ? null : await readBack.verify(p.tool, p.args, lookup, result);
    const why = failed ? String((result && (result.message || result.error_message || result.reason)) || (typeof result === "string" ? result : "") || "Managira couldn't make the change").slice(0, 300) : "";
    outcomes.push(failed
      ? { label: p.label, state: "failed", why }
      : check.state === "missing"
        ? { label: p.label, state: "missing", why: `Managira said it worked, but the records don't show it (${check.missing.join("; ")}). Check it on its page.` }
        : { label: p.label, state: check.state === "confirmed" ? "done" : "not_checked" });
    emit("preview_done", { id: p.id, state: failed || (check && check.state === "missing") ? "failed" : "done" });
    const id = `confirmed_${calls.length}`;
    const content = compact(result);
    calls.push({ id, name: p.tool, args });
    results.push({ toolCallId: id, content });
    executed.push({ name: p.tool, args, status, result, label, content });
    if (failed) {
      const rest = previews.slice(previews.indexOf(p) + 1);
      for (const q of rest) {
        await confirmGate.mark(q, "cancelled");
        emit("preview_done", { id: q.id, state: "cancelled" });
        outcomes.push({ label: q.label, state: "skipped", why: "stopped because the change before it went wrong" });
      }
      if (rest.length) notes.push(`Stopped after this one went wrong; not done: ${rest.map((q) => q.label).join("; ")}.`);
      break;
    }
  }
  return { outcomes, calls, results, notes, executed };
}

module.exports = { prepareChange, runConfirmed, confirmedSendsToday, previewTitle, actionLabel, DAILY_CONFIRMED_SENDS, TYPED_RECIPIENTS };
