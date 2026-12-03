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
  var mode = 'on', stripe = null, cardElement = null, lastFocus = null, busy = false;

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
    stepCard.hidden = which === 'off';
    stepOff.hidden = which !== 'off';
    title.textContent = which === 'off' ? 'Turn off automatic payments' : (which === 'change' ? 'Change the card' : 'Turn on automatic payments');
    go.textContent = which === 'off' ? 'Turn off' : (which === 'change' ? 'Use this card' : 'Turn on');
    go.classList.toggle('dlg-danger', which === 'off');
    placeUnderHeader();
    dialog.hidden = false;
    if (which !== 'off') refreshNewCard();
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

  function turnOn() {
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
  dialog.addEventListener('change', function (e) { if (e.target.name === 'pgfCard') refreshNewCard(); });
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog || e.target.closest('[data-autopay-close]')) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !dialog.hidden) close(); });
  window.addEventListener('resize', function () { if (!dialog.hidden) placeUnderHeader(); });
})();
