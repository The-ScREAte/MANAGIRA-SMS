/* The marking screen for a graded class discussion (feature discussion_grading, views/common/discussionGrading.ejs).
   Left: the students with their status, counts and suggested score. Right: the selected student's whole contribution in context,
   and below it the score to save. The server counts, validates and saves (utils/discussionGrading.js); this script only draws it.
   Everything a student wrote goes in with textContent. Keyboard: Up / Down move through the students, Ctrl/Cmd+Enter saves and
   goes to the next student. */
(function () {
  'use strict';
  var root = document.getElementById('dgApp');
  if (!root) return;
  var base = root.getAttribute('data-base');
  var S = { data: null, students: [], q: '', cur: null, detail: null, saving: false, view: 'list' };
  var el = {};

  function h(tag, attrs, kids) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) { if (kid === null || kid === undefined || kid === false) return; node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid); });
    return node;
  }
  // Small line icons, drawn as SVG elements from constant path lists (never from anyone's words).
  var ICONS = {
    left: [['path', 'm15 18-6-6 6-6']], right: [['path', 'm9 18 6-6-6-6']],
    sparkle: [['path', 'M9.94 14.34 12 22l2.06-7.66L22 12l-7.94-2.34L12 2 9.94 9.66 2 12z']],
    send: [['path', 'M14.5 21.7a.5.5 0 0 0 .94-.02l6.5-19a.5.5 0 0 0-.64-.64l-19 6.5a.5.5 0 0 0-.02.94l7.93 3.18a2 2 0 0 1 1.1 1.1z'], ['path', 'm21.85 2.15-10.94 10.94']],
    back: [['path', 'm12 19-7-7 7-7'], ['path', 'M19 12H5']]
  };
  function icon(name) {
    var NS = 'http://www.w3.org/2000/svg';
    var span = document.createElement('span'); span.className = 'dg-ico'; span.setAttribute('aria-hidden', 'true');
    var svg = document.createElementNS(NS, 'svg');
    [['width', '16'], ['height', '16'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']].forEach(function (a) { svg.setAttribute(a[0], a[1]); });
    (ICONS[name] || []).forEach(function (part) { var node = document.createElementNS(NS, part[0]); node.setAttribute('d', part[1]); svg.appendChild(node); });
    span.appendChild(svg);
    return span;
  }
  // Where the discussion stands and where counting stops, in plain words (the same wording as the gradebook and the set-up).
  function stateChip(d) {
    var closed = d.status === 'closed';
    var text = closed ? 'Discussion closed' + (d.closedAt ? ' · ' + fmt.format(new Date(d.closedAt)) : '') + (d.reopenedFor ? ' · reopened for ' + d.reopenedFor : '') : 'Discussion open';
    return h('span', { class: 'dg-state' + (closed ? ' is-closed' : ''), text: text });
  }
  function cutoffText(a, d) {
    var c = a.cutoff || {};
    if (c.source === 'counts_until') return 'Counting posts up to ' + fmt.format(new Date(c.at)) + ', the “counts until” time you set. Posts after it don’t count, even if the discussion is reopened.';
    if (c.source === 'closed') return 'Counting posts up to ' + fmt.format(new Date(c.at)) + ', when the discussion closed. ' + (d.reopenedFor ? 'The ' + d.reopenedFor + (d.reopenedFor === 1 ? ' person' : ' people') + ' it was reopened for count again from the time it was reopened for them. ' : '') + 'Grades you saved never change.';
    return 'Counting every post while the discussion is open. If you close it, counting stops then, unless you set a “counts until” time.';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  var fmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: window.ManagiraTime ? window.ManagiraTime.zone() : undefined });
  function request(method, url, json) {
    return fetch(url, {
      method: method, credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json)
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.ok && data && data.success !== false) return data;
        var err = new Error((data && data.message) || (res.status === 0 || !data ? 'Your session may have ended. Reload and try again.' : "That didn't work. Try again."));
        err.status = res.status; err.code = data && data.code; throw err;
      });
    }, function () { throw new Error("We couldn't reach Managira. Check your connection and try again."); });
  }
  function toast(text) {
    var t = h('div', { class: 'dg-toast', role: 'status', text: text });
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3200);
  }
  function numText(n) { return n === null || n === undefined ? '' : String(Math.round(n * 100) / 100); }
  function statusChip(s) {
    if (s.state === 'removed') return h('span', { class: 'dg-chip dg-chip--warn', text: 'Removed' });
    if (s.status === 'graded') return h('span', { class: 'dg-chip dg-chip--graded', text: s.waiting ? 'Graded · waiting to post' : 'Graded' });
    if (s.status === 'suggested') return h('span', { class: 'dg-chip dg-chip--suggested', text: 'Suggested' });
    return h('span', { class: 'dg-chip', text: 'Not graded' });
  }

  /* ----- the shell ----- */
  function build() {
    var a = S.data.assessment, d = S.data.discussion;
    root.textContent = '';
    root.setAttribute('data-view', 'list');
    el.pos = h('span', { class: 'dg-seg__pos', 'aria-live': 'polite' });
    el.prev = h('button', { type: 'button', class: 'dg-seg__btn', 'aria-label': 'Previous student', onclick: function () { go(-1); } }, [icon('left'), h('span', { text: 'Previous' })]);
    el.next = h('button', { type: 'button', class: 'dg-seg__btn', 'aria-label': 'Next student', onclick: function () { go(1); } }, [h('span', { text: 'Next' }), icon('right')]);
    el.nextOpen = h('button', { type: 'button', class: 'dg-link', text: 'Next not graded', onclick: nextNotGraded });
    el.suggestAll = h('button', { type: 'button', class: 'dg-btn', onclick: confirmSuggestAll }, [icon('sparkle'), h('span', { text: 'Suggest all' })]);
    el.post = h('button', { type: 'button', class: 'dg-btn dg-btn--primary', onclick: postGrades }, [icon('send'), h('span', { class: 'dg-post-label', text: 'Post grades' })]);
    var back = h('button', { type: 'button', class: 'dg-btn dg-back', onclick: function () { setView('list'); } }, [icon('back'), h('span', { text: 'Students' })]);
    var facts = [a.subject, 'out of ' + a.outOf].filter(Boolean).join(' · ');
    var where = ['Discussion: ' + d.title, d.className].filter(Boolean).join(' · ');
    var top = h('header', { class: 'dg-top' }, [
      h('div', { class: 'dg-top__title' }, [
        h('h2', { text: a.name, title: a.name }),
        h('p', { class: 'dg-top__facts', text: facts }),
        h('p', { class: 'dg-top__where', text: where, title: where + (a.summary ? '. ' + a.summary : '') }),
        h('p', { class: 'dg-top__status' }, [stateChip(d)]),
        h('p', { class: 'dg-top__rules', text: cutoffText(a, d) + (a.summary ? ' ' + a.summary : '') })
      ]),
      h('div', { class: 'dg-controls' }, [
        back,
        h('div', { class: 'dg-seg', role: 'group', 'aria-label': 'Move between students' }, [el.prev, el.pos, el.next]),
        el.nextOpen,
        h('span', { class: 'dg-controls__gap' }),
        el.suggestAll, el.post
      ])
    ]);
    root.appendChild(top);
    if (a.locked) root.appendChild(h('p', { class: 'dg-notice', role: 'status', text: 'This assessment is locked in the gradebook, so scores can’t be changed here. Unlock it there first. (The lock has nothing to do with whether the discussion is open.)' }));
    if (!a.enabled) root.appendChild(h('p', { class: 'dg-notice', role: 'status', text: 'Grading is turned off for this discussion: new posts no longer count, and the grades below stay.' }));
    el.search = h('input', { type: 'search', placeholder: 'Search students', 'aria-label': 'Search students', autocomplete: 'off', maxlength: '60' });
    el.search.addEventListener('input', function () { S.q = el.search.value.trim().toLowerCase(); drawList(); });
    el.list = h('ul', { class: 'dg-list', role: 'listbox', 'aria-label': 'Students' });
    el.list.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); go(1, true); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); go(-1, true); }
    });
    var side = h('aside', { class: 'dg-side' }, [h('div', { class: 'dg-search' }, [el.search]), el.list]);
    el.detail = h('section', { class: 'dg-detail', 'aria-label': 'Student' });
    root.appendChild(h('div', { class: 'dg-main' }, [side, el.detail]));
    drawList();
    drawTop();
  }
  function setView(v) { S.view = v; root.setAttribute('data-view', v); }
  function visible() { return S.students.filter(function (s) { return !S.q || s.name.toLowerCase().indexOf(S.q) >= 0; }); }
  function index() { var list = S.students; for (var i = 0; i < list.length; i++) if (S.cur === list[i].id) return i; return -1; }
  function drawTop() {
    var i = index();
    el.pos.textContent = '';
    if (!S.students.length) el.pos.textContent = 'No students';
    else { el.pos.appendChild(h('span', { class: 'dg-pos-long', text: 'Student ' + (i + 1) + ' of ' + S.students.length })); el.pos.appendChild(h('span', { class: 'dg-pos-short', text: (i + 1) + ' of ' + S.students.length })); }
    el.prev.disabled = i <= 0; el.next.disabled = i < 0 || i >= S.students.length - 1;
    el.nextOpen.disabled = !S.students.some(function (s) { return s.status !== 'graded' && s.state !== 'removed' && s.id !== S.cur; });
    var waiting = S.students.filter(function (s) { return s.waiting; }).length;
    el.post.hidden = !S.data.approval;
    el.post.disabled = !waiting;
    el.post.querySelector('.dg-post-label').textContent = waiting ? 'Post ' + plural(waiting, 'grade') : 'Post grades';
    el.suggestAll.disabled = S.data.assessment.locked || !S.students.some(function (s) { return s.status !== 'graded' && s.state !== 'removed'; });
  }
  function drawList() {
    el.list.textContent = '';
    var shown = visible();
    if (!shown.length) el.list.appendChild(h('li', { class: 'dg-empty', text: S.students.length ? 'Nobody matches.' : 'No students are in this discussion.' }));
    shown.forEach(function (s) {
      var right = s.status === 'graded' ? numText(s.score) : (s.status === 'suggested' ? numText(s.savedSuggestion) : numText(s.suggested));
      var btn = h('button', { type: 'button', class: 'dg-student' + (s.id === S.cur ? ' is-active' : ''), role: 'option', 'aria-selected': s.id === S.cur ? 'true' : 'false', 'data-id': s.id, onclick: function () { select(s.id); } }, [
        h('span', { class: 'dg-student__text' }, [
          h('span', { class: 'dg-student__name', text: s.name }),
          h('span', { class: 'dg-student__meta', text: plural(s.posts, 'post') + ' · ' + plural(s.replies, 'reply', 'replies') })
        ]),
        statusChip(s),
        h('span', { class: 'dg-score' + (s.status === 'graded' ? '' : ' dg-score--hint'), text: right, title: s.status === 'graded' ? 'Score' : 'Suggested from the counts' })
      ]);
      el.list.appendChild(h('li', {}, [btn]));
    });
  }

  /* ----- one student ----- */
  function select(id, keepFocus) {
    S.cur = id; S.detail = null;
    drawList(); drawTop();
    var active = el.list.querySelector('.is-active'); if (active) { active.scrollIntoView({ block: 'nearest' }); if (keepFocus) active.focus(); }
    el.detail.textContent = '';
    el.detail.appendChild(h('p', { class: 'dg-loading', text: 'Loading…' }));
    setView('detail');
    return request('GET', base + '/student/' + id + '.json').then(function (res) {
      if (S.cur !== id) return;
      S.detail = res; drawDetail();
    }).catch(function (err) { el.detail.textContent = ''; el.detail.appendChild(h('p', { class: 'dg-empty', text: err.message })); });
  }
  function go(step, keepFocus) {
    var i = index();
    var next = S.students[i + step];
    if (next) select(next.id, keepFocus);
  }
  function nextNotGraded() {
    var i = index(), n = S.students.length;
    for (var k = 1; k <= n; k++) {
      var s = S.students[(i + k) % n];
      if (s.status !== 'graded' && s.state !== 'removed' && s.id !== S.cur) { select(s.id); return; }
    }
  }
  function drawDetail() {
    var d = S.detail, st = d.student, a = S.data.assessment;
    el.detail.textContent = '';
    var counts = h('div', { class: 'dg-counts' }, [
      h('span', { class: 'dg-chip', text: plural(st.posts, 'original post') }),
      h('span', { class: 'dg-chip', text: plural(st.replies, 'reply', 'replies') }),
      st.hidden ? h('span', { class: 'dg-chip dg-chip--warn', text: plural(st.hidden, 'hidden post') }) : null,
      st.state === 'muted' ? h('span', { class: 'dg-chip dg-chip--warn', text: 'Posting paused' }) : null,
      st.state === 'removed' ? h('span', { class: 'dg-chip dg-chip--warn', text: 'Removed from the discussion' }) : null,
      statusChip(st)
    ]);
    el.detail.appendChild(h('header', { class: 'dg-detail__head' }, [h('h3', { text: st.name }), counts]));
    var box = h('div', { class: 'dg-contrib', tabindex: '0', 'aria-label': 'Posts by ' + st.name });
    // The same renderer the gradebook's pop-up uses (public/js/discussionContribution.js): one code path.
    window.ManagiraDiscussionContribution.render(box, d);
    el.detail.appendChild(box);
    el.detail.appendChild(form(st, a));
  }
  function form(st, a) {
    var rules = a.rules, qualityMax = Math.round(a.outOf * rules.qualityShare) / 100;
    var useSuggested = function () {
      var q = el.quality ? Number(el.quality.value) || 0 : 0;
      el.score.value = numText(suggestedFor(st, q));
      el.score.dispatchEvent(new Event('input'));
      el.score.focus();
    };
    el.score = h('input', { type: 'number', min: '0', max: String(a.outOf), step: '0.01', inputmode: 'decimal', id: 'dgScore', 'aria-label': 'Score out of ' + a.outOf, disabled: a.locked });
    el.score.value = st.status === 'graded' ? numText(st.score) : (st.status === 'suggested' ? numText(st.savedSuggestion) : '');
    el.quality = qualityMax > 0 ? h('input', { type: 'number', min: '0', max: String(qualityMax), step: '0.01', inputmode: 'decimal', 'aria-label': 'Quality, up to ' + qualityMax, disabled: a.locked }) : null;
    if (el.quality) el.quality.value = st.quality ? numText(st.quality) : '';
    el.comment = h('textarea', { maxlength: '500', rows: '1', placeholder: 'A comment (optional)', 'aria-label': 'Comment', disabled: a.locked });
    el.comment.value = st.comment || '';
    el.msg = h('p', { class: 'dg-msg', role: 'status', 'aria-live': 'polite' });
    el.save = h('button', { type: 'button', class: 'dg-btn', text: 'Save', disabled: a.locked, onclick: function () { save(false); } });
    el.saveNext = h('button', { type: 'button', class: 'dg-btn dg-btn--primary', text: 'Save and next', disabled: a.locked, onclick: function () { save(true); } });
    var hint = el.quality ? h('label', { class: 'dg-field' }, [h('span', { text: 'Quality (0 to ' + qualityMax + ')' }), el.quality]) : null;
    var sugg = h('div', { class: 'dg-suggest' }, [
      h('span', { class: 'dg-suggest__label', text: 'Suggested' }), h('strong', { text: numText(suggestedFor(st, st.quality || 0)) + ' / ' + a.outOf }),
      h('button', { type: 'button', class: 'dg-link', text: 'Use', 'aria-label': 'Use suggested score', disabled: a.locked, onclick: useSuggested })
    ]);
    // One footer row that stays in view: the suggestion, the score, a comment, then Save and Save and next.
    var node = h('div', { class: 'dg-form' }, [
      el.msg,
      h('div', { class: 'dg-form__row' }, [
        sugg, hint,
        h('label', { class: 'dg-field' }, [h('span', { text: 'Score / ' + a.outOf }), el.score]),
        h('label', { class: 'dg-field dg-field--grow' }, [h('span', { text: 'Comment' }), el.comment]),
        h('div', { class: 'dg-form__acts' }, [el.save, el.saveNext])
      ])
    ]);
    node.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(true); } });
    if (el.quality) el.quality.addEventListener('input', function () { sugg.querySelector('strong').textContent = numText(suggestedFor(st, Number(el.quality.value) || 0)) + ' / ' + a.outOf; });
    return node;
  }
  // The same sum the server makes (it re-checks every score it saves).
  function suggestedFor(st, quality) {
    var a = S.data.assessment, r = a.rules, out = a.outOf;
    function ratio(have, need) { return need > 0 ? Math.min(1, Math.max(0, have) / need) : 1; }
    var posts = (out * r.postsShare / 100) * (r.postsShare > 0 ? ratio(st.posts, r.postsNeeded) : 0);
    var replies = (out * r.repliesShare / 100) * (r.repliesShare > 0 ? ratio(st.replies, r.repliesNeeded) : 0);
    var q = Math.min(Math.max(quality || 0, 0), out * r.qualityShare / 100);
    return Math.min(out, Math.round((posts + replies + q) * 100) / 100);
  }
  function say(text, kind) { if (!el.msg) return; el.msg.textContent = text || ''; el.msg.className = 'dg-msg' + (kind ? ' is-' + kind : ''); }
  function save(andNext) {
    if (S.saving || S.cur === null) return;
    var st = S.detail && S.detail.student;
    if (!st) return;
    if (el.score.value === '') { say('Enter a score, or use the suggested one.', 'error'); el.score.focus(); return; }
    S.saving = true; el.save.disabled = true; el.saveNext.disabled = true; say('Saving…');
    var id = S.cur;
    request('POST', base + '/save', { studentId: id, score: el.score.value, quality: el.quality ? el.quality.value : 0, comment: el.comment.value, version: st.version }).then(function (res) {
      var i = index();
      if (res.student) S.students[i] = res.student;
      drawList(); drawTop();
      S.detail.student = res.student || S.detail.student;
      if (andNext) {
        var nextOpen = S.students.slice(i + 1).concat(S.students.slice(0, i)).filter(function (s) { return s.status !== 'graded' && s.state !== 'removed'; })[0];
        if (nextOpen) return select(nextOpen.id);
        drawDetail(); say('Saved. Everyone is graded.', 'ok');
        return null;
      }
      drawDetail(); say('Saved.', 'ok');
    }).catch(function (err) {
      say(err.message, 'error');
      if (err.code === 'changed') refresh().then(function () { select(id); });
    }).then(function () { S.saving = false; if (el.save) { el.save.disabled = S.data.assessment.locked; el.saveNext.disabled = S.data.assessment.locked; } });
  }
  function refresh() {
    return request('GET', base + '/data.json').then(function (res) { S.data = res; S.students = res.students; drawList(); drawTop(); });
  }

  /* ----- suggest all and post ----- */
  function dialog(title, text, okText, onOk) {
    var overlay = h('div', { class: 'dlg-overlay' });
    var close = function () { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    var ok = h('button', { type: 'button', class: 'dg-btn dg-btn--primary', text: okText, onclick: function () { ok.disabled = true; onOk(close); } });
    overlay.appendChild(h('div', { class: 'dlg dlg--sm', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
      h('div', { class: 'dlg-head' }, [h('h3', { class: 'dlg-title', text: title }), h('button', { type: 'button', class: 'dlg-close', 'aria-label': 'Close', text: '×', onclick: close })]),
      h('div', { class: 'dlg-body' }, [h('p', { text: text })]),
      h('div', { class: 'dlg-foot' }, [h('button', { type: 'button', class: 'dg-btn', text: 'Cancel', onclick: close }), ok])
    ]));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey, true);
    ok.focus();
  }
  function confirmSuggestAll() {
    var n = S.students.filter(function (s) { return s.status !== 'graded' && s.state !== 'removed'; }).length;
    dialog('Fill suggested scores?', 'This proposes a score for ' + plural(n, 'student') + ' who ' + (n === 1 ? 'isn’t' : 'aren’t') + ' graded yet, from their posts and replies. They stay suggestions until you save each one, and graded students aren’t touched.', 'Suggest all', function (close) {
      request('POST', base + '/suggest-all', {}).then(function (res) {
        S.students = res.students; close(); drawList(); drawTop(); toast('Suggested scores filled in for ' + plural(res.filled, 'student') + '.');
        if (S.cur !== null && S.detail) select(S.cur);
      }).catch(function (err) { close(); toast(err.message); });
    });
  }
  function postGrades() {
    var n = S.students.filter(function (s) { return s.waiting; }).length;
    if (!n) return;
    dialog('Post grades to families?', 'Parents and students will see ' + plural(n, 'grade') + ' now. You can still change a score later.', 'Post grades', function (close) {
      request('POST', base + '/approve', {}).then(function (res) { close(); toast(plural(res.approved, 'grade') + ' posted.'); return refresh(); })
        .catch(function (err) { close(); toast(err.message); });
    });
  }

  request('GET', base + '/data.json').then(function (res) {
    S.data = res; S.students = res.students;
    build();
    // The gradebook opens this screen on one student (?student=): that one first; otherwise the first not graded.
    var want = Number(new URLSearchParams(location.search).get('student')) || 0;
    var first = S.students.filter(function (s) { return s.id === want; })[0]
      || S.students.filter(function (s) { return s.status !== 'graded' && s.state !== 'removed'; })[0] || S.students[0];
    if (first) select(first.id); else { el.detail.appendChild(h('p', { class: 'dg-empty', text: 'No students are in this discussion.' })); setView('list'); }
  }).catch(function (err) {
    root.textContent = '';
    root.appendChild(h('p', { class: 'dg-loading', text: err.message }));
  });
})();
