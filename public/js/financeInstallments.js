/* Installments after a bill exists (feature paygira_installment_requests), the school's window in Finance › Bills.
   window.FSPlan.open({ request, assignmentIds, title, maxParts, onDone }):
     request       a family's request (or an offer waiting for a family): approve, change or decline it with a note
     assignmentIds the school starts a plan on a student's unpaid bill
   The plan is drawn by the server (POST .../installments/preview) so what is shown is what is made. Names go in as text. */
(function () {
  'use strict';
  var FS = window.FS;
  if (!FS || window.FSPlan) return;
  var BASE = '/account/settings/finance/bills-api/installments';
  var EVERY = [['month', 'Every month'], ['2weeks', 'Every 2 weeks'], ['week', 'Every week']];

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function field(label, control, hint) {
    var wrap = el('label', 'pl-field');
    wrap.appendChild(el('span', 'pl-label', label));
    wrap.appendChild(control);
    if (hint) wrap.appendChild(el('span', 'pl-hint', hint));
    return wrap;
  }
  function dayText(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ''); if (!m) return '';
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  function plus(days) { if (window.ManagiraTime) return window.ManagiraTime.addDays(window.ManagiraTime.todayKey(), days); var d = new Date(Date.now() + days * 864e5); return d.toISOString().slice(0, 10); }
  function headerHeight() { var h = document.getElementById('top-header'); return h ? h.offsetHeight : 0; }

  function open(opts) {
    opts = opts || {};
    var request = opts.request || null;
    var previous = document.activeElement;
    var overlay = el('div', 'dlg-overlay pl-overlay');
    overlay.style.top = headerHeight() + 'px';
    var dlg = el('div', 'dlg dlg--md pl-dialog');
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'plTitle');
    var head = el('div', 'dlg-head');
    var title = el('h2', 'dlg-title', request ? 'Pay in installments' : 'Start an installment plan'); title.id = 'plTitle';
    var close = el('button', 'dlg-close', '×'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
    head.appendChild(title); head.appendChild(close);
    var body = el('div', 'dlg-body pl-body');
    var foot = el('div', 'dlg-foot');
    dlg.appendChild(head); dlg.appendChild(body); dlg.appendChild(foot);
    overlay.appendChild(dlg); document.body.appendChild(overlay);

    var busy = false;
    function shut() {
      if (busy) return;
      overlay.remove(); document.removeEventListener('keydown', onKey, true);
      if (previous && previous.focus) previous.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); shut(); return; }
      if (e.key !== 'Tab') return;
      // Tab stays inside this window.
      var items = Array.prototype.filter.call(dlg.querySelectorAll('button, input, select, textarea'), function (n) { return !n.disabled && n.getClientRects().length > 0; });
      if (!items.length) return;
      var a = items[0], z = items[items.length - 1];
      if (!dlg.contains(document.activeElement)) { e.preventDefault(); a.focus(); }
      else if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    close.addEventListener('click', shut);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) shut(); });

    // ---- the form ----
    var who = el('p', 'pl-who');
    who.appendChild(el('b', null, opts.title || ''));
    if (request) {
      who.appendChild(document.createTextNode(request.startedBy === 'school' ? ' · offered to the family, waiting for them to accept' : ' · asked by ' + (request.parent || 'a parent')));
    }
    body.appendChild(who);
    if (request && request.familyNote) { var q = el('blockquote', 'pl-quote', request.familyNote); body.appendChild(q); }

    var parts = el('select'); parts.setAttribute('aria-label', 'Number of payments');
    var maxParts = Math.max(2, Math.min(12, Number(opts.maxParts) || 12));
    var wantParts = request ? request.parts : 4;
    for (var n = 2; n <= 12; n++) { var o = el('option', null, n + ' payments'); o.value = n; if (n === wantParts) o.selected = true; parts.appendChild(o); }
    var every = el('select'); every.setAttribute('aria-label', 'How often');
    EVERY.forEach(function (e) { var o = el('option', null, e[1]); o.value = e[0]; if (request && request.spacing === e[0]) o.selected = true; every.appendChild(o); });
    var first = el('input'); first.type = 'date'; first.min = plus(0); first.value = (request && request.firstDue && request.firstDue >= plus(0)) ? request.firstDue : plus(7); first.setAttribute('aria-label', 'First payment');
    var feeKind = el('select'); feeKind.setAttribute('aria-label', 'Plan fee');
    [['none', 'No fee'], ['flat', 'A flat amount'], ['percent', 'Percent']].forEach(function (f) { var o = el('option', null, f[1]); o.value = f[0]; if (request && request.feeKind === f[0]) o.selected = true; feeKind.appendChild(o); });
    var feeValue = el('input'); feeValue.type = 'number'; feeValue.min = '0'; feeValue.step = '0.01'; feeValue.inputMode = 'decimal'; feeValue.placeholder = '0.00'; feeValue.setAttribute('aria-label', 'Plan fee amount or percent');
    if (request && request.feeValue > 0) feeValue.value = request.feeValue;
    var feeRow = el('div', 'pl-feerow'); feeRow.appendChild(feeKind); feeRow.appendChild(feeValue);
    var note = el('textarea'); note.rows = 2; note.maxLength = 300; note.setAttribute('aria-label', 'Note to the family');
    if (request && request.schoolNote) note.value = request.schoolNote;

    var row1 = el('div', 'pl-row'); row1.appendChild(field('How many payments', parts)); row1.appendChild(field('How often', every));
    body.appendChild(row1);
    var row2 = el('div', 'pl-row'); row2.appendChild(field('First payment on', first)); row2.appendChild(field('Plan fee (optional)', feeRow, 'Charged once to each student and shared across the payments.'));
    body.appendChild(row2);
    var preview = el('div', 'pl-preview'); preview.setAttribute('aria-live', 'polite');
    body.appendChild(preview);
    var feeNote = el('p', 'pl-muted');
    body.appendChild(feeNote);
    body.appendChild(field('Note to the family', note, request ? 'Required if you decline. The family sees it in their email and on their Finance page.' : 'Optional. The family sees it.'));
    var err = el('p', 'pl-error'); err.setAttribute('role', 'alert'); err.hidden = true; body.appendChild(err);
    function showErr(text) { err.textContent = text || ''; err.hidden = !text; }

    var cancel = el('button', 'pl-btn', 'Cancel'); cancel.type = 'button';
    var decline = null;
    if (request) { decline = el('button', 'pl-btn is-danger', 'Decline'); decline.type = 'button'; }
    var go = el('button', 'pl-btn is-primary', request ? 'Approve' : 'Make the plan'); go.type = 'button'; go.disabled = true;
    foot.appendChild(cancel); if (decline) foot.appendChild(decline); foot.appendChild(go);
    cancel.addEventListener('click', shut);

    function terms() {
      return { parts: Number(parts.value), spacing: every.value, first_due: first.value, fee_kind: feeKind.value, fee_value: feeKind.value === 'none' ? 0 : feeValue.value };
    }
    var seq = 0, timer = null, last = null;
    function drawPlan(r) {
      preview.textContent = '';
      last = r && r.success ? r : null;
      if (!r || !r.success) { preview.appendChild(el('p', 'pl-muted', (r && r.message) || 'The plan couldn’t be worked out.')); go.disabled = true; return; }
      r.plan.students.forEach(function (s) {
        var box = el('div', 'pl-student');
        var h = el('div', 'pl-student-h'); h.appendChild(el('b', null, s.name || 'Student')); h.appendChild(el('span', null, FS.money(s.total) + (s.fee > 0 ? ' with a ' + FS.money(s.fee) + ' fee' : ''))); box.appendChild(h);
        s.parts.forEach(function (p) { var l = el('div', 'pl-part'); l.appendChild(el('span', null, 'Payment ' + p.n + ' · ' + dayText(p.due))); l.appendChild(el('span', 'n', FS.money(p.amount))); box.appendChild(l); });
        preview.appendChild(box);
      });
      var sum = el('div', 'pl-sum'); sum.appendChild(el('span', null, 'Owed today ' + FS.money(r.plan.owed) + (r.plan.fee > 0 ? ' + plan fee ' + FS.money(r.plan.fee) : ''))); sum.appendChild(el('b', null, 'The family pays ' + FS.money(r.plan.total) + ' in all')); preview.appendChild(sum);
      if (r.skipped && r.skipped.length) preview.appendChild(el('p', 'pl-muted', r.skipped.map(function (x) { return x.title + (x.student ? ' (' + x.student + ')' : '') + ': ' + x.reason; }).join(' ')));
      feeNote.textContent = r.offer ? 'A plan with a fee is sent to the family first. Nothing changes until they accept it.' : 'The family is told once the plan is made.';
      go.textContent = request ? (r.offer ? 'Send to family' : 'Approve') : (r.offer ? 'Send to family' : 'Make the plan');
      go.disabled = busy || !r.plan.students.length;
    }
    function refresh() {
      var t = terms();
      if (!t.first_due) { preview.textContent = ''; preview.appendChild(el('p', 'pl-muted', 'Choose the date of the first payment to see the plan.')); go.disabled = true; return; }
      var mine = ++seq;
      var payload = Object.assign({}, t, request ? { request_id: request.id } : { assignment_ids: opts.assignmentIds });
      FS.post(BASE + '/preview', payload).then(function (r) { if (mine === seq) drawPlan(r); });
    }
    function later() { clearTimeout(timer); timer = setTimeout(refresh, 250); }
    [parts, every, first, feeKind, feeValue].forEach(function (c) { c.addEventListener('input', later); c.addEventListener('change', later); });
    feeKind.addEventListener('change', function () { feeValue.hidden = feeKind.value === 'none'; });
    feeValue.hidden = feeKind.value === 'none';
    refresh();
    setTimeout(function () { try { parts.focus(); } catch (_) { /* optional */ } }, 40);

    function send(url, payload, okText) {
      busy = true; go.disabled = true; if (decline) decline.disabled = true; showErr('');
      FS.post(url, payload).then(function (r) {
        busy = false; if (decline) decline.disabled = false; go.disabled = false;
        if (!r || !r.success) return showErr((r && r.message) || 'That didn’t work. Try again.');
        shut(); FS.toast(r.message || okText);
        if (opts.onDone) opts.onDone(r.message || okText);
      });
    }
    go.addEventListener('click', function () {
      var t = terms();
      var body = Object.assign({}, t, { note: note.value });
      if (request) send(BASE + '/' + request.id + '/approve', body, 'Done.');
      else send(BASE + '/start', Object.assign(body, { assignment_ids: opts.assignmentIds }), 'Done.');
    });
    if (decline) decline.addEventListener('click', function () {
      if (!note.value.trim()) { showErr('Write a short note to the family saying why, then choose Decline.'); note.focus(); return; }
      send(BASE + '/' + request.id + '/decline', { note: note.value }, 'Declined.');
    });
  }

  window.FSPlan = { open: open };
})();
