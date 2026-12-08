const express = require("express");
const router = express.Router();
const { isGuardianAuthenticated } = require("../middleware/guardianAuthMiddleware");
const guardianController = require("../controllers/guardianController");
const financeController = require("../controllers/financeController");
const { upload } = require("../middleware/s3Upload");
const { hasPaygiraFeature } = require("../utils/paygiraAccess");
const parentHub = require("../controllers/parentHubController");

module.exports = (db) => {
  // A linked child at another school opens in that school (feature family_link).
  const followChild = require("../utils/familyLink").followChild(db);
  router.use(["/child", "/academic-details", "/calendar", "/reports"], followChild);
  router.get("/dashboard", isGuardianAuthenticated, (req, res) =>
    guardianController.dashboardGet(req, res, db)
  );

  // Emergency & pickup details the school shares with parents: see and update their own.
  const familyDetails = require("../controllers/familyDetailsController");
  router.get("/family-details", isGuardianAuthenticated, familyDetails.parentGet);
  router.get("/activities", isGuardianAuthenticated, require("../controllers/familyActivitiesController").guardianPage);
  router.post("/family-details", isGuardianAuthenticated, express.json(), familyDetails.parentSave);

  router.get("/child", isGuardianAuthenticated, (req, res) => parentHub.hub(req, res, db));
  router.get("/child/counts", isGuardianAuthenticated, (req, res) => parentHub.counts(req, res, db));
  router.get("/child/schedule", isGuardianAuthenticated, (req, res) => parentHub.schedule(req, res, db));
  router.get("/child/activities", isGuardianAuthenticated, (req, res) => parentHub.activities(req, res, db));
  router.get("/child/teachers", isGuardianAuthenticated, (req, res) => parentHub.teachers(req, res, db));
  // The class agenda a child's class shares with parents (feature class_agenda): read only.
  // The lesson plans a child's teachers shared with the family (feature lesson_notes): a page, its list, one plan and its files, read only.
  router.get("/child/lesson-plans", isGuardianAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").parents.page(req, res));
  router.get("/child/lesson-plans/list.json", isGuardianAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").parents.list(req, res));
  router.get("/child/lesson-plan/:noteId(\\d+)", isGuardianAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").parents.plan(req, res));
  router.get("/child/lesson-plan/:noteId(\\d+)/file/:fileId(\\d+)", isGuardianAuthenticated, (req, res) => require("../controllers/familyLessonPlansController").parents.file(req, res));
  router.get("/child/agenda", isGuardianAuthenticated, (req, res) => require("../controllers/classAgendaController").parentPage(req, res));
  router.get("/child/agenda/feed", isGuardianAuthenticated, (req, res) => require("../controllers/classAgendaController").parentFeed(req, res));
  router.post("/child/agenda/tick", isGuardianAuthenticated, express.json({ limit: "2kb" }), (req, res) => require("../controllers/classAgendaController").parentTick(req, res));
  router.get("/child/lunch", isGuardianAuthenticated, (req, res) => parentHub.lunch(req, res, db));
  router.post("/child/lunch/note", isGuardianAuthenticated, express.json({ limit: "4kb" }), (req, res) => parentHub.lunchNote(req, res, db));
  router.get("/child/alerts", isGuardianAuthenticated, (req, res) => parentHub.alerts(req, res, db));
  // One sign-in for children at several schools (feature family_link, utils/familyLink.js).
  const familyLinkController = require("../controllers/familyLinkController");
  router.post("/family/open", isGuardianAuthenticated, express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => familyLinkController.open(req, res, db));
  router.post("/family/answer", isGuardianAuthenticated, express.json({ limit: "2kb" }), (req, res) => familyLinkController.answer(req, res, db));
  router.post("/family/confirm/send", isGuardianAuthenticated, express.json({ limit: "2kb" }), (req, res) => familyLinkController.sendCode(req, res, db));
  router.post("/family/confirm", isGuardianAuthenticated, express.json({ limit: "2kb" }), (req, res) => familyLinkController.confirm(req, res, db));
  // Requests: forms the school asks the family to fill in, new and sent (feature portal_requests).
  router.get("/requests", isGuardianAuthenticated, (req, res) => require("../controllers/portalRequestsController").guardian(req, res, db));
  router.get("/child/homework", isGuardianAuthenticated, (req, res) => parentHub.homework(req, res, db));
  router.get("/child/testing-room", isGuardianAuthenticated, (req, res) => parentHub.testingRoom(req, res, db));
  router.get("/child/result/:attemptId(\\d+)", isGuardianAuthenticated, (req, res) => parentHub.result(req, res, db));
  router.get("/child/documents", isGuardianAuthenticated, (req, res) => parentHub.documents(req, res, db));
  router.get("/child/work/:setId", isGuardianAuthenticated, (req, res) => parentHub.work(req, res, db));
  router.get("/child/file/:fileId", isGuardianAuthenticated, (req, res) => parentHub.file(req, res, db));
  // A lesson plan a teacher added as a resource (feature lesson_notes), read only, and the files inside it.
  router.get("/child/lesson-note/:resourceId(\\d+)", isGuardianAuthenticated, (req, res) => parentHub.lessonNote(req, res, db));
  router.get("/child/lesson-note/:resourceId(\\d+)/file/:fileId(\\d+)", isGuardianAuthenticated, (req, res) => parentHub.lessonNoteFile(req, res, db));
  router.get("/child/student-file/:documentId(\\d+)", isGuardianAuthenticated, (req, res) => parentHub.studentFile(req, res, db));
  // Forms the school asks the family to fill in, and ones it shares.
  const customForms = require("../controllers/customFormsController");
  router.get("/child/forms", isGuardianAuthenticated, (req, res) => customForms.guardianPage(req, res, db));
  // Approvals the school asks a parent for (feature form_flows).
  const formFlow = require("../controllers/formFlowController");
  router.get("/forms/flow/waiting.json", isGuardianAuthenticated, (req, res) => formFlow.parentWaiting(req, res, db));
  router.get("/forms/flow/task/:taskId(\\d+).json", isGuardianAuthenticated, (req, res) => formFlow.parentTask(req, res, db));
  router.post("/forms/flow/task/:taskId(\\d+)/act", isGuardianAuthenticated, express.json({ limit: "20kb" }), (req, res) => formFlow.parentAct(req, res, db));
  router.post("/child/forms/:sectionId(\\d+)", isGuardianAuthenticated, express.json({ limit: "512kb" }), (req, res) => customForms.guardianSave(req, res, db));
  router.post("/child/forms/:sectionId(\\d+)/upload", isGuardianAuthenticated, upload.single("file"), (req, res) => customForms.guardianUpload(req, res, db));
  // The child's portfolio, a folder per term.
  const portfolioController = require("../controllers/portfolioController");
  router.get("/child/portfolio", isGuardianAuthenticated, (req, res) => portfolioController.guardianPage(req, res, db));
  router.get("/child/portfolio/test/:attemptId(\\d+)", isGuardianAuthenticated, (req, res) => portfolioController.guardianTest(req, res, db));
  const familyCalendar = require("../controllers/familyCalendarController");
  router.get("/calendar", isGuardianAuthenticated, (req, res) => familyCalendar.guardianPage(req, res, db));
  router.get("/calendar/feed", isGuardianAuthenticated, (req, res) => familyCalendar.guardianFeed(req, res, db));
  router.get("/calendar/sync", isGuardianAuthenticated, (req, res) => familyCalendar.guardianSync(req, res, db));
  router.post("/calendar/sync/reset", isGuardianAuthenticated, (req, res) => familyCalendar.guardianReset(req, res, db));

  router.get("/academic-details", isGuardianAuthenticated, (req, res) =>
    guardianController.academicDetailsGet(req, res, db)
  );

  router.get("/student", isGuardianAuthenticated, (req, res) =>
    guardianController.studentDetailsGet(req, res, db)
  );


  router.get('/student-report-cards', isGuardianAuthenticated, (req, res) =>
    guardianController.studentReportCardsListGet(req, res, db)
  );

  router.get('/student-report-cards/:id/pdf', isGuardianAuthenticated, (req, res) =>
    guardianController.studentReportCardPdfGet(req, res, db)
  );

  router.get("/settings", isGuardianAuthenticated, (req, res) =>
    guardianController.settingsGet(req, res, db)
  );

  router.post("/settings", 
    isGuardianAuthenticated,
    upload.fields([
      { name: 'guardianImage', maxCount: 1 },
      { name: 'studentImage', maxCount: 1 }
    ]),
    (req, res) => guardianController.settingsPost(req, res, db)
  );

  router.post("/settings/notifications", isGuardianAuthenticated, require("../utils/jsonSaves"), (req, res) =>
    guardianController.notificationsPost(req, res, db)
  );

  router.get("/report", isGuardianAuthenticated, (req, res) =>
    guardianController.reportGet(req, res, db)
  );

  router.post("/report", isGuardianAuthenticated, (req, res) =>
    guardianController.reportPost(req, res, db)
  );

  // Ticketing/Reports routes
  router.get("/reports", isGuardianAuthenticated, (req, res) =>
    guardianController.reportsListGet(req, res, db)
  );

  router.get("/reports/new", isGuardianAuthenticated, (req, res) =>
    guardianController.reportNewGet(req, res, db)
  );

  router.get("/reports/student-staff", isGuardianAuthenticated, (req, res) =>
    guardianController.getStudentStaff(req, res, db)
  );

  router.post("/reports/create", isGuardianAuthenticated, (req, res) =>
    guardianController.reportCreatePost(req, res, db)
  );

  router.get("/reports/:id", isGuardianAuthenticated, (req, res) =>
    guardianController.reportDetailsGet(req, res, db)
  );

  router.get("/reports/:id/cc", isGuardianAuthenticated, (req, res) =>
    guardianController.reportCcRecipientsGet(req, res, db)
  );

  router.post("/reports/:id/reply", isGuardianAuthenticated, (req, res) =>
    guardianController.reportReplyPost(req, res, db)
  );

  router.post("/reports/:id/replies/:replyId/delete", isGuardianAuthenticated, (req, res) =>
    guardianController.reportReplyDeletePost(req, res, db)
  );

  router.post("/reports/:id/delete", isGuardianAuthenticated, (req, res) =>
    guardianController.reportDeletePost(req, res, db)
  );

  // Pending student management routes
  router.get("/edit-pending-student", isGuardianAuthenticated, (req, res) =>
    guardianController.editPendingStudentGet(req, res, db)
  );

  router.post("/edit-pending-student", 
    isGuardianAuthenticated,
    upload.single('studentImage'),
    (req, res) => guardianController.editPendingStudentPost(req, res, db)
  );

  router.post("/withdraw-pending-student", isGuardianAuthenticated, (req, res) =>
    guardianController.withdrawPendingStudent(req, res, db)
  );

  // ===== PayGira (parent-facing payments) =====
  // PayGira is a premium plan add-on. A guardian only sees/uses it when their
  // school's plan includes the "PayGira" feature.
  const requireGuardianPaygira = async (req, res, next) => {
    try {
      const enabled = await hasPaygiraFeature(db, req.session?.organizationId);
      if (enabled) return next();
    } catch (err) {
      console.error("[requireGuardianPaygira]", err.message || err);
    }
    if (req.xhr || /\.json$/.test(req.path) || req.path.includes("/pay") || req.path.includes("/stripe-intent")) {
      return res.status(403).json({ error: "PayGira is not enabled for this school." });
    }
    req.flash("error", "PayGira is not available for this school.");
    return res.redirect("/guardian/dashboard");
  };

  router.get("/paygira", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.guardianPaygiraGet(req, res, db)
  );
  router.post("/paygira/stripe-intent", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.guardianPaygiraStripeIntentPost(req, res, db)
  );
  router.get("/paygira/stripe-return", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.guardianPaygiraStripeReturnGet(req, res, db)
  );
  router.post("/paygira/pay", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.guardianPaygiraPayPost(req, res, db)
  );
  router.get("/paygira/invoice/:assignmentId", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.invoiceGet(req, res, db)
  );
  router.get("/paygira/receipt/:paymentId", isGuardianAuthenticated, requireGuardianPaygira, (req, res) =>
    financeController.receiptGet(req, res, db)
  );

  // ===== Automatic payments and yearly agreements (controllers/familyBillingController.js) =====
  const familyBilling = require("../controllers/familyBillingController");
  router.post("/autopay/setup", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.autopaySetupPost);
  router.post("/autopay/on", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.autopayOnPost);
  router.post("/autopay/off", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.autopayOffPost);
  router.post("/autopay/kinds", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.autopayKindsPost);
  router.post("/installments/ask", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.installmentAskPost);
  router.post("/installments/:id/:action", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.installmentRespondPost);
  router.get("/agreements/:id", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.agreementPageGet);
  router.post("/agreements/:id/sign", isGuardianAuthenticated, requireGuardianPaygira, familyBilling.agreementSignPost);

  // ===== Saved Cards & Billing (PayGira wallet) =====
  router.post("/cards/setup-intent", isGuardianAuthenticated, (req, res) =>
    financeController.guardianCardSetupIntentPost(req, res, db)
  );
  router.post("/cards", isGuardianAuthenticated, (req, res) =>
    financeController.guardianCardAddPost(req, res, db)
  );
  router.post("/cards/:id/delete", isGuardianAuthenticated, (req, res) =>
    financeController.guardianCardDeletePost(req, res, db)
  );
  router.post("/cards/:id/default", isGuardianAuthenticated, (req, res) =>
    financeController.guardianCardDefaultPost(req, res, db)
  );

  return router;
};
