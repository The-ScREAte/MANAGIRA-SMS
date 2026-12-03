const test = require("node:test");
const assert = require("node:assert/strict");
const { normalize, linesFor } = require("../utils/reportClassTeachers");

const info = {
  main: [{ id: 1, name: "Ms Rivera", phone: "555-0100" }],
  assistants: [{ id: 2, name: "Mr Chen", phone: "555-0101" }],
  subjects: [
    { id: 10, name: "Mathematics", teachers: [{ id: 3, name: "Mr Osei", phone: "555-0103" }] },
    { id: 11, name: "Science", teachers: [{ id: 1, name: "Ms Rivera", phone: "555-0100" }] },
    { id: 12, name: "French", teachers: [] },
  ],
  phoneShared: true,
};

test("off until ticked; main and assistants on by default", () => {
  assert.deepEqual(normalize(undefined), { enabled: false, main: true, assistants: true, subjectIds: [], phone: false });
  assert.deepEqual(linesFor(info, undefined), []);
  assert.deepEqual(linesFor(info, { enabled: true }).map((l) => [l.role, l.name, l.phone]), [["Class teacher", "Ms Rivera", ""], ["Assistant teacher", "Mr Chen", ""]]);
});

test("chosen subject teachers, a teacher listed once, phones only where the class shares them", () => {
  const set = { enabled: true, main: true, assistants: false, subjectIds: [10, 11, 12, "x"], phone: true };
  assert.deepEqual(linesFor(info, set).map((l) => [l.role, l.name, l.phone]), [["Class teacher · Science", "Ms Rivera", "555-0100"], ["Mathematics teacher", "Mr Osei", "555-0103"]]);
  assert.ok(linesFor({ ...info, phoneShared: false }, set).every((l) => l.phone === ""));
});
