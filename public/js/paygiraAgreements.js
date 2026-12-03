/* PayGira › Bills › Yearly agreements (views/account/finance.ejs, utils/paygira/agreements.js).
   The New / Edit panel (fees, sibling discount, ways to pay with a preview of the dates) and one
   agreement's panel (where each family stands, and Remind / Bring up to date / Close / Delete).
   Panels open by adding "open" (the page's own panel code does the rest). */
(function () {
  'use strict';
  var dataEl = document.getElementById('agData');
  var sheet = document.getElementById('agSheet');
  var detail = document.getElementById('agDetail');
  if (!dataEl || !sheet || !detail) return;
  var data = {};
  try { data = JSON.parse(dataEl.textContent || '{}'); } catch (_) { data = {}; }
  var form = document.getElementById('agForm');
  var fees = form.querySelector('[data-ag-fees]');
  var preview = form.querySelector('[data-ag-preview]');
  var money;
  try { var nf = new Intl.NumberFormat('en-US', { style: 'currency', currency: data.currency || 'USD' }); money = function (v) { return nf.format(Number(v) || 0); }; }
  catch (_) { money = function (v) { return (data.currency || 'USD') + ' ' + (Number(v) || 0).toFixed(2); }; }
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  // ---- dates, as utils/paygira/agreements.js works them out ----
  function addMonths(day, months) {
    var p = day.split('-').map(Number);
    var t = new Date(Date.UTC(p[0], p[1] - 1 + months, 1));
    var last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(p[2], last));
    return t.toISOString().slice(0, 10);
  }
  function schedule(plan, first, spread) {
    var count = plan === 'two' ? 2 : plan === 'four' ? 4 : plan === 'monthly' ? spread : 1;
    var step = count === 1 ? 0 : (plan === 'monthly' ? 1 : Math.max(1, Math.floor(spread / count)));
    var out = []; for (var i = 0; i < count; i++) out.push(addMonths(first, i * step));
    return out;
  }
  var short = function (d) { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };
  var LABEL = { full: 'Pay in full', two: '2 payments', four: '4 payments', monthly: 'Monthly' };

  // ---- the fee rows ----
  function feeRow(fee) {
    fee = fee || {};
    var row = document.createElement('div');
    row.className = 'fin-ag-fee';
    row.innerHTML = '<input name="fee_name" maxlength="80" placeholder="Tuition" aria-label="Fee name" value="' + esc(fee.name || '') + '">'
      + '<input name="fee_amount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" aria-label="Amount" value="' + (fee.amount != null && fee.amount !== '' ? esc(fee.amount) : '') + '">'
      + '<select name="fee_per" aria-label="Charged"><option value="student"' + (fee.per !== 'family' ? ' selected' : '') + '>Each child</option><option value="family"' + (fee.per === 'family' ? ' selected' : '') + '>Each family</option></select>'
      + '<button type="button" class="fin-ag-x" data-ag-removefee aria-label="Remove this fee">&times;</button>';
    fees.appendChild(row);
  }
  function feesNow() {
    return Array.prototype.map.call(fees.querySelectorAll('.fin-ag-fee'), function (r) {
      return { name: r.querySelector('[name="fee_name"]').value.trim(), amount: Number(r.querySelector('[name="fee_amount"]').value || 0), per: r.querySelector('[name="fee_per"]').value };
    });
  }

  function refresh() {
    var sib = form.querySelector('[data-ag-sibling]').checked;
    form.querySelector('[data-ag-sibling-box]').hidden = !sib;
    form.querySelector('[data-ag-classes]').hidden = form.querySelector('[name="class_scope"]').value !== 'some';
    var first = form.querySelector('[name="first_due"]').value;
    var spread = Number(form.querySelector('[name="spread_months"]').value) || 10;
    var plans = Array.prototype.filter.call(form.querySelectorAll('[name="plans"]'), function (i) { return i.checked; }).map(function (i) { return i.value; });
    var f = feesNow();
    var child = f.filter(function (x) { return x.per !== 'family'; }).reduce(function (s, x) { return s + x.amount; }, 0);
    var fam = f.filter(function (x) { return x.per === 'family'; }).reduce(function (s, x) { return s + x.amount; }, 0);
    var second = child;
    if (sib && Number(form.querySelector('[name="sibling_from"]').value) <= 2) {
      var v = Number(form.querySelector('[name="sibling_value"]').value || 0);
      second = form.querySelector('[name="sibling_kind"]').value === 'amount' ? Math.max(child - v, 0) : child * (1 - Math.min(v, 100) / 100);
    }
    var lines = [];
    if (child || fam) lines.push('A family with one child pays <b>' + esc(money(child + fam)) + '</b>; with two, <b>' + esc(money(child + second + fam)) + '</b>.');
    if (first && plans.length) {
      plans.forEach(function (p) {
        var d = schedule(p, first, spread);
        lines.push('<b>' + (p === 'monthly' ? d.length + ' monthly payments' : LABEL[p]) + '</b>: ' + (d.length > 4 ? short(d[0]) + ' to ' + short(d[d.length - 1]) : d.map(short).join(', ')));
      });
    } else if (!first) {
      lines.push('Choose the first due date to see when families pay.');
    }
    preview.innerHTML = lines.join('<br>');
    preview.hidden = !lines.length;
  }

  function fill(a) {
    form.reset();
    fees.textContent = '';
    form.querySelector('[name="title"]').value = a.title || '';
    if (a.school_year_id != null) form.querySelector('[name="school_year_id"]').value = String(a.school_year_id || '');
    var some = Array.isArray(a.class_ids) && a.class_ids.length;
    form.querySelector('[name="class_scope"]').value = some ? 'some' : 'all';
    form.querySelectorAll('[name="class_ids"]').forEach(function (i) { i.checked = some && a.class_ids.map(String).indexOf(i.value) !== -1; });
    (a.fees && a.fees.length ? a.fees : [{ name: 'Tuition', per: 'student' }]).forEach(feeRow);
    var sib = a.sibling;
    form.querySelector('[data-ag-sibling]').checked = Boolean(sib);
    if (sib) {
      form.querySelector('[name="sibling_from"]').value = String(sib.from || 2);
      form.querySelector('[name="sibling_value"]').value = sib.value;
      form.querySelector('[name="sibling_kind"]').value = sib.kind || 'percent';
    }
    if (a.plans) form.querySelectorAll('[name="plans"]').forEach(function (i) { i.checked = a.plans.indexOf(i.value) !== -1; });
    form.querySelector('[name="first_due"]').value = a.first_due || '';
    form.querySelector('[name="spread_months"]').value = String(a.spread_months || 10);
    form.querySelector('[name="sign_by"]').value = a.sign_by || '';
    form.querySelector('[name="note"]').value = a.note || '';
    refresh();
  }
  // What the browser sent when a save was refused (the server keeps it for one page).
  function fromDraft(d) {
    var list = function (v) { return Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]); };
    var names = list(d.fee_name), amounts = list(d.fee_amount), pers = list(d.fee_per);
    return {
      title: d.title, school_year_id: d.school_year_id, class_ids: d.class_scope === 'some' ? list(d.class_ids) : [],
      fees: names.map(function (n, i) { return { name: n, amount: amounts[i], per: pers[i] }; }),
      sibling: d.sibling_on ? { from: d.sibling_from, value: d.sibling_value, kind: d.sibling_kind } : null,
      plans: list(d.plans), first_due: d.first_due, spread_months: d.spread_months, sign_by: d.sign_by, note: d.note,
    };
  }
  function openForm(a, id) {
    fill(a || {});
    form.action = '/account/settings/finance/agreements' + (id ? '/' + id : '');
    sheet.querySelector('#agSheetTitle').textContent = id ? 'Edit ' + (a.title || 'agreement') : 'New yearly agreement';
    detail.classList.remove('open');
    sheet.classList.add('open');
  }

  // ---- one agreement ----
  function postButton(action, label, cls, confirmText) {
    return '<form method="POST" action="' + action + '"' + (confirmText ? ' data-ag-confirm="' + esc(confirmText) + '"' : '') + '><button type="submit" class="fin-btn sm ' + cls + '">' + esc(label) + '</button></form>';
  }
  function openDetail(id) {
    var a = (data.agreements || []).filter(function (x) { return String(x.agreement_id) === String(id); })[0];
    var body = detail.querySelector('[data-ag-detail-body]');
    detail.querySelector('#agDetailTitle').textContent = a ? a.title : 'Agreement';
    detail.querySelector('[data-ag-detail-hint]').textContent = a ? (a.status === 'draft' ? 'Draft: families haven’t seen it yet.' : a.status === 'closed' ? 'Closed: families who signed keep their bills.' : 'Sent to families.') : '';
    body.innerHTML = '<p class="fin-settings-line">Loading…</p>';
    sheet.classList.remove('open');
    detail.classList.add('open');
    fetch('/account/settings/finance/agreements/' + encodeURIComponent(id) + '/detail.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.success) { body.innerHTML = '<p class="fin-settings-line">' + esc((res && res.message) || 'That agreement couldn’t load.') + '</p>'; return; }
        var ag = res.agreement, fam = res.families || [];
        var signed = fam.filter(function (f) { return f.status === 'signed'; });
        var base = '/account/settings/finance/agreements/' + ag.agreement_id;
        var actions = [];
        if (ag.status === 'draft') {
          actions.push('<button type="button" class="fin-btn sm" data-ag-edit="' + ag.agreement_id + '">Edit</button>');
          actions.push(postButton(base + '/send', 'Send to families', 'primary'));
        } else if (ag.status === 'sent') {
          if (fam.length > signed.length) actions.push(postButton(base + '/remind', 'Remind families who haven’t signed', 'primary'));
          actions.push(postButton(base + '/send', 'Add new families', 'quiet'));
          actions.push(postButton(base + '/close', 'Close', 'quiet', 'Close this agreement? Families who haven’t signed won’t be able to.'));
        }
        if (!signed.length) actions.push(postButton(base + '/delete', 'Delete', 'quiet fin-ag-danger', 'Delete this agreement?'));
        var total = signed.reduce(function (s, f) { return s + Number(f.total || 0); }, 0);
        var stat = function (label, value) { return '<div class="fin-ledger-total"><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong></div>'; };
        var html = '<div class="fin-ag-stats">' + stat('Signed', signed.length + ' of ' + fam.length) + stat('Waiting', String(fam.length - signed.length)) + stat('Signed total', money(total)) + '</div>'
          + (actions.length ? '<div class="fin-ag-actions">' + actions.join('') + '</div>' : '');
        if (ag.status === 'draft') {
          html += '<p class="fin-settings-line">Nothing has gone to families yet. Send it when the fees are right; you can’t change them after.</p>';
        } else if (!fam.length) {
          html += '<p class="fin-settings-line">No families yet.</p>';
        } else {
          html += '<div class="fin-ag-find"><input type="search" data-ag-find placeholder="Find a family by a child or parent" aria-label="Find a family">'
            + '<span class="fin-ag-seg" role="group" aria-label="Show"><button type="button" data-ag-show="all" aria-pressed="true">All</button><button type="button" data-ag-show="waiting" aria-pressed="false">Waiting</button><button type="button" data-ag-show="signed" aria-pressed="false">Signed</button></span></div>'
            + '<div class="fin-table-wrap"><table class="fin-table no-global-sort"><thead><tr><th>Family</th><th class="num">Total</th><th>Status</th></tr></thead><tbody data-ag-rows></tbody></table></div>'
            + '<div data-ag-pager></div>';
        }
        body.innerHTML = html;
        if (ag.status !== 'draft' && fam.length) familyList(body, fam);
      })
      .catch(function () { body.innerHTML = '<p class="fin-settings-line">That agreement couldn’t load. Try again.</p>'; });
  }

  // The families, a page at a time (the shared page bar), with a search and Waiting / Signed.
  function familyList(body, fam) {
    var rows = body.querySelector('[data-ag-rows]');
    var find = body.querySelector('[data-ag-find]');
    var show = 'all';
    var list = fam;
    var draw = function (state) {
      rows.innerHTML = list.slice(Math.max(state.from - 1, 0), state.to).map(function (f) {
        var status = f.status === 'signed'
          ? '<span class="badge paid">Signed</span><small class="fin-autopay-sub">' + esc(f.plan) + (f.signedAt ? ' · ' + esc(new Date(f.signedAt).toLocaleDateString()) : '') + (f.signer ? ' · ' + esc(f.signer) : '') + '</small>'
          : '<span class="badge pending">Waiting</span>';
        return '<tr><td><strong>' + esc(f.children || 'Family') + '</strong><small class="fin-autopay-sub">' + esc(f.parents) + '</small></td><td class="num">' + esc(money(f.total)) + '</td><td>' + status + '</td></tr>';
      }).join('') || '<tr><td colspan="3" class="fin-settings-line">No families match.</td></tr>';
    };
    var pager = window.ManagiraPager ? window.ManagiraPager.create({ mount: body.querySelector('[data-ag-pager]'), key: 'paygira-agreement-families', total: list.length, onChange: draw }) : null;
    var apply = function () {
      var q = (find.value || '').trim().toLowerCase();
      list = fam.filter(function (f) {
        if (show !== 'all' && f.status !== show) return false;
        return !q || (f.children + ' ' + f.parents).toLowerCase().indexOf(q) !== -1;
      });
      if (pager) pager.setTotal(list.length); else draw({ from: 1, to: Math.min(list.length, 50) });
    };
    find.addEventListener('input', apply);
    body.querySelectorAll('[data-ag-show]').forEach(function (b) {
      b.addEventListener('click', function () {
        show = b.getAttribute('data-ag-show');
        body.querySelectorAll('[data-ag-show]').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        apply();
      });
    });
    if (pager) draw(pager.state); else draw({ from: 1, to: Math.min(list.length, 50) });
  }

  // ---- events ----
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('[data-ag-new]')) { openForm({ fees: [{ name: 'Tuition', per: 'student' }], plans: ['full', 'two', 'monthly'], spread_months: 10 }, null); return; }
    var edit = t.closest('[data-ag-edit]');
    if (edit) { var a = (data.agreements || []).filter(function (x) { return String(x.agreement_id) === edit.getAttribute('data-ag-edit'); })[0]; if (a) openForm(a, a.agreement_id); return; }
    var open = t.closest('[data-ag-open]');
    if (open) { openDetail(open.getAttribute('data-ag-open')); return; }
    if (t.closest('[data-ag-close]')) { sheet.classList.remove('open'); detail.classList.remove('open'); return; }
    if (t.closest('[data-ag-addfee]')) { feeRow({}); var last = fees.lastElementChild; if (last) last.querySelector('input').focus(); refresh(); return; }
    var rm = t.closest('[data-ag-removefee]');
    if (rm) { if (fees.children.length > 1) rm.closest('.fin-ag-fee').remove(); refresh(); return; }
    var send = t.closest('[data-ag-send]'), draft = t.closest('[data-ag-draft]');
    if (send || draft) form.querySelector('[name="then_send"]').value = send ? '1' : '';
  });
  // A destructive or final action asks once, in the button itself.
  document.addEventListener('submit', function (e) {
    var f = e.target.closest && e.target.closest('form[data-ag-confirm]');
    if (!f) return;
    if (f.getAttribute('data-ag-sure') === '1') return;
    e.preventDefault();
    f.setAttribute('data-ag-sure', '1');
    var b = f.querySelector('button');
    b.textContent = f.getAttribute('data-ag-confirm').replace(/\?$/, '') + '? Press again';
    setTimeout(function () { f.removeAttribute('data-ag-sure'); }, 6000);
  }, true);
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);

  if (data.draft) openForm(fromDraft(data.draft), data.draft._id || null);
  else if (data.open) openDetail(data.open);
})();
