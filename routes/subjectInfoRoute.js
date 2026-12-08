"use strict";

// Subject descriptions (feature subject_descriptions), mounted in server.js at /subject-info: one small door per kind of person.
const express = require("express");
const { isAuthenticated, blockGuardians } = require("../middleware/middleware");
const { isGuardianAuthenticated } = require("../middleware/guardianAuthMiddleware");
const { isStudentAuthenticated } = require("../middleware/studentAuthMiddleware");
const controller = require("../controllers/subjectInfoController");

const router = express.Router();
const id = ":id(\\d+)";
const staffDoor = [isAuthenticated, blockGuardians];

router.get(`/staff/${id}`, ...staffDoor, controller.staff);
router.get("/edit.json", ...staffDoor, controller.edit);
router.post("/save", ...staffDoor, express.json({ limit: "120kb" }), controller.save);
router.get(`/guardian/${id}`, isGuardianAuthenticated, controller.guardian);
router.get(`/student/${id}`, isStudentAuthenticated, controller.student);
// A visitor of the online admission form: no sign-in; the school is the form's own.
router.get(`/public/${id}`, controller.publicDoor);

module.exports = router;
