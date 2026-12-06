// Transportation hub (views/transportation/manage.ejs): the menu card, the six places and their tabs, the Add menus,
// the search and page bar of each list, and the offset of the side panels under the app header.
// Other scripts hear about it through two events on document: "tx:pane" ({ pane }) and "tx:tab" ({ place, tab }).
(function () {
  'use strict';
  var root = document.querySelector('.tx-hub');
  if (!root || root.dataset.bound === '1') return;
  root.dataset.bound = '1';

  var panes = Array.prototype.slice.call(document.querySelectorAll('.hub-section[data-pane-id]'));
  var links = Array.prototype.slice.call(document.querySelectorAll('.hub-nav .nav-link[data-pane]'));
  var nav = document.getElementById('hub-nav');
  var toggle = document.getElementById('hub-nav-toggle');
  var overlay = document.getElementById('hub-nav-overlay');
  var layout = document.getElementById('hub-layout');
  var collapse = document.getElementById('hub-nav-collapse-toggle');
  var closeBtn = document.getElementById('hub-nav-close');

  function fire(name, detail) { document.dispatchEvent(new CustomEvent(name, { detail: detail })); }
  function paneEl(id) { return panes.filter(function (p) { return p.dataset.paneId === id; })[0] || null; }

  /* ---------- the menu on a phone, and the rail on a desktop ---------- */
  function setNavOpen(open) {
    if (!nav || !toggle) return;
    nav.classList.toggle('open', open);
    if (overlay) overlay.classList.toggle('show', open && window.innerWidth > 900);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }
  if (toggle) toggle.addEventListener('click', function (event) { event.stopPropagation(); setNavOpen(!nav.classList.contains('open')); });
  if (closeBtn) closeBtn.addEventListener('click', function () { setNavOpen(false); });
  if (overlay) overlay.addEventListener('click', function () { setNavOpen(false); });
  var KEY = 'managira-hub-nav-collapsed';
  if (collapse && nav && layout) {
    var setCollapsed = function (on) {
      nav.classList.toggle('is-collapsed', on);
      layout.classList.toggle('is-nav-collapsed', on);
      collapse.setAttribute('aria-expanded', on ? 'false' : 'true');
      collapse.setAttribute('title', on ? 'Expand sidebar' : 'Collapse sidebar');
    };
    var stored = false;
    try { stored = localStorage.getItem(KEY) === '1'; } catch (e) { /* not remembered */ }
    setCollapsed(stored);
    collapse.addEventListener('click', function () {
      var on = !nav.classList.contains('is-collapsed');
      setCollapsed(on);
      try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* not remembered */ }
    });
  }

  /* ---------- places and tabs ---------- */
  var activeLink = links.filter(function (l) { return l.classList.contains('active'); })[0] || links[0];
  var current = { pane: activeLink ? activeLink.dataset.pane : 'overview' };

  function writeAddress() {
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('section', current.pane);
      var el = paneEl(current.pane);
      var host = el && el.querySelector('[data-tx-place]');
      if (host && host.dataset.txTab) url.searchParams.set('tab', host.dataset.txTab); else url.searchParams.delete('tab');
      url.searchParams.delete('embed');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch (e) { /* the address stays as it was */ }
  }

  function showTab(place, tab, quiet) {
    var el = paneEl(place);
    var host = el && el.querySelector('[data-tx-place]');
    if (!host) return;
    var buttons = Array.prototype.slice.call(host.querySelectorAll('[data-tx-tab]'));
    if (!buttons.some(function (b) { return b.dataset.txTab === tab; })) tab = buttons[0] && buttons[0].dataset.txTab;
    if (!tab) return;
    host.dataset.txTab = tab;
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.txTab === tab ? 'true' : 'false'); });
    Array.prototype.slice.call(host.querySelectorAll('[data-tx-view]')).forEach(function (v) { v.hidden = v.dataset.txView !== tab; });
    // The page's one main button is the Add button of the tab being shown.
    Array.prototype.slice.call(host.querySelectorAll('[data-tx-add]')).forEach(function (b) { b.hidden = b.dataset.txAdd !== tab; });
    if (!quiet) { writeAddress(); fire('tx:tab', { place: place, tab: tab }); }
  }

  function open(pane, tab, quiet) {
    var el = paneEl(pane);
    if (!el) { pane = 'overview'; el = paneEl(pane); if (!el) return; }
    current.pane = pane;
    links.forEach(function (l) {
      var on = l.dataset.pane === pane;
      l.classList.toggle('active', on);
      if (on) l.setAttribute('aria-current', 'page'); else l.removeAttribute('aria-current');
    });
    panes.forEach(function (p) { p.classList.toggle('active', p === el); });
    var host = el.querySelector('[data-tx-place]');
    if (host) showTab(pane, tab || host.dataset.txTab, true);
    if (window.innerWidth <= 900) setNavOpen(false);
    if (!quiet) writeAddress();
    fire('tx:pane', { pane: pane });
    if (host) fire('tx:tab', { place: pane, tab: host.dataset.txTab });
  }

  links.forEach(function (link) {
    link.addEventListener('click', function (event) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1) return;
      event.preventDefault();
      open(link.dataset.pane);
    });
  });
  document.addEventListener('click', function (event) {
    var tabBtn = event.target.closest('[data-tx-tab]');
    if (tabBtn) {
      var host = tabBtn.closest('[data-tx-place]');
      if (host) showTab(host.dataset.txPlace, tabBtn.dataset.txTab);
      return;
    }
    // A tile or a menu item that goes to another place (and may open its Add form there).
    var go = event.target.closest('[data-go-pane]');
    if (go) {
      var menu = go.closest('[data-tx-menu]');
      if (menu) closeMenus();
      open(go.dataset.goPane, go.dataset.goTab);
      if (go.dataset.clickId) {
        window.setTimeout(function () { var target = document.getElementById(go.dataset.clickId); if (target) target.click(); }, 80);
      }
    }
  });

  /* ---------- small menus: + Add, and the three dots ---------- */
  function closeMenus(except) {
    Array.prototype.slice.call(document.querySelectorAll('[data-tx-menu]')).forEach(function (m) {
      if (m === except) return;
      var list = m.querySelector('.tx-menu-list');
      var btn = m.querySelector('[aria-haspopup]');
      if (list) list.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-tx-menu] > [aria-haspopup]');
    if (btn) {
      var menu = btn.parentElement;
      var list = menu.querySelector('.tx-menu-list');
      var show = list.hidden;
      closeMenus(menu);
      list.hidden = !show;
      btn.setAttribute('aria-expanded', show ? 'true' : 'false');
      if (show) { var first = list.querySelector('button'); if (first) first.focus(); }
      return;
    }
    if (!event.target.closest('[data-tx-menu]')) closeMenus();
    else if (event.target.closest('.tx-menu-list button')) closeMenus();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeMenus();
  });

  /* ---------- lists: search and the page bar ---------- */
  function bindList(list) {
    var rows = Array.prototype.slice.call(list.querySelectorAll('tbody tr'));
    var find = list.querySelector('[data-tx-find]');
    var empty = list.querySelector('[data-tx-empty]');
    var box = list.querySelector('.fs-tablebox');
    var host = list.querySelector('[data-tx-pager]');
    var emptyHtml = empty ? empty.innerHTML : '';
    var matches = rows;
    var pager = null;
    function draw(state) {
      var size = state ? state.size : rows.length;
      var from = state ? (state.page - 1) * size : 0;
      rows.forEach(function (row) { row.classList.add('tx-row-hidden'); });
      matches.slice(from, from + size).forEach(function (row) { row.classList.remove('tx-row-hidden'); });
    }
    function apply() {
      var q = find ? find.value.trim().toLowerCase() : '';
      matches = rows.filter(function (row) { return !q || (row.dataset.find || '').indexOf(q) >= 0; });
      if (box) box.hidden = !matches.length;
      if (empty) {
        empty.hidden = Boolean(matches.length);
        empty.innerHTML = rows.length ? '<b>Nothing matches</b>Try another word.' : emptyHtml;
      }
      if (pager) pager.setTotal(matches.length); else draw(null);
    }
    rows.forEach(function (row) {
      if (row.hasAttribute('data-open')) row.tabIndex = 0;
    });
    list.addEventListener('click', function (event) {
      var row = event.target.closest('tr[data-open]');
      if (!row || event.target.closest('button, a, input, select, label')) return;
      var edit = row.querySelector('[data-action^="edit-"]');
      if (edit) edit.click();
    });
    list.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || !event.target.matches('tr[data-open]')) return;
      var edit = event.target.querySelector('[data-action^="edit-"]');
      if (edit) { event.preventDefault(); edit.click(); }
    });
    if (find) find.addEventListener('input', apply);
    if (host && window.ManagiraPager) {
      pager = window.ManagiraPager.create({ mount: host, key: 'transport-' + (list.dataset.txKey || 'list'), total: rows.length, onChange: draw });
      pager.refresh();
    }
    apply();
  }
  Array.prototype.slice.call(document.querySelectorAll('[data-tx-list]')).forEach(bindList);

  /* ---------- side panels start under the app header ---------- */
  function measureHeader() {
    var header = document.getElementById('top-header');
    var h = header ? Math.round(header.getBoundingClientRect().bottom) : 0;
    if (h > 0) document.documentElement.style.setProperty('--tx-head', h + 'px');
  }
  measureHeader();
  window.addEventListener('resize', measureHeader);
  window.addEventListener('load', measureHeader);

  window.TxHub = { open: open, showTab: showTab, current: function () { return current.pane; } };

  // Show the place the address names (set by the server too), with its Add button for the tab showing.
  Array.prototype.slice.call(document.querySelectorAll('[data-tx-place]')).forEach(function (host) {
    showTab(host.dataset.txPlace, host.dataset.txTab, true);
  });
  fire('tx:pane', { pane: current.pane });
  var startHost = (paneEl(current.pane) || document.body).querySelector('[data-tx-place]');
  if (startHost) fire('tx:tab', { place: current.pane, tab: startHost.dataset.txTab });
})();
