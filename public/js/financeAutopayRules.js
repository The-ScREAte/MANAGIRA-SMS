/* Finance › Settings › Automatic payments, "Required": who is asked and for which bills (feature paygira_autopay).
   public/js/financeSettings.js saves the section whenever one of its fields changes; this file only
   shows and hides the rule fields, finds parents to add, and keeps at least one kind of bill ticked. */
(function () {
  'use strict';
  var sec = document.getElementById('autopay');
  if (!sec || !window.FS || sec.dataset.rulesBound) return;
  sec.dataset.rulesBound = '1';
  var scope = sec.querySelector('[data-autopay-scope]');
  var pick = sec.querySelector('[data-autopay-families]');
  var hidden = sec.querySelector('input[name="autopay_families"]');
  var chips = document.getElementById('apChips'), find = document.getElementById('apFind'), results = document.getElementById('apResults');
  if (!scope || !pick || !hidden || !chips) return;
  var timer = null, seq = 0;

  function ids() { return [].map.call(chips.querySelectorAll('.fdisc-chip'), function (c) { return c.getAttribute('data-id'); }); }
  function changed() {
    hidden.value = ids().join(',');
    hidden.dispatchEvent(new Event('change', { bubbles: true }));
  }
  scope.addEventListener('change', function () { pick.hidden = scope.value !== 'chosen'; });

  sec.addEventListener('change', function (e) {
    var box = e.target;
    if (box.hasAttribute && box.hasAttribute('data-autopay-kind') && !sec.querySelector('[data-autopay-kind]:checked')) {
      box.checked = true;
      window.FS.toast('Choose at least one kind of bill.', false);
      e.stopImmediatePropagation();
    }
  }, true);

  if (find && results) {
    find.addEventListener('input', function () {
      clearTimeout(timer);
      var q = find.value.trim();
      if (q.length < 2) { results.hidden = true; return; }
      timer = setTimeout(function () {
        var mine = ++seq;
        window.FS.get('/account/settings/finance/autopay/families.json?q=' + encodeURIComponent(q)).then(function (d) {
          if (mine !== seq || !d || !d.success) return;
          var have = {}; ids().forEach(function (id) { have[id] = 1; });
          var list = d.families.filter(function (f) { return !have[f.id]; });
          results.textContent = '';
          if (!list.length) { var none = document.createElement('div'); none.className = 'fs-muted'; none.style.padding = '8px 12px'; none.textContent = 'No parents found.'; results.appendChild(none); }
          list.forEach(function (f) {
            var b = document.createElement('button');
            b.type = 'button';
            b.textContent = f.name + (f.children ? ' · ' + f.children : '');
            b.setAttribute('data-id', f.id);
            b.setAttribute('data-name', f.name);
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
      var x = document.createElement('button'); x.type = 'button'; x.setAttribute('data-ap', 'drop'); x.setAttribute('aria-label', 'Remove ' + b.getAttribute('data-name')); x.textContent = '✕';
      chip.appendChild(x); chips.appendChild(chip);
      results.hidden = true; results.textContent = ''; find.value = ''; find.focus(); changed();
    });
  }
  chips.addEventListener('click', function (e) {
    var x = e.target.closest('[data-ap="drop"]'); if (!x) return;
    x.closest('.fdisc-chip').remove();
    changed();
  });
})();
