#!/usr/bin/env node
"use strict";

// One-time repair, never a migration: a term should have ONE enrollment, but two saves at once could
// make two, and a pupil could then sit in two classes in one term. This lists them and merges each
// duplicate into the term's oldest enrollment.
//   node scripts/mergeDuplicateEnrollments.js              every school, dry run (changes nothing)
//   node scripts/mergeDuplicateEnrollments.js 63           one school, dry run
//   node scripts/mergeDuplicateEnrollments.js 63 --apply   merge, then report
// The merge, one transaction per term: classes and pupils of the other enrollments move into the oldest
// one; a pupil listed in both keeps the row whose class matches their attendance and scores in that term
// (else the oldest row); the emptied enrollments are deleted. When no term has two enrollments any more,
// the unique index `enrollments_one_per_term` (migration 2027-01-24) is made if it is missing.
// It uses the app's own database connection (DB_CONNECTION_STRING): run --apply only on a local copy
// unless you mean the live one.

async function findDuplicates(db, schoolId = null) {
  const { rows } = await db.query(
    `SELECT organization_id, term_id, array_agg(enrollment_id ORDER BY enrollment_id) AS enrollment_ids
       FROM enrollments
      WHERE term_id IS NOT NULL AND ($1::int IS NULL OR organization_id = $1)
      GROUP BY organization_id, term_id HAVING COUNT(*) > 1
      ORDER BY organization_id, term_id`,
    [schoolId]
  );
  return rows.map((r) => ({ organizationId: Number(r.organization_id), termId: Number(r.term_id), enrollmentIds: r.enrollment_ids.map(Number) }));
}

// What merging one term would do (and, with `apply`, does) inside `client`'s open transaction.
async function planTerm(client, dup) {
  const [keep, ...others] = dup.enrollmentIds;
  const rows = (await client.query(
    `SELECT es.enrolled_student_id, es.enrollment_id, es.student_id, es.class_id
       FROM enrolled_students es WHERE es.enrollment_id = ANY($1::int[]) ORDER BY es.enrollment_id, es.enrolled_student_id`,
    [dup.enrollmentIds]
  )).rows.map((r) => ({ id: Number(r.enrolled_student_id), enrollmentId: Number(r.enrollment_id), studentId: Number(r.student_id), classId: r.class_id == null ? null : Number(r.class_id) }));
  const records = (await client.query(
    `SELECT student_id, class_id, SUM(n)::int AS n FROM (
        SELECT student_id, class_id, COUNT(*) AS n FROM attendance_records WHERE term_id = $1 AND organization_id = $2 AND student_id = ANY($3::int[]) GROUP BY 1, 2
        UNION ALL
        SELECT ar.student_id, ar.class_id, COUNT(*) FROM assessment_results ar WHERE ar.term_id = $1 AND ar.student_id = ANY($3::int[]) GROUP BY 1, 2) x
      GROUP BY student_id, class_id`,
    [dup.termId, dup.organizationId, [...new Set(rows.map((r) => r.studentId))]]
  )).rows;
  const weight = new Map(records.map((r) => [`${r.student_id}|${r.class_id}`, Number(r.n)]));
  const byStudent = new Map();
  rows.forEach((r) => { if (!byStudent.has(r.studentId)) byStudent.set(r.studentId, []); byStudent.get(r.studentId).push(r); });
  const students = [];
  for (const [studentId, list] of byStudent) {
    if (list.length === 1 && list[0].enrollmentId === keep) continue; // only in the oldest: nothing to do
    // The row to keep: the one whose class has this pupil's records in the term; a tie goes to the oldest enrollment.
    const best = list.slice().sort((a, b) => (weight.get(`${studentId}|${b.classId}`) || 0) - (weight.get(`${studentId}|${a.classId}`) || 0) || a.enrollmentId - b.enrollmentId || a.id - b.id)[0];
    const onKeep = list.find((r) => r.enrollmentId === keep);
    students.push({
      studentId, classes: [...new Set(list.map((r) => r.classId))], keepClassId: best.classId, rows: list, onKeep,
      conflict: list.length > 1 && new Set(list.map((r) => r.classId)).size > 1,
    });
  }
  return { keep, others, students };
}

async function mergeTerm(client, dup) {
  const plan = await planTerm(client, dup);
  const { keep, others } = plan;
  // Classes of the other enrollments join the oldest.
  await client.query(
    `INSERT INTO enrolled_classes (enrollment_id, class_id)
     SELECT DISTINCT $1::int, ec.class_id FROM enrolled_classes ec WHERE ec.enrollment_id = ANY($2::int[])
        AND NOT EXISTS (SELECT 1 FROM enrolled_classes k WHERE k.enrollment_id = $1 AND k.class_id = ec.class_id)`,
    [keep, others]
  );
  for (const s of plan.students) {
    if (s.onKeep) {
      if (s.onKeep.classId !== s.keepClassId) await client.query(`UPDATE enrolled_students SET class_id = $2 WHERE enrolled_student_id = $1`, [s.onKeep.id, s.keepClassId]);
      const extra = s.rows.filter((r) => r.id !== s.onKeep.id).map((r) => r.id);
      if (extra.length) await client.query(`DELETE FROM enrolled_students WHERE enrolled_student_id = ANY($1::int[])`, [extra]);
    } else {
      // Not in the oldest: the best row moves there, any other is dropped.
      const best = s.rows.slice().sort((a, b) => (a.classId === s.keepClassId ? -1 : 1) - (b.classId === s.keepClassId ? -1 : 1) || a.enrollmentId - b.enrollmentId)[0];
      const extra = s.rows.filter((r) => r.id !== best.id).map((r) => r.id);
      if (extra.length) await client.query(`DELETE FROM enrolled_students WHERE enrolled_student_id = ANY($1::int[])`, [extra]);
      await client.query(`UPDATE enrolled_students SET enrollment_id = $2 WHERE enrolled_student_id = $1`, [best.id, keep]);
    }
  }
  // The merged enrollment lists the class every kept pupil is in.
  await client.query(
    `INSERT INTO enrolled_classes (enrollment_id, class_id)
     SELECT DISTINCT es.enrollment_id, es.class_id FROM enrolled_students es
      WHERE es.enrollment_id = $1 AND es.class_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM enrolled_classes k WHERE k.enrollment_id = es.enrollment_id AND k.class_id = es.class_id)`,
    [keep]
  );
  await client.query(`UPDATE promotion_schedule_audit SET enrollment_id = $1 WHERE enrollment_id = ANY($2::int[])`, [keep, others]).catch(() => {});
  await client.query(`DELETE FROM enrolled_classes WHERE enrollment_id = ANY($1::int[])`, [others]);
  await client.query(`DELETE FROM enrollments WHERE enrollment_id = ANY($1::int[]) AND organization_id = $2`, [others, dup.organizationId]);
  // The class history follows the class each pupil kept.
  const changed = plan.students.filter((s) => s.onKeep && s.onKeep.classId !== s.keepClassId).map((s) => s.studentId);
  if (changed.length) {
    await require("../utils/placements").reconcile(client, {
      organizationId: dup.organizationId, termId: dup.termId, studentIds: changed, reason: "Other", note: "Duplicate enrollment merged", source: "merge duplicate enrollments",
    });
  }
  return plan;
}

// Reports (and with `apply` merges) every term that has more than one enrollment.
async function mergeDuplicates(db, { schoolId = null, apply = false, log = () => {} } = {}) {
  const duplicates = await findDuplicates(db, schoolId);
  const report = { duplicates: [], merged: 0, indexMade: false };
  for (const dup of duplicates) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const detail = apply ? await mergeTerm(client, dup) : await planTerm(client, dup);
      if (apply) await client.query("COMMIT"); else await client.query("ROLLBACK");
      const item = {
        organizationId: dup.organizationId, termId: dup.termId, keep: detail.keep, merge: detail.others,
        pupilsMoving: detail.students.filter((s) => !s.onKeep).length,
        pupilsInBoth: detail.students.filter((s) => s.onKeep && s.rows.length > 1).length,
        pupilsInTwoClasses: detail.students.filter((s) => s.conflict).map((s) => ({ studentId: s.studentId, classes: s.classes, keepsClass: s.keepClassId })),
      };
      report.duplicates.push(item);
      if (apply) report.merged += 1;
      log(item);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  if (apply) {
    const left = await findDuplicates(db, null);
    if (!left.length) {
      const had = await db.query(`SELECT to_regclass('public.enrollments_one_per_term') IS NOT NULL AS there`);
      if (!had.rows[0].there) {
        await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS enrollments_one_per_term ON enrollments (organization_id, term_id)`);
        report.indexMade = true;
      }
    }
  }
  return report;
}

module.exports = { findDuplicates, planTerm, mergeDuplicates };

if (require.main === module) {
  const db = require("../config/db");
  const apply = process.argv.includes("--apply");
  const schoolId = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a))) || null;
  (async () => {
    const report = await mergeDuplicates(db, { schoolId, apply });
    if (!report.duplicates.length) console.log(`${schoolId ? `School ${schoolId}` : "Every school"}: no term has more than one enrollment.`);
    report.duplicates.forEach((d) => {
      console.log(`School ${d.organizationId}, term ${d.termId}: enrollments ${[d.keep, ...d.merge].join(", ")} -> keep ${d.keep}; ${d.pupilsMoving} pupils move, ${d.pupilsInBoth} are in both` +
        (d.pupilsInTwoClasses.length ? `; ${d.pupilsInTwoClasses.length} in two classes: ${d.pupilsInTwoClasses.map((p) => `student ${p.studentId} (${p.classes.join(" / ")}) keeps ${p.keepsClass}`).join("; ")}` : ""));
    });
    console.log(apply
      ? `Merged ${report.merged} term(s).${report.indexMade ? " Made the unique index enrollments_one_per_term." : ""}`
      : report.duplicates.length ? `Dry run: nothing changed. Add --apply to merge ${report.duplicates.length} term(s).` : "");
    await db.end?.();
  })().catch((error) => { console.error(error.message); process.exit(1); });
}
