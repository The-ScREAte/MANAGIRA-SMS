"use strict";

// Class discussions (feature class_discussions): the guide for teachers, the one for students and the one for parents.
// Parents can take part (read, post, report) in discussions a teacher includes them in.
// Pictures (public/images/docs, class-discussions-*, discussions-*): captured from the local test copy with sample names (Grade 6, the Ice breaker discussion), never a real school.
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
          "<strong>Discussions</strong> is off until a school turns it on. Open <strong>Class &amp; notif. settings</strong>, find <strong>Class menu</strong> and switch on <strong>Discussions</strong>; it then shows in that class's Class Tools. Nothing exists until you start a discussion.",
          "To turn it off for a class again, switch off <strong>Discussions</strong> there. A manager can lock it (a closed padlock) or switch it on or off for every class.",
          "Under <strong>Share with</strong>, the <strong>Discussions</strong> row has <strong>Students</strong> and <strong>Parents</strong>, both on. Switching <strong>Parents</strong> off takes this class's parents out of every discussion; <strong>Students</strong> off keeps students out.",
        ],
        note: "While Discussions is off for a class, nothing shows for it anywhere: no Class Tools item, no student or parent tile. What was posted is kept, and returns when you switch it back on.",
      },
      {
        title: "Start a discussion",
        images: [["discussions-new.webp", "Start a discussion: who can join and whether parents are included."], ["class-discussions-more-options.webp", "More options: a description, files, who can post, colleagues, who sees what and Grade this discussion."]],
        steps: [
          "Select <strong>Discussions</strong> in Class Tools, then <strong>Start a discussion</strong> (or <strong>New</strong>).",
          "Give it a <strong>title</strong>.",
          "Under <strong>Who can join</strong>, choose <strong>Whole class</strong> (every student, including students who join later) or <strong>Chosen students</strong> (search and tick, or <strong>Select all</strong>).",
          "Turn on <strong>Include parents</strong> if the parents of the invited students should read and post. It is off until you do. They are told on their bell and show to students as <em>Parent of Maya J.</em>, and students see that parents are in.",
          "Select <strong>Start</strong>.",
        ],
        note: "Everything else is under <strong>More options</strong>: a description, <strong>Allow files</strong>, <strong>Everyone invited can post</strong> (turn it off for an announcement board where only teachers post), <strong>Add colleagues</strong> (they are told and listed as taking part; teachers who can open the class already see every discussion in it), <strong>Who sees what</strong> and <strong>Grade this discussion</strong>. Hover or tap the small <strong>i</strong> beside a name for a short explanation.",
      },
      {
        title: "Read and post",
        images: [["discussions-teacher.webp", "A graded discussion in the classroom: the list on the left, the conversation on the right."], ["class-discussions-emoji.webp", "The smile button opens emoji above the message box."], ["class-discussions-header-icons.webp", "The top of a closed discussion: People, Reopen, Details and more."]],
        text: [
          "Posts run in order, oldest first, 30 at a time: select <strong>Load earlier posts</strong> for older ones. Only an open discussion checks for new posts, about every 20 seconds while its tab is showing; nothing else on the page does.",
          "Write in the box and press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select the <strong>Send</strong> button (an arrow on a phone). The box starts two lines tall and grows as you type. The paperclip adds up to five files (you can also drag files in or paste a picture); each shows a preview and can be removed before you send.",
          "The smile button opens <strong>emoji</strong>: pick a group, search by name, or use the ones you used last. They go in where your cursor is. Your device's own emoji keyboard works too, and an emoji counts as one character.",
          "Point at a post (or look under it on a touch screen) for small buttons: <strong>Reply</strong>, <strong>Report</strong> (students and parents), <strong>Delete</strong> (your own), and <strong>Hide</strong> (teachers). Select <strong>Reply</strong> and the box says <em>Replying to …</em> (select the × or press Esc to cancel); the reply shows a quote you can select to jump to the post it answers.",
          "Posts that are new to you since you last opened the discussion show a <strong>New</strong> tag, with a <strong>New</strong> line above the first of them. A post a teacher hid can't be replied to (show it again first).",
          "Pictures are drawn again by Managira: turned the right way up, at most 1600 pixels wide, with any location data removed. A link is shown as a plain link that opens in a new tab; nothing is opened inside the page for you.",
        ],
      },
      {
        title: "Share pictures, videos, recordings and documents",
        text: [
          "Select the paperclip, drag files onto the conversation, or paste a picture. Up to five files go with one post. Each file shows a thumbnail (a video's is a frame from it), a progress bar and a cancel button, and you can keep typing while they send. <strong>Send</strong> waits only for files still on their way.",
        ],
        table: [
          ["Kind", "Accepted", "Up to"],
          ["Pictures", "JPG, PNG, GIF, WebP", "15 MB before they are made smaller"],
          ["Videos", "MP4, MOV, M4V, WebM, OGV", "250 MB"],
          ["Recordings", "MP3, M4A, WAV, OGG, WebM audio, AAC", "50 MB"],
          ["Documents", "PDF, Word, Excel, PowerPoint, TXT, CSV, RTF", "25 MB"],
        ],
        note: "Pictures are made smaller in the browser (at most 1600 pixels wide) and drawn again by Managira, which removes camera and location data. Videos and big files go straight to Managira's private storage and never through the web server. Managira checks what a file really is, not just its name, and refuses web pages, scripts, programs, SVG pictures, archives and files with macros. A file is opened only by people who may see its post, through a link that works for a few minutes. Videos play in the page when you press play.",
      },
      {
        title: "Who sees what",
        text: [
          "Under <strong>More options › Who sees what</strong> in the New discussion and Edit details pop-ups you decide when students see other students' posts. You and the other staff always see everything. You can change it later; it applies from then on.",
        ],
        table: [
          ["Choice", "What a student sees"],
          ["<strong>Everyone sees every post</strong> (the default)", "Every post, as discussions have always worked."],
          ["<strong>Only after they post first</strong>", "Their own posts and yours until they have posted; then everyone's. A banner says <em>Post first to see your classmates' answers</em>."],
          ["<strong>Only after their grade is posted</strong>", "Graded discussions only. Classmates' posts show once that student's grade is posted."],
          ["<strong>From a date and time</strong>", "Their own posts and yours until then, then everyone's. The banner gives the day and time."],
          ["<strong>Never</strong>", "Only their own posts and your posts to everyone or to them."],
        ],
        list: [
          "<strong>Parents see</strong> (where parents are included): <em>every post their child may see</em>, or <em>only their child's posts and your posts to them</em>.",
          "<strong>Post to one student:</strong> beside <strong>Send</strong>, choose <em>Only &lt;student&gt;</em>. That post is seen by that student, their included parents and staff, and is marked <em>Just for you</em> to them. When others' posts are hidden, replying to a student's post starts with that student chosen.",
          "A reply to a post a student can't see shows <em>Hidden until you post</em> (or the matching reason) instead of the words. Counts, the unread number and the tile badge also count only what that person may see, and the files of a post follow the same rule.",
          "Grading is not affected: counting follows the discussion, not what is shown.",
        ],
      },
      {
        title: "Delete your own post",
        text: [
          "A student, a parent or a member of staff can delete their own post while nobody has replied to it and for two hours after posting it. Point at the post (or look under it on a phone), select the bin (<strong>Delete</strong>) and confirm. Everyone else stops seeing it, it stops counting for grading and in the lists, and its files stop opening for them. Staff still see it greyed as <em>Deleted by the author</em>, with the original words kept for safety review. The activity log records who deleted a post and where, never what it said. To remove someone else's post, hide it.",
        ],
      },
      {
        title: "Keep it safe: hide, pause, remove, close",
        images: [["discussions-moderate.webp", "A reported post and a hidden post in the same discussion."], ["class-discussions-needs-attention.webp", "Needs attention: keep a reported post or hide it; show a hidden post again."], ["class-discussions-people.webp", "People in this discussion: pause posting or remove someone."]],
        table: [
          ["Do this", "What happens"],
          ["<strong>Hide</strong> a post", "Students and parents see <em>This post was hidden by a teacher</em>, not what it said and not its files. You still read it, with who hid it and why, and you can <strong>Show again</strong>. Nothing is ever deleted."],
          ["<strong>Pause posting</strong> for a student or a parent (People)", "They can still read the discussion but can't post. <strong>Allow posting</strong> undoes it."],
          ["<strong>Remove</strong> a student or a parent (People)", "They no longer see the discussion at all. <strong>Add back</strong> returns them. Removing a student also takes their parents out of it."],
          ["<strong>Close discussion</strong> (the lock icon, or the ⋯ menu)", "Everyone can read but nobody can post, and the thread says so. Closing also ends any reopening for chosen people (below)."],
          ["<strong>Reopen</strong> (the button in the banner, the unlock icon, or the ⋯ menu)", "The discussion is open again for everybody who was in it."],
          ["<strong>Reopen for chosen people</strong>", "Only the people you tick can post again; everyone else can still read but not post. See below."],
          ["<strong>Let them post again</strong> (People, on a closed discussion)", "Reopens it for just that person. <strong>Close it again for them</strong> undoes it."],
          ["<strong>Pin</strong> (the ⋯ menu)", "Keeps the discussion at the top of the list."],
          ["<strong>Edit details</strong> (the ⋯ menu)", "Change the title, the description, files, who can post, and whether parents are included (turning it on invites them)."],
        ],
        note: "Every hide, pause, removal, close and reopen is written to the activity log with who did it, what and why. What students write is never copied into the log.",
      },
      {
        title: "Reopen a closed discussion, for everyone or for chosen people",
        text: [
          "A closed discussion can be reopened for everyone, or only for the people you choose. That is useful when most of the class is done but a few students (or a parent, or a colleague) still need to add something.",
        ],
        steps: [
          "Open the closed discussion and select <strong>Reopen</strong> in the banner (or the unlock icon at the top, or the ⋯ menu). It offers <strong>Reopen for everyone</strong> and <strong>Reopen for chosen people</strong>.",
          "Select <strong>Reopen for chosen people</strong>. Tick students, parents (where parents are included) and invited colleagues from the discussion's own list. Search by name, or use <strong>Select all</strong>. People whose posting is paused, or who were removed, can't be chosen.",
          "Select <strong>Reopen for N people</strong>. Only they can post. Everybody else sees <em>Closed for you. Reopened for N people.</em> and can read but not post. The title shows <strong>Closed</strong> and <strong>Reopened for N</strong>, and so does the list.",
          "To change one person later, open <strong>People</strong> and use <strong>Let them post again</strong> or <strong>Close it again for them</strong>. <strong>Close it again for everyone</strong> in the ⋯ menu ends every reopening at once.",
        ],
        note: "People you reopen it for get one bell notice. Closing the discussion again, or reopening it for everyone, clears the choices. Each reopening is written to the activity log with who did it and how many people (never any text). Reopening for chosen people never adds anyone new to a discussion.",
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
        title: "Grade a discussion",
        images: [["class-discussions-grade-setup.webp", "Grade this discussion: subject, out of, and how posts and replies count."], ["class-discussions-review-list.webp", "Gradebook › Review Assessment lists the discussions to grade."], ["class-discussions-grading-screen.webp", "The marking screen: students on the left, their posts on the right, and the score."], ["gradebook-discussion-popup.webp", "From the gradebook, a student's message icon shows their posts and the suggested score."]],
        text: [
          "A discussion can be a graded assessment in the gradebook. Managira counts each student's posts and replies and suggests a score; you check it and give the grade. You need <strong>Manage Assessments &amp; Scores</strong>, and a teacher grades only the subjects they teach.",
        ],
        steps: [
          "When you start or edit a discussion, open <strong>More options</strong> and switch on <strong>Grade this discussion</strong> (it is off until you do).",
          "Choose the <strong>subject or course</strong>, the <strong>assessment name</strong> (it starts as the discussion's title) and what it is <strong>out of</strong> (10 to start). The <strong>category</strong> is the same choice as on Create test.",
          "Under <strong>How it is graded</strong>, say how many <strong>original posts</strong> and <strong>replies to classmates</strong> are needed and what share of the grade each is worth (50% and 50% to start). Add a <strong>quality</strong> share if you want to mark that part yourself. The shares must add up to 100%. A line under them reads back the rule, for example <em>Needs 1 post and 2 replies. 5 points for posts, 5 for replies.</em>",
          "Optionally switch on <strong>Stop counting at a set time</strong> and choose the time: posts after it don't count, and reopening the discussion won't change that. Off means counting stops when the discussion is closed.",
          "Save. The assessment appears in the gradebook for that subject and term, like any other. It is never sent to Google Classroom.",
        ],
        subsections: [
          { title: "What counts", list: [
            "An <strong>original post</strong> is a student's post that isn't a reply. A <strong>reply</strong> answers someone else's post (a classmate's, yours or a parent's). A reply to your own post counts as neither.",
            "Hidden posts don't count until you show them again. Posts by parents and teachers never count. Muted students' posts still count. A student who leaves the class or graduates isn't graded.",
            "The suggested score is each share multiplied by how much of the needed number the student reached, plus any quality points you give, rounded to two decimals.",
          ] },
          { title: "Mark the students", steps: [
            "Open <strong>Gradebook › Review Assessment</strong> in Class Tools (or <strong>Grade students</strong> in the discussion). <strong>Discussions to grade</strong> lists each with <em>X of Y graded</em>.",
            "Select <strong>Grade</strong>. Students are on the left with <em>Not graded</em>, <em>Suggested</em> or <em>Graded</em>, their counts and the suggested score. On the right you see everything the selected student posted, each reply with the post it answers, and why a post doesn't count (a post the student deleted doesn't count either). You can also open it from the gradebook: <strong>Open grading</strong> in the column heading, or a student's dot.",
            "Select <strong>Use suggested score</strong> or type your own, add a comment if you like, then <strong>Save</strong> or <strong>Save and next</strong>. The score box, <strong>Save</strong> and <strong>Save and next</strong> sit in one row at the bottom that stays in view. <strong>Previous</strong> and <strong>Next</strong> are one control with <em>Student 3 of 18</em> between them; <strong>Next not graded</strong> and the arrow keys also move around, and Ctrl+Enter (Cmd+Enter on a Mac) to save and go on.",
            "<strong>Suggest all</strong> fills a proposed score for every student who isn't graded yet, after you confirm. They stay suggestions until you save each one, and a grade you saved is never changed.",
            "Saved grades wait for your approval like any score: select <strong>Post grades</strong> on this screen, or the ✓ on the gradebook, and families see them then.",
          ] },
          { title: "Open, closed and reopened", list: [
            "The marking screen, the gradebook column and the pop-up all say <em>Discussion open</em> or <em>Discussion closed</em> (and <em>reopened for N</em>), and which time counting stops at. The assessment's lock is separate: locking it stops score changes, closing the discussion doesn't, and reopening the discussion doesn't unlock it.",
            "When you close (end) a discussion, counting stops at that moment unless you set <strong>Counts until</strong>. Suggested scores are recalculated the same way everywhere. Scores you saved never change, and everything students posted stays readable.",
            "Reopening for everyone starts counting again. Reopening for chosen people counts what those people post after it was reopened for them; everyone else stays cut off. A <strong>Counts until</strong> time always wins over a reopening. Hiding or deleting a post, even after the discussion closed, updates the counts straight away.",
          ] },
          { title: "Changing things later", list: [
            "Change the rules whenever you like: suggestions follow, scores you saved never change.",
            "Once a grade is saved, the subject, name, out of and category are fixed.",
            "Turn <strong>Grade this discussion</strong> off to stop counting; the assessment and its grades stay in the gradebook. Closing a discussion doesn't change grades.",
          ] },
        ],
        note: "Grading sends no email. Families hear about a grade only through the usual new-grade notice when you post it.",
      },
      {
        title: "Limits",
        list: [
          "A post can be up to 4,000 characters (an emoji is one character), with up to 5 files. Pictures up to 15 MB, documents 25 MB, recordings 50 MB and videos 250 MB.",
          "A person can post 10 times a minute and 200 times a day, and can have 10 unfinished uploads at a time.",
          "Pictures, videos, recordings, PDF, Word, Excel, PowerPoint, text and CSV files are accepted, and Managira checks what a file really is, not just its name. Web pages, scripts, programs, SVG pictures, archives and files with macros are refused.",
        ],
      },
    ],
    faq: [
      ["Why don't I see Discussions in Class Tools?", "It is off until it is switched on for this class (Class &amp; notif. settings › Class menu › <strong>Discussions</strong>), or you can't open this class."],
      ["Can parents post?", "Yes, in a discussion where you ticked <strong>Include their parents</strong>. They read and post like students do, with the same file and rate limits, and you can pause or remove a parent, hide their posts or close the discussion."],
      ["Why can't I turn on grading?", "The option shows only if you hold <strong>Manage Assessments &amp; Scores</strong> and teach at least one subject in the class. Ask a manager if it's missing."],
      ["A grade changed nothing for parents.", "A saved grade waits for your approval. Select <strong>Post grades</strong> on the marking screen or the ✓ in the gradebook."],
      ["Can I take parents out of every discussion in a class?", "Yes. In the class's settings, switch off <strong>Share with › Discussions › Parents</strong>."],
      ["Can students message each other privately?", "No. There are no direct messages. Students only talk in a discussion you opened."],
      ["Can I delete a post?", "Hide it instead. A hidden post is kept for staff, and students see only that a teacher hid it."],
      ["A student left the class. What happens to their access?", "It ends at once. A student who moves to another class, or graduates, no longer sees the discussion."],
      ["Does everyone get an email for each post?", "No. Posts never send email. Invited colleagues and parents, and reported posts, show on the bell, and unread posts are counted on the Discussions tile and list."],
    ],
    related: ["class-page", "class-settings", "student-discussions", "parent-discussions", "student-portal", "parent-portal", "grading-or-marking-assessment"],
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
          "Read the posts, oldest first. Select <strong>Load earlier posts</strong> to go further back. On a phone or tablet, the back arrow at the top takes you back to the list.",
        ],
      },
      {
        title: "Write a post",
        steps: [
          "Type in the box at the bottom. Press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select <strong>Send</strong> (an arrow on a phone). Select the smile button to add an emoji.",
          "To share a picture, a video, a recording or a file, select the paperclip, drag it onto the conversation, or paste a picture. You can add up to five (pictures up to 15 MB, documents 25 MB, recordings 50 MB, videos 250 MB). Each shows a progress bar and a cancel button; you can keep typing, and <strong>Send</strong> is ready when the files are. Pictures are made smaller for you.",
          "To take back a post you wrote by mistake, point at it and select the bin. You can delete it only if nobody has replied and within two hours.",
          "To answer someone, point at their post (or look under it on a phone) and select <strong>Reply</strong> (a classmate's, your teacher's or a parent's). The box says <em>Replying to …</em>, and your post shows a quote of theirs; select the quote to jump to the post it answers.",
          "Posts you haven't read yet have a <strong>New</strong> tag, and a <strong>New</strong> line above the first one.",
        ],
        note: "You can't post in a discussion that is closed, one where only teachers post, or while your teacher has paused your posting. You can still read it. A teacher can reopen a closed discussion for just some people: if it is reopened for you, a green note says so and the box comes back; if not, the bar at the bottom says <em>Closed for you</em>. You can't reply to a post a teacher hid.",
      },
      {
        title: "When you can't see everyone's posts",
        text: [
          "Your teacher can choose when you see classmates' posts. A banner says why: <em>Post first to see your classmates' answers</em>, <em>Classmates' posts show on Friday 3:00 PM</em>, <em>Classmates' posts are hidden until grades are posted</em>, or you see only your own posts and your teacher's. A reply to a post you can't see yet shows <em>Hidden until you post</em>. A post marked <em>Just for you</em> is from your teacher to you alone.",
        ],
      },
      {
        title: "When a discussion is graded",
        text: [
          "Some discussions are graded. A strip at the top shows <em>your own</em> progress, for example <em>Graded: 1 of 1 post · 1 of 2 replies</em>. It updates as you post. Nobody else's progress is shown to you.",
          "A <strong>post</strong> is something you start; a <strong>reply</strong> answers someone else's post. A reply to your own post doesn't count, and a post a teacher hid doesn't count while it is hidden.",
          "Your teacher gives the grade. You see it in your grades only after your teacher posts it, like any other grade. Closing the discussion doesn't change it.",
        ],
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
      ["Why can't I see my classmates' posts?", "Your teacher chose when they show: after you post, after your grade is posted, from a set time, or not at all. The banner at the top says which."],
      ["I don't have a Discussions tile.", "Your teacher hasn't invited you to a discussion yet, or your class has Discussions turned off."],
      ["Can my parents see what I post?", "Only if your teacher included parents in that discussion. Then the note <em>Parents are in this discussion</em> shows, and parents can read and post there."],
      ["Why can't I post?", "The discussion may be closed (a teacher may have reopened it for only some people), set so only teachers post, or your teacher paused your posting."],
      ["I posted enough. Why don't I see a grade?", "Your teacher still has to check it and post the grade. Until then it isn't shown."],
    ],
    related: ["student-portal", "class-discussions", "student-forms-and-portfolio", "student-results"],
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
          "The tile is on the page of each child who is in a discussion that includes parents, and its list shows only that child's discussions. If a discussion has two of your children in it, you see it on each of their pages.",
          "Select a discussion in the list.",
          "Read the posts, oldest first. Select <strong>Load earlier posts</strong> to go further back.",
        ],
      },
      {
        title: "Write a post",
        steps: [
          "Type in the box at the bottom, then press <strong>Ctrl+Enter</strong> (<strong>Cmd+Enter</strong> on a Mac) or select <strong>Send</strong> (an arrow on a phone). Select the smile button to add an emoji.",
          "To add a picture, a video, a recording or a file, select the paperclip or drag it onto the conversation: up to five (pictures up to 15 MB, documents 25 MB, recordings 50 MB, videos 250 MB), each with a progress bar and a cancel button.",
          "To take back a post you wrote by mistake, point at it and select the bin, if nobody has replied and within two hours.",
          "With more than one child in the discussion, choose <strong>Parent of …</strong> in the bar under the box to say which child you are posting for.",
          "Select <strong>Reply</strong> under a post (a teacher's or a student's) to answer it. The box says <em>Replying to …</em>, and your post shows a quote of theirs. Posts you haven't read yet have a <strong>New</strong> tag.",
        ],
        note: "You can't post in a discussion that is closed, one where only teachers post, or while a teacher has paused your posting. You can still read it. A teacher can reopen a closed discussion for only some people: it then says <em>Closed for you. Reopened for N people.</em> or, if it is reopened for you, you can post. You can't reply to a post a teacher hid. Nobody can message anyone privately.",
      },
      {
        title: "What others see",
        list: [
          "You show as <strong>Parent of Maya J.</strong> (your child's first name and the first letter of their last name) to students and other parents. Your own name and contact details are never shown to them.",
          "Teachers see your name and which child you post for.",
          "Students are told that parents are in the discussion, and can read what you write: keep it kind and short.",
          "A post a teacher hid shows <em>This post was hidden by a teacher</em>, never its words or files.",
          "The teacher chooses what parents see: every post your child may see, or only your child's posts, the posts of your child's parents and the teacher's posts to everyone or to your child. A note at the top says which. A post marked <em>Just for you</em> is the teacher's to your child alone.",
        ],
        tip: "If a post isn't kind or doesn't feel right, select <strong>Report</strong> on it. The class's teachers are told. To talk with a teacher privately, use <strong>Messages</strong> on your child's page. See " + link("parent-messages", "Messages") + ".",
      },
    ],
    faq: [
      ["I don't see Discussions on my child's page.", "That child isn't in a discussion that includes parents yet, or the class doesn't share Discussions with parents. Another child of yours may still have the tile on their page."],
      ["Can students see my name?", "No. They see <em>Parent of</em> your child's first name and last initial. Teachers see your name."],
      ["Why can't I post?", "The discussion may be closed (a teacher may have reopened it for only some people), set so only teachers post, or a teacher paused your posting."],
    ],
    related: ["parent-portal", "class-discussions", "parent-messages", "student-discussions"],
  },
];
