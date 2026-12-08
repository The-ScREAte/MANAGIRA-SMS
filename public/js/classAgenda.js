// The classroom's Agenda (feature class_agenda): Class Tools > Agenda & schedule, with a Schedule | Agenda
// switch. The agenda is this class a week at a time (utils/classAgenda.js), drawn by agendaWeek.js. Schedule
// is the classroom's own timetable code, untouched: choosing it hands over to it.
(function () {
  'use strict';
  var panel = document.getElementById('panel-schedule');
  if (!panel || !panel.hasAttribute('data-cc') || panel.__ccReady) return;
  panel.__ccReady = true;

  var pane = { schedule: panel.querySelector('[data-cc-pane="schedule"]'), agenda: panel.querySelector('[data-cc-pane="agenda"]') };
  var buttons = Array.prototype.slice.call(panel.querySelectorAll('.cc-switch__opt'));
  var tools = panel.querySelector('[data-cc-tools]');
  var addBtn = panel.querySelector('[data-cc-add]');
  var mountEl = panel.querySelector('[data-ag-root]');
  var classId = pane.agenda ? pane.agenda.getAttribute('data-class-id') : '';
  var className = (panel.getAttribute('data-class-name') || '').trim();
  var viewer = panel.getAttribute('data-viewer') || '';
  var KEY_VIEW = 'mg:ag:view:' + viewer;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function dayKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  // "Today" is the school's day (public/js/managiraTime.js).
  function todayKey() { return window.ManagiraTime ? window.ManagiraTime.todayKey() : dayKey(new Date()); }
  function read(key) { try { return window.localStorage.getItem(key); } catch (_e) { return null; } }
  function write(key, value) { try { window.localStorage.setItem(key, value); } catch (_e) { /* private window: the choice just isn't kept */ } }

  // ---------- the switch ----------
  var state = { view: read(KEY_VIEW) === 'agenda' ? 'agenda' : 'schedule', agenda: null, meta: { canAdd: false, ready: true, subjects: [], alsoClasses: [], whole: true } };

  function applyView() {
    buttons.forEach(function (b) {
      var on = b.getAttribute('data-cc-view') === state.view;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
    });
    pane.schedule.hidden = state.view !== 'schedule';
    pane.agenda.hidden = state.view !== 'agenda';
    panel.setAttribute('data-cc-mode', state.view);
    if (tools) tools.hidden = state.view !== 'agenda' || !state.meta.canAdd;
  }
  function choose(view, remember) {
    var next = view === 'agenda' ? 'agenda' : 'schedule';
    // Leaving a schedule that has changes nobody saved asks first (public/js/classTimetable.js, classDashboard.part1.js).
    if (next !== state.view && state.view === 'schedule' && window.ManagiraTimetable && window.ManagiraTimetable.isDirty() && typeof window.__ttConfirmLeave === 'function') {
      window.__ttConfirmLeave().then(function (ok) {
        if (!ok) return;
        if (typeof window.__ttDiscard === 'function') window.__ttDiscard();
        choose(view, remember);
      });
      return;
    }
    state.view = next;
    if (remember) write(KEY_VIEW, state.view);
    applyView();
    if (state.view === 'agenda') showAgenda();
    else if (typeof window.__activateClassSchedule === 'function') window.__activateClassSchedule();
  }
  buttons.forEach(function (b) {
    b.addEventListener('click', function () { choose(b.getAttribute('data-cc-view'), true); });
    // Arrow keys move between the two options, like a tab strip.
    b.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var other = buttons[(buttons.indexOf(b) + 1) % buttons.length];
      e.preventDefault();
      other.focus();
      choose(other.getAttribute('data-cc-view'), true);
    });
  });
  applyView();

  // The classroom opens this tab: show what the person last chose. True when the agenda took over
  // (the schedule isn't loaded until someone asks for it).
  function onTab() {
    applyView();
    if (state.view !== 'agenda') return false;
    showAgenda();
    return true;
  }
  window.ManagiraClassAgenda = {
    onTab: onTab,
    prefer: function (view) { state.view = view === 'agenda' ? 'agenda' : 'schedule'; applyView(); },
    show: function (view) { choose(view, false); },
  };

  // ---------- the agenda ----------
  function post(url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) throw new Error((d && (d.error || d.message)) || 'Something went wrong. Try again.');
        return d;
      });
    });
  }
  function showAgenda() {
    if (state.agenda) { state.agenda.activate(); return; }
    if (window.ManagiraLessonNotes) window.ManagiraLessonNotes.init({ classId: classId, className: className, onChange: function () { if (state.agenda) state.agenda.refresh(); } });
    state.agenda = window.ManagiraAgenda.mount({
      root: mountEl, mode: 'staff', layout: 'week', title: false, feedUrl: '/common/class-agenda/feed?classId=' + encodeURIComponent(classId),
      storageKey: viewer, printTitle: className + ' agenda', fileName: 'agenda-' + className.replace(/[^\w]+/g, '-').toLowerCase(),
      canAdd: function () { return state.meta.canAdd && state.meta.ready !== false; },
      onAdd: function (day) { openDialog({ date: day }); },
      hint: '',
      addItems: [
        { label: 'Add a to-do', hint: 'Homework or a task', onClick: function (day) { openDialog({ date: day, kind: 'todo' }); } },
        { label: 'Add a note', hint: 'A plain line', onClick: function (day) { openDialog({ date: day, kind: 'note' }); } },
        { label: 'Add an activity', hint: 'Trip, event, practice', show: function () { return Boolean(state.meta.canAddActivity) && Boolean(document.querySelector('#panel-activities [data-activities]')); }, onClick: function (day) { var r = document.querySelector('#panel-activities [data-activities]'); if (r && r.__managiraAdd) r.__managiraAdd(day, function () { if (state.agenda) state.agenda.refresh(); }); } },
        { label: 'Write a lesson plan', hint: 'Notes, homework, files', show: function () { return Boolean(state.meta.lessonNotes) && Boolean(window.ManagiraLessonNotes); }, onClick: function (day) { window.ManagiraLessonNotes.write(day); } },
      ],
      onEdit: function (item) { openDialog({ item: item }); },
      onTick: function (item, done) {
        if (item.kind === 'task') return post('/common/tasks/' + item.recordId + '/status', { done: done });
        return post('/common/class-agenda/' + item.recordId + '/done', { classId: classId, done: done });
      },
      onMeta: function (meta) { state.meta = meta || state.meta; applyView(); },
      // Lesson plans (feature lesson_notes, public/js/lessonNotes.js): a clear button in the header, and a posted note opens read only.
      actions: [{ label: 'Lesson plans', icon: 'notes', show: function () { return Boolean(state.meta.lessonNotes) && Boolean(window.ManagiraLessonNotes); }, onClick: function () { window.ManagiraLessonNotes.openList(); } }],
      onOpen: function (item) {
        // A test opens in the classroom's Gradebook (its subject); a lesson plan, or the homework written on one, opens the note read only.
        // A form families fill in, or a discussion that is closing, opens its own tab of this classroom.
        if ((item.layer === 'form' || item.layer === 'discussion') && typeof window.openWorkspaceTabByKey === 'function') { window.openWorkspaceTabByKey(item.layer === 'form' ? 'forms' : 'discussions'); return; }
        if (item.layer === 'event' && item.kind === 'activity' && typeof window.openWorkspaceTabByKey === 'function') { window.openWorkspaceTabByKey('activities'); return; }
        if (item.layer === 'assessment') {
          if (item.subjectIds && item.subjectIds.length && typeof window.openSubjectWorkspaceTab === 'function') window.openSubjectWorkspaceTab(item.subjectIds[0]);
          else if (typeof window.openWorkspaceTabByKey === 'function') window.openWorkspaceTabByKey('subjects');
          return;
        }
        if (window.ManagiraLessonNotes) window.ManagiraLessonNotes.openNote(item.recordId);
      },
      emptyText: 'Nothing on this class’s agenda this week yet.',
    });
  }

  // ---------- Add and Edit: one small pop-up ----------
  var dialog = null;
  function buildDialog() {
    var overlay = document.createElement('div');
    overlay.className = 'dlg-overlay cc-dialog';
    overlay.hidden = true;
    overlay.innerHTML = '<div class="dlg dlg--sm cc-dlg" role="dialog" aria-modal="true" aria-labelledby="ccAddTitle">'
      + '<form novalidate>'
      + '<div class="dlg-head"><h3 id="ccAddTitle" style="margin:0">Add to the agenda</h3><button type="button" class="dlg-close" data-cc-x aria-label="Close">&times;</button></div>'
      + '<div class="dlg-body">'
      + '<div class="cc-seg" role="radiogroup" aria-label="What is it?">'
      + '<label class="cc-seg__opt"><input type="radio" name="kind" value="todo" checked><span>To do</span></label>'
      + '<label class="cc-seg__opt"><input type="radio" name="kind" value="note"><span>Note</span></label></div>'
      + '<label class="cc-label" for="ccTitle">Title</label><input class="cc-input" id="ccTitle" name="title" maxlength="200" autocomplete="off">'
      + '<p class="cc-hint" data-cc-hint></p>'
      + '<div class="cc-row"><div><label class="cc-label" for="ccDate">Day</label><input class="cc-input" type="date" id="ccDate" name="date"></div>'
      + '<div class="cc-for"><span class="cc-label" id="ccForLabel">For</span><button type="button" class="cc-for__btn" data-cc-for aria-haspopup="true" aria-expanded="false" aria-labelledby="ccForLabel ccForBtn" id="ccForBtn"><span data-cc-for-text>Whole class</span></button>'
      + '<div class="cc-for__pop" data-cc-for-pop hidden>'
      + '<label class="cc-radio"><input type="radio" name="applies" value="class" checked> <span data-cc-whole>Whole class</span></label>'
      + '<label class="cc-radio"><input type="radio" name="applies" value="subjects"> <span>Chosen subjects</span></label>'
      + '<div data-cc-subjects-wrap hidden><input class="cc-input cc-input--sm" type="search" placeholder="Search subjects" aria-label="Search subjects" data-cc-subject-search autocomplete="off"><div class="cc-ticks cc-ticks--list" data-cc-subjects></div></div>'
      + '</div></div></div>'
      + '<div class="cc-duerow" data-cc-duerow hidden><label class="cc-label" for="ccDueTime">Due time <span class="cc-opt">(optional)</span></label><input class="cc-input cc-input--time" type="time" id="ccDueTime" name="dueTime" step="300"></div>'
      + '<label class="cc-label" for="ccNote">Note <span class="cc-opt">(optional)</span></label><textarea class="cc-input" id="ccNote" name="note" rows="2" maxlength="2000" placeholder="A line or two. Start lines with - for a short list."></textarea>'
      + '<details class="cc-more" data-cc-also hidden><summary>More options</summary><fieldset class="cc-group"><legend class="cc-label">Also add to other classes</legend><div class="cc-ticks" data-cc-also-list></div></fieldset></details>'
      + '<p class="cc-error" data-cc-form-error role="alert"></p>'
      + '</div>'
      + '<div class="dlg-foot"><button type="button" class="dlg-danger" data-cc-delete hidden>Delete</button><button type="button" data-cc-x>Cancel</button><button type="submit" class="cc-primary" data-cc-save>Add</button></div>'
      + '</form></div>';
    document.body.appendChild(overlay);
    var form = overlay.querySelector('form');
    overlay.addEventListener('click', function (e) { if (e.target === overlay || e.target.closest('[data-cc-x]')) closeDialog(); });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); closeDialog(); return; }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(overlay.querySelectorAll('input, textarea, button'), function (el) { return !el.disabled && el.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    form.addEventListener('change', function (e) { if (e.target.name === 'kind' || e.target.name === 'applies' || e.target.name === 'subject') syncDialog(); });
    var forBtn = overlay.querySelector('[data-cc-for]');
    var forPop = overlay.querySelector('[data-cc-for-pop]');
    function setPop(on) { forPop.hidden = !on; forBtn.setAttribute('aria-expanded', on ? 'true' : 'false'); }
    forBtn.addEventListener('click', function () { setPop(forPop.hidden); });
    overlay.addEventListener('click', function (e) { if (!forPop.hidden && !e.target.closest('.cc-for')) setPop(false); });
    overlay.querySelector('[data-cc-subject-search]').addEventListener('input', function (e) {
      var needle = e.target.value.trim().toLowerCase();
      Array.prototype.forEach.call(overlay.querySelectorAll('[data-cc-subjects] .cc-tick'), function (t) { t.hidden = needle && t.textContent.toLowerCase().indexOf(needle) < 0; });
    });
    overlay.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !forPop.hidden) { e.stopPropagation(); setPop(false); forBtn.focus(); } }, true);
    form.addEventListener('submit', function (e) { e.preventDefault(); save(); });
    overlay.querySelector('[data-cc-delete]').addEventListener('click', remove);
    (window.__spaCleanup = window.__spaCleanup || []).push(function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); });
    dialog = overlay;
  }
  function kindNow() { return dialog.querySelector('input[name="kind"]:checked').value; }
  function appliesNow() { return dialog.querySelector('input[name="applies"]:checked').value; }
  function syncDialog() {
    var kind = kindNow();
    var hint = kind === 'todo' ? 'Students tick it off.' : 'A plain line.';
    dialog.querySelector('[data-cc-hint]').textContent = hint;
    var chosen = appliesNow() === 'subjects';
    dialog.querySelector('[data-cc-subjects-wrap]').hidden = !chosen;
    var picked = dialog.querySelectorAll('input[name="subject"]:checked');
    dialog.querySelector('[data-cc-for-text]').textContent = !chosen ? 'Whole class' : (picked.length ? (picked.length === 1 ? picked[0].parentNode.textContent.trim() : picked.length + ' subjects') : 'Choose subjects');
    // Copies are whole-class items: they're offered only when the item is for the whole class and this is a new item.
    var editing = dialog.getAttribute('data-editing') === '1';
    dialog.querySelector('[data-cc-also]').hidden = chosen || editing || !state.meta.alsoClasses.length;
    dialog.querySelector('[data-cc-save]').textContent = editing ? 'Save' : 'Add';
    // A to-do may have a time (feature due_markers): empty means the end of the day, shown as just "Due".
    dialog.querySelector('[data-cc-duerow]').hidden = !(state.meta.dueTime && kind === 'todo');
  }
  function openDialog(opts) {
    if (!state.meta.canAdd) return;
    if (!dialog) buildDialog();
    var form = dialog.querySelector('form');
    form.reset();
    var item = opts.item || null;
    dialog.setAttribute('data-editing', item ? '1' : '0');
    dialog.setAttribute('data-item', item ? String(item.recordId) : '');
    dialog.querySelector('#ccAddTitle').textContent = item ? 'Edit agenda item' : 'Add to ' + (className || 'the agenda');
    var subjects = state.meta.subjects || [];
    var list = dialog.querySelector('[data-cc-subjects]');
    list.innerHTML = subjects.map(function (s) {
      return '<label class="cc-tick"><input type="checkbox" name="subject" value="' + esc(s.id) + '"><span>' + esc(s.name) + '</span></label>';
    }).join('') || '<p class="cc-hint">This class has no subjects yet.</p>';
    var also = dialog.querySelector('[data-cc-also-list]');
    also.innerHTML = (state.meta.alsoClasses || []).map(function (c) {
      return '<label class="cc-tick"><input type="checkbox" name="also" value="' + esc(c.id) + '"><span>' + esc(c.name) + '</span></label>';
    }).join('');
    // Someone who teaches only some subjects writes only for those.
    var onlySubjects = state.meta.whole === false;
    var appliesGroup = dialog.querySelector('[data-cc-for-pop]');
    appliesGroup.querySelector('input[value="class"]').disabled = onlySubjects;
    appliesGroup.querySelector('[data-cc-whole]').textContent = 'The whole class';
    form.date.value = item ? item.date : (opts.date || todayKey());
    form.title.value = item ? item.title : '';
    form.note.value = item ? (item.note || '') : '';
    form.dueTime.value = item && item.due && item.due.time ? item.due.time : '';
    form.querySelector('input[name="kind"][value="' + (item ? (item.kind === 'note' ? 'note' : 'todo') : (opts.kind === 'note' ? 'note' : 'todo')) + '"]').checked = true;
    var chosen = (item && item.subjectIds && item.subjectIds.length) || onlySubjects;
    form.querySelector('input[name="applies"][value="' + (chosen ? 'subjects' : 'class') + '"]').checked = true;
    if (item && item.subjectIds) item.subjectIds.forEach(function (id) { var box = form.querySelector('input[name="subject"][value="' + id + '"]'); if (box) box.checked = true; });
    dialog.querySelector('[data-cc-delete]').hidden = !item;
    dialog.querySelector('[data-cc-form-error]').textContent = '';
    var sp = dialog.querySelector('[data-cc-subject-search]'); sp.value = '';
    var pop = dialog.querySelector('[data-cc-for-pop]'); pop.hidden = true; dialog.querySelector('[data-cc-for]').setAttribute('aria-expanded', 'false');
    dialog.querySelector('[data-cc-also]').open = false;
    syncDialog();
    var header = document.getElementById('top-header');
    dialog.style.top = header ? header.offsetHeight + 'px' : '0';
    dialog.hidden = false;
    setTimeout(function () { form.title.focus(); }, 30);
  }
  function closeDialog() {
    if (dialog) dialog.hidden = true;
    if (addBtn && state.view === 'agenda') addBtn.focus();
  }
  var toastTimer = null;
  function toast(message) {
    var el = document.querySelector('.cc-toast');
    if (!el) { el = document.createElement('div'); el.className = 'cc-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = message;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-on'); }, 2600);
  }
  function save() {
    var form = dialog.querySelector('form');
    var error = dialog.querySelector('[data-cc-form-error]');
    var button = dialog.querySelector('[data-cc-save]');
    var title = form.title.value.trim();
    var date = form.date.value;
    var subjectIds = appliesNow() === 'subjects' ? Array.prototype.map.call(form.querySelectorAll('input[name="subject"]:checked'), function (b) { return Number(b.value); }) : [];
    error.textContent = '';
    if (!title) { error.textContent = 'Give it a title.'; form.title.focus(); return; }
    if (!date) { error.textContent = 'Pick a day.'; form.date.focus(); return; }
    if (appliesNow() === 'subjects' && !subjectIds.length) { error.textContent = 'Choose at least one subject, or pick the whole class.'; return; }
    var also = subjectIds.length ? [] : Array.prototype.map.call(form.querySelectorAll('input[name="also"]:checked'), function (b) { return Number(b.value); });
    var id = dialog.getAttribute('data-item');
    var body = { classId: classId, id: id ? Number(id) : undefined, title: title, date: date, note: form.note.value.trim(), kind: kindNow(), subjectIds: subjectIds, alsoClassIds: dialog.getAttribute('data-editing') === '1' ? [] : also };
    if (state.meta.dueTime && kindNow() === 'todo') body.dueTime = form.dueTime.value || '';
    button.disabled = true;
    var label = button.textContent;
    button.textContent = 'Saving…';
    post('/common/class-agenda/save', body).then(function (d) {
      closeDialog();
      toast(id ? 'Saved' : (d.copies ? 'Added to ' + (d.copies + 1) + ' classes' : 'Added to the agenda'));
      if (state.agenda) state.agenda.refresh();
    }).catch(function (e) { error.textContent = e.message; }).then(function () {
      button.disabled = false;
      button.textContent = label;
    });
  }
  function remove() {
    var id = dialog.getAttribute('data-item');
    if (!id) return;
    var run = function () {
      post('/common/class-agenda/' + id + '/delete', { classId: classId }).then(function () {
        closeDialog();
        toast('Removed');
        if (state.agenda) state.agenda.refresh();
      }).catch(function (e) { dialog.querySelector('[data-cc-form-error]').textContent = e.message; });
    };
    if (typeof window.appConfirm === 'function') window.appConfirm('Remove this item from the agenda?').then(function (ok) { if (ok) run(); });
    else if (window.confirm('Remove this item from the agenda?')) run();
  }
  if (addBtn) addBtn.addEventListener('click', function () { openDialog({ date: todayKey() }); });

  (window.__spaCleanup = window.__spaCleanup || []).push(function () { if (state.agenda) state.agenda.destroy(); });
})();
