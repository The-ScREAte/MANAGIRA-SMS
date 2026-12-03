"use strict";

// PayGira & payments: Finance (PayGira), in the ☰ menu, has four places (Families, Bills, Payments, Settings),
// plus automatic payments, split bills, yearly agreements and collecting fees in a class.
// Pictures from an earlier design were taken out; new ones are captured from the local test copy.
const WHO_MAIN = "Managers, and staff given <strong>PayGira</strong> › <strong>Main PayGira</strong>.";
const doc = (slug) => `/legal/user-documentation/${slug}`;
const link = (slug, text) => `<a href="${doc(slug)}">${text}</a>`;

module.exports = [
  {
    slug: "set-up-paygira-bills-collections-and-guardian-payments",
    title: "PayGira: get started, send a bill and get paid",
    topic: "PayGira & payments",
    order: 1,
    summary: "Open Finance (PayGira), see its four places, send your first bill and see how families pay.",
    tags: ["paygira", "finance", "school fees", "tuition", "bills", "online payments", "guardian payments", "get paid", "stripe", "set up", "fees", "families", "overview"],
    featured: true,
    who: WHO_MAIN + " Setting up where parent payments go needs <strong>PayGira Settings</strong>.",
    intro: "PayGira is how your school bills families and gets paid. You send a bill, parents pay online or at the office, and every payment updates balances and gives them a receipt.",
    sections: [
      {
        title: "Where it is in the menu",
        steps: [
          ["Open the <strong>☰</strong> menu and select <strong>Finance (PayGira)</strong>. It shows only for people who have been given PayGira."],
          "It has four places, shown as tabs: <strong>Family accounts</strong>, <strong>Bills</strong>, <strong>Payments</strong> and <strong>Settings</strong>.",
        ],
        table: [
          ["Place", "What it is for", "Guide"],
          ["<strong>Family accounts</strong>", "Who owes and who has paid. Open a student to see their bills and payments.", link("paygira-student-ledger", "Families: who owes and who paid")],
          ["<strong>Bills</strong>", "One list of every bill: once, repeating, installments and yearly agreements.", link("paygira-bills", "Bills")],
          ["<strong>Payments</strong>", "Every payment, with receipts, class collections to sign off, and payouts.", link("paygira-payments-arrears-and-payouts", "Payments and payouts")],
          ["<strong>Settings</strong>", "Where parent payments go, how families pay and options.", link("paygira-settings", "PayGira settings")],
        ],
      },
      {
        title: "Send your first bill",
        steps: [
          ["Open <strong>Family accounts</strong> or <strong>Bills</strong> and select <strong>+ New bill</strong>."],
          "Say what it is for, enter the amount, choose the due date and who it is for, and choose how often it repeats.",
          "Save it. Each parent is emailed an invoice and sees the bill on their Finance page.",
        ],
        example: "<em>Spring field trip, Science Museum, $35 each, due March 6, for 6th Grade.</em> Parents of 6th Grade students see it right away and can pay online.",
        tip: link("paygira-bills", "Bills") + " explains every option, including late fees and installments.",
      },
      {
        title: "How families pay",
        steps: [
          "Parents open <strong>Finance (PayGira)</strong> in the parent portal. Each child's bills and what is due are listed.",
          "They pay online, using the ways your school offers, or pay at the office. The payment updates the balance and they get a receipt by email.",
          "A parent can turn on automatic payments so each bill is paid on its due date. See " + link("paygira-autopay-and-split-bills", "Automatic payments and split bills") + ".",
        ],
        tip: "To nudge a family, open the student on <strong>Family accounts</strong> and select <strong>Email a payment request</strong>.",
      },
      {
        title: "Set up online payments",
        text: "Parents can pay online once your school has connected its Stripe account. Until then, bills can still be paid at the office and recorded by staff. See " + link("paygira-online-payments-setup", "Set up online payments") + ".",
      },
    ],
    faq: [
      ["Why can't parents pay online?", "Online payment opens once the school's Stripe account is connected in <strong>Settings</strong> on the Finance page. Until then parents see the other ways your school takes payment."],
      ["Why is the menu item missing for me?", "Finance (PayGira) appears for managers and for staff given <strong>PayGira</strong> in Users / Employees. A teacher who collects fees in class gets <strong>Classroom PayGira</strong> and sees <strong>Finance (PayGira)</strong> in their class instead. See " + link("paygira-class-collection", "Collect fees in your class") + "."],
      ["Can parents use Venmo or PayPal?", "Not at the moment. Parents can pay by card, bank account and the other ways your school offers, or pay at the school office."],
      ["Does Managira store card numbers?", "No. Cards are handled by Stripe. Managira keeps only the card brand and last four digits."],
      ["Where does the money go?", "See " + link("paygira-where-does-the-money-go", "Where does the money go?") + "."],
    ],
    related: ["paygira-bills", "paygira-student-ledger", "paygira-payments-arrears-and-payouts", "paygira-settings", "paygira-online-payments-setup", "parent-pay-bills"],
  },
  {
    slug: "paygira-online-payments-setup",
    title: "Set up online payments",
    topic: "PayGira & payments",
    order: 2,
    summary: "Connect Stripe, choose the ways families can pay, the service fee, bank details and automatic payments.",
    tags: ["set up online payments", "connect stripe", "stripe account", "ways to pay", "ach", "bank transfer details", "autopay", "get started paying online"],
    who: "Managers, and staff given <strong>PayGira Settings</strong>. Connecting Stripe needs <strong>Billing &amp; Plan</strong> and asks for your password.",
    intro: "Everything is on one page, <strong>Finance (PayGira) › Settings</strong>. Each switch saves the moment you flip it.",
    sections: [
      {
        title: "1. Connect Stripe (Receiving money)",
        steps: [
          ["Under <strong>Receiving money</strong>, select <strong>Connect</strong> and confirm your password. Stripe's steps open in a window on the same page (about 5 minutes)."],
          "Select <strong>Check it works</strong>. Each line should have a tick; one that doesn't says what to do.",
          "The Stripe line then shows where your money is paid (your bank and its last 4 digits). <strong>Bank account</strong> opens the window where you choose the bank account or debit card Stripe pays into, and see deposits. The first time, Stripe may text you a code.",
        ],
        note: "Parents' payments go to your school's own Stripe account, and Stripe pays them into your bank. Schools in a district each receive their own. Online admission fees go to the same account; <strong>Admission settings</strong> links here.",
      },
      {
        title: "2. Choose how families pay",
        text: "Under <strong>Families can pay with</strong>, switch each way on or off: card (always on), bank account (ACH), Apple Pay and Google Pay, and more once Stripe is connected. <strong>Bank transfer</strong> shows your bank details to families when it's on; when a parent taps <strong>I sent the transfer</strong>, the school is told and records the payment once the money is there.",
      },
      {
        title: "3. Options",
        text: "Switches for who pays the service fee, automatic payments (and whether they're required), split bills between parents, yearly agreements and a note on invoices. See " + link("paygira-autopay-and-split-bills", "Automatic payments and split bills") + ".",
      },
    ],
    faq: [
      ["Do I need a card to receive money?", "No. Parents' payments go to your bank through Stripe. Cards are for money the school pays: your Managira plan and payouts to staff and vendors."],
      ["How do I know it works?", "Select <strong>Check it works</strong> on Settings. While Managira is in test mode you can also send a $1 test payment, which reaches your account and is refunded at once. Otherwise, pay a small bill yourself as a parent."],
      ["Settings says \"Test mode: no real money moves\". What does that mean?", "Managira is checking payments, so only test cards work and no real money moves. Contact support if you see it and expect real payments."],
      ["Why does my school need its own Stripe account?", "Parents' money goes straight to it, never through Managira. Stripe checks who your school is and pays out to your bank on its usual schedule."],
    ],
    related: ["paygira-settings", "paygira-where-does-the-money-go", "paygira-autopay-and-split-bills"],
  },
  {
    slug: "paygira-where-does-the-money-go",
    title: "Where does the money go?",
    topic: "PayGira & payments",
    order: 3,
    summary: "Parent payments go to your school's own Stripe account. Payouts are charged to your school's card.",
    tags: ["where does the money go", "where parent payments go", "stripe account", "payouts card", "deposit", "bank account"],
    who: WHO_MAIN,
    intro: "Two kinds of money move through PayGira, and they go different ways.",
    sections: [
      {
        title: "What parents pay you",
        text: "Parent payments go to <strong>your school's own Stripe account</strong>, connected in <strong>Settings › Receiving money</strong>, and Stripe pays it into your bank. Managira does not hold it for you.",
      },
      {
        title: "What you pay out",
        text: "Payouts (<strong>Payments › Payouts</strong>) are charged to <strong>the school's card on file</strong>. The person you pay is emailed a notice. Managira does not send money to their bank.",
      },
    ],
    faq: [
      ["Can I change the account that receives payments?", "Yes. In Settings, select <strong>Bank account</strong> beside Stripe to choose where it is paid."],
    ],
    related: ["paygira-online-payments-setup", "paygira-payments-arrears-and-payouts"],
  },
  {
    slug: "paygira-student-ledger",
    title: "Families: who owes and who paid",
    topic: "PayGira & payments",
    order: 4,
    summary: "See who owes and who paid, open a student's bills and payments, record a payment and ask a family to pay.",
    tags: ["families", "student ledger", "who owes", "overdue", "request payment", "email a payment request", "invoice", "receipt", "pay link", "record a payment", "overdue balances", "term"],
    who: "Managers, and staff given <strong>PayGira</strong>.",
    intro: "<strong>Family accounts</strong> is the first place in Finance (PayGira). It shows each student's balance and what to do about it.",
    sections: [
      {
        title: "Read the page",
        steps: [
          ["Go to <strong>☰ › Finance (PayGira) › Family accounts</strong>."],
          "The totals at the top show as <strong>***</strong> until you select the eye beside the title.",
          "The term picker beside <strong>+ New bill</strong> shows this term and the two before it.",
        ],
      },
      {
        title: "Find a family",
        list: [
          "<strong>Owes</strong>, <strong>Overdue</strong>, <strong>Paid</strong> or <strong>All</strong> narrows the list. <strong>Overdue</strong> means 30 days or more.",
          "Choose a <strong>class</strong>, or type in the search box.",
        ],
      },
      {
        title: "Open a student",
        text: "Select a row. The student's panel shows:",
        list: [
          "<strong>Bills</strong>, each with an <strong>Invoice</strong> link.",
          "<strong>Payments</strong>, each with a <strong>Receipt</strong> link.",
          "<strong>Record a payment</strong> for cash, checks and other payments taken at school.",
          "<strong>Email a payment request</strong>: one email to the family listing every bill they owe. <strong>Copy pay link</strong> gives you the link to send another way.",
          "Notes for the office, <strong>Who pays</strong> and the family's automatic payments, with <strong>Turn off</strong>. See " + link("paygira-autopay-and-split-bills", "Automatic payments and split bills") + ".",
        ],
      },
      {
        title: "Email, download or report",
        steps: [
          "Select <strong>More</strong> at the top.",
          "<strong>Email parents</strong> writes to families. <strong>Download</strong> saves the list. <strong>Reports</strong> opens Report Builder.",
        ],
      },
    ],
    faq: [
      ["The totals show ***.", "They are hidden until you select the eye beside the page title, so they are not on show when someone looks over your shoulder."],
      ["Where did Overdue balances go?", "It is a filter on <strong>Family accounts</strong> now."],
    ],
    related: ["paygira-bills", "paygira-payments-arrears-and-payouts", "paygira-autopay-and-split-bills"],
  },
  {
    slug: "paygira-bills",
    title: "Bills: create, choose who pays, edit and repeat",
    topic: "PayGira & payments",
    order: 5,
    summary: "Create a bill once or repeating, in installments or as a yearly agreement. Add late fees, edit it and remind families.",
    tags: ["bills", "new bill", "tuition", "field trip fee", "uniform", "repeating bills", "installments", "late fee", "how do i create a bill", "saved bills", "cancel a bill"],
    who: "Managers, and staff given <strong>PayGira</strong>. Deleting a bill needs <strong>Cancel &amp; Delete Bills</strong>.",
    intro: "A bill is something your school charges: tuition, a field trip, a uniform. You decide who pays, how much and when.",
    sections: [
      {
        title: "The Bills list",
        steps: [
          ["Go to <strong>☰ › Finance (PayGira) › Bills</strong>."],
          "One list holds every bill. Filter it by <strong>Once</strong>, <strong>Repeating</strong>, <strong>Installments</strong> or <strong>Yearly agreements</strong>.",
        ],
      },
      {
        title: "Create a bill",
        steps: [
          ["Select <strong>+ New bill</strong>."],
          "Fill in what it is for, the amount, the due date and who it is for (everyone, classes or chosen students).",
          "Choose how often: once, repeating or in installments. Select <strong>Create</strong>. Each parent is emailed their invoice.",
        ],
      },
      {
        title: "Bills from forms",
        list: [
          "A Custom editor form can take payment. Each family answer becomes a bill on the child's account, named after the form. See " + link("custom-editor-payments", "Take payment on a form") + ".",
          "Once any money has been paid on one of these bills, it stays as it is.",
        ],
      },
      {
        title: "More options",
        list: [
          "<strong>Late fee</strong>: added when a bill passes its due date.",
          "<strong>Ways to pay</strong>: limit the ways families can pay this bill.",
          "<strong>Where the money goes</strong>.",
          "<strong>Collected in class by</strong>: teachers who take cash for this bill. See " + link("paygira-class-collection", "Collect fees in your class") + ".",
          "<strong>Email each parent their invoice</strong>.",
          "<strong>Saved bills</strong>: reuse a bill you have made before.",
        ],
      },
      {
        title: "Sibling and staff discounts",
        text: "If you set up discounts in " + link("paygira-settings", "PayGira settings") + ", New bill shows who gets one and what they will owe before you create it.",
      },
      {
        title: "Open a bill",
        text: "Select a bill to see who still owes. From there you can send a reminder, edit it or cancel it. A bill can be deleted only while nothing on it has been paid.",
      },
      {
        title: "Yearly agreements",
        text: "A yearly agreement asks each family to choose how to pay and sign. See " + link("paygira-yearly-agreements", "Yearly agreements") + ".",
      },
    ],
    faq: [
      ["Why can't I delete a bill?", "Once anything is paid on it, cancel it instead. Deleting works only while nothing is paid."],
      ["Can parents split a bill between them?", "Yes. See " + link("paygira-autopay-and-split-bills", "Automatic payments and split bills") + "."],
    ],
    related: ["paygira-student-ledger", "paygira-yearly-agreements", "paygira-class-collection", "paygira-settings"],
  },
  {
    slug: "paygira-yearly-agreements",
    title: "Yearly agreements",
    topic: "PayGira & payments",
    order: 6,
    summary: "Ask families to choose how to pay the year's fees and sign. Signing adds the bills.",
    tags: ["yearly agreement", "enrollment contract", "sibling discount", "sign", "payment plan", "tuition agreement"],
    who: "Managers, and staff given <strong>PayGira</strong>.",
    intro: "A yearly agreement lists the year's fees and lets each family pick a payment plan and sign, instead of you creating each bill.",
    sections: [
      {
        title: "Create one",
        steps: [
          ["On <strong>Bills</strong>, select <strong>+ New bill › Yearly agreement</strong>."],
          "Add the fees, each charged <strong>per child</strong> or <strong>per family</strong>.",
          "Set the <strong>sibling discount</strong> if you give one. It applies from the oldest child first.",
          "Choose the ways to pay: in full, 2 payments, 4 payments or monthly over the months you choose.",
          "Set the <strong>first due date</strong>, the <strong>sign-by date</strong> and a message, then send it.",
        ],
      },
      {
        title: "What families do",
        steps: [
          "They find it in <strong>Requests</strong> and on their Finance page.",
          "They choose how to pay, type their name and sign.",
          "Signing adds the bills to their account.",
        ],
      },
      {
        title: "After it is signed",
        text: "A signed agreement can be closed, not deleted, because families already have bills from it.",
      },
    ],
    faq: [],
    related: ["paygira-bills", "parent-pay-bills"],
  },
  {
    slug: "paygira-autopay-and-split-bills",
    title: "Automatic payments and split bills",
    topic: "PayGira & payments",
    order: 7,
    summary: "How a parent turns on automatic payments, what happens when a card is declined, and how two parents share bills.",
    tags: ["autopay", "automatic payments", "declined card", "split bills", "two parents", "shared bills", "who pays", "percentage"],
    who: "Managers, and staff given <strong>PayGira</strong>. Parents turn on automatic payments themselves.",
    intro: "Automatic payments charge a saved card on each bill's due date. Split bills let two parents each pay their part.",
    sections: [
      {
        title: "Offer or require automatic payments",
        text: "In Settings, switch <strong>Automatic payments</strong> on, and <strong>Required</strong> if every family must use it. When it is required, only the office can turn it off, from the student's panel on <strong>Family accounts</strong>.",
      },
      {
        title: "What a parent does",
        steps: [
          "On their <strong>Finance (PayGira)</strong> page, the parent finds the automatic payments card and turns it on with a saved card.",
          "Each bill is charged on its due date (checked once a day) and they get a receipt by email.",
          "If a card is declined, it is tried again twice, 3 days apart, and the parent is emailed each time.",
        ],
      },
      {
        title: "Split a student's bills between parents",
        steps: [
          ["On <strong>Family accounts</strong>, open the student and find <strong>Who pays</strong>."],
          "Choose the whole family, or shared by percentage between the parents. A bill one parent pays alone can be set too.",
          "<strong>Split bills between parents</strong> must be on in Settings.",
        ],
        note: "Each parent sees and pays only their part. Payments made earlier count toward both parents' parts by their share.",
      },
    ],
    faq: [
      ["How does a parent turn off automatic payments?", "They turn it off on their Finance page, unless the school requires it. Then the office does it for them."],
    ],
    related: ["paygira-settings", "paygira-student-ledger", "parent-pay-bills"],
  },
  {
    slug: "paygira-payments-arrears-and-payouts",
    title: "Payments and payouts: record, find and send money out",
    topic: "PayGira & payments",
    order: 8,
    summary: "Record a payment taken at school, find or delete one, sign off class collections and pay someone once or on a schedule.",
    tags: ["payments", "record a payment", "receipt", "delete payment", "class collections", "payouts", "pay staff", "vendors", "pay someone", "schedule payment", "money you send out"],
    who: "Managers, and staff given <strong>PayGira</strong>.",
    intro: "<strong>Payments</strong> has two tabs: <strong>Payments</strong>, what families paid you, and <strong>Payouts</strong>, money your school sends out.",
    sections: [
      {
        title: "Payments",
        steps: [
          ["Go to <strong>☰ › Finance (PayGira) › Payments</strong>."],
          "Each row is a payment with its student, bill, method and date. Select <strong>Receipt</strong> to open its receipt.",
          "Select <strong>Record a payment</strong> for cash, checks and bank transfers taken at school. Choose the student and bill, the amount and how it was paid, and add a reference such as a check number. When a parent says they sent a bank transfer, you get a notice: check your bank, then record it here and name the parent who paid.",
          "<strong>Delete</strong> removes a payment entered by mistake.",
        ],
      },
      {
        title: "Class collections",
        text: "The <strong>Class collections (N)</strong> button shows how many cash collections teachers have handed in. Open it to review them and sign them off. See " + link("paygira-class-collection", "Collect fees in your class") + ".",
      },
      {
        title: "Pay someone",
        steps: [
          ["Open the <strong>Payouts</strong> tab and select <strong>Pay someone</strong>. No card yet? Select <strong>Add a card</strong> (or <strong>Cards</strong> beside the search) and add it right there."],
          "Choose who gets it (someone at the school, or someone else by name and email), the amount and how often: once or on a schedule.",
          "Save it.",
        ],
        note: "Payouts are charged to the school's card on file, and the person is emailed a notice. Managira does not send money to their bank. See " + link("paygira-where-does-the-money-go", "Where does the money go?") + ".",
      },
      {
        title: "Manage a payout",
        text: "Select <strong>Manage</strong> on a payout to edit it, pause it, see its history, <strong>Pay now</strong> or remove it.",
      },
    ],
    faq: [
      ["Is this where parent payments are received?", "No. Parent payments go to your school's Stripe account. See " + link("paygira-where-does-the-money-go", "Where does the money go?") + "."],
    ],
    related: ["paygira-student-ledger", "paygira-class-collection", "paygira-where-does-the-money-go"],
  },
  {
    slug: "paygira-class-collection",
    title: "Collect fees in your class: Finance (PayGira)",
    topic: "PayGira & payments",
    order: 9,
    summary: "Teachers named as collectors record cash for a bill in their class and sign off when everyone has paid.",
    tags: ["my paygira", "collect fees", "class collection", "sign off", "teacher collects money", "class tools", "field trip money", "mark several as paid"],
    who: "Teachers and staff given <strong>Classroom PayGira</strong> and named as a collector on a bill.",
    intro: "When the office names a teacher as a bill's collector, that teacher takes the cash in class and records it here. The office sees it under Class collections on Payments.",
    sections: [
      {
        title: "Open Finance (PayGira)",
        steps: [
          ["Open your class and select <strong>Finance (PayGira)</strong> in <strong>Class Tools</strong>."],
          "Pick the bill. For a repeating bill, pick the date too.",
        ],
        note: "A bill appears here only when a manager chose you under <strong>Collected in class by</strong> in the bill's More options. See " + link("paygira-bills", "Bills") + ".",
      },
      {
        title: "Record a payment",
        steps: [
          "Tap <strong>Paid</strong> beside a student, then <strong>Confirm $X cash</strong>.",
          "For another amount or a different method, tap <strong>Edit</strong>.",
          "To record many at once, tap <strong>Mark several as paid</strong>.",
          "A <strong>Receipt</strong> and an <strong>Invoice</strong> link appear on each row.",
        ],
      },
      {
        title: "Sign off",
        steps: [
          "Once everyone has paid, tap <strong>Sign off and hand to the office</strong>.",
          "Enter your name and password to confirm.",
        ],
        note: "The collection then goes to the office to sign off on Payments.",
      },
    ],
    faq: [
      ["I don't see Finance (PayGira).", "Your manager gives it with <strong>Classroom PayGira</strong> on your staff form. You also need a bill that names you as a collector."],
      ["A student paid online already.", "Their row shows it as paid. Record only students who gave you cash."],
    ],
    related: ["paygira-bills", "paygira-payments-arrears-and-payouts"],
  },
  {
    slug: "paygira-settings",
    title: "PayGira settings: how families pay and the service fee",
    topic: "PayGira & payments",
    order: 10,
    summary: "Connect Stripe, choose the ways families can pay and who covers the service fee, and set options such as invoice notes.",
    tags: ["paygira settings", "apple pay", "google pay", "ach", "bank account", "service fee", "invoice note", "payment methods", "who pays the fee", "stripe", "split bills", "discounts", "sibling discount", "staff discount"],
    who: "Managers, and staff given <strong>PayGira Settings</strong>.",
    intro: "One page. Every switch saves at once.",
    sections: [
      {
        title: "Receiving money",
        text: "Stripe: <strong>Connect</strong>, <strong>Check it works</strong> and <strong>Bank account</strong>. This is where parents' payments and online admission fees go.",
      },
      {
        title: "Families can pay with",
        text: "A switch for each way to pay, side by side, and <strong>Bank transfer</strong> with your bank details.",
      },
      {
        title: "Options",
        text: "Who pays the service fee, automatic payments, split bills, yearly agreements and the note on invoices, each with one line saying what it does.",
      },
      {
        title: "Discounts",
        list: [
          "Switch on <strong>Siblings</strong> (from the second child of the same parent, oldest first), <strong>Staff children</strong> (a parent who works at your school, matched by email) or <strong>Chosen students</strong>, and set an amount or a percentage to take off.",
          "Each one can apply to all bills or only to chosen kinds (once, repeating, installments). If more than one fits a student, the largest discount applies; they are never added together.",
          "A discount is worked out when a bill is made. Bills already made keep their amounts, and yearly agreements keep their own sibling discount. On <strong>New bill</strong>, you see who gets a discount and what they will owe. Families see a line such as <strong>Sibling discount −$100.00</strong> on their Finance page and invoice.",
        ],
      },
      {
        title: "Cards and accounts",
        list: [
          "One list: your <strong>Stripe balance</strong> (where parents' payments land; <strong>Change</strong> chooses the bank account or debit card Stripe pays out to) and your saved cards.",
          "Each has a switch for each job: <strong>Receive</strong> (where families' payments go), <strong>Payouts</strong> (pays staff and vendors), <strong>Plan</strong> (pays your Managira bill; a school in a district has no Plan switch) and <strong>Backup</strong> (tried if the first one is declined). One per job; Backup can be none.",
          "Turn on Payouts or Plan for the Stripe balance to pay from the money families already sent you. If the balance is short, Stripe takes the rest from your bank account.",
          "Type a name for a card (Office card). <strong>✕</strong> removes a card once it has no job. <strong>Add a card</strong> adds one.",
        ],
      },
    ],
    faq: [
      ["Why don't I see Apple Pay or Google Pay?", "They appear only when Stripe is connected and Managira has them on for your school. Parents also need a device that supports them."],
      ["Can I switch off card?", "No. Card is always offered."],
    ],
    related: ["paygira-online-payments-setup", "paygira-where-does-the-money-go", "paygira-autopay-and-split-bills"],
  },
];
