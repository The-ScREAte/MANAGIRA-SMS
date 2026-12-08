"use strict";
// Skills & effort: a ready-made section every school starts with (utils/customForms.js ensureSkillsSection).
// Runs against the local test database only (:55432); school 63's data is restored afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");

const url = process.env.DB_CONNECTION_STRING || "";
const skip = /127\.0\.0\.1:55432|localhost:55432/.test(url) ? false : "needs the local test database (:55432)";
const ORG = 63;

test("every school gets Skills & effort once; hiding it keeps it hidden; an existing one is not doubled", { skip }, async () => {
  const db = require("../config/db");
  const cf = require("../utils/customForms");
  const count = async () => Number((await db.query("SELECT COUNT(*) AS n FROM custom_sections WHERE organization_id = $1 AND lower(name) = 'skills & effort'", [ORG])).rows[0].n);
  const before = (await db.query("SELECT * FROM custom_sections WHERE organization_id = $1 AND (options->>'seeded' = 'skills_effort' OR lower(name) = 'skills & effort')", [ORG])).rows;
  await db.query("DELETE FROM custom_sections WHERE organization_id = $1 AND (options->>'seeded' = 'skills_effort' OR lower(name) = 'skills & effort')", [ORG]);
  try {
    cf.resetSkillsCache(); await cf.ensureRemarksSection(db, ORG);
    assert.equal(await count(), 1, "made once");
    const row = (await db.query("SELECT * FROM custom_sections WHERE organization_id = $1 AND options->>'seeded' = 'skills_effort'", [ORG])).rows[0];
    assert.equal(row.status, "live");
    assert.equal(row.options.reportCard, true);
    assert.equal(row.options.repeat, "term");
    assert.equal(row.fields.length, 6);
    assert.ok(row.fields.every((f) => f.type === "choice" && f.options.length === 4));
    cf.resetSkillsCache(); await cf.ensureRemarksSection(db, ORG);
    assert.equal(await count(), 1, "not made twice");
    // The school turns it off ("removes" it): it stays, hidden, and is never made again or switched back on.
    assert.equal(await cf.deleteSection(db, ORG, row.section_id), true);
    const hidden = (await db.query("SELECT status FROM custom_sections WHERE section_id = $1", [row.section_id])).rows[0];
    assert.equal(hidden.status, "draft");
    cf.resetSkillsCache(); await cf.ensureRemarksSection(db, ORG);
    assert.equal(await count(), 1);
    assert.equal((await db.query("SELECT status FROM custom_sections WHERE section_id = $1", [row.section_id])).rows[0].status, "draft");
    // Saving it from the editor keeps its marker.
    const saved = await cf.saveSection(db, ORG, { id: row.section_id, name: "Skills & effort", icon: "star", filledBy: "staff", repeat: "term", reportCard: true, status: "draft", fields: row.fields }, null);
    assert.ok(saved.section);
    assert.equal((await db.query("SELECT options->>'seeded' AS s FROM custom_sections WHERE section_id = $1", [row.section_id])).rows[0].s, "skills_effort");
    // A school that already built its own section of that name gets no second one.
    await db.query("DELETE FROM custom_sections WHERE section_id = $1", [row.section_id]);
    await db.query(
      `INSERT INTO custom_sections (name, icon, multiple, filled_by, class_ids, show_parents, show_students, protected, required, status, fields, options, once, organization_id, position)
       VALUES ('Skills & effort','star',FALSE,'staff','{}',FALSE,FALSE,FALSE,FALSE,'live','[]'::jsonb,'{}'::jsonb,FALSE,$1,0)`, [ORG]);
    cf.resetSkillsCache(); await cf.ensureRemarksSection(db, ORG);
    assert.equal(await count(), 1, "an existing section of that name is kept as the only one");
  } finally {
    await db.query("DELETE FROM custom_sections WHERE organization_id = $1 AND (options->>'seeded' = 'skills_effort' OR lower(name) = 'skills & effort')", [ORG]);
    for (const r of before) {
      await db.query(
        `INSERT INTO custom_sections (section_id, name, icon, notes, multiple, filled_by, class_ids, show_parents, show_students, protected, required, due_date, status, fields, options, once, organization_id, position)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18) ON CONFLICT DO NOTHING`,
        [r.section_id, r.name, r.icon, r.notes, r.multiple, r.filled_by, r.class_ids, r.show_parents, r.show_students, r.protected, r.required, r.due_date, r.status, JSON.stringify(r.fields), JSON.stringify(r.options), r.once, r.organization_id, r.position]);
    }
  }
});
