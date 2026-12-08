"use strict";

// The Custom editor: a school's own forms, from building one to reading its answers, printing
// them on report cards and reporting on them. What parents and students do with a form is in
// the portal guides (portals.js); these guides are for the people who build and collect them.
const link = (slug, text) => `<a href="/legal/user-documentation/${slug}">${text}</a>`;
const TOPIC = "Forms & Custom editor";
const WHO_BUILD = "Managers, and staff given the <strong>Custom Editor</strong> permission.";

module.exports = [
  {
    slug: "custom-editor",
    title: "Custom editor: build your school's own forms",
    topic: TOPIC,
    order: 1,
    summary: "Make permission slips, seating charts, behavior logs and sign-ups of your own, choose who fills them in, and collect the answers in one place.",
    tags: ["custom editor", "custom forms", "forms", "permission slip", "consent form", "behavior log", "medical form", "survey", "sign-up", "sections", "fields", "seating chart", "student groups", "report remarks", "approvals"],
    featured: true,
    who: WHO_BUILD + " Teachers, parents, students and drivers fill in the forms made for them.",
    intro: "Use the Custom editor for anything your school records about students that Managira has no page for yet. You make a <strong>section</strong> (one form), choose who fills it in and how often, add its fields, and the answers come back to one place.",
    sections: [
      {
        title: "Open the Custom editor",
        steps: [
          ["Go to <strong>Management › Custom editor</strong>."],
          ["Your sections are listed one per row, with the place it lives in, its classes, how often it is collected and how many fields and answers it has.", "forms-list.webp", "Management › Custom editor. Report remarks is there in every school."],
          ["On the right of each row: <strong>Answers</strong> (the list icon), <strong>Report</strong> (the chart icon), the eye to hide or show it, and arrows to move it up or down. Select a row to open it."],
        ],
      },
      {
        title: "How the pieces fit",
        table: [
          ["Guide", "What it covers"],
          [link("custom-editor-build-a-section", "Build a section"), "Start from a ready school form or a blank one, choose where it lives, its classes and how often it is collected."],
          [link("custom-editor-fields", "Add and change fields"), "Every field type, choices, required, and showing a field only when another answer calls for it."],
          [link("custom-editor-more-options", "More options"), "Deadlines, how families hear, who is told, who sees the answers, report card, its own tile."],
          [link("custom-editor-quick-forms", "Quick forms, seating charts and groups"), "Answer for a whole class on one screen."],
          [link("custom-editor-classroom-forms", "Fill in forms in the classroom"), "The class's Forms tab, and what parents, students and drivers do."],
          [link("custom-editor-answers", "Read and report on answers"), "Answers, Download, Remind, and Report."],
          [link("custom-editor-report-remarks", "Report remarks"), "Teacher's remarks through the editor, and adding a form's answers to the report card."],
          [link("custom-editor-approvals", "Form approvals"), "Ask someone to approve or acknowledge a form after it is sent, or just tell them."],
        ],
      },
      {
        title: "Where each person finds a form",
        table: [
          ["Place", "Who fills it in", "Where they find it"],
          ["<strong>Classroom</strong>", "Teachers and office staff", "The class's <strong>Forms</strong> tab in Class Tools"],
          ["<strong>Parent portal</strong>", "Parents", "Their child's page, and <strong>Requests</strong> on the dashboard. See " + link("parent-forms-and-portfolio", "Forms and your child's portfolio")],
          ["<strong>Student portal</strong>", "Students", "Their <strong>Forms</strong> page. See " + link("student-portal", "The student portal")],
          ["<strong>Driver portal</strong>", "Drivers, for students on their bus", "A <strong>Forms</strong> card on the driver's page"],
          ["<strong>School website</strong>", "Anyone who visits your website", "A button on the website. See " + link("custom-editor-website-forms", "Add a form to your school website")],
        ],
      },
    ],
    faq: [
      ["How is this different from the fields in Admission settings?", "Admission settings adds details to the student's or parent's own record, asked when they join. The Custom editor is for forms you collect later, by class, term or event, each with its own list of answers. See " + link("admission-settings", "Admission settings") + "."],
      ["Who can see the answers?", "People who build forms see every answer. Teachers see their own classes, and drivers their own riders. Parents and students see what they sent, and what you choose to share. A section marked <strong>Hide from teachers</strong> opens only for people who build forms."],
      ["How many forms can a school have?", "Up to 200 sections, each with up to 80 fields."],
      ["What happens when I delete a section?", "Its answers are deleted with it. To keep the answers, switch <strong>Live</strong> off instead: the section is hidden and nothing is lost."],
    ],
    related: ["custom-editor-build-a-section", "custom-editor-fields", "custom-editor-classroom-forms", "custom-editor-answers", "report-card", "parent-forms-and-portfolio"],
  },

  {
    slug: "custom-editor-build-a-section",
    title: "Build a section: from the library or a blank form",
    topic: TOPIC,
    order: 2,
    summary: "Create a form from a ready school form or a blank section, choose who fills it in, which classes it is for and how often it is collected.",
    tags: ["new section", "library", "blank section", "place", "classes", "collect once", "many times", "lock once sent", "live", "hidden"],
    who: WHO_BUILD,
    intro: "A section is one form. You choose where it lives, which classes it is for and how often it is collected, then add its fields.",
    sections: [
      {
        title: "Start a new section",
        steps: [
          ["Go to <strong>Management › Custom editor</strong> and select <strong>New section</strong>."],
          ["Choose a ready school form, or <strong>Blank</strong> to start from nothing.", "forms-library.webp", "The library of ready school forms, in groups."],
        ],
        subsections: [
          {
            title: "The ready school forms",
            text: "Each one opens with its fields filled in. Change anything before you save.",
            images: [],
            table: [
              ["Group", "Forms"],
              ["Report card", "Report remarks, Skills &amp; effort, Student reflection"],
              ["Health", "Medical &amp; allergies, Medication authorization, Immunization record, Health office visit"],
              ["Permissions", "Field trip permission, Photo &amp; media consent, Handbook acknowledgement, Device agreement"],
              ["Requests from parents", "Absence note, Early dismissal request, Meeting request"],
              ["Every day in class", "Seating chart, Student groups, Lunch order"],
              ["Classroom records", "Behavior log, Reading log, Support plan"],
              ["Sign-ups &amp; surveys", "Club &amp; sports sign-up, Volunteer sign-up, Family survey"],
            ],
            note: "Managira already keeps " + link("emergency-and-pickup-details", "emergency and pickup details") + ", " + link("mark-attendance-for-a-class", "attendance and lunch") + " and " + link("transportation-reports", "driver reports") + ". The library leaves them out so nothing is recorded twice.",
          },
        ],
      },
      {
        title: "Name it and choose where it lives",
        steps: [
          ["Type the section's name in the box at the top. Select the icon beside it to change the picture."],
          ["Under <strong>Place</strong>, choose who fills it in.", "forms-section-place-zoom.webp", "Place: Classroom, Parent portal, Student portal or Driver portal."],
        ],
        table: [
          ["Place", "Who fills it in"],
          ["<strong>Classroom</strong>", "Teachers and office staff, on the class's Forms tab."],
          ["<strong>Parent portal</strong>", "Parents, for their own child."],
          ["<strong>Student portal</strong>", "Students, for themselves."],
          ["<strong>Driver portal</strong>", "Drivers, for the students on their bus."],
        ],
      },
      {
        title: "Choose the classes",
        steps: [
          ["Under <strong>Classes</strong>, leave <strong>All</strong> for every class, or select <strong>Choose</strong>.", "forms-section-classes-zoom.webp", "Choose shows every class as a chip. Select the ones you want."],
          "Use <strong>Find</strong> to narrow the list of classes. The count under the list says how many you picked.",
        ],
        example: "A field trip form for 6th Grade only: choose <strong>6th Grade</strong>. Only its parents see the form.",
      },
      {
        title: "Choose how often it is collected",
        steps: [
          ["Under <strong>Collect</strong>, choose <strong>Once</strong> or <strong>Many times</strong>."],
          ["For <strong>Many times</strong>, choose how often."],
        ],
        table: [
          ["Collect", "What it means", "Good for"],
          ["<strong>Once</strong>", "One answer per student.", "Photo consent, a field trip permission"],
          ["<strong>Every day</strong>", "One answer per student each day.", "Daily check-ins"],
          ["<strong>Every week</strong>", "One answer per student each week.", "Lunch orders"],
          ["<strong>Every term</strong>", "One answer per student, asked again each term.", "Skills and effort, seating charts, groups"],
          ["<strong>Every year</strong>", "One answer per student, asked again each school year.", "Handbook and device agreements"],
          ["<strong>Any time</strong>", "A list that grows: add an entry whenever something happens.", "Behavior log, reading log, health office visits"],
        ],
        tip: "For a form that must not change once sent, such as a permission slip, check <strong>Lock once sent</strong> under <strong>Once</strong>. A locked form can't be edited after it is sent, and it leaves the person's list.",
      },
      {
        title: "Add fields, then save",
        steps: [
          "Add the questions. See " + link("custom-editor-fields", "Add and change fields") + ".",
          ["Select <strong>Preview</strong> to see the form the way the person filling it in will.", "forms-preview.webp", "Preview shows the form without saving anything."],
          "Select <strong>Save</strong>. The new section appears in your list.",
        ],
        note: "A new section is <strong>Live</strong> as soon as you save it. Switch <strong>Live</strong> off to keep working on it in private: it then shows as <em>Hidden</em>. When a parent form goes live, its families are notified.",
      },
    ],
    faq: [
      ["Can I change Place or Collect after people have answered?", "You can, but think first. Answers stay with the section. A form that changes from Every term to Once, for example, shows only the answers that still fit."],
      ["Why can't I choose Text message or WhatsApp?", "Those appear under More options only when your school has switched that channel on in Management › Products & integrations. See " + link("custom-editor-more-options", "More options") + "."],
    ],
    related: ["custom-editor", "custom-editor-fields", "custom-editor-more-options", "custom-editor-quick-forms"],
  },

  {
    slug: "custom-editor-fields",
    title: "Add and change fields in a form",
    topic: TOPIC,
    order: 3,
    summary: "Add questions to a section, pick the right field type, make a field required, and show it only when another answer calls for it.",
    tags: ["fields", "field types", "dropdown", "checklist", "signature", "file upload", "required", "show when", "conditional", "yes no", "rating", "instructions"],
    who: WHO_BUILD,
    intro: "Each question in a form is a field. A section can hold up to 80.",
    sections: [
      {
        title: "Add a field",
        steps: [
          ["Open the section, then select <strong>Add field</strong> above the list of fields.", "forms-add-field.webp", "Add field opens the list of field types."],
          ["Choose a type."],
          "Type the <strong>Label</strong> (the question). Add <strong>Help</strong> if it needs explaining, and check <strong>Required</strong> if it must be answered.",
          "Select <strong>Done</strong>, then <strong>Save</strong> the section.",
        ],
        tip: "Drag a field by its handle to reorder the list. Select a field to change it later.",
      },
      {
        title: "Field types",
        table: [
          ["Type", "Use it for"],
          ["Text – single line, Text – multiple lines", "Names, notes and explanations"],
          ["Number, Date, Time", "Amounts, dates and times"],
          ["Yes / No", "A simple yes or no. Show it as <strong>Words</strong>, or as a check and a cross."],
          ["Dropdown list", "Pick one. Show it as a <strong>List</strong>, as <strong>Buttons</strong> with words, or as <strong>Icons</strong>."],
          ["Checklist (pick several)", "Pick all that apply"],
          ["Rating (1–5)", "A score from 1 to 5"],
          ["Email, Phone, Link", "Contact details and web addresses"],
          ["File upload", "A photo or a document, such as a doctor's note"],
          ["Signature", "The person types their name and checks a box to sign"],
          ["Seat (seating chart)", "Where a student sits. Classroom sections only. See " + link("custom-editor-quick-forms", "Quick forms, seating charts and groups")],
          ["Instructions", "Text to read. Nothing to answer"],
        ],
      },
      {
        title: "Choices for a dropdown or checklist",
        steps: [
          ["Add a <strong>Dropdown list</strong> or <strong>Checklist</strong>. Under <strong>Choices</strong>, type each option on its own row.", "forms-field-dropdown-zoom.webp", "Choices, and how a dropdown shows: List, Buttons or Icons."],
          "For a dropdown, choose <strong>Show as</strong>: <strong>List</strong>, <strong>Buttons</strong> or <strong>Icons</strong>. Icons are picked from each choice's words. Select an icon to change it.",
        ],
      },
      {
        title: "Show a field only when it is needed",
        steps: [
          "Select the field, then open <strong>More</strong> in the field's panel.",
          ["Under <strong>Visibility</strong>, choose <strong>Show</strong> or <strong>Hide</strong>, the other field to watch, and the answer."],
          "Select <strong>Done</strong>, then <strong>Save</strong>.",
        ],
        example: "Show <em>Which medication?</em> only when <em>Does your child take medication?</em> is <em>Yes</em>.",
        list: [
          "<strong>Width</strong>: <em>Half</em> puts two short fields side by side.",
          "<strong>Stop using</strong>: hides the field from now on. Answers already given are kept. A field you stopped using shows <em>Not used</em> in the list.",
          "<strong>Delete</strong> (bottom left of the panel) removes the field from the form.",
        ],
      },
    ],
    faq: [
      ["Can I change a field after people have answered?", "Yes. Reword it or add fields at any time. To retire a field without losing its answers, check <strong>Stop using</strong>."],
      ["Why is Seat missing from my list of types?", "Seat is for classroom sections only. Change <strong>Place</strong> to <strong>Classroom</strong> first."],
    ],
    related: ["custom-editor", "custom-editor-build-a-section", "custom-editor-more-options"],
  },

  {
    slug: "custom-editor-more-options",
    title: "More options: deadlines, who is told, who sees answers",
    topic: TOPIC,
    order: 4,
    summary: "Set a deadline, choose how families hear, who is told when a form is sent, who sees the answers, and whether it prints on report cards or gets its own tile.",
    tags: ["deadline", "due date", "required", "notify", "tell", "seen by", "hide from teachers", "protected", "attendance column", "report card", "own tile", "beside each student", "email families"],
    who: WHO_BUILD,
    intro: "Under <strong>More</strong> at the bottom of a section are the choices that change who hears about the form and who sees the answers. You only see the ones that fit where the form lives.",
    sections: [
      {
        title: "Open More",
        steps: [
          ["Open the section and select <strong>More</strong> under the fields. It opens by itself when a choice is already on.", "forms-more-parent.webp", "More, for a parent form."],
        ],
      },
      {
        title: "Deadline and required",
        text: "For parent and student forms.",
        steps: [
          ["Under <strong>Due</strong>, pick a date. Check <strong>Required</strong> to mark the form as required."],
        ],
        note: "Families who haven't filled in a required form are reminded once, two days before the deadline.",
      },
      {
        title: "How families hear",
        text: "For parent forms.",
        steps: [
          ["Under <strong>Notify</strong>, <strong>Notification</strong> is always on. Check <strong>Email</strong> to email families too."],
        ],
        note: "Families are told when the form goes live, and when someone selects <strong>Remind</strong>. <strong>Text</strong> and <strong>WhatsApp</strong> appear once your school switches them on in Management › Products & integrations.",
      },
      {
        title: "Who is told when it is sent",
        steps: [
          ["Under <strong>Tell</strong>, choose <strong>Main teacher</strong>, <strong>Form builders</strong> or both."],
        ],
      },
      {
        title: "After it's sent",
        text: "Under <strong>After it's sent</strong>, ask a manager or a parent to approve or acknowledge the form once it is sent, or just tell someone. See " + link("custom-editor-approvals", "Form approvals") + ".",
      },
      {
        title: "Who sees the answers",
        steps: [
          ["Under <strong>Seen by</strong>, the class's teachers always see the answers. For a classroom or driver form, check <strong>Parents</strong> or <strong>Students</strong> to share them."],
        ],
        warning: "Check <strong>Hide from teachers</strong> for sensitive records such as support plans. Then only people who build forms can open them. The row's pill reads <em>Protected</em>.",
      },
      {
        title: "Report card, attendance column and Beside each student",
        steps: [
          ["<strong>Report card</strong>, then <strong>On report card</strong>, prints each student's answers for the term on their report card. It is for classroom forms collected once, every term or every year.", "forms-more-reportcard-zoom.webp", "On report card, with Beside each student next to it."],
          "<strong>Attendance</strong>, then <strong>On attendance page</strong> (classroom forms collected every day), adds the form as a column on the class's attendance page.",
          "<strong>Students list</strong>, then <strong>Beside each student</strong> (classroom forms), puts the form's icon beside each student in the class's Students list: gray until it is filled in for this term, then your school's color. A tap opens that student's form.",
        ],
      },
      {
        title: "Its own tile",
        steps: [
          ["<strong>Tile</strong>, then <strong>Own tile</strong>, gives the form a place of its own, by name."],
        ],
        list: [
          "Classroom form: an item in Class Tools.",
          "Parent form: a tile on the child's page.",
          "Student form: a tile on the student's dashboard.",
          "Driver form: a card on the driver's page.",
        ],
        note: "Without it, the form sits under <strong>Forms</strong>. <strong>Notes</strong>, the last row, is a note for the people who build forms.",
      },
    ],
    faq: [
      ["Why don't I see some of these rows?", "Each row shows only where it fits. <strong>Due</strong> and <strong>Notify</strong> are for portal forms; <strong>Attendance</strong> is for classroom forms collected every day; <strong>Report card</strong> is not offered for lists that grow or for protected forms."],
      ["Can teachers read a protected form?", "No. <strong>Hide from teachers</strong> limits it to the people who build forms."],
    ],
    related: ["custom-editor", "custom-editor-build-a-section", "custom-editor-answers", "custom-editor-report-remarks"],
  },

  {
    slug: "custom-editor-quick-forms",
    title: "Quick forms, seating charts and student groups",
    topic: TOPIC,
    order: 5,
    summary: "Answer for a whole class on one screen with tap-to-answer forms, arrange a seating chart, and sort students into groups.",
    tags: ["quick form", "seating chart", "student groups", "tap to answer", "seat", "groups", "reading groups", "lunch order"],
    who: "Managers and staff with the <strong>Custom Editor</strong> permission build them. Teachers use them in their class.",
    intro: "A section made only of tap-to-answer fields (Yes / No, dropdown, rating, seat) is <strong>quick</strong>: a teacher answers for every student on one screen. The editor shows <em>Quick</em> under <strong>Collect</strong> when a section qualifies.",
    sections: [
      {
        title: "Student groups",
        steps: [
          "In <strong>Management › Custom editor</strong>, select <strong>New section</strong> and choose <strong>Student groups</strong> under Every day in class. Rename the groups: reading groups, project teams or houses.",
          ["In the class, open <strong>Forms</strong> in Class Tools and choose <strong>Student groups</strong>. The <strong>List</strong> shows a dropdown beside each student.", "forms-class-groups.webp", "List: pick each student's group from a dropdown."],
          ["Select <strong>Groups</strong> to see the groups as columns."],
          ["Tap a student, then tap the group to move them to.", "forms-class-groups-board.webp", "Students with no group sit under No group yet."],
        ],
      },
      {
        title: "A seating chart",
        steps: [
          "Create a section from <strong>Seating chart</strong> in the library. It has one field of the type <em>Seat</em> and its own tile.",
          ["In the class, open <strong>Seating chart</strong> in Class Tools. Students without a seat wait at the top as <strong>Not seated yet</strong>. Tap a student, then tap a seat.", "forms-class-seating.webp", "The front of the room is at the top."],
          ["Tap two seated students to swap them. <strong>+ Row</strong> and <strong>+ Column</strong> make the room bigger."],
        ],
        tip: "Choose how each seat shows: photos or names only. Open the Seat field and set <strong>Show</strong> to <strong>Photos</strong> or <strong>Names</strong>.",
      },
      {
        title: "Icons, words and counts",
        list: [
          "<strong>Icons or words</strong>: in a dropdown field, choose <strong>Show as</strong> and then <strong>Icons</strong>. Each choice gets an icon picked from its words, and you can change it.",
          "<strong>One tap</strong>: the answer you tap lights up and the others fade. Tap it again to clear it.",
          "<strong>A count</strong>: a key above the list shows each answer and how many students have it.",
        ],
      },
      {
        title: "Lunch",
        text: "Lunch is built into attendance, with a plate beside each student's checkbox. You don't need a form for it. See " + link("mark-attendance-for-a-class", "Take attendance") + ".",
        tip: "Want parents to order ahead? Use <strong>Lunch order</strong> from the library. It lives in the parent portal and is asked every week.",
      },
    ],
    faq: [
      ["Why isn't my section quick?", "A quick section has up to four tap-to-answer fields, none of them shown on a condition. Add a text field or a fifth field and it becomes a normal form."],
      ["Can parents see the seating chart?", "Only if you check <strong>Parents</strong> under <strong>Seen by</strong> in More. See " + link("custom-editor-more-options", "More options") + "."],
    ],
    related: ["custom-editor", "custom-editor-classroom-forms", "mark-attendance-for-a-class", "class-page"],
  },

  {
    slug: "custom-editor-classroom-forms",
    title: "Fill in forms in the classroom",
    topic: TOPIC,
    order: 6,
    summary: "Open a class's Forms tab, see who has answered, fill in a form for a student, and see what parents, students and drivers do with theirs.",
    tags: ["forms tab", "fill in a form", "class forms", "done", "not started", "waiting", "behavior log", "entries", "parent forms", "driver forms"],
    who: "Teachers for their own classes, and staff who can open the class. Managers and supervisors see every class.",
    intro: "Each class has a <strong>Forms</strong> tab that lists every form that applies to it and who has answered.",
    sections: [
      {
        title: "Open the Forms tab",
        steps: [
          ["Open the class, then select <strong>Forms</strong> in Class Tools."],
          ["Each form is a button at the top. Choose one."],
          ["Under it, every student shows a status.", "forms-class-tab.webp", "A form, its progress, and one row per student."],
        ],
        list: [
          "<strong>Done</strong> (or <strong>Submitted</strong> for a parent form): an answer is in.",
          "<strong>Waiting</strong>: a parent or student form that has not been sent.",
          "<strong>Not started</strong>: nothing saved yet.",
          "<strong>Find</strong> narrows the list. <strong>Download</strong> saves it as a spreadsheet.",
        ],
      },
      {
        title: "Fill in a form for a student",
        steps: [
          ["Select a student. A panel opens with the form's fields.", "forms-class-fill.webp", "Skills & effort for one student."],
          "Fill in the fields and select <strong>Save</strong>.",
        ],
        note: "A form collected <strong>Every term</strong> or <strong>Every year</strong> starts from the student's last answers, so you change only what is different.",
      },
      {
        title: "Forms that grow",
        text: "A form collected <strong>Any time</strong>, such as a behavior log, keeps a list. Select a student to see their entries, then <strong>Add</strong> a new one. Each entry shows its date and who wrote it, with <strong>Edit</strong> and a delete button.",
        image: "forms-class-behavior.webp",
        caption: "A student's behavior log: one entry per event.",
      },
      {
        title: "Beside each student",
        text: "A form with <strong>Beside each student</strong> on (Report remarks is one) puts its icon next to every name on the class page. Gray means it isn't filled in for this term. Tap it to open that student's form.",
        image: "forms-class-students.webp",
        caption: "The Students list on the class page, with each form's icon beside the names.",
      },
      {
        title: "Parents, students and drivers",
        list: [
          "<strong>Parents</strong> fill in a form from their child's page or from <strong>Requests</strong> on their dashboard. See " + link("parent-forms-and-portfolio", "Forms and your child's portfolio") + ".",
          "<strong>Students</strong> fill in theirs on their <strong>Forms</strong> page. See " + link("student-portal", "The student portal") + ".",
          "<strong>Drivers</strong> find a <strong>Forms</strong> card on their page, for the students on their bus only.",
          "Teachers read what parents and students send but can't change it. If a family hands a form in on paper, a teacher can enter it for them.",
        ],
        note: "The class's main teacher gets a notification each time a parent, student or driver sends a form. Change who hears under <strong>More › Tell</strong>.",
      },
    ],
    faq: [
      ["A form is missing from the class's Forms tab.", "Check the section is <strong>Live</strong>, that it includes this class, and that you can open the class. A form with its own tile is in Class Tools by its name instead."],
      ["Why can't I edit a parent's answer?", "Answers parents and students send are theirs. Staff read them. You can enter an answer for a family only when nothing was sent, such as a paper form."],
    ],
    related: ["custom-editor", "custom-editor-quick-forms", "custom-editor-answers", "class-page"],
  },

  {
    slug: "custom-editor-answers",
    title: "Read and report on a form's answers",
    topic: TOPIC,
    order: 7,
    summary: "See who has answered, download the answers as a spreadsheet, remind families, and build a report on a form in Report Builder.",
    tags: ["answers", "download", "csv", "remind", "reminder", "report", "report builder", "who has not answered", "submitted", "waiting"],
    who: WHO_BUILD + " Teachers read the answers for their own classes.",
    intro: "Every section keeps its answers in one list. Read them, download them, nudge families who haven't answered, and report on them.",
    sections: [
      {
        title: "Open the answers",
        steps: [
          ["In <strong>Management › Custom editor</strong>, select the list icon on the section's row, or open the section and select <strong>Answers</strong>."],
          ["The list shows each student, their status and when it was last saved.", "forms-answers.webp", "A field trip permission: 19 of 30 done."],
          "Select a student to read what was sent. A parent form shows <strong>Submitted</strong> or <strong>Waiting</strong>.",
        ],
      },
      {
        title: "Download the answers",
        steps: [
          "Select <strong>Download</strong>. Managira saves a spreadsheet (CSV): one row per answer with its day, and students who haven't answered marked <em>Not yet</em>.",
        ],
        note: "Cells that start with a formula character are made safe, so opening the file never runs anything.",
      },
      {
        title: "Remind families",
        steps: [
          "For a parent form, select <strong>Remind</strong>. Families who haven't filled it in get a notification, and an email if the form's <strong>Notify</strong> includes it.",
        ],
        note: "A family is reminded once a day at most. A required form also reminds once on its own, two days before its deadline.",
      },
      {
        title: "Report on the answers",
        steps: [
          "Select <strong>Report</strong> on the section. " + link("report-builder", "Report Builder") + " opens on this form with its fields already chosen as columns.",
          "Select <strong>Run</strong>. Save, share or export the report like any other.",
          "Or open <strong>Reports › Report builder</strong>, choose <strong>Students</strong>, then <strong>Custom forms</strong>. Filter by form, class, term or day. Every field of your forms is a column, listed under its form's name.",
        ],
      },
    ],
    faq: [
      ["Does a new term clear the answers?", "No. An Every term section starts a fresh answer each term. Earlier terms keep theirs, and you can still download or report on them. The same is true of each day and each week."],
      ["Who gets a notification when someone sends a form?", "The class's main teacher, the people who build forms, or both. Change it under <strong>More › Tell</strong>."],
    ],
    related: ["custom-editor", "custom-editor-more-options", "report-builder", "custom-editor-classroom-forms"],
  },

  {
    slug: "custom-editor-report-remarks",
    title: "Report remarks: teacher comments through the Custom editor",
    topic: TOPIC,
    order: 8,
    summary: "Write teacher remarks through the Custom editor with tap-to-add suggestions, and add a form's answers to the report card.",
    tags: ["report remarks", "teacher remarks", "remark suggestions", "prints as", "beside each student", "skills and effort", "forms.all", "head teacher remark"],
    who: WHO_BUILD + " Teachers write the remarks.",
    intro: "Every school has a <strong>Report remarks</strong> section in the Custom editor. Each remark prints on the report card in its usual place. Other forms, such as skills and effort, can print on report cards too.",
    sections: [
      {
        title: "The Report remarks section",
        steps: [
          ["Go to <strong>Management › Custom editor</strong> and open <strong>Report remarks</strong>.", "forms-remarks-section.webp", "Teacher's, Conduct, Interest and Attitude remarks, each printing in its own place."],
          "Switch <strong>On</strong> or <strong>Off</strong> at the top to leave remarks out. Answers are kept, and Report settings shows <strong>Turn on</strong> to bring them back.",
        ],
      },
      {
        title: "Add or change a remark",
        steps: [
          ["Select <strong>Add remark</strong>, name it (for example <em>Head Teacher's Remarks</em>) and select <strong>Done</strong>."],
          ["Open a remark to give it <strong>Suggestions</strong>: your school's ready-made remarks, one per line."],
          "Select <strong>Save</strong>.",
        ],
        note: "You can also start from <strong>Report settings</strong>: open <strong>Remarks</strong> and select <strong>+ Add remark</strong> beside Report remarks. The Custom editor opens beside the page.",
      },
      {
        title: "How teachers write them",
        steps: [
          "With <strong>Beside each student</strong> on (it is on in Report remarks), teachers tap the remark icon beside the student on the class page.",
          "They tap a suggestion or type, then save.",
        ],
        note: "Remarks written the old way still print until a form answer replaces them.",
      },
      {
        title: "Add another form to the report card",
        images: [["forms-skills-effort.webp", "Skills & effort for one student: six ratings from Excellent to Needs improvement."]],
        text: "Use this for things you grade every term, like effort, behavior or work habits. <em>Skills &amp; effort</em> is ready-made: six ratings (Effort, Participation, Homework, Punctuality, Works well with others and Follows instructions), each Excellent, Good, Satisfactory or Needs improvement, asked once every term.",
        steps: [
          "Create a section whose <strong>Place</strong> is <strong>Classroom</strong> and that is collected <strong>Every term</strong>. <em>Skills &amp; effort</em> in the library is ready-made.",
          "Open <strong>More</strong> and check <strong>On report card</strong> under <strong>Report card</strong>. Save.",
          "Teachers fill it in for each student on the class's <strong>Forms</strong> tab.",
          "Generate report cards as usual. Each student's answers for the term print under the section's name.",
        ],
        list: [
          "A typed field can print as a remark: open the field and choose <strong>Prints as</strong>, then the remark. The answer prints in that remark's usual place. Each remark can come from one field.",
          "To leave a form off the report cards, uncheck it under <strong>Custom editor forms</strong> in <strong>Report settings › Grading &amp; promotion by class › What prints on report cards</strong>. See " + link("report-settings", "Report settings") + ".",
          "On your own " + link("report-card-templates", "report card template") + ", add the field <code>{{forms.all}}</code> where the answers should print.",
        ],
      },
    ],
    faq: [
      ["Where did the old remark pencil go?", "Teachers keep it until <strong>Beside each student</strong> is on for Report remarks. After that they write remarks from the Students list."],
      ["Where do I add a Head Teacher's remark?", "In the Custom editor on Report remarks, select <strong>Add remark</strong>. Report settings has a <strong>+ Add remark</strong> link to the same place."],
    ],
    related: ["custom-editor", "report-card", "report-settings", "report-card-templates"],
  },
  {
    slug: "custom-editor-website-forms",
    title: "Add a form to your school website",
    topic: TOPIC,
    order: 9,
    summary: "Make a form in the Custom editor, show its button on your school website, and read what visitors send.",
    tags: ["website form", "public form", "contact form", "school website", "inquiry form", "visitor form", "spam", "custom editor", "button"],
    who: WHO_BUILD,
    intro: "A form that lives on your school website lets visitors (families thinking of joining, volunteers, anyone) send you answers without signing in. You make it in the Custom editor, and its button shows on your website.",
    sections: [
      {
        title: "Make the form",
        steps: [
          "Go to <strong>Management › Custom editor</strong> and select <strong>Create New Section</strong>, then a blank section.",
          "Name it, and under <strong>Place</strong> choose <strong>School website</strong>. There are no classes to pick: every visit is one answer.",
          "Add fields. A website form offers short and long text, number, date, email, phone, dropdown, Yes / No and checklist. File uploads are not offered, so nothing can be uploaded to your school.",
          "Open <strong>More</strong>. <strong>Show a button on the website</strong> is on; type the <strong>Button text</strong> you want (it uses the form's name if you leave it empty). Keep <strong>Form builders hear when someone sends it</strong> on to get a bell notice.",
          "Switch the section to <strong>Live</strong> and select <strong>Save</strong>.",
        ],
        note: "The button shows in a strip above the footer of your website, whichever design you use. <strong>Management › School website</strong> lists your forms with an <strong>Open</strong> link to try each one.",
      },
      {
        title: "Read the answers",
        steps: [
          "In the Custom editor, select the <strong>Answers</strong> icon on the form (or the bell notice).",
          "Answers are listed newest first, a page at a time. New ones are highlighted.",
          "Use <strong>Mark read</strong>, <strong>Spam</strong> or <strong>Delete</strong> on an answer, or <strong>Download as CSV</strong> for a spreadsheet (answers marked as spam are left out).",
        ],
        note: "Only people with the <strong>Custom Editor</strong> permission can read the answers. They never appear in a classroom or a portal.",
      },
      {
        title: "How spam is kept out",
        list: [
          "The page quietly checks that a person is sending it (nothing to click), and each network can send only a few forms an hour.",
          "A form takes at most 200 answers a day. After that visitors are asked to come back tomorrow, and form builders are told once.",
          "Only your form's own fields are accepted, every answer has a length limit, and required fields and email, phone, date and number answers are checked.",
          "Managira never emails the visitor a confirmation, so the form can't be used to send mail to other people. It also keeps only a scrambled version of the visitor's network address, never the address itself.",
        ],
      },
    ],
    faq: [
      ["Can a visitor upload a file?", "No. Website forms have no file fields."],
      ["Why doesn't the button show?", "Check that the section is <strong>Live</strong>, <strong>Place</strong> is <strong>School website</strong>, <strong>Show a button on the website</strong> is on, and your school has the School Website."],
      ["Will the visitor get an email?", "No. They see a thank-you message on the page."],
    ],
    related: ["custom-editor", "custom-editor-answers", "custom-editor-fields"],
  },
  {
    slug: "custom-editor-payments",
    title: "Take payment on a form",
    topic: TOPIC,
    order: 10,
    summary: "Add a price to a parent or student form (a fee, a lunch, a shirt size) and have each answer become a bill on the child's account.",
    tags: ["payment field", "form payment", "pay on a form", "lunch order", "shirt sizes", "trip fee", "pay now", "add to bills", "custom editor"],
    who: WHO_BUILD,
    intro: "A parent or student form can ask for money. Each answer becomes one bill on that child's account in Finance (PayGira), and the family pays it like any other bill. The amount is always worked out by Managira from the prices you set, never from anything typed into the page.",
    sections: [
      {
        title: "Add a Payment field",
        steps: [
          "In the Custom editor, open a form that a <strong>Parent</strong> or <strong>Student</strong> fills in and select <strong>Add field › Payment</strong>.",
          "Choose <strong>One price</strong> (for example a $12.50 trip fee) or <strong>Price for each choice</strong> (one line per choice, like <em>Medium | 18</em>).",
          "Tick <strong>Ask how many</strong> if families can order more than one, and set the most they can order.",
          "Open <strong>More</strong> and under <strong>Take payment</strong> choose <strong>Add to the child's bills</strong>, or <strong>Pay now</strong> (parents only), which takes the parent straight to the payment panel after they send the form.",
        ],
        note: "Payment fields are offered only in parent and student forms, and only where your school has Finance (PayGira). A form can have more than one Payment field; the bill is their total.",
      },
      {
        title: "What happens to the bill",
        list: [
          "One bill is made for each answer, named after the form. A form that repeats makes one for each period's answer.",
          "If the family changes their answer before paying anything, the bill changes with it. If they delete it, the bill is cancelled.",
          "Once any money has been paid on a bill, it never changes. Staff can correct the bill in Finance.",
          "If staff fill in a paper form for a family, no bill is made.",
          "Money lands where all your parent payments go, and appears under <strong>Finance (PayGira) › Payments</strong>.",
        ],
      },
    ],
    faq: [
      ["Can a family type their own amount?", "No. The amount always comes from the prices you set in the form."],
      ["Where is the Payment field?", "It shows only in forms that a parent or student fills in, and only once Payments on forms is turned on for your school."],
    ],
    related: ["custom-editor", "custom-editor-fields", "paygira-bills"],
  },
  {
    slug: "custom-editor-approvals",
    title: "Form approvals: ask people to approve, acknowledge or be told",
    topic: TOPIC,
    order: 11,
    summary: "After a form is sent, ask a manager to approve it, a parent to acknowledge it, or just tell someone. Up to five steps, in order, with a trail.",
    tags: ["approval", "form approval", "approve", "acknowledge", "decline", "workflow", "discipline form", "permission", "after it's sent", "steps", "waiting for you", "custom editor"],
    who: WHO_BUILD + " Anyone a step is for answers it: staff, parents and students.",
    intro: "A form can do more than collect answers. You can say what happens after it is sent: a manager approves it, then a parent acknowledges it, for example. Each step asks one person (or a group, like a form's parents) to do one thing, and the form shows where it has got to. Approvals are offered to schools that have them turned on.",
    sections: [
      {
        title: "What a step can do",
        table: [
          ["Step", "What happens"],
          ["<strong>Ask to approve</strong>", "The person approves or declines. Declining stops everything and tells whoever sent the form. They must add a short note."],
          ["<strong>Ask to acknowledge</strong>", "The person confirms they have read it. The form waits until they do."],
          ["<strong>Just tell</strong>", "The person is told and the form moves on at once. Nobody has to answer."],
        ],
      },
      {
        title: "Who a step is for",
        list: [
          "<strong>A person</strong> from your staff.",
          "<strong>A role</strong>: any manager, any supervisor, or one of your school's own roles. The first person to answer settles the step.",
          "<strong>The class's main teacher</strong>.",
          "<strong>The person who filled it in</strong> (not for Ask to approve: nobody approves their own form).",
          "<strong>The student</strong>, who needs a student portal account to answer.",
          "<strong>The student's parents</strong>. Any one parent can answer for the family.",
        ],
        note: "The form is always about one student, so \"the student\" and \"the student's parents\" are the student the answer is for.",
      },
      {
        title: "Set it up in five steps",
        images: [["form-approvals-editor-zoom.webp", "After it's sent: ask a manager to approve, then the parents to acknowledge."]],
        steps: [
          ["Open the form in <strong>Management › Custom editor</strong> and select <strong>More</strong>. The row is called <strong>After it's sent</strong>. It shows for forms that staff, a parent or a student fill in."],
          ["Select an example to start from (<strong>Approval then parent acknowledges</strong>, <strong>Manager approves</strong> or <strong>Tell the principal</strong>), or select <strong>+ Add a step</strong>."],
          ["For each step choose what happens, who it is for, and (if you like) a short message. The message goes in the email and shows in the pop-up. Clear <strong>Email them</strong> if the person should only get a notification."],
          ["Check the one-line summary under the steps, for example <em>Staff fill it in → A manager approves → The parents acknowledge</em>. Use the arrows to reorder a step and the × to remove one."],
          ["Choose <strong>Remind after</strong> (3 days to start) and select <strong>Save</strong>."],
        ],
        note: "You can have up to five steps. Forms on your school website and drivers' forms can't have steps.",
      },
      {
        title: "Examples",
        table: [
          ["Form", "Steps"],
          ["A discipline report written by a teacher", "Ask a manager to approve, then ask the parents to acknowledge."],
          ["A field trip request from a parent", "Ask the main teacher to approve."],
          ["A health office visit", "Just tell the principal."],
          ["A student's device agreement", "Ask the student to acknowledge, then ask a manager to approve."],
        ],
      },
      {
        title: "What each person sees",
        images: [["form-approvals-waiting.webp", "Waiting for you lists the forms that need your answer."], ["form-approvals-popup.webp", "The approver sees the answers and chooses Approve or Decline."], ["form-approvals-parent.webp", "A parent sees it under Waiting for you on the child's Forms page."]],
        list: [
          "<strong>Staff</strong> get a bell notice (and an email, if the step has one) with a link. It opens a small pop-up with the form, who sent it, the answers, and the buttons. Everything waiting for you is also listed on the <strong>Waiting for you</strong> page and at the top of the class's <strong>Forms</strong> tab.",
          "<strong>Parents</strong> get a bell notice and an email. The step is listed under <strong>Requests</strong> and at the top of their child's <strong>Forms</strong> page, and opens the same pop-up.",
          "<strong>Students</strong> see it under <strong>Requests</strong> and on their <strong>Forms</strong> page, and get an email if their portal account has one.",
          "The person asked only sees this one answer, and only the answers the form allows. They do not need the Custom Editor permission.",
        ],
        warning: "Parents and students who are asked to approve or acknowledge a form can read its answers, even if the form is not otherwise shared with them. Check the answers are ones you want families to see.",
      },
      {
        title: "What the person who sent it sees",
        text: "In the answers (the student's form in the classroom, or Answers in the editor) each answer shows its status and trail, for example <em>Waiting for Dana Lee to approve</em>, then <em>Approved by Dana Lee, Dec 3</em>.",
        list: [
          "While a form is waiting for approval, or after it is approved, the person who sent it can't change the answers. Someone who builds forms can.",
          "<strong>Download</strong> adds a <strong>Status</strong> column for forms that have steps.",
          "Every approval, decline, acknowledgment, skip and move is in the activity log.",
        ],
      },
      {
        title: "If someone declines",
        text: "The steps stop. The person who sent the form and the form's owner are told, with the note. The sender can change the answers and send the form again, and the steps start again from the first one. The trail keeps the earlier decline.",
      },
      {
        title: "Reminders and stuck steps",
        list: [
          "A step that has been waiting for the number of days you chose sends one reminder to each person still to answer.",
          "If nobody can answer a step (the person is on hold or no longer on staff, a role has no one, a student has no portal account), the step is skipped, the trail says why, and the form's owner is told.",
          "If someone answers after they have been put on hold or lost access to the form, the step does not count.",
          "Someone who builds forms can open the answer, select <strong>Ask someone else</strong> to move a stuck step to another person, <strong>Skip this step</strong>, or <strong>Start over</strong>. Each asks for a reason, and the reason goes in the trail.",
        ],
      },
      {
        title: "Protected forms",
        text: "If a form is protected (Hide from teachers), only people who build forms can read its answers. So only a person who builds forms can be asked to approve or acknowledge it. Managira tells you when you save if a step does not fit. Just tell steps are fine: a notice never carries the answers.",
      },
    ],
    faq: [
      ["Can Mira approve a form for me?", "No. Approving, declining and acknowledging are always done by the person asked, themselves."],
      ["What if two people answer at the same moment?", "Only the first answer counts. The other person is told it was already settled."],
      ["What happens to forms that were sent before I added steps?", "Nothing. Steps start for answers sent after you save them. Changing the steps later only affects answers sent after that."],
      ["Can I edit a form's answers after it is approved?", "People who build forms can. The trail records that the answers changed. Select <strong>Start over</strong> to ask everyone again."],
      ["Do the emails come from my school?", "Yes. They are sent as your school, via Managira, and replies go to your school. They are never marked as optional, so nobody can switch them off."],
      ["Can a step be for someone from another school?", "No. Steps are only for your own school's staff, students and parents."],
    ],
    related: ["custom-editor", "custom-editor-more-options", "custom-editor-answers", "custom-editor-classroom-forms"],
  },
];
