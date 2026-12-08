// The class workspace's Transportation tab (feature class_transport_tabs): School bus and Carpool, each the
// students of this class who use that way to school. One request per tab (/transportation/class/:id/people.json),
// made the first time the tab is shown and again every 45 seconds while it is on screen. Every name and place
// goes in with textContent. Needs nothing else; the shared page bar (listPager.js) is used past 50 rows.
(function () {
  'use strict';
  var root = document.querySelector('[data-class-transport]');
  if (!root || root.dataset.ctBound) return;
  root.dataset.ctBound = '1';

  var classId = root.getAttribute('data-class-id');
  var termId = root.getAttribute('data-term-id');
  var available = (root.getAttribute('data-tabs') || '').split(',').filter(Boolean);
  var panel = root.closest('.workspace-panel') || root;
  var PAGE = 50;
  var REFRESH_MS = 45000;
  var SEARCH_AT = 15;
  var STORE_KEY = 'managira-class-transport-tab:' + classId;
  var NS = 'http://www.w3.org/2000/svg';

  var panes = {};
  var tabs = {};
  var state = {};
  var current = null;
  var timer = 0;

  // ---------- small helpers ----------
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function icon(path, size) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (size) { svg.setAttribute('width', size); svg.setAttribute('height', size); }
    path.split('|').forEach(function (d) { var p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.appendChild(p); });
    return svg;
  }
  function time(value) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!m) return '';
    var h = Number(m[1]);
    return ((h % 12) || 12) + ':' + m[2] + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function num(n) { return Number(n).toLocaleString('en-US'); }
  function plural(n, one, many) { return n === 1 ? one : many; }
  function remember(name) { try { sessionStorage.setItem(STORE_KEY, name); } catch (e) { /* not remembered */ } }
  function remembered() { try { return sessionStorage.getItem(STORE_KEY); } catch (e) { return null; } }
  function post(url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (json) {
        if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Something went wrong. Try again.');
        return json;
      });
    });
  }
  function fetchTab(name) {
    var url = '/transportation/class/' + encodeURIComponent(classId) + '/people.json?tab=' + name + '&termId=' + encodeURIComponent(termId);
    return fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (json) {
        if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'We couldn’t load this. Try again.');
        return json;
      });
    });
  }
  function avatar(row) {
    var av = el('span', 'ct-av', row.initials || (Array.isArray(row) ? String(row[1] || '?').trim()[0] : '?'));
    av.setAttribute('aria-hidden', 'true');
    if (row.image) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = row.image;
      img.addEventListener('error', function () { img.remove(); });
      av.appendChild(img);
    }
    return av;
  }
  function initialsOfName(name) {
    var parts = String(name || '').replace(/,/g, ' ').trim().split(/\s+/);
    return ((parts[0] || '')[0] || '') + ((parts.length > 1 ? parts[parts.length - 1][0] : '') || '') || '?';
  }
  function chip(parts, cls) {
    var c = el('span', 'ct-chip' + (cls ? ' ' + cls : ''));
    parts.forEach(function (part) {
      if (typeof part === 'string') c.appendChild(document.createTextNode(part));
      else c.appendChild(el('b', null, String(part.b)));
    });
    return c;
  }

  // ---------- one list of rows, with the shared page bar past 50 ----------
  function paged(listEl, pagerHost, key) {
    var pager = null;
    var shown = 0;
    var last = { items: [], draw: null };
    function slice() {
      if (!pager || last.items.length <= PAGE) return last.items;
      var s = pager.state;
      return last.items.slice(s.from - 1, s.to);
    }
    function paint() {
      var rows = slice();
      if (last.head) listEl.replaceChildren(last.head());
      rows.forEach(function (item) { listEl.appendChild(last.draw(item)); });
      if (last.after) last.after();
    }
    return {
      show: function (items, draw, head, after) {
        last = { items: items, draw: draw, head: head, after: after };
        if (items.length > PAGE && window.ManagiraPager) {
          if (!pager) pager = window.ManagiraPager.create({ mount: pagerHost, key: key, total: items.length, defaultSize: PAGE, label: 'Students', sizeLabel: 'Students per page', onChange: paint });
          pagerHost.hidden = false;
          // A change to one row (marking a student not coming) keeps the page; a new list starts on the first.
          pager.setTotal(items.length, items.length === shown);
          shown = items.length;
          return;
        }
        if (pager) { pagerHost.hidden = true; pager = null; pagerHost.textContent = ''; }
        shown = items.length;
        paint();
      },
      repaint: paint
    };
  }

  // ---------- the pieces each tab shares ----------
  function skeleton(name) {
    var pane = panes[name];
    var s = { name: name, query: '', data: null, json: '', loaded: false, loading: false };
    s.summary = pane.querySelector('[data-ct-summary]');
    s.stateBox = pane.querySelector('[data-ct-state]');
    s.content = pane.querySelector('[data-ct-content]');
    s.tools = pane.querySelector('[data-ct-tools]');
    s.listEl = pane.querySelector('[data-ct-list]');
    s.pagerHost = pane.querySelector('[data-ct-pager]');
    s.others = pane.querySelector('[data-ct-others]');
    s.othersTitle = s.others.querySelector('[data-ct-others-title]');
    s.othersCount = s.others.querySelector('[data-ct-others-count]');
    s.othersList = s.others.querySelector('[data-ct-others-list]');
    s.othersPagerHost = s.others.querySelector('[data-ct-others-pager]');
    s.rows = paged(s.listEl, s.pagerHost, 'class-transport-' + name);
    s.otherRows = paged(s.othersList, s.othersPagerHost, 'class-transport-others-' + name);
    s.input = pane.querySelector('[data-ct-search]');
    s.input.addEventListener('input', function () { s.query = s.input.value.trim().toLowerCase(); draw(s); });
    s.others.addEventListener('toggle', function () { if (s.others.open) drawOthers(s); });
    return s;
  }
  function showState(s, kind, message) {
    s.stateBox.hidden = kind === 'content';
    s.content.hidden = kind !== 'content';
    s.stateBox.replaceChildren();
    if (kind === 'loading') {
      var spin = el('span', 'ws-spin');
      s.stateBox.appendChild(spin);
      s.stateBox.appendChild(el('span', null, message || 'Loading students…'));
      s.stateBox.setAttribute('role', 'status');
    } else if (kind === 'error') {
      s.stateBox.setAttribute('role', 'alert');
      s.stateBox.appendChild(el('span', null, message));
      var retry = el('button', 'ct-retry', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', function () { load(s, true); });
      s.stateBox.appendChild(retry);
    }
  }
  function matches(text, query) { return !query || String(text || '').toLowerCase().indexOf(query) >= 0; }
  function emptyBlock(title, line) {
    var box = el('div', 'ct-empty');
    box.appendChild(el('strong', null, title));
    if (line) box.appendChild(el('span', null, line));
    return box;
  }
  function drawOthers(s) {
    var data = s.data;
    if (!data) return;
    var list = data.others.filter(function (row) { return matches(row[1], s.query); });
    s.othersCount.textContent = num(list.length);
    s.others.hidden = !data.others.length;
    if (!s.others.open) return;
    s.otherRows.show(list, function (row) {
      var li = el('li');
      li.appendChild(avatar({ initials: initialsOfName(row[1]) }));
      li.appendChild(el('span', 'ct-who__name', row[1]));
      return li;
    });
    if (!list.length) s.othersList.replaceChildren(el('li', 'ct-dim', 'No one matches.'));
  }

  // ---------- School bus ----------
  var BUS_HEAD = ['Student', 'Bus', 'Stop', 'Times', 'Today'];
  function busToday(row) {
    var t = row.today || { state: 'riding' };
    var b = el('button', 'ct-today');
    b.type = 'button';
    if (t.state === 'boarded') { b.classList.add('is-boarded'); b.textContent = 'Boarded'; b.disabled = true; }
    else if (t.state === 'missed') { b.classList.add('is-missed'); b.textContent = 'Didn’t board'; b.disabled = true; }
    else if (t.state === 'off') {
      b.classList.add('is-off');
      b.textContent = 'Not coming';
      b.title = t.by === 'parent' ? 'A parent said so. Tap to mark as coming.' : t.by === 'ride' ? 'Going another way today. Tap to mark as coming.' : 'Tap to mark as coming.';
      b.setAttribute('aria-pressed', 'false');
    } else {
      b.textContent = 'Coming';
      b.title = 'Tap to mark as not coming today';
      b.setAttribute('aria-pressed', 'true');
    }
    b.setAttribute('aria-label', row.name + ': ' + b.textContent);
    return b;
  }
  function busRow(s, row) {
    var li = el('li', 'ct-row');
    var who = el('div', 'ct-who');
    who.appendChild(avatar(row));
    var name = el('button', 'ct-name', row.name);
    name.type = 'button';
    name.title = 'Bus details';
    name.setAttribute('aria-label', 'Bus details for ' + row.name);
    name.addEventListener('click', function (event) { if (typeof window.openStudentTransportModal === 'function') window.openStudentTransportModal(row.id, row.name, event); });
    who.appendChild(name);
    li.appendChild(who);

    var bus = el('div', 'ct-cell ct-cell--bus');
    bus.appendChild(el('span', null, row.bus ? 'Bus ' + row.bus : 'No bus set'));
    if (row.route) bus.appendChild(el('span', 'ct-sub', row.route));
    li.appendChild(bus);

    var stop = el('div', 'ct-cell');
    stop.setAttribute('data-label', 'Stop');
    stop.appendChild(el('span', row.stop ? null : 'ct-dim', row.stop || 'No stop set'));
    li.appendChild(stop);

    var times = el('div', 'ct-cell ct-times');
    times.setAttribute('data-label', 'Times');
    if (row.pickup || row.dropoff) {
      if (row.pickup) { var a = el('span'); a.appendChild(el('em', null, 'To school')); a.appendChild(document.createTextNode(time(row.pickup))); times.appendChild(a); }
      if (row.dropoff) { var d = el('span'); d.appendChild(el('em', null, 'Home')); d.appendChild(document.createTextNode(time(row.dropoff))); times.appendChild(d); }
    } else {
      times.setAttribute('data-empty', '1');
      times.appendChild(el('span', 'ct-dim', '—'));
    }
    li.appendChild(times);

    var today = el('div', 'ct-today-cell');
    var btn = busToday(row);
    btn.addEventListener('click', function () { toggleComing(s, row); });
    today.appendChild(btn);
    li.appendChild(today);
    return li;
  }
  function toggleComing(s, row) {
    var t = row.today || { state: 'riding' };
    if (t.state === 'boarded' || t.state === 'missed') return;
    var coming = t.state === 'off';
    var before = row.today;
    row.today = coming ? { state: 'riding' } : { state: 'off', by: 'staff' };
    drawBus(s);
    post('/transportation/class/' + encodeURIComponent(classId) + '/riding', { studentId: Number(row.id), coming: coming }).catch(function () {
      row.today = before;
      drawBus(s);
    });
  }
  function drawBus(s) {
    var data = s.data;
    var query = s.query;
    var off = data.riders.filter(function (r) { return r.today && r.today.state === 'off'; }).length;
    s.summary.replaceChildren(chip([{ b: num(data.riders.length) }, ' of ', num(data.total), ' ' + plural(data.total, 'student', 'students') + ' ride the bus'], 'is-main'));
    if (off) s.summary.appendChild(chip([{ b: off }, ' not coming today']));
    if (data.routes > 1) s.summary.appendChild(chip([{ b: data.routes }, ' routes']));
    tabCount('bus', data.riders.length);
    s.tools.hidden = data.total < SEARCH_AT;
    var list = data.riders.filter(function (r) { return matches([r.name, r.bus ? 'bus ' + r.bus : '', r.route, r.stop].join(' '), query); });
    s.listEl.className = 'ct-list ct-list--bus';
    s.listEl.hidden = false;
    if (!list.length) {
      s.pagerHost.hidden = true;
      var none = data.riders.length
        ? emptyBlock('No students match “' + s.input.value.trim() + '”', 'Try a name, a bus or a stop.')
        : emptyBlock(data.total ? 'No students in this class ride the bus.' : 'No students in this class this term.', data.total ? 'Students with a bus show here with their stop and times.' : '');
      s.listEl.replaceChildren(none);
      s.listEl.className = 'ct-list';
    } else {
      s.rows.show(list, function (row) { return busRow(s, row); }, function () {
        var head = el('li', 'ct-row ct-row--head');
        head.setAttribute('aria-hidden', 'true');
        BUS_HEAD.forEach(function (label) { head.appendChild(el('span', null, label)); });
        return head;
      });
    }
    s.othersTitle.textContent = 'Not using the bus';
    drawOthers(s);
  }

  // ---------- Carpool ----------
  var STATUS_WORD = { planned: 'Planned', on_my_way: 'On the way', arrived: 'Arrived', done: 'Done', cancelled: 'Cancelled', open: 'No driver', asked: 'Asked a substitute' };
  var STATUS_TONE = { on_my_way: 'is-live', arrived: 'is-ok', done: 'is-ok', cancelled: 'is-warn', open: 'is-warn', asked: 'is-warn' };
  var OTHER_WORD = { bus: 'Rides the school bus', parent: 'A parent', walking: 'Walks', none: '' };
  function rideCell(label, cell, direction) {
    var box = el('div', 'ct-ride');
    box.setAttribute('data-label', label);
    if (cell.mode === 'carpool') {
      var line = el('div', 'ct-ride__line');
      if (cell.time) line.appendChild(el('b', null, time(cell.time) + ' '));
      line.appendChild(document.createTextNode(cell.driver ? '· ' + cell.driver : '· No driver today'));
      box.appendChild(line);
      var badge = cell.warning === 'late' ? ['Late', 'is-warn'] : cell.warning === 'no_driver' ? ['No driver', 'is-warn'] : [STATUS_WORD[cell.status] || cell.status, STATUS_TONE[cell.status] || ''];
      box.appendChild(el('span', 'ct-badge ' + badge[1], badge[0]));
    } else if (cell.mode === 'parent') {
      box.appendChild(el('span', null, direction === 'am' ? 'A parent drives today' : 'A parent picks up today'));
    } else if (OTHER_WORD[cell.mode]) {
      box.appendChild(el('span', null, OTHER_WORD[cell.mode]));
    } else {
      box.appendChild(el('span', 'ct-dim', 'No carpool today'));
    }
    return box;
  }
  function carpoolRow(s, row) {
    var li = el('li', 'ct-row');
    var who = el('div', 'ct-who');
    who.appendChild(avatar(row));
    var name = el('button', 'ct-name', row.name);
    name.type = 'button';
    name.setAttribute('aria-label', 'Open ' + row.name);
    name.addEventListener('click', function () { if (typeof window.openStudentWorkspaceTab === 'function') window.openStudentWorkspaceTab(row.id); });
    who.appendChild(name);
    li.appendChild(who);
    var pools = el('div', 'ct-cell');
    pools.setAttribute('data-label', 'Carpool');
    row.carpools.forEach(function (n) { pools.appendChild(el('span', null, n)); });
    li.appendChild(pools);
    li.appendChild(rideCell('To school', row.am, 'am'));
    li.appendChild(rideCell('Home', row.pm, 'pm'));
    return li;
  }
  function drawCarpool(s) {
    var data = s.data;
    var query = s.query;
    s.summary.replaceChildren(chip([{ b: num(data.students.length) }, ' of ', num(data.total), ' ' + plural(data.total, 'student', 'students') + ' use a carpool'], 'is-main'));
    if (data.students.length) s.summary.appendChild(chip([{ b: data.today }, ' ' + plural(data.today, 'rides', 'ride') + ' in a carpool today']));
    if (data.warnings) s.summary.appendChild(chip([{ b: data.warnings }, ' ' + plural(data.warnings, 'needs', 'need') + ' attention'], 'is-warn'));
    var ways = [];
    if (data.otherWays && data.otherWays.parent) ways.push(data.otherWays.parent + ' by a parent');
    if (data.otherWays && data.otherWays.walking) ways.push(data.otherWays.walking + ' walking');
    if (ways.length) s.summary.appendChild(chip(['Other ways today: ' + ways.join(', ')]));
    tabCount('carpool', data.students.length);
    s.tools.hidden = data.total < SEARCH_AT;
    var list = data.students.filter(function (r) { return matches([r.name].concat(r.carpools).join(' '), query); });
    s.listEl.className = 'ct-list ct-list--carpool';
    if (!list.length) {
      s.pagerHost.hidden = true;
      s.listEl.className = 'ct-list';
      s.listEl.replaceChildren(data.students.length
        ? emptyBlock('No students match “' + s.input.value.trim() + '”', 'Try a name or a carpool.')
        : emptyBlock(data.total ? 'No students in this class are in a carpool.' : 'No students in this class this term.', data.total ? 'Parents start carpools from their Managira page.' : ''));
    } else {
      s.rows.show(list, function (row) { return carpoolRow(s, row); }, function () {
        var head = el('li', 'ct-row ct-row--head');
        head.setAttribute('aria-hidden', 'true');
        ['Student', 'Carpool', 'To school', 'Home'].forEach(function (label) { head.appendChild(el('span', null, label)); });
        return head;
      });
    }
    s.othersTitle.textContent = 'Not in a carpool';
    drawOthers(s);
  }

  // ---------- drawing and loading ----------
  function draw(s) { if (!s.data) return; if (s.name === 'bus') drawBus(s); else drawCarpool(s); }
  function tabCount(name, n) { if (tabs[name]) { var c = tabs[name].querySelector('.ct-tab__n'); if (c) c.textContent = num(n); } }
  function load(s, forced) {
    if (s.loading) return;
    s.loading = true;
    if (!s.loaded || forced) showState(s, 'loading');
    fetchTab(s.name).then(function (data) {
      s.loading = false;
      var json = JSON.stringify(data);
      if (!s.loaded || forced || json !== s.json) {
        s.data = data;
        s.json = json;
        s.loaded = true;
        if (data.enabled === false) {
          showState(s, 'error', 'This isn’t turned on for your school.');
          s.stateBox.replaceChildren(emptyBlock('This isn’t turned on for your school.'));
          return;
        }
        showState(s, 'content');
        draw(s);
      } else {
        showState(s, 'content');
      }
    }).catch(function (error) {
      s.loading = false;
      if (!s.loaded) showState(s, 'error', error.message);
    });
  }
  function visible() { return !document.hidden && panel.offsetParent !== null && root.offsetParent !== null; }
  function refresh() {
    if (!current || !visible()) return;
    var s = state[current];
    if (s && s.loaded) load(s, false);
  }
  function select(name, focus) {
    if (!panes[name]) return;
    current = name;
    remember(name);
    Object.keys(panes).forEach(function (key) {
      var on = key === name;
      panes[key].hidden = !on;
      if (tabs[key]) { tabs[key].setAttribute('aria-selected', String(on)); tabs[key].tabIndex = on ? 0 : -1; }
    });
    if (focus && tabs[name]) tabs[name].focus();
    if (visible()) load(state[name], false);
  }

  // ---------- begin ----------
  available.forEach(function (name) {
    panes[name] = root.querySelector('[data-ct-pane="' + name + '"]');
    tabs[name] = root.querySelector('[data-ct-tab="' + name + '"]');
    if (panes[name]) state[name] = skeleton(name);
  });
  available = available.filter(function (name) { return panes[name]; });
  if (!available.length) return;

  var tablist = root.querySelector('[role="tablist"]');
  available.forEach(function (name) {
    if (!tabs[name]) return;
    tabs[name].addEventListener('click', function () { select(name, false); });
  });
  if (tablist) {
    tablist.addEventListener('keydown', function (event) {
      var i = available.indexOf(current);
      var to = -1;
      if (event.key === 'ArrowRight') to = (i + 1) % available.length;
      else if (event.key === 'ArrowLeft') to = (i - 1 + available.length) % available.length;
      else if (event.key === 'Home') to = 0;
      else if (event.key === 'End') to = available.length - 1;
      if (to < 0) return;
      event.preventDefault();
      select(available[to], true);
    });
  }

  var wanted = root.getAttribute('data-start') || null;
  if (!wanted) { try { wanted = new URLSearchParams(location.search).get('tab'); } catch (e) { wanted = null; } }
  if (available.indexOf(wanted) < 0) wanted = remembered();
  if (available.indexOf(wanted) < 0) wanted = available[0];
  // Show the chosen tab now; its people load when the panel is on screen.
  available.forEach(function (name) { panes[name].hidden = name !== wanted; });
  current = wanted;
  if (tabs[wanted]) { tabs[wanted].setAttribute('aria-selected', 'true'); tabs[wanted].tabIndex = 0; }
  available.forEach(function (name) { if (name !== wanted && tabs[name]) tabs[name].tabIndex = -1; });

  function start() { if (visible()) select(current, false); }
  if (window.IntersectionObserver) {
    var seen = new IntersectionObserver(function (entries) { if (entries[0].isIntersecting) start(); });
    seen.observe(root);
  }
  start();
  timer = setInterval(function () { if (!document.body.contains(root)) { clearInterval(timer); return; } refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
