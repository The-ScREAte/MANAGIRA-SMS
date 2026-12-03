// Management › Parents & guardians. The page carries the first page of the list; searching, filtering and paging ask
// /common/guardians/list.json, and a parent's panel (details, all their children) asks person.json when it opens.
// Names, emails and phone numbers are only ever put in with textContent.
(function () {
  'use strict';
  var bootEl = document.getElementById('glBoot');
  if (!bootEl) return;
  var boot = {};
  try { boot = JSON.parse(bootEl.textContent) || {}; } catch (e) { boot = {}; }
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  var tbody = $('glBody'), wrap = $('glWrap'), statusLine = $('glStatus'), empty = $('glEmpty');
  var COLS = 5;
  var CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  var DOTS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>';

  /* ---- rows ---- */
  function initials(r) { var f = (r.first || '').charAt(0), l = (r.last || '').charAt(0); return (f + l).toUpperCase() || String(r.name || '?').charAt(0).toUpperCase() || '?'; }
  function pill(status) {
    var cls = status === 'Active' ? 'ws-pill--green' : status === 'Setup pending' ? 'ws-pill--amber' : '';
    return h('span', 'ws-pill ' + cls, status);
  }
  function avatar(r, cls, size) {
    if (r.photo) {
      var img = h('img', cls); img.alt = ''; img.loading = 'lazy'; img.width = size; img.height = size; img.src = r.photo;
      img.addEventListener('error', function () { img.replaceWith(h('span', cls, initials(r))); });
      return img;
    }
    return h('span', cls, initials(r));
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function kidsButton(r) {
    var b = h('button', 'gl-tog'); b.type = 'button';
    if (!r.count) { b.disabled = true; b.appendChild(h('span', 'gl-tog__label', 'No children')); return b; }
    b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'glx-' + r.key.replace(':', '-'));
    b.appendChild(h('span', 'gl-tog__label', plural(r.count, 'child', 'children')));
    var chev = h('span', 'gl-tog__chev'); chev.setAttribute('aria-hidden', 'true'); chev.innerHTML = CHEV; b.appendChild(chev);
    return b;
  }
  function rowEls(r) {
    var tr = h('tr', 'gl-row'); tr.tabIndex = 0; tr.setAttribute('data-key', r.key);
    var who = h('td', 'gl-c-name'), box = h('div', 'gl-who');
    box.appendChild(avatar(r, 'gl-avatar', 36));
    var id = h('div', 'gl-id');
    id.appendChild(h('span', 'gl-name', r.name || 'Unnamed'));
    var contact = r.email || r.phone || '';
    var em = h('span', 'gl-email', contact); em.title = contact; id.appendChild(em);
    box.appendChild(id); who.appendChild(box); tr.appendChild(who);
    var kids = h('td', 'gl-c-kids'); kids.appendChild(kidsButton(r)); tr.appendChild(kids);
    var st = h('td', 'gl-c-status'); st.appendChild(pill(r.status)); tr.appendChild(st);
    var last = h('td', 'gl-c-last'); last.appendChild(h('span', 'gl-small', r.when)); tr.appendChild(last);
    var m = h('td', 'gl-menu-cell');
    var b = h('button', 'gl-dots'); b.type = 'button'; b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', 'Actions for ' + (r.name || 'this parent'));
    b.innerHTML = DOTS; m.appendChild(b); tr.appendChild(m);
    var ex = h('tr', 'gl-expand'); ex.setAttribute('data-for', r.key);
    var xc = h('td'); xc.colSpan = COLS; xc.id = 'glx-' + r.key.replace(':', '-'); xc.setAttribute('aria-live', 'polite');
    var x = h('div', 'gl-x'), xin = h('div', 'gl-x__in'), pad = h('div', 'gl-x__pad');
    xin.appendChild(pad); x.appendChild(xin); xc.appendChild(x); ex.appendChild(xc);
    return [tr, ex];
  }
  function skeleton(n) {
    tbody.textContent = '';
    for (var i = 0; i < n; i++) {
      var tr = h('tr', 'gl-skel');
      for (var c = 0; c < COLS; c++) { var cell = h('td'); cell.appendChild(h('span')); tr.appendChild(cell); }
      tbody.appendChild(tr);
    }
  }

  /* ---- state, requests ---- */
  var F = ['glQ', 'glStatusSel', 'glClass', 'glKids', 'glAfter', 'glBefore', 'glNever'];
  var current = { rows: boot.first.rows, total: boot.first.total, pool: boot.first.pool };
  var expand = null, details = {};
  var pager = null, seq = 0, controller = null, openKey = null, opener = null, dirty = false, currentPerson = null;
  function params(extra) {
    var p = new URLSearchParams();
    var map = { glQ: 'q', glStatusSel: 'status', glClass: 'classId', glKids: 'kids', glAfter: 'after', glBefore: 'before' };
    Object.keys(map).forEach(function (id) { var el = $(id); if (el && el.value) p.set(map[id], el.value.trim()); });
    if ($('glNever') && $('glNever').checked) p.set('never', '1');
    Object.keys(extra || {}).forEach(function (k) { p.set(k, extra[k]); });
    return p;
  }
  function activeCount() {
    return F.filter(function (id) { var el = $(id); return el && id !== 'glQ' && (el.type === 'checkbox' ? el.checked : el.value); }).length;
  }
  function draw(data) {
    current = data;
    tbody.textContent = '';
    var frag = document.createDocumentFragment();
    expand = null;
    data.rows.forEach(function (r) { var els = rowEls(r); frag.appendChild(els[0]); frag.appendChild(els[1]); });
    tbody.appendChild(frag);
    wrap.setAttribute('aria-busy', 'false');
    var none = !data.total;
    empty.hidden = !none; $('glTable').hidden = none;
    statusLine.textContent = 'Showing ' + data.total.toLocaleString('en-US') + ' of ' + data.pool.toLocaleString('en-US') + ' parents';
    var n = activeCount();
    ['glCount', 'glCountF'].forEach(function (id) { var c = $(id); c.hidden = !n; c.textContent = n; });
    $('glClear').hidden = !n && !$('glQ').value;
    var sel = openKey && tbody.querySelector('tr.gl-row[data-key="' + openKey + '"]'); if (sel) sel.classList.add('is-selected');
  }
  function load(page, keepRows) {
    var size = pager ? pager.state.size : 20;
    var mine = ++seq;
    if (controller) controller.abort();
    controller = window.AbortController ? new AbortController() : null;
    wrap.setAttribute('aria-busy', 'true');
    var slow = setTimeout(function () { if (mine === seq && !keepRows) skeleton(Math.min(size, 6)); }, 180);
    fetch('/common/guardians/list.json?' + params({ limit: size, offset: (page - 1) * size }).toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal: controller ? controller.signal : undefined })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { window.location.reload(); throw new Error('signed-out'); }
        return res.json();
      })
      .then(function (data) {
        clearTimeout(slow);
        if (mine !== seq) return;
        if (!data.success) throw new Error(data.message || 'failed');
        draw(data); pager.show(data.total, page);
      })
      .catch(function (err) {
        clearTimeout(slow);
        if (err && (err.name === 'AbortError' || err.message === 'signed-out')) return;
        if (mine !== seq) return;
        wrap.setAttribute('aria-busy', 'false'); tbody.textContent = '';
        statusLine.textContent = 'Couldn\'t load the list. Try again.';
      });
  }
  if (!$('glForm')) return; // a school with no parents yet shows only its empty note
  pager = ManagiraPager.create({ mount: $('glPager'), key: 'guardians', total: current.total, onChange: function (s) { load(s.page); } });
  draw(boot.first);
  pager.show(boot.first.total, 1);
  if (pager.state.size !== boot.first.limit) load(1, true);

  /* ---- filters ---- */
  var timer = null;
  function reload() { clearTimeout(timer); pager.state.page = 1; load(1); }
  $('glForm').addEventListener('submit', function (e) { e.preventDefault(); reload(); });
  $('glQ').addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(reload, 250); });
  F.slice(1).forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', reload); });
  $('glClear').addEventListener('click', function () {
    F.forEach(function (id) { var el = $(id); if (el.type === 'checkbox') el.checked = false; else el.value = ''; });
    reload(); $('glQ').focus();
  });
  var fBtn = $('glFiltersBtn');
  fBtn.addEventListener('click', function () { var open = $('glForm').classList.toggle('is-filters-open'); fBtn.setAttribute('aria-expanded', String(open)); });
  var moreBtn = $('glMoreBtn');
  moreBtn.addEventListener('click', function () { var open = $('glMore').classList.toggle('is-open'); moreBtn.setAttribute('aria-expanded', String(open)); });

  /* ---- row menu ---- */
  var menu = null, menuBtn = null;
  function closeMenu(focus) { if (menu) { menu.remove(); menu = null; } if (menuBtn) { menuBtn.setAttribute('aria-expanded', 'false'); if (focus) menuBtn.focus(); menuBtn = null; } }
  function openMenu(btn, r) {
    closeMenu();
    menuBtn = btn; btn.setAttribute('aria-expanded', 'true');
    menu = h('div', 'gl-pop'); menu.setAttribute('role', 'menu');
    function item(label, fn) { var b = h('button', '', label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', function () { closeMenu(); fn(); }); menu.appendChild(b); }
    item('View details', function () { openPanel(r.key, 'view'); });
    item('Edit', function () { openPanel(r.key, 'edit'); });
    item('Photo & children', function () { openPanel(r.key, 'profile'); });
    btn.parentNode.appendChild(menu);
    var first = menu.querySelector('button'); if (first) first.focus();
  }
  document.addEventListener('click', function (e) { if (menu && !e.target.closest('.gl-pop') && !e.target.closest('.gl-dots')) closeMenu(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && menu) { closeMenu(true); e.stopPropagation(); return; }
    if (e.key === 'Escape' && expand && !$('uxPanel').classList.contains('is-open') && !e.defaultPrevented) { closeExpand(true); return; }
    if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('button')), i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); e.preventDefault();
    }
  }, true);
  tbody.addEventListener('click', function (e) {
    var dots = e.target.closest('.gl-dots'), tog = e.target.closest('.gl-tog'), tr = e.target.closest('tr.gl-row');
    if (tog && tr) { toggleExpand(tr.getAttribute('data-key')); return; }
    if (!tr) return;
    var r = current.rows.find(function (x) { return x.key === tr.getAttribute('data-key'); });
    if (!r) return;
    if (dots) { if (menuBtn === dots) closeMenu(); else openMenu(dots, r); return; }
    if (e.target.closest('.gl-pop')) return;
    openPanel(r.key, 'view');
  });
  tbody.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.gl-row')) { e.preventDefault(); openPanel(e.target.getAttribute('data-key'), 'view'); }
  });

  /* ---- Children under a row: one parent at a time ---- */
  function rowOfKey(k) { return tbody.querySelector('tr.gl-row[data-key="' + k + '"]'); }
  function expOfKey(k) { return tbody.querySelector('tr.gl-expand[data-for="' + k + '"]'); }
  function closeExpand(focus) {
    if (!expand) return;
    var row = rowOfKey(expand), ex = expOfKey(expand);
    expand = null;
    if (row) { row.classList.remove('has-open'); var b = row.querySelector('.gl-tog'); if (b) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('is-active'); if (focus) b.focus(); } }
    if (ex) ex.classList.remove('is-open');
  }
  function kidChips(into, person) {
    into.textContent = '';
    into.appendChild(h('span', 'gl-x__title', 'Children'));
    var chips = h('div', 'gl-chips');
    person.children.forEach(function (c) {
      var b = h('button', 'gl-chip'); b.type = 'button'; b.setAttribute('data-child', c.id); b.title = 'Open ' + c.name;
      b.appendChild(h('strong', '', c.name));
      var meta = (c.className || 'No class') + (c.relationship ? ' · ' + c.relationship : '') + (c.archived ? ' · Graduated or left' : '');
      b.appendChild(h('span', '', meta));
      b.addEventListener('click', function () { opener = b; currentPerson = person; openKey = person.key; show(); showPage(person, '/common/studentDetails?studentId=' + encodeURIComponent(c.id) + '&embed=workspace'); });
      chips.appendChild(b);
    });
    if (!person.children.length) chips.appendChild(h('span', 'gl-none', 'None'));
    into.appendChild(chips);
  }
  function toggleExpand(key) {
    if (expand === key) { closeExpand(true); return; }
    closeExpand(false);
    var row = rowOfKey(key), ex = expOfKey(key);
    if (!row || !ex) return;
    expand = key;
    row.classList.add('has-open'); ex.classList.add('is-open');
    var b = row.querySelector('.gl-tog'); b.setAttribute('aria-expanded', 'true'); b.classList.add('is-active');
    var pad = ex.querySelector('.gl-x__pad');
    var r = current.rows.find(function (x) { return x.key === key; });
    // The row already carries the first few children; the rest come with the details.
    if (r && r.count <= r.children.length) { kidChips(pad, { key: key, id: r.id, source: r.source, name: r.name, first: r.first, last: r.last, children: r.children }); return; }
    pad.textContent = ''; pad.appendChild(h('span', 'gl-none', 'Loading…'));
    fetchPerson(key).then(function (p) { if (expand === key) kidChips(pad, p); })
      .catch(function () { if (expand === key) { pad.textContent = ''; pad.appendChild(h('span', 'gl-none', 'Couldn\'t load. Tap again to retry.')); } });
  }
  function fetchPerson(key) {
    if (details[key]) return Promise.resolve(details[key]);
    return fetch('/common/guardians/person.json?key=' + encodeURIComponent(key), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (res) { return res.json(); })
      .then(function (d) { if (!d.success) throw new Error(); details[key] = d.person; return d.person; });
  }

  /* ---- Side panel: details, Edit (contact card), Photo & children and a child's page ---- */
  var panel = $('uxPanel');
  function setMode(editing) {
    panel.classList.toggle('is-editing', editing);
    $('uxPanelBody').hidden = editing;
    $('uxPanelEdit').hidden = !editing;
    $('uxBack').hidden = !editing;
    $('uxPanelTitle').textContent = editing ? 'Edit parent / guardian' : 'Parent / guardian';
  }
  function kv(label, value) { if (!value) return null; var d = h('div', 'ux-kv'); d.appendChild(h('span', '', label)); d.appendChild(h('strong', '', value)); return d; }
  function section(title, count) { var s = h('section', 'ux-sec'); var t = h('h3', '', title); if (count != null) { t.appendChild(document.createTextNode(' ')); t.appendChild(h('span', 'ux-count', String(count))); } s.appendChild(t); return s; }
  function render(p) {
    var body = $('uxPanelBody'); body.textContent = '';
    var who = h('div', 'ux-who'); who.appendChild(avatar(p, 'ux-avatar', 52));
    var t = h('div'); t.appendChild(h('div', 'ux-who__name', p.name || 'Unnamed'));
    t.appendChild(pill(p.status === 'Active' ? 'Active' : p.status)); who.appendChild(t); body.appendChild(who);
    var contact = section('Contact');
    [['Email', p.email], ['Phone', p.phone], ['Address', p.address], ['Hometown', p.hometown]].forEach(function (x) { var n = kv(x[0], x[1]); if (n) contact.appendChild(n); });
    if (!p.email && !p.phone && !p.address) contact.appendChild(h('p', 'ux-muted', 'None'));
    body.appendChild(contact);
    var kids = section('Children', p.children.length);
    p.children.forEach(function (c) {
      var b = h('button', 'gx-kid'); b.type = 'button'; b.title = 'Open ' + c.name;
      b.appendChild(h('strong', '', c.name));
      var sp = h('span', '', (c.className || 'No class') + (c.relationship ? ' · ' + c.relationship : ''));
      if (c.archived) { sp.appendChild(document.createTextNode(' · ')); sp.appendChild(h('b', 'gx-archived', 'Graduated or left')); }
      b.appendChild(sp);
      b.addEventListener('click', function () { showPage(p, '/common/studentDetails?studentId=' + encodeURIComponent(c.id) + '&embed=workspace'); });
      kids.appendChild(b);
    });
    if (!p.children.length) kids.appendChild(h('p', 'ux-muted', 'None'));
    body.appendChild(kids);
    var portal = section('Parent portal');
    [['Status', p.status], ['Sign-in email', p.loginEmail], ['Sign-in phone', p.loginPhone], ['Last sign-in', p.when]].forEach(function (x) { var n = kv(x[0], x[1]); if (n) portal.appendChild(n); });
    body.appendChild(portal);
    var actions = h('div', 'ux-actions');
    if (p.source === 'profile' || p.loginEmail || p.email) {
      var inv = h('button', 'ws-btn', p.status === 'Active' ? 'Send reset' : 'Send setup'); inv.type = 'button';
      inv.addEventListener('click', function () { sendSetup(p, inv); }); actions.appendChild(inv);
    }
    var prof = h('button', 'ws-btn', 'Photo & children'); prof.type = 'button'; prof.addEventListener('click', function () { showProfile(p); }); actions.appendChild(prof);
    var edit = h('button', 'ws-btn ws-btn--primary', 'Edit'); edit.type = 'button'; edit.addEventListener('click', function () { showEdit(p); }); actions.appendChild(edit);
    body.appendChild(actions);
    body.appendChild(h('div', '')).id = 'uxNotice';
  }
  function notice(text, isError) { var n = $('uxNotice'); if (!n) return; n.textContent = ''; n.appendChild(h('p', 'ux-note' + (isError ? ' is-error' : ''), text)); }
  async function sendSetup(p, btn) {
    var to = p.loginEmail || p.email || 'this parent';
    if (!await window.appConfirm('Send a password ' + (p.status === 'Active' ? 'reset' : 'setup') + ' email to ' + to + '?')) return;
    btn.disabled = true;
    fetch('/common/guardianRequestPasswordReset', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ guardianId: p.id, source: p.source })
    }).then(function (r) { return r.json(); }).then(function (data) {
      btn.disabled = false;
      if (data && data.success) notice(data.message || 'Email sent.'); else notice((data && data.error) || 'Could not send the email.', true);
    }).catch(function () { btn.disabled = false; notice('Could not send the email.', true); });
  }
  var card = window.ManagiraContactCard ? window.ManagiraContactCard.create($('uxCardBox'), {
    onClose: function () { leaveEdit(); },
    onSaved: function () { dirty = true; }
  }) : null;
  function showEdit(p) {
    if (!card) { showProfile(p); return; }
    setMode(true); panel.classList.add('is-card');
    $('uxEditFrame').hidden = true; $('uxEditLoading').style.display = 'none'; $('uxCardBox').hidden = false;
    card.open({ keys: [p.key], guardianName: p.name });
  }
  function leaveEdit() {
    setMode(false); panel.classList.remove('is-card'); $('uxCardBox').hidden = true; $('uxEditFrame').removeAttribute('src');
    if (dirty) { dirty = false; details = {}; load(pager.state.page, true); if (currentPerson) reopen(currentPerson.key); }
  }
  function reopen(key) { delete details[key]; fetchPerson(key).then(function (p) { currentPerson = p; render(p); }).catch(function () {}); }
  // Photo & children: the full details page. A child opened from it (or from the list of children) shows in the same
  // panel; Back returns to the parent. Any other page opens on its own, so the panel never shows something half-working.
  var PAGES = { '/common/guardianDetails': 'Photo & children', '/common/studentDetails': 'Student' };
  function showProfile(p) { showPage(p, '/common/guardianDetails?guardianId=' + encodeURIComponent(p.id) + '&source=' + encodeURIComponent(p.source) + '&embed=workspace'); }
  function showPage(p, url) {
    var frame = $('uxEditFrame'), loading = $('uxEditLoading');
    setMode(true); panel.classList.remove('is-card'); $('uxCardBox').hidden = true;
    frame.hidden = false; frame.style.visibility = 'hidden'; loading.style.display = 'flex';
    frame.onload = function () {
      var path = null, href = '';
      try { path = frame.contentWindow.location.pathname; href = frame.contentWindow.location.href; } catch (err) { /* ignore */ }
      if (!path || path === 'blank') return;
      if (!PAGES[path]) {
        showProfile(p);
        try { window.top.location.href = href.replace(/([?&])embed=workspace(&|$)/, '$1').replace(/[?&]$/, ''); } catch (err) { window.open(href, '_blank'); }
        return;
      }
      $('uxPanelTitle').textContent = PAGES[path];
      frame.dataset.child = path === '/common/studentDetails' ? '1' : '';
      loading.style.display = 'none'; frame.style.visibility = 'visible';
    };
    frame.src = url;
  }
  function show() { $('uxBackdrop').hidden = false; panel.classList.add('is-open'); panel.setAttribute('aria-hidden', 'false'); }
  function openPanel(key, mode) {
    opener = document.activeElement; openKey = key;
    tbody.querySelectorAll('tr.is-selected').forEach(function (r) { r.classList.remove('is-selected'); });
    var row = rowOfKey(key); if (row) row.classList.add('is-selected');
    setMode(false); show();
    var body = $('uxPanelBody'); body.textContent = ''; body.appendChild(h('p', 'ux-muted', 'Loading…'));
    fetchPerson(key).then(function (p) {
      if (openKey !== key) return;
      currentPerson = p;
      render(p);
      if (mode === 'edit') showEdit(p); else if (mode === 'profile') showProfile(p); else $('uxClose').focus();
    }).catch(function () { body.textContent = ''; body.appendChild(h('p', 'ux-alert', 'Couldn\'t open this parent. Try again.')); });
  }
  async function closePanel() {
    if (card && card.isOpen() && card.isDirty() && !await window.appConfirm('Discard the changes to this contact?')) return;
    panel.classList.remove('is-open', 'is-editing', 'is-card'); panel.setAttribute('aria-hidden', 'true');
    $('uxCardBox').hidden = true; $('uxBackdrop').hidden = true; $('uxEditFrame').removeAttribute('src');
    tbody.querySelectorAll('tr.is-selected').forEach(function (r) { r.classList.remove('is-selected'); });
    openKey = null;
    if (dirty) { dirty = false; details = {}; load(pager.state.page, true); }
    if (opener && document.contains(opener)) opener.focus(); else $('glQ').focus();
  }
  $('uxClose').addEventListener('click', closePanel);
  $('uxBackdrop').addEventListener('click', function () { if (!panel.classList.contains('is-editing')) closePanel(); });
  $('uxBack').addEventListener('click', function () {
    if (card && card.isOpen()) { card.requestClose(); return; }
    var frame = $('uxEditFrame');
    if (frame.dataset.child && currentPerson) { frame.dataset.child = ''; showProfile(currentPerson); return; }
    leaveEdit();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel.classList.contains('is-open')) closePanel(); });
  window.addEventListener('message', function (event) {
    if (event.origin === window.location.origin && event.data && event.data.managiraDrawerSaved) dirty = true;
  });

  // Opened from a person card (?open=<profile|legacy>:<id>, &edit=1 for the edit form).
  var q = new URLSearchParams(window.location.search), wanted = q.get('open');
  if (wanted && /^(profile|legacy):\d+$/.test(wanted)) openPanel(wanted, q.get('edit') === '1' ? 'edit' : 'view');
})();
