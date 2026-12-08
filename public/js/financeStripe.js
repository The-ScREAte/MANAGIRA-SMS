// The school's Stripe account in a pop-up (views/account/finance/_stripe.ejs). Buttons with
// data-fstripe="setup" | "manage" | "check" open it. Setup and Manage show Stripe's own screens
// (Connect embedded components, a fresh session from /finance/stripe/session.json each time Stripe
// asks); Check lists what Stripe says about the account and, in test mode, sends a $1 test payment.
(function () {
  if (window.FinanceStripe) return;
  var BASE = '/account/settings/finance/stripe/';
  var kind = 'setup', connect = null, changed = false;
  function $(id) { return document.getElementById(id); }
  function say(t) { var e = $('fstripeErr'); e.textContent = t || ''; e.hidden = !t; }
  function brand() { return getComputedStyle(document.documentElement).getPropertyValue('--org-primary-color').trim() || '#01535b'; }

  function loadConnect() {
    if (window.StripeConnect && window.StripeConnect.init) return Promise.resolve();
    return new Promise(function (ok, no) {
      window.StripeConnect = window.StripeConnect || {};
      window.StripeConnect.onLoad = ok;
      var s = document.createElement('script'); s.src = 'https://connect-js.stripe.com/v1.0/connect.js'; s.async = true;
      s.onerror = no; document.head.appendChild(s);
    });
  }
  function session() {
    return window.FS.post(BASE + 'session.json', { kind: kind }).then(function (d) {
      if (d && d.needsPassword) { var x = new Error(d.message); x.password = true; throw x; }
      if (!d || !d.success) throw new Error((d && d.message) || 'Stripe couldn’t open. Try again.');
      return d;
    });
  }
  function reset() {
    say(''); $('fstripeMount').innerHTML = ''; $('fstripeBanner').innerHTML = ''; $('fstripeCheck').hidden = true;
    $('fstripePass').hidden = true; $('fstripeTabs').hidden = true; $('fstripeTest').hidden = true; $('fstripeCheckBtn').hidden = true;
  }
  function loading(text) { $('fstripeMount').innerHTML = '<p class="fstripe-loading">' + (text || 'Opening Stripe…') + '</p>'; }

  function mount(component) {
    var mountEl = $('fstripeMount');
    var el = connect.create(component);
    if (component === 'account-onboarding' && el.setOnExit) el.setOnExit(function () { changed = true; check(); });
    mountEl.innerHTML = ''; mountEl.appendChild(el);
  }
  function showStripe() {
    reset(); loading();
    session().then(function (first) {
      var used = false;
      return loadConnect().then(function () {
        connect = window.StripeConnect.init({
          publishableKey: first.publishableKey,
          // The first secret is the one already made; Stripe asks again when it runs out.
          fetchClientSecret: function () { if (!used) { used = true; return Promise.resolve(first.clientSecret); } return session().then(function (d) { return d.clientSecret; }); },
          appearance: { variables: { colorPrimary: brand(), fontFamily: 'Inter, system-ui, sans-serif', borderRadius: '9px' } },
        });
        if (kind === 'manage') {
          $('fstripeTabs').hidden = false;
          var banner = connect.create('notification-banner'); $('fstripeBanner').appendChild(banner);
          mount('account-management');
        } else mount('account-onboarding');
        changed = true; // closing shows the page's new status
        $('fstripeCheckBtn').hidden = false;
      });
    }).catch(function (e) {
      $('fstripeMount').innerHTML = '';
      if (e && e.password) { $('fstripePass').hidden = false; setTimeout(function () { $('fstripePassword').focus(); }, 60); return; }
      say((e && e.message) || 'Stripe couldn’t open. Check your connection and try again.');
    });
  }

  function check() {
    reset(); kind = 'check';
    $('fstripeTitle').textContent = 'Check it works'; $('fstripeSub').textContent = 'What Stripe says about your account.';
    loading('Checking with Stripe…');
    window.FS.get(BASE + 'check.json').then(function (d) {
      $('fstripeMount').innerHTML = '';
      if (!d || !d.success) { say((d && d.message) || 'Stripe couldn’t be reached. Try again.'); return; }
      var FS = window.FS, box = $('fstripeCheck');
      box.innerHTML = '<p class="fstripe-result ' + (d.ok ? 'is-ok' : 'is-no') + '">' + (d.ok ? 'All set. Families can pay you online.' : 'Almost there. Finish the step marked below.') + '</p>' +
        '<ul class="fstripe-checks">' + (d.items || []).map(function (i) {
          return '<li class="' + (i.ok ? 'is-ok' : 'is-no') + '"><span class="ic" aria-hidden="true">' + (i.ok ? '✓' : '!') + '</span><span>' + FS.esc(i.label) + (i.ok || !i.hint ? '' : '<small>' + FS.esc(i.hint) + '</small>') + '</span></li>';
        }).join('') + '</ul>' +
        (d.testMode ? '<p class="fs-muted">Test mode: no real money moves.</p>' : '');
      box.hidden = false;
      $('fstripeTest').hidden = !(d.testMode && d.connected);
      $('fstripeCheckBtn').hidden = false; $('fstripeCheckBtn').textContent = d.ok ? 'Check again' : (d.connected || d.detailsDone ? 'Open Manage' : 'Connect Stripe');
      $('fstripeCheckBtn').setAttribute('data-next', d.ok ? 'check' : (d.connected || d.detailsDone ? 'manage' : 'setup'));
    });
  }

  function open(which) {
    kind = which === 'manage' ? 'manage' : which === 'check' ? 'check' : 'setup';
    window.FS.open('fstripePanel');
    $('fstripeCheckBtn').removeAttribute('data-next'); $('fstripeCheckBtn').textContent = 'Check it works';
    if (kind === 'check') return check();
    $('fstripeTitle').textContent = kind === 'manage' ? 'Where your money is paid' : 'Connect Stripe';
    $('fstripeSub').textContent = kind === 'manage' ? 'Choose the bank account or debit card Stripe pays into, and see deposits.' : 'Stripe’s steps take about 5 minutes. Families’ payments go straight to your school.';
    showStripe();
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fstripe]');
    if (b) { e.preventDefault(); open(b.getAttribute('data-fstripe')); return; }
    if (!e.target.closest || !e.target.closest('#fstripePanel')) return;
    var tab = e.target.closest('[data-fstripe-tab]');
    if (tab && connect) {
      document.querySelectorAll('[data-fstripe-tab]').forEach(function (t) { t.setAttribute('aria-pressed', String(t === tab)); });
      mount(tab.getAttribute('data-fstripe-tab'));
      return;
    }
    if (e.target.closest('#fstripeCheckBtn')) {
      var next = $('fstripeCheckBtn').getAttribute('data-next');
      if (next && next !== 'check') { open(next); return; }
      check(); return;
    }
    var t = e.target.closest('#fstripeTest');
    if (t) {
      t.disabled = true; t.textContent = 'Sending…'; say('');
      window.FS.post(BASE + 'test-payment.json', {}).then(function (d) {
        t.disabled = false; t.textContent = 'Send a $1 test payment';
        if (d && d.success) {
          var box = $('fstripeCheck');
          box.insertAdjacentHTML('afterbegin', '<p class="fstripe-result is-ok">Test payment of $1.00 reached your Stripe account, then was refunded.</p>');
        } else say((d && d.message) || 'The test payment didn’t go through.');
      });
    }
  });

  document.addEventListener('submit', function (e) {
    if (!e.target || e.target.id !== 'fstripePass') return;
    e.preventDefault();
    var input = $('fstripePassword'); say('');
    window.FS.post('/account/confirm-password/json', { password: input.value }).then(function (d) {
      input.value = '';
      if (d && d.success) showStripe(); else say((d && d.message) || 'That password is not correct.');
    });
  });

  // Closing after a change shows the page's new status.
  document.addEventListener('fs:closed', function (e) {
    if (!e.target || e.target.id !== 'fstripePanel') return;
    $('fstripeMount').innerHTML = ''; connect = null;
    if (changed) { changed = false; setTimeout(function () { location.reload(); }, 200); }
  });
  // Settings: say where deposits go (the account's name and its bank), not an account id.
  var intoEl = document.querySelector('[data-stripe-into]');
  if (intoEl && document.querySelector('[data-fstripe="manage"]')) {
    window.FS.get(BASE + 'summary.json').then(function (d) {
      if (!d || !d.success) return;
      intoEl.textContent = d.bank && d.bank.last4 ? 'Pays out to ' + d.bank.name + ' ••' + d.bank.last4 : 'No bank account yet. Use Change to add the one it pays out to.';
    });
  }
  var sumEl = document.querySelector('[data-stripe-summary]');
  if (sumEl && document.querySelector('[data-fstripe="manage"]')) {
    window.FS.get(BASE + 'summary.json').then(function (d) {
      if (!d || !d.success || !d.connected) return;
      sumEl.textContent = d.bank && d.bank.last4 ? 'Deposits to ' + d.bank.name + ' ••' + d.bank.last4 : (d.payouts ? 'Connected' : 'Add a bank account in Manage');
    });
  }
  window.FinanceStripe = { open: open };
})();
