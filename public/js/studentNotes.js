// The student page's Notes tab (feature student_notes, views/partials/studentNotesTab.ejs, routes/studentNotesRoute.js).
// The notes are read when the tab is first opened, 8 at a time, pinned first and then the newest. A note's words are drawn
// through ManagiraRichNote.render (an allow-list) and everything else goes in with textContent. Add and Edit open the form
// in the shared right-side drawer under the app header; the list refreshes in place when it saves.
(function () {
  'use strict';
  var root = document.getElementById('sdNotes');
  if (!root || root.dataset.bound) return;
  root.dataset.bound = '1';

  var studentId = root.getAttribute('data-student');
  var canWrite = root.getAttribute('data-can-write') === '1';
  var studentName = root.getAttribute('data-name') || '';
  var list = document.getElementById('snList');
  var countEl = document.getElementById('snCount');
  var tabCount = document.getElementById('sdNotesBadge');
  var BASE = '/common/student-notes/' + encodeURIComponent(studentId);
  var PAGE = 8;
  var shown = 0, total = 0, loading = false, started = false, drawer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  var ICONS = {
    pin: '<path d="M12 17v5M9 3h6l-1 6 3 3H7l3-3z"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'
  };
  function icon(name, size) {
    var s = size || 16;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }
  function api(url, body) {
    var init = { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } };
    if (body !== undefined) { init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) throw new Error((d && d.error) || 'Something went wrong. Try again.');
        return d;
      });
    });
  }
  function when(iso) {
    if (!iso) return '';
    if (window.ManagiraTime && window.ManagiraTime.formatDateTime) return window.ManagiraTime.formatDateTime(iso, { month: 'short', day: 'numeric', year: 'numeric' });
    return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function setCount(n) {
    total = n;
    if (countEl) countEl.textContent = String(n);
    if (tabCount) { tabCount.textContent = String(n); tabCount.hidden = n === 0; }
  }
  function toast(message) {
    if (typeof window.appToast === 'function') { window.appToast(message); return; }
    var t = document.querySelector('.sn-toast');
    if (!t) {
      t = el('div', 'sn-toast');
      t.setAttribute('role', 'status');
      t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:13500;padding:10px 16px;border-radius:10px;background:#0f172a;color:#fff;font-size:13.5px;box-shadow:0 8px 24px rgba(15,23,42,.25)';
      document.body.appendChild(t);
    }
    t.textContent = message;
    t.hidden = false;
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.hidden = true; }, 3000);
  }
  function confirmBox(message, ok) {
    if (typeof window.appConfirm === 'function') return window.appConfirm(message, { ok: ok || 'Delete', danger: true });
    return Promise.resolve(window.confirm(message));
  }

  function card(n) {
    var c = el('article', 'sn__note' + (n.pinned ? ' is-pinned' : ''));
    c.setAttribute('data-note', n.id);
    var head = el('div', 'sn__head');
    var who = el('div', 'sn__who');
    who.appendChild(el('strong', null, n.createdByName || 'Staff'));
    who.appendChild(el('span', null, when(n.createdAt)));
    if (n.edited) { var e = el('span', 'sn__edited', 'Edited'); e.title = 'Last edited ' + when(n.updatedAt); who.appendChild(e); }
    if (n.pinned) { var p = el('span', 'sn__chip sn__chip--pin'); p.innerHTML = icon('pin', 11); p.appendChild(document.createTextNode('Pinned')); who.appendChild(p); }
    if (n.sourceLabel) who.appendChild(el('span', 'sn__chip', n.sourceLabel));
    if (n.visibility === 'managers') { var m = el('span', 'sn__chip sn__chip--managers'); m.innerHTML = icon('lock', 11); m.appendChild(document.createTextNode('Managers and supervisors only')); who.appendChild(m); }
    head.appendChild(who);
    if (n.canChange && canWrite) {
      var acts = el('div', 'sn__acts');
      acts.appendChild(action('pin', n.pinned ? 'Unpin note' : 'Pin note', n.pinned ? ' is-on' : '', function () { pin(n); }));
      acts.appendChild(action('edit', 'Edit note', '', function () { openForm(BASE + '/' + n.id + '/edit'); }));
      acts.appendChild(action('trash', 'Delete note', ' sn__act--danger', function () { remove(n); }));
      head.appendChild(acts);
    }
    c.appendChild(head);
    if (n.title) c.appendChild(el('h4', 'sn__ttl', n.title));
    var body = el('div', 'sn__body rn-text');
    window.ManagiraRichNote.render(body, n.bodyHtml);
    c.appendChild(body);
    // A long note is folded to a few lines; "Show more" opens it.
    requestAnimationFrame(function () {
      if (body.scrollHeight > 170) {
        body.classList.add('is-clamped');
        var more = el('button', 'sn__more', 'Show more');
        more.type = 'button';
        more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', function () {
          var open = body.classList.toggle('is-clamped');
          more.textContent = open ? 'Show more' : 'Show less';
          more.setAttribute('aria-expanded', open ? 'false' : 'true');
        });
        c.appendChild(more);
      }
    });
    return c;
  }
  function action(name, label, extra, run) {
    var b = el('button', 'sn__act' + extra);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon(name, 16);
    b.addEventListener('click', run);
    return b;
  }

  var moreBtn = null;
  function draw(notes, append) {
    if (!append) { list.textContent = ''; shown = 0; }
    var wait = list.querySelector('.sd-loading'); if (wait) wait.remove();
    if (moreBtn) { moreBtn.remove(); moreBtn = null; }
    notes.forEach(function (n) { list.appendChild(card(n)); });
    shown += notes.length;
    if (!shown) {
      var empty = el('div', 'sn__empty');
      empty.appendChild(el('strong', null, 'No notes yet'));
      empty.appendChild(document.createTextNode(canWrite ? 'Add a note to keep track of conversations, concerns or anything worth remembering.' : 'Nothing has been noted for this student.'));
      list.appendChild(empty);
    } else if (shown < total) {
      moreBtn = el('button', 'sn__more-list', 'Show more (' + (total - shown) + ' more)');
      moreBtn.type = 'button';
      moreBtn.addEventListener('click', function () { moreBtn.disabled = true; moreBtn.textContent = 'Loading…'; load(true); });
      list.appendChild(moreBtn);
    }
  }
  function load(append) {
    if (loading) return;
    loading = true;
    api(BASE + '/list.json?limit=' + PAGE + '&offset=' + (append ? shown : 0)).then(function (d) {
      setCount(d.total || 0);
      draw(d.notes || [], append);
    }).catch(function (e) {
      if (!append) { list.textContent = ''; list.appendChild(el('p', 'sn__empty', 'The notes could not be loaded. ' + e.message)); }
      else if (moreBtn) { moreBtn.disabled = false; moreBtn.textContent = 'Show more'; }
    }).then(function () { loading = false; });
  }

  function pin(n) {
    api(BASE + '/' + n.id + '/pin', { pinned: !n.pinned }).then(function () { load(false); toast(n.pinned ? 'Unpinned.' : 'Pinned to the top.'); }).catch(function (e) { toast(e.message); });
  }
  function remove(n) {
    confirmBox('Delete this note? This can\'t be undone.', 'Delete').then(function (yes) {
      if (!yes) return;
      api(BASE + '/' + n.id + '/delete', {}).then(function () { load(false); toast('Note deleted.'); }).catch(function (e) { toast(e.message); });
    });
  }

  // Add and Edit: the form page opens in the shared drawer; it tells this page when it saved.
  function openForm(url) {
    if (!window.ManagiraDrawer) { window.location.href = url; return; }
    if (!drawer) {
      drawer = window.ManagiraDrawer.create({
        id: 'studentNote', title: 'Student note', subtitle: studentName, width: 680, exactWidth: true, belowHeader: true,
        icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>'
      });
      window.addEventListener('message', function (event) {
        if (event.origin !== window.location.origin || !event.data || event.data.drawerId !== 'studentNote') return;
        if (event.data.studentNoteSaved) { drawer.close(); load(false); toast('Note saved.'); }
        else if (event.data.managiraDrawerCancel) drawer.close();
      });
    }
    drawer.open(url, { forceReload: true });
  }
  var add = document.getElementById('snAdd');
  if (add) add.addEventListener('click', function () { openForm(BASE + '/new'); });

  function start() { if (started) return; started = true; load(false); }
  window.addEventListener('sd:tab', function (e) { if (e.detail === 'notes') start(); });
  var startTab = String(location.hash).replace('#', '');
  try { if (!startTab) startTab = new URLSearchParams(location.search).get('tab') || ''; } catch (_e) { /* no query */ }
  if (startTab === 'notes') start();
})();
