// Parent's Finance page: "Show all payments" opens the rest of the history.
(function () {
  var btn = document.querySelector('[data-pgs-showall]');
  if (!btn) return;
  btn.addEventListener('click', function () {
    var open = btn.getAttribute('aria-expanded') !== 'true';
    document.querySelectorAll('.pgs-pays [data-more]').forEach(function (li) { li.hidden = !open; });
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = btn.getAttribute(open ? 'data-open' : 'data-closed');
  });
})();
