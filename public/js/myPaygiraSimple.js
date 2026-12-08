/* Class Finance (PayGira), simple version: one bill at a time, tap to mark a student paid,
   mark several, and one sign-off step. Same routes and fields as the classic page. */
(function () {
  'use strict';
  var root = document.getElementById('mps');
  var dataEl = document.getElementById('mpsData');
  if (!root || !dataEl) return;
  var D = {};
  try { D = JSON.parse(dataEl.textContent || '{}'); } catch (e) { D = {}; }
  var bills = D.bills || [];
  var $ = function (id) { return document.getElementById(id); };
  var base = '/account/settings/my-paygira';
  var q = D.query || '';

  var st = { billId: null, date: '', snap: {}, several: false, picked: {}, search: '' };

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(v) {
    try { return new Intl.NumberFormat(D.locale, { style: 'currency', currency: D.currency }).format(Number(v || 0)); }
    catch (e) { return D.currency + ' ' + Number(v || 0).toFixed(2); }
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function fmtDate(v, noDow) {
    if (!v) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(v);
    if (isNaN(d)) return '';
    var out = (noDow ? '' : DOW[d.getDay()] + ', ') + MON[d.getMonth()] + ' ' + d.getDate();
    if (d.getFullYear() !== new Date().getFullYear()) out += ', ' + d.getFullYear();
    return out;
  }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function nameOf(s) {
    var f = String(s.first_name || '').trim(), l = String(s.last_name || '').trim();
    if (D.nameFormat === 'last_first') return l && f ? l + ', ' + f : (l || f || 'Student');
    return (f + ' ' + l).trim() || 'Student';
  }
  function img(u) { return u && u !== 'profilePlaceholder.png' ? u : '/images/profilePlaceholder.png'; }
  function toast(msg, bad) {
    var t = $('mpsToast'); t.textContent = msg; t.className = 'mps-toast show' + (bad ? ' bad' : '');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'mps-toast'; }, 3800);
  }
  function parse(res) {
    return res.json().catch(function () { return { ok: false, message: 'Unexpected response from the server.' }; }).then(function (p) {
      if (!res.ok || p.ok === false) throw new Error((p && p.message) || 'That did not work.');
      return p;
    });
  }
  function bill() { return bills.filter(function (b) { return Number(b.bill_id) === Number(st.billId); })[0] || null; }
  function recurring(b) { return b && b.bill_type === 'recurring'; }

  // Repeating bills: the dates a collector can pick (same rules as the classic page).
  var STEP = { daily: 1, weekly: 7, monthly: 30, term: 90, year: 365 };
  function advance(d, r) {
    var n = new Date(d.getTime());
    switch (String(r || '').toLowerCase()) {
      case 'daily': n.setDate(n.getDate() + 1); return n;
      case 'weekly': n.setDate(n.getDate() + 7); return n;
      case 'monthly': n.setMonth(n.getMonth() + 1); return n;
      case 'term': n.setMonth(n.getMonth() + 3); return n;
      case 'year': n.setFullYear(n.getFullYear() + 1); return n;
    }
    return null;
  }
  function occurrences(b) {
    var step = STEP[String(b.recurrence || '').toLowerCase()];
    if (!step) return [];
    var off = {}; (b.signed_off_dates || []).forEach(function (v) { off[String(v)] = 1; });
    var today = window.ManagiraTime ? window.ManagiraTime.todayDate() : new Date(); today.setHours(0, 0, 0, 0);
    var rows = [];
    function add(d) {
      if (off[iso(d)]) return;
      var diff = Math.round((d - today) / 86400000);
      rows.push({ iso: iso(d), diff: diff });
    }
    if ((b.scheduled_occurrence_dates || []).length) {
      b.scheduled_occurrence_dates.forEach(function (k) { var d = new Date(k + 'T00:00:00'); if (!isNaN(d)) add(d); });
      return rows;
    }
    var anchor = b.due_date ? new Date(b.due_date) : new Date();
    if (isNaN(anchor)) anchor = new Date();
    anchor.setHours(0, 0, 0, 0);
    var endIso = b.recurrence_end_date || b.term_end_date || '';
    var end = endIso ? new Date(endIso + 'T00:00:00') : null;
    if (end && !isNaN(end) && end >= anchor) {
      var c = new Date(anchor.getTime());
      for (var g = 0; g < 5000 && c <= end; g++) { add(c); var n = advance(c, b.recurrence); if (!n || n.getTime() === c.getTime()) break; c = n; }
      if (rows.length) return rows;
    }
    var back = b.recurrence === 'monthly' ? 4 : (b.recurrence === 'weekly' ? 8 : 14);
    var fwd = b.recurrence === 'monthly' ? 6 : (b.recurrence === 'weekly' ? 12 : 14);
    for (var i = -back; i <= fwd; i++) { var d2 = new Date(anchor); d2.setDate(anchor.getDate() + i * step); add(d2); }
    return rows;
  }
  function dateWords(o, rec) {
    var f = fmtDate(o.iso, true);
    if (o.diff === 0) return 'Today, ' + f;
    if (o.diff === -1) return 'Yesterday, ' + f;
    if (o.diff === 1) return 'Tomorrow, ' + f;
    return fmtDate(o.iso);
  }

  // What each student owes, for the chosen bill (and date, for a repeating one).
  function snapKey() { return st.billId + ':' + st.date; }
  function loadSnap(force) {
    var b = bill();
    if (!recurring(b) || !st.date) return Promise.resolve();
    var key = snapKey();
    if (st.snap[key] && !force) return Promise.resolve();
    var url = base + '/occurrence-summary?bill_id=' + encodeURIComponent(b.bill_id) + '&date=' + encodeURIComponent(st.date) + (D.classId ? '&classId=' + encodeURIComponent(D.classId) : '');
    return fetch(url, { headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { if (!r.ok) throw new Error('Could not load this date.'); return r.json(); })
      .then(function (p) { var m = {}; (p.items || []).forEach(function (i) { m[String(i.assignment_id)] = i; }); st.snap[key] = m; })
      .catch(function (e) { toast(e.message, true); st.snap[key] = {}; });
  }
  function rows() {
    var b = bill(); if (!b) return [];
    var m = recurring(b) ? (st.snap[snapKey()] || {}) : null;
    return (b.students || []).map(function (s) {
      var due, paid, owe, status;
      if (m) {
        var i = m[String(s.assignment_id)] || {};
        due = Number(i.due_amount || 0); paid = Number(i.paid_on_date || 0); owe = Math.max(Number(i.outstanding || 0), 0); status = i.status || s.status;
      } else {
        var billed = Number(isFinite(Number(s.scheduled_billed_total)) && s.scheduled_billed_total != null ? s.scheduled_billed_total : s.amount || 0);
        due = billed + Number(s.late_fee_applied || 0); paid = Number(s.amount_paid || 0); owe = Math.max(due - paid, 0); status = s.status;
      }
      return { s: s, name: nameOf(s), due: due, paid: paid, owe: owe, status: owe <= 0 ? 'paid' : (paid > 0 ? 'partial' : (status === 'overdue' ? 'overdue' : 'owes')) };
    }).sort(function (a, b2) { return a.name.localeCompare(b2.name); });
  }
  function totals(list) {
    return list.reduce(function (t, r) { t.paid += r.paid; t.owe += r.owe; if (r.owe <= 0) t.done++; return t; }, { paid: 0, owe: 0, done: 0 });
  }

  var WORDS = { paid: 'Paid', partial: 'Part paid', overdue: 'Overdue', owes: 'Owes' };
  function render() {
    var b = bill(); if (!b) return;
    var ready = !recurring(b) || (st.date && st.snap[snapKey()]);
    var list = ready ? rows() : [];
    var t = totals(list);
    $('mpsCollected').textContent = ready ? money(t.paid) : '-';
    $('mpsLeft').textContent = ready ? money(t.owe) : '-';
    $('mpsLeft').className = t.owe > 0 && ready ? 'warn' : '';
    $('mpsCount').textContent = ready ? String(list.length) : '-';
    $('mpsCountSub').textContent = ready ? (t.done + ' paid') : '';

    var term = st.search.trim().toLowerCase();
    var shown = term ? list.filter(function (r) { return r.name.toLowerCase().indexOf(term) !== -1; }) : list;
    var html = '';
    if (!ready) html = '<div class="mps-loading">Loading…</div>';
    else if (!shown.length) html = '<div class="mps-loading">' + (list.length ? 'No student matches.' : 'No students on this bill.') + '</div>';
    else shown.forEach(function (r) {
      var id = r.s.assignment_id;
      var left;
      if (st.several && r.owe > 0) {
        left = '<label class="mps-tick"><input type="checkbox" data-pick="' + id + '"' + (st.picked[id] ? ' checked' : '') + ' aria-label="Select ' + esc(r.name) + '"></label>';
      } else left = '';
      var act = '';
      if (r.owe > 0 && !st.several) {
        act = '<button type="button" class="mps-btn primary sm" data-pay="' + id + '" title="Record ' + esc(money(r.owe)) + ' as paid">Paid ' + esc(money(r.owe)) + '</button>' +
              '<button type="button" class="mps-btn quiet sm icon" data-edit="' + id + '" aria-label="Other amount or method for ' + esc(r.name) + '">Edit</button>';
      } else if (r.owe <= 0 && Number(r.s.amount_paid || 0) > 0) {
        act = (r.s.last_payment_id ? '<a class="mps-link" href="' + base + '/receipt/' + encodeURIComponent(r.s.last_payment_id) + '" target="_blank" rel="noopener">Receipt</a>' : '')
          + '<a class="mps-link" href="' + base + '/invoice/' + id + '" target="_blank" rel="noopener">Invoice</a>';
      }
      html += '<div class="mps-row' + (st.several && st.picked[id] ? ' picked' : '') + '" data-aid="' + id + '">' + left +
        '<img src="' + esc(img(r.s.image_url)) + '" alt="" loading="lazy">' +
        '<div class="mps-who"><b>' + esc(r.name) + '</b><span>' + (r.owe > 0 ? (r.paid > 0 ? 'Paid ' + esc(money(r.paid)) + ', owes ' + esc(money(r.owe)) : 'Owes ' + esc(money(r.owe))) : 'Paid ' + esc(money(r.paid))) + '</span></div>' +
        '<span class="mps-pill ' + r.status + '">' + WORDS[r.status] + '</span>' +
        '<div class="mps-acts">' + act + '</div></div>';
    });
    $('mpsList').innerHTML = html;

    // several
    $('mpsSeveralBar').hidden = !st.several;
    $('mpsSeveral').hidden = st.several;
    var n = Object.keys(st.picked).filter(function (k) { return st.picked[k]; }).length;
    $('mpsSeveralGo').disabled = !n;
    $('mpsSeveralGo').textContent = n ? 'Mark ' + n + ' as paid' : 'Mark as paid';
    var owing = list.filter(function (r) { return r.owe > 0; });
    $('mpsAll').checked = owing.length > 0 && owing.every(function (r) { return st.picked[r.s.assignment_id]; });

    // hand over
    var hand = $('mpsHand'), btn = $('mpsSignoff');
    var what = recurring(b) ? 'for ' + fmtDate(st.date) : '';
    if (!ready) { hand.hidden = true; }
    else {
      hand.hidden = false;
      if (t.owe > 0) {
        var left2 = list.filter(function (r) { return r.owe > 0; }).length;
        var more = 'Collect from ' + left2 + ' more student' + (left2 === 1 ? '' : 's');
        $('mpsHandText').textContent = t.paid > 0 ? 'You\u2019ve collected ' + money(t.paid) + ' so far. ' + more + ' to hand it to the office.' : more + ' first.';
        btn.disabled = true;
      } else {
        $('mpsHandText').textContent = 'Everyone has paid. You are handing over ' + money(t.paid) + ' from ' + list.length + ' student' + (list.length === 1 ? '' : 's') + (what ? ' ' + what : '') + '.';
        btn.disabled = !list.length;
      }
    }
  }

  // Pickers
  function fillBills() {
    var sel = $('mpsBill');
    sel.innerHTML = bills.map(function (b) {
      var kind = recurring(b) ? 'repeats ' + String(b.recurrence || '') : 'due ' + fmtDate(b.due_date, true);
      return '<option value="' + b.bill_id + '">' + esc(b.title) + ' (' + esc(kind) + ')</option>';
    }).join('');
    sel.parentNode.classList.toggle('single', bills.length === 1);
    if (bills.length === 1) sel.disabled = true;
  }
  function chooseBill(id) {
    st.billId = id; st.picked = {}; st.several = false; st.date = '';
    $('mpsBill').value = String(id);
    var b = bill();
    var wrap = $('mpsDateWrap');
    if (recurring(b)) {
      var occ = occurrences(b);
      var open = occ.filter(function (o) { return o.diff === 0; })[0] || occ.filter(function (o) { return o.diff < 0; }).slice(-1)[0] || occ[0];
      $('mpsDate').innerHTML = occ.map(function (o) { return '<option value="' + o.iso + '">' + esc(dateWords(o)) + '</option>'; }).join('');
      wrap.hidden = !occ.length;
      if (open) { st.date = open.iso; $('mpsDate').value = open.iso; }
    } else wrap.hidden = true;
    render();
    loadSnap().then(render);
  }

  // Dialogs
  function openDlg(id) { var d = $(id); d.hidden = false; var f = d.querySelector('input:not([type=hidden]),select'); if (f) setTimeout(function () { f.focus(); }, 30); }
  function closeDlg(d) { d.hidden = true; }
  document.addEventListener('click', function (e) {
    var c = e.target.closest && e.target.closest('[data-close]');
    if (c) { closeDlg(c.closest('.dlg-overlay')); return; }
    if (e.target.classList && e.target.classList.contains('dlg-overlay') && e.target.id && e.target.id.indexOf('mps') === 0) closeDlg(e.target);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    ['mpsPayDlg', 'mpsManyDlg', 'mpsSignDlg'].forEach(function (id) { if (!$(id).hidden) closeDlg($(id)); });
  });

  function rowFor(aid) { return rows().filter(function (r) { return Number(r.s.assignment_id) === Number(aid); })[0]; }
  function openPay(aid) {
    var r = rowFor(aid); if (!r) return;
    $('mpsPayForm').reset();
    $('mpsPayAid').value = aid; $('mpsPayOcc').value = recurring(bill()) ? st.date : '';
    $('mpsPayWho').innerHTML = '<b>' + esc(r.name) + '</b> owes ' + esc(money(r.owe));
    $('mpsPayAmount').value = r.owe.toFixed(2); $('mpsPayAmount').max = r.owe.toFixed(2);
    openDlg('mpsPayDlg');
  }
  function afterPaid(payments) {
    var b = bill();
    (payments || []).forEach(function (p) {
      var s = (b.students || []).filter(function (x) { return Number(x.assignment_id) === Number(p.assignment_id); })[0];
      if (!s) return;
      if (p.amount != null) s.amount = Number(p.amount);
      if (p.amount_paid != null) s.amount_paid = Number(p.amount_paid);
      if (p.late_fee_applied != null) s.late_fee_applied = Number(p.late_fee_applied);
      if (p.status) s.status = p.status;
      if (p.payment_id) s.last_payment_id = p.payment_id; // so Receipt shows without reloading
      s.scheduled_billed_total = null;
    });
    delete st.snap[snapKey()];
    render();
    loadSnap(true).then(render);
  }
  function send(form, body, json) {
    return fetch(form, {
      method: 'POST', body: json ? JSON.stringify(body) : body,
      headers: json ? { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
    }).then(parse);
  }
  var busy = {};
  function quickPay(aid) {
    var r = rowFor(aid); if (!r || busy[aid]) return;
    busy[aid] = true;
    var body = new URLSearchParams();
    body.set('embedMode', D.classId || q ? 'workspace' : ''); body.set('assignment_id', aid); body.set('amount', r.owe.toFixed(2)); body.set('method', 'cash');
    body.set('occurrence_date', recurring(bill()) ? st.date : '');
    var rowEl = document.querySelector('.mps-row[data-aid="' + aid + '"]');
    if (rowEl) rowEl.classList.add('saving');
    send(base + '/collect' + q, body).then(function (p) { afterPaid([p.payment]); toast(r.name + ' marked as paid: ' + money(r.owe) + '.'); })
      .catch(function (e) { toast(e.message, true); if (rowEl) rowEl.classList.remove('saving'); })
      .then(function () { delete busy[aid]; });
  }

  $('mpsPayForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('mpsPayGo'); btn.disabled = true; btn.textContent = 'Saving…';
    send(e.target.action, new URLSearchParams(new FormData(e.target)))
      .then(function (p) { closeDlg($('mpsPayDlg')); afterPaid([p.payment]); toast('Payment recorded: ' + money($('mpsPayAmount').value) + '.'); })
      .catch(function (err) { toast(err.message, true); })
      .then(function () { btn.disabled = false; btn.textContent = 'Record payment'; });
  });

  // Mark several
  function openMany() {
    var picked = rows().filter(function (r) { return st.picked[r.s.assignment_id] && r.owe > 0; });
    if (!picked.length) return;
    $('mpsManyList').innerHTML = picked.map(function (r) {
      return '<div class="mps-manyrow" data-aid="' + r.s.assignment_id + '"><span>' + esc(r.name) + '</span><input type="number" step="0.01" min="0" max="' + r.owe.toFixed(2) + '" value="' + r.owe.toFixed(2) + '" inputmode="decimal" aria-label="Amount for ' + esc(r.name) + '"></div>';
    }).join('');
    $('mpsManyRef').value = recurring(bill()) ? 'BATCH-' + st.date : '';
    sumMany(); openDlg('mpsManyDlg');
  }
  function sumMany() {
    var n = 0, tot = 0;
    $('mpsManyList').querySelectorAll('input').forEach(function (i) { var v = Number(i.value || 0); if (v > 0) { n++; tot += v; } });
    $('mpsManyCount').textContent = n + ' student' + (n === 1 ? '' : 's');
    $('mpsManyTotal').textContent = money(tot);
    $('mpsManyGo').disabled = !n;
  }
  $('mpsManyList').addEventListener('input', sumMany);
  $('mpsManyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var occ = recurring(bill()) ? st.date : '';
    var items = [];
    $('mpsManyList').querySelectorAll('.mps-manyrow').forEach(function (r) {
      var v = Number(r.querySelector('input').value || 0);
      if (v > 0) items.push({ assignment_id: Number(r.getAttribute('data-aid')), amount: v, occurrence_date: occ });
    });
    if (!items.length) return;
    var btn = $('mpsManyGo'); btn.disabled = true; btn.textContent = 'Saving…';
    send(e.target.action, { method: $('mpsManyMethod').value, reference: $('mpsManyRef').value, notes: '', occurrence_date: occ, items: items }, true)
      .then(function (p) { closeDlg($('mpsManyDlg')); st.picked = {}; st.several = false; afterPaid(p.payments || []); toast(p.message || 'Payments recorded.'); })
      .catch(function (err) { toast(err.message, true); })
      .then(function () { btn.disabled = false; btn.textContent = 'Record payments'; });
  });

  // Sign off
  $('mpsSignoff').addEventListener('click', function () {
    var b = bill(), list = rows(), t = totals(list);
    if (t.owe > 0) return;
    $('mpsSignForm').reset();
    $('mpsSignBill').value = b.bill_id; $('mpsSignOcc').value = recurring(b) ? st.date : '';
    $('mpsSignSummary').innerHTML = '<div><span>Bill</span><b>' + esc(b.title) + (recurring(b) ? ', ' + esc(fmtDate(st.date)) : '') + '</b></div>' +
      '<div><span>Handing over</span><b>' + esc(money(t.paid)) + '</b></div><div><span>Students</span><b>' + list.length + ' paid</b></div>';
    openDlg('mpsSignDlg');
  });
  $('mpsSignForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('mpsSignGo'); btn.disabled = true; btn.textContent = 'Signing…';
    send(e.target.action, new URLSearchParams(new FormData(e.target)))
      .then(function (p) {
        closeDlg($('mpsSignDlg'));
        var so = p.signoff || {}, b = bill();
        if (b && so.occurrence_date) {
          b.signed_off_dates = (b.signed_off_dates || []).concat([so.occurrence_date]);
          delete st.snap[snapKey()];
          if (!occurrences(b).length) bills = bills.filter(function (x) { return x !== b; });
        } else bills = bills.filter(function (x) { return x !== b; });
        toast(p.message || 'Signed off. The office has it.');
        if (!bills.length) { location.reload(); return; }
        fillBills(); chooseBill(recurring(b) && bills.indexOf(b) !== -1 ? b.bill_id : bills[0].bill_id);
      })
      .catch(function (err) { toast(err.message, true); })
      .then(function () { btn.disabled = false; btn.textContent = 'Sign off'; });
  });

  // Wiring
  $('mpsBill').addEventListener('change', function () { chooseBill(Number(this.value)); });
  $('mpsDate').addEventListener('change', function () { st.date = this.value; st.picked = {}; render(); loadSnap().then(render); });
  $('mpsSearch').addEventListener('input', function () { st.search = this.value; render(); });
  $('mpsSeveral').addEventListener('click', function () { st.several = true; st.picked = {}; render(); });
  $('mpsSeveralCancel').addEventListener('click', function () { st.several = false; st.picked = {}; render(); });
  $('mpsSeveralGo').addEventListener('click', openMany);
  $('mpsAll').addEventListener('change', function () {
    var on = this.checked; st.picked = {};
    if (on) rows().forEach(function (r) { if (r.owe > 0) st.picked[r.s.assignment_id] = true; });
    render();
  });
  $('mpsList').addEventListener('click', function (e) {
    var p = e.target.closest('[data-pay]');
    if (p) {
      if (p.getAttribute('data-armed')) { clearTimeout(p._t); return quickPay(p.getAttribute('data-pay')); }
      var was = p.textContent; p.setAttribute('data-armed', '1'); p.classList.add('armed');
      p.textContent = 'Confirm ' + was.replace(/^Paid /, '') + ' cash';
      p._t = setTimeout(function () { p.removeAttribute('data-armed'); p.classList.remove('armed'); p.textContent = was; }, 4000);
      return;
    }
    var ed = e.target.closest('[data-edit]'); if (ed) return openPay(ed.getAttribute('data-edit'));
    var row = e.target.closest('.mps-row');
    if (row && st.several && !e.target.closest('a') && e.target.tagName !== 'INPUT') {
      var id = row.getAttribute('data-aid'); var r = rowFor(id);
      if (r && r.owe > 0) { st.picked[id] = !st.picked[id]; render(); }
    }
  });
  $('mpsList').addEventListener('change', function (e) {
    var c = e.target.closest('[data-pick]'); if (!c) return;
    st.picked[c.getAttribute('data-pick')] = c.checked; render();
  });

  if (bills.length) { fillBills(); chooseBill(bills[0].bill_id); }
})();
