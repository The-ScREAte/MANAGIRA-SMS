      // Helper functions for guardian autocomplete
      function escapeHtml(str) {
        return String(str || "").replace(/[&<>"']/g, (m) => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
        }[m]));
      }

      function bindGuardianAutocomplete(guardianRow) {
        const searchInput = guardianRow.querySelector(".guardian-search");
        const suggestions = guardianRow.querySelector(".guardian-suggestions");
        const hiddenId = guardianRow.querySelector('input[type="hidden"][name^="guardianProfileId_"]');
        const badge = guardianRow.querySelector(".guardian-selected-badge");

        if (!searchInput || !suggestions || !hiddenId) {
          console.error("Guardian autocomplete elements not found", guardianRow);
          return;
        }

        let debounceTimer = null;

        async function fetchMatches(q) {
          try {
            const res = await fetch(`/common/api/guardians/search?q=${encodeURIComponent(q)}`);
            if (!res.ok) {
              console.error("Guardian search failed:", res.status);
              return { guardians: [] };
            }
            return await res.json();
          } catch (err) {
            console.error("Guardian search error:", err);
            return { guardians: [] };
          }
        }

        function closeSuggestions() {
          suggestions.classList.remove("show");
          suggestions.innerHTML = "";
        }

        function markAsSelected(guardianName) {
          guardianRow.classList.add("selected");
          if (badge) {
            badge.textContent = `✓ Selected: ${guardianName}`;
          }
        }

        function clearSelection() {
          guardianRow.classList.remove("selected");
          if (badge) badge.textContent = "";
        }

        searchInput.addEventListener("input", () => {
          const q = searchInput.value.trim();
          hiddenId.value = ""; // typing means "not selected yet"
          clearSelection();

          clearTimeout(debounceTimer);
          if (q.length < 2) {
            closeSuggestions();
            return;
          }

          debounceTimer = setTimeout(async () => {
            const data = await fetchMatches(q);
            const items = (data && data.guardians) ? data.guardians : [];

            if (!items.length) {
              closeSuggestions();
              return;
            }

            suggestions.innerHTML = items.map(g => {
              const fullName = escapeHtml(g.display_name || `${g.first_name || ''} ${g.last_name || ''}`.trim());
              const meta = `${escapeHtml(g.phone || "")}${g.email ? " • " + escapeHtml(g.email) : ""}`;
              const img = g.image_url ? escapeHtml(g.image_url) : "/images/profilePlaceholder.png";
              return `
                <div class="guardian-suggestion-item"
                     data-id="${g.guardian_id}"
                   data-display="${fullName}"
                     data-first="${escapeHtml(g.first_name)}"
                     data-last="${escapeHtml(g.last_name)}"
                     data-phone="${escapeHtml(g.phone || "")}"
                     data-email="${escapeHtml(g.email || "")}">
                  <img src="${img}" data-onerror="common-addStudent.10" />
                  <div>
                    <div><strong>${fullName}</strong></div>
                    <div class="guardian-meta">${meta}</div>
                  </div>
                </div>
              `;
            }).join("");

            suggestions.classList.add("show");

            // click select
            suggestions.querySelectorAll(".guardian-suggestion-item").forEach(el => {
              el.addEventListener("click", (e) => {
                e.stopPropagation();
                
                const guardianId = el.dataset.id || "";
                const firstName = el.dataset.first || "";
                const lastName = el.dataset.last || "";
                const displayName = el.dataset.display || `${firstName} ${lastName}`.trim();
                
                hiddenId.value = guardianId;

                // Fill the fields for convenience
                const firstNameInput = guardianRow.querySelector(`input[name^="guardianFirstName_"]`);
                const lastNameInput = guardianRow.querySelector(`input[name^="guardianLastName_"]`);
                const phoneInput = guardianRow.querySelector(`input[name^="guardianPhone_"]`);
                const emailInput = guardianRow.querySelector(`input[name^="guardianEmail_"]`);

                if (firstNameInput) firstNameInput.value = firstName;
                if (lastNameInput) lastNameInput.value = lastName;
                if (phoneInput) phoneInput.value = el.dataset.phone || "";
                if (emailInput) emailInput.value = el.dataset.email || "";

                // Update search input to show selected name
                searchInput.value = displayName;
                
                // Visual feedback
                markAsSelected(displayName);

                closeSuggestions();
              });
            });
          }, 250);
        });

        // close when clicking outside
        const closeHandler = (e) => {
          if (!guardianRow.contains(e.target)) {
            closeSuggestions();
          }
        };
        document.addEventListener("click", closeHandler);
      }

      function toggleSubjectsCollapsible(index) {
        const container = document.getElementById(`subjectsContainer-${index}`);
        const btn = document.querySelector(`#subjectsCollapsible-${index} .collapsible-btn`);
        if (!container || !btn) return;

        const shouldExpand = container.style.display === "none" || container.style.display === "";
        container.style.display = shouldExpand ? "block" : "none";
        setSubjectsToggleState(btn, shouldExpand);
      }

      function setSubjectsToggleState(button, expanded) {
        if (!button) return;
        const label = button.querySelector(".collapsible-label");
        button.setAttribute("aria-expanded", expanded ? "true" : "false");
        if (label) {
          label.textContent = expanded ? "Hide Subjects" : "Show Subjects";
        }
      }
      const addStudentPageData = JSON.parse(document.getElementById('addStudentPageData').textContent || '{}');
      const organizationId = String(addStudentPageData.organizationId || '');
      const hasSaveSuccessMessage = Boolean(addStudentPageData.hasSaveSuccessMessage);
      const allSchoolYears = Array.isArray(addStudentPageData.allSchoolYears) ? addStudentPageData.allSchoolYears : [];
      const studentIdAutoGenerateEnabled = Boolean(addStudentPageData.studentIdAutoGenerateEnabled);
      const studentIdNextAvailableStart = Number(addStudentPageData.studentIdNextAvailableStart || 1);
      let studentIndex = 0;
      const LOCAL_DRAFT_KEY = `addStudentDraft_${organizationId || 'default'}`;
      const PERFORMANCE_MODE_THRESHOLD = 600;
      const DUPLICATE_PRECHECK_LIMIT = 120;
      const DEFAULT_IMPORT_BATCH_SIZE = 25;
      const PERFORMANCE_IMPORT_BATCH_SIZE = 10;
      let submitBypassCheck = false;
      let saveBusyMessageTimer = null;
      let saveDraftTimer = null;
      let isBulkRenderInProgress = false;
      const classSubjectsCache = new Map();
      const pendingBulkSubjectPrefills = [];

      function queueBulkSubjectPrefill(index, classId, preSelectedSubjects = []) {
        const parsedIndex = Number(index);
        if (!Number.isInteger(parsedIndex) || parsedIndex < 0 || !classId) return;
        pendingBulkSubjectPrefills.push({
          index: parsedIndex,
          classId: String(classId),
          preSelectedSubjects: Array.isArray(preSelectedSubjects)
            ? preSelectedSubjects.filter(Boolean)
            : []
        });
      }

      async function flushBulkSubjectPrefills() {
        if (!pendingBulkSubjectPrefills.length) return;
        const queued = pendingBulkSubjectPrefills.splice(0, pendingBulkSubjectPrefills.length);

        for (const item of queued) {
          if (!item || !Number.isInteger(Number(item.index)) || Number(item.index) < 0 || !item.classId) continue;
          await loadSubjectsForClass(item.index, item.classId, item.preSelectedSubjects || []);
        }
      }

      function setImportProgressText(message) {
        const progressText = document.getElementById('progressText');
        const overlayText = document.getElementById('importBusyText');
        if (progressText) progressText.textContent = message;
        if (overlayText) overlayText.textContent = message;
      }

      function showImportBusyOverlay(message = 'Processing file...') {
        const overlay = document.getElementById('importBusyOverlay');
        if (!overlay) return;
        setImportProgressText(message);
        overlay.classList.add('show');
      }

      function hideImportBusyOverlay() {
        const overlay = document.getElementById('importBusyOverlay');
        if (!overlay) return;
        overlay.classList.remove('show');
      }

      function showSaveBusyOverlay() {
        const overlay = document.getElementById('saveBusyOverlay');
        const text = document.getElementById('saveBusyText');
        const saveButton = document.querySelector('button.save-form-btn[form="addStudentFormMain"]');
        if (!overlay || !text) return;

        const messages = [
          'Validating and preparing records...',
          'Saving students to database...',
          'Creating class enrollments and subject links...',
          'Finalizing guardian links and notifications...'
        ];
        let cursor = 0;
        text.textContent = messages[cursor];
        overlay.classList.add('show');
        if (saveButton) saveButton.disabled = true;

        if (saveBusyMessageTimer) {
          clearInterval(saveBusyMessageTimer);
        }
        saveBusyMessageTimer = setInterval(() => {
          cursor = (cursor + 1) % messages.length;
          text.textContent = messages[cursor];
        }, 2200);
      }

      function estimateSaveWindow(studentCount) {
        const count = Math.max(1, Number(studentCount) || 1);

        // Fast-path estimate for typical no-image/low-contention saves.
        let lowSeconds = Math.round(count * 0.06);
        let highSeconds = Math.round(count * 0.2);

        // Heavier-path guardrail for larger batches.
        if (count >= 300) {
          lowSeconds = Math.max(lowSeconds, Math.round(count * 0.08));
          highSeconds = Math.max(highSeconds, Math.round(count * 0.28));
        }

        const toHuman = (seconds) => {
          if (seconds < 60) return `${seconds}s`;
          const mins = Math.floor(seconds / 60);
          const secs = seconds % 60;
          return secs ? `${mins}m ${secs}s` : `${mins}m`;
        };

        return `${toHuman(lowSeconds)} - ${toHuman(highSeconds)}`;
      }

      function setSaveBusyText(message) {
        const text = document.getElementById('saveBusyText');
        if (text && message) {
          text.textContent = message;
        }
      }

      function setSaveBusyEta(message) {
        const eta = document.getElementById('saveBusyEta');
        if (eta) {
          eta.textContent = message || '';
        }
      }

      function hideSaveBusyOverlay() {
        const overlay = document.getElementById('saveBusyOverlay');
        const saveButton = document.querySelector('button.save-form-btn[form="addStudentFormMain"]');
        if (saveBusyMessageTimer) {
          clearInterval(saveBusyMessageTimer);
          saveBusyMessageTimer = null;
        }
        if (overlay) overlay.classList.remove('show');
        if (saveButton) saveButton.disabled = false;
      }

      function getAllStudentIdInputs() {
        return Array.from(document.querySelectorAll('.student-form .sid-id-input'));
      }

      function getStudentIdNumericValue(input) {
        return String(input && input.value ? input.value : '').replace(/\D/g, '').trim();
      }

      function isStudentIdInManualMode(input) {
        if (!input) return false;
        const formBlock = input.closest('.student-form');
        const modeInput = formBlock ? formBlock.querySelector('.sid-id-mode') : null;
        if (!modeInput) return true;
        return String(modeInput.value || '').trim().toLowerCase() !== 'auto';
      }

      function getNextStudentIdPreviewValue(excludeInput = null) {
        const reservedNumbers = new Set();
        getAllStudentIdInputs().forEach((input) => {
          if (input === excludeInput) return;
          const numericText = getStudentIdNumericValue(input);
          const numericValue = numericText ? parseInt(numericText, 10) : null;
          if (Number.isInteger(numericValue) && numericValue > 0) {
            reservedNumbers.add(numericValue);
          }
        });

        let candidate = Math.max(1, Number(studentIdNextAvailableStart) || 1);
        while (reservedNumbers.has(candidate)) {
          candidate += 1;
        }
        return String(candidate).padStart(3, '0');
      }

      function applyStudentIdConflictState(input) {
        if (!input) return;
        const widget = input.closest('.sid-id-widget');
        const message = widget ? widget.querySelector('.sid-id-taken-msg') : null;
        const taken = input.dataset.pageTaken === 'true' || input.dataset.dbTaken === 'true';
        input.classList.toggle('sid-taken', taken);
        input.setAttribute('aria-invalid', taken ? 'true' : 'false');
        if (widget) widget.classList.toggle('sid-has-conflict', taken);
        if (message) message.classList.toggle('visible', taken);
      }

      function refreshStudentIdPageConflicts() {
        const counts = new Map();
        getAllStudentIdInputs().forEach((input) => {
          const numericText = getStudentIdNumericValue(input);
          if (!numericText) return;
          counts.set(numericText, (counts.get(numericText) || 0) + 1);
        });

        getAllStudentIdInputs().forEach((input) => {
          const numericText = getStudentIdNumericValue(input);
          input.dataset.pageTaken = numericText && (counts.get(numericText) || 0) > 1 ? 'true' : 'false';
          applyStudentIdConflictState(input);
        });
      }

      async function refreshStudentIdDbConflict(input) {
        if (!input) return;
        const numericText = getStudentIdNumericValue(input);
        const requestToken = String(Number(input.dataset.sidRequestToken || 0) + 1);
        input.dataset.sidRequestToken = requestToken;

        if (!numericText) {
          input.dataset.dbTaken = 'false';
          applyStudentIdConflictState(input);
          return;
        }

        try {
          const fullId = (input.dataset.prefix || '') + numericText;
          const response = await fetch('/common/check-student-id?id=' + encodeURIComponent(fullId) + '&num=' + encodeURIComponent(numericText));
          const data = await response.json();
          if (input.dataset.sidRequestToken !== requestToken) return;
          input.dataset.dbTaken = data && data.taken ? 'true' : 'false';
        } catch (error) {
          if (input.dataset.sidRequestToken !== requestToken) return;
          input.dataset.dbTaken = 'false';
        }

        applyStudentIdConflictState(input);
      }

      function refreshAllStudentIdConflictStates() {
        refreshStudentIdPageConflicts();
        getAllStudentIdInputs().forEach((input) => {
          if (!getStudentIdNumericValue(input)) {
            input.dataset.dbTaken = 'false';
            applyStudentIdConflictState(input);
            return;
          }

          if (!isStudentIdInManualMode(input)) {
            input.dataset.dbTaken = 'false';
            applyStudentIdConflictState(input);
            return;
          }

          if (getStudentIdNumericValue(input)) {
            refreshStudentIdDbConflict(input);
          } else {
            input.dataset.dbTaken = 'false';
            applyStudentIdConflictState(input);
          }
        });
      }

      function setupStudentIdInput(formBlock) {
        const sidInput = formBlock.querySelector('.sid-id-input');
        if (!sidInput) return;

        const sidModeInput = formBlock.querySelector('.sid-id-mode');
        const syncStudentIdInputWidth = (input) => {
          const basis = (input.value || input.placeholder || '').trim();
          const chars = Math.max(6, Math.min(10, basis.length || 6));
          input.style.width = (chars + 0.8) + 'ch';
        };
        const ensurePreviewValue = () => {
          if (!studentIdAutoGenerateEnabled || !sidModeInput) return;
          if (sidModeInput.value !== 'auto') return;
          if (sidInput.value.trim()) return;
          const previewValue = getNextStudentIdPreviewValue(sidInput);
          sidInput.dataset.autoPreview = previewValue;
          sidInput.value = previewValue;
        };

        let sidTimer;
        sidInput.dataset.pageTaken = 'false';
        sidInput.dataset.dbTaken = 'false';
        ensurePreviewValue();
        syncStudentIdInputWidth(sidInput);
        refreshStudentIdPageConflicts();
        if (isStudentIdInManualMode(sidInput) && getStudentIdNumericValue(sidInput)) {
          sidTimer = setTimeout(() => {
            refreshStudentIdDbConflict(sidInput);
          }, 0);
        } else {
          sidInput.dataset.dbTaken = 'false';
          applyStudentIdConflictState(sidInput);
        }

        sidInput.addEventListener('input', function() {
          clearTimeout(sidTimer);
          const digitsOnly = this.value.replace(/\D/g, '').slice(0, 10);
          if (this.value !== digitsOnly) {
            this.value = digitsOnly;
          }
          const val = this.value.trim();
          if (sidModeInput) {
            sidModeInput.value = studentIdAutoGenerateEnabled && !val ? 'auto' : 'manual';
          }
          syncStudentIdInputWidth(sidInput);
          refreshStudentIdPageConflicts();
          if (!val) {
            sidInput.dataset.dbTaken = 'false';
            applyStudentIdConflictState(sidInput);
            return;
          }
          if (!isStudentIdInManualMode(sidInput)) {
            sidInput.dataset.dbTaken = 'false';
            applyStudentIdConflictState(sidInput);
            return;
          }
          sidTimer = setTimeout(() => {
            refreshStudentIdDbConflict(sidInput);
          }, 250);
        });

        sidInput.addEventListener('blur', function() {
          if (sidModeInput && sidModeInput.value === 'auto' && !this.value.trim()) {
            ensurePreviewValue();
          }
          syncStudentIdInputWidth(sidInput);
          refreshStudentIdPageConflicts();
          if (isStudentIdInManualMode(sidInput) && getStudentIdNumericValue(sidInput)) {
            sidTimer = setTimeout(() => {
              refreshStudentIdDbConflict(sidInput);
            }, 0);
          } else {
            sidInput.dataset.dbTaken = 'false';
            applyStudentIdConflictState(sidInput);
          }
        });

        refreshStudentIdPageConflicts();
      }
    
      // ── Smart sanitization helpers (client-side) ──
      function sanitizePhoneClient(val) {
        const raw = String(val || '');
        const hasPlus = raw.trim().startsWith('+');
        const digits = raw.replace(/[\s\-\(\)\.\+]/g, '');
        return hasPlus ? `+${digits}` : digits;
      }
      function normalizeGenderClient(val) {
        const g = String(val || '').trim().toLowerCase();
        if (g === 'm' || g === 'male' || g === 'boy') return 'Male';
        if (g === 'f' || g === 'female' || g === 'girl') return 'Female';
        return val;
      }

      async function confirmAddStudent(event) {
        if (submitBypassCheck) return;

        event.preventDefault();
        const form = document.getElementById('addStudentFormMain');
        if (!form) return;

        const studentBlocks = Array.from(document.querySelectorAll('.student-form'));
        const missingSummary = [];
        studentBlocks.forEach((block, idx) => {
          const i = block.getAttribute('data-index');
          const find = (name) => block.querySelector(`[name="${name}___${i}"]`) || block.querySelector(`[name="${name}_${i}"]`);
          const firstName = find('firstName')?.value?.trim();
          const lastName = find('lastName')?.value?.trim();
          const dateOfBirth = find('dateOfBirth')?.value?.trim();
          const dateOfBirthUnknown = Boolean(find('dateOfBirthUnknown')?.checked);
          const gender = find('gender')?.value?.trim();
          const classId = find('classId')?.value?.trim();
          const missing = [];
          if (!firstName) missing.push('firstName');
          if (!lastName) missing.push('lastName');
          if (!dateOfBirth && !dateOfBirthUnknown) missing.push('dateOfBirth');
          if (!gender) missing.push('gender');
          if (!classId) missing.push('classId');
          if (missing.length) {
            missingSummary.push({ formNumber: idx + 1, dataIndex: i, missing });
          }
        });

        if (missingSummary.length) {
          console.warn('[AddStudent Submit] Missing required fields before submit', missingSummary);
        }

        if (!await window.appConfirm("Are you sure you want to add all students?")) {
          return;
        }

        // Show immediate feedback right after user confirmation.
        showSaveBusyOverlay();
        const estimatedWindow = estimateSaveWindow(studentBlocks.length);
        setSaveBusyEta(`Estimated save time: ${estimatedWindow}`);
        setSaveBusyText('Running duplicate checks...');

        let allowDuplicateSave = false;
        try {
          const candidateCount = studentBlocks.length;
          if (candidateCount > DUPLICATE_PRECHECK_LIMIT) {
            setSaveBusyText('Large save detected. Skipping browser duplicate precheck for speed...');
          } else {
            const duplicates = await checkDuplicateStudentsBeforeSubmit();
            if (duplicates.length > 0) {
              const preview = duplicates.slice(0, 5).map((d, i) =>
                `${i + 1}. ${d.input.firstName} ${d.input.lastName} (${d.existing.class_name})`
              ).join('\n');
              const more = duplicates.length > 5 ? `\n...and ${duplicates.length - 5} more.` : '';
              const proceed = await window.appConfirm(
                `Student with exact same information already exists in this class:\n\n${preview}${more}\n\nDo you still want to save duplicate record(s)?`
              );
              if (!proceed) {
                hideSaveBusyOverlay();
                return;
              }
              allowDuplicateSave = true;
            }
          }
        } catch (err) {
          console.error('Duplicate precheck failed:', err);
          const proceedOnError = await window.appConfirm('Could not verify duplicates right now. Do you want to continue saving?');
          if (!proceedOnError) {
            hideSaveBusyOverlay();
            return;
          }
        }

        let duplicateInput = form.querySelector('input[name="allowDuplicateSave"]');
        if (!duplicateInput) {
          duplicateInput = document.createElement('input');
          duplicateInput.type = 'hidden';
          duplicateInput.name = 'allowDuplicateSave';
          form.appendChild(duplicateInput);
        }
        duplicateInput.value = allowDuplicateSave ? 'true' : 'false';

        // ── Pre-submit: combine country-code select + local number, then sanitize ──
        if (window.combinePhoneCountryCombos) window.combinePhoneCountryCombos(form);
        form.querySelectorAll('input[name*="guardianPhone"]').forEach(input => {
          input.value = sanitizePhoneClient(input.value);
        });
        form.querySelectorAll('select[name*="gender"]').forEach(select => {
          const normalized = normalizeGenderClient(select.value);
          if (normalized && select.querySelector(`option[value="${normalized}"]`)) {
            select.value = normalized;
          }
        });

        setSaveBusyText('Submitting records for save...');
        setSaveBusyEta(`Estimated save time: ${estimatedWindow}`);
        submitBypassCheck = true;
        form.submit();
      }

      // A big file goes up in the activity tray: the busy screen steps aside so the person can carry on.
      document.addEventListener('managira:bg-upload', (event) => {
        if (event.detail && event.detail.phase === 'started') hideSaveBusyOverlay();
      });

      window.addEventListener('pageshow', () => {
        hideSaveBusyOverlay();
      });

      function scheduleSaveDraft() {
        if (isBulkRenderInProgress) return;
        if (saveDraftTimer) clearTimeout(saveDraftTimer);
        saveDraftTimer = setTimeout(saveDraftToLocalStorage, 300);
      }

      function yieldToBrowser() {
        return new Promise((resolve) => {
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => resolve());
            return;
          }
          setTimeout(resolve, 0);
        });
      }

      function saveDraftToLocalStorage() {
        const container = document.getElementById('studentFormsContainer');
        if (!container) return;

        const forms = Array.from(container.querySelectorAll('.student-form')).map((form) => {
          const fields = {};
          const elements = form.querySelectorAll('input, select, textarea');

          elements.forEach((element) => {
            if (!element.name || element.type === 'file' || element.hasAttribute('data-no-draft')) return;

            if (element.type === 'checkbox') {
              if (!fields[element.name]) fields[element.name] = [];
              if (element.checked) fields[element.name].push(element.value);
            } else if (element.type === 'radio') {
              if (element.checked) fields[element.name] = element.value;
            } else {
              fields[element.name] = element.value;
            }
          });

          return {
            index: Number(form.getAttribute('data-index')),
            guardianMode: form.getAttribute('data-guardian-mode') || '',
            fields
          };
        });

        const payload = {
          version: 1,
          studentIndex,
          updatedAt: new Date().toISOString(),
          forms
        };
        localStorage.setItem(LOCAL_DRAFT_KEY, JSON.stringify(payload));
      }

      function getGuardianMaxIndexFromFields(fields) {
        let maxGuardianIndex = -1;
        Object.keys(fields).forEach((name) => {
          const match = name.match(/^guardian(?:ProfileId|FirstName|LastName|Address|Phone|Email|Hometown|Image)_(\d+)_(\d+)$/);
          if (match) {
            const gIdx = Number(match[2]);
            if (!isNaN(gIdx)) maxGuardianIndex = Math.max(maxGuardianIndex, gIdx);
          }
        });
        return maxGuardianIndex;
      }

      function setNamedFieldValue(container, name, value) {
        const safeName = String(name).replace(/"/g, '\\"');
        const elements = container.querySelectorAll(`[name="${safeName}"]`);
        if (!elements.length) return;

        const element = elements[0];
        if (element.type === 'checkbox') {
          const values = Array.isArray(value) ? value.map(String) : [String(value)];
          elements.forEach((el) => {
            el.checked = values.includes(String(el.value));
          });
        } else if (element.type === 'radio') {
          elements.forEach((el) => {
            el.checked = String(el.value) === String(value);
          });
        } else {
          element.value = value ?? '';
        }
      }

      async function restoreDraftFromLocalStorage() {
        const raw = localStorage.getItem(LOCAL_DRAFT_KEY);
        if (!raw) return false;

        let draft;
        try {
          draft = JSON.parse(raw);
        } catch (e) {
          return false;
        }

        if (!draft || !Array.isArray(draft.forms) || draft.forms.length === 0) {
          return false;
        }

        const container = document.getElementById('studentFormsContainer');
        container.innerHTML = '';
        studentIndex = 0;

        for (const savedForm of draft.forms) {
          addStudentForm();
          const block = container.lastElementChild;
          if (!block) continue;

          const currentIndex = Number(block.getAttribute('data-index'));
          const fields = savedForm.fields || {};

          const guardianFieldKeys = Object.keys(fields).filter((k) => k.startsWith('guardian'));
          if (guardianFieldKeys.length > 0) {
            const mode = savedForm.guardianMode || (
              Object.keys(fields).some((k) => k.startsWith('guardianProfileId_') && fields[k]) ? 'existing' : 'new'
            );
            const modeButton = mode === 'existing'
              ? block.querySelector('.guardian-check-section button[onclick*="existing"]')
              : block.querySelector('.guardian-check-section button[onclick*="new"]');
            if (modeButton) {
              setGuardianMode(modeButton, mode);
              const addBtn = block.querySelector('.guardian-add-btn');
              const maxGuardian = getGuardianMaxIndexFromFields(fields);
              for (let g = 1; g <= maxGuardian; g++) {
                if (addBtn) addGuardian(addBtn, mode);
              }
            }
          }

          // Restore non-subject fields first
          Object.entries(fields).forEach(([name, value]) => {
            if (name.startsWith(`subjects_${currentIndex}[]`)) return;
            setNamedFieldValue(block, name, value);
          });
          bindDobUnknownToggle(block);

          // Reload class subjects then restore checked subjects
          const classSelect =
            block.querySelector(`select[name="classId___${currentIndex}"]`) ||
            block.querySelector(`select[name="classId_${currentIndex}"]`) ||
            block.querySelector('select[name^="classId_"]');
          if (classSelect && classSelect.value) {
            await loadSubjectsForClass(currentIndex, classSelect.value);
            const subjectName = `subjects_${currentIndex}[]`;
            if (fields[subjectName]) {
              setNamedFieldValue(block, subjectName, fields[subjectName]);
            }
          }
        }

        refreshAllStudentIdConflictStates();

        return true;
      }

      async function clearImportedDraft() {
        const confirmed = await window.appConfirm(
          'Clear every student form on this page? What you typed or imported will be lost.'
        );
        if (!confirmed) return;

        localStorage.removeItem(LOCAL_DRAFT_KEY);
        const container = document.getElementById('studentFormsContainer');
        container.innerHTML = '';
        studentIndex = 0;
        addStudentForm();
      }

      async function checkDuplicateStudentsBeforeSubmit() {
        const container = document.getElementById('studentFormsContainer');
        const students = Array.from(container.querySelectorAll('.student-form')).map((block) => {
          const idx = block.getAttribute('data-index');
          const getVal = (name) => {
            const el = block.querySelector(`[name="${name}"]`);
            return el ? String(el.value || '').trim() : '';
          };

          const getIndexedVal = (baseName) => {
            const triple = getVal(`${baseName}___${idx}`);
            if (triple) return triple;
            return getVal(`${baseName}_${idx}`);
          };

          return {
            firstName: getIndexedVal('firstName'),
            lastName: getIndexedVal('lastName'),
            dateOfBirth: getIndexedVal('dateOfBirth'),
            dateOfBirthUnknown: Boolean(block.querySelector(`[name="dateOfBirthUnknown___${idx}"]`)?.checked || block.querySelector(`[name="dateOfBirthUnknown_${idx}"]`)?.checked),
            gender: getIndexedVal('gender'),
            hometown: getIndexedVal('hometown'),
            classId: getIndexedVal('classId')
          };
        }).filter((s) => s.firstName && s.lastName && (s.dateOfBirth || s.dateOfBirthUnknown) && s.classId);

        if (!students.length) return [];

        const response = await fetch('/common/check-student-duplicates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ students })
        });

        if (!response.ok) {
          throw new Error('Duplicate check failed');
        }

        const result = await response.json();
        return Array.isArray(result.duplicates) ? result.duplicates : [];
      }
    
      function renderSubjectsForClass(index, subjectsData = [], preSelectedSubjects = []) {
        const container = document.getElementById(`subjectsContainer-${index}`);
        const collapsibleBtn = document.querySelector(`#subjectsCollapsible-${index} .collapsible-btn`);
        if (!container) return;

        if (Array.isArray(subjectsData) && subjectsData.length > 0) {
          let html = `<label><input type="checkbox" id="selectAllSubjects-${index}"> Select All</label><br>`;
          subjectsData.forEach(subject => {
            // A little info icon when the school wrote a description for the subject (feature subject_descriptions).
            const info = subject.has_description && window.ManagiraSubjectInfo ? window.ManagiraSubjectInfo.iconHtml(subject.subject_id, subject.subject_name) : "";
            html += `<label><input type="checkbox" name="subjects_${index}[]" data-subject-name="${subject.subject_name}" value="${subject.subject_id}"> ${subject.subject_name}${info}</label><br>`;
          });
          container.innerHTML = html;
          container.style.display = "block";
          if (collapsibleBtn) setSubjectsToggleState(collapsibleBtn, true);

          document.getElementById(`selectAllSubjects-${index}`).addEventListener("change", function () {
            const checkboxes = container.querySelectorAll(`input[name="subjects_${index}[]"]`);
            checkboxes.forEach(cb => cb.checked = this.checked);
          });

          if (preSelectedSubjects.length > 0) {
            const lowerList = preSelectedSubjects.map(s => s.toLowerCase());
            const checkboxes = container.querySelectorAll(`input[name="subjects_${index}[]"]`);
            checkboxes.forEach(cb => {
              const subjName = (cb.getAttribute('data-subject-name') || '').toLowerCase();
              if (lowerList.some(name => subjName.includes(name) || name.includes(subjName))) {
                cb.checked = true;
              }
            });
          }
          updateSubjectCountBadge(index);
          return;
        }

        container.innerHTML = "<p>No subjects found for the selected class.</p>";
        container.style.display = "block";
        if (collapsibleBtn) setSubjectsToggleState(collapsibleBtn, true);
      }

      async function loadSubjectsForClass(index, classId, preSelectedSubjects = []) {
        const container = document.getElementById(`subjectsContainer-${index}`);
        const collapsibleBtn = document.querySelector(`#subjectsCollapsible-${index} .collapsible-btn`);
        if (!container) return;

        if (!classId) {
          container.innerHTML = "<p>Select class to load subjects.</p>";
          container.style.display = "none";
          if (collapsibleBtn) setSubjectsToggleState(collapsibleBtn, false);
          return;
        }

        try {
          const classCacheKey = String(classId);
          let subjectsData = classSubjectsCache.get(classCacheKey);

          if (!subjectsData) {
            const response = await fetch(`/common/getSubjectsForClass?classId=${classId}`);
            if (!response.ok) {
              throw new Error(`Failed to fetch subjects for class ${classId}`);
            }
            const payload = await response.json();
            subjectsData = Array.isArray(payload) ? payload : [];
            classSubjectsCache.set(classCacheKey, subjectsData);
          }

          renderSubjectsForClass(index, subjectsData, preSelectedSubjects);
        } catch (err) {
          console.error("Error loading subjects:", err);
          container.innerHTML = "<p>Error loading subjects.</p>";
          container.style.display = "block";
          if (collapsibleBtn) setSubjectsToggleState(collapsibleBtn, true);
        }
      }
    
      function bindSchoolYearTerms(index) {
        const yearSelect = document.querySelector(`#schoolYear-${index}`);
        const termSelect = document.querySelector(`#term-${index}`);
        if (!yearSelect || !termSelect) return;

        function populateTerms(preSelectTermId) {
          const selected = yearSelect.options[yearSelect.selectedIndex];
          const terms = JSON.parse(selected?.getAttribute("data-terms") || "[]");
          termSelect.innerHTML = '<option value="">Select a term</option>';
          terms.forEach(term => {
            const opt = document.createElement("option");
            opt.value = term.term_id;
            opt.textContent = term.term_name;
            if (preSelectTermId && String(term.term_id) === String(preSelectTermId)) opt.selected = true;
            termSelect.appendChild(opt);
          });
        }

        yearSelect.addEventListener("change", () => populateTerms(null));

        // Populate immediately if year is already pre-selected (e.g. current year default)
        if (yearSelect.value) {
          populateTerms(termSelect.dataset.defaultTerm || null);
        }
      }
    
// Add this function to your existing JavaScript
function toggleFormMenu(event, button) {
  event.stopPropagation();
  const dropdown = button.nextElementSibling;
  const isCurrentlyShown = dropdown.classList.contains('show');
  
  // Close all other open menus
  document.querySelectorAll('.form-menu-dropdown.show').forEach(menu => {
    menu.classList.remove('show');
  });
  
  // Toggle current menu
  if (!isCurrentlyShown) {
    dropdown.classList.add('show');
  }
}

// Close dropdown when clicking outside
document.addEventListener('click', function(event) {
  if (!event.target.closest('.form-menu-container')) {
    document.querySelectorAll('.form-menu-dropdown.show').forEach(menu => {
      menu.classList.remove('show');
    });
  }
});

async function removeStudentForm(button) {
  if (await window.appConfirm('Remove this student form?')) {
    const formBlock = button.closest('.student-form');
    if (formBlock) {
      formBlock.style.opacity = '0';
      formBlock.style.transform = 'translateX(100%)';
      setTimeout(() => {
        formBlock.remove();
        renumberStudentCards();
        refreshAllStudentIdConflictStates();
        scheduleSaveDraft();
      }, 300);
    }
  }
}

function bindDobUnknownToggle(block) {
  if (!block) return;
  const idx = block.getAttribute('data-index');
  const dobInput =
    block.querySelector(`[name="dateOfBirth___${idx}"]`) ||
    block.querySelector(`[name="dateOfBirth_${idx}"]`) ||
    block.querySelector('input[name*="dateOfBirth"]');
  const dobUnknownToggle =
    block.querySelector(`[name="dateOfBirthUnknown___${idx}"]`) ||
    block.querySelector(`[name="dateOfBirthUnknown_${idx}"]`);

  if (!dobInput || !dobUnknownToggle) return;

  const applyState = () => {
    const isUnknown = Boolean(dobUnknownToggle.checked);
    dobInput.required = !isUnknown;
    dobInput.disabled = isUnknown;
    if (isUnknown) {
      dobInput.value = '';
      dobInput.dataset.unknownDob = 'true';
    } else {
      delete dobInput.dataset.unknownDob;
    }
  };

  applyState();
  dobUnknownToggle.addEventListener('change', applyState);
}

// Modify the addStudentForm function to include proper indexing
function addStudentForm() {
  const container = document.getElementById("studentFormsContainer");
  const template = document.getElementById("studentFormTemplate").innerHTML;
  const currentIndex = studentIndex;
  const html = template.replace(/__INDEX__/g, currentIndex);

  const div = document.createElement("div");
  div.className = "student-form";
  div.setAttribute("data-index", currentIndex);
  div.innerHTML = html;
  container.appendChild(div);

  // Rest of your existing addStudentForm logic
  bindEnrollmentToggle(currentIndex);
  bindSchoolYearTerms(currentIndex);

  const classSelect =
    div.querySelector(`select[name="classId___${currentIndex}"]`) ||
    div.querySelector(`select[name="classId_${currentIndex}"]`) ||
    div.querySelector('select[name^="classId_"]');
  if (classSelect) {
    classSelect.addEventListener("change", () => {
      loadSubjectsForClass(currentIndex, classSelect.value);
      scheduleSaveDraft();
    });
  }

  studentIndex++;
  renumberStudentCards();
  scheduleSaveDraft();

  bindDobUnknownToggle(div);
  setupStudentIdInput(div);
  refreshStudentIdPageConflicts();
}    
      function bindEnrollmentToggle(index) {
        const current = document.querySelector(`input[name="enrollmentType_${index}"][value="current"]`);
        const future = document.querySelector(`input[name="enrollmentType_${index}"][value="future"]`);
        const section = document.querySelector(`#futureEnrollmentSection-${index}`);
        if (current && future && section) {
          const applyState = () => {
            const showFuture = !!future.checked;
            section.classList.toggle('is-visible', showFuture);
            section.style.display = showFuture ? 'grid' : 'none';
            const yearSel = section.querySelector('select[id^="schoolYear-"]');
            const termSel = section.querySelector('select[id^="term-"]');
            if (yearSel) yearSel.required = showFuture;
            if (termSel) termSel.required = showFuture;
          };
          current.addEventListener("change", applyState);
          future.addEventListener("change", applyState);
          applyState();
        }
      }

      // ── Workflow meta + per-card numbering ───────────────────────
      function renumberStudentCards() {
        const blocks = Array.from(document.querySelectorAll('#studentFormsContainer .student-form'));
        const grid = document.getElementById('studentFormsContainer');
        if (grid) {
          grid.classList.toggle('single-form', blocks.length === 1);
          grid.classList.toggle('is-empty', blocks.length === 0);
        }
        blocks.forEach((block, idx) => {
          const label = block.querySelector('.student-form-number');
          if (label) label.textContent = `Student ${idx + 1}`;
        });
        const countEl = document.getElementById('formsCount');
        const pluralEl = document.getElementById('formsCountPlural');
        if (countEl) countEl.textContent = String(blocks.length);
        if (pluralEl) pluralEl.textContent = blocks.length === 1 ? '' : 's';
      }

      // Live subject-count badge inside collapsible header
      function updateSubjectCountBadge(index) {
        const badge = document.getElementById(`subjectCountBadge-${index}`);
        const container = document.getElementById(`subjectsContainer-${index}`);
        if (!badge || !container) return;
        const checks = container.querySelectorAll(`input[name="subjects_${index}[]"]:checked`);
        const n = checks.length;
        if (n > 0) {
          badge.textContent = `${n} selected`;
          badge.style.display = '';
        } else {
          badge.style.display = 'none';
        }
      }

      document.addEventListener('change', (e) => {
        const target = e.target;
        if (target && target.matches && target.matches('input[type="checkbox"][name^="subjects_"]')) {
          const m = target.name.match(/^subjects_(\d+)\[\]$/);
          if (m) updateSubjectCountBadge(m[1]);
        }
      }, true);

      function getStudentAddressInputForBlock(block) {
        if (!block) return null;
        const index = block.getAttribute("data-index");
        return (
          block.querySelector(`input[name="studentAddress___${index}"]`) ||
          block.querySelector(`input[name="studentAddress_${index}"]`) ||
          block.querySelector('input[name^="studentAddress_"]') ||
          null
        );
      }

      function bindGuardianAddressSync(guardianRow, block) {
        if (!guardianRow || !block) return;

        const syncToggle = guardianRow.querySelector('.guardian-address-sync-toggle');
        const guardianAddressInput = guardianRow.querySelector('input[name^="guardianAddress_"]');
        const studentAddressInput = getStudentAddressInputForBlock(block);

        if (!syncToggle || !guardianAddressInput || !studentAddressInput) return;

        const syncAddressFromStudent = () => {
          if (syncToggle.checked) {
            guardianAddressInput.value = studentAddressInput.value || '';
          }
        };

        syncAddressFromStudent();
        syncToggle.addEventListener('change', syncAddressFromStudent);
        studentAddressInput.addEventListener('input', syncAddressFromStudent);
      }
    
      function addGuardian(button, mode = null) {
        const block = button.closest(".student-form");
        const index = block.getAttribute("data-index");
        const container = block.querySelector(".guardians-container");
        const count = container.children.length;
        
        // If mode not provided, get it from the block's data attribute
        if (!mode) {
          mode = block.getAttribute("data-guardian-mode") || "new";
        }
        
        let html = '';
        
        if (mode === 'existing') {
          // Show only search for existing guardian
          html = `
            <div class="guardian-row">
              <div class="form-field-group">
                <label class="form-label" style="color: #01535b; font-weight: 600;">
                  🔍 Search Existing Guardian
                </label>
                <div class="search-wrapper">
                  <input type="text" class="form-input guardian-search"
                    placeholder="Type guardian name, phone, or email (min 2 letters)..." 
                    autocomplete="off" 
                    style="border: 2px solid #cbd5e0;" />
                  <div class="guardian-suggestions"></div>
                </div>
                <div class="guardian-selected-badge"></div>

                <!-- This is what actually tells backend "use existing guardian" -->
                <input type="hidden" name="guardianProfileId_${index}_${count}" value="" />
              </div>

              <hr style="margin: 16px 0; border: none; border-top: 1px solid #e0e0e0;">

              <div class="form-field-group">
                <label class="form-label">Guardian ${count + 1} First Name (Read-only)</label>
                <input type="text" class="form-input" name="guardianFirstName_${index}_${count}" 
                  placeholder="Auto-filled from search" readonly style="background: #f5f5f5;" />
              </div>

              <div class="form-field-group">
                <label class="form-label">Last Name (Read-only)</label>
                <input type="text" class="form-input" name="guardianLastName_${index}_${count}" readonly style="background: #f5f5f5;" />
              </div>

              <div class="form-field-group">
                <label class="form-label">Phone (Read-only)</label>
                <input type="text" class="form-input" name="guardianPhone_${index}_${count}" readonly style="background: #f5f5f5;" />
              </div>

              <div class="form-field-group">
                <label class="form-label">Email (Read-only)</label>
                <input type="email" class="form-input" name="guardianEmail_${index}_${count}" readonly style="background: #f5f5f5;" />
              </div>

              <button type="button" class="remove-guardian" data-onclick="common-addStudent.11" 
                style="background: #ef4444; color: white; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; margin-top: 10px;">
                Remove Guardian
              </button>
            </div>
          `;
        } else {
          // Show full form for new guardian
          html = `
            <div class="guardian-row">
              <input type="hidden" name="guardianProfileId_${index}_${count}" value="" />
              
              <div class="form-field-group">
                <label class="form-label">Guardian ${count + 1} First Name</label>
                <input type="text" class="form-input" name="guardianFirstName_${index}_${count}" 
                  placeholder="Enter guardian first name" required />
              </div>

              <div class="form-field-group">
                <label class="form-label">Last Name</label>
                <input type="text" class="form-input" name="guardianLastName_${index}_${count}" required />
              </div>

              <div class="form-field-group">
                <label class="form-label">Phone</label>
                <div class="phone-combo" data-default-iso2="US" style="display:flex;gap:6px;">
                  <select class="form-input phone-dial-select" style="max-width:150px;flex:0 0 auto;"></select>
                  <input type="text" class="form-input phone-local-input" name="guardianPhone_${index}_${count}" placeholder="(555) 123-4567" style="flex:1;" />
                </div>
              </div>

              <div class="form-field-group">
                <label class="form-label">Email</label>
                <input type="email" class="form-input" name="guardianEmail_${index}_${count}" />
              </div>

              <div class="form-field-group">
                <label class="form-label">Address</label>
                <input type="text" class="form-input" name="guardianAddress_${index}_${count}" />
                <label class="form-helper" style="margin-top: 6px; margin-bottom: 0; display: flex; align-items: center; gap: 6px;">
                  <input type="checkbox" class="guardian-address-sync-toggle" checked>
                  Use student address
                </label>
              </div>

              <div class="form-field-group">
                <label class="form-label">Hometown</label>
                <input type="text" class="form-input" name="guardianHometown_${index}_${count}" />
              </div>

              <div class="form-field-group">
                <label class="form-label">Guardian Photo (optional)</label>
                <input type="file" class="form-input" name="guardianImage_${index}_${count}" />
              </div>

              <div class="guardian-meta" style="margin-top: 6px; font-size: 0.9rem; color: #64748b;">
                💡 Parent Portal setup uses email invitation. Guardian creates their own password from the invite link.
              </div>

              <button type="button" class="remove-guardian" data-onclick="common-addStudent.11" 
                style="background: #ef4444; color: white; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; margin-top: 10px;">
                Remove Guardian
              </button>
            </div>
          `;
        }
        
        const wrapper = document.createElement("div");
        wrapper.innerHTML = html;
        const guardianRow = wrapper.querySelector(".guardian-row");
        container.appendChild(guardianRow);
        if (window.initPhoneCountryCombos) window.initPhoneCountryCombos(guardianRow);

        // Bind autocomplete only for existing guardian mode
        if (mode === 'existing') {
          bindGuardianAutocomplete(guardianRow);
        } else {
          bindGuardianAddressSync(guardianRow, block);
        }

        scheduleSaveDraft();
      }
      
      function setGuardianMode(button, mode) {
        const block = button.closest(".student-form");
        if (!block) {
          console.warn('[AddStudent] setGuardianMode called without student-form block');
          return;
        }
        const checkSection = block.querySelector(".guardian-check-section");
        const addBtn = block.querySelector(".guardian-add-btn");
        if (!checkSection || !addBtn) {
          console.warn('[AddStudent] Missing guardian check/add elements', { mode, hasCheckSection: !!checkSection, hasAddBtn: !!addBtn });
          return;
        }
        
        // Store mode in the block
        block.setAttribute("data-guardian-mode", mode);
        
        // Hide the check section
        checkSection.style.display = "none";
        
        // Show add button
        addBtn.style.display = "block";
        
        // Add first guardian automatically
        addGuardian(addBtn, mode);
        scheduleSaveDraft();
      }
      
      async function removeGuardian(button) {
        const guardianRow = button.closest(".guardian-row");
        if (!guardianRow) return;
        const container = guardianRow.parentElement;
        const block = button.closest(".student-form");
        
        if (await window.appConfirm('Remove this guardian?')) {
          guardianRow.remove();
          
          // If no more guardians, show the check section again
          if (container.children.length === 0) {
            const checkSection = block.querySelector(".guardian-check-section");
            const addBtn = block.querySelector(".guardian-add-btn");
            checkSection.style.display = "block";
            addBtn.style.display = "none";
            block.removeAttribute("data-guardian-mode");
          }
          scheduleSaveDraft();
        }
      }
    
      document.addEventListener("DOMContentLoaded", async () => {
        const addStudentButton = document.getElementById("addStudentBtn");
        if (addStudentButton) {
          addStudentButton.addEventListener("click", addStudentForm);
        } else {
          console.warn('[AddStudent] addStudentBtn not found during DOMContentLoaded');
        }

        // Autosave on user edits
        document.addEventListener('input', scheduleSaveDraft, true);
        document.addEventListener('change', scheduleSaveDraft, true);

        if (hasSaveSuccessMessage) {
          // Clear the saved draft so old data never comes back
          try { localStorage.removeItem(LOCAL_DRAFT_KEY); } catch (e) {}
          // Start with a clean blank form
          addStudentForm();
          // Opened in a drawer (the dashboard's Add student): tell it a student was saved.
          try { if (window.parent && window.parent !== window) window.parent.postMessage({ managiraDrawerSaved: true }, window.location.origin); } catch (e) {}
        } else {
          const restored = await restoreDraftFromLocalStorage();
          if (!restored) {
            addStudentForm();
          }
        }
      });

      // Bulk Import Functions
      function openBulkImportModal() {
        const modal = document.getElementById('bulkImportModal');
        if (!modal) {
          console.warn('[AddStudent] bulkImportModal not found');
          return;
        }
        modal.classList.add('show');
      }

      function closeBulkImportModal() {
        const modal = document.getElementById('bulkImportModal');
        const fileInput = document.getElementById('bulkFileInput');
        const progress = document.getElementById('parsingProgress');
        if (modal) modal.classList.remove('show');
        if (modal) modal.classList.remove('is-result');
        const resultBox = document.getElementById('impResult');
        if (resultBox) resultBox.hidden = true;
        clearImportError();
        if (fileInput) fileInput.value = '';
        if (progress) progress.classList.remove('show');
      }

      let importInFlight = false;

      function clearImportError() {
        const box = document.getElementById('impError');
        if (box) { box.hidden = true; box.textContent = ''; }
      }

      function showImportError(message) {
        const box = document.getElementById('impError');
        const progress = document.getElementById('parsingProgress');
        if (progress) progress.classList.remove('show');
        hideImportBusyOverlay();
        const modal = document.getElementById('bulkImportModal');
        if (modal && !modal.classList.contains('show')) modal.classList.add('show');
        if (!box) { alert(message); return; }
        box.textContent = message;
        box.hidden = false;
      }

      function fillImportList(listId, items, total) {
        const box = document.getElementById(listId);
        if (!box) return;
        const list = box.querySelector('ul');
        list.textContent = '';
        items.forEach((text) => { const li = document.createElement('li'); li.textContent = text; list.appendChild(li); });
        if (total > items.length) { const li = document.createElement('li'); li.className = 'imp-more'; li.textContent = `+${total - items.length} more`; list.appendChild(li); }
        box.querySelector('summary b').textContent = String(total);
        box.hidden = total === 0;
        box.open = false;
      }

      // After an import: a one-line summary, the matched columns, and what was
      // left out or looks wrong. Everything from the file goes in as text.
      function showImportResult(info) {
        const w = info.warnings || {};
        const matched = Array.isArray(w.customMatched) ? w.customMatched : [];
        const ignored = Array.isArray(w.unmatchedColumns) ? w.unmatchedColumns : [];
        const issues = Array.isArray(w.customIssues) ? w.customIssues : [];
        const issueTotal = Number(w.customIssuesTotal || issues.length);
        const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
        const parts = [plural(info.added, 'student', 'students')];
        parts.push(`${plural(matched.length, 'custom column', 'custom columns')} matched`);
        const advancedMatched = Array.isArray(w.advancedMatched) ? w.advancedMatched : [];
        if (advancedMatched.length) parts.push(`${plural(advancedMatched.length, 'advanced column', 'advanced columns')} matched`);
        if (ignored.length) parts.push(`${plural(ignored.length, 'column', 'columns')} ignored`);
        if (issueTotal) parts.push(`${plural(issueTotal, 'cell', 'cells')} to check`);
        if (w.skippedRows) parts.push(`${plural(w.skippedRows, 'row', 'rows')} skipped`);
        if (info.skippedDuplicates) parts.push(`${plural(info.skippedDuplicates, 'duplicate', 'duplicates')} skipped`);
        document.getElementById('impSummary').textContent = parts.join(' \u00b7 ');
        const chips = document.getElementById('impChips');
        chips.textContent = '';
        matched.forEach((m) => { const c = document.createElement('span'); c.className = 'imp-chip'; c.textContent = m.label; chips.appendChild(c); });
        advancedMatched.forEach((m) => { const c = document.createElement('span'); c.className = 'imp-chip'; c.textContent = m.label; chips.appendChild(c); });
        fillImportList('impIgnored', ignored.slice(0, 40), ignored.length);
        fillImportList('impCheck', issues.slice(0, 40).map((i) => [i.name || `#${i.n}`, i.label, i.raw ? `"${i.raw}"` : '', i.reason].filter(Boolean).join(' \u00b7 ')), issueTotal);
        const modal = document.getElementById('bulkImportModal');
        document.getElementById('impResult').hidden = false;
        modal.classList.add('is-result', 'show');
      }

      // The school's own fields: fill them, mark the unclear ones, and mark
      // required inputs that are still empty.
      function fillImportedCustomFields(card, idx, studentData) {
        const custom = studentData.custom || {};
        Object.keys(custom).forEach((id) => {
          const el = card.querySelector(`[name="cf${id}_${idx}"], [name="cf${id}___${idx}"]`);
          if (!el) return;
          const value = String(custom[id]);
          if (el.tagName === 'SELECT' && !Array.from(el.options).some((o) => o.value === value)) {
            const extra = document.createElement('option');
            extra.value = value; extra.textContent = value;
            el.appendChild(extra);
          }
          el.value = value;
        });
        (studentData.customIssues || []).forEach((issue) => {
          const el = card.querySelector(`[name="cf${issue.fieldId}_${idx}"], [name="cf${issue.fieldId}___${idx}"]`);
          if (!el) return;
          el.classList.add('import-flag');
          el.title = issue.reason + (issue.raw ? `: ${issue.raw}` : '');
        });
        card.querySelectorAll('[required]').forEach((el) => {
          if (!el.name || el.type === 'hidden' || el.type === 'file' || el.disabled) return;
          if (!String(el.value || '').trim()) el.classList.add('import-missing');
        });
      }

      ['input', 'change'].forEach((evt) => document.addEventListener(evt, (e) => {
        const t = e.target;
        if (t && t.classList && (t.classList.contains('import-missing') || t.classList.contains('import-flag'))) {
          if (String(t.value || '').trim()) t.classList.remove('import-missing');
          if (t.classList.contains('import-flag')) { t.classList.remove('import-flag'); t.removeAttribute('title'); }
        }
      }));

      // A required box inside a folded form must open, or the browser can't show it.
      document.addEventListener('invalid', (e) => {
        const block = e.target && e.target.closest ? e.target.closest('.student-form.is-collapsed') : null;
        if (block) setStudentFormCollapsed(block, false);
      }, true);

      function handleFileSelect(event) {
        const file = event.target.files[0];
        if (file) {
          uploadAndParseFile(file);
        }
      }

      function handleFileDrop(event) {
        event.preventDefault();
        event.stopPropagation();
        document.getElementById('uploadArea').classList.remove('dragover');
        
        const file = event.dataTransfer.files[0];
        if (file) {
          uploadAndParseFile(file);
        }
      }

      function handleDragOver(event) {
        event.preventDefault();
        event.stopPropagation();
        document.getElementById('uploadArea').classList.add('dragover');
      }

      function handleDragLeave(event) {
        event.preventDefault();
        event.stopPropagation();
        document.getElementById('uploadArea').classList.remove('dragover');
      }

      function normalizeSignaturePart(value) {
        return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
      }

      function getIndexedFieldValue(block, idx, baseName) {
        const triple = block.querySelector(`[name="${baseName}___${idx}"]`);
        if (triple) return String(triple.value || '').trim();
        const single = block.querySelector(`[name="${baseName}_${idx}"]`);
        if (single) return String(single.value || '').trim();
        return '';
      }

      function isIndexedCheckboxChecked(block, idx, baseName) {
        const triple = block.querySelector(`[name="${baseName}___${idx}"]`);
        if (triple && triple.type === 'checkbox') return Boolean(triple.checked);
        const single = block.querySelector(`[name="${baseName}_${idx}"]`);
        if (single && single.type === 'checkbox') return Boolean(single.checked);
        return false;
      }

      function getExistingFormSignatures() {
        const signatures = new Set();
        const blocks = document.querySelectorAll('#studentFormsContainer .student-form');

        blocks.forEach((block) => {
          const idx = block.getAttribute('data-index');
          const firstName = getIndexedFieldValue(block, idx, 'firstName');
          const lastName = getIndexedFieldValue(block, idx, 'lastName');
          const dateOfBirth = getIndexedFieldValue(block, idx, 'dateOfBirth');
          const dateOfBirthUnknown = isIndexedCheckboxChecked(block, idx, 'dateOfBirthUnknown');
          const gender = getIndexedFieldValue(block, idx, 'gender');
          const hometown = getIndexedFieldValue(block, idx, 'hometown');

          const classSelect =
            block.querySelector(`[name="classId___${idx}"]`) ||
            block.querySelector(`[name="classId_${idx}"]`) ||
            block.querySelector('select[name^="classId_"]');

          const className = classSelect && classSelect.selectedOptions && classSelect.selectedOptions.length
            ? classSelect.selectedOptions[0].textContent
            : '';

          if (!firstName || !lastName || (!dateOfBirth && !dateOfBirthUnknown)) return;

          const signature = [firstName, lastName, (dateOfBirth || (dateOfBirthUnknown ? 'n/k' : '')), gender, hometown, className]
            .map(normalizeSignaturePart)
            .join('|');
          signatures.add(signature);
        });

        return signatures;
      }

      function getImportedStudentSignature(studentData) {
        return [
          studentData.firstName,
          studentData.lastName,
          studentData.dateOfBirth || (studentData.dateOfBirthUnknown ? 'n/k' : ''),
          studentData.gender,
          studentData.hometown,
          studentData.class,
        ].map(normalizeSignaturePart).join('|');
      }

      function isEmptyStudentFormBlock(block) {
        if (!block) return false;
        const idx = block.getAttribute('data-index');
        if (idx === null || idx === undefined) return false;

        const getVal = (baseName) => {
          const triple = block.querySelector(`[name="${baseName}___${idx}"]`);
          if (triple) return String(triple.value || '').trim();
          const single = block.querySelector(`[name="${baseName}_${idx}"]`);
          if (single) return String(single.value || '').trim();
          return '';
        };

        const firstName = getVal('firstName');
        const lastName = getVal('lastName');
        const dateOfBirth = getVal('dateOfBirth');
        const dateOfBirthUnknown = isIndexedCheckboxChecked(block, idx, 'dateOfBirthUnknown');
        const gender = getVal('gender');
        const classId = getVal('classId');

        const guardianContainer = block.querySelector('.guardians-container');
        const guardianCount = guardianContainer ? guardianContainer.children.length : 0;

        return !firstName && !lastName && !dateOfBirth && !gender && !classId && guardianCount === 0;
      }

      function findReusableEmptyStudentFormBlock() {
        const blocks = Array.from(document.querySelectorAll('#studentFormsContainer .student-form'));
        return blocks.find((block) => isEmptyStudentFormBlock(block)) || null;
      }

      function findReusableEmptyStudentFormBlocks() {
        const blocks = Array.from(document.querySelectorAll('#studentFormsContainer .student-form'));
        return blocks.filter((block) => isEmptyStudentFormBlock(block));
      }

      function setStudentFormCollapsed(block, collapsed) {
        if (!block) return;
        block.classList.toggle('is-collapsed', !!collapsed);
        const indicator = block.querySelector('.collapse-indicator');
        if (indicator) {
          indicator.style.display = collapsed ? 'inline-block' : 'none';
        }
      }

      function collapseAllFormsExceptLast() {
        const blocks = Array.from(document.querySelectorAll('#studentFormsContainer .student-form'));
        if (!blocks.length) return;
        blocks.forEach((block, idx) => {
          const isLast = idx === blocks.length - 1;
          setStudentFormCollapsed(block, !isLast);
        });
      }

      async function uploadAndParseFile(file) {
        // Validate file type
        const validExtensions = ['.xlsx', '.xls', '.csv', '.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png'];
        const fileExtension = file.name.lastIndexOf('.') < 0 ? '' : file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
        
        clearImportError();
        if (importInFlight) return;
        if (!validExtensions.includes(fileExtension)) {
          showImportError('Unsupported file. Use Excel, CSV, Word, PDF or an image.');
          return;
        }
        if (!file.size) {
          showImportError('The file is empty.');
          return;
        }
        if (file.size > 10 * 1024 * 1024) {
          showImportError('The file is too large. The limit is 10 MB.');
          return;
        }
        importInFlight = true;

        // Show progress
        document.getElementById('parsingProgress').classList.add('show');
        setImportProgressText('Parsing file...');
        showImportBusyOverlay('Parsing file...');

        const formData = new FormData();
        formData.append('bulkFile', file);

        try {
          const response = await fetch('/common/parse-bulk-students', {
            method: 'POST',
            body: formData
          });

          const result = await response.json().catch(() => ({ success: false, error: 'The file could not be read.' }));

          if (result.success) {
            setImportProgressText(`Found ${result.students.length} students! Generating forms...`);
            
            // Show warnings if any
            if (result.warnings) {
              let warningMessage = '';
              if (result.warnings.missingClasses && result.warnings.missingClasses.length > 0) {
                warningMessage += `⚠️ The following classes were not found in the database:\n${result.warnings.missingClasses.join(', ')}\n\n`;
              }
              if (result.warnings.missingSubjects && result.warnings.missingSubjects.length > 0) {
                warningMessage += `⚠️ The following subjects were not found in the database:\n${result.warnings.missingSubjects.join(', ')}\n\n`;
              }
              if (warningMessage) {
                warningMessage += 'Please add these to your system or adjust the data manually.';
                alert(warningMessage);
              }
            }
            
            // Keep existing forms and append only non-duplicate imported rows
            const existingSignatures = getExistingFormSignatures();
            const seenSignatures = new Set(existingSignatures);
            const studentsToAdd = [];
            let skippedDuplicates = 0;

            result.students.forEach((studentData) => {
              const signature = getImportedStudentSignature(studentData);
              if (seenSignatures.has(signature)) {
                skippedDuplicates++;
                return;
              }
              seenSignatures.add(signature);
              studentsToAdd.push(studentData);
            });

            if (studentsToAdd.length === 0) {
              document.getElementById('parsingProgress').classList.remove('show');
              hideImportBusyOverlay();
              showImportError(`No new students were added. ${skippedDuplicates} already on this page.`);
              return;
            }

            const reusableEmptyBlocks = findReusableEmptyStudentFormBlocks();

            const progressText = document.getElementById('progressText');
            const parsingProgress = document.getElementById('parsingProgress');
            const usePerformanceMode = studentsToAdd.length > PERFORMANCE_MODE_THRESHOLD;

            if (usePerformanceMode && parsingProgress) {
              parsingProgress.classList.add('show');
            } else {
              closeBulkImportModal();
            }

            // Fast batched rendering with adaptive tuning for large imports
            isBulkRenderInProgress = true;
            if (progressText) {
              setImportProgressText(
                usePerformanceMode
                  ? `Large import performance mode: generating ${studentsToAdd.length} form(s)...`
                  : `Generating ${studentsToAdd.length} form(s)...`
              );
            }

            const batchSize = usePerformanceMode ? PERFORMANCE_IMPORT_BATCH_SIZE : DEFAULT_IMPORT_BATCH_SIZE;
            try {
              for (let index = 0; index < studentsToAdd.length; index++) {
                const targetBlock = index < reusableEmptyBlocks.length ? reusableEmptyBlocks[index] : null;
                addStudentFormWithData(studentsToAdd[index], targetBlock);

                const isBatchBoundary = (index + 1) % batchSize === 0;
                const isLast = index === studentsToAdd.length - 1;

                if (isBatchBoundary || isLast) {
                  if (progressText) {
                    setImportProgressText(`Generated ${index + 1} of ${studentsToAdd.length} forms...`);
                  }
                  await yieldToBrowser();
                }
              }

              // Ensure subjects are preselected for every generated form.
              await flushBulkSubjectPrefills();
            } finally {
              isBulkRenderInProgress = false;
            }

            if (usePerformanceMode) {
              closeBulkImportModal();
            } else {
              closeBulkImportModal();
            }
            hideImportBusyOverlay();
            scheduleSaveDraft();
            if (result.warnings && Number(result.warnings.customFieldCount) > 0) {
              showImportResult({ added: studentsToAdd.length, skippedDuplicates, warnings: result.warnings });
            } else {
              const skipNote = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate record(s) skipped)` : '';
              alert(`Successfully added ${studentsToAdd.length} student(s) to existing forms${skipNote}. Please review and submit.`);
            }
          } else {
            showImportError(String(result.error || 'The file could not be read.').replace(/^Failed to parse file:\s*/, ''));
          }
        } catch (error) {
          console.error('Upload error:', error);
          showImportError('Upload failed. Check your connection and try again.');
        } finally {
          importInFlight = false;
        }
      }

      function addStudentFormWithData(studentData, preferredBlock = null) {
        // IMPORTANT: bulk-import must create the exact same DOM structure as manual addStudentForm().
        // Subjects + guardian logic depend on:
        // - a `.student-form` wrapper with `data-index`
        // - `__INDEX__` placeholders replaced (ids like subjectsContainer-0)
        // - existing event bindings in addStudentForm()

        const reusableBlock = (preferredBlock && isEmptyStudentFormBlock(preferredBlock))
          ? preferredBlock
          : findReusableEmptyStudentFormBlock();
        if (!reusableBlock) {
          addStudentForm();
        }

        const container = document.getElementById("studentFormsContainer");
        const block = reusableBlock || (container ? container.lastElementChild : null);
        if (!block || !block.classList || !block.classList.contains('student-form')) {
          return;
        }

        setStudentFormCollapsed(block, false);

        const currentIndex = Number(block.getAttribute('data-index'));
        const cardElement = block;

        if (!studentData) {
          return;
        }
        
        // Personal Information
        if (studentData.firstName) {
          const selector = `input[name="firstName___${currentIndex}"]`;
          const firstNameInput = cardElement.querySelector(selector);
          if (firstNameInput) {
            firstNameInput.value = studentData.firstName;
          } else {
            // Try without specific index
            const altInput = cardElement.querySelector('input[name*="firstName"]');
            if (altInput) {
              altInput.value = studentData.firstName;
            }
          }
        }
        
        if (studentData.lastName) {
          const lastNameInput = cardElement.querySelector(`input[name="lastName___${currentIndex}"]`);
          if (lastNameInput) {
            lastNameInput.value = studentData.lastName;
          } else {
            const altInput = cardElement.querySelector('input[name*="lastName"]');
            if (altInput) {
              altInput.value = studentData.lastName;
            }
          }
        }
        
        const dobInput =
          cardElement.querySelector(`input[name="dateOfBirth___${currentIndex}"]`) ||
          cardElement.querySelector('input[name*="dateOfBirth"]');
        const dobUnknownToggle =
          cardElement.querySelector(`input[name="dateOfBirthUnknown___${currentIndex}"]`) ||
          cardElement.querySelector('input[name*="dateOfBirthUnknown"]');
        const isDobUnknown = Boolean(studentData.dateOfBirthUnknown) || !String(studentData.dateOfBirth || '').trim();
        if (dobUnknownToggle) {
          dobUnknownToggle.checked = isDobUnknown;
        }
        if (dobInput) {
          dobInput.value = isDobUnknown ? '' : String(studentData.dateOfBirth || '').trim();
        }
        bindDobUnknownToggle(cardElement);
        
        if (studentData.gender) {
          const genderSelect = cardElement.querySelector(`select[name="gender___${currentIndex}"]`);
          if (genderSelect) {
            genderSelect.value = studentData.gender;
          } else {
            const altSelect = cardElement.querySelector('select[name*="gender"]');
            if (altSelect) {
              altSelect.value = studentData.gender;
            }
          }
        }
        
        const hometownInput =
          cardElement.querySelector(`input[name="hometown___${currentIndex}"]`) ||
          cardElement.querySelector('input[name*="hometown"]');
        const hometownValue = (studentData.hometown || '').trim();
        if (hometownInput) {
          // Always source hometown from hometown field only; never infer from address.
          hometownInput.value = hometownValue;
        }

        const studentAddressInput =
          cardElement.querySelector(`input[name="studentAddress___${currentIndex}"]`) ||
          cardElement.querySelector('input[name*="studentAddress"]');
        const studentAddressValue =
          (studentData.studentAddress || studentData.address || '').trim();
        if (studentAddressInput) {
          studentAddressInput.value = studentAddressValue;
        }

        if (studentData.studentEmail) {
          const studentEmailInput = cardElement.querySelector(`input[name="studentEmail___${currentIndex}"]`);
          if (studentEmailInput) {
            studentEmailInput.value = studentData.studentEmail;
          } else {
            const altInput = cardElement.querySelector('input[name*="studentEmail"]');
            if (altInput) {
              altInput.value = studentData.studentEmail;
            }
          }
        }
        
        // Class selection (find closest match)
        if (studentData.class) {
          const classSelect = cardElement.querySelector(`select[name="classId___${currentIndex}"]`) || 
                             cardElement.querySelector('select[name*="classId"]');
          if (classSelect) {
            // Try to find exact or partial match
            const options = Array.from(classSelect.options);
            const match = options.find(opt => 
              opt.textContent.toLowerCase().trim().includes(studentData.class.toLowerCase().trim()) ||
              studentData.class.toLowerCase().trim().includes(opt.textContent.toLowerCase().trim())
            );
            if (match) {
              classSelect.value = match.value;
              // Auto-load and preselect subjects (also makes the subjects container render)
              const preSubjects = studentData.subjects
                ? studentData.subjects.split(',').map(s => s.trim()).filter(Boolean)
                : [];
              queueBulkSubjectPrefill(currentIndex, classSelect.value, preSubjects);
            } else {
            }
          } else {
          }
        }
        
        // Graduation Year Group selection
        if (studentData.graduationYear) {
          const graduationSelect = cardElement.querySelector(`select[name="graduationYearGroupId___${currentIndex}"]`) ||
                                  cardElement.querySelector('select[name*="graduationYearGroupId"]');
          if (graduationSelect) {
            // Try to find exact or partial match
            const options = Array.from(graduationSelect.options);
            const match = options.find(opt => 
              opt.textContent.trim() === studentData.graduationYear.toString() ||
              opt.textContent.includes(studentData.graduationYear.toString())
            );
            if (match) {
              graduationSelect.value = match.value;
            } else {
            }
          } else {
          }
        }
        
        fillImportedCustomFields(cardElement, currentIndex, studentData);

        // Advanced enrolment (bus route and stop, portal invitation) from the file's extra columns.
        if (studentData.advanced && window.ManagiraAdvanced) window.ManagiraAdvanced.fill(cardElement, studentData.advanced);

        // Handle Guardian Information
        if (studentData.guardian) {
          const guardian = studentData.guardian;
          
          if (guardian.existing && guardian.guardianId) {
            const existingBtn = cardElement.querySelector(".guardian-check-section button[onclick*=\"'existing'\"]")
              || cardElement.querySelector('button[onclick*="setGuardianMode"][onclick*="existing"]');
            if (!existingBtn) {
              return;
            }

            // Use the actual function so state is consistent (manual editing keeps working)
            setGuardianMode(existingBtn, 'existing');

            // Fill the created guardian row
            const guardianContainer = cardElement.querySelector('.guardians-container');
            const matchData = guardian.matchedData || {};
            if (guardianContainer) {
              const hiddenId = guardianContainer.querySelector(`input[name="guardianProfileId_${currentIndex}_0"]`) || guardianContainer.querySelector('input[name^="guardianProfileId_"]');
              if (hiddenId && guardian.guardianId) hiddenId.value = guardian.guardianId;

              const firstInput = guardianContainer.querySelector(`input[name="guardianFirstName_${currentIndex}_0"]`) || guardianContainer.querySelector('input[name^="guardianFirstName_"]');
              const lastInput = guardianContainer.querySelector(`input[name="guardianLastName_${currentIndex}_0"]`) || guardianContainer.querySelector('input[name^="guardianLastName_"]');
              const phoneInput = guardianContainer.querySelector(`input[name="guardianPhone_${currentIndex}_0"]`) || guardianContainer.querySelector('input[name^="guardianPhone_"]');
              const emailInput = guardianContainer.querySelector(`input[name="guardianEmail_${currentIndex}_0"]`) || guardianContainer.querySelector('input[name^="guardianEmail_"]');

              if (firstInput) firstInput.value = matchData.first_name || guardian.firstName || '';
              if (lastInput) lastInput.value = matchData.last_name || guardian.lastName || '';
              if (phoneInput) phoneInput.value = matchData.phone || guardian.phone || '';
              if (emailInput) emailInput.value = matchData.email || guardian.email || '';

              // Kick off autocomplete suggestions so user can still adjust if needed
              const searchInput = guardianContainer.querySelector('.guardian-search');
              if (searchInput) {
                const searchTerm = guardian.email || guardian.phone || `${guardian.firstName} ${guardian.lastName}`;
                searchInput.value = searchTerm;
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }
          } else if (guardian.firstName || guardian.lastName || guardian.email || guardian.phone) {
            // New guardian - click "No, Add New" and fill form
            const newBtn = cardElement.querySelector(".guardian-check-section button[onclick*=\"'new'\"]")
              || cardElement.querySelector('button[onclick*="setGuardianMode"][onclick*="new"]');
            if (!newBtn) {
              return;
            }

            setGuardianMode(newBtn, 'new');
            const guardianContainer = cardElement.querySelector('.guardians-container');
            if (!guardianContainer) return;

            const firstNameInput = guardianContainer.querySelector(`input[name="guardianFirstName_${currentIndex}_0"]`);
            const lastNameInput = guardianContainer.querySelector(`input[name="guardianLastName_${currentIndex}_0"]`);
            const phoneInput = guardianContainer.querySelector(`input[name="guardianPhone_${currentIndex}_0"]`);
            const emailInput = guardianContainer.querySelector(`input[name="guardianEmail_${currentIndex}_0"]`);
            const addressInput = guardianContainer.querySelector(`input[name="guardianAddress_${currentIndex}_0"]`);
            const hometownInput = guardianContainer.querySelector(`input[name="guardianHometown_${currentIndex}_0"]`);

            if (firstNameInput && guardian.firstName) firstNameInput.value = guardian.firstName;
            if (lastNameInput && guardian.lastName) lastNameInput.value = guardian.lastName;
            if (phoneInput && guardian.phone) phoneInput.value = guardian.phone;
            if (emailInput && guardian.email) emailInput.value = guardian.email;
            if (addressInput && guardian.address) addressInput.value = guardian.address;
            if (hometownInput && guardian.hometown) hometownInput.value = guardian.hometown;
          }
        }
      }

      function getStudentImportTemplateHeaders() {
        return [
          'Student ID',
          'Enrollment Type',
          'School Year',
          'Term',
          'First Name',
          'Last Name',
          'Date of Birth',
          'Gender',
          'Hometown',
          'Student Address',
          'Student Email',
          'Class',
          'Graduation Year Group',
          'Subjects',
          'Student Photo',
          'Guardian 1 First Name',
          'Guardian 1 Last Name',
          'Guardian 1 Phone',
          'Guardian 1 Email',
          'Guardian 1 Address',
          'Guardian 1 Hometown',
          'Guardian Photo (optional)'
        ];
      }

      function getStudentImportTemplateSections() {
        return {
          current: [
            [
              'MIS001',
              'Current Term',
              '',
              '',
              'Ama',
              'Mensah',
              '2010-05-15',
              'Female',
              'Salt Lake City',
              '1746 W 400 N, Salt Lake City, UT',
              'ama.mensah@studentmail.com',
              'Jss 1',
              'Graduation Class of 2027 Group',
              'Mathematics,English,Science',
              '',
              'Kwame',
              'Mensah',
              '0241234567',
              'kwame.mensah@example.com',
              'Rose Park, Salt Lake City',
              'Salt Lake City',
              ''
            ]
          ],
          future: [
            [
              'MIS002',
              'Future Term',
              '2026/2027',
              'Term 1',
              'Kofi',
              'Owusu',
              '2011-08-22',
              'Male',
              'West Valley City',
              '3500 S Redwood Rd, West Valley City, UT',
              'kofi.owusu@studentmail.com',
              'Jss 2',
              'Graduation Class of 2028 Group',
              'English,Computing,Social Studies',
              '',
              'Efua',
              'Owusu',
              '0209876543',
              'efua.owusu@example.com',
              'Taylorsville, UT',
              'Salt Lake City',
              ''
            ]
          ]
        };
      }

      function csvEscape(value) {
        const raw = String(value == null ? '' : value);
        if (/[,"\n]/.test(raw)) {
          return '"' + raw.replace(/"/g, '""') + '"';
        }
        return raw;
      }

      function downloadBlob(filename, content, type) {
        const blob = new Blob([content], { type });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
      }

      function downloadCsvTemplate() {
        const headers = getStudentImportTemplateHeaders();
        const sections = getStudentImportTemplateSections();
        const csvLines = [
          'IMPORTANT: REMOVE EXAMPLE ROWS BEFORE IMPORT',
          '',
          'Current Term Tab (Section)',
          headers.map(csvEscape).join(','),
          ...sections.current.map((row) => row.map(csvEscape).join(',')),
          '',
          'Future Term Tab (Section)',
          headers.map(csvEscape).join(','),
          ...sections.future.map((row) => row.map(csvEscape).join(','))
        ];
        downloadBlob('managira student import template.csv', csvLines.join('\n'), 'text/csv;charset=utf-8');
      }

      function excelXmlEscape(value) {
        return String(value == null ? '' : value)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&apos;');
      }

      function buildExcelRow(values, styleId) {
        const styleAttr = styleId ? ` ss:StyleID="${styleId}"` : '';
        const cells = values
          .map((value) => `<Cell${styleAttr}><Data ss:Type="String">${excelXmlEscape(value)}</Data></Cell>`)
          .join('');
        return `<Row>${cells}</Row>`;
      }

      function buildExcelWorksheet(name, headers, rows) {
        const warningRow = buildExcelRow(['REMOVE EXAMPLE ROWS BEFORE IMPORT'], 'Warn');
        const emptyRow = '<Row><Cell><Data ss:Type="String"></Data></Cell></Row>';
        const headerRow = buildExcelRow(headers, 'Header');
        const dataRows = rows.map((row) => buildExcelRow(row, '')).join('');
        return `<Worksheet ss:Name="${excelXmlEscape(name)}"><Table>${warningRow}${emptyRow}${headerRow}${dataRows}</Table></Worksheet>`;
      }

      function downloadExcelTemplate() {
        const headers = getStudentImportTemplateHeaders();
        const sections = getStudentImportTemplateSections();
        const workbook = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:html="http://www.w3.org/TR/REC-html40">
 <Styles>
  <Style ss:ID="Header"><Font ss:Bold="1"/></Style>
  <Style ss:ID="Warn"><Font ss:Bold="1" ss:Color="#FF0000"/></Style>
 </Styles>
 ${buildExcelWorksheet('Current', headers, sections.current)}
 ${buildExcelWorksheet('Future', headers, sections.future)}
</Workbook>`;
        downloadBlob('managira student import template.xls', workbook, 'application/vnd.ms-excel;charset=utf-8');
      }

      function downloadWordTemplate() {
        const headers = getStudentImportTemplateHeaders();
        const sections = getStudentImportTemplateSections();
        const studentHeaders = headers.slice(0, 15);
        const guardianHeaders = headers.slice(15);
        const mapRowsByRange = (rows, start, end) => rows.map((row) => row.slice(start, end));

        function renderWordTable(tableHeaders, tableRows) {
          const headerCells = tableHeaders
            .map((h) => `<th style="border:1px solid #d1d5db;padding:6px;background:#f8fafc;text-align:left;font-size:10px;word-break:break-word;">${escapeHtml(h)}</th>`)
            .join('');
          const bodyRows = tableRows
            .map((row) => `<tr>${row.map((v) => `<td style="border:1px solid #e5e7eb;padding:6px;font-size:10px;word-break:break-word;">${escapeHtml(v)}</td>`).join('')}</tr>`)
            .join('');
          return `<table style="border-collapse:collapse;width:100%;table-layout:fixed;font-size:10px;margin:0 0 14px;">
    <thead><tr>${headerCells}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>`;
        }

        const currentStudentRows = mapRowsByRange(sections.current, 0, 15);
        const currentGuardianRows = mapRowsByRange(sections.current, 15);
        const futureStudentRows = mapRowsByRange(sections.future, 0, 15);
        const futureGuardianRows = mapRowsByRange(sections.future, 15);

        // Advanced enrolment columns this school has (Bus Route, Bus Stop, Student Portal Invite): named in the notes.
        let advancedColumns = [];
        try { advancedColumns = (JSON.parse((document.getElementById('advancedPageData') || {}).textContent || '{}').importColumns) || []; } catch (_) { advancedColumns = []; }
        const advancedNote = advancedColumns.length
          ? `<p style="margin:0 0 14px;"><strong>Optional columns:</strong> ${advancedColumns.map(escapeHtml).join(', ')}. Add them as extra student columns to set a student up on a bus route or invite them to the student portal right away. Use a route and stop exactly as named in Transportation; Student Portal Invite is Yes or No.</p>`
          : '';

        const docHtml = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Student Import Template</title>
<style>
  @page {
    size: A4 landscape;
    margin: 0.35in;
  }
</style>
</head>
<body style="font-family:Arial,sans-serif;color:#0f172a;">
  <h2 style="margin:0 0 8px;">Managira Student Import Template</h2>
  <p style="margin:0 0 14px;">Use this template to prepare student data for import on Add student.</p>
  <p style="margin:0 0 14px;color:#dc2626;font-weight:700;">REMOVE EXAMPLE ROWS BEFORE IMPORT.</p>
  <p style="margin:0 0 14px;"><strong>Notes:</strong> Enrollment Type can be Current Term or Future Term. Gender can be Male or Female. Subjects can be comma-separated.</p>
  ${advancedNote}
  <h3 style="margin:0 0 8px;">Current Tab (Section)</h3>
  <p style="margin:0 0 6px;font-weight:700;font-size:11px;">Current - Student Columns</p>
  ${renderWordTable(studentHeaders, currentStudentRows)}
  <p style="margin:0 0 6px;font-weight:700;font-size:11px;">Current - Guardian Columns</p>
  ${renderWordTable(guardianHeaders, currentGuardianRows)}
  <h3 style="margin:0 0 8px;">Future Tab (Section)</h3>
  <p style="margin:0 0 6px;font-weight:700;font-size:11px;">Future - Student Columns</p>
  ${renderWordTable(studentHeaders, futureStudentRows)}
  <p style="margin:0 0 6px;font-weight:700;font-size:11px;">Future - Guardian Columns</p>
  ${renderWordTable(guardianHeaders, futureGuardianRows)}
</body></html>`;

        downloadBlob('managira student import template.doc', docHtml, 'application/msword;charset=utf-8');
      }

      function downloadTemplate() {
        downloadCsvTemplate();
      }
    