// One "Show" control for the staff, parent and student calendars (feature due_markers): a small button that opens a checklist of what
// the calendar draws, each with its coloured dot, "All" and "Clear", remembered per person in this browser. The checkboxes are the
// calendars' own ([data-cal-layer]); the pages' scripts keep doing what they did when one changes. On a phone the card opens in the
// page through the page's own filter button, as before.
(function () {
  'use strict';
  function read(k) { try { return window.localStorage.getItem(k); } catch (_e) { return null; } }
  function write(k, v) { try { window.localStorage.setItem(k, v); } catch (_e) { /* the choice just isn't kept */ } }
  function init() {
    var card = document.querySelector('.cal-card[data-cal-show-card]');
    var head = document.querySelector('.cal-side__head');
    if (!card || !head || card.__show) return;
    card.__show = true;
    var page = document.querySelector('[data-cal], #familyCalendar');
    var staff = Boolean(page && page.hasAttribute('data-cal'));
    var KEY = 'cal:show:' + location.pathname.split('/')[1] + ':' + ((page && (page.getAttribute('data-viewer') || '')) || '');
    var wrap = document.createElement('div');
    wrap.className = 'cal-show';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ws-btn cal-show__btn';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = '<i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Show</span><span class="cal-show__dot" hidden></span>';
    head.appendChild(wrap);
    wrap.appendChild(btn);
    wrap.appendChild(card);
    var title = card.querySelector('.cal-card__title');
    if (title) {
      var tools = document.createElement('span');
      tools.className = 'cal-show__tools';
      tools.innerHTML = '<button type="button" data-show-all>All</button><button type="button" data-show-none>Clear</button>';
      title.textContent = 'Show';
      title.appendChild(tools);
    }
    function boxes() { return Array.prototype.slice.call(card.querySelectorAll('input[data-cal-layer]')); }
    function mark() { btn.querySelector('.cal-show__dot').hidden = !boxes().some(function (b) { return !b.checked; }); }
    function setAll(on) {
      boxes().forEach(function (b) { if (b.checked !== on) { b.checked = on; b.dispatchEvent(new Event('change', { bubbles: true })); } });
      mark();
    }
    card.addEventListener('click', function (e) {
      if (e.target.closest('[data-show-all]')) setAll(true);
      else if (e.target.closest('[data-show-none]')) setAll(false);
    });
    card.addEventListener('change', function () {
      mark();
      if (!staff) write(KEY, JSON.stringify(boxes().filter(function (b) { return !b.checked; }).map(function (b) { return b.getAttribute('data-cal-layer'); })));
    });
    function close() { wrap.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', function () { var on = !wrap.classList.contains('is-open'); wrap.classList.toggle('is-open', on); btn.setAttribute('aria-expanded', on ? 'true' : 'false'); });
    document.addEventListener('mousedown', function (e) { if (!wrap.contains(e.target)) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { close(); } });
    // A family's or student's choice is brought back (staff calendars remember theirs themselves).
    if (!staff) {
      try {
        var off = JSON.parse(read(KEY) || '[]');
        if (Array.isArray(off)) boxes().forEach(function (b) { if (off.indexOf(b.getAttribute('data-cal-layer')) !== -1 && b.checked) { b.checked = false; b.dispatchEvent(new Event('change', { bubbles: true })); } });
      } catch (_e) { /* nothing kept */ }
    }
    mark();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.addEventListener('spa:pageLoaded', init);
})();
