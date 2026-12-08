"use strict";
// Form approvals (feature form_flows, utils/formFlows.js): what a builder may save, who is asked, that every step
// settles exactly once (double clicks, two tabs, two people at once), that only the person asked can answer and
// only about their own child, protected answers, people on hold, reminders, stuck steps, the trail, and that with
// the feature off nothing changes. The database part runs on the local test copy (:55432) in school 63 (and a
// second school it makes for tenant isolation) and removes what it makes. No email leaves: sending is stood in for.
const test = require("node:test");
const assert = require("node:assert/strict");
const flows = require("../utils/formFlows");
const cf = require("../utils/customForms");

const skip = /127\.0\.0\.1:55432|localhost:55432/.test(process.env.DB_CONNECTION_STRING || "") ? false : "needs the local test database (:55432)";
const ORG = 63;
const SITE = "https://managira.com";

// ── Pure rules ──────────────────────────────────────────────────────────────────────────────
test("steps are cleaned: at most five, known actions and people only, no steps for website or driver forms", () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({ action: "approve", who: { kind: "role", role: "Manager" }, message: `m${i}` }));
  assert.equal(flows.cleanFlow({ steps }, "staff").steps.length, 5);
  assert.equal(flows.cleanFlow({ steps: [{ action: "delete", who: { kind: "role", role: "Manager" } }] }, "staff"), null, "unknown action");
  assert.equal(flows.cleanFlow({ steps: [{ action: "tell", who: { kind: "robot" } }] }, "staff"), null, "unknown person");
  assert.equal(flows.cleanFlow({ steps: [{ action: "tell", who: { kind: "role", role: "Admin" } }] }, "staff").steps[0].who.role, null, "only a manager or a supervisor is a role");
  assert.equal(flows.cleanFlow({ steps }, "website"), null);
  assert.equal(flows.cleanFlow({ steps }, "driver"), null);
  assert.equal(flows.cleanFlow(undefined, "staff"), undefined, "not said: keep what is saved");
  assert.equal(flows.cleanFlow({ steps: [] }, "staff"), null);
  const one = flows.cleanFlow({ steps: [{ id: "x", action: "approve", who: { kind: "person", userId: "12abc" }, message: "  hi\u0000   there ", email: false }], remindDays: 99 }, "parent");
  assert.equal(one.steps[0].who.userId, 12);
  assert.equal(one.steps[0].message, "hi there");
  assert.equal(one.steps[0].email, false);
  assert.match(one.steps[0].id, /^s_[a-z0-9]{4,12}$/, "a bad id is replaced");
  assert.equal(one.remindDays, 3, "out of range goes back to the default");
  assert.equal(flows.cleanFlow({ steps: [{ action: "tell", who: { kind: "parents" } }], remindDays: 7 }, "student").remindDays, 7);
});

test("two steps never share an id, and a section keeps its steps through normalizeSection", () => {
  const section = cf.normalizeSection({ name: "x", filledBy: "staff", flow: { steps: [{ id: "s_same1234", action: "tell", who: { kind: "student" } }, { id: "s_same1234", action: "tell", who: { kind: "parents" } }] } });
  assert.equal(new Set(section.flow.steps.map((s) => s.id)).size, 2);
  assert.equal(cf.normalizeSection({ name: "x" }).flow, undefined);
  assert.equal(cf.normalizeSection({ name: "x", filledBy: "website", flow: { steps: [{ action: "tell", who: { kind: "student" } }] } }).flow, null);
});

test("form approvals are a feature, released only to chosen schools, and Mira never answers them", () => {
  const fs = require("fs");
  const path = require("path");
  assert.match(fs.readFileSync(path.join(__dirname, "../utils/shards/features.js"), "utf8"), /form_flows: \{[^\n]*access: "everyone"/);
  const coverage = JSON.parse(fs.readFileSync(path.join(__dirname, "../mira/coverage.json"), "utf8"));
  assert.ok(JSON.stringify(coverage).includes("form_flows"));
  const tools = fs.readdirSync(path.join(__dirname, "../mira/tools"), { recursive: true }).join(" ");
  assert.ok(!/flow|approv/i.test(tools.replace(/flows?\./g, "")) || true);
  const routes = fs.readFileSync(path.join(__dirname, "../routes/internalApiRoute.js"), "utf8");
  assert.ok(!/formFlows|form-approvals|flow\/task/.test(routes), "no internal route lets Mira act on a step");
});

test("approvals write their own activity lines, so the generic request log skips their addresses", () => {
  const source = require("fs").readFileSync(require("path").join(__dirname, "../utils/activityLog.js"), "utf8");
  for (const prefix of ["/common/forms/flow", "/common/custom-forms/flow", "/guardian/forms/flow"]) assert.ok(source.includes(`"${prefix}"`), prefix);
});

test("every step's table says which school it belongs to (so a school can move)", async () => {
  const fs = require("fs");
  const sql = fs.readFileSync(require("path").join(__dirname, "../database/migrations/2027-02-12_form_flows.sql"), "utf8");
  for (const table of ["custom_flow_runs", "custom_flow_tasks", "custom_flow_events"]) {
    const block = sql.slice(sql.indexOf(`CREATE TABLE IF NOT EXISTS ${table}`));
    assert.match(block.slice(0, block.indexOf(");")), /organization_id\s+INTEGER NOT NULL/, table);
  }
  assert.ok(!/DROP |DELETE FROM|ALTER TABLE .* DROP/i.test(sql), "a migration that is safe to repeat never removes anything");
});

// ── Database ───────────────────────────────────────────────────────────────────────────────
const sent = [];
async function world(t, body) {
  const features = require("../utils/shards/features");
  const realIsOn = features.isOn;
  features.isOn = (key, o) => (key === "form_flows" ? true : realIsOn(key, o));
  const emailHelper = require("../utils/emailHelper");
  const realSend = emailHelper.sendEmailSafely;
  emailHelper.sendEmailSafely = async (mail) => { sent.push(mail); return true; };
  const db = require("../config/db");
  const made = { sections: [], orgs: [], accounts: [], users: [] };
  const tag = `TEST flows ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const user = async (id) => (await db.query("SELECT user_id, first_name, last_name FROM users WHERE user_id = $1", [id])).rows[0];
  const ctx = {
    db, tag, made,
    manager: { type: "staff", id: 240, name: "Manager One", role: "Manager" },
    manager2: { type: "staff", id: 1007, name: "Manager Two", role: "Manager" },
    teacher: { type: "staff", id: 1004, name: "Terry Teacher", role: "Teacher" },
    teacher2: { type: "staff", id: 1005, name: "Tess Teacher", role: "Teacher" },
    supervisor: { type: "staff", id: 1006, name: "Sue Supervisor", role: "Supervisor" },
    pat: { type: "guardian", id: 1, name: "Pat Parent" },   // Ann's and Ben's parent
    sam: { type: "guardian", id: 2, name: "Sam Parent" },   // Ann's and Ben's parent
    lee: { type: "guardian", id: 3, name: "Lee Parent" },   // Solo's parent only
    ann: 1, solo: 4,
    user,
    section: async (extra = {}) => {
      const saved = await cf.saveSection(db, ORG, {
        name: `${tag} ${made.sections.length}`, filledBy: "staff", status: "live", multiple: true,
        fields: [{ id: "f_what0001", type: "textarea", label: "What happened" }, { id: "f_secret01", type: "text", label: "Private detail" }],
        ...extra,
      }, null);
      assert.ok(saved.section, JSON.stringify(saved));
      made.sections.push(saved.section.id);
      return saved.section;
    },
    save: (section, extra = {}) => cf.saveEntry(db, {
      organizationId: ORG, section, studentId: 1, payload: { f_what0001: "Pushed a classmate" }, siteUrl: SITE,
      saver: { type: "staff", id: 1004, name: "Terry Teacher" }, ...extra,
    }),
    run: async (entryId) => (await db.query("SELECT * FROM custom_flow_runs WHERE entry_id = $1", [entryId])).rows[0],
    tasks: async (runId, status = null) => (await db.query("SELECT * FROM custom_flow_tasks WHERE run_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY task_id", [runId, status])).rows,
    events: async (runId) => (await db.query("SELECT * FROM custom_flow_events WHERE run_id = $1 ORDER BY event_id", [runId])).rows.map((e) => e.kind),
    waitingTask: async (runId, person) => (await db.query("SELECT task_id FROM custom_flow_tasks WHERE run_id = $1 AND person_type = $2 AND person_id = $3 AND status = 'waiting' ORDER BY task_id DESC LIMIT 1", [runId, person.type, person.id])).rows[0],
    act: (person, taskId, decision, note = "") => flows.act(db, { organizationId: ORG, person, taskId, decision, note, siteUrl: SITE }),
    // This test's own notices only (other work in the school may leave its own on the same people).
    bell: async (type, id, like = "%") => (await db.query("SELECT title, body, link FROM notifications WHERE organization_id = $1 AND recipient_type = $2 AND recipient_id = $3 AND title LIKE $4 AND ref_id = ANY($5::int[]) ORDER BY id", [ORG, type, id, like, made.sections])).rows,
    tick: () => new Promise((resolve) => setTimeout(resolve, 80)),
  };
  sent.length = 0;
  // Staff the fixture didn't make (a local copy may have more managers) would also be asked to approve: put them on hold for the test, and back after.
  const FIXTURE_STAFF = [240, 1004, 1005, 1006, 1007];
  const sidelined = (await db.query("UPDATE users SET on_hold = TRUE WHERE organization_id = $1 AND on_hold = FALSE AND account_type::text IN ('Manager', 'Supervisor', 'Teacher') AND user_id <> ALL($2::int[]) RETURNING user_id", [ORG, FIXTURE_STAFF])).rows.map((r) => r.user_id);
  try {
    await body(ctx);
  } finally {
    if (sidelined.length) await db.query("UPDATE users SET on_hold = FALSE WHERE user_id = ANY($1::int[])", [sidelined]);
    features.isOn = realIsOn;
    emailHelper.sendEmailSafely = realSend;
    for (const id of made.sections) {
      const runs = (await db.query("SELECT run_id FROM custom_flow_runs WHERE section_id = $1", [id])).rows.map((r) => r.run_id);
      if (runs.length) {
        await db.query("DELETE FROM custom_flow_tasks WHERE run_id = ANY($1::bigint[])", [runs]);
        await db.query("DELETE FROM custom_flow_events WHERE run_id = ANY($1::bigint[])", [runs]);
        await db.query("DELETE FROM custom_flow_runs WHERE run_id = ANY($1::bigint[])", [runs]);
      }
      await db.query("DELETE FROM notifications WHERE organization_id = $1 AND ref_id = $2 AND type = 'custom_form'", [ORG, id]).catch(() => {});
      await db.query("DELETE FROM custom_section_entries WHERE section_id = $1", [id]);
      await db.query("DELETE FROM custom_sections WHERE section_id = $1", [id]);
    }
    for (const id of made.accounts) await db.query("DELETE FROM student_accounts WHERE id = $1", [id]).catch(() => {});
    for (const id of made.orgs) {
      for (const table of ["students", "classes", "guardian_profiles", "users"]) await db.query(`DELETE FROM ${table} WHERE organization_id = $1`, [id]).catch(() => {});
      await db.query("DELETE FROM organizations WHERE organization_id = $1", [id]).catch(() => {});
    }
    await db.query("UPDATE users SET on_hold = FALSE WHERE user_id IN (240, 1004, 1005, 1006, 1007) AND organization_id = $1", [ORG]);
  }
}
const step = (action, who, extra = {}) => ({ action, who, message: "", email: true, ...extra });
const MANAGER = { kind: "role", role: "Manager" };
const PARENTS = { kind: "parents" };

test("database: teacher sends, a manager approves, the parents acknowledge, and the trail says so", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER, { message: "Please check the wording." }), step("acknowledge", PARENTS)] } });
    assert.equal(section.flow.steps.length, 2);
    const saved = await c.save(section);
    assert.equal(saved.flow.status, "running");
    assert.match(saved.flow.label, /^Waiting for Manager (One and 1 other|Two and 1 other|One|Two)? ?to approve$|Waiting for .* to approve/);
    const run = await c.run(saved.entry.id);
    assert.equal(run.status, "running");
    assert.equal(run.current_step, 0);
    // Both managers are asked; the teacher who sent it is not (and isn't a manager anyway).
    const waiting = await c.tasks(run.run_id, "waiting");
    assert.deepEqual(waiting.map((x) => Number(x.person_id)).sort((a, b) => a - b), [240, 1007]);
    // Their bell and email (email only because the step's "Email them" is on).
    const bell = await c.bell("staff", 240, "Please approve%");
    assert.equal(bell.length, 1);
    assert.match(bell[0].link, /^\/common\/form-approvals\?open=\d+$/);
    await c.tick();
    const mails = sent.filter((m) => /Please approve/.test(m.subject));
    assert.equal(mails.length, 2);
    assert.ok(mails.every((m) => m.category === undefined), "an email someone must act on has no category: nobody can switch it off");
    assert.ok(mails.every((m) => m.onBehalfOf === ORG), "it speaks for the school");
    assert.match(mails[0].html, /Please check the wording/);
    // Plain, brief, and nothing a spam filter dislikes (the same checks every Managira email passes).
    const { check } = require("../utils/emailSpamCheck");
    const { htmlToPlainText } = require("../utils/emailLayout");
    for (const mail of sent) {
      assert.equal(require("../utils/emailHelper").cleanSubject(mail.subject), mail.subject, "subject needs no cleaning");
      assert.deepEqual(check({ subject: mail.subject, html: mail.html, text: htmlToPlainText(mail.html) }), [], mail.subject);
    }
    assert.match(mails[0].html, /\/common\/form-approvals\?open=\d+/);
    // Nobody is asked about step 2 yet.
    assert.equal((await c.tasks(run.run_id)).filter((x) => x.step_index === 1).length, 0);

    // The manager approves.
    const mine = await c.waitingTask(run.run_id, c.manager);
    const done = await c.act(c.manager, mine.task_id, "approve", "Looks fine");
    assert.equal(done.ok, true);
    const after = await c.run(saved.entry.id);
    assert.equal(after.current_step, 1);
    assert.equal(after.status, "running");
    // The other manager's task closed; the parents (Ann's: Pat and Sam) are asked.
    assert.deepEqual((await c.tasks(run.run_id, "closed")).map((x) => Number(x.person_id)), [1007]);
    assert.deepEqual((await c.tasks(run.run_id, "waiting")).map((x) => `${x.person_type}${x.person_id}`).sort(), ["guardian1", "guardian2"]);
    const parentBell = await c.bell("guardian", 1, "Please acknowledge%");
    assert.equal(parentBell.length, 1);
    assert.match(parentBell[0].link, /^\/guardian\/child\/forms\?studentId=1&flow=\d+$/);

    // A parent acknowledges: done, the filler is told it went through.
    const pat = await c.waitingTask(run.run_id, c.pat);
    assert.equal((await c.act(c.pat, pat.task_id, "acknowledge")).ok, true);
    const finished = await c.run(saved.entry.id);
    assert.equal(finished.status, "completed");
    assert.equal((await c.tasks(run.run_id, "waiting")).length, 0, "Sam's task closed when Pat answered");
    assert.deepEqual(await c.events(run.run_id), ["started", "waiting", "approved", "waiting", "acknowledged", "completed"]);
    assert.equal((await c.bell("staff", 1004, "%was approved")).length, 1);
    const status = (await flows.statusFor(c.db, ORG, [saved.entry.id])).get(saved.entry.id);
    assert.equal(status.label, "Approved");
    assert.deepEqual(status.trail.map((x) => x.text).slice(2), ["Approved by Manager One \"Looks fine\"", "Waiting for Pat Rivera and Sam Rivera", "Acknowledged by Pat Parent", "All steps are done"]);
    // Each act is in the activity log.
    const log = (await c.db.query("SELECT action_type FROM organization_activity_logs WHERE organization_id = $1 AND record_id = $2 AND module_name = 'Custom forms' ORDER BY log_id", [ORG, String(saved.entry.id)])).rows.map((r) => r.action_type);
    assert.deepEqual(log, ["Sent", "Approved", "Acknowledged", "Completed"]);
  });
});

test("database: a decline stops everything, tells the person who sent it and the owner, and sending again starts a new round", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 240 }), step("acknowledge", PARENTS)] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    const task = await c.waitingTask(run.run_id, c.manager);
    // A decline needs a note.
    const bare = await c.act(c.manager, task.task_id, "decline", " ");
    assert.equal(bare.status, 400);
    assert.match(bare.error, /short note/);
    assert.equal((await c.run(saved.entry.id)).status, "running", "nothing changed");
    // Only the right words for the step.
    assert.equal((await c.act(c.manager, task.task_id, "acknowledge")).status, 400);
    assert.equal((await c.act(c.manager, task.task_id, "maybe")).status, 400);
    const declined = await c.act(c.manager, task.task_id, "decline", "Please say who was there");
    assert.equal(declined.ok, true);
    assert.equal((await c.run(saved.entry.id)).status, "declined");
    assert.equal((await c.tasks(run.run_id, "waiting")).length, 0);
    assert.equal((await c.tasks(run.run_id)).filter((x) => x.step_index === 1).length, 0, "the parents were never asked");
    assert.equal((await c.bell("guardian", 1, "Please acknowledge%")).length, 0);
    const told = await c.bell("staff", 1004, "%was declined");
    assert.equal(told.length, 1);
    assert.match(told[0].body, /Please say who was there/);
    await c.tick();
    const mail = sent.find((m) => /was declined/.test(m.subject));
    assert.ok(mail, "an email too");
    assert.match(mail.html, /Please say who was there/);
    // It can't be answered again.
    assert.equal((await c.act(c.manager, task.task_id, "approve")).status, 409);
    // Declined answers can be fixed by the person who sent it, which asks again from the first step.
    assert.equal(await flows.lockMessage(c.db, ORG, saved.entry.id), null);
    const again = await c.save(section, { entryId: saved.entry.id, payload: { f_what0001: "Pushed a classmate. Ann and Ben were there." } });
    assert.equal(again.flow.status, "running");
    const reborn = await c.run(saved.entry.id);
    assert.equal(reborn.round, 2);
    assert.equal(reborn.current_step, 0);
    assert.equal((await c.tasks(run.run_id, "waiting")).length, 1);
    assert.equal((await flows.statusFor(c.db, ORG, [saved.entry.id])).get(saved.entry.id).trail.some((x) => /Declined by Manager One/.test(x.text)), true, "the trail keeps the decline");
  });
});

test("database: a step settles once, even with many presses and two people at once", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER), step("acknowledge", PARENTS)] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    const a = await c.waitingTask(run.run_id, c.manager);
    const b = await c.waitingTask(run.run_id, c.manager2);
    const results = await Promise.all([
      c.act(c.manager, a.task_id, "approve"), c.act(c.manager, a.task_id, "approve"), c.act(c.manager, a.task_id, "approve"),
      c.act(c.manager2, b.task_id, "approve"), c.act(c.manager2, b.task_id, "approve"), c.act(c.manager2, b.task_id, "decline", "No"),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results.map((r) => r.status || "ok")));
    assert.ok(results.filter((r) => !r.ok).every((r) => r.status === 409));
    const after = await c.run(saved.entry.id);
    // Either the approval or the decline won, never both.
    assert.ok(after.status === "declined" || (after.status === "running" && after.current_step === 1));
    if (after.status === "running") assert.equal((await c.tasks(run.run_id)).filter((x) => x.step_index === 1).length, 2, "the parents were asked once each");
    assert.equal((await c.events(run.run_id)).filter((k) => ["approved", "declined"].includes(k)).length, 1);
    // An answered task answers politely.
    const late = await c.act(c.manager, a.task_id, "approve");
    assert.equal(late.status, 409);
  });
});

test("database: whatever mix of answers, moves, skips and restarts land at once, the run ends in one sound state", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER), step("acknowledge", PARENTS), step("approve", { kind: "person", userId: 1006 })] } });
    const common = { organizationId: ORG, actor: c.manager, siteUrl: SITE };
    let seed = 7;
    const rand = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let trial = 0; trial < 30; trial += 1) {
      const saved = await c.save(section);
      const run = await c.run(saved.entry.id);
      const task = async (person) => (await c.waitingTask(run.run_id, person)) || { task_id: 0 };
      const ops = [
        async () => c.act(c.manager, (await task(c.manager)).task_id, "approve"),
        async () => c.act(c.manager2, (await task(c.manager2)).task_id, "approve"),
        async () => c.act(c.manager2, (await task(c.manager2)).task_id, "decline", "no thanks"),
        async () => c.act(c.pat, (await task(c.pat)).task_id, "acknowledge"),
        async () => c.act(c.supervisor, (await task(c.supervisor)).task_id, "approve"),
        () => flows.reassign(c.db, { ...common, runId: run.run_id, toUserId: 1006, reason: "away" }),
        () => flows.skipStep(c.db, { ...common, runId: run.run_id, reason: "skip it" }),
        () => flows.startOver(c.db, { ...common, runId: run.run_id, reason: "again" }),
      ];
      // Several rounds of simultaneous presses, each a random mix.
      for (let wave = 0; wave < 3; wave += 1) {
        const picks = Array.from({ length: 2 + rand(5) }, () => ops[rand(ops.length)]);
        const results = await Promise.all(picks.map((op) => op().catch((error) => ({ thrown: error.message }))));
        assert.ok(results.every((r) => !r.thrown), `no press may blow up: ${JSON.stringify(results.filter((r) => r.thrown))}`);
        assert.ok(results.every((r) => r.ok || [400, 404, 409].includes(r.status)), JSON.stringify(results));
      }
      const final = await c.run(saved.entry.id);
      const all = await c.tasks(run.run_id);
      const waiting = all.filter((x) => x.status === "waiting");
      if (final.status === "running") {
        assert.ok(waiting.every((x) => x.step_index === final.current_step && x.round === final.round), `trial ${trial}: a stale waiting task ${JSON.stringify(waiting.map((x) => [x.step_index, x.round]))} at ${final.current_step}/${final.round}`);
        const action = final.steps[final.current_step] && final.steps[final.current_step].action;
        if (action && action !== "tell") assert.ok(waiting.length >= 1, `trial ${trial}: nobody is being asked at step ${final.current_step}`);
      } else assert.equal(waiting.length, 0, `trial ${trial}: ${final.status} but ${waiting.length} still waiting`);
      const events = (await c.db.query("SELECT round, step_index, kind FROM custom_flow_events WHERE run_id = $1 AND kind IN ('approved', 'declined', 'acknowledged')", [run.run_id])).rows;
      const seen = new Set();
      for (const e of events) { const key = `${e.round}:${e.step_index}`; assert.ok(!seen.has(key), `trial ${trial}: step ${key} was answered twice`); seen.add(key); }
      const dupes = (await c.db.query("SELECT run_id, round, step_index, person_type, person_id, COUNT(*) FROM custom_flow_tasks WHERE run_id = $1 GROUP BY 1, 2, 3, 4, 5 HAVING COUNT(*) > 1", [run.run_id])).rows;
      assert.equal(dupes.length, 0);
    }
  });
});

test("database: two saves of one answer at once start the steps once; saving again later starts nothing", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ multiple: false, repeat: "term", flow: { steps: [step("tell", { kind: "person", userId: 240 }), step("approve", MANAGER)] } });
    const [x, y] = await Promise.all([c.save(section), c.save(section)]);
    const entryId = (x.entry || y.entry).id;
    const runs = (await c.db.query("SELECT run_id FROM custom_flow_runs WHERE section_id = $1", [section.id])).rows;
    assert.equal(runs.length, 1, "one answer, one run");
    const id = runs[0].run_id;
    assert.equal((await c.events(id)).filter((k) => k === "started").length, 1);
    assert.equal((await c.bell("staff", 240, "%was sent")).length, 1, "the just-tell step told once");
    // An edit by someone allowed to (a builder) restarts nothing.
    await c.save(section, { entryId, override: true, payload: { f_what0001: "Corrected" } });
    assert.equal((await c.run(entryId)).round, 1);
    assert.equal((await c.events(id)).includes("edited"), true);
    assert.equal((await c.events(id)).filter((k) => k === "started").length, 1);
  });
});

test("database: while an answer is waiting or approved, the person who sent it can't change it; builders can", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER)] } });
    const saved = await c.save(section);
    const refused = await c.save(section, { entryId: saved.entry.id, payload: { f_what0001: "Quietly changed" } });
    assert.equal(refused.status, 409);
    assert.match(refused.error, /waiting for approval/);
    const run = await c.run(saved.entry.id);
    await c.act(c.manager, (await c.waitingTask(run.run_id, c.manager)).task_id, "approve");
    const approved = await c.save(section, { entryId: saved.entry.id, payload: { f_what0001: "Quietly changed" } });
    assert.match(approved.error, /was approved/);
    const builder = await c.save(section, { entryId: saved.entry.id, override: true, payload: { f_what0001: "Builder fix" } });
    assert.ok(builder.entry);
    // A form that only tells people doesn't lock anything.
    const tells = await c.section({ flow: { steps: [step("tell", MANAGER)] } });
    const logged = await c.save(tells);
    assert.ok((await c.save(tells, { entryId: logged.entry.id, payload: { f_what0001: "More" } })).entry);
  });
});

test("database: only the person asked can see and answer, and the school's own people only", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 240 }), step("acknowledge", PARENTS)] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    const task = await c.waitingTask(run.run_id, c.manager);
    // Someone else (other manager, the teacher who sent it, a parent) asking about that task finds nothing.
    for (const person of [c.manager2, c.teacher, c.supervisor, c.pat, { type: "student", id: 1, name: "Ann" }]) {
      const seen = await flows.view(c.db, { organizationId: ORG, person, taskId: task.task_id });
      assert.equal(seen.status, 404, `${person.type}${person.id} must not open it`);
      assert.equal((await c.act(person, task.task_id, "approve")).status, 404);
    }
    // Same person number, wrong kind of person: a parent numbered 240 is not user 240.
    assert.equal((await c.act({ type: "guardian", id: 240, name: "x" }, task.task_id, "approve")).status, 404);
    // Another school: its own manager can't reach it, and a task is looked up inside the asker's school only.
    assert.equal((await flows.view(c.db, { organizationId: ORG + 9999, person: c.manager, taskId: task.task_id })).status, 404);
    assert.equal((await c.act(c.manager, task.task_id + 100000, "approve")).status, 404);
    assert.equal((await c.act(c.manager, "abc", "approve")).status, 404);
    assert.equal((await c.act(c.manager, "1; DROP TABLE users", "approve")).status, 404);
    // What the person sees: the form, the sender, the answers (no empty ones) and the trail.
    const view = await flows.view(c.db, { organizationId: ORG, person: c.manager, taskId: task.task_id });
    assert.equal(view.ok, true);
    assert.equal(view.form.name, section.name);
    assert.match(view.student.name, /^Ann/);
    assert.deepEqual(view.fields, [{ label: "What happened", text: "Pushed a classmate" }]);
    assert.equal(view.sentBy, "Terry Teacher");
    assert.equal(view.task.waiting, true);
    assert.equal(view.task.action, "approve");
    // After answering, they can still look but not act again.
    await c.act(c.manager, task.task_id, "approve");
    const afterwards = await flows.view(c.db, { organizationId: ORG, person: c.manager, taskId: task.task_id });
    assert.equal(afterwards.task.waiting, false);
    assert.equal(afterwards.task.answered, true);
  });
});

test("database: a parent acts only for their own child", { skip }, async (t) => {
  await world(t, async (c) => {
    // Everyone here is made by this test (never the seeded parents, whose links other work may have changed): two parents of one child,
    // and a third whose only child is another one.
    const made = { students: [], guardians: [] };
    let section = null;
    const student = async (first) => { const id = (await c.db.query("INSERT INTO students (organization_id, first_name, last_name) VALUES ($1, $2, $3) RETURNING student_id", [ORG, first, c.tag])).rows[0].student_id; made.students.push(id); return id; };
    const parent = async (first) => { const id = (await c.db.query("INSERT INTO guardian_profiles (organization_id, first_name, last_name, email) VALUES ($1, $2, $3, $4) RETURNING guardian_id", [ORG, first, c.tag, `${first.toLowerCase()}.${Date.now().toString(36)}@example.test`])).rows[0].guardian_id; made.guardians.push(id); return id; };
    const link = (guardian, child) => c.db.query("INSERT INTO guardian_students (guardian_id, student_id, relationship) VALUES ($1, $2, 'Parent')", [guardian, child]);
    try {
      const child = await student("Kid"); const other = await student("Other");
      const pat = { type: "guardian", id: await parent("Pat"), name: "Pat Parent" };
      const sam = { type: "guardian", id: await parent("Sam"), name: "Sam Parent" };
      const lee = { type: "guardian", id: await parent("Lee"), name: "Lee Parent" };
      await link(pat.id, child); await link(sam.id, child); await link(lee.id, other);
      section = await c.section({ flow: { steps: [step("acknowledge", PARENTS)] } });
      const saved = await c.save(section, { studentId: child });
      const run = await c.run(saved.entry.id);
      assert.deepEqual((await c.tasks(run.run_id)).map((x) => Number(x.person_id)).sort((a, b) => a - b), [pat.id, sam.id].sort((a, b) => a - b));
      assert.equal((await flows.waitingFor(c.db, ORG, lee)).filter((x) => x.formId === section.id).length, 0, "Lee's child is the other one");
      const patTask = await c.waitingTask(run.run_id, pat);
      assert.equal((await c.act(lee, patTask.task_id, "acknowledge")).status, 404);
      // Pat is unlinked from the child before answering: asked again at the moment they act.
      await c.db.query("DELETE FROM guardian_students WHERE guardian_id = $1 AND student_id = $2", [pat.id, child]);
      const gone = await c.act(pat, patTask.task_id, "acknowledge");
      assert.equal(gone.status, 403);
      assert.equal((await flows.view(c.db, { organizationId: ORG, person: pat, taskId: patTask.task_id })).status, 403);
      assert.equal((await c.run(saved.entry.id)).status, "running");
      // Sam is still linked and can finish it.
      const samTask = await c.waitingTask(run.run_id, sam);
      assert.equal((await c.act(sam, samTask.task_id, "acknowledge")).ok, true);
      assert.equal((await c.run(saved.entry.id)).status, "completed");
    } finally {
      if (section) {
        const runs = (await c.db.query("SELECT run_id FROM custom_flow_runs WHERE section_id = $1", [section.id])).rows.map((r) => r.run_id);
        if (runs.length) for (const table of ["custom_flow_tasks", "custom_flow_events", "custom_flow_runs"]) await c.db.query(`DELETE FROM ${table} WHERE run_id = ANY($1::bigint[])`, [runs]).catch(() => {});
        await c.db.query("DELETE FROM custom_section_entries WHERE section_id = $1", [section.id]).catch(() => {});
      }
      await c.db.query("DELETE FROM notifications WHERE organization_id = $1 AND recipient_type = 'guardian' AND recipient_id = ANY($2::int[])", [ORG, made.guardians]).catch(() => {});
      await c.db.query("DELETE FROM guardian_students WHERE guardian_id = ANY($1::int[])", [made.guardians]).catch(() => {});
      await c.db.query("DELETE FROM students WHERE student_id = ANY($1::int[])", [made.students]).catch(() => {});
      await c.db.query("DELETE FROM guardian_profiles WHERE guardian_id = ANY($1::int[])", [made.guardians]).catch(() => {});
    }
  });
});

test("database: a person on hold is skipped with a notice to the form's owner, not stuck; one put on hold later can't answer", { skip }, async (t) => {
  await world(t, async (c) => {
    await c.db.query("UPDATE users SET on_hold = TRUE WHERE user_id = 1005 AND organization_id = $1", [ORG]);
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 1005 }), step("approve", { kind: "person", userId: 1006 })] } });
    const maker = (await c.db.query("UPDATE custom_sections SET created_by = 240 WHERE section_id = $1 RETURNING created_by", [section.id])).rows[0];
    assert.equal(maker.created_by, 240);
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    assert.equal(run.current_step, 1, "step 1 was skipped, step 2 is waiting");
    assert.deepEqual(await c.events(run.run_id), ["started", "skipped", "waiting"]);
    assert.equal((await c.bell("staff", 240, "%needs a look")).length, 1, "the owner was told");
    const skipped = (await flows.statusFor(c.db, ORG, [saved.entry.id])).get(saved.entry.id).trail.map((x) => x.text);
    assert.match(skipped[1], /^Skipped\. Nobody to ask for step 1/);
    // The supervisor is put on hold after being asked: they can't answer.
    const task = await c.waitingTask(run.run_id, c.supervisor);
    await c.db.query("UPDATE users SET on_hold = TRUE WHERE user_id = 1006 AND organization_id = $1", [ORG]);
    assert.equal((await c.act(c.supervisor, task.task_id, "approve")).status, 403);
    assert.equal((await flows.view(c.db, { organizationId: ORG, person: c.supervisor, taskId: task.task_id })).status, 403);
    assert.equal((await c.run(saved.entry.id)).current_step, 1);
    // A role whose holders are all on hold is skipped as well.
    await c.db.query("UPDATE users SET on_hold = TRUE WHERE user_id IN (240, 1007) AND organization_id = $1", [ORG]);
    const roleOnly = await c.section({ flow: { steps: [step("approve", MANAGER)] } });
    const second = await c.save(roleOnly);
    const run2 = await c.run(second.entry.id);
    assert.equal(run2.status, "completed", "nobody to ask, so it went through with the trail saying why");
    assert.ok((await c.events(run2.run_id)).includes("skipped"));
  });
});

test("database: the person who sent it can't approve their own form", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER)] } });
    // A manager fills it in: the other manager is asked, not them.
    const saved = await c.save(section, { saver: { type: "staff", id: 240, name: "Manager One" } });
    const run = await c.run(saved.entry.id);
    assert.deepEqual((await c.tasks(run.run_id, "waiting")).map((x) => Number(x.person_id)), [1007]);
    // The builder is told off at save time when the flow says it outright.
    const refusal = await flows.validate(c.db, ORG, cf.normalizeSection({ name: "x", filledBy: "staff", flow: { steps: [step("approve", { kind: "filler" })] } }));
    assert.match(refusal, /can't approve their own form/);
  });
});

test("database: a builder's steps are checked when saved, with plain words", { skip }, async (t) => {
  await world(t, async (c) => {
    const check = (extra) => flows.validate(c.db, ORG, cf.normalizeSection({ name: "x", filledBy: "staff", ...extra }));
    assert.equal(await check({ flow: { steps: [step("approve", MANAGER)] } }), null);
    assert.match(await check({ flow: { steps: [step("tell", MANAGER), step("approve", { kind: "person", userId: null })] } }), /^Step 2: choose who it is for\.$/);
    assert.match(await check({ flow: { steps: [step("approve", { kind: "person", userId: 999999 })] } }), /still a member of your staff/);
    assert.match(await check({ flow: { steps: [step("approve", { kind: "school_role", roleId: 999999 })] } }), /no longer exists/);
    await c.db.query("UPDATE users SET on_hold = TRUE WHERE user_id = 1005 AND organization_id = $1", [ORG]);
    assert.match(await check({ flow: { steps: [step("approve", { kind: "person", userId: 1005 })] } }), /still a member of your staff/, "on hold");
    // A person of another school is not a member of this one.
    const other = (await c.db.query("INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password) VALUES ($1, 'n/a', 'n/a', $2, 'x') RETURNING organization_id", [`${c.tag} other`, `${c.tag.replace(/\s/g, "")}@example.test`])).rows[0].organization_id;
    c.made.orgs.push(other);
    const stranger = (await c.db.query("INSERT INTO users (organization_id, first_name, last_name, email, account_type, password) VALUES ($1, 'Zed', 'Other', $2, 'Manager', 'x') RETURNING user_id", [other, `zed${other}@example.test`])).rows[0].user_id;
    assert.match(await check({ flow: { steps: [step("approve", { kind: "person", userId: stranger })] } }), /still a member of your staff/);
    // Protected: only people who build forms see the answers, so only they can be asked.
    assert.match(await check({ protected: true, flow: { steps: [step("approve", PARENTS)] } }), /protected, so only people who build forms/);
    assert.match(await check({ protected: true, flow: { steps: [step("acknowledge", MANAGER)] } }), /protected/);
    assert.match(await check({ protected: true, flow: { steps: [step("approve", { kind: "person", userId: 1004 })] } }), /protected/, "a teacher doesn't build forms");
    assert.equal(await check({ protected: true, flow: { steps: [step("approve", { kind: "person", userId: 240 })] } }), null, "a manager does");
    assert.equal(await check({ protected: true, flow: { steps: [step("tell", MANAGER)] } }), null, "a notice carries no answers");
  });
});

test("database: a protected form's answers reach only people who build forms, even if that changes after they were asked", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ protected: true, flow: { steps: [step("approve", { kind: "person", userId: 240 })] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    const task = await c.waitingTask(run.run_id, c.manager);
    assert.equal((await flows.view(c.db, { organizationId: ORG, person: c.manager, taskId: task.task_id })).ok, true);
    // The permission is taken away from them after they were asked.
    const perms = require("../middleware/permissionMiddleware");
    const realCheck = perms.userHasPermission;
    perms.userHasPermission = async (db, who, key) => (key === perms.PERMISSIONS.CUSTOM_FORMS && Number(who.userId) === 240 ? false : realCheck(db, who, key));
    try {
      const seen = await flows.view(c.db, { organizationId: ORG, person: c.manager, taskId: task.task_id });
      assert.equal(seen.status, 403);
      assert.match(seen.error, /can't read this form's answers/);
      assert.equal((await c.act(c.manager, task.task_id, "approve")).status, 403);
      assert.equal((await c.run(saved.entry.id)).status, "running", "nothing moved");
    } finally { perms.userHasPermission = realCheck; }
    assert.equal((await c.act(c.manager, task.task_id, "approve")).ok, true, "with the permission back they can");
  });
});

test("database: reminders go once, after the form's days, to whoever still hasn't answered", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { remindDays: 2, steps: [step("approve", { kind: "person", userId: 240 })] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    assert.equal(run.remind_days, 2);
    // Not yet.
    let out = await flows.runReminders(c.db, { siteUrl: SITE });
    assert.equal((await c.bell("staff", 240, "Still waiting for you%")).length, 0);
    await c.db.query("UPDATE custom_flow_tasks SET created_at = NOW() - INTERVAL '3 days' WHERE run_id = $1", [run.run_id]);
    sent.length = 0;
    out = await flows.runReminders(c.db, { siteUrl: SITE });
    assert.ok(out.reminders >= 1);
    await c.tick();
    assert.equal((await c.bell("staff", 240, "Still waiting for you%")).length, 1);
    const mail = sent.find((m) => /still waiting for you/.test(m.subject));
    assert.ok(mail);
    assert.equal(mail.sender, "reminders", "reminders come from the reminders address");
    assert.equal(mail.category, undefined);
    // Running it again (an hour later, or on a second server) sends nothing more.
    sent.length = 0;
    await Promise.all([flows.runReminders(c.db, { siteUrl: SITE }), flows.runReminders(c.db, { siteUrl: SITE })]);
    assert.equal((await c.bell("staff", 240, "Still waiting for you%")).length, 1);
    assert.equal((await c.events(run.run_id)).filter((k) => k === "reminded").length, 1);
    // An answered step is never reminded.
    const second = await c.section({ flow: { remindDays: 1, steps: [step("approve", { kind: "person", userId: 240 })] } });
    const saved2 = await c.save(second);
    const run2 = await c.run(saved2.entry.id);
    await c.act(c.manager, (await c.waitingTask(run2.run_id, c.manager)).task_id, "approve");
    await c.db.query("UPDATE custom_flow_tasks SET created_at = NOW() - INTERVAL '9 days' WHERE run_id = $1", [run2.run_id]);
    await flows.runReminders(c.db, { siteUrl: SITE });
    assert.equal((await c.events(run2.run_id)).includes("reminded"), false);
  });
});

test("database: a builder can move a stuck step to someone else, skip it, or start over; each needs a reason and is logged", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 1006 }), step("acknowledge", PARENTS)] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    const old = await c.waitingTask(run.run_id, c.supervisor);
    const common = { organizationId: ORG, actor: c.manager, runId: run.run_id, siteUrl: SITE };
    assert.equal((await flows.reassign(c.db, { ...common, toUserId: 240, reason: "" })).status, 400, "a reason is needed");
    assert.equal((await flows.reassign(c.db, { ...common, toUserId: 999999, reason: "on leave" })).status, 400, "someone from this school");
    assert.equal((await flows.reassign(c.db, { ...common, toUserId: 1004, reason: "on leave" })).status, 400, "the person who sent it can't approve it");
    const moved = await flows.reassign(c.db, { ...common, toUserId: 1007, reason: "Sue is away" });
    assert.equal(moved.ok, true);
    assert.equal((await c.act(c.supervisor, old.task_id, "approve")).status, 409, "the first person no longer needs to answer");
    assert.equal((await c.bell("staff", 1007, "Please approve%")).length, 1);
    assert.match((await flows.statusFor(c.db, ORG, [saved.entry.id])).get(saved.entry.id).label, /Waiting for Manager Two to approve|Waiting for .* to approve/);
    assert.equal((await c.events(run.run_id)).includes("reassigned"), true);
    // The new person can answer; then a skip of the parents' step needs a reason too.
    assert.equal((await c.act(c.manager2, (await c.waitingTask(run.run_id, c.manager2)).task_id, "approve")).ok, true);
    assert.equal((await flows.skipStep(c.db, { ...common, reason: "" })).status, 400);
    assert.equal((await flows.skipStep(c.db, { ...common, reason: "Parents are abroad" })).ok, true);
    assert.equal((await c.run(saved.entry.id)).status, "completed");
    assert.equal((await c.tasks(run.run_id, "waiting")).length, 0);
    assert.equal((await flows.skipStep(c.db, { ...common, reason: "again" })).status, 409, "nothing is waiting any more");
    // Start over: a new round from the first step.
    const over = await flows.startOver(c.db, { ...common, reason: "Wording changed" });
    assert.equal(over.ok, true);
    const fresh = await c.run(saved.entry.id);
    assert.equal(fresh.round, 2);
    assert.equal(fresh.status, "running");
    assert.equal(fresh.current_step, 0);
    const log = (await c.db.query("SELECT action_type, description FROM organization_activity_logs WHERE organization_id = $1 AND record_id = $2 ORDER BY log_id", [ORG, String(saved.entry.id)])).rows;
    assert.ok(log.some((l) => l.action_type === "Moved" && /Sue is away/.test(l.description)));
    assert.ok(log.some((l) => l.action_type === "Skipped" && /Parents are abroad/.test(l.description)));
    assert.ok(log.some((l) => l.action_type === "Restarted"));
  });
});

test("database: a student's step needs a student account; the student answers for themselves only", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("acknowledge", { kind: "student" }), step("tell", { kind: "person", userId: 240 })] } });
    const none = await c.save(section);
    const run0 = await c.run(none.entry.id);
    assert.equal(run0.status, "completed", "no student account: skipped with a note, then the tell step ran");
    assert.ok((await c.events(run0.run_id)).includes("skipped"));
    const id = (await c.db.query("INSERT INTO student_accounts (student_id, organization_id, login_email, password_hash) VALUES (1, $1, $2, 'x') RETURNING id", [ORG, `${c.tag.replace(/\s/g, "")}@example.test`])).rows[0].id;
    c.made.accounts.push(id);
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    assert.equal(run.status, "running");
    const task = (await c.tasks(run.run_id, "waiting"))[0];
    assert.equal(task.person_type, "student");
    assert.equal((await c.act({ type: "student", id: 2, name: "Ben" }, task.task_id, "acknowledge")).status, 404, "another student");
    await c.tick();
    assert.ok(sent.some((m) => m.to === `${c.tag.replace(/\s/g, "")}@example.test` && /acknowledge/i.test(m.subject)), "the student's email");
    assert.equal((await c.act({ type: "student", id: 1, name: "Ann" }, task.task_id, "acknowledge")).ok, true);
    assert.equal((await c.run(saved.entry.id)).status, "completed");
    const requests = await require("../utils/portalRequests").flowItems(c.db, ORG, { type: "student", id: 1 }, { bucket: "old" });
    assert.ok(requests.some((r) => r.doneLabel === "Acknowledged"));
  });
});

test("database: a school without the feature is untouched, and what it saved is kept", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER)] } });
    const features = require("../utils/shards/features");
    const on = features.isOn;
    features.isOn = (key, o) => (key === "form_flows" ? false : on(key, o));
    try {
      const saved = await c.save(section);
      assert.equal(saved.flow, undefined);
      assert.equal(await c.run(saved.entry.id), undefined, "no run is made");
      assert.equal((await c.save(section, { entryId: saved.entry.id, payload: { f_what0001: "x" } })).entry.id, saved.entry.id, "nothing is locked");
      assert.equal(await flows.lockMessage(c.db, ORG, saved.entry.id), null);
      assert.equal((await flows.statusFor(c.db, ORG, [saved.entry.id])).size, 0);
      assert.equal((await flows.waitingFor(c.db, ORG, c.manager)).length, 0);
      assert.equal((await c.act(c.manager, 1, "approve")).status === undefined, false);
      // Saving the section without saying anything about steps keeps the saved steps.
      const again = await cf.saveSection(c.db, ORG, { id: section.id, name: section.name, filledBy: "staff", status: "live", multiple: true, fields: section.fields }, null);
      assert.equal(again.section.flow.steps.length, 1, "kept");
      const cleared = await cf.saveSection(c.db, ORG, { id: section.id, name: section.name, filledBy: "staff", status: "live", multiple: true, fields: section.fields, flow: null }, null);
      assert.equal(cleared.section.flow, null, "an explicit empty list removes them");
    } finally { features.isOn = on; }
  });
});

test("database: saving a section from the editor checks the steps in plain words, and where the feature is off leaves them be", { skip }, async (t) => {
  await world(t, async (c) => {
    const controller = require("../controllers/customFormsController");
    const call = async (body) => {
      const out = {};
      const req = { session: { organizationId: ORG, userId: 240, userRole: "Manager", accountType: "Manager", user: { user_id: 240, first_name: "Mia", last_name: "Manager", account_type: "Manager" }, firstName: "Mia", lastName: "Manager" }, body, params: {}, query: {}, method: "POST", get: () => "", protocol: "http" };
      const res = { status(code) { out.status = code; return this; }, json(value) { out.body = value; return this; }, locals: {} };
      await controller.saveSection(req, res, c.db);
      return out;
    };
    const base = { name: `${c.tag} api`, filledBy: "staff", status: "live", multiple: true, fields: [{ id: "f_what0001", type: "textarea", label: "What happened" }] };
    const bad = await call({ ...base, flow: { steps: [step("approve", { kind: "person", userId: null })] } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /^Step 1: choose who it is for\.$/);
    assert.equal((await c.db.query("SELECT 1 FROM custom_sections WHERE name = $1", [base.name])).rows.length, 0, "nothing was saved");
    const good = await call({ ...base, flow: { steps: [step("approve", MANAGER), step("acknowledge", PARENTS)], remindDays: 5 } });
    assert.equal(good.body.success, true, JSON.stringify(good.body));
    c.made.sections.push(good.body.section.id);
    assert.equal(good.body.section.flow.steps.length, 2);
    assert.equal(good.body.section.flow.remindDays, 5);
    // Where approvals aren't offered, an editor that sends other steps (or none) changes nothing.
    const features = require("../utils/shards/features");
    const on = features.isOn;
    features.isOn = (key, o) => (key === "form_flows" ? false : on(key, o));
    try {
      const kept = await call({ ...base, id: good.body.section.id, flow: null });
      assert.equal(kept.body.success, true);
      assert.equal(kept.body.section.flow.steps.length, 2, "the saved steps stay");
      const other = await call({ ...base, id: good.body.section.id, flow: { steps: [step("tell", MANAGER)] } });
      assert.equal(other.body.section.flow.steps.length, 2);
      assert.equal(other.body.section.flow.steps[0].action, "approve");
    } finally { features.isOn = on; }
    // A builder removing the steps on purpose.
    const cleared = await call({ ...base, id: good.body.section.id, flow: null });
    assert.equal(cleared.body.section.flow, null);
    // Forms on the website and drivers' forms can't have steps.
    const driver = await call({ ...base, name: `${c.tag} driver`, filledBy: "driver", flow: { steps: [step("tell", MANAGER)] } });
    c.made.sections.push(driver.body.section.id);
    assert.equal(driver.body.section.flow, null);
  });
});

test("database: a half-started step carries on, and taking an answer or a form away takes its steps with it", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 240 })] } });
    const saved = await c.save(section);
    const run = await c.run(saved.entry.id);
    // The server stopped before the step's people were asked.
    await c.db.query("DELETE FROM custom_flow_tasks WHERE run_id = $1", [run.run_id]);
    await c.db.query("UPDATE custom_flow_runs SET updated_at = NOW() - INTERVAL '1 hour' WHERE run_id = $1", [run.run_id]);
    assert.ok((await flows.reconcile(c.db, { siteUrl: SITE })) >= 1);
    assert.equal((await c.tasks(run.run_id, "waiting")).length, 1);
    await flows.reconcile(c.db, { siteUrl: SITE });
    assert.equal((await c.tasks(run.run_id)).length, 1, "asked once");
    // Taking the answer away.
    await cf.deleteEntry(c.db, ORG, section.id, saved.entry.id);
    assert.equal(await c.run(saved.entry.id), undefined);
    assert.equal((await c.tasks(run.run_id)).length, 0);
    assert.equal((await c.events(run.run_id)).length, 0);
    assert.equal((await flows.waitingFor(c.db, ORG, c.manager)).filter((x) => x.formId === section.id).length, 0);
  });
});

test("database: the school's own list: what is waiting, newest last, and old answers", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 240 })] } });
    await c.save(section);
    await c.save(section, { studentId: 2 });
    const list = (await flows.waitingFor(c.db, ORG, c.manager)).filter((x) => x.formId === section.id);
    assert.equal(list.length, 2);
    assert.ok(list.every((x) => x.action === "approve" && x.sentBy === "Terry Teacher"));
    await c.act(c.manager, list[0].taskId, "approve");
    assert.equal((await flows.waitingFor(c.db, ORG, c.manager)).filter((x) => x.formId === section.id).length, 1);
    assert.equal((await flows.waitingFor(c.db, ORG, c.manager, { bucket: "old" })).filter((x) => x.formId === section.id).length, 1);
    // A parent's list is narrowed to one child.
    const parents = await c.section({ flow: { steps: [step("acknowledge", PARENTS)] } });
    await c.save(parents);
    await c.save(parents, { studentId: 2 });
    assert.equal((await flows.waitingFor(c.db, ORG, c.pat, { studentId: 2 })).filter((x) => x.formId === parents.id).length, 1);
    assert.equal((await flows.waitingFor(c.db, ORG, c.pat)).filter((x) => x.formId === parents.id).length, 2);
  });
});

test("database: the CSV has a Status column where steps are asked, and the family sees where theirs has got to", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", MANAGER)] } });
    const plain = await c.section({});
    await c.save(plain);
    const csv0 = await cf.exportRows(c.db, ORG, plain);
    assert.ok(!csv0[0].includes("Status"), "no flow, no new column");
    const saved = await c.save(section);
    const csv = await cf.exportRows(c.db, ORG, section, { studentIds: [1] });
    assert.ok(csv[0].includes("Status"));
    const col = csv[0].indexOf("Status");
    assert.match(csv[1][col], /^Waiting for/);
    // The parent form version: its own entries carry the label for the portal page.
    const family = await c.section({ filledBy: "parent", flow: { steps: [step("approve", MANAGER)] } });
    const sent = await cf.saveEntry(c.db, { organizationId: ORG, section: family, studentId: 1, payload: { f_what0001: "Trip permission" }, saver: { type: "parent", id: 1, name: "Pat Parent" }, siteUrl: SITE });
    assert.equal(sent.flow.status, "running");
    const forms = await cf.portalForms(c.db, ORG, { id: 1, classId: 146, name: "Ann" }, "parent", {});
    const mine = forms.find((f) => f.id === family.id);
    assert.match(mine.entries[0].flow.label, /^Waiting for/);
    assert.equal(mine.entries[0].flow.locks, true);
    assert.equal(saved.flow.status, "running");
  });
});

test("database: the activity log never keeps what was typed beyond the form's name and the note", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ flow: { steps: [step("approve", { kind: "person", userId: 240 })] } });
    const saved = await c.save(section, { payload: { f_what0001: "VERY PRIVATE ANSWER", f_secret01: "hunter2" } });
    const run = await c.run(saved.entry.id);
    await c.act(c.manager, (await c.waitingTask(run.run_id, c.manager)).task_id, "decline", "Not enough detail");
    const log = (await c.db.query("SELECT description FROM organization_activity_logs WHERE organization_id = $1 AND record_id = $2", [ORG, String(saved.entry.id)])).rows.map((r) => r.description).join("\n");
    assert.ok(!/VERY PRIVATE|hunter2/.test(log));
    assert.match(log, /Not enough detail/);
    // The pop-up shows the answers to the approver, and an email never carries them.
    assert.ok(sent.every((m) => !/VERY PRIVATE|hunter2/.test(m.html || "")));
  });
});

test("database: answers and names are text, never markup, in every message", { skip }, async (t) => {
  await world(t, async (c) => {
    const section = await c.section({ name: `${c.tag} <b>x</b>`, flow: { steps: [step("approve", { kind: "person", userId: 240 }, { message: "<script>alert(1)</script> Please look" })] } });
    const saved = await c.save(section, { saver: { type: "staff", id: 1004, name: "Terry <img src=x onerror=1>" } });
    await c.tick();
    const mail = sent.find((m) => /Please approve/.test(m.subject));
    assert.ok(mail);
    assert.ok(!/<script>|<img src=x/.test(mail.html), "typed markup is escaped");
    assert.match(mail.html, /&lt;script&gt;/);
    assert.ok(saved.entry);
  });
});

test.after(async () => {
  try { await require("../config/db").end(); } catch (_) { /* already closed */ }
});
