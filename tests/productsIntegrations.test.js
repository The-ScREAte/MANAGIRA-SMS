// Management Tools › Products & integrations (/account/integrations): two tabs, the four products on one and every other
// integration on the other; the tab is in the address; each card keeps its own switch, route and password step.
// No database needed: the page's markup and wiring are read from source and the tab rules run directly.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const { tabFor, cardKey, PRODUCTS, INTEGRATIONS } = require("../utils/productsIntegrations");
const hubBillingKeys = () => require("../utils/hubBilling").INTEGRATIONS.map((i) => i.key);

test("the tab: Products by default, ?tab chooses, a link to a card opens the tab that holds it", () => {
  assert.equal(tabFor({}), "products");
  assert.equal(tabFor({ tab: "integrations" }), "integrations");
  assert.equal(tabFor({ tab: "products" }), "products");
  assert.equal(tabFor({ tab: "nonsense" }), "products");
  assert.equal(tabFor({ tab: ["integrations", "x"] }), "integrations");
  assert.equal(tabFor({ focus: "mira" }), "products");
  assert.equal(tabFor({ focus: "Student_Portal" }), "products");
  assert.equal(tabFor({ focus: "whatsapp" }), "integrations");
  assert.equal(tabFor({ focus: "twilio" }), "integrations");
  assert.equal(tabFor({ focus: "google-classroom", tab: "products" }), "integrations", "the card a link names wins");
  assert.equal(tabFor({ focus: "unknown", tab: "integrations" }), "integrations");
  assert.equal(tabFor({ whatsappConnected: "1" }), "integrations");
  assert.equal(tabFor({ waConnect: "1" }), "integrations");
});

test("the four products are Managira's own and nothing else is", () => {
  assert.deepEqual(PRODUCTS, ["student-portal", "parent-portal", "mira", "transportation"]);
  INTEGRATIONS.forEach((key) => assert.ok(!PRODUCTS.includes(key), key));
  assert.equal(cardKey("int-whatsapp"), "whatsapp");
  assert.equal(cardKey("arkesel"), "sms-arkesel");
  assert.equal(cardKey("<script>"), "");
});

const view = read("views/account/settings.ejs");
const page = view.slice(view.indexOf('<section id="integrations"'), view.indexOf('<section id="two-step"'));
const products = page.slice(page.indexOf('id="pi-pane-products"'), page.indexOf('id="pi-pane-integrations"'));
const integrations = page.slice(page.indexOf('id="pi-pane-integrations"'));

test("the page has two plainly named tabs and two panes that point at each other", () => {
  assert.match(page, /<h1>[^]*Products &amp; integrations<\/h1>/);
  assert.match(page, /role="tablist"/);
  assert.match(page, /id="pi-tab-products"[^]*?aria-controls="pi-pane-products"[^]*?>Products<\/button>/);
  assert.match(page, /id="pi-tab-integrations"[^]*?aria-controls="pi-pane-integrations"[^]*?>Integrations<\/button>/);
  assert.match(page, /id="pi-pane-products" role="tabpanel" aria-labelledby="pi-tab-products"/);
  assert.match(page, /id="pi-pane-integrations" role="tabpanel" aria-labelledby="pi-tab-integrations"/);
});

test("Products holds the portals, Mira and Transportation, each with its own switch and password step", () => {
  assert.match(products, /key: 'student-portal'[^]*key: 'parent-portal'[^]*key: 'mira'[^]*key: 'transportation'/);
  assert.match(products, /role="switch"/);
  // the ids and routes the page's scripts and the server have always used
  ["open-student-portal-activate-modal", "open-parent-portal-deactivate-modal", "open-mira-activate-modal", "open-transportation-deactivate-modal",
    "student-portal-status-pill", "parent-portal-status-pill", "mira-status-pill", "transportation-status-pill",
    "/account/student-portal/activate", "/account/mira/activate", "/account/transportation/activate"].forEach((needle) => assert.ok(products.includes(needle), needle));
  // the parent portal still shows only where the school has it
  assert.match(products, /show: !!ppi\.shown/);
  ["Google Classroom", "WhatsApp Business", "Google Maps", "Apple Maps", "sms-provider-card"].forEach((word) => assert.ok(!products.includes(word), `${word} is not a product`));
});

test("Integrations holds every other card, and none of the products", () => {
  ["int-google-classroom", "int-sms-<%= def.key %>", "int-whatsapp"].forEach((id) => assert.ok(integrations.includes(id), id));
  ["open-student-portal-activate-modal", "open-mira-activate-modal", "open-transportation-activate-modal", "open-parent-portal-activate-modal"].forEach((id) => assert.ok(!integrations.includes(id), id));
  // every card of the old page is still somewhere: six kinds of switch with their forms
  ["google-activation-form", "open-whatsapp-activate-modal", "data-sms-provider"].forEach((word) => assert.ok(view.includes(word), word));
});

test("the driver's Google Maps, Apple Maps and Waze are built in: no card, no switch, no route, no add-on", () => {
  ["int-google-maps", "int-apple-maps", "google-maps-nav", "apple-maps-nav", "googleMapsNavActivated", "appleMapsNavActivated"].forEach((word) => assert.ok(!view.includes(word), `settings.ejs: ${word}`));
  assert.ok(!/maps, Google Classroom|WhatsApp, maps/.test(integrations), "the intro doesn't name maps");
  assert.match(integrations, /text messages, WhatsApp and Google Classroom/);
  const route = read("routes/accountRoute.js");
  assert.ok(!/maps-nav/.test(route) && !/MapsNavActivationPost/.test(read("controllers/accountController.js")));
  assert.ok(!/maps_nav/.test(read("utils/hubBilling.js")) && !hubBillingKeys().includes("maps"));
  assert.ok(!/NavActivated/.test(read("utils/transportation.js") + read("controllers/driverController.js") + read("views/driver/dashboard.ejs")));
  // an old link that names one of them lands on the Integrations tab and nothing else happens
  ["google_maps", "apple_maps", "google-maps", "maps", "waze", "int-apple-maps"].forEach((focus) => {
    assert.equal(cardKey(focus), "", focus);
    assert.equal(tabFor({ focus }), "integrations", focus);
  });
  assert.equal(tabFor({ focus: "maps", tab: "products" }), "integrations");
});

test("the driver's Navigate menu always lists Google Maps, Apple Maps and Waze, with the right link for each", () => {
  const dash = read("views/driver/dashboard.ejs");
  assert.match(dash, /key: 'google', label: 'Google Maps'[^]*key: 'apple', label: 'Apple Maps'[^]*key: 'waze', label: 'Waze'/);
  assert.ok(!/if \(navIntegration/.test(dash), "no switch decides the third one");
  const js = read("public/js/driverNav.js");
  assert.match(js, /waze\.com\/ul\?ll=' \+ next\[0\] \+ ',' \+ next\[1\] \+ '&navigate=yes'/, "Waze takes the next stop");
  assert.match(js, /maps\.apple\.com\/\?saddr=Current%20Location&daddr=' \+ next\[0\]/, "Apple Maps takes the next stop");
  assert.match(js, /google\.com\/maps\/dir\/[^]*destination=' \+ dest\[0\][^]*waypoints=/, "Google Maps takes the whole run");
  assert.match(js, /No stops left/);
});

test("the page loads its tab script and styles scoped to #integrations", () => {
  assert.ok(page.includes("/js/productsIntegrations.js") && page.includes("/css/productsIntegrations.css"));
  const css = read("public/css/productsIntegrations.css").replace(/\/\*[^]*?\*\//g, "");
  const selectors = css.split("{").slice(0, -1).map((chunk) => chunk.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  selectors.forEach((group) => group.split(",").forEach((sel) => assert.ok(sel.trim().startsWith("#integrations"), `scoped: ${sel.trim()}`)));
  assert.match(css, /@media \(max-width: 640px\)/);
});

test("the address keeps working: the route sets the tab, the menu and finder say Products & integrations, old links land on it", () => {
  const route = read("routes/accountRoute.js");
  assert.match(route, /router\.get\("\/integrations"[^]*?piTab = require\("\.\.\/utils\/productsIntegrations"\)\.tabFor\(req\.query\)/);
  assert.match(route, /rest\.delete\("section"\)/, "the old Settings link is still redirected, with its other parameters");
  assert.match(read("views/common/managementTools.ejs"), /label: 'Products & integrations'/);
  assert.match(read("utils/pageFinder.js"), /label: "Products & integrations", section: "integrations"/);
  assert.match(read("utils/pageFinder.js"), /tab=integrations/);
  assert.match(read("middleware/workspaceOnly.js"), /management\("integrations", "Products & integrations"\)/);
  assert.match(read("middleware/permissionMiddleware.js"), /label: "Products & integrations"/);
});

test("what an integration sends the person back to opens the Integrations tab; a product's goes to Products", () => {
  const controller = read("controllers/accountController.js");
  const start = (name) => controller.indexOf(`${name}: async`);
  const body = (from, to) => controller.slice(start(from), start(to));
  assert.ok(!/res\.redirect\("\/account\/integrations"\)/.test(body("googleClassroomActivationPost", "whatsappSetupStatusGet")), "Google Classroom and WhatsApp land on Integrations");
  assert.ok(!/res\.redirect\("\/account\/integrations"\)/.test(body("smsActivationPost", "studentPortalActivationPost")), "text messages land on Integrations");
  assert.ok(/res\.redirect\("\/account\/integrations"\)/.test(body("studentPortalActivationPost", "miraSettingsGet")), "the portals and Mira land on Products");
  assert.ok(/res\.redirect\("\/account\/integrations"\)/.test(body("transportationActivationPost", "googleClassroomConnectGet")), "Transportation lands on Products");
});

test("no old wording is left on the menu, in Mira's panel or in the Mira page", () => {
  [["public/js/miraPanel.js", /Turn it on in Products & integrations/], ["views/account/mira.ejs", /Switch it on under Products &amp; integrations/],
    ["utils/integrationSwitches.js", /Management Tools, Products & integrations/]].forEach(([file, re]) => assert.match(read(file), re, file));
  assert.ok(!/label=Integrations/.test(read("views/account/mira.ejs") + read("public/js/miraPanel.js") + read("views/common/mailroom.ejs")));
});

test("the tab script presses the cards' own password steps and never sends anything itself", () => {
  const js = read("public/js/productsIntegrations.js");
  assert.match(js, /\[data-pi-off\]' : '\[data-pi-on\]/);
  assert.ok(!/fetch\(|XMLHttpRequest/.test(js));
  assert.match(js, /ArrowRight/);
  assert.match(js, /aria-selected/);
});
