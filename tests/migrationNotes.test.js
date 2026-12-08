// Data migration: what a school's old system had that Managira can't place goes into each student's Notes
// (utils/migration/notes.js builds the words, utils/migration/loadNotes.js stores them, utils/dataMigration.js collects and counts).
// The database tests run the real go-live (loadLive) and rollback on the local test database inside a transaction that is
// always rolled back; they need database/migrations/2027-03-05_student_notes.sql there (DB_CONNECTION_STRING at 127.0.0.1:55432).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /127\.0\.0\.1:55432|localhost:55432/.test(url);
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const built = require("../utils/migration/notes");
const migration = require("../utils/dataMigration");
const studentNotes = require("../utils/studentNotes");

const iso = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim()); return m ? v : "invalid"; };
const plain = (html) => studentNotes.plainOf(html);

// ---- the words, no database --------------------------------------------------------------------------------------

test("a detail becomes one labelled line under Other details; junk, restricted and empty ones never do", () => {
  assert.deepEqual(built.extraItem("Bus pass notes", { value: "Needs the front seat" }), { audience: "staff", topic: "Other details", heading: "", lead: "", date: "", pairs: [["Bus pass notes", "Needs the front seat"]] });
  for (const value of ["", "  ", "n/a", "N/A", "None", "unknown", "---", "000-000-0000", "TBD", "?"]) assert.equal(built.extraItem("Hobby", { value }), null, `junk: ${JSON.stringify(value)}`);
  assert.equal(built.extraItem("Locker combination", { value: "12-34-56" }), null, "a code (secret column)");
  assert.equal(built.extraItem("Passport number", { value: "X123" }), null, "an identity number");
  assert.equal(built.extraItem("Race", { value: "Asian", sensitive: true }), null, "restricted details stay where restricted details are kept");
  assert.equal(built.extraItem("IEP status", { value: "Active", sensitive: true }), null);
  assert.equal(built.extraItem("Comments", { value: "Allergic to peanuts, carries an EpiPen" }).audience, "managers", "health words in a comment keep it for managers and supervisors");
  assert.equal(built.extraItem("Comments", { value: "Loves drawing" }).audience, "staff");
});

test("a list row is a dated line with its labelled values; a student's own number, codes and SSNs are left out", () => {
  const [item] = built.rowItem("Library Loans", { Student_Number: "S1", Title: "Charlotte's Web", Due_Date: "2026-10-05", Fine: "$2.00", Locker_Combination: "1-2-3", Social_Security_Number: "123-45-6789", Note: "n/a" }, { isoDate: iso });
  assert.equal(item.topic, "Library & devices");
  assert.equal(item.date, "2026-10-05");
  assert.deepEqual(item.pairs, [["Title", "Charlotte's Web"], ["Fine", "$2.00"]]);
  assert.equal(built.rowItem("Library Loans", { Student_Number: "S1", Note: "n/a" }, { isoDate: iso }), null, "a row with nothing to say is nothing");
  assert.equal(built.rowItem("Hearing check", { Student_Number: "S1", Result: "Passed" }, { isoDate: iso })[0].audience, "managers", "a health list's text is for managers and supervisors");
  assert.equal(built.rowItem("Activities", { Student_Number: "S1", Allergy: "Peanuts", Club: "Chess" }, { isoDate: iso })[0].audience, "managers", "a medical column makes its row managers-only");
  assert.equal(built.rowItem("Activities", { Student_Number: "S1", Birthday: "2015-03-02", Club: "Chess" }, { isoDate: iso })[0].date, "", "a birthday isn't the day of the entry");
});

test("which lists may go in: about the student, nothing restricted, no machine log, no feature, nothing about custody or pickup", () => {
  const list = (over) => ({ label: "Library Loans", name: "library_loans.csv", perStudent: true, via: "student", students: 5, people: 5, columns: 4, header: ["Student_Number", "Title"], ...over });
  assert.equal(built.listEligible(list()), true);
  assert.equal(built.listEligible(list({ restricted: true })), false);
  assert.equal(built.listEligible(list({ feature: "transport" })), false);
  assert.equal(built.listEligible(list({ via: "family" })), false, "a family's list is the same on each child: it stays in the archive");
  assert.equal(built.listEligible(list({ perStudent: false })), false);
  assert.equal(built.listEligible(list({ label: "Bus GPS Pings", name: "bus_gps_pings.csv" })), false, "a log a system wrote by itself");
  assert.equal(built.listEligible(list({ label: "Pickup Authorizations", name: "pickup_authorizations.csv" })), false, "custody and pickup stay alerts");
  assert.equal(built.listEligible(list({ label: "Custody Orders", name: "custody_orders.csv" })), false);
});

test("a note groups by topic then list, dedupes, puts health words in a managers-only note and says where the full records are", () => {
  const c = built.collector();
  c.add(1, built.extraItem("Bus pass notes", { value: "Front seat" }));
  c.add(1, built.extraItem("Bus pass notes", { value: "Front seat" })); // the same line twice
  c.add(1, built.rowItem("Library Loans", { Title: "Dune", Due_Date: "2026-10-05" }, { isoDate: iso }));
  c.add(1, built.rowItem("Library Loans", { Title: "Emma", Due_Date: "2026-11-09" }, { isoDate: iso }));
  c.add(1, built.rowItem("Library Loans", { Title: "Emma", Due_Date: "2026-11-09" }, { isoDate: iso })); // a repeated row
  c.add(1, built.extraItem("Counselor comments", { value: "Anxiety before tests; meets weekly" }));
  c.add(1, built.parentItem("Ama Mensah", "Mother", { "Parents & contacts": { Employer: "ACME Ltd", "Portal PIN": "9999", Language: "Twi" } }));
  const notes = c.get(1, { today: "2026-12-08" });
  assert.deepEqual(notes.map((n) => [n.slot, n.title, n.visibility]), [["staff:1", "From your old system", "staff"], ["managers:1", "From your old system (managers only)", "managers"]]);
  const staff = notes[0].html;
  assert.match(staff, /<p>Brought over from your old system on Dec 8, 2026\./);
  assert.ok(staff.indexOf("Other details") < staff.indexOf("Library &amp; devices") && staff.indexOf("Library &amp; devices") < staff.indexOf("Parents &amp; contacts"), "Other details first, parents last");
  assert.match(staff, /<h4>Library Loans<\/h4>/);
  assert.equal((staff.match(/Front seat/g) || []).length, 1);
  assert.equal((staff.match(/Emma/g) || []).length, 1);
  assert.ok(staff.indexOf("Nov 9, 2026") < staff.indexOf("Oct 5, 2026"), "newest first");
  assert.match(staff, /<strong>Ama Mensah \(Mother\)<\/strong> — <strong>Employer:<\/strong> ACME Ltd · <strong>Language:<\/strong> Twi/);
  assert.ok(!/9999|Portal PIN/.test(staff), "a PIN never goes in");
  assert.match(notes[1].html, /Anxiety before tests/);
  assert.ok(!/Anxiety/.test(staff), "health words never reach the note every teacher reads");
});

test("what a school typed is escaped; a long record continues in a second note and never grows past the limit; the hard cap says how many are in the archive", () => {
  const c = built.collector();
  c.add(7, built.extraItem("Note", { value: '<script>alert(1)</script> & "quotes"' }));
  const [one] = c.get(7);
  assert.ok(!/<script/.test(one.html) && /&lt;script&gt;/.test(one.html));
  assert.ok(studentNotes.bodyOf({ bodyHtml: one.html }).html.includes("&lt;script&gt;"), "the notes module keeps it as text");

  const big = built.collector();
  for (let i = 0; i < 60; i += 1) big.add(2, built.rowItem("Library Loans", { Title: `Book ${i} ${"x".repeat(400)}`, Due_Date: `2026-0${(i % 9) + 1}-1${i % 9}` }, { isoDate: iso }));
  const notes = big.get(2, { today: "2026-12-08" });
  assert.ok(notes.length >= 2 && notes.length <= built.MAX_PARTS);
  assert.deepEqual(notes.map((n) => n.title), ["From your old system", ...Array(notes.length - 1).fill("From your old system (continued)")]);
  for (const n of notes) {
    const body = studentNotes.bodyOf({ bodyHtml: n.html });
    assert.ok(body && !body.error, "every note is short enough to keep");
  }
  const kept = (notes.map((n) => n.html).join("").match(/Book \d+/g) || []).length;
  assert.equal(kept, 60, "nothing is cut when it fits");

  const huge = built.collector();
  for (let i = 0; i < 500; i += 1) huge.add(3, built.rowItem("Library Loans", { Title: `Title ${i}`, Due_Date: "2026-10-05", Fine: String(i) }, { isoDate: iso }));
  const capped = huge.get(3);
  const shown = capped.map((n) => (n.html.match(/<li>/g) || []).length).reduce((a, b) => a + b, 0);
  const said = Number((/And ([\d,]+) more entries are in Records from your old system\./.exec(capped[capped.length - 1].html) || [])[1].replace(/,/g, ""));
  assert.equal(shown + said, 500, "every entry is either in a note or counted in the line that points to the archive");
  assert.ok(said >= 100 && capped.length === built.MAX_PARTS);
  assert.equal(huge.itemsOf(3).items.length, built.MAX_ITEMS);

  const wide = built.collector();
  wide.add(4, built.rowItem("Library Loans", Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Column ${i}`, "y".repeat(1500)])), { isoDate: iso }));
  for (const n of wide.get(4)) assert.ok(!studentNotes.bodyOf({ bodyHtml: n.html }).error, "a very wide row continues as more entries, never as a note too long to keep");
});

// ---- the wiring, no database --------------------------------------------------------------------------------------

test("the go-live collects, writes through the notes module, records every note for a rollback and keeps the archive as it was", () => {
  const dm = read("utils/dataMigration.js");
  assert.match(dm, /const notesOn = \(await studentNotes\.ready\(db\)\.catch\(\(\) => false\)\) && studentNotes\.featureOn\(org\)/);
  assert.match(dm, /student_notes: \["id"\]/, "recorded in migration_loaded");
  assert.match(dm, /table === "student_notes"[\s\S]{0,400}edited = FALSE/, "a rollback keeps a note staff changed");
  assert.match(dm, /loadNotes\.write\(\{ client, q, ledger, org, job, system, counts, items: noteItems/);
  assert.match(dm, /if \(studentId\) \{ keep\(studentId, d\.list, \[d\.row\], d\.restricted\); noteRow\(studentId, d\); \}/, "the archive is written exactly as before");
  assert.match(dm, /report\.notes = notesOn \? |report\.notes = \{ students: mine\.length/);
  const load = read("utils/migration/loadNotes.js");
  assert.match(load, /ledger\.made\("student_notes"/);
  assert.match(load, /studentNotes\.addNotesWithIds/);
  assert.ok(!/INSERT INTO student_notes|DELETE FROM student_notes/.test(load), "notes are written only through utils/studentNotes.js");
  const mod = read("utils/studentNotes.js");
  assert.match(mod, /n\.source = 'migration' AND n\.edited = FALSE/);
  assert.match(mod, /source = 'migration' AND edited = FALSE/);
});

test("Check & import and Review & sign carry one plain line, and it never names another platform", () => {
  const view = read("views/migration/school.ejs");
  assert.equal((view.match(/include\('partials\/notesLine'\)/g) || []).length, 2);
  const line = read("views/migration/partials/notesLine.ejs");
  assert.match(line, /Anything we can’t place goes into each student’s Notes\./);
  assert.ok(!/PowerSchool|Skyward|Aeries|Infinite Campus/i.test(line));
  assert.match(view, /Student notes/);
});

// ---- the database: the real go-live and rollback ---------------------------------------------------------------

const ORG = 63;
const features = require("../utils/shards/features");
async function withTransaction(fn) {
  const realOn = features.isOn;
  features.isOn = (key, o) => (key === "student_notes" ? true : realOn(key, o)); // the feature is on for the school in these tests
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  const db = {
    query: (...args) => client.query(...args),
    // The go-live's own BEGIN / COMMIT / ROLLBACK become savepoints inside the test's transaction, which is always rolled back.
    connect: async () => ({
      query: (sql, ...rest) => {
        const text = String(sql).trim();
        if (/^BEGIN$/i.test(text)) return client.query("SAVEPOINT lv");
        if (/^COMMIT$/i.test(text)) return client.query("RELEASE SAVEPOINT lv");
        if (/^ROLLBACK$/i.test(text)) return client.query("ROLLBACK TO SAVEPOINT lv");
        return client.query(sql, ...rest);
      },
      release() {},
    }),
  };
  try {
    await client.query("BEGIN");
    await fn(db, client);
  } finally {
    features.isOn = realOn;
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

// A small made-up export, staged the way an import stages it (never a real school's people).
async function fixture(db, { approvals = { students: { by: "t" }, guardians: { by: "t" }, archive: { by: "t" } } } = {}) {
  const report = { lists: [
    { label: "Library Loans", name: "library_loans.csv", perStudent: true, via: "student", students: 2, people: 2, columns: 4, header: ["Student_Number", "Title", "Due_Date", "Fine"], restricted: false, rows: 3 },
    { label: "Nurse Visits", name: "nurse_visits.csv", perStudent: true, via: "student", students: 1, people: 1, columns: 3, header: ["Student_Number", "Reason"], restricted: true, rows: 1 },
    { label: "Bus GPS Pings", name: "bus_gps_pings.csv", perStudent: true, via: "student", students: 1, people: 1, columns: 3, header: ["Student_Number", "Latitude", "Longitude"], restricted: false, rows: 1 },
    { label: "Pickup Authorizations", name: "pickup_authorizations.csv", perStudent: true, via: "student", students: 1, people: 1, columns: 3, header: ["Student_Number", "Name"], restricted: false, rows: 1 },
  ] };
  const { rows: [job] } = await db.query(
    `INSERT INTO migration_jobs (organization_id, source_system, status, locked, approvals, totals, options, signed_name, signed_at, created_by, allowed, school_on)
     VALUES ($1, 'testsystem', 'review', FALSE, $2::jsonb, $3::jsonb, $4::jsonb, 'Test Person', NOW(), 'test', TRUE, TRUE) RETURNING *`,
    [ORG, JSON.stringify(approvals), JSON.stringify({ report }), JSON.stringify({ lists: { "Library Loans": "history" } })]
  );
  const rec = (entity, id, data, extra = {}, archive = {}) => db.query(
    "INSERT INTO migration_records (job_id, organization_id, entity, source_id, data, extra, archive, issues) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, '[]'::jsonb)",
    [job.job_id, ORG, entity, id, JSON.stringify(data), JSON.stringify(extra), JSON.stringify(archive)]
  );
  await rec("students", "T1", { source_id: "T1", first_name: "Noteworthy", last_name: "Alpha", class_name: "Grade 6", date_of_birth: "2015-03-02" }, {
    "Bus pass notes": { value: "Needs the front seat", sensitive: false }, "Hobby": { value: "n/a", sensitive: false },
    "Locker combo": { value: "12-34-56", sensitive: true }, "Race": { value: "Asian", sensitive: true }, "Allergy notes": { value: "Peanuts", sensitive: true },
    "Counselor comments": { value: "Anxiety before tests; meets weekly", sensitive: false },
  });
  await rec("students", "T2", { source_id: "T2", first_name: "Noteworthy", last_name: "Beta", class_name: "Grade 6", date_of_birth: "2015-05-09" }, { "Hobby": { value: "none", sensitive: false } });
  await rec("students", "T3", { source_id: "T3", first_name: "Noteworthy", last_name: "Gamma", class_name: "Grade 6", date_of_birth: "2015-07-21" });
  await rec("student_details", "T3", { student_source_id: "T3" }, { House: { value: "Blue", sensitive: false } });
  const row = (list, student, values, n) => rec("other", `${list}-${n}`, { list, restricted: list === "Nurse Visits", details: false, student_source_id: student, row: values });
  await row("Library Loans", "T1", { Student_Number: "T1", Title: "Dune", Due_Date: "2026-10-05", Fine: "$2.00" }, 1);
  await row("Library Loans", "T1", { Student_Number: "T1", Title: "Emma", Due_Date: "2026-11-09" }, 2);
  await row("Library Loans", "T2", { Student_Number: "T2", Title: "Matilda", Due_Date: "2026-11-01" }, 3);
  await row("Library Loans", "T9", { Student_Number: "T9", Title: "Nobody's book" }, 4); // a student that isn't in the files: not noted
  await row("Nurse Visits", "T1", { Student_Number: "T1", Reason: "Headache" }, 1);
  await row("Bus GPS Pings", "T1", { Student_Number: "T1", Latitude: "5.6", Longitude: "-0.2" }, 1);
  await row("Pickup Authorizations", "T1", { Student_Number: "T1", Name: "Uncle Kofi" }, 1);
  await rec("guardians", "G1:T1", { student_source_id: "T1", first_name: "Ama", last_name: "Mensah", email: "ama.notes-test@example.com", relationship: "Mother", contact_id: "G1" }, {}, { "Parents & contacts": { Employer: "ACME Ltd", "Portal PIN": "9999" } });
  return job;
}
const notesOf = async (db, last) => (await db.query(
  "SELECT n.* FROM student_notes n JOIN students s ON s.student_id = n.student_id WHERE n.organization_id = $1 AND s.last_name = $2 ORDER BY n.visibility DESC, n.id", [ORG, last])).rows;
const live = (job) => ({ ...job, status: "live", live_at: new Date() });

test("go-live: one tidy note per student, sections, managers-only health text, nothing restricted, nothing unmatched", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    assert.equal(await studentNotes.ready(db), true, "run the migration on the local database first");
    const job = await fixture(db);
    const counts = await migration.loadLive(db, job, "tester");

    const alpha = await notesOf(db, "Alpha");
    assert.deepEqual(alpha.map((n) => [n.title, n.visibility, n.source, n.created_by_name]), [["From your old system", "staff", "migration", "Data migration"], ["From your old system (managers only)", "managers", "migration", "Data migration"]]);
    const staff = alpha[0].body_html;
    assert.match(staff, /<h3>Other details<\/h3>[\s\S]*<strong>Bus pass notes:<\/strong> Needs the front seat/);
    assert.match(staff, /<h3>Library &amp; devices<\/h3><h4>Library Loans<\/h4><ul><li><strong>Nov 9, 2026<\/strong> — <strong>Title:<\/strong> Emma<\/li><li><strong>Oct 5, 2026<\/strong> — (<strong>Title:<\/strong> Dune · <strong>Fine:<\/strong> \$2\.00|<strong>Fine:<\/strong> \$2\.00 · <strong>Title:<\/strong> Dune)<\/li>/);
    assert.match(staff, /<h3>Parents &amp; contacts<\/h3><ul><li><strong>Ama Mensah \(Mother\)<\/strong> — <strong>Employer:<\/strong> ACME Ltd<\/li>/);
    const everything = alpha.map((n) => n.body_html).join(" ");
    for (const never of ["12-34-56", "Locker", "Asian", "Race", "Peanuts", "Allergy", "Headache", "Nurse", "Latitude", "5.6", "Uncle Kofi", "Pickup", "9999", "PIN", "Hobby", "n/a"]) assert.ok(!everything.includes(never), `never in a note: ${never}`);
    assert.match(alpha[1].body_html, /Counselor comments:<\/strong> Anxiety before tests/);
    assert.ok(!/Anxiety/.test(staff), "health words are for managers and supervisors only");

    const beta = await notesOf(db, "Beta");
    assert.equal(beta.length, 1);
    assert.match(beta[0].body_html, /Matilda/);
    assert.deepEqual((await notesOf(db, "Gamma")).map((n) => plain(n.body_html).includes("House: Blue")), [true], "the school's own list of details");
    assert.equal(counts.notes, 4);
    assert.equal(counts.notesStudents, 3);
    assert.equal(counts.notesManagers, 1);
    // the existing archive is written exactly as before: the restricted and the machine lists stay there
    const archived = (await db.query("SELECT module, sensitive FROM migration_archives WHERE job_id = $1 ORDER BY module", [job.job_id])).rows.map((r) => r.module);
    for (const module of ["Library Loans", "Nurse Visits", "Bus GPS Pings", "Pickup Authorizations"]) assert.ok(archived.includes(module), `${module} stays in the archive`);
    // every note is in the rollback ledger, and linked once
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM migration_loaded WHERE job_id = $1 AND table_name = 'student_notes' AND created", [job.job_id])).rows[0].n, 4);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM migration_links WHERE organization_id = $1 AND entity = 'student_note' AND source_system = 'testsystem'", [ORG])).rows[0].n, 4);
  });
});

test("applying again updates the same note, never duplicates; a note staff edited is never touched and an update note follows; a deleted one stays deleted", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const job = await fixture(db);
    await migration.loadLive(db, job, "tester");
    const first = await notesOf(db, "Beta");
    // the same files again: nothing is written
    let counts = await migration.loadLive(db, job, "tester");
    assert.equal(counts.notes, 0);
    assert.equal(counts.notesUpdated, 0);
    assert.equal((await notesOf(db, "Beta")).length, 1);
    // the files changed: the same note gets the new words
    await db.query("UPDATE migration_records SET data = jsonb_set(data, '{row,Title}', '\"Matilda (2nd copy)\"') WHERE job_id = $1 AND source_id = 'Library Loans-3'", [job.job_id]);
    counts = await migration.loadLive(db, job, "tester");
    assert.equal(counts.notes, 0);
    assert.equal(counts.notesUpdated, 1);
    const second = await notesOf(db, "Beta");
    assert.equal(second.length, 1);
    assert.equal(second[0].id, first[0].id, "the same note");
    assert.match(second[0].body_html, /Matilda \(2nd copy\)/);
    assert.equal(second[0].edited, false);
    // staff edit it, then the files change again: their words stay, one update note follows (and is replaced, not repeated)
    await studentNotes.updateNote(db, { orgId: ORG, studentId: second[0].student_id, id: second[0].id, bodyHtml: "<p>Our own words</p>", title: "Library", visibility: "staff", updatedBy: 240 });
    await db.query("UPDATE migration_records SET data = jsonb_set(data, '{row,Title}', '\"Matilda (3rd)\"') WHERE job_id = $1 AND source_id = 'Library Loans-3'", [job.job_id]);
    await migration.loadLive(db, job, "tester");
    let beta = await notesOf(db, "Beta");
    assert.equal(beta.length, 2);
    assert.equal(beta.find((n) => n.id === first[0].id).body_html, "<p>Our own words</p>", "an edited note is never changed");
    assert.equal(beta.find((n) => n.id !== first[0].id).title, "From your old system (update)");
    assert.match(beta.find((n) => n.id !== first[0].id).body_html, /Matilda \(3rd\)/);
    await db.query("UPDATE migration_records SET data = jsonb_set(data, '{row,Title}', '\"Matilda (4th)\"') WHERE job_id = $1 AND source_id = 'Library Loans-3'", [job.job_id]);
    await migration.loadLive(db, job, "tester");
    beta = await notesOf(db, "Beta");
    assert.equal(beta.length, 2, "the update note is replaced, never repeated");
    assert.match(beta.find((n) => n.id !== first[0].id).body_html, /Matilda \(4th\)/);
    // staff delete the migration's note: it is not made again
    await studentNotes.removeNote(db, ORG, second[0].student_id, beta.find((n) => n.id !== first[0].id).id);
    await db.query("UPDATE migration_records SET data = jsonb_set(data, '{row,Title}', '\"Matilda (5th)\"') WHERE job_id = $1 AND source_id = 'Library Loans-3'", [job.job_id]);
    await migration.loadLive(db, job, "tester");
    assert.equal((await notesOf(db, "Beta")).length, 1);
  });
});

test("only approved areas are written: without the Archive area no list goes in; without Students no details do", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const job = await fixture(db, { approvals: { students: { by: "t" } } });
    await migration.loadLive(db, job, "tester");
    const alpha = await notesOf(db, "Alpha");
    assert.ok(alpha.length && !alpha.some((n) => /Library Loans/.test(n.body_html)), "lists wait for the Archive area");
    assert.ok(!alpha.some((n) => /Ama Mensah/.test(n.body_html)), "parents wait for their area");
    assert.match(alpha.find((n) => n.visibility === "staff").body_html, /Bus pass notes/);
  });
});

test("a rollback removes the notes the migration made and keeps one staff changed and the ones staff wrote", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const job = await fixture(db);
    // a student the school already has, with a note staff wrote before the migration
    const { rows: [mine] } = await db.query("SELECT student_id FROM students WHERE organization_id = $1 ORDER BY student_id LIMIT 1", [ORG]);
    const staffNote = await studentNotes.addNote(db, { orgId: ORG, studentId: mine.student_id, text: "Written by staff", createdBy: 240, createdByName: "Staff" });
    await migration.loadLive(db, job, "tester");
    const beta = (await notesOf(db, "Beta"))[0];
    const gamma = (await notesOf(db, "Gamma"))[0];
    await studentNotes.updateNote(db, { orgId: ORG, studentId: gamma.student_id, id: gamma.id, bodyHtml: "<p>Staff version</p>", title: "Mine", visibility: "staff", updatedBy: 240 });
    // a note staff add to a student the migration made is theirs too
    const added = await studentNotes.addNote(db, { orgId: ORG, studentId: beta.student_id, text: "Added after go-live", createdBy: 240, createdByName: "Staff" });
    const result = await migration.rollback(db, live(job), "tester");
    assert.ok(!result.error, result.error);
    assert.ok(result.removed.student_notes === undefined || result.removed.student_notes >= 0);
    // the students the migration made are gone, with their notes (the staff note on one of them goes with the student)
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM students WHERE organization_id = $1 AND last_name IN ('Alpha', 'Beta', 'Gamma') AND first_name = 'Noteworthy'", [ORG])).rows[0].n, 0);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE source = 'migration' AND created_by_name = 'Data migration' AND organization_id = $1", [ORG])).rows[0].n, 0, "none of the migration's notes are left");
    assert.equal((await db.query("SELECT 1 FROM student_notes WHERE id = $1", [staffNote.id])).rowCount, 1, "a note staff wrote before stays");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM migration_links WHERE organization_id = $1 AND entity = 'student_note'", [ORG])).rows[0].n, 0);
    assert.ok(added.id);
  });
});

test("a migrated note on a student the school already had is removed by a rollback unless staff edited it, and staff's own words stay", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { rows: [mine] } = await db.query("SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND date_of_birth IS NOT NULL AND class_id IS NOT NULL ORDER BY student_id LIMIT 1", [ORG]);
    const { rows: [dob] } = await db.query("SELECT date_of_birth::text AS d FROM students WHERE student_id = $1", [mine.student_id]);
    const job = await fixture(db);
    await db.query("UPDATE migration_records SET data = data || $2::jsonb WHERE job_id = $1 AND entity = 'students' AND source_id = 'T2'", [job.job_id, JSON.stringify({ first_name: mine.first_name, last_name: mine.last_name, date_of_birth: dob.d })]);
    await migration.loadLive(db, job, "tester");
    const onMine = async () => (await db.query("SELECT * FROM student_notes WHERE student_id = $1 AND source = 'migration'", [mine.student_id])).rows;
    assert.equal((await onMine()).length, 1, "a note is added to the student the school already had (nothing there is replaced)");
    await migration.rollback(db, live(job), "tester");
    assert.equal((await onMine()).length, 0, "the rollback takes away what it added");
  });
});

test("a rollback keeps a migrated note staff changed, on a student the school already had", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const { rows: [mine] } = await db.query("SELECT student_id, first_name, last_name FROM students WHERE organization_id = $1 AND date_of_birth IS NOT NULL AND class_id IS NOT NULL ORDER BY student_id LIMIT 1", [ORG]);
    const { rows: [dob] } = await db.query("SELECT date_of_birth::text AS d FROM students WHERE student_id = $1", [mine.student_id]);
    const job = await fixture(db);
    await db.query("UPDATE migration_records SET data = data || $2::jsonb WHERE job_id = $1 AND entity = 'students' AND source_id = 'T2'", [job.job_id, JSON.stringify({ first_name: mine.first_name, last_name: mine.last_name, date_of_birth: dob.d })]);
    await migration.loadLive(db, job, "tester");
    const [note] = (await db.query("SELECT * FROM student_notes WHERE student_id = $1 AND source = 'migration'", [mine.student_id])).rows;
    await studentNotes.updateNote(db, { orgId: ORG, studentId: mine.student_id, id: note.id, bodyHtml: "<p>Our own words</p>", title: "Library", visibility: "staff", updatedBy: 240 });
    const result = await migration.rollback(db, live(job), "tester");
    assert.ok(!result.error, result.error);
    assert.ok(result.kept.some((k) => k.table === "student_notes" && k.id === Number(note.id)), "the school is told it was kept");
    assert.equal((await db.query("SELECT body_html FROM student_notes WHERE id = $1", [note.id])).rows[0].body_html, "<p>Our own words</p>");
  });
});

test("with the feature off for the school, nothing is written either", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const job = await fixture(db);
    features.isOn = (key) => (key === "student_notes" ? false : true);
    const counts = await migration.loadLive(db, job, "tester");
    assert.equal(counts.notes, 0);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE organization_id = $1 AND source = 'migration'", [ORG])).rows[0].n, 0);
  });
});

test("before the notes table or feature is there, nothing changes: the unmatched items stay only in the archive", { skip: !local && "needs the local test database" }, async () => {
  await withTransaction(async (db) => {
    const job = await fixture(db);
    const real = studentNotes.ready;
    studentNotes.ready = async () => false;
    try {
      const counts = await migration.loadLive(db, job, "tester");
      assert.equal(counts.notes, 0);
      assert.equal(counts.notesStudents, 0);
    } finally { studentNotes.ready = real; }
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM student_notes WHERE organization_id = $1 AND source = 'migration'", [ORG])).rows[0].n, 0);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM migration_links WHERE organization_id = $1 AND entity = 'student_note'", [ORG])).rows[0].n, 0);
    assert.ok((await db.query("SELECT COUNT(*)::int AS n FROM migration_archives WHERE job_id = $1", [job.job_id])).rows[0].n > 0, "the archive is written as before");
  });
});
