// A small rich text editor for notes (student notes, utils/studentNotes.js): heading, bold, italic, underline, two kinds of list and
// links. It is our own (no library, no outside address) and is the lesson plans' editor (public/js/lessonNotes.js) with a heading
// and underline added, in a file of its own so any page can use it. Pasted text arrives as plain text. What it returns is only these
// tags; the server cleans it again whatever arrives (utils/studentNotes.js cleanBody). Everything drawn from outside goes through
// render(), an allow-list, never innerHTML. Styles: public/css/richNote.css.
//
//   ManagiraRichNote.create({ html, labelledBy, placeholder }) -> { el, area, html(), text(), isEmpty(), focus(), onChange(fn) }
//   ManagiraRichNote.mount(host, { name, html, labelledBy, placeholder }) -> the same, plus a hidden input `name` kept in step (forms)
//   ManagiraRichNote.render(target, html) -> draws formatted text safely
(function () {
  'use strict';
  if (window.ManagiraRichNote) return;

  var ICONS = {
    heading: '<path d="M6 4v16M18 4v16M6 12h12"/>',
    bold: '<path d="M6 4h7a4 4 0 0 1 0 8H6z"/><path d="M6 12h8a4 4 0 0 1 0 8H6z"/>',
    italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
    underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
    ul: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
    ol: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    clear: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/><path d="M15 15l5 5M20 15l-5 5"/>'
  };
  function icon(name) {
    return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  // ---------- formatted text: only these tags are drawn, whatever arrived ----------
  var ALLOWED = { P: 'p', DIV: 'p', BR: 'br', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', UL: 'ul', OL: 'ol', LI: 'li', A: 'a', H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4' };
  var DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, TEMPLATE: 1, NOSCRIPT: 1 };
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
        if (DROP[node.tagName]) return;
        copyInto(node, target);
        return;
      }
      var made = document.createElement(tag);
      if (tag === 'a') {
        var href = safeHref(node.getAttribute('href'));
        if (!href) { copyInto(node, target); return; }
        made.setAttribute('href', href);
        made.setAttribute('target', '_blank');
        made.setAttribute('rel', 'noopener noreferrer nofollow');
      }
      if (tag !== 'br') copyInto(node, made);
      target.appendChild(made);
    });
  }
  function render(target, html) {
    target.textContent = '';
    var doc = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html');
    copyInto(doc.body, target);
    return target;
  }
  function cleanString(html) { var box = document.createElement('div'); render(box, html); return box.innerHTML; }

  // ---------- the editor ----------
  var seq = 0;
  function create(options) {
    var o = options || {};
    var wrap = el('div', 'rn');
    var bar = el('div', 'rn__bar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Formatting');
    var area = el('div', 'rn__area');
    area.contentEditable = 'true';
    area.setAttribute('role', 'textbox');
    area.setAttribute('aria-multiline', 'true');
    area.setAttribute('data-placeholder', o.placeholder || 'Write your note…');
    if (o.labelledBy) area.setAttribute('aria-labelledby', o.labelledBy);
    render(area, o.html);
    var listeners = [];
    var savedRange = null;
    function empty() { return !area.textContent.trim() && !area.querySelector('li, h3, h4'); }
    function changed() { area.classList.toggle('is-empty', empty()); listeners.forEach(function (fn) { try { fn(); } catch (_e) { /* a listener must not break typing */ } }); }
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
    function command(name, value) {
      if (document.activeElement !== area) restore();
      try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_e) { /* an older browser */ }
      try { document.execCommand(name, false, value === undefined ? null : value); } catch (_e) { /* not supported here */ }
      remember(); markState(); changed();
    }
    var buttons = {};
    function addButton(name, label, run, group) {
      var b = el('button', 'rn__btn');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.title = label;
      b.innerHTML = icon(name);
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep the selection in the text
      b.addEventListener('click', run);
      if (group) bar.appendChild(el('span', 'rn__sep'));
      bar.appendChild(b);
      buttons[name] = b;
      return b;
    }
    function blockIs(tag) {
      var sel = window.getSelection();
      var n = sel && sel.anchorNode;
      while (n && n !== area) { if (n.nodeType === 1 && n.tagName.toLowerCase() === tag) return true; n = n.parentNode; }
      return false;
    }
    addButton('heading', 'Heading', function () { command('formatBlock', blockIs('h3') ? 'p' : 'h3'); });
    addButton('bold', 'Bold (Ctrl+B)', function () { command('bold'); }, true);
    addButton('italic', 'Italic (Ctrl+I)', function () { command('italic'); });
    addButton('underline', 'Underline (Ctrl+U)', function () { command('underline'); });
    addButton('ul', 'Bulleted list', function () { command('insertUnorderedList'); }, true);
    addButton('ol', 'Numbered list', function () { command('insertOrderedList'); });
    var linkRow = el('div', 'rn__link');
    linkRow.hidden = true;
    var linkInput = el('input', 'rn__input');
    linkInput.type = 'text';
    linkInput.inputMode = 'url';
    linkInput.placeholder = 'https://…';
    linkInput.setAttribute('aria-label', 'Link address');
    var linkOk = el('button', 'rn__mini', 'Add link'); linkOk.type = 'button';
    var linkNo = el('button', 'rn__mini rn__mini--quiet', 'Cancel'); linkNo.type = 'button';
    linkRow.appendChild(linkInput); linkRow.appendChild(linkOk); linkRow.appendChild(linkNo);
    addButton('link', 'Link', function () { remember(); linkRow.hidden = !linkRow.hidden; if (!linkRow.hidden) linkInput.focus(); }, true);
    addButton('clear', 'Clear formatting', function () { command('removeFormat'); command('formatBlock', 'p'); });
    function addLink() {
      var v = linkInput.value.trim();
      if (v && !/^(https?:|mailto:|tel:)/i.test(v)) v = 'https://' + v;
      if (!safeHref(v)) { linkInput.focus(); linkInput.setAttribute('aria-invalid', 'true'); return; }
      linkInput.removeAttribute('aria-invalid');
      restore();
      command('createLink', v);
      linkInput.value = '';
      linkRow.hidden = true;
    }
    linkOk.addEventListener('click', addLink);
    linkInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addLink(); } if (e.key === 'Escape') { e.stopPropagation(); linkRow.hidden = true; restore(); } });
    linkNo.addEventListener('click', function () { linkRow.hidden = true; restore(); });
    function markState() {
      ['bold', 'italic', 'underline'].forEach(function (name) { var on = false; try { on = document.queryCommandState(name); } catch (_e) { on = false; } buttons[name].classList.toggle('is-on', on); });
      buttons.heading.classList.toggle('is-on', blockIs('h3'));
    }
    area.addEventListener('input', changed);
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
    area.classList.toggle('is-empty', empty());
    seq += 1;
    return {
      el: wrap, area: area,
      html: function () { return empty() ? '' : cleanString(area.innerHTML); },
      text: function () { return area.textContent.trim(); },
      isEmpty: empty,
      focus: function () { area.focus(); },
      onChange: function (fn) { listeners.push(fn); }
    };
  }

  // A form field: the editor, with a hidden input of the same name that always holds its html.
  function mount(host, options) {
    var o = options || {};
    var editor = create(o);
    var input = document.createElement('input');
    input.type = 'hidden';
    input.name = o.name;
    input.value = editor.html();
    editor.onChange(function () { input.value = editor.html(); });
    host.appendChild(editor.el);
    host.appendChild(input);
    editor.input = input;
    return editor;
  }

  window.ManagiraRichNote = { create: create, mount: mount, render: render, clean: cleanString };
})();
