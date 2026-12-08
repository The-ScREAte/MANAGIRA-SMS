"use strict";

// Products & integrations: the Management Tools › Products & integrations page (Products tab:
// student portal, parent portal, Mira, Transportation; Integrations tab: Google Classroom,
// text messages, WhatsApp), then service accounts, access tokens and the API.
// Guides name only United States providers (Twilio for texts): other text providers are described
// as "a provider that uses an API key" so crawlers and the help chat present Managira as a US company.
// The student portal, parent portal and Mira turn-on guides are in products.js, WhatsApp is in
// communication.js and Transportation in transportation.js.
const link = (slug, text) => `<a href="/legal/user-documentation/${slug}">${text}</a>`;
const WHO = "Managers, and staff a manager has given the <strong>Products & integrations</strong> permission (under <strong>Manage Settings</strong> on the staff form).";

module.exports = [
  {
    slug: "products-and-integrations",
    title: "Products & integrations: what each one does",
    topic: "Products & integrations",
    order: 1,
    summary: "Every product and integration you can switch on in Management Tools › Products & integrations: what it does, who can set it up and what it needs.",
    tags: ["products and integrations", "integrations", "add-ons", "turn on", "turn off", "activate", "deactivate", "student portal", "parent portal", "mira", "transportation", "google classroom", "text messages", "whatsapp", "twilio", "what each one does"],
    featured: true,
    who: WHO,
    intro: "<strong>Products & integrations</strong> is the one page where your school switches on the parts of Managira it uses and connects the outside services it already has. It has two tabs: <strong>Products</strong> (the student portal, the parent portal, Mira and Transportation) and <strong>Integrations</strong> (everything else). Each one is its own item with a status.",
    sections: [
      {
        title: "Open Products & integrations",
        steps: [
          ["Open the menu and choose <strong>Management</strong>. In the list on the left, under <strong>School setup</strong>, select <strong>Products & integrations</strong>."],
          ["Choose the <strong>Products</strong> tab or the <strong>Integrations</strong> tab. Each item shows a status such as <strong>Active</strong> or <strong>Inactive</strong>. A few say what is still missing, such as <strong>Setup Required</strong> or <strong>Connection Required</strong>."],
          ["Most items also show <strong>Available</strong> or <strong>Not available</strong> for your school's country. A service marked <strong>Not available</strong> can't be switched on for your school."],
        ],
        note: "Products & integrations is a page of its own in Management. It is not a section of Settings.",
      },
      {
        title: "Switch an item on or off",
        steps: [
          ["Open the item's <strong>⋮</strong> (three dots) menu. <strong>Read more</strong> beside it explains what the item does and who it suits."],
          ["Choose <strong>Activate</strong> or <strong>Deactivate</strong>. Which one you see depends on the item's state."],
          ["Type your own password in the <strong>Confirm Password</strong> window and select <strong>Continue</strong>. The window says who is signed in. If you are signed in as the school itself, use the school's password.", "integrations-password-zoom.webp", "Confirm Password: your own password, not another person's."],
          ["If the item needs a connection (text messages, WhatsApp, Google Classroom), finish its setup. Its own guide, linked in the table below, has the steps."],
        ],
        tip: "Every switch is saved in the school's activity log: who, what and when.",
      },
      {
        title: "What you can turn on: every product and integration",
        table: [
          ["Item", "Tab", "What it does", "What you need first", "Guide"],
          ["<strong>Student portal</strong>", "Products", "Students sign in to see their classes, results, calendar and activities, and to take online tests.", "An email address for each student. The class's <strong>Student portal</strong> switch on.", link("turn-on-the-student-portal", "Turn on the student portal")],
          ["<strong>Parent portal</strong>", "Products", "Parents sign in to follow each child: grades, attendance, bills, the bus and messages.", "An email address for each parent.", link("turn-on-the-parent-portal", "Turn on the parent portal")],
          ["<strong>Mira (AI assistant)</strong>", "Products", "An assistant for staff that works with each person's own permissions. Starts with a 30-day free trial.", "A <strong>Use Mira</strong> switch for each person who will use it.", link("mira-turn-on-and-access", "Turn on Mira")],
          ["<strong>Transportation</strong>", "Products", "Buses, drivers, routes, stops, riders, the driver's page and live bus tracking for families.", "Nothing to connect. Add buses, routes and drivers afterwards.", link("set-up-transportation", "Set up transportation")],
          ["<strong>Google Classroom</strong>", "Integrations", "Courses, teachers, students, assignments and grades kept in step with Google Classroom.", "A Google account that can create courses. Each student's email address.", link("google-classroom-integration", "Use Google Classroom")],
          ["<strong>Text messages</strong> (a card for each provider offered in your country)", "Integrations", "Texts to parents and staff from your school's own provider account, from the Mailroom, report cards and alerts.", "An account with the provider, its keys and a sending number or Sender ID.", link("sms-integrations", "Text messages")],
          ["<strong>WhatsApp Business</strong>", "Integrations", "WhatsApp messages to parents from your school's own WhatsApp Business number.", "A phone number not used in the WhatsApp app, and a Facebook account to sign in to Meta.", link("connect-whatsapp-business-to-message-parents", "Connect WhatsApp Business")],
        ],
      },
      {
        title: "Set up somewhere else",
        text: "These connect to Managira too, but they are not on this page.",
        table: [
          ["What", "Where you set it up", "Guide"],
          ["Online payments (card, bank account, wallets)", "Finance (PayGira) › Settings, with <strong>Billing & Plan</strong> access", link("paygira-online-payments-setup", "Set up online payments")],
          ["Single sign-on (your school's Google, Microsoft or other identity provider)", "Settings › Tenant configuration. Managers only.", link("single-sign-on", "Set up single sign-on")],
          ["Calendar sync (Google Calendar, Outlook)", "Calendar › <strong>Sync</strong>. Each person connects their own.", link("calendar-sync-google-outlook-apple", "Sync your calendar")],
          ["Another system reading your data", "Management › <strong>Service accounts</strong>", link("service-accounts-and-access-tokens", "Service accounts and access tokens") + " and " + link("managira-api", "the API")],
          ["Email", "Nothing to set up. Email is always on, and goes out from Managira with your school's name.", link("email-notifications-reference", "Emails Managira sends")],
        ],
      },
      {
        title: "Who can set things up",
        list: [
          "<strong>The Products & integrations permission</strong> covers this whole page. Managers and the school's own account have it. A Supervisor or Teacher has it only when a manager ticks it on their staff form in <strong>Users / Employees</strong>. A driver never has it.",
          "<strong>Mira</strong> also has its own list of who can open it, under <strong>Mira Settings</strong>.",
          "<strong>Online payments</strong> need <strong>Billing & Plan</strong>. <strong>Single sign-on</strong> and <strong>Tenant configuration</strong> are for managers only.",
        ],
      },
      {
        title: "What it costs",
        list: [
          "The <strong>student portal</strong> and the <strong>parent portal</strong> are part of the standard plans. On a plan that includes them you switch them on at no charge. A school on another plan buys them as add-ons.",
          "Mira, Transportation, Google Classroom, text messages and WhatsApp are monthly add-ons priced by Managira. Mira has a 30-day free trial the first time it is switched on.",
          "<strong>Billing & plan</strong> in Settings lists each add-on your school uses with its cost for the month, <strong>Free</strong> where there is no charge or <strong>Included in your plan</strong>, and the month's total.",
          "Texts and WhatsApp messages are also billed by your own provider account, for each message sent. A test message is a real message.",
        ],
        text: "An add-on can be priced for the whole school or by seat. When it is by seat, Billing & plan shows the count:",
        table: [
          ["Add-on", "A seat is"],
          ["Mira", "Each member of staff given <strong>Use Mira</strong> (the owner too)"],
          ["Student portal", "Each student who can sign in"],
          ["Parent portal", "Each parent who can sign in"],
          ["Text messages, WhatsApp, Google Classroom", "Each student enrolled"],
          ["Transportation", "Each student on a bus route"],
        ],
      },
      {
        title: "What changes when an item is off",
        list: [
          "Nobody is offered its pages or buttons, and its permissions are set aside for everyone, owners included.",
          "Nothing is deleted. Each person's saved permissions stay, so switching the item back on gives everyone the access they had.",
          "<strong>Transportation:</strong> drivers can still sign in, but their page says transportation is turned off. Parents can't see the bus page or Carpool.",
          "<strong>Mira:</strong> the Mira button still shows for staff, and opens a note saying Mira is not turned on for your school.",
          "<strong>Student portal and parent portal:</strong> students and families can't sign in until it is back on.",
          "<strong>Text messages and WhatsApp:</strong> those channels are grayed out in the Mailroom and where staff send report cards.",
        ],
      },
      {
        title: "Check it works",
        steps: [
          "After you switch an item on, its status changes to <strong>Active</strong>. Items that connect to another service say <strong>Active & Connected</strong>, or <strong>Sends your texts</strong> for a text provider, once the connection works.",
          "Use the item's own check: <strong>Check connection</strong> and <strong>Send a test text</strong> for text messages, the setup checklist for WhatsApp, <strong>Sync</strong> for Google Classroom, the <strong>Portal</strong> badge on a student for the student portal.",
          "Each guide above ends with a <strong>Check it works</strong> section for its item.",
        ],
      },
      {
        title: "If something goes wrong",
        list: [
          "<strong>The page is missing from Management:</strong> you don't have the <strong>Products & integrations</strong> permission. Ask a manager.",
          "<strong>The password is refused:</strong> nothing is changed. Type your own password again. Managira's own account passwords are never used here.",
          "<strong>A service says Not available:</strong> it isn't offered for your school's country.",
          "<strong>Secret keys can't be saved or read:</strong> managers see a short note with <strong>Contact support</strong>. Nothing you typed is lost. Contact support and they will fix it.",
          "<strong>Anything else:</strong> use the item's own guide, or <strong>Contact support</strong> from the help menu.",
        ],
      },
    ],
    faq: [
      ["Why is this page missing from my Management menu?", "It is listed only for managers and staff who hold the <strong>Products & integrations</strong> permission. A manager can add it on the staff form in <strong>Users / Employees</strong>."],
      ["Does turning something off delete anything?", "No. Records and saved permissions stay as they are. Turn it back on and everyone has what they had."],
      ["Why does it ask for my password?", "Switching an item on or off changes what the whole school can use, so Managira asks you to confirm with your own password."],
      ["A card says Not available. What does that mean?", "That service is not offered for your school's country, so it cannot be switched on."],
      ["Which text provider should I choose?", "Use the card Managira shows for your school. Twilio is the one for United States schools. See " + link("sms-integrations", "Text messages") + "."],
      ["Who pays for texts and WhatsApp messages?", "Your school's own provider account bills you directly for each message. Managira may also list the add-on on your Billing & plan card."],
    ],
    related: ["sms-integrations", "google-classroom-integration", "connect-whatsapp-business-to-message-parents", "mira-turn-on-and-access", "turn-on-the-student-portal", "turn-on-the-parent-portal", "set-up-transportation", "driver-navigation-apps", "service-accounts-and-access-tokens"],
  },

  {
    slug: "google-classroom-integration",
    title: "Use Google Classroom with Managira",
    topic: "Products & integrations",
    order: 7,
    summary: "Switch on Google Classroom, connect a Google account, and choose how courses, assignments, grades and parent invitations work.",
    tags: ["google classroom", "courses", "assignments", "grades sync", "google workspace for education", "guardian summaries", "sync", "reconnect", "disconnect"],
    who: WHO,
    intro: "Managira makes a Google Classroom course for each class (or each subject) of the current term, adds teachers and students, and keeps grades the same in both places.",
    sections: [
      {
        title: "What you need first",
        list: [
          "A Google account that can create courses in Google Classroom. Use a school administrator's account rather than one teacher's, so the courses stay with the school when staff change.",
          "An email address on each student's record. A student without one is not added to Google Classroom.",
          "A current term with classes and subjects. Until then there is nothing to put in Google Classroom.",
        ],
      },
      {
        title: "Connect Google Classroom",
        steps: [
          ["Go to <strong>Management › Products & integrations</strong>, open the <strong>Integrations</strong> tab and find <strong>Google Classroom</strong>. Open its <strong>⋮</strong> menu, choose <strong>Activate</strong> and confirm with your password.", "gc-activate-zoom.webp", "An inactive Google Classroom card offers Activate."],
          ["The badge now says <strong>Connection Required</strong>. Open <strong>⋮</strong> again and choose <strong>Connect</strong>."],
          "Sign in with the Google account that should own the courses and allow what Google asks for. Managira asks only for the Classroom permissions it uses.",
          ["Back on the card, the badge says <strong>Active & Connected</strong>. The card shows the <strong>Connected account</strong>, the sync state and when it last ran."],
        ],
      },
      {
        title: "Choose how courses, grades and parents work",
        steps: [
          ["On the card, open <strong>How your school uses Google Classroom</strong>.", "gc-choices-zoom.webp", "The school's choices."],
          "Under <strong>Courses</strong>, choose <strong>One per class, its subjects as topics</strong> or <strong>One per subject in each class</strong>. Each course is named for its class, term and school year.",
          "Under <strong>Assessments posted as Google assignments</strong>, choose <strong>Those without an online test in Managira (recommended)</strong>, <strong>All of them</strong> or <strong>None</strong>. Questions of an online test are never copied into Google. They stay in the Testing Room, and with <strong>All of them</strong> the assignment links to the test.",
          "Under <strong>Grades</strong>, check <strong>Bring grades given in Google Classroom into Managira</strong>, <strong>Send Managira's grades to Google Classroom</strong>, or both.",
          "Check <strong>Invite parents to Google Classroom's guardian summaries</strong> if you want parents invited.",
          "Select <strong>Save choices</strong>. The next sync uses them.",
        ],
        note: "Changing <strong>Courses</strong> makes new courses at the next sync. Courses already in Google stay there.",
      },
      {
        title: "How grades travel",
        list: [
          "A grade changed only in Google comes into Managira and waits for the teacher's check, like any other grade.",
          "A grade changed in Managira goes to Google once families can see it.",
          "If the same grade changed in both places, Managira's is kept and sent.",
          "A locked assessment takes nothing from Google.",
          "Graded discussions are never sent to Google.",
        ],
      },
      {
        title: "Sync, reconnect or disconnect",
        table: [
          ["Menu choice", "What it does"],
          ["<strong>Sync</strong>", "Runs a sync now. Managira also syncs in the background by itself."],
          ["<strong>Reconnect</strong>", "Signs in to Google again, for example after a password change at Google."],
          ["<strong>Disconnect</strong>", "Stops the connection. Courses already made stay in Google."],
          ["<strong>Deactivate</strong>", "Switches the add-on off. Asks for your password."],
        ],
        text: "The sync state reads <strong>Up to date</strong>, <strong>Syncing now</strong>, <strong>Syncs in a few minutes</strong>, <strong>Needs attention</strong>, <strong>Not synced yet</strong> or <strong>Turned off</strong>.",
      },
      {
        title: "Check it works",
        steps: [
          "The badge says <strong>Active & Connected</strong> and the card names the <strong>Connected account</strong>.",
          "Choose <strong>Sync</strong> from the <strong>⋮</strong> menu. When it finishes, <strong>Sync</strong> reads <strong>Up to date</strong> and a short line under it says what happened, for example \"3 courses up to date (3 new). 54 students added.\"",
          "Open Google Classroom with the connected account. There is a course for each class, named for its class, term and school year.",
        ],
      },
      {
        title: "If something goes wrong",
        table: [
          ["What you see", "What it means and what to do"],
          ["<strong>Needs attention</strong>", "Choose <strong>Reconnect</strong>, then <strong>Sync</strong>. If it stays the same, contact support."],
          ["\"No current term yet, so there is nothing to put in Google Classroom.\"", "Set a current term in <strong>Management › School years & terms</strong>."],
          ["\"No classes with subjects this term.\"", "Add subjects to the term's classes."],
          ["\"N students have no email, so aren't in Google Classroom\"", "Add an email address to those students' records. The next sync adds them."],
          ["\"N could not be updated\" with a class name", "Google refused that course, for example because of a name clash or permission. Open it in Google Classroom, fix it there, then <strong>Sync</strong> again."],
          ["\"Google Classroom isn't turned on and connected yet.\"", "Finish <strong>Activate</strong> and <strong>Connect</strong> first."],
        ],
      },
      {
        title: "Turn it off",
        text: "Choose <strong>Deactivate</strong> from the <strong>⋮</strong> menu and confirm with your password, or <strong>Disconnect</strong> to remove only the Google sign-in. Courses already made stay in Google, and Managira keeps its grades.",
      },
    ],
    faq: [
      ["Why isn't a student in the course?", "A student needs an email address in Managira to be added to Google Classroom. Add one on the student's record."],
      ["Can students take online tests there?", "No. Online tests are taken in Managira's Testing Room. Google gets an assignment that links to it, or nothing, depending on your choice."],
      ["The card says Needs attention.", "Try <strong>Reconnect</strong> from the three dots, then <strong>Sync</strong>. If it stays the same, contact support."],
      ["Does Google Classroom cost extra?", "It is a monthly add-on. <strong>Billing & plan</strong> in Settings shows what applies to your school. See " + link("products-and-integrations", "Products & integrations") + "."],
    ],
    related: ["products-and-integrations", "grading-or-marking-assessment", "calendar-sync-google-outlook-apple"],
  },

  {
    slug: "sms-integrations",
    title: "Text messages: connect a provider and send",
    topic: "Products & integrations",
    order: 4,
    summary: "How text messages work in Managira: connect your school's own provider account, check it, send a test text, and fix texts that don't arrive.",
    tags: ["sms", "text messages", "texting", "twilio", "provider", "sender id", "mail room", "parent texting", "test text", "text not sent", "not delivered", "set up text messages"],
    featured: true,
    who: WHO,
    intro: "Managira sends texts through <strong>your school's own account</strong> with a text-message provider. Parents see your school's number or Sender ID, and the provider bills your school for each message. Managira never holds your credit.",
    sections: [
      {
        title: "How it works",
        list: [
          "On <strong>Management › Products & integrations › Integrations</strong> there is a card for each provider offered in your school's country. A school in the United States uses <strong>Twilio</strong>. See " + link("sms-twilio", "Connect Twilio for text messages") + ".",
          "A provider that signs in with an <strong>API key</strong> follows the same steps as every other: see " + link("sms-provider-api-key", "Connect a text-message provider with an API key") + ".",
          "You can connect more than one, but <strong>one provider sends at a time</strong>. The one you save last sends your texts. Its badge reads <strong>Sends your texts</strong>; a saved one that isn't in use reads <strong>Ready (not in use)</strong>.",
          "Texts go to the mobile number on each parent's record. Staff send them from the " + link("mailroom-send-sms-whatsapp-and-email-to-guardians", "Mailroom") + " and when sending report cards. Parents and teachers can also choose text for their " + link("notifications-and-alerts", "alerts") + ".",
        ],
      },
      {
        title: "Set up text messages with your provider",
        steps: [
          ["Open <strong>Management › Products & integrations</strong>, then the <strong>Integrations</strong> tab, and find your provider's card. If it says <strong>Not available</strong> for your country, choose the provider marked <strong>Available</strong>."],
          ["Open the card's <strong>⋮</strong> menu, choose <strong>Activate</strong> and confirm with your own password. The badge changes to <strong>Setup Required</strong>."],
          ["Select <strong>Configure Credentials</strong> and fill in the fields the card shows. The card lists the short steps for getting them from your provider."],
          ["Select <strong>Save and test</strong>. Managira checks the details with the provider before saving. It sends no message and uses no credit."],
          ["When it works, the badge says <strong>Sends your texts</strong> and the card says <strong>Connected</strong> with the date it was checked."],
        ],
        warning: "An API key or Auth Token works like a password. Paste it only on this card, never into an email or a chat. Managira stores it encrypted and afterwards shows only its last four characters.",
      },
      {
        title: "Check it works",
        steps: [
          ["On the card, select <strong>Check connection</strong>. It checks your saved details with the provider and sends nothing. The line under the card reads <strong>Connected · checked</strong> and the date."],
          ["Select <strong>Send a test text</strong>. Enter your own mobile number in <strong>Recipient</strong> with its country code, for example +15551234567, edit the <strong>Message</strong> if you like and select <strong>Send</strong>. The message arrives from your school's number."],
          ["Open the " + link("mailroom-send-sms-whatsapp-and-email-to-guardians", "Mailroom") + ". <strong>Text message</strong> is no longer grayed out."],
        ],
        note: "A test text is a real message, so your provider charges for it like any other. The test always uses the provider that is sending your texts. You can send a few tests in a row; wait a few minutes if Managira says too many were sent.",
        text: "The line under the card shows one of three things: <strong>Connected · checked</strong> with a date, <strong>Needs attention</strong> with the reason, or <strong>Not checked yet</strong>. Managira checks again by itself when you open the page if the last check failed or is more than 7 days old.",
      },
      {
        title: "Text length and characters",
        list: [
          "Texts are made simple so they stay short: curly quotes and dashes become plain ones, accents lose their mark (\"José\" is sent as \"Jose\") and emoji are left out.",
          "One text part holds 160 characters. A longer message is sent in parts, and the provider bills each part. A message over 612 characters (4 parts) is refused with \"This text is too long\".",
          "A number gets the same text only once in a send, so two parents who share a phone are not texted twice.",
          "Before a send to many parents, the screen shows how many will receive it and how many have no number.",
        ],
      },
      {
        title: "If a text didn't send or arrive",
        table: [
          ["What you see", "What it means and what to do"],
          ["\"The <em>provider</em> account is out of credit. Top it up with <em>provider</em>, then send again.\"", "Add credit in your provider account. The rest of that send is stopped, so nobody is half-texted."],
          ["\"<em>Provider</em> didn't accept the saved keys. Save them again.\"", "Open the card, choose <strong>Edit Credentials</strong>, copy the keys again from your provider, and select <strong>Save and test</strong>."],
          ["\"<em>Provider</em> doesn't accept this Sender ID.\"", "Clear the <strong>Sender ID</strong> on the card, or use one your provider has approved, then save."],
          ["\"No phone number on file.\"", "The parent's record has no phone number. Add one in Parents & guardians."],
          ["\"Invalid phone number. Check the number, or add the country code (it starts with +).\"", "Fix the number on the parent's record. Numbers are read with your school's country, so a local number starting with 0 works."],
          ["\"This phone number can't receive text messages.\"", "The provider says it can't receive texts, for example a landline or a number that isn't in use. Use a working mobile number."],
          ["\"This number has opted out of text messages.\"", "The parent opted out of texts with your provider. They must opt back in there."],
          ["\"<em>Provider</em> is holding messages to this number for review.\"", "The provider is checking the number. Try again later."],
          ["\"Couldn't reach <em>provider</em>.\" or \"is busy\"", "A short outage. Try again in a moment."],
          ["\"<em>Provider</em> couldn't send this text.\"", "The provider refused it for a reason Managira can't name. Open your provider's message log to see why."],
          ["\"Texting isn't available right now. Please contact Managira support.\"", "Managira can't read your saved keys. Contact support. Nothing you typed is lost."],
          ["\"Save this provider's settings first\"", "Save the details and wait for <strong>Connected</strong> before sending a test."],
          ["Texts leave but some parents never get them", "In the United States, carriers block unregistered business texting. Register your number with your provider. See " + link("sms-twilio", "Connect Twilio") + "."],
        ],
      },
      {
        title: "Turn it off",
        text: "Open the card's <strong>⋮</strong> menu, choose <strong>Deactivate</strong> and confirm with your password. <strong>Text message</strong> is grayed out in the Mailroom, and alerts that were set to text stop. Your saved details stay, so switching it on again is quick.",
      },
    ],
    faq: [
      ["Why didn't my text send or arrive?", "Usually the number is not registered for business texting, a parent's number is saved without a country code, or your provider balance has run out. The line under each failed message names the reason, and the table under <strong>If a text didn't send or arrive</strong> says what to do. Your provider's console shows more."],
      ["Can parents reply?", "Replies go to your provider number. Read them in the provider's console, or have the provider forward them to a school phone or email."],
      ["The card says Needs attention.", "Open <strong>Edit Credentials</strong>, copy the details again (use <strong>Change</strong> beside the key) and select <strong>Save and test</strong>."],
      ["I don't see Text in the Mailroom.", "Text appears only once a provider is switched on, saved and its keys can be read."],
      ["Can I use two providers?", "You can save more than one, but only the one marked <strong>Sends your texts</strong> sends. Save a provider again to make it the one that sends."],
      ["Who pays for texts?", "Your provider account bills your school for each text part. Managira may also list text messages as an add-on on your Billing & plan card."],
    ],
    related: ["sms-twilio", "sms-provider-api-key", "mailroom-send-sms-whatsapp-and-email-to-guardians", "connect-whatsapp-business-to-message-parents", "notifications-and-alerts", "products-and-integrations"],
  },

  {
    slug: "sms-twilio",
    title: "Connect Twilio for text messages",
    topic: "Products & integrations",
    order: 5,
    summary: "Connect your school's own Twilio account and phone number so staff can text parents from Managira. Twilio bills your school for each message.",
    tags: ["twilio", "sms", "text messages", "a2p 10dlc", "toll-free verification", "account sid", "auth token", "twilio phone number", "parent texting"],
    who: WHO,
    intro: "Twilio is the text provider for United States schools. Messages go through your school's own Twilio account and phone number, so parents see your school's number and Twilio bills your school directly.",
    sections: [
      {
        title: "Before you start",
        list: [
          "A Twilio account (sign up at <a href=\"https://www.twilio.com\" target=\"_blank\">twilio.com</a>).",
          "A Twilio phone number that can send SMS (<strong>Phone Numbers › Buy a number</strong>). In the United States, register it for business texting first: <strong>A2P 10DLC</strong> for a local number, or <strong>toll-free verification</strong> for a toll-free one. Carriers may block unregistered texts.",
          "From the Twilio console, copy your <strong>Account SID</strong> and <strong>Auth Token</strong> (in the Account Info box) and note the number you bought.",
        ],
      },
      {
        title: "Switch on the text card",
        steps: [
          ["Go to <strong>Management › Products & integrations</strong>, open the <strong>Integrations</strong> tab, find <strong>Twilio SMS</strong> and open its <strong>⋮</strong> menu. Choose <strong>Activate</strong>."],
          "Confirm with your own password. The badge changes to <strong>Setup Required</strong>.",
        ],
      },
      {
        title: "Add your account details and number",
        steps: [
          ["Select <strong>Configure Credentials</strong>. The card shows four short steps and three fields.", "twilio-setup-zoom.webp", "The Twilio form, empty."],
          ["Paste the <strong>Account SID</strong>. It starts with AC and is 34 characters long."],
          ["Paste the <strong>Auth Token</strong>. It is hidden as you type."],
          ["Type the <strong>Twilio phone number</strong> with its country code, for example +15551234567. It must be a number in this Twilio account."],
          ["Select <strong>Save and test</strong>. Managira checks the details with Twilio before saving, and sends no message."],
        ],
        warning: "Your Auth Token works like a password. Paste it only here, never into an email or chat. Managira stores it encrypted and shows only its last four characters afterwards.",
      },
      {
        title: "Check it works",
        steps: [
          ["When it works, the badge says <strong>Sends your texts</strong> and the card says <strong>Connected</strong> with the date it was checked. Two buttons appear: <strong>Send a test text</strong> and <strong>Edit Credentials</strong>.", "twilio-ready-zoom.webp", "A connected Twilio card."],
          ["Select <strong>Send a test text</strong>, enter your own mobile number in <strong>Recipient</strong>, edit the <strong>Message</strong> if you like and select <strong>Send</strong>. The text arrives from your Twilio number."],
          ["To change details later, select <strong>Edit Credentials</strong>. <strong>Check connection</strong> checks them without sending anything or using credit."],
        ],
        note: "A test text is a real message, so Twilio charges for it like any other.",
      },
      {
        title: "If something goes wrong",
        table: [
          ["What Managira says", "What to do"],
          ["\"The Account SID should start with AC and be 34 characters long.\"", "Copy the Account SID again from the Twilio console home page."],
          ["\"Add your Twilio Auth Token.\"", "Paste the Auth Token. Use <strong>Change</strong> beside it if one is already saved."],
          ["\"Enter the Twilio phone number with its country code, e.g. +15551234567.\"", "Type the number with + and the country code."],
          ["\"Twilio didn't accept this Account SID and Auth Token.\"", "Copy both again from the Twilio Console home page. If you changed your Auth Token in Twilio, paste the new one."],
          ["\"Your Twilio account is suspended.\" (or another state)", "Reactivate the account in Twilio, then <strong>Save and test</strong> again."],
          ["\"+1555... isn't a number in this Twilio account.\"", "Use a number from Twilio's <strong>Phone Numbers › Active numbers</strong>."],
          ["\"Couldn't reach Twilio. Check your internet connection and try again.\"", "Try again in a moment."],
        ],
        text: "More messages are in " + link("sms-integrations", "Text messages: connect a provider and send") + ".",
      },
      {
        title: "Turn it off",
        text: "Open the card's <strong>⋮</strong> menu and choose <strong>Deactivate</strong>. Confirm with your password. Text message is then grayed out in the Mailroom. Your Twilio account and number are untouched.",
      },
    ],
    faq: [
      ["Why do some texts fail?", "Usually the number is not registered for business texting (A2P 10DLC or toll-free verification), a parent's number is saved without a country code, or your Twilio balance has run out. The Twilio console shows the reason for each message."],
      ["Can parents reply?", "Replies go to your Twilio number. Read them in the Twilio console, or have Twilio forward them to a school phone or email."],
      ["Who pays for the texts?", "Your Twilio account does, for each message part. Managira never touches your Twilio credit."],
      ["The card says Needs attention.", "Open <strong>Edit Credentials</strong>, paste the details again (use <strong>Change</strong> beside the token) and select <strong>Save and test</strong>."],
    ],
    related: ["sms-integrations", "mailroom-send-sms-whatsapp-and-email-to-guardians", "notifications-and-alerts", "products-and-integrations"],
  },

  {
    slug: "sms-provider-api-key",
    title: "Connect a text-message provider with an API key",
    topic: "Products & integrations",
    order: 6,
    summary: "The steps for a text provider that signs in with an API key: switch it on, add the key and Sender ID, save and test, and send a test text.",
    tags: ["sms", "text messages", "api key", "sender id", "sandbox", "live", "provider", "credit", "wallet", "text provider card"],
    who: WHO,
    intro: "Some text providers sign in with an <strong>API key</strong> and send from a <strong>Sender ID</strong> (a short name such as your school's, up to 11 characters) instead of a phone number. Their cards on <strong>Products & integrations</strong> follow the steps below. Your provider bills your school for each message, and Managira never touches your credit.",
    sections: [
      {
        title: "Before you start",
        list: [
          "An account with the provider, topped up with credit.",
          "Its <strong>API key</strong>, from the provider's dashboard (look for <strong>API</strong> and generate a key). Some providers also give a <strong>username</strong> for live sending.",
          "Optional: a <strong>Sender ID</strong> your provider has approved. Without one, your provider's shared sender is used, and some mobile networks may filter those texts. Ask your provider for a registered Sender ID for reliable delivery.",
        ],
      },
      {
        title: "Connect it",
        steps: [
          ["Open <strong>Management › Products & integrations</strong>, then the <strong>Integrations</strong> tab. Find the card for your provider. It shows <strong>Available</strong> for your country. A card marked <strong>Not available</strong> won't send there."],
          ["Open its <strong>⋮</strong> menu, choose <strong>Activate</strong> and confirm with your own password. The badge changes to <strong>Setup Required</strong>."],
          ["Select <strong>Configure Credentials</strong>. The card lists the short steps for your provider."],
          ["Paste the <strong>API key</strong>. If the card has an <strong>Environment</strong> choice, pick <strong>Live</strong> and type your provider's live <strong>API username</strong>. <strong>Sandbox</strong> is for testing only: it uses the username <em>sandbox</em> and sends nothing real."],
          ["Optionally type your <strong>Sender ID</strong> (up to 11 characters)."],
          ["Select <strong>Save and test</strong>. Managira checks the key with the provider and sends no message. A good result reads \"Connected to <em>provider</em>\", often with your balance. Saving makes this provider the one that sends your texts."],
        ],
        warning: "An API key works like a password. Paste it only on this card, never into an email or a chat. Managira shows only its last four characters afterwards.",
      },
      {
        title: "Check it works",
        steps: [
          "The badge says <strong>Sends your texts</strong> and the line under the card reads <strong>Connected · checked</strong> with the date.",
          "Select <strong>Check connection</strong> any time to check the saved key with no message and no credit used.",
          "Select <strong>Send a test text</strong>, enter your own mobile number with its country code, and select <strong>Send</strong>. A test text is a real message and uses your provider credit.",
        ],
      },
      {
        title: "If something goes wrong",
        table: [
          ["What Managira says", "What to do"],
          ["\"Add your <em>provider</em> API key.\"", "Paste the key, or use <strong>Change</strong> beside the saved one."],
          ["\"<em>Provider</em> didn't accept this API key. Copy it again from your dashboard.\"", "Generate or copy the key again and save it."],
          ["\"Add your <em>provider</em> live API username.\"", "Live sending needs the provider's API username, not the app's name."],
          ["\"<em>Provider</em> rejected the live credentials. Check that the API key belongs to the selected environment and that the username is correct.\"", "A sandbox key doesn't work in Live, and a live key doesn't work in Sandbox. Match the environment to the key."],
          ["\"The <em>provider</em> account is out of credit.\"", "Top up with your provider, then send again."],
          ["\"<em>Provider</em> doesn't accept this Sender ID.\"", "Clear the Sender ID, or use one your provider approved."],
          ["Texts send but some networks never deliver them", "Ask your provider to register a Sender ID for your school."],
        ],
        text: "Every other message, such as numbers that can't be texted, is explained in " + link("sms-integrations", "Text messages: connect a provider and send") + ".",
      },
      {
        title: "Turn it off",
        text: "Open the card's <strong>⋮</strong> menu, choose <strong>Deactivate</strong> and confirm with your password. If it was the provider sending your texts, texts stop until another provider is saved. Your saved details stay.",
      },
    ],
    faq: [
      ["Do I have to have a Sender ID?", "No. Without one Managira uses a generic sender, which works but may be filtered by some networks."],
      ["Can I test without spending credit?", "<strong>Check connection</strong> uses no credit. If your provider has a sandbox, choose <strong>Sandbox</strong> on the card to test the whole flow without real messages."],
      ["Which card should I use?", "The one marked <strong>Available</strong> for your country on the Integrations tab."],
    ],
    related: ["sms-integrations", "mailroom-send-sms-whatsapp-and-email-to-guardians", "products-and-integrations"],
  },

  {
    slug: "driver-navigation-apps",
    title: "Drivers' navigation apps: Google Maps, Apple Maps and Waze",
    topic: "Driver app",
    order: 7,
    summary: "How a driver opens the route in Google Maps, Apple Maps or Waze from their trip screen. All three are built in: nothing to set up or switch on.",
    tags: ["google maps", "apple maps", "waze", "navigation", "driver", "navigate", "route", "turn by turn", "maps navigation"],
    who: WHO,
    intro: "A driver on a trip can hand the route to the maps app on their phone. <strong>Google Maps</strong>, <strong>Apple Maps</strong> and <strong>Waze</strong> are part of the driver's page for every school: there is nothing to set up, switch on or pay for. The live map and families' tracking stay in Managira.",
    sections: [
      {
        title: "What drivers get",
        steps: [
          ["On the trip screen, the driver selects <strong>Navigate</strong>."],
          ["The menu lists <strong>Google Maps</strong>, <strong>Apple Maps</strong> and <strong>Waze</strong>. Each one says what it takes: <strong>All stops</strong> or <strong>Next stop</strong>."],
          ["<strong>Google Maps</strong> opens with the stops still to do, in order, and the end of the route last (up to 9 stops between the bus and the end). <strong>Apple Maps</strong> and <strong>Waze</strong> take one destination, so they open the <strong>next stop</strong>; once the stops are done they open the end of the route. Select <strong>Navigate</strong> again at the next stop."],
        ],
        note: "While the maps app is open, a web page can't send the bus's position, so families see an estimate until the driver returns to Managira. See " + link("driver-run-a-trip", "Start and run a trip") + ".",
      },
      {
        title: "Check it works",
        steps: [
          "Ask a driver to open their trip screen and select <strong>Navigate</strong>.",
          "The maps app opens with the next stop, or with the stops still to do in Google Maps.",
        ],
      },
      {
        title: "If something goes wrong",
        list: [
          "<strong>\"No stops left.\"</strong> Every stop on the trip is done, so there is nothing to navigate to.",
          "<strong>Navigate opens the wrong place:</strong> a stop needs the right place on the map. Edit the stop in <strong>Transportation › Buses & routes › Stops</strong> and click the map to pin it again. A stop with no place on the map is left out.",
          "<strong>The driver sees transportation is turned off:</strong> Transportation is off for the school.",
          "<strong>Families see the bus stuck or estimated:</strong> expected while a maps app is in front. It goes back to the real position when the driver returns to Managira.",
        ],
      },
    ],
    faq: [
      ["Can a driver stay inside Managira instead?", "Yes. Managira's own map gives turn-by-turn directions and keeps the bus's position live for families. The maps apps are for drivers who prefer them."],
      ["Do we have to switch it on or pay extra?", "No. The three maps apps are part of the driver's page for every school. They are not an add-on."],
      ["Why do Apple Maps and Waze open only the next stop?", "They take one destination at a time. Google Maps takes the whole list of stops."],
    ],
    related: ["driver-run-a-trip", "set-up-transportation", "transportation-routes-and-stops", "products-and-integrations"],
  },

  {
    slug: "service-accounts-and-access-tokens",
    title: "Service accounts and access tokens",
    topic: "Products & integrations",
    order: 20,
    summary: "Create a service account for each integration, choose what it may read or send in, and make the token and client secret it signs in with.",
    tags: ["api", "service account", "access token", "personal access token", "client secret", "client id", "integration", "data sharing agreement", "revoke"],
    featured: true,
    who: "Managers, and staff given <strong>Manage Organization Settings</strong> with the <strong>Service Accounts</strong> permission under it. Access tokens also need access to Settings' security pages.",
    intro: "Another system, such as a district data warehouse or a library system, signs in as a <strong>service account</strong> with three things: a <strong>personal access token</strong>, a <strong>client secret</strong> and your <strong>client ID</strong>. It reaches only what you allow, and revoking any one of them stops it.",
    sections: [
      {
        title: "1. Create a service account",
        steps: [
          ["Go to <strong>Management › Service accounts</strong>.", "api-service-accounts-empty.webp", "Management, Service accounts."],
          ["Select <strong>New</strong>."],
          ["Enter a <strong>Name</strong> such as <em>District data warehouse</em>, and a <strong>Description</strong> of what it is for."],
          ["Under <strong>Can read</strong>, check only the data the integration needs. A token can never read more than this."],
          ["Under <strong>Can send in</strong>, check anything the integration may add or change. Leave it all unchecked for a read-only account."],
          ["Open <strong>Read the agreement</strong> to read the data-sharing agreement. Check <strong>I accept the agreement for</strong> your school, then select <strong>Create</strong>."],
        ],
        note: "PayGira and Transportation appear only for schools that use them. A grayed one is switched off for your school.",
      },
      {
        title: "Manage a service account",
        steps: [
          ["The list shows each account's <strong>Can read</strong> data, the <strong>Agreement</strong> acceptance, <strong>Active tokens</strong> and <strong>Status</strong>.", "api-service-accounts.webp", "Two service accounts."],
          ["Select <strong>⋮</strong> on a row."],
          ["Choose <strong>Edit</strong>, <strong>Put on hold</strong>, <strong>Turn back on</strong> or <strong>Revoke</strong>.", "api-service-accounts-menu-open-zoom.webp", "Row menu."],
        ],
        list: [
          "<strong>Put on hold</strong> pauses every token the account has. Nothing is deleted. <strong>Turn back on</strong> resumes them.",
          "<strong>Revoke</strong> ends the account and its tokens for good.",
          "Holding, turning back on and revoking each ask for your own password.",
        ],
      },
      {
        title: "2. Create a personal access token",
        steps: [
          ["Go to <strong>Settings › Access tokens</strong>.", "api-tokens-empty.webp", "Settings, Access tokens."],
          ["On the <strong>Personal Access Tokens</strong> tab, select <strong>New</strong>."],
          ["Enter a unique <strong>Name</strong>, choose the <strong>Service account</strong> and when it <strong>Expires in</strong> (30 days, 90 days, 180 days or 1 year)."],
          ["Check the <strong>Scopes</strong> the token needs. A scope its service account does not have is grayed out and says so.", "api-tokens-scopes-zoom.webp", "Scopes."],
          ["Select <strong>Create</strong>. The token shows once, starting with <code>mgr_pat_</code>. Select <strong>Copy</strong>, keep it safe and select <strong>Done</strong>."],
        ],
        warning: "Tokens and secrets are shown once. Managira keeps only a fingerprint, so nobody can show one again, Managira included. Treat them like passwords.",
      },
      {
        title: "3. Create a client secret",
        steps: [
          ["On the <strong>Client Secrets</strong> tab you see your <strong>Client ID</strong>. One client secret works for all your integrations."],
          "Select <strong>New</strong>, add a <strong>Description</strong> if you like, and choose when it <strong>Expires in</strong> (90 days, 180 days, 1 year or 2 years).",
          "Select <strong>Create</strong> and copy the secret. It starts with <code>mgr_cs_</code> and is shown once.",
        ],
        note: "To rotate a secret, make a new one, then choose <strong>Regenerate</strong> or <strong>Revoke</strong> on the old one from its three dots.",
      },
      {
        title: "4. Give the integration its credentials",
        steps: [
          ["Select <strong>How to connect</strong> at the top of the Access tokens page."],
          ["The window shows your <strong>API address</strong> and the calls an integration makes."],
          "Send the integration's administrator the API address, your client ID, the client secret and the token, privately: a password manager or encrypted email, never a text message or chat.",
        ],
      },
      {
        title: "Your allowance and your tokens",
        steps: [
          ["Open the <strong>Usage & allowance</strong> tab. It shows calls used today, your allowance and calls by token for the last 7 days.", "api-usage.webp", "Usage & allowance."],
          ["For a bigger allowance, select <strong>Request more</strong> and say what the extra calls are for."],
        ],
        list: [
          "Each school may make 120 calls a minute and 10,000 a day unless Managira has agreed a bigger allowance.",
          "To stop a token, choose <strong>Revoke</strong> from its three dots. Expired tokens stop working on their own.",
        ],
      },
      {
        title: "What each area allows",
        table: [
          ["Area", "Scope", "What it covers"],
          ["Students", "<code>students.read</code>", "Names, student numbers, gender, class and status."],
          ["Classes & subjects", "<code>classes.read</code>", "Classes, subjects, school years and terms."],
          ["Parents & guardians", "<code>guardians.read</code>", "Parent names, phone numbers, emails and their children."],
          ["Attendance", "<code>attendance.read</code>", "Daily attendance marks by class."],
          ["Grades", "<code>grades.read</code>", "Assessment scores, percentages, grades and positions."],
          ["Staff", "<code>staff.read</code>", "Staff names, roles and email addresses."],
          ["Events & announcements", "<code>calendar.read</code>", "School events and announcements."],
          ["PayGira", "<code>paygira.read</code>", "Bills, balances and payments, for schools that use PayGira."],
          ["Transportation", "<code>transport.read</code>", "Buses, routes, stops and each student's stop, for schools that use Transportation."],
        ],
        text: "The <strong>Can send in</strong> choices (add or update students and parents, mark attendance, enter scores, record payments) use matching <code>.write</code> scopes.",
      },
    ],
    faq: [
      ["Can an integration change data in Managira?", "Only what you check under <strong>Can send in</strong>. With nothing checked, a service account can only read."],
      ["Why is a scope grayed out when I make a token?", "Its service account does not have that permission, or the school has that feature switched off. Edit the service account to add it."],
      ["We lost the token. Can you show it again?", "No. Create a new token, give it to the integration and revoke the old one."],
      ["Can one integration read another school's data?", "No. Every credential belongs to one school, and every call stays inside it."],
      ["I can't find Access tokens in Settings.", "It shows for people with the <strong>Service Accounts</strong> permission and access to the security pages of Settings."],
    ],
    related: ["managira-api", "products-and-integrations", "roles-and-permissions"],
  },
  {
    slug: "managira-api",
    title: "Use the Managira API",
    topic: "Products & integrations",
    order: 21,
    summary: "Get an access token, read students, classes, attendance and grades, keep in sync, and send in students, parents, attendance, scores and payments.",
    tags: ["api", "rest api", "developers", "access token", "updated_since", "integration", "sync", "endpoints"],
    who: "Developers connecting another system, with credentials from <a href=\"/legal/user-documentation/service-accounts-and-access-tokens\">Service accounts and access tokens</a>.",
    intro: "The Managira API is a REST API that speaks JSON. An integration swaps its credentials for a one-hour access token, then reads the areas its service account allows and, where the school allows it, sends information in. Every call stays inside one school.",
    sections: [
      {
        title: "1. Get an access token",
        text: "Send your client ID, client secret and personal access token to <code>/auth/token</code> on your school's API address. The address is under <strong>How to connect</strong> on the Access tokens page and ends in <code>/api/v1</code>.",
        image: "api-guide-zoom.webp",
        caption: "How to connect shows your API address.",
        code: "POST /api/v1/auth/token\nContent-Type: application/json\n\n{\n  \"client_id\": \"YOUR_CLIENT_ID\",\n  \"client_secret\": \"mgr_cs_...\",\n  \"personal_access_token\": \"mgr_pat_...\"\n}\n\n200 OK\n{\n  \"access_token\": \"...\",\n  \"token_type\": \"Bearer\",\n  \"expires_in\": 3600,\n  \"scope\": \"managira.api.access tenant.read students.read\"\n}",
        tip: "Keep the access token for its hour and reuse it. Asking for a new one before every call is slower and counts against the limit on token requests (20 a minute from one address).",
      },
      {
        title: "2. Read data",
        text: "Send the access token in the <code>Authorization</code> header.",
        code: "GET /api/v1/students?limit=100&offset=0\nAuthorization: Bearer YOUR_ACCESS_TOKEN\n\n200 OK\n{\n  \"data\": [ { \"id\": 1042, \"first_name\": \"Emma\", \"last_name\": \"Johnson\", \"status\": \"active\", ... } ],\n  \"limit\": 100,\n  \"offset\": 0,\n  \"has_more\": true,\n  \"next_updated_since\": \"2026-11-09T07:55:00.000Z\"\n}",
      },
      {
        title: "Endpoints",
        table: [
          ["Endpoint", "Returns", "Needs"],
          ["<code>GET /me</code>", "The school and the service account the token acts as", "<code>tenant.read</code>"],
          ["<code>GET /students</code>, <code>/students/{id}</code>", "Students", "<code>students.read</code>"],
          ["<code>GET /classes</code>, <code>/subjects</code>, <code>/school-years</code>, <code>/terms</code>", "School structure", "<code>classes.read</code>"],
          ["<code>GET /guardians</code>", "Parents and guardians with their children", "<code>guardians.read</code>"],
          ["<code>GET /attendance</code>", "Attendance marks", "<code>attendance.read</code>"],
          ["<code>GET /grades</code>", "Assessment results", "<code>grades.read</code>"],
          ["<code>GET /employees</code>", "Staff", "<code>staff.read</code>"],
          ["<code>GET /events</code>, <code>/announcements</code>", "School events and announcements", "<code>calendar.read</code>"],
          ["<code>GET /paygira/bills</code>, <code>/paygira/balances</code>, <code>/paygira/payments</code>", "Billing", "<code>paygira.read</code>"],
          ["<code>GET /transportation/routes</code>, <code>/stops</code>, <code>/buses</code>, <code>/assignments</code>", "Transportation", "<code>transport.read</code>"],
          ["<code>GET /deleted?updated_since=</code>", "Records deleted since a time", "Any area"],
          ["<code>GET /assessments</code>", "Assessments, to send scores to", "<code>grades.read</code>"],
        ],
      },
      {
        title: "3. Send information in",
        text: [
          "Each of these needs its own area checked under <strong>Can send in</strong> on the service account. Send JSON with <code>Content-Type: application/json</code>. Every change is in the school's activity log, marked as done by the service account.",
          "A request that can't be saved changes nothing and answers with the reason. Scores follow the same rules as the gradebook: where teachers approve grades, families see them once the teacher posts them.",
        ],
        table: [
          ["Request", "Does", "Needs"],
          ["<code>POST /students</code>", "Adds a student to a class, enrolled in the current term: <code>first_name</code>, <code>last_name</code>, <code>class_id</code>, and optionally <code>gender</code>, <code>date_of_birth</code>, <code>email</code>, <code>student_number</code>", "<code>students.write</code>"],
          ["<code>PATCH /students/{id}</code>", "Changes those details (not the class: transfers are done in Managira)", "<code>students.write</code>"],
          ["<code>POST /guardians</code>", "Adds a parent linked to <code>student_ids</code>, with an <code>email</code> or <code>phone</code> and a <code>relationship</code>", "<code>guardians.write</code>"],
          ["<code>PATCH /guardians/{id}</code>", "Changes a parent's details, or links more children with <code>add_student_ids</code>", "<code>guardians.write</code>"],
          ["<code>POST /attendance</code>", "Marks a class for a <code>date</code>: <code>records</code> of <code>student_id</code> and <code>present</code> or <code>absent</code>", "<code>attendance.write</code>"],
          ["<code>POST /grades</code>", "Enters scores for an <code>assessment_id</code>: <code>scores</code> of <code>student_id</code> and <code>score</code> (<code>null</code> clears one)", "<code>grades.write</code>"],
          ["<code>POST /paygira/payments</code>", "Records a payment taken elsewhere on a balance (<code>balance_id</code> from <code>/paygira/balances</code>), with <code>amount</code>, <code>method</code> and a <code>reference</code>; the same reference is recorded once", "<code>paygira.write</code>"],
        ],
        code: "POST /api/v1/attendance\nAuthorization: Bearer YOUR_ACCESS_TOKEN\nContent-Type: application/json\n\n{\n  \"date\": \"2026-11-10\",\n  \"class_id\": 146,\n  \"records\": [ { \"student_id\": 1042, \"status\": \"present\" }, { \"student_id\": 1043, \"status\": \"absent\" } ]\n}\n\n200 OK\n{ \"data\": { \"class_id\": 146, \"date\": \"2026-11-10\", \"saved\": [ ... ], \"skipped_student_ids\": [] } }",
      },
      {
        title: "Page through lists",
        text: "Lists return up to 50 rows. Add <code>limit</code> (up to 200) and <code>offset</code> to page. Keep reading while <code>has_more</code> is <code>true</code>.",
      },
      {
        title: "Keep in sync without downloading everything",
        steps: [
          "The first time, read each list in full and keep the <code>next_updated_since</code> value from the answer.",
          "After that (once a day is plenty; hourly at most), add <code>?updated_since=</code> with that value to <code>/students</code>, <code>/guardians</code>, <code>/employees</code>, <code>/attendance</code> and the PayGira lists. You get only what is new or changed. Keep the new <code>next_updated_since</code> each time.",
          "People who leave come back with a status (students: <em>graduated</em> or <em>left</em>; staff: <em>on_hold</em> or <em>removed</em>). Read <code>/deleted?updated_since=</code> for records that were deleted.",
        ],
        code: "GET /api/v1/students?updated_since=2026-11-01T08:00:00Z\nAuthorization: Bearer YOUR_ACCESS_TOKEN",
      },
      {
        title: "Errors and limits",
        table: [
          ["Status", "Meaning", "What to do"],
          ["400 <code>invalid_request</code>", "A parameter is wrong, for example a malformed <code>updated_since</code>", "Fix the request; times look like <code>2026-11-01T08:00:00Z</code>"],
          ["401", "The access token is missing, expired or revoked", "Get a new access token"],
          ["403", "The token doesn't have that area", "Add the scope to the token, if its service account allows it"],
          ["404 / 409", "The record isn't in this school, or it already exists (a student number, a parent's email)", "Check the ID, or update the record that exists"],
          ["429 <code>rate_limited</code> / <code>daily_limit_reached</code>", "Too many calls (120 a minute, 10,000 a day per school by default)", "Wait for the <code>Retry-After</code> seconds, or request a bigger allowance"],
        ],
        note: "Errors come back as <code>{ \"error\": \"...\", \"message\": \"...\" }</code> with a sentence you can show in logs.",
      },
    ],
    faq: [
      ["Is there a sandbox?", "Use a service account that can read only what you are testing, on your own school. Reading never changes data. Leave <strong>Can send in</strong> unchecked until you are ready."],
      ["Which time zone are dates in?", "Times are in UTC (ending in Z). Dates without a time, such as attendance days, are the school's calendar dates."],
      ["Can I get webhooks?", "Not yet. Use <code>updated_since</code> to pick up changes; once a day suits most integrations."],
      ["Where do I make the credentials?", "In <strong>Management › Service accounts</strong> and <strong>Settings › Access tokens</strong>. See <a href=\"/legal/user-documentation/service-accounts-and-access-tokens\">Service accounts and access tokens</a>."],
    ],
    related: ["service-accounts-and-access-tokens", "products-and-integrations"],
  },
];
