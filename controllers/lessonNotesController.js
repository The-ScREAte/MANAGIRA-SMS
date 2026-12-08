"use strict";

// Lesson plans (feature lesson_notes, utils/lessonNotes.js): the answers for the two kinds of people who use them.
//   The classroom (Class Tools › Agenda & schedule › Agenda › Lesson plans)   /common/lesson-notes/...        write, list, copy, files
//   Management › Lesson plans (Inspect Lesson Plans)                          /common/lesson-notes/manage/... read every posted note, review it
// Every answer checks the feature, then who is asking, then the class or school. The rules are in utils/lessonNotes.js.
const multer = require("multer");
const db = require("../config/db");
const notes = require("../utils/lessonNotes");
const lessonFiles = require("../utils/lessonNoteFiles");
const { logOrganizationActivity } = require("../utils/activityLog");
const { isEmbeddedRequest } = require("../utils/embeddedMode");
const { uploadErrorMessage } = require("../utils/uploadSafety");

const { LessonNoteError } = notes;
const MARK = "[LessonNotes]";
const orgOf = (req) => Number(req.session && req.session.organizationId);
const userIdOf = (req) => Number((req.session && (req.session.userId || (req.session.user && req.session.user.user_id))) || 0) || 0;
const noStore = (res) => res.set("Cache-Control", "private, no-store");
const ok = (res, data = {}) => { noStore(res); return res.json({ success: true, ...data }); };
const off = (req) => !notes.featureOn(orgOf(req));

// One wrapper: a refusal becomes its own words and status; a busy database goes to the error page; anything else is a plain "try again".
const handle = (fn) => async (req, res, next) => {
  try {
    if (off(req)) return res.status(404).json({ success: false, message: "Lesson plans aren't available for this school yet." });
    return await fn(req, res, next);
  } catch (error) {
    if (error instanceof LessonNoteError) {
      if (res.headersSent) return undefined;
      return res.status(error.status).json({ success: false, error: error.message, message: error.message });
    }
    if (require("../middleware/errorMiddleware").isDatabaseUnavailable(error)) return next(error);
    console.error(MARK, error && error.stack ? error.stack.split("\n").slice(0, 3).join(" | ") : error);
    if (res.headersSent) return undefined;
    return res.status(500).json({ success: false, error: "That didn't work. Try again.", message: "That didn't work. Try again." });
  }
};

// Management's door for writing (routes under /manage, behind the inspector guard): any class of the school, every subject.
const inClassManage = (fn) => handle(async (req, res) => {
  const source = { ...(req.query || {}), ...(req.body && typeof req.body === "object" ? req.body : {}) };
  const scope = await notes.privilegedScope(db, req, source.classId);
  return fn(req, res, scope);
});
// The classroom's door: the class comes from the request and the agenda's rules decide who may open it.
const inClass = (fn) => handle(async (req, res) => {
  const source = { ...(req.query || {}), ...(req.body && typeof req.body === "object" ? req.body : {}) };
  const scope = await notes.scopeFor(db, req, source.classId);
  return fn(req, res, scope);
});

// ---- activity log: one plain line for each thing that happens (what was written is never copied into it) ----
function log(req, { action, note, className, description, recordLabel }) {
  const who = notes.actorName(req);
  logOrganizationActivity({
    organizationId: orgOf(req), userId: userIdOf(req) || null, userName: who, userRole: (req.session && req.session.userRole) || null,
    actionType: action, moduleName: "Lesson plans", pagePath: "/common/lesson-notes", recordType: "Lesson plan", recordId: String(note.id),
    recordLabel: recordLabel || note.title, description: description.replace("{who}", who), changedFields: [], ipAddress: req.ip,
  }, db).catch((error) => console.error(MARK, "activity log:", error.message));
}
const nameOf = (value) => String(value || "").slice(0, 120);

// ---- multipart files: at most five, each a picture or a document, read into memory ---------------------------------
const discussionFiles = require("../utils/discussionFiles");
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: lessonFiles.MAX_FILE_BYTES, files: lessonFiles.MAX_FILES, fields: 6, fieldSize: 4 * 1024, parts: 14 },
  // A file whose ending isn't on the short list is named and refused before it is read; what is inside is checked once it arrives.
  fileFilter: (req, file, cb) => {
    if (discussionFiles.isAllowedEnding(file.originalname)) return cb(null, true);
    const error = new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname);
    error.message = `${discussionFiles.displayName(file.originalname)}: only ${lessonFiles.SHOWN} can be added.`;
    error.blockedType = true;
    return cb(error);
  },
});
const takeFiles = (req, res, next) => {
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > lessonFiles.MAX_TOTAL_BYTES + 512 * 1024) return res.status(413).json({ success: false, message: `Files on one lesson plan can be up to ${Math.round(lessonFiles.MAX_TOTAL_BYTES / 1048576)} MB together.` });
  return upload.array("files", lessonFiles.MAX_FILES)(req, res, (error) => {
    if (!error) return next();
    let message = uploadErrorMessage(error) || "Those files couldn't be accepted.";
    if (error.blockedType && error.message) message = error.message;
    else if (error.code === "LIMIT_FILE_SIZE") message = `A file is over ${lessonFiles.MAX_FILE_MB} MB.`;
    else if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") message = `Add up to ${lessonFiles.MAX_FILES} files to a lesson plan.`;
    return res.status(400).json({ success: false, message });
  });
};

// The same answers for the classroom (the person's own classes and subjects) and for Management (someone holding Inspect Lesson Plans: any class).
const staffFor = (inClass) => ({
  meta: inClass(async (req, res, scope) => ok(res, { meta: await notes.meta(db, scope) })),

  list: inClass(async (req, res, scope) => ok(res, await notes.list(db, scope, {
    mine: req.query.mine !== "0", q: req.query.q, subjectId: req.query.subjectId, status: String(req.query.status || ""), page: req.query.page, limit: req.query.limit,
  }))),

  targets: inClass(async (req, res, scope) => ok(res, { classes: await notes.targets(db, scope, req) })),

  one: inClass(async (req, res, scope) => ok(res, { note: await notes.detail(db, scope, req.params.id) })),

  save: inClass(async (req, res, scope) => {
    const body = req.body || {};
    const result = await notes.save(db, scope, req, body);
    const row = await notes.noteRow(db, scope.organizationId, result.id);
    const subjectName = row ? row.subject_name : "";
    if (result.queued) {
      // In the background: alerting never holds up the save.
      notes.alertInspectors(db, {
        organizationId: scope.organizationId, note: { id: result.id, title: row ? row.title : "" }, className: scope.className, subjectName,
        authorId: scope.userId, authorName: notes.actorName(req), again: result.requeued,
      }).catch((error) => console.error(MARK, "alert:", error.message));
    }
    const verb = result.created ? (result.status === "posted" ? "Posted" : "Wrote") : (result.status === "posted" ? "Updated and posted" : "Updated");
    log(req, {
      action: result.created ? "Created" : "Updated", note: { id: result.id, title: row ? row.title : "" }, className: scope.className,
      description: `{who} ${verb.toLowerCase()} a lesson plan for ${scope.className}${subjectName ? ` (${nameOf(subjectName)})` : ""}${result.status === "posted" && result.inspected ? "; it is waiting for review" : ""}.`,
    });
    // One note per class it was also posted to: each is alerted and logged for its own class.
    for (const copy of result.copies || []) {
      const copyRow = await notes.noteRow(db, scope.organizationId, copy.id);
      if (copy.queued) {
        notes.alertInspectors(db, {
          organizationId: scope.organizationId, note: { id: copy.id, title: copyRow ? copyRow.title : "" }, className: copy.className, subjectName: copyRow ? copyRow.subject_name : "",
          authorId: scope.userId, authorName: notes.actorName(req), again: false,
        }).catch((error) => console.error(MARK, "alert:", error.message));
      }
      log(req, {
        action: "Created", note: { id: copy.id, title: copyRow ? copyRow.title : "" },
        description: `{who} ${result.status === "posted" ? "posted" : "wrote"} a lesson plan for ${nameOf(copy.className)} (from ${nameOf(scope.className)})${copy.queued ? "; it is waiting for review" : ""}.`,
      });
    }
    return ok(res, {
      id: result.id, status: result.status, reviewStatus: result.reviewStatus, queued: result.queued,
      copies: (result.copies || []).map((c) => ({ id: c.id, classId: c.classId, className: c.className, queued: c.queued })),
    });
  }),

  copy: inClass(async (req, res, scope) => {
    const body = req.body || {};
    const made = await notes.duplicate(db, scope, req, req.params.id, { date: body.date, classId: body.toClassId, subjectId: body.subjectId });
    log(req, { action: "Created", note: { id: made.id, title: "" }, recordLabel: `Copy of lesson plan ${Number(req.params.id)}`, description: `{who} copied a lesson plan to ${nameOf(made.className)} as a draft.` });
    return ok(res, made);
  }),

  remove: inClass(async (req, res, scope) => {
    const gone = await notes.remove(db, scope, req.params.id);
    await lessonFiles.discard(gone.files);
    log(req, { action: "Deleted", note: { id: gone.id, title: gone.label }, description: `{who} removed a draft lesson plan for ${nameOf(gone.className)}.` });
    return ok(res, {});
  }),

  addFiles: [takeFiles, inClass(async (req, res, scope) => {
    const result = await notes.addFiles(db, scope, req.params.id, req.files || []);
    if (result.added) log(req, { action: "Updated", note: { id: result.note.id, title: result.note.title }, description: `{who} added ${result.added} file${result.added === 1 ? "" : "s"} to a lesson plan.` });
    return ok(res, { added: result.added, errors: result.errors });
  })],

  removeFile: inClass(async (req, res, scope) => {
    const gone = await notes.removeFile(db, scope, req.params.id, req.params.fileId);
    await lessonFiles.discard([gone]);
    log(req, { action: "Updated", note: { id: gone.note.id, title: gone.note.title }, description: "{who} removed a file from a lesson plan." });
    return ok(res, {});
  }),

  file: inClass(async (req, res, scope) => {
    const file = await notes.fileFor(db, scope, req.params.id, req.params.fileId);
    return lessonFiles.open(res, file);
  }),
});
const staff = staffFor(inClass);

// ---- Management › Lesson plans (Inspect Lesson Plans) ----------------------------------------------------------------
// The guard of every route below: the feature and the permission, in words for a page and in JSON for a script.
async function inspector(req, res, next) {
  try {
    const wantsJson = req.xhr || /json/i.test(req.get("accept") || "") || req.method !== "GET";
    if (off(req) || !(await notes.manageAccess(db, req))) {
      if (!wantsJson) { req.flash("error", "You don't have access to lesson plans."); return res.redirect("/common/orgDashboard"); }
      return res.status(403).json({ success: false, message: "Reading every lesson plan needs the Inspect Lesson Plans permission." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}
const managerOf = (req) => require("../utils/sessionRole").isManagerSession(req.session);
const reviewerOf = (req) => ({ organizationId: orgOf(req), reviewerId: userIdOf(req) || null, reviewerName: notes.actorName(req) || String((req.session && req.session.organizationName) || "A reviewer") });

const staffManage = staffFor(inClassManage);

const manage = {
  inspector,
  write: staffManage,
  classes: handle(async (req, res) => ok(res, { classes: await notes.manageClasses(db, orgOf(req)) })),

  // GET /common/lesson-notes/manage: the panel. Opened on its own it goes into Management.
  page: async (req, res, next) => {
    try {
      const embedded = isEmbeddedRequest(req, "lessonNotes") || String(req.get("Sec-Fetch-Dest") || "") === "iframe";
      if (!embedded) return res.redirect(`/common/management?panel=lesson-notes&page=${encodeURIComponent(req.originalUrl)}&label=${encodeURIComponent("Lesson plans")}`);
      const organizationId = orgOf(req);
      const ready = await notes.ready(db);
      const filters = ready ? await notes.manageFilters(db, organizationId) : { classes: [], subjects: [], teachers: [] };
      noStore(res);
      return res.render("common/lessonNotesManage", {
        title: "Lesson plans", isEmbedded: true, hideGlobalHeader: true, hideGlobalFooter: true, hideGlobalChatbot: true,
        ready, filters, open: notes.idOf(req.query.open) || 0,
        // Whoever holds Inspect Lesson Plans and is a member of staff may write one from here (the school's own sign-in has no name to put on it).
        canWrite: await require("../utils/workspace").isOrgMember(db, req),
      });
    } catch (error) {
      return next(error);
    }
  },

  list: handle(async (req, res) => {
    const result = await notes.manageList(db, orgOf(req), {
      classId: req.query.classId, subject: req.query.subject, teacherId: req.query.teacherId, from: req.query.from, to: req.query.to,
      status: req.query.status, q: req.query.q, page: req.query.page, limit: req.query.limit,
    });
    return ok(res, result);
  }),

  // GET /common/lesson-notes/manage/:id: one note, read only, for the right-hand drawer.
  note: async (req, res, next) => {
    try {
      const organizationId = orgOf(req);
      noStore(res);
      let note = null;
      let problem = "";
      try {
        note = await notes.manageDetail(db, organizationId, req.params.id, userIdOf(req), { manager: managerOf(req) });
      } catch (error) {
        if (!(error instanceof LessonNoteError)) throw error;
        problem = error.message;
        res.status(error.status);
      }
      return res.render("common/lessonNoteReview", {
        title: note ? note.title : "Lesson plan", hideGlobalHeader: true, hideGlobalFooter: true, hideGlobalChatbot: true,
        note, problem, drawerId: String(req.query.drawerId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40),
      });
    } catch (error) {
      return next(error);
    }
  },

  review: handle(async (req, res) => {
    const body = req.body || {};
    const actor = reviewerOf(req);
    const done = await notes.review(db, actor, req.params.id, { decision: body.decision, comment: body.comment, version: body.version });
    const words = done.decision === "reviewed" ? "marked a lesson plan Reviewed" : "marked a lesson plan Needs changes";
    log(req, { action: "Updated", note: { id: done.id, title: done.note.title }, description: `{who} ${words} (${nameOf(done.note.class_name)}).` });
    notes.alertAuthor(db, { organizationId: actor.organizationId, note: done.note, decision: done.decision, comment: done.comment, reviewerName: actor.reviewerName })
      .catch((error) => console.error(MARK, "alert:", error.message));
    return ok(res, { id: done.id, reviewStatus: done.decision });
  }),

  // The plan as the form needs it to change it (its author, or a manager).
  editData: handle(async (req, res) => {
    const note = await notes.manageDetail(db, orgOf(req), req.params.id, userIdOf(req), { manager: managerOf(req) });
    if (!note.canEdit) throw new LessonNoteError("You can change the lesson plans you wrote.", 403);
    return ok(res, { note });
  }),

  file: handle(async (req, res) => {
    const file = await notes.manageFile(db, orgOf(req), req.params.id, req.params.fileId);
    return lessonFiles.open(res, file);
  }),
};

module.exports = { staff, manage };
