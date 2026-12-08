"use strict";

// Add / Edit / New controls open as a right-side drawer or a dialog over the page, never as a page of their
// own (AGENTS.md "Add / Edit / New controls"). These tests keep that true:
//  - the shared opener (public/js/drawerLinks.js) and what a page inside a drawer says back;
//  - every control that opens a drawer still carries its data attributes;
//  - the form pages those drawers load draw without the app header / footer / chatbot when embedded;
//  - a top-level visit of such a page still goes to the workspace that hosts it (middleware/workspaceOnly.js).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const workspaceOnly = require("../middleware/workspaceOnly");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// Every control that opens a form in the shared drawer (public/js/drawerLinks.js): file, the markup that must be there.
const DRAWER_CONTROLS = [
  { file: "views/common/orgDashboard.ejs", name: "Add a teacher to a class", needle: /href="\/common\/createEmployee\?classId=<%= cls\.class_id %>" data-drawer="Add a teacher"/, route: "/common/createEmployee" },
  { file: "views/common/orgDashboard.ejs", name: "Quick actions: Add student / Add user", needle: /data-drawer="<%= a\.drawer %>"/, route: "/common/addStudent" },
  { file: "views/common/orgDashboard.ejs", name: "Quick actions: Add user", needle: /_addAction\('add-staff', '\/common\/createEmployee', 'addStaff', 'Add user', undefined, 'Add user'\)/, route: "/common/createEmployee" },
  { file: "views/common/orgDashboard.ejs", name: "Create classes (empty term)", needle: /href="\/common\/addClassSubject" data-drawer="Add classes and subjects"/, route: "/common/addClassSubject" },
  { file: "views/account/settings.ejs", name: "Edit About me", needle: /href="\/account\/update#about-me" data-drawer="Update account"/, route: "/account/update" },
  { file: "views/common/attendanceCollection.ejs", name: "Set up the calendar", needle: /data-drawer="School calendar"[^>]*>Set up the calendar/, route: "/account/settings" },
  { file: "views/partials/classSettingsCalendar.ejs", name: "Change in Settings (calendar)", needle: /data-drawer="School calendar"[^>]*>Change in Settings/, route: "/account/settings" },
  { file: "views/common/studentDetails.ejs", name: "Invite to the student portal without an email: opens the Edit student drawer", needle: /const editLink = document\.getElementById\('studentEditLink'\);\s*if \(editLink\) editLink\.click\(\)/, route: "/common/editStudent" },
  { file: "views/common/allStudents.ejs", name: "All students: a student opens as a card", needle: /data-person="student:' \+ s\.i \+ '"/, route: "/common/person-card/student/1" },
  // Student notes (feature student_notes): Add note / Edit note open the form page in the right-hand drawer under the header.
  { file: "public/js/studentNotes.js", name: "Add note / Edit note (student page › Notes)", needle: /exactWidth: true, belowHeader: true[\s\S]*openForm\(BASE \+ '\/new'\)/, route: "/common/student-notes/1/new" },
  // Carpools (feature transport_carpools): a parent's pages, not a workspace's, so a top-level visit stays as it is.
  { file: "public/js/carpoolParent.js", name: "Find or start a carpool", needle: /"data-drawer": "Find or start a carpool"[^}]*"data-drawer-after": "reload"/, route: null },
  { file: "views/guardian/carpoolDetail.ejs", name: "Edit carpool", needle: /data-drawer="Edit carpool" data-drawer-after="reload"/, route: null },
  // The school's carpool list opens each carpool in the right-hand drawer (the page hosting it is Transportation in Management).
  { file: "public/js/carpoolAdmin.js", name: "Open a carpool (Transportation › Carpools)", needle: /CP\.openDrawer\("\/carpool\/admin\/carpool\/" \+ c\.carpoolId \+ "\/view"/, route: "/carpool/admin/carpool/1/view" },
];

test("every drawer control still carries its data attributes", () => {
  for (const control of DRAWER_CONTROLS) {
    assert.match(read(control.file), control.needle, `${control.name} (${control.file})`);
  }
});

test("a drawer link's title is text and its target is this site's own page", () => {
  for (const file of ["views/common/orgDashboard.ejs", "views/account/settings.ejs", "views/common/attendanceCollection.ejs", "views/partials/classSettingsCalendar.ejs"]) {
    for (const match of read(file).matchAll(/<a [^>]*data-drawer="([^"]*)"[^>]*>/g)) {
      assert.ok(match[1].trim(), `${file}: a drawer link has a title`);
      const href = /href="([^"]*)"/.exec(match[0]);
      assert.ok(!href || href[1].startsWith("/") || href[1].startsWith("<%"), `${file}: ${match[0]} points inside the site`);
    }
  }
});

test("the shared opener: one drawer under the app header, 720px, closes and refreshes when a form says it saved", () => {
  const js = read("public/js/drawerLinks.js");
  // The drawer's own pieces.
  assert.match(js, /ManagiraDrawer\.create\(\{[^}]*exactWidth: true[^}]*belowHeader: true/);
  assert.match(js, /width: 720/);
  assert.match(js, /searchParams\.set\("embed", "workspace"\)/);
  // What a page inside it says back, from its own frame or with its drawer id.
  assert.match(js, /event\.source === d\.drawer\.iframe\.contentWindow \|\| event\.data\.drawerId === id/);
  assert.match(js, /managiraDrawerSaved/);
  assert.match(js, /managiraDrawerClose/);
  // Modified clicks keep opening the page in a new tab; a link inside a workspace panel opens the drawer in the window around it.
  assert.match(js, /event\.metaKey \|\| event\.ctrlKey \|\| event\.shiftKey/);
  assert.match(js, /window\.top\.ManagiraDrawerLinks/);
  // A person's card inside a panel opens in the window around it too.
  assert.match(js, /window\.top\.ManagiraPersonCard/);
  // Loaded on every page (and therefore inside every panel), not only where a header is.
  assert.match(read("views/partials/head.ejs"), /\/js\/drawerLinks\.js/);
});

test("the shared drawer: Esc and the close button close it, focus goes back, nothing scrolls the page", () => {
  const js = read("public/js/adminDrawer.js");
  assert.match(js, /event\.key === "Escape"/);
  assert.match(js, /returnFocus\.focus\(\{ preventScroll: true \}\)/);
  assert.match(js, /closeBtn\.focus\(\{ preventScroll: true \}\)/);
  assert.match(js, /options\.belowHeader/);
  assert.match(read("public/css/adminDrawer.css"), /@media \(max-width: 500px\)[\s\S]*\.mgr-drawer \{ border-radius: 0; \}/);
});

test("a page inside a drawer that comes back with a success message tells the page around it", () => {
  const flash = read("views/partials/flash.ejs");
  assert.match(flash, /window\.parent !== window && document\.querySelector\('\.flash-message\.success'\)/);
  assert.match(flash, /managiraDrawerSaved: true/);
  // A student saved from the dashboard's drawer does the same, where the page has no flash of its own.
  assert.match(read("public/js/addStudentPage.js"), /window\.parent\.postMessage\(\{ managiraDrawerSaved: true \}/);
});

test("every page a drawer loads is drawn without the app header, footer and chatbot when embedded", () => {
  const server = read("server.js");
  assert.match(server, /req\.query\.embed === 'workspace' \|\| String\(req\.get\('sec-fetch-dest'\) \|\| ''\)\.toLowerCase\(\) === 'iframe'/);
  assert.match(server, /res\.locals\.isEmbeddedFrame = true;\s*res\.locals\.hideGlobalHeader = true;\s*res\.locals\.hideGlobalFooter = true;\s*res\.locals\.hideGlobalChatbot = true;/);
  const layout = read("views/layout.ejs");
  assert.match(layout, /if \(locals\.isEmbeddedFrame\) \{\s*locals\.hideGlobalHeader = true;\s*locals\.hideGlobalFooter = true;\s*locals\.hideGlobalChatbot = true;/);
  // The form pages draw through the layout and say they are embedded.
  for (const [file, key] of [["controllers/commonController.js", "createEmployee"], ["controllers/commonController.js", "addStudent"], ["controllers/commonController.js", "addClassSubject"]]) {
    assert.match(read(file), new RegExp(`isEmbeddedRequest\\(req, "${key}"\\)`), key);
  }
});

// Runs the middleware as a browser's top-level visit.
async function visit(pathname, role, extra = {}) {
  const req = { method: "GET", path: pathname, originalUrl: pathname + (extra.search || ""), query: extra.query || {}, session: { userId: 1, userRole: role }, get: (name) => ({ "Sec-Fetch-Dest": extra.dest || "document" })[name] };
  let redirected = null;
  let nexted = false;
  await workspaceOnly({})(req, { redirect: (to) => { redirected = to; } }, () => { nexted = true; });
  return { redirected, nexted };
}

test("a top-level visit of a form page that opens in a drawer goes to the workspace that hosts it", async () => {
  const hosted = {
    "/common/createEmployee": /^\/common\/management\?panel=employees/,
    "/common/addStudent": /^\/common\/admissions\?panel=create-student/,
    "/common/addClassSubject": /^\/common\/management\?panel=graduation/,
    "/common/registerSchoolYear": /^\/common\/management\?panel=school-year/,
    "/enrollment/enroll": /^\/common\/management\?panel=enrollment/,
    "/common/announcementComposer": /^\/common\/management\?panel=announcements-events/,
  };
  for (const [route, expected] of Object.entries(hosted)) {
    const { redirected } = await visit(route, "Manager");
    assert.match(String(redirected), expected, route);
    // The drawer's own request (embed=workspace, an iframe) is drawn, not sent anywhere.
    assert.equal((await visit(route, "Manager", { query: { embed: "workspace" } })).nexted, true, `${route} embedded`);
    assert.equal((await visit(route, "Manager", { dest: "iframe" })).nexted, true, `${route} in a frame`);
  }
});

test("a carpool opened in the drawer goes back to Transportation when visited on its own", async () => {
  assert.ok(workspaceOnly.ruleFor("/carpool/admin/carpool/12/view"));
  const { redirected } = await visit("/carpool/admin/carpool/12/view", "Manager");
  assert.match(String(redirected), /^\/transportation\/manage\?section=carpools/);
  assert.equal((await visit("/carpool/admin/carpool/12/view", "Manager", { query: { embed: "workspace" } })).nexted, true);
});

test("the workspace rules know the pages the controls above open", () => {
  for (const route of ["/common/createEmployee", "/common/addStudent", "/common/addClassSubject", "/common/registerSchoolYear", "/enrollment/enroll", "/common/announcementComposer", "/common/createEventAnnouncement"]) {
    assert.ok(workspaceOnly.ruleFor(route), route);
  }
  // Pages that are pages of their own (Settings, the account page) have no rule: their drawer is the way to edit them in place.
  assert.equal(workspaceOnly.ruleFor("/account/update"), null);
  assert.equal(workspaceOnly.ruleFor("/account/settings"), null);
});

test("the other panels' own Add / Edit controls keep opening in a drawer or a dialog", () => {
  // Register school year: a panel over the page; Add class / subject, Add / Edit user, Enroll students, Finance: drawers.
  assert.match(read("views/common/manageRecords.ejs"), /rsyModalOverlay/);
  assert.match(read("views/common/manageClassSubjectAndGradYr.ejs"), /iframe\.src = '\/common\/addClassSubject\?embed=workspace'/);
  assert.match(read("public/js/staffList.js"), /\/common\/createEmployee\?embed=workspace/);
  assert.match(read("public/js/staffList.js"), /\/common\/modifyEmployee\?userId=/);
  assert.match(read("views/common/manageAssessment.ejs"), /\/common\/modifyAssessment\?groupId=/);
  assert.match(read("views/transportation/manage.ejs"), /open-add-bus-modal/);
});
