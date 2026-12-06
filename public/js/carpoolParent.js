// A parent's carpool screens: the page (today first, my carpools, one button to find or start one), one carpool's page,
// the Find drawer and the short Start / Edit form (also in the drawer). Needs carpoolCore.js (window.CP). Everything a
// person typed goes in with textContent.
(function () {
  "use strict";
  var app = document.getElementById("cpApp");
  var dataNode = document.getElementById("cpData");
  var CP = window.CP;
  if (!app || !dataNode || !CP) return;
  var el = CP.el;
  var boot = {};
  try { boot = JSON.parse(dataNode.textContent); } catch (e) { boot = {}; }
  var view = app.getAttribute("data-view");

  // ---------- small shared pieces ----------
  function badge(text, tone) { return el("span", { class: "cp-badge" + (tone ? " cp-badge--" + tone : ""), text: text }); }
  function daysStrip(plan) {
    var on = {};
    (plan || []).forEach(function (p) { on[p.weekday] = true; });
    var strip = el("span", { class: "cp-days", "aria-label": "Days" });
    [1, 2, 3, 4, 5, 6, 7].forEach(function (d) { if (d <= 5 || on[d]) strip.appendChild(el("i", { class: on[d] ? "is-on" : "", text: CP.DAYS[d].charAt(0), title: CP.DAYS_LONG[d] })); });
    return strip;
  }
  function dirsWord(plan) {
    var a = (plan || []).some(function (p) { return p.direction === "am"; });
    var b = (plan || []).some(function (p) { return p.direction === "pm"; });
    return a && b ? "To school and home" : a ? "To school" : b ? "Home" : "";
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function fail(error) { CP.toast(error && error.message ? error.message : "That didn’t work. Try again.", true); }
  function initials(name) { return String(name || "?").split(/\s+/).map(function (w) { return w.charAt(0); }).join("").slice(0, 2).toUpperCase(); }
  function ask(title, message, label, danger) { return CP.confirm(title, message, label, { danger: danger }).then(function (r) { return r.ok; }); }
  function query(name) { return new URLSearchParams(window.location.search).get(name); }

  // The school's carpool text: one sentence and a tick, with the whole text a tap away. Agreed once per version.
  function consentLine(consent) {
    if (!consent || consent.accepted) return null;
    var agree = el("input", { type: "checkbox", id: "cpConsent" });
    var text = el("div", { class: "cp-consent__text" }, String(consent.text || "").split(/\n\n+/).map(function (p) { return el("p", { text: p }); }));
    var node = el("div", { class: "cp-consent" },
      el("label", { class: "cp-tick", for: "cpConsent" }, agree, "I agree to my school’s carpool agreement."),
      el("details", null, el("summary", { text: "Read it" }), text));
    return {
      node: node,
      ready: function () {
        if (!agree.checked) return Promise.reject(new Error("Tick the box to agree to the carpool agreement."));
        return CP.api("POST", "/carpool/api/consent", { version: consent.version }).then(function () { consent.accepted = true; });
      },
    };
  }

  // A page inside the drawer says it saved and lets the drawer refresh the page around it.
  function saved(fallback) { if (!CP.drawerSay("managiraDrawerSaved")) window.location.href = fallback; }

  // =================================================================
  // THE PAGE: today first
  // =================================================================
  function home(S) {
    var root = document.getElementById("cpRoot");
    var selectedId = S.selectedId;

    function child() { return S.children.filter(function (c) { return c.id === selectedId; })[0] || S.children[0]; }
    function reload(quiet) {
      return CP.api("GET", "/carpool/api/state?studentId=" + encodeURIComponent(selectedId || "")).then(function (json) {
        S = json.data;
        if (!S.enabled) { window.location.href = "/guardian/dashboard"; return; }
        render();
      }).catch(function (e) { if (!quiet) fail(e); });
    }
    function drivingFor(carpoolId, direction) { return (S.driving || []).filter(function (r) { return r.carpoolId === carpoolId && r.direction === direction; })[0] || null; }
    function dayBody(r, action, extra) {
      return CP.api("POST", "/carpool/api/carpools/" + r.carpoolId + "/day", Object.assign({ action: action, date: S.date, direction: r.direction }, extra || {}));
    }

    function render() {
      CP.clear(root);
      if (!S.children.length) { root.appendChild(el("p", { class: "ph-empty", text: "None of your children can use carpools right now." })); return; }
      if (S.children.length > 1) {
        var kids = el("div", { class: "cp-kids", role: "tablist", "aria-label": "Child" });
        S.children.forEach(function (c) {
          kids.appendChild(el("button", { type: "button", class: "cp-kid" + (c.id === selectedId ? " is-on" : ""), role: "tab", "aria-selected": c.id === selectedId ? "true" : "false", text: c.firstName, onclick: function () { selectedId = c.id; reload(); } }));
        });
        root.appendChild(kids);
      }
      root.appendChild(todayCard());
      root.appendChild(mineCard());
      resumeSharing();
    }

    // ----- today -----
    function todayCard() {
      var c = child();
      var day = S.today[c.id] || { am: { mode: "none" }, pm: { mode: "none" } };
      var card = el("section", { class: "ph-card cp-today" }, el("div", { class: "cp-today__head" }, el("h2", { text: "Today" }), el("span", { class: "cp-sub", text: c.firstName + " · " + CP.fmtDay(S.date) })));
      var shown = {};
      ["am", "pm"].forEach(function (direction) {
        var ride = day[direction];
        if (ride.carpool && ride.mode === "carpool") shown[ride.carpool.carpoolId + ":" + direction] = true;
        card.appendChild(answer(c, direction, ride, null));
      });
      // A ride the parent drives for another family's turn, or for a child shown elsewhere, is still theirs to run today.
      (S.driving || []).filter(function (r) { return r.mine && !shown[r.carpoolId + ":" + r.direction] && !(S.direction === "pm" && r.direction === "am" && r.status !== "on_my_way" && r.status !== "arrived"); }).forEach(function (r) {
        card.appendChild(answer(c, r.direction, { mode: "carpool", carpool: { carpoolId: r.carpoolId, name: r.name, time: r.time, driverIsMe: true, runStatus: r.status, point: "", nav: null } }, r));
      });
      return card;
    }

    // One ride: the answer in a few words, ONE button for what is likely next, the rest in the menu.
    function answer(c, direction, ride, forcedDriving) {
      var carpool = ride.carpool, mode = ride.mode;
      var drv = forcedDriving || (carpool ? drivingFor(carpool.carpoolId, direction) : null);
      var mineRide = drv && drv.mine;
      var big = direction === S.direction;
      var row = el("div", { class: "cp-ans" + (big ? " is-now" : "") + (mode === "carpool" ? " is-carpool" : "") });
      var text = el("div", { class: "cp-ans__text" }, el("small", { text: CP.DIR_WORD[direction] }), el("strong", { text: mineRide ? "You’re driving" : (CP.MODE_WORD[mode] || "Not set") }));
      var detail = [];
      if (mode === "carpool" && carpool) {
        if (mineRide && forcedDriving) detail.push(carpool.name);
        else detail.push(carpool.name);
        if (!mineRide) detail.push(carpool.driverIsMe ? "You drive" : carpool.driver ? carpool.driver + " drives" : "No driver yet");
        if (carpool.time) detail.push(CP.fmtTime(carpool.time));
        if (carpool.point && !mineRide) detail.push(carpool.point);
      } else if (ride.source === "carpool_cancelled" && carpool) detail.push("Carpool cancelled today. Plan another way.");
      else if (ride.source === "bus_not_riding") detail.push("Not on the bus today");
      else if (mode === "none") detail.push("Nothing set");
      if (ride.conflict) detail.push("Also in a carpool. The bus is used.");
      if (detail.length) text.appendChild(el("span", { text: detail.join(" · ") }));
      var status = drv ? drv.status : (carpool ? carpool.runStatus : null);
      if (mode === "carpool" && carpool && (status === "on_my_way" || status === "arrived" || status === "done")) text.appendChild(el("span", null, badge(status === "on_my_way" ? "On the way" : status === "arrived" ? "Arrived" : "Done", status === "on_my_way" ? "live" : "ok")));
      row.appendChild(el("span", { class: "cp-ans__icon" }, CP.icon(mineRide ? "carpool" : (CP.ICON[mode] ? mode : "none"))));
      row.appendChild(text);

      // The one button.
      var go = el("div", { class: "cp-ans__go" });
      var open = !mineRide && drv && drv.canDrive && (drv.status === "open" || drv.status === "asked");
      var openNoDriver = mode === "carpool" && carpool && !carpool.driver && !carpool.driverIsMe && !mineRide;
      if (big && mineRide && status !== "done") {
        var next = status === "on_my_way" ? ["arrived", "Arrived", "pin"] : status === "arrived" ? ["done", "Done", "check"] : ["on_my_way", "On my way", "carpool"];
        go.appendChild(el("button", { type: "button", class: "cp-btn cp-btn--primary", onclick: function (ev) { runStep(drv, next[0], ev.currentTarget); } }, CP.icon(next[2]), next[1]));
      } else if (big && (open || (openNoDriver && drivingFor(carpool.carpoolId, direction) && drivingFor(carpool.carpoolId, direction).canDrive))) {
        var target = drv || drivingFor(carpool.carpoolId, direction);
        go.appendChild(el("button", { type: "button", class: "cp-btn cp-btn--primary", onclick: function (ev) { var b = ev.currentTarget; b.disabled = true; dayBody(target, "drive").then(function () { CP.toast("You are driving."); return reload(true); }, function (e) { b.disabled = false; fail(e); }); } }, "I’m driving"));
      }
      var items = [];
      if (mineRide && status !== "done") items.push({ label: "Can’t drive today", onClick: function () { cantDialog(drv); } });
      if (!big && (open || (openNoDriver && drivingFor(carpool.carpoolId, direction) && drivingFor(carpool.carpoolId, direction).canDrive))) {
        var t2 = drv || drivingFor(carpool.carpoolId, direction);
        items.push({ label: "I’m driving", onClick: function () { dayBody(t2, "drive").then(function () { CP.toast("You are driving."); return reload(true); }, fail); } });
      }
      if (!forcedDriving) items.push({ label: mode === "carpool" ? "Won’t ride today" : "Change how " + c.firstName + " goes", onClick: function () { changeDialog(c, direction, ride); } });
      row.appendChild(go);
      row.appendChild(items.length ? el("span", { class: "cp-ans__menu" }, CP.menu("More for " + CP.DIR_WORD[direction].toLowerCase(), items)) : el("span", { class: "cp-ans__menu" }));

      // Under the answer: where to go, who to pick up, and whether to share the location.
      var extra = el("div", { class: "cp-ans__extra" });
      if (big && mineRide && drv) {
        var who = (drv.riders || []).map(function (r) { return r.firstName + (r.point ? " (" + r.point + ")" : ""); });
        if (who.length) extra.appendChild(el("p", { class: "cp-sub", text: "Picking up: " + who.join(", ") }));
        if (drv.points && drv.points.length) drv.points.forEach(function (p) { extra.appendChild(el("div", { class: "cp-nav" }, el("span", { class: "cp-sub", text: p.label }), CP.navButtons(p.nav, "Navigate to " + p.label, true))); });
        if (drv.routeLink && drv.points.length > 1) extra.appendChild(el("p", { class: "cp-sub" }, el("a", { class: "cp-link", href: drv.routeLink, target: "_blank", rel: "noopener noreferrer", text: "Open every stop in Google Maps" })));
        if (S.allowLocation && status !== "done") {
          var key = drv.carpoolId + drv.direction;
          var share = el("input", { type: "checkbox", id: "cpShare" + key });
          share.checked = Boolean(drv.sharing) || Boolean(shareChoice[key]);
          share.addEventListener("change", function () { shareChoice[key] = share.checked; if (!share.checked) CP.stopSharing(); });
          extra.appendChild(el("label", { class: "cp-tick", for: share.id }, share, "Share my location until I finish"));
        }
      } else if (big && mode === "carpool" && carpool && !mineRide) {
        if (carpool.nav) extra.appendChild(CP.navButtons(carpool.nav, "Navigate to the meeting point", true));
        if (carpool.sharing) extra.appendChild(el("button", { type: "button", class: "cp-btn cp-btn--ghost", onclick: function () { liveDialog(carpool); } }, CP.icon("live"), "See driver"));
      }
      if (extra.firstChild) row.appendChild(extra);
      return row;
    }
    var shareChoice = {};
    function runStep(r, status, button) {
      button.disabled = true;
      CP.api("POST", "/carpool/api/carpools/" + r.carpoolId + "/run", { direction: r.direction, status: status, share: Boolean(shareChoice[r.carpoolId + r.direction]) }).then(function (json) {
        if (status === "done") CP.stopSharing(); else if (json.sharing) CP.shareLocation(json.runId);
        CP.toast(status === "on_my_way" ? "Families are told you’re on your way." : status === "arrived" ? "Families are told you’ve arrived." : "Ride finished. Thank you.");
        return reload(true);
      }, function (e) { button.disabled = false; fail(e); });
    }
    function resumeSharing() { (S.driving || []).forEach(function (r) { if (r.mine && r.sharing && r.runId && r.status !== "done") CP.shareLocation(r.runId); }); }

    function changeDialog(c, direction, ride) {
      var choices = [];
      if (ride.source === "answer") choices.push({ mode: "clear", label: "Back to the plan" });
      if (ride.busAssigned && ride.mode !== "bus") choices.push({ mode: "bus", label: "Bus" });
      if (ride.mode !== "parent") choices.push({ mode: "parent", label: "Parent pickup" });
      if (ride.mode !== "walking") choices.push({ mode: "walking", label: "Walking" });
      var picked = choices[0] && choices[0].mode === "clear" ? "clear" : (ride.mode === "carpool" ? "parent" : (choices[0] || {}).mode);
      var body = el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: c.firstName + " · " + CP.DIR_WORD[direction] + " · " + CP.fmtDay(S.date) + ". This changes today only." }),
        el("div", { class: "cp-row" }, choices.map(function (choice) {
          var input = el("input", { type: "radio", name: "cpMode", value: choice.mode });
          if (choice.mode === picked) input.checked = true;
          input.addEventListener("change", function () { picked = choice.mode; });
          return el("label", { class: "cp-pill" }, input, choice.label);
        })));
      CP.dialog({ title: "How does " + c.firstName + " go?", body: body, actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: "Save", primary: true, onClick: function (close) {
          return CP.api("POST", "/carpool/api/ride", { studentId: c.id, date: S.date, direction: direction, mode: picked }).then(function () { close(); CP.toast("Saved for today."); return reload(true); }, fail);
        } },
      ] });
    }
    function liveDialog(carpool) {
      var holder = el("div", { class: "cp-map cp-map--tall" });
      var note = el("p", { class: "cp-live", text: "Looking for the driver…" });
      var stop = null;
      CP.dialog({ title: "Where is the driver?", size: "md", body: el("div", { class: "cp" }, holder, note), actions: [{ label: "Close", onClick: function (close) { close(); } }], onClose: function () { if (stop) stop(); } });
      var mapPoints = carpool.lat !== null && carpool.lat !== undefined ? [{ lat: carpool.lat, lng: carpool.lng, label: carpool.point }] : [];
      CP.map(holder, { points: mapPoints }).then(function (m) {
        var marker = null;
        stop = CP.watchLive(carpool.runId, function (json) {
          if (!json.sharing || !json.position) { note.textContent = json.sharing ? "The driver’s phone hasn’t sent a position yet." : "The driver stopped sharing."; return; }
          var at = [json.position.latitude, json.position.longitude];
          if (!marker) { marker = m.L.marker(at, { icon: CP.carIcon(m.L, json.position.stale) }).addTo(m.map); m.map.setView(at, 15); } else { marker.setLatLng(at); marker.setIcon(CP.carIcon(m.L, json.position.stale)); }
          note.textContent = json.position.stale ? "Last seen " + Math.max(1, Math.round(json.position.ageSeconds / 60)) + " min ago." : "Updated just now. Shown while the driver’s page is open.";
        });
      }).catch(function () { note.textContent = "The map couldn’t load."; });
    }
    function cantDialog(r) {
      var select = el("select", { id: "cpAskWho" }, el("option", { value: "", text: "Nobody yet. Tell the others a driver is needed" }));
      CP.api("GET", "/carpool/api/carpools/" + r.carpoolId).then(function (json) {
        json.data.members.filter(function (m) { return m.canDrive && !m.isMe; }).forEach(function (m) { select.appendChild(el("option", { value: m.memberId, text: "Ask " + m.name })); });
      }).catch(function () { /* the list stays short */ });
      var body = el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: "The other families are told. Whoever takes the ride must say yes." }), el("div", { class: "cp-field" }, el("label", { for: "cpAskWho", text: "Ask someone to drive" }), select));
      CP.dialog({ title: "Can’t drive " + CP.DIR_LONG[r.direction].toLowerCase() + "?", body: body, actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: "Confirm", primary: true, onClick: function (close) {
          return dayBody(r, "cant", { askMemberId: select.value || undefined }).then(function () { close(); CP.toast("Families are told."); return reload(true); }, fail);
        } },
      ] });
    }

    // ----- my carpools, and the one way to find or start another -----
    function mineCard() {
      var c = child();
      var wrap = el("section", { class: "cp-mine" }, el("h2", { class: "ph-section", text: "My carpools" }));
      if (!S.mine.length) wrap.appendChild(el("div", { class: "cp-explain" },
        el("p", { class: "cp-explain__lead", text: "You aren’t in a carpool yet. Here is how it works:" }),
        el("ol", null,
          el("li", { text: "Start a carpool, or ask to join one near you." }),
          el("li", { text: "The driver taps I’m driving, On my way, Arrived, Done, and everyone in the carpool sees it." }),
          el("li", { text: "You choose who drives each day. The school can see every carpool." }))));
      else {
        var list = el("div", { class: "ph-list" });
        S.mine.forEach(function (m) {
          var sub = [m.area, dirsWord(m.plan), plural(m.kids, "child", "children")].filter(Boolean).join(" · ");
          var tag = m.state === "requested" ? badge("Waiting for an answer", "warn") : m.status === "pending" ? badge("Waiting for the school", "warn") : m.status === "paused" || m.status === "suspended" ? badge("Paused by the school", "bad") : m.waiting ? badge(plural(m.waiting, "request", "requests"), "warn") : null;
          list.appendChild(el("a", { class: "ph-row ph-row--link", href: "/carpool/c/" + m.carpoolId },
            el("span", { class: "cp-ans__icon" }, CP.icon("carpool")),
            el("span", { class: "ph-row__text" }, el("strong", { text: m.name }), el("small", { text: sub }), daysStrip(m.plan), tag ? el("span", null, tag) : null),
            CP.icon("chevron")));
        });
        wrap.appendChild(list);
      }
      wrap.appendChild(el("p", { class: "cp-findbtn" }, el("a", { class: "cp-btn" + (S.mine.length ? "" : " cp-btn--primary"), href: "/carpool/find?studentId=" + encodeURIComponent(c.id), "data-drawer": "Find or start a carpool", "data-drawer-sub": c.firstName, "data-drawer-after": "reload" }, CP.icon("plus"), "Find or start a carpool")));
      return wrap;
    }

    render();
    // Rides change through the day (a driver starts, a family cancels): look again every 30 seconds while the page shows.
    var polling = setInterval(function () { if (!document.hidden && document.getElementById("cpRoot") === root && !document.querySelector(".cp-overlay")) reload(true); }, 30000);
    window.addEventListener("pagehide", function () { clearInterval(polling); });
  }

  // =================================================================
  // FIND: nearby carpools, each with one button; a way to start one
  // =================================================================
  function findPage(boot) {
    var S = boot;
    var root = document.getElementById("cpRoot");
    var c = S.children.filter(function (x) { return x.id === S.selectedId; })[0] || S.children[0];
    CP.clear(root);
    if (!c) { root.appendChild(el("p", { class: "ph-empty", text: "None of your children can use carpools right now." })); return; }
    var start = "/carpool/new?studentId=" + encodeURIComponent(c.id) + "&from=find&embed=workspace&drawerId=" + encodeURIComponent(query("drawerId") || "");
    root.appendChild(el("p", { class: "cp-sub", text: "Carpools near " + c.firstName + ". Other families see only the neighbourhood." }));
    if (!S.nearby.length) root.appendChild(el("p", { class: "ph-empty", text: "No carpools to join yet." }));
    else {
      var list = el("div", { class: "cp-find" });
      S.nearby.forEach(function (n) {
        var full = n.seatsFree < 1;
        list.appendChild(el("div", { class: "ph-row" },
          el("span", { class: "ph-row__text" }, el("strong", { text: n.name }), el("small", { text: [n.area, dirsWord(n.plan), plural(n.seatsFree, "seat", "seats") + " free"].filter(Boolean).join(" · ") }), daysStrip(n.plan), n.sameClass ? el("span", null, badge("Same class")) : null),
          el("button", { type: "button", class: "cp-btn", disabled: full ? true : null, onclick: function () { joinDialog(n); } }, full ? "Full" : "Ask to join")));
      });
      root.appendChild(list);
    }
    root.appendChild(el("div", { class: "cp-foot cp-foot--find" }, el("a", { class: "cp-btn cp-btn--primary", href: start }, CP.icon("plus"), "Start a new carpool")));

    function joinDialog(n) {
      var picks = {};
      var pills = null;
      if (S.children.length > 1) {
        pills = el("div", { class: "cp-row" });
        S.children.forEach(function (k) {
          var input = el("input", { type: "checkbox" });
          input.checked = k.id === c.id; picks[k.id] = input.checked;
          input.addEventListener("change", function () { picks[k.id] = input.checked; });
          pills.appendChild(el("label", { class: "cp-pill" }, input, k.firstName));
        });
      } else picks[c.id] = true;
      var note = el("textarea", { maxlength: 200, rows: 3, placeholder: "A short hello (optional)", "aria-label": "Note to the family that started it" });
      var consent = consentLine(S.consent);
      var blocked = S.approvedOnly && !S.me.approvedDriver;
      var drive = el("input", { type: "checkbox", id: "cpJoinDrive" });
      if (blocked) drive.disabled = true;
      var body = el("div", { class: "cp-form" }, pills ? el("div", { class: "cp-field" }, el("span", { class: "cp-label", text: "Who rides" }), pills) : null, el("div", { class: "cp-field" }, el("label", { text: "Note" }), note),
        el("label", { class: "cp-tick", for: "cpJoinDrive" }, drive, blocked ? "I’d like to drive (your school approves drivers first)" : "I can drive some days"), consent ? consent.node : null);
      CP.dialog({ title: "Ask to join " + n.name, body: body, actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: "Send request", primary: true, onClick: function (close) {
          var ids = S.children.filter(function (k) { return picks[k.id]; }).map(function (k) { return k.id; });
          if (!ids.length) { CP.toast("Choose who rides.", true); return null; }
          return (consent ? consent.ready() : Promise.resolve()).then(function () {
            return CP.api("POST", "/carpool/api/carpools/" + n.carpoolId + "/join", { studentIds: ids, note: note.value, canDrive: drive.checked });
          }).then(function () { close(); CP.toast("Request sent. The family will answer soon."); saved("/carpool?studentId=" + c.id); }, function (e) {
            if (e.code === "BUS_CONFLICT") return ask("Use the carpool instead of the bus?", e.message, "Use the carpool", false).then(function (yes) { if (yes) { return CP.api("POST", "/carpool/api/carpools/" + n.carpoolId + "/join", { studentIds: ids, note: note.value, canDrive: drive.checked, replaceBus: true }).then(function () { close(); CP.toast("Request sent."); saved("/carpool?studentId=" + c.id); }, fail); } return null; });
            fail(e); return null;
          });
        } },
      ] });
    }
  }

  // =================================================================
  // ONE CARPOOL
  // =================================================================
  function detailPage(boot) {
    var root = document.getElementById("cpRoot");
    var D = boot.detail;
    var me = D.me;
    var weekOffset = 0;
    var stopLive = null;

    function reload() { return CP.api("GET", "/carpool/api/carpools/" + D.carpool.id).then(function (json) { D = json.data; me = D.me; render(); }, fail); }
    function canDriveMembers() { return D.members.filter(function (m) { return m.canDrive; }); }
    function dayCall(d, action, extra) { return CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/day", Object.assign({ action: action, date: d.date, direction: d.direction }, extra || {})); }

    function render() {
      if (stopLive) { stopLive(); stopLive = null; }
      CP.clear(root);
      if (D.carpool.status === "pending") root.appendChild(el("p", null, badge("Waiting for the school to approve it", "warn")));
      else if (D.carpool.status === "paused" || D.carpool.status === "suspended") root.appendChild(el("p", null, badge("Paused by the school. Rides are on hold.", "bad")));
      var requests = requestsBlock();
      if (requests) root.appendChild(requests);
      root.appendChild(el("div", { class: "cp-cols" }, el("div", null, weekBlock(), familiesBlock()), el("div", null, mapBlock(), settingsBlock())));
      root.appendChild(el("p", { class: "cp-leave" }, el("button", { type: "button", class: "cp-link cp-link--danger", onclick: leave }, "Leave this carpool")));
      mountMap();
    }

    // ----- requests: two quiet buttons each -----
    function requestsBlock() {
      if (!D.requests.length) return null;
      var card = el("section", { class: "ph-card" }, el("h2", { text: "Asking to join" }));
      D.requests.forEach(function (r) {
        var kids = r.children.map(function (k) { return k.firstName + (k.className ? " (" + k.className + ")" : ""); }).join(", ");
        card.appendChild(el("div", { class: "cp-line" }, el("span", { class: "cp-avatar", text: initials(r.name) }),
          el("div", { class: "cp-line__text" }, el("strong", { text: r.name }), el("span", { text: kids + (r.canDrive ? " · can drive" : "") }), r.note ? el("span", { text: "“" + r.note + "”" }) : null),
          el("button", { type: "button", class: "cp-btn cp-btn--primary", onclick: function (ev) { decide(r, "approve", ev.currentTarget); } }, "Approve"),
          el("button", { type: "button", class: "cp-btn", onclick: function (ev) { decide(r, "decline", ev.currentTarget); } }, "Decline")));
      });
      return card;
    }
    function decide(r, decision, button) {
      button.disabled = true;
      CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/members/" + r.memberId + "/decide", { decision: decision }).then(function () { CP.toast(decision === "approve" ? "They’re in." : "Declined."); return reload(); }, function (e) { button.disabled = false; fail(e); });
    }

    // ----- who drives: a week in a strip -----
    function weekBlock() {
      var card = el("section", { class: "ph-card" });
      var head = el("div", { class: "cp-today__head" }, el("h2", { text: "Who drives" }),
        el("span", { class: "cp-seg", role: "group", "aria-label": "Week" },
          el("button", { type: "button", class: weekOffset === 0 ? "is-on" : "", onclick: function () { weekOffset = 0; render(); } }, "This week"),
          el("button", { type: "button", class: weekOffset === 1 ? "is-on" : "", onclick: function () { weekOffset = 1; render(); } }, "Next week")));
      card.appendChild(head);
      var from = weekOffset * 7, to = from + 6;
      var dates = {};
      D.days.forEach(function (d) {
        var gap = Math.round((Date.parse(d.date + "T12:00:00Z") - Date.parse(D.today + "T12:00:00Z")) / 86400000);
        if (gap < from || gap > to) return;
        (dates[d.date] = dates[d.date] || []).push(d);
      });
      var keys = Object.keys(dates).sort();
      if (!keys.length) card.appendChild(el("p", { class: "ph-empty", text: weekOffset ? "No rides next week." : "No more rides this week." }));
      else {
        var strip = el("div", { class: "cp-strip" });
        keys.forEach(function (date) {
          var dt = new Date(date + "T12:00:00Z");
          var col = el("div", { class: "cp-strip__day" }, el("div", { class: "cp-strip__head" }, el("small", { text: CP.DAYS[dt.getUTCDay() === 0 ? 7 : dt.getUTCDay()] }), el("strong", { text: String(dt.getUTCDate()) })));
          dates[date].sort(function (a, b) { return a.direction.localeCompare(b.direction); }).forEach(function (d) {
            var who = d.status === "cancelled" ? "Cancelled" : d.status === "open" ? "No driver" : d.status === "asked" ? "Asked " + (d.askedName || "someone") : d.mine ? "You" : (d.driverName || "").split(" ")[0] || "Driver";
            var tone = d.status === "cancelled" ? " is-off" : d.status === "open" || d.status === "asked" ? " is-open" : d.mine ? " is-mine" : "";
            col.appendChild(el("button", { type: "button", class: "cp-cell" + tone, onclick: function () { dayDialog(d); }, "aria-label": CP.fmtDay(d.date) + " " + CP.DIR_WORD[d.direction] + ": " + who }, el("small", { text: d.direction === "am" ? "To school" : "Home" }), who));
          });
          strip.appendChild(col);
        });
        card.appendChild(strip);
      }
      var times = D.plan.filter(function (p) { return p.time; });
      if (times.length) card.appendChild(el("p", { class: "cp-sub", text: ["am", "pm"].map(function (dir) { var t = times.filter(function (p) { return p.direction === dir; })[0]; return t ? CP.DIR_WORD[dir] + " " + CP.fmtTime(t.time) : ""; }).filter(Boolean).join(" · ") }));
      if (me.canDrive) card.appendChild(el("p", { class: "cp-more" }, el("button", { type: "button", class: "cp-link", onclick: addDay }, "Add a day")));
      return card;
    }

    // One ride of one day: what is true, and what this person can do about it.
    function dayDialog(d) {
      var sub = d.status === "cancelled" ? "Cancelled" + (d.reason ? " · " + d.reason : "") : d.status === "open" ? "No driver yet" : d.status === "asked" ? "Asked " + (d.askedName || "someone") + " to drive" : (d.mine ? "You drive" : (d.driverName || "Someone") + " drives") + (d.substitute ? " (substitute)" : "");
      var body = el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: sub + (d.time ? " · " + CP.fmtTime(d.time) : "") }));
      var buttons = el("div", { class: "cp-row" });
      var dlg = null;
      function run(label, action, extra, confirmText) {
        buttons.appendChild(el("button", { type: "button", class: "cp-btn", onclick: function () {
          var go = function () { return dayCall(d, action, extra).then(function () { dlg.close(); return reload(); }, fail); };
          if (confirmText) ask("Cancel this ride?", confirmText, "Cancel the ride", true).then(function (yes) { if (yes) go(); }); else go();
        } }, label));
      }
      if (d.status === "cancelled") { if (me.isOwner) run("Bring back", "restore"); }
      else {
        if ((d.status === "open" || d.status === "asked") && me.canDrive) run("I’ll drive", "drive");
        if (d.mine) buttons.appendChild(el("button", { type: "button", class: "cp-btn", onclick: function () { dlg.close(); cantDialog(d); } }, "Can’t drive"));
        if (me.isOwner || d.mine) run("Cancel this ride", "cancel", null, "Every family is told the ride on " + CP.fmtDay(d.date) + " is cancelled.");
      }
      if (buttons.firstChild) body.appendChild(buttons);
      if (me.isOwner && d.status !== "cancelled") {
        var select = el("select", { "aria-label": "Who usually drives" }, el("option", { value: "", text: "No driver" }));
        var cell = D.plan.filter(function (p) { return p.weekday === d.weekday && p.direction === d.direction; })[0];
        canDriveMembers().forEach(function (m) { var o = el("option", { value: m.memberId, text: m.isMe ? "You" : m.name }); if (cell && m.memberId === cell.driverMemberId) o.selected = true; select.appendChild(o); });
        body.appendChild(el("div", { class: "cp-field" }, el("label", { text: "Every " + CP.DAYS_LONG[d.weekday] + " " + CP.DIR_WORD[d.direction].toLowerCase() }), select));
        select.addEventListener("change", function () {
          var plan = D.plan.map(function (p) { return { weekday: p.weekday, direction: p.direction, time: p.time, driverMemberId: p.weekday === d.weekday && p.direction === d.direction ? (select.value ? Number(select.value) : null) : p.driverMemberId }; });
          CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/update", { plan: plan }).then(function () { CP.toast("Saved."); dlg.close(); return reload(); }, function (e) { fail(e); });
        });
      }
      dlg = CP.dialog({ title: CP.fmtDay(d.date) + " · " + CP.DIR_WORD[d.direction], body: body, actions: [{ label: "Close", onClick: function (close) { close(); } }] });
    }
    function cantDialog(d) {
      var select = el("select", { id: "cpAskWho" }, el("option", { value: "", text: "Nobody yet. Tell the others a driver is needed" }));
      canDriveMembers().filter(function (m) { return !m.isMe; }).forEach(function (m) { select.appendChild(el("option", { value: m.memberId, text: "Ask " + m.name })); });
      CP.dialog({ title: "Can’t drive?", body: el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: "The other families are told. Whoever takes the ride must say yes." }), el("div", { class: "cp-field" }, el("label", { for: "cpAskWho", text: "Ask someone to drive" }), select)), actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: "Confirm", primary: true, onClick: function (close) { return dayCall(d, "cant", { askMemberId: select.value || undefined }).then(function () { close(); CP.toast("Families are told."); return reload(); }, fail); } },
      ] });
    }
    function addDay() {
      var date = el("input", { type: "date", id: "cpAddDate", min: D.today, value: D.today });
      var dir = el("select", { id: "cpAddDir" }, el("option", { value: "am", text: "To school" }), el("option", { value: "pm", text: "Home" }));
      var time = el("input", { type: "time", id: "cpAddTime", "aria-label": "Time (optional)" });
      var body = el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: "A one-off ride you drive, with the same families." }),
        el("div", { class: "cp-two" }, el("div", { class: "cp-field" }, el("label", { for: "cpAddDate", text: "Day" }), date), el("div", { class: "cp-field" }, el("label", { for: "cpAddDir", text: "Ride" }), dir)),
        el("div", { class: "cp-field" }, el("label", { for: "cpAddTime", text: "Time (optional)" }), time));
      CP.dialog({ title: "Add a day", body: body, actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: "Add it", primary: true, onClick: function (close) { return CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/day", { action: "drive", date: date.value, direction: dir.value, time: time.value }).then(function () { close(); return reload(); }, fail); } },
      ] });
    }

    // ----- families -----
    function familiesBlock() {
      var card = el("section", { class: "ph-card" }, el("div", { class: "cp-today__head" }, el("h2", { text: "Families" }), el("span", { class: "cp-sub", text: D.seatsTaken + " of " + D.carpool.seats + " seats" })));
      D.members.forEach(function (m) {
        var kids = m.children.map(function (k) { return k.firstName; }).join(", ");
        var text = el("div", { class: "cp-line__text" }, el("strong", { text: m.name + (m.isMe ? " (you)" : "") }),
          el("span", { text: [m.role === "owner" ? "Started it" : "", m.canDrive ? "Drives" : "Rides", kids].filter(Boolean).join(" · ") }));
        if (m.vehicleNote) text.appendChild(el("span", { text: "Car: " + m.vehicleNote }));
        if (m.phone) text.appendChild(el("a", { href: "tel:" + m.phone.replace(/[^+\d]/g, ""), text: m.phone }));
        if (m.children.some(function (k) { return k.needsBooster; })) text.appendChild(el("span", null, badge("Needs a booster or car seat", "warn")));
        var line = el("div", { class: "cp-line" }, el("span", { class: "cp-avatar", text: initials(m.name) }), text);
        if (me.isOwner && !m.isMe) line.appendChild(CP.menu("Actions for " + m.name, [{ label: "Remove", danger: true, onClick: function () {
          ask("Remove " + m.name + "?", "They and their children leave this carpool. They are told.", "Remove", true).then(function (yes) { if (yes) CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/members/" + m.memberId + "/remove", {}).then(function () { CP.toast("Removed."); return reload(); }, fail); });
        } }]));
        card.appendChild(line);
      });
      return card;
    }

    // ----- the map and the meeting point -----
    function mapBlock() {
      var card = el("section", { class: "ph-card" }, el("h2", { text: "Meeting point" }));
      card.appendChild(el("div", { class: "cp-map", id: "cpMap" }));
      D.points.forEach(function (p) {
        card.appendChild(el("div", { class: "cp-line" }, CP.icon("pin"), el("div", { class: "cp-line__text" }, el("strong", { text: p.label }), el("span", { text: p.area + " · only this carpool sees the exact spot" })), CP.navButtons(p.nav, "Navigate to " + p.label, true)));
      });
      if (D.carpool.notes) card.appendChild(el("p", { class: "cp-sub", text: D.carpool.notes }));
      var liveDay = D.days.filter(function (d) { return d.sharing && d.runId; })[0];
      card.appendChild(el("p", { class: "cp-live", id: "cpLiveNote", text: liveDay ? "A driver is sharing their location." : "" }));
      return card;
    }
    function mountMap() {
      var holder = document.getElementById("cpMap");
      if (!holder) return;
      CP.map(holder, { points: D.points }).then(function (m) {
        var live = D.days.filter(function (d) { return d.sharing && d.runId; })[0];
        if (!live) return;
        var marker = null;
        stopLive = CP.watchLive(live.runId, function (json) {
          var note = document.getElementById("cpLiveNote");
          if (!json.sharing || !json.position) { if (note) note.textContent = json.sharing ? "The driver’s phone hasn’t sent a position yet." : ""; return; }
          var at = [json.position.latitude, json.position.longitude];
          if (!marker) marker = m.L.marker(at, { icon: CP.carIcon(m.L, json.position.stale) }).addTo(m.map); else { marker.setLatLng(at); marker.setIcon(CP.carIcon(m.L, json.position.stale)); }
          if (note) note.textContent = json.position.stale ? "Driver last seen " + Math.max(1, Math.round(json.position.ageSeconds / 60)) + " min ago." : "Driver location updated just now.";
        });
      }).catch(function () { holder.appendChild(el("p", { class: "ph-empty", text: "The map couldn’t load. The meeting point is listed below." })); });
    }

    // ----- your own choices, folded away -----
    function settingsBlock() {
      var phone = el("input", { type: "checkbox", id: "cpSharePhone" }); phone.checked = me.sharePhone;
      var drive = el("input", { type: "checkbox", id: "cpCanDrive" }); drive.checked = me.canDrive; if (me.isOwner) drive.disabled = true;
      var car = el("input", { type: "text", maxlength: 60, placeholder: "For example, a blue minivan", value: me.vehicleNote || "", "aria-label": "My car" });
      return el("details", { class: "ph-card cp-mine-fold" }, el("summary", { text: "Your settings" }), el("div", { class: "cp-form" },
        el("label", { class: "cp-tick", for: "cpSharePhone" }, phone, "Show my phone number to the families here"),
        el("label", { class: "cp-tick", for: "cpCanDrive" }, drive, "I can drive"),
        el("div", { class: "cp-field" }, el("label", { text: "My car (optional)" }), car),
        el("div", null, el("button", { type: "button", class: "cp-btn cp-btn--primary", onclick: function (ev) {
          var b = ev.currentTarget; b.disabled = true;
          CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/me", { sharePhone: phone.checked, canDrive: drive.checked, vehicleNote: car.value }).then(function () { CP.toast("Saved."); return reload(); }, function (e) { b.disabled = false; fail(e); });
        } }, "Save"))));
    }
    function leave() {
      ask("Leave this carpool?", "Your children and your phone number leave the carpool, and any days you were driving need a new driver.", "Leave", true).then(function (yes) {
        if (!yes) return;
        CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/leave", {}).then(function () { window.location.href = "/carpool"; }, fail);
      });
    }

    render();
    window.addEventListener("pagehide", function () { if (stopLive) stopLive(); });
  }

  // =================================================================
  // START / EDIT (the drawer): a few choices, the rest under More options
  // =================================================================
  function formPage(boot) {
    var S = boot.data;
    var D = boot.detail;
    var editing = Boolean(D);
    var form = document.getElementById("cpForm");
    var picked = { map: null, marker: null, lat: null, lng: null, text: "" };
    CP.clear(form);
    var errorBox = el("p", { class: "cp-err", role: "alert" });

    var selected = {};
    S.children.forEach(function (c) { selected[c.id] = c.id === S.selectedId; });
    if (!Object.keys(selected).some(function (k) { return selected[k]; }) && S.children[0]) selected[S.children[0].id] = true;
    var weekdays = {};
    var times = { am: "07:30", pm: "15:15" };
    var dirs = { am: true, pm: true };
    var seats = 4;
    var existingDriver = {};
    if (editing) {
      D.plan.forEach(function (p) { weekdays[p.weekday] = true; existingDriver[p.weekday + ":" + p.direction] = p.driverMemberId; if (p.time) times[p.direction] = p.time; });
      dirs = { am: D.plan.some(function (p) { return p.direction === "am"; }), pm: D.plan.some(function (p) { return p.direction === "pm"; }) };
      seats = D.carpool.seats;
      if (D.points[0]) { picked.lat = D.points[0].lat; picked.lng = D.points[0].lng; }
    } else [1, 2, 3, 4, 5].forEach(function (d) { weekdays[d] = true; });

    function pill(type, label, checked, onChange, disabled) {
      var input = el("input", { type: type });
      input.checked = checked; if (disabled) input.disabled = true;
      input.addEventListener("change", function () { onChange(input.checked); });
      return el("label", { class: "cp-pill" }, input, label);
    }
    function field(label, node, hint) { return el("div", { class: "cp-field" }, el("span", { class: "cp-label", text: label }), node, hint ? el("p", { class: "cp-hint", text: hint }) : null); }

    // 1. children (only when there is a choice)
    var kidsRow = null;
    if (!editing && S.children.length > 1) {
      kidsRow = field("Who rides", el("div", { class: "cp-row" }, S.children.map(function (c) { return pill("checkbox", c.firstName, selected[c.id], function (v) { selected[c.id] = v; refreshBooster(); }); })));
    }

    // 2. the meeting place: one field; the map shows it and can move it
    var place = el("input", { type: "text", id: "cpPlace", maxlength: 80, placeholder: "A street or place, like Library corner", autocomplete: "off", value: editing && D.points[0] ? D.points[0].label : "" });
    var mapHolder = el("div", { class: "cp-map cp-map--form" });
    var hint = el("p", { class: "cp-hint", text: "Choose a public place, not your home. Only this carpool sees the exact spot." });
    function setPoint(lat, lng, move) {
      picked.lat = lat; picked.lng = lng;
      if (!picked.map) return;
      var L = picked.map.L;
      if (!picked.marker) {
        picked.marker = L.marker([lat, lng], { draggable: true, icon: CP.pinIcon(L, "", true) }).addTo(picked.map.map);
        picked.marker.on("dragend", function () { var p = picked.marker.getLatLng(); picked.lat = p.lat; picked.lng = p.lng; });
      } else picked.marker.setLatLng([lat, lng]);
      if (move) picked.map.map.setView([lat, lng], 16);
    }
    function locate() {
      var text = place.value.trim();
      if (text.length < 3 || text === picked.text) return Promise.resolve();
      picked.text = text;
      return CP.api("POST", "/carpool/api/locate", { query: text }).then(function (json) { setPoint(json.lat, json.lng, true); hint.textContent = "Pin set. Drag it, or tap the map, to move it."; }, function (e) { hint.textContent = e.message; });
    }
    place.addEventListener("keydown", function (event) { if (event.key === "Enter") { event.preventDefault(); locate(); } });
    place.addEventListener("change", locate);
    CP.map(mapHolder, { points: [], center: boot.center || (picked.lat ? [picked.lat, picked.lng] : undefined), zoom: boot.center || picked.lat ? 14 : 4 }).then(function (m) {
      picked.map = m;
      m.map.on("click", function (event) { setPoint(event.latlng.lat, event.latlng.lng, false); hint.textContent = "Pin set. Drag it to move it."; });
      if (picked.lat !== null) setPoint(picked.lat, picked.lng, true);
    }).catch(function () { mapHolder.appendChild(el("p", { class: "ph-empty", text: "The map couldn’t load. Try again in a moment." })); });

    // 3. days and rides
    var dayList = editing ? [1, 2, 3, 4, 5, 6, 7].filter(function (d) { return d <= 5 || weekdays[d]; }) : [1, 2, 3, 4, 5];
    var dayPills = el("div", { class: "cp-row" }, dayList.map(function (d) { return pill("checkbox", CP.DAYS[d], Boolean(weekdays[d]), function (v) { weekdays[d] = v; }); }));
    var rides = el("div", { class: "cp-row" }, pill("checkbox", "To school", dirs.am, function (v) { dirs.am = v; }), pill("checkbox", "From school", dirs.pm, function (v) { dirs.pm = v; }));

    // 4. seats
    var seatsLabel = el("strong", { text: String(seats) });
    var stepper = el("div", { class: "cp-stepper" },
      el("button", { type: "button", "aria-label": "Fewer seats", onclick: function () { seats = Math.max(1, seats - 1); seatsLabel.textContent = String(seats); } }, "−"),
      seatsLabel,
      el("button", { type: "button", "aria-label": "More seats", onclick: function () { seats = Math.min(8, seats + 1); seatsLabel.textContent = String(seats); } }, "+"));

    // More options
    var parentFirst = String((S.me && S.me.name) || "").split(/\s+/)[0];
    var name = el("input", { type: "text", id: "cpName", maxlength: 60, placeholder: parentFirst ? parentFirst + "’s carpool" : "Carpool name", value: editing ? D.carpool.name : "" });
    var iDrive = el("input", { type: "checkbox", id: "cpIDrive" });
    iDrive.checked = !editing; if (S.approvedOnly && !S.me.approvedDriver) { iDrive.checked = false; iDrive.disabled = true; }
    var timeAm = el("input", { type: "time", id: "cpTimeAm", value: times.am });
    var timePm = el("input", { type: "time", id: "cpTimePm", value: times.pm });
    var area = el("input", { type: "text", id: "cpArea", maxlength: 60, placeholder: "Near " + (boot.schoolName || "school"), value: editing && D.points[0] ? D.points[0].area : "" });
    var boosterBox = el("div", { class: "cp-row" });
    var boosters = {};
    function refreshBooster() {
      CP.clear(boosterBox);
      S.children.filter(function (c) { return selected[c.id]; }).forEach(function (c) { boosterBox.appendChild(pill("checkbox", c.firstName + " needs a booster or car seat", Boolean(boosters[c.id]), function (v) { boosters[c.id] = v; }, editing)); });
    }
    refreshBooster();
    var sharePhone = el("input", { type: "checkbox", id: "cpPhone" });
    var notes = el("textarea", { id: "cpNotes", maxlength: 500, rows: 3, placeholder: "Anything families should know" });
    notes.value = editing ? D.carpool.notes : "";
    var more = el("details", { class: "cp-more-opts" }, el("summary", { text: "More options" }), el("div", { class: "cp-form" },
      field("Name", name),
      editing ? null : el("label", { class: "cp-tick", for: "cpIDrive" }, iDrive, "I’ll drive these rides (you can change drivers later)"),
      field("Leaves at", el("div", { class: "cp-times" }, el("label", { for: "cpTimeAm", text: "To school" }), timeAm, el("label", { for: "cpTimePm", text: "From school" }), timePm)),
      field("Neighbourhood others see", area, "Families outside this carpool see only this, never the place above."),
      editing ? null : field("Car seats", boosterBox, "Only the family driving sees this."),
      editing ? null : el("label", { class: "cp-tick", for: "cpPhone" }, sharePhone, "Show my phone number to families that join"),
      field("Notes", notes)));

    var consent = !editing ? consentLine(S.consent) : null;

    form.appendChild(el("a", { class: "cp-link cp-back", href: "#", hidden: query("from") === "find" ? null : true, onclick: function (e) { e.preventDefault(); window.location.href = "/carpool/find?studentId=" + encodeURIComponent(S.selectedId || "") + "&embed=workspace&drawerId=" + encodeURIComponent(query("drawerId") || ""); } }, "‹ Find a carpool"));
    if (kidsRow) form.appendChild(kidsRow);
    else if (!editing && S.children[0]) form.appendChild(el("p", { class: "cp-sub", text: "For " + (S.children.filter(function (c) { return selected[c.id]; })[0] || S.children[0]).firstName }));
    form.appendChild(field("Meeting place", el("div", { class: "cp-field" }, place, mapHolder, hint)));
    form.appendChild(field("Days", dayPills));
    form.appendChild(field("Rides", rides));
    form.appendChild(field("Seats for children", stepper));
    form.appendChild(more);
    if (consent) form.appendChild(consent.node);
    form.appendChild(errorBox);
    var saveBtn = el("button", { type: "submit", class: "cp-btn cp-btn--primary" }, editing ? "Save changes" : "Start carpool");
    form.appendChild(el("div", { class: "cp-foot" }, saveBtn));

    function plan() {
      var rows = [];
      [1, 2, 3, 4, 5, 6, 7].forEach(function (d) {
        if (!weekdays[d]) return;
        ["am", "pm"].forEach(function (direction) {
          if (!dirs[direction]) return;
          var existing = existingDriver[d + ":" + direction];
          rows.push({ weekday: d, direction: direction, time: direction === "am" ? timeAm.value : timePm.value, driverMemberId: editing ? (existing || null) : null });
        });
      });
      return rows;
    }
    function submit(replaceBus) {
      errorBox.textContent = "";
      var ids = S.children.filter(function (c) { return selected[c.id]; }).map(function (c) { return c.id; });
      var rows = plan();
      if (!editing && !ids.length) { errorBox.textContent = "Choose who rides."; return Promise.resolve(); }
      if (place.value.trim().length < 2) { errorBox.textContent = "Say where you meet."; place.focus(); return Promise.resolve(); }
      if (!rows.length) { errorBox.textContent = "Choose the days, and to school, from school or both."; return Promise.resolve(); }
      var carpoolName = name.value.trim() || (parentFirst ? parentFirst + "’s carpool" : "Our carpool");
      return locate().then(function () {
        if (picked.lat === null) { errorBox.textContent = "Tap the map to drop the pin where you meet."; return null; }
        var point = { label: place.value.trim(), area: area.value.trim() || "Near " + (boot.schoolName || "school"), lat: picked.lat, lng: picked.lng };
        var send = function () {
          if (editing) return CP.api("POST", "/carpool/api/carpools/" + D.carpool.id + "/update", { name: carpoolName, notes: notes.value, seats: seats, point: point, plan: rows }).then(function () { saved("/carpool/c/" + D.carpool.id); });
          return CP.api("POST", "/carpool/api/carpools", { name: carpoolName, studentIds: ids, seats: seats, iDrive: iDrive.checked, point: point, plan: rows, notes: notes.value, sharePhone: sharePhone.checked, boosterIds: ids.filter(function (id) { return boosters[id]; }), replaceBus: replaceBus }).then(function (json) { saved("/carpool/c/" + json.carpoolId); });
        };
        return (consent ? consent.ready() : Promise.resolve()).then(send);
      }).catch(function (e) {
        if (e.code === "BUS_CONFLICT") return ask("Use the carpool instead of the bus?", e.message, "Use the carpool", false).then(function (yes) { if (yes) return submit(true); return null; });
        errorBox.textContent = e.message;
        return null;
      });
    }
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      saveBtn.disabled = true;
      submit(false).then(function () { saveBtn.disabled = false; }, function () { saveBtn.disabled = false; });
    });
  }

  if (view === "home") home(boot);
  else if (view === "find") findPage(boot);
  else if (view === "detail") detailPage(boot);
  else if (view === "form") formPage(boot);
})();
