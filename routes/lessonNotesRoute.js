"use strict";

// Lesson plans (feature lesson_notes), mounted in server.js at /common/lesson-notes.
//   The classroom's routes carry the class and share its guards (a teacher only a class and subjects they teach,
//   a limited supervisor only their own classes); the note's own class is checked again in utils/lessonNotes.js.
//   Management's routes (/manage...) need Inspect Lesson Plans.
const express = require("express");
const db = require("../config/db");
const { isAuthenticated, blockGuardians } = require("../middleware/middleware");
const classScope = require("../utils/classScope");
const controller = require("../controllers/lessonNotesController");

const router = express.Router();
const json = express.json({ limit: "120kb" });
const id = ":id(\\d+)";
const inClassroom = [isAuthenticated, blockGuardians, classScope.requireClassScope(db), classScope.requireClassDashboardAccess(db)];
const { staff, manage } = controller;

// Management › Lesson plans: Inspect Lesson Plans. Before the classroom's routes, whose paths are numbers.
const inspection = [isAuthenticated, blockGuardians, manage.inspector];
router.get("/manage", ...inspection, manage.page);
router.get("/manage/list.json", ...inspection, manage.list);
// Writing from Management (anyone holding Inspect Lesson Plans, any class of the school): the same answers as the classroom's.
const w = manage.write;
router.get("/manage/classes.json", ...inspection, manage.classes);
router.get("/manage/meta.json", ...inspection, w.meta);
router.get("/manage/targets.json", ...inspection, w.targets);
router.post("/manage/save", ...inspection, json, w.save);
router.get(`/manage/${id}/edit.json`, ...inspection, manage.editData);
router.post(`/manage/${id}/files`, ...inspection, ...w.addFiles);
router.post(`/manage/${id}/files/:fileId(\\d+)/delete`, ...inspection, json, w.removeFile);
router.get(`/manage/${id}`, ...inspection, manage.note);
router.post(`/manage/${id}/review`, ...inspection, json, manage.review);
router.get(`/manage/${id}/file/:fileId(\\d+)`, ...inspection, manage.file);

// The classroom.
router.get("/meta.json", ...inClassroom, staff.meta);
router.get("/list.json", ...inClassroom, staff.list);
router.get("/targets.json", ...inClassroom, staff.targets);
router.post("/save", isAuthenticated, blockGuardians, json, classScope.requireClassScope(db), classScope.requireClassDashboardAccess(db), staff.save);
router.get(`/${id}/note.json`, ...inClassroom, staff.one);
router.post(`/${id}/copy`, isAuthenticated, blockGuardians, json, classScope.requireClassScope(db), classScope.requireClassDashboardAccess(db), staff.copy);
router.post(`/${id}/delete`, isAuthenticated, blockGuardians, json, classScope.requireClassScope(db), classScope.requireClassDashboardAccess(db), staff.remove);
// Files: the class is in the address (?classId=), so the guards read it before the upload is.
router.post(`/${id}/files`, ...inClassroom, ...staff.addFiles);
router.post(`/${id}/files/:fileId(\\d+)/delete`, isAuthenticated, blockGuardians, json, classScope.requireClassScope(db), classScope.requireClassDashboardAccess(db), staff.removeFile);
router.get(`/${id}/file/:fileId(\\d+)`, ...inClassroom, staff.file);

module.exports = router;
