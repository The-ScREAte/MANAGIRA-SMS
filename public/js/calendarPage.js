  (function () {
    const root = document.querySelector('[data-cal]');
    if (!root || root.dataset.ready === '1' || !window.FullCalendar) return;
    root.dataset.ready = '1';
    const W = window.Workspace;
    const canPublish = root.dataset.canPublish === '1';
    const hasWebsite = root.dataset.hasWebsite === '1';
    // The one Create pop-up (feature unified_create): its tabs follow what this person may do.
    const createOn = root.dataset.create === '1' && Boolean(window.ManagiraCreate);
    const createOpts = (extra) => Object.assign({
      canPublish, canEvent: canPublish, canAnnounce: root.dataset.canAnnounce === '1', canActivity: root.dataset.canActivity === '1',
      hasWebsite, viewer: root.dataset.viewer || '', onSaved: refresh,
    }, extra || {});
    const peek = document.querySelector('[data-cal-peek]');
    // Calendars the person has switched off in the sidebar (remembered in this browser).
    const HIDDEN_KEY = 'cal:hidden-layers';
    const hidden = new Set((() => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]'); } catch (_e) { return []; } })());
    const saveHidden = () => { try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden])); } catch (_e) { /* ignore */ } };
    let syncState = {};
    // Everything loaded for the visible range; the calendar only shows layers that are switched on.
    let feedCache = { key: null, items: [] };
    let useCache = false;
    // Google, Outlook and subscribed calendars arrive on their own, so nothing waits for them.
    let outsideCache = { key: null, items: [] };
    let outsideFromCache = false;
    const COLOR = { teal: '#0f766e', blue: '#2563eb', violet: '#7c3aed', amber: '#d97706', rose: '#e11d48', green: '#16a34a', slate: '#475569' };
    const PALETTE = ['#0ea5e9', '#f97316', '#84cc16', '#ec4899', '#14b8a6', '#a855f7'];
    const D = window.ManagiraDue || null;   // public/js/dueMark.js (feature due_markers)
    // School time (public/js/managiraTime.js): the school's clock as a local Date (FullCalendar's `now`), and its zone name.
    const schoolNow = () => { const T = window.ManagiraTime; if (!T) return new Date(); const p = T.parts(); return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); };
    const schoolZone = () => (window.ManagiraTime && window.ManagiraTime.zone()) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const SOURCE_LABEL = { assessment: 'Test or work', form: 'Form', discussion: 'Discussion' };
    const KIND_LABEL = { deadline: 'Deadline', activity: 'Activity', event: 'School event', personal: 'Personal event', announcement: 'Announcement', task: 'Task', lesson: 'Class', trip: 'Bus run', birthday: 'Birthday', external: 'Connected calendar' };
    const VIS_LABEL = { org: 'Staff only', both: hasWebsite ? 'Staff, parents & website' : 'Staff & parents', public: 'Website only', personal: 'Only you and people you tag' };
    const layerColor = {};
    const colorOf = (ev) => {
      const p = ev.extendedProps;
      if (layerColor[p.layer]) return layerColor[p.layer];
      if (p.kind === 'deadline') return '#d92d20';
      if (p.kind === 'announcement') return '#9333ea';
      if (p.kind === 'task') return p.priority === 'high' ? '#dc2626' : '#0369a1';
      if (p.kind === 'lesson') return '#b45309';
      if (p.kind === 'trip') return '#0369a1';
      return COLOR[p.color] || COLOR.teal;
    };
    const fmtWhen = (ev) => {
      const opts = { weekday: 'short', month: 'short', day: 'numeric' };
      const t = { hour: 'numeric', minute: '2-digit' };
      // A deadline says "Due 3:00 PM", the same words as everywhere else.
      if (D && ev.extendedProps && D.has(ev.extendedProps)) return `${ev.start.toLocaleDateString(undefined, opts)} · ${D.text(ev.extendedProps)}`;
      if (ev.allDay) {
        const s = ev.start.toLocaleDateString(undefined, opts);
        if (ev.end) {
          const last = new Date(ev.end); last.setDate(last.getDate() - 1);
          if (last > ev.start) return `${s} – ${last.toLocaleDateString(undefined, opts)}`;
        }
        return `${s} · All day`;
      }
      const s = `${ev.start.toLocaleDateString(undefined, opts)} · ${ev.start.toLocaleTimeString(undefined, t)}`;
      return ev.end ? `${s} – ${ev.end.toLocaleTimeString(undefined, t)}` : s;
    };

    // The calendar's height: from its top to the bottom of the window, in the page's own
    // pixels (the app zooms pages, so a screen pixel is measured first).
    const calendarEl = document.getElementById('calendar');
    function fitHeight() {
      if (window.matchMedia('(max-width: 640px)').matches) return 'auto';
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:100px;visibility:hidden';
      document.body.appendChild(probe);
      const scale = (probe.getBoundingClientRect().height / 100) || 1;
      probe.remove();
      const top = calendarEl.getBoundingClientRect().top + window.scrollY;
      return Math.max(480, Math.floor((window.innerHeight - top - 18) / scale));
    }
    // A copy of what each range showed, kept for this tab only, per person.
    const KEPT_PREFIX = `cal:feed:${root.dataset.viewer || ''}:`;
    function readKept(key) {
      try {
        const kept = JSON.parse(sessionStorage.getItem(KEPT_PREFIX + key) || 'null');
        return kept && Date.now() - kept.at < 30 * 60 * 1000 ? kept.items : null;
      } catch (_e) { return null; }
    }
    function keep(key, items) {
      try { sessionStorage.setItem(KEPT_PREFIX + key, JSON.stringify({ at: Date.now(), items })); } catch (_e) { /* full or blocked: it just loads */ }
    }
    // After drawing, measure where the calendar really ends and size it to end at the bottom of
    // the window (the page zoom makes a first guess land a little off).
    function fitToWindow() {
      if (!document.body.contains(calendarEl)) return;
      if (window.matchMedia('(max-width: 640px)').matches) { calendar.setOption('height', 'auto'); return; }
      const current = calendar.getOption('height');
      const box = calendarEl.getBoundingClientRect();
      if (typeof current !== 'number' || !box.height) { calendar.setOption('height', fitHeight()); return; }
      const wanted = window.innerHeight - (box.top + window.scrollY) - 14;
      const next = Math.max(480, Math.round(wanted * (current / box.height)));
      if (Math.abs(next - current) > 2) calendar.setOption('height', next);
    }
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(fitToWindow, 150);
    });

    const isPhone = window.matchMedia('(max-width: 640px)').matches;
    let selectedDay = null;
    const dayBox = document.querySelector('[data-cal-day]');
    const calendar = new FullCalendar.Calendar(calendarEl, {
      initialView: 'dayGridMonth',
      initialDate: root.dataset.initialDate || undefined,
      headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay,listMonth' },
      buttonText: { today: 'Today', month: 'Month', week: 'Week', day: 'Day', list: 'Agenda' },
      height: fitHeight(),
      firstDay: 1,
      nowIndicator: true,
      // The school's clock and day for the Today highlight and the now line (public/js/managiraTime.js): wall-clock of the school as a local Date.
      now: () => schoolNow(),
      dayMaxEvents: isPhone ? 2 : true,
      moreLinkContent: (a) => (isPhone ? `+${a.num}` : `+${a.num} more`),
      dayHeaderFormat: isPhone ? { weekday: 'narrow' } : undefined,
      eventDisplay: 'block',
      navLinks: !isPhone,
      dateClick: (info) => { if (isPhone && info.view.type === 'dayGridMonth') { selectedDay = info.dateStr.slice(0, 10); renderDay(); } },
      datesSet: (info) => {
        hidePeek();
        if (!isPhone) return;
        const t = W.dateKey(schoolNow());
        const cur = W.dateKey(info.view.currentStart);
        selectedDay = info.view.type === 'dayGridMonth' ? (t.slice(0, 7) === cur.slice(0, 7) ? t : cur) : null;
        renderDay();
      },
      selectable: !!document.querySelector('[data-cal-create]'),
      selectMirror: true,
      editable: true,
      slotMinTime: '06:00:00',
      slotMaxTime: '21:00:00',
      scrollTime: '08:00:00',
      slotDuration: '00:30:00',
      businessHours: { daysOfWeek: [1, 2, 3, 4, 5], startTime: '08:00', endTime: '16:00' },
      eventTimeFormat: { hour: 'numeric', minute: '2-digit', meridiem: 'short' },
      events: (info, success, failure) => {
        const key = `${info.startStr.slice(0, 10)}|${info.endStr.slice(0, 10)}`;
        const deliver = (items) => {
          feedCache = { key, items };
          success(items.filter((it) => !hidden.has(it.extendedProps.layer)));
        };
        if (useCache && feedCache.key === key) { useCache = false; deliver(feedCache.items); return; }
        useCache = false;
        // The last copy of this range seen in this tab shows at once; the latest replaces it
        // when it arrives (only if anything changed), so opening the calendar never starts blank.
        const kept = readKept(key);
        // First load: use the request the page started early, when it covers this range.
        const early = window.__calPrefetch;
        window.__calPrefetch = null;
        const from = info.startStr.slice(0, 10);
        const to = info.endStr.slice(0, 10);
        const request = early && early.start <= from && early.end >= to
          ? early.items
          : fetch(`/common/calendar/feed?start=${from}&end=${to}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then((r) => { if (!r.ok) throw new Error('feed'); return r.json(); });
        if (kept) {
          deliver(kept);
          request.then((fresh) => {
            keep(key, fresh);
            if (JSON.stringify(fresh) === JSON.stringify(kept)) return;
            feedCache = { key, items: fresh };
            useCache = true;
            calendar.refetchEvents();
          }).catch(() => {});
          return;
        }
        request
          .then((items) => { keep(key, items); deliver(items); })
          .catch((err) => { failure(err); W.toast('The calendar could not load. Try again.'); });
      },
      eventSources: [{
        id: 'outside',
        events: (info, success) => {
          const from = info.startStr.slice(0, 10);
          const to = info.endStr.slice(0, 10);
          const key = `${from}|${to}`;
          const deliver = (items) => { outsideCache = { key, items }; success(items.filter((it) => !hidden.has(it.extendedProps.layer))); };
          if (outsideFromCache && outsideCache.key === key) { outsideFromCache = false; deliver(outsideCache.items); return; }
          outsideFromCache = false;
          const zone = encodeURIComponent(schoolZone());
          fetch(`/common/calendar/feed/outside?start=${from}&end=${to}&tz=${zone}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
            .then((r) => r.json())
            .then((d) => deliver((d && d.items) || []))
            .catch(() => deliver([]));
        },
      }],
      eventsSet: () => { renderSide(); renderDay(); },
      eventDidMount: (info) => {
        const p = info.event.extendedProps;
        // A deadline shows a small "Due" tag in front of its title.
        if (D && p.kind === 'deadline') {
          const title = info.el.querySelector('.fc-event-title') || info.el.querySelector('.fc-list-event-title a') || info.el.querySelector('.fc-list-event-title');
          if (title && !title.querySelector('.cal-due-tag')) title.insertAdjacentHTML('afterbegin', `<span class="cal-due-tag">${D.flag(10)}Due</span>`);
        }
        if (layerColor[p.layer]) info.el.style.setProperty('--c', layerColor[p.layer]);
        info.el.setAttribute('title', (p.owner ? p.owner + ' · ' : '') + info.event.title);
      },
      select: (info) => {
        hidePeek();
        if (createOn) W.open(createOpts({ start: info.start, end: info.end, allDay: info.allDay }));
        else W.open({ type: 'event', canPublish, hasWebsite, start: info.start, end: info.end, allDay: info.allDay, onSaved: refresh });
        calendar.unselect();
      },
      eventClick: (info) => {
        info.jsEvent.preventDefault();
        showPeek(info.event, info.el);
      },
      eventDrop: (info) => moveEvent(info),
      eventResize: (info) => moveEvent(info),
    });
    calendar.render();
    // Leaving the page (a swap): FullCalendar keeps the whole month in memory until it is destroyed.
    (window.__spaCleanup = window.__spaCleanup || []).push(function () { try { calendar.destroy(); } catch (e) { /* already gone */ } });
    requestAnimationFrame(fitToWindow);

    function refresh() {
      // A change just made must show: the copy kept for this tab is dropped first.
      try { Object.keys(sessionStorage).filter((k) => k.indexOf(KEPT_PREFIX) === 0).forEach((k) => sessionStorage.removeItem(k)); } catch (_e) { /* nothing kept */ }
      calendar.refetchEvents();
    }

    async function moveEvent(info) {
      const ev = info.event;
      const p = ev.extendedProps;
      const start = ev.start;
      let end = ev.end;
      const body = { moveOnly: true, allDay: ev.allDay, date: W.dateKey(start) };
      if (ev.allDay) {
        const last = end ? new Date(end) : new Date(start);
        if (end) last.setDate(last.getDate() - 1);
        body.endDate = W.dateKey(last);
      } else {
        if (!end) { end = new Date(start); end.setHours(end.getHours() + 1); }
        body.startTime = W.timeKey(start);
        body.endTime = W.timeKey(end);
        body.endDate = W.dateKey(end);
      }
      try {
        await W.post(`/common/calendar/${p.kind === 'personal' ? 'personal' : 'events'}/${p.recordId}`, body);
        W.toast('Event moved');
        refresh();
      } catch (err) {
        info.revert();
        W.toast(err.message);
      }
    }

    // ---------- peek card ----------
    function hidePeek() { peek.hidden = true; }
    function showPeek(ev, anchor) {
      const p = ev.extendedProps;
      const rows = [];
      if (D && p.kind === 'deadline') {
        const when = ev.start.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
        const st = D.state(p);
        rows.push(`<div class="ws-peek__row ws-peek__due"><span class="due due--${st === 'past' ? 'later' : st}">${D.flag(14)}${W.esc(D.text(p))}</span><span>${W.esc(when)}</span></div>`);
      } else {
        rows.push(`<div class="ws-peek__row"><i class="fa-regular fa-clock"></i><span>${W.esc(fmtWhen(ev))}</span></div>`);
      }
      if (p.owner) rows.push(`<div class="ws-peek__row"><i class="fa-regular fa-user"></i><span>${W.esc(p.owner)}'s calendar</span></div>`);
      if (p.kind === 'external') rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-link"></i><span>From ${W.esc(p.source)}${p.link ? ` · <a href="${W.esc(p.link)}" target="_blank" rel="noopener">Open</a>` : ''}</span></div>`);
      if (p.location) rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-location-dot"></i><span>${W.esc(p.location)}</span></div>`);
      if (p.kind === 'activity') {
        const forWho = p.studentId ? `For ${p.studentName || 'one student'}` : (p.classes && p.classes.length ? p.classes.map((c) => c.name).join(', ') : 'Whole school');
        rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-users"></i><span>${W.esc(forWho)}</span></div>`);
        if (p.remind) rows.push('<div class="ws-peek__row"><i class="fa-regular fa-envelope"></i><span>Families get a reminder the day before</span></div>');
      }
      if (p.kind === 'task') {
        rows.push(`<div class="ws-peek__row"><i class="fa-regular fa-user"></i><span>From ${W.esc(p.from || 'a colleague')} · ${W.esc(p.progress)}</span></div>`);
        if (p.priority === 'high') rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-flag"></i><span>High priority</span></div>`);
      }
      if ((p.kind === 'event' || p.kind === 'personal') && p.visibility) rows.push(`<div class="ws-peek__row"><i class="fa-regular fa-eye"></i><span>${W.esc(VIS_LABEL[p.visibility] || p.visibility)}</span></div>`);
      if (p.tags && p.tags.length) rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-user-tag"></i><span class="ws-peek__people">${p.tags.map((t) => `<span class="ws-chip">${W.avatar({ name: t.name })}${W.esc(t.name)}</span>`).join('')}</span></div>`);
      if (p.details) rows.push(`<div class="ws-peek__row"><i class="fa-solid fa-align-left"></i><span class="ws-peek__details">${W.esc(p.details)}</span></div>`);
      const actions = [];
      const canEdit = (p.kind === 'event' && canPublish) || (p.kind === 'personal' && ev.startEditable !== false && !p.owner);
      if (canEdit) actions.push('<button type="button" class="ws-btn" data-peek-edit><i class="fa-regular fa-pen-to-square"></i> Edit</button>');
      // An activity: Edit appears once we know it is one this person may change (the server checks again).
      const activityEdit = createOn && p.kind === 'activity';
      if (p.kind === 'task') actions.push(`<a class="ws-btn" href="/common/orgDashboard#task-${p.recordId}"><i class="fa-regular fa-comments"></i> Open task</a>`);
      if (p.kind === 'deadline' && p.link) actions.push(`<a class="ws-btn" href="${W.esc(p.link)}"><i class="fa-solid fa-arrow-up-right-from-square"></i> Open</a>`);
      if (p.kind === 'lesson') actions.push(`<a class="ws-btn" href="/common/classDashboard/${p.classId}"><i class="fa-solid fa-chalkboard"></i> Open class</a>`);
      peek.innerHTML = `
        <div class="ws-peek__top">
          <span class="ws-peek__bar" style="--c:${colorOf(ev)}"></span>
          <div style="flex:1;min-width:0;"><div class="ws-peek__kind">${p.kind === 'deadline' ? (SOURCE_LABEL[p.source] || 'Deadline') : (KIND_LABEL[p.kind] || '')}</div><h3 class="ws-peek__title">${W.esc(p.kind === 'activity' && p.activityTitle ? p.activityTitle : ev.title)}</h3></div>
          <button type="button" class="ws-close" data-peek-close aria-label="Close">×</button>
        </div>
        <div class="ws-peek__rows">${rows.join('')}</div>
        ${actions.length ? `<div class="ws-peek__actions">${actions.join('')}</div>` : ''}`;
      peek.hidden = false;
      const r = anchor.getBoundingClientRect();
      const w = peek.offsetWidth;
      const h = peek.offsetHeight;
      let left = r.right + 10;
      let top = r.top;
      if (left + w > window.innerWidth - 12) left = r.left - w - 10;
      if (left < 12) { left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left)); top = r.bottom + 8; }
      top = Math.min(top, window.innerHeight - h - 12);
      peek.style.left = `${Math.round(left)}px`;
      peek.style.top = `${Math.round(Math.max(12, top))}px`;
      peek.querySelector('[data-peek-close]').addEventListener('click', hidePeek);
      if (activityEdit) {
        window.ManagiraCreate.places().then((pl) => {
          const mine = new Set((pl.classes || []).map((c) => c.id));
          const allowed = !p.studentId && (p.wholeSchool ? pl.wholeSchool : (pl.wholeSchool || (p.classIds || []).every((id) => mine.has(id))))
            || (p.studentId && pl.wholeSchool);
          if (!allowed || peek.hidden || !peek.querySelector('[data-peek-close]') || peek.querySelector('[data-peek-edit]')) return;
          const holder = peek.querySelector('.ws-peek__actions') || (() => { const d = document.createElement('div'); d.className = 'ws-peek__actions'; peek.appendChild(d); return d; })();
          holder.insertAdjacentHTML('afterbegin', '<button type="button" class="ws-btn" data-peek-edit-activity><i class="fa-regular fa-pen-to-square"></i> Edit</button>');
          holder.querySelector('[data-peek-edit-activity]').addEventListener('click', () => {
            hidePeek();
            W.open(createOpts({
              activity: {
                id: p.ids && p.ids[0] ? p.ids[0] : p.recordId, title: p.activityTitle || ev.title, details: p.details, location: p.location,
                date: p.date, endDate: p.endDate, startTime: p.startTime, endTime: p.endTime, remind: p.remind,
                classes: p.classes || [], classIds: p.classIds || [], wholeSchool: p.wholeSchool, studentId: p.studentId, studentName: p.studentName,
              },
            }));
          });
        }).catch(() => {});
      }
      const edit = peek.querySelector('[data-peek-edit]');
      if (edit) edit.addEventListener('click', () => {
        hidePeek();
        W.open(createOpts({
          event: { id: p.recordId, kind: p.kind, title: ev.title, details: p.details, location: p.location, date: p.date, endDate: p.endDate, startTime: p.startTime, endTime: p.endTime, visibility: p.visibility, color: p.color, tags: p.tags },
        }));
      });
    }
    document.addEventListener('mousedown', (e) => {
      if (!peek.hidden && !peek.contains(e.target) && !e.target.closest('.fc-event')) hidePeek();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePeek(); });
    window.addEventListener('scroll', hidePeek, { passive: true });

    // ---------- phone: tapped day's agenda under the month grid, and the calendars filter ----------
    function renderDay() {
      if (!isPhone || !dayBox) return;
      document.querySelectorAll('#calendar .cal-day-sel').forEach((c) => c.classList.remove('cal-day-sel'));
      if (!selectedDay) { dayBox.hidden = true; return; }
      const cell = document.querySelector(`#calendar .fc-daygrid-day[data-date="${selectedDay}"]`);
      if (cell) cell.classList.add('cal-day-sel');
      const [y, m, d] = selectedDay.split('-').map(Number);
      const day = new Date(y, m - 1, d);
      const next = new Date(y, m - 1, d + 1);
      const evs = calendar.getEvents().filter((e) => e.start && e.start < next && (e.end || e.start) >= day && (e.end ? e.end > day : true))
        .sort((a, b) => ((a.extendedProps.kind === 'birthday') - (b.extendedProps.kind === 'birthday')) || (a.start - b.start));
      const shown = evs.slice(0, 40);
      const label = day.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      const canAdd = !!root.querySelector('[data-cal-create]');
      dayBox.innerHTML = `<div class="cal-day__head"><h2>${W.esc(label)}</h2><span>${evs.length ? `${evs.length} ${evs.length === 1 ? 'item' : 'items'}` : ''}</span>${canAdd ? `<button type="button" class="ws-btn cal-day__add" data-day-add aria-label="${createOn ? 'Create on this day' : 'Add event on this day'}" title="${createOn ? 'Create on this day' : 'Add event on this day'}"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>` : ''}</div>`
        + (shown.length
          ? `<ul class="cal-day__list">${shown.map((e) => `<li><button type="button" data-day-ev="${W.esc(e.id)}"><span class="cal-up__dot" style="background:${colorOf(e)}"></span><span class="cal-day__title">${e.extendedProps.kind === 'deadline' ? `<span class="cal-due-tag">${D ? D.flag(10) : ''}Due</span>` : ''}${W.esc(e.title)}</span><span class="cal-day__when">${D && e.extendedProps.kind === 'deadline' ? W.esc(D.text(e.extendedProps)) : e.allDay ? 'All day' : W.esc(e.start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))}</span></button></li>`).join('')}</ul>${evs.length > shown.length ? `<p class="cal-empty">+${evs.length - shown.length} more not shown</p>` : ''}`
          : '<p class="cal-empty">Nothing on this day.</p>');
      dayBox.hidden = false;
    }
    if (dayBox) dayBox.addEventListener('click', (e) => {
      const add = e.target.closest('[data-day-add]');
      if (add && selectedDay) { const [y, m, d] = selectedDay.split('-').map(Number); W.open(createOn ? createOpts({ start: new Date(y, m - 1, d), allDay: true }) : { type: 'event', canPublish, hasWebsite, start: new Date(y, m - 1, d), allDay: true, onSaved: refresh }); return; }
      const btn = e.target.closest('[data-day-ev]');
      const ev = btn && calendar.getEventById(btn.dataset.dayEv);
      if (ev) showPeek(ev, btn);
    });
    const filterBtn = root.querySelector('[data-cal-filter]');
    const filterDot = root.querySelector('[data-cal-filter-dot]');
    const markFilter = () => { if (filterDot) filterDot.hidden = !hidden.size; };
    markFilter();
    if (filterBtn) filterBtn.addEventListener('click', () => {
      const open = root.classList.toggle('cal-filters-open');
      filterBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    // ---------- sidebar ----------
    const connProvider = {};
    root.querySelectorAll('[data-cal-layer]').forEach((box) => { box.checked = !hidden.has(box.dataset.calLayer); });
    function layerRow(key, label, color, count, provider) {
      const icon = provider === 'google' ? '<img class="cal-layer__icon" src="https://www.gstatic.com/images/branding/product/1x/calendar_2020q4_48dp.png" alt="Google">'
        : (provider === 'outlook' ? '<i class="fa-brands fa-microsoft cal-layer__icon" style="color:#0078d4" aria-label="Outlook"></i>' : '');
      return `<label class="cal-layer" style="--dot:${color}" title="${W.esc(label)}"><input type="checkbox" data-cal-layer="${W.esc(key)}"${hidden.has(key) ? '' : ' checked'}><span class="cal-layer__box"></span>${icon}<span class="cal-layer__name">${W.esc(label)}</span><small>${count || ''}</small></label>`;
    }
    function renderSide() {
      const all = feedCache.items.concat(outsideCache.items); // counts include calendars that are switched off
      const visible = calendar.getEvents();
      ['event', 'activity', 'personal', 'task', 'lesson', 'trip', 'birthday', 'deadline'].forEach((k) => {
        const el = root.querySelector(`[data-cal-count="${k}"]`);
        if (el) el.textContent = all.filter((e) => e.extendedProps.layer === k).length || '';
      });
      // Connected calendars and calendars shared with me.
      const groups = { ext: new Map(), share: new Map() };
      all.forEach((e) => {
        const p = e.extendedProps;
        const layer = String(p.layer || '');
        const g = layer.startsWith('ext-') || layer.startsWith('conn-') ? 'ext' : layer.startsWith('share-') ? 'share' : null;
        if (!g) return;
        const cur = groups[g].get(p.layer) || { label: g === 'ext' ? p.source : p.owner, n: 0 };
        cur.n += 1;
        groups[g].set(p.layer, cur);
      });
      (syncState.imports || []).forEach((imp) => { const k = `ext-${imp.import_id}`; if (!groups.ext.has(k)) groups.ext.set(k, { label: imp.label, n: 0 }); });
      const bad = (syncState.connections || []).filter((c) => c.last_error === 'reconnect');
      const notice = root.querySelector('[data-cal-conn-notice]');
      if (notice) {
        notice.hidden = !bad.length;
        notice.innerHTML = bad.map((c) => `<i class="fa-solid fa-link-slash" aria-hidden="true"></i><span><strong>${c.provider === 'outlook' ? 'Outlook' : 'Google Calendar'}</strong> sync stopped.</span><a class="ws-btn" data-no-spa href="/common/calendar/connect/${c.provider}?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || '')}">Connect again</a>`).join('');
      }
      (syncState.sharedWithMe || []).forEach((o) => { const k = `share-${o.id}`; if (!groups.share.has(k)) groups.share.set(k, { label: o.name, n: 0 }); });
      let i = 0;
      ['ext', 'share'].forEach((g) => {
        const html = [...groups[g].entries()].map(([k, v]) => {
          if (!layerColor[k]) layerColor[k] = connProvider[k] === 'google' ? (i % 2 ? '#34a853' : '#1a73e8') : (connProvider[k] === 'outlook' ? '#0078d4' : PALETTE[i % PALETTE.length]);
          i += 1;
          return layerRow(k, v.label || 'Calendar', layerColor[k], v.n, connProvider[k]);
        }).join('');
        root.querySelector(`[data-cal-dynamic="${g}"]`).innerHTML = html;
      });
      root.querySelector('[data-cal-shared-card]').hidden = !groups.share.size;

      const now = schoolNow();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const soon = visible
        .filter((e) => !['announcement', 'lesson', 'trip', 'birthday'].includes(e.extendedProps.kind) && (e.end || e.start) >= today)
        .sort((a, b) => a.start - b.start)
        .slice(0, 6);
      const list = root.querySelector('[data-cal-upcoming]');
      list.innerHTML = soon.length
        ? soon.map((e) => `<li><button type="button" data-goto="${W.esc(e.id)}"><span class="cal-up__dot" style="background:${colorOf(e)}"></span><span class="cal-up__title">${W.esc(e.title)}</span><span class="cal-up__when">${W.esc(fmtWhen(e))}</span></button></li>`).join('')
        : '<li class="cal-empty">Nothing coming up in this view.</li>';
    }
    root.querySelector('[data-cal-upcoming]').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-goto]');
      if (!btn) return;
      const ev = calendar.getEventById(btn.dataset.goto);
      if (ev) showPeek(ev, btn);
    });
    root.addEventListener('change', (e) => {
      const box = e.target.closest('[data-cal-layer]');
      if (!box) return;
      if (box.checked) hidden.delete(box.dataset.calLayer); else hidden.add(box.dataset.calLayer);
      saveHidden();
      markFilter();
      useCache = true;
      outsideFromCache = true;
      calendar.refetchEvents();
    });

    const createBtn = root.querySelector('[data-cal-create]');
    if (createBtn) createBtn.addEventListener('click', () => {
      W.open(createOn ? createOpts({ start: calendar.getDate(), allDay: true }) : { type: 'event', canPublish, hasWebsite, start: calendar.getDate(), allDay: true, onSaved: refresh });
    });
    if (root.dataset.initialCompose && createBtn) {
      W.open(createOn ? createOpts({ type: root.dataset.initialCompose }) : { type: root.dataset.initialCompose, canPublish, hasWebsite, onSaved: refresh });
    }

    // ---------- Calendar sync (Google Calendar and Outlook) ----------
    // One way: Managira's own calendar is sent to the person's Google or Outlook account.
    const syncDialog = document.querySelector('[data-sync-dialog]');
    const syncError = syncDialog.querySelector('[data-sync-error]');
    const PROVIDERS = [
      { key: 'google', name: 'Google Calendar', open: 'https://calendar.google.com/calendar/r', logo: '<img src="https://www.gstatic.com/images/branding/product/1x/calendar_2020q4_48dp.png" alt="" width="28" height="28">' },
      { key: 'outlook', name: 'Outlook', open: 'https://outlook.office.com/calendar/view/month', logo: '<svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="13" height="16" rx="2" fill="#0078d4"/><rect x="9" y="6" width="13" height="12" rx="2" fill="#28a8ea"/><circle cx="8.5" cy="12" r="3.2" fill="none" stroke="#fff" stroke-width="1.8"/></svg>' },
    ];
    const tz = schoolZone();
    const providerOf = (key) => PROVIDERS.find((p) => p.key === key) || PROVIDERS[0];
    const connectUrl = (key) => `/common/calendar/connect/${key}?tz=${encodeURIComponent(tz)}`;

    async function loadSync() {
      const r = await fetch('/common/calendar/sync', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const d = await r.json();
      if (!r.ok || !d.success) throw new Error(d.error || 'Could not load calendar sync.');
      syncState = d;
      renderSync();
      renderSide();
      return d;
    }
    // What a connected calendar is doing, in plain words.
    function statusOf(c) {
      const name = providerOf(c.provider).name;
      // Syncing happens in the background as things change: the row only says whether it's connected.
      if (c.last_error === 'reconnect') return { text: 'Reconnect needed', state: 'reconnect' };
      if (c.last_error === 'setup') return { text: `Waiting for ${name} to allow Managira`, state: 'waiting' };
      return { text: 'Connected', state: 'ok' };
    }
    // One row per calendar app: connected (with how it's doing) or ready to connect.
    function renderSync() {
      const conns = syncState.connections || [];
      const configured = syncState.providers || {};
      const rows = PROVIDERS.filter((p) => configured[p.key] || conns.some((c) => c.provider === p.key)).map((p) => {
        const c = conns.find((x) => x.provider === p.key);
        if (!c) {
          return `<div class="sync-row">
            <span class="sync-row__logo">${p.logo}</span>
            <span class="sync-row__text"><strong>${W.esc(p.name)}</strong><small>Not connected</small></span>
            <a class="ws-btn ws-btn--primary sync-row__go" data-no-spa href="${connectUrl(p.key)}">Connect</a>
          </div>`;
        }
        const st = statusOf(c);
        const action = st.state === 'reconnect'
          ? `<a class="ws-btn ws-btn--primary sync-row__go" data-no-spa href="${connectUrl(p.key)}">Connect again</a>`
          : `<button type="button" class="ws-btn sync-row__go" data-conn-remove="${c.connection_id}">Disconnect</button>`;
        return `<div class="sync-row sync-row--${st.state}" data-conn="${c.connection_id}">
          <span class="sync-row__logo">${p.logo}</span>
          <span class="sync-row__text">
            <strong>${W.esc(p.name)}</strong>
            <small class="sync-row__state">${W.esc(st.text)}${c.account_email ? ` · <span class="sync-row__who">${W.esc(c.account_email)}</span>` : ''}</small>
          </span>
          ${action}
        </div>`;
      }).join('');
      syncDialog.querySelector('[data-sync-connect]').innerHTML = rows || '<p class="sync-none">Calendar sync isn\'t available yet.</p>';
    }
    async function openSync() {
      syncError.textContent = '';
      if (!syncDialog.open) syncDialog.showModal();
      try { await loadSync(); } catch (err) { syncError.textContent = err.message; }
    }
    const syncBtn = root.querySelector('[data-cal-sync]');
    if (syncBtn) syncBtn.addEventListener('click', openSync);
    syncDialog.querySelector('[data-sync-close]').addEventListener('click', () => syncDialog.close());
    syncDialog.addEventListener('click', async (e) => {
      if (e.target === syncDialog) { syncDialog.close(); return; }
      const remove = e.target.closest('[data-conn-remove]');
      if (remove) {
        if (!await window.appConfirm('Disconnect? The Managira calendar is removed from your account. Nothing in Managira changes.')) return;
        try { await W.post(`/common/calendar/connections/${remove.dataset.connRemove}/disconnect`); await loadSync(); W.toast('Disconnected'); }
        catch (err) { syncError.textContent = err.message; }
      }
    });

    // ---------- Share with colleagues ----------
    const shareDialog = document.querySelector('[data-share-dialog]');
    const shareError = shareDialog.querySelector('[data-share-error]');
    let sharePicker = null;
    function renderShare() {
      if (!sharePicker) sharePicker = W.peoplePicker(shareDialog.querySelector('[data-share-people]'), { placeholder: 'Add colleagues…' });
      sharePicker.set(syncState.sharedWith || []);
      const n = (syncState.sharedWith || []).length;
      shareDialog.querySelector('[data-share-status]').textContent = n ? `Shared with ${n} ${n === 1 ? 'person' : 'people'}` : 'Not shared yet';
    }
    const shareBtn = root.querySelector('[data-cal-share]');
    if (shareBtn) shareBtn.addEventListener('click', async () => {
      shareError.textContent = '';
      if (!shareDialog.open) shareDialog.showModal();
      try { await loadSync(); renderShare(); } catch (err) { shareError.textContent = err.message; }
    });
    shareDialog.querySelector('[data-share-close]').addEventListener('click', () => shareDialog.close());
    shareDialog.addEventListener('click', (e) => { if (e.target === shareDialog) shareDialog.close(); });
    shareDialog.querySelector('[data-share-save]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await W.post('/common/calendar/shares', { viewerIds: sharePicker.get() });
        await loadSync();
        renderShare();
        W.toast('Sharing saved');
      } catch (err) { shareError.textContent = err.message; }
      btn.disabled = false;
    });
    if (syncBtn) {
      loadSync().catch(() => {});
      if (root.dataset.openSync === '1') {
        openSync();
        try {
          const url = new URL(location.href);
          url.searchParams.delete('sync');
          history.replaceState(history.state, '', url.pathname + (url.search || '') + url.hash);
        } catch (_e) { /* the window still opened */ }
      }
    }
  })();
