// Management › Lesson plans: every posted note of the school (views/common/lessonNotesManage.ejs). The list is asked of the server a
// page at a time (filters and paging happen there); a note opens read only in the right-hand drawer. Everything people typed goes in
// with textContent.
(function () {
  'use strict';
  var root = document.querySelector('[data-ln-manage]');
  if (!root || root.__lnReady) return;
  root.__lnReady = true;

  var form = root.querySelector('[data-ln-filters]');
  var bodyEl = root.querySelector('[data-ln-body]');
  var waitingEl = root.querySelector('[data-ln-waiting]');
  var clearBtn = root.querySelector('[data-ln-clear]');
  var chipsEl = root.querySelector('[data-ln-chips]');
  var countEl = root.querySelector('[data-ln-count]');
  var moreEl = root.querySelector('[data-ln-more]');
  var toggleBtn = root.querySelector('[data-ln-toggle]');
  var refreshBtn = root.querySelector('[data-ln-refresh]');
  var writeBtn = root.querySelector('[data-ln-write]');
  var listUrl = root.getAttribute('data-list-url');
  var noteUrl = root.getAttribute('data-note-url');
  var state = { page: 1, limit: window.ManagiraPager ? window.ManagiraPager.savedSize('lesson-notes-manage', 20) : 20, token: 0, total: 0 };
  var drawer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function dayLabel(key) {
    var p = String(key || '').split('-');
    return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '';
  }
  var TONES = { waiting: 'amber', reviewed: 'green', changes: 'red', none: 'slate' };
  function pill(note) { return el('span', 'ln-pill ln-pill--' + (TONES[note.reviewStatus] || 'slate'), note.reviewLabel); }

  // What is asked of the server: the search box as typed, and the choices in the Filters panel as of the last Apply.
  var applied = {};
  var LABELS = { classId: 'Class', subject: 'Subject', teacherId: 'Teacher', status: 'Status', from: 'From', to: 'To' };
  function fields() { return Array.prototype.filter.call(form.elements, function (f) { return f.name && f.name !== 'q'; }); }
  function valueText(f) { return f.tagName === 'SELECT' ? (f.options[f.selectedIndex] || {}).text : f.value; }
  function params() {
    var p = [];
    if (form.elements.q.value) p.push('q=' + encodeURIComponent(form.elements.q.value));
    Object.keys(applied).forEach(function (k) { if (applied[k]) p.push(encodeURIComponent(k) + '=' + encodeURIComponent(applied[k])); });
    p.push('page=' + state.page, 'limit=' + state.limit);
    return p.join('&');
  }
  function filtered() { return Boolean(form.elements.q.value) || Object.keys(applied).some(function (k) { return applied[k]; }); }
  function takeChoices() { applied = {}; fields().forEach(function (f) { if (f.value) applied[f.name] = f.value; }); }
  function paintChips() {
    var keys = Object.keys(applied).filter(function (k) { return applied[k]; });
    chipsEl.textContent = '';
    chipsEl.hidden = !keys.length;
    countEl.hidden = !keys.length;
    countEl.textContent = String(keys.length);
    keys.forEach(function (k) {
      var f = form.elements[k];
      var chip = el('span', 'ln-chip');
      chip.appendChild(el('span', null, LABELS[k] + ': ' + (f.tagName === 'SELECT' ? (Array.prototype.filter.call(f.options, function (o) { return o.value === applied[k]; })[0] || {}).text : applied[k])));
      var x = el('button', 'ln-chip__x'); x.type = 'button';
      x.setAttribute('aria-label', 'Remove filter ' + LABELS[k]);
      x.textContent = '×';
      x.addEventListener('click', function () { f.value = ''; delete applied[k]; paintChips(); state.page = 1; load(); });
      chip.appendChild(x);
      chipsEl.appendChild(chip);
    });
  }

  var pager = window.ManagiraPager ? window.ManagiraPager.create({
    mount: root.querySelector('[data-ln-pager]'), key: 'lesson-notes-manage', total: 0, defaultSize: 20, label: 'Lesson plans pages',
    onChange: function (s) { state.page = s.page; state.limit = s.size; load(); },
  }) : null;

  function message(text, tone, retry) {
    bodyEl.textContent = '';
    var box = el('div', 'ws-empty ln-none' + (tone === 'error' ? ' ln-none--error' : ''));
    box.appendChild(el('p', null, text));
    if (retry) { var b = el('button', 'ln-mini', 'Try again'); b.type = 'button'; b.addEventListener('click', retry); box.appendChild(b); }
    bodyEl.appendChild(box);
    if (pager) pager.show(0, 1);
  }

  function render(res) {
    state.total = res.total;
    if (waitingEl) {
      waitingEl.textContent = '';
      if (res.waiting > 0) waitingEl.appendChild(el('span', 'ln-pill ln-pill--amber', res.waiting + ' waiting for review'));
    }
    if (!res.notes.length) {
      message(filtered() ? 'No lesson plans match these filters.' : 'No lesson plans yet. Posted lesson plans will show here.');
      return;
    }
    bodyEl.textContent = '';
    var table = el('table', 'ws-table ln-table');
    var cap = el('caption', 'sr-only', 'Posted lesson plans');
    table.appendChild(cap);
    var thead = el('thead');
    var hr = el('tr');
    ['Date', 'Class', 'Subject', 'Topic', 'Teacher', 'Status', 'Visible to', 'Reviewed by'].forEach(function (h) { var th = el('th', null, h); th.scope = 'col'; hr.appendChild(th); });
    thead.appendChild(hr); table.appendChild(thead);
    var tbody = el('tbody');
    var cards = el('ul', 'ln-cards');
    function seenBy(n) { return n.toStudents && n.toParents ? 'Students and parents' : n.toStudents ? 'Students' : n.toParents ? 'Parents' : 'Staff only'; }
    res.notes.forEach(function (n) {
      var tr = el('tr', 'ln-row');
      tr.tabIndex = -1;
      tr.addEventListener('click', function () { openNote(n.id); });
      function plain(text, cls) { var td = el('td', cls || ''); td.textContent = text || '—'; return td; }
      tr.appendChild(plain(n.span === 'day' ? dayLabel(n.date) : n.rangeLabel, 'ln-nowrap'));
      tr.appendChild(plain(n.className));
      tr.appendChild(plain(n.subjectName));
      // Only the topic is a button (one stop in the keyboard order for the row); the whole row opens the note with a click.
      var tt = el('td', 'ln-topic');
      var b = el('button', 'ln-row-btn'); b.type = 'button';
      b.setAttribute('aria-label', 'Open ' + n.title);
      b.appendChild(el('span', 'ln-cell-title', n.title));
      tt.appendChild(b);
      tr.appendChild(tt);
      tr.appendChild(plain(n.authorName));
      var st = el('td', 'ln-nowrap'); st.appendChild(pill(n)); tr.appendChild(st);
      tr.appendChild(plain(seenBy(n), 'ln-nowrap'));
      tr.appendChild(plain(n.reviewedBy, 'ln-nowrap'));
      tbody.appendChild(tr);

      var li = el('li');
      var cb = el('button', 'ln-card-btn'); cb.type = 'button';
      var top = el('div', 'ln-item__top');
      top.appendChild(el('span', 'ln-item__title', n.title));
      top.appendChild(pill(n));
      var sub = el('div', 'ln-item__sub');
      [n.span === 'day' ? dayLabel(n.date) : n.rangeLabel, n.className, n.subjectName, n.authorName].filter(Boolean).forEach(function (t) { sub.appendChild(el('span', null, t)); });
      cb.appendChild(top); cb.appendChild(sub);
      cb.addEventListener('click', function () { openNote(n.id); });
      li.appendChild(cb); cards.appendChild(li);
    });
    table.appendChild(tbody);
    bodyEl.appendChild(table); bodyEl.appendChild(cards);
    if (pager) pager.show(res.total, res.page);
  }

  function load() {
    var token = ++state.token;
    bodyEl.setAttribute('aria-busy', 'true');
    if (!bodyEl.firstChild || bodyEl.querySelector('.ln-none')) message('Loading…');
    fetch(listUrl + '?' + params(), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok || !d || !d.success) throw new Error((d && (d.error || d.message)) || 'The list could not load. Try again.'); return d; }); })
      .then(function (res) { if (token !== state.token) return; bodyEl.removeAttribute('aria-busy'); render(res); })
      .catch(function (e) { if (token !== state.token) return; bodyEl.removeAttribute('aria-busy'); message(e.message, 'error', load); });
  }

  // The note opens in the right-hand drawer, under the app header where there is one.
  function openNote(id) {
    if (!window.ManagiraDrawer) { window.open(noteUrl + id + '?embed=workspace', '_blank', 'noopener'); return; }
    if (!drawer) {
      drawer = window.ManagiraDrawer.create({
        id: 'lessonNote', title: 'Lesson plan', subtitle: 'Read it, then mark it Reviewed or Needs changes',
        icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M16 12h2"/><path d="M16 8h2"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/><path d="M6 12h2"/><path d="M6 8h2"/></svg>',
        exactWidth: true, width: 760, belowHeader: true, closeOnOutside: true,
      });
    }
    drawer.open(noteUrl + encodeURIComponent(id) + '?embed=workspace', { forceReload: true });
  }
  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || !event.data) return;
    if (event.data.lessonNoteReviewed) load();
    // The drawer's Edit button (its author, or a manager): the form opens here, over the list.
    if (event.data.lessonNoteEdit && window.ManagiraLessonNotes) { if (drawer) drawer.close(); window.ManagiraLessonNotes.editFromManagement(event.data.lessonNoteEdit, load); }
  });

  var timer = null;
  form.addEventListener('input', function (e) {
    if (e.target.name === 'q') { clearTimeout(timer); timer = setTimeout(function () { state.page = 1; load(); }, 300); }
  });
  function setOpen(on) {
    moreEl.classList.toggle('is-open', on);
    toggleBtn.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  toggleBtn.addEventListener('click', function () { var on = !moreEl.classList.contains('is-open'); setOpen(on); if (on) { var f = fields()[0]; if (f) f.focus(); } });
  form.addEventListener('keydown', function (e) { if (e.key === 'Escape' && moreEl.classList.contains('is-open')) { setOpen(false); toggleBtn.focus(); } });
  form.addEventListener('submit', function (e) { e.preventDefault(); takeChoices(); paintChips(); setOpen(false); state.page = 1; load(); });
  if (refreshBtn) refreshBtn.addEventListener('click', function () { load(); });
  clearBtn.addEventListener('click', function () { fields().forEach(function (f) { f.value = ''; }); applied = {}; paintChips(); state.page = 1; load(); });

  if (writeBtn) writeBtn.addEventListener('click', function () { if (window.ManagiraLessonNotes) window.ManagiraLessonNotes.writeFromManagement(load); });
  load();
  var open = Number(root.getAttribute('data-open'));
  if (open > 0) openNote(open);
})();
