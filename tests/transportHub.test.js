"use strict";
// Transportation's workspace (views/transportation/manage.ejs): plain menu names, one place per word, old addresses landing
// on the right place, the page finder naming the same places, and every setting on Settings only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");
const { pagesFor } = require("../utils/pageFinder");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const view = read("views/transportation/manage.ejs");

test("the page compiles and the menu uses plain words", () => {
  assert.doesNotThrow(() => ejs.compile(view, { filename: path.join(root, "views/transportation/manage.ejs") }));
  for (const label of ["Overview", "Buses & routes", "Drivers", "Students", "Requests", "Carpools", "Settings"]) {
    assert.ok(view.includes(`label: '${label}'`), label);
  }
  for (const gone of ["label: 'Fleet'", "label: 'People'"]) assert.ok(!view.includes(gone), gone);
  for (const tab of ["'Buses'", "'Routes'", "'Stops'", "'Schedule'", "'Bus requests'", "'Driver reports'"]) assert.ok(view.includes(`label: ${tab}`), tab);
});

test("old addresses land on a place of the new menu", () => {
  const map = /const OLD_PLACES = (\{.*?\});/.exec(view);
  assert.ok(map, "OLD_PLACES");
  const places = eval(`(${map[1]})`);
  assert.deepEqual(places.fleet, ["buses", ""]);
  assert.deepEqual(places.schedule, ["buses", "schedule"]);
  assert.deepEqual(places.reports, ["requests", "reports"]);
  assert.deepEqual(places.people, ["drivers", ""]);
});

test("the page finder lists each place and tab by the menu's own words", () => {
  const access = { management: { transportation: true }, transport: { buses: true, routes: true, schedules: true, drivers: true, students: true, riderList: true, reports: true, carpools: true, settings: true }, paygira: { menu: [] } };
  const labels = pagesFor(access, () => true, { perms: [] }).filter((p) => /^Transportation/.test(p.label)).map((p) => p.label);
  for (const l of ["Transportation: Buses", "Transportation: Routes", "Transportation: Stops", "Transportation: Schedule", "Transportation: Drivers", "Transportation: Students", "Transportation: Bus requests", "Transportation: Driver reports", "Transportation: Carpools", "Transportation: Settings"]) assert.ok(labels.includes(l), l);
  assert.ok(!labels.some((l) => /Fleet|People/.test(l)));
});

test("every setting is on Settings: no switch or setting form on another place", () => {
  const settings = read("views/transportation/_settings.ejs");
  for (const key of ["arrival", "units", "cp-on", "school", "map"]) assert.ok(settings.includes(key), key);
  const outside = view.replace(/<%- include\('_settings'[^%]*%>/, "");
  assert.ok(!/role="switch"|data-ts-key/.test(outside), "no setting outside Settings");
});

test("carpools explain themselves, and Settings says what the switches do", () => {
  assert.match(view, /id="cp-steps-tpl"/);
  assert.match(view, /How carpools work/);
  const settings = read("views/transportation/_settings.ejs");
  assert.match(settings, /The driver chooses for each ride whether to share\. Families in that carpool \(and you\) see the car on a map until the ride is Done\. Nothing is saved\./);
  assert.match(settings, /Parents see Carpool on their child's page/);
});
