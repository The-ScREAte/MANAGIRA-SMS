/* Class discussions (feature class_discussions). One script for the three places a discussion is read:
   the classroom's Discussions panel (staff: create, moderate), the student portal's Discussions page
   (students: read, post, report) and the parent portal's Discussions page (parents: read, post, report).
   A root is <div data-discussions data-mode="staff|student|parent" data-base="..." ...>. The server decides
   every right again on each request (utils/classDiscussions.js); this script only draws what it is told.
   Everything a person typed is put in with textContent, never as HTML. Nothing polls except an open
   discussion, every 20 seconds while its tab is showing. */
(function () {
  'use strict';
  if (window.ManagiraDiscussions) return;

  var POLL_MS = 20000;
  var ENDINGS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mp3', '.m4a', '.wav', '.ogg', '.oga', '.weba', '.aac', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.rtf'];
  // The file helper (pictures made smaller, direct uploads) loads the first time someone adds a file.
  var uploaderScript = document.currentScript && document.currentScript.src ? document.currentScript.src.replace('classDiscussions.js', 'discussionUploads.js') : '/js/discussionUploads.js';
  var emojiScript = document.currentScript && document.currentScript.src ? document.currentScript.src.replace('classDiscussions.js', 'discussionEmoji.js') : '/js/discussionEmoji.js';
  var uploaderReady = null;
  function loadUploader() {
    if (window.ManagiraDiscussionUploads) return Promise.resolve(window.ManagiraDiscussionUploads);
    if (!uploaderReady) uploaderReady = new Promise(function (resolve, reject) {
      var tag = document.createElement('script'); tag.src = uploaderScript; tag.async = true;
      tag.onload = function () { resolve(window.ManagiraDiscussionUploads); };
      tag.onerror = function () { uploaderReady = null; reject(new Error("Files couldn't be prepared right now. Reload the page and try again.")); };
      document.head.appendChild(tag);
    });
    return uploaderReady;
  }
  var IMAGE_ENDINGS = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];

  var ICONS = {
    chat: '<path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/><path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    clip: '<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
    send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    flag: '<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    reply: '<path d="M20 20v-7a4 4 0 0 0-4-4H4"/><path d="M9 14 4 9l5-5"/>',
    file: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
    userMinus: '<path d="M2 21a8 8 0 0 1 13.292-6"/><circle cx="10" cy="8" r="5"/><path d="M22 19h-6"/>',
    userPlus: '<path d="M2 21a8 8 0 0 1 10.434-7.62"/><circle cx="10" cy="8" r="5"/><path d="M19 16v6"/><path d="M22 19h-6"/>',
    unlock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
    undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    grade: '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>'
  };
  function icon(name, size) {
    var s = size || 18;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  /* ---------- small helpers (text always goes in with textContent) ---------- */
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'icon') el.insertAdjacentHTML('afterbegin', icon(v, attrs.iconSize || 18));
      else if (k === 'iconSize') return;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) {
      if (kid === null || kid === undefined || kid === false) return;
      el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    });
    return el;
  }
  function svgBtn(name, label, onclick, cls) {
    var b = h('button', { type: 'button', class: cls || 'cd-iconbtn', 'aria-label': label, title: label, onclick: onclick });
    b.insertAdjacentHTML('afterbegin', icon(name));
    return b;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  // Days and clock times are the SCHOOL's (public/js/managiraTime.js); the browser's own zone only where that is missing.
  var MT = window.ManagiraTime || null;
  var schoolZone = MT ? MT.zone() : undefined;
  var dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: schoolZone });
  var dayLongFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: schoolZone });
  var timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: schoolZone });
  function dayKey(d) { return MT ? MT.dayKey(d) : d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  // A moment as the value of a datetime-local box (the school's wall clock), and back.
  function toInput(iso) {
    var d = new Date(iso);
    if (MT) { var p = MT.parts(d); return p.dateKey + 'T' + p.timeKey; }
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  function fromInput(value) {
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
    if (MT && m) return new Date(MT.startOfDay(m[1]).getTime() + (+m[2] * 60 + +m[3]) * 60000).toISOString();
    return new Date(value).toISOString();
  }
  function dayLabel(date) {
    var d = new Date(date), now = new Date(), y = new Date(Date.now() - 86400000);
    if (MT) { var k = MT.dayKey(d), t = MT.todayKey(); if (k === t) return 'Today'; if (k === MT.addDays(t, -1)) return 'Yesterday'; return dayLongFmt.format(d); }
    if (dayKey(d) === dayKey(now)) return 'Today';
    if (dayKey(d) === dayKey(y)) return 'Yesterday';
    return dayLongFmt.format(d);
  }
  function ago(date) {
    var d = new Date(date), s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (MT) { var k = MT.dayKey(d), t = MT.todayKey(); if (k === t) return timeFmt.format(d); if (s < 172800 && k === MT.addDays(t, -1)) return 'Yesterday'; return dayFmt.format(d); }
    if (dayKey(d) === dayKey(new Date())) return timeFmt.format(d);
    if (s < 172800 && dayKey(d) === dayKey(new Date(Date.now() - 86400000))) return 'Yesterday';
    return dayFmt.format(d);
  }
  function clock(date) { return timeFmt.format(new Date(date)); }
  function size(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
    return (Math.round(bytes / 104857.6) / 10) + ' MB';
  }
  function extOf(name) { var m = /\.[A-Za-z0-9]+$/.exec(String(name || '')); return m ? m[0].toLowerCase() : ''; }
  // Length as a person counts it: an emoji is one character, not two (JavaScript strings count UTF-16 units). The server counts the same way.
  function chars(text) { var n = 0; for (var i = 0; i < text.length; i++) { var c = text.charCodeAt(i); if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) i++; n++; } return n; }
  // The first `max` characters, never cutting an emoji in half.
  function clipChars(text, max) {
    if (text.length <= max) return text;
    var n = 0, i = 0;
    for (; i < text.length && n < max; i++) { var c = text.charCodeAt(i); if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) i++; n++; }
    return text.slice(0, i);
  }
  var IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  // An icon button: the icon, its name for screen readers (kept as text so it is also what a test or a tooltip reads), a tooltip.
  function iconAction(name, label, onclick, cls, extra) {
    var b = h('button', Object.assign({ type: 'button', class: cls || 'cd-iconbtn', title: label, onclick: onclick }, extra || {}));
    b.insertAdjacentHTML('afterbegin', icon(name, (extra && extra.iconSize) || 18));
    b.appendChild(h('span', { class: 'cd-sr', text: label }));
    return b;
  }
  // A small (i) beside a label: the help sits in a tooltip (hover, focus or tap) instead of a paragraph.
  var tipOpen = null;
  document.addEventListener('click', function (e) { if (tipOpen && !tipOpen.contains(e.target)) { tipOpen.classList.remove('is-open'); tipOpen = null; } });
  function tip(text) {
    var id = 'cd-tip-' + Math.random().toString(36).slice(2, 8);
    var btn = h('button', { type: 'button', class: 'cd-tip', 'aria-label': 'More about this', 'aria-describedby': id });
    btn.insertAdjacentHTML('afterbegin', icon('info', 14));
    var wrap = h('span', { class: 'cd-tipwrap' }, [btn, h('span', { class: 'cd-tip__pop', role: 'tooltip', id: id, text: text })]);
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); var on = !wrap.classList.contains('is-open'); if (tipOpen) tipOpen.classList.remove('is-open'); wrap.classList.toggle('is-open', on); tipOpen = on ? wrap : null; });
    wrap.addEventListener('keydown', function (e) { if (e.key === 'Escape' && wrap.classList.contains('is-open')) { e.stopPropagation(); wrap.classList.remove('is-open'); tipOpen = null; btn.focus(); } });
    return wrap;
  }

  // Plain text with its links made clickable. Only http and https; never embedded, never HTML.
  var URL_RE = /\bhttps?:\/\/[^\s<>"']+/gi;
  function linkified(text) {
    var frag = document.createDocumentFragment();
    var last = 0;
    String(text).replace(URL_RE, function (match, offset) {
      var url = match.replace(/[.,;:!?)\]]+$/, '');
      if (offset > last) frag.appendChild(document.createTextNode(text.slice(last, offset)));
      var a = h('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow', text: url });
      frag.appendChild(a);
      last = offset + url.length;
      return match;
    });
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }

  function request(method, url, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      var body = null;
      if (opts.json !== undefined) { xhr.setRequestHeader('Content-Type', 'application/json'); body = JSON.stringify(opts.json); }
      else if (opts.form) body = opts.form;
      if (opts.onProgress && xhr.upload) xhr.upload.onprogress = function (e) { if (e.lengthComputable) opts.onProgress(e.loaded / e.total); };
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.success !== false) return resolve(data);
        var err = new Error((data && data.message) || (xhr.status === 0 || !data ? 'Your session may have ended. Reload the page and try again.' : "That didn't work. Try again."));
        err.status = xhr.status; err.code = data && data.code;
        reject(err);
      };
      xhr.onerror = function () { var e = new Error("We couldn't reach Managira. Check your connection and try again."); e.status = 0; reject(e); };
      xhr.timeout = opts.timeout || 120000;
      xhr.ontimeout = function () { var e = new Error('That took too long. Try again.'); e.status = 0; reject(e); };
      xhr.send(body);
    });
  }

  /* ---------- the app ---------- */
  function mount(root) {
    if (!root || root.__cd) return root && root.__cd;
    var mode = root.getAttribute('data-mode') || 'staff';
    var base = (root.getAttribute('data-base') || '').replace(/\/$/, '');
    var classId = root.getAttribute('data-class-id') || '';
    var childId = root.getAttribute('data-child-id') || '';
    var staff = mode === 'staff';
    var student = mode === 'student';
    var parent = mode === 'parent';
    var member = student || parent; // the people who are invited in: they post, report and see no moderation
    var pending = { open: Number(root.getAttribute('data-open')) || 0 };

    var S = {
      list: [], listLoaded: false, filter: 'all', q: '', canCreate: false,
      cur: null, posts: [], more: false, newest: 0, since: 0, replyTo: null, pickedFiles: [], sending: false,
      pollTimer: null, polls: 0, attention: null, stuck: true, unseen: 0, view: 'list', dialog: null
    };
    var el = {};

    function q(params) {
      var parts = [];
      if (parent && childId) parts.push('studentId=' + encodeURIComponent(childId));
      Object.keys(params || {}).forEach(function (k) { if (params[k] !== undefined && params[k] !== null && params[k] !== '') parts.push(k + '=' + encodeURIComponent(params[k])); });
      return parts.length ? '?' + parts.join('&') : '';
    }
    var listUrl = function (params) { return base + (staff ? '/class/' + classId : '') + '/list.json' + q(params); };
    var itemUrl = function (id, path, params) { return base + '/' + id + '/' + path + q(params); };

    /* ----- skeleton ----- */
    root.classList.add('cd');
    root.classList.add('cd--' + mode);
    root.textContent = '';
    el.shell = h('div', { class: 'cd-shell', 'data-view': 'list' });
    el.list = h('section', { class: 'cd-list', 'aria-label': 'Discussions' });
    el.conv = h('section', { class: 'cd-conv', 'aria-label': 'Conversation' });
    el.shell.appendChild(el.list);
    el.shell.appendChild(el.conv);
    el.status = h('p', { class: 'cd-sr', role: 'status', 'aria-live': 'polite' });
    root.appendChild(el.shell);
    root.appendChild(el.status);
    el.toasts = h('div', { class: 'cd-toasts', 'aria-live': 'polite' });
    root.appendChild(el.toasts);

    function toast(text, kind) {
      var t = h('div', { class: 'cd-toast' + (kind === 'error' ? ' is-error' : ''), role: kind === 'error' ? 'alert' : 'status', text: text });
      el.toasts.appendChild(t);
      setTimeout(function () { t.classList.add('is-out'); setTimeout(function () { t.remove(); }, 300); }, kind === 'error' ? 6000 : 3200);
    }
    function say(text) { el.status.textContent = text; }
    // On a phone or tablet one pane shows at a time; the conversation takes the visible window (the keyboard included) under the app header.
    var narrowMQ = window.matchMedia('(max-width: 860px)');
    function fitView() {
      if (!root.isConnected) return;
      var vv = window.visualViewport;
      if (vv && narrowMQ.matches) root.style.setProperty('--cd-vvh', Math.round(vv.height) + 'px'); else root.style.removeProperty('--cd-vvh');
    }
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitView);
    window.addEventListener('resize', fitView);
    function setView(v) {
      S.view = v; el.shell.setAttribute('data-view', v); fitView();
      if (v === 'conv' && narrowMQ.matches) requestAnimationFrame(function () { try { el.shell.scrollIntoView({ block: 'start' }); } catch (e) { /* older browsers keep the place */ } });
    }

    /* ----- the list ----- */
    function drawListShell() {
      el.list.textContent = '';
      // The page or tab already says "Discussions": the list starts with its search and, for staff, the New button.
      el.search = h('input', { type: 'search', class: 'cd-input', placeholder: 'Search discussions', 'aria-label': 'Search discussions', autocomplete: 'off', maxlength: '60' });
      var searchTimer;
      el.search.addEventListener('input', function () { clearTimeout(searchTimer); searchTimer = setTimeout(function () { S.q = el.search.value.trim(); loadList(); }, 250); });
      var head = h('div', { class: 'cd-list__head' }, [h('div', { class: 'cd-search' }, [h('span', { class: 'cd-search__icon', icon: 'search', iconSize: 16 }), el.search])]);
      if (staff) {
        el.newBtn = h('button', { type: 'button', class: 'cd-btn cd-btn--primary cd-new', onclick: openCreate, hidden: !S.canCreate, icon: 'plus', iconSize: 16, title: 'New discussion', 'aria-label': 'New discussion' }, [h('span', { class: 'cd-new__label', text: 'New' })]);
        head.appendChild(el.newBtn);
      }
      var tools = h('div', { class: 'cd-list__tools' });
      if (staff) {
        el.chips = h('div', { class: 'cd-chips', role: 'group', 'aria-label': 'Show' });
        [['all', 'All'], ['open', 'Open'], ['closed', 'Closed']].forEach(function (c) {
          el.chips.appendChild(h('button', { type: 'button', class: 'cd-chip', 'data-filter': c[0], 'aria-pressed': c[0] === S.filter ? 'true' : 'false', text: c[1], onclick: function () { S.filter = c[0]; [].forEach.call(el.chips.children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-filter') === S.filter ? 'true' : 'false'); }); loadList(); } }));
        });
        tools.appendChild(el.chips);
      }
      el.items = h('div', { class: 'cd-items', role: 'list' });
      el.list.appendChild(head);
      if (tools.children.length) el.list.appendChild(tools);
      el.list.appendChild(el.items);
    }
    function skeleton(host, rows) {
      host.textContent = '';
      for (var i = 0; i < rows; i++) host.appendChild(h('div', { class: 'cd-skel' }, [h('span'), h('span')]));
    }
    function emptyList() {
      var searching = S.q || (staff && S.filter !== 'all');
      var box = h('div', { class: 'cd-empty' }, [h('span', { class: 'cd-empty__icon', icon: 'chat', iconSize: 24 })]);
      if (searching) box.appendChild(h('p', { class: 'cd-empty__title', text: 'No discussions match.' }));
      else {
        box.appendChild(h('p', { class: 'cd-empty__title', text: 'No discussions yet.' }));
        if (staff && S.canCreate) box.appendChild(h('button', { type: 'button', class: 'cd-btn cd-btn--primary', onclick: openCreate, icon: 'plus', iconSize: 16 }, ['Start a discussion']));
      }
      return box;
    }
    function drawItems() {
      el.items.textContent = '';
      if (!S.list.length) { el.items.appendChild(emptyList()); return; }
      S.list.forEach(function (d) {
        var active = S.cur && S.cur.id === d.id;
        var meta = [];
        if (d.status === 'closed') meta.push(d.reopenedForMe ? 'Closed, reopened for you' : (d.reopenedCount ? 'Closed, reopened for ' + d.reopenedCount : 'Closed'));
        if (parent && d.forChildren && d.forChildren.length) meta.push('For ' + d.forChildren.join(', '));
        meta.push(d.postCount ? plural(d.postCount, 'post') : 'No posts yet');
        meta.push(d.postCount ? ago(d.lastPostAt) : ago(d.createdAt));
        var badges = h('span', { class: 'cd-item__badges' });
        if (d.unread) badges.appendChild(h('span', { class: 'cd-badge', text: d.unread > 99 ? '99+' : String(d.unread), 'aria-label': plural(d.unread, 'new post') }));
        if (staff && d.openReports) badges.appendChild(h('span', { class: 'cd-pill cd-pill--warn', text: d.openReports + ' reported' }));
        var item = h('button', { type: 'button', class: 'cd-item' + (active ? ' is-active' : '') + (d.unread ? ' has-new' : ''), role: 'listitem', 'data-id': d.id, onclick: function () { openDiscussion(d.id); } }, [
          h('span', { class: 'cd-tile cd-tile--sm' + (d.status === 'closed' ? ' is-closed' : ''), icon: d.status === 'closed' ? 'lock' : (d.pinned ? 'pin' : 'chat'), iconSize: 16 }),
          h('span', { class: 'cd-item__text' }, [
            h('span', { class: 'cd-item__title' }, [d.pinned && d.status !== 'closed' ? h('span', { class: 'cd-item__pin', icon: 'pin', iconSize: 12, 'aria-label': 'Pinned' }) : null, h('span', { text: d.title })]),
            h('span', { class: 'cd-item__meta', text: meta.join(' · ') })
          ]),
          badges
        ]);
        el.items.appendChild(item);
      });
    }
    function loadList() {
      if (!S.listLoaded) skeleton(el.items, 4);
      return request('GET', listUrl({ q: S.q, status: staff && S.filter !== 'all' ? S.filter : '' })).then(function (res) {
        S.list = res.discussions || [];
        S.listLoaded = true;
        if (staff) { S.canCreate = !!res.canCreate; S.visibilityOffered = res.visibilityReady !== false; if (el.newBtn) el.newBtn.hidden = !S.canCreate; }
        drawItems();
        say(plural(S.list.length, 'discussion') + '.');
        if (pending.open) { var id = pending.open; pending.open = 0; openDiscussion(id); }
        else if (!S.cur && window.matchMedia('(min-width: 861px)').matches && S.list.length && !S.autoOpened) { S.autoOpened = true; openDiscussion(S.list[0].id, true); }
      }).catch(function (err) {
        el.items.textContent = '';
        var box = h('div', { class: 'cd-empty' }, [h('span', { class: 'cd-empty__icon', icon: 'alert', iconSize: 24 }), h('p', { class: 'cd-empty__title', text: err.code === 'off' ? 'Discussions are off for this class.' : "Discussions couldn't load." }), err.code === 'off' ? null : h('p', { class: 'cd-empty__text', text: err.message })]);
        if (err.code !== 'off') box.appendChild(h('button', { type: 'button', class: 'cd-btn', onclick: function () { S.listLoaded = false; loadList(); }, text: 'Try again' }));
        el.items.appendChild(box);
      });
    }

    /* ----- one discussion ----- */
    function convEmpty() {
      stopPolling();
      S.cur = null;
      el.conv.textContent = '';
      el.conv.appendChild(h('div', { class: 'cd-empty cd-empty--conv' }, [h('span', { class: 'cd-empty__icon', icon: 'chat', iconSize: 24 }), h('p', { class: 'cd-empty__title', text: 'Pick a discussion' })]));
    }
    function openDiscussion(id, quiet) {
      stopPolling();
      S.cur = { id: id }; S.posts = []; S.more = false; S.newest = 0; S.since = 0; S.replyTo = null; S.attention = null; S.unseen = 0; S.stuck = true; S.polls = 0;
      clearPicked(); el.text = null;
      el.conv.textContent = '';
      el.conv.appendChild(h('div', { class: 'cd-conv__loading' }, [h('div', { class: 'cd-skel' }, [h('span'), h('span')]), h('div', { class: 'cd-skel' }, [h('span'), h('span')])]));
      if (!quiet) setView('conv');
      else setView('list');
      drawItems();
      return Promise.all([
        request('GET', itemUrl(id, 'state.json')),
        request('GET', itemUrl(id, 'posts.json'))
      ]).then(function (res) {
        if (!S.cur || S.cur.id !== id) return;
        S.cur = res[0].discussion;
        S.attention = res[0].attention || null;
        S.posts = res[1].posts; S.more = res[1].more; S.since = res[1].now;
        // What arrived since this person last read it is marked "New" (their own posts never are).
        S.lastRead = typeof res[1].lastRead === 'number' ? res[1].lastRead : null; S.newShown = false;
        if (S.lastRead !== null) S.posts.forEach(function (p) { p._new = !p.mine && p.id > S.lastRead; });
        S.newest = S.posts.length ? S.posts[S.posts.length - 1].id : 0;
        drawConv();
        scrollToEnd();
        startPolling();
        // What was read is no longer new in the list.
        var row = S.list.filter(function (d) { return d.id === id; })[0];
        if (row) { row.unread = 0; drawItems(); }
      }).catch(function (err) {
        el.conv.textContent = '';
        el.conv.appendChild(h('div', { class: 'cd-empty cd-empty--conv' }, [h('span', { class: 'cd-empty__icon', icon: 'alert', iconSize: 24 }), h('p', { class: 'cd-empty__title', text: "That discussion isn't available." }), h('p', { class: 'cd-empty__text', text: err.message }), h('button', { type: 'button', class: 'cd-btn', onclick: function () { S.cur = null; setView('list'); loadList(); }, text: 'Back to the list' })]));
        S.cur = null;
      });
    }

    // A small pop-up under a button: opens on press, closes on an outside press, Escape or a pick; arrow keys move between its items.
    function popMenu(trigger, pop, wrapClass) {
      var wrap = h('div', { class: wrapClass || 'cd-menu' });
      var outside = function (e) { if (!wrap.contains(e.target)) closeMenu(); };
      var closeMenu = function () { pop.hidden = true; trigger.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); };
      trigger.setAttribute('aria-haspopup', 'true'); trigger.setAttribute('aria-expanded', 'false');
      trigger.addEventListener('click', function () {
        var open = pop.hidden; pop.hidden = !open; trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) { document.addEventListener('click', outside, true); var first = pop.querySelector('button'); if (first) first.focus(); } else closeMenu();
      });
      pop.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); trigger.focus(); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          var items = [].slice.call(pop.querySelectorAll('button')), at = items.indexOf(document.activeElement);
          if (!items.length) return; e.preventDefault();
          items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1) + items.length) % items.length].focus();
        }
      });
      wrap.appendChild(trigger); wrap.appendChild(pop);
      return { el: wrap, close: closeMenu };
    }
    function menuItem(pop, close, label, fn, danger) { pop.appendChild(h('button', { type: 'button', role: 'menuitem', class: 'cd-menu__item' + (danger ? ' is-danger' : ''), text: label, onclick: function () { close(); fn(); } })); }
    // Reopen on a closed discussion: one press where there is nothing to choose, a small menu where a teacher can pick people.
    function reopenControl(asButton) {
      var d = S.cur, r = d.reopened || {};
      var trigger = asButton ? h('button', { type: 'button', class: 'cd-btn cd-btn--sm', icon: 'unlock', iconSize: 15 }, ['Reopen']) : iconAction('unlock', 'Reopen discussion', null);
      if (!r.canChoose && !r.count) { trigger.addEventListener('click', function () { act('status', { status: 'open' }, 'Discussion reopened for everyone.'); }); return trigger; }
      var pop = h('div', { class: 'cd-menu__pop', role: 'menu', hidden: true });
      var pm = popMenu(trigger, pop, 'cd-pop cd-pop--reopen');
      menuItem(pop, pm.close, 'Reopen for everyone', function () { act('status', { status: 'open' }, 'Discussion reopened for everyone.'); });
      if (r.canChoose) menuItem(pop, pm.close, 'Reopen for chosen people', openReopen);
      if (r.count) menuItem(pop, pm.close, 'Close it again for everyone', function () { act('reopen', { clearAll: true }, 'Closed again for everyone.'); }, true);
      return pm.el;
    }

    function drawConv() {
      var d = S.cur;
      el.conv.textContent = '';
      var back = iconAction('back', 'Back to discussions', function () { stopPolling(); S.cur = null; setView('list'); loadList(); }, 'cd-iconbtn cd-back');
      var tools = h('div', { class: 'cd-ch__tools' });
      if (staff && d.canModerate) {
        if (d.grading) tools.appendChild(iconAction('grade', 'Grade students', function () { openGrading(S.cur.id); }));
        tools.appendChild(iconAction('users', 'People', openMembers));
        if (d.status === 'open') tools.appendChild(iconAction('lock', 'Close discussion', confirmClose));
        else tools.appendChild(reopenControl(false));
      }
      // Details: who is in, who sees what, who opened it. Kept behind one small button so the header stays one line.
      var sub = [];
      sub.push(d.audience === 'class' ? 'Whole class' : 'Chosen students');
      if (d.parentsJoin) sub.push('Parents included');
      if (staff && d.visibility && d.visibility.studentsSee !== 'always') sub.push({ after_post: 'Classmates’ posts show after a student posts', after_grade: 'Classmates’ posts show after grades are posted', from_date: 'Classmates’ posts show from ' + (d.visibility.studentsSeeFrom ? new Date(d.visibility.studentsSeeFrom).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'a set time'), never: 'Students see only their own posts' }[d.visibility.studentsSee]);
      if (staff && d.visibility && d.visibility.parentsSee === 'own_child' && d.parentsJoin) sub.push('Parents see only their child’s posts');
      if (d.createdBy) sub.push('Opened by ' + d.createdBy);
      if (d.status === 'closed' && d.closedBy && staff) sub.push('Closed by ' + d.closedBy);
      var infoPop = h('div', { class: 'cd-menu__pop cd-info', hidden: true, role: 'group', 'aria-label': 'Details' }, [h('ul', {}, sub.map(function (t) { return h('li', { text: t }); }))]);
      var infoBtn = iconAction('info', 'Details', null);
      var info = popMenu(infoBtn, infoPop, 'cd-pop cd-pop--info');
      infoBtn.setAttribute('aria-haspopup', 'true');
      tools.appendChild(info.el);
      if (staff && d.canModerate) {
        var trigger = h('button', { type: 'button', class: 'cd-iconbtn', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': 'More for this discussion', title: 'More' });
        trigger.insertAdjacentHTML('afterbegin', icon('more'));
        var pop = h('div', { class: 'cd-menu__pop', role: 'menu', hidden: true });
        var pm = popMenu(trigger, pop, 'cd-menu');
        menuItem(pop, pm.close, 'Edit details', openEdit);
        menuItem(pop, pm.close, d.pinned ? 'Unpin from the top' : 'Pin to the top', function () { act('pin', { pinned: !d.pinned }, d.pinned ? 'Unpinned.' : 'Pinned to the top.'); });
        if (d.status === 'open') menuItem(pop, pm.close, 'Close discussion', confirmClose, true);
        else {
          menuItem(pop, pm.close, 'Reopen for everyone', function () { act('status', { status: 'open' }, 'Discussion reopened for everyone.'); });
          if (d.reopened && d.reopened.canChoose) menuItem(pop, pm.close, 'Reopen for chosen people', openReopen);
          if (d.reopened && d.reopened.count) menuItem(pop, pm.close, 'Close it again for everyone', function () { act('reopen', { clearAll: true }, 'Closed again for everyone.'); }, true);
        }
        tools.appendChild(pm.el);
      }
      var head = h('header', { class: 'cd-ch' }, [
        back,
        h('div', { class: 'cd-ch__text' }, [
          h('h2', { class: 'cd-ch__title' }, [h('span', { class: 'cd-ch__name', text: d.title, title: d.title }), el.pills = h('span', { class: 'cd-ch__pills' })]),
          d.description ? h('p', { class: 'cd-ch__desc', text: d.description, title: d.description }) : null
        ]),
        tools
      ]);
      el.conv.appendChild(head);
      drawPills();
      el.banners = h('div', { class: 'cd-banners' });
      el.conv.appendChild(el.banners);
      drawBanners();
      el.thread = h('div', { class: 'cd-thread', tabindex: '0', 'aria-label': 'Posts in ' + d.title });
      el.thread.addEventListener('scroll', function () {
        S.stuck = el.thread.scrollHeight - el.thread.scrollTop - el.thread.clientHeight < 140;
        if (S.stuck && S.unseen) { S.unseen = 0; drawNewPill(); }
      }, { passive: true });
      el.pill = h('button', { type: 'button', class: 'cd-newpill', hidden: true, onclick: function () { scrollToEnd(true); }, icon: 'down', iconSize: 14 }, ['New posts']);
      // The pill sits over the bottom of the thread, wherever the message box ends up.
      el.conv.appendChild(h('div', { class: 'cd-threadwrap' }, [el.thread, el.pill]));
      drawThread();
      drawComposer();
      setTimeout(function () { el.thread.setAttribute('aria-live', 'polite'); el.thread.setAttribute('aria-relevant', 'additions'); }, 400);
    }

    // "Closed", "Reopened for 3" (or "for you"), "Pinned" beside the title.
    function drawPills() {
      if (!el.pills) return;
      var d = S.cur, r = d.reopened || { count: 0, forMe: false };
      el.pills.textContent = '';
      if (d.status === 'closed') el.pills.appendChild(h('span', { class: 'cd-pill', text: 'Closed' }));
      if (d.status === 'closed' && (r.count || r.forMe)) el.pills.appendChild(h('span', { class: 'cd-pill cd-pill--ok', text: member && r.forMe ? 'Reopened for you' : 'Reopened for ' + Math.max(r.count, 1) }));
      if (d.pinned) el.pills.appendChild(h('span', { class: 'cd-pill cd-pill--soft', text: 'Pinned' }));
    }
    function drawBanners() {
      var d = S.cur;
      drawPills();
      el.banners.textContent = '';
      var reopened = d.reopened || { forMe: false, count: 0 };
      // Closed: staff get the status and the way to reopen; everyone else reads the reason beside the (hidden) message box.
      if (d.status === 'closed' && staff) {
        var closedBanner = h('div', { class: 'cd-banner', role: 'status', icon: 'lock', iconSize: 16 }, [h('span', { class: 'cd-banner__text', text: reopened.count ? 'Closed. Reopened for ' + plural(reopened.count, 'person', 'people') + '.' : 'Closed. Nobody can post.' })]);
        if (d.canModerate) closedBanner.appendChild(reopenControl(true));
        el.banners.appendChild(closedBanner);
      } else if (d.status === 'closed' && reopened.forMe) {
        el.banners.appendChild(h('div', { class: 'cd-banner cd-banner--ok', role: 'status', icon: 'check', iconSize: 16 }, [h('span', { class: 'cd-banner__text', text: 'A teacher reopened it for you.' })]));
      }
      // Why other people's posts aren't all shown (students and parents), in plain words.
      if (member && d.view && d.view.note) {
        var vnote = d.view.note;
        if (d.view.mode === 'from_date' && !d.view.others && d.view.from && d.view.parentsSee !== 'own_child') vnote = "Classmates' posts show on " + new Intl.DateTimeFormat(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric', timeZone: schoolZone }).format(new Date(d.view.from)) + '.';
        el.banners.appendChild(h('div', { class: 'cd-banner cd-banner--view', role: 'status', icon: 'eyeOff', iconSize: 16 }, [h('span', { class: 'cd-banner__text', text: vnote })]));
      }
      // A graded discussion (feature discussion_grading): staff see how many are graded; a student sees only their own progress.
      if (staff && d.grading) el.banners.appendChild(gradingStrip(d.grading));
      if (student && d.progress) el.banners.appendChild(progressStrip(d.progress));
      // A quiet reminder of who else is here, so nobody is surprised.
      if (member && d.parentsJoin) el.banners.appendChild(h('div', { class: 'cd-banner cd-banner--quiet', role: 'note', icon: 'users', iconSize: 14 }, [h('span', { text: student ? 'Parents are in this discussion.' : 'Students and teachers can read what you write.' })]));
      if (staff && S.attention && (S.attention.reported.length || S.attention.hidden.length)) el.banners.appendChild(attentionStrip());
    }

    /* ----- graded discussions (feature discussion_grading) ----- */
    function gradingStrip(g) {
      var text = g.enabled ? g.name + ' · ' + g.graded + ' of ' + g.total + ' graded' : 'Grading is off. Existing grades stay.';
      return h('div', { class: 'cd-banner cd-banner--grade', role: 'status', icon: 'check', iconSize: 16, title: g.enabled ? 'Graded in ' + (g.subject || 'the gradebook') + ', out of ' + g.outOf : '' }, [h('span', { class: 'cd-banner__text' }, [h('strong', { text: 'Graded: ' }), text])]);
    }
    function progressStrip(p) {
      var parts = [];
      if (p.postsNeeded > 0) parts.push(p.posts + ' of ' + p.postsNeeded + (p.postsNeeded === 1 ? ' post' : ' posts'));
      if (p.repliesNeeded > 0) parts.push(p.replies + ' of ' + p.repliesNeeded + (p.repliesNeeded === 1 ? ' reply' : ' replies'));
      var done = (p.postsNeeded <= p.posts) && (p.repliesNeeded <= p.replies);
      return h('div', { class: 'cd-banner cd-banner--grade' + (done ? ' is-done' : ''), role: 'status', icon: done ? 'check' : 'flag', iconSize: 16, title: p.summary || '' }, [h('span', { class: 'cd-banner__text' }, [h('strong', { text: 'Graded: ' }), parts.join(' · ') + (done ? ' · Done' : '')])]);
    }
    function openGrading(id) {
      var url = '/common/discussions/grading/' + id + '?embed=workspace';
      if (window.AssessmentFlow && window.AssessmentFlow.drawer) {
        window.AssessmentFlow.drawer({ title: 'Grade discussion', subtitle: S.cur ? S.cur.title : '', src: url, wide: true, keepOnEscape: true, scrimClose: false, onClose: function () { if (S.cur && S.cur.id === id) refreshAttention(); } });
      } else window.open(url, '_blank', 'noopener');
    }
    // The "Grade this discussion" part of the create and edit dialogs. `opts` come from grading-options.json; `existing` is the saved set-up.
    function gradingSection(opts, existing, defaultTitle) {
      var d0 = opts.defaults, r0 = existing ? existing.rules : d0.rules;
      var locked = Boolean(existing && existing.scored > 0);
      var wrap = h('div', { class: 'cd-grade' });
      var sw = toggleRow('Grade this discussion', 'Adds an assessment to the gradebook. Posts and replies are counted for you; you set the score.', Boolean(existing && existing.enabled));
      var body = h('div', { class: 'cd-grade__body', hidden: !(existing && existing.enabled) });
      sw.input.addEventListener('change', function () { body.hidden = !sw.input.checked; preview(); });
      var subject = h('select', { class: 'cd-input', 'aria-label': 'Subject or course' });
      subject.appendChild(h('option', { value: '', text: 'Choose a subject' }));
      opts.subjects.forEach(function (s) { var o = h('option', { value: String(s.id), text: s.name }); if (existing && existing.subjectId === s.id) o.selected = true; subject.appendChild(o); });
      var name = h('input', { type: 'text', class: 'cd-input', maxlength: '120', placeholder: defaultTitle || 'The discussion title', 'aria-label': 'Assessment name' }); name.value = existing ? existing.name : '';
      var outOf = h('input', { type: 'number', class: 'cd-input', min: '1', max: '999', step: '0.5', 'aria-label': 'Out of' }); outOf.value = String(existing ? existing.outOf : d0.outOf);
      var category = h('select', { class: 'cd-input', 'aria-label': 'Category' });
      opts.categories.forEach(function (c) { var o = h('option', { value: c, text: c }); if ((existing ? existing.category : d0.category) === c) o.selected = true; category.appendChild(o); });
      if (locked) [subject, name, outOf, category].forEach(function (c) { c.disabled = true; });
      function num(value, min, max, label) { return h('input', { type: 'number', class: 'cd-input cd-input--sm', min: String(min), max: String(max), step: '1', value: String(value), 'aria-label': label }); }
      var postsN = num(r0.postsNeeded, 0, 20, 'Posts needed'), postsS = num(r0.postsShare, 0, 100, 'Posts, percent of the grade'), repN = num(r0.repliesNeeded, 0, 50, 'Replies needed'), repS = num(r0.repliesShare, 0, 100, 'Replies, percent of the grade'), qualS = num(r0.qualityShare, 0, 100, 'Quality, percent of the grade');
      var untilSw = toggleRow('Stop counting at a set time', 'Posts after this time don’t count, and reopening the discussion won’t change that. Off: counting stops when the discussion is closed. Saved grades never change.', Boolean(existing && existing.countsUntil));
      var until = h('input', { type: 'datetime-local', class: 'cd-input', 'aria-label': 'Counts until', hidden: !(existing && existing.countsUntil) });
      untilSw.input.addEventListener('change', function () { until.hidden = !untilSw.input.checked; });
      if (existing && existing.countsUntil) { until.value = toInput(existing.countsUntil); }
      var line = h('p', { class: 'cd-grade__preview', role: 'status', 'aria-live': 'polite' });
      function rules() { return { postsNeeded: Number(postsN.value), postsShare: Number(postsS.value), repliesNeeded: Number(repN.value), repliesShare: Number(repS.value), qualityShare: Number(qualS.value) }; }
      function preview() {
        var r = rules(), total = r.postsShare + r.repliesShare + r.qualityShare, out = Number(outOf.value) || 0;
        line.classList.toggle('is-bad', total !== 100);
        if (total !== 100) { line.textContent = 'The shares add up to ' + total + '%. They must add up to 100%.'; return; }
        var needs = [];
        if (r.postsShare > 0) needs.push(plural(r.postsNeeded, 'post'));
        if (r.repliesShare > 0) needs.push(plural(r.repliesNeeded, 'reply', 'replies'));
        var pts = [[r.postsShare, 'posts'], [r.repliesShare, 'replies'], [r.qualityShare, 'quality (you mark it)']].filter(function (x) { return x[0] > 0; }).map(function (x, i) { return (Math.round(out * x[0]) / 100) + (i === 0 ? ' points' : '') + ' for ' + x[1]; });
        line.textContent = (needs.length ? 'Needs ' + needs.join(' and ') + '. ' : '') + pts.join(', ') + '.';
      }
      [postsN, postsS, repN, repS, qualS, outOf].forEach(function (c) { c.addEventListener('input', preview); });
      function row(label, a, b) { return h('div', { class: 'cd-rules__row' }, [h('span', { class: 'cd-rules__label', text: label }), a || h('span', { class: 'cd-rules__none', text: '—' }), b]); }
      body.appendChild(h('div', { class: 'cd-grid2' }, [field('Subject or course', subject), field('Assessment name', name), field('Out of', outOf), field('Category', category)]));
      if (locked) body.appendChild(h('p', { class: 'cd-field__hint', text: 'Grades are already entered, so the subject, name, out of and category are fixed.' }));
      body.appendChild(h('div', { class: 'cd-rules', role: 'group', 'aria-label': 'How it is graded' }, [
        h('div', { class: 'cd-rules__row cd-rules__head' }, [h('span', { text: 'How it is graded' }), h('span', { text: 'Needed' }), h('span', { text: '% of grade' })]),
        row('Original posts', postsN, postsS), row('Replies to classmates', repN, repS), row('Quality (you mark it)', null, qualS)]));
      body.appendChild(line);
      body.appendChild(untilSw.row); body.appendChild(until);
      wrap.appendChild(sw.row); wrap.appendChild(body);
      preview();
      return {
        el: wrap,
        value: function () {
          if (!sw.input.checked) return existing ? { on: false } : undefined;
          return { on: true, subjectId: subject.value ? Number(subject.value) : null, name: name.value, outOf: outOf.value, category: category.value, rules: rules(), countsUntil: untilSw.input.checked && until.value ? fromInput(until.value) : null };
        }
      };
    }
    // Staff: reported and hidden posts, and what to do with each.
    function attentionStrip() {
      var a = S.attention;
      var open = !!S.attentionOpen;
      var total = a.reported.length + a.hidden.length;
      var strip = h('div', { class: 'cd-attn' + (a.reported.length ? ' has-reports' : '') });
      var label = [];
      if (a.reported.length) label.push(plural(a.reported.length, 'reported post'));
      if (a.hidden.length) label.push(plural(a.hidden.length, 'hidden post'));
      var toggle = h('button', { type: 'button', class: 'cd-attn__toggle', 'aria-expanded': open ? 'true' : 'false', onclick: function () { S.attentionOpen = !S.attentionOpen; drawBanners(); }, icon: a.reported.length ? 'flag' : 'eyeOff', iconSize: 16 }, [h('strong', { text: 'Needs attention' }), h('span', { text: label.join(' · ') })]);
      strip.appendChild(toggle);
      if (open && total) {
        var ul = h('ul', { class: 'cd-attn__list' });
        a.reported.forEach(function (p) {
          ul.appendChild(h('li', {}, [
            h('div', { class: 'cd-attn__what' }, [h('strong', { text: p.author }), h('span', { text: ' · reported' + (p.reports > 1 ? ' ' + p.reports + ' times' : '') }), h('p', { text: p.text || (p.files ? plural(p.files, 'file') : '') })]),
            h('div', { class: 'cd-attn__acts' }, [
              h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Jump to post', onclick: function () { jumpTo(p.id); } }),
              h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Keep it', onclick: function () { act('dismiss', { postId: p.id }, 'Kept. The report is cleared.', refreshAttention); } }),
              h('button', { type: 'button', class: 'cd-btn cd-btn--sm cd-btn--danger', text: 'Hide', onclick: function () { openHide(p.id); } })
            ])
          ]));
        });
        a.hidden.forEach(function (p) {
          ul.appendChild(h('li', {}, [
            h('div', { class: 'cd-attn__what' }, [h('strong', { text: p.author }), h('span', { text: ' · hidden' + (p.hiddenInfo && p.hiddenInfo.by ? ' by ' + p.hiddenInfo.by : '') }), h('p', { text: p.text || (p.files ? plural(p.files, 'file') : '') })]),
            h('div', { class: 'cd-attn__acts' }, [
              h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Jump to post', onclick: function () { jumpTo(p.id); } }),
              h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Show again', onclick: function () { hidePost(p.id, false); } })
            ])
          ]));
        });
        strip.appendChild(ul);
      }
      return strip;
    }
    function refreshAttention() {
      return request('GET', itemUrl(S.cur.id, 'state.json')).then(function (res) { S.cur = res.discussion; S.attention = res.attention; drawBanners(); });
    }
    function jumpTo(id, tries) {
      var node = el.thread.querySelector('[data-post="' + id + '"]');
      if (!node) {
        // Further back than what is showing: load earlier posts (up to a few pages) until it appears.
        if (!S.more || (tries || 0) >= 8) { toast('That post is no longer in this discussion.'); return; }
        var oldest = S.posts.length ? S.posts[0].id : 0, cur = S.cur && S.cur.id;
        request('GET', itemUrl(cur, 'posts.json', { before: oldest })).then(function (res) {
          if (!S.cur || S.cur.id !== cur) return;
          var before = el.thread.scrollHeight - el.thread.scrollTop;
          S.posts = res.posts.concat(S.posts); S.more = res.more;
          drawThread();
          el.thread.scrollTop = el.thread.scrollHeight - before;
          jumpTo(id, (tries || 0) + 1);
        }).catch(function (err) { toast(err.message, 'error'); });
        return;
      }
      node.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      node.classList.add('is-flash'); setTimeout(function () { node.classList.remove('is-flash'); }, 1800);
    }

    /* ----- the thread ----- */
    function drawThread() {
      el.thread.textContent = '';
      if (S.more) el.thread.appendChild(earlierButton());
      var lastDay = '';
      if (!S.posts.length) el.thread.appendChild(h('div', { class: 'cd-empty cd-empty--thread' }, [h('p', { class: 'cd-empty__title', text: S.cur.canPost ? 'No posts yet. Say hello.' : 'No posts yet.' })]));
      var newMarked = false;
      S.posts.forEach(function (p) {
        var k = dayKey(new Date(p.at));
        if (k !== lastDay) { el.thread.appendChild(h('div', { class: 'cd-day', role: 'separator' }, [h('span', { text: dayLabel(p.at) })])); lastDay = k; }
        if (p._new && !newMarked) { newMarked = true; el.thread.appendChild(h('div', { class: 'cd-day cd-day--new', role: 'separator', 'data-new-line': '1' }, [h('span', { text: 'New' })])); }
        el.thread.appendChild(postNode(p));
      });
      S.newShown = newMarked;
      S.lastDay = lastDay;
    }
    function earlierButton() {
      return h('div', { class: 'cd-earlier' }, [h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Load earlier posts', onclick: function (e) {
        var btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Loading…';
        var oldest = S.posts.length ? S.posts[0].id : 0;
        request('GET', itemUrl(S.cur.id, 'posts.json', { before: oldest })).then(function (res) {
          var before = el.thread.scrollHeight - el.thread.scrollTop;
          S.posts = res.posts.concat(S.posts); S.more = res.more;
          drawThread();
          el.thread.scrollTop = el.thread.scrollHeight - before;
        }).catch(function (err) { btn.disabled = false; btn.textContent = 'Load earlier posts'; toast(err.message, 'error'); });
      } })]);
    }
    function avatar(p) { return h('span', { class: 'cd-avatar' + (p.authorRole === 'staff' ? ' is-staff' : ''), 'aria-hidden': 'true', text: p.initials || '?' }); }

    function postNode(p) {
      var d = S.cur;
      var cls = 'cd-post' + (p.deleted ? ' is-deleted' : '') + (p.mine ? ' is-mine' : '') + (p._new ? ' is-new' : '') + (p.hidden ? (staff ? ' is-hidden-staff' : ' is-hidden') : '') + (p.reports ? ' is-reported' : '');
      var node = h('article', { class: cls, 'data-post': p.id, tabindex: '-1' });
      if (p.hidden && !staff) {
        node.appendChild(avatar(p));
        node.appendChild(h('div', { class: 'cd-post__main' }, [
          h('div', { class: 'cd-post__head' }, [h('strong', { class: 'cd-post__name', text: p.author }), h('time', { datetime: p.at, text: clock(p.at) })]),
          h('p', { class: 'cd-hiddenline', icon: 'eyeOff', iconSize: 14 }, ['Hidden by a teacher.'])
        ]));
        return node;
      }
      var head = h('div', { class: 'cd-post__head' }, [
        h('strong', { class: 'cd-post__name', text: p.author }),
        p.authorRole === 'staff' ? h('span', { class: 'cd-role', text: 'Teacher' }) : null,
        p.authorNote ? h('span', { class: 'cd-note', text: p.authorNote }) : null,
        h('time', { datetime: p.at, title: MT ? MT.formatDateTime(p.at) : new Date(p.at).toLocaleString(), text: clock(p.at) }),
        p._new ? h('span', { class: 'cd-newtag', text: 'New' }) : null,
        p.audience ? h('span', { class: 'cd-pill cd-pill--soft cd-audtag', icon: 'lock', iconSize: 11, text: staff ? 'Only ' + p.audience.name : 'Just for you' }) : null,
        staff && p.reports ? h('span', { class: 'cd-pill cd-pill--warn', text: p.reports > 1 ? p.reports + ' reports' : 'Reported' }) : null
      ]);
      var main = h('div', { class: 'cd-post__main' }, [head]);
      if (p.deleted && staff) main.appendChild(h('p', { class: 'cd-hiddenline cd-hiddenline--staff', icon: 'trash', iconSize: 14 }, ['Deleted by the author. Only staff see it.']));
      if (p.hidden && staff) {
        var info = p.hiddenInfo || {};
        main.appendChild(h('p', { class: 'cd-hiddenline cd-hiddenline--staff', icon: 'eyeOff', iconSize: 14, title: 'Students and parents see only that it was hidden.' }, ['Hidden by ' + (info.by || 'a teacher') + (info.at ? ' · ' + ago(info.at) : '') + (info.reason ? '. Reason: ' + info.reason : '') + '.']));
      }
      if (p.replyTo) {
        var jump = function () { jumpTo(p.replyTo.id); };
        main.appendChild(h('blockquote', { class: 'cd-quote', 'data-jump': p.replyTo.id, role: 'link', tabindex: '0', 'aria-label': 'In reply to ' + p.replyTo.author + '. Go to that post.', onclick: jump, onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(); } } }, [
          h('span', { class: 'cd-quote__who', icon: 'reply', iconSize: 12 }, [p.replyTo.restricted ? 'In reply to a post' : 'In reply to ' + p.replyTo.author]),
          h('span', { class: 'cd-quote__text' + (p.replyTo.restricted ? ' is-restricted' : ''), text: p.replyTo.restricted ? p.replyTo.restricted : (p.replyTo.hidden && !staff ? 'This post was hidden.' : (p.replyTo.text || 'A file')) })
        ]));
      }
      if (p.body) { var body = h('div', { class: 'cd-post__body' }); body.appendChild(linkified(p.body)); main.appendChild(body); }
      if (p.files && p.files.length) main.appendChild(filesNode(p.files));
      var acts = h('div', { class: 'cd-post__acts' });
      if (d.canPost && !p.hidden && !p.deleted && (staff || d.allowReplies)) acts.appendChild(iconAction('reply', 'Reply', function () { setReply(p); }, 'cd-act cd-act--reply', { 'aria-label': 'Reply to ' + p.author, iconSize: 15 }));
      if (p.canDelete) acts.appendChild(iconAction('trash', 'Delete', function () { confirmDelete(p); }, 'cd-act', { 'aria-label': 'Delete your post', iconSize: 15 }));
      if (member && !p.mine && !p.hidden) acts.appendChild(iconAction('flag', 'Report', function () { openReport(p); }, 'cd-act', { 'data-report': p.id, iconSize: 15 }));
      if (staff && d.canModerate) {
        if (p.hidden) acts.appendChild(iconAction('eye', 'Show again', function () { hidePost(p.id, false); }, 'cd-act', { iconSize: 15 }));
        else acts.appendChild(iconAction('eyeOff', 'Hide', function () { openHide(p.id); }, 'cd-act cd-act--danger', { iconSize: 15 }));
        if (p.reports && !p.hidden) acts.appendChild(iconAction('check', 'Keep it', function () { act('dismiss', { postId: p.id }, 'Kept. The report is cleared.', function () { return refreshAttention().then(function () { return pollNow(); }); }); }, 'cd-act', { iconSize: 15 }));
      }
      if (acts.children.length) main.appendChild(acts);
      node.appendChild(avatar(p));
      node.appendChild(main);
      return node;
    }

    // A link to a video or recording works for a few minutes (a signed address). If playback stops after that, ask for a fresh one and carry on
    // from the same second, once per minute at most.
    function renewOnExpiry(media, url) {
      var last = 0;
      media.addEventListener('error', function () {
        if (Date.now() - last < 60000) return;
        last = Date.now();
        var at = media.currentTime || 0, wasPlaying = !media.paused;
        media.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'r=' + Date.now();
        media.addEventListener('loadedmetadata', function () { try { media.currentTime = at; } catch (e) { /* not seekable yet */ } if (wasPlaying) { var p = media.play(); if (p && p.catch) p.catch(function () {}); } }, { once: true });
        media.load();
      });
    }
    // Pictures keep their shape before they load (width and height known from the server), so the thread never jumps when one arrives.
    var PIC_W = 260, PIC_H = 200;
    function picBox(f) {
      var w = Number(f.width) || 0, hh = Number(f.height) || 0;
      if (!w || !hh) return { w: 220, h: 165 };
      var scale = Math.min(1, PIC_W / w, PIC_H / hh);
      return { w: Math.max(40, Math.round(w * scale)), h: Math.max(40, Math.round(hh * scale)) };
    }
    function filesNode(list) {
      var wrap = h('div', { class: 'cd-files' });
      list.forEach(function (f) {
        if (f.kind === 'image' && f.thumb) {
          var box = picBox(f);
          wrap.appendChild(h('a', { class: 'cd-img', href: f.url, target: '_blank', rel: 'noopener noreferrer', title: f.name, 'aria-label': 'Open picture ' + f.name, style: 'width:' + box.w + 'px;aspect-ratio:' + box.w + '/' + box.h }, [h('img', { src: f.thumb, alt: f.name, loading: 'lazy', decoding: 'async', width: String(box.w), height: String(box.h) })]));
        } else if (f.kind === 'video') {
          // Nothing is fetched until play is pressed (preload none); the poster is a small picture.
          var video = h('video', { class: 'cd-video', controls: true, preload: 'none', playsinline: true, poster: f.thumb || null, 'aria-label': 'Video ' + f.name }, [h('source', { src: f.url, type: f.type || 'video/mp4' })]);
          renewOnExpiry(video, f.url);
          wrap.appendChild(h('figure', { class: 'cd-media' }, [video, h('figcaption', {}, [h('span', { class: 'cd-file__name', text: f.name }), h('span', { class: 'cd-file__size', text: ' · ' + size(f.size) })])]));
        } else if (f.kind === 'audio') {
          var audio = h('audio', { class: 'cd-audio', controls: true, preload: 'none', 'aria-label': 'Recording ' + f.name }, [h('source', { src: f.url, type: f.type || 'audio/mpeg' })]);
          renewOnExpiry(audio, f.url);
          wrap.appendChild(h('figure', { class: 'cd-media cd-media--audio' }, [audio, h('figcaption', {}, [h('span', { class: 'cd-file__name', text: f.name }), h('span', { class: 'cd-file__size', text: ' · ' + size(f.size) })])]));
        } else {
          wrap.appendChild(h('a', { class: 'cd-file', href: f.url, target: '_blank', rel: 'noopener noreferrer', download: f.name, title: f.name }, [
            h('span', { class: 'cd-file__icon', icon: 'file', iconSize: 18 }),
            h('span', { class: 'cd-file__text' }, [h('span', { class: 'cd-file__name', text: f.name }), h('span', { class: 'cd-file__size', text: extOf(f.name).slice(1).toUpperCase() + ' · ' + size(f.size) })])
          ]));
        }
      });
      return wrap;
    }

    function scrollToEnd(smooth) {
      if (!el.thread) return;
      var go = function () { el.thread.scrollTo({ top: el.thread.scrollHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' }); };
      go();
      requestAnimationFrame(go);
      setTimeout(go, 120); // pictures settle
      S.unseen = 0; drawNewPill();
    }
    function drawNewPill() { if (!el.pill) return; el.pill.hidden = !S.unseen; if (S.unseen) el.pill.lastChild.textContent = S.unseen === 1 ? '1 new post' : S.unseen + ' new posts'; }

    // Adds what a poll or a send brought, keeping the place in the thread.
    function applyPosts(res, mine) {
      if (!S.cur) return;
      var changed = false, added = 0;
      res.posts.forEach(function (p) {
        // A post its author deleted: gone for everyone but staff (who see it greyed, replaced in place below).
        if (p.deleted && !staff && p.author === undefined) {
          for (var k = S.posts.length - 1; k >= 0; k--) { if (S.posts[k].id === p.id) { S.posts.splice(k, 1); break; } }
          var gone = el.thread.querySelector('[data-post="' + p.id + '"]'); if (gone) { gone.remove(); changed = true; }
          return;
        }
        var at = -1;
        for (var i = S.posts.length - 1; i >= 0; i--) { if (S.posts[i].id === p.id) { at = i; break; } }
        if (at >= 0) { p._new = S.posts[at]._new; S.posts[at] = p; var old = el.thread.querySelector('[data-post="' + p.id + '"]'); if (old) old.replaceWith(postNode(p)); changed = true; }
        else if (p.id > S.newest) {
          p._new = !p.mine;
          S.posts.push(p); S.newest = p.id; added++;
          if (S.posts.length === 1) drawThread(); else appendPost(p);
          changed = true;
        }
      });
      if (added) {
        var listed = S.list.filter(function (d) { return S.cur && d.id === S.cur.id; })[0];
        if (listed) { listed.postCount += added; listed.lastPostAt = res.posts[res.posts.length - 1].at; }
        var lastMine = res.posts.some(function (p) { return p.mine; });
        if (S.stuck || mine || lastMine) scrollToEnd(true);
        else { S.unseen += res.posts.filter(function (p) { return !p.mine; }).length; drawNewPill(); }
      }
      return changed;
    }
    function appendPost(p) {
      var k = dayKey(new Date(p.at));
      var empty = el.thread.querySelector('.cd-empty--thread'); if (empty) empty.remove();
      if (k !== S.lastDay) { el.thread.appendChild(h('div', { class: 'cd-day', role: 'separator' }, [h('span', { text: dayLabel(p.at) })])); S.lastDay = k; }
      if (p._new && !S.newShown) { S.newShown = true; el.thread.appendChild(h('div', { class: 'cd-day cd-day--new', role: 'separator', 'data-new-line': '1' }, [h('span', { text: 'New' })])); }
      el.thread.appendChild(postNode(p));
    }

    /* ----- polling: only while a discussion is open and its tab is showing ----- */
    function startPolling() { stopPolling(); S.pollTimer = setInterval(function () { if (!document.hidden) pollNow(); }, POLL_MS); }
    function stopPolling() { if (S.pollTimer) clearInterval(S.pollTimer); S.pollTimer = null; }
    function pollNow() {
      // The page was switched away (its root left the document): the timer stops (show() starts it again if the root returns).
      if (!root.isConnected) { stopPolling(); return Promise.resolve(); }
      if (!S.cur || S.polling) return Promise.resolve();
      S.polling = true;
      var id = S.cur.id;
      return request('GET', itemUrl(id, 'posts.json', { after: S.newest, since: S.since })).then(function (res) {
        if (!S.cur || S.cur.id !== id) return;
        S.since = res.now;
        var was = S.cur.status + '|' + S.cur.canPost + '|' + S.cur.muted + '|' + JSON.stringify(S.cur.reopened || null);
        S.cur.status = res.state.status; S.cur.canPost = res.state.canPost; S.cur.muted = res.state.muted;
        if (res.state.reopened) S.cur.reopened = Object.assign({}, S.cur.reopened, res.state.reopened);
        if (student && res.state.progress !== undefined) {
          var progressChanged = JSON.stringify(S.cur.progress || null) !== JSON.stringify(res.state.progress || null);
          S.cur.progress = res.state.progress;
          if (progressChanged) drawBanners();
        }
        // What this person may see of other posts changed (they posted, grades were posted, the time came, a teacher changed it): start the thread again.
        var viewKey = function (v) { return v ? [v.others, v.mode, v.from, v.parentsSee].join('|') : ''; };
        var viewChanged = res.view && viewKey(res.view) !== viewKey(S.cur.view);
        if (res.view) S.cur.view = Object.assign({}, S.cur.view, res.view);
        if (viewChanged) { drawBanners(); return reloadThread(); }
        applyPosts(res, false);
        if (was !== S.cur.status + '|' + S.cur.canPost + '|' + S.cur.muted + '|' + JSON.stringify(S.cur.reopened || null)) { drawBanners(); drawComposer(); }
        S.polls += 1;
        if (staff && S.polls % 3 === 0) return refreshAttention();
        if (res.more) { S.polling = false; return pollNow(); }
      }).catch(function (err) {
        if (err.status === 404 || err.status === 403) { stopPolling(); toast(err.message || "That discussion isn't available any more.", 'error'); S.cur = null; setView('list'); loadList(); }
      }).then(function () { S.polling = false; });
    }
    function reloadThread() {
      var id = S.cur.id;
      return request('GET', itemUrl(id, 'posts.json')).then(function (res) {
        if (!S.cur || S.cur.id !== id) return;
        S.posts = res.posts; S.more = res.more; S.since = res.now; S.lastRead = null;
        S.newest = S.posts.length ? S.posts[S.posts.length - 1].id : 0;
        S.posts.forEach(function (p) { p._new = false; });
        drawThread(); scrollToEnd();
        S.cur.view = res.view || S.cur.view; drawBanners();
      });
    }
    function onVisible() { if (!document.hidden && S.cur && root.isConnected) pollNow(); }
    document.addEventListener('visibilitychange', onVisible);

    /* ----- the composer ----- */
    // Files not sent yet are cancelled (their upload stopped and removed), whatever state they were in.
    function clearPicked(keepSent) {
      S.pickedFiles.forEach(function (f) { if (f.preview) URL.revokeObjectURL(f.preview); if (!keepSent && f.job) f.job.cancel(); });
      S.pickedFiles = [];
    }
    function setReply(p) {
      S.replyTo = { id: p.id, author: p.author, text: (p.body || (p.files && p.files.length ? 'A file' : '')).slice(0, 100) };
      // Where students don't see each other's posts, a teacher's reply to a student goes to that student only (change it in the box).
      S.replyAudience = false;
      if (staff && el.audience && S.cur.visibility && S.cur.visibility.studentsSee !== 'always' && p.authorRole === 'student' && p.authorId) { el.audience.value = String(p.authorId); S.audienceChoice = el.audience.value; S.replyAudience = true; }
      drawReply(); if (el.text) el.text.focus();
    }
    function drawReply() {
      if (!el.replyBox) return;
      el.replyBox.textContent = '';
      el.replyBox.hidden = !S.replyTo;
      if (!S.replyTo) return;
      el.replyBox.appendChild(h('span', { class: 'cd-replying__icon', icon: 'reply', iconSize: 15 }));
      el.replyBox.appendChild(h('span', { class: 'cd-replying__text' }, [h('strong', { text: 'Replying to ' + S.replyTo.author }), h('span', { text: S.replyTo.text })]));
      el.replyBox.appendChild(svgBtn('x', 'Cancel reply', function () { S.replyTo = null; drawReply(); }));
    }
    function drawComposer() {
      var old = el.conv.querySelector('.cd-composer'); if (old) old.remove();
      if (el.emojiApi) { el.emojiApi.close(false); el.emojiApi = null; }
      var kept = el.text ? el.text.value : '';
      var d = S.cur;
      var box = h('div', { class: 'cd-composer' });
      if (!d.canPost) {
        // One quiet line saying why: the message box is not drawn.
        var r = d.reopened || {};
        var why = d.status === 'closed' ? (staff ? 'Closed. Reopen it to post.' : (r.count ? 'Closed for you. Reopened for ' + plural(r.count, 'person', 'people') + '.' : 'Closed. You can read it.')) : (member && d.muted ? 'Your posting is paused.' : (member && !d.allowReplies ? 'Only teachers post here.' : "You can't post here."));
        box.classList.add('is-off');
        box.appendChild(h('p', { class: 'cd-composer__off', role: 'status', icon: 'lock', iconSize: 14 }, [why]));
        el.conv.appendChild(box);
        el.text = null; el.sendBtn = null; el.replyBox = null; el.picks = null; el.err = null;
        return;
      }
      el.replyBox = h('div', { class: 'cd-replying', hidden: true });
      el.picks = h('div', { class: 'cd-picks', hidden: true });
      el.fileInput = h('input', { type: 'file', class: 'cd-sr', multiple: true, accept: ENDINGS.join(','), tabindex: '-1', 'aria-hidden': 'true' });
      el.audience = null;
      el.fileInput.addEventListener('change', function () { addFiles([].slice.call(el.fileInput.files)); el.fileInput.value = ''; });
      // At least two lines, growing to eight; the limit is counted in characters (an emoji is one), so there is no maxlength.
      el.text = h('textarea', { class: 'cd-text', rows: '2', placeholder: member ? 'Write a message' : 'Write a message to the discussion', 'aria-label': 'Message', enterkeyhint: 'enter', autocapitalize: 'sentences' });
      el.count = h('span', { class: 'cd-count', 'aria-live': 'off' });
      el.err = h('p', { class: 'cd-composer__err', role: 'alert', hidden: true });
      el.progress = h('div', { class: 'cd-progress', hidden: true, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [h('span')]);
      el.sendBtn = h('button', { type: 'button', class: 'cd-btn cd-btn--primary cd-send', disabled: true, onclick: send, icon: 'send', iconSize: 16, title: 'Send (' + (IS_MAC ? '⌘ Enter' : 'Ctrl+Enter') + ')', 'aria-keyshortcuts': 'Control+Enter Meta+Enter' }, [h('span', { class: 'cd-send__label', text: 'Send' })]);
      el.attachBtn = d.allowFiles ? iconAction('clip', 'Add pictures, videos or files', function () { el.fileInput.click(); }, 'cd-iconbtn cd-attachbtn') : null;
      el.emojiBtn = iconAction('smile', 'Add an emoji', null, 'cd-iconbtn cd-emojibtn');
      el.asChild = null;
      if (parent && d.children && d.children.length > 1) {
        el.asChild = h('select', { class: 'cd-select', 'aria-label': 'Post as' });
        d.children.forEach(function (c) { var o = h('option', { value: String(c.id), text: 'Parent of ' + c.name }); if (c.id === d.childId) o.selected = true; el.asChild.appendChild(o); });
      } else if (parent && d.children && d.children.length === 1) {
        el.asChild = h('span', { class: 'cd-asline', text: 'Parent of ' + d.children[0].name, title: 'Posting as Parent of ' + d.children[0].name });
      }
      // A teacher's post is for everyone, or only for one student (with their parents and staff).
      if (staff && d.visibilityReady) {
        el.audience = h('select', { class: 'cd-select cd-audience', 'aria-label': 'Who can see this post' }, [h('option', { value: '', text: 'Visible to everyone' })]);
        loadAudience();
        el.audience.addEventListener('change', function () { S.audienceChoice = el.audience.value; });
      }
      var foot = h('div', { class: 'cd-composer__foot' }, [
        h('div', { class: 'cd-composer__tools' }, [el.attachBtn, el.emojiBtn, el.asChild, el.audience]),
        h('div', { class: 'cd-composer__send' }, [el.count, h('span', { class: 'cd-hint', text: IS_MAC ? '⌘ Enter' : 'Ctrl+Enter' }), el.sendBtn])
      ]);
      el.compose = h('div', { class: 'cd-compose' }, [el.text, foot]);
      [el.replyBox, el.picks, el.progress, el.compose, el.err, el.fileInput].forEach(function (n) { box.appendChild(n); });
      el.conv.appendChild(box);
      var resize = function () { el.text.style.height = 'auto'; el.text.style.height = Math.min(el.text.scrollHeight + 2, el.text.__max || 400) + 'px'; };
      // The text area's own limits, in pixels, from its eight-line cap: read once it is on the page.
      var lineCap = function () { var cs = getComputedStyle(el.text); var line = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.5); el.text.__max = Math.round(line * 8 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 2); };
      lineCap();
      var enforce = function () {
        var v = el.text.value;
        if (v.length > d.limits.chars && chars(v) > d.limits.chars) { el.text.value = clipChars(v, d.limits.chars); try { el.text.setSelectionRange(el.text.value.length, el.text.value.length); } catch (e) { /* not focused */ } }
        var left = d.limits.chars - chars(el.text.value);
        el.count.textContent = left < 400 ? left + ' left' : '';
      };
      var composing = false;
      el.text.addEventListener('compositionstart', function () { composing = true; });
      el.text.addEventListener('compositionend', function () { composing = false; enforce(); resize(); update(); });
      el.text.addEventListener('input', function () { if (!composing) enforce(); resize(); update(); });
      el.text.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
        else if (e.key === 'Escape' && S.replyTo) { S.replyTo = null; drawReply(); }
      });
      // The emoji picker is a small separate file, fetched the first time the button is pressed (nothing loads while the page is idle).
      var firstPress = function () {
        el.emojiBtn.removeEventListener('click', firstPress);
        loadEmoji().then(function (E) {
          if (!el.emojiBtn.isConnected) return;
          el.emojiApi = E.attach({ button: el.emojiBtn, area: el.text, host: el.compose });
          el.emojiApi.open();
        }).catch(function (err) { el.emojiBtn.addEventListener('click', firstPress); setErr(err.message); });
      };
      el.emojiBtn.addEventListener('click', firstPress);
      // Drop files anywhere on the conversation.
      if (d.allowFiles) {
        var over = 0;
        el.conv.ondragenter = function (e) { if (e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { over++; el.conv.classList.add('is-drop'); } };
        el.conv.ondragover = function (e) { if (el.conv.classList.contains('is-drop')) e.preventDefault(); };
        el.conv.ondragleave = function () { over = Math.max(0, over - 1); if (!over) el.conv.classList.remove('is-drop'); };
        el.conv.ondrop = function (e) { over = 0; el.conv.classList.remove('is-drop'); if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); addFiles([].slice.call(e.dataTransfer.files)); } };
      }
      el.text.addEventListener('paste', function (e) {
        var items = (e.clipboardData && e.clipboardData.files) ? [].slice.call(e.clipboardData.files) : [];
        if (items.length && d.allowFiles) { e.preventDefault(); addFiles(items); }
      });
      if (kept) { el.text.value = kept; enforce(); resize(); }
      drawReply(); drawPicks(); update();
    }
    var emojiReady = null;
    function loadEmoji() {
      if (window.ManagiraDiscussionEmoji) return Promise.resolve(window.ManagiraDiscussionEmoji);
      if (!emojiReady) emojiReady = new Promise(function (resolve, reject) {
        var tag = document.createElement('script'); tag.src = emojiScript; tag.async = true;
        tag.onload = function () { resolve(window.ManagiraDiscussionEmoji); };
        tag.onerror = function () { emojiReady = null; reject(new Error("Emoji couldn't load. Reload the page and try again.")); };
        document.head.appendChild(tag);
      });
      return emojiReady;
    }
    // Send waits only for files still travelling; typing and everything else carry on meanwhile.
    function busyFiles() { return S.pickedFiles.some(function (f) { return f.status === 'preparing' || f.status === 'uploading' || f.status === 'checking'; }); }
    function readyFiles() { return S.pickedFiles.filter(function (f) { return f.status === 'ready'; }); }
    function update() {
      if (!el.sendBtn || !el.text) return;
      var hasWords = !!el.text.value.trim(), ready = readyFiles().length;
      el.sendBtn.disabled = S.sending || busyFiles() || !(hasWords || ready);
      var label = el.sendBtn.querySelector('.cd-send__label');
      if (label && !S.sending) label.textContent = busyFiles() ? 'Uploading…' : 'Send';
    }
    function setErr(text) { if (!el.err) return; el.err.hidden = !text; el.err.textContent = text || ''; }
    var nextFileId = 1;
    function addFiles(list) {
      var d = S.cur, lim = d.limits, problems = [];
      loadUploader().then(function (U) {
        list.forEach(function (f) {
          if (S.pickedFiles.length >= lim.files) { problems.push('Add up to ' + lim.files + ' files to one post.'); return; }
          var bad = U.problem(f);
          if (bad) { problems.push(bad); return; }
          var item = { id: nextFileId++, file: f, name: f.name, size: f.size, kind: U.kindOf(f.name), status: 'preparing', progress: 0, preview: null };
          item.job = U.send(item, {
            start: itemUrl(S.cur.id, 'uploads/start'),
            complete: function (id) { return itemUrl(S.cur.id, 'uploads/' + id + '/complete'); },
            poster: function (id) { return itemUrl(S.cur.id, 'uploads/' + id + '/poster'); },
            cancel: function (id) { return itemUrl(S.cur.id, 'uploads/' + id + '/cancel'); }
          }, function () { drawPicks(); update(); });
          item.job.promise.catch(function (err) {
            if (err && err.cancelled) return;
            item.status = 'error'; item.error = err.message; drawPicks(); update();
          });
          S.pickedFiles.push(item);
        });
        setErr(problems.slice(0, 2).join(' '));
        drawPicks(); update();
      }).catch(function (err) { setErr(err.message); });
    }
    function removeFile(item) {
      if (item.job) item.job.cancel();
      if (item.preview) URL.revokeObjectURL(item.preview);
      var at = S.pickedFiles.indexOf(item); if (at >= 0) S.pickedFiles.splice(at, 1);
      drawPicks(); update(); setErr('');
    }
    function fileGlyph(kind) { return kind === 'video' ? 'play' : kind === 'audio' ? 'audio' : 'file'; }
    function drawPicks() {
      if (!el.picks || !el.picks.isConnected) return;
      el.picks.textContent = '';
      el.picks.hidden = !S.pickedFiles.length;
      S.pickedFiles.forEach(function (it) {
        var state = it.status === 'error' ? it.error : it.status === 'ready' ? size(it.size) : it.status === 'preparing' ? 'Getting ready…' : it.status === 'checking' ? 'Checking…' : Math.round((it.progress || 0) * 100) + '%';
        var thumb = it.preview ? h('img', { src: it.preview, alt: '' }) : h('span', { class: 'cd-pick__icon', icon: fileGlyph(it.kind), iconSize: 20 });
        var bar = h('span', { class: 'cd-pick__bar', role: 'progressbar', 'aria-label': 'Sending ' + it.name, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round((it.progress || 0) * 100)), hidden: it.status === 'ready' || it.status === 'error' }, [h('span', { style: 'width:' + Math.max(3, Math.round((it.progress || 0) * 100)) + '%' })]);
        el.picks.appendChild(h('div', { class: 'cd-pick is-' + it.status }, [
          thumb,
          h('span', { class: 'cd-pick__text' }, [h('span', { class: 'cd-pick__name', text: it.name }), h('span', { class: 'cd-pick__size', text: state }), bar]),
          svgBtn('x', (it.status === 'ready' || it.status === 'error' ? 'Remove ' : 'Cancel ') + it.name, function () { removeFile(it); }, 'cd-iconbtn cd-iconbtn--sm')
        ]));
      });
    }
    function send() {
      if (S.sending || !S.cur) return;
      var text = el.text.value.trim();
      var ready = readyFiles();
      if ((!text && !ready.length) || busyFiles()) return;
      var form = new FormData();
      form.append('body', text);
      if (S.replyTo) form.append('replyTo', String(S.replyTo.id));
      if (parent && el.asChild) form.append('childId', el.asChild.value || String(S.cur.childId || ''));
      if (el.audience && el.audience.value) form.append('audienceStudentId', el.audience.value);
      ready.forEach(function (it) { form.append('uploadIds', String(it.uploadId)); });
      S.sending = true; setErr(''); update();
      var label = el.sendBtn.querySelector('.cd-send__label');
      label.textContent = 'Sending…';
      el.text.readOnly = true;
      var id = S.cur.id;
      request('POST', itemUrl(id, 'post'), { form: form, timeout: 60000 }).then(function () {
        el.text.value = ''; el.text.style.height = ''; el.count.textContent = '';
        // The files that were sent belong to the post now; any that failed stay to be removed.
        S.pickedFiles = S.pickedFiles.filter(function (f) { if (f.status === 'ready') { if (f.preview) URL.revokeObjectURL(f.preview); return false; } return true; });
        drawPicks(); S.replyTo = null; drawReply(); if (el.audience && !S.replyAudience) { el.audience.value = ''; S.audienceChoice = ''; }
        var row = S.list.filter(function (d) { return d.id === id; })[0];
        if (row) { row.postCount += 1; row.lastPostAt = new Date().toISOString(); drawItems(); }
        return pollNow().then(function () { scrollToEnd(true); });
      }).catch(function (err) {
        setErr(err.message);
        if (err.code === 'closed') { pollNow(); }
      }).then(function () {
        S.sending = false; if (el.text) { el.text.readOnly = false; el.text.focus(); }
        update();
      });
    }

    // Staff: the students a post can be sent to alone (loaded once, only where "who sees what" exists).
    function loadAudience() {
      var fill = function (list) {
        list.forEach(function (st) { el.audience.appendChild(h('option', { value: String(st.id), text: 'Only ' + st.name })); });
        if (S.audienceChoice) el.audience.value = S.audienceChoice;
      };
      if (S.audienceList && S.audienceFor === S.cur.id) { fill(S.audienceList); return; }
      request('GET', itemUrl(S.cur.id, 'members.json')).then(function (res) {
        S.audienceFor = S.cur.id;
        S.audienceList = (res.students || []).filter(function (st) { return st.state !== 'removed'; });
        if (el.audience && el.audience.isConnected) fill(S.audienceList);
      }).catch(function () {});
    }

    /* ----- moderation ----- */
    function act(path, body, okText, after) {
      return request('POST', itemUrl(S.cur.id, path), { json: body }).then(function () {
        if (okText) toast(okText);
        return request('GET', itemUrl(S.cur.id, 'state.json')).then(function (res) {
          S.cur = res.discussion; S.attention = res.attention; drawConvHeaderOnly();
          return pollNow();
        }).then(function () { if (after) return after(); });
      }).catch(function (err) { toast(err.message, 'error'); });
    }
    function drawConvHeaderOnly() {
      // Header, banners and composer follow the discussion's new state; the thread stays where it is.
      var scroll = el.thread ? el.thread.scrollTop : 0, stuck = S.stuck;
      var posts = S.posts;
      drawConv();
      S.posts = posts;
      el.thread.scrollTop = scroll; S.stuck = stuck;
      var row = S.list.filter(function (d) { return d.id === S.cur.id; })[0];
      if (row) { row.status = S.cur.status; row.pinned = S.cur.pinned; row.title = S.cur.title; drawItems(); }
    }
    function hidePost(postId, hidden, reason) {
      return request('POST', itemUrl(S.cur.id, 'hide'), { json: { postId: postId, hidden: hidden, reason: reason || '' } }).then(function () {
        toast(hidden ? 'Post hidden. Nobody else sees it.' : 'Post shown again.');
        return refreshAttention().then(pollNow);
      }).catch(function (err) { toast(err.message, 'error'); });
    }

    /* ----- pop-ups (the shared look in dialogs.css; they start below the app header) ----- */
    function openDialog(opts) {
      closeDialog();
      var overlay = h('div', { class: 'dlg-overlay cd-overlay' });
      var header = document.getElementById('top-header');
      if (header && header.offsetHeight) { overlay.style.top = header.offsetHeight + 'px'; overlay.style.setProperty('--cd-top', header.offsetHeight + 'px'); }
      var titleId = 'cd-dlg-' + Math.random().toString(36).slice(2, 8);
      var dlg = h('div', { class: 'dlg dlg--' + (opts.size || 'md') + ' cd-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId });
      var closeBtn = h('button', { type: 'button', class: 'dlg-close', 'aria-label': 'Close', onclick: closeDialog });
      closeBtn.insertAdjacentHTML('afterbegin', icon('x'));
      dlg.appendChild(h('div', { class: 'dlg-head' }, [h('h3', { class: 'dlg-title', id: titleId, text: opts.title }), closeBtn]));
      var body = h('div', { class: 'dlg-body' });
      dlg.appendChild(body);
      var foot = h('div', { class: 'dlg-foot' });
      dlg.appendChild(foot);
      overlay.appendChild(dlg);
      var opener = document.activeElement;
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay && !opts.sticky) closeDialog(); });
      var onKey = function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); closeDialog(); }
        else if (e.key === 'Tab') {
          var f = [].slice.call(dlg.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(function (n) { return !n.disabled && n.offsetParent !== null; });
          if (!f.length) return;
          var first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      };
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      S.dialog = { overlay: overlay, onKey: onKey, opener: opener };
      return { body: body, foot: foot, dlg: dlg, close: closeDialog };
    }
    function closeDialog() {
      if (!S.dialog) return;
      document.removeEventListener('keydown', S.dialog.onKey, true);
      S.dialog.overlay.remove();
      var o = S.dialog.opener; S.dialog = null;
      if (o && o.focus && o.isConnected) o.focus();
    }
    function field(label, control, hint) {
      var id = 'cd-f-' + Math.random().toString(36).slice(2, 8);
      if (control.setAttribute) control.setAttribute('id', id);
      return h('div', { class: 'cd-field' }, [h('div', { class: 'cd-field__head' }, [h('label', { for: id, text: label }), hint ? tip(hint) : null]), control]);
    }
    // A heading with the same (i) tip, for a group of controls that has no single input to point at.
    function groupHead(label, hint) { return h('div', { class: 'cd-field__head' }, [h('span', { class: 'cd-field__label', text: label }), hint ? tip(hint) : null]); }
    function toggleRow(label, hint, checked) {
      var id = 'cd-t-' + Math.random().toString(36).slice(2, 8);
      var input = h('input', { type: 'checkbox', role: 'switch', id: id, checked: checked });
      var row = h('div', { class: 'cd-toggle' }, [h('span', { class: 'cd-toggle__text' }, [h('label', { for: id, class: 'cd-toggle__label', text: label }), hint ? tip(hint) : null]), h('span', { class: 'cd-switch' }, [input, h('span', { class: 'cd-switch__track', 'aria-hidden': 'true' })])]);
      return { row: row, input: input };
    }
    // "More options": the settings most people never change stay folded until asked for (or until they are already in use).
    function disclose(label, content, open) {
      var id = 'cd-m-' + Math.random().toString(36).slice(2, 8);
      var btn = h('button', { type: 'button', class: 'cd-more__btn', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': id }, [h('span', { text: label }), h('span', { class: 'cd-more__chev', icon: 'chevronDown', iconSize: 16 })]);
      content.id = id; content.hidden = !open;
      btn.addEventListener('click', function () { var on = content.hidden; content.hidden = !on; btn.setAttribute('aria-expanded', on ? 'true' : 'false'); });
      return { el: h('div', { class: 'cd-more' }, [btn, content]), open: function () { content.hidden = false; btn.setAttribute('aria-expanded', 'true'); } };
    }
    function btnRow(foot, cancelText, okText, onOk) {
      var cancel = h('button', { type: 'button', class: 'cd-btn', text: cancelText || 'Cancel', onclick: closeDialog });
      var ok = h('button', { type: 'button', class: 'cd-btn cd-btn--primary', text: okText });
      ok.addEventListener('click', function () { if (ok.disabled) return; onOk(ok); });
      foot.appendChild(cancel); foot.appendChild(ok);
      return ok;
    }
    function dialogError(body) { var p = h('p', { class: 'cd-composer__err', role: 'alert', hidden: true }); body.appendChild(p); return function (t) { p.hidden = !t; p.textContent = t || ''; }; }
    function initials(name) { return (String(name).match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase(); }

    // A searchable list of people with tick boxes; `kind` students or staff.
    function picker(opts) {
      var chosen = new Set(opts.chosen || []);
      var all = [];
      var box = h('div', { class: 'cd-pick-box' });
      var search = h('input', { type: 'search', class: 'cd-input', placeholder: opts.placeholder || 'Search', 'aria-label': opts.label || 'Search', maxlength: '60' });
      var tools = h('div', { class: 'cd-pick-box__tools' }, [h('div', { class: 'cd-search' }, [h('span', { class: 'cd-search__icon', icon: 'search', iconSize: 16 }), search])]);
      var selAll = h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Select all' });
      var clear = h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Clear' });
      tools.appendChild(selAll); tools.appendChild(clear);
      if (opts.extraButton) tools.appendChild(opts.extraButton);
      var count = h('p', { class: 'cd-pick-box__count', role: 'status' });
      var list = h('div', { class: 'cd-pick-list', role: 'group', 'aria-label': opts.label });
      box.appendChild(tools); box.appendChild(list); box.appendChild(count);
      function note() { count.textContent = chosen.size ? plural(chosen.size, opts.noun || 'person', opts.nouns || 'people') + ' chosen' : 'None chosen'; if (opts.onChange) opts.onChange(chosen); }
      function draw() {
        list.textContent = '';
        var term = search.value.trim().toLowerCase();
        var shown = all.filter(function (p) { return !term || p.name.toLowerCase().indexOf(term) >= 0; });
        if (!shown.length) list.appendChild(h('p', { class: 'cd-pick-list__none', text: all.length ? 'Nobody matches.' : (opts.none || 'Nobody to show.') }));
        shown.forEach(function (p) {
          var cb = h('input', { type: 'checkbox', checked: chosen.has(p.id), disabled: p.disabled });
          cb.addEventListener('change', function () { if (cb.checked) chosen.add(p.id); else chosen.delete(p.id); note(); });
          list.appendChild(h('label', { class: 'cd-pick-row' + (p.disabled ? ' is-off' : '') }, [cb, h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: initials(p.name) }), h('span', { class: 'cd-pick-row__name', text: p.name }), p.note ? h('span', { class: 'cd-pick-row__note', text: p.note }) : null]));
        });
      }
      search.addEventListener('input', draw);
      selAll.addEventListener('click', function () { var term = search.value.trim().toLowerCase(); all.forEach(function (p) { if (!p.disabled && (!term || p.name.toLowerCase().indexOf(term) >= 0)) chosen.add(p.id); }); draw(); note(); });
      clear.addEventListener('click', function () { chosen.clear(); draw(); note(); });
      return { el: box, chosen: chosen, set: function (people) { all = people; draw(); note(); }, add: function (ids) { ids.forEach(function (id) { chosen.add(id); }); draw(); note(); } };
    }

    // "Who sees what" in the create and edit pop-ups. `existing` is the saved choice; `graded()` says whether grading is on;
    // `parentsOn()` whether parents are included. Staff always see everything.
    function visibilitySection(existing, graded, parentsOn) {
      var cur = existing || { studentsSee: 'always', studentsSeeFrom: null, parentsSee: 'all' };
      var wrap = h('div', { class: 'cd-field cd-vis' });
      var mode = cur.studentsSee;
      var sel = h('select', { class: 'cd-input', 'aria-label': 'When students see other posts' });
      [['always', 'Everyone sees every post'], ['after_post', 'Only after they post first'], ['after_grade', 'Only after their grade is posted'], ['from_date', 'From a date and time'], ['never', 'Never: only their own posts and yours']].forEach(function (o) {
        var opt = h('option', { value: o[0], text: o[1] }); if (o[0] === mode) opt.selected = true; sel.appendChild(opt);
      });
      var date = h('input', { type: 'datetime-local', class: 'cd-input cd-vis__date', 'aria-label': 'Show other posts from', hidden: mode !== 'from_date' });
      if (cur.studentsSeeFrom) { date.value = toInput(cur.studentsSeeFrom); }
      sel.addEventListener('change', function () { mode = sel.value; date.hidden = mode !== 'from_date'; });
      var parentsSel = h('select', { class: 'cd-input', 'aria-label': 'What parents see' }, [
        h('option', { value: 'all', text: 'Parents see every post their child may see' }), h('option', { value: 'own_child', text: 'Parents see only their child’s posts' })]);
      parentsSel.value = cur.parentsSee || 'all';
      var parentsRow = h('div', { class: 'cd-vis__parents' }, [parentsSel]);
      wrap.appendChild(groupHead('Who sees what', 'When students see other students’ posts. You and the other staff always see everything. You can change this later; it applies from then on.'));
      wrap.appendChild(sel); wrap.appendChild(date); wrap.appendChild(parentsRow);
      function sync() {
        var ok = graded();
        var gradeOpt = sel.querySelector('option[value="after_grade"]');
        gradeOpt.disabled = !ok;
        if (!ok && mode === 'after_grade') { mode = 'always'; sel.value = 'always'; date.hidden = true; }
        parentsRow.hidden = !parentsOn();
      }
      sync();
      return {
        el: wrap, sync: sync, changed: function () { return mode !== 'always' || (parentsOn() && parentsSel.value !== 'all'); },
        value: function () { return { studentsSee: mode, studentsSeeFrom: mode === 'from_date' && date.value ? fromInput(date.value) : null, parentsSee: parentsOn() ? parentsSel.value : (cur.parentsSee || 'all') }; }
      };
    }

    function openCreate() {
      var dlg = openDialog({ title: 'New discussion', size: 'lg' });
      var title = h('input', { type: 'text', class: 'cd-input', maxlength: '120', placeholder: 'For example, Chapter 4 questions', autocomplete: 'off' });
      var desc = h('textarea', { class: 'cd-input cd-input--area', maxlength: '600', rows: '2', placeholder: 'What is it for? (optional)' });
      var who = 'class';
      var seg = h('div', { class: 'cd-seg', role: 'radiogroup', 'aria-label': 'Who can join' });
      var pickWrap = h('div', { class: 'cd-pick-wrap', hidden: true });
      function radio(value, label, iconName) {
        var input = h('input', { type: 'radio', name: 'cd-who', value: value, checked: value === who });
        input.addEventListener('change', function () { who = value; pickWrap.hidden = value === 'class'; });
        seg.appendChild(h('label', { class: 'cd-seg__opt' }, [input, h('span', { class: 'cd-seg__face', icon: iconName, iconSize: 16 }, [label])]));
      }
      radio('class', 'Whole class', 'users');
      radio('chosen', 'Chosen students', 'userPlus');
      var students = picker({ label: 'Students', placeholder: 'Search students', noun: 'student', nouns: 'students', none: 'There are no students in this class yet.' });
      pickWrap.appendChild(students.el);
      var staffPick = null;
      var staffWrap = h('div', { class: 'cd-staffpick' });
      var files = toggleRow('Allow files', 'Pictures, videos, recordings and documents. Pictures up to 15 MB, documents 25 MB, recordings 50 MB, videos 250 MB.', true);
      var replies = toggleRow('Everyone invited can post', 'Off: only teachers post and everyone else reads.', true);
      var parentsToggle = toggleRow('Include parents', 'Parents of the invited students can read and post. They show as “Parent of Maya J.”, and students are told parents are in.', false);
      dlg.body.appendChild(field('Title', title));
      dlg.body.appendChild(h('div', { class: 'cd-field' }, [groupHead('Who can join', 'Whole class includes students who join later. Choose students to invite only the ones you tick.'), seg]));
      dlg.body.appendChild(pickWrap);
      dlg.body.appendChild(parentsToggle.row);
      // Everything else is folded: description, files, who can post, colleagues, who sees what, grading.
      var more = h('div', { class: 'cd-more__body' });
      more.appendChild(field('Description', desc));
      more.appendChild(h('div', { class: 'cd-grid2 cd-grid2--toggles' }, [files.row, replies.row]));
      var colleagues = disclose('Add colleagues', h('div', { class: 'cd-colleagues' }, [h('p', { class: 'cd-field__hint', text: 'Teachers who can open this class already see it. Add colleagues to tell them and list them as taking part.' }), staffWrap]), false);
      more.appendChild(colleagues.el);
      var gradeHost = h('div', { class: 'cd-grade-host' }), gradeSection = null;
      var seeSection = null;
      if (S.visibilityOffered !== false) {
        seeSection = visibilitySection(null, function () { return Boolean(gradeSection && gradeSection.value() && gradeSection.value().on); }, function () { return parentsToggle.input.checked; });
        more.appendChild(seeSection.el);
        parentsToggle.input.addEventListener('change', seeSection.sync);
        dlg.body.addEventListener('change', function () { seeSection.sync(); });
      }
      more.appendChild(gradeHost);
      var moreBox = disclose('More options', more, false);
      dlg.body.appendChild(moreBox.el);
      var showErr = dialogError(dlg.body);
      btnRow(dlg.foot, 'Cancel', 'Start', function (btn) {
        showErr('');
        if (!title.value.trim()) { showErr('Give the discussion a title.'); title.focus(); return; }
        if (who === 'chosen' && !students.chosen.size) { showErr('Choose at least one student, or invite the whole class.'); return; }
        btn.disabled = true; btn.textContent = 'Starting…';
        request('POST', base + '/class/' + classId + '/create', { json: { title: title.value, description: desc.value, audience: who, studentIds: [].concat(Array.from(students.chosen)), staffIds: staffPick ? Array.from(staffPick.chosen) : [], allowFiles: files.input.checked, allowReplies: replies.input.checked, parentsJoin: parentsToggle.input.checked, grading: gradeSection ? gradeSection.value() : undefined, studentsSee: seeSection ? seeSection.value().studentsSee : undefined, studentsSeeFrom: seeSection ? seeSection.value().studentsSeeFrom : undefined, parentsSee: seeSection ? seeSection.value().parentsSee : undefined } }).then(function (res) {
          closeDialog(); toast('Discussion started.');
          S.autoOpened = true;
          return loadList().then(function () { return openDiscussion(res.id); });
        }).catch(function (err) { if (gradeSection || err.message) { moreBox.open(); } showErr(err.message); btn.disabled = false; btn.textContent = 'Start'; });
      });
      // "Grade this discussion" shows only for people who may make assessments for this class (the server decides).
      request('GET', base + '/class/' + classId + '/grading-options.json').then(function (opts) {
        if (opts.available) { gradeSection = gradingSection(opts, null, title.value); gradeHost.appendChild(gradeSection.el); }
      }).catch(function () {});
      request('GET', base + '/class/' + classId + '/people.json').then(function (res) {
        students.set(res.students);
        var sameClass = res.staff.filter(function (s) { return s.inClass; }).map(function (s) { return s.id; });
        var addAll = h('button', { type: 'button', class: 'cd-btn cd-btn--sm', text: 'Add this class’s teachers' });
        staffPick = picker({ label: 'Colleagues', placeholder: 'Search colleagues', noun: 'colleague', nouns: 'colleagues', none: 'No other colleagues can open this class.', extraButton: addAll });
        staffPick.set(res.staff.map(function (s) { return { id: s.id, name: s.name, note: s.role }; }));
        addAll.addEventListener('click', function () { staffPick.add(sameClass); });
        staffWrap.appendChild(staffPick.el);
      }).catch(function (err) { showErr(err.message); });
      title.focus();
    }

    function openEdit() {
      var d = S.cur;
      var dlg = openDialog({ title: 'Edit discussion', size: 'lg' });
      var title = h('input', { type: 'text', class: 'cd-input', maxlength: '120', value: d.title });
      var desc = h('textarea', { class: 'cd-input cd-input--area', maxlength: '600', rows: '2' }); desc.value = d.description || '';
      var files = toggleRow('Allow files', 'Pictures, videos, recordings and documents.', d.allowFiles);
      var replies = toggleRow('Everyone invited can post', 'Off: only teachers post and everyone else reads.', d.allowReplies);
      var parentsToggle = toggleRow('Include parents', 'Parents of the invited students can read and post. Turning it on invites them.', d.parentsJoin);
      dlg.body.appendChild(field('Title', title)); dlg.body.appendChild(field('Description', desc)); dlg.body.appendChild(parentsToggle.row);
      var more = h('div', { class: 'cd-more__body' });
      more.appendChild(h('div', { class: 'cd-grid2 cd-grid2--toggles' }, [files.row, replies.row]));
      var gradeHost = h('div', { class: 'cd-grade-host' }), gradeSection = null;
      var seeSection = null;
      if (d.visibilityReady) {
        seeSection = visibilitySection(d.visibility, function () { var g = gradeSection ? gradeSection.value() : null; return g ? Boolean(g.on) : Boolean(d.grading && d.grading.enabled); }, function () { return parentsToggle.input.checked; });
        more.appendChild(seeSection.el);
        parentsToggle.input.addEventListener('change', seeSection.sync);
        dlg.body.addEventListener('change', function () { seeSection.sync(); });
      }
      more.appendChild(gradeHost);
      // Open already when something in it is in use, so nothing active is hidden.
      var inUse = !d.allowFiles || !d.allowReplies || Boolean(d.grading && d.grading.enabled) || Boolean(seeSection && seeSection.changed());
      var moreBox = disclose('More options', more, inUse);
      dlg.body.appendChild(moreBox.el);
      request('GET', itemUrl(d.id, 'grading-options.json')).then(function (opts) {
        if (opts.available) { gradeSection = gradingSection(opts, opts.grading, d.title); gradeHost.appendChild(gradeSection.el); if (seeSection) seeSection.sync(); }
      }).catch(function () {});
      var showErr = dialogError(dlg.body);
      btnRow(dlg.foot, 'Cancel', 'Save', function (btn) {
        btn.disabled = true;
        var see = seeSection ? seeSection.value() : {};
        request('POST', itemUrl(d.id, 'update'), { json: { title: title.value, description: desc.value, allowFiles: files.input.checked, allowReplies: replies.input.checked, parentsJoin: parentsToggle.input.checked, grading: gradeSection ? gradeSection.value() : undefined, studentsSee: seeSection ? see.studentsSee : undefined, studentsSeeFrom: seeSection ? see.studentsSeeFrom : undefined, parentsSee: seeSection ? see.parentsSee : undefined } }).then(function () {
          closeDialog(); toast('Saved.');
          return request('GET', itemUrl(d.id, 'state.json')).then(function (res) { S.cur = res.discussion; S.attention = res.attention; drawConvHeaderOnly(); });
        }).catch(function (err) { moreBox.open(); showErr(err.message); btn.disabled = false; });
      });
      title.focus();
    }
    // Refresh what the header, banner and composer show after the people who may post changed.
    function refreshState() {
      return request('GET', itemUrl(S.cur.id, 'state.json')).then(function (res) { S.cur = res.discussion; S.attention = res.attention; drawConvHeaderOnly(); });
    }
    // "Reopen for chosen people": tick students, parents and invited colleagues from the discussion's own list; only they can post.
    function openReopen() {
      var d = S.cur;
      var dlg = openDialog({ title: 'Reopen for chosen people', size: 'lg' });
      dlg.body.appendChild(h('p', { class: 'cd-field__hint', text: 'Everyone else can still only read it.' }));
      var holder = h('div', { class: 'cd-reopen' }, [h('p', { class: 'cd-loading', text: 'Loading…' })]);
      dlg.body.appendChild(holder);
      var showErr = dialogError(dlg.body);
      var pickers = {};
      var ok = btnRow(dlg.foot, 'Cancel', 'Reopen', function (btn) {
        var body = { studentIds: Array.from(pickers.students ? pickers.students.chosen : []), guardianIds: Array.from(pickers.parents ? pickers.parents.chosen : []), staffIds: Array.from(pickers.staff ? pickers.staff.chosen : []) };
        showErr('');
        btn.disabled = true; btn.textContent = 'Reopening…';
        request('POST', itemUrl(d.id, 'reopen'), { json: body }).then(function (res) {
          closeDialog(); toast(plural(res.changed, 'person', 'people') + ' can post again.');
          return refreshState();
        }).catch(function (err) { showErr(err.message); btn.disabled = false; sync(); });
      });
      ok.disabled = true;
      function sync() {
        var n = ['students', 'parents', 'staff'].reduce(function (t, k) { return t + (pickers[k] ? pickers[k].chosen.size : 0); }, 0);
        ok.disabled = !n; ok.textContent = n ? 'Reopen for ' + plural(n, 'person', 'people') : 'Reopen';
      }
      request('GET', itemUrl(d.id, 'members.json')).then(function (data) {
        holder.textContent = '';
        function group(key, title, rows, noun, nouns) {
          if (!rows.length) return;
          holder.appendChild(h('h4', { class: 'cd-sub', text: title + ' (' + rows.length + ')' }));
          var pk = picker({ label: title, placeholder: 'Search ' + title.toLowerCase(), noun: noun, nouns: nouns, onChange: sync });
          pk.set(rows.map(function (r) {
            var note = r.reopened ? 'Can post now' : (r.state === 'muted' ? 'Posting paused' : (r.state === 'removed' ? 'Removed' : (r.children ? 'Parent of ' + r.children.join(', ') : (r.role || ''))));
            return { id: r.id, name: r.name, note: note, disabled: r.reopened || r.state === 'muted' || r.state === 'removed' };
          }));
          pickers[key] = pk;
          holder.appendChild(pk.el);
        }
        group('students', 'Students', data.students, 'student', 'students');
        if (data.parentsJoin) group('parents', 'Parents', data.parents, 'parent', 'parents');
        group('staff', 'Colleagues', data.staff, 'colleague', 'colleagues');
        if (!holder.children.length) holder.appendChild(h('p', { class: 'cd-empty__text', text: 'Nobody is in this discussion yet.' }));
        sync();
      }).catch(function (err) { holder.textContent = err.message; });
    }
    function confirmDelete(p) {
      var dlg = openDialog({ title: 'Delete this post?', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Only your teacher can still see it. You can delete a post for two hours, until someone replies.' }));
      var showErr = dialogError(dlg.body);
      var ok = btnRow(dlg.foot, 'Cancel', 'Delete post', function (btn) {
        btn.disabled = true;
        request('POST', itemUrl(S.cur.id, 'delete'), { json: { postId: p.id } }).then(function () {
          closeDialog(); toast('Post deleted.');
          var node = el.thread.querySelector('[data-post="' + p.id + '"]'); if (node) node.remove();
          S.posts = S.posts.filter(function (x) { return x.id !== p.id; });
          var row = S.list.filter(function (d) { return d.id === S.cur.id; })[0]; if (row && row.postCount) { row.postCount -= 1; drawItems(); }
          if (!S.posts.length) drawThread();
        }).catch(function (err) { showErr(err.message); btn.disabled = false; if (err.code === 'replied' || err.code === 'late') { closeDialog(); toast(err.message, 'error'); pollNow(); } });
      });
      void ok;
    }
    function confirmClose() {
      var dlg = openDialog({ title: 'Close this discussion?', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Nobody can post while it is closed. Everything stays, and you can reopen it any time.' }));
      btnRow(dlg.foot, 'Cancel', 'Close discussion', function (btn) { btn.disabled = true; closeDialog(); act('status', { status: 'closed' }, 'Discussion closed.'); });
    }
    function openHide(postId) {
      var dlg = openDialog({ title: 'Hide this post?', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Students and parents will see only that a teacher hid it. You can still read it and show it again.' }));
      var reason = h('textarea', { class: 'cd-input cd-input--area', rows: '2', maxlength: '300', placeholder: 'Reason (optional, kept in the activity log)', 'aria-label': 'Reason' });
      dlg.body.appendChild(reason);
      btnRow(dlg.foot, 'Cancel', 'Hide post', function (btn) { btn.disabled = true; closeDialog(); hidePost(postId, true, reason.value); });
      reason.focus();
    }
    function openReport(p) {
      var dlg = openDialog({ title: 'Report this post', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Your teacher will take a look. They won’t be told who reported it.' }));
      var reason = h('textarea', { class: 'cd-input cd-input--area', rows: '3', maxlength: '300', placeholder: 'What is wrong? (optional)', 'aria-label': 'What is wrong' });
      dlg.body.appendChild(reason);
      var showErr = dialogError(dlg.body);
      btnRow(dlg.foot, 'Cancel', 'Report', function (btn) {
        btn.disabled = true;
        request('POST', itemUrl(S.cur.id, 'report'), { json: { postId: p.id, reason: reason.value } }).then(function () {
          closeDialog(); toast('Thank you. Your teacher has been told.');
          var b = el.thread.querySelector('[data-report="' + p.id + '"]'); if (b) { b.disabled = true; b.title = 'Reported'; b.lastChild.textContent = 'Reported'; }
        }).catch(function (err) { showErr(err.message); btn.disabled = false; });
      });
      reason.focus();
    }
    function openMembers() {
      var d = S.cur;
      var dlg = openDialog({ title: 'People', size: 'lg' });
      dlg.body.appendChild(h('p', { class: 'cd-loading', text: 'Loading…' }));
      var render = function (data) {
        var closed = S.cur && S.cur.status === 'closed' && S.cur.reopened && S.cur.reopened.canChoose;
        // One person at a time on a closed discussion: let them post again, or take it back.
        var reopenBtn = function (key, person) {
          if (!closed || person.state !== 'active') return null;
          var type = key;
          return iconAction(person.reopened ? 'lock' : 'unlock', person.reopened ? 'Close it again for them' : 'Let them post again', function () {
            var body = { undo: !!person.reopened }; body[type] = [person.id];
            request('POST', itemUrl(d.id, 'reopen'), { json: body }).then(function () { return Promise.all([request('GET', itemUrl(d.id, 'members.json')).then(render), refreshState()]); }).catch(function (err) { toast(err.message, 'error'); });
          }, 'cd-iconbtn cd-iconbtn--sm');
        };
        var canPill = function (person) { return closed && person.reopened ? h('span', { class: 'cd-pill cd-pill--ok', text: 'Can post' }) : null; };
        var statePill = function (person) { return person.state !== 'active' ? h('span', { class: 'cd-pill' + (person.state === 'removed' ? ' cd-pill--warn' : ''), text: person.state === 'muted' ? 'Paused' : 'Removed' }) : null; };
        // Row actions are small icon buttons: pause or allow posting, remove or add back.
        var actions = function (person, bodyKey, reopenKey) {
          var acts = h('span', { class: 'dlg-row__actions cd-people__acts' });
          var change = function (action) { return function () { var body = { action: action }; body[bodyKey] = person.id; request('POST', itemUrl(d.id, 'members'), { json: body }).then(function () { return request('GET', itemUrl(d.id, 'members.json')); }).then(render).catch(function (err) { toast(err.message, 'error'); }); }; };
          if (person.state === 'removed') acts.appendChild(iconAction('undo', 'Add back', change('restore'), 'cd-iconbtn cd-iconbtn--sm'));
          else {
            var rb = reopenBtn(reopenKey, person); if (rb) acts.appendChild(rb);
            acts.appendChild(iconAction(person.state === 'muted' ? 'play' : 'pause', person.state === 'muted' ? 'Allow posting' : 'Pause posting', change(person.state === 'muted' ? 'unmute' : 'mute'), 'cd-iconbtn cd-iconbtn--sm'));
            acts.appendChild(iconAction('userMinus', 'Remove', change('remove'), 'cd-iconbtn cd-iconbtn--sm cd-iconbtn--danger'));
          }
          return acts;
        };
        dlg.body.textContent = '';
        var ul = h('ul', { class: 'dlg-list cd-people' });
        if (!data.students.length) ul.appendChild(h('li', { text: 'No students.' }));
        data.students.forEach(function (s) {
          ul.appendChild(h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: initials(s.name) }), h('span', { class: 'cd-people__name', text: s.name }), canPill(s), statePill(s), actions(s, 'studentId', 'studentIds')]));
        });
        dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Students (' + data.students.length + ')' }));
        dlg.body.appendChild(ul);
        if (data.parentsJoin) {
          var pl = h('ul', { class: 'dlg-list cd-people' });
          if (!data.parents.length) pl.appendChild(h('li', { text: 'No parents are linked to the invited students.' }));
          data.parents.forEach(function (g) {
            pl.appendChild(h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: initials(g.name) }), h('span', { class: 'cd-people__name' }, [g.name, h('small', { class: 'cd-people__sub', text: 'Parent of ' + g.children.join(', ') })]), canPill(g), statePill(g), actions(g, 'guardianId', 'guardianIds')]));
          });
          dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Parents (' + data.parents.length + ')' }));
          dlg.body.appendChild(pl);
        }
        if (data.staff.length) {
          dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Colleagues (' + data.staff.length + ')' }));
          dlg.body.appendChild(h('ul', { class: 'dlg-list cd-people' }, data.staff.map(function (s) { s.state = 'active'; return h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm is-staff', 'aria-hidden': 'true', text: initials(s.name) }), h('span', { class: 'cd-people__name', text: s.name }), h('span', { class: 'cd-pill cd-pill--soft', text: s.role }), canPill(s), h('span', { class: 'dlg-row__actions cd-people__acts' }, [reopenBtn('staffIds', s)])]); })));
        }
        dlg.foot.textContent = '';
        dlg.foot.appendChild(h('button', { type: 'button', class: 'cd-btn', text: 'Add people', onclick: openAdd }));
        dlg.foot.appendChild(h('button', { type: 'button', class: 'cd-btn cd-btn--primary', text: 'Done', onclick: closeDialog }));
      };
      function openAdd() {
        var inner = openDialog({ title: 'Add people', size: 'md' });
        var showErr = dialogError(inner.body);
        var sp = picker({ label: 'Students', placeholder: 'Search students', noun: 'student', nouns: 'students' });
        var tp = picker({ label: 'Colleagues', placeholder: 'Search colleagues', noun: 'colleague', nouns: 'colleagues' });
        if (d.audience === 'chosen') { inner.body.appendChild(h('h4', { class: 'cd-sub', text: 'Students' })); inner.body.appendChild(sp.el); }
        inner.body.appendChild(h('h4', { class: 'cd-sub', text: 'Colleagues' })); inner.body.appendChild(tp.el);
        request('GET', base + '/class/' + d.classId + '/people.json').then(function (res) {
          sp.set(res.students); tp.set(res.staff.map(function (s) { return { id: s.id, name: s.name, note: s.role }; }));
        }).catch(function (err) { showErr(err.message); });
        btnRow(inner.foot, 'Cancel', 'Add', function (btn) {
          btn.disabled = true;
          request('POST', itemUrl(d.id, 'members'), { json: { action: 'add', studentIds: Array.from(sp.chosen), staffIds: Array.from(tp.chosen) } }).then(function () { closeDialog(); toast('Added.'); }).catch(function (err) { showErr(err.message); btn.disabled = false; });
        });
      }
      request('GET', itemUrl(d.id, 'members.json')).then(render).catch(function (err) { dlg.body.textContent = err.message; });
      dlg.foot.appendChild(h('button', { type: 'button', class: 'cd-btn cd-btn--primary', text: 'Done', onclick: closeDialog }));
    }

    /* ----- start ----- */
    drawListShell();
    convEmpty();
    var api = {
      root: root,
      // Called when the panel or page is shown: loads the list the first time, then refreshes it quietly.
      show: function (openId) {
        if (openId) pending.open = Number(openId) || 0;
        if (!S.listLoaded || pending.open) return loadList();
        if (S.cur) { startPolling(); pollNow(); } else loadList();
        return Promise.resolve();
      },
      hide: function () { stopPolling(); },
      state: S
    };
    root.__cd = api;
    if (root.getAttribute('data-autostart') === 'true') api.show();
    return api;
  }

  window.ManagiraDiscussions = {
    mount: mount,
    // The classroom's panel: mounted on first use; opening it again refreshes the list.
    activate: function (root, openId) { var app = mount(root); app.show(openId); return app; },
    deactivate: function (root) { if (root && root.__cd) root.__cd.hide(); }
  };
  document.querySelectorAll('[data-discussions][data-autostart="true"]').forEach(function (r) { mount(r); });
})();
