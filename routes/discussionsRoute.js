"use strict";

// Class discussions (feature class_discussions): three doors, one for each kind of person.
//   /common/discussions         staff (isAuthenticated; every answer re-checks the class, school and role)
//   /student/discussions        students (isStudentAuthenticated)
//   /guardian/child/discussions parents (isGuardianAuthenticated), only discussions that include parents
// All three are mounted in server.js. The rules are in utils/classDiscussions.js.
const express = require("express");
const { isAuthenticated } = require("../middleware/middleware");
const { isStudentAuthenticated } = require("../middleware/studentAuthMiddleware");
const { isGuardianAuthenticated } = require("../middleware/guardianAuthMiddleware");

module.exports = (db) => {
  const c = require("../controllers/discussionsController")(db);
  const json = express.json({ limit: "32kb" });
  const id = ":id(\\d+)";

  const staff = express.Router();
  staff.use(isAuthenticated);
  staff.get("/class/:classId(\\d+)/list.json", c.staff.list);
  staff.get("/class/:classId(\\d+)/people.json", c.staff.people);
  staff.post("/class/:classId(\\d+)/create", json, c.staff.create);
  // Graded discussions (feature discussion_grading): set-up, the marking screen and its data.
  staff.get("/class/:classId(\\d+)/grading-options.json", c.staff.gradingOptionsForClass);
  staff.get("/grading/:id(\\d+)", c.staff.markingPage);
  staff.get("/review", c.staff.reviewPage);
  staff.get(`/${id}/grading-options.json`, c.staff.gradingOptions);
  staff.post(`/${id}/grading`, json, c.staff.gradingSave);
  staff.get(`/${id}/grading/data.json`, c.staff.markingData);
  staff.get(`/${id}/grading/student/:studentId(\\d+).json`, c.staff.markingStudent);
  staff.post(`/${id}/grading/save`, json, c.staff.markingSave);
  staff.post(`/${id}/grading/suggest-all`, json, c.staff.markingSuggestAll);
  staff.post(`/${id}/grading/approve`, json, c.staff.markingApprove);
  staff.get(`/${id}/state.json`, c.staff.detail);
  staff.get(`/${id}/posts.json`, c.staff.posts);
  staff.post(`/${id}/post`, c.takeFiles, c.staff.post);
  staff.post(`/${id}/hide`, json, c.staff.hide);
  staff.post(`/${id}/delete`, json, c.staff.deletePost);
  staff.post(`/${id}/uploads/start`, json, c.staff.uploadStart);
  staff.post(`/${id}/uploads/:uploadId(\\d+)/complete`, json, c.staff.uploadComplete);
  staff.post(`/${id}/uploads/:uploadId(\\d+)/poster`, c.takePoster, c.staff.uploadPoster);
  staff.post(`/${id}/uploads/:uploadId(\\d+)/cancel`, json, c.staff.uploadCancel);
  staff.post(`/${id}/status`, json, c.staff.status);
  staff.post(`/${id}/reopen`, json, c.staff.reopen);
  staff.post(`/${id}/pin`, json, c.staff.pin);
  staff.post(`/${id}/update`, json, c.staff.update);
  staff.get(`/${id}/members.json`, c.staff.members);
  staff.post(`/${id}/members`, json, c.staff.changeMembers);
  staff.post(`/${id}/dismiss`, json, c.staff.dismiss);
  staff.get(`/${id}/file/:attachmentId(\\d+)`, c.staff.file);

  const student = express.Router();
  student.use(isStudentAuthenticated);
  student.get("/", c.student.page);
  student.get("/list.json", c.student.list);
  student.get(`/${id}/state.json`, c.student.detail);
  student.get(`/${id}/posts.json`, c.student.posts);
  student.post(`/${id}/post`, c.takeFiles, c.student.post);
  student.post(`/${id}/report`, json, c.student.report);
  student.post(`/${id}/delete`, json, c.student.deletePost);
  student.post(`/${id}/uploads/start`, json, c.student.uploadStart);
  student.post(`/${id}/uploads/:uploadId(\\d+)/complete`, json, c.student.uploadComplete);
  student.post(`/${id}/uploads/:uploadId(\\d+)/poster`, c.takePoster, c.student.uploadPoster);
  student.post(`/${id}/uploads/:uploadId(\\d+)/cancel`, json, c.student.uploadCancel);
  student.get(`/${id}/file/:attachmentId(\\d+)`, c.student.file);

  const parent = express.Router();
  parent.use(isGuardianAuthenticated);
  parent.get("/", c.parent.page);
  parent.get("/list.json", c.parent.list);
  parent.get(`/${id}/state.json`, c.parent.detail);
  parent.get(`/${id}/posts.json`, c.parent.posts);
  parent.post(`/${id}/post`, c.takeFiles, c.parent.post);
  parent.post(`/${id}/report`, json, c.parent.report);
  parent.post(`/${id}/delete`, json, c.parent.deletePost);
  parent.post(`/${id}/uploads/start`, json, c.parent.uploadStart);
  parent.post(`/${id}/uploads/:uploadId(\\d+)/complete`, json, c.parent.uploadComplete);
  parent.post(`/${id}/uploads/:uploadId(\\d+)/poster`, c.takePoster, c.parent.uploadPoster);
  parent.post(`/${id}/uploads/:uploadId(\\d+)/cancel`, json, c.parent.uploadCancel);
  parent.get(`/${id}/file/:attachmentId(\\d+)`, c.parent.file);

  return { staff, student, parent };
};
