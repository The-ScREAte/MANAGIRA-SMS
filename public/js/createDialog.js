// One Create pop-up (feature unified_create): Event | Announcement | Activity | Task, used by the dashboard, the
// calendar, the class Agenda's "Add an activity" and Management's activity list. Only the tabs the person may use
// are shown; the last one is remembered per person. Workspace.open (public/js/workspace.js) hands over to it.
//
//   ManagiraCreate.open({ type, tabs, canEvent, canAnnounce, canActivity, hasWebsite, viewer, start, end, allDay, date,
//                         classId, event (edit), activity (edit), onSaved(type) })
//   ManagiraCreate.places() -> Promise { wholeSchool, classes: [{ id, name }], oneStudent }
(function () {
  'use strict';
  if (window.ManagiraCreate) return;

  var MAX_CLASSES = 30;
  var COLORS = ['teal', 'blue', 'violet', 'amber', 'rose', 'green', 'slate'];

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function timeKey(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function readKept(key) { try { return window.localStorage.getItem(key); } catch (_e) { return null; } }
  function keep(key, value) { try { window.localStorage.setItem(key, value); } catch (_e) { /* the choice just isn't kept */ } }

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.success === false) throw new Error(data.error || data.message || 'Something went wrong. Try again.');
        return data;
      });
    });
  }
  function toast(message) {
    if (window.Workspace && window.Workspace.toast) { window.Workspace.toast(message); return; }
    var el = document.querySelector('.cr-toast');
    if (!el) { el = document.createElement('div'); el.className = 'cr-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = message;
    el.classList.add('is-on');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('is-on'); }, 2600);
  }

  // Where this person can put an activity: asked once per page.
  var placesPromise = null;
  function places() {
    if (!placesPromise) {
      placesPromise = fetch('/common/activities/classes', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            return r.ok && d.success ? d : { wholeSchool: false, classes: [], oneStudent: false, failed: true };
          });
        })
        .catch(function () { return { wholeSchool: false, classes: [], oneStudent: false, failed: true }; });
    }
    return placesPromise.then(function (p) { if (p.failed) placesPromise = null; return p; });
  }

  // Small line icons (no emoji, no icon font needed).
  var ICON = {
    event: '<path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>',
    announcement: '<path d="M4 10v4a1 1 0 0 0 1 1h2l5 4V5L7 9H5a1 1 0 0 0-1 1zM16 9a4 4 0 0 1 0 6"/>',
    activity: '<path d="M12 3l2.6 5.3 5.9.9-4.2 4.1 1 5.8L12 16.4 6.7 19.1l1-5.8L3.5 9.2l5.9-.9z"/>',
    task: '<path d="M5 12.5l4.2 4.2L19 7M4 4h16v16H4z" stroke-linejoin="round"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>'
  };
  function icon(name) {
    return '<svg class="cr-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">' + ICON[name] + '</svg>';
  }

  // ---------- searchable multi-select of classes ----------
  function classPicker(root, config) {
    var classes = config.classes || [];
    var selected = [];            // class ids, in the order chosen
    var whole = false;
    var active = 0;
    var matches = [];
    root.classList.add('cr-pick');
    root.innerHTML = '<div class="cr-chips" data-chips><input type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" placeholder="Search classes" aria-label="Classes"></div><div class="cr-menu" role="listbox" hidden></div>';
    var chips = root.querySelector('[data-chips]');
    var input = chips.querySelector('input');
    var menu = root.querySelector('.cr-menu');
    var nameOf = function (id) { var c = classes.filter(function (x) { return x.id === id; })[0]; return c ? c.name : 'Class'; };

    function emit() { if (config.onChange) config.onChange(api.get()); }
    function drawChips() {
      chips.querySelectorAll('.cr-chip').forEach(function (c) { c.remove(); });
      var list = whole ? [{ key: 'whole', name: 'Whole school' }] : selected.map(function (id) { return { key: String(id), name: nameOf(id) }; });
      list.forEach(function (c) {
        var chip = document.createElement('span');
        chip.className = 'cr-chip';
        chip.setAttribute('data-key', c.key);
        chip.innerHTML = esc(c.name) + '<button type="button" aria-label="Remove ' + esc(c.name) + '">' + icon('close') + '</button>';
        chips.insertBefore(chip, input);
      });
      input.placeholder = list.length ? '' : 'Search classes';
    }
    function options() {
      var q = input.value.trim().toLowerCase();
      var out = [];
      if (config.wholeSchool && !whole && (!q || 'whole school'.indexOf(q) !== -1)) out.push({ key: 'whole', name: 'Whole school', note: 'Every class' });
      classes.forEach(function (c) {
        if (selected.indexOf(c.id) !== -1) return;
        if (q && c.name.toLowerCase().indexOf(q) === -1) return;
        out.push({ key: String(c.id), name: c.name });
      });
      return out;
    }
    function open() {
      matches = options();
      active = 0;
      menu.innerHTML = matches.length
        ? matches.map(function (m, i) { return '<div class="cr-menu__item' + (i === 0 ? ' is-active' : '') + '" role="option" data-key="' + esc(m.key) + '">' + esc(m.name) + (m.note ? '<small>' + esc(m.note) + '</small>' : '') + '</div>'; }).join('')
        : '<div class="cr-menu__empty">' + (classes.length ? (selected.length === classes.length ? 'All of your classes are chosen' : 'No class matches') : 'No classes yet') + '</div>';
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
    function close() { menu.hidden = true; input.setAttribute('aria-expanded', 'false'); }
    function choose(key) {
      if (key === 'whole') { whole = true; selected = []; }
      else {
        var id = Number(key);
        if (config.single) selected = [id]; else if (selected.indexOf(id) === -1) selected.push(id);
        whole = false;
      }
      input.value = '';
      drawChips();
      emit();
      if (config.single) close(); else open();
      input.focus();
    }
    chips.addEventListener('click', function (e) {
      var remove = e.target.closest('.cr-chip button');
      if (remove) {
        var key = remove.parentNode.getAttribute('data-key');
        if (key === 'whole') whole = false; else selected = selected.filter(function (id) { return String(id) !== key; });
        drawChips(); emit(); input.focus(); return;
      }
      input.focus();
      open();
    });
    menu.addEventListener('mousedown', function (e) {
      var item = e.target.closest('.cr-menu__item');
      if (item) { e.preventDefault(); choose(item.getAttribute('data-key')); }
    });
    input.addEventListener('focus', open);
    input.addEventListener('input', open);
    input.addEventListener('keydown', function (e) {
      var items = menu.querySelectorAll('.cr-menu__item');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (menu.hidden) { open(); return; }
        if (!items.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items.forEach(function (el, i) { el.classList.toggle('is-active', i === active); });
        if (items[active].scrollIntoView) items[active].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        if (!menu.hidden && matches[active]) { e.preventDefault(); choose(matches[active].key); }
      } else if (e.key === 'Backspace' && !input.value) {
        if (whole) { whole = false; } else if (selected.length) { selected.pop(); } else return;
        drawChips(); emit();
      } else if (e.key === 'Escape') {
        if (!menu.hidden) { e.stopPropagation(); close(); }
      }
    });
    document.addEventListener('mousedown', function (e) { if (!root.contains(e.target)) close(); });
    root.addEventListener('focusout', function (e) { if (!e.relatedTarget || !root.contains(e.relatedTarget)) close(); });

    var api = {
      get: function () { return { whole: whole, ids: selected.slice() }; },
      set: function (value) {
        whole = Boolean(value.whole);
        selected = whole ? [] : (value.ids || []).filter(function (id) { return classes.some(function (c) { return c.id === id; }); });
        drawChips(); emit();
      },
      focus: function () { input.focus(); }
    };
    drawChips();
    return api;
  }

  // ---------- the dialog ----------
  var current = null;

  function open(opts) {
    opts = opts || {};
    if (current) current.destroy();
    var W = window.Workspace || null;
    var editingEvent = opts.event || null;
    var editingActivity = opts.activity || null;
    var editing = Boolean(editingEvent || editingActivity);
    var canEventTab = opts.canEvent !== undefined ? Boolean(opts.canEvent) : Boolean(opts.canPublish);
    var canAnnounce = opts.canAnnounce !== undefined ? Boolean(opts.canAnnounce) : Boolean(opts.canPublish);
    var canActivity = Boolean(opts.canActivity);
    var canTask = opts.canTask !== false && Boolean(W && W.peoplePicker);
    var hasWebsite = Boolean(opts.hasWebsite);
    var personalOnly = !canEventTab;       // without Events permission, "My event": on their own calendar only
    var viewerKey = 'mg:create-tab:' + (opts.viewer || '');

    // Which tabs this person sees.
    var all = [
      { key: 'event', label: personalOnly ? 'My event' : 'Event', on: true },
      { key: 'announcement', label: 'Announcement', on: canAnnounce },
      { key: 'activity', label: 'Activity', on: canActivity },
      { key: 'task', label: 'Task', on: canTask }
    ];
    var tabs = all.filter(function (t) { return t.on && (!opts.tabs || opts.tabs.indexOf(t.key) !== -1); });
    if (editingEvent) tabs = tabs.filter(function (t) { return t.key === 'event'; });
    if (editingActivity) tabs = tabs.filter(function (t) { return t.key === 'activity'; });
    if (!tabs.length) { toast('You can\'t add anything here.'); return; }

    var start = opts.start ? new Date(opts.start) : (opts.date ? new Date(opts.date + 'T12:00:00') : (window.ManagiraTime ? window.ManagiraTime.wall() : new Date()));
    var end = opts.end ? new Date(opts.end) : null;
    var allDay = opts.allDay !== false;
    var startDay = dateKey(start);
    var untilDay = '';
    if (end && opts.allDay !== false) { var last = new Date(end); last.setDate(last.getDate() - 1); if (last > start) untilDay = dateKey(last); }
    else if (end && dateKey(end) !== startDay) untilDay = dateKey(end);

    var schoolVis = '<option value="org">Staff only</option><option value="both">' + (hasWebsite ? 'Staff, parents and website' : 'Staff and parents') + '</option>' + (hasWebsite ? '<option value="public">Website only</option>' : '');
    var eventVis = personalOnly ? '<option value="personal">Only me</option>' : schoolVis + '<option value="personal">Only me</option>';

    var root = document.createElement('div');
    root.className = 'dlg-overlay cr-overlay';
    root.innerHTML =
      '<div class="dlg dlg--md cr" role="dialog" aria-modal="true" aria-labelledby="cr-title">'
      + '<div class="dlg-head"><h2 class="dlg-title" id="cr-title">Create</h2><button type="button" class="dlg-close" data-cr-close aria-label="Close">&times;</button></div>'
      + '<div class="cr-tabs" role="tablist" aria-label="What to create">' + tabs.map(function (t) {
        return '<button type="button" class="cr-tab" role="tab" id="cr-tab-' + t.key + '" aria-controls="cr-pane-' + t.key + '" data-cr-tab="' + t.key + '">' + icon(t.key) + '<span>' + esc(t.label) + '</span></button>';
      }).join('') + '</div>'
      + '<form class="dlg-body cr-body" novalidate>'

      // Event
      + '<section class="cr-pane" role="tabpanel" id="cr-pane-event" aria-labelledby="cr-tab-event" data-cr-pane="event" hidden>'
      + '<input class="cr-input cr-title" name="ev_title" maxlength="200" placeholder="Title" aria-label="Title" autocomplete="off">'
      + '<div class="cr-row"><label class="cr-field"><span>Date</span><input class="cr-input" type="date" name="ev_date"></label><label class="cr-field"><span>Until <i>(optional)</i></span><input class="cr-input" type="date" name="ev_until"></label></div>'
      + '<label class="cr-check"><input type="checkbox" name="ev_allday" checked> All day</label>'
      + '<div class="cr-row" data-cr-time="ev"><label class="cr-field"><span>From</span><input class="cr-input" type="time" name="ev_start" step="300"></label><label class="cr-field"><span>To</span><input class="cr-input" type="time" name="ev_end" step="300"></label></div>'
      + '<label class="cr-field"><span>Place</span><input class="cr-input" name="ev_location" maxlength="200" placeholder="Optional"></label>'
      + '<label class="cr-field" data-cr-vis><span>Who sees it</span><select class="cr-input" name="ev_visibility">' + eventVis + '</select></label>'
      + '<details class="cr-more"><summary>More options</summary><div class="cr-more__body">'
      + '<label class="cr-field"><span>Note</span><textarea class="cr-input" name="ev_details" rows="3" maxlength="5000"></textarea></label>'
      + '<div class="cr-field"><span>Colour</span><div class="cr-colors">' + COLORS.map(function (c) { return '<label title="' + c + '"><input type="radio" name="ev_color" value="' + c + '"' + (c === 'teal' ? ' checked' : '') + '><i class="cr-sw cr-sw--' + c + '"></i></label>'; }).join('') + '</div></div>'
      + '<div class="cr-field" data-cr-tags><span>Tag staff</span><div class="ws-people" data-cr-people="event"></div></div>'
      + '<label class="cr-check" data-cr-notify><input type="checkbox" name="ev_notify"> Email parents and staff</label>'
      + '</div></details>'
      + '</section>'

      // Announcement
      + '<section class="cr-pane" role="tabpanel" id="cr-pane-announcement" aria-labelledby="cr-tab-announcement" data-cr-pane="announcement" hidden>'
      + '<textarea class="cr-input cr-message" name="an_message" rows="5" maxlength="5000" placeholder="Write the announcement" aria-label="Announcement"></textarea>'
      + '<label class="cr-field"><span>Who sees it</span><select class="cr-input" name="an_visibility">' + schoolVis + '</select></label>'
      + '<details class="cr-more"><summary>More options</summary><div class="cr-more__body"><label class="cr-check"><input type="checkbox" name="an_notify"> Notify by email</label></div></details>'
      + '</section>'

      // Activity
      + '<section class="cr-pane" role="tabpanel" id="cr-pane-activity" aria-labelledby="cr-tab-activity" data-cr-pane="activity" hidden>'
      + '<input class="cr-input cr-title" name="ac_title" maxlength="200" placeholder="Title, for example Museum trip" aria-label="Title" autocomplete="off">'
      + '<div class="cr-field"><span id="cr-for-label">For</span><div data-cr-for aria-labelledby="cr-for-label"><p class="cr-quiet">Loading classes</p></div></div>'
      + '<div class="cr-row"><label class="cr-field"><span>Date</span><input class="cr-input" type="date" name="ac_date"></label><label class="cr-field"><span>Until <i>(optional)</i></span><input class="cr-input" type="date" name="ac_until"></label></div>'
      + '<label class="cr-check"><input type="checkbox" name="ac_allday" checked> All day</label>'
      + '<div class="cr-row" data-cr-time="ac"><label class="cr-field"><span>From</span><input class="cr-input" type="time" name="ac_start" step="300"></label><label class="cr-field"><span>To</span><input class="cr-input" type="time" name="ac_end" step="300"></label></div>'
      + '<label class="cr-field"><span>Place</span><input class="cr-input" name="ac_location" maxlength="200" placeholder="Optional"></label>'
      + '<label class="cr-field"><span>Note</span><textarea class="cr-input" name="ac_details" rows="2" maxlength="4000" placeholder="What should families know or bring? Optional"></textarea></label>'
      + '<details class="cr-more"><summary>More options</summary><div class="cr-more__body">'
      + '<label class="cr-check" data-cr-remind><input type="checkbox" name="ac_remind"> Remind families by email the day before</label>'
      + '<label class="cr-field" data-cr-student hidden><span>Only one student</span><select class="cr-input" name="ac_student"><option value="">Everyone in the class</option></select></label>'
      + '</div></details>'
      + '</section>'

      // Task
      + '<section class="cr-pane" role="tabpanel" id="cr-pane-task" aria-labelledby="cr-tab-task" data-cr-pane="task" hidden>'
      + '<input class="cr-input cr-title" name="tk_title" maxlength="200" placeholder="Task" aria-label="Task" autocomplete="off">'
      + '<div class="cr-field"><span>Details</span><div><textarea class="cr-input" name="tk_details" rows="3" placeholder="Optional. Type @ to mention a colleague."></textarea></div></div>'
      + '<div class="cr-field"><span>Assign to</span><div class="ws-people" data-cr-people="task"></div></div>'
      + '<div class="cr-row"><label class="cr-field"><span>Due date</span><input class="cr-input" type="date" name="tk_date"></label><label class="cr-field"><span>Time</span><input class="cr-input" type="time" name="tk_time" step="300"></label></div>'
      + '<div class="cr-field"><span>Priority</span><div class="cr-seg" role="radiogroup" aria-label="Priority">' + ['low', 'normal', 'high'].map(function (p) { return '<label><input type="radio" name="tk_priority" value="' + p + '"' + (p === 'normal' ? ' checked' : '') + '><span>' + p.charAt(0).toUpperCase() + p.slice(1) + '</span></label>'; }).join('') + '</div></div>'
      + '</section>'

      + '<p class="cr-error" role="alert" data-cr-error hidden></p>'
      + '</form>'
      + '<div class="dlg-foot cr-foot"><button type="button" class="cr-btn cr-btn--danger" data-cr-delete hidden>Delete</button><button type="button" class="cr-btn" data-cr-close>Cancel</button><button type="button" class="cr-btn cr-btn--primary" data-cr-save>Save</button></div>'
      + '</div>';
    document.body.appendChild(root);

    // Under the app header, never over it (inside a hub panel there is no header).
    function place() {
      var header = document.getElementById('top-header');
      root.style.top = header ? header.offsetHeight + 'px' : '0px';
    }
    place();
    window.addEventListener('resize', place);

    var form = root.querySelector('form');
    var dialog = root.querySelector('.cr');
    var errorEl = root.querySelector('[data-cr-error]');
    var saveBtn = root.querySelector('[data-cr-save]');
    var deleteBtn = root.querySelector('[data-cr-delete]');
    var pickers = {};
    var forPicker = null;
    var placesData = null;
    var type = null;
    var busy = false;

    function fail(text, field) {
      errorEl.textContent = text;
      errorEl.hidden = false;
      form.querySelectorAll('[aria-invalid]').forEach(function (el) { el.removeAttribute('aria-invalid'); });
      if (field) { field.setAttribute('aria-invalid', 'true'); if (field.focus) field.focus(); }
    }
    function clearError() {
      errorEl.hidden = true; errorEl.textContent = '';
      form.querySelectorAll('[aria-invalid]').forEach(function (el) { el.removeAttribute('aria-invalid'); });
    }

    // People pickers (staff to tag, people to assign) come from the calendar's own helpers.
    if (W && W.peoplePicker) {
      pickers.event = W.peoplePicker(root.querySelector('[data-cr-people="event"]'), { placeholder: 'Optional' });
      if (canTask) {
        pickers.task = W.peoplePicker(root.querySelector('[data-cr-people="task"]'), { placeholder: 'Search staff' });
        W.mentionInput(form.tk_details, { onMention: function (p) { pickers.task.add(p); } });
      }
    } else {
      var tagField = root.querySelector('[data-cr-tags]');
      if (tagField) tagField.hidden = true;
    }

    // ----- sync helpers -----
    function syncTimes(prefix) {
      var on = form[prefix + '_allday'].checked;
      root.querySelector('[data-cr-time="' + prefix + '"]').hidden = on;
    }
    function syncVisibility() {
      var personal = form.ev_visibility.value === 'personal';
      root.querySelector('[data-cr-notify]').hidden = personal;
      root.querySelector('[data-cr-vis]').hidden = personalOnly;
    }
    function untilFollows(startName, untilName) {
      form[startName].addEventListener('change', function () {
        if (form[untilName].value && form[untilName].value < form[startName].value) form[untilName].value = '';
      });
    }
    form.ev_allday.addEventListener('change', function () { syncTimes('ev'); });
    form.ac_allday.addEventListener('change', function () { syncTimes('ac'); });
    form.ev_visibility.addEventListener('change', syncVisibility);
    untilFollows('ev_date', 'ev_until');
    untilFollows('ac_date', 'ac_until');

    // ----- defaults -----
    form.ev_date.value = startDay; form.ev_until.value = untilDay;
    form.ev_allday.checked = allDay;
    form.ev_start.value = allDay ? '09:00' : timeKey(start);
    form.ev_end.value = allDay ? '10:00' : (end ? timeKey(end) : '');
    form.ev_visibility.value = personalOnly ? 'personal' : (hasWebsite ? 'both' : 'org');
    form.an_visibility.value = hasWebsite ? 'both' : 'org';
    form.ac_date.value = startDay; form.ac_until.value = untilDay;
    form.ac_allday.checked = true;
    form.ac_start.value = '09:00';
    form.tk_date.value = opts.start ? startDay : '';
    form.tk_time.value = opts.start && !allDay ? timeKey(start) : '';

    if (editingEvent) {
      var ev = editingEvent;
      form.ev_title.value = ev.title || '';
      form.ev_details.value = ev.details || '';
      form.ev_location.value = ev.location || '';
      form.ev_date.value = ev.date;
      form.ev_until.value = ev.endDate && ev.endDate !== ev.date ? ev.endDate : '';
      form.ev_allday.checked = !ev.startTime;
      form.ev_start.value = ev.startTime || '09:00';
      form.ev_end.value = ev.endTime || '';
      if (ev.kind === 'personal') {
        form.ev_visibility.innerHTML = '<option value="personal">Only me</option>';
      } else {
        form.ev_visibility.innerHTML = schoolVis;
      }
      form.ev_visibility.value = ev.kind === 'personal' ? 'personal' : (ev.visibility || 'org');
      var colorInput = form.querySelector('[name="ev_color"][value="' + (ev.color || 'teal') + '"]');
      if (colorInput) colorInput.checked = true;
      if (pickers.event) pickers.event.set((ev.tags || []).map(function (t) { return t.id; }));
      root.querySelector('[data-cr-vis]').hidden = ev.kind === 'personal';
    }
    if (editingActivity) {
      var ac = editingActivity;
      form.ac_title.value = ac.title || '';
      form.ac_details.value = ac.details || '';
      form.ac_location.value = ac.location || '';
      form.ac_date.value = ac.date;
      form.ac_until.value = ac.endDate && ac.endDate !== ac.date ? ac.endDate : '';
      form.ac_allday.checked = !ac.startTime;
      form.ac_start.value = ac.startTime || '09:00';
      form.ac_end.value = ac.endTime || '';
      form.ac_remind.checked = Boolean(ac.remind);
      if (ac.remind) root.querySelector('[data-cr-remind]').closest('details').open = true;
    }
    syncTimes('ev'); syncTimes('ac'); syncVisibility();

    // ----- the activity's classes -----
    var studentRequest = 0;
    function syncStudent(selection) {
      var row = root.querySelector('[data-cr-student]');
      var select = form.ac_student;
      var one = !editingActivity && placesData && placesData.oneStudent && !selection.whole && selection.ids.length === 1;
      row.hidden = !one && !(editingActivity && editingActivity.studentId);
      if (editingActivity && editingActivity.studentId) {
        select.innerHTML = '<option value="' + editingActivity.studentId + '">' + esc(editingActivity.studentName || 'One student') + '</option>';
        select.value = String(editingActivity.studentId); select.disabled = true;
        root.querySelector('[data-cr-student]').closest('details').open = true;
        return;
      }
      select.innerHTML = '<option value="">Everyone in the class</option>';
      if (!one) return;
      var ask = ++studentRequest;
      fetch('/common/activities/students?classId=' + encodeURIComponent(selection.ids[0]), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (ask !== studentRequest || !d.success) return;
          select.innerHTML = '<option value="">Everyone in the class</option>' + d.students.map(function (st) { return '<option value="' + st.id + '">' + esc(st.name) + '</option>'; }).join('');
        }).catch(function () { /* the whole class stays chosen */ });
    }
    var forLoading = null;
    function ensureFor() { if (!forLoading) forLoading = loadFor(); return forLoading; }
    function loadFor() {
      var holder = root.querySelector('[data-cr-for]');
      return places().then(function (p) {
        placesData = p;
        if (p.failed) { holder.innerHTML = '<p class="cr-quiet">Classes could not load. Close this and try again.</p>'; return; }
        if (!p.wholeSchool && !p.classes.length) { holder.innerHTML = '<p class="cr-quiet">You can add activities once you have a class.</p>'; return; }
        holder.innerHTML = '';
        // Editing one activity that sits in several classes keeps all of them; one for a student stays on its student.
        forPicker = classPicker(holder, {
          classes: p.classes, wholeSchool: p.wholeSchool, single: false,
          onChange: function (sel) { syncStudent(sel); }
        });
        if (editingActivity) {
          if (editingActivity.studentId) { holder.innerHTML = '<p class="cr-quiet">For ' + esc(editingActivity.studentName || 'one student') + (editingActivity.classes && editingActivity.classes[0] ? ' in ' + esc(editingActivity.classes[0].name) : '') + '</p>'; forPicker = null; syncStudent({ whole: false, ids: [] }); }
          else forPicker.set(editingActivity.wholeSchool ? { whole: true } : { ids: editingActivity.classIds || [] });
        } else if (opts.classId && p.classes.some(function (c) { return c.id === Number(opts.classId); })) {
          forPicker.set({ ids: [Number(opts.classId)] });
        } else if (p.wholeSchool) {
          forPicker.set({ whole: true });
        } else if (p.classes.length === 1) {
          forPicker.set({ ids: [p.classes[0].id] });
        }
        var rem = root.querySelector('[data-cr-remind]');
        rem.hidden = !p.oneStudent;
      });
    }

    // ----- tabs -----
    function showTab(key, focusIt) {
      type = key;
      root.querySelectorAll('[data-cr-tab]').forEach(function (t) {
        var on = t.getAttribute('data-cr-tab') === key;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
      root.querySelectorAll('[data-cr-pane]').forEach(function (p) { p.hidden = p.getAttribute('data-cr-pane') !== key; });
      clearError();
      var titleText = editingEvent ? (editingEvent.kind === 'personal' ? 'Edit my event' : 'Edit event') : (editingActivity ? 'Edit activity' : (tabs.length === 1 && tabs[0].key === 'activity' ? 'Add activity' : 'Create'));
      root.querySelector('#cr-title').textContent = titleText;
      root.querySelector('.cr-tabs').hidden = tabs.length < 2;
      deleteBtn.hidden = !editing;
      if (key === 'activity') ensureFor();
      var focus = { event: 'ev_title', announcement: 'an_message', activity: 'ac_title', task: 'tk_title' }[key];
      setTimeout(function () { if (form[focus]) form[focus].focus(); }, 30);
    }
    root.querySelector('.cr-tabs').addEventListener('click', function (e) {
      var tab = e.target.closest('[data-cr-tab]');
      if (!tab) return;
      showTab(tab.getAttribute('data-cr-tab'));
      keep(viewerKey, tab.getAttribute('data-cr-tab'));
    });
    root.querySelector('.cr-tabs').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
      var keys = tabs.map(function (t) { return t.key; });
      var i = keys.indexOf(type);
      if (e.key === 'ArrowRight') i = (i + 1) % keys.length;
      else if (e.key === 'ArrowLeft') i = (i + keys.length - 1) % keys.length;
      else i = e.key === 'Home' ? 0 : keys.length - 1;
      e.preventDefault();
      showTab(keys[i]);
      keep(viewerKey, keys[i]);
      var el = root.querySelector('[data-cr-tab="' + keys[i] + '"]');
      if (el) el.focus();
    });

    // ----- save -----
    function body() {
      var v = function (name) { return form[name].value.trim(); };
      if (type === 'event') {
        var wholeDay = form.ev_allday.checked;
        var date = form.ev_date.value;
        var until = form.ev_until.value;
        if (!v('ev_title')) return { problem: 'Give the event a title.', field: form.ev_title };
        if (!date) return { problem: 'Pick a date.', field: form.ev_date };
        if (until && until < date) return { problem: 'The end date is before the start date.', field: form.ev_until };
        if (!wholeDay && !form.ev_start.value) return { problem: 'Pick a start time, or tick All day.', field: form.ev_start };
        if (!wholeDay && form.ev_end.value && (!until || until === date) && form.ev_end.value < form.ev_start.value) return { problem: 'The end time is before the start time.', field: form.ev_end };
        var personal = editingEvent ? editingEvent.kind === 'personal' : form.ev_visibility.value === 'personal';
        var base = personal ? '/common/calendar/personal' : '/common/calendar/events';
        return {
          url: editingEvent ? base + '/' + editingEvent.id : base,
          data: {
            title: v('ev_title'), date: date, endDate: until || date, allDay: wholeDay,
            startTime: wholeDay ? '' : form.ev_start.value, endTime: wholeDay ? '' : form.ev_end.value,
            location: v('ev_location'), details: v('ev_details'), visibility: form.ev_visibility.value,
            color: (form.querySelector('[name="ev_color"]:checked') || {}).value || 'teal',
            tagIds: pickers.event ? pickers.event.get() : [], notifyByEmail: personal ? false : form.ev_notify.checked
          },
          done: editingEvent ? 'Event updated' : 'Event added'
        };
      }
      if (type === 'announcement') {
        if (!v('an_message')) return { problem: 'Write the announcement first.', field: form.an_message };
        return { url: '/common/calendar/announcements', data: { message: v('an_message'), visibility: form.an_visibility.value, notifyByEmail: form.an_notify.checked }, done: 'Announcement posted' };
      }
      if (type === 'activity') {
        var allDay2 = form.ac_allday.checked;
        var date2 = form.ac_date.value;
        var until2 = form.ac_until.value;
        if (!v('ac_title')) return { problem: 'Give the activity a title.', field: form.ac_title };
        var forOne = editingActivity && editingActivity.studentId;
        var sel = forPicker ? forPicker.get() : { whole: false, ids: [] };
        if (!forOne) {
          if (!placesData || placesData.failed) return { problem: 'Classes could not load. Close this and try again.' };
          if (!sel.whole && !sel.ids.length) return { problem: 'Choose who the activity is for.', field: root.querySelector('[data-cr-for] input') };
          if (sel.ids.length > MAX_CLASSES) return { problem: 'Pick at most ' + MAX_CLASSES + ' classes. To reach everyone, choose Whole school.' };
        }
        if (!date2) return { problem: 'Pick a date.', field: form.ac_date };
        if (until2 && until2 < date2) return { problem: 'The end date is before the start date.', field: form.ac_until };
        if (!allDay2 && !form.ac_start.value) return { problem: 'Pick a start time, or tick All day.', field: form.ac_start };
        if (!allDay2 && form.ac_end.value && (!until2 || until2 === date2) && form.ac_end.value < form.ac_start.value) return { problem: 'The end time is before the start time.', field: form.ac_end };
        var data = {
          title: v('ac_title'), date: date2, endDate: until2 && until2 !== date2 ? until2 : '',
          startTime: allDay2 ? '' : form.ac_start.value, endTime: allDay2 ? '' : form.ac_end.value,
          location: v('ac_location'), details: v('ac_details'),
          remind: Boolean(placesData && placesData.oneStudent) && form.ac_remind.checked
        };
        if (editingActivity) data.id = editingActivity.id;
        if (forOne) { data.classId = editingActivity.classes && editingActivity.classes[0] ? editingActivity.classes[0].id : ''; data.studentId = editingActivity.studentId; }
        else if (form.ac_student.value) { data.classId = sel.ids[0]; data.studentId = Number(form.ac_student.value); }
        else if (sel.whole) data.wholeSchool = true;
        else data.classIds = sel.ids;
        return { url: '/common/activities/save', data: data, done: editingActivity ? 'Activity updated' : (sel.ids.length > 1 ? 'Activity added to ' + sel.ids.length + ' classes' : 'Activity added') };
      }
      var assignees = pickers.task ? pickers.task.get() : [];
      if (!v('tk_title') && !v('tk_details')) return { problem: 'Describe the task first.', field: form.tk_title };
      if (!assignees.length) return { problem: 'Assign it to at least one person. Type @ in the details, or search above.', field: root.querySelector('[data-cr-people="task"] input') };
      return {
        url: '/common/tasks',
        data: { title: v('tk_title'), details: v('tk_details'), assigneeIds: assignees, dueDate: form.tk_date.value, dueTime: form.tk_time.value, priority: (form.querySelector('[name="tk_priority"]:checked') || {}).value || 'normal' },
        done: 'Task sent'
      };
    }
    function save() {
      if (busy) return;
      clearError();
      var made = body();
      if (made.problem) { fail(made.problem, made.field); return; }
      busy = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving';
      var savedType = type;
      post(made.url, made.data).then(function () {
        keep(viewerKey, savedType);
        destroy();
        toast(made.done);
        if (opts.onSaved) { try { opts.onSaved(savedType); } catch (_e) { /* the caller refreshes itself */ } }
      }).catch(function (err) {
        busy = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
        fail(err.message);
      });
    }
    function remove() {
      var ask = editingActivity
        ? 'Delete "' + editingActivity.title + '"' + (editingActivity.classes && editingActivity.classes.length > 1 ? ' from all ' + editingActivity.classes.length + ' classes' : '') + '? This can\'t be undone.'
        : 'Delete "' + editingEvent.title + '"? This can\'t be undone.';
      var confirmFn = window.appConfirm ? window.appConfirm(ask, { ok: 'Delete', danger: true }) : Promise.resolve(window.confirm(ask));
      Promise.resolve(confirmFn).then(function (yes) {
        if (!yes) return;
        var url = editingActivity ? '/common/activities/' + editingActivity.id + '/delete'
          : '/common/calendar/' + (editingEvent.kind === 'personal' ? 'personal' : 'events') + '/' + editingEvent.id + '/delete';
        post(url, {}).then(function () {
          destroy();
          toast(editingActivity ? 'Activity deleted' : 'Event deleted');
          if (opts.onSaved) { try { opts.onSaved('delete'); } catch (_e) { /* ignore */ } }
        }).catch(function (err) { fail(err.message); });
      });
    }

    // ----- closing, keys -----
    var returnTo = document.activeElement;
    function onKey(e) {
      if (!document.body.contains(root)) return;
      if (e.key === 'Escape') {
        // A list that is open closes first (its own field handles the key); the next Esc closes the window.
        if (root.querySelector('.cr-menu:not([hidden]), .ws-menu:not([hidden])')) return;
        e.preventDefault(); destroy(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); return; }
      if (e.key === 'Tab') {
        var focusable = Array.prototype.filter.call(dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"]'), function (el) { return el.offsetParent !== null && el.tabIndex !== -1; });
        if (!focusable.length) return;
        var first = focusable[0]; var lastEl = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
      }
    }
    function destroy() {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      root.remove();
      if (current && current.root === root) current = null;
      if (returnTo && returnTo.focus && document.body.contains(returnTo)) { try { returnTo.focus(); } catch (_e) { /* ignore */ } }
    }
    document.addEventListener('keydown', onKey, true);
    root.addEventListener('mousedown', function (e) { if (e.target === root) destroy(); });
    root.querySelectorAll('[data-cr-close]').forEach(function (b) { b.addEventListener('click', destroy); });
    saveBtn.addEventListener('click', save);
    deleteBtn.addEventListener('click', remove);
    form.addEventListener('submit', function (e) { e.preventDefault(); save(); });
    form.addEventListener('input', function () { if (!errorEl.hidden) clearError(); });

    current = { root: root, destroy: destroy };
    // The tab: asked for, else the one used last, else the first.
    var keys = tabs.map(function (t) { return t.key; });
    var wanted = editing ? keys[0] : (opts.type && keys.indexOf(opts.type) !== -1 ? opts.type : (keys.indexOf(readKept(viewerKey)) !== -1 ? readKept(viewerKey) : keys[0]));
    showTab(wanted);
  }

  window.ManagiraCreate = { open: open, places: places };
})();
