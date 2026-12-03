// Report history opens as a right-side panel over Terminal reports (ManagiraDrawer from adminDrawer.js), loading
// /print/emailHistoryPage with the class and term of the page already chosen. Nothing is fetched until it is
// clicked. Any link marked data-report-history works; without scripts it is still a plain link to the page.
(function () {
  'use strict';
  var drawer = null;
  var pending = null;
  function ensure(cb) {
    if (window.ManagiraDrawer) return cb();
    if (pending) { pending.push(cb); return; }
    pending = [cb];
    var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/css/adminDrawer.css'; document.head.appendChild(css);
    var js = document.createElement('script'); js.src = '/js/adminDrawer.js';
    js.onload = function () { var q = pending; pending = null; q.forEach(function (f) { f(); }); };
    js.onerror = function () { var q = pending; pending = null; q.forEach(function (f) { f(true); }); };
    document.head.appendChild(js);
  }
  document.addEventListener('click', function (event) {
    var link = event.target.closest && event.target.closest('[data-report-history]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
    event.preventDefault();
    var href = link.getAttribute('href');
    ensure(function (failed) {
      if (failed || !window.ManagiraDrawer) { window.location.href = href; return; }
      if (!drawer) {
        drawer = window.ManagiraDrawer.create({
          id: 'reportHistory', title: 'Report history', subtitle: 'Posted, printed and sent report cards',
          icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>', exactWidth: true, width: 840, belowHeader: true, closeOnOutside: true,
        });
      }
      var sep = href.indexOf('?') === -1 ? '?' : '&';
      drawer.open(href + sep + 'embed=workspace&panel=1', { forceReload: true });
    });
  });
})();
