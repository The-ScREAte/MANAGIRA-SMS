/* A test shared by several classes or subjects: before it is edited, locked or deleted the server asks for a
   confirmation (feature shared_test_warning, utils/sharedAssessments.js). This sends the request and, when the
   server answers that the test is shared, shows one dialog and sends it again with the person's choice.

     ManagiraSharedTest.send('/common/deleteAssessment', { groupId }, { verb: 'delete' })
       -> Promise<{ response, result, cancelled, choice }>   (cancelled: the person chose Cancel; choice: 'all' | 'class' | 'mine' | null)

   The server decides again every time, so nothing here is trusted. Names are set as text. The dialog starts
   where the app header ends and never covers it. */
(function () {
  'use strict';
  if (window.ManagiraSharedTest) return;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function headerHeight() {
    var h = document.getElementById('top-header');
    return h ? h.offsetHeight : 0;
  }
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };

  var WORDS = {
    edit: { title: 'This test is shared', effect: 'Your change will update all of them.', all: 'Change all', tone: 'warn' },
    lock: { title: 'This test is shared', effect: 'This change will update all of them.', all: 'Change all', tone: 'warn' },
    'delete': { title: 'This test is shared', effect: 'Deleting it will remove it from all of them.', all: 'Delete all', tone: 'danger' }
  };

  function ask(shared, verb) {
    var words = WORDS[verb] || WORDS.edit;
    return new Promise(function (resolve) {
      var previous = document.activeElement;
      var overlay = el('div', 'dlg-overlay st-overlay');
      overlay.style.top = headerHeight() + 'px';
      var dlg = el('div', 'dlg dlg--md st-dialog');
      dlg.setAttribute('data-tone', words.tone);
      dlg.setAttribute('role', 'alertdialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-labelledby', 'stTitle');

      var head = el('div', 'dlg-head');
      var title = el('h2', 'dlg-title', words.title);
      title.id = 'stTitle';
      var close = el('button', 'dlg-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close');
      head.appendChild(title);
      head.appendChild(close);

      var body = el('div', 'dlg-body st-body');
      body.appendChild(el('p', 'st-lead', shared.sentence + ' ' + words.effect));

      var own = Boolean(shared.own);
      var classes = shared.allClasses || [];
      if (own) {
        body.appendChild(el('p', 'st-note', plural(shared.outside, 'part of it is', 'parts of it are') + ' not yours, so only the classes and subjects you teach will change.'));
      }
      if (classes.length) {
        body.appendChild(el('p', 'st-label', own ? 'Your classes' : 'Classes'));
        var chips = el('ul', 'st-chips');
        (shared.classes || []).forEach(function (c) { chips.appendChild(el('li', null, c.name)); });
        if (shared.moreClasses > 0) chips.appendChild(el('li', 'st-more', 'and ' + shared.moreClasses + ' more'));
        body.appendChild(chips);
      }

      var pick = null;
      if (!own && classes.length > 1) {
        var field = el('label', 'st-field');
        field.appendChild(el('span', 'st-label', 'Or change only one class'));
        pick = el('select');
        var none = el('option', null, 'Choose a class');
        none.value = '';
        pick.appendChild(none);
        classes.forEach(function (c) { var o = el('option', null, c.name); o.value = String(c.id); pick.appendChild(o); });
        field.appendChild(pick);
        body.appendChild(field);
      }
      var error = el('p', 'st-error');
      error.hidden = true;
      body.appendChild(error);

      var foot = el('div', 'dlg-foot st-foot');
      var cancel = el('button', 'st-btn', 'Cancel');
      cancel.type = 'button';
      foot.appendChild(cancel);
      var only = null;
      if (pick) {
        only = el('button', 'st-btn', 'Only this class');
        only.type = 'button';
        foot.appendChild(only);
      }
      var primary;
      if (own) {
        primary = el('button', 'st-btn st-primary', 'Only my ' + plural(shared.mineClassCount, 'class', 'classes'));
      } else {
        primary = el('button', 'st-btn st-primary', words.all + ' ' + shared.classCount + (shared.classCount === 1 ? ' class' : ' classes'));
      }
      primary.type = 'button';
      foot.appendChild(primary);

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
      function onKey(e) {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(null); }
      }
      document.addEventListener('keydown', onKey, true);
      close.addEventListener('click', function () { done(null); });
      cancel.addEventListener('click', function () { done(null); });
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) done(null); });
      if (only) {
        only.addEventListener('click', function () {
          if (!pick.value) { error.textContent = 'Choose the class first.'; error.hidden = false; pick.focus(); return; }
          done({ sharedScope: 'class', onlyClassId: pick.value, _choice: 'class' });
        });
      }
      primary.addEventListener('click', function () {
        done(own ? { sharedScope: 'mine', _choice: 'mine' } : { sharedScope: 'all', confirmShared: true, sharedCount: shared.pairCount, _choice: 'all' });
      });
      primary.focus();
    });
  }

  async function send(url, payload, opts) {
    opts = opts || {};
    var extra = {};
    var choice = null;
    for (var round = 0; round < 3; round += 1) {
      var body = Object.assign({}, payload, extra);
      delete body._choice;
      var response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(body)
      });
      var result = await response.json().catch(function () { return {}; });
      var asks = (response.status === 409 && result.code === 'SHARED_CONFIRM_REQUIRED') || (response.status === 403 && result.code === 'SHARED_OUTSIDE_SCOPE' && result.shared && result.shared.own);
      if (!asks || !result.shared) return { response: response, result: result, cancelled: false, choice: choice };
      var answer = await ask(result.shared, opts.verb || 'edit');
      if (!answer) return { response: response, result: result, cancelled: true, choice: null };
      choice = answer._choice;
      extra = answer;
    }
    return { response: response, result: result, cancelled: false, choice: choice };
  }

  window.ManagiraSharedTest = { send: send, ask: ask };
})();
