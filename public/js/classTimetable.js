// The classroom's weekly schedule (Class Tools > Agenda & schedule > Schedule), drawn from the classroom's own data.
// classDashboard.part1.js keeps the state (the saved timetable, the draft being edited, the requests); this file only draws it
// and tells that code what the person did. One markup, two layouts (CSS container query in public/css/classTimetable.css):
// a week grid when there is room (periods down, days across) and a day-by-day list on narrow screens, so there is never a
// sideways scroll. Names and labels go in with textContent. Styles: public/css/classTimetable.css.
(function () {
  'use strict';

  var TONES = ['#0f766e', '#2563eb', '#7c3aed', '#b45309', '#db2777', '#16a34a', '#4f46e5', '#0891b2'];
  var BREAKS = ['Break', 'Lunch Break', 'Free Period', 'Assembly'];
  var ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    print: '<path d="M7 9V3h10v6"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    chevron: '<path d="M6 9l6 6 6-6"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  };

  var view = { pick: 0, timer: null, ro: null };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function icon(name, size) {
    var s = size || 16;
    var span = document.createElement('span');
    span.className = 'tt-ico';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
    return span;
  }
  function button(label, cls, iconName, onClick) {
    var b = el('button', 'tt-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (iconName) b.appendChild(icon(iconName, 16));
    b.appendChild(el('span', null, label));
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function clock(t) {
    if (!t) return '';
    var p = String(t).split(':');
    var h = Number(p[0]);
    if (!isFinite(h)) return String(t);
    return ((h % 12) || 12) + ':' + (p[1] || '00').slice(0, 2) + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function range(a, b) {
    var x = clock(a);
    var y = clock(b);
    // "8:30 – 9:20 AM" when both are in the same half of the day
    if (x.slice(-2) === y.slice(-2)) return x.slice(0, -3) + ' – ' + y;
    return x + ' – ' + y;
  }
  function hm(t) { return String(t || '').slice(0, 5); }
  function dayName(host, v) {
    var d = host.weekdays.filter(function (x) { return Number(x.value) === Number(v); })[0];
    return d ? d.label : 'Day ' + v;
  }

  // ---- what is today and what is on now (the school's own clock when public/js/managiraTime.js is there) ----
  function nowInfo() {
    var MT = window.ManagiraTime || null;
    var d = new Date();
    var weekday = ((d.getDay() + 6) % 7) + 1;
    var time = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    try {
      if (MT && MT.todayKey) {
        var k = MT.todayKey().split('-');
        weekday = ((new Date(+k[0], +k[1] - 1, +k[2]).getDay() + 6) % 7) + 1;
        if (MT.parts) { var p = MT.parts(d); if (p && p.timeKey) time = p.timeKey; }
      }
    } catch (_e) { /* the person's own clock stands */ }
    return { weekday: weekday, time: time };
  }

  // ---- one lesson, drawn as a chip ----
  function toneOf(host, value) {
    var i = -1;
    host.subjects.forEach(function (s, n) { if (String(s.subjectId) === String(value)) i = n; });
    return i < 0 ? '' : TONES[i % TONES.length];
  }
  function chip(host, value, withChevron) {
    var name = host.nameOf(value);
    var custom = String(value).indexOf('custom:') === 0;
    var c = el('span', 'tt-chip' + (custom ? ' is-soft' : ''));
    if (!custom) c.style.setProperty('--tone', toneOf(host, value) || TONES[0]);
    c.appendChild(el('span', 'tt-chip__name', name));
    if (!custom && host.markYours && host.isYours(value)) c.appendChild(el('span', 'tt-chip__tag', 'Yours'));
    if (withChevron) c.appendChild(icon('chevron', 14));
    return c;
  }

  // ---- the page ----
  function render(host) {
    var root = host.root;
    var focusKey = host.focusKey || (document.activeElement && root.contains(document.activeElement) ? document.activeElement.getAttribute('data-fk') : '');
    root.textContent = '';
    if (view.timer) { clearInterval(view.timer); view.timer = null; }
    if (view.ro) { view.ro.disconnect(); view.ro = null; }
    var wrap;
    if (!host.schedule && !host.isCreating) {
      wrap = empty(host);
      root.appendChild(wrap);
      return;
    }
    wrap = el('div', 'tt' + (host.isEditing ? ' is-editing' : '') + (host.busy ? ' is-busy' : ''));
    wrap.appendChild(bar(host));
    var days = host.isEditing ? host.activeDays : host.viewDays;
    if (!days.length) days = host.activeDays;
    var now = nowInfo();
    if (!days.some(function (d) { return Number(d.value) === view.pick; })) {
      var today = days.filter(function (d) { return Number(d.value) === now.weekday; })[0];
      view.pick = Number((today || days[0] || {}).value) || 0;
    }
    wrap.appendChild(grid(host, days, now));
    if (host.isEditing) wrap.appendChild(tools(host));
    else if (!host.canEdit) wrap.appendChild(el('p', 'tt-note', 'This schedule is view only for your role.'));
    root.appendChild(wrap);
    // One day at a time when the week would not fit with room to read (about 110px a day, 135px while editing); it follows the width the panel really has.
    var need = Math.max(440, host.isEditing ? 290 + days.length * 135 : 150 + days.length * 108);
    function fit() { wrap.classList.toggle('is-narrow', wrap.clientWidth < need); }
    fit();
    if (window.ResizeObserver) { view.ro = new ResizeObserver(fit); view.ro.observe(wrap); }
    markNow(wrap, host);
    if (!host.isEditing) view.timer = setInterval(function () { if (!wrap.isConnected) { clearInterval(view.timer); view.timer = null; return; } markNow(wrap, host); }, 60000);
    if (focusKey) {
      var again = root.querySelector('[data-fk="' + focusKey + '"]');
      if (again) { try { again.focus({ preventScroll: true }); } catch (_e) { again.focus(); } }
    }
  }

  function empty(host) {
    var box = el('div', 'tt-empty');
    var ic = el('div', 'tt-empty__icon');
    ic.appendChild(icon('calendar', 26));
    box.appendChild(ic);
    var actions = el('div', 'tt-empty__actions');
    if (host.previous && host.canEdit) {
      box.appendChild(el('h3', 'tt-empty__title', 'Use last term’s schedule?'));
      box.appendChild(el('p', 'tt-empty__text', 'There is a schedule for ' + host.previous.schoolYearLabel + ' · ' + host.previous.termName + '. Copy it to this term, or start a new one.'));
      var yes = button(host.busy === 'reuse' ? 'Copying…' : 'Use it again', 'is-primary', null, host.act.reuse);
      yes.disabled = Boolean(host.busy);
      var no = button('Start from scratch', '', null, host.act.create);
      no.disabled = Boolean(host.busy);
      actions.appendChild(yes); actions.appendChild(no);
    } else if (host.canEdit) {
      box.appendChild(el('h3', 'tt-empty__title', 'No schedule yet'));
      box.appendChild(el('p', 'tt-empty__text', 'Set up the week once: the subject for each period, Monday to Friday.'));
      actions.appendChild(button('Create schedule', 'is-primary', 'plus', host.act.create));
    } else {
      box.appendChild(el('h3', 'tt-empty__title', 'No schedule yet'));
      box.appendChild(el('p', 'tt-empty__text', 'The class teacher, a supervisor or a manager has not set up this class’s schedule yet.'));
    }
    if (actions.childNodes.length) box.appendChild(actions);
    return box;
  }

  function bar(host) {
    var b = el('div', 'tt-bar');
    var left = el('div', 'tt-bar__text');
    var right = el('div', 'tt-bar__actions');
    if (host.isEditing) {
      left.appendChild(el('strong', 'tt-bar__title', host.isCreating ? 'New schedule' : 'Editing schedule'));
      left.appendChild(el('span', 'tt-bar__hint', 'Tap a lesson to choose its subject. Period times apply to every day.'));
      var cancel = button('Cancel', '', null, host.act.cancel);
      cancel.disabled = Boolean(host.busy);
      var save = button(host.busy === 'save' ? 'Saving…' : 'Save', 'is-primary', null, host.act.save);
      save.disabled = Boolean(host.busy);
      save.setAttribute('data-fk', 'save');
      right.appendChild(cancel); right.appendChild(save);
    } else {
      if (host.updatedText) left.appendChild(el('span', 'tt-bar__meta', 'Last updated ' + host.updatedText));
      right.appendChild(button('Print', '', 'print', host.act.print));
      if (host.canEdit) {
        var edit = button('Edit schedule', 'is-primary', 'pencil', host.act.edit);
        edit.disabled = Boolean(host.busy);
        edit.setAttribute('data-fk', 'edit');
        right.appendChild(edit);
      }
    }
    b.appendChild(left); b.appendChild(right);
    return b;
  }

  function grid(host, days, now) {
    var g = el('div', 'tt-grid');
    g.setAttribute('role', 'table');
    g.setAttribute('aria-label', 'Weekly class schedule');
    g.style.setProperty('--tt-cols', String(days.length));
    var slots = host.slots;

    // Narrow screens: the days are a strip of tabs, one day shown at a time.
    var strip = el('div', 'tt-days');
    strip.setAttribute('role', 'tablist');
    strip.setAttribute('aria-label', 'Day of the week');
    days.forEach(function (d) {
      var t = el('button', 'tt-day' + (Number(d.value) === now.weekday ? ' is-today' : ''));
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('data-fk', 'day-' + d.value);
      t.setAttribute('aria-selected', Number(d.value) === view.pick ? 'true' : 'false');
      t.setAttribute('aria-label', d.label + (Number(d.value) === now.weekday ? ', today' : ''));
      t.appendChild(el('span', 'tt-day__short', String(d.label).slice(0, 3)));
      t.addEventListener('click', function () { view.pick = Number(d.value); paintPick(g); strip.querySelectorAll('.tt-day').forEach(function (x) { x.setAttribute('aria-selected', x === t ? 'true' : 'false'); }); });
      t.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        var all = Array.prototype.slice.call(strip.querySelectorAll('.tt-day'));
        var n = all[(all.indexOf(t) + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
        e.preventDefault(); n.focus(); n.click();
      });
      strip.appendChild(t);
    });
    g.appendChild(strip);

    var head = el('div', 'tt-row tt-row--head');
    head.setAttribute('role', 'row');
    var corner = el('div', 'tt-corner');
    corner.setAttribute('role', 'columnheader');
    corner.appendChild(el('span', 'tt-sr', 'Period'));
    head.appendChild(corner);
    days.forEach(function (d) {
      var h = el('div', 'tt-colhead' + (Number(d.value) === now.weekday ? ' is-today' : ''));
      h.setAttribute('role', 'columnheader');
      h.setAttribute('data-day', String(d.value));
      h.appendChild(el('span', 'tt-colhead__name', d.label));
      if (Number(d.value) === now.weekday) h.appendChild(el('span', 'tt-colhead__today', 'Today'));
      head.appendChild(h);
    });
    g.appendChild(head);

    slots.forEach(function (slot, i) {
      var row = el('div', 'tt-row');
      row.setAttribute('role', 'row');
      row.setAttribute('data-slot', String(i));
      var rh = el('div', 'tt-rowhead');
      rh.setAttribute('role', 'rowheader');
      var bad = hm(slot.endTime) <= hm(slot.startTime);
      if (host.isEditing) {
        var top = el('div', 'tt-rowhead__top');
        top.appendChild(el('span', 'tt-period', 'Period ' + (i + 1)));
        if (slots.length > 1) {
          var rm = el('button', 'tt-iconbtn is-danger');
          rm.type = 'button';
          rm.setAttribute('aria-label', 'Remove period ' + (i + 1));
          rm.title = 'Remove period ' + (i + 1);
          rm.setAttribute('data-fk', 'rmp-' + i);
          rm.appendChild(icon('trash', 16));
          rm.addEventListener('click', function () { host.act.removePeriod(i); });
          top.appendChild(rm);
        }
        rh.appendChild(top);
        var times = el('div', 'tt-times' + (bad ? ' is-bad' : ''));
        [['startTime', 'start'], ['endTime', 'end']].forEach(function (f) {
          var inp = el('input', 'tt-time');
          inp.type = 'time';
          inp.value = hm(slot[f[0]]);
          inp.setAttribute('aria-label', 'Period ' + (i + 1) + ' ' + f[1] + ' time');
          inp.setAttribute('data-fk', 'time-' + i + '-' + f[1]);
          if (bad) inp.setAttribute('aria-invalid', 'true');
          inp.addEventListener('change', function () { host.act.setTime(i, f[0], inp.value); });
          times.appendChild(inp);
        });
        rh.appendChild(times);
        if (bad) rh.appendChild(el('span', 'tt-bad', 'Ends before it starts'));
      } else {
        rh.appendChild(el('span', 'tt-period', 'Period ' + (i + 1)));
        rh.appendChild(el('span', 'tt-time-text', range(slot.startTime, slot.endTime)));
      }
      row.appendChild(rh);

      // A period that is the same break for every day reads as one band (view only).
      var values = days.map(function (d) { return host.cellValue(d.value, i); });
      var band = !host.isEditing && days.length > 1 && values[0] && String(values[0]).indexOf('custom:') === 0 && values.every(function (v) { return v === values[0]; });
      days.forEach(function (d, n) {
        var v = values[n];
        var cell = el('div', 'tt-cell' + (Number(d.value) === now.weekday ? ' is-today' : '') + (band ? (n === 0 ? ' tt-band' : ' tt-cell--skip') : ''));
        cell.setAttribute('role', 'cell');
        cell.setAttribute('data-day', String(d.value));
        cell.setAttribute('data-from', hm(slot.startTime));
        cell.setAttribute('data-to', hm(slot.endTime));
        cell.setAttribute('aria-label', d.label + ', period ' + (i + 1));
        if (host.isEditing) {
          var pick = el('button', 'tt-pick' + (v ? '' : ' is-empty'));
          pick.type = 'button';
          pick.setAttribute('data-fk', 'pick-' + d.value + '-' + i);
          pick.setAttribute('aria-haspopup', 'dialog');
          pick.setAttribute('aria-label', d.label + ', period ' + (i + 1) + ': ' + (v ? host.nameOf(v) : 'no lesson') + '. Change');
          if (v) pick.appendChild(chip(host, v, true));
          else { pick.appendChild(icon('plus', 16)); pick.appendChild(el('span', 'tt-pick__add', 'Add lesson')); }
          pick.addEventListener('click', function () { openPicker(host, d, i, pick); });
          cell.appendChild(pick);
        } else if (v) {
          cell.appendChild(chip(host, v, false));
        } else {
          cell.classList.add('is-none');
          cell.appendChild(el('span', 'tt-none', 'No lesson'));
        }
        row.appendChild(cell);
      });
      g.appendChild(row);
    });
    paintPick(g);
    return g;
  }

  // The chosen day on a narrow screen (the CSS ignores it where the whole week fits).
  function paintPick(g) {
    Array.prototype.forEach.call(g.querySelectorAll('.tt-cell'), function (c) { c.classList.toggle('is-picked', Number(c.getAttribute('data-day')) === view.pick); });
  }

  // Today's column and the period that is on now.
  function markNow(wrap, host) {
    var now = nowInfo();
    Array.prototype.forEach.call(wrap.querySelectorAll('.tt-cell'), function (c) {
      var on = Number(c.getAttribute('data-day')) === now.weekday && c.getAttribute('data-from') <= now.time && now.time < c.getAttribute('data-to');
      c.classList.toggle('is-now', on && !host.isEditing);
    });
  }

  // ---- editing tools under the grid: add a period, choose the days, delete ----
  function tools(host) {
    var box = el('div', 'tt-tools');
    var per = el('div', 'tt-tool');
    per.appendChild(el('span', 'tt-tool__label', 'Periods'));
    per.appendChild(button('Add period', '', 'plus', host.act.addPeriod));
    box.appendChild(per);
    var d = el('div', 'tt-tool');
    d.appendChild(el('span', 'tt-tool__label', 'Days in this schedule'));
    var chips = el('div', 'tt-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Days in this schedule');
    var on = {};
    host.activeDays.forEach(function (x) { on[x.value] = true; });
    host.weekdays.forEach(function (x) {
      var c = el('button', 'tt-daychip' + (on[x.value] ? ' is-on' : ''));
      c.type = 'button';
      c.setAttribute('aria-pressed', on[x.value] ? 'true' : 'false');
      c.setAttribute('data-fk', 'daychip-' + x.value);
      c.appendChild(on[x.value] ? icon('check', 14) : icon('plus', 14));
      c.appendChild(el('span', null, x.label));
      c.addEventListener('click', function () { if (on[x.value]) host.act.removeDay(x.value); else host.act.addDay(x.value); });
      chips.appendChild(c);
    });
    d.appendChild(chips);
    box.appendChild(d);
    if (!host.isCreating) {
      var del = el('div', 'tt-tool tt-tool--danger');
      var b = button(host.busy === 'delete' ? 'Deleting…' : 'Delete this schedule', 'is-danger-quiet', 'trash', host.act.remove);
      b.disabled = Boolean(host.busy);
      del.appendChild(el('span', 'tt-tool__hint', 'Removes the whole week for this term.'));
      del.appendChild(b);
      box.appendChild(del);
    }
    return box;
  }

  // ---- the subject picker: one small pop-up, the same on every screen (sheet on a phone) ----
  var dlg = null;
  function closePicker(restore) {
    if (!dlg) return;
    dlg.hidden = true;
    var back = dlg.__back;
    dlg.__back = null;
    if (restore && back && back.isConnected) back.focus();
  }
  function buildPicker() {
    var o = el('div', 'dlg-overlay tt-dialog');
    o.hidden = true;
    o.innerHTML = '<div class="dlg dlg--sm" role="dialog" aria-modal="true" aria-labelledby="ttPickTitle">'
      + '<div class="dlg-head"><div><h3 id="ttPickTitle" class="tt-dlg__title" style="margin:0"></h3><p class="tt-dlg__sub" data-tt-sub></p></div><button type="button" class="dlg-close" data-tt-x aria-label="Close">&times;</button></div>'
      + '<div class="dlg-body"><div class="tt-opts" data-tt-opts></div>'
      + '<form class="tt-other" data-tt-other novalidate><label class="tt-other__label" for="ttOther">Something else</label><div class="tt-other__row"><input id="ttOther" class="tt-other__input" maxlength="40" autocomplete="off" placeholder="For example: Homeroom"><button type="submit" class="tt-btn">Use</button></div></form></div>'
      + '<div class="dlg-foot tt-dlg__foot"><label class="tt-all"><input type="checkbox" data-tt-all> <span>Same for every day</span></label><button type="button" data-tt-x>Cancel</button></div>'
      + '</div>';
    document.body.appendChild(o);
    o.addEventListener('click', function (e) { if (e.target === o || e.target.closest('[data-tt-x]')) closePicker(true); });
    o.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); closePicker(true); return; }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(o.querySelectorAll('button, input'), function (x) { return !x.disabled && x.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    (window.__spaCleanup = window.__spaCleanup || []).push(function () { if (o.parentNode) o.parentNode.removeChild(o); dlg = null; });
    dlg = o;
  }
  function openPicker(host, day, slotIdx, trigger) {
    if (!dlg || !dlg.isConnected) buildPicker();
    var slot = host.slots[slotIdx];
    var current = host.cellValue(day.value, slotIdx);
    dlg.querySelector('#ttPickTitle').textContent = day.label + ' · Period ' + (slotIdx + 1);
    dlg.querySelector('[data-tt-sub]').textContent = range(slot.startTime, slot.endTime);
    var all = dlg.querySelector('[data-tt-all]');
    all.checked = false;
    var list = dlg.querySelector('[data-tt-opts]');
    list.textContent = '';
    function choose(value) {
      var every = all.checked;
      closePicker(false);
      host.act.setCell(day.value, slotIdx, value, every, 'pick-' + day.value + '-' + slotIdx);
    }
    function opt(label, value, tone, group) {
      var b = el('button', 'tt-opt' + (String(value) === String(current) ? ' is-on' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(value) === String(current) ? 'true' : 'false');
      var dot = el('span', 'tt-opt__dot');
      if (tone) dot.style.setProperty('--tone', tone); else dot.classList.add('is-soft');
      b.appendChild(dot);
      b.appendChild(el('span', 'tt-opt__name', label));
      if (String(value) === String(current)) b.appendChild(icon('check', 16));
      b.addEventListener('click', function () { choose(value); });
      group.appendChild(b);
      return b;
    }
    function section(title) { var g = el('div', 'tt-optgroup'); if (title) g.appendChild(el('div', 'tt-optgroup__title', title)); list.appendChild(g); return g; }
    var first = opt('No lesson', '', '', section(''));
    var subj = section(host.subjects.length ? 'Subjects' : '');
    host.subjects.forEach(function (s, n) { opt(s.subjectName, String(s.subjectId), TONES[n % TONES.length], subj); });
    if (!host.subjects.length) subj.appendChild(el('p', 'tt-dlg__empty', 'This class has no subjects yet.'));
    var extra = section('Breaks and other');
    var labels = BREAKS.slice();
    if (String(current).indexOf('custom:') === 0 && labels.indexOf(String(current).slice(7)) < 0) labels.push(String(current).slice(7));
    labels.forEach(function (name) { opt(name, 'custom:' + name, '', extra); });
    var form = dlg.querySelector('[data-tt-other]');
    var input = dlg.querySelector('#ttOther');
    input.value = '';
    form.onsubmit = function (e) {
      e.preventDefault();
      var v = input.value.trim().slice(0, 40);
      if (!v) { input.focus(); return; }
      choose('custom:' + v);
    };
    dlg.__back = trigger;
    var header = document.getElementById('top-header');
    dlg.style.top = header ? header.offsetHeight + 'px' : '0';
    dlg.hidden = false;
    var on = list.querySelector('.tt-opt.is-on') || first;
    setTimeout(function () { try { on.focus({ preventScroll: false }); } catch (_e) { on.focus(); } }, 30);
  }

  window.ManagiraTimetable = {
    render: render,
    reset: function () { view.pick = 0; },
    isDirty: function () { return typeof window.__ttIsDirty === 'function' ? window.__ttIsDirty() : false; },
  };
})();
