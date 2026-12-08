// Transportation › Carpools: one list. A quiet summary line, Search and a Filters button (class, status, today only; hidden
// until pressed), the table with the shared pager, and each carpool opening in the right-hand drawer. Where families can't
// organise carpools yet the page says so and offers Settings. Needs carpoolCore.js.
(function () {
  "use strict";
  var root = document.getElementById("cpAdmin");
  var CP = window.CP;
  if (!root || !CP) return;
  var el = CP.el;
  var body = root.querySelector("[data-cp-body]");
  var summaryLine = root.querySelector("[data-cp-summary]");
  var waitingBtn = root.querySelector("[data-cp-waiting]");
  var started = false;
  var state = { on: false, mode: "off", classes: [], pending: 0, q: "", applied: {}, page: 1, limit: 20, token: 0 };
  var pager = null;
  var results = null;
  var timer = null;

  var STATUS = { active: ["Active", "ok"], pending: ["Waiting for approval", "warn"], paused: ["Paused", "bad"], suspended: ["Suspended", "bad"], ended: ["Ended", ""] };
  var RIDE_WORD = { on_my_way: "On the way", arrived: "Arrived", done: "Done", cancelled: "Cancelled", asked: "Asked a substitute" };
  var LABELS = { classId: "Class", status: "Status", today: "Today" };
  function badge(text, tone) { return el("span", { class: "cp-badge" + (tone ? " cp-badge--" + tone : ""), text: text }); }
  function fail(error) { CP.toast(error && error.message ? error.message : "That didn’t work. Try again.", true); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  // The three plain steps (a template in the page), for the empty states and the "How carpools work" panel.
  function steps() { var tpl = document.getElementById("cp-steps-tpl"); return tpl ? tpl.content.cloneNode(true) : document.createTextNode(""); }
  function bindHowto() {
    var link = root.querySelector("[data-cp-howto]"), modal = document.getElementById("cp-howto-modal");
    if (!link || !modal || link.dataset.bound) return;
    link.dataset.bound = "1";
    var hold = modal.querySelector("[data-cp-howto-body]");
    function close() { modal.classList.remove("is-open"); modal.setAttribute("aria-hidden", "true"); link.focus(); }
    link.addEventListener("click", function () { hold.textContent = ""; hold.appendChild(steps()); modal.classList.add("is-open"); modal.setAttribute("aria-hidden", "false"); modal.querySelector("[data-cp-howto-done]").focus(); });
    modal.addEventListener("click", function (e) { if (e.target === modal) close(); });
    document.getElementById("cp-howto-close").addEventListener("click", close);
    modal.querySelector("[data-cp-howto-done]").addEventListener("click", close);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && modal.classList.contains("is-open")) close(); });
  }
  bindHowto();

  function start() {
    if (started) { refresh(); return; }
    started = true;
    CP.api("GET", "/carpool/admin/overview.json").then(function (json) {
      takeOverview(json);
      draw();
    }, function (e) { started = false; CP.clear(body); body.appendChild(el("p", { class: "ws-empty", text: e.message })); });
  }
  function takeOverview(json) {
    state.classes = json.classes; state.on = json.on; state.mode = json.mode; state.pending = json.summary.pending;
    var s = json.summary;
    summaryLine.textContent = !json.on ? "Family carpools at your school." : [plural(s.active, "carpool", "carpools"), plural(s.children, "child", "children"), s.noDriverToday ? plural(s.noDriverToday, "needs a driver today", "need a driver today") : ""].filter(Boolean).join(" · ");
    waitingBtn.hidden = !(json.on && json.mode === "approval");
    waitingBtn.textContent = state.pending + " waiting for approval";
    waitingBtn.classList.toggle("ws-btn--primary", state.pending > 0);
  }
  function refresh() {
    CP.api("GET", "/carpool/admin/overview.json").then(function (json) {
      var was = state.on;
      takeOverview(json);
      if (was !== state.on || !results) draw(); else load();
    }, function () {});
  }

  function openSettings() {
    var nav = document.querySelector('.tm-nav-btn[data-pane="settings"]');
    if (nav) nav.click();
  }

  // ---------- the page ----------
  function draw() {
    clearInterval(timer);
    CP.clear(body);
    if (!state.on) {
      var canOpen = Boolean(document.querySelector('.tm-nav-btn[data-pane="settings"]'));
      body.appendChild(el("div", { class: "cp-intro" }, el("h2", { text: "Carpools are off" }),
        el("p", { text: canOpen ? "Families can’t organise carpools yet. Turn them on in Settings, and this is how it works." : "Families can’t organise carpools yet. A manager can turn them on in Transportation settings." }),
        steps(),
        canOpen ? el("button", { type: "button", class: "ws-btn ws-btn--primary", onclick: openSettings }, "Open settings") : null));
      return;
    }
    var q = el("input", { type: "search", name: "q", placeholder: "Carpool or parent", autocomplete: "off", maxlength: 60 });
    var klass = el("select", { name: "classId" }, el("option", { value: "", text: "All classes" }), state.classes.map(function (c) { return el("option", { value: c.id, text: c.name }); }));
    var status = el("select", { name: "status" }, [["", "Any status"], ["active", "Active"], ["pending", "Waiting for approval"], ["paused", "Paused"], ["suspended", "Suspended"], ["ended", "Ended"]].map(function (o) { return el("option", { value: o[0], text: o[1] }); }));
    var today = el("input", { type: "checkbox", name: "today", value: "1" });
    var count = el("span", { class: "sl-count", hidden: true });
    var toggle = el("button", { type: "button", class: "ws-btn cp-filters-btn", "aria-expanded": "false" }, CP.icon("filter"), "Filters ", count);
    var more = el("div", { class: "sl-more" },
      el("label", { class: "sl-field sl-field--pick" }, el("span", { text: "Class" }), klass),
      el("label", { class: "sl-field sl-field--pick" }, el("span", { text: "Status" }), status),
      el("label", { class: "sl-check" }, today, "Today only"),
      el("div", { class: "cp-bar__go" }, el("button", { type: "button", class: "ws-btn", onclick: function () { klass.value = ""; status.value = ""; today.checked = false; apply(); } }, "Clear"), el("button", { type: "submit", class: "ws-btn ws-btn--primary" }, "Apply")));
    var form = el("form", { class: "sl-bar sl-bar--btn cp-bar", role: "search", "aria-label": "Find carpools", novalidate: true }, el("label", { class: "sl-field sl-field--search" }, el("span", { text: "Search" }), q), toggle, more);
    var chips = el("div", { class: "cp-fchips", "aria-label": "Active filters", hidden: true });
    var host = el("div", { "aria-live": "polite" });
    var pagerHost = el("div", { class: "cp-pager" });
    results = host;
    body.appendChild(form); body.appendChild(chips); body.appendChild(el("section", { class: "ws-table-wrap", "aria-label": "Carpools" }, host, pagerHost));

    function apply() {
      state.applied = {};
      if (klass.value) state.applied.classId = klass.value;
      if (status.value) state.applied.status = status.value;
      if (today.checked) state.applied.today = "1";
      paintChips(); state.page = 1; load();
    }
    function paintChips() {
      var keys = Object.keys(state.applied);
      CP.clear(chips); chips.hidden = !keys.length; count.hidden = !keys.length; count.textContent = String(keys.length);
      keys.forEach(function (k) {
        var text = k === "today" ? "Today only" : LABELS[k] + ": " + (k === "classId" ? (state.classes.filter(function (c) { return String(c.id) === state.applied[k]; })[0] || {}).name : (STATUS[state.applied[k]] || [state.applied[k]])[0]);
        chips.appendChild(el("span", { class: "cp-fchip" }, text, el("button", { type: "button", "aria-label": "Remove filter " + LABELS[k], onclick: function () {
          if (k === "classId") klass.value = ""; else if (k === "status") status.value = ""; else today.checked = false;
          apply();
        } }, "×")));
      });
    }
    toggle.addEventListener("click", function () { var open = !more.classList.contains("is-open"); more.classList.toggle("is-open", open); toggle.setAttribute("aria-expanded", open ? "true" : "false"); });
    form.addEventListener("submit", function (event) { event.preventDefault(); apply(); });
    var debounce = null;
    q.addEventListener("input", function () { state.q = q.value; clearTimeout(debounce); debounce = setTimeout(function () { state.page = 1; load(); }, 250); });
    waitingBtn.onclick = function () { status.value = "pending"; today.checked = false; more.classList.add("is-open"); toggle.setAttribute("aria-expanded", "true"); apply(); };
    pager = window.ManagiraPager ? window.ManagiraPager.create({ mount: pagerHost, key: "carpools-admin", total: 0, defaultSize: 20, label: "Carpools", onChange: function (s) { state.page = s.page; state.limit = s.size; load(); } }) : null;
    if (pager) state.limit = pager.state.size;
    state.q = ""; state.applied = {}; state.page = 1;
    load();
    // Rides change through the day: look again every minute while the tab shows.
    timer = setInterval(function () { if (!document.hidden && document.body.contains(root) && root.closest(".tm-pane.active") && !document.querySelector(".cp-overlay")) load(true); }, 60000);
  }

  function load(quiet) {
    var ticket = ++state.token;
    var params = new URLSearchParams(Object.assign({ q: state.q, page: state.page, limit: state.limit }, state.applied));
    CP.api("GET", "/carpool/admin/list.json?" + params.toString()).then(function (json) {
      if (ticket !== state.token) return;
      drawRows(json.carpools, json.total);
      if (pager) pager.show(json.total, state.page);
    }, function (e) { if (!quiet) { fail(e); } });
  }

  function todayCell(rides) {
    var cell = el("div", { class: "cp-tcell" });
    if (!rides.length) return el("span", { class: "cp-sub", text: "No ride today" });
    rides.forEach(function (r) {
      var word = r.warning === "no_driver" ? "No driver" : r.warning === "late" ? "Late" : r.status === "planned" ? (r.driver ? r.driver + " drives" : "No driver") : RIDE_WORD[r.status] || r.status;
      var tone = r.warning ? "warn" : r.status === "on_my_way" ? "live" : r.status === "arrived" || r.status === "done" ? "ok" : r.status === "cancelled" ? "bad" : "";
      cell.appendChild(el("span", { class: "cp-tcell__line" }, el("small", { text: CP.DIR_WORD[r.direction] }), badge(word, tone)));
    });
    return cell;
  }

  function rowMenu(c) {
    var items = [{ label: "Open", onClick: function () { openCarpool(c); } }];
    var act = function (action, label, danger) { items.push({ label: label, danger: danger, onClick: function () { CP.schoolAction(c.carpoolId, action).then(function (did) { if (did) { CP.toast("Done."); refresh(); } }, fail); } }); };
    if (c.status === "pending") { act("approve", "Approve"); act("decline", "Decline", true); }
    if (c.status === "active") { act("pause", "Pause"); act("suspend", "Suspend", true); }
    if (c.status === "paused" || c.status === "suspended") act("restore", "Restore");
    return CP.menu("Actions for " + c.name, items);
  }
  function openCarpool(c) { CP.openDrawer("/carpool/admin/carpool/" + c.carpoolId + "/view", c.name, c.owner ? "Started by " + c.owner : "", "close"); }

  function drawRows(rows, total) {
    CP.clear(results);
    if (!rows.length) {
      var filtered = Boolean(state.q) || Object.keys(state.applied).length;
      if (filtered) results.appendChild(el("div", { class: "ws-empty" }, el("p", { text: "No carpools match." })));
      else results.appendChild(el("div", { class: "cp-intro" }, el("h2", { text: "No carpools yet" }), el("p", { text: "They show here as soon as a family starts one. This is how it works." }), steps()));
      return;
    }
    var table = el("table", { class: "ws-table cp-table no-global-sort" }, el("caption", { class: "sr-only", text: "Carpools" }),
      el("thead", null, el("tr", null, ["Carpool", "Classes", "Meeting area", "Children", "Today", ""].map(function (h) { return el("th", { scope: "col", text: h, class: h ? "" : "cp-menucol" }); }))));
    var tbody = el("tbody");
    var cards = el("ul", { class: "cp-cards" });
    rows.forEach(function (c) {
      var st = STATUS[c.status] || [c.status, ""];
      var name = el("button", { type: "button", class: "cp-link-row", onclick: function () { openCarpool(c); } }, el("strong", { text: c.name }), c.status !== "active" ? badge(st[0], st[1]) : null);
      var tr = el("tr", null,
        el("td", null, name, el("small", { class: "cp-sub", text: c.owner ? "Started by " + c.owner : "" })),
        el("td", { text: c.classes || "—" }), el("td", { text: c.area || "—" }),
        el("td", { class: "cp-nowrap", text: plural(c.kids, "child", "children") }),
        el("td", null, todayCell(c.today || [])), el("td", { class: "cp-menucol" }, rowMenu(c)));
      tbody.appendChild(tr);
      cards.appendChild(el("li", null, el("div", { class: "cp-cardrow" },
        el("div", null, el("button", { type: "button", class: "cp-link-row", onclick: function () { openCarpool(c); } }, el("strong", { text: c.name }), c.status !== "active" ? badge(st[0], st[1]) : null),
          el("small", { class: "cp-sub", text: [c.classes, c.area, plural(c.kids, "child", "children")].filter(Boolean).join(" · ") }), todayCell(c.today || [])), rowMenu(c))));
    });
    table.appendChild(tbody);
    results.appendChild(table); results.appendChild(cards);
  }

  // The pane is hidden until its menu item is used: load then (and look again each time it is opened).
  var nav = document.querySelector('.tm-nav-btn[data-pane="carpools"]');
  if (nav) nav.addEventListener("click", start);
  var pane = root.closest(".tm-pane");
  if (pane && pane.classList.contains("active")) start();
  // A change in Settings (the master switch, approval) shows here the next time the pane opens.
  window.addEventListener("pagehide", function () { clearInterval(timer); });
})();
