"use strict";

// Carpools over HTTP (routes/carpoolRoute.js): the parent's pages and answers, the student's card, the
// class page, and the school's Transportation › Carpools tab. Every handler checks who is asking
// first; the data rules themselves are in utils/carpools.js and utils/carpoolViews.js.
const carpools = require("../utils/carpools");
const carpoolAdmin = require("../utils/carpoolAdmin");
const carpoolViews = require("../utils/carpoolViews");
const carpoolLive = require("../utils/carpoolLive");
const { checkRateLimit } = require("../utils/rateLimiter");
const { CarpoolError, toId } = carpools;

async function answer(res, work) {
  try {
    return res.json({ success: true, ...(await work()) });
  } catch (error) {
    if (error instanceof CarpoolError) return res.status(error.status).json({ success: false, message: error.message, code: error.code || undefined, ...(error.extra || {}) });
    if (error && error.code === "42P01") return res.status(503).json({ success: false, message: "This isn't available yet." });
    console.error("[Carpools]", error.message);
    return res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
  }
}

function limit(req, action, max, windowMs = 60000) {
  const who = req.session.guardianId ? `g${req.session.guardianId}` : req.session.studentId ? `s${req.session.studentId}` : `u${req.session.userId || req.sessionID}`;
  if (!checkRateLimit(`carpool:${action}:${req.session.organizationId}:${who}`, { max, windowMs }).allowed) {
    throw new CarpoolError("Too many tries. Please wait a moment and try again.", 429);
  }
}

const ctxOf = (req) => ({
  organizationId: Number(req.session.organizationId),
  guardianId: Number(req.session.guardianId),
  name: [req.session.firstName, req.session.lastName].filter(Boolean).join(" "),
});
const actorOf = (req) => ({
  userId: Number(req.session.userId || (req.session.user && req.session.user.user_id)) || null,
});
const idParam = (req, name) => {
  const id = toId(req.params[name]);
  if (!id) throw new CarpoolError("That wasn't found.", 404);
  return id;
};

// A page for a parent who can't use carpools (feature, school mode or migration): home, with the reason.
function homeWithMessage(req, res, message) {
  try { req.flash("error", message); } catch (_error) { /* no flash on this request */ }
  return res.redirect("/guardian/dashboard");
}
async function pageState(req, res, db) {
  const state = await carpools.stateFor(db, Number(req.session.organizationId));
  if (!state.on) { homeWithMessage(req, res, "Carpools aren't turned on for your school."); return null; }
  return state;
}

module.exports = {
  /* ---------- parents: pages ---------- */
  page: async (req, res, db) => {
    try {
      if (!(await pageState(req, res, db))) return;
      const ctx = ctxOf(req);
      const data = await carpoolViews.parentPage(db, ctx.organizationId, ctx.guardianId, toId(req.query.studentId), { name: ctx.name });
      res.set("Cache-Control", "private, no-store");
      return res.render("guardian/carpool", { title: "Carpool", data });
    } catch (error) {
      console.error("[Carpools] page:", error.message);
      return homeWithMessage(req, res, "That page could not load. Try again.");
    }
  },

  // The Start a carpool / Edit carpool form, opened in the drawer.
  formPage: async (req, res, db) => {
    try {
      if (!(await pageState(req, res, db))) return;
      const ctx = ctxOf(req);
      const data = await carpoolViews.parentPage(db, ctx.organizationId, ctx.guardianId, toId(req.query.studentId), { name: ctx.name });
      let detail = null;
      if (req.params.id) detail = await carpools.detailFor(db, ctx.organizationId, ctx.guardianId, idParam(req, "id"));
      if (detail && !detail.me.isOwner) return homeWithMessage(req, res, "Only the person who started the carpool can change it.");
      const clock = await carpools.schoolClock(db, ctx.organizationId);
      const school = (await db.query("SELECT geo_lat, geo_lng, organization_name FROM organizations WHERE organization_id = $1", [ctx.organizationId])).rows[0] || {};
      const center = Number.isFinite(Number(school.geo_lat)) && Number.isFinite(Number(school.geo_lng)) && school.geo_lat !== null ? [Number(school.geo_lat), Number(school.geo_lng)] : null;
      res.set("Cache-Control", "private, no-store");
      return res.render("guardian/carpoolForm", { title: detail ? "Edit carpool" : "Start a carpool", data, detail, today: clock.today, center, schoolName: String(school.organization_name || "").trim() });
    } catch (error) {
      if (error instanceof CarpoolError && error.status === 404) return homeWithMessage(req, res, "That carpool wasn't found.");
      console.error("[Carpools] form:", error.message);
      return homeWithMessage(req, res, "That page could not load. Try again.");
    }
  },

  detailPage: async (req, res, db) => {
    try {
      const state = await pageState(req, res, db);
      if (!state) return;
      const ctx = ctxOf(req);
      const detail = await carpools.detailFor(db, ctx.organizationId, ctx.guardianId, idParam(req, "id"));
      const children = await carpools.childrenOf(db, ctx.organizationId, ctx.guardianId);
      res.set("Cache-Control", "private, no-store");
      return res.render("guardian/carpoolDetail", { title: detail.carpool.name, detail, allowLocation: state.settings.allowLocation, children, me: { id: ctx.guardianId } });
    } catch (error) {
      if (error instanceof CarpoolError) return homeWithMessage(req, res, error.message);
      console.error("[Carpools] detail:", error.message);
      return homeWithMessage(req, res, "That page could not load. Try again.");
    }
  },

  // Find or start a carpool: nearby carpools to ask to join, and a way to start one. Opens in the drawer.
  findPage: async (req, res, db) => {
    try {
      if (!(await pageState(req, res, db))) return;
      const ctx = ctxOf(req);
      const data = await carpoolViews.parentPage(db, ctx.organizationId, ctx.guardianId, toId(req.query.studentId), { name: ctx.name });
      res.set("Cache-Control", "private, no-store");
      return res.render("guardian/carpoolFind", { title: "Find or start a carpool", data });
    } catch (error) {
      console.error("[Carpools] find:", error.message);
      return homeWithMessage(req, res, "That page could not load. Try again.");
    }
  },

  /* ---------- parents: answers ---------- */
  state: (req, res, db) => answer(res, async () => {
    const ctx = ctxOf(req);
    return { data: await carpoolViews.parentPage(db, ctx.organizationId, ctx.guardianId, toId(req.query.studentId), { name: ctx.name }) };
  }),
  consent: (req, res, db) => answer(res, async () => { limit(req, "consent", 20); const ctx = ctxOf(req); return carpools.acceptConsent(db, ctx.organizationId, ctx.guardianId, Number(req.body && req.body.version)); }),
  locate: (req, res, db) => answer(res, async () => {
    limit(req, "locate", 15);
    const ctx = ctxOf(req);
    await carpools.requireOn(db, ctx.organizationId);
    const text = carpools.clean(req.body && req.body.query, 160);
    if (text.length < 3) throw new CarpoolError("Type a place or street to search for.", 400);
    const school = (await db.query("SELECT organization_province, organization_country FROM organizations WHERE organization_id = $1", [ctx.organizationId])).rows[0] || {};
    const place = await require("../utils/transportationRequests").locateAddress(text, school.organization_province, school.organization_country);
    if (!place) throw new CarpoolError("We couldn't find that place. Try the street or a nearby landmark, or drop the pin on the map.", 404);
    return { lat: Number(place.lat), lng: Number(place.lng) };
  }),
  create: (req, res, db) => answer(res, async () => { limit(req, "create", 8, 600000); return carpools.createCarpool(db, ctxOf(req), req.body || {}); }),
  detail: (req, res, db) => answer(res, async () => { const ctx = ctxOf(req); return { data: await carpools.detailFor(db, ctx.organizationId, ctx.guardianId, idParam(req, "id")) }; }),
  update: (req, res, db) => answer(res, async () => { limit(req, "update", 30); return carpools.updateCarpool(db, ctxOf(req), idParam(req, "id"), req.body || {}); }),
  join: (req, res, db) => answer(res, async () => { limit(req, "join", 10, 3600000); return carpools.requestJoin(db, ctxOf(req), idParam(req, "id"), req.body || {}); }),
  decide: (req, res, db) => answer(res, async () => {
    limit(req, "decide", 30);
    const decision = req.body && req.body.decision === "approve" ? "approve" : "decline";
    return carpools.decideJoin(db, ctxOf(req), idParam(req, "id"), idParam(req, "memberId"), decision);
  }),
  removeMember: (req, res, db) => answer(res, async () => { limit(req, "remove", 20); return carpools.removeMember(db, ctxOf(req), idParam(req, "id"), idParam(req, "memberId")); }),
  leave: (req, res, db) => answer(res, async () => { limit(req, "leave", 10); return carpools.leave(db, ctxOf(req), idParam(req, "id")); }),
  updateMe: (req, res, db) => answer(res, async () => { limit(req, "me", 30); return carpools.updateMe(db, ctxOf(req), idParam(req, "id"), req.body || {}); }),
  day: (req, res, db) => answer(res, async () => { limit(req, "day", 40); return carpools.dayAction(db, ctxOf(req), idParam(req, "id"), req.body || {}); }),
  run: (req, res, db) => answer(res, async () => { limit(req, "run", 40); return carpools.runAction(db, ctxOf(req), idParam(req, "id"), req.body || {}); }),
  ride: (req, res, db) => answer(res, async () => {
    limit(req, "ride", 60);
    const studentId = toId(req.body && req.body.studentId);
    if (!studentId) throw new CarpoolError("Choose a child.", 400);
    return carpools.setAnswer(db, ctxOf(req), studentId, req.body || {});
  }),

  // The driver's phone reports its position, only for a run they started with sharing on.
  location: (req, res, db) => answer(res, async () => {
    limit(req, "location", 90);
    const ctx = ctxOf(req);
    const state = await carpools.requireOn(db, ctx.organizationId);
    const runId = idParam(req, "runId");
    const run = (await db.query(
      `SELECT r.run_id, r.carpool_id, r.status, r.share_location, m.guardian_id, m.state AS member_state, c.status AS carpool_status
         FROM carpool_runs r JOIN carpool_members m ON m.member_id = r.driver_member_id JOIN carpools c ON c.carpool_id = r.carpool_id
        WHERE r.run_id = $1 AND r.organization_id = $2`, [runId, ctx.organizationId]
    )).rows[0];
    if (!run || Number(run.guardian_id) !== ctx.guardianId || !run.share_location || run.status === "done" || !state.settings.allowLocation || run.member_state !== "active" || run.carpool_status !== "active") throw new CarpoolError("Location sharing isn't on for this ride.", 409);
    carpoolLive.begin(runId, { organizationId: ctx.organizationId, carpoolId: Number(run.carpool_id), guardianId: ctx.guardianId });
    const ok = carpoolLive.put(runId, ctx.guardianId, { latitude: req.body && req.body.latitude, longitude: req.body && req.body.longitude, headingDeg: req.body && req.body.headingDeg });
    if (!ok) throw new CarpoolError("That position couldn't be used.", 400);
    return {};
  }),
  // The other families of that ride read it. Members of the carpool only, while the driver is sharing.
  live: (req, res, db) => answer(res, async () => {
    limit(req, "live", 120);
    const ctx = ctxOf(req);
    const state = await carpools.requireOn(db, ctx.organizationId);
    const runId = idParam(req, "runId");
    const run = (await db.query("SELECT r.carpool_id, r.share_location, r.status, c.status AS carpool_status FROM carpool_runs r JOIN carpools c ON c.carpool_id = r.carpool_id WHERE r.run_id = $1 AND r.organization_id = $2", [runId, ctx.organizationId])).rows[0];
    if (!run) throw new CarpoolError("That ride wasn't found.", 404);
    await carpools.memberOf(db, ctx.organizationId, ctx.guardianId, Number(run.carpool_id));
    const reading = run.share_location && run.status !== "done" && state.settings.allowLocation && run.carpool_status === "active" ? carpoolLive.get(runId, { organizationId: ctx.organizationId, carpoolId: Number(run.carpool_id) }) : null;
    return { sharing: Boolean(reading), position: reading ? reading.position : null, status: run.status };
  }),

  /* ---------- a student's own card ---------- */
  studentToday: async (req, res, db) => {
    try {
      return res.json({ success: true, ...(await carpoolViews.studentToday(db, Number(req.session.organizationId), Number(req.session.studentId))) });
    } catch (error) {
      return res.json({ success: true, enabled: false });
    }
  },

  /* ---------- the class ---------- */
  classToday: async (req, res, db) => {
    try {
      const organizationId = Number(req.session.organizationId);
      const classId = toId(req.params.classId);
      if (!classId) return res.status(404).json({ success: false });
      if (!(await staffSeesClass(db, req, classId))) return res.status(403).json({ success: false, message: "You can only see your own classes." });
      return res.json({ success: true, ...(await carpoolViews.classToday(db, organizationId, classId)) });
    } catch (error) {
      console.error("[Carpools] class:", error.message);
      return res.json({ success: true, enabled: false });
    }
  },

  /* ---------- the school ---------- */
  adminOverview: (req, res, db) => answer(res, async () => {
    const organizationId = Number(req.session.organizationId);
    const [state, summary, classes] = await Promise.all([
      carpools.stateFor(db, organizationId),
      carpoolAdmin.overview(db, organizationId),
      db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 ORDER BY class_name", [organizationId]),
    ]);
    return { mode: state.settings.mode, on: state.on, summary, classes: classes.rows.map((c) => ({ id: Number(c.class_id), name: c.class_name })) };
  }),
  adminList: (req, res, db) => answer(res, async () => carpoolAdmin.list(db, Number(req.session.organizationId), req.query)),
  adminRequests: (req, res, db) => answer(res, async () => carpoolAdmin.requests(db, Number(req.session.organizationId), req.query)),
  adminToday: (req, res, db) => answer(res, async () => carpoolAdmin.today(db, Number(req.session.organizationId), req.query)),
  adminDetail: (req, res, db) => answer(res, async () => carpoolAdmin.detail(db, Number(req.session.organizationId), idParam(req, "id"))),
  // One carpool, for the school, in the right-hand drawer (drawn from adminDetail).
  adminPage: (req, res) => {
    res.set("Cache-Control", "private, no-store");
    return res.render("transportation/carpoolDrawer", { title: "Carpool", carpoolId: idParam(req, "id") });
  },
  adminSettingsGet: (req, res, db) => answer(res, async () => {
    const s = await carpools.settingsFor(db, Number(req.session.organizationId));
    return { settings: { mode: s.mode, approvedDriversOnly: s.approvedDriversOnly, allowLocation: s.allowLocation, finderScope: s.finderScope, consentText: s.consentText, consentVersion: s.consentVersion, defaultText: carpools.DEFAULT_CONSENT } };
  }),
  adminSettingsPost: (req, res, db) => answer(res, async () => {
    limit(req, "settings", 30);
    const organizationId = Number(req.session.organizationId);
    const before = await carpools.settingsFor(db, organizationId);
    const saved = await carpools.saveSettings(db, organizationId, req.body || {}, actorOf(req).userId);
    await carpools.audit(db, organizationId, null, "staff", actorOf(req).userId, "settings", `mode=${saved.mode} v${saved.consentVersion}${before.consentVersion !== saved.consentVersion ? " text changed" : ""}`);
    return { settings: { mode: saved.mode, approvedDriversOnly: saved.approvedDriversOnly, allowLocation: saved.allowLocation, finderScope: saved.finderScope, consentText: saved.consentText, consentVersion: saved.consentVersion } };
  }),
  adminStatus: (req, res, db) => answer(res, async () => { limit(req, "status", 40); return carpoolAdmin.setStatus(db, Number(req.session.organizationId), idParam(req, "id"), String((req.body && req.body.action) || ""), req.body || {}, actorOf(req)); }),
  adminMember: (req, res, db) => answer(res, async () => { limit(req, "member", 40); return carpoolAdmin.setMember(db, Number(req.session.organizationId), idParam(req, "id"), idParam(req, "memberId"), String((req.body && req.body.action) || ""), actorOf(req)); }),
  adminDrivers: (req, res, db) => answer(res, async () => ({ parents: await carpoolAdmin.approvedDrivers(db, Number(req.session.organizationId), req.query) })),
  adminDriverSet: (req, res, db) => answer(res, async () => {
    limit(req, "approve", 60);
    const guardianId = toId(req.body && req.body.guardianId);
    if (!guardianId) throw new CarpoolError("Choose a parent.", 400);
    return carpoolAdmin.setApprovedDriver(db, Number(req.session.organizationId), guardianId, req.body.on === true || req.body.on === "true", actorOf(req));
  }),
  // The live map of a ride, for staff with Carpools, only while the driver chose to share.
  adminLive: (req, res, db) => answer(res, async () => {
    const organizationId = Number(req.session.organizationId);
    const runId = idParam(req, "runId");
    const run = (await db.query("SELECT carpool_id, share_location, status FROM carpool_runs WHERE run_id = $1 AND organization_id = $2", [runId, organizationId])).rows[0];
    if (!run) throw new CarpoolError("That ride wasn't found.", 404);
    const reading = run.share_location && run.status !== "done" ? carpoolLive.get(runId, { organizationId, carpoolId: Number(run.carpool_id) }) : null;
    return { sharing: Boolean(reading), position: reading ? reading.position : null };
  }),
};

// A teacher or limited supervisor sees their own classes; anyone else with Manage Students or Transportation.
async function staffSeesClass(db, req, classId) {
  const role = String(req.session.userRole || (req.session.user && req.session.user.account_type) || "").trim().toLowerCase();
  if (role === "driver") return false;
  const inSchool = await db.query("SELECT 1 FROM classes WHERE class_id = $1 AND organization_id = $2", [classId, Number(req.session.organizationId)]);
  if (!inSchool.rowCount) return false;
  const classScope = require("../utils/classScope");
  const mine = await classScope.dashboardClasses(db, req);
  if (mine) return mine.has(classId);
  const perms = require("../middleware/permissionMiddleware");
  const actor = perms.sessionActor(req);
  for (const key of [perms.PERMISSIONS.MANAGE_STUDENTS, perms.PERMISSIONS.MANAGE_TRANSPORTATION, perms.PERMISSIONS.TRANSPORT_CARPOOLS]) {
    if (await perms.userHasPermission(db, actor, key)) return true;
  }
  return false;
}
module.exports.staffSeesClass = staffSeesClass;
