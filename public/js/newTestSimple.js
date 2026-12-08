/* Add new test, simple (feature simple_new_test): this tidies each test card of views/common/createTest.ejs without
   changing a field name or the page's own checks, so the form that is saved is the one it always was.
     - Out of is the one number; the stored "Scaled out of" follows it (the field stays in the form, out of sight).
     - Weight, Category and the rarely used dates go under More options; Name, Out of and the due date stay up.
     - Dates are a calendar button with a day, and an optional time, instead of date-and-time spinners.
     - Classes are chips with a search, and the subjects of the chosen classes are chips too (by name).
   Names that come from the school are set as text. */
(function () {
  'use strict';
  if (window.__newTestSimple) return;
  window.__newTestSimple = true;
  document.documentElement.classList.add('nt-simple');

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  var CAL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';

  function groupOf(card, selector) { var node = card.querySelector(selector); return node ? node.closest('.form-group') : null; }

  /* ---- Out of is the one number: the scale follows it ---- */
  function bindScale(card) {
    var out = card.querySelector('input[name="maxScore[]"]');
    var scale = card.querySelector('input[name="scaleBase[]"]');
    if (!out || !scale) return;
    function follow() {
      var n = Math.round(Number(out.value));
      scale.value = Number.isFinite(n) && n >= 1 ? String(n) : '100';
    }
    out.addEventListener('input', follow);
    out.addEventListener('change', follow);
    card.__ntScale = follow;
    follow();
    var group = groupOf(card, 'input[name="scaleBase[]"]');
    if (group) group.classList.add('nt-gone');
    out.placeholder = 'e.g. 20';
  }

  /* ---- A day and, if wanted, a time ---- */
  function dayText(value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    if (!m) return '';
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }
  function dateField(input, label, endOfDay) {
    var group = input.closest('.form-group');
    if (!group || group.dataset.ntDate) return;
    group.dataset.ntDate = '1';
    var initial = String(input.value || '');
    input.type = 'hidden'; // keeps its name: the page reads the value from it as before

    var wrap = el('div', 'nt-date');
    var row = el('div', 'nt-date__row');
    var button = el('button', 'nt-date__btn');
    button.type = 'button';
    button.setAttribute('aria-label', label + ': choose a day');
    var icon = el('span', 'nt-date__icon');
    icon.innerHTML = CAL;
    var text = el('span', 'nt-date__text', 'Choose a day');
    button.appendChild(icon);
    button.appendChild(text);
    var native = el('input', 'nt-date__native');
    native.type = 'date';
    native.tabIndex = -1;
    native.setAttribute('aria-hidden', 'true');
    var clear = el('button', 'nt-date__clear', '×');
    clear.type = 'button';
    clear.setAttribute('aria-label', 'Clear ' + label.toLowerCase());
    clear.hidden = true;
    row.appendChild(button);
    row.appendChild(native);
    row.appendChild(clear);

    var timeRow = el('div', 'nt-date__timeRow');
    timeRow.hidden = true;
    var addTime = el('button', 'nt-date__link', 'Add a time');
    addTime.type = 'button';
    var time = el('input', 'nt-date__time');
    time.type = 'time';
    time.setAttribute('aria-label', label + ' time');
    time.hidden = true;
    var noTime = el('button', 'nt-date__link', 'No time');
    noTime.type = 'button';
    noTime.hidden = true;
    timeRow.appendChild(addTime);
    timeRow.appendChild(time);
    timeRow.appendChild(noTime);

    wrap.appendChild(row);
    wrap.appendChild(timeRow);
    group.appendChild(wrap);

    function sync() {
      var day = native.value;
      var at = time.hidden || !time.value ? (endOfDay ? '23:59' : '00:00') : time.value;
      input.value = day ? day + 'T' + at : '';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      text.textContent = day ? dayText(day) : 'Choose a day';
      button.classList.toggle('is-set', Boolean(day));
      clear.hidden = !day;
      timeRow.hidden = !day;
    }
    function showTime(on) {
      time.hidden = !on;
      noTime.hidden = !on;
      addTime.hidden = on;
      if (!on) time.value = '';
      sync();
    }
    button.addEventListener('click', function () {
      try { native.showPicker(); } catch (e) { native.tabIndex = 0; native.classList.add('is-open'); native.focus(); }
    });
    native.addEventListener('change', sync);
    native.addEventListener('blur', function () { native.classList.remove('is-open'); });
    time.addEventListener('input', sync);
    addTime.addEventListener('click', function () { showTime(true); time.focus(); });
    noTime.addEventListener('click', function () { showTime(false); });
    clear.addEventListener('click', function () { native.value = ''; showTime(false); });

    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(initial);
    if (m) {
      native.value = m[1];
      var isDefault = m[2] === (endOfDay ? '23:59' : '00:00');
      if (!isDefault) { time.value = m[2]; showTime(true); } else sync();
    } else sync();
  }

  /* ---- Weight, category and the rest under More options ---- */
  function arrange(card) {
    var grid = card.querySelector(':scope > .form-grid');
    var details = card.querySelector('details.ct-more');
    var inner = details ? details.querySelector('.form-grid') : null;
    if (!grid) return;
    if (!inner) {
      details = el('details', 'ct-more');
      details.appendChild(el('summary', null, 'More options'));
      inner = el('div', 'form-grid');
      details.appendChild(inner);
      grid.parentNode.insertBefore(details, grid.nextSibling);
    }
    ['input[name="testWeight[]"]', 'select[name="category[]"]', 'input[name^="lateUntil"]'].forEach(function (selector) {
      var group = groupOf(card, selector);
      if (group && group.parentNode !== inner) inner.insertBefore(group, inner.firstChild);
    });
    // Entry from sits with the other dates; the due date stays up with Out of.
    var due = groupOf(card, 'input[name^="editWindowEnd"]');
    if (due && due.parentNode !== grid) grid.appendChild(due);
  }

  /* ---- Classes and subjects as chips ---- */
  function picker(card) {
    var list = card.querySelector('.collapsible-content');
    if (!list || list.dataset.ntPicker) return;
    list.dataset.ntPicker = '1';
    var oldTools = card.querySelector('.ct-pick-tools');
    var heading = card.querySelector('.section-divider');
    var rows = Array.prototype.slice.call(list.querySelectorAll('.class-container > .class-checkbox'));
    var classes = rows.map(function (row) {
      var box = row.querySelector('input[type=checkbox]');
      var name = (row.textContent || '').replace(/\s+/g, ' ').trim();
      var sub = row.nextElementSibling && row.nextElementSibling.classList.contains('subject-container') ? row.nextElementSibling : null;
      var subjects = sub ? Array.prototype.slice.call(sub.querySelectorAll('input[type=checkbox]')).map(function (b) {
        var label = b.parentNode.querySelector('label');
        return { box: b, name: label ? label.textContent.replace(/\s+/g, ' ').trim() : '' };
      }) : [];
      return { box: box, name: name, subjects: subjects, chip: null };
    }).filter(function (c) { return c.box; });

    var wrap = el('div', 'nt-picker');
    var tools = el('div', 'nt-picker__tools');
    var search = el('input');
    search.type = 'search';
    search.placeholder = 'Search classes';
    search.setAttribute('aria-label', 'Search classes');
    search.autocomplete = 'off';
    var count = el('span', 'nt-picker__count');
    count.setAttribute('aria-live', 'polite');
    tools.appendChild(search);
    if (classes.length > 3) {
      var all = el('button', 'nt-link', 'Select all shown');
      all.type = 'button';
      tools.appendChild(all);
    }
    tools.appendChild(count);
    var chips = el('div', 'nt-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Classes');
    var subjectBox = el('div', 'nt-subjects');
    subjectBox.hidden = true;
    var empty = el('p', 'nt-empty');
    empty.hidden = true;
    wrap.appendChild(tools);
    wrap.appendChild(chips);
    wrap.appendChild(subjectBox);
    wrap.appendChild(empty);
    if (oldTools) oldTools.classList.add('nt-gone');
    list.classList.add('nt-gone');
    var btn = card.querySelector('.collapsible-btn');
    if (btn) btn.classList.add('nt-gone');
    list.parentNode.insertBefore(wrap, list);
    if (heading) heading.textContent = 'Classes';

    function setBox(box, on) {
      if (box.checked === on) return;
      box.checked = on;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function chosen() { return classes.filter(function (c) { return c.box.checked; }); }
    function subjectNames() {
      var seen = {};
      var names = [];
      chosen().forEach(function (c) { c.subjects.forEach(function (s) { if (s.name && !seen[s.name]) { seen[s.name] = 1; names.push(s.name); } }); });
      return names;
    }
    function state(name) {
      var on = 0;
      var total = 0;
      chosen().forEach(function (c) { c.subjects.forEach(function (s) { if (s.name === name) { total += 1; if (s.box.checked) on += 1; } }); });
      return total && on === total ? 'all' : on ? 'some' : 'none';
    }
    function draw() {
      classes.forEach(function (c) {
        c.chip.setAttribute('aria-pressed', c.box.checked ? 'true' : 'false');
        c.chip.classList.toggle('is-on', c.box.checked);
      });
      var picked = chosen();
      var names = subjectNames();
      // One subject among the chosen classes: nothing to decide.
      if (picked.length && names.length === 1 && state(names[0]) === 'none') {
        picked.forEach(function (c) { c.subjects.forEach(function (s) { setBox(s.box, true); }); });
      }
      subjectBox.textContent = '';
      subjectBox.hidden = !picked.length;
      if (picked.length) {
        subjectBox.appendChild(el('p', 'nt-label', 'Subjects'));
        if (!names.length) {
          subjectBox.appendChild(el('p', 'nt-empty', 'These classes have no subjects yet.'));
        } else {
          var row = el('div', 'nt-chips');
          row.setAttribute('role', 'group');
          row.setAttribute('aria-label', 'Subjects');
          names.forEach(function (name) {
            var s = state(name);
            var chip = el('button', 'nt-chip' + (s === 'all' ? ' is-on' : s === 'some' ? ' is-some' : ''), name);
            chip.type = 'button';
            chip.setAttribute('aria-pressed', s === 'all' ? 'true' : s === 'some' ? 'mixed' : 'false');
            chip.addEventListener('click', function () {
              var turnOn = state(name) !== 'all';
              chosen().forEach(function (c) { c.subjects.forEach(function (x) { if (x.name === name) setBox(x.box, turnOn); }); });
              draw();
            });
            row.appendChild(chip);
          });
          subjectBox.appendChild(row);
        }
      }
      var subjectCount = card.querySelectorAll('.subject-container input[type=checkbox]:checked').length;
      count.textContent = picked.length ? picked.length + (picked.length === 1 ? ' class' : ' classes') + ', ' + subjectCount + (subjectCount === 1 ? ' subject' : ' subjects') + ' chosen' : 'None chosen';
    }
    classes.forEach(function (c) {
      var chip = el('button', 'nt-chip', c.name);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', function () {
        var on = !c.box.checked;
        setBox(c.box, on);
        if (!on) c.subjects.forEach(function (s) { setBox(s.box, false); });
        else {
          // A subject already chosen by name comes with the class.
          subjectNames().forEach(function (name) {
            if (state(name) !== 'none') c.subjects.forEach(function (s) { if (s.name === name) setBox(s.box, true); });
          });
        }
        draw();
      });
      c.chip = chip;
      chips.appendChild(chip);
    });
    search.addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
    search.addEventListener('input', function () {
      var q = search.value.trim().toLowerCase();
      var shown = 0;
      classes.forEach(function (c) {
        var hit = !q || c.name.toLowerCase().indexOf(q) !== -1;
        c.chip.hidden = !hit;
        if (hit) shown += 1;
      });
      empty.hidden = shown > 0;
      empty.textContent = shown ? '' : 'No class matches "' + search.value.trim() + '".';
    });
    if (all) {
      all.addEventListener('click', function () {
        classes.forEach(function (c) { if (!c.chip.hidden) setBox(c.box, true); });
        draw();
      });
    }
    if (!classes.length) { chips.appendChild(el('p', 'nt-empty', 'No classes to choose from.')); }
    // Someone who teaches one class and one subject has nothing to choose.
    if (classes.length === 1 && !chosen().length) { setBox(classes[0].box, true); }
    draw();
  }

  /* ---- Plain labels, and a small (i) that says what each choice does (worked out from what the code does with it) ---- */
  var HELP = [
    { sel: 'input[name^="testWeight"]', label: 'Weight', tip: 'How much this assessment counts toward the subject score, next to the other assessments\' weights. A weight of 2 counts twice as much as 1; weights can add up to any number.' },
    { sel: 'input[name^="editWindowStart"]', label: 'Scores open from', tip: 'The first day scores can be entered. Before it, the test is closed.' },
    { sel: 'input[name^="editWindowEnd"]', label: 'Due date', tip: 'After this day scores can no longer be entered and students can no longer take its online test, unless Late until is set.' },
    { sel: 'input[name^="lateUntil"]', label: 'Late until', tip: 'An extra last day after the due date, for late work.' },
    { sel: 'input[name^="timeLimit"]', label: 'Time limit (minutes)', tip: 'Minutes a student has for the online test. Empty: no time limit.' },
    { sel: 'input[name^="maxAttempts"]', label: 'Attempts', tip: 'How many times a student may take the online test. Empty: once.' },
    { sel: 'select[name^="openBook"]', label: 'Book', tip: 'Open book lets students use the notes and files you add to the test while they answer.' },
    { sel: 'input[name^="isLocked"]', label: 'Lock scores', tip: 'Closes score entry. Nobody can add or change scores until you unlock it.' },
    { sel: 'input[name^="isActive"]', label: 'Open now', tip: 'On: scores can be entered, and students can see and take its online test. Off: the test stays hidden for now.' },
    { sel: 'input[name^="notifyTeachers"]', label: 'Email the teachers', tip: 'Sends an email about this test to the teachers of the classes you choose.' },
    { sel: 'input[name^="showQuestionSetOnDashboard"]', label: 'Online questions', tip: 'Lets you add questions students answer online. The test then shows its question set on the class page. Adding questions turns this on by itself.' }
  ];
  function explain(card) {
    HELP.forEach(function (item) {
      var field = card.querySelector(item.sel);
      var group = field && field.closest('.form-group');
      if (!group || group.dataset.ntInfo) return;
      group.dataset.ntInfo = '1';
      var label = group.querySelector('label');
      if (!label) return;
      label.textContent = item.label;
      var info = el('span', 'nt-info', 'i');
      info.tabIndex = 0;
      info.setAttribute('role', 'note');
      info.setAttribute('aria-label', item.label + ': ' + item.tip);
      info.setAttribute('data-tip', item.tip);
      label.appendChild(info);
      label.classList.add('nt-has-info');
    });
  }

  /* ---- A name is used once in a class, subject and term: said as soon as it is known ---- */
  function nameWatch(card) {
    var input = card.querySelector('input[name="testName[]"]');
    var form = document.getElementById('addTestForm');
    var termInput = form && form.querySelector('input[name="termId"]');
    if (!input || !termInput) return;
    var group = input.closest('.form-group');
    var note = el('p', 'nt-name-note');
    note.setAttribute('role', 'alert');
    note.hidden = true;
    var textNode = el('span');
    var use = el('button', 'nt-link', '');
    use.type = 'button';
    use.hidden = true;
    note.appendChild(textNode);
    note.appendChild(document.createTextNode(' '));
    note.appendChild(use);
    group.appendChild(note);
    var timer = null;
    var serial = 0;
    var suggestion = '';
    function pairs() {
      return Array.prototype.map.call(card.querySelectorAll('input[name^="subjects-"]:checked'), function (b) { return b.value; }).join(',');
    }
    function check() {
      var mine = ++serial;
      var list = pairs();
      if (!list) { note.hidden = true; card.dataset.ntTaken = ''; return; }
      var url = '/common/createTest/name-check?termId=' + encodeURIComponent(termInput.value) + '&name=' + encodeURIComponent(input.value) + '&pairs=' + encodeURIComponent(list);
      fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data || mine !== serial) return;
          suggestion = data.suggestion || '';
          card.dataset.ntTaken = data.taken ? '1' : '';
          note.hidden = !data.taken;
          input.setAttribute('aria-invalid', data.taken ? 'true' : 'false');
          input.classList.toggle('nt-bad', Boolean(data.taken));
          textNode.textContent = data.message || '';
          use.hidden = !(data.taken && suggestion);
          use.textContent = suggestion ? 'Use ' + suggestion : '';
          // With no name yet, the next free one is offered as the hint.
          if (!input.value.trim()) input.placeholder = suggestion || 'For example: Quiz 1';
        })
        .catch(function () {});
    }
    function later() { clearTimeout(timer); timer = setTimeout(check, 250); }
    use.addEventListener('click', function () {
      input.value = suggestion;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.focus();
    });
    input.addEventListener('input', later);
    input.addEventListener('change', later);
    card.addEventListener('change', function (e) { if (e.target && e.target.matches && e.target.matches('input[name^="subjects-"], input[name^="classes-"]')) later(); });
    card.__ntNameCheck = check;
    later();
  }

  function tidy(card) {
    if (!card || card.dataset.ntTidy) return;
    card.dataset.ntTidy = '1';
    var name = card.querySelector('input[name="testName[]"]');
    if (name) name.placeholder = 'For example: Quiz 1';
    bindScale(card);
    arrange(card);
    var start = card.querySelector('input[name^="editWindowStart"]');
    var end = card.querySelector('input[name^="editWindowEnd"]');
    var late = card.querySelector('input[name^="lateUntil"]');
    if (start) dateField(start, 'Entry from', false);
    if (end) dateField(end, 'Due date', true);
    if (late) dateField(late, 'Late until', true);
    explain(card);
    picker(card);
    nameWatch(card);
  }

  function run() {
    Array.prototype.forEach.call(document.querySelectorAll('#test-forms .test-form'), function (card) {
      // The page's own tidy-up (More options, class search) comes first.
      if (card.dataset.ctTidy) tidy(card);
    });
  }
  var box = document.getElementById('test-forms');
  if (box && window.MutationObserver) new MutationObserver(function () { setTimeout(run, 0); }).observe(box, { childList: true });
  // Before the form is sent, the scale takes whatever Out of holds now (choices fill it in without typing).
  document.addEventListener('submit', function (event) {
    var cards = Array.prototype.slice.call(document.querySelectorAll('#test-forms .test-form'));
    cards.forEach(function (card) { if (card.__ntScale) card.__ntScale(); });
    // A name already used in those classes and subjects is not sent; the note under it says what to do.
    var taken = cards.filter(function (card) { return card.dataset.ntTaken === '1'; })[0];
    if (taken) {
      event.preventDefault();
      event.stopImmediatePropagation();
      var field = taken.querySelector('input[name="testName[]"]');
      if (field) { field.focus(); field.scrollIntoView({ block: 'center' }); }
    }
  }, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
