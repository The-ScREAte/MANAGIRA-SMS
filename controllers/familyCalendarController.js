"use strict";

// The calendar pages for parents and students, and their private calendar links.
const familyCalendar = require("../utils/familyCalendar");
const { baseUrl } = require("../utils/workspace");
const { getOpenAssessments, resolveCurrentStudentTermContext } = require("./studentController");
const { childrenOf, openWorkFor } = require("./parentHubController");

const { BoundedMap } = require("../utils/boundedMap");
const classAgenda = require("../utils/classAgenda");
const deadlines = require("../utils/deadlines");

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// A feed answered a moment ago is answered again from memory: paging through months and the
// calendar's three-month windows ask for the same days within seconds, and the work behind them
// (current term, open assessments) is the slow part. Kept per person, for 20 seconds.
const recentFeeds = new BoundedMap(400);
const FEED_SECONDS = 20;
function recent(key, load) {
  const hit = recentFeeds.get(key);
  if (hit && Date.now() - hit.at < FEED_SECONDS * 1000) return hit.promise;
  const promise = load();
  recentFeeds.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (recentFeeds.get(key) && recentFeeds.get(key).promise === promise) recentFeeds.delete(key); });
  return promise;
}
// A tick on the agenda shows on the calendar at once: this school's kept feeds are dropped.
function forgetFeeds(organizationId) {
  for (const key of [...recentFeeds.keys()]) if (/^[gs]:(\d+):/.exec(key) && Number(/^[gs]:(\d+):/.exec(key)[1]) === Number(organizationId)) recentFeeds.delete(key);
}
const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};
const addDays = (key, n) => {
  const day = new Date(`${key}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + n);
  return day.toISOString().slice(0, 10);
};
// The school day a moment (a test closing, a deadline) falls on: the school's own zone, not UTC.
const schoolDayOf = (organizationId, moment) => require("../utils/schoolTime").todayKey(organizationId, moment);
const allowsQuestions = (list) => (list || []).some((name) => /set assessment questions|assessment questions/i.test(String(name)));
const allowsTestingRoom = (list) => (list || []).some((name) => /testing room|set assessment questions|assessment questions/i.test(String(name)));

function datesFrom(req, res) {
  const from = DAY.test(String(req.query.from || "")) ? req.query.from : null;
  const to = DAY.test(String(req.query.to || "")) ? req.query.to : null;
  if (!from || !to || to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > 200) {
    res.status(400).json({ success: false, message: "Choose dates." });
    return null;
  }
  return { from, to };
}

// Homework and tests closing, for a parent: only what the child can open and the teacher shows.
async function workForChildren(db, organizationId, children, from, to) {
  const out = [];
  const workOf = async (child) => {
    const context = await resolveCurrentStudentTermContext(db, organizationId, child.id);
    return {
      child,
      work: await openWorkFor(db, organizationId, { id: child.id, classId: context.enrolledClassId || child.classId, termId: context.selectedTerm ? context.selectedTerm.term_id : null }),
    };
  };
  // The first alone: right after a restart it sets up what the others then use at once.
  const perChild = children.length ? [await workOf(children[0]), ...await Promise.all(children.slice(1).map(workOf))] : [];
  perChild.forEach(({ child, work }) => work.filter((row) => row.due).forEach((row) => {
    const date = schoolDayOf(organizationId, row.due);
    if (date < from || date >= to) return;
    // A test closes at a moment (feature due_markers): `due` carries it, and the calendar shows the same flag as every other deadline.
    out.push({ id: `work-${row.setId}-${child.id}`, kind: "work", title: row.title, date, details: row.subject, link: `/guardian/child/work/${row.setId}?studentId=${child.id}`, studentIds: [child.id], ...(deadlines.featureOn(organizationId) ? { due: deadlines.atInstant(row.due) } : {}) });
  }));
  return out;
}

// A student's own tests closing.
async function workForStudent(db, organizationId, studentId, classId, termId, from, to) {
  if (!classId || !termId) return [];
  const open = await getOpenAssessments(db, organizationId, studentId, classId, termId);
  return open.filter((row) => row.edit_window_end).map((row) => ({
    id: `work-${row.assessment_id}`,
    kind: "work",
    title: row.title,
    date: schoolDayOf(organizationId, row.edit_window_end),
    details: row.subject_name || "",
    link: `/student/testing-room/${row.assessment_id}`,
    studentIds: [studentId],
    ...(deadlines.featureOn(organizationId) ? { due: deadlines.atInstant(row.edit_window_end) } : {}),
  })).filter((row) => row.date >= from && row.date < to);
}

// A parent's children with the term each is in (the lesson plans a child takes depend on it): one term lookup per child, as the work above does.
async function withTerms(db, organizationId, children) {
  if (!classAgenda.featureOn(organizationId)) return [];
  return Promise.all(children.map(async (child) => {
    const context = await resolveCurrentStudentTermContext(db, organizationId, child.id);
    return { id: child.id, name: child.name, classId: context.enrolledClassId || child.classId, termId: context.selectedTerm ? context.selectedTerm.term_id : null };
  }));
}

async function studentPerson(db, organizationId, studentId) {
  const { rows } = await db.query(
    "SELECT student_id, first_name, class_id FROM students WHERE student_id = $1 AND organization_id = $2",
    [studentId, organizationId]
  );
  if (!rows[0]) return null;
  const context = await resolveCurrentStudentTermContext(db, organizationId, studentId);
  return {
    id: studentId,
    name: rows[0].first_name || "",
    classId: context.enrolledClassId || rows[0].class_id,
    termId: context.selectedTerm ? context.selectedTerm.term_id : null,
  };
}

const answer = (res, message, error) => {
  console.error(`[Family calendar] ${message}:`, error.message);
  return res.status(500).json({ success: false, message: "The calendar could not load." });
};

function syncHandlers(ownerKind, ownerIdOf, nameOf) {
  return {
    sync: async (req, res, db) => {
      const organizationId = req.session.organizationId;
      try {
        const token = await familyCalendar.feedToken(db, organizationId, ownerKind, ownerIdOf(req));
        return res.json({ success: true, links: familyCalendar.linksFor(baseUrl(req), token, nameOf(req)) });
      } catch (error) {
        return answer(res, "sync", error);
      }
    },
    reset: async (req, res, db) => {
      const organizationId = req.session.organizationId;
      try {
        const token = await familyCalendar.resetFeed(db, organizationId, ownerKind, ownerIdOf(req));
        return res.json({ success: true, links: familyCalendar.linksFor(baseUrl(req), token, nameOf(req)) });
      } catch (error) {
        return answer(res, "reset", error);
      }
    },
  };
}

const schoolName = (req) => `${req.session.organizationName || "School"} calendar`;
const guardianSync = syncHandlers("guardian", (req) => req.session.guardianId, schoolName);
const studentSync = syncHandlers("student", (req) => req.session.studentId, schoolName);

module.exports = {
  forgetFeeds,
  guardianPage: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    try {
      const children = await childrenOf(db, organizationId, req.session.guardianId);
      return res.render("guardian/calendar", {
        title: "Calendar",
        children: children.map((child) => ({ id: child.id, name: child.name })),
        initialDate: DAY.test(String(req.query.date || "")) ? req.query.date : "",
        initialChild: toId(req.query.studentId) || "",
        calendarBase: "/guardian/calendar",
        calendarNote: "",
      });
    } catch (error) {
      console.error("[Family calendar] page:", error.message);
      req.flash("error", "The calendar could not load. Try again.");
      return res.redirect("/guardian/dashboard");
    }
  },

  guardianFeed: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const dates = datesFrom(req, res);
    if (!dates) return undefined;
    try {
      const withWork = allowsQuestions(res.locals.allowedFeatures);
      const items = await recent(`g:${organizationId}:${req.session.guardianId}:${dates.from}:${dates.to}:${withWork}`, async () => {
        const children = await childrenOf(db, organizationId, req.session.guardianId);
        // What's on the calendar and the work closing don't depend on each other.
        const [list, work, agenda] = await Promise.all([
          familyCalendar.itemsFor(db, organizationId, children, dates),
          withWork ? workForChildren(db, organizationId, children, dates.from, dates.to) : [],
          classAgenda.familyCalendarItems(db, { organizationId, people: await withTerms(db, organizationId, children), audience: "parents", from: dates.from, to: dates.to, viewer: { kind: "guardian", id: Number(req.session.guardianId) } }),
        ]);
        return [...list, ...work, ...agenda];
      });
      return res.json({ success: true, items });
    } catch (error) {
      return answer(res, "feed", error);
    }
  },
  guardianSync: guardianSync.sync,
  guardianReset: guardianSync.reset,

  studentPage: async (req, res) => {
    return res.render("guardian/calendar", {
      title: "Calendar",
      children: [],
      initialDate: DAY.test(String(req.query.date || "")) ? req.query.date : "",
      initialChild: "",
      calendarBase: "/student/calendar",
    });
  },

  studentFeed: async (req, res, db) => {
    const organizationId = req.session.organizationId;
    const dates = datesFrom(req, res);
    if (!dates) return undefined;
    try {
      const withWork = allowsTestingRoom(req.session.allowedFeatures);
      const items = await recent(`s:${organizationId}:${req.session.studentId}:${dates.from}:${dates.to}:${withWork}`, async () => {
        const person = await studentPerson(db, organizationId, req.session.studentId);
        if (!person) return [];
        const [list, work, agenda] = await Promise.all([
          familyCalendar.itemsFor(db, organizationId, [person], dates),
          withWork ? workForStudent(db, organizationId, person.id, person.classId, person.termId, dates.from, dates.to) : [],
          classAgenda.familyCalendarItems(db, { organizationId, people: [person], audience: "students", from: dates.from, to: dates.to, viewer: { kind: "student", id: person.id } }),
        ]);
        return [...list, ...work, ...agenda];
      });
      return res.json({ success: true, items });
    } catch (error) {
      return answer(res, "student feed", error);
    }
  },
  studentSync: studentSync.sync,
  studentReset: studentSync.reset,

  // GET /calendar/family/:token.ics: fetched by Google, Outlook or Apple, with no sign-in.
  ics: async (req, res, db) => {
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("Referrer-Policy", "no-referrer");
    try {
      const token = String(req.params.token || "");
      const feed = await familyCalendar.findFeed(db, token);
      if (!feed) return res.status(404).send("Not found");
      const organizationId = feed.organization_id;
      const schoolToday = require("../utils/schoolTime").todayKey(await require("../utils/schoolTime").zoneOf(organizationId));
      const from = addDays(schoolToday, -60);
      const to = addDays(schoolToday, 365);
      const text = await familyCalendar.icsFor(feed, token, async () => {
        const people = feed.owner_kind === "guardian"
          ? await childrenOf(db, organizationId, feed.owner_id)
          : [await studentPerson(db, organizationId, feed.owner_id)].filter(Boolean);
        const items = await familyCalendar.itemsFor(db, organizationId, people, { from, to, withLessons: false });
        return { items, names: new Map(people.map((person) => [person.id, person.name])) };
      }, req.get("host"));
      res.set("Content-Type", "text/calendar; charset=utf-8");
      res.set("Cache-Control", "private, max-age=900");
      res.set("Content-Disposition", 'inline; filename="school-calendar.ics"');
      return res.send(text);
    } catch (error) {
      console.error("[Family calendar] link:", error.message);
      return res.status(500).send("Calendar unavailable");
    }
  },
};
