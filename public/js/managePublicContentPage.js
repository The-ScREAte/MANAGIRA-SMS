        // Deleting a photo or article is a POST (never a GET), after a confirm. Bound once.
        if (!window.__mgPostDeleteBound) {
          window.__mgPostDeleteBound = true;
          document.addEventListener("click", async function (event) {
            const link = event.target.closest && event.target.closest("a[data-post-delete]");
            if (!link) return;
            event.preventDefault();
            event.stopPropagation();
            if (!await window.appConfirm(link.getAttribute("data-post-delete"))) return;
            const form = document.createElement("form");
            form.method = "post";
            form.action = link.getAttribute("href");
            form.setAttribute("data-no-spa", "");
            form.hidden = true;
            document.body.appendChild(form);
            form.submit();
          }, true);
        }
        document.addEventListener("DOMContentLoaded", function () {
          const dialog = document.getElementById("websiteSettingsDialog");
          const openButton = document.getElementById("openWebsiteSettings");
          const form = document.getElementById("websiteDestinationForm");
          const urlInput = document.getElementById("externalWebsiteUrl");
          const errorMessage = document.getElementById("websiteSettingsError");
          const saveButton = document.getElementById("saveWebsiteSettings");
          if (!dialog || !openButton || !form || !urlInput || !errorMessage || !saveButton) return;

          openButton.addEventListener("click", function () {
            errorMessage.textContent = "";
            dialog.showModal();
            urlInput.focus();
          });
          document.getElementById("closeWebsiteSettings").addEventListener("click", function () {
            dialog.close();
          });
          dialog.addEventListener("click", function (event) {
            if (event.target === dialog) dialog.close();
          });

          async function saveWebsiteDestination(destination) {
            errorMessage.textContent = "";
            saveButton.disabled = true;
            const resetButton = document.getElementById("useManagiraWebsite");
            if (resetButton) resetButton.disabled = true;
            const body = new URLSearchParams({
              websiteDestination: destination,
              externalWebsiteUrl: destination === "external" ? urlInput.value : "",
            });

            try {
              const response = await fetch(form.action, {
                method: "POST",
                headers: {
                  "Accept": "application/json",
                  "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                  "X-Requested-With": "XMLHttpRequest",
                },
                body: body.toString(),
                credentials: "same-origin",
              });
              const contentType = response.headers.get("content-type") || "";
              if (!contentType.toLowerCase().includes("application/json")) {
                throw new Error(response.redirected
                  ? "Your session may have expired. Please sign in and try again."
                  : "We couldn't save the website address. Please try again.");
              }
              const result = await response.json();
              if (!response.ok || !result.success) {
                throw new Error(result.error || "We couldn't save the website address. Please try again.");
              }
              window.location.reload();
            } catch (error) {
              errorMessage.textContent = error.message || "We couldn't save the website address. Please try again.";
              saveButton.disabled = false;
              if (resetButton) resetButton.disabled = false;
            }
          }

          form.addEventListener("submit", function (event) {
            event.preventDefault();
            if (!urlInput.reportValidity()) return;
            saveWebsiteDestination("external");
          });

          const resetButton = document.getElementById("useManagiraWebsite");
          if (resetButton) {
            resetButton.addEventListener("click", function () {
              saveWebsiteDestination("managira");
            });
          }
        });

        document.addEventListener("DOMContentLoaded", function () {
        const toggleButton = document.getElementById("toggle-upload-content-form");
        const uploadContentForm = document.getElementById("uploadContentForm");
        const closeButton = document.getElementById("closeUploadForm");

        function hideForm() {
            uploadContentForm.style.display = "none";
          toggleButton.innerHTML = "<i class='fa-regular fa-square-plus'></i>Upload Image";
        }

        function ensureSectionExpanded() {
          const section = toggleButton.closest('.content-container');
          if (!section || !section.classList.contains('is-collapsed')) return;
          section.classList.remove('is-collapsed');
          const collapseBtn = section.querySelector('.section-collapse-toggle');
          if (collapseBtn) {
            collapseBtn.textContent = 'Collapse';
            collapseBtn.setAttribute('aria-expanded', 'true');
          }
        }

        function showForm() {
            ensureSectionExpanded();
            uploadContentForm.style.display = "block";
            toggleButton.innerHTML = "<i class='fa-solid fa-ban'></i>Cancel Upload";
        }

        toggleButton.addEventListener("click", function () {
            if (uploadContentForm.style.display === "none" || uploadContentForm.style.display === "") {
                showForm();
            } else {
                hideForm();
            }
        });

        closeButton.addEventListener("click", function () {
            hideForm();
        });
        });

        document.addEventListener("DOMContentLoaded", function () {
        const toggleButton = document.getElementById("toggle-upload-text-form");
        const uploadTextForm = document.getElementById("uploadTextForm");
        const closeButton = document.getElementById("closeUploadTextForm");

        function hideTextForm() {
            uploadTextForm.style.display = "none";
          toggleButton.innerHTML = "<i class='fa-regular fa-square-plus'></i>Add Article";
        }

        function ensureSectionExpanded() {
          const section = toggleButton.closest('.content-container');
          if (!section || !section.classList.contains('is-collapsed')) return;
          section.classList.remove('is-collapsed');
          const collapseBtn = section.querySelector('.section-collapse-toggle');
          if (collapseBtn) {
            collapseBtn.textContent = 'Collapse';
            collapseBtn.setAttribute('aria-expanded', 'true');
          }
        }

        function showTextForm() {
            ensureSectionExpanded();
            uploadTextForm.style.display = "block";
            toggleButton.innerHTML = "<i class='fa-solid fa-ban'></i>Cancel Upload";
        }

        toggleButton.addEventListener("click", function () {
            if (uploadTextForm.style.display === "none" || uploadTextForm.style.display === "") {
                showTextForm();
            } else {
                hideTextForm();
            }
        });

        closeButton.addEventListener("click", function () {
            hideTextForm();
        });
        });


        document.addEventListener('DOMContentLoaded', function() {
        const contentTypeSelect = document.getElementById('contentType');
        const fileUploadContainer = document.getElementById('fileUploadContainer');
        const addMoreFilesBtn = document.getElementById('addMoreFilesBtn');

        contentTypeSelect.addEventListener('change', function () {
            fileUploadContainer.innerHTML = '';
            const isSlideShow = contentTypeSelect.value === 'slideshow';
            const isSiteImage = contentTypeSelect.value === 'siteImage';

            // Show "Add More Images" button for both slideshow and site image
            addMoreFilesBtn.style.display = (isSlideShow || isSiteImage) ? 'inline-block' : 'none';

            if (!isSlideShow && !isSiteImage) {
              return;
            }

            // Add initial fields
            addFileUploadField();
        });

        addMoreFilesBtn.addEventListener('click', addFileUploadField);

        function addFileUploadField() {
            const fieldHTML = `
                <div class="file-upload-field">
                    <label>Choose File:</label>
              <input type="file" name="slideshowImages" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm">
                    <button type="button" class="removeFileBtn" data-onclick="account-managePublicContent.1">Remove</button>
                    <label>Caption:</label>
              <input type="text" name="fileTexts" placeholder="Caption (optional)">
                </div>`;
            fileUploadContainer.insertAdjacentHTML('beforeend', fieldHTML);
        }

        window.removeFileField = function (button) {
          const row = button.closest('.file-upload-field');
          if (row) row.remove();
        };
        
        const contentUploadForm = document.getElementById('contentUploadForm');
        if (contentUploadForm) {
          contentUploadForm.addEventListener('submit', function(e) {
            const fileInputs = fileUploadContainer.querySelectorAll('input[type="file"]');
            const hasAtLeastOneFile = Array.from(fileInputs).some((input) => input.files && input.files.length > 0);
            if (!hasAtLeastOneFile) {
              e.preventDefault();
              alert('Please choose at least one photo or video to upload.');
              return;
            }
            const tooBig = Array.from(fileInputs).some((input) => input.files && input.files[0] && input.files[0].size > 300 * 1024 * 1024);
            if (tooBig) { e.preventDefault(); alert('Each file can be up to 300 MB.'); return; }
            const hasVideo = Array.from(fileInputs).some((input) => input.files && input.files[0] && /^video\//.test(input.files[0].type));
            const submit = document.getElementById('contentUploadSubmit');
            if (submit) { submit.disabled = true; submit.textContent = hasVideo ? 'Uploading and optimizing video… this can take a minute' : 'Uploading…'; }
          });
          // The files go up in the activity tray: if they are refused, the button is ready to try again.
          const submitLabel = (document.getElementById('contentUploadSubmit') || {}).textContent;
          contentUploadForm.addEventListener('managira:bg-upload', function (event) {
            const submit = document.getElementById('contentUploadSubmit');
            if (!submit || !event.detail) return;
            if (event.detail.phase === 'started') { submit.textContent = 'Uploading in the background…'; }
            if (event.detail.phase === 'failed') { submit.disabled = false; submit.textContent = submitLabel || 'Upload'; }
          });
        }
        });

        function toggleForm() {
            const forms = document.getElementById('createForms');
            const button = document.getElementById('toggle-create-event-announcement');
            if (forms.style.display === 'none' || forms.style.display === '') {
                forms.style.display = 'block'; // Show the forms
                button.innerText = 'Cancel Creation';
            } else {
                forms.style.display = 'none'; // Hide the forms
                button.innerText = 'Create New Event & Announcement';
            }
        }

        document.addEventListener("DOMContentLoaded", function () {
            // Toggle Create Event Form
            const toggleEventFormButton = document.getElementById("toggle-create-event-form");
            const createEventForm = document.getElementById("createEventForm");
            const closeEventButton = document.getElementById("closeCreateEventForm");

            if (!toggleEventFormButton || !createEventForm || !closeEventButton) {
              return;
            }

            function hideEventForm() {
                createEventForm.style.display = "none";
                toggleEventFormButton.innerHTML = "<i class='fa-regular fa-square-plus'></i>Create";
            }

            function showEventForm() {
                createEventForm.style.display = "block";
                toggleEventFormButton.innerHTML = "<i class='fa-solid fa-ban'></i>Cancel";
            }

            toggleEventFormButton.addEventListener("click", function () {
                if (createEventForm.style.display === "none" || createEventForm.style.display === "") {
                    showEventForm();
                } else {
                    hideEventForm();
                }
            });

            closeEventButton.addEventListener("click", function () {
                hideEventForm();
            });

            // Toggle Create Announcement Form
            const toggleAnnouncementFormButton = document.getElementById("toggle-create-announcement-form");
            const createAnnouncementForm = document.getElementById("createAnnouncementForm");
            const closeAnnouncementButton = document.getElementById("closeCreateAnnouncementForm");

            if (!toggleAnnouncementFormButton || !createAnnouncementForm || !closeAnnouncementButton) {
              return;
            }

            function hideAnnouncementForm() {
                createAnnouncementForm.style.display = "none";
                toggleAnnouncementFormButton.innerHTML = "<i class='fa-regular fa-square-plus'></i>Create";
            }

            function showAnnouncementForm() {
                createAnnouncementForm.style.display = "block";
                toggleAnnouncementFormButton.innerHTML = "<i class='fa-solid fa-ban'></i>Cancel";
            }

            toggleAnnouncementFormButton.addEventListener("click", function () {
                if (createAnnouncementForm.style.display === "none" || createAnnouncementForm.style.display === "") {
                    showAnnouncementForm();
                } else {
                    hideAnnouncementForm();
                }
            });

            closeAnnouncementButton.addEventListener("click", function () {
                hideAnnouncementForm();
            });
        });


        // Dynamic Theme Preview - Update button colors when theme is selected
        document.addEventListener('DOMContentLoaded', function() {
            const themeRadios = document.querySelectorAll('.theme-radio');
            const themeColorMap = {
                'classic': { primary: '#01535b', hover: '#014a51' },
                'modern': { primary: '#2563eb', hover: '#1d4ed8' },
                'green': { primary: '#2d5f4f', hover: '#245043' },
                'minimal': { primary: '#7c3aed', hover: '#6d28d9' },
                'indigo': { primary: '#4338ca', hover: '#312e81' },
                'rose': { primary: '#8b2635', hover: '#7a212e' },
                'amber': { primary: '#d97706', hover: '#b45309' },
              'yellow': { primary: '#eab308', hover: '#ca8a04' },
                'slate': { primary: '#334155', hover: '#1e293b' }
            };

            themeRadios.forEach(radio => {
                radio.addEventListener('change', function() {
                    const selectedTheme = this.value;
                    const colors = themeColorMap[selectedTheme];
                    
                    if (colors) {
                      // Update core page variables
                      document.documentElement.style.setProperty('--primary', colors.primary);
                      document.documentElement.style.setProperty('--primary-hover', colors.hover);
                      document.documentElement.style.setProperty('--primary-light', `${colors.primary}1a`);

                        // Update CSS variables for immediate preview
                        document.documentElement.style.setProperty('--org-primary-color', colors.primary);
                        document.documentElement.style.setProperty('--org-primary-hover', colors.hover);
                        
                        // Also update button-related variables that reference org colors
                        document.documentElement.style.setProperty('--btn-primary-bg', colors.primary);
                        document.documentElement.style.setProperty('--btn-primary-bg-hover', colors.hover);
                        document.documentElement.style.setProperty('--btn-secondary-bg-hover', colors.primary);
                        document.documentElement.style.setProperty('--btn-secondary-border', colors.primary);
                        document.documentElement.style.setProperty('--btn-secondary-text', colors.primary);
                        document.documentElement.style.setProperty('--link-color', colors.primary);
                        document.documentElement.style.setProperty('--link-hover-color', colors.hover);
                        document.documentElement.style.setProperty('--accent-bg', colors.primary);
                        
                        console.log('Theme changed to:', selectedTheme, 'Colors:', colors);
                    }
                });
            });
        });


        const simpleQuillToolbar = [
          ['bold', 'italic', 'underline'],
          [{ 'list': 'ordered' }, { 'list': 'bullet' }],
          ['link', 'clean']
        ];

        const articleEditors = [];

        function syncEditorValue(editor, textarea) {
          if (!editor || !textarea) return { html: '', plain: '' };
          const html = editor.root.innerHTML;
          const plain = editor.getText().trim();
          textarea.value = html;
          return { html, plain };
        }

        function syncArticleEditorsForForm(form) {
          const formEditors = articleEditors.filter((item) => item.form === form);
          if (formEditors.length === 0) return { hasEditor: false, valid: true };

          let isValid = true;
          formEditors.forEach(({ editor, textarea }) => {
            const { plain } = syncEditorValue(editor, textarea);
            if (!plain) {
              isValid = false;
            }
          });

          return { hasEditor: true, valid: isValid };
        }

        // Initialize rich Text Editor (Add Article)
        const createArticleForm = document.querySelector('form[action="/account/addTextSection"]');
        const paragraphTextarea = document.getElementById('paragraph');
        const addArticleEditor = document.getElementById('rich-text-editor');

        if (addArticleEditor && paragraphTextarea && createArticleForm) {
          if (typeof Quill === 'undefined') {
            console.error('Quill editor is not available on manage public content page.');
          } else {
          const quill = new Quill(addArticleEditor, {
            theme: 'snow',
            placeholder: 'Write article here...',
            modules: {
              toolbar: simpleQuillToolbar
            }
          });

          articleEditors.push({ form: createArticleForm, editor: quill, textarea: paragraphTextarea });

          quill.on('text-change', function() {
            syncEditorValue(quill, paragraphTextarea);
          });
          }
        }

        // Initialize Quill for each article update form only
        document.querySelectorAll('form[action="/account/updateText"].text-content-form').forEach(form => {
          const editorDiv = form.querySelector('.rich-text-editor');
          const textarea = form.querySelector('textarea[name="paragraph"]');
          if (!editorDiv || !textarea) return;
          if (typeof Quill === 'undefined') return;

          const quillEditor = new Quill(editorDiv, {
            theme: 'snow',
            placeholder: 'Write article here...',
            modules: {
              toolbar: simpleQuillToolbar
            }
          });

          quillEditor.root.innerHTML = textarea.value;
          articleEditors.push({ form, editor: quillEditor, textarea });

          quillEditor.on('text-change', function() {
            syncEditorValue(quillEditor, textarea);
          });
        });

        // Collapsible content/theme sections (mobile defaults collapsed)
        document.addEventListener('DOMContentLoaded', function () {
            const containers = document.querySelectorAll('.manage-public-container .content-container, .manage-public-container .theme-panel');
            // Panels that were open before a save reloaded the page.
            let reopenPanels = [];
            try {
              reopenPanels = JSON.parse(sessionStorage.getItem('mpcOpenPanels') || '[]');
              sessionStorage.removeItem('mpcOpenPanels');
            } catch (_) {}

            containers.forEach((container) => {
              const toggleBtn = container.querySelector('.section-collapse-toggle');
              if (!toggleBtn) return;
              const collapsedClass = container.classList.contains('theme-panel') ? 'is-collapsed' : 'is-collapsed';

              const setCollapsed = (collapsed) => {
                container.classList.toggle(collapsedClass, collapsed);
                toggleBtn.textContent = collapsed ? 'Expand' : 'Collapse';
                toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
              };

              setCollapsed(!reopenPanels.includes(container.id));

              toggleBtn.addEventListener('click', function () {
                const collapsed = container.classList.contains('is-collapsed');
                setCollapsed(!collapsed);
              });
              // A collapsed panel opens when its row is clicked anywhere.
              const header = toggleBtn.closest('.images-header, .texts-header, .theme-panel-header');
              if (header) {
                header.addEventListener('click', function (event) {
                  if (!container.classList.contains('is-collapsed')) return;
                  if (event.target.closest('button, a, input, label, select')) return;
                  setCollapsed(false);
                });
              }
            });
        });

          // Async interactions for this page only (no full-page reload)
          document.addEventListener('DOMContentLoaded', function () {
            const pageRoot = document.querySelector('.manage-public-container');
            if (!pageRoot) return;

            const lightbox = document.getElementById('imageLightbox');
            const lightboxImg = document.getElementById('imageLightboxImg');
            const lightboxClose = document.getElementById('imageLightboxClose');

            function openLightbox(source) {
              if (!lightbox || !lightboxImg || !source) return;
              lightboxImg.src = source;
              lightbox.classList.add('show');
              lightbox.setAttribute('aria-hidden', 'false');
              document.body.style.overflow = 'hidden';
            }

            function closeLightbox() {
              if (!lightbox || !lightboxImg) return;
              lightbox.classList.remove('show');
              lightbox.setAttribute('aria-hidden', 'true');
              lightboxImg.removeAttribute('src');
              document.body.style.overflow = '';
            }

            pageRoot.querySelectorAll('.image-content-form img').forEach((previewImage) => {
              previewImage.classList.add('image-preview-trigger');
              previewImage.setAttribute('role', 'button');
              previewImage.setAttribute('tabindex', '0');
              previewImage.setAttribute('aria-label', 'Tap to preview full image');
            });

            pageRoot.addEventListener('click', function (event) {
              const tappedImage = event.target.closest('.image-content-form img');
              if (!tappedImage) return;
              openLightbox(tappedImage.currentSrc || tappedImage.src);
            });

            pageRoot.addEventListener('keydown', function (event) {
              const focusedImage = event.target.closest('.image-content-form img.image-preview-trigger');
              if (!focusedImage) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              openLightbox(focusedImage.currentSrc || focusedImage.src);
            });

            if (lightboxClose) {
              lightboxClose.addEventListener('click', closeLightbox);
            }

            if (lightbox) {
              lightbox.addEventListener('click', function (event) {
                if (event.target === lightbox) {
                  closeLightbox();
                }
              });
            }

            document.addEventListener('keydown', function (event) {
              if (event.key === 'Escape') {
                closeLightbox();
              }
            });

            const statusEl = document.createElement('div');
            statusEl.className = 'inline-status';
            document.body.appendChild(statusEl);

            function closeActionMenus(exceptRow) {
              pageRoot.querySelectorAll('.form-action-row').forEach((row) => {
                if (exceptRow && row === exceptRow) return;
                const toggle = row.querySelector('.action-menu-toggle');
                const link = row.querySelector('.delete-link.delete-inline');
                if (toggle) toggle.setAttribute('aria-expanded', 'false');
                if (link) link.hidden = true;
              });
            }

            pageRoot.addEventListener('click', function (event) {
              const toggle = event.target.closest('.action-menu-toggle');
              if (toggle) {
                event.preventDefault();
                event.stopPropagation();
                const row = toggle.closest('.form-action-row');
                const link = row ? row.querySelector('.delete-link.delete-inline') : null;
                if (!row || !link) return;
                const willOpen = link.hidden;
                closeActionMenus(row);
                link.hidden = !willOpen;
                toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
                return;
              }

              if (!event.target.closest('.form-action-row')) {
                closeActionMenus();
              }
            });

            document.addEventListener('keydown', function (event) {
              if (event.key === 'Escape') {
                closeActionMenus();
              }
            });

            function showStatus(message, type) {
              statusEl.textContent = message;
              statusEl.className = `inline-status ${type} show`;
              setTimeout(() => {
                statusEl.classList.remove('show');
              }, 1800);
            }

            function setElementLoading(element, loading) {
              if (!element) return;
              if (loading) {
                if (!element.dataset.originalHtml) {
                  element.dataset.originalHtml = element.innerHTML;
                }
                if (!element.dataset.originalWidth) {
                  const width = element.getBoundingClientRect().width;
                  element.dataset.originalWidth = String(Math.ceil(width));
                  element.style.minWidth = `${Math.ceil(width)}px`;
                }
                element.classList.add('inline-action-loading');
                if ('disabled' in element) element.disabled = true;
              } else {
                element.classList.remove('inline-action-loading');
                if ('disabled' in element) element.disabled = false;
                if (element.dataset.originalHtml) {
                  element.innerHTML = element.dataset.originalHtml;
                }
                element.style.removeProperty('min-width');
              }
            }

            async function sendFormAsync(form, submitter) {
              const method = (form.getAttribute('method') || 'POST').toUpperCase();
              const encType = (form.getAttribute('enctype') || '').toLowerCase();
              const isMultipart = encType.includes('multipart/form-data');
              let body;
              const headers = {
                'X-Requested-With': 'XMLHttpRequest'
              };

              if (isMultipart) {
                body = new FormData(form);
              } else {
                body = new URLSearchParams(new FormData(form));
                headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
              }

              const response = await fetch(form.action, {
                method,
                body,
                credentials: 'same-origin',
                headers
              });

              if (!response.ok) {
                throw new Error(`Request failed (${response.status})`);
              }

              if (submitter && submitter.classList.contains('delete-link')) {
                const card = submitter.closest('.image-content-form, .text-content-form');
                if (card) card.remove();
              }

              return response;
            }

            try {
              const savedY = Number(sessionStorage.getItem('mpcScrollY'));
              sessionStorage.removeItem('mpcScrollY');
              if (savedY > 0) window.scrollTo(0, savedY);
            } catch (_) {}

            pageRoot.addEventListener('submit', async function (event) {
              const form = event.target;
              if (!(form instanceof HTMLFormElement)) return;

              const activeEl = document.activeElement;
              const isImplicitInputSubmit =
                !event.submitter &&
                activeEl instanceof HTMLElement &&
                activeEl.form === form &&
                activeEl.matches('input[type="text"], input[type="email"], input[type="number"], input[type="date"], input[type="time"], input[type="datetime-local"], input[type="search"], input[type="tel"], input[type="url"]');

              if (isImplicitInputSubmit) {
                event.preventDefault();
                return;
              }

              event.preventDefault();

              if (form.matches('form[action="/account/addTextSection"], form[action="/account/updateText"]')) {
                const { hasEditor, valid } = syncArticleEditorsForForm(form);
                if (hasEditor && !valid) {
                  showStatus('Article content cannot be empty.', 'error');
                  return;
                }
              }

              const submitter = event.submitter || form.querySelector('button[type="submit"], input[type="submit"]');
              setElementLoading(submitter, true);

              try {
                const response = await sendFormAsync(form, submitter);
                // The server answers with the refreshed page; a flash error in
                // it means the save was refused (e.g. invalid input).
                const html = await response.text().catch(() => '');
                const errorFlash = new DOMParser().parseFromString(html, 'text/html')
                  .querySelector('.flash-message.error .flash-content, .flash-message.error');
                if (errorFlash && errorFlash.textContent.trim()) {
                  showStatus(errorFlash.textContent.replace('×', '').trim(), 'error');
                  return;
                }
                showStatus('Saved', 'success');
                // Show the updated content straight away, back at the same spot
                // with the same panels open.
                try {
                  sessionStorage.setItem('mpcScrollY', String(window.scrollY));
                  const openPanels = Array.from(document.querySelectorAll('.manage-public-container > .content-container[id], .manage-public-container > .theme-panel[id]'))
                    .filter((panel) => !panel.classList.contains('is-collapsed')).map((panel) => panel.id);
                  sessionStorage.setItem('mpcOpenPanels', JSON.stringify(openPanels));
                } catch (_) {}
                window.location.reload();
              } catch (error) {
                showStatus('Action failed. Try again.', 'error');
              } finally {
                setElementLoading(submitter, false);
              }
            }, true);

            pageRoot.addEventListener('keydown', function (event) {
              if (event.key !== 'Enter') return;
              const target = event.target;
              if (!(target instanceof HTMLInputElement)) return;
              if (target.type === 'submit' || target.type === 'button') return;

              const textLikeTypes = new Set(['text', 'email', 'number', 'date', 'time', 'datetime-local', 'search', 'tel', 'url']);
              if (!textLikeTypes.has(target.type)) return;

              event.preventDefault();
            });

            // Delete links use a native onclick confirm and navigate directly to the
            // server route, which deletes the full record (image + caption) from the
            // database and redirects back. No JS dependency required.
          });

          document.addEventListener('DOMContentLoaded', function () {
            const aboutForm = document.getElementById('aboutUsForm');
            if (!aboutForm) return;

            const lists = {
              emails: document.getElementById('emailsList'),
              phones: document.getElementById('phonesList')
            };

            function createDynamicRow(inputType, name, placeholder) {
              const row = document.createElement('div');
              row.className = 'dynamic-item-row';

              const input = document.createElement('input');
              input.type = inputType;
              input.name = name;
              input.placeholder = placeholder;
              input.className = 'form-field';
              input.required = true;

              const removeBtn = document.createElement('button');
              removeBtn.type = 'button';
              removeBtn.className = 'btn-secondary dynamic-remove-btn';
              removeBtn.textContent = 'Remove';

              row.appendChild(input);
              row.appendChild(removeBtn);
              return row;
            }

            function removeRow(button, listEl) {
              const row = button.closest('.dynamic-item-row');
              if (!row || !listEl) return;
              const rows = listEl.querySelectorAll('.dynamic-item-row');
              if (rows.length <= 1) {
                return;
              }
              row.remove();
            }

            const addEmailBtn = document.getElementById('addEmailBtn');
            const addPhoneBtn = document.getElementById('addPhoneBtn');

            if (addEmailBtn && lists.emails) {
              addEmailBtn.addEventListener('click', function () {
                lists.emails.appendChild(createDynamicRow('email', 'contactEmails', 'school@example.com'));
              });
            }

            if (addPhoneBtn && lists.phones) {
              addPhoneBtn.addEventListener('click', function () {
                lists.phones.appendChild(createDynamicRow('text', 'contactPhones', '+1 555 010 2030'));
              });
            }

            aboutForm.addEventListener('click', function (event) {
              const removeBtn = event.target.closest('.dynamic-remove-btn');
              if (!removeBtn) return;

              if (removeBtn.closest('#emailsList')) {
                removeRow(removeBtn, lists.emails);
              } else if (removeBtn.closest('#phonesList')) {
                removeRow(removeBtn, lists.phones);
              }
            });
          });
    