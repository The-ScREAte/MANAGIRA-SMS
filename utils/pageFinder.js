"use strict";

// The page finder (Ctrl+K / Cmd+K, public/js/pageFinder.js): one list of the pages a member of staff
// can open, each with the words people use for it. A page is offered only when the same rule that
// builds the menus allows it (utils/workspaceAccess.js `access`), so the finder never lists a page
// the person would be sent away from. Links into Management, Reports and Admissions carry the hub's
// own address (panel, page, label), so the page opens with its menu around it.

const { MANAGEMENT_GROUPS } = require("./workspaceAccess");

const hub = (base, panel, page, label) =>
  `${base}?panel=${encodeURIComponent(panel)}&page=${encodeURIComponent(page)}&label=${encodeURIComponent(label)}`;
const management = (panel, page, label) => hub("/common/management", panel, page, label);
const reports = (panel, page, label) => hub("/common/reports", panel, page, label);
const admissions = (panel, page, label) => hub("/common/admissions", panel, page, label);

// show(access, on): `access` is workspaceAccess(); `on(key)` says whether a feature is released.
const PAGES = [
  { label: "Dashboard", group: "Home", url: "/common/orgDashboard", words: "dashboard overview start classes", show: (a, on, ctx) => !ctx.driver },
  { label: "Dashboard", group: "Home", url: "/driver/dashboard", words: "home bus trip driver today", show: (a, on, ctx) => Boolean(ctx.driver) },
  { label: "Calendar", group: "Home", url: "/common/calendar", words: "events schedule dates", show: () => true },
  { label: "Mailroom", group: "Home", url: "/common/mailroom", words: "message parents families email text sms whatsapp send inbox", show: (a, on, ctx) => ctx.can("mailroom") },

  // Admissions
  { label: "All students", group: "People", url: admissions("all-students", "/common/allStudents", "All students"), words: "student list roster find student", show: (a) => a.admissions.students },
  { label: "Add student", group: "People", url: admissions("create-student", "/common/addStudent", "Add student"), words: "new student enrol enroll register import", show: (a) => a.admissions.addStudent },
  { label: "Online applications", group: "People", url: admissions("pending", "/common/admissionPending", "Online applications"), words: "admission applicants website applications", show: (a) => a.admissions.applications },
  { label: "Graduates & alumni", group: "People", url: admissions("former-students", "/common/archivedStudents", "Graduates & alumni"), words: "former students archived withdrawn transferred", show: (a) => a.admissions.alumni },
  { label: "Admission settings", group: "People", url: admissions("online-admission-settings", "/common/admissionSettings", "Admission settings"), words: "online admission student fields forms", show: (a) => a.admissions.settings },
  { label: "Users / employees", section: "employees", url: management("employees", "/common/manageEmployees", "Users / Employees"), words: "staff teachers add user invite roles permissions", show: (a) => a.management.employees },
  { label: "Parents & guardians", section: "guardians", url: management("guardians", "/common/guardians", "Parents & guardians"), words: "families contacts parents", show: (a) => a.management.guardians },
  { label: "Birthdays", section: "birthdays", url: management("birthdays", "/common/birthdays", "Birthdays"), words: "students staff today this week", show: (a) => a.management.birthdays },

  // Management
  { label: "School years & terms", section: "school-year", url: management("school-year", "/common/manageRecords", "School years & terms"), words: "terms semester academic year register", show: (a) => a.management.schoolYears },
  { label: "Classes & subjects / courses", section: "graduation", url: management("graduation", "/common/manageClassSubjectAndGradYr", "Classes & subjects / courses"), words: "grades add class add subject course courses grad year", show: (a) => a.management.classes },
  { label: "Class & notif. settings", section: "class-settings", url: management("class-settings", "/common/class-settings", "Class & notif. settings"), words: "share with parents lunch attendance calendar weekly briefing email", show: (a, on) => a.management.classSettings && on("class_settings") },
  { label: "Lesson plans", section: "lesson-notes", url: management("lesson-notes", "/common/lesson-notes/manage", "Lesson plans"), words: "lesson note notes inspect review teachers lessons taught objectives homework plans", show: (a, on) => a.management.lessonNotes && on("lesson_notes") },
  { label: "Enrollment", section: "enrollment", url: management("enrollment", "/enrollment/manageEnrollment", "Enrollment"), words: "term roster put students in classes", show: (a) => a.management.enrollment },
  { label: "Promotion", section: "promotion", url: management("promotion", "/promotion/apply", "Promotion"), words: "next grade repeat promote students", show: (a) => a.management.promotion },
  { label: "Assessments", section: "assessment-scores", url: management("assessment-scores", "/common/manageAssessment", "Assessments"), words: "scores tests exams grades gradebook", show: (a) => a.management.assessments },
  { label: "Assessment questions", section: "assessment-questions", url: management("assessment-questions", "/common/allClassAssessmentExams", "Assessment questions"), words: "online test testing room question sets", show: (a) => a.management.questions },
  { label: "Custom editor", section: "custom-forms", url: management("custom-forms", "/common/custom-forms", "Custom editor"), words: "forms sections fields permission slips", show: (a) => a.management.customForms },
  { label: "Docs & sheets", section: "documents", url: management("documents", "/documents", "Docs & sheets"), words: "documents files spreadsheets", show: (a) => a.management.docs },
  { label: "Events, announcements & activities", section: "announcements-events", url: management("announcements-events", "/common/manageEventsAnnouncements", "Events, announcements & activities"), words: "publish news notice event", show: (a) => a.management.events },
  { label: "School website", section: "public-website", url: management("public-website", "/account/managePublicContent", "School website"), words: "site design public pages gallery", show: (a) => a.management.website },
  // Transportation is a workspace of its own (like Finance): its address opens it, and each place and tab has its own line.
  { label: "Transportation", section: "transportation", url: "/transportation/manage", words: "bus drivers routes stops riders", show: (a) => a.management.transportation },
  { label: "Weekly briefing", section: "class-settings", url: management("class-settings", "/common/class-settings?focus=briefing", "Class & notif. settings"), words: "email families digest", show: (a, on) => a.management.briefing && on("weekly_briefing") },
  { label: "Email issues", section: "email-issues", url: management("email-issues", "/common/failedEmails", "Email issues"), words: "failed bounced emails", show: (a) => a.management.emailIssues },

  // Transportation's places and tabs (views/transportation/manage.ejs), each offered by the permission its page asks for.
  { label: "Transportation: Buses", group: "Transportation", url: "/transportation/manage?section=buses&tab=buses", words: "fleet vehicles plate seats capacity add bus", show: (a) => a.transport.buses },
  { label: "Transportation: Routes", group: "Transportation", url: "/transportation/manage?section=buses&tab=routes", words: "fleet add route map destination", show: (a) => a.transport.routes },
  { label: "Transportation: Stops", group: "Transportation", url: "/transportation/manage?section=buses&tab=stops", words: "bus stops pick-up drop-off import city add stop", show: (a) => a.transport.routes },
  { label: "Transportation: Schedule", group: "Transportation", url: "/transportation/manage?section=buses&tab=schedule", words: "weekly days times bus runs trips", show: (a) => a.transport.schedules || a.transport.routes },
  { label: "Transportation: Drivers", group: "Transportation", url: "/transportation/manage?section=drivers", words: "bus drivers add driver license", show: (a) => a.transport.drivers },
  { label: "Transportation: Students", group: "Transportation", url: "/transportation/manage?section=students", words: "riders rider list bus access stop pickup address", show: (a) => a.transport.students },
  { label: "Transportation: Bus requests", group: "Transportation", url: "/transportation/manage?section=requests&tab=requests", words: "families ask seat approve decline", show: (a) => a.transport.riderList },
  { label: "Transportation: Driver reports", group: "Transportation", url: "/transportation/manage?section=requests&tab=reports", words: "reports from drivers arrivals", show: (a) => a.transport.reports },
  { label: "Transportation: Carpools", group: "Transportation", url: "/transportation/manage?section=carpools", words: "families carpool rides approve pause", show: (a) => a.transport.carpools },
  { label: "Transportation: Settings", group: "Transportation", url: "/transportation/manage?section=settings", words: "units miles kilometers school location map view parents confirm arrival carpool rules", show: (a) => a.transport.settings || a.transport.reports || a.transport.carpools },

  // Reports
  { label: "Terminal reports (report cards)", group: "Reports", url: reports("term-management", "/common/closeSchoolYear", "Terminal reports"), words: "report card print term results", show: (a) => a.reports.terminal },
  { label: "Transcripts", group: "Reports", url: reports("transcripts", "/common/transcripts", "Transcripts"), words: "official record gpa", show: (a) => a.reports.transcripts },
  { label: "Report settings", group: "Reports", url: reports("report-settings", "/print/reportSettings", "Report settings"), words: "report card design grading remarks signature", show: (a) => a.reports.settings },
  { label: "Report builder", group: "Reports", url: reports("report-builder", "/common/report-builder", "Report builder"), words: "custom reports export csv excel", show: (a) => a.reports.builder },
  { label: "School stats", group: "Reports", url: reports("org-stats", "/stats/organization", "School stats"), words: "organization analytics numbers insights statistics", show: (a) => a.reports.stats },

  // Settings, products and integrations
  { label: "Products & integrations", section: "integrations", url: management("integrations", "/account/integrations", "Products & integrations"), words: "products integrations student portal parent portal mira transportation switch on off add-ons connect google text sms whatsapp classroom", show: (a) => a.management.integrations },
  { label: "Products & integrations: Integrations", section: "integrations", url: management("integrations", "/account/integrations?tab=integrations", "Products & integrations"), words: "connect google text message sms whatsapp classroom twilio arkesel", show: (a) => a.management.integrations },
  { label: "Mira", section: "mira", url: management("mira", "/account/mira", "Mira"), words: "assistant ai skills access", show: (a) => a.management.mira },
  { label: "Service accounts", section: "service-accounts", url: management("service-accounts", "/api-access/service-accounts", "Service accounts"), words: "api keys", show: (a) => a.management.serviceAccounts },
  { label: "Settings", group: "Settings", url: "/account/settings", words: "profile password school details notifications", show: (a, on, ctx) => !ctx.driver },
  { label: "Settings", group: "Settings", url: "/driver/settings", words: "profile password notifications alerts appearance", show: (a, on, ctx) => Boolean(ctx.driver) },
  { label: "Profile", group: "Settings", url: "/account/settings?section=profile", words: "my details photo password about me appearance", show: (a, on, ctx) => !ctx.driver },
  { label: "Customize school", group: "Settings", url: "/account/settings?section=customize", words: "logo colour color name address calendar weekend holidays school rules", show: (a, on, ctx) => !ctx.driver && Boolean(a.settings && a.settings.profile) },
  { label: "Billing & plan", group: "Settings", url: "/account/settings?section=billing", words: "subscription invoice card payment plan price where parent payments go", show: (a, on, ctx) => !ctx.driver && ctx.can("manage_billing") },
  { label: "Notifications", group: "Settings", url: "/account/settings?section=notifications", words: "alerts emails text message weekly briefing switches", show: (a, on, ctx) => !ctx.driver && on("alert_rules") },
  { label: "Two-step sign-in", group: "Settings", url: "/account/settings?section=two-step", words: "authenticator security 2fa", show: (a, on, ctx) => ctx.twoStep },
  { label: "Your access", group: "Settings", url: "/common/my-access", words: "role permissions what can i do classes", show: (a, on, ctx) => !ctx.owner && !ctx.driver },
  { label: "Help center", group: "Settings", url: "/legal/user-documentation", words: "guides documentation how to support articles", show: () => true },
];

// What people call each PayGira tab, so "bill" finds Bills and not every PayGira page.
const PAYGIRA_WORDS = {
  overview: "collected outstanding summary", "all bills": "invoices charges fees create bill", repeating: "recurring subscriptions monthly fees", "yearly agreements": "tuition agreement contract sign families payment plan installments",
  balances: "ledger student owed fees statement credit", overdue: "arrears late owing recovery reminders", payments: "receipts record payment refund",
  "pay staff & vendors": "payouts salaries suppliers send money", settings: "online methods card fees who pays service fee",
};

// PayGira's own list (utils/workspaceAccess.js PAYGIRA_MENU), each tab a page.
function paygiraPages(access) {
  const out = [];
  for (const place of (access.paygira && access.paygira.menu) || []) {
    for (const tab of place.tabs) {
      out.push({ label: `Finance (PayGira): ${tab.label}`, group: "Money", url: tab.url, words: `finance paygira money ${PAYGIRA_WORDS[String(tab.label).toLowerCase()] || ""}`.trim() });
    }
  }
  return out;
}

// A teacher's or supervisor's own classes, each a page: the class opens in its workspace.
function classPages(classes, on) {
  const list = (classes || []).slice(0, 60);
  const pages = list.map((c) => ({ label: String(c.name || `Class ${c.id}`), group: "Your classes", url: `/common/classDashboard/${Number(c.id)}`, words: "class workspace students" }));
  // The classroom's Lesson plans page (feature lesson_notes), one per class they lead: written and read there.
  // Only for a class whose Class menu has Lesson plans on (Class settings); the page lists none for a class that turned it off.
  if (on("lesson_notes")) {
    list.filter((c) => c.lessonPlans !== false).slice(0, 20).forEach((c) => pages.push({ label: `Lesson plans: ${String(c.name || `Class ${c.id}`)}`, group: "Your classes", url: `/common/classDashboard/${Number(c.id)}/lesson-plans`, words: "lesson plans plan notes teach homework objectives write" }));
  }
  return pages;
}

// ctx: { driver, perms (array of held permission keys), classes ([{id, name}]), twoStep }
function pagesFor(access, on, ctx = {}) {
  const safeOn = typeof on === "function" ? (key) => Boolean(on(key)) : () => false;
  const held = new Set((ctx.perms || []).map((key) => String(key || "").toLowerCase()));
  const full = { ...ctx, can: (...keys) => keys.some((key) => held.has(key)) };
  const list = PAGES.filter((page) => {
    try { return Boolean(page.show(access, safeOn, full)); } catch (error) { return false; }
  });
  // Management's pages are listed the way its menu shows them: Daily, then School setup, each in the menu's order
  // (utils/workspaceAccess.js MANAGEMENT_GROUPS). They take the place of the first Management page in the list.
  const rank = (page) => {
    const gi = MANAGEMENT_GROUPS.findIndex((group) => group.items.includes(page.section));
    return gi * 100 + MANAGEMENT_GROUPS[gi].items.indexOf(page.section);
  };
  const managed = list.filter((page) => page.section).sort((a, b) => rank(a) - rank(b))
    .map((page) => ({ ...page, group: MANAGEMENT_GROUPS.find((group) => group.items.includes(page.section)).label }));
  const first = list.findIndex((page) => page.section);
  const rest = list.filter((page) => !page.section);
  const head = first < 0 ? rest : list.slice(0, first).filter((page) => !page.section);
  const ordered = first < 0 ? rest : head.concat(managed, rest.slice(head.length));
  const out = ordered.concat(classPages(ctx.classes, safeOn), paygiraPages(access));
  // One entry per address, so a page two rules reach is listed once.
  const seen = new Set();
  return out.filter((page) => (seen.has(page.url) ? false : (seen.add(page.url), true)))
    .map(({ label, group, url, words }) => ({ label, group, url, words: words || "" }));
}

module.exports = { PAGES, pagesFor };
