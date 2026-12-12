// Who sees a new feature. A new feature starts on the sandbox shard only. From the admin
// page it can then go to other shards, hubs and schools, or to everyone. Reading it costs
// nothing: each server keeps a copy and refreshes it in the background.
const registry = require("./registry");

// 2026-12-09: at the owner's request activity_tray was released to everyone by its default (the live shard_feature_access table holds no row for it).
// 2026-12-03: at the owner's request every feature then on the sandbox only was released to everyone (migration_codes stays off).
// Add a new feature here with access "selected", then wrap it: isOn("key", { organizationId }).
const FEATURES = {
  portal_auto_close: { label: "Portal accounts close after a student leaves: in Management Tools > Integrations, under the Student portal and Parent portal cards, a school chooses to close portal accounts 1 to 6 months after a student graduates or leaves. Families get an email when the date is set, reminders 14 and 3 days before, and a confirmation; a closed account cannot sign in again (a manager can reopen it), and a closed account no longer counts as a seat", access: "everyone" },
  student_notes: { label: "Student notes: a Notes tab on the student page where staff keep working notes with a rich text editor (formatting, lists, links), optionally visible to managers and supervisors only and pinnable; an optional note on Add student and Edit student; an optional note on the online application (Admission Settings › Student fields, off until chosen) that becomes the student's first note when the application is approved; notes appear in Search deeper and the student card", access: "everyone" },
  report_link_codes: { label: "Protect report card links: when a report card is sent by text, WhatsApp or email, the sender can ask for a short code (made for them or typed, 4 to 6 digits) before the link opens, and choose whether the code goes in the message. Families still need no sign-in; only a hash of the code is kept, 5 wrong tries wait 15 minutes, and an expired link says so on a clean page", access: "everyone" },
  subject_takers_prompt: { label: "Who takes a new subject: adding a subject to a class that already has pupils this term asks first (everyone in the class, only some pupils, or nobody yet) and saves the subject and its takers together", access: "everyone" },
  migration_codes: { label: "Authenticator codes for the data migration, the Migration queue and restricted old-system records (off: managers open them without a code)", access: "off" },
  class_settings: { label: "Class settings: a Class settings page in each classroom and in Management (lunch on or off; what is shared with parents and with students: attendance, lunch, report cards, bus), a summary of the school attendance calendar linking to Settings, and the Class Settings permission", access: "everyone" },
  sign_in_authenticator: { label: "Two-step sign-in with an authenticator app: each member of staff can turn it on for themselves; a manager can require it for managers and supervisors, for all staff, or for one person (Settings › Tenant configuration, Edit user)", access: "everyone" },
  family_gpa: { label: "GPA for families: this term's and the cumulative GPA on the parent portal (Academic info) and the student portal (dashboard tile, Grades panel), unless the class's Class settings › Share with › GPA is off", access: "everyone" },
  transcript_designs: { label: "Transcript designs: five designs chosen in Report Settings, the document-viewer transcript page, and each finished term's GPA and the cumulative GPA on every transcript (while off: the original page, with GPA only when Report Settings' GPA switch is on)", access: "everyone" },
  gpa_credits: { label: "Course credits: each subject's credits (Report Settings › GPA weights) weight GPA by credit, and transcripts show credits attempted and earned each term and in total", access: "everyone" },
  report_remarks_forms: { label: "Report remarks in the Custom editor (on for every school, this switch no longer gates it): the built-in Report remarks section (suggestions from the school's ready-made remarks, each field printing as a remark), forms shown beside each student in the classroom, and which Custom editor sections print chosen in Report Settings", access: "everyone" },
  state_reporting: { label: "Gov/state reports: Report Builder reports as the state's files (CSV, tab, pipe or fixed width, the state's field names, codes and dates), checked before they go, made on count dates and kept locked until downloaded", access: "everyone" },
  report_builder_more: { label: "Report Builder: an Open in Managira column that links each row to its page (student, staff, parent or class), clickable on screen and in Excel, and five more views: Classes, Subjects, Assessments list, Bills and Emails from Managira", access: "everyone" },
  weekly_briefing: { label: "Weekly briefing: one short email a week to each family (and to students with a student-portal login) about attendance, new grades, the bus, daily class records like lunch, forms, payments and the week ahead. The school chooses the day, time and sections in Management Tools; a class can choose its own", access: "everyone" },
  attendance_notices: { label: "Attendance notices: a student can be marked late on the class attendance page, and each class (Class settings) tells parents when a student is absent or late several times in a week, with the number to wait for (3 to start).", access: "everyone" },
  alert_rules: { label: "Alerts people set for themselves: parents, students, teachers and drivers choose what they are told about (a score below or above a percentage, a child absent, a rider not coming) and how (in Managira, email, text message, or in the weekly briefing)", access: "everyone" },
  portal_requests: { label: "Parent and student portals: Requests (what the school asks them to fill in, new and done, and bus requests), the bus's Track and Not coming in one button, a student's My tiles / Requests / Bus reports tabs, and a child's Messages showing only that child's", access: "everyone" },
  teacher_cards: { label: "Teachers on a child's page: main, assistant and subject teachers with what the class shares (email, phone, About me), and About me on each staff profile (a fun fact and up to two photos)", access: "everyone" },
  family_link: { label: "One parent sign-in for children at several Managira schools: other schools' children (same sign-in email, proven by an emailed code) on My children with their school's logo, opened in that school's own portal, and a notice instead of a new password when another school adds them", access: "everyone" },
  mira_skills: { label: "Mira skills: playbooks Mira follows, each person's own and the school's (made by those with Mira Settings), used automatically when a request matches, in every chat, or when picked, with a starter library for school work", access: "everyone" },
  mira_tasks: { label: "Mira tasks: a member of staff gives Mira a job in plain words (\"every weekday at 7am tell me who is below 90% attendance\"); it runs on a schedule with no model use, posts what it finds in the chat and on the bell, and any change it suggests waits for the person to confirm", access: "selected" },
  mira_forms: { label: "Mira: forms and requests - who still has a form to fill in (by class or grade, server totals) and a reminder to only those families, after a preview and the person's yes", access: "everyone" },
  // On for everyone from the start (at the school's request, 2026-11-23); it can still be switched off here.
  mira_report_cards: { label: "Mira and report cards: write each student's report-card remarks (from their grades or attendance when asked, every remark previewed first) and put the school's uploaded signatures on chosen classes", access: "everyone" },
  mira_read_more: { label: "Mira reads every area the person can open: one search across the school, student, staff and family profiles, scores, report card status, transcripts and GPA, schedules, lunch, attendance by dates, Custom editor forms and answers, calendars and free/busy, tasks, notifications, the activity log, class settings, parent messages, briefings, driver reports, bus requests, trips, ledgers and overdue balances (read only)", access: "everyone" },
  page_finder: { label: "Page finder: Ctrl+K (Cmd+K on a Mac) opens a small search for any page the person can open (Management, Reports, Admissions, PayGira, Settings and more), jumps there with the keyboard, and offers a search of people and records", access: "everyone" },
  first_setup: { label: "First-time setup: a school that hasn't personalized yet is walked through its colour, logo, basic details, school year and website look (each optional step can be skipped) before its dashboard", access: "everyone" },
  assessment_answers: { label: "Assessments with an answer: when creating an assessment, a score can also give an answer from bands (Yes from 50%, No below; each band's answer editable), shown beside the score on the gradebook, saved with it and read everywhere a Yes / No choice is (report cards, templates, portals). The Yes / No choice assessment is described more simply too", access: "everyone" },
  email_refresh: { label: "Emails: the new clean design (school name at the top, a quiet footer with a working unsubscribe for optional emails), sent as \"<school> via Managira\" with replies going to the school. Managira's own emails change once released to everyone", access: "everyone" },
  finance_simple: { label: "The simpler Finance (PayGira): four pages instead of nine (Families: who owes and who paid, with each student's bills, payments, invoices and receipts; Bills: every bill in one list and one New bill form; Payments: money in, record a payment, class collections; Pay staff & vendors) and Settings", access: "everyone" },
  paygira_autopay: { label: "Automatic payments: in PayGira › Settings a school offers (or asks every family for) automatic payments; a parent turns them on with a saved card on their Finance page and each bill is paid on its due date, with a receipt; the Overview lists any that didn't go through and the student ledger marks who pays automatically", access: "everyone" },
  paygira_shared_bills: { label: "Shared bills: in the student ledger a child's bills can be shared between parents by percentage, or one bill given to one parent; each parent sees and pays only their part, and each payment records who made it", access: "everyone" },
  finance_discounts: { label: "Sibling and staff discounts: PayGira › Settings › Discounts takes an amount or a percentage off a bill for later children of the same parent (oldest first), for parents who work at the school and for chosen students; applied when a bill is made for its students, shown on New bill, the ledger, the parent's page and the invoice", access: "everyone" },
  paygira_agreements: { label: "Yearly agreements: PayGira › Bills › Yearly agreements sets the year's fees per child or per family, a sibling discount and the ways to pay (in full, 2, 4 or monthly payments); each family reviews its own total in Requests and on the Finance page, chooses how to pay and signs, and signing makes the bills", access: "everyone" },
  public_forms: { label: "Public forms: the Custom editor can make a form that lives on the school website (a Contact us style button on the site, a page of its own for visitors, answers read in the Custom editor, kept safe from spam)", access: "everyone" },
  form_payments: { label: "Payments on forms: the Custom editor gets a Payment field (a fixed price, or a price per choice times a quantity) for parent and student forms, and the section option Take payment (add to the child's bills, or pay now), which makes one PayGira bill per family answer", access: "everyone" },
  report_history_rb: { label: "Report card history in Report Builder: every report card and transcript printed, posted or sent, one row per student and event (the same events as Reports › Terminal reports › History), with a per-class delivery summary and links between the two", access: "everyone" },
  paygira_refunds: { label: "Refunds and returned payments: PayGira › Payments and a student's panel can refund a payment (all or part, through Stripe for online payments, a recorded reversal for cash, checks and transfers), and a bank debit sent back or a dispute opened after it was counted, or a refund made in Stripe's own dashboard, puts the bill back to owing, with the family and the school told", access: "everyone" },
  finance_bill_options: { label: "More ways to make a bill (PayGira › Bills › New bill): a kind (Tuition, Lunch, Trip, Books, Uniform, Other or the school's own), several items on one bill, a different amount for some students, a late fee as an amount or a percent (added once by a daily job, stated on the invoice) and a plan fee on installments", access: "everyone" },
  paygira_installment_requests: { label: "Installments after a bill exists: a family asks to pay what it owes in installments (when the school allows it in PayGira › Settings), the school approves, edits or declines with a note (or starts a plan itself), a plan fee is shown to the family before it accepts, and approving turns the unpaid bills into an installment plan", access: "everyone" },
  due_markers: { label: "Deadlines: one small flag marker, \"Due 3:00 PM\", on everything with a deadline in the Agenda pages and the staff, parent and student calendars (tests closing, agenda to-dos with an optional Due time, lesson plan homework, forms with a deadline, graded discussions closing, a parent's own bills), a Due soon count and filter in the Agenda header, overdue to-dos kept in view until ticked, and a Deadlines layer on the calendars", access: "everyone" },
  activity_tray: { label: "Activity tray: a small panel at the bottom left of every signed-in page that shows uploads, downloads and long background jobs (a report-card send) with progress and plain errors, collapsible, kept while people move between pages; a form with a big file is sent in the background so the page isn't held, and file links download with progress", access: "everyone" },
  class_agenda: { label: "Class agenda: Class Tools › Agenda & schedule gets a Schedule | Agenda switch; the agenda is one class a week at a time, one card per day (agenda items teachers write as a to-do or a note, tests closing, lessons, events and activities, days off, class birthdays, their own tasks), with a filter, CSV download and print; Class settings › Share with gains an Agenda row; parents read a child's agenda and students tick their own to-dos off", access: "everyone" },
  form_flows: { label: "Form approvals: a Custom editor form (filled in by staff, a parent or a student) can have up to five steps after it is sent, each asking someone to approve it, to acknowledge it, or just telling them (a person, a role, the main teacher, the person who filled it in, the student or the student's parents); the person answers in a small pop-up from their bell, email, Requests or Forms page, a decline stops it and tells whoever filled it in, each answer shows its trail and a Status column in the CSV, and a step waiting three days sends one reminder", access: "everyone" },
  class_placements: { label: "Class history: moving a pupil to another class in the middle of a term asks for the day it takes effect and a reason, the student page lists the school year's classes with dates, and Report Builder's Enrollment report gains Entered class, Left class and Reason (the history itself is always recorded)", access: "everyone" },
  class_discussions: { label: "Class discussions: a teacher opens a discussion board in a class (Class settings › Discussions, off until turned on) and invites the whole class or chosen students and colleagues; they post text, pictures and files, teachers hide posts, close and reopen a discussion, and mute or remove a member; students see only discussions they are invited to, and parents can read their child's when the class shares Discussions with them", access: "everyone" },
  discussion_grading: { label: "Graded discussions: a class discussion can be a gradebook assessment (a subject, out of, how many posts and replies, and their share); the server counts each student's posts and replies and suggests a score, and the teacher grades on a marking screen opened from Gradebook › Review Assessment; grades wait for the teacher's tick like every score", access: "everyone" },
  school_trends: { label: "School stats over the years: Reports › School stats gains an Over the years view that compares school years side by side (students enrolled by year and grade level, attendance by month and class, average score and pass rate, students per staff member, and with PayGira Overview billed and collected by month and overdue balances by age), each chart with a CSV download, kept from small nightly totals; Mira can answer how a figure changed over the years", access: "everyone" },
  unified_create: { label: "One Create pop-up: the dashboard and the calendar open the same Create window with Event, Announcement, Activity and Task tabs (only the ones the person may use, the last one remembered). Activity is for one or more classes, or the whole school, and appears on the calendar at once; a family with children in several of the chosen classes gets one notice and one reminder. Fewer fields on every tab, the class Agenda's Add an activity and Management's activity list open the same form", access: "everyone" },
  shared_test_warning: { label: "Shared test warning: a test made for several classes or subjects asks first before it is edited, locked or deleted (\"This test is shared by 14 classes and 21 subjects\", with the classes named, Change all or Only this class, a teacher choosing only their own), the server refuses such a change without the confirmation, and Modify assessment says at the top that the test is shared", access: "everyone" },
  simple_new_test: { label: "A simpler Add new test form: one Out of field (the scaled value follows it), a calendar date with an optional time instead of the date-and-time spinners, and the classes as chips with a search that offers a teacher only the classes they teach", access: "everyone" },
  question_set_complete: { label: "Question sets named with their subject (Mathematics - Quiz 1) in lists, headers and pickers, and Approved meaning complete: approval is refused while a question has no answer or no points (with the list of what is missing), a set approved earlier that is incomplete shows as Needs attention, and a saved set that is incomplete is not approved on its own", access: "everyone" },
  lesson_notes: { label: "Lesson plans: teachers write a note for a class and day (subject, topic, objectives, what was taught, homework, files) as a draft or posted to the class Agenda, from a Lesson plans button in the Agenda header; Class settings gains an Inspect lesson plans switch (off until management turns it on) and a Lesson plans row in Share with (off for parents and students); Management Tools gains a Lesson plans panel for people holding Inspect Lesson Plans, who review posted notes of inspected classes (Reviewed or Needs changes, with a comment the teacher sees)", access: "everyone" },
  frozen_report_cards: { label: "Frozen report cards: when a report card is posted, the numbers it printed (each subject's scores, percentage, grade and position, the overall, the class position and the promotion) are kept, and opening that card again shows them, not a fresh calculation, until staff post it again; a short note says when scores have changed since (the \"live numbers\" link shows them)", access: "everyone" },
  promotion_rules_copy: { label: "Report Settings says plainly which classes have no promotion rule in the class list (\"No rule yet\", or \"Choose the next class\" when only a cut-off is set). Also use for other classes in the header of Promotion, Grade scale and What prints is available to everyone and is not part of this switch", access: "everyone" },
  assessment_scope_warning: { label: "New assessment: a test for more than one class says how many classes and subjects it goes to (editing it later edits it everywhere), and a test for every class asks once before it is saved", access: "everyone" },
  transport_carpools: { label: "School carpools: parents start and join a carpool for their children (weekly plan, who drives each day, substitutes, On my way / Arrived), see it on a map with navigation links, and the class list, pickup list, student portal and Transportation > Carpools show who rides with whom today. The school chooses Off, Families organise, or School approves each carpool", access: "everyone" },
  class_transport_tabs: { label: "The class Transportation tab has two tabs, School bus and Carpool, each listing the students of the class who use that way to school and home (bus, route, stop and times, today's riding state; carpool, driver and status), with a quiet list of those who don't, instead of the single page of routes, map and carpool rides", access: "everyone" },
  subject_descriptions: { label: "Subject and course descriptions: the school explains what a subject is and what it requires with a small rich text editor (Management › Classes & subjects, Add subject), and a little info icon beside the subject name opens it wherever subjects are listed (Add and Edit student, online admission, admissions review, the classroom and gradebook, parent and student portals, the who-takes-it prompt)", access: "everyone" },
  advanced_enrolment: { label: "Advanced enrolment: Add student, the student import and the online admission form get an optional Advanced part that sets a new student up in what the school has switched on (a bus route and stop, a student portal invitation; the family can ask for these on the online application, and staff confirm them when they approve it)", access: "everyone" },
};

const ACCESS =new Set(["off", "selected", "everyone"]);
const REFRESH_MS = Number(process.env.SHARD_CACHE_MS || 30000);

let saved = new Map();
let sandbox = { schools: new Set(), hubs: new Set() };
let loading = null;

function refresh() {
  if (!loading) {
    const control = registry.controlDb();
    loading = Promise.all([
      control.query(`
        SELECT a.feature_key, a.access, a.organization_ids, a.hub_ids,
               ARRAY(SELECT s.organization_id FROM shard_schools s WHERE s.hub_id = ANY(a.hub_ids) OR s.shard_id = ANY(a.shard_ids)) AS reached_schools,
               ARRAY(SELECT h.hub_id FROM shard_hubs h WHERE h.shard_id = ANY(a.shard_ids)) AS reached_hubs
          FROM shard_feature_access a`)
        .then(({ rows }) => {
          saved = new Map(rows.map((row) => [row.feature_key, {
            access: row.access,
            schools: new Set([...row.organization_ids, ...row.reached_schools].map(Number)),
            hubs: new Set([...row.hub_ids, ...row.reached_hubs].map(Number)),
          }]));
        }),
      control.query(`
        SELECT d.organization_id, NULL::int AS hub_id FROM shard_schools d JOIN shards s ON s.shard_id = d.shard_id WHERE s.environment = 'sandbox'
        UNION ALL
        SELECT NULL, h.hub_id FROM shard_hubs h JOIN shards s ON s.shard_id = h.shard_id WHERE s.environment = 'sandbox'`)
        .then(({ rows }) => {
          sandbox = {
            schools: new Set(rows.filter((row) => row.organization_id).map((row) => Number(row.organization_id))),
            hubs: new Set(rows.filter((row) => row.hub_id).map((row) => Number(row.hub_id))),
          };
        }),
    ])
      .catch(() => {}) // Keeps the last known answer. Before the migration: the defaults.
      .finally(() => { loading = null; });
  }
  return loading;
}

// Kept fresh on a timer, so a server that has been quiet never answers from an old copy.
let timer = null;
function keepFresh() {
  if (timer) return;
  refresh();
  timer = setInterval(refresh, REFRESH_MS);
  timer.unref();
}

function isOn(key, { organizationId = null, hubId = null } = {}) {
  keepFresh();
  const entry = saved.get(key);
  const access = entry?.access || FEATURES[key]?.access || "everyone";
  if (access === "everyone") return true;
  if (access === "off") return false;
  if (sandbox.schools.has(Number(organizationId)) || sandbox.hubs.has(Number(hubId))) return true;
  if (!entry) return false;
  return entry.schools.has(Number(organizationId)) || entry.hubs.has(Number(hubId));
}

async function featureList() {
  const control = registry.controlDb();
  const [access, schools, hubs, shards] = await Promise.all([
    control.query("SELECT * FROM shard_feature_access").then(({ rows }) => rows).catch(() => []),
    control.query("SELECT d.organization_id, d.name, d.hub_id, s.name AS shard FROM shard_schools d JOIN shards s ON s.shard_id = d.shard_id ORDER BY LOWER(d.name)").then(({ rows }) => rows).catch(() => []),
    control.query("SELECT d.hub_id, d.name, s.name AS shard FROM shard_hubs d JOIN shards s ON s.shard_id = d.shard_id ORDER BY LOWER(d.name)").then(({ rows }) => rows).catch(() => []),
    registry.listShards({ fresh: true }),
  ]);
  const onSandbox = (row) => shards.some((shard) => shard.name === row.shard && shard.environment === "sandbox");
  const byKey = new Map(access.map((row) => [row.feature_key, row]));
  return {
    schools: schools.map((row) => ({ ...row, sandbox: onSandbox(row) })),
    hubs: hubs.map((row) => ({ ...row, sandbox: onSandbox(row) })),
    shards: shards.filter((shard) => shard.status === "active" && shard.environment !== "sandbox"),
    sandboxName: shards.find((shard) => shard.environment === "sandbox")?.name || null,
    features: Object.entries(FEATURES).map(([key, feature]) => ({
      key,
      label: feature.label,
      access: byKey.get(key)?.access || feature.access,
      organizationIds: byKey.get(key)?.organization_ids || [],
      hubIds: byKey.get(key)?.hub_ids || [],
      shardIds: byKey.get(key)?.shard_ids || [],
    })),
  };
}

const toIds = (value) => [...new Set([].concat(value || []).map(Number))].filter((id) => Number.isInteger(id) && id > 0);

async function saveFeature(key, { access, organizationIds, hubIds, shardIds }, actor) {
  if (!Object.hasOwn(FEATURES, key)) throw new Error("That feature doesn't exist.");
  if (!ACCESS.has(access)) throw new Error("Choose who sees it.");
  await registry.controlDb().query(
    `INSERT INTO shard_feature_access (feature_key, access, organization_ids, hub_ids, shard_ids, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (feature_key) DO UPDATE SET access = EXCLUDED.access, organization_ids = EXCLUDED.organization_ids,
       hub_ids = EXCLUDED.hub_ids, shard_ids = EXCLUDED.shard_ids, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, access, toIds(organizationIds), toIds(hubIds), toIds(shardIds), actor]
  );
  await refresh();
}

module.exports = { FEATURES, isOn, featureList, saveFeature, refresh, keepFresh };
