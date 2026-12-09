const express = require('express');
const router = express.Router();
const multer = require('multer');
const legalController = require('../controllers/legalController');
const documentationController = require('../controllers/documentationController');
const checkFeatureAccess = require('../middleware/checkFeatureAccess'); 
const { isAuthenticated, ensureAdmin } = require('../middleware/authMiddleware');
const { upload: s3Upload } = require('../middleware/s3Upload');

const upload = multer({
	dest: 'uploads/',
	limits: { fileSize: 5 * 1024 * 1024 },
	fileFilter: (req, file, cb) => {
		const allowedMimeTypes = [
			'application/pdf',
			'application/msword',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		];

		if (allowedMimeTypes.includes(file.mimetype) && /\.(pdf|docx?)$/i.test(String(file.originalname || ''))) {
			return cb(null, true);
		}

		return cb(new Error('Only PDF, DOC, and DOCX files are allowed.'));
	},
});


router.get('/about-us', legalController.aboutUs);
router.get('/mira-ai-assistant', legalController.miraAiAssistant);
router.get('/transportation', legalController.transportation);
router.get('/product-category', legalController.productCategoryPage);
// Disabled: School Directory page is hidden (not shown in production for now).
// router.get('/directory', legalController.directory);
router.get('/faq', legalController.faq);
router.get('/help', legalController.getHelp);
const { requireHuman } = require('../utils/humanCheck');
// Public forms: a person, not a bot (utils/humanCheck.js).
router.post('/help', requireHuman('help', { back: '/legal/help#contact-result', perHour: 10 }), legalController.postHelp);
router.get('/privacy-policy', legalController.privacyPolicy);
router.get('/terms-of-service', legalController.termsOfService);
router.get('/security', legalController.securityPolicy);
router.get('/subprocessors', legalController.subprocessors);
// Backward-compatible aliases used by older links and external references.
router.get('/privacy', legalController.privacyPolicy);
router.get('/terms', legalController.termsOfService);
router.get('/employment', legalController.employmentPage);
router.post('/employment/:id/apply', (req, res, next) => {
	upload.fields([
		{ name: 'resume', maxCount: 1 },
		{ name: 'cover_letter_file', maxCount: 1 },
	])(req, res, (err) => {
		if (err) {
			const message = err.message || 'File upload failed.';
			req.flash('error', message);
			return res.redirect('/legal/employment');
		}
		return next();
	});
}, requireHuman('job', { back: '/legal/employment', perHour: 10 }), legalController.submitEmploymentApplication);
router.get('/donations', legalController.donationsPage);
const appDemoController = require('../controllers/appDemoController');
// The app demo is not public: platform admins can still open it; everyone else gets the product tour video.
const PRODUCT_TOUR_VIDEO = 'https://www.youtube.com/watch?v=y1J0KahfA-c';
const isPlatformAdmin = (req) => ['admin'].includes(String((req.session && (req.session.accountType || req.session.userRole)) || '').trim().toLowerCase());
const adminsOnlyDemo = (req, res, next) => (isPlatformAdmin(req) ? next() : res.redirect(302, PRODUCT_TOUR_VIDEO));
router.get('/app-demo', adminsOnlyDemo, (req, res, next) => {
	res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
	return appDemoController.publicPage(req, res, next);
});
router.get('/app-demo/media/:id(\\d+)/file', appDemoController.serveFile);
router.get('/app-demo/media/:id(\\d+)/poster', appDemoController.servePoster);
router.get('/app-demo/play/:id(\\d+)', adminsOnlyDemo, appDemoController.playerPage);
router.get('/request-demo', legalController.requestDemoPage);
router.post('/request-demo', requireHuman('demo', { back: '/legal/request-demo', perHour: 10 }), legalController.submitDemoRequest);
router.get('/user-documentation/api/search', documentationController.documentationSearchJson);
router.get('/user-documentation/api/find', documentationController.documentationFindJson);
router.post('/user-documentation/api/helpful', documentationController.documentationHelpfulVote);

router.post('/user-documentation/api/articles', isAuthenticated, ensureAdmin, documentationController.documentationCreateArticle);
router.post('/user-documentation/api/articles/:id', isAuthenticated, ensureAdmin, documentationController.documentationUpdateArticle);
router.post('/user-documentation/api/articles/:id/status', isAuthenticated, ensureAdmin, documentationController.documentationToggleStatus);
router.post('/user-documentation/api/articles/:id/duplicate', isAuthenticated, ensureAdmin, documentationController.documentationDuplicateArticle);
router.post('/user-documentation/api/articles/:id/delete', isAuthenticated, ensureAdmin, documentationController.documentationDeleteArticle);
router.post('/user-documentation/api/media', isAuthenticated, ensureAdmin, s3Upload.single('file'), documentationController.documentationUploadMedia);

router.get('/user-documentation', documentationController.renderDocumentationIndex);
router.get('/user-documentation/:slug', documentationController.renderDocumentationArticle);
module.exports = router;
