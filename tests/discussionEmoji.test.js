// Class discussions: emoji, and the markup of the simplified screens (feature class_discussions).
// Emoji are four bytes in UTF-8 and two units in a JavaScript string. These tests check that posts keep them whole end to end
// (text cleaning, the 4,000-character limit counted in characters, a cut that never lands inside one, names of files, what the
// database stores), that anything typed beside them still stays plain text, and that the picker and the screens are built the way
// the rules say (icon buttons with names, no inline handlers, no outside address, nothing fetched while idle).
// The database part runs only against a local copy (127.0.0.1 / localhost); every row belongs to one throwaway school.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const url = process.env.DB_CONNECTION_STRING || "";
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(url);
const maybe = local ? test : test.skip;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

const { Pool } = require("pg");
const features = require("../utils/shards/features");
const discussions = require("../utils/classDiscussions");
const files = require("../utils/discussionFiles");

const FAMILY = "👨‍👩‍👧"; // man, woman, girl joined by zero-width joiners
const TEACHER = "🧑‍🏫";
const FLAG = "🏳️‍🌈"; // a flag, a variation selector and a joiner
const chars = (text) => Array.from(text).length;
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// ── Text cleaning (no database) ────────────────────────────────────────────────────────────────
test("emoji survive cleaning whole, including the ones joined from several (family, profession, flag)", () => {
  const text = `Hi 😀 ${FAMILY} ${TEACHER} ${FLAG} ✌️ 👍🏽 done`;
  assert.equal(discussions.cleanText(text, 4000), text);
  assert.equal(discussions.cleanLine(text, 120), text);
  assert.ok(Buffer.byteLength(text) > text.length, "they take more than one byte each");
});
test("invisible controls go (zero-width spaces, direction marks, control characters) but the emoji joiner stays", () => {
  const dirty = `a​b‮c⁦d\u0007e﻿${FAMILY}`;
  assert.equal(discussions.cleanText(dirty, 100), `abcde${FAMILY}`);
  assert.equal(discussions.cleanLine(dirty, 100), `abcde${FAMILY}`);
  assert.ok(discussions.cleanText(FAMILY, 10).includes("‍"), "the zero-width joiner holding a family together is kept");
});
test("a half emoji (a lone surrogate) is dropped, never stored as a broken character", () => {
  assert.equal(discussions.cleanText("ok \ud83d and \ude00 end", 100), "ok  and  end");
  assert.ok(!lone.test(discussions.cleanLine("x\ud83d", 10)));
});
test("length is counted in characters: an emoji is one, and a cut never lands inside one", () => {
  assert.equal(discussions.countChars("😀😀a"), 3);
  assert.equal(discussions.clip("😀😀😀", 2), "😀😀");
  assert.equal(discussions.clip("a😀", 2), "a😀");
  const four = "😀".repeat(4001);
  const cut = discussions.cleanText(four, discussions.LIMITS.POST_CHARS);
  assert.equal(chars(cut), 4000);
  assert.ok(!lone.test(cut));
  assert.equal(chars(discussions.cleanText("😀".repeat(4000), discussions.LIMITS.POST_CHARS)), 4000, "4,000 emoji are 4,000 characters, not 8,000");
  assert.equal(chars(discussions.cleanLine("😀".repeat(200), discussions.LIMITS.TITLE)), 120, "a title of emoji is cut at 120 characters");
  assert.ok(!lone.test(discussions.cleanLine("a".repeat(119) + "😀😀", discussions.LIMITS.TITLE)));
});
test("initials and file names handle emoji and keep their halves together", () => {
  assert.equal(discussions.initialsOf("😀 Kim"), "😀K");
  assert.equal(discussions.initialsOf("Ann Rivera"), "AR");
  const name = files.displayName(`/x/y/${"😀".repeat(150)}.png`);
  assert.ok(name.endsWith(".png"));
  assert.equal(chars(name), 100 + 4);
  assert.ok(!lone.test(name));
  assert.equal(files.displayName("pic 🌈\ud83d.jpg"), "pic 🌈.jpg");
  assert.equal(files.displayName(`photo ${FAMILY}.png`), `photo ${FAMILY}.png`);
});
test("words that look like markup stay words: they are kept as typed and only ever drawn as text", () => {
  const xss = `<img src=x onerror=alert('😀')> <script>alert("${FAMILY}")</script> javascript:alert(1) "><svg/onload=1> 😀`;
  assert.equal(discussions.cleanText(xss, 4000), xss, "kept exactly (it is escaped when drawn, not rewritten when saved)");
  const js = read("public/js/classDiscussions.js");
  assert.doesNotMatch(js, /\.innerHTML\s*=|outerHTML|document\.write/);
  assert.match(js, /createTextNode/, "links are made around text nodes");
  assert.match(js, /body\.appendChild\(linkified\(p\.body\)\)/, "a post's words go through the text-only link maker");
  for (const file of ["public/js/discussionContribution.js", "public/js/discussionGrading.js", "public/js/discussionEmoji.js"]) assert.doesNotMatch(read(file), /\.innerHTML\s*=|outerHTML|document\.write/, file);
  assert.match(read("public/js/discussionContribution.js"), /'dg-post__body', text: p\.body/, "the grading screen and the gradebook pop-up draw a post's words as text");
});

// ── The database keeps them ────────────────────────────────────────────────────────────────────
let pool, S;
const realIsOn = features.isOn;
const stored = new Map();
const rid = () => Math.random().toString(36).slice(2, 8);
const staffReq = () => ({ ip: "127.0.0.1", session: { organizationId: S.org, userId: S.teacher, user: { user_id: S.teacher }, userRole: "Teacher", accountType: "Teacher", organizationName: "ZE school" } });
const studentReq = (id) => ({ ip: "127.0.0.1", session: { organizationId: S.org, studentId: id, userRole: "Student" } });
const guardianReq = () => ({ ip: "127.0.0.1", session: { organizationId: S.org, guardianId: S.parent, userRole: "Guardian" } });
const ageOldPosts = () => pool.query("UPDATE class_discussion_posts SET created_at = NOW() - INTERVAL '5 minutes' WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '1 minute'", [S.org]);
const urlFor = () => (a, thumb) => `/f/${a.attachment_id}${thumb ? "?thumb=1" : ""}`;

test.before(async () => {
  if (!local) return;
  pool = new Pool({ connectionString: url, max: 4 });
  features.isOn = (key, opts) => (key === "class_discussions" || key === "class_settings" ? true : realIsOn(key, opts));
  files.setStorage({ async put(key, buffer, type) { stored.set(key, { buffer, type }); }, async remove(key) { stored.delete(key); }, async open(res, key, opts) { res.opened = { key, ...opts }; } });
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const org = (await q(
    `INSERT INTO organizations (organization_name, organization_address, proof_of_existence_1, email, password, student_portal_activated, parent_portal_activated)
     VALUES ('ZE emoji school', 'x', 'x', $1, 'x', TRUE, TRUE) RETURNING organization_id`, [`ze-${rid()}@example.invalid`]))[0].organization_id;
  const cls = (await q("INSERT INTO classes (class_name, organization_id) VALUES ('ZE A', $1) RETURNING class_id", [org]))[0].class_id;
  const teacher = (await q("INSERT INTO users (first_name, last_name, email, password, account_type, organization_id) VALUES ('Tina', 'ZE', $1, 'x', 'Teacher', $2) RETURNING user_id", [`ze-t-${rid()}@example.invalid`, org]))[0].user_id;
  await q("INSERT INTO user_classes (user_id, class_id, main, assistant) VALUES ($1, $2, FALSE, FALSE)", [teacher, cls]);
  const student = async (first) => (await q("INSERT INTO students (first_name, last_name, class_id, organization_id) VALUES ($1, 'Rivera', $2, $3) RETURNING student_id", [first, cls, org]))[0].student_id;
  const s1 = await student("Ann"), s2 = await student("Ben");
  const parent = (await q("INSERT INTO guardian_profiles (organization_id, first_name, last_name) VALUES ($1, 'Pat', 'Parent') RETURNING guardian_id", [org]))[0].guardian_id;
  await q("INSERT INTO guardian_students (guardian_id, student_id) VALUES ($1, $2)", [parent, s1]);
  S = { org, cls, teacher, s1, s2, parent };
  await require("../utils/classSettings").save(pool, org, [cls], { discussions: true, "parents.discussions": true }, {});
  require("../utils/classSettings").forget(org);
});
test.after(async () => {
  features.isOn = realIsOn;
  files.setStorage(null);
  if (!pool) return;
  if (S) {
    const run = (sql) => pool.query(sql, [S.org]).catch(() => {});
    for (const t of ["class_discussion_reports", "class_discussion_attachments", "class_discussion_reads", "class_discussion_posts", "class_discussion_members", "class_discussions"]) await run(`DELETE FROM ${t} WHERE organization_id = $1`);
    for (const sql of ["DELETE FROM notifications WHERE organization_id = $1", "DELETE FROM organization_activity_logs WHERE organization_id = $1", "DELETE FROM class_settings WHERE organization_id = $1",
      "DELETE FROM guardian_students WHERE guardian_id IN (SELECT guardian_id FROM guardian_profiles WHERE organization_id = $1)", "DELETE FROM guardian_profiles WHERE organization_id = $1",
      "DELETE FROM user_classes WHERE class_id IN (SELECT class_id FROM classes WHERE organization_id = $1)", "DELETE FROM students WHERE organization_id = $1", "DELETE FROM users WHERE organization_id = $1",
      "DELETE FROM classes WHERE organization_id = $1", "DELETE FROM organizations WHERE organization_id = $1"]) await run(sql);
  }
  await pool.end();
});

maybe("a discussion and its posts keep emoji whole through the database and back, for a teacher, a student and a parent", async () => {
  const req = staffReq();
  const access0 = await discussions.classAccess(pool, req, S.cls);
  const made = await discussions.create(pool, req, access0, { title: `Poems ${TEACHER} 😀`, description: `Be kind ${FAMILY}`, audience: "class", parentsJoin: true });
  const staff = await discussions.accessFor(pool, req, made.id, "staff");
  const stu = await discussions.accessFor(pool, studentReq(S.s1), made.id, "student");
  const par = await discussions.accessFor(pool, guardianReq(), made.id, "parent", { studentId: S.s1 });
  const words = `Hello 😀 ${FAMILY} ${TEACHER} ${FLAG} <b>x</b> & "q" 👍🏽`;
  await discussions.addPost(pool, staff, { body: words });
  await ageOldPosts();
  const mine = await discussions.addPost(pool, stu, { body: `Student ${words}` });
  await ageOldPosts();
  await discussions.addPost(pool, par, { body: `Parent ${words}`, childId: S.s1 });
  const rows = (await pool.query("SELECT body, length(body) AS n, octet_length(body) AS b FROM class_discussion_posts WHERE discussion_id = $1 ORDER BY post_id", [made.id])).rows;
  assert.equal(rows.length, 3);
  for (const row of rows) { assert.ok(row.body.endsWith(words), "stored exactly as sent, as text"); assert.equal(Number(row.n), chars(row.body), "the database counts characters the same way"); assert.ok(Number(row.b) > Number(row.n)); }
  const title = (await pool.query("SELECT title, description FROM class_discussions WHERE discussion_id = $1", [made.id])).rows[0];
  assert.equal(title.title, `Poems ${TEACHER} 😀`);
  assert.equal(title.description, `Be kind ${FAMILY}`);
  const page = (await discussions.postsPage(pool, staff, { urlFor: urlFor(), markRead: false })).posts;
  assert.ok(page.every((p) => p.body.endsWith(words)), "every reader gets the same words back");
  assert.ok(mine.postId, "the new post is answered with its id");
});

maybe("the 4,000-character limit counts characters: 4,000 emoji go through, one more is cut off whole", async () => {
  const req = staffReq();
  const access0 = await discussions.classAccess(pool, req, S.cls);
  const made = await discussions.create(pool, req, access0, { title: "Long", audience: "class" });
  const staff = await discussions.accessFor(pool, req, made.id, "staff");
  await ageOldPosts();
  await discussions.addPost(pool, staff, { body: "😀".repeat(4000) });
  await ageOldPosts();
  await discussions.addPost(pool, staff, { body: "😀".repeat(4001) });
  await ageOldPosts();
  await discussions.addPost(pool, staff, { body: "a😀".repeat(2500) });
  const rows = (await pool.query("SELECT length(body) AS n, body FROM class_discussion_posts WHERE discussion_id = $1 ORDER BY post_id", [made.id])).rows;
  assert.deepEqual(rows.map((r) => Number(r.n)), [4000, 4000, 4000]);
  assert.ok(rows.every((r) => !lone.test(r.body)), "no cut inside an emoji");
  await ageOldPosts();
  await assert.rejects(discussions.addPost(pool, staff, { body: "😀".repeat(8001) }), (e) => e.code === "long" || /characters/.test(e.message));
});

maybe("a reply's quoted words, a report's reason and the people list cut at a character, not in the middle of an emoji", async () => {
  const req = staffReq();
  const access0 = await discussions.classAccess(pool, req, S.cls);
  const made = await discussions.create(pool, req, access0, { title: "Quotes", audience: "class" });
  const staff = await discussions.accessFor(pool, req, made.id, "staff");
  const stu = await discussions.accessFor(pool, studentReq(S.s2), made.id, "student");
  await ageOldPosts();
  const first = await discussions.addPost(pool, staff, { body: "😀".repeat(300) });
  await ageOldPosts();
  await discussions.addPost(pool, stu, { body: "reply 😀", replyTo: first.postId || first.id });
  const page = (await discussions.postsPage(pool, staff, { urlFor: urlFor(), markRead: false })).posts;
  const quoted = page.find((p) => p.replyTo);
  assert.ok(quoted, "the reply carries what it answers");
  assert.equal(chars(quoted.replyTo.text), 140, "a quote is the first 140 characters");
  assert.ok(!lone.test(quoted.replyTo.text), "the quote ends on a whole emoji");
  const attention = discussions.cleanLine("🙏".repeat(400), discussions.LIMITS.REASON);
  assert.equal(chars(attention), 300);
});

maybe("a file whose name has emoji keeps the name whole on its post", async () => {
  const req = staffReq();
  const access0 = await discussions.classAccess(pool, req, S.cls);
  const made = await discussions.create(pool, req, access0, { title: "Files", audience: "class", allowFiles: true });
  const staff = await discussions.accessFor(pool, req, made.id, "staff");
  const sharp = require("../utils/sharp");
  const buffer = await sharp({ create: { width: 30, height: 20, channels: 3, background: "#00aa00" } }).png().toBuffer();
  await ageOldPosts();
  await discussions.addPost(pool, staff, { body: "see 🌈", uploads: [{ originalname: `my 🌈 ${"😀".repeat(120)}.png`, buffer, size: buffer.length, mimetype: "" }] });
  const att = (await pool.query("SELECT file_name FROM class_discussion_attachments WHERE discussion_id = $1", [made.id])).rows[0];
  assert.ok(att, "the picture was kept");
  assert.ok(att.file_name.startsWith("my 🌈 "), att.file_name);
  assert.match(att.file_name, /\.(png|jpg)$/, "a picture is drawn again, so its ending may change");
  assert.ok(!lone.test(att.file_name));
  assert.ok(chars(att.file_name) <= 104);
});

// ── The screens ────────────────────────────────────────────────────────────────────────────────
test("the emoji picker is its own small file with no library and no outside address, loaded only when asked for", () => {
  const picker = read("public/js/discussionEmoji.js");
  assert.doesNotMatch(picker, /https?:\/\//, "no outside address");
  assert.doesNotMatch(picker, /\beval\(|new Function|\.innerHTML\s*=|insertAdjacentHTML/);
  assert.match(picker, /localStorage/);
  assert.match(picker, /try \{[^}]*localStorage/, "storage is only touched inside try / catch");
  const groups = [...picker.matchAll(/\{ id: '(\w+)', label: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(groups, ["smileys", "people", "animals", "food", "activities", "travel", "objects", "symbols"]);
  const count = [...picker.matchAll(/'[^'\s]+ [a-z][^']*'/g)].length;
  assert.ok(count >= 120, `at least 120 emoji, found ${count}`);
  for (const needle of ["role: 'dialog'", "role: 'tablist'", "'Search emoji'", "Escape", "ArrowRight", "ArrowDown", "setRangeText"]) assert.ok(picker.includes(needle), needle);
  const main = read("public/js/classDiscussions.js");
  assert.match(main, /discussionEmoji\.js/);
  assert.match(main, /loadEmoji\(\)\.then/, "fetched on the first press, not on load");
  assert.doesNotMatch(read("views/student/discussions.ejs") + read("views/guardian/discussions.ejs") + read("views/common/classDashboard.ejs"), /discussionEmoji/, "no page loads it up front");
});
test("the message box: no maxlength that counts emoji twice, characters counted by code point, composing text left alone, send by keyboard", () => {
  const js = read("public/js/classDiscussions.js");
  assert.doesNotMatch(js, /maxlength: String\(d\.limits\.chars\)/);
  for (const needle of ["function chars(", "function clipChars(", "compositionstart", "compositionend", "e.ctrlKey || e.metaKey", "aria-keyshortcuts", "enterkeyhint", "rows: '2'"]) assert.ok(js.includes(needle), needle);
  assert.match(js, /e\.key === 'Escape' && S\.replyTo/, "Escape clears the reply");
  const css = read("public/css/classDiscussions.css");
  assert.match(css, /Apple Color Emoji/);
  assert.match(css, /Segoe UI Emoji/);
  assert.match(css, /Noto Color Emoji/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /--cd-vvh/, "the thread follows the visible window, so the keyboard doesn't cover the message box");
  assert.doesNotMatch(css, /object-fit:\s*cover[^}]*cd-img|\.cd-img[^}]*object-fit:\s*cover[^}]*max-height/);
});
test("the screens are icon buttons with names and tips, not paragraphs", () => {
  const js = read("public/js/classDiscussions.js");
  // every header and row action goes through iconAction (icon + a name for screen readers + a tooltip)
  for (const name of ["'People'", "'Close discussion'", "'Reopen discussion'", "'Grade students'", "'Details'", "'Reply'", "'Report'", "'Hide'", "'Add an emoji'", "'Back to discussions'"]) assert.ok(js.includes(name), name);
  assert.match(js, /function iconAction\(/);
  assert.match(js, /class: 'cd-sr', text: label/);
  assert.match(js, /function tip\(text\)/);
  assert.match(js, /role: 'tooltip'/);
  for (const label of ["Who can join", "Who sees what", "Grade this discussion", "Include parents", "More options"]) assert.ok(js.includes(label), label);
  // the create pop-up asks only the title, who, parents and Start until More options is opened
  const create = js.slice(js.indexOf("function openCreate()"), js.indexOf("function openEdit()"));
  assert.match(create, /disclose\('More options', more, false\)/);
  assert.match(create, /'Start'/);
  const order = ["dlg.body.appendChild(field('Title'", "groupHead('Who can join'", "dlg.body.appendChild(parentsToggle.row)", "dlg.body.appendChild(moreBox.el)"].map((n) => create.indexOf(n));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `Title, Who can join, Include parents, then More options: ${order}`);
  for (const advanced of ["gradeHost", "seeSection.el", "field('Description'"]) assert.ok(create.indexOf(advanced) > create.indexOf("const more = h('div'") || create.indexOf(advanced) === -1, `${advanced} is inside More options`);
  // an edit opens More options by itself when something in it is already in use
  assert.match(js.slice(js.indexOf("function openEdit()")), /var inUse = /);
  // helper paragraphs are gone from the default screens
  for (const gone of ["Invite the whole class or a few students", "Teachers who can open this class can see every discussion in it", "The way discussions have always worked"]) assert.ok(!js.includes(gone), gone);
});
test("layout rules: two panes wide, one pane with a back arrow narrow, a sticky box, a reading width, no shift from pictures", () => {
  const css = read("public/css/classDiscussions.css");
  assert.match(css, /grid-template-columns: minmax\(240px, 300px\) minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 860px\)/);
  assert.match(css, /\.cd-back \{ display: inline-flex; \}/);
  assert.match(css, /--cd-read: 840px/);
  assert.match(css, /max-width: 68ch/);
  assert.match(css, /\.cd-text \{[^}]*min-height: calc\(3em/, "at least two lines");
  assert.match(css, /\.cd-text \{[^}]*max-height: calc\(12em/, "at most eight lines");
  assert.match(css, /\.cd-composer \{ flex: none;/, "the message box never scrolls away with the thread");
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/, "grids can shrink: no sideways scroll");
  const js = read("public/js/classDiscussions.js");
  assert.match(js, /aspect-ratio:/, "pictures are given their shape before they load");
  assert.match(js, /loading: 'lazy'/);
  const html = [...js.matchAll(/insertAdjacentHTML\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(html.every((arg) => /icon\(/.test(arg)), `only constant icons are inserted as markup: ${html.join(" | ")}`);
  assert.doesNotMatch(js, /\son(click|input|change)\s*=\s*["']/, "no inline handlers");
  // the page heads are one short line
  assert.doesNotMatch(read("views/student/discussions.ejs"), /Be kind, and think before you post/);
  assert.doesNotMatch(read("views/guardian/discussions.ejs"), /Be kind: students can read what you write/);
});
test("banners are one short line each", () => {
  const js = read("public/js/classDiscussions.js");
  for (const text of ["Closed. Nobody can post.", "A teacher reopened it for you.", "Parents are in this discussion.", "Students and teachers can read what you write.", "Closed. You can read it.", "Your posting is paused.", "Only teachers post here."]) assert.ok(js.includes(text), text);
  const banners = js.slice(js.indexOf("function drawBanners()"), js.indexOf("function openGrading"));
  assert.ok(banners.length < 4200, "the banner code stays small");
  assert.match(read("utils/discussionVisibility.js"), /Post first to see your classmates' answers\./);
});
