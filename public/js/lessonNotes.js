// Lesson plans in the classroom (feature lesson_notes, utils/lessonNotes.js). A button in the Agenda's header opens the class's
// Lesson plans list; a note opens read only from the list or from the agenda, and its author edits, copies or removes it.
// Everything people typed goes in with textContent; a note's formatted text is drawn through a small allow-list (renderHtml),
// whatever the server sent. Pop-ups are the shared dlg look, starting under the app header. Styles: public/css/lessonNotes.css.
(function () {
  'use strict';

  var BASE = '/common/lesson-notes';
  var ctx = { classId: '', className: '', onChange: null, meta: null };
  var stack = []; // open dialogs, the last one on top

  // ---------- small helpers ----------
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  // "Today" is the school's day (public/js/managiraTime.js), not the phone's.
  function todayKey() { if (window.ManagiraTime) return window.ManagiraTime.todayKey(); var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function dayLabel(key, long) {
    var p = String(key || '').split('-');
    if (p.length !== 3) return '';
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, long ? { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function sizeLabel(bytes) { return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'; }
  function api(url, options) {
    var o = options || {};
    var headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
    var init = { method: o.method || 'GET', credentials: 'same-origin', headers: headers };
    if (o.json !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(o.json); init.method = o.method || 'POST'; }
    if (o.form) { init.body = o.form; init.method = 'POST'; }
    return fetch(url, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok || !d || d.success === false) throw new Error((d && (d.error || d.message)) || 'Something went wrong. Try again.');
        return d;
      });
    });
  }
  function q(params) {
    return Object.keys(params).filter(function (k) { return params[k] !== '' && params[k] !== null && params[k] !== undefined; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
  }
  function confirmBox(message) {
    if (typeof window.appConfirm === 'function') return window.appConfirm(message);
    return Promise.resolve(window.confirm(message));
  }
  var toastTimer = null;
  function toast(message) {
    var n = document.querySelector('.ln-toast');
    if (!n) { n = el('div', 'ln-toast'); n.setAttribute('role', 'status'); document.body.appendChild(n); }
    n.textContent = message;
    n.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { n.classList.remove('is-on'); }, 3200);
  }
  var ICONS = {
    bold: '<path d="M6 4h7a4 4 0 0 1 0 8H6z"/><path d="M6 12h8a4 4 0 0 1 0 8H6z"/>',
    italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
    ul: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
    ol: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
    prev: '<path d="M15 18l-6-6 6-6"/>',
    next: '<path d="M9 6l6 6-6 6"/>',
  };
  function icon(name, size) {
    var s = size || 16;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }
  function pill(text, tone) { return el('span', 'ln-pill ln-pill--' + tone, text); }
  // The days a note covers: the day, "Week of Mar 27 (Mon to Fri)" or "Mar 27 to Mar 31".
  function spanText(n, long) {
    if (!n.span || n.span === 'day') return dayLabel(n.date, long);
    if (n.span === 'week') return n.rangeLabel + (long ? ' (Monday to Friday)' : '');
    return n.rangeLabel;
  }
  function statusPills(n, mineView) {
    var out = [];
    if (n.status === 'draft') out.push(pill('Draft', 'slate'));
    else out.push(pill('Posted', 'teal'));
    if (mineView && n.status === 'posted' && (n.toStudents || n.toParents)) {
      out.push(pill([n.toStudents ? 'Students' : '', n.toParents ? 'Parents' : ''].filter(Boolean).join(' and '), 'slate'));
      if (n.visibleFrom && n.visibleFrom > todayKey()) out.push(pill('Visible from ' + dayLabel(n.visibleFrom), 'slate'));
    }
    // Only the author sees what inspection decided.
    if (mineView && n.status === 'posted' && n.inspected && n.reviewStatus && n.reviewStatus !== 'none') {
      out.push(pill(n.reviewLabel, { waiting: 'amber', reviewed: 'green', changes: 'red' }[n.reviewStatus] || 'slate'));
    }
    return out;
  }

  // ---------- formatted text: only these tags are drawn, whatever arrived ----------
  var ALLOWED = { P: 'p', BR: 'br', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', UL: 'ul', OL: 'ol', LI: 'li', A: 'a', DIV: 'p' };
  function safeHref(value) {
    var v = String(value || '').trim();
    return /^(https?:\/\/|mailto:|tel:)/i.test(v) ? v : '';
  }
  function copyInto(source, target) {
    Array.prototype.forEach.call(source.childNodes, function (node) {
      if (node.nodeType === 3) { target.appendChild(document.createTextNode(node.nodeValue)); return; }
      if (node.nodeType !== 1) return;
      var tag = ALLOWED[node.tagName];
      if (!tag) {
        // Scripts and styles vanish with their content; any other unknown tag keeps only its text.
        if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || node.tagName === 'IFRAME' || node.tagName === 'OBJECT') return;
        copyInto(node, target);
        return;
      }
      var made = document.createElement(tag);
      if (tag === 'a') {
        var href = safeHref(node.getAttribute('href'));
        if (!href) { copyInto(node, target); return; }
        made.setAttribute('href', href);
        made.setAttribute('target', '_blank');
        made.setAttribute('rel', 'noopener noreferrer');
      }
      if (tag !== 'br') copyInto(node, made);
      target.appendChild(made);
    });
  }
  function renderHtml(target, html) {
    target.textContent = '';
    var doc = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html');
    copyInto(doc.body, target);
    return target;
  }
  function cleanHtmlString(html) { var box = document.createElement('div'); renderHtml(box, html); return box.innerHTML; }

  // ---------- the editor: bold, italic, two kinds of list, links ----------
  function makeEditor(initialHtml, labelledBy) {
    var wrap = el('div', 'ln-editor');
    var bar = el('div', 'ln-editor__bar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Formatting');
    var area = el('div', 'ln-editor__area');
    area.contentEditable = 'true';
    area.setAttribute('role', 'textbox');
    area.setAttribute('aria-multiline', 'true');
    if (labelledBy) area.setAttribute('aria-labelledby', labelledBy);
    renderHtml(area, initialHtml);
    var savedRange = null;
    function remember() {
      var sel = window.getSelection();
      if (sel && sel.rangeCount && area.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
    }
    function restore() {
      area.focus();
      if (!savedRange) return;
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
    function command(name) {
      // The toolbar never takes the focus away from the text, so the selection is already right; putting it back would
      // forget a pending bold at the cursor.
      if (document.activeElement !== area) restore();
      try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_e) { /* an older browser */ }
      try { document.execCommand(name, false, null); } catch (_e) { /* not supported here */ }
      remember();
      markState();
    }
    var buttons = {};
    function addButton(name, label, run) {
      var b = el('button', 'ln-editor__btn');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.title = label;
      b.innerHTML = icon(name);
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep the selection in the text
      b.addEventListener('click', run);
      bar.appendChild(b);
      buttons[name] = b;
      return b;
    }
    addButton('bold', 'Bold', function () { command('bold'); });
    addButton('italic', 'Italic', function () { command('italic'); });
    addButton('ul', 'Bulleted list', function () { command('insertUnorderedList'); });
    addButton('ol', 'Numbered list', function () { command('insertOrderedList'); });
    var linkRow = el('div', 'ln-editor__link');
    linkRow.hidden = true;
    var linkInput = el('input', 'ln-input');
    linkInput.type = 'url';
    linkInput.placeholder = 'https://…';
    linkInput.setAttribute('aria-label', 'Link address');
    var linkOk = el('button', 'ln-mini', 'Add link');
    linkOk.type = 'button';
    var linkNo = el('button', 'ln-mini ln-mini--quiet', 'Cancel');
    linkNo.type = 'button';
    linkRow.appendChild(linkInput); linkRow.appendChild(linkOk); linkRow.appendChild(linkNo);
    addButton('link', 'Link', function () { remember(); linkRow.hidden = !linkRow.hidden; if (!linkRow.hidden) linkInput.focus(); });
    function addLink() {
      var v = linkInput.value.trim();
      if (v && !/^(https?:|mailto:|tel:)/i.test(v)) v = 'https://' + v;
      if (!safeHref(v)) { linkInput.focus(); linkInput.setCustomValidity('Use a web address'); linkInput.reportValidity(); linkInput.setCustomValidity(''); return; }
      restore();
      document.execCommand('createLink', false, v);
      linkInput.value = '';
      linkRow.hidden = true;
      remember();
    }
    linkOk.addEventListener('click', addLink);
    linkInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addLink(); } if (e.key === 'Escape') { e.stopPropagation(); linkRow.hidden = true; restore(); } });
    linkNo.addEventListener('click', function () { linkRow.hidden = true; restore(); });
    function markState() {
      ['bold', 'italic'].forEach(function (name) { var on = false; try { on = document.queryCommandState(name); } catch (_e) { on = false; } buttons[name].classList.toggle('is-on', on); });
    }
    area.addEventListener('keyup', function () { remember(); markState(); });
    area.addEventListener('mouseup', function () { remember(); markState(); });
    area.addEventListener('blur', remember);
    // Pasted text arrives as plain text (a page copied from elsewhere would bring its own styles and tags).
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
      text: function () { return area.textContent.trim(); },
      focus: function () { area.focus(); },
    };
  }

  // ---------- pop-ups (the shared dlg look, under the app header) ----------
  function dialog(options) {
    // side: a panel from the right under the app header (the plan opened from a list), instead of a centred pop-up.
    var overlay = el('div', 'dlg-overlay ln-dialog' + (options.side ? ' ln-side' : ''));
    var dlg = el('div', 'dlg dlg--' + (options.size || 'lg') + ' ln-dlg' + (options.wide ? ' ln-dlg--wide' : '') + (options.side ? ' ln-dlg--side' : ''));
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    var titleId = 'lnTitle' + Math.floor(Math.random() * 1e8);
    dlg.setAttribute('aria-labelledby', titleId);
    var head = el('div', 'dlg-head');
    var heading = el('div', 'ln-head');
    var h = el('h3', null, options.title);
    h.id = titleId;
    heading.appendChild(h);
    if (options.subtitle) heading.appendChild(el('p', 'ln-head__sub', options.subtitle));
    var x = el('button', 'dlg-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    head.appendChild(heading); head.appendChild(x);
    var body = el('div', 'dlg-body ln-body');
    var foot = el('div', 'dlg-foot');
    dlg.appendChild(head); dlg.appendChild(body);
    if (options.foot !== false) dlg.appendChild(foot);
    overlay.appendChild(dlg);
    var opener = document.activeElement;
    var self = { overlay: overlay, dlg: dlg, body: body, foot: foot, title: h, canClose: options.canClose || null, closed: false };
    function close(force) {
      if (self.closed) return;
      if (!force && self.canClose && !self.canClose()) return;
      self.closed = true;
      var at = stack.indexOf(self);
      if (at >= 0) stack.splice(at, 1);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (options.onClose) options.onClose();
      var back = stack.length ? stack[stack.length - 1].dlg : null;
      if (back) { var first = back.querySelector('input, select, button, [contenteditable]'); if (first && !back.contains(document.activeElement)) first.focus(); }
      else if (opener && opener.focus && document.contains(opener)) { try { opener.focus(); } catch (_e) { /* gone */ } }
    }
    self.close = close;
    x.addEventListener('click', function () { close(); });
    if (options.outsideCloses) overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (stack[stack.length - 1] === self) { e.stopPropagation(); close(); } return; }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(dlg.querySelectorAll('a[href], button, input, select, textarea, [contenteditable="true"]'), function (n) { return !n.disabled && !n.hidden && n.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    // Starts where the app header ends (its height changes with the screen).
    var header = document.getElementById('top-header');
    overlay.style.top = header ? header.offsetHeight + 'px' : '0';
    document.body.appendChild(overlay);
    stack.push(self);
    (window.__spaCleanup = window.__spaCleanup || []).push(function () { close(true); });
    return self;
  }
  function button(label, cls, onClick) {
    var b = el('button', cls || '', label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function field(labelText, control, hint, optional) {
    var wrap = el('div', 'ln-field');
    var label = el('label', 'ln-label', labelText);
    if (optional) label.appendChild(el('span', 'ln-opt', ' (optional)'));
    if (control.id) label.setAttribute('for', control.id);
    wrap.appendChild(label);
    wrap.appendChild(control);
    if (hint) wrap.appendChild(el('p', 'ln-hint', hint));
    return wrap;
  }
  function changed() { if (ctx.onChange) ctx.onChange(); }

  // ---------- meta ----------
  function loadMeta() {
    return api(BASE + '/meta.json?' + q({ classId: ctx.classId })).then(function (d) { ctx.meta = d.meta; return d.meta; });
  }

  // ---------- reading one note ----------
  function fileLink(note, f) {
    var a = el('a', 'ln-file');
    // From Management the file opens through its own route (the reviewers'), from the classroom through the class's.
    a.href = note.__manage ? BASE + '/manage/' + note.id + '/file/' + f.id : BASE + '/' + note.id + '/file/' + f.id + '?classId=' + encodeURIComponent(ctx.classId);
    a.target = '_blank';
    a.rel = 'noopener';
    var ico = el('span', 'ln-file__icon');
    ico.innerHTML = icon('file', 16);
    a.appendChild(ico);
    a.appendChild(el('span', 'ln-file__name', f.name));
    a.appendChild(el('span', 'ln-file__size', sizeLabel(f.size)));
    return a;
  }
  function section(title, content) {
    var s = el('section', 'ln-sec');
    s.appendChild(el('h4', 'ln-sec__title', title));
    s.appendChild(content);
    return s;
  }
  function openNote(id) {
    if (!ctx.classId) return;
    var d = dialog({ title: 'Lesson plan', subtitle: ctx.className, size: 'lg', side: true, outsideCloses: true });
    d.body.appendChild(el('p', 'ln-state', 'Loading…'));
    var close = button('Close', '', function () { d.close(); });
    d.foot.appendChild(close);
    api(BASE + '/' + encodeURIComponent(id) + '/note.json?' + q({ classId: ctx.classId })).then(function (res) {
      var n = res.note;
      d.body.textContent = '';
      d.title.textContent = n.title;
      var meta = el('div', 'ln-meta');
      [spanText(n, true), n.subjectName || 'No specific subject', n.authorName ? 'By ' + n.authorName : ''].filter(Boolean).forEach(function (t) { meta.appendChild(el('span', null, t)); });
      d.body.appendChild(meta);
      var pills = el('div', 'ln-pills');
      statusPills(n, n.mine).forEach(function (p) { pills.appendChild(p); });
      d.body.appendChild(pills);
      if (n.mine && n.status === 'posted' && n.inspected && n.reviewStatus === 'waiting') d.body.appendChild(el('p', 'ln-callout', 'Your school reviews lesson plans for this class. This one is waiting for review.'));
      if (n.mine && n.reviewStatus === 'changes') d.body.appendChild(el('p', 'ln-callout ln-callout--red', 'The reviewer asked for changes. Edit the lesson plan and save it to send it back for review.'));
      if (n.objectives) { var o = el('p', 'ln-text'); o.textContent = n.objectives; d.body.appendChild(section('Objectives', o)); }
      if (n.bodyHtml) { var b = el('div', 'ln-rich'); renderHtml(b, n.bodyHtml); d.body.appendChild(section('What was taught', b)); }
      if (n.homework) { var hw = el('p', 'ln-text'); hw.textContent = n.homework; d.body.appendChild(section('Homework and resources', hw)); }
      if (n.files && n.files.length) {
        var files = el('div', 'ln-files');
        n.files.forEach(function (f) { files.appendChild(fileLink(n, f)); });
        d.body.appendChild(section('Files', files));
      }
      if (n.mine && n.reviews && n.reviews.length) {
        var trail = el('ul', 'ln-trail');
        n.reviews.forEach(function (r) {
          var li = el('li', 'ln-trail__item');
          var top = el('div', 'ln-trail__top');
          top.appendChild(pill(r.label, r.decision === 'reviewed' ? 'green' : 'red'));
          top.appendChild(el('span', 'ln-trail__who', r.by));
          top.appendChild(el('span', 'ln-trail__when', new Date(r.at).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: window.ManagiraTime ? window.ManagiraTime.zone() : undefined })));
          li.appendChild(top);
          li.appendChild(el('p', 'ln-trail__comment', r.comment));
          trail.appendChild(li);
        });
        d.body.appendChild(section('Review', trail));
      }
      if (n.canEdit && ctx.meta && ctx.meta.canWrite) {
        d.foot.textContent = '';
        if (n.status === 'draft') {
          var del = button('Delete', 'dlg-danger', function () {
            confirmBox('Delete this draft?').then(function (yes) {
              if (!yes) return;
              api(BASE + '/' + n.id + '/delete', { json: { classId: ctx.classId } }).then(function () { d.close(); toast('Draft deleted'); changed(); refreshList(); })
                .catch(function (e) { toast(e.message); });
            });
          });
          d.foot.appendChild(del);
        }
        d.foot.appendChild(button('Close', '', function () { d.close(); }));
        d.foot.appendChild(button('Copy…', '', function () { d.close(); openCopy(n); }));
        d.foot.appendChild(button('Edit', 'ln-primary', function () { d.close(); openForm(n); }));
      } else if (ctx.meta && ctx.meta.canWrite && n.status === 'posted') {
        d.foot.insertBefore(button('Copy to my plans…', '', function () { d.close(); openCopy(n); }), close);
      }
      var first = d.foot.querySelector('.ln-primary') || d.foot.querySelector('button:last-child');
      if (first) first.focus();
    }).catch(function (e) {
      d.body.textContent = '';
      var p = el('p', 'ln-state ln-state--error', e.message);
      d.body.appendChild(p);
    });
    return d;
  }

  // ---------- Copy: another day, and another class the person writes in ----------
  function openCopy(n) {
    var d = dialog({ title: 'Copy this lesson plan', subtitle: n.title, size: 'md' });
    var form = el('form', 'ln-form');
    form.noValidate = true;
    var date = el('input', 'ln-input'); date.type = 'date'; date.id = 'lnCopyDate'; date.value = todayKey();
    var klass = el('select', 'ln-input'); klass.id = 'lnCopyClass';
    var subject = el('select', 'ln-input'); subject.id = 'lnCopySubject';
    form.appendChild(field('Day', date));
    var classField = field('Class', klass);
    var subjectField = field('Subject', subject);
    form.appendChild(classField); form.appendChild(subjectField);
    form.appendChild(el('p', 'ln-hint', 'The copy is a draft with the same words. Files are not copied.'));
    var error = el('p', 'ln-error'); error.setAttribute('role', 'alert');
    form.appendChild(error);
    d.body.appendChild(form);
    var go = button('Make a copy', 'ln-primary');
    go.type = 'submit';
    d.foot.appendChild(button('Cancel', '', function () { d.close(); }));
    d.foot.appendChild(go);
    var targets = [];
    function paintSubjects() {
      var t = targets.filter(function (c) { return String(c.id) === klass.value; })[0];
      subject.textContent = '';
      if (t && t.whole) { var none = el('option', null, 'No specific subject'); none.value = ''; subject.appendChild(none); }
      (t ? t.subjects : []).forEach(function (s) { var o = el('option', null, s.name); o.value = String(s.id); subject.appendChild(o); });
      // The same subject as the note, when this class has it (by name) or it is the same class.
      var want = n.subjectId && String(klass.value) === String(ctx.classId) ? String(n.subjectId) : '';
      if (!want && n.subjectName && t) { var m = t.subjects.filter(function (s) { return s.name.toLowerCase() === n.subjectName.toLowerCase(); })[0]; if (m) want = String(m.id); }
      if (want) subject.value = want;
    }
    klass.addEventListener('change', paintSubjects);
    api(BASE + '/targets.json?' + q({ classId: ctx.classId })).then(function (res) {
      targets = res.classes || [];
      targets.forEach(function (c) { var o = el('option', null, c.name); o.value = String(c.id); klass.appendChild(o); });
      klass.value = String(ctx.classId);
      if (klass.value !== String(ctx.classId) && targets.length) klass.value = String(targets[0].id);
      paintSubjects();
      date.focus();
    }).catch(function (e) { error.textContent = e.message; go.disabled = true; });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      error.textContent = '';
      if (!date.value) { error.textContent = 'Pick the day for the copy.'; date.focus(); return; }
      go.disabled = true;
      api(BASE + '/' + n.id + '/copy', { json: { classId: ctx.classId, date: date.value, toClassId: klass.value, subjectId: subject.value } }).then(function (res) {
        d.close();
        toast(String(res.classId) === String(ctx.classId) ? 'Copied as a draft' : 'Copied as a draft to ' + res.className);
        refreshList();
      }).catch(function (err) { error.textContent = err.message; }).then(function () { go.disabled = false; });
    });
    go.addEventListener('click', function (e) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true })); });
  }

  // ---------- Write / edit ----------
  // The form: a title and subject, what days it covers (one day, a week Monday to Friday, or a range), the description, who sees it and
  // from when, other classes to post it to, and files. Every message names the field to fix and moves the cursor there.
  function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseKey(k) { var p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addKey(k, n) { var d = parseKey(k); d.setDate(d.getDate() + n); return dateKey(d); }
  function mondayKey(k) { var d = parseKey(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dateKey(d); }
  function shortKey(k) { return parseKey(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  function segmented(label, options, value, onChange) {
    var group = el('div', 'ln-seg ln-seg--field');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    var buttons = options.map(function (o) {
      var b = button(o.label, 'ln-seg__opt', function () { if (b.disabled) return; api2.value = o.value; paint(); onChange(o.value); });
      b.disabled = Boolean(o.disabled);
      group.appendChild(b);
      return { el: b, value: o.value };
    });
    var api2 = { el: group, value: value, set: function (v) { api2.value = v; paint(); },
      disable: function (v, flag) { buttons.forEach(function (x) { if (x.value === v) x.el.disabled = flag; }); if (flag && api2.value === v) { api2.value = 'no'; paint(); } } };
    function paint() { buttons.forEach(function (x) { var on = x.value === api2.value; x.el.classList.toggle('is-on', on); x.el.setAttribute('aria-pressed', on ? 'true' : 'false'); }); }
    paint();
    return api2;
  }
  function uploadOne(url, file, onProgress, classId) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url);
      x.withCredentials = true;
      x.setRequestHeader('Accept', 'application/json');
      x.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = function () {
        var d = null;
        try { d = JSON.parse(x.responseText); } catch (_e) { d = null; }
        if (x.status >= 200 && x.status < 300 && d && d.success !== false) resolve(d);
        else reject(new Error((d && (d.error || d.message)) || 'That file couldn’t be added. Try again.'));
      };
      x.onerror = function () { reject(new Error('The file couldn’t reach the server. Try again.')); };
      var fd = new FormData();
      fd.append('classId', classId || ctx.classId);
      fd.append('files', file, file.name);
      x.send(fd);
    });
  }

  // opts.manage: written from Management by someone holding Inspect Lesson Plans, who first chooses the class (any class of the school).
  // opts.onSaved: called once the plan is saved.
  function openForm(note, startDay, opts) {
    var manage = Boolean(opts && opts.manage);
    var base = manage ? BASE + '/manage' : BASE;
    var cls = note && note.classId ? String(note.classId) : (manage ? '' : ctx.classId);
    var meta = manage ? { whole: true, subjects: [], shares: {}, maxRangeDays: 130, inspected: false, canWrite: true } : ctx.meta;
    if (note && manage) note.__manage = true;
    var editing = Boolean(note && note.id);
    var posted = editing && note.status === 'posted';
    var dirty = false;
    var d = dialog({
      title: editing ? 'Edit lesson plan' : 'Write a lesson plan', subtitle: manage ? '' : ctx.className, size: 'lg', wide: true,
      canClose: function () { return !dirty || window.confirm('Close without saving what you wrote?'); },
      onClose: function () { picked.forEach(dropPreview); },
    });
    var form = el('form', 'ln-form');
    form.noValidate = true;
    form.addEventListener('input', function () { dirty = true; });
    form.addEventListener('change', function () { dirty = true; });
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    form.appendChild(el('p', 'ln-req', 'Fields marked * are required.'));
    var cols = el('div', 'ln-cols');
    var colMain = el('div', 'ln-col ln-col--main');
    var colSide = el('div', 'ln-col ln-col--side');
    cols.appendChild(colMain); cols.appendChild(colSide);
    form.appendChild(cols);
    var errors = [];
    function clearError(control) {
      var box = control.__lnError;
      if (box) { box.textContent = ''; box.hidden = true; }
      control.removeAttribute('aria-invalid');
    }
    function fail(control, message, focusTarget) {
      var box = control.__lnError;
      if (!box) { box = el('p', 'ln-error'); box.setAttribute('role', 'alert'); control.__lnError = box; control.parentNode.appendChild(box); errors.push(control); }
      box.textContent = message;
      box.hidden = false;
      control.setAttribute('aria-invalid', 'true');
      var folded = control.closest ? control.closest('details') : null;
      if (folded) folded.open = true;
      (focusTarget || control).focus();
      return false;
    }
    function watch(control) { control.addEventListener('input', function () { clearError(control); }); control.addEventListener('change', function () { clearError(control); }); }
    function req(text) { var l = el('span', null, text); l.appendChild(el('span', 'ln-star', ' *')); return l; }
    function labelled(labelNode, control, hint) {
      var wrap = el('div', 'ln-field');
      var label = el('label', 'ln-label');
      label.appendChild(labelNode);
      if (control.id) label.setAttribute('for', control.id);
      wrap.appendChild(label); wrap.appendChild(control);
      if (hint) wrap.appendChild(el('p', 'ln-hint', hint));
      return wrap;
    }

    // The class (from Management only): a searchable list of the classes of the school
    var classSelect = el('select', 'ln-input'); classSelect.id = 'lnClass';
    var classSearch = el('input', 'ln-input'); classSearch.type = 'search'; classSearch.placeholder = 'Search classes'; classSearch.setAttribute('aria-label', 'Search classes'); classSearch.autocomplete = 'off';
    var classList = [];
    function paintClasses() {
      var qy = classSearch.value.trim().toLowerCase();
      classSelect.textContent = '';
      var first = el('option', null, 'Choose a class'); first.value = ''; classSelect.appendChild(first);
      classList.filter(function (c) { return !qy || c.name.toLowerCase().indexOf(qy) >= 0 || String(c.id) === cls; }).forEach(function (c) { var o = el('option', null, c.name); o.value = String(c.id); classSelect.appendChild(o); });
      classSelect.value = cls;
    }

    // Title and subject
    var title = el('input', 'ln-input'); title.id = 'lnTitleInput'; title.maxLength = 200; title.autocomplete = 'off'; title.value = (note && note.title) || '';
    title.placeholder = 'For example, Fractions on a number line';
    watch(title);
    var subject = el('select', 'ln-input'); subject.id = 'lnSubject';
    function fillSubjects() {
      var keep = subject.value;
      subject.textContent = '';
      var ask = el('option', null, 'Choose a subject'); ask.value = ''; subject.appendChild(ask);
      if (meta.whole) { var whole = el('option', null, 'Whole class (no subject)'); whole.value = 'whole'; subject.appendChild(whole); }
      (meta.subjects || []).forEach(function (s) { var o = el('option', null, s.name); o.value = String(s.id); subject.appendChild(o); });
      var has = function (v) { return Array.prototype.some.call(subject.options, function (o) { return o.value === v; }); };
      if (keep && has(keep)) subject.value = keep;
      else if (note && note.subjectId && has(String(note.subjectId))) subject.value = String(note.subjectId);
      else if (note && meta.whole && cls) subject.value = 'whole';
      else if (!meta.whole && meta.subjects.length === 1) subject.value = String(meta.subjects[0].id);
      subject.disabled = manage && !cls;
    }
    fillSubjects();
    watch(subject);
    if (manage) {
      watch(classSelect);
      var classWrap = labelled(req('Class'), classSelect);
      classWrap.insertBefore(classSearch, classSelect);
      colMain.appendChild(classWrap);
      classSearch.addEventListener('input', paintClasses);
      classSelect.disabled = Boolean(note && note.id); // a plan stays in its class
      classSearch.hidden = Boolean(note && note.id);
      api(BASE + '/manage/classes.json').then(function (res) { classList = res.classes || []; paintClasses(); }).catch(function (e) { fail(classSelect, e.message); });
      classSelect.addEventListener('change', function () { chooseClass(classSelect.value); });
    }
    colMain.appendChild(labelled(req('Title (topic)'), title));
    colMain.appendChild(labelled(req('Subject'), subject));

    // Applies to: one day, a week, a range
    var span = (note && note.span) || 'day';
    var day = (note && note.startDate) || startDay || todayKey();
    var week = mondayKey((note && note.span === 'week' && note.startDate) || (startDay || todayKey()));
    var last = (note && note.span === 'range' && note.endDate) || addKey(day, 4);
    var applies = el('fieldset', 'ln-group');
    applies.appendChild(el('legend', 'ln-label', 'Applies to'));
    var spanSeg = segmented('Applies to', [{ label: 'One day', value: 'day' }, { label: 'A week', value: 'week' }, { label: 'Date range', value: 'range' }], span, function (v) { span = v; paintSpan(); });
    applies.appendChild(spanSeg.el);
    var spanBody = el('div', 'ln-span');
    applies.appendChild(spanBody);
    var dayInput = el('input', 'ln-input'); dayInput.type = 'date'; dayInput.id = 'lnDate'; dayInput.value = day; dayInput.setAttribute('aria-label', 'Day of the lesson'); watch(dayInput);
    var fromInput = el('input', 'ln-input'); fromInput.type = 'date'; fromInput.id = 'lnFrom'; fromInput.value = day; fromInput.setAttribute('aria-label', 'First day'); watch(fromInput);
    var toInput = el('input', 'ln-input'); toInput.type = 'date'; toInput.id = 'lnTo'; toInput.value = last; toInput.setAttribute('aria-label', 'Last day'); watch(toInput);
    var weekLabel = el('span', 'ln-week__label'); weekLabel.setAttribute('aria-live', 'polite'); weekLabel.id = 'lnWeek';
    var weekBox = el('div', 'ln-week');
    var prev = button('', 'ln-week__btn', function () { week = addKey(week, -7); dirty = true; paintWeek(); }); prev.setAttribute('aria-label', 'Previous week'); prev.innerHTML = icon('prev', 16);
    var next = button('', 'ln-week__btn', function () { week = addKey(week, 7); dirty = true; paintWeek(); }); next.setAttribute('aria-label', 'Next week'); next.innerHTML = icon('next', 16);
    var weekText = el('div', 'ln-week__text');
    var weekSub = el('small', null);
    weekText.appendChild(weekLabel); weekText.appendChild(weekSub);
    weekBox.appendChild(prev); weekBox.appendChild(weekText); weekBox.appendChild(next);
    function paintWeek() { weekLabel.textContent = 'Week of ' + shortKey(week); weekSub.textContent = 'Monday ' + shortKey(week) + ' to Friday ' + shortKey(addKey(week, 4)); }
    function paintSpan() {
      spanBody.textContent = '';
      if (span === 'day') { spanBody.appendChild(dayInput); }
      else if (span === 'week') { paintWeek(); spanBody.appendChild(weekBox); }
      else {
        var row = el('div', 'ln-row');
        row.appendChild(labelled(req('From'), fromInput));
        row.appendChild(labelled(req('To'), toInput, 'Up to ' + (meta.maxRangeDays || 130) + ' days (one school term).'));
        spanBody.appendChild(row);
      }
    }
    paintSpan();
    colSide.appendChild(applies);

    // Description
    var taughtLabelId = 'lnTaughtLabel';
    var taughtWrap = el('div', 'ln-field');
    var taughtLabel = el('label', 'ln-label', 'What will be taught (notes)');
    taughtLabel.id = taughtLabelId;
    var editor = makeEditor(note && note.bodyHtml, taughtLabelId);
    taughtWrap.appendChild(taughtLabel); taughtWrap.appendChild(editor.el);
    colMain.appendChild(taughtWrap);
    editor.area.addEventListener('input', function () { clearError(editor.area); });
    editor.area.__lnError = null;

    // Who sees it, and from when
    var who = el('fieldset', 'ln-group');
    who.appendChild(el('legend', 'ln-label', 'Who sees it'));
    // Offered only where the class shares lesson plans with that group (Class settings › Share with); otherwise shown off, with the reason.
    function yesNo(label, key, on) {
      var row = el('div', 'ln-yn');
      row.appendChild(el('span', 'ln-yn__label', label));
      var seg = segmented(label, [{ label: 'Yes', value: 'yes', disabled: !(meta.shares || {})[key] }, { label: 'No', value: 'no' }], (meta.shares || {})[key] && on ? 'yes' : 'no', function () {});
      row.appendChild(seg.el);
      who.appendChild(row);
      var why = el('p', 'ln-hint ln-hint--why');
      who.appendChild(why);
      seg.paint = function () {
        var ok = Boolean((meta.shares || {})[key]);
        seg.disable('yes', !ok);
        if (ok && on && seg.value !== 'yes' && !seg.touched) seg.set('yes');
        why.textContent = ok ? '' : (manage && !cls ? 'Choose the class first.' : 'Your school isn’t sharing lesson plans with ' + key + ' for this class.');
        why.hidden = ok;
      };
      seg.el.addEventListener('click', function () { seg.touched = true; });
      seg.paint();
      return seg;
    }
    var toStudents = yesNo('Visible to students', 'students', note && note.toStudents);
    var toParents = yesNo('Visible to parents', 'parents', note && note.toParents);
    var fromInputVis = el('input', 'ln-input'); fromInputVis.type = 'date'; fromInputVis.id = 'lnVisible'; fromInputVis.value = (note && note.visibleFrom) || todayKey(); watch(fromInputVis);
    var visibleField = labelled(req('Visible from'), fromInputVis, 'Families and students see it from this day.');
    colSide.appendChild(who);

    // Post to other classes (a new note only)
    var otherIds = [];
    var othersWrap = el('fieldset', 'ln-group');
    othersWrap.hidden = true;
    othersWrap.appendChild(el('legend', 'ln-label', 'Post to other classes (optional)'));
    var othersSearch = el('input', 'ln-input'); othersSearch.type = 'search'; othersSearch.placeholder = 'Search your classes'; othersSearch.setAttribute('aria-label', 'Search your classes'); othersSearch.autocomplete = 'off';
    var othersList = el('div', 'ln-chips');
    var othersCount = el('p', 'ln-hint');
    othersWrap.appendChild(othersSearch); othersWrap.appendChild(othersList); othersWrap.appendChild(othersCount);
    var targets = [];
    // A class is offered when the person leads it (every subject) or teaches a subject there with the chosen subject's name.
    function chosenSubjectName() { return subject.value && subject.value !== 'whole' ? subject.options[subject.selectedIndex].text.toLowerCase() : ''; }
    function eligible(c) { var name = chosenSubjectName(); return c.whole || (name && c.subjects.some(function (x) { return x.name.toLowerCase() === name; })); }
    function paintOthers() {
      otherIds = otherIds.filter(function (id) { return targets.some(function (c) { return c.id === id && eligible(c); }); });
      var q = othersSearch.value.trim().toLowerCase();
      othersList.textContent = '';
      targets.filter(function (c) { return eligible(c) && (!q || c.name.toLowerCase().indexOf(q) >= 0); }).forEach(function (c) {
        var label = el('label', 'ln-tick');
        var box = el('input'); box.type = 'checkbox'; box.value = String(c.id); box.checked = otherIds.indexOf(c.id) >= 0;
        box.addEventListener('change', function () { otherIds = box.checked ? otherIds.concat([c.id]) : otherIds.filter(function (x) { return x !== c.id; }); othersCount.textContent = otherIds.length ? otherIds.length + (otherIds.length === 1 ? ' class' : ' classes') + ' selected. Each gets its own lesson plan (without the files).' : ''; });
        label.appendChild(box); label.appendChild(el('span', null, c.name));
        othersList.appendChild(label);
      });
      if (!othersList.firstChild) othersList.appendChild(el('p', 'ln-hint', 'No class matches.'));
    }
    othersSearch.addEventListener('input', paintOthers);
    subject.addEventListener('change', function () { if (!othersWrap.hidden) paintOthers(); });
    // The other classes this person may post to, for the class chosen
    function loadTargets() {
      targets = []; othersWrap.hidden = true; otherIds = [];
      if (editing || !cls) return;
      var asked = cls;
      api(base + '/targets.json?' + q({ classId: cls })).then(function (res) {
        if (asked !== cls) return;
        targets = (res.classes || []).filter(function (c) { return String(c.id) !== String(cls); });
        if (targets.length) { othersWrap.hidden = false; paintOthers(); }
      }).catch(function () { /* the form works without the list */ });
    }
    loadTargets();

    // Files: the ones already on the note (each can be removed) and new ones, with a picture or an icon and progress while they go up
    var removeIds = [];
    var fileBox = el('div', 'ln-field');
    fileBox.appendChild(el('span', 'ln-label', 'Upload files'));
    var fileList = el('div', 'ln-files');
    var existing = (note && note.files) ? note.files.slice() : [];
    var picked = [];
    var MAX_FILES = 5;
    var picker = el('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
    picker.accept = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt';
    function dropPreview(item) { if (item.preview) { try { URL.revokeObjectURL(item.preview); } catch (_e) { /* gone */ } item.preview = null; } }
    function paintFiles() {
      fileList.textContent = '';
      existing.forEach(function (f) {
        var chip = el('div', 'ln-chip');
        chip.appendChild(fileLink(note, f));
        var rm = button('', 'ln-chip__x', function () { existing = existing.filter(function (x) { return x.id !== f.id; }); removeIds.push(f.id); dirty = true; paintFiles(); });
        rm.setAttribute('aria-label', 'Remove ' + f.name);
        rm.innerHTML = icon('x', 14);
        chip.appendChild(rm);
        fileList.appendChild(chip);
      });
      picked.forEach(function (item, i) {
        var chip = el('div', 'ln-chip ln-chip--new');
        var thumb = el('span', 'ln-thumb');
        if (item.preview) { var img = el('img'); img.src = item.preview; img.alt = ''; thumb.appendChild(img); } else { thumb.innerHTML = icon('file', 18); }
        chip.appendChild(thumb);
        var text = el('span', 'ln-chip__text');
        text.appendChild(el('span', 'ln-file__name', item.file.name));
        var status = el('small', 'ln-chip__status', item.error || sizeLabel(item.file.size));
        if (item.error) status.classList.add('is-bad');
        text.appendChild(status);
        var bar = el('span', 'ln-prog'); bar.hidden = true; var fill = el('i'); bar.appendChild(fill);
        text.appendChild(bar);
        item.ui = { status: status, bar: bar, fill: fill };
        chip.appendChild(text);
        var rm = button('', 'ln-chip__x', function () { dropPreview(item); picked.splice(i, 1); paintFiles(); });
        rm.setAttribute('aria-label', 'Remove ' + item.file.name);
        rm.innerHTML = icon('x', 14);
        chip.appendChild(rm);
        fileList.appendChild(chip);
      });
      addFile.hidden = existing.length + picked.length >= MAX_FILES;
    }
    var addFile = button('', 'ln-mini ln-mini--add', function () { picker.click(); });
    addFile.innerHTML = icon('plus', 14) + '<span>Add files</span>';
    var OK_ENDING = /\.(pdf|png|jpe?g|gif|webp|docx?|xlsx?|pptx?|txt)$/i;
    var fileError = el('p', 'ln-error'); fileError.setAttribute('role', 'alert'); fileError.hidden = true;
    picker.addEventListener('change', function () {
      var problems = [];
      Array.prototype.forEach.call(picker.files, function (f) {
        if (!OK_ENDING.test(f.name)) { problems.push(f.name + ': only PDF, pictures, Word, Excel, PowerPoint and plain text can be added.'); return; }
        if (f.size > 10 * 1048576) { problems.push(f.name + ': it is over 10 MB.'); return; }
        if (!f.size) { problems.push(f.name + ': it is empty.'); return; }
        if (existing.length + picked.length >= MAX_FILES) { problems.push(f.name + ': a lesson plan holds up to ' + MAX_FILES + ' files.'); return; }
        picked.push({ file: f, preview: /^image\/(png|jpe?g|gif|webp)$/.test(f.type) ? URL.createObjectURL(f) : null });
      });
      fileError.textContent = problems.join(' ');
      fileError.hidden = !problems.length;
      picker.value = '';
      dirty = true;
      paintFiles();
    });
    fileBox.appendChild(fileList); fileBox.appendChild(addFile); fileBox.appendChild(picker); fileBox.appendChild(fileError);
    fileBox.appendChild(el('p', 'ln-hint', 'Up to 5 files, 10 MB each.'));
    colSide.appendChild(fileBox);
    paintFiles();

    // More options, closed unless there is something in them: objectives, homework, the day it becomes visible, other classes.
    var more = el('details', 'ln-more');
    more.appendChild(el('summary', null, 'More options'));
    var objectives = el('textarea', 'ln-input'); objectives.id = 'lnObjectives'; objectives.rows = 2; objectives.maxLength = 2000; objectives.value = (note && note.objectives) || '';
    objectives.placeholder = 'What students should be able to do after this lesson.';
    var homework = el('textarea', 'ln-input'); homework.id = 'lnHomework'; homework.rows = 2; homework.maxLength = 1000; homework.value = (note && note.homework) || '';
    homework.placeholder = 'Homework to set, or books and links to use.';
    more.appendChild(labelled(el('span', null, 'Objectives'), objectives));
    more.appendChild(labelled(el('span', null, 'Homework or resources'), homework));
    more.appendChild(visibleField);
    more.appendChild(othersWrap);
    if (objectives.value || homework.value || (note && note.visibleFrom && note.visibleFrom !== todayKey())) more.open = true;
    colSide.appendChild(more);

    var callout = el('p', 'ln-callout', 'Your school reviews lesson plans for this class. Posting sends it to be reviewed' + (posted ? ', and saving changes puts it back in the queue.' : '.'));
    callout.hidden = !meta.inspected;
    form.appendChild(callout);
    // Choosing another class (Management) brings that class's subjects, sharing and review rules.
    function applyMeta() {
      fillSubjects(); toStudents.paint(); toParents.paint(); callout.hidden = !meta.inspected;
      if (!othersWrap.hidden) paintOthers();
    }
    function chooseClass(value) {
      cls = value;
      if (!cls) { meta = { whole: true, subjects: [], shares: {}, maxRangeDays: 130, inspected: false, canWrite: true }; applyMeta(); loadTargets(); return; }
      var asked = cls;
      api(base + '/meta.json?' + q({ classId: cls })).then(function (res) {
        if (asked !== cls) return;
        meta = res.meta; applyMeta(); loadTargets();
      }).catch(function (e) { fail(classSelect, e.message); });
    }
    if (manage && cls) chooseClass(cls);
    var overall = el('p', 'ln-error'); overall.setAttribute('role', 'alert'); overall.hidden = true;
    form.appendChild(overall);
    d.body.appendChild(form);

    // ---- check, then save ----
    function check(status) {
      overall.hidden = true;
      var ok = true;
      function bad(control, message, focus) { if (ok) { fail(control, message, focus); } else { /* one message at a time: the first to fix */ } ok = false; }
      if (manage && !cls) bad(classSelect, 'Choose the class this lesson plan is for.');
      else if (!title.value.trim()) bad(title, 'Write a title for the lesson, for example “Fractions on a number line”.');
      else if (!subject.value) bad(subject, meta.whole ? 'Choose the subject, or Whole class if it isn’t for one subject.' : 'Choose the subject this lesson plan is for.');
      else if (span === 'day' && !dayInput.value) bad(dayInput, 'Pick the day of the lesson.');
      else if (span === 'range' && !fromInput.value) bad(fromInput, 'Pick the first day of the range.');
      else if (span === 'range' && !toInput.value) bad(toInput, 'Pick the last day of the range.');
      else if (span === 'range' && toInput.value < fromInput.value) bad(toInput, 'The last day can’t be before the first day. Change the “To” date.');
      else if (span === 'range' && Math.round((parseKey(toInput.value) - parseKey(fromInput.value)) / 864e5) + 1 > (meta.maxRangeDays || 130)) bad(toInput, 'A range can be at most ' + (meta.maxRangeDays || 130) + ' days, the length of a school term. Choose an earlier “To” date.');
      else if (!fromInputVis.value) bad(fromInputVis, 'Pick the day it becomes visible, or today.');
      else if (status === 'posted' && !objectives.value.trim() && !editor.text() && !homework.value.trim()) bad(editor.area, 'Write a description before you post it, or choose Save draft.');
      return ok;
    }
    var buttons = [];
    function submitWith(status) {
      errors.forEach(clearError);
      if (!check(status)) return;
      buttons.forEach(function (b) { b.disabled = true; });
      var labels = buttons.map(function (b) { return b.textContent; });
      var active = status === 'posted' ? buttons[buttons.length - 1] : buttons[buttons.length - 2] || buttons[0];
      active.textContent = 'Saving…';
      var body = {
        classId: cls, id: editing ? note.id : undefined, span: span,
        date: span === 'day' ? dayInput.value : (span === 'week' ? week : fromInput.value), endDate: span === 'range' ? toInput.value : undefined,
        subjectId: subject.value === 'whole' ? null : subject.value, title: title.value.trim(), bodyHtml: editor.html(),
        objectives: objectives.value.trim(), homework: homework.value.trim(), status: status,
        toStudents: toStudents.value === 'yes', toParents: toParents.value === 'yes', visibleFrom: fromInputVis.value,
        alsoClassIds: editing ? [] : otherIds,
      };
      api(base + '/save', { json: body }).then(function (saved) {
        var id = saved.id;
        editing = true; note = Object.assign({}, note || {}, { id: id, status: status });
        // Files after the words: a failed file never loses what was written. One request each, so one refused file doesn't stop the rest.
        var steps = Promise.resolve([]);
        removeIds.forEach(function (fid) { steps = steps.then(function (errs) { return api(base + '/' + id + '/files/' + fid + '/delete', { json: { classId: cls } }).then(function () { return errs; }); }); });
        removeIds = [];
        picked.forEach(function (item) {
          if (item.done) return;
          steps = steps.then(function (errs) {
            if (item.ui) { item.ui.bar.hidden = false; item.ui.status.textContent = 'Uploading…'; }
            return uploadOne(base + '/' + id + '/files?' + q({ classId: cls }), item.file, function (p) { if (item.ui) item.ui.fill.style.width = Math.round(p * 100) + '%'; }, cls)
              .then(function (res) { item.done = true; if (item.ui) { item.ui.status.textContent = 'Added'; item.ui.fill.style.width = '100%'; } return errs.concat(res.errors || []); })
              .catch(function (err) { item.error = err.message; if (item.ui) { item.ui.status.textContent = err.message; item.ui.status.classList.add('is-bad'); item.ui.bar.hidden = true; } return errs.concat([item.file.name + ': ' + err.message.replace(item.file.name + ': ', '')]); });
          });
        });
        return steps.then(function (errs) { return { saved: saved, errors: errs }; });
      }).then(function (out) {
        changed();
        refreshList();
        if (opts && opts.onSaved) opts.onSaved(out.saved);
        picked = picked.filter(function (item) { return !item.done; });
        if (out.errors.length) {
          // The words are saved; show what didn't attach and stay here to try again.
          overall.textContent = 'Saved. ' + out.errors.join(' ');
          overall.hidden = false;
          dirty = false;
          paintFiles();
          buttons.forEach(function (b, i) { b.disabled = false; b.textContent = labels[i]; });
          return;
        }
        dirty = false;
        d.close(true);
        var n = (out.saved.copies || []).length;
        toast(status === 'posted' ? (n ? 'Posted to this class and ' + n + (n === 1 ? ' other class' : ' other classes') : (out.saved.queued ? 'Posted and sent for review' : 'Posted')) : (n ? 'Draft saved in this class and ' + n + (n === 1 ? ' other class' : ' other classes') : 'Draft saved'));
      }).catch(function (e) {
        overall.textContent = e.message;
        overall.hidden = false;
        buttons.forEach(function (b, i) { b.disabled = false; b.textContent = labels[i]; });
      });
    }
    d.foot.appendChild(button('Cancel', '', function () { d.close(); }));
    if (posted) {
      buttons.push(button('Move to drafts', 'ln-linkbtn', function () { submitWith('draft'); }));
      buttons.push(button('Save changes', 'ln-primary', function () { submitWith('posted'); }));
    } else {
      buttons.push(button('Save draft', 'ln-linkbtn', function () { submitWith('draft'); }));
      buttons.push(button('Save and post', 'ln-primary', function () { submitWith('posted'); }));
    }
    buttons.forEach(function (b) { d.foot.appendChild(b); });
    setTimeout(function () { title.focus(); }, 30);
  }

  // ---------- the Lesson plans page (a classroom panel) ----------
  var refreshList = function () {};
  // The classroom's Lesson plans page: a header with the primary button, a toolbar (search, Filters, My plans | This class) and a full-width
  // table; a row opens the plan read only in the side panel, where its author (or a manager) edits, copies or removes it.
  function mountPanel(host) {
    var classId = String(host.getAttribute('data-class-id') || '');
    if (!classId) return;
    if (ctx.classId !== classId) { ctx.classId = classId; ctx.meta = null; }
    ctx.className = host.getAttribute('data-class-name') || ctx.className;
    if (host.__lnPanel) { host.__lnPanel.reload(); return; }
    host.__lnPanel = { reload: function () {} };
    host.classList.add('ln-page', 'ln-panel');
    host.textContent = '';
    host.appendChild(el('p', 'ln-state', 'Loading…'));
    ensureMeta().then(function (meta) { build(host, meta); }).catch(function (e) {
      host.textContent = '';
      host.appendChild(el('p', 'ln-state ln-state--error', e.message));
      host.__lnPanel = null;
    });
  }
  function build(host, meta) {
    host.textContent = '';
    if (!meta.ready) { host.appendChild(el('p', 'ln-state', 'Lesson plans are still being set up for your school. Try again in a few minutes.')); return; }
    var state = { mine: Boolean(meta.canWrite), q: '', subjectId: '', status: '', page: 1, limit: window.ManagiraPager ? window.ManagiraPager.savedSize('lesson-plans', 20) : 20, token: 0 };

    var head = el('header', 'ln-page__head');
    var tile = el('span', 'ln-page__icon');
    tile.innerHTML = window.ManagiraNavIcon ? window.ManagiraNavIcon('lessonNotes', { size: 24 }) : icon('file', 22);
    var titles = el('div');
    titles.appendChild(el('h1', 'ln-page__title', 'Lesson plans'));
    titles.appendChild(el('p', 'ln-page__sub', 'What you plan to teach and when, for ' + (ctx.className || 'this class') + '.'));
    head.appendChild(tile); head.appendChild(titles);
    var write = button('', 'ln-primary ln-write ln-page__action', function () { openForm(null); });
    write.innerHTML = icon('plus', 16) + '<span>Write a lesson plan</span>';
    write.hidden = !meta.canWrite;
    head.appendChild(write);
    host.appendChild(head);

    var tools = el('div', 'ln-card ln-toolbar');
    var search = el('input', 'ln-input ln-search'); search.type = 'search'; search.placeholder = 'Search by topic or subject'; search.setAttribute('aria-label', 'Search lesson plans'); search.autocomplete = 'off';
    var filtersBtn = button('Filters', 'ln-mini ln-filters-btn'); filtersBtn.setAttribute('aria-expanded', 'false');
    var seg = el('div', 'ln-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Which lesson plans');
    var segMine = button('My plans', 'ln-seg__opt', function () { state.mine = true; state.page = 1; paintSeg(); load(); });
    var segAll = button('This class', 'ln-seg__opt', function () { state.mine = false; state.page = 1; paintSeg(); load(); });
    if (meta.canWrite) seg.appendChild(segMine);
    seg.appendChild(segAll);
    function paintSeg() { [[segMine, state.mine], [segAll, !state.mine]].forEach(function (p) { p[0].classList.toggle('is-on', p[1]); p[0].setAttribute('aria-pressed', p[1] ? 'true' : 'false'); }); }
    var row1 = el('div', 'ln-toolbar__row');
    row1.appendChild(seg); row1.appendChild(search); row1.appendChild(filtersBtn);
    var fbar = el('div', 'ln-filterbar'); fbar.hidden = true;
    var subjectSel = el('select', 'ln-input'); subjectSel.setAttribute('aria-label', 'Subject');
    var allOpt = el('option', null, 'All subjects'); allOpt.value = ''; subjectSel.appendChild(allOpt);
    (meta.allSubjects || meta.subjects || []).forEach(function (sub) { var o = el('option', null, sub.name); o.value = String(sub.id); subjectSel.appendChild(o); });
    var statusSel = el('select', 'ln-input'); statusSel.setAttribute('aria-label', 'Status');
    [['', 'Any status'], ['draft', 'Draft'], ['posted', 'Posted']].concat(meta.inspected ? [['waiting', 'Waiting for review'], ['reviewed', 'Reviewed'], ['changes', 'Needs changes']] : []).forEach(function (p) { var o = el('option', null, p[1]); o.value = p[0]; statusSel.appendChild(o); });
    fbar.appendChild(subjectSel); fbar.appendChild(statusSel);
    tools.appendChild(row1); tools.appendChild(fbar);
    host.appendChild(tools);

    var card = el('section', 'ln-card');
    card.setAttribute('aria-label', 'Lesson plans');
    var holder = el('div'); holder.setAttribute('aria-live', 'polite');
    var pagerMount = el('div', 'ln-pager');
    card.appendChild(holder); card.appendChild(pagerMount);
    host.appendChild(card);
    var pager = window.ManagiraPager ? window.ManagiraPager.create({ mount: pagerMount, key: 'lesson-plans', total: 0, defaultSize: 20, label: 'Lesson plans pages', onChange: function (s) { state.page = s.page; state.limit = s.size; load(); } }) : null;

    function message(text, bad, retry, action) {
      holder.textContent = '';
      var box = el('div', 'ln-none' + (bad ? ' ln-none--error' : ''));
      box.appendChild(el('p', null, text));
      if (retry) box.appendChild(button('Try again', 'ln-mini', retry));
      if (action) box.appendChild(action);
      holder.appendChild(box);
      if (pager) pager.show(0, 1);
    }
    function visibleText(n) { return n.status === 'draft' ? '' : [n.toStudents ? 'Students' : '', n.toParents ? 'Parents' : ''].filter(Boolean).join(' and '); }
    function render(res) {
      if (!res.notes.length) {
        if (state.q || state.subjectId || state.status) return message('No lesson plans match.');
        if (state.mine) return message('No lesson plans yet. Write your first one.', false, null, meta.canWrite ? button('Write a lesson plan', 'ln-primary', function () { openForm(null); }) : null);
        return message('No lesson plans have been posted for this class yet.');
      }
      holder.textContent = '';
      var table = el('table', 'ln-table');
      table.appendChild(el('caption', 'sr-only', 'Lesson plans'));
      var thead = el('thead'); var hr = el('tr');
      ['Topic', 'Subject', 'When', 'Status', 'Visible to'].concat(res.inspected && state.mine ? ['Review'] : []).forEach(function (h) { var th = el('th', null, h); th.scope = 'col'; hr.appendChild(th); });
      thead.appendChild(hr); table.appendChild(thead);
      var tbody = el('tbody'); var cards = el('ul', 'ln-cards');
      res.notes.forEach(function (n) {
        var tr = el('tr');
        function cell(content, focusable) {
          var td = el('td'); td.style.cursor = 'pointer';
          var inner = el(focusable ? 'button' : 'span', 'ln-row-btn');
          if (focusable) { inner.type = 'button'; inner.setAttribute('aria-label', 'Open ' + n.title); }
          if (typeof content === 'string') inner.appendChild(el('span', focusable ? 'ln-cell-title' : null, content)); else inner.appendChild(content);
          td.appendChild(inner);
          td.addEventListener('click', function () { openNote(n.id); });
          tr.appendChild(td);
        }
        cell(n.title, true);
        cell(n.subjectName || 'Whole class');
        cell(spanText(n));
        var st = el('span', 'ln-pills'); st.appendChild(pill(n.status === 'draft' ? 'Draft' : 'Posted', n.status === 'draft' ? 'slate' : 'teal')); cell(st);
        var vis = visibleText(n);
        var vwrap = el('span'); vwrap.appendChild(el('span', null, vis || '—'));
        if (vis && n.visibleFrom && n.visibleFrom > todayKey()) vwrap.appendChild(el('span', 'ln-cell-sub', 'From ' + dayLabel(n.visibleFrom)));
        cell(vwrap);
        if (res.inspected && state.mine) { var rv = el('span', 'ln-pills'); if (n.status === 'posted' && n.reviewStatus && n.reviewStatus !== 'none') rv.appendChild(pill(n.reviewLabel, { waiting: 'amber', reviewed: 'green', changes: 'red' }[n.reviewStatus] || 'slate')); else rv.appendChild(el('span', null, '—')); cell(rv); }
        tbody.appendChild(tr);
        var li = el('li'); var cb = el('button', 'ln-card-btn'); cb.type = 'button';
        var top = el('div', 'ln-item__top'); top.appendChild(el('span', 'ln-item__title', n.title));
        var pills = el('span', 'ln-pills'); statusPills(n, n.mine).forEach(function (p) { pills.appendChild(p); }); top.appendChild(pills);
        var sub = el('div', 'ln-item__sub');
        [spanText(n), n.subjectName, state.mine ? '' : n.authorName].filter(Boolean).forEach(function (t) { sub.appendChild(el('span', null, t)); });
        cb.appendChild(top); cb.appendChild(sub);
        cb.addEventListener('click', function () { openNote(n.id); });
        li.appendChild(cb); cards.appendChild(li);
      });
      table.appendChild(tbody);
      holder.appendChild(table); holder.appendChild(cards);
      if (pager) pager.show(res.total, res.page);
    }
    function load() {
      var token = ++state.token;
      holder.setAttribute('aria-busy', 'true');
      if (!holder.firstChild) message('Loading…');
      api(BASE + '/list.json?' + q({ classId: ctx.classId, mine: state.mine ? '1' : '0', q: state.q, subjectId: state.subjectId, status: state.status, page: state.page, limit: state.limit })).then(function (res) {
        if (token !== state.token) return;
        holder.removeAttribute('aria-busy');
        render(res);
      }).catch(function (e) {
        if (token !== state.token) return;
        holder.removeAttribute('aria-busy');
        message(e.message, true, load);
      });
    }
    refreshList = load;
    host.__lnPanel = { reload: load };
    var timer = null;
    search.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { state.q = search.value.trim(); state.page = 1; load(); }, 300); });
    filtersBtn.addEventListener('click', function () { fbar.hidden = !fbar.hidden; filtersBtn.setAttribute('aria-expanded', fbar.hidden ? 'false' : 'true'); });
    subjectSel.addEventListener('change', function () { state.subjectId = subjectSel.value; state.page = 1; load(); });
    statusSel.addEventListener('change', function () { state.status = statusSel.value; state.page = 1; load(); });
    paintSeg();
    load();
    var linked = deepLink();
    if (linked) openNote(linked);
  }

  function ensureMeta() { return ctx.meta ? Promise.resolve(ctx.meta) : loadMeta(); }

  // A bell link opens the note it names: /common/classDashboard/<id>/agenda?lessonNote=<note>. The classroom rewrites the address
  // as it opens a tab, so the note is read from the address as this script starts and used once.
  var pendingNote = (function () {
    var m = /[?&]lessonNote=(\d+)/.exec(window.location.search || '');
    return m ? m[1] : null;
  })();
  function deepLink() { var id = pendingNote; pendingNote = null; return id; }

  window.ManagiraLessonNotes = {
    // The classroom's Lesson plans page mounts itself the first time its tab is shown.
    mountPanel: mountPanel,
    init: function (options) {
      var same = ctx.classId === String(options.classId);
      ctx.classId = String(options.classId);
      ctx.className = options.className || '';
      if (options.onChange) ctx.onChange = options.onChange;
      if (!same) ctx.meta = null;
      ensureMeta().catch(function () { /* the page says so when it opens */ }).then(function () {
        var linked = deepLink();
        if (linked) openNote(linked);
      });
    },
    // The Agenda's Lesson plans button: switch to the classroom's Lesson plans tab (the pop-up list is gone).
    openList: function () { if (typeof window.openWorkspaceTabByKey === 'function') window.openWorkspaceTabByKey('lesson-plans'); },
    openNote: function (id) { ensureMeta().catch(function () {}).then(function () { openNote(id); }); },
    write: function (day) { ensureMeta().then(function (meta) { if (meta.canWrite) openForm(null, day); }); },
    // Management › Lesson plans: write a plan for any class (the form asks for the class first), or change one.
    writeFromManagement: function (onSaved) { openForm(null, null, { manage: true, onSaved: onSaved }); },
    editFromManagement: function (id, onSaved) {
      api(BASE + '/manage/' + encodeURIComponent(id) + '/edit.json').then(function (res) { openForm(res.note, null, { manage: true, onSaved: onSaved }); }).catch(function (e) { toast(e.message); });
    },
  };
})();
