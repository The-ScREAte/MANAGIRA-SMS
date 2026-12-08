"use strict";
// Go-live: what the old system had that Managira can't place goes into each student's Notes (utils/migration/notes.js
// builds the words; this file stores them). Runs inside the go-live's transaction, in the background task, a chunk at a time.
//
// One note per student per audience (staff, and managers and supervisors only for health, special education and
// behavior text), "From your old system", dated the day of the load; a long one continues in "(continued)". Every note
// is kept the same note when the migration is applied again (migration_links entity 'student_note', source_id
// "<student>|<slot>", `loaded` = a hash of what was written):
//   - nothing changed: nothing is written;
//   - changed and nobody has edited the note: its words are replaced;
//   - staff edited the note since: their version is never touched; the new words go in ONE separate note
//     "From your old system (update)", which is replaced in turn while it too is untouched;
//   - staff deleted the note: it is not made again;
//   - a note whose words no longer exist and that nobody edited is removed.
// Every note made is in migration_loaded (a rollback removes it, unless staff edited it); the notes staff wrote are never read or changed.
const crypto = require("crypto");
const studentNotes = require("../studentNotes");
const notes = require("./notes");

const ENTITY = "student_note";
const hashOf = (n) => crypto.createHash("sha1").update(`${n.title}|${n.visibility}|${n.html}`).digest("hex").slice(0, 20);
const UPDATE = "|update";

async function write({ client, q, ledger, org, job, system, counts, items, processed = new Set(), progress = () => {}, tick = async () => {}, today = new Date().toISOString().slice(0, 10) }) {
  const wanted = new Map(); // "<student>|<slot>" -> { studentId, title, html, visibility, hash }
  const students = items.students();
  let at = 0;
  for (const studentId of students) {
    for (const n of items.get(studentId, { today })) wanted.set(`${studentId}|${n.slot}`, { studentId, title: n.title, html: n.html, visibility: n.visibility, hash: hashOf(n) });
    if (++at % 500 === 0) { progress({ done: at }); await tick(); }
  }
  const { rows: linked } = await q("SELECT source_id, managira_id, loaded FROM migration_links WHERE organization_id = $1 AND entity = $2 AND source_system = $3", [org, ENTITY, system]);
  const links = new Map(linked.map((r) => [r.source_id, { id: Number(r.managira_id), hash: (r.loaded && r.loaded.hash) || "" }]));
  const states = await studentNotes.statesOf(client, org, [...links.values()].map((l) => l.id));

  const create = []; // { key, studentId, title, bodyHtml, visibility, hash }
  const refresh = []; // { key, id, title, bodyHtml, visibility, hash }
  // The place a note lives: its own, or the "update" beside it once staff have edited it.
  const place = (key, n, update) => {
    const link = links.get(key);
    const title = update ? `${n.title} ${notes.TITLE_UPDATE}` : n.title;
    if (!link) { create.push({ key, studentId: n.studentId, title, bodyHtml: n.html, visibility: n.visibility, hash: n.hash }); return; }
    const state = states.get(link.id);
    if (!state) return; // staff deleted it: never made again
    if (link.hash === n.hash) return;
    if (!state.edited) { refresh.push({ key, id: link.id, title, bodyHtml: n.html, visibility: n.visibility, hash: n.hash }); return; }
    if (!update) place(`${key}${UPDATE}`, n, true);
  };
  for (const [key, n] of wanted) place(key, n, false);

  const saveLinks = async (rows) => {
    for (let i = 0; i < rows.length; i += 2000) {
      const part = rows.slice(i, i + 2000);
      await q(
        `INSERT INTO migration_links (organization_id, entity, source_system, source_id, managira_id, job_id, loaded)
         SELECT $1, $2, $3, x.k, x.i, $4, jsonb_build_object('hash', x.h) FROM unnest($5::text[], $6::int[], $7::text[]) AS x(k, i, h)
         ON CONFLICT (organization_id, entity, source_system, source_id) DO UPDATE SET managira_id = EXCLUDED.managira_id, job_id = EXCLUDED.job_id, loaded = EXCLUDED.loaded, updated_at = NOW()`,
        [org, ENTITY, system, job.job_id, part.map((r) => r.key), part.map((r) => r.id), part.map((r) => r.hash)]
      );
      await tick();
    }
  };

  const touched = new Set();
  const managers = new Set();
  // New notes.
  for (let i = 0; i < create.length; i += 2000) {
    const part = create.slice(i, i + 2000);
    const made = await studentNotes.addNotesWithIds(client, org, part.map((n) => ({ ref: n.key, studentId: n.studentId, title: n.title, bodyHtml: n.bodyHtml, visibility: n.visibility })));
    const byKey = new Map(part.map((n) => [n.key, n]));
    const rows = [];
    for (const m of made) {
      ledger.made("student_notes", { id: m.id });
      const n = byKey.get(m.ref);
      rows.push({ key: m.ref, id: m.id, hash: n.hash });
      counts.notes += 1;
      touched.add(n.studentId);
      if (n.visibility === "managers") managers.add(n.studentId);
    }
    await saveLinks(rows);
    progress({ done: Math.min(i + 2000, create.length) });
  }
  // Notes nobody has edited, with their new words.
  for (let i = 0; i < refresh.length; i += 2000) {
    const part = refresh.slice(i, i + 2000);
    const done = new Set(await studentNotes.refreshMigrationNotes(client, org, part.map((n) => ({ id: n.id, title: n.title, bodyHtml: n.bodyHtml, visibility: n.visibility }))));
    const rows = part.filter((n) => done.has(n.id)).map((n) => ({ key: n.key, id: n.id, hash: n.hash }));
    counts.notesUpdated += rows.length;
    await saveLinks(rows);
  }
  // A note whose words have gone (and that nobody edited) is taken away with its link.
  const gone = [...links].filter(([key]) => !key.endsWith(UPDATE) && !wanted.has(key) && processed.has(Number(key.split("|")[0])));
  if (gone.length) {
    const removable = gone.filter(([, l]) => states.get(l.id) && !states.get(l.id).edited);
    if (removable.length) {
      await studentNotes.removeMigrationNotes(client, org, removable.map(([, l]) => l.id));
      await q("DELETE FROM migration_links WHERE organization_id = $1 AND entity = $2 AND source_system = $3 AND source_id = ANY($4::text[])", [org, ENTITY, system, removable.map(([key]) => key)]);
    }
  }
  // Students with a note from this migration, counted over everything it has made (not only this load).
  const { rows: [{ n, m }] } = await q(
    `SELECT COUNT(DISTINCT split_part(source_id, '|', 1))::int AS n,
            COUNT(DISTINCT split_part(source_id, '|', 1)) FILTER (WHERE split_part(source_id, '|', 2) LIKE 'managers%')::int AS m
       FROM migration_links WHERE organization_id = $1 AND entity = $2 AND source_system = $3`, [org, ENTITY, system]);
  counts.notesStudents = n;
  counts.notesManagers = m;
}

module.exports = { write, hashOf, ENTITY };
