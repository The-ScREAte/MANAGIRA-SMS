// Carpools: the small pieces every carpool screen shares (parent pages, the school's tab, the class page
// and the student's card). Everything a person typed goes in with textContent: nothing here builds HTML
// from data. Icons are fixed strings of our own.
(function () {
  "use strict";
  if (window.CP) return;

  var SVG = function (paths, extra) {
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || "") + ">" + paths + "</svg>";
  };
  var ICON = {
    bus: SVG('<path d="M8 6v6M15 6v6M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>'),
    carpool: SVG('<path d="M5 17h14M3 13l2-5.2A2 2 0 0 1 6.9 6.5h10.2a2 2 0 0 1 1.9 1.3L21 13v4a1 1 0 0 1-1 1h-1.5a1 1 0 0 1-1-1v-1H7.5v1a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4z"/><circle cx="7.5" cy="13.2" r=".6"/><circle cx="16.5" cy="13.2" r=".6"/>'),
    parent: SVG('<circle cx="12" cy="7.5" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>'),
    walking: SVG('<circle cx="13" cy="4.5" r="1.8"/><path d="M9 21l2.4-6.2L9.5 12l1.2-4 3.3 1.7 2.3.8M12.8 14.5 15 21M6.5 12.5l2.2-3.3"/>'),
    none: SVG('<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/>'),
    pin: SVG('<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
    nav: SVG('<path d="M3.5 11 20.5 3.5 13 20.5l-2-7.5-7.5-2z"/>'),
    check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    clock: SVG('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
    phone: SVG('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"/>'),
    users: SVG('<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M21 20a6 6 0 0 0-3.5-5.4"/>'),
    plus: SVG('<path d="M12 5v14M5 12h14"/>'),
    close: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
    shield: SVG('<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>'),
    seat: SVG('<path d="M7 4h4a2 2 0 0 1 2 2v7h5a2 2 0 0 1 2 2v3H9a4 4 0 0 1-4-4V6a2 2 0 0 1 2-2z"/>'),
    live: SVG('<circle cx="12" cy="12" r="2.4"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.7 4.7a10.4 10.4 0 0 0 0 14.6M19.3 4.7a10.4 10.4 0 0 1 0 14.6"/>'),
    filter: SVG('<path d="M3 5h18l-7 8.5V20l-4-2v-4.5z"/>'),
    chevron: SVG('<path d="M9 6l6 6-6 6"/>'),
  };
  var MODE_WORD = { bus: "Bus", carpool: "Carpool", parent: "Parent pickup", walking: "Walking", none: "Not set" };
  var DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var DAYS_LONG = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  // el("div", { class: "x", text: "hi", onclick: fn, "data-a": 1 }, child, [children]) -> element.
  function el(tag, attrs) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === undefined || value === null || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "html") node.innerHTML = value; // fixed strings of our own only (ICON)
      else if (key.slice(0, 2) === "on" && typeof value === "function") node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : String(value));
    });
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i]);
    return node;
  }
  function append(node, child) {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(node, c); }); return; }
    node.appendChild(typeof child === "object" ? child : document.createTextNode(String(child)));
  }
  function icon(name) { var span = el("span", { class: "cp-ico", html: ICON[name] || "" }); span.setAttribute("aria-hidden", "true"); return span; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  function api(method, url, body) {
    return fetch(url, {
      method: method, credentials: "same-origin",
      headers: Object.assign({ Accept: "application/json" }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok || json.success === false) {
          var error = new Error(json.message || "That didn’t work. Try again.");
          error.code = json.code; error.data = json; error.status = res.status;
          throw error;
        }
        return json;
      });
    });
  }

  var toastTimer = null;
  function toast(message, bad) {
    var box = document.getElementById("cpToast");
    if (!box) { box = el("div", { id: "cpToast", class: "cp-toast", role: "status", "aria-live": "polite" }); document.body.appendChild(box); }
    box.textContent = message;
    box.className = "cp-toast is-on" + (bad ? " is-bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.className = "cp-toast"; }, bad ? 6000 : 3200);
  }

  function headerBottom() {
    var header = document.getElementById("top-header");
    return header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  }

  // A pop-up in the shared look (public/css/dialogs.css), under the app header.
  // dialog({ title, body: node, actions: [{ label, primary, danger, onClick(close) }], size: "sm|md|lg" })
  function dialog(options) {
    var previous = document.activeElement;
    var overlay = el("div", { class: "dlg-overlay cp-overlay" });
    overlay.style.top = headerBottom() + "px";
    overlay.style.bottom = "0"; overlay.style.inset = headerBottom() + "px 0 0 0";
    var closeButton = el("button", { type: "button", class: "dlg-close", "aria-label": "Close", html: ICON.close });
    var head = el("div", { class: "dlg-head" }, el("h2", { class: "dlg-title", text: options.title || "" }), closeButton);
    var foot = el("div", { class: "dlg-foot" });
    var card = el("div", { class: "dlg dlg--" + (options.size || "sm"), role: "dialog", "aria-modal": "true", "aria-label": options.title || "Carpool" }, head, el("div", { class: "dlg-body" }, options.body), (options.actions || []).length ? foot : null);
    overlay.appendChild(card);
    function close() {
      document.removeEventListener("keydown", onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (options.onClose) options.onClose();
      if (previous && previous.focus) { try { previous.focus(); } catch (e) { /* gone */ } }
    }
    function onKey(event) { if (event.key === "Escape") { event.stopPropagation(); close(); } }
    (options.actions || []).forEach(function (action) {
      var button = el("button", { type: "button", class: (action.primary ? "cp-btn cp-btn--primary" : "cp-btn") + (action.danger ? " dlg-danger" : ""), text: action.label });
      button.addEventListener("click", function () {
        if (button.disabled) return;
        var result = action.onClick ? action.onClick(close, button) : close();
        if (result && typeof result.then === "function") {
          button.disabled = true;
          result.then(function () { button.disabled = false; }, function () { button.disabled = false; });
        }
      });
      foot.appendChild(button);
    });
    closeButton.addEventListener("click", close);
    overlay.addEventListener("mousedown", function (event) { if (event.target === overlay) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    var first = card.querySelector("input,select,textarea,button:not(.dlg-close)");
    if (first) { try { first.focus(); } catch (e) { /* hidden */ } }
    return { close: close, card: card, overlay: overlay };
  }



  // A yes / no question in a small dialog. confirm(title, message, label, { danger, reason }) resolves { ok, reason }.
  function confirm(title, message, label, options) {
    options = options || {};
    return new Promise(function (resolve) {
      var done = false;
      var reason = options.reason ? el("textarea", { maxlength: 200, placeholder: "A short reason (kept in the log)", "aria-label": "Reason" }) : null;
      dialog({ title: title, body: el("div", { class: "cp-form" }, el("p", { class: "cp-sub", text: message }), reason), actions: [
        { label: "Cancel", onClick: function (close) { close(); } },
        { label: label, primary: !options.danger, danger: options.danger, onClick: function (close) { done = true; close(); resolve({ ok: true, reason: reason ? reason.value : "" }); } },
      ], onClose: function () { if (!done) resolve({ ok: false }); } });
    });
  }

  // What the school can do to a carpool, with the same questions wherever it is asked (the list and the drawer).
  var STATUS_ASK = {
    approve: ["Approve this carpool?", "The families are told they can start.", "Approve", false, false],
    decline: ["Decline this carpool?", "The families are told neutrally.", "Decline", true, true],
    pause: ["Pause this carpool?", "Rides are on hold. The families are told neutrally.", "Pause", false, true],
    suspend: ["Suspend this carpool?", "Rides are on hold. The families are told neutrally.", "Suspend", true, true],
    restore: ["Restore this carpool?", "The families are told it is running again.", "Restore", false, false],
  };
  function schoolAction(carpoolId, action) {
    var a = STATUS_ASK[action];
    return confirm(a[0], a[1], a[2], { danger: a[3], reason: a[4] }).then(function (answer) {
      if (!answer.ok) return false;
      return api("POST", "/carpool/admin/carpool/" + carpoolId + "/status", { action: action, reason: answer.reason }).then(function () { return true; });
    });
  }

  // A small "…" menu (the same one the Users list uses): items [{ label, onClick, danger }].
  function menu(label, items) {
    var wrap = el("span", { class: "cp-menu" });
    var dots = el("button", { type: "button", class: "sl-dots", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": label || "More", html: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>' });
    var pop = null;
    function close() { if (pop) { pop.remove(); pop = null; } dots.setAttribute("aria-expanded", "false"); document.removeEventListener("click", away, true); document.removeEventListener("keydown", key, true); }
    function away(event) { if (pop && !pop.contains(event.target) && event.target !== dots && !dots.contains(event.target)) close(); }
    function key(event) { if (event.key === "Escape") { event.stopPropagation(); close(); dots.focus(); } }
    dots.addEventListener("click", function (event) {
      event.stopPropagation();
      if (pop) { close(); return; }
      pop = el("div", { class: "sl-pop", role: "menu" });
      items.filter(Boolean).forEach(function (item) {
        pop.appendChild(el("button", { type: "button", role: "menuitem", class: item.danger ? "is-danger" : "", text: item.label, onclick: function (e) { e.stopPropagation(); close(); item.onClick(); } }));
      });
      wrap.appendChild(pop);
      dots.setAttribute("aria-expanded", "true");
      document.addEventListener("click", away, true);
      document.addEventListener("keydown", key, true);
      var first = pop.querySelector("button"); if (first) first.focus();
    });
    wrap.appendChild(dots);
    return wrap;
  }

  // A page drawn inside the right-hand drawer tells the page around it that something was saved, or asks to close.
  function drawerSay(kind) {
    try {
      if (window.parent && window.parent !== window) {
        var data = { drawerId: new URLSearchParams(window.location.search).get("drawerId") || undefined };
        data[kind] = true;
        window.parent.postMessage(data, window.location.origin);
        return true;
      }
    } catch (e) { /* not in a drawer */ }
    return false;
  }
  // Opens a page in the shared drawer from anywhere (inside a hub panel it opens in the window around it).
  function openDrawer(url, title, sub, after) {
    if (window.ManagiraDrawerLinks) return window.ManagiraDrawerLinks.open(url, { title: title, sub: sub || "", after: after || "reload", opener: window }).catch(function () { window.location.href = url; });
    window.location.href = url;
    return Promise.resolve();
  }

  // Which navigation app to offer first: Apple Maps on Apple devices, Google Maps elsewhere. Waze is always there.
  var apple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent || "");
  // compact: only the first (Apple Maps on Apple devices, Google Maps elsewhere).
  function navButtons(nav, label, compact) {
    if (!nav) return null;
    var order = apple ? ["apple", "google", "waze"] : ["google", "waze"];
    if (compact) order = order.slice(0, 1);
    var names = { google: "Google Maps", apple: "Apple Maps", waze: "Waze" };
    var wrap = el("span", { class: "cp-nav", role: "group", "aria-label": label || "Navigate" });
    order.forEach(function (key, i) {
      if (!nav[key]) return;
      wrap.appendChild(el("a", { class: "cp-btn cp-btn--ghost" + (i === 0 ? " is-first" : ""), href: nav[key], target: "_blank", rel: "noopener noreferrer" }, icon("nav"), names[key]));
    });
    return wrap;
  }

  function fmtTime(label) {
    var m = /^(\d\d):(\d\d)$/.exec(label || "");
    if (!m) return "";
    var h = Number(m[1]);
    return ((h % 12) || 12) + ":" + m[2] + " " + (h < 12 ? "AM" : "PM");
  }
  function fmtDay(dayKey) {
    var d = new Date(dayKey + "T12:00:00Z");
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }
  var DIR_WORD = { am: "To school", pm: "Home" };
  var DIR_LONG = { am: "Morning", pm: "Afternoon" };

  // ---- the map: Managira's own (Leaflet with the shared vector basemap in managiraMaps.js) ----
  var LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
  var LEAFLET_JS_SRI = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
  var LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
  var LEAFLET_CSS_SRI = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=";
  var leafletReady = null;
  function loadScript(src, sri) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src; s.async = true;
      if (sri) { s.integrity = sri; s.crossOrigin = ""; }
      s.onload = resolve; s.onerror = function () { reject(new Error("map")); };
      document.head.appendChild(s);
    });
  }
  function loadMap() {
    if (leafletReady) return leafletReady;
    if (!document.querySelector('link[rel="stylesheet"][href*="leaflet"]')) {
      var link = document.createElement("link");
      link.rel = "stylesheet"; link.href = LEAFLET_CSS; link.integrity = LEAFLET_CSS_SRI; link.crossOrigin = "";
      document.head.appendChild(link);
    }
    leafletReady = (window.L && window.L.map ? Promise.resolve() : loadScript(LEAFLET_JS, LEAFLET_JS_SRI))
      .then(function () { return window.ManagiraMaps ? null : loadScript("/js/managiraMaps.js"); })
      .then(function () { return window.L; })
      .catch(function (error) { leafletReady = null; throw error; });
    return leafletReady;
  }
  function pinIcon(L, number, mine) {
    return L.divIcon({ className: "cp-mapicon", html: '<span class="cp-mappin' + (mine ? " is-mine" : "") + '">' + (number || "") + "</span>", iconSize: [30, 30], iconAnchor: [15, 28] });
  }
  function carIcon(L, stale) {
    return L.divIcon({ className: "cp-mapicon", html: '<span class="cp-mapcar' + (stale ? " is-stale" : "") + '">' + ICON.carpool + "</span>", iconSize: [40, 40], iconAnchor: [20, 20] });
  }
  // map(container, { points: [{lat,lng,label}], center: [lat,lng], zoom }) -> Promise<{ L, map, markers }>
  function map(container, options) {
    options = options || {};
    return loadMap().then(function (L) {
      var m = L.map(container, { zoomControl: true, scrollWheelZoom: false, attributionControl: true });
      if (window.ManagiraMaps && window.ManagiraMaps.addTiles) window.ManagiraMaps.addTiles(m);
      else L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(m);
      var markers = [];
      var points = (options.points || []).filter(function (p) { return isFinite(p.lat) && isFinite(p.lng); });
      points.forEach(function (p, i) {
        var marker = L.marker([p.lat, p.lng], { icon: pinIcon(L, points.length > 1 ? i + 1 : "", true), title: p.label || "" }).addTo(m);
        if (p.label) marker.bindTooltip(p.label, { direction: "top", offset: [0, -26] });
        markers.push(marker);
      });
      if (points.length > 1) m.fitBounds(L.latLngBounds(points.map(function (p) { return [p.lat, p.lng]; })), { padding: [34, 34], maxZoom: 16 });
      else if (points.length === 1) m.setView([points[0].lat, points[0].lng], options.zoom || 15);
      else m.setView(options.center || [39.8, -98.5], options.zoom || 4);
      setTimeout(function () { m.invalidateSize(); }, 80);
      return { L: L, map: m, markers: markers };
    });
  }

  // Watches a run's live position (families), every few seconds, until stopped.
  function watchLive(runId, onFix, urlFor) {
    var stopped = false;
    var timer = null;
    function tick() {
      if (stopped) return;
      api("GET", urlFor ? urlFor(runId) : "/carpool/api/runs/" + runId + "/live").then(function (json) {
        onFix(json);
        if (!stopped && json.sharing) timer = setTimeout(tick, 5000);
      }).catch(function () { if (!stopped) timer = setTimeout(tick, 15000); });
    }
    tick();
    return function () { stopped = true; clearTimeout(timer); };
  }

  // The driver's phone reports its position while this page is open and sharing is on.
  var geoWatch = null;
  var lastSent = 0;
  function shareLocation(runId) {
    stopSharing();
    if (!navigator.geolocation) return false;
    geoWatch = navigator.geolocation.watchPosition(function (pos) {
      if (Date.now() - lastSent < 4000) return;
      lastSent = Date.now();
      api("POST", "/carpool/api/runs/" + runId + "/location", { latitude: pos.coords.latitude, longitude: pos.coords.longitude, headingDeg: pos.coords.heading }).catch(function () { /* the next fix tries again */ });
    }, function () { toast("Your phone didn’t share its location.", true); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    return true;
  }
  function stopSharing() { if (geoWatch !== null && navigator.geolocation) navigator.geolocation.clearWatch(geoWatch); geoWatch = null; }

  window.CP = {
    el: el, icon: icon, ICON: ICON, clear: clear, api: api, toast: toast, dialog: dialog, confirm: confirm, schoolAction: schoolAction, menu: menu, drawerSay: drawerSay, openDrawer: openDrawer, navButtons: navButtons, fmtTime: fmtTime, fmtDay: fmtDay,
    MODE_WORD: MODE_WORD, DAYS: DAYS, DAYS_LONG: DAYS_LONG, DIR_WORD: DIR_WORD, DIR_LONG: DIR_LONG,
    loadMap: loadMap, map: map, pinIcon: pinIcon, carIcon: carIcon, watchLive: watchLive, shareLocation: shareLocation, stopSharing: stopSharing, headerBottom: headerBottom,
  };
})();
