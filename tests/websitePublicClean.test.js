"use strict";

// The public school website stays clean: its menu offers only sections that are on the page,
// slim site header on designs with their own menu, no editor stylesheet unless an article uses it,
// and the staff page's styles are a cached file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("the header menu lists a section only when the site has it, and links to real ids", () => {
  const h = read("views/partials/header.ejs");
  for (const key of ["gallery", "articles", "events", "announcements", "about"]) assert.match(h, new RegExp(`navHas\\('${key}'\\)`));
  assert.ok(!h.includes('<a href="#programs">') && !h.includes('<a href="#faq">'));
  assert.ok(h.includes('href="#sw-programs"') && h.includes('href="#sw-faq"'));
});

test("the editor stylesheet loads on the public site only when an article uses it", () => {
  const v = read("views/common/publicDashboard.ejs");
  assert.match(v, /site\.articles\.some\(\(a\) => \/\\bql-\/\.test/);
});

test("designs with their own menu get a slim site header on wide screens", () => {
  const css = read("public/css/school-website.css");
  for (const d of ["academy", "glide", "prism", "panorama", "orbit"]) assert.ok(css.includes(`[data-sw-layout="${d}"]`));
  assert.match(css, /--header-height: 40px/);
});

test("the staff website page's styles are a cached file with consistent sentence-case titles", () => {
  const v = read("views/account/managePublicContent.ejs");
  assert.ok(v.includes("/css/managePublicContent.css"));
  assert.ok(v.split("\n").length < 700 && !/\.manage-public-container \{/.test(v));
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public/css/managePublicContent.css")));
  assert.match(read("views/partials/manageWebsitePageOrder.ejs"), /Page sections and order/);
  assert.match(read("views/partials/manageWebsiteExtras.ejs"), /Contact form and messages/);
});
