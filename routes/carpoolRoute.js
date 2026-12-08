const express = require("express");
const router = express.Router();
const { isAuthenticated, blockGuardians } = require("../middleware/middleware");
const { isGuardianAuthenticated } = require("../middleware/guardianAuthMiddleware");
const { isStudentAuthenticated } = require("../middleware/studentAuthMiddleware");
const { requirePermission, PERMISSIONS } = require("../middleware/permissionMiddleware");
const controller = require("../controllers/carpoolController");
const carpools = require("../utils/carpools");

// School carpools (feature transport_carpools). Everything is one school's: the school comes from the
// session, never from the request. Nothing here answers while Transportation is off or the feature isn't
// released to the school; the pages say so plainly.
module.exports = (db) => {
  router.use(require("../utils/integrationSwitches").guard(db, "transportation"));
  router.use((req, res, next) => {
    const organizationId = req.session && req.session.organizationId;
    if (organizationId && carpools.featureOn(organizationId)) return next();
    const opensPage = req.method === "GET" && !req.xhr && /text\/html/.test(String(req.headers.accept || ""));
    if (opensPage) return res.redirect("/");
    return res.status(404).json({ success: false, message: "Carpools aren't available." });
  });

  const json = express.json({ limit: "24kb" });
  const parent = [isGuardianAuthenticated];
  const staff = [isAuthenticated, blockGuardians, requirePermission(PERMISSIONS.TRANSPORT_CARPOOLS)];
  const h = (name) => (req, res) => controller[name](req, res, db);

  // A parent's pages (the Start a carpool and Edit forms open in the drawer).
  router.get("/", parent, h("page"));
  router.get("/new", parent, h("formPage"));
  router.get("/c/:id", parent, h("detailPage"));
  router.get("/c/:id/edit", parent, h("formPage"));
  router.get("/find", parent, h("findPage"));

  // A parent's answers.
  router.get("/api/state", parent, h("state"));
  router.post("/api/consent", parent, json, h("consent"));
  router.post("/api/locate", parent, json, h("locate"));
  router.post("/api/carpools", parent, json, h("create"));
  router.get("/api/carpools/:id", parent, h("detail"));
  router.post("/api/carpools/:id/update", parent, json, h("update"));
  router.post("/api/carpools/:id/join", parent, json, h("join"));
  router.post("/api/carpools/:id/members/:memberId/decide", parent, json, h("decide"));
  router.post("/api/carpools/:id/members/:memberId/remove", parent, json, h("removeMember"));
  router.post("/api/carpools/:id/leave", parent, json, h("leave"));
  router.post("/api/carpools/:id/me", parent, json, h("updateMe"));
  router.post("/api/carpools/:id/day", parent, json, h("day"));
  router.post("/api/carpools/:id/run", parent, json, h("run"));
  router.post("/api/runs/:runId/location", parent, json, h("location"));
  router.get("/api/runs/:runId/live", parent, h("live"));
  router.post("/api/ride", parent, json, h("ride"));

  // A student's own read-only card.
  router.get("/student/today.json", isStudentAuthenticated, h("studentToday"));

  // A class's page: its teachers and anyone who manages students or transportation.
  router.get("/class/:classId/today.json", isAuthenticated, blockGuardians, h("classToday"));

  // The school: Transportation › Carpools.
  router.get("/admin/overview.json", staff, h("adminOverview"));
  router.get("/admin/list.json", staff, h("adminList"));
  router.get("/admin/requests.json", staff, h("adminRequests"));
  router.get("/admin/today.json", staff, h("adminToday"));
  router.get("/admin/carpool/:id.json", staff, h("adminDetail"));
  router.get("/admin/carpool/:id/view", staff, h("adminPage"));
  router.get("/admin/settings.json", staff, h("adminSettingsGet"));
  router.post("/admin/settings", staff, json, h("adminSettingsPost"));
  router.post("/admin/carpool/:id/status", staff, json, h("adminStatus"));
  router.post("/admin/carpool/:id/member/:memberId", staff, json, h("adminMember"));
  router.get("/admin/drivers.json", staff, h("adminDrivers"));
  router.post("/admin/drivers", staff, json, h("adminDriverSet"));
  router.get("/admin/live/:runId.json", staff, h("adminLive"));

  return router;
};
