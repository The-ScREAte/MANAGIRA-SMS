/* Finance › Families (feature finance_simple): the list of every student with a bill, the school's
   numbers, what needs attention, and the student's side panel. Whole-school data comes as compact
   rows (#ffData) and is drawn here, 20 at a time. Uses window.FS (financeSimple.js). */
(function () {
  'use strict';
  var FSx = window.FS;
  var dataEl = document.getElementById('ffData');
  if (!dataEl || !FSx) return;
  var D = JSON.parse(dataEl.textContent || '{}');
  var rows = D.rows || [], can = D.can || {}, flags = D.flags || {};
  var BASE = '/account/settings';
  var $ = function (id) { return document.getElementById(id); };
  var esc = FSx.esc, money = FSx.money;

  var S = { q: '', seg: rows.some(function (r) { return r.o > 0.004; }) ? 'owes' : 'all', cls: '', attn: '', aging: '', sort: { key: 'o', dir: 'down' }, sel: {} };
  var matches = [], pager = null, moreCache = null, byId = {};
  rows.forEach(function (r) { byId[r.id] = r; });

  /* ---------- small helpers ---------- */
  // Short dates: "Dec 21", and the year only when it isn't this year ("May 31, 2027").
  function day(d) {
    d = String(d || '').slice(0, 10); if (!d) return '';
    var x = new Date(d + 'T00:00:00Z'); if (isNaN(x)) return d;
    var o = { month: 'short', day: 'numeric', timeZone: 'UTC' };
    if (x.getUTCFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return x.toLocaleDateString('en-US', o);
  }
  var longDay = day;
  function owes(r) { return r.o > 0.004; }
  function status(r) {
    if (!owes(r)) return { t: 'Paid', c: 'is-paid' };
    if (r.d > 0) return { t: 'Overdue ' + r.d + (r.d === 1 ? ' day' : ' days'), c: 'is-late' };
    if (r.p > 0) return { t: r.nd ? 'Part paid · due ' + day(r.nd) : 'Part paid', c: 'is-part' };
    return { t: r.nd ? 'Due ' + day(r.nd) : 'Owes', c: 'is-owes' };
  }
  function bucket(r) { return r.d <= 0 ? -1 : r.d <= 30 ? 0 : r.d <= 60 ? 1 : r.d <= 90 ? 2 : 3; }
  var BUCKETS = ['1–30 days', '31–60 days', '61–90 days', 'Over 90 days'];
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function initials(r) { return r.i || '?'; }
  function avatar(r) { return '<span class="fs-av">' + (r.img ? '<img src="' + esc(r.img) + '" alt="" loading="lazy" data-ff-photo>' : '') + esc(initials(r)) + '</span>'; }
  function safeCell(v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; }

  /* ---------- the four numbers ---------- */
  function drawNumbers() {
    var n = D.numbers || {};
    var pct = n.billed > 0 ? Math.round(n.collected / n.billed * 100) : 0;
    var m = function (v) { return '<em class="fs-inl" data-fs-money>' + esc(money(v)) + '</em>'; }; // amounts hide with the eye
    var items = [
      ['Billed', money(n.billed), 'All bills in this term', ''],
      ['Collected', money(n.collected), pct + '% of billed', 'is-good'],
      // Money still owed counts dates that haven't come yet (installments, a yearly agreement, a repeating bill): say how much of it is due so far.
      ['Still owed', money(n.owed), esc(plural(n.owedStudents, 'student owes', 'students owe')) + (n.owed - n.owedNow > 0.004 ? ' · ' + m(n.owedNow) + ' due so far' : '') + (n.credit > 0 ? ' · ' + m(n.credit) + ' held as credit' : ''), '', true],
      ['Late 30+ days', money(n.over30), n.over30Students ? plural(n.over30Students, 'student', 'students') + ' · 30+ days late' : 'Nothing 30+ days late', n.over30 > 0 ? 'is-bad' : '']
    ];
    $('ffNums').innerHTML = items.map(function (i) { return '<div class="fs-num ' + i[3] + '"><span>' + i[0] + '</span><b data-fs-money>' + esc(i[1]) + '</b><small>' + (i[4] ? i[2] : esc(i[2])) + '</small></div>'; }).join('');
  }

  /* ---------- needs attention ---------- */
  function drawAttn() {
    var late = 0, ap = 0, ag = 0;
    rows.forEach(function (r) { if (owes(r) && r.d >= 30) late++; if (r.af) ap++; if (r.ag) ag++; });
    var chips = [];
    if (late) chips.push(['late30', 'Overdue 30+ days', late, 'is-bad']);
    if (flags.autopay && ap) chips.push(['autopay', 'Autopay didn’t go through', ap, 'is-warn']);
    if (flags.agreements && ag) chips.push(['agree', 'Agreements not signed', ag, 'is-warn']);
    chips = chips.slice(0, 2);
    $('ffAttn').innerHTML = chips.map(function (c) {
      return '<button type="button" class="fs-chip ' + c[3] + '" data-attn="' + c[0] + '" aria-pressed="' + (S.attn === c[0]) + '">' + esc(c[1]) + ' <i>' + c[2] + '</i></button>';
    }).join('');
    $('ffAttn').hidden = !chips.length;
  }
  $('ffAttn').addEventListener('click', function (e) {
    var b = e.target.closest('[data-attn]'); if (!b) return;
    var k = b.getAttribute('data-attn');
    S.attn = S.attn === k ? '' : k;
    if (S.attn) setSeg('all');
    drawAttn(); refilter();
  });

  /* ---------- filters ---------- */
  function setSeg(v) {
    S.seg = v;
    Array.prototype.forEach.call($('ffSeg').querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-seg') === v)); });
    if (v !== 'overdue') S.aging = '';
  }
  function matchesRow(r) {
    if (S.seg === 'owes' && !owes(r)) return false;
    if (S.seg === 'overdue' && !(owes(r) && r.d > 0)) return false;
    if (S.seg === 'paid' && owes(r)) return false;
    if (S.cls && String(r.ci) !== S.cls) return false;
    if (S.attn === 'late30' && !(owes(r) && r.d >= 30)) return false;
    if (S.attn === 'autopay' && !r.af) return false;
    if (S.attn === 'agree' && !r.ag) return false;
    if (S.aging !== '' && bucket(r) !== Number(S.aging)) return false;
    if (S.q) {
      var hay = (r.n + ' ' + r.sid + ' ' + r.pa.join(' ')).toLowerCase();
      if (hay.indexOf(S.q) < 0) return false;
    }
    return true;
  }
  function sorted(list) {
    var k = S.sort.key, dir = S.sort.dir === 'up' ? 1 : -1;
    return list.sort(function (a, b) {
      var x = k === 'n' ? a.n.toLowerCase() : a[k], y = k === 'n' ? b.n.toLowerCase() : b[k];
      if (x < y) return -dir; if (x > y) return dir;
      return a.n.toLowerCase() < b.n.toLowerCase() ? -1 : 1;
    });
  }
  function refilter() {
    matches = sorted(rows.filter(matchesRow));
    drawAging();
    if (pager) pager.setTotal(matches.length); else draw();
    drawBulk();
  }
  function drawAging() {
    var box = $('ffAging');
    if (S.seg !== 'overdue') { box.hidden = true; return; }
    var counts = [0, 0, 0, 0];
    var saveAging = S.aging; S.aging = '';
    rows.forEach(function (r) { if (matchesRow(r) && bucket(r) >= 0) counts[bucket(r)]++; });
    S.aging = saveAging;
    box.hidden = false;
    box.innerHTML = '<span>How late</span>' + BUCKETS.map(function (t, i) {
      return '<button type="button" class="fs-chip' + (counts[i] ? '' : '') + '" data-age="' + i + '" aria-pressed="' + (String(S.aging) === String(i)) + '">' + t + ' <i>' + counts[i] + '</i></button>';
    }).join('');
  }
  $('ffAging').addEventListener('click', function (e) {
    var b = e.target.closest('[data-age]'); if (!b) return;
    var v = b.getAttribute('data-age'); S.aging = String(S.aging) === v ? '' : v; refilter();
  });

  /* ---------- the list ---------- */
  function draw(state) {
    var st = state || (pager && pager.state) || { page: 1, size: 20 };
    var from = (st.page - 1) * st.size, page = matches.slice(from, from + st.size);
    var body = $('ffBody');
    if (!matches.length) {
      body.innerHTML = '<tr><td colspan="7"><p class="fs-empty">' + (rows.length ? 'Nobody matches. Try another filter.' : 'No bills yet for this period. Use + New bill to send the first one.') + '</p></td></tr>';
    } else {
      body.innerHTML = page.map(function (r) {
        var s = status(r), sub = r.pa.length ? r.pa.slice(0, 2).join(', ') + (r.pa.length > 2 ? ' +' + (r.pa.length - 2) : '') : 'No parent on file';
        var tags = (r.ap ? '<span class="fs-tag">Autopay</span>' : '') + (r.af ? '<span class="fs-tag is-bad">Autopay failed</span>' : '') + (r.sh ? '<span class="fs-tag">Shared</span>' : '') + (r.ag ? '<span class="fs-tag is-bad">Not signed</span>' : '');
        return '<tr' + (can.detail ? ' data-open="' + r.id + '" tabindex="0"' : '') + '>' +
          '<td class="ff-check"><input type="checkbox" data-sel="' + r.id + '" aria-label="Select ' + esc(r.n) + '"' + (S.sel[r.id] ? ' checked' : '') + '></td>' +
          '<td><div class="fs-who">' + avatar(r) + '<span><b>' + esc(r.n) + '</b><small>' + esc(sub) + (r.sid ? ' · ' + esc(r.sid) : '') + tags + '</small></span></div></td>' +
          '<td class="ff-hide-sm">' + esc(r.c || '—') + '</td>' +
          '<td class="n ff-hide-sm" data-fs-money>' + money(r.b) + '</td><td class="n ff-hide-sm" data-fs-money>' + money(r.p) + '</td>' +
          '<td class="n' + (owes(r) ? ' is-owes' : '') + '" data-fs-money><b>' + money(r.o) + '</b></td>' +
          '<td><span class="fs-pill ' + s.c + '">' + esc(s.t) + '</span></td></tr>';
      }).join('');
    }
    var all = $('ffCheckAll');
    all.checked = page.length > 0 && page.every(function (r) { return S.sel[r.id]; });
    drawBulk();
  }
  function drawSortMarks() {
    Array.prototype.forEach.call(document.querySelectorAll('.ff-sort'), function (b) {
      if (b.getAttribute('data-sort') === S.sort.key) b.setAttribute('data-on', S.sort.dir); else b.removeAttribute('data-on');
    });
  }
  document.querySelector('#ffTable thead').addEventListener('click', function (e) {
    var b = e.target.closest('.ff-sort'); if (!b) return;
    var k = b.getAttribute('data-sort');
    S.sort = S.sort.key === k ? { key: k, dir: S.sort.dir === 'up' ? 'down' : 'up' } : { key: k, dir: k === 'n' ? 'up' : 'down' };
    drawSortMarks(); refilter();
  });
  $('ffBody').addEventListener('click', function (e) {
    if (e.target.closest('[data-sel]')) {
      var cb = e.target.closest('[data-sel]'); if (cb.checked) S.sel[cb.getAttribute('data-sel')] = 1; else delete S.sel[cb.getAttribute('data-sel')];
      draw(); return;
    }
    var tr = e.target.closest('tr[data-open]'); if (tr) openStudent(Number(tr.getAttribute('data-open')));
  });
  $('ffBody').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var tr = e.target.closest('tr[data-open]'); if (tr) openStudent(Number(tr.getAttribute('data-open')));
  });
  $('ffCheckAll').addEventListener('change', function () {
    var st = pager.state, page = matches.slice((st.page - 1) * st.size, st.page * st.size), on = this.checked;
    page.forEach(function (r) { if (on) S.sel[r.id] = 1; else delete S.sel[r.id]; });
    draw();
  });

  /* ---------- controls ---------- */
  var timer;
  $('ffSearch').addEventListener('input', function () { clearTimeout(timer); var v = this.value.trim().toLowerCase(); timer = setTimeout(function () { S.q = v; refilter(); }, 150); });
  $('ffSeg').addEventListener('click', function (e) { var b = e.target.closest('[data-seg]'); if (!b) return; setSeg(b.getAttribute('data-seg')); S.attn = ''; drawAttn(); refilter(); });
  (D.classes || []).forEach(function (c) { var o = document.createElement('option'); o.value = c.id; o.textContent = c.name; $('ffClass').appendChild(o); });
  $('ffClass').addEventListener('change', function () { S.cls = this.value; refilter(); });
  $('ffPeriod').addEventListener('change', function () {
    var u = new URL(location.href); u.searchParams.delete('year'); u.searchParams.delete('term');
    new URLSearchParams(this.value || '').forEach(function (v, k) { if (v) u.searchParams.set(k, v); });
    location.href = u.href;
  });

  /* ---------- picking rows and the bulk bar ---------- */
  function selectedIds() { return Object.keys(S.sel).map(Number); }
  function drawBulk() {
    var n = selectedIds().length, bar = $('ffBulk');
    bar.hidden = n === 0;
    if (!n) return;
    $('ffBulkCount').textContent = plural(n, 'student', 'students') + ' selected';
    var more = $('ffSelectAll'), st = pager && pager.state;
    var pageAll = st && matches.slice((st.page - 1) * st.size, st.page * st.size).every(function (r) { return S.sel[r.id]; });
    if (pageAll && matches.length > n && matches.length > (st ? st.size : 20)) { more.hidden = false; more.textContent = 'Select all ' + matches.length + ' that match'; } else more.hidden = true;
  }
  $('ffSelectAll').addEventListener('click', function () { matches.forEach(function (r) { S.sel[r.id] = 1; }); draw(); });
  $('ffBulkClear').addEventListener('click', function () { S.sel = {}; draw(); });
  $('ffBulkDownload').addEventListener('click', function () { download(selectedIds()); });
  function download(ids) {
    var list = ids && ids.length ? ids.map(function (i) { return byId[i]; }).filter(Boolean) : matches;
    var head = ['Student', 'Student ID', 'Class', 'Parents', 'Billed', 'Paid', 'Owes', 'Status', 'Days overdue'];
    var lines = [head.map(safeCell).join(',')].concat(list.map(function (r) {
      return [r.n, r.sid, r.c, r.pa.join('; '), r.b.toFixed(2), r.p.toFixed(2), r.o.toFixed(2), status(r).t, r.d > 0 ? r.d : 0].map(safeCell).join(',');
    }));
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'families.csv'; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    FSx.toast('Downloaded ' + plural(list.length, 'student', 'students') + '.');
  }
  if ($('ffBulkRequest')) $('ffBulkRequest').addEventListener('click', function () { openRequest(selectedIds()); });

  /* ---------- More ---------- */
  var menu = $('ffMenu');
  var items = [];
  if (can.recovery) items.push(['email', 'Email parents', 'Your own message to families that owe']);
  items.push(['download', 'Download', 'A CSV of the list']);
  if (can.recovery) items.push(['reports', 'Reports', 'Save a PDF or CSV report, and see saved ones']);
  menu.innerHTML = items.map(function (i) { return '<button type="button" role="menuitem" data-more="' + i[0] + '">' + esc(i[1]) + (i[2] ? '<small>' + esc(i[2]) + '</small>' : '') + '</button>'; }).join('');
  $('ffMoreBtn').addEventListener('click', function (e) { e.stopPropagation(); menu.hidden = !menu.hidden; this.setAttribute('aria-expanded', String(!menu.hidden)); });
  document.addEventListener('click', function (e) { if (!e.target.closest('#ffMore')) { menu.hidden = true; $('ffMoreBtn').setAttribute('aria-expanded', 'false'); } });
  menu.addEventListener('click', function (e) {
    var b = e.target.closest('[data-more]'); if (!b) return; menu.hidden = true;
    var k = b.getAttribute('data-more');
    if (k === 'download') download(selectedIds());
    else if (k === 'email') openEmail(selectedIds().length ? selectedIds() : defaultIds(), false);
    else if (k === 'reports') openReports();
  });
  function defaultIds() { return matches.filter(owes).map(function (r) { return r.id; }); }

  /* ---------- the second side panel ---------- */
  function openPanel(o) {
    $('ffPanelTitle').textContent = o.title; $('ffPanelSub').textContent = o.sub || '';
    $('ffPanelBody').innerHTML = o.body; $('ffPanelFoot').innerHTML = o.foot || '';
    FSx.open('ffPanel');
  }
  function closePanelBtn() { return '<button type="button" class="fs-btn" data-fs-close>Close</button>'; }
  function cancelBtn() { return '<button type="button" class="fs-btn" data-fs-close>Cancel</button>'; }
  function loadMore() {
    if (moreCache) return Promise.resolve(moreCache);
    return FSx.get(BASE + '/finance/families/more.json').then(function (r) { if (r && r.success) moreCache = r; return r; });
  }

  // Email a payment request: one email per family, using the same route as the student's panel.
  function openRequest(ids) {
    var list = ids.map(function (i) { return byId[i]; }).filter(function (r) { return r && owes(r); });
    var skipped = ids.length - list.length;
    if (!list.length) { FSx.toast('Nobody in this list owes anything.', false); return; }
    var capped = list.slice(0, 100);
    openPanel({
      title: 'Email a payment request', sub: plural(capped.length, 'family', 'families'),
      body: '<p>Each family gets one email listing what is owed for ' + (capped.length === 1 ? esc(capped[0].n) : 'their child') + ' and a link to pay.</p>' +
        '<p class="fs-muted">A family asked in the last hour is skipped.' + (skipped ? ' ' + plural(skipped, 'student', 'students') + ' who owe nothing will not be emailed.' : '') + (list.length > 100 ? ' The first 100 go now; send the rest afterwards.' : '') + '</p><div id="ffReqOut"></div>',
      foot: cancelBtn() + '<button type="button" class="fs-btn is-primary" id="ffReqGo">Send ' + plural(capped.length, 'email', 'emails') + '</button>'
    });
    $('ffReqGo').addEventListener('click', function () {
      var go = this; go.disabled = true; go.textContent = 'Sending…';
      var ok = 0, problems = [], i = 0;
      function next() {
        if (i >= capped.length) {
          go.textContent = 'Done';
          $('ffReqOut').innerHTML = '<p class="fs-flash ' + (ok ? 'is-ok' : 'is-bad') + '">' + plural(ok, 'request', 'requests') + ' sent.</p>' + (problems.length ? '<div class="fs-sec"><h3>Not sent</h3>' + problems.map(function (p) { return '<div class="fs-line"><span>' + esc(p[0]) + '<small>' + esc(p[1]) + '</small></span></div>'; }).join('') + '</div>' : '');
          FSx.toast(plural(ok, 'payment request', 'payment requests') + ' sent.', ok > 0); return;
        }
        var r = capped[i++];
        FSx.post(BASE + '/finance/students/' + r.id + '/request', {}).then(function (res) { if (res && res.success) ok++; else problems.push([r.n, (res && res.message) || 'Not sent']); $('ffReqGo').textContent = 'Sending ' + i + ' of ' + capped.length + '…'; next(); });
      }
      next();
    });
  }

  // Email parents with the school's own message, and who can be emailed.
  function openEmail(ids, viewOnly) {
    openPanel({ title: viewOnly ? 'Who can be emailed' : 'Email parents', sub: 'Loading…', body: '<p class="fs-muted">Loading…</p>' });
    loadMore().then(function (m) {
      if (!m || !m.success) { openPanel({ title: 'Email parents', body: '<p class="fs-flash is-bad">That didn’t load. Try again.</p>', foot: closePanelBtn() }); return; }
      var want = {}; ids.forEach(function (i) { want[i] = 1; });
      var rec = m.recipients.filter(function (r) { return want[r.id]; });
      var ready = rec.filter(function (r) { return r.status === 'ready'; }).length;
      var noParent = rec.filter(function (r) { return r.status === 'missing_guardian'; }).length;
      var noEmail = rec.filter(function (r) { return r.status === 'missing_email'; }).length;
      var notOwing = ids.length - rec.length;
      var body = '';
      if (!viewOnly) {
        body += '<div class="fs-field"><label for="ffSub">Subject</label><input id="ffSub" value="Balance due for {Student Name}"></div>' +
          '<div class="fs-field"><label for="ffMsg">Message</label><textarea id="ffMsg" rows="7">Hi {Guardian Name},\n\n{Student Name} currently has an outstanding balance of {Outstanding Amount}.\n\nPlease review and settle this balance as soon as possible.\n\nRegards,\n{School Name} Finance Office</textarea>' +
          '<small>You can use {Guardian Name}, {Student Name}, {Outstanding Amount}, {Bill Name}, {Due Date}, {Days Overdue}, {School Name}, {Class}, {Term Name}.</small></div>' +
          '<label class="fs-opt" style="display:flex;gap:8px;align-items:center;position:relative"><input type="checkbox" id="ffLink" checked style="position:static;opacity:1;pointer-events:auto"> <span>Include a link to pay</span></label>';
      }
      body += '<div class="fs-nums is-3"><div class="fs-num is-good"><span>Ready</span><b>' + ready + '</b></div><div class="fs-num"><span>No email</span><b>' + noEmail + '</b></div><div class="fs-num"><span>No parent</span><b>' + noParent + '</b></div></div>' +
        (notOwing > 0 ? '<p class="fs-muted">' + plural(notOwing, 'student', 'students') + ' in this list owe nothing and are left out.</p>' : '') +
        '<div class="fs-sec"><h3>Who gets it</h3><div class="ff-list">' + (rec.length ? rec.map(function (r) {
          var flag = r.status === 'ready' ? '<span class="fs-pill is-paid">Ready</span>' : r.status === 'missing_email' ? '<span class="fs-pill is-part">No email</span>' : '<span class="fs-pill is-late">No parent</span>';
          return '<div class="ff-recip"><span><b>' + esc(r.student) + '</b><small>' + esc(r.parent || 'No parent on file') + (r.email ? ' · ' + esc(r.email) : '') + ' · ' + money(r.owes) + '</small></span>' + flag +
            (!viewOnly && r.status !== 'ready' ? '<input type="email" data-manual="' + r.id + '" placeholder="Type an email to use for this family" aria-label="Email for ' + esc(r.student) + '">' : '') + '</div>';
        }).join('') : '<p class="fs-empty">Nobody here owes money.</p>') + '</div></div>';
      openPanel({ title: viewOnly ? 'Who can be emailed' : 'Email parents', sub: plural(rec.length, 'student', 'students'), body: body,
        foot: viewOnly ? closePanelBtn() : cancelBtn() + '<button type="button" class="fs-btn is-primary" id="ffMailGo">Send to ' + plural(rec.length, 'family', 'families') + '</button>' });
      if (viewOnly) return;
      $('ffMailGo').addEventListener('click', function () {
        var go = this, manual = {};
        Array.prototype.forEach.call(document.querySelectorAll('[data-manual]'), function (inp) { if (inp.value.trim()) manual[inp.getAttribute('data-manual')] = { guardian_name: 'Parent', email: inp.value.trim() }; });
        if (!rec.length) return;
        go.disabled = true; go.textContent = 'Sending…';
        FSx.post(BASE + '/finance/families/email-parents', { studentIds: rec.map(function (r) { return r.id; }), subject: $('ffSub').value, body: $('ffMsg').value, includePaymentLink: $('ffLink').checked, manual: manual }).then(function (res) {
          FSx.toast((res && res.message) || 'Done.', res && res.success); go.disabled = false; go.textContent = 'Send to ' + plural(rec.length, 'family', 'families');
          if (res && res.success) FSx.close();
        });
      });
    });
  }

  // Save a report
  function openReport() {
    var ids = selectedIds().length ? selectedIds() : matches.filter(owes).map(function (r) { return r.id; });
    openPanel({
      title: 'Save a report', sub: plural(ids.length, 'student', 'students'),
      body: '<div class="fs-field"><label for="ffRTitle">Report name</label><input id="ffRTitle" value="Overdue balances"></div>' +
        '<div class="fs-row2"><div class="fs-field"><label for="ffRPeriod">Period</label><input id="ffRPeriod" placeholder="Optional, e.g. Fall 2026" value="' + esc(String(D.period || '').replace(/^This term · /, '')) + '"></div>' +
        '<div class="fs-field"><label for="ffRFormat">Format</label><select id="ffRFormat"><option value="pdf">PDF</option><option value="csv">CSV</option></select></div></div>' +
        '<div class="fs-field"><span class="fs-label">Include</span><div class="fs-checks"><label><input type="checkbox" data-sec value="summary" checked> Summary</label><label><input type="checkbox" data-sec value="rows" checked> Student rows</label><label><input type="checkbox" data-sec value="bill_breakdown" checked> Bill breakdown</label><label><input type="checkbox" data-sec value="email_readiness"> Email readiness</label></div></div>' +
        '<div class="fs-field"><label for="ffRNotes">Notes</label><textarea id="ffRNotes" rows="3" placeholder="Optional"></textarea></div>',
      foot: cancelBtn() + '<button type="button" class="fs-btn is-primary" id="ffRGo">Save report</button>'
    });
    $('ffRGo').addEventListener('click', function () {
      var go = this; if (!ids.length) { FSx.toast('Nobody to put in the report.', false); return; }
      go.disabled = true; go.textContent = 'Saving…';
      var secs = Array.prototype.filter.call(document.querySelectorAll('[data-sec]'), function (c) { return c.checked; }).map(function (c) { return c.value; });
      FSx.post(BASE + '/finance/families/report', { studentIds: ids, title: $('ffRTitle').value, period: $('ffRPeriod').value, format: $('ffRFormat').value, sections: secs, notes: $('ffRNotes').value }).then(function (res) {
        moreCache = null; FSx.toast((res && res.message) || 'Saved.', res && res.success); go.disabled = false; go.textContent = 'Save report';
        if (res && res.success) openReports();
      });
    });
  }
  function openReports() {
    openPanel({ title: 'Reports', body: '<p class="fs-muted">Loading…</p>' });
    moreCache = null;
    loadMore().then(function (m) {
      var list = (m && m.reports) || [];
      openPanel({ title: 'Reports', sub: plural(list.length, 'report', 'reports'),
        body: list.length ? '<div class="fs-sec">' + list.map(function (r) {
          return '<div class="fs-line"><span>' + esc(r.title) + '<small>' + esc(longDay(r.at)) + (r.by ? ' · ' + esc(r.by) : '') + ' · ' + plural(r.count, 'student', 'students') + ' · ' + money(r.owed) + '</small></span><span class="ff-chips">' +
            '<a class="fs-link" target="_blank" rel="noopener" href="' + BASE + '/finance/arrears/reports/' + r.id + '/view">View</a>' +
            '<a class="fs-link" href="' + BASE + '/finance/arrears/reports/' + r.id + '/download">Download</a>' +
            '<button type="button" class="fs-link" data-rdel="' + r.id + '">Delete</button></span></div>';
        }).join('') + '</div>' : '<p class="fs-empty">No saved reports yet.</p>',
        foot: closePanelBtn() + '<button type="button" class="fs-btn is-primary" id="ffNewReport">Save a new report</button>' });
      $('ffNewReport').addEventListener('click', openReport);
      Array.prototype.forEach.call(document.querySelectorAll('[data-rdel]'), function (b) {
        b.addEventListener('click', function () {
          if (!window.confirm('Delete this report?')) return;
          FSx.post(BASE + '/finance/families/report/' + b.getAttribute('data-rdel') + '/delete', {}).then(function (res) { FSx.toast((res && res.message) || 'Deleted.', res && res.success); openReports(); });
        });
      });
    });
  }

  /* ---------- a student's side panel ---------- */
  var current = null;
  function openStudent(id) {
    var r = byId[id]; if (!r) return;
    current = { id: id, row: r };
    $('ffStudentName').textContent = r.n;
    $('ffStudentSub').textContent = [r.c, r.sid].filter(Boolean).join(' · ');
    $('ffStudentBody').innerHTML = '<p class="fs-muted">Loading…</p>';
    $('ffStudentFoot').innerHTML = '';
    FSx.open('ffStudent');
    FSx.get(BASE + '/finance/students/' + id + '/detail.json').then(function (d) {
      if (!d || d.error || !d.bills) { $('ffStudentBody').innerHTML = '<p class="fs-flash is-bad">' + esc((d && (d.error || d.message)) || 'That didn’t load. Try again.') + '</p>'; return; }
      drawStudent(d, r);
    });
  }
  function drawStudent(d, r) {
    var h = '<div class="fs-nums is-3"><div class="fs-num"><span>Billed</span><b data-fs-money>' + money(r.b) + '</b></div><div class="fs-num is-good"><span>Paid</span><b data-fs-money>' + money(r.p) + '</b></div><div class="fs-num ' + (owes(r) ? 'is-bad' : '') + '"><span>Owes</span><b data-fs-money>' + money(r.o) + '</b>' + (d.credit > 0 ? '<small>' + money(d.credit) + ' credit</small>' : '') + '</div></div>';
    if (r.pa.length) h += '<div class="fs-sec"><h3>Parents</h3><div>' + esc(r.pa.join(', ')) + '</div></div>';
    // autopay
    if (flags.autopay) {
      var ap = d.autopay || [];
      h += '<div class="fs-sec"><h3>Automatic payments</h3>' + (ap.length ? ap.map(function (a) { return '<div class="fs-line"><span>' + esc(a.parent) + '<small>' + esc(a.card || 'Saved card') + (a.kinds ? ' · only ' + esc(a.kinds.toLowerCase()) : '') + '</small></span><span><span class="fs-pill is-paid">On</span>' + (a.required ? ' <span class="fs-pill is-part">Required</span>' : '') + ' <button type="button" class="fs-link" data-autopay-off="' + Number(a.guardianId) + '" data-student="' + Number(r.id) + '">Turn off</button></span></div>'; }).join('') : '<div class="fs-muted">Not turned on. A parent can turn it on from their Finance page.</div>') + (r.af ? '<div class="fs-flash is-bad">A recent automatic payment didn’t go through. The family was told.</div>' : '') + '</div>';
    }
    // payments a parent started that haven't cleared (a bank debit takes days): not counted yet
    if ((d.onTheWay || []).length) {
      h += '<div class="fs-sec"><h3>On its way</h3>' + d.onTheWay.map(function (w) {
        var note = w.verify
          ? (w.parent ? esc(w.parent) : 'The parent') + ' needs to confirm the bank account with two small deposits (1 to 2 business days). Nothing for you to do: the bill stays unpaid until the bank clears it.'
          : (w.bank ? 'Bank payment' : 'Payment') + (w.parent ? ' from ' + esc(w.parent) : '') + (w.since ? ' · started ' + esc(day(w.since)) : '') + ' · counts once it clears' + (w.bank ? ' (a few business days)' : '');
        return '<div class="fs-line"><span>' + esc(w.bill) + '<small>' + note + '</small></span><span class="n" data-fs-money>' + money(w.amount) + '</span></div>';
      }).join('') + '</div>';
    }
    // bills: what is owed first, soonest date at the top; paid ones after
    var shownBills = d.bills.slice().sort(function (x, y) {
      var ox = Number(x.balance || 0) > 0.004 ? 0 : 1, oy = Number(y.balance || 0) > 0.004 ? 0 : 1;
      if (ox !== oy) return ox - oy;
      return String(x.due_date || '9999').localeCompare(String(y.due_date || '9999'));
    });
    // A family's request for installments, or a plan waiting for them to accept (feature paygira_installment_requests).
    if (d.installments && d.installments.length) {
      h += '<div class="fs-sec"><h3>Installments</h3>' + d.installments.map(function (r) {
        return '<div class="fs-line"><span>' + (r.status === 'offered' ? 'Plan sent, waiting for the family' : 'Asked to pay in installments') + '<small>' + r.parts + ' payments · <span data-fs-money>' + money(r.owed) + '</span> owed' + (r.parent ? ' · ' + esc(r.parent) : '') + '</small></span><span class="n"><a class="fs-link" data-fs-go href="/account/settings/finance?section=bills&request=' + r.id + '">Review</a></span></div>';
      }).join('') + '</div>';
    }
    h += '<div class="fs-sec"><h3>Bills</h3>' + (shownBills.length ? shownBills.map(function (b) {
      var bal = Number(b.balance || 0), repeats = b.bill_type === 'recurring' && Number(b.dates) > 1;
      var disc = Number(b.discount_amount) > 0 ? ' · ' + esc(b.discount_label || 'Discount') + ' −<span data-fs-money>' + money(b.discount_amount) + '</span>' + (repeats ? ' each time' : '') : '';
      var when = repeats ? 'Repeats ' + esc(b.recurrence || '') + ' · ' + b.dates + ' payments of <span data-fs-money>' + money(b.amount_each) + '</span>, from ' + esc(day(b.due_date)) : (b.due_date ? 'Due ' + esc(day(b.due_date)) : 'No due date');
      return '<div class="fs-line"><span>' + esc(b.title) + (b.kind ? ' <span class="fs-tag">' + esc(b.kind) + '</span>' : '') + '<small>' + (b.items && b.items.length ? b.items.map(function (i) { return esc(i.name) + ' <span data-fs-money>' + money(i.amount) + '</span>'; }).join(' · ') + '<br>' : '') + when + disc + ' · ' + (bal > 0.004 ? 'owes <span data-fs-money>' + money(bal) + '</span>' : 'paid') + '</small></span><span class="n"><span data-fs-money>' + money(b.amount) + '</span> <a class="fs-link" target="_blank" rel="noopener" href="' + BASE + '/my-paygira/invoice/' + b.assignment_id + '">Invoice</a></span></div>';
    }).join('') : '<div class="fs-muted">No bills yet.</div>') + '</div>';
    // payments
    h += '<div class="fs-sec"><h3>Payments</h3>' + (d.payments.length ? d.payments.map(function (p) {
      var who = d.paidBy && d.paidBy[p.payment_id];
      // A refund is a negative row; a payment can be refunded while something of it is left (where refunds are on).
      var tag = p.is_refund ? ' · <b class="ff-refund">Refund</b>' : (p.refunded > 0.004 ? ' · ' + (p.refundable > 0.004 ? 'part refunded' : 'refunded') : '');
      var act = can.refund && !p.is_refund && p.refundable > 0.004 ? ' <button type="button" class="fs-link" data-refund="' + p.payment_id + '">Refund</button>' : '';
      return '<div class="fs-line"><span>' + esc(p.bill_title || 'Payment') + '<small>' + esc(day(p.received_at)) + ' · ' + esc(p.how || 'Payment') + (who ? ' · paid by ' + esc(who) : '') + tag + '</small></span><span class="n"><span data-fs-money>' + money(p.amount) + '</span> <a class="fs-link" target="_blank" rel="noopener" href="' + BASE + '/my-paygira/receipt/' + p.payment_id + '">Receipt</a>' + act + '</span></div>';
    }).join('') : '<div class="fs-muted">No payments yet.</div>') + '</div>';
    // who pays
    var py = d.payers;
    if (flags.shared && can.payers && py && py.parents && py.parents.length >= 2) {
      var parents = py.parents, even = Math.floor(10000 / parents.length) / 100;
      h += '<div class="fs-sec" id="ffWho"><h3>Who pays</h3><div class="ff-radio"><label><input type="radio" name="ffMode" value="whole"' + (py.shared ? '' : ' checked') + '> Any parent pays the whole bill</label><label><input type="radio" name="ffMode" value="shared"' + (py.shared ? ' checked' : '') + '> Split by percent</label></div>' +
        '<div id="ffShares"' + (py.shared ? '' : ' hidden') + '>' + parents.map(function (p, i) {
          var pc = p.percent != null ? p.percent : (i === parents.length - 1 ? Math.round((100 - even * (parents.length - 1)) * 100) / 100 : even);
          return '<div class="ff-who-row"><span>' + esc(p.name) + (p.relationship ? '<small class="fs-muted"> ' + esc(p.relationship) + '</small>' : '') + '</span><span><input class="ff-pct" type="number" min="0" max="100" step="0.01" data-g="' + p.guardianId + '" value="' + pc + '" aria-label="Percent for ' + esc(p.name) + '"> %</span></div>';
        }).join('') + '</div>' +
        '<details><summary class="fs-link">Give one bill to one parent</summary>' + (d.bills.length ? d.bills.map(function (b) {
          var cur = py.soleParents && py.soleParents[b.assignment_id];
          return '<div class="ff-who-row"><span>' + esc(b.title) + '</span><select class="ff-sole" data-a="' + b.assignment_id + '"><option value="">As above</option>' + parents.map(function (p) { return '<option value="' + p.guardianId + '"' + (String(cur) === String(p.guardianId) ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select></div>';
        }).join('') : '') + '</details>' +
        '<div><button type="button" class="fs-btn" id="ffWhoSave">Save who pays</button></div></div>';
    }
    // notes
    if (can.recovery) h += '<div class="fs-sec"><h3>Follow-up notes</h3><div class="ff-notes" id="ffNotes"></div><div class="fs-field"><textarea id="ffNote" rows="2" placeholder="Add a note, e.g. promised to pay Friday" aria-label="Add a note"></textarea></div><div><button type="button" class="fs-btn" id="ffNoteSave">Save note</button></div></div>';
    $('ffStudentBody').innerHTML = h;
    // Refund: the shared window; afterwards the page is drawn again with every number from the server.
    Array.prototype.forEach.call($('ffStudentBody').querySelectorAll('[data-refund]'), function (b) {
      b.addEventListener('click', function () {
        if (!window.FSRefund) return;
        window.FSRefund.open(Number(b.getAttribute('data-refund')), { onDone: function () {
          var u = new URL(location.href); u.searchParams.set('student', String(r.id));
          setTimeout(function () { location.href = u.href; }, 600);
        } });
      });
    });
    var foot = '';
    if (d.payUrl) foot += '<button type="button" class="fs-btn" id="ffCopy">Copy pay link</button>';
    if (can.request && owes(r)) foot += '<button type="button" class="fs-btn" id="ffAsk">Email a payment request</button>';
    if (can.record) foot += '<a class="fs-btn is-primary" href="' + BASE + '/finance?section=payments&record=' + r.id + '" data-fs-go>Record a payment</a>';
    $('ffStudentFoot').innerHTML = foot;
    if ($('ffCopy')) $('ffCopy').addEventListener('click', function () {
      var done = function () { FSx.toast('Pay link copied.'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(d.payUrl).then(done, function () { window.prompt('Copy this link', d.payUrl); });
      else window.prompt('Copy this link', d.payUrl);
    });
    if ($('ffAsk')) $('ffAsk').addEventListener('click', function () {
      var b = this; b.disabled = true;
      FSx.post(BASE + '/finance/students/' + r.id + '/request', {}).then(function (res) { b.disabled = false; FSx.toast((res && res.message) || 'Done.', res && res.success); });
    });
    var mode = document.querySelectorAll('input[name="ffMode"]');
    Array.prototype.forEach.call(mode, function (m) { m.addEventListener('change', function () { $('ffShares').hidden = this.value !== 'shared'; }); });
    if ($('ffWhoSave')) $('ffWhoSave').addEventListener('click', function () {
      var shared = document.querySelector('input[name="ffMode"]:checked').value === 'shared', shares = [], sole = {};
      if (shared) Array.prototype.forEach.call(document.querySelectorAll('.ff-pct'), function (i) { var v = Number(i.value); if (v > 0) shares.push({ guardianId: Number(i.getAttribute('data-g')), percent: v }); });
      Array.prototype.forEach.call(document.querySelectorAll('.ff-sole'), function (s) { sole[s.getAttribute('data-a')] = s.value; });
      var b = this; b.disabled = true;
      FSx.post(BASE + '/finance/students/' + r.id + '/payers', { shares: shares, soleParents: sole }).then(function (res) {
        b.disabled = false; FSx.toast(res && res.success ? 'Saved. Each parent now sees their own part.' : ((res && res.message) || 'That didn’t save.'), res && res.success);
        if (res && res.success) { r.sh = shared ? 1 : 0; draw(); }
      });
    });
    if (can.recovery) {
      var paint = function (notes) { $('ffNotes').innerHTML = notes.length ? notes.map(function (n) { return '<div class="ff-note">' + esc(n.note) + '<small>' + esc([n.by, longDay(n.at)].filter(Boolean).join(' · ')) + '</small></div>'; }).join('') : '<div class="fs-muted">No notes yet.</div>'; };
      FSx.get(BASE + '/finance/families/' + r.id + '/notes').then(function (res) { paint((res && res.notes) || []); window.__ffNotes = (res && res.notes) || []; });
      $('ffNoteSave').addEventListener('click', function () {
        var text = $('ffNote').value.trim(); if (!text) { FSx.toast('Write a note first.', false); return; }
        var b = this; b.disabled = true;
        FSx.post(BASE + '/finance/families/' + r.id + '/notes', { note: text }).then(function (res) {
          b.disabled = false; FSx.toast((res && res.message) || 'Saved.', res && res.success);
          if (res && res.success) { window.__ffNotes = [res.note].concat(window.__ffNotes || []); paint(window.__ffNotes); $('ffNote').value = ''; }
        });
      });
    }
  }

  /* ---------- start ---------- */
  drawNumbers(); drawAttn(); drawSortMarks();
  matches = sorted(rows.filter(matchesRow));
  pager = FSx.pager($('ffPager'), 'finance-families', matches.length, function (st) { draw(st); });
  if (!pager) draw();
  // A link may ask for a student's panel: ?student=<id>
  var want = Number(new URL(location.href).searchParams.get('student'));
  if (want && byId[want] && can.detail) openStudent(want);

  // The school turns a parent's automatic payments off: asks once in the button, then does it.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-autopay-off]');
    if (!b) return;
    if (b.getAttribute('data-sure') !== '1') {
      b.setAttribute('data-sure', '1');
      b.textContent = 'Turn off? Press again';
      setTimeout(function () { if (b.isConnected) { b.removeAttribute('data-sure'); b.textContent = 'Turn off'; } }, 5000);
      return;
    }
    b.disabled = true;
    window.FS.post(BASE + '/finance/students/' + b.getAttribute('data-student') + '/autopay/off', { guardianId: Number(b.getAttribute('data-autopay-off')) }).then(function (res) {
      window.FS.toast(res.message || (res.success ? 'Done.' : 'That didn\u2019t work.'), Boolean(res.success));
      if (res.success) { var line = b.closest('.fs-line'); if (line) line.remove(); } else { b.disabled = false; }
    });
  });

  // A photo that doesn't load leaves the initials showing (no inline handlers: the page's security policy).
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (img && img.tagName === 'IMG' && img.hasAttribute('data-ff-photo')) img.remove();
  }, true);
})();
