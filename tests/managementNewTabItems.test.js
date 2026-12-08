// A Management menu item that leaves for a workspace of its own (Transportation) opens in a new tab, so the person keeps their place
// in Management; every other item still opens in the page's own panel.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const view = fs.readFileSync(path.join(__dirname, "..", "views/common/managementTools.ejs"), "utf8");

test("an item that leaves Management opens in a new tab and keeps no opener", () => {
  assert.match(view, /<% if \(it\.leave\) \{ %> target="_blank" rel="noopener" title="Opens in a new tab"<% \} %>/);
  assert.match(view, /'transportation': \{[^}]*href: '\/transportation\/manage'[^}]*leave: true \}/);
});

test("the items that open in the panel have no target, so they stay in the page", () => {
  const link = view.slice(view.indexOf('<a class="nav-link'), view.indexOf("</a>", view.indexOf('<a class="nav-link')));
  assert.equal((link.match(/target=/g) || []).length, 1, "the only target is the one for items that leave");
  assert.match(link, /<% if \(!it\.leave\) \{ %> data-embed-url=/);
  assert.equal((view.match(/leave: true/g) || []).length, 1, "Transportation is the only item that leaves");
});
