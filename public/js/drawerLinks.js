// Add / Edit / New links open as a right-side drawer over the page they're on, never as a page of
// their own: <a href="/common/createEmployee" data-drawer="Add user" data-drawer-sub="Grade 3">.
// The link's address opens in the shared drawer (public/js/adminDrawer.js, loaded the first time it's
// needed) with ?embed=workspace, under the app header, 720px wide (the whole width on phones).
// data-drawer-after: "reload" (default) closes the drawer once the form says it saved and refreshes the
// page; "close" keeps it open (so a message stays readable) and refreshes the page when it's closed;
// "none" never refreshes. A new tab (Ctrl/Cmd/middle click) still opens the page. Runs before the
// page-switcher (window, capture). Scripts can call ManagiraDrawerLinks.open(url, { title, sub, after }).
(function () {
  if (window.ManagiraDrawerLinks) return;
  var ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  var drawers = {};
  // The page the drawer was opened from is the one that refreshes (a link inside a workspace panel
  // opens its drawer in the top window, under the app header, and the panel reloads, not the hub).
  function refresh(d) { var w = d && d.opener; try { (w && !w.closed ? w : window).location.reload(); } catch (err) { window.location.reload(); } }
  var assets = null;
  function loadDrawer() {
    if (window.ManagiraDrawer) return Promise.resolve();
    if (assets) return assets;
    assets = new Promise(function (resolve, reject) {
      if (!document.querySelector('link[href*="/css/adminDrawer.css"]')) {
        var css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = "/css/adminDrawer.css";
        document.head.appendChild(css);
      }
      var script = document.createElement("script");
      script.src = "/js/adminDrawer.js";
      script.onload = resolve;
      script.onerror = function () { assets = null; reject(new Error("drawer")); };
      document.head.appendChild(script);
    });
    return assets;
  }
  function keyFor(url) { return "dl-" + String(url).split("?")[0].replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase(); }
  function open(url, o) {
    o = o || {};
    var id = o.id || keyFor(url);
    return loadDrawer().then(function () {
      var d = drawers[id];
      // The page-switcher may have swapped the body since the drawer was made: make it again.
      if (d && !document.body.contains(d.drawer.overlay)) { delete drawers[id]; d = null; }
      if (!d) {
        d = drawers[id] = { id: id, after: "reload", saved: false };
        d.drawer = window.ManagiraDrawer.create({ id: id, icon: ICON, title: "", subtitle: "", width: 720, exactWidth: true, belowHeader: true });
        // One window-level listener per drawer: a form saved inside says so by postMessage (with or
        // without its drawerId; the sender being this drawer's own frame is proof enough).
        window.addEventListener("message", function (event) {
          if (event.origin !== window.location.origin || !event.data) return;
          var mine = event.source === d.drawer.iframe.contentWindow || event.data.drawerId === id;
          if (!mine) return;
          if (event.data.managiraDrawerSaved) {
            d.saved = true;
            if (d.after === "reload") { d.drawer.close(); refresh(d); }
          } else if (event.data.managiraDrawerClose) {
            d.drawer.close();
            if (d.saved && d.after === "reload") refresh(d);
          }
        });
        // Closing a drawer that saved (after: "close"; X, Escape or Close) refreshes the page it was opened over.
        new MutationObserver(function () {
          if (!d.drawer.overlay.classList.contains("is-open") && d.saved && d.after === "close") { d.saved = false; refresh(d); }
        }).observe(d.drawer.overlay, { attributes: true, attributeFilter: ["class"] });
      }
      d.after = o.after || "reload";
      d.saved = false;
      var title = d.drawer.overlay.querySelector(".mgr-drawer-header h2");
      var sub = d.drawer.overlay.querySelector(".mgr-drawer-header p");
      if (title) title.textContent = o.title || "";
      if (sub) { sub.textContent = o.sub || ""; sub.style.display = o.sub ? "" : "none"; }
      var target = new URL(url, window.location.href);
      target.searchParams.set("embed", "workspace");
      d.drawer.open(target.pathname + target.search + target.hash, { forceReload: true });
      return true;
    });
  }
  window.ManagiraDrawerLinks = { open: open };
  window.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var el = event.target && event.target.closest ? event.target.closest("[data-drawer]") : null;
    if (!el || el.target === "_blank" || el.hasAttribute("download")) return;
    var href = el.getAttribute("data-drawer-url") || el.getAttribute("href");
    if (!href || href === "#") return;
    var url;
    try { url = new URL(href, window.location.href); } catch (err) { return; }
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    event.stopPropagation();
    var spec = {
      title: el.getAttribute("data-drawer"),
      sub: el.getAttribute("data-drawer-sub") || "",
      after: el.getAttribute("data-drawer-after") || "reload",
      opener: window,
    };
    // Inside a workspace panel: the drawer opens in the window around it, under the app header.
    var host = window;
    try { if (window.top !== window && window.top.ManagiraDrawerLinks) host = window.top; } catch (err) { host = window; }
    host.ManagiraDrawerLinks.open(url.pathname + url.search + url.hash, spec).catch(function () { window.location.href = href; });
  }, true);
})();

// A person's card (data-person="student:ID", "staff:ID", "guardian:ID") in a page inside a workspace panel
// has no header script of its own: it opens in the window around it, under the app header
// (public/js/headerMenu.js ManagiraPersonCard), like a drawer link.
(function () {
  if (window.top === window) return;
  window.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var el = event.target && event.target.closest ? event.target.closest("[data-person]") : null;
    if (!el || el.target === "_blank") return;
    var card;
    try { card = window.top.ManagiraPersonCard; } catch (err) { card = null; }
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();
    var name = String((el.querySelector && el.querySelector(".sr-title, .teacher-name") || el).textContent || "").replace(/\s+/g, " ").trim();
    card.open(el.getAttribute("data-person"), name).catch(function () { window.location.href = el.getAttribute("href") || "#"; });
  }, true);
})();
