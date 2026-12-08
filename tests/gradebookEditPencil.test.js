"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("the gradebook heading has a pencil beside Out of, only for people who can manage assessments", () => {
  const view = read("views/common/assessment.ejs");
  assert.match(view, /locals\.canModifyAssessments && assessment\.group_id && !_gbIsDisc/);
  assert.match(view, /class="gb-edit-btn"[\s\S]*?data-gb-url="<%= modifyAssessmentUrl\(assessment\.group_id\) %>"/);
  const controller = read("controllers/commonController.js");
  assert.match(controller, /canModifyAssessments,\s*\n\s*modifyAssessmentUrl,/);
});

test("the pencil asks first, then opens the edit page in the shared side panel", () => {
  const js = read("public/js/gradebookFlow.js");
  assert.match(js, /Edit this assessment\?/);
  assert.match(js, /You are about to edit/);
  assert.match(js, /data-drawer', 'Edit assessment'/);
  assert.match(js, /Scores entered/);
});
