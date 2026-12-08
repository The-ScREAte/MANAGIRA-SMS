// Subject / course descriptions (feature subject_descriptions, utils/subjectDescriptions.js).
//   * A small (i) button beside a subject's name opens its description in the shared pop-up look. A page draws the button only
//     when the subject has a description:  <button class="si-btn" data-subject-info="ID" data-si-name="Maths" [data-si-door]>.
//     One delegated click handler serves every page (bind), so lists drawn later work without more code. The description is
//     fetched when the button is pressed (kept 60 seconds) from the person's own door: staff, guardian, student or public.
//   * The same file holds the small rich text editor (bold, italic, underline, heading, lists, links; no CDN) used to write a
//     description: edit(subjectId) for a saved subject and editLocal() for a subject still being made.
// Everything typed goes in with textContent; a description is drawn through an allow-list whatever the server sent.
(function () {
  'use strict';
  if (window.ManagiraSubjectInfo) return;

  var DOORS = { staff: '/subject-info/staff/', guardian: '/subject-info/guardian/', student: '/subject-info/student/', public: '/subject-info/public/' };
  var LIMIT = 5000;
  var cache = {};
  var stack = [];

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; }
  function chars(text) { return Array.from(String(text || '')).length; }

  var ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="M12 11v5.2"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/></svg>';
  var TOOLS = {
    bold: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/></svg>',
    italic: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5h8M6 19h8M14 5l-4 14"/></svg>',
    underline: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/></svg>',
    heading: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v14M18 5v14M6 12h12"/></svg>',
    ul: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
    ol: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v4M4 14h3l-3 3h3"/></svg>',
    link: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
  };

  // ---------- formatted text: only these tags are drawn, whatever arrived ----------
  var ALLOWED = { P: 'p', BR: 'br', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', UL: 'ul', OL: 'ol', LI: 'li', A: 'a', DIV: 'p', H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4' };
  function safeHref(value) { var v = String(value || '').trim(); return /^(https?:\/\/|mailto:)/i.test(v) ? v : ''; }
  function copyInto(source, target) {
    Array.prototype.forEach.call(source.childNodes, function (node) {
      if (node.nodeType === 3) { target.appendChild(document.createTextNode(node.nodeValue)); return; }
      if (node.nodeType !== 1) return;
      var tag = ALLOWED[node.tagName];
      if (!tag) {
        if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|TEMPLATE)$/.test(node.tagName)) return;
        copyInto(node, target);
        return;
      }
      var made = document.createElement(tag);
      if (tag === 'a') {
        var href = safeHref(node.getAttribute('href'));
        if (!href) { copyInto(node, target); return; }
        made.setAttribute('href', href); made.setAttribute('target', '_blank'); made.setAttribute('rel', 'noopener noreferrer');
      }
      if (tag !== 'br') copyInto(node, made);
      target.appendChild(made);
    });
  }
  function renderHtml(target, html) {
    target.textContent = '';
    copyInto(new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html').body, target);
    return target;
  }
  function cleanHtmlString(html) { var box = document.createElement('div'); renderHtml(box, html); return box.innerHTML; }

  // ---------- the editor ----------
  function makeEditor(initialHtml, labelledBy) {
    var wrap = el('div', 'si-editor');
    var bar = el('div', 'si-editor__bar');
    bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Formatting');
    var area = el('div', 'si-editor__area si-text');
    area.contentEditable = 'true'; area.setAttribute('role', 'textbox'); area.setAttribute('aria-multiline', 'true');
    if (labelledBy) area.setAttribute('aria-labelledby', labelledBy);
    renderHtml(area, initialHtml);
    var saved = null;
    function remember() { var s = window.getSelection(); if (s && s.rangeCount && area.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); }
    function restore() { area.focus(); if (!saved) return; var s = window.getSelection(); s.removeAllRanges(); s.addRange(saved); }
    var buttons = {};
    function markState() {
      ['bold', 'italic', 'underline'].forEach(function (n) { var on = false; try { on = document.queryCommandState(n); } catch (e) { on = false; } buttons[n].classList.toggle('is-on', on); });
    }
    function command(name, arg) {
      if (document.activeElement !== area) restore();
      try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* older browser */ }
      try { document.execCommand(name, false, arg || null); } catch (e) { /* not supported */ }
      remember(); markState();
    }
    function add(name, label, run) {
      var b = el('button', 'si-editor__btn'); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = TOOLS[name];
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', run); bar.appendChild(b); buttons[name] = b; return b;
    }
    add('bold', 'Bold', function () { command('bold'); });
    add('italic', 'Italic', function () { command('italic'); });
    add('underline', 'Underline', function () { command('underline'); });
    add('heading', 'Heading', function () {
      var block = ''; try { block = String(document.queryCommandValue('formatBlock') || '').toLowerCase(); } catch (e) { block = ''; }
      command('formatBlock', block === 'h3' ? 'p' : 'h3');
    });
    add('ul', 'Bulleted list', function () { command('insertUnorderedList'); });
    add('ol', 'Numbered list', function () { command('insertOrderedList'); });
    var linkRow = el('div', 'si-editor__link'); linkRow.hidden = true;
    var linkInput = el('input', 'si-input'); linkInput.type = 'url'; linkInput.placeholder = 'https://…'; linkInput.setAttribute('aria-label', 'Link address');
    var linkOk = el('button', 'si-mini', 'Add link'); linkOk.type = 'button';
    var linkNo = el('button', 'si-mini si-mini--quiet', 'Cancel'); linkNo.type = 'button';
    linkRow.appendChild(linkInput); linkRow.appendChild(linkOk); linkRow.appendChild(linkNo);
    add('link', 'Link', function () { remember(); linkRow.hidden = !linkRow.hidden; if (!linkRow.hidden) linkInput.focus(); });
    function addLink() {
      var v = linkInput.value.trim();
      if (v && !/^(https?:|mailto:)/i.test(v)) v = 'https://' + v;
      if (!safeHref(v)) { linkInput.focus(); linkInput.setCustomValidity('Use a web address'); linkInput.reportValidity(); linkInput.setCustomValidity(''); return; }
      restore(); document.execCommand('createLink', false, v); linkInput.value = ''; linkRow.hidden = true; remember();
    }
    linkOk.addEventListener('click', addLink);
    linkInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addLink(); }
      if (e.key === 'Escape') { e.stopPropagation(); linkRow.hidden = true; restore(); }
    });
    linkNo.addEventListener('click', function () { linkRow.hidden = true; restore(); });
    area.addEventListener('keyup', function () { remember(); markState(); });
    area.addEventListener('mouseup', function () { remember(); markState(); });
    area.addEventListener('blur', remember);
    area.addEventListener('paste', function (e) {
      e.preventDefault();
      var text = (e.clipboardData || window.clipboardData).getData('text/plain');
      if (text) document.execCommand('insertText', false, text);
    });
    area.addEventListener('drop', function (e) { e.preventDefault(); });
    wrap.appendChild(bar); wrap.appendChild(linkRow); wrap.appendChild(area);
    return {
      el: wrap, area: area,
      html: function () { return cleanHtmlString(area.innerHTML); },
      text: function () { return area.textContent.replace(/\s+/g, ' ').trim(); },
      focus: function () { area.focus(); },
    };
  }

  // ---------- pop-ups (the shared dlg look, starting under the app header) ----------
  function dialog(options) {
    var overlay = el('div', 'dlg-overlay si-overlay');
    var dlg = el('div', 'dlg dlg--' + (options.size || 'sm') + ' si-dlg');
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
    var titleId = 'siTitle' + Math.floor(Math.random() * 1e8);
    dlg.setAttribute('aria-labelledby', titleId);
    var head = el('div', 'dlg-head');
    var h = el('h3', 'si-title', options.title); h.id = titleId;
    var x = el('button', 'dlg-close', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
    head.appendChild(h); head.appendChild(x);
    var body = el('div', 'dlg-body si-body');
    var foot = el('div', 'dlg-foot');
    dlg.appendChild(head); dlg.appendChild(body); dlg.appendChild(foot); overlay.appendChild(dlg);
    var opener = document.activeElement;
    var self = { body: body, foot: foot, title: h, closed: false, canClose: options.canClose || null };
    function close(force) {
      if (self.closed) return;
      if (!force && self.canClose && !self.canClose()) return;
      self.closed = true;
      var at = stack.indexOf(self); if (at >= 0) stack.splice(at, 1);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (opener && opener.focus && document.contains(opener)) { try { opener.focus(); } catch (e) { /* gone */ } }
    }
    self.close = close;
    x.addEventListener('click', function () { close(); });
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay && options.outsideCloses !== false) close(); });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (stack[stack.length - 1] === self) { e.stopPropagation(); close(); } return; }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(dlg.querySelectorAll('a[href], button, input, [contenteditable="true"]'), function (n) { return !n.disabled && !n.hidden && n.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    var header = document.getElementById('top-header');
    overlay.style.top = header ? header.offsetHeight + 'px' : '0';
    document.body.appendChild(overlay);
    stack.push(self);
    (window.__spaCleanup = window.__spaCleanup || []).push(function () { close(true); });
    return self;
  }
  function button(label, cls, onClick) { var b = el('button', cls || '', label); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; }
  function toast(message) {
    var n = document.querySelector('.si-toast');
    if (!n) { n = el('div', 'si-toast'); n.setAttribute('role', 'status'); document.body.appendChild(n); }
    n.textContent = message; n.classList.add('is-on');
    clearTimeout(toast.t); toast.t = setTimeout(function () { n.classList.remove('is-on'); }, 3200);
  }
  function api(url, options) {
    var init = { credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (options && options.json) { init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(options.json); }
    return fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) { var e = new Error((d && d.message) || 'That didn’t work. Try again.'); e.status = r.status; throw e; }
        return d;
      });
    });
  }

  // ---------- reading a description ----------
  function show(data) {
    // From inside a workspace frame the pop-up opens in the window around it, so it starts under the app header.
    try {
      if (window.top && window.top !== window && window.top.ManagiraSubjectInfo && window.top.document.getElementById('top-header')) { window.top.ManagiraSubjectInfo.show(data); return; }
    } catch (e) { /* another origin: open here */ }
    var d = dialog({ title: data.name || 'About this subject', size: 'sm' });
    var text = el('div', 'si-text'); renderHtml(text, data.html); d.body.appendChild(text);
    d.foot.appendChild(button('Close', 'si-primary', function () { d.close(); }));
    if (data.canEdit && data.id) d.foot.insertBefore(button('Edit description', '', function () {
      d.close();
      edit(data.id, { onSaved: function () { cache = {}; } });
    }), d.foot.firstChild);
    var close = d.foot.lastChild; if (close && close.focus) close.focus();
  }
  function urlFor(btn) {
    var door = btn.getAttribute('data-si-door') || 'staff';
    var base = DOORS[door] || DOORS.staff;
    var url = base + encodeURIComponent(btn.getAttribute('data-subject-info'));
    var org = btn.getAttribute('data-si-org');
    if (door === 'public' && org) url += '?organizationId=' + encodeURIComponent(org);
    return { url: url, door: door };
  }
  function open(btn) {
    var target = urlFor(btn);
    var hit = cache[target.url];
    if (hit && Date.now() - hit.at < 60000) { show(hit.data); return; }
    btn.classList.add('is-busy'); btn.disabled = true; btn.setAttribute('aria-busy', 'true');
    api(target.url).then(function (d) {
      var data = { id: d.id, name: d.name, html: d.html, canEdit: d.canEdit };
      if (target.door !== 'staff') cache[target.url] = { at: Date.now(), data: data };
      show(data);
    }).catch(function (e) { toast(e.status === 404 ? 'There is no description for this subject.' : e.message); })
      .then(function () { btn.classList.remove('is-busy'); btn.disabled = false; btn.removeAttribute('aria-busy'); });
  }

  // ---------- writing a description ----------
  function editorDialog(options) {
    var d = dialog({ title: options.title, size: 'md', outsideCloses: false, canClose: function () { return !dirty() || window.confirm('Close without saving this description?'); } });
    var intro = el('p', 'si-hint', options.hint || 'Explain what this subject covers and what students need to take it. Families and students see this next to the subject.');
    var label = el('label', 'si-label', 'Description'); label.id = 'siLabel' + Math.floor(Math.random() * 1e8);
    var editor = makeEditor(options.html || '', label.id);
    var start = editor.html();
    var counter = el('div', 'si-count'); counter.setAttribute('aria-live', 'polite');
    var error = el('div', 'si-error'); error.hidden = true; error.setAttribute('role', 'alert');
    function dirty() { return editor.html() !== start; }
    function update() {
      var n = chars(editor.text());
      counter.textContent = n.toLocaleString('en-US') + ' of ' + LIMIT.toLocaleString('en-US') + ' characters';
      counter.classList.toggle('is-over', n > LIMIT);
    }
    editor.area.addEventListener('input', update); update();
    d.body.appendChild(intro); d.body.appendChild(label); d.body.appendChild(editor.el); d.body.appendChild(counter); d.body.appendChild(error);
    if (options.note) d.body.appendChild(el('p', 'si-hint si-hint--note', options.note));
    var save = button('Save description', 'si-primary');
    d.foot.appendChild(button('Cancel', '', function () { d.close(); }));
    d.foot.appendChild(save);
    function fail(message) { error.textContent = message; error.hidden = !message; }
    save.addEventListener('click', function () {
      fail('');
      if (chars(editor.text()) > LIMIT) { fail('A description can be up to ' + LIMIT.toLocaleString('en-US') + ' characters.'); return; }
      save.disabled = true; save.textContent = 'Saving…';
      Promise.resolve(options.onSave(editor.html())).then(function () { start = editor.html(); d.close(true); })
        .catch(function (e) { fail(e.message); save.disabled = false; save.textContent = 'Save description'; });
    });
    setTimeout(function () { editor.focus(); }, 30);
    return d;
  }
  // A saved subject: loads the text as it is now and saves it through the server.
  function edit(subjectId, options) {
    options = options || {};
    api('/subject-info/edit.json?subjectId=' + encodeURIComponent(subjectId)).then(function (d) {
      editorDialog({
        title: 'Description: ' + d.name, html: d.html,
        note: d.everywhere ? 'It is shown for ' + d.name + ' in every class that has it.' : 'It is shown for ' + d.name + ' in your class.',
        onSave: function (html) {
          return api('/subject-info/save', { json: { subjectId: subjectId, html: html } }).then(function () {
            cache = {}; toast('Description saved'); if (options.onSaved) options.onSaved(html);
          });
        },
      });
    }).catch(function (e) { toast(e.message); });
  }
  // A subject still being made: the text is handed back and goes with the form.
  function editLocal(options) {
    return editorDialog({ title: 'Description' + (options.name ? ': ' + options.name : ''), html: options.html, hint: options.hint, onSave: function (html) { options.onDone(html); return Promise.resolve(); } });
  }

  // ---------- the button ----------
  function iconHtml(id, name, opts) {
    opts = opts || {};
    var esc = function (v) { return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
    // inline: inside a button that opens something else (a subject card), where a second button is not allowed.
    var tag = opts.inline ? 'span' : 'button';
    return '<' + tag + (opts.inline ? ' role="button" tabindex="0"' : ' type="button"') + ' class="si-btn" data-subject-info="' + esc(id) + '" data-si-name="' + esc(name) + '"' +
      (opts.door ? ' data-si-door="' + esc(opts.door) + '"' : '') + (opts.org ? ' data-si-org="' + esc(opts.org) + '"' : '') +
      ' aria-label="About ' + esc(name) + '" title="About this subject">' + ICON + '</' + tag + '>';
  }
  function icon(id, name, opts) { var box = document.createElement('span'); box.innerHTML = iconHtml(id, name, opts); return box.firstChild; }

  var bound = [];
  function bind(root) {
    root = root || document;
    if (bound.indexOf(root) >= 0) return;
    bound.push(root);
    // In the capture phase, so the icon never also ticks a label or opens the card or row it sits in.
    root.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-subject-info]');
      if (!btn || !root.contains(btn)) return;
      e.preventDefault(); e.stopPropagation();
      open(btn);
    }, true);
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var btn = e.target.closest && e.target.closest('span[data-subject-info]');
      if (!btn) return;
      e.preventDefault(); e.stopPropagation();
      open(btn);
    }, true);
  }

  window.ManagiraSubjectInfo = { bind: bind, show: show, open: open, edit: edit, editLocal: editLocal, makeEditor: makeEditor, iconHtml: iconHtml, icon: icon, renderHtml: renderHtml, LIMIT: LIMIT };
  bind(document);
})();
