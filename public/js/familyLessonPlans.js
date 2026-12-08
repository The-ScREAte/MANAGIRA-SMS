// A child's (or a student's own) Lesson plans page: every plan the teacher shared with them, grouped by week, newest first, 20 to a page,
// with a subject filter. Each row opens the plan read only. Everything people typed goes in with textContent. Styles: public/css/lessonNotes.css.
(function () {
  'use strict';
  var root = document.querySelector('[data-lp-root]');
  if (!root || root.__lpReady) return;
  root.__lpReady = true;
  var listUrl = root.getAttribute('data-list-url');
  var planBase = root.getAttribute('data-plan-base');
  var query = root.getAttribute('data-query') || '';
  var state = { page: 1, limit: window.ManagiraPager ? window.ManagiraPager.savedSize('lesson-plans-family', 20) : 20, subject: '', token: 0, loadedSubjects: false };

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; }
  function parse(k) { var p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function key(d) { var m = d.getMonth() + 1, day = d.getDate(); return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day); }
  function monday(k) { var d = parse(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return key(d); }
  function short(k) { return parse(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  function whenText(p) { return p.span === 'day' ? parse(p.startDate).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : p.rangeLabel; }

  var bar = el('div', 'lp-bar');
  var filterWrap = el('label', 'lp-filter');
  filterWrap.appendChild(el('span', 'sr-only', 'Subject'));
  var select = el('select', 'ln-input');
  select.setAttribute('aria-label', 'Subject');
  filterWrap.appendChild(select);
  filterWrap.hidden = true;
  bar.appendChild(filterWrap);
  var body = el('div', 'lp-body');
  body.setAttribute('aria-live', 'polite');
  var pagerMount = el('div', 'ln-pager');
  root.appendChild(bar); root.appendChild(body); root.appendChild(pagerMount);
  var pager = window.ManagiraPager ? window.ManagiraPager.create({ mount: pagerMount, key: 'lesson-plans-family', total: 0, defaultSize: 20, label: 'Lesson plans pages', onChange: function (s) { state.page = s.page; state.limit = s.size; load(); } }) : null;

  function message(text, bad, retry) {
    body.textContent = '';
    var box = el('div', 'lp-empty' + (bad ? ' is-bad' : ''));
    box.appendChild(el('p', null, text));
    if (retry) { var b = el('button', 'ln-mini', 'Try again'); b.type = 'button'; b.addEventListener('click', retry); box.appendChild(b); }
    body.appendChild(box);
    if (pager) pager.show(0, 1);
  }
  function render(res) {
    if (!state.loadedSubjects) {
      state.loadedSubjects = true;
      select.textContent = '';
      var all = el('option', null, 'All subjects'); all.value = ''; select.appendChild(all);
      (res.subjects || []).forEach(function (s) { var o = el('option', null, s.name); o.value = String(s.id); select.appendChild(o); });
      filterWrap.hidden = (res.subjects || []).length < 2;
    }
    if (!res.plans.length) { message(state.subject ? 'No lesson plans for that subject yet.' : 'No lesson plans have been shared yet.'); return; }
    body.textContent = '';
    var lastWeek = null;
    var list = null;
    res.plans.forEach(function (p) {
      var week = monday(p.startDate);
      if (week !== lastWeek) {
        lastWeek = week;
        body.appendChild(el('h2', 'lp-week', 'Week of ' + short(week)));
        list = el('ul', 'lp-list');
        body.appendChild(list);
      }
      var li = el('li', 'lp-item');
      var a = el('a', 'lp-row');
      a.href = planBase + '/' + p.id + (query ? '?' + query : '');
      var top = el('div', 'lp-row__top');
      top.appendChild(el('span', 'lp-row__title', p.title));
      if (p.subject) top.appendChild(el('span', 'ln-pill ln-pill--teal', p.subject));
      a.appendChild(top);
      a.appendChild(el('div', 'lp-row__when', whenText(p)));
      if (p.homework) a.appendChild(el('div', 'lp-row__hw', 'Homework: ' + p.homework));
      li.appendChild(a);
      list.appendChild(li);
    });
    if (pager) pager.show(res.total, res.page);
  }
  function load() {
    var token = ++state.token;
    body.setAttribute('aria-busy', 'true');
    if (!body.firstChild) message('Loading…');
    var url = listUrl + (listUrl.indexOf('?') === -1 ? '?' : '&') + 'page=' + state.page + '&limit=' + state.limit + (state.subject ? '&subjectId=' + encodeURIComponent(state.subject) : '');
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok || !d || !d.success) throw new Error((d && d.message) || 'The lesson plans couldn’t load. Try again.'); return d; }); })
      .then(function (res) { if (token !== state.token) return; body.removeAttribute('aria-busy'); render(res); })
      .catch(function (e) { if (token !== state.token) return; body.removeAttribute('aria-busy'); message(e.message, true, load); });
  }
  select.addEventListener('change', function () { state.subject = select.value; state.page = 1; load(); });
  load();
})();
