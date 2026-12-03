// Finance › cards for payouts (views/account/finance/_cards.ejs), opened from Settings and from
// Payments › Payouts: list, add (Stripe card form), make default and remove, in one side panel.
// FinanceCards.open({ after }) — `after(cards)` runs when the panel closes, with the cards now saved
// (Payouts refreshes its "Pay from" list and reopens the payout it came from).
(function () {
  if (window.FinanceCards) return;
  var state = { cards: [], can: {}, key: '', stripe: null, card: null, after: null, changed: false };
  function $(id) { return document.getElementById(id); }
  function say(t) { var e = $('fcardsErr'); if (!e) return; e.textContent = t || ''; e.hidden = !t; }
  function brand(b) { b = String(b || 'card'); return b.charAt(0).toUpperCase() + b.slice(1); }

  function draw() {
    var list = $('fcardsList'); if (!list) return;
    var FS = window.FS;
    if (!state.cards.length) {
      list.innerHTML = '<li class="fcards-empty">No card yet.' + (state.can.add ? ' Add one to pay staff and vendors.' : ' Ask someone with Billing &amp; Plan access to add one.') + '</li>';
    } else {
      list.innerHTML = state.cards.map(function (c) {
        var actions = '';
        if (state.can.manage) {
          if (!c.primary) actions += '<button type="button" class="fs-btn" data-fc-default="' + FS.esc(c.code) + '">Make default</button>';
          if (state.cards.length > 1) actions += '<button type="button" class="fs-btn is-danger" data-fc-remove="' + FS.esc(c.code) + '">Remove</button>';
        }
        return '<li class="fcards-item"><span class="fcards-name"><b>' + FS.esc(brand(c.brand)) + ' ••' + FS.esc(c.last4) + '</b><small>' +
          [c.exp ? 'Expires ' + FS.esc(c.exp) : '', c.payouts ? c.payouts + ' payout' + (c.payouts === 1 ? '' : 's') : ''].filter(Boolean).join(' · ') +
          '</small></span>' + (c.primary ? '<span class="fs-pill is-paid">Default</span>' : '') + '<span class="fcards-acts">' + actions + '</span></li>';
      }).join('');
    }
    $('fcardsAdd').hidden = !state.can.add || !$('fcardsForm').hidden;
  }

  function load() {
    return window.FS.get('/account/settings/finance/cards.json').then(function (d) {
      if (!d || !d.success) { say((d && d.message) || 'Cards couldn’t load.'); return; }
      state.cards = d.cards || []; state.can = d.can || {}; state.key = d.stripeKey || '';
      draw();
    });
  }

  function loadStripe() {
    if (window.Stripe) return Promise.resolve();
    return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = 'https://js.stripe.com/v3/'; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  }
  function showAdd() {
    say('');
    $('fcardsForm').hidden = false; $('fcardsAdd').hidden = true; $('fcardsSave').hidden = false; $('fcardsDone').textContent = 'Cancel';
    loadStripe().then(function () {
      if (!state.stripe) state.stripe = window.Stripe(state.key);
      if (!state.card) { state.card = state.stripe.elements().create('card', { hidePostalCode: true }); state.card.mount('#fcardsEl'); }
      setTimeout(function () { try { state.card.focus(); } catch (_) {} }, 120);
    }).catch(function () { say('The secure card form couldn’t load. Check your connection and try again.'); });
  }
  function hideAdd() { $('fcardsForm').hidden = true; $('fcardsSave').hidden = true; $('fcardsDone').textContent = 'Done'; draw(); var a = $('fcardsAdd'); if (a) a.hidden = true; }

  function open(opts) {
    opts = opts || {};
    state.after = opts.after || null; state.changed = false;
    say(''); hideAdd();
    window.FS.open('fcardsPanel');
    // The panel only adds a card; what each card is for is set on Settings › Cards.
    load().then(function () { if (state.can.add) showAdd(); else say('Ask someone with Billing & Plan access to add a card.'); });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-fc-open]');
    if (t) { e.preventDefault(); open({ addNow: t.hasAttribute('data-fc-add') }); return; }
    // The card list on Settings: Make default and Remove right on the row.
    var rowDefault = e.target.closest && e.target.closest('[data-card-default]');
    var rowRemove = e.target.closest && e.target.closest('[data-card-remove]');
    if (rowDefault || rowRemove) {
      var btn = rowDefault || rowRemove;
      if (rowRemove && !btn.classList.contains('is-sure')) { btn.classList.add('is-sure'); btn.textContent = 'Remove?'; return; }
      btn.disabled = true;
      window.FS.post('/account/settings/finance/cards/' + (rowDefault ? 'default' : 'remove') + '.json', { authorizationCode: btn.getAttribute(rowDefault ? 'data-card-default' : 'data-card-remove') }).then(function (r) {
        if (r && r.success) { window.FS.toast(r.message || (rowDefault ? 'Default card changed.' : 'Card removed.')); setTimeout(function () { location.reload(); }, 500); }
        else { btn.disabled = false; window.FS.toast((r && r.message) || 'That didn’t work.', false); }
      });
      return;
    }
    if (!e.target.closest || !e.target.closest('#fcardsPanel')) return;
    if (e.target.closest('#fcardsAdd')) { showAdd(); return; }
    var d = e.target.closest('[data-fc-default]');
    if (d) {
      d.disabled = true;
      window.FS.post('/account/settings/finance/cards/default.json', { authorizationCode: d.getAttribute('data-fc-default') }).then(function (r) {
        if (r && r.success) { state.changed = true; window.FS.toast('Default card changed.'); load(); } else { d.disabled = false; say((r && r.message) || 'That didn’t save.'); }
      });
      return;
    }
    var x = e.target.closest('[data-fc-remove]');
    if (x) {
      if (!x.classList.contains('is-sure')) { x.classList.add('is-sure'); x.textContent = 'Remove?'; return; }
      x.disabled = true;
      window.FS.post('/account/settings/finance/cards/remove.json', { authorizationCode: x.getAttribute('data-fc-remove') }).then(function (r) {
        if (r && r.success) { state.changed = true; window.FS.toast(r.message || 'Card removed.'); load(); } else { x.disabled = false; say((r && r.message) || 'That card wasn’t removed.'); }
      });
    }
  });

  // Save card is a plain button; the form never submits itself (it would load the page).
  document.addEventListener('submit', function (e) {
    if (!e.target || e.target.id !== 'fcardsForm') return;
    e.preventDefault(); saveCard();
  }, true);
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#fcardsSave')) saveCard(); });
  function saveCard() {
    if (!state.card) { say('The secure card form is still loading.'); return; }
    var save = $('fcardsSave'); save.disabled = true; save.textContent = 'Saving…'; say('');
    window.FS.post('/account/settings/finance/cards/setup.json', {}).then(function (d) {
      if (!d || !d.success || !d.clientSecret) throw new Error((d && d.message) || 'Adding a card isn’t available right now.');
      return state.stripe.confirmCardSetup(d.clientSecret, { payment_method: { card: state.card } });
    }).then(function (c) {
      if (c.error) throw new Error(c.error.message || 'That card couldn’t be saved.');
      if (!c.setupIntent || c.setupIntent.status !== 'succeeded') throw new Error('The card wasn’t saved.');
      return window.FS.post('/account/settings/finance/cards/complete.json', { setupIntentId: c.setupIntent.id });
    }).then(function (d) {
      if (!d || !d.success) throw new Error((d && d.message) || 'The card couldn’t be saved.');
      state.changed = true; window.FS.toast('Card saved.');
      try { state.card.clear(); } catch (_) {}
      // Done: the panel closes and whoever opened it shows the new card (Settings reloads its list).
      return load().then(function () { window.FS.close(); });
    }).catch(function (x) { say(x.message || 'That didn’t work. Try again.'); })
      .then(function () { save.disabled = false; save.textContent = 'Save card'; });
  }

  // When the panel closes: hand the cards to whoever opened it; a plain page refreshes its card list.
  document.addEventListener('fs:closed', function (e) {
    if (!e.target || e.target.id !== 'fcardsPanel') return;
    var after = state.after; state.after = null;
    if (after) { setTimeout(function () { after(state.cards, state.changed); }, 0); return; }
    if (state.changed) setTimeout(function () { location.reload(); }, 300);
  });

  // Settings › Cards: each switch and each name saves as it changes (like Class settings).
  function rowBusy(row) {
    var on = Array.prototype.some.call(row.querySelectorAll('[data-card-use]'), function (i) { return i.checked; });
    var x = row.querySelector('[data-card-remove]');
    if (x) { x.disabled = on || /payout/.test((row.querySelector('.fcard-name small') || {}).textContent || ''); x.title = x.disabled ? 'Switch everything off to remove it' : 'Remove this card'; }
  }
  document.addEventListener('change', function (e) {
    var input = e.target.closest && e.target.closest('[data-card-use]');
    if (!input) return;
    var row = input.closest('[data-code]'), use = input.getAttribute('data-card-use'), on = input.checked;
    if (use === 'plan' && !on) { input.checked = true; window.FS.toast('One card always pays the plan. Switch Plan on for another card instead.', false); return; }
    input.disabled = true;
    window.FS.post('/account/settings/finance/cards/use.json', { authorizationCode: row.getAttribute('data-code'), use: use, on: on }).then(function (r) {
      input.disabled = false;
      if (!r || !r.success) { input.checked = !on; window.FS.toast((r && r.message) || 'That didn’t save.', false); return; }
      if (use === 'plan') document.querySelectorAll('[data-card-use="plan"]').forEach(function (o) { if (o !== input) { o.checked = false; rowBusy(o.closest('[data-code]')); } });
      rowBusy(row);
      window.FS.toast(r.message || 'Saved.');
    });
  });
  // Settings › Cards and accounts: a switch per job, one per column (Backup may be none). Each saves at once.
  function done(r, okText) {
    window.FS.toast(r && r.success ? (r.message || okText || 'Saved.') : ((r && r.message) || 'That didn’t save.'), !!(r && r.success));
    setTimeout(function () { location.reload(); }, 600);
  }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var role = t.getAttribute('data-card-role');
    if (role) {
      if (!t.checked && role !== 'backup') { t.checked = true; window.FS.toast(role === 'plan' ? 'One card always pays the plan. Switch Plan on for another card.' : 'One card pays staff and vendors. Switch Payouts on for another card.', false); return; }
      var row = t.closest('[data-code]');
      t.disabled = true;
      window.FS.post('/account/settings/finance/cards/role.json', { role: role, authorizationCode: t.checked ? row.getAttribute('data-code') : '' }).then(function (r) { done(r); });
      return;
    }
    var into = t.getAttribute('data-receive');
    if (into) {
      if (!t.checked) { t.checked = true; window.FS.toast('Money has to go somewhere. Switch Receive on for another account.', false); return; }
      t.disabled = true;
      var save = function (pref) { return window.FS.post('/account/settings/finance/settings/save.json', { section: 'payout', preference: pref }); };
      if (into === 'stripe') { save('stripe').then(function (r) { done(r, 'Families now pay into Stripe.'); }); return; }
      var first = t.getAttribute('data-ps-primary-now') === '1' ? Promise.resolve({ success: true })
        : window.FS.post('/account/paystack/set-primary', { id: t.getAttribute('data-ps-id'), account_type: t.getAttribute('data-ps-type') });
      first.then(function (r) {
        if (!r || !r.success) return done(r);
        if (document.querySelector('[data-receive="stripe"]')) return save('paystack').then(function (r2) { done(r2, 'Families now pay into this account.'); });
        done({ success: true }, 'Families now pay into this account.');
      });
    }
  });
  document.addEventListener('change', function (e) {
    var name = e.target.closest && e.target.closest('.fcard-input');
    if (!name) return;
    var row = name.closest('[data-code]');
    window.FS.post('/account/settings/finance/cards/name.json', { authorizationCode: row.getAttribute('data-code'), name: name.value }).then(function (r) {
      window.FS.toast(r && r.success ? 'Name saved.' : ((r && r.message) || 'That didn’t save.'), !!(r && r.success));
    });
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.closest && e.target.closest('.fcard-input')) { e.preventDefault(); e.target.blur(); } });

  window.FinanceCards = { open: open };
})();
