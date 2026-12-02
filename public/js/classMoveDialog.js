/* Moving a pupil to another class in the middle of a term: a small dialog asks from which day and why
   before anything is saved (feature class_placements; with it off, ask() answers {} at once and nothing
   is shown). The answer goes with the save as effectiveDate, moveReason and moveNote.

     ManagiraClassMove.ask({ names: ['Ada Lovelace'], count: 1, from: 'Grade 4', to: 'Grade 5' })
       -> Promise: null (cancelled), {} (nothing asked) or { effectiveDate, moveReason, moveNote }

   The dialog starts where the app header ends and never covers it. Names are set as text. */
(function () {
  'use strict';
  var infoPromise = null;

  function info() {
    if (!infoPromise) {
      infoPromise = fetch('/common/class-move/info', { credentials: 'same-origin', headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (r) { return r.ok ? r.json() : { on: false }; })
        .catch(function () { return { on: false }; });
    }
    return infoPromise;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // The app header may be this page's own, or the parent window's when this page is a frame in the workspace.
  function headerHeight() {
    var h = document.getElementById('top-header');
    return h ? h.offsetHeight : 0;
  }

  function ask(opts) {
    opts = opts || {};
    return info().then(function (cfg) {
      if (!cfg || !cfg.on) return {};
      return new Promise(function (resolve) {
        var previous = document.activeElement;
        var overlay = el('div', 'dlg-overlay cm-overlay');
        overlay.style.top = headerHeight() + 'px';
        var dlg = el('div', 'dlg dlg--sm cm-dialog');
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-modal', 'true');
        dlg.setAttribute('aria-labelledby', 'cmTitle');

        var head = el('div', 'dlg-head');
        var many = Number(opts.count) > 1;
        var who = many ? opts.count + ' students' : ((opts.names && opts.names[0]) || 'this student');
        var title = el('h2', 'dlg-title', 'Move ' + who);
        title.id = 'cmTitle';
        var close = el('button', 'dlg-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', 'Close');
        head.appendChild(title);
        head.appendChild(close);

        var body = el('div', 'dlg-body cm-body');
        var line = el('p', 'cm-line');
        if (opts.from && !many) {
          line.appendChild(document.createTextNode('From '));
          line.appendChild(el('strong', null, opts.from));
          line.appendChild(document.createTextNode(' to '));
        } else {
          line.appendChild(document.createTextNode('To '));
        }
        line.appendChild(el('strong', null, opts.to || 'the new class'));
        line.appendChild(document.createTextNode('.'));
        body.appendChild(line);

        var dateLabel = el('label', 'cm-field');
        dateLabel.appendChild(el('span', 'cm-label', 'Takes effect on'));
        var date = el('input');
        date.type = 'date';
        date.value = cfg.today || '';
        if (cfg.start) date.min = cfg.start;
        if (cfg.end) date.max = cfg.end;
        date.required = true;
        dateLabel.appendChild(date);
        var hint = el('span', 'cm-hint', cfg.start && cfg.end ? 'Within this term (' + cfg.start + ' to ' + cfg.end + ').' : 'Within this term.');
        dateLabel.appendChild(hint);
        body.appendChild(dateLabel);

        var reasonLabel = el('label', 'cm-field');
        reasonLabel.appendChild(el('span', 'cm-label', 'Reason'));
        var reason = el('select');
        (cfg.reasons || ['Moved class', 'Level change', 'Schedule change', 'Other']).forEach(function (r) {
          var o = el('option', null, r);
          o.value = r;
          reason.appendChild(o);
        });
        reasonLabel.appendChild(reason);
        body.appendChild(reasonLabel);

        var noteLabel = el('label', 'cm-field');
        noteLabel.appendChild(el('span', 'cm-label', 'Note (optional)'));
        var note = el('input');
        note.type = 'text';
        note.maxLength = 300;
        noteLabel.appendChild(note);
        body.appendChild(noteLabel);

        var error = el('p', 'cm-error');
        error.hidden = true;
        body.appendChild(error);

        var foot = el('div', 'dlg-foot');
        var cancel = el('button', 'cm-btn', 'Cancel');
        cancel.type = 'button';
        var ok = el('button', 'cm-btn cm-primary', 'Move');
        ok.type = 'button';
        foot.appendChild(cancel);
        foot.appendChild(ok);

        dlg.appendChild(head);
        dlg.appendChild(body);
        dlg.appendChild(foot);
        overlay.appendChild(dlg);
        document.body.appendChild(overlay);

        function done(value) {
          document.removeEventListener('keydown', onKey, true);
          overlay.remove();
          if (previous && previous.focus) { try { previous.focus(); } catch (_) { /* gone */ } }
          resolve(value);
        }
        function confirm() {
          var v = date.value;
          if (!v) { error.textContent = 'Choose the day it takes effect.'; error.hidden = false; return; }
          if ((cfg.start && v < cfg.start) || (cfg.end && v > cfg.end)) { error.textContent = 'Choose a day inside this term.'; error.hidden = false; return; }
          done({ effectiveDate: v, moveReason: reason.value, moveNote: note.value.trim() });
        }
        function onKey(e) {
          if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(null); }
          else if (e.key === 'Enter' && e.target !== cancel && e.target !== close) { e.preventDefault(); confirm(); }
        }
        document.addEventListener('keydown', onKey, true);
        close.addEventListener('click', function () { done(null); });
        cancel.addEventListener('click', function () { done(null); });
        ok.addEventListener('click', confirm);
        overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) done(null); });
        setTimeout(function () { date.focus(); }, 0);
      });
    });
  }

  window.ManagiraClassMove = { ask: ask };
})();
