/* Quiet links: no address bubble in the bottom corner while the mouse rests on a link.
 *
 * Browsers draw that bubble for any element with an href, and no page style can hide it; it covered
 * menu items and the setup-steps tab. So while a mouse pointer is over a link, its href is kept in
 * data-mg-href instead, and it is put back the moment anything needs it:
 *   - pressing a button on it (mousedown, captured on window, so it runs before every other
 *     handler: the page-switcher, Ctrl/Cmd-click, middle-click and dragging all see the real link);
 *   - right-clicking it (contextmenu), so "Copy link address" and "Open in new tab" work;
 *   - focusing it from the keyboard, so keyboard and screen-reader users lose nothing;
 *   - the pointer leaving it.
 * Scripts that read a link on hover (preloading) run first: this listens on window, the last stop
 * of the event. Touch and pen pointers are left alone (they show no bubble). Loaded once per page.
 */
(function () {
  if (window.__mgQuietLinks) return;
  window.__mgQuietLinks = true;

  var hidden = null; // the one link whose href is currently held back
  var over = null;   // the link the mouse is resting on
  var cursor = "";

  function hide(link) {
    if (!link || link === hidden || !link.isConnected || !link.hasAttribute("href")) return;
    restore();
    hidden = link;
    cursor = link.style.cursor;
    link.setAttribute("data-mg-href", link.getAttribute("href"));
    link.removeAttribute("href");
    link.style.cursor = "pointer"; // a link without an href would show the text cursor
  }

  function restore() {
    if (!hidden) return;
    var link = hidden;
    hidden = null;
    var href = link.getAttribute("data-mg-href");
    link.removeAttribute("data-mg-href");
    if (href !== null && !link.hasAttribute("href")) link.setAttribute("href", href);
    link.style.cursor = cursor;
  }

  function linkOf(target) {
    var link = target && target.closest ? target.closest("a[href]") : null;
    if (!link || link.isContentEditable) return null;
    var href = link.getAttribute("href");
    // In-page actions ("#", "javascript:") show no useful address either, but leave anything odd alone.
    return href ? link : null;
  }

  window.addEventListener("pointerover", function (e) {
    if (e.pointerType && e.pointerType !== "mouse") return;
    var link = linkOf(e.target) || (hidden && hidden.contains(e.target) ? hidden : null);
    over = link;
    // Never while a button is held: the click that follows must find the real link.
    if (link && !e.buttons) hide(link);
  });

  window.addEventListener("pointerout", function (e) {
    var to = e.relatedTarget;
    if (over && to && over.contains(to)) return;
    over = null;
    restore();
  });

  // After a click, a link the mouse still rests on goes quiet again (a menu item stays under it).
  window.addEventListener("click", function () {
    setTimeout(function () { if (over && over.matches(":hover")) hide(over); }, 0);
  });

  // Anything that uses the link gets the real one, before any other handler runs.
  ["mousedown", "pointerdown", "contextmenu", "dragstart", "auxclick"].forEach(function (type) {
    window.addEventListener(type, restore, true);
  });
  window.addEventListener("focusin", function (e) {
    if (hidden && hidden.contains(e.target)) restore();
  }, true);
  window.addEventListener("keydown", restore, true);
  window.addEventListener("blur", restore);
  window.addEventListener("pagehide", restore);
})();
