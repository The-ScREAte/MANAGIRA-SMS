// Report history (views/print/reportHistory.ejs): filters, one row per batch, a details panel with each
// student's result and Retry / Resend. The server filters, groups and pages (/print/reportHistory); the page
// draws 20 rows at a time, never polls, and refreshes on demand and when the person comes back to the tab.
(function () {
  'use strict';
  var root = document.getElementById('rh');
  if (!root) return;
  var $ = function (id) { return document.getElementById(id); };
  var config = {};
  try { config = JSON.parse($('rhConfig').textContent) || {}; } catch (e) { config = {}; }
  var start = config.start || {};
  var STORE = 'managira-report-history:' + (root.getAttribute('data-org') || '');

  var CHANNEL = { email: 'Email', sms: 'Text message', whatsapp: 'WhatsApp', posted: 'Posted for families', printed: 'Printed' };
  var KIND = { report: 'Report card', transcript: 'Transcript' };
  var STATUS = { sent: 'Sent', failed: 'Failed', progress: 'Pending', posted: 'Posted', printed: 'Printed' };

  var els = {
    q: $('rhQ'), cls: $('rhClass'), term: $('rhTerm'), status: $('rhStatus'), from: $('rhFrom'), to: $('rhTo'),
    kind: $('rhKind'), channel: $('rhChannel'), batch: $('rhBatch'), more: $('rhMore'), moreBox: $('rhMoreBox'), clear: $('rhClear'),
    rows: $('rhRows'), empty: $('rhEmpty'), strip: $('rhStrip')
  };
  var state = { seq: 0, loadedAt: 0, rows: [], openKey: '' };
  var pager = null;

  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function n(v) { return Number(v).toLocaleString('en-US'); }
  function plural(count, one, many) { return n(count) + ' ' + (count === 1 ? one : many); }

  function when(value) {
    if (!value) return '';
    var d = new Date(value);
    if (isNaN(d)) return '';
    var opts = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleString('en-US', opts);
  }

  // ---- remembered choices (this device only) ----
  function saved() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } }
  function remember() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        classId: els.cls.value, termId: els.term.value, status: els.status.value, kind: els.kind.value,
        channel: els.channel.value, more: !els.moreBox.hidden
      }));
    } catch (e) { /* not remembered */ }
  }
  (function restore() {
    var s = saved();
    function pick(select, value) { if (value && select.querySelector('option[value="' + String(value).replace(/"/g, '') + '"]')) select.value = value; }
    // A link that names a class or term wins over what was remembered.
    pick(els.cls, start.classId || s.classId);
    pick(els.term, start.termId || s.termId);
    pick(els.status, s.status); pick(els.kind, s.kind); pick(els.channel, s.channel);
    if (start.batch) { els.batch.value = start.batch; }
    if (s.more || start.batch || els.kind.value || els.channel.value) setMore(true);
  })();

  function setMore(open) {
    els.moreBox.hidden = !open;
    els.more.setAttribute('aria-expanded', String(open));
    els.more.textContent = open ? 'Fewer filters' : 'More filters';
  }

  function params(extra) {
    var p = new URLSearchParams();
    var map = { q: els.q.value.trim(), classId: els.cls.value, termId: els.term.value, status: els.status.value, from: els.from.value, to: els.to.value,
      kind: els.kind.value, channel: els.channel.value, batch: els.batch.value.trim() };
    Object.keys(map).forEach(function (k) { if (map[k]) p.set(k, map[k]); });
    Object.keys(extra || {}).forEach(function (k) { p.set(k, extra[k]); });
    return p;
  }
  // "Trace in Report Builder": the same class, term and batch, in the report that lists every event.
  function traceLink() {
    var a = $('rhTrace');
    if (!a) return;
    var p = new URLSearchParams({ type: 'report_history' });
    if (els.cls.value) p.set('class', els.cls.value);
    if (els.term.value) p.set('term', els.term.value);
    if (/^[A-Za-z0-9_.:-]{1,120}$/.test(els.batch.value.trim())) p.set('batch', els.batch.value.trim());
    a.href = '/common/report-builder?' + p.toString();
  }
  function anyFilter() {
    return !!(els.q.value.trim() || els.status.value || els.from.value || els.to.value || els.kind.value || els.channel.value || els.batch.value.trim());
  }

  // ---- list ----
  function skeleton() {
    els.rows.textContent = '';
    for (var i = 0; i < 6; i++) { var r = h('div', 'rh-grid rh-row rh-row--skel'); for (var j = 0; j < 4; j++) r.appendChild(h('span', 'rh-skel')); els.rows.appendChild(r); }
    els.rows.setAttribute('aria-busy', 'true');
    els.empty.hidden = true;
  }

  function load(opts) {
    opts = opts || {};
    var mine = ++state.seq;
    if (!opts.quiet) skeleton();
    var size = pager ? pager.state.size : 20;
    var page = opts.page || (pager ? pager.state.page : 1);
    return fetch('/print/reportHistory?' + params({ page: page, size: size }).toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (mine !== state.seq) return;
        if (!res.ok || !res.d.success) { return showError(res.d.message); }
        state.loadedAt = Date.now();
        state.rows = res.d.rows || [];
        drawStrip(res.d.summary);
        drawRows(state.rows, res.d.total);
        if (pager) pager.show(res.d.total, page);
      })
      .catch(function () { if (mine === state.seq) showError(); });
  }

  function showError(message) {
    els.rows.textContent = '';
    els.rows.setAttribute('aria-busy', 'false');
    els.empty.hidden = false;
    els.empty.textContent = '';
    els.empty.appendChild(h('strong', null, "The history couldn't be loaded"));
    els.empty.appendChild(h('span', null, message || 'Check your connection and try again.'));
    var b = h('button', 'rh-btn', 'Try again'); b.type = 'button'; b.addEventListener('click', function () { load(); });
    els.empty.appendChild(b);
    els.strip.textContent = '';
  }

  function drawStrip(s) {
    els.strip.textContent = '';
    s = s || {};
    function item(count, label, cls) { var e = h('span', 'rh-stat' + (cls ? ' ' + cls : '')); e.appendChild(h('b', null, n(count))); e.appendChild(document.createTextNode(' ' + label)); return e; }
    els.strip.appendChild(item(s.sent || 0, 'sent'));
    els.strip.appendChild(item(s.failed || 0, 'need attention', s.failed ? 'is-bad' : ''));
    els.strip.appendChild(item(s.progress || 0, 'in progress', s.progress ? 'is-wait' : ''));
  }

  function pill(status, text) { return h('span', 'rh-pill is-' + status, text || STATUS[status] || status); }

  function drawRows(rows, total) {
    els.rows.textContent = '';
    els.rows.setAttribute('aria-busy', 'false');
    clearBtn();
    if (!rows.length) {
      els.empty.hidden = false;
      els.empty.textContent = '';
      if (anyFilter()) {
        els.empty.appendChild(h('strong', null, 'Nothing matches these filters'));
        els.empty.appendChild(h('span', null, 'Try a different word, status or date range.'));
        var c = h('button', 'rh-btn', 'Clear filters'); c.type = 'button'; c.addEventListener('click', clearAll); els.empty.appendChild(c);
      } else {
        els.empty.appendChild(h('strong', null, 'No report history yet'));
        els.empty.appendChild(h('span', null, 'When report cards or transcripts are posted, printed or sent, they appear here.'));
      }
      return;
    }
    els.empty.hidden = true;
    var frag = document.createDocumentFragment();
    rows.forEach(function (row) { frag.appendChild(rowEl(row)); });
    els.rows.appendChild(frag);
  }

  function rowEl(row) {
    var el = h('div', 'rh-grid rh-row');
    el.setAttribute('role', 'listitem');
    el.tabIndex = 0;
    el.setAttribute('data-key', row.key);

    var who = h('span', 'rh-cell rh-who');
    if (row.students === 1 && row.studentName) {
      who.appendChild(h('b', null, row.studentName));
    } else {
      who.appendChild(h('b', null, plural(row.students, 'student', 'students')));
      var cl = [row.className, row.termName].filter(Boolean).join(' · ');
      if (cl) who.appendChild(h('small', null, cl));
    }
    if (row.students === 1 && row.studentName) {
      var cl2 = [row.studentId ? 'ID ' + row.studentId : '', row.className, row.termName].filter(Boolean).join(' · ');
      if (cl2) who.appendChild(h('small', null, cl2));
    }

    var how = h('span', 'rh-cell');
    how.appendChild(h('b', null, KIND[row.kind] || 'Report card'));
    how.appendChild(h('small', null, CHANNEL[row.channel] || ''));

    var by = h('span', 'rh-cell');
    by.appendChild(h('b', null, row.by || 'Staff'));
    by.appendChild(h('small', null, when(row.at)));

    var st = h('span', 'rh-cell rh-st');
    if (row.failed > 0) st.appendChild(pill('failed', row.failed + ' failed'));
    else st.appendChild(pill(row.status));
    if (row.channel !== 'posted' && row.channel !== 'printed' && row.count > 1) {
      st.appendChild(h('small', null, row.sentOk + ' of ' + row.count + ' sent'));
    } else if (row.protected) {
      st.appendChild(h('small', null, 'Code-protected'));
    }

    var act = h('span', 'rh-cell rh-end');
    if (row.hasPdf) {
      var pdf = h('a', 'rh-link', 'PDF');
      pdf.href = '/print/reportHistory/pdf?src=' + encodeURIComponent(row.hasPdf.src) + '&id=' + encodeURIComponent(row.hasPdf.id);
      pdf.target = '_blank'; pdf.rel = 'noopener';
      pdf.addEventListener('click', function (e) { e.stopPropagation(); });
      act.appendChild(pdf);
    }
    var det = h('button', 'rh-btn rh-btn--quiet', 'Details'); det.type = 'button';
    det.setAttribute('aria-label', 'Details of ' + (KIND[row.kind] || 'report') + ' ' + (CHANNEL[row.channel] || ''));
    act.appendChild(det);

    [who, how, by, st, act].forEach(function (c) { el.appendChild(c); });
    el.addEventListener('click', function () { openPanel(row); });
    el.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); openPanel(row); } });
    return el;
  }

  // ---- details panel ----
  var scrim = $('rhScrim');
  var lastFocus = null;
  function openPanel(row) {
    state.openKey = row.key;
    lastFocus = document.activeElement;
    $('rhPanelTitle').textContent = (KIND[row.kind] || 'Report card') + ' · ' + (CHANNEL[row.channel] || '');
    var sub = [row.students === 1 && row.studentName ? row.studentName : plural(row.students, 'student', 'students'), when(row.at), row.by].filter(Boolean).join(' · ');
    $('rhPanelSub').textContent = sub;
    var body = $('rhPanelBody');
    body.textContent = '';
    for (var i = 0; i < 4; i++) body.appendChild(h('div', 'rh-skel rh-skel--line'));
    $('rhPanelFoot').hidden = true;
    scrim.hidden = false;
    document.documentElement.classList.add('rh-lock');
    $('rhPanelClose').focus();
    fetch('/print/reportHistory/rows?key=' + encodeURIComponent(row.key), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) { if (state.openKey !== row.key) return; if (!d.success) throw new Error(d.message); drawPanel(row, d.rows || []); })
      .catch(function (e) { body.textContent = ''; body.appendChild(h('p', 'rh-note', (e && e.message) || "The details couldn't be loaded. Close this and try again.")); });
  }
  function closePanel() {
    scrim.hidden = true;
    state.openKey = '';
    document.documentElement.classList.remove('rh-lock');
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* gone */ } }
  }

  function drawPanel(row, items) {
    var body = $('rhPanelBody');
    var foot = $('rhPanelFoot');
    body.textContent = '';
    foot.textContent = '';
    var failed = items.filter(function (i) { return i.status === 'failed'; });
    var cl = [row.className, row.termName].filter(Boolean).join(' · ');
    if (cl) body.appendChild(h('p', 'rh-note', cl));
    if (failed.length) body.appendChild(h('p', 'rh-alert', plural(failed.length, 'result needs', 'results need') + ' attention. Retry sends it again.'));
    if (items.some(function (i) { return i.protected; })) body.appendChild(h('p', 'rh-note', 'The link in these messages is protected with a code.'));
    var list = h('ul', 'rh-list');
    items.forEach(function (it) {
      var li = h('li', 'rh-item');
      var top = h('div', 'rh-item__top');
      var name = h('div', 'rh-item__name');
      name.appendChild(h('b', null, it.studentName || 'Student'));
      if (it.studentId) name.appendChild(h('small', null, 'ID ' + it.studentId));
      top.appendChild(name);
      top.appendChild(pill(it.status));
      li.appendChild(top);
      if (it.recipients && it.recipients.length) li.appendChild(h('div', 'rh-item__to', 'To ' + it.recipients.join(', ')));
      if (it.note) li.appendChild(h('div', 'rh-item__fail', it.note));
      var meta = h('div', 'rh-item__meta', when(it.at));
      var acts = h('div', 'rh-item__acts');
      if (it.retry) acts.appendChild(actionBtn('Retry', function (b) { retry([it.id], b); }, true));
      else if (it.resend) acts.appendChild(actionBtn(it.status === 'failed' ? 'Retry' : 'Send again', function () { askResend(it); }, it.status === 'failed'));
      if (it.hasPdf) {
        var a = h('a', 'rh-btn rh-btn--quiet', 'Open PDF');
        a.href = '/print/reportHistory/pdf?src=' + encodeURIComponent(it.src) + '&id=' + encodeURIComponent(it.id); a.target = '_blank'; a.rel = 'noopener';
        acts.appendChild(a);
      }
      li.appendChild(meta);
      if (acts.childNodes.length) li.appendChild(acts);
      list.appendChild(li);
    });
    body.appendChild(list);
    if (items.length >= 500) body.appendChild(h('p', 'rh-note', 'Showing the first 500. Narrow the filters to see the rest.'));
    var retryable = failed.filter(function (i) { return i.retry; });
    if (retryable.length > 1) {
      foot.hidden = false;
      foot.appendChild(actionBtn('Retry all ' + retryable.length + ' failed', function (b) { retry(retryable.map(function (i) { return i.id; }), b); }, true));
    } else foot.hidden = true;
  }

  function actionBtn(label, fn, primary) {
    var b = h('button', 'rh-btn' + (primary ? ' is-primary' : ' rh-btn--quiet'), label); b.type = 'button';
    b.addEventListener('click', function () { fn(b); });
    return b;
  }

  // ---- retry and resend (the existing endpoints and their guards) ----
  function toast(message) {
    var t = $('rhToast');
    t.textContent = message; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 4200);
  }
  function refreshAll() {
    var row = state.rows.filter(function (r) { return r.key === state.openKey; })[0];
    load({ quiet: true }).then(function () {
      var fresh = state.rows.filter(function (r) { return r.key === state.openKey; })[0] || row;
      if (state.openKey && fresh) openPanel(fresh);
    });
  }
  function retry(ids, button) {
    if (button) { button.disabled = true; button.textContent = 'Retrying...'; }
    fetch('/print/retryEmail', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ emailIds: ids }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) { toast(d.success ? 'Retrying now. Refresh in a moment to see the result.' : (d.message || "That couldn't be retried.")); refreshAll(); })
      .catch(function () { toast("That couldn't be retried. Check your connection."); if (button) { button.disabled = false; button.textContent = 'Retry'; } });
  }

  var resendItem = null;
  function askResend(it) {
    resendItem = it;
    $('rhResendText').textContent = 'Send this ' + (CHANNEL[it.channel] || 'message').toLowerCase() + ' again to ' + it.recipients[0] + '? Enter your password to confirm.';
    $('rhResendPw').value = ''; $('rhResendErr').hidden = true;
    $('rhResend').hidden = false;
    $('rhResendPw').focus();
  }
  function closeResend() { $('rhResend').hidden = true; resendItem = null; }
  function doResend() {
    var it = resendItem; var pw = $('rhResendPw').value;
    if (!it) return;
    if (!pw) { $('rhResendErr').textContent = 'Enter your password.'; $('rhResendErr').hidden = false; return; }
    var go = $('rhResendGo'); go.disabled = true; go.textContent = 'Sending...';
    fetch('/account/messaging/resend', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ classId: it.classId, termId: it.termId, studentId: it.studentId, channel: it.channel, recipient: it.recipients[0], password: pw }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        go.disabled = false; go.textContent = 'Send again';
        if (d.success) { closeResend(); toast('Sent again.'); refreshAll(); }
        else { $('rhResendErr').textContent = d.message || "It couldn't be sent."; $('rhResendErr').hidden = false; }
      })
      .catch(function () { go.disabled = false; go.textContent = 'Send again'; $('rhResendErr').textContent = 'Check your connection and try again.'; $('rhResendErr').hidden = false; });
  }

  // ---- wiring ----
  function clearBtn() { els.clear.hidden = !(anyFilter() || els.cls.value || els.term.value); }
  function clearAll() {
    els.q.value = ''; els.status.value = ''; els.from.value = ''; els.to.value = ''; els.kind.value = ''; els.channel.value = ''; els.batch.value = '';
    els.cls.value = ''; els.term.value = '';
    remember(); go();
  }
  function go() { traceLink(); load({ page: 1 }); if (pager) pager.show(pager.state.total, 1); clearBtn(); }

  pager = window.ManagiraPager ? window.ManagiraPager.create({ mount: $('rhPager'), key: 'report-history', defaultSize: 20, total: 0,
    onChange: function (s) { load({ page: s.page }); } }) : null;

  ['rhClass', 'rhTerm', 'rhStatus', 'rhFrom', 'rhTo', 'rhKind', 'rhChannel'].forEach(function (id) { $(id).addEventListener('change', function () { remember(); go(); }); });
  var timer = null;
  ['rhQ', 'rhBatch'].forEach(function (id) { $(id).addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(go, 300); }); });
  $('rhFilters').addEventListener('submit', function (e) { e.preventDefault(); });
  els.more.addEventListener('click', function () { setMore(els.moreBox.hidden); remember(); });
  els.clear.addEventListener('click', clearAll);
  $('rhRefresh').addEventListener('click', function () { load({}); });
  $('rhPanelClose').addEventListener('click', closePanel);
  scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closePanel(); });
  $('rhResendX').addEventListener('click', closeResend);
  $('rhResendCancel').addEventListener('click', closeResend);
  $('rhResendGo').addEventListener('click', doResend);
  $('rhResendPw').addEventListener('keydown', function (e) { if (e.key === 'Enter') doResend(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('rhResend').hidden) closeResend(); else if (!scrim.hidden) closePanel();
    else if (root.classList.contains('rh--drawer') && window.parent !== window) {
      var id = new URLSearchParams(location.search).get('drawerId');
      try { window.parent.postMessage({ managiraDrawerEscape: true, drawerId: id }, location.origin); } catch (err) { /* not framed */ }
    }
  });
  // Coming back to the tab after a minute refreshes the list once (never a timer).
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.loadedAt && Date.now() - state.loadedAt > 60000 && scrim.hidden) load({ quiet: true });
  });

  load({ page: 1 });
})();
