
    if (!window.__classReportCcState) {
      window.__classReportCcState = { cache: {}, loading: {} };
    }

    function loadClassReportCcHover(reportId) {
      var state = window.__classReportCcState;
      if (state.cache[reportId] && Array.isArray(state.cache[reportId].recipients)) {
        renderClassReportCcTooltip(state.cache[reportId].recipients);
        return;
      }
      if (state.loading[reportId]) {
        return;
      }

      state.loading[reportId] = true;
      renderClassReportCcTooltipState('Loading staff...');

      fetch('/common/classReportRecipients?reportId=' + reportId)
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d.success) {
            renderClassReportCcTooltipState('Unable to load CC staff.');
            return;
          }
          var recipients = Array.isArray(d.recipients) ? d.recipients : [];
          state.cache[reportId] = { recipients: recipients };
          renderClassReportCcTooltip(recipients);
        })
        .catch(function () {
          renderClassReportCcTooltipState('Unable to load CC staff.');
        })
        .finally(function () {
          state.loading[reportId] = false;
        });
    }

    function renderClassReportCcTooltip(recipients) {
      var list = document.getElementById('rdCcTooltipList');
      if (!list) return;
      if (!recipients.length) {
        renderClassReportCcTooltipState('No staff were CC\'d on this report.');
        return;
      }

      var html = '';
      recipients.forEach(function (item) {
        html += '<div class="rd-cc-tooltip-item">' + esc(item.display_name || 'Staff') + ' <span class="role">· ' + esc(item.display_role || 'Staff') + '</span></div>';
      });
      list.innerHTML = html;
    }

    function renderClassReportCcTooltipState(text) {
      var list = document.getElementById('rdCcTooltipList');
      if (!list) return;
      list.innerHTML = '<div class="rd-cc-tooltip-state">' + esc(text) + '</div>';
    }

    function openReportDetail(reportId) {
      var modal = document.getElementById('reportDetailModal');
      var content = document.getElementById('reportDetailContent');
      content.innerHTML = '<p style="color:#6b7280;">Loading...</p>';
      modal.classList.add('active');

      fetch('/common/classReportDetail?reportId=' + reportId)
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (!d.success) { content.innerHTML = '<p style="color:#e74c3c;">Conversation not found.</p>'; return; }
          var rp = d.report;
          var prCls = 'rd-priority-' + (rp.priority || 'normal');
          var priorityKey = String(rp.priority || 'normal').toLowerCase();
          if (priorityKey === 'meduim') priorityKey = 'medium';
          if (priorityKey === 'normal') priorityKey = 'medium';
          var threadSeverityCls = 'rd-severity-' + priorityKey;

          var html = '<div class="rd-modal-body">';
          html += '<h2 class="rd-title">' + esc(rp.subject) + '</h2>';

          // Key line + badges (important info first)
          html += '<div class="rd-keyline">'
            +   '<div class="rd-keyline-student"><span class="rd-meta-label">Student</span><strong>' + esc(rp.student_name) + '</strong></div>'
            +   '<div class="rd-keyline-date">' + formatDashboardDate(rp.created_at) + '</div>'
            + '</div>';
          html += '<div class="rd-meta-inline">'
            +   '<span>Parent: ' + esc(rp.guardian_name) + '</span>'
            +   '<span class="rd-meta-sep"></span>'
            +   '<span class="rd-cc-hover" tabindex="0" data-onmouseenter="cd.ccHoverIn" data-onfocus="cd.ccHoverFocus" data-mga0="' + rp.report_id + '">CC: ' + Number(rp.cc_count || 0) + ' staff'
            +     '<span class="rd-cc-tooltip"><span class="rd-cc-tooltip-title">CC Staff</span><span class="rd-cc-tooltip-list" id="rdCcTooltipList"><span class="rd-cc-tooltip-state">Hover to load...</span></span></span>'
            +   '</span>'
            + '</div>';
          html += '<div class="rd-badge-row">'
            +   '<span class="rd-badge ' + prCls + '">' + esc(rp.priority || 'normal') + '</span>'
            + '</div>';

          // Conversation
          var replyCount = d.replies ? d.replies.length : 0;
          var threadCount = replyCount + 1;
          html += '<div class="rd-section"><div class="rd-section-title" id="rdConversationTitle">Conversation (' + threadCount + ')</div><div class="rd-thread-scroll ' + threadSeverityCls + '" id="rdThreadList">';

          // Original report message appears first in the thread. Staff can file a
          // report too (Staff Report …); then it is theirs, not the parent's.
          var filedByStaff = Boolean(rp.filed_by_user_id || rp.filed_by_name);
          var openerMine = filedByStaff && Number(rp.filed_by_user_id || 0) === currentStaffUserId;
          html += '<div class="rd-reply ' + (filedByStaff ? 'is-staff ' + (openerMine ? 'is-mine' : 'is-theirs') : 'is-guardian is-theirs') + '">' +
            '<div class="rd-reply-header">' +
              '<span class="rd-reply-sender">' +
                '<span class="sender-dot ' + (filedByStaff ? 'staff' : 'guardian') + '"></span>' +
                '<span class="sender-name">' + esc(filedByStaff ? (rp.filed_by_name || 'Staff') : rp.guardian_name) + '</span>' +
                '<span class="sender-label">' + (filedByStaff ? 'Staff' : 'Parent') + '</span>' +
              '</span>' +
            '</div>' +
            '<p class="rd-reply-msg">' + esc(rp.message) + '</p>' +
            '<span class="rd-reply-date">' + new Date(rp.created_at).toLocaleString('en-US', {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) + '</span>' +
          '</div>';

          if (replyCount > 0) {
            d.replies.forEach(function(reply) {
              var isGuardian = reply.sender_type === 'guardian';
              var bubbleCls = isGuardian ? 'is-guardian' : 'is-staff';
              var isMine = !isGuardian && Number(reply.sender_id || 0) === currentStaffUserId;
              var sideCls = isMine ? 'is-mine' : 'is-theirs';
              var dotCls = isGuardian ? 'guardian' : 'staff';
              var label = isGuardian ? 'Parent' : 'Staff';
              html += '<div class="rd-reply ' + bubbleCls + ' ' + sideCls + '">';
              if (!isGuardian && isMine) {
                html += '<div class="rd-msg-menu-wrap" id="rdMsgMenu-' + reply.reply_id + '">' +
                  '<button type="button" class="rd-msg-menu-btn" data-onclick="cd.toggleMsgMenu" data-mga0="' + reply.reply_id + '" aria-label="Message actions">⋯</button>' +
                  '<div class="rd-msg-menu-dropdown">' +
                    '<a href="#" class="rd-msg-menu-text" data-onclick="cd.deleteReply" data-mga0="' + rp.report_id + '" data-mga1="' + reply.reply_id + '">Delete message</a>' +
                  '</div>' +
                '</div>';
              }
              html +=
                '<div class="rd-reply-header">' +
                  '<span class="rd-reply-sender">' +
                    '<span class="sender-dot ' + dotCls + '"></span>' +
                    '<span class="sender-name">' + esc(reply.display_name) + '</span>' +
                    '<span class="sender-label">' + label + '</span>' +
                  '</span>' +
                '</div>' +
                '<p class="rd-reply-msg">' + esc(reply.message) + '</p>' +
                '<span class="rd-reply-date">' + new Date(reply.created_at).toLocaleString('en-US', {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) + '</span>' +
              '</div>';
            });
          }
          html += '</div></div>';

          // Reply form
          html += '<div class="rd-reply-form">' +
            '<div class="rd-reply-composer">' +
              '<textarea id="staffReplyMsg" rows="1" placeholder="Type a message..." data-oninput="cd.replyInput" data-onkeydown="cd.replyKeydown" data-mga0="' + rp.report_id + '"></textarea>' +
              '<button id="staffReplyBtn" class="rd-reply-send-btn" data-onclick="cd.submitReply" data-mga0="' + rp.report_id + '" aria-label="Send reply" title="Send">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"></path><path d="M22 2L15 22L11 13L2 9L22 2Z"></path></svg>' +
              '</button>' +
            '</div>' +
          '</div>';

          html += '</div>'; // close rd-modal-body
          content.innerHTML = html;
          var replyInput = document.getElementById('staffReplyMsg');
          if (replyInput) {
            autoResizeStaffReplyInput(replyInput);
            replyInput.focus();
          }
        })
        .catch(function() {
          content.innerHTML = '<p style="color:#e74c3c;">Failed to load report.</p>';
        });
    }

    function closeReportModal() {
      document.getElementById('reportDetailModal').classList.remove('active');
    }
    document.getElementById('reportDetailModal').addEventListener('click', function(e) {
      if (e.target === this) closeReportModal();
    });

    function autoResizeStaffReplyInput(textarea) {
      if (!textarea) return;
      textarea.style.height = 'auto';
      var nextHeight = Math.min(textarea.scrollHeight, 220);
      textarea.style.height = nextHeight + 'px';
    }

    function handleStaffReplyKeydown(event, reportId) {
      if (!event) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        submitStaffReply(reportId);
      }
    }

    function appendStaffReplyToThread(reportId, reply) {
      var thread = document.getElementById('rdThreadList');
      if (!thread || !reply) return;

      var isMine = Number(reply.sender_id || 0) === currentStaffUserId;
      var bubbleCls = 'rd-reply is-staff ' + (isMine ? 'is-mine' : 'is-theirs');
      var sender = esc(reply.display_name || reply.sender_name || 'Staff');
      var msg = esc(reply.message || '');
      var time = new Date(reply.created_at || Date.now()).toLocaleString('en-US', {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
      var actions = '';

      if (isMine && reply.reply_id) {
        actions = '<div class="rd-msg-menu-wrap" id="rdMsgMenu-' + Number(reply.reply_id) + '">' +
          '<button type="button" class="rd-msg-menu-btn" data-onclick="cd.toggleMsgMenu" data-mga0="' + Number(reply.reply_id) + '" aria-label="Message actions">⋯</button>' +
          '<div class="rd-msg-menu-dropdown">' +
            '<a href="#" class="rd-msg-menu-text" data-onclick="cd.deleteReply" data-mga0="' + Number(reportId) + '" data-mga1="' + Number(reply.reply_id) + '">Delete message</a>' +
          '</div>' +
        '</div>';
      }

      var html = '<div class="' + bubbleCls + '">' +
        actions +
        '<div class="rd-reply-header">' +
          '<span class="rd-reply-sender">' +
            '<span class="sender-dot staff"></span>' +
            '<span class="sender-name">' + sender + '</span>' +
            '<span class="sender-label">Staff</span>' +
          '</span>' +
        '</div>' +
        '<p class="rd-reply-msg">' + msg + '</p>' +
        '<span class="rd-reply-date">' + time + '</span>' +
      '</div>';

      thread.insertAdjacentHTML('beforeend', html);
      thread.scrollTop = thread.scrollHeight;

      var title = document.getElementById('rdConversationTitle');
      if (title) {
        var match = String(title.textContent || '').match(/\((\d+)\)/);
        if (match) {
          var next = Number(match[1]) + 1;
          title.textContent = 'Conversation (' + next + ')';
        }
      }
    }

    function submitStaffReply(reportId) {
      var input = document.getElementById('staffReplyMsg');
      if (!input) return;
      var msg = input.value.trim();
      if (!msg) return;
      var btn = document.getElementById('staffReplyBtn');
      btn.disabled = true;

      fetch('/common/staffReplyToReport', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ reportId: reportId, message: msg })
      })
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (d.success) {
            appendStaffReplyToThread(reportId, d.reply || {
              sender_id: currentStaffUserId,
              display_name: 'You',
              message: msg,
              created_at: new Date().toISOString()
            });
            input.value = '';
            autoResizeStaffReplyInput(input);
            input.focus();
            loadClassReports(); // refresh list counts
          } else {
            alert(d.error || 'Error sending reply');
            btn.disabled = false;
            input.focus();
          }
        })
        .catch(function() {
          alert('Error sending reply');
          input.focus();
        })
        .finally(function() {
          btn.disabled = false;
        });
    }

    function toggleReportMsgMenu(replyId) {
      var wrap = document.getElementById('rdMsgMenu-' + replyId);
      if (!wrap) return;
      var isOpen = wrap.classList.contains('open');
      document.querySelectorAll('.rd-msg-menu-wrap.open').forEach(function(el) { el.classList.remove('open'); });
      if (!isOpen) wrap.classList.add('open');
    }

    async function deleteClassReply(reportId, replyId) {
      if (!await window.appConfirm('Delete this message?', { ok: 'Delete', danger: true })) return false;
      fetch('/common/classReportReplies/' + replyId + '/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId: reportId })
      })
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (!d.success) {
            alert(d.error || 'Failed to delete message');
            return;
          }
          openReportDetail(reportId);
          loadClassReports();
        })
        .catch(function() {
          alert('Failed to delete message');
        });
      return false;
    }

    document.addEventListener('click', function(e) {
      if (!e.target.closest('.rd-msg-menu-wrap')) {
        document.querySelectorAll('.rd-msg-menu-wrap.open').forEach(function(el) { el.classList.remove('open'); });
      }
    });

    function toggleClassScheduleModal(e) {
      if (e) e.preventDefault();
      openWorkspaceTabByKey('schedule');
    }

    function closeClassScheduleModal() {
      classScheduleState.isEditing = false;
      classScheduleState.pendingAction = '';
      if (classScheduleState.payload) {
        syncDraftRowsFromPayload(classScheduleState.payload);
      }
      closeWorkspaceTab('schedule');
    }

    var classScheduleNoticeTimer = null;
    function setClassScheduleNotice(message, type) {
      var notice = document.getElementById('classScheduleNotice');
      if (!notice) return;
      window.clearTimeout(classScheduleNoticeTimer);
      if (!message) {
        notice.className = 'schedule-notice';
        notice.textContent = '';
        return;
      }
      notice.className = 'schedule-notice is-visible ' + (type ? ('is-' + type) : 'is-info');
      notice.textContent = message;
      // Good news fades by itself; a problem stays until something changes.
      if (type !== 'error') classScheduleNoticeTimer = window.setTimeout(function() { setClassScheduleNotice('', 'info'); }, 5000);
    }

    function scheduleFetch(url, options) {
      var controller = new AbortController();
      var timeoutId = window.setTimeout(function() {
        controller.abort();
      }, 12000);

      return fetch(url, Object.assign({
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'Accept': 'application/json'
        },
        signal: controller.signal
      }, options || {})).then(function(response) {
        return response.text().then(function(text) {
          var payload;
          try {
            payload = text ? JSON.parse(text) : {};
          } catch (error) {
            throw new Error('The server returned an invalid response.');
          } finally {
            window.clearTimeout(timeoutId);
          }
          if (!response.ok || !payload.success) {
            throw new Error(payload.message || 'Request failed.');
          }
          return payload;
        });
      }).catch(function(error) {
        window.clearTimeout(timeoutId);
        if (error && error.name === 'AbortError') {
          throw new Error('Class schedule request timed out.');
        }
        throw error;
      });
    }

    function loadClassSchedule() {
      var container = document.getElementById('classScheduleContent');
      if (!container) return;
      setClassScheduleNotice('', 'info');
      container.innerHTML = '<div class="tt-loading" role="status"><span class="tt-spin" aria-hidden="true"></span>Loading schedule…</div>';
      scheduleFetch('/common/classSchedule?classId=' + classScheduleContext.classId + '&termId=' + classScheduleContext.termId)
        .then(function(payload) {
          classScheduleState.payload = payload;
          classScheduleState.isLoadedOnce = true;
          syncDraftRowsFromPayload(payload);
          renderClassSchedule();
        })
        .catch(function(error) {
          if (classScheduleState.payload) {
            setClassScheduleNotice('Showing the last available schedule state. ' + (error.message || ''), 'error');
            renderClassSchedule();
            return;
          }
          container.innerHTML = '<div class="tt-empty"><h3 class="tt-empty__title">The schedule could not load</h3><div class="tt-empty__text">' + esc(error.message || 'Please try again.') + '</div><div class="tt-empty__actions"><button type="button" class="tt-btn is-primary" id="ttRetry"><span>Try again</span></button></div></div>';
          var retry = document.getElementById('ttRetry');
          if (retry) retry.addEventListener('click', loadClassSchedule);
        });
    }

    function refreshClassScheduleInBackground() {
      if (!classScheduleState.isLoadedOnce || classScheduleState.isEditing) return;
      scheduleFetch('/common/classSchedule?classId=' + classScheduleContext.classId + '&termId=' + classScheduleContext.termId)
        .then(function(payload) {
          classScheduleState.payload = payload;
          syncDraftRowsFromPayload(payload);
          renderClassSchedule();
        })
        .catch(function() {
          // Keep the already-rendered local state when background refresh fails.
        });
    }

    function syncDraftRowsFromPayload(payload) {
      classScheduleState.isCreating = false;
      classScheduleState.draftRows = payload && payload.schedule && payload.schedule.entries && payload.schedule.entries.length
        ? payload.schedule.entries.map(function(entry) {
            return {
              dayOfWeek: entry.dayOfWeek,
              startTime: entry.startTime,
              endTime: entry.endTime,
              subjectId: entry.customLabel && !entry.subjectId ? 'custom:' + entry.customLabel : (entry.subjectId || ''),
            };
          })
        : buildDraftRowsFromSlots(getDefaultScheduleSlots());
    }

    function isScheduleBusy(actionName) {
      if (!classScheduleState.pendingAction) return false;
      return actionName ? classScheduleState.pendingAction === actionName : true;
    }

    function setSchedulePendingAction(actionName) {
      classScheduleState.pendingAction = actionName || '';
      if (classScheduleState.payload) {
        renderClassSchedule();
      }
    }

    function getScheduleWeekdays() {
      return Array.isArray(classScheduleContext.weekdays) && classScheduleContext.weekdays.length
        ? classScheduleContext.weekdays
        : [
            { value: 1, label: 'Monday' },
            { value: 2, label: 'Tuesday' },
            { value: 3, label: 'Wednesday' },
            { value: 4, label: 'Thursday' },
            { value: 5, label: 'Friday' },
            { value: 6, label: 'Saturday' },
            { value: 7, label: 'Sunday' },
          ];
    }

    function getDefaultScheduleSlots() {
      return [
        { startTime: '07:30', endTime: '08:30' },
        { startTime: '08:30', endTime: '09:30' },
        { startTime: '09:30', endTime: '10:30' },
        { startTime: '10:30', endTime: '11:30' },
      ];
    }

    function buildSlotKey(startTime, endTime) {
      return String(startTime || '') + '__' + String(endTime || '');
    }

    // A new schedule starts as a school week: Monday to Friday (Saturday and Sunday are one tap away under "Days in this schedule").
    function buildDraftRowsFromSlots(slots) {
      var weekdays = getScheduleWeekdays().filter(function(day) { return Number(day.value) <= 5; });
      var safeSlots = Array.isArray(slots) && slots.length ? slots : getDefaultScheduleSlots();
      var rows = [];

      weekdays.forEach(function(day) {
        safeSlots.forEach(function(slot, index) {
          rows.push({
            dayOfWeek: Number(day.value),
            startTime: slot.startTime,
            endTime: slot.endTime,
            subjectId: '',
            rowOrder: index,
          });
        });
      });

      return rows;
    }

    function getDraftSlots() {
      var slotMap = new Map();
      (classScheduleState.draftRows || []).forEach(function(row) {
        var key = buildSlotKey(row.startTime, row.endTime);
        if (!slotMap.has(key)) {
          slotMap.set(key, {
            key: key,
            startTime: row.startTime,
            endTime: row.endTime,
          });
        }
      });

      return Array.from(slotMap.values()).sort(function(left, right) {
        if (left.startTime !== right.startTime) {
          return String(left.startTime).localeCompare(String(right.startTime));
        }
        return String(left.endTime).localeCompare(String(right.endTime));
      });
    }

    function getActiveDraftWeekdays() {
      var activeDayValues = new Set((classScheduleState.draftRows || []).map(function(row) {
        return Number(row.dayOfWeek);
      }));

      return getScheduleWeekdays().filter(function(day) {
        return activeDayValues.has(Number(day.value));
      });
    }

    function getCellDraftRow(dayOfWeek, slot) {
      var slotKey = buildSlotKey(slot.startTime, slot.endTime);
      return (classScheduleState.draftRows || []).find(function(row) {
        return Number(row.dayOfWeek) === Number(dayOfWeek) && buildSlotKey(row.startTime, row.endTime) === slotKey;
      });
    }

    function scheduleCellValue(dayOfWeek, slot) {
      var row = getCellDraftRow(dayOfWeek, slot);
      return row && row.subjectId !== null && row.subjectId !== undefined ? String(row.subjectId) : '';
    }

    // What the draft holds, as one comparable line: the "unsaved changes" check.
    function scheduleSignature() {
      return (classScheduleState.draftRows || []).map(function(row) {
        return [Number(row.dayOfWeek), String(row.startTime || '').slice(0, 5), String(row.endTime || '').slice(0, 5), String(row.subjectId || '')].join('|');
      }).sort().join(';');
    }

    function scheduleIsDirty() {
      return Boolean(classScheduleState.isEditing) && classScheduleState.baseline !== undefined && classScheduleState.baseline !== scheduleSignature();
    }
    window.__ttIsDirty = scheduleIsDirty;

    // Leaving an edit that has changes asks first (the same window as the rest of the app).
    function confirmDiscardSchedule() {
      if (!scheduleIsDirty()) return Promise.resolve(true);
      var message = 'Discard your changes to the schedule?';
      if (typeof window.appConfirm === 'function') return Promise.resolve(window.appConfirm(message));
      return Promise.resolve(window.confirm(message));
    }
    window.__ttConfirmLeave = confirmDiscardSchedule;
    // Throws the draft away (the person chose to leave); what was saved is what shows next.
    window.__ttDiscard = function() {
      classScheduleState.isEditing = false;
      classScheduleState.pendingAction = '';
      if (classScheduleState.payload && classScheduleState.payload.schedule) {
        syncDraftRowsFromPayload(classScheduleState.payload);
      } else {
        classScheduleState.isCreating = false;
        classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
      }
    };

    function askScheduleConfirm(message) {
      if (typeof window.appConfirm === 'function') return Promise.resolve(window.appConfirm(message));
      return Promise.resolve(window.confirm(message));
    }

    window.addEventListener('beforeunload', function(event) {
      if (!scheduleIsDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    });

    // What the schedule view needs, gathered once per drawing (public/js/classTimetable.js draws it).
    function buildTimetableHost() {
      var payload = classScheduleState.payload || {};
      var subjects = payload.subjects || [];
      var canEdit = Boolean(payload.canEdit);
      var isEditing = canEdit && Boolean(classScheduleState.isEditing);
      var slots = getDraftSlots();
      if (!slots.length) {
        classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
        slots = getDraftSlots();
      }
      var weekdays = getScheduleWeekdays();
      var viewDays = weekdays.filter(function(day) {
        return slots.some(function(slot) { return scheduleCellValue(day.value, slot) !== ''; });
      });
      var schedule = payload.schedule || null;
      var stamp = schedule && (schedule.updatedAt || schedule.createdAt);
      var yours = subjects.filter(function(subject) { return subject.assignedToCurrentTeacher; }).length;
      var focusKey = classScheduleState.focusKey || '';
      classScheduleState.focusKey = '';
      return {
        root: document.getElementById('classScheduleContent'),
        schedule: schedule,
        previous: payload.previousSchedule || null,
        canEdit: canEdit,
        isEditing: isEditing,
        isCreating: Boolean(classScheduleState.isCreating),
        busy: classScheduleState.pendingAction || '',
        weekdays: weekdays,
        activeDays: getActiveDraftWeekdays(),
        viewDays: viewDays,
        slots: slots,
        subjects: subjects,
        updatedText: stamp ? new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '',
        markYours: yours > 0 && yours < subjects.length,
        focusKey: focusKey,
        cellValue: function(day, slotIndex) { return scheduleCellValue(day, slots[slotIndex]); },
        nameOf: resolveSubjectName,
        isYours: isAssignedTeacherScheduleSubject,
        act: {
          edit: enterClassScheduleEditMode,
          save: saveCurrentClassSchedule,
          cancel: cancelClassScheduleEdit,
          remove: deleteCurrentClassSchedule,
          print: printClassSchedule,
          create: startClassScheduleFromScratch,
          reuse: reusePreviousClassSchedule,
          addPeriod: addScheduleColumn,
          removePeriod: removeScheduleColumn,
          addDay: restoreScheduleDay,
          removeDay: removeScheduleDay,
          setTime: updateScheduleSlot,
          setCell: updateScheduleCell,
        },
      };
    }

    function renderClassSchedule() {
      var container = document.getElementById('classScheduleContent');
      if (!container || !classScheduleState.payload) return;
      var toolbar = document.getElementById('classScheduleToolbar');
      if (toolbar) toolbar.innerHTML = '';
      window.ManagiraTimetable.render(buildTimetableHost());
    }

    function resolveSubjectName(subjectId) {
      if (typeof subjectId === 'string' && subjectId.indexOf('custom:') === 0) {
        return subjectId.slice(7);
      }
      var subjects = (classScheduleState.payload && classScheduleState.payload.subjects) || [];
      var match = subjects.find(function(subject) { return String(subject.subjectId) === String(subjectId || ''); });
      return match ? match.subjectName : '';
    }

    function isAssignedTeacherScheduleSubject(subjectId) {
      if (typeof subjectId === 'string' && subjectId.indexOf('custom:') === 0) {
        return false;
      }
      var subjects = (classScheduleState.payload && classScheduleState.payload.subjects) || [];
      var match = subjects.find(function(subject) { return String(subject.subjectId) === String(subjectId || ''); });
      return Boolean(match && match.assignedToCurrentTeacher);
    }

    // The times of one period (for every day). Two periods never share the same times.
    function updateScheduleSlot(slotIndex, field, value) {
      if (!classScheduleState.isEditing) return;
      var slots = getDraftSlots();
      var slot = slots[slotIndex];
      if (!slot) return;
      var oldKey = buildSlotKey(slot.startTime, slot.endTime);
      if (!value) {
        setClassScheduleNotice('Choose a time for the period.', 'error');
        renderClassSchedule();
        return;
      }
      var next = Object.assign({}, slot);
      next[field] = value;
      var nextKey = buildSlotKey(next.startTime, next.endTime);
      if (nextKey !== oldKey && slots.some(function(other) { return buildSlotKey(other.startTime, other.endTime) === nextKey; })) {
        setClassScheduleNotice('Another period already has those times.', 'error');
        classScheduleState.focusKey = 'time-' + slotIndex + '-' + (field === 'startTime' ? 'start' : 'end');
        renderClassSchedule();
        return;
      }
      setClassScheduleNotice('', 'info');

      classScheduleState.draftRows = (classScheduleState.draftRows || []).map(function(row) {
        if (buildSlotKey(row.startTime, row.endTime) !== oldKey) return row;
        var updatedRow = Object.assign({}, row);
        updatedRow[field] = value;
        return updatedRow;
      });
      // Periods stay in time order, so the one just changed may move: keep the cursor on it.
      var moved = getDraftSlots().findIndex(function(other) { return buildSlotKey(other.startTime, other.endTime) === nextKey; });
      classScheduleState.focusKey = 'time-' + (moved < 0 ? slotIndex : moved) + '-' + (field === 'startTime' ? 'start' : 'end');
      renderClassSchedule();
    }

    // One lesson cell; `everyDay` gives the same lesson to that period on every day of the schedule.
    function updateScheduleCell(dayOfWeek, slotIndex, value, everyDay, focusKey) {
      if (!classScheduleState.isEditing) return;
      var slots = getDraftSlots();
      var slot = slots[slotIndex];
      if (!slot) return;
      var slotKey = buildSlotKey(slot.startTime, slot.endTime);

      classScheduleState.draftRows = (classScheduleState.draftRows || []).map(function(row) {
        if (buildSlotKey(row.startTime, row.endTime) !== slotKey) return row;
        if (!everyDay && Number(row.dayOfWeek) !== Number(dayOfWeek)) return row;
        var updatedRow = Object.assign({}, row);
        updatedRow.subjectId = value;
        return updatedRow;
      });
      classScheduleState.focusKey = focusKey || '';
      renderClassSchedule();
    }

    function addScheduleColumn() {
      if (!classScheduleState.isEditing) return;
      var slots = getDraftSlots();
      var lastSlot = slots[slots.length - 1] || { startTime: '08:00', endTime: '09:00' };
      var nextStartTime = lastSlot.endTime || '09:00';
      var nextEndTime = incrementTimeByHour(nextStartTime);
      if (String(nextEndTime) <= String(nextStartTime).slice(0, 5)) nextEndTime = '23:59';
      var weekdays = getActiveDraftWeekdays();

      weekdays.forEach(function(day, index) {
        classScheduleState.draftRows.push({
          dayOfWeek: Number(day.value),
          startTime: nextStartTime,
          endTime: nextEndTime,
          subjectId: '',
          rowOrder: slots.length + index,
        });
      });

      classScheduleState.focusKey = 'time-' + slots.length + '-start';
      renderClassSchedule();
    }

    function countScheduleLessons(rows) {
      return rows.filter(function(row) { return row.subjectId !== '' && row.subjectId !== null && row.subjectId !== undefined; }).length;
    }

    function lessonsText(count) {
      return count === 1 ? '1 lesson' : count + ' lessons';
    }

    // Taking a day out removes its lessons when the schedule is saved, so a day that has lessons asks first.
    async function removeScheduleDay(dayOfWeek) {
      if (!classScheduleState.isEditing) return;
      var weekdays = getActiveDraftWeekdays();
      if (weekdays.length <= 1) {
        setClassScheduleNotice('Keep at least one day in the schedule.', 'error');
        return;
      }
      var dayRows = (classScheduleState.draftRows || []).filter(function(row) { return Number(row.dayOfWeek) === Number(dayOfWeek); });
      var lessons = countScheduleLessons(dayRows);
      var label = (weekdays.find(function(day) { return Number(day.value) === Number(dayOfWeek); }) || {}).label || 'this day';
      if (lessons && !await askScheduleConfirm('Take ' + label + ' out of the schedule? Its ' + lessonsText(lessons) + ' will be removed when you save.')) return;

      classScheduleState.draftRows = (classScheduleState.draftRows || []).filter(function(row) {
        return Number(row.dayOfWeek) !== Number(dayOfWeek);
      });
      setClassScheduleNotice('', 'info');
      classScheduleState.focusKey = 'daychip-' + Number(dayOfWeek);
      renderClassSchedule();
    }

    function restoreScheduleDay(dayOfWeek) {
      if (!classScheduleState.isEditing) return;
      var slots = getDraftSlots();
      if (!slots.length) {
        slots = getDefaultScheduleSlots();
      }

      slots.forEach(function(slot, index) {
        classScheduleState.draftRows.push({
          dayOfWeek: Number(dayOfWeek),
          startTime: slot.startTime,
          endTime: slot.endTime,
          subjectId: '',
          rowOrder: index,
        });
      });

      classScheduleState.draftRows.sort(function(left, right) {
        if (Number(left.dayOfWeek) !== Number(right.dayOfWeek)) {
          return Number(left.dayOfWeek) - Number(right.dayOfWeek);
        }
        if (left.startTime !== right.startTime) {
          return String(left.startTime).localeCompare(String(right.startTime));
        }
        return String(left.endTime).localeCompare(String(right.endTime));
      });

      classScheduleState.focusKey = 'daychip-' + Number(dayOfWeek);
      renderClassSchedule();
    }

    // A period belongs to every day, so removing one always asks.
    async function removeScheduleColumn(slotIndex) {
      if (!classScheduleState.isEditing) return;
      var slots = getDraftSlots();
      var slot = slots[slotIndex];
      if (!slot) return;
      if (slots.length <= 1) {
        setClassScheduleNotice('Keep at least one period in the schedule.', 'error');
        return;
      }
      var slotKey = buildSlotKey(slot.startTime, slot.endTime);
      var lessons = countScheduleLessons((classScheduleState.draftRows || []).filter(function(row) { return buildSlotKey(row.startTime, row.endTime) === slotKey; }));
      var when = formatScheduleTime(slot.startTime) + ' – ' + formatScheduleTime(slot.endTime);
      var message = 'Remove Period ' + (slotIndex + 1) + ' (' + when + ') from every day?' + (lessons ? ' Its ' + lessonsText(lessons) + ' will be removed when you save.' : '');
      if (!await askScheduleConfirm(message)) return;

      classScheduleState.draftRows = (classScheduleState.draftRows || []).filter(function(row) {
        return buildSlotKey(row.startTime, row.endTime) !== slotKey;
      });

      if (!classScheduleState.draftRows.length) {
        classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
      }

      setClassScheduleNotice('', 'info');
      classScheduleState.focusKey = 'time-' + Math.max(0, slotIndex - 1) + '-start';
      renderClassSchedule();
    }

    function incrementTimeByHour(timeText) {
      var parts = String(timeText || '08:00').split(':');
      var hours = Number(parts[0] || 0);
      var minutes = Number(parts[1] || 0);
      var totalMinutes = hours * 60 + minutes + 60;
      var nextHours = Math.floor(totalMinutes / 60) % 24;
      var nextMinutes = totalMinutes % 60;
      return String(nextHours).padStart(2, '0') + ':' + String(nextMinutes).padStart(2, '0');
    }

    function startClassScheduleFromScratch() {
      classScheduleState.isCreating = true;
      classScheduleState.isEditing = true;
      classScheduleState.payload.schedule = null;
      classScheduleState.payload.previousSchedule = null;
      classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
      classScheduleState.baseline = scheduleSignature();
      setClassScheduleNotice('', 'info');
      renderClassSchedule();
    }

    function enterClassScheduleEditMode() {
      classScheduleState.isEditing = true;
      if (classScheduleState.payload && classScheduleState.payload.schedule) {
        syncDraftRowsFromPayload(classScheduleState.payload);
      }
      classScheduleState.baseline = scheduleSignature();
      setClassScheduleNotice('', 'info');
      renderClassSchedule();
    }

    async function cancelClassScheduleEdit() {
      if (!await confirmDiscardSchedule()) return;
      classScheduleState.isEditing = false;
      classScheduleState.pendingAction = '';
      if (classScheduleState.payload && classScheduleState.payload.schedule) {
        syncDraftRowsFromPayload(classScheduleState.payload);
      } else {
        classScheduleState.isCreating = false;
        classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
      }
      setClassScheduleNotice('', 'info');
      classScheduleState.focusKey = 'edit';
      renderClassSchedule();
    }

    function collectScheduleRows() {
      return (classScheduleState.draftRows || []).map(function(row) {
        var isCustom = typeof row.subjectId === 'string' && row.subjectId.indexOf('custom:') === 0;
        return {
          dayOfWeek: Number(row.dayOfWeek),
          startTime: row.startTime,
          endTime: row.endTime,
          subjectId: isCustom ? null : (row.subjectId === '' ? null : Number(row.subjectId)),
          customLabel: isCustom ? row.subjectId.slice(7) : null,
        };
      });
    }

    function saveCurrentClassSchedule() {
      if (!classScheduleState.isEditing || isScheduleBusy()) return;
      var badSlot = getDraftSlots().findIndex(function(slot) { return String(slot.endTime).slice(0, 5) <= String(slot.startTime).slice(0, 5); });
      if (badSlot >= 0) {
        setClassScheduleNotice('Period ' + (badSlot + 1) + ' must end after it starts.', 'error');
        classScheduleState.focusKey = 'time-' + badSlot + '-end';
        renderClassSchedule();
        return;
      }
      setClassScheduleNotice('', 'info');
      setSchedulePendingAction('save');
      scheduleFetch('/common/classSchedule/save', {
        method: 'POST',
        body: JSON.stringify({
          classId: classScheduleContext.classId,
          termId: classScheduleContext.termId,
          schoolYearId: classScheduleContext.schoolYearId,
          entries: collectScheduleRows(),
        })
      })
        .then(function(payload) {
          classScheduleState.payload.schedule = payload.schedule;
          classScheduleState.payload.previousSchedule = null;
          classScheduleState.isCreating = false;
          classScheduleState.isEditing = false;
          syncDraftRowsFromPayload(classScheduleState.payload);
          setClassScheduleNotice(payload.message || 'Class schedule saved.', 'success');
          classScheduleState.focusKey = 'edit';
          setSchedulePendingAction('');
          renderClassSchedule();
        })
        .catch(function(error) {
          setSchedulePendingAction('');
          setClassScheduleNotice(error.message || 'Failed to save class schedule.', 'error');
        });
    }

    async function deleteCurrentClassSchedule() {
      if (!classScheduleState.isEditing) return;
      if (isScheduleBusy()) return;
      if (!await askScheduleConfirm('Delete this class schedule? Every period and lesson for this term will be removed.')) return;
      setSchedulePendingAction('delete');
      scheduleFetch('/common/classSchedule/delete', {
        method: 'POST',
        body: JSON.stringify({
          classId: classScheduleContext.classId,
          termId: classScheduleContext.termId,
        })
      })
        .then(function(payload) {
          classScheduleState.payload.schedule = null;
          classScheduleState.payload.previousSchedule = null;
          classScheduleState.isCreating = false;
          classScheduleState.isEditing = false;
          classScheduleState.draftRows = buildDraftRowsFromSlots(getDefaultScheduleSlots());
          setSchedulePendingAction('');
          setClassScheduleNotice(payload.message || 'Class schedule deleted.', 'success');
          renderClassSchedule();
        })
        .catch(function(error) {
          setSchedulePendingAction('');
          setClassScheduleNotice(error.message || 'Failed to delete class schedule.', 'error');
        });
    }

    function reusePreviousClassSchedule() {
      setSchedulePendingAction('reuse');
      scheduleFetch('/common/classSchedule/reuse', {
        method: 'POST',
        body: JSON.stringify({
          classId: classScheduleContext.classId,
          termId: classScheduleContext.termId,
          schoolYearId: classScheduleContext.schoolYearId,
        })
      })
        .then(function(payload) {
          classScheduleState.payload.schedule = payload.schedule;
          classScheduleState.payload.previousSchedule = null;
          classScheduleState.isCreating = false;
          classScheduleState.isEditing = false;
          syncDraftRowsFromPayload(classScheduleState.payload);
          setSchedulePendingAction('');
          setClassScheduleNotice(payload.message || 'Previous schedule copied.', 'info');
          renderClassSchedule();
        })
        .catch(function(error) {
          setSchedulePendingAction('');
          setClassScheduleNotice(error.message || 'Failed to reuse previous schedule.', 'error');
        });
    }

    // The printed timetable: one clean landscape page (logo, school, "Class schedule · class · term · year", the table with strong borders,
    // the ownership notice as a small last line). The font shrinks with the number of periods so nine fit across.
    function printClassSchedule() {
      var rows = collectScheduleRows();
      var weekdays = getScheduleWeekdays();
      var slots = getDraftSlots();
      var schoolName = classScheduleContext.schoolName || 'School';
      var ownershipNotice = 'This class schedule is the property of ' + schoolName + '. Any unauthorized use, reproduction, distribution, or alteration of this document may be addressed by the said organization or institution. ' + schoolName + ' reserves the right to take appropriate action regarding misuse.';
      var printWeekdays = weekdays.filter(function(day) {
        return slots.some(function(slot) {
          var dr = getCellDraftRow(day.value, slot);
          return dr && (dr.subjectId !== '' && dr.subjectId !== null && dr.subjectId !== undefined);
        });
      });
      if (!printWeekdays.length) printWeekdays = weekdays;
      var n = slots.length;
      var size = n <= 4 ? 15 : n <= 6 ? 13 : n <= 8 ? 11.5 : 10;
      function shortTime(t) { return formatScheduleTime(t).replace(/\s*(AM|PM)$/i, function(m, ap) { return ' ' + ap.toUpperCase(); }); }
      var head = '<th class="day">Day</th>' + slots.map(function(slot, index) {
        return '<th><span class="pn">Period ' + (index + 1) + '</span><span class="pt">' + esc(shortTime(slot.startTime)) + '</span><span class="pt">' + esc(shortTime(slot.endTime)) + '</span></th>';
      }).join('');
      var body = printWeekdays.map(function(day) {
        return '<tr><th class="day">' + esc(day.label) + '</th>' + slots.map(function(slot) {
          var row = rows.find(function(entry) {
            return Number(entry.dayOfWeek) === Number(day.value) && buildSlotKey(entry.startTime, entry.endTime) === buildSlotKey(slot.startTime, slot.endTime);
          });
          var custom = Boolean(row && row.customLabel);
          var label = custom ? row.customLabel : (resolveSubjectName(row && row.subjectId) || '');
          var soft = custom && /^(home\s?room|lunch|break|recess|snack|study hall|free period|assembly|registration|advisory|chapel|dismissal)/i.test(label);
          return '<td' + (soft ? ' class="soft"' : (label ? '' : ' class="none"')) + '>' + esc(label || '–') + '</td>';
        }).join('') + '</tr>';
      }).join('');
      var color = classScheduleContext.orgPrimaryColor || '#01535b';
      var logo = classScheduleContext.logoUrl ? '<img class="logo" id="spLogo" src="' + esc(classScheduleContext.logoUrl) + '" alt="" />' : '';
      var title = 'Class schedule · ' + [classScheduleContext.className, classScheduleContext.termName, classScheduleContext.schoolYearLabel].filter(Boolean).join(' · ');
      var css = '@page{size:landscape;margin:10mm;}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;}'
        + 'html,body{margin:0;padding:0;background:#fff;color:#0f172a;font-family:' + esc(getComputedStyle(document.body).fontFamily || 'Arial, sans-serif') + ';}'
        + '.sheet{display:flex;flex-direction:column;min-height:calc(100vh - 2px);}'
        + '.top{display:flex;align-items:center;gap:14px;padding-bottom:10px;border-bottom:3px solid ' + esc(color) + ';margin-bottom:12px;}'
        + '.logo{width:56px;height:56px;object-fit:contain;flex:none;}'
        + '.school{margin:0;font-size:22px;line-height:1.15;font-weight:800;color:#0f172a;}'
        + '.title{margin:3px 0 0;font-size:14px;font-weight:600;color:#1e293b;}'
        + 'table{width:100%;border-collapse:collapse;table-layout:fixed;}'
        + 'th,td{border:1.5px solid #334155;text-align:center;vertical-align:middle;padding:9px 4px;overflow-wrap:anywhere;line-height:1.25;}'
        + 'th{background:#e8eef3;color:#0f172a;font-size:11px;font-weight:700;}'
        + 'th.day{width:104px;text-align:left;padding-left:10px;text-transform:uppercase;letter-spacing:.03em;font-size:10.5px;}'
        + 'th .pn{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#334155;}'
        + 'th .pt{display:block;font-size:10.5px;font-weight:600;white-space:nowrap;color:#0f172a;}'
        + 'td{font-size:' + size + 'px;font-weight:600;color:#0f172a;height:' + (n > 6 ? 62 : 78) + 'px;}'
        + 'td.soft{color:#64748b;font-weight:500;font-style:italic;background:#f6f8fa;}'
        + 'td.none{color:#94a3b8;font-weight:400;}'
        + '.notice{margin-top:auto;padding-top:10px;font-size:8.5px;line-height:1.4;color:#475569;text-align:center;}'
        + 'tr,table,.top{break-inside:avoid;page-break-inside:avoid;}';
      var html = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + css + '</style></head><body><div class="sheet">'
        + '<div class="top">' + logo + '<div><h1 class="school">' + esc(schoolName) + '</h1><p class="title">' + esc(title) + '</p></div></div>'
        + '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>'
        + '<div class="notice">' + esc(ownershipNotice) + '</div></div></body></html>';
      var printWindow = window.open('', '_blank');
      if (!printWindow) return;
      printWindow.document.write(html);
      printWindow.document.close();
      printWindow.focus();
      // The logo is a real picture: wait for it (at most two seconds) so it is on the paper.
      var go = function() { try { printWindow.print(); } catch (_e) { /* the window was closed */ } };
      var img = printWindow.document.getElementById('spLogo');
      if (!img || img.complete) { setTimeout(go, 50); return; }
      var done = false;
      var once = function() { if (done) return; done = true; go(); };
      img.onload = once; img.onerror = once; setTimeout(once, 2000);
    }

    function toAlphaColor(color, alpha) {
      if (!color) return 'rgba(1, 83, 91, ' + alpha + ')';
      var trimmedColor = String(color).trim();
      if (/^#([0-9a-f]{3}){1,2}$/i.test(trimmedColor)) {
        var hex = trimmedColor.slice(1);
        if (hex.length === 3) {
          hex = hex.split('').map(function(char) { return char + char; }).join('');
        }
        var red = parseInt(hex.slice(0, 2), 16);
        var green = parseInt(hex.slice(2, 4), 16);
        var blue = parseInt(hex.slice(4, 6), 16);
        return 'rgba(' + red + ', ' + green + ', ' + blue + ', ' + alpha + ')';
      }
      var rgbaMatch = trimmedColor.match(/^rgba?\(([^)]+)\)$/i);
      if (rgbaMatch) {
        var parts = rgbaMatch[1].split(',').slice(0, 3).map(function(part) { return part.trim(); });
        return 'rgba(' + parts.join(', ') + ', ' + alpha + ')';
      }
      return trimmedColor;
    }

    function syncClassDashboardSortLabel(button, noun) {
      if (!button) return;
      var direction = button.getAttribute('data-sort-direction') === 'desc' ? 'desc' : 'asc';
      button.setAttribute('aria-label', direction === 'asc' ? 'Sort ' + noun + ' Z to A' : 'Sort ' + noun + ' A to Z');
    }

    function sortClassDashboardStudents(direction) {
      var list = document.getElementById('classDashboardStudentsList');
      if (!list) return;
      var items = Array.prototype.slice.call(list.querySelectorAll('li[data-student-name]'));
      items.sort(function(a, b) {
        var nameA = a.getAttribute('data-student-name') || '';
        var nameB = b.getAttribute('data-student-name') || '';
        return direction === 'desc'
          ? nameB.localeCompare(nameA, undefined, { sensitivity: 'base' })
          : nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
      });
      items.forEach(function(item, index) {
        var indexNode = item.querySelector('.student-index');
        if (indexNode) indexNode.textContent = String(index + 1);
        list.appendChild(item);
      });
    }

    function sortClassDashboardSubjects(direction) {
      var list = document.getElementById('classDashboardSubjectsList');
      if (!list) return;
      var items = Array.prototype.slice.call(list.querySelectorAll('[data-subject-name]'));
      items.sort(function(a, b) {
        var nameA = a.getAttribute('data-subject-name') || '';
        var nameB = b.getAttribute('data-subject-name') || '';
        return direction === 'desc'
          ? nameB.localeCompare(nameA, undefined, { sensitivity: 'base' })
          : nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
      });
      items.forEach(function(item) {
        list.appendChild(item);
      });
    }

    document.addEventListener('DOMContentLoaded', function() {
      applyInitialStudentTeacherRemarkIndicators();
      var studentButton = document.getElementById('classDashboardStudentSort');
      if (studentButton) {
        syncClassDashboardSortLabel(studentButton, 'students');
        sortClassDashboardStudents(studentButton.getAttribute('data-sort-direction') || 'asc');
        studentButton.addEventListener('click', function() {
          var nextDirection = studentButton.getAttribute('data-sort-direction') === 'asc' ? 'desc' : 'asc';
          studentButton.setAttribute('data-sort-direction', nextDirection);
          syncClassDashboardSortLabel(studentButton, 'students');
          sortClassDashboardStudents(nextDirection);
        });
      }

      var subjectButton = document.getElementById('classDashboardSubjectSort');
      if (subjectButton) {
        syncClassDashboardSortLabel(subjectButton, 'subjects');
        sortClassDashboardSubjects(subjectButton.getAttribute('data-sort-direction') || 'asc');
        subjectButton.addEventListener('click', function() {
          var nextDirection = subjectButton.getAttribute('data-sort-direction') === 'asc' ? 'desc' : 'asc';
          subjectButton.setAttribute('data-sort-direction', nextDirection);
          syncClassDashboardSortLabel(subjectButton, 'subjects');
          sortClassDashboardSubjects(nextDirection);
        });
      }
    });

    window.toggleClassScheduleModal = toggleClassScheduleModal;
    window.closeClassScheduleModal = closeClassScheduleModal;
    window.addScheduleColumn = addScheduleColumn;
    window.removeScheduleColumn = removeScheduleColumn;
    window.removeScheduleDay = removeScheduleDay;
    window.restoreScheduleDay = restoreScheduleDay;
    window.saveCurrentClassSchedule = saveCurrentClassSchedule;
    window.deleteCurrentClassSchedule = deleteCurrentClassSchedule;
    window.reusePreviousClassSchedule = reusePreviousClassSchedule;
    window.startClassScheduleFromScratch = startClassScheduleFromScratch;
    window.enterClassScheduleEditMode = enterClassScheduleEditMode;
    window.cancelClassScheduleEdit = cancelClassScheduleEdit;
    window.printClassSchedule = printClassSchedule;

  
