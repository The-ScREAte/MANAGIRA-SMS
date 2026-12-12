// Mira tasks (feature mira_tasks; services/tasks.js): a job the person gives Mira in words, run by
// code on a schedule. These five tools are the only way to make or change one. Making, pausing,
// resuming and cancelling each show a preview first and happen only when the person confirms.
// services/tasks.js is loaded when a tool runs, not at start (it needs the tool registry itself).
const tasks = () => require("../services/tasks");
const { assertIsStaff } = require("./_writeAuth");

const confirmProp = { type: "boolean", description: "Managira sets this itself once the person confirms; never set it." };
const idProp = { type: "integer", description: "The task's number, from list_tasks." };

function summaryOf(row) {
  return {
    id: row.id, title: row.title, kind: row.kind, state: row.state,
    what: tasks().describe({ spec: row.spec, schedule: row.schedule }),
    next_run: row.next_run_at, last_run: row.last_run_at, last_result: row.last_summary, runs: row.runs, ends: row.ends_at,
  };
}

const createTask = {
  name: "create_task",
  description:
    "Give Mira a job to do on its own, on a schedule, and tell the person what it finds (\"every weekday at 7am tell me who is below 90% attendance in Grade 6\"). " +
    "Mira turns the words into a plan once; after that code runs it with no AI cost. You give: a short title; kind (watch = tell me when something changes, digest = a regular summary, reminder = a nudge, chase = follow something until it's done); " +
    "lookup = ONE read tool (Level 0) and its details; notify (always | on_change | when_condition); an optional condition { path, op, value } on a field of the lookup's totals; " +
    "an optional propose = a change to OFFER when the condition is met (it is only ever a preview the person must confirm, never done by itself); and schedule = exactly one of { cron: \"0 7 * * 1-5\" } (five parts, in the school's time), { every_minutes: 60 or more }, { at: ISO date-time }. " +
    "A task runs at most once an hour, lasts 90 days (up to 180), and a person can have 10. Call WITHOUT confirm to get the preview and show it exactly; only after the person's clear yes does Managira create it.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "A short name, e.g. \"Grade 6 attendance below 90%\"." },
      kind: { type: "string", enum: ["watch", "digest", "reminder", "chase"] },
      lookup: { type: "object", description: "{ tool, args }: the read tool to run each time and its details." },
      notify: { type: "string", enum: ["always", "on_change", "when_condition"] },
      condition: { type: "object", description: "{ path, op, value }: path into the lookup's result (e.g. totals.studentsWithOutstanding), op one of > >= < <= = !=, value a number or text." },
      propose: { type: "object", description: "{ tool, args }: a change to offer (previewed, never run by the task)." },
      schedule: { type: "object", description: "Exactly one of { cron }, { every_minutes }, { at }." },
      days: { type: "integer", description: "How long it lasts, 1 to 180 (default 90)." },
      confirm: confirmProp,
    },
    required: ["title", "lookup", "schedule"],
  },
  async handler(args, tenant, context = {}) {
    assertIsStaff(tenant, "make a task");
    const access = context.access;
    const spec = { lookup: args.lookup, notify: args.notify, condition: args.condition, propose: args.propose };
    const zone = (access && access.schoolTimeZone) || context.timeZone || "UTC";
    const checkedSpec = tasks().validateSpec(spec, { tenant, access });
    if (!checkedSpec.ok) return { status: "needs_info", message: checkedSpec.problem };
    const checkedSchedule = tasks().validateSchedule(args.schedule, zone);
    if (!checkedSchedule.ok) return { status: "needs_info", message: checkedSchedule.problem };
    const description = tasks().describe({ spec: checkedSpec.spec, schedule: checkedSchedule.schedule });
    if (args.confirm !== true) {
      return {
        status: "confirm", nothing_changed_yet: true, action: "Create task",
        preview: { title: String(args.title || "").slice(0, 160), what_it_does: description, time_zone: zone, lasts_days: Math.max(1, Math.min(Number(args.days) || 90, 180)), changes_by_itself: false, note: "A change it suggests is only a preview you confirm. It costs no AI usage to run." },
      };
    }
    const made = await tasks().createTask({ tenant, access, title: args.title, kind: args.kind || "watch", spec, schedule: args.schedule, timeZone: zone, days: args.days });
    if (!made.ok) return { status: "needs_info", message: made.problem };
    return { status: "done", task: summaryOf(made.task) };
  },
};

const listTasks = {
  name: "list_tasks",
  description: "The signed-in person's own Mira tasks: what each does, its state, when it runs next and what it last found. Read-only.",
  parameters: { type: "object", properties: {}, required: [] },
  async handler(_args, tenant) {
    assertIsStaff(tenant, "see your tasks");
    const rows = await tasks().listTasks(tenant);
    return { tasks: rows.map(summaryOf), total: rows.length };
  },
};

function stateTool(name, verb, state, doing) {
  return {
    name,
    description: `${verb} one of the person's own Mira tasks (use list_tasks for its number). Call WITHOUT confirm to get the preview and show it; only after the person's clear yes does Managira do it.`,
    parameters: { type: "object", properties: { taskId: idProp, confirm: confirmProp }, required: ["taskId"] },
    async handler(args, tenant) {
      assertIsStaff(tenant, `${doing} a task`);
      const task = await tasks().ownTask(tenant, args.taskId);
      if (!task) return { status: "not_found", message: "That task isn't one of yours. Use list_tasks to see them." };
      if (args.confirm !== true) {
        return { status: "confirm", nothing_changed_yet: true, action: `${verb} task`, preview: { task: task.title, what_it_does: tasks().describe(task), now: task.state, after: state === "cancelled" ? "cancelled for good" : state } };
      }
      const done = await tasks().setState(tenant, args.taskId, state);
      return done.ok ? { status: "done", task: { id: task.id, title: task.title, state } } : { status: "needs_info", message: done.problem };
    },
  };
}

module.exports = [
  createTask,
  listTasks,
  stateTool("pause_task", "Pause", "paused", "pause"),
  stateTool("resume_task", "Resume", "active", "resume"),
  stateTool("cancel_task", "Cancel", "cancelled", "cancel"),
];
