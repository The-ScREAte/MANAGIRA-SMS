const express = require('express');
const { safeUploadOptions } = require('../utils/uploadSafety');
const router = express.Router();
const { isAuthenticated } = require('../middleware/middleware');
const multer = require('multer');
const checkFeatureAccess = require('../middleware/checkFeatureAccess'); 
const { requirePermission, PERMISSIONS } = require('../middleware/permissionMiddleware');




// Use memory storage for file uploads (files stored in memory, not disk)
const storage = multer.memoryStorage(); 
const upload = multer({ storage: storage, ...safeUploadOptions({ maxMb: 25, maxFiles: 1 }) });

module.exports = (db) => {
    const printController = require('../controllers/printController')(db);

    // Ensure all controller methods are defined
    if (!printController || typeof printController.printStudentReport !== 'function') {
        throw new Error('printController is not properly initialized');
    }

    // Report cards: a teacher opens and changes only their own classes' (utils/classScope.js).
    router.use(require('../utils/classScope').requireClassScope(db));

    // Report Settings and what it saves.
    const canManageReports = requirePermission(PERMISSIONS.REPORTS_SETTINGS);
    // Report cards and merit sheets: open, print, post and send (Terminal Reports).
    const canOpenReportCards = requirePermission(PERMISSIONS.REPORTS_TERMINAL);

    // Define routes
    router.get('/printStudentReport', checkFeatureAccess, isAuthenticated, canOpenReportCards, printController.printStudentReport); // Fetch student report
    router.get('/reportSettings', checkFeatureAccess, isAuthenticated, canManageReports, printController.reportSettingsPage); // Render report settings page
    router.post('/savePromotionSettings', isAuthenticated, canManageReports, printController.savePromotionSettings); // Save promotion settings
    router.get('/classAssessments', isAuthenticated, canManageReports, printController.classAssessments); // What prints › Scores: weights beside each assessment
    router.get('/applyPart/targets', isAuthenticated, canManageReports, printController.applyPartTargets); // Also use for other classes: the classes to pick from
    router.post('/applyPart', isAuthenticated, canManageReports, express.json(), printController.applyPart); // Also use for other classes: Promotion, Grade scale or What prints
    router.post('/saveReportTemplates', isAuthenticated, canManageReports, express.json(), printController.saveReportTemplates);
    // Transcript designs (utils/transcriptDesign.js): the school's choice, and a preview of each
    // with a made-up student (no real record is opened here).
    // Both answer only where transcript_designs is released to the school.
    const designsOn = (req, res, next) => (require('../utils/shards/features').isOn('transcript_designs', { organizationId: req.session.organizationId, hubId: req.session.hubId || null })
        ? next()
        : res.status(404).json({ success: false, message: 'Not available.' }));
    router.post('/transcriptDesign', isAuthenticated, designsOn, canManageReports, express.json(), async (req, res) => {
        try {
            const design = await require('../utils/transcriptDesign').saveDesign(db, req.session.organizationId, (req.body || {}).design);
            return res.json({ success: true, design });
        } catch (error) {
            if (!error.status) console.error('[transcriptDesign] save:', error.message);
            return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'The design wasn\'t saved. Please try again.' });
        }
    });
    router.get('/transcriptDesignPreview', checkFeatureAccess, isAuthenticated, designsOn, canManageReports, async (req, res) => {
        try {
            const transcriptDesign = require('../utils/transcriptDesign');
            const organizationId = req.session.organizationId;
            const { rows } = await db.query(
                'SELECT organization_name, organization_address, organization_country, organization_province, organization_phone, email, logo_path, logo FROM organizations WHERE organization_id = $1',
                [organizationId]
            );
            const savedDesign = await transcriptDesign.designFor(db, organizationId).catch(() => transcriptDesign.DEFAULT);
            // The sample shows course credits only where the school has them (feature gpa_credits).
            const sample = transcriptDesign.sampleData(rows[0] || {}, { credits: require('../utils/gpa').creditsOn(organizationId) });
            return res.render('print/transcript', {
                ...sample,
                preview: true,
                design: transcriptDesign.pick(req.query.design, savedDesign),
                savedDesign,
                transcriptDesigns: transcriptDesign.DESIGNS,
                title: 'Transcript design preview',
                signatureImageUrl: null,
                signatureName: '',
                signatureTitle: 'Registrar',
                official: false,
                canBroadcastToGuardians: false,
                hideGlobalHeader: true,
                hideGlobalFooter: true,
            });
        } catch (error) {
            console.error('[transcriptDesign] preview:', error.message);
            return res.status(500).send('The preview could not be shown.');
        }
    }); // Which report card layout each class uses
    router.post('/gpaSettings', isAuthenticated, canManageReports, express.json(), require('../controllers/printController').saveGpaSettings); // GPA weights: Honors, AP and each subject's level
    router.post('/saveScoreRemarksAjax', isAuthenticated, canManageReports, printController.saveScoreRemarksAjax); // Save score remarks via AJAX
// Lock/unlock a specific score remark rule range for selected classes
    router.post('/saveRemarks', isAuthenticated, canManageReports, printController.saveRemarks); // Save remarks
    router.get('/reportRemarksState', isAuthenticated, canManageReports, printController.reportRemarksState); // Report remarks: on or off, and its remarks
    router.post('/createCustomRemarkTypeAjax', isAuthenticated, canManageReports, express.json(), printController.createCustomRemarkTypeAjax); // Create custom remark type via AJAX
    router.post('/deleteCustomRemarkTypeAjax', isAuthenticated, canManageReports, express.json(), printController.deleteCustomRemarkTypeAjax); // Delete custom remark type via AJAX
    router.post('/saveClassroomRemarkTypes', isAuthenticated, canManageReports, printController.saveClassroomRemarkTypes); // Save classroom remark visibility controls
    router.post('/classRemarks', isAuthenticated, canManageReports, express.json(), printController.saveClassRemarks); // Report Settings › Remarks: which remarks teachers fill in class
    router.get('/meritSheetPage', checkFeatureAccess, isAuthenticated, canOpenReportCards, printController.meritSheetPage); // Render merit sheet page
    // Merit sheet generation (supports GET refresh + POST form submit)
    router.get('/generateMeritSheet', checkFeatureAccess, isAuthenticated, canOpenReportCards, printController.generateMeritSheet);
    router.post('/generateMeritSheet', isAuthenticated, canOpenReportCards, printController.generateMeritSheet); // Generate merit sheet
    router.post('/downloadMeritSheet', checkFeatureAccess, isAuthenticated, canOpenReportCards, express.json(), printController.downloadMeritSheet); // Merit sheet PDF

    // Route to upload a signature image using multer's memory storage
    router.post('/uploadSignatureImage', isAuthenticated, canManageReports, upload.single('signatureImage'), printController.uploadSignatureImage);

    router.post('/deleteSignatureForClass', isAuthenticated, canManageReports, printController.deleteSignatureForClass);
    router.post('/deleteEntireSignature', isAuthenticated, canManageReports, printController.deleteEntireSignature);
    router.post('/addClassesToSignature', isAuthenticated, canManageReports, printController.addClassesToSignature);

    // Transcript signature routes
    router.post('/uploadTranscriptSignature', isAuthenticated, canManageReports, upload.single('signatureImage'), printController.uploadTranscriptSignature);
    router.post('/deleteTranscriptSignatureForClass', isAuthenticated, canManageReports, printController.deleteTranscriptSignatureForClass);
    router.post('/deleteEntireTranscriptSignature', isAuthenticated, canManageReports, printController.deleteEntireTranscriptSignature);
    router.post('/addClassesToTranscriptSignature', isAuthenticated, canManageReports, printController.addClassesToTranscriptSignature);

    router.post('/deleteRemark/:id', isAuthenticated, canManageReports, printController.deleteRemark);

    // Make obsolete / restore: remarks and remark types stay on the report
    // cards that use them; obsolete signatures stay on their classes.
    const obsolete = require('../utils/obsolete');
    router.post('/obsolete', isAuthenticated, requirePermission(PERMISSIONS.REPORTS_SETTINGS), express.json(), express.urlencoded({ extended: false }),
        obsolete.obsoleteHandler(db, { kinds: ['remark', 'remarkType'], fallbackRedirect: '/print/reportSettings' }));
    router.post('/obsoleteSignature', isAuthenticated, requirePermission(PERMISSIONS.REPORTS_SETTINGS), express.json(), async (req, res) => {
        const { signaturePath, kind, action } = req.body || {};
        const organizationId = req.session.organizationId;
        if (!organizationId) return res.status(401).json({ success: false, message: 'Please sign in again.' });
        if (!['report', 'transcript'].includes(kind) || !['obsolete', 'restore'].includes(action)) {
            return res.status(400).json({ success: false, message: "That action isn't available." });
        }
        try {
            const owned = await db.query(
                `SELECT 1 FROM report_settings WHERE organization_id = $1 AND signature_image_path = $2 AND ${kind === 'transcript' ? 'term_id = -1' : 'term_id <> -1'} LIMIT 1`,
                [organizationId, String(signaturePath || '')]
            );
            if (!owned.rows.length) return res.status(404).json({ success: false, message: 'Signature not found.' });
            const userId = req.session.userId || (req.session.user && req.session.user.user_id) || null;
            const result = await obsolete.setSignatureObsolete(db, organizationId, kind, signaturePath, action === 'obsolete', userId);
            return res.status(result.status).json({ success: result.ok, message: result.message });
        } catch (error) {
            console.error('[obsoleteSignature]', error.message);
            return res.status(500).json({ success: false, message: "That couldn't be saved. Please try again." });
        }
    });
    router.post('/deleteScoreRemark/:id', isAuthenticated, canManageReports, printController.deleteScoreRemark);
    router.post('/saveReportChanges', isAuthenticated, canOpenReportCards, printController.saveReportChanges);
    router.post('/savePaygiraReportOverrides', isAuthenticated, canOpenReportCards, express.json(), printController.savePaygiraReportOverrides);
    router.post('/saveDisplaySettings', isAuthenticated, canManageReports, express.json(), printController.saveDisplaySettings);

   // Email reports
    // Report history (utils/reportHistory.js): the page, and the JSON it draws from. The older
    // /emailHistory feed below stays for Mira's read tool.
    const reportHistory = require('../utils/reportHistory');
    const historyScope = async (req) => {
      const set = await require('../utils/classScope').listScope(db, req);
      return set ? Array.from(set).map(Number) : null;
    };
    router.get('/emailHistoryPage', isAuthenticated, canOpenReportCards, async (req, res, next) => {
      try {
        const organizationId = req.session.organizationId;
        const filters = reportHistory.filtersFrom(req.query);
        const choices = await reportHistory.choices(db, organizationId, await historyScope(req));
        res.render('print/reportHistory', {
          organizationId,
          inDrawer: Boolean(req.query.drawerId),
          start: { classId: filters.classId || '', termId: filters.termId || '', batch: filters.batch || '' },
          filterClasses: choices.classes,
          filterTerms: choices.terms,
          // "Trace in Report Builder": only where Report card history is released and the person holds Report Builder.
          traceInBuilder: require('../utils/shards/features').isOn('report_history_rb', { organizationId })
            && await require('../middleware/permissionMiddleware').userHasPermission(db, require('../middleware/permissionMiddleware').sessionActor(req), PERMISSIONS.REPORTS_BUILDER).catch(() => false),
          hideGlobalHeader: true,
          hideGlobalFooter: true,
        });
      } catch (error) {
        next(error);
      }
    });
    router.get('/reportHistory', isAuthenticated, canOpenReportCards, async (req, res) => {
      try {
        res.set('Cache-Control', 'private, no-store');
        const result = await reportHistory.list(db, req.session.organizationId, reportHistory.filtersFrom(req.query), {
          page: req.query.page, size: req.query.size, allowedClasses: await historyScope(req),
        });
        res.json({ success: true, ...result });
      } catch (error) {
        console.error('[reportHistory]', error.message);
        res.status(500).json({ success: false, message: "The history couldn't be loaded. Try again." });
      }
    });
    router.get('/reportHistory/rows', isAuthenticated, canOpenReportCards, async (req, res) => {
      try {
        res.set('Cache-Control', 'private, no-store');
        const rows = await reportHistory.rowsFor(db, req.session.organizationId, String(req.query.key || ''), { allowedClasses: await historyScope(req) });
        res.json({ success: true, rows });
      } catch (error) {
        console.error('[reportHistory rows]', error.message);
        res.status(500).json({ success: false, message: "The details couldn't be loaded. Try again." });
      }
    });
    router.get('/reportHistory/pdf', isAuthenticated, canOpenReportCards, async (req, res) => {
      try {
        const url = await reportHistory.pdfOf(db, req.session.organizationId, String(req.query.src || ''), req.query.id, { allowedClasses: await historyScope(req) });
        if (!url) return res.status(404).send("That file isn't available.");
        return require('../utils/storedFiles').redirectToFile(res, url);
      } catch (error) {
        console.error('[reportHistory pdf]', error.message);
        return res.status(500).send("That file couldn't be opened. Try again.");
      }
    });
   router.get('/getGuardianEmails', isAuthenticated, canOpenReportCards, printController.getGuardianEmails);
    router.get('/getGuardianWhatsappNumbers', isAuthenticated, canOpenReportCards, printController.getGuardianWhatsappNumbers);
    router.post('/postReportCards', isAuthenticated, canOpenReportCards, express.json(), printController.postReportCards);
    router.post('/downloadReports', isAuthenticated, canOpenReportCards, express.json(), printController.downloadReports);
    router.get('/postReportCardsStatus', isAuthenticated, canOpenReportCards, printController.getReportPostJobStatus);
    router.post('/logDeliveryEvent', isAuthenticated, canOpenReportCards, express.json(), printController.logDeliveryEvent);
   router.post('/emailReports', isAuthenticated, canOpenReportCards, express.json(), printController.emailReports);
    router.post('/whatsappReports', isAuthenticated, canOpenReportCards, express.json(), printController.whatsappReports);
    router.post('/smsReports', isAuthenticated, canOpenReportCards, express.json(), printController.smsReports);
   router.get('/emailHistory', isAuthenticated, canOpenReportCards, printController.getEmailHistory);
   router.post('/retryEmail', isAuthenticated, canOpenReportCards, express.json(), printController.retryFailedEmail);
   
    return router;
};
