// "Resources & recommendations" in the question set form. Replaces
// the older parent-only box (public/js/parentResources.js keeps the same window.ParentResources
// shape, so the form calls load() and afterSave() as before). Files and links are kept whether
// or not parents see them; two ticks say who does: students with the test, and the parent portal.
(function () {
  'use strict';
  if (window.ParentResources) return;

  var state = { setId: null, files: [], pendingFiles: [], pendingLinks: [], pendingNotes: [] };
  var box = null;
  var FILE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/></svg>';
  var LINK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/></svg>';

  // Lesson plans as resources (feature lesson_notes): the page sets window.__lessonNoteResources while the school has it.
  var NOTE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M16 12h2"/><path d="M16 8h2"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/><path d="M6 12h2"/><path d="M6 8h2"/></svg>';
  function dayText(key) { var p = String(key || '').split('-'); return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function json(res) { return res.json().catch(function () { return {}; }).then(function (j) { if (!res.ok || j.success === false) throw new Error(j.message || 'Something went wrong. Try again.'); return j; }); }
  function ensureBox() {
    if (box && document.body.contains(box)) return box;
    var anchor = document.getElementById('question-set-description');
    if (!anchor) return null;
    box = document.createElement('section');
    box.className = 'pr-box pr-box--v2';
    box.setAttribute('aria-label', 'Resources and recommendations');
    box.innerHTML = '<div class="pr-head"><strong>Resources</strong></div>'
      + '<label class="pr-field"><textarea id="pr-notes" rows="3" maxlength="4000" placeholder="Notes" aria-label="Notes"></textarea></label>'
      + '<div class="pr-field"><ul class="pr-list" id="pr-list"></ul>'
      + '<div class="pr-actions"><label class="pr-btn">' + FILE + 'Upload<input type="file" id="pr-files" multiple hidden /></label>'
      + '<button type="button" class="pr-btn" id="pr-link-open">' + LINK + 'Link</button>'
      + (window.__lessonNoteResources ? '<button type="button" class="pr-btn" id="pr-note-open">' + NOTE + 'Add a lesson plan</button>' : '') + '</div>'
      + '<div class="pr-linkrow" id="pr-linkrow" hidden><input type="url" id="pr-link-url" placeholder="https://" aria-label="Link address" /><input type="text" id="pr-link-label" maxlength="200" placeholder="Name (optional)" aria-label="Link name" /><button type="button" class="pr-btn pr-btn--primary" id="pr-link-add">Add</button></div>'
      + '<p class="pr-hint" id="pr-hint" hidden>Added when you save.</p>'
      + '<p class="pr-hint" id="pr-note-hint" hidden>Families open a lesson plan only where your school shares lesson plans with them (Class settings › Share with › Lesson plans). They never see a reviewer\u2019s comments.</p></div>'
      + '<div class="pr-who"><span>Shared with</span>'
      + '<label class="pr-switch"><input type="checkbox" id="pr-students" /><span>Students</span></label>'
      + '<label class="pr-switch"><input type="checkbox" id="pr-show" /><span>Parents</span></label></div>'
      + '<p class="pr-error" id="pr-error" role="alert" hidden></p>';
    var holder = anchor.closest('.form-group, .field, .question-field, .question-modal-field, label') || anchor;
    holder.parentNode.insertBefore(box, holder.nextSibling);
    box.addEventListener('click', onClick);
    box.querySelector('#pr-files').addEventListener('change', onFiles);
    box.querySelector('#pr-link-url').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addLink(); } });
    return box;
  }
  function showError(text) { var e = box.querySelector('#pr-error'); e.textContent = text || ''; e.hidden = !text; }
  function renderFiles() {
    var rows = state.files.map(function (f) { return { id: f.id, name: f.name, link: f.link, url: f.url, saved: true, lessonNote: f.lessonNote }; })
      .concat(state.pendingFiles.map(function (f, i) { return { pending: 'file:' + i, name: f.name }; }))
      .concat(state.pendingLinks.map(function (l, i) { return { pending: 'link:' + i, name: l.label || l.url, link: true }; }))
      .concat(state.pendingNotes.map(function (n, i) { return { pending: 'note:' + i, name: n.title, lessonNote: { available: true, date: n.date, subject: n.subject } }; }));
    var hasNote = rows.some(function (r) { return r.lessonNote; });
    box.querySelector('#pr-list').innerHTML = rows.map(function (r) {
      if (r.lessonNote) {
        var detail = ['Lesson plan', r.lessonNote.subject, dayText(r.lessonNote.date)].filter(Boolean).join(' · ');
        return '<li><span class="pr-ico">' + NOTE + '</span><span class="pr-name">' + esc(r.name) + ' <em>' + esc(r.lessonNote.available ? detail : (r.lessonNote.soon ? 'Lesson plan · Not available yet' : 'Lesson plan · No longer available')) + '</em>' + (r.pending ? ' <em>(adds when saved)</em>' : '') + '</span>'
          + '<button type="button" class="pr-remove" ' + (r.pending ? 'data-pr-unpick="' + r.pending + '"' : 'data-pr-remove="' + r.id + '"') + ' aria-label="Remove ' + esc(r.name) + '">Remove</button></li>';
      }
      return '<li><span class="pr-ico">' + (r.link ? LINK : FILE) + '</span><span class="pr-name">' + (r.url ? '<a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.name) + '</a>' : esc(r.name)) + (r.pending ? ' <em>(adds when saved)</em>' : '') + '</span>'
        + '<button type="button" class="pr-remove" ' + (r.pending ? 'data-pr-unpick="' + r.pending + '"' : 'data-pr-remove="' + r.id + '"') + ' aria-label="Remove ' + esc(r.name) + '">Remove</button></li>';
    }).join('');
    box.querySelector('#pr-hint').hidden = Boolean(state.setId) || !(state.pendingFiles.length || state.pendingLinks.length || state.pendingNotes.length);
    var noteHint = box.querySelector('#pr-note-hint');
    if (noteHint) noteHint.hidden = !hasNote;
  }
  function uploadFiles(setId, files) {
    var form = new FormData();
    form.append('questionSetId', setId);
    files.forEach(function (file) { form.append('files', file); });
    return fetch('/common/assessment/questions/parent-portal/files', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: form }).then(json);
  }
  function postLink(setId, link) {
    return fetch('/common/assessment/questions/parent-portal/link', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ questionSetId: setId, url: link.url, label: link.label })
    }).then(json);
  }
  function onFiles(e) {
    var picked = Array.prototype.slice.call(e.target.files || []);
    e.target.value = '';
    if (!picked.length) return;
    showError('');
    if (!state.setId) { state.pendingFiles = state.pendingFiles.concat(picked); renderFiles(); return; }
    uploadFiles(state.setId, picked).then(function (r) { state.files = state.files.concat(r.files || []); renderFiles(); })
      .catch(function (err) { showError(err.message || 'Those files could not be uploaded.'); });
  }
  function addLink() {
    var url = box.querySelector('#pr-link-url').value.trim();
    var label = box.querySelector('#pr-link-label').value.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) { showError('Give a link that starts with https://'); return; }
    showError('');
    var clear = function () { box.querySelector('#pr-link-url').value = ''; box.querySelector('#pr-link-label').value = ''; box.querySelector('#pr-linkrow').hidden = true; };
    if (!state.setId) { state.pendingLinks.push({ url: url, label: label }); clear(); renderFiles(); return; }
    postLink(state.setId, { url: url, label: label }).then(function (r) { state.files.push(r.file); clear(); renderFiles(); })
      .catch(function (err) { showError(err.message); });
  }
  function onClick(e) {
    if (e.target.closest('#pr-link-open')) { var row = box.querySelector('#pr-linkrow'); row.hidden = !row.hidden; if (!row.hidden) box.querySelector('#pr-link-url').focus(); return; }
    if (e.target.closest('#pr-link-add')) return addLink();
    if (e.target.closest('#pr-note-open')) return openNotePicker();
    var unpick = e.target.closest('[data-pr-unpick]');
    if (unpick) {
      var parts = unpick.getAttribute('data-pr-unpick').split(':');
      (parts[0] === 'file' ? state.pendingFiles : (parts[0] === 'note' ? state.pendingNotes : state.pendingLinks)).splice(Number(parts[1]), 1);
      return renderFiles();
    }
    var remove = e.target.closest('[data-pr-remove]');
    if (!remove) return;
    var id = remove.getAttribute('data-pr-remove');
    fetch('/common/assessment/questions/parent-portal/files/' + encodeURIComponent(id) + '/delete', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(json)
      .then(function () { state.files = state.files.filter(function (f) { return String(f.id) !== String(id); }); renderFiles(); })
      .catch(function () { showError('That could not be removed.'); });
  }
  function fill(data) {
    if (!ensureBox()) return;
    box.querySelector('#pr-show').checked = Boolean(data.show);
    box.querySelector('#pr-students').checked = Boolean(data.students);
    box.querySelector('#pr-notes').value = data.notes || '';
    box.querySelector('#pr-linkrow').hidden = true;
    state.files = data.files || [];
    state.pendingFiles = [];
    state.pendingLinks = [];
    state.pendingNotes = [];
    renderFiles();
    showError('');
  }

  // ---- the lesson plan picker: the teacher's own posted notes for this test's class and subject, one tap to add ----
  function assessmentId() { var sel = document.getElementById('question-assessment'); return sel ? sel.value : ''; }
  function openNotePicker() {
    if (!state.setId && !assessmentId()) { showError('Choose the assessment first, then add a lesson plan.'); return; }
    var overlay = document.createElement('div');
    overlay.className = 'dlg-overlay pr-pick';
    var dlg = document.createElement('div');
    dlg.className = 'dlg dlg--md';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-label', 'Add a lesson plan');
    var head = document.createElement('div'); head.className = 'dlg-head';
    var h = document.createElement('h3'); h.textContent = 'Add a lesson plan'; h.style.margin = '0';
    var x = document.createElement('button'); x.type = 'button'; x.className = 'dlg-close'; x.setAttribute('aria-label', 'Close'); x.textContent = '\u00d7';
    head.appendChild(h); head.appendChild(x);
    var body = document.createElement('div'); body.className = 'dlg-body';
    var search = document.createElement('input'); search.type = 'search'; search.className = 'pr-pick__search'; search.placeholder = 'Search by topic or date'; search.setAttribute('aria-label', 'Search your lesson plans'); search.autocomplete = 'off';
    var list = document.createElement('ul'); list.className = 'pr-pick__list';
    var msg = document.createElement('p'); msg.className = 'pr-pick__msg'; msg.setAttribute('role', 'status');
    body.appendChild(search); body.appendChild(msg); body.appendChild(list);
    var foot = document.createElement('div'); foot.className = 'dlg-foot';
    var done = document.createElement('button'); done.type = 'button'; done.textContent = 'Done';
    foot.appendChild(done);
    dlg.appendChild(head); dlg.appendChild(body); dlg.appendChild(foot);
    overlay.appendChild(dlg);
    var header = document.getElementById('top-header');
    overlay.style.top = header ? header.offsetHeight + 'px' : '0';
    document.body.appendChild(overlay);
    function close() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }
    x.addEventListener('click', close); done.addEventListener('click', close);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    overlay.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    var token = 0;
    function taken(id) { return state.files.some(function (f) { return f.lessonNote && f.lessonNote.id === id; }) || state.pendingNotes.some(function (n) { return n.id === id; }); }
    function load() {
      var mine = ++token;
      msg.textContent = 'Loading\u2026';
      var url = '/common/assessment/questions/parent-portal/lesson-notes?' + (state.setId ? 'questionSetId=' + encodeURIComponent(state.setId) : 'assessmentId=' + encodeURIComponent(assessmentId())) + '&q=' + encodeURIComponent(search.value.trim());
      fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(json).then(function (r) {
        if (mine !== token) return;
        list.textContent = '';
        if (!r.enabled) { msg.textContent = 'Lesson plans aren\u2019t available yet.'; return; }
        msg.textContent = r.notes.length ? '' : (search.value.trim() ? 'No lesson plans match.' : 'No posted lesson plans of yours for this class and subject yet. Write one in the class Agenda, then post it.');
        r.notes.forEach(function (n) {
          var li = document.createElement('li');
          var b = document.createElement('button'); b.type = 'button';
          var t = document.createElement('strong'); t.textContent = n.title;
          var s = document.createElement('small'); s.textContent = [n.subject, dayText(n.date)].filter(Boolean).join(' \u00b7 ');
          b.appendChild(t); b.appendChild(s);
          var already = n.added || taken(n.id);
          if (already) { b.disabled = true; var tag = document.createElement('span'); tag.className = 'pr-pick__added'; tag.textContent = 'Added'; b.appendChild(tag); }
          b.addEventListener('click', function () { pick(n, b); });
          li.appendChild(b); list.appendChild(li);
        });
      }).catch(function (err) { if (mine === token) { list.textContent = ''; msg.textContent = err.message; } });
    }
    function pick(n, b) {
      showError('');
      if (!state.setId) { state.pendingNotes.push({ id: n.id, title: n.title, date: n.date, subject: n.subject }); renderFiles(); b.disabled = true; return; }
      b.disabled = true;
      fetch('/common/assessment/questions/parent-portal/lesson-note', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ questionSetId: state.setId, noteId: n.id }) })
        .then(json).then(function (r) { if (!state.files.some(function (f) { return f.id === r.file.id; })) state.files.push(r.file); renderFiles(); load(); })
        .catch(function (err) { b.disabled = false; msg.textContent = err.message; });
    }
    var timer = null;
    search.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(load, 300); });
    load();
    setTimeout(function () { search.focus(); }, 30);
  }

  window.ParentResources = {
    load: function (setId) {
      state.setId = setId || null;
      // A new set: students see what the teacher adds, unless they untick it.
      fill({ show: false, students: !setId, notes: '', files: [] });
      if (!setId) return Promise.resolve();
      var asked = setId;
      return fetch('/common/assessment/questions/parent-portal?questionSetId=' + encodeURIComponent(setId), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (result) { if (asked === state.setId && result && result.success) fill(result); })
        .catch(function () { /* the form still works */ });
    },
    afterSave: function (setId) {
      if (!setId || !ensureBox()) return Promise.resolve();
      var files = state.pendingFiles.slice();
      var links = state.pendingLinks.slice();
      var notes = state.pendingNotes.slice();
      return fetch('/common/assessment/questions/parent-portal', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ questionSetId: setId, show: box.querySelector('#pr-show').checked, students: box.querySelector('#pr-students').checked, notes: box.querySelector('#pr-notes').value })
      }).then(function () {
        var work = [];
        if (files.length) work.push(uploadFiles(setId, files));
        links.forEach(function (l) { work.push(postLink(setId, l)); });
        notes.forEach(function (n) {
          work.push(fetch('/common/assessment/questions/parent-portal/lesson-note', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ questionSetId: setId, noteId: n.id }) }).then(json));
        });
        return Promise.all(work);
      }).then(function () {
        state.setId = setId;
        state.pendingFiles = [];
        state.pendingLinks = [];
        state.pendingNotes = [];
      }).catch(function () { /* the set itself is saved */ });
    }
  };

  function begin() { ensureBox(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();
})();

