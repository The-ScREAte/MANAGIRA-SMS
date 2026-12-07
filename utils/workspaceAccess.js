// Which workspace menus (Management Tools, Reports, Admissions) and items a
// person gets. Management always holds Birthdays, so every signed-in member of staff has it; Finance
// (PayGira) is its own entry in the hamburger menu (`paygira.inMenu`), not a Management item. Each item mirrors the guard on the page it opens, so a menu
// never offers a page that would send them away, and a menu with no items for
// this person stays out of the hamburger.
// PayGira's menu: six places, two of them holding a second page as a tab (repeating bills sit
// with the bills, overdue balances with the students' ledger). The PayGira hub's rail and the
// pages' own menu and titles read this one list, so they always agree. Each page keeps its own
// permission; a place shows when the person holds any of its pages.
const PAYGIRA_MENU = [
  { id: "overview", label: "Overview", icon: "overview", pages: [{ id: "overview", label: "Overview", url: "/account/settings/finance?section=overview" }] },
  { id: "bills", label: "Bills", icon: "bills", pages: [
    { id: "bills", label: "All bills", url: "/account/settings/finance?section=bills" },
    { id: "subscriptions", label: "Repeating", url: "/account/settings/finance?section=subscriptions" },
    { id: "agreements", label: "Yearly agreements", url: "/account/settings/finance?section=agreements" },
  ] },
  { id: "students", label: "Student ledger", icon: "orgBills", pages: [
    { id: "students", label: "Balances", url: "/account/settings/finance?section=students" },
    { id: "arrears", label: "Overdue", url: "/account/settings/finance/arrears" },
  ] },
  { id: "payments", label: "Payments", icon: "payments", pages: [{ id: "payments", label: "Payments", url: "/account/settings/finance?section=payments" }] },
  // Money the school sends out. (Where parents' payments land is not here: Settings, Billing & Plan.)
  // In the simpler Finance it is the Payouts tab of Payments (PAYGIRA_SIMPLE_MENU below).
  { id: "payouts", label: "Pay staff & vendors", icon: "payouts", pages: [{ id: "payouts", label: "Pay staff & vendors", url: "/account/settings/finance?section=payouts" }] },
  { id: "settings", label: "Settings", icon: "paygiraSettings", pages: [{ id: "settings", label: "Settings", url: "/account/settings/finance?section=settings" }] },
];
// The simpler Finance (feature finance_simple): three places and Settings. Each place is one page;
// what used to be separate pages are parts of these (Overview, the ledger and Overdue are Families;
// Repeating and Yearly agreements are Bills; Pay staff & vendors is the Payouts tab of Payments).
const PAYGIRA_SIMPLE_MENU = [
  { id: "families", label: "Family accounts", icon: "guardians", pages: [{ id: "families", label: "Family accounts", url: "/account/settings/finance?section=families" }] },
  { id: "bills", label: "Bills", icon: "bills", pages: [{ id: "bills", label: "Bills", url: "/account/settings/finance?section=bills" }] },
  { id: "payments", label: "Payments", icon: "payments", pages: [{ id: "payments", label: "Payments", url: "/account/settings/finance?section=payments" }] },
  { id: "settings", label: "Settings", icon: "paygiraSettings", pages: [{ id: "settings", label: "Settings", url: "/account/settings/finance?section=settings" }] },
];
// Where an old PayGira page lives in the simpler Finance.
const PAYGIRA_SIMPLE_PLACE = { overview: "families", students: "families", arrears: "families", subscriptions: "bills", agreements: "bills", payouts: "payments" };
// The places a person gets, each with the pages they hold; `url` is the first of them.
const paygiraMenuFor = (pages) => PAYGIRA_MENU
  .map((place) => ({ id: place.id, label: place.label, icon: place.icon, tabs: place.pages.filter((page) => pages[page.id]) }))
  .filter((place) => place.tabs.length)
  .map((place) => ({ ...place, url: place.tabs[0].url }));
// The place a page sits in ("subscriptions" is in "bills").
const paygiraPlaceOf = (pageId) => (PAYGIRA_MENU.find((place) => place.pages.some((page) => page.id === pageId)) || {}).id || null;

// Management Tools in two groups with a small heading each: what staff do every day, and what a
// school sets up once and rarely touches. Items are the menu's `data-section` ids, in the order they
// show (most used first). The Management menu (views/common/managementTools.ejs) and the page
// finder (utils/pageFinder.js) both read this list, so they always agree. A group with nothing for
// the person is left out, and the headings only show when both groups have something.
const MANAGEMENT_GROUPS = [
  { id: "daily", label: "Daily", items: ["announcements-events", "guardians", "employees", "lesson-notes", "assessment-scores", "assessment-questions", "documents", "custom-forms", "transportation", "birthdays"] },
  { id: "setup", label: "School setup", items: ["school-year", "graduation", "enrollment", "promotion", "class-settings", "public-website", "integrations", "service-accounts", "mira", "migration", "email-issues"] },
];
const managementGroupOf = (section) => (MANAGEMENT_GROUPS.find((group) => group.items.includes(section)) || {}).id || null;

const FULL_MENU_ROLES = new Set(["organization", "admin", "mini admin", "manager", "supervisor", "superviser"]);
const MANAGER_ROLES = new Set(["organization", "admin", "mini admin", "manager"]);

// `featureOn(key)` says whether a feature (utils/shards/features.js) is released to the school;
// without it, items behind a feature stay hidden.
function workspaceAccess({ permissions, features, role, featureOn } = {}) {
  const granted = new Set((Array.isArray(permissions) ? permissions : []).map((key) => String(key || "").trim().toLowerCase()));
  const plan = new Set((Array.isArray(features) ? features : []).map((name) => String(name || "").trim().toLowerCase()));
  const can = (...keys) => keys.some((key) => granted.has(key));
  const released = (key) => typeof featureOn === "function" && Boolean(featureOn(key));
  const hasFeature = (...names) => names.some((name) => plan.has(name.toLowerCase()));
  const hasProfile = hasFeature("Student and Guardian Profile", "Student and Guadian Profile");
  const hasAssessments = hasFeature("Assessment Tracking", "Assessment tracking feature");
  const hasTermReports = hasFeature("Terminal Report", "Progressive Student Report");
  const fullMenuRole = FULL_MENU_ROLES.has(String(role || "").trim().toLowerCase());

  const management = {
    // Birthdays: every signed-in member of staff (students in their own classes, every class for those
    // who run the school, and staff), so Management Tools is open to all of them (the page keeps its own scope).
    birthdays: true,
    schoolYears: can("manage_records", "manage_school_year_terms"),
    classes: can("manage_classes_subjects"),
    assessments: can("manage_assessments") && hasAssessments,
    questions: can("set_assessment_questions") && hasFeature("Set Assessment Questions", "Assessment Questions"),
    enrollment: can("students_enrollment") && hasProfile,
    promotion: can("approve_promotions"),
    employees: can("manage_employees"),
    guardians: can("manage_guardians") && hasProfile,
    transportation: can("manage_transportation"),
    mira: can("settings_mira"),
    events: can("publish_events_announcements"),
    activities: can("publish_events_announcements"),
    website: can("settings_website") && hasFeature("School Website", "SchoolWebsite", "Public Website", "PublicWebsite"),
    docs: (fullMenuRole || can("manage_records")) && hasFeature("Create Files", "Files & Sheets", "Docs/Sheets"),
    integrations: can("settings_integrations"),
    serviceAccounts: can("settings_service_accounts"),
    emailIssues: fullMenuRole,
    // The weekly briefing's settings (routes/briefingRoute.js; the page also needs weekly_briefing): managers only.
    briefing: MANAGER_ROLES.has(String(role || "").trim().toLowerCase()),
    customForms: can("custom_forms"),
    // Class settings for every class (controllers/classSettingsController.js managementPage):
    // the class_settings feature and Class Settings › Every Class.
    classSettings: can("class_settings_all") && released("class_settings"),
    // Lesson plans (utils/lessonNotes.js manageAccess): every posted note, reviewed by those who hold Inspect Lesson Plans.
    lessonNotes: can("inspect_lesson_notes") && released("lesson_notes"),
  };
  const reports = {
    stats: can("manage_records") && hasFeature("Organization Analytics & Insights"),
    terminal: can("reports_terminal", "manage_school_year_terms") && hasTermReports,
    transcripts: can("generate_transcripts") && hasFeature("Official School Transcript"),
    settings: can("reports_settings") && hasTermReports,
    builder: can("reports_builder"),
  };
  const admissions = {
    students: can("manage_students") && hasProfile,
    addStudent: can("students_add") && hasProfile,
    alumni: can("students_alumni") && hasProfile,
    applications: can("approve_admissions") && hasProfile && hasFeature("School Website", "SchoolWebsite"),
    graduation: can("manage_school_year_terms") && hasProfile,
    // Admission Settings: online admission and student fields, and the parents and guardians fields.
    settings: can("settings_admissions", "edit_contact_template") && hasProfile,
  };
  // Each PayGira page, and what can be done on it.
  const inMain = (...keys) => can("paygira_workspace") && can(...keys);
  const paygira = {
    overview: inMain("paygira_overview"),
    bills: inMain("paygira_bills"),
    students: inMain("paygira_org_bills"),
    subscriptions: inMain("paygira_subscriptions"),
    // Yearly agreements (utils/paygira/agreements.js): they make bills, so they need Bills.
    agreements: inMain("paygira_bills") && released("paygira_agreements"),
    payments: inMain("paygira_payments", "paygira_record_payments", "paygira_delete_payments"),
    arrears: inMain("paygira_recovery"),
    payouts: inMain("paygira_payouts"),
    settings: inMain("paygira_settings"),
  };
  const anyOf = (items) => Object.values(items).some(Boolean);
  return {
    management: { ...management, any: anyOf(management) },
    managementGroups: MANAGEMENT_GROUPS,
    reports: { ...reports, any: anyOf(reports) },
    // Not a menu: opening and printing report cards themselves (/print/printStudentReport) needs
    // Terminal Reports, so links to them show only where it's held.
    printReportCards: can("reports_terminal") && hasTermReports,
    admissions: { ...admissions, any: anyOf(admissions) },
    transport: {
      buses: can("transport_buses"),
      drivers: can("transport_drivers"),
      routes: can("transport_routes"),
      schedules: can("transport_schedules"),
      students: can("transport_students", "transport_student_routes"),
      riderList: can("transport_students"),
      studentRoutes: can("transport_student_routes", "transport_students"),
      reports: can("transport_reports"),
      classReports: can("transport_class_reports", "transport_reports"),
      settings: can("transport_settings"),
      // The Carpools tab: the permission, with the feature released to the school.
      carpools: can("transport_carpools") && released("transport_carpools"),
    },
    driver: { website: can("driver_school_website") && hasFeature("School Website", "SchoolWebsite") },
    events: { announcements: can("events_announcements"), events: can("events_events") },
    employees: { canAdd: can("employees_add"), canEdit: can("employees_edit"), canRemove: can("employees_remove"), canChangeManagers: MANAGER_ROLES.has(String(role || "").trim().toLowerCase()) },
    students: { canAdd: can("students_add"), canEdit: can("students_edit"), canDelete: can("students_delete") },
    settings: {
      profile: can("settings_profile"),
      integrations: can("settings_integrations"),
      serviceAccounts: can("settings_service_accounts"),
    },
    paygira: {
      ...paygira,
      any: anyOf(paygira),
      // Finance (PayGira) in the hamburger menu (it used to be a Management item): Main PayGira and
      // "Show in main menu", with PayGira in the plan. Whoever may open a page still needs its permission.
      inMenu: can("paygira_workspace") && can("paygira_show_in_management") && hasFeature("PayGira", "Pay Gira", "PayGira & Payments", "PayGira and Payments"),
      // The simpler Finance: its four pages, each shown when any of what it holds is allowed.
      simple: released("finance_simple"),
      menu: released("finance_simple")
        ? PAYGIRA_SIMPLE_MENU.filter((place) => ({
          families: paygira.overview || paygira.students || paygira.arrears,
          bills: paygira.bills || paygira.subscriptions,
          // Payments holds both tabs: Payments (money in) and Payouts (staff and vendors).
          payments: paygira.payments || paygira.payouts,
          settings: paygira.settings,
        })[place.id]).map((place) => ({ id: place.id, label: place.label, icon: place.icon, tabs: place.pages, url: place.pages[0].url }))
        : paygiraMenuFor(paygira),
      placeOf: released("finance_simple") ? (pageId) => PAYGIRA_SIMPLE_PLACE[pageId] || pageId : paygiraPlaceOf,
            canDeleteBills: inMain("paygira_bills") && inMain("paygira_delete_bills"),
      canSeePayments: inMain("paygira_payments"),
      canRecordPayments: inMain("paygira_record_payments"),
      canCorrectPayments: inMain("paygira_delete_payments"),
    },
  };
}

// The permissions that open each workspace's own page; the items above decide
// what is listed once inside.
const WORKSPACE_PERMISSIONS = {
  reports: ["reports_terminal", "reports_settings", "reports_builder", "manage_school_year_terms", "generate_transcripts", "manage_records"],
  admissions: ["manage_students", "approve_admissions", "manage_school_year_terms", "settings_admissions", "edit_contact_template"],
};

module.exports = { workspaceAccess, WORKSPACE_PERMISSIONS, PAYGIRA_MENU, paygiraPlaceOf, MANAGEMENT_GROUPS, managementGroupOf };
