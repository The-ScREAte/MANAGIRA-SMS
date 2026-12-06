// The gradebook: posted grades are greyed out and change only behind a deliberate click; waiting, new and suggested
// cells stay as they are; the box, its dot and its message icon are centred together. And the new-test flow stays in the
// side panel: Management loads the flow script, so "Add questions now?" and the builder open there, never as a page.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("every gradebook cell is one row: the dot, the box and the message icon", () => {
  const view = read("views/common/assessment.ejs");
  assert.match(view, /<div class="gb-row">/);
  // the answer chip is read from the cell, not from the box's parent
  assert.match(view, /input\.closest && input\.closest\('td'\)/);
  const css = read("public/css/gradebookFlow.css");
  assert.match(css, /td\.gb-cell > \.gb-row > \.gb-dot \{[^}]*right: 100%/);
  assert.match(css, /td\.gb-cell > \.gb-row > button\.gb-msg \{[^}]*left: 100%/);
});

test("only posted cells are greyed and locked; a click asks 'This grade is posted. Change it?' first", () => {
  const js = read("public/js/gradebookFlow.js");
  assert.match(js, /td\.gb-cell\[data-gb-state="posted"\]/);
  assert.doesNotMatch(js, /data-gb-state="(waiting|new|suggested)"\]'\)\.forEach\(lockPosted/);
  assert.match(js, /This grade is posted\. Change it\?/);
  assert.match(js, /readOnly = true/);
  // a column just posted locks its cells too
  assert.match(js, /lockPosted\(cell\)/);
  const css = read("public/css/gradebookFlow.css");
  assert.match(css, /td\.gb-cell\.gb-posted/);
});

test("Management loads the assessments flow, so a new test offers its questions in the side panel", () => {
  const view = read("views/common/manageAssessment.ejs");
  assert.match(view, /<script src="<%= assetUrl\('\/js\/assessmentFlow\.js'\) %>" defer><\/script>/);
  assert.doesNotMatch(view, /if \(locals\.assessmentFlow\)/);
  // reusing a set from the panel stays in the panel
  assert.match(read("views/common/allClassAssessmentExams.ejs"), /QuestionBuilderFlow\.afterSave\(\{ message: result\.message \|\| 'Questions reused\.' \}\)/);
});
