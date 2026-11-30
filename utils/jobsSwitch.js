"use strict";

// Whether this web server runs the scheduled jobs. On by default (one server, as today).
// With several web servers, set RUN_JOBS=false (or RUN_SCHEDULED_JOBS=false) on the web service
// and run `npm run worker` once; either name works. Even when two servers do run jobs, each job
// takes a Postgres advisory lock first (utils/dbLock.js), so no job ever runs twice at once.
// With WEB_CONCURRENCY workers on one server, only worker 1 runs them (utils/clusterPrimary.js).
// A development server (NODE_ENV=development, usually on the hosted database) runs none unless
// RUN_SCHEDULED_JOBS=true (or RUN_JOBS=true): its unreleased code must never charge, pay out or email
// real schools, and on its small pool the jobs held up every page.
function jobsEnabled(env = process.env) {
  if (env.CLUSTER_WORKER && env.CLUSTER_LEADER !== "1") return false;
  if (env.RUN_SCHEDULED_JOBS === "false" || env.RUN_JOBS === "false") return false;
  if (env.NODE_ENV === "development") return env.RUN_SCHEDULED_JOBS === "true" || env.RUN_JOBS === "true";
  return true;
}

module.exports = { jobsEnabled };
