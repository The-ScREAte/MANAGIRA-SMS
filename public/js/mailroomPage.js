(function () {
  const state = {
    contacts: [],
    channels: new Set(),
    selected: new Map(),
    orgChannels: { sms: false, whatsapp: false, email: false },
    contactLimit: 30,
    verifiedUntil: 0,
  };
  const CONTACT_PAGE = 20;
  const HISTORY_PAGE = 20;

  const CHANNEL_META = {
    sms: { label: 'Text message', field: 'phone', missing: 'no phone number' },
    whatsapp: { label: 'WhatsApp', field: 'phone', missing: 'no phone number' },
    email: { label: 'Email', field: 'email', missing: 'no email address' },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // SMS and WhatsApp both need a phone; Email needs an email.
  function channelField(channel) { return CHANNEL_META[channel]?.field || 'phone'; }

  function fmtDate(v) {
    if (!v) return '-';
    try { return new Date(v).toLocaleString(); } catch (_) { return '-'; }
  }

  // ---- Contacts ----
  function filteredContacts() {
    const query = ($('mrSearch').value || '').trim().toLowerCase();
    const className = $('mrClassFilter').value;
    return state.contacts.filter((c) => {
      if (className && !(c.classNames || []).includes(className)) return false;
      if (!query) return true;
      const hay = `${c.guardianName} ${(c.studentNames || []).join(' ')} ${(c.classNames || []).join(' ')} ${c.phone} ${c.email}`.toLowerCase();
      return hay.includes(query);
    });
  }

  function renderContacts() {
    const list = $('mrContactList');
    const filtered = filteredContacts();
    $('mrContactCount').textContent = `${filtered.length} contact${filtered.length === 1 ? '' : 's'}`;

    if (!filtered.length) {
      list.innerHTML = state.contacts.length
        ? '<div class="mr-empty">No contacts match.</div>'
        : '<div class="mr-empty"><strong style="display:block;margin-bottom:4px;color:var(--mr-text);font-size:14px">No contacts yet</strong>Parents and guardians show here once added to a student.</div>';
      updateSelectAllLabel(filtered);
      return;
    }

    // Long lists show a page at a time; "Show more" adds the next page.
    const shown = filtered.slice(0, state.contactLimit);
    const remaining = filtered.length - shown.length;

    // Recipient selection is independent of channel — which contacts can
    // actually be reached on a given channel is resolved at send time.
    list.innerHTML = shown.map((c) => {
      const checked = state.selected.has(c.id);
      const students = (c.studentNames || []).join(', ');
      const classes = (c.classNames || []).join(', ');
      const studentContactIds = (c.keys || [])
        .filter((key) => key.startsWith('student_contact:'))
        .map((key) => Number(key.slice('student_contact:'.length)))
        .filter((id) => Number.isInteger(id) && id > 0);
      return `<label class="mr-contact" data-key="${escapeHtml(c.id)}">
        <input type="checkbox" ${checked ? 'checked' : ''} aria-label="Select ${escapeHtml(c.guardianName)}">
        <div class="mr-contact-body">
          ${canSeeContacts && c.source !== 'student_contact'
            ? `<button type="button" class="mr-contact-open" data-open-contact title="Open contact card">${escapeHtml(c.guardianName)}</button>`
            : `<div class="mr-contact-name">${escapeHtml(c.guardianName)}</div>`}
          <div class="mr-contact-sub" title="${escapeHtml(students)}">${classes ? `<span class="mr-contact-classes">${escapeHtml(classes)}</span> · ` : ''}${escapeHtml(students || 'No linked student on file')}</div>
          <div class="mr-pill-row">
            <span class="mr-pill ${c.phone ? '' : 'mr-pill-missing'}">${c.phone ? escapeHtml(c.phone) : 'No phone'}</span>
            <span class="mr-pill ${c.email ? '' : 'mr-pill-missing'}">${c.email ? escapeHtml(c.email) : 'No email'}</span>
          </div>
        </div>
        ${studentContactIds.length ? `<span class="mr-contact-actions"><button type="button" class="mr-contact-delete" data-delete-student-contact title="Permanently delete this saved contact" aria-label="Permanently delete ${escapeHtml(c.guardianName)}" data-contact-method-ids="${studentContactIds.join(',')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg></button></span>` : ''}
      </label>`;
    }).join('') + (remaining > 0
      ? `<button type="button" class="mr-more-btn" data-action="more-contacts">Show ${Math.min(CONTACT_PAGE, remaining)} more (${remaining} not shown)</button>`
      : '');

    updateSelectAllLabel(filtered);
  }

  // One listener for the whole list (rows are re-rendered often).
  $('mrContactList').addEventListener('change', (e) => {
    const checkbox = e.target.closest('.mr-contact input[type="checkbox"]');
    if (!checkbox) return;
    const key = checkbox.closest('.mr-contact').getAttribute('data-key');
    const contact = state.contacts.find((c) => c.id === key);
    if (!contact) return;
    if (checkbox.checked) state.selected.set(key, contact);
    else state.selected.delete(key);
    updateRecipientCount();
  });
  $('mrContactList').addEventListener('click', (e) => {
    const deleteButton = e.target.closest('[data-delete-student-contact]');
    if (deleteButton) {
      e.preventDefault();
      e.stopPropagation();
      const card = deleteButton.closest('.mr-contact');
      const contact = state.contacts.find((entry) => entry.id === card?.getAttribute('data-key'));
      const ids = String(deleteButton.dataset.contactMethodIds || '')
        .split(',')
        .map((value) => Number(value))
        .filter((id) => Number.isInteger(id) && id > 0);
      if (contact && ids.length) deleteStudentContact(contact, ids, deleteButton);
      return;
    }
    const opener = e.target.closest('[data-open-contact]');
    if (opener) {
      e.preventDefault();
      const contact = state.contacts.find((c) => c.id === opener.closest('.mr-contact').getAttribute('data-key'));
      if (contact) openContactCard(contact);
      return;
    }
    if (e.target.closest('[data-action="more-contacts"]')) {
      state.contactLimit += CONTACT_PAGE;
      renderContacts();
    }
  });

  async function deleteStudentContact(contact, contactMethodIds, button) {
    const confirmed = await window.appConfirm(`Permanently delete the saved contact "${contact.guardianName}"? This cannot be undone.`);
    if (!confirmed) return;

    button.disabled = true;
    try {
      const res = await fetch('/account/messaging/mailroomDeleteStudentContact', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ contactMethodIds }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.success) throw new Error(out.message || 'The contact could not be deleted.');

      state.selected.delete(contact.id);
      await loadContacts();
      updateRecipientCount();
      showStatus(out.message || 'Contact permanently deleted.', true);
    } catch (error) {
      button.disabled = false;
      showStatus(error.message || 'The contact could not be deleted.', false);
    }
  }

  // ---- Contact card ----
  // Opened from a name in the contact list (needs "See Contacts"). The card itself is shared
  // with Parents & guardians: public/js/contactCard.js.
  const canSeeContacts = document.getElementById('mailroomRoot').dataset.canSeeContacts === '1';
  const contactCard = window.ManagiraContactCard.create($('mrCardBox'), {
    onClose: () => $('mrCard').classList.remove('mr-open'),
    // Keep the list (and any selection) in step with the saved details.
    onSaved: (c, saved) => {
      c.guardianName = `${saved.base.firstName} ${saved.base.lastName}`.trim();
      c.phone = saved.base.phone;
      c.email = saved.base.email;
      if (state.selected.has(c.id)) state.selected.set(c.id, c);
      renderContacts();
    },
  });
  function openContactCard(contact) {
    $('mrCard').classList.add('mr-open');
    contactCard.open(contact);
  }
  function closeContactCard() { contactCard.requestClose(); }
  $('mrCard').addEventListener('click', (e) => { if (e.target === $('mrCard')) closeContactCard(); });

  function updateRecipientCount() {
    const n = state.selected.size;
    $('mrRecipientCount').textContent = `${n} recipient${n === 1 ? '' : 's'} selected`;
    $('mrComposeSummary').textContent = `${n} recipient${n === 1 ? '' : 's'}`;
    $('mrSendBtn').disabled = n === 0 || state.channels.size === 0;
    $('mrClearSelection').hidden = n === 0;
    updateChannelReachability();
    updateChannelsVisibility();
    updateSelectAllLabel(filteredContacts());
    updateDirectoryToggleCount();
  }

  // On mobile the contact list is collapsed behind a toggle — show how many
  // are selected right on the toggle so that's visible without opening it.
  function updateDirectoryToggleCount() {
    const badge = $('mrDirectoryToggleCount');
    const n = state.selected.size;
    badge.textContent = n > 0 ? `${n} selected` : '';
    badge.style.display = n > 0 ? 'inline-block' : 'none';
  }

  // "Select all" covers every contact matching the search and class filter,
  // not just the ones currently shown.
  function updateSelectAllLabel(filtered) {
    const allSelected = filtered.length > 0 && filtered.every((c) => state.selected.has(c.id));
    const button = $('mrSelectAll');
    button.hidden = filtered.length === 0;
    button.textContent = allSelected ? 'Deselect all' : `Select all ${filtered.length}`;
  }

  function populateClassFilter() {
    const classes = [...new Set(state.contacts.flatMap((c) => c.classNames || []))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const select = $('mrClassFilter');
    select.innerHTML = '<option value="">All classes</option>' + classes.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    $('mrFilterRow').hidden = classes.length < 2;
    // Opened from a class ("Message all parents"): start with that class's families selected.
    const wanted = new URLSearchParams(window.location.search).get('class');
    if (wanted && classes.includes(wanted) && !state.classPreset) {
      state.classPreset = true;
      select.value = wanted;
      state.contacts.filter((c) => (c.classNames || []).includes(wanted)).forEach((c) => state.selected.set(c.id, c));
      updateRecipientCount();
    }
  }

  // ---- Compose ----
  // The channel checkboxes only matter once there's a message and/or a
  // recipient to send it to — keep them out of the way until then.
  function updateChannelsVisibility() {
    const hasMessage = Boolean($('mrMessage').value.trim());
    const hasRecipients = state.selected.size > 0;
    $('mrChannels').classList.toggle('mr-visible', hasMessage || hasRecipients);
    $('mrSubject').classList.toggle('mr-visible', state.channels.has('email'));
    updateSmsCounter();
  }

  // Same wording and maths as every other text screen (textMessageTools.js, utils/guardianMessaging).
  function updateSmsCounter() {
    const counter = $('mrSmsCounter');
    const show = state.channels.has('sms');
    counter.classList.toggle('mr-visible', show);
    if (!show) return;
    const raw = $('mrMessage').value;
    if (!window.ManagiraText) { counter.textContent = `${raw.trim().length} characters`; return; }
    const d = window.ManagiraText.describe(raw);
    counter.style.color = d.tooLong ? '#b91c1c' : '';
    counter.textContent = d.tooLong
      ? `${d.text}. That is too long for a text. Keep it to ${window.ManagiraText.MAX_SEGMENTS * 153} characters.`
      : d.changed ? `${d.text}. Accents, emoji and fancy quotes are simplified in text messages.` : d.text;
  }

  // Only channels this org actually has switched on ever appear — SMS/
  // WhatsApp are hidden entirely (not just disabled) when the org has no
  // active provider for them. Email always shows (Managira sends it directly).
  function renderChannelCheckboxes() {
    const container = $('mrChannels');
    const available = Object.keys(CHANNEL_META).filter((c) => state.orgChannels[c]);

    if (!available.length) {
      container.innerHTML = '<div class="mr-channel-empty">No messaging channel is active for this school yet. Turn on SMS, WhatsApp, or Email in Settings.</div>';
      return;
    }

    container.innerHTML = available.map((channel) => {
      const meta = CHANNEL_META[channel];
      return `<label class="mr-channel-check" data-channel="${channel}">
        <input type="checkbox" value="${channel}">
        <span>${escapeHtml(meta.label)}</span>
        <span class="mr-channel-note" data-note-for="${channel}"></span>
      </label>`;
    }).join('');

    container.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) state.channels.add(checkbox.value);
        else state.channels.delete(checkbox.value);
        updateRecipientCount();
      });
    });

    updateChannelReachability();
  }

  // Beyond the org having a channel switched on, the currently selected
  // recipients also need the right contact info for it. Grey out channels
  // that can't reach anyone selected, and explain why.
  function updateChannelReachability() {
    const container = $('mrChannels');
    const contacts = Array.from(state.selected.values());
    let anyUsable = false;

    container.querySelectorAll('label.mr-channel-check').forEach((label) => {
      const channel = label.getAttribute('data-channel');
      const meta = CHANNEL_META[channel];
      const checkbox = label.querySelector('input[type="checkbox"]');
      const note = label.querySelector('.mr-channel-note');

      if (!contacts.length) {
        checkbox.disabled = false;
        label.classList.remove('mr-channel-disabled');
        note.textContent = '';
        anyUsable = true;
        return;
      }

      const reachable = contacts.filter((c) => c[meta.field]).length;
      if (reachable === 0) {
        checkbox.disabled = true;
        if (checkbox.checked) {
          checkbox.checked = false;
          state.channels.delete(channel);
        }
        label.classList.add('mr-channel-disabled');
        note.textContent = `(selected recipient${contacts.length === 1 ? ' has' : 's have'} ${meta.missing})`;
      } else {
        checkbox.disabled = false;
        label.classList.remove('mr-channel-disabled');
        note.textContent = reachable < contacts.length ? `(${reachable}/${contacts.length} reachable)` : '';
        anyUsable = true;
      }
    });

    const hint = $('mrChannelHint');
    if (contacts.length && Object.keys(CHANNEL_META).some((c) => state.orgChannels[c]) && !anyUsable) {
      hint.style.display = 'block';
      hint.textContent = 'None of the selected recipients have a phone number or email on file for any active channel — add contact info for them first.';
    } else {
      hint.style.display = 'none';
    }
  }

  function showStatus(message, ok) {
    const el = $('mrStatus');
    el.style.display = 'block';
    el.style.background = ok ? '#f0fdf4' : '#fef2f2';
    el.style.color = ok ? '#166534' : '#b91c1c';
    el.style.border = ok ? '1px solid #bbf7d0' : '1px solid #fecaca';
    el.textContent = message;
  }

  async function loadChannelStatus() {
    try {
      const res = await fetch('/account/messaging/status');
      const data = await res.json();
      if (data.success) {
        state.orgChannels = {
          sms: Boolean(data.sms?.ready),
          whatsapp: Boolean(data.whatsapp?.ready),
          email: Boolean(data.email?.ready),
        };
      }
    } catch (_) {
      // Leave orgChannels at its all-false default — renderChannelCheckboxes
      // will show the "no channel active" message rather than guess.
    }
    renderChannelCheckboxes();
    updateSetupBanner();
    updateHistoryFilterVisibility();
  }

  // Text/WhatsApp filter chips (and their compose checkboxes) only ever
  // appear once that channel is activated under Settings -> Integrations.
  function updateHistoryFilterVisibility() {
    $('mrFilterChipSms').style.display = state.orgChannels.sms ? '' : 'none';
    $('mrFilterChipWhatsapp').style.display = state.orgChannels.whatsapp ? '' : 'none';
    if ((historyState.filter === 'sms' && !state.orgChannels.sms) || (historyState.filter === 'whatsapp' && !state.orgChannels.whatsapp)) {
      setHistoryFilter('all');
    }
  }

  // Text and WhatsApp both depend on the school activating a provider —
  // Email always works. Point straight at Integrations.
  function updateSetupBanner() {
    const banner = $('mrSetupBanner');
    const textEl = $('mrSetupBannerText');
    const smsOn = state.orgChannels.sms;
    const waOn = state.orgChannels.whatsapp;
    if (smsOn && waOn) {
      banner.style.display = 'none';
      return;
    }
    banner.style.display = 'flex';
    if (!smsOn && !waOn) {
      textEl.textContent = "Text and WhatsApp aren't set up for this school yet — only Email can be used to reach guardians.";
    } else if (!smsOn) {
      textEl.textContent = "Text messages aren't set up for this school yet. WhatsApp and Email are available.";
    } else {
      textEl.textContent = "WhatsApp isn't set up for this school yet. Text messages and Email are available.";
    }
  }

  async function loadContacts() {
    try {
      const res = await fetch('/account/messaging/mailroomDirectory');
      const data = await res.json();
      if (!data.success) { $('mrContactList').innerHTML = '<div class="mr-empty">Contacts did not load. Refresh the page.</div>'; return; }
      state.contacts = data.contacts || [];
      populateClassFilter();
      // Opened from a student's page ("Message parent"): that student's families are selected and shown.
      const wantedStudent = new URLSearchParams(window.location.search).get('student');
      if (wantedStudent) {
        const key = wantedStudent.trim().toLowerCase();
        const hits = state.contacts.filter((c) => (c.studentNames || []).some((n) => String(n).toLowerCase() === key));
        hits.forEach((c) => state.selected.set(c.id, c));
        if (hits.length) { $('mrSearch').value = wantedStudent.trim(); updateRecipientCount(); }
      }
      renderContacts();
    } catch (_) {
      $('mrContactList').innerHTML = '<div class="mr-empty">Contacts did not load. Refresh the page.</div>';
    }
  }

  // ---- History (paged, newest first) ----
  const READMORE_THRESHOLD = 140;
  const STATUS_BADGE_CLASS = { sent: 'mr-badge-sent', failed: 'mr-badge-failed', pending: 'mr-badge-pending' };
  const CHANNEL_LABEL = { sms: 'Text', whatsapp: 'WhatsApp', email: 'Email' };
  const historyState = { rows: [], filter: 'all', hasMore: false, pollTimer: null };

  function renderHistoryRow(row) {
    const contact = Array.isArray(row.recipient_emails) && row.recipient_emails.length ? row.recipient_emails[0] : '-';
    const metadata = row.metadata || {};
    const name = metadata.guardianName && metadata.guardianName !== 'Guardian' ? metadata.guardianName : '';
    const status = String(row.status || '').toLowerCase();
    const statusClass = STATUS_BADGE_CLASS[status] || 'mr-badge-failed';
    const messageText = metadata.message || '';
    const errorText = metadata.error || '';
    const isLong = messageText.length > READMORE_THRESHOLD;
    return `<div class="mr-message-card">
      <div class="mr-message-main">
        <span class="mr-badge mr-badge-channel">${escapeHtml(CHANNEL_LABEL[String(row.event_domain || '').toLowerCase()] || row.event_domain || '-')}</span>
        <span class="mr-message-recipient">${escapeHtml(name || contact)}</span>
        ${name ? `<span class="mr-message-contact">${escapeHtml(contact)}</span>` : ''}
        <span class="mr-badge ${statusClass}">${escapeHtml(row.status || '-')}</span>
        <span class="mr-message-actor">by ${escapeHtml(row.actor_name || '-')}</span>
        ${status === 'failed' ? `<button type="button" class="mr-resend-btn" data-action="resend" data-id="${row.id}">Resend</button>` : ''}
      </div>
      ${metadata.emailSubject ? `<div class="mr-message-subject">Subject: ${escapeHtml(metadata.emailSubject)}</div>` : ''}
      ${messageText ? `<div class="mr-message-text-wrap">
        <div class="mr-message-text">${escapeHtml(messageText)}</div>
        ${isLong ? `<span class="mr-readmore" data-action="toggle-message">Read more</span>` : ''}
      </div>` : ''}
      ${status === 'failed' && errorText ? `<div class="mr-message-error">${escapeHtml(errorText)}</div>` : ''}
      <span class="mr-message-when">${escapeHtml(fmtDate(row.updated_at || row.created_at))}</span>
      <div class="mr-message-meta-phone">${name ? `<span class="mr-mm-contact">${escapeHtml(contact)}</span>` : ''}<span class="mr-mm-actor">by ${escapeHtml(row.actor_name || '-')}</span><span class="mr-mm-when">${escapeHtml(fmtDate(row.updated_at || row.created_at))}</span></div>
    </div>`;
  }

  function renderHistory() {
    const wrap = $('mrHistoryRows');
    if (!historyState.rows.length) {
      wrap.innerHTML = `<div class="mr-empty">${historyState.filter === 'all' ? 'No messages sent yet.' : 'No messages on this channel yet.'}</div>`;
    } else {
      wrap.innerHTML = historyState.rows.map(renderHistoryRow).join('');
    }
    $('mrHistoryMore').hidden = !historyState.hasMore;
  }

  // reset = reload from the newest; otherwise append the next page.
  // Returns true if any loaded row is still pending.
  async function loadHistory({ reset = true } = {}) {
    const wrap = $('mrHistoryRows');
    if (reset && !wrap.querySelector('.mr-message-card')) {
      wrap.innerHTML = '<div class="mr-empty">Loading history...</div>';
    }
    const offset = reset ? 0 : historyState.rows.length;
    const limit = reset ? Math.max(HISTORY_PAGE, historyState.rows.length) : HISTORY_PAGE;
    const params = new URLSearchParams({ limit: String(Math.min(limit, 100)), offset: String(offset) });
    if (historyState.filter !== 'all') params.set('channel', historyState.filter);
    try {
      const res = await fetch(`/account/messaging/mailroomHistory?${params}`);
      const data = await res.json();
      if (!data.success || !Array.isArray(data.history)) {
        wrap.innerHTML = '<div class="mr-empty">Error loading history.</div>';
        return false;
      }
      historyState.rows = reset ? data.history : historyState.rows.concat(data.history);
      historyState.hasMore = Boolean(data.hasMore);
      renderHistory();
      return historyState.rows.some((row) => String(row.status || '').toLowerCase() === 'pending');
    } catch (_) {
      wrap.innerHTML = '<div class="mr-empty">Error loading history.</div>';
      return false;
    }
  }

  function setHistoryFilter(channel) {
    historyState.filter = channel;
    document.querySelectorAll('#mrHistoryFilters .mr-filter-chip').forEach((el) => {
      el.classList.toggle('mr-filter-active', el.dataset.channel === channel);
    });
    historyState.rows = [];
    loadHistory();
  }

  // Refreshes history every couple of seconds until nothing is pending (or
  // 3 minutes pass), so a send's pending -> sent/failed flip shows up
  // without reloading the page.
  function pollHistoryUntilSettled() {
    if (historyState.pollTimer) clearInterval(historyState.pollTimer);
    let attempts = 0;
    historyState.pollTimer = setInterval(async () => {
      attempts += 1;
      const stillPending = await loadHistory();
      if (!stillPending || attempts >= 90) {
        clearInterval(historyState.pollTimer);
        historyState.pollTimer = null;
        if (!stillPending && historyState.lastBatch) reportBatchOutcome();
      }
    }, 2000);
  }

  // When a send has settled: one plain sentence, e.g. "Sent to 42 people. 3 couldn't be sent: ..."
  function reportBatchOutcome() {
    const ids = historyState.lastBatch;
    historyState.lastBatch = null;
    const rows = historyState.rows.filter((r) => ids.has(String(r.id)));
    if (!rows.length) return;
    // History shows the newest page only; for a bigger send say so rather than count part of it.
    if (rows.length < ids.size) { showStatus('Finished sending. See History for each person.', true); return; }
    const sent = rows.filter((r) => r.status === 'sent').length;
    const failed = rows.filter((r) => r.status === 'failed');
    const reasons = {};
    failed.forEach((r) => { const why = (r.metadata && r.metadata.error) || 'Send failed.'; reasons[why] = (reasons[why] || 0) + 1; });
    const why = Object.keys(reasons).sort((a, b) => reasons[b] - reasons[a])[0];
    const plural = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
    showStatus(`Sent to ${plural(sent)}.${failed.length ? ` ${failed.length} couldn't be sent${why ? `: ${why}` : '.'} See History to try again.` : ''}`, !failed.length);
  }

  // Timers can be throttled in a background tab — catch up when it's back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && historyState.pollTimer) loadHistory();
  });

  // ---- Confirm dialog (summary + password when needed) ----
  // The password is never stored in the browser. After a correct password
  // the server remembers it for a short while, so the field is only shown
  // when it's actually needed.
  const confirmDialog = { onConfirm: null };

  function openConfirm({ title, summary, preview, confirmLabel, onConfirm }) {
    $('mrConfirmTitle').textContent = title;
    $('mrConfirmSummary').textContent = summary;
    $('mrConfirmPreview').textContent = preview || '';
    $('mrConfirmPreview').style.display = preview ? 'block' : 'none';
    $('mrConfirmOk').textContent = confirmLabel;
    $('mrConfirmOk').disabled = false;
    $('mrConfirmError').textContent = '';
    $('mrConfirmPassword').value = '';
    $('mrConfirmPasswordWrap').style.display = Date.now() < state.verifiedUntil ? 'none' : 'block';
    confirmDialog.onConfirm = onConfirm;
    $('mrConfirmBackdrop').classList.add('mr-open');
    if ($('mrConfirmPasswordWrap').style.display !== 'none') $('mrConfirmPassword').focus();
    else $('mrConfirmOk').focus();
  }

  function closeConfirm() {
    $('mrConfirmBackdrop').classList.remove('mr-open');
    $('mrConfirmPassword').value = '';
    confirmDialog.onConfirm = null;
  }

  async function runConfirm() {
    if (!confirmDialog.onConfirm) return;
    const passwordShown = $('mrConfirmPasswordWrap').style.display !== 'none';
    const password = passwordShown ? $('mrConfirmPassword').value : '';
    if (passwordShown && !password) {
      $('mrConfirmError').textContent = 'Enter your password to confirm.';
      return;
    }
    $('mrConfirmOk').disabled = true;
    $('mrConfirmError').textContent = '';
    const outcome = await confirmDialog.onConfirm(password);
    if (outcome && outcome.needsPassword) {
      // The remembered confirmation expired or the password was wrong.
      state.verifiedUntil = 0;
      $('mrConfirmPasswordWrap').style.display = 'block';
      $('mrConfirmError').textContent = outcome.message || 'Enter your password to confirm.';
      $('mrConfirmPassword').value = '';
      $('mrConfirmPassword').focus();
      $('mrConfirmOk').disabled = false;
      return;
    }
    closeConfirm();
  }

  function rememberVerification(minutes) {
    // A minute shorter than the server's window, so the field reappears
    // before the server would ask for it.
    state.verifiedUntil = Date.now() + Math.max(0, (Number(minutes) || 15) - 1) * 60000;
  }

  $('mrConfirmOk').addEventListener('click', runConfirm);
  $('mrConfirmCancel').addEventListener('click', closeConfirm);
  $('mrConfirmBackdrop').addEventListener('click', (e) => { if (e.target === $('mrConfirmBackdrop')) closeConfirm(); });
  $('mrConfirmPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') runConfirm(); });

  // ---- Send / resend ----
  function sendMessage() {
    const message = $('mrMessage').value.trim();
    const channels = Array.from(state.channels);
    if (!message) { showStatus('Type a message first.', false); return; }
    if (!state.selected.size) { showStatus('Select at least one recipient.', false); return; }
    if (!channels.length) { showStatus('Choose at least one channel.', false); return; }

    const contacts = Array.from(state.selected.values());
    const perChannel = channels.map((channel) => {
      const field = channelField(channel);
      const recipients = contacts.filter((c) => c[field]).map((c) => ({
        keys: c.keys,
        guardianId: c.guardianId,
        source: c.source,
        guardianName: c.guardianName,
        studentName: (c.studentNames || [])[0] || '',
      }));
      return { channel, recipients };
    }).filter((entry) => entry.recipients.length);

    if (!perChannel.length) {
      showStatus('None of the selected recipients have the contact info the chosen channel(s) need.', false);
      return;
    }

    if (state.channels.has('sms') && window.ManagiraText && window.ManagiraText.describe(message).tooLong) {
      showStatus(`This text is too long. Shorten it to ${window.ManagiraText.MAX_SEGMENTS * 153} characters or fewer.`, false);
      return;
    }

    const emailSubject = $('mrSubject').value.trim();
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const summary = perChannel.map((entry) => {
      const missing = contacts.length - entry.recipients.length;
      const noun = CHANNEL_META[entry.channel].field === 'phone' ? 'phone number' : 'email address';
      return `${CHANNEL_META[entry.channel].label}: ${plural(entry.recipients.length, 'person', 'people')}${missing ? ` (${plural(missing, 'contact has', 'contacts have')} no ${noun} and will be skipped)` : ''}`;
    }).join('. ');
    const smsPreview = state.channels.has('sms') && window.ManagiraText ? window.ManagiraText.describe(message) : null;
    openConfirm({
      title: 'Send message',
      summary: `${summary}.${smsPreview ? ` ${smsPreview.text} each.` : ''}${emailSubject && state.channels.has('email') ? ` Subject: ${emailSubject}.` : ''}`,
      preview: smsPreview && !state.channels.has('whatsapp') && !state.channels.has('email') ? smsPreview.clean : message,
      confirmLabel: 'Send',
      onConfirm: (password) => submitSend({ perChannel, message, emailSubject, password }),
    });
  }

  async function submitSend({ perChannel, message, emailSubject, password }) {
    const sendBtn = $('mrSendBtn');
    sendBtn.disabled = true;
    const previousLabel = sendBtn.textContent;
    sendBtn.textContent = 'Sending...';
    try {
      // The server writes each recipient as "pending" and answers right away;
      // the provider round trips happen in the background. The password (if
      // any) is checked by the first request; the rest use the server's
      // remembered confirmation.
      const results = [];
      for (const [index, entry] of perChannel.entries()) {
        // eslint-disable-next-line no-await-in-loop
        const res = await fetch('/account/messaging/mailroomSend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            channel: entry.channel,
            message,
            emailSubject: entry.channel === 'email' ? emailSubject : '',
            recipients: entry.recipients,
            password: index === 0 ? password : '',
          }),
        });
        // eslint-disable-next-line no-await-in-loop
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 && index === 0) return { needsPassword: true, message: data.message };
        results.push(data);
        if (data.success && data.verifiedForMinutes) rememberVerification(data.verifiedForMinutes);
      }

      const failure = results.find((r) => r.success === false);
      const total = results.reduce((sum, r) => sum + (Array.isArray(r.rows) ? r.rows.length : 0), 0);
      const skipped = results.reduce((sum, r) => sum + (Number(r.skippedOutOfScope) || 0), 0);
      if (failure && !total) {
        showStatus(failure.message || 'Unable to send.', false);
      } else {
        historyState.lastBatch = new Set(results.flatMap((r) => (Array.isArray(r.rows) ? r.rows.map((row) => String(row.id)) : [])));
        showStatus(`Sending to ${total} recipient${total === 1 ? '' : 's'}...${skipped ? ` ${skipped} outside your mailroom access were skipped.` : ''}${failure ? ` Some channels failed: ${failure.message}` : ''}`, !failure);
        $('mrMessage').value = '';
        $('mrSubject').value = '';
        updateChannelsVisibility();
        loadHistory();
        pollHistoryUntilSettled();
      }
      return null;
    } catch (_) {
      showStatus('Network error — nothing was confirmed as sent. Check History before trying again.', false);
      return null;
    } finally {
      sendBtn.textContent = previousLabel;
      sendBtn.disabled = state.selected.size === 0 || state.channels.size === 0;
    }
  }

  function resendMessage(id) {
    const row = historyState.rows.find((r) => String(r.id) === String(id));
    const contact = row && Array.isArray(row.recipient_emails) ? row.recipient_emails[0] : '';
    openConfirm({
      title: 'Resend message',
      summary: contact ? `Resend to ${contact}` : 'Resend this message',
      preview: row?.metadata?.message || '',
      confirmLabel: 'Resend',
      onConfirm: async (password) => {
        try {
          const res = await fetch('/account/messaging/mailroomResend', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ id, password }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.status === 401) return { needsPassword: true, message: data.message };
          if (!data.success) { showStatus(data.message || 'Unable to resend.', false); return null; }
          if (password) rememberVerification(15);
          showStatus('Resending...', true);
          loadHistory();
          pollHistoryUntilSettled();
        } catch (_) {
          showStatus('Network error — resend failed.', false);
        }
        return null;
      },
    });
  }

  $('mrHistoryRows').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'resend') {
      resendMessage(btn.dataset.id);
    } else if (btn.dataset.action === 'toggle-message') {
      const textEl = btn.closest('.mr-message-text-wrap').querySelector('.mr-message-text');
      const expanded = textEl.classList.toggle('mr-expanded');
      btn.textContent = expanded ? 'Show less' : 'Read more';
    }
  });
  $('mrHistoryMore').addEventListener('click', () => loadHistory({ reset: false }));
  $('mrHistoryFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.mr-filter-chip');
    if (chip) setHistoryFilter(chip.dataset.channel);
  });

  $('mrSearch').addEventListener('input', () => { state.contactLimit = CONTACT_PAGE; renderContacts(); });
  $('mrClassFilter').addEventListener('change', () => { state.contactLimit = CONTACT_PAGE; renderContacts(); });
  $('mrMessage').addEventListener('input', updateChannelsVisibility);
  $('mrDirectoryControlsToggle').addEventListener('click', () => {
    const expanded = $('mrDirectoryControlsToggle').getAttribute('aria-expanded') !== 'true';
    $('mrDirectoryControlsToggle').setAttribute('aria-expanded', String(expanded));
    $('mrDirectoryControls').hidden = !expanded;
    $('mrDirectoryControlsToggle').querySelector('span').textContent = expanded ? 'Hide filters' : 'Search & filters';
    if (expanded) $('mrSearch').focus();
  });
  $('mrComposeToggle').addEventListener('click', () => {
    const expanded = $('mrComposeToggle').getAttribute('aria-expanded') !== 'true';
    $('mrComposeToggle').setAttribute('aria-expanded', String(expanded));
    $('mrComposeFields').hidden = !expanded;
    $('mrComposeToggle').querySelector('span').textContent = expanded ? 'Close' : 'Compose';
    if (expanded) $('mrMessage').focus();
  });
  $('mrSelectAll').addEventListener('click', () => {
    const filtered = filteredContacts();
    const allSelected = filtered.length > 0 && filtered.every((c) => state.selected.has(c.id));
    filtered.forEach((c) => {
      if (allSelected) state.selected.delete(c.id);
      else state.selected.set(c.id, c);
    });
    renderContacts();
    updateRecipientCount();
  });
  $('mrClearSelection').addEventListener('click', () => {
    state.selected.clear();
    renderContacts();
    updateRecipientCount();
  });
  $('mrSendBtn').addEventListener('click', sendMessage);

  // Mobile-only right-side drawer for the contact list.
  function openContactsDrawer() {
    $('mrDirectory').classList.add('mr-drawer-open');
    $('mrDrawerBackdrop').classList.add('mr-drawer-open');
    $('mrDirectoryToggle').setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
  }
  function closeContactsDrawer() {
    $('mrDirectory').classList.remove('mr-drawer-open');
    $('mrDrawerBackdrop').classList.remove('mr-drawer-open');
    $('mrDirectoryToggle').setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }
  $('mrDirectoryToggle').addEventListener('click', openContactsDrawer);
  $('mrDirectoryClose').addEventListener('click', closeContactsDrawer);
  /* the backdrop does not close the panel */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('mrCard').classList.contains('mr-open')) closeContactCard();
    else if ($('mrConfirmBackdrop').classList.contains('mr-open')) closeConfirm();
    else closeContactsDrawer();
  });

  // Passwords were kept in this tab by an earlier version; clear any left over.
  try { window.sessionStorage && sessionStorage.removeItem('mailroomVerifiedPassword'); } catch (_) {}

  loadChannelStatus();
  loadContacts();
  loadHistory();
})();
