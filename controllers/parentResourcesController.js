"use strict";

// The question set form's parent section: show it on the portal, notes, and files.
const parentResources = require("../utils/parentResources");

const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};

async function answer(req, res, work) {
  try {
    const result = await work();
    if (!result) return res.status(404).json({ success: false, message: "That set no longer exists." });
    return res.json({ success: true, ...result });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    console.error("[Parent resources]", error.message);
    return res.status(500).json({ success: false, message: "Something went wrong. Try again." });
  }
}

// Lesson plans as resources (feature lesson_notes, utils/lessonNoteResources.js): the picker's list and adding one.
function lessonNoteFailure(res, error) {
  if (error instanceof require("../utils/lessonNotes").LessonNoteError) return res.status(error.status).json({ success: false, message: error.message });
  console.error("[Parent resources] lesson plan:", error.message);
  return res.status(500).json({ success: false, message: "Something went wrong. Try again." });
}
const manager = (req) => require("../utils/sessionRole").isManagerSession(req.session);
const userOf = (req) => Number(req.session.userId || req.session.user?.user_id || 0) || 0;

module.exports = {
  lessonNoteCandidates: async (req, res, db) => {
    try {
      const result = await require("../utils/lessonNoteResources").candidates(db, {
        organizationId: Number(req.session.organizationId), questionSetId: toId(req.query.questionSetId), assessmentId: toId(req.query.assessmentId),
        userId: userOf(req), manager: manager(req), q: req.query.q,
      });
      return res.json({ success: true, ...result });
    } catch (error) {
      return lessonNoteFailure(res, error);
    }
  },

  addLessonNote: async (req, res, db) => {
    try {
      const file = await require("../utils/lessonNoteResources").add(db, {
        organizationId: Number(req.session.organizationId), questionSetId: toId(req.body?.questionSetId), noteId: req.body?.noteId, userId: userOf(req), manager: manager(req),
      });
      return res.json({ success: true, file });
    } catch (error) {
      return lessonNoteFailure(res, error);
    }
  },

  read: (req, res, db) => answer(req, res, () => parentResources.readSettings(db, req.session.organizationId, toId(req.query.questionSetId))),

  save: (req, res, db) => answer(req, res, async () => {
    const students = Object.prototype.hasOwnProperty.call(req.body || {}, "students")
      ? req.body.students === true : undefined;
    const saved = await parentResources.saveSettings(db, req.session.organizationId, toId(req.body?.questionSetId), { show: req.body?.show === true, notes: req.body?.notes, students });
    return saved ? {} : null;
  }),

  addLink: (req, res, db) => answer(req, res, async () => {
    const organizationId = req.session.organizationId;
    const questionSetId = toId(req.body?.questionSetId);
    if (!(await parentResources.readSettings(db, organizationId, questionSetId))) return null;
    const link = await parentResources.addLink(db, organizationId, questionSetId, { url: req.body?.url, label: req.body?.label }, req.session.userId || req.session.user?.user_id || null);
    if (!link) {
      const error = new Error("Give a link that starts with https://");
      error.status = 400;
      throw error;
    }
    return { file: link };
  }),

  // One file for a question's help (utils/questionHelp.js): returned, saved with the question.
  questionHelpFile: async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ success: false, message: "Choose a file first." });
    const fileProblem = require("../utils/resourceFileRules").checkResourceFile(file);
    if (fileProblem) return res.status(400).json({ success: false, message: fileProblem });
    try {
      const crypto = require("crypto");
      const path = require("path");
      const key = `question-help/${Number(req.session.organizationId)}/${crypto.randomUUID()}${path.extname(String(file.originalname || "")).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 12)}`;
      const { uploadToS3 } = require("../middleware/s3Upload");
      const url = await uploadToS3(file, key);
      return res.json({ success: true, file: { name: String(file.originalname || "File").slice(0, 200), key, url } });
    } catch (error) {
      console.error("[Question help] upload:", error.message);
      return res.status(500).json({ success: false, message: "That file could not be uploaded. Try again." });
    }
  },

  addFiles: (req, res, db) => answer(req, res, async () => {
    const organizationId = req.session.organizationId;
    const questionSetId = toId(req.body?.questionSetId);
    if (!(await parentResources.readSettings(db, organizationId, questionSetId))) return null;
    for (const file of req.files || []) {
      const problem = require("../utils/resourceFileRules").checkResourceFile(file);
      if (problem) {
        const error = new Error(problem);
        error.status = 400;
        throw error;
      }
    }
    return { files: await parentResources.addFiles(db, organizationId, questionSetId, req.files || [], req.session.userId || req.session.user?.user_id || null) };
  }),

  removeFile: (req, res, db) => answer(req, res, async () => {
    const removed = await parentResources.removeFile(db, req.session.organizationId, toId(req.params.id));
    return removed ? {} : null;
  }),
};

