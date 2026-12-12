// Loaded before every Mira test (package.json "test": --require ./tests/_guard.js) and by config/db.js
// whenever Node's test runner is running. Mira's schema code runs "create if missing" statements, so a test
// that reached the hosted database could change it. This refuses to run unless the database is on this machine.
//
//  - mira/.env.test (local copy, no secrets) is read first; dotenv never overrides a variable already set,
//    so tests use it instead of the repo's .env for the database.
//  - Then the database Mira would use (MIRA_DB_CONNECTION_STRING, else DB_CONNECTION_STRING, the same order
//    as config/db.js) must have the host localhost, 127.0.0.1 or ::1. No database named is refused too.
const path = require("path");

function hostOf(url) {
  try { return new URL(String(url)).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch (_) { return ""; }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function assertLocalDatabase(url) {
  if (!LOCAL_HOSTS.has(hostOf(url))) {
    throw new Error(`Refusing to run tests against a non-local database (host: ${hostOf(url) || "none"}). Tests use mira/.env.test, the local copy's Postgres on 127.0.0.1:55432.`);
  }
}

require("dotenv").config({ path: path.resolve(__dirname, "../.env.test") });
assertLocalDatabase(process.env.MIRA_DB_CONNECTION_STRING || process.env.DB_CONNECTION_STRING);

module.exports = { assertLocalDatabase, hostOf };
