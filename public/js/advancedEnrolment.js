/* The Advanced part of Add student (views/partials/advancedEnrolment.ejs, utils/advancedEnrolment.js).
   One delegated set of listeners for every student form on the page, so a form added later, restored or filled by an
   import works the same. The routes and stops are fetched once, the first time anyone opens an Advanced part.
   Names and stops go in with textContent. window.ManagiraAdvanced.fill(form, { routeId, stopId, portal, flagged }) is for the import. */
(function () {
  'use strict';

  var page = {};
  try { page = JSON.parse((document.getElementById('advancedPageData') || {}).textContent || '{}') || {}; } catch (_) { page = {}; }
  var portalOff = {};
  (page.portalOffClasses || []).forEach(function (id) { portalOff[String(id)] = true; });
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var routesPromise = null;
  var routes = [];

  function loadRoutes() {
    if (routesPromise) return routesPromise;
    var request = fetch('/common/addStudent/advanced.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.json(); })
      .then(function (json) {
        if (!json || !json.success) throw new Error('routes');
        routes = Array.isArray(json.routes) ? json.routes : [];
        return routes;
      });
    routesPromise = request;
    request.catch(function () { if (routesPromise === request) routesPromise = null; });
    return request;
  }

  function option(value, text) {
    var o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  }

  function routeLabel(route) { return route.code ? route.name + ' (' + route.code + ')' : route.name; }

  function fillRoutes(root) {
    var select = root.querySelector('[data-adv-route]');
    if (!select) return;
    var keep = select.value;
    while (select.options.length > 1) select.remove(1);
    routes.forEach(function (route) { select.appendChild(option(String(route.id), routeLabel(route))); });
    if (keep && Array.prototype.some.call(select.options, function (o) { return o.value === keep; })) select.value = keep;
  }

  function fillStops(root) {
    var routeSelect = root.querySelector('[data-adv-route]');
    var stopSelect = root.querySelector('[data-adv-stop]');
    var wrap = root.querySelector('[data-adv-stop-wrap]');
    if (!routeSelect || !stopSelect || !wrap) return;
    var route = routes.filter(function (r) { return String(r.id) === routeSelect.value; })[0];
    var keep = stopSelect.value;
    while (stopSelect.options.length) stopSelect.remove(0);
    if (!route) { stopSelect.appendChild(option('', 'Choose later')); wrap.hidden = true; return; }
    wrap.hidden = false;
    stopSelect.appendChild(option('', route.stops.length ? 'Choose later' : 'No stops on this route yet'));
    route.stops.forEach(function (stop) { stopSelect.appendChild(option(String(stop.id), stop.name)); });
    stopSelect.disabled = !route.stops.length;
    if (keep && route.stops.some(function (s) { return String(s.id) === keep; })) stopSelect.value = keep;
  }

  function selectedText(select) {
    return select && select.value && select.selectedIndex >= 0 ? select.options[select.selectedIndex].textContent : '';
  }

  // What is chosen, in a line beside the button while it is closed.
  function summarize(root) {
    var line = root.querySelector('[data-adv-summary]');
    var button = root.querySelector('[data-adv-toggle]');
    if (!line || !button) return;
    var parts = [];
    var route = selectedText(root.querySelector('[data-adv-route]'));
    if (route) {
      var stop = selectedText(root.querySelector('[data-adv-stop]'));
      parts.push('Bus: ' + route + (stop ? ' · ' + stop : ''));
    }
    var portal = root.querySelector('[data-adv-portal]');
    if (portal && portal.checked) parts.push('Portal invitation');
    line.textContent = parts.length ? parts.join(' · ') : (line.getAttribute('data-default') || '');
    button.classList.toggle('has-choices', parts.length > 0);
  }

  function formOf(el) { return el.closest ? el.closest('.student-form') : null; }
  function field(form, name) {
    var i = form.getAttribute('data-index');
    return form.querySelector('[name="' + name + '___' + i + '"]') || form.querySelector('[name="' + name + '_' + i + '"]');
  }

  // The invitation needs an email to go to, and a class whose students may use the portal.
  function refreshPortal(form) {
    var box = form.querySelector('[data-adv-portal]');
    if (!box) return;
    var note = form.querySelector('[data-adv-portal-note]');
    var email = field(form, 'studentEmail');
    var classSelect = field(form, 'classId');
    var hasEmail = Boolean(email && email.value.trim() && email.validity.valid);
    var classOff = Boolean(classSelect && portalOff[classSelect.value]);
    var blocked = !hasEmail || classOff;
    if (blocked && box.checked) box.checked = false;
    box.disabled = blocked;
    if (note) {
      note.textContent = classOff
        ? "The student portal is switched off for this student's class."
        : !hasEmail
          ? "Add the student's email above to send an invitation."
          : 'They get an email to set a password. It goes to the Student Email above.';
    }
    summarize(form);
  }

  function setOpen(root, open, instant) {
    var button = root.querySelector('[data-adv-toggle]');
    var panel = root.querySelector('[data-adv-panel]');
    if (!button || !panel) return;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (instant || reduceMotion) panel.style.transition = 'none';
    panel.classList.toggle('is-open', open);
    if (open) panel.removeAttribute('inert'); else panel.setAttribute('inert', '');
    if (instant || reduceMotion) { void panel.offsetHeight; panel.style.transition = ''; }
    if (open && root.querySelector('[data-adv-route]')) {
      loadRoutes().then(function () { fillRoutes(root); fillStops(root); summarize(root); })
        .catch(function () {
          var note = root.querySelector('[data-adv-bus-note]');
          if (note) { note.textContent = "The routes couldn't be loaded. Close this part and open it again to try once more."; note.hidden = false; }
        });
    }
  }

  document.addEventListener('click', function (event) {
    var button = event.target.closest ? event.target.closest('[data-adv-toggle]') : null;
    if (!button) return;
    var root = button.closest('.adv');
    if (root) setOpen(root, button.getAttribute('aria-expanded') !== 'true', false);
  });

  document.addEventListener('change', function (event) {
    var t = event.target;
    var root = t.closest ? t.closest('.adv') : null;
    if (root) {
      if (t.matches('[data-adv-route]')) { fillStops(root); var note = root.querySelector('[data-adv-bus-note]'); if (note) note.hidden = true; }
      summarize(root);
    }
    var form = formOf(t);
    if (form && t.matches && t.matches('select[name^="classId_"]')) refreshPortal(form);
  });

  document.addEventListener('input', function (event) {
    var t = event.target;
    var form = formOf(t);
    if (form && t.matches && t.matches('input[name^="studentEmail_"]')) refreshPortal(form);
  });

  function start(form) { if (form.querySelector('.adv')) refreshPortal(form); }

  var container = document.getElementById('studentFormsContainer');
  if (container) {
    new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1) return;
          if (node.matches && node.matches('.student-form')) start(node);
          else if (node.querySelectorAll) node.querySelectorAll('.student-form').forEach(start);
        });
      });
    }).observe(container, { childList: true });
    container.querySelectorAll('.student-form').forEach(start);
  }

  // The import: choices read from the file's columns. A route the file named that isn't one of the school's arrives as
  // `flagged: ["bus"]` (the page's "Cells to check" list says it in words).
  window.ManagiraAdvanced = {
    fill: function (form, data) {
      if (!form || !data) return Promise.resolve();
      var root = form.querySelector('.adv');
      if (!root) return Promise.resolve();
      refreshPortal(form);
      var box = root.querySelector('[data-adv-portal]');
      if (data.portal && box && !box.disabled) box.checked = true;
      (data.flagged || []).forEach(function (key) {
        var target = key === 'bus' ? root.querySelector('[data-adv-route]') : box;
        if (target && target.classList) target.classList.add('import-flag');
      });
      var wantsRoute = Boolean(data.routeId && root.querySelector('[data-adv-route]'));
      if (!wantsRoute && !(data.portal && box && box.checked) && !(data.flagged || []).length) { summarize(root); return Promise.resolve(); }
      setOpen(root, true, true);
      if (!wantsRoute) { summarize(root); return Promise.resolve(); }
      return loadRoutes().then(function () {
        fillRoutes(root);
        var routeSelect = root.querySelector('[data-adv-route]');
        routeSelect.value = String(data.routeId);
        fillStops(root);
        if (data.stopId) root.querySelector('[data-adv-stop]').value = String(data.stopId);
        summarize(root);
      }).catch(function () { summarize(root); });
    },
  };
})();
