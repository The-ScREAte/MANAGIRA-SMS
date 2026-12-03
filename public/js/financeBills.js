/* Finance › Bills (feature finance_simple): the list, "+ New bill" (once, repeats, installments, yearly
   agreement), a bill's own panel and editing. Needs window.FS (financeSimple.js). */
(function () {
  'use strict';
  var node = document.getElementById('fbData');
  if (!node) return;
  var D = JSON.parse(node.textContent || '{}');
  var API = '/account/settings/finance/bills-api';
  var $ = function (id) { return document.getElementById(id); };
  function wait(fn) { if (window.FS) fn(); else window.addEventListener('load', function () { fn(); }); }

  var state = { kind: 'all', status: 'live', // 'live' hides cancelled bills; the link at the bottom shows them
     term: '', q: '', page: 1, size: 20 };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var thisYear = new Date().getFullYear();
  function dateText(iso, withYear) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    if (!m) return '';
    var t = MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]);
    return (withYear || Number(m[1]) !== thisYear) ? t + ', ' + m[1] : t;
  }
  var EVERY = { daily: 'daily', weekly: 'weekly', monthly: 'monthly', term: 'every term', year: 'yearly' };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function cell(content) { var td = el('td'); if (content != null) { if (typeof content === 'string') td.textContent = content; else td.appendChild(content); } return td; }

  // ---------- the list ----------
  var all = D.bills.concat(D.agreements);
  function kindLine(b) {
    if (b.ag) return 'Yearly agreement' + (b.plans && b.plans.length ? ' · ' + b.plans.length + ' way' + (b.plans.length === 1 ? '' : 's') + ' to pay' : '') + (b.st === 'draft' ? ' · draft' : b.st === 'closed' ? ' · closed' : '');
    var s = b.k === 'repeating' ? 'Repeats ' + (EVERY[b.rec] || '') + (b.end ? ' to ' + dateText(b.end) : '')
      : b.k === 'installments' ? 'Installment' : 'Once';
    if (b.by) s += ' · Collected in class by ' + b.by;
    if (b.st === 'scheduled') s += ' · scheduled';
    return s;
  }
  function visible() {
    var q = state.q.trim().toLowerCase();
    return all.filter(function (b) {
      if (state.kind !== 'all' && b.k !== state.kind) return false;
      if (!b.ag) {
        if (state.status === 'live' && b.st === 'cancelled') return false;
        if (state.term && String(b.term) !== state.term) return false;
      } else {
        if (state.term) return false;
      }
      if (q && (b.t + ' ' + b.who).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function bar(done, total) {
    var wrap = el('div', 'fs-bar'); var s = el('span');
    s.style.width = (total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0) + '%';
    wrap.appendChild(s); return wrap;
  }
  function render() {
    var rows = visible();
    var pager = $('fbPager');
    var tb = $('fbRows');
    var empty = $('fbEmpty');
    function draw(st) {
      if (st) { state.page = st.page; state.size = st.size; }
      var from = ((state.page || 1) - 1) * state.size;
      tb.textContent = '';
      rows.slice(from, from + state.size).forEach(function (b) {
        var tr = el('tr'); tr.setAttribute('data-open', ''); tr.tabIndex = 0;
        var name = el('td'); var strong = el('b', null, b.t); name.appendChild(strong);
        if (b.st === 'cancelled') name.appendChild(el('span', 'fs-tag fb-cancelled', 'Cancelled'));
        else if (b.st === 'draft') name.appendChild(el('span', 'fs-tag', 'Draft'));
        name.appendChild(el('small', null, kindLine(b)));
        tr.appendChild(name);
        tr.appendChild(cell(b.who || ''));
        tr.appendChild(cell(b.ag ? (b.due ? 'From ' + dateText(b.due) : '') : (b.k === 'repeating' && b.due ? 'From ' + dateText(b.due) : dateText(b.due))));
        tr.appendChild(Object.assign(cell(b.ag ? 'Per family' : FS.money(b.amt)), { className: 'n', }));
        if (!b.ag) tr.lastChild.setAttribute('data-fs-money', '');
        var c = el('td');
        if (b.ag) {
          if (b.st !== 'draft') { c.appendChild(bar(b.signed, b.n)); c.appendChild(el('small', null, b.signed + ' of ' + b.n + ' famil' + (b.n === 1 ? 'y' : 'ies') + ' signed')); } else c.appendChild(el('small', null, 'Not sent yet'));
        } else {
          c.appendChild(bar(b.paid, b.billed)); var cs = el('small', null, FS.money(b.paid) + ' of ' + FS.money(b.billed)); cs.setAttribute('data-fs-money', ''); c.appendChild(cs);
        }
        tr.appendChild(c);
        var go = function () { openBill(b); };
        tr.addEventListener('click', go);
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
        tb.appendChild(tr);
      });
    }
    if (!rows.length) {
      tb.textContent = ''; pager.textContent = '';
      empty.hidden = false;
      empty.textContent = all.length ? 'No bills match. Change the search or filters.' : (D.can.create ? 'No bills yet. Use + New bill to send the first one.' : 'No bills yet.');
      return;
    }
    empty.hidden = true;
    pager.textContent = '';
    var p = FS.pager(pager, 'finance-bills', rows.length, draw);
    if (!p) { state.size = 20; draw(); }
  }
  if ($('fbCancelled')) $('fbCancelled').hidden = !all.some(function (b) { return !b.ag && b.st === 'cancelled'; });
  function refilter() { state.page = 1; render(); }
  $('fbFind').addEventListener('input', function () { state.q = this.value; refilter(); });
  if ($('fbCancelled')) $('fbCancelled').addEventListener('click', function () { state.status = state.status === 'live' ? 'all' : 'live'; this.textContent = state.status === 'live' ? 'Show cancelled' : 'Hide cancelled'; refilter(); });
  $('fbPeriod').addEventListener('change', function () { state.term = this.value; refilter(); });
  $('fbKind').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]'); if (!b) return;
    state.kind = b.getAttribute('data-k');
    Array.prototype.forEach.call(this.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    refilter();
  });

  // After a change: show the message after the page reloads.
  function done(message) {
    try { sessionStorage.setItem('fb-toast', message || 'Saved.'); } catch (_) { /* optional */ }
    var url = new URL(location.href); url.searchParams.delete('new');
    location.replace(url.toString());
  }
  try { var t = sessionStorage.getItem('fb-toast'); if (t) { sessionStorage.removeItem('fb-toast'); wait(function () { FS.toast(t); }); } } catch (_) { /* optional */ }

  // ---------- the New bill / Edit bill / New agreement panel ----------
  var form = { mode: 'new', how: 'once', id: null, agId: null, classes: new Set(), students: new Set(), collectors: new Set(), parts: [], busy: false };
  var classIndex = {}; D.classes.forEach(function (c) { classIndex[c[0]] = c[1]; });
  var studentRows = D.students.map(function (s) { return { id: s[0], name: s[1], cls: s[2], clsName: classIndex[s[2]] || '', hay: (s[1] + ' ' + (classIndex[s[2]] || '')).toLowerCase() }; });

  function showErr(text) { var e = $('fbErr'); e.hidden = !text; e.textContent = text || ''; if (text) e.scrollIntoView({ block: 'nearest' }); }
  function applyHow() {
    var how = form.how;
    var ag = how === 'agreement';
    Array.prototype.forEach.call(document.querySelectorAll('#fbPanel [data-hide-for]'), function (n) {
      var f = n.getAttribute('data-hide-for');
      n.hidden = (f === 'agreement' && ag);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#fbWho option[data-not-agreement]'), function (o) { o.hidden = ag; o.disabled = ag; });
    if (ag && $('fbWho').value === 'students') $('fbWho').value = 'school';
    $('fbRepeats').hidden = how !== 'repeats';
    $('fbInstallments').hidden = how !== 'installments';
    $('fbAgreement').hidden = !ag;
    $('fbAmountLabel').textContent = how === 'installments' ? 'Total amount' : how === 'repeats' ? 'Amount each time' : 'Amount';
    $('fbDueLabel').textContent = how === 'installments' ? 'First due' : how === 'repeats' ? 'First due' : 'Due';
    Array.prototype.forEach.call(document.querySelectorAll('#fbHow button'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-how') === how ? 'true' : 'false'); });
    $('fbDraft').textContent = ag ? 'Save draft' : 'Save as draft';
    $('fbSubmit').textContent = form.mode === 'edit' ? 'Save changes' : ag ? 'Save and send to families' : 'Send to families';
    $('fbDraft').hidden = form.mode === 'edit' && !ag;
    $('fbPanelTitle').textContent = form.mode === 'edit' ? (ag ? 'Edit agreement' : 'Edit bill') : ag ? 'New yearly agreement' : 'New bill';
    $('fbPanelSub').textContent = ag ? 'Each family sees its own total, chooses how to pay and signs. Nothing is billed before a family signs.' : form.mode === 'edit' ? 'Changes reach families at once.' : 'Families see it at once';
    if (how === 'installments') drawParts(false);
    if (ag) agPreview();
  }
  $('fbHow').addEventListener('click', function (e) {
    var b = e.target.closest('#fbHow button'); if (!b || form.mode === 'edit' && b.getAttribute('data-how') === 'agreement') return;
    form.how = b.getAttribute('data-how'); applyHow();
  });

  // Who: classes and students pickers.
  function drawClasses() {
    var q = $('fbClassFind').value.trim().toLowerCase(); var list = $('fbClassList'); list.textContent = '';
    D.classes.filter(function (c) { return !q || c[1].toLowerCase().indexOf(q) >= 0; }).forEach(function (c) {
      var l = el('label', 'fb-item'); var i = el('input'); i.type = 'checkbox'; i.checked = form.classes.has(c[0]);
      i.addEventListener('change', function () { if (i.checked) form.classes.add(c[0]); else form.classes.delete(c[0]); countText(); });
      l.appendChild(i); l.appendChild(el('span', null, c[1])); list.appendChild(l);
    });
    if (!list.children.length) list.appendChild(el('p', 'fs-muted', D.classes.length ? 'No class matches.' : 'No classes yet.'));
    countText();
  }
  var shown = [];
  function drawStudents() {
    var q = $('fbStudentFind').value.trim().toLowerCase(); var list = $('fbStudentList'); list.textContent = '';
    shown = studentRows.filter(function (s) { return !q || s.hay.indexOf(q) >= 0; }).slice(0, 80);
    shown.forEach(function (s) {
      var l = el('label', 'fb-item'); var i = el('input'); i.type = 'checkbox'; i.setAttribute('data-id', s.id); i.checked = form.students.has(s.id);
      i.addEventListener('change', function () { if (i.checked) form.students.add(s.id); else form.students.delete(s.id); countText(); });
      l.appendChild(i); l.appendChild(el('span', null, s.name)); l.appendChild(el('small', null, s.clsName)); list.appendChild(l);
    });
    if (!shown.length) list.appendChild(el('p', 'fs-muted', studentRows.length ? 'No student matches.' : 'No students yet.'));
    else if (studentRows.filter(function (s) { return !q || s.hay.indexOf(q) >= 0; }).length > 80) list.appendChild(el('p', 'fs-muted', 'Type to narrow the list.'));
    countText();
  }
  function countText() {
    $('fbClassCount').textContent = form.classes.size + ' chosen';
    $('fbStudentCount').textContent = form.students.size + ' chosen';
  }
  function applyWho() {
    var w = $('fbWho').value;
    $('fbPickClasses').hidden = w !== 'classes'; $('fbPickStudents').hidden = w !== 'students';
    if (w === 'classes') drawClasses(); if (w === 'students') drawStudents();
  }
  $('fbWho').addEventListener('change', applyWho);
  $('fbClassFind').addEventListener('input', drawClasses);
  $('fbStudentFind').addEventListener('input', drawStudents);
  $('fbStudentAll').addEventListener('click', function () { shown.forEach(function (s) { form.students.add(s.id); }); drawStudents(); });
  $('fbStudentNone').addEventListener('click', function () { form.students.clear(); drawStudents(); });

  // Collectors.
  function drawCollectors() {
    var list = $('fbCollectors'); list.textContent = '';
    D.employees.forEach(function (e) {
      var l = el('label', 'fb-item'); var i = el('input'); i.type = 'checkbox'; i.checked = form.collectors.has(e[0]);
      i.addEventListener('change', function () { if (i.checked) form.collectors.add(e[0]); else form.collectors.delete(e[0]); });
      l.appendChild(i); l.appendChild(el('span', null, e[1])); l.appendChild(el('small', null, e[2])); list.appendChild(l);
    });
    if (!D.employees.length) list.appendChild(el('p', 'fs-muted', 'No staff to choose.'));
  }

  // Installments: the parts, split evenly and editable.
  function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function addMonths(iso, n) {
    var p = iso.split('-').map(Number); var t = new Date(Date.UTC(p[0], p[1] - 1 + n, 1)); var last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(p[2], last)); return t.toISOString().slice(0, 10);
  }
  function drawParts(reset) {
    var n = Number($('fbParts').value) || 4; var spacing = $('fbSpacing').value; var first = $('fbDue').value; var total = Number($('fbAmount').value) || 0;
    if (reset !== false || form.parts.length !== n) {
      var cents = Math.round(total * 100); var each = Math.floor(cents / n); form.parts = [];
      for (var i = 0; i < n; i++) {
        var due = first ? (spacing === 'month' ? addMonths(first, i) : addDays(first, i * (spacing === 'week' ? 7 : 14))) : '';
        form.parts.push({ due: due, amount: ((i === n - 1 ? cents - each * (n - 1) : each) / 100).toFixed(2) });
      }
    }
    var list = $('fbPartList'); list.textContent = '';
    form.parts.forEach(function (p, i) {
      var row = el('div', 'fb-part'); row.appendChild(el('span', null, 'Payment ' + (i + 1)));
      var d = el('input'); d.type = 'date'; d.value = p.due; d.setAttribute('aria-label', 'Due date, payment ' + (i + 1)); d.addEventListener('input', function () { p.due = d.value; });
      var a = el('input'); a.type = 'number'; a.step = '0.01'; a.min = '0'; a.value = p.amount; a.setAttribute('aria-label', 'Amount, payment ' + (i + 1)); a.addEventListener('input', function () { p.amount = a.value; sumParts(); });
      row.appendChild(d); row.appendChild(a); list.appendChild(row);
    });
    sumParts();
  }
  function sumParts() {
    var sum = form.parts.reduce(function (t, p) { return t + (Number(p.amount) || 0); }, 0); var total = Number($('fbAmount').value) || 0;
    var s = $('fbPartsSum');
    s.textContent = 'The parts add up to ' + FS.money(sum) + (Math.abs(sum - total) > 0.009 ? ' (the total is ' + FS.money(total) + ')' : '') + '.';
  }
  ['fbParts', 'fbSpacing'].forEach(function (id) { $(id).addEventListener('change', function () { drawParts(true); }); });
  ['fbAmount', 'fbDue'].forEach(function (id) { $(id).addEventListener('change', function () { if (form.how === 'installments') drawParts(true); }); });

  // Agreement: fees and preview.
  function feeRow(f) {
    var row = el('div', 'fb-fee');
    var n = el('input'); n.placeholder = 'Tuition'; n.value = f.name || ''; n.maxLength = 80; n.setAttribute('aria-label', 'Fee name'); n.setAttribute('data-f', 'name');
    var a = el('input'); a.type = 'number'; a.min = '0'; a.step = '0.01'; a.placeholder = '0.00'; a.value = f.amount || ''; a.setAttribute('aria-label', 'Fee amount'); a.setAttribute('data-f', 'amount');
    var s = el('select'); s.setAttribute('aria-label', 'Per'); s.setAttribute('data-f', 'per'); [['student', 'per child'], ['family', 'per family']].forEach(function (o) { var op = el('option', null, o[1]); op.value = o[0]; if (f.per === o[0]) op.selected = true; s.appendChild(op); });
    var x = el('button', 'fs-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove this fee'); x.addEventListener('click', function () { row.remove(); agPreview(); });
    [n, a, s].forEach(function (i) { i.addEventListener('input', agPreview); });
    row.appendChild(n); row.appendChild(a); row.appendChild(s); row.appendChild(x); $('agFees').appendChild(row);
  }
  $('agAddFee').addEventListener('click', function () { feeRow({ per: 'student' }); });
  $('agSib').addEventListener('change', function () { $('agSibBox').hidden = !this.checked; });
  function agFees() { return Array.prototype.map.call($('agFees').children, function (r) { var g = function (k) { return r.querySelector('[data-f="' + k + '"]').value; }; return { name: g('name'), amount: g('amount'), per: g('per') }; }); }
  function agPlans() { return Array.prototype.map.call(document.querySelectorAll('input[name="agPlan"]:checked'), function (i) { return i.value; }); }
  function agPreview() {
    var fees = agFees(); var perChild = 0, perFamily = 0;
    fees.forEach(function (f) { var a = Number(f.amount) || 0; if (f.per === 'family') perFamily += a; else perChild += a; });
    $('agPreview').textContent = perChild || perFamily ? 'A family with one child owes ' + FS.money(perChild + perFamily) + ' for the year.' : '';
  }

  // Saved bills.
  function drawTemplates() {
    var s = $('fbTplSel'); s.textContent = ''; var first = el('option', null, D.templates.length ? 'Start from a saved bill…' : 'No saved bills yet'); first.value = ''; s.appendChild(first);
    D.templates.forEach(function (t) { var o = el('option', null, t.name + ' · ' + FS.money(t.amount)); o.value = t.id; s.appendChild(o); });
    $('fbTplDel').hidden = true;
  }
  $('fbTplSel').addEventListener('change', function () {
    var t = D.templates.filter(function (x) { return String(x.id) === $('fbTplSel').value; })[0];
    $('fbTplDel').hidden = !t; if (!t || form.how === 'agreement') return;
    $('fbTitle').value = t.name; $('fbAmount').value = t.amount; $('fbDesc').value = t.description; $('fbLate').value = t.lateFee || ''; $('fbLateDays').value = t.lateDays || 7;
    if (t.type === 'recurring') { form.how = 'repeats'; $('fbRecurrence').value = t.recurrence || 'monthly'; } else if (t.type === 'installment') form.how = 'installments'; else form.how = 'once';
    applyHow();
  });
  $('fbTplDel').addEventListener('click', function () {
    var id = $('fbTplSel').value; if (!id) return;
    FS.post(API + '/templates/' + id + '/delete', {}).then(function (r) {
      if (!r.success) return FS.toast(r.message || 'That didn’t work.', false);
      D.templates = D.templates.filter(function (t) { return String(t.id) !== String(id); }); drawTemplates(); FS.toast('Saved bill deleted.');
    });
  });
  $('fbTplSave').addEventListener('click', function () {
    var name = $('fbTplName').value.trim();
    if (!name) return showErr('Give the saved bill a name.');
    var amount = $('fbAmount').value;
    var type = form.how === 'repeats' ? 'recurring' : form.how === 'installments' ? 'installment' : 'one_time';
    var body = { name: name, description: $('fbDesc').value, amount: amount, bill_type: type, recurrence: form.how === 'repeats' ? $('fbRecurrence').value : '', late_fee_amount: $('fbLate').value || 0, late_fee_after_days: $('fbLateDays').value || 7 };
    showErr('');
    FS.post(API + '/templates', body).then(function (r) {
      if (!r.success) return showErr(r.message || 'That didn’t save.');
      D.templates.unshift({ id: r.id, name: name, description: body.description, amount: Number(amount), type: type, recurrence: body.recurrence, lateFee: Number(body.late_fee_amount), lateDays: Number(body.late_fee_after_days) });
      drawTemplates(); $('fbTplName').value = ''; FS.toast('Saved for next time.');
    });
  });

  function reset() {
    if (discBox) discBox.hidden = true; discLast = '';
    form = { mode: 'new', how: 'once', id: null, agId: null, classes: new Set(), students: new Set(), collectors: new Set(), parts: [], busy: false };
    ['fbTitle', 'fbAmount', 'fbDue', 'fbEnd', 'fbDesc', 'fbLate', 'fbClassFind', 'fbStudentFind', 'fbTplName', 'agFirst', 'agSignBy', 'agNote'].forEach(function (id) { $(id).value = ''; });
    $('fbLateDays').value = 7; $('fbWho').value = 'school'; $('fbRecurrence').value = 'monthly'; $('fbSkip').checked = false;
    ['fbCard', 'fbCash', 'fbTransfer'].forEach(function (id) { if ($(id)) $(id).checked = true; });
    $('fbEmail').checked = true; $('fbStatusWrap').hidden = true; $('fbStatusSel').value = 'active'; $('fbInstallmentNote').hidden = true; $('fbHow').hidden = false;
    $('fbMore').open = false; $('fbDest').value = String(D.defaultDestination);
    $('fbTerm').value = '';
    $('agFees').textContent = ''; feeRow({ name: '', per: 'student' }); $('agSib').checked = false; $('agSibBox').hidden = true; $('agSpread').value = '10';
    Array.prototype.forEach.call(document.querySelectorAll('input[name="agPlan"]'), function (i) { i.checked = i.value !== 'four'; });
    $('fbPartList').textContent = ''; showErr(''); drawTemplates(); drawCollectors(); applyWho();
    $('fbHow').querySelector('[data-how="agreement"]') && ($('fbHow').querySelector('[data-how="agreement"]').hidden = false);
    $('fbHow').querySelector('[data-how="installments"]').hidden = false;
    $('fbTplWrap').hidden = false;
  }
  function openNew() {
    reset(); applyHow(); FS.open('fbPanel');
  }
  var newBtn = $('fbNew'); if (newBtn) newBtn.addEventListener('click', openNew);
  if (D.can.create && /(^|[?&])new=1(&|$)/.test(location.search)) wait(openNew);

  function who() {
    var w = $('fbWho').value;
    return { applies_to: w, target_class_ids: w === 'classes' ? Array.from(form.classes) : [], target_student_ids: w === 'students' ? Array.from(form.students) : [] };
  }
  // New bill: who gets a sibling or staff discount, and what they will owe (nothing is saved).
  var discBox = $('fbDisc'), discLast = '', discTimer = null, discSeq = 0;
  function drawDisc(d) {
    discBox.textContent = '';
    if (!d || !d.count) { discBox.hidden = true; return; }
    discBox.appendChild(el('b', null, d.count === 1 ? '1 student gets a discount' : d.count + ' students get a discount'));
    d.items.slice(0, 5).forEach(function (i) {
      var line = el('div', 'fb-disc-line');
      line.appendChild(el('span', null, i.name + ' · ' + i.label));
      line.appendChild(el('span', 'n', FS.money(i.now) + ' (was ' + FS.money(i.was) + ')'));
      discBox.appendChild(line);
    });
    if (d.count > 5) discBox.appendChild(el('small', 'fs-muted', 'and ' + (d.count - 5) + ' more'));
    discBox.hidden = false;
  }
  function discPreview() {
    if (!discBox) return;
    if (form.mode !== 'new' || form.how === 'agreement') { discBox.hidden = true; return; }
    var amount = form.how === 'installments' && form.parts[0] ? form.parts[0].amount : $('fbAmount').value;
    var body = Object.assign({ amount: amount, due_date: $('fbDue').value, term_id: $('fbTerm').value, how: form.how }, who());
    var sig = JSON.stringify(body);
    if (sig === discLast) return;
    discLast = sig;
    if (!(Number(amount) > 0)) { discBox.hidden = true; return; }
    var mine = ++discSeq;
    FS.post(API + '/discount-preview', body).then(function (d) { if (mine === discSeq) drawDisc(d && d.success ? d : null); });
  }
  if (discBox) {
    var later = function () { clearTimeout(discTimer); discTimer = setTimeout(discPreview, 450); };
    $('fbPanel').addEventListener('input', later);
    $('fbPanel').addEventListener('change', later);
    $('fbPanel').addEventListener('click', later);
  }

  function billPayload(status) {
    var p = Object.assign({
      title: $('fbTitle').value.trim(), amount: $('fbAmount').value, due_date: $('fbDue').value, description: $('fbDesc').value,
      late_fee_amount: $('fbLate').value || 0, late_fee_after_days: $('fbLateDays').value || 7,
      accepts_card: $('fbCard') ? $('fbCard').checked : false, accepts_cash: $('fbCash').checked, accepts_transfer: $('fbTransfer') ? $('fbTransfer').checked : false,
      notify_email: $('fbEmail').checked, notify_sms: !!form.sms, assignee_ids: Array.from(form.collectors), payment_destination: $('fbDest').value,
      school_year_id: $('fbTerm').selectedOptions[0] ? $('fbTerm').selectedOptions[0].getAttribute('data-year') : '', term_id: $('fbTerm').value, status: status,
      how: form.how, recurrence: form.how === 'repeats' ? $('fbRecurrence').value : '', recurrence_end_date: form.how === 'repeats' ? $('fbEnd').value : '',
      exclude_non_school_days: form.how === 'repeats' && $('fbSkip').checked
    }, who());
    if (form.how === 'installments') p.parts = form.parts.map(function (x) { return { due_date: x.due, amount: x.amount }; });
    return p;
  }
  function agreementPayload(sendNow) {
    var fees = agFees(); var scope = $('fbWho').value;
    var body = { title: $('fbTitle').value.trim(), fee_name: fees.map(function (f) { return f.name; }), fee_amount: fees.map(function (f) { return f.amount; }), fee_per: fees.map(function (f) { return f.per; }),
      sibling_on: $('agSib').checked ? '1' : '', sibling_from: $('agSibFrom').value, sibling_kind: $('agSibKind').value, sibling_value: $('agSibValue').value,
      plans: agPlans(), first_due: $('agFirst').value, spread_months: $('agSpread').value, sign_by: $('agSignBy').value, note: $('agNote').value, school_year_id: $('agYear').value,
      class_scope: scope === 'classes' ? 'some' : 'all', class_ids: scope === 'classes' ? Array.from(form.classes) : [], then_send: sendNow ? '1' : '' };
    if (form.agId) body.id = form.agId;
    return body;
  }
  function busy(on) { form.busy = on; $('fbSubmit').disabled = on; $('fbDraft').disabled = on; }
  function submit(asDraft) {
    if (form.busy) return;
    showErr('');
    var req;
    if (form.how === 'agreement') {
      if (!$('fbTitle').value.trim()) return showErr('Give the agreement a name, such as Tuition 2026-27.');
      if (!$('agFirst').value) return showErr('Choose the first payment due date.');
      if ($('fbWho').value === 'classes' && !form.classes.size) return showErr('Choose one or more classes.');
      req = FS.post(API + '/agreements', agreementPayload(!asDraft));
    } else {
      var p = billPayload(asDraft ? 'draft' : (form.mode === 'edit' ? $('fbStatusSel').value : 'active'));
      if (!p.title) return showErr('Say what the bill is for.');
      if (!(Number(p.amount) > 0)) return showErr('Enter an amount above zero.');
      if (!p.due_date && form.how !== 'installments') return showErr('Choose a due date.');
      if (form.how === 'installments' && form.parts.some(function (x) { return !x.due || !(Number(x.amount) > 0); })) return showErr('Every installment needs a date and an amount.');
      if (p.applies_to === 'classes' && !p.target_class_ids.length) return showErr('Choose one or more classes.');
      if (p.applies_to === 'students' && !p.target_student_ids.length) return showErr('Choose one or more students.');
      if (form.how === 'repeats' && p.recurrence_end_date && p.recurrence_end_date < p.due_date) return showErr('“Until” can’t be before the first due date.');
      if (form.how === 'installments') { var sum = form.parts.reduce(function (t, x) { return t + Number(x.amount); }, 0); if (Math.abs(sum - Number(p.amount)) > 0.009) return showErr('The parts add up to ' + FS.money(sum) + ' but the total is ' + FS.money(Number(p.amount)) + '. Change a part or the total.'); }
      if (form.mode === 'edit') { p.bill_type = form.billType || (form.how === 'repeats' ? 'recurring' : 'one_time'); req = FS.post(API + '/' + form.id + '/edit', p); }
      else req = FS.post(API + '/create', p);
    }
    busy(true);
    req.then(function (r) { busy(false); if (!r.success) return showErr(r.message || 'That didn’t save. Try again.'); done(r.message || (asDraft ? 'Saved as a draft.' : 'Sent to families.')); });
  }
  $('fbSubmit').addEventListener('click', function () { submit(false); });
  $('fbDraft').addEventListener('click', function () { submit(true); });

  // ---------- a bill's own panel ----------
  var ask = { fn: null };
  function askFirst(text, yes, fn) { $('fbAskText').textContent = text; $('fbAskYes').textContent = yes; ask.fn = fn; $('fbAsk').hidden = false; $('fbBillFoot').hidden = true; }
  function askDone() { $('fbAsk').hidden = true; $('fbBillFoot').hidden = false; ask.fn = null; }
  $('fbAskNo').addEventListener('click', askDone);
  $('fbAskYes').addEventListener('click', function () { var f = ask.fn; askDone(); if (f) f(); });
  document.addEventListener('fs:closed', askDone);

  function btn(text, cls, fn) { var b = el('button', 'fs-btn' + (cls ? ' ' + cls : ''), text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function num3(label, value, cls) { var d = el('div', 'fs-num' + (cls ? ' ' + cls : '')); d.appendChild(el('span', null, label)); var bb = el('b', null, value); bb.setAttribute('data-fs-money', ''); d.appendChild(bb); return d; }
  function lines(title, items, empty, row) {
    var sec = el('section', 'fs-sec'); sec.appendChild(el('h3', null, title));
    if (!items.length) sec.appendChild(el('p', 'fs-muted', empty)); else items.slice(0, 200).forEach(function (x) { sec.appendChild(row(x)); });
    if (items.length > 200) sec.appendChild(el('p', 'fs-muted', 'Showing the first 200 of ' + items.length + '.'));
    return sec;
  }
  function openBill(b) {
    var body = $('fbBillBody'); var foot = $('fbBillFoot');
    body.textContent = ''; body.appendChild(el('p', 'fs-muted', 'Loading…')); foot.textContent = ''; askDone();
    $('fbBillTitle').textContent = b.t; $('fbBillSub').textContent = kindLine(b) + (b.who ? ' · ' + b.who : '');
    FS.open('fbBill');
    if (b.ag) return openAgreement(b);
    FS.get(API + '/' + b.id + '/detail.json').then(function (r) {
      body.textContent = '';
      if (!r.success) return body.appendChild(el('p', 'fs-flash is-bad', r.message || 'That bill couldn’t load.'));
      var nums = el('div', 'fs-nums is-3'); nums.appendChild(num3('Billed', FS.money(r.totals.billed))); nums.appendChild(num3('Collected', FS.money(r.totals.paid), 'is-good')); nums.appendChild(num3('Owed', FS.money(r.totals.owed), r.totals.owed > 0 ? 'is-bad' : ''));
      body.appendChild(nums);
      if (b.st === 'cancelled') body.appendChild(el('p', 'fs-flash is-bad', 'This bill is cancelled. Nobody owes anything on it.'));
      if (b.k === 'repeating' && b.occ) body.appendChild(el('p', 'fs-muted', 'Repeats ' + (EVERY[b.rec] || '') + ': ' + b.occ + ' due date' + (b.occ === 1 ? '' : 's') + ', ' + FS.money(b.amt) + ' each.'));
      body.appendChild(lines('Who still owes · ' + r.owing.length, r.owing, 'Nobody owes anything on this bill.', function (x) {
        var l = el('div', 'fs-line'); var left = el('div'); left.appendChild(document.createTextNode(x.name));
        if (x.auto) left.appendChild(el('span', 'fs-tag', 'Autopay'));
        left.appendChild(el('small', null, [x.cls, x.paid > 0 ? 'paid ' + FS.money(x.paid) : '', x.auto && b.due ? 'Autopay on ' + dateText(b.due) : ''].filter(Boolean).join(' · ')));
        l.appendChild(left); var ow = el('div', 'n', FS.money(x.owed)); ow.setAttribute('data-fs-money', ''); l.appendChild(ow); return l;
      }));
      body.appendChild(lines('Paid · ' + r.paid.length, r.paid, 'Nobody has paid yet.', function (x) {
        var l = el('div', 'fs-line'); var left = el('div'); left.appendChild(document.createTextNode(x.name)); left.appendChild(el('small', null, x.cls));
        l.appendChild(left); var n = el('div', 'n', FS.money(x.paid)); n.setAttribute('data-fs-money', ''); n.appendChild(el('small', 'fb-paid', 'paid')); l.appendChild(n); return l;
      }));
      if (r.truncated) body.appendChild(el('p', 'fs-muted', 'A very large bill: the first 3,000 students are shown.'));
      foot.textContent = '';
      if (D.can.remove && r.totals.paid <= 0 && b.st !== 'cancelled') { var del = btn('Delete', 'is-danger', function () { askFirst('Delete this bill? Nothing was paid on it.', 'Delete bill', function () { FS.post(API + '/' + b.id + '/delete', {}).then(function (x) { if (x.success) done('Bill deleted.'); else FS.toast(x.message || 'That didn’t work.', false); }); }); }); foot.appendChild(del); }
      if (D.can.remove && b.st !== 'cancelled') foot.appendChild(btn('Cancel bill', '', function () { askFirst('Cancel this bill? Unpaid shares are removed. What was paid stays.', 'Cancel bill', function () { FS.post(API + '/' + b.id + '/cancel', {}).then(function (x) { if (x.success) done('Bill cancelled.'); else FS.toast(x.message || 'That didn’t work.', false); }); }); }));
      if (D.can.create) foot.appendChild(btn('Edit', '', function () { editBill(r.bill, b); }));
      if (b.st === 'active' && r.totals.owed > 0) { var rem = btn('Remind who owes', 'is-primary', function () { rem.disabled = true; FS.post(API + '/' + b.id + '/remind', {}).then(function (x) { rem.disabled = false; FS.toast(x.message || (x.success ? 'Reminder sent.' : 'That didn’t work.'), x.success); }); }); foot.appendChild(rem); }
    });
  }

  function openAgreement(b) {
    var body = $('fbBillBody'); var foot = $('fbBillFoot');
    FS.get('/account/settings/finance/agreements/' + b.id + '/detail.json').then(function (r) {
      body.textContent = '';
      if (!r.success) return body.appendChild(el('p', 'fs-flash is-bad', r.message || 'That agreement couldn’t load.'));
      var waiting = r.families.filter(function (f) { return f.status !== 'signed'; }); var signed = r.families.filter(function (f) { return f.status === 'signed'; });
      var nums = el('div', 'fs-nums is-3'); nums.appendChild(num3('Families', String(r.families.length))); nums.appendChild(num3('Signed', String(signed.length), 'is-good')); nums.appendChild(num3('Waiting', String(waiting.length), waiting.length ? 'is-bad' : ''));
      body.appendChild(nums);
      body.appendChild(lines('Waiting to sign · ' + waiting.length, waiting, b.st === 'draft' ? 'Not sent yet.' : 'Every family has signed.', function (f) {
        var l = el('div', 'fs-line'); var left = el('div'); left.appendChild(document.createTextNode(f.parents || 'Family')); left.appendChild(el('small', null, f.children)); l.appendChild(left); l.appendChild(el('div', 'n', FS.money(f.total))); return l; }));
      body.appendChild(lines('Signed · ' + signed.length, signed, 'Nobody has signed yet.', function (f) {
        var l = el('div', 'fs-line'); var left = el('div'); left.appendChild(document.createTextNode(f.parents || 'Family')); left.appendChild(el('small', null, [f.children, f.plan, f.signedName ? 'signed by ' + f.signedName : ''].filter(Boolean).join(' · '))); l.appendChild(left); l.appendChild(el('div', 'n', FS.money(f.total))); return l; }));
      foot.textContent = '';
      var fail = function (x) { FS.toast(x.message || 'That didn’t work.', false); };
      if (b.st === 'draft' || signed.length === 0 && b.st !== 'closed') foot.appendChild(btn('Delete', 'is-danger', function () { askFirst('Delete this agreement? Nobody has signed it.', 'Delete agreement', function () { FS.post(API + '/agreements/' + b.id + '/delete', {}).then(function (x) { if (x.success) done('Agreement deleted.'); else fail(x); }); }); }));
      if (b.st === 'sent') foot.appendChild(btn('Close', '', function () { askFirst('Close this agreement? Families who haven’t signed can no longer sign it. Signed families keep their bills.', 'Close agreement', function () { FS.post(API + '/agreements/' + b.id + '/close', {}).then(function (x) { if (x.success) done('Agreement closed.'); else fail(x); }); }); }));
      if (b.st === 'draft') foot.appendChild(btn('Edit', '', function () { editAgreement(b); }));
      if (b.st === 'sent') foot.appendChild(btn('Add new families', '', function () { FS.post(API + '/agreements/' + b.id + '/send', {}).then(function (x) { if (x.success) done(x.message); else fail(x); }); }));
      if (b.st === 'sent' && waiting.length) { var rem = btn('Remind families', 'is-primary', function () { rem.disabled = true; FS.post(API + '/agreements/' + b.id + '/remind', {}).then(function (x) { rem.disabled = false; FS.toast(x.message || 'Done.', x.success); }); }); foot.appendChild(rem); }
      if (b.st === 'draft') { var send = btn('Send to families', 'is-primary', function () { send.disabled = true; FS.post(API + '/agreements/' + b.id + '/send', {}).then(function (x) { if (x.success) done(x.message); else { send.disabled = false; fail(x); } }); }); foot.appendChild(send); }
    });
  }

  function editBill(bill, row) {
    reset(); form.mode = 'edit'; form.id = bill.id; form.billType = bill.bill_type; form.sms = bill.notify_sms;
    form.how = bill.bill_type === 'recurring' ? 'repeats' : 'once';
    $('fbTitle').value = bill.title; $('fbAmount').value = bill.amount; $('fbDue').value = bill.due_date; $('fbDesc').value = bill.description;
    $('fbLate').value = bill.late_fee_amount || ''; $('fbLateDays').value = bill.late_fee_after_days || 7;
    $('fbRecurrence').value = bill.recurrence || 'monthly'; $('fbEnd').value = bill.recurrence_end_date; $('fbSkip').checked = bill.exclude_non_school_days;
    $('fbWho').value = bill.applies_to; form.classes = new Set(bill.target_class_ids.map(Number)); form.students = new Set(bill.target_student_ids.map(Number)); applyWho();
    if ($('fbCard')) $('fbCard').checked = bill.accepts_card; $('fbCash').checked = bill.accepts_cash; if ($('fbTransfer')) $('fbTransfer').checked = bill.accepts_transfer;
    $('fbEmail').checked = bill.notify_email;
    form.collectors = new Set(bill.assignee_ids.map(Number)); drawCollectors();
    if (bill.payment_destination && $('fbDest').querySelector('option[value="' + bill.payment_destination + '"]')) $('fbDest').value = bill.payment_destination;
    if (bill.term_id && $('fbTerm').querySelector('option[value="' + bill.term_id + '"]')) $('fbTerm').value = String(bill.term_id);
    $('fbStatusWrap').hidden = false; $('fbStatusSel').value = ['active', 'draft', 'scheduled'].indexOf(bill.status) >= 0 ? bill.status : 'active';
    $('fbTplWrap').hidden = true;
    if (bill.bill_type === 'installment') { $('fbHow').hidden = true; $('fbInstallmentNote').hidden = false; }
    else { $('fbHow').querySelector('[data-how="installments"]').hidden = true; var a = $('fbHow').querySelector('[data-how="agreement"]'); if (a) a.hidden = true; }
    $('fbMore').open = !!(bill.late_fee_amount || bill.assignee_ids.length || bill.description || bill.status !== 'active');
    applyHow(); FS.open('fbPanel');
  }
  function editAgreement(b) {
    reset(); form.mode = 'edit'; form.how = 'agreement'; form.agId = b.id; var a = b.full;
    $('fbTitle').value = a.title; $('agFirst').value = a.first_due || ''; $('agSpread').value = String(a.spread_months || 10); $('agSignBy').value = a.sign_by || ''; $('agNote').value = a.note || ''; $('agYear').value = a.school_year_id || '';
    $('agFees').textContent = ''; (a.fees || []).forEach(feeRow); if (!(a.fees || []).length) feeRow({ per: 'student' });
    if (a.sibling) { $('agSib').checked = true; $('agSibBox').hidden = false; $('agSibFrom').value = String(a.sibling.from); $('agSibKind').value = a.sibling.kind; $('agSibValue').value = a.sibling.value; }
    Array.prototype.forEach.call(document.querySelectorAll('input[name="agPlan"]'), function (i) { i.checked = (a.plans || []).indexOf(i.value) >= 0; });
    if (a.class_ids && a.class_ids.length) { $('fbWho').value = 'classes'; form.classes = new Set(a.class_ids.map(Number)); }
    $('fbHow').hidden = true; applyWho(); applyHow(); agPreview(); FS.open('fbPanel');
  }

  wait(render);
  if (!window.FS) window.addEventListener('DOMContentLoaded', function () { /* FS loads deferred before load */ });
})();
