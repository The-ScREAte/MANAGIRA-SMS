/* A small emoji picker for the discussion composer (public/js/classDiscussions.js loads this the first time someone opens it, so nothing
   is fetched while a page sits idle). No library and no outside address: the emoji below are plain text, inserted where the cursor is.
   Eight groups, a search by name, and the last few used (kept on this device in localStorage; if storage is blocked it just forgets).
   Keyboard: Enter or Space picks, arrow keys move, Esc closes and gives the focus back. The device's own emoji keyboard keeps working
   because the text area is an ordinary one. Everything is put in with textContent. */
(function () {
  'use strict';
  if (window.ManagiraDiscussionEmoji) return;

  var GROUPS = [
    { id: 'smileys', label: 'Smileys', tab: '😀', items: ['😀 grinning happy', '😃 smiley happy', '😄 smile happy', '😁 beaming grin', '😆 laugh', '😅 relief sweat', '😂 joy tears funny', '🙂 slight smile', '😉 wink', '😊 blush smile', '😍 love heart eyes', '😘 kiss', '😎 cool sunglasses', '🤔 thinking hmm', '🤗 hug', '😮 surprised wow', '😢 sad cry', '😴 sleepy', '🥳 party celebrate', '😬 awkward'] },
    { id: 'people', label: 'People and gestures', tab: '👍', items: ['👍 thumbs up yes good', '👎 thumbs down no', '👏 clap applause well done', '🙌 hooray hands', '🙏 thanks please pray', '💪 strong muscle', '👌 ok perfect', '✌️ peace victory', '🤝 handshake agree', '👋 wave hello', '✋ stop hand', '🤞 fingers crossed luck', '👀 eyes look', '🧠 brain smart', '🙋 raise hand question', '🤷 shrug', '🧑‍🏫 teacher', '🧑‍🎓 student', '👨‍👩‍👧 family', '👶 baby'] },
    { id: 'animals', label: 'Animals and nature', tab: '🐶', items: ['🐶 dog', '🐱 cat', '🐭 mouse', '🐰 rabbit', '🦊 fox', '🐻 bear', '🐼 panda', '🦁 lion', '🐸 frog', '🐵 monkey', '🐧 penguin', '🦉 owl', '🐢 turtle', '🐝 bee', '🦋 butterfly', '🐠 fish', '🌱 plant seedling', '🌸 flower blossom', '🌻 sunflower', '🌳 tree'] },
    { id: 'food', label: 'Food and drink', tab: '🍎', items: ['🍎 apple', '🍌 banana', '🍇 grapes', '🍓 strawberry', '🍉 watermelon', '🥕 carrot', '🍕 pizza', '🍔 burger', '🌭 hot dog', '🍟 fries', '🌮 taco', '🥪 sandwich', '🍩 donut', '🍪 cookie', '🎂 cake birthday', '🍫 chocolate', '🍿 popcorn', '☕ coffee', '🥛 milk', '🧃 juice'] },
    { id: 'activities', label: 'Activities', tab: '⚽', items: ['⚽ soccer football', '🏀 basketball', '🏈 american football', '⚾ baseball', '🎾 tennis', '🏐 volleyball', '🎮 game video', '🎯 target goal', '🎨 art paint', '🎵 music note', '🎸 guitar', '🎤 sing microphone', '📚 books read', '🏆 trophy winner', '🥇 gold medal first', '🎉 party tada', '🎈 balloon', '🏊 swim', '🚴 bike cycling', '♟️ chess'] },
    { id: 'travel', label: 'Travel and places', tab: '🚀', items: ['🚗 car', '🚌 bus', '🚲 bicycle', '🚀 rocket', '✈️ plane', '🚂 train', '🚢 ship boat', '🏠 home house', '🏫 school', '🌍 earth world', '🌈 rainbow', '☀️ sun sunny', '🌙 moon night', '⭐ star', '🌧️ rain', '⛰️ mountain', '🏖️ beach', '🗺️ map', '🧭 compass', '⛺ camping tent'] },
    { id: 'objects', label: 'Objects', tab: '💡', items: ['💡 idea light bulb', '📖 book open', '✏️ pencil write', '📝 memo note', '📎 paperclip', '📌 pin', '💻 laptop computer', '📱 phone', '🔔 bell', '🎒 backpack', '🔬 microscope science', '🔭 telescope', '🧪 test tube experiment', '📅 calendar date', '⏰ alarm clock time', '🔑 key', '🎁 gift', '📷 camera photo', '🧮 abacus math', '📐 ruler triangle'] },
    { id: 'symbols', label: 'Symbols', tab: '❤️', items: ['❤️ heart love red', '💙 blue heart', '💚 green heart', '💛 yellow heart', '🧡 orange heart', '💜 purple heart', '✨ sparkles', '🔥 fire hot', '💯 hundred perfect', '✅ check done yes', '❌ cross no wrong', '❓ question', '❗ exclamation', '➕ plus add', '⚠️ warning', '✔️ tick', '💬 speech chat', '💭 thought', '🔁 repeat', '🆗 ok'] }
  ];
  var RECENT_KEY = 'managira.discussions.recentEmoji';
  var RECENT_MAX = 16;

  function split(entry) { var at = entry.indexOf(' '); return { ch: entry.slice(0, at), name: entry.slice(at + 1) }; }
  var ALL = [];
  GROUPS.forEach(function (g) { g.list = g.items.map(split); g.list.forEach(function (e) { e.group = g.id; ALL.push(e); }); });
  var NAMES = {};
  ALL.forEach(function (e) { NAMES[e.ch] = e.name; });

  function loadRecent() {
    try { var v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && NAMES[x]; }).slice(0, RECENT_MAX) : []; } catch (e) { return []; }
  }
  function remember(ch) {
    try { var list = loadRecent().filter(function (x) { return x !== ch; }); list.unshift(ch); localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch (e) { /* storage blocked: nothing is remembered */ }
  }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) { if (kid === null || kid === undefined || kid === false) return; el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid); });
    return el;
  }

  // Puts the emoji where the cursor is (or replaces what is selected) and tells the page the text changed, as typing would.
  function insertAt(area, text) {
    var start = typeof area.selectionStart === 'number' ? area.selectionStart : area.value.length;
    var end = typeof area.selectionEnd === 'number' ? area.selectionEnd : start;
    if (typeof area.setRangeText === 'function') area.setRangeText(text, start, end, 'end');
    else { area.value = area.value.slice(0, start) + text + area.value.slice(end); }
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // attach({ button, area, host }): the picker opens above `host` (a positioned box) when `button` is pressed.
  function attach(opts) {
    var button = opts.button, area = opts.area, host = opts.host;
    var pop = null, tabs = [], active = GROUPS[0].id, grid, search, recentRow, status, outside, onKey;
    var uid = 'cd-emoji-' + Math.random().toString(36).slice(2, 8);

    function cell(e, tabindex) {
      return h('button', { type: 'button', class: 'cd-emoji__cell', 'aria-label': e.name || NAMES[e.ch] || 'emoji', title: e.name || NAMES[e.ch] || '', tabindex: tabindex === 0 ? '0' : '-1', text: e.ch, onclick: function () { pick(e.ch); } });
    }
    function drawRecent() {
      var list = loadRecent();
      recentRow.textContent = '';
      recentRow.hidden = !list.length || Boolean(search.value.trim());
      list.slice(0, 8).forEach(function (ch) { recentRow.appendChild(cell({ ch: ch, name: NAMES[ch] }, -1)); });
    }
    function drawGrid() {
      var term = search.value.trim().toLowerCase();
      grid.textContent = '';
      var shown;
      if (term) {
        shown = ALL.filter(function (e) { return e.name.indexOf(term) >= 0 || e.ch === term; });
        status.textContent = shown.length ? shown.length + (shown.length === 1 ? ' emoji' : ' emojis') : 'No emoji found.';
      } else {
        var g = GROUPS.filter(function (x) { return x.id === active; })[0];
        shown = g.list; status.textContent = g.label;
      }
      shown.forEach(function (e, i) { grid.appendChild(cell(e, i === 0 ? 0 : -1)); });
      tabs.forEach(function (t) { t.setAttribute('aria-selected', !term && t.getAttribute('data-group') === active ? 'true' : 'false'); t.tabIndex = (!term && t.getAttribute('data-group') === active) ? 0 : -1; });
      drawRecent();
    }
    function cellsOf(parent) { return [].slice.call(parent.querySelectorAll('.cd-emoji__cell')); }
    function move(from, key) {
      var cells = cellsOf(grid), i = cells.indexOf(from);
      if (i < 0) return;
      var next = i;
      if (key === 'ArrowRight') next = Math.min(cells.length - 1, i + 1);
      else if (key === 'ArrowLeft') next = Math.max(0, i - 1);
      else if (key === 'Home') next = 0;
      else if (key === 'End') next = cells.length - 1;
      else {
        // Up and down: the nearest cell in the row above or below, by position.
        var box = from.getBoundingClientRect(), best = null, gap = Infinity;
        cells.forEach(function (c, n) {
          var r = c.getBoundingClientRect();
          var down = key === 'ArrowDown' ? r.top > box.top + 4 : r.top < box.top - 4;
          if (!down) return;
          var rowGap = Math.abs(r.top - box.top), colGap = Math.abs(r.left - box.left);
          var score = rowGap * 1000 + colGap;
          if (score < gap) { gap = score; best = n; }
        });
        if (best === null) return;
        next = best;
      }
      cells[i].tabIndex = -1; cells[next].tabIndex = 0; cells[next].focus();
    }
    function pick(ch) {
      remember(ch);
      close(true);
      area.focus();
      insertAt(area, ch);
    }
    function open() {
      if (pop) { close(true); return; }
      active = loadRecent().length ? active : GROUPS[0].id;
      tabs = [];
      var tabRow = h('div', { class: 'cd-emoji__tabs', role: 'tablist', 'aria-label': 'Emoji groups' });
      GROUPS.forEach(function (g) {
        var t = h('button', { type: 'button', class: 'cd-emoji__tab', role: 'tab', 'data-group': g.id, 'aria-label': g.label, title: g.label, text: g.tab, onclick: function () { search.value = ''; active = g.id; drawGrid(); } });
        tabs.push(t); tabRow.appendChild(t);
      });
      tabRow.addEventListener('keydown', function (e) {
        var i = tabs.indexOf(document.activeElement);
        if (i < 0 || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
        e.preventDefault();
        var n = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        tabs[n].focus(); search.value = ''; active = tabs[n].getAttribute('data-group'); drawGrid();
        tabs[n].focus();
      });
      search = h('input', { type: 'search', class: 'cd-emoji__search', placeholder: 'Search emoji', 'aria-label': 'Search emoji', autocomplete: 'off', maxlength: '30', enterkeyhint: 'search' });
      search.addEventListener('input', drawGrid);
      recentRow = h('div', { class: 'cd-emoji__recent', role: 'group', 'aria-label': 'Recently used', hidden: true });
      grid = h('div', { class: 'cd-emoji__grid', role: 'group', 'aria-label': 'Emoji' });
      status = h('p', { class: 'cd-emoji__status', role: 'status' });
      pop = h('div', { class: 'cd-emoji', id: uid, role: 'dialog', 'aria-label': 'Emoji' }, [search, tabRow, recentRow, status, grid]);
      pop.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(true); return; }
        if (e.target && e.target.classList && e.target.classList.contains('cd-emoji__cell') && ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) >= 0) {
          e.preventDefault();
          move(e.target.parentNode === recentRow ? grid.querySelector('.cd-emoji__cell') : e.target, e.key);
        }
      });
      host.appendChild(pop);
      button.setAttribute('aria-expanded', 'true');
      button.setAttribute('aria-controls', uid);
      drawGrid();
      // Fit above the box: never taller than the room there is.
      var room = host.getBoundingClientRect().top - (host.offsetParent ? host.offsetParent.getBoundingClientRect().top : 0) - 8;
      if (room > 160) pop.style.maxHeight = Math.min(340, room) + 'px';
      outside = function (e) { if (pop && !pop.contains(e.target) && !button.contains(e.target)) close(false); };
      document.addEventListener('mousedown', outside, true);
      document.addEventListener('touchstart', outside, true);
      // On a phone the keyboard would cover the grid: the search is not focused there (tap it to type).
      var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (coarse) { var t = tabs.filter(function (x) { return x.getAttribute('aria-selected') === 'true'; })[0]; if (t) t.focus({ preventScroll: true }); }
      else search.focus({ preventScroll: true });
    }
    function close(restoreFocus) {
      if (!pop) return;
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('touchstart', outside, true);
      pop.remove(); pop = null;
      button.setAttribute('aria-expanded', 'false');
      if (restoreFocus) { try { area.focus(); } catch (e) { /* gone */ } }
    }
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', open);
    // The picker goes when the box it belongs to is rebuilt.
    return { open: open, close: close, isOpen: function () { return Boolean(pop); } };
  }

  window.ManagiraDiscussionEmoji = { attach: attach, groups: GROUPS, insertAt: insertAt };
})();
