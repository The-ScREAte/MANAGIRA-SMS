const test = require("node:test");
const assert = require("node:assert/strict");

const tpl = require("../utils/reportTemplate");
const fields = require("../utils/reportFields");

const ctx = { locals: { orgName: "Oak", term: { term_name: "T1", start_date: "2027-01-05" } }, date: (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v || ""), classSize: 3 };
const student = {
  student_id: 1, first_name: "Ann", last_name: "Lee",
  details: { dob: "2015-09-03", gender: "Female", hometown: "Accra", address: "1 Road", email: "a@x.org" },
  profileFields: { t_shirt_size: "M", is_vegetarian: "Yes" },
  guardians: [
    { id: 5, name: "Mary Lee", first_name: "Mary", last_name: "Lee", relationship: "Mother", phone: "555", email: "m@x.org", address: "2 St", fields: { work_phone: "777" } },
    { id: 6, name: "Joe Lee", first_name: "Joe", last_name: "Lee", relationship: "", phone: "", email: "", address: "", fields: {} },
  ],
  classTeachers: { main: "Ms Rivera", assistants: ["Mr Chen", "Ms Okoye"], mainPhone: "555-0100", assistantPhones: ["555-0101", "555-0102"] },
  bus: { bus: "Bus 4", route: "North", stop: "Maple", pickup: "07:20", dropoff: "15:40" },
  familyFiles: 2,
  customSections: [{ name: "Effort", rows: [{ label: "Level", value: "High" }] }],
  formAnswers: [{ name: "Reading", rows: [{ label: "Letters from", value: "A to M" }] }],
  attendance: { presentDays: 45, totalDays: 50 },
  subjects: [{ subject_name: "Math", teacherName: "Mr Chen" }],
};
const get = (token, sub) => tpl.__resolve(token, ctx, student, sub, 1);

test("student details and profile fields", () => {
  assert.equal(get("student.date_of_birth"), "2015-09-03");
  assert.match(get("student.age"), /^\d+$/);
  assert.equal(get("student.gender"), "Female");
  assert.equal(get("student.hometown"), "Accra");
  assert.equal(get("student.field[T-shirt size]"), "M");
  assert.equal(get("student.field[Is vegetarian]"), "Yes");
  assert.equal(get("student.field[Missing]"), "");
  assert.equal(get("student.files_count"), "2");
});

test("guardians: first, numbered, contact card and all", () => {
  assert.equal(get("guardian.name"), "Mary Lee");
  assert.equal(get("guardian.relationship"), "Mother");
  assert.equal(get("guardian.phone"), "555");
  assert.equal(get("guardian[2].name"), "Joe Lee");
  assert.equal(get("guardian[3].name"), "");
  assert.equal(get("guardian.field[Work phone]"), "777");
  assert.equal(get("guardians.all"), "Mary Lee, Joe Lee");
});

test("teachers, bus, subject teacher, attendance %, term start, forms", () => {
  assert.equal(get("teacher.main"), "Ms Rivera");
  assert.equal(get("teacher.assistants"), "Mr Chen, Ms Okoye");
  assert.equal(get("teacher.all"), "Ms Rivera, Mr Chen, Ms Okoye");
  assert.equal(get("teacher.main_phone"), "555-0100");
  assert.equal(get("teacher.assistant_phones"), "555-0101, 555-0102");
  assert.equal(fields.needs("{{teacher.assistant_phones}}").teachers, true);
  assert.equal(fields.needs("{{teacher.assistant_phones}}").phone, true);
  assert.equal(get("transport.stop"), "Maple");
  assert.equal(get("transport.pickup_time"), "07:20");
  assert.equal(get("subject.teacher", student.subjects[0]), "Mr Chen");
  assert.equal(get("subject[Math].teacher"), "Mr Chen");
  assert.equal(get("attendance.percent"), "90%");
  assert.equal(get("term.starts"), "2027-01-05");
  assert.equal(get("form[Effort].Level"), "High");
  assert.equal(get("form[Reading].Letters from"), "A to M");
});

test("fields are listed with examples and the school's own groups follow", () => {
  const groups = tpl.fieldGroupsFor([], { extra: [{ group: "Bus", fields: [["transport.bus", "Bus", "Bus 4"]] }] });
  const names = groups.map((g) => g.group);
  ["Teachers", "Parents & guardians", "Second parent or guardian", "Bus"].forEach((n) => assert.ok(names.includes(n), n));
  assert.ok(groups.every((g) => g.fields.every((f) => f[0] && f[1])));
  // Every listed token resolves to a string (never throws) for a student with no data.
  groups.forEach((g) => g.fields.forEach(([token]) => { assert.doesNotThrow(() => tpl.__resolve(token, ctx, { student_id: 2 }, null, 1)); }));
});

test("a template loads only the kinds of data its fields name", () => {
  const n = fields.needs(JSON.stringify({ cells: { A1: "{{student.name}} {{guardian.name}} {{subject.teacher}}" } }));
  assert.deepEqual(Object.entries(n).filter(([, v]) => v).map(([k]) => k).sort(), ["guardians", "subjectTeachers"]);
  assert.ok(Object.values(fields.needs("{{student.name}} {{subject.name}}")).every((v) => !v));
  assert.ok(fields.needs("{{guardian[2].field[Work phone]}}").contacts);
});

test("staff-only student fields are never offered", () => {
  ["Race", "Ethnicity", "Locker combination", "SSN", "Student PIN", "IEP", "Foster care", "Homeless (McKinney-Vento)"].forEach((l) => assert.ok(fields.SENSITIVE.test(l), l));
  ["T-shirt size", "Allergies note", "Hometown"].forEach((l) => assert.ok(!fields.SENSITIVE.test(l), l));
});
