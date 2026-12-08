// The gradebook in the assessments flow: the newest assessments on the right (shown on load),
// one Filter for students and "Last 5 … 1" assessments, which totals show (saved to the
// person's account), a ✓ on each column that posts its waiting grades to parents, and
// + Assessment to add one and its questions (public/js/assessmentFlow.js).
(function () {
  'use strict';
  var configEl = document.getElementById('gb-config');
  if (!configEl) return;
  var cfg = {};
  try { cfg = JSON.parse(configEl.textContent || '{}'); } catch (_) { return; }
  var view = { lastN: cfg.view && cfg.view.lastN ? Number(cfg.view.lastN) : null, hidden: (cfg.view && cfg.view.hidden) || [] };
  var flow = window.AssessmentFlow;
  var table = document.querySelector('#save-scores-form table');
  var scroller = document.querySelector('#save-scores-form .table-container');
  var columnCount = document.querySelectorAll('th[data-gb-col]').length;

  // ---- The newest assessments are on the right: show them first.
  function showNewest() {
    if (!scroller) return;
    // On a phone the table starts at its first assessment (columns snap fully into view); wide screens show the newest first.
    if (window.matchMedia && window.matchMedia('(max-width: 640px)').matches) return;
    scroller.scrollLeft = scroller.scrollWidth;
  }

  // ---- One Filter (as on the attendance page): which students, and how much to show. "Show" is built
  // from the assessments on this page: all, the last 1, 2, 3 ... up to how many there are, or one
  // assessment. The range is remembered on any device; one assessment is for this visit only.
  var filterBtn = document.getElementById('gb-filter-btn');
  var filterMenu = document.getElementById('gb-filter-menu');
  var filterLabel = document.getElementById('gb-filter-label');
  var genderSelect = document.getElementById('assessment-gender-filter');
  var studentsSelect = document.getElementById('gb-students-select');
  var showSelect = document.getElementById('gb-show-select');
  var resetBtn = document.getElementById('gb-filter-reset');
  var STUDENT_LABELS = { all: 'All students', male: 'Male', female: 'Female' };
  var only = null; // the one assessment shown, when chosen
  function studentChoice() { return genderSelect ? String(genderSelect.value || 'all') : 'all'; }
  function columnTitle(index) {
    var th = document.querySelector('th[data-gb-col="' + index + '"]');
    var span = th && th.querySelector('span');
    var node = span && span.firstChild;
    return (node && node.textContent ? node.textContent : (span ? span.textContent : 'Assessment ' + (index + 1))).replace(/\s+/g, ' ').replace(/\s*\(\d+(\.\d+)?%\)\s*$/, '').trim();
  }
  // The "Last N" choices: every number while there are few assessments, then 5, 10, 15 ...
  function lastChoices() {
    var out = [];
    for (var n = 1; n < columnCount; n++) { if (n <= 12 || n % 5 === 0) out.push(n); }
    return out;
  }
  function buildShow() {
    if (!showSelect) return;
    var html = '<optgroup label="Range (remembered)"><option value="all">All assessments</option>';
    lastChoices().forEach(function (n) { html += '<option value="last:' + n + '">' + (n === 1 ? 'Last assessment' : 'Last ' + n + ' assessments') + '</option>'; });
    html += '</optgroup>';
    if (columnCount > 1) {
      html += '<optgroup label="One assessment">';
      for (var i = columnCount - 1; i >= 0; i--) html += '<option value="one:' + i + '">' + columnTitle(i).replace(/[<>&"]/g, '') + '</option>';
      html += '</optgroup>';
    }
    showSelect.innerHTML = html;
  }
  function showValue() {
    if (only !== null) return 'one:' + only;
    return view.lastN && columnCount > view.lastN ? 'last:' + view.lastN : 'all';
  }
  function applyColumns() {
    var hideBefore = only === null && view.lastN && columnCount > view.lastN ? columnCount - view.lastN : 0;
    document.querySelectorAll('[data-gb-col]').forEach(function (cell) {
      var index = Number(cell.getAttribute('data-gb-col'));
      cell.classList.toggle('gb-off', only !== null ? index !== only : index < hideBefore);
    });
    syncFilter();
  }
  function syncFilter() {
    var students = studentChoice();
    var parts = [];
    if (students !== 'all') parts.push(STUDENT_LABELS[students] || students);
    if (only !== null) parts.push(columnTitle(only));
    else if (view.lastN && columnCount > view.lastN) parts.push(view.lastN === 1 ? 'Last assessment' : 'Last ' + view.lastN);
    if (filterLabel) filterLabel.textContent = parts.join(' · ');
    if (filterBtn) filterBtn.classList.toggle('is-active', parts.length > 0);
    if (studentsSelect) studentsSelect.value = students;
    if (showSelect) showSelect.value = showValue();
    if (resetBtn) resetBtn.disabled = parts.length === 0;
  }
  function saveView() {
    fetch('/common/gradebook/view', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(view),
    }).catch(function () {});
  }
  function closeMenus(except) {
    if (filterMenu && except !== filterMenu) { filterMenu.hidden = true; if (filterBtn) filterBtn.setAttribute('aria-expanded', 'false'); }
    if (sumPop && except !== sumPop) { sumPop.hidden = true; if (sumBtn) sumBtn.setAttribute('aria-expanded', 'false'); }
  }
  function setStudents(value) {
    if (!genderSelect) return;
    genderSelect.value = value;
    genderSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function chooseShow(value) {
    if (value.indexOf('one:') === 0) { only = Number(value.slice(4)); }
    else {
      only = null;
      view.lastN = value.indexOf('last:') === 0 ? Number(value.slice(5)) : null;
      saveView();
    }
    applyColumns();
    requestAnimationFrame(showNewest);
  }
  buildShow();
  if (filterBtn && filterMenu) {
    filterBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      var open = filterMenu.hidden;
      closeMenus(filterMenu);
      filterMenu.hidden = !open;
      filterBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    filterMenu.addEventListener('click', function (event) { event.stopPropagation(); });
    if (studentsSelect) studentsSelect.addEventListener('change', function () { setStudents(studentsSelect.value); syncFilter(); });
    if (showSelect) showSelect.addEventListener('change', function () { chooseShow(showSelect.value); });
    if (resetBtn) resetBtn.addEventListener('click', function () {
      setStudents('all');
      only = null;
      view.lastN = null;
      saveView();
      applyColumns();
      requestAnimationFrame(showNewest);
    });
  }

  // ---- Totals: tick the ones to see.
  // At least one total always shows: the ≡ sits in the top right of the last one shown.
  var sumBtn = document.getElementById('gb-sum-btn');
  var sumPop = document.getElementById('gb-sum-pop');
  var sumHeads = Array.prototype.slice.call(document.querySelectorAll('th[data-gb-sum]'));
  if (sumHeads.length && sumHeads.every(function (th) { return view.hidden.indexOf(th.getAttribute('data-gb-sum')) !== -1; })) view.hidden = [];
  function applyTotals() {
    document.querySelectorAll('[data-gb-sum]').forEach(function (cell) {
      cell.classList.toggle('gb-off', view.hidden.indexOf(cell.getAttribute('data-gb-sum')) !== -1);
    });
    var shown = sumHeads.filter(function (th) { return !th.classList.contains('gb-off'); });
    var host = shown[shown.length - 1];
    sumHeads.forEach(function (th) { th.classList.toggle('gb-sum-host', th === host); });
    if (sumBtn && host && sumBtn.parentNode !== host) host.appendChild(sumBtn);
    if (sumBtn) sumBtn.classList.toggle('has-hidden', view.hidden.length > 0);
    if (sumPop) {
      sumPop.querySelectorAll('[data-gb-sum-toggle]').forEach(function (box) {
        box.checked = view.hidden.indexOf(box.getAttribute('data-gb-sum-toggle')) === -1;
        box.disabled = box.checked && shown.length <= 1;
      });
    }
  }
  function placeSumPop() {
    var rect = sumBtn.getBoundingClientRect();
    var width = 230;
    var left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
    sumPop.style.left = left + 'px';
    sumPop.style.top = Math.min(rect.bottom + 6, window.innerHeight - 240) + 'px';
  }
  if (sumBtn && sumPop) {
    sumBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      var open = sumPop.hidden;
      closeMenus(sumPop);
      sumPop.hidden = !open;
      sumBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) placeSumPop();
    });
    sumPop.addEventListener('click', function (event) { event.stopPropagation(); });
    sumPop.addEventListener('change', function (event) {
      var box = event.target.closest('[data-gb-sum-toggle]');
      if (!box) return;
      var key = box.getAttribute('data-gb-sum-toggle');
      view.hidden = view.hidden.filter(function (k) { return k !== key; });
      if (!box.checked) view.hidden.push(key);
      applyTotals();
      placeSumPop();
      saveView();
    });
  }
  document.addEventListener('click', function (event) {
    if (event.target.closest('#gb-filter-menu')) return;
    closeMenus(null);
  });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') closeMenus(null); });
  window.addEventListener('scroll', function () { if (sumPop && !sumPop.hidden) placeSumPop(); }, true);

  // ---- Posted grades are greyed out and can't be typed over until the person chooses to change one.
  // Waiting, new and suggested cells stay as they are. A changed posted grade waits to be posted again.
  function fieldOf(td) { return td.querySelector('input[type="number"], select.choice-input'); }
  function lockPosted(td) {
    if (!td || td.classList.contains('gb-posted') || td.classList.contains('gb-unlocked')) return;
    var field = fieldOf(td);
    if (!field || field.disabled) return; // a closed assessment is already shut
    td.classList.add('gb-posted');
    if (field.tagName === 'INPUT') field.readOnly = true;
  }
  function unlockPosted(td) {
    td.classList.remove('gb-posted');
    td.classList.add('gb-unlocked');
    var field = fieldOf(td);
    if (field && field.tagName === 'INPUT') { field.readOnly = false; field.focus(); try { field.select(); } catch (_) { /* a number box */ } }
  }
  function askToChange(td) {
    if (!flow) { unlockPosted(td); return; }
    flow.confirm({ title: 'Change a posted grade?', text: 'This grade is posted. Change it? Parents and the student keep seeing the old grade until you post the new one.', okLabel: 'Change' }).then(function (yes) { if (yes) unlockPosted(td); });
  }
  function lockAll() { document.querySelectorAll('td.gb-cell[data-gb-state="posted"]').forEach(lockPosted); }
  lockAll();
  // The italic suggested scores are saved by the top Save, with everything else: say how many it will save.
  function updateSuggestedSave() {
    var save = document.getElementById('header-save-scores-button');
    if (!save) return;
    var n = 0;
    document.querySelectorAll('td.gb-cell[data-gb-state="suggested"]').forEach(function (td) { var f = fieldOf(td); if (f && !f.disabled && String(f.value).trim() === '') n += 1; });
    var badge = save.querySelector('.gb-save-n');
    save.classList.toggle('has-suggested', n > 0);
    if (badge) badge.remove();
    if (n > 0) {
      if (!save.classList.contains('has-unsaved')) save.title = 'Save ' + n + ' suggested score' + (n === 1 ? '' : 's') + ' as grades. They wait to be posted.';
    }
  }
  updateSuggestedSave();
  // Before anything else reacts: a tap or click on a locked cell's box, choice or pencil asks first.
  function lockedTarget(event) {
    var td = event.target.closest && event.target.closest('td.gb-cell.gb-posted');
    if (!td) return null;
    return event.target.closest('input, select, .choice-tap__btn') ? td : null;
  }
  document.addEventListener('click', function (event) {
    var td = lockedTarget(event);
    if (!td) return;
    event.preventDefault();
    event.stopPropagation();
    askToChange(td);
  }, true);
  document.addEventListener('keydown', function (event) {
    var td = lockedTarget(event);
    if (!td || event.key === 'Tab' || event.key === 'Shift' || event.key.indexOf('Arrow') === 0 || event.key === 'Escape') return;
    event.preventDefault();
    if (event.key === 'Enter' || event.key === ' ' || /^[0-9.]$/.test(event.key)) askToChange(td);
  }, true);

  // ---- The pencil beside "Out of": a first question, then the assessment's edit page in the side panel.
  function openEditAssessment(btn) {
    var name = btn.getAttribute('data-gb-name') || 'this assessment';
    var url = btn.getAttribute('data-gb-url');
    if (!url) return;
    var col = btn.getAttribute('data-gb-colidx');
    var entered = 0;
    document.querySelectorAll('td.gb-cell[data-gb-col="' + col + '"]').forEach(function (td) { var f = fieldOf(td); if (f && String(f.value).trim() !== '') entered += 1; });
    var overlay = el('div', 'dlg-overlay');
    var header = document.getElementById('top-header');
    if (header && header.offsetHeight) overlay.style.top = header.offsetHeight + 'px';
    var dlg = el('div', 'dlg dlg--sm'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'gb-edit-title');
    var head = el('div', 'dlg-head'); var title = el('h3', 'dlg-title', 'Edit this assessment?'); title.id = 'gb-edit-title';
    var close = el('button', 'dlg-close'); close.type = 'button'; close.setAttribute('aria-label', 'Close'); close.textContent = '×';
    head.appendChild(title); head.appendChild(close);
    var body = el('div', 'dlg-body');
    body.appendChild(el('p', 'gb-edit__lead', 'You are about to edit'));
    body.appendChild(el('p', 'gb-edit__name', name));
    var facts = el('dl', 'gb-edit__facts');
    [['Category', btn.getAttribute('data-gb-category')], ['Weight', btn.getAttribute('data-gb-weight')], ['Out of', btn.getAttribute('data-gb-max')], ['Status', btn.getAttribute('data-gb-status')], ['Scores entered', String(entered)]].forEach(function (f) {
      if (!f[1] && f[1] !== '0') return;
      var row = el('div'); row.appendChild(el('dt', '', f[0])); row.appendChild(el('dd', '', f[1])); facts.appendChild(row);
    });
    body.appendChild(facts);
    body.appendChild(el('p', 'gb-edit__note', 'Changing the weight or “Out of” changes every student’s subject score.'));
    if (hasUnsaved()) body.appendChild(el('p', 'gb-edit__warn', 'You have scores that are not saved yet. Save them first, or they will be lost when the page refreshes.'));
    var foot = el('div', 'dlg-foot');
    var no = el('button', 'dlg-btn', 'No'); no.type = 'button';
    var yes = el('button', 'dlg-btn dlg-btn--primary', 'Yes, edit'); yes.type = 'button';
    foot.appendChild(no); foot.appendChild(yes);
    dlg.appendChild(head); dlg.appendChild(body); dlg.appendChild(foot); overlay.appendChild(dlg);
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); done(); } };
    function done() { document.removeEventListener('keydown', onKey, true); overlay.remove(); if (btn.isConnected) btn.focus(); }
    close.addEventListener('click', done); no.addEventListener('click', done);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) done(); });
    yes.addEventListener('click', function () {
      done();
      // The shared side panel (drawerLinks.js): opens in the window around the classroom, under the header,
      // and refreshes this page when the form says it saved.
      var link = document.createElement('a');
      link.href = url + '&embed=workspace'; link.setAttribute('data-drawer', 'Edit assessment'); link.setAttribute('data-drawer-sub', name); link.setAttribute('data-drawer-after', 'reload');
      link.style.display = 'none'; document.body.appendChild(link); link.click(); link.remove();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    no.focus();
  }
  document.addEventListener('click', function (event) {
    var btn = event.target.closest && event.target.closest('.gb-edit-btn');
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    openEditAssessment(btn);
  });

  // ---- ✓ on a column: post its waiting grades to parents.
  function hasUnsaved() {
    var save = document.getElementById('header-save-scores-button');
    return Boolean(save && save.classList.contains('has-unsaved'));
  }
  function markColumnPosted(assessmentId) {
    var th = document.querySelector('th[data-assessment-id="' + assessmentId + '"]');
    if (!th) return;
    var col = th.getAttribute('data-gb-col');
    document.querySelectorAll('td[data-gb-col="' + col + '"] .gb-dot--waiting, td[data-gb-col="' + col + '"] .gb-dot--new').forEach(function (dot) {
      dot.className = 'gb-dot gb-dot--posted';
      dot.title = 'Posted: parents and the student see it';
      var cell = dot.closest('td.gb-cell');
      if (cell) {
        cell.setAttribute('data-gb-state', 'posted'); lockPosted(cell);
        // A student with a saved grade keeps the number, in quiet grey.
        var msg = cell.querySelector('.gb-msg--has');
        if (msg) { msg.classList.remove('gb-msg--has'); msg.classList.add('gb-msg--saved'); }
      }
    });
    var btn = th.querySelector('[data-gb-approve]');
    if (btn) btn.remove();
  }
  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-gb-approve]');
    if (!btn || btn.disabled || !flow) return;
    event.preventDefault();
    var assessmentId = Number(btn.getAttribute('data-gb-approve'));
    var title = btn.getAttribute('data-title') || 'this assessment';
    var count = btn.querySelector('.gb-approve__count');
    var waiting = count ? Number(count.textContent) || 0 : 0;
    if (hasUnsaved()) {
      flow.dialog({
        title: 'Save your changes first',
        text: 'Some scores on this page aren’t saved yet. Save them, then post “' + title + '”.',
        buttons: [{ label: 'Cancel', value: false }, { label: 'Save now', value: true, primary: true }],
      }).then(function (yes) {
        if (yes) document.getElementById('header-save-scores-button').click();
      });
      return;
    }
    flow.confirm({
      title: 'Post ' + waiting + ' grade' + (waiting === 1 ? '' : 's') + ' for “' + title + '”?',
      text: 'Parents and the student will see ' + (waiting === 1 ? 'it' : 'them') + ', and each family gets a notice. You can still change a grade later; it then waits to be posted again.',
      okLabel: 'Post',
    }).then(function (yes) {
      if (!yes) return;
      btn.disabled = true;
      fetch('/common/assessment/approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ assessmentId: assessmentId }),
      })
        .then(function (res) { return res.json().then(function (data) { return { ok: res.ok, data: data }; }); })
        .then(function (result) {
          if (!result.ok || !result.data.success) throw new Error(result.data.error || 'The grades couldn’t be posted.');
          markColumnPosted(assessmentId);
          flow.toast(result.data.message || 'Grades posted.');
        })
        .catch(function (error) {
          btn.disabled = false;
          flow.toast(error.message || 'The grades couldn’t be posted. Try again.', true);
        });
    });
  });

  // ---- + adds an assessment, then (optionally) its questions.
  function reload() { window.location.reload(); }
  var addBtn = document.getElementById('gb-add-assessment');
  if (addBtn && flow) {
    addBtn.addEventListener('click', function () {
      flow.createAssessment({
        organizationId: cfg.organizationId,
        termId: cfg.termId,
        classId: cfg.classId,
        subjectId: cfg.subjectId,
        onCreated: function (created) {
          var mine = created.filter(function (row) { return Number(row.classId) === cfg.classId && Number(row.subjectId) === cfg.subjectId; });
          if (!created.length) {
            flow.toast('Nothing new was added: an assessment with that name may already be here.', true);
            return;
          }
          if (!cfg.canAddQuestions) { reload(); return; }
          flow.askAddQuestions({ created: (mine.length ? mine : created).map(function (row) { return Object.assign({ className: cfg.className, subjectName: cfg.subjectName }, row); }) })
            .then(function (pick) {
              if (!pick) { reload(); return; }
              flow.openQuestions({
                classId: pick.classId,
                subjectId: pick.subjectId,
                termId: cfg.termId,
                schoolYearId: cfg.schoolYearId,
                assessmentId: pick.assessmentId,
                title: 'Add questions · ' + (pick.title || ''),
                subtitle: [cfg.className, cfg.subjectName].filter(Boolean).join(' · '),
                onDone: reload,
              });
            });
        },
      });
    });
  }

  // ---- Review: the existing questions panel, with only the tests that have written answers waiting;
  // a small count beside the button says how many answers wait.
  var toMarkBtn = document.getElementById('gb-to-mark');
  var reviewCount = document.getElementById('gb-review-count');
  if (toMarkBtn && reviewCount) {
    fetch('/common/assessment/mark/counts?classId=' + encodeURIComponent(cfg.classId) + '&termId=' + encodeURIComponent(cfg.termId), {
      credentials: 'same-origin', headers: { Accept: 'application/json' },
    }).then(function (res) { return res.json(); }).then(function (data) {
      var n = data && data.success && data.bySubject ? Number(data.bySubject[cfg.subjectId] || 0) : 0;
      if (n > 0) { reviewCount.textContent = String(n); reviewCount.hidden = false; toMarkBtn.title = n + (n === 1 ? ' answer waits' : ' answers wait') + ' for review'; }
    }).catch(function () {});
  }
  if (toMarkBtn && flow) {
    toMarkBtn.addEventListener('click', function () {
      flow.openQuestions({
        classId: cfg.classId,
        subjectId: cfg.subjectId,
        termId: cfg.termId,
        schoolYearId: cfg.schoolYearId,
        toMark: true,
        title: 'Review',
        subtitle: [cfg.className, cfg.subjectName].filter(Boolean).join(' · '),
        onDone: reload,
      });
    });
  }

  // ---- The legend is a filter: each item highlights the cells in that state (and dims the rest), with a count of the cells showing now.
  // Several can be on at once; Clear turns them off. Counts follow the columns and students on show.
  var legend = document.getElementById('gb-legend');
  var legendClear = document.getElementById('gb-legend-clear');
  var chosenStates = {};
  function visibleCells() {
    return [].filter.call(document.querySelectorAll('#save-scores-form td.gb-cell[data-gb-state]'), function (td) {
      return !td.classList.contains('gb-off') && td.parentNode.style.display !== 'none';
    });
  }
  function updateLegend() {
    if (!legend || !table) return;
    var counts = {};
    var cells = visibleCells();
    cells.forEach(function (td) { var st = td.getAttribute('data-gb-state'); if (st) counts[st] = (counts[st] || 0) + 1; });
    [].forEach.call(legend.querySelectorAll('[data-gb-legend-count]'), function (b) { var n = counts[b.getAttribute('data-gb-legend-count')] || 0; b.textContent = n ? String(n) : '0'; });
    var any = Object.keys(chosenStates).some(function (k) { return chosenStates[k]; });
    table.classList.toggle('gb-focus', any);
    cells.forEach(function (td) { td.classList.toggle('gb-hit', any && !!chosenStates[td.getAttribute('data-gb-state')]); });
    [].forEach.call(legend.querySelectorAll('[data-gb-legend]'), function (btn) { btn.setAttribute('aria-pressed', chosenStates[btn.getAttribute('data-gb-legend')] ? 'true' : 'false'); });
    if (legendClear) legendClear.hidden = !any;
  }
  if (legend) {
    legend.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-gb-legend]');
      if (!btn) return;
      var key = btn.getAttribute('data-gb-legend');
      chosenStates[key] = !chosenStates[key];
      updateLegend();
    });
    if (legendClear) legendClear.addEventListener('click', function () { chosenStates = {}; updateLegend(); var first = legend.querySelector('[data-gb-legend]'); if (first) first.focus(); });
    updateLegend();
    // Columns shown or hidden by the filter change what is counted.
    if (table && 'MutationObserver' in window) {
      var legendTimer = null;
      new MutationObserver(function () { clearTimeout(legendTimer); legendTimer = setTimeout(updateLegend, 60); }).observe(table, { attributes: true, subtree: true, attributeFilter: ['class', 'style', 'data-gb-state'] });
    }
  }

  // ---- Graded discussions. The header's icon opens the full marking screen (the one Review uses); a student's message icon, or the empty part of
  // their cell, opens a compact pop-up with that student's participation (loaded on click, one light request, shown with the same renderer as
  // the marking screen). Typing in the score box edits the score as always.
  var gbScript = document.currentScript && document.currentScript.src ? document.currentScript.src : '';
  function sibling(file) { return gbScript ? gbScript.replace(/gradebookFlow\.js.*$/, file) : '/js/' + file; }
  function openGrading(discussionId, studentId, title) {
    var src = '/common/discussions/grading/' + encodeURIComponent(discussionId) + '?embed=workspace' + (studentId ? '&student=' + encodeURIComponent(studentId) : '');
    if (flow && flow.drawer) flow.drawer({ title: 'Grade discussion', subtitle: [title, cfg.className, cfg.subjectName].filter(Boolean).join(' · '), src: src, wide: true, keepOnEscape: true, scrimClose: false, onClose: reload });
    else window.open(src, '_blank', 'noopener');
  }
  var helperReady = null;
  function loadHelper() {
    if (window.ManagiraDiscussionContribution) return Promise.resolve();
    if (helperReady) return helperReady;
    helperReady = new Promise(function (resolve, reject) {
      var link = document.createElement('link'); link.rel = 'stylesheet'; link.href = sibling('../css/discussionGrading.css'); document.head.appendChild(link);
      var tag = document.createElement('script'); tag.src = sibling('discussionContribution.js'); tag.onload = resolve; tag.onerror = function () { helperReady = null; reject(new Error('load')); };
      document.head.appendChild(tag);
    });
    return helperReady;
  }
  var popupFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function num(n) { return String(Math.round(Number(n) * 100) / 100); }
  var openPop = null;
  function closePopup() { if (!openPop) return; document.removeEventListener('keydown', openPop.onKey, true); openPop.overlay.remove(); var back = openPop.opener; openPop = null; if (back && back.focus && back.isConnected) back.focus(); }
  function openPopup(trigger) {
    closePopup();
    var cell = trigger.closest('td.gb-cell');
    var did = trigger.getAttribute('data-gb-popup'), sid = trigger.getAttribute('data-gb-student'), name = trigger.getAttribute('data-gb-name') || 'Student';
    var input = cell && cell.querySelector('input[name^="scores["]');
    var overlay = el('div', 'dlg-overlay dg-pop-overlay');
    var header = document.getElementById('top-header');
    if (header && header.offsetHeight) overlay.style.top = header.offsetHeight + 'px';
    var titleId = 'gb-pop-title';
    var dlg = el('div', 'dlg dlg--lg dg-pop'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', titleId);
    var close = el('button', 'dlg-close'); close.type = 'button'; close.setAttribute('aria-label', 'Close'); close.textContent = '×'; close.addEventListener('click', closePopup);
    var title = el('h3', 'dlg-title', name); title.id = titleId;
    dlg.appendChild(el('div', 'dlg-head')); dlg.firstChild.appendChild(title); dlg.firstChild.appendChild(close);
    var body = el('div', 'dlg-body dg-pop__body'); body.appendChild(el('p', 'dg-loading', 'Loading…'));
    var foot = el('div', 'dlg-foot');
    dlg.appendChild(body); dlg.appendChild(foot); overlay.appendChild(dlg);
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); closePopup(); } };
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closePopup(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    openPop = { overlay: overlay, onKey: onKey, opener: trigger };
    close.focus();
    var bad = function (message) { body.textContent = ''; body.appendChild(el('p', 'dg-empty', message)); };
    Promise.all([loadHelper(), fetch('/common/discussions/' + encodeURIComponent(did) + '/grading/student/' + encodeURIComponent(sid) + '.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) { return r.json().then(function (d) { if (!r.ok || !d || d.success === false) throw new Error((d && d.message) || "That didn't load. Try again."); return d; }); })]).then(function (res) {
      var data = res[1], st = data.student, a = data.assessment, d = data.discussion;
      if (!openPop || openPop.overlay !== overlay) return;
      var closed = d.status === 'closed';
      body.textContent = '';
      var sub = el('p', 'dg-pop__sub');
      sub.appendChild(document.createTextNode('Discussion: ' + d.title + ' '));
      sub.appendChild(el('span', 'dg-state' + (closed ? ' is-closed' : ''), closed ? 'Discussion closed' + (d.closedAt ? ' · ' + popupFmt.format(new Date(d.closedAt)) : '') + (d.reopenedFor ? ' · reopened for ' + d.reopenedFor : '') : 'Discussion open'));
      body.appendChild(sub);
      var P = window.ManagiraDiscussionContribution.plural;
      var chips = el('div', 'dg-counts');
      chips.appendChild(el('span', 'dg-chip', P(st.posts, 'original post')));
      chips.appendChild(el('span', 'dg-chip', P(st.replies, 'reply', 'replies')));
      var notCounted = data.posts.filter(function (p) { return !p.counts; }).length;
      if (st.hidden) chips.appendChild(el('span', 'dg-chip dg-chip--warn', P(st.hidden, 'hidden post') + ' not counted'));
      if (notCounted - (st.hidden || 0) > 0) chips.appendChild(el('span', 'dg-chip dg-chip--warn', P(notCounted - (st.hidden || 0), 'other post') + ' not counted'));
      body.appendChild(chips);
      var saved = st.status === 'graded' ? num(st.score) + ' / ' + num(a.outOf) + (st.waiting ? ' · ready to post' : ' · posted') : 'Not saved yet';
      var facts = el('dl', 'dg-pop__facts');
      [['Suggested score', num(st.suggested) + ' / ' + num(a.outOf)], ['Saved score', saved]].forEach(function (f) { var box = el('div'); box.appendChild(el('dt', '', f[0])); box.appendChild(el('dd', '', f[1])); facts.appendChild(box); });
      body.appendChild(facts);
      var c = a.cutoff || {};
      body.appendChild(el('p', 'dg-pop__note', c.source === 'counts_until' ? 'Counting up to ' + popupFmt.format(new Date(c.at)) + ' (the “counts until” time).' : (c.source === 'closed' ? 'Counting stopped when the discussion closed (' + popupFmt.format(new Date(c.at)) + ').' : 'Every post counts while the discussion is open.')));
      var list = el('div', 'dg-pop__list', ''); list.setAttribute('tabindex', '0'); list.setAttribute('aria-label', 'Posts by ' + name);
      window.ManagiraDiscussionContribution.render(list, data);
      body.appendChild(list);
      var locked = a.locked || (cell && cell.getAttribute('data-gb-locked') === '1') || !input || input.disabled;
      if (locked) body.appendChild(el('p', 'dg-notice dg-pop__locked', 'This assessment is locked or closed in the gradebook, so scores can’t be changed here. (The discussion being open or closed is separate from this.)'));
      var use = el('button', 'dg-btn', 'Use suggested score'); use.type = 'button'; use.disabled = locked; use.title = locked ? 'The assessment is locked' : 'Fills the cell; it is saved when you press Save';
      use.addEventListener('click', function () { input.value = num(st.suggested); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); closePopup(); input.focus(); });
      var full = el('button', 'dg-btn dg-btn--primary', 'Open full grading screen'); full.type = 'button';
      full.addEventListener('click', function () { closePopup(); openGrading(did, sid, a.name); });
      foot.appendChild(use); foot.appendChild(full);
    }).catch(function (err) { bad(err.message || "That didn't load. Try again."); });
  }
  document.addEventListener('click', function (e) {
    var form = document.getElementById('save-scores-form');
    var header = e.target.closest && e.target.closest('[data-gb-open]');
    if (header) { e.preventDefault(); openGrading(header.getAttribute('data-gb-open'), null, header.getAttribute('data-gb-title')); return; }
    var trigger = e.target.closest && e.target.closest('[data-gb-popup]');
    if (!trigger || !form || !form.contains(trigger)) return;
    var tag = (e.target.tagName || '').toLowerCase();
    // A click on the score box, a choice button or a menu is for editing; the message icon and empty cell space open the pop-up.
    if (trigger.tagName === 'TD' && (tag === 'input' || tag === 'select' || tag === 'option' || tag === 'textarea' || (e.target.closest && e.target.closest('.choice-tap')))) return;
    e.preventDefault();
    openPopup(trigger);
  });

  applyColumns();
  applyTotals();
  showNewest();
  window.addEventListener('load', showNewest);
  if (table && 'ResizeObserver' in window) {
    var lastWidth = 0;
    new ResizeObserver(function () {
      if (!scroller || scroller.scrollWidth === lastWidth) return;
      lastWidth = scroller.scrollWidth;
      showNewest();
    }).observe(table);
  }
})();
