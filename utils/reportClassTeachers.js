"use strict";

// Teachers on a report card (Report Settings › What prints › Class teachers, per class and term,
// display_settings.sections.classTeachers): the class's main teacher and assistant teachers (both
// ticked by default once the section is on), the teachers of the subjects the school picks, and
// their phones when asked. A printed card goes to families, so a phone prints only where the class
// shares Teacher's phone with parents (Class settings › Share with), the same rule as the report
// template's {{teacher.main_phone}}. Never drivers, people on hold, removed accounts or Managira's roles.

const SCHOOL_ROLES = ["manager", "supervisor", "teacher"];
const nameOf = (row) => [row.first_name, row.last_name].filter(Boolean).join(" ").trim();

// The saved choice, with its defaults: off until ticked; main and assistants on; no subject teachers; no phones.
function normalize(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const ids = Array.isArray(r.subjectIds) ? r.subjectIds : [];
  return {
    enabled: r.enabled === true,
    main: r.main !== false,
    assistants: r.assistants !== false,
    subjectIds: [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 200),
    phone: r.phone === true,
  };
}

// Map(classId -> { main: [person], assistants: [person], subjects: [{ id, name, teachers: [person] }], phoneShared })
// for the given classes, in two reads. person = { id, name, phone }.
async function forClasses(db, organizationId, classIds) {
  const ids = [...new Set((classIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const out = new Map(ids.map((id) => [id, { main: [], assistants: [], subjects: [], phoneShared: false }]));
  if (!ids.length) return out;
  const assistantReady = await require("./mainTeacher").assistantReady(db).catch(() => false);
  const person = (r) => ({ id: Number(r.user_id), name: nameOf(r) || "Teacher", phone: String(r.phone_number || "").trim() });
  const staffOk = `COALESCE(u.on_hold, FALSE) = FALSE AND u.removed_at IS NULL AND LOWER(COALESCE(u.account_type::text, '')) = ANY($3::text[])`;
  const [leads, taught, shares] = await Promise.all([
    db.query(
      `SELECT uc.class_id, u.user_id, u.first_name, u.last_name, u.phone_number,
              BOOL_OR(COALESCE(uc.main, FALSE)) AS main,
              ${assistantReady ? "BOOL_OR(COALESCE(uc.assistant, FALSE))" : "FALSE"} AS assistant
         FROM user_classes uc
         JOIN users u ON u.user_id = uc.user_id AND u.organization_id = $1
        WHERE uc.class_id = ANY($2::int[]) AND ${staffOk}
          AND (COALESCE(uc.main, FALSE)${assistantReady ? " OR COALESCE(uc.assistant, FALSE)" : ""})
        GROUP BY uc.class_id, u.user_id, u.first_name, u.last_name, u.phone_number
        ORDER BY LOWER(u.first_name), LOWER(u.last_name), u.user_id`,
      [organizationId, ids, SCHOOL_ROLES]
    ),
    db.query(
      `SELECT s.class_id, s.subject_id, s.subject_name, u.user_id, u.first_name, u.last_name, u.phone_number
         FROM subjects s
         LEFT JOIN user_subjects us ON us.subject_id = s.subject_id
         LEFT JOIN users u ON u.user_id = us.user_id AND u.organization_id = $1 AND ${staffOk}
        WHERE s.organization_id = $1 AND s.class_id = ANY($2::int[]) AND s.obsolete_at IS NULL
        ORDER BY LOWER(s.subject_name), s.subject_id, LOWER(u.first_name), LOWER(u.last_name)`,
      [organizationId, ids, SCHOOL_ROLES]
    ),
    require("./classSettings").settingsForClasses(db, organizationId, ids).catch(() => new Map()),
  ]);
  leads.rows.forEach((r) => {
    const c = out.get(Number(r.class_id)); if (!c) return;
    if (r.main) c.main.push(person(r)); else if (r.assistant) c.assistants.push(person(r));
  });
  taught.rows.forEach((r) => {
    const c = out.get(Number(r.class_id)); if (!c) return;
    let subject = c.subjects.find((s) => s.id === Number(r.subject_id));
    if (!subject) c.subjects.push(subject = { id: Number(r.subject_id), name: String(r.subject_name || "").trim(), teachers: [] });
    if (r.user_id && !subject.teachers.some((t) => t.id === Number(r.user_id))) subject.teachers.push(person(r));
  });
  ids.forEach((id) => {
    const s = shares.get(id);
    out.get(id).phoneShared = Boolean(s && s.parents && s.parents.teacherPhone === true);
  });
  return out;
}

// What prints for one class: [{ role, name, phone }], in order main, assistants, then the chosen
// subjects' teachers ("Mathematics teacher"). A teacher already listed for the class isn't repeated
// for a subject; that subject is added to their line instead.
function linesFor(info, rawSettings) {
  const settings = normalize(rawSettings);
  if (!settings.enabled || !info) return [];
  const phoneOn = settings.phone && info.phoneShared;
  const lines = [];
  const add = (p, role) => {
    const seen = lines.find((l) => l.id === p.id);
    if (seen) { seen.role += " · " + role.replace(/ teacher$/, ""); return; }
    lines.push({ id: p.id, role, name: p.name, phone: phoneOn ? p.phone : "" });
  };
  if (settings.main) info.main.forEach((p) => add(p, "Class teacher"));
  if (settings.assistants) info.assistants.forEach((p) => add(p, "Assistant teacher"));
  const chosen = new Set(settings.subjectIds);
  info.subjects.filter((s) => chosen.has(s.id)).forEach((s) => s.teachers.forEach((p) => add(p, s.name + " teacher")));
  return lines;
}

module.exports = { normalize, forClasses, linesFor };
