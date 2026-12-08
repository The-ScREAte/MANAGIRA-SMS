// Form approvals (feature form_flows): what a person is asked after a form is sent, and their answer.
//   ManagiraFormFlow.open(taskId, { audience, onDone })      the pop-up: the form, who sent it, the answers, the buttons
//   ManagiraFormFlow.list(box, { audience, studentId, page }) "Waiting for you" (nothing is drawn when nothing waits)
//   ManagiraFormFlow.status(flow, { owner, people, onChange }) a form's status, trail and (for builders) stuck-step buttons
//   <div data-ff-list data-audience="parent|student|staff" data-student-id="12" [data-page]></div>   drawn on load
// audience: "staff", "parent" or "student" (it only chooses which address is asked; the server decides who the
// person is from their sign-in). Every name and answer goes in with textContent. The pop-up is the shared look
// (dialogs.css) and starts under the app header.
(function () {
  'use strict';
  // Loaded again by the page-switcher: just look at the new page.
  if (window.ManagiraFormFlow) { window.ManagiraFormFlow.boot(); return; }
  var BASE = { staff: '/common/forms/flow', parent: '/guardian/forms/flow', student: '/student/forms/flow' };
  var SRC = (document.currentScript && document.currentScript.src) || '';

  function ensureCss() {
    if (document.getElementById('ff-css')) return;
    var link = document.createElement('link');
    link.id = 'ff-css';
    link.rel = 'stylesheet';
    link.href = SRC ? SRC.replace(/\/js\/formFlow\.js/, '/css/formFlow.css') : '/css/formFlow.css';
    document.head.appendChild(link);
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(label, cls, fn) {
    var b = el('button', cls || '', label);
    b.type = 'button';
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function api(url, body) {
    return fetch(url, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok || !json.success) throw new Error(json.error || 'Something went wrong. Try again.');
        return json;
      });
    });
  }
  function ago(at) {
    if (!at) return '';
    var d = new Date(at);
    var days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days < 1) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return days + ' days ago';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function dayTime(at) { return at ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''; }
  function toast(text, error) {
    var t = el('div', 'cf-toast' + (error ? ' cf-toast--error' : ''), text);
    t.setAttribute('role', 'status');
    t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:14000;padding:10px 16px;border-radius:10px;background:' + (error ? '#991b1b' : '#0f172a') + ';color:#fff;font-size:14px;box-shadow:0 8px 24px rgba(15,23,42,.25);max-width:90vw';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3600);
  }

  // A pop-up in the shared look, under the app header.
  function dialog(title, size) {
    ensureCss();
    var overlay = el('div', 'dlg-overlay ff-dlg');
    var box = el('div', 'dlg ' + (size || 'dlg--md'));
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    var head = el('div', 'dlg-head');
    var h = el('h3', '', title);
    h.id = 'ff-title-' + Math.random().toString(36).slice(2, 7);
    h.style.margin = '0';
    box.setAttribute('aria-labelledby', h.id);
    var x = button('×', 'dlg-close', function () { close(); });
    x.setAttribute('aria-label', 'Close');
    head.appendChild(h); head.appendChild(x);
    var body = el('div', 'dlg-body');
    var foot = el('div', 'dlg-foot');
    box.appendChild(head); box.appendChild(body); box.appendChild(foot);
    overlay.appendChild(box);
    var header = document.getElementById('top-header');
    // offsetHeight is in the page's own units (wide screens are zoomed), the same measure the app's drawers use.
    var bottom = header ? Math.max(0, header.offsetHeight) : 0;
    overlay.style.top = bottom + 'px';
    overlay.style.zIndex = '13000';
    var returnTo = document.activeElement;
    function onKey(e) {
      if (e.key === 'Escape') return close();
      if (e.key !== 'Tab') return;
      // Keep Tab inside the pop-up.
      var items = Array.prototype.filter.call(box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'), function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (returnTo && returnTo.focus) { try { returnTo.focus(); } catch (_e) { /* gone */ } }
      if (api_.onClose) api_.onClose();
    }
    var api_ = { overlay: overlay, box: box, body: body, foot: foot, head: h, close: close, onClose: null };
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    return api_;
  }

  // What a person is asked and their answer.
  function open(taskId, opts) {
    opts = opts || {};
    var audience = opts.audience || 'staff';
    var url = BASE[audience] + '/task/' + encodeURIComponent(taskId);
    var d = dialog('Loading…');
    d.body.appendChild(el('p', 'ff-sub', 'Loading…'));
    d.onClose = function () { if (opts.onClose) opts.onClose(); };
    api(url + '.json').then(function (res) { draw(res); }).catch(function (err) {
      d.head.textContent = 'This can’t be opened';
      d.body.textContent = '';
      d.body.appendChild(el('p', 'ff-sub', err.message));
      d.foot.textContent = '';
      d.foot.appendChild(button('Close', '', d.close));
    });
    function draw(res) {
      var t = res.task;
      var asks = t.action === 'approve' ? 'Approve ' : t.action === 'acknowledge' ? 'Acknowledge ' : '';
      d.head.textContent = asks + res.form.name;
      d.body.textContent = '';
      var sub = el('p', 'ff-sub');
      var who = el('strong', '', res.student.name);
      sub.appendChild(document.createTextNode('For '));
      sub.appendChild(who);
      if (res.student.className) sub.appendChild(document.createTextNode(' · ' + res.student.className));
      sub.appendChild(document.createTextNode('. Sent' + (res.sentBy ? ' by ' + res.sentBy : '') + ' ' + dayTime(res.sentAt) + '.'));
      d.body.appendChild(sub);
      if (t.message) d.body.appendChild(el('div', 'ff-message', t.message));
      if (res.fields.length) {
        var dl = el('dl', 'ff-answers');
        res.fields.forEach(function (f) {
          var row = el('div');
          row.appendChild(el('dt', '', f.label));
          row.appendChild(el('dd', '', f.text));
          dl.appendChild(row);
        });
        d.body.appendChild(dl);
      } else d.body.appendChild(el('p', 'ff-empty', 'No answers were filled in.'));
      var note = null;
      var error = el('p', 'ff-error');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      if (t.waiting && t.action === 'approve') {
        var label = el('label', 'ff-label', 'Note (needed if you decline)');
        note = el('textarea', 'ff-field');
        note.maxLength = 500;
        note.id = 'ff-note';
        label.setAttribute('for', 'ff-note');
        d.body.appendChild(label); d.body.appendChild(note);
      }
      d.body.appendChild(error);
      if (res.status) d.body.appendChild(trailList(res.status, true));
      d.foot.textContent = '';
      if (!t.waiting) {
        d.body.insertBefore(el('p', 'ff-done', t.answered ? 'You answered this.' : 'This isn’t waiting for you any more.'), d.body.firstChild);
        d.foot.appendChild(button('Close', '', d.close));
        return;
      }
      function send(decision, btn) {
        error.hidden = true;
        var text = note ? note.value.trim() : '';
        if (decision === 'decline' && text.length < 3) { error.textContent = 'Add a short note so they know what to change.'; error.hidden = false; note.focus(); return; }
        Array.prototype.forEach.call(d.foot.querySelectorAll('button'), function (b) { b.disabled = true; });
        var before = btn.textContent;
        btn.textContent = 'Sending…';
        api(BASE[audience] + '/task/' + encodeURIComponent(taskId) + '/act', { decision: decision, note: text }).then(function (out) {
          d.close();
          toast(decision === 'decline' ? 'Declined. They have been told.' : decision === 'approve' ? 'Approved.' : 'Thank you. Acknowledged.');
          if (opts.onDone) opts.onDone(out);
        }).catch(function (err) {
          btn.textContent = before;
          Array.prototype.forEach.call(d.foot.querySelectorAll('button'), function (b) { b.disabled = false; });
          error.textContent = err.message;
          error.hidden = false;
        });
      }
      if (t.action === 'approve') {
        var decline = button('Decline', 'dlg-danger', function () { send('decline', decline); });
        d.foot.appendChild(decline);
        var approve = button('Approve', 'ff-primary', function () { send('approve', approve); });
        d.foot.appendChild(approve);
        setTimeout(function () { approve.focus(); }, 30);
      } else {
        var ack = button('I have read this', 'ff-primary', function () { send('acknowledge', ack); });
        d.foot.appendChild(button('Not now', '', d.close));
        d.foot.appendChild(ack);
        setTimeout(function () { ack.focus(); }, 30);
      }
    }
    return d;
  }

  // `brief`: in the pop-up only what people did (who sent it, who approved), not who was being waited for.
  var DONE = { started: 1, approved: 1, acknowledged: 1, declined: 1, completed: 1, restarted: 1, edited: 1 };
  function trailList(status, brief) {
    var ul = el('ul', 'ff-trail');
    ul.setAttribute('aria-label', 'What has happened so far');
    (status.trail || []).filter(function (e) { return !brief || DONE[e.kind]; }).forEach(function (e) {
      var li = el('li');
      li.appendChild(el('span', '', e.text));
      li.appendChild(el('span', '', dayTime(e.at)));
      ul.appendChild(li);
    });
    return ul;
  }

  // "Waiting for you": a card of rows, drawn only when something is waiting (or always, with `page`).
  function list(box, opts) {
    opts = opts || {};
    var audience = opts.audience || 'staff';
    var url = BASE[audience] + '/waiting.json' + (opts.studentId ? '?studentId=' + encodeURIComponent(opts.studentId) : '');
    return api(url).then(function (res) {
      box.textContent = '';
      var items = res.items || [];
      if (!items.length) {
        if (opts.page) { var none = el('div', 'ws-card'); none.appendChild(el('p', 'ws-empty', 'Nothing is waiting for you.')); box.appendChild(none); }
        return items;
      }
      ensureCss();
      if (opts.page) {
        // The page: one full-width table, the whole row opens the answer pop-up.
        var wrap = el('div', 'ws-table-wrap');
        var table = el('table', 'ws-table ff-table');
        table.appendChild(el('caption', 'sr-only', 'Forms waiting for you'));
        var hr = el('tr');
        ['Form', 'For', 'From', 'Waiting', 'Asked of you'].forEach(function (h) { var th = el('th', '', h); th.scope = 'col'; hr.appendChild(th); });
        hr.appendChild(Object.assign(el('th', ''), { scope: 'col' })).appendChild(el('span', 'sr-only', 'Review'));
        table.appendChild(el('thead')).appendChild(hr);
        var tb = el('tbody');
        items.forEach(function (item) {
          var tr = el('tr', 'ff-tr');
          var go = function () { open(item.taskId, { audience: audience, onDone: function () { list(box, opts); if (opts.onDone) opts.onDone(); } }); };
          tr.addEventListener('click', function (e) { if (!e.target.closest('button')) go(); });
          tr.appendChild(el('td', 'ff-td-form', item.formName));
          tr.appendChild(el('td', '', item.studentName || '—'));
          tr.appendChild(el('td', '', item.sentBy || '—'));
          tr.appendChild(el('td', 'ff-nowrap', ago(item.since)));
          tr.appendChild(el('td', 'ff-nowrap', item.action === 'acknowledge' ? 'Acknowledge' : 'Approve'));
          var act = el('td', 'ff-act');
          var b = button('Review', 'ff-btn', go);
          b.setAttribute('aria-label', 'Review ' + item.formName + (item.studentName ? ' for ' + item.studentName : ''));
          act.appendChild(b);
          tr.appendChild(act);
          tb.appendChild(tr);
        });
        table.appendChild(tb);
        wrap.appendChild(table);
        box.appendChild(wrap);
        return items;
      }
      var ul = el('ul', 'ff-list');
      ul.appendChild(el('li', 'ff-list__title', opts.title || 'Waiting for you'));
      items.forEach(function (item) {
        var li = el('li', 'ff-row');
        var main = el('div', 'ff-row__main');
        main.appendChild(el('strong', '', (item.action === 'acknowledge' ? 'Acknowledge ' : 'Approve ') + item.formName));
        main.appendChild(el('span', '', 'For ' + item.studentName + (item.sentBy ? ' · from ' + item.sentBy : '') + ' · ' + ago(item.since)));
        li.appendChild(main);
        li.appendChild(button('Review', 'ff-btn', function () { open(item.taskId, { audience: audience, onDone: function () { list(box, opts); if (opts.onDone) opts.onDone(); } }); }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      return items;
    }).catch(function () { /* the list is a convenience: the bell and email still reach them */ });
  }

  // A form's status line and trail. For builders, the buttons that move a stuck step.
  function status(flow, opts) {
    opts = opts || {};
    ensureCss();
    var wrap = el('div', 'ff-status-wrap');
    var line = el('div', 'ff-status');
    line.appendChild(el('span', 'ff-pill ff-pill--' + (flow.tone || 'off'), flow.label));
    if (flow.status === 'running' && flow.steps) line.appendChild(el('span', '', 'Step ' + flow.step + ' of ' + flow.steps));
    if (flow.note) line.appendChild(el('span', '', '“' + flow.note + '”'));
    wrap.appendChild(line);
    if (flow.trail && flow.trail.length) {
      var more = el('details', 'ff-more');
      more.appendChild(el('summary', '', 'What has happened'));
      more.appendChild(trailList(flow));
      wrap.appendChild(more);
    }
    if (opts.owner) {
      var bar = el('div', 'ff-owner');
      if (flow.status === 'running') {
        if (flow.canAnswerStep && flow.canAnswerStep !== 'tell') bar.appendChild(button('Ask someone else', 'ff-btn', function () { ownerDialog('reassign', flow, opts); }));
        bar.appendChild(button('Skip this step', 'ff-btn', function () { ownerDialog('skip', flow, opts); }));
      }
      bar.appendChild(button('Start over', 'ff-btn', function () { ownerDialog('start-over', flow, opts); }));
      wrap.appendChild(bar);
    }
    return wrap;
  }

  function ownerDialog(action, flow, opts) {
    var titles = { reassign: 'Ask someone else', skip: 'Skip this step', 'start-over': 'Start over' };
    var d = dialog(titles[action], 'dlg--sm');
    var intro = { reassign: 'The person waited for no longer needs to answer. Choose who is asked instead.', skip: 'The step is marked as skipped and the next one begins.', 'start-over': 'Everything begins again from the first step.' }[action];
    d.body.appendChild(el('p', 'ff-sub', intro));
    var select = null;
    if (action === 'reassign') {
      d.body.appendChild(Object.assign(el('label', 'ff-label', 'Who'), { htmlFor: 'ff-who' }));
      select = el('select', 'ff-field');
      select.id = 'ff-who';
      (opts.people || []).forEach(function (p) { var o = el('option', '', p.name); o.value = p.id; select.appendChild(o); });
      d.body.appendChild(select);
    }
    var label = el('label', 'ff-label', action === 'start-over' ? 'Why (optional)' : 'Why');
    label.setAttribute('for', 'ff-why');
    label.style.marginTop = '12px';
    var why = el('textarea', 'ff-field');
    why.id = 'ff-why';
    why.maxLength = 400;
    d.body.appendChild(label); d.body.appendChild(why);
    var error = el('p', 'ff-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    d.body.appendChild(error);
    d.foot.appendChild(button('Cancel', '', d.close));
    var go = button(titles[action], 'ff-primary', function () {
      if (action !== 'start-over' && why.value.trim().length < 3) { error.textContent = 'Say why, so the trail explains it.'; error.hidden = false; return; }
      go.disabled = true;
      api('/common/custom-forms/flow/' + flow.runId + '/' + action, { reason: why.value.trim(), userId: select ? Number(select.value) : undefined }).then(function (out) {
        d.close();
        toast('Done.');
        if (opts.onChange) opts.onChange(out.summary);
      }).catch(function (err) { go.disabled = false; error.textContent = err.message; error.hidden = false; });
    });
    d.foot.appendChild(go);
    setTimeout(function () { (select || why).focus(); }, 30);
  }

  function boot() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-ff-list]'), function (box) {
      if (box.__ff) return;
      box.__ff = true;
      var audience = box.getAttribute('data-audience') || 'staff';
      list(box, { audience: audience, studentId: box.getAttribute('data-student-id') || '', page: box.hasAttribute('data-page') });
    });
    // A link from the bell, an email or Requests names the task to open (?flow= on the family's pages, ?open= for staff).
    var params = new URLSearchParams(location.search);
    var wanted = params.get('flow') || params.get('open');
    var holder = document.querySelector('[data-ff-list]');
    if (wanted && /^\d+$/.test(wanted) && holder && window.__ffOpened !== wanted + location.pathname) {
      window.__ffOpened = wanted + location.pathname;
      var cleaned = new URL(location.href);
      cleaned.searchParams.delete('flow');
      cleaned.searchParams.delete('open');
      var box = holder;
      open(wanted, {
        audience: holder.getAttribute('data-audience') || 'staff',
        onClose: function () { try { history.replaceState(null, '', cleaned.pathname + cleaned.search + cleaned.hash); } catch (_e) { /* fine */ } },
        onDone: function () { list(box, { audience: box.getAttribute('data-audience') || 'staff', studentId: box.getAttribute('data-student-id') || '', page: box.hasAttribute('data-page') }); }
      });
    }
  }
  window.ManagiraFormFlow = { open: open, list: list, status: status, boot: boot };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
