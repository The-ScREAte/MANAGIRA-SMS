/* New assessment form (views/common/createTest.ejs), two small helpers that work with or without the simpler form:
     - Weight starts at the weight the school itself used last for the category (sent by the server as
       #ctWeightDefaults, only for categories the school has used) and stays empty when it has none: no number is ever
       made up. Changing the category changes the weight only until the teacher types their own. An empty weight is
       refused with a plain message and the field focused (opening More options when it is in there).
     - A test for several classes says how many classes and subjects it goes to ("Editing it later edits it everywhere"),
       and a test for every class asks once before it is saved. Nothing here blocks a deliberate whole-school test.
   Names are never put in as HTML. */
(function () {
  'use strict';
  if (window.__newTestDefaults) return;
  window.__newTestDefaults = true;

  var defaults = {};
  try {
    var data = JSON.parse(document.getElementById('ctWeightDefaults').textContent);
    if (data && typeof data === 'object') defaults = data;
  } catch (e) { /* no earlier weights: the box stays empty */ }

  var scopeOn = false;
  try { scopeOn = document.getElementById('ctWeightDefaults').dataset.scope === '1'; } catch (e) { scopeOn = false; }

  function cardOf(node) { return node && node.closest ? node.closest('.test-form') : null; }

  /* ---- Weight follows the category until the teacher types a weight ---- */
  document.addEventListener('input', function (event) {
    var t = event.target;
    if (t && t.matches && t.matches('input[name="testWeight[]"]')) t.dataset.touched = '1';
  }, true);
  document.addEventListener('change', function (event) {
    var t = event.target;
    if (!t || !t.matches || !t.matches('select[name="category[]"]')) return;
    var card = cardOf(t);
    var weight = card && card.querySelector('input[name="testWeight[]"]');
    if (!weight || weight.dataset.touched === '1') return;
    var next = defaults[t.value];
    weight.value = next !== undefined ? String(next) : '';
  });

  /* ---- A missing weight says so, and the field is where the teacher lands ---- */
  document.addEventListener('invalid', function (event) {
    var t = event.target;
    if (!t || !t.matches || !t.matches('input[name="testWeight[]"]')) return;
    if (t.validity && t.validity.valueMissing) t.setCustomValidity('Enter a weight.');
    var more = t.closest ? t.closest('details') : null;
    if (more && !more.open) more.open = true;
    setTimeout(function () { try { t.focus(); } catch (e) { /* optional */ } }, 0);
  }, true);
  document.addEventListener('input', function (event) {
    var t = event.target;
    if (t && t.matches && t.matches('input[name="testWeight[]"]')) t.setCustomValidity('');
  }, true);

  /* ---- How many classes and subjects a test goes to ---- */
  function counts(card) {
    var classBoxes = card.querySelectorAll('input[name^="classes-"]');
    var classes = 0;
    Array.prototype.forEach.call(classBoxes, function (b) { if (b.checked) classes += 1; });
    var subjects = card.querySelectorAll('input[name^="subjects-"]:checked').length;
    return { classes: classes, total: classBoxes.length, subjects: subjects, all: classBoxes.length > 1 && classes === classBoxes.length };
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function sentence(c) {
    return 'This test will be added to ' + plural(c.classes, 'class', 'classes') + ' and ' + plural(c.subjects, 'subject', 'subjects') + '. Editing it later edits it everywhere.';
  }
  function noteFor(card) {
    var note = card.querySelector('.ct-scope-note');
    if (note) return note;
    note = document.createElement('p');
    note.className = 'ct-scope-note';
    note.setAttribute('role', 'status');
    note.setAttribute('aria-live', 'polite');
    note.hidden = true;
    note.style.cssText = 'margin:8px 0 0;padding:9px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;color:#78350f;font-size:.85rem;line-height:1.45';
    var anchor = card.querySelector('.nt-picker') || card.querySelector('.collapsible-content');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(note, anchor.nextSibling);
    else card.appendChild(note);
    return note;
  }
  function refresh() {
    if (!scopeOn) return;
    Array.prototype.forEach.call(document.querySelectorAll('#test-forms .test-form'), function (card) {
      var c = counts(card);
      var note = noteFor(card);
      var show = c.classes > 1;
      note.hidden = !show;
      if (show) note.textContent = (c.all ? 'Every class is chosen. ' : '') + sentence(c);
    });
  }
  var timer = null;
  function soon() { clearTimeout(timer); timer = setTimeout(refresh, 0); }
  document.addEventListener('change', function (event) { if (cardOf(event.target)) soon(); }, true);
  document.addEventListener('click', function (event) { if (cardOf(event.target)) soon(); }, true);
  var list = document.getElementById('test-forms');
  if (list && window.MutationObserver) new MutationObserver(soon).observe(list, { childList: true });
  refresh();

  /* ---- A test for every class asks once before it is saved ---- */
  // The answer is kept for this choice of classes and subjects, so another step that sends the form again
  // (the name checks) never asks twice; choosing differently asks again.
  var approvedFor = '';
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!scopeOn || !form || form.id !== 'addTestForm') return;
    var whole = null;
    var signature = '';
    Array.prototype.forEach.call(document.querySelectorAll('#test-forms .test-form'), function (card) {
      var c = counts(card);
      if (c.all && c.subjects > 0) {
        if (!whole) whole = c;
        signature += c.classes + '/' + c.subjects + ';';
      }
    });
    if (!whole || signature === approvedFor || typeof window.appConfirm !== 'function') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.appConfirm('Add this test to every class?\n\n' + sentence(whole), { ok: 'Add to every class', cancel: 'Go back' }).then(function (yes) {
      if (!yes) return;
      approvedFor = signature;
      if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    });
  }, true);
})();
