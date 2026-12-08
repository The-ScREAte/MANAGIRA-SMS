/* The optional Advanced card on the online application. Opens and closes with a short height change (none for reduced
   motion); the pickup box shows only once the school bus is chosen. Nothing here reads or sends anything by itself:
   the fields go with the application when the family submits it. */
(function () {
  'use strict';
  var root = document.querySelector('[data-adv-pub]');
  if (!root) return;
  var head = root.querySelector('[data-adv-pub-toggle]');
  var panel = root.querySelector('.adv-pub-panel');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  head.addEventListener('click', function () {
    var open = head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (reduce) panel.style.transition = 'none';
    panel.classList.toggle('is-open', open);
    if (open) panel.removeAttribute('inert'); else panel.setAttribute('inert', '');
    if (reduce) { void panel.offsetHeight; panel.style.transition = ''; }
  });
  var ride = root.querySelector('[data-adv-ride]');
  var pickup = root.querySelector('[data-adv-pickup]');
  if (ride && pickup) {
    var sync = function () { pickup.hidden = ride.value !== 'bus'; };
    ride.addEventListener('change', sync);
    sync();
  }
})();
