"use strict";
const test = require("node:test");
const assert = require("node:assert");
const guard = require("../utils/schemaGuard");

// A fake catalog: organizations(email NOT NULL, billing_provider default 'stripe', nickname nullable),
// an index, one validated and one unvalidated constraint, the pgcrypto extension.
let reads = 0;
const query = async () => {
  reads += 1;
  return {
    rows: [{
      rel: ["organizations", "idx_org_nick", "users"],
      col: [
        ["organizations", "email", true, null],
        ["organizations", "billing_provider", true, "'stripe'::character varying"],
        ["organizations", "nickname", false, null],
        ["users", "user_id", true, null],
      ],
      con: [["users", "users_org_fk", true], ["users", "users_class_fk", false]],
      ext: ["pgcrypto"],
    }],
  };
};
const done = (sql) => { guard.changed(); return guard.alreadyDone(sql, query); };

test("skips only statements proven to change nothing", async () => {
  assert.equal(await done("CREATE TABLE IF NOT EXISTS organizations (id INT)"), true);
  assert.equal(await done("CREATE TABLE IF NOT EXISTS new_table (id INT)"), false);
  assert.equal(await done("CREATE UNIQUE INDEX IF NOT EXISTS idx_org_nick ON organizations (lower(nickname))"), true);
  assert.equal(await done("CREATE INDEX IF NOT EXISTS idx_missing ON organizations (email)"), false);
  assert.equal(await done("CREATE EXTENSION IF NOT EXISTS pgcrypto"), true);
  assert.equal(await done(`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS billing_provider VARCHAR(20) NOT NULL DEFAULT 'stripe', ADD COLUMN IF NOT EXISTS nickname TEXT`), true);
  assert.equal(await done("ALTER TABLE organizations ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS brand_new TEXT"), false);
  assert.equal(await done("ALTER TABLE organizations ALTER COLUMN billing_provider SET DEFAULT 'stripe'"), true);
  assert.equal(await done("ALTER TABLE organizations ALTER COLUMN billing_provider SET DEFAULT 'paystack'"), false);
  assert.equal(await done("ALTER TABLE organizations ALTER COLUMN nickname DROP NOT NULL"), true);
  assert.equal(await done("ALTER TABLE organizations ALTER COLUMN email DROP NOT NULL"), false);
  assert.equal(await done("ALTER TABLE users VALIDATE CONSTRAINT users_org_fk"), true);
  assert.equal(await done("ALTER TABLE users VALIDATE CONSTRAINT users_class_fk"), false);
  assert.equal(await done("ALTER TABLE users DROP CONSTRAINT IF EXISTS gone_fk"), true);
  assert.equal(await done("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_org_fk"), false);
  assert.equal(await done("ALTER TABLE IF EXISTS missing_table ADD COLUMN IF NOT EXISTS x INT"), true);
  assert.equal(await done("ALTER TABLE missing_table ADD COLUMN IF NOT EXISTS x INT"), false);
});

test("scripts are skipped only when every statement is done; anything else runs", async () => {
  assert.equal(await done(`
    -- comment
    ALTER TABLE organizations ADD COLUMN IF NOT EXISTS nickname TEXT;
    CREATE INDEX IF NOT EXISTS idx_org_nick ON organizations (nickname);`), true);
  assert.equal(await done(`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS nickname TEXT; UPDATE organizations SET nickname = 'x'`), false);
  assert.equal(await done("DO $$ BEGIN PERFORM 1; END $$"), false);
  assert.equal(await done("ALTER TABLE users ADD CONSTRAINT users_x CHECK (user_id > 0)"), false);
  assert.equal(await done("ALTER TABLE students ALTER CONSTRAINT students_fk DEFERRABLE INITIALLY DEFERRED"), false);
});

test("the catalog is read once until something changes", async () => {
  guard.changed();
  reads = 0;
  await guard.alreadyDone("CREATE TABLE IF NOT EXISTS organizations (id INT)", query);
  await guard.alreadyDone("CREATE TABLE IF NOT EXISTS users (id INT)", query);
  assert.equal(reads, 1);
  guard.changed();
  await guard.alreadyDone("CREATE TABLE IF NOT EXISTS users (id INT)", query);
  assert.equal(reads, 2);
});

test("a catalog that can't be read means the statement runs", async () => {
  guard.changed();
  assert.equal(await guard.alreadyDone("CREATE TABLE IF NOT EXISTS organizations (id INT)", async () => { throw new Error("busy"); }), false);
});
