// The parent's and the student's Agenda pages: mounts the week agenda (agendaWeek.js) on the page's root.
// A student ticks their own to-dos; a parent may tick one for their own child. The server checks both again.
(function () {
  'use strict';
  var root = document.querySelector('[data-ag-root][data-feed]');
  if (!root || !window.ManagiraAgenda) return;
  var mode = root.getAttribute('data-mode') === 'student' ? 'student' : 'parent';
  function post(url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) throw new Error((d && (d.error || d.message)) || 'That could not be saved. Try again.');
        return d;
      });
    });
  }
  var agenda = window.ManagiraAgenda.mount({
    root: root, mode: mode, feedUrl: root.getAttribute('data-feed'), storageKey: root.getAttribute('data-key') || mode,
    title: false, printTitle: 'Agenda', fileName: root.getAttribute('data-file') || 'agenda',
    initialStudent: Number(root.getAttribute('data-initial-student')) || 0,
    emptyText: 'Nothing on the agenda this week.',
    onTick: function (item, done) {
      if (mode === 'student') return post('/student/agenda/tick', { key: item.tickKey, done: done });
      return post('/guardian/child/agenda/tick?studentId=' + encodeURIComponent((item.studentIds || [])[0] || ''), { key: item.tickKey, done: done });
    },
  });
  (window.__spaCleanup = window.__spaCleanup || []).push(function () { agenda.destroy(); });
})();
