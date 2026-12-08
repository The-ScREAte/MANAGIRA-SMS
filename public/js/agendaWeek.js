// The week agenda drawn by the classroom (staff), the parent's child page and the student's own page.
// One header (Agenda, previous / next / Today, a filter, download and print), then one card per day with
// plain rows: a to-do has a tick box, anything else a dot. Everything typed by people goes in with
// textContent, never as HTML. Styles: public/css/classAgenda.css.
(function () {
  'use strict';

  var DAY_MS = 86400000;
  var TYPES = [
    { key: 'agenda', label: 'Agenda items' },
    { key: 'lessonnote', label: 'Lesson plans' },
    { key: 'homework', label: 'Homework' },
    { key: 'assessment', label: 'Tests and work' },
    { key: 'lesson', label: 'Schedule' },
    { key: 'event', label: 'Events' },
    { key: 'form', label: 'Forms', optional: true },
    { key: 'discussion', label: 'Discussions', optional: true },
    { key: 'bill', label: 'Bills', optional: true },
    { key: 'dayoff', label: 'Holidays' },
    { key: 'birthday', label: 'Birthdays', staff: true },
    { key: 'task', label: 'My tasks', staff: true },
  ];
  var RANK = { dayoff: 0, event: 1, assessment: 2, homework: 3, agenda: 3, task: 3, form: 3, discussion: 3, bill: 3, lessonnote: 4, lesson: 5, birthday: 9 };
  var D = window.ManagiraDue || null;   // public/js/dueMark.js: the one "Due" marker (absent: nothing changes)

  // Where an item comes from, said plainly on its row.
  function sourceOf(it) {
    if (it.layer === 'agenda' || it.layer === 'homework' || it.layer === 'task') return it.kind === 'note' ? 'Note' : 'To-do';
    if (it.layer === 'event' && it.kind === 'activity') return 'Activity';
    return { lessonnote: 'Lesson plan', assessment: 'Assessment', event: 'Event', dayoff: 'Holiday', form: 'Form', discussion: 'Discussion' }[it.layer] || '';
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function key(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(k, n) { var d = parse(k); d.setDate(d.getDate() + n); return key(d); }
  // School time (public/js/managiraTime.js): "today" and the day or clock time of a moment are the school's, not the phone's.
  var MT = window.ManagiraTime || null;
  function todayK() { return MT ? MT.todayKey() : key(new Date()); }
  function momentKey(v) { return MT ? (MT.dayKey(v) || key(new Date(v))) : key(new Date(v)); }
  function momentClock(v) { return MT ? MT.formatTime(v, { hour: 'numeric', minute: '2-digit' }) : new Date(v).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function momentHm(v) { if (MT) { var p = MT.parts(v); return p.timeKey; } return new Date(v).toTimeString().slice(0, 5); }
  function mondayOf(d) { if (typeof d === 'string') d = parse(d); var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return key(x); }
  function read(k) { try { return window.localStorage.getItem(k); } catch (_e) { return null; } }
  function write(k, v) { try { window.localStorage.setItem(k, v); } catch (_e) { /* the choice just isn't kept */ } }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function clock(t) {
    if (!t) return '';
    var p = String(t).split(':');
    var h = +p[0];
    return ((h % 12) || 12) + ':' + p[1] + (h < 12 ? ' AM' : ' PM');
  }
  var ICONS = {
    prev: '<path d="M15 18l-6-6 6-6"/>',
    next: '<path d="M9 6l6 6-6 6"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
    download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M5 20h14"/>',
    print: '<path d="M7 9V3h10v6"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    notes: '<path d="M12 7v14"/><path d="M16 12h2"/><path d="M16 8h2"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/><path d="M6 12h2"/><path d="M6 8h2"/>',
  };
  function icon(name, size) {
    var s = size || 18;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }
  function iconButton(name, label, cls) {
    var b = el('button', 'ag-iconbtn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = icon(name);
    return b;
  }

  // "- one", "* two" or "• three" lines of a note are a short list; anything else is a line of text.
  function noteBlock(text) {
    var wrap = el('div', 'ag-note');
    var list = null;
    String(text).split('\n').forEach(function (line) {
      var m = /^\s*(?:[-*•])\s+(.*)$/.exec(line);
      if (m) {
        if (!list) { list = el('ul'); wrap.appendChild(list); }
        list.appendChild(el('li', null, m[1]));
      } else if (line.trim()) {
        list = null;
        wrap.appendChild(el('p', null, line.trim()));
      }
    });
    return wrap;
  }

  // options: { root, feedUrl, mode: 'staff' | 'parent' | 'student', storageKey, title, fileName,
  //            canAdd, onAdd(dateKey), onEdit(item), onOpen(item) (an item with openable: true, e.g. a lesson plan), onTick(item, done) -> Promise,
  //            onMeta(meta), emptyText, initialStudent (a parent's page opened for one child), actions: [{ label, icon, show() -> boolean, onClick() }] (named buttons in the header, before the filter) }
  function mount(options) {
    var root = options.root;
    var mode = options.mode || 'parent';
    // layout 'week' (the classroom): the week as a list of days (a day strip on a phone), one obvious Add button, empty weeks say so once.
    var weekLayout = options.layout === 'week';
    var KEY_HIDDEN = 'mg:ag:hidden2:' + (options.storageKey || mode);
    // Each day lists the planning first, then a compact Schedule (the class timetable's periods). Schedule is on until someone unticks it.
    var hidden = new Set();
    try { var kept = read(KEY_HIDDEN); if (kept !== null) hidden = new Set(JSON.parse(kept || '[]')); } catch (_e) { hidden = new Set(); }
    var state = { week: mondayOf(todayK()), windows: [], inflight: {}, items: [], meta: {}, canTick: false, shared: true };
    var dueOnly = false;   // the header's Due soon chip: only what has a deadline
    var studentSel = Number(options.initialStudent) || 0;   // a parent with several children: 0 is all of them
    var hiddenSubjects = new Set();
    var expanded = new Set();   // days whose long list is open
    var types = TYPES.filter(function (t) { return mode === 'staff' || !t.staff; });

    root.textContent = '';
    root.classList.add('ag');
    if (weekLayout) root.classList.add('ag--week');
    var bar = el('div', 'ag-bar');
    var heading = el('div', 'ag-heading');
    var headLine = el('div', 'ag-heading__line');
    if (options.title !== false && !weekLayout) headLine.appendChild(el('h2', 'ag-heading__title', options.title || 'Agenda'));
    var range = el('span', 'ag-heading__range');
    range.setAttribute('aria-live', 'polite');
    headLine.appendChild(range);
    // "3 due soon": a quiet count of what is due within two days or overdue; a click shows only the deadlines.
    var dueChip = el('button', 'ag-duechip');
    dueChip.type = 'button';
    dueChip.hidden = true;
    dueChip.setAttribute('aria-pressed', 'false');
    headLine.appendChild(dueChip);
    heading.appendChild(headLine);
    if (options.hint) heading.appendChild(el('p', 'ag-hint', options.hint));
    var nav = el('div', 'ag-nav');
    var prev = iconButton('prev', 'Previous week');
    var next = iconButton('next', 'Next week');
    var today = el('button', 'ag-today', weekLayout ? 'This week' : 'Today');
    today.type = 'button';
    nav.appendChild(prev); nav.appendChild(today); nav.appendChild(next);
    var tools = el('div', 'ag-tools');
    var filterWrap = el('div', 'ag-filterwrap');
    var filterBtn = iconButton('filter', 'Choose what to show');
    filterBtn.appendChild(el('span', 'ag-showtxt', 'Show'));
    filterBtn.setAttribute('aria-haspopup', 'true');
    filterBtn.setAttribute('aria-expanded', 'false');
    var dot = el('span', 'ag-filterdot');
    dot.hidden = true;
    filterBtn.appendChild(dot);
    var pop = el('div', 'ag-filter');
    pop.hidden = true;
    pop.setAttribute('role', 'group');
    pop.setAttribute('aria-label', 'Filter the agenda');
    // The filter: what to show; for a parent with several children, which child; and the subjects in this view.
    function buildFilter() {
      pop.textContent = '';
      function group(title) { var h = el('div', 'ag-filter__title', title); pop.appendChild(h); }
      var kids = (state.meta && state.meta.children) || [];
      if (kids.length > 1 && !root.classList.contains('ag--pro')) {
        group('Student');
        [{ id: 0, name: 'All students' }].concat(kids).forEach(function (k) {
          var label = el('label', 'ag-filter__row');
          var radio = el('input');
          radio.type = 'radio'; radio.name = 'agStudent'; radio.value = String(k.id); radio.checked = studentSel === k.id;
          label.appendChild(radio); label.appendChild(el('span', null, k.name));
          pop.appendChild(label);
        });
      }
      group('Show');
      types.forEach(function (t) {
        // Forms, discussions and bills are listed only when this view has some.
        if (t.optional && !state.items.some(function (it) { return it.layer === t.key; })) return;
        var label = el('label', 'ag-filter__row');
        var box = el('input');
        box.type = 'checkbox';
        box.checked = !hidden.has(t.key);
        box.setAttribute('data-ag-type', t.key);
        label.appendChild(box);
        label.appendChild(el('span', null, t.label));
        pop.appendChild(label);
      });
      var subjects = [];
      state.items.forEach(function (it) { if (it.subject && subjects.indexOf(it.subject) === -1) subjects.push(it.subject); });
      subjects.sort();
      if (subjects.length > 1) {
        group('Subject');
        subjects.forEach(function (name) {
          var label = el('label', 'ag-filter__row');
          var box = el('input');
          box.type = 'checkbox'; box.checked = !hiddenSubjects.has(name); box.setAttribute('data-ag-subject', name);
          label.appendChild(box); label.appendChild(el('span', null, name));
          pop.appendChild(label);
        });
      }
    }
    filterWrap.appendChild(filterBtn); filterWrap.appendChild(pop);
    var download = iconButton('download', 'Download this week (CSV)');
    var print = iconButton('print', 'Print this week');
    // "+ Add": a small menu of what can be added (options.addItems: { label, hint, show(), onClick(dayKey) }), shown only while canAdd() says so.
    var addWrap = el('div', 'ag-addwrap');
    var addBtn = el('button', 'ag-add');
    addBtn.type = 'button';
    addBtn.setAttribute('aria-haspopup', 'true');
    addBtn.setAttribute('aria-expanded', 'false');
    addBtn.innerHTML = icon('plus', 16);
    addBtn.appendChild(el('span', null, weekLayout ? 'Add to agenda' : 'Add'));
    var addMenu = el('div', 'ag-menu');
    addMenu.hidden = true;
    addMenu.setAttribute('role', 'menu');
    addWrap.appendChild(addBtn); addWrap.appendChild(addMenu);
    function addDay() { var t = todayK(); return t >= state.week && t <= addDays(state.week, 6) ? t : state.week; }
    function closeAddMenu() { addMenu.hidden = true; addBtn.setAttribute('aria-expanded', 'false'); }
    function paintAddMenu() {
      var can = Boolean(options.canAdd && options.canAdd() && options.addItems && options.addItems.length);
      addWrap.hidden = !can;
      addMenu.textContent = '';
      if (!can) return;
      options.addItems.forEach(function (item) {
        if (item.show && !item.show()) return;
        var b = el('button', 'ag-menu__item');
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.appendChild(el('span', 'ag-menu__label', item.label));
        if (item.hint) b.appendChild(el('span', 'ag-menu__hint', item.hint));
        b.addEventListener('click', function () { closeAddMenu(); item.onClick(addDay()); });
        addMenu.appendChild(b);
      });
    }
    addBtn.addEventListener('click', function () {
      if (addMenu.hidden) { paintAddMenu(); addMenu.hidden = false; addBtn.setAttribute('aria-expanded', 'true'); var f = addMenu.querySelector('button'); if (f) f.focus(); }
      else closeAddMenu();
    });
    addMenu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(addMenu.querySelectorAll('button'));
      var i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    });
    // Named buttons the page adds to the header (the classroom's Lesson plans), each shown while its show() says so.
    var actionBtns = (options.actions || []).map(function (a) {
      var b = el('button', 'ag-actionbtn');
      b.type = 'button';
      b.innerHTML = icon(a.icon || 'notes', 16);
      b.appendChild(el('span', null, a.label));
      b.title = a.label;
      b.addEventListener('click', function () { a.onClick(); });
      tools.appendChild(b);
      return { el: b, action: a };
    });
    function paintActions() { actionBtns.forEach(function (x) { x.el.hidden = Boolean(x.action.show) && !x.action.show(); }); addWrap.hidden = !(options.canAdd && options.canAdd() && options.addItems && options.addItems.length); }
    tools.insertBefore(addWrap, tools.firstChild);
    paintActions();
    tools.appendChild(filterWrap); tools.appendChild(download); tools.appendChild(print);
    var controls = el('div', 'ag-controls');
    // A parent with several children: one compact switch, by first name (feature due_markers).
    var seg = el('div', 'ag-seg');
    seg.hidden = true;
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Child');
    var strip = el('div', 'ag-strip');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Day of the week');
    if (weekLayout) {
      // [<]  Dec 7 – 13, 2026  [>]  with "This week" and "3 due soon" under or beside it, then the tools.
      var wn = el('div', 'ag-weeknav');
      var mid = el('div', 'ag-weeknav__mid');
      var sub = el('div', 'ag-weeknav__sub');
      sub.appendChild(today); sub.appendChild(dueChip);
      mid.appendChild(range); mid.appendChild(sub);
      wn.appendChild(prev); wn.appendChild(mid); wn.appendChild(next);
      bar.appendChild(wn); bar.appendChild(tools);
    } else {
      controls.appendChild(seg); controls.appendChild(nav); controls.appendChild(tools);
      bar.appendChild(heading); bar.appendChild(controls);
    }
    var status = el('p', 'ag-status');
    status.setAttribute('role', 'status');
    var days = el('div', 'ag-days');
    root.appendChild(bar);
    if (weekLayout) root.appendChild(strip);
    root.appendChild(status); root.appendChild(days);
    // On a narrow panel the week is one day at a time (the strip picks it); the width the panel really has decides.
    var picked = '';
    var narrowRO = null;
    if (weekLayout) {
      var fitNarrow = function () { root.classList.toggle('ag--narrow', root.clientWidth < 640); };
      fitNarrow();
      if (window.ResizeObserver) { narrowRO = new ResizeObserver(fitNarrow); narrowRO.observe(root); }
    }

    function paintSeg() {
      var kids = (state.meta && state.meta.children) || [];
      var on = mode === 'parent' && kids.length > 1 && root.classList.contains('ag--pro');
      seg.hidden = !on;
      if (!on) return;
      seg.textContent = '';
      [{ id: 0, name: 'All' }].concat(kids).forEach(function (k) {
        var b = el('button', 'ag-seg__opt' + (studentSel === k.id ? ' is-on' : ''), k.id ? String(k.name).split(' ')[0] : 'All');
        b.type = 'button';
        b.setAttribute('aria-pressed', studentSel === k.id ? 'true' : 'false');
        b.addEventListener('click', function () { studentSel = k.id; paintSeg(); markFilter(); render(); });
        seg.appendChild(b);
      });
    }
    function markFilter() { dot.hidden = !(types.some(function (t) { return hidden.has(t.key); }) || hiddenSubjects.size || studentSel); }
    markFilter();

    function visible(it) {
      if (hidden.has(it.layer)) return false;
      if (it.subject && hiddenSubjects.has(it.subject)) return false;
      if (studentSel && (it.studentIds || []).indexOf(studentSel) === -1) return false;
      if (dueOnly && !(D && D.has(it))) return false;
      return true;
    }
    // A test belongs to the day it closes in the viewer's own time (so does anything else due at a moment).
    function startOf(it) { return D && D.has(it) ? D.dayOf(it) : (it.closes ? momentKey(it.closes) : it.date); }
    function endOf(it) { return D && D.has(it) ? D.dayOf(it) : (it.closes ? momentKey(it.closes) : (it.endDate || it.date)); }
    function itemsOn(dayKey) {
      return state.items.filter(function (it) { return visible(it) && startOf(it) <= dayKey && endOf(it) >= dayKey; })
        .sort(function (a, b) {
          var ra = RANK[a.layer] === undefined ? 6 : RANK[a.layer];
          var rb = RANK[b.layer] === undefined ? 6 : RANK[b.layer];
          // A holiday heads its day; then what has a deadline (by its time, a day with no time last); then the rest.
          if ((ra === 0 || rb === 0) && ra !== rb) return ra - rb;
          var da = Boolean(D && D.has(a));
          var db = Boolean(D && D.has(b));
          if (da !== db) return da ? -1 : 1;
          if (da && db) { var oa = D.order(a); var ob = D.order(b); if (oa !== ob) return oa - ob; }
          if (ra !== rb) return ra - rb;
          var ta = a.startTime || (a.closes ? momentHm(a.closes) : '');
          var tb = b.startTime || (b.closes ? momentHm(b.closes) : '');
          return ta < tb ? -1 : ta > tb ? 1 : String(a.title).localeCompare(String(b.title));
        });
    }
    function timeOf(it) {
      if (D && D.has(it)) return '';   // the Due marker already says when
      if (it.startTime) return clock(it.startTime) + (it.endTime ? ' – ' + clock(it.endTime) : '');
      if (it.closes) return 'Closes ' + momentClock(it.closes);
      return '';
    }

    // The day's timetable: a muted heading, then one thin line per period (time, subject); the first four, the rest behind a toggle (nothing is remembered).
    function schedule(periods) {
      var SHOW = 4;
      var box = el('div', 'ag-sched');
      var head = el('div', 'ag-sched__head', 'Schedule');
      // A tidy page keeps the timetable folded under a quiet "Schedule  Show" line (print always lists it).
      var fold = root.classList.contains('ag--pro');
      if (fold) {
        box.classList.add('is-collapsed');
        var tog = el('button', 'ag-sched__toggle', periods.length + (periods.length === 1 ? ' class' : ' classes'));
        tog.type = 'button';
        tog.setAttribute('aria-expanded', 'false');
        tog.addEventListener('click', function () { var open = box.classList.toggle('is-collapsed') === false; tog.setAttribute('aria-expanded', open ? 'true' : 'false'); });
        head.appendChild(tog);
      }
      box.appendChild(head);
      var ul = el('ul', 'ag-sched__list');
      periods.forEach(function (p, i) {
        var li = el('li', 'ag-sched__row' + (i >= SHOW ? ' is-extra' : ''));
        li.appendChild(el('span', 'ag-sched__time', timeOf(p)));
        li.appendChild(el('span', 'ag-sched__name', p.title));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      if (periods.length > SHOW) {
        var more = el('button', 'ag-more', 'Show ' + (periods.length - SHOW) + ' more');
        more.type = 'button';
        more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', function () {
          var on = more.getAttribute('aria-expanded') !== 'true';
          more.setAttribute('aria-expanded', on ? 'true' : 'false');
          more.textContent = on ? 'Show fewer' : 'Show ' + (periods.length - SHOW) + ' more';
          Array.prototype.forEach.call(ul.querySelectorAll('.ag-sched__row'), function (r, i) { if (i >= SHOW) r.classList.toggle('is-extra', !on); });
        });
        box.appendChild(more);
      }
      return box;
    }

    // The class's own name says nothing a person on that class's agenda doesn't know.
    function isClassName(text) {
      var m = state.meta || {};
      return Boolean(text) && (text === m.className || (m.classNames || []).indexOf(text) !== -1);
    }
    // `late`: a to-do from an earlier week, kept in view on today's card until it is ticked.
    function row(it, dayKey, late) {
      var li = el('li', 'ag-row ag-row--' + (it.kind === 'todo' || it.kind === 'task' ? 'todo' : 'plain') + ' tone-' + (it.tone || 'teal'));
      var isTodo = it.kind === 'todo' || it.kind === 'task';
      if (late) li.classList.add('ag-row--late');
      if (isTodo) {
        var box = el('button', 'ag-check' + (it.done ? ' is-on' : ''));
        box.type = 'button';
        box.setAttribute('role', 'checkbox');
        box.setAttribute('aria-checked', it.done ? 'true' : 'false');
        box.setAttribute('aria-label', (it.done ? 'Done: ' : 'Mark done: ') + it.title);
        box.innerHTML = icon('check', 14);
        var canTick = it.canTick === true && (mode === 'staff' || state.canTick) && (it.done ? it.canUntick !== false : true);
        if (!canTick) { box.disabled = true; box.classList.add('is-readonly'); }
        else box.addEventListener('click', function () { tick(it, box, li); });
        li.classList.toggle('is-done', Boolean(it.done));
        li.appendChild(box);
      } else {
        li.appendChild(el('span', 'ag-dot'));
      }
      var body = el('div', 'ag-body');
      if (it.link && mode !== 'staff') {
        // A test or work the child can open: its own page.
        var a = el('a', 'ag-row__title ag-row__link', it.title);
        a.href = it.link;
        body.appendChild(a);
      } else if (it.openable && options.onOpen) {
        // Opens the item read only (a lesson plan): a button, so the keyboard reaches it.
        var open = el('button', 'ag-row__title ag-row__link', it.title);
        open.type = 'button';
        open.setAttribute('aria-label', 'Open ' + it.title);
        open.addEventListener('click', function () { options.onOpen(it); });
        body.appendChild(open);
      } else {
        body.appendChild(el('div', 'ag-row__title', it.title));
      }
      var sub = [timeOf(it)].filter(Boolean);
      // A child's name on a row only while the page shows several children together.
      var who = !studentSel && ((state.meta && state.meta.children) || []).length > 1 && it.studentName ? it.studentName : '';
      var source = sourceOf(it);
      var due = D && D.has(it);
      if (due && source === 'To-do') source = '';   // the tick box and the flag already say it
      if (sub.length || it.subtitle || who || source || due || it.location) {
        var line = el('div', 'ag-sub');
        // The deadline comes first: a flag and "Due 3:00 PM" (quiet red-amber only when overdue or due today).
        if (due) {
          var tail = late ? parse(D.dayOf(it)).toLocaleDateString(undefined, { weekday: 'short' }) : '';
          line.appendChild(D.marker(it, { extra: tail }));
        }
        if (source) line.appendChild(el('span', 'ag-src', source));
        if (who) line.appendChild(el('span', 'ag-who', who));
        if (sub.length) line.appendChild(el('span', 'ag-time', sub[0]));
        if (it.location) line.appendChild(el('span', 'ag-place', it.location));
        // The source is already said once, in front.
        var subtitle = String(it.subtitle || '');
        if (source && subtitle.indexOf(source) === 0) subtitle = subtitle.slice(source.length).replace(/^\s*·\s*/, '');
        if (subtitle && !isClassName(subtitle)) line.appendChild(el('span', 'ag-sub__text', subtitle));
        body.appendChild(line);
      }
      if (it.note) body.appendChild(noteBlock(it.note));
      if (it.done && it.doneBy === 'guardian' && mode === 'student') body.appendChild(el('div', 'ag-progress', 'Marked done by a parent'));
      if (it.progress && typeof it.progress.total === 'number' && it.progress.total > 0) {
        body.appendChild(el('div', 'ag-progress', it.progress.done + ' of ' + it.progress.total + ' done'));
      }
      li.appendChild(body);
      if (it.editable && options.onEdit) {
        var edit = iconButton('pencil', 'Edit ' + it.title, 'ag-row__edit');
        edit.addEventListener('click', function () { options.onEdit(it); });
        li.appendChild(edit);
      }
      return li;
    }

    function tick(it, box, li) {
      var want = !it.done;
      it.done = want;
      box.classList.toggle('is-on', want);
      box.setAttribute('aria-checked', want ? 'true' : 'false');
      li.classList.toggle('is-done', want);
      box.disabled = true;
      Promise.resolve(options.onTick ? options.onTick(it, want) : null).then(function () {
        box.disabled = false;
        // a fresh read of this week shows who else has ticked
        state.windows = [];
      }).catch(function (error) {
        it.done = !want;
        box.classList.toggle('is-on', !want);
        box.setAttribute('aria-checked', !want ? 'true' : 'false');
        li.classList.toggle('is-done', !want);
        box.disabled = false;
        say(error && error.message ? error.message : 'That could not be saved. Try again.', true);
      });
    }

    function say(message, bad) {
      status.textContent = message || '';
      status.classList.toggle('is-bad', Boolean(bad));
      status.hidden = !message;
    }

    // What is still to do and already late, from before this week: kept in view on today's card until it is ticked (a test or a
    // discussion that has closed is never "overdue").
    function lateBefore(weekStart) {
      if (!D) return [];
      var now = new Date();
      return state.items.filter(function (it) {
        if (!visible(it) || !D.has(it) || it.done) return false;
        if (!(it.kind === 'todo' || it.kind === 'task' || (mode !== 'staff' && (it.layer === 'form' || it.layer === 'bill')))) return false;
        return D.dayOf(it) < weekStart && D.state(it, now) === 'overdue';
      }).sort(function (a, b) { return D.moment(a) - D.moment(b); });
    }
    // The header chip: how many open things are overdue or due within two days (the whole loaded window, not just this week).
    function paintChip() {
      if (!D) { dueChip.hidden = true; return; }
      var now = new Date();
      var n = 0;
      var saved = dueOnly;
      dueOnly = false;
      state.items.forEach(function (it) {
        if (!visible(it) || !D.has(it)) return;
        var s = D.state(it, now);
        if (s === 'done' || s === 'past') return;
        if (s === 'overdue' || D.daysAway(it, now) <= 2) n += 1;
      });
      dueOnly = saved;
      dueChip.hidden = !n && !dueOnly;
      dueChip.textContent = '';
      dueChip.appendChild(D.flagNode(13));
      dueChip.appendChild(document.createTextNode(n + ' due soon'));
      dueChip.classList.toggle('is-on', dueOnly);
      dueChip.setAttribute('aria-pressed', dueOnly ? 'true' : 'false');
      dueChip.title = dueOnly ? 'Show everything again' : 'Show only what has a deadline';
    }

    function render() {
      days.textContent = '';
      days.classList.remove('is-empty');
      var last = addDays(state.week, 6);
      var a = parse(state.week);
      var b = parse(last);
      var sameMonth = a.getMonth() === b.getMonth();
      range.textContent = a.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' – ' + (sameMonth ? b.getDate() : b.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })) + ', ' + b.getFullYear();
      var todayKey = todayK();
      var thisWeek = state.week === mondayOf(todayKey);
      if (weekLayout) {
        today.classList.toggle('is-current', thisWeek);
        today.setAttribute('aria-disabled', thisWeek ? 'true' : 'false');
        root.classList.toggle('is-thisweek', thisWeek);
      }
      var shown = 0;
      var models = [];
      for (var i = 0; i < 7; i++) {
        var dk = addDays(state.week, i);
        var all = itemsOn(dk);
        // A day off or a weekend shows no schedule.
        var closed = all.some(function (it) { return it.layer === 'dayoff'; });
        var list = all.filter(function (it) { return it.layer !== 'lesson'; });
        var periods = closed ? [] : all.filter(function (it) { return it.layer === 'lesson'; }).sort(function (a, b) { return String(a.startTime || '') < String(b.startTime || '') ? -1 : 1; });
        // Only school days, and a weekend day that has something on it.
        if (i >= 5 && !list.length) continue;
        var late = dk === todayKey ? lateBefore(state.week) : [];
        shown += list.length + periods.length + late.length;
        models.push({ dk: dk, list: list, periods: periods, late: late });
      }
      if (weekLayout && !shown) {
        // A week with nothing in it says so once, with the one thing to do.
        strip.hidden = true;
        var none = el('div', 'ag-empty');
        none.appendChild(el('div', 'ag-empty__title', dueOnly ? 'Nothing due this week' : 'Nothing planned this week'));
        none.appendChild(el('div', 'ag-empty__text', state.shared === false ? 'Your school isn’t sharing the agenda yet.' : (dueOnly ? 'No to-do or test has a deadline in these days.' : 'To-dos, notes, tests, lesson plans and events for this class appear here. Use Add to agenda to put the first one on it.')));
        days.classList.add('is-empty');
        days.appendChild(none);
        say('', false);
        paintChip();
        return;
      }
      strip.hidden = false;
      models.forEach(function (m) {
        var dk = m.dk;
        var list = m.list;
        var periods = m.periods;
        var late = m.late;
        var card = el('section', 'ag-day' + (dk === todayKey ? ' is-today' : ''));
        card.setAttribute('data-day', dk);
        var hid = 'ag-day-' + dk + '-' + Math.floor(Math.random() * 1e6);
        card.setAttribute('aria-labelledby', hid);
        var head = el('header', 'ag-day__head');
        var h = el('h3', 'ag-day__title', parse(dk).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }));
        h.id = hid;
        head.appendChild(h);
        if (dk === todayKey) head.appendChild(el('span', 'ag-day__today', 'Today'));
        if (options.canAdd && options.canAdd() && options.onAdd) {
          var add = el('button', 'ag-day__add');
          add.type = 'button';
          add.setAttribute('aria-label', 'Add to ' + h.textContent);
          add.innerHTML = icon('plus', 15);
          add.title = 'Add to ' + h.textContent;
          add.addEventListener('click', (function (day) { return function () { options.onAdd(day); }; })(dk));
          head.appendChild(add);
        }
        card.appendChild(head);
        // The classroom's week keeps each day's rows in a body of their own, beside the date.
        var into = card;
        if (weekLayout) { into = el('div', 'ag-day__body'); card.appendChild(into); }
        if (list.length || late.length) {
          var ul = el('ul', 'ag-list');
          var CAP = 5;
          var open = expanded.has(dk);
          var rows = late.map(function (it) { return { it: it, late: true }; }).concat(list.map(function (it) { return { it: it, late: false }; }));
          rows.forEach(function (x, i) { var r = row(x.it, dk, x.late); if (i >= CAP && !open) r.classList.add('is-extra'); ul.appendChild(r); });
          into.appendChild(ul);
          if (rows.length > CAP) {
            var more = el('button', 'ag-more', open ? 'Show fewer' : 'Show ' + (rows.length - CAP) + ' more');
            more.type = 'button';
            more.setAttribute('aria-expanded', open ? 'true' : 'false');
            more.addEventListener('click', (function (day) { return function () { if (expanded.has(day)) expanded.delete(day); else expanded.add(day); render(); }; })(dk));
            into.appendChild(more);
          }
        } else if (!periods.length) {
          into.appendChild(el('p', 'ag-day__empty', dueOnly ? 'Nothing due' : 'Nothing planned'));
        }
        if (periods.length) into.appendChild(schedule(periods));
        days.appendChild(card);
      });
      if (weekLayout) paintStrip(models, todayKey);
      if (!shown) say(state.shared === false ? 'Your school isn’t sharing the agenda yet.' : (dueOnly ? 'Nothing due this week.' : (options.emptyText || 'Nothing on the agenda this week.')), false);
      else say('', false);
      paintChip();
    }

    // The day strip (a phone shows one day at a time): each day with how much is on it; the chosen one is the day shown.
    function paintStrip(models, todayKey) {
      var keys = models.map(function (m) { return m.dk; });
      if (keys.indexOf(picked) === -1) picked = keys.indexOf(todayKey) !== -1 ? todayKey : keys[0];
      strip.textContent = '';
      models.forEach(function (m) {
        var d = parse(m.dk);
        var n = m.list.length + m.late.length;
        var b = el('button', 'ag-strip__day' + (m.dk === todayKey ? ' is-today' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', m.dk === picked ? 'true' : 'false');
        b.setAttribute('aria-label', d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + (m.dk === todayKey ? ', today' : '') + ', ' + (n ? n + (n === 1 ? ' item' : ' items') : 'nothing planned'));
        b.appendChild(el('span', 'ag-strip__dow', d.toLocaleDateString(undefined, { weekday: 'short' })));
        b.appendChild(el('span', 'ag-strip__num', String(d.getDate())));
        b.appendChild(el('span', 'ag-strip__n' + (n ? ' has' : ''), n ? String(n) : ''));
        b.addEventListener('click', function () { picked = m.dk; paintPicked(); });
        strip.appendChild(b);
      });
      paintPicked();
    }
    function paintPicked() {
      Array.prototype.forEach.call(strip.querySelectorAll('.ag-strip__day'), function (b, i) { b.setAttribute('aria-pressed', 'false'); });
      var cards = days.querySelectorAll('.ag-day');
      Array.prototype.forEach.call(cards, function (c, i) {
        var on = c.getAttribute('data-day') === picked;
        c.classList.toggle('is-picked', on);
        var b = strip.children[i];
        if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    // ---- data: three weeks at a time, kept, refreshed quietly ----
    var FRESH_MS = 45 * 1000;
    function windowFor(week) { return { from: addDays(week, -7), to: addDays(week, 14) }; }
    function covering(week) {
      var from = week;
      var to = addDays(week, 7);
      for (var i = 0; i < state.windows.length; i++) if (state.windows[i].from <= from && state.windows[i].to >= to) return state.windows[i];
      return null;
    }
    function fetchWindow(w, fresh) {
      var k = w.from + '|' + w.to;
      if (state.inflight[k] && !fresh) return state.inflight[k];
      var url = options.feedUrl + (options.feedUrl.indexOf('?') === -1 ? '?' : '&') + 'start=' + w.from + '&end=' + w.to + (fresh ? '&fresh=1' : '');
      var p = fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) {
          return r.json().catch(function () { return null; }).then(function (d) {
            if (!r.ok || !d || !d.success) throw new Error((d && (d.error || d.message)) || 'The agenda could not load. Try again.');
            return d;
          });
        })
        .then(function (d) {
          state.meta = d.meta || state.meta;
          root.classList.toggle('ag--pro', Boolean(state.meta && state.meta.dueMarkers));
          paintSeg();
          state.canTick = d.canTick === true;
          state.shared = d.shared !== false;
          state.windows = state.windows.filter(function (x) { return x.from !== w.from || x.to !== w.to; });
          // Staff only watch a form that families fill in: it is never "overdue" for them.
          if (mode === 'staff') (d.items || []).forEach(function (it) { if (it.layer === 'form') it.watch = true; });
          state.windows.push({ from: w.from, to: w.to, at: Date.now(), items: d.items || [] });
          if (state.windows.length > 4) state.windows.shift();
          if (options.onMeta) options.onMeta(state.meta);
          paintActions();
          return d.items || [];
        })
        .then(function (v) { delete state.inflight[k]; return v; }, function (e) { delete state.inflight[k]; throw e; });
      state.inflight[k] = p;
      return p;
    }
    var loadToken = 0;
    function load(fresh) {
      var token = ++loadToken;
      var kept = fresh ? null : covering(state.week);
      if (kept) {
        state.items = kept.items;
        render();
        if (Date.now() - kept.at > FRESH_MS) {
          fetchWindow({ from: kept.from, to: kept.to }, false).then(function (items) {
            if (token === loadToken && JSON.stringify(items) !== JSON.stringify(state.items)) { state.items = items; render(); }
          }).catch(function () { /* the kept copy stays */ });
        }
        return Promise.resolve();
      }
      days.setAttribute('aria-busy', 'true');
      days.classList.add('is-loading');
      if (!state.items.length) say('Loading…', false);
      return fetchWindow(windowFor(state.week), Boolean(fresh)).then(function (items) {
        if (token !== loadToken) return;
        state.items = items;
        render();
      }).catch(function (error) {
        if (token !== loadToken) return;
        days.textContent = '';
        say(error.message, true);
      }).then(function () {
        days.removeAttribute('aria-busy');
        days.classList.remove('is-loading');
      });
    }
    function go(weekKey) { state.week = weekKey; picked = ''; load(false); }

    prev.addEventListener('click', function () { go(addDays(state.week, -7)); });
    next.addEventListener('click', function () { go(addDays(state.week, 7)); });
    today.addEventListener('click', function () { go(mondayOf(todayK())); });
    dueChip.addEventListener('click', function () { dueOnly = !dueOnly; render(); });
    filterBtn.addEventListener('click', function () {
      if (pop.hidden) buildFilter();
      pop.hidden = !pop.hidden;
      filterBtn.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
    });
    pop.addEventListener('change', function (e) {
      var radio = e.target.closest('input[name="agStudent"]');
      if (radio) { studentSel = Number(radio.value) || 0; markFilter(); render(); return; }
      var subject = e.target.closest('[data-ag-subject]');
      if (subject) { if (subject.checked) hiddenSubjects.delete(subject.getAttribute('data-ag-subject')); else hiddenSubjects.add(subject.getAttribute('data-ag-subject')); markFilter(); render(); return; }
      var box = e.target.closest('[data-ag-type]');
      if (!box) return;
      if (box.checked) hidden.delete(box.getAttribute('data-ag-type')); else hidden.add(box.getAttribute('data-ag-type'));
      write(KEY_HIDDEN, JSON.stringify(Array.from(hidden)));
      markFilter();
      render();
    });
    function onDocClick(e) {
      if (!pop.hidden && !filterWrap.contains(e.target)) { pop.hidden = true; filterBtn.setAttribute('aria-expanded', 'false'); }
      if (!addMenu.hidden && !addWrap.contains(e.target)) closeAddMenu();
    }
    function onDocKey(e) {
      if (e.key !== 'Escape') return;
      if (!pop.hidden) { pop.hidden = true; filterBtn.setAttribute('aria-expanded', 'false'); filterBtn.focus(); }
      if (!addMenu.hidden) { closeAddMenu(); addBtn.focus(); }
    }
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKey);

    // ---- CSV (what is shown this week) ----
    function safeCell(value) {
      var v = String(value === null || value === undefined ? '' : value);
      if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
      return '"' + v.replace(/"/g, '""') + '"';
    }
    function csv() {
      var lines = [['Date', 'Day', 'Type', 'Title', 'For', 'Time', 'Due', 'Note', 'Done'].map(safeCell).join(',')];
      for (var i = 0; i < 7; i++) {
        var dk = addDays(state.week, i);
        itemsOn(dk).forEach(function (it) {
          var type = { agenda: it.kind === 'todo' ? 'To do' : 'Note', activity: 'Activity', homework: 'Homework', assessment: 'Test or work', lesson: 'Schedule', lessonnote: 'Lesson plan', event: it.kind === 'activity' ? 'Activity' : 'Event', dayoff: 'Holiday', birthday: 'Birthday', task: 'Task', form: 'Form', discussion: 'Discussion', bill: 'Bill' }[it.layer] || it.layer;
          var done = it.kind === 'todo' || it.kind === 'task' ? (it.done ? 'Yes' : 'No') : '';
          lines.push([dk, parse(dk).toLocaleDateString('en-US', { weekday: 'long' }), type, it.title, [it.studentName, it.subtitle, it.location].filter(Boolean).join(' · '), timeOf(it), D && D.has(it) ? D.text(it) : '', String(it.note || '').replace(/\n/g, ' '), done].map(safeCell).join(','));
        });
      }
      return lines.join('\r\n');
    }
    download.addEventListener('click', function () {
      var blob = new Blob(['﻿' + csv()], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (options.fileName || 'agenda') + '-' + state.week + '.csv';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    });

    // ---- print: a clean copy of the week alone on the page ----
    var sheet = null;
    function removeSheet() {
      document.documentElement.classList.remove('ag-printing');
      if (sheet && sheet.parentNode) sheet.parentNode.removeChild(sheet);
      sheet = null;
    }
    print.addEventListener('click', function () {
      removeSheet();
      sheet = el('div', 'ag-sheet ag');
      var h = el('div', 'ag-sheet__head');
      h.appendChild(el('strong', null, (options.printTitle || options.title || 'Agenda')));
      h.appendChild(el('span', null, range.textContent));
      sheet.appendChild(h);
      var copy = days.cloneNode(true);
      copy.className = 'ag-days';
      // A lesson plan's title is a button on screen; on paper it is plain text.
      Array.prototype.forEach.call(copy.querySelectorAll('.ag-row__link'), function (b) { var d = document.createElement('div'); d.className = 'ag-row__title'; d.textContent = b.textContent; b.replaceWith(d); });
      Array.prototype.forEach.call(copy.querySelectorAll('.ag-extra, .is-extra'), function (n) { n.classList.remove('is-extra'); });
      Array.prototype.forEach.call(copy.querySelectorAll('.is-collapsed'), function (n) { n.classList.remove('is-collapsed'); });
      Array.prototype.forEach.call(copy.querySelectorAll('button'), function (b) { if (!b.classList.contains('ag-check')) b.remove(); else { b.removeAttribute('aria-label'); } });
      sheet.appendChild(copy);
      document.body.appendChild(sheet);
      document.documentElement.classList.add('ag-printing');
      window.addEventListener('afterprint', removeSheet, { once: true });
      setTimeout(function () { window.print(); }, 30);
    });

    load(false);
    var api = {
      refresh: function () { state.windows = []; return load(true); },
      week: function () { return state.week; },
      meta: function () { return state.meta; },
      go: go,
      destroy: function () {
        if (narrowRO) narrowRO.disconnect();
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onDocKey);
        removeSheet();
      },
      activate: function () { load(false); },
    };
    return api;
  }

  window.ManagiraAgenda = { mount: mount, TYPES: TYPES };
})();
