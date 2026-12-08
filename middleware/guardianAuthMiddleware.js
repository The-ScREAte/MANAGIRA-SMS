const db = require("../config/db");
const { hasGuardianPortalFeature } = require("../utils/guardianPortalAccess");
const { createShortCache } = require("../utils/shortCache");

// Is the school active, is its parent portal on, and what is this parent's name: kept for a few
// seconds per school instead of three lookups on every page and poll. Anything the school saves
// clears them straight away (utils/shortCache.js), so switching the portal off still takes effect.
const schoolGate = createShortCache({ ttlMs: 15000, max: 20000 });
const parentNames = createShortCache({ ttlMs: 15000, max: 50000 });

const isGuardianAuthenticated = async (req, res, next) => {
  const safeFlashError = (message) => {
    try {
      if (req.session && typeof req.flash === "function") {
        req.flash("error", message);
      }
    } catch (_) {
    }
  };

  try {
    if (!req.session || !req.session.guardianId || req.session.userRole !== "Guardian") {
      // Nobody signed in any more: the login page says the session timed out.
      const ended = require("../utils/sessionTimeout");
      if (!ended.signedIn(req.session)) {
        res.set("X-Managira-Signed-Out", ended.endedReason(req) || "signed-out");
        return res.redirect(ended.endedLoginUrl(req));
      }
      safeFlashError("Please login as a parent/guardian.");
      return res.redirect("/account/login");
    }

    // Validate organization is active
    if (req.session.organizationId) {
      const gate = await schoolGate.get(req.session.organizationId, "guardian-gate", async () => {
        const org = await db.query(
          "SELECT deleted, on_hold FROM organizations WHERE organization_id = $1",
          [req.session.organizationId]
        );
        if (!org.rows.length || org.rows[0].deleted || org.rows[0].on_hold) return { active: false };
        return { active: true, portal: await hasGuardianPortalFeature(db, req.session.organizationId) };
      });
      if (!gate.active) {
        safeFlashError("School account is not active.");
        req.session.destroy(() => {});
        return res.redirect("/account/login");
      }

      if (!gate.portal) {
        safeFlashError("Parent portal access is not enabled for this school.");
        req.session.destroy(() => {});
        return res.redirect("/account/guardian-login");
      }

      // A portal account the school closed after the children left (utils/portalAccess.js): the session ends here.
      // A state that can't be read counts as open, so a busy database never signs anyone out.
      const portalAccess = require("../utils/portalAccess");
      const closed = await portalAccess.closedFor(db, { kind: "guardian", organizationId: req.session.organizationId, id: req.session.guardianId });
      if (closed) {
        return portalAccess.endSession(req, res, {
          loginPath: "/account/guardian-login",
          message: await portalAccess.closedMessage(db, closed, { organizationId: req.session.organizationId }),
        });
      }

      // Keep session greeting identity in sync with canonical guardian profile.
      const guardianRow = await parentNames.get(req.session.organizationId, `guardian:${req.session.guardianId}`, async () => {
        const guardianProfile = await db.query(
          `SELECT first_name, last_name
             FROM guardian_profiles
            WHERE guardian_id = $1 AND organization_id = $2
            LIMIT 1`,
          [req.session.guardianId, req.session.organizationId]
        );
        return guardianProfile.rows[0] || null;
      });

      if (guardianRow) {
        const row = guardianRow;
        req.session.firstName = row.first_name || req.session.firstName;
        req.session.lastName = row.last_name || req.session.lastName;
        if (req.session.user && typeof req.session.user === "object") {
          req.session.user.first_name = row.first_name || req.session.user.first_name;
          req.session.user.last_name = row.last_name || req.session.user.last_name;
        }
      }
    }

    next();
  } catch (error) {
    // A busy database isn't a reason to sign anyone out: they get the "try again" page and stay signed in.
    if (require("./errorMiddleware").isDatabaseUnavailable(error)) return next(error);
    console.error('Guardian auth error:', error);
    safeFlashError("Authentication error.");
    return res.redirect("/account/login");
  }
};

module.exports = { isGuardianAuthenticated };
