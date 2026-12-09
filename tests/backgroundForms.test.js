const test = require("node:test");
const assert = require("node:assert");
const backgroundForms = require("../middleware/backgroundForms");
const sendJobs = require("../utils/sendJobs");

function fake(headers = {}) {
  const stored = [];
  const out = {};
  const req = {
    get: (name) => headers[String(name).toLowerCase()],
    flash(type, ...rest) { if (!rest.length) return []; stored.push([type, rest[0]]); return undefined; },
  };
  const res = {
    status(code) { out.status = code; return res; },
    json(body) { out.body = body; return res; },
    redirect() { out.plainRedirect = true; },
    render() { out.plainRender = true; },
  };
  return { req, res, out, stored };
}

test("a request without the background header is left exactly as it was", () => {
  const { req, res, out } = fake();
  const redirect = res.redirect;
  backgroundForms(req, res, () => {});
  assert.strictEqual(res.redirect, redirect);
  res.redirect();
  assert.strictEqual(out.plainRedirect, true);
});

test("a background request answers a success redirect in JSON and keeps the success message for the next page", () => {
  const { req, res, out, stored } = fake({ "x-managira-background": "1" });
  backgroundForms(req, res, () => {});
  req.flash("success", "Added.");
  res.redirect("/common/students");
  assert.deepStrictEqual(out.body, { success: true, message: "Added.", redirect: "/common/students" });
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(stored, [["success", "Added."]]);
});

test("an error message is returned, not stored, and the status says it failed", () => {
  const { req, res, out, stored } = fake({ "x-managira-background": "1" });
  backgroundForms(req, res, () => {});
  req.flash("error", "That file is too large.");
  res.redirect(302, "/common/form");
  assert.strictEqual(out.status, 400);
  assert.strictEqual(out.body.success, false);
  assert.strictEqual(out.body.message, "That file is too large.");
  assert.strictEqual(out.body.redirect, "/common/form");
  assert.strictEqual(stored.length, 0);
});

test("a page drawn for a background request is reported as needing another look", () => {
  const { req, res, out } = fake({ "x-managira-background": "1" });
  backgroundForms(req, res, () => {});
  res.render("anything");
  assert.strictEqual(out.status, 422);
  assert.strictEqual(out.body.rendered, true);
});

test("a send job is seen only by the person and school that started it, and reports its progress", () => {
  const job = sendJobs.start({ organizationId: 7, userId: 9 });
  sendJobs.setTotal(job, 4);
  sendJobs.cardDone(job, 1);
  sendJobs.cardDone(job, 1);
  sendJobs.cardDone(job, 2);
  assert.strictEqual(sendJobs.get(job.id, { organizationId: 8, userId: 9 }), null);
  assert.strictEqual(sendJobs.get(job.id, { organizationId: 7, userId: 10 }), null);
  const view = sendJobs.view(sendJobs.get(job.id, { organizationId: 7, userId: 9 }));
  assert.strictEqual(view.state, "running");
  assert.strictEqual(view.made, 2);
  assert.strictEqual(view.total, 4);
  sendJobs.finish(job, { status: 200, body: { success: true, message: "ok" } });
  const done = sendJobs.view(job);
  assert.strictEqual(done.state, "done");
  assert.strictEqual(done.result.message, "ok");
});
