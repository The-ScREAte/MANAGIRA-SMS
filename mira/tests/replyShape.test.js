const test = require("node:test");
const assert = require("node:assert/strict");
const { shapeReply } = require("../services/replyShape");

test("headings become bold lines", () => {
  assert.equal(shapeReply("## Summary\n31 students are in 6A."), "**Summary**\n31 students are in 6A.");
  assert.equal(shapeReply("### Next steps ###\nOpen Class Tools."), "**Next steps**\nOpen Class Tools.");
});
test("closing filler goes, a real next step stays", () => {
  assert.equal(shapeReply("31 students are in 6A.\n\nLet me know if you need anything else!"), "31 students are in 6A.");
  assert.equal(shapeReply("31 students are in 6A. Feel free to ask if you have questions."), "31 students are in 6A.");
  assert.equal(shapeReply("It's ready. Hope this helps!"), "It's ready.");
  assert.equal(shapeReply("31 students are in 6A.\n\nWant me to list the ones who are absent today?"), "31 students are in 6A.\n\nWant me to list the ones who are absent today?");
});
test("a leading Done goes unless a change was confirmed and read back", () => {
  assert.equal(shapeReply("Done. The event is ready to preview."), "The event is ready to preview.");
  assert.equal(shapeReply("**Done** - I made the class."), "I made the class.");
  assert.equal(shapeReply("Done. The class was created.", { changeConfirmed: true }), "Done. The class was created.");
  assert.equal(shapeReply("Done with the term on Friday, so plan ahead."), "Done with the term on Friday, so plan ahead.");
});
test("it never adds anything and leaves an empty reply alone", () => {
  assert.equal(shapeReply(""), "");
  assert.equal(shapeReply("Plain answer."), "Plain answer.");
});
