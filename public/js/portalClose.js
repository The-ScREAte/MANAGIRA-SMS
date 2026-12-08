// Close portal accounts after a student leaves (feature portal_auto_close), Management › Integrations.
// Kept apart from productsIntegrations.js, which only presses the cards' own buttons and never sends anything.
(function () {
  "use strict";
  // ---- close portal accounts after a student leaves (feature portal_auto_close) ----------------------------------------
  // The same rule shows in the Student portal and Parent portal cards; changing it in one updates both and saves at once.
  // One save at a time, in order: the last choice is what stays.
  var closeRows = Array.prototype.slice.call(document.querySelectorAll('[data-pi-close]'));
  if (closeRows.length) {
    var rule = { enabled: false, months: 3, open: 0 };
    var first = closeRows[0];
    rule.enabled = first.querySelector('[data-pc-switch]').getAttribute('aria-checked') === 'true';
    rule.months = Number(first.querySelector('[data-pc-months]').value) || 3;
    rule.open = Number(first.querySelector('[data-pc-note]').getAttribute('data-open')) || 0;
    var saving = false;
    var queued = false;
    var clearTimer = null;

    function note() {
      if (!rule.open) return '';
      var who = rule.open === 1 ? '1 student who has already left still has portal access.' : rule.open + ' students who have already left still have portal access.';
      return rule.enabled ? who + ' They get an email first, and close on their date.' : who + ' Turning this on emails them first and closes them at least 14 days later.';
    }
    function draw() {
      closeRows.forEach(function (row) {
        var sw = row.querySelector('[data-pc-switch]');
        sw.setAttribute('aria-checked', rule.enabled ? 'true' : 'false');
        sw.querySelector('.pi-switch__state').textContent = rule.enabled ? 'On' : 'Off';
        row.querySelector('[data-pc-when]').hidden = !rule.enabled;
        row.querySelector('[data-pc-months]').value = String(rule.months);
        row.querySelector('[data-pc-note]').textContent = note();
      });
    }
    function say(text, bad) {
      clearTimeout(clearTimer);
      closeRows.forEach(function (row) {
        var el = row.querySelector('[data-pc-status]');
        el.textContent = text;
        el.classList.toggle('is-error', Boolean(bad));
      });
      if (text && !bad) clearTimer = setTimeout(function () { say('', false); }, 2500);
    }
    function save() {
      if (saving) { queued = true; return; }
      saving = true;
      say('Saving…', false);
      fetch('/account/portal-close/save', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ enabled: rule.enabled, months: rule.months }),
      }).then(function (response) { return response.json().catch(function () { return {}; }); })
        .then(function (data) {
          if (data && data.success) {
            rule.enabled = Boolean(data.settings.enabled);
            rule.months = Number(data.settings.months) || rule.months;
            rule.open = Number(data.open) || 0;
            draw();
            say('Saved', false);
          } else {
            say((data && data.message) || 'That could not be saved.', true);
          }
        })
        .catch(function () { say('That could not be saved. Check your connection and try again.', true); })
        .then(function () {
          saving = false;
          if (queued) { queued = false; save(); }
        });
    }
    closeRows.forEach(function (row) {
      row.querySelector('[data-pc-switch]').addEventListener('click', function () { rule.enabled = !rule.enabled; draw(); save(); });
      row.querySelector('[data-pc-months]').addEventListener('change', function (event) { rule.months = Number(event.target.value) || 3; draw(); save(); });
    });
    draw();
  }
})();
