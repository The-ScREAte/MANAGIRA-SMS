// Admin › Billing rules and Organizations (views/admin/billingRules.ejs, organizations.ejs): tabs that keep
// their place in the address (?tab=), so a save that refreshes the page in place
// (public/js/adminHubs.js) stays on its tab; the country picker's search in the price-list
// panel; and the live preview in a school's pricing panel. Delegated, so it works for panels
// loaded later and is safe to load more than once.
(function () {
  if (window.__apPricing) return;
  window.__apPricing = true;

  const money = (n) => '$' + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (el) => {
    const v = Number(String((el && el.value) || '').replace(/[$,%\s]/g, ''));
    return Number.isFinite(v) ? v : 0;
  };

  // ---------- Stripe mode: the chosen card lights up, Switch mode wakes only for a change, and the
  // switch asks first, naming what it does to every school.
  document.addEventListener('change', (e) => {
    const input = e.target.closest('[data-ap-stripe] input[name="stripe_mode"]');
    if (!input) return;
    const form = input.form;
    form.querySelectorAll('.ap-mode').forEach((m) => m.classList.toggle('is-on', m.contains(input)));
    const changed = input.value !== form.dataset.current;
    const save = form.querySelector('[data-ap-stripe-save]');
    if (save) save.disabled = !changed;
    if (!changed) { delete form.dataset.ahAsk; form.removeAttribute('data-ah-danger'); return; }
    if (input.value === 'test') {
      form.dataset.ahAsk = 'Every school switches to test mode at once. Parents won\'t be able to pay with real cards or bank accounts until you switch back to Live.';
      form.dataset.ahAskOk = 'Switch every school to Test';
      form.setAttribute('data-ah-danger', '');
    } else {
      form.dataset.ahAsk = 'Every school starts taking real payments. Only switch once each check above is ticked.';
      form.dataset.ahAskOk = 'Switch every school to Live';
      form.removeAttribute('data-ah-danger');
    }
  });


  // ---------- Products: a product's name opens its price in each country list. Open rows are
  // remembered for the tab, so the page that refreshes after a save keeps them open.
  const OPEN_KEY = 'ap-products-open';
  const readOpen = () => { try { return JSON.parse(sessionStorage.getItem(OPEN_KEY) || '[]'); } catch (_e) { return []; } };
  const writeOpen = (keys) => { try { sessionStorage.setItem(OPEN_KEY, JSON.stringify(keys)); } catch (_e) { /* private window: stays closed after a refresh */ } };
  function setOpen(row, open) {
    const button = row.querySelector('[data-ap-toggle]');
    const sub = document.getElementById(button && button.getAttribute('aria-controls'));
    if (!button || !sub) return;
    button.setAttribute('aria-expanded', String(open));
    row.classList.toggle('is-open', open);
    sub.classList.toggle('is-open', open);
    const inner = sub.querySelector('.ap-sub__in');
    if (inner) { if (open) inner.removeAttribute('inert'); else inner.setAttribute('inert', ''); }
  }
  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-ap-toggle]');
    if (!button) return;
    const row = button.closest('[data-ap-product]');
    if (!row) return;
    const open = button.getAttribute('aria-expanded') !== 'true';
    setOpen(row, open);
    const key = row.getAttribute('data-ap-product');
    writeOpen(readOpen().filter((k) => k !== key).concat(open ? [key] : []));
  });
  function restoreOpen() {
    const keys = readOpen();
    document.querySelectorAll('[data-ap-product]:not([data-ap-restored])').forEach((row) => {
      row.setAttribute('data-ap-restored', '');
      if (keys.includes(row.getAttribute('data-ap-product'))) setOpen(row, true);
    });
  }
  restoreOpen();

  // ---------- Products: the United States price (the product row's input) is the main price. The
  // line in the open row and the placeholders of the other countries follow it as it is typed.
  function mainText(input) {
    const text = String(input.value || '').replace(/[$,\s]/g, '');
    if (!text) return 'Free';
    const n = Number(text);
    if (!Number.isFinite(n) || n < 0) return null;
    return n > 0 ? money(n) : 'Free';
  }
  function followMain(input) {
    const key = input.getAttribute('data-ap-main-input');
    const text = mainText(input);
    if (text == null) return;
    document.querySelectorAll('[data-ap-mirror="' + key + '"]').forEach((el) => { el.textContent = text; });
    document.querySelectorAll('[data-ap-override="' + key + '"]').forEach((el) => {
      const short = el.getAttribute('data-ap-short') || 'US';
      el.setAttribute('placeholder', text === 'Free' ? short + ': free' : short + ' ' + text);
    });
  }
  document.addEventListener('input', (e) => {
    const input = e.target.closest('[data-ap-main-input]');
    if (input) followMain(input);
  });

  // ---------- tabs
  document.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ap-tab]');
    if (!tab) return;
    const root = tab.closest('.ap');
    if (!root) return;
    const key = tab.getAttribute('data-ap-tab');
    root.querySelectorAll('[data-ap-tab]').forEach((t) => {
      const isOn = t === tab;
      t.classList.toggle('is-on', isOn);
      t.setAttribute('aria-selected', String(isOn));
    });
    root.querySelectorAll('[data-ap-panel]').forEach((p) => { p.hidden = p.getAttribute('data-ap-panel') !== key; });
    const url = new URL(location.href);
    url.searchParams.set('tab', key);
    history.replaceState(history.state, '', url);
  });

  // ---------- countries: search, and a count of those chosen
  function countCountries(form) {
    const out = form.querySelector('[data-ap-country-count]');
    if (out) out.textContent = String(form.querySelectorAll('input[name="countries"]:checked').length);
  }
  document.addEventListener('input', (e) => {
    const search = e.target.closest('[data-ap-country-search]');
    if (search) {
      const q = search.value.trim().toLowerCase();
      const form = search.closest('form');
      form.querySelectorAll('[data-ap-country]').forEach((item) => {
        item.hidden = q && !item.getAttribute('data-ap-country').includes(q);
      });
      form.querySelectorAll('[data-ap-continent]').forEach((group) => {
        group.hidden = !group.querySelector('[data-ap-country]:not([hidden])');
      });
      return;
    }
    const pricing = e.target.closest('[data-ap-school-pricing]');
    if (pricing) preview(pricing);
  });
  document.addEventListener('change', (e) => {
    if (e.target.matches('input[name="countries"]')) countCountries(e.target.closest('form'));
    const pricing = e.target.closest('[data-ap-school-pricing]');
    if (pricing) preview(pricing);
  });

  // ---------- a school's pricing: what each bill comes to with the values in the form
  // The plan's price this month with the free students chosen in the form: the price list's,
  // or this school's own (a number or a share, for its first months or always).
  function standardFor(form) {
    const saved = Number(form.getAttribute('data-standard')) || 0;
    const box = form.querySelector('[data-ap-free]');
    if (!box) return saved;
    const mode = (box.querySelector('input[name="freeStudents[mode]"]:checked') || {}).value || 'standard';
    const own = box.querySelector('[data-ap-free-own]');
    if (own) own.hidden = mode !== 'own';
    const d = (name) => Number(box.getAttribute('data-' + name)) || 0;
    const students = d('students');
    let value; let percent; let months;
    if (mode === 'own') {
      value = num(box.querySelector('[name="freeStudents[value]"]'));
      percent = (box.querySelector('[name="freeStudents[unit]"]') || {}).value === 'percent';
      months = Number((box.querySelector('[name="freeStudents[months]"]') || {}).value) || 0;
    } else {
      percent = box.getAttribute('data-list-percent') !== '';
      value = percent ? d('list-percent') : d('list-count');
      months = d('list-months');
    }
    const free = months && d('month-index') >= months ? 0 : percent ? Math.floor(students * Math.min(100, value) / 100) : value;
    const monthly = d('base') + Math.max(0, students - free) * d('rate') / Math.max(1, d('term'));
    return Math.round(monthly * 100) / 100;
  }

  function preview(form) {
    const standard = standardFor(form);
    const months = Number(form.getAttribute('data-months')) || 1;
    const cycleOff = Number(form.getAttribute('data-cycle-discount')) || 0;
    const own = form.querySelector('[name="monthlyPrice"]');
    const base = own && String(own.value).trim() ? num(own) : standard;
    const discount = Math.min(Number(form.getAttribute('data-max-discount')) || 90, Math.max(0, num(form.querySelector('[name="discountPercent"]'))));
    const plan = Math.round(base * (1 - discount / 100) * 100) / 100;
    let addons = 0;
    form.querySelectorAll('[data-ap-addon]').forEach((row) => {
      const mode = (row.querySelector('input[type=radio]:checked') || {}).value || 'standard';
      const field = row.querySelector('[data-ap-addon-price]');
      field.hidden = mode !== 'own';
      const qty = Number(row.getAttribute('data-qty')) || 0;
      const price = mode === 'free' ? 0 : mode === 'own' ? num(field.querySelector('input')) : Number(row.getAttribute('data-standard')) || 0;
      const amount = Math.round(price * qty * 100) / 100;
      const out = row.querySelector('[data-ap-addon-amount]');
      if (out) out.textContent = qty ? `${money(amount)} a month` : (row.getAttribute('data-note') || 'Not used');
      addons += amount;
    });
    const bill = plan * months * (1 - cycleOff / 100) + addons * months;
    const set = (sel, text) => { const el = form.querySelector(sel); if (el) el.textContent = text; };
    set('[data-ap-plan-monthly]', `${money(plan)} a month`);
    set('[data-ap-addons-monthly]', `${money(addons)} a month`);
    set('[data-ap-bill]', money(bill));
  }
  // The side panel fills in after this script runs: preview once its form appears.
  new MutationObserver(() => {
    restoreOpen();
    document.querySelectorAll('[data-ap-school-pricing]:not([data-ap-ready])').forEach((form) => {
      form.setAttribute('data-ap-ready', '');
      preview(form);
    });
  }).observe(document.body, { childList: true, subtree: true });
})();
