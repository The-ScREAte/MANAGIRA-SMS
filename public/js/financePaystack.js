// Finance › Settings › Paystack accounts (views/account/finance/_paystack.ejs): Add / Edit in a side
// panel; Make primary and Remove on the row. Same routes as Billing & Plan used:
// POST /account/add-paystack-subaccount, PUT /account/paystack, GET|DELETE /account/paystack/:id,
// POST /account/paystack/set-primary, GET /account/paystack-banks.
(function () {
  if (window.__financePaystack) return;
  window.__financePaystack = true;
  var root = document.getElementById('fsetPaystack');
  if (!root) return;
  // The Main switch on an account: it becomes where Paystack pays out (only one is main).
  document.addEventListener('change', function (e) {
    var m = e.target.closest && e.target.closest('[data-ps-main]');
    if (!m || !m.checked) return;
    m.disabled = true;
    send('POST', '/account/paystack/set-primary', { id: m.getAttribute('data-ps-main'), account_type: m.getAttribute('data-ps-type') }).then(function (d) {
      if (d && d.success) { window.FS.toast('Main account changed.'); setTimeout(function () { location.reload(); }, 500); }
      else { m.checked = false; m.disabled = false; window.FS.toast((d && d.message) || 'That didn’t save.', false); }
    });
  });
  var type = 'mobile_money', banksLoaded = false;
  function $(id) { return document.getElementById(id); }
  function say(t) { var e = $('fpsErr'); e.textContent = t || ''; e.hidden = !t; }
  function send(method, url, body) {
    return fetch(url, { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return { success: r.ok }; }); })
      .catch(function () { return { success: false, message: 'That didn’t go through. Check your connection.' }; });
  }
  function setType(t) {
    type = t;
    document.querySelectorAll('#fpsType [data-type]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-type') === t)); });
    document.querySelectorAll('#fpsForm [data-fps]').forEach(function (box) { box.hidden = box.getAttribute('data-fps') !== t; });
    if (t === 'bank') loadBanks();
  }
  var COUNTRY = { GH: 'ghana', NG: 'nigeria', KE: 'kenya', ZA: 'south africa', CI: "cote d'ivoire", EG: 'egypt' };
  function loadBanks() {
    if (banksLoaded) return Promise.resolve();
    banksLoaded = true;
    var c = String(root.getAttribute('data-country') || '').toUpperCase();
    var name = COUNTRY[c] || COUNTRY[{ GHANA: 'GH', NIGERIA: 'NG', KENYA: 'KE', 'SOUTH AFRICA': 'ZA' }[c]] || 'ghana';
    return fetch('/account/paystack-banks?country=' + encodeURIComponent(name), { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) {
      var banks = (d && d.banks) || [];
      if (!banks.length) throw new Error('none');
      var sel = $('fpsBank');
      sel.innerHTML = '<option value="">Choose…</option>' + banks.map(function (b) { return '<option value="' + window.FS.esc(b.name) + '" data-code="' + window.FS.esc(b.code) + '">' + window.FS.esc(b.name) + '</option>'; }).join('');
    }).catch(function () { $('fpsBank').hidden = true; $('fpsBankName').hidden = false; });
  }
  function open(account) {
    say(''); $('fpsForm').reset(); $('fpsId').value = '';
    $('fpsTitle').textContent = account ? 'Edit Paystack account' : 'Add a Paystack account';
    setType(account ? account.account_type : 'mobile_money');
    if (account) {
      $('fpsId').value = account.id;
      $('fpsBusiness').value = account.business_name || '';
      $('fpsHolder').value = account.account_holder_name || '';
      $('fpsProvider').value = account.momo_provider || '';
      $('fpsMomo').value = account.momo_number || '';
      $('fpsNumber').value = account.account_number || '';
      loadBanks().then(function () { $('fpsBank').value = account.bank_name || ''; $('fpsBankName').value = account.bank_name || ''; });
    }
    window.FS.open('fpsPanel');
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-type]');
    if (t && t.closest('#fpsType')) { setType(t.getAttribute('data-type')); return; }
    if (e.target.closest && e.target.closest('[data-ps-open]')) { window.FS.open('fpsListPanel'); return; }
    if (e.target.closest && e.target.closest('[data-ps-add]')) { open(null); return; }
    if (!e.target.closest || !e.target.closest('#payout-card, #fsetPaystack')) return;
    var ed = e.target.closest('[data-ps-edit]');
    if (ed) {
      ed.disabled = true;
      send('GET', '/account/paystack/' + encodeURIComponent(ed.getAttribute('data-ps-edit'))).then(function (d) {
        ed.disabled = false;
        var a = d && (d.account || d.subaccount || d.data || (d.id ? d : null));
        if (a) open(a); else window.FS.toast((d && d.message) || 'That account couldn’t load.', false);
      });
      return;
    }
    var pr = e.target.closest('[data-ps-primary]');
    if (pr) {
      pr.disabled = true;
      send('POST', '/account/paystack/set-primary', { id: pr.getAttribute('data-ps-primary'), account_type: pr.getAttribute('data-ps-type') }).then(function (d) {
        if (d && d.success) { window.FS.toast('Primary account changed.'); setTimeout(function () { location.reload(); }, 500); }
        else { pr.disabled = false; window.FS.toast((d && d.message) || 'That didn’t save.', false); }
      });
      return;
    }
    var rm = e.target.closest('[data-ps-remove]');
    if (rm) {
      if (!rm.classList.contains('is-sure')) { rm.classList.add('is-sure'); rm.textContent = 'Remove?'; return; }
      rm.disabled = true;
      send('DELETE', '/account/paystack/' + encodeURIComponent(rm.getAttribute('data-ps-remove'))).then(function (d) {
        if (d && d.success) { window.FS.toast('Account removed.'); setTimeout(function () { location.reload(); }, 500); }
        else { rm.disabled = false; window.FS.toast((d && d.message) || 'That account wasn’t removed.', false); }
      });
    }
  });

  // Save is a plain button, and the form never submits itself (Enter included): it would load the page.
  $('fpsForm').addEventListener('submit', function (e) { e.preventDefault(); save(); });
  $('fpsSave').addEventListener('click', function () { save(); });
  function save() {
    var id = $('fpsId').value;
    var body = { id: id || undefined, account_type: type, business_name: $('fpsBusiness').value.trim(), account_holder_name: $('fpsHolder').value.trim() };
    if (!body.business_name) return say('Enter the school or business name.');
    if (type === 'mobile_money') {
      body.momo_provider = $('fpsProvider').value; body.momo_number = $('fpsMomo').value.trim();
      if (!body.momo_provider || !body.momo_number) return say('Choose the provider and enter the wallet number.');
    } else {
      var sel = $('fpsBank'), opt = sel.options[sel.selectedIndex];
      body.bank_name = sel.hidden ? $('fpsBankName').value.trim() : (opt ? opt.value : '');
      body.bank_code = sel.hidden ? body.bank_name : (opt ? opt.getAttribute('data-code') || '' : '');
      body.account_number = $('fpsNumber').value.trim();
      if (!body.bank_name || !body.account_number) return say('Choose the bank and enter the account number.');
    }
    var save = $('fpsSave'); save.disabled = true; save.textContent = 'Saving…'; say('');
    send(id ? 'PUT' : 'POST', id ? '/account/paystack' : '/account/add-paystack-subaccount', body).then(function (d) {
      save.disabled = false; save.textContent = 'Save';
      if (d && d.success) { window.FS.toast('Account saved.'); setTimeout(function () { location.reload(); }, 500); }
      else say((d && d.message) || 'That account wasn’t saved.');
    });
  }
})();
