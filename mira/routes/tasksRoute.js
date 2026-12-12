// Mira tasks (services/tasks.js, feature mira_tasks): the person's own list, for the Tasks window.
// Read-only: making, pausing, resuming and cancelling a task go through Mira's chat, so each one is a
// preview the person confirms like every other change.
const express = require("express");
const router = express.Router();
const tasks = require("../services/tasks");
const { loadAccess } = require("../services/access");

router.get("/", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const access = await loadAccess(req.tenant);
    if (!access.ok || !(access.features && access.features.mira_tasks)) return res.status(404).json({ error: "Tasks aren't available for your school yet." });
    const rows = await tasks.listTasks(req.tenant);
    return res.json({
      tasks: rows.map((row) => ({
        id: row.id, title: row.title, kind: row.kind, state: row.state, chatId: row.chat_id,
        what: tasks.describe({ spec: row.spec, schedule: row.schedule }),
        nextRun: row.next_run_at, lastRun: row.last_run_at, lastResult: row.last_summary, runs: row.runs, ends: row.ends_at, timeZone: row.time_zone,
      })),
      limit: tasks.MAX_ACTIVE_PER_PERSON,
      // The school's own sign-in has no bell a task can post to; its updates are in each task's chat.
      bell: tasks.bellFor(req.tenant),
    });
  } catch (error) {
    console.error("[mira/tasksRoute]", error.message);
    return res.status(500).json({ error: "That didn't work. Try again." });
  }
});

module.exports = router;
