/* The refund window (feature paygira_refunds), shared by Finance › Payments and a student's panel.
   window.FSRefund.open(paymentId, { onDone }) asks the server what can still be refunded
   (GET .../payments/:id/refund-info.json), shows it in the shared pop-up look (.dlg), and sends the refund
   (POST .../payments/:id/refund.json) with the person's own password. Names go in as text. */
(function () {
  'use strict';
  var BASE = '/account/settings/finance/payments/';
  var FS = window.FS;
  if (!FS || window.FSRefund) return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function field(label, control, hint) {
    var wrap = el('label', 'rf-field');
    wrap.appendChild(el('span', 'rf-label', label));
    wrap.appendChild(control);
    if (hint) wrap.appendChild(el('span', 'rf-hint', hint));
    return wrap;
  }
  function dayText(v) {
    var d = new Date(v);
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function headerHeight() {
    var h = document.getElementById('top-header');
    return h ? h.offsetHeight : 0;
  }
  var WHERE = {
    stripe: 'The money goes back through Stripe to the card or bank account that paid it. It can take 5 to 10 business days to appear. If the family paid the service fee, a matching part of it goes back too.',
    credit: 'This was paid from the student’s credit, so the amount goes back to their credit.',
    paystack: 'This was paid through Paystack. Managira can’t send the money back: refund it in your Paystack account too, then it is recorded here so the bill is right.',
    office: 'Managira can’t hand back cash, checks or transfers. This records the refund on the bill; give the family their money yourself.'
  };

  function open(paymentId, opts) {
    opts = opts || {};
    var previous = document.activeElement;
    var overlay = el('div', 'dlg-overlay rf-overlay');
    overlay.style.top = headerHeight() + 'px';
    var dlg = el('div', 'dlg dlg--sm rf-dialog');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'rfTitle');

    var head = el('div', 'dlg-head');
    var title = el('h2', 'dlg-title', 'Refund a payment');
    title.id = 'rfTitle';
    var close = el('button', 'dlg-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    head.appendChild(title);
    head.appendChild(close);
    var body = el('div', 'dlg-body rf-body');
    body.appendChild(el('p', 'rf-muted', 'Loading…'));
    var foot = el('div', 'dlg-foot');
    var cancel = el('button', 'rf-btn', 'Cancel');
    cancel.type = 'button';
    var go = el('button', 'rf-btn is-primary', 'Refund');
    go.type = 'button';
    go.disabled = true;
    foot.appendChild(cancel);
    foot.appendChild(go);
    dlg.appendChild(head);
    dlg.appendChild(body);
    dlg.appendChild(foot);
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);

    var busy = false;
    function shut() {
      if (busy) return;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (previous && previous.focus) previous.focus();
    }
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); shut(); } }
    document.addEventListener('keydown', onKey, true);
    close.addEventListener('click', shut);
    cancel.addEventListener('click', shut);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) shut(); });

    FS.get(BASE + paymentId + '/refund-info.json').then(function (info) {
      body.textContent = '';
      if (!info || info.success === false) {
        body.appendChild(el('p', 'rf-error', (info && info.message) || 'That didn’t load. Try again.'));
        return;
      }
      var left = Number(info.refundable) || 0;
      var who = el('p', 'rf-who');
      who.appendChild(el('b', null, info.student || 'Student'));
      who.appendChild(document.createTextNode(' · ' + (info.bill || 'Bill') + ' · paid ' + dayText(info.receivedAt)));
      body.appendChild(who);
      var sums = el('div', 'rf-sums');
      [['Paid', FS.money(info.amount)], ['Already refunded', FS.money(info.refunded)], ['Can still be refunded', FS.money(left)]].forEach(function (pair) {
        var row = el('div', 'rf-sum');
        row.appendChild(el('span', null, pair[0]));
        row.appendChild(el('b', null, pair[1]));
        sums.appendChild(row);
      });
      body.appendChild(sums);

      if (info.signedOff) {
        body.appendChild(el('p', 'rf-error', 'This payment is part of a signed-off class collection. Reopen the sign-off first, then refund it.'));
        return;
      }
      if (left <= 0.004) {
        body.appendChild(el('p', 'rf-muted', info.takenBackBy === 'dispute' ? 'This payment is in dispute, so it has already been taken back and can’t be refunded.'
          : (info.takenBackBy === 'returned' ? 'The bank sent this payment back, so there is nothing left to refund.' : 'This payment has already been refunded in full.')));
        return;
      }

      var amount = el('input');
      amount.type = 'number'; amount.min = '0.01'; amount.max = String(left); amount.step = '0.01'; amount.inputMode = 'decimal';
      amount.value = left.toFixed(2);
      body.appendChild(field('Amount to refund', amount));

      var reason = el('select');
      (info.reasons || ['Other']).forEach(function (r) { var o = el('option', null, r); o.value = r; reason.appendChild(o); });
      body.appendChild(field('Why', reason));
      var note = el('input');
      note.type = 'text'; note.maxLength = 200; note.placeholder = 'Details (optional)';
      body.appendChild(note);

      body.appendChild(el('p', 'rf-where', WHERE[info.how] || WHERE.office));

      var tell = el('label', 'rf-check');
      var tellBox = el('input');
      tellBox.type = 'checkbox'; tellBox.checked = info.notify !== false;
      tell.appendChild(tellBox);
      tell.appendChild(document.createTextNode(' Email the family that this refund was made'));
      body.appendChild(tell);

      var pass = el('input');
      pass.type = 'password'; pass.autocomplete = 'current-password';
      body.appendChild(field('Your password', pass, 'Needed to refund money.'));
      var error = el('p', 'rf-error');
      error.hidden = true; error.setAttribute('role', 'alert');
      body.appendChild(error);

      function sync() {
        var v = Number(amount.value);
        go.textContent = v > 0 && v <= left + 0.004 ? 'Refund ' + FS.money(v) : 'Refund';
        go.disabled = busy || !(v > 0 && v <= left + 0.004);
      }
      amount.addEventListener('input', sync);
      sync();
      setTimeout(function () { try { amount.focus(); amount.select(); } catch (_) { /* focus only */ } }, 30);

      go.addEventListener('click', function () {
        var v = Number(amount.value);
        error.hidden = true;
        if (!(v > 0) || v > left + 0.004) { error.textContent = 'Enter an amount up to ' + FS.money(left) + '.'; error.hidden = false; return; }
        if (!pass.value) { error.textContent = 'Enter your password.'; error.hidden = false; pass.focus(); return; }
        busy = true; go.disabled = true; go.textContent = 'Refunding…';
        var text = reason.value + (note.value.trim() ? ': ' + note.value.trim() : '');
        FS.post(BASE + paymentId + '/refund.json', { amount: v, reason: text, notify: tellBox.checked, password: pass.value }).then(function (d) {
          busy = false;
          if (d && d.success) {
            shut();
            FS.toast((d && d.message) || 'Refund made.');
            if (opts.onDone) opts.onDone(d);
          } else if (d && d.status === 'pending') {
            // Stripe hasn't answered yet: it is being checked, never sent twice.
            shut();
            FS.toast((d && d.message) || 'The refund is waiting for Stripe.', false);
            if (opts.onDone) opts.onDone(d);
          } else {
            error.textContent = (d && d.message) || 'The refund didn’t go through.';
            error.hidden = false;
            pass.value = '';
            sync();
          }
        });
      });
    });
  }

  window.FSRefund = { open: open };
})();
