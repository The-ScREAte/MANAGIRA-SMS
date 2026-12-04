const express = require("express");
const router = express.Router();
const { isStudentAuthenticated } = require("../middleware/studentAuthMiddleware");
const studentController = require("../controllers/studentController");

const STUDENT_TESTING_ROOM_FEATURE_NAMES = [
  "Set Assessment Questions",
  "Assessment Questions",
];

function hasStudentTestingRoomFeature(req) {
  const allowedFeatures = Array.isArray(req?.session?.allowedFeatures)
    ? req.session.allowedFeatures
    : [];
  if (!allowedFeatures.length) return false;

  const normalized = new Set(
    allowedFeatures.map((featureName) => String(featureName || "").trim().toLowerCase())
  );

  return STUDENT_TESTING_ROOM_FEATURE_NAMES.some((featureName) =>
    normalized.has(String(featureName || "").trim().toLowerCase())
  );
}

function requireStudentTestingRoomFeature(req, res, next) {
  if (hasStudentTestingRoomFeature(req)) {
    return next();
  }

  const acceptsJson = String(req.get("accept") || "").toLowerCase().includes("application/json");
  if (req.xhr || acceptsJson) {
    return res.status(403).json({
      success: false,
      error: "Testing Room is not enabled for this organization.",
    });
  }

  req.flash("error", "Testing Room is not enabled for your organization.");
  return res.redirect("/student/dashboard");
}

module.exports = (db) => {
  router.get("/dashboard", isStudentAuthenticated, (req, res) =>
    studentController.dashboardGet(req, res, db)
  );

  const familyCalendar = require("../controllers/familyCalendarController");
  router.get("/family-details", isStudentAuthenticated, require("../controllers/familyDetailsController").studentGet);
  router.get("/activities", isStudentAuthenticated, require("../controllers/familyActivitiesController").studentPage);
  // The class agenda the student's class shares with students, with their own tick-offs (feature class_agenda).
  // The lesson plans the student's teachers shared with students (feature lesson_notes), read only.
  router.get("/lesson-plans", isStudentAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").students.page(req, res));
  router.get("/lesson-plans/list.json", isStudentAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").students.list(req, res));
  router.get("/lesson-plan/:noteId(\\d+)", isStudentAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").students.plan(req, res));
  router.get("/lesson-plan/:noteId(\\d+)/file/:fileId(\\d+)", isStudentAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").students.file(req, res));
  router.get("/agenda", isStudentAuthenticated, (req, res) => require("../controllers/classAgendaController").studentPage(req, res));
  router.get("/agenda/feed", isStudentAuthenticated, (req, res) => require("../controllers/classAgendaController").studentFeed(req, res));
  router.post("/agenda/tick", isStudentAuthenticated, express.json({ limit: "2kb" }), (req, res) => require("../controllers/classAgendaController").studentTick(req, res));
  // A student's own settings (appearance; it isn't in the menu any more).
  router.get("/settings", isStudentAuthenticated, (req, res) => res.render("student/settings", { title: "Settings" }));
  // Forms the school asks the student to fill in, and ones it shares.
  const customForms = require("../controllers/customFormsController");
  const { upload } = require("../middleware/s3Upload");
  router.get("/forms", isStudentAuthenticated, (req, res) => customForms.studentPage(req, res, db));
  // Approvals the school asks a student for (feature form_flows).
  const formFlow = require("../controllers/formFlowController");
  router.get("/forms/flow/waiting.json", isStudentAuthenticated, (req, res) => formFlow.studentWaiting(req, res, db));
  router.get("/forms/flow/task/:taskId(\\d+).json", isStudentAuthenticated, (req, res) => formFlow.studentTask(req, res, db));
  router.post("/forms/flow/task/:taskId(\\d+)/act", isStudentAuthenticated, express.json({ limit: "20kb" }), (req, res) => formFlow.studentAct(req, res, db));
  // The dashboard's Requests and Bus reports tabs (feature portal_requests).
  router.get("/requests", isStudentAuthenticated, (req, res) => require("../controllers/portalRequestsController").student(req, res, db));
  router.get("/bus-reports", isStudentAuthenticated, (req, res) => require("../controllers/portalRequestsController").studentBusReports(req, res, db));
  router.post("/forms/:sectionId(\\d+)", isStudentAuthenticated, express.json({ limit: "512kb" }), (req, res) => customForms.studentSave(req, res, db));
  router.post("/forms/:sectionId(\\d+)/upload", isStudentAuthenticated, upload.single("file"), (req, res) => customForms.studentUpload(req, res, db));
  // The student's own portfolio, a folder per term.
  const portfolioController = require("../controllers/portfolioController");
  router.get("/portfolio", isStudentAuthenticated, (req, res) => portfolioController.studentPage(req, res, db));
  router.get("/portfolio/test/:attemptId(\\d+)", isStudentAuthenticated, (req, res) => portfolioController.studentTest(req, res, db));
  router.get("/portfolio/report-card/:id(\\d+)", isStudentAuthenticated, (req, res) => portfolioController.studentReportCard(req, res, db));
  router.get("/portfolio/file/:id(\\d+)", isStudentAuthenticated, (req, res) => portfolioController.studentFile(req, res, db));
  // One of the student's teachers, as a card in the drawer (their subjects and email only).
  router.get("/person-card/teacher/:id(\\d+)", isStudentAuthenticated, (req, res) => require("../controllers/personCardController").teacherForStudent(req, res, db));
  router.get("/calendar", isStudentAuthenticated, (req, res) => familyCalendar.studentPage(req, res, db));
  router.get("/calendar/feed", isStudentAuthenticated, (req, res) => familyCalendar.studentFeed(req, res, db));
  router.get("/calendar/sync", isStudentAuthenticated, (req, res) => familyCalendar.studentSync(req, res, db));
  router.post("/calendar/sync/reset", isStudentAuthenticated, (req, res) => familyCalendar.studentReset(req, res, db));

  router.get("/testing-room", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.testingRoomGet(req, res, db)
  );

  router.get("/testing-room/:assessmentId", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.takeAssessmentGet(req, res, db)
  );

  router.get("/testing-room/result/:attemptId(\\d+)", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.testResultGet(req, res, db)
  );

  router.get("/testing-room/:assessmentId(\\d+)/resource/:fileId(\\d+)", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.testingRoomResourceGet(req, res, db)
  );

  router.get("/testing-room/:assessmentId(\\d+)/lesson-note/:resourceId(\\d+)", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.testingRoomLessonNoteGet(req, res, db)
  );
  router.get("/testing-room/:assessmentId(\\d+)/lesson-note/:resourceId(\\d+)/file/:fileId(\\d+)", isStudentAuthenticated, requireStudentTestingRoomFeature, (req, res) =>
    studentController.testingRoomLessonNoteFileGet(req, res, db)
  );

  router.post("/testing-room/:assessmentId/autosave", isStudentAuthenticated, requireStudentTestingRoomFeature, express.json(), (req, res) =>
    studentController.saveAssessmentDraftPost(req, res, db)
  );

  router.post("/testing-room/:assessmentId/start", isStudentAuthenticated, requireStudentTestingRoomFeature, express.json(), (req, res) =>
    studentController.startAssessmentAttemptPost(req, res, db)
  );

  router.post("/testing-room/:assessmentId/lock", isStudentAuthenticated, requireStudentTestingRoomFeature, express.json(), (req, res) =>
    studentController.lockAssessmentAttemptPost(req, res, db)
  );

  router.post("/testing-room/:assessmentId/submit", isStudentAuthenticated, requireStudentTestingRoomFeature, express.urlencoded({ extended: true }), (req, res) =>
    studentController.submitAssessmentPost(req, res, db)
  );

  return router;
};

