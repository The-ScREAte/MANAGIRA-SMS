"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("the tab icon is one steady address, answered like the logo and never counted against an allowance", () => {
  const head = read("views/partials/head.ejs");
  assert.match(head, /'\/school-icon\?v='/);
  assert.doesNotMatch(head, /rel="icon" href="<%= _faviconImage %>" type=/, "no fixed type: a logo may be a jpg");
  const server = read("server.js");
  assert.match(server, /app\.get\("\/school-icon"/);
  assert.match(server, /app\.get\("\/public-image", servePublicImage\)/);
  assert.match(read("middleware/securityMiddleware.js"), /health\|favicon\\\.ico\|school-icon\|service-worker/);
});
