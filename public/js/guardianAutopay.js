/* Automatic payments on the parent's Finance page (views/partials/paygiraFamily.ejs,
   controllers/familyBillingController.js). Turn on / change card: the server makes a Stripe
   SetupIntent for the chosen saved card (or a new one typed here), Stripe confirms it (asking the
   bank only if it wants to), and the server turns automatic payments on with it. Turn off asks
   first. Nothing here charges anything. */
(function () {
  'use strict';
  var box = document.getElementById('pgfAutopay');
  var dialog = document.getElementById('pgfAutopayDialog');
  if (!box || !dialog) return;
  var fake = box.getAttribute('data-fake') === '1';
  var title = dialog.querySelector('#pgfDlgTitle');
  var go = dialog.querySelector('[data-autopay-go]');
  var said = dialog.querySelector('[data-autopay-said]');
  var stepCard = dialog.querySelector('[data-autopay-step="card"]');
  var stepOff = dialog.querySelector('[data-autopay-step="off"]');
  var newCardBox = dialog.querySelector('[data-autopay-newcard]');
  var stepBank = dialog.querySelector('[data-autopay-step="bank"]');
  var bankOffered = box.getAttribute('data-bank') === '1';
  var ownerName = box.getAttribute('data-name') || '';
  var mode = 'on', stripe = null, cardElement = null, lastFocus = null, busy = false;
  function method() { var r = dialog.querySelector('input[name="pgfMethod"]:checked'); return bankOffered && r ? r.value : 'card'; }
  // Card or bank account: show the matching step.
  function showMethod() {
    var bank = method() === 'us_bank_account';
    stepCard.hidden = mode === 'off' || bank;
    if (stepBank) stepBank.hidden = mode === 'off' || !bank;
    if (!bank && mode !== 'off') refreshNewCard();
  }

  function say(text) { said.textContent = text || ''; said.hidden = !text; }
  function chosen() { var r = dialog.querySelector('input[name="pgfCard"]:checked'); return r ? r.value : 'new'; }
  function post(url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().catch(function () { return { success: false }; }); });
  }
  // The header's height, so the window starts below it (pop-ups never cover the app header).
  function placeUnderHeader() {
    var header = document.getElementById('top-header');
    var bottom = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    dialog.style.top = bottom + 'px';
  }
  function mountCard(publishableKey) {
    if (fake || cardElement || !window.Stripe || !publishableKey) return;
    stripe = window.Stripe(publishableKey);
    cardElement = stripe.elements().create('card', { hidePostalCode: false });
    cardElement.mount('#pgfCardElement');
  }
  function refreshNewCard() {
    var isNew = chosen() === 'new';
    newCardBox.hidden = !isNew || fake;
    if (isNew && !fake && !cardElement) {
      // The publishable key comes with the first setup request; ask for it now so the box can show.
      post('/guardian/autopay/setup', {}).then(function (res) {
        if (res && res.success) { dialog.setAttribute('data-pending', res.setupIntentId || ''); mountCard(res.publishableKey); dialog._prepared = res; }
        else say((res && res.message) || 'Card payments aren’t available right now.');
      });
    }
  }
  function open(which) {
    mode = which;
    lastFocus = document.activeElement;
    say('');
    stepOff.hidden = which !== 'off';
    var methods = dialog.querySelector('.pgf-methods');
    if (methods) methods.hidden = which === 'off';
    showMethod();
    title.textContent = which === 'off' ? 'Turn off automatic payments' : (which === 'change' ? (bankOffered ? 'Change how you pay' : 'Change the card') : 'Turn on automatic payments');
    go.textContent = which === 'off' ? 'Turn off' : (which === 'change' ? (bankOffered ? 'Save' : 'Use this card') : 'Turn on');
    go.classList.toggle('dlg-danger', which === 'off');
    placeUnderHeader();
    dialog.hidden = false;
    var first = dialog.querySelector(which === 'off' ? '[data-autopay-go]' : 'input[name="pgfCard"]:checked');
    if (first) first.focus();
  }
  function close() {
    if (busy) return;
    dialog.hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function done(res) {
    busy = false; go.disabled = false;
    if (res && res.success) { window.location.reload(); return; }
    say((res && res.message) || 'That didn’t work. Try again.');
  }

  // A US bank account: Stripe's own window links it (an instant check with the bank, or two small deposits).
  function turnOnBank() {
    return post('/guardian/autopay/setup', { method: 'us_bank_account' }).then(function (setup) {
      if (!setup || !setup.success) throw new Error((setup && setup.message) || 'Bank payments aren’t available right now.');
      if (setup.fake) return setup.setupIntentId;
      if (!stripe) mountCard(setup.publishableKey);
      if (!stripe) throw new Error('Bank payments aren’t available right now.');
      return stripe.collectBankAccountForSetup({
        clientSecret: setup.clientSecret,
        params: { payment_method_type: 'us_bank_account', payment_method_data: { billing_details: { name: ownerName || 'Parent' } } },
        expand: ['payment_method']
      }).then(function (collected) {
        if (collected.error) throw new Error(collected.error.message || 'The bank account wasn’t linked.');
        var si = collected.setupIntent;
        if (!si || si.status === 'requires_payment_method') throw new Error('The bank account wasn’t linked. Try again.');
        return stripe.confirmUsBankAccountSetup(setup.clientSecret).then(function (result) {
          if (result.error) throw new Error(result.error.message || 'The bank account wasn’t confirmed.');
          var final = result.setupIntent;
          if (!final || (final.status !== 'succeeded' && final.status !== 'requires_action')) throw new Error('The bank account wasn’t confirmed. Try again.');
          return final.id || setup.setupIntentId;
        });
      });
    }).then(function (setupIntentId) { return post('/guardian/autopay/on', { setup_intent_id: setupIntentId }); });
  }

  function turnOn() {
    if (method() === 'us_bank_account') return turnOnBank();
    var card = chosen();
    var prepared = card === 'new' ? dialog._prepared : null;
    var start = prepared ? Promise.resolve(prepared) : post('/guardian/autopay/setup', card === 'new' ? {} : { card_id: card });
    return start.then(function (setup) {
      if (!setup || !setup.success) throw new Error((setup && setup.message) || 'Automatic payments couldn’t start.');
      if (setup.fake) return setup.setupIntentId;
      if (!stripe) mountCard(setup.publishableKey);
      if (!stripe) throw new Error('Card payments aren’t available right now.');
      var confirm = card === 'new'
        ? stripe.confirmCardSetup(setup.clientSecret, { payment_method: { card: cardElement } })
        : stripe.confirmCardSetup(setup.clientSecret);
      return confirm.then(function (result) {
        if (result.error) throw new Error(result.error.message || 'The card wasn’t confirmed.');
        dialog._prepared = null;
        return result.setupIntent.id;
      });
    }).then(function (setupIntentId) {
      return post('/guardian/autopay/on', { setup_intent_id: setupIntentId });
    });
  }

  // Which kinds of bill are paid automatically: ticking shows Save, which keeps only the ticked kinds.
  var kindsBox = box.querySelector('[data-autopay-kinds]');
  if (kindsBox) {
    var kindsSave = kindsBox.querySelector('[data-autopay-kinds-save]');
    var kindsSaid = kindsBox.querySelector('[data-autopay-kinds-said]');
    kindsBox.addEventListener('change', function () { kindsSave.hidden = false; kindsSaid.hidden = true; });
    kindsSave.addEventListener('click', function () {
      var chosenKinds = [].map.call(kindsBox.querySelectorAll('input[type="checkbox"]:checked'), function (i) { return i.value; });
      kindsSave.disabled = true;
      post('/guardian/autopay/kinds', { kinds: chosenKinds }).then(function (res) {
        kindsSave.disabled = false;
        if (res && res.success) { window.location.reload(); return; }
        kindsSaid.textContent = (res && res.message) || 'That didn’t save. Try again.';
        kindsSaid.hidden = false;
      });
    });
  }

  go.addEventListener('click', function () {
    if (busy) return;
    busy = true; go.disabled = true; say('');
    var work = mode === 'off' ? post('/guardian/autopay/off', {}) : turnOn();
    work.then(done).catch(function (error) { done({ success: false, message: error && error.message }); });
  });
  box.addEventListener('click', function (e) {
    var b = e.target.closest('[data-autopay-open]');
    if (b) open(b.getAttribute('data-autopay-open'));
  });
  // The switch: on asks which card, off asks to confirm. It shows the real state until that's done
  // (the page reloads once it changes).
  box.addEventListener('change', function (e) {
    var sw = e.target.closest('[data-autopay-switch]');
    if (!sw) return;
    var wanted = sw.checked;
    sw.checked = !wanted;
    open(wanted ? 'on' : 'off');
  });
  dialog.addEventListener('change', function (e) {
    if (e.target.name === 'pgfCard') refreshNewCard();
    if (e.target.name === 'pgfMethod') showMethod();
  });
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog || e.target.closest('[data-autopay-close]')) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !dialog.hidden) close(); });
  window.addEventListener('resize', function () { if (!dialog.hidden) placeUnderHeader(); });
})();
