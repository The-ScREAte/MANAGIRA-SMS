// Read-only check that "who takes each subject" reads the same before and after the per-term subject
// choices (2027-01-24_subject_takers.sql). Dumps, for every school, term, class and subject, whether each
// enrolled pupil takes it (takesSql) and the pupil sets limitedTakers gives, one line each, sorted.
//
//   node scripts/subjectTakersEquivalence.js <path to studentSubjects.js> <output file>
//
// Run it with the earlier module before the migration and with the new one after, then diff the files
// (or compare the printed hashes). Local copy only: DB_CONNECTION_STRING must point at it.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Client } = require("pg");

(async () => {
  const [modulePath, outFile] = process.argv.slice(2);
  if (!modulePath || !outFile) throw new Error("usage: subjectTakersEquivalence.js <module> <out>");
  const connection = process.env.DB_CONNECTION_STRING || "postgres://postgres@127.0.0.1:55432/postgres";
  if (!/127\.0\.0\.1|localhost/.test(connection)) throw new Error("local database only");
  const mod = require(path.resolve(modulePath));
  const db = new Client({ connectionString: connection });
  await db.connect();
  if (mod.checkReady) await mod.checkReady(db);
  const lines = [];
  const takes = await db.query(
    `SELECT e.organization_id, e.term_id, es.class_id, sub.subject_id, es.student_id,
            ${mod.takesSql("es.student_id", "sub.subject_id", "e.term_id")} AS takes
       FROM enrollments e
       JOIN enrolled_students es ON es.enrollment_id = e.enrollment_id
       JOIN subjects sub ON sub.class_id = es.class_id AND sub.organization_id = e.organization_id
      WHERE e.term_id IS NOT NULL`
  );
  takes.rows.forEach((r) => lines.push(`takes ${r.organization_id} ${r.term_id} ${r.class_id} ${r.subject_id} ${r.student_id} ${r.takes}`));
  const pairs = await db.query(`SELECT DISTINCT e.organization_id, e.term_id FROM enrollments e WHERE e.term_id IS NOT NULL`);
  for (const p of pairs.rows) {
    const subjects = await db.query(`SELECT subject_id FROM subjects WHERE organization_id = $1`, [p.organization_id]);
    const map = await mod.limitedTakers(db, p.organization_id, p.term_id, subjects.rows.map((r) => r.subject_id));
    for (const [id, set] of map) lines.push(`limited ${p.organization_id} ${p.term_id} ${id} ${[...set].sort((a, b) => a - b).join(",")}`);
  }
  lines.sort();
  fs.writeFileSync(outFile, lines.join("\n") + "\n");
  const hash = crypto.createHash("sha256").update(lines.join("\n")).digest("hex");
  console.log(JSON.stringify({ takesRows: takes.rows.length, takesTrue: takes.rows.filter((r) => r.takes).length, limitedRows: lines.filter((l) => l.startsWith("limited")).length, sha256: hash }));
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
