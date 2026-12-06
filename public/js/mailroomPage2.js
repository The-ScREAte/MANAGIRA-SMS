// Mailroom Inbox: the messages parents send (parent portal "Messages"), school-wide.
(function () {
  const root = document.getElementById('mailroomRoot');
  if (!root || root.__inbox) return;
  root.__inbox = true;
  const byId = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUS = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved' };
  const when = (v) => {
    const d = new Date(v);
    const today = new Date();
    if (window.ManagiraTime) { const k = window.ManagiraTime.dayKey(d); const opt = { timeZone: window.ManagiraTime.zone() }; return k === window.ManagiraTime.todayKey() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...opt }) : d.toLocaleDateString([], { month: 'short', day: 'numeric', ...opt }); }
    return d.toDateString() === today.toDateString()
      ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };
  let threads = [];
  let filter = 'needs';
  let activeId = null;

  function setView(view) {
    const inbox = view === 'inbox';
    root.classList.toggle('is-inbox', inbox);
    byId('mrInbox').hidden = !inbox;
    root.querySelectorAll('[data-mr-view]').forEach((b) => {
      const on = b.dataset.mrView === view;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const url = new URL(location.href);
    if (inbox) url.searchParams.set('view', 'inbox'); else { url.searchParams.delete('view'); url.searchParams.delete('thread'); }
    history.replaceState(history.state, '', url);
  }
  root.querySelectorAll('[data-mr-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.mrView)));

  async function loadInbox() {
    try {
      const res = await fetch('/common/mailroom/inbox', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      threads = data.threads;
      const badge = byId('mrInboxBadge');
      badge.textContent = data.needsReply;
      badge.hidden = !data.needsReply;
      renderList();
    } catch (_) {
      byId('mrInboxRows').innerHTML = '<div class="mr-empty">Messages could not be loaded.</div>';
    }
  }

  function renderList() {
    const q = (byId('mrInboxSearch').value || '').trim().toLowerCase();
    const list = threads.filter((t) => {
      if (filter === 'needs' && !t.needs_reply) return false;
      if (filter === 'open' && t.status === 'resolved') return false;
      if (!q) return true;
      return `${t.guardian_name} ${t.student_name} ${t.class_name} ${t.subject}`.toLowerCase().includes(q);
    });
    byId('mrInboxRows').innerHTML = list.length ? list.map((t) => `
      <button type="button" class="mr-inbox-row${t.report_id === activeId ? ' is-active' : ''}" data-thread="${t.report_id}">
        <span class="mr-inbox-top">${t.needs_reply ? '<span class="mr-dot-new" title="Needs reply"></span>' : ''}<strong>${esc(t.guardian_name)}</strong><span class="mr-inbox-time">${esc(when(t.last_at))}</span></span>
        <span class="mr-inbox-subject">${esc(t.subject)}</span>
        <span class="mr-inbox-snippet">${t.last_sender_type === 'staff' ? 'You: ' : ''}${esc(t.last_message)}</span>
        <span class="mr-inbox-meta">${esc(t.student_name)}${t.class_name ? ' · ' + esc(t.class_name) : ''} <span class="mr-chip mr-chip--${t.needs_reply ? 'needs' : t.status}">${t.needs_reply ? 'Needs reply' : STATUS[t.status] || 'Open'}</span></span>
      </button>`).join('')
      : `<div class="mr-empty">${filter === 'needs' ? 'All caught up. No messages are waiting for a reply.' : 'No messages here.'}</div>`;
  }

  byId('mrInboxRows').addEventListener('click', (e) => {
    const row = e.target.closest('[data-thread]');
    if (row) openThread(Number(row.dataset.thread));
  });
  root.querySelectorAll('[data-inbox-filter]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.inboxFilter;
    root.querySelectorAll('[data-inbox-filter]').forEach((x) => x.classList.toggle('mr-filter-active', x === b));
    renderList();
  }));
  byId('mrInboxSearch').addEventListener('input', renderList);

  async function openThread(id) {
    activeId = id;
    renderList();
    const url = new URL(location.href);
    url.searchParams.set('view', 'inbox');
    url.searchParams.set('thread', id);
    history.replaceState(history.state, '', url);
    const pane = byId('mrThread');
    pane.innerHTML = '<div class="mr-empty mr-thread-empty">Loading conversation...</div>';
    try {
      const res = await fetch('/common/classReportDetail?reportId=' + id, { headers: { Accept: 'application/json' } });
      const d = await res.json();
      if (!d.success) throw new Error(d.error);
      const r = d.report;
      const t = threads.find((x) => x.report_id === id) || {};
      const opener = r.filed_by_name
        ? { staff: true, name: r.filed_by_name }
        : { staff: false, name: r.guardian_name };
      const msgs = [{ staff: opener.staff, name: opener.name, message: r.message, at: r.created_at }]
        .concat((d.replies || []).map((x) => ({ staff: x.sender_type !== 'guardian', name: x.sender_name, message: x.message, at: x.created_at })));
      pane.innerHTML = `
        <div class="mr-thread-head">
          <div>
            <h2>${esc(r.subject)}</h2>
            <p>${esc(r.student_name)}${t.class_name ? ' · ' + esc(t.class_name) : ''} · Parent: ${esc(r.guardian_name)} · <span class="mr-chip mr-chip--${esc(r.status)}">${STATUS[r.status] || 'Open'}</span></p>
          </div>
          <div class="mr-thread-actions">
            ${t.class_id ? `<a href="/common/classDashboard/${t.class_id}/reports?report=${id}" data-no-spa>Open in class</a>` : ''}
            <button type="button" data-status="${r.status === 'resolved' ? 'in_progress' : 'resolved'}">${r.status === 'resolved' ? 'Reopen' : 'Mark resolved'}</button>
          </div>
        </div>
        <div class="mr-thread-msgs" id="mrThreadMsgs">
          ${msgs.map((m) => `<div class="mr-msg${m.staff ? ' mr-msg--staff' : ''}"><div class="mr-msg-who"><strong>${esc(m.name || (m.staff ? 'Staff' : 'Parent'))}</strong><span>${m.staff ? 'Staff' : 'Parent'} · ${esc(new Date(m.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span></div><p>${esc(m.message)}</p></div>`).join('')}
        </div>
        <form class="mr-reply" id="mrReplyForm">
          <textarea id="mrReplyText" placeholder="Write a reply to ${esc(r.guardian_name)}..." aria-label="Reply" required></textarea>
          <button type="submit">Send reply</button>
        </form>`;
      const msgsEl = byId('mrThreadMsgs');
      msgsEl.scrollTop = msgsEl.scrollHeight;
      pane.querySelector('[data-status]').addEventListener('click', async (e) => {
        const status = e.currentTarget.dataset.status;
        const resp = await fetch('/common/parent-messages/' + id + '/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
        if (resp.ok) { await loadInbox(); openThread(id); }
      });
      byId('mrReplyForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = byId('mrReplyText').value.trim();
        if (!text) return;
        const btn = e.currentTarget.querySelector('button');
        btn.disabled = true;
        btn.textContent = 'Sending...';
        const resp = await fetch('/common/staffReplyToReport', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reportId: id, message: text }) });
        const out = await resp.json().catch(() => ({}));
        if (!resp.ok || out.success === false) {
          btn.disabled = false;
          btn.textContent = 'Send reply';
          alert((out && out.error) || 'Your reply could not be sent.');
          return;
        }
        await loadInbox();
        openThread(id);
      });
    } catch (_) {
      pane.innerHTML = '<div class="mr-empty mr-thread-empty">This conversation could not be loaded.</div>';
    }
  }

  const params = new URLSearchParams(location.search);
  const startThread = Number(params.get('thread'));
  if (params.get('view') === 'inbox' || startThread) setView('inbox');
  loadInbox().then(() => { if (startThread) openThread(startThread); });
})();
