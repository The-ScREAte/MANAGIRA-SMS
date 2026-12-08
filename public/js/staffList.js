// Users / Employees. The page carries the first page of the list; searching, filtering and paging ask
// /common/manageEmployees/list.json, and a person's panel asks person.json when it opens. Names and emails are
// only ever put in with textContent.
(function () {
  'use strict';
  var bootEl = document.getElementById('slBoot');
  if (!bootEl) return;
  var boot = {};
  try { boot = JSON.parse(bootEl.textContent) || {}; } catch (e) { boot = {}; }
  var ACCESS = boot.access || {};
  var SSO = boot.sso || {};
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  var tbody = $('slBody'), wrap = $('slWrap'), statusLine = $('slStatus'), empty = $('slEmpty');
  var colCount = SSO.on ? 7 : 6;

  /* ---- rows ---- */
  function initials(r) { var p = String(r.name || '').trim().split(/\s+/); return ((p[0] || '').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase() || '?'; }
  function pill(status) {
    var cls = status === 'Active' ? 'ws-pill--green' : status === 'Removed' ? 'ws-pill--red' : 'ws-pill--amber';
    return h('span', 'ws-pill ' + cls, status);
  }
  function td(cls) { return h('td', cls || ''); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function toggle(r, which, count) {
    var b = h('button', 'sl-tog'); b.type = 'button';
    b.setAttribute('data-which', which);
    if (!count) { b.disabled = true; b.appendChild(h('span', 'sl-tog__label', which === 'classes' ? 'Classes: none' : 'Subjects: none')); return b; }
    b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'slx-' + r.id);
    b.appendChild(h('span', 'sl-tog__label', which === 'classes' ? plural(count, 'class', 'classes') : plural(count, 'subject', 'subjects')));
    var chev = h('span', 'sl-tog__chev'); chev.setAttribute('aria-hidden', 'true');
    chev.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
    b.appendChild(chev);
    return b;
  }
  function rowEls(r) {
    var tr = h('tr', 'sl-row' + (r.removed ? ' is-removed' : ''));
    tr.tabIndex = 0;
    tr.setAttribute('data-id', r.id);
    var who = td('sl-c-name'), box = h('div', 'sl-who');
    if (r.photo) {
      var img = h('img', 'sl-avatar'); img.alt = ''; img.loading = 'lazy'; img.width = 36; img.height = 36; img.src = r.photo;
      img.addEventListener('error', function () { img.replaceWith(h('span', 'sl-avatar', initials(r))); });
      box.appendChild(img);
    } else box.appendChild(h('span', 'sl-avatar', initials(r)));
    var id = h('div', 'sl-id');
    id.appendChild(h('span', 'sl-name', r.name));
    var em = h('span', 'sl-email', r.email); em.title = r.email; id.appendChild(em);
    box.appendChild(id); who.appendChild(box); tr.appendChild(who);

    var role = td('sl-c-role');
    var rp = h('span', 'ws-pill sl-role', r.roleName || r.account);
    if (r.roleName) rp.title = r.account;
    role.appendChild(rp);
    if (r.owner) role.appendChild(h('span', 'sl-badge', 'Main'));
    tr.appendChild(role);

    var cls = td('sl-c-classes'); cls.appendChild(toggle(r, 'classes', r.classCount)); tr.appendChild(cls);
    var sub = td('sl-c-subjects'); sub.appendChild(toggle(r, 'subjects', r.subjectCount)); tr.appendChild(sub);

    if (SSO.on) {
      var way = td('sl-c-way');
      if (r.way) { var wp = h('span', 'ws-pill ' + (r.way.pill || ''), r.way.short); wp.title = r.way.long; way.appendChild(wp); }
      tr.appendChild(way);
    }

    var lastText = 'Last sign-in ' + r.when + (r.withSso ? ' with ' + (SSO.name || 'single sign-on') : '');
    var st = td('sl-c-status');
    st.appendChild(pill(r.status));
    if (r.status === 'Active' || r.removed) st.appendChild(h('span', 'sl-small sl-last-d', lastText));
    tr.appendChild(st);
    var last = td('sl-c-last');
    if (r.status === 'Active' || r.removed) last.appendChild(h('span', 'sl-small', lastText));
    tr.appendChild(last);

    var m = td('sl-menu-cell');
    var b = h('button', 'sl-dots'); b.type = 'button'; b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', 'Actions for ' + r.name);
    b.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>';
    m.appendChild(b); tr.appendChild(m);

    // The list that opens under the row (Classes or Subjects), one person at a time.
    var ex = h('tr', 'sl-expand'); ex.setAttribute('data-for', r.id);
    var xc = h('td'); xc.colSpan = colCount; xc.id = 'slx-' + r.id; xc.setAttribute('aria-live', 'polite');
    var x = h('div', 'sl-x'), xin = h('div', 'sl-x__in'), pad = h('div', 'sl-x__pad');
    xin.appendChild(pad); x.appendChild(xin); xc.appendChild(x); ex.appendChild(xc);
    return [tr, ex];
  }
  function skeleton(n) {
    tbody.textContent = '';
    for (var i = 0; i < n; i++) {
      var tr = h('tr', 'sl-skel');
      for (var c = 0; c < colCount; c++) { var cell = h('td'); cell.appendChild(h('span')); tr.appendChild(cell); }
      tbody.appendChild(tr);
    }
  }

  /* ---- state, requests ---- */
  var F = ['slQ', 'slStatusSel', 'slRole', 'slClass', 'slWay', 'slPerm', 'slAfter', 'slBefore', 'slNever'];
  var current = { rows: boot.first.rows, total: boot.first.total, pool: boot.first.pool };
  var expand = null, details = {};
  var pager = null, seq = 0, controller = null, filtersKey = '';
  function params(extra) {
    var p = new URLSearchParams();
    var map = { slQ: 'q', slStatusSel: 'status', slRole: 'role', slClass: 'classId', slWay: 'signIn', slPerm: 'permission', slAfter: 'after', slBefore: 'before' };
    Object.keys(map).forEach(function (id) { var el = $(id); if (el && el.value) p.set(map[id], el.value.trim()); });
    if ($('slNever') && $('slNever').checked) p.set('never', '1');
    Object.keys(extra || {}).forEach(function (k) { p.set(k, extra[k]); });
    return p;
  }
  function activeCount() {
    return F.filter(function (id) { var el = $(id); return el && id !== 'slQ' && (el.type === 'checkbox' ? el.checked : el.value); }).length;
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
    empty.hidden = !none;
    $('slTable').hidden = none;
    if (none) {
      var removedView = $('slStatusSel').value === 'Removed';
      empty.querySelector('strong').textContent = removedView && !data.pool ? 'No removed users' : 'No one matches';
      empty.querySelector('span').textContent = removedView && !data.pool ? 'People you remove are kept here so you can enable them again.' : 'Try a different name or clear the filters.';
    }
    var removed = $('slStatusSel').value === 'Removed';
    statusLine.textContent = 'Showing ' + data.total.toLocaleString('en-US') + ' of ' + data.pool.toLocaleString('en-US') + (removed ? ' removed users' : ' users');
    var n = activeCount();
    ['slCount', 'slCountF'].forEach(function (id) { var c = $(id); c.hidden = !n; c.textContent = n; });
    $('slClear').hidden = !n && !$('slQ').value;
    var sel = tbody.querySelector('tr[data-id="' + (openId || 0) + '"]'); if (sel) sel.classList.add('is-selected');
  }
  function load(page, keepRows) {
    var size = pager ? pager.state.size : 20;
    var mine = ++seq;
    if (controller) controller.abort();
    controller = window.AbortController ? new AbortController() : null;
    wrap.setAttribute('aria-busy', 'true');
    var slow = setTimeout(function () { if (mine === seq && !keepRows) skeleton(Math.min(size, 6)); }, 180);
    fetch('/common/manageEmployees/list.json?' + params({ limit: size, offset: (page - 1) * size }).toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal: controller ? controller.signal : undefined })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { window.location.reload(); throw new Error('signed-out'); }
        return res.json();
      })
      .then(function (data) {
        clearTimeout(slow);
        if (mine !== seq) return;
        if (!data.success) throw new Error(data.message || 'failed');
        draw(data);
        pager.show(data.total, page);
      })
      .catch(function (err) {
        clearTimeout(slow);
        if (err && (err.name === 'AbortError' || err.message === 'signed-out')) return;
        if (mine !== seq) return;
        wrap.setAttribute('aria-busy', 'false');
        tbody.textContent = '';
        statusLine.textContent = 'Couldn\'t load the list. Try again.';
      });
  }
  function filtersChanged() { pager.setTotal(current.total); }

  pager = ManagiraPager.create({ mount: $('slPager'), key: 'staff', total: current.total, onChange: function (s) { load(s.page); } });
  // Draw the first page now (it came with the page); ask again only if the saved page size differs.
  draw(boot.first);
  pager.show(boot.first.total, 1);
  if (pager.state.size !== boot.first.limit) load(1, true);

  /* ---- filters ---- */
  var timer = null;
  $('slForm').addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(timer); reload(); });
  function reload() { clearTimeout(timer); pager.state.page = 1; load(1); }
  $('slQ').addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(reload, 250); });
  F.slice(1).forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', reload); });
  $('slClear').addEventListener('click', function () {
    F.forEach(function (id) { var el = $(id); if (!el) return; if (el.type === 'checkbox') el.checked = false; else el.value = ''; });
    reload(); $('slQ').focus();
  });
  var fBtn = $('slFiltersBtn');
  fBtn.addEventListener('click', function () {
    var open = $('slForm').classList.toggle('is-filters-open');
    fBtn.setAttribute('aria-expanded', String(open));
  });
  var moreBtn = $('slMoreBtn');
  moreBtn.addEventListener('click', function () {
    var open = $('slMore').classList.toggle('is-open');
    moreBtn.setAttribute('aria-expanded', String(open));
  });

  /* ---- row menu ---- */
  var menu = null, menuBtn = null;
  function closeMenu(focus) { if (menu) { menu.remove(); menu = null; } if (menuBtn) { menuBtn.setAttribute('aria-expanded', 'false'); if (focus) menuBtn.focus(); menuBtn = null; } }
  function openMenu(btn, r) {
    closeMenu();
    menuBtn = btn; btn.setAttribute('aria-expanded', 'true');
    menu = h('div', 'sl-pop'); menu.setAttribute('role', 'menu');
    function item(label, fn) { var b = h('button', '', label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', function () { closeMenu(); fn(); }); menu.appendChild(b); }
    item('View details', function () { openPanel(r.id, false); });
    if (r.removed) { if (ACCESS.canRemove) item('Enable account', function () { enable(r); }); }
    else if (ACCESS.canEdit && !r.locked) item('Edit user', function () { openPanel(r.id, true); });
    btn.parentNode.appendChild(menu);
    var first = menu.querySelector('button'); if (first) first.focus();
  }
  function enable(r) {
    var f = h('form'); f.method = 'post'; f.action = '/common/enableEmployee/' + encodeURIComponent(r.id); f.setAttribute('data-no-spa', '');
    document.body.appendChild(f); f.submit();
  }
  document.addEventListener('click', function (e) { if (menu && !e.target.closest('.sl-pop') && !e.target.closest('.sl-dots')) closeMenu(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && menu) { closeMenu(true); e.stopPropagation(); return; }
    if (e.key === 'Escape' && expand && !panel.classList.contains('is-open') && !e.defaultPrevented) { closeExpand(true); return; }
    if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('button')), i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); e.preventDefault();
    }
  }, true);
  tbody.addEventListener('click', function (e) {
    var dots = e.target.closest('.sl-dots');
    var tog = e.target.closest('.sl-tog');
    var tr = e.target.closest('tr.sl-row');
    if (tog && tr) { toggleExpand(tr.getAttribute('data-id'), tog.getAttribute('data-which')); return; }
    if (!tr) return;
    var r = current.rows.find(function (x) { return String(x.id) === tr.getAttribute('data-id'); });
    if (!r) return;
    if (dots) { if (menuBtn === dots) closeMenu(); else openMenu(dots, r); return; }
    if (e.target.closest('.sl-pop')) return;
    openPanel(r.id, false);
  });
  tbody.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.sl-row')) { e.preventDefault(); openPanel(e.target.getAttribute('data-id'), false); }
  });


  /* ---- Classes / Subjects under a row: one person at a time ---- */
  function rowOfId(id) { return tbody.querySelector('tr.sl-row[data-id="' + id + '"]'); }
  function expOfId(id) { return tbody.querySelector('tr.sl-expand[data-for="' + id + '"]'); }
  function closeExpand(focus) {
    if (!expand) return;
    var row = rowOfId(expand.id), ex = expOfId(expand.id), keep = expand;
    expand = null;
    if (row) { row.classList.remove('has-open'); row.querySelectorAll('.sl-tog').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('is-active'); }); }
    if (ex) ex.classList.remove('is-open');
    if (focus && row) { var b = row.querySelector('.sl-tog[data-which="' + keep.which + '"]'); if (b) b.focus(); }
  }
  function fillExpand(person) {
    if (!expand || String(person.id) !== String(expand.id)) return;
    var pad = expOfId(expand.id).querySelector('.sl-x__pad'); pad.textContent = '';
    var names;
    if (expand.which === 'classes') names = person.classDetails.map(function (c) { return { text: c.name }; });
    else {
      names = [];
      person.classDetails.forEach(function (c) { c.subjects.forEach(function (n) { names.push({ text: n, hint: c.name }); }); });
    }
    pad.appendChild(h('span', 'sl-x__title', expand.which === 'classes' ? 'Classes' : 'Subjects'));
    var chips = h('div', 'sl-chips');
    names.forEach(function (n) { var c = h('span', 'sl-chip', n.text); if (n.hint) c.title = n.hint; chips.appendChild(c); });
    if (!names.length) chips.appendChild(h('span', 'sl-none', 'None'));
    pad.appendChild(chips);
  }
  function toggleExpand(id, which) {
    var same = expand && String(expand.id) === String(id);
    if (same && expand.which === which) { closeExpand(true); return; }
    if (!same) closeExpand(false);
    var row = rowOfId(id), ex = expOfId(id);
    if (!row || !ex) return;
    expand = { id: String(id), which: which };
    row.classList.add('has-open'); ex.classList.add('is-open');
    row.querySelectorAll('.sl-tog').forEach(function (b) { var on = b.getAttribute('data-which') === which; b.setAttribute('aria-expanded', String(on)); b.classList.toggle('is-active', on); });
    var pad = ex.querySelector('.sl-x__pad'); pad.textContent = ''; pad.appendChild(h('span', 'sl-none', 'Loading…'));
    if (details[id]) { fillExpand(details[id]); return; }
    fetch('/common/manageEmployees/person.json?id=' + encodeURIComponent(id), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d.success) throw new Error(); details[id] = d.person; fillExpand(d.person); })
      .catch(function () { if (expand && expand.id === String(id)) { pad.textContent = ''; pad.appendChild(h('span', 'sl-none', 'Couldn\'t load. Tap again to retry.')); delete details[id]; } });
  }

  /* ---- side panel: details, Edit and Add user (the forms load only when opened) ---- */
  var panel = $('slPanel'), openId = null, opener = null, dirty = false;
  function setMode(mode) {
    panel.classList.toggle('is-editing', mode !== 'view');
    $('slPanelBody').hidden = mode !== 'view';
    $('slPanelEdit').hidden = mode === 'view';
    $('slPanelTitle').textContent = mode === 'add' ? 'Add user' : mode === 'edit' ? 'Edit user' : 'User';
  }
  function show() {
    $('slBackdrop').hidden = false;
    panel.classList.add('is-open'); panel.setAttribute('aria-hidden', 'false');
  }
  function kv(label, value) { if (!value) return null; var d = h('div', 'ux-kv'); d.appendChild(h('span', '', label)); d.appendChild(h('strong', '', value)); return d; }
  function renderPerson(p) {
    var body = $('slPanelBody'); body.textContent = '';
    var who = h('div', 'ux-who');
    if (p.photo) { var img = h('img', 'ux-avatar'); img.alt = ''; img.src = p.photo; img.addEventListener('error', function () { img.replaceWith(h('span', 'ux-avatar', initials(p))); }); who.appendChild(img); }
    else who.appendChild(h('span', 'ux-avatar', initials(p)));
    var t = h('div'); t.appendChild(h('div', 'ux-who__name', p.name)); t.appendChild(pill(p.status));
    if (p.owner) t.appendChild(h('span', 'ux-owner', 'Main manager'));
    who.appendChild(t); body.appendChild(who);
    if (p.removed) { var rm = h('div', 'ux-removed'); rm.appendChild(h('strong', '', 'Removed' + (p.removedOn ? ' on ' + p.removedOn : '') + (p.removedBy ? ' by ' + p.removedBy : '') + '.')); rm.appendChild(document.createTextNode(' Can\'t sign in.')); body.appendChild(rm); }
    var acct = h('section', 'ux-sec'); acct.appendChild(h('h3', '', 'Account'));
    [['Email', p.email], ['Phone', p.phone], ['Role', p.role], ['Title', p.title], ['Signs in with', p.signIn], ['Last sign-in', p.lastLogin], ['Last single sign-on', p.lastSso], ['Added', p.joined]].forEach(function (x) { var n = kv(x[0], x[1]); if (n) acct.appendChild(n); });
    body.appendChild(acct);
    var cs = h('section', 'ux-sec'); var hd = h('h3', '', 'Classes & subjects '); hd.appendChild(h('span', 'ux-count', String(p.classDetails.length))); cs.appendChild(hd);
    if (p.classDetails.length) p.classDetails.forEach(function (c) { var d = h('div', 'ux-class'); d.appendChild(h('strong', '', c.name)); d.appendChild(h('span', c.subjects.length ? '' : 'ux-muted', c.subjects.length ? c.subjects.join(', ') : 'No subjects')); cs.appendChild(d); });
    else cs.appendChild(h('p', 'ux-muted', 'None'));
    body.appendChild(cs);
    if (p.perms && p.perms.length) {
      var ps = h('section', 'ux-sec'); var ph = h('h3', '', 'Can do '); ph.appendChild(h('span', 'ux-count', String(p.perms.length))); ps.appendChild(ph);
      var chips = h('div', 'ux-chips'); p.perms.forEach(function (l) { chips.appendChild(h('span', 'ux-chip', l)); }); ps.appendChild(chips); body.appendChild(ps);
    }
    if (p.locked) body.appendChild(h('p', 'ux-muted', 'Managers only.'));
    else if (p.removed) { if (ACCESS.canRemove) { var f = h('form', 'ux-actions'); f.method = 'post'; f.action = '/common/enableEmployee/' + encodeURIComponent(p.id); f.setAttribute('data-no-spa', ''); var eb = h('button', 'ws-btn ws-btn--primary', 'Enable account'); eb.type = 'submit'; f.addEventListener('submit', function () { eb.disabled = true; eb.textContent = 'Enabling…'; }); f.appendChild(eb); body.appendChild(f); } }
    else if (ACCESS.canEdit) { var a = h('div', 'ux-actions'); var b = h('button', 'ws-btn ws-btn--primary', 'Edit user'); b.type = 'button'; b.addEventListener('click', function () { showForm('edit', p.id); }); a.appendChild(b); body.appendChild(a); }
  }
  function openPanel(id, edit) {
    opener = document.activeElement;
    openId = String(id);
    tbody.querySelectorAll('tr.is-selected').forEach(function (r) { r.classList.remove('is-selected'); });
    var row = tbody.querySelector('tr[data-id="' + openId + '"]'); if (row) row.classList.add('is-selected');
    if (edit) { setMode('edit'); show(); showForm('edit', id); return; }
    setMode('view'); show();
    var body = $('slPanelBody'); body.textContent = ''; body.appendChild(h('p', 'ux-muted', 'Loading…'));
    if (details[openId]) { renderPerson(details[openId]); $('slClose').focus(); return; }
    fetch('/common/manageEmployees/person.json?id=' + encodeURIComponent(id), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d.success) throw new Error(); details[openId] = d.person; if (openId === String(id)) { renderPerson(d.person); $('slClose').focus(); } })
      .catch(function () { body.textContent = ''; body.appendChild(h('p', 'ux-alert', 'Couldn\'t open this person. Try again.')); });
  }
  function showForm(mode, id, extra) {
    var frame = $('slFrame'), loading = $('slFrameLoading');
    setMode(mode); show();
    frame.style.visibility = 'hidden'; loading.style.display = 'flex';
    frame.onload = function () {
      var path = null;
      try { path = frame.contentWindow.location.pathname; } catch (err) { /* not ours */ }
      if (path === '/common/manageEmployees') { dirty = true; closePanel(); return; }
      if (path && path !== '/common/modifyEmployee' && path !== '/common/createEmployee' && path !== 'blank') {
        frame.removeAttribute('src'); setMode('view'); $('slPanelBody').insertBefore(h('p', 'ux-alert', 'Couldn\'t open.'), $('slPanelBody').firstChild); return;
      }
      loading.style.display = 'none'; frame.style.visibility = 'visible';
    };
    frame.src = mode === 'add' ? '/common/createEmployee?embed=workspace' + (extra ? '&' + extra : '') : '/common/modifyEmployee?userId=' + encodeURIComponent(id) + '&embed=workspace';
  }
  function closePanel() {
    panel.classList.remove('is-open', 'is-editing'); panel.setAttribute('aria-hidden', 'true');
    $('slBackdrop').hidden = true; $('slFrame').removeAttribute('src');
    tbody.querySelectorAll('tr.is-selected').forEach(function (r) { r.classList.remove('is-selected'); });
    openId = null;
    if (dirty) { dirty = false; details = {}; load(pager.state.page, true); }
    if (opener && document.contains(opener)) opener.focus(); else $('slQ').focus();
  }
  window.addEventListener('message', function (e) { if (e.origin === window.location.origin && e.data && e.data.managiraDrawerSaved) dirty = true; });
  $('slClose').addEventListener('click', closePanel);
  $('slBackdrop').addEventListener('click', function () { if (!panel.classList.contains('is-editing')) closePanel(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel.classList.contains('is-open')) closePanel(); });
  var addBtn = $('slAdd');
  if (addBtn) addBtn.addEventListener('click', function () { opener = addBtn; openId = null; showForm('add'); });
  window.openAddEmployeeModal = function () { if (addBtn) addBtn.click(); };
  // "Add a teacher" beside a class with nobody in charge opens the same Add user panel with that class ticked
  // (the form makes the role Teacher and ticks the class; main=1 also ticks "Main teacher").
  document.addEventListener('click', function (e) {
    var link = e.target.closest && e.target.closest('[data-add-teacher]');
    if (!link || !addBtn || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    var classId = link.getAttribute('data-add-teacher');
    if (!/^\d+$/.test(classId)) return;
    e.preventDefault(); opener = link; openId = null;
    showForm('add', null, 'classId=' + classId + '&main=1');
  });

  // A link from a person card (?user=<id>&edit=1) opens that person; the dashboard's warning opens the "no main teacher" list.
  var q = new URLSearchParams(window.location.search), wanted = q.get('user');
  if (wanted && /^\d+$/.test(wanted)) openPanel(wanted, q.get('edit') === '1');

  /* ---- classes with no main teacher ---- */
  var box = $('uxNoLead');
  if (box) {
    var lead = q.get('lead');
    if (lead && /^\d+$/.test(lead)) {
      box.open = true;
      var row = box.querySelector('[data-no-lead-class="' + lead + '"]');
      if (row) { row.classList.add('is-wanted'); setTimeout(function () { row.scrollIntoView({ block: 'center' }); var pick = row.querySelector('select'); if (pick) pick.focus(); }, 60); }
    }
    box.addEventListener('change', function (event) {
      if (event.target.tagName !== 'SELECT') return;
      var button = event.target.closest('li').querySelector('[data-no-lead-save]');
      if (button) button.disabled = !event.target.value;
    });
    box.addEventListener('click', function (event) {
      var button = event.target.closest('[data-no-lead-save]');
      if (!button) return;
      var li = button.closest('li'), select = li.querySelector('select');
      if (!select.value) return;
      button.disabled = true;
      fetch('/common/setMainEmployee', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ class_id: li.getAttribute('data-no-lead-class'), main_employee: select.value }) })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (!data || !data.success) throw new Error((data && data.message) || 'Could not save.');
          var name = select.options[select.selectedIndex].textContent;
          select.remove(); button.remove();
          li.appendChild(h('span', 'ux-nolead__done', name + ' is now in charge.'));
          var total = Number(box.getAttribute('data-no-lead-count')) - 1;
          box.setAttribute('data-no-lead-count', String(total));
          box.querySelector('[data-no-lead-number]').textContent = String(total);
          box.querySelector('[data-no-lead-word]').textContent = total === 1 ? 'class has' : 'classes have';
          var marker = li.querySelector('.sl-nolead'); if (marker) marker.remove();
          if (total <= 0) box.remove();
          details = {};
        })
        .catch(function (error) { button.disabled = false; window.alert(error.message || 'Could not save. Please try again.'); });
    });
  }
})();
