#!/usr/bin/env node
"use strict";

// One-time repair: give every school the right time zone (organizations.time_zone).
//
//   node scripts/fixSchoolTimeZones.js                     dry run: lists every school, changes nothing
//   node scripts/fixSchoolTimeZones.js --apply             writes the changes (after a JSON backup)
//   node scripts/fixSchoolTimeZones.js --org 63 --country GH --zone Africa/Accra [--apply]
//                                                          sets one school's country and zone explicitly
//   node scripts/fixSchoolTimeZones.js --restore <backup.json> --apply
//                                                          puts back what a backup file holds
//   --out <directory>                                      where the backup goes (default: the current directory)
//
// Uses the database named by DB_CONNECTION_STRING (the app's own settings; run it against the local
// copy first). The column comes from database/migrations/2027-03-01_school_time_zone.sql: until it
// has run the dry run still lists everything, but --apply refuses.
//
// A school's time zone is only set where it is EMPTY or NOT VALID for its country:
//   - a saved zone that belongs to the school's country is a choice and is never changed;
//   - an empty one becomes the school's WhatsApp zone when that is a zone of its country, otherwise
//     the country's main zone (Ghana: Africa/Accra);
//   - a saved name that isn't a real zone, or isn't one of the country's zones, is replaced the same way;
//   - a school with no country stays on UTC (nothing is written) and is listed so it can be fixed.
// Nothing here is a migration: it runs once, by hand, and --apply never runs twice by itself.

const fs = require("fs");
const path = require("path");

const tz = require("../utils/countryTimeZones");

function parseArgs(argv) {
  const args = { apply: false, org: null, country: null, zone: null, restore: null, out: process.cwd(), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--apply") args.apply = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--org") args.org = Number(argv[++i]);
    else if (a === "--country") args.country = argv[++i];
    else if (a === "--zone") args.zone = argv[++i];
    else if (a === "--restore") args.restore = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else throw new Error(`Unknown option ${a}. Use --help.`);
  }
  return args;
}

// Pure: what should happen to one school. row = { organization_id, organization_name, organization_country, time_zone, whatsapp_timezone }.
function plan(row) {
  const raw = row.organization_country == null ? "" : String(row.organization_country).trim();
  const country = tz.normalizeCountry(raw);
  const saved = row.time_zone == null ? "" : String(row.time_zone).trim();
  const out = { id: row.organization_id, name: row.organization_name, countryRaw: raw, country, saved: saved || null, set: null, resolved: null, reason: "", notes: [] };
  if (raw && country && raw !== country) out.notes.push(`country is stored as "${raw}", not the code ${country}`);
  if (raw && !country) out.notes.push(`country "${raw}" is not one the time zone table knows`);

  if (!country) {
    if (saved && tz.validZone(saved)) { out.resolved = saved; out.reason = "no country; keeps its saved zone"; }
    else { out.resolved = "UTC"; out.reason = raw ? "country not recognised: stays on UTC (needs fixing)" : "no country: stays on UTC (needs a country)"; }
    return out;
  }
  if (saved && tz.validZone(saved) && tz.isZoneOfCountry(country, saved)) {
    out.resolved = saved; out.reason = "kept: a valid choice for its country";
    return out;
  }
  const whatsapp = row.whatsapp_timezone ? String(row.whatsapp_timezone).trim() : "";
  const fromWhatsapp = whatsapp && tz.isZoneOfCountry(country, whatsapp) ? whatsapp : "";
  const target = fromWhatsapp || tz.defaultZoneFor(country);
  const why = !saved ? "empty" : !tz.validZone(saved) ? `"${saved}" is not a time zone` : `${saved} is not a zone of ${country}`;
  out.set = target;
  out.resolved = target;
  out.reason = `${why}: set to ${fromWhatsapp ? "its WhatsApp zone" : "the country's main zone"}`;
  return out;
}

async function columnExists(db) {
  const { rows } = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'organizations' AND column_name = 'time_zone'");
  return rows.length > 0;
}

async function loadSchools(db, hasColumn, only) {
  const whatsapp = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'whatsapp_timezone'")).rows.length > 0;
  const { rows } = await db.query(
    `SELECT organization_id, organization_name, organization_country,
            ${hasColumn ? "time_zone" : "NULL::text AS time_zone"},
            ${whatsapp ? "whatsapp_timezone" : "NULL::text AS whatsapp_timezone"}
       FROM organizations
      WHERE COALESCE(deleted, false) = false ${only ? "AND organization_id = $1" : ""}
      ORDER BY organization_id`,
    only ? [only] : []
  );
  return rows;
}

function table(items) {
  const cols = [["id", 6], ["school", 34], ["country", 18], ["saved", 24], ["resolved", 24], ["reason", 0]];
  const cut = (s, n) => (n && String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
  const line = (cells) => cells.map((c, i) => (cols[i][1] ? cut(c, cols[i][1]).padEnd(cols[i][1]) : c)).join("  ");
  console.log(line(cols.map((c) => c[0])));
  for (const p of items) {
    console.log(line([p.id, p.name || "", p.countryRaw || "(none)", p.saved || "(empty)", p.resolved || "", `${p.reason}${p.set ? ` -> ${p.set}` : ""}${p.notes.length ? ` [${p.notes.join("; ")}]` : ""}`]));
  }
}

function backupFile(dir, label) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(dir, `school-time-zones-backup-${label}-${stamp}.json`);
}

async function main(argv = process.argv.slice(2), dbArg) {
  const args = parseArgs(argv);
  if (args.help) { console.log(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); return { help: true }; }
  const db = dbArg || require("../config/db");
  const result = { changed: 0, listed: 0, backup: null, plans: [] };
  try {
    const hasColumn = await columnExists(db);
    if (args.apply && !hasColumn) throw new Error("organizations.time_zone does not exist yet: run the migration 2027-03-01_school_time_zone.sql first (npm run migrate).");
    console.log(`${args.apply ? "APPLY" : "DRY RUN (nothing is written)"} - database column time_zone: ${hasColumn ? "present" : "missing"}`);

    if (args.restore) {
      const saved = JSON.parse(fs.readFileSync(args.restore, "utf8"));
      const list = Array.isArray(saved.schools) ? saved.schools : [];
      console.log(`Restoring ${list.length} school(s) from ${args.restore}`);
      if (args.apply) {
        for (const s of list) await db.query("UPDATE organizations SET time_zone = $2, organization_country = $3 WHERE organization_id = $1", [s.organization_id, s.time_zone, s.organization_country]);
        console.log("Restored. The app picks the change up within a minute.");
      }
      result.changed = args.apply ? list.length : 0;
      return result;
    }

    // One school, explicitly.
    if (args.org) {
      const rows = await loadSchools(db, hasColumn, args.org);
      if (!rows.length) throw new Error(`No school ${args.org}.`);
      const code = args.country ? tz.normalizeCountry(args.country) : tz.normalizeCountry(rows[0].organization_country);
      if (!code) throw new Error("Give --country as a country code or name the table knows.");
      const zone = args.zone || tz.defaultZoneFor(code);
      if (!tz.isZoneOfCountry(code, zone)) throw new Error(`${zone} is not a time zone of ${code} (${tz.zonesFor(code).join(", ")}).`);
      const before = { organization_id: rows[0].organization_id, organization_country: rows[0].organization_country, time_zone: rows[0].time_zone };
      console.log(`${rows[0].organization_name} (${args.org}): country ${before.organization_country || "(none)"} -> ${code}, time zone ${before.time_zone || "(empty)"} -> ${zone} (${tz.label(zone)})`);
      console.log("The school's currency is not changed; do that in Settings if it moves with the country.");
      if (args.apply) {
        result.backup = backupFile(args.out, `org${args.org}`);
        fs.writeFileSync(result.backup, JSON.stringify({ made: new Date().toISOString(), schools: [before] }, null, 2));
        await db.query("UPDATE organizations SET organization_country = $2, time_zone = $3 WHERE organization_id = $1", [args.org, code, zone]);
        result.changed = 1;
        console.log(`Saved. Backup: ${result.backup}`);
      }
      return result;
    }

    // Every school.
    const rows = await loadSchools(db, hasColumn, null);
    const plans = rows.map(plan);
    result.plans = plans;
    result.listed = plans.length;
    table(plans);
    const changes = plans.filter((p) => p.set && p.set !== p.saved);
    const byReason = {};
    for (const p of plans) { const k = p.set ? "to set" : p.reason.startsWith("kept") ? "kept (valid choice)" : p.country ? "other" : "no country (stay on UTC)"; byReason[k] = (byReason[k] || 0) + 1; }
    console.log(`\n${plans.length} school(s). ${changes.length} to set. ${Object.entries(byReason).map(([k, n]) => `${k}: ${n}`).join("; ")}.`);
    const noCountry = plans.filter((p) => !p.country);
    if (noCountry.length) console.log(`No country, left on UTC: ${noCountry.map((p) => `${p.id} ${p.name || ""}`.trim()).join(", ")}`);
    if (args.apply && changes.length) {
      const before = changes.map((p) => { const r = rows.find((x) => x.organization_id === p.id); return { organization_id: r.organization_id, organization_country: r.organization_country, time_zone: r.time_zone }; });
      result.backup = backupFile(args.out, "all");
      fs.writeFileSync(result.backup, JSON.stringify({ made: new Date().toISOString(), schools: before }, null, 2));
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        for (const p of changes) await client.query("UPDATE organizations SET time_zone = $2 WHERE organization_id = $1", [p.id, p.set]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      result.changed = changes.length;
      console.log(`Wrote ${changes.length} change(s). Backup of the previous values: ${result.backup}`);
      console.log("Running servers pick the change up within a minute.");
    } else if (!args.apply && changes.length) {
      console.log("Run again with --apply to write these.");
    }
    return result;
  } finally {
    if (!dbArg && db.end) await db.end().catch(() => {});
  }
}

if (require.main === module) {
  main().then(() => process.exit(0), (error) => { console.error(`Error: ${error.message}`); process.exit(1); });
}

module.exports = { plan, main, parseArgs };
