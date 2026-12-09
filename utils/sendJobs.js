"use strict";

// A report send for many students takes a while (every card is made, then every message goes out), far longer
// than a person should stare at a spinner or a request should stay open. A send that is not finished within a
// few seconds becomes a job: the page gets an id at once and asks for progress (cards made, then messages).
// Kept in memory only (one server): if the server restarts mid-send, the id is simply unknown afterwards and
// the page says so; what was already sent is in Report history.
const crypto = require("crypto");
const { BoundedMap } = require("./boundedMap");

const jobs = new BoundedMap(300, { keepUnderPressure: true });
const KEEP_MS = 60 * 60 * 1000;

function start({ organizationId, userId }) {
  const job = {
    id: crypto.randomBytes(9).toString("hex"),
    organizationId: Number(organizationId) || 0,
    userId: Number(userId) || 0,
    startedAt: Date.now(),
    finishedAt: null,
    stage: "preparing", // preparing → cards → sending → done
    total: 0,
    finished: new Set(),
    out: null,
  };
  jobs.set(job.id, job);
  return job;
}

// A card was made (or failed): counted once however many times its batch is tried.
function cardDone(job, studentId) {
  if (job && studentId != null) job.finished.add(Number(studentId));
}

function setTotal(job, total) {
  if (job) { job.total = Math.max(job.total, Number(total) || 0); job.stage = "cards"; }
}

function setStage(job, stage) {
  if (job) job.stage = stage;
}

function finish(job, out) {
  if (!job) return;
  job.out = out;
  job.stage = "done";
  job.finishedAt = Date.now();
}

// Only the person who started it, in their own school.
function get(id, { organizationId, userId }) {
  const job = jobs.get(String(id || ""));
  if (!job) return null;
  if (job.organizationId !== Number(organizationId) || job.userId !== Number(userId)) return null;
  if (job.finishedAt && Date.now() - job.finishedAt > KEEP_MS) { jobs.delete(job.id); return null; }
  return job;
}

function view(job) {
  const done = job.stage === "done";
  return {
    success: true,
    state: done ? "done" : "running",
    stage: job.stage,
    total: job.total,
    made: Math.min(job.finished.size, job.total || job.finished.size),
    seconds: Math.round(((job.finishedAt || Date.now()) - job.startedAt) / 1000),
    ...(done ? { status: job.out.status, result: job.out.body } : {}),
  };
}

module.exports = { start, cardDone, setTotal, setStage, finish, get, view };
