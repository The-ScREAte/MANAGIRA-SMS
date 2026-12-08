/* Management Tools › Products & integrations (/account/integrations): the Products | Integrations tabs,
   the product switches and links that open one card. The cards' own password steps, routes and
   permissions are the page's (views/account/settings.ejs); this file only groups and presses them.
   Address: ?tab=products|integrations (utils/productsIntegrations.js picks the same tab on the server),
   ?focus=<card> opens the tab that holds the card and scrolls to it. */
(function () {
  'use strict';
  var root = document.getElementById('integrations');
  var bar = root && root.querySelector('[data-pi-tabs]');
  if (!bar) return;

  var tabs = Array.prototype.slice.call(bar.querySelectorAll('[data-pi-tab]'));
  var panes = {};
  root.querySelectorAll('[data-pi-pane]').forEach(function (pane) { panes[pane.getAttribute('data-pi-pane')] = pane; });

  function current() {
    var on = tabs.filter(function (tab) { return tab.getAttribute('aria-selected') === 'true'; })[0];
    return on ? on.getAttribute('data-pi-tab') : 'products';
  }

  function remember(name) {
    // The tab is part of the address, so a reload or a copied link opens the same tab.
    try {
      var url = new URL(window.location.href);
      if (url.searchParams.get('tab') === name) return;
      url.searchParams.set('tab', name);
      window.history.replaceState(window.history.state, '', url.toString());
    } catch (_) { /* a page that can't change its address still switches */ }
  }

  function select(name, options) {
    options = options || {};
    if (!panes[name]) name = 'products';
    tabs.forEach(function (tab) {
      var on = tab.getAttribute('data-pi-tab') === name;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      if (on && options.focus) tab.focus();
    });
    Object.keys(panes).forEach(function (key) { panes[key].hidden = key !== name; });
    if (options.remember !== false) remember(name);
  }

  tabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () { select(tab.getAttribute('data-pi-tab')); });
    tab.addEventListener('keydown', function (event) {
      var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      var target = step ? tabs[(index + step + tabs.length) % tabs.length]
        : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : null;
      if (!target) return;
      event.preventDefault();
      select(target.getAttribute('data-pi-tab'), { focus: true });
    });
  });

  // ---- a product's switch -------------------------------------------------------------------------------------------
  // The status pill is what the page's own scripts keep up to date (after a password step, or a reload);
  // the switch, its words and the notes that depend on it follow the pill.
  document.querySelectorAll('.pi-product').forEach(function (card) {
    var pill = card.querySelector('.pill[data-activated]');
    var sw = card.querySelector('[data-pi-switch]');
    if (!pill || !sw) return;
    function show() {
      var on = pill.getAttribute('data-activated') === '1';
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      var state = sw.querySelector('.pi-switch__state');
      if (state) state.textContent = on ? 'On' : 'Off';
      card.querySelectorAll('[data-pi-when]').forEach(function (note) { note.hidden = (note.getAttribute('data-pi-when') === 'on') !== on; });
    }
    sw.addEventListener('click', function () {
      // The same pop-up as the card's old menu: it asks for the password, then switches the product.
      var press = card.querySelector(pill.getAttribute('data-activated') === '1' ? '[data-pi-off]' : '[data-pi-on]');
      if (press) press.click();
    });
    new MutationObserver(show).observe(pill, { attributes: true, attributeFilter: ['data-activated'], childList: true, characterData: true, subtree: true });
    show();
  });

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

  // ---- a link to one card -------------------------------------------------------------------------------------------
  function cardFor(value) {
    var key = String(value || '').trim().toLowerCase().replace(/^#/, '').replace(/^int-/, '').replace(/_/g, '-');
    if (!key) return null;
    var aliases = { sms: 'sms-twilio', twilio: 'sms-twilio', arkesel: 'sms-arkesel', africastalking: 'sms-africastalking' };
    return document.getElementById('int-' + (aliases[key] || key));
  }

  function reveal(card) {
    var pane = card.closest('[data-pi-pane]');
    if (pane && pane.hidden) select(pane.getAttribute('data-pi-pane'), { remember: false });
    var open = card.classList.contains('is-collapsed') && card.querySelector('.settings-collapse-toggle');
    if (open) open.click();
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Scroll this page only: scrollIntoView would also move the Management hub around the frame.
    window.scrollTo({ top: Math.max(0, card.getBoundingClientRect().top + (window.pageYOffset || 0) - 16), behavior: calm ? 'auto' : 'smooth' });
    card.classList.add('pi-flash');
    setTimeout(function () { card.classList.remove('pi-flash'); }, 2200);
  }

  var params = new URLSearchParams(window.location.search);
  var wanted = cardFor(params.get('focus'));
  if (wanted) {
    var pane = wanted.closest('[data-pi-pane]');
    // The server already chose this tab (utils/productsIntegrations.js); this keeps the two in step.
    if (pane) select(pane.getAttribute('data-pi-pane'), { remember: false });
    // The page's own scripts finish drawing the cards (collapsing them) on load.
    window.addEventListener('load', function () { setTimeout(function () { reveal(wanted); }, 120); });
  }
})();
