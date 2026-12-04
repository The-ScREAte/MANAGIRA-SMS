#!/usr/bin/env node
"use strict";
// One-time data fix (never a migration): Discussions started as "off" and class settings wrote that default into every
// class it saved, although nobody chose it. Discussions now start on, so this removes the two stored "false"s
// (settings.discussions and settings.parents.discussions) from class_settings, and only those, so a class that never
// chose follows the default. A class that really switched Discussions off must switch it off again.
// Dry run unless given --apply. Run it once per database, on a copy first: node scripts/resetDiscussionsDefault.js [--apply]
const db = require("../config/db");
(async () => {
  const apply = process.argv.includes("--apply");
  const count = async (path) => Number((await db.query(`SELECT COUNT(*)::int AS n FROM class_settings WHERE settings #>> $1::text[] = 'false'`, [path])).rows[0].n);
  const a = await count(["discussions"]);
  const b = await count(["parents", "discussions"]);
  console.log(`class_settings rows with discussions = false: ${a}; with parents.discussions = false: ${b}`);
  if (!apply) { console.log("Dry run. Nothing changed. Add --apply to remove them."); process.exit(0); }
  await db.query(`UPDATE class_settings SET settings = settings #- '{discussions}' WHERE settings #>> '{discussions}' = 'false'`);
  await db.query(`UPDATE class_settings SET settings = settings #- '{parents,discussions}' WHERE settings #>> '{parents,discussions}' = 'false'`);
  console.log("Done.");
  process.exit(0);
})().catch((error) => { console.error(error.message); process.exit(1); });
