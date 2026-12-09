// Shared "Notify parents" pop-up. Every page calls the same function:
//   openGuardianBroadcast({ context, contextId, studentIds?, classId?, termId? })
// The server works out who receives it and the suggested message (/account/messaging/resolve), so
// every page agrees. Three steps in one window: write, check (who gets it, who has no number),
// result. It uses the shared pop-up look (public/css/dialogs.css) and opens under the app header.
(function () {
  var overlay = null;
  var pendingContext = null;
  var info = { phoneCount: 0, noPhone: 0, total: 0 };
  var sending = false;
  var schoolName = '';

  // The message as one parent will read it: the school's name filled in, and the other
  // {{placeholders}} shown as what they stand for (each parent gets their own).
  var LABELS = { studentName: 'student name', guardianName: 'parent name', guardianTitleLastName: 'parent name', className: 'class', term: 'term' };
  function fill(text) {
    return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, function (m, key) {
      if (key === 'schoolName') return schoolName || 'your school';
      return LABELS[key] ? '[' + LABELS[key] + ']' : '';
    });
  }

  function loadTools() {
    if (window.ManagiraText) return Promise.resolve();
    return new Promise(function (resolve) {
      var tag = document.createElement('script');
      tag.src = '/js/textMessageTools.js';
      tag.onload = resolve;
      tag.onerror = resolve;
      document.head.appendChild(tag);
    });
  }

  function addStyles() {
    if (document.getElementById('gbStyles')) return;
    var style = document.createElement('style');
    style.id = 'gbStyles';
    style.textContent = [
      '#guardianBroadcastModal .gb-label{display:block;margin:0 0 6px;font-size:13px;font-weight:600;color:var(--dlg-ink,#0f172a)}',
      '#guardianBroadcastModal .gb-field{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--dlg-line,#e6eaf0);border-radius:8px;font:inherit;font-size:14px;background:transparent;color:inherit}',
      '#guardianBroadcastModal textarea.gb-field{min-height:104px;resize:vertical}',
      '#guardianBroadcastModal .gb-note{margin:6px 0 0;font-size:12.5px;color:var(--dlg-muted,#64748b)}',
      '#guardianBroadcastModal .gb-note.is-bad{color:var(--dlg-danger,#b91c1c)}',
      '#guardianBroadcastModal .gb-note.is-ok{color:#166534}',
      '#guardianBroadcastModal .gb-block{margin:0 0 16px}',
      '#guardianBroadcastModal .gb-channels{display:flex;flex-wrap:wrap;gap:8px 18px;font-size:14px}',
      '#guardianBroadcastModal .gb-channels label{display:inline-flex;align-items:center;gap:8px;cursor:pointer}',
      '#guardianBroadcastModal .gb-preview{white-space:pre-wrap;word-break:break-word;padding:12px 14px;border:1px solid var(--dlg-line,#e6eaf0);border-radius:10px;font-size:14px;line-height:1.5;background:rgba(100,116,139,.06)}',
      '#guardianBroadcastModal .gb-facts{margin:0 0 14px;padding:0;list-style:none;font-size:14px}',
      '#guardianBroadcastModal .gb-facts li{padding:8px 0;border-top:1px solid var(--dlg-line,#e6eaf0)}',
      '#guardianBroadcastModal .gb-facts li:first-child{border-top:0}',
      '#guardianBroadcastModal .gb-result{margin:0;font-size:15px;line-height:1.5}',
      'html body #guardianBroadcastModal .dlg-foot > button{background:#fff;color:#334155;border:1px solid #d5dbe3;box-shadow:none}',
      'html body #guardianBroadcastModal .dlg-foot > button:hover{background:#f1f5f9}',
      'html body #guardianBroadcastModal .dlg-foot > button.gb-primary{background:var(--primary,#01535b);border-color:var(--primary,#01535b);color:#fff}',
      'html body #guardianBroadcastModal .dlg-foot > button.gb-primary:hover{filter:brightness(1.08)}',
      'html body #guardianBroadcastModal .dlg-foot > button:disabled{opacity:.55;cursor:not-allowed}',
      '#guardianBroadcastModal [hidden]{display:none !important}'
    ].join('');
    document.head.appendChild(style);
  }

  function ensureModal() {
    if (overlay) return overlay;
    addStyles();
    overlay = document.createElement('div');
    overlay.id = 'guardianBroadcastModal';
    overlay.className = 'dlg-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="dlg dlg--md" role="dialog" aria-modal="true" aria-labelledby="gbTitle">' +
        '<div class="dlg-head"><h3 id="gbTitle" style="margin:0">Notify parents</h3>' +
          '<button type="button" class="dlg-close" id="gbClose" aria-label="Close">&times;</button></div>' +
        '<div class="dlg-body">' +
          '<div id="gbWrite">' +
            '<p class="gb-note gb-block" id="gbScope" style="margin-top:0">Checking who will receive this...</p>' +
            '<div class="gb-block" id="gbChannelBlock" hidden><span class="gb-label">Send by</span><div class="gb-channels" id="gbChannelRow"></div></div>' +
            '<div class="gb-block"><label class="gb-label" for="gbMessage">Message</label>' +
              '<textarea id="gbMessage" class="gb-field"></textarea>' +
              '<p class="gb-note" id="gbCounter"></p></div>' +
            '<div class="gb-block" style="margin-bottom:0"><label class="gb-label" for="gbPassword">Your password</label>' +
              '<input type="password" id="gbPassword" class="gb-field" autocomplete="current-password" placeholder="Confirms it is you">' +
              '<p class="gb-note is-bad" id="gbError" role="alert" hidden></p></div>' +
          '</div>' +
          '<div id="gbCheck" hidden>' +
            '<ul class="gb-facts" id="gbFacts"></ul>' +
            '<span class="gb-label">What they will receive</span>' +
            '<div class="gb-preview" id="gbPreview"></div>' +
            '<p class="gb-note is-bad" id="gbError2" role="alert" hidden></p>' +
          '</div>' +
          '<div id="gbDone" hidden><p class="gb-result" id="gbResult"></p></div>' +
        '</div>' +
        '<div class="dlg-foot">' +
          '<button type="button" id="gbBack" hidden>Back</button>' +
          '<button type="button" id="gbCancel">Cancel</button>' +
          '<button type="button" id="gbNext" class="gb-primary">Review</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector('#gbClose').addEventListener('click', closeGuardianBroadcast);
    overlay.querySelector('#gbCancel').addEventListener('click', closeGuardianBroadcast);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay && !sending) closeGuardianBroadcast(); });
    overlay.querySelector('#gbMessage').addEventListener('input', updateCounter);
    overlay.addEventListener('change', function (e) { if (e.target.name === 'gbChannel') updateCounter(); });
    overlay.querySelector('#gbBack').addEventListener('click', function () { showStep('write'); });
    overlay.querySelector('#gbNext').addEventListener('click', onNext);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlay && !overlay.hidden && !sending) closeGuardianBroadcast(); });
    return overlay;
  }

  function $(id) { return overlay.querySelector('#' + id); }

  function closeGuardianBroadcast() { if (overlay) overlay.hidden = true; }

  // Starts under the app header, never over it.
  function placeBelowHeader() {
    var header = document.getElementById('top-header');
    var bottom = header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 0;
    overlay.style.top = bottom + 'px';
    overlay.style.zIndex = '13000';
  }

  function channelValue() {
    var input = overlay.querySelector('input[name="gbChannel"]:checked');
    return input ? input.value : '';
  }

  function updateCounter() {
    var counter = $('gbCounter');
    var text = $('gbMessage').value;
    var channel = channelValue();
    counter.className = 'gb-note';
    if (channel !== 'sms' || !window.ManagiraText) { counter.textContent = text.trim().length + ' characters'; return; }
    var d = window.ManagiraText.describe(fill(text));
    if (d.tooLong) {
      counter.textContent = d.text + '. That is too long for a text. Keep it to ' + (window.ManagiraText.MAX_SEGMENTS * 153) + ' characters.';
      counter.className = 'gb-note is-bad';
    } else if (d.changed) {
      counter.textContent = d.text + '. Accents, emoji and fancy quotes are simplified in text messages.';
    } else {
      counter.textContent = d.text;
    }
  }

  function setError(id, message) {
    var el = $(id);
    el.textContent = message || '';
    el.hidden = !message;
  }

  function showStep(step) {
    $('gbWrite').hidden = step !== 'write';
    $('gbCheck').hidden = step !== 'check';
    $('gbDone').hidden = step !== 'done';
    $('gbBack').hidden = step !== 'check';
    $('gbCancel').hidden = step === 'done';
    $('gbCancel').textContent = 'Cancel';
    var next = $('gbNext');
    next.textContent = step === 'write' ? 'Review' : step === 'check' ? 'Send' : 'Close';
    next.disabled = false;
    $('gbTitle').textContent = step === 'check' ? 'Check before sending' : step === 'done' ? 'Done' : 'Notify parents';
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  window.openGuardianBroadcast = async function (options) {
    await loadTools();
    ensureModal();
    pendingContext = options || {};
    placeBelowHeader();
    $('gbScope').textContent = 'Checking who will receive this...';
    $('gbScope').className = 'gb-note gb-block';
    $('gbMessage').value = '';
    $('gbPassword').value = '';
    $('gbCounter').textContent = '';
    $('gbChannelRow').innerHTML = '';
    $('gbChannelBlock').hidden = true;
    setError('gbError', '');
    setError('gbError2', '');
    showStep('write');
    $('gbNext').disabled = true;
    overlay.hidden = false;

    var data = null;
    var failure = '';
    try {
      var res = await fetch('/account/messaging/resolve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(pendingContext)
      });
      data = await res.json().catch(function () { return null; });
      if (!data) failure = res.status === 401 || res.redirected ? 'Your session ended. Sign in again and retry.' : 'Could not load the parents for this message. Try again.';
    } catch (_) {
      failure = 'Could not reach the server. Check your connection and try again.';
    }
    if (!data || !data.success) {
      $('gbScope').textContent = (data && data.message) || failure || 'Could not load the parents for this message. Try again.';
      $('gbScope').className = 'gb-note gb-block is-bad';
      return;
    }

    info.total = Number(data.recipientCount) || 0;
    info.phoneCount = Number(data.recipientCounts && data.recipientCounts.phone) || 0;
    info.noPhone = Number(data.noPhoneCount) || Math.max(0, info.total - info.phoneCount);
    $('gbScope').textContent = data.recipientDescription || '';
    schoolName = data.schoolName || '';
    $('gbMessage').value = data.defaultMessage || '';

    var channels = [];
    if (data.channels && data.channels.sms && data.channels.sms.ready) channels.push({ value: 'sms', label: 'Text message' });
    if (data.channels && data.channels.whatsapp && data.channels.whatsapp.ready) channels.push({ value: 'whatsapp', label: 'WhatsApp' });
    if (!channels.length) {
      $('gbScope').textContent = 'Text messages and WhatsApp are not turned on for this school. A manager can turn them on in Management Tools > Products & integrations.';
      $('gbScope').className = 'gb-note gb-block is-bad';
      return;
    }
    $('gbChannelBlock').hidden = false;
    $('gbChannelRow').innerHTML = channels.map(function (c, i) {
      return '<label><input type="radio" name="gbChannel" value="' + c.value + '"' + (i === 0 ? ' checked' : '') + '> ' + c.label + '</label>';
    }).join('');
    $('gbNext').disabled = !info.total;
    if (!info.total) { $('gbScope').textContent = 'There are no parents with a phone number for this.'; $('gbScope').className = 'gb-note gb-block is-bad'; }
    updateCounter();
  };

  function onNext() {
    if (sending) return;
    var step = !$('gbDone').hidden ? 'done' : !$('gbCheck').hidden ? 'check' : 'write';
    if (step === 'done') { closeGuardianBroadcast(); return; }
    if (step === 'write') { review(); return; }
    submit();
  }

  function review() {
    var message = $('gbMessage').value.trim();
    var channel = channelValue();
    setError('gbError', '');
    if (!message) return setError('gbError', 'Type a message first.');
    if (!channel) return setError('gbError', 'Choose how to send it.');
    if (!$('gbPassword').value) return setError('gbError', 'Enter your password.');
    var d = window.ManagiraText.describe(fill(message));
    if (channel === 'sms' && d.tooLong) return setError('gbError', 'This text is too long. Shorten it to ' + (window.ManagiraText.MAX_SEGMENTS * 153) + ' characters or fewer.');
    var facts = [];
    var reach = Math.max(0, info.phoneCount);
    facts.push('<li><strong>' + plural(reach, 'parent', 'parents') + '</strong> will receive this ' + (channel === 'sms' ? 'text message' : 'WhatsApp message') + '.</li>');
    if (info.noPhone) facts.push('<li>' + plural(info.noPhone, 'parent has', 'parents have') + ' no phone number and will be skipped.</li>');
    if (channel === 'sms') facts.push('<li>' + d.text + ' each.</li>');
    if (/\{\{\s*\w+\s*\}\}/.test(message)) facts.push('<li>Names in [brackets] are filled in for each parent.</li>');
    $('gbFacts').innerHTML = facts.join('');
    $('gbPreview').textContent = channel === 'sms' ? d.clean : fill(message);
    setError('gbError2', '');
    showStep('check');
  }

  async function submit() {
    var next = $('gbNext');
    var message = $('gbMessage').value.trim();
    var channel = channelValue();
    sending = true;
    next.disabled = true;
    $('gbBack').disabled = true;
    next.textContent = 'Sending...';
    setError('gbError2', '');
    try {
      var res = await fetch('/account/messaging/broadcast', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(Object.assign({}, pendingContext, { channel: channel, password: $('gbPassword').value, message: message, background: !!(window.ManagiraTray && window.ManagiraTray.watch) }))
      });
      var data = await res.json().catch(function () { return {}; });
      if (res.status === 401) {
        // Wrong password: back to the first step so it can be corrected.
        showStep('write');
        setError('gbError', data.message || 'That password is not right.');
        return;
      }
      var tray = window.ManagiraTray;
      var what = channel === 'sms' ? 'Sending text messages' : 'Sending WhatsApp messages';
      // A long send carries on in the activity tray, so the person can close this and keep working.
      if (res.status === 202 && data.queued && data.jobId && tray && tray.watch) {
        tray.watch({ kind: 'report-send', title: what, detail: 'Sending...', url: '/account/messaging/send-status?jobId=' + encodeURIComponent(data.jobId) });
        $('gbPassword').value = '';
        closeGuardianBroadcast();
        return;
      }
      if (tray && tray.recordSend && (data.sentCount || data.failedCount)) tray.recordSend(what, data, res.status);
      if (!res.ok && !data.sentCount && !data.failedCount) {
        setError('gbError2', data.message || 'Could not send. Nothing was sent.');
        return;
      }
      $('gbResult').textContent = data.message || 'Sent.';
      $('gbResult').style.color = data.failedCount ? '#b91c1c' : '';
      showStep('done');
      $('gbPassword').value = '';
    } catch (_) {
      setError('gbError2', 'Could not reach the server. Nothing was confirmed as sent, so check before trying again.');
    } finally {
      sending = false;
      $('gbBack').disabled = false;
      if (!$('gbCheck').hidden) { next.disabled = false; next.textContent = 'Send'; }
    }
  }

  window.closeGuardianBroadcast = closeGuardianBroadcast;
})();
