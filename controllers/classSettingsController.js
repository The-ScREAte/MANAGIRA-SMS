"use strict";
// Class settings (feature class_settings, utils/classSettings.js): the pages around it.
//   Classroom: Class Tools › Class settings (/common/classDashboard/:classId/settings), for a
//     class the person may manage (canManage): Take lunch, what is shared with parents and with
//     students, and a summary of the school's attendance calendar.
//   Management › Class settings (/common/class-settings, inside the hub only), with Every Class:
//     every class in one table, with an "All classes" row, and the same calendar summary.
//   The calendar itself is edited in Settings › Customize School › School rules (Settings ›
//     Profile): both pages link there for people who can open it.
//   POST /common/class-settings/save: one switch for one class, or for every listed class.
const features = require("../utils/shards/features");
const classSettings = require("../utils/classSettings");
const attendanceCalendar = require("../utils/attendanceCalendar");
const { COUNTRY_NAME_LOOKUP } = require("../utils/countries");
const { todayKeyFor } = require("../utils/localDate");
const { isEmbeddedRequest } = require("../utils/embeddedMode");
const { logOrganizationActivity } = require("../utils/activityLog");
const permissions = require("../middleware/permissionMiddleware");
const schoolServices = require("../utils/schoolServices");

const PAGE = "/common/class-settings";
const LABEL = "Class & notif. settings";
// The Management panel, opened from another page (links carry data-no-spa).
const hubUrl = (page = PAGE) => `/common/management?panel=class-settings&page=${encodeURIComponent(page)}&label=${encodeURIComponent(LABEL)}`;
// Settings › Customize School, at its School calendar card (views/account/settings.ejs).
const CALENDAR_SETTINGS_URL = "/account/settings?section=customize#school-calendar";

// Locking a setting is a manager's (and the school's own account's), on top of Every Class.
const MANAGER_ROLES = new Set(["organization", "admin", "mini admin", "manager"]);
const isManager = (req) => MANAGER_ROLES.has(String((req.session && (req.session.userRole || (req.session.user && req.session.user.account_type) || req.session.accountType)) || "").trim().toLowerCase())
  || String((req.session && req.session.accountType) || "").trim().toLowerCase() === "organization";
const orgOf = (req) => Number(req.session && req.session.organizationId);
const toId = (value) => {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const actorName = (req) => [req.session.firstName, req.session.lastName].filter(Boolean).join(" ")
  || (req.session.user && req.session.user.email) || req.session.organizationName || "Someone";

const gpaOn = (organizationId) => features.isOn("family_gpa", { organizationId });
// What a school's pages offer: sharing GPA only where the school has family GPA (feature family_gpa).
// A teacher's email, phone and About me only where the school has the Teachers page (teacher_cards).
const teacherCardsOn = (organizationId) => features.isOn("teacher_cards", { organizationId: Number(organizationId) });
const alertsOn = (organizationId) => features.isOn("alert_rules", { organizationId: Number(organizationId) });
const discussionsFeatureOn = (organizationId) => features.isOn("class_discussions", { organizationId: Number(organizationId) });
const agendaFeatureOn = (organizationId) => features.isOn("class_agenda", { organizationId: Number(organizationId) });
const lessonNotesFeatureOn = (organizationId) => features.isOn("lesson_notes", { organizationId: Number(organizationId) });
const offered = (organizationId, key) => (key !== "alerts" || alertsOn(organizationId)) && (key !== "gpa" || gpaOn(organizationId)) && (key !== "discussions" || discussionsFeatureOn(organizationId)) && (key !== "agenda" || agendaFeatureOn(organizationId)) && ((key !== "lessonNotes" && key !== "inspectNotes" && key !== "lessonPlans") || lessonNotesFeatureOn(organizationId))
  && (!String(key).startsWith("teacher") || teacherCardsOn(organizationId));
// The Class menu's Transportation row is offered where the school has Transportation (Integrations); its School bus and Carpool
// switches only where the school really has both ways (the class Transportation tabs are released and carpools are on).
// { on, subs }: both true when nothing is said (a lock or a save names a switch whatever the school has).
const transportFor = async (db, organizationId) => {
  const on = await require("../utils/transportation").getTransportationIntegrationStatus(db, organizationId).then((status) => Boolean(status && status.activated)).catch(() => false);
  const subs = on && features.isOn("class_transport_tabs", { organizationId: Number(organizationId) })
    && await require("../utils/carpools").stateFor(db, Number(organizationId)).then((state) => Boolean(state.on)).catch(() => false);
  return { on, subs: Boolean(subs) };
};
const transportOffered = (transport, key) => !transport || (key === "transportTab" ? transport.on : (key === "transportBus" || key === "transportCarpool") ? transport.subs : true);
// The Student portal switch is offered only where the school has the student portal on (Integrations).
const portalOffered = (db, organizationId) => require("../utils/studentPortal").getStudentPortalIntegrationStatus(db, organizationId)
  .then((status) => Boolean(status && status.activated)).catch(() => false);
// What the school itself turned off (the "School" card on the Management page, utils/schoolServices.js) is left out:
// no lunch switch, no sharing row and no notices for a service the school doesn't use in Managira.
const SERVICE_KEYS = ["attendance", "lunch"];
// Rows that follow a class switch of their own (hidden while it is off): attendance, lunch and, for Share with, discussions and lesson plans.
// (Share with › Lesson plans follows the class's Lesson plans switch.)
const NEEDS = { attendance: "attendance", lunch: "lunch", discussions: "discussions", lessonNotes: "lessonPlans" };
const usedItem = (svc, key) => !svc || !((key === "attendance" && !svc.attendance) || (key === "lunch" && !svc.lunch));
const switchesFor = (organizationId, { portal = true, svc = null, transport = null } = {}) => classSettings.SWITCHES
  .filter((s) => offered(organizationId, s.item || s.key) && (s.key !== "portal" || portal) && usedItem(svc, s.item || s.key) && transportOffered(transport, s.key));
const shareItemsFor = (organizationId, svc = null) => classSettings.SHARE_ITEMS.filter((item) => offered(organizationId, item.key) && usedItem(svc, item.key));
// For the management table: the items with whether each needs a class switch (Attendance and Lunch rows follow the class's own).
const shareItemsOut = (organizationId, svc) => shareItemsFor(organizationId, svc).map((item) => ({ key: item.key, label: item.label, help: item.help, needs: NEEDS[item.key] || null }));
// Briefing sections of a service the school turned off stay in the form, hidden (a save keeps their choices), marked `off`.
const sectionsFor = (briefing, svc) => briefing.SECTIONS.map((section) => ({ ...section, off: !usedItem(svc, section.key) }));
// A switch's value in a settings object ("lunch", "parents.attendance", "students.lunch").
const valueAt = (settings, key) => {
  const [first, second] = String(key).split(".");
  const value = second ? (settings[first] || {})[second] : settings[first];
  return value !== false;
};
const audienceLabel = (key) => (classSettings.AUDIENCES.find((a) => a.key === key) || { label: key }).label;
const itemLabel = (key) => (classSettings.SHARE_ITEMS.find((i) => i.key === key) || { label: key }).label;

// A DATE column comes back as local midnight: read its own day, never through UTC.
const dayKey = (value) => {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const pad = (n) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
};
const asUtc = (key) => new Date(`${key}T00:00:00Z`);
const dayLabel = (key, options) => asUtc(key).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
const addDays = (key, days) => { const d = asUtc(key); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const listWords = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

// Country names for the public holidays (the calendar's own list where ours has no name).
let holidayCountries = null;
const countryName = (code) => {
  const key = String(code || "").trim().toUpperCase();
  if (!key) return "";
  if (COUNTRY_NAME_LOOKUP[key]) return COUNTRY_NAME_LOOKUP[key];
  holidayCountries = holidayCountries || attendanceCalendar.getHolidayCountryOptions();
  return (holidayCountries.find((country) => country.code === key) || {}).name || key;
};

// The school's current term.
async function currentTermOf(db, organizationId) {
  const { rows } = await db.query(
    `SELECT t.term_id, t.term_name, t.start_date, t.end_date, t.school_year_id
       FROM terms t JOIN school_years sy ON sy.id = t.school_year_id
      WHERE t.organization_id = $1 AND t.current = TRUE AND sy.current = TRUE
      LIMIT 1`,
    [organizationId]
  );
  return rows[0] || null;
}

// A read-only summary of the school's attendance calendar for one term: weekends, public
// holidays (and their country) and the days off still to come. Never writes anything.
async function calendarSummary(db, organizationId, term, todayKey) {
  const today = todayKey || require("../utils/localDate").dateKeyIn("UTC");
  const start = dayKey(term && term.start_date);
  const end = dayKey(term && term.end_date);
  const summary = {
    set: false,
    term: term ? { name: term.term_name, dates: start && end ? `${dayLabel(start, { month: "short", day: "numeric" })} – ${dayLabel(end, { month: "short", day: "numeric", year: "numeric" })}` : "" } : null,
    weekends: "Saturday and Sunday",
    publicHolidays: false,
    country: "",
    upcoming: [],
    more: 0,
  };
  let profile = null;
  try {
    profile = await attendanceCalendar.getAttendanceCalendarProfile(db, organizationId, term ? term.term_id : null);
  } catch (error) {
    if (!error || error.code !== "42P01") throw error; // before the calendar's tables exist: nothing set
  }
  if (!profile) return summary;
  summary.set = true;
  // In the week's order from Monday, so a usual weekend reads "Saturday and Sunday".
  const weekendDays = attendanceCalendar.normalizeWeekendDaysInput(profile.weekend_days || []).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  summary.weekends = weekendDays.length
    ? listWords(weekendDays.map((day) => attendanceCalendar.WEEKDAY_OPTIONS[day].label))
    : "None";
  summary.publicHolidays = attendanceCalendar.parseBoolean(profile.include_public_holidays);
  summary.country = countryName(profile.country_code);

  // From today to the end of the term (no term: the next four months).
  const from = start && start > today ? start : today;
  const to = end || addDays(today, 120);
  if (to < from) return summary;
  const days = await attendanceCalendar.getAttendanceCalendarDays(db, profile.calendar_id, from, to);
  const off = days
    .map((day) => ({ ...day, key: dayKey(day.calendar_date) }))
    .filter((day) => day.key && day.key >= from && day.key <= to && !day.counts_for_attendance)
    .filter((day) => day.source === "manual" || (day.source === "public_holiday" && summary.publicHolidays))
    .map((day) => ({
      date: day.key,
      day: dayLabel(day.key, { month: "short", day: "numeric" }),
      weekday: dayLabel(day.key, { weekday: "short" }),
      label: String(day.label || "").trim() || (day.source === "manual" ? "No school" : "Public holiday"),
      kind: day.source === "manual" ? "School day off" : "Public holiday",
    }));
  summary.upcoming = off.slice(0, 8);
  summary.more = Math.max(0, off.length - summary.upcoming.length);
  return summary;
}

// The calendar summary with its "Change in Settings" link, offered only to someone who can open
// that part of Settings (Settings › Profile, as the calendar's own routes require).
async function calendarCard(db, req, term) {
  const organizationId = orgOf(req);
  const who = permissions.sessionActor(req);
  const [summary, canChange] = await Promise.all([
    calendarSummary(db, organizationId, term || (await currentTermOf(db, organizationId)), todayKeyFor(req))
      .catch((error) => { console.error("[Class settings] calendar summary:", error.message); return null; }),
    Promise.all([
      permissions.userHasPermission(db, who, permissions.PERMISSIONS.MANAGE_SETTINGS),
      permissions.userHasPermission(db, who, permissions.PERMISSIONS.SETTINGS_PROFILE),
    ]).then(([settings, profile]) => settings && profile).catch(() => false),
  ]);
  return { summary, settingsUrl: canChange ? CALENDAR_SETTINGS_URL : null };
}

// The card at the top of Class & notif. settings (Management and the classroom): when the weekly summary email goes out,
// from what the school saved (utils/weeklyBriefing.js). A manager can change it (Management's card); everyone else
// who sees the page reads the line. Null where the school hasn't got the weekly briefing.
async function weeklySummary(db, organizationId, { canChange = false } = {}) {
  if (!features.isOn("weekly_briefing", { organizationId })) return null;
  try {
    const briefing = require("../utils/weeklyBriefing");
    const all = await briefing.settingsFor(db, organizationId, { fresh: true });
    if (all.ready === false) return null;
    const zone = briefing.TIME_ZONES.find(([id]) => id === all.schedule.timeZone);
    const zoneLabel = zone ? zone[1] : String(all.schedule.timeZone || "").split("/").pop().replace(/_/g, " ");
    return {
      when: `${briefing.DAYS[all.schedule.day]}s at ${briefing.hourLabel(all.schedule.hour)}`,
      zone: zoneLabel,
      off: !all.school.parents.on && !all.school.students.on,
      canChange,
      changeUrl: canChange ? hubUrl(`${PAGE}?focus=briefing`) : null,
    };
  } catch (error) {
    console.error("[Class settings] weekly summary:", error.message);
    return null;
  }
}

// What the classroom's Class settings panel needs, or null when it isn't offered (the feature is
// off for the school, or the person can't manage this class).
async function classroomPanel(db, req, { classId, term } = {}) {
  const organizationId = orgOf(req);
  if (!organizationId || !classSettings.isOn(organizationId)) return null;
  const granted = await classSettings.access(db, req);
  if (!classSettings.canManage(granted, classId)) return null;
  const ready = await classSettings.ready(db);
  const svc = await schoolServices.services(db, organizationId);
  const settings = ready ? await classSettings.settingsFor(db, organizationId, classId, { raw: true }) : classSettings.withDefaults(null);
  const transport = await transportFor(db, organizationId);
  const classSwitches = switchesFor(organizationId, { portal: await portalOffered(db, organizationId), svc, transport }).filter((s) => s.group === "class")
    .map((s) => ({ key: s.key, label: s.label, help: s.help }));
  const shareItems = shareItemsOut(organizationId, svc);
  const allKeys = switchesFor(organizationId, { portal: true, svc, transport }).map((s) => s.key);
  // One shape for every Class settings screen (views/partials/classSettingsGroups.ejs): what is on, what management locked,
  // and what this person can't change (a locked row for a class's own teacher; lesson plan inspection is management's).
  const r = {
    id: Number(classId),
    on: Object.fromEntries(allKeys.map((key) => [key, valueAt(settings, key)])),
    locked: Object.fromEntries(allKeys.map((key) => [key, classSettings.isLocked(settings, key)])),
    notices: settings.notices,
  };
  const canLock = Boolean(granted.all) && isManager(req);
  const disabled = Object.fromEntries(allKeys.map((key) => [key, (r.locked[key] && !canLock) || (key === "inspectNotes" && !granted.all)]));
  // The class's weekly briefing, drawn right in this panel (managers, where the school has it): its own choices,
  // or the school's when it has none of its own.
  let weeklyBriefing = null;
  if (isManager(req) && require("../utils/shards/features").isOn("weekly_briefing", { organizationId })) {
    try {
      const briefing = require("../utils/weeklyBriefing");
      const all = await briefing.settingsFor(db, organizationId, { fresh: true });
      const own = all.classes.get(Number(classId)) || null;
      weeklyBriefing = {
        own: Boolean(own),
        settings: own || all.school,
        school: all.school,
        // The briefing's Attendance and Lunch rows go while this class's own switch for it is off.
        sections: sectionsFor(briefing, { attendance: svc.attendance && settings.attendance !== false, lunch: svc.lunch && settings.lunch !== false }),
        sent: `${briefing.DAYS[all.schedule.day]} at ${briefing.hourLabel(all.schedule.hour)}`,
        url: `/common/briefing/class/${Number(classId)}`,
      };
    } catch (error) {
      console.error("[Class settings] weekly briefing:", error.message);
    }
  }
  const noticesOn = svc.attendance && require("../utils/shards/features").isOn("attendance_notices", { organizationId });
  return {
    ready,
    svc,
    canLock,
    classSwitches,
    shareItems,
    audiences: classSettings.AUDIENCES,
    r,
    disabled,
    noticesOn: Boolean(noticesOn),
    weeklyBriefing,
    summary: await weeklySummary(db, organizationId, { canChange: isManager(req) && Boolean(granted.all) }),
    calendar: await calendarCard(db, req, term),
    saveUrl: `${PAGE}/save`,
  };
}

// Every class the Management page lists (and "All classes" sets): the school's classes that
// aren't retired, in the school's own order, as Classes & subjects lists them.
async function classesOf(db, organizationId) {
  const query = (sql) => db.query(sql, [organizationId]).then((result) => result.rows);
  let rows;
  try {
    rows = await query(
      `SELECT c.class_id, c.class_name, g.name AS cohort
         FROM classes c LEFT JOIN graduation_year_groups g ON g.id = c.graduation_year_group_id
        WHERE c.organization_id = $1 AND c.obsolete_at IS NULL
        ORDER BY COALESCE(c.dashboard_sort_order, 2147483647), c.class_name, c.class_id`
    );
  } catch (error) {
    if (!error || error.code !== "42703") throw error; // an older database: no retired classes or order yet
    rows = await query("SELECT c.class_id, c.class_name, NULL AS cohort FROM classes c WHERE c.organization_id = $1 ORDER BY c.class_name, c.class_id");
  }
  return rows.map((row) => ({ id: Number(row.class_id), name: row.class_name, cohort: row.cohort || "" }));
}

// GET /common/class-settings: Management › Class settings (Every Class), inside the hub.
async function managementPage(req, res, db) {
  const organizationId = orgOf(req);
  try {
    if (!classSettings.isOn(organizationId)) {
      req.flash("error", "Class settings aren't available for this school yet.");
      return res.redirect("/common/orgDashboard");
    }
    const granted = await classSettings.access(db, req);
    if (!granted.all) {
      req.flash("error", "Class settings for every class need the Class Settings permission with Every Class.");
      return res.redirect("/common/orgDashboard");
    }
    const isEmbedded = isEmbeddedRequest(req, "classSettings");
    // It has no page of its own: it opens inside Management Tools.
    if (!isEmbedded && String(req.get("Sec-Fetch-Dest") || "") !== "iframe") return res.redirect(hubUrl(req.originalUrl));

    const ready = await classSettings.ready(db);
    const [classes, calendar] = await Promise.all([classesOf(db, organizationId), calendarCard(db, req, null)]);
    const [byClass, leads] = await Promise.all([
      ready ? classSettings.settingsForClasses(db, organizationId, classes.map((c) => c.id), { raw: true }) : new Map(),
      require("../utils/mainTeacher").mainTeachersByClass(db, organizationId).catch(() => new Map()),
    ]);
    const svc = await schoolServices.services(db, organizationId);
    const switches = switchesFor(organizationId, { portal: await portalOffered(db, organizationId), svc, transport: await transportFor(db, organizationId) });
    const rows = classes.map((c) => {
      const settings = byClass.get(c.id) || classSettings.withDefaults(null);
      const lead = leads.get(c.id);
      return { ...c, notices: settings.notices, lead: lead ? lead.name : "", on: Object.fromEntries(switches.map((s) => [s.key, valueAt(settings, s.key)])), locked: Object.fromEntries(switches.map((s) => [s.key, classSettings.isLocked(settings, s.key)])) };
    });
    let schoolBriefing = null;
    if (isManager(req) && require("../utils/shards/features").isOn("weekly_briefing", { organizationId })) {
      try {
        const briefing = require("../utils/weeklyBriefing");
        const all = await briefing.settingsFor(db, organizationId, { fresh: true });
        schoolBriefing = {
          settings: all.school, schedule: all.schedule, sections: sectionsFor(briefing, svc), days: briefing.DAYS,
          timeZones: briefing.zoneOptions(req.schoolTimeZone), hourLabel: briefing.hourLabel,
          ownClasses: classes.filter((c) => all.classes.has(c.id)).map((c) => c.name),
          // The preview picker: every class, then its students (GET /common/briefing/students).
          classes: classes.map((c) => ({ id: c.id, name: c.name })),
        };
      } catch (error) {
        console.error("[Class settings] weekly briefing:", error.message);
      }
    }
    return res.render("common/classSettings", {
      schoolBriefing,
      summary: await weeklySummary(db, organizationId, { canChange: isManager(req) }),
      svc,
      canEditSchool: isManager(req),
      title: LABEL,
      isEmbedded,
      hideGlobalHeader: isEmbedded,
      hideGlobalFooter: isEmbedded,
      hideGlobalChatbot: true,
      ready,
      canLock: isManager(req),
      classSwitches: switches.filter((s) => s.group === "class").map((s) => ({ key: s.key, label: s.label, help: s.help })),
      shareItems: shareItemsOut(organizationId, svc),
      audiences: classSettings.AUDIENCES,
      rows,
      calendar,
      saveUrl: `${PAGE}/save`,
      noticesOn: svc.attendance && require("../utils/shards/features").isOn("attendance_notices", { organizationId }),
    });
  } catch (error) {
    console.error("[Class settings] page:", error.message);
    return res.status(500).send("Class settings could not load. Try again.");
  }
}

// GET /common/class-settings/rows?class=ID: one class's "Share with" rows (Management draws them when its row opens,
// so a school with dozens of classes doesn't send every class's rows with the page).
async function managementRows(req, res, db) {
  const organizationId = orgOf(req);
  try {
    if (!classSettings.isOn(organizationId)) return res.status(404).json({ success: false, message: "Not available." });
    const granted = await classSettings.access(db, req);
    if (!granted.all) return res.status(403).json({ success: false, message: "Not available." });
    const classId = Number.parseInt(req.query.class, 10);
    const classes = (await classesOf(db, organizationId)).filter((c) => c.id === classId);
    if (!classes.length) return res.status(404).json({ success: false, message: "That class wasn't found." });
    const svc = await schoolServices.services(db, organizationId);
    const [byClass, switches] = await Promise.all([
      classSettings.settingsForClasses(db, organizationId, [classId], { raw: true }),
      Promise.all([portalOffered(db, organizationId), transportFor(db, organizationId)]).then(([portal, transport]) => switchesFor(organizationId, { portal, svc, transport })),
    ]);
    const settings = byClass.get(classId) || classSettings.withDefaults(null);
    const r = { ...classes[0], notices: settings.notices, on: Object.fromEntries(switches.map((sw) => [sw.key, valueAt(settings, sw.key)])), locked: Object.fromEntries(switches.map((sw) => [sw.key, classSettings.isLocked(settings, sw.key)])) };
    const html = await new Promise((resolve, reject) => req.app.render("partials/classSettingsRows", {
      r, isAll: false, canLock: isManager(req), shareItems: shareItemsOut(organizationId, svc),
      classSwitches: switches.filter((sw) => sw.group === "class").map((sw) => ({ key: sw.key, label: sw.label, help: sw.help })),
      audiences: classSettings.AUDIENCES, assetUrl: res.locals.assetUrl,
      noticesOn: svc.attendance && require("../utils/shards/features").isOn("attendance_notices", { organizationId }),
    }, (error, out) => (error ? reject(error) : resolve(out))));
    return res.json({ success: true, html });
  } catch (error) {
    console.error("[Class settings] rows:", error.message);
    return res.status(500).json({ success: false, message: "Those rows could not load." });
  }
}

// POST /common/class-settings/notices { classId | all: true, absent: { on, count }, late: { on, count } }: JSON only.
// The attendance notices to parents (feature attendance_notices): on or off and after how many in a week, for one class or all.
async function saveNotices(req, res, db) {
  const organizationId = orgOf(req);
  try {
    if (!organizationId || !classSettings.isOn(organizationId)) return fail(res, 404, "Class settings aren't available for this school.");
    if (!require("../utils/shards/features").isOn("attendance_notices", { organizationId })) return fail(res, 404, "Attendance notices aren't available for this school yet.");
    if (!(await schoolServices.services(db, organizationId)).attendance) return fail(res, 404, "Attendance isn't used in Managira at this school.");
    const body = req.body || {};
    const patch = {};
    ["absent", "late"].forEach((kind) => {
      const row = body[kind];
      if (!row || typeof row !== "object") return;
      patch[kind] = {};
      if (typeof row.on === "boolean") patch[kind].on = row.on;
      if (row.count !== undefined) {
        const count = Math.round(Number(row.count));
        if (!Number.isFinite(count) || count < 1 || count > classSettings.NOTICE_MAX) return fail(res, 400, `Choose a number from 1 to ${classSettings.NOTICE_MAX}.`);
        patch[kind].count = count;
      }
    });
    if (res.headersSent) return undefined;
    if (!Object.keys(patch).length) return fail(res, 400, "Nothing to change.");
    const granted = await classSettings.access(db, req);
    let classIds;
    if (body.all === true) {
      if (!granted.all) return fail(res, 403, "Changing every class needs the Class Settings permission with Every Class.");
      classIds = (await classesOf(db, organizationId)).map((c) => c.id);
    } else {
      const classId = toId(body.classId);
      if (!classId) return fail(res, 400, "Choose a class.");
      if (!classSettings.canManage(granted, classId)) return fail(res, 403, "You can only change the settings of classes you lead.");
      classIds = [classId];
    }
    if (!classIds.length) return fail(res, 404, "Your school has no classes yet.");
    if (!(await classSettings.ready(db))) return fail(res, 503, "Class settings are still being set up for your school. Try again in a few minutes.");
    const saved = await classSettings.save(db, organizationId, classIds, { notices: patch }, { userId: req.session.userId || (req.session.user && req.session.user.user_id) || null });
    if (!saved.length) return fail(res, 404, "That class wasn't found in your school.");
    return res.json({ success: true, classIds: saved });
  } catch (error) {
    console.error("[Class settings] notices:", error.message);
    return fail(res, 500, "That didn't save. Try again.");
  }
}

// What a change did, in words: "turned off Take lunch", "stopped sharing attendance with parents".
function changeWords(s, on) {
  if (s.group !== "share") return `turned ${on ? "on" : "off"} ${s.label}`;
  return `${on ? "started sharing" : "stopped sharing"} ${itemLabel(s.item).toLowerCase()} with ${audienceLabel(s.audience).toLowerCase()}`;
}
const fieldName = (s) => (s.group === "share" ? `${itemLabel(s.item)} · ${audienceLabel(s.audience)}` : s.label);

// In the background: one line in the activity log for each change (who, which class or every
// class, which switch, on or off).
function logChange(db, req, { s, on, classes, all, fromClassroom = false }) {
  const who = actorName(req);
  const where = all ? `every class (${classes.length} changed)` : classes.map((c) => c.name).join(", ");
  logOrganizationActivity({
    organizationId: orgOf(req),
    userId: req.session.userId || (req.session.user && req.session.user.user_id) || null,
    userName: who,
    userRole: req.session.userRole || null,
    actionType: "Updated",
    moduleName: LABEL,
    pagePath: !all && fromClassroom ? `/common/classDashboard/${classes[0].id}/settings` : PAGE,
    recordType: "Class",
    recordId: all || classes.length !== 1 ? null : String(classes[0].id),
    recordLabel: all ? "All classes" : where,
    description: `${who} ${changeWords(s, on)} for ${where}.`,
    changedFields: classes.slice(0, 200).map((c) => ({ field: `${c.name}: ${fieldName(s)}`, oldValue: on ? "Off" : "On", newValue: on ? "On" : "Off" })),
    ipAddress: req.ip,
  }, db).catch((error) => console.error("[Class settings] activity log:", error.message));
}

// POST /common/class-settings/save { classId | all: true, key, on }: JSON only.
async function save(req, res, db) {
  const organizationId = orgOf(req);
  try {
    if (!organizationId || !classSettings.isOn(organizationId)) return fail(res, 404, "Class settings aren't available for this school.");
    const body = req.body || {};
    const key = String(body.key || "");
    const s = switchesFor(organizationId, { svc: await schoolServices.services(db, organizationId), transport: await transportFor(db, organizationId) }).find((item) => item.key === key);
    if (!s) return fail(res, 400, "That setting isn't available.");
    const lockOp = typeof body.lock === "boolean";
    if (!lockOp && typeof body.on !== "boolean") return fail(res, 400, "Choose on or off.");
    const on = body.on;
    const all = body.all === true;
    const granted = await classSettings.access(db, req);
    if (key === "inspectNotes" && !lockOp && !granted.all) return fail(res, 403, "Only management can turn lesson plan inspection on or off for a class.");
    // Locking is management's: Class Settings with Every Class. Keys: one, or the item's pair.
    const lockKeys = lockOp ? [].concat(Array.isArray(body.keys) ? body.keys : [key]).map(String).filter((k) => switchesFor(organizationId).some((item) => item.key === k)) : [];
    if (lockOp && (!granted.all || !isManager(req) || !lockKeys.length)) return fail(res, 403, "Only a manager can lock a setting.");
    let classIds;
    if (all) {
      if (!granted.all) return fail(res, 403, "Changing every class needs the Class Settings permission with Every Class.");
      classIds = (await classesOf(db, organizationId)).map((c) => c.id);
      if (!classIds.length) return fail(res, 404, "Your school has no classes yet.");
    } else {
      const classId = toId(body.classId);
      if (!classId) return fail(res, 400, "Choose a class.");
      if (!classSettings.canManage(granted, classId)) return fail(res, 403, "You can only change the settings of classes you lead.");
      classIds = [classId];
    }
    if (!(await classSettings.ready(db))) return fail(res, 503, "Class settings are still being set up for your school. Try again in a few minutes.");
    if (lockOp) {
      const saved = await classSettings.save(db, organizationId, classIds, Object.fromEntries(lockKeys.map((k) => [`lock:${k}`, body.lock])), { userId: req.session.userId || (req.session.user && req.session.user.user_id) || null });
      if (!saved.length) return fail(res, 404, "That class wasn't found in your school.");
      return res.json({ success: true, key, keys: lockKeys, lock: body.lock, classIds: saved });
    }
    // A switch management locked is theirs alone to change.
    if (!granted.all) {
      const current = await classSettings.settingsFor(db, organizationId, classIds[0], { raw: true });
      if (classSettings.isLocked(current, key)) return fail(res, 403, "Your school locked this setting. Only management can change it.");
    }

    const before = await classSettings.settingsForClasses(db, organizationId, classIds, { raw: true });
    // Transportation keeps its School bus or its Carpool: a change that would leave a class with neither is refused.
    if (["transportTab", "transportBus", "transportCarpool"].includes(key)) {
      const stored = await classSettings.storedFor(db, organizationId, classIds);
      const clash = classIds.filter((id) => classSettings.transportConflict(stored.get(id), key, on));
      if (clash.length) return fail(res, 409, all ? "Some classes would have neither School bus nor Carpool. Keep one of them on, or turn Transportation off for those classes first." : "Keep School bus or Carpool on, or turn Transportation off.");
    }
    const saved = await classSettings.save(db, organizationId, classIds, { [key]: on }, { userId: req.session.userId || (req.session.user && req.session.user.user_id) || null });
    if (!saved.length) return fail(res, 404, "That class wasn't found in your school.");
    const changed = saved.filter((id) => valueAt(before.get(id) || classSettings.withDefaults(null), key) !== on);
    if (changed.length) {
      const { rows } = await db.query("SELECT class_id, class_name FROM classes WHERE organization_id = $1 AND class_id = ANY($2::int[]) ORDER BY class_name", [organizationId, changed]);
      logChange(db, req, { s, on, all, fromClassroom: body.from === "classroom", classes: rows.map((row) => ({ id: Number(row.class_id), name: row.class_name })) });
    }
    // What the class takes now (school and class switches), so an open classroom can redraw its menu without reloading.
    const services = !all && saved.length === 1 && SERVICE_KEYS.includes(key) ? await schoolServices.classServices(db, organizationId, saved[0]) : null;
    return res.json({ success: true, key, on, classIds: saved, changed: changed.length, services });
  } catch (error) {
    console.error("[Class settings] save:", error.message);
    return fail(res, 500, "That didn't save. Try again.");
  }
}

// POST /common/class-settings/school { attendance?: bool, lunch?: bool }: JSON only, managers only.
// Whether the school takes attendance and lunch in Managira (tenant_settings.use_attendance / use_lunch).
async function saveSchool(req, res, db) {
  const organizationId = orgOf(req);
  try {
    if (!organizationId) return fail(res, 401, "Sign in again.");
    if (!isManager(req)) return fail(res, 403, "Only a manager can change this.");
    const body = req.body || {};
    if (typeof body.attendance !== "boolean" && typeof body.lunch !== "boolean") return fail(res, 400, "Choose on or off.");
    const tenantSettings = require("../utils/tenantSettings");
    const { before, after } = await tenantSettings.saveServices(db, organizationId, { use_attendance: body.attendance, use_lunch: body.lunch });
    const names = { use_attendance: "Attendance", use_lunch: "Lunch" };
    const changedFields = Object.keys(names).filter((k) => before[k] !== after[k]).map((k) => ({ field: names[k], oldValue: before[k] ? "On" : "Off", newValue: after[k] ? "On" : "Off" }));
    if (changedFields.length) {
      const who = actorName(req);
      logOrganizationActivity({
        organizationId, userId: req.session.userId || (req.session.user && req.session.user.user_id) || null, userName: who,
        userRole: req.session.userRole || null, actionType: "Updated", moduleName: LABEL, pagePath: PAGE, recordType: "School", recordId: String(organizationId),
        recordLabel: "School", description: `${who} ${changedFields.map((c) => `turned ${c.newValue.toLowerCase()} ${c.field.toLowerCase()}`).join(" and ")} for the school.`, changedFields, ipAddress: req.ip,
      }, db).catch((error) => console.error("[Class settings] activity log:", error.message));
    }
    const svc = schoolServices.fromSettings({ use_attendance: after.use_attendance, use_lunch: after.use_lunch });
    return res.json({ success: true, attendance: svc.attendance, lunch: svc.lunch, name: svc.name });
  } catch (error) {
    if (error instanceof require("../utils/tenantSettings").TenantSettingsError) return fail(res, 503, error.message);
    console.error("[Class settings] school:", error.message);
    return fail(res, 500, "That didn't save. Try again.");
  }
}

module.exports = {
  saveSchool, PAGE, CALENDAR_SETTINGS_URL, hubUrl, classroomPanel, calendarSummary, managementPage, managementRows, save, saveNotices,
  valueAt, dayKey, switchesFor, shareItemsFor,
};
