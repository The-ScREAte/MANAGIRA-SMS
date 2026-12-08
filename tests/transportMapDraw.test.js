// Transportation's Overview map: it draws in one step (never blank in between), redraws only when line sizes really change, fits the
// whole of every route (not just the stops), stays fitted when its box changes size, and its painting stays inside its card.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const page = read("views/transportation/manage.ejs");
const css = read("public/css/transportHub.css");

test("a redraw replaces the old drawing in one step instead of clearing the map first", () => {
  const draw = page.slice(page.indexOf("async function drawLayers()"), page.indexOf("async function fitToStops()"));
  assert.match(draw, /const nextMapLayer = L\.layerGroup\(\)/);
  assert.ok(!/addTo\(mapLayer\)/.test(draw), "everything is added to the new group");
  assert.match(draw, /mapLayer\.clearLayers\(\);\s*let routeBounds = null;\s*nextMapLayer\.eachLayer/, "cleared only when the new drawing is complete");
  assert.equal((draw.match(/mapLayer\.clearLayers\(\)/g) || []).length, 1);
});

test("the map redraws on zoom only when a size step is crossed, and routes are drawn on a canvas", () => {
  assert.match(page, /const zoomKeyOf = \(z\) => \[z >= 15, z >= 13, z >= 12, z >= 11\]\.join\(\)/);
  assert.match(page, /if \(zoomKeyOf\(map\.getZoom\(\)\) !== drawnZoomKey\) void drawLayers\(\)/);
  assert.ok(!/map\.on\('zoomend', \(\) => \{\s*void drawLayers\(\);/.test(page), "no redraw on every zoom");
  assert.match(page, /preferCanvas: true/);
});

test("the fit covers every route line, stays fitted when the box resizes, and gives way to anyone who moves the map", () => {
  assert.match(page, /bounds\.extend\(drawState\.routeBounds\)/);
  assert.match(page, /map\.fitBounds\(bounds, \{ padding: \[36, 36\], maxZoom: 15, animate: false \}\)/);
  assert.match(page, /if \(!wasZero && lastFitBounds && !userMovedMap\)/);
  assert.match(page, /map\.on\('dragstart', \(\) => \{ userMovedMap = true; \}\)/);
  assert.match(page, /userMovedMap = false;\s*if \(hasSpread\)/, "pressing Fit or changing the route starts fresh");
});

test("the map's layers can't paint outside its card", () => {
  assert.match(css, /\.tx-mapcard \{[^}]*isolation: isolate; contain: paint;/);
  assert.match(css, /#tm-route-map \{[^}]*isolation: isolate;/);
  assert.match(css, /#tm-route-map \{ width: 100%; height: clamp\(320px, calc\(var\(--app-vh, 100vh\) - 420px\), 700px\)/);
});
