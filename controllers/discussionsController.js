"use strict";

// Class discussions (feature class_discussions, utils/classDiscussions.js): the answers for the three people who use them.
//   Staff (classroom Class Tools › Discussions)     /common/discussions/...        create, read, post, moderate
//   Students (student portal)                       /student/discussions/...       read and post in the ones they are invited to, report a post
//   Parents (a child's page)                        /guardian/child/discussions/.. read only, for their own child
// Every answer is JSON except the two portal pages. All the rules live in utils/classDiscussions.js (accessFor and friends).
const multer = require("multer");
const discussions = require("../utils/classDiscussions");
const files = require("../utils/discussionFiles");
const grading = require("../utils/discussionGrading");
const { uploadErrorMessage } = require("../utils/uploadSafety");

const { DiscussionError, toId } = discussions;
const nonNegative = (value) => { const n = Number(value); return Number.isSafeInteger(n) && n >= 0 && String(value).trim() !== "" ? n : null; };

// One handler wrapper: a refusal becomes its own words and status; a busy database goes to the error page; anything else is a plain "try again".
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (error) {
    if (error instanceof DiscussionError) {
      if (res.headersSent) return undefined;
      return res.status(error.status).json({ success: false, message: error.message, code: error.code || undefined });
    }
    if (require("../middleware/errorMiddleware").isDatabaseUnavailable(error)) return next(error);
    console.error("[Discussions]", error && error.stack ? error.stack.split("\n").slice(0, 3).join(" | ") : error);
    if (res.headersSent) return undefined;
    return res.status(500).json({ success: false, message: "That didn't work. Try again." });
  }
};
const noStore = (res) => res.set("Cache-Control", "private, no-store");
const ok = (res, data = {}) => { noStore(res); return res.json({ success: true, ...data }); };

// ── Files on a post (read into memory, at most five, each a picture or a document) ─────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: files.MAX_FILE_BYTES, files: files.MAX_FILES, fields: 16, fieldSize: 24 * 1024, parts: 28 },
  fileFilter: (req, file, cb) => {
    if (files.isAllowedEnding(file.originalname)) return cb(null, true);
    const error = new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname);
    error.message = `${files.displayName(file.originalname)}: only ${files.SHOWN} can be sent.`;
    error.blockedType = true;
    return cb(error);
  },
});
// A refused upload answers in words, never as a page.
const takeFiles = (req, res, next) => {
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > files.MAX_POST_BYTES + 512 * 1024) return res.status(413).json({ success: false, message: `Files on one post can be up to ${Math.round(files.MAX_POST_BYTES / 1048576)} MB together.` });
  return upload.array("files", files.MAX_FILES)(req, res, (error) => {
    if (!error) return next();
    let message = uploadErrorMessage(error) || "Those files couldn't be accepted.";
    if (error.blockedType && error.message && !/^That file type/.test(error.message)) message = error.message;
    if (error.code === "LIMIT_FILE_SIZE") message = `A file is over ${files.MAX_FILE_MB} MB.`;
    if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" && !error.blockedType) message = `Add up to ${files.MAX_FILES} files to one post.`;
    return res.status(400).json({ success: false, message });
  });
};

// A video's poster: one small picture, never more than 400 KB.
const posterUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 400 * 1024, files: 1, fields: 2, parts: 4 } });
const takePoster = (req, res, next) => posterUpload.single("poster")(req, res, (error) => (error ? res.status(400).json({ success: false, message: "The poster is too big." }) : next()));
const uploads = require("../utils/discussionUploads");
// What a post carries besides its words: the ready direct uploads it names and, for a teacher, who it is for.
const postInput = (req) => ({
  body: req.body && req.body.body, replyTo: req.body && req.body.replyTo, uploads: req.files,
  uploadIds: req.body && req.body.uploadIds !== undefined ? [].concat(req.body.uploadIds) : [], audienceStudentId: req.body && req.body.audienceStudentId,
});

const urlsFor = (base, suffix = "") => (discussionId) => (attachment, thumb) =>
  `${base}/${discussionId}/file/${attachment.attachment_id}${thumb ? `?thumb=1${suffix ? `&${suffix}` : ""}` : (suffix ? `?${suffix}` : "")}`;

module.exports = (db) => {
  // The posts of a discussion for whoever may read it; `before` pages back, `after` and `since` are the light poll.
  async function sendPosts(req, res, access, base, suffix = "") {
    const before = toId(req.query.before);
    const after = req.query.after === undefined ? null : nonNegative(req.query.after);
    const page = await discussions.postsPage(db, access, {
      before, after, since: req.query.since, limit: Number(req.query.limit) || undefined, urlFor: urlsFor(base, suffix)(access.discussion.discussion_id),
    });
    const state = { status: access.discussion.status, canPost: access.canPost, muted: Boolean(access.muted) };
    // A closed discussion reopened for some people: whether it is for this person, and for how many.
    if (access.discussion.status === "closed") state.reopened = { forMe: Boolean(access.reopened), count: await discussions.reopenedCount(db, access.discussion.discussion_id) };
    else state.reopened = { forMe: false, count: 0 };
    // A student's own progress on a graded discussion, so the strip follows each post.
    if (access.role === "student") state.progress = await require("../utils/discussionGrading").progressFor(db, access.discussion, access.person.id).catch(() => null);
    return ok(res, { ...page, state });
  }

  const staff = {
    list: handle(async (req, res) => {
      const access = await discussions.classAccess(db, req, req.params.classId);
      const list = await discussions.listForStaff(db, access, { q: String(req.query.q || ""), status: String(req.query.status || "") });
      ok(res, { discussions: list, className: access.cls.class_name, canCreate: access.person.canPost, me: { name: access.person.name }, visibilityReady: Boolean((await require("../utils/discussionVisibility").flags(db)).vis) });
    }),
    people: handle(async (req, res) => {
      const access = await discussions.classAccess(db, req, req.params.classId);
      ok(res, await discussions.people(db, access, { q: String(req.query.q || "") }));
    }),
    create: handle(async (req, res) => {
      const access = await discussions.classAccess(db, req, req.params.classId);
      const made = await discussions.create(db, req, access, req.body || {});
      ok(res, made);
    }),
    detail: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, { discussion: await discussions.detail(db, access), attention: await discussions.attention(db, access) });
    }),
    posts: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      await sendPosts(req, res, access, "/common/discussions");
    }),
    post: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.addPost(db, access, postInput(req)));
    }),
    hide: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      const body = req.body || {};
      ok(res, await discussions.hidePost(db, req, access, { postId: body.postId, hidden: body.hidden !== false && body.hidden !== "false", reason: body.reason }));
    }),
    status: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.setStatus(db, req, access, String((req.body || {}).status || "")));
    }),
    reopen: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.reopen(db, req, access, req.body || {}));
    }),
    pin: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.setPinned(db, req, access, (req.body || {}).pinned === true));
    }),
    update: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.updateOptions(db, req, access, req.body || {}));
    }),
    members: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.members(db, access));
    }),
    changeMembers: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.changeMembers(db, req, access, req.body || {}));
    }),
    dismiss: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await discussions.dismissReports(db, req, access, (req.body || {}).postId));
    }),
    file: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      const attachment = await discussions.attachmentFor(db, access, req.params.attachmentId);
      await files.open(res, attachment, { thumb: req.query.thumb === "1" });
    }),

    // ── Graded discussions (feature discussion_grading, utils/discussionGrading.js) ──
    gradingOptionsForClass: handle(async (req, res) => {
      const access = await discussions.classAccess(db, req, req.params.classId);
      ok(res, await grading.options(db, req, access));
    }),
    gradingOptions: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      const cls = { class_id: access.discussion.class_id };
      ok(res, await grading.options(db, req, { orgId: Number(access.discussion.organization_id), cls }, access.discussion.discussion_id));
    }),
    gradingSave: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "staff");
      ok(res, await grading.saveSetup(db, req, access, req.body || {}));
    }),
    markingData: handle(async (req, res) => { ok(res, await grading.marking(db, req, req.params.id)); }),
    markingStudent: handle(async (req, res) => { ok(res, await grading.contribution(db, req, req.params.id, req.params.studentId)); }),
    markingSave: handle(async (req, res) => { ok(res, await grading.saveGrade(db, req, req.params.id, req.body || {})); }),
    markingSuggestAll: handle(async (req, res) => { ok(res, await grading.suggestAll(db, req, req.params.id)); }),
    markingApprove: handle(async (req, res) => { ok(res, await grading.approveAll(db, req, req.params.id)); }),
    // Review for a school with no written-answer reviews: the graded discussions still to grade, in the Review drawer.
    reviewPage: handle(async (req, res) => {
      const classId = toId(req.query.classId);
      if (!classId) throw new DiscussionError(400, "Choose a class.");
      await discussions.classAccess(db, req, classId);
      noStore(res);
      const gradedDiscussions = await grading.reviewList(db, req, classId, toId(req.query.termId));
      return res.render("common/discussionReview", { title: "Review", hideGlobalHeader: true, hideGlobalFooter: true, hideGlobalChatbot: true, isEmbedded: true, gradedDiscussions });
    }),
    // The marking screen, opened inside Review (a drawer in the classroom); a visit on its own goes to the class's Discussions.
    markingPage: handle(async (req, res) => {
      const embedded = String(req.query.embed || "") === "workspace" || String(req.get("Sec-Fetch-Dest") || "") === "iframe";
      const { access, link } = await grading.gradingAccess(db, req, req.params.id);
      if (!embedded) return res.redirect(`/common/classDashboard/${access.discussion.class_id}/discussions/${access.discussion.discussion_id}`);
      noStore(res);
      return res.render("common/discussionGrading", {
        title: "Grade discussion", hideGlobalHeader: true, hideGlobalFooter: true, hideGlobalChatbot: true, isEmbedded: true,
        discussionId: Number(access.discussion.discussion_id), assessmentName: link.assessment_title,
      });
    }),
  };

  const student = {
    // The Discussions page of the student portal: it opens only for a student invited to at least one.
    page: handle(async (req, res) => {
      const me = await discussions.studentPrincipal(db, req);
      const tile = me ? await discussions.tileFor(db, me) : { show: false };
      if (!tile.show) {
        if (typeof req.flash === "function") req.flash("error", "You don't have any discussions yet.");
        return res.redirect("/student/dashboard");
      }
      noStore(res);
      return res.render("student/discussions", { title: "Discussions", me: { name: me.name }, openId: toId(req.query.open) || 0 });
    }),
    list: handle(async (req, res) => {
      const me = await discussions.studentPrincipal(db, req);
      if (!me) throw new DiscussionError(403, "You can't open discussions.");
      if (!(await require("../utils/classSettings").discussionsOn(db, me.orgId, me.classId, "students"))) throw new DiscussionError(404, "Discussions aren't on for your class.", "off");
      ok(res, { discussions: await discussions.listForStudent(db, me, { q: String(req.query.q || "") }), me: { name: me.name } });
    }),
    detail: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "student");
      ok(res, { discussion: await discussions.detail(db, access) });
    }),
    posts: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "student");
      await sendPosts(req, res, access, "/student/discussions");
    }),
    post: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "student");
      ok(res, await discussions.addPost(db, access, postInput(req)));
    }),
    report: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "student");
      ok(res, await discussions.reportPost(db, req, access, { postId: (req.body || {}).postId, reason: (req.body || {}).reason }));
    }),
    file: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "student");
      await files.open(res, await discussions.attachmentFor(db, access, req.params.attachmentId), { thumb: req.query.thumb === "1" });
    }),
  };

  // Parents: only discussions a teacher included parents in, through their own child; they read, post and report like students
  // do (as "Parent of <child>"), one entry for a discussion even with several children in it.
  const parent = {
    page: handle(async (req, res) => {
      // One child's discussions: the page is that child's, and shows only where that child is in at least one.
      const link = await discussions.guardianChild(db, req, req.query.studentId);
      const tile = link && req.session.guardianId ? await discussions.guardianTile(db, Number(req.session.organizationId), Number(req.session.guardianId), link.student.id) : { show: false };
      if (!tile.show) {
        if (typeof req.flash === "function") req.flash("error", "There are no discussions to show yet.");
        return res.redirect(link ? `/guardian/child?studentId=${link.student.id}` : "/guardian/dashboard");
      }
      noStore(res);
      const back = link ? { id: link.student.id, name: link.student.fullName } : null;
      return res.render("guardian/discussions", { title: "Discussions", child: back, openId: toId(req.query.open) || 0 });
    }),
    list: handle(async (req, res) => {
      if (!req.session.guardianId) throw new DiscussionError(403, "You can't open discussions.");
      const link = req.query.studentId ? await discussions.guardianChild(db, req, req.query.studentId) : null;
      if (req.query.studentId && !link) throw new DiscussionError(404, "That discussion isn't available.");
      ok(res, { discussions: await discussions.listForGuardian(db, Number(req.session.organizationId), Number(req.session.guardianId), { q: String(req.query.q || ""), childId: link ? link.student.id : null }) });
    }),
    detail: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "parent", { studentId: req.query.studentId });
      ok(res, { discussion: await discussions.detail(db, access) });
    }),
    posts: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "parent", { studentId: req.query.studentId });
      await sendPosts(req, res, access, "/guardian/child/discussions", req.query.studentId ? `studentId=${encodeURIComponent(toId(req.query.studentId) || "")}` : "");
    }),
    post: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "parent", { studentId: req.body && req.body.childId });
      ok(res, await discussions.addPost(db, access, { ...postInput(req), childId: req.body && req.body.childId }));
    }),
    report: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "parent");
      ok(res, await discussions.reportPost(db, req, access, { postId: (req.body || {}).postId, reason: (req.body || {}).reason }));
    }),
    file: handle(async (req, res) => {
      const access = await discussions.accessFor(db, req, req.params.id, "parent", { studentId: req.query.studentId });
      await files.open(res, await discussions.attachmentFor(db, access, req.params.attachmentId), { thumb: req.query.thumb === "1" });
    }),
  };

  // Direct uploads and deleting one's own post: the same for all three doors (each re-checks who is asking).
  for (const [door, kind] of [[staff, "staff"], [student, "student"], [parent, "parent"]]) {
    const accessOf = (req, body) => discussions.accessFor(db, req, req.params.id, kind, kind === "parent" ? { studentId: (body && body.childId) || req.query.studentId } : {});
    door.uploadStart = handle(async (req, res) => { ok(res, await uploads.start(db, await accessOf(req, req.body), req.body || {})); });
    door.uploadComplete = handle(async (req, res) => { ok(res, await uploads.complete(db, await accessOf(req, req.body), req.params.uploadId)); });
    door.uploadPoster = handle(async (req, res) => { ok(res, await uploads.poster(db, await accessOf(req, req.body), req.params.uploadId, req.file)); });
    door.uploadCancel = handle(async (req, res) => { ok(res, await uploads.cancel(db, await accessOf(req, req.body), req.params.uploadId)); });
    door.deletePost = handle(async (req, res) => { ok(res, await discussions.deletePost(db, req, await accessOf(req, req.body), (req.body || {}).postId)); });
  }

  return { staff, student, parent, takeFiles, takePoster };
};
