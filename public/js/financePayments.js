/* Finance › Payments (feature finance_simple): the Payments and Payouts tabs. Uses window.FS (financeSimple.js). */
(function () {
  'use strict';
  var page = document.getElementById('fpPage');
  if (!page || !window.FS) return;
  var root = document.getElementById('fpRoot');
  var FS = window.FS, esc = FS.esc;
  var collCount = 0;

  // ---- Tabs: Payments | Payouts (only when the person has both)
  function setTab(t) {
    page.setAttribute('data-tab', t);
    var pp = document.getElementById('fpRoot'), po = document.getElementById('fpoRoot');
    if (pp) pp.hidden = t !== 'payments';
    if (po) po.hidden = t !== 'payouts';
    ['fpRecordBtn'].forEach(function (id) { var b = document.getElementById(id); if (b) b.hidden = t !== 'payments'; });
    var n = document.getElementById('fpoNew'); if (n) n.hidden = t !== 'payouts';
    syncCollBtn();
    page.querySelectorAll('.fp-tabs button').forEach(function (b) { var on = b.getAttribute('data-tab') === t; b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-selected', String(on)); });
    var sub = document.querySelector('.fs-head-text p'); if (sub) sub.textContent = page.getAttribute('data-sub-' + t) || '';
    if (t === 'payouts' && window.FPOut) window.FPOut.show();
  }
  function syncCollBtn() {
    var b = document.getElementById('fpCollBtn'); if (!b) return;
    b.hidden = !(collCount > 0 && page.getAttribute('data-tab') === 'payments');
    var c = document.getElementById('fpCollN'); if (c) c.textContent = '(' + collCount + ')';
  }
  page.querySelectorAll('.fp-tabs button').forEach(function (b) { b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); }); });
  setTab(page.getAttribute('data-tab') || 'payments');
  if (!root) return;

  var canRecord = root.getAttribute('data-can-record') === '1';
  var canRemove = root.getAttribute('data-can-remove') === '1';
  var canRefund = root.getAttribute('data-can-refund') === '1';
  var $ = function (id) { return document.getElementById(id); };
  // Pages strip <footer> tags, so the panel's button bar is a div.
  function footOf(panel, id) {
    var f = document.getElementById(id);
    if (!f) { f = document.createElement('div'); f.className = 'fs-foot'; f.id = id; panel.appendChild(f); }
    return f;
  }
  var state = { page: 1, size: 20, q: '', how: '' };
  var pager = null, timer = null, silent = true;

  function dateText(v) {
    if (!v) return '';
    var d = new Date(v);
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function qs() {
    var p = new URLSearchParams({ page: state.page, size: state.size });
    if (state.q) p.set('q', state.q);
    if (state.how) p.set('how', state.how);
    return p.toString();
  }

  function draw(data) {
    var body = $('fpBody');
    if (data.nums) {
      $('fpNumWeek').textContent = FS.money(data.nums.week);
      $('fpNumOnline').textContent = FS.money(data.nums.online);
      $('fpNumOffice').textContent = FS.money(data.nums.office);
    }
    if (!data.rows.length) {
      var filtered = state.q || state.how;
      body.innerHTML = '<tr><td colspan="6"><p class="fs-empty">' + (filtered ? 'No payment matches.' : 'No payments yet. They show here as families pay or you record them.') + '</p></td></tr>';
    } else {
      body.innerHTML = data.rows.map(function (r) {
        var who = '<b>' + esc(r.student) + '</b><small class="fp-sm-only">' + esc([r.bill_title, r.how].filter(Boolean).join(' · ')) + '</small>' + (r.payer ? '<small>Paid by ' + esc(r.payer) + '</small>' : '') + (r.reference ? '<small>' + (/^(pi|ch|py)_/.test(r.reference) ? 'Stripe ref ' : 'Ref ') + esc(r.reference) + '</small>' : '');
        // A refund is a negative row, so its amount already carries the minus sign.
        var amt = FS.money(r.amount);
        var acts = '<a class="fs-btn is-quiet" href="/account/settings/my-paygira/receipt/' + r.payment_id + '" target="_blank" rel="noopener">Receipt</a>';
        // Where refunds are on, a payment Stripe took or one that has a refund is never deleted: it is refunded.
        var deletable = canRemove && !r.is_refund && !(canRefund && (r.online || r.refunded > 0));
        if (canRefund && !r.is_refund && r.refundable > 0.004) acts += '<button type="button" class="fs-btn is-quiet" data-refund="' + r.payment_id + '" aria-label="Refund payment">Refund</button>';
        if (deletable) acts += '<button type="button" class="fs-btn is-quiet" data-del="' + r.payment_id + '" aria-label="Delete payment">Delete</button>';
        var tag = r.is_refund ? ' <span class="fs-pill is-late">' + esc((r.reversal && r.reversal.label) || 'Refund') + '</span>'
          : (r.refunded > 0.004 ? ' <span class="fs-pill is-part">' + (r.refundable > 0.004 ? 'Part refunded' : 'Refunded') + '</span>' : '');
        var why = r.is_refund && r.reversal && r.reversal.reason ? '<small>' + esc(r.reversal.reason) + '</small>' : '';
        return '<tr' + (r.is_refund ? ' class="is-refund"' : '') + '><td>' + esc(dateText(r.received_at)) + '</td><td class="fp-who">' + who + why + '</td><td>' + esc(r.bill_title || '') + '</td>' +
          '<td>' + esc(r.how) + tag + '</td><td class="n' + (r.is_refund ? ' is-refund' : '') + '"><b data-fs-money>' + esc(amt) + '</b></td><td><div class="fp-act">' + acts + '</div></td></tr>';
      }).join('');
      body.querySelectorAll('[data-del]').forEach(function (b, i) {
        b.addEventListener('click', function () { openDelete(data.rows.filter(function (r) { return String(r.payment_id) === b.getAttribute('data-del'); })[0]); });
      });
      body.querySelectorAll('[data-refund]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (window.FSRefund) window.FSRefund.open(Number(b.getAttribute('data-refund')), { onDone: function () { load(); loadCollections(); } });
        });
      });
    }
    if (pager) pager.show(data.total, state.page);
  }

  function load() {
    FS.get('/account/settings/finance/payments.json?' + qs()).then(function (d) {
      if (!d || d.success === false) { $('fpBody').innerHTML = '<tr><td colspan="6"><p class="fs-empty">' + esc((d && d.message) || 'Payments couldn’t load.') + '</p></td></tr>'; return; }
      draw(d);
    });
  }
  function reset() { state.page = 1; clearTimeout(timer); timer = setTimeout(load, 220); }
  $('fpSearch').addEventListener('input', function () { state.q = this.value.trim(); reset(); });
  $('fpHow').addEventListener('change', function () { state.how = this.value; reset(); });

  // ---- Delete (a confirm step inside the panel)
  function openDelete(r) {
    if (!r) return;
    $('fpDetailTitle').textContent = 'Delete this payment?';
    $('fpDetailSub').textContent = r.student + ' · ' + FS.money(r.amount) + ' · ' + dateText(r.received_at);
    // Paid online through Stripe: deleting the record never gives the money back.
    var online = /^(pi_|ch_)/.test(String(r.reference || ''));
    $('fpDetailBody').innerHTML = '<p class="fp-conf-note">Use this for a payment recorded by mistake. The bill goes back to owing this amount. To give money back to a family, use Refund instead.</p>' +
      (online ? '<p class="fs-flash is-bad">This was paid online through Stripe. Deleting it here does not return the money to the parent. Refund it in your Stripe account first, and delete it here only after that.</p>' : '') +
      '<div class="fs-field"><label for="fpDelNote">Why (optional)</label><input id="fpDelNote" maxlength="200" placeholder="e.g. Entered twice"></div>' +
      '<p class="fs-flash is-bad" id="fpDelErr" role="alert" hidden></p>';
    footOf($('fpDetail'), 'fpDetailFoot').innerHTML = '<button type="button" class="fs-btn" data-fs-close>Keep it</button><button type="button" class="fs-btn is-danger" id="fpDelGo">Delete payment</button>';
    $('fpDelGo').addEventListener('click', function () {
      var btn = this; btn.disabled = true;
      FS.post('/account/settings/finance/payments/' + r.payment_id + '/delete.json', { correction_note: $('fpDelNote').value }).then(function (d) {
        btn.disabled = false;
        if (d && d.success) { FS.close(); FS.toast(d.message || 'Payment deleted.'); load(); loadCollections(); }
        else { var e = $('fpDelErr'); e.textContent = (d && d.message) || 'That didn’t go through.'; e.hidden = false; }
      });
    });
    FS.open('fpDetail');
  }

  // ---- Class collections: a button in the header opens the list in a side panel
  var coll = { waiting: [], signed: [] };
  function loadCollections() {
    return FS.get('/account/settings/finance/collections.json').then(function (d) {
      if (!d || d.success === false) { collCount = 0; syncCollBtn(); return; }
      coll.waiting = d.waiting || []; coll.signed = d.signed || [];
      collCount = coll.waiting.length; syncCollBtn();
      if (page && $('fpColl') && !$('fpColl').hidden) drawCollections();
    });
  }
  function collRow(kind, i, title, small, amount, pill) {
    return '<button type="button" class="fp-row" data-' + kind + '="' + i + '"><span><b>' + title + (pill || '') + '</b><small>' + small + '</small></span><span class="n" data-fs-money>' + FS.money(amount) + '</span></button>';
  }
  function drawCollections() {
    var html = '<div class="fs-sec"><h3>Waiting to be signed off</h3>';
    html += coll.waiting.length ? '<div class="fp-collect">' + coll.waiting.map(function (w, i) {
      return collRow('wait', i, esc(w.title) + (w.occurrence_date ? ' · ' + esc(dateText(w.occurrence_date + 'T00:00:00')) : ''), w.students + ' student' + (w.students === 1 ? '' : 's') + ' paid in class', w.total);
    }).join('') + '</div>' : '<p class="fs-muted">Nothing is waiting.</p>';
    html += '</div>';
    if (coll.signed.length) {
      html += '<div class="fs-sec"><h3>Signed off</h3><div class="fp-collect">' + coll.signed.slice(0, 10).map(function (s, i) {
        return collRow('signed', i, esc(s.bill) + (s.date ? ' · ' + esc(dateText(s.date + 'T00:00:00')) : ''), 'By ' + esc(s.signer || 'staff') + ' · ' + esc(dateText(s.at)) + (s.className ? ' · ' + esc(s.className) : ''), s.total);
      }).join('') + '</div></div>';
    }
    var body = $('fpCollBody');
    body.innerHTML = html;
    body.querySelectorAll('[data-wait]').forEach(function (b) { b.onclick = function () { openWaiting(coll.waiting[Number(b.getAttribute('data-wait'))]); }; });
    body.querySelectorAll('[data-signed]').forEach(function (b) { b.onclick = function () { openSigned(coll.signed[Number(b.getAttribute('data-signed'))]); }; });
  }
  function backButton() { return '<button type="button" class="fs-btn" id="fpBackColl">Class collections</button>'; }
  function wireBack() { var b = $('fpBackColl'); if (b) b.addEventListener('click', function () { FS.open('fpColl'); drawCollections(); }); }
  function reopenCollections() { return loadCollections().then(function () { drawCollections(); FS.open('fpColl'); }); }
  if ($('fpCollBtn')) $('fpCollBtn').addEventListener('click', function () { drawCollections(); FS.open('fpColl'); loadCollections(); });

  function openWaiting(w) {
    if (!w) return;
    $('fpDetailTitle').textContent = w.title;
    $('fpDetailSub').textContent = (w.occurrence_date ? dateText(w.occurrence_date + 'T00:00:00') + ' · ' : '') + FS.money(w.total) + ' paid in class';
    $('fpDetailBody').innerHTML = '<p class="fs-muted">Loading…</p>';
    footOf($('fpDetail'), 'fpDetailFoot').innerHTML = backButton();
    wireBack();
    FS.open('fpDetail');
    FS.get('/account/settings/finance/collections/detail.json?bill_id=' + w.bill_id + (w.occurrence_date ? '&date=' + w.occurrence_date : '')).then(function (d) {
      var rows = (d && d.rows) || [];
      $('fpDetailBody').innerHTML = '<div class="fs-sec"><h3>Paid by</h3>' + (rows.map(function (r) { return '<div class="fs-line"><span>' + esc(r.student || 'Student') + '</span><span class="n" data-fs-money>' + FS.money(r.amount) + '</span></div>'; }).join('') || '<p class="fs-muted">Nothing found.</p>') + '</div>' +
        '<div class="fs-sec"><h3>Sign off</h3><p class="fs-muted">Confirm everything collected has been handed in. Your name and password are needed.</p>' +
        '<div class="fs-field"><label for="fpSoName">Full name</label><input id="fpSoName" autocomplete="name"></div>' +
        '<div class="fs-field"><label for="fpSoPass">Your password</label><input id="fpSoPass" type="password" autocomplete="current-password"></div>' +
        '<p class="fs-flash is-bad" id="fpSoErr" role="alert" hidden></p></div>';
      footOf($('fpDetail'), 'fpDetailFoot').innerHTML = backButton() + '<button type="button" class="fs-btn is-primary" id="fpSoGo">Sign off</button>';
      wireBack();
      $('fpSoGo').addEventListener('click', function () {
        var btn = this; btn.disabled = true;
        FS.post('/account/settings/my-paygira/signoff', { bill_id: w.bill_id, occurrence_date: w.occurrence_date || '', full_name: $('fpSoName').value, password: $('fpSoPass').value }).then(function (r) {
          btn.disabled = false;
          if (r && (r.ok || r.success)) { FS.toast(r.message || 'Signed off.'); load(); reopenCollections(); }
          else { var e = $('fpSoErr'); e.textContent = (r && r.message) || 'That didn’t go through.'; e.hidden = false; }
        });
      });
    });
  }

  function openSigned(s) {
    $('fpDetailTitle').textContent = s.bill;
    $('fpDetailSub').textContent = 'Signed off by ' + (s.signer || 'staff') + ' · ' + dateText(s.at);
    $('fpDetailBody').innerHTML = '<div class="fs-sec"><div class="fs-line"><span>Students</span><span class="n">' + s.students + '</span></div>' +
      '<div class="fs-line"><span>Collected</span><span class="n" data-fs-money>' + FS.money(s.total) + '</span></div>' +
      (s.date ? '<div class="fs-line"><span>Date</span><span class="n">' + esc(dateText(s.date + 'T00:00:00')) + '</span></div>' : '') +
      (s.className ? '<div class="fs-line"><span>Class</span><span class="n">' + esc(s.className) + '</span></div>' : '') +
      (s.reopened ? '<div class="fs-line"><span>Reopened for correction</span><span class="n">' + s.reopened + '×</span></div>' : '') + '</div>' +
      (canRemove ? '<p class="fs-muted">Reopen it to correct a payment. It goes back to the person who collected it and can be signed off again.</p><p class="fs-flash is-bad" id="fpUnErr" role="alert" hidden></p>' : '');
    footOf($('fpDetail'), 'fpDetailFoot').innerHTML = (canRemove ? '<button type="button" class="fs-btn is-danger" id="fpUnGo">Reopen sign-off</button>' : '') +
      backButton() + '<a class="fs-btn is-primary" href="/account/settings/finance/signoffs/' + s.id + '/report" target="_blank" rel="noopener">View report</a>';
    wireBack();
    var go = $('fpUnGo');
    if (go) go.addEventListener('click', function () {
      if (go.getAttribute('data-sure') !== '1') { go.setAttribute('data-sure', '1'); go.textContent = 'Yes, reopen it'; return; }
      go.disabled = true;
      FS.post('/account/settings/finance/signoffs/' + s.id + '/unsign.json', {}).then(function (d) {
        go.disabled = false;
        if (d && d.success) { FS.toast(d.message || 'Sign-off reopened.'); load(); reopenCollections(); }
        else { var e = $('fpUnErr'); e.textContent = (d && d.message) || 'That didn’t go through.'; e.hidden = false; }
      });
    });
    FS.open('fpDetail');
  }

  // ---- Record a payment
  var chosen = null, searchTimer = null;
  function pickStudent(id, name) {
    chosen = { id: id, name: name };
    $('fpStudent').hidden = true; $('fpStudentList').hidden = true;
    $('fpStudentName').textContent = name; $('fpStudentPicked').hidden = false;
    $('fpBill').disabled = true; $('fpBill').innerHTML = '<option value="">Loading…</option>';
    FS.get('/account/settings/finance/record/student/' + id + '.json').then(function (d) {
      if (!d || d.success === false) { $('fpBill').innerHTML = '<option value="">' + esc((d && d.message) || 'Couldn’t load') + '</option>'; return; }
      if (!chosen.name && d.student) { chosen.name = d.student.name; $('fpStudentName').textContent = d.student.name; }
      var bills = d.bills || [];
      $('fpBill').innerHTML = bills.length ? bills.map(function (b) { return '<option value="' + b.assignment_id + '" data-owed="' + b.owed + '">' + esc(b.title) + ' · owes ' + esc(FS.money(b.owed)) + '</option>'; }).join('') : '<option value="">Nothing owed</option>';
      $('fpBill').disabled = !bills.length;
      $('fpBillHint').textContent = bills.length ? '' : 'This student has no open bills.';
      if (bills.length) { $('fpAmount').value = Number(bills[0].owed).toFixed(2); }
      $('fpPayer').innerHTML = '<option value="">Don’t say who paid</option>' + (d.parents || []).map(function (p) { return '<option value="' + p.id + '">' + esc(p.name) + '</option>'; }).join('');
    });
  }
  function resetRecord() {
    chosen = null;
    $('fpRecordForm').reset();
    $('fpStudent').hidden = false; $('fpStudentPicked').hidden = true; $('fpStudentList').hidden = true;
    $('fpBill').disabled = true; $('fpBill').innerHTML = '<option value="">Choose a student first</option>'; $('fpBillHint').textContent = '';
    $('fpPayer').innerHTML = '<option value="">Don’t say who paid</option>';
    $('fpRecordErr').hidden = true;
    $('fpDate').value = window.ManagiraTime ? window.ManagiraTime.todayKey() : new Date().toISOString().slice(0, 10);
    $('fpDate').max = $('fpDate').value;
  }
  function openRecord(studentId, name) {
    resetRecord();
    FS.open('fpRecord');
    if (studentId) {
      if (name) pickStudent(studentId, name);
      else pickStudent(studentId, '');
    }
  }
  if (canRecord) {
    $('fpRecordBtn').addEventListener('click', function () { openRecord(); });
    $('fpStudentChange').addEventListener('click', function () { resetRecord(); $('fpStudent').focus(); });
    $('fpBill').addEventListener('change', function () { var o = this.options[this.selectedIndex]; if (o && o.getAttribute('data-owed')) $('fpAmount').value = Number(o.getAttribute('data-owed')).toFixed(2); });
    $('fpStudent').addEventListener('input', function () {
      var q = this.value.trim(), list = $('fpStudentList');
      clearTimeout(searchTimer);
      if (q.length < 2) { list.hidden = true; return; }
      searchTimer = setTimeout(function () {
        FS.get('/account/settings/finance/record/students.json?q=' + encodeURIComponent(q)).then(function (d) {
          var st = (d && d.students) || [];
          list.innerHTML = st.length ? st.map(function (s) { return '<button type="button" data-id="' + s.id + '" data-name="' + esc(s.name) + '"><span>' + esc(s.name) + '</span><small>' + (s.owed > 0 ? 'owes ' + esc(FS.money(s.owed)) : 'owes nothing') + '</small></button>'; }).join('') : '<p>No student found.</p>';
          list.hidden = false;
          list.querySelectorAll('button').forEach(function (b) { b.addEventListener('click', function () { pickStudent(Number(b.getAttribute('data-id')), b.getAttribute('data-name')); }); });
        });
      }, 200);
    });
    $('fpRecordForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = $('fpRecordErr'); err.hidden = true;
      var aid = $('fpBill').value, amount = Number($('fpAmount').value);
      if (!chosen) { err.textContent = 'Choose the student.'; err.hidden = false; return; }
      if (!aid) { err.textContent = 'Choose the bill this payment is for.'; err.hidden = false; return; }
      if (!(amount > 0)) { err.textContent = 'Enter the amount received.'; err.hidden = false; return; }
      var btn = $('fpRecordSave'); btn.disabled = true;
      FS.post('/account/settings/finance/record/payment.json', {
        assignment_id: aid, amount: amount, method: $('fpMethod').value, reference: $('fpRef').value, notes: $('fpNotes').value,
        paid_by_guardian: $('fpPayer').value, received_on: $('fpDate').value
      }).then(function (d) {
        btn.disabled = false;
        if (d && d.success) { FS.close(); FS.toast(d.message || 'Payment recorded.'); load(); }
        else { err.textContent = (d && d.message) || 'That didn’t go through.'; err.hidden = false; }
      });
    });
    var pre = Number(root.getAttribute('data-open-record')) || 0;
    if (pre) openRecord(pre);
  }

  pager = FS.pager($('fpPager'), 'finance-payments', 0, function (s) {
    state.size = s.size;
    if (silent) return;
    state.page = s.page;
    load();
  });
  silent = false;
  load();
  loadCollections();
})();
