// One carpool, for the school, in the right-hand drawer: today's rides, the families (with the "approved driver" mark and
// pause / remove), the weekly plan, the meeting point and the log. Needs carpoolCore.js.
(function () {
  "use strict";
  var root = document.getElementById("cpDrawer");
  var CP = window.CP;
  if (!root || !CP) return;
  var el = CP.el;
  var id = root.getAttribute("data-carpool");
  var STATUS = { active: ["Active", "ok"], pending: ["Waiting for approval", "warn"], paused: ["Paused", "bad"], suspended: ["Suspended", "bad"], ended: ["Ended", ""] };
  var RIDE_WORD = { planned: "Planned", on_my_way: "On the way", arrived: "Arrived", done: "Done", cancelled: "Cancelled", open: "No driver", asked: "Asked a substitute" };
  var KIND_WORD = { settings: "Settings changed", approved_driver: "Marked as approved driver", approved_driver_removed: "Approved-driver mark removed" };
  function badge(text, tone) { return el("span", { class: "cp-badge" + (tone ? " cp-badge--" + tone : ""), text: text }); }
  function fail(error) { CP.toast(error && error.message ? error.message : "That didn’t work. Try again.", true); }
  function initials(name) { return String(name || "?").split(/\s+/).map(function (w) { return w.charAt(0); }).join("").slice(0, 2).toUpperCase(); }
  function heading(text) { return el("h3", { class: "cp-h", text: text }); }

  function load() {
    CP.api("GET", "/carpool/admin/carpool/" + id + ".json").then(draw, function (e) { CP.clear(root); root.appendChild(el("p", { class: "cp-empty", text: e.message })); });
  }
  function changed() { CP.drawerSay("managiraDrawerSaved"); load(); }

  function draw(d) {
    var c = d.carpool, st = STATUS[c.status] || [c.status, ""];
    CP.clear(root);
    var actions = el("div", { class: "cp-actions" });
    function act(label, action, primary) {
      actions.appendChild(el("button", { type: "button", class: "cp-btn" + (primary ? " cp-btn--primary" : ""), onclick: function (ev) {
        var b = ev.currentTarget; b.disabled = true;
        CP.schoolAction(id, action).then(function (did) { if (did) { CP.toast("Done."); changed(); } else b.disabled = false; }, function (e) { b.disabled = false; fail(e); });
      } }, label));
    }
    if (c.status === "pending") { act("Approve", "approve", true); act("Decline", "decline"); }
    if (c.status === "active") { act("Pause", "pause"); act("Suspend", "suspend"); }
    if (c.status === "paused" || c.status === "suspended") act("Restore", "restore", true);
    root.appendChild(el("div", { class: "cp-drawer__top" }, el("div", null, el("strong", { class: "cp-drawer__name", text: c.name }), el("p", { class: "cp-sub", text: "Started by " + c.owner + " · " + c.seats + " seats" + (c.reason ? " · " + c.reason : "") })), badge(st[0], st[1])));
    if (actions.firstChild) root.appendChild(actions);

    if (d.today && d.today.length) {
      root.appendChild(heading("Today"));
      d.today.forEach(function (r) {
        var tone = r.warning ? "warn" : r.status === "on_my_way" ? "live" : r.status === "arrived" || r.status === "done" ? "ok" : "";
        var word = r.warning === "no_driver" ? "No driver" : r.warning === "late" ? "Late" : RIDE_WORD[r.status] || r.status;
        root.appendChild(el("div", { class: "cp-line" }, el("div", { class: "cp-line__text" }, el("strong", { text: CP.DIR_WORD[r.direction] + (r.time ? " · " + CP.fmtTime(r.time) : "") }),
          el("span", { text: "Driver: " + (r.driver || "none") + (r.riders.length ? " · " + r.riders.join(", ") : "") })),
          badge(word, tone), r.sharing && r.runId ? el("button", { type: "button", class: "cp-btn cp-btn--ghost", onclick: function () { liveMap(r, c.name); } }, CP.icon("live"), "Live") : null));
      });
    }

    root.appendChild(heading("Families"));
    d.members.forEach(function (m) {
      var kids = m.children.map(function (k) { return k.name + (k.className ? " (" + k.className + ")" : ""); }).join(", ");
      var note = [m.role === "owner" ? "Started it" : m.role === "driver" ? "Drives" : "Rides", m.state === "suspended" ? "Paused" : m.state === "requested" ? "Asked to join" : ""].filter(Boolean).join(" · ");
      var approved = el("input", { type: "checkbox", "aria-label": "Approved driver: " + m.name }); approved.checked = m.approved;
      approved.addEventListener("change", function () {
        CP.api("POST", "/carpool/admin/drivers", { guardianId: m.guardianId, on: approved.checked }).then(function () { CP.toast(approved.checked ? "Marked as an approved driver." : "Mark removed."); }, function (e) { approved.checked = !approved.checked; fail(e); });
      });
      var items = [];
      var memberAct = function (label, action, danger) {
        items.push({ label: label, danger: danger, onClick: function () {
          CP.confirm(label + " " + m.name + "?", action === "remove" ? "They and their children leave this carpool. They are told." : action === "suspend" ? "Their driving and rides stop while paused." : "They ride and drive again.", label, { danger: danger }).then(function (r) {
            if (r.ok) CP.api("POST", "/carpool/admin/carpool/" + id + "/member/" + m.memberId, { action: action }).then(function () { CP.toast("Done."); changed(); }, fail);
          });
        } });
      };
      if (m.state === "active") memberAct("Pause", "suspend");
      if (m.state === "suspended") memberAct("Restore", "restore");
      if (m.state !== "requested" && m.role !== "owner") memberAct("Remove", "remove", true);
      root.appendChild(el("div", { class: "cp-line" }, el("span", { class: "cp-avatar", text: initials(m.name) }),
        el("div", { class: "cp-line__text" }, el("strong", { text: m.name }), el("span", { text: note + (m.consent ? " · agreed " + m.consent : "") }), el("span", { text: kids })),
        el("label", { class: "cp-tick", title: "Your own mark. Managira runs no background checks." }, approved, "Approved driver"),
        items.length ? CP.menu("Actions for " + m.name, items) : null));
    });

    if (d.plan.length) {
      root.appendChild(heading("Plan"));
      var days = [];
      d.plan.forEach(function (p) { if (days.indexOf(p.weekday) < 0) days.push(p.weekday); });
      var table = el("table", { class: "cp-week no-global-sort" }, el("thead", null, el("tr", null, el("th", { text: "" }), el("th", { text: "To school" }), el("th", { text: "Home" }))));
      var tbody = el("tbody");
      days.sort().forEach(function (day) {
        var tr = el("tr", null, el("th", { scope: "row", text: CP.DAYS[day] }));
        ["am", "pm"].forEach(function (dir) {
          var cell = d.plan.filter(function (p) { return p.weekday === day && p.direction === dir; })[0];
          tr.appendChild(el("td", null, cell ? el("span", { class: "cp-cell" + (cell.driver ? "" : " is-open"), text: (cell.time ? CP.fmtTime(cell.time) + " · " : "") + (cell.driver || "No driver") }) : "—"));
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody); root.appendChild(table);
    }

    if (d.points.length) {
      root.appendChild(heading("Meeting point"));
      d.points.forEach(function (p) { root.appendChild(el("div", { class: "cp-line" }, CP.icon("pin"), el("div", { class: "cp-line__text" }, el("strong", { text: p.label }), el("span", { text: p.area })))); });
    }
    if (d.events.length) {
      root.appendChild(el("details", { class: "cp-log" }, el("summary", { text: "Log (" + d.events.length + ")" }),
        el("ul", null, d.events.map(function (e) { return el("li", { class: "cp-sub", text: new Date(e.at).toLocaleString() + " · " + e.by + " · " + (KIND_WORD[e.kind] || String(e.kind).replace(/_/g, " ")) + (e.detail ? " · " + e.detail : "") }); }))));
    }
  }

  function liveMap(r, name) {
    var holder = el("div", { class: "cp-map cp-map--tall" });
    var note = el("p", { class: "cp-live", text: "Looking for the driver…" });
    var stop = null;
    CP.dialog({ title: name + " · live", size: "md", body: el("div", { class: "cp" }, holder, note), actions: [{ label: "Close", onClick: function (close) { close(); } }], onClose: function () { if (stop) stop(); } });
    CP.map(holder, { points: [] }).then(function (m) {
      var marker = null;
      stop = CP.watchLive(r.runId, function (json) {
        if (!json.sharing || !json.position) { note.textContent = json.sharing ? "No position yet." : "The driver isn’t sharing a location."; return; }
        var at = [json.position.latitude, json.position.longitude];
        if (!marker) { marker = m.L.marker(at, { icon: CP.carIcon(m.L, json.position.stale) }).addTo(m.map); m.map.setView(at, 15); } else { marker.setLatLng(at); marker.setIcon(CP.carIcon(m.L, json.position.stale)); }
        note.textContent = json.position.stale ? "Last seen " + Math.max(1, Math.round(json.position.ageSeconds / 60)) + " min ago." : "Updated just now.";
      }, function (runId) { return "/carpool/admin/live/" + runId + ".json"; });
    }).catch(function () { note.textContent = "The map couldn’t load."; });
  }

  load();
})();
