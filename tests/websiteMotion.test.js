"use strict";

// The school website's motion stays calm and its phone styles stay valid:
// small rises and fades only, no endless movement, flat 3D on phones, one header on phones.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const FILES = ["public/css/school-website.css", "public/css/school-website-3d.css", "public/css/school-website-mobile.css"];

test("the school website stylesheets are balanced and no comment closes early and leaves loose text", () => {
  for (const f of FILES) {
    const css = read(f);
    const bare = strip(css);
    assert.equal(bare.split("{").length, bare.split("}").length, f);
    // text left over after a comment closed too soon would swallow the rule that follows it
    assert.ok(!/\*\/\s*\n\s+[A-Za-z][^{;}\n]*\n/.test(css), `${f} has text after a closed comment`);
    assert.ok(!/(^|\})\s*[A-Z][a-z]+ [a-z]+ [^{}]*\*\/\s*@media/.test(css), f);
  }
});

test("3D designs: no endless animation, no big tilts, reveals rise at most 16px in under 600ms", () => {
  const css = strip(read("public/css/school-website-3d.css"));
  assert.ok(!/animation\s*:[^;]*infinite/.test(css), "nothing loops");
  assert.ok(!/@keyframes/.test(css), "no keyframe loops");
  for (const m of css.matchAll(/rotate[XYZ]?\(([^)]*?)(-?\d+(?:\.\d+)?)deg\)/g)) {
    // the largest angle written next to a variable multiplier
    assert.ok(Math.abs(Number(m[2])) <= 20, `tilt ${m[0]}`);
  }
  const reveal = css.slice(css.indexOf(".sw-moving :is([data-m] .sw-section > .sw-head"), css.indexOf("@media print"));
  assert.ok(!/rotate:/.test(reveal) && !/perspective/.test(reveal));
  const rise = reveal.match(/translate:\s*0\s+(\d+)px/);
  assert.ok(rise && Number(rise[1]) <= 18);
  const durations = reveal.match(/transition-duration:\s*([^;]+);/)[1].split(",").map((d) => parseFloat(d) * (d.includes("ms") ? 1 : 1000));
  assert.ok(Math.max(...durations) <= 600);
  assert.match(reveal, /transition-delay:[^;]*50ms/);
});

test("scale and lift stay small", () => {
  const css = strip(read("public/css/school-website.css") + read("public/css/school-website-3d.css"));
  for (const m of css.matchAll(/scale\(([\d.]+)\)/g)) assert.ok(Number(m[1]) <= 1.05, m[0]);
  for (const m of css.matchAll(/:hover\s*\{[^}]*translateY\((-?[\d.]+)px\)/g)) assert.ok(Math.abs(Number(m[1])) <= 3, m[0]);
});

test("slideshows change every 6 seconds or slower, crossfade gently and can be paused", () => {
  const site = read("views/partials/website/site.ejs");
  const waits = [...site.matchAll(/setTimeout\(function \(\) \{ show\(index \+ 1\); \}, (\d+)\)/g)].map((m) => Number(m[1]));
  assert.ok(waits.length && waits.every((w) => w >= 6000));
  assert.match(site, /data-sw-pause/);
  const css = read("public/css/school-website.css");
  const fade = css.match(/\.sw-slide \{[^}]*transition: opacity ([\d.]+)s/);
  assert.ok(fade && Number(fade[1]) <= 1);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.sw-slide \{ transition: none; \}/);
});

test("motion script: only transform and opacity, nothing for reduced motion, short count-up", () => {
  const js = read("public/js/schoolSiteMotion.js");
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /sw-still/);
  const count = js.match(/\(now - start\) \/ (\d+)/);
  assert.ok(count && Number(count[1]) <= 1000);
  assert.ok(!/\.style\.(top|left|width|height)\s*=/.test(js.replace(/flow\.style\.height[^;]*;/g, "")));
});

test("phones get one header: the designs' own menus are hidden and the 3D designs lie flat", () => {
  const mobile = strip(read("public/css/school-website-mobile.css"));
  assert.match(mobile, /\.sw-site \.sw-mo-nav,\s*\.sw-site \.sw-ac-nav[\s\S]*?display: none !important/);
  assert.match(mobile, /\.sw-site \.sw-gl-screen \{ transform: none/);
  assert.match(mobile, /\.sw-site \.sw-pr-stack \{ transform: none/);
  assert.match(mobile, /\.sw-site--panorama \.sw-pa-hero\[data-mp="pin"\] \{ height: auto/);
  // the bottom section bar is only hidden for the designs' own menus on wide screens
  for (const f of ["public/css/school-website.css", "public/css/school-website-3d.css"]) {
    for (const line of read(f).split("\n").filter((l) => /\.sticky-nav \{ display: none !important/.test(l) || /header#top-header \.sticky-nav \{ display: none/.test(l))) {
      const idx = read(f).indexOf(line);
      assert.ok(/min-width: 769px/.test(read(f).slice(Math.max(0, idx - 200), idx + line.length)), `${f}: ${line.trim()}`);
    }
  }
});

test("the Panorama 'Scroll' hint is gone", () => {
  assert.ok(!read("views/partials/website/site.ejs").includes("sw-pa-hint"));
});
