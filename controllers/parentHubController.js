"use strict";

// The parent's side: a student's tiles, their homework and tests, documents, activities and
// the family calendar. A parent sees schoolwork only while their child can, and only when
// the teacher chose to show it. Every page checks the child is theirs first.
const sanitizeHtml = require("../utils/sanitizeHtml");
const features = require("../utils/shards/features");
const { listActivities } = require("../utils/classActivities");
const parentResources = require("../utils/parentResources");
const { guardianHasStudentAccess, parentsSeeChild } = require("./guardianController");
const { getOpenAssessments, resolveCurrentStudentTermContext } = require("./studentController");
const { getStudentTransportationSnapshot } = require("./transportationController");
const { getTransportationIntegrationStatus } = require("../utils/transportation");
const { getClassScheduleForTerm } = require("../utils/classScheduleService");
const assessmentApproval = require("../utils/assessmentApproval");
const testResults = require("../utils/testResults");

const HOMEWORK = /home\s*work|assignment|take[-\s]?home/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};
// Finished tests the teacher shared and posted (the assessments flow).
const resultsFor = (req, db, child) => (assessmentApproval.flowOn(req.session.organizationId)
  ? testResults.sharedResults(db, req.session.organizationId, child.id, { classId: child.classId, termId: child.termId }).catch(() => [])
  : Promise.resolve([]));
const hasQuestions = (res) => (res.locals.allowedFeatures || []).some((name) => /set assessment questions|assessment questions/i.test(String(name)));

function backToDashboard(req, res, message) {
  if (message) req.flash("error", message);
  return res.redirect("/guardian/dashboard");
}

async function childFor(req, db) {
  const organizationId = req.session.organizationId;
  const studentId = toId(req.query.studentId);
  if (!studentId || !(await guardianHasStudentAccess(db, req.session.guardianId, organizationId, studentId))) return null;
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.image_url, s.class_id, c.class_name
       FROM students s
       LEFT JOIN classes c ON c.class_id = s.class_id AND c.organization_id = s.organization_id
      WHERE s.student_id = $1 AND s.organization_id = $2`,
    [studentId, organizationId]
  );
  if (!rows[0]) return null;
  const { selectedTerm, enrolledClassId } = await resolveCurrentStudentTermContext(db, organizationId, studentId);
  return {
    id: studentId,
    firstName: rows[0].first_name || "",
    name: [rows[0].first_name, rows[0].last_name].filter(Boolean).join(" "),
    imageUrl: rows[0].image_url,
    className: rows[0].class_name || "",
    classId: enrolledClassId || rows[0].class_id,
    termId: selectedTerm ? selectedTerm.term_id : null,
  };
}

// What the child can open in the Testing Room right now, and the teacher shows to parents.
async function openWorkFor(db, organizationId, child) {
  if (!child.classId || !child.termId) return [];
  const open = await getOpenAssessments(db, organizationId, child.id, child.classId, child.termId);
  const shown = await parentResources.shownSets(db, organizationId, open.map((row) => Number(row.question_set_id)).filter(Boolean));
  return open.filter((row) => shown.has(Number(row.question_set_id))).map((row) => ({
    setId: Number(row.question_set_id),
    title: row.title,
    subject: row.subject_name,
    category: row.category || "",
    due: row.edit_window_end,
    questions: Number(row.question_count) || 0,
    homework: HOMEWORK.test(String(row.category || "")),
    notes: shown.get(Number(row.question_set_id)).parent_notes || "",
  }));
}

// Documents the school shared with the child's parents.
const studentDocs = require("../utils/studentDocuments");
// Only while the child's class shares student files with parents (Class settings).
async function familyDocsFor(req, db, child) {
  if ((await parentsSeeChild(db, req.session.organizationId, child.id)).files === false) return [];
  return studentDocs.listFor(db, req.session.organizationId, child.id, { family: true }).catch(() => []);
}

// guard(handler), or guard(allowed, handler) for a page only some children's families may open.
const guard = (...args) => {
  const handler = args[args.length - 1];
  const allowed = args.length > 1 ? args[0] : null;
  return async (req, res, db) => guarded(req, res, db, allowed, handler);
};
async function guarded(req, res, db, allowed, handler) {
  if (allowed && !allowed(req)) return backToDashboard(req, res);
  try {
    return await handler(req, res, db);
  } catch (error) {
    console.error("[Parent hub]", error.message);
    return backToDashboard(req, res, "That page could not load. Try again.");
  }
}

// The lesson plan behind a resource, for one of this parent's children: the resource's set must be one shown to the child's parents.
async function familyNoteFor(req, db, child, audience, resourceId) {
  const organizationId = req.session.organizationId;
  const resources = require("../utils/lessonNoteResources");
  const sets = await parentResources.termSetsForChild(db, organizationId, child.id, child.classId, child.termId);
  const note = await resources.familyNote(db, { organizationId, resourceId, audience, classId: child.classId });
  if (!note || !sets.some((row) => Number(row.question_set_id) === Number(note.setId))) return null;
  return note;
}

const withChild = (handler) => async (req, res, db) => {
  const child = await childFor(req, db);
  if (!child) return backToDashboard(req, res, "You do not have access to that student.");
  return handler(req, res, db, child);
};

// Children of this parent in this school, for the calendar.
// Whether a child's lunch shows to parents: the child's class
// takes it, and the class shares lunch with parents (Class settings).
async function lunchShownFor(db, organizationId, child) {
  if (!child.classId) return false;
  const classSettings = require("../utils/classSettings");
  const settings = await classSettings.settingsFor(db, organizationId, child.classId).catch(() => null);
  if (!settings) return true;
  return settings.lunch !== false && settings.parents.lunch !== false;
}

async function childrenOf(db, organizationId, guardianId) {
  const { rows } = await db.query(
    `SELECT s.student_id, s.first_name, s.last_name, s.class_id
       FROM students s
      WHERE s.organization_id = $1 AND COALESCE(s.graduated, FALSE) = FALSE
        AND (
          EXISTS (SELECT 1 FROM guardian_students gs WHERE gs.student_id = s.student_id AND gs.guardian_id = $2)
        )
      ORDER BY LOWER(s.first_name)`,
    [organizationId, guardianId]
  );
  return rows.map((row) => ({ id: Number(row.student_id), name: row.first_name || [row.first_name, row.last_name].filter(Boolean).join(" "), classId: row.class_id }));
}

module.exports = {
  // Opens at once. The numbers on the tiles come from counts below.
  hub: guard(withChild(async (req, res, db, child) => {
    const [integration, see] = await Promise.all([
      getTransportationIntegrationStatus(db, req.session.organizationId).catch(() => null),
      parentsSeeChild(db, req.session.organizationId, child.id),
    ]);
    // GPA over finished terms (feature family_gpa), unless the class keeps it from parents
    // (Class settings). It stays hidden behind an eye until the parent taps it.
    const gpaInfo = see.gpa !== false && features.isOn("family_gpa", { organizationId: req.session.organizationId })
      ? await require("../utils/gpa").familyGpa(db, req.session.organizationId, child.id, { termGrades: [] }).catch(() => null)
      : null;
    // Discussions the parent is in (feature class_discussions): a tile with the new posts, only when there is one.
    const classDiscussions = require("../utils/classDiscussions");
    const discussionsTile = classDiscussions.featureOn(req.session.organizationId) && req.session.guardianId
      ? await classDiscussions.guardianTile(db, Number(req.session.organizationId), Number(req.session.guardianId), child.id)
      : { show: false };
    res.render("guardian/childHub", {
      discussionsTile,
      title: child.name,
      child,
      gpaInfo,
      showSchoolwork: hasQuestions(res),
      showSchoolDocs: see.files !== false,
      // The class may keep the portfolio from parents (Class settings).
      showPortfolio: see.portfolio !== false,
      // Alerts about this child, unless the class keeps them from parents (Class settings).
      showAlerts: require("../utils/alertRules").featureOn(req.session.organizationId) && see.alerts !== false,
      showActivities: true,
      // The class may keep the bus from parents (Class settings).
      showTransport: Boolean(integration && integration.activated) && see.transport !== false,
      // A Carpool tile where the school has carpools on (feature transport_carpools) and the class shares the bus and transport.
      showCarpool: Boolean(integration && integration.activated) && see.transport !== false && await require("../utils/carpools").stateFor(db, req.session.organizationId).then((state) => state.on).catch(() => false),
      // Forms the school gave a tile of their own (read from the school's cached list).
      formTiles: await require("../utils/customForms").tilesFor(db, req.session.organizationId, "parent", { classId: child.classId }).catch(() => []),
      showTeachers: require("../utils/teacherCards").isOn(req.session.organizationId),
      showLunch: await lunchShownFor(db, req.session.organizationId, child).catch(() => false),
      // The class agenda, unless the class keeps it from parents (feature class_agenda).
      showAgenda: require("../utils/classAgenda").featureOn(req.session.organizationId) && see.agenda !== false && Boolean(child.classId),
      // The lesson plans the class shares with parents (feature lesson_notes; Class settings › Share with › Lesson plans, off until turned on).
      showLessonPlans: require("../utils/lessonNotes").featureOn(req.session.organizationId) && see.lessonNotes === true && Boolean(child.classId),
      // Opened from the parent's sign-in at another school (feature family_link): which school this is.
      childSchool: req.session.familyHome
        ? { name: (req.session.orgNickNameDisplay && req.session.orgNickNameDisplay !== req.session.orgNickName ? req.session.orgNickNameDisplay : req.session.organizationName) || "", logo: req.session.logo || null }
        : null,
      // Messages opened from a child's page show only that child's (feature portal_requests).
      messagesHref: features.isOn("portal_requests", { organizationId: req.session.organizationId }) ? `/guardian/reports?studentId=${child.id}` : "/guardian/reports",
    });
  })),

  counts: async (req, res, db) => {
    try {
      const child = await childFor(req, db);
      if (!child) return res.status(403).json({ success: false });
      const organizationId = req.session.organizationId;
      const today = require("../utils/localDate").todayKeyFor(req);
      const see = await parentsSeeChild(db, organizationId, child.id);
      const [work, sets, upcoming, transport] = await Promise.all([
        hasQuestions(res) ? openWorkFor(db, organizationId, child) : [],
        hasQuestions(res) ? parentResources.termSetsForChild(db, organizationId, child.id, child.classId, child.termId) : [],
        listActivities(db, organizationId, { classIds: child.classId ? [child.classId] : [], from: today }),
        // Not when the class keeps the bus from parents (Class settings).
        see.transport !== false ? getStudentTransportationSnapshot(db, organizationId, child.id, { imageUrl: res.locals.publicImageUrl }).catch(() => null) : null,
      ]);
      const [files, results, forms, schoolDocs] = await Promise.all([
        parentResources.filesForSets(db, organizationId, sets.map((row) => Number(row.question_set_id)), { audience: "parents", classId: child.classId }),
        hasQuestions(res) ? resultsFor(req, db, child) : [],
        // Forms the school asks this family to fill in.
        require("./customFormsController").guardianToDo(db, req, child).catch(() => ({ forms: 0, tiles: {}, gone: [] })),
        familyDocsFor(req, db, child),
      ]);
      return res.json({
        success: true,
        transport,
        counts: {
          activities: upcoming.length,
          homework: work.filter((row) => row.homework).length,
          testing: work.filter((row) => !row.homework).length,
          documents: files.length + results.length + schoolDocs.length,
          forms: forms.forms,
          ...forms.tiles,
        },
        formsGone: forms.gone,
      });
    } catch (error) {
      console.error("[Parent hub] counts:", error.message);
      return res.status(500).json({ success: false });
    }
  },

  schedule: guard(withChild(async (req, res, db, child) => {
    const schedule = child.classId && child.termId
      ? await getClassScheduleForTerm(db, { organizationId: req.session.organizationId, classId: child.classId, termId: child.termId })
      : null;
    res.render("guardian/childList", {
      title: "Schedule",
      child,
      mode: "schedule",
      days: schedule ? schedule.groupedByDay.filter((day) => day.items.length) : [],
    });
  })),

  // The child's teachers: main, assistant and subject teachers, with what the class shares.
  teachers: guard((req) => require("../utils/teacherCards").isOn(req.session.organizationId), withChild(async (req, res, db, child) => {
    const { teachers } = await require("../utils/teacherCards").forChild(db, req.session.organizationId, child, "parents");
    res.set("Cache-Control", "private, no-store");
    res.render("guardian/childTeachers", { title: "Teachers", child, teachers });
  })),

  // Lunch on its own page: this term's overall lunch and each day taken,
  // only while the child's class takes lunch and shares it with parents (Class settings).
  lunch: guard(withChild(async (req, res, db, child) => {
    const organizationId = req.session.organizationId;
    if (!(await lunchShownFor(db, organizationId, child))) return backToDashboard(req, res);
    const overallLunch = require("../utils/overallLunch");
    const [totals, days] = await Promise.all([
      child.termId ? overallLunch.totalsFor(db, organizationId, child.termId, [child.id]) : new Map(),
      child.termId
        ? db.query(
            `SELECT lunch_date::text AS day, had_lunch FROM class_lunch
              WHERE organization_id = $1 AND term_id = $2 AND student_id = $3
              ORDER BY lunch_date DESC LIMIT 60`,
            [organizationId, child.termId, child.id]
          ).then((r) => r.rows).catch(() => [])
        : [],
    ]);
    const total = totals.get(child.id) || null;
    const mine = await db.query("SELECT note FROM lunch_notes WHERE student_id = $1 AND guardian_id = $2 AND organization_id = $3", [child.id, req.session.guardianId, organizationId])
      .then((r) => (r.rows[0] && r.rows[0].note) || "").catch(() => "");
    res.set("Cache-Control", "private, no-store");
    res.render("guardian/childLunch", {
      title: "Lunch",
      child,
      lunchNote: mine,
      total: { days: total ? total.days : 0, taken: total ? total.taken : 0, label: overallLunch.label(total) },
      days: days.map((row) => ({ day: row.day, had: row.had_lunch === true })),
    });
  })),

  // A parent's note about their child's lunch (a special request, an allergy): saved for the class's
  // staff to see on the attendance sheet, who are told when it changes. An empty note clears it.
  lunchNote: guard(withChild(async (req, res, db, child) => {
    const organizationId = req.session.organizationId;
    if (!(await lunchShownFor(db, organizationId, child))) return res.status(403).json({ success: false, message: "Not available." });
    const note = String((req.body && req.body.note) || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, 500);
    try {
      if (note) {
        await db.query(
          `INSERT INTO lunch_notes (organization_id, student_id, guardian_id, note) VALUES ($1, $2, $3, $4)
           ON CONFLICT (student_id, guardian_id) DO UPDATE SET note = EXCLUDED.note, updated_at = NOW() WHERE lunch_notes.note IS DISTINCT FROM EXCLUDED.note`,
          [organizationId, child.id, req.session.guardianId, note]
        );
        require("../utils/notificationService").notifyPerClassTeachers(db, {
          orgId: organizationId, classIds: [child.classId], type: "lunch_note", permission: "mark_attendance",
          title: `Lunch note for ${child.name}`, body: note.slice(0, 200), linkTemplate: "/common/classDashboard?classId={classId}", refId: child.id,
        }).catch(() => {});
      } else {
        await db.query("DELETE FROM lunch_notes WHERE student_id = $1 AND guardian_id = $2 AND organization_id = $3", [child.id, req.session.guardianId, organizationId]);
      }
      return res.json({ success: true, note });
    } catch (error) {
      console.error("[parentHub] lunch note:", error.message);
      return res.status(500).json({ success: false, message: "That didn't save. Try again." });
    }
  })),

  // Alerts for one child (feature alert_rules): a score below or above a percentage, absences.
  alerts: guard(withChild(async (req, res, db, child) => {
    const see = await parentsSeeChild(db, req.session.organizationId, child.id);
    if (!require("../utils/alertRules").featureOn(req.session.organizationId) || see.alerts === false) return backToDashboard(req, res);
    // A child's alerts live in Settings › Notifications now (each child opens to their own).
    return res.redirect(`/guardian/settings?alerts=${child.id}#notifications`);
  })),

  activities: guard(withChild(async (req, res, db, child) => {
    const all = await listActivities(db, req.session.organizationId, { classIds: child.classId ? [child.classId] : [] });
    const today = require("../utils/localDate").todayKeyFor(req);
    res.render("guardian/childList", {
      title: "Activities",
      child,
      mode: "activities",
      coming: all.filter((row) => (row.endDate || row.date) >= today),
      past: all.filter((row) => (row.endDate || row.date) < today).reverse(),
    });
  })),

  homework: guard(withChild(async (req, res, db, child) => {
    const work = await openWorkFor(db, req.session.organizationId, child);
    res.render("guardian/childList", { title: "Homework", child, mode: "work", work: work.filter((row) => row.homework) });
  })),

  testingRoom: guard(withChild(async (req, res, db, child) => {
    const [work, results] = await Promise.all([openWorkFor(db, req.session.organizationId, child), resultsFor(req, db, child)]);
    res.render("guardian/childList", { title: "Testing Room", child, mode: "work", work: work.filter((row) => !row.homework), results });
  })),

  // A finished test the teacher shared in full: questions, the child's answers, the right ones.
  result: guard(withChild(async (req, res, db, child) => {
    const result = assessmentApproval.flowOn(req.session.organizationId)
      ? await testResults.review(db, req.session.organizationId, child.id, toId(req.params.attemptId), res.locals.publicImageUrl)
      : null;
    if (!result) {
      req.flash("error", "That test isn't shared yet.");
      return res.redirect(`/guardian/child/testing-room?studentId=${child.id}`);
    }
    return res.render("guardian/childResult", { title: result.title, child, result });
  })),

  documents: guard(withChild(async (req, res, db, child) => {
    const organizationId = req.session.organizationId;
    const sets = await parentResources.termSetsForChild(db, organizationId, child.id, child.classId, child.termId);
    const files = await parentResources.filesForSets(db, organizationId, sets.map((row) => Number(row.question_set_id)), { audience: "parents", classId: child.classId });
    const setById = new Map(sets.map((row) => [Number(row.question_set_id), row]));
    const [results, schoolDocs] = await Promise.all([resultsFor(req, db, child), familyDocsFor(req, db, child)]);
    res.render("guardian/childList", {
      title: results.length ? "Documents & results" : "Documents",
      child,
      mode: "documents",
      results,
      schoolDocs,
      files: files.map((file) => ({ ...file, title: setById.get(file.setId)?.title || "", subject: setById.get(file.setId)?.subject_name || "" })),
    });
  })),

  work: guard(withChild(async (req, res, db, child) => {
    const organizationId = req.session.organizationId;
    const setId = toId(req.params.setId);
    const work = (await openWorkFor(db, organizationId, child)).find((row) => row.setId === setId);
    if (!work) {
      req.flash("error", "That work is no longer open.");
      return res.redirect(`/guardian/child?studentId=${child.id}`);
    }
    const [questions, files] = await Promise.all([
      parentResources.questionsForParents(db, organizationId, setId),
      parentResources.filesForSets(db, organizationId, [setId], { audience: "parents", classId: child.classId }),
    ]);
    return res.render("guardian/childWork", {
      title: work.title,
      child,
      work,
      files,
      questions: questions.map((row) => ({
        type: row.question_type,
        marks: Number(row.marks) || 0,
        html: sanitizeHtml(String(row.question_text || ""), { allowedTags: ["b", "strong", "i", "em", "u", "br", "sub", "sup", "p"], allowedAttributes: {} }),
        options: Array.isArray(row.options_json) ? row.options_json.map((option) => String(option && typeof option === "object" ? option.text || option.label || "" : option)) : [],
      })),
    });
  })),

  file: guard(withChild(async (req, res, db, child) => {
    const organizationId = req.session.organizationId;
    const file = await parentResources.fileById(db, organizationId, toId(req.params.fileId));
    const sets = file ? await parentResources.termSetsForChild(db, organizationId, child.id, child.classId, child.termId) : [];
    if (!file || !sets.some((row) => Number(row.question_set_id) === Number(file.question_set_id))) {
      req.flash("error", "That document isn't available.");
      return res.redirect(`/guardian/child?studentId=${child.id}`);
    }
    // Storage is private: a link that works for a few minutes (utils/storedFiles.js).
    const link = await require("../utils/storedFiles").signedUrl(file.file_url, { seconds: 300 });
    if (!link) {
      req.flash("error", "That document isn't available.");
      return res.redirect(`/guardian/child?studentId=${child.id}`);
    }
    res.set("Cache-Control", "private, no-store");
    return res.redirect(link);
  })),

  // A lesson plan a teacher added as a resource (feature lesson_notes), read only. The set must be one shown to this child's parents
  // (the same rule as the other resources), and the class must share lesson plans with parents (utils/lessonNoteResources.js).
  lessonNote: guard(withChild(async (req, res, db, child) => {
    const back = `/guardian/child/documents?studentId=${child.id}`;
    const note = await familyNoteFor(req, db, child, "parents", req.params.resourceId);
    if (!note) {
      req.flash("error", "That lesson plan isn't available.");
      return res.redirect(back);
    }
    res.set("Cache-Control", "private, no-store");
    return res.render("guardian/childLessonNote", {
      title: note.gone ? "Lesson plan" : note.title, child, note, back,
      fileBase: `/guardian/child/lesson-note/${Number(req.params.resourceId)}/file`, q: `studentId=${child.id}`,
    });
  })),

  lessonNoteFile: guard(withChild(async (req, res, db, child) => {
    const resources = require("../utils/lessonNoteResources");
    const file = await resources.familyNoteFile(db, { organizationId: req.session.organizationId, resourceId: req.params.resourceId, audience: "parents", classId: child.classId, fileId: req.params.fileId });
    const shown = file && await familyNoteFor(req, db, child, "parents", req.params.resourceId);
    if (!file || !shown) {
      req.flash("error", "That file isn't available.");
      return res.redirect(`/guardian/child/documents?studentId=${child.id}`);
    }
    return require("../utils/lessonNoteFiles").open(res, file);
  })),

  // A document the school shared with this child's parents: a link that works for a few minutes.
  studentFile: guard(withChild(async (req, res, db, child) => {
    const doc = await studentDocs.findOne(db, req.session.organizationId, toId(req.params.documentId)).catch(() => null);
    const shown = doc && (await parentsSeeChild(db, req.session.organizationId, child.id)).files !== false;
    if (!shown || Number(doc.student_id) !== Number(child.id) || doc.shared_with !== "family") {
      req.flash("error", "That document isn't available.");
      return res.redirect(`/guardian/child/documents?studentId=${child.id}`);
    }
    return require("../utils/storedFiles").redirectToFile(res, doc.storage_key, { downloadName: doc.file_name });
  })),

  childrenOf,
  openWorkFor,
};

