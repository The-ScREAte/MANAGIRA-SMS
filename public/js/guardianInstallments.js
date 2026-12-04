/* Installments on the parent's Finance page (views/partials/paygiraFamily.ejs, controllers/familyBillingController.js):
   ask to pay a bill (or everything owed) in installments, accept or decline the school's plan, take a request back.
   The school decides; nothing here changes a bill. */
(function () {
  'use strict';
  var dialog = document.getElementById('pgfInstDialog');
  var section = document.getElementById('pgfInst');
  function post(url, body) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return { success: false }; }); })
      .catch(function () { return { success: false, message: 'That didn’t go through. Check your connection and try again.' }; });
  }
  function reload(message) {
    try { sessionStorage.setItem('pgf-inst-said', message || ''); } catch (_) { /* optional */ }
    location.reload();
  }
  try {
    var said = sessionStorage.getItem('pgf-inst-said');
    if (said) {
      sessionStorage.removeItem('pgf-inst-said');
      var flash = document.createElement('div'); flash.className = 'pg-flash success'; flash.textContent = said; flash.setAttribute('role', 'status');
      var wrap = document.querySelector('.pg-container'); if (wrap) wrap.insertBefore(flash, wrap.children[1] || null);
    }
  } catch (_) { /* optional */ }

  // The family answers a plan, or takes a request back.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-inst-act]');
    if (!b) return;
    var act = b.getAttribute('data-inst-act');
    if (act === 'refuse' && b.getAttribute('data-armed') !== '1') {
      // Ask in the page, not in a browser box: the button changes once, and goes back if it is left alone.
      b.setAttribute('data-armed', '1'); b.setAttribute('data-was', b.textContent); b.textContent = 'Yes, decline the plan';
      var say = section && section.querySelector('[data-inst-said]');
      if (say) { say.textContent = 'Your bills stay as they are if you decline. Choose “Yes, decline the plan” to confirm.'; say.hidden = false; }
      setTimeout(function () { if (b.getAttribute('data-armed') === '1') { b.removeAttribute('data-armed'); b.textContent = b.getAttribute('data-was') || 'Decline'; if (say) say.hidden = true; } }, 8000);
      return;
    }
    b.disabled = true;
    post('/guardian/installments/' + b.getAttribute('data-id') + '/' + act, {}).then(function (r) {
      if (r && r.success) return reload(r.message);
      b.disabled = false;
      var box = section && section.querySelector('[data-inst-said]');
      if (box) { box.textContent = (r && r.message) || 'That didn’t work. Try again.'; box.hidden = false; }
    });
  });

  if (!dialog) return;
  var what = dialog.querySelector('[data-inst-what]'), err = dialog.querySelector('[data-inst-error]');
  var parts = dialog.querySelector('[data-inst-parts]'), spacing = dialog.querySelector('[data-inst-spacing]'), note = dialog.querySelector('[data-inst-note]');
  var go = dialog.querySelector('[data-inst-send]');
  var pending = null, last = null, busy = false;
  function show(text) { err.textContent = text || ''; err.hidden = !text; }
  function openDialog(btn) {
    last = document.activeElement;
    pending = btn.getAttribute('data-all') === '1' ? { all: true } : { assignment_ids: [btn.getAttribute('data-id')] };
    what.textContent = btn.getAttribute('data-all') === '1' ? 'Everything you owe that can be split.' : (btn.getAttribute('data-title') || 'This bill');
    note.value = ''; show('');
    var header = document.getElementById('top-header');
    dialog.style.top = (header ? Math.max(0, header.getBoundingClientRect().bottom) : 0) + 'px';
    dialog.hidden = false;
    setTimeout(function () { parts.focus(); }, 30);
  }
  function closeDialog() { if (busy) return; dialog.hidden = true; if (last && last.focus) last.focus(); }
  document.addEventListener('click', function (e) {
    var ask = e.target.closest && e.target.closest('[data-inst-ask]');
    if (ask) { e.preventDefault(); openDialog(ask); return; }
    if (e.target.closest && e.target.closest('[data-inst-close]')) closeDialog();
  });
  dialog.addEventListener('mousedown', function (e) { if (e.target === dialog) closeDialog(); });
  document.addEventListener('keydown', function (e) {
    if (dialog.hidden) return;
    if (e.key === 'Escape') { closeDialog(); return; }
    if (e.key !== 'Tab') return;
    var items = Array.prototype.filter.call(dialog.querySelectorAll('button, select, textarea, input'), function (n) { return !n.disabled && n.getClientRects().length > 0; });
    if (!items.length) return;
    var a = items[0], z = items[items.length - 1];
    if (!dialog.contains(document.activeElement)) { e.preventDefault(); a.focus(); }
    else if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
  });
  go.addEventListener('click', function () {
    if (!pending || busy) return;
    busy = true; go.disabled = true; go.textContent = 'Sending…'; show('');
    post('/guardian/installments/ask', Object.assign({ parts: parts.value, spacing: spacing.value, note: note.value }, pending)).then(function (r) {
      busy = false; go.disabled = false; go.textContent = 'Send request';
      if (r && r.success) { dialog.hidden = true; return reload(r.message); }
      show((r && r.message) || 'That didn’t send. Try again.');
    });
  });
})();
