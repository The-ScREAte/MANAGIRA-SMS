const { memo } = require('../utils/memo');
const db = require('../config/db');
const { hydrateOrganizationSession } = require('../utils/sessionContext');

function safeFlash(req, type, message) {
    if (req && req.session && typeof req.flash === 'function') {
        req.flash(type, message);
    }
}

// Routes an on-hold manager may still reach: the restricted settings page
// itself, plus the billing/payment-method/invoice endpoints it calls to
// actually resolve the hold.
const ON_HOLD_ALLOWED_PATH_PREFIXES = [
    '/account/settings',
    '/account/cards',
    '/account/remove-card',
    '/account/paystack',
    '/account/invoices',
    '/account/logout',
    // Billing on the restricted Settings page: the password it asks for, the card form and the plan.
    '/account/confirm-password',
    '/account/update-card',
    '/account/update-plan',
    '/account/service-plan',
];

// A request from a page's script (fetch with JSON) gets its answer as JSON, never a redirect to
// a page it can't read ("Unable to verify password" was a sign-in page read as JSON).
function wantsJson(req) {
    const accept = String((req.headers && req.headers.accept) || '');
    const type = String((req.headers && req.headers['content-type']) || '');
    return Boolean(req.xhr) || /application\/json/i.test(accept) || (req.method !== 'GET' && /application\/json/i.test(type));
}

function isOnHoldAllowedPath(originalUrl) {
    const path = String(originalUrl || '').split('?')[0];
    return ON_HOLD_ALLOWED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function destroySessionAndRedirect(req, res, redirectTo) {
    if (!req || !req.session) {
        return res.redirect(redirectTo);
    }

    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        return res.redirect(redirectTo);
    });
}

// Holds rarely change, so each is read at most every 30 seconds instead of on every page.
const orgStatus = memo((id) => db.query('SELECT deleted, on_hold FROM organizations WHERE organization_id = $1', [id]), { ttlMs: 30000 });
const userStatus = memo((id) => db.query('SELECT on_hold FROM users WHERE user_id = $1', [id]), { ttlMs: 30000, max: 20000 });

const isAuthenticated = async (req, res, next) => {
    try {
        if (!req.session) {
            return res.redirect('/account/login');
        }

        await hydrateOrganizationSession(req);

        // A background preload of a page this person can't open: just say no, no message.

        if (req.session && ['Student', 'Driver', 'Guardian'].includes(req.session.userRole) && req.get && req.get('X-SPA-Preload') === '1') {

            return res.status(403).end();

        }

        if (req.session && req.session.userRole === 'Student') {
            // A page's script gets the refusal as JSON, not a redirect to a page it can't read.
            if (wantsJson(req)) return res.status(403).json({ success: false, message: 'You do not have permission to access that page.' });
            safeFlash(req, 'error', 'You do not have permission to access that page.');
            return res.redirect('/student/dashboard');
        }

        if (req.session && req.session.userRole === 'Driver') {
            // A page's script gets the refusal as JSON, not a redirect to a page it can't read.
            if (wantsJson(req)) return res.status(403).json({ success: false, message: 'You do not have permission to access that page.' });
            safeFlash(req, 'error', 'You do not have permission to access that page.');
            return res.redirect('/driver/dashboard');
        }

        // Parents have their own door (isGuardianAuthenticated): never this staff one.
        if (req.session && req.session.userRole === 'Guardian') {
            // A page's script gets the refusal as JSON, not a redirect to a page it can't read.
            if (wantsJson(req)) return res.status(403).json({ success: false, message: 'You do not have permission to access that page.' });
            safeFlash(req, 'error', 'You do not have permission to access that page.');
            return res.redirect('/guardian/dashboard');
        }

        // Debug log removed for production
        // Allow super admin org switch session
        if (req.session.superAdminOrgSwitch && req.session.userId && req.session.organizationId) {
            return next();
        }
        // 1. Someone must really be signed in: staff, the school's own account and hub switches all
        // set session.user (Managira admins have userId). A school id alone isn't a sign-in: a
        // visitor's session can carry one, and the page would draw without anyone signed in.
        if (!req.session.userId && !req.session.user) {
            console.warn(`[isAuthenticated] Not signed in: ${req.method} ${req.originalUrl}`);
            // The login page says the session timed out (utils/sessionTimeout.js), unless they logged out.
            const ended = require('../utils/sessionTimeout');
            const loginUrl = ended.endedLoginUrl(req);
            res.set('X-Managira-Signed-Out', ended.endedReason(req) || 'signed-out');
            if (wantsJson(req)) {
                return res.status(401).json({ success: false, signedOut: true, message: 'Your session has ended. Sign in again to continue.', redirect: loginUrl });
            }

            if (!req.session.returnTo && req.method === 'GET') {
                req.session.returnTo = req.originalUrl;
            }

            return res.redirect(loginUrl);
        }

        // 2-3. Organization and user status, looked up at once (each is a
        // round trip to the database); the organization is still checked first.
        const [org, user] = await Promise.all([
            req.session.organizationId
                ? orgStatus(req.session.organizationId)
                : null,
            req.session.userId
                ? userStatus(req.session.userId)
                : null,
        ]);

        // 2. Validate organization status first
        if (org) {
            if (org.rows.length === 0) {
                safeFlash(req, 'error', 'Organization not found');
                return destroySessionAndRedirect(req, res, '/');
            }

            const orgData = org.rows[0];

            if (orgData.deleted) {
                safeFlash(req, 'error', 'Account suspended. Contact support.');
                return destroySessionAndRedirect(req, res, '/');
            }

            if (orgData.on_hold) {
                if (req.session.userRole === 'Manager') {
                    req.session.onHoldRestricted = true;
                    if (!isOnHoldAllowedPath(req.originalUrl)) {
                        if (wantsJson(req)) {
                            return res.status(423).json({ success: false, onHold: true, message: "Your school's account is on hold. Update billing in Settings to continue.", redirect: '/account/settings' });
                        }
                        return res.redirect('/account/settings');
                    }
                    // Fall through: settingsGet renders the restricted billing-only view.
                } else {
                    safeFlash(req, 'error', 'Account suspended. Contact support.');
                    return destroySessionAndRedirect(req, res, '/');
                }
            }
        }

        // 3. Validate user status
        if (user) {
            if (user.rows.length === 0) {
                safeFlash(req, 'error', 'User not found');
                return destroySessionAndRedirect(req, res, '/account/login');
            }
            
            if (user.rows[0].on_hold) {
                safeFlash(req, 'error', 'Account suspended. Contact admin.');
                return destroySessionAndRedirect(req, res, '/account/login');
            }
        }

        next();
    } catch (err) {
        console.error('Auth middleware error:', err);
        safeFlash(req, 'error', 'Authentication system error');
        return destroySessionAndRedirect(req, res, '/account/login');
    }
};


 

// Middleware to ensure only Admins can access certain routes
const ensureAdmin = async (req, res, next) => {
    try {
        if (req.session.accountType !== 'Admin') {
            console.error('Authorization failed: User is not an Admin.', { userType: req.session.accountType });
            req.flash('error', 'You do not have permission to access this page.');
            return res.redirect('/admin');
        }
        next();
    } catch (err) {
        console.error('Error in ensureAdmin middleware:', err);
        req.flash('error', 'An error occurred during authorization.');
        res.redirect('/admin');
    }
};

// Middleware that allows full Admins, Mini Admins, and the new Internal Worker role.
// Use on admin routes that Internal Workers are explicitly allowed to access.
const ensureAdminOrInternal = (req, res, next) => {
    try {
        const accountType = String(req.session && req.session.accountType || '').trim().toLowerCase();
        const userRole    = String(req.session && req.session.userRole    || '').trim().toLowerCase();
        const ALLOWED = new Set(['admin', 'mini admin', 'internal worker']);
        if (ALLOWED.has(accountType) || ALLOWED.has(userRole)) {
            return next();
        }
        console.warn('[ensureAdminOrInternal] denied', {
            path: req.originalUrl,
            userId: req.session && req.session.userId,
            accountType: req.session && req.session.accountType,
            userRole: req.session && req.session.userRole,
        });
        req.flash('error', 'You do not have permission to access this page.');
        return res.redirect('/account/login');
    } catch (err) {
        console.error('Error in ensureAdminOrInternal middleware:', err);
        req.flash('error', 'An error occurred during authorization.');
        return res.redirect('/account/login');
    }
};

// Middleware to block guardians from accessing staff routes
const blockGuardians = (req, res, next) => {
    try {
        if (req.session.userRole === 'Guardian') {
            req.flash('error', 'You do not have permission to access this page.');
            return res.redirect('/guardian/dashboard');
        }
        if (req.session.userRole === 'Student') {
            req.flash('error', 'You do not have permission to access this page.');
            return res.redirect('/student/dashboard');
        }
        next();
    } catch (err) {
        console.error('Error in blockGuardians middleware:', err);
        req.flash('error', 'An error occurred during authorization.');
        res.redirect('/guardian/dashboard');
    }
};

// Middleware to fetch user or organization details and set session variables
const fetchUserInfo = async (req, res, next) => {
    if (req.session.userId) {
        try {
            // Fetch user details
            const userResult = await db.query('SELECT * FROM users WHERE user_id = $1', [req.session.userId]);

            if (userResult.rows.length > 0) {
                const user = userResult.rows[0];
                req.session.firstName = user.first_name;
                req.session.lastName = user.last_name;
                // Managira's own roles (Admin, Mini Admin, Internal Worker) belong to accounts with no
                // school. A school account never takes one into its session, whatever the row says:
                // those roles open every school's admin pages.
                const platformRole = ['Admin', 'Mini Admin', 'Internal Worker'].includes(user.account_type);
                if (platformRole && user.organization_id !== null && user.organization_id !== undefined) {
                    console.warn(`[Security] ${JSON.stringify({ event: 'school_account_with_platform_role', userId: user.user_id, organizationId: user.organization_id })}`);
                    return req.session.regenerate(() => res.redirect('/account/login'));
                }
                req.session.accountType = user.account_type;
                req.session.profileImageUrl = user.profile_image_url || null;

                // Extra feature grants (e.g. Team Org Chart visibility for
                // Managira Workers who aren't full Admin/Mini Admin).
                if (user.account_type === 'Admin' || user.account_type === 'Mini Admin') {
                    req.session.canViewOrgChart = true;
                } else {
                    try {
                        const flagResult = await db.query(
                            'SELECT can_view_org_chart FROM user_feature_flags WHERE user_id = $1',
                            [req.session.userId]
                        );
                        req.session.canViewOrgChart = !!(flagResult.rows.length && flagResult.rows[0].can_view_org_chart);
                    } catch (_) {
                        req.session.canViewOrgChart = false;
                    }

                    // Schools an Admin has explicitly granted this worker
                    // visibility into, shown as a "My Schools" quick-switch.
                    try {
                        const grantedOrgsResult = await db.query(
                            `SELECT o.organization_id, o.organization_name
                             FROM user_extra_organizations p
                             JOIN organizations o ON o.organization_id = p.organization_id
                             WHERE p.user_id = $1 AND o.deleted = false
                             ORDER BY o.organization_name ASC`,
                            [req.session.userId]
                        );
                        req.session.grantedSchools = grantedOrgsResult.rows.map((row) => ({
                            organizationId: row.organization_id,
                            organizationName: row.organization_name,
                        }));
                    } catch (_) {
                        req.session.grantedSchools = [];
                    }
                }

                // Fetch organization details for non-admin users
                if (
                    user.account_type !== 'Admin' &&
                    user.account_type !== 'Mini Admin' &&
                    user.account_type !== 'Internal Worker' &&
                    user.organization_id
                ) {
                    const orgResult = await db.query(
                        'SELECT * FROM organizations WHERE organization_id = $1',
                        [user.organization_id]
                    );

                    if (orgResult.rows.length > 0) {
                        const organization = orgResult.rows[0];
                        req.session.organizationId = organization.organization_id;
                        req.session.organizationName = organization.organization_name;
                        req.session.logo = organization.logo;
                        req.session.fontStyle = organization.font_style;
                        req.session.themeColor = organization.theme_color || 'teal';
                    }
                }
            }
            next();
        } catch (err) {
            console.error('Error fetching user info:', err);
            req.flash('error', 'An error occurred while processing your session. Please log in again.');
            res.redirect('/account/login');
        }
    } else {
        next();
    }
};

module.exports = {
    isAuthenticated,
    ensureAdmin,
    ensureAdminOrInternal,
    fetchUserInfo,
    blockGuardians,
};
