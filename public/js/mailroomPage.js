(function () {
  const state = {
    contacts: [],
    channels: new Set(),
    selected: new Map(),
    orgChannels: { sms: false, whatsapp: false, email: false },
    contactLimit: 30,
    verifiedUntil: 0,
    canSetUp: false,
    schoolName: '',
    reach: null,
    reachTimer: null,
    reachSeq: 0,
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
        : '<div class="mr-empty"><strong class="mr-empty-title">No contacts yet</strong>Parents and guardians show here once they are added to a student.</div>';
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
    $('mrPreviewBtn').disabled = n === 0 || state.channels.size === 0;
    $('mrClearSelection').hidden = n === 0;
    updateChannelReachability();
    updateChannelsVisibility();
    updateSelectAllLabel(filteredContacts());
    updateDirectoryToggleCount();
    scheduleReach();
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
    $('mrSubject').classList.toggle('mr-visible', state.channels.has('email'));
    $('mrPreviewBtn').disabled = state.selected.size === 0 || state.channels.size === 0;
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
      container.innerHTML = '<div class="mr-channel-empty">No way to send messages is set up for this school yet.</div>';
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
        note.textContent = `(${contacts.length === 1 ? 'the person you selected has' : 'none of the people you selected have'} ${meta.missing})`;
      } else {
        checkbox.disabled = false;
        label.classList.remove('mr-channel-disabled');
        note.textContent = reachable < contacts.length ? `(${reachable} of ${contacts.length} can be reached)` : '';
        anyUsable = true;
      }
    });

    const hint = $('mrChannelHint');
    if (contacts.length && Object.keys(CHANNEL_META).some((c) => state.orgChannels[c]) && !anyUsable) {
      hint.style.display = 'block';
      hint.textContent = 'None of the people you selected have a phone number or email address on file. Add their details first.';
    } else {
      hint.style.display = 'none';
    }
  }

  // One result line under the Send button. `actions` are small buttons: [{ label, run }].
  function showStatus(message, ok, actions) {
    const el = $('mrStatus');
    el.style.display = 'block';
    el.classList.toggle('is-bad', !ok);
    el.textContent = message;
    if (actions && actions.length) {
      const row = document.createElement('div');
      row.className = 'mr-status-actions';
      actions.forEach((action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mr-quiet';
        button.textContent = action.label;
        button.addEventListener('click', action.run);
        row.appendChild(button);
      });
      el.appendChild(row);
    }
  }

  // ---- Who will receive it (counted by the server the way a send counts) ----
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // One list of sentences per chosen channel, the same wording as the Send report window.
  function reachLines(reach, channel) {
    const lines = [];
    if (channel === 'email') {
      lines.push(`<strong>${plural(reach.email, 'guardian', 'guardians')}</strong> will receive this email.`);
      if (reach.noEmail) lines.push(`${plural(reach.noEmail, 'guardian has', 'guardians have')} no email address and will be skipped.`);
      if (reach.sharedEmails) lines.push(`${plural(reach.sharedEmails, 'contact shares', 'contacts share')} an address with someone else, so it goes there once.`);
    } else {
      const what = channel === 'sms' ? 'text message' : 'WhatsApp message';
      lines.push(`<strong>${plural(reach.phone, 'guardian', 'guardians')}</strong> will receive this ${what}.`);
      if (reach.noPhone) lines.push(`${plural(reach.noPhone, 'guardian has', 'guardians have')} no phone number and will be skipped.`);
      if (reach.unusablePhones) lines.push(`${plural(reach.unusablePhones, 'guardian has a number that can\'t', 'guardians have numbers that can\'t')} receive messages and will be skipped.`);
      if (reach.sharedPhones) lines.push(`${plural(reach.sharedPhones, 'contact shares', 'contacts share')} a number with someone else, so it goes there once.`);
    }
    return lines;
  }

  async function fetchReach() {
    const recipients = Array.from(state.selected.values()).map((c) => ({ keys: c.keys, guardianId: c.guardianId, source: c.source }));
    const res = await fetch('/account/messaging/mailroomReach', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ recipients }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || 'Could not count who will receive this.');
    state.schoolName = data.schoolName || state.schoolName;
    return data;
  }

  function scheduleReach() {
    clearTimeout(state.reachTimer);
    const box = $('mrReach');
    const channels = Array.from(state.channels);
    if (!state.selected.size || !channels.length) { box.hidden = true; state.reach = null; return; }
    const seq = ++state.reachSeq;
    state.reachTimer = setTimeout(async () => {
      try {
        const data = await fetchReach();
        if (seq !== state.reachSeq) return;
        state.reach = data;
        box.innerHTML = channels.map((channel) => {
          const lines = reachLines(data.reach, channel);
          return `<div>${lines.join(' ')}</div>`;
        }).join('');
        box.hidden = false;
      } catch (_) {
        if (seq === state.reachSeq) box.hidden = true;
      }
    }, 450);
  }

  async function loadChannelStatus() {
    try {
      const res = await fetch('/account/messaging/status');
      const data = await res.json();
      if (data.success) {
        state.canSetUp = Boolean(data.canSetUp);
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
  // appear once that channel is activated under Management Tools > Products & integrations.
  function updateHistoryFilterVisibility() {
    $('mrFilterChipSms').style.display = state.orgChannels.sms ? '' : 'none';
    $('mrFilterChipWhatsapp').style.display = state.orgChannels.whatsapp ? '' : 'none';
    if ((historyState.filter === 'sms' && !state.orgChannels.sms) || (historyState.filter === 'whatsapp' && !state.orgChannels.whatsapp)) {
      setHistoryFilter('all');
    }
  }

  // Text and WhatsApp both depend on the school activating a provider —
  // Email always works. Point straight at Products & integrations.
  function updateSetupBanner() {
    const banner = $('mrSetupBanner');
    const textEl = $('mrSetupBannerText');
    const smsOn = state.orgChannels.sms;
    const waOn = state.orgChannels.whatsapp;
    // The notice is optional: the X hides it on this device for this situation (a different one shows again).
    const hideKey = `mr-setup-hidden:${smsOn ? 1 : 0}${waOn ? 1 : 0}`;
    let hidden = false;
    try { hidden = window.localStorage.getItem(hideKey) === '1'; } catch (_) { /* storage blocked: it just shows */ }
    if ((smsOn && waOn) || hidden) {
      banner.style.display = 'none';
      return;
    }
    const closeBtn = $('mrSetupX');
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', () => {
        try { window.localStorage.setItem(hideKey, '1'); } catch (_) { /* storage blocked: hidden for now */ }
        banner.style.display = 'none';
      });
    }
    banner.style.display = 'flex';
    const who = state.canSetUp ? '' : " Ask your school's manager to set them up.";
    if (!smsOn && !waOn) {
      textEl.textContent = `Text messages and WhatsApp aren't set up for this school yet. Email is available.${who}`;
    } else if (!smsOn) {
      textEl.textContent = `Text messages aren't set up for this school yet. WhatsApp and Email are available.${who}`;
    } else {
      textEl.textContent = `WhatsApp isn't set up for this school yet. Text messages and Email are available.${who}`;
    }
    // The link is only for someone who can open Products & integrations.
    $('mrSetupLink').hidden = !state.canSetUp;
  }

  async function loadContacts() {
    try {
      const res = await fetch('/account/messaging/mailroomDirectory');
      const data = await res.json();
      if (!data.success) { $('mrContactList').innerHTML = '<div class="mr-empty">Contacts could not be loaded. Refresh the page to try again.</div>'; return; }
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
      $('mrContactList').innerHTML = '<div class="mr-empty">Contacts could not be loaded. Refresh the page to try again.</div>';
    }
  }

  // ---- History (paged 20 at a time like every long list, newest first) ----
  const STATUS_BADGE_CLASS = { sent: 'mr-badge-sent', failed: 'mr-badge-failed', pending: 'mr-badge-pending' };
  const STATUS_LABEL = { sent: 'Sent', failed: 'Failed', pending: 'Sending' };
  const CHANNEL_LABEL = { sms: 'Text', whatsapp: 'WhatsApp', email: 'Email' };
  const historyState = { rows: [], filter: 'all', status: '', total: 0, pollTimer: null, failedCounts: {}, pager: null };

  function renderHistoryRow(row) {
    const contact = Array.isArray(row.recipient_emails) && row.recipient_emails.length ? row.recipient_emails[0] : '-';
    const metadata = row.metadata || {};
    const name = metadata.guardianName && metadata.guardianName !== 'Guardian' ? metadata.guardianName : '';
    const status = String(row.status || '').toLowerCase();
    const text = metadata.emailSubject ? `${metadata.emailSubject}: ${metadata.message || ''}` : (metadata.message || '');
    return `<button type="button" class="mr-message-card" data-action="open" data-id="${escapeHtml(row.id)}">
      <span class="mr-badge mr-badge-channel">${escapeHtml(CHANNEL_LABEL[String(row.event_domain || '').toLowerCase()] || row.event_domain || '-')}</span>
      <span class="mr-hr-who">
        <span class="mr-hr-name">${escapeHtml(name || contact)}${name ? ` <span class="mr-message-contact">${escapeHtml(contact)}</span>` : ''}</span>
        <span class="mr-hr-text">${escapeHtml(text)}</span>
      </span>
      <span class="mr-badge ${STATUS_BADGE_CLASS[status] || 'mr-badge-failed'}">${escapeHtml(STATUS_LABEL[status] || row.status || '-')}</span>
      <span class="mr-hr-when">${escapeHtml(fmtDate(row.updated_at || row.created_at))}</span>
    </button>`;
  }

  // One strip per earlier send with several failures: send all of those again in one go.
  function failedStrips() {
    const seen = new Set();
    const strips = [];
    historyState.rows.forEach((row) => {
      const batch = row.batch_id;
      const n = Number((historyState.failedCounts || {})[batch]) || 0;
      if (!batch || seen.has(batch) || n < 2) return;
      seen.add(batch);
      const channel = CHANNEL_LABEL[String(row.event_domain || '').toLowerCase()] || 'message';
      strips.push(`<div class="mr-failed-strip"><span><strong>${n}</strong> ${escapeHtml(channel.toLowerCase())} messages from ${escapeHtml(fmtDate(row.created_at))} didn't send.</span><button type="button" class="mr-quiet" data-action="resend-batch" data-batch="${escapeHtml(batch)}" data-count="${n}">Send ${n} again</button></div>`);
    });
    return strips.join('');
  }

  function renderHistory() {
    const wrap = $('mrHistoryRows');
    if (!historyState.rows.length) {
      const filtered = historyState.filter !== 'all' || historyState.status;
      wrap.innerHTML = `<div class="mr-empty"><strong class="mr-empty-title">${filtered ? 'No messages match' : 'Nothing sent yet'}</strong>${filtered ? 'Try another channel or status.' : 'Messages you send to families will be listed here, newest first.'}</div>`;
    } else {
      wrap.innerHTML = failedStrips() + historyState.rows.map(renderHistoryRow).join('');
    }
  }

  // Loads the page the pager is on. Returns true if any loaded row is still pending.
  async function loadHistory() {
    const wrap = $('mrHistoryRows');
    if (!wrap.querySelector('.mr-message-card')) wrap.innerHTML = '<div class="mr-empty">Loading history...</div>';
    const pager = historyState.pager;
    const size = pager ? pager.state.size : HISTORY_PAGE;
    const page = pager ? pager.state.page : 1;
    const params = new URLSearchParams({ limit: String(size), offset: String((page - 1) * size) });
    if (historyState.filter !== 'all') params.set('channel', historyState.filter);
    if (historyState.status) params.set('status', historyState.status);
    try {
      const res = await fetch(`/account/messaging/mailroomHistory?${params}`);
      const data = await res.json();
      if (!data.success || !Array.isArray(data.history)) {
        wrap.innerHTML = '<div class="mr-empty">History could not be loaded. Refresh the page to try again.</div>';
        return false;
      }
      historyState.rows = data.history;
      historyState.total = Number(data.total) || data.history.length;
      historyState.failedCounts = data.failedCounts || {};
      renderHistory();
      if (pager) pager.show(historyState.total, page);
      return historyState.rows.some((row) => String(row.status || '').toLowerCase() === 'pending');
    } catch (_) {
      wrap.innerHTML = '<div class="mr-empty">History could not be loaded. Refresh the page to try again.</div>';
      return false;
    }
  }

  function setHistoryFilter(channel) {
    historyState.filter = channel;
    document.querySelectorAll('#mrHistoryFilters .mr-filter-chip').forEach((el) => {
      el.classList.toggle('mr-filter-active', el.dataset.channel === channel);
    });
    if (historyState.pager) historyState.pager.state.page = 1;
    historyState.rows = [];
    loadHistory();
  }

  // The pager is the app's own (public/js/listPager.js): 20 a time, the choice remembered.
  if (window.ManagiraPager) {
    historyState.pager = window.ManagiraPager.create({ mount: $('mrHistoryPager'), key: 'mailroom-history', total: 0, defaultSize: HISTORY_PAGE, label: 'History pages', onChange: () => loadHistory() });
  }
  $('mrStatusFilter').addEventListener('change', () => {
    historyState.status = $('mrStatusFilter').value;
    if (historyState.pager) historyState.pager.state.page = 1;
    loadHistory();
  });

  // Each message opens in the right-hand panel under the header: its text and who got it.
  let detailDrawer = null;
  function openDetail(id) {
    if (!window.ManagiraDrawer) return;
    if (!detailDrawer) {
      detailDrawer = window.ManagiraDrawer.create({
        id: 'mailroomMessage',
        icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v12H8l-4 4z"/></svg>',
        title: 'Message',
        subtitle: 'Who received it',
        width: 560,
        exactWidth: true,
        belowHeader: true,
        closeOnOutside: true,
      });
      // The panel asks for a resend; the confirm step and password are this page's.
      window.addEventListener('message', (event) => {
        if (event.origin !== window.location.origin || !event.data || event.data.drawerId !== 'mailroomMessage' || !event.data.mailroomResend) return;
        const ask = event.data.mailroomResend;
        detailDrawer.close();
        if (ask.batchId) resendBatches([String(ask.batchId)], Number(ask.count) || 0);
        else if (ask.id) resendMessage(String(ask.id));
      });
    }
    detailDrawer.open(`/common/mailroom/message/${encodeURIComponent(id)}?embed=workspace`, { forceReload: true });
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
    if (rows.length < ids.size) { showStatus('Finished sending. History lists each person.', true); return; }
    const sent = rows.filter((r) => r.status === 'sent').length;
    const failed = rows.filter((r) => r.status === 'failed');
    const reasons = {};
    failed.forEach((r) => { const why = (r.metadata && r.metadata.error) || 'Send failed.'; reasons[why] = (reasons[why] || 0) + 1; });
    const why = Object.keys(reasons).sort((a, b) => reasons[b] - reasons[a])[0];
    const sharedNote = historyState.lastShared ? ` ${plural(historyState.lastShared, 'contact shares', 'contacts share')} a number or address with someone else and got it once.` : '';
    historyState.lastShared = 0;
    const batches = [...new Set(failed.map((r) => r.batch_id).filter(Boolean))];
    showStatus(
      `Sent to ${plural(sent, 'person', 'people')}.${failed.length ? ` ${failed.length} couldn't be sent${why ? `: ${why}` : '.'}` : ''}${sharedNote}`,
      !failed.length,
      failed.length ? [{ label: failed.length === 1 ? 'Send it again' : `Send ${failed.length} again`, run: () => resendBatches(batches, failed.length) }] : null
    );
  }

  // Timers can be throttled in a background tab — catch up when it's back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && historyState.pollTimer) loadHistory();
  });

  // ---- Confirm dialog (who gets it, what they get, password when needed) ----
  // The password is never stored in the browser. After a correct password
  // the server remembers it for a short while, so the field is only shown
  // when it's actually needed.
  const confirmDialog = { onConfirm: null, busy: false };

  // The message as a parent reads it: {{schoolName}} filled in, other names shown in [brackets].
  function fillPreview(text) {
    const names = { guardianName: '[parent name]', guardianTitleLastName: '[parent name]', studentName: '[student name]', schoolName: state.schoolName || 'your school' };
    return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (names[key] != null ? names[key] : ''));
  }

  function openConfirm({ title, facts, preview, previewLabel, confirmLabel, onConfirm, noPassword }) {
    $('mrConfirmTitle').textContent = title;
    $('mrConfirmFacts').innerHTML = (facts || []).map((f) => `<li>${f}</li>`).join('');
    $('mrConfirmPreview').textContent = preview || '';
    $('mrConfirmPreview').style.display = preview ? 'block' : 'none';
    $('mrConfirmPreviewLabel').style.display = preview ? 'block' : 'none';
    $('mrConfirmPreviewLabel').textContent = previewLabel || 'What they will receive';
    $('mrConfirmOk').textContent = confirmLabel;
    $('mrConfirmOk').disabled = false;
    $('mrConfirmError').textContent = '';
    $('mrConfirmPassword').value = '';
    $('mrConfirmPasswordWrap').style.display = noPassword || Date.now() < state.verifiedUntil ? 'none' : 'block';
    $('mrConfirmCancel').style.display = noPassword ? 'none' : '';
    confirmDialog.onConfirm = onConfirm;
    confirmDialog.busy = false;
    $('mrConfirmBackdrop').hidden = false;
    if ($('mrConfirmPasswordWrap').style.display !== 'none') $('mrConfirmPassword').focus();
    else $('mrConfirmOk').focus();
  }

  function confirmIsOpen() { return !$('mrConfirmBackdrop').hidden; }

  function closeConfirm() {
    $('mrConfirmBackdrop').hidden = true;
    $('mrConfirmPassword').value = '';
    confirmDialog.onConfirm = null;
    confirmDialog.busy = false;
  }

  async function runConfirm() {
    // A second tap (or Enter) while the first is still being answered does nothing.
    if (!confirmDialog.onConfirm || confirmDialog.busy) return;
    const passwordShown = $('mrConfirmPasswordWrap').style.display !== 'none';
    const password = passwordShown ? $('mrConfirmPassword').value : '';
    if (passwordShown && !password) {
      $('mrConfirmError').textContent = 'Enter your password to confirm.';
      return;
    }
    confirmDialog.busy = true;
    $('mrConfirmOk').disabled = true;
    $('mrConfirmError').textContent = '';
    const outcome = await confirmDialog.onConfirm(password);
    confirmDialog.busy = false;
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
  $('mrConfirmCancel').addEventListener('click', () => { if (!confirmDialog.busy) closeConfirm(); });
  $('mrConfirmClose').addEventListener('click', () => { if (!confirmDialog.busy) closeConfirm(); });
  $('mrConfirmBackdrop').addEventListener('mousedown', (e) => { if (e.target === $('mrConfirmBackdrop') && !confirmDialog.busy) closeConfirm(); });
  $('mrConfirmPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') runConfirm(); });

  // ---- Send / resend ----
  let preparing = false;
  async function sendMessage() {
    if (preparing || sending) return;
    const message = $('mrMessage').value.trim();
    const channels = Array.from(state.channels);
    if (!message) { showStatus('Type a message first.', false); return; }
    if (!state.selected.size) { showStatus('Select at least one recipient.', false); return; }
    if (!channels.length) { showStatus('Choose at least one way to send it.', false); return; }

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
      showStatus('None of the people you selected have the phone number or email address this needs.', false);
      return;
    }

    const smsInfo = state.channels.has('sms') && window.ManagiraText ? window.ManagiraText.describe(fillPreview(message)) : null;
    if (smsInfo && smsInfo.tooLong) {
      showStatus(`This text is too long. Shorten it to ${window.ManagiraText.MAX_SEGMENTS * 153} characters or fewer.`, false);
      return;
    }

    preparing = true;
    const sendBtn = $('mrSendBtn');
    sendBtn.disabled = true;
    const previousLabel = sendBtn.textContent;
    sendBtn.textContent = 'Checking...';
    let counted;
    try {
      counted = await fetchReach();
    } catch (error) {
      showStatus(error.message || 'Could not count who will receive this.', false);
      return;
    } finally {
      preparing = false;
      sendBtn.textContent = previousLabel;
      sendBtn.disabled = state.selected.size === 0 || state.channels.size === 0;
    }

    const reach = counted.reach;
    // Nobody to send to: say why instead of opening a window that sends nothing.
    const usable = perChannel.filter((entry) => (entry.channel === 'email' ? reach.email : reach.phone) > 0);
    if (!usable.length) {
      const needs = perChannel.every((entry) => entry.channel === 'email') ? 'a valid email address' : 'a phone number that can receive messages';
      showStatus(`Nobody you selected has ${needs}, so nothing would be sent.`, false);
      return;
    }
    const emailSubject = $('mrSubject').value.trim();
    const facts = [];
    perChannel.forEach((entry) => reachLines(reach, entry.channel).forEach((line) => facts.push(line)));
    if (counted.outOfScope) facts.push(`${plural(counted.outOfScope, 'person is', 'people are')} outside your mailroom access and will be skipped.`);
    if (smsInfo) facts.push(`${smsInfo.text} each.`);
    if (emailSubject && state.channels.has('email')) facts.push(`Email subject: ${escapeHtml(emailSubject)}.`);
    if ((message.match(/\{\{\s*\w+\s*\}\}/g) || []).some((m) => !/schoolName/.test(m))) facts.push('Names in [brackets] are filled in for each guardian.');
    openConfirm({
      title: 'Send message',
      facts,
      preview: smsInfo && !state.channels.has('whatsapp') && !state.channels.has('email') ? smsInfo.clean : fillPreview(message),
      confirmLabel: 'Send',
      onConfirm: (password) => submitSend({ perChannel, message, emailSubject, password }),
    });
  }

  // What the message looks like, before anything is sent. Sends nothing and asks for no password.
  function previewMessage() {
    const message = $('mrMessage').value.trim();
    if (!message) { showStatus('Type a message first.', false); return; }
    const channels = Array.from(state.channels);
    const school = state.schoolName || 'your school';
    const facts = [];
    if (channels.includes('sms') && window.ManagiraText) facts.push(`Text message: ${window.ManagiraText.describe(fillPreview(message)).text}.`);
    if (channels.includes('whatsapp')) facts.push('WhatsApp message, sent as you typed it.');
    if (channels.includes('email')) facts.push(`Email from ${escapeHtml(school)} via Managira${$('mrSubject').value.trim() ? `, subject: ${escapeHtml($('mrSubject').value.trim())}` : ''}.`);
    if (state.reach && state.reach.reach) channels.forEach((c) => reachLines(state.reach.reach, c).forEach((l) => facts.push(l)));
    const smsOnly = channels.length === 1 && channels[0] === 'sms' && window.ManagiraText;
    openConfirm({
      title: 'Preview',
      facts,
      preview: smsOnly ? window.ManagiraText.describe(fillPreview(message)).clean : fillPreview(message),
      previewLabel: 'What they will receive',
      confirmLabel: 'Close',
      noPassword: true,
      onConfirm: async () => null,
    });
  }
  $('mrPreviewBtn').addEventListener('click', previewMessage);

  // The activity tray follows each send (or send again): its rows counted by status until none is pending.
  function trackInTray(title, query) {
    try {
      if (window.ManagiraTray && window.ManagiraTray.watch) window.ManagiraTray.watch({ kind: 'mailroom', title: title, detail: 'Sending...', url: '/account/messaging/mailroomProgress?' + query });
    } catch (_) { /* the history still shows it */ }
  }
  const CHANNEL_WORDS = { email: 'emails', sms: 'text messages', whatsapp: 'WhatsApp messages' };

  let sending = false;
  async function submitSend({ perChannel, message, emailSubject, password }) {
    if (sending) return null;
    sending = true;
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
        showStatus(failure.message || 'Nothing was sent.', false);
      } else {
        results.forEach((r, i) => {
          const ids = (Array.isArray(r.rows) ? r.rows : []).map((row) => row.id).filter(Boolean);
          if (ids.length) trackInTray('Sending ' + (CHANNEL_WORDS[(perChannel[i] || {}).channel] || 'messages') + ' to ' + plural(ids.length, 'person', 'people'), 'ids=' + ids.slice(0, 2000).join(','));
        });
        historyState.lastBatch = new Set(results.flatMap((r) => (Array.isArray(r.rows) ? r.rows.map((row) => String(row.id)) : [])));
        historyState.lastShared = results.reduce((sum, r) => sum + (Number(r.sharedContacts) || 0), 0);
        showStatus(`Sending to ${plural(total, 'person', 'people')}...${skipped ? ` ${plural(skipped, 'person', 'people')} outside your mailroom access ${skipped === 1 ? 'was' : 'were'} skipped.` : ''}${failure ? ` Some could not be sent: ${failure.message}` : ''}`, !failure);
        $('mrMessage').value = '';
        $('mrSubject').value = '';
        updateChannelsVisibility();
        loadHistory();
        pollHistoryUntilSettled();
      }
      return null;
    } catch (_) {
      showStatus('The connection was lost, so we can\'t say whether this was sent. Check History before trying again.', false);
      return null;
    } finally {
      sending = false;
      sendBtn.textContent = previousLabel;
      sendBtn.disabled = state.selected.size === 0 || state.channels.size === 0;
    }
  }

  // Sends failed messages again: one row, or every failed row of one or more sends.
  async function postResend(body, password) {
    const res = await fetch('/account/messaging/mailroomResend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(Object.assign({}, body, { password })),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  function afterResend(password, query) {
    if (query) trackInTray('Sending messages again', query);
    if (password) rememberVerification(15);
    showStatus('Sending again...', true);
    loadHistory();
    pollHistoryUntilSettled();
  }

  function resendMessage(id) {
    const row = historyState.rows.find((r) => String(r.id) === String(id));
    const contact = row && Array.isArray(row.recipient_emails) ? row.recipient_emails[0] : '';
    openConfirm({
      title: 'Send again',
      facts: [contact ? `This message will be sent again to <strong>${escapeHtml(contact)}</strong>.` : 'This message will be sent again.'],
      preview: row?.metadata?.message || '',
      previewLabel: 'Message',
      confirmLabel: 'Send again',
      onConfirm: async (password) => {
        try {
          const { res, data } = await postResend({ id: Number(id) }, password);
          if (res.status === 401) return { needsPassword: true, message: data.message };
          if (!data.success) { showStatus(data.message || 'Could not send it again.', false); return null; }
          afterResend(password, 'ids=' + Number(id));
        } catch (_) {
          showStatus('The connection was lost. Nothing was confirmed as sent, so check History before trying again.', false);
        }
        return null;
      },
    });
  }

  function resendBatches(batchIds, count) {
    const ids = (batchIds || []).filter(Boolean);
    if (!ids.length) return;
    const first = historyState.rows.find((r) => ids.includes(r.batch_id) && String(r.status).toLowerCase() === 'failed');
    openConfirm({
      title: 'Send again',
      facts: [`<strong>${plural(count, 'message', 'messages')}</strong> that didn't send will be tried again. Messages that already went out are not sent twice.`],
      preview: first?.metadata?.message || '',
      previewLabel: 'Message',
      confirmLabel: `Send ${count} again`,
      onConfirm: async (password) => {
        try {
          let pw = password;
          let started = 0;
          let problem = '';
          for (const batchId of ids) {
            // eslint-disable-next-line no-await-in-loop
            const { res, data } = await postResend({ batchId }, pw);
            if (res.status === 401) return { needsPassword: true, message: data.message };
            pw = '';
            if (data.success) started += Number(data.count) || 0; else problem = data.message || problem;
          }
          if (!started) { showStatus(problem || 'Nothing needed sending again.', false); return null; }
          ids.forEach((batchId) => trackInTray('Sending messages again', 'batchId=' + encodeURIComponent(batchId)));
          afterResend(password);
          if (problem) showStatus(`Sending ${plural(started, 'message', 'messages')} again. ${problem}`, false);
        } catch (_) {
          showStatus('The connection was lost. Nothing was confirmed as sent, so check History before trying again.', false);
        }
        return null;
      },
    });
  }

  $('mrHistoryRows').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'open') {
      openDetail(btn.dataset.id);
    } else if (btn.dataset.action === 'resend') {
      resendMessage(btn.dataset.id);
    } else if (btn.dataset.action === 'resend-batch') {
      resendBatches([btn.dataset.batch], Number(btn.dataset.count) || 0);
    } else if (btn.dataset.action === 'toggle-message') {
      const textEl = btn.closest('.mr-message-text-wrap').querySelector('.mr-message-text');
      const expanded = textEl.classList.toggle('mr-expanded');
      btn.textContent = expanded ? 'Show less' : 'Read more';
    }
  });
  $('mrHistoryFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.mr-filter-chip');
    if (chip) setHistoryFilter(chip.dataset.channel);
  });

  $('mrSearch').addEventListener('input', () => { state.contactLimit = CONTACT_PAGE; renderContacts(); });
  $('mrClassFilter').addEventListener('change', () => { state.contactLimit = CONTACT_PAGE; renderContacts(); });
  // An old result line goes away as soon as the person changes what they are about to send.
  const clearStatus = () => { $('mrStatus').style.display = 'none'; };
  $('mrMessage').addEventListener('input', () => { clearStatus(); updateChannelsVisibility(); });
  $('mrChannels').addEventListener('change', clearStatus);
  $('mrContactList').addEventListener('change', clearStatus);
  $('mrDirectoryControlsToggle').addEventListener('click', () => {
    const expanded = $('mrDirectoryControlsToggle').getAttribute('aria-expanded') !== 'true';
    $('mrDirectoryControlsToggle').setAttribute('aria-expanded', String(expanded));
    $('mrDirectoryControls').hidden = !expanded;
    $('mrDirectoryControlsToggle').querySelector('span').textContent = expanded ? 'Hide filters' : 'Search & filters';
    if (expanded) $('mrSearch').focus();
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
    else if (confirmIsOpen()) { if (!confirmDialog.busy) closeConfirm(); }
    else closeContactsDrawer();
  });

  // Passwords were kept in this tab by an earlier version; clear any left over.
  try { window.sessionStorage && sessionStorage.removeItem('mailroomVerifiedPassword'); } catch (_) {}

  loadChannelStatus();
  loadContacts();
  loadHistory();
})();
