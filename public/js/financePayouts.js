/* Finance › Payments › Payouts tab (feature finance_simple). Uses window.FS and the routes in
   routes/payoutRoute.js (/account/settings/payouts...). Loads its list the first time the tab is shown. */
(function () {
  'use strict';
  var root = document.getElementById('fpoRoot');
  if (!root || !window.FS) return;
  var FS = window.FS, esc = FS.esc;
  var $ = function (id) { return document.getElementById(id); };
  // Pages strip <footer> tags, so the panel's button bar is a div.
  function footOf(panel, id) {
    var f = document.getElementById(id);
    if (!f) { f = document.createElement('div'); f.className = 'fs-foot'; f.id = id; panel.appendChild(f); }
    return f;
  }
  var BASE = '/account/settings/payouts';
  var fromStripe = false; // the school's Stripe balance pays staff and vendors (Finance › Settings)
  var all = [], cards = [], state = { page: 1, size: 20, q: '' }, pager = null, silent = true;
  var FREQ = { once: 'Once', weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month' };
  var PILL = { active: 'is-paid', paused: 'is-part', cancelled: 'is-late', completed: 'is-quiet' };
  var mode = 'staff', staffId = '', editing = null, timer = null, loaded = false;

  function dateText(v) { if (!v) return '—'; var d = new Date(v); return isNaN(d) ? '—' : d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }); }
  function money(p) { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency || FS.currency }).format(Number(p.amount) || 0); } catch (_) { return (p.currency || '') + ' ' + Number(p.amount).toFixed(2); } }
  function cardText(p) { if (!p.card_id && !p.card_last4) return 'Stripe balance'; return (p.card_brand || p.card_provider || 'Card') + (p.card_last4 ? ' •••• ' + p.card_last4 : ''); }

  function load() {
    return FS.get(BASE + '.json').then(function (d) {
      if (!d || d.success === false) { $('fpoBody').innerHTML = '<tr><td colspan="6"><p class="fs-empty">' + esc((d && d.message) || 'Payouts couldn’t load.') + '</p></td></tr>'; return; }
      all = d.payouts || []; cards = d.cards || []; fromStripe = d.fromStripe === true;
      loaded = true;
      $('fpoNoCardBanner').hidden = cards.length > 0 || fromStripe;
      draw();
    });
  }
  function filtered() {
    var q = state.q.toLowerCase();
    return all.filter(function (p) {
      return !q || (p.name + ' ' + p.recipient_name + ' ' + p.recipient_email).toLowerCase().indexOf(q) >= 0;
    });
  }
  function draw() {
    var list = filtered();
    if (pager) pager.show(list.length, Math.min(state.page, Math.max(1, Math.ceil(list.length / state.size))));
    if (pager) state.page = pager.state.page;
    var slice = list.slice((state.page - 1) * state.size, state.page * state.size);
    if (!slice.length) {
      $('fpoBody').innerHTML = '<tr><td colspan="6"><p class="fs-empty">' + (all.length ? 'Nobody matches.' : 'No payouts yet. Use Pay someone to pay a member of staff or a vendor, once or on a schedule.') + '</p></td></tr>';
      return;
    }
    $('fpoBody').innerHTML = slice.map(function (p) {
      var failed = p.status === 'active' && p.last_error;
      var acts = '<button type="button" class="fs-btn is-quiet" data-act="more" data-id="' + p.payout_id + '">Manage</button>';
      return '<tr><td class="fp-who"><b>' + esc(p.recipient_name) + '</b><small>' + esc(p.name) + '</small>' + (p.last_error ? '<small style="color:var(--fs-bad)">' + esc(p.last_error) + '</small>' : '') + '</td>' +
        '<td class="n"><b data-fs-money>' + esc(money(p)) + '</b></td><td>' + esc(FREQ[p.frequency] || p.frequency) + '</td><td>' + esc(p.status === 'active' ? dateText(p.next_run_at) : '—') + '</td>' +
        '<td><span class="fs-pill ' + (failed ? 'is-late' : PILL[p.status] || 'is-quiet') + ' fp-status">' + (failed ? 'Needs a look' : esc(p.status)) + '</span></td><td><div class="fp-act">' + acts + '</div></td></tr>';
    }).join('');
    $('fpoBody').querySelectorAll('[data-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = all.filter(function (x) { return String(x.payout_id) === b.getAttribute('data-id'); })[0];
        if (!p) return;
        manage(p);
      });
    });
  }
  function refresh() { state.page = 1; draw(); }
  $('fpoSearch').addEventListener('input', function () { state.q = this.value.trim(); clearTimeout(timer); timer = setTimeout(refresh, 150); });

  // ---- Detail panel helpers
  function detail(title, sub, body, foot) {
    $('fpoDetailTitle').textContent = title; $('fpoDetailSub').textContent = sub || '';
    $('fpoDetailBody').innerHTML = body; footOf($('fpoDetail'), 'fpoDetailFoot').innerHTML = foot || '';
    FS.open('fpoDetail');
  }
  function errBox(msg) { var e = $('fpoDErr'); if (e) { e.textContent = msg; e.hidden = false; } }

  function confirmPay(p) {
    detail('Pay ' + p.recipient_name + ' now?', p.name,
      '<div class="fs-sec"><div class="fs-line"><span>Amount</span><span class="n"><b>' + esc(money(p)) + '</b></span></div><div class="fs-line"><span>From</span><span class="n">' + esc(cardText(p)) + '</span></div></div>' +
      '<p class="fs-muted">This charges the card now, whatever the schedule says.</p><p class="fs-flash is-bad" id="fpoDErr" role="alert" hidden></p>',
      '<button type="button" class="fs-btn" data-fs-close>Cancel</button><button type="button" class="fs-btn is-primary" id="fpoPayGo">Pay ' + esc(money(p)) + '</button>');
    $('fpoPayGo').addEventListener('click', function () {
      var b = this; b.disabled = true; b.textContent = 'Paying…';
      FS.post(BASE + '/' + p.payout_id + '/pay-now', {}).then(function (d) {
        if (d && d.success) { FS.close(); FS.toast(d.message || 'Payment sent.'); load(); }
        else { b.disabled = false; b.textContent = 'Try again'; errBox((d && d.message) || 'The payment didn’t go through.'); load(); }
      });
    });
  }

  function manage(p) {
    var status = p.status;
    detail(p.recipient_name, p.name + ' · ' + money(p) + ' · ' + (FREQ[p.frequency] || p.frequency),
      '<div class="fs-sec"><h3>Details</h3>' +
      '<div class="fs-line"><span>Email</span><span class="n">' + esc(p.recipient_email) + '</span></div>' +
      '<div class="fs-line"><span>Paid from</span><span class="n">' + esc(cardText(p)) + '</span></div>' +
      '<div class="fs-line"><span>Starts</span><span class="n">' + esc(dateText(p.start_date)) + '</span></div>' +
      (p.end_date ? '<div class="fs-line"><span>Last date</span><span class="n">' + esc(dateText(p.end_date)) + '</span></div>' : '') +
      '<div class="fs-line"><span>Next payment</span><span class="n">' + esc(status === 'active' ? dateText(p.next_run_at) : '—') + '</span></div>' +
      '<div class="fs-line"><span>Status</span><span class="n"><span class="fs-pill ' + (PILL[status] || 'is-quiet') + ' fp-status">' + esc(status) + '</span></span></div>' +
      (p.last_error ? '<p class="fs-flash is-bad">' + esc(p.last_error) + '</p>' : '') + '</div>' +
      '<div class="fs-sec"><h3>What was sent</h3><div id="fpoHist"><p class="fs-muted">Loading…</p></div></div><p class="fs-flash is-bad" id="fpoDErr" role="alert" hidden></p>',
      '<button type="button" class="fs-btn is-danger" id="fpoDel">Remove</button>' +
      '<button type="button" class="fs-btn" id="fpoEdit">Edit</button>' +
      (status === 'active' ? '<button type="button" class="fs-btn" id="fpoPause">Pause</button>' : '') +
      (status !== 'cancelled' ? '<button type="button" class="fs-btn" id="fpoPayNow">Pay now</button>' : '') +
      (status === 'paused' ? '<button type="button" class="fs-btn is-primary" id="fpoResume">Resume</button>' : '') +
      '<button type="button" class="fs-btn" data-fs-close>Close</button>');
    FS.get(BASE + '/' + p.payout_id + '/transactions').then(function (d) {
      var rows = (d && d.transactions) || [];
      $('fpoHist').innerHTML = rows.length ? rows.map(function (t) {
        var ok = t.status === 'succeeded';
        return '<div class="fs-line"><span>' + esc(dateText(t.created_at)) + '<small>' + esc(t.provider || '') + (t.failure_reason ? ' · ' + esc(t.failure_reason) : '') + '</small></span><span class="n">' + esc((t.currency || '') + ' ' + Number(t.amount).toFixed(2)) + ' <span class="fs-pill ' + (ok ? 'is-paid' : 'is-late') + '">' + (ok ? 'Sent' : 'Failed') + '</span></span></div>';
      }).join('') : '<p class="fs-muted">Nothing sent yet.</p>';
    });
    function setStatus(s) { FS.post(BASE + '/' + p.payout_id, { status: s }).then(function (d) { if (d && d.success) { FS.close(); FS.toast(s === 'paused' ? 'Paused.' : 'Resumed.'); load(); } else errBox((d && d.message) || 'That didn’t go through.'); }); }
    if ($('fpoPause')) $('fpoPause').addEventListener('click', function () { setStatus('paused'); });
    if ($('fpoResume')) $('fpoResume').addEventListener('click', function () { setStatus('active'); });
    $('fpoEdit').addEventListener('click', function () { openForm(p); });
    if ($('fpoPayNow')) $('fpoPayNow').addEventListener('click', function () { confirmPay(p); });
    $('fpoDel').addEventListener('click', function () {
      var b = this;
      if (b.getAttribute('data-sure') !== '1') { b.setAttribute('data-sure', '1'); b.textContent = 'Yes, remove ' + p.recipient_name; return; }
      b.disabled = true;
      FS.post(BASE + '/' + p.payout_id + '/delete', {}).then(function (d) {
        if (d && d.success) { FS.close(); FS.toast('Removed.'); load(); } else { b.disabled = false; errBox((d && d.message) || 'That didn’t go through.'); }
      });
    });
  }

  // ---- Pay someone / edit
  function setMode(m) {
    mode = m;
    document.querySelectorAll('#fpoWho .fs-seg button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === m)); });
    $('fpoStaffBox').hidden = m !== 'staff'; $('fpoOtherBox').hidden = m !== 'other';
  }
  document.querySelectorAll('#fpoWho .fs-seg button').forEach(function (b) { b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); }); });
  function freqUi() { var once = $('fpoFreq').value === 'once'; $('fpoStartL').textContent = once ? 'Pay on' : 'Starting'; $('fpoEndBox').hidden = once; if (once) $('fpoEnd').value = ''; }
  $('fpoFreq').addEventListener('change', freqUi);

  function fillCards(selected) {
    var sel = $('fpoCard');
    if (fromStripe) {
      sel.innerHTML = '<option value="">Stripe balance</option>'; sel.disabled = true;
      $('fpoNoCard').hidden = true; var link = $('fpoCardsLink'); if (link) link.hidden = true;
      return;
    }
    sel.innerHTML = cards.map(function (c) { var b = String(c.card_type || c.provider || 'Card'); b = b.charAt(0).toUpperCase() + b.slice(1); return '<option value="' + c.id + '">' + esc(b + ' •••• ' + (c.last4 || '') + (c.display_name ? ' — ' + c.display_name : '') + (c.is_primary ? ' (default)' : '')) + '</option>'; }).join('');
    sel.disabled = !cards.length; $('fpoNoCard').hidden = cards.length > 0;
    if (selected) sel.value = String(selected);
  }
  // Cards: the shared card panel (public/js/financeCards.js). From the payout form it comes back to
  // the form with the new list, the newest card chosen when there was none.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fpo-cards]');
    if (!b || !window.FinanceCards) return;
    e.preventDefault();
    var fromForm = !!b.closest('#fpoForm');
    var had = cards.length;
    window.FinanceCards.open({ add: true, after: function () {
      load().then(function () {
        if (!fromForm) return;
        FS.open('fpoForm');
        fillCards(!had && cards.length ? cards[cards.length - 1].id : $('fpoCard').value);
      });
    } });
  });
  function pickStaff(id, name) { staffId = id; $('fpoFind').hidden = true; $('fpoFindList').hidden = true; $('fpoPickedName').textContent = name; $('fpoPicked').hidden = false; }
  $('fpoPickedChange').addEventListener('click', function () { staffId = ''; $('fpoPicked').hidden = true; $('fpoFind').hidden = false; $('fpoFind').value = ''; $('fpoFind').focus(); });
  var st = null;
  $('fpoFind').addEventListener('input', function () {
    var q = this.value.trim(), list = $('fpoFindList'); clearTimeout(st);
    if (q.length < 2) { list.hidden = true; return; }
    st = setTimeout(function () {
      FS.get(BASE + '/recipients/search?q=' + encodeURIComponent(q)).then(function (d) {
        var us = (d && d.users) || [];
        list.innerHTML = us.length ? us.map(function (u) { return '<button type="button" data-id="' + u.userId + '" data-name="' + esc(u.name) + '"><span>' + esc(u.name) + '</span><small>' + esc(u.email) + '</small></button>'; }).join('') : '<p>Nobody found.</p>';
        list.hidden = false;
        list.querySelectorAll('button').forEach(function (b) { b.addEventListener('click', function () { pickStaff(b.getAttribute('data-id'), b.getAttribute('data-name')); }); });
      });
    }, 200);
  });

  function openForm(p) {
    editing = p || null;
    $('fpoFormEl').reset(); $('fpoErr').hidden = true;
    staffId = ''; $('fpoPicked').hidden = true; $('fpoFind').hidden = false; $('fpoFindList').hidden = true; setMode('staff');
    fillCards(p && p.card_id);
    $('fpoStart').value = window.ManagiraTime ? window.ManagiraTime.todayKey() : new Date().toISOString().slice(0, 10);
    $('fpoFreq').value = 'once'; freqUi();
    var lock = Boolean(p);
    ['fpoFind', 'fpoOName', 'fpoOEmail', 'fpoCur', 'fpoFreq', 'fpoStart', 'fpoEnd'].forEach(function (id) { $(id).disabled = lock; });
    $('fpoWho').hidden = lock; $('fpoEditNote').hidden = !lock;
    $('fpoFormTitle').textContent = p ? 'Edit ' + p.recipient_name : 'Pay someone';
    $('fpoSave').textContent = p ? 'Save changes' : 'Save';
    if (p) {
      $('fpoName').value = p.name; $('fpoAmount').value = Number(p.amount).toFixed(2); $('fpoCur').value = p.currency; $('fpoFreq').value = p.frequency; freqUi();
      $('fpoStart').value = String(p.start_date || '').slice(0, 10); $('fpoEnd').value = String(p.end_date || '').slice(0, 10);
    } else { $('fpoCur').value = FS.currency; }
    FS.open('fpoForm');
  }
  $('fpoNew').addEventListener('click', function () { openForm(null); });
  $('fpoFormEl').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('fpoErr'); err.hidden = true;
    function bad(t) { err.textContent = t; err.hidden = false; }
    var name = $('fpoName').value.trim(), amount = Number($('fpoAmount').value);
    if (!name) return bad('Say what it’s for.');
    if (!(amount > 0)) return bad('Enter an amount.');
    if (!fromStripe && !$('fpoCard').value) return bad('Add a card to pay from first.');
    var body = { name: name, amount: amount };
    if (!fromStripe) body.card_id = $('fpoCard').value;
    if (!editing) {
      if (mode === 'staff') { if (!staffId) return bad('Find someone at the school, or choose Someone else.'); body.recipient_user_id = staffId; }
      else { if (!$('fpoOName').value.trim() || !$('fpoOEmail').value.trim()) return bad('Enter their name and email.'); body.recipient_name = $('fpoOName').value; body.recipient_email = $('fpoOEmail').value; }
      body.currency = $('fpoCur').value; body.frequency = $('fpoFreq').value; body.start_date = $('fpoStart').value;
      if ($('fpoEnd').value) body.end_date = $('fpoEnd').value;
    }
    var btn = $('fpoSave'); btn.disabled = true;
    FS.post(editing ? BASE + '/' + editing.payout_id : BASE, body).then(function (d) {
      btn.disabled = false;
      if (d && d.success) { FS.close(); FS.toast(editing ? 'Changes saved.' : 'Saved. ' + (body.frequency === 'once' ? 'It will be paid on the date you chose.' : 'It will pay on schedule.')); load(); }
      else bad((d && d.message) || 'That didn’t save.');
    });
  });

  pager = FS.pager($('fpoPager'), 'finance-payouts', 0, function (s) { state.size = s.size; if (silent) return; state.page = s.page; draw(); });
  silent = false;
  window.FPOut = { show: function () { if (loaded) return; load().then(function () { if (/[?&]new=1/.test(location.search)) openForm(null); }); } };
  if (!root.hidden) window.FPOut.show();
})();
