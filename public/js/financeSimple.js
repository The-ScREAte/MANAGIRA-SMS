/* The simpler Finance's shared helpers (views/account/finance/*.ejs). Each page's own script uses
   window.FS:
     FS.money(n)              the school's currency ("$1,250.00")
     FS.esc(text)             text made safe for innerHTML (names, titles: prefer textContent)
     FS.post(url, body)       POST JSON, resolves { success, message, ... } (never throws)
     FS.get(url)              GET JSON, same
     FS.toast(text, ok)       a short message at the bottom
     FS.open(id) / FS.close() a side panel (.fs-drawer) and its backdrop; Escape and [data-fs-close] close it
     FS.pager(mount, key, total, onChange)  the shared page bar (public/js/listPager.js)
     FS.goTo(href) / <a href="...?section=bills&new=1" data-fs-go>  another Finance page, through the hub's menu
   Privacy: mark amounts with data-fs-money; they show as *** until the eye in the page header
   (views/account/finance/_head.ejs, `showEye: false` to leave it out) shows them; remembered per school on this device.
   Side panels: <aside class="fs-drawer" id="..." hidden role="dialog" aria-modal="true" aria-labelledby="...">
   with <header>, <div class="fs-body"> and <footer>. */
(function () {
  'use strict';
  var root = document.querySelector('.fs');
  var currency = (root && root.getAttribute('data-currency')) || 'USD';
  var nf;
  try { nf = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency }); } catch (_) { nf = null; }
  var scrim = null, opened = null, lastFocus = null, toastTimer = null;

  function money(n) { var v = Number(n) || 0; return nf ? nf.format(v) : currency + ' ' + v.toFixed(2); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function json(promise) {
    return promise.then(function (r) {
      return r.json().catch(function () { return { success: r.ok }; }).then(function (data) {
        if (!r.ok && data && data.success === undefined) data.success = false;
        if (r.status === 401 && data) data.message = data.message || 'You were signed out. Sign in again.';
        return data || { success: r.ok };
      });
    }).catch(function () { return { success: false, message: 'That didn’t go through. Check your connection and try again.' }; });
  }
  function post(url, body) {
    return json(fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) }));
  }
  function get(url) { return json(fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })); }
  function toast(text, ok) {
    var el = document.getElementById('fsToast');
    if (!el) return;
    el.textContent = text;
    el.className = 'fs-toast' + (ok === false ? ' is-bad' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 4200);
  }
  function close() {
    if (!opened) return;
    opened.hidden = true;
    opened.dispatchEvent(new CustomEvent('fs:closed', { bubbles: true }));
    opened = null;
    if (scrim) scrim.hidden = true;
    document.documentElement.classList.remove('fs-panel-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function open(id) {
    var panel = document.getElementById(id);
    if (!panel) return null;
    if (opened && opened !== panel) { opened.hidden = true; }
    if (!scrim) {
      scrim = document.createElement('div');
      scrim.className = 'fs-scrim';
      scrim.hidden = true;
      scrim.addEventListener('click', close);
      document.body.appendChild(scrim);
    }
    lastFocus = document.activeElement;
    opened = panel;
    panel.hidden = false;
    scrim.hidden = false;
    document.documentElement.classList.add('fs-panel-open');
    // The first field a person types in (document order would pick the close button, which comes first).
    var first = panel.querySelector('[autofocus]:not([hidden]):not([disabled])') || panel.querySelector('.fs-body input:not([type="hidden"]):not([disabled]):not([readonly]), .fs-body select, .fs-body textarea') || panel.querySelector('.fs-x');
    if (first) setTimeout(function () { try { first.focus({ preventScroll: true }); } catch (_) { first.focus(); } }, 60);
    panel.dispatchEvent(new CustomEvent('fs:opened', { bubbles: true }));
    return panel;
  }
  function pager(mount, key, total, onChange) {
    if (!mount || !window.ManagiraPager) return null;
    var p = window.ManagiraPager.create({ mount: mount, key: key, total: total, onChange: onChange });
    if (p && onChange) onChange(p.state);
    return p;
  }
  // Another Finance page, with something to open there (?section=bills&new=1, ?section=payments&record=7).
  // Inside the Finance hub the hub's own panel for that page opens (its menu item lit), at that address.
  function goTo(href) {
    var url = new URL(href, location.href);
    var section = url.searchParams.get('section');
    var hub = null;
    try { hub = window.parent !== window ? window.parent.document : null; } catch (_) { hub = null; }
    var link = hub && section ? hub.querySelector('.nav-link[data-section="' + section + '"]') : null;
    if (!link) { location.href = url.pathname + url.search + url.hash; return; }
    url.searchParams.set('embed', 'workspace');
    var panel = hub.getElementById(section);
    var frame = panel && panel.querySelector('iframe');
    if (frame) frame.src = url.pathname + url.search + url.hash;
    else link.setAttribute('data-embed-url', url.pathname + url.search + url.hash);
    link.click();
  }
  document.addEventListener('click', function (e) {
    var go = e.target.closest && e.target.closest('a[data-fs-go]');
    if (go && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); goTo(go.getAttribute('href')); return; }
    if (e.target.closest && e.target.closest('[data-fs-close]')) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && opened) close(); });
  // Tab stays inside an open panel (it is a dialog), instead of wandering into the page behind it.
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab' || !opened || document.querySelector('.dlg-overlay:not([hidden])')) return;
    var items = Array.prototype.filter.call(opened.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'), function (n) {
      return !n.disabled && n.type !== 'hidden' && n.tabIndex >= 0 && n.getClientRects().length > 0;
    });
    if (!items.length) return;
    var firstEl = items[0], lastEl = items[items.length - 1];
    if (!opened.contains(document.activeElement)) { e.preventDefault(); firstEl.focus(); }
    else if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
    else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
  });

  // Privacy: blur every amount marked data-fs-money, remembered on this device for this school.
  var privacyKey = 'fs-private:' + ((root && root.getAttribute('data-school')) || '');
  function setPrivate(on) {
    if (root) root.classList.toggle('fs-private', on);
    document.querySelectorAll('.fs-drawer').forEach(function (d) { d.classList.toggle('fs-private', on); });
    document.querySelectorAll('[data-fs-eye]').forEach(function (b) {
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', on ? 'Show amounts' : 'Hide amounts');
      b.title = on ? 'Show amounts' : 'Hide amounts';
    });
    try { localStorage.setItem(privacyKey, on ? '1' : '0'); } catch (_) { /* not remembered */ }
  }
  // Hidden until someone chooses to show them (and that choice is remembered on this device).
  var startPrivate = true;
  try { startPrivate = localStorage.getItem(privacyKey) !== '0'; } catch (_) { startPrivate = true; }
  setPrivate(startPrivate);
  document.addEventListener('click', function (e) {
    var eye = e.target.closest && e.target.closest('[data-fs-eye]');
    if (eye) setPrivate(!(root && root.classList.contains('fs-private')));
  });
  document.addEventListener('fs:opened', function (e) { if (e.target && root) e.target.classList.toggle('fs-private', root.classList.contains('fs-private')); });

  window.FS = { money: money, esc: esc, post: post, get: get, toast: toast, open: open, close: close, pager: pager, goTo: goTo, currency: currency };
})();
