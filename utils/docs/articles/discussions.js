"use strict";

// Class discussions (feature class_discussions): the guide for teachers, the one for students and the one for parents.
// Parents can take part (read, post, report) in discussions a teacher includes them in.
// Pictures to capture later (public/images/docs, with sample names, never a real school):
//   class-discussions-list.webp         the Discussions tab: the list on the left, a conversation on the right
//   class-discussions-new.webp          the New discussion pop-up (Who can join: students, parents, other staff; the switches)
//   class-discussions-needs-attention.webp   the Needs attention strip with a reported post
//   class-discussions-hidden.webp       a hidden post as a teacher sees it
//   class-discussions-people.webp       People in this discussion (students, parents and colleagues; Pause posting, Remove)
//   class-discussions-settings.webp     Class settings with Discussions (on) and its Share with row
//   class-discussions-parent-post.webp  a discussion that includes parents, a post shown as "Parent of Maya J." and, for staff, the parent's own name
//   student-discussions-tile.webp       the student dashboard with the Discussions tile and its badge
//   student-discussions-thread.webp     a student's conversation with a picture and the composer
//   parent-discussions-tile.webp        a child's page with the Discussions tile and its badge
//   parent-discussions-thread.webp      a parent's conversation: the list, a post, and the composer with "Posting as Parent of ..."
const link = (slug, text) => `<a href="/legal/user-documentation/${slug}">${text}</a>`;

module.exports = [
  {
    slug: "class-discussions",
    title: "Class discussions: talk with your class, safely",
    topic: "Classroom & attendance",
    order: 4,
    summary: "Open a discussion board in a class, invite students and, if you like, their parents, share pictures and files, and hide a post, pause someone or close it.",
    tags: ["class discussions", "discussion board", "discussions", "class chat", "students talk", "hide a post", "close a discussion", "reopen a discussion", "mute a student", "report a post", "moderate", "share files with students", "class forum", "invite students", "parents in discussions", "parent of"],
    who: "Teachers and assistant teachers of the class, and managers. A supervisor opens the classes they are assigned to, or every class where they hold a permission that gives them every class.",
    intro: "A <strong>discussion</strong> is a board in one class where the students you invite, and their parents if you include them, can talk, share pictures and files, and learn from each other. You choose who is in it, and you can hide a post, pause someone, or close the whole discussion at any time. There are no private messages anywhere: every post is in a discussion a teacher opened.",
    sections: [
      {
        title: "Discussions in Class Tools",
        steps: [
          "<strong>Discussions</strong> is in Class Tools for every class. Nothing exists until you start a discussion.",
          "To turn it off for a class, open <strong>Class &amp; notif. settings</strong> and switch off <strong>Discussions</strong>. A manager can lock it (a closed padlock) or switch it off for every class.",
          "Under <strong>Share with</strong>, the <strong>Discussions</strong> row has <strong>Students</strong> and <strong>Parents</strong>, both on. Switching <strong>Parents</strong> off takes this class's parents out of every discussion; <strong>Students</strong> off keeps students out.",
        ],
        note: "While Discussions is off for a class, nothing shows for it anywhere: no Class Tools item, no student or parent tile. What was posted is kept, and returns when you switch it back on.",
      },
      {
        title: "Start a discussion",
        images: [["discussions-new.webp", "Start a discussion: who can join and whether parents are included."]],
        steps: [
          "Select <strong>Discussions</strong> in Class Tools, then <strong>Start a discussion</strong> (or <strong>New</strong>).",
          "Give it a <strong>title</strong> and, if you like, a short description.",
          "<strong>Who can join: students.</strong> Choose <strong>The whole class</strong> (every student, including students who join the class later) or <strong>Chosen students</strong> (search and tick, or <strong>Select all</strong>).",
          "<strong>Include their parents</strong> (off until you tick it): the parents of the invited students can read and post. They are told on their bell, see the discussion under Discussions on their child's page, and show to students as <em>Parent of Maya J.</em>. Students see a quiet note that parents are in the discussion.",
          "<strong>Who can join: other staff</strong> (optional): colleagues are told on their bell and listed as taking part. Only people who can open this class can be added; teachers who can open the class can already see every discussion in it.",
          "Choose <strong>Allow files</strong> (pictures, PDF, Word, Excel, PowerPoint and text, up to 10 MB each) and <strong>Everyone invited can post</strong> (turn it off for an announcement board where only teachers post).",
          "Select <strong>Create discussion</strong>.",
        ],
      },
      {
        title: "Read and post",
        images: [["discussions-teacher.webp", "A discussion in the classroom."]],
        text: [
          "Posts run in order, oldest first, 30 at a time: select <strong>Load earlier posts</strong> for older ones. Only an open discussion checks for new posts, about every 20 seconds while its tab is showing; nothing else on the page does.",
          "Write in the box and press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select <strong>Send</strong>. Select the paperclip, or paste a picture, to add up to five files; each shows a preview and can be removed before you send. Select <strong>Reply</strong> on a post to quote it.",
          "Pictures are drawn again by Managira: turned the right way up, at most 1600 pixels wide, with any location data removed. A link is shown as a plain link that opens in a new tab; nothing is opened inside the page for you.",
        ],
      },
      {
        title: "Keep it safe: hide, pause, remove, close",
        images: [["discussions-moderate.webp", "Hide a post that should not be there."]],
        table: [
          ["Do this", "What happens"],
          ["<strong>Hide</strong> a post", "Students and parents see <em>This post was hidden by a teacher</em>, not what it said and not its files. You still read it, with who hid it and why, and you can <strong>Show again</strong>. Nothing is ever deleted."],
          ["<strong>Pause posting</strong> for a student or a parent (People)", "They can still read the discussion but can't post. <strong>Allow posting</strong> undoes it."],
          ["<strong>Remove</strong> a student or a parent (People)", "They no longer see the discussion at all. <strong>Add back</strong> returns them. Removing a student also takes their parents out of it."],
          ["<strong>Close discussion</strong> (the ⋯ menu)", "Everyone, you included, can read but nobody can post, and a banner says so. <strong>Reopen discussion</strong> in the same menu."],
          ["<strong>Pin</strong> (the ⋯ menu)", "Keeps the discussion at the top of the list."],
          ["<strong>Edit details</strong> (the ⋯ menu)", "Change the title, the description, files, who can post, and whether parents are included (turning it on invites them)."],
        ],
        note: "Every hide, pause, removal, close and reopen is written to the activity log with who did it, what and why. What students write is never copied into the log.",
      },
      {
        title: "When a student or a parent reports a post",
        steps: [
          "A student or a parent can select <strong>Report</strong> on another person's post. The class's staff get a bell notice once for that post.",
          "Open the discussion: a <strong>Needs attention</strong> strip lists reported and hidden posts.",
          "Select <strong>Hide</strong> to hide the post (this also clears its reports), or <strong>Keep it</strong> to leave it and clear the reports. <strong>Jump to post</strong> scrolls to it.",
        ],
        tip: "Staff see a parent's own name and which child they post for; students and other parents see only <em>Parent of Maya J.</em>, never the parent's name or details.",
      },
      {
        title: "Limits",
        list: [
          "A post can be up to 4,000 characters, with up to 5 files, each up to 10 MB and 25 MB together.",
          "A person can post 10 times a minute and 200 times a day.",
          "Only pictures (JPG, PNG, GIF, WebP), PDF, Word, Excel, PowerPoint and plain text files are accepted, and Managira checks what a file really is, not just its name. Web pages, scripts, programs, SVG pictures and files with macros are refused.",
        ],
      },
    ],
    faq: [
      ["Why don't I see Discussions in Class Tools?", "It is switched off for this class (Class &amp; notif. settings › <strong>Discussions</strong>), or you can't open this class."],
      ["Can parents post?", "Yes, in a discussion where you ticked <strong>Include their parents</strong>. They read and post like students do, with the same file and rate limits, and you can pause or remove a parent, hide their posts or close the discussion."],
      ["Can I take parents out of every discussion in a class?", "Yes. In the class's settings, switch off <strong>Share with › Discussions › Parents</strong>."],
      ["Can students message each other privately?", "No. There are no direct messages. Students only talk in a discussion you opened."],
      ["Can I delete a post?", "Hide it instead. A hidden post is kept for staff, and students see only that a teacher hid it."],
      ["A student left the class. What happens to their access?", "It ends at once. A student who moves to another class, or graduates, no longer sees the discussion."],
      ["Does everyone get an email for each post?", "No. Posts never send email. Invited colleagues and parents, and reported posts, show on the bell, and unread posts are counted on the Discussions tile and list."],
    ],
    related: ["class-page", "class-settings", "student-discussions", "parent-discussions", "student-portal", "parent-portal"],
  },
  {
    slug: "student-discussions",
    title: "Student portal: Discussions",
    topic: "Student portal",
    order: 8,
    summary: "Read and join the class discussions your teacher invited you to: write, add a picture or a file, reply, and report a post that isn't kind.",
    tags: ["student discussions", "discussions", "class discussion", "post a message", "reply", "report a post", "student portal discussions", "share a picture", "hidden post"],
    who: "Students whose teacher invited them to a discussion, while their class has Discussions on and shares them with students.",
    intro: "When your teacher invites you to a class discussion, a <strong>Discussions</strong> tile appears on your dashboard with a number for what is new. The tile is not there until you are invited to one.",
    sections: [
      {
        title: "Open a discussion",
        images: [["discussions-student.webp", "A student's view of a discussion."]],
        steps: [
          "On your dashboard, select <strong>Discussions</strong>. Your bell also tells you when you are invited.",
          "Select a discussion in the list. A number beside it counts the posts you haven't read.",
          "Read the posts, oldest first. Select <strong>Load earlier posts</strong> to go further back. On a phone, <strong>Discussions</strong> at the top takes you back to the list.",
        ],
      },
      {
        title: "Write a post",
        steps: [
          "Type in the box at the bottom. Press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select <strong>Send</strong>.",
          "To share a picture or a file, select the paperclip. You can add up to five, each up to 10 MB: pictures, PDF, Word, Excel, PowerPoint and text files.",
          "To answer one post, select <strong>Reply</strong> on it first.",
        ],
        note: "You can't post in a discussion that is closed, one where only teachers post, or while your teacher has paused your posting. You can still read it.",
      },
      {
        title: "Be kind: reporting and hidden posts",
        text: [
          "Think before you post: your teacher and your class can read it. Don't share private details, such as your address or phone number.",
          "If a post isn't kind or doesn't feel right, select <strong>Report</strong> on it. Your teacher is told and will take a look. Your name is not shown to the class.",
          "A post a teacher hid shows <em>This post was hidden by a teacher</em>. You can't see what it said.",
          "If your teacher included parents, a quiet note says <em>Parents are in this discussion</em>. Their posts show as <em>Parent of Maya J.</em>, so you know who is writing without seeing anyone's full name.",
        ],
      },
    ],
    faq: [
      ["I don't have a Discussions tile.", "Your teacher hasn't invited you to a discussion yet, or your class has Discussions turned off."],
      ["Can my parents see what I post?", "Only if your teacher included parents in that discussion. Then the note <em>Parents are in this discussion</em> shows, and parents can read and post there."],
      ["Why can't I post?", "The discussion may be closed, set so only teachers post, or your teacher paused your posting."],
    ],
    related: ["student-portal", "class-discussions", "student-forms-and-portfolio"],
  },
  {
    slug: "parent-discussions",
    title: "Parent portal: class discussions",
    topic: "Parent portal",
    order: 15,
    summary: "Join the class discussions your child's teacher included you in: read, write, add a picture or a file, and report a post that isn't kind.",
    tags: ["parent discussions", "class discussions parents", "join a discussion", "post in a discussion", "child's discussions", "parent portal discussions", "parent of", "hidden post", "report a post"],
    who: "Parents and guardians, for discussions a teacher included parents in, through their own children.",
    intro: "A teacher can open a discussion board in your child's class and include the parents of the students invited. When you are in one, a <strong>Discussions</strong> tile appears on your child's page with a number for what is new.",
    sections: [
      {
        title: "Open a discussion",
        images: [["discussions-parent.webp", "A parent reads the discussion their child is in."]],
        steps: [
          "Open your child's page and select <strong>Discussions</strong>. Your bell also tells you when you are invited.",
          "Select a discussion in the list. If you have more than one child in the class, it is listed once, with their names.",
          "Read the posts, oldest first. Select <strong>Load earlier posts</strong> to go further back.",
        ],
      },
      {
        title: "Write a post",
        steps: [
          "Type in the box at the bottom, then press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select <strong>Send</strong>.",
          "To add a picture or a file, select the paperclip: up to five, each up to 10 MB (pictures, PDF, Word, Excel, PowerPoint and text).",
          "With more than one child in the discussion, choose <strong>Parent of …</strong> beside the box to say which child you are posting for.",
          "Select <strong>Reply</strong> on a post to answer it.",
        ],
        note: "You can't post in a discussion that is closed, one where only teachers post, or while a teacher has paused your posting. You can still read it. Nobody can message anyone privately.",
      },
      {
        title: "What others see",
        list: [
          "You show as <strong>Parent of Maya J.</strong> (your child's first name and the first letter of their last name) to students and other parents. Your own name and contact details are never shown to them.",
          "Teachers see your name and which child you post for.",
          "Students are told that parents are in the discussion, and can read what you write: keep it kind and short.",
          "A post a teacher hid shows <em>This post was hidden by a teacher</em>, never its words or files.",
        ],
        tip: "If a post isn't kind or doesn't feel right, select <strong>Report</strong> on it. The class's teachers are told. To talk with a teacher privately, use <strong>Messages</strong> on your child's page. See " + link("parent-messages", "Messages") + ".",
      },
    ],
    faq: [
      ["I don't see Discussions on my child's page.", "No teacher has included you in a discussion yet, or the class doesn't share Discussions with parents."],
      ["Can students see my name?", "No. They see <em>Parent of</em> your child's first name and last initial. Teachers see your name."],
      ["Why can't I post?", "The discussion may be closed, set so only teachers post, or a teacher paused your posting."],
    ],
    related: ["parent-portal", "class-discussions", "parent-messages", "student-discussions"],
  },
];
