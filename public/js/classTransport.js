// The class workspace's Transportation tab (feature class_transport_tabs): School bus and Carpool, each a map and
// the list of this class's students who use that way to school. One request per tab
// (/transportation/class/:id/people.json), made the first time the tab is shown and again every 45 seconds while
// it is on screen. Every name and place goes in with textContent. The map is public/js/classTransportMap.js; the
// shared page bar (listPager.js) is used past 50 rows. The links to the Transportation workspace are drawn by the
// server only for people who may open it; nothing here makes one.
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
  function icon(paths, cls) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    paths.split('|').forEach(function (d) { var p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.appendChild(p); });
    return svg;
  }
  var ICON_SCHOOL = 'M22 10 12 5 2 10l10 5 10-5z|M6 12v5c3 2 9 2 12 0v-5';
  var ICON_HOME = 'M3 11 12 3l9 8|M5 10v10h14V10';
  function time(value) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!m) return '';
    var h = Number(m[1]);
    return ((h % 12) || 12) + ':' + m[2] + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function num(n) { return Number(n).toLocaleString('en-US'); }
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
    var av = el('span', 'ct-av', row.initials || '?');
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
    return (((parts[0] || '')[0] || '') + ((parts.length > 1 ? parts[parts.length - 1][0] : '') || '')).toUpperCase() || '?';
  }
  // A small summary chip: parts are words or { b: number }.
  function chip(parts, cls, title) {
    var c = el('span', 'ct-chip' + (cls ? ' ' + cls : ''));
    parts.forEach(function (part) {
      if (typeof part === 'string') c.appendChild(document.createTextNode(part));
      else c.appendChild(el('b', null, String(part.b)));
    });
    if (title) c.title = title;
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
      if (last.head) listEl.replaceChildren(last.head()); else listEl.replaceChildren();
      rows.forEach(function (item) { listEl.appendChild(last.draw(item)); });
    }
    return {
      show: function (items, draw, head) {
        last = { items: items, draw: draw, head: head };
        if (items.length > PAGE && window.ManagiraPager) {
          if (!pager) pager = window.ManagiraPager.create({ mount: pagerHost, key: key, total: items.length, defaultSize: PAGE, label: 'Students', sizeLabel: 'Per page', onChange: paint });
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
      // Bring the page that holds item i into view (a pin was tapped).
      reveal: function (i) {
        if (pager && i >= 0) pager.goTo(Math.floor(i / pager.state.size) + 1);
      }
    };
  }

  // ---------- the pieces each tab shares ----------
  function skeleton(name) {
    var pane = panes[name];
    var bar = root.querySelector('[data-ct-tools-for="' + name + '"]');
    var s = { name: name, query: '', data: null, json: '', loaded: false, loading: false, hot: '', map: null, list: [] };
    s.bar = bar;
    s.summary = bar.querySelector('[data-ct-summary]');
    s.tools = bar.querySelector('[data-ct-tools]');
    s.input = bar.querySelector('[data-ct-search]');
    s.stateBox = pane.querySelector('[data-ct-state]');
    s.content = pane.querySelector('[data-ct-content]');
    s.listEl = pane.querySelector('[data-ct-list]');
    s.pagerHost = pane.querySelector('[data-ct-pager]');
    s.mapBox = pane.querySelector('[data-ct-map]');
    s.others = pane.querySelector('[data-ct-others]');
    s.othersTitle = s.others.querySelector('[data-ct-others-title]');
    s.othersCount = s.others.querySelector('[data-ct-others-count]');
    s.othersList = s.others.querySelector('[data-ct-others-list]');
    s.othersPagerHost = s.others.querySelector('[data-ct-others-pager]');
    s.rows = paged(s.listEl, s.pagerHost, 'class-transport-' + name);
    s.otherRows = paged(s.othersList, s.othersPagerHost, 'class-transport-others-' + name);
    s.input.addEventListener('input', function () { s.query = s.input.value.trim().toLowerCase(); draw(s); });
    s.others.addEventListener('toggle', function () { if (s.others.open) drawOthers(s); });
    // A tap on a row lights its place on the map; a tap on a pin lights its rows.
    s.listEl.addEventListener('click', function (event) {
      var li = event.target.closest && event.target.closest('li.ct-row');
      if (!li || event.target.closest('button, a')) return;
      pickRow(s, li);
    });
    s.listEl.addEventListener('keydown', function (event) {
      var li = event.target.closest && event.target.closest('li.ct-row');
      if (li && event.target === li && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); pickRow(s, li); }
    });
    return s;
  }
  function ensureMap(s) {
    if (s.map || !window.ClassTransportMap) return;
    s.map = window.ClassTransportMap.create(s.mapBox, { onPick: function (key) { setHot(s, key); } });
  }
  function pickRow(s, li) {
    var keys = (li.getAttribute('data-keys') || '').split(',').filter(Boolean);
    s.listEl.querySelectorAll('.is-hot').forEach(function (n) { n.classList.remove('is-hot'); });
    s.hot = '';
    if (!keys.length) return;
    li.classList.add('is-hot');
    if (s.map) s.map.focus(keys);
  }
  // A pin was tapped: light the rows that use it, on the page that holds the first one.
  function setHot(s, key) {
    s.hot = key;
    var at = s.list.findIndex(function (row) { return rowKeys(s, row).indexOf(key) >= 0; });
    if (at >= 0) s.rows.reveal(at);
    draw(s);
    var first = s.listEl.querySelector('.is-hot');
    if (first && first.scrollIntoView) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (s.map) s.map.focus([key]);
  }
  function rowKeys(s, row) {
    if (s.name === 'bus') return row.stopId ? ['stop:' + row.stopId] : (row.routeId ? ['route:' + row.routeId] : []);
    var keys = (row.pointIds || []).map(function (id) { return 'pin:' + id; });
    if (keys.length) return keys;
    var pins = (s.data && s.data.map && s.data.map.pins) || [];
    return pins.filter(function (p) { return (row.carpoolIds || []).indexOf(p.carpoolId) >= 0; }).map(function (p) { return 'pin:' + p.id; });
  }
  function showState(s, kind, message) {
    s.stateBox.hidden = kind === 'content';
    s.content.hidden = kind !== 'content';
    s.stateBox.replaceChildren();
    if (kind === 'loading') {
      s.stateBox.appendChild(el('span', 'ws-spin'));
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
  function emptyBlock(title) {
    var box = el('div', 'ct-empty');
    box.appendChild(el('strong', null, title));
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
    if (!list.length) s.othersList.replaceChildren(el('li', 'ct-dim', 'No match'));
  }
  function rowShell(s, row) {
    var li = el('li', 'ct-row');
    var keys = rowKeys(s, row);
    if (keys.length) { li.setAttribute('data-keys', keys.join(',')); li.tabIndex = 0; li.classList.add('is-linked'); }
    if (s.hot && keys.indexOf(s.hot) >= 0) li.classList.add('is-hot');
    return li;
  }
  function toolbar(s, total) {
    s.tools.hidden = total < SEARCH_AT;
    if (s.tools.hidden && s.query) { s.query = ''; s.input.value = ''; }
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
      b.title = t.by === 'parent' ? 'A parent said so. Tap to undo.' : t.by === 'ride' ? 'Going another way. Tap to undo.' : 'Tap to undo';
      b.setAttribute('aria-pressed', 'false');
    } else {
      b.textContent = 'Coming';
      b.title = 'Tap to mark as not coming';
      b.setAttribute('aria-pressed', 'true');
    }
    b.setAttribute('aria-label', row.name + ': ' + b.textContent);
    return b;
  }
  function timesCell(row) {
    var cell = el('div', 'ct-cell ct-times');
    cell.setAttribute('data-label', 'Times');
    if (!row.pickup && !row.dropoff) { cell.setAttribute('data-empty', '1'); cell.appendChild(el('span', 'ct-dim', '—')); return cell; }
    cell.title = [row.pickup ? 'To school ' + time(row.pickup) : '', row.dropoff ? 'Home ' + time(row.dropoff) : ''].filter(Boolean).join(' · ');
    var line = el('span', 'ct-times__line');
    if (row.pickup) {
      var a = el('span', 'ct-t');
      a.setAttribute('aria-label', 'To school ' + time(row.pickup));
      a.appendChild(icon(ICON_SCHOOL));
      a.appendChild(document.createTextNode(time(row.pickup)));
      line.appendChild(a);
    }
    if (row.dropoff) {
      var d = el('span', 'ct-t');
      d.setAttribute('aria-label', 'Home ' + time(row.dropoff));
      d.appendChild(icon(ICON_HOME));
      d.appendChild(document.createTextNode(time(row.dropoff)));
      line.appendChild(d);
    }
    cell.appendChild(line);
    return cell;
  }
  function busRow(s, row) {
    var li = rowShell(s, row);
    var who = el('div', 'ct-who');
    who.appendChild(avatar(row));
    var name = el('button', 'ct-name', row.name);
    name.type = 'button';
    name.title = 'Track the bus';
    name.setAttribute('aria-label', 'Bus details for ' + row.name);
    name.addEventListener('click', function (event) { if (typeof window.openStudentTransportModal === 'function') window.openStudentTransportModal(row.id, row.name, event); });
    who.appendChild(name);
    li.appendChild(who);

    var bus = el('div', 'ct-cell ct-cell--bus');
    bus.title = [row.bus ? 'Bus ' + row.bus : '', row.route].filter(Boolean).join(' \u00b7 ');
    bus.appendChild(el('span', null, row.bus ? 'Bus ' + row.bus : '—'));
    if (row.route) bus.appendChild(el('span', 'ct-sub', row.route));
    li.appendChild(bus);

    var stop = el('div', 'ct-cell');
    stop.setAttribute('data-label', 'Stop');
    stop.appendChild(el('span', row.stop ? null : 'ct-dim', row.stop || '—'));
    li.appendChild(stop);

    li.appendChild(timesCell(row));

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
    var off = data.riders.filter(function (r) { return r.today && r.today.state === 'off'; }).length;
    s.summary.replaceChildren(chip([{ b: num(data.riders.length) }, ' of ' + num(data.total) + ' ride'], 'is-main', num(data.riders.length) + ' of ' + num(data.total) + ' students ride the bus'));
    if (data.routes) s.summary.appendChild(chip([{ b: data.routes }, data.routes === 1 ? ' route' : ' routes']));
    if (off) s.summary.appendChild(chip([{ b: off }, ' not coming'], 'is-warn', off + ' not coming today'));
    tabCount('bus', data.riders.length);
    toolbar(s, data.total);
    var list = data.riders.filter(function (r) { return matches([r.name, r.bus ? 'bus ' + r.bus : '', r.route, r.stop].join(' '), s.query); });
    s.list = list;
    s.listEl.className = 'ct-list ct-list--bus';
    if (!list.length) {
      s.pagerHost.hidden = true;
      s.listEl.className = 'ct-list';
      s.listEl.replaceChildren(emptyBlock(data.riders.length ? 'No match' : data.total ? 'No students ride the bus.' : 'No students this term.'));
    } else {
      s.rows.show(list, function (row) { return busRow(s, row); }, function () {
        var head = el('li', 'ct-row ct-row--head');
        head.setAttribute('aria-hidden', 'true');
        BUS_HEAD.forEach(function (label) { head.appendChild(el('span', null, label)); });
        return head;
      });
    }
    s.othersTitle.textContent = ' not on the bus';
    drawOthers(s);
  }

  // ---------- Carpool ----------
  var STATUS_WORD = { on_my_way: 'On the way', arrived: 'Arrived', done: 'Done', cancelled: 'Cancelled', open: 'No driver', asked: 'Asking' };
  var STATUS_TONE = { on_my_way: 'is-live', arrived: 'is-ok', done: 'is-ok', cancelled: 'is-warn', open: 'is-warn', asked: 'is-warn' };
  var OTHER_WORD = { bus: 'Bus', parent: 'Parent', walking: 'Walks' };
  function rideCell(label, cell) {
    var box = el('div', 'ct-ride');
    box.setAttribute('data-label', label);
    if (cell.mode === 'carpool') {
      var line = el('div', 'ct-ride__line');
      if (cell.time) line.appendChild(el('b', null, time(cell.time)));
      if (cell.driver) line.appendChild(document.createTextNode((cell.time ? ' · ' : '') + cell.driver));
      box.appendChild(line);
      var badge = cell.warning === 'late' ? ['Late', 'is-warn'] : cell.warning === 'no_driver' ? ['No driver', 'is-warn'] : STATUS_WORD[cell.status] ? [STATUS_WORD[cell.status], STATUS_TONE[cell.status] || ''] : null;
      if (badge) box.appendChild(el('span', 'ct-badge ' + badge[1], badge[0]));
    } else if (OTHER_WORD[cell.mode]) {
      box.appendChild(el('span', 'ct-dim', OTHER_WORD[cell.mode]));
    } else {
      box.appendChild(el('span', 'ct-dim', '—'));
    }
    return box;
  }
  function carpoolRow(s, row) {
    var li = rowShell(s, row);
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
    li.appendChild(rideCell('To school', row.am));
    li.appendChild(rideCell('Home', row.pm));
    return li;
  }
  function carpoolRuns(data) {
    var seen = {};
    var runs = [];
    data.students.forEach(function (st) {
      [st.am, st.pm].forEach(function (cell) {
        if (cell && cell.runId && !seen[cell.runId]) { seen[cell.runId] = 1; runs.push({ runId: cell.runId, name: cell.name }); }
      });
    });
    return runs;
  }
  function drawCarpool(s) {
    var data = s.data;
    s.summary.replaceChildren(chip([{ b: num(data.students.length) }, ' of ' + num(data.total) + ' ride'], 'is-main', num(data.students.length) + ' of ' + num(data.total) + ' students are in a carpool'));
    if (data.warnings) s.summary.appendChild(chip([{ b: data.warnings }, ' flagged'], 'is-warn', data.warnings + ' late or without a driver'));
    var ways = [];
    if (data.otherWays && data.otherWays.parent) ways.push(data.otherWays.parent + ' parent');
    if (data.otherWays && data.otherWays.walking) ways.push(data.otherWays.walking + ' walking');
    if (ways.length) s.summary.appendChild(chip([ways.join(' · ')], '', 'Other ways today'));
    tabCount('carpool', data.students.length);
    toolbar(s, data.total);
    var list = data.students.filter(function (r) { return matches([r.name].concat(r.carpools).join(' '), s.query); });
    s.list = list;
    s.listEl.className = 'ct-list ct-list--carpool';
    if (!list.length) {
      s.pagerHost.hidden = true;
      s.listEl.className = 'ct-list';
      s.listEl.replaceChildren(emptyBlock(data.students.length ? 'No match' : data.total ? 'No students in carpools.' : 'No students this term.'));
    } else {
      s.rows.show(list, function (row) { return carpoolRow(s, row); }, function () {
        var head = el('li', 'ct-row ct-row--head');
        head.setAttribute('aria-hidden', 'true');
        ['Student', 'Carpool', 'To school', 'Home'].forEach(function (label) { head.appendChild(el('span', null, label)); });
        return head;
      });
    }
    s.othersTitle.textContent = ' not in a carpool';
    drawOthers(s);
  }

  // ---------- drawing and loading ----------
  function draw(s) { if (!s.data) return; if (s.name === 'bus') drawBus(s); else drawCarpool(s); }
  function tabCount(name, n) { if (tabs[name]) { var c = tabs[name].querySelector('.ct-tab__n'); if (c) c.textContent = num(n); } }
  // The map follows the data; it is made the first time the tab is shown.
  function paintMap(s) {
    ensureMap(s);
    if (!s.map || !s.data) return;
    if (s.name === 'bus') s.map.set('bus', s.data.map || { routes: [] });
    else s.map.set('carpool', Object.assign({ runs: carpoolRuns(s.data) }, s.data.map || { pins: [] }));
  }
  function load(s, forced) {
    if (s.loading) return;
    s.loading = true;
    if (!s.loaded || forced) showState(s, 'loading');
    fetchTab(s.name).then(function (data) {
      s.loading = false;
      var json = JSON.stringify(data);
      if (!s.loaded || forced || json !== s.json) {
        var firstTime = !s.loaded;
        s.data = data;
        s.json = json;
        s.loaded = true;
        if (data.enabled === false) {
          s.stateBox.hidden = false;
          s.content.hidden = true;
          s.stateBox.replaceChildren(emptyBlock('Not turned on.'));
          return;
        }
        showState(s, 'content');
        draw(s);
        paintMap(s);
        if (firstTime && s.map) s.map.show();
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
      if (state[key]) state[key].bar.hidden = !on;
      if (tabs[key]) { tabs[key].setAttribute('aria-selected', String(on)); tabs[key].tabIndex = on ? 0 : -1; }
    });
    if (focus && tabs[name]) tabs[name].focus();
    if (visible()) {
      var s = state[name];
      ensureMap(s);
      load(s, false);
      if (s.map) s.map.show();
    }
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
  // Show the chosen tab now; its people and map load when the panel is on screen.
  available.forEach(function (name) { panes[name].hidden = name !== wanted; state[name].bar.hidden = name !== wanted; });
  current = wanted;
  available.forEach(function (name) { if (tabs[name]) { tabs[name].setAttribute('aria-selected', String(name === wanted)); tabs[name].tabIndex = name === wanted ? 0 : -1; } });

  function start() { if (visible()) select(current, false); }
  if (window.IntersectionObserver) {
    var seen = new IntersectionObserver(function (entries) { if (entries[0].isIntersecting) start(); });
    seen.observe(root);
  }
  start();
  timer = setInterval(function () { if (!document.body.contains(root)) { clearInterval(timer); return; } refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
