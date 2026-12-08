"use strict";

// Calendar, events & activities: events and announcements, activities, the staff calendar and tasks,
// and calendar sync.
const link = (slug, text) => `<a href="/legal/user-documentation/${slug}">${text}</a>`;
const TOPIC = "Calendar, events & activities";
const EVENTS_MENU = "<strong>Management › Events, announcements &amp; activities</strong>";

module.exports = [
  {
    slug: "events-announcements-notifications",
    title: "Post events and announcements",
    topic: TOPIC,
    order: 1,
    summary: "Post school events and announcements for staff, families or your website, email everyone if you like, and manage them all in one Management panel.",
    tags: ["events", "announcements", "school calendar", "notify parents", "news", "visibility", "internal only", "website events", "snow day"],
    featured: true,
    who: "Managers, and staff given <strong>Publish Events &amp; Announcements</strong> with its <strong>Events</strong> or <strong>Announcements</strong> follow-up.",
    intro: "Events (an open house, picture day, a concert) go on the school calendar. Announcements (a reminder, a schedule change) show on dashboards and in the parent portal. Both are managed in one Management panel.",
    sections: [
      {
        title: "Open the panel",
        steps: [
          ["Go to " + EVENTS_MENU + "."],
          ["Three tabs: <strong>Events</strong>, <strong>Activities</strong> and <strong>Announcements</strong>. Each shows how many there are this term.", "cal-events-panel.webp", "The Events tab: New Event on the left, this term's events on the right."],
        ],
        tip: "The dashboard's Events card has a <strong>Manage</strong> link that opens this same panel.",
      },
      {
        title: "Post an event",
        steps: [
          "On the <strong>Events</strong> tab, under <strong>New Event</strong>, type the <strong>Event Name</strong>, pick the <strong>Event Date</strong> and describe it in <strong>Event Details</strong>.",
          ["Choose its <strong>Visibility</strong>."],
          ["Check <strong>Notify everyone by email</strong> to email all staff and parents."],
          "Select <strong>Save Event</strong>. It appears under <strong>Current Term Events</strong>.",
        ],
        table: [
          ["Visibility", "Who sees it"],
          ["<strong>Internal Only</strong>", "Staff and families, inside Managira."],
          ["<strong>External Only</strong>", "Your public school website only. Shown when your school has a website."],
          ["<strong>Both</strong>", "Inside Managira and on your website. Shown when your school has a website."],
        ],
        example: "<em>Fall Concert</em>, December 10: <em>The 6th to 8th grade bands and choir perform at 6:30 PM in the gymnasium. Doors open at 6:00 PM.</em> Visibility <strong>Both</strong>.",
      },
      {
        title: "Change or remove an event",
        steps: [
          ["Select an event in the list to open it. Change anything, then save, or delete it."],
        ],
      },
      {
        title: "Post an announcement",
        steps: [
          ["Open the <strong>Announcements</strong> tab.", "cal-announcements.webp", "New Announcement, and this term's announcements."],
          ["Write the <strong>Announcement Message</strong>, choose <strong>Visibility</strong>, and check <strong>Notify everyone by email</strong> if you want an email too."],
          "Select <strong>Post Announcement</strong>. It shows on dashboards and in the parent portal straight away.",
        ],
        example: "<em>Picture Day is Thursday, December 3. Students should wear their school uniform. Retake day is in January.</em> Visibility <strong>Both</strong>, with an email.",
      },
      {
        title: "Other places to post",
        list: [
          "<strong>Dashboard › Create</strong> (or <strong>New task</strong>) opens a window with tabs for an <strong>Event</strong>, an <strong>Announcement</strong>, an <strong>Activity</strong> and a <strong>Task</strong>. You see only the tabs you may use, and it opens on the one you used last.",
          "<strong>Calendar › Create</strong> opens the same window. See " + link("staff-calendar-and-tasks", "Your calendar and tasks") + ".",
        ],
        image: "cal-task-dialog.webp",
        caption: "New task on the dashboard, with tabs for an event, an announcement, a task and an activity.",
      },
    ],
    faq: [
      ["Who gets the email?", "Every staff member and parent with an email address, sent with your school's name. People can turn off optional emails in their notification settings. See " + link("email-notifications-reference", "Emails Managira sends") + "."],
      ["Why don't I see External Only or Both?", "Those choices appear only when your school has a website. Without one, every event and announcement is Internal Only."],
      ["Why can't I see the Events tab?", "Your account needs <strong>Publish Events &amp; Announcements</strong> with its <strong>Events</strong> follow-up. Announcements needs its own follow-up. Ask a manager."],
    ],
    related: ["activities", "staff-calendar-and-tasks", "school-website", "email-notifications-reference"],
  },

  {
    slug: "activities",
    title: "Add activities for the school, a class or one student",
    topic: TOPIC,
    order: 2,
    summary: "Add field trips, clubs and appointments for the whole school, a class or one student. Families see them in their portal, with an optional reminder.",
    tags: ["activities", "field trip", "clubs", "class activities", "reminder email", "family calendar", "appointment"],
    featured: true,
    who: "Teachers for their own classes and students. Managers and anyone with <strong>Publish Events &amp; Announcements</strong> for the whole school.",
    intro: "An activity is something students take part in: a field trip, a club meeting, a game, a tutoring session. Add it for the whole school, one class, or one student, and the right families see it, and only them.",
    sections: [
      {
        title: "Where to find activities",
        steps: [
          ["For the school, go to " + EVENTS_MENU + " and open the <strong>Activities</strong> tab.", "cal-activities-tab.webp", "Everything coming up, with Past activities folded below."],
          ["A teacher opens the class, then <strong>Activities</strong> in Class Tools."],
        ],
      },
      {
        title: "Add an activity",
        steps: [
          "Select <strong>Add activity</strong>.",
          ["Fill in the window."],
          "Type a <strong>Title</strong>. Under <strong>For</strong>, choose <strong>Whole school</strong> or one or more classes. Type to search, and select a class to add it.",
          "Pick the <strong>Date</strong> (and <strong>Until</strong> for more than one day), untick <strong>All day</strong> to add <strong>From</strong> and <strong>To</strong> times, and add the <strong>Place</strong> and a short <strong>Note</strong> for families.",
          "Under <strong>More options</strong>, check <strong>Remind families by email the day before</strong> if you want one sent. After choosing one class you can also pick <strong>Only one student</strong>.",
          "Select <strong>Save</strong>. The activity is on the calendar straight away, and families are notified once, even with children in more than one of the classes.",
        ],
        example: "<em>Field trip to the Science Museum</em>, December 8, 9:00 AM to 2:30 PM, Riverside Science Museum, for <strong>6th Grade</strong>: <em>Students bring a packed lunch and wear their school T-shirt. Buses leave at 8:45 AM.</em> With a reminder.",
      },
      {
        title: "Who sees it",
        table: [
          ["Activity for", "Who sees it"],
          ["Whole school", "Every family and student, and all staff."],
          ["A class", "That class's students and their parents, and the class's teachers."],
          ["One student", "Only that student and their parents, and the student's teachers."],
        ],
        note: "Families see activities in the <strong>Activities</strong> menu of their portal and on their calendar. Reminder emails come from <strong>reminders@managira.com</strong>, once, the day before.",
      },
      {
        title: "One activity for several classes",
        text: "Choose as many classes as you need (up to 30) in one save. On the calendar and in the Activities tab it is one activity that names its classes. Changing or deleting it changes every class at once. A teacher can choose only their own classes, and can't change an activity that also covers someone else's class.",
      },
    ],
    faq: [
      ["What is the difference between an event and an activity?", "Events are school-wide dates on everyone's calendar. Activities are for the students taking part (the school, a class or one student), with an optional reminder to their families."],
      ["Can I change an activity after posting it?", "Yes. Open it from the list and edit it. If you change the date, families get a new reminder for the new date."],
      ["Why can't a teacher add one for the whole school?", "The whole school needs <strong>Publish Events &amp; Announcements</strong>. Teachers can add activities for their own classes and students."],
    ],
    related: ["events-announcements-notifications", "calendar-sync-google-outlook-apple", "parent-portal", "class-page"],
  },

  {
    slug: "staff-calendar-and-tasks",
    title: "Your calendar and tasks",
    topic: TOPIC,
    order: 3,
    summary: "See school events, your classes, birthdays, personal events and tasks in one calendar, assign tasks to colleagues, and share your calendar.",
    tags: ["calendar", "tasks", "assign task", "mentions", "personal events", "birthdays", "agenda", "share calendar", "timetable"],
    who: "All staff. Posting school events needs <strong>Publish Events &amp; Announcements</strong> with its <strong>Events</strong> follow-up, and announcements its <strong>Announcements</strong> follow-up.",
    intro: "The calendar shows everything that applies to you in one place: school events, your classes, tasks, birthdays and your own events.",
    sections: [
      {
        title: "Open the calendar",
        steps: [
          ["Open the menu and choose <strong>Calendar</strong>.", "cal-page.webp", "The calendar, in Month view."],
          ["Switch between <strong>Month</strong>, <strong>Week</strong>, <strong>Day</strong> and <strong>Agenda</strong>. <strong>Today</strong> jumps back to now, and the arrows move forward or back."],
          ["<strong>Coming up</strong>, on the left, lists what is next."],
        ],
      },
      {
        title: "Show or hide layers",
        steps: [
          ["Select <strong>Show</strong> above the calendar, then check or uncheck a layer. <strong>All</strong> and <strong>Clear</strong> set every layer at once.", "cal-show-zoom.webp", "Show: the layers you can switch on or off, with a count for each."],
        ],
        list: [
          "<strong>School events</strong>: events you can see.",
          "<strong>Activities</strong>: activities for the school and your classes. Select one to see its date, place, classes and note, and <strong>Edit</strong> if it is yours to change.",
          "<strong>My events</strong>: events only you (and anyone you tag) see.",
          "<strong>My tasks</strong>: tasks assigned to you or by you.",
          "<strong>Class lessons</strong>: your classes' timetable and bus runs. Switch it off when the lessons crowd the month.",
          "<strong>Tests and deadlines</strong>: tests that are closing, to-dos with a due time, lesson plan homework, forms and graded discussions with a deadline, each marked <em>Due</em>.",
          "<strong>Birthdays</strong>: students in your classes and staff. Managers and supervisors see every class.",
        ],
        note: "Bus runs appear only while transportation is on. Birthdays are names only, never ages.",
      },
      {
        title: "Create an event, announcement or task",
        steps: [
          ["Select <strong>Create</strong>, or click a day."],
          ["Choose the <strong>Event</strong>, <strong>Announcement</strong>, <strong>Activity</strong> or <strong>Task</strong> tab and fill it in.", "cal-create.webp", "Create: an event with its date, place and who sees it."],
          "For an event, <strong>Who sees it</strong> is <strong>Staff only</strong>, <strong>Staff, parents and website</strong> (or <strong>Staff and parents</strong> without a website), <strong>Website only</strong>, or <strong>Only me</strong>. Staff without the Events permission see <strong>My event</strong>, which stays on their own calendar.",
          "Under <strong>More options</strong>, add a note, a colour, or <strong>Tag staff</strong> to put the event on colleagues' calendars. They get a notification.",
          ["For an announcement, write it and choose <strong>Who sees it</strong>.", "cal-create-announcement.webp", "Announcement: the words, and who sees it."],
          ["For an activity, choose <strong>Whole school</strong> or one or more classes under <strong>For</strong>. A family with children in several of the classes gets one notice. See " + link("activities", "Add activities") + ".", "cal-create-activity.webp", "Activity: a title, who it is for, the day and an optional note."],
          "Select <strong>Save</strong>.",
        ],
      },
      {
        title: "Assign a task",
        steps: [
          ["Select <strong>New task</strong> on the dashboard's Activity &amp; announcements card, or the <strong>Task</strong> tab in Create.", "cal-task-dialog.webp", "Task: a title, details, who it is for, a due date and a priority."],
          "Write what needs doing. Under <strong>Assign to</strong>, search for a colleague. You can also type <strong>@</strong> and their name in the details.",
          "Set a <strong>Due date</strong>, a <strong>Time</strong> and a <strong>Priority</strong> (<strong>Low</strong>, <strong>Normal</strong> or <strong>High</strong>), then select <strong>Save</strong>.",
          "Each person assigned gets a notification and an email. You see who has finished on your dashboard's <strong>For you</strong> tab, where you can also comment on the task.",
        ],
        example: "<em>Send the 6th Grade science results to families</em>, assigned to a colleague, due Friday at 3:00 PM, priority <strong>High</strong>.",
      },
      {
        title: "The agenda inside a class",
        images: [["agenda-teacher-week.webp", "Agenda: one card for each school day. A flag marks what is due, and \"1 due soon\" counts what is close."], ["agenda-add-menu.webp", "Add: a to-do, a note, an activity or a lesson plan."], ["agenda-add-dialog-zoom.webp", "A to-do with a day, who it is for, an optional due time and a short note."], ["agenda-filter.webp", "Show: choose agenda items, lesson plans, homework, tests, schedule, events and subjects."]],
        text: "Where your school has the class Agenda, <strong>Class Tools</strong> has one item, <strong>Agenda &amp; schedule</strong>, with a <strong>Schedule | Agenda</strong> switch at the top. <strong>Schedule</strong> is the class timetable as it always was. <strong>Agenda</strong> is this class a week at a time, one card for each school day, built from what you already plan: you don't type it twice. Each card lists the lesson plans, to-dos, tests and events first, then a short <strong>Schedule</strong> of that day's periods (the first four, with <strong>Show more</strong> for the rest). Untick <strong>Schedule</strong> in the filter to hide it. Managira remembers which side you last chose, and older links to the class calendar open the agenda.",
        steps: [
          "Open a class, choose <strong>Agenda &amp; schedule</strong> in Class Tools, then <strong>Agenda</strong>. The arrows move a week back or forward and <strong>Today</strong> returns to this week. Saturday and Sunday show only when something is on them.",
          "A to-do has a tick box and anything else a dot. Tick one of your own to-dos or tasks off for yourself. For a lesson plan's homework the tick box is the students' (and shows <strong>3 of 24 done</strong>), so yours is grayed.",
          "The filter button chooses what to show: agenda items, lesson plans, homework, tests, lessons, events, holidays, birthdays and your tasks, and a subject. The download button saves the week as a CSV file and the print button prints a clean one-page copy.",
          "Select a lesson plan, its homework or a test to open it: a lesson plan opens read only, and a test opens its subject in the Gradebook.",
          "For a quick extra, select <strong>Add</strong> on a day. Give it a <strong>Title</strong>, a <strong>Day</strong> and, if you like, a short <strong>Note</strong> (start lines with a dash for a short list). Choose <strong>To do</strong> (a tick box) or <strong>Note</strong> (a dot). <strong>Applies to</strong> is the whole class or the subjects you choose, and <strong>Also add to</strong> copies a whole-class item to other classes you lead. Select the pencil on an item you wrote to change or delete it. Managers can change any item.",
        ],
        list: [
          "<strong>Lesson plans</strong> you or colleagues have <em>posted</em> (see Lesson plans): a one-day lesson plan on its day, a week or range lesson plan on each school day. A lesson plan's <strong>Homework</strong> line is also a to-do, on the lesson plan's day, or on the last school day of a week or range.",
          "<strong>Tests and work</strong>: this class's assessments, on the day they close. A teacher of some subjects sees those subjects' tests.",
          "<strong>Agenda items</strong> that teachers write by hand.",
          "<strong>Lessons</strong> from the class timetable, never on a day the school is closed.",
          "<strong>Events</strong>: school events (not website-only ones) and activities for this class or the whole school, with the time and place. <strong>Add &rsaquo; Add an activity</strong> opens the Activities form.",
          "<strong>Holidays</strong>: school closures, public holidays, and the day each term begins and ends.",
          "<strong>Birthdays</strong>: this class's students, for managers and supervisors and for teachers assigned to the class. Names only, never ages.",
          "<strong>My tasks</strong>: your own tasks. Nobody else's appear here.",
        ],
        note: "A teacher opens a class's agenda only for classes they teach. Drivers, parents and students don't see this staff view. <strong>Class settings &rsaquo; Share with</strong> decides what families see. <strong>Agenda</strong> shares the agenda items, online tests, events, the timetable and holidays. <strong>Lesson plans</strong> shares a lesson plan's line and its homework, and only when the lesson plan itself is marked for parents or students and its <em>visible from</em> day has come. Families never see staff-only events, birthdays, tasks or the body of a lesson plan.",
      },
      {
        title: "Deadlines",
        text: "Where your school has deadlines turned on, everything with a deadline has the same small flag, <strong>Due 3:00 PM</strong>, on the Agenda and on the calendars. It is quiet gray, amber when it is due today and red when it is overdue. Each deadline is on its own day and opens what it belongs to.",
        list: [
          "<strong>Tests and work</strong>: the <em>Due date</em> you set on Create test.",
          "<strong>To-dos</strong>: the day, and a <strong>Due time</strong> if you add one in the Add pop-up (leave it empty for the end of the day).",
          "<strong>Homework</strong> on a lesson plan, on the lesson plan's day.",
          "<strong>Forms</strong> with a deadline, for the families that still have to fill them in. You see the form on its day for your classes.",
          "<strong>Graded discussions</strong> close at their <em>Counts until</em> time (<strong>Closes 4:00 PM</strong>).",
          "<strong>Bills</strong> (parents only): a bill's due day, for your own children's bills and only what is still owed.",
        ],
        steps: [
          "On the Agenda, a day lists what has a deadline first, by time. A to-do you haven't ticked stays on <strong>Overdue</strong> until you tick it. <strong>3 due soon</strong> in the header counts what is overdue or due in the next two days. Select it to show only deadlines.",
          "On a calendar, deadlines have a small <strong>Due</strong> tag. <strong>Show</strong> opens a short list of what the calendar draws, each with its colour, with <strong>All</strong> and <strong>Clear</strong>. Your choice is remembered on this device.",
        ],
        note: "Families only see deadlines they could already see: their own children's, shared with them, and their own bills. Private calendar links and Google or Outlook sync carry the same events as before.",
      },
      {
        title: "The agenda on parents' and students' calendars",
        text: "Parents and students already have a calendar. The class's agenda items, lesson plan lines and homework to-dos appear on it too, as <strong>Agenda</strong>, and tests stay where they were, with the other deadlines, so nothing shows twice. A parent with several children sees a line that is the same for all of them once, and its card has a button for each child. Select an item for a small card: a to-do has <strong>Mark done</strong>. A student ticks their own, and a parent may tick one for their own child. The teacher's count includes both, and only the person who ticked a to-do can undo it.",
      },
      {
        title: "Share your calendar",
        steps: [
          ["Select <strong>Share</strong>, add your colleagues and select <strong>Save</strong>."],
        ],
        note: "Sharing shows your personal events and tasks to the people you add. Everyone sees school events anyway.",
      },
      {
        title: "Mira and your calendar",
        text: "Mira, Managira's assistant, can read your calendar, find a free time and add a meeting to your own calendar when you ask.",
      },
    ],
    faq: [
      ["Why can't I see the School events layer's Create option?", "Posting a school event needs <strong>Publish Events &amp; Announcements</strong>. Without it you can add personal events and tasks."],
      ["Where are announcements on the calendar?", "Announcements aren't on the calendar. They show on dashboards and in the parent portal."],
    ],
    related: ["calendar-sync-google-outlook-apple", "events-announcements-notifications", "activities"],
  },

  {
    slug: "calendar-sync-google-outlook-apple",
    title: "Sync your calendar with Google, Outlook or Apple",
    topic: TOPIC,
    order: 4,
    summary: "Staff send their Managira calendar to Google Calendar or Outlook in one step. Parents and students add their family calendar to their phone.",
    tags: ["calendar sync", "google calendar", "outlook", "apple calendar", "ical", "subscribe", "calendar not updating", "calendar not syncing", "reconnect", "disconnect"],
    who: "Staff, parents and students.",
    intro: "Managira can put your calendar on your phone and computer's calendar app, so you see school dates where you already look.",
    sections: [
      {
        title: "For staff: Google Calendar and Outlook",
        steps: [
          ["In <strong>Calendar</strong>, select <strong>Sync</strong>."],
          "In the Calendar sync window, select the button beside Google Calendar or Outlook, sign in with Google or Microsoft, and allow Managira to add its calendar.",
          "You return to Managira and the window says <strong>Connected</strong>, with your account.",
          "In Google Calendar or Outlook there is now a calendar named <strong>Managira · your school's name</strong>. It holds your school events, activities, personal events, tasks and, for the next 8 weeks, your classes, bus runs and birthdays.",
        ],
        list: [
          "It is one way. Managira adds only to its own calendar and never reads or changes your other events.",
          "Changes you make in Managira reach it within seconds, and everything else within 10 minutes, even when you aren't signed in.",
          "Select <strong>Disconnect</strong> to remove the calendar from your account. Nothing in Managira is deleted.",
          "If it says <strong>Reconnect needed</strong>, access expired or was removed. Select the button and sign in again.",
        ],
        note: "The Calendar sync window lists only the providers set up for your school's Managira, so you may see one or both. Google is asked only to create and fill the Managira calendar.",
      },
      {
        title: "For parents and students",
        steps: [
          "Open <strong>Calendar</strong> in the parent or student portal.",
          "Select <strong>Add to my calendar</strong> and choose <strong>Google Calendar</strong>, <strong>Outlook</strong>, <strong>Outlook.com</strong> or <strong>Apple Calendar</strong>.",
          ["Confirm in the calendar app. Classes, activities, school events and work closing dates appear on the phone and stay up to date.", "parent-calendar.webp", "The parent calendar: every child's classes, activities and school events."],
        ],
      },
      {
        title: "Check it works",
        steps: [
          "Staff: open <strong>Sync</strong> in Calendar. It says <strong>Connected</strong> with your account. In Google Calendar or Outlook, the <strong>Managira · your school</strong> calendar lists your school events.",
          "Parents and students: after <strong>Add to my calendar</strong>, the school's dates appear in your phone's calendar app.",
        ],
      },
      {
        title: "Turn it off",
        text: "Staff select <strong>Disconnect</strong> in the Sync window. Parents and students remove the calendar in their own calendar app. Nothing in Managira is deleted. Calendar sync is set up by each person, not on Management › Products & integrations.",
      },
    ],
    faq: [
      ["My calendar isn't updating.", "Open <strong>Sync</strong> in Managira: it should say it is up to date. In Google Calendar or Outlook, make sure the Managira calendar is checked in your list of calendars. If you deleted it, Managira makes it again with the next change."],
      ["It says Reconnect needed. What do I do?", "Your access expired, or you or your Google or Microsoft administrator removed it. Select the button again and sign in. Nothing is lost."],
      ["Can I share my calendar with a colleague?", "Yes, inside Managira. Select <strong>Share</strong> in Calendar. See " + link("staff-calendar-and-tasks", "Your calendar and tasks") + "."],
    ],
    related: ["staff-calendar-and-tasks", "activities", "parent-portal"],
  },
];
