"use strict";

// Products & integrations: the two portals (Products tab). Mira has its guide in mira.js,
// Transportation in transportation.js, WhatsApp in communication.js, the rest in integrations.js.
const link = (slug, text) => `<a href="/legal/user-documentation/${slug}">${text}</a>`;
const WHO = "Managers, and staff a manager has given the <strong>Products & integrations</strong> permission (under <strong>Manage Settings</strong> on the staff form).";

module.exports = [
  {
    slug: "turn-on-the-student-portal",
    title: "Turn on the student portal and invite students",
    topic: "Products & integrations",
    order: 2,
    summary: "Switch on the student portal for your school, choose which classes use it, invite students by email, and fix the usual sign-in problems.",
    tags: ["student portal", "turn on student portal", "activate student portal", "invite students", "portal email", "student sign in", "student password", "reset student password", "send portal emails"],
    who: WHO,
    intro: "The student portal gives each student their own sign-in to see their classes, grades, calendar and bus, and to take online tests in the Testing Room. Three things must be true for a student: the school's portal is on, their class's <strong>Student portal</strong> switch is on, and they have an email address and an invitation.",
    sections: [
      {
        title: "Turn it on for the school",
        steps: [
          ["Go to <strong>Management › Products & integrations</strong> and open the <strong>Products</strong> tab."],
          ["Find <strong>Student portal</strong>, open its <strong>⋮</strong> menu and choose <strong>Activate</strong>."],
          ["Type your own password in <strong>Confirm Password</strong> and select <strong>Continue</strong>. The status changes to <strong>Active</strong>."],
        ],
        note: "The student portal is part of the standard plans. On a plan that includes it, there is no charge for switching it on. If your price is by seat, each student who can sign in counts as a seat. <strong>Billing & plan</strong> in Settings shows what applies.",
      },
      {
        title: "Choose which classes use it",
        text: "Each class has a <strong>Student portal</strong> switch in " + link("class-settings", "Class settings") + ". It is on until someone turns it off. A class with it off has no invite button, and its students can't be invited. You can also decide, class by class, what students see under <strong>Share with</strong>.",
      },
      {
        title: "Invite students",
        steps: [
          ["Check each student has an email address on their record. Only students with one can be invited."],
          ["Invite one student: open their page and select <strong>Invite to student portal</strong>. After the first invitation the button says <strong>Reset portal password</strong>."],
          ["Invite several: in <strong>Admissions › All Students</strong>, tick the students and select <strong>Send Portal Emails</strong>. Or select the padlock on a student's row."],
          ["Each student gets an email with a link to choose a password. Then they sign in at your school's student sign-in page. See " + link("student-portal", "The student portal") + "."],
        ],
      },
      {
        title: "Check it works",
        steps: [
          "Open a student's page. A green <strong>Portal</strong> badge appears beside their name once they have signed in.",
          "Ask a student to sign in. They land on their home page with tiles for their classes and tests. See " + link("student-portal", "The student portal: your home page") + ".",
        ],
      },
      {
        title: "If something goes wrong",
        table: [
          ["What you see", "What to do"],
          ["The student page has no invite button", "The school's student portal is off, or the class's <strong>Student portal</strong> switch is off. Switch on whichever is off."],
          ["\"The student portal isn't turned on for this student's class. Turn it on in the class's Class settings.\"", "Open the class's settings and switch <strong>Student portal</strong> on."],
          ["The invite email doesn't go", "The student has no email address. Add one with <strong>Edit</strong>."],
          ["The link in the email has run out", "Select <strong>Reset portal password</strong> to send a new one."],
          ["The student sees \"Student Portal is currently deactivated for this school. Please contact your school administrator.\"", "The school switched the portal off. Activate it again."],
          ["\"Your student account could not be found for this school.\"", "The student was removed or moved. Check their record in All Students."],
        ],
      },
      {
        title: "Turn it off",
        text: "Open the <strong>Student portal</strong> item, then its <strong>⋮</strong> menu, choose <strong>Deactivate</strong> and confirm with your password. Students are signed out and see the message above. Nothing is deleted: their passwords, grades and invitations are kept, and switching it back on gives everyone their access again.",
      },
    ],
    faq: [
      ["Do students need a separate password?", "Yes, their own, chosen from the invitation email. A student can't use a parent's sign-in."],
      ["Can I switch the portal off for one class only?", "Yes. Turn off that class's <strong>Student portal</strong> switch in Class settings. Nothing else changes."],
      ["Does it cost extra?", "It is included in the standard plans. On a plan that doesn't include it, it is a monthly add-on counted by student who can sign in. See " + link("products-and-integrations", "Products & integrations") + "."],
      ["What can students see?", "That is decided class by class under <strong>Share with</strong> in Class settings. See " + link("student-portal", "The student portal") + "."],
    ],
    related: ["student-portal", "class-settings", "student-page", "products-and-integrations", "turn-on-the-parent-portal"],
  },

  {
    slug: "turn-on-the-parent-portal",
    title: "Turn on the parent portal and invite parents",
    topic: "Products & integrations",
    order: 3,
    summary: "Switch on the parent portal for your school, send parents their setup email, check it works and fix the usual sign-in problems.",
    tags: ["parent portal", "turn on parent portal", "activate parent portal", "invite parents", "send setup", "guardian portal", "parent password", "parent sign in", "setup pending"],
    who: WHO,
    intro: "The parent portal gives each parent or guardian their own sign-in to follow every child: grades the teacher has posted, attendance, bills, the bus, forms and messages. A parent needs the school's portal on, a parent record with an email address, and a setup email.",
    sections: [
      {
        title: "Turn it on for the school",
        steps: [
          ["Go to <strong>Management › Products & integrations</strong> and open the <strong>Products</strong> tab."],
          ["Find <strong>Parent portal</strong>, open its <strong>⋮</strong> menu and choose <strong>Activate</strong>."],
          ["Type your own password in <strong>Confirm Password</strong> and select <strong>Continue</strong>. Managira says \"The parent portal is on. Parents can sign in.\""],
        ],
        note: "The parent portal is part of the standard plans. On a plan that includes it, there is no charge for switching it on. If your price is by seat, each parent who can sign in counts as a seat. A school that has never chosen follows its plan, so a school on a plan that includes it can already have it on. <strong>Billing & plan</strong> in Settings shows what applies.",
      },
      {
        title: "Invite parents",
        steps: [
          ["Add the parent with their child, and give them an email address. See " + link("create-manage-parent", "Create and manage a parent") + "."],
          ["By default the setup email is sent when a parent is added with a student. A manager can turn this off under <strong>Settings › Notifications › For the whole school</strong> (<strong>Auto-send parent portal password setup invite</strong>). With it off, send the email yourself."],
          ["To send or resend it yourself, open the parent in <strong>Management › Parents & guardians</strong> and select <strong>Send setup</strong>. For a parent who is already <strong>Active</strong> the button says <strong>Send reset</strong>."],
          ["The parent opens the email, chooses a password and signs in. Then they sign in with their email and password, and a code emailed to them. See " + link("parent-sign-in", "Sign in as a parent") + "."],
        ],
      },
      {
        title: "What parents see",
        text: "The school decides, class by class, what families see under <strong>Share with</strong> in " + link("class-settings", "Class settings") + ". A parent sees only their own children. See " + link("parent-portal", "The parent portal") + ".",
      },
      {
        title: "Check it works",
        steps: [
          "In <strong>Parents & guardians</strong>, the <strong>Portal</strong> column reads <strong>Setup pending</strong> once invited and <strong>Active</strong> after the parent sets a password. Use the <strong>Portal</strong> filter to list the ones still pending.",
          "Ask a parent to sign in. Their home page shows a card for each child.",
        ],
      },
      {
        title: "If something goes wrong",
        table: [
          ["What you see", "What to do"],
          ["The <strong>Send setup</strong> button is missing or does nothing", "The parent's record has no email address. Add one."],
          ["\"Parent portal access is not enabled for this school.\"", "The school's parent portal is off. Switch it on."],
          ["Setup stays on <strong>Setup pending</strong>", "The parent hasn't used the link, or it ran out. Select <strong>Send setup</strong> again, or the parent can use <strong>Forgot password</strong>."],
          ["Two parents share one email address", "Each parent needs their own email address to sign in. Give the second parent their own."],
          ["A parent says a child is missing", "Check the link in <strong>Parents & guardians</strong>, and whether the child's class shares that item with parents."],
        ],
      },
      {
        title: "Turn it off",
        text: "Open the <strong>Parent portal</strong> item, then its <strong>⋮</strong> menu, choose <strong>Deactivate</strong> and confirm with your password. Managira says \"The parent portal is off. Parents can't sign in until you turn it on.\" Nothing is deleted: parent records, links and passwords stay, and switching it back on restores access.",
      },
    ],
    faq: [
      ["Do parents with children at several Managira schools need several accounts?", "No. See " + link("parent-children-at-several-schools", "Children at several schools: one sign-in") + "."],
      ["Does it cost extra?", "It is included in the standard plans. On a plan that doesn't include it, it is a monthly add-on counted by parent who can sign in. See " + link("products-and-integrations", "Products & integrations") + "."],
      ["Can parents pay bills in the portal?", "Yes, once your school sets up online payments. See " + link("paygira-online-payments-setup", "Set up online payments") + "."],
      ["Will parents still get emails and texts when the portal is off?", "Yes. Emails, texts and WhatsApp go out as before. Only the sign-in and the pages behind it close."],
    ],
    related: ["parent-portal", "parent-sign-in", "create-manage-parent", "class-settings", "products-and-integrations", "turn-on-the-student-portal"],
  },
];
