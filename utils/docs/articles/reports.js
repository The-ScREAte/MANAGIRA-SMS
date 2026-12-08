"use strict";

// Reports & analytics: Terminal reports (report cards), Report settings, report templates, transcripts, GPA,
// merit sheets, Report builder, Gov/state reports and Organization stats.
// Pictures: ~/.managira-local-copy/tools/docshots/scripts/reports-*.js
const T = "Reports & analytics";
const link = (slug, title) => `<a href="/legal/user-documentation/${slug}">${title}</a>`;

module.exports = [
  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-card",
    title: "Generate, check and print report cards",
    topic: T,
    order: 1,
    summary: "Open a term, generate a class's report cards, add remarks, then print them or download them as one PDF.",
    tags: ["report cards", "terminal reports", "term report", "print report cards", "download report cards", "pdf", "progress report", "generate report", "quick actions", "save changes", "print report cards for the whole class", "how do I print report cards", "print a class's report cards"],
    featured: true,
    who: "Managers and supervisors, and staff given <strong>Terminal Reports</strong>. A teacher sees only their own classes.",
    intro: "A report card gathers one student's term: each subject's scores, grade and remark, attendance, comments and signatures. Generate a whole class at once, check it, then print it.",
    sections: [
      {
        title: "Open a term and a class",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Term reports</strong>, then <strong>Terminal reports</strong>.", "reports-terms.webp", "Reports, Term reports, Terminal reports."],
          ["Choose the term. The current school year is on top and past school years are listed below it."],
          ["Find the class and select <strong>Generate report</strong>. The button says <strong>Generating…</strong> until the report cards open.", "reports-classes.webp", "Every class in the term has its own Generate report button."],
        ],
        note: "A teacher sees only the classes they lead or teach. If the button is missing, the page says <strong>Report cards need Terminal Reports</strong>: ask a manager for that permission.",
        example: "Open Fall Semester, then <strong>Generate report</strong> beside <em>6th Grade</em> to see Audrey Diaz's report card and her classmates'.",
      },
      {
        title: "Check the report cards",
        text: "The page is one report card per student, one under the other. The school's name, address and logo come from your school's profile.",
        steps: [
          ["Scroll through the cards. Each shows the student's details, every subject with its scores, grade, position and remark, then attendance, remarks and the signature.", "reports-card.webp", "A class's report cards, with the toolbar on top."],
          ["Use <strong>Search student…</strong> to jump to one student. Check <strong>Select All</strong>, or the small box at the top right of a card, to choose which cards the next action uses."],
        ],
        list: [
          "<strong>Quick Actions</strong>: Print Selected, Download PDF, Send Report and History (see below).",
          "<strong>Save Changes</strong>: saves remarks and any attendance you typed by hand.",
          "What each card shows is set in " + link("report-settings", "Report settings") + ". A class with its own template shows a small template tag by its name on the term page: select the tag to see the standard card instead. See " + link("report-card-templates", "Custom report card templates") + ".",
        ],
      },
      {
        title: "Add remarks",
        text: "Remarks (conduct, attitude, interest and the teacher's remark, plus any you add) are written on the card.",
        steps: [
          ["Beside a remark, select the round arrow to pick one of your school's ready-made remarks, or type your own in the line."],
          ["Select <strong>Save Changes</strong> at the top right. Do this before you print or send, so the remarks are on the copies."],
        ],
        tip: "Ready-made remarks are written once in " + link("report-remarks-and-signatures", "Report remarks and signatures") + ". Forms your school builds in the " + link("custom-editor", "Custom editor") + " can print on the card too.",
      },
      {
        title: "Print or download",
        steps: [
          ["Check the cards you want, or <strong>Select All</strong>, then open <strong>Quick Actions</strong>."],
          ["Choose <strong>Print Selected</strong> to print, or <strong>Download PDF</strong> for one PDF file. The button says it is working until the file is ready."],
        ],
        list: [
          "<strong>Send Report</strong> posts the cards to families and can tell them by email, text or WhatsApp: " + link("report-card-send-and-history", "Send report cards and see what was sent") + ".",
          "<strong>History</strong> opens everything sent for this class and term.",
          "<strong>Schedule Promotion</strong> appears only when promotion is turned on for the class: " + link("promote-students-and-manage-graduation", "Promotion") + ".",
        ],
      },
    ],
    faq: [
      ["A subject is missing from a report card.", "Check the student is enrolled in that subject this term, and that its assessments have scores."],
      ["The grades look wrong.", "Check the grade scale for the class in " + link("report-settings-grades-and-promotion", "Grades and promotion") + " and the assessment weights for the term."],
      ["Who can open the report cards in the parent and student portals?", "That is a class choice. See " + link("class-settings", "Class settings") + " (Share with)."],
      ["Where are merit sheets?", "In Report builder: " + link("merit-sheet", "Merit sheets") + "."],
    ],
    related: ["report-card-send-and-history", "report-settings", "report-remarks-and-signatures", "report-card-templates", "merit-sheet", "class-settings"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-card-send-and-history",
    title: "Send report cards to families and see what was sent",
    topic: T,
    order: 1.1,
    summary: "Post a class's report cards to the parent and student portals, tell families by email, text or WhatsApp, and check the history.",
    tags: ["send report cards", "email report cards", "post report cards", "publish report cards", "notify parents", "whatsapp report cards", "text report cards", "report card history", "resend", "email history"],
    who: "Staff given <strong>Terminal Reports</strong>. You confirm with your own password.",
    intro: "Sending does two things: it posts the report cards to the portals, and it tells families they are ready. Both happen from one window.",
    sections: [
      {
        title: "Send report cards",
        steps: [
          ["Open the class's report cards (" + link("report-card", "Generate report cards") + "), check the students, and open <strong>Actions</strong>. Choose <strong>Send report</strong>. (Print, Download PDF and Send report stay gray until a student is checked.)"],
          ["The window <strong>Send report</strong> opens and counts the guardians of the students you checked.", "reports-send.webp", "Send report, on the right."],
          ["Leave <strong>Parent + student portal</strong> checked to post the cards, so families open them in their portal. Uncheck it if you only want to send a message."],
          ["Under <strong>Notify via</strong> choose at least one way: <strong>Email</strong>, <strong>WhatsApp</strong> or <strong>Text message</strong>. Each box says how many of the guardians it will reach, for example <em>2 of 3 guardians have a mobile number</em>, and a line under the boxes adds it up. A way your school has not set up, or that nobody has a contact for, is gray and says why."],
          ["Read the <strong>Message</strong> and change it if you like. The words in double braces, such as the student's name and class, are filled in for each family."],
          ["Type your password under <strong>Password</strong>, then select <strong>Send</strong>. Confirm the question that follows."],
        ],
        note: "<strong>Send</strong> stays gray until you choose a way to notify and a family has a contact for it. Report cards go out from reports@managira.com with your school's name.",
      },
      {
        title: "Check or change who gets it",
        steps: [
          ["Select <strong>Edit contacts</strong> in the <strong>Email</strong> box. A list of the students and their parents' addresses opens.", "reports-send-email.webp", "Contacts, beside Email."],
          ["Edit an address, add one with the + button, or uncheck a person to skip them. A parent already sent this card shows <strong>Already sent</strong> and is unchecked. Select <strong>Done</strong>.", "reports-send-contacts.webp", "Email contacts for the students you checked."],
        ],
        tip: "WhatsApp and Text message have an <strong>Edit contacts</strong> list too. A text longer than one segment shows its length under the message.",
      },
      {
        title: "Cards made from a custom layout",
        steps: [
          ["If the class uses a custom layout (<strong>Report settings</strong>, then <strong>Report templates</strong>), the cards are made from it. Posting, downloading and sending work exactly as for the standard card: each student's card is saved as a PDF, the text or email carries the same short link, and a code can protect it."],
          ["The <strong>Send report</strong> window names the layout in use under its title. When many students are sent at once, one student whose card cannot be made is named in the answer and left out; everyone else is still sent."],
        ],
        tip: "Changed the layout or a score after posting? Post again before sending so families get the new card.",
      },
      {
        title: "Open without signing in, and protect the link with a code",
        steps: [
          ["Families open the report card from the link in the text, WhatsApp message or email. They do not sign in, and they do not need the parent portal. The link is short, so it fits in one text, and it works for 90 days."],
          ["To ask for a code first, switch on <strong>Protect with a code</strong> under <strong>Protect the link</strong> in the <strong>Send report</strong> window. Choose <strong>Make a code for me</strong>, or <strong>I will type one</strong> (4 to 6 digits)."],
          ["Choose whether the code goes in the message. With <strong>Include the code in the message</strong> checked, the message ends with the code. With it unchecked, the code is not sent: when you select <strong>Send</strong>, the window shows the code once, and you tell families another way, such as a note home."],
          ["A family who selects the link sees your school's name and a box for the code, then the report card opens in their phone's browser."],
        ],
        list: [
          "The window remembers your last choice for your school.",
          "Five wrong tries on a link make it wait 15 minutes. A right code keeps the report card open in that browser for 30 minutes.",
          "Managira keeps no copy of the code, so write it down before you close the window. To use a new code, send again.",
          "A link that is more than 90 days old shows <strong>This link has expired</strong>. Send the report card again to give the family a new one.",
        ],
        note: "Protecting a link changes only the links in this send. A message you sent earlier keeps working as it did.",
      },
      {
        title: "See what was sent",
        steps: [
          ["From the report cards, choose <strong>Quick Actions</strong> then <strong>History</strong>.", "reports-history.webp", "History for 6th Grade, Fall Semester."],
          ["The line on top counts what was <strong>sent</strong>, what <strong>needs attention</strong> and what is <strong>in progress</strong>."],
          ["Search for a student or parent, or choose a class, term, status or dates. <strong>More filters</strong> adds the type (report cards or transcripts), how it went out and a batch ID. Your choices are remembered on this device."],
        ],
        list: [
          "History opens as a panel over the report cards. A batch is one row, such as 18 students sent by text. <strong>Details</strong> opens each student's result and who it went to.",
          "A failed message shows why. <strong>Retry</strong> tries again; for a text or WhatsApp message it asks for your password first.",
          "<strong>Open PDF</strong> opens the report card that was sent. Printing a report card appears as <strong>Printed</strong>, not as a problem.",
          "The school's activity log also has one line for each print, post and send, with who did it and how many students.",
          "A teacher sees the history of their own classes only.",
          "<strong>Trace in Report Builder</strong> (top right, for staff with Report Builder) opens the same events as a report you can filter, sort, save and export: " + link("report-builder", "Report builder: build a report") + ". It starts on the class, term and batch you were looking at.",
        ],
      },
    ],
    faq: [
      ["Families didn't get the email.", "Open History and check the status. Check the address under Contacts, and ask the parent to look in spam."],
      ["Send is gray.", "Check at least one way under Notify via, and make sure a family has an address or number for it."],
      ["A parent says the code does not work.", "Check the digits with them, and check they opened the newest message. After five wrong tries the link waits 15 minutes. If the code is lost, send the report card again with a new code."],
      ["Do parents need the parent portal to see the report card?", "No. The link opens the report card in the browser, with or without a code."],
      ["Can I send a message without posting?", "Yes. Uncheck Parent + student portal, choose how to notify, and send."],
    ],
    related: ["report-card", "report-settings", "class-settings", "parent-grades-and-report-cards"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-settings",
    title: "Report settings: choose what appears on report cards",
    topic: T,
    order: 2,
    summary: "Choose a class, then decide which score columns, sections, attendance, lunch, remarks, subject scaling and fees appear on its report cards.",
    tags: ["report settings", "report card design", "score columns", "scaled score", "overall lunch", "lunch on report cards", "attendance on report card", "custom editor sections", "subject scaling", "assessment weights", "scale subjects", "same maximum", "billing table", "fees on report card", "show fees", "grade key", "report card sections", "report card remarks", "where are report card remarks set up", "remark types", "advanced options", "find a class"],
    who: "Managers, and staff given <strong>Report Settings</strong>. A new teacher's default permissions leave it out.",
    intro: "Report settings opens as five closed sections, each with a one-line summary on its header. Open the one you need. The page remembers which were open for as long as the tab stays open. This guide covers <strong>Grading &amp; promotion by class</strong> and its <strong>What prints on report cards</strong> part. The other sections have their own guides.",
    sections: [
      {
        title: "Open Report settings",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Term reports</strong>, then <strong>Report settings</strong>.", "reports-settings.webp", "Five sections, each closed, with a summary on its header."],
          ["Select a section's header to open it. Select it again to close it."],
        ],
        table: [
          ["Section", "What it holds", "Guide"],
          ["Grading &amp; promotion by class", "One class at a time: Promotion, Grade scale, What prints on report cards, GPA weights &amp; credits", "This guide, " + link("report-settings-grades-and-promotion", "Grades and promotion") + " and " + link("gpa-honors-ap-and-credits", "Honors, AP and credits")],
          ["Report template", "Which class uses which custom layout", link("report-card-templates", "Custom report card templates")],
          ["Remarks", "Report remarks, ready-made remarks and remark types", link("report-remarks-and-signatures", "Report remarks and signatures")],
          ["Signatures", "Signatures for report cards and transcripts", link("report-remarks-and-signatures", "Report remarks and signatures")],
          ["Transcript design", "The look of every transcript", link("transcript-design", "Choose a transcript design")],
        ],
      },
      {
        title: "Pick a class",
        steps: [
          ["Open <strong>Grading &amp; promotion by class</strong>. Every class is listed on the left. <strong>Set</strong> means the class has promotion settings; <strong>Not set</strong> means it has none yet. With more than eight classes, a <strong>Find a class</strong> box appears above the list: type in it to narrow the list.", "reports-settings-class.webp", "Classes on the left, the chosen class on the right."],
          ["Select a class. Everything on the right is for that class. It has closed parts: <strong>Promotion</strong>, <strong>Grade scale</strong> and <strong>What prints on report cards</strong>, and <strong>GPA weights &amp; credits</strong> once GPA is on. Select a part's header to open it."],
          ["To reuse a part for other classes, select <strong>Also use for other classes</strong> in that part's header, check the classes (one that already has the part is tagged, and is changed only if you check it) and select <strong>Apply</strong>. It copies only that part: the cut-off for Promotion (each class keeps the class it moves up to), the grades for Grade scale, and the choices for What prints."],
        ],
        tip: "Set up one class completely and check its report card. Then copy the choices to the others with the <strong>Apply to all classes</strong> and <strong>Select classes</strong> options that appear beside the promotion and subject scaling choices.",
      },
      {
        title: "Choose what prints",
        steps: [
          ["Open <strong>What prints on report cards</strong>.", "reports-settings-prints.webp", "The part opens with its choices in groups."],
          ["Check the columns in <strong>Scores</strong>: <strong>Class score</strong>, <strong>Exam score</strong>, <strong>Other score</strong>, <strong>Total score</strong>, <strong>Scaled score</strong>, <strong>Subject %</strong>, <strong>Grade</strong>, <strong>Position</strong> and <strong>Subject remark</strong>. Class score, Exam score and Other score each print that category's own score, out of that category's own total weight. Switching one off only hides its column; the arrows beside each choose which of its assessments count, and an assessment you untick is left out of the subject score."],
          ["Check what you want in <strong>On the report card</strong>: promotion, attendance, overall lunch, remarks, the grade key, GPA and the school's forms are all in that one list."],
          ["Select <strong>Save</strong> at the bottom of the part. Check one student's card before you roll it out."],
        ],
        note: "<strong>Score every subject out of the same total</strong> sits under <strong>Scores</strong>, and <strong>Fees</strong> under <strong>Advanced</strong>, a closed line above <strong>Save</strong>. The same <strong>Save</strong> saves them.",
      },
      {
        title: "What each choice does",
        table: [
          ["Choice", "On the report card"],
          ["<strong>Promote students this term</strong> and <strong>Show promotion result</strong>", "Promote students this term decides who moves up with the class's promotion rules. <strong>Show promotion result</strong> appears once it is checked and prints the decision: promoted, repeated, or the class they move to. See " + link("promote-students-and-manage-graduation", "Promotion") + "."],
          ["<strong>Attendance</strong>", "Days present out of days school was open."],
          ["<strong>Overall lunch</strong>", "Lunch beside attendance, such as <em>42 of 58 days</em>, or a dash if lunch wasn't taken. Off until you check it."],
          ["<strong>Enter attendance by hand</strong> and <strong>School days</strong>", "Teachers type each student's days on the card, out of the school days you set (the box shows once it's checked), instead of using the attendance page."],
          ["<strong>Teacher's remarks</strong>, <strong>Conduct remarks</strong>, <strong>Attitude remarks</strong> and <strong>Interest remarks</strong>", "Which remark lines print. A remark type you added yourself has its own row."],
          ["<strong>Grade key</strong>", "The line explaining your grade scale."],
          ["<strong>Yes / No answers</strong>", "Results recorded as a choice, such as Yes / No or Pass / Fail."],
          ["<strong>GPA</strong>", "The term GPA. See " + link("gpa-on-report-cards-and-transcripts", "GPA") + "."],
          ["<strong>Custom editor forms</strong>", "Forms from the " + link("custom-editor", "Custom editor") + " set to print on report cards. Uncheck one to leave it off."],
        ],
      },
      {
        title: "The Overall line",
        text: "The <strong>Overall</strong> line on the report card prints the student's score out of the total and the percentage, for example <em>720 / 1000 · 72.00 %</em>: every mark the student earned, out of every subject on the card. Every subject counts its own maximum (the total of its weights, or the number you chose), scored yet or not: 15 subjects each out of 100 make 1,500, and a student who scored 100 in each has 1,500 / 1,500. With 10 subjects out of 100 a card shows <em>0 / 1000</em> before any score is entered.",
        steps: [
          ["Open the class, then <strong>What prints on report cards</strong>. Under <strong>Scores</strong>, <strong>Overall</strong> turns the line on or off for this class."],
          ["While it's checked, choose what it shows: <strong>Score out of the total</strong>, <strong>Percentage</strong>, or both. Then select <strong>Save</strong>."],
        ],
        list: [
          "<strong>Subject %</strong> is a different thing: each subject's own percentage column.",
          "Each subject's <strong>Total score</strong> prints out of its own maximum (<em>44 / 60</em>).",
          "Position in class and promotion follow the overall percentage, whether or not it prints.",
        ],
      },
      {
        title: "How a subject's score is worked out",
        text: "Your school decides how a subject is scored: the assessments it creates, the <strong>Weight</strong> and <strong>Out of</strong> of each, and their categories. Managira uses them exactly as you set them, whatever the weights add up to. A subject is out of the total of its weights: weights of 15, 15, 15 and 40 make it out of 85, weights of 50 and 50 make it out of 100.",
        steps: [
          ["To write every subject out of one number instead, open <strong>What prints on report cards</strong>. Under <strong>Scores</strong>, check <strong>Score every subject out of the same total</strong>. <strong>Each subject out of</strong> and <strong>Also use for other classes</strong> show once it's checked.", "reports-settings-scaling-zoom.webp", "Scores, with the total each subject is out of."],
          ["Type the number every subject is scored out of in <strong>Each subject out of</strong>."],
          ["To use the same total in other classes, select <strong>Also use for other classes</strong> in the <strong>What prints on report cards</strong> header, check the classes and select <strong>Apply</strong>."],
          ["Select <strong>Save</strong>."],
        ],
        list: [
          "<strong>Example.</strong> A subject has a Quiz (weight 10, out of 20), a Midterm (weight 20, out of 50) and a Final (weight 20, out of 100). A student scores 15, 40 and 80. Each result is its share of the full marks (0.75, 0.8, 0.8) times its weight (10, 20, 20): 7.5 + 16 + 16 = 39.5, out of 50, which is 79%.",
          "Weights are relative to each other and can add up to any number (60, 100 or 250). Nothing is changed or capped. If a subject has no weights, each assessment counts by its own maximum.",
          "An assessment with no score yet adds 0, and its weight stays in what the subject is out of. A 0 that was entered counts the same. A subject with no scores at all shows a dash.",
          "<strong>Class score</strong>, <strong>Exam score</strong> and <strong>Other score</strong> are each category's own score, out of that category's own total weight: Class work 50 and Exams 50 give a Class score out of 50, an Exam score out of 50 and a subject out of 100. Showing or hiding one never changes the subject's score. Assessments recorded as a choice (Yes / No) are not part of it.",
          "The <strong>Overall</strong> line adds every subject's score and divides by the sum of every subject's maximum.",
          "Every subject a child has is listed on their card, answered or not; a subject marked only with Yes / No answers appears in the Yes / No table, with a dash until it is answered. A subject given to particular children (on Edit student) is listed only for them.",
          "Each subject's <strong>Position</strong> and the class position rank the percentages the card prints, so the numbers and the places agree.",
          "The choice of total is kept for every term. It stays until you change it here, and a class you take off the list is switched off.",
        ],
      },
      {
        title: "Show fees on report cards",
        text: "The report card can carry a table of the student's bills and payments, so families see what is owed.",
        steps: [
          ["Open <strong>What prints on report cards</strong>, then <strong>Advanced</strong>. Under <strong>Fees</strong>, check <strong>Show fees and payments</strong>.", "reports-settings-fees-zoom.webp", "Fees, under Advanced."],
          ["Choose <strong>Fill in from PayGira</strong> to take bills and payments from " + link("set-up-paygira-bills-collections-and-guardian-payments", "PayGira") + ", or <strong>Type it in</strong> to type the fees yourself."],
          ["With <strong>Fill in from PayGira</strong>, beside <strong>Bills</strong> choose <strong>Past</strong>, the dates (<strong>From</strong> … <strong>to</strong>), then tick the figures to print: <strong>Total billed</strong>, <strong>Total paid</strong>, <strong>Balance owed</strong>, <strong>Arrears</strong>, <strong>Overdue bills</strong> and <strong>Last payment date</strong>. Or choose <strong>Coming</strong> and either <strong>Link to create the bill</strong> or <strong>Name the bill</strong>."],
          ["With <strong>Type it in</strong>, select <strong>+ Add a column</strong> for each fee and type its name and amount (the same for all students); <strong>Apply to other classes</strong> adds it to other classes and <strong>×</strong> removes it. Use <strong>+ Add a total</strong> to add fees up (<strong>Fees in this total</strong>). <strong>Preview</strong> shows the result."],
          ["Select <strong>Save</strong>."],
        ],
        note: "A custom layout prints the same figures with the <code>{{fees.*}}</code> fields. See " + link("report-card-templates", "Custom report card templates") + ".",
      },
      {
        title: "What is kept for each term",
        text: "Report settings is worked on for the current term, one class at a time.",
        table: [
          ["Setting", "Kept for"],
          ["What prints on report cards, the grade scale and its format", "Each class and each term. A new term starts from the class's choices and grade scale in the term before it, so you set them up once; a change you make in the new term stays in that term. The Fees table's bill dates start empty in each term."],
          ["Promotion rules: promoted and repeated class, cut-off and Use promotion this term", "Each class and each term, but a new term starts from the class's settings in the term before it. Only a class with none of its own is filled, so a change you make always wins. The <strong>School Reopen Date</strong> is not copied: set it each term."],
          ["The total each subject is out of", "Every term, until you change it."],
          ["Signatures", "Every term, until you change them."],
          ["Honors and AP / IB bonus, subject levels and credits", "The school (bonus) and each subject (level and credits), so they don't change with the term."],
        ],
      },
      {
        title: "When attendance is off for a class",
        text: "If a class doesn't take attendance or lunch (its <strong>Take attendance</strong> or <strong>Take lunch</strong> switch in Class settings), <strong>Attendance</strong>, <strong>Overall lunch</strong> and <strong>Enter attendance by hand</strong> are grayed out here with <em>Attendance is off for this class.</em> (or <em>…this school.</em>), and the report card leaves them out. See <a href=\"/legal/user-documentation/class-settings\">Class settings</a>.",
      },
      {
        title: "Print overall lunch",
        text: "If your school takes lunch on the attendance page, the card can show each student's lunch for the term.",
        steps: [
          ["Choose the class and open <strong>What prints on report cards</strong>."],
          ["Check <strong>Overall lunch</strong> under <strong>On the report card</strong>."],
          ["Select <strong>Save</strong>."],
        ],
      },
    ],
    faq: [
      ["A change doesn't show on the report cards.", "Settings are saved per class. Check you chose the right class, selected Save, and then reopened the report cards."],
      ["Why can't a teacher open Report settings?", "A new teacher's default permissions leave out Report Settings. A manager can give it on the staff form."],
      ["Where do I turn on GPA?", "Under On the report card, in What prints on report cards: " + link("gpa-on-report-cards-and-transcripts", "GPA") + "."],
      ["Where are the total each subject is out of and Fees?", "In What prints on report cards: the total under Scores, Fees under Advanced, above Save."],
      ["A new term's report cards look different.", "A new term starts from the term before it only for a class with nothing saved in the new term yet. If the class already had choices saved there, open the class in the new term and change them. The total each subject is out of and signatures carry over by themselves."],
      ["How do I make every subject out of 100?", "A subject is out of the total of the weights you gave its assessments. Give them weights that add up to 100, or check Score every subject out of the same total under Scores and type 100."],
      ["Why doesn't the overall % match the marks total?", "It always does: the Overall line prints the marks out of the total and that same figure as a percentage."],
      ["Why does a percentage differ from my points total?", "A subject is scored by each assessment's Weight, not its points. If an exam has the same weight as a quiz but more points, they count the same. Check each assessment's Weight under Management, Assessments."],
    ],
    related: ["report-settings-grades-and-promotion", "report-remarks-and-signatures", "report-card", "report-card-templates", "gpa-on-report-cards-and-transcripts", "gpa-honors-ap-and-credits", "mark-attendance-for-a-class"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-settings-grades-and-promotion",
    title: "Set the grade scale and promotion rules for a class",
    topic: T,
    order: 2.1,
    summary: "Set each class's promoted and repeated class, cut-off and reopen date, and the grade scale with letters, numbers or both.",
    tags: ["grade scale", "grade mapping", "grading", "letter grades", "promotion settings", "cut off", "cut-off point", "promoted class", "repeated class", "school reopen date", "numbers", "core subjects", "run promotion", "add grades", "format", "configure numbers"],
    who: "Managers, and staff given <strong>Report Settings</strong>.",
    intro: "These settings are kept for each class, in <strong>Report settings</strong>, <strong>Grading &amp; promotion by class</strong>. They decide the grade and remark printed for a score and whether a student is promoted. Choose a class, then open the part you need: <strong>Promotion</strong> or <strong>Grade scale</strong>.",
    sections: [
      {
        title: "Set promotion for classes",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, then <strong>Grading &amp; promotion by class</strong>. Select a class, then open <strong>Promotion</strong>. It shows <strong>Promoted Class</strong>, <strong>Repeated Class</strong>, <strong>Cut Off Point</strong> and <strong>School Reopen Date</strong>.", "reports-settings-class.webp", "A class with no promotion settings yet."],
          ["Select <strong>Edit</strong>."],
          ["For each class choose <strong>Promoted to</strong> and <strong>Repeated To</strong>, type the <strong>Cut off</strong> as a percentage or overall score, and pick the <strong>Reopen Date</strong>.", "reports-settings-promotion-edit-zoom.webp", "One row per class."],
          ["Select <strong>Save promotion</strong>. <strong>Cancel</strong> leaves the old values."],
        ],
        list: [
          "Choosing a cut-off or reopen date offers <strong>Apply to all classes</strong>, <strong>Apply to classes with no date</strong> (or no cut off) and <strong>Select classes</strong>, so you don't type it for every class.",
          "The cut-off can be a <strong>Percentage (%)</strong> or <strong>Overall Score</strong>. Choose which, then who it applies to.",
          "A new term starts from the class's promotion settings in the term before it: the promoted and repeated class, the cut-off and whether promotion is used. The <strong>School Reopen Date</strong> is not copied, so set it each term.",
          "The decision itself is printed when <strong>Promotion status</strong> is checked under What prints. <strong>Use promotion this term</strong>, in the same place, turns promotion on for the term.",
          "<strong>Run promotion</strong>, at the top of the part, goes to " + link("promote-students-and-manage-graduation", "Promotion") + ", where students are moved.",
        ],
      },
      {
        title: "Set the grade scale",
        steps: [
          ["Open <strong>Grade scale</strong>. Its header says how many grades there are. It lists each letter, its percentage range and its remark."],
          ["Select <strong>+ Add grades</strong>. Fill a rule row: <strong>Grade Label</strong>, <strong>Score Remark</strong>, <strong>From %</strong> and <strong>To %</strong>, and choose <strong>Apply To Classes</strong>. Use the + to add more rows, then <strong>Save Rules</strong>."],
          ["Use the ⋮ menu on a row to edit it or remove it."],
        ],
        note: "A school with no scale of its own uses the US scale: A 90 and up, B 80, C 70, D 60 to 69, F below 60. The scale is kept for each class and term.",
      },
      {
        title: "Show grades as letters, numbers or both",
        steps: [
          ["Beside <strong>Format</strong>, under the scale, choose <strong>Letters</strong>, <strong>Numbers</strong> or <strong>Letters + Numbers</strong>."],
          ["With numbers, select <strong>Configure Numbers</strong>. Choose <strong>Show total</strong> (Yes or No), and how the total is worked out: <strong>All subjects</strong>, or <strong>Core + additional subjects</strong> (pick the core subjects, how many additional ones count, and whether they are picked at random or from the top). Choose the classes under <strong>Assigned Classes</strong> and select <strong>Done</strong>."],
        ],
        warning: "A grade that is a number, not a letter, does not count toward GPA.",
      },
    ],
    faq: [
      ["The Promotion part shows dashes.", "The class has no promotion settings yet. Select Edit and fill them in."],
      ["Does a grade scale change old report cards?", "Report cards are worked out from the scale when they open, so reopening one uses the scale as it is now."],
      ["Why is the reopen date empty in a new term?", "Promotion rules carry into a new term, but the reopen date is different each term, so it is left empty."],
    ],
    related: ["report-settings", "report-card", "promote-students-and-manage-graduation", "configure-dynamic-grading-and-remarks", "gpa-on-report-cards-and-transcripts"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-remarks-and-signatures",
    title: "Report remarks, ready-made remarks and signatures",
    topic: T,
    order: 2.2,
    summary: "Add remark types, write ready-made remarks teachers can pick, and add signatures for report cards and transcripts.",
    tags: ["report remarks", "ready-made remarks", "teacher remarks", "conduct remark", "remark type", "add a remark type", "manage remark types", "custom remark type", "classroom pop-up", "signature", "head teacher signature", "transcript signature", "obsolete"],
    who: "Managers, and staff given <strong>Report Settings</strong>.",
    intro: "Remarks are the short comments on a report card. Signatures print at the bottom of report cards and transcripts. Remarks and Signatures are two sections of <strong>Report settings</strong>.",
    sections: [
      {
        title: "Choose the remarks teachers write in class",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, then <strong>Remarks</strong>. Under <strong>All remarks</strong>, each remark is one line: its name, how many ready-made remarks it has, and a switch.", "reports-settings-remarks.webp", "All remarks: one line each, with the In class switch and ⋮."],
          ["Switch a remark to <strong>In class</strong> for teachers to write it each term, or to <strong>Not in class</strong>. It saves straight away."],
        ],
        list: [
          "A remark that is in class is asked for in the classroom: the icon beside each student opens it, and the remark pop-up asks for the same ones.",
          "Switching a remark off keeps what teachers already wrote; switching it on again brings it back.",
          "At least one remark stays in class. The choice is for the whole school; which remarks print on a class's report cards is chosen in <strong>What prints on report cards</strong>.",
        ],
        note: "If it says <em>The icon beside each student is off</em>, select <strong>Turn on</strong> to show it again. Its answers were kept.",
      },
      {
        title: "Write ready-made remarks",
        steps: [
          ["Select <strong>⋮</strong> at the end of a remark's line, then <strong>Edit</strong>. A panel opens at the right.", "reports-settings-saved-remarks-zoom.webp", "A remark's panel: in class, and its ready-made remarks."],
          ["Under <strong>Ready-made remarks teachers can pick</strong>, type a remark (up to 150 characters) and select <strong>Add</strong>."],
          ["To change one later, use the ⋮ beside it: <strong>Make obsolete</strong> (or <strong>Restore</strong>) or <strong>Delete</strong>. Select <strong>Done</strong> when finished."],
        ],
        list: [
          "An obsolete remark stays on the report cards that already use it, and is no longer offered to teachers.",
          "A remark already on report cards can't be deleted. Make it obsolete instead.",
        ],
        note: "Teachers then pick these from the arrow beside each remark on the report card, as in " + link("report-card", "Generate, check and print report cards") + ".",
      },
      {
        title: "Add, retire or delete a remark",
        steps: [
          ["Select <strong>+ New remark</strong> above the list, type a name, such as <em>Principal's remarks</em>, and select <strong>Add</strong>. It joins the list, already in class."],
          ["For a remark the school added, its <strong>⋮</strong> also has <strong>Retire</strong> (it stays on report cards that use it and is no longer asked for; <strong>Restore</strong> brings it back) and <strong>Delete</strong>."],
        ],
        note: "Teacher's, Conduct, Interest and Attitude remarks are built in: they can be switched off, not deleted. A remark already used on report cards can only be retired.",
      },
      {
        title: "Add a signature",
        steps: [
          ["Open <strong>Signatures</strong>. <strong>Report cards</strong> lists the signatures in use and the classes each applies to; <strong>Transcripts</strong> has its own.", "reports-settings-signatures.webp", "Signatures for report cards and transcripts."],
          ["Select <strong>+ Add</strong> beside <strong>New report signature</strong> (or <strong>New transcript signature</strong>).", "reports-settings-sig-card-zoom.webp", "Signatures in use, and the add button."],
          ["Draw the signature in the box, or select <strong>Clear</strong> to start again. Type the <strong>Signer Title</strong> and <strong>Signer Name</strong>."],
          ["Check the classes under <strong>Apply Signature To</strong>, then select <strong>Save Signature</strong> (<strong>Save Transcript Signature</strong> for a transcript)."],
        ],
        list: [
          "<strong>+ Classes</strong> adds more classes to a signature. A class holds one signature: choosing it again replaces the old one.",
          "<strong>Make obsolete</strong> keeps the signature but stops using it. <strong>Delete</strong> removes it, unless report cards or transcripts already print it. Make it obsolete instead.",
          "A transcript with no signature for the class shows a note asking you to add one.",
        ],
      },
    ],
    faq: [
      ["The ready-made remarks don't show on the report card.", "Select Save Remarks first, then reopen the report cards. The remark types must also be checked under What prints on report cards."],
      ["Where are the remark forms?", "The Report remarks form is part of the " + link("custom-editor", "Custom editor") + "."],
      ["Where do I add a remark?", "Remarks, then + New remark above the list."],
      ["Where are a remark's ready-made remarks?", "Select ⋮ at the end of its line, then Edit."],
      ["Why does the classroom ask for a remark I switched off?", "It doesn't once you select Save: the icon beside each student and the remark pop-up both follow the list."],
    ],
    related: ["report-settings", "report-card", "custom-editor", "transcript"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-card-templates",
    title: "Custom report card templates",
    topic: T,
    order: 3,
    summary: "Design your school's own report card in a Sheet or Doc, add fields for names, scores and remarks, and print it for the classes you choose.",
    tags: ["report card template", "custom report card", "report card design", "excel report card", "report card fields", "placeholders", "checkbox report card", "nursery report card", "kindergarten report card", "yes no report card", "please tick", "gpa field", "template fields", "report template"],
    featured: true,
    who: "Managers, and staff given <strong>Manage School Records</strong>.",
    intro: "Make report cards look exactly like your school's own. Lay out the card once in Docs &amp; sheets, put a field such as <code>{{student.name}}</code> wherever a student's details belong, and choose the classes that use it. Every other class keeps the standard report card.",
    sections: [
      {
        title: "How fields work",
        list: [
          "A field is a name between double curly braces, like <code>{{student.name}}</code>. When report cards print, each field is replaced with that student's details.",
          "Words around a field print as you typed them: <code>{{attendance.present}} of {{attendance.total}} days</code> prints <em>58 of 61 days</em>.",
          "A row with subject fields, like <code>{{subject.name}}</code>, prints once for every subject the student takes.",
          "Your formatting prints too: bold text, colors, borders, merged cells and column widths.",
        ],
      },
      {
        title: "Create the template",
        steps: [
          ["Open <strong>Management</strong>, then <strong>Docs &amp; sheets</strong>, and select <strong>New Doc/Sheet</strong>. Choose <strong>Sheet</strong> (best for most report cards: rows, columns, borders and merged cells) or <strong>Doc</strong> (a letter-style card).", "reports-template-new.webp", "Choose Sheet, then name it."],
          ["Type a <strong>Title</strong> such as <em>6th Grade report card</em> and select <strong>Create</strong>."],
          ["Select <strong>Fields</strong> at the top. Under <strong>Samples</strong>, choose <strong>Scores</strong>, <strong>Tick boxes</strong> or, in a sheet, <strong>Kindergarten card</strong> for a complete layout to adjust. The Kindergarten card fills itself and fits one A4 page: its school header, <em>Please tick</em> rows are the class's Yes / No assessments, its rating columns are the class's own grade words, and its school bills are the fees on the report card.", "reports-template-fields.webp", "The Report card fields panel."],
          ["Lay out the card like a spreadsheet: logo, labels in bold, a header row for subjects. Changes save as you go."],
        ],
        tip: "Already have your card in Excel? Open <strong>File</strong>, then <strong>Upload Excel (.xlsx)</strong>. Text, merged cells, colors, borders and column widths come across from the first sheet. You can also paste a range from Excel or Google Sheets.",
      },
      {
        title: "Add fields",
        steps: [
          ["Select the cell where a detail belongs."],
          ["Open <strong>Fields</strong>, find the field, and click it to put it in the cell. Use the search box to find one fast, or the copy button to copy it and paste it anywhere.", "reports-template-field-list-zoom.webp", "Fields are grouped, with a search box."],
          ["For subjects, put the subject fields side by side in one row under a row of headings. That one row repeats for each subject."],
        ],
      },
      {
        title: "Fields you can use",
        text: "The <strong>Fields</strong> panel lists every field, including your school's own remark types, student profile fields, contact card fields and Custom editor sections. Groups open and close, the search looks through all of them, and each field shows an example. These are the ones schools use most.",
        subsections: [
          {
            title: "Student details, parents, teachers and the bus",
            table: [
              ["Field", "Prints"],
              ["<code>{{student.date_of_birth}}</code>, <code>{{student.age}}</code>, <code>{{student.gender}}</code>", "Date of birth, age and gender. Also <code>student.hometown</code>, <code>student.address</code> and <code>student.email</code>."],
              ["<code>{{student.field[Allergies]}}</code>", "One of your own student fields (Admissions › Admission Settings › Student fields). Write its name in brackets. Fields for race and ethnicity, codes and PINs, and the Programs & Indicators set (IEP, Section 504, meals, homeless, foster care, migrant) are never offered."],
              ["<code>{{guardian.name}}</code>, <code>{{guardian.phone}}</code>, <code>{{guardian.email}}</code>", "The first parent or guardian. Also <code>first_name</code>, <code>last_name</code>, <code>relationship</code> and <code>address</code>. Use <code>guardian[2]</code>, <code>guardian[3]</code> for the next ones, and <code>{{guardians.all}}</code> for every name."],
              ["<code>{{guardian.field[Emergency contact name]}}</code>", "A field from your contact card (Parents & guardians). Each contact card section is its own group."],
              ["<code>{{teacher.main_phone}}</code>", "The main teacher's phone. It prints only where <strong>Class settings › Share with › Teacher's phone</strong> is on for parents, because a printed card goes to families."],
              ["<code>{{teacher.main}}</code>, <code>{{teacher.assistants}}</code>", "The class's main teacher and its assistant teachers. <code>{{subject.teacher}}</code> prints a subject's teacher in a subject row."],
              ["<code>{{form[Student groups].Group}}</code>", "An answer from any of your Custom editor sections that isn't protected (this term's, or the year's for a yearly section). Sections printed on the standard card work the same way."],
              ["<code>{{transport.bus}}</code>, <code>transport.route</code>, <code>transport.stop</code>", "The student's bus, route and stop, only while Transportation is on."],
              ["<code>{{student.files_count}}</code>, <code>{{attendance.percent}}</code>, <code>{{term.starts}}</code>", "The number of files shared with the family, the attendance percentage, and the day the term starts."],
            ],
          },
          {
            title: "Name, class and results",
            table: [
              ["Field", "Prints"],
              ["<code>{{student.name}}</code>", "Full name. Also <code>first_name</code> and <code>last_name</code>."],
              ["<code>{{student.id}}</code>, <code>{{student.class}}</code>", "Student ID and class."],
              ["<code>{{student.photo}}</code>", "The student's photo."],
              ["<code>{{student.position_in_class}}</code>", "Position, such as <em>12th / 18 students</em>. Use <code>student.position</code> for just <em>12th</em>."],
              ["<code>{{student.overall}}</code>", "Overall percentage and score, such as <em>78.00 % | 624.00 / 800.00</em>."],
              ["<code>{{student.average}}</code>", "Average percentage."],
              ["<code>{{student.promoted_to}}</code>", "The class the student moves up to, when promotion is on."],
              ["<code>{{grades.gpa}}</code>, <code>{{grades.gpa_weighted}}</code>", "The term GPA and the weighted GPA. See " + link("gpa-on-report-cards-and-transcripts", "GPA") + "."],
            ],
          },
          {
            title: "Subjects (the row repeats for each subject)",
            table: [
              ["Field", "Prints"],
              ["<code>{{subject.no}}</code>", "Row number: 1, 2, 3…"],
              ["<code>{{subject.name}}</code>", "Subject name."],
              ["<code>{{subject.class_score}}</code>, <code>{{subject.exam_score}}</code>", "Class and exam scores."],
              ["<code>{{subject.total}}</code>, <code>{{subject.percentage}}</code>", "Total score and percentage."],
              ["<code>{{subject.grade}}</code>, <code>{{subject.position}}</code>", "Grade, and position in the subject."],
              ["<code>{{subject.remark}}</code>", "Remark, such as <em>Excellent</em>."],
              ["<code>{{subject.mark:Excellent}}</code>", "A ✓ when the remark or grade is Excellent."],
              ["<code>{{grades.remark:1}}</code> and <code>{{subject.mark:#1}}</code>", "The class's first grade word (best first) as a column heading, and a ✓ under it for subjects with that word. Use 2, 3… for the next columns. Columns past the class's grade scale aren't printed, so one template fits a class with four grade words and one with six."],
            ],
          },
          {
            title: "Yes / No skills (the row repeats for each one)",
            text: "Teachers record these in the gradebook as Yes / No assessments (a choice assessment, or a score that gives a Yes / No from its bands). Put the fields in one row; it repeats for every Yes / No assessment of the class, ticked from what the teacher chose.",
            table: [
              ["Field", "Prints"],
              ["<code>{{choice.title}}</code>", "The skill, such as <em>I can recognize letters A-Z</em>."],
              ["<code>{{choice.mark:Yes}}</code>, <code>{{choice.mark:No}}</code>", "A ✓ in the Yes or the No column."],
              ["<code>{{choice.value}}</code>, <code>{{choice.subject}}</code>", "The answer itself, and its subject."],
              ["<code>{{choice[PERSONAL DEVELOPMENT].title}}</code>", "Rows for one subject's Yes / No assessments only (the same with <code>.mark:Yes</code>)."],
              ["A row that finds nothing", "When a repeating row has nothing to list for a pupil (no Yes / No skills, no fees), the heading rows directly above it go too: plain, bordered rows with no fields, such as <em>PLEASE TICK | YES | NO</em>. A blank row, or a row with a field in it, ends the heading."],
              ["<code>{{subject.choice:Final exams=Yes}}</code>", "In a subject row: a ✓ when that subject's <em>Final exams</em> is Yes (<code>=No</code> for the No column). The row lists every subject that has a Final exams, so a SUBJECT | YES | NO table needs no scores."],
            ],
          },
          {
            title: "School bills (the row repeats for each fee)",
            text: "The fees come from Report settings › What prints on report cards › Advanced › Fees: the fees you type in, or the PayGira lines.",
            table: [
              ["Field", "Prints"],
              ["<code>{{fee.name}}</code>, <code>{{fee.amount}}</code>", "Each fee and its amount, such as <em>Tuition 450.00</em>."],
              ["<code>{{fees.total}}</code>", "The total of those fees."],
              ["<code>{{fee[Canteen].amount}}</code>", "One fee placed by its name, anywhere on the card (a canteen fee beside attendance, say). It prints there, and is left out of the fee rows and the total. Add <em>Canteen</em> as a fee like the others and edit it per pupil on the card if you need to. A fee named <em>Arrears</em> that you leave in the rows is listed and added up."],
              ["<code>{{school.currency}}</code>", "The school's currency code, such as GHS. Put it, or your own text such as <em>GHC</em>, before <code>{{fee.amount}}</code>."],
            ],
          },
          {
            title: "Answers from the Custom editor",
            table: [
              ["Field", "Prints"],
              ["<code>{{form[Reading].Letters from}}</code>", "The answer to the field <em>Letters from</em> in the Custom editor section <em>Reading</em>, when that section isn't turned off for report cards in Report settings. The Kindergarten card uses Reading's <em>Letters from</em>, <em>Letters to</em>, <em>Numbers from</em> and <em>Numbers to</em>; left empty, the line stays blank to write on."],
            ],
          },
          {
            title: "School, term and attendance",
            table: [
              ["Field", "Prints"],
              ["<code>{{school.name}}</code>, <code>{{school.motto}}</code>", "School name and motto."],
              ["<code>{{school.address}}</code>, <code>{{school.phone}}</code>", "Address and phone."],
              ["<code>{{school.logo}}</code>", "Your logo."],
              ["<code>{{term.name}}</code>, <code>{{term.year}}</code>", "Term and school year."],
              ["<code>{{term.next_begins}}</code>", "When school reopens."],
              ["<code>{{attendance.present}}</code>, <code>{{attendance.total}}</code>", "Days present, and days school was open. Also <code>attendance.absent</code>."],
              ["<code>{{attendance.lunch}}</code>", "Lunch for the term, such as <em>42 of 58 days</em>, when <strong>Overall lunch</strong> is checked in Report settings. Also <code>attendance.lunch_days</code> and <code>attendance.lunch_taken</code>."],
            ],
          },
          {
            title: "Remarks, fees and signature",
            table: [
              ["Field", "Prints"],
              ["<code>{{remarks.teacher}}</code>", "The teacher's remark. Also <code>conduct</code>, <code>attitude</code> and <code>interest</code>."],
              ["<code>{{forms.all}}</code>", "The student's answers to Custom editor forms set to print on report cards, such as <em>Skills &amp; effort – Effort: Good, Homework: Excellent</em>."],
              ["<code>{{fees.outstanding}}</code>", "Balance due. Also <code>total_billed</code> and <code>total_paid</code>. Filled from PayGira when Show fees and payments is on in Report settings."],
              ["<code>{{signature.image}}</code>", "The signature from Report settings."],
              ["<code>{{signature.name}}</code>, <code>{{signature.title}}</code>", "Who signed, and their title."],
              ["<code>{{grades.key}}</code>", "Your grade key, such as <em>A (90 to 100) = Excellent</em>."],
            ],
          },
        ],
      },
      {
        title: "Examples",
        subsections: [
          {
            title: "A score table",
            text: "Headings in one row, and the subject fields in the row under it.",
            tables: [
              { label: "In your sheet", rows: [
                ["Subject", "Total", "Grade", "Remark"],
                ["<code>{{subject.name}}</code>", "<code>{{subject.total}}</code>", "<code>{{subject.grade}}</code>", "<code>{{subject.remark}}</code>"],
              ] },
              { label: "Prints", rows: [
                ["Subject", "Total", "Grade", "Remark"],
                ["Mathematics", "92.00", "A", "Excellent"],
                ["Science", "85.00", "B", "Very Good"],
                ["Social Studies", "78.00", "C", "Good"],
              ] },
            ],
          },
          {
            title: "Checkboxes",
            text: "Put <code>mark:</code> and a remark or grade in each column. A ✓ appears in the column that matches the student's result.",
            tables: [
              { label: "In your sheet", rows: [
                ["Subject", "Excellent", "Very Good"],
                ["<code>{{subject.name}}</code>", "<code>{{subject.mark:Excellent}}</code>", "<code>{{subject.mark:Very Good}}</code>"],
              ] },
              { label: "Prints", rows: [
                ["Subject", "Excellent", "Very Good"],
                ["Reading", "✓", ""],
                ["Mathematics", "", "✓"],
              ] },
            ],
            note: "Add a column for each remark or grade you use. The word after <code>mark:</code> must match it; capital letters don't matter.",
          },
          {
            title: "A sentence",
            code: "{{student.first_name}} attended {{attendance.present}} of {{attendance.total}} days this term.",
            prints: "Noah attended 58 of 61 days this term.",
          },
          {
            title: "One subject in a fixed place",
            text: "Put the subject's name in square brackets. The line doesn't repeat.",
            code: "Mathematics: {{subject[Mathematics].total}} ({{subject[Mathematics].grade}})",
            prints: "Mathematics: 92.00 (A)",
          },
          {
            title: "Pictures at the size you want",
            text: "Add a colon and a height in pixels to the logo, photo or signature.",
            code: "{{school.logo:120}}   {{student.photo:90}}   {{signature.image:60}}",
            note: "Without a size, the logo prints 80 pixels tall, a photo 90 and a signature 50.",
          },
          {
            title: "Choice results",
            text: "For assessments recorded as a choice (Yes / No, Pass / Fail), use the assessment's name after <code>choice:</code>. In the subject row, <code>{{subject.choice:Practical}}</code> prints that subject's result for <em>Practical</em>. <code>{{choices.all}}</code> lists every choice result in one line.",
          },
        ],
      },
      {
        title: "What Report settings change on a template",
        text: "Your layout decides where everything goes, so a column or line you don't place is never added. The figures you do place follow <strong>Report settings</strong> for that class and term, exactly as on the standard card: turn something off there and its field prints empty the next time the card opens, prints or is posted.",
        table: [
          ["Follows Report settings", "What happens"],
          ["Score columns and their items", "A column turned off under <strong>What prints</strong> (class, exam, other, total, scaled, percentage, grade, position, remark) leaves its <code>{{subject.…}}</code> cell empty. An item turned off is left out of the totals, positions and overall. <em>Each subject out of</em> changes the scaled scores and positions."],
          ["Overall", "<code>{{student.overall}}</code>, <code>average</code>, <code>total_score</code> and <code>total_max</code> follow <strong>Overall</strong> and its two parts (the score, the percentage)."],
          ["Attendance and lunch", "The <code>{{attendance.…}}</code> fields are empty when the class doesn't take attendance or <strong>Attendance</strong> is off. With <strong>Enter attendance by hand</strong> they show the number typed on the card out of <strong>School days</strong>, not a count. Lunch shows only while <strong>Overall lunch</strong> is on."],
          ["Promotion", "<code>{{student.promotion}}</code> and <code>promoted_to</code> need <strong>Promote students this term</strong> and <strong>Show promotion result</strong>. The cut-off and classes are the class's promotion settings."],
          ["Remarks", "A remark type turned off (<em>Conduct</em>, <em>Attitude</em>, <em>Interest</em>, <em>Teacher</em> or one of your own) shows no box in the layout; what was already written is kept. Ready-made remarks and <em>In class</em> are the same lists as the standard card."],
          ["Grade scale and key", "<code>{{grades.remark:1}}</code>, <code>{{subject.remark}}</code> and the ticks use the class's grade scale for the term. <code>{{grades.key}}</code> is empty when <strong>Grade key</strong> is off; <code>{{student.grade_total}}</code> prints only when the grade total is set to show on the report card in Report settings."],
          ["GPA", "<code>{{grades.gpa}}</code> and <code>gpa_weighted</code> print only while <strong>GPA</strong> is on."],
          ["Custom editor forms", "<code>{{forms.all}}</code> and every <code>{{form[…].…}}</code> field stay empty when custom forms are off, or that form is unticked, in Report settings."],
          ["Yes / No answers", "<code>{{choices.all}}</code> is empty when <strong>Yes / No answers</strong> is off."],
          ["Fees", "<code>{{fee.…}}</code> rows and <code>{{fees.…}}</code> fields print only while fees are on, from PayGira or the typed-in fees, with the bills, dates and lines chosen there."],
        ],
        note: "Not decided by Report settings: which template a class uses (<strong>Report templates</strong>, or the sheet's own settings), the school and term details, the names in the header, and the signature. <strong>Transcript design</strong> is for transcripts only. A change saved in Report settings shows the next time a card is opened; a card already posted keeps what was posted until it is posted again.",
      },
      {
        title: "Use it for your classes",
        steps: [
          ["In the sheet, open <strong>Settings</strong>. Under <strong>Report card</strong>, turn on <strong>Use as a report card</strong>."],
          ["Under <strong>Classes</strong>, choose every class that should print with this template."],
          ["Select <strong>Save</strong>.", "reports-template-settings.webp", "Settings, Report card: turn it on, choose the classes, then save."],
        ],
        note: "Each class uses one template. Choosing a class here moves it from any other template, and the window tells you which. Classes without a template keep the standard report card, so you can roll a layout out one class at a time.",
      },
      {
        title: "Choose a template from Report settings",
        text: "You can also decide, in one place, which template each class uses.",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, then <strong>Report templates</strong>.", "reports-settings-layout-zoom.webp", "Report template. Once you have layouts, each class gets a list to choose from."],
          ["Beside each class, choose <strong>Standard</strong> or one of your templates."],
          ["Select <strong>Save templates</strong>. Classes you changed but haven't saved are counted beside the button."],
        ],
        note: "Until you have made a layout in Docs &amp; sheets, this section says <em>No templates yet</em> and every class prints the standard report card.",
      },
      {
        title: "Preview and print",
        steps: [
          ["Under <strong>Preview</strong>, choose a class and select <strong>Preview</strong>. The class's report cards open in a new tab."],
          ["Adjust the sheet and preview again until it looks right.", "reports-template-card.webp", "The layout filled in for a student, with a row for every subject."],
          ["Print as usual from " + link("report-card", "Terminal reports") + ". The classes you chose use your layout."],
        ],
      },
    ],
    faq: [
      ["A field prints blank.", "Check the spelling between the braces, and that the student has that information this term. Remarks must be entered first, and fees show only when Show fees and payments is on in Report settings."],
      ["The subject row prints only once.", "Make sure the row has a field that starts with <code>subject.</code>, like <code>{{subject.name}}</code>. Fields for one named subject, like <code>{{subject[Mathematics].total}}</code>, stay in place on purpose."],
      ["Can each grade level have its own layout?", "Yes. Make one template for each layout and choose its classes. Each class uses one template at a time."],
      ["Why can't I download the template?", "A file used as a report card can't be downloaded. Print from Terminal reports, or turn off <strong>Use as a report card</strong> to download the file."],
    ],
    related: ["report-card", "report-settings", "docs-and-sheets", "gpa-on-report-cards-and-transcripts"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "merit-sheet",
    title: "Merit sheets: rank a class for a term",
    topic: T,
    order: 4,
    summary: "Rank a class for a term, or list one exam's results with each subject's grade and a best-six aggregate, in Report builder; then save, share or print it.",
    tags: ["merit sheet", "class ranking", "honor roll", "class position", "rank students", "merit list", "top students", "mock exam results", "exam result sheet", "aggregate", "best six", "subject grades", "broadsheet"],
    who: "Staff given <strong>Report Builder</strong> (and <strong>Terminal Reports</strong>). A teacher sees only their own classes.",
    intro: "A merit sheet lists a class's students for a term, with their scores, grades and positions. It is a report in " + link("report-builder", "Report builder") + ", so you choose its columns, save it once and run it again whenever scores change.",
    sections: [
      {
        title: "Build a merit sheet",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Report builder</strong>. Under <strong>Create new report</strong>, select <strong>Merit sheet</strong>, then <strong>Choose columns</strong>."],
          ["On <strong>Columns</strong>, keep the ones you want, in the order you want, then select <strong>Choose criteria</strong>. Beside the title, <strong>Class ranking</strong> ranks whole students; <strong>By subject</strong> ranks each subject on its own."],
          ["On <strong>Criteria</strong>, open <strong>Class</strong> and check the class. <strong>Term</strong> starts on the current term; change it for another term."],
          ["Select <strong>Run report</strong>. Students are listed by position with their totals, average, percentage and grade.", "reports-merit-results.webp", "A ranked class, 25 rows at a time."],
        ],
        list: [
          "A merit sheet ranks one term. With no term chosen it uses the current term, so last year's class never appears beside this year's.",
          "It lists the students enrolled in the class that term, the same students as the report cards. A student marked as graduated or withdrawn isn't on it.",
          "<strong>Subject scaling</strong> chooses raw scores, or scores scaled to one maximum so subjects count fairly.",
          "Add <strong>Overall grade</strong>, <strong>Position</strong> or <strong>Percentage</strong> criteria to keep only some students.",
        ],
        example: "Choose <em>6th Grade</em> and <em>Fall Semester</em> to rank the class by position, with student name, ID, total score, average, percentage, overall grade and remark.",
      },
      {
        title: "Rank on one exam only",
        text: "To rank a class on a single exam (a mock exam, a midterm) rather than the whole term, count only that exam:",
        steps: [
          ["On <strong>Criteria</strong>, add <strong>Assessments counted</strong>."],
          ["Check the exam in every subject (for example <em>Mathematics › Mock exam</em>, <em>English › Mock exam</em>, and so on). The list follows the class and term you chose."],
          ["Select <strong>Run report</strong>. Totals, percentages, grades and positions now come from that exam alone."],
        ],
        list: [
          "<strong>Subjects counted</strong> keeps only some subjects; <strong>Categories counted</strong> keeps only some kinds of work (for example every <em>Exams</em> assessment). A merit sheet of every subject's semester exam makes an honor roll.",
          "A score that was never entered adds 0 to a subject's score, and its weight stays in what the subject is out of.",
        ],
      },
      {
        title: "An exam result sheet: scores, grades and the best six",
        text: "To print one exam's results the way many schools post them (each subject's score with its grade, then an aggregate), choose these columns in this order:",
        steps: [
          ["<strong>No</strong>: the students numbered in name order."],
          ["<strong>Name (surname first)</strong>."],
          ["For each subject, its score (under <strong>Subject scores</strong>) and then its grade (under <strong>Subject grades</strong>). Each grade column is headed <strong>Grade</strong> on the sheet and comes from the class's grade scale in Report Settings."],
          ["<strong>Aggregate (best six grades)</strong> and <strong>Total of best six</strong>."],
          ["On <strong>Criteria</strong>, count only the exam (see above), then sort by <strong>Name (surname first)</strong> and select <strong>Run report</strong>."],
        ],
        list: [
          "The best six are the four core subjects (English, Mathematics, Science and Social Studies) and then the student's best grades in the other subjects, six subjects in all. When two subjects have the same grade, the higher score counts.",
          "<strong>Aggregate (best six grades)</strong> adds those six grades, so a smaller number is better. It needs a grade scale that uses numbers (for example 1 for the top band down to 9). With letter grades it stays empty.",
          "<strong>Total of best six</strong> adds the six subjects' scores.",
        ],
        example: "A 9th Grade mock exam: No, Name, Mathematics and its Grade, English and its Grade, and so on for each subject, then Aggregate and Total of best six. A student with grades 2, 2, 2 and 2 in the core subjects and 1 and 1 in their best two others has an aggregate of 10.",
      },
      {
        title: "Columns you can add",
        list: [
          "<strong>Ranking</strong>: Position, Class size, Total score, Out of, Average, Percentage, Overall grade, Grade remark, Best subject, Weakest subject.",
          "<strong>Each subject</strong>: its score and its grade (<strong>By subject</strong> also gives Position in subject and a score for each kind of work, such as Class work and Exams).",
          "<strong>The student</strong>: Student name, Name (surname first), Student ID, Gender, date of birth and the school's own student fields.",
          "<strong>From the report card</strong>: the teacher's remark, conduct, attitude, interest, the school's own remark types, and Promotion and Promoted to.",
          "<strong>Parents</strong> (with Manage Guardians): each parent's name, phone and email.",
          "Add <strong>Totals</strong> on Criteria for sums and averages under the results (the row number, positions and aggregate are never added up).",
        ],
      },
      {
        title: "Save, share, print or export it",
        steps: [
          ["Select <strong>Save / export</strong> and give it a name (for example <em>9th Grade mock exam results</em>). It's kept under <strong>My reports</strong> and runs on the latest scores whenever you open it."],
          ["Under <strong>Export header</strong>, tick <strong>School name</strong> and the logo to print them at the top of the sheet, centred or on the left."],
          ["Download it as Excel, Word or CSV, or print it."],
          ["Share it with colleagues, or have it emailed on a schedule: " + link("report-builder-save-export-schedule", "Save, export, share and schedule a report") + "."],
        ],
      },
    ],
    faq: [
      ["The sheet ranks every class together.", "Add the Class criterion and check the class. With none checked, the report includes all classes."],
      ["A student I expect is missing.", "A merit sheet lists students enrolled in the class that term. Check the term and the class, and check Graduates & Alumni: a student marked as graduated or withdrawn isn't listed. Restore them there if they are still at the school."],
      ["Last year's students appear in this year's class.", "A term was chosen from last year. Choose the current term, or leave Term empty to use it."],
      ["The aggregate is empty.", "The class's grade scale uses letters. The aggregate adds grades as numbers, so it needs a scale such as 1 to 9 (Report Settings › Grading & promotion)."],
      ["Students are out of different totals.", "A score that was never entered isn't counted, so a student missing one subject is out of less. Enter the score, or count only the exam everyone took."],
    ],
    related: ["report-builder", "report-builder-save-export-schedule", "report-card", "grading-or-marking-assessment"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "transcript",
    title: "Open, print and email a student's transcript",
    topic: T,
    order: 5,
    summary: "Find a student, confirm your password, review the transcript, print an unofficial copy or email the official one.",
    tags: ["transcript", "official transcript", "academic record", "graduates", "unofficial copy", "email transcript", "send transcript", "registrar", "notify guardians", "print transcript"],
    who: "Staff given <strong>Generate Transcripts</strong>. Each opening is recorded.",
    intro: "A transcript is a student's record across every finished term, with each term's GPA and the cumulative GPA. It is <strong>official only when it is sent by email</strong> from its page. A copy you view or print is marked <strong>Unofficial</strong>.",
    sections: [
      {
        title: "Find a student",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Term reports</strong>, then <strong>Transcripts</strong>. Read the notice about confidential records.", "reports-transcripts.webp", "Reports, Term reports, Transcripts."],
          ["Type a name or student ID, or pick a <strong>Class</strong> or a status (<strong>All students</strong>, <strong>Current</strong>, <strong>Graduated</strong> or <strong>Transferred or withdrawn</strong>), then select <strong>Search</strong>."],
          ["Select the button on the student's row to open the transcript."],
          ["Type your own password under <strong>Confirm it's you</strong> and select <strong>Open transcript</strong>."],
        ],
      },
      {
        title: "Read the transcript",
        steps: [
          ["The document is on the left. On the right are the student, an <strong>Academic summary</strong> (cumulative GPA, terms completed, and credits earned where your school uses credits), the <strong>Design</strong> list and <strong>Official copies</strong>.", "reports-transcript.webp", "A transcript in the document viewer."],
          ["The bar on top has the breadcrumb and the actions."],
        ],
        list: [
          "Only finished terms appear, each with its <strong>Term</strong> GPA and the <strong>Cumulative</strong> GPA to date. The current term appears after its end date. See " + link("gpa-on-report-cards-and-transcripts", "GPA") + ".",
          "A note on top says <strong>No signature is set for this class yet</strong> when the class has none: " + link("report-remarks-and-signatures", "add a transcript signature") + ".",
          "A printed or emailed copy ends with an <strong>About this transcript</strong> page: the grade scale, how GPA is worked out, official copies and privacy.",
        ],
      },
      {
        title: "Email the official copy",
        steps: [
          ["Select <strong>Email official copy</strong>. Check or type the <strong>Email</strong> (it fills with the guardian's), then <strong>Continue</strong>."],
          ["Confirm with your <strong>Password</strong> and select <strong>Send</strong>."],
        ],
        note: "The official copy is a password-protected PDF sent from reports@managira.com. It always uses the school's chosen design, whichever design you are viewing.",
      },
      {
        title: "Print, or tell guardians",
        steps: [
          ["<strong>Print</strong> prints an unofficial copy, marked as such."],
          ["<strong>Notify guardians</strong> sends a message that the transcript is ready, with a link to the parent portal and the school's email to ask for it. It never attaches the transcript. Confirm your password and select <strong>Send</strong>.", "reports-transcript-notify.webp", "Notify Guardians."],
        ],
      },
    ],
    faq: [
      ["Why does a transcript show no terms?", "Only terms that have ended count. A student with only the current term has no finished term yet."],
      ["Where do I choose the design?", "In Report settings: " + link("transcript-design", "Choose a transcript design") + "."],
      ["The printed copy says Unofficial.", "That is on purpose. Email the official copy from the transcript's page."],
    ],
    related: ["transcript-design", "gpa-on-report-cards-and-transcripts", "report-remarks-and-signatures", "promote-students-and-manage-graduation"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "transcript-design",
    title: "Choose a transcript design",
    topic: T,
    order: 5.1,
    summary: "Pick the look of every transcript from five designs, preview each one with a sample student, and compare designs on a real transcript.",
    tags: ["transcript design", "transcript look", "standard classic modern compact registrar", "registrar transcript", "transcript layout"],
    who: "Managers, and staff given <strong>Report Settings</strong>.",
    intro: "The school picks one design. Every transcript, including the emailed official copy, uses it.",
    sections: [
      {
        title: "Pick the design",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, then <strong>Transcript design</strong>.", "reports-settings-design.webp", "Five designs, with the one in use marked."],
          ["Select <strong>Preview</strong> under a design to see it with a sample student. No real record is shown."],
          ["Select the design, then <strong>Save design</strong>."],
        ],
        warning: "Saving changes the look of every transcript the school sends from then on.",
      },
      {
        title: "The five designs",
        table: [
          ["Design", "What it looks like"],
          ["<strong>Standard</strong> (the default)", "The original Managira transcript, with a table for each term."],
          ["<strong>Classic</strong>", "A traditional record: serif type, the school's crest, each school year's terms, a seal and the signature."],
          ["<strong>Modern</strong>", "A header in the school's color, a summary with the GPA at a glance, and each term in its own card."],
          ["<strong>Compact</strong>", "The whole record on as few pages as possible, with terms in a grid."],
          ["<strong>Registrar</strong>", "A college registrar's record: terms in two columns, each course's credits and quality points, term and cumulative totals, and transcript statistics."],
        ],
      },
      {
        title: "See a real transcript in another design",
        steps: [
          ["Open a transcript (" + link("transcript", "Open, print and email a transcript") + "). Under <strong>Design</strong> on the right, select another design."],
        ],
        list: [
          "The page changes only for you. The note under the list says the emailed copy uses the school default.",
        ],
        images: [
          ["reports-transcript-classic.webp", "Classic"],
          ["reports-transcript-modern.webp", "Modern"],
          ],
      },
    ],
    faq: [
      ["Why does the emailed transcript look different from what I'm viewing?", "The official copy always uses the school's saved design. Viewing another design is a comparison only."],
      ["Do all designs show GPA?", "Yes. Every design shows each term's GPA and the cumulative GPA to date."],
    ],
    related: ["transcript", "report-settings", "gpa-on-report-cards-and-transcripts"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-builder",
    title: "Report builder: build a report",
    topic: T,
    order: 6,
    summary: "Choose a report, pick its columns, filter it, run it and read the results. Then save, export or schedule it.",
    tags: ["report builder", "custom reports", "attendance report", "lunch report", "students report", "criteria", "columns", "open in managira", "student page link", "class list", "data", "my reports", "can i report on lunch"],
    featured: true,
    who: "Managers, and staff given <strong>Report Builder</strong>. Each report also needs the permission for what it shows, and a teacher sees only their own classes.",
    intro: "Report builder answers questions like <em>which 9th graders missed more than five days this month?</em> or <em>which families still owe fees?</em> Five steps: select a report, choose columns, set criteria, run it, then save or export.",
    sections: [
      {
        title: "Open Report builder",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Report builder</strong>. The five steps run across the top.", "reports-builder.webp", "Select report, Columns, Criteria, Run report, Save / export."],
          ["<strong>My reports</strong> on the left holds reports you saved and reports shared with you. <strong>Create new report</strong> on the right lists what you can build."],
        ],
        table: [
          ["Group", "Reports"],
          ["Students", "Students (and custom form answers), Admissions &amp; enrollment, Assessments, Merit sheet, Attendance (and lunch)"],
          ["Parents &amp; messages", "Parents &amp; guardians, Parent messages, Messages sent, Report card history"],
          ["School", "Staff, Fees &amp; payments, Announcements &amp; events, Activity log"],
          ["Transportation", "Riders &amp; requests, Trips &amp; reports, Buses, drivers &amp; routes"],
        ],
        note: "You see only the reports your permissions allow. A teacher's list has no fees or parent messages, for example.",
        list: [
          "<strong>Report card history</strong> (needs Terminal Reports) has one row for each student and each time a report card or transcript was printed, posted, sent by email, text or WhatsApp, or sent again: the class, term, channel, result, why it failed, who did it, when, and whether the link was protected with a code. It never shows the link or the code. Recipients show hidden (j***@school.org, ••••1234); the full address or number needs Mail Room. <strong>Delivery summary</strong> counts, for each class and term, how many students were posted, sent, failed, pending or not yet sent. <strong>Open history</strong> on a row opens the same batch in Reports, Terminal reports, History. A teacher sees only their own classes.",
        ],
      },
      {
        title: "Steps 1 and 2: choose the report and columns",
        steps: [
          ["Select a report, such as <strong>Students</strong>, then <strong>Choose columns</strong>."],
          ["Some reports have more than one view next to the title (for example Students and Custom forms). Select a view to change what the columns are about."],
          ["On the left, <strong>Available columns</strong> are in groups. Select <strong>Expand all</strong> or a group, then a column to add it. Use <strong>Find</strong> to search.", "reports-builder-available-zoom.webp", "Columns, in groups."],
          ["On the right, <strong>Report columns</strong> is your list. Drag a column's handle to reorder it, select the red x to remove it, or <strong>Reset</strong> to go back to the starting set.", "reports-builder-chosen-zoom.webp", "Your columns, in order."],
        ],
      },
      {
        title: "Open in Managira: a link to each record",
        text: "Where your school has it, a report offers a link column that opens the record in Managira.",
        steps: [
          ["Add <strong>Student page</strong> (or <strong>Staff page</strong>, <strong>Parent page</strong> or <strong>Class page</strong>) from the column groups."],
          ["On screen each row shows an <strong>Open</strong> link that opens the page in a new tab, if you are allowed to see that page."],
        ],
        note: "In Excel the link is clickable; in CSV and Word it is the full web address.",
      },
      {
        title: "Step 3: set criteria",
        steps: [
          ["Select <strong>Choose criteria</strong>. Criteria are optional: with none, the report includes every record.", "reports-builder-criteria.webp", "Available criteria on the left, yours on the right."],
          ["Add a criterion, such as <strong>Class</strong>. Select its drop-down, check one or more choices, and select <strong>Done</strong>."],
          ["Remove one with its red x, or select <strong>Clear</strong> to remove them all."],
        ],
      },
      {
        title: "Step 4: run the report",
        steps: [
          ["Select <strong>Run report</strong>. Results fill the table, 25 rows at a time. Select a heading to sort."],
          ["Use <strong>Show</strong> to change rows per page, and <strong>Prev</strong> and <strong>Next</strong> to move between pages."],
          ["Select <strong>Back</strong> to change columns or criteria, or <strong>Save / export</strong> to keep or send it."],
        ],
        note: "If a run fails, <strong>Try again</strong> appears over the table.",
      },
      {
        title: "Attendance and lunch reports",
        text: "Under <strong>Attendance</strong>:",
        table: [
          ["Report", "Shows"],
          ["<strong>Per student</strong>", "Each student's days present and absent and attendance %. Add <strong>School days</strong>, <strong>Present on school days</strong> and <strong>Attendance % of school days</strong> to match the attendance page's Overall."],
          ["<strong>Lunch each day</strong>", "Date, student, class, had lunch, attendance that day, and who marked it and when."],
          ["<strong>Lunch per student</strong>", "Days with lunch, days without, days not recorded, and lunch %."],
          ["<strong>Lunch per class &amp; day</strong>", "For each class and day: had lunch, no lunch, and lunch %."],
        ],
        note: "Lunch reports appear when your school takes lunch, for staff with <strong>Mark Attendance</strong>. Teachers see their own classes.",
      },
      {
        title: "Reports schools use every week",
        subsections: [
          {
            title: "Students who missed more than five days this month",
            steps: [
              "Choose <strong>Attendance</strong>, then the per-student view.",
              "Add criteria for the dates (this month) and the class if you want one grade.",
              "Sort by days absent, highest first, and look at the students with more than five.",
              "Run it, then export it or share it with your counselor.",
            ],
          },
          {
            title: "Families who still owe fees",
            steps: [
              "Choose <strong>Fees &amp; payments</strong>, then the fee balances view.",
              "Add a criterion for balances above zero, and for a class or bill if you like.",
              "Add the parent name, email and phone columns.",
              "Export to Excel for the office.",
            ],
          },
          {
            title: "A class list with parent contacts",
            steps: [
              "Choose <strong>Students</strong> and add the <strong>Class</strong> criterion.",
              "Keep <strong>Parent / guardian</strong> and <strong>Parent phone</strong>, and add email if you need it.",
              "Export to Word or Excel for field trips, substitutes or emergencies.",
            ],
          },
          {
            title: "Who rides each bus",
            steps: [
              "Choose <strong>Riders &amp; requests</strong>, then the riders view.",
              "Add a route or bus criterion, and the stop and parent phone columns.",
            ],
          },
        ],
        tip: "Ask Mira instead: <em>List 9th graders who missed more than five days in October.</em> See " + link("mira-ai-capabilities", "What Mira can do") + ".",
      },
    ],
    faq: [
      ["Why are some columns missing?", "Columns about parents, attendance or fees need those permissions. Ask a manager."],
      ["A driver sees fewer rows than I do.", "People with limited access see only their own rows, such as a driver's own trips. Full access opens everyone's."],
      ["Can I report on lunch?", "Yes. Under Attendance there are four lunch views, listed above."],
    ],
    related: ["report-builder-save-export-schedule", "merit-sheet", "state-reporting-files", "transportation-reports", "analytical-dashboard"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "report-builder-save-export-schedule",
    title: "Save, export, share and schedule a report",
    topic: T,
    order: 6.1,
    summary: "Keep a report in My reports, export it to Excel, Word or CSV, share it with colleagues, or have it emailed on a schedule.",
    tags: ["save report", "export report", "csv", "excel", "word", "share report", "schedule report", "email report", "my reports", "report template", "mgrt", "import report", "export header"],
    who: "Staff given <strong>Report Builder</strong>.",
    intro: "After you run a report, the last step is <strong>Save / export</strong>. Everything there uses the report you last ran, so what you save or export matches the results on screen.",
    sections: [
      {
        title: "Save a report",
        steps: [
          ["From the results, select <strong>Save / export</strong>.", "reports-builder-finish.webp", "Save, Export and Gov/state report."],
          ["Select <strong>Save</strong>. Type a <strong>Name</strong>."],
          ["Under <strong>Export header</strong>, check what files print on top: <strong>School name</strong>, <strong>Logo</strong>, <strong>Address</strong>, <strong>Phone</strong>, <strong>Date</strong>, and choose the position, <strong>Left</strong> or <strong>Center</strong>. The preview shows it."],
          ["Select <strong>Save</strong>. The report is now in <strong>My reports</strong>."],
        ],
        list: [
          "On a saved report, <strong>Duplicate</strong> and <strong>Save as new</strong> make a copy under a new name.",
          "If you change a saved report, a bar asks you to <strong>Save changes</strong> or <strong>Discard</strong>.",
          "Use the <strong>Filter</strong> box above My reports to find one.",
        ],
        note: "A saved report keeps your columns and criteria, not its results: it runs fresh each time you open it.",
      },
      {
        title: "Export",
        steps: [
          ["Select <strong>Export</strong>.", "reports-builder-export.webp", "Export opens a small window."],
          ["Choose <strong>Excel</strong>, <strong>Word</strong> or <strong>CSV</strong>. <strong>Template</strong> exports the report's setup (not its data) as a file another person can add with <strong>Import</strong> above My reports."],
        ],
        table: [
          ["Format", "Up to"],
          ["CSV", "100,000 rows"],
          ["Excel", "25,000 rows"],
          ["Word", "10,000 rows"],
        ],
        note: "Narrow the report with criteria if you reach a limit.",
      },
      {
        title: "Share a saved report",
        steps: [
          ["Open the saved report from <strong>My reports</strong> and go to <strong>Save / export</strong>. Select <strong>Share</strong>.", "reports-builder-saved-actions.webp", "Share and Schedule appear once a report is saved."],
          ["Find a person, check them, and select <strong>Save</strong>."],
        ],
        note: "A colleague sees the report in their My reports, and runs it with their own permissions: they see only what they are allowed to see.",
      },
      {
        title: "Email a report on a schedule",
        steps: [
          ["On a saved report, select <strong>Schedule</strong>. Choose <strong>Repeat</strong>: <strong>Weekly</strong> or <strong>Monthly</strong> (<strong>Off</strong> stops it)."],
          ["Weekly: check the <strong>Days</strong>. Monthly: choose the <strong>Date</strong> (31 means the last day)."],
          ["Choose the <strong>Time</strong> and the <strong>File</strong>: Excel, Word or CSV. Check <strong>Include shared people</strong> to send it to the people you shared it with too."],
          ["Select <strong>Save</strong>. The line under the options says who it will go to."],
        ],
        note: "Scheduled reports are emailed from reports@managira.com, each run as the report's owner with their permissions.",
      },
    ],
    faq: [
      ["Why can't I see Share or Schedule?", "Save the report first. They appear once it is saved."],
      ["My export is cut off.", "Each format has a row limit. Add criteria to narrow the report."],
      ["I changed a saved report and lost the change.", "Select Save changes in the bar that appears, or Save as new in the Save window."],
    ],
    related: ["report-builder", "state-reporting-files", "merit-sheet"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "state-reporting-files",
    title: "Gov/state reports: write a saved report the state's way",
    topic: T,
    order: 6.5,
    summary: "Turn a saved report into your state's file (CSV, tab, pipe or fixed width), check it, schedule it and send it securely.",
    tags: ["gov/state report", "government report", "state reporting", "state submission", "october count", "census day", "count day", "fixed width", "flat file", "state codes", "send report to state", "files made", "mark as sent"],
    who: "Staff given <strong>Report Builder</strong> with its <strong>Gov/state reporting</strong> permission (Users / Employees, Edit, Reports). Only the person who saved a report changes how its file is written.",
    intro: "Every state publishes its own file layouts for collections such as the October count or attendance. A Gov/state report writes one of your saved Report builder reports the way your state's layout asks: its field names, order, widths, date style and codes. Then it sends the file securely to the people you choose.",
    sections: [
      {
        title: "Start from a saved report",
        steps: [
          ["In " + link("report-builder", "Report builder") + ", build the report your state's layout matches, such as <strong>Students</strong> for an enrollment file. Add the columns in the state's order and the criteria the collection needs, and save it (" + link("report-builder-save-export-schedule", "Save a report") + ")."],
          ["Open the saved report, go to <strong>Save / export</strong>, and select <strong>Gov/state report</strong>.", "reports-state-button.webp", "Gov/state report, beside Export."],
        ],
        note: "The report decides which students and which columns. The Gov/state report only decides how the file is written and who it goes to. Your school's own student fields, such as race and ethnicity or a state student ID, are columns too.",
      },
      {
        title: "1. File type",
        steps: [
          ["Choose the type your state's instructions say: <strong>CSV</strong>, <strong>Tab-separated</strong>, <strong>Pipe</strong> or <strong>Fixed width</strong>. CSV is the most common.", "reports-state-types-zoom.webp", "Four file types."],
          ["Choose how <strong>Dates look like</strong> (CCYYMMDD is the most common) and whether <strong>First line lists the field names</strong>."],
          ["Open <strong>More options</strong> for quotes, line endings, the file name (<code>{school}</code>, <code>{report}</code> and <code>{date}</code> are filled in), plain letters only and ALL CAPITALS."],
        ],
      },
      {
        title: "2. Fields",
        steps: [
          ["Type each field's name as your state's layout lists it. Leave a name empty to keep the report's own. For fixed width, type the number of <strong>Characters</strong> too.", "reports-state-fields.webp", "From the report, name in the state's file, state codes."],
          ["Under <strong>State codes</strong> pick a ready-made set: sex, yes / no or grade levels (PK, KG, 01 to 12)."],
          ["Select <strong>More</strong> on a field for anything else: check <strong>The state requires this field</strong> so the check flags an empty one, add your own codes (for example 6th Grade to 06), or check <strong>Flag any value that has no code</strong>.", "reports-state-more.webp", "More, for one field."],
        ],
        tip: "Keep your state's file layout open beside you. Layouts change most years, so check the field list each fall.",
      },
      {
        title: "3. Check and make",
        steps: [
          ["Open <strong>3. Check &amp; make</strong>. The check shows how many rows are in the file, anything to fix (an empty required field, a value too long, a value with no code), and the first rows as the state will get them.", "reports-state-check.webp", "Ready: 30 rows, nothing to fix."],
          ["Select <strong>Make the file</strong>."],
        ],
        note: "<strong>Check again</strong> runs the check after you change something. <strong>Show the file as plain text</strong> shows exactly what is written.",
      },
      {
        title: "Schedule and send",
        steps: [
          ["Open <strong>Schedule &amp; send</strong>. Under <strong>Send it to</strong>, type an email address and select <strong>Add</strong>, up to 10, such as your state or district data office."],
          ["Under <strong>On these dates</strong> select <strong>+ Add a date</strong> for each count day, and, if the file is needed regularly, repeat it every weekday, week or month."],
          ["Select <strong>Save</strong>. On each date Managira makes the file from that day's records and sends it to everyone on the list. You are told it was made and who got it."],
        ],
        list: [
          "The file is <strong>never attached</strong> to an email.",
          "<strong>Staff at your school</strong> with Gov/state reporting get a link to sign in and download it.",
          "<strong>Anyone else</strong> gets a secure link that works for 7 days and a 6-digit code in a separate email. Five wrong codes lock it, and it allows up to 5 downloads.",
          "To send a file by hand, open <strong>Files made</strong> and select <strong>Send</strong> on it.",
          "Only add people allowed to see this information.",
        ],
      },
      {
        title: "Files made",
        steps: [
          ["Open <strong>Files made</strong>. Each file is kept in Managira for a year.", "reports-state-files.webp", "A file, not sent yet."],
          ["To upload it yourself, type your password and select <strong>Download</strong>. Then upload it to your state's portal."],
          ["Select <strong>Mark as sent</strong>, with the state's confirmation number if it gives one."],
        ],
        list: [
          "Each file shows who it was sent to and whether they downloaded it. Every make, send and download is in your activity log.",
          "Files are stored encrypted. After a year the content is removed and the record stays.",
          "A scheduled file is made as the report's owner, with their access that day, and stops if they no longer have Gov/state reporting.",
        ],
      },
    ],
    faq: [
      ["Is the Gov/state report different from the report I made?", "No. It is that report, written in your state's format. Change the report to change which students or columns are in it."],
      ["Who will it be sent to?", "The people you add under Send it to. With nobody there, you (and the people the report is shared with) are told it's ready, and you download it."],
      ["Can Managira upload it to the state's website for us?", "Not yet. It is sent to the people you choose, or you download it and upload it yourself."],
      ["Does Managira support Ed-Fi?", "Not yet. Contact Managira support to talk about your state."],
    ],
    related: ["report-builder", "report-builder-save-export-schedule", "edit-student-information"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "analytical-dashboard",
    title: "Organization stats: your school at a glance",
    topic: T,
    order: 7,
    summary: "See enrollment, scores, pass rate, attendance, score entry and staffing for a term, compare classes, and download a PDF.",
    tags: ["analytics", "statistics", "organization stats", "view statistics", "dashboard", "school performance", "enrollment trends", "pass rate", "compare classes", "download pdf", "data", "over the years", "year over year", "compare school years", "attendance by month", "students per staff member", "billed and collected"],
    who: "Managers, and staff given <strong>Manage School Records</strong>, on plans that include organization analytics.",
    intro: "One page of numbers and charts for a term. Use it to spot a class that needs help or scores that are still missing, then build a list in " + link("report-builder", "Report builder") + ".",
    sections: [
      {
        title: "Open it and choose a term",
        steps: [
          ["Open <strong>Reports</strong>, then <strong>Organization stats</strong>.", "reports-stats.webp", "Reports, Organization stats."],
          ["Use the term drop-down at the top right. The current term is marked <strong>(current)</strong>."],
        ],
      },
      {
        title: "The numbers on top",
        steps: [
          ["Eight tiles sum up the term."],
        ],
        table: [
          ["Tile", "Means"],
          ["Enrolled students", "Students in a class this term"],
          ["Average score", "The average of students' subject percentages"],
          ["Pass rate", "Subject results at 50% or above"],
          ["Attendance rate", "Present marks as a share of all marks, and how many students are below 75%"],
          ["Score entry", "Scores entered out of all scores expected for the term"],
          ["Students needing support", "Students averaging below 50%"],
          ["Active classes", "Classes with students enrolled"],
          ["Staff", "Active staff, and how many are teachers"],
        ],
      },
      {
        title: "The charts",
        list: [
          "<strong>Academic performance</strong>: Average score by class, Pass rate by class, Subject performance, Score distribution, Top students and Students needing support.",
          "<strong>This term</strong>: Score entry progress, Attendance rate by class and Students per class.",
          "<strong>Enrollment &amp; staff</strong>: Enrollment over terms, Gender and Staff by role.",
          "Under any chart, <strong>View as table</strong> shows the numbers behind it. Long lists have <strong>Show all</strong>.",
        ],
        images: [["reports-stats-tall.webp", "The whole page for one term"]],
      },
      {
        title: "Compare classes",
        steps: [
          ["Select <strong>Compare classes</strong>. Check two or more classes and select <strong>Compare</strong>.", "reports-stats-compare.webp", "Compare classes opens above the numbers."],
          ["A chart and table show each class's enrolled students, average score, pass rate and attendance. A dash means no scores or attendance were saved."],
        ],
      },
      {
        title: "Compare school years",
        images: [["stats-years.webp", "Over the years: pick the school years to compare. Each year keeps its own color."]],
        steps: [
          ["Where your school has it, select <strong>Over the years</strong> under the page title. <strong>This term</strong> takes you back."],
          ["Under <strong>School years</strong>, tick the years to compare. The latest four with saved data are ticked to start. Each year keeps its own colour in every chart, and the newest year uses your school colour."],
          ["Under <strong>Break down by</strong>, choose <strong>Grade level</strong> or <strong>Class</strong>. Classes named for a grade, such as Grade 3 or 3B, are added together; any other class is listed under Other classes."],
        ],
        list: [
          "<strong>Students</strong>: students enrolled each year, and by grade level or class. A student who changed class during a year is counted once in the year and in each class they were in.",
          "<strong>Attendance</strong>: the attendance rate for each month, with a line for each year so the same month lines up, and the rate by grade level or class.",
          "<strong>Academic results</strong>: average score and pass rate for each year, and by grade level or class.",
          "<strong>Staffing</strong>: students for each staff member. Past years use the staff Managira recorded each night, or the teachers on class assignments that year, so older years may show no figure.",
          "<strong>Money</strong>, only for people who also have <strong>PayGira Overview</strong>: billed and collected each month, the yearly totals, and overdue balances by how many days late. The totals are the same as in Finance. Overdue balances are as of today.",
          "Each chart has <strong>Download CSV</strong> for a spreadsheet of its numbers and <strong>View as table</strong> for the same numbers on the page.",
          "If attendance or scores were not saved for a year, the chart says so, for example <em>No attendance has been taken in 2024-2025 yet</em>. A year without them is left out, never shown as zero.",
          "Teachers see only the figures for their own classes, and no staffing or money.",
        ],
      },
      {
        title: "Download or print",
        steps: [
          ["Select <strong>Download PDF</strong> for the page as a PDF. <strong>Print</strong> prints it where your school allows it."],
        ],
      },
    ],
    faq: [
      ["The page says statistics appear once students are enrolled.", "Enroll students in the term, or save scores and attendance. The page shows what exists for the term."],
      ["I can't see Organization stats.", "It needs Manage School Records and a plan with organization analytics."],
      ["Why does a past year show no staff?", "Staff counts are recorded each night from now on, so older years fill in over time. Until then Managira uses the teachers on class assignments that year, and shows nothing when there are none."],
      ["Why can't I see the Money charts?", "They need the PayGira Overview permission on top of Manage School Records."],
      ["How do I see the list behind a number?", "Build it in " + link("report-builder", "Report builder") + "."],
    ],
    related: ["report-builder", "report-card"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "gpa-on-report-cards-and-transcripts",
    title: "GPA on report cards and transcripts",
    topic: T,
    order: 30,
    summary: "How term and cumulative GPA are worked out, where GPA shows, and how to turn it on for report cards.",
    tags: ["gpa", "grade point average", "weighted gpa", "unweighted gpa", "cumulative gpa", "term gpa", "semester gpa", "quality points", "transcript gpa", "report card gpa", "parent portal gpa", "student portal gpa", "turn on gpa"],
    who: "Managers, and staff given <strong>Report Settings</strong>. Sharing with families is set in <strong>Class settings</strong>.",
    intro: "Managira works out GPA the way registrars do, on the 4.0 scale from your grade letters: A 4.0, A− 3.7, B+ 3.3, B 3.0, B− 2.7, C+ 2.3, C 2.0, C− 1.7, D+ 1.3, D 1.0, D− 0.7, F 0 (A+ stays 4.0). A grade that isn't a letter (Pass, or a number) doesn't count, so a class graded with numbers shows no GPA.",
    sections: [
      {
        title: "How term and cumulative GPA are worked out",
        list: [
          "<strong>Term GPA</strong> counts only that term's courses.",
          "<strong>Cumulative GPA</strong> counts every course from every finished term up to then: all the grade points over all the credits. It is not an average of the term GPAs, so a term with more courses counts for more.",
          "A course counts by its credits when your school uses course credits (see " + link("gpa-honors-ap-and-credits", "Honors, AP and credits") + "); otherwise every course counts once. Grade points × credits are the course's quality points, and GPA = quality points ÷ credits.",
          "An F counts with no points. Pass, withdrawn and incomplete grades don't count.",
          "GPAs are worked out exactly and rounded to two decimal places once, at the end.",
        ],
      },
      {
        title: "Show GPA on report cards",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, then <strong>Grading &amp; promotion by class</strong>. Choose the class."],
          ["Open <strong>What prints on report cards</strong>, and check <strong>GPA</strong> under <strong>On the report card</strong>. The Honors and AP / IB weights and each subject's credits appear in <strong>GPA weights &amp; credits</strong> once GPA is on.", "reports-settings-gpa-switch-zoom.webp", "GPA is off until you check it."],
          ["Select <strong>Save</strong>. The class's report cards now show the term GPA. A custom layout prints it with <code>{{grades.gpa}}</code> and <code>{{grades.gpa_weighted}}</code>."],
        ],
      },
      {
        title: "On transcripts",
        list: [
          "Every transcript shows, under each finished term, its <strong>Term</strong> GPA and the <strong>Cumulative</strong> GPA to date, weighted beside unweighted when Honors or AP subjects apply. There is nothing to turn on.",
          "The <strong>Academic summary</strong> beside the document shows the cumulative GPA and the terms completed.",
          "A term counts once it has ended. The current term appears after its end date.",
          "A GPA from your school's earlier records is printed as it was given, never worked out again.",
        ],
        images: [],
      },
      {
        title: "Parents and students",
        steps: [
          ["Where your school has it turned on, parents see GPA on their child's page and students on their dashboard: this term's GPA so far, and the cumulative GPA over finished terms. It stays hidden behind dots until the eye is tapped."],
          ["Only grades families can already see count: a subject with a score still waiting for the teacher's approval is left out until it's approved."],
          ["To keep GPA from a class's parents or students, open <strong>Class settings</strong> for the class and uncheck <strong>GPA</strong> under <strong>Share with</strong>. See " + link("class-settings", "Class settings") + "."],
        ],
      },
    ],
    faq: [
      ["Why is there no GPA for a class?", "Its grades are numbers or Pass, not letters. Only letter grades count."],
      ["Why doesn't the current term show on a transcript?", "A term counts after its end date."],
    ],
    related: ["gpa-honors-ap-and-credits", "report-card", "transcript", "report-settings", "moving-to-managira"],
  },

  // ---------------------------------------------------------------------------------------------
  {
    slug: "gpa-honors-ap-and-credits",
    title: "Honors, AP and course credits for GPA",
    topic: T,
    order: 31,
    summary: "Mark subjects as Regular, Honors or AP / IB, set the bonus each adds, and give courses their credits.",
    tags: ["honors", "ap", "ib", "weighted gpa", "course credits", "credits", "gpa weights", "level", "quality points"],
    who: "Managers and supervisors set the Honors and AP / IB bonus. Staff given <strong>Report Settings</strong> set subject levels; a teacher sets them only for subjects in their class scope.",
    intro: "A weighted GPA adds a bonus to a passing grade in an Honors or AP / IB subject. Credits make a full-year course count more than a semester course.",
    sections: [
      {
        title: "Set levels and the bonus",
        steps: [
          ["Open <strong>Reports</strong>, <strong>Term reports</strong>, <strong>Report settings</strong>, <strong>Grading &amp; promotion by class</strong>, choose the class and open <strong>GPA weights &amp; credits</strong>.", "reports-settings-gpa.webp", "GPA weights &amp; credits, its own part of the class."],
          ["Type what <strong>Honors adds</strong> and what <strong>AP / IB adds</strong> to a passing grade. They start at 0.5 and 1.0. These weights belong to the school, not the class."],
          ["Beside each subject choose <strong>Regular</strong>, <strong>Honors</strong> or <strong>AP / IB</strong> under <strong>Level</strong>."],
          ["Select <strong>Save GPA weights</strong>."],
        ],
        note: "Transcripts, report cards and the portals then show the weighted GPA beside the unweighted one. A failing grade never gets a bonus.",
      },
      {
        title: "Give courses credits",
        steps: [
          ["In the same table, type each subject's <strong>Credits</strong>, such as 1 for a full-year course and 0.5 for a semester course. An empty box counts as 1."],
          ["Select <strong>Save GPA weights</strong>."],
        ],
        list: [
          "Transcripts then print each course's credits and the credits earned (and attempted, when a course was failed).",
          "Credits can be 0 to 20.",
          "Until a subject has credits, every course counts once.",
        ],
        note: "The Credits column appears where your school has course credits turned on.",
      },
    ],
    faq: [
      ["Why can't I change the bonus?", "Only managers and supervisors change the Honors and AP / IB weights."],
      ["Does a weight change old transcripts?", "GPA is worked out when a transcript opens, so it uses the weights and levels as they are now."],
    ],
    related: ["gpa-on-report-cards-and-transcripts", "transcript", "report-settings"],
  },
];
