// Tests must never reach a hosted database (they once could: Mira's schema code runs "create if missing").
const test = require("node:test");
const assert = require("node:assert/strict");
const { assertLocalDatabase, hostOf } = require("./_guard");

test("a hosted database is refused", () => {
  for (const url of [
    "postgres://user:pw@dpg-abc-a.oregon-postgres.render.com/db",
    "postgresql://u:p@10.0.0.5:5432/db",
    "postgres://u:p@db.example.com/db?sslmode=require",
    "postgres://u:p@localhost.evil.com/db",
  ]) assert.throws(() => assertLocalDatabase(url), /Refusing to run tests against a non-local database/, url);
});
test("the local copy is allowed", () => {
  for (const url of [
    "postgres://postgres@127.0.0.1:55432/postgres",
    "postgres://postgres:x@localhost:5432/db",
    "postgresql://postgres@[::1]:5432/db",
  ]) assert.doesNotThrow(() => assertLocalDatabase(url), url);
});
test("no database named is refused too (never guess)", () => {
  assert.throws(() => assertLocalDatabase(""), /Refusing/);
  assert.throws(() => assertLocalDatabase(undefined), /Refusing/);
});
test("host is read exactly", () => {
  assert.equal(hostOf("postgres://u:p@127.0.0.1:55432/db"), "127.0.0.1");
  assert.equal(hostOf("not a url"), "");
});
test("the database this test run really uses is local", () => {
  const db = require("../config/db");
  assert.ok(db, "config/db loaded, so its own guard passed");
  assert.doesNotThrow(() => assertLocalDatabase(process.env.MIRA_DB_CONNECTION_STRING || process.env.DB_CONNECTION_STRING));
});
