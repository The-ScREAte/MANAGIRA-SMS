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
  var ENDINGS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt'];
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
    check: '<path d="M20 6 9 17l-5-5"/>'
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
  var dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  var dayLongFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  var timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  function dayKey(d) { return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function dayLabel(date) {
    var d = new Date(date), now = new Date(), y = new Date(Date.now() - 86400000);
    if (dayKey(d) === dayKey(now)) return 'Today';
    if (dayKey(d) === dayKey(y)) return 'Yesterday';
    return dayLongFmt.format(d);
  }
  function ago(date) {
    var d = new Date(date), s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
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
    function setView(v) { S.view = v; el.shell.setAttribute('data-view', v); }

    /* ----- the list ----- */
    function drawListShell() {
      el.list.textContent = '';
      // The page or tab already says "Discussions": the list starts with its search and, for staff, the New button.
      el.search = h('input', { type: 'search', class: 'cd-input', placeholder: 'Search discussions', 'aria-label': 'Search discussions', autocomplete: 'off', maxlength: '60' });
      var searchTimer;
      el.search.addEventListener('input', function () { clearTimeout(searchTimer); searchTimer = setTimeout(function () { S.q = el.search.value.trim(); loadList(); }, 250); });
      var head = h('div', { class: 'cd-list__head' }, [h('div', { class: 'cd-search' }, [h('span', { class: 'cd-search__icon', icon: 'search', iconSize: 16 }), el.search])]);
      if (staff) {
        el.newBtn = h('button', { type: 'button', class: 'cd-btn cd-btn--primary', onclick: openCreate, hidden: !S.canCreate, icon: 'plus', iconSize: 16, 'aria-label': 'New discussion' }, ['New']);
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
      var box = h('div', { class: 'cd-empty' }, [h('span', { class: 'cd-empty__icon', icon: 'chat', iconSize: 26 })]);
      if (searching) {
        box.appendChild(h('p', { class: 'cd-empty__title', text: 'No discussions match.' }));
        box.appendChild(h('p', { class: 'cd-empty__text', text: 'Try different words or another filter.' }));
      } else if (staff) {
        box.appendChild(h('p', { class: 'cd-empty__title', text: 'No discussions yet. Start one for your class.' }));
        box.appendChild(h('p', { class: 'cd-empty__text', text: 'Invite the whole class or a few students, and their parents if you like. Everyone invited can post, share pictures and files, and you can hide a post or close the discussion at any time.' }));
        if (S.canCreate) box.appendChild(h('button', { type: 'button', class: 'cd-btn cd-btn--primary', onclick: openCreate, icon: 'plus', iconSize: 16 }, ['Start a discussion']));
      } else {
        box.appendChild(h('p', { class: 'cd-empty__title', text: 'No discussions yet.' }));
        box.appendChild(h('p', { class: 'cd-empty__text', text: student ? 'When a teacher invites you to a discussion it shows here.' : 'When a teacher includes you in a discussion for your child’s class, it shows here.' }));
      }
      return box;
    }
    function drawItems() {
      el.items.textContent = '';
      if (!S.list.length) { el.items.appendChild(emptyList()); return; }
      S.list.forEach(function (d) {
        var active = S.cur && S.cur.id === d.id;
        var meta = [];
        if (d.status === 'closed') meta.push('Closed');
        if (parent && d.forChildren && d.forChildren.length) meta.push('For ' + d.forChildren.join(', '));
        meta.push(d.postCount ? plural(d.postCount, 'post') : 'No posts yet');
        meta.push(d.postCount ? 'last ' + ago(d.lastPostAt) : ago(d.createdAt));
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
        if (staff) { S.canCreate = !!res.canCreate; if (el.newBtn) el.newBtn.hidden = !S.canCreate; }
        drawItems();
        say(plural(S.list.length, 'discussion') + '.');
        if (pending.open) { var id = pending.open; pending.open = 0; openDiscussion(id); }
        else if (!S.cur && window.matchMedia('(min-width: 861px)').matches && S.list.length && !S.autoOpened) { S.autoOpened = true; openDiscussion(S.list[0].id, true); }
      }).catch(function (err) {
        el.items.textContent = '';
        var box = h('div', { class: 'cd-empty' }, [h('span', { class: 'cd-empty__icon', icon: 'alert', iconSize: 26 }), h('p', { class: 'cd-empty__title', text: err.code === 'off' ? 'Discussions are off for this class.' : "Discussions couldn't load." }), h('p', { class: 'cd-empty__text', text: err.message })]);
        if (err.code !== 'off') box.appendChild(h('button', { type: 'button', class: 'cd-btn', onclick: function () { S.listLoaded = false; loadList(); }, text: 'Try again' }));
        el.items.appendChild(box);
      });
    }

    /* ----- one discussion ----- */
    function convEmpty() {
      stopPolling();
      S.cur = null;
      el.conv.textContent = '';
      el.conv.appendChild(h('div', { class: 'cd-empty cd-empty--conv' }, [h('span', { class: 'cd-empty__icon', icon: 'chat', iconSize: 28 }), h('p', { class: 'cd-empty__title', text: 'Choose a discussion' }), h('p', { class: 'cd-empty__text', text: staff ? 'Pick one from the list, or start a new one.' : 'Pick one from the list to read and join in.' })]));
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
        S.newest = S.posts.length ? S.posts[S.posts.length - 1].id : 0;
        drawConv();
        scrollToEnd();
        startPolling();
        // What was read is no longer new in the list.
        var row = S.list.filter(function (d) { return d.id === id; })[0];
        if (row) { row.unread = 0; drawItems(); }
      }).catch(function (err) {
        el.conv.textContent = '';
        el.conv.appendChild(h('div', { class: 'cd-empty cd-empty--conv' }, [h('span', { class: 'cd-empty__icon', icon: 'alert', iconSize: 28 }), h('p', { class: 'cd-empty__title', text: "That discussion isn't available." }), h('p', { class: 'cd-empty__text', text: err.message }), h('button', { type: 'button', class: 'cd-btn', onclick: function () { S.cur = null; setView('list'); loadList(); }, text: 'Back to the list' })]));
        S.cur = null;
      });
    }

    function drawConv() {
      var d = S.cur;
      el.conv.textContent = '';
      var back = h('button', { type: 'button', class: 'cd-back', onclick: function () { stopPolling(); S.cur = null; setView('list'); loadList(); }, icon: 'back', iconSize: 18, 'aria-label': 'Back to discussions' }, ['Discussions']);
      var tools = h('div', { class: 'cd-ch__tools' });
      if (staff && d.canModerate) {
        tools.appendChild(h('button', { type: 'button', class: 'cd-btn cd-btn--sm', onclick: openMembers, icon: 'users', iconSize: 15 }, ['People']));
        var menu = h('div', { class: 'cd-menu' });
        var trigger = h('button', { type: 'button', class: 'cd-iconbtn', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': 'More for this discussion', title: 'More' });
        trigger.insertAdjacentHTML('afterbegin', icon('more'));
        var pop = h('div', { class: 'cd-menu__pop', role: 'menu', hidden: true });
        function item(label, fn, danger) { pop.appendChild(h('button', { type: 'button', role: 'menuitem', class: 'cd-menu__item' + (danger ? ' is-danger' : ''), text: label, onclick: function () { closeMenu(); fn(); } })); }
        item('Edit details', openEdit);
        item(d.pinned ? 'Unpin from the top' : 'Pin to the top', function () { act('pin', { pinned: !d.pinned }, d.pinned ? 'Unpinned.' : 'Pinned to the top.'); });
        item(d.status === 'open' ? 'Close discussion' : 'Reopen discussion', function () { if (d.status === 'open') confirmClose(); else act('status', { status: 'open' }, 'Discussion reopened.'); }, d.status === 'open');
        var closeMenu = function () { pop.hidden = true; trigger.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); };
        var outside = function (e) { if (!menu.contains(e.target)) closeMenu(); };
        trigger.addEventListener('click', function () { var open = pop.hidden; pop.hidden = !open; trigger.setAttribute('aria-expanded', open ? 'true' : 'false'); if (open) { document.addEventListener('click', outside, true); var first = pop.querySelector('button'); if (first) first.focus(); } else closeMenu(); });
        pop.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeMenu(); trigger.focus(); } });
        menu.appendChild(trigger); menu.appendChild(pop);
        tools.appendChild(menu);
      }
      var sub = [];
      if (d.audience === 'class') sub.push('Whole class');
      if (staff && d.parentsJoin) sub.push('Parents included');
      if (d.createdBy) sub.push('Opened by ' + d.createdBy);
      var head = h('header', { class: 'cd-ch' }, [
        back,
        h('div', { class: 'cd-ch__row' }, [
          h('div', { class: 'cd-ch__text' }, [
            h('h2', { class: 'cd-ch__title' }, [h('span', { text: d.title }), d.status === 'closed' ? h('span', { class: 'cd-pill', text: 'Closed' }) : null, d.pinned ? h('span', { class: 'cd-pill cd-pill--soft', text: 'Pinned' }) : null]),
            d.description ? h('p', { class: 'cd-ch__desc', text: d.description }) : null,
            sub.length ? h('p', { class: 'cd-ch__meta', text: sub.join(' · ') }) : null
          ]),
          tools
        ])
      ]);
      el.conv.appendChild(head);
      el.banners = h('div', { class: 'cd-banners' });
      el.conv.appendChild(el.banners);
      drawBanners();
      el.thread = h('div', { class: 'cd-thread', tabindex: '0', 'aria-label': 'Posts in ' + d.title });
      el.thread.addEventListener('scroll', function () {
        S.stuck = el.thread.scrollHeight - el.thread.scrollTop - el.thread.clientHeight < 140;
        if (S.stuck && S.unseen) { S.unseen = 0; drawNewPill(); }
      }, { passive: true });
      el.conv.appendChild(el.thread);
      el.pill = h('button', { type: 'button', class: 'cd-newpill', hidden: true, onclick: function () { scrollToEnd(true); }, icon: 'down', iconSize: 14 }, ['New posts']);
      el.conv.appendChild(el.pill);
      drawThread();
      drawComposer();
      setTimeout(function () { el.thread.setAttribute('aria-live', 'polite'); el.thread.setAttribute('aria-relevant', 'additions'); }, 400);
    }

    function drawBanners() {
      var d = S.cur;
      el.banners.textContent = '';
      if (d.status === 'closed') {
        el.banners.appendChild(h('div', { class: 'cd-banner', role: 'status', icon: 'lock', iconSize: 18 }, [h('span', { text: (staff ? 'This discussion is closed. Nobody can post until you reopen it.' : 'This discussion is closed. You can read it, but nobody can post.') + (d.closedBy && staff ? ' Closed by ' + d.closedBy + '.' : '') })]));
      } else if (member && d.muted) {
        el.banners.appendChild(h('div', { class: 'cd-banner cd-banner--warn', role: 'status', icon: 'alert', iconSize: 18 }, [h('span', { text: 'A teacher has paused your posting in this discussion. You can still read it.' })]));
      } else if (member && !d.allowReplies) {
        el.banners.appendChild(h('div', { class: 'cd-banner', role: 'status', icon: 'eye', iconSize: 18 }, [h('span', { text: 'Only teachers post in this discussion. You can read it.' })]));
      }
      // A quiet reminder of who else is here, so nobody is surprised.
      if (member && d.parentsJoin) el.banners.appendChild(h('div', { class: 'cd-banner cd-banner--quiet', role: 'note', icon: 'users', iconSize: 16 }, [h('span', { text: student ? 'Parents are in this discussion.' : 'Students and teachers are in this discussion and can read what you write.' })]));
      if (staff && S.attention && (S.attention.reported.length || S.attention.hidden.length)) el.banners.appendChild(attentionStrip());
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
    function jumpTo(id) {
      var node = el.thread.querySelector('[data-post="' + id + '"]');
      if (!node) { toast('That post is further back. Load earlier posts to see it.'); return; }
      node.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      node.classList.add('is-flash'); setTimeout(function () { node.classList.remove('is-flash'); }, 1800);
    }

    /* ----- the thread ----- */
    function drawThread() {
      el.thread.textContent = '';
      if (S.more) el.thread.appendChild(earlierButton());
      var lastDay = '';
      if (!S.posts.length) el.thread.appendChild(h('div', { class: 'cd-empty cd-empty--thread' }, [h('p', { class: 'cd-empty__title', text: 'No posts yet.' }), h('p', { class: 'cd-empty__text', text: S.cur.canPost ? 'Say hello to get things started.' : 'Nothing has been posted yet.' })]));
      S.posts.forEach(function (p) {
        var k = dayKey(new Date(p.at));
        if (k !== lastDay) { el.thread.appendChild(h('div', { class: 'cd-day', role: 'separator' }, [h('span', { text: dayLabel(p.at) })])); lastDay = k; }
        el.thread.appendChild(postNode(p));
      });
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
      var hiddenForMe = p.hidden && !(staff && p.hiddenInfo !== undefined);
      var cls = 'cd-post' + (p.mine ? ' is-mine' : '') + (p.hidden ? (staff ? ' is-hidden-staff' : ' is-hidden') : '') + (p.reports ? ' is-reported' : '');
      var node = h('article', { class: cls, 'data-post': p.id, tabindex: '-1' });
      if (p.hidden && !staff) {
        node.appendChild(avatar(p));
        node.appendChild(h('div', { class: 'cd-post__main' }, [
          h('div', { class: 'cd-post__head' }, [h('strong', { class: 'cd-post__name', text: p.author }), h('time', { datetime: p.at, text: clock(p.at) })]),
          h('p', { class: 'cd-hiddenline', icon: 'eyeOff', iconSize: 15 }, ['This post was hidden by a teacher.'])
        ]));
        return node;
      }
      void hiddenForMe;
      var head = h('div', { class: 'cd-post__head' }, [
        h('strong', { class: 'cd-post__name', text: p.author }),
        p.authorRole === 'staff' ? h('span', { class: 'cd-role', text: 'Teacher' }) : null,
        p.authorNote ? h('span', { class: 'cd-note', text: p.authorNote }) : null,
        h('time', { datetime: p.at, title: new Date(p.at).toLocaleString(), text: clock(p.at) }),
        staff && p.reports ? h('span', { class: 'cd-pill cd-pill--warn', text: p.reports > 1 ? p.reports + ' reports' : 'Reported' }) : null
      ]);
      var main = h('div', { class: 'cd-post__main' }, [head]);
      if (p.hidden && staff) {
        var info = p.hiddenInfo || {};
        main.appendChild(h('p', { class: 'cd-hiddenline cd-hiddenline--staff', icon: 'eyeOff', iconSize: 15 }, ['Hidden by ' + (info.by || 'a teacher') + (info.at ? ' · ' + ago(info.at) : '') + (info.reason ? '. Reason: ' + info.reason : '') + '. Students and parents see only that it was hidden.']));
      }
      if (p.replyTo) {
        main.appendChild(h('blockquote', { class: 'cd-quote', 'data-jump': p.replyTo.id, onclick: function () { jumpTo(p.replyTo.id); } }, [h('strong', { text: p.replyTo.author }), h('span', { text: p.replyTo.hidden && !staff ? 'This post was hidden.' : (p.replyTo.text || 'A file') })]));
      }
      if (p.body) { var body = h('div', { class: 'cd-post__body' }); body.appendChild(linkified(p.body)); main.appendChild(body); }
      if (p.files && p.files.length) main.appendChild(filesNode(p.files));
      var acts = h('div', { class: 'cd-post__acts' });
      if (d.canPost && !p.hidden && (staff || d.allowReplies)) acts.appendChild(h('button', { type: 'button', class: 'cd-act', icon: 'reply', iconSize: 14, onclick: function () { setReply(p); } }, ['Reply']));
      if (member && !p.mine && !p.hidden) acts.appendChild(h('button', { type: 'button', class: 'cd-act', icon: 'flag', iconSize: 14, 'data-report': p.id, onclick: function () { openReport(p); } }, ['Report']));
      if (staff && d.canModerate) {
        if (p.hidden) acts.appendChild(h('button', { type: 'button', class: 'cd-act', icon: 'eye', iconSize: 14, onclick: function () { hidePost(p.id, false); } }, ['Show again']));
        else acts.appendChild(h('button', { type: 'button', class: 'cd-act cd-act--danger', icon: 'eyeOff', iconSize: 14, onclick: function () { openHide(p.id); } }, ['Hide']));
        if (p.reports && !p.hidden) acts.appendChild(h('button', { type: 'button', class: 'cd-act', icon: 'check', iconSize: 14, onclick: function () { act('dismiss', { postId: p.id }, 'Kept. The report is cleared.', function () { return refreshAttention().then(function () { return pollNow(); }); }); } }, ['Keep it']));
      }
      if (acts.children.length) main.appendChild(acts);
      node.appendChild(avatar(p));
      node.appendChild(main);
      return node;
    }

    function filesNode(list) {
      var wrap = h('div', { class: 'cd-files' });
      list.forEach(function (f) {
        if (f.kind === 'image' && f.thumb) {
          var a = h('a', { class: 'cd-img', href: f.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Open picture ' + f.name }, [h('img', { src: f.thumb, alt: f.name, loading: 'lazy', width: f.width && f.height ? String(Math.min(f.width, 240)) : null })]);
          wrap.appendChild(a);
        } else {
          wrap.appendChild(h('a', { class: 'cd-file', href: f.url, target: '_blank', rel: 'noopener noreferrer', download: f.name }, [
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
        var at = -1;
        for (var i = S.posts.length - 1; i >= 0; i--) { if (S.posts[i].id === p.id) { at = i; break; } }
        if (at >= 0) { S.posts[at] = p; var old = el.thread.querySelector('[data-post="' + p.id + '"]'); if (old) old.replaceWith(postNode(p)); changed = true; }
        else if (p.id > S.newest) {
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
        var was = S.cur.status + '|' + S.cur.canPost + '|' + S.cur.muted;
        S.cur.status = res.state.status; S.cur.canPost = res.state.canPost; S.cur.muted = res.state.muted;
        applyPosts(res, false);
        if (was !== S.cur.status + '|' + S.cur.canPost + '|' + S.cur.muted) { drawBanners(); drawComposer(); }
        S.polls += 1;
        if (staff && S.polls % 3 === 0) return refreshAttention();
        if (res.more) { S.polling = false; return pollNow(); }
      }).catch(function (err) {
        if (err.status === 404 || err.status === 403) { stopPolling(); toast(err.message || "That discussion isn't available any more.", 'error'); S.cur = null; setView('list'); loadList(); }
      }).then(function () { S.polling = false; });
    }
    function onVisible() { if (!document.hidden && S.cur && root.isConnected) pollNow(); }
    document.addEventListener('visibilitychange', onVisible);

    /* ----- the composer ----- */
    function clearPicked() { S.pickedFiles.forEach(function (f) { if (f.preview) URL.revokeObjectURL(f.preview); }); S.pickedFiles = []; }
    function setReply(p) { S.replyTo = { id: p.id, author: p.author, text: (p.body || (p.files && p.files.length ? 'A file' : '')).slice(0, 100) }; drawReply(); if (el.text) el.text.focus(); }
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
      var kept = el.text && el.text.isConnected === false ? el.text.value : (el.text ? el.text.value : '');
      var d = S.cur;
      var box = h('div', { class: 'cd-composer' });
      if (!d.canPost) {
        var why = d.status === 'closed' ? 'This discussion is closed.' : (member && d.muted ? 'Your posting is paused.' : (member && !d.allowReplies ? 'Only teachers can post here.' : "You can't post here."));
        box.classList.add('is-off');
        box.appendChild(h('p', { class: 'cd-composer__off', text: why }));
        el.conv.appendChild(box);
        return;
      }
      el.replyBox = h('div', { class: 'cd-replying', hidden: true });
      el.picks = h('div', { class: 'cd-picks', hidden: true });
      el.fileInput = h('input', { type: 'file', class: 'cd-sr', multiple: true, accept: ENDINGS.join(','), tabindex: '-1', 'aria-hidden': 'true' });
      el.fileInput.addEventListener('change', function () { addFiles([].slice.call(el.fileInput.files)); el.fileInput.value = ''; });
      el.text = h('textarea', { class: 'cd-text', rows: '1', maxlength: String(d.limits.chars), placeholder: member ? 'Write a message' : 'Write a message to the discussion', 'aria-label': 'Message' });
      el.count = h('span', { class: 'cd-count', 'aria-live': 'off' });
      el.err = h('p', { class: 'cd-composer__err', role: 'alert', hidden: true });
      el.progress = h('div', { class: 'cd-progress', hidden: true, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [h('span')]);
      el.sendBtn = h('button', { type: 'button', class: 'cd-btn cd-btn--primary cd-send', disabled: true, onclick: send, icon: 'send', iconSize: 16 }, [h('span', { class: 'cd-send__label', text: 'Send' })]);
      el.attachBtn = d.allowFiles ? h('button', { type: 'button', class: 'cd-iconbtn cd-attachbtn', 'aria-label': 'Add pictures or files', title: 'Add pictures or files', onclick: function () { el.fileInput.click(); } }) : null;
      if (el.attachBtn) el.attachBtn.insertAdjacentHTML('afterbegin', icon('clip'));
      el.asChild = null;
      if (parent && d.children && d.children.length > 1) {
        el.asChild = h('select', { class: 'cd-select', 'aria-label': 'Post as' });
        d.children.forEach(function (c) { var o = h('option', { value: String(c.id), text: 'Parent of ' + c.name }); if (c.id === d.childId) o.selected = true; el.asChild.appendChild(o); });
      } else if (parent && d.children && d.children.length === 1) {
        el.asChild = h('span', { class: 'cd-asline', text: 'Posting as Parent of ' + d.children[0].name });
      }
      var foot = h('div', { class: 'cd-composer__foot' }, [el.attachBtn, el.asChild, el.count, h('span', { class: 'cd-hint', text: 'Ctrl+Enter to send' }), el.sendBtn]);
      [el.replyBox, el.picks, el.progress, el.text, el.err, foot, el.fileInput].forEach(function (n) { box.appendChild(n); });
      el.conv.appendChild(box);
      var resize = function () { el.text.style.height = 'auto'; el.text.style.height = Math.min(el.text.scrollHeight, 168) + 'px'; };
      el.text.addEventListener('input', function () {
        resize(); update();
        var left = d.limits.chars - el.text.value.length;
        el.count.textContent = left < 400 ? left + ' left' : '';
      });
      el.text.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
        else if (e.key === 'Escape' && S.replyTo) { S.replyTo = null; drawReply(); }
      });
      el.text.addEventListener('paste', function (e) {
        var items = (e.clipboardData && e.clipboardData.files) ? [].slice.call(e.clipboardData.files) : [];
        if (items.length && d.allowFiles) { e.preventDefault(); addFiles(items); }
      });
      if (kept) { el.text.value = kept; resize(); }
      drawReply(); drawPicks(); update();
    }
    function update() { if (el.sendBtn) el.sendBtn.disabled = S.sending || !(el.text.value.trim() || S.pickedFiles.length); }
    function setErr(text) { if (!el.err) return; el.err.hidden = !text; el.err.textContent = text || ''; }
    function addFiles(list) {
      var d = S.cur, lim = d.limits, problems = [];
      list.forEach(function (f) {
        var ext = extOf(f.name);
        if (S.pickedFiles.length >= lim.files) { problems.push('Add up to ' + lim.files + ' files to one post.'); return; }
        if (ENDINGS.indexOf(ext) < 0) { problems.push(f.name + ': only pictures, PDF, Word, Excel, PowerPoint and text files can be sent.'); return; }
        if (f.size > lim.fileMb * 1048576) { problems.push(f.name + ': it is over ' + lim.fileMb + ' MB.'); return; }
        if (!f.size) { problems.push(f.name + ': it is empty.'); return; }
        var total = S.pickedFiles.reduce(function (n, x) { return n + x.file.size; }, 0) + f.size;
        if (total > lim.postMb * 1048576) { problems.push('Files on one post can be up to ' + lim.postMb + ' MB together.'); return; }
        var isImg = IMAGE_ENDINGS.indexOf(ext) >= 0;
        S.pickedFiles.push({ file: f, preview: isImg ? URL.createObjectURL(f) : null });
      });
      setErr(problems.slice(0, 2).join(' '));
      drawPicks(); update();
    }
    function drawPicks() {
      if (!el.picks) return;
      el.picks.textContent = '';
      el.picks.hidden = !S.pickedFiles.length;
      S.pickedFiles.forEach(function (it, i) {
        var chip = h('div', { class: 'cd-pick' }, [
          it.preview ? h('img', { src: it.preview, alt: '' }) : h('span', { class: 'cd-pick__icon', icon: 'file', iconSize: 20 }),
          h('span', { class: 'cd-pick__text' }, [h('span', { class: 'cd-pick__name', text: it.file.name }), h('span', { class: 'cd-pick__size', text: size(it.file.size) })]),
          svgBtn('x', 'Remove ' + it.file.name, function () { if (it.preview) URL.revokeObjectURL(it.preview); S.pickedFiles.splice(i, 1); drawPicks(); update(); setErr(''); }, 'cd-iconbtn cd-iconbtn--sm')
        ]);
        el.picks.appendChild(chip);
      });
    }
    function send() {
      if (S.sending || !S.cur) return;
      var text = el.text.value.trim();
      if (!text && !S.pickedFiles.length) return;
      var form = new FormData();
      form.append('body', text);
      if (S.replyTo) form.append('replyTo', String(S.replyTo.id));
      if (parent && el.asChild) form.append('childId', el.asChild.value || String(S.cur.childId || ''));
      S.pickedFiles.forEach(function (it) { form.append('files', it.file, it.file.name); });
      S.sending = true; setErr(''); update();
      var label = el.sendBtn.querySelector('.cd-send__label');
      label.textContent = S.pickedFiles.length ? 'Sending…' : 'Sending…';
      el.text.readOnly = true;
      if (S.pickedFiles.length) { el.progress.hidden = false; el.progress.firstChild.style.width = '4%'; }
      var id = S.cur.id;
      request('POST', itemUrl(id, 'post'), { form: form, timeout: 180000, onProgress: function (f) { el.progress.firstChild.style.width = Math.max(4, Math.round(f * 100)) + '%'; el.progress.setAttribute('aria-valuenow', String(Math.round(f * 100))); label.textContent = f < 1 ? 'Sending ' + Math.round(f * 100) + '%' : 'Almost done…'; } }).then(function () {
        el.text.value = ''; el.text.style.height = ''; el.count.textContent = '';
        clearPicked(); drawPicks(); S.replyTo = null; drawReply();
        var row = S.list.filter(function (d) { return d.id === id; })[0];
        if (row) { row.postCount += 1; row.lastPostAt = new Date().toISOString(); drawItems(); }
        return pollNow().then(function () { scrollToEnd(true); });
      }).catch(function (err) {
        setErr(err.message);
        if (err.code === 'closed') { pollNow(); }
      }).then(function () {
        S.sending = false; if (el.text) { el.text.readOnly = false; el.text.focus(); }
        if (el.progress) el.progress.hidden = true;
        if (label) label.textContent = 'Send';
        update();
      });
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
      return h('div', { class: 'cd-field' }, [h('label', { for: id, text: label }), control, hint ? h('p', { class: 'cd-field__hint', text: hint }) : null]);
    }
    function toggleRow(label, hint, checked) {
      var input = h('input', { type: 'checkbox', role: 'switch', checked: checked });
      var row = h('label', { class: 'cd-toggle' }, [h('span', { class: 'cd-toggle__text' }, [h('strong', { text: label }), hint ? h('span', { text: hint }) : null]), h('span', { class: 'cd-switch' }, [input, h('span', { class: 'cd-switch__track', 'aria-hidden': 'true' })])]);
      return { row: row, input: input };
    }
    function btnRow(foot, cancelText, okText, onOk) {
      var cancel = h('button', { type: 'button', class: 'cd-btn', text: cancelText || 'Cancel', onclick: closeDialog });
      var ok = h('button', { type: 'button', class: 'cd-btn cd-btn--primary', text: okText });
      ok.addEventListener('click', function () { if (ok.disabled) return; onOk(ok); });
      foot.appendChild(cancel); foot.appendChild(ok);
      return ok;
    }
    function dialogError(body) { var p = h('p', { class: 'cd-composer__err', role: 'alert', hidden: true }); body.appendChild(p); return function (t) { p.hidden = !t; p.textContent = t || ''; }; }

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
          list.appendChild(h('label', { class: 'cd-pick-row' + (p.disabled ? ' is-off' : '') }, [cb, h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: (p.name.match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase() }), h('span', { class: 'cd-pick-row__name', text: p.name }), p.note ? h('span', { class: 'cd-pick-row__note', text: p.note }) : null]));
        });
      }
      search.addEventListener('input', draw);
      selAll.addEventListener('click', function () { var term = search.value.trim().toLowerCase(); all.forEach(function (p) { if (!p.disabled && (!term || p.name.toLowerCase().indexOf(term) >= 0)) chosen.add(p.id); }); draw(); note(); });
      clear.addEventListener('click', function () { chosen.clear(); draw(); note(); });
      return { el: box, chosen: chosen, set: function (people) { all = people; draw(); note(); }, add: function (ids) { ids.forEach(function (id) { chosen.add(id); }); draw(); note(); } };
    }

    function openCreate() {
      var dlg = openDialog({ title: 'New discussion', size: 'lg' });
      var title = h('input', { type: 'text', class: 'cd-input', maxlength: '120', placeholder: 'For example, Chapter 4 questions', autocomplete: 'off' });
      var desc = h('textarea', { class: 'cd-input cd-input--area', maxlength: '600', rows: '2', placeholder: 'What is this discussion for? (optional)' });
      var who = 'class';
      var radios = h('div', { class: 'cd-radios', role: 'radiogroup', 'aria-label': 'Who is invited' });
      var pickWrap = h('div', { class: 'cd-pick-wrap', hidden: true });
      function radio(value, label, hint) {
        var input = h('input', { type: 'radio', name: 'cd-who', value: value, checked: value === who });
        input.addEventListener('change', function () { who = value; pickWrap.hidden = value === 'class'; });
        radios.appendChild(h('label', { class: 'cd-radio' }, [input, h('span', {}, [h('strong', { text: label }), h('span', { text: hint })])]));
      }
      radio('class', 'The whole class', 'Every student in this class, including students who join later.');
      radio('chosen', 'Chosen students', 'Only the students you tick.');
      var students = picker({ label: 'Students', placeholder: 'Search students', noun: 'student', nouns: 'students', none: 'There are no students in this class yet.' });
      pickWrap.appendChild(students.el);
      var staffPick = null;
      var staffWrap = h('div', { class: 'cd-staffpick' });
      var files = toggleRow('Allow files', 'Pictures, PDF, Word, Excel, PowerPoint and text, up to 10 MB each.', true);
      var replies = toggleRow('Everyone invited can post', 'Off: only teachers post and everyone else reads.', true);
      var parentsToggle = toggleRow('Include their parents', 'Parents of the invited students can read and post. They show as “Parent of Maya J.”, and students are told parents are in. Off by default.', false);
      dlg.body.appendChild(field('Title', title));
      dlg.body.appendChild(field('Description', desc));
      dlg.body.appendChild(h('div', { class: 'cd-field' }, [h('label', { text: 'Who can join: students' }), radios]));
      dlg.body.appendChild(pickWrap);
      dlg.body.appendChild(parentsToggle.row);
      dlg.body.appendChild(h('div', { class: 'cd-field' }, [h('label', { text: 'Who can join: other staff (optional)' }), h('p', { class: 'cd-field__hint', text: 'Teachers who can open this class can see every discussion in it. Add colleagues here to let them know and list them as taking part.' }), staffWrap]));
      dlg.body.appendChild(files.row); dlg.body.appendChild(replies.row);
      dlg.body.appendChild(h('p', { class: 'cd-safety', icon: 'lock', iconSize: 15 }, ['Only the people you include can take part, nobody can message anyone privately, and you can hide a post, pause someone’s posting or close the discussion at any time.']));
      var showErr = dialogError(dlg.body);
      var ok = btnRow(dlg.foot, 'Cancel', 'Create discussion', function (btn) {
        showErr('');
        if (!title.value.trim()) { showErr('Give the discussion a title.'); title.focus(); return; }
        if (who === 'chosen' && !students.chosen.size) { showErr('Choose at least one student, or invite the whole class.'); return; }
        btn.disabled = true; btn.textContent = 'Creating…';
        request('POST', base + '/class/' + classId + '/create', { json: { title: title.value, description: desc.value, audience: who, studentIds: [].concat(Array.from(students.chosen)), staffIds: staffPick ? Array.from(staffPick.chosen) : [], allowFiles: files.input.checked, allowReplies: replies.input.checked, parentsJoin: parentsToggle.input.checked } }).then(function (res) {
          closeDialog(); toast('Discussion created.');
          S.autoOpened = true;
          return loadList().then(function () { return openDiscussion(res.id); });
        }).catch(function (err) { showErr(err.message); btn.disabled = false; btn.textContent = 'Create discussion'; });
      });
      void ok;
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
      var dlg = openDialog({ title: 'Edit discussion', size: 'md' });
      var title = h('input', { type: 'text', class: 'cd-input', maxlength: '120', value: d.title });
      var desc = h('textarea', { class: 'cd-input cd-input--area', maxlength: '600', rows: '3' }); desc.value = d.description || '';
      var files = toggleRow('Allow files', 'Pictures, PDF, Word, Excel, PowerPoint and text.', d.allowFiles);
      var replies = toggleRow('Everyone invited can post', 'Off: only teachers post and everyone else reads.', d.allowReplies);
      var parentsToggle = toggleRow('Include parents', 'Parents of the invited students can read and post. Turning it on invites them.', d.parentsJoin);
      dlg.body.appendChild(field('Title', title)); dlg.body.appendChild(field('Description', desc)); dlg.body.appendChild(files.row); dlg.body.appendChild(replies.row); dlg.body.appendChild(parentsToggle.row);
      var showErr = dialogError(dlg.body);
      btnRow(dlg.foot, 'Cancel', 'Save', function (btn) {
        btn.disabled = true;
        request('POST', itemUrl(d.id, 'update'), { json: { title: title.value, description: desc.value, allowFiles: files.input.checked, allowReplies: replies.input.checked, parentsJoin: parentsToggle.input.checked } }).then(function () {
          closeDialog(); toast('Saved.');
          return request('GET', itemUrl(d.id, 'state.json')).then(function (res) { S.cur = res.discussion; S.attention = res.attention; drawConvHeaderOnly(); });
        }).catch(function (err) { showErr(err.message); btn.disabled = false; });
      });
      title.focus();
    }
    function confirmClose() {
      var dlg = openDialog({ title: 'Close this discussion?', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Nobody can post while it is closed, and everything stays. You can reopen it whenever you like.' }));
      btnRow(dlg.foot, 'Cancel', 'Close discussion', function (btn) { btn.disabled = true; closeDialog(); act('status', { status: 'closed' }, 'Discussion closed.'); });
    }
    function openHide(postId) {
      var dlg = openDialog({ title: 'Hide this post?', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Students and parents will see that a teacher hid it, not what it said. You can still read it, and you can show it again.' }));
      var reason = h('textarea', { class: 'cd-input cd-input--area', rows: '2', maxlength: '300', placeholder: 'Why? (optional, kept in the activity log)' });
      dlg.body.appendChild(field('Reason', reason));
      btnRow(dlg.foot, 'Cancel', 'Hide post', function (btn) { btn.disabled = true; closeDialog(); hidePost(postId, true, reason.value); });
      reason.focus();
    }
    function openReport(p) {
      var dlg = openDialog({ title: 'Report this post', size: 'sm' });
      dlg.body.appendChild(h('p', { text: 'Your teacher will be told and will take a look. They will not say who reported it.' }));
      var reason = h('textarea', { class: 'cd-input cd-input--area', rows: '3', maxlength: '300', placeholder: 'What is wrong? (optional)' });
      dlg.body.appendChild(field('Tell your teacher more', reason));
      var showErr = dialogError(dlg.body);
      btnRow(dlg.foot, 'Cancel', 'Report', function (btn) {
        btn.disabled = true;
        request('POST', itemUrl(S.cur.id, 'report'), { json: { postId: p.id, reason: reason.value } }).then(function () {
          closeDialog(); toast('Thank you. Your teacher has been told.');
          var b = el.thread.querySelector('[data-report="' + p.id + '"]'); if (b) { b.disabled = true; b.lastChild.textContent = 'Reported'; }
        }).catch(function (err) { showErr(err.message); btn.disabled = false; });
      });
      reason.focus();
    }
    function openMembers() {
      var d = S.cur;
      var dlg = openDialog({ title: 'People in this discussion', size: 'lg' });
      dlg.body.appendChild(h('p', { class: 'cd-loading', text: 'Loading…' }));
      var render = function (data) {
        dlg.body.textContent = '';
        dlg.body.appendChild(h('p', { class: 'cd-field__hint', text: (d.audience === 'class' ? 'The whole class is invited. ' : 'Only these students are invited. ') + 'You can pause anyone’s posting or remove them from this discussion.' }));
        var ul = h('ul', { class: 'dlg-list cd-people' });
        if (!data.students.length) ul.appendChild(h('li', { text: 'No students.' }));
        data.students.forEach(function (s) {
          var acts = h('span', { class: 'dlg-row__actions' });
          var change = function (action) { return function () { request('POST', itemUrl(d.id, 'members'), { json: { action: action, studentId: s.id } }).then(function () { return request('GET', itemUrl(d.id, 'members.json')); }).then(render).catch(function (err) { toast(err.message, 'error'); }); }; };
          if (s.state === 'removed') acts.appendChild(h('button', { type: 'button', text: 'Add back', onclick: change('restore') }));
          else {
            acts.appendChild(h('button', { type: 'button', text: s.state === 'muted' ? 'Allow posting' : 'Pause posting', onclick: change(s.state === 'muted' ? 'unmute' : 'mute') }));
            acts.appendChild(h('button', { type: 'button', class: 'dlg-danger', text: 'Remove', onclick: change('remove') }));
          }
          ul.appendChild(h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: (s.name.match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase() }), h('span', { class: 'cd-people__name', text: s.name }), s.state !== 'active' ? h('span', { class: 'cd-pill' + (s.state === 'removed' ? ' cd-pill--warn' : ''), text: s.state === 'muted' ? 'Posting paused' : 'Removed' }) : null, acts]));
        });
        dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Students (' + data.students.length + ')' }));
        dlg.body.appendChild(ul);
        if (data.parentsJoin) {
          var pl = h('ul', { class: 'dlg-list cd-people' });
          if (!data.parents.length) pl.appendChild(h('li', { text: 'No parents are linked to the invited students.' }));
          data.parents.forEach(function (g) {
            var pacts = h('span', { class: 'dlg-row__actions' });
            var pchange = function (action) { return function () { request('POST', itemUrl(d.id, 'members'), { json: { action: action, guardianId: g.id } }).then(function () { return request('GET', itemUrl(d.id, 'members.json')); }).then(render).catch(function (err) { toast(err.message, 'error'); }); }; };
            if (g.state === 'removed') pacts.appendChild(h('button', { type: 'button', text: 'Add back', onclick: pchange('restore') }));
            else {
              pacts.appendChild(h('button', { type: 'button', text: g.state === 'muted' ? 'Allow posting' : 'Pause posting', onclick: pchange(g.state === 'muted' ? 'unmute' : 'mute') }));
              pacts.appendChild(h('button', { type: 'button', class: 'dlg-danger', text: 'Remove', onclick: pchange('remove') }));
            }
            pl.appendChild(h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm', 'aria-hidden': 'true', text: (g.name.match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase() }), h('span', { class: 'cd-people__name' }, [g.name, h('small', { class: 'cd-people__sub', text: 'Parent of ' + g.children.join(', ') })]), g.state !== 'active' ? h('span', { class: 'cd-pill' + (g.state === 'removed' ? ' cd-pill--warn' : ''), text: g.state === 'muted' ? 'Posting paused' : 'Removed' }) : null, pacts]));
          });
          dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Parents (' + data.parents.length + ')' }));
          dlg.body.appendChild(pl);
        }
        if (data.staff.length) {
          dlg.body.appendChild(h('h4', { class: 'cd-sub', text: 'Colleagues invited' }));
          dlg.body.appendChild(h('ul', { class: 'dlg-list cd-people' }, data.staff.map(function (s) { return h('li', {}, [h('span', { class: 'cd-avatar cd-avatar--sm is-staff', 'aria-hidden': 'true', text: (s.name.match(/\b\w/g) || ['?']).slice(0, 2).join('').toUpperCase() }), h('span', { class: 'cd-people__name', text: s.name }), h('span', { class: 'cd-pill cd-pill--soft', text: s.role })]); })));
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
