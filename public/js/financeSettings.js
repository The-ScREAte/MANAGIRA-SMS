/* Finance › Settings (feature finance_simple): one page of rows, like Class settings. Every switch
   and field saves its own section the moment it changes (POST /account/settings/finance/settings/save.json),
   with a small toast. Nothing to press Save on.
   - data-section: what a row (or group of rows) saves, read from its named inputs.
   - data-on-value / data-off-value: a switch that sends one of two words (Parents / School pays the fee).
   - data-reveal: a switch that shows its details; switching it off clears them and saves.
   - data-autopay: Automatic payments (on/off) and Required, sent as one value. */
(function () {
  'use strict';
  var root = document.getElementById('fset');
  if (!root || !window.FS || root.dataset.bound) return;
  root.dataset.bound = '1';
  var URL = '/account/settings/finance/settings/save.json';

  function read(sec) {
    var body = { section: sec.getAttribute('data-section') };
    Array.prototype.forEach.call(sec.querySelectorAll('input, select, textarea'), function (el) {
      if (!el.name) return;
      if (el.hasAttribute('data-on-value')) { body[el.name] = el.checked ? el.getAttribute('data-on-value') : el.getAttribute('data-off-value'); return; }
      if (el.hasAttribute('data-onoff')) { body[el.name] = el.checked ? 'on' : 'off'; return; }
      if (el.type === 'checkbox') {
        if (!Array.isArray(body[el.name])) body[el.name] = [];
        if (el.checked) el.value.split(',').forEach(function (v) { body[el.name].push(v); });
      } else if (el.type === 'radio') { if (el.checked) body[el.name] = el.value; }
      else body[el.name] = el.value;
    });
    return body;
  }
  var last = new Map();
  Array.prototype.forEach.call(root.querySelectorAll('[data-section]'), function (sec) { last.set(sec, JSON.stringify(read(sec))); });

  // One save at a time per section, each sending what the section holds when its turn comes, so a
  // quick change after another (switch off, then type) can never land out of order.
  var queues = new Map();
  function save(sec, undo) {
    var prev = queues.get(sec) || Promise.resolve();
    var next = prev.then(function () {
      var body = read(sec), text = JSON.stringify(body);
      if (last.get(sec) === text) return;
      return window.FS.post(URL, body).then(function (d) {
        if (d && d.success) { last.set(sec, text); window.FS.toast('Saved.'); }
        else { if (undo) undo(); window.FS.toast((d && d.message) || 'That didn’t save.', false); }
      });
    });
    queues.set(sec, next.catch(function () {}));
  }

  root.addEventListener('change', function (e) {
    var el = e.target;
    if (el.closest('.fcard-table')) return; // Cards save through public/js/financeCards.js
    if (el.closest('[data-discounts]')) return; // Discounts save through public/js/financeDiscounts.js
    var sec = el.closest('[data-section]');
    if (sec && !root.contains(sec)) sec = null; // the page's own wrapper (.fs) is not one of the settings

    // A switch that shows details: off clears them (and saves); on opens them for typing.
    var reveal = el.getAttribute && el.getAttribute('data-reveal');
    if (reveal) {
      var box = document.getElementById(reveal);
      if (box) {
        box.hidden = !el.checked;
        if (el.checked) { var first = box.querySelector('input, textarea'); if (first) first.focus(); return; }
        Array.prototype.forEach.call(box.querySelectorAll('input, textarea'), function (i) { i.value = ''; });
      }
      if (sec) save(sec);
      return;
    }

    // Automatic payments: on/off and Required are one setting (off, offered, required).
    var ap = el.getAttribute && el.getAttribute('data-autopay');
    if (ap && sec) {
      var on = sec.querySelector('[data-autopay="on"]'), req = sec.querySelector('[data-autopay="required"]');
      if (ap === 'on' && !on.checked) req.checked = false;
      var row = sec.querySelector('[data-autopay-req-row]');
      if (row) row.hidden = !on.checked;
      var rules = sec.querySelector('[data-autopay-rules]');
      if (rules) rules.hidden = !(on.checked && req.checked);
      sec.querySelector('input[name="autopay"]').value = !on.checked ? 'off' : (req.checked ? 'required' : 'offered');
      save(sec, function () { el.checked = !el.checked; });
      return;
    }

    if (!sec) return;
    var wasChecked = el.type === 'checkbox' ? !el.checked : null;
    save(sec, wasChecked === null ? null : function () { el.checked = wasChecked; });
  });

  // Typing in a field saves when the person leaves it (change), and Enter in a one-line field does too.
  root.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.closest('[data-section]') && !e.target.closest('.fcard-table')) { e.preventDefault(); e.target.blur(); }
  });

  // A link to a part of Settings (#payout-card) scrolls to it.
  var target = location.hash && location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  if (target) setTimeout(function () { target.scrollIntoView({ block: 'start' }); }, 50);
})();
