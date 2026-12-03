/* Finance › Settings › Discounts (feature finance_discounts): three rules, each saved as it changes
   (POST /account/settings/finance/discounts/save.json). A rule that is switched on waits until it
   has an amount; the server checks everything again. */
(function () {
  'use strict';
  var root = document.querySelector('[data-discounts]');
  if (!root || !window.FS || root.dataset.bound) return;
  root.dataset.bound = '1';
  var BASE = '/account/settings/finance/discounts/';
  var timers = new Map();

  function bodyOf(rule) {
    var q = function (k) { return rule.querySelector('[data-d="' + k + '"]'); };
    var types = [].map.call(rule.querySelectorAll('[data-d="type"]:checked'), function (i) { return i.value; });
    var ids = [].map.call(rule.querySelectorAll('.fdisc-chip'), function (c) { return c.getAttribute('data-id'); });
    return { kind: rule.getAttribute('data-kind'), active: q('active').checked, mode: q('mode').value, value: q('value').value, applies_to: q('applies_to').value, bill_types: types, student_ids: ids };
  }
  var queue = new Map();
  function save(rule) {
    var prev = queue.get(rule) || Promise.resolve();
    queue.set(rule, prev.then(function () {
      var b = bodyOf(rule);
      if (b.active && !String(b.value).trim()) return; // wait for an amount
      if (b.active && b.kind === 'custom' && !b.student_ids.length) return; // wait for a student
      return window.FS.post(BASE + 'save.json', b).then(function (d) {
        if (d && d.success) window.FS.toast('Saved.'); else window.FS.toast((d && d.message) || 'That didn’t save.', false);
      });
    }).catch(function () {}));
  }
  function later(rule) { clearTimeout(timers.get(rule)); timers.set(rule, setTimeout(function () { save(rule); }, 500)); }

  root.addEventListener('change', function (e) {
    var el = e.target, rule = el.closest('.fdisc-rule');
    if (!rule || !el.getAttribute('data-d')) return;
    var kind = el.getAttribute('data-d');
    if (kind === 'active') {
      rule.querySelector('.fdisc-body').hidden = !el.checked;
      if (el.checked) { var v = rule.querySelector('[data-d="value"]'); if (!v.value) { v.focus(); return; } }
    }
    if (kind === 'applies_to') rule.querySelector('.fdisc-types').hidden = el.value !== 'types';
    if (kind === 'value' || kind === 'mode') {
      var n = rule.querySelector('[data-d="value"]'), m = rule.querySelector('[data-d="mode"]');
      if (n.value !== '' && (!(Number(n.value) > 0) || (m.value === 'percent' && Number(n.value) > 100))) {
        window.FS.toast(m.value === 'percent' ? 'Enter a percentage from 1 to 100.' : 'Enter an amount above zero.', false); return;
      }
    }
    if (kind === 'type' && rule.querySelector('[data-d="applies_to"]').value === 'types' && !rule.querySelector('[data-d="type"]:checked')) {
      el.checked = true; window.FS.toast('Choose at least one kind of bill.', false); return;
    }
    if (kind === 'applies_to' && el.value === 'types' && !rule.querySelector('[data-d="type"]:checked')) {
      [].forEach.call(rule.querySelectorAll('[data-d="type"]'), function (i) { i.checked = true; });
    }
    later(rule);
  });

  // Chosen students: search, add, remove.
  var find = document.getElementById('fdFind'), results = document.getElementById('fdResults'), chips = document.getElementById('fdChips');
  if (find && results && chips) {
    var rule = find.closest('.fdisc-rule'), t = null, seq = 0;
    find.addEventListener('input', function () {
      clearTimeout(t);
      var q = find.value.trim();
      if (q.length < 2) { results.hidden = true; return; }
      t = setTimeout(function () {
        var mine = ++seq;
        window.FS.get(BASE + 'students.json?q=' + encodeURIComponent(q)).then(function (d) {
          if (mine !== seq || !d || !d.success) return;
          var have = {}; [].forEach.call(chips.children, function (c) { have[c.getAttribute('data-id')] = 1; });
          var list = d.students.filter(function (s) { return !have[s.id]; });
          results.innerHTML = '';
          if (!list.length) { var none = document.createElement('div'); none.className = 'fs-muted'; none.style.padding = '8px 12px'; none.textContent = 'No students found.'; results.appendChild(none); }
          list.forEach(function (s) {
            var b = document.createElement('button'); b.type = 'button'; b.textContent = s.name + (s.cls ? ' · ' + s.cls : ''); b.setAttribute('data-id', s.id); b.setAttribute('data-name', s.name);
            results.appendChild(b);
          });
          results.hidden = false;
        });
      }, 250);
    });
    results.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-id]'); if (!b) return;
      var chip = document.createElement('span'); chip.className = 'fdisc-chip'; chip.setAttribute('data-id', b.getAttribute('data-id'));
      chip.appendChild(document.createTextNode(b.getAttribute('data-name')));
      var x = document.createElement('button'); x.type = 'button'; x.setAttribute('data-d', 'drop'); x.setAttribute('aria-label', 'Remove ' + b.getAttribute('data-name')); x.textContent = '✕';
      chip.appendChild(x); chips.appendChild(chip);
      b.remove(); results.hidden = true; results.innerHTML = ''; find.value = ''; find.focus(); later(rule);
    });
    chips.addEventListener('click', function (e) {
      var x = e.target.closest('[data-d="drop"]'); if (!x) return;
      x.closest('.fdisc-chip').remove();
      if (!chips.children.length && rule.querySelector('[data-d="active"]').checked) { window.FS.toast('Tick at least one student, or switch this off.', false); return; }
      later(rule);
    });
  }
})();
